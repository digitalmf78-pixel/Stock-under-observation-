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
  runStrategyDiscoveryDesk,
  runVolatilityBreakoutDesk,
  type BrainDeskInputs,
} from './brainDepartments.ts';
import { loadCachedBrainBrief, runSilentBrainCoordinator } from './brainCoordinator.ts';
import {
  resetTelegramAlertsDedupForTesting,
  sendBrainDailyDigestTelegramAlert,
} from './telegramAlerts.ts';
import { createExpressApp } from '../server.ts';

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
  assert.match(serverSrc, /app\.post\(\s*'\/api\/brain\/run'/);
  assert.match(serverSrc, /runSilentBrainCoordinator\(\{/);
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
    assert.match(res.snapshot.findings[1], /1\/3737 deal\(s\) \(truncated\)/);
    assert.match(res.snapshot.findings[2], /UNAVAILABLE/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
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
    assert.match(res.snapshot.findings[2], /13 negative\/risk alert filing\(s\)/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('sendBrainDailyDigestTelegramAlert sends plain text without legacy Markdown parse_mode', async () => {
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
    });
    assert.equal(ok, true);
    assert.equal(sentBodies.length, 1);
    const body = sentBodies[0];
    assert.equal('parse_mode' in body, false);
    assert.match(String(body.text), /CAUTION_50_PCT/);
    assert.match(String(body.text), /EOD_FALLBACK/);
    assert.match(String(body.text), /OBSERVING -> ENTRY_TRIGGERED/);
  } finally {
    resetTelegramAlertsDedupForTesting();
    globalThis.fetch = origFetch;
    if (origToken === undefined) delete process.env.TELEGRAM_BOT_TOKEN;
    else process.env.TELEGRAM_BOT_TOKEN = origToken;
    if (origChat === undefined) delete process.env.TELEGRAM_CHAT_ID;
    else process.env.TELEGRAM_CHAT_ID = origChat;
  }
});

test('POST /api/brain/run rejects unauthenticated { force: true } when admin passcode is configured', async () => {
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
  const url = `http://127.0.0.1:${address.port}/api/brain/run`;

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ force: true }),
    });
    assert.equal(res.status, 401);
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
    assert.equal(sparseRes.snapshot.proposedStrategies.length, 3);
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
          delivPer: 72,
          plannedEntryZone: { low: 100, high: 102 }, // 2% tight base
          observationState: 'ENTRY_TRIGGERED',
          t1Hit: true,
          slHit: false,
          profitLossStatus: 'PROFIT',
        })
      ),
      makeLogbookRow({
        symbol: 'HLTH5',
        sector: 'Healthcare',
        delivPer: 68,
        plannedEntryZone: { low: 100, high: 102 },
        observationState: 'ENTRY_TRIGGERED',
        t1Hit: false,
        slHit: true,
        profitLossStatus: 'LOSS',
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
        date: '2026-12-20',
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
              return { output_text: 'Compact 5-department brief verified.' };
            },
          },
        }),
        loadInputs: async () => makeSampleInputs('2026-12-18'),
      }
    );

    assert.ok(brief.departments.strategyDiscoveryDesk);
    assert.equal(brief.departments.strategyDiscoveryDesk.proposedStrategies.length, 3);
    assert.equal(brief.synthesisMode, 'GEMINI_AI');
    assert.ok(capturedInput.includes('strategyDiscovery'));
    assert.ok(Buffer.byteLength(capturedInput, 'utf-8') < 4096);

    const cached = loadCachedBrainBrief(tmpDir);
    assert.ok(cached.departments.strategyDiscoveryDesk);
    assert.equal(cached.departments.strategyDiscoveryDesk.proposedStrategies.length, 3);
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


