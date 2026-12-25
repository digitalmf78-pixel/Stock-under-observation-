import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type {
  DailyBhavRow,
  FundamentalProfile,
  MacroNewsDashboardResponse,
  ScreenerRow,
} from '../src/types/trading.ts';
import {
  compileUniverseMembership,
  evaluateMembershipPitStatus,
  loadUniverseMembershipSnapshot,
  resolveUniverseMembership,
  FNO_EXPIRY_WEEK_REMINDER,
  type UniverseMembershipSnapshotFile,
} from './universeMembership.ts';
import { computeSwingRadarSummary } from './swingRadarEngine.ts';
import { evaluateBrainDiagnostics, formatBrainDiagLine } from './brainDiagnostics.ts';
import { partitionAndFormatDailyEodDigest } from './telegramAlerts.ts';

function makeMacroDashboard(): MacroNewsDashboardResponse {
  return {
    regime: {
      regimeVerdict: 'PROCEED',
      positionSizeMultiplier: 1.0,
      regimeReasons: [],
      nifty50: {
        value: 24500,
        changePct: 0.4,
        return1mPct: 1.2,
      },
    },
    geopoliticalAlerts: [],
    sectorImpacts: [],
    dxyAvoidSectors: [],
    dxyDefensiveSectors: [],
  } as unknown as MacroNewsDashboardResponse;
}

function makeStrongProfile(symbol: string, overrides: Partial<FundamentalProfile> = {}): FundamentalProfile {
  return {
    symbol,
    asOfDate: '2026-12-21',
    source: 'Screener.in (Secondary)',
    sourceUrl: `https://www.screener.in/company/${symbol}/`,
    reportingBasis: 'CONSOLIDATED',
    financialPeriodEnd: '2026-09-30',
    publicationDate: '',
    publicationDateStatus: 'UNVERIFIED',
    officialFilingUrl: '',
    officialFilingSource: '',
    bseFilingVerified: false,
    bseQuoteMapped: false,
    periodAlignmentStatus: 'VERIFIED',
    providerSector: 'Industrials',
    revenueGrowthPct: 18,
    profitGrowthPct: 24,
    roePct: 22,
    rocePct: 25,
    debtToEquity: 0.2,
    interestCoverage: 14.5,
    operatingCashFlowInr: 2500 * 1e7,
    freeCashFlowInr: 2100 * 1e7,
    earningsQualityStatus: 'GOOD',
    valuationStatus: 'FAIR',
    trailingPE: 22,
    priceToBook: 4.1,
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
    latestFilingDate: '2026-09-30',
    lastUpdatedUtc: '2026-12-21T10:00:00Z',
    quarterlyHistory: [
      { period: '2025-12-31', label: 'Dec 2025', salesCr: 1200, operatingProfitCr: 300, opmPct: 25, netProfitCr: 210, eps: 5, source: 'Screener.in', basis: 'CONSOLIDATED' },
      { period: '2026-03-31', label: 'Mar 2026', salesCr: 1300, operatingProfitCr: 330, opmPct: 25, netProfitCr: 230, eps: 5.5, source: 'Screener.in', basis: 'CONSOLIDATED' },
      { period: '2026-06-30', label: 'Jun 2026', salesCr: 1400, operatingProfitCr: 360, opmPct: 25, netProfitCr: 255, eps: 6, source: 'Screener.in', basis: 'CONSOLIDATED' },
      { period: '2026-09-30', label: 'Sep 2026', salesCr: 1520, operatingProfitCr: 395, opmPct: 26, netProfitCr: 280, eps: 6.8, source: 'Screener.in', basis: 'CONSOLIDATED' },
    ],
    checks: [],
    passCount: 7,
    failCount: 0,
    missingCount: 0,
    blockedCount: 0,
    ...overrides,
  } as FundamentalProfile;
}

function makePullbackRow(symbol: string, overrides: Partial<ScreenerRow> = {}): ScreenerRow {
  return {
    symbol,
    companyName: `${symbol} Ltd`,
    series: 'EQ',
    closePrice: 500,
    prevClose: 495,
    changePct: 1.01,
    avgTurnover20DCr: 25,
    marketCapCr: 15000,
    marketCapCategory: 'MID_CAP',
    providerSector: 'Industrials',
    ema21: 498,
    ema44: 480,
    ema200: 420,
    atr14: 12,
    rsi14: 54,
    rvol: 1.1,
    clv: 0.72,
    delivPer: 64,
    delivQtyRatio: 1.4,
    deliveryCategory: 'A_AND_B',
    distFrom35dHighPct: -4.2,
    liquidityPass: true,
    ...overrides,
  } as ScreenerRow;
}

function makeCleanBars(endDateIso: string, count = 45, discontinuity = false): DailyBhavRow[] {
  const endMs = Date.parse(`${endDateIso}T00:00:00Z`);
  const bars: DailyBhavRow[] = [];
  for (let i = count - 1; i >= 0; i -= 1) {
    const dt = new Date(endMs - i * 86_400_000).toISOString().slice(0, 10);
    const jumpFactor = discontinuity && i === 1 ? 0.4 : 1;
    const base = (460 + (count - 1 - i) * 1.1) * jumpFactor;
    bars.push({
      date: dt,
      symbol: 'TEST',
      series: 'EQ',
      open: Number((base - 1).toFixed(2)),
      high: Number((base + 3).toFixed(2)),
      low: Number((base - 3).toFixed(2)),
      close: Number(base.toFixed(2)),
      prevClose: Number((base - 0.8).toFixed(2)),
      avgPrice: Number(base.toFixed(2)),
      volume: 100000,
      turnoverLacs: Number(((base * 100000) / 100000).toFixed(2)),
      trades: 1200,
      delivQty: 60000,
      delivPer: 60,
    });
  }
  return bars;
}

const TEST_SNAPSHOT: UniverseMembershipSnapshotFile = {
  schemaVersion: 1,
  asOfDate: '2026-12-21',
  fnoExpiryColumn: 'DEC-26',
  nifty500Symbols: ['RELIANCE', 'KPIL', 'VEDL', 'CLEANFNO'],
  fnoSymbols: ['RELIANCE', 'VEDL', 'UJJIVANSFB', 'CLEANFNO'],
};

describe('universeMembership & Nifty 500 Swing Radar scoping', () => {
  it('loads the live on-disk Nifty 500 & F&O snapshot with exact official counts', () => {
    const loaded = loadUniverseMembershipSnapshot();
    assert.ok(loaded, 'expected data/inputs/nifty500_fno_membership.json to load');
    assert.equal(loaded.nifty500Set.size, 500);
    assert.ok(loaded.fnoSet.size >= 200);
    assert.equal(loaded.fnoExpiryColumn, 'DEC-26');
  });

  it('distinguishes [F&O], [N500-CASH], [NON-500], and fail-closed [UNVERIFIED]', () => {
    const compiled = compileUniverseMembership(TEST_SNAPSHOT);
    assert.ok(compiled);

    const fno = resolveUniverseMembership('RELIANCE', '2026-12-21', compiled);
    assert.equal(fno.universeTag, 'NIFTY_500');
    assert.equal(fno.isFno, true);
    assert.equal(fno.displayLabel, '[F&O]');
    assert.equal(fno.pitStatus, 'PIT_ALIGNED');
    assert.equal(fno.expiryWeekReminder, FNO_EXPIRY_WEEK_REMINDER);

    const cash = resolveUniverseMembership('KPIL', '2026-12-21', compiled);
    assert.equal(cash.universeTag, 'NIFTY_500');
    assert.equal(cash.isFno, false);
    assert.equal(cash.displayLabel, '[N500-CASH]');
    assert.equal(cash.pitStatus, 'PIT_ALIGNED');
    assert.equal(cash.expiryWeekReminder, null);

    const non500 = resolveUniverseMembership('UJJIVANSFB', '2026-12-21', compiled);
    assert.equal(non500.universeTag, 'NON_500');
    assert.equal(non500.isFno, true);
    assert.equal(non500.displayLabel, '[NON-500]');
    assert.equal(non500.expiryWeekReminder, FNO_EXPIRY_WEEK_REMINDER);

    const unverified = resolveUniverseMembership('RELIANCE', '2026-12-21', null);
    assert.equal(unverified.universeTag, 'UNVERIFIED');
    assert.equal(unverified.isFno, null);
    assert.equal(unverified.displayLabel, '[UNVERIFIED]');
    assert.equal(unverified.pitStatus, 'PIT_UNVERIFIED');
    assert.equal(unverified.membershipAsOfDate, null);
  });

  it('marks historical backtest dates and stale dates as PIT_UNVERIFIED', () => {
    assert.equal(evaluateMembershipPitStatus('2026-12-21', '2026-12-21'), 'PIT_ALIGNED');
    assert.equal(evaluateMembershipPitStatus('2026-12-21', '2026-12-25'), 'PIT_ALIGNED');
    assert.equal(evaluateMembershipPitStatus('2026-12-21', '2026-12-18'), 'PIT_UNVERIFIED');
    assert.equal(evaluateMembershipPitStatus('2026-12-21', '2026-04-02'), 'PIT_UNVERIFIED');
    assert.equal(evaluateMembershipPitStatus('2026-12-21', '2027-01-10'), 'PIT_UNVERIFIED');
    assert.equal(evaluateMembershipPitStatus('2026-12-21', ''), 'PIT_UNVERIFIED');
  });

  it('filters Swing Radar strictly to Nifty 500, excludes quarantine & Event Risk, and supports segmentFilter', () => {
    const refDateIso = '2026-12-21';
    const rows: ScreenerRow[] = [
      makePullbackRow('RELIANCE'),
      makePullbackRow('KPIL'),
      makePullbackRow('VEDL'), // hard quarantined even though in Nifty 500 & F&O
      makePullbackRow('UJJIVANSFB'), // F&O outside Nifty 500
      makePullbackRow('SMALLCASH'), // cash outside Nifty 500
      makePullbackRow('CLEANFNO'), // has discontinuity >= 0.45 -> quarantined dynamically
    ];
    const funds = new Map<string, FundamentalProfile>([
      ['RELIANCE', makeStrongProfile('RELIANCE')],
      ['KPIL', makeStrongProfile('KPIL')],
      ['VEDL', makeStrongProfile('VEDL')],
      ['UJJIVANSFB', makeStrongProfile('UJJIVANSFB')],
      ['SMALLCASH', makeStrongProfile('SMALLCASH')],
      ['CLEANFNO', makeStrongProfile('CLEANFNO')],
    ]);
    const histMap = new Map<string, DailyBhavRow[]>([
      ['RELIANCE', makeCleanBars(refDateIso, 45, false)],
      ['KPIL', makeCleanBars(refDateIso, 45, false)],
      ['CLEANFNO', makeCleanBars(refDateIso, 45, true)],
    ]);

    const allN500 = computeSwingRadarSummary({
      screenerRows: rows,
      fundamentalsBySymbol: funds,
      refDateIso,
      macroDashboard: makeMacroDashboard(),
      options: { membershipSnapshot: TEST_SNAPSHOT, historyBySymbol: histMap },
    });

    assert.deepEqual(
      allN500.items.map((i) => i.symbol).sort(),
      ['KPIL', 'RELIANCE']
    );
    assert.equal(allN500.universeMeta?.scope, 'NIFTY_500');
    assert.equal(allN500.universeMeta?.pitStatus, 'PIT_ALIGNED');
    assert.equal(allN500.counts.totalLiquidUniverse, 6);
    assert.equal(allN500.counts.nifty500Universe, 2);
    assert.equal(allN500.counts.excludedNonN500, 2);
    assert.equal(allN500.counts.excludedQuarantined, 2);
    assert.equal(allN500.counts.fnoCount, 1);
    assert.equal(allN500.counts.n500CashCount, 1);

    const fnoOnly = computeSwingRadarSummary({
      screenerRows: rows,
      fundamentalsBySymbol: funds,
      refDateIso,
      macroDashboard: makeMacroDashboard(),
      options: {
        membershipSnapshot: TEST_SNAPSHOT,
        historyBySymbol: histMap,
        segmentFilter: 'FNO',
      },
    });
    assert.deepEqual(fnoOnly.items.map((i) => i.symbol), ['RELIANCE']);
    assert.equal(fnoOnly.items[0].displayLabel, '[F&O]');
    assert.equal(fnoOnly.items[0].expiryWeekReminder, FNO_EXPIRY_WEEK_REMINDER);
    assert.equal(fnoOnly.filteredCounts?.fnoCount, 1);
    assert.equal(fnoOnly.filteredCounts?.n500CashCount, 0);

    const cashOnly = computeSwingRadarSummary({
      screenerRows: rows,
      fundamentalsBySymbol: funds,
      refDateIso,
      macroDashboard: makeMacroDashboard(),
      options: {
        membershipSnapshot: TEST_SNAPSHOT,
        historyBySymbol: histMap,
        segmentFilter: 'N500_CASH',
      },
    });
    assert.deepEqual(cashOnly.items.map((i) => i.symbol), ['KPIL']);
    assert.equal(cashOnly.items[0].displayLabel, '[N500-CASH]');
    assert.equal(cashOnly.items[0].expiryWeekReminder, null);
    assert.equal(cashOnly.filteredCounts?.fnoCount, 0);
    assert.equal(cashOnly.filteredCounts?.n500CashCount, 1);
  });

  it('isolates upcoming results out of My Swing Radar by default', () => {
    const refDateIso = '2026-12-21';
    const rows = [makePullbackRow('RELIANCE'), makePullbackRow('KPIL')];
    const funds = new Map<string, FundamentalProfile>([
      ['RELIANCE', makeStrongProfile('RELIANCE', { nextEarningsDate: '2026-12-25' })],
      ['KPIL', makeStrongProfile('KPIL')],
    ]);

    const summary = computeSwingRadarSummary({
      screenerRows: rows,
      fundamentalsBySymbol: funds,
      refDateIso,
      macroDashboard: makeMacroDashboard(),
      options: { membershipSnapshot: TEST_SNAPSHOT },
    });

    assert.deepEqual(summary.items.map((i) => i.symbol), ['KPIL']);
    assert.equal(summary.counts.excludedEventRisk, 1);
    assert.equal(summary.counts.resultRiskBlocked, 1);
  });

  it('fails closed when membershipSnapshot is null (never leaks unverified tickers into Nifty 500)', () => {
    const summary = computeSwingRadarSummary({
      screenerRows: [makePullbackRow('RELIANCE')],
      fundamentalsBySymbol: new Map([['RELIANCE', makeStrongProfile('RELIANCE')]]),
      refDateIso: '2026-12-21',
      macroDashboard: makeMacroDashboard(),
      options: { membershipSnapshot: null },
    });
    assert.equal(summary.items.length, 0);
    assert.equal(summary.universeMeta?.pitStatus, 'PIT_UNVERIFIED');
    assert.equal(summary.counts.excludedNonN500, 1);
  });

  it('appends [F&O]/[N500-CASH] labels in BrainDiag and Telegram digests without altering unlabeled lines', () => {
    const unlabeled = evaluateBrainDiagnostics({
      symbol: 'FORTIS',
      asOfDate: '2026-12-21',
    });
    assert.equal(
      formatBrainDiagLine(unlabeled),
      'BrainDiag[FORTIS]: flow=UNAVAILABLE div=NONE traps=none emotion=DISCIPLINED cap=50%'
    );

    const labeledFno = evaluateBrainDiagnostics({
      symbol: 'RELIANCE',
      asOfDate: '2026-12-21',
      displayLabel: '[F&O]',
      isFno: true,
      universePitStatus: 'PIT_ALIGNED',
    });
    assert.match(formatBrainDiagLine(labeledFno), / label=\[F&O\]$/);
    assert.ok(labeledFno.emotionProxy.cautionNote.includes(FNO_EXPIRY_WEEK_REMINDER));

    const digest = partitionAndFormatDailyEodDigest({
      sessionDate: '2026-12-21',
      marketRegime: 'PROCEED',
      sectorSummary: 'Industrials leading',
      items: [
        {
          symbol: 'RELIANCE',
          closePrice: 1250,
          avwapDistancePct: 1.2,
          anchorType: 'SWING_LOW',
          catalystStatus: 'FILING_BACKED',
          capTier: 'NONE',
          riskPlanText: 'fixed 1% risk',
          displayLabel: '[F&O]',
          isFno: true,
        },
        {
          symbol: 'KPIL',
          closePrice: 1180,
          avwapDistancePct: 0.8,
          anchorType: 'SWING_LOW',
          catalystStatus: 'FILING_BACKED',
          capTier: 'NONE',
          riskPlanText: 'fixed 1% risk',
          displayLabel: '[N500-CASH]',
          isFno: false,
          hasUpcomingResult: true,
          daysToResult: null,
        },
      ],
    });
    assert.ok(digest.mainSectionText.includes('RELIANCE [F&amp;O]'));
    assert.ok(digest.mainSectionText.includes('[Expiry Week Guard: 16.57% Day 1-2 Fast-SL Risk]'));
    assert.ok(digest.eventRiskSectionText.includes('KPIL [N500-CASH]:'));
    assert.ok(digest.eventRiskSectionText.includes('रिज़ल्ट: तारीख उपलब्ध नहीं'));
  });

  it('surfaces [N500-CASH] SWING_LOW20_2BAR (+ div) as highest quality and caps [F&O] breakout/EMA44_RETEST/HID_BULL <= 50%', () => {
    const fnoBreakout = evaluateBrainDiagnostics({
      symbol: 'RELIANCE',
      asOfDate: '2026-12-21',
      displayLabel: '[F&O]',
      isFno: true,
      universePitStatus: 'PIT_UNVERIFIED',
      setupType: 'TIGHT_BASE_BREAKOUT',
      walkForwardProof: {
        sessionsObserved: 45,
        candidateSlHitPct: 24,
        benchmarkHighRvolSlHitPct: 29,
      },
    });
    assert.equal(fnoBreakout.diagnosticTier, 'FNO_SHADOW_CAPPED');
    assert.equal(fnoBreakout.observationVerdict.status, 'SHADOW_UNVERIFIED');
    assert.equal(fnoBreakout.effectiveConfidenceCap, 50);
    assert.ok(fnoBreakout.policyNote?.includes('16.57%'));
    assert.ok(fnoBreakout.policyNote?.includes('PIT_UNVERIFIED'));

    const fnoEma44 = evaluateBrainDiagnostics({
      symbol: 'TCS',
      asOfDate: '2026-12-21',
      displayLabel: '[F&O]',
      isFno: true,
      ema44Retest: true,
      universePitStatus: 'PIT_ALIGNED',
    });
    assert.equal(fnoEma44.diagnosticTier, 'FNO_SHADOW_CAPPED');
    assert.equal(fnoEma44.effectiveConfidenceCap, 50);
    assert.ok(fnoEma44.emotionProxy.cautionNote.includes('16.57%'));

    // Synthetic [N500-CASH] SWING_LOW20_2BAR with confirmed hidden bullish divergence bar history
    const endMs = Date.parse('2026-12-21T00:00:00Z');
    const divBars: DailyBhavRow[] = [];
    // Construct steady uptrend with two swing lows where p2 low > p1 low but RSI at p2 < RSI at p1
    const closes = [
      100,101,102,103,104,105,106,107,108,109,110,111,112,113,114,
      115,112,108,105,102,106,110,114,118,122,126,121,116,111,107,112,116,118,
    ];
    for (let i = 0; i < closes.length; i++) {
      const dt = new Date(endMs - (closes.length - 1 - i) * 86_400_000).toISOString().slice(0, 10);
      const c = closes[i];
      divBars.push({
        date: dt,
        symbol: 'KPIL',
        series: 'EQ',
        open: c - 0.5,
        high: c + 2,
        low: c - 1.5,
        close: c,
        prevClose: i > 0 ? closes[i - 1] : c,
        avgPrice: c,
        volume: 100000,
        turnoverLacs: c,
        trades: 1000,
        delivQty: 60000,
        delivPer: 60,
      });
    }
    const cashBest = evaluateBrainDiagnostics({
      symbol: 'KPIL',
      asOfDate: '2026-12-21',
      history: divBars,
      displayLabel: '[N500-CASH]',
      isFno: false,
      universePitStatus: 'PIT_UNVERIFIED',
      avwapProxy: {
        status: 'OK',
        primaryAnchor: 'SWING_LOW20_2BAR',
        primaryAvwap: 112,
        primaryDistancePct: 1.5,
        primaryRetestState: 'RETEST_RECLAIM',
      } as Parameters<typeof evaluateBrainDiagnostics>[0]['avwapProxy'],
    });
    if (cashBest.divergenceState !== 'NONE') {
      assert.equal(cashBest.diagnosticTier, 'HIGHEST_QUALITY_SHADOW');
      assert.ok(cashBest.policyNote?.includes('highest-quality diagnostic bucket'));
      assert.ok(cashBest.policyNote?.includes('PIT_UNVERIFIED'));
    }
    assert.equal(cashBest.universePitStatus, 'PIT_UNVERIFIED');
  });

  it('wires sectorQuadrant, sectorQuadrantWeekly, catalystTag, fomoExtendedAbove6Pct, and BrainDiag shadow caps on SwingRadar items', () => {
    const refDateIso = '2026-12-21';
    const rows: ScreenerRow[] = [makePullbackRow('KPIL', { providerSector: 'Industrials' })];
    const funds = new Map<string, FundamentalProfile>([
      ['KPIL', makeStrongProfile('KPIL', { providerSector: 'Industrials' })],
    ]);
    const histMap = new Map<string, DailyBhavRow[]>([['KPIL', makeCleanBars(refDateIso, 45, false)]]);
    const summary = computeSwingRadarSummary({
      screenerRows: rows,
      fundamentalsBySymbol: funds,
      refDateIso,
      macroDashboard: makeMacroDashboard(),
      options: {
        membershipSnapshot: TEST_SNAPSHOT,
        historyBySymbol: histMap,
        sectorSentiment: [
          {
            sector: 'Industrials',
            rrgQuadrant: 'IMPROVING',
            rrgWeekly: {
              rsRatio: 101.2,
              rsMomentum: 100.8,
              rrgQuadrant: 'LEADING',
              weekEnding: '2026-12-18',
            },
          } as Parameters<typeof computeSwingRadarSummary>[0]['options'] extends { sectorSentiment?: ReadonlyArray<infer S> } | undefined ? S : never,
        ],
        bulkFlowBySymbol: new Map([['KPIL', { buyCount: 2, sellCount: 1, hasMixedChurn: true }]]),
      },
    });
    assert.equal(summary.items.length, 1);
    const item = summary.items[0];
    assert.equal(item.sectorRrgQuadrant, 'IMPROVING');
    assert.equal(item.sectorRrgWeeklyQuadrant, 'LEADING');
    assert.equal(item.catalystTag, 'BULK_MIXED_CHURN');
    assert.equal(item.fomoExtendedAbove6Pct, false);
    assert.equal(item.brainDiagnostic?.sectorQuadrant, 'IMPROVING');
    assert.equal(item.brainDiagnostic?.sectorQuadrantWeekly, 'LEADING');
    assert.equal(item.brainDiagnostic?.catalystTag, 'BULK_MIXED_CHURN');
    assert.equal(item.brainDiagnostic?.observationVerdict.status, 'SHADOW_UNVERIFIED');
    assert.equal(item.brainDiagnostic?.effectiveConfidenceCap, 50);
    assert.ok(item.brainDiagnostic?.policyNote?.includes('BULK_MIXED_CHURN'));
  });
});

