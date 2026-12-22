import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { BulkBlockDealItem, MarketAnnouncementsResponse } from '../src/types/trading.ts';
import {
  AnnouncementCircuitBreaker,
  collectActiveShortlistSymbols,
  computeEventAgeHours,
  dedupeShortlistCatalysts,
  enrichShortlistCatalysts,
  isPublishedOnOrBeforeAsOfDate,
  normalizeCatalystItem,
  persistMarketAnnouncementsAtomic,
  runShortlistAnnouncementFallbackChain,
  sanitizeFeedError,
  structuredCatalystToMarketAnnouncementItem,
} from './shortlistCatalystNormalizer.ts';
import {
  extractBseAnnouncementsPayload,
  preservePriorVerifiedFilings,
} from './services/marketAnnouncementFeed.ts';

test('collectActiveShortlistSymbols strictly scopes to Funnel T1/T2, Swing Radar, active Footprint, and active Logbook', () => {
  const symbols = collectActiveShortlistSymbols({
    screenerRows: [
      { symbol: 'BEL', swingTier: 'TIER_1_READY' },
      { symbol: 'MAZDOCK', swingTier: 'TIER_2_ACCUMULATION' },
      { symbol: 'UNIVNONE1', swingTier: 'NONE' },
      { symbol: 'UNIVAVOID', swingTier: 'NONE' },
    ],
    swingRadarItems: [{ symbol: 'COFORGE' }],
    footprintRecords: [
      { symbol: 'PERSISTENT', actionableBucket: 'CONFIRMED_SWING', vetoTriggered: false },
      { symbol: 'KPITTECH', actionableBucket: 'EARLY_ACCUMULATION', vetoTriggered: false },
      { symbol: 'VETOEDCO', actionableBucket: 'CONFIRMED_SWING', vetoTriggered: true },
      { symbol: 'TRAPCO', actionableBucket: 'DISTRIBUTION_TRAP', vetoTriggered: false },
    ],
    logbookRows: [
      { symbol: 'TRENT', observationState: 'OBSERVING', inSwingRadar: false },
      { symbol: 'HAL', observationState: 'ENTRY_TRIGGERED', inSwingRadar: false },
      { symbol: 'EXPIREDCO', observationState: 'MISSED_EXPIRED', inSwingRadar: false },
      { symbol: 'INVCO', observationState: 'INVALIDATED', inSwingRadar: false },
    ],
  });

  assert.deepEqual(symbols, [
    'BEL',
    'MAZDOCK',
    'COFORGE',
    'PERSISTENT',
    'KPITTECH',
    'TRENT',
    'HAL',
  ]);
  assert.ok(!symbols.includes('UNIVNONE1'));
  assert.ok(!symbols.includes('VETOEDCO'));
  assert.ok(!symbols.includes('TRAPCO'));
  assert.ok(!symbols.includes('EXPIREDCO'));
  assert.ok(!symbols.includes('INVCO'));
});

test('PIT cutoff enforces publishedAt <= asOfDate and fails closed when timestamp is missing', () => {
  assert.equal(isPublishedOnOrBeforeAsOfDate('2026-12-18T09:00:00Z', '2026-12-18'), true);
  assert.equal(isPublishedOnOrBeforeAsOfDate('18-Dec-2026 17:30:00', '2026-12-18'), true);
  // 18-Dec-2026 19:00 UTC is 19-Dec-2026 00:30 IST -> must be excluded for asOfDate 2026-12-18
  assert.equal(isPublishedOnOrBeforeAsOfDate('2026-12-18T19:00:00Z', '2026-12-18'), false);
  assert.equal(isPublishedOnOrBeforeAsOfDate('2026-12-19', '2026-12-18'), false);
  assert.equal(isPublishedOnOrBeforeAsOfDate('2026-12-21 15:15 IST', '2026-12-21'), true);
  assert.equal(isPublishedOnOrBeforeAsOfDate('2026-12-22 11:01 IST', '2026-12-21'), false);
  assert.equal(isPublishedOnOrBeforeAsOfDate(null, '2026-12-18'), false);
  assert.equal(isPublishedOnOrBeforeAsOfDate('not-a-date', '2026-12-18'), false);
});

test('computeEventAgeHours and normalizeCatalystItem avoid zero/default coercion and keep RSS verified:false', () => {
  assert.equal(computeEventAgeHours(null), null);
  assert.equal(computeEventAgeHours('invalid'), null);

  const refNow = new Date('2026-12-18T12:00:00Z');
  const rssItem = normalizeCatalystItem(
    'BEL',
    'NSE listed BEL wins Rs 500 Cr exchange order',
    'Economic Times Markets',
    '2026-12-18T09:00:00Z',
    { referenceNow: refNow }
  );
  // Must NOT be coerced to verified:true just because headline mentions NSE/exchange
  assert.equal(rssItem.verified, false);
  assert.equal(rssItem.sourceTier, 'CURATED_RSS');
  assert.equal(rssItem.event_age_hours, 3);

  const missingTsItem = normalizeCatalystItem('BEL', 'Board update headline', 'NSE_FILING', null, {
    referenceNow: refNow,
  });
  assert.equal(missingTsItem.verified, true);
  assert.equal(missingTsItem.event_age_hours, null);
  assert.equal(missingTsItem.eventAgeHours, null);
});

test('dedupeShortlistCatalysts collapses duplicate symbol+date+headline and prefers verified exchange filing over RSS', () => {
  const refNow = new Date('2026-12-18T12:00:00Z');
  const rssDuplicate = normalizeCatalystItem(
    'HAL',
    'Hindustan Aeronautics wins Rs 1200 Crore order',
    'LiveMint Markets',
    '2026-12-18T08:00:00Z',
    { verified: false, sourceTier: 'CURATED_RSS', referenceNow: refNow }
  );
  const nseVerified = normalizeCatalystItem(
    'HAL',
    'NSE Update: Hindustan Aeronautics wins Rs 1200 Crore order',
    'NSE_FILING',
    '2026-12-18T07:45:00Z',
    { verified: true, sourceTier: 'NSE_ANNOUNCEMENTS', referenceNow: refNow }
  );
  const distinctItem = normalizeCatalystItem(
    'HAL',
    'HAL board approves interim dividend of Rs 15',
    'LiveMint Markets',
    '2026-12-18T09:00:00Z',
    { verified: false, sourceTier: 'CURATED_RSS', referenceNow: refNow }
  );

  const { deduped, removedCount } = dedupeShortlistCatalysts([
    rssDuplicate,
    nseVerified,
    distinctItem,
  ]);
  assert.equal(removedCount, 1);
  assert.equal(deduped.length, 2);
  const orderWin = deduped.find((d) => d.headline.includes('1200 Crore'));
  assert.ok(orderWin);
  assert.equal(orderWin.verified, true);
  assert.equal(orderWin.sourceTier, 'NSE_ANNOUNCEMENTS');
});

test('runShortlistAnnouncementFallbackChain handles NSE UNAVAILABLE, trips circuit breaker, filters PIT/universe, and falls back to Bulk/Block + unverified RSS', async () => {
  const breaker = new AnnouncementCircuitBreaker({
    failureThreshold: 2,
    cooldownMs: 10 * 60 * 1000,
  });
  let nseAttempts = 0;

  const sampleBulkDeals: BulkBlockDealItem[] = [
    {
      date: '2026-12-17',
      symbol: 'BEL',
      exchange: 'NSE',
      dealType: 'BULK',
      clientName: 'FIDELITY FUNDS',
      buySell: 'BUY',
      quantity: 2_000_000,
      tradePrice: 300,
      valueCr: 60,
      verificationStatus: 'VERIFIED',
    },
    {
      date: '2026-12-19', // Future relative to asOfDate=2026-12-18 -> PIT excluded
      symbol: 'BEL',
      exchange: 'NSE',
      dealType: 'BLOCK',
      clientName: 'FUTURE FUND',
      buySell: 'BUY',
      quantity: 1_000_000,
      tradePrice: 310,
      valueCr: 31,
      verificationStatus: 'VERIFIED',
    },
    {
      date: '2026-12-17',
      symbol: 'NONSHORTLIST',
      exchange: 'NSE',
      dealType: 'BULK',
      clientName: 'OTHER FUND',
      buySell: 'BUY',
      quantity: 500_000,
      tradePrice: 100,
      valueCr: 5,
      verificationStatus: 'VERIFIED',
    },
  ];

  const fakeRss = async () => ({
    status: 'OK' as const,
    items: [
      {
        title: 'COFORGE bags multi-year digital engineering contract',
        url: 'https://example.com/coforge',
        source: 'Economic Times Markets',
        pubDate: new Date('2026-12-18T06:30:00Z'),
      },
      {
        title: 'COFORGE future leak headline from Dec 19',
        url: 'https://example.com/coforge-future',
        source: 'Economic Times Markets',
        pubDate: new Date('2026-12-19T06:30:00Z'),
      },
      {
        title: 'UNLISTEDCORP posts quarterly note',
        url: 'https://example.com/unlisted',
        source: 'Business Standard Markets',
        pubDate: new Date('2026-12-18T07:00:00Z'),
      },
    ],
  });

  // Attempt 1: NSE returns 403 -> status UNAVAILABLE, fallback chain populates Bulk + RSS
  const run1 = await runShortlistAnnouncementFallbackChain({
    shortlistSymbols: ['BEL', 'COFORGE'],
    asOfDate: '2026-12-18',
    now: new Date('2026-12-18T11:30:00Z'),
    deps: {
      nseBreaker: breaker,
      fetchNseAnnouncements: async () => {
        nseAttempts += 1;
        throw new Error('HTTP 403 Forbidden');
      },
      loadBulkDeals: () => sampleBulkDeals,
      fetchCuratedRss: fakeRss,
    },
  });

  assert.equal(nseAttempts, 1);
  assert.equal(run1.sourceMeta.nseAnnouncementsStatus, 'UNAVAILABLE');
  assert.equal(run1.sourceMeta.scope, 'SHORTLIST_ONLY');
  assert.equal(run1.sourceMeta.circuitBreakerOpen, false);
  assert.equal(run1.bulkFallbackCount, 1);
  assert.equal(run1.rssFallbackCount, 1);
  assert.equal(run1.pitFilteredOutCount, 2);
  assert.equal(run1.items.length, 2);

  const bulkItem = run1.items.find((i) => i.sourceTier === 'BULK_BLOCK_CACHE');
  const rssFallbackItem = run1.items.find((i) => i.sourceTier === 'CURATED_RSS');
  assert.ok(bulkItem);
  assert.equal(bulkItem.symbol, 'BEL');
  assert.equal(bulkItem.verified, true);
  assert.ok(rssFallbackItem);
  assert.equal(rssFallbackItem.symbol, 'COFORGE');
  assert.equal(rssFallbackItem.verified, false);
  assert.equal(rssFallbackItem.event_age_hours, 5);

  // Attempt 2: Second NSE failure trips the circuit breaker (threshold = 2)
  const run2 = await runShortlistAnnouncementFallbackChain({
    shortlistSymbols: ['BEL', 'COFORGE'],
    asOfDate: '2026-12-18',
    now: new Date('2026-12-18T11:31:00Z'),
    deps: {
      nseBreaker: breaker,
      fetchNseAnnouncements: async () => {
        nseAttempts += 1;
        throw new Error('NSE timeout');
      },
      loadBulkDeals: () => sampleBulkDeals,
      fetchCuratedRss: fakeRss,
    },
  });
  assert.equal(nseAttempts, 2);
  assert.equal(run2.sourceMeta.nseAnnouncementsStatus, 'CIRCUIT_OPEN');
  assert.equal(run2.sourceMeta.circuitBreakerOpen, true);

  // Attempt 3: Circuit is open -> NSE fetcher MUST NOT be invoked at all
  const run3 = await runShortlistAnnouncementFallbackChain({
    shortlistSymbols: ['BEL', 'COFORGE'],
    asOfDate: '2026-12-18',
    now: new Date('2026-12-18T11:32:00Z'),
    deps: {
      nseBreaker: breaker,
      fetchNseAnnouncements: async () => {
        nseAttempts += 1;
        return [];
      },
      loadBulkDeals: () => [],
      fetchCuratedRss: async () => ({ status: 'UNAVAILABLE', items: [] }),
    },
  });
  assert.equal(nseAttempts, 2);
  assert.equal(run3.sourceMeta.nseAnnouncementsStatus, 'CIRCUIT_OPEN');
  assert.equal(run3.items.length, 0);
});

test('persistMarketAnnouncementsAtomic writes schema with sourceMeta and per-item verified + event_age_hours cleanly', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ann-cache-test-'));
  try {
    const sampleStructured = normalizeCatalystItem(
      'BEL',
      'BEL receives defence systems order update',
      'Economic Times Markets',
      '2026-12-18T08:00:00Z',
      {
        verified: false,
        sourceTier: 'CURATED_RSS',
        referenceNow: new Date('2026-12-18T12:00:00Z'),
      }
    );
    const mapped = structuredCatalystToMarketAnnouncementItem(sampleStructured);
    const payload: MarketAnnouncementsResponse = {
      available: true,
      status: 'PARTIAL',
      sessionWindow: 'POST_MARKET',
      windowLabel: 'Post-Market + Last 72h Exchange Filings',
      lookbackStartUtc: '2026-12-15T12:00:00.000Z',
      fetchedAtUtc: '2026-12-18T12:00:00.000Z',
      totalFetched: 1,
      weekendCount: 0,
      materialCount: 1,
      filteredNoiseCount: 0,
      sources: [
        { name: 'NSE Corporate Filings', status: 'UNAVAILABLE', count: 0 },
        { name: 'Financial News RSS', status: 'OK', count: 1 },
      ],
      sourceMeta: {
        nseAnnouncementsStatus: 'UNAVAILABLE',
        lastFetchedAt: '2026-12-18T12:00:00.000Z',
        scope: 'SHORTLIST_ONLY',
        asOfDate: '2026-12-18',
        shortlistCount: 12,
      },
      items: [mapped],
      sectorCatalysts: [],
      note: 'Test payload',
    };

    const writtenPath = persistMarketAnnouncementsAtomic(payload, tmpDir);
    assert.equal(fs.existsSync(writtenPath), true);
    const readBack = JSON.parse(fs.readFileSync(writtenPath, 'utf-8')) as MarketAnnouncementsResponse;
    assert.equal(readBack.sourceMeta?.nseAnnouncementsStatus, 'UNAVAILABLE');
    assert.equal(readBack.sourceMeta?.scope, 'SHORTLIST_ONLY');
    assert.equal(readBack.items[0].verified, false);
    assert.equal(readBack.items[0].event_age_hours, 4);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('enrichShortlistCatalysts filters by shortlist and PIT asOfDate cleanly', () => {
  const rawNews = new Map([
    [
      'BEL',
      [
        {
          headline: 'BEL wins order',
          title: 'BEL wins Rs 400 Cr order',
          url: 'https://example.com/1',
          source: 'Economic Times Markets',
          publishedAtUtc: '2026-12-18T05:00:00Z',
          category: 'POSITIVE' as const,
          isRiskAlert: false,
        },
        {
          headline: 'Future news',
          title: 'BEL future order leak',
          url: 'https://example.com/2',
          source: 'Economic Times Markets',
          publishedAtUtc: '2026-12-19T05:00:00Z',
          category: 'POSITIVE' as const,
          isRiskAlert: false,
        },
      ],
    ],
  ]);
  const map = enrichShortlistCatalysts(['BEL'], rawNews as unknown as Map<string, never[]>, new Map(), {
    asOfDate: '2026-12-18',
    referenceNow: new Date('2026-12-18T11:00:00Z'),
  });
  const items = map.get('BEL') ?? [];
  assert.equal(items.length, 1);
  assert.equal(items[0].verified, false);
  assert.equal(items[0].event_age_hours, 6);
});

test('sanitizeFeedError strips cookies, auth headers, bearer tokens, query creds, and caps length', () => {
  assert.equal(sanitizeFeedError(null), null);
  assert.equal(sanitizeFeedError('   '), null);

  const leaky = {
    response: { status: 403, statusText: 'Forbidden' },
    code: 'ERR_BAD_REQUEST',
    message:
      'GET https://www.nseindia.com/api/corporate-announcements?token=secret123&api_key=abc failed; Cookie: nsit=xyz123; Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig',
  };
  const sanitized = sanitizeFeedError(leaky, 220);
  assert.ok(sanitized);
  assert.ok(sanitized.includes('HTTP 403 Forbidden'));
  assert.ok(sanitized.includes('ERR_BAD_REQUEST'));
  assert.ok(!sanitized.includes('secret123'));
  assert.ok(!sanitized.includes('abc'));
  assert.ok(!sanitized.includes('nsit=xyz123'));
  assert.ok(!sanitized.includes('eyJhbGciOiJIUzI1NiJ9'));
  assert.ok(sanitized.includes('[REDACTED]'));

  const longErr = sanitizeFeedError(`ECONNRESET ${'x'.repeat(400)}`, 80);
  assert.ok(longErr);
  assert.equal(longErr.length, 80);
  assert.ok(longErr.endsWith('...'));
});

test('runShortlistAnnouncementFallbackChain persists sanitized nseLastError and clears on OK', async () => {
  const breaker = new AnnouncementCircuitBreaker({
    failureThreshold: 3,
    cooldownMs: 10 * 60 * 1000,
  });

  const failRun = await runShortlistAnnouncementFallbackChain({
    shortlistSymbols: ['BEL'],
    asOfDate: '2026-12-18',
    now: new Date('2026-12-18T11:00:00Z'),
    deps: {
      nseBreaker: breaker,
      fetchNseAnnouncements: async () => {
        throw Object.assign(new Error('HTTP 403 Cookie: bm_sv=topsecret Bearer tok_999'), {
          response: { status: 403, statusText: 'Forbidden' },
        });
      },
      loadBulkDeals: () => [],
      fetchCuratedRss: async () => ({ status: 'UNAVAILABLE', items: [] }),
    },
  });

  assert.equal(failRun.sourceMeta.nseAnnouncementsStatus, 'UNAVAILABLE');
  assert.equal(failRun.sourceMeta.consecutiveFailures, 1);
  assert.ok(failRun.sourceMeta.nseLastError);
  assert.ok(failRun.sourceMeta.nseLastError.includes('HTTP 403'));
  assert.ok(!failRun.sourceMeta.nseLastError.includes('topsecret'));
  assert.ok(!failRun.sourceMeta.nseLastError.includes('tok_999'));

  const okRun = await runShortlistAnnouncementFallbackChain({
    shortlistSymbols: ['BEL'],
    asOfDate: '2026-12-18',
    now: new Date('2026-12-18T11:05:00Z'),
    deps: {
      nseBreaker: breaker,
      fetchNseAnnouncements: async () => [],
      loadBulkDeals: () => [],
      fetchCuratedRss: async () => ({ status: 'UNAVAILABLE', items: [] }),
    },
  });

  assert.equal(okRun.sourceMeta.nseAnnouncementsStatus, 'OK');
  assert.equal(okRun.sourceMeta.consecutiveFailures, 0);
  assert.equal(okRun.sourceMeta.nseLastError, null);
});

test('runShortlistAnnouncementFallbackChain filters nseRows by shortlist BEFORE applying 200-match cap', async () => {
  const breaker = new AnnouncementCircuitBreaker({ failureThreshold: 2, cooldownMs: 60_000 });
  const filler = Array.from({ length: 240 }, (_, i) => ({
    symbol: `NONSHORT${i}`,
    desc: `Routine compliance note ${i}`,
    an_dt: '18-Dec-2026 10:00:00',
  }));
  const targetAtEnd = {
    symbol: 'BEL',
    desc: 'BEL wins major radar contract',
    an_dt: '18-Dec-2026 11:00:00',
  };

  const res = await runShortlistAnnouncementFallbackChain({
    shortlistSymbols: ['BEL'],
    asOfDate: '2026-12-18',
    now: new Date('2026-12-18T12:00:00Z'),
    deps: {
      nseBreaker: breaker,
      fetchNseAnnouncements: async () => [...filler, targetAtEnd],
      loadBulkDeals: () => [],
      fetchCuratedRss: async () => ({ status: 'UNAVAILABLE', items: [] }),
    },
  });

  assert.equal(res.sourceMeta.nseAnnouncementsStatus, 'OK');
  assert.equal(res.nseRawCount, 1);
  assert.equal(res.items.length, 1);
  assert.equal(res.items[0].symbol, 'BEL');
  assert.equal(res.items[0].verified, true);
});

test('preservePriorVerifiedFilings preserves PIT-safe verified NSE/BSE filings on outage and drops expired/future/unverified items', () => {
  const now = new Date('2026-12-20T12:00:00Z');
  const retentionStartMs = now.getTime() - 14 * 86_400_000;
  const baseItem = structuredCatalystToMarketAnnouncementItem(
    normalizeCatalystItem('BEL', 'BEL wins order', 'NSE_FILING', '2026-12-18T08:00:00Z', {
      verified: true,
      sourceTier: 'NSE_ANNOUNCEMENTS',
      referenceNow: now,
    })
  );

  const priorSnapshot: MarketAnnouncementsResponse = {
    available: true,
    status: 'OK',
    sessionWindow: 'WEEKEND',
    windowLabel: 'Weekend',
    lookbackStartUtc: '2026-12-06T12:00:00.000Z',
    fetchedAtUtc: '2026-12-19T12:00:00.000Z',
    totalFetched: 5,
    weekendCount: 1,
    materialCount: 4,
    filteredNoiseCount: 0,
    sources: [],
    sourceMeta: {
      nseAnnouncementsStatus: 'OK',
      lastFetchedAt: '2026-12-19T12:00:00.000Z',
      lastGoodAt: '2026-12-19T10:00:00.000Z',
      scope: 'SHORTLIST_ONLY',
      asOfDate: '2026-12-19',
    },
    items: [
      { ...baseItem, id: 'valid_nse', source: 'NSE_FILING', exchange: 'NSE', verified: true, publishedAtUtc: '2026-12-18T08:00:00.000Z' },
      { ...baseItem, id: 'valid_bse', source: 'BSE_FILING', exchange: 'BSE', symbol: 'HAL', headline: 'HAL capex update', verified: true, publishedAtUtc: '2026-12-17T08:00:00.000Z' },
      { ...baseItem, id: 'future_nse', source: 'NSE_FILING', exchange: 'NSE', symbol: 'TRENT', headline: 'Future leak', verified: true, publishedAtUtc: '2026-12-21T08:00:00.000Z' },
      { ...baseItem, id: 'expired_nse', source: 'NSE_FILING', exchange: 'NSE', symbol: 'COFORGE', headline: 'Old filing', verified: true, publishedAtUtc: '2026-11-20T08:00:00.000Z' },
      { ...baseItem, id: 'rss_item', source: 'RSS_NEWS', exchange: 'NEWS', symbol: 'MAZDOCK', headline: 'Unverified RSS', verified: false, publishedAtUtc: '2026-12-18T09:00:00.000Z' },
    ],
    sectorCatalysts: [],
    note: 'Prior good snapshot',
  };

  const outage = preservePriorVerifiedFilings({
    priorSnapshot,
    currentItems: [],
    asOfDate: '2026-12-20',
    retentionStartMs,
    nseOk: false,
    bseOk: false,
    now,
  });

  assert.equal(outage.preservedItems.length, 2);
  assert.deepEqual(
    outage.preservedItems.map((i) => i.id).sort(),
    ['valid_bse', 'valid_nse']
  );
  assert.equal(outage.preservedItems[0].stale, true);
  assert.equal(outage.preservedItems[0].preservedFromUtc, '2026-12-19T10:00:00.000Z');
  assert.equal(outage.lastGoodAt, '2026-12-19T10:00:00.000Z');

  // When NSE recovers, NSE_FILING must not be carried over as stale
  const partialRecovery = preservePriorVerifiedFilings({
    priorSnapshot,
    currentItems: [],
    asOfDate: '2026-12-20',
    retentionStartMs,
    nseOk: true,
    bseOk: false,
    now,
  });
  assert.equal(partialRecovery.preservedItems.length, 1);
  assert.equal(partialRecovery.preservedItems[0].id, 'valid_bse');
  assert.equal(partialRecovery.lastGoodAt, now.toISOString());
});

test('extractBseAnnouncementsPayload handles typed { announcements }, raw { Table, Table1 }, empty {}, and malformed payloads', () => {
  const typed = extractBseAnnouncementsPayload({
    announcements: [{ HEADLINE: 'Order win' }],
    totalCount: 12,
  });
  assert.deepEqual(typed, {
    items: [{ HEADLINE: 'Order win' }],
    totalCount: 12,
    emptyObject: false,
  });

  const rawTable = extractBseAnnouncementsPayload({
    Table: [{ HEADLINE: 'Board outcome' }],
    Table1: [{ ROWCNT: 42 }],
  });
  assert.deepEqual(rawTable, {
    items: [{ HEADLINE: 'Board outcome' }],
    totalCount: 42,
    emptyObject: false,
  });

  const emptyObj = extractBseAnnouncementsPayload({});
  assert.deepEqual(emptyObj, {
    items: [],
    totalCount: 0,
    emptyObject: true,
  });

  assert.equal(extractBseAnnouncementsPayload(null), null);
  assert.equal(extractBseAnnouncementsPayload('<html>Access Denied</html>'), null);
  assert.equal(extractBseAnnouncementsPayload({ unexpected: true }), null);
});

test('runShortlistAnnouncementFallbackChain retries NSE official RSS once on transient HTTP 403 with browser headers', async () => {
  const originalFetch = globalThis.fetch;
  const seenHeaders: Array<Record<string, string>> = [];
  let rssCalls = 0;

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.includes('nsearchives.nseindia.com/content/RSS/Online_announcements.xml')) {
      rssCalls += 1;
      const h = new Headers(init?.headers);
      seenHeaders.push({
        referer: h.get('referer') ?? '',
        acceptLanguage: h.get('accept-language') ?? '',
      });
      if (rssCalls === 1) {
        return new Response('Access Denied', { status: 403 });
      }
      const xml = `<rss version="2.0"><channel><item><title>Bharat Electronics Limited</title><link>https://nsearchives.nseindia.com/corporate/BEL_order.pdf</link><description>Order win |SUBJECT: Order win update</description><pubDate>2026-12-21T10:00:00.000Z</pubDate></item></channel></rss>`;
      return new Response(xml, { status: 200, headers: { 'Content-Type': 'application/xml' } });
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  }) as typeof fetch;

  try {
    const breaker = new AnnouncementCircuitBreaker({ failureThreshold: 2, cooldownMs: 60_000 });
    const res = await runShortlistAnnouncementFallbackChain({
      shortlistSymbols: ['BEL'],
      screenerRows: [{ symbol: 'BEL', companyName: 'Bharat Electronics Limited' }],
      asOfDate: '2026-12-22',
      now: new Date('2026-12-22T12:00:00Z'),
      deps: {
        nseBreaker: breaker,
        loadBulkDeals: () => [],
        fetchCuratedRss: async () => ({ status: 'OK', items: [] }),
      },
    });
    assert.equal(rssCalls, 2);
    assert.equal(res.sourceMeta.nseAnnouncementsStatus, 'OK');
    assert.equal(res.sourceMeta.consecutiveFailures, 0);
    assert.equal(res.nseRawCount, 1);
    assert.equal(seenHeaders[0].referer, 'https://www.nseindia.com/');
    assert.ok(seenHeaders[0].acceptLanguage.includes('en-US'));
  } finally {
    globalThis.fetch = originalFetch;
  }
});
