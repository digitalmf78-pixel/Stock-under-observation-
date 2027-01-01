import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSectorCatalystSummaries,
  buildUniqueAnnouncementId,
  classifyCorporateAnnouncement,
  computeWeekendLookbackWindow,
  evaluatePricedInStatus,
  fetchBseMarketAnnouncements,
  isTimestampWeekendOrOffMarketIst,
  parseBseOfficialAnnouncementsRssXml,
  normalizeBseAttachmentReference,
  resetBseAnnouncementCacheForTest,
  resolveMarketAnnouncementClassificationBasis,
} from './marketAnnouncementFeed.ts';
import { AnnouncementCircuitBreaker } from '../shortlistCatalystNormalizer.ts';
import type { MarketAnnouncementItem, ScreenerRow } from '../../src/types/trading.ts';

function makeStock(overrides: Partial<ScreenerRow>): ScreenerRow {
  return {
    symbol: 'BEL',
    series: 'EQ',
    latestDate: '2026-12-11',
    closePrice: 300,
    prevClose: 295,
    changePct: 1.69,
    volume: 500_000,
    turnoverCr: 45,
    avgTurnover20DCr: 40,
    delivQty: 300_000,
    delivPer: 64,
    avgDeliv5D: 60,
    delivQtyRatio: 1.5,
    delivValueCr: 28,
    deliveryCategory: 'A_AND_B',
    deliveryStatus: 'A+B',
    rolling5dGt60Count: 4,
    dailyGt60Count: 15,
    valid30dSessions: 25,
    consecutiveStreak: 4,
    totalQualifyingSessions: 14,
    firstStreakDate: '2026-12-05',
    rvol: 1.8,
    rvolBand: 'HIGH',
    liquidityTier: 'STRONG',
    liquidityPass: true,
    fundamentalCoverage: 'COMPLETE',
    fundamentalPassCount: 6,
    fundamentalFailCount: 1,
    fundamentalFreshness: 'LATEST',
    fundamentalAgeDays: 10,
    fundamentalRemark: 'Verified',
    fundamentalSources: ['NSE XBRL'],
    latestFilingDate: '2026-11-15',
    lastUpdatedUtc: '2026-12-11T12:30:00Z',
    providerSector: 'Capital Goods',
    isIpo: false,
    listingDate: '2005-01-01',
    sessionsCount: 250,
    sma20: 292,
    ema21: 296,
    ema44: 284,
    aboveSma20: true,
    aboveEma21: true,
    ema21AboveEma44: true,
    ema21Cross44Bullish: false,
    ema21Cross44DaysAgo: null,
    marketCapInr: 2_000_000_000_000,
    marketCapCr: 200_000,
    marketCapCategory: 'LARGE_CAP',
    rsi14: 60,
    atr14: 8,
    atrPct: 2.6,
    suggestedStopLoss: 280,
    suggestedStopPct: 6.6,
    distFrom35dHighPct: -2,
    upDownVolRatio10d: 1.4,
    swingTier: 'TIER_1_READY',
    clv: 0.75,
    xbrlFilingCount: 4,
    latestSignalSetup: null,
    latestV8Score: null,
    uTurnPeakPrice: null,
    uTurnTarget: null,
    uTurnDistPct: null,
    uTurnStatus: null,
    uTurnSubsequentCount: 0,
    uTurnBasis: null,
    topTurnTarget: null,
    topTurnDistPct: null,
    topTurnStatus: null,
    ...overrides,
  };
}

test('computeWeekendLookbackWindow walks back to Friday 15:00 IST on Sat/Sun/Mon pre-open', () => {
  // Sunday Dec 13 2026 10:00 IST = 04:30 UTC
  const sundayUtc = new Date('2026-12-13T04:30:00Z');
  const winSun = computeWeekendLookbackWindow(sundayUtc);
  assert.equal(winSun.sessionWindow, 'WEEKEND');
  assert.equal(winSun.fromDate.toISOString(), '2026-12-11T09:30:00.000Z'); // Fri 15:00 IST

  // Monday Dec 14 2026 09:05 IST = 03:35 UTC (pre-open)
  const monPreOpenUtc = new Date('2026-12-14T03:35:00Z');
  const winMon = computeWeekendLookbackWindow(monPreOpenUtc);
  assert.equal(winMon.sessionWindow, 'PRE_MARKET');
  assert.equal(winMon.fromDate.toISOString(), '2026-12-11T09:30:00.000Z');

  // Wednesday Dec 16 2026 11:00 IST = 05:30 UTC -> 72h rolling
  const wedUtc = new Date('2026-12-16T05:30:00Z');
  const winWed = computeWeekendLookbackWindow(wedUtc);
  assert.equal(winWed.sessionWindow, 'OPEN');
  assert.equal(winWed.toDate.getTime() - winWed.fromDate.getTime(), 72 * 60 * 60 * 1000);
});

test('isTimestampWeekendOrOffMarketIst identifies off-market hours accurately', () => {
  // Friday 16:00 IST = 10:30 UTC -> off market
  assert.equal(isTimestampWeekendOrOffMarketIst(new Date('2026-12-11T10:30:00Z')), true);
  // Friday 11:00 IST = 05:30 UTC -> market hours
  assert.equal(isTimestampWeekendOrOffMarketIst(new Date('2026-12-11T05:30:00Z')), false);
  // Saturday -> weekend
  assert.equal(isTimestampWeekendOrOffMarketIst(new Date('2026-12-12T06:00:00Z')), true);
});

test('classifyCorporateAnnouncement separates compliance noise from material catalysts', () => {
  const compliance = classifyCorporateAnnouncement(
    'Intimation of Closure of Trading Window under SEBI PIT Regulations',
    'Trading window remains closed for Q3 results'
  );
  assert.equal(compliance.category, 'ROUTINE_COMPLIANCE');
  assert.equal(compliance.isRoutineCompliance, true);

  const orderWin = classifyCorporateAnnouncement(
    'Company bags letter of award for defence radar order worth Rs 650 Crore'
  );
  assert.equal(orderWin.category, 'ORDER_WIN');
  assert.equal(orderWin.isRoutineCompliance, false);
  assert.equal(orderWin.sentiment, 'POSITIVE');
  assert.ok(orderWin.materialScore >= 90);

  const fdaNegative = classifyCorporateAnnouncement(
    'USFDA issues Form 483 warning letter following facility inspection'
  );
  assert.equal(fdaNegative.category, 'REGULATORY_FDA');
  assert.equal(fdaNegative.sentiment, 'NEGATIVE');

  const riskAlert = classifyCorporateAnnouncement(
    'Resignation of statutory auditor with immediate effect'
  );
  assert.equal(riskAlert.category, 'RISK_ALERT');
  assert.equal(riskAlert.sentiment, 'NEGATIVE');
});

test('classifyCorporateAnnouncement requires confirmed evidence for order wins', () => {
  for (const headline of [
    'Company has a work order from a prior contract',
    'Company reports pending purchase orders worth Rs 500 crore',
    'Company order book stands at Rs 2,000 crore',
    'Company reports order worth Rs 500 crore',
    'Company is L1 bidder for a government project',
    'Company emerges as lowest bidder for a tender',
    "Company's LOA is pending from the authority",
    'Company awaits letter of award for the project',
    'Company expects to receive LOA next month',
    'Company has not yet received the letter of award',
  ]) {
    const result = classifyCorporateAnnouncement(headline);
    assert.notEqual(result.category, 'ORDER_WIN', headline);
    assert.notEqual(result.sentiment, 'POSITIVE', headline);
  }

  for (const headline of [
    'Company secures major work order worth Rs 500 crore',
    'Company receives purchase order from Indian Railways',
    'Company wins a defence order worth Rs 650 crore',
    'Company bags mega order worth Rs 700 crore',
    'Company bagged major order worth Rs 800 crore',
    'Company bags letter of award for defence radar project',
    'Company receives LOA from Indian Railways',
  ]) {
    const result = classifyCorporateAnnouncement(headline);
    assert.equal(result.category, 'ORDER_WIN', headline);
    assert.equal(result.sentiment, 'POSITIVE', headline);
  }
});

test('evaluatePricedInStatus catches pre-news extension vs fresh off-market release', () => {
  const freshStock = makeStock({ closePrice: 300, ema21: 296, changePct: 1.1 });
  const fresh = evaluatePricedInStatus({
    row: freshStock,
    isWeekendOrOffMarket: true,
    sentiment: 'POSITIVE',
  });
  assert.equal(fresh.status, 'FRESH_CATALYST');

  const chasedStock = makeStock({ closePrice: 340, ema21: 300, changePct: 6.2 });
  const pricedIn = evaluatePricedInStatus({
    row: chasedStock,
    isWeekendOrOffMarket: true,
    sentiment: 'POSITIVE',
  });
  assert.equal(pricedIn.status, 'ALREADY_PRICED_IN');

  const unmapped = evaluatePricedInStatus({
    row: undefined,
    isWeekendOrOffMarket: true,
    sentiment: 'POSITIVE',
  });
  assert.equal(unmapped.status, 'NO_PRICE_DATA');
});

test('buildSectorCatalystSummaries aggregates sector BOOST and picks calm EMA21 sympathy peers', () => {
  const screenerRows: ScreenerRow[] = [
    makeStock({ symbol: 'HAL', providerSector: 'Capital Goods', swingTier: 'TIER_1_READY', avgTurnover20DCr: 120 }),
    makeStock({ symbol: 'BEL', providerSector: 'Capital Goods', closePrice: 302, ema21: 298, swingTier: 'TIER_1_READY', avgTurnover20DCr: 90 }),
    makeStock({ symbol: 'MAZDOCK', providerSector: 'Capital Goods', closePrice: 2450, ema21: 2420, swingTier: 'TIER_2_ACCUMULATION', avgTurnover20DCr: 80 }),
    makeStock({ symbol: 'T2TCO', providerSector: 'Capital Goods', closePrice: 120, ema21: 119, isT2tSeries: true }),
    makeStock({ symbol: 'EXTENDED', providerSector: 'Capital Goods', closePrice: 400, ema21: 320, swingTier: 'TIER_1_READY' }),
  ];

  const items: MarketAnnouncementItem[] = [
    {
      id: 'nse-1',
      source: 'NSE_FILING',
      exchange: 'NSE',
      symbol: 'HAL',
      companyName: 'Hindustan Aeronautics Ltd',
      sector: 'Capital Goods',
      headline: 'Bags Rs 1,200 Crore defence supply order',
      detail: 'Order execution over 24 months',
      category: 'ORDER_WIN',
      sentiment: 'POSITIVE',
      isRoutineCompliance: false,
      isWeekendOrOffMarket: true,
      publishedAtUtc: '2026-12-13T05:00:00Z',
      publishedIstLabel: '2026-12-13 10:30 IST',
      eventDecayWeight: 1,
      materialScore: 96,
      pricedInStatus: 'FRESH_CATALYST',
      pricedInNote: 'Fresh off-market order',
      fridayClosePrice: 4200,
      fridayChangePct: 1.2,
      distFromEma21Pct: 1.5,
      fridayRvol: 1.6,
      fridayDelivPer: 61,
      swingTier: 'TIER_1_READY',
      liquidityPass: true,
      attachmentUrl: null,
    },
  ];

  const summaries = buildSectorCatalystSummaries({ items, screenerRows });
  assert.equal(summaries.length, 1);
  assert.equal(summaries[0].sector, 'Capital Goods');
  assert.equal(summaries[0].bias, 'BOOST');
  assert.deepEqual(summaries[0].bellwetherSymbols, ['HAL']);

  const peerSymbols = summaries[0].sympathyPeers.map((p) => p.symbol);
  assert.ok(peerSymbols.includes('BEL'));
  assert.ok(peerSymbols.includes('MAZDOCK'));
  assert.ok(!peerSymbols.includes('HAL'));
  assert.ok(!peerSymbols.includes('T2TCO'));
  assert.ok(!peerSymbols.includes('EXTENDED'));
});

test('buildUniqueAnnouncementId prevents collisions for long symbols with same starting letter', () => {
  const id1 = buildUniqueAnnouncementId(
    'NEWS',
    'ADANIPOWER|ADANI POWER SIGNS NEW PPA SUPPLY AGREEMENT',
    '2026-12-13T10:00:00.000Z'
  );
  const id2 = buildUniqueAnnouncementId(
    'NEWS',
    'ADANIPOWER|ADANI POWER BOARD APPROVES CAPACITY EXPANSION',
    '2026-12-13T11:00:00.000Z'
  );
  assert.notEqual(id1, id2);
  assert.ok(id1.startsWith('NEWS_'));
  assert.ok(id2.startsWith('NEWS_'));
});

test('fetchBseMarketAnnouncements tries official BSE RSS first and skips JSON when RSS succeeds', async () => {
  let jsonCalled = 0;
  let rssCalled = 0;
  const breaker = new AnnouncementCircuitBreaker({ failureThreshold: 2, cooldownMs: 60_000 });
  const res = await fetchBseMarketAnnouncements(
    new Date('2026-12-21T00:00:00Z'),
    new Date('2026-12-24T00:00:00Z'),
    {
      breaker,
      fetchRss: async () => {
        rssCalled += 1;
        return [{ SLONGNAME: 'Test Corp', HEADLINE: 'Order win' }];
      },
      fetchJsonPage: async () => {
        jsonCalled += 1;
        return {};
      },
    }
  );
  assert.equal(res.status, 'OK');
  assert.equal(res.error, null);
  assert.equal(rssCalled, 1);
  assert.equal(jsonCalled, 0);
  assert.equal(res.rawItems.length, 1);
});

test('fetchBseMarketAnnouncements retries official BSE RSS once on transient abort with browser headers', async () => {
  const originalFetch = globalThis.fetch;
  let rssCalls = 0;
  const seenHeaders: Array<{
    referer: string;
    acceptLanguage: string;
    cacheControl: string | null;
    pragma: string | null;
  }> = [];

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.includes('bseindia.com/data/xml/announcements.xml')) {
      rssCalls += 1;
      const h = new Headers(init?.headers);
      seenHeaders.push({
        referer: h.get('referer') ?? '',
        acceptLanguage: h.get('accept-language') ?? '',
        cacheControl: h.get('cache-control'),
        pragma: h.get('pragma'),
      });
      if (rssCalls === 1) {
        const err = new Error('The operation was aborted due to timeout');
        err.name = 'TimeoutError';
        throw err;
      }
      const xml = `<rss version="2.0"><channel><item><title>Bharat Electronics Ltd (500049)</title><link>https://www.bseindia.com/xml-data/corpfiling/AttachLive/bel.pdf</link><description>Order win worth Rs 500 Cr</description><pubDate>Thu, 24 Dec 2026 10:00:00 +0530</pubDate></item></channel></rss>`;
      return new Response(xml, { status: 200, headers: { 'Content-Type': 'application/xml' } });
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  }) as typeof fetch;

  try {
    const breaker = new AnnouncementCircuitBreaker({ failureThreshold: 2, cooldownMs: 60_000 });
    resetBseAnnouncementCacheForTest();
    const res = await fetchBseMarketAnnouncements(
      new Date('2026-12-21T00:00:00Z'),
      new Date('2026-12-24T00:00:00Z'),
      {
        breaker,
        fetchJsonPage: async () => {
          throw new Error('JSON fallback should not be called');
        },
      }
    );
    assert.equal(rssCalls, 2);
    assert.equal(res.status, 'OK');
    assert.equal(res.rawItems.length, 1);
    assert.equal(seenHeaders[0].referer, 'https://www.bseindia.com/');
    assert.ok(seenHeaders[0].acceptLanguage.includes('en-US'));
    assert.equal(seenHeaders[0].cacheControl, null);
    assert.equal(seenHeaders[0].pragma, null);
  } finally {
    resetBseAnnouncementCacheForTest();
    globalThis.fetch = originalFetch;
  }
});

test('fetchBseMarketAnnouncements retries up to 3 times on timeouts, sends gzip Accept-Encoding, and coalesces concurrent RSS calls', async () => {
  const originalFetch = globalThis.fetch;
  let rssCalls = 0;
  let seenAcceptEncoding = '';

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.includes('bseindia.com/data/xml/announcements.xml')) {
      rssCalls += 1;
      const h = new Headers(init?.headers);
      seenAcceptEncoding = h.get('accept-encoding') ?? '';
      if (rssCalls <= 2) {
        const err = new Error('The operation was aborted due to timeout');
        err.name = 'TimeoutError';
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
      const xml = `<rss version="2.0"><channel><item><title>Hindustan Aeronautics Ltd (541154)</title><link>https://www.bseindia.com/xml-data/corpfiling/AttachLive/hal.pdf</link><description>Bags defence order</description><pubDate>Thu, 24 Dec 2026 10:00:00 +0530</pubDate></item></channel></rss>`;
      return new Response(xml, { status: 200, headers: { 'Content-Type': 'application/xml' } });
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  }) as typeof fetch;

  try {
    resetBseAnnouncementCacheForTest();
    const breaker = new AnnouncementCircuitBreaker({ failureThreshold: 2, cooldownMs: 60_000 });
    const [r1, r2] = await Promise.all([
      fetchBseMarketAnnouncements(new Date('2026-12-21T00:00:00Z'), new Date('2026-12-24T00:00:00Z'), {
        breaker,
        fetchJsonPage: async () => {
          throw new Error('JSON fallback should not be called');
        },
      }),
      fetchBseMarketAnnouncements(new Date('2026-12-21T00:00:00Z'), new Date('2026-12-24T00:00:00Z'), {
        breaker,
        fetchJsonPage: async () => {
          throw new Error('JSON fallback should not be called');
        },
      }),
    ]);
    assert.equal(rssCalls, 3);
    assert.ok(seenAcceptEncoding.includes('gzip'));
    assert.equal(r1.status, 'OK');
    assert.equal(r2.status, 'OK');
    assert.equal(r1.rawItems.length, 1);
    assert.equal(r2.rawItems.length, 1);
  } finally {
    resetBseAnnouncementCacheForTest();
    globalThis.fetch = originalFetch;
  }
});

test('fetchBseMarketAnnouncements falls back to JSON if RSS fails and reports combined error on empty {}', async () => {
  const breaker = new AnnouncementCircuitBreaker({ failureThreshold: 2, cooldownMs: 60_000 });
  const res = await fetchBseMarketAnnouncements(
    new Date('2026-12-21T00:00:00Z'),
    new Date('2026-12-24T00:00:00Z'),
    {
      breaker,
      fetchRss: async () => {
        throw new Error('The operation was aborted due to timeout');
      },
      fetchJsonPage: async () => ({}),
    }
  );
  assert.equal(res.status, 'UNAVAILABLE');
  assert.match(res.error ?? '', /BSE RSS failed:.*timeout/i);
  assert.match(res.error ?? '', /JSON fallback failed:.*empty payload/i);
});

test('fetchBseMarketAnnouncements times out JSON fallback cleanly and swallows late rejection', async () => {
  const breaker = new AnnouncementCircuitBreaker({ failureThreshold: 2, cooldownMs: 60_000 });
  const res = await fetchBseMarketAnnouncements(
    new Date('2026-12-21T00:00:00Z'),
    new Date('2026-12-24T00:00:00Z'),
    {
      breaker,
      jsonTimeoutMs: 30,
      fetchRss: async () => {
        throw new Error('The operation was aborted due to timeout');
      },
      fetchJsonPage: async () => {
        await new Promise((resolve) => setTimeout(resolve, 80));
        throw new Error('late JSON failure after timeout');
      },
    }
  );
  // Wait for the late rejection to fire and verify no unhandledRejection occurs
  await new Promise((resolve) => setTimeout(resolve, 90));
  assert.equal(res.status, 'UNAVAILABLE');
  assert.equal(
    res.error,
    'BSE RSS failed: The operation was aborted due to timeout; JSON fallback failed: BSE announcements JSON timed out after 30ms'
  );
});



test('BSE official RSS parser exposes only HTTPS attachment links on official BSE hosts', () => {
  const xml = `<rss version="2.0"><channel>
    <item><title>Official Corp (500001)</title><link>https://www.bseindia.com/xml-data/corpfiling/AttachLive/official.pdf</link><description>Official filing</description><pubDate>Thu, 24 Dec 2026 10:00:00 +0530</pubDate></item>
    <item><title>Root Host Corp (500002)</title><link>https://bseindia.com/corpfiling/root.pdf</link><description>Root host filing</description><pubDate>Thu, 24 Dec 2026 10:01:00 +0530</pubDate></item>
    <item><title>Spoofed Host Corp (500003)</title><link>https://www.bseindia.com.evil.test/filing.pdf</link><description>Spoofed host</description><pubDate>Thu, 24 Dec 2026 10:02:00 +0530</pubDate></item>
    <item><title>Insecure Scheme Corp (500004)</title><link>http://www.bseindia.com/filing.pdf</link><description>Insecure scheme</description><pubDate>Thu, 24 Dec 2026 10:03:00 +0530</pubDate></item>
  </channel></rss>`;
  const rows = parseBseOfficialAnnouncementsRssXml(xml);
  assert.equal(rows.length, 4);
  assert.equal(rows[0].ATTACHMENTNAME, 'https://www.bseindia.com/xml-data/corpfiling/AttachLive/official.pdf');
  assert.equal(rows[1].ATTACHMENTNAME, 'https://bseindia.com/corpfiling/root.pdf');
  assert.equal(rows[2].ATTACHMENTNAME, undefined);
  assert.equal(rows[3].ATTACHMENTNAME, undefined);
});


test('normalizeBseAttachmentReference accepts only official HTTPS BSE destinations', () => {
  assert.equal(
    normalizeBseAttachmentReference('https://www.bseindia.com/filing.pdf'),
    'https://www.bseindia.com/filing.pdf'
  );
  assert.equal(
    normalizeBseAttachmentReference('xml-data/corpfiling/AttachLive/123.pdf'),
    'https://www.bseindia.com/xml-data/corpfiling/AttachLive/123.pdf'
  );
  assert.equal(
    normalizeBseAttachmentReference('https://evil.example/filing.pdf'),
    null
  );
  assert.equal(
    normalizeBseAttachmentReference('http://www.bseindia.com/filing.pdf'),
    null
  );
  assert.equal(
    normalizeBseAttachmentReference('https://www.bseindia.com.evil.example/filing.pdf'),
    null
  );
  assert.equal(normalizeBseAttachmentReference('//evil.example/filing.pdf'), null);
  assert.equal(normalizeBseAttachmentReference(''), null);
});


test('BSE official RSS parser retains every returned item beyond the former 400-row cap', () => {
  const itemXml = Array.from({ length: 405 }, (_, index) =>
    `<item><title>Listed Company ${index} (500001)</title><link>https://www.bseindia.com/xml-data/corpfiling/AttachLive/${index}.pdf</link><description>Corporate disclosure number ${index}</description><pubDate>Thu, 24 Dec 2026 10:00:00 +0530</pubDate></item>`
  ).join('');
  const rows = parseBseOfficialAnnouncementsRssXml(`<rss version="2.0"><channel>${itemXml}</channel></rss>`);
  assert.equal(rows.length, 405);
});


test('BSE JSON fallback retrieves every available page when official RSS is unavailable', async () => {
  const breaker = new AnnouncementCircuitBreaker({ failureThreshold: 2, cooldownMs: 60_000 });
  const calls: number[] = [];
  const allRows = Array.from({ length: 45 }, (_, index) => ({ id: index, headline: `BSE filing ${index}` }));
  const result = await fetchBseMarketAnnouncements(new Date('2026-12-21T00:00:00Z'), new Date('2026-12-24T00:00:00Z'), {
    breaker,
    fetchRss: async () => { throw new Error('RSS temporarily unavailable'); },
    fetchJsonPage: async (pageNo) => {
      calls.push(pageNo);
      const start = (pageNo - 1) * 20;
      return { Table: allRows.slice(start, start + 20), Table1: [{ ROWCNT: 45 }] };
    },
  });
  assert.deepEqual(calls, [1, 2, 3]);
  assert.equal(result.status, 'OK');
  assert.equal(result.rawItems.length, 45);
});


test('announcement classifier provenance is retained only for verified NSE/BSE non-bulk filings', () => {
  assert.equal(resolveMarketAnnouncementClassificationBasis({
    verified: true, sourceTier: 'NSE_ANNOUNCEMENTS', catalystType: 'ORDER_WIN',
  }), 'LOCAL_CORPORATE_ANNOUNCEMENT_RULES');
  assert.equal(resolveMarketAnnouncementClassificationBasis({
    verified: true, sourceTier: 'BSE_ANNOUNCEMENTS', catalystType: 'NEGATIVE_RISK',
  }), 'LOCAL_CORPORATE_ANNOUNCEMENT_RULES');
  assert.equal(resolveMarketAnnouncementClassificationBasis({
    verified: false, sourceTier: 'NSE_ANNOUNCEMENTS', catalystType: 'ORDER_WIN',
  }), 'UNAVAILABLE');
  assert.equal(resolveMarketAnnouncementClassificationBasis({
    verified: true, sourceTier: 'CURATED_RSS', catalystType: 'ORDER_WIN',
  }), 'UNAVAILABLE');
  assert.equal(resolveMarketAnnouncementClassificationBasis({
    verified: true, sourceTier: 'BULK_BLOCK_CACHE', catalystType: 'BULK_BLOCK_DEAL',
  }), 'UNAVAILABLE');
  assert.equal(resolveMarketAnnouncementClassificationBasis({
    verified: true, sourceTier: 'NSE_ANNOUNCEMENTS', catalystType: 'BULK_BLOCK_DEAL',
  }), 'UNAVAILABLE');
});
