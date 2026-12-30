import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildSwingRadarTradePlan,
  computeSwingRadarSummary,
  radarVolumeBaseline,
  computeWeeklyAlignment,
  evaluateGeopoliticalSectorImpact,
  extractCatalystsAndAnnouncements,
  type ShareholdingTrendEntry,
} from './swingRadarEngine.ts';
import type { NiftyBenchmarkBar } from './niftyRelativeStrength.ts';
import type {
  DailyBhavRow,
  FundamentalMetricCheck,
  FundamentalProfile,
  MacroNewsDashboardResponse,
  MarketRegimeSnapshot,
  ScreenerRow,
} from '../src/types/trading.ts';
import type { HistoricalCatalystEvent } from '../src/utils/noChaseWaveRadar.ts';

function makeMockMacroDashboard(overrides?: Partial<MarketRegimeSnapshot>): MacroNewsDashboardResponse {
  const regime: MarketRegimeSnapshot = {
    fetchedAtUtc: '2026-04-02T10:00:00Z',
    regimeVerdict: overrides?.regimeVerdict ?? 'PROCEED',
    positionSizeMultiplier: overrides?.positionSizeMultiplier ?? 1.0,
    regimeReasons: overrides?.regimeReasons ?? ['Normal market conditions'],
    indiaVix: {
      available: true,
      value: overrides?.indiaVix?.value ?? 14.5,
      changePct: -1.2,
      statusLabel: overrides?.indiaVix?.statusLabel ?? 'SAFE',
      detail: 'VIX 14.5 <= 17',
      source: 'Yahoo Finance (^INDIAVIX)',
      asOfDate: '2026-04-02',
    },
    brentCrude: {
      available: true,
      value: overrides?.brentCrude?.value ?? 82.0,
      bias: overrides?.brentCrude?.bias ?? 'PROCEED',
      change1mPct: -0.5,
      statusLabel: 'PROCEED',
      detail: 'Brent $82 < $95',
      source: 'Yahoo Finance (BZ=F)',
      asOfDate: '2026-04-02',
    },
    dxy: {
      available: true,
      value: overrides?.dxy?.value ?? 101.5,
      bias: overrides?.dxy?.bias ?? 'NEUTRAL',
      change1mPct: -0.2,
      statusLabel: 'NEUTRAL',
      detail: 'DXY 101.5',
      source: 'Yahoo Finance (DX-Y.NYB)',
      asOfDate: '2026-04-02',
    },
    usdInr: {
      available: true,
      value: 86.2,
      change1mPct: 0.05,
      statusLabel: 'STABLE',
      detail: 'USD/INR 86.2',
      source: 'Yahoo Finance (INR=X)',
      asOfDate: '2026-04-02',
    },
    nifty50: {
      available: true,
      value: 22800,
      return1mPct: 2.4,
      return1wPct: 0.8,
      aboveEma20: true,
      statusLabel: 'BULLISH',
      detail: 'Nifty > EMA20',
      source: 'NSE India',
      asOfDate: '2026-04-02',
    },
    breadth200Dma: {
      available: true,
      value: 68.5,
      ema21BreadthPct: 65.0,
      statusLabel: 'PROCEED',
      detail: '68% > 200-DMA',
      source: 'NSE Bhavcopy',
      asOfDate: '2026-04-02',
    },
    mmiProxy: {
      available: true,
      value: 55,
      zone: 'Greed',
      isProxy: true,
      statusLabel: 'NEUTRAL_GREED',
      detail: 'MMI 55',
      source: 'NSE',
      asOfDate: '2026-04-02',
    },
    fiiDiiDaily: {
      available: true,
      status: 'OK',
      fiiNetCr: 450,
      diiNetCr: 800,
      note: 'DII Net Inflows',
      source: 'NSE',
    },
    fiiLongShortRatio: {
      available: true,
      value: 0.65,
      status: 'OK',
      note: 'Long/Short 0.65',
      source: 'NSE',
    },
  };

  return {
    regime,
    feeds: [],
    geopoliticalAlerts: ['Middle East shipping route tensions active'],
    dxyAvoidSectors: [],
    dxyDefensiveSectors: [],
    newsItems: [],
    sectorImpacts: [
      {
        sector: 'Aviation',
        positiveHits: 0,
        negativeHits: 2,
        netScore: -2,
        bias: 'AVOID',
        reasons: ['Fuel cost inflation risk'],
      },
      {
        sector: 'Defence',
        positiveHits: 3,
        negativeHits: 0,
        netScore: 3,
        bias: 'BOOST',
        reasons: ['Indigenisation capex order wins'],
      },
    ],
  };
}

function makeScreenerRow(overrides: Partial<ScreenerRow> & { symbol: string }): ScreenerRow {
  const close = overrides.closePrice ?? 500;
  const base: ScreenerRow = {
    symbol: overrides.symbol,
    companyName: overrides.companyName ?? overrides.symbol,
    series: overrides.series ?? 'EQ',
    latestDate: '2026-04-02',
    closePrice: close,
    prevClose: overrides.prevClose ?? Math.round(close * 0.988),
    changePct: overrides.changePct ?? 1.2,
    volume: 500000,
    turnoverCr: overrides.avgTurnover20DCr ?? 25,
    avgTurnover20DCr: overrides.avgTurnover20DCr === undefined ? 25 : overrides.avgTurnover20DCr,
    delivQty: 290000,
    delivPer: overrides.delivPer ?? 58,
    avgDeliv5D: 55,
    delivQtyRatio: overrides.delivQtyRatio ?? 1.4,
    delivValueCr: 14.5,
    deliveryCategory: overrides.deliveryCategory ?? 'A_AND_B',
    deliveryStatus: 'A+B',
    rolling5dGt60Count: 1,
    maxConsecutiveRolling5dGt60: 1,
    dailyGt60Count: 4,
    valid30dSessions: 30,
    consecutiveStreak: 2,
    totalQualifyingSessions: 5,
    firstStreakDate: '2026-03-25',
    rvol: overrides.rvol ?? 1.3,
    rvolBand: 'HIGH',
    liquidityTier: 'STRONG',
    liquidityPass: true,
    fundamentalCoverage: 'COMPLETE',
    fundamentalPassCount: 7,
    fundamentalFailCount: 0,
    fundamentalFreshness: 'LATEST',
    fundamentalAgeDays: 5,
    fundamentalRemark: 'Verified',
    fundamentalSources: ['Screener.in (Secondary)'],
    latestFilingDate: '2026-03-31',
    lastUpdatedUtc: '2026-04-02T10:00:00Z',
    providerSector: overrides.providerSector ?? 'Industrials',
    isIpo: false,
    listingDate: '2018-01-01',
    nextEarningsDate: overrides.nextEarningsDate ?? '',
    sessionsCount: 250,
    sma20: overrides.sma20 ?? Math.round(close * 0.98),
    ema21: overrides.ema21 === undefined ? Math.round(close * 0.99) : overrides.ema21,
    ema44: overrides.ema44 === undefined ? Math.round(close * 0.96) : overrides.ema44,
    ema200: Math.round(close * 0.88),
    aboveSma20: true,
    aboveEma21: true,
    aboveEma44: true,
    aboveEma200: true,
    ema21AboveEma44: true,
    ema21Cross44Bullish: false,
    ema21Cross44DaysAgo: null,
    marketCapCr: overrides.marketCapCr ?? 25000,
    marketCapInr: (overrides.marketCapCr ?? 25000) * 1e7,
    marketCapCategory: overrides.marketCapCategory ?? 'LARGE_CAP',
    rsi14: overrides.rsi14 ?? 58,
    atr14: overrides.atr14 === undefined ? 12 : overrides.atr14,
    atrPct: 2.4,
    suggestedStopLoss: 470,
    suggestedStopPct: 6.0,
    distFrom35dHighPct: overrides.distFrom35dHighPct === undefined ? -1.5 : overrides.distFrom35dHighPct,
    upDownVolRatio10d: 1.5,
    swingTier: overrides.swingTier ?? 'TIER_1_READY',
    clv: overrides.clv === undefined ? 0.75 : overrides.clv,
    xbrlFilingCount: 0,
    latestSignalSetup: null,
    latestV8Score: null,
    uTurnPeakPrice: null,
    uTurnTarget: overrides.uTurnTarget ?? null,
    uTurnDistPct: null,
    uTurnStatus: overrides.uTurnStatus ?? null,
    uTurnSubsequentCount: 0,
    uTurnBasis: null,
    topTurnTarget: null,
    topTurnDistPct: null,
    topTurnStatus: null,
    isT2tSeries: overrides.isT2tSeries ?? false,
  };
  return { ...base, ...overrides };
}

function makeStrongProfile(symbol: string, overrides?: Partial<FundamentalProfile>): FundamentalProfile {
  return {
    symbol,
    asOfDate: '2026-04-02',
    source: 'Screener.in (Secondary)',
    sourceUrl: `https://www.screener.in/company/${symbol}/`,
    reportingBasis: 'CONSOLIDATED',
    financialPeriodEnd: '2026-03-31',
    publicationDate: '',
    publicationDateStatus: 'UNVERIFIED',
    officialFilingUrl: '',
    officialFilingSource: '',
    bseFilingVerified: false,
    bseQuoteMapped: false,
    periodAlignmentStatus: 'VERIFIED',
    providerSector: 'Industrials',
    revenueGrowthPct: 15.2,
    profitGrowthPct: 18.5,
    roePct: 22.4,
    rocePct: 26.1,
    debtToEquity: 0.15,
    interestCoverage: 14.5,
    operatingCashFlowInr: 2500 * 1e7,
    freeCashFlowInr: 2100 * 1e7,
    earningsQualityStatus: 'GOOD',
    valuationStatus: 'FAIR',
    trailingPE: 24,
    priceToBook: 4.5,
    marketCapInr: 35000 * 1e7,
    enterpriseValueInr: null,
    dividendYieldPct: 1.2,
    promoterHoldingPct: 65,
    fiiHoldingPct: 15,
    diiHoldingPct: 12,
    mfHoldingPct: 7.5,
    promoterPledgePct: 0,
    publicHoldingPct: 8,
    epsPrev: 18,
    epsCurr: 22,
    epsPrevPeriod: '',
    epsCurrPeriod: '',
    epsTtmPrev: null,
    epsTtmCurr: null,
    coverage: 'COMPLETE',
    availabilityStatus: 'COMPLETE',
    financialAuditStatus: 'PASS',
    fundamentalFreshness: 'LATEST',
    fundamentalAgeDays: 5,
    fundamentalRemark: 'Verified',
    fundamentalSources: ['Screener.in (Secondary)'],
    latestFilingDate: '2026-03-31',
    lastUpdatedUtc: '2026-04-02T10:00:00Z',
    quarterlyHistory: [
      { period: '2025-06-30', label: 'Jun 2025', salesCr: 1200, operatingProfitCr: 300, opmPct: 25, netProfitCr: 210, eps: 5, source: 'Screener.in', basis: 'CONSOLIDATED' },
      { period: '2025-09-30', label: 'Sep 2025', salesCr: 1300, operatingProfitCr: 330, opmPct: 25, netProfitCr: 230, eps: 5.5, source: 'Screener.in', basis: 'CONSOLIDATED' },
      { period: '2025-12-31', label: 'Dec 2025', salesCr: 1400, operatingProfitCr: 360, opmPct: 25, netProfitCr: 255, eps: 6, source: 'Screener.in', basis: 'CONSOLIDATED' },
      { period: '2026-03-31', label: 'Mar 2026', salesCr: 1520, operatingProfitCr: 395, opmPct: 26, netProfitCr: 280, eps: 6.8, source: 'Screener.in', basis: 'CONSOLIDATED' },
    ],
    checks: [],
    passCount: 7,
    failCount: 0,
    missingCount: 0,
    blockedCount: 0,
    ...overrides,
  };
}

describe('Phase 3: Unified Swing Radar Engine & Trade Plans', () => {
  it('evaluates Macro Regime Verdicts and Geopolitical Sector Matrix accurately', () => {
    const deployMacro = makeMockMacroDashboard({ regimeVerdict: 'PROCEED' });
    const cautionMacro = makeMockMacroDashboard({
      regimeVerdict: 'CAUTION_50_PCT',
      indiaVix: { available: true, value: 18.5, changePct: 2.1, statusLabel: 'CAUTION', detail: 'VIX 18.5', source: '', asOfDate: '' },
    });
    const hardStopMacro = makeMockMacroDashboard({
      regimeVerdict: 'HARD_STOP',
      brentCrude: { available: true, value: 108.0, bias: 'SEVERE_RISK', change1mPct: 8.5, statusLabel: 'SEVERE_RISK', detail: 'Crude > 105', source: '', asOfDate: '' },
    });

    const deploySummary = computeSwingRadarSummary({
      screenerRows: [],
      fundamentalsBySymbol: new Map(),
      refDateIso: '2026-04-02',
      macroDashboard: deployMacro,
    });
    assert.equal(deploySummary.regimeVerdict, 'DEPLOY');
    assert.ok(deploySummary.regimeBadgeText.includes('DEPLOY'));

    const cautionSummary = computeSwingRadarSummary({
      screenerRows: [],
      fundamentalsBySymbol: new Map(),
      refDateIso: '2026-04-02',
      macroDashboard: cautionMacro,
    });
    assert.equal(cautionSummary.regimeVerdict, 'CAUTION_50_PCT');
    assert.ok(cautionSummary.regimeBadgeText.includes('CAUTION'));

    const hardStopSummary = computeSwingRadarSummary({
      screenerRows: [],
      fundamentalsBySymbol: new Map(),
      refDateIso: '2026-04-02',
      macroDashboard: hardStopMacro,
    });
    assert.equal(hardStopSummary.regimeVerdict, 'HARD_STOP');
    assert.ok(hardStopSummary.regimeBadgeText.includes('HARD STOP'));

    // Geopolitical Impact checks
    const aviationImpact = evaluateGeopoliticalSectorImpact('Aviation / Airlines', deployMacro);
    assert.equal(aviationImpact.bias, 'AVOID');

    const defenceImpact = evaluateGeopoliticalSectorImpact('Aerospace & Defence', deployMacro);
    assert.equal(defenceImpact.bias, 'BOOST');

    const fmcgImpact = evaluateGeopoliticalSectorImpact('Consumer Food Products', deployMacro);
    assert.equal(fmcgImpact.bias, 'NEUTRAL');
  });

  it('filters weak/unverified fundamentals out and detects Pullback in Uptrend setup with trade plan', () => {
    const rows = [
      // Pullback in Uptrend candidate: Close=500, EMA21=495 (+1.0%), EMA44=470, Deliv=62%, DelivQtyRatio=1.4x
      makeScreenerRow({
        symbol: 'TITAN',
        closePrice: 500,
        ema21: 495,
        ema44: 470,
        delivPer: 62,
        delivQtyRatio: 1.4,
        deliveryCategory: 'A_AND_B',
        distFrom35dHighPct: -2.0,
        atr14: 12,
      }),
      // Weak stock that passes technicals but MUST be blocked by Strong Fundamental Gate
      makeScreenerRow({
        symbol: 'LOSERCO',
        closePrice: 150,
        ema21: 148,
        ema44: 140,
        delivPer: 65,
        delivQtyRatio: 1.5,
        deliveryCategory: 'A_AND_B',
      }),
    ];

    const funds = new Map<string, FundamentalProfile>([
      ['TITAN', makeStrongProfile('TITAN', { roePct: 28, rocePct: 32, debtToEquity: 0.2 })],
      [
        'LOSERCO',
        makeStrongProfile('LOSERCO', {
          source: 'Yahoo Finance', // Unverified Yahoo only -> UNVERIFIED_BLOCKED!
          fundamentalSources: ['Yahoo Finance'],
          roePct: -5,
          rocePct: -2,
          debtToEquity: 2.8,
        }),
      ],
    ]);

    const summary = computeSwingRadarSummary({
      screenerRows: rows,
      fundamentalsBySymbol: funds,
      refDateIso: '2026-04-02',
      macroDashboard: makeMockMacroDashboard(),
    });

    assert.equal(summary.items.length, 1);
    const item = summary.items[0];
    assert.equal(item.symbol, 'TITAN');
    assert.equal(item.setupType, 'PULLBACK_IN_UPTREND');
    assert.equal(item.actionStance, 'BUY_IN_ZONE');
    assert.ok(item.tradePlan);
    assert.equal(item.tradePlan.riskRewardRatio, 2.0);
    assert.ok(item.tradePlan.stopLoss < item.tradePlan.idealEntry);
    assert.ok(item.tradePlan.target1 > item.tradePlan.idealEntry);
    assert.ok(item.tradePlan.suggestedQuantity > 0);
  });

  it('detects U-Turn Bottom Support Reversal and Tight Base Breakout setups', () => {
    const rows = [
      // U-Turn Bottom candidate
      makeScreenerRow({
        symbol: 'HDFCBANK',
        closePrice: 1650,
        prevClose: 1630,
        distFrom35dHighPct: -14.5,
        delivPer: 68,
        rvol: 1.5,
        uTurnStatus: 'ACTIVE_TRIGGER',
        clv: 0.85,
        uTurnTarget: 1850,
        atr14: 30,
      }),
      // Tight Base Breakout candidate: Near resistance (dist=-1.0%), RVOL=1.8x, Deliv=58%, CLV=0.8
      makeScreenerRow({
        symbol: 'BEL',
        closePrice: 320,
        prevClose: 312,
        distFrom35dHighPct: -0.8,
        rvol: 1.8,
        delivPer: 58,
        clv: 0.82,
        atr14: 8,
      }),
    ];

    const funds = new Map<string, FundamentalProfile>([
      [
        'HDFCBANK',
        makeStrongProfile('HDFCBANK', {
          isFinancingFormat: true,
          providerSector: 'Banking',
          roePct: 17,
          rocePct: 8, // Bank exempt
          debtToEquity: 6.5, // Bank exempt
        }),
      ],
      [
        'BEL',
        makeStrongProfile('BEL', {
          providerSector: 'Aerospace & Defence',
          roePct: 24,
          rocePct: 31,
          debtToEquity: 0.02,
        }),
      ],
    ]);

    const summary = computeSwingRadarSummary({
      screenerRows: rows,
      fundamentalsBySymbol: funds,
      refDateIso: '2026-04-02',
      macroDashboard: makeMockMacroDashboard(),
    });

    const hdfc = summary.items.find((i) => i.symbol === 'HDFCBANK');
    assert.ok(hdfc);
    assert.equal(hdfc?.setupType, 'U_TURN_BOTTOM');
    assert.equal(hdfc?.actionStance, 'BUY_IN_ZONE');

    const bel = summary.items.find((i) => i.symbol === 'BEL');
    assert.ok(bel);
    assert.equal(bel?.setupType, 'TIGHT_BASE_BREAKOUT');
    assert.equal(bel?.actionStance, 'BUY_IN_ZONE');
  });

  it('enforces Upcoming Result trap guardrail (1-5d) and Red-Flag warning blocks', () => {
    const rows = [
      // Imminent earnings date in 3 days: 2026-04-05 vs 2026-04-02
      makeScreenerRow({
        symbol: 'EARNINGSCO',
        closePrice: 600,
        ema21: 595,
        ema44: 570,
        delivPer: 60,
        delivQtyRatio: 1.3,
        nextEarningsDate: '2026-04-05',
      }),
      // Red-flag company with severe SEBI notice in announcements
      makeScreenerRow({
        symbol: 'NOTICEDCO',
        closePrice: 400,
        ema21: 395,
        ema44: 370,
        delivPer: 62,
        delivQtyRatio: 1.4,
      }),
      // Past expired earnings date (e.g. 2025-08-08 vs refDate 2026-04-02)
      makeScreenerRow({
        symbol: 'PASTDATECO',
        closePrice: 300,
        ema21: 295,
        ema44: 280,
        delivPer: 61,
        delivQtyRatio: 1.2,
        nextEarningsDate: '2025-08-08',
      }),
    ];

    const funds = new Map<string, FundamentalProfile>([
      ['EARNINGSCO', makeStrongProfile('EARNINGSCO', { nextEarningsDate: '2026-04-05', resultDateStatus: 'OFFICIAL' })],
      ['NOTICEDCO', makeStrongProfile('NOTICEDCO')],
      ['PASTDATECO', makeStrongProfile('PASTDATECO', { nextEarningsDate: '2025-08-08', resultDateStatus: 'ESTIMATED' })],
    ]);

    const catalystMap = new Map<string, HistoricalCatalystEvent[]>([
      [
        'NOTICEDCO',
        [
          {
            dateIso: '2026-04-01',
            kind: 'ANNOUNCEMENT',
            title: 'SEBI Notice received regarding disclosure irregularities',
            source: 'BSE Announcements',
          },
        ],
      ],
      [
        'EARNINGSCO',
        [
          {
            dateIso: '2026-03-28',
            kind: 'ANNOUNCEMENT',
            title: 'Company bagged ₹250 Cr export order',
            source: 'BSE Announcements',
          },
        ],
      ],
    ]);

    const summary = computeSwingRadarSummary({
      screenerRows: rows,
      fundamentalsBySymbol: funds,
      refDateIso: '2026-04-02',
      macroDashboard: makeMockMacroDashboard(),
      options: { catalystEventsMap: catalystMap, nifty500Only: false, excludeEventRisk: false },
    });

    const earningsItem = summary.items.find((i) => i.symbol === 'EARNINGSCO');
    assert.ok(earningsItem);
    assert.equal(earningsItem?.actionStance, 'AVOID_RESULT_RISK');
    assert.equal(earningsItem?.upcomingResult?.isImminentRisk, true);

    const pastItem = summary.items.find((i) => i.symbol === 'PASTDATECO');
    assert.ok(pastItem);
    assert.equal(pastItem?.upcomingResult, undefined);

    const noticeItem = summary.items.find((i) => i.symbol === 'NOTICEDCO');
    assert.ok(noticeItem);
    assert.equal(noticeItem?.actionStance, 'RED_FLAG_BLOCKED');
    assert.equal(noticeItem?.catalystsAndAnnouncements.hasRedFlagRisk, true);
  });

  it('builds honest 1% risk trade plan parameters correctly', () => {
    const plan = buildSwingRadarTradePlan({
      closePrice: 1000,
      setupType: 'PULLBACK_IN_UPTREND',
      ema21: 990,
      ema44: 950,
      atr14: 25,
      portfolioCapitalInr: 100_000,
    });

    assert.ok(plan);
    assert.equal(plan.idealEntry, 1000);
    assert.ok(plan.stopLoss >= 920 && plan.stopLoss <= 975);
    assert.equal(plan.riskRewardRatio, 2.0);
    assert.equal(plan.target1, Number((1000 + 2 * (1000 - plan.stopLoss)).toFixed(2)));
    assert.equal(plan.target2, Number((1000 + 3 * (1000 - plan.stopLoss)).toFixed(2)));
    // Risk qty = 1000 INR / riskPerShare
    assert.equal(plan.suggestedQuantity, Math.floor(1000 / plan.riskPerShare));
    assert.equal(plan.holdingWindow, '2–6 Weeks (Calm Swing)');
  });

  it('fails closed when validated ATR or required pullback EMAs are unavailable', () => {
    assert.equal(
      buildSwingRadarTradePlan({
        closePrice: 1000,
        setupType: 'TIGHT_BASE_BREAKOUT',
        ema21: null,
        ema44: null,
        atr14: null,
      }),
      null
    );
    assert.equal(
      buildSwingRadarTradePlan({
        closePrice: 1000,
        setupType: 'PULLBACK_IN_UPTREND',
        ema21: null,
        ema44: 950,
        atr14: 25,
      }),
      null
    );
  });

  it('never forces a one-share quantity beyond risk/capital caps and scales fractional regime quantities down', () => {
    const capitalCapPlan = buildSwingRadarTradePlan({
      closePrice: 30_000,
      setupType: 'TIGHT_BASE_BREAKOUT',
      ema21: null,
      ema44: null,
      atr14: 300,
      portfolioCapitalInr: 100_000,
    });
    assert.ok(capitalCapPlan);
    assert.equal(capitalCapPlan.baseSuggestedQuantity, 0);
    assert.equal(capitalCapPlan.suggestedQuantity, 0);
    assert.equal(capitalCapPlan.capitalRequired, 0);
    assert.equal(capitalCapPlan.maxRiskInr, 0);

    const riskCapPlan = buildSwingRadarTradePlan({
      closePrice: 20_000,
      setupType: 'TIGHT_BASE_BREAKOUT',
      ema21: null,
      ema44: null,
      atr14: 1000,
      portfolioCapitalInr: 100_000,
    });
    assert.ok(riskCapPlan);
    assert.equal(riskCapPlan.baseSuggestedQuantity, 0);
    assert.equal(riskCapPlan.suggestedQuantity, 0);

    const halfSizePlan = buildSwingRadarTradePlan({
      closePrice: 20_000,
      setupType: 'TIGHT_BASE_BREAKOUT',
      ema21: null,
      ema44: null,
      atr14: 300,
      portfolioCapitalInr: 100_000,
      positionSizeMultiplier: 0.5,
    });
    assert.ok(halfSizePlan);
    assert.equal(halfSizePlan.baseSuggestedQuantity, 1);
    assert.equal(halfSizePlan.suggestedQuantity, 0);
  });

  it('reports the actual reward/risk when a U-Turn target replaces the standard 3R target', () => {
    const plan = buildSwingRadarTradePlan({
      closePrice: 1650,
      setupType: 'U_TURN_BOTTOM',
      ema21: null,
      ema44: null,
      atr14: 30,
      uTurnTarget: 1850,
    });
    assert.ok(plan);
    assert.equal(plan.target2, 1850);
    assert.equal(plan.target2RewardRisk, Number(((1850 - 1650) / plan.riskPerShare).toFixed(2)));
    assert.equal(plan.exitPlaybook?.[1].rewardLabel, `+${plan.target2RewardRisk}R (1:${plan.target2RewardRisk})`);
  });

  it('computes live Swing Radar via NsePipelineEngine on cached Bhavcopy archive', async () => {
    const { getCachedBhavcopyDates } = await import('./liveFetcher.ts');
    const { NsePipelineEngine } = await import('./nsePipeline.ts');
    const cachedDates = getCachedBhavcopyDates();
    const latestIso = cachedDates[cachedDates.length - 1];
    const engine = new NsePipelineEngine({ referenceIsoDate: latestIso, asOfEodClosed: true });

    const summary = await engine.getSwingRadarSummary({
      maxItems: 15,
      macroDashboard: makeMockMacroDashboard(),
    });
    assert.ok(summary);
    assert.ok(['DEPLOY', 'CAUTION_50_PCT', 'HARD_STOP'].includes(summary.regimeVerdict));
    assert.ok(summary.counts.totalLiquidUniverse >= 100);
    assert.ok(summary.counts.strongFundamentalPass > 0);
    assert.ok(summary.items.length <= 15);

    for (const item of summary.items) {
      assert.ok(['U_TURN_BOTTOM', 'PULLBACK_IN_UPTREND', 'TIGHT_BASE_BREAKOUT'].includes(item.setupType));
      if (!item.tradePlan) continue;
      assert.ok(item.tradePlan.idealEntry > 0);
      assert.ok(item.tradePlan.stopLoss < item.tradePlan.idealEntry);
      assert.ok(item.tradePlan.target1 > item.tradePlan.idealEntry);
    }
  });

  it('uses real 1M Nifty RS, scales quantity on CAUTION_50_PCT, and rejects WATCH_PARTIAL from STRONG_PASS', () => {
    const titanRow = makeScreenerRow({
      symbol: 'TITAN',
      closePrice: 500,
      changePct: 0.5, // small 1D gain, while 1M vs Nifty is strongly outperforming!
      ema21: 495,
      ema44: 470,
      delivPer: 64,
      delivQtyRatio: 1.5,
      deliveryCategory: 'A_AND_B',
      distFrom35dHighPct: -1.5,
      atr14: 12,
      relativeStrengthNifty: 8.4,
    });

    // Partial fundamental stock (1 failed rule -> WATCH_PARTIAL) should NOT increment strongFundamentalPass or appear
    const partialRow = makeScreenerRow({
      symbol: 'PARTIALCO',
      closePrice: 400,
      ema21: 396,
      ema44: 375,
      delivPer: 62,
      delivQtyRatio: 1.4,
      deliveryCategory: 'A_AND_B',
    });

    const funds = new Map<string, FundamentalProfile>([
      ['TITAN', makeStrongProfile('TITAN', { roePct: 28, rocePct: 32, debtToEquity: 0.1 })],
      [
        'PARTIALCO',
        makeStrongProfile('PARTIALCO', {
          roePct: 9.0, // Fails >=12% check -> WATCH_PARTIAL
          rocePct: 22,
          debtToEquity: 0.2,
          profitGrowthPct: 12,
          revenueGrowthPct: 10,
        }),
      ],
    ]);

    const deploySummary = computeSwingRadarSummary({
      screenerRows: [titanRow, partialRow],
      fundamentalsBySymbol: funds,
      refDateIso: '2026-04-02',
      macroDashboard: makeMockMacroDashboard({ regimeVerdict: 'PROCEED', positionSizeMultiplier: 1.0 }),
    });

    assert.equal(deploySummary.counts.strongFundamentalPass, 1);
    assert.equal(deploySummary.items.length, 1);
    assert.equal(deploySummary.items[0].symbol, 'TITAN');
    // Uses real 1M RS (+8.4), NOT (0.5 - 2.4 = -1.9)
    assert.equal(deploySummary.items[0].relativeStrengthScore, 8.4);

    const deployPlan = deploySummary.items[0].tradePlan;
    assert.ok(deployPlan);
    const deployQty = deployPlan.suggestedQuantity;
    assert.ok(deployQty > 1);

    const cautionSummary = computeSwingRadarSummary({
      screenerRows: [titanRow, partialRow],
      fundamentalsBySymbol: funds,
      refDateIso: '2026-04-02',
      macroDashboard: makeMockMacroDashboard({ regimeVerdict: 'CAUTION_50_PCT', positionSizeMultiplier: 0.5 }),
    });
    const cautionPlan = cautionSummary.items[0].tradePlan;
    assert.ok(cautionPlan);
    assert.equal(cautionPlan.positionSizeMultiplier, 0.5);
    assert.equal(cautionPlan.baseSuggestedQuantity, deployQty);
    assert.equal(cautionPlan.suggestedQuantity, Math.floor(deployQty * 0.5));

    const hardStopSummary = computeSwingRadarSummary({
      screenerRows: [titanRow],
      fundamentalsBySymbol: funds,
      refDateIso: '2026-04-02',
      macroDashboard: makeMockMacroDashboard({ regimeVerdict: 'HARD_STOP', positionSizeMultiplier: 0 }),
    });
    assert.equal(hardStopSummary.counts.activeActionableSetups, 0);
    assert.ok(hardStopSummary.items[0].tradePlan);
    assert.equal(hardStopSummary.items[0].tradePlan.suggestedQuantity, 0);
  });

  it('computes custom riskPct, 3-stage exit playbook, weekly EMA20, 1M/3M RS, sector rank, VCP/dual setups, ownership deltas, clickable news & backtest', () => {
    // Custom 1.5% risk (maxCapQty at 200k = 50 shares, at 500k = 125 shares) & 3-stage exit playbook
    const customPlan = buildSwingRadarTradePlan({
      closePrice: 1000,
      setupType: 'PULLBACK_IN_UPTREND',
      ema21: 990,
      ema44: 950,
      atr14: 25,
      portfolioCapitalInr: 500_000,
      riskPct: 1.5,
    });
    assert.ok(customPlan);
    assert.equal(customPlan.riskPctUsed, 1.5);
    assert.equal(
      customPlan.suggestedQuantity,
      Math.min(Math.floor(7500 / customPlan.riskPerShare), Math.floor(125_000 / 1000))
    );
    assert.equal(customPlan.exitPlaybook?.length, 3);
    assert.equal(customPlan.exitPlaybook?.[0].stage, 1);
    assert.equal(customPlan.exitPlaybook?.[0].sellPct, 35);
    assert.equal(customPlan.exitPlaybook?.[2].stage, 3);
    assert.equal(customPlan.exitPlaybook?.[2].triggerPrice, customPlan.target3);

    // Generate 135 daily trading sessions (~27 ISO weeks) for uptrending stocks + Nifty bars
    const buildBars = (
      startClose: number,
      dailyGrowth: number,
      makePullbackVcpTail: boolean
    ): DailyBhavRow[] => {
      const bars: DailyBhavRow[] = [];
      let d = new Date('2025-09-25T00:00:00Z');
      let close = startClose;
      for (let i = 0; i < 135; i++) {
        while (d.getUTCDay() === 0 || d.getUTCDay() === 6) {
          d = new Date(d.getTime() + 86_400_000);
        }
        const dateIso = d.toISOString().slice(0, 10);
        // Create periodic pullbacks so historical setup backtester captures recurring Pullback samples
        const cycleMod = i % 18;
        if (cycleMod === 10 || cycleMod === 11) {
          close = Number((close * 0.988).toFixed(2));
        } else {
          close = Number((close * (1 + dailyGrowth)).toFixed(2));
        }
        let high = Number((close * 1.018).toFixed(2));
        let low = Number((close * 0.985).toFixed(2));
        let volume = 500_000;
        let delivPer = 60;
        if (makePullbackVcpTail && i >= 129) {
          // Compressed tight inside bars at the end with dry volume on bars 130..133 and tight breakout on bar 134
          high = Number((close * 1.005).toFixed(2));
          low = Number((close * 0.996).toFixed(2));
          volume = i === 134 ? 950_000 : 180_000;
          delivPer = 65;
        }
        bars.push({
          symbol: 'TEST',
          series: 'EQ',
          date: dateIso,
          open: Number((close * 0.996).toFixed(2)),
          high,
          low,
          close,
          avgPrice: close,
          prevClose: i > 0 ? bars[i - 1].close : close,
          volume,
          turnoverLacs: Number(((close * volume) / 100_000).toFixed(2)),
          trades: 5000,
          delivQty: Math.round((volume * delivPer) / 100),
          delivPer,
        });
        d = new Date(d.getTime() + 86_400_000);
      }
      return bars;
    };

    const leaderBars = buildBars(400, 0.0045, true);
    const laggardBars = buildBars(300, 0.001, false);
    const refDateIso = leaderBars[leaderBars.length - 1].date;

    const weekly = computeWeeklyAlignment(leaderBars);
    assert.ok(weekly.weeksEvaluated >= 20);
    assert.equal(weekly.weeklyTrend, 'UPTREND');
    assert.equal(weekly.aboveWeeklyEma20, true);

    const niftyBars: NiftyBenchmarkBar[] = leaderBars.map((b, idx) => ({
      date: b.date,
      close: Number((22000 * Math.pow(1.001, idx)).toFixed(2)),
    }));

    const leaderClose = leaderBars[leaderBars.length - 1].close as number;
    const leaderRow = makeScreenerRow({
      symbol: 'LEADCO',
      latestDate: refDateIso,
      providerSector: 'Capital Goods',
      closePrice: leaderClose,
      prevClose: leaderBars[leaderBars.length - 2].close as number,
      ema21: Number((leaderClose * 0.99).toFixed(2)),
      ema44: Number((leaderClose * 0.95).toFixed(2)),
      distFrom35dHighPct: -0.9,
      rvol: 1.8,
      clv: 0.82,
      delivPer: 64,
      delivQtyRatio: 1.5,
      deliveryCategory: 'A_AND_B',
    });

    const lagClose = laggardBars[laggardBars.length - 1].close as number;
    const lagRow = makeScreenerRow({
      symbol: 'LAGCO',
      latestDate: refDateIso,
      providerSector: 'Capital Goods',
      closePrice: lagClose,
      prevClose: laggardBars[laggardBars.length - 2].close as number,
      ema21: Number((lagClose * 0.992).toFixed(2)),
      ema44: Number((lagClose * 0.97).toFixed(2)),
      distFrom35dHighPct: -2.0,
      delivPer: 58,
      delivQtyRatio: 1.3,
      deliveryCategory: 'A_AND_B',
    });

    const funds = new Map<string, FundamentalProfile>([
      ['LEADCO', makeStrongProfile('LEADCO', { providerSector: 'Capital Goods', fiiHoldingPct: 16.5, diiHoldingPct: 12.2, mfHoldingPct: 8.1 })],
      ['LAGCO', makeStrongProfile('LAGCO', { providerSector: 'Capital Goods' })],
    ]);

    const shareholdingBySymbol = new Map<string, ShareholdingTrendEntry>([
      [
        'LEADCO',
        {
          latestPromoterPct: 65.2,
          latestFiiPct: 16.5,
          latestDiiPct: 12.2,
          latestMfPct: 8.1,
          quarters: [
            { period: 'Dec 2025', promoterPct: 65.0, fiiPct: 15.0, diiPct: 11.8, mfPct: 7.7 },
            { period: 'Mar 2026', promoterPct: 65.2, fiiPct: 16.5, diiPct: 12.2, mfPct: 8.1 },
          ],
        },
      ],
    ]);

    const catalystMap = new Map<string, HistoricalCatalystEvent[]>([
      [
        'LEADCO',
        [
          {
            dateIso: refDateIso,
            kind: 'NEWS',
            title: 'LEADCO wins ₹420 Cr order in grid expansion',
            source: 'Google News',
          },
        ],
      ],
    ]);

    const newsUrlBySymbol = new Map<string, Map<string, string>>([
      ['LEADCO', new Map([['LEADCO wins ₹420 Cr order in grid expansion', 'https://example.com/leadco-order']])],
    ]);

    const summary = computeSwingRadarSummary({
      screenerRows: [leaderRow, lagRow],
      fundamentalsBySymbol: funds,
      refDateIso,
      macroDashboard: makeMockMacroDashboard(),
      options: {
        historyBySymbol: new Map([
          ['LEADCO', leaderBars],
          ['LAGCO', laggardBars],
        ]),
        niftyBenchmarkBars: niftyBars,
        shareholdingBySymbol,
        catalystEventsMap: catalystMap,
        newsUrlBySymbol,
        riskPct: 1.5,
        portfolioCapitalInr: 200_000,
        nifty500Only: false,
        excludeEventRisk: false,
      },
    });

    const leadItem = summary.items.find((i) => i.symbol === 'LEADCO');
    assert.ok(leadItem);
    // 1M & 3M RS populated and positive vs slow Nifty
    assert.ok(leadItem?.rs1mPct !== null && (leadItem?.rs1mPct ?? -99) > 0);
    assert.ok(leadItem?.rs3mPct !== null && (leadItem?.rs3mPct ?? -99) > 0);
    // Sector Rank #1 / 2 leader
    assert.equal(leadItem?.sectorRank, 1);
    assert.equal(leadItem?.sectorTotal, 2);
    assert.equal(leadItem?.isSectorLeader, true);
    // Dual Setup + VCP
    assert.ok((leadItem?.matchedSetups?.length ?? 0) >= 2);
    assert.equal(leadItem?.contraction?.isTrueVcp, true);
    // Weekly EMA20 uptrend
    assert.equal(leadItem?.weeklyAlignment?.weeklyTrend, 'UPTREND');
    // Ownership QoQ delta
    assert.equal(leadItem?.ownership?.fiiDeltaPct, 1.5);
    assert.equal(leadItem?.ownership?.diiDeltaPct, 0.4);
    // News URL preserved in recentItems
    assert.equal(leadItem?.catalystsAndAnnouncements.recentItems?.[0]?.url, 'https://example.com/leadco-order');
    // Risk % & exit playbook
    assert.equal(leadItem?.tradePlan?.riskPctUsed, 1.5);
    assert.equal(leadItem?.tradePlan?.exitPlaybook?.length, 3);
    // Historical setup backtest populated with non-fabricated status
    assert.ok(leadItem?.historicalBacktest);
    assert.ok(['VERIFIED', 'INSUFFICIENT_DATA'].includes(leadItem?.historicalBacktest?.status ?? ''));
    assert.ok(summary.setupWinRates);
  });

  it('resolves metrics via checks.secondaryValue, falls back to shareholdingQuarters, applies pre-limit filters, and gates counters properly', () => {
    const macroCalm = makeMockMacroDashboard({
      brentCrude: { available: true, value: 78.0, bias: 'PROCEED', change1mPct: -1.0, statusLabel: 'PROCEED', detail: 'Brent $78', source: '', asOfDate: '' },
      dxy: { available: true, value: 100.0, bias: 'NEUTRAL', change1mPct: 0, statusLabel: 'NEUTRAL', detail: 'DXY 100', source: '', asOfDate: '' },
    });
    macroCalm.geopoliticalAlerts = [];
    macroCalm.sectorImpacts = [];

    // Stock 1: Dual setup (Breakout + Pullback) with null top-level roePct/rocePct/debtToEquity/profitGrowthPct
    // stored in checks[].secondaryValue, plus shareholdingQuarters QoQ fallback.
    const dualRow = makeScreenerRow({
      symbol: 'DUALMETRIC',
      closePrice: 500,
      prevClose: 490,
      ema21: 492,
      ema44: 470,
      distFrom35dHighPct: -1.2,
      rvol: 1.7,
      delivPer: 64,
      delivQtyRatio: 1.5,
      deliveryCategory: 'A_AND_B',
      clv: 0.85,
    });

    const makeSecondaryCheck = (key: FundamentalMetricCheck['key'], label: string, secondaryValue: number): FundamentalMetricCheck => ({
      key,
      label,
      value: null,
      formattedValue: String(secondaryValue),
      thresholdLabel: '>= 15',
      status: 'PASS',
      period: '2026-03-31',
      periodType: 'ANNUAL',
      source: 'Screener.in (Secondary)',
      sourceUrl: 'https://www.screener.in/company/DUALMETRIC/',
      units: '%',
      basis: 'CONSOLIDATED',
      calculationBasis: 'Verified Secondary',
      secondaryValue,
    });

    const dualFund = makeStrongProfile('DUALMETRIC', {
      roePct: null,
      rocePct: null,
      debtToEquity: null,
      profitGrowthPct: null,
      trailingPE: 16,
      shareholdingQuarters: [
        { period: 'Dec 2025', promoterPct: 58.0, fiiPct: 12.0, diiPct: 10.0, mfPct: 6.0 },
        { period: 'Mar 2026', promoterPct: 58.5, fiiPct: 13.4, diiPct: 10.6, mfPct: 6.4 },
      ],
      checks: [
        makeSecondaryCheck('roePct', 'ROE', 21.5),
        makeSecondaryCheck('rocePct', 'ROCE', 25.8),
        makeSecondaryCheck('debtToEquity', 'D/E', 0.18),
        makeSecondaryCheck('profitGrowthPct', 'PAT Growth', 20.0),
      ],
    });

    // Stock 2: STRONG_PASS with imminent earnings + red flag notice, but fails ALL 3 technical setups
    const nonMatchingBlockedRow = makeScreenerRow({
      symbol: 'NOSETUP',
      closePrice: 400,
      prevClose: 405,
      ema21: 430,
      ema44: 450,
      distFrom35dHighPct: -15.0,
      rvol: 0.6,
      delivPer: 40,
      delivQtyRatio: 0.7,
      deliveryCategory: 'NONE',
      uTurnStatus: null,
      nextEarningsDate: '2026-04-04',
    });

    // Stock 3: U-Turn candidate rejected because it already hit/exceeded uTurnTarget & dead RVOL 0.4x
    const extendedUTurnRow = makeScreenerRow({
      symbol: 'EXTUTURN',
      closePrice: 310,
      prevClose: 308,
      ema21: 300,
      ema44: 290,
      distFrom35dHighPct: -2.0,
      rvol: 0.4,
      delivPer: 58,
      delivQtyRatio: 1.0,
      uTurnStatus: 'ACTIVE_TRIGGER',
      uTurnTarget: 305,
      clv: 0.65,
    });

    // Stock 4: Dead-volume U-Turn candidate (0.4x RVOL) even below target
    const deadVolUTurnRow = makeScreenerRow({
      symbol: 'DEADUTURN',
      closePrice: 250,
      prevClose: 248,
      ema21: 255,
      ema44: 260,
      distFrom35dHighPct: -12.0,
      rvol: 0.4,
      delivPer: 55,
      delivQtyRatio: 0.9,
      uTurnStatus: 'ACTIVE_TRIGGER',
      uTurnTarget: 290,
      clv: 0.65,
    });

    const funds = new Map<string, FundamentalProfile>([
      ['DUALMETRIC', dualFund],
      ['NOSETUP', makeStrongProfile('NOSETUP', { nextEarningsDate: '2026-04-04', resultDateStatus: 'OFFICIAL' })],
      ['EXTUTURN', makeStrongProfile('EXTUTURN')],
      ['DEADUTURN', makeStrongProfile('DEADUTURN')],
    ]);

    const catalystMap = new Map<string, HistoricalCatalystEvent[]>([
      [
        'NOSETUP',
        [
          {
            dateIso: '2026-04-01',
            kind: 'ANNOUNCEMENT',
            title: 'SEBI Notice for audit compliance',
            source: 'BSE Announcements',
          },
        ],
      ],
    ]);

    const summary = computeSwingRadarSummary({
      screenerRows: [dualRow, nonMatchingBlockedRow, extendedUTurnRow, deadVolUTurnRow],
      fundamentalsBySymbol: funds,
      refDateIso: '2026-04-02',
      macroDashboard: macroCalm,
      options: {
        catalystEventsMap: catalystMap,
        valuationFilter: 'DEEP_VALUE',
        searchQuery: 'DUAL',
        maxItems: 1,
        nifty500Only: false,
        excludeEventRisk: false,
      },
    });

    // Conditional geo sectors remain empty under calm macro
    assert.equal(summary.headwindSectors.length, 0);
    // Blocked counters NOT incremented by stock failing technical setups
    assert.equal(summary.counts.resultRiskBlocked, 0);
    assert.equal(summary.counts.redFlagBlocked, 0);
    // Extended/dead-volume U-Turn stocks rejected; DUALMETRIC is dual setup (Breakout + Pullback)
    assert.equal(summary.counts.uTurnCount, 0);
    assert.equal(summary.counts.breakoutCount, 1);
    assert.equal(summary.counts.pullbackCount, 1);
    assert.equal(summary.filteredTotal, 1);
    assert.equal(summary.filteredCounts?.pullbackCount, 1);
    assert.equal(summary.filteredCounts?.breakoutCount, 1);

    const item = summary.items.find((i) => i.symbol === 'DUALMETRIC');
    assert.ok(item);
    assert.equal(item?.roePct, 21.5);
    assert.equal(item?.rocePct, 25.8);
    assert.equal(item?.debtToEquity, 0.18);
    // PEG = trailingPE (16) / resolvedProfitGrowthPct (20) = 0.80
    assert.equal(item?.pegRatio, 0.8);
    assert.equal(item?.ownership?.promoterDeltaPct, 0.5);
    assert.equal(item?.ownership?.fiiDeltaPct, 1.4);
  });

  it('merges shareholdingQuarters from indian_fundamentals_cache.json and reloads fresh disk announcements + bounded radar news', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const { isNseTradingDay, loadNseTradingCalendar } = await import('./liveFetcher.ts');
    const { NsePipelineEngine } = await import('./nsePipeline.ts');
    const { writeNseSecurityMasterTestFixture } = await import('../tests/helpers/nseSecurityMasterFixture.ts');

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nse-radar-fixes-'));
    try {
      const inputsDir = path.join(tmpRoot, 'data', 'inputs');
      const researchDir = path.join(tmpRoot, 'data', 'research');
      const deliveryDir = path.join(tmpRoot, 'data', 'cache', 'delivery');
      fs.mkdirSync(inputsDir, { recursive: true });
      fs.mkdirSync(researchDir, { recursive: true });
      fs.mkdirSync(deliveryDir, { recursive: true });

      fs.copyFileSync(
        path.join(process.cwd(), 'data', 'inputs', 'nse_trading_calendar.json'),
        path.join(inputsDir, 'nse_trading_calendar.json')
      );
      fs.copyFileSync(
        path.join(process.cwd(), 'data', 'inputs', 'fundamental_thresholds.json'),
        path.join(inputsDir, 'fundamental_thresholds.json')
      );

      // Deliberately leave bot_screener_cache.json empty to prove shareholdingQuarters merges from indian_fundamentals_cache.json
      fs.writeFileSync(path.join(researchDir, 'bot_screener_cache.json'), JSON.stringify({}), 'utf-8');
      fs.writeFileSync(
        path.join(researchDir, 'indian_fundamentals_cache.json'),
        JSON.stringify(
          {
            TESTSH: {
              symbol: 'TESTSH',
              asOfDate: '2026-10-20',
              source: 'Screener.in (Secondary)',
              sourceUrl: 'https://www.screener.in/company/TESTSH/',
              sources: ['Screener.in (Secondary)', 'BSE Official Filing'],
              reportingBasis: 'CONSOLIDATED',
              financialPeriodEnd: '2026-06-30',
              publicationDate: '2026-08-10',
              officialFilingUrl: 'https://www.bseindia.com/testsh.pdf',
              officialFilingSource: 'BSE XBRL',
              bseFilingVerified: true,
              bseQuoteMapped: true,
              companyName: 'Test Shareholding Ltd',
              providerSector: 'Capital Goods',
              marketCapInr: 8_500_00_00_000,
              currentPrice: 550,
              trailingPE: 18,
              priceToBook: 3.1,
              dividendYieldPct: 0.8,
              roePct: 22.4,
              rocePct: 25.1,
              revenueGrowthPct: 18.2,
              profitGrowthPct: 24.5,
              debtToEquity: 0.12,
              interestCoverage: 14.0,
              operatingCashFlowInr: 2_500_000_000,
              freeCashFlowInr: 1_900_000_000,
              promoterHoldingPct: 60.6,
              fiiHoldingPct: 11.4,
              diiHoldingPct: 8.5,
              mfHoldingPct: 5.4,
              publicHoldingPct: 19.5,
              shareholdingQuarters: [
                { period: 'Dec 2025', promoterPct: 60.0, fiiPct: 10.0, diiPct: 8.0, mfPct: 5.0 },
                { period: 'Mar 2026', promoterPct: 60.6, fiiPct: 11.4, diiPct: 8.5, mfPct: 5.4 },
              ],
              metricEvidence: {
                revenueGrowthPct: {
                  period: '2026-06-30',
                  periodType: 'ANNUAL',
                  source: 'Screener.in (Secondary)',
                  sourceUrl: 'https://www.screener.in/company/TESTSH/',
                  units: '%',
                  basis: 'CONSOLIDATED',
                  calculationBasis: 'Verified Screener.in',
                  secondaryValue: 18.2,
                },
                profitGrowthPct: {
                  period: '2026-06-30',
                  periodType: 'ANNUAL',
                  source: 'Screener.in (Secondary)',
                  sourceUrl: 'https://www.screener.in/company/TESTSH/',
                  units: '%',
                  basis: 'CONSOLIDATED',
                  calculationBasis: 'Verified Screener.in',
                  secondaryValue: 24.5,
                },
                roePct: {
                  period: '2026-06-30',
                  periodType: 'ANNUAL',
                  source: 'Screener.in (Secondary)',
                  sourceUrl: 'https://www.screener.in/company/TESTSH/',
                  units: '%',
                  basis: 'CONSOLIDATED',
                  calculationBasis: 'Verified Screener.in',
                  secondaryValue: 22.4,
                },
                rocePct: {
                  period: '2026-06-30',
                  periodType: 'ANNUAL',
                  source: 'Screener.in (Secondary)',
                  sourceUrl: 'https://www.screener.in/company/TESTSH/',
                  units: '%',
                  basis: 'CONSOLIDATED',
                  calculationBasis: 'Verified Screener.in',
                  secondaryValue: 25.1,
                },
                debtToEquity: {
                  period: '2026-06-30',
                  periodType: 'ANNUAL',
                  source: 'Screener.in (Secondary)',
                  sourceUrl: 'https://www.screener.in/company/TESTSH/',
                  units: 'x',
                  basis: 'CONSOLIDATED',
                  calculationBasis: 'Verified Screener.in',
                  secondaryValue: 0.12,
                },
                interestCoverage: {
                  period: '2026-06-30',
                  periodType: 'ANNUAL',
                  source: 'Screener.in (Secondary)',
                  sourceUrl: 'https://www.screener.in/company/TESTSH/',
                  units: 'x',
                  basis: 'CONSOLIDATED',
                  calculationBasis: 'Verified Screener.in',
                  secondaryValue: 14.0,
                },
                operatingCashFlowInr: {
                  period: '2026-06-30',
                  periodType: 'ANNUAL',
                  source: 'Screener.in (Secondary)',
                  sourceUrl: 'https://www.screener.in/company/TESTSH/',
                  units: 'INR',
                  basis: 'CONSOLIDATED',
                  calculationBasis: 'Verified Screener.in',
                  secondaryValue: 2_500_000_000,
                },
              },
              annualYears: [],
              fetchedAtUtc: '2026-10-20T09:00:00.000Z',
            },
          },
          null,
          2
        ),
        'utf-8'
      );

      // Build 50 clean trading sessions with strong uptrend + tight consolidation breakout
      const cal = loadNseTradingCalendar(process.cwd());
      const days: string[] = [];
      for (
        let ms = Date.parse('2026-08-10T00:00:00Z');
        ms <= Date.parse('2026-10-20T00:00:00Z');
        ms += 86_400_000
      ) {
        const iso = new Date(ms).toISOString().slice(0, 10);
        if (isNseTradingDay(iso, cal)) days.push(iso);
      }
      const monthsShort = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
      const header =
        'SYMBOL, SERIES, DATE1, PREV_CLOSE, OPEN_PRICE, HIGH_PRICE, LOW_PRICE, LAST_PRICE, CLOSE_PRICE, AVG_PRICE, TTL_TRD_QNTY, TURNOVER_LACS, NO_OF_TRADES, DELIV_QTY, DELIV_PER';
      let price = 440;
      for (let i = 0; i < days.length; i++) {
        const iso = days[i];
        const [y, m, d] = iso.split('-');
        const bhavDate = `${d}-${monthsShort[Number(m) - 1]}-${y}`;
        const prev = price;
        if (i >= days.length - 6 && i < days.length - 1) {
          // Tight dry base
          price = Number((prev * 1.001).toFixed(2));
        } else if (i === days.length - 1) {
          // High delivery, high RVOL breakout bar near highs
          price = Number((prev * 1.035).toFixed(2));
        } else {
          price = Number((prev * 1.005).toFixed(2));
        }
        const high = i === days.length - 1 ? Number((price * 1.005).toFixed(2)) : Number((price * 1.012).toFixed(2));
        const low = Number((price * 0.992).toFixed(2));
        const vol = i === days.length - 1 ? 1_200_000 : 500_000;
        const delivPer = i === days.length - 1 ? 68.5 : 54.0;
        const delivQty = Math.round((vol * delivPer) / 100);
        const turnoverLacs = Number(((price * vol) / 100_000).toFixed(2));
        const lines = [
          header,
          `TESTSH, EQ, ${bhavDate}, ${prev}, ${prev}, ${high}, ${low}, ${price}, ${price}, ${price}, ${vol}, ${turnoverLacs}, 15000, ${delivQty}, ${delivPer}`,
        ];
        for (let k = 1; k <= 105; k++) {
          const fillerSym = `FILL${String(k).padStart(4, '0')}`;
          lines.push(
            `${fillerSym}, EQ, ${bhavDate}, 100.00, 100.00, 102.00, 99.00, 101.00, 101.00, 100.50, 200000, 201.00, 1200, 100000, 50.00`
          );
        }
        fs.writeFileSync(
          path.join(deliveryDir, `sec_bhavdata_full_${d}${m}${y}.csv`),
          `${lines.join('\n')}\n`,
          'utf-8'
        );
      }
      writeNseSecurityMasterTestFixture(tmpRoot);

      const latestIso = days[days.length - 1];
      const engine = new NsePipelineEngine({
        rootDir: tmpRoot,
        referenceIsoDate: latestIso,
        asOfEodClosed: true,
      });

      const fetchedSymbols: string[] = [];
      const mockNewsFetcher = async (symbol: string) => {
        fetchedSymbols.push(symbol);
        // Persist into isolated tmpRoot daily_stock_news_cache.json just as fetchStockNews does in prod
        fs.writeFileSync(
          path.join(researchDir, 'daily_stock_news_cache.json'),
          JSON.stringify(
            {
              entries: {
                [symbol]: {
                  symbol,
                  companyName: 'Test Shareholding Ltd',
                  fetchedAtUtc: `${latestIso}T10:00:00.000Z`,
                  cacheDateIst: latestIso,
                  hasRecentNews: true,
                  hasRecentAnnouncement: false,
                  recentNewsLabel: `1 news · ${latestIso}`,
                  recentAnnouncementLabel: null,
                  hasRiskAlert: false,
                  items: [
                    {
                      id: 'news-testsh-1',
                      kind: 'NEWS',
                      headline: 'TESTSH secured order worth ₹310 Cr in grid equipment',
                      source: 'Moneycontrol',
                      url: 'https://example.com/testsh-order',
                      publishedAt: `${latestIso}T09:30:00.000Z`,
                      dateIso: latestIso,
                      dateStatus: 'VERIFIED',
                      ageDays: 0,
                      isFresh: true,
                      sentiment: 'POSITIVE',
                      matchedKeywords: ['order'],
                    },
                  ],
                },
              },
            },
            null,
            2
          ),
          'utf-8'
        );
      };

      const summary1 = await engine.getSwingRadarSummary({
        macroDashboard: makeMockMacroDashboard(),
        newsFetcher: mockNewsFetcher,
        nifty500Only: false,
        excludeEventRisk: false,
      });

      const radarItem1 = summary1.items.find((i) => i.symbol === 'TESTSH');
      assert.ok(
        radarItem1,
        `TESTSH should appear in Swing Radar (counts=${JSON.stringify(summary1.counts)}, fund=${JSON.stringify(engine.getStockDetail('TESTSH')?.fundamentals?.availabilityStatus)}, summary=${JSON.stringify(engine.getStockDetail('TESTSH')?.summary)})`
      );
      assert.deepEqual(fetchedSymbols, ['TESTSH']);
      // 1. Shareholding QoQ deltas computed from indian_fundamentals_cache.json shareholdingQuarters
      assert.equal(radarItem1.ownership?.promoterDeltaPct, 0.6);
      assert.equal(radarItem1.ownership?.fiiDeltaPct, 1.4);
      assert.equal(radarItem1.ownership?.diiDeltaPct, 0.5);
      // 2. Bounded newsFetcher item attached cleanly with clickable URL
      assert.equal(radarItem1.catalystsAndAnnouncements.hasPositiveOrderWin, true);
      assert.equal(
        radarItem1.catalystsAndAnnouncements.recentItems?.filter((ev) => ev.kind === 'NEWS').length,
        1
      );
      assert.equal(
        radarItem1.catalystsAndAnnouncements.recentItems?.[0]?.title,
        'TESTSH secured order worth ₹310 Cr in grid equipment'
      );
      assert.equal(
        radarItem1.catalystsAndAnnouncements.recentItems?.[0]?.url,
        'https://example.com/testsh-order'
      );

      // Write fresh BSE corporate announcement to catalysts_cache.json AFTER initial load
      fs.writeFileSync(
        path.join(researchDir, 'catalysts_cache.json'),
        JSON.stringify(
          {
            schemaVersion: 1,
            bySymbol: {
              TESTSH: {
                symbol: 'TESTSH',
                bseScripCode: '543210',
                announcements: [
                  {
                    date: latestIso,
                    category: 'Award of Order',
                    subject: 'TESTSH Board approves ₹180 Cr capex expansion',
                    attachmentUrl: 'https://www.bseindia.com/ann-testsh.pdf',
                  },
                ],
                news7D: [],
              },
            },
          },
          null,
          2
        ),
        'utf-8'
      );

      const summary2 = await engine.getSwingRadarSummary({
        macroDashboard: makeMockMacroDashboard(),
        enrichNews: false,
        nifty500Only: false,
        excludeEventRisk: false,
      });
      const radarItem2 = summary2.items.find((i) => i.symbol === 'TESTSH');
      assert.ok(radarItem2);
      assert.equal(
        radarItem2.catalystsAndAnnouncements.recentItems?.filter((ev) => ev.kind === 'ANNOUNCEMENT').length,
        1
      );
      assert.equal(
        radarItem2.catalystsAndAnnouncements.recentItems?.filter((ev) => ev.kind === 'NEWS').length,
        1
      );
      assert.ok(
        radarItem2.catalystsAndAnnouncements.recentItems?.some((ev) =>
          ev.title.includes('Board approves ₹180 Cr capex expansion')
        )
      );
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});

it('measures the live Radar baseline on all 20 requested dates and the selected series', () => {
  const bars = Array.from({ length: 20 }, (_, i) => ({
    series: 'EQ', volume: i * 100, date: new Date(Date.UTC(2026, 11, i + 1)).toISOString().slice(0, 10),
  }));
  const dates = new Set(bars.map(b => b.date));
  const other = { ...bars[0], series: 'BE', volume: 90000 };
  assert.equal(radarVolumeBaseline([...bars, other], 'EQ', dates), 950);
  assert.equal(radarVolumeBaseline([...bars.slice(1), other], 'EQ', dates), null);
  assert.equal(radarVolumeBaseline([...bars, { ...bars[0], volume: 5 }], 'EQ', dates), null);
  assert.equal(radarVolumeBaseline(bars.slice(1), 'EQ', new Set([...dates].slice(1))), null);
});
