import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  buildCatalystsDeskFeed,
  buildCatalystTrendingSummary,
  buildDedupeKey,
  classifyCatalystCandidate,
  clearCatalystBridgeCacheForTests,
  extractStrictIsoDate,
  extractPublishedAtDateTime,
  isSafeExternalBridgeUrl,
  isSafeHttpUrl,
  matchesFilterType,
  normalizeFilterType,
  normalizeWindowDays,
  selectBridgePublishedAtRaw,
} from './catalystsDeskFeed.ts';
import { validateOfflineAnnouncementsImport } from './offlineAnnouncementsValidator.ts';

function writeJson(filePath: string, payload: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(payload), 'utf8');
}

function makeTmpWorkspace(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'catalysts-desk-test-'));
}


test('trending summary aggregates full feed rows before pagination and separates sentiment from deal types', () => {
  const makeItem = (symbol: string, publishedAt: string, sentiment: string, newsType: string, headline: string, companyName = symbol) => ({
    symbol, companyName, publishedAt, sentiment, newsType, headline,
  }) as any;
  const summary = buildCatalystTrendingSummary([
    makeItem('AAA', '2026-12-27', 'BULLISH', 'OTHER_NEWS', 'AAA wins a contract'),
    makeItem('AAA', '2026-12-27', 'BEARISH', 'ANNOUNCEMENT', 'AAA faces a penalty'),
    makeItem('AAA', '2026-12-27', 'NEUTRAL', 'BULK_DEAL', 'AAA bulk transaction'),
    makeItem('AAA', '2026-12-26', 'NEUTRAL', 'OTHER_NEWS', 'AAA previous item'),
    makeItem('AAA', '2026-12-25', 'NEUTRAL', 'BLOCK_DEAL', 'AAA block transaction'),
    makeItem('BBB', '2026-12-27', 'BEARISH', 'OTHER_NEWS', 'BBB warning'),
    makeItem('OLD', '2026-12-20', 'BULLISH', 'OTHER_NEWS', 'Outside seven-date window'),
  ], '2026-12-27');

  assert.equal(summary.asOfDate, '2026-12-27');
  assert.equal(summary.previousSixStartDate, '2026-12-21');
  assert.equal(summary.sourceItemCount, 6, 'source count is limited to the seven-date ranking window');
  assert.deepEqual(summary.companies.map((row) => row.symbol), ['AAA', 'BBB']);
  const aaa = summary.companies[0];
  assert.equal(aaa.today, 3);
  assert.equal(aaa.previousSix, 2);
  assert.equal(aaa.newsToday, 2, 'deal rows are not news');
  assert.equal(aaa.previousSixNews, 1, 'previous deal rows are excluded from the news baseline');
  assert.equal(aaa.bullish, 1);
  assert.equal(aaa.bearish, 1);
  assert.equal(aaa.bulk, 1);
  assert.equal(aaa.block, 0, 'previous-date deal does not count as today block deal');
  assert.equal(aaa.headlines.length, 2);
  assert.deepEqual(aaa.bullishHeadlines, ['AAA wins a contract']);
  assert.deepEqual(aaa.bearishHeadlines, ['AAA faces a penalty']);
  assert.deepEqual(aaa.bulkHeadlines, ['AAA bulk transaction']);
  assert.equal(summary.companies[1].bearish, 1);
});

test('trending sentiment counts exclude institutional BUY deal rows from bullish news', () => {
  const summary = buildCatalystTrendingSummary([{
    symbol: 'DEALBUY',
    companyName: 'Deal Buyer Ltd',
    publishedAt: '2026-12-27',
    sentiment: 'BULLISH',
    newsType: 'BULK_DEAL',
    headline: 'Institutional buyer acquired shares',
  } as any], '2026-12-27');
  const row = summary.companies[0];
  assert.equal(row.newsToday, 0);
  assert.equal(row.bullish, 0);
  assert.equal(row.bulk, 1);
  assert.equal(row.headlines.length, 0);
  assert.equal(row.bulkHeadlines[0], 'Institutional buyer acquired shares');
});

test('bullish news filter excludes institutional deal flow from the news-only category', () => {
  assert.equal(matchesFilterType({
    catalystType: 'FII_DII_BUY',
    sentiment: 'BULLISH',
    newsType: 'BULK_DEAL',
  } as any, 'BULLISH_NEWS'), false);
  assert.equal(matchesFilterType({
    catalystType: 'NEWS_POS',
    sentiment: 'BULLISH',
    newsType: 'OTHER_NEWS',
  } as any, 'BULLISH_NEWS'), true);
  assert.equal(matchesFilterType({
    catalystType: 'BULK_BLOCK_DEAL',
    sentiment: 'BEARISH',
    newsType: 'BLOCK_DEAL',
  } as any, 'BEARISH_NEWS'), false);
});

test('Catalyst feed source refresh is admin-gated and refreshes exchange announcements as well as deals', () => {
  const serverSource = fs.readFileSync(new URL('../server.ts', import.meta.url), 'utf8');
  const routeStart = serverSource.indexOf("app.get('/api/catalysts/feed'");
  const routeEnd = serverSource.indexOf("app.get('/api/catalysts/upcoming-events'", routeStart);
  assert.ok(routeStart >= 0 && routeEnd > routeStart, 'Catalyst feed route must exist');
  const route = serverSource.slice(routeStart, routeEnd);
  assert.match(route, /adminAuth\.requireAdminOnRefresh/);
  assert.match(route, /syncNseBulkBlockDeals\(refIso, \{ force: true \}\)/);
  assert.match(route, /getMarketAnnouncementsDashboard\(/);
});

test('extractStrictIsoDate and query normalizers enforce fail-closed validation', () => {
  assert.equal(extractStrictIsoDate('2026-12-23'), '2026-12-23');
  assert.equal(extractStrictIsoDate('2026-12-23T09:30:00Z'), '2026-12-23');
  assert.equal(extractStrictIsoDate(''), null);
  assert.equal(extractStrictIsoDate(null), null);
  assert.equal(extractStrictIsoDate('not-a-date'), null);
  assert.equal(extractStrictIsoDate('2026-02-31'), null);
  assert.equal(extractPublishedAtDateTime('2026-12-23T08:30:00Z'), '2026-12-23T08:30:00.000Z');
  assert.equal(extractPublishedAtDateTime('2026-12-23T08:30:00'), '2026-12-23T03:00:00.000Z');
  assert.equal(extractStrictIsoDate('2026-12-23T08:30:00'), '2026-12-23');
  assert.equal(extractPublishedAtDateTime('23/12/2026 08:30:00'), '2026-12-23T03:00:00.000Z');
  assert.equal(extractPublishedAtDateTime('2026-12-23'), null);
  assert.equal(extractStrictIsoDate('2026-12-25T20:00:00Z'), '2026-12-26');
  assert.equal(extractStrictIsoDate('2026-12-25T23:00:00-05:00'), '2026-12-26');
  assert.equal(extractStrictIsoDate('2026-12-25T23:00:00'), '2026-12-25');
  assert.equal(extractPublishedAtDateTime('2026-12-25T23:00:00'), '2026-12-25T17:30:00.000Z');

  assert.equal(isSafeHttpUrl('https://example.com/news'), 'https://example.com/news');
  assert.equal(isSafeHttpUrl('https://example.com:443/news'), 'https://example.com/news');
  assert.equal(isSafeHttpUrl('https://user:pass@example.com/news'), null);
  assert.equal(isSafeHttpUrl('https://example.com:8443/news'), null);
  assert.equal(isSafeHttpUrl('http://example.com/news'), null);
  assert.equal(isSafeHttpUrl('javascript:alert(1)'), null);
  assert.equal(isSafeHttpUrl('not-a-url'), null);
  assert.equal(isSafeHttpUrl(null), null);

  assert.equal(normalizeWindowDays(undefined), 7);
  assert.equal(normalizeWindowDays(0), 1);
  assert.equal(normalizeWindowDays(45), 30);
  assert.equal(normalizeWindowDays(14), 14);

  assert.equal(normalizeFilterType('ORDER_WIN'), 'ORDER_WIN');
  assert.equal(normalizeFilterType('bearish_news'), 'BEARISH_NEWS');
  assert.equal(normalizeFilterType('TECHNICAL_RSI'), 'ALL');

  assert.equal(isSafeExternalBridgeUrl('https://script.google.com/macros/s/abc/exec'), true);
  assert.equal(isSafeExternalBridgeUrl('http://script.google.com/macros/s/abc/exec'), false);
  assert.equal(isSafeExternalBridgeUrl('https://localhost:3000/feed'), false);
  assert.equal(isSafeExternalBridgeUrl('https://127.0.0.1/feed'), false);
  assert.equal(isSafeExternalBridgeUrl('https://169.254.169.254/latest/meta-data/'), false);
  // URL-normalized shorthand/hex IPv4 and IPv6 literals must not bypass the IP guard.
  assert.equal(isSafeExternalBridgeUrl('https://127.1/feed'), false);
  assert.equal(isSafeExternalBridgeUrl('https://0x7f000001/feed'), false);
  assert.equal(isSafeExternalBridgeUrl('https://[::1]/feed'), false);
  assert.equal(isSafeExternalBridgeUrl('https://[fd00::1]/feed'), false);
  assert.equal(isSafeExternalBridgeUrl('https://user:pass@script.google.com/feed'), false);
});

test('market cache RSS rows are grouped as Other News and bulk-only symbols receive company names', async () => {
  clearCatalystBridgeCacheForTests();
  const rootDir = makeTmpWorkspace();
  try {
    writeJson(path.join(rootDir, 'data/research/market_announcements_cache.json'), {
      fetchedAtUtc: '2026-12-27T08:00:00Z',
      sourceMeta: { scope: 'SHORTLIST_ONLY', shortlistCount: 12 },
      sources: [{ name: 'Financial News RSS', status: 'OK', count: 1 }],
      items: [{
        symbol: 'RSSCO',
        companyName: 'RSS Company',
        headline: 'RSS Company receives major order',
        source: 'RSS_NEWS',
        dateIso: '2026-12-27',
        publishedAtUtc: '2026-12-27T07:00:00Z',
        verified: false,
        url: 'https://example.com/rssco',
        sentiment: 'POSITIVE',
      }, {
        symbol: 'CLEARCO',
        companyName: 'Clear Company',
        headline: 'No fraud found after review at Clear Company',
        source: 'RSS_NEWS',
        dateIso: '2026-12-27',
        publishedAtUtc: '2026-12-27T07:30:00Z',
        verified: false,
        url: 'https://example.com/clearco',
        sentiment: 'NEUTRAL',
      }],
    });
    writeJson(path.join(rootDir, 'data/research/bulk_block_deals_30d.json'), {
      lastSyncedUtc: '2026-12-27T08:00:00Z',
      deals: [{
        symbol: 'DEALCO',
        date: '2026-12-27',
        dealType: 'BULK',
        buySell: 'SELL',
        clientName: 'Example Fund',
        exchange: 'NSE',
        valueCr: 12,
        quantity: 100000,
        tradePrice: 120,
      }],
    });
    const feed = await buildCatalystsDeskFeed({
      rootDir,
      asOfDate: '2026-12-27',
      nowMs: Date.parse('2026-12-27T09:00:00Z'),
      bridgeUrl: '',
      useBridgeCache: false,
      companyNameBySymbol: new Map([['DEALCO', 'Deal Company']]),
    });
    const rss = feed.items.find((item) => item.symbol === 'RSSCO');
    const deal = feed.items.find((item) => item.symbol === 'DEALCO');
    assert.equal(rss?.newsType, 'OTHER_NEWS');
    assert.equal(rss?.sourceVerification, 'MEDIA_REPORT');
    const negatedRisk = feed.items.find((item) => item.symbol === 'CLEARCO');
    assert.equal(negatedRisk?.newsType, 'OTHER_NEWS');
    assert.equal(negatedRisk?.sentiment, 'NEUTRAL');
    assert.equal(deal?.companyName, 'Deal Company');
    assert.equal(feed.sources.marketAnnouncementScope, 'SHORTLIST_ONLY');
    assert.equal(feed.sources.marketAnnouncementShortlistCount, 12);
    assert.equal(feed.sources.bulkBlockDealSymbols, 1);
  } finally {
    clearCatalystBridgeCacheForTests();
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test('corrupt primary Catalyst news snapshot falls back to the last known-good backup', async () => {
  clearCatalystBridgeCacheForTests();
  const rootDir = makeTmpWorkspace();
  try {
    const primary = path.join(rootDir, 'data/research/daily_stock_news_cache.json');
    fs.mkdirSync(path.dirname(primary), { recursive: true });
    fs.writeFileSync(primary, '{broken json', 'utf8');
    writeJson(`${primary}.bak`, {
      fetchedAtUtc: '2026-12-27T08:00:00Z',
      entries: {
        BACKUPCO: {
          symbol: 'BACKUPCO',
          companyName: 'Backup Company',
          fetchedAtUtc: '2026-12-27T08:00:00Z',
          items: [{
            headline: 'Backup Company reports strong profit growth',
            source: 'Google News',
            publishedAtUtc: '2026-12-27T07:00:00Z',
            classification: 'POSITIVE',
            isRiskAlert: false,
            url: 'https://example.com/backupco',
          }],
        },
      },
    });
    const feed = await buildCatalystsDeskFeed({
      rootDir,
      asOfDate: '2026-12-27',
      nowMs: Date.parse('2026-12-27T09:00:00Z'),
      bridgeUrl: '',
      useBridgeCache: false,
    });
    assert.equal(feed.items.some((item) => item.symbol === 'BACKUPCO'), true);
  } finally {
    clearCatalystBridgeCacheForTests();
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test('feed enforces intraday point-in-time cutoff and sorts same-day items by publication instant', async () => {
  clearCatalystBridgeCacheForTests();
  const rootDir = makeTmpWorkspace();
  const nowMs = Date.parse('2026-12-26T06:00:00Z');
  try {
    const makeEntry = (symbol: string, headline: string, publishedAtUtc: string, category?: string) => ({
      symbol,
      fetchedAtUtc: '2026-12-26T05:30:00Z',
      items: [{ headline, source: 'Test News', publishedAtUtc, ...(category ? { category } : {}) }],
    });
    writeJson(path.join(rootDir, 'data/research/daily_stock_news_cache.json'), {
      entries: {
        NEW_EARNINGS: makeEntry('NEW_EARNINGS', 'Company announces quarterly financial results', '2026-12-26T05:00:00Z', 'EARNINGS_RESULTS'),
        OLD_ORDER: makeEntry('OLD_ORDER', 'Company wins new contract', '2026-12-26T01:00:00Z'),
        IST_CROSSOVER: makeEntry('IST_CROSSOVER', 'Company announces dividend payout', '2026-12-25T20:00:00Z', 'DIVIDEND_BUYBACK'),
        FUTURE: makeEntry('FUTURE', 'Company announces results later today', '2026-12-26T13:30:00'),
      },
    });
    const feed = await buildCatalystsDeskFeed({
      rootDir,
      days: 1,
      type: 'ALL',
      asOfDate: '2026-12-26',
      nowMs,
      scannerPassSymbols: new Set(),
      bridgeUrl: '',
      useBridgeCache: false,
    });
    assert.equal(feed.pitExcludedCount, 1, 'same-day future publication instant must be excluded');
    assert.equal(feed.items.some((item) => item.symbol === 'FUTURE'), false);
    assert.equal(feed.items.find((item) => item.symbol === 'IST_CROSSOVER')?.publishedAt, '2026-12-26');
    assert.deepEqual(
      feed.items.map((item) => item.symbol),
      ['NEW_EARNINGS', 'OLD_ORDER', 'IST_CROSSOVER'],
      'timestamped items must be ordered newest-first before type-priority tie-breaking',
    );
  } finally {
    clearCatalystBridgeCacheForTests();
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test('buildDedupeKey normalizes syndicated publisher labels and common financial notation', () => {
  assert.equal(
    buildDedupeKey('TCS', '2026-12-23', 'PTI: TCS wins an order worth ₹500 crore - Economic Times'),
    buildDedupeKey('TCS', '2026-12-23', 'TCS wins an order worth Rs 500 cr')
  );
  assert.notEqual(
    buildDedupeKey('TCS', '2026-12-23', 'TCS wins an order worth Rs 500 cr'),
    buildDedupeKey('INFY', '2026-12-23', 'TCS wins an order worth Rs 500 cr')
  );
  assert.notEqual(
    buildDedupeKey('TCS', '2026-12-23', 'TCS wins an order worth Rs 500 cr'),
    buildDedupeKey('TCS', '2026-12-24', 'TCS wins an order worth Rs 500 cr')
  );
});

test('cached negation-aware stock-news classifications take precedence over broad Catalyst keywords', () => {
  assert.deepEqual(
    classifyCatalystCandidate({
      symbol: 'SAFE',
      headline: 'Company denies fraud allegations and says no wrongdoing occurred',
      source: 'Google News',
      sourceKind: 'NEWS_CACHE',
      classificationHint: 'NEUTRAL',
      isRiskAlertHint: false,
    }),
    { catalystType: 'ANNOUNCEMENT', sentiment: 'NEUTRAL' }
  );
  assert.deepEqual(
    classifyCatalystCandidate({
      symbol: 'RISK',
      headline: 'Company faces fraud investigation',
      source: 'Google News',
      sourceKind: 'NEWS_CACHE',
      classificationHint: 'NEGATIVE',
      isRiskAlertHint: true,
    }),
    { catalystType: 'NEWS_NEG', sentiment: 'BEARISH' }
  );
  assert.deepEqual(
    classifyCatalystCandidate({
      symbol: 'MIXED',
      headline: 'Company reports growth but faces a regulatory penalty',
      source: 'Google News',
      sourceKind: 'NEWS_CACHE',
      classificationHint: 'MIXED',
      isRiskAlertHint: true,
    }),
    { catalystType: 'NEWS_NEG', sentiment: 'BEARISH' }
  );
});

test('classifyCatalystCandidate deterministically classifies news, filings, order wins, and bulk/FII deals', () => {
  assert.deepEqual(
    classifyCatalystCandidate({
      symbol: 'LT',
      headline: 'L&T bags mega order worth Rs 3,500 crore from Middle East client',
      source: 'NSE Filing',
      sourceKind: 'MARKET_ANNOUNCEMENT',
    }),
    { catalystType: 'ORDER_WIN', sentiment: 'BULLISH' }
  );

  assert.deepEqual(
    classifyCatalystCandidate({
      symbol: 'BACKLOG',
      headline: "Company's order book stands at Rs 5,000 crore with pending orders",
      categoryHint: 'ORDER_WIN',
      source: 'News RSS',
      sourceKind: 'NEWS_CACHE',
    }),
    { catalystType: 'ANNOUNCEMENT', sentiment: 'NEUTRAL' }
  );

  assert.deepEqual(
    classifyCatalystCandidate({
      symbol: 'NEWORDER',
      headline: 'Company wins order worth Rs 500 crore and expands its order book',
      categoryHint: 'ORDER_WIN',
      source: 'News RSS',
      sourceKind: 'NEWS_CACHE',
    }),
    { catalystType: 'ORDER_WIN', sentiment: 'BULLISH' }
  );

  assert.deepEqual(
    classifyCatalystCandidate({
      symbol: 'XYZ',
      headline: 'Company bags a new order but the contract is later cancelled',
      categoryHint: 'ORDER_WIN',
      source: 'News RSS',
      sourceKind: 'NEWS_CACHE',
    }),
    { catalystType: 'NEWS_NEG', sentiment: 'BEARISH' }
  );

  assert.deepEqual(
    classifyCatalystCandidate({
      symbol: 'ABC',
      headline: 'Customer terminated the company order after award',
      source: 'NSE Filing',
      sourceKind: 'MARKET_ANNOUNCEMENT',
    }),
    { catalystType: 'NEWS_NEG', sentiment: 'BEARISH' }
  );

  assert.deepEqual(
    classifyCatalystCandidate({
      symbol: 'SAFE',
      headline: 'Company says order is not cancelled and remains active',
      categoryHint: 'ORDER_WIN',
      source: 'NSE Filing',
      sourceKind: 'MARKET_ANNOUNCEMENT',
    }),
    { catalystType: 'ANNOUNCEMENT', sentiment: 'NEUTRAL' }
  );

  assert.deepEqual(
    classifyCatalystCandidate({
      symbol: 'CANCELWORD',
      headline: 'Company cancels order after award',
      categoryHint: 'ORDER_WIN',
      source: 'News RSS',
      sourceKind: 'NEWS_CACHE',
    }),
    { catalystType: 'NEWS_NEG', sentiment: 'BEARISH' }
  );

  assert.deepEqual(
    classifyCatalystCandidate({
      symbol: 'CANCELNOUN',
      headline: 'Company announces cancellation of awarded contract',
      categoryHint: 'ORDER_WIN',
      source: 'NSE Filing',
      sourceKind: 'MARKET_ANNOUNCEMENT',
    }),
    { catalystType: 'NEWS_NEG', sentiment: 'BEARISH' }
  );

  assert.deepEqual(
    classifyCatalystCandidate({
      symbol: 'NOCANCEL',
      headline: 'Company wins major order; no cancellation of the active contract',
      categoryHint: 'ORDER_WIN',
      source: 'NSE Filing',
      sourceKind: 'MARKET_ANNOUNCEMENT',
    }),
    { catalystType: 'ORDER_WIN', sentiment: 'BULLISH' }
  );

  assert.deepEqual(
    classifyCatalystCandidate({
      symbol: 'SYRMA',
      headline: 'BLOCK BUY: SBI MUTUAL FUND',
      source: 'NSE BLOCK Deal',
      sourceKind: 'BULK_BLOCK_DEAL',
      buySell: 'BUY',
      clientName: 'SBI MUTUAL FUND',
      valueCr: 710.64,
    }),
    { catalystType: 'FII_DII_BUY', sentiment: 'BULLISH' }
  );

  assert.deepEqual(
    classifyCatalystCandidate({
      symbol: 'ABC',
      headline: 'BULK SELL: ALPHA TRADERS',
      source: 'NSE BULK Deal',
      sourceKind: 'BULK_BLOCK_DEAL',
      buySell: 'SELL',
      clientName: 'ALPHA TRADERS',
    }),
    { catalystType: 'BULK_BLOCK_DEAL', sentiment: 'NEUTRAL' }
  );

  assert.deepEqual(
    classifyCatalystCandidate({
      symbol: 'ORDINARYBUY',
      headline: 'BULK BUY: ALPHA TRADERS',
      source: 'NSE BULK Deal',
      sourceKind: 'BULK_BLOCK_DEAL',
      buySell: 'BUY',
      clientName: 'ALPHA TRADERS',
    }),
    { catalystType: 'BULK_BLOCK_DEAL', sentiment: 'NEUTRAL' }
  );

  assert.deepEqual(
    classifyCatalystCandidate({
      symbol: 'BANKNAME',
      headline: 'BLOCK BUY: BANK XYZ LIMITED',
      source: 'NSE BLOCK Deal',
      sourceKind: 'BULK_BLOCK_DEAL',
      buySell: 'BUY',
      clientName: 'BANK XYZ LIMITED',
    }),
    { catalystType: 'BULK_BLOCK_DEAL', sentiment: 'NEUTRAL' }
  );

  assert.deepEqual(
    classifyCatalystCandidate({
      symbol: 'KNOWNBANK',
      headline: 'BLOCK BUY: HDFC BANK LIMITED',
      source: 'NSE BLOCK Deal',
      sourceKind: 'BULK_BLOCK_DEAL',
      buySell: 'BUY',
      clientName: 'HDFC BANK LIMITED',
    }),
    { catalystType: 'FII_DII_BUY', sentiment: 'BULLISH' }
  );

  assert.equal(
    matchesFilterType(
      { catalystType: 'BULK_BLOCK_DEAL', sentiment: 'NEUTRAL', newsType: 'BLOCK_DEAL' },
      'BEARISH_NEWS'
    ),
    false
  );
  assert.equal(
    matchesFilterType(
      { catalystType: 'BULK_BLOCK_DEAL', sentiment: 'NEUTRAL', newsType: 'BLOCK_DEAL' },
      'BULLISH_NEWS'
    ),
    false
  );

  assert.deepEqual(
    classifyCatalystCandidate({
      symbol: 'INFY',
      headline: 'Q3 FY27 unaudited financial results — net profit rises 12%',
      source: 'BSE Filing',
      sourceKind: 'MARKET_ANNOUNCEMENT',
    }),
    { catalystType: 'EARNINGS', sentiment: 'BULLISH' }
  );

  assert.deepEqual(
    classifyCatalystCandidate({
      symbol: 'REGULATED',
      headline: 'Company receives SEBI order imposing Rs 5 crore penalty',
      categoryHint: 'ORDER_WIN',
      source: 'News RSS',
      sourceKind: 'NEWS_CACHE',
    }),
    { catalystType: 'NEWS_NEG', sentiment: 'BEARISH' }
  );

  assert.deepEqual(
    classifyCatalystCandidate({
      symbol: 'XYZ',
      headline: 'Company receives SEBI show cause notice and Rs 5 crore penalty',
      source: 'News RSS',
      sourceKind: 'NEWS_CACHE',
    }),
    { catalystType: 'NEWS_NEG', sentiment: 'BEARISH' }
  );

  const decliningResults = [
    'Q3 FY27 results: revenue declines 18% year over year',
    'Quarterly results: EPS falls 22% from last year',
    'Financial results: EBITDA drops 15% sequentially',
    'Q3 FY27 results: revenue declined 18% year over year',
    'Quarterly results: EPS fell 22% from last year',
    'Financial results: EBITDA contracted 15% sequentially',
    'Q3 results: PAT dropped 10% year over year',
    'Results: net profit decreased 12% year over year',
  ];
  for (const headline of decliningResults) {
    assert.deepEqual(
      classifyCatalystCandidate({
        symbol: 'WEAKRESULTS',
        headline,
        source: 'Exchange filing',
        sourceKind: 'MARKET_ANNOUNCEMENT',
      }),
      { catalystType: 'EARNINGS', sentiment: 'BEARISH' },
      headline
    );
  }
});

test('an upstream ORDER_WIN hint alone cannot create a bullish confirmed award', () => {
  assert.deepEqual(
    classifyCatalystCandidate({
      symbol: 'HINTONLY',
      headline: 'Company announces a routine board meeting next week',
      categoryHint: 'ORDER_WIN',
      sentimentHint: 'BULLISH',
      source: 'Catalyst Bridge Feed',
      sourceKind: 'BRIDGE_FEED',
    }),
    { catalystType: 'ANNOUNCEMENT', sentiment: 'NEUTRAL' }
  );
});

test('unverified Bridge sentiment hints cannot classify neutral headlines without textual evidence', () => {
  const neutralHeadline = 'Company announces a routine board meeting next week';

  assert.deepEqual(
    classifyCatalystCandidate({
      symbol: 'BRIDGEBULL',
      headline: neutralHeadline,
      sentimentHint: 'BULLISH',
      source: 'Catalyst Bridge Feed',
      sourceKind: 'BRIDGE_FEED',
    }),
    { catalystType: 'ANNOUNCEMENT', sentiment: 'NEUTRAL' }
  );

  assert.deepEqual(
    classifyCatalystCandidate({
      symbol: 'BRIDGEBEAR',
      headline: neutralHeadline,
      sentimentHint: 'BEARISH',
      source: 'Catalyst Bridge Feed',
      sourceKind: 'BRIDGE_FEED',
    }),
    { catalystType: 'ANNOUNCEMENT', sentiment: 'NEUTRAL' }
  );

  // Other source contracts retain their existing sentiment-hint behavior.
  assert.deepEqual(
    classifyCatalystCandidate({
      symbol: 'CACHEBULL',
      headline: neutralHeadline,
      sentimentHint: 'BULLISH',
      source: 'Cached Stock News',
      sourceKind: 'NEWS_CACHE',
    }),
    { catalystType: 'NEWS_POS', sentiment: 'BULLISH' }
  );

  // Explicit headline evidence still determines sentiment for Bridge rows.
  assert.deepEqual(
    classifyCatalystCandidate({
      symbol: 'BRIDGEEVIDENCE',
      headline: 'Company announces dividend payout',
      sentimentHint: 'BEARISH',
      source: 'Catalyst Bridge Feed',
      sourceKind: 'BRIDGE_FEED',
    }),
    { catalystType: 'NEWS_POS', sentiment: 'BULLISH' }
  );
});

test('unverified Bridge category hints cannot classify neutral headlines without textual evidence', () => {
  const neutralHeadline = 'Company announces a routine board meeting next week';
  const untrustedCategories = [
    'EARNINGS',
    'EARNINGS_RESULTS',
    'RISK_ALERT',
    'DIVIDEND_BUYBACK',
    'M_AND_A_CAPEX',
    'REGULATORY_FDA',
  ];

  for (const categoryHint of untrustedCategories) {
    assert.deepEqual(
      classifyCatalystCandidate({
        symbol: 'BRIDGECATEGORY',
        headline: neutralHeadline,
        categoryHint,
        sentimentHint: 'BULLISH',
        source: 'Catalyst Bridge Feed',
        sourceKind: 'BRIDGE_FEED',
      }),
      { catalystType: 'ANNOUNCEMENT', sentiment: 'NEUTRAL' },
      categoryHint
    );
  }

  // Explicit headline evidence still wins over a conflicting Bridge category hint.
  assert.deepEqual(
    classifyCatalystCandidate({
      symbol: 'BRIDGEPOSITIVE',
      headline: 'Company announces dividend payout',
      categoryHint: 'RISK_ALERT',
      source: 'Catalyst Bridge Feed',
      sourceKind: 'BRIDGE_FEED',
    }),
    { catalystType: 'NEWS_POS', sentiment: 'BULLISH' }
  );
  assert.deepEqual(
    classifyCatalystCandidate({
      symbol: 'BRIDGENEGATIVE',
      headline: 'Company receives SEBI penalty',
      categoryHint: 'DIVIDEND_BUYBACK',
      source: 'Catalyst Bridge Feed',
      sourceKind: 'BRIDGE_FEED',
    }),
    { catalystType: 'NEWS_NEG', sentiment: 'BEARISH' }
  );
});

test('classifyCatalystCandidate requires a confirmed award, not a bare work/purchase-order reference or L1 status', () => {
  const nonWins = [
    {
      headline: 'Company reports its existing work order book is worth Rs 500 crore',
      categoryHint: 'ORDER_WIN',
    },
    {
      headline: 'Company has pending purchase orders worth Rs 250 crore',
      categoryHint: 'ORDER_WIN',
    },
    {
      headline: 'Company emerges as L1 bidder for a government tender',
      categoryHint: 'ORDER_WIN',
    },
    {
      headline: 'Company is the lowest bidder for a new project',
    },
    {
      headline: "Company's LOA is pending from the authority",
      categoryHint: 'ORDER_WIN',
    },
    {
      headline: 'Company awaits letter of award for the project',
      categoryHint: 'ORDER_WIN',
    },
    {
      headline: 'Company expects to receive LOA next month',
      categoryHint: 'ORDER_WIN',
    },
    {
      headline: 'Company has not yet received the letter of award',
      categoryHint: 'ORDER_WIN',
    },
  ];

  for (const candidate of nonWins) {
    assert.deepEqual(
      classifyCatalystCandidate({
        symbol: 'TENDERSTAGE',
        source: 'News report',
        sourceKind: 'NEWS_CACHE',
        ...candidate,
      }),
      { catalystType: 'ANNOUNCEMENT', sentiment: 'NEUTRAL' },
      candidate.headline
    );
  }

  const confirmedAwards = [
    'Company secures major work order worth Rs 300 crore',
    'Company receives purchase order worth Rs 120 crore',
    'Company wins work order after being selected as L1 bidder',
    'Company bags letter of award for defence radar project',
    'Company receives LOA from Indian Railways',
  ];

  for (const headline of confirmedAwards) {
    assert.deepEqual(
      classifyCatalystCandidate({
        symbol: 'CONFIRMED',
        headline,
        source: 'NSE Filing',
        sourceKind: 'MARKET_ANNOUNCEMENT',
      }),
      { catalystType: 'ORDER_WIN', sentiment: 'BULLISH' },
      headline
    );
  }
});

test('buildCatalystsDeskFeed defaults its as-of date to the Indian calendar day', async () => {
  clearCatalystBridgeCacheForTests();
  const rootDir = makeTmpWorkspace();
  // 01:30 IST on 26 Dec is still 20:00 UTC on 25 Dec.
  const nowMs = Date.parse('2026-12-25T20:00:00Z');

  try {
    writeJson(path.join(rootDir, 'data/research/daily_stock_news_cache.json'), {
      entries: {
        ISTDAY: {
          symbol: 'ISTDAY',
          companyName: 'Indian Calendar Test Corp',
          fetchedAtUtc: '2026-12-25T20:00:00Z',
          items: [{
            headline: 'Indian Calendar Test Corp announces a new project',
            source: 'Test News',
            dateIso: '2026-12-26',
          }],
        },
      },
    });

    const feed = await buildCatalystsDeskFeed({
      rootDir,
      days: 7,
      nowMs,
      bridgeUrl: '',
      useBridgeCache: false,
    });

    assert.equal(feed.asOfDate, '2026-12-26');
    assert.equal(feed.items.some((item) => item.symbol === 'ISTDAY'), true);
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test('buildCatalystsDeskFeed keeps similar news visible, labels it, preserves publication time, and enforces PIT/source guards', async () => {
  clearCatalystBridgeCacheForTests();
  const rootDir = makeTmpWorkspace();
  const nowMs = Date.parse('2026-12-23T12:00:00Z');

  try {
    writeJson(path.join(rootDir, 'data/research/daily_stock_news_cache.json'), {
      entries: {
        NONSCAN: {
          symbol: 'NONSCAN',
          companyName: 'Non Scanner Corp',
          fetchedAtUtc: '2026-12-23T11:00:00Z',
          items: [
            {
              headline: 'Non Scanner Corp bags order worth Rs 400 crore',
              source: 'News RSS',
              dateIso: '2026-12-22',
              publishedAtUtc: '2026-12-22T08:15:00Z',
              url: 'https://example.com/news1',
            },
            {
              // Similar syndicated headline (different punctuation/case) stays visible and is labelled
              headline: 'NON SCANNER CORP bags order worth Rs. 400 crore!',
              source: 'Duplicate Wire',
              dateIso: '2026-12-22',
            },
            {
              // Undated -> fail-closed exclude
              headline: 'Undated rumor headline',
              source: 'Wire',
            },
            {
              // Future dated -> fail-closed exclude
              headline: 'Future dated leaked announcement',
              source: 'Wire',
              dateIso: '2026-12-25',
            },
            {
              // Outside 7D window -> excluded
              headline: 'Very old Q1 filing',
              source: 'Wire',
              dateIso: '2026-11-20',
            },
          ],
        },
      },
    });

    writeJson(path.join(rootDir, 'data/research/market_announcements_cache.json'), {
      fetchedAtUtc: '2026-12-23T10:30:00Z',
      items: [
        {
          symbol: 'PASSCO',
          companyName: 'Scanner Pass Co',
          exchange: 'NSE',
          source: 'NSE_FILING',
          verified: true,
          url: 'https://www.nseindia.com/get-quotes/equity?symbol=PASSCO',
          headline: 'Penalty imposed by regulatory authority — show cause notice',
          publishedAtUtc: '2026-12-23T08:00:00Z',
          category: 'RISK_ALERT',
          sentiment: 'NEGATIVE',
        },
        {
          symbol: 'RSSCO',
          companyName: 'RSS Media Corp',
          exchange: 'NSE',
          source: 'RSS_NEWS',
          verified: false,
          headline: 'RSS media reports new partnership for RSSCO',
          publishedAtUtc: '2026-12-23T08:30:00Z',
          category: 'GENERAL_CORP',
          sentiment: 'NEUTRAL',
        },
      ],
    });

    const validOfflineRows = [
      {
        filingId: 'BSE_OK_1',
        exchange: 'BSE',
        symbol: 'RELIANCE',
        headline: 'Reliance Industries secures major work order of Rs 2,500 crore',
        category: 'ORDER_WIN',
        publishedAtUtc: '2026-12-23T09:30:00Z',
        sourceUrl: 'https://www.bseindia.com/xml-data/corpfiling/AttachLive/demo.pdf',
      },
    ];
    const sha256 = crypto
      .createHash('sha256')
      .update(JSON.stringify(validOfflineRows))
      .digest('hex');
    writeJson(path.join(rootDir, 'data/staging/offline_announcements_import.json'), {
      schemaVersion: 'v1.0',
      asOfUtc: '2026-12-23T23:59:59Z',
      rows: validOfflineRows,
      sha256,
    });

    writeJson(path.join(rootDir, 'data/research/bulk_block_deals_30d.json'), {
      lastSyncedUtc: '2026-12-23T09:00:00Z',
      deals: [
        {
          date: '2026-12-21',
          dealType: 'BLOCK',
          symbol: 'SYRMA',
          clientName: 'SBI MUTUAL FUND',
          buySell: 'BUY',
          quantity: 100000,
          tradePrice: 1500,
          valueCr: 15.0,
          exchange: 'NSE',
        },
      ],
    });

    const feed = await buildCatalystsDeskFeed({
      rootDir,
      days: 7,
      type: 'ALL',
      asOfDate: '2026-12-23',
      nowMs,
      scannerPassSymbols: new Set(['PASSCO']),
      bridgeUrl: '',
      useBridgeCache: false,
    });

    assert.equal(feed.readOnly, true);
    assert.equal(feed.zeroTechnicalFilters, true);
    assert.equal(feed.freshness, 'EOD_FALLBACK');
    assert.equal(feed.dedupedOutCount, 0);
    assert.equal(feed.similarNewsCount, 2);
    assert.equal(feed.pitExcludedCount, 2);
    assert.equal(feed.counts.all, 6);
    assert.equal(feed.counts.scannerPass, 1);
    assert.equal(feed.counts.notInScanner, 5);
    assert.equal(feed.counts.orderWin, 3);
    assert.equal(feed.counts.fiiDiiBuy, 1);
    assert.equal(feed.counts.bearish, 1);

    // Newest-first ordering
    assert.equal(feed.items[0].publishedAt, '2026-12-23');
    assert.equal(feed.items[feed.items.length - 1].publishedAt, '2026-12-21');

    const similarRows = feed.items.filter((it) => it.symbol === 'NONSCAN');
    assert.equal(similarRows.length, 2);
    assert.ok(similarRows.every((it) => it.similarNews));
    assert.notEqual(similarRows[0].id, similarRows[1].id);
    assert.equal(similarRows.find((it) => it.publishedAtDateTime)?.publishedAtDateTime, '2026-12-22T08:15:00.000Z');
    assert.equal(feed.items.find((it) => it.symbol === 'RSSCO')?.publishedAtDateTime, '2026-12-23T08:30:00.000Z');

    // NOT_IN_SCANNER rows remain visible alongside SCANNER_PASS
    assert.ok(feed.items.some((it) => it.symbol === 'NONSCAN' && it.scannerStatus === 'NOT_IN_SCANNER'));
    assert.ok(feed.items.some((it) => it.symbol === 'PASSCO' && it.scannerStatus === 'SCANNER_PASS'));
    assert.ok(feed.items.some((it) => it.symbol === 'RELIANCE' && it.sourceKind === 'OFFLINE_ANNOUNCEMENT'));
    assert.equal(feed.items.find((it) => it.symbol === 'NONSCAN')?.sourceVerification, 'MEDIA_REPORT');
    assert.equal(feed.items.find((it) => it.symbol === 'PASSCO')?.sourceVerification, 'EXCHANGE_VERIFIED');
    assert.equal(feed.items.find((it) => it.symbol === 'RSSCO')?.sourceVerification, 'MEDIA_REPORT');
    assert.equal(feed.items.find((it) => it.symbol === 'RELIANCE')?.sourceVerification, 'STAGING_HASH_VERIFIED');
    assert.equal(feed.items.find((it) => it.symbol === 'SYRMA')?.sourceVerification, 'DEAL_DATA');

    // Tampered SHA-256 offline announcements must be ignored fail-closed
    writeJson(path.join(rootDir, 'data/staging/offline_announcements_import.json'), {
      schemaVersion: 'v1.0',
      asOfUtc: '2026-12-23T23:59:59Z',
      rows: validOfflineRows,
      sha256: 'deadbeef',
    });
    const feedTampered = await buildCatalystsDeskFeed({
      rootDir,
      days: 7,
      type: 'ALL',
      asOfDate: '2026-12-23',
      nowMs,
      scannerPassSymbols: new Set(['PASSCO']),
      bridgeUrl: '',
      useBridgeCache: false,
    });
    assert.equal(feedTampered.items.some((it) => it.sourceKind === 'OFFLINE_ANNOUNCEMENT'), false);
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test('buildCatalystsDeskFeed fails closed on HTTP 502 bridge outage and never marks cached data as LIVE', async () => {
  clearCatalystBridgeCacheForTests();
  const rootDir = makeTmpWorkspace();
  const nowMs = Date.parse('2026-12-23T12:00:00Z');

  try {
    writeJson(path.join(rootDir, 'data/research/market_announcements_cache.json'), {
      fetchedAtUtc: '2026-12-23T11:00:00Z',
      items: [
        {
          symbol: 'TCS',
          exchange: 'NSE',
          source: 'NSE_FILING',
          headline: 'TCS announces dividend payout for shareholders',
          publishedAtUtc: '2026-12-23T10:00:00Z',
        },
      ],
    });
    writeJson(path.join(rootDir, 'data/research/daily_stock_news_cache.json'), {
      entries: {
        INFY: {
          symbol: 'INFY',
          fetchedAtUtc: '2026-12-20T11:00:00Z',
          items: [{
            headline: 'Infosys announces a new strategic partnership',
            source: 'Moneycontrol',
            dateIso: '2026-12-23',
            url: 'https://example.com/infy',
          }],
        },
      },
    });

    const mock502Fetch: typeof fetch = async () =>
      new Response('Bad Gateway', { status: 502 });

    const res502 = await buildCatalystsDeskFeed({
      rootDir,
      days: 7,
      type: 'ALL',
      asOfDate: '2026-12-23',
      nowMs,
      bridgeUrl: 'https://script.google.com/macros/s/demo/exec',
      fetchFn: mock502Fetch,
      useBridgeCache: false,
    });

    assert.equal(res502.freshness, 'NETWORK_BLOCKED_502_CACHED_FALLBACK');
    assert.equal(res502.sources.bridgeStatus, 'NETWORK_BLOCKED_502');
    assert.equal(res502.items.length, 2);
    assert.equal(res502.items.find((item) => item.symbol === 'TCS')?.freshness, 'EOD_FALLBACK');
    assert.equal(res502.items.find((item) => item.symbol === 'INFY')?.freshness, 'CACHED_STALE');

    // Without bridge and cache > 24h old -> CACHED_STALE (never LIVE)
    const resStale = await buildCatalystsDeskFeed({
      rootDir,
      days: 7,
      type: 'ALL',
      asOfDate: '2026-12-23',
      nowMs,
      bridgeUrl: '',
      useBridgeCache: false,
    });
    assert.equal(resStale.freshness, 'CACHED_STALE');
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});


test('buildCatalystsDeskFeed reports freshness independently for each local cache source', async () => {
  clearCatalystBridgeCacheForTests();
  const rootDir = makeTmpWorkspace();
  const nowMs = Date.parse('2026-12-23T12:00:00Z');

  try {
    writeJson(path.join(rootDir, 'data/research/daily_stock_news_cache.json'), {
      entries: {
        INFY: {
          symbol: 'INFY',
          fetchedAtUtc: '2026-12-20T11:00:00Z',
          items: [{
            headline: 'Infosys announces a new strategic partnership',
            source: 'Moneycontrol',
            dateIso: '2026-12-23',
            url: 'https://example.com/infy',
          }],
        },
      },
    });
    writeJson(path.join(rootDir, 'data/research/market_announcements_cache.json'), {
      fetchedAtUtc: '2026-12-23T11:00:00Z',
      items: [{
        symbol: 'TCS',
        exchange: 'NSE',
        source: 'NSE_FILING',
        verified: true,
        headline: 'TCS announces a new dividend payout',
        publishedAtUtc: '2026-12-23T10:00:00Z',
      }],
    });

    const feed = await buildCatalystsDeskFeed({
      rootDir,
      days: 7,
      type: 'ALL',
      asOfDate: '2026-12-23',
      nowMs,
      bridgeUrl: '',
      useBridgeCache: false,
    });

    assert.equal(feed.freshness, 'CACHED_STALE');
    assert.equal(feed.items.find((item) => item.symbol === 'INFY')?.freshness, 'CACHED_STALE');
    assert.equal(feed.items.find((item) => item.symbol === 'TCS')?.freshness, 'EOD_FALLBACK');
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test('buildCatalystsDeskFeed keeps live bridge rows separate from local cached freshness', async () => {
  clearCatalystBridgeCacheForTests();
  const rootDir = makeTmpWorkspace();
  const nowMs = Date.parse('2026-12-23T12:00:00Z');

  try {
    writeJson(path.join(rootDir, 'data/research/market_announcements_cache.json'), {
      fetchedAtUtc: '2026-12-23T11:00:00Z',
      items: [
        {
          symbol: 'TCS',
          exchange: 'NSE',
          source: 'NSE_FILING',
          headline: 'TCS announces dividend payout for shareholders',
          publishedAtUtc: '2026-12-23T10:00:00Z',
        },
      ],
    });

    const mockLiveBridge: typeof fetch = async (_input, init) => {
      assert.equal(init?.redirect, 'error', 'Bridge fetch must reject redirects');
      return new Response(
        JSON.stringify({
          schemaVersion: 'catalyst-bridge-3.5',
          freshness: 'LIVE',
          generatedAtUtc: '2026-12-23T11:55:00Z',
          items: [
            {
              symbol: 'INFY',
              headline: 'Infosys announces strategic partnership',
              publishedAt: '2026-12-23',
              source: 'Apps Script Catalyst Bridge',
              category: 'M_AND_A_CAPEX',
              url: 'https://example.com/infy',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const feed = await buildCatalystsDeskFeed({
      rootDir,
      days: 7,
      type: 'ALL',
      asOfDate: '2026-12-23',
      nowMs,
      bridgeUrl: 'https://script.google.com/macros/s/demo/exec',
      fetchFn: mockLiveBridge,
      useBridgeCache: false,
    });

    assert.equal(feed.freshness, 'MIXED_LIVE_EOD');
    assert.equal(feed.items.length, 2);
    assert.equal(feed.items.find((it) => it.symbol === 'INFY')?.freshness, 'LIVE');
    assert.equal(feed.items.find((it) => it.symbol === 'TCS')?.freshness, 'EOD_FALLBACK');
    assert.match(feed.freshnessReason, /1 live rows/);
    assert.match(feed.freshnessReason, /1 local cached rows are marked EOD_FALLBACK/);
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});


test('buildCatalystsDeskFeed never labels an in-memory bridge cache hit as LIVE', async () => {
  clearCatalystBridgeCacheForTests();
  const rootDir = makeTmpWorkspace();
  const nowMs = Date.parse('2026-12-23T12:00:00Z');
  const bridgeUrl = 'https://script.google.com/macros/s/demo/exec';
  const liveFetch: typeof fetch = async () =>
    new Response(
      JSON.stringify({
        schemaVersion: 'catalyst-bridge-3.5',
        freshness: 'LIVE',
        generatedAtUtc: '2026-12-23T11:55:00Z',
        items: [{
          symbol: 'INFY',
          headline: 'Infosys announces strategic partnership',
          publishedAt: '2026-12-23',
          source: 'Apps Script Catalyst Bridge',
          category: 'M_AND_A_CAPEX',
          url: 'https://example.com/infy',
        }],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  const blockedFetch: typeof fetch = async () => {
    throw new Error('network timeout - should not be called on a valid cache hit');
  };

  try {
    const first = await buildCatalystsDeskFeed({
      rootDir,
      days: 7,
      type: 'ALL',
      asOfDate: '2026-12-23',
      nowMs,
      bridgeUrl,
      fetchFn: liveFetch,
      useBridgeCache: true,
    });
    assert.equal(first.sources.bridgeStatus, 'OK');
    assert.equal(first.items.find((it) => it.symbol === 'INFY')?.freshness, 'LIVE');

    const second = await buildCatalystsDeskFeed({
      rootDir,
      days: 7,
      type: 'ALL',
      asOfDate: '2026-12-23',
      nowMs: nowMs + 60_000,
      bridgeUrl,
      fetchFn: blockedFetch,
      useBridgeCache: true,
    });
    assert.equal(second.sources.bridgeStatus, 'CACHE_HIT');
    assert.equal(second.freshness, 'CACHED_BRIDGE');
    assert.equal(second.items.find((it) => it.symbol === 'INFY')?.freshness, 'CACHED_BRIDGE');
  } finally {
    clearCatalystBridgeCacheForTests();
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});


test('buildCatalystsDeskFeed treats stale or unverifiable Apps Script bridge payloads as cached, never LIVE', async () => {
  clearCatalystBridgeCacheForTests();
  const rootDir = makeTmpWorkspace();
  const nowMs = Date.parse('2026-12-23T12:00:00Z');
  const bridgeUrl = 'https://script.google.com/macros/s/demo/exec';

  try {
    const staleFetch: typeof fetch = async () => new Response(JSON.stringify({
      schemaVersion: 'catalyst-bridge-3.5',
      freshness: 'LIVE',
      generatedAtUtc: '2026-12-21T12:00:00Z',
      items: [{
        symbol: 'INFY',
        headline: 'Infosys announces strategic partnership',
        publishedAt: '2026-12-23',
        source: 'Apps Script Catalyst Bridge',
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });

    const stale = await buildCatalystsDeskFeed({
      rootDir, days: 7, type: 'ALL', asOfDate: '2026-12-23', nowMs,
      bridgeUrl, fetchFn: staleFetch, useBridgeCache: false,
    });
    assert.equal(stale.sources.bridgeStatus, 'STALE_PAYLOAD');
    assert.equal(stale.freshness, 'CACHED_BRIDGE');
    assert.equal(stale.items.find((it) => it.symbol === 'INFY')?.freshness, 'CACHED_BRIDGE');
    assert.match(stale.freshnessReason, /metadata is missing, stale, or not LIVE/);

    clearCatalystBridgeCacheForTests();
    const unverifiedFetch: typeof fetch = async () => new Response(JSON.stringify({
      schemaVersion: 'catalyst-bridge-3.5',
      items: [{
        symbol: 'TCS',
        headline: 'TCS announces dividend payout',
        publishedAt: '2026-12-23',
        source: 'Apps Script Catalyst Bridge',
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    const unverified = await buildCatalystsDeskFeed({
      rootDir, days: 7, type: 'ALL', asOfDate: '2026-12-23', nowMs,
      bridgeUrl, fetchFn: unverifiedFetch, useBridgeCache: false,
    });
    assert.equal(unverified.sources.bridgeStatus, 'STALE_PAYLOAD');
    assert.equal(unverified.items.find((it) => it.symbol === 'TCS')?.freshness, 'CACHED_BRIDGE');
  } finally {
    clearCatalystBridgeCacheForTests();
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});


test('buildCatalystsDeskFeed rejects Bridge responses over the byte limit before JSON parsing', async () => {
  clearCatalystBridgeCacheForTests();
  const rootDir = makeTmpWorkspace();
  const bridgeUrl = 'https://script.google.com/macros/s/demo/exec';
  try {
    const oversizedFetch: typeof fetch = async () =>
      new Response(' '.repeat(1_048_577), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    const result = await buildCatalystsDeskFeed({
      rootDir,
      days: 7,
      asOfDate: '2026-12-23',
      nowMs: Date.parse('2026-12-23T12:00:00Z'),
      bridgeUrl,
      fetchFn: oversizedFetch,
      useBridgeCache: false,
    });
    assert.equal(result.sources.bridgeStatus, 'FETCH_FAILED');
    assert.equal(result.items.some((item) => item.sourceKind === 'BRIDGE_FEED'), false);
  } finally {
    clearCatalystBridgeCacheForTests();
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test('buildCatalystsDeskFeed rejects Bridge arrays above the raw-item limit', async () => {
  clearCatalystBridgeCacheForTests();
  const rootDir = makeTmpWorkspace();
  const bridgeUrl = 'https://script.google.com/macros/s/demo/exec';
  try {
    const oversizedListFetch: typeof fetch = async () =>
      new Response(JSON.stringify({
        schemaVersion: 'catalyst-bridge-3.5',
        freshness: 'LIVE',
        generatedAtUtc: '2026-12-23T12:00:00Z',
        items: Array.from({ length: 2_001 }, (_, index) => ({
          symbol: `TEST${index}`,
          headline: 'Company announces routine update',
          publishedAt: '2026-12-23',
          source: 'Apps Script Catalyst Bridge',
        })),
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    const result = await buildCatalystsDeskFeed({
      rootDir,
      days: 7,
      asOfDate: '2026-12-23',
      nowMs: Date.parse('2026-12-23T12:00:00Z'),
      bridgeUrl,
      fetchFn: oversizedListFetch,
      useBridgeCache: false,
    });
    assert.equal(result.sources.bridgeStatus, 'FETCH_FAILED');
    assert.equal(result.items.some((item) => item.sourceKind === 'BRIDGE_FEED'), false);
  } finally {
    clearCatalystBridgeCacheForTests();
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test('classifyCatalystCandidate rejects negated or unsuccessful order-win claims', () => {
  const cases = [
    {
      headline: 'Company failed to win contract after bidding',
      categoryHint: 'ORDER_WIN',
    },
    {
      headline: 'Company did not secure order from the customer',
    },
    {
      headline: 'No order win for the company after tender evaluation',
      categoryHint: 'ORDER_WIN',
    },
    {
      headline: 'Company tender bid was rejected by the authority',
      categoryHint: 'ORDER_WIN',
    },
  ];

  for (const candidate of cases) {
    assert.deepEqual(
      classifyCatalystCandidate({
        symbol: 'TEST',
        source: 'News report',
        sourceKind: 'NEWS_CACHE',
        ...candidate,
      }),
      { catalystType: 'NEWS_NEG', sentiment: 'BEARISH' },
      candidate.headline
    );
  }

  assert.deepEqual(
    classifyCatalystCandidate({
      symbol: 'SAFE',
      headline: 'Company wins a new contract worth Rs 100 crore',
      categoryHint: 'ORDER_WIN',
      source: 'NSE Filing',
      sourceKind: 'MARKET_ANNOUNCEMENT',
    }),
    { catalystType: 'ORDER_WIN', sentiment: 'BULLISH' }
  );
});


test('buildCatalystsDeskFeed preserves official exchange filing provenance from cached announcement metadata and URLs', async () => {
  clearCatalystBridgeCacheForTests();
  const rootDir = makeTmpWorkspace();
  const nowMs = Date.parse('2026-12-23T12:00:00Z');

  try {
    writeJson(path.join(rootDir, 'data/research/daily_stock_news_cache.json'), {
      entries: {
        BSEPROV: {
          symbol: 'BSEPROV',
          companyName: 'BSE Provenance Corp',
          fetchedAtUtc: '2026-12-23T11:00:00Z',
          items: [
            {
              headline: 'Official BSE filing with provenance metadata',
              source: 'BSE Corporate Announcement',
              kind: 'ANNOUNCEMENT',
              verificationStatus: 'OFFICIAL_FILING',
              dateIso: '2026-12-23',
              url: 'https://www.bseindia.com/xml-data/corpfiling/AttachLive/official.pdf',
            },
            {
              headline: 'Legacy BSE filing without provenance metadata',
              source: 'BSE Corporate Announcement',
              kind: 'ANNOUNCEMENT',
              dateIso: '2026-12-23',
              url: 'https://www.bseindia.com/xml-data/corpfiling/AttachLive/legacy.pdf',
            },
            {
              headline: 'Spoofed BSE filing URL must not be upgraded',
              source: 'BSE Corporate Announcement',
              kind: 'ANNOUNCEMENT',
              verificationStatus: 'OFFICIAL_FILING',
              dateIso: '2026-12-23',
              url: 'https://example.com/not-an-exchange-filing.pdf',
            },
            {
              headline: 'Explicit secondary media status must not be upgraded',
              source: 'BSE Corporate Announcement',
              kind: 'ANNOUNCEMENT',
              verificationStatus: 'SECONDARY_MEDIA',
              dateIso: '2026-12-23',
              url: 'https://www.bseindia.com/xml-data/corpfiling/AttachLive/media.pdf',
            },
            {
              headline: 'Official NSE filing with provenance metadata',
              source: 'NSE Corporate Announcement',
              kind: 'ANNOUNCEMENT',
              verificationStatus: 'OFFICIAL_FILING',
              dateIso: '2026-12-23',
              url: 'https://www.nseindia.com/corporates/announcements/official.pdf',
            },
            {
              headline: 'Spoofed NSE filing URL must not be upgraded',
              source: 'NSE Corporate Announcement',
              kind: 'ANNOUNCEMENT',
              verificationStatus: 'OFFICIAL_FILING',
              dateIso: '2026-12-23',
              url: 'https://example.com/not-an-nse-filing.pdf',
            },
            {
              headline: 'BSE filing URL with credentials must not be upgraded',
              source: 'BSE Corporate Announcement',
              kind: 'ANNOUNCEMENT',
              verificationStatus: 'OFFICIAL_FILING',
              dateIso: '2026-12-23',
              url: 'https://user:pass@www.bseindia.com/xml-data/corpfiling/AttachLive/credentials.pdf',
            },
            {
              headline: 'BSE filing URL with a custom port must not be upgraded',
              source: 'BSE Corporate Announcement',
              kind: 'ANNOUNCEMENT',
              verificationStatus: 'OFFICIAL_FILING',
              dateIso: '2026-12-23',
              url: 'https://www.bseindia.com:8443/xml-data/corpfiling/AttachLive/custom-port.pdf',
            },
            {
              headline: 'NSE filing URL with a custom port must not be upgraded',
              source: 'NSE Corporate Announcement',
              kind: 'ANNOUNCEMENT',
              verificationStatus: 'OFFICIAL_FILING',
              dateIso: '2026-12-23',
              url: 'https://www.nseindia.com:9443/corporates/announcements/custom-port.pdf',
            },
          ],
        },
      },
    });

    const feed = await buildCatalystsDeskFeed({
      rootDir,
      days: 7,
      type: 'ALL',
      asOfDate: '2026-12-23',
      nowMs,
      scannerPassSymbols: new Set(),
      bridgeUrl: '',
      useBridgeCache: false,
    });

    const verificationFor = (headline: string) =>
      feed.items.find((item) => item.headline === headline)?.sourceVerification;

    assert.equal(
      verificationFor('Official BSE filing with provenance metadata'),
      'EXCHANGE_VERIFIED'
    );
    assert.equal(
      verificationFor('Legacy BSE filing without provenance metadata'),
      'EXCHANGE_VERIFIED'
    );
    assert.equal(
      verificationFor('Spoofed BSE filing URL must not be upgraded'),
      'MEDIA_REPORT'
    );
    assert.equal(
      verificationFor('Explicit secondary media status must not be upgraded'),
      'MEDIA_REPORT'
    );
    assert.equal(
      verificationFor('Official NSE filing with provenance metadata'),
      'EXCHANGE_VERIFIED'
    );
    assert.equal(
      verificationFor('Spoofed NSE filing URL must not be upgraded'),
      'MEDIA_REPORT'
    );
    assert.equal(
      verificationFor('BSE filing URL with credentials must not be upgraded'),
      'MEDIA_REPORT'
    );
    assert.equal(
      verificationFor('BSE filing URL with a custom port must not be upgraded'),
      'MEDIA_REPORT'
    );
    assert.equal(
      verificationFor('NSE filing URL with a custom port must not be upgraded'),
      'MEDIA_REPORT'
    );
  } finally {
    clearCatalystBridgeCacheForTests();
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});


test('market-announcement cache requires official exchange source URL before EXCHANGE_VERIFIED', async () => {
  clearCatalystBridgeCacheForTests();
  const rootDir = makeTmpWorkspace();
  const nowMs = Date.parse('2026-12-23T12:00:00Z');
  try {
    writeJson(path.join(rootDir, 'data/research/market_announcements_cache.json'), {
      fetchedAtUtc: '2026-12-23T11:00:00Z',
      items: [
        { symbol: 'BSEOK', exchange: 'BSE', source: 'BSE_FILING', verified: true, url: 'https://www.bseindia.com/filing.pdf', headline: 'Official BSE source URL', publishedAtUtc: '2026-12-23T10:00:00Z' },
        { symbol: 'BSEBAD', exchange: 'BSE', source: 'BSE_FILING', verified: true, url: 'https://evil.example/filing.pdf', headline: 'Spoofed BSE source URL', publishedAtUtc: '2026-12-23T10:00:00Z' },
        { symbol: 'NSEOK', exchange: 'NSE', source: 'NSE_FILING', verified: true, url: 'https://www.nseindia.com/filing.pdf', headline: 'Official NSE source URL', publishedAtUtc: '2026-12-23T10:00:00Z' },
        { symbol: 'NSEARCHIVEOK', exchange: 'NSE', source: 'NSE_FILING', verified: true, attachmentUrl: 'https://nsearchives.nseindia.in/corporate/filing.pdf', headline: 'Official NSE archive URL', publishedAtUtc: '2026-12-23T10:00:00Z' },
        { symbol: 'NSEARCHIVEBAD', exchange: 'NSE', source: 'NSE_FILING', verified: true, attachmentUrl: 'https://attacker.nsearchives.nseindia.in/corporate/filing.pdf', headline: 'Spoofed NSE archive subdomain', publishedAtUtc: '2026-12-23T10:00:00Z' },
        { symbol: 'NSEBAD', exchange: 'NSE', source: 'NSE_FILING', verified: true, url: 'https://evil.example/filing.pdf', headline: 'Spoofed NSE source URL', publishedAtUtc: '2026-12-23T10:00:00Z' },
        { symbol: 'NOURL', exchange: 'BSE', source: 'BSE_FILING', verified: true, headline: 'Missing source URL', publishedAtUtc: '2026-12-23T10:00:00Z' },
        { symbol: 'BSEMISMATCH', exchange: 'NSE', source: 'BSE_FILING', verified: true, url: 'https://www.bseindia.com/mismatch.pdf', headline: 'BSE source conflicts with NSE exchange field', publishedAtUtc: '2026-12-23T10:00:00Z' },
        { symbol: 'NSEMISMATCH', exchange: 'BSE', source: 'NSE_FILING', verified: true, url: 'https://www.nseindia.com/mismatch.pdf', headline: 'NSE source conflicts with BSE exchange field', publishedAtUtc: '2026-12-23T10:00:00Z' },
      ],
    });
    const feed = await buildCatalystsDeskFeed({
      rootDir, days: 7, type: 'ALL', asOfDate: '2026-12-23', nowMs,
      scannerPassSymbols: new Set(), bridgeUrl: '', useBridgeCache: false,
    });
    const verificationFor = (headline: string) =>
      feed.items.find((item) => item.headline === headline)?.sourceVerification;
    assert.equal(verificationFor('Official BSE source URL'), 'EXCHANGE_VERIFIED');
    assert.equal(verificationFor('Spoofed BSE source URL'), 'UNVERIFIED');
    assert.equal(verificationFor('Official NSE source URL'), 'EXCHANGE_VERIFIED');
    assert.equal(verificationFor('Official NSE archive URL'), 'EXCHANGE_VERIFIED');
    assert.equal(verificationFor('Spoofed NSE archive subdomain'), 'UNVERIFIED');
    assert.equal(verificationFor('Spoofed NSE source URL'), 'UNVERIFIED');
    assert.equal(verificationFor('Missing source URL'), 'UNVERIFIED');
    assert.equal(verificationFor('BSE source conflicts with NSE exchange field'), 'UNVERIFIED');
    assert.equal(verificationFor('NSE source conflicts with BSE exchange field'), 'UNVERIFIED');
  } finally {
    clearCatalystBridgeCacheForTests();
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});


test('offline announcement feed consumes only validator-accepted rows and keeps accepted rows beyond the sample cap', async () => {
  clearCatalystBridgeCacheForTests();
  const rootDir = makeTmpWorkspace();
  const nowMs = Date.parse('2026-12-23T12:00:00Z');
  try {
    const acceptedRows = Array.from({ length: 7 }, (_, index) => ({
      filingId: `NSE_ACCEPTED_${index + 1}`,
      exchange: 'NSE',
      symbol: `GOOD${index + 1}`,
      headline: `Company ${index + 1} announces financial results`,
      category: 'FINANCIAL_RESULTS',
      publishedAtUtc: '2026-12-23T09:30:00Z',
      sourceUrl: 'https://www.nseindia.com/filings/accepted.pdf',
    }));
    const rejectedRows = [
      {
        filingId: 'NSE_UNSAFE_URL',
        exchange: 'NSE',
        symbol: 'BADURL',
        headline: 'Company announces financial results',
        category: 'FINANCIAL_RESULTS',
        publishedAtUtc: '2026-12-23T09:35:00Z',
        sourceUrl: 'https://evil.example/forged.pdf',
      },
      {
        filingId: 'NSE_MISSING_CATEGORY',
        exchange: 'NSE',
        symbol: 'BADCAT',
        headline: 'Company announces financial results',
        publishedAtUtc: '2026-12-23T09:40:00Z',
        sourceUrl: 'https://www.nseindia.com/filings/missing-category.pdf',
      },
    ];
    const rows = [...acceptedRows, ...rejectedRows];
    const sha256 = crypto.createHash('sha256').update(JSON.stringify(rows)).digest('hex');
    writeJson(path.join(rootDir, 'data/staging/offline_announcements_import.json'), {
      schemaVersion: 'v1.0',
      asOfUtc: '2026-12-23T23:59:59Z',
      rows,
      sha256,
    });

    const feed = await buildCatalystsDeskFeed({
      rootDir,
      days: 7,
      type: 'ALL',
      asOfDate: '2026-12-23',
      nowMs,
      scannerPassSymbols: new Set(),
      bridgeUrl: '',
      useBridgeCache: false,
    });
    const offlineItems = feed.items.filter((item) => item.sourceKind === 'OFFLINE_ANNOUNCEMENT');
    assert.equal(offlineItems.length, acceptedRows.length);
    assert.deepEqual(
      offlineItems.map((item) => item.symbol).sort(),
      acceptedRows.map((row) => row.symbol).sort()
    );
    assert.equal(offlineItems.some((item) => item.symbol === 'BADURL'), false);
    assert.equal(offlineItems.some((item) => item.symbol === 'BADCAT'), false);
    assert.ok(offlineItems.some((item) => item.symbol === 'GOOD7'));
  } finally {
    clearCatalystBridgeCacheForTests();
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});


test('offline announcement validator enforces strict UTC as-of and publication instants', () => {
  const rootDir = makeTmpWorkspace();
  const filePath = path.join(rootDir, 'data/staging/offline_announcements_import.json');
  const nowMs = Date.parse('2026-12-23T12:00:00Z');
  const baseRow = {
    filingId: 'PIT_1', exchange: 'NSE', symbol: 'PITCO',
    headline: 'PIT test company announces a filing', category: 'GENERAL_CORP',
    publishedAtUtc: '2026-12-23T09:30:00Z',
    sourceUrl: 'https://www.nseindia.com/filings/pit-test.pdf',
  };
  const validate = (overrides: Record<string, unknown> = {}, rowOverrides: Record<string, unknown> = {}) => {
    const rows = [{ ...baseRow, ...rowOverrides }];
    writeJson(filePath, {
      schemaVersion: 'v1.0', asOfUtc: '2026-12-23T23:59:59Z',
      ...overrides, rows,
      sha256: crypto.createHash('sha256').update(JSON.stringify(rows)).digest('hex'),
    });
    return validateOfflineAnnouncementsImport(filePath, { nowMs });
  };
  try {
    const sameDayEod = validate();
    assert.equal(sameDayEod.status, 'VALID');
    assert.equal(sameDayEod.acceptedFilings, 1);
    const historical = validate({ asOfUtc: '2026-12-22T23:59:59Z' });
    assert.equal(historical.status, 'VALID');
    assert.equal(historical.acceptedFilings, 0);
    assert.equal(historical.rejectedPit, 1);
    const missingAsOf = validate({ asOfUtc: undefined });
    assert.equal(missingAsOf.status, 'MISSING_OR_INVALID');
    assert.equal(missingAsOf.acceptedFilings, 0);
    const malformedAsOf = validate({ asOfUtc: '2026-12-23' });
    assert.equal(malformedAsOf.status, 'MISSING_OR_INVALID');
    assert.equal(malformedAsOf.acceptedFilings, 0);
    const futureAsOf = validate({ asOfUtc: '2026-12-24T23:59:59Z' });
    assert.equal(futureAsOf.status, 'MISSING_OR_INVALID');
    assert.equal(futureAsOf.acceptedFilings, 0);
    const malformedPublication = validate({}, { publishedAtUtc: '2026-12-23' });
    assert.equal(malformedPublication.status, 'VALID');
    assert.equal(malformedPublication.acceptedFilings, 0);
    assert.equal(malformedPublication.rejectedPit, 1);
    const futurePublication = validate({}, { publishedAtUtc: '2026-12-23T12:00:01Z' });
    assert.equal(futurePublication.status, 'VALID');
    assert.equal(futurePublication.acceptedFilings, 0);
    assert.equal(futurePublication.rejectedPit, 1);
    // Source authority must match the declared exchange and cannot hide a
    // different authority behind URL credentials or a non-standard port.
    const unsafeSourceCases = [
      { exchange: 'NSE', sourceUrl: 'https://user:pass@www.nseindia.com/filing.pdf' },
      { exchange: 'NSE', sourceUrl: 'https://www.nseindia.com:8443/filing.pdf' },
      { exchange: 'NSE', sourceUrl: 'https://www.bseindia.com/filing.pdf' },
      { exchange: 'BSE', sourceUrl: 'https://nsearchives.nseindia.com/filing.pdf' },
      { exchange: 'NSE', sourceUrl: 'https://attacker.nseindia.in/filing.pdf' },
    ];
    for (const sourceCase of unsafeSourceCases) {
      const rejected = validate({}, sourceCase);
      assert.equal(rejected.status, 'VALID');
      assert.equal(rejected.acceptedFilings, 0);
      assert.equal(rejected.rejectedUnsafeSource, 1);
    }
    const explicitDefaultPort = validate({}, {
      sourceUrl: 'https://www.nseindia.com:443/filing.pdf',
    });
    assert.equal(explicitDefaultPort.acceptedFilings, 1);
    const malformedRows = [
      null,
      'not-an-object',
      42,
      baseRow,
    ];
    writeJson(filePath, {
      schemaVersion: 'v1.0',
      asOfUtc: '2026-12-23T23:59:59Z',
      rows: malformedRows,
      sha256: crypto.createHash('sha256').update(JSON.stringify(malformedRows)).digest('hex'),
    });
    const malformedRowResult = validateOfflineAnnouncementsImport(filePath, { nowMs });
    assert.equal(malformedRowResult.status, 'VALID');
    assert.equal(malformedRowResult.acceptedFilings, 1);
    assert.equal(malformedRowResult.rejectedMissingFields, 3);
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test('market announcement cache bulk/block rows are deal data, not bullish or bearish company news', async () => {
  clearCatalystBridgeCacheForTests();
  const rootDir = makeTmpWorkspace();
  const nowMs = Date.parse('2026-12-24T12:00:00Z');

  try {
    writeJson(path.join(rootDir, 'data/research/market_announcements_cache.json'), {
      fetchedAtUtc: '2026-12-24T11:00:00Z',
      items: [
        {
          symbol: 'ORDINARYBUY',
          companyName: 'Ordinary Buy Ltd',
          exchange: 'BULK_BLOCK',
          source: 'BULK_BLOCK_CACHE',
          verified: true,
          headline: 'BLOCK BUY: ALPHA TRADERS ₹10.5 Cr',
          detail: 'NSE BLOCK deal (100000 @ 1050)',
          category: 'M_AND_A_CAPEX',
          sentiment: 'POSITIVE',
          publishedAtUtc: '2026-12-24T10:00:00Z',
        },
        {
          symbol: 'ORDINARYSELL',
          companyName: 'Ordinary Sell Ltd',
          exchange: 'BULK_BLOCK',
          source: 'BULK_BLOCK_CACHE',
          verified: true,
          headline: 'BLOCK SELL: ALPHA TRADERS ₹10.5 Cr',
          detail: 'NSE BLOCK deal (100000 @ 1050)',
          category: 'M_AND_A_CAPEX',
          sentiment: 'NEGATIVE',
          publishedAtUtc: '2026-12-24T10:00:00Z',
        },
        {
          symbol: 'INSTITUTIONALBUY',
          companyName: 'Institutional Buy Ltd',
          exchange: 'BULK_BLOCK',
          source: 'BULK_BLOCK_CACHE',
          verified: true,
          headline: 'BULK BUY: SBI MUTUAL FUND ₹12.0 Cr',
          detail: 'NSE BULK deal (200000 @ 600)',
          category: 'M_AND_A_CAPEX',
          sentiment: 'POSITIVE',
          publishedAtUtc: '2026-12-24T10:00:00Z',
        },
        {
          symbol: 'UNVERIFIEDSIDE',
          companyName: 'Unverified Side Ltd',
          exchange: 'BULK_BLOCK',
          source: 'BULK_BLOCK_CACHE',
          verified: false,
          headline: 'BLOCK UNVERIFIED: BSE Block Window (Client/Side Undisclosed) ₹524.8 Cr',
          detail: 'BSE BLOCK deal (3200000 @ 1640)',
          category: 'M_AND_A_CAPEX',
          sentiment: 'NEUTRAL',
          publishedAtUtc: '2026-12-24T10:00:00Z',
        },
      ],
    });

    const feed = await buildCatalystsDeskFeed({
      rootDir,
      days: 7,
      type: 'ALL',
      asOfDate: '2026-12-24',
      nowMs,
      bridgeUrl: '',
      useBridgeCache: false,
    });
    const bySymbol = (symbol: string) => feed.items.find((item) => item.symbol === symbol);

    for (const symbol of ['ORDINARYBUY', 'ORDINARYSELL', 'INSTITUTIONALBUY', 'UNVERIFIEDSIDE']) {
      assert.equal(bySymbol(symbol)?.sourceKind, 'BULK_BLOCK_DEAL');
      assert.equal(bySymbol(symbol)?.sourceVerification, 'DEAL_DATA');
    }
    assert.deepEqual(
      { type: bySymbol('ORDINARYBUY')?.catalystType, sentiment: bySymbol('ORDINARYBUY')?.sentiment },
      { type: 'BULK_BLOCK_DEAL', sentiment: 'NEUTRAL' }
    );
    assert.deepEqual(
      { type: bySymbol('ORDINARYSELL')?.catalystType, sentiment: bySymbol('ORDINARYSELL')?.sentiment },
      { type: 'BULK_BLOCK_DEAL', sentiment: 'NEUTRAL' }
    );
    assert.deepEqual(
      { type: bySymbol('INSTITUTIONALBUY')?.catalystType, sentiment: bySymbol('INSTITUTIONALBUY')?.sentiment },
      { type: 'FII_DII_BUY', sentiment: 'BULLISH' }
    );
    assert.deepEqual(
      { type: bySymbol('UNVERIFIEDSIDE')?.catalystType, sentiment: bySymbol('UNVERIFIEDSIDE')?.sentiment },
      { type: 'BULK_BLOCK_DEAL', sentiment: 'NEUTRAL' }
    );
    assert.equal(bySymbol('ORDINARYBUY')?.source, 'NSE BLOCK Deal');
    assert.deepEqual(bySymbol('ORDINARYBUY')?.dealMeta, {
      dealType: 'BLOCK',
      buySell: 'BUY',
      clientName: 'ALPHA TRADERS',
      valueCr: 10.5,
      quantity: 100000,
      tradePrice: 1050,
    });
    assert.equal(bySymbol('UNVERIFIEDSIDE')?.exchange, 'BSE');

    const bullish = await buildCatalystsDeskFeed({
      rootDir, days: 7, type: 'BULLISH_NEWS', asOfDate: '2026-12-24', nowMs,
      bridgeUrl: '', useBridgeCache: false,
    });
    // Deal rows stay out of the company-news sentiment filters, even when an
    // institutional BUY is separately classified as FII/DII deal activity.
    assert.deepEqual(bullish.items, []);

    const institutionalDeals = await buildCatalystsDeskFeed({
      rootDir, days: 7, type: 'FII_DII_BUY', asOfDate: '2026-12-24', nowMs,
      bridgeUrl: '', useBridgeCache: false,
    });
    assert.deepEqual(institutionalDeals.items.map((item) => item.symbol), ['INSTITUTIONALBUY']);

    const bearish = await buildCatalystsDeskFeed({
      rootDir, days: 7, type: 'BEARISH_NEWS', asOfDate: '2026-12-24', nowMs,
      bridgeUrl: '', useBridgeCache: false,
    });
    assert.equal(bearish.items.length, 0);
  } finally {
    clearCatalystBridgeCacheForTests();
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});


test('Catalyst Desk pagination returns every matching news row across consecutive pages', async () => {
  clearCatalystBridgeCacheForTests();
  const rootDir = makeTmpWorkspace();
  const nowMs = Date.parse('2026-12-24T12:00:00Z');
  try {
    const items = Array.from({ length: 405 }, (_, index) => ({
      symbol: `SYM${String(index).padStart(4, '0')}`, companyName: `Company ${index}`,
      source: 'Financial News RSS', verified: false,
      headline: `Unique market disclosure ${index} for listed company`,
      publishedAtUtc: '2026-12-24T10:00:00Z',
    }));
    writeJson(path.join(rootDir, 'data/research/market_announcements_cache.json'), { fetchedAtUtc: '2026-12-24T11:00:00Z', items });
    const buildPage = (offset: number) => buildCatalystsDeskFeed({ rootDir, days: 7, type: 'ALL', asOfDate: '2026-12-24', nowMs, bridgeUrl: '', useBridgeCache: false, maxReturnedItems: 200, offset });
    const first = await buildPage(0); const second = await buildPage(200); const third = await buildPage(400);
    assert.equal(first.totalMatched, 405); assert.equal(first.items.length, 200); assert.equal(first.hasMore, true);
    assert.equal(second.items.length, 200); assert.equal(second.hasMore, true);
    assert.equal(third.items.length, 5); assert.equal(third.hasMore, false);
    const allRows = [...first.items, ...second.items, ...third.items];
    const ids = allRows.map((item) => item.id);
    assert.equal(new Set(ids).size, 405);
    assert.deepEqual(
      allRows.map((item) => item.symbol),
      Array.from({ length: 405 }, (_, index) => `SYM${String(index).padStart(4, '0')}`)
    );
  } finally { clearCatalystBridgeCacheForTests(); fs.rmSync(rootDir, { recursive: true, force: true }); }
});


test('Catalyst Desk uses deterministic headline ordering for same-symbol same-time news', async () => {
  clearCatalystBridgeCacheForTests();
  const rootDir = makeTmpWorkspace();
  const nowMs = Date.parse('2026-12-24T12:00:00Z');
  try {
    writeJson(path.join(rootDir, 'data/research/daily_stock_news_cache.json'), {
      entries: {
        SAMECO: {
          symbol: 'SAMECO',
          companyName: 'Same Company Ltd',
          fetchedAtUtc: '2026-12-24T11:00:00Z',
          items: [
            {
              headline: 'Zeta filing update from company',
              source: 'Financial News RSS',
              publishedAtUtc: '2026-12-24T10:00:00Z',
              kind: 'NEWS',
              classification: 'NEUTRAL',
            },
            {
              headline: 'Alpha filing update from company',
              source: 'Financial News RSS',
              publishedAtUtc: '2026-12-24T10:00:00Z',
              kind: 'NEWS',
              classification: 'NEUTRAL',
            },
          ],
        },
      },
    });
    const result = await buildCatalystsDeskFeed({
      rootDir,
      days: 7,
      type: 'ALL',
      asOfDate: '2026-12-24',
      nowMs,
      bridgeUrl: '',
      useBridgeCache: false,
    });
    const sameCompanyRows = result.items.filter((item) => item.symbol === 'SAMECO');
    assert.deepEqual(
      sameCompanyRows.map((item) => item.headline),
      ['Alpha filing update from company', 'Zeta filing update from company']
    );
  } finally {
    clearCatalystBridgeCacheForTests();
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test('Bridge publication timestamp prefers the explicit UTC field over generic publishedAt', () => {
  assert.equal(
    selectBridgePublishedAtRaw({
      publishedAt: '2026-12-26T12:30:00+05:30',
      publishedAtUtc: '2026-12-26T07:00:00Z',
    }),
    '2026-12-26T07:00:00Z'
  );
});

test('Bridge zone-less clock values are reduced to a date rather than treated as IST', () => {
  assert.equal(
    selectBridgePublishedAtRaw({
      publishedAtUtc: '2026-12-26T10:45:00',
      publishedAt: '2026-12-26T12:00:00',
    }),
    '2026-12-26'
  );
});

test('Bridge can use an explicitly zoned generic timestamp when the UTC-named field is zone-less', () => {
  assert.equal(
    selectBridgePublishedAtRaw({
      publishedAtUtc: '2026-12-26T10:45:00',
      publishedAt: '2026-12-26T12:00:00+05:30',
    }),
    '2026-12-26T12:00:00+05:30'
  );
});

test('Catalyst Desk grouping summary and company/date/news-type filters retain all matching rows', async () => {
  const root = makeTmpWorkspace();
  const nowMs = Date.parse('2026-12-26T12:00:00.000Z');
  try {
    writeJson(path.join(root, 'data', 'research', 'daily_stock_news_cache.json'), {
      entries: {
        RELIANCE: {
          symbol: 'RELIANCE',
          companyName: 'Reliance Industries Ltd',
          fetchedAtUtc: '2026-12-26T11:00:00.000Z',
          items: [
            {
              id: 'rel-media',
              headline: 'Reliance Industries expands retail operations',
              source: 'Economic Times',
              publishedAtUtc: '2026-12-26T09:00:00.000Z',
              kind: 'NEWS',
              url: 'https://economictimes.indiatimes.com/markets/stocks/news',
              classification: 'NEUTRAL',
              verificationStatus: 'SECONDARY_MEDIA',
            },
            {
              id: 'rel-filing',
              headline: 'Reliance Industries files corporate announcement',
              source: 'BSE Corporate Announcement',
              publishedAtUtc: '2026-12-25T09:00:00.000Z',
              kind: 'ANNOUNCEMENT',
              announcementTag: 'GENERAL',
              url: 'https://www.bseindia.com/corporates/ann.html',
              classification: 'NEUTRAL',
              verificationStatus: 'OFFICIAL_FILING',
            },
          ],
        },
      },
    });
    writeJson(path.join(root, 'data', 'research', 'market_announcements_cache.json'), {
      fetchedAtUtc: '2026-12-26T11:00:00.000Z',
      items: [
        {
          symbol: 'INFY',
          companyName: 'Infosys Ltd',
          dateIso: '2026-12-26',
          headline: 'BULK BUY: Alpha Capital ₹12 Cr',
          detail: 'NSE BULK deal (1000 @ 1500)',
          source: 'BULK_BLOCK_CACHE',
          url: 'https://www.nseindia.com/market-data/bulk-deals',
        },
        {
          symbol: 'TCS',
          companyName: 'Tata Consultancy Services',
          dateIso: '2026-12-24',
          headline: 'BLOCK SELL: Beta Funds ₹8 Cr',
          detail: 'NSE BLOCK deal (500 @ 1600)',
          source: 'BULK_BLOCK_CACHE',
          url: 'https://www.nseindia.com/market-data/block-deals',
        },
      ],
    });

    const all = await buildCatalystsDeskFeed({
      rootDir: root,
      nowMs,
      days: 30,
      type: 'ALL',
      bridgeUrl: null,
      useBridgeCache: false,
    });

    assert.equal(all.groupSummary.byCompany.find((group) => group.symbol === 'RELIANCE')?.count, 2);
    assert.equal(all.groupSummary.byDate.find((group) => group.date === '2026-12-26')?.count, 2);
    assert.equal(all.groupSummary.byNewsType.find((group) => group.type === 'BULK_DEAL')?.count, 1);
    assert.equal(all.groupSummary.byNewsType.find((group) => group.type === 'BLOCK_DEAL')?.count, 1);
    assert.equal(all.groupSummary.byNewsType.find((group) => group.type === 'ANNOUNCEMENT')?.count, 1);
    assert.equal(all.groupSummary.byNewsType.find((group) => group.type === 'OTHER_NEWS')?.count, 1);

    const company = await buildCatalystsDeskFeed({
      rootDir: root,
      nowMs,
      days: 30,
      type: 'ALL',
      symbol: 'RELIANCE',
      bridgeUrl: null,
      useBridgeCache: false,
    });
    assert.equal(company.totalMatched, 2);
    assert.ok(company.items.every((item) => item.symbol === 'RELIANCE'));

    const date = await buildCatalystsDeskFeed({
      rootDir: root,
      nowMs,
      days: 30,
      type: 'ALL',
      date: '2026-12-26',
      bridgeUrl: null,
      useBridgeCache: false,
    });
    assert.equal(date.totalMatched, 2);
    assert.ok(date.items.every((item) => item.publishedAt === '2026-12-26'));

    const announcements = await buildCatalystsDeskFeed({
      rootDir: root,
      nowMs,
      days: 30,
      type: 'ALL',
      newsType: 'ANNOUNCEMENT',
      bridgeUrl: null,
      useBridgeCache: false,
    });
    assert.equal(announcements.totalMatched, 1);
    assert.ok(announcements.items.every((item) => item.newsType === 'ANNOUNCEMENT'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});


test('recognized exchange-local zone-less timestamps continue to be interpreted as IST', () => {
  assert.equal(
    extractPublishedAtDateTime('2026-12-26 08:30:00'),
    '2026-12-26T03:00:00.000Z'
  );
});


test('a stale ORDER_WIN category hint cannot create a bullish award without current confirmed evidence', () => {
  assert.deepEqual(
    classifyCatalystCandidate({
      symbol: 'STALEHINT',
      headline: 'Company announces change in registered office address',
      categoryHint: 'ORDER_WIN',
      source: 'News RSS',
      sourceKind: 'NEWS_CACHE',
    }),
    { catalystType: 'ANNOUNCEMENT', sentiment: 'NEUTRAL' }
  );
});


test('DIVISLAB block deal dated 24 Dec remains in the 30-day company/date/type groups', async () => {
  clearCatalystBridgeCacheForTests();
  const rootDir = makeTmpWorkspace();
  const nowMs = Date.parse('2026-12-27T12:00:00Z');
  try {
    writeJson(path.join(rootDir, 'data/research/bulk_block_deals_30d.json'), {
      lastSyncedUtc: '2026-12-25T17:00:00.000Z',
      deals: [{
        date: '2026-12-24',
        dealType: 'BLOCK',
        symbol: 'DIVISLAB',
        clientName: 'Valiant Capital Master Fund L P',
        buySell: 'BUY',
        quantity: 68025,
        tradePrice: 12888,
        valueCr: 87.67,
        exchange: 'NSE',
        verificationStatus: 'VERIFIED',
      }],
    });
    const feed = await buildCatalystsDeskFeed({
      rootDir,
      nowMs,
      type: 'ALL',
      asOfDate: '2026-12-27',
      bridgeUrl: '',
      useBridgeCache: false,
    });
    const item = feed.items.find((candidate) => candidate.symbol === 'DIVISLAB');
    assert.ok(item);
    assert.equal(item.publishedAt, '2026-12-24');
    assert.equal(item.newsType, 'BLOCK_DEAL');
    assert.equal(feed.groupSummary.byCompany.find((group) => group.symbol === 'DIVISLAB')?.count, 1);
    assert.equal(feed.groupSummary.byDate.find((group) => group.date === '2026-12-24')?.count, 1);
    assert.equal(feed.groupSummary.byNewsType.find((group) => group.type === 'BLOCK_DEAL')?.count, 1);
  } finally {
    clearCatalystBridgeCacheForTests();
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});


// BSE-only exchange symbols have no NSE Deep View mapping, in either grouped-list or detail actions.
test('news grouping panel never routes BSE-only item or detail clicks into NSE Stock Deep View', () => {
  const panelPath = path.join(process.cwd(), 'src', 'components', 'CatalystDeskNewsGroupingPanel.tsx');
  const source = fs.readFileSync(panelPath, 'utf8');
  assert.match(source, /onClick=\{\(\) => !item\.symbol\.startsWith\('BSE:'\) && onSelectSymbol\(item\.symbol\)\}/);
  assert.match(source, /disabled=\{item\.symbol\.startsWith\('BSE:'\)\}/);
  assert.match(source, /!detailItem\.symbol\.startsWith\('BSE:'\)/);
  assert.match(source, /Stock Deep View unavailable for BSE-only record/);
});

test('Trending counts one fresh representative per transitive story cluster and excludes stale cache rows', () => {
  const makeItem = (id: string, headline: string, publishedAt: string, freshness = 'LIVE') => ({
    id, symbol: 'CHAINCO', companyName: 'Chain Company', publishedAt,
    publishedAtDateTime: null, similarNews: false, headline, detail: null,
    source: 'Test News', sourceKind: 'NEWS_CACHE', sourceVerification: 'MEDIA_REPORT',
    exchange: null, url: null, catalystType: 'NEWS_POS', newsType: 'OTHER_NEWS',
    sentiment: 'BULLISH', freshness, scannerStatus: 'NOT_IN_SCANNER',
  }) as any;
  const summary = buildCatalystTrendingSummary([
    makeItem('today-a', 'Tata Power wins 500 MW solar project in Gujarat', '2026-12-27'),
    makeItem('today-b', 'Tata Power wins 500 MW solar project in Rajasthan', '2026-12-27'),
    makeItem('today-c', 'Tata Power wins 500 MW wind project in Rajasthan', '2026-12-27'),
    makeItem('today-stale', 'Chain Company receives a separate major regulatory penalty', '2026-12-27', 'CACHED_STALE'),
    makeItem('prior-a', 'Tata Power reports a new solar order in Gujarat', '2026-12-26'),
    makeItem('prior-b', 'Tata Power reports a new solar order in Gujarat!', '2026-12-26'),
  ], '2026-12-27');
  assert.equal(summary.sourceItemCount, 5);
  const row = summary.companies[0];
  assert.equal(row.newsToday, 1);
  assert.equal(row.previousSixNews, 1);
  assert.equal(row.bullish, 1);
});

test('daily news cache freshness prefers each item fetchedAtUtc and falls back to entry timestamp', async () => {
  clearCatalystBridgeCacheForTests();
  const rootDir = makeTmpWorkspace();
  try {
    writeJson(path.join(rootDir, 'data/research/daily_stock_news_cache.json'), {
      entries: {
        CACHECO: {
          symbol: 'CACHECO', companyName: 'Cache Company', fetchedAtUtc: '2026-12-20T10:00:00Z',
          items: [
            { headline: 'Cache Company old cached announcement', source: 'Test News', dateIso: '2026-12-23' },
            { headline: 'Cache Company item refreshed today', source: 'Test News', dateIso: '2026-12-23', fetchedAtUtc: '2026-12-23T11:30:00Z' },
          ],
        },
      },
    });
    const feed = await buildCatalystsDeskFeed({
      rootDir, asOfDate: '2026-12-23', nowMs: Date.parse('2026-12-23T12:00:00Z'),
      bridgeUrl: '', useBridgeCache: false,
    });
    assert.equal(feed.items.find((item) => item.headline.includes('old cached'))?.freshness, 'CACHED_STALE');
    assert.equal(feed.items.find((item) => item.headline.includes('refreshed today'))?.freshness, 'EOD_FALLBACK');
  } finally {
    clearCatalystBridgeCacheForTests();
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});
