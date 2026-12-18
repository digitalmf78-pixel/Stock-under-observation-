import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  FundamentalProfile,
  RadarLogbookEntry,
  RadarLogbookResponse,
} from '../src/types/trading.ts';
import {
  runInstitutionalDesk,
  runRadarLogbookDesk,
  runSectorWatchDesk,
  runVolatilityBreakoutDesk,
  type BrainDeskInputs,
} from './brainDepartments.ts';
import { loadCachedBrainBrief, runSilentBrainCoordinator } from './brainCoordinator.ts';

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
    assert.match(i1.snapshot.bulkDealProvenance, /T-1 Close/);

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

test('server.ts has live runtime callers wired for brainCoordinator (zero dead code)', () => {
  const serverSrc = fs.readFileSync(path.join(process.cwd(), 'server.ts'), 'utf-8');
  assert.match(serverSrc, /import\s+\{\s*loadCachedBrainBrief,\s*runSilentBrainCoordinator\s*\}\s+from\s+'\.\/server\/brainCoordinator\.ts'/);
  assert.match(serverSrc, /app\.get\('\/api\/brain\/brief'/);
  assert.match(serverSrc, /app\.post\('\/api\/brain\/run'/);
  assert.match(serverSrc, /runSilentBrainCoordinator\(\{/);
});
