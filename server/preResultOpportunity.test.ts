import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildCatalystScreener,
  evaluate4QuarterBusinessTrend,
  evaluatePreResultSwingOpportunity,
  getUpcomingResultObservationList,
  reconcileUpcomingResultDate,
} from './catalystFetcher.ts';
import type {
  BulkBlock30DSummary,
  DailyBhavRow,
  FundamentalProfile,
  QuarterlyFinancialPoint,
  ScreenerRow,
} from '../src/types/trading.ts';

function makeHistory(params: {
  symbol?: string;
  sessions?: number;
  startClose?: number;
  dailyReturnPct?: number;
  delivPer?: number;
  volume?: number;
  delivRatio?: number;
  rangePct?: number;
  recentRangeShrink?: number;
}): DailyBhavRow[] {
  const {
    symbol = 'TESTCO',
    sessions = 55,
    startClose = 480,
    dailyReturnPct = 0.08,
    delivPer = 64,
    volume = 1_200_000,
    delivRatio = 1.6,
    rangePct = 2.2,
    recentRangeShrink = 0.55,
  } = params;

  const out: DailyBhavRow[] = [];
  let price = startClose;
  const startMs = Date.parse('2026-09-15T00:00:00Z');
  for (let i = 0; i < sessions; i++) {
    const dt = new Date(startMs + i * 86_400_000).toISOString().slice(0, 10);
    const prev = price;
    price = Number((prev * (1 + dailyReturnPct / 100)).toFixed(2));
    const isRecent5 = i >= sessions - 5;
    const effRange = rangePct * (isRecent5 ? recentRangeShrink : 1);
    const half = (price * (effRange / 100)) / 2;
    const high = Number((price + half).toFixed(2));
    const low = Number((price - half * 0.7).toFixed(2));
    const open = Number((prev * 1.001).toFixed(2));
    const dayVol = isRecent5 ? Math.round(volume * 1.3) : volume;
    const delivQty = Math.round(dayVol * (delivPer / 100) * (isRecent5 ? delivRatio / 1.2 : 1));
    out.push({
      date: dt,
      symbol,
      series: 'EQ',
      prevClose: prev,
      open,
      high,
      low,
      close: price,
      avgPrice: price,
      volume: dayVol,
      turnoverLacs: Number(((dayVol * price) / 100_000).toFixed(2)),
      trades: 12000,
      delivQty,
      delivPer,
    });
  }
  return out;
}

function makeScreenerRow(overrides: Partial<ScreenerRow> = {}): ScreenerRow {
  return {
    symbol: 'TESTCO',
    series: 'EQ',
    latestDate: '2026-12-04',
    closePrice: 500,
    prevClose: 495,
    changePct: 1.01,
    volume: 1_500_000,
    turnoverCr: 75,
    avgTurnover20DCr: 65,
    delivQty: 960_000,
    delivPer: 64,
    avgDeliv5D: 62,
    delivQtyRatio: 1.65,
    delivQtyRatioStatus: 'OK',
    delivValueCr: 48,
    deliveryCategory: 'A_AND_B',
    deliveryStatus: 'HIGH_ACCUMULATION',
    rolling5dGt60Count: 4,
    dailyGt60Count: 12,
    valid30dSessions: 20,
    consecutiveStreak: 4,
    totalQualifyingSessions: 14,
    firstStreakDate: '2026-11-28',
    rvol: 1.8,
    rvolBand: 'HIGH',
    liquidityTier: 'STRONG',
    liquidityPass: true,
    fundamentalCoverage: 'COMPLETE',
    fundamentalPassCount: 7,
    fundamentalFailCount: 0,
    fundamentalFreshness: 'LATEST',
    fundamentalAgeDays: 25,
    fundamentalRemark: 'Verified',
    fundamentalSources: ['Screener.in', 'BSE'],
    fundamentalVerified: true,
    bseFilingVerified: true,
    bseQuoteMapped: true,
    reportingBasis: 'CONSOLIDATED',
    latestFilingDate: '2026-11-08',
    lastUpdatedUtc: '2026-12-04T12:00:00Z',
    providerSector: 'Capital Goods',
    isIpo: false,
    listingDate: '2018-01-01',
    companyName: 'Test Precision Ltd',
    sessionsCount: 55,
    sma20: 492,
    ema21: 494,
    ema44: 480,
    aboveSma20: true,
    aboveEma21: true,
    aboveEma44: true,
    ema21AboveEma44: true,
    ema21Cross44Bullish: false,
    ema21Cross44DaysAgo: null,
    marketCapInr: 42_000_000_000,
    marketCapCr: 4200,
    marketCapCategory: 'SMALL_CAP',
    rsi14: 60,
    atr14: 10,
    atrPct: 2.0,
    suggestedStopLoss: 482,
    suggestedStopPct: 3.6,
    distFrom35dHighPct: -2.0,
    upDownVolRatio10d: 1.5,
    swingTier: 'TIER_1_READY',
    clv: 0.72,
    xbrlFilingCount: 4,
    latestSignalSetup: 'CONTINUATION',
    latestV8Score: 78,
    uTurnPeakPrice: null,
    uTurnTarget: null,
    uTurnDistPct: null,
    uTurnStatus: null,
    uTurnSubsequentCount: 0,
    uTurnBasis: null,
    topTurnTarget: null,
    topTurnDistPct: null,
    topTurnStatus: null,
    isT2tSeries: false,
    settlementSeriesType: 'EQ_NORMAL',
    relativeStrengthNifty: 4.5,
    niftyRsStatus: 'OUTPERFORMING',
    isOverextended: false,
    ...overrides,
  };
}

function makeFundamentals(
  quarters: QuarterlyFinancialPoint[],
  overrides: Partial<FundamentalProfile> = {}
): FundamentalProfile {
  return {
    symbol: 'TESTCO',
    asOfDate: '2026-12-04',
    source: 'Screener.in',
    sourceUrl: 'https://www.screener.in/company/TESTCO/consolidated/',
    reportingBasis: 'CONSOLIDATED',
    financialPeriodEnd: '2026-09-30',
    publicationDate: '2026-11-08',
    publicationDateStatus: 'VERIFIED',
    officialFilingUrl: 'https://www.bseindia.com',
    officialFilingSource: 'BSE',
    bseFilingVerified: true,
    bseQuoteMapped: true,
    periodAlignmentStatus: 'ALIGNED',
    providerSector: 'Capital Goods',
    revenueGrowthPct: 24,
    profitGrowthPct: 38,
    roePct: 21,
    rocePct: 24,
    debtToEquity: 0.2,
    interestCoverage: 14,
    operatingCashFlowInr: 2_500_000_000,
    freeCashFlowInr: 1_800_000_000,
    earningsQualityStatus: 'HIGH',
    valuationStatus: 'REASONABLE',
    trailingPE: 26,
    priceToBook: 4.1,
    marketCapInr: 42_000_000_000,
    enterpriseValueInr: 40_000_000_000,
    dividendYieldPct: 0.4,
    promoterHoldingPct: 62,
    fiiHoldingPct: 12,
    diiHoldingPct: 14,
    publicHoldingPct: 12,
    epsPrev: 6.2,
    epsCurr: 8.6,
    epsPrevPeriod: 'Sep 2025',
    epsCurrPeriod: 'Sep 2026',
    epsTtmPrev: 22,
    epsTtmCurr: 30,
    coverage: 'COMPLETE',
    fundamentalFreshness: 'LATEST',
    fundamentalAgeDays: 26,
    fundamentalRemark: 'Verified Q2 FY27',
    fundamentalSources: ['Screener.in', 'BSE'],
    latestFilingDate: '2026-11-08',
    lastUpdatedUtc: '2026-12-04T12:00:00Z',
    nextEarningsDate: '2026-12-26',
    isEarningsDateEstimate: false,
    resultDateStatus: 'OFFICIAL',
    resultDateSource: 'BSE Forthcoming Results',
    resultDateUpdatedUtc: '2026-12-04T12:00:00Z',
    quarterlyHistory: quarters,
    checks: [],
    passCount: 7,
    failCount: 0,
    missingCount: 0,
    blockedCount: 0,
    ...overrides,
  };
}

const ACCELERATING_8Q: QuarterlyFinancialPoint[] = [
  { period: '2024-12-31', label: 'Dec 2024', salesCr: 400, operatingProfitCr: 64, opmPct: 16.0, netProfitCr: 40, eps: 4.0 },
  { period: '2025-03-31', label: 'Mar 2025', salesCr: 420, operatingProfitCr: 68, opmPct: 16.2, netProfitCr: 42, eps: 4.2 },
  { period: '2025-06-30', label: 'Jun 2025', salesCr: 430, operatingProfitCr: 71, opmPct: 16.5, netProfitCr: 45, eps: 4.5 },
  { period: '2025-09-30', label: 'Sep 2025', salesCr: 450, operatingProfitCr: 76, opmPct: 16.9, netProfitCr: 48, eps: 4.8 },
  { period: '2025-12-31', label: 'Dec 2025', salesCr: 448, operatingProfitCr: 76, opmPct: 17.0, netProfitCr: 48, eps: 4.8 },
  { period: '2026-03-31', label: 'Mar 2026', salesCr: 485, operatingProfitCr: 85, opmPct: 17.5, netProfitCr: 54, eps: 5.4 },
  { period: '2026-06-30', label: 'Jun 2026', salesCr: 525, operatingProfitCr: 95, opmPct: 18.1, netProfitCr: 61, eps: 6.1 },
  { period: '2026-09-30', label: 'Sep 2026', salesCr: 585, operatingProfitCr: 112, opmPct: 19.1, netProfitCr: 72, eps: 7.2 },
];

const NEUTRAL_DEALS: BulkBlock30DSummary = {
  totalDeals: 1,
  buyCount: 1,
  sellCount: 0,
  buyValueCr: 18,
  sellValueCr: 0,
  netValueCr: 18,
  sentiment: 'POSITIVE',
  sentimentLabel: 'Net Institutional Buy',
  buyPct: 100,
  deals: [],
};

test('reconcileUpcomingResultDate prioritizes Official BSE/NSE over earlier Estimated Yahoo date and handles UNAVAILABLE honestly', () => {
  const officialWins = reconcileUpcomingResultDate({
    refIso: '2026-12-04',
    officialNseBoardDate: '2026-12-26',
    officialNseSource: 'NSE Board Meeting Filing',
    officialNseUpdatedUtc: '2026-12-04T10:00:00Z',
    fundDate: '2026-12-12', // earlier Yahoo estimate must NOT beat official NSE/BSE filing
    fundIsEstimate: true,
    fundSource: 'Yahoo Finance Calendar',
    fundStatus: 'ESTIMATED',
  });
  assert.equal(officialWins.resultDateStatus, 'OFFICIAL');
  assert.equal(officialWins.isResultEstimate, false);
  assert.equal(officialWins.nextResultDate, '2026-12-26');
  assert.equal(officialWins.daysToResult, 22);
  assert.equal(officialWins.resultSource, 'NSE Board Meeting Filing');

  const yahooRemainsEstimate = reconcileUpcomingResultDate({
    refIso: '2026-12-04',
    rowDate: '2026-12-20',
    fundDate: '2026-12-20',
    fundIsEstimate: true,
    fundSource: 'Yahoo Finance Calendar',
    fundStatus: 'ESTIMATED',
  });
  assert.equal(yahooRemainsEstimate.resultDateStatus, 'ESTIMATED');
  assert.equal(yahooRemainsEstimate.isResultEstimate, true);
  assert.equal(yahooRemainsEstimate.nextResultDate, '2026-12-20');
  assert.equal(yahooRemainsEstimate.daysToResult, 16);

  const pastOrMissing = reconcileUpcomingResultDate({
    refIso: '2026-12-04',
    fundDate: '2026-11-10',
    rowDate: '',
  });
  assert.equal(pastOrMissing.resultDateStatus, 'UNAVAILABLE');
  assert.equal(pastOrMissing.nextResultDate, '');
  assert.equal(pastOrMissing.daysToResult, null);
  assert.equal(pastOrMissing.resultPriority, 'UNSCHEDULED');
});

test('evaluate4QuarterBusinessTrend classifies accelerating, decelerating, turnaround, declining, and <4Q fail-closed with consensus UNAVAILABLE', () => {
  const acc = evaluate4QuarterBusinessTrend(makeFundamentals(ACCELERATING_8Q));
  assert.equal(acc.classification, 'STRONG_ACCELERATING');
  assert.equal(acc.marginExpanding, true);
  assert.equal(acc.revenueProfitAligned, true);
  assert.equal(acc.consensusEstimatesStatus, 'UNAVAILABLE');
  assert.ok((acc.opmDeltaBps ?? 0) > 100);

  const weakQ: QuarterlyFinancialPoint[] = [
    { period: '2024-12-31', salesCr: 500, operatingProfitCr: 100, opmPct: 20, netProfitCr: 65, eps: 6.5 },
    { period: '2025-03-31', salesCr: 490, operatingProfitCr: 95, opmPct: 19.4, netProfitCr: 60, eps: 6.0 },
    { period: '2025-06-30', salesCr: 480, operatingProfitCr: 90, opmPct: 18.8, netProfitCr: 55, eps: 5.5 },
    { period: '2025-09-30', salesCr: 470, operatingProfitCr: 85, opmPct: 18.1, netProfitCr: 52, eps: 5.2 },
    { period: '2025-12-31', salesCr: 460, operatingProfitCr: 78, opmPct: 17.0, netProfitCr: 46, eps: 4.6 },
    { period: '2026-03-31', salesCr: 440, operatingProfitCr: 70, opmPct: 15.9, netProfitCr: 40, eps: 4.0 },
    { period: '2026-06-30', salesCr: 420, operatingProfitCr: 60, opmPct: 14.3, netProfitCr: 32, eps: 3.2 },
    { period: '2026-09-30', salesCr: 400, operatingProfitCr: 52, opmPct: 13.0, netProfitCr: 26, eps: 2.6 },
  ];
  const dec = evaluate4QuarterBusinessTrend(
    makeFundamentals(weakQ, { profitGrowthPct: -50, revenueGrowthPct: -15 })
  );
  assert.equal(dec.classification, 'WEAK_DECLINING');
  assert.equal(dec.consensusEstimatesStatus, 'UNAVAILABLE');

  const turnaroundQ: QuarterlyFinancialPoint[] = [
    { period: '2025-09-30', salesCr: 300, operatingProfitCr: 5, opmPct: 1.7, netProfitCr: -12, eps: -1.2 },
    { period: '2025-12-31', salesCr: 310, operatingProfitCr: 8, opmPct: 2.6, netProfitCr: -6, eps: -0.6 },
    { period: '2026-03-31', salesCr: 340, operatingProfitCr: 22, opmPct: 6.5, netProfitCr: 8, eps: 0.8 },
    { period: '2026-06-30', salesCr: 365, operatingProfitCr: 34, opmPct: 9.3, netProfitCr: 16, eps: 1.6 },
    { period: '2026-09-30', salesCr: 390, operatingProfitCr: 45, opmPct: 11.5, netProfitCr: 24, eps: 2.4 },
  ];
  const turn = evaluate4QuarterBusinessTrend(makeFundamentals(turnaroundQ));
  assert.equal(turn.classification, 'TURNAROUND');
  assert.equal(turn.consensusEstimatesStatus, 'UNAVAILABLE');

  const insufficient = evaluate4QuarterBusinessTrend(makeFundamentals(ACCELERATING_8Q.slice(-3)));
  assert.equal(insufficient.classification, 'INSUFFICIENT_QUARTERS');
  assert.equal(insufficient.quartersAvailable, 3);
  assert.equal(insufficient.consensusEstimatesStatus, 'UNAVAILABLE');
});

test('evaluatePreResultSwingOpportunity approves clean setup and strictly vetoes <=5d imminent result', () => {
  const hist = makeHistory({ sessions: 60 });
  const lastClose = hist[hist.length - 1].close!;
  const row = makeScreenerRow({
    closePrice: lastClose,
    ema21: Number((lastClose * 0.985).toFixed(2)),
    ema44: Number((lastClose * 0.95).toFixed(2)),
    atr14: Number((lastClose * 0.02).toFixed(2)),
    suggestedStopLoss: Number((lastClose * 0.96).toFixed(2)),
  });
  const fund = makeFundamentals(ACCELERATING_8Q);
  const sectorMap = new Map<string, number>([['CAPITAL GOODS', 1.2]]);

  const official22d = reconcileUpcomingResultDate({
    refIso: '2026-12-04',
    officialBseBoardDate: '2026-12-26',
    officialBseSource: 'BSE Forthcoming Results',
  });
  const cleanOpp = evaluatePreResultSwingOpportunity({
    row,
    fund,
    history: hist,
    sector1mReturnMap: sectorMap,
    news7D: [
      {
        title: 'Test Precision wins Rs 240 Cr defense order',
        url: 'https://example.com',
        source: 'Exchange',
        publishedAtUtc: '2026-12-02T10:00:00Z',
        ageDays: 2,
        sentiment: 'POSITIVE',
      },
    ],
    announcements: [
      {
        date: '2026-12-02',
        symbol: 'TESTCO',
        category: 'ORDER_WIN',
        subject: 'Order Win',
        details: 'New domestic contract',
        attachmentUrl: '',
        sentiment: 'POSITIVE',
      },
    ],
    bulkBlock30D: NEUTRAL_DEALS,
    reconciledDate: official22d,
    polarity: 'POSITIVE',
  });

  assert.equal(cleanOpp.setupBucket, 'PRE_RESULT_BUYING_SETUP');
  assert.ok(cleanOpp.opportunityScore >= 65, `Expected score >= 65, got ${cleanOpp.opportunityScore}`);
  assert.equal(cleanOpp.dataConfidenceLabel, 'HIGH');
  assert.equal(cleanOpp.tradePlan.newEntryRestricted, false);
  assert.equal(cleanOpp.tradePlan.rrValid, true);
  assert.ok((cleanOpp.tradePlan.rewardRiskRatio ?? 0) >= 2.0);

  // Same exact clean setup but result is in 3 calendar days -> mandatory <=5d entry restriction!
  const imminent3d = reconcileUpcomingResultDate({
    refIso: '2026-12-04',
    officialBseBoardDate: '2026-12-07',
    officialBseSource: 'BSE Forthcoming Results',
  });
  const imminentOpp = evaluatePreResultSwingOpportunity({
    row,
    fund,
    history: hist,
    sector1mReturnMap: sectorMap,
    news7D: [],
    announcements: [],
    bulkBlock30D: NEUTRAL_DEALS,
    reconciledDate: imminent3d,
    polarity: 'POSITIVE',
  });

  assert.equal(imminentOpp.tradePlan.newEntryRestricted, true);
  assert.equal(imminentOpp.tradePlan.eventRiskLevel, 'HIGH_IMMINENT');
  assert.equal(imminentOpp.setupBucket, 'RESULT_RISK_AVOID');
  assert.ok(imminentOpp.tradePlan.eventGapWarning?.includes('3 calendar day'));
});

test('evaluatePreResultSwingOpportunity rejects missing data, overextension, poor R:R, negative deals, and T2T', () => {
  const hist = makeHistory({ sessions: 60 });
  const lastClose = hist[hist.length - 1].close!;
  const baseRow = makeScreenerRow({
    closePrice: lastClose,
    ema21: Number((lastClose * 0.985).toFixed(2)),
    ema44: Number((lastClose * 0.95).toFixed(2)),
    atr14: Number((lastClose * 0.02).toFixed(2)),
  });
  const date20d = reconcileUpcomingResultDate({
    refIso: '2026-12-04',
    officialBseBoardDate: '2026-12-24',
  });
  const fund = makeFundamentals(ACCELERATING_8Q);

  // 1. Missing fundamentals & short history -> degraded scoring, 0 missing credit, cannot be PRE_RESULT_BUYING_SETUP
  const missingOpp = evaluatePreResultSwingOpportunity({
    row: makeScreenerRow({
      closePrice: lastClose,
      delivPer: null,
      delivQtyRatio: null,
      rvol: null,
      atr14: null,
      relativeStrengthNifty: null,
      niftyRsStatus: 'NOT AVAILABLE',
    }),
    fund: undefined,
    history: [],
    news7D: [],
    announcements: [],
    bulkBlock30D: { totalDeals: 0, buyCount: 0, sellCount: 0, buyValueCr: 0, sellValueCr: 0, netValueCr: 0, sentiment: 'NONE', deals: [] },
    reconciledDate: date20d,
    polarity: 'UNKNOWN',
  });
  assert.equal(missingOpp.opportunityBreakdown.degradedScoring, true);
  assert.ok(missingOpp.opportunityBreakdown.missingEvidenceFlags.length >= 4);
  assert.equal(missingOpp.dataConfidenceLabel, 'LOW');
  // LOW-confidence data must never qualify for a pre-result buying setup.
  assert.notEqual(missingOpp.setupBucket, 'PRE_RESULT_BUYING_SETUP');

  // 2. Overextended price (> 15% 10D run-up / RSI >= 75) -> RESULT_RISK_AVOID
  const extendedOpp = evaluatePreResultSwingOpportunity({
    row: { ...baseRow, isOverextended: true, rsi14: 78 },
    fund,
    history: hist,
    news7D: [],
    announcements: [],
    bulkBlock30D: NEUTRAL_DEALS,
    reconciledDate: date20d,
    polarity: 'POSITIVE',
  });
  assert.equal(extendedOpp.priceAction.isOverextended, true);
  assert.equal(extendedOpp.setupBucket, 'RESULT_RISK_AVOID');

  // 3. Wide stop (> 9% stop distance) -> invalid R:R -> RESULT_RISK_AVOID
  const wideHist = makeHistory({ sessions: 60, rangePct: 26, recentRangeShrink: 1 }).map((bar, idx, arr) =>
    idx >= arr.length - 10 ? { ...bar, low: Number((lastClose * 0.86).toFixed(2)) } : bar
  );
  const wideLastClose = wideHist[wideHist.length - 1].close!;
  const wideStopOpp = evaluatePreResultSwingOpportunity({
    row: {
      ...baseRow,
      closePrice: wideLastClose,
      atr14: Number((wideLastClose * 0.08).toFixed(2)),
      suggestedStopLoss: Number((wideLastClose * 0.85).toFixed(2)),
    },
    fund,
    history: wideHist,
    news7D: [],
    announcements: [],
    bulkBlock30D: NEUTRAL_DEALS,
    reconciledDate: date20d,
    polarity: 'POSITIVE',
  });
  assert.equal(wideStopOpp.tradePlan.rrValid, false);
  assert.equal(wideStopOpp.setupBucket, 'RESULT_RISK_AVOID');

  // 4. Negative bulk/block deals -> RESULT_RISK_AVOID
  const negDealOpp = evaluatePreResultSwingOpportunity({
    row: baseRow,
    fund,
    history: hist,
    news7D: [],
    announcements: [],
    bulkBlock30D: {
      totalDeals: 2,
      buyCount: 0,
      sellCount: 2,
      buyValueCr: 0,
      sellValueCr: 45,
      netValueCr: -45,
      sentiment: 'NEGATIVE',
      deals: [],
    },
    reconciledDate: date20d,
    polarity: 'POSITIVE',
  });
  assert.equal(negDealOpp.setupBucket, 'RESULT_RISK_AVOID');

  // 5. Mandatory T2T -> RESULT_RISK_AVOID
  const t2tOpp = evaluatePreResultSwingOpportunity({
    row: { ...baseRow, isT2tSeries: true, settlementSeriesType: 'T2T_MANDATORY' },
    fund,
    history: hist,
    news7D: [],
    announcements: [],
    bulkBlock30D: NEUTRAL_DEALS,
    reconciledDate: date20d,
    polarity: 'POSITIVE',
  });
  assert.equal(t2tOpp.setupBucket, 'RESULT_RISK_AVOID');
});

test('getUpcomingResultObservationList and buildCatalystScreener filter by bucket and dateStatus cleanly', () => {
  const hist = makeHistory({ sessions: 60 });
  const lastClose = hist[hist.length - 1].close!;
  const rowReady = makeScreenerRow({
    symbol: 'READYCO',
    closePrice: lastClose,
    ema21: Number((lastClose * 0.985).toFixed(2)),
    ema44: Number((lastClose * 0.95).toFixed(2)),
    atr14: Number((lastClose * 0.02).toFixed(2)),
    nextEarningsDate: '2026-12-26',
  });
  const rowImminent = makeScreenerRow({
    symbol: 'SOONCO',
    closePrice: lastClose,
    ema21: Number((lastClose * 0.985).toFixed(2)),
    ema44: Number((lastClose * 0.95).toFixed(2)),
    atr14: Number((lastClose * 0.02).toFixed(2)),
    nextEarningsDate: '2026-12-07',
  });
  const fundMap = new Map<string, FundamentalProfile>([
    ['READYCO', makeFundamentals(ACCELERATING_8Q, { symbol: 'READYCO', nextEarningsDate: '2026-12-26', resultDateStatus: 'OFFICIAL', isEarningsDateEstimate: false })],
    ['SOONCO', makeFundamentals(ACCELERATING_8Q, { symbol: 'SOONCO', nextEarningsDate: '2026-12-07', resultDateStatus: 'ESTIMATED', isEarningsDateEstimate: true, resultDateSource: 'Yahoo Finance Calendar' })],
  ]);

  const obsAll = getUpcomingResultObservationList({
    rows: [rowReady, rowImminent],
    fundamentalsBySymbol: fundMap,
    getHistory: () => hist,
    refIso: '2026-12-04',
  });
  assert.equal(obsAll.totalUpcoming, 2);
  assert.ok(obsAll.counts.officialDateCount !== undefined && obsAll.counts.officialDateCount >= 1);

  const obsAvoidOnly = getUpcomingResultObservationList({
    rows: [rowReady, rowImminent],
    fundamentalsBySymbol: fundMap,
    getHistory: () => hist,
    refIso: '2026-12-04',
    bucket: 'RESULT_RISK_AVOID',
  });
  assert.ok(obsAvoidOnly.items.some((i) => i.symbol === 'SOONCO'));

  const screenerOfficial = buildCatalystScreener({
    rows: [rowReady, rowImminent],
    fundamentalsBySymbol: fundMap,
    getHistory: () => hist,
    refIso: '2026-12-04',
    priority: 'UPCOMING_3M',
    dateStatus: 'OFFICIAL',
  });
  assert.ok(screenerOfficial.rows.every((r) => r.resultDateStatus === 'OFFICIAL'));

  const tiedRows = [{ ...rowReady, symbol: 'ZZZ' }, { ...rowReady, symbol: 'AAA' }];
  const tiedFundamentals = new Map<string, FundamentalProfile>([
    ['AAA', makeFundamentals(ACCELERATING_8Q, { symbol: 'AAA', nextEarningsDate: '2026-12-26', resultDateStatus: 'OFFICIAL' })],
    ['ZZZ', makeFundamentals(ACCELERATING_8Q, { symbol: 'ZZZ', nextEarningsDate: '2026-12-26', resultDateStatus: 'OFFICIAL' })],
  ]);
  for (const sortBy of ['OPPORTUNITY_SCORE', 'DAYS_TO_RESULT', 'RVOL', 'RR_RATIO']) {
    const firstPage = buildCatalystScreener({
      rows: tiedRows, fundamentalsBySymbol: tiedFundamentals, getHistory: () => hist,
      refIso: '2026-12-04', priority: 'UPCOMING_3M', sortBy, limit: 1, offset: 0,
    });
    const secondPage = buildCatalystScreener({
      rows: tiedRows, fundamentalsBySymbol: tiedFundamentals, getHistory: () => hist,
      refIso: '2026-12-04', priority: 'UPCOMING_3M', sortBy, limit: 1, offset: 1,
    });
    assert.deepEqual(firstPage.rows.map((row) => row.symbol), ['AAA'], `${sortBy} stable symbol tie-break`);
    assert.deepEqual(secondPage.rows.map((row) => row.symbol), ['ZZZ']);
    assert.equal(firstPage.total, secondPage.total);
  }
});

test('getUpcomingResultObservationList strictly excludes quarantined symbols and unadjusted price discontinuity', () => {
  const histNormal = makeHistory({ symbol: 'CLEANCO', sessions: 60 });
  const rowClean = makeScreenerRow({
    symbol: 'CLEANCO',
    nextEarningsDate: '2026-12-25',
  });

  // Explicit quarantined row
  const rowQuarantined = makeScreenerRow({
    symbol: 'SPAL',
    nextEarningsDate: '2026-12-25',
    quarantine: {
      quarantined: true,
      reason: 'UNADJUSTED_PRICE_DISCONTINUITY',
      discontinuityDate: '2026-11-20',
      prevDate: '2026-11-19',
      prevClose: 100,
      close: 50,
      pctDrop: -50,
      volume: 100000,
      adjusted: false,
      note: 'Quarantined discontinuity',
    },
  });

  // Stock with unadjusted single-session discontinuity >= 45% in history
  const histDiscontinuous: DailyBhavRow[] = makeHistory({ symbol: 'GAPCO', sessions: 60 });
  histDiscontinuous[30] = {
    ...histDiscontinuous[30],
    prevClose: 500,
    open: 240,
    high: 245,
    low: 235,
    close: 240, // 52% drop
  };
  const rowDiscontinuous = makeScreenerRow({
    symbol: 'GAPCO',
    nextEarningsDate: '2026-12-25',
  });

  const fundMap = new Map<string, FundamentalProfile>([
    ['CLEANCO', makeFundamentals(ACCELERATING_8Q, { symbol: 'CLEANCO', nextEarningsDate: '2026-12-25', resultDateStatus: 'OFFICIAL' })],
    ['SPAL', makeFundamentals(ACCELERATING_8Q, { symbol: 'SPAL', nextEarningsDate: '2026-12-25', resultDateStatus: 'OFFICIAL' })],
    ['GAPCO', makeFundamentals(ACCELERATING_8Q, { symbol: 'GAPCO', nextEarningsDate: '2026-12-25', resultDateStatus: 'OFFICIAL' })],
  ]);

  const historyMap: Record<string, DailyBhavRow[]> = {
    CLEANCO: histNormal,
    SPAL: histNormal,
    GAPCO: histDiscontinuous,
  };

  const obs = getUpcomingResultObservationList({
    rows: [rowClean, rowQuarantined, rowDiscontinuous],
    fundamentalsBySymbol: fundMap,
    getHistory: (sym) => historyMap[sym] || histNormal,
    refIso: '2026-12-04',
  });

  // Only CLEANCO must survive; SPAL (quarantine metadata) and GAPCO (>=45% discontinuity) must be strictly excluded
  assert.equal(obs.items.length, 1);
  assert.equal(obs.items[0].symbol, 'CLEANCO');
  assert.equal(obs.items.some((i) => i.symbol === 'SPAL'), false);
  assert.equal(obs.items.some((i) => i.symbol === 'GAPCO'), false);
});

test('getUpcomingResultObservationList preserves null on missing dates without zero coercion', () => {
  const hist = makeHistory({ symbol: 'NODATECO', sessions: 60 });
  const rowNoDate = makeScreenerRow({
    symbol: 'NODATECO',
    nextEarningsDate: '',
  });

  const fundMap = new Map<string, FundamentalProfile>([
    ['NODATECO', makeFundamentals(ACCELERATING_8Q, { symbol: 'NODATECO', nextEarningsDate: undefined, resultDateStatus: 'UNAVAILABLE' })],
  ]);

  // Default: missing dates excluded
  const obsDefault = getUpcomingResultObservationList({
    rows: [rowNoDate],
    fundamentalsBySymbol: fundMap,
    getHistory: () => hist,
    refIso: '2026-12-04',
    includeUnavailable: false,
  });
  assert.equal(obsDefault.items.length, 0);

  // When includeUnavailable is true, daysToResult must remain strictly null (NEVER coerced to 0)
  const obsWithUnavailable = getUpcomingResultObservationList({
    rows: [rowNoDate],
    fundamentalsBySymbol: fundMap,
    getHistory: () => hist,
    refIso: '2026-12-04',
    includeUnavailable: true,
  });
  assert.equal(obsWithUnavailable.items.length, 1);
  const item = obsWithUnavailable.items[0];
  assert.equal(item.nextResultDate, '');
  assert.strictEqual(item.daysToResult, null);
  assert.equal(item.resultDateStatus, 'UNAVAILABLE');
  assert.equal(item.resultPriority, 'UNSCHEDULED');
});

test('getUpcomingResultObservationList populates catalystStatus, avwapProxyState, and activeCapTier', () => {
  const hist = makeHistory({ symbol: 'FEATCO', sessions: 60 });
  const rowOfficial = makeScreenerRow({
    symbol: 'FEATCO',
    nextEarningsDate: '2026-12-25',
    rvol: 2.5,
  });

  const fundMap = new Map<string, FundamentalProfile>([
    ['FEATCO', makeFundamentals(ACCELERATING_8Q, { symbol: 'FEATCO', nextEarningsDate: '2026-12-25', resultDateStatus: 'OFFICIAL' })],
  ]);

  const obs = getUpcomingResultObservationList({
    rows: [rowOfficial],
    fundamentalsBySymbol: fundMap,
    getHistory: () => hist,
    refIso: '2026-12-04',
  });

  assert.equal(obs.items.length, 1);
  const item = obs.items[0];
  assert.equal(item.catalystStatus, 'FILING_BACKED');
  assert.ok(item.avwapProxyState !== undefined);
  assert.ok(item.activeCapTier !== undefined);
});
