import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deriveStockChartZones } from './chartZones.ts';
import {
  computeCandlestickAutoscaleRange,
  fromStockActionPlan,
  normalizeCandlestickLevels,
} from './bhavcopyChartData.ts';
import { deriveStockActionPlan } from './stockActionPlan.ts';
import type { FundamentalProfile, ScreenerRow } from '../types/trading.ts';

function makeSummary(overrides: Partial<ScreenerRow> = {}): ScreenerRow {
  return {
    symbol: 'SBIN',
    series: 'EQ',
    latestDate: '2026-12-11',
    closePrice: 1141,
    prevClose: 1130.5,
    changePct: 0.93,
    volume: 6618708,
    turnoverCr: 748.19,
    avgTurnover20DCr: 1542.68,
    delivQty: 3123978,
    delivPer: 47.2,
    avgDeliv5D: 51.7,
    delivQtyRatio: 0.38,
    delivQtyRatioStatus: 'OK',
    delivValueCr: 356.45,
    deliveryCategory: 'NONE',
    deliveryStatus: 'NONE',
    rolling5dGt60Count: 0,
    maxConsecutiveRolling5dGt60: 0,
    dailyGt60Count: 5,
    valid30dSessions: 30,
    deliveryMean5: 51.7,
    aStreak21: 0,
    bStreak21: 0,
    consecutiveStreak: 0,
    totalQualifyingSessions: 1,
    firstStreakDate: '',
    rvol: 0.45,
    rvolBand: 'LOW',
    liquidityTier: 'STRONG',
    liquidityPass: true,
    fundamentalCoverage: 'MISSING',
    fundamentalPassCount: 0,
    fundamentalFailCount: 0,
    fundamentalFreshness: 'NOT_AVAILABLE',
    fundamentalAgeDays: 72,
    fundamentalRemark: 'Blocked',
    fundamentalSources: ['NSE XBRL'],
    fundamentalVerified: false,
    bseFilingVerified: false,
    bseQuoteMapped: false,
    reportingBasis: 'UNKNOWN',
    latestFilingDate: '2026-11-03',
    lastUpdatedUtc: '',
    providerSector: 'Financial Services',
    isIpo: false,
    listingDate: '1996-01-01',
    ipoAgeDays: 11302,
    companyName: 'State Bank of India',
    nextEarningsDate: '2027-02-04',
    marketCapInr: 10662285672448,
    marketCapCr: 1066229,
    marketCapCategory: 'LARGE_CAP',
    sessionsCount: 220,
    sma20: 1130,
    ema21: 1112.4,
    ema44: 1076.02,
    ema200: 1055.49,
    ema200Source: 'NSE_BHAVCOPY',
    ema200AsOfDate: '2026-12-11',
    aboveSma20: true,
    aboveEma21: true,
    aboveEma44: true,
    aboveEma200: true,
    ema21AboveEma44: true,
    ema21Cross44Bullish: false,
    ema21Cross44DaysAgo: null,
    priceCrossEma21: false,
    ema21RetestBounce: false,
    priceCrossEma44: false,
    ema44RetestBounce: false,
    priceEmaTags: [],
    ema21BreakoutDaysAgo: null,
    ema44BreakoutDaysAgo: null,
    rsi14: 62.1,
    atr14: 23.41,
    atrPct: 2.05,
    suggestedStopLoss: 1105.88,
    suggestedStopPct: 3.08,
    distFrom35dHighPct: -3.44,
    upDownVolRatio10d: 0.91,
    swingTier: 'NONE',
    clv: 1,
    xbrlFilingCount: 14,
    latestSignalSetup: 'Breakout',
    latestV8Score: 78,
    uTurnPeakPrice: 1234.7,
    uTurnTarget: 1111.23,
    uTurnDistPct: 2.68,
    uTurnStatus: 'CONFIRMED_SUPPORT',
    uTurnSubsequentCount: 188,
    uTurnBasis: 'PCT_10',
    uTurnStopLoss: 1055.89,
    topTurnTarget: null,
    topTurnDistPct: null,
    topTurnStatus: null,
    isT2tSeries: false,
    settlementSeriesType: 'EQ_NORMAL',
    t2tDeliveryNote: null,
    accumulationStage: null,
    relativeStrengthNifty: 2.56,
    niftyRsStatus: 'OUTPERFORMING',
    marketSectorAlignment: 'WAIT_FOR_DATA',
    qualityTier: 'PULLBACK_SUPPORT',
    isOverextended: false,
    baseContraction: null,
    catalystWinRate: null,
    ...overrides,
  } as ScreenerRow;
}

function makeFundamentals(overrides: Partial<FundamentalProfile> = {}): FundamentalProfile {
  return {
    symbol: 'CDSL',
    asOfDate: '2026-12-10',
    source: 'Screener.in (Secondary) + NSE XBRL',
    sourceUrl: '',
    reportingBasis: 'CONSOLIDATED',
    financialPeriodEnd: '2026-09-30',
    publicationDate: '2026-11-03',
    publicationDateStatus: 'VERIFIED',
    officialFilingUrl: '',
    officialFilingSource: 'NSE XBRL',
    bseFilingVerified: true,
    bseQuoteMapped: true,
    periodAlignmentStatus: 'ALIGNED',
    providerSector: 'Financial Services',
    revenueGrowthPct: 20,
    profitGrowthPct: 25,
    roePct: 28,
    rocePct: 35,
    debtToEquity: 0,
    interestCoverage: null,
    operatingCashFlowInr: 1000,
    freeCashFlowInr: 800,
    earningsQualityStatus: 'GOOD',
    valuationStatus: 'FAIR',
    trailingPE: 59.4,
    priceToBook: 10,
    marketCapInr: 200000000000,
    enterpriseValueInr: null,
    dividendYieldPct: 1,
    promoterHoldingPct: 15,
    fiiHoldingPct: 12,
    diiHoldingPct: 18,
    publicHoldingPct: 55,
    epsPrev: 5.62,
    epsCurr: 8.32,
    epsPrevPeriod: '2026-06-30',
    epsCurrPeriod: '2026-09-30',
    epsTtmPrev: 21,
    epsTtmCurr: 24.16,
    coverage: 'PARTIAL_DATA',
    availabilityStatus: 'PARTIAL_DATA',
    financialAuditStatus: 'PASS',
    fundamentalSources: ['NSE XBRL', 'Screener.in (Secondary)'],
    checks: [],
    passCount: 5,
    failCount: 0,
    missingCount: 2,
    blockedCount: 0,
    ...overrides,
  } as FundamentalProfile;
}

test('SBIN without NSE/BSE verified fundamentals uses TECHNICAL_EOD fallback and strictly ignores Yahoo', () => {
  const sbinSummary = makeSummary();
  const blockedYahooFund = makeFundamentals({
    symbol: 'SBIN',
    source: 'Yahoo Finance NSE (.NS)',
    financialAuditStatus: 'BLOCKED',
    fundamentalSources: ['YFinance (.NS)'],
    epsPrev: 26.12,
    epsCurr: 27.47,
    trailingPE: 11.79,
  });

  const zones = deriveStockChartZones({
    summary: sbinSummary,
    fundamentals: blockedYahooFund,
    history: [
      { symbol: 'SBIN', series: 'EQ', date: '2026-12-10', open: 1120, high: 1234.7, low: 933.9, close: 1130.5, prevClose: 1125, avgPrice: null, volume: 1000, trades: 10, delivQty: 500, delivPer: 50, turnoverLacs: 100 },
      { symbol: 'SBIN', series: 'EQ', date: '2026-12-11', open: 1130.5, high: 1148, low: 1125, close: 1141, prevClose: 1130.5, avgPrice: null, volume: 1000, trades: 10, delivQty: 500, delivPer: 47.2, turnoverLacs: 100 },
    ],
  });

  assert.ok(zones);
  assert.equal(zones.hasVerifiedEpsZones, false);
  assert.equal(zones.supportZone.basis, 'TECHNICAL_EOD');
  assert.equal(zones.resistanceZone.basis, 'TECHNICAL_EOD');
  assert.ok(zones.supportZone.high < zones.resistanceZone.low);
  // Support anchored around SBIN uTurnTarget 1111.23 (not Yahoo EPS*PE*0.9 ~1138)
  assert.equal(zones.supportZone.low, Number((1111.23 * 0.98).toFixed(2)));
  assert.equal(zones.supportZone.high, Number((1111.23 * 1.02).toFixed(2)));
});

test('high-growth NSE/BSE verified stock (CDSL) never inverts Green Zone above Red Zone', () => {
  const cdslSummary = makeSummary({
    symbol: 'CDSL',
    closePrice: 1391.2,
    ema21: 1410.94,
    uTurnPeakPrice: 1511,
    fundamentalCoverage: 'PARTIAL_DATA',
    fundamentalSources: ['NSE XBRL', 'Screener.in (Secondary)'],
  });
  const cdslFund = makeFundamentals();

  const zones = deriveStockChartZones({
    summary: cdslSummary,
    fundamentals: cdslFund,
    history: [
      { symbol: 'CDSL', series: 'EQ', date: '2026-12-10', open: 1380, high: 1511, low: 1116.3, close: 1391.2, prevClose: 1385, avgPrice: null, volume: 1000, trades: 10, delivQty: 500, delivPer: 50, turnoverLacs: 100 },
    ],
  });

  assert.ok(zones);
  assert.equal(zones.hasVerifiedEpsZones, true);
  assert.equal(zones.supportZone.basis, 'NSE_BSE_EPS');
  assert.equal(zones.resistanceZone.basis, 'NSE_BSE_EPS');
  assert.ok(
    zones.supportZone.high < zones.resistanceZone.low,
    `Expected Green (${zones.supportZone.high}) < Red (${zones.resistanceZone.low})`
  );
  // Growth-stock Green Zone uses TTM-aligned EPS (24.16 * 59.4 * 0.9 = 1291.59 < close 1391.2)
  assert.ok(zones.supportZone.high < cdslSummary.closePrice);
  assert.equal(zones.supportZone.low, Number(((24.16 * 59.4 * 0.9) * 0.98).toFixed(2)));
  // Red Zone uses 2Q annualized run-rate (27.88) * Peak P/E (62.54) = 1743.62 (matching server Turnaround Top)
  assert.equal(zones.resistanceZone.low, Number((1743.62 * 0.96).toFixed(2)));
  assert.equal(zones.resistanceZone.high, Number((1743.62 * 1.02).toFixed(2)));
});

test('AVOID stance preserves reference Yellow EMA21 Entry Zone without fabricating SL/Targets', () => {
  const relianceSummary = makeSummary({
    symbol: 'RELIANCE',
    closePrice: 1284.7,
    ema21: 1327.52,
    aboveEma21: false,
    suggestedStopLoss: 1241.11,
    uTurnStatus: 'BROKEN_DOWN',
  });
  const plan = deriveStockActionPlan(relianceSummary);
  assert.equal(plan.stance, 'AVOID');

  const levels = fromStockActionPlan(plan);
  assert.equal(levels.isReferenceEntryZone, true);
  assert.equal(levels.buyZoneLow, Number((1327.52 * 0.985).toFixed(2)));
  assert.equal(levels.buyZoneHigh, Number((1327.52 * 1.025).toFixed(2)));
  assert.equal(levels.stopLoss, null);
  assert.equal(levels.target1, null);

  const normalized = normalizeCandlestickLevels(levels);
  assert.equal(normalized.hasEntryBand, true);
  assert.equal(normalized.isReferenceEntryZone, true);
  assert.equal(normalized.stopLoss, null);
});

test('deriveStockActionPlan applies the approved 0.50 minimum risk/share floor and returns null R:R once live price exceeds target', () => {
  const pennySummary = makeSummary({
    symbol: 'PENNY',
    closePrice: 10.0,
    ema21: 9.9,
    aboveEma21: true,
    suggestedStopLoss: 9.75,
    uTurnStatus: 'ABOVE_ZONE',
    swingTier: 'TIER_1_READY',
  });

  const eodPlan = deriveStockActionPlan(pennySummary);
  assert.equal(eodPlan.target1Price, 10.75);
  // R:R remains based on the actual 0.25 stop distance; the 0.50 floor only sets target construction.
  assert.equal(eodPlan.target1RewardRisk, 3);

  const liveAboveT1Plan = deriveStockActionPlan(pennySummary, 10.8);
  assert.equal(liveAboveT1Plan.target1Price, 10.75);
  assert.equal(liveAboveT1Plan.target1RewardRisk, null);
  assert.ok(liveAboveT1Plan.target2RewardRisk !== null && liveAboveT1Plan.target2RewardRisk > 0);
});

test('computeCandlestickAutoscaleRange expands to fit off-screen Green/Red zones while guarding extreme outliers', () => {
  const candles = [
    { time: '2026-12-10', open: 150, high: 235.5, low: 141.8, close: 155 },
    { time: '2026-12-11', open: 155, high: 160, low: 145, close: 158 },
  ];
  const emptyLevels = normalizeCandlestickLevels(null);
  const range = computeCandlestickAutoscaleRange(null, candles, emptyLevels, true, {
    supportZone: { low: 104.47, high: 108.74 },
    resistanceZone: { low: 226.08, high: 240.21 },
  });

  assert.ok(range);
  assert.ok(range.minValue <= 104.47, `Expected minValue <= 104.47, got ${range.minValue}`);
  assert.ok(range.maxValue >= 240.21, `Expected maxValue >= 240.21, got ${range.maxValue}`);

  // Extreme 5x outlier should not flatten candles
  const outlierRange = computeCandlestickAutoscaleRange(null, candles, emptyLevels, true, {
    supportZone: { low: 10, high: 12 },
    resistanceZone: { low: 1200, high: 1300 },
  });
  assert.ok(outlierRange);
  assert.equal(outlierRange.minValue, 141.8);
  assert.equal(outlierRange.maxValue, 235.5);
});

test('JKTYRE broken U-Turn support anchors Green Zone below close price rather than picking broken 550 uTurnTarget', () => {
  const jktyreSummary = makeSummary({
    symbol: 'JKTYRE',
    closePrice: 386.55,
    ema21: 369.18,
    ema44: 360.76,
    uTurnPeakPrice: 611.9,
    uTurnTarget: 550.71,
    uTurnStatus: 'BROKEN_DOWN',
    fundamentalSources: ['NSE XBRL', 'Screener.in (Secondary)', 'BSE Live Quote'],
  });

  const jkHistory = [
    { symbol: 'JKTYRE', series: 'EQ', date: '2026-12-08', open: 385, high: 395, low: 381.8, close: 388, prevClose: 385, avgPrice: null, volume: 1000, trades: 10, delivQty: 500, delivPer: 50, turnoverLacs: 100 },
    { symbol: 'JKTYRE', series: 'EQ', date: '2026-12-09', open: 388, high: 392, low: 384, close: 385, prevClose: 388, avgPrice: null, volume: 1000, trades: 10, delivQty: 500, delivPer: 50, turnoverLacs: 100 },
    { symbol: 'JKTYRE', series: 'EQ', date: '2026-12-10', open: 385, high: 390, low: 383, close: 387, prevClose: 385, avgPrice: null, volume: 1000, trades: 10, delivQty: 500, delivPer: 50, turnoverLacs: 100 },
    { symbol: 'JKTYRE', series: 'EQ', date: '2026-12-11', open: 387, high: 389, low: 385, close: 386.55, prevClose: 387, avgPrice: null, volume: 1000, trades: 10, delivQty: 500, delivPer: 50, turnoverLacs: 100 },
  ];

  const zones = deriveStockChartZones({
    summary: jktyreSummary,
    fundamentals: null, // Technical EOD mode
    history: jkHistory,
  });

  assert.ok(zones);
  assert.equal(zones.hasVerifiedEpsZones, false);
  assert.equal(zones.supportZone.basis, 'TECHNICAL_EOD');
  // Green Zone must be strictly below or at closePrice (386.55), NOT around broken uTurnTarget (550.71)
  assert.ok(zones.supportZone.low < jktyreSummary.closePrice);
  assert.ok(zones.supportZone.high <= jktyreSummary.closePrice * 1.02);
  assert.notEqual(zones.supportZone.low, Number((550.71 * 0.98).toFixed(2)));
});

test('verified Indian sources are accepted for NSE_BSE_EPS mode even when financialAuditStatus is BLOCKED due to incomplete gates', () => {
  const summary = makeSummary({
    symbol: 'JKTYRE',
    closePrice: 386.55,
    ema21: 369.18,
    ema44: 360.76,
    uTurnPeakPrice: 611.9,
    fundamentalSources: ['NSE XBRL', 'Screener.in (Secondary)', 'BSE Live Quote'],
  });

  const fund = makeFundamentals({
    symbol: 'JKTYRE',
    source: 'Screener.in (Secondary) + BSE Live Quote + NSE XBRL',
    financialAuditStatus: 'BLOCKED',
    fundamentalSources: ['NSE XBRL', 'Screener.in (Secondary)', 'BSE Live Quote'],
    epsPrev: 1.53,
    epsCurr: 2.26,
    epsTtmCurr: 17.17,
    trailingPE: 19.9,
  });

  const zones = deriveStockChartZones({
    summary,
    fundamentals: fund,
    history: [
      { symbol: 'JKTYRE', series: 'EQ', date: '2026-12-11', open: 387, high: 389, low: 381.8, close: 386.55, prevClose: 387, avgPrice: null, volume: 1000, trades: 10, delivQty: 500, delivPer: 50, turnoverLacs: 100 },
    ],
  });

  assert.ok(zones);
  assert.equal(zones.hasVerifiedEpsZones, true);
  assert.equal(zones.supportZone.basis, 'NSE_BSE_EPS');
  assert.ok(zones.supportZone.low < summary.closePrice);
  assert.ok(zones.resistanceZone.high >= summary.closePrice);
});

