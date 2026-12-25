import assert from 'node:assert/strict';
import test, { mock } from 'node:test';
import {
  buildReverseBseScripMap,
  filterDealsWithin30Days,
  getBulkBlock30DSummaryForSymbol,
  mergeAndDeduplicateBulkBlockDeals,
  parseBseDealsCsv,
  parseBseLiveBlockDealsJson,
  parseNseDealDateToIso,
  parseNseDealsCsv,
} from './catalystFetcher.ts';
import {
  computeWeightedAvgBuyDealPrice,
  resolveBotScoringVerdict,
} from './swingBotEngine.ts';
import type { BulkBlockDealItem } from '../src/types/trading.ts';

// The November fixtures exercise a rolling window anchored to the current IST date.
test.beforeEach(() => {
  mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-11-24T08:00:00Z') });
});
test.afterEach(() => mock.timers.reset());

test('parseNseDealDateToIso normalizes DD-MMM-YYYY, DD-MMM-YY, DD/MM/YYYY, YYYY-MM-DD and rejects invalid dates', () => {
  assert.equal(parseNseDealDateToIso('\uFEFF23-NOV-2026'), '2026-11-23');
  assert.equal(parseNseDealDateToIso('03-Nov-26'), '2026-11-03');
  assert.equal(parseNseDealDateToIso('26/10/2026'), '2026-10-26');
  assert.equal(parseNseDealDateToIso('2026-11-20'), '2026-11-20');
  assert.equal(parseNseDealDateToIso('2026-02-30'), '');
  assert.equal(parseNseDealDateToIso('31-APR-2026'), '');
  assert.equal(parseNseDealDateToIso('not-a-date'), '');
  assert.equal(parseNseDealDateToIso(''), '');
});

test('parseNseDealsCsv strips UTF-8 BOM, handles Indian comma formatting, and preserves small-value precision', () => {
  const csv = [
    '\uFEFF"Date ","Symbol ","Security Name ","Client Name ","Buy / Sell ","Quantity Traded ","Trade Price / Wght. Avg. Price ","Remarks "',
    '"23-NOV-2026","LENSKART","Lenskart Solutions Ltd","STEADVIEW   CAPITAL MAURITIUS","SELL","1,15,20,222","725.00","-"',
    '"23-NOV-2026","VINEETLAB","Vineet Labs","K L B SECURITIES PVT LTD","BUY","43","38.79","-"',
    '"INVALID-DT","BADROW","Bad Corp","CLIENT","BUY","100","10.00","-"',
  ].join('\n');

  const parsed = parseNseDealsCsv(csv, 'BULK');
  assert.equal(parsed.length, 2);

  assert.equal(parsed[0].symbol, 'LENSKART');
  assert.equal(parsed[0].date, '2026-11-23');
  assert.equal(parsed[0].clientName, 'STEADVIEW CAPITAL MAURITIUS');
  assert.equal(parsed[0].buySell, 'SELL');
  assert.equal(parsed[0].quantity, 11520222);
  assert.equal(parsed[0].tradePrice, 725);
  assert.equal(parsed[0].valueCr, 835.2161);
  assert.equal(parsed[0].exchange, 'NSE');
  assert.equal(parsed[0].verificationStatus, 'VERIFIED');

  assert.equal(parsed[1].symbol, 'VINEETLAB');
  assert.ok(parsed[1].valueCr > 0 && parsed[1].valueCr < 0.01);
});

test('mergeAndDeduplicateBulkBlockDeals collapses cross-listed BULK+BLOCK duplicate prints and enforces 30D window', () => {
  const deals: BulkBlockDealItem[] = [
    {
      date: '2026-11-23',
      dealType: 'BULK',
      symbol: 'LENSKART',
      clientName: 'STEADVIEW CAPITAL MAURITIUS LIMITED-FDI',
      buySell: 'SELL',
      quantity: 11520222,
      tradePrice: 725,
      valueCr: 835.2161,
    },
    {
      date: '2026-11-23',
      dealType: 'BLOCK',
      symbol: 'LENSKART',
      clientName: 'STEADVIEW  CAPITAL MAURITIUS LIMITED-FDI',
      buySell: 'SELL',
      quantity: 11520222,
      tradePrice: 725,
      valueCr: 835.2161,
    },
    {
      date: '2026-11-23',
      dealType: 'BLOCK',
      symbol: 'LENSKART',
      clientName: 'SOCIETE GENERALE - ODI',
      buySell: 'BUY',
      quantity: 11520222,
      tradePrice: 725,
      valueCr: 835.2161,
    },
    {
      date: '2026-09-01',
      dealType: 'BULK',
      symbol: 'LENSKART',
      clientName: 'STALE CLIENT',
      buySell: 'SELL',
      quantity: 500000,
      tradePrice: 700,
      valueCr: 35,
    },
  ];

  const merged = mergeAndDeduplicateBulkBlockDeals([], deals, '2026-11-24');
  assert.equal(merged.length, 2);
  const steadview = merged.find((d) => d.buySell === 'SELL');
  assert.equal(steadview?.dealType, 'BLOCK');

  const summary = getBulkBlock30DSummaryForSymbol(
    'LENSKART',
    { lastSyncedUtc: '2026-11-24T00:00:00Z', deals },
    '2026-11-24'
  );
  assert.equal(summary.totalDeals, 2);
  assert.equal(summary.buyValueCr, 835.22);
  assert.equal(summary.sellValueCr, 835.22);
  assert.equal(summary.netValueCr, 0);
  assert.equal(summary.sentiment, 'NEUTRAL');
  assert.equal(summary.twoWayOffsetting, true);
  assert.equal(summary.neverSoloBuyTrigger, true);
});

test('filterDealsWithin30Days drops expired and invalid dates cleanly', () => {
  const sample: BulkBlockDealItem[] = [
    {
      date: '2026-11-23',
      dealType: 'BULK',
      symbol: 'INFY',
      clientName: 'A',
      buySell: 'BUY',
      quantity: 1000,
      tradePrice: 1500,
      valueCr: 0.15,
    },
    {
      date: '2026-10-01',
      dealType: 'BULK',
      symbol: 'INFY',
      clientName: 'B',
      buySell: 'SELL',
      quantity: 1000,
      tradePrice: 1500,
      valueCr: 0.15,
    },
    {
      date: 'BAD',
      dealType: 'BULK',
      symbol: 'INFY',
      clientName: 'C',
      buySell: 'BUY',
      quantity: 1000,
      tradePrice: 1500,
      valueCr: 0.15,
    },
  ];

  const filtered = filterDealsWithin30Days(sample, '2026-11-24', 30);
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].date, '2026-11-23');
});

test('filterDealsWithin30Days rejects future dates and impossible calendar dates', () => {
  const deals: BulkBlockDealItem[] = [
    {
      date: '2099-12-10',
      dealType: 'BULK',
      symbol: 'INFY',
      clientName: 'TODAY',
      buySell: 'BUY',
      quantity: 1000,
      tradePrice: 1500,
      valueCr: 0.15,
    },
    {
      date: '2099-12-11',
      dealType: 'BULK',
      symbol: 'INFY',
      clientName: 'FUTURE',
      buySell: 'BUY',
      quantity: 1000,
      tradePrice: 1500,
      valueCr: 0.15,
    },
    {
      date: '2099-11-31',
      dealType: 'BULK',
      symbol: 'INFY',
      clientName: 'INVALID',
      buySell: 'BUY',
      quantity: 1000,
      tradePrice: 1500,
      valueCr: 0.15,
    },
  ];

  const filtered = filterDealsWithin30Days(deals, '2099-12-10', 30);
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].clientName, 'TODAY');
});

test('computeWeightedAvgBuyDealPrice computes quantity-weighted VWAP rather than arithmetic mean', () => {
  const deals: BulkBlockDealItem[] = [
    {
      date: '2026-11-23',
      dealType: 'BULK',
      symbol: 'TEST',
      clientName: 'SMALL PRINT',
      buySell: 'BUY',
      quantity: 100,
      tradePrice: 100,
      valueCr: 0.001,
    },
    {
      date: '2026-11-23',
      dealType: 'BLOCK',
      symbol: 'TEST',
      clientName: 'INSTITUTION',
      buySell: 'BUY',
      quantity: 999900,
      tradePrice: 200,
      valueCr: 19.998,
    },
  ];

  const vwap = computeWeightedAvgBuyDealPrice(deals);
  assert.equal(vwap, 199.99);
});

test('preserves distinct legitimate tranches while preventing duplicate re-ingestion', () => {
  const csvWithTwoTranches = [
    '"Date","Symbol","Security Name","Client Name","Buy / Sell","Quantity Traded","Trade Price / Wght. Avg. Price","Remarks"',
    '"23-NOV-2026","TCS","Tata Consultancy Services Ltd","NOMURA INDIA INVESTMENT FUND","BUY","50,000","4000.00","-"',
    '"23-NOV-2026","TCS","Tata Consultancy Services Ltd","NOMURA INDIA INVESTMENT FUND","BUY","50,000","4000.00","-"',
  ].join('\n');

  const firstBatch = parseNseDealsCsv(csvWithTwoTranches, 'BLOCK');
  assert.equal(firstBatch.length, 2);
  assert.equal(firstBatch[0].trancheSeq, 1);
  assert.equal(firstBatch[1].trancheSeq, 2);

  const mergedFirst = mergeAndDeduplicateBulkBlockDeals([], firstBatch, '2026-11-24');
  assert.equal(mergedFirst.length, 2);

  // Re-ingesting exact same snapshot must remain 2 rows (no multiplication)
  const reSynced = parseNseDealsCsv(csvWithTwoTranches, 'BLOCK');
  const mergedSecond = mergeAndDeduplicateBulkBlockDeals(mergedFirst, reSynced, '2026-11-24');
  assert.equal(mergedSecond.length, 2);
});

test('combines NSE & BSE bulk/block disclosures, excludes UNVERIFIED prints from directional totals, and flags two-way flow', () => {
  const revMap = buildReverseBseScripMap({ TCS: '532540' });

  const bseCsv = [
    '"Deal Date","Security Code","Security Name","Client Name","Deal Type","Quantity","Trade Price"',
    '"23-NOV-2026","532540","TCS LTD","MALABAR INDIA FUND","BUY","40000","4050.00"',
    '"23-NOV-2026","532540","TCS LTD","ALPHA ARB FUND","BUY","25000","4055.00"',
    '"23-NOV-2026","532540","TCS LTD","ALPHA ARB FUND","SELL","24000","4060.00"',
  ].join('\n');
  const bseCsvDeals = parseBseDealsCsv(bseCsv, 'BULK', revMap);
  assert.equal(bseCsvDeals.length, 3);
  assert.equal(bseCsvDeals[0].symbol, 'TCS');
  assert.equal(bseCsvDeals[0].exchange, 'BSE');
  assert.equal(bseCsvDeals[0].verificationStatus, 'VERIFIED');

  // BSE live block tape lacks buyer/seller side & client attribution -> marked UNVERIFIED
  const bseLiveJson = {
    Table1: [
      {
        ScripCode: '532540',
        Security_Name: 'TCS LTD',
        TRANDATE: '2026-11-23',
        QTY: '100000',
        Rate: '4050.00',
        SessionNO: '1',
        InstDttm: '2026-11-23T09:15:00',
      },
    ],
  };
  const bseLiveDeals = parseBseLiveBlockDealsJson(bseLiveJson, revMap);
  assert.equal(bseLiveDeals.length, 1);
  assert.equal(bseLiveDeals[0].symbol, 'TCS');
  assert.equal(bseLiveDeals[0].exchange, 'BSE');
  assert.equal(bseLiveDeals[0].buySell, 'UNVERIFIED');
  assert.equal(bseLiveDeals[0].verificationStatus, 'UNVERIFIED');

  const nseDeals: BulkBlockDealItem[] = [
    {
      date: '2026-11-22',
      dealType: 'BULK',
      symbol: 'TCS',
      clientName: 'FIDELITY BLUE CHIP FUND',
      buySell: 'BUY',
      quantity: 60000,
      tradePrice: 4040,
      valueCr: 24.24,
      exchange: 'NSE',
      verificationStatus: 'VERIFIED',
    },
  ];

  const merged = mergeAndDeduplicateBulkBlockDeals(
    nseDeals,
    [...bseCsvDeals, ...bseLiveDeals],
    '2026-11-24'
  );
  assert.equal(merged.length, 5);

  const summary = getBulkBlock30DSummaryForSymbol(
    'TCS',
    { lastSyncedUtc: '2026-11-24T00:00:00Z', deals: merged },
    '2026-11-24'
  );
  assert.deepEqual(summary.exchanges?.sort(), ['BSE', 'NSE']);
  assert.equal(summary.buyCount, 3);
  assert.equal(summary.sellCount, 1);
  assert.equal(summary.unverifiedCount, 1);
  assert.equal(summary.unverifiedValueCr, 40.5);
  assert.equal(summary.twoWayOffsetting, true);
  assert.ok(summary.sameClientTwoWayNames?.includes('ALPHA ARB FUND'));
  assert.match(summary.twoWayReason ?? '', /ALPHA ARB FUND/);
  assert.equal(summary.neverSoloBuyTrigger, true);
});

test('resolveBotScoringVerdict ensures bulk/block deals alone never trigger a BUY verdict', () => {
  // Base 50 + Bulk Deal Repeated Prints 10 = 60, with NO non-deal technical/accumulation triggers
  const soloBulkVerdict = resolveBotScoringVerdict({
    totalScore: 60,
    breakdown: [
      { label: 'Fast Entry Trigger Confirmed', points: 10, active: false },
      { label: 'EMA 21 > EMA 44 Bullish Trend / Cross', points: 8, active: false },
      { label: 'Bulk Deal Repeated Prints', points: 10, active: true },
    ],
  });
  assert.equal(soloBulkVerdict, 'WATCHLIST');

  // With a non-deal bullish confirmation active, normal BUY threshold applies
  const confirmedBuyVerdict = resolveBotScoringVerdict({
    totalScore: 60,
    breakdown: [
      { label: 'Fast Entry Trigger Confirmed', points: 10, active: true },
      { label: 'Bulk Deal Repeated Prints', points: 10, active: false },
    ],
  });
  assert.equal(confirmedBuyVerdict, 'BUY (50% SIZE)');
});

test('PIT window strictly honors past refIsoDate and excludes deals dated after refIsoDate (zero future leakage)', () => {
  mock.timers.setTime(Date.parse('2026-12-24T08:00:00Z'));
  const deals: BulkBlockDealItem[] = [
    {
      date: '2026-10-25',
      dealType: 'BULK',
      symbol: 'PITCO',
      clientName: 'AT_BOUNDARY_30D',
      buySell: 'BUY',
      quantity: 1000,
      tradePrice: 100,
      valueCr: 0.01,
    },
    {
      date: '2026-11-24',
      dealType: 'BLOCK',
      symbol: 'PITCO',
      clientName: 'AT_REF_DATE',
      buySell: 'BUY',
      quantity: 2000,
      tradePrice: 100,
      valueCr: 0.02,
    },
    {
      date: '2026-11-25',
      dealType: 'BULK',
      symbol: 'PITCO',
      clientName: 'ONE_DAY_AFTER_REF',
      buySell: 'BUY',
      quantity: 3000,
      tradePrice: 100,
      valueCr: 0.03,
    },
    {
      date: '2026-12-24',
      dealType: 'BLOCK',
      symbol: 'PITCO',
      clientName: 'LATER_SESSION_LEAK',
      buySell: 'SELL',
      quantity: 4000,
      tradePrice: 100,
      valueCr: 0.04,
    },
  ];

  const filtered = filterDealsWithin30Days(deals, '2026-11-24', 30);
  assert.deepEqual(
    filtered.map((d) => d.clientName),
    ['AT_BOUNDARY_30D', 'AT_REF_DATE']
  );

  const merged = mergeAndDeduplicateBulkBlockDeals([], deals, '2026-11-24');
  assert.deepEqual(
    merged.map((d) => d.clientName),
    ['AT_REF_DATE', 'AT_BOUNDARY_30D']
  );

  const summary = getBulkBlock30DSummaryForSymbol(
    'PITCO',
    { lastSyncedUtc: '2026-12-24T00:00:00Z', deals },
    '2026-11-24'
  );
  assert.equal(summary.totalDeals, 2);
  assert.equal(summary.sellCount, 0);
  assert.equal(summary.buyValueCr, 0.03);
});


