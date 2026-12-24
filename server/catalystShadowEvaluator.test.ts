import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  BulkBlockDealItem,
  DailyBhavRow,
  RadarLogbookEntry,
} from '../src/types/trading.ts';
import type { CatalystSidecarSnapshot } from './catalystSidecar.ts';
import type { SectorRotationSidecarReport } from './sectorRotationSidecar.ts';
import {
  CATALYST_SHADOW_EVALUATOR_VERSION,
  evaluateCatalystShadowStrategies,
} from './catalystShadowEvaluator.ts';
import { loadCachedBrainBrief, runSilentBrainCoordinator } from './brainCoordinator.ts';
import type { BrainDeskInputs } from './brainDepartments.ts';

function addCalendarDays(startIso: string, days: number): string {
  const ms = Date.parse(`${startIso}T00:00:00Z`) + days * 86_400_000;
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * Generates clean daily bars ending on `endDate` (inclusive) with deterministic trend.
 * - trendMode 'UP_ABOVE_BOTH': monotonic uptrend -> close > EMA44 and close > EMA200
 * - trendMode 'RECOVERY_ABOVE44_BELOW200': steep downtrend then sharp rebound -> close > EMA44 and close < EMA200
 */
function makeDailyHistory(
  count: number,
  endDate: string,
  trendMode: 'UP_ABOVE_BOTH' | 'RECOVERY_ABOVE44_BELOW200' = 'UP_ABOVE_BOTH'
): DailyBhavRow[] {
  const totalDaysSpan = Math.ceil(count * 1.5) + 5;
  const startDate = addCalendarDays(endDate, -totalDaysSpan);
  const dates: string[] = [];
  let cursor = startDate;
  while (dates.length < count) {
    const day = new Date(`${cursor}T00:00:00Z`).getUTCDay();
    if (day !== 0 && day !== 6) {
      dates.push(cursor);
    }
    cursor = addCalendarDays(cursor, 1);
    if (dates.length >= count) break;
  }
  // Anchor final bar date so caller knows exact date alignment when needed
  const shiftDays =
    (Date.parse(`${endDate}T00:00:00Z`) - Date.parse(`${dates[dates.length - 1]}T00:00:00Z`)) /
    86_400_000;

  return dates.map((d, idx) => {
    const shifted = addCalendarDays(d, Math.round(shiftDays));
    let close: number;
    if (trendMode === 'UP_ABOVE_BOTH') {
      close = Number((80 + idx * 0.35).toFixed(2));
    } else {
      // Drop from 300 down to 90 for first 195 bars, then rebound to 118 over last 25 bars
      const splitIdx = Math.max(10, count - 25);
      if (idx < splitIdx) {
        close = Number((300 - (idx / splitIdx) * 210).toFixed(2));
      } else {
        const reboundIdx = idx - splitIdx;
        close = Number((90 + reboundIdx * 1.2).toFixed(2));
      }
    }
    return {
      symbol: 'TEST',
      series: 'EQ',
      date: shifted,
      prevClose: close,
      open: close,
      high: Number((close * 1.01).toFixed(2)),
      low: Number((close * 0.99).toFixed(2)),
      close,
      last: close,
      avgPrice: close,
      volume: 100_000,
      turnoverLacs: 250,
      trades: 1000,
      delivQty: 60_000,
      delivPer: 60,
    };
  });
}

function makeClosedRow(overrides: Partial<RadarLogbookEntry>): RadarLogbookEntry {
  return {
    campaignId: 'cmp-default',
    campaignNumber: 1,
    isLatestCampaign: true,
    symbol: 'SYM1',
    companyName: 'Test Co',
    sector: 'Technology',
    marketCapCr: 50_000,
    marketCapCategory: 'MID_CAP',
    radarDetectedDate: '2026-10-01',
    latestSeenDate: '2026-10-05',
    daysSeenIn21D: 2,
    datesSeenIn21D: ['2026-10-01', '2026-10-05'],
    swingTier: 'TIER_1_READY',
    inSwingRadar: true,
    sourceBadge: 'SWING_RADAR',
    swingRadarStance: 'BUY_IN_ZONE',
    swingRadarConfidence: 80,
    fundamentalStatus: 'STRONG_PASS',
    fundamentalSummary: '7/7 PASS',
    initialActionLabel: 'BUY_IN_ZONE',
    entrySetupType: 'CONSOLIDATION_BREAKOUT',
    setupTitle: 'Breakout',
    plannedEntryZone: { low: 99, high: 101 },
    detectClosePrice: 100,
    latestClosePrice: 112,
    stopLoss: 95,
    target1: 112,
    target2: 118,
    riskRewardRatio: 2.4,
    observationState: 'ENTRY_TRIGGERED',
    waitWindowSessions: 5,
    sessionsElapsedSinceDetect: 4,
    sessionsWaitedForEntry: 1,
    entryTriggerDate: '2026-10-01',
    entryTriggerPrice: 100,
    dailyReturnPct: 2,
    cumulativeReturnPct: 12,
    profitLossPerShareInr: 12,
    profitLossStatus: 'PROFIT',
    t1Hit: true,
    t1HitDate: '2026-10-05',
    t2Hit: false,
    t2HitDate: null,
    slHit: false,
    slHitDate: null,
    outcomeBadge: 'T1_HIT',
    delivPer: 65,
    rvol: 1.8,
    avgTurnover20DCr: 30,
    ema21: 99,
    ema44: 97,
    stateReason: 'T1 hit',
    ...overrides,
  };
}

function makeEmptySidecar(items: CatalystSidecarSnapshot['items'] = []): CatalystSidecarSnapshot {
  return {
    version: 'catalyst-bridge-3.1',
    readOnly: true,
    affectsScannerScore: false,
    affectsSlFloor: false,
    freshness: 'LIVE',
    fetchedAtUtc: '2026-12-20T00:00:00.000Z',
    feedErrors: [],
    itemsCount: items.length,
    warningsCount: items.filter((i) => i.isBearishWarning).length,
    bySymbol: items.reduce<Record<string, CatalystSidecarSnapshot['items']>>((acc, it) => {
      (acc[it.symbol] ??= []).push(it);
      return acc;
    }, {}),
    items,
  };
}

function makeSectorSidecar(
  sectors: Array<{
    sector: string;
    quadrant: 'LEADING' | 'IMPROVING' | 'WEAKENING' | 'LAGGING';
    earlyWarning?: SectorRotationSidecarReport['sectors'][number]['earlyWarning'];
  }>,
  asOfDate = '2026-12-20'
): SectorRotationSidecarReport {
  return {
    version: 'sector-rotation-sidecar-1.0',
    readOnly: true,
    affectsScannerScore: false,
    affectsSlFloor: false,
    asOfDate,
    sentimentSummary: {
      rawCount: 0,
      dedupedCount: 0,
      excludedPitCount: 0,
      noiseCount: 0,
      materialCount: 0,
      warningsCount: 0,
    },
    summaryCounts: {
      leading: sectors.filter((s) => s.quadrant === 'LEADING').length,
      improving: sectors.filter((s) => s.quadrant === 'IMPROVING').length,
      weakening: sectors.filter((s) => s.quadrant === 'WEAKENING').length,
      lagging: sectors.filter((s) => s.quadrant === 'LAGGING').length,
    },
    sectors: sectors.map((s) => ({
      sector: s.sector,
      quadrant: s.quadrant,
      earlyWarning: s.earlyWarning ?? 'NONE',
      compositeScore: 25,
      momentumDelta: 0.4,
      rsScorePct: 2.0,
      primaryChangePct: 1.5,
      emaRegime: 'BULLISH',
      breadthPct: 70,
      avgDeliveryPct: 58,
      deliveryHitsCount: 4,
      sentiment5dMean: 0.4,
      sentiment20dMean: 0.2,
      sentimentDelta5dVs20d: 0.2,
      materialCount5d: 2,
      materialCount20d: 4,
      bearishWarningCount20d: s.earlyWarning === 'BEARISH_CATALYST_CLUSTER' ? 2 : 0,
      prNoiseFilteredCount: 0,
      dataCompleteness: 'COMPLETE',
      topCatalystDrivers: [],
    })),
    topCatalystDrivers: [],
  };
}

/** Builds 30 unique trade dates spaced monotonically on weekdays before `asOfDate`. */
function makeTradingDates(count: number, startIso = '2026-08-03'): string[] {
  const out: string[] = [];
  let cursor = startIso;
  while (out.length < count) {
    const d = new Date(`${cursor}T00:00:00Z`).getUTCDay();
    if (d !== 0 && d !== 6) out.push(cursor);
    cursor = addCalendarDays(cursor, 1);
  }
  return out;
}

test('catalystShadowEvaluator preserves readOnly/non-mutating guardrails on empty and populated inputs', () => {
  const report = evaluateCatalystShadowStrategies({
    asOfDate: '2026-12-20',
    logbookRows: [],
  });

  assert.equal(report.version, CATALYST_SHADOW_EVALUATOR_VERSION);
  assert.equal(report.readOnly, true);
  assert.equal(report.affectsScannerScore, false);
  assert.equal(report.affectsSlFloor, false);
  assert.equal(report.affectsPaperBuyGuards, false);
  assert.equal(report.autoPromoteBlocked, true);
  assert.ok(report.confidenceCapPct <= 50);

  for (const tag of ['EARNINGS_BEAT', 'BULK_BLOCK_BUY', 'SECTOR_TAILWIND'] as const) {
    const c = report.cohorts[tag];
    assert.equal(c.status, 'INSUFFICIENT_DATA');
    assert.equal(c.readOnly, true);
    assert.equal(c.affectsScannerScore, false);
    assert.equal(c.affectsSlFloor, false);
    assert.equal(c.affectsPaperBuyGuards, false);
    assert.equal(c.autoPromoteBlocked, true);
    assert.ok(c.confidenceCapPct <= 50);
  }
});

test('Gate 1 enforces PIT catalyst cutoff, quarantine exclusion, 10-session dedup, and >= 15 distinct sessions', () => {
  const dates = makeTradingDates(34, '2026-09-01');
  const rows: RadarLogbookEntry[] = [];
  const sidecarItems: CatalystSidecarSnapshot['items'] = [];

  // 28 valid trades on SYM0..SYM27 with valid PIT EARNINGS_BEAT
  for (let i = 0; i < 28; i++) {
    const sym = `EBEAT${i}`;
    const entryDate = dates[i];
    const exitDate = addCalendarDays(entryDate, 2);
    rows.push(
      makeClosedRow({
        campaignId: `cmp-${i}`,
        symbol: sym,
        entryTriggerDate: entryDate,
        t1HitDate: exitDate,
        outcomeBadge: 'T1_HIT',
        cumulativeReturnPct: 12,
      })
    );
    sidecarItems.push({
      id: `sc-${i}`,
      symbol: sym,
      publishedAt: entryDate,
      headline: `${sym} Q2 profit jumps 35% beats estimates`,
      category: 'EARNINGS_BEAT',
      sentiment: 'BULLISH',
      isBearishWarning: false,
      source: 'NSE Filing',
      url: null,
      freshness: 'LIVE',
    });
  }

  // Add 3 repeated EBEAT0 trades within 10 sessions -> MUST be deduplicated out
  for (let j = 1; j <= 3; j++) {
    const entryDate = dates[j]; // < 10 sessions from dates[0]
    rows.push(
      makeClosedRow({
        campaignId: `dup-${j}`,
        symbol: 'EBEAT0',
        entryTriggerDate: entryDate,
        t1HitDate: addCalendarDays(entryDate, 1),
        outcomeBadge: 'T1_HIT',
        cumulativeReturnPct: 12,
      })
    );
  }

  // Add 3 trades where EARNINGS_BEAT arrived AFTER entryDate (future leak) -> MUST NOT match
  for (let k = 28; k < 31; k++) {
    const sym = `FUT${k}`;
    const entryDate = dates[k];
    rows.push(
      makeClosedRow({
        campaignId: `fut-${k}`,
        symbol: sym,
        entryTriggerDate: entryDate,
        t1HitDate: addCalendarDays(entryDate, 1),
      })
    );
    sidecarItems.push({
      id: `sc-fut-${k}`,
      symbol: sym,
      publishedAt: addCalendarDays(entryDate, 2), // STRICTLY AFTER entryDate
      headline: `${sym} record profit beats estimates`,
      category: 'EARNINGS_BEAT',
      sentiment: 'BULLISH',
      isBearishWarning: false,
      source: 'NSE Filing',
      url: null,
      freshness: 'LIVE',
    });
  }

  // Add 2 quarantined / unresolved trades -> excluded
  rows.push(
    makeClosedRow({
      campaignId: 'q-1',
      symbol: 'SPAL', // HARD_QUARANTINED_SYMBOLS
      entryTriggerDate: dates[31],
      t1HitDate: addCalendarDays(dates[31], 1),
    })
  );
  rows.push(
    makeClosedRow({
      campaignId: 'open-1',
      symbol: 'EBEAT1',
      entryTriggerDate: dates[32],
      t1Hit: false,
      t2Hit: false,
      slHit: false,
      t1HitDate: null,
      outcomeBadge: 'ACTIVE_OPEN',
    })
  );

  const beforeJson = JSON.stringify(rows);
  const report = evaluateCatalystShadowStrategies({
    asOfDate: '2026-12-20',
    logbookRows: rows,
    sidecarSnapshot: makeEmptySidecar(sidecarItems),
  });
  assert.equal(JSON.stringify(rows), beforeJson, 'Input logbookRows must never be mutated');

  const eb = report.cohorts.EARNINGS_BEAT;
  assert.equal(eb.gates.sampleGate.closedTradesCount, 28);
  assert.equal(eb.gates.sampleGate.deduplicatedOutCount, 3);
  assert.equal(eb.gates.sampleGate.passed, false);
  assert.equal(eb.status, 'INSUFFICIENT_DATA');
  assert.equal(eb.confidenceCapPct, 25);

  // Also verify >= 30 trades bunched into < 15 distinct sessions fails sampleGate
  const bunchedDates = makeTradingDates(10, '2026-11-02');
  const bunchedRows: RadarLogbookEntry[] = [];
  const bunchedSidecar: CatalystSidecarSnapshot['items'] = [];
  for (let i = 0; i < 32; i++) {
    const sym = `BUNCH${i}`;
    const dt = bunchedDates[i % 10];
    bunchedRows.push(
      makeClosedRow({
        campaignId: `b-${i}`,
        symbol: sym,
        entryTriggerDate: dt,
        t1HitDate: addCalendarDays(dt, 1),
      })
    );
    bunchedSidecar.push({
      id: `bsc-${i}`,
      symbol: sym,
      publishedAt: dt,
      headline: `${sym} strong quarter earnings beat`,
      category: 'EARNINGS_BEAT',
      sentiment: 'BULLISH',
      isBearishWarning: false,
      source: 'NSE Filing',
      url: null,
      freshness: 'LIVE',
    });
  }
  const bunchedReport = evaluateCatalystShadowStrategies({
    asOfDate: '2026-12-20',
    logbookRows: bunchedRows,
    sidecarSnapshot: makeEmptySidecar(bunchedSidecar),
  });
  assert.equal(bunchedReport.cohorts.EARNINGS_BEAT.gates.sampleGate.closedTradesCount, 32);
  assert.equal(bunchedReport.cohorts.EARNINGS_BEAT.gates.sampleGate.distinctSessionsCount, 10);
  assert.equal(bunchedReport.cohorts.EARNINGS_BEAT.gates.sampleGate.passed, false);
  assert.equal(bunchedReport.cohorts.EARNINGS_BEAT.status, 'INSUFFICIENT_DATA');
});

test('Gate 2 rejects pre-cost 2.00:1 cohort dragged below 1:2.00 by NSE delivery charges & slippage', () => {
  const dates = makeTradingDates(30, '2026-08-03');
  const rows: RadarLogbookEntry[] = [];
  const deals: BulkBlockDealItem[] = [];

  // Build 30 trades across 30 distinct sessions:
  // 15 gross +2.00R wins (entry=100, sl=95, target=110 => +10%)
  // 15 gross -1.00R losses (entry=100, sl=95, exit=95 => -5%)
  // Pre-cost R:R is 2.00, but post-cost (STT + stamp + NSE + slippage) pushes winR < 1.95 and lossR > 1.05 -> realized R:R ~1.84 < 2.00
  for (let i = 0; i < 30; i++) {
    const sym = `BB${i}`;
    const entryDate = dates[i];
    const exitDate = addCalendarDays(entryDate, 1);
    const isWin = i % 2 === 0;
    rows.push(
      makeClosedRow({
        campaignId: `bb-${i}`,
        symbol: sym,
        entryTriggerDate: entryDate,
        entryTriggerPrice: 100,
        stopLoss: 95,
        target1: 110,
        t1Hit: isWin,
        t1HitDate: isWin ? exitDate : null,
        slHit: !isWin,
        slHitDate: !isWin ? exitDate : null,
        outcomeBadge: isWin ? 'T1_HIT' : 'SL_HIT',
        cumulativeReturnPct: isWin ? 10 : -5,
      })
    );
    deals.push({
      date: entryDate,
      dealType: 'BULK',
      symbol: sym,
      clientName: 'INST FUND',
      buySell: 'BUY',
      quantity: 100_000,
      tradePrice: 100,
      valueCr: 10,
      exchange: 'NSE',
      verificationStatus: 'VERIFIED',
    });
  }

  const report = evaluateCatalystShadowStrategies({
    asOfDate: '2026-12-20',
    logbookRows: rows,
    bulkDeals: deals,
  });

  const bb = report.cohorts.BULK_BLOCK_BUY;
  assert.equal(bb.gates.sampleGate.passed, true);
  assert.ok(bb.gates.rewardRiskGate.totalChargesInr !== null && bb.gates.rewardRiskGate.totalChargesInr > 0);
  assert.ok(
    bb.gates.rewardRiskGate.realizedRewardToRiskRatio !== null &&
      bb.gates.rewardRiskGate.realizedRewardToRiskRatio < 2.0,
    `Expected post-cost R:R < 2.00, got ${bb.gates.rewardRiskGate.realizedRewardToRiskRatio}`
  );
  assert.equal(bb.gates.rewardRiskGate.passed, false);
  assert.equal(bb.status, 'SHADOW_REJECTED');
  assert.equal(bb.confidenceCapPct, 0);
});

test('Gate 3 rejects cohort exceeding 12% chronological drawdown even when post-cost R:R >= 1:2.00 & expectancyR > 0', () => {
  const dates = makeTradingDates(30, '2026-08-03');
  const rows: RadarLogbookEntry[] = [];
  const deals: BulkBlockDealItem[] = [];

  // Use wider stop (entry=100, sl=90 => ₹10 risk/share, ₹2,500 risk per ₹25,000 slot = 2.5% of ₹1L equity per SL)
  // Put 16 wins first (+22% -> +2.2R = +₹5,500/win), then 8 consecutive SL losses (-10% -> -1R = -₹2,580/loss => ~20.6k loss on ~188k peak = ~11%)
  // Use 10 consecutive SL losses after 20 wins: 10 * 2,580 = ~25,800 DD on ~210,000 peak => 12.3% (> 12%) OR smaller peak: put 6 consecutive SLs right at start?
  // With 12 consecutive losses on 25k/trade with 10% SL (2,500 risk/trade => 30,000 loss on 100k start = 30% DD!), and 18 wins at +23% (+5,750/win) => net profit positive & R:R ~2.23 >= 2.0!
  for (let i = 0; i < 30; i++) {
    const sym = `DD${i}`;
    const entryDate = dates[i];
    const exitDate = addCalendarDays(entryDate, 1);
    const isLoss = i < 10; // 10 consecutive SL hits upfront -> ~25.8k loss from 100k peak = ~25.8% DD (> 12%)!
    rows.push(
      makeClosedRow({
        campaignId: `dd-${i}`,
        symbol: sym,
        entryTriggerDate: entryDate,
        entryTriggerPrice: 100,
        stopLoss: 90,
        target1: 123,
        t1Hit: !isLoss,
        t1HitDate: !isLoss ? exitDate : null,
        slHit: isLoss,
        slHitDate: isLoss ? exitDate : null,
        outcomeBadge: isLoss ? 'SL_HIT' : 'T1_HIT',
        cumulativeReturnPct: isLoss ? -10 : 23,
      })
    );
    deals.push({
      date: entryDate,
      dealType: 'BULK',
      symbol: sym,
      clientName: 'FUND A',
      buySell: 'BUY',
      quantity: 100_000,
      tradePrice: 100,
      valueCr: 10,
      exchange: 'NSE',
      verificationStatus: 'VERIFIED',
    });
  }

  const report = evaluateCatalystShadowStrategies({
    asOfDate: '2026-12-20',
    logbookRows: rows,
    bulkDeals: deals,
  });

  const bb = report.cohorts.BULK_BLOCK_BUY;
  assert.equal(bb.gates.sampleGate.passed, true);
  assert.equal(bb.gates.rewardRiskGate.passed, true, `Expected R:R & expR pass, got ${JSON.stringify(bb.gates.rewardRiskGate)}`);
  assert.equal(bb.gates.drawdownGate.maxConsecutiveLosses, 10);
  assert.ok((bb.gates.drawdownGate.maxDrawdownPct ?? 0) > 12);
  assert.equal(bb.gates.drawdownGate.passed, false);
  assert.equal(bb.status, 'SHADOW_REJECTED');
  assert.equal(bb.confidenceCapPct, 0);
});

test('Gate 4 downgrades missing EMA200 history, single-regime overfitting, and sidecar BEARISH_WARNING / BEARISH_CATALYST_CLUSTER to CONTEXT_ONLY; multi-regime clean cohort becomes SHADOW_CANDIDATE', () => {
  const dates = makeTradingDates(30, '2026-08-03');
  const buildPassingCohort = (options: {
    prefix: string;
    sector: string;
    inTop3: boolean;
    historyMode: 'NONE' | 'BULL_ONLY' | 'MULTI_REGIME';
  }) => {
    const rows: RadarLogbookEntry[] = [];
    const historyBySymbol = new Map<string, DailyBhavRow[]>();
    const sidecarItems: CatalystSidecarSnapshot['items'] = [];

    for (let i = 0; i < 30; i++) {
      const sym = `${options.prefix}${i}`;
      const entryDate = dates[i];
      const exitDate = addCalendarDays(entryDate, 1);
      // 20 wins (+12% on 5% SL = +2.4R gross) and 10 spread losses (-5% = -1.0R gross -> max streak = 1, DD < 3%)
      const isWin = i % 3 !== 2;

      let hist: DailyBhavRow[] | undefined;
      let entryClose = 100;
      if (options.historyMode === 'BULL_ONLY') {
        hist = makeDailyHistory(220, entryDate, 'UP_ABOVE_BOTH');
        entryClose = hist[hist.length - 1].close!;
      } else if (options.historyMode === 'MULTI_REGIME') {
        // 18 in ABOVE_EMA44_ABOVE_EMA200, 12 in ABOVE_EMA44_BELOW_EMA200 (multi-regime <= 60% single bucket)
        const mode = i % 5 < 3 ? 'UP_ABOVE_BOTH' : 'RECOVERY_ABOVE44_BELOW200';
        hist = makeDailyHistory(220, entryDate, mode);
        entryClose = hist[hist.length - 1].close!;
      }
      if (hist) {
        historyBySymbol.set(sym, hist);
      }

      const stopLoss = Number((entryClose * 0.95).toFixed(2));
      const target1 = Number((entryClose * 1.12).toFixed(2));
      rows.push(
        makeClosedRow({
          campaignId: `${options.prefix}-${i}`,
          symbol: sym,
          sector: options.sector,
          entryTriggerDate: entryDate,
          entryTriggerPrice: entryClose,
          detectClosePrice: entryClose,
          stopLoss,
          target1,
          t1Hit: isWin,
          t1HitDate: isWin ? exitDate : null,
          slHit: !isWin,
          slHitDate: !isWin ? exitDate : null,
          outcomeBadge: isWin ? 'T1_HIT' : 'SL_HIT',
          cumulativeReturnPct: isWin ? 12 : -5,
          shadowFilterTags: {
            niftyAboveEma44: true,
            inTop3Sector: options.inTop3,
            regimeAndSectorPass: options.inTop3,
          },
        })
      );
      sidecarItems.push({
        id: `eb-${options.prefix}-${i}`,
        symbol: sym,
        publishedAt: entryDate,
        headline: `${sym} strong quarter earnings beat estimates`,
        category: 'EARNINGS_BEAT',
        sentiment: 'BULLISH',
        isBearishWarning: false,
        source: 'NSE Filing',
        url: null,
        freshness: 'LIVE',
      });
    }
    return { rows, historyBySymbol, sidecarItems };
  };

  // 4a: Missing EMA200 history -> CONTEXT_ONLY (EMA200_COVERAGE_INSUFFICIENT)
  const noEma = buildPassingCohort({
    prefix: 'NOEMA',
    sector: 'Technology',
    inTop3: false,
    historyMode: 'NONE',
  });
  const resNoEma = evaluateCatalystShadowStrategies({
    asOfDate: '2026-12-20',
    logbookRows: noEma.rows,
    historyBySymbol: noEma.historyBySymbol,
    sidecarSnapshot: makeEmptySidecar(noEma.sidecarItems),
  });
  assert.equal(resNoEma.cohorts.EARNINGS_BEAT.status, 'CONTEXT_ONLY');
  assert.equal(resNoEma.cohorts.EARNINGS_BEAT.confidenceCapPct, 35);
  assert.ok(
    resNoEma.cohorts.EARNINGS_BEAT.gates.regimeAndSidecarGate.downgradeReasons.some((r) =>
      r.includes('EMA200_COVERAGE_INSUFFICIENT')
    )
  );

  // 4b: Single-regime only -> CONTEXT_ONLY (SINGLE_REGIME_OVERFIT)
  const bullOnly = buildPassingCohort({
    prefix: 'BULL',
    sector: 'Technology',
    inTop3: false,
    historyMode: 'BULL_ONLY',
  });
  const resBullOnly = evaluateCatalystShadowStrategies({
    asOfDate: '2026-12-20',
    logbookRows: bullOnly.rows,
    historyBySymbol: bullOnly.historyBySymbol,
    sidecarSnapshot: makeEmptySidecar(bullOnly.sidecarItems),
  });
  assert.equal(resBullOnly.cohorts.EARNINGS_BEAT.status, 'CONTEXT_ONLY');
  assert.ok(
    resBullOnly.cohorts.EARNINGS_BEAT.gates.regimeAndSidecarGate.downgradeReasons.some((r) =>
      r.includes('SINGLE_REGIME_OVERFIT')
    )
  );

  // 4c: Multi-regime clean cohort -> SHADOW_CANDIDATE (cap <= 50%, autoPromoteBlocked: true)
  const multi = buildPassingCohort({
    prefix: 'MULTI',
    sector: 'Capital Goods',
    inTop3: true,
    historyMode: 'MULTI_REGIME',
  });
  const resClean = evaluateCatalystShadowStrategies({
    asOfDate: '2026-12-20',
    logbookRows: multi.rows,
    historyBySymbol: multi.historyBySymbol,
    sidecarSnapshot: makeEmptySidecar(multi.sidecarItems),
    sectorRotationSidecar: makeSectorSidecar([
      { sector: 'Capital Goods', quadrant: 'LEADING', earlyWarning: 'NONE' },
    ]),
  });
  const cleanEb = resClean.cohorts.EARNINGS_BEAT;
  const cleanSec = resClean.cohorts.SECTOR_TAILWIND;
  assert.equal(cleanEb.status, 'SHADOW_CANDIDATE');
  assert.equal(cleanEb.confidenceCapPct, 50);
  assert.equal(cleanEb.autoPromoteBlocked, true);
  assert.equal(cleanEb.readOnly, true);
  assert.equal(cleanEb.affectsScannerScore, false);
  assert.equal(cleanEb.affectsSlFloor, false);
  assert.equal(cleanSec.status, 'SHADOW_CANDIDATE');

  // 4d: Multi-regime + BEARISH_WARNING sidecar warnings & BEARISH_CATALYST_CLUSTER -> downgraded to CONTEXT_ONLY
  const warningItems: CatalystSidecarSnapshot['items'] = [
    ...multi.sidecarItems,
    {
      id: 'warn-1',
      symbol: 'MULTI0',
      publishedAt: '2026-12-18',
      headline: 'SEBI investigation notice issued',
      category: 'BEARISH_WARNING',
      sentiment: 'BEARISH',
      isBearishWarning: true,
      source: 'Catalyst Bridge 3.1',
      url: null,
      freshness: 'LIVE',
    },
    {
      id: 'warn-2',
      symbol: 'MULTI1',
      publishedAt: '2026-12-19',
      headline: 'CFO resigns amid audit delay',
      category: 'BEARISH_WARNING',
      sentiment: 'BEARISH',
      isBearishWarning: true,
      source: 'Catalyst Bridge 3.1',
      url: null,
      freshness: 'LIVE',
    },
  ];
  const resSidecarWarn = evaluateCatalystShadowStrategies({
    asOfDate: '2026-12-20',
    logbookRows: multi.rows,
    historyBySymbol: multi.historyBySymbol,
    sidecarSnapshot: makeEmptySidecar(warningItems),
    sectorRotationSidecar: makeSectorSidecar([
      {
        sector: 'Capital Goods',
        quadrant: 'LEADING',
        earlyWarning: 'BEARISH_CATALYST_CLUSTER',
      },
    ]),
  });
  assert.equal(resSidecarWarn.cohorts.EARNINGS_BEAT.status, 'CONTEXT_ONLY');
  assert.equal(resSidecarWarn.cohorts.SECTOR_TAILWIND.status, 'CONTEXT_ONLY');
  assert.ok(
    resSidecarWarn.cohorts.EARNINGS_BEAT.gates.regimeAndSidecarGate.downgradeReasons.some((r) =>
      r.includes('BEARISH_WARNING_SIDECAR')
    )
  );
  assert.ok(
    resSidecarWarn.cohorts.SECTOR_TAILWIND.gates.regimeAndSidecarGate.downgradeReasons.some((r) =>
      r.includes('BEARISH_CATALYST_CLUSTER')
    )
  );
});

test('runSilentBrainCoordinator wires catalystShadowEvaluation AFTER sidecarSnap and sectorRotationSidecar into brain_brief.json', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-cat-shadow-'));
  try {
    const sampleInputs: BrainDeskInputs & { marketRegime: string } = {
      sessionDate: '2026-12-20',
      marketRegime: 'CAUTION_50_PCT',
      logbook: {
        summary: {
          windowSessions: 21,
          windowStartDate: '2026-11-20',
          windowEndDate: '2026-12-20',
          maxWaitSessions: 5,
          totalObservations21d: 1,
          uniqueSymbolsCount: 1,
          swingRadarCount: 1,
          t1Count: 1,
          t2Count: 0,
          strongPassCount: 1,
          observingCount: 0,
          triggeredCount: 1,
          missedExpiredCount: 0,
          invalidatedCount: 0,
          t1HitCount: 1,
          t2HitCount: 0,
          slHitCount: 0,
          openTriggeredCount: 0,
          triggeredWinRatePct: 100,
          avgTriggeredReturnPct: 12,
          sumTriggeredReturnPct: 12,
          estPortfolioReturnPct: 3,
          strongPassStats: {
            triggeredCount: 1,
            t1HitCount: 1,
            t2HitCount: 0,
            slHitCount: 0,
            triggeredWinRatePct: 100,
            avgTriggeredReturnPct: 12,
            estPortfolioReturnPct: 3,
          },
        },
        rows: [
          makeClosedRow({
            symbol: 'ALPHA',
            entryTriggerDate: '2026-12-10',
            t1HitDate: '2026-12-15',
            cumulativeReturnPct: 12,
          }),
        ],
      },
      footprint: null,
      fundamentals: [],
      bulkDeals: [],
      bulkDealsTotal: 0,
      fiiDiiDaily: null,
      liveSectorSnapshot: null,
      eodSectorSentiment: [],
      announcementsSnapshot: null,
    };

    const brief = await runSilentBrainCoordinator(
      { force: true, sendTelegram: false },
      {
        brainDir: tmpDir,
        apiKey: null,
        getSessionDate: () => '2026-12-20',
        catalystSidecarSnapshot: makeEmptySidecar([
          {
            id: 'sc-alpha',
            symbol: 'ALPHA',
            publishedAt: '2026-12-09',
            headline: 'ALPHA Q3 profit surges 40% beat',
            category: 'EARNINGS_BEAT',
            sentiment: 'BULLISH',
            isBearishWarning: false,
            source: 'NSE Filing',
            url: null,
            freshness: 'LIVE',
          },
        ]),
        loadInputs: async () => sampleInputs,
      }
    );

    assert.ok(brief.catalystShadowEvaluations);
    assert.ok(brief.catalystShadowEvaluation);
    assert.equal(brief.catalystShadowEvaluations.version, CATALYST_SHADOW_EVALUATOR_VERSION);
    assert.equal(brief.catalystShadowEvaluations.readOnly, true);
    assert.equal(brief.catalystShadowEvaluations.affectsScannerScore, false);
    assert.equal(brief.catalystShadowEvaluations.affectsSlFloor, false);
    assert.equal(brief.catalystShadowEvaluations.autoPromoteBlocked, true);
    assert.equal(
      brief.catalystShadowEvaluations.cohorts.EARNINGS_BEAT.gates.sampleGate.closedTradesCount,
      1
    );
    assert.equal(brief.catalystShadowEvaluations.cohorts.EARNINGS_BEAT.status, 'INSUFFICIENT_DATA');

    const reloaded = loadCachedBrainBrief(tmpDir);
    assert.ok(reloaded.catalystShadowEvaluations);
    assert.equal(
      reloaded.catalystShadowEvaluations.cohorts.EARNINGS_BEAT.gates.sampleGate.closedTradesCount,
      1
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
