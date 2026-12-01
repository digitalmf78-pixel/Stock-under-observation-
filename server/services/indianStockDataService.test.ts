import assert from 'node:assert/strict';
import test from 'node:test';
import type { ApiResponse, CompanyData, CompanyMode } from 'screener-india';
import type { QuoteData as BseQuoteData } from 'nse-bse-api/bse';
import type { EquityHistoricalParams, EquityQuoteData } from 'nse-bse-api/nse';
import {
  IndianStockDataService,
  type BseClientLike,
  type NseClientLike,
  type ScreenerClientLike,
} from './indianStockDataService.ts';
import {
  computeInterestCoverage,
  computeYoYPct,
  evaluateProfitGrowth,
  mapScreenerToIndianPayload,
  verifyFundamentalIntegrity,
} from './fundamentalService.ts';
import { applyLiveQuoteFreshness } from '../paperTradeStore.ts';
import type { LiveStockQuote } from '../../src/types/trading.ts';

function buildMockScreenerResponse(symbol = 'TCS'): ApiResponse<CompanyData> {
  return {
    data: {
      name: 'Tata Consultancy Services Ltd',
      symbol,
      mode: 'consolidated',
      topRatios: [
        { name: 'Market Cap', value: '14,50,000 Cr.' },
        { name: 'Current Price', value: '4,010' },
        { name: 'High / Low', value: '4,592 / 3,591' },
        { name: 'Stock P/E', value: '29.4' },
        { name: 'Book Value', value: '254' },
        { name: 'Dividend Yield', value: '1.42 %' },
        { name: 'ROCE', value: '64.3 %' },
        { name: 'ROE', value: '51.5 %' },
        { name: 'Face Value', value: '1.00' },
      ],
      quarters: {
        headers: ['', 'Jun 2024', 'Sep 2024', 'Dec 2024', 'Mar 2025', 'Jun 2025'],
        rows: [
          { '': 'Sales +', 'Jun 2024': '62,613', 'Sep 2024': '64,259', 'Dec 2024': '63,973', 'Mar 2025': '64,479', 'Jun 2025': '66,000' },
          { '': 'Expenses +', 'Jun 2024': '45,951', 'Sep 2024': '47,493', 'Dec 2024': '46,912', 'Mar 2025': '47,400', 'Jun 2025': '48,200' },
          { '': 'Operating Profit', 'Jun 2024': '16,662', 'Sep 2024': '16,766', 'Dec 2024': '17,061', 'Mar 2025': '17,079', 'Jun 2025': '17,800' },
          { '': 'OPM %', 'Jun 2024': '27%', 'Sep 2024': '26%', 'Dec 2024': '27%', 'Mar 2025': '26%', 'Jun 2025': '27%' },
          { '': 'Interest', 'Jun 2024': '173', 'Sep 2024': '162', 'Dec 2024': '234', 'Mar 2025': '227', 'Jun 2025': '200' },
          { '': 'Net Profit +', 'Jun 2024': '12,105', 'Sep 2024': '11,955', 'Dec 2024': '12,444', 'Mar 2025': '12,293', 'Jun 2025': '13,100' },
          { '': 'EPS in Rs', 'Jun 2024': '33.28', 'Sep 2024': '32.92', 'Dec 2024': '34.21', 'Mar 2025': '33.79', 'Jun 2025': '36.10' },
        ],
      },
      balanceSheet: {
        headers: ['', 'Mar 2024', 'Mar 2025'],
        rows: [
          { '': 'Equity Capital', 'Mar 2024': '362', 'Mar 2025': '362' },
          { '': 'Reserves', 'Mar 2024': '90,127', 'Mar 2025': '95,000' },
          { '': 'Borrowings +', 'Mar 2024': '8,021', 'Mar 2025': '9,536' },
          { '': 'Other Liabilities +', 'Mar 2024': '47,962', 'Mar 2025': '50,102' },
          { '': 'Total Liabilities', 'Mar 2024': '1,46,472', 'Mar 2025': '1,55,000' },
          { '': 'Fixed Assets +', 'Mar 2024': '19,604', 'Mar 2025': '21,000' },
          { '': 'Total Assets', 'Mar 2024': '1,46,472', 'Mar 2025': '1,55,000' },
        ],
      },
      profitLoss: {
        headers: ['', 'Mar 2024', 'Mar 2025'],
        rows: [
          { '': 'Sales +', 'Mar 2024': '2,40,893', 'Mar 2025': '2,55,324' },
          { '': 'Operating Profit', 'Mar 2024': '64,296', 'Mar 2025': '67,568' },
          { '': 'Depreciation', 'Mar 2024': '4,985', 'Mar 2025': '5,200' },
          { '': 'Interest', 'Mar 2024': '778', 'Mar 2025': '796' },
          { '': 'Net Profit +', 'Mar 2024': '46,099', 'Mar 2025': '48,797' },
          { '': 'EPS in Rs', 'Mar 2024': '126.88', 'Mar 2025': '134.20' },
        ],
      },
      cashFlow: {
        headers: ['', 'Mar 2024', 'Mar 2025'],
        rows: [
          { '': 'Cash from Operating Activity +', 'Mar 2024': '44,338', 'Mar 2025': '48,500' },
          { '': 'Fixed Assets Purchased', 'Mar 2024': '-2,650', 'Mar 2025': '-3,100' },
        ],
      },
      shareholding: {
        headers: ['', 'Dec 2024', 'Mar 2025'],
        rows: [
          { '': 'Promoters +', 'Dec 2024': '71.77%', 'Mar 2025': '71.77%' },
          { '': 'FIIs +', 'Dec 2024': '12.68%', 'Mar 2025': '12.40%' },
          { '': 'DIIs +', 'Dec 2024': '10.90%', 'Mar 2025': '11.20%' },
          { '': 'Public +', 'Dec 2024': '4.65%', 'Mar 2025': '4.63%' },
        ],
      },
      analysis: {
        pros: ['Company has a good return on equity (ROE) track record: 3 Years ROE 51.5%'],
        cons: ['Stock is trading at 15.8 times its book value'],
        description: 'IT Services leader',
      },
    },
    meta: {
      sourceUrl: `https://www.screener.in/company/${symbol}/consolidated/`,
      fetchedAt: '2026-11-24T10:00:00.000Z',
      parserVersion: '1.0.1',
    },
    warnings: [],
  };
}

test('parses Screener.in fundamentals (P/E, ROE, ROCE, Debt/Equity, quarterly results, balance sheet) and caches in LRUCache', async () => {
  let screenerCalls = 0;
  const mockScreener: ScreenerClientLike = {
    async getCompany(symbol: string, _mode?: CompanyMode) {
      screenerCalls += 1;
      return buildMockScreenerResponse(symbol);
    },
  };
  const mockNse: NseClientLike = {
    async quote() {
      return {};
    },
    async equityQuote() {
      return {};
    },
    async fetch_equity_historical_data() {
      return [];
    },
  };
  const mockBse: BseClientLike = {
    async getScripCode() {
      return '532540';
    },
    async quote() {
      return {};
    },
  };

  const service = new IndianStockDataService({
    screenerClient: mockScreener,
    nseClient: mockNse,
    bseClient: mockBse,
  });

  const first = await service.getFundamentals('tcs.ns');
  assert.equal(first.ok, true);
  assert.equal(first.cacheMeta.fromCache, false);
  assert.ok(first.data);
  assert.equal(first.data.symbol, 'TCS');
  assert.equal(first.data.peRatio, 29.4);
  assert.equal(first.data.roePct, 51.5);
  assert.equal(first.data.rocePct, 64.3);
  // Debt/Equity derived from Balance Sheet: 9536 / (362 + 95000) = 0.10
  assert.equal(first.data.debtToEquity, 0.1);
  assert.equal(first.data.quarterlyResults.records.length, 5);
  assert.equal(first.data.quarterlyResults.records[4].salesCr, 66000);
  assert.equal(first.data.balanceSheet.records[1].borrowingsCr, 9536);

  // Second call should hit LRUCache without invoking ScreenerClient
  const second = await service.getFundamentals('TCS');
  assert.equal(second.ok, true);
  assert.equal(second.cacheMeta.fromCache, true);
  assert.equal(screenerCalls, 1);

  // Verify mapping into IndianFundamentalsPayload & integrity score
  const mapped = mapScreenerToIndianPayload(first.data, {
    symbol: 'TCS',
    exchange: 'NSE',
    lastPrice: 4050,
    open: 4000,
    high: 4065,
    low: 3995,
    previousClose: 4005,
    change: 45,
    changePct: 1.12,
    volume: 1_500_000,
    timestamp: '2026-11-24T10:05:00Z',
    source: 'nse-bse-api:NSE',
  });
  assert.equal(mapped.currentPrice, 4050);
  assert.equal(mapped.trailingPE, 29.4);
  assert.equal(mapped.roePct, 51.5);
  assert.equal(mapped.rocePct, 64.3);
  assert.equal(mapped.debtToEquity, 0.1);
  assert.equal(mapped.epsTtmCurr, 137.02); // 32.92 + 34.21 + 33.79 + 36.10
  const integrity = verifyFundamentalIntegrity(mapped, false);
  assert.equal(integrity.status, 'SECONDARY_ONLY');
  assert.notEqual(integrity.status, 'VERIFIED');
  assert.equal(integrity.officialSourceVerified, false);
  assert.equal(integrity.secondarySourceVerified, true);
  assert.equal(integrity.financialStatus, 'BLOCKED');
  assert.equal(integrity.verifiedFieldsCount, 0);
  assert.equal(integrity.scorePct, 0);
  assert.ok(integrity.metricChecks.every((c) => c.status === 'BLOCKED' && c.value === null));
});

test('fetches live quotes (NSE with BSE fallback) and historical prices strictly via nse-bse-api', async () => {
  let nseShouldFail = false;
  let historicalCalls = 0;

  const mockScreener: ScreenerClientLike = {
    async getCompany(symbol: string) {
      return buildMockScreenerResponse(symbol);
    },
  };
  const mockNse: NseClientLike = {
    async quote({ symbol }) {
      if (nseShouldFail) throw new Error('NSE rate limited (403)');
      return {
        info: { companyName: `${symbol} Limited` },
        metadata: { lastUpdateTime: '24-Nov-2026 15:30:00' },
        priceInfo: {
          lastPrice: 1285.5,
          open: 1270,
          previousClose: 1265,
          change: 20.5,
          pChange: 1.62,
          intraDayHighLow: { max: 1292, min: 1264 },
        },
        preOpenMarket: { totalTradedVolume: 4250000 },
      };
    },
    async equityQuote(): Promise<EquityQuoteData> {
      throw new Error('Simplified NSE fallback disabled in test');
    },
    async fetch_equity_historical_data(_params: EquityHistoricalParams) {
      historicalCalls += 1;
      return [
        {
          CH_TIMESTAMP: '21-Nov-2026',
          CH_OPENING_PRICE: 1250,
          CH_TRADE_HIGH_PRICE: 1270,
          CH_TRADE_LOW_PRICE: 1245,
          CH_CLOSING_PRICE: 1265,
          CH_TOT_TRADED_QTY: 3100000,
          CH_SERIES: 'EQ',
        },
        {
          CH_TIMESTAMP: '20-Nov-2026',
          CH_OPENING_PRICE: 1240,
          CH_TRADE_HIGH_PRICE: 1258,
          CH_TRADE_LOW_PRICE: 1235,
          CH_CLOSING_PRICE: 1250,
          CH_TOT_TRADED_QTY: 2800000,
          CH_SERIES: 'EQ',
        },
      ];
    },
  };
  const mockBse: BseClientLike = {
    async getScripCode() {
      return '500325';
    },
    async quote(): Promise<BseQuoteData> {
      return {
        LTP: 1284.75,
        Open: 1269,
        High: 1290,
        Low: 1262,
        PrevClose: 1264,
      };
    },
  };

  const service = new IndianStockDataService({
    screenerClient: mockScreener,
    nseClient: mockNse,
    bseClient: mockBse,
  });

  const nseQuote = await service.getLiveQuote('RELIANCE');
  assert.equal(nseQuote.ok, true);
  assert.equal(nseQuote.data?.exchange, 'NSE');
  assert.equal(nseQuote.data?.lastPrice, 1285.5);
  assert.equal(nseQuote.data?.source, 'nse-bse-api:NSE');

  // Force refresh while NSE fails -> graceful fallback to BSE quote
  nseShouldFail = true;
  const bseQuote = await service.getLiveQuote('RELIANCE', { forceRefresh: true });
  assert.equal(bseQuote.ok, true);
  assert.equal(bseQuote.data?.exchange, 'BSE');
  assert.equal(bseQuote.data?.bseScripCode, '500325');
  assert.equal(bseQuote.data?.lastPrice, 1284.75);
  assert.equal(bseQuote.data?.source, 'nse-bse-api:BSE');

  const fromDate = new Date('2026-11-01T00:00:00Z');
  const toDate = new Date('2026-11-24T00:00:00Z');
  const hist1 = await service.getHistoricalPrices('RELIANCE', { fromDate, toDate });
  assert.equal(hist1.ok, true);
  assert.equal(hist1.cacheMeta.fromCache, false);
  assert.equal(hist1.data?.length, 2);
  // Sorted chronologically
  assert.equal(hist1.data?.[0].date, '2026-11-20');
  assert.equal(hist1.data?.[1].date, '2026-11-21');
  assert.equal(hist1.data?.[1].close, 1265);

  const hist2 = await service.getHistoricalPrices('RELIANCE', { fromDate, toDate });
  assert.equal(hist2.cacheMeta.fromCache, true);
  assert.equal(historicalCalls, 1);
});

test('falls back gracefully to stale LRU cache on upstream failure and deduplicates in-flight calls', async () => {
  let failUpstream = false;
  let calls = 0;

  const mockScreener: ScreenerClientLike = {
    async getCompany(symbol: string) {
      calls += 1;
      await new Promise((r) => setTimeout(r, 20));
      if (failUpstream) throw new Error('HTTP 429 Too Many Requests');
      return buildMockScreenerResponse(symbol);
    },
  };
  const mockNse: NseClientLike = {
    async quote() {
      throw new Error('offline');
    },
    async equityQuote() {
      throw new Error('offline');
    },
    async fetch_equity_historical_data() {
      throw new Error('offline');
    },
  };
  const mockBse: BseClientLike = {
    async getScripCode() {
      throw new Error('offline');
    },
    async quote() {
      throw new Error('offline');
    },
  };

  const service = new IndianStockDataService({
    screenerClient: mockScreener,
    nseClient: mockNse,
    bseClient: mockBse,
  });

  // Concurrent requests share 1 in-flight fetch
  const [a, b] = await Promise.all([
    service.getFundamentals('INFY'),
    service.getFundamentals('INFY'),
  ]);
  assert.equal(calls, 1);
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  assert.equal(a.cacheMeta.dedupedInFlight || b.cacheMeta.dedupedInFlight, true);

  // Force refresh while upstream fails -> returns stale fallback gracefully without throwing
  failUpstream = true;
  const staleRes = await service.getFundamentals('INFY', { forceRefresh: true });
  assert.equal(staleRes.ok, true);
  assert.equal(staleRes.cacheMeta.staleFallback, true);
  assert.ok(staleRes.data);
  assert.equal(staleRes.data.symbol, 'INFY');

  // Uncached ticker when upstream fails -> ok: false, graceful error object
  const missingRes = await service.getFundamentals('UNKNOWN_TICKER');
  assert.equal(missingRes.ok, false);
  assert.equal(missingRes.data, null);
  assert.match(missingRes.error ?? '', /429/);
});

test('marks live quote as stale when API lastUpdated belongs to previous session or is missing', async () => {
  const mockScreener: ScreenerClientLike = {
    async getCompany(symbol: string) {
      return buildMockScreenerResponse(symbol);
    },
  };
  let nseFail = false;
  const mockNse: NseClientLike = {
    async quote({ symbol }: { symbol: string }) {
      if (nseFail) throw new Error('NSE timeout');
      return {
        info: { companyName: `${symbol} Ltd` },
        metadata: { lastUpdateTime: '20-Nov-2020 15:30:00' },
        priceInfo: { lastPrice: 500, previousClose: 495, open: 496 },
      };
    },
    async equityQuote() {
      throw new Error('offline');
    },
    async fetch_equity_historical_data() {
      return [];
    },
  };
  const mockBse: BseClientLike = {
    async getScripCode() {
      return '500001';
    },
    async quote(): Promise<BseQuoteData> {
      return { LTP: 501, PrevClose: 495 };
    },
  };

  const service = new IndianStockDataService({
    screenerClient: mockScreener,
    nseClient: mockNse,
    bseClient: mockBse,
  });

  const oldSessionQuote = await service.getLiveQuote('TCS', { exchange: 'NSE' });
  assert.equal(oldSessionQuote.ok, true);
  assert.equal(oldSessionQuote.data?.isStale, true);
  assert.equal(oldSessionQuote.data?.lastUpdated, '20-Nov-2020 15:30:00');
  assert.equal(oldSessionQuote.data?.quoteDateIst, '2020-11-20');

  // BSE quote without a timestamp from API must NOT fabricate system time; fails safe as stale
  const bseNoTimestamp = await service.getLiveQuote('TCS', { exchange: 'BSE' });
  assert.equal(bseNoTimestamp.ok, true);
  assert.equal(bseNoTimestamp.data?.isStale, true);
  assert.equal(bseNoTimestamp.data?.lastUpdated, null);

  // When NSE fails after caching, stale fallback forces isStale: true
  nseFail = true;
  const fallback = await service.getLiveQuote('TCS', { exchange: 'NSE', forceRefresh: true });
  assert.equal(fallback.ok, true);
  assert.equal(fallback.cacheMeta.staleFallback, true);
  assert.equal(fallback.data?.isStale, true);
});

test('computes YoY growth strictly across 340-390d quarters (never QoQ) and uses EBIT & bank Financing Profit for Interest Coverage', () => {
  // 1. Consecutive quarters only (Dec 2024 & Mar 2025 -> no YoY quarter match), must fall back to Annual YoY, never QoQ!
  const qoqOnlyScreener: ApiResponse<CompanyData> = {
    data: {
      name: 'Sample Manufacturing Ltd',
      symbol: 'SAMPLEMFG',
      mode: 'consolidated',
      topRatios: [
        { name: 'Market Cap', value: '5,000 Cr.' },
        { name: 'Current Price', value: '500' },
        { name: 'Stock P/E', value: '20' },
        { name: 'ROCE', value: '22 %' },
        { name: 'ROE', value: '18 %' },
      ],
      quarters: {
        headers: ['', 'Dec 2024', 'Mar 2025'],
        rows: [
          { '': 'Sales +', 'Dec 2024': '500', 'Mar 2025': '1000' },
          { '': 'Operating Profit', 'Dec 2024': '100', 'Mar 2025': '250' },
          { '': 'Depreciation', 'Dec 2024': '20', 'Mar 2025': '50' },
          { '': 'Interest', 'Dec 2024': '10', 'Mar 2025': '20' },
          { '': 'Net Profit +', 'Dec 2024': '50', 'Mar 2025': '130' },
          { '': 'EPS in Rs', 'Dec 2024': '5', 'Mar 2025': '13' },
        ],
      },
      balanceSheet: {
        headers: ['', 'Mar 2024', 'Mar 2025'],
        rows: [
          { '': 'Equity Capital', 'Mar 2024': '100', 'Mar 2025': '100' },
          { '': 'Reserves', 'Mar 2024': '900', 'Mar 2025': '1000' },
          { '': 'Borrowings +', 'Mar 2024': '200', 'Mar 2025': '220' },
          { '': 'Total Assets', 'Mar 2024': '1500', 'Mar 2025': '1700' },
        ],
      },
      profitLoss: {
        headers: ['', 'Mar 2024', 'Mar 2025'],
        rows: [
          { '': 'Sales +', 'Mar 2024': '2000', 'Mar 2025': '2200' }, // +10% YoY (not +100% QoQ!)
          { '': 'Operating Profit', 'Mar 2024': '400', 'Mar 2025': '460' },
          { '': 'Depreciation', 'Mar 2024': '80', 'Mar 2025': '100' },
          { '': 'Interest', 'Mar 2024': '40', 'Mar 2025': '50' },
          { '': 'Net Profit +', 'Mar 2024': '200', 'Mar 2025': '230' }, // +15% YoY (not +160% QoQ!)
          { '': 'EPS in Rs', 'Mar 2024': '20', 'Mar 2025': '23' },
        ],
      },
      cashFlow: {
        headers: ['', 'Mar 2024', 'Mar 2025'],
        rows: [
          { '': 'Cash from Operating Activity +', 'Mar 2024': '300', 'Mar 2025': '350' },
          // Positive CapEx magnitude convention check
          { '': 'Fixed Assets Purchased', 'Mar 2024': '50', 'Mar 2025': '75' },
        ],
      },
      shareholding: { headers: [], rows: [] },
      analysis: { pros: [], cons: [], description: '' },
    },
    meta: { sourceUrl: 'https://www.screener.in/company/SAMPLEMFG/', fetchedAt: '2026-04-01T00:00:00Z', parserVersion: '1.0.1' },
    warnings: [],
  };

  // Use raw mapped screener structure via IndianStockDataService so parseScreener logic is exercised
  const svc = new IndianStockDataService({
    screenerClient: { async getCompany() { return qoqOnlyScreener; } },
    nseClient: { async quote() { return {}; }, async equityQuote() { return {}; }, async fetch_equity_historical_data() { return []; } },
    bseClient: { async getScripCode() { return ''; }, async quote() { return {}; } },
  });
  return svc.getFundamentals('SAMPLEMFG').then((res) => {
    assert.ok(res.data);
    const mapped = mapScreenerToIndianPayload(res.data, null);
    assert.equal(mapped.revenueGrowthPct, 10); // Annual YoY, NOT 100% QoQ
    assert.equal(mapped.profitGrowthPct, 15); // Annual YoY, NOT 160% QoQ
    // Quarterly EBIT = Operating Profit (250) - Depreciation (50) = 200; Interest = 20 -> 10.0x (NOT 250/20 = 12.5x EBITDA)
    assert.equal(mapped.interestCoverage, 10);
    // FCF = OCF (350) - |CapEx| (75) = 275 Cr
    assert.equal(mapped.annualYears[1].fcf, 275 * 1e7);
  });
});

test('handles all profit sign combinations (+/+, -/+, +/-, -/-, 0 prior) without fabricating positive % on loss reduction', async () => {
  // +/+
  assert.equal(computeYoYPct(120, 100), 20);
  assert.equal(evaluateProfitGrowth(120, 100).classification, 'COMPARABLE_GROWTH');

  // +/- (positive prior to current loss)
  assert.equal(computeYoYPct(-50, 100), -150);
  const swung = evaluateProfitGrowth(-50, 100);
  assert.equal(swung.pct, -150);
  assert.equal(swung.classification, 'SWUNG_TO_LOSS');
  assert.equal(swung.comparable, true);

  // -/+ (turnaround from loss to profit -> never positive % growth)
  assert.equal(computeYoYPct(50, -100), null);
  const turnaround = evaluateProfitGrowth(50, -100);
  assert.equal(turnaround.pct, null);
  assert.equal(turnaround.classification, 'TURNAROUND');
  assert.equal(turnaround.comparable, false);

  // -/- narrowing loss (-100 -> -20 -> MUST NOT report +80% positive profit growth!)
  assert.equal(computeYoYPct(-20, -100), null);
  const lossNarrowed = evaluateProfitGrowth(-20, -100);
  assert.equal(lossNarrowed.pct, null);
  assert.equal(lossNarrowed.classification, 'LOSS_REDUCTION');
  assert.equal(lossNarrowed.comparable, false);

  // -/- widening loss (-100 -> -150 -> non-comparable)
  assert.equal(computeYoYPct(-150, -100), null);
  const lossWidened = evaluateProfitGrowth(-150, -100);
  assert.equal(lossWidened.pct, null);
  assert.equal(lossWidened.classification, 'LOSS_EXPANSION');
  assert.equal(lossWidened.comparable, false);

  // 0 prior profit -> non-comparable
  assert.equal(computeYoYPct(50, 0), null);
  const zeroPrior = evaluateProfitGrowth(50, 0);
  assert.equal(zeroPrior.pct, null);
  assert.equal(zeroPrior.classification, 'ZERO_PRIOR');
  assert.equal(zeroPrior.comparable, false);

  // End-to-end payload check: quarterly loss-narrowing (-100 -> -20) must NOT fall back to annual positive profit growth!
  const lossNarrowScreener: ApiResponse<CompanyData> = {
    data: {
      name: 'Turnaround Corp',
      symbol: 'TURNCORP',
      mode: 'consolidated',
      topRatios: [
        { name: 'Market Cap', value: '1,000 Cr.' },
        { name: 'Current Price', value: '100' },
        { name: 'ROE', value: '14 %' },
        { name: 'ROCE', value: '15 %' },
      ],
      quarters: {
        headers: ['', 'Jun 2025', 'Jun 2026'],
        rows: [
          { '': 'Sales +', 'Jun 2025': '200', 'Jun 2026': '240' },
          { '': 'Operating Profit', 'Jun 2025': '-60', 'Jun 2026': '10' },
          { '': 'Depreciation', 'Jun 2025': '20', 'Jun 2026': '20' },
          { '': 'Interest', 'Jun 2025': '20', 'Jun 2026': '10' },
          { '': 'Net Profit +', 'Jun 2025': '-100', 'Jun 2026': '-20' },
        ],
      },
      balanceSheet: {
        headers: ['', 'Mar 2025', 'Mar 2026'],
        rows: [
          { '': 'Equity Capital', 'Mar 2025': '50', 'Mar 2026': '50' },
          { '': 'Reserves', 'Mar 2025': '450', 'Mar 2026': '450' },
          { '': 'Borrowings +', 'Mar 2025': '100', 'Mar 2026': '80' },
        ],
      },
      profitLoss: {
        headers: ['', 'Mar 2025', 'Mar 2026'],
        rows: [
          { '': 'Sales +', 'Mar 2025': '800', 'Mar 2026': '960' },
          { '': 'Operating Profit', 'Mar 2025': '100', 'Mar 2026': '120' },
          { '': 'Depreciation', 'Mar 2025': '40', 'Mar 2026': '40' },
          { '': 'Interest', 'Mar 2025': '20', 'Mar 2026': '20' },
          // Positive annual growth must NOT mask quarterly loss reduction!
          { '': 'Net Profit +', 'Mar 2025': '25', 'Mar 2026': '40' },
        ],
      },
      cashFlow: {
        headers: ['', 'Mar 2025', 'Mar 2026'],
        rows: [{ '': 'Cash from Operating Activity +', 'Mar 2025': '60', 'Mar 2026': '70' }],
      },
      shareholding: { headers: [], rows: [] },
      analysis: { pros: [], cons: [], description: '' },
    },
    meta: { sourceUrl: 'https://www.screener.in/company/TURNCORP/', fetchedAt: '2026-08-01T00:00:00Z', parserVersion: '1.0.1' },
    warnings: [],
  };

  const svc = new IndianStockDataService({
    screenerClient: { async getCompany() { return lossNarrowScreener; } },
    nseClient: { async quote() { return {}; }, async equityQuote() { return {}; }, async fetch_equity_historical_data() { return []; } },
    bseClient: { async getScripCode() { return ''; }, async quote() { return {}; } },
  });
  const res = await svc.getFundamentals('TURNCORP');
  assert.ok(res.data);
  const mapped = mapScreenerToIndianPayload(res.data, null);
  assert.equal(mapped.revenueGrowthPct, 20);
  assert.equal(mapped.profitGrowthPct, null);
  assert.equal(mapped.profitGrowthClassification, 'LOSS_REDUCTION');
  assert.equal(mapped.metricEvidence?.profitGrowthPct?.periodType, 'QUARTERLY');
  const integrity = verifyFundamentalIntegrity(mapped);
  const pgCheck = integrity.metricChecks.find((c) => c.key === 'profitGrowthPct');
  assert.equal(pgCheck?.value, null);
  assert.equal(pgCheck?.status, 'BLOCKED');
  assert.equal(pgCheck?.statusDetail, 'LOSS_REDUCTION');
  assert.equal(pgCheck?.formattedValue, 'Loss Narrowed (Non-comparable)');
});

test('computes Interest Coverage strictly from actual EBIT & interest, representing debt-free/zero-interest/missing cases without 999', async () => {
  // Debt-free company (0 interest, 0 debt) -> explicit DEBT_FREE, never 999
  const debtFree = computeInterestCoverage({
    ebitCr: 250,
    interestCr: 0,
    totalDebtCr: 0,
    debtToEquity: 0,
    period: '2026-06-30',
    periodType: 'QUARTERLY',
  });
  assert.equal(debtFree.ratio, null);
  assert.equal(debtFree.status, 'DEBT_FREE');
  assert.equal(debtFree.formattedValue, 'Debt-Free (Zero Interest)');

  // Zero interest with debt -> explicit ZERO_INTEREST, never 999
  const zeroInt = computeInterestCoverage({
    ebitCr: 250,
    interestCr: 0,
    totalDebtCr: 100,
    debtToEquity: 0.2,
    period: '2026-06-30',
    periodType: 'QUARTERLY',
  });
  assert.equal(zeroInt.ratio, null);
  assert.equal(zeroInt.status, 'ZERO_INTEREST');
  assert.equal(zeroInt.formattedValue, 'Zero Interest');

  // Negative/credit interest must NOT use Math.abs to turn into positive interest expense
  const negInt = computeInterestCoverage({
    ebitCr: 250,
    interestCr: -15,
    totalDebtCr: 20,
    debtToEquity: 0.1,
    period: '2026-06-30',
    periodType: 'QUARTERLY',
  });
  assert.equal(negInt.ratio, null);
  assert.equal(negInt.status, 'ZERO_INTEREST');

  // Missing EBIT -> explicit MISSING_EBIT
  const missingEbit = computeInterestCoverage({
    ebitCr: null,
    interestCr: 25,
    period: '2026-06-30',
    periodType: 'QUARTERLY',
  });
  assert.equal(missingEbit.ratio, null);
  assert.equal(missingEbit.status, 'MISSING_EBIT');

  // Missing Interest -> explicit MISSING_INTEREST
  const missingInterest = computeInterestCoverage({
    ebitCr: 250,
    interestCr: null,
    period: '2026-06-30',
    periodType: 'QUARTERLY',
  });
  assert.equal(missingInterest.ratio, null);
  assert.equal(missingInterest.status, 'MISSING_INTEREST');

  // Bank table with "Interest Earned" ONLY (no "Interest" expense row) and missing Depreciation/PBT -> must NOT match Interest Earned or substitute EBITDA
  const bankMissingData: ApiResponse<CompanyData> = {
    data: {
      name: 'Zero Debt Tech Ltd',
      symbol: 'ZERODEBT',
      mode: 'consolidated',
      topRatios: [
        { name: 'Market Cap', value: '5,000 Cr.' },
        { name: 'Current Price', value: '500' },
        { name: 'ROE', value: '24 %' },
        { name: 'ROCE', value: '30 %' },
      ],
      quarters: {
        headers: ['', 'Jun 2025 (S)', 'Jun 2026', 'Jun 2026 (S)'],
        rows: [
          { '': 'Sales +', 'Jun 2025 (S)': '100', 'Jun 2026': '300', 'Jun 2026 (S)': '125' },
          { '': 'Operating Profit', 'Jun 2025 (S)': '30', 'Jun 2026': '80', 'Jun 2026 (S)': '35' },
          { '': 'Depreciation', 'Jun 2025 (S)': '5', 'Jun 2026': '10', 'Jun 2026 (S)': '5' },
          { '': 'Interest', 'Jun 2025 (S)': '0', 'Jun 2026': '0', 'Jun 2026 (S)': '0' },
          { '': 'Net Profit +', 'Jun 2025 (S)': '20', 'Jun 2026': '55', 'Jun 2026 (S)': '24' },
        ],
      },
      balanceSheet: {
        headers: ['', 'Mar 2024', 'Mar 2026'],
        rows: [
          { '': 'Equity Capital', 'Mar 2024': '50', 'Mar 2026': '50' },
          { '': 'Reserves', 'Mar 2024': '450', 'Mar 2026': '550' },
          { '': 'Borrowings +', 'Mar 2024': '0', 'Mar 2026': '0' },
        ],
      },
      profitLoss: {
        // Multi-year gap (Mar 2024 vs Mar 2026 without Mar 2025) + TTM column
        headers: ['', 'Mar 2024', 'Mar 2026', 'TTM'],
        rows: [
          { '': 'Sales +', 'Mar 2024': '400', 'Mar 2026': '900', TTM: '950' },
          { '': 'Operating Profit', 'Mar 2024': '100', 'Mar 2026': '200', TTM: '210' },
          // Deliberately omit Depreciation & PBT in annual P&L to verify no EBITDA fallback
          { '': 'Net Profit +', 'Mar 2024': '60', 'Mar 2026': '140', TTM: '150' },
        ],
      },
      cashFlow: {
        headers: ['', 'Mar 2026'],
        rows: [{ '': 'Cash from Operating Activity +', 'Mar 2026': '160' }],
      },
      shareholding: { headers: [], rows: [] },
      analysis: { pros: [], cons: [], description: '' },
    },
    meta: { sourceUrl: 'https://www.screener.in/company/ZERODEBT/', fetchedAt: '2026-08-01T00:00:00Z', parserVersion: '1.0.1' },
    warnings: [],
  };

  const svc = new IndianStockDataService({
    screenerClient: { async getCompany() { return bankMissingData; } },
    nseClient: { async quote() { return {}; }, async equityQuote() { return {}; }, async fetch_equity_historical_data() { return []; } },
    bseClient: { async getScripCode() { return ''; }, async quote() { return {}; } },
  });
  const res = await svc.getFundamentals('ZERODEBT');
  assert.ok(res.data);
  const mapped = mapScreenerToIndianPayload(res.data, null);
  // Latest quarter is Jun 2026 (S), must match Jun 2025 (S) -> +25%, NOT consolidated Jun 2026 (300 vs 100)
  assert.equal(mapped.revenueGrowthPct, 25);
  assert.equal(mapped.profitGrowthPct, 20);
  // Debt-free company: never 999, explicit DEBT_FREE status
  assert.equal(mapped.interestCoverage, null);
  assert.equal(mapped.interestCoverageStatus, 'DEBT_FREE');
  // Annual EBIT must stay null when Depreciation & PBT are missing (no EBITDA substitution)
  assert.equal(mapped.annualYears[mapped.annualYears.length - 1].ebit, null);

  const report = verifyFundamentalIntegrity(mapped);
  const icCheck = report.metricChecks.find((c) => c.key === 'interestCoverage');
  assert.equal(icCheck?.status, 'BLOCKED');
  assert.equal(icCheck?.statusDetail, 'DEBT_FREE');
  assert.equal(icCheck?.formattedValue, 'Debt-Free (Zero Interest)');
});

test('getLiveQuote and paperTradeStore preserve timestamps and classify same-day stale, active, closed, weekend, and NSE holiday quotes', async () => {
  let mockTime = '25-Nov-2026 11:20:00';
  const service = new IndianStockDataService({
    screenerClient: { async getCompany(s) { return buildMockScreenerResponse(s); } },
    nseClient: {
      async quote({ symbol }) {
        return {
          info: { companyName: `${symbol} Ltd` },
          metadata: { lastUpdateTime: mockTime },
          priceInfo: { lastPrice: 1500, previousClose: 1480, open: 1485 },
        };
      },
      async equityQuote() { throw new Error('unused'); },
      async fetch_equity_historical_data() { return []; },
    },
    bseClient: { async getScripCode() { return ''; }, async quote() { return {}; } },
  });

  // 1. Active market (11:30 IST) with 10-min-old quote -> LIVE, timestamp preserved verbatim
  const activeNow = new Date('2026-11-25T06:00:00Z');
  const liveRes = await service.getLiveQuote('INFY', { exchange: 'NSE', now: activeNow });
  assert.equal(liveRes.data?.isLive, true);
  assert.equal(liveRes.data?.isStale, false);
  assert.equal(liveRes.data?.lastUpdated, '25-Nov-2026 11:20:00');
  assert.equal(liveRes.data?.timestamp, '25-Nov-2026 11:20:00');

  // 2. Stale same-day quote (11:00 IST checked at 11:30 IST = 30m old > 15m) -> STALE DATA
  mockTime = '25-Nov-2026 11:00:00';
  const staleSameDay = await service.getLiveQuote('INFY', {
    exchange: 'NSE',
    forceRefresh: true,
    now: activeNow,
  });
  assert.equal(staleSameDay.data?.isLive, false);
  assert.equal(staleSameDay.data?.isStale, true);
  assert.equal(staleSameDay.data?.quoteAgeMinutes, 30);
  assert.equal(staleSameDay.data?.lastUpdated, '25-Nov-2026 11:00:00');

  // 3. NSE Holiday (2026-11-24) with prior session EOD (23-Nov-2026 15:29:00) -> CLOSED, not stale
  mockTime = '23-Nov-2026 15:29:00';
  const holidayRes = await service.getLiveQuote('INFY', {
    exchange: 'NSE',
    forceRefresh: true,
    now: new Date('2026-11-24T06:00:00Z'),
  });
  assert.equal(holidayRes.data?.isLive, false);
  assert.equal(holidayRes.data?.isStale, false);
  assert.equal(holidayRes.data?.isMarketClosed, true);

  // 4. paperTradeStore applyLiveQuoteFreshness across active, stale same-day, closed, weekend, holiday
  const basePaperQuote: LiveStockQuote = {
    available: true,
    symbol: 'INFY',
    tickerUsed: 'INFY.NS',
    livePrice: 1500,
    prevClose: 1480,
    changePct: 1.35,
    dayHigh: 1510,
    dayLow: 1480,
    volume: 100000,
    marketTimeIst: '2026-11-25 11:00:00 IST',
    marketState: 'REGULAR',
    lastUpdated: '2026-11-25T05:30:00.000Z',
    marketTimestampSec: Math.floor(new Date('2026-11-25T05:30:00.000Z').getTime() / 1000),
    marketDateIst: '2026-11-25',
    systemDateIst: '2026-11-25',
    isStale: false,
    staleReason: null,
    source: 'Yahoo Finance (INFY.NS)',
    note: 'Ref',
  };

  // 30m old during active market -> stale
  const paperStaleSameDay = applyLiveQuoteFreshness(basePaperQuote, new Date('2026-11-25T06:00:00Z'));
  assert.equal(paperStaleSameDay.isLive, false);
  assert.equal(paperStaleSameDay.isStale, true);
  assert.equal(paperStaleSameDay.lastUpdated, '2026-11-25T05:30:00.000Z');

  // 5m old during active market -> live
  const paperLive = applyLiveQuoteFreshness(basePaperQuote, new Date('2026-11-25T05:35:00Z'));
  assert.equal(paperLive.isLive, true);
  assert.equal(paperLive.isStale, false);

  // Weekend (Sunday 2026-11-29) with Friday EOD -> closed, not stale
  const fridayUnixSec = Math.floor(new Date('2026-11-27T09:59:00.000Z').getTime() / 1000);
  const paperWeekend = applyLiveQuoteFreshness(
    {
      ...basePaperQuote,
      lastUpdated: '2026-11-27T09:59:00.000Z',
      marketTimestampSec: fridayUnixSec,
      marketTimeIst: '2026-11-27 15:29:00 IST',
      marketDateIst: '2026-11-27',
      marketState: 'CLOSED',
    },
    new Date('2026-11-29T06:00:00Z')
  );
  assert.equal(paperWeekend.isLive, false);
  assert.equal(paperWeekend.isStale, false);
  assert.equal(paperWeekend.isMarketClosed, true);
});

