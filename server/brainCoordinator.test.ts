import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  BulkBlockDealItem,
  FundamentalProfile,
  RadarLogbookEntry,
  RadarLogbookResponse,
} from '../src/types/trading.ts';
import {
  computeSignedBulkDealValueCr,
  evaluateHypothesisOutcome,
  runInstitutionalDesk,
  runRadarLogbookDesk,
  runSectorWatchDesk,
  runStrategyDiscoveryDesk,
  runVolatilityBreakoutDesk,
  loadRadarLogbookDesk,
  loadSectorWatchDesk,
  STRATEGY_DISCOVERY_RULES_VERSION,
  type BrainDeskInputs,
} from './brainDepartments.ts';
import { isBrainMacroCacheFresh, loadCachedBrainBrief, normalizeBrainForecastSymbols, runSilentBrainCoordinator, validateGeminiBriefNumericClaims } from './brainCoordinator.ts';
import type { AgentBrainForecastContext } from './agentBrainForecastContext.ts';
import { isBrainWatchSuccessful } from './brainWatchStatus.ts';
import {
  resetTelegramAlertsDedupForTesting,
  sendBrainDailyDigestTelegramAlert,
} from './telegramAlerts.ts';
import { createExpressApp } from '../server.ts';
import { buildBrainMemoryLine } from '../src/components/BrainMemoryBadge.tsx';

import {
  computeCandleClv,
  computeInstShareholdingDelta,
  computeNetBulkValueCrAsOfDate,
  computeOhlcRangeRatio10to40,
  resolveVerifiedSectorLabel,
  type MinimalOhlcBar,
} from './pitAuditHelpers.ts';

function isoDayOffset(startIso: string, days: number): string {
  return new Date(Date.parse(`${startIso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

function makeLogbookRow(overrides: Partial<RadarLogbookEntry>): RadarLogbookEntry {
  return {
    campaignId: 'cmp-1',
    campaignNumber: 1,
    isLatestCampaign: true,
    symbol: 'INFY',
    companyName: 'Infosys Ltd',
    sector: 'Technology',
    marketCapCr: 650000,
    marketCapCategory: 'LARGE_CAP',
    radarDetectedDate: '2026-12-10',
    latestSeenDate: '2026-12-18',
    daysSeenIn21D: 3,
    datesSeenIn21D: ['2026-12-10', '2026-12-15', '2026-12-18'],
    swingTier: 'TIER_1_READY',
    inSwingRadar: true,
    sourceBadge: 'SWING_RADAR',
    swingRadarStance: 'BUY_IN_ZONE',
    swingRadarConfidence: 84,
    fundamentalStatus: 'STRONG_PASS',
    fundamentalSummary: '7/7 PASS',
    initialActionLabel: 'WAIT_PULLBACK',
    entrySetupType: 'CONSOLIDATION_BREAKOUT',
    setupTitle: 'Consolidation Breakout',
    plannedEntryZone: { low: 1500, high: 1520 },
    detectClosePrice: 1540,
    latestClosePrice: 1490,
    stopLoss: 1460,
    target1: 1620,
    target2: 1700,
    riskRewardRatio: 2.0,
    observationState: 'ENTRY_TRIGGERED',
    waitWindowSessions: 5,
    sessionsElapsedSinceDetect: 4,
    sessionsWaitedForEntry: 2,
    entryTriggerDate: '2026-12-18',
    entryTriggerPrice: 1510,
    dailyReturnPct: -1.2,
    cumulativeReturnPct: -3.3,
    profitLossPerShareInr: -50,
    profitLossStatus: 'LOSS',
    t1Hit: false,
    t1HitDate: null,
    t2Hit: false,
    t2HitDate: null,
    slHit: true,
    slHitDate: '2026-12-18',
    outcomeBadge: 'SL_HIT',
    delivPer: 58,
    rvol: 1.6,
    avgTurnover20DCr: 120,
    ema21: 1512,
    ema44: 1495,
    stateReason: 'Stop-loss triggered',
    ...overrides,
  };
}

function makeLogbook(rows: RadarLogbookEntry[], endDate = '2026-12-18'): RadarLogbookResponse {
  return {
    summary: {
      windowSessions: 21,
      windowStartDate: '2026-11-20',
      windowEndDate: endDate,
      maxWaitSessions: 5,
      totalObservations21d: rows.length,
      uniqueSymbolsCount: new Set(rows.map((r) => r.symbol)).size,
      swingRadarCount: rows.length,
      t1Count: rows.length,
      t2Count: 0,
      strongPassCount: rows.length,
      observingCount: rows.filter((r) => r.observationState === 'OBSERVING').length,
      triggeredCount: rows.filter((r) => r.observationState === 'ENTRY_TRIGGERED').length,
      missedExpiredCount: rows.filter((r) => r.observationState === 'MISSED_EXPIRED').length,
      invalidatedCount: rows.filter((r) => r.observationState === 'INVALIDATED').length,
      t1HitCount: rows.filter((r) => r.t1Hit).length,
      t2HitCount: rows.filter((r) => r.t2Hit).length,
      slHitCount: rows.filter((r) => r.slHit).length,
      openTriggeredCount: 0,
      triggeredWinRatePct: null,
      avgTriggeredReturnPct: null,
      sumTriggeredReturnPct: null,
      estPortfolioReturnPct: null,
      strongPassStats: {
        triggeredCount: 0,
        t1HitCount: 0,
        t2HitCount: 0,
        slHitCount: 0,
        triggeredWinRatePct: null,
        avgTriggeredReturnPct: null,
        estPortfolioReturnPct: null,
      },
    },
    rows,
  };
}

function makeForecastContext(probabilityPct: number, symbols: string[] = ['SYM1']): AgentBrainForecastContext {
  return {
    schemaVersion: 1,
    status: 'AVAILABLE',
    generatedAtUtc: new Date().toISOString(),
    asOfCutoffUtc: new Date().toISOString(),
    requestedSymbols: symbols,
    forecasts: [{
      forecastId: 'fc-sym1-h1',
      symbol: symbols[0] ?? 'SYM1',
      horizon: 1,
      target: 'CLOSE_ABOVE_BASELINE',
      probabilityPct,
      confidenceInterval95Pct: { lowerPct: 45, upperPct: 75 },
      effectiveSampleSize: 42,
      sampleCount: 80,
      distinctSymbolCount: 24,
      sampleQuality: 'PROVISIONAL',
      modelId: 'historical-analogue-v1',
      modelVersion: '1',
      issuedAtUtc: new Date().toISOString(),
      asOfSessionDate: '2026-12-18',
      trainingDataCutoffDate: '2026-12-18',
      trainingDatasetHash: 'test-hash',
      lifecycle: 'ISSUED',
      resolvedOutcome: null,
      resolvedAtUtc: null,
      exitSessionDate: null,
      evidenceRefs: [],
      limitations: ['Experimental price-only estimate.'],
      counterEvidence: ['Recent volatility is elevated.'],
      invalidationConditions: ['Invalid EQ price history.'],
    }],
    calibration: [{
      horizon: 1,
      modelId: 'historical-analogue-v1',
      modelVersion: '1',
      resolvedCount: 40,
      distinctSymbolCount: 20,
      independentResolvedCount: 36,
      overlappingForecastCount: 4,
      expectedCalibrationErrorPct: 8.5,
      brierScore: 0.21,
      sampleQuality: 'PROVISIONAL',
      overlappingWindowCorrelationWarning: true,
      bins: [],
    }],
    truncated: false,
    limitations: ['Not a trade signal.'],
  };
}

function makeSampleInputs(sessionDate = '2026-12-18'): BrainDeskInputs & { marketRegime: string } {
  const rows = [
    makeLogbookRow({ symbol: 'SYM1', entrySetupType: 'CONSOLIDATION_BREAKOUT', slHit: true, outcomeBadge: 'SL_HIT' }),
    makeLogbookRow({ symbol: 'SYM2', entrySetupType: 'CONSOLIDATION_BREAKOUT', observationState: 'INVALIDATED', slHit: false, outcomeBadge: 'INVALIDATED', cumulativeReturnPct: null }),
    makeLogbookRow({ symbol: 'SYM3', entrySetupType: 'CONSOLIDATION_BREAKOUT', slHit: false, t1Hit: true, profitLossStatus: 'PROFIT', cumulativeReturnPct: 6.5, outcomeBadge: 'T1_HIT' }),
  ];
  return {
    sessionDate,
    marketRegime: 'CAUTION_SELECTIVE',
    logbook: makeLogbook(rows, sessionDate),
    footprint: {
      asOfDate: sessionDate,
      totalAnalyzed: 50,
      rejectedCount: 48,
      earlyAccumulationCount: 6,
      confirmedSwingCount: 4,
      distributionTrapCount: 12,
      selectionStatusMessage: 'Selected 2',
      selectedFinalCandidates: [],
      records: [],
    },
    fundamentals: [
      { source: 'NSE XBRL' } as FundamentalProfile,
      { source: 'Screener.in (Secondary)' } as FundamentalProfile,
    ],
    bulkDeals: [
      {
        exchange: 'NSE',
        dealType: 'BLOCK',
        date: '2026-12-17',
        symbol: 'RELIANCE',
        clientName: 'FUND A',
        buySell: 'SELL',
        quantity: 1000000,
        tradePrice: 2800,
        valueCr: 280,
        verificationStatus: 'VERIFIED',
      },
    ],
    fiiDiiDaily: {
      status: 'BOTH_SELLERS_STOP',
      fiiNetCr: -1200,
      diiNetCr: -350,
    },
    liveSectorSnapshot: null,
    eodSectorSentiment: [
      {
        sector: 'Energy',
        stockCount: 10,
        breadthPct: 40,
        avgDeliveryPct: 52,
        avgChangePct: -1.1,
        regime: 'BEARISH',
      } as unknown as BrainDeskInputs['eodSectorSentiment'][number],
    ],
    announcementsSnapshot: null,
  };
}

test('Brain desks enforce lastProcessedSessionDate idempotency without double-counting', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-idemp-'));
  try {
    const inputs = makeSampleInputs('2026-12-18');
    const r1 = runRadarLogbookDesk({ sessionDate: inputs.sessionDate, logbook: inputs.logbook, brainDir: tmpDir });
    const r2 = runRadarLogbookDesk({ sessionDate: inputs.sessionDate, logbook: inputs.logbook, brainDir: tmpDir });
    assert.equal(r1.skippedAsDuplicate, false);
    assert.equal(r2.skippedAsDuplicate, true);
    assert.equal(r2.snapshot.sessionsProcessed, 1);
    assert.equal(r2.snapshot.rollingHistory.length, 1);

    const i1 = runInstitutionalDesk({
      sessionDate: inputs.sessionDate,
      footprint: inputs.footprint,
      fundamentals: inputs.fundamentals,
      bulkDeals: inputs.bulkDeals,
      fiiDiiDaily: inputs.fiiDiiDaily,
      fiiDiiFetchedAtUtc: '2026-12-18T09:30:00.000Z',
      brainDir: tmpDir,
    });
    const i2 = runInstitutionalDesk({
      sessionDate: inputs.sessionDate,
      footprint: inputs.footprint,
      fundamentals: inputs.fundamentals,
      bulkDeals: inputs.bulkDeals,
      fiiDiiDaily: inputs.fiiDiiDaily,
      brainDir: tmpDir,
    });
    assert.equal(i1.skippedAsDuplicate, false);
    assert.equal(i2.skippedAsDuplicate, true);
    assert.equal(i2.snapshot.sessionsProcessed, 1);
    assert.match(i1.snapshot.bulkDealProvenance, /30D Bulk\/Block: 1 fetched; 1 verified; 0 unverified/);
    assert.equal(i1.snapshot.fiiDiiFetchedAtUtc, '2026-12-18T09:30:00.000Z');

    const v1 = runVolatilityBreakoutDesk({ sessionDate: inputs.sessionDate, logbook: inputs.logbook, brainDir: tmpDir });
    const v2 = runVolatilityBreakoutDesk({ sessionDate: inputs.sessionDate, logbook: inputs.logbook, brainDir: tmpDir });
    assert.equal(v1.skippedAsDuplicate, false);
    assert.equal(v2.skippedAsDuplicate, true);
    assert.equal(v2.snapshot.sessionsProcessed, 1);

    const s1 = runSectorWatchDesk({
      sessionDate: inputs.sessionDate,
      liveSectorSnapshot: null,
      eodSectorSentiment: inputs.eodSectorSentiment,
      announcementsSnapshot: null,
      brainDir: tmpDir,
    });
    const s2 = runSectorWatchDesk({
      sessionDate: inputs.sessionDate,
      liveSectorSnapshot: null,
      eodSectorSentiment: inputs.eodSectorSentiment,
      announcementsSnapshot: null,
      brainDir: tmpDir,
    });
    assert.equal(s1.skippedAsDuplicate, false);
    assert.equal(s2.skippedAsDuplicate, true);
    assert.equal(s2.snapshot.sessionsProcessed, 1);

    // Next session date must advance cleanly
    const r3 = runRadarLogbookDesk({ sessionDate: '2026-12-21', logbook: makeLogbook([], '2026-12-21'), brainDir: tmpDir });
    assert.equal(r3.skippedAsDuplicate, false);
    assert.equal(r3.snapshot.sessionsProcessed, 2);
    assert.equal(r3.snapshot.rollingHistory.length, 2);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('volatilityBreakoutDesk flags failure spikes accurately and preserves null/UNAVAILABLE when sparse', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-fail-'));
  try {
    const inputs = makeSampleInputs('2026-12-18');
    const spiked = runVolatilityBreakoutDesk({
      sessionDate: inputs.sessionDate,
      logbook: inputs.logbook,
      brainDir: tmpDir,
    });
    assert.equal(spiked.snapshot.breakoutFailureSpike, true);
    assert.equal(spiked.snapshot.overallFailureRatePct, 66.7);
    assert.equal(spiked.snapshot.overallHoldRatePct, 33.3);
    assert.ok(spiked.snapshot.failureWatch.some((msg) => msg.includes('CONSOLIDATION_BREAKOUT')));
    assert.equal(spiked.snapshot.setupPatterns.RETEST_ENTRY.failureRatePct, null);
    assert.equal(spiked.snapshot.setupPatterns.RETEST_ENTRY.holdRatePct, null);

    // Sparse empty day stays strictly null (zero fabrication)
    const sparse = runVolatilityBreakoutDesk({
      sessionDate: '2026-12-21',
      logbook: makeLogbook([], '2026-12-21'),
      brainDir: tmpDir,
    });
    assert.equal(sparse.snapshot.overallFailureRatePct, null);
    assert.equal(sparse.snapshot.overallHoldRatePct, null);
    assert.equal(sparse.snapshot.breakoutFailureSpike, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('brainCoordinator falls back safely when GEMINI_API_KEY and Telegram env vars are unset and deduplicates digests', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-coord-'));
  const origToken = process.env.TELEGRAM_BOT_TOKEN;
  const origChat = process.env.TELEGRAM_CHAT_ID;
  delete process.env.TELEGRAM_BOT_TOKEN;
  delete process.env.TELEGRAM_CHAT_ID;

  try {
    let telegramCalls = 0;
    const first = await runSilentBrainCoordinator(
      { force: false, sendTelegram: true },
      {
        brainDir: tmpDir,
        apiKey: '',
        loadInputs: async () => makeSampleInputs('2026-12-18'),
        telegramSender: async () => {
          telegramCalls += 1;
          return true;
        },
      }
    );

    assert.equal(first.synthesisMode, 'DETERMINISTIC_FALLBACK');
    assert.equal(first.hasGeminiKey, false);
    assert.equal(first.lastProcessedSessionDate, '2026-12-18');
    assert.equal(first.telegramDigestSent, true);
    assert.equal(first.lastTelegramDigestSessionDate, '2026-12-18');
    assert.equal(telegramCalls, 1);
    assert.ok(first.anomalies.some((a) => a.title === 'Breakout Failure Spike'));
    assert.match(first.executiveBrief, /UNAVAILABLE/);

    // Repeat run on same sessionDate must be completely idempotent (no second Telegram digest)
    const second = await runSilentBrainCoordinator(
      { force: false, sendTelegram: true },
      {
        brainDir: tmpDir,
        apiKey: '',
        loadInputs: async () => makeSampleInputs('2026-12-18'),
        telegramSender: async () => {
          telegramCalls += 1;
          return true;
        },
      }
    );
    assert.equal(telegramCalls, 1);
    assert.equal(second.departments.radarLogbookDesk?.sessionsProcessed, 1);

    const cached = loadCachedBrainBrief(tmpDir);
    assert.equal(cached.lastProcessedSessionDate, '2026-12-18');
    assert.equal(cached.anomalies.length, first.anomalies.length);
  } finally {
    if (origToken !== undefined) process.env.TELEGRAM_BOT_TOKEN = origToken;
    if (origChat !== undefined) process.env.TELEGRAM_CHAT_ID = origChat;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});


test('morning and EOD Brain cycles are independently processed and Telegram-deduplicated for the same session', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-cycle-id-'));
  try {
    const sentCycles: string[] = [];
    const deps = {
      brainDir: tmpDir,
      apiKey: '',
      loadInputs: async () => makeSampleInputs('2026-12-18'),
      telegramSender: async (payload: { cycleType?: string }) => {
        sentCycles.push(payload.cycleType ?? 'EOD');
        return true;
      },
    };
    const morning = await runSilentBrainCoordinator({ cycleType: 'MORNING', sendTelegram: true }, deps);
    const eod = await runSilentBrainCoordinator({ cycleType: 'EOD', sendTelegram: true }, deps);
    const duplicateEod = await runSilentBrainCoordinator({ cycleType: 'EOD', sendTelegram: true }, deps);
    assert.deepEqual(sentCycles, ['MORNING', 'EOD']);
    assert.ok(morning.completedCycleKeys?.includes('2026-12-18|MORNING'));
    assert.ok(eod.completedCycleKeys?.includes('2026-12-18|EOD'));
    assert.ok(eod.telegramDigestCycleKeys?.includes('2026-12-18|MORNING'));
    assert.ok(eod.telegramDigestCycleKeys?.includes('2026-12-18|EOD'));
    assert.deepEqual(duplicateEod.telegramDigestCycleKeys, eod.telegramDigestCycleKeys);
    assert.equal(eod.departments.radarLogbookDesk?.sessionsProcessed, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('EOD then morning on the same session retain independent persisted cycle reports', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-cycle-order-'));
  try {
    const sent: string[] = [];
    const deps = {
      brainDir: tmpDir,
      apiKey: '',
      loadInputs: async () => makeSampleInputs('2026-12-18'),
      telegramSender: async (payload: { cycleType?: string }) => { sent.push(payload.cycleType ?? 'EOD'); return true; },
    };
    const eod = await runSilentBrainCoordinator({ cycleType: 'EOD', sendTelegram: true }, deps);
    const morning = await runSilentBrainCoordinator({ cycleType: 'MORNING', sendTelegram: true }, deps);
    const duplicateMorning = await runSilentBrainCoordinator({ cycleType: 'MORNING', sendTelegram: true }, deps);
    assert.deepEqual(sent, ['EOD', 'MORNING']);
    assert.ok(eod.cycleReports?.some((r) => r.sessionDate === '2026-12-18' && r.cycleType === 'EOD'));
    assert.ok(morning.cycleReports?.some((r) => r.sessionDate === '2026-12-18' && r.cycleType === 'MORNING'));
    assert.equal(morning.cycleReports?.filter((r) => r.sessionDate === '2026-12-18').length, 2);
    assert.equal(duplicateMorning.cycleReports?.filter((r) => r.sessionDate === '2026-12-18').length, 2);
    assert.equal(morning.departments.radarLogbookDesk?.sessionsProcessed, 1);
  } finally { fs.rmSync(tmpDir, { recursive: true, force: true }); }
});


test('six-hour risk refresh does not claim or persist a MORNING/EOD report cycle', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-risk-refresh-cycle-'));
  try {
    const refreshed = await runSilentBrainCoordinator(
      { refreshRiskWatch: true, sendTelegram: false },
      { brainDir: tmpDir, apiKey: '', loadInputs: async () => makeSampleInputs('2026-12-18') },
    );
    assert.deepEqual(refreshed.completedCycleKeys, []);
    assert.deepEqual(refreshed.telegramDigestCycleKeys, []);
    assert.deepEqual(refreshed.cycleReports, []);
    assert.equal(refreshed.lastProcessedCycleKey, null);
  } finally { fs.rmSync(tmpDir, { recursive: true, force: true }); }
});


test('six-hour refresh preserves the existing daily digest delivery marker', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-risk-refresh-digest-'));
  try {
    const deps = {
      brainDir: tmpDir,
      apiKey: '',
      loadInputs: async () => makeSampleInputs('2026-12-18'),
      telegramSender: async () => true,
    };
    const daily = await runSilentBrainCoordinator({ cycleType: 'EOD', sendTelegram: true }, deps);
    const refreshed = await runSilentBrainCoordinator({ refreshRiskWatch: true, sendTelegram: false }, deps);
    assert.equal(daily.telegramDigestSent, true);
    assert.equal(refreshed.telegramDigestSent, true);
    assert.deepEqual(refreshed.telegramDigestCycleKeys, daily.telegramDigestCycleKeys);
    assert.deepEqual(refreshed.cycleReports, daily.cycleReports);
  } finally { fs.rmSync(tmpDir, { recursive: true, force: true }); }
});

test('server.ts has live runtime callers wired for brainCoordinator (zero dead code)', () => {
  const serverSrc = fs.readFileSync(path.join(process.cwd(), 'server.ts'), 'utf-8');
  assert.match(serverSrc, /import\s+\{\s*loadCachedBrainBrief,\s*runSilentBrainCoordinator\s*\}\s+from\s+'\.\/server\/brainCoordinator\.ts'/);
  assert.match(serverSrc, /app\.get\('\/api\/brain\/brief'/);
  assert.match(serverSrc, /app\.post\(\s*'\/api\/brain\/run'/);
  assert.match(serverSrc, /runSilentBrainCoordinator\(\{\s*force:\s*true,\s*sendTelegram:\s*true/);
  assert.match(serverSrc, /Silent Brain coordinator failed/);
});

test('volatilityBreakoutDesk uses hard-resolved denominator matching setupPatterns and tracks openMtmLossCount separately', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-hard-res-'));
  try {
    const rows = [
      makeLogbookRow({ symbol: 'WIN1', entrySetupType: 'RETEST_ENTRY', t1Hit: true, slHit: false, profitLossStatus: 'PROFIT', cumulativeReturnPct: 5.2 }),
      makeLogbookRow({ symbol: 'SL1', entrySetupType: 'RETEST_ENTRY', t1Hit: false, slHit: true, profitLossStatus: 'LOSS', cumulativeReturnPct: -3.1 }),
      makeLogbookRow({ symbol: 'OPEN_LOSS', entrySetupType: 'RETEST_ENTRY', t1Hit: false, t2Hit: false, slHit: false, profitLossStatus: 'LOSS', cumulativeReturnPct: -1.4 }),
      makeLogbookRow({ symbol: 'BREAKEVEN', entrySetupType: 'PULLBACK_ENTRY', t1Hit: false, t2Hit: false, slHit: false, profitLossStatus: 'BREAKEVEN', cumulativeReturnPct: 0 }),
      makeLogbookRow({ symbol: 'OPEN_GAIN', entrySetupType: 'PULLBACK_ENTRY', t1Hit: false, t2Hit: false, slHit: false, profitLossStatus: 'PROFIT', cumulativeReturnPct: 1.5 }),
      makeLogbookRow({ symbol: 'INV1', entrySetupType: 'PULLBACK_ENTRY', observationState: 'INVALIDATED', t1Hit: false, slHit: false, cumulativeReturnPct: null }),
    ];

    const res = runVolatilityBreakoutDesk({
      sessionDate: '2026-12-18',
      logbook: makeLogbook(rows, '2026-12-18'),
      brainDir: tmpDir,
    });

    const patterns = Object.values(res.snapshot.setupPatterns);
    const sumHold = patterns.reduce((acc, p) => acc + p.holdingCount, 0);
    const sumFail = patterns.reduce((acc, p) => acc + p.slHitCount + p.invalidatedCount, 0);
    const sumResolved = sumHold + sumFail;

    assert.equal(sumHold, 1);
    assert.equal(sumFail, 2);
    assert.equal(sumResolved, 3);
    assert.equal(res.snapshot.openMtmLossCount, 1);
    assert.equal(res.snapshot.setupPatterns.RETEST_ENTRY.openMtmLossCount, 1);
    assert.equal(res.snapshot.setupPatterns.PULLBACK_ENTRY.holdingCount, 0);
    assert.equal(res.snapshot.overallHoldRatePct, 33.3);
    assert.equal(res.snapshot.overallFailureRatePct, 66.7);
    assert.match(res.snapshot.findings[0], /3 hard-resolved setups/);
    assert.match(res.snapshot.findings[0], /open MTM loss: 1/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('computeSignedBulkDealValueCr rejects unverified or undated bulk deals', () => {
  const base = { exchange: 'NSE', dealType: 'BULK', date: '2026-12-18', symbol: 'INFY', clientName: 'FUND', buySell: 'BUY', quantity: 1000, tradePrice: 100, valueCr: 10 };
  assert.equal(computeSignedBulkDealValueCr({ ...base, verificationStatus: 'UNVERIFIED' } as unknown as BulkBlockDealItem), null);
  assert.equal(computeSignedBulkDealValueCr({ ...base, date: '', verificationStatus: 'VERIFIED' } as unknown as BulkBlockDealItem), null);
  assert.equal(computeSignedBulkDealValueCr({ ...base, exchange: 'UNKNOWN', verificationStatus: 'VERIFIED' } as unknown as BulkBlockDealItem), null);
});

test('Institutional Desk rejects invalid or future FII/DII cache timestamps', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-inst-fii-date-'));
  try {
    const base = { sessionDate: '2026-12-18', footprint: null, fundamentals: [], bulkDeals: [], fiiDiiDaily: null, brainDir: tmpDir };
    assert.equal(runInstitutionalDesk({ ...base, fiiDiiFetchedAtUtc: 'not-a-date', force: true }).snapshot.fiiDiiFetchedAtUtc, null);
    assert.equal(runInstitutionalDesk({ ...base, fiiDiiFetchedAtUtc: '2099-01-01T00:00:00.000Z', force: true }).snapshot.fiiDiiFetchedAtUtc, null);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('institutionalDesk excludes unverified, missing-date and future deals from signed verified totals', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-inst-verified-'));
  try {
    const deals = [
      { exchange: 'NSE', dealType: 'BULK', date: '2026-12-17', symbol: 'GOOD', clientName: 'A', buySell: 'BUY', quantity: 1_000_000, tradePrice: 100, valueCr: 10, verificationStatus: 'VERIFIED' },
      { exchange: 'NSE', dealType: 'BULK', date: '2026-12-17', symbol: 'UNVERIFIED', clientName: 'B', buySell: 'SELL', quantity: 1000, tradePrice: 100, valueCr: 100, verificationStatus: 'UNVERIFIED' },
      { exchange: 'BSE', dealType: 'BLOCK', date: '', symbol: 'NODATE', clientName: 'C', buySell: 'SELL', quantity: 1000, tradePrice: 100, valueCr: 200, verificationStatus: 'VERIFIED' },
      { exchange: 'NSE', dealType: 'BULK', date: '2026-12-19', symbol: 'FUTURE', clientName: 'D', buySell: 'BUY', quantity: 1000, tradePrice: 100, valueCr: 50, verificationStatus: 'VERIFIED' },
    ] as unknown as BrainDeskInputs['bulkDeals'];
    const result = runInstitutionalDesk({ sessionDate: '2026-12-18', footprint: null, fundamentals: [], bulkDeals: deals, fiiDiiDaily: null, brainDir: tmpDir });
    assert.equal(result.snapshot.bulkDealCount30d, 4);
    assert.equal(result.snapshot.bulkDealVerifiedCount30d, 1);
    assert.equal(result.snapshot.bulkDealUnverifiedCount30d, 3);
    assert.equal(result.snapshot.bulkBuyValueCr, 10);
    assert.equal(result.snapshot.bulkSellValueCr, 0);
    assert.equal(result.snapshot.latestBulkDealDate, '2026-12-17');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('institutionalDesk preserves null when footprint is unavailable and flags truncated bulk deals', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-inst-null-'));
  try {
    const inputs = makeSampleInputs('2026-12-18');
    const res = runInstitutionalDesk({
      sessionDate: '2026-12-18',
      footprint: null,
      fundamentals: inputs.fundamentals,
      bulkDeals: inputs.bulkDeals,
      bulkDealsTotal: 3737,
      fiiDiiDaily: inputs.fiiDiiDaily,
      brainDir: tmpDir,
    });

    assert.equal(res.snapshot.footprintTotalAnalyzed, null);
    assert.equal(res.snapshot.earlyAccumulationCount, null);
    assert.equal(res.snapshot.confirmedSwingCount, null);
    assert.equal(res.snapshot.distributionTrapCount, null);
    assert.equal(res.snapshot.selectedFinalCount, null);
    assert.equal(res.snapshot.bulkDealCount30d, 1);
    assert.equal(res.snapshot.bulkDealTotal30d, 3737);
    assert.equal(res.snapshot.bulkDealIsTruncated, true);
    assert.match(res.snapshot.findings[1], /1\/3737 deal\(s\) \(truncated; verified 1, unverified 0\)/);
    assert.match(res.snapshot.findings[2], /UNAVAILABLE/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('sectorWatchDesk counts RSS risk as news, not as verified exchange filings', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-sec-rss-risk-'));
  try {
    const items = [
      { id: 'nse-1', symbol: 'INFY', companyName: 'Infosys', headline: 'NSE verified risk notice', category: 'RISK_ALERT', sentiment: 'NEGATIVE', source: 'NSE_FILING', exchange: 'NSE', verified: true, publishedAtUtc: '2026-12-18T10:00:00.000Z' },
      { id: 'rss-1', symbol: 'TCS', companyName: 'TCS', headline: 'RSS reported risk headline', category: 'RISK_ALERT', sentiment: 'NEGATIVE', source: 'RSS_NEWS', exchange: 'NEWS', verified: false, publishedAtUtc: '2026-12-18T10:00:00.000Z' },
    ];
    const result = runSectorWatchDesk({ sessionDate: '2026-12-18', liveSectorSnapshot: null, eodSectorSentiment: [], announcementsSnapshot: { items } as unknown as BrainDeskInputs['announcementsSnapshot'], brainDir: tmpDir });
    const line = result.snapshot.findings.find((value) => value.includes('Announcement/news risk watch')) ?? '';
    assert.match(line, /2 item\(s\) tracked/);
    assert.match(line, /1 verified exchange filings, 1 unverified RSS\/news items/);
    assert.doesNotMatch(line, /2 negative\/risk alert filing/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('sectorWatchDesk excludes announcements when the PIT as-of date is unavailable', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-sec-no-asof-'));
  try {
    const res = runSectorWatchDesk({
      sessionDate: '',
      liveSectorSnapshot: null,
      eodSectorSentiment: [],
      announcementsSnapshot: { items: [{ symbol: 'FUTURE', companyName: 'Future Co', headline: 'Future risk item', category: 'RISK_ALERT', sentiment: 'NEGATIVE', exchange: 'NSE', publishedAtUtc: '2026-12-24T10:00:00.000Z' }] } as unknown as BrainDeskInputs['announcementsSnapshot'],
      brainDir: tmpDir,
    });
    assert.equal(res.snapshot.announcementRiskCount, 0);
    assert.equal(res.snapshot.announcementRedFlags.length, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});


test('sectorWatchDesk distinguishes unavailable announcement coverage from a verified zero', () => {
  const unavailableDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-sec-unavailable-'));
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-sec-empty-'));
  const legacyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-sec-legacy-'));
  try {
    const unavailable = runSectorWatchDesk({
      sessionDate: '2026-12-18',
      liveSectorSnapshot: null,
      eodSectorSentiment: [],
      announcementsSnapshot: null,
      brainDir: unavailableDir,
    });
    assert.equal(unavailable.snapshot.announcementCoverageStatus, 'UNAVAILABLE');
    assert.equal(unavailable.snapshot.announcementRiskCount, 0);
    assert.match(unavailable.snapshot.findings[2], /UNAVAILABLE/);
    assert.doesNotMatch(unavailable.snapshot.findings[2], /0 item\(s\) tracked/);

    const empty = runSectorWatchDesk({
      sessionDate: '2026-12-18',
      liveSectorSnapshot: null,
      eodSectorSentiment: [],
      announcementsSnapshot: { items: [] } as unknown as BrainDeskInputs['announcementsSnapshot'],
      brainDir: emptyDir,
    });
    assert.equal(empty.snapshot.announcementCoverageStatus, 'AVAILABLE');
    assert.match(empty.snapshot.findings[2], /0 item\(s\) tracked/);

    fs.mkdirSync(legacyDir, { recursive: true });
    fs.writeFileSync(path.join(legacyDir, 'sector_watch_desk.json'), JSON.stringify({
      department: 'sectorWatchDesk',
      lastProcessedSessionDate: '2026-12-18',
      lastUpdatedUtc: '2026-12-18T12:00:00.000Z',
      sessionsProcessed: 1,
      feedSource: 'UNAVAILABLE',
      feedAsOf: null,
      heavyweightDampedCount: 0,
      dampedSectors: [],
      topSectors: [],
      laggingSectors: [],
      announcementRiskCount: 0,
      announcementRedFlags: [],
      findings: [],
      rollingHistory: [],
    }));
    assert.equal(loadSectorWatchDesk(legacyDir)?.announcementCoverageStatus, 'UNKNOWN');
  } finally {
    fs.rmSync(unavailableDir, { recursive: true, force: true });
    fs.rmSync(emptyDir, { recursive: true, force: true });
    fs.rmSync(legacyDir, { recursive: true, force: true });
  }
});

test('sectorWatchDesk computes announcementRiskCount from full filtered matches before slicing to 6', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-sec-count-'));
  try {
    const riskItems = Array.from({ length: 13 }, (_, idx) => ({
      symbol: `SYM${idx + 1}`,
      companyName: `Company ${idx + 1}`,
      headline: `Risk filing ${idx + 1}`,
      category: 'RISK_ALERT' as const,
      sentiment: 'NEGATIVE' as const,
      exchange: 'NSE' as const,
      publishedAtUtc: '2026-12-18T12:00:00.000Z',
      source: 'NSE_FILING' as const,
      verified: true,
    }));
    const res = runSectorWatchDesk({
      sessionDate: '2026-12-18',
      liveSectorSnapshot: null,
      eodSectorSentiment: [],
      announcementsSnapshot: {
        items: riskItems,
      } as unknown as BrainDeskInputs['announcementsSnapshot'],
      brainDir: tmpDir,
    });

    assert.equal(res.snapshot.announcementRiskCount, 13);
    assert.equal(res.snapshot.announcementRedFlags.length, 6);
    assert.match(res.snapshot.findings[2], /13 item\(s\) tracked \(13 verified exchange filings, 0 unverified RSS\/news items\)/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('sendBrainDailyDigestTelegramAlert sends escaped HTML parse_mode with Hindi headings and no duplicate mood header', async () => {
  resetTelegramAlertsDedupForTesting();
  const origToken = process.env.TELEGRAM_BOT_TOKEN;
  const origChat = process.env.TELEGRAM_CHAT_ID;
  const origFetch = globalThis.fetch;
  process.env.TELEGRAM_BOT_TOKEN = 'test-token';
  process.env.TELEGRAM_CHAT_ID = '12345';

  const sentBodies: Array<Record<string, unknown>> = [];
  globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    sentBodies.push(JSON.parse(String(init?.body || '{}')) as Record<string, unknown>);
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as typeof fetch;

  try {
    const ok = await sendBrainDailyDigestTelegramAlert({
      sessionDate: '2026-12-18',
      marketRegime: 'CAUTION_50_PCT',
      summaryText: 'Regime CAUTION_50_PCT | feedSource EOD_FALLBACK | OBSERVING -> ENTRY_TRIGGERED',
      anomalyCount: 2,
      catalystSidecar: {
        version: 'catalyst-bridge-3.1',
        freshness: 'FRESH',
        itemsCount: 12,
        warningsCount: 2,
        readOnly: true,
        affectsScannerScore: false,
        affectsSlFloor: false,
      },
      footprintSummary: {
        selectedCount: 1,
        maxPositions: 4,
        allocatedCapitalInr: 24500,
        cashRemainingInr: 75500,
      },
      ipoSummary: {
        verifiedCount: 14,
        liquidDeliveryABCount: 3,
      },
    });
    assert.equal(ok, true);
    assert.equal(sentBodies.length, 1);
    const body = sentBodies[0];
    assert.equal(body.parse_mode, 'HTML');
    const txt = String(body.text);
    assert.match(txt, /<b>🧠 EOD AI ब्रेन ब्रीफ़ \| 2026-12-18<\/b>/);
    assert.match(txt, /सावधान \(अधिकतम 50% सीमा\)/);
    assert.match(txt, /CAUTION_50_PCT/);
    assert.match(txt, /EOD_FALLBACK/);
    assert.match(txt, /OBSERVING -&gt; ENTRY_TRIGGERED/);
    assert.match(txt, /catalyst-bridge-3\.1 \| FRESH/);
    assert.match(txt, /1\/4 चयनित/);
    assert.match(txt, /IPO \(&lt; 1Y सत्यापित\): 14/);
    assert.match(txt, /कोई ऑटो-ट्रेड नहीं/);
  } finally {
    resetTelegramAlertsDedupForTesting();
    globalThis.fetch = origFetch;
    if (origToken === undefined) delete process.env.TELEGRAM_BOT_TOKEN;
    else process.env.TELEGRAM_BOT_TOKEN = origToken;
    if (origChat === undefined) delete process.env.TELEGRAM_CHAT_ID;
    else process.env.TELEGRAM_CHAT_ID = origChat;
  }
});

test('POST /api/brain/run and ?refresh=1 scanner routes reject unauthenticated requests when admin passcode is configured', async () => {
  const origPasscode = process.env.ADMIN_PASSCODE;
  process.env.ADMIN_PASSCODE = 'audit-test-passcode-123';
  const app = await createExpressApp({
    skipPipelineWarmup: true,
    serveFrontend: false,
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const base = `http://127.0.0.1:${address.port}`;

  try {
    const forceRes = await fetch(`${base}/api/brain/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ force: true }),
    });
    assert.equal(forceRes.status, 401);

    const unforcedBrainRes = await fetch(`${base}/api/brain/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(unforcedBrainRes.status, 401);

    for (const route of [
      '/api/swing-radar?refresh=1',
      '/api/swing-radar/live-ema-tracker?refresh=1',
      '/api/institutional-footprint/scan?refresh=1',
    ]) {
      const res = await fetch(`${base}${route}`);
      assert.equal(res.status, 401, `Expected 401 for unauthenticated ${route}`);
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (origPasscode === undefined) delete process.env.ADMIN_PASSCODE;
    else process.env.ADMIN_PASSCODE = origPasscode;
  }
});

test('strategyDiscoveryDesk enforces idempotency, null winRatePct when insufficient, and evaluates all 3 hypotheses', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-strat-disc-'));
  try {
    const emptyLogbook = makeLogbook([], '2026-12-18');
    const emptyRadar = runRadarLogbookDesk({
      sessionDate: '2026-12-18',
      logbook: emptyLogbook,
      brainDir: tmpDir,
    }).snapshot;
    const emptyVol = runVolatilityBreakoutDesk({
      sessionDate: '2026-12-18',
      logbook: emptyLogbook,
      brainDir: tmpDir,
    }).snapshot;

    const sparseRes = runStrategyDiscoveryDesk({
      sessionDate: '2026-12-18',
      marketRegime: 'CAUTION_50_PCT',
      logbook: emptyLogbook,
      footprint: null,
      bulkDeals: [],
      liveSectorSnapshot: null,
      eodSectorSentiment: [],
      radar: emptyRadar,
      volatility: emptyVol,
      brainDir: tmpDir,
    });

    assert.equal(sparseRes.skippedAsDuplicate, false);
    assert.equal(sparseRes.snapshot.activated, true);
    assert.equal(sparseRes.snapshot.proposedStrategies.length, 5);
    for (const strat of sparseRes.snapshot.proposedStrategies) {
      assert.equal(strat.sampleSize, 0);
      assert.equal(strat.winRatePct, null);
      assert.equal(strat.status, 'INSUFFICIENT_DATA');
    }

    // Repeat run on same sessionDate must be strictly idempotent
    const dupRes = runStrategyDiscoveryDesk({
      sessionDate: '2026-12-18',
      marketRegime: 'CAUTION_50_PCT',
      logbook: emptyLogbook,
      footprint: null,
      bulkDeals: [],
      liveSectorSnapshot: null,
      eodSectorSentiment: [],
      radar: emptyRadar,
      volatility: emptyVol,
      brainDir: tmpDir,
    });
    assert.equal(dupRes.skippedAsDuplicate, true);
    assert.equal(dupRes.snapshot.sessionsProcessed, 1);

    // Rich next-session evaluation across all 3 hypotheses
    const richRows: RadarLogbookEntry[] = [
      // 5 High-Delivery + Top Sector (Healthcare) + Bulk BUY -> 4 wins, 1 loss = 80% CANDIDATE_READY
      ...['HLTH1', 'HLTH2', 'HLTH3', 'HLTH4'].map((sym) =>
        makeLogbookRow({
          symbol: sym,
          sector: 'Healthcare',
          entryTriggerDate: '2026-12-21',
          delivPer: 72,
          plannedEntryZone: { low: 100, high: 102 }, // 2% tight base
          observationState: 'ENTRY_TRIGGERED',
          t1Hit: true,
          slHit: false,
          profitLossStatus: 'PROFIT',
          cumulativeReturnPct: 3,
        })
      ),
      makeLogbookRow({
        symbol: 'HLTH5',
        sector: 'Healthcare',
        entryTriggerDate: '2026-12-21',
        delivPer: 68,
        plannedEntryZone: { low: 100, high: 102 },
        observationState: 'ENTRY_TRIGGERED',
        t1Hit: false,
        slHit: true,
        profitLossStatus: 'LOSS',
        cumulativeReturnPct: -4,
      }),
      // 3 Tight-base OBSERVING rows (unresolved -> winRatePct must remain null, status SHADOW_TESTING)
      ...['OBS1', 'OBS2', 'OBS3'].map((sym) =>
        makeLogbookRow({
          symbol: sym,
          sector: 'Metals',
          delivPer: 40,
          plannedEntryZone: { low: 200, high: 205 }, // 2.5% tight base
          observationState: 'OBSERVING',
          t1Hit: false,
          t2Hit: false,
          slHit: false,
        })
      ),
    ];

    const richLogbook = makeLogbook(richRows, '2026-12-21');
    const richRadar = runRadarLogbookDesk({
      sessionDate: '2026-12-21',
      logbook: richLogbook,
      brainDir: tmpDir,
    }).snapshot;
    const richVol = runVolatilityBreakoutDesk({
      sessionDate: '2026-12-21',
      logbook: richLogbook,
      brainDir: tmpDir,
    }).snapshot;

    const richRes = runStrategyDiscoveryDesk({
      sessionDate: '2026-12-21',
      marketRegime: 'CAUTION_50_PCT',
      logbook: richLogbook,
      footprint: null,
      bulkDeals: ['HLTH1', 'HLTH2', 'HLTH3', 'HLTH4', 'HLTH5'].map((sym) => ({
        exchange: 'NSE',
        dealType: 'BULK',
        date: '2026-12-18',
        symbol: sym,
        clientName: 'INSTITUTION A',
        buySell: 'BUY',
        quantity: 10000,
        tradePrice: 100,
        valueCr: 10,
        verificationStatus: 'VERIFIED',
      })),
      liveSectorSnapshot: null,
      eodSectorSentiment: [
        {
          sector: 'Healthcare',
          stockCount: 12,
          breadthPct: 75,
          avgDeliveryPct: 68,
          avgChangePct: 1.8,
          regime: 'BULLISH',
        } as unknown as BrainDeskInputs['eodSectorSentiment'][number],
        {
          sector: 'Metals',
          stockCount: 12,
          breadthPct: 30,
          avgDeliveryPct: 42,
          avgChangePct: -1.4,
          regime: 'BEARISH',
        } as unknown as BrainDeskInputs['eodSectorSentiment'][number],
      ],
      radar: richRadar,
      volatility: richVol,
      brainDir: tmpDir,
    });

    assert.equal(richRes.skippedAsDuplicate, false);
    assert.equal(richRes.snapshot.sessionsProcessed, 2);

    const byId = new Map(richRes.snapshot.proposedStrategies.map((s) => [s.id, s]));
    const highDeliv = byId.get('HIGH_DELIVERY_ACCUMULATION');
    assert.ok(highDeliv);
    assert.equal(highDeliv.sampleSize, 5);
    assert.equal(highDeliv.resolvedSampleSize, 5);
    assert.equal(highDeliv.winRatePct, 80);
    assert.equal(highDeliv.status, 'CANDIDATE_READY');

    const defensive = byId.get('LOW_BETA_DEFENSIVE_ROTATION');
    assert.ok(defensive);
    assert.equal(defensive.sampleSize, 5);
    assert.equal(defensive.winRatePct, 80);
    assert.equal(defensive.status, 'CANDIDATE_READY');

    const tightBase = byId.get('VOLATILITY_CONTRACTION_TIGHT_BASE');
    assert.ok(tightBase);
    assert.equal(tightBase.sampleSize, 8);
    assert.equal(tightBase.resolvedSampleSize, 5);
    assert.equal(tightBase.status, 'CANDIDATE_READY');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Strategy Discovery never marks high-win-rate negative-expectancy samples CANDIDATE_READY', () => {
  const rows = [
    makeLogbookRow({ symbol: 'WIN1', t1Hit: true, slHit: false, cumulativeReturnPct: 1 }),
    makeLogbookRow({ symbol: 'WIN2', t1Hit: true, slHit: false, cumulativeReturnPct: 1 }),
    makeLogbookRow({ symbol: 'WIN3', t1Hit: true, slHit: false, cumulativeReturnPct: 1 }),
    makeLogbookRow({ symbol: 'LOSS1', t1Hit: false, slHit: true, cumulativeReturnPct: -5 }),
    makeLogbookRow({ symbol: 'LOSS2', t1Hit: false, slHit: true, cumulativeReturnPct: -5 }),
  ];
  const result = evaluateHypothesisOutcome(rows);
  assert.equal(result.winRatePct, 60);
  assert.ok((result.avgReturnPct ?? 0) < 0);
  assert.ok((result.profitFactor ?? 0) < 1);
  assert.equal(result.status, 'SHADOW_TESTING');
});

test('runSilentBrainCoordinator persists 5th department and keeps Gemini prompt compact', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-5th-coord-'));
  let capturedInput = '';
  try {
    const brief = await runSilentBrainCoordinator(
      { force: false, sendTelegram: false },
      {
        brainDir: tmpDir,
        apiKey: 'mock-key-for-payload-test',
        geminiClientFactory: () => ({
          interactions: {
            create: async (params: Record<string, unknown>) => {
              capturedInput = String(params.input || '');
              return { output_text: 'Compact department brief verified.' };
            },
          },
        }),
        loadInputs: async () => makeSampleInputs('2026-12-18'),
      }
    );

    assert.ok(brief.departments.strategyDiscoveryDesk);
    assert.equal(brief.departments.strategyDiscoveryDesk.proposedStrategies.length, 5);
    assert.equal(brief.synthesisMode, 'GEMINI_AI');
    assert.ok(capturedInput.includes('strategyDiscovery'));
    assert.ok(Buffer.byteLength(capturedInput, 'utf-8') < 5120, `bytes=${Buffer.byteLength(capturedInput, 'utf-8')}`);

    const cached = loadCachedBrainBrief(tmpDir);
    assert.ok(cached.departments.strategyDiscoveryDesk);
    assert.equal(cached.departments.strategyDiscoveryDesk.proposedStrategies.length, 5);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('runSilentBrainCoordinator heals stale raw brain_brief.json even when sidecar files exist on disk', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-raw-parity-'));
  try {
    await runSilentBrainCoordinator(
      { force: false, sendTelegram: false },
      {
        brainDir: tmpDir,
        apiKey: '',
        loadInputs: async () => makeSampleInputs('2026-12-18'),
      }
    );

    const briefPath = path.join(tmpDir, 'brain_brief.json');
    const staleRaw = JSON.parse(fs.readFileSync(briefPath, 'utf-8')) as Record<string, unknown>;
    const staleDepts = { ...(staleRaw.departments as Record<string, Record<string, unknown>>) };
    delete staleDepts.strategyDiscoveryDesk;
    staleDepts.volatilityBreakoutDesk = {
      ...staleDepts.volatilityBreakoutDesk,
      overallFailureRatePct: 57.4,
      lastUpdatedUtc: '2026-12-18T16:53:27.230Z',
    };
    staleRaw.lastUpdatedUtc = '2026-12-18T16:55:28.320Z';
    staleRaw.departments = staleDepts;
    fs.writeFileSync(briefPath, JSON.stringify(staleRaw, null, 2), 'utf-8');

    // Sidecar files still say 2026-12-18, yet raw brain_brief.json is stale -> must heal & rewrite
    const healed = await runSilentBrainCoordinator(
      { force: false, sendTelegram: false },
      {
        brainDir: tmpDir,
        apiKey: '',
        loadInputs: async () => makeSampleInputs('2026-12-18'),
      }
    );
    assert.ok(healed.departments.strategyDiscoveryDesk);
    assert.equal(healed.departments.volatilityBreakoutDesk?.overallFailureRatePct, 66.7);

    const rewrittenRaw = JSON.parse(fs.readFileSync(briefPath, 'utf-8')) as {
      lastUpdatedUtc: string;
      departments: {
        strategyDiscoveryDesk?: unknown;
        volatilityBreakoutDesk?: { overallFailureRatePct: number | null };
      };
    };
    assert.ok(rewrittenRaw.departments.strategyDiscoveryDesk);
    assert.equal(rewrittenRaw.departments.volatilityBreakoutDesk?.overallFailureRatePct, 66.7);
    assert.notEqual(rewrittenRaw.lastUpdatedUtc, '2026-12-18T16:55:28.320Z');

    // Once raw brain_brief.json matches all 5 sidecars, repeat force: false run is a true no-op
    const noOp = await runSilentBrainCoordinator(
      { force: false, sendTelegram: false },
      {
        brainDir: tmpDir,
        apiKey: '',
        loadInputs: async () => makeSampleInputs('2026-12-18'),
      }
    );
    assert.equal(noOp.lastUpdatedUtc, rewrittenRaw.lastUpdatedUtc);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('LOW_BETA_DEFENSIVE_ROTATION excludes non-top-quartile bounce sectors inside CAUTION_50_PCT', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-def-tight-'));
  try {
    const rows: RadarLogbookEntry[] = [
      makeLogbookRow({ symbol: 'HC1', sector: 'Healthcare', observationState: 'OBSERVING', t1Hit: false, slHit: false }),
      makeLogbookRow({ symbol: 'PH1', sector: 'Pharma', observationState: 'OBSERVING', t1Hit: false, slHit: false }),
      makeLogbookRow({ symbol: 'IT1', sector: 'IT', observationState: 'OBSERVING', t1Hit: false, slHit: false }),
    ];
    const logbook = makeLogbook(rows, '2026-12-18');
    const radar = runRadarLogbookDesk({ sessionDate: '2026-12-18', logbook, brainDir: tmpDir }).snapshot;
    const vol = runVolatilityBreakoutDesk({ sessionDate: '2026-12-18', logbook, brainDir: tmpDir }).snapshot;

    const res = runStrategyDiscoveryDesk({
      sessionDate: '2026-12-18',
      marketRegime: 'CAUTION_50_PCT',
      logbook,
      footprint: null,
      bulkDeals: [],
      liveSectorSnapshot: null,
      eodSectorSentiment: [
        { sector: 'Healthcare', stockCount: 10, breadthPct: 75, avgDeliveryPct: 60, avgChangePct: 2.4, regime: 'LEADING' },
        { sector: 'Pharma', stockCount: 10, breadthPct: 55, avgDeliveryPct: 52, avgChangePct: 0.2, regime: 'NEUTRAL' },
        { sector: 'IT', stockCount: 10, breadthPct: 51, avgDeliveryPct: 50, avgChangePct: 0.1, regime: 'NEUTRAL' },
        { sector: 'Metals', stockCount: 10, breadthPct: 30, avgDeliveryPct: 40, avgChangePct: -1.8, regime: 'BEARISH' },
      ] as unknown as BrainDeskInputs['eodSectorSentiment'],
      radar,
      volatility: vol,
      brainDir: tmpDir,
    });

    const defensive = res.snapshot.proposedStrategies.find(
      (s) => s.id === 'LOW_BETA_DEFENSIVE_ROTATION'
    );
    assert.ok(defensive);
    assert.equal(defensive.sampleSize, 1);
    assert.deepEqual(defensive.matchingSymbols, ['HC1']);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('strategyDiscoveryDesk evaluates EMA44_PULLBACK_60D_DELIVERY and VCP_CONTRACTION_RVOL with strict null safety', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-custom-shadow-'));
  try {
    const rows: RadarLogbookEntry[] = [
      // Qualifies for EMA44_PULLBACK_60D_DELIVERY (entryTriggerPrice 102 near ema44 100, delivPer 62)
      makeLogbookRow({
        symbol: 'EMA_OK1',
        entryTriggerPrice: 102,
        latestClosePrice: 120,
        detectClosePrice: 102,
        ema44: 100,
        delivPer: 62,
        rvol: 1.1,
        plannedEntryZone: { low: 95, high: 105 }, // 10.5% wide -> not VCP
        avgTurnover20DCr: 50,
        t1Hit: false,
        t2Hit: false,
        slHit: false,
      }),
      // Excluded from EMA44 (entryTriggerPrice extended +15% above ema44 even if latestClosePrice fell back to 101)
      makeLogbookRow({
        symbol: 'EMA_EXT',
        entryTriggerPrice: 115,
        latestClosePrice: 101,
        detectClosePrice: 115,
        ema44: 100,
        delivPer: 70,
        rvol: 1.0,
        plannedEntryZone: { low: 100, high: 110 },
        avgTurnover20DCr: 50,
        t1Hit: false,
        slHit: false,
      }),
      // Excluded from EMA44 (missing delivPer and no footprint record)
      makeLogbookRow({
        symbol: 'EMA_NODELIV',
        entryTriggerPrice: 101,
        latestClosePrice: 101,
        detectClosePrice: 101,
        ema44: 100,
        delivPer: null,
        rvol: 1.0,
        plannedEntryZone: { low: 95, high: 105 },
        avgTurnover20DCr: 50,
        t1Hit: false,
        slHit: false,
      }),
      // Qualifies for VCP_CONTRACTION_RVOL (2% tight zone, rvol 1.8, turnover 25 Cr)
      makeLogbookRow({
        symbol: 'VCP_OK1',
        latestClosePrice: 204,
        detectClosePrice: 204,
        ema44: 180,
        delivPer: 45,
        rvol: 1.8,
        plannedEntryZone: { low: 200, high: 204 },
        avgTurnover20DCr: 25,
        t1Hit: false,
        t2Hit: false,
        slHit: false,
      }),
      // Excluded from VCP (missing liquidity avgTurnover20DCr === null and no footprint pass)
      makeLogbookRow({
        symbol: 'VCP_NOLIQ',
        latestClosePrice: 204,
        detectClosePrice: 204,
        ema44: 180,
        delivPer: 45,
        rvol: 2.1,
        plannedEntryZone: { low: 200, high: 204 },
        avgTurnover20DCr: null,
        t1Hit: false,
        slHit: false,
      }),
      // Excluded from VCP (rvol 1.2 < 1.5)
      makeLogbookRow({
        symbol: 'VCP_LOWRVOL',
        latestClosePrice: 204,
        detectClosePrice: 204,
        ema44: 180,
        delivPer: 45,
        rvol: 1.2,
        plannedEntryZone: { low: 200, high: 204 },
        avgTurnover20DCr: 40,
        t1Hit: false,
        slHit: false,
      }),
    ];

    const logbook = makeLogbook(rows, '2026-12-18');
    const radar = runRadarLogbookDesk({ sessionDate: '2026-12-18', logbook, brainDir: tmpDir }).snapshot;
    const vol = runVolatilityBreakoutDesk({ sessionDate: '2026-12-18', logbook, brainDir: tmpDir }).snapshot;

    const emaHistory = Array.from({ length: 44 }, (_, i) => ({
      date: isoDayOffset('2026-11-05', i), high: null, low: null, close: 100,
    }));
    const res = runStrategyDiscoveryDesk({
      sessionDate: '2026-12-18',
      marketRegime: 'CAUTION_50_PCT',
      logbook,
      footprint: null,
      bulkDeals: [],
      liveSectorSnapshot: null,
      eodSectorSentiment: [],
      radar,
      volatility: vol,
      historyBySymbol: new Map([['EMA_OK1', emaHistory]]),
      brainDir: tmpDir,
    });

    const emaRule = res.snapshot.proposedStrategies.find(
      (s) => s.id === 'EMA44_PULLBACK_60D_DELIVERY'
    );
    assert.ok(emaRule);
    assert.equal(emaRule.sampleSize, 1);
    assert.equal(emaRule.resolvedSampleSize, 0);
    assert.equal(emaRule.winRatePct, null);
    assert.equal(emaRule.status, 'INSUFFICIENT_DATA');
    assert.deepEqual(emaRule.matchingSymbols, ['EMA_OK1']);

    const vcpRule = res.snapshot.proposedStrategies.find(
      (s) => s.id === 'VCP_CONTRACTION_RVOL'
    );
    assert.ok(vcpRule);
    assert.equal(vcpRule.sampleSize, 1);
    assert.equal(vcpRule.resolvedSampleSize, 0);
    assert.equal(vcpRule.winRatePct, null);
    assert.equal(vcpRule.status, 'INSUFFICIENT_DATA');
    assert.deepEqual(vcpRule.matchingSymbols, ['VCP_OK1']);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('buildBrainMemoryLine handles active matches, red flags, and null/missing symbol safely', () => {
  const emptyLine = buildBrainMemoryLine({
    symbol: '',
    brief: null,
    bulkBlock30D: null,
  });
  assert.equal(emptyLine.setupText, '21D Setup: UNAVAILABLE');
  assert.equal(emptyLine.bulkText, '30D Bulk/Block: UNAVAILABLE');
  assert.equal(emptyLine.hasActiveMatch, false);
  assert.equal(emptyLine.hasRedFlag, false);

  const brief = {
    lastProcessedSessionDate: '2026-12-18',
    departments: {
      radarLogbookDesk: { newTransitionSymbols: ['INFY'] },
      institutionalDesk: {
        bulkDealProvenance: 'Bulk Deals: As of T-1 Close (2026-12-18 EOD Verified)',
      },
      sectorWatchDesk: {
        announcementRedFlags: [{ symbol: 'RISKCO', headline: 'Litigation notice' }],
      },
      strategyDiscoveryDesk: {
        proposedStrategies: [
          {
            id: 'VCP_CONTRACTION_RVOL',
            name: 'VCP Contraction + RVOL >= 1.5',
            status: 'SHADOW_TESTING',
            winRatePct: null,
            matchingSymbols: ['INFY'],
          },
        ],
      },
    },
  };

  const activeLine = buildBrainMemoryLine({
    symbol: 'infy',
    brief,
    bulkBlock30D: {
      totalDeals: 2,
      buyCount: 2,
      sellCount: 0,
      buyValueCr: 15.2,
      sellValueCr: 0,
      netValueCr: 15.2,
      sentiment: 'POSITIVE',
      deals: [],
    },
  });
  assert.equal(activeLine.hasActiveMatch, true);
  assert.equal(activeLine.hasRedFlag, false);
  assert.match(activeLine.setupText, /New Entry Trigger/);
  assert.match(activeLine.setupText, /VCP Contraction \+ RVOL >= 1\.5/);
  assert.match(activeLine.bulkText, /T-1 Close/);
  assert.match(activeLine.bulkText, /INFY: 2 deal\(s\)/);

  const redFlagLine = buildBrainMemoryLine({
    symbol: 'RISKCO',
    brief,
    bulkBlock30D: null,
  });
  assert.equal(redFlagLine.hasRedFlag, true);
  assert.match(redFlagLine.setupText, /Announcement Risk Alert/);
});

test('concurrent Brain coordinator requests serialize and avoid duplicate same-session loads/digests', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-concurrent-runs-'));
  try {
    let loadCalls = 0;
    let telegramCalls = 0;
    const deps = {
      brainDir: tmpDir,
      apiKey: '',
      getSessionDate: () => '2026-12-18',
      loadInputs: async () => { loadCalls += 1; return makeSampleInputs('2026-12-18'); },
      telegramSender: async () => { telegramCalls += 1; return true; },
    };
    const [first, second] = await Promise.all([
      runSilentBrainCoordinator({ force: false, sendTelegram: true }, deps),
      runSilentBrainCoordinator({ force: false, sendTelegram: true }, deps),
    ]);
    assert.equal(first.lastProcessedSessionDate, '2026-12-18');
    assert.equal(second.lastProcessedSessionDate, '2026-12-18');
    assert.equal(loadCalls, 1);
    assert.equal(telegramCalls, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('runSilentBrainCoordinator heals stale 3-strategy rulesVersion and skips loadInputs on fresh idempotent pre-check', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-rules-ver-'));
  try {
    let loadCalls = 0;
    const first = await runSilentBrainCoordinator(
      { force: false, sendTelegram: false },
      {
        brainDir: tmpDir,
        apiKey: '',
        getSessionDate: () => '2026-12-18',
        loadInputs: async () => {
          loadCalls += 1;
          return makeSampleInputs('2026-12-18');
        },
      }
    );
    assert.equal(loadCalls, 1);
    assert.equal(first.departments.strategyDiscoveryDesk?.rulesVersion, STRATEGY_DISCOVERY_RULES_VERSION);
    assert.equal(first.departments.strategyDiscoveryDesk?.proposedStrategies.length, 5);

    // Fast pre-load idempotency must return immediately without invoking loadInputs()
    const cachedHit = await runSilentBrainCoordinator(
      { force: false, sendTelegram: false },
      {
        brainDir: tmpDir,
        apiKey: '',
        getSessionDate: () => '2026-12-18',
        loadInputs: async () => {
          loadCalls += 1;
          throw new Error('loadInputs must NOT run on fast idempotent hit');
        },
      }
    );
    assert.equal(loadCalls, 1);
    assert.equal(cachedHit.lastUpdatedUtc, first.lastUpdatedUtc);

    // Simulate legacy 3-strategy snapshot on disk (missing rulesVersion & 2 strategy IDs)
    const briefPath = path.join(tmpDir, 'brain_brief.json');
    const deskPath = path.join(tmpDir, 'strategy_discovery_desk.json');
    const legacyDesk = JSON.parse(fs.readFileSync(deskPath, 'utf-8')) as Record<string, unknown>;
    delete legacyDesk.rulesVersion;
    legacyDesk.proposedStrategies = (legacyDesk.proposedStrategies as Array<{ id: string }>).slice(0, 3);
    fs.writeFileSync(deskPath, JSON.stringify(legacyDesk, null, 2), 'utf-8');
    const legacyBrief = JSON.parse(fs.readFileSync(briefPath, 'utf-8')) as {
      departments: { strategyDiscoveryDesk: Record<string, unknown> };
    };
    legacyBrief.departments.strategyDiscoveryDesk = legacyDesk;
    fs.writeFileSync(briefPath, JSON.stringify(legacyBrief, null, 2), 'utf-8');

    const healed = await runSilentBrainCoordinator(
      { force: false, sendTelegram: false },
      {
        brainDir: tmpDir,
        apiKey: '',
        getSessionDate: () => '2026-12-18',
        loadInputs: async () => {
          loadCalls += 1;
          return makeSampleInputs('2026-12-18');
        },
      }
    );
    assert.equal(loadCalls, 2);
    assert.equal(healed.departments.strategyDiscoveryDesk?.rulesVersion, STRATEGY_DISCOVERY_RULES_VERSION);
    assert.equal(healed.departments.strategyDiscoveryDesk?.proposedStrategies.length, 5);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('computeSignedBulkDealValueCr and runSectorWatchDesk enforce consistent normalization and null-last sorting', () => {
  assert.equal(
    computeSignedBulkDealValueCr({
      exchange: 'NSE',
      dealType: 'BULK',
      date: '2026-12-18',
      symbol: 'INFY',
      clientName: 'FUND',
      buySell: 'buy' as 'BUY',
      quantity: 100000,
      tradePrice: 1500,
      valueCr: null as unknown as number,
      verificationStatus: 'VERIFIED',
    }),
    15
  );
  assert.equal(
    computeSignedBulkDealValueCr({
      exchange: 'NSE',
      dealType: 'BULK',
      date: '2026-12-18',
      symbol: 'INFY',
      clientName: 'FUND',
      buySell: 'sell' as 'SELL',
      quantity: null as unknown as number,
      tradePrice: null as unknown as number,
      valueCr: 42.5,
      verificationStatus: 'VERIFIED',
    }),
    -42.5
  );
  assert.equal(
    computeSignedBulkDealValueCr({
      exchange: 'BSE',
      dealType: 'BLOCK',
      date: '2026-12-18',
      symbol: 'INFY',
      clientName: 'FUND',
      buySell: 'BUY' as 'BUY',
      quantity: 0,
      tradePrice: 1500,
      valueCr: 4.5,
      verificationStatus: 'VERIFIED',
    }),
    4.5,
    'invalid zero quantity must fall back to the valid supplied deal value'
  );
  assert.equal(
    computeSignedBulkDealValueCr({
      exchange: 'NSE',
      dealType: 'BULK',
      date: '2026-12-18',
      symbol: 'INFY',
      clientName: 'FUND',
      buySell: 'BUY' as 'BUY',
      quantity: -100000,
      tradePrice: 1500,
      valueCr: null as unknown as number,
      verificationStatus: 'VERIFIED',
    }),
    null,
    'negative quantity must not invert a buy deal into a negative value'
  );

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-sec-norm-'));
  try {
    const res = runSectorWatchDesk({
      sessionDate: '2026-12-18',
      liveSectorSnapshot: {
        available: false,
        fetchedAtUtc: '2026-12-18T10:00:00Z',
        items: [
          {
            sector: 'StaleSector',
            changePct: 9.9,
          },
        ],
      } as unknown as BrainDeskInputs['liveSectorSnapshot'],
      eodSectorSentiment: [
        { sector: 'NullSec', stockCount: 5, breadthPct: 50, avgDeliveryPct: 50, avgChangePct: null, regime: 'NEUTRAL' },
        { sector: 'DownSec', stockCount: 5, breadthPct: 30, avgDeliveryPct: 45, avgChangePct: -1.5, regime: 'BEARISH' },
        { sector: 'UpSec', stockCount: 5, breadthPct: 70, avgDeliveryPct: 60, avgChangePct: 1.2, regime: 'BULLISH' },
      ] as unknown as BrainDeskInputs['eodSectorSentiment'],
      announcementsSnapshot: null,
      brainDir: tmpDir,
    });
    assert.equal(res.snapshot.feedSource, 'EOD_FALLBACK');
    assert.deepEqual(
      res.snapshot.topSectors.map((s) => s.sector),
      ['UpSec', 'DownSec', 'NullSec']
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('computeOhlcRangeRatio10to40 rejects 30-session history for a 40-session denominator', () => {
  const bars = Array.from({ length: 40 }, (_, i) => ({ date: isoDayOffset('2026-11-01', i), high: 102, low: 98, close: 100 }));
  assert.equal(computeOhlcRangeRatio10to40(bars.slice(0, 30), '2026-12-28'), null);
  assert.equal(typeof computeOhlcRangeRatio10to40(bars, '2026-12-28'), 'number');
});

test('PIT helpers enforce zero-fabrication null safety and strict date cutoffs', () => {
  assert.equal(
    resolveVerifiedSectorLabel({ screenerSector: '  ', fundamentalSector: 'UNAVAILABLE', isIpo: false }),
    null
  );
  assert.equal(
    resolveVerifiedSectorLabel({ screenerSector: '', fundamentalSector: 'Pharmaceuticals', isIpo: false }),
    'Pharmaceuticals'
  );
  assert.equal(
    resolveVerifiedSectorLabel({ screenerSector: 'Hospital', fundamentalSector: 'Healthcare', isIpo: false }),
    'Hospital'
  );
  assert.equal(
    resolveVerifiedSectorLabel({ screenerSector: '', fundamentalSector: '', isIpo: true }),
    'IPO / Recent Listings'
  );

  // CLV returns null on flat/zero-range or missing bars (never 0)
  assert.equal(computeCandleClv({ date: '2026-12-18', high: 100, low: 100, close: 100 }), null);
  assert.equal(computeCandleClv({ date: '2026-12-18', high: null, low: 95, close: 98 }), null);
  assert.equal(computeCandleClv({ date: '2026-12-18', high: 110, low: 100, close: 108 }), 0.8);

  // Shareholding delta keeps missing quarters/fields strictly null (never 0)
  assert.equal(computeInstShareholdingDelta([]), null);
  assert.equal(
    computeInstShareholdingDelta([{ period: 'Jun 2026', fiiPct: 10, diiPct: 20 }]),
    null
  );
  assert.deepEqual(
    computeInstShareholdingDelta([
      { period: 'Jun 2026', fiiPct: 10, diiPct: null },
      { period: 'Sep 2026', fiiPct: 12.5, diiPct: 5 },
    ]),
    {
      period: 'Jun 2026->Sep 2026',
      fiiDeltaPp: 2.5,
      diiDeltaPp: null,
      mfDeltaPp: null,
      combinedFiiDiiDeltaPp: null,
    }
  );

  // Bulk deal cutoff strictly excludes post-entry future deals and returns null when empty
  const deals = [
    {
      exchange: 'NSE' as const,
      dealType: 'BULK' as const,
      date: '2026-12-15',
      symbol: 'ALPHA',
      clientName: 'FUND1',
      buySell: 'BUY' as const,
      quantity: 1_000_000,
      tradePrice: 100,
      valueCr: 10,
      verificationStatus: 'VERIFIED' as const,
    },
    {
      exchange: 'NSE' as const,
      dealType: 'BLOCK' as const,
      date: '2026-12-18',
      symbol: 'ALPHA',
      clientName: 'FUND2',
      buySell: 'SELL' as const,
      quantity: 5_000_000,
      tradePrice: 100,
      valueCr: 50,
      verificationStatus: 'VERIFIED' as const,
    },
  ];
  assert.equal(
    computeNetBulkValueCrAsOfDate(deals, 'ALPHA', '2026-12-15', computeSignedBulkDealValueCr),
    10
  );
  assert.equal(
    computeNetBulkValueCrAsOfDate(deals, 'ALPHA', '2026-12-10', computeSignedBulkDealValueCr),
    null
  );
  assert.equal(
    computeNetBulkValueCrAsOfDate(deals, 'ALPHA', '2026-12-18', computeSignedBulkDealValueCr),
    -40
  );
  assert.equal(
    computeNetBulkValueCrAsOfDate(deals, 'ALPHA', null, computeSignedBulkDealValueCr),
    null
  );

  // rangeRatio10to40 strictly excludes post-asOfDate bars and returns null if <30 valid bars
  assert.equal(
    computeOhlcRangeRatio10to40(
      [{ date: '2026-12-01', high: 102, low: 98, close: 100 }],
      '2026-12-01'
    ),
    null
  );
  const bars = Array.from({ length: 45 }, (_, idx) => {
    const day = String(idx + 1).padStart(2, '0');
    const month = idx < 28 ? '11' : '12';
    const dNum = idx < 28 ? day : String(idx - 27).padStart(2, '0');
    const isContracted = idx >= 30 && idx < 40;
    const isFutureSpike = idx >= 40;
    const span = isFutureSpike ? 20 : isContracted ? 1 : 4;
    return {
      date: `2026-${month}-${dNum}`,
      high: 100 + span,
      low: 100 - span,
      close: 100,
    };
  });
  const cutoffDate = bars[39].date; // before the future spike bars
  const rr = computeOhlcRangeRatio10to40(bars, cutoffDate);
  assert.ok(rr !== null && rr < 0.85, `Expected contracted ratio < 0.85, got ${rr}`);
});

test('strategyDiscoveryDesk enforces PIT bulk deals, entryTriggerPrice fallback, OHLC VCP comparison, and zero mutation of live outcomes', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-pit-strat-'));
  try {
    const rows: RadarLogbookEntry[] = [
      // Qualifies for HIGH_DELIVERY_ACCUMULATION only if pre-entry deal counts (future SELL must NOT cancel it)
      makeLogbookRow({
        symbol: 'PIT_BUY',
        sector: 'Pharma',
        entryTriggerDate: '2026-12-10',
        radarDetectedDate: '2026-12-09',
        entryTriggerPrice: 102,
        detectClosePrice: 101,
        latestClosePrice: 120,
        ema44: 100,
        delivPer: 70,
        rvol: 1.8,
        avgTurnover20DCr: 30,
        plannedEntryZone: { low: 100, high: 102 },
        shadowFilterTags: {
          niftyAboveEma44: true,
          inTop3Sector: true,
          regimeAndSectorPass: true,
        },
        t1Hit: true,
        t2Hit: false,
        slHit: false,
        cumulativeReturnPct: 8.5,
        outcomeBadge: 'T1_HIT',
      }),
      // Has only a POST-entry bulk BUY on 2026-12-16 -> MUST NOT qualify for HIGH_DELIVERY_ACCUMULATION
      makeLogbookRow({
        symbol: 'FUTURE_BUY',
        sector: 'Pharma',
        entryTriggerDate: '2026-12-10',
        radarDetectedDate: '2026-12-09',
        entryTriggerPrice: null, // fallback to detectClosePrice (103), NOT latestClosePrice (140)
        detectClosePrice: 103,
        latestClosePrice: 140,
        ema44: 120,
        delivPer: 72,
        rvol: 1.9,
        avgTurnover20DCr: 35,
        plannedEntryZone: { low: 100, high: 102 },
        t1Hit: false,
        t2Hit: false,
        slHit: true,
        cumulativeReturnPct: -4.0,
        outcomeBadge: 'SL_HIT',
      }),
      // Additional resolved row to produce non-null winRatePct/profitFactor/slHitRatePct
      makeLogbookRow({
        symbol: 'VCP_LOSS',
        sector: 'Pharma',
        entryTriggerDate: '2026-12-10',
        radarDetectedDate: '2026-12-09',
        entryTriggerPrice: 130, // extended -> excluded from EMA44 even though latestClosePrice is 100
        detectClosePrice: 130,
        latestClosePrice: 100,
        ema44: 100,
        delivPer: 68,
        rvol: 1.7,
        avgTurnover20DCr: 25,
        plannedEntryZone: { low: 128, high: 130 },
        t1Hit: false,
        t2Hit: false,
        slHit: true,
        cumulativeReturnPct: -4.25,
        outcomeBadge: 'SL_HIT',
      }),
    ];

    const snapshotBefore = JSON.stringify(rows);
    const bulkDeals = [
      {
        exchange: 'NSE' as const,
        dealType: 'BULK' as const,
        date: '2026-12-10',
        symbol: 'PIT_BUY',
        clientName: 'F1',
        buySell: 'BUY' as const,
        quantity: 1000,
        tradePrice: 100,
        valueCr: 10,
        verificationStatus: 'VERIFIED' as const,
      },
      {
        exchange: 'NSE' as const,
        dealType: 'BULK' as const,
        date: '2026-12-15',
        symbol: 'PIT_BUY',
        clientName: 'F2',
        buySell: 'SELL' as const,
        quantity: 10000,
        tradePrice: 100,
        valueCr: 100,
        verificationStatus: 'VERIFIED' as const,
      },
      {
        exchange: 'NSE' as const,
        dealType: 'BULK' as const,
        date: '2026-12-16',
        symbol: 'FUTURE_BUY',
        clientName: 'F3',
        buySell: 'BUY' as const,
        quantity: 5000,
        tradePrice: 100,
        valueCr: 50,
        verificationStatus: 'VERIFIED' as const,
      },
    ];

    // Contracted OHLC and EMA44 history for PIT_BUY (44 bars ending 2026-12-10)
    const contractedBars = Array.from({ length: 44 }, (_, i) => {
      const date = isoDayOffset('2026-10-28', i);
      const span = i >= 34 ? 1 : 4;
      return { date, high: 100 + span, low: 100 - span, close: 100 };
    });
    // Trigger-date EMA44 is 100; stale row.ema44 (detection-date value) is deliberately 120.
    const futureBuyBars = Array.from({ length: 44 }, (_, i) => ({ date: isoDayOffset('2026-10-28', i), high: null, low: null, close: 100 }));
    const historyBySymbol = new Map<string, MinimalOhlcBar[]>([['PIT_BUY', contractedBars], ['FUTURE_BUY', futureBuyBars]]);

    const logbook = makeLogbook(rows, '2026-12-18');
    const radar = runRadarLogbookDesk({ sessionDate: '2026-12-18', logbook, brainDir: tmpDir }).snapshot;
    const vol = runVolatilityBreakoutDesk({ sessionDate: '2026-12-18', logbook, brainDir: tmpDir }).snapshot;
    const res = runStrategyDiscoveryDesk({
      sessionDate: '2026-12-18',
      marketRegime: 'CAUTION_50_PCT',
      logbook,
      footprint: null,
      bulkDeals,
      liveSectorSnapshot: null,
      eodSectorSentiment: [
        { sector: 'Pharma', stockCount: 5, breadthPct: 80, avgDeliveryPct: 65, avgChangePct: 2.1, regime: 'BULLISH' } as unknown as BrainDeskInputs['eodSectorSentiment'][number],
      ],
      radar,
      volatility: vol,
      historyBySymbol,
      brainDir: tmpDir,
    });

    assert.equal(res.snapshot.rulesVersion, STRATEGY_DISCOVERY_RULES_VERSION);
    assert.equal(JSON.stringify(rows), snapshotBefore, 'Live logbook outcomes must never be mutated');

    const hd = res.snapshot.proposedStrategies.find((s) => s.id === 'HIGH_DELIVERY_ACCUMULATION');
    assert.ok(hd);
    assert.deepEqual(hd.matchingSymbols, ['PIT_BUY']);
    assert.equal(hd.resolvedSampleSize, 1);
    assert.equal(hd.winRatePct, null);
    assert.equal(hd.profitFactor, null); // gross loss is 0

    const ema = res.snapshot.proposedStrategies.find((s) => s.id === 'EMA44_PULLBACK_60D_DELIVERY');
    assert.ok(ema);
    // Both symbols must have a trigger-date EMA44 from PIT history; no detection-date EMA fallback is allowed.
    assert.deepEqual(ema.matchingSymbols, ['PIT_BUY', 'FUTURE_BUY']);

    const vcp = res.snapshot.proposedStrategies.find((s) => s.id === 'VCP_CONTRACTION_RVOL');
    assert.ok(vcp);
    assert.equal(vcp.resolvedSampleSize, 3);
    assert.equal(vcp.winRatePct, 33.3);
    assert.equal(vcp.slHitRatePct, 66.7);
    assert.equal(vcp.profitFactor, 1.03); // 8.5 / (4.0 + 4.25) = 1.0303 -> 1.03
    assert.ok(vcp.ohlcVcpComparison);
    assert.equal(vcp.ohlcVcpComparison.zoneSpreadRuleCount, 3);
    assert.equal(vcp.ohlcVcpComparison.rangeRatioNonNullCount, 1);
    assert.equal(vcp.ohlcVcpComparison.rangeRatioRuleCount, 1);
    assert.equal(vcp.ohlcVcpComparison.rangeRatioRuleWinRatePct, null);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('runSilentBrainCoordinator includes resolvedSampleSize, profitFactor, slHitRatePct, shadowExitSummary, and shadowFilterComparison in Gemini compactSummary', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-compact-shadow-'));
  try {
    let capturedPrompt = '';
    const baseInputs = makeSampleInputs('2026-12-18');
    baseInputs.logbook.shadowExitSummary = {
      fixedBaseline: { sampleSize: 10, avgReturnPct: -0.5, winRatePct: 30, profitFactor: 0.8, avgHoldSessions: 6.1, whipsawCount: null },
      ema9Trail: { sampleSize: 10, avgReturnPct: -0.4, winRatePct: 30, profitFactor: 0.7, avgHoldSessions: 3.0, whipsawCount: 2 },
      ema21Trail: { sampleSize: 8, avgReturnPct: null, winRatePct: null, profitFactor: null, avgHoldSessions: null, whipsawCount: 1 },
    };
    baseInputs.logbook.shadowFilterComparison = {
      allEntries: { sampleSize: 10, resolvedCount: 10, winRatePct: 30, avgReturnPct: -0.5, profitFactor: 0.8, filteredOutCount: 0 },
      niftyGtEma44Only: { sampleSize: 10, resolvedCount: 10, winRatePct: 30, avgReturnPct: -0.5, profitFactor: 0.8, filteredOutCount: 0 },
      top3SectorOnly: { sampleSize: 2, resolvedCount: 2, winRatePct: null, avgReturnPct: null, profitFactor: null, filteredOutCount: 8 },
      niftyGtEma44AndTop3Sector: { sampleSize: 2, resolvedCount: 2, winRatePct: null, avgReturnPct: null, profitFactor: null, filteredOutCount: 8 },
    };

    await runSilentBrainCoordinator(
      { force: true, sendTelegram: false },
      {
        brainDir: tmpDir,
        apiKey: 'fake-key-for-unit-test',
        getSessionDate: () => '2026-12-18',
        loadInputs: async () => baseInputs,
        geminiClientFactory: () => ({
          interactions: {
            create: async (params: Record<string, unknown>) => {
              capturedPrompt = String(params.input || '');
              return { output_text: 'Grounded brief.' };
            },
          },
        }),
      }
    );

    const jsonStart = capturedPrompt.indexOf('{');
    assert.ok(jsonStart >= 0, 'Expected compact JSON payload in Gemini prompt');
    const summary = JSON.parse(capturedPrompt.slice(jsonStart));
    assert.equal(summary.radarLogbook.shadowExitSummary.fixedBaseline.whipsawCount, 'UNAVAILABLE');
    assert.equal(summary.radarLogbook.shadowExitSummary.ema21Trail.profitFactor, 'UNAVAILABLE');
    assert.equal(summary.radarLogbook.shadowFilterComparison.top3SectorOnly.filteredOutCount, 8);
    assert.equal(summary.radarLogbook.shadowFilterComparison.top3SectorOnly.winRatePct, 'UNAVAILABLE');
    assert.ok(Array.isArray(summary.strategyDiscovery.proposedStrategies));
    for (const st of summary.strategyDiscovery.proposedStrategies) {
      assert.ok('resolvedSampleSize' in st);
      assert.ok('profitFactor' in st);
      assert.ok('slHitRatePct' in st);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('strategyDiscoveryDesk does not backfill historical 21D trades from current-session footprint or sector snapshots and gates profitFactor/avgReturnPct cleanly', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-nobackfill-'));
  try {
    const rows: RadarLogbookEntry[] = [
      // Historical trade from 2026-12-10 (sessionDate = 2026-12-18) with NO shadowFilterTags and NO bulk buy:
      // must NOT be backfilled by current-session footprint, liveSectorSnapshot, or eodSectorSentiment.
      makeLogbookRow({
        symbol: 'HIST_NOBACKFILL',
        sector: 'Pharma',
        entryTriggerDate: '2026-12-10',
        radarDetectedDate: '2026-12-09',
        entryTriggerPrice: 101,
        detectClosePrice: 101,
        ema44: 100,
        delivPer: 40, // below 60% unless backfilled by current footprint deliveryMean5
        rvol: 0.9, // below 1.2 unless backfilled by current footprint rvol
        avgTurnover20DCr: 5, // below 20 unless backfilled by current footprint liquidityPass
        plannedEntryZone: { low: 100, high: 102 },
        shadowFilterTags: undefined,
        t1Hit: false,
        t2Hit: false,
        slHit: true,
        cumulativeReturnPct: -4.0,
        outcomeBadge: 'SL_HIT',
      }),
      // Below-threshold losses (2 SL_HIT + 1 INVALIDATED) on HIGH_DELIVERY_ACCUMULATION:
      // INVALIDATED must NOT count toward resolvedSampleSize, so resolved=2 (< DISCOVERY_MIN_SAMPLE=3)
      // and avgReturnPct / profitFactor must BOTH be null (never 0).
      makeLogbookRow({
        symbol: 'HD_LOSS1',
        sector: 'Pharma',
        entryTriggerDate: '2026-12-10',
        delivPer: 70,
        rvol: 1.5,
        avgTurnover20DCr: 30,
        plannedEntryZone: { low: 100, high: 102 },
        shadowFilterTags: { niftyAboveEma44: true, inTop3Sector: true, regimeAndSectorPass: true },
        t1Hit: false,
        slHit: true,
        cumulativeReturnPct: -3.5,
        outcomeBadge: 'SL_HIT',
      }),
      makeLogbookRow({
        symbol: 'HD_LOSS2',
        sector: 'Pharma',
        entryTriggerDate: '2026-12-10',
        delivPer: 71,
        rvol: 1.6,
        avgTurnover20DCr: 32,
        plannedEntryZone: { low: 100, high: 102 },
        shadowFilterTags: { niftyAboveEma44: true, inTop3Sector: true, regimeAndSectorPass: true },
        t1Hit: false,
        slHit: true,
        cumulativeReturnPct: -4.5,
        outcomeBadge: 'SL_HIT',
      }),
      makeLogbookRow({
        symbol: 'HD_INVAL',
        sector: 'Pharma',
        entryTriggerDate: '2026-12-10',
        delivPer: 72,
        rvol: 1.7,
        avgTurnover20DCr: 35,
        plannedEntryZone: { low: 100, high: 102 },
        shadowFilterTags: { niftyAboveEma44: true, inTop3Sector: true, regimeAndSectorPass: true },
        observationState: 'INVALIDATED',
        t1Hit: false,
        t2Hit: false,
        slHit: false,
        cumulativeReturnPct: -1.0,
        outcomeBadge: 'INVALIDATED',
      }),
    ];

    const logbook = makeLogbook(rows, '2026-12-18');
    const radar = runRadarLogbookDesk({ sessionDate: '2026-12-18', logbook, brainDir: tmpDir }).snapshot;
    const vol = runVolatilityBreakoutDesk({ sessionDate: '2026-12-18', logbook, brainDir: tmpDir }).snapshot;
    const res = runStrategyDiscoveryDesk({
      sessionDate: '2026-12-18',
      marketRegime: 'CAUTION_50_PCT',
      logbook,
      footprint: {
        asOfDate: '2026-12-18',
        totalAnalyzed: 1,
        rejectedCount: 0,
        earlyAccumulationCount: 1,
        confirmedSwingCount: 0,
        distributionTrapCount: 0,
        selectionStatusMessage: 'ok',
        selectedFinalCandidates: [],
        records: [
          {
            symbol: 'HIST_NOBACKFILL',
            sector: 'Pharma',
            actionableBucket: 'EARLY_ACCUMULATION',
            liquidity: {
              liquidityPass: { value: true },
              medianTurnover20DCr: { value: 40 },
              medianTurnover60DCr: { value: 30 },
            },
            volumeConfirmation: { rvol: { value: 2.2 } },
            accumulationDistribution: { deliveryMean5: { value: 75 } },
            volumeProfile: { contractionScore: { value: 25 } },
            riskFundamentals: { activeWarnings: { value: [] } },
          } as unknown as NonNullable<BrainDeskInputs['footprint']>['records'][number],
        ],
      } as unknown as BrainDeskInputs['footprint'],
      bulkDeals: ['HIST_NOBACKFILL', 'HD_LOSS1', 'HD_LOSS2', 'HD_INVAL'].map((sym) => ({
        exchange: 'NSE' as const,
        dealType: 'BULK' as const,
        date: '2026-12-10',
        symbol: sym,
        clientName: 'INST',
        buySell: 'BUY' as const,
        quantity: 1000,
        tradePrice: 100,
        valueCr: 10,
        verificationStatus: 'VERIFIED' as const,
      })),
      liveSectorSnapshot: {
        asOfDate: '2026-12-18',
        sectors: [
          {
            sector: 'Pharma',
            stockCount: 10,
            breadthPct: 80,
            avgChangePct: 2.5,
            avgDeliveryPct: 70,
            regime: 'BULLISH',
          },
        ],
      } as unknown as BrainDeskInputs['liveSectorSnapshot'],
      eodSectorSentiment: [
        {
          sector: 'Pharma',
          stockCount: 10,
          breadthPct: 80,
          avgChangePct: 2.5,
          avgDeliveryPct: 70,
          regime: 'BULLISH',
        } as unknown as BrainDeskInputs['eodSectorSentiment'][number],
      ],
      radar,
      volatility: vol,
      brainDir: tmpDir,
    });

    const hd = res.snapshot.proposedStrategies.find((s) => s.id === 'HIGH_DELIVERY_ACCUMULATION');
    assert.ok(hd);
    // HIST_NOBACKFILL has no shadowFilterTags, so current-session liveSectorSnapshot/eodSectorSentiment/footprint must NOT backfill it
    assert.equal(hd.matchingSymbols.includes('HIST_NOBACKFILL'), false);
    // HD_LOSS1, HD_LOSS2, HD_INVAL match, but INVALIDATED is excluded from resolvedSampleSize -> 2 (< 3)
    assert.equal(hd.sampleSize, 3);
    assert.equal(hd.resolvedSampleSize, 2);
    assert.equal(hd.winRatePct, null);
    assert.equal(hd.avgReturnPct, null);
    assert.equal(hd.profitFactor, null);

    const vcp = res.snapshot.proposedStrategies.find((s) => s.id === 'VCP_CONTRACTION_RVOL');
    assert.ok(vcp);
    // HIST_NOBACKFILL (rvol=0.9, avgTurnover20DCr=5) must NOT be backfilled by current-session footprint (rvol=2.2, liquidityPass=true)
    assert.equal(vcp.matchingSymbols.includes('HIST_NOBACKFILL'), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('runSilentBrainCoordinator forwards read-only ipoSummary into Telegram digest and server.ts enforces P2 diagnostics & paused startup sync', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-ipo-'));
  try {
    const capturedPayloads: Array<Parameters<typeof sendBrainDailyDigestTelegramAlert>[0]> = [];
    const base = makeSampleInputs('2026-12-24');
    await runSilentBrainCoordinator(
      { force: true, sendTelegram: true },
      {
        brainDir: tmpDir,
        apiKey: '',
        loadInputs: async () => ({
          ...base,
          ipoSummary: {
            verifiedCount: 194,
            liquidDeliveryABCount: 9,
            totalDeliveryABCount: 56,
            readOnly: true,
            affectsScannerScore: false,
            affectsSlFloor: false,
          },
        }),
        telegramSender: async (payload) => {
          capturedPayloads.push(payload);
          return true;
        },
      }
    );

    assert.equal(capturedPayloads.length, 1);
    assert.deepEqual(capturedPayloads[0].ipoSummary, {
      verifiedCount: 194,
      liquidDeliveryABCount: 9,
      totalDeliveryABCount: 56,
      readOnly: true,
      affectsScannerScore: false,
      affectsSlFloor: false,
    });

    const serverSrc = fs.readFileSync(path.join(process.cwd(), 'server.ts'), 'utf-8');
    assert.match(serverSrc, /20D median >= ₹\$\{effMin20\} Cr and 60D median >= ₹\$\{effMin60\} Cr/);
    assert.match(serverSrc, /if \(startupFundAutoEnabled && !getCollectionJobStatus\(\)\.running\)/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});







test('telegramDigestSent resets for a new session when that session digest is not delivered', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-telegram-session-'));
  try {
    const first = await runSilentBrainCoordinator(
      { force: false, sendTelegram: true },
      {
        brainDir: tmpDir,
        apiKey: '',
        loadInputs: async () => makeSampleInputs('2026-12-18'),
        telegramSender: async () => true,
      }
    );
    assert.equal(first.telegramDigestSent, true);
    assert.equal(first.lastTelegramDigestSessionDate, '2026-12-18');

    const second = await runSilentBrainCoordinator(
      { force: false, sendTelegram: true },
      {
        brainDir: tmpDir,
        apiKey: '',
        loadInputs: async () => makeSampleInputs('2026-12-21'),
        telegramSender: async () => false,
      }
    );
    assert.equal(second.telegramDigestSent, false);
    assert.equal(second.lastTelegramDigestSessionDate, '2026-12-18');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('refreshRiskWatch bypasses same-session cache, refreshes the risk desk, and skips Gemini synthesis', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-risk-refresh-'));
  try {
    let loadCalls = 0;
    let geminiCalls = 0;
    const first = await runSilentBrainCoordinator(
      { force: false, sendTelegram: false },
      {
        brainDir: tmpDir,
        apiKey: '',
        getSessionDate: () => '2026-12-18',
        loadInputs: async () => {
          loadCalls += 1;
          return makeSampleInputs('2026-12-18');
        },
      }
    );
    assert.equal(loadCalls, 1);
    assert.equal(first.departments.sectorWatchDesk?.announcementRiskCount, 0);

    const refreshedInputs = makeSampleInputs('2026-12-18');
    refreshedInputs.riskWatchAsOfDate = '2026-12-21';
    refreshedInputs.announcementsSnapshot = {
      items: [
        {
          symbol: 'RISKCO',
          companyName: 'Risk Company Ltd',
          headline: 'Material negative filing update',
          category: 'RISK_ALERT',
          sentiment: 'NEGATIVE',
          publishedAtUtc: '2026-12-21T10:00:00Z',
          publishedIstLabel: '2026-12-21 15:30 IST',
          exchange: 'NSE',
          source: 'NSE_FILING',
        },
      ],
    } as unknown as BrainDeskInputs['announcementsSnapshot'];

    const second = await runSilentBrainCoordinator(
      { force: false, sendTelegram: false, refreshRiskWatch: true },
      {
        brainDir: tmpDir,
        apiKey: 'mock-risk-refresh-key',
        getSessionDate: () => '2026-12-18',
        loadInputs: async () => {
          loadCalls += 1;
          return refreshedInputs;
        },
        geminiClientFactory: () => ({
          interactions: {
            create: async () => {
              geminiCalls += 1;
              return { output_text: 'This must not run.' };
            },
          },
        }),
      }
    );

    assert.equal(loadCalls, 2, 'risk refresh must bypass the same-session fast cache');
    assert.equal(geminiCalls, 0, 'the lightweight risk watch must not invoke Gemini');
    assert.equal(second.synthesisMode, 'DETERMINISTIC_FALLBACK');
    assert.equal(second.departments.sectorWatchDesk?.announcementRiskCount, 1);
    assert.equal(second.departments.sectorWatchDesk?.announcementRedFlags[0]?.symbol, 'RISKCO');
    assert.equal(second.departments.sectorWatchDesk?.sessionsProcessed, 1);
    assert.equal(second.departments.radarLogbookDesk?.sessionsProcessed, 1);
    assert.equal(second.departments.institutionalDesk?.sessionsProcessed, 1);
    assert.equal(second.departments.volatilityBreakoutDesk?.sessionsProcessed, 1);
    assert.equal(second.departments.strategyDiscoveryDesk?.sessionsProcessed, 1);
    assert.equal(second.telegramDigestSent, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});



test('risk refresh preserves the same-session published Gemini daily brief', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-risk-preserve-'));
  try {
    const dailyBriefText = 'Daily EOD report: market structure remains mixed.';
    const first = await runSilentBrainCoordinator(
      { force: true, sendTelegram: false },
      {
        brainDir: tmpDir,
        apiKey: 'mock-daily-key',
        loadInputs: async () => makeSampleInputs('2026-12-18'),
        geminiClientFactory: () => ({
          interactions: {
            create: async () => ({ output_text: dailyBriefText }),
          },
        }),
      },
    );
    assert.equal(first.synthesisMode, 'GEMINI_AI');
    assert.equal(first.executiveBrief, dailyBriefText);

    let refreshGeminiCalls = 0;
    const refreshed = await runSilentBrainCoordinator(
      { force: false, sendTelegram: false, refreshRiskWatch: true },
      {
        brainDir: tmpDir,
        apiKey: 'mock-risk-key',
        loadInputs: async () => makeSampleInputs('2026-12-18'),
        geminiClientFactory: () => ({
          interactions: {
            create: async () => {
              refreshGeminiCalls += 1;
              return { output_text: 'This must not run.' };
            },
          },
        }),
      },
    );

    assert.equal(refreshGeminiCalls, 0);
    assert.equal(refreshed.synthesisMode, 'GEMINI_AI');
    assert.equal(refreshed.executiveBrief, dailyBriefText);
    assert.equal(refreshed.lastProcessedSessionDate, '2026-12-18');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Brain Brief and desk snapshot readers recover valid atomic backups when primary JSON is corrupt', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-backup-recovery-'));
  const warnings: string[] = [];
  const originalWarn = console.warn;
  console.warn = (...args: unknown[]) => { warnings.push(args.map(String).join(' ')); };
  try {
    const briefPath = path.join(tmpDir, 'brain_brief.json');
    fs.writeFileSync(briefPath, '{broken', 'utf-8');
    fs.writeFileSync(briefPath + '.bak', JSON.stringify({ lastProcessedSessionDate: '2026-12-18', executiveBrief: 'Recovered backup brief' }), 'utf-8');
    const brief = loadCachedBrainBrief(tmpDir);
    assert.equal(brief.lastProcessedSessionDate, '2026-12-18');
    assert.equal(brief.executiveBrief, 'Recovered backup brief');

    const deskPath = path.join(tmpDir, 'radar_logbook_desk.json');
    fs.writeFileSync(deskPath, '{broken', 'utf-8');
    fs.writeFileSync(deskPath + '.bak', JSON.stringify({ department: 'radarLogbookDesk', lastProcessedSessionDate: '2026-12-18' }), 'utf-8');
    const desk = loadRadarLogbookDesk(tmpDir);
    assert.equal(desk?.lastProcessedSessionDate, '2026-12-18');
    assert.ok(warnings.some((message) => message.includes('Recovered brain_brief.json from backup')));
    assert.ok(warnings.some((message) => message.includes('Recovered radar_logbook_desk.json from backup')));
  } finally {
    console.warn = originalWarn;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Brain Watch workflow success requires an actual coordinator OK result', () => {
  assert.equal(isBrainWatchSuccessful({ status: 'OK' }), true);
  assert.equal(isBrainWatchSuccessful({ status: 'SKIPPED_PIPELINE_UNAVAILABLE' }), false);
  assert.equal(isBrainWatchSuccessful({ status: 'SKIPPED_NO_MARKET_DATA' }), false);
  assert.equal(isBrainWatchSuccessful(null), false);
});

test('Brain Memory Badge labels only verified exchange sources as filing red flags', () => {
  const makeBrief = (source: string, verified: boolean) => ({ lastProcessedSessionDate: '2026-12-18', departments: { sectorWatchDesk: { announcementRedFlags: [{ symbol: 'RISKCO', headline: 'Risk headline', source, verified }] } } });
  assert.match(buildBrainMemoryLine({ symbol: 'RISKCO', brief: makeBrief('NSE_FILING', true) }).setupText, /Verified Filing Red Flag/);
  assert.match(buildBrainMemoryLine({ symbol: 'RISKCO', brief: makeBrief('RSS_NEWS', false) }).setupText, /News Risk Alert/);
  assert.match(buildBrainMemoryLine({ symbol: 'RISKCO', brief: makeBrief('UNAVAILABLE', false) }).setupText, /Announcement Risk Alert/);
});

test('Brain Memory Badge labels unavailable 30D deal provenance as 30D, not T-1', () => {
  const line = buildBrainMemoryLine({ symbol: 'INFY', brief: { lastProcessedSessionDate: '2026-12-18', departments: { institutionalDesk: { bulkDealProvenance: null } } } });
  assert.equal(line.bulkText, '30D Bulk/Block: UNAVAILABLE');
});

test('loadCachedBrainBrief rejects malformed anomalies, shortlist debate and embedded desk snapshots', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-nested-cache-'));
  try {
    fs.writeFileSync(path.join(tmpDir, 'brain_brief.json'), JSON.stringify({
      lastProcessedSessionDate: 'not-a-date',
      lastUpdatedUtc: { bad: true },
      marketRegime: ['BROKEN'],
      executiveBrief: 42,
      anomalies: [{ severity: 'HIGH' }],
      shortlistDebate: { readOnly: true, items: [null] },
      slPostMortem: { readOnly: true, items: [null] },
      sectorRotationSidecar: { version: 'sector-rotation-sidecar-1.0', sectors: [null] },
      departments: { radarLogbookDesk: { department: 'radarLogbookDesk', newTransitionSymbols: 'not-array', findings: [] } },
    }), 'utf-8');
    const brief = loadCachedBrainBrief(tmpDir);
    assert.equal(brief.lastProcessedSessionDate, null);
    assert.equal(brief.lastUpdatedUtc, '');
    assert.equal(brief.marketRegime, 'UNAVAILABLE');
    assert.equal(brief.executiveBrief.startsWith('No Silent Brain run'), true);
    assert.deepEqual(brief.anomalies, []);
    assert.equal(brief.shortlistDebate, null);
    assert.equal(brief.slPostMortem, null);
    assert.equal(brief.sectorRotationSidecar, null);
    assert.equal(brief.departments.radarLogbookDesk, null);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
test('Silent Brain Coordinator includes exact immutable forecast context in brief and Gemini evidence payload', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-forecast-context-'));
  let suppliedSymbols: string[] = [];
  try {
    const brief = await runSilentBrainCoordinator(
      { force: true, sendTelegram: false },
      {
        brainDir: tmpDir,
        apiKey: '',
        loadInputs: async () => makeSampleInputs('2026-12-18'),
        forecastContextBuilder: (symbols, options) => {
          suppliedSymbols = [...symbols];
          const context = makeForecastContext(63, [...symbols]);
          if (options?.asOfCutoffUtc) context.asOfCutoffUtc = options.asOfCutoffUtc;
          return context;
        },
      },
    );
    assert.deepEqual(suppliedSymbols.sort(), ['SYM1', 'SYM2', 'SYM3']);
    assert.equal(brief.forecastContext?.forecasts[0]?.probabilityPct, 63);
    assert.match(brief.executiveBrief, /SYM1 T\+1: 63%/);
    assert.match(brief.executiveBrief, /Calibration T\+1 .*Brier=0.21, ECE=8.5%/);
    const cached = loadCachedBrainBrief(tmpDir);
    assert.equal(cached.forecastContext?.forecasts[0]?.probabilityPct, 63);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Silent Brain Gemini receives forecasts as immutable deterministic evidence', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-forecast-gemini-'));
  let capturedPrompt = '';
  try {
    await runSilentBrainCoordinator(
      { force: true, sendTelegram: false },
      {
        brainDir: tmpDir,
        apiKey: 'mock-forecast-key',
        loadInputs: async () => makeSampleInputs('2026-12-18'),
        forecastContextBuilder: (symbols, options) => {
          const context = makeForecastContext(63, [...symbols]);
          if (options?.asOfCutoffUtc) context.asOfCutoffUtc = options.asOfCutoffUtc;
          return context;
        },
        geminiClientFactory: () => ({
          interactions: {
            create: async (params: Record<string, unknown>) => {
              capturedPrompt = String(params.input || '');
              return { output_text: 'Forecast evidence reviewed.' };
            },
          },
        }),
      },
    );
    const jsonStart = capturedPrompt.indexOf('{');
    assert.ok(jsonStart >= 0);
    const payload = JSON.parse(capturedPrompt.slice(jsonStart));
    assert.equal(payload.aimiforecast.forecasts[0].probabilityPct, 63);
    assert.equal(payload.aimiforecast.forecasts[0].target, 'CLOSE_ABOVE_BASELINE');
    assert.equal(payload.aimiforecast.calibration[0].expectedCalibrationErrorPct, 8.5);
    assert.equal(payload.aimiforecast.calibration[0].independentResolvedCount, 36);
    assert.match(payload.aimiforecast.instruction, /point-in-time calibration diagnostics exactly/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Silent Brain bounds Gemini forecast and calibration evidence while preserving total counts', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-forecast-prompt-bound-'));
  let capturedPrompt = '';
  try {
    await runSilentBrainCoordinator(
      { force: true, sendTelegram: false },
      {
        brainDir: tmpDir,
        apiKey: 'mock-forecast-key',
        loadInputs: async () => makeSampleInputs('2026-12-18'),
        forecastContextBuilder: (symbols, options) => {
          const context = makeForecastContext(63, [...symbols]);
          const base = context.forecasts[0]!;
          const refs = Array.from({ length: 50 }, (_, index) => ({
            refType: 'AGENT_EVENT' as const,
            refId: `event-${index}`,
            source: 'NSE_NEWS',
            sourceEventTimeUtc: '2026-12-18T09:00:00.000Z',
            observedAtUtc: '2026-12-18T09:01:00.000Z',
            sourceUrl: 'https://www.nseindia.com/example',
            contentHash: null,
            verification: 'UNVERIFIED' as const,
            freshness: 'FRESH' as const,
          }));
          context.forecasts = Array.from({ length: 300 }, (_, index) => ({
            ...base,
            forecastId: `forecast-${index}`,
            symbol: `SYM${index}`,
            evidenceRefs: refs,
            counterEvidence: Array.from({ length: 20 }, (_v, n) => `Counter evidence ${n}`),
            limitations: Array.from({ length: 20 }, (_v, n) => `Limitation ${n}`),
          }));
          context.calibration = Array.from({ length: 20 }, (_, index) => ({
            ...context.calibration[0]!,
            horizon: ([1, 3, 5, 10, 20] as const)[index % 5],
            modelId: `model-${index}`,
            bins: Array.from({ length: 10 }, (_v, n) => ({
              binStartPct: n * 10, binEndPct: (n + 1) * 10, forecastCount: 4,
              distinctSymbolCount: 4, meanPredictedPct: 55, observedPositiveRatePct: 60,
              observedPositiveRate95Pct: { lowerPct: 30, upperPct: 80 },
            })),
          }));
          if (options?.asOfCutoffUtc) context.asOfCutoffUtc = options.asOfCutoffUtc;
          return context;
        },
        geminiClientFactory: () => ({
          interactions: {
            create: async (params: Record<string, unknown>) => {
              capturedPrompt = String(params.input || '');
              return { output_text: 'Bounded forecast payload.' };
            },
          },
        }),
      },
    );
    const jsonStart = capturedPrompt.indexOf('{');
    const payload = JSON.parse(capturedPrompt.slice(jsonStart));
    assert.equal(payload.aimiforecast.totalForecastCount, 300);
    assert.equal(payload.aimiforecast.forecasts.length, 10);
    assert.equal(payload.aimiforecast.forecasts[0].evidenceRefs.length, 2);
    assert.equal(payload.aimiforecast.forecasts[0].counterEvidence.length, 5);
    assert.deepEqual(payload.aimiforecast.forecasts[0].invalidationConditions, ['Invalid EQ price history.']);
    assert.equal(payload.aimiforecast.totalCalibrationSummaryCount, 20);
    assert.equal(payload.aimiforecast.calibration.length, 5);
    assert.ok(Buffer.byteLength(capturedPrompt, 'utf-8') < 16_000, `bytes=${Buffer.byteLength(capturedPrompt, 'utf-8')}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('same-session Brain cache rebuilds when the current Radar Logbook symbol set changes', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-forecast-symbol-cache-'));
  let loadCalls = 0;
  let builderCalls = 0;
  let symbolProbeCalls = 0;
  try {
    const load = () => {
      loadCalls += 1;
      const inputs = makeSampleInputs('2026-12-18');
      if (loadCalls > 1) {
        inputs.logbook = makeLogbook(
          [...inputs.logbook.rows, makeLogbookRow({ symbol: 'SYM4' })],
          '2026-12-18',
        );
      }
      return inputs;
    };
    const deps = {
      brainDir: tmpDir,
      apiKey: '',
      getSessionDate: () => '2026-12-18',
      getForecastSymbols: async () => {
        symbolProbeCalls += 1;
        return ['SYM1', 'SYM2', 'SYM3', 'SYM4'];
      },
      loadInputs: async () => load(),
      forecastContextBuilder: (symbols: ReadonlyArray<string>, options?: { asOfCutoffUtc?: string }) => {
        builderCalls += 1;
        const context = makeForecastContext(61, [...symbols]);
        if (options?.asOfCutoffUtc) context.asOfCutoffUtc = options.asOfCutoffUtc;
        return context;
      },
    };
    await runSilentBrainCoordinator({ force: true, sendTelegram: false }, deps);
    const refreshed = await runSilentBrainCoordinator({ force: false, sendTelegram: false }, deps);
    assert.equal(symbolProbeCalls, 1, 'force run bypasses the lightweight cache probe');
    assert.equal(loadCalls, 2);
    assert.equal(builderCalls, 2);
    assert.deepEqual(refreshed.forecastContext?.requestedSymbols, ['SYM1', 'SYM2', 'SYM3', 'SYM4']);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('same-session forecast-only refresh persists the latest cutoff without rebuilding unchanged desks', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-forecast-cutoff-cache-'));
  let loadCalls = 0;
  let builderCalls = 0;
  try {
    const build = (symbols: ReadonlyArray<string>) => {
      builderCalls += 1;
      const context = makeForecastContext(61, [...symbols]);
      context.forecasts[0]!.issuedAtUtc = '2026-12-18T10:00:00.000Z';
      context.asOfCutoffUtc = builderCalls === 1 ? '2026-12-18T10:00:00.000Z' : '2026-12-18T11:00:00.000Z';
      return context;
    };
    await runSilentBrainCoordinator(
      { force: true, sendTelegram: false },
      {
        brainDir: tmpDir,
        apiKey: '',
        getSessionDate: () => '2026-12-18',
        loadInputs: async () => { loadCalls += 1; return makeSampleInputs('2026-12-18'); },
        forecastContextBuilder: build,
      },
    );
    const refreshed = await runSilentBrainCoordinator(
      { force: false, sendTelegram: false },
      {
        brainDir: tmpDir,
        apiKey: '',
        getSessionDate: () => '2026-12-18',
        loadInputs: async () => { loadCalls += 1; return makeSampleInputs('2026-12-18'); },
        forecastContextBuilder: build,
      },
    );
    assert.equal(builderCalls, 2);
    assert.equal(loadCalls, 1, 'unchanged desks and forecast content should use the lightweight path');
    assert.equal(refreshed.forecastContext?.asOfCutoffUtc, '2026-12-18T11:00:00.000Z');
    assert.equal(loadCachedBrainBrief(tmpDir).forecastContext?.asOfCutoffUtc, '2026-12-18T11:00:00.000Z');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('same-session Silent Brain cache refreshes when point-in-time calibration changes independently', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-calibration-cache-refresh-'));
  let loadCalls = 0;
  let builderCalls = 0;
  try {
    const build = (symbols: ReadonlyArray<string>, options?: { asOfCutoffUtc?: string }) => {
      builderCalls += 1;
      const context = makeForecastContext(61, [...symbols]);
      context.calibration[0]!.expectedCalibrationErrorPct = builderCalls === 1 ? 8.5 : 4.2;
      if (options?.asOfCutoffUtc) context.asOfCutoffUtc = options.asOfCutoffUtc;
      return context;
    };
    await runSilentBrainCoordinator(
      { force: true, sendTelegram: false },
      {
        brainDir: tmpDir,
        apiKey: '',
        getSessionDate: () => '2026-12-18',
        loadInputs: async () => { loadCalls += 1; return makeSampleInputs('2026-12-18'); },
        forecastContextBuilder: build,
      },
    );
    const refreshed = await runSilentBrainCoordinator(
      { force: false, sendTelegram: false },
      {
        brainDir: tmpDir,
        apiKey: '',
        getSessionDate: () => '2026-12-18',
        loadInputs: async () => { loadCalls += 1; return makeSampleInputs('2026-12-18'); },
        forecastContextBuilder: build,
      },
    );
    assert.equal(builderCalls, 3);
    assert.equal(loadCalls, 2, 'calibration-only changes must bypass the same-session brief cache');
    assert.equal(refreshed.forecastContext?.forecasts[0]?.probabilityPct, 61);
    assert.equal(refreshed.forecastContext?.calibration[0]?.expectedCalibrationErrorPct, 4.2);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('same-session Silent Brain cache refreshes when forecast lifecycle or probability changes', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-forecast-cache-refresh-'));
  let loadCalls = 0;
  let builderCalls = 0;
  try {
    const build = (symbols: ReadonlyArray<string>, options?: { asOfCutoffUtc?: string }) => {
      builderCalls += 1;
      const context = makeForecastContext(builderCalls === 1 ? 61 : 72, [...symbols]);
      if (options?.asOfCutoffUtc) context.asOfCutoffUtc = options.asOfCutoffUtc;
      return context;
    };
    await runSilentBrainCoordinator(
      { force: true, sendTelegram: false },
      {
        brainDir: tmpDir,
        apiKey: '',
        getSessionDate: () => '2026-12-18',
        loadInputs: async () => { loadCalls += 1; return makeSampleInputs('2026-12-18'); },
        forecastContextBuilder: build,
      },
    );
    const refreshed = await runSilentBrainCoordinator(
      { force: false, sendTelegram: false },
      {
        brainDir: tmpDir,
        apiKey: '',
        getSessionDate: () => '2026-12-18',
        loadInputs: async () => { loadCalls += 1; return makeSampleInputs('2026-12-18'); },
        forecastContextBuilder: build,
      },
    );
    assert.equal(builderCalls, 3, 'fast-cache probe detects the change, then the full coordinator rebuilds current context');
    assert.equal(loadCalls, 2, 'changed forecast context must bypass the stale same-session brief');
    assert.equal(refreshed.forecastContext?.forecasts[0]?.probabilityPct, 72);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Wave 4 evidence lineage: Gemini prompt preserves multiple counterEvidence, invalidationConditions, shortlistDebate triggers, and fail-closed UNKNOWN/UNVERIFIED guards', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-wave4-lineage-'));
  let capturedPrompt = '';
  let capturedSystem = '';
  try {
    await runSilentBrainCoordinator(
      { force: true, sendTelegram: false },
      {
        brainDir: tmpDir,
        apiKey: 'mock-wave4-key',
        loadInputs: async () => makeSampleInputs('2026-12-18'),
        forecastContextBuilder: (symbols, options) => {
          const context = makeForecastContext(61, [...symbols]);
          context.forecasts[0] = {
            ...context.forecasts[0]!,
            counterEvidence: [
              'Elevated ATR volatility across peer midcaps',
              'FII net selling in index futures',
              'Unconfirmed sector margin pressure rumor',
            ],
            invalidationConditions: [
              'Daily close below ₹94 stop-loss floor',
              'Bhavcopy corporate-action discontinuity quarantine',
            ],
            evidenceRefs: [
              {
                refType: 'AGENT_EVENT',
                refId: 'ev-unverified-rss',
                source: 'RSS_NEWS',
                sourceEventTimeUtc: '2026-12-18T07:30:00.000Z',
                observedAtUtc: '2026-12-18T07:35:00.000Z',
                sourceUrl: 'https://news.example.com/rss-1',
                contentHash: null,
                verification: 'UNVERIFIED',
                freshness: 'FRESH',
                // Even if an upstream caller passes a polarity on an UNVERIFIED source, Brain must fail closed to UNKNOWN.
                impactDirection: 'POSITIVE',
              },
              {
                refType: 'CORPORATE_FILING',
                refId: 'ev-official-no-polarity',
                source: 'NSE_FILING',
                sourceEventTimeUtc: '2026-12-18T08:00:00.000Z',
                observedAtUtc: '2026-12-18T08:05:00.000Z',
                sourceUrl: 'https://www.nseindia.com/filing-abc',
                contentHash: null,
                verification: 'OFFICIAL_PRIMARY',
                freshness: 'FRESH',
              },
            ],
          };
          if (options?.asOfCutoffUtc) context.asOfCutoffUtc = options.asOfCutoffUtc;
          return context;
        },
        geminiClientFactory: () => ({
          interactions: {
            create: async (params: Record<string, unknown>) => {
              capturedPrompt = String(params.input || '');
              capturedSystem = String(params.system_instruction || '');
              return { output_text: 'Grounded brief with source evidence.' };
            },
          },
        }),
      },
    );
    const jsonStart = capturedPrompt.indexOf('{');
    assert.ok(jsonStart >= 0);
    const payload = JSON.parse(capturedPrompt.slice(jsonStart));

    assert.deepEqual(payload.aimiforecast.evidenceGuard, {
      readOnly: true,
      affectsScannerScore: false,
      affectsSlFloor: false,
      autoPromoteBlocked: true,
      confidenceCapPct: 50,
    });
    assert.deepEqual(payload.aimiforecast.forecasts[0].counterEvidence, [
      'Elevated ATR volatility across peer midcaps',
      'FII net selling in index futures',
      'Unconfirmed sector margin pressure rumor',
    ]);
    assert.deepEqual(payload.aimiforecast.forecasts[0].invalidationConditions, [
      'Daily close below ₹94 stop-loss floor',
      'Bhavcopy corporate-action discontinuity quarantine',
    ]);

    const refs = payload.aimiforecast.forecasts[0].evidenceRefs;
    assert.equal(refs[0].sourceUrl, 'https://news.example.com/rss-1');
    assert.equal(refs[0].sourceVerification, 'UNVERIFIED');
    assert.equal(refs[0].impactDirection, 'UNKNOWN');
    assert.equal(refs[1].sourceUrl, 'https://www.nseindia.com/filing-abc');
    assert.equal(refs[1].sourceVerification, 'OFFICIAL_PRIMARY');
    assert.equal(refs[1].impactDirection, 'UNKNOWN');

    assert.equal(payload.shortlistDebate.readOnly, true);
    assert.equal(payload.shortlistDebate.affectsScannerScore, false);
    assert.equal(payload.shortlistDebate.affectsSlFloor, false);
    assert.equal(payload.shortlistDebate.autoPromoteBlocked, true);
    assert.ok(payload.shortlistDebate.confidenceCapPct <= 50);
    assert.ok(payload.shortlistDebate.items.length > 0);
    assert.ok(typeof payload.shortlistDebate.items[0].invalidatingTrigger === 'string' && payload.shortlistDebate.items[0].invalidatingTrigger.length > 0);
    assert.equal(payload.shortlistDebate.items[0].sourceVerification, 'UNVERIFIED');
    assert.equal(payload.shortlistDebate.items[0].impactDirection, 'UNKNOWN');
    assert.match(capturedSystem, /UNKNOWN/);
    assert.match(capturedSystem, /UNVERIFIED/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});


test('Gemini numeric claims absent from the compact evidence are rejected to deterministic fallback', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-gemini-unsupported-number-'));
  try {
    const brief = await runSilentBrainCoordinator(
      { force: true, sendTelegram: false },
      {
        brainDir: tmpDir,
        apiKey: 'mock-unsupported-number-key',
        loadInputs: async () => makeSampleInputs('2026-12-18'),
        geminiClientFactory: () => ({
          interactions: {
            create: async () => ({
              output_text: 'This setup has 987.65% success and delivers a 98765x return.',
            }),
          },
        }),
      },
    );
    assert.equal(brief.synthesisMode, 'DETERMINISTIC_FALLBACK');
    assert.equal(/987\.65%|98765x/.test(brief.executiveBrief), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});


test('Gemini numeric grounding ignores numeric-looking dates, URLs, and identifiers', () => {
  const evidence = {
    sessionDate: '2026-12-31',
    sourceUrl: 'https://example.com/98765/filing-42',
    forecastId: '98765',
    symbol: 'ABC123',
    sampleCount: 12,
    winRatePct: 60,
  };
  assert.equal(validateGeminiBriefNumericClaims('The win rate is 98765%.', evidence), null);
  assert.equal(validateGeminiBriefNumericClaims('The sample count is 98765.', evidence), null);
  assert.equal(validateGeminiBriefNumericClaims('The sample count is 12.', evidence), 'The sample count is 12.');
  assert.equal(validateGeminiBriefNumericClaims('The win rate is 60%.', evidence), 'The win rate is 60%.');
  assert.equal(validateGeminiBriefNumericClaims('The return was -3.3%.', { returnPct: -3.3 }), 'The return was -3.3%.');
  assert.equal(validateGeminiBriefNumericClaims('The return was 3.3%.', { returnPct: -3.3 }), null);
});



test('Gemini receives dated signed FII/DII flow values and can ground negative numeric claims', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-fii-dii-context-'));
  let capturedPrompt = '';
  try {
    const inputs = makeSampleInputs('2026-12-18');
    inputs.fiiDiiFetchedAtUtc = '2026-12-18T09:30:00.000Z';
    await runSilentBrainCoordinator(
      { force: true, sendTelegram: false },
      {
        brainDir: tmpDir,
        apiKey: 'mock-fii-dii-context-key',
        loadInputs: async () => inputs,
        geminiClientFactory: () => ({
          interactions: {
            create: async (params: Record<string, unknown>) => {
              capturedPrompt = String(params.input || '');
              return { output_text: 'FII net flow was -1200 Cr and DII net flow was -350 Cr.' };
            },
          },
        }),
      },
    );
    const jsonStart = capturedPrompt.indexOf('{');
    assert.ok(jsonStart >= 0);
    const payload = JSON.parse(capturedPrompt.slice(jsonStart));
    assert.equal(payload.institutional.fiiNetCr, -1200);
    assert.equal(payload.institutional.diiNetCr, -350);
    assert.equal(payload.institutional.fiiDiiFetchedAtUtc, '2026-12-18T09:30:00.000Z');
    assert.equal(validateGeminiBriefNumericClaims(
      'FII net flow was -1200 Cr and DII net flow was -350 Cr.',
      payload,
    ), 'FII net flow was -1200 Cr and DII net flow was -350 Cr.');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Brain symbol normalization preserves the full deduplicated Scanner universe before the context cap', () => {
  const symbols = Array.from({ length: 61 }, (_, index) => `SYM${String(index + 1).padStart(2, '0')}`);
  const normalized = normalizeBrainForecastSymbols([...symbols, ' sym01 ', 'bad symbol']);
  assert.equal(normalized.length, 61);
  assert.equal(normalized[0], 'SYM01');
  assert.equal(normalized[60], 'SYM61');
});


test('Sector Watch does not duplicate leading sectors into the lagging list when coverage is small', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-sector-disjoint-'));
  try {
    const result = runSectorWatchDesk({
      sessionDate: '2026-12-18',
      liveSectorSnapshot: null,
      eodSectorSentiment: [
        { sector: 'Strong', stockCount: 5, breadthPct: 80, avgDeliveryPct: 65, avgChangePct: 2, regime: 'BULLISH' },
        { sector: 'Flat', stockCount: 5, breadthPct: 50, avgDeliveryPct: 50, avgChangePct: 0, regime: 'NEUTRAL' },
        { sector: 'Weak', stockCount: 5, breadthPct: 20, avgDeliveryPct: 40, avgChangePct: -2, regime: 'BEARISH' },
      ] as unknown as BrainDeskInputs['eodSectorSentiment'],
      announcementsSnapshot: null,
      brainDir: tmpDir,
    });
    const leaders = result.snapshot.topSectors.map((item) => item.sector);
    const laggards = result.snapshot.laggingSectors.map((item) => item.sector);
    assert.deepEqual(leaders, ['Strong', 'Flat', 'Weak']);
    assert.deepEqual(laggards, []);
    assert.equal(laggards.some((sector) => leaders.includes(sector)), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});


test('Brain does not present stale, future-dated, or invalid macro/FII-DII cache as fresh', () => {
  const now = Date.parse('2026-12-31T05:00:00.000Z');
  assert.equal(isBrainMacroCacheFresh(now - 9 * 60_000, now), true);
  assert.equal(isBrainMacroCacheFresh(now - 10 * 60_000, now), false);
  assert.equal(isBrainMacroCacheFresh(now - 24 * 60 * 60_000, now), false);
  assert.equal(isBrainMacroCacheFresh(now + 60_000, now), false);
  assert.equal(isBrainMacroCacheFresh(0, now), false);
  assert.equal(isBrainMacroCacheFresh(Number.NaN, now), false);
});
