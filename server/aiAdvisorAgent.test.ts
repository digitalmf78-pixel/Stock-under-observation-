import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { RadarLogbookEntry, RadarLogbookResponse } from '../src/types/trading.ts';
import {
  aggregateMemoryFromLogbook,
  loadAgentMemory,
  updateMemoryFromLogbook,
} from './agentMemoryStore.ts';
import {
  buildZeroFabricationContext,
  handleAdvisorChat,
  numOrUnavailable,
  valOrUnavailable,
  type AdvisorScannerContext,
} from './aiAdvisorAgent.ts';

function makeSampleEntry(overrides: Partial<RadarLogbookEntry>): RadarLogbookEntry {
  return {
    campaignId: 'c1',
    campaignNumber: 1,
    isLatestCampaign: true,
    symbol: 'TESTCO',
    companyName: 'Test Co Ltd',
    sector: 'Technology',
    marketCapCr: 12000,
    marketCapCategory: 'MID_CAP',
    radarDetectedDate: '2026-12-01',
    latestSeenDate: '2026-12-18',
    daysSeenIn21D: 4,
    datesSeenIn21D: ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-18'],
    swingTier: 'TIER_1_READY',
    inSwingRadar: true,
    sourceBadge: 'SWING_RADAR',
    swingRadarStance: 'BUY_IN_ZONE',
    swingRadarConfidence: 82,
    fundamentalStatus: 'STRONG_PASS',
    fundamentalSummary: '7/7 PASS',
    initialActionLabel: 'WAIT_PULLBACK',
    entrySetupType: 'RETEST_ENTRY',
    setupTitle: 'Retest Entry',
    plannedEntryZone: { low: 100, high: 104 },
    detectClosePrice: 108,
    latestClosePrice: 112,
    stopLoss: 96,
    target1: 116,
    target2: 124,
    riskRewardRatio: 2.0,
    observationState: 'ENTRY_TRIGGERED',
    waitWindowSessions: 5,
    sessionsElapsedSinceDetect: 5,
    sessionsWaitedForEntry: 2,
    entryTriggerDate: '2026-12-03',
    entryTriggerPrice: 102,
    dailyReturnPct: 1.5,
    cumulativeReturnPct: 9.8,
    profitLossPerShareInr: 10,
    profitLossStatus: 'PROFIT',
    t1Hit: true,
    t1HitDate: '2026-12-10',
    t2Hit: false,
    t2HitDate: null,
    slHit: false,
    slHitDate: null,
    outcomeBadge: 'T1_HIT',
    delivPer: 64,
    rvol: 1.9,
    avgTurnover20DCr: 45,
    ema21: 101.5,
    ema44: 97.2,
    stateReason: 'Triggered cleanly inside zone',
    ...overrides,
  };
}

function makeEmptyLogbook(rows: RadarLogbookEntry[]): RadarLogbookResponse {
  return {
    summary: {
      windowSessions: 21,
      windowStartDate: '2026-11-20',
      windowEndDate: '2026-12-18',
      maxWaitSessions: 5,
      totalObservations21d: rows.length,
      uniqueSymbolsCount: new Set(rows.map((r) => r.symbol)).size,
      swingRadarCount: rows.length,
      t1Count: rows.filter((r) => r.swingTier === 'TIER_1_READY').length,
      t2Count: rows.filter((r) => r.swingTier === 'TIER_2_ACCUMULATION').length,
      strongPassCount: rows.filter((r) => r.fundamentalStatus === 'STRONG_PASS').length,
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

test('agentMemoryStore aggregates 21-day logbook outcomes by setup, sector, regime, and news red-flags', () => {
  const rows: RadarLogbookEntry[] = [
    makeSampleEntry({
      symbol: 'INFY',
      sector: 'Technology',
      entrySetupType: 'RETEST_ENTRY',
      observationState: 'ENTRY_TRIGGERED',
      t1Hit: true,
      slHit: false,
      cumulativeReturnPct: 8.5,
      outcomeBadge: 'T1_HIT',
    }),
    makeSampleEntry({
      symbol: 'TCS',
      sector: 'Technology',
      entrySetupType: 'RETEST_ENTRY',
      observationState: 'ENTRY_TRIGGERED',
      t1Hit: false,
      slHit: true,
      profitLossStatus: 'LOSS',
      cumulativeReturnPct: -4.5,
      outcomeBadge: 'SL_HIT',
    }),
    makeSampleEntry({
      symbol: 'LT',
      sector: 'Industrials',
      entrySetupType: 'CONSOLIDATION_BREAKOUT',
      observationState: 'ENTRY_TRIGGERED',
      t1Hit: true,
      t2Hit: true,
      slHit: false,
      cumulativeReturnPct: 14.0,
      outcomeBadge: 'T2_HIT',
    }),
    makeSampleEntry({
      symbol: 'XYZ',
      sector: 'Energy',
      entrySetupType: 'PULLBACK_ENTRY',
      observationState: 'INVALIDATED',
      t1Hit: false,
      slHit: false,
      cumulativeReturnPct: null,
      outcomeBadge: 'INVALIDATED',
      stateReason: 'SEBI penalty warning triggered selloff',
    }),
  ];

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-mem-test-'));
  const tmpFile = path.join(tmpDir, 'agent_memory.json');
  try {
    const updated = updateMemoryFromLogbook(makeEmptyLogbook(rows), {
      marketRegime: 'BULLISH_SELECTIVE',
      newsRedFlagsBySymbol: {
        XYZ: ['Company faces regulatory probe update'],
      },
      memoryPath: tmpFile,
    });

    assert.equal(updated.totalLogbookEntriesAnalyzed, 4);
    assert.equal(updated.triggeredCount, 3);
    assert.equal(updated.evaluatedCount, 3);
    assert.equal(updated.overallWinRatePct, 66.7);
    assert.equal(updated.overallAvgReturnPct, 6);

    assert.equal(updated.setupStats.RETEST_ENTRY.winRatePct, 50);
    assert.equal(updated.setupStats.RETEST_ENTRY.avgReturnPct, 2);
    assert.equal(updated.setupStats.CONSOLIDATION_BREAKOUT.winRatePct, 100);
    assert.equal(updated.setupStats.CONSOLIDATION_BREAKOUT.t2HitCount, 1);
    assert.equal(updated.setupStats.PULLBACK_ENTRY.invalidatedCount, 1);
    assert.equal(updated.setupStats.PULLBACK_ENTRY.winRatePct, null);
    assert.equal(updated.setupStats.PULLBACK_ENTRY.avgReturnPct, null);

    assert.equal(updated.sectorPerformance.Technology.winRatePct, 50);
    assert.equal(updated.sectorPerformance.Industrials.winRatePct, 100);
    assert.equal(updated.regimeHistory.BULLISH_SELECTIVE.sessionsRecorded, 1);
    assert.ok(updated.newsRedFlags.some((f) => f.pattern === 'STATE_RISK_WARNING'));
    assert.ok(updated.newsRedFlags.some((f) => f.pattern === 'NEWS_RED_FLAG'));

    const reloaded = loadAgentMemory(tmpFile);
    assert.equal(reloaded.overallWinRatePct, 66.7);
    assert.equal(reloaded.setupStats.CONSOLIDATION_BREAKOUT.winRatePct, 100);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('agentMemoryStore never fabricates 50% or 62.5% win rates when no trades are evaluated', () => {
  const observingOnly = makeEmptyLogbook([
    makeSampleEntry({
      symbol: 'WAITCO',
      observationState: 'OBSERVING',
      entrySetupType: 'PULLBACK_ENTRY',
      t1Hit: false,
      t2Hit: false,
      slHit: false,
      cumulativeReturnPct: null,
      outcomeBadge: 'OBSERVING',
    }),
  ]);

  const memory = aggregateMemoryFromLogbook(observingOnly, null, { marketRegime: 'NEUTRAL' });
  assert.equal(memory.evaluatedCount, 0);
  assert.equal(memory.overallWinRatePct, null);
  assert.equal(memory.overallAvgReturnPct, null);
  assert.equal(memory.setupStats.PULLBACK_ENTRY.winRatePct, null);
  assert.equal(memory.setupStats.PULLBACK_ENTRY.avgReturnPct, null);
  assert.ok(memory.keyLessons.some((l) => l.includes('UNAVAILABLE')));
});

test('buildZeroFabricationContext preserves missing metrics explicitly as UNAVAILABLE', () => {
  assert.equal(valOrUnavailable(null), 'UNAVAILABLE');
  assert.equal(valOrUnavailable(undefined), 'UNAVAILABLE');
  assert.equal(valOrUnavailable(Number.NaN), 'UNAVAILABLE');
  assert.equal(valOrUnavailable(0), 0);

  const memory = aggregateMemoryFromLogbook(makeEmptyLogbook([]));
  const ctx = buildZeroFabricationContext({
    latestSessionDate: '2026-12-18',
    marketRegime: null,
    radarPicks: [
      {
        symbol: 'SPARSECO',
        companyName: 'Sparse Co',
        sector: 'IT',
        closePrice: numOrUnavailable(null),
        changePct: numOrUnavailable(1.2),
        ema21: numOrUnavailable(undefined),
        ema44: numOrUnavailable(null),
        delivPer: numOrUnavailable(null),
        rvol: numOrUnavailable(1.4),
        roePct: numOrUnavailable(null),
        rocePct: numOrUnavailable(null),
        debtToEquity: numOrUnavailable(null),
        interestCoverage: numOrUnavailable(null),
        buyZoneLow: numOrUnavailable(null),
        buyZoneHigh: numOrUnavailable(null),
        stopLoss: numOrUnavailable(null),
        target1: numOrUnavailable(null),
        target2: numOrUnavailable(null),
        setupType: 'RETEST_ENTRY',
        actionStance: 'WAIT_PULLBACK',
        fundamentalStatus: 'UNVERIFIED_BLOCKED',
        confidenceScore: numOrUnavailable(null),
      },
    ],
    requestedStocks: [],
    sectorRotation: {
      source: 'UNAVAILABLE',
      asOf: 'UNAVAILABLE',
      sectors: [],
    },
    logbookSummary: {
      windowStartDate: '2026-11-20',
      windowEndDate: '2026-12-18',
      totalObservations21d: 0,
      observingCount: 0,
      triggeredCount: 0,
      missedExpiredCount: 0,
      invalidatedCount: 0,
      triggeredWinRatePct: null,
      avgTriggeredReturnPct: null,
    },
    memory,
    recentBulkDeals: [],
  });

  assert.equal(ctx.marketRegime, 'UNAVAILABLE');
  assert.equal(ctx.topRadarPicks[0].closePrice, 'UNAVAILABLE');
  assert.equal(ctx.topRadarPicks[0].ema21, 'UNAVAILABLE');
  assert.equal(ctx.topRadarPicks[0].delivPer, 'UNAVAILABLE');
  assert.equal(ctx.topRadarPicks[0].roePct, 'UNAVAILABLE');
  assert.equal(ctx.topRadarPicks[0].rocePct, 'UNAVAILABLE');
  assert.equal(ctx.topRadarPicks[0].target1, 'UNAVAILABLE');
  assert.equal(ctx.topRadarPicks[0].target2, 'UNAVAILABLE');
  assert.equal(ctx.topRadarPicks[0].stopLoss, 'UNAVAILABLE');
  assert.equal(ctx.logbookSummary.triggeredWinRatePct, 'UNAVAILABLE');
  assert.equal(ctx.episodicMemory.overallWinRatePct, 'UNAVAILABLE');
  assert.ok(ctx.unavailableFields.includes('SPARSECO.roePct'));
  assert.ok(ctx.unavailableFields.includes('SPARSECO.target1'));
});

test('handleAdvisorChat falls back gracefully when GEMINI_API_KEY is unset and separates citations with web grounding when set', async () => {
  const sampleContext: AdvisorScannerContext = buildZeroFabricationContext({
    latestSessionDate: '2026-12-18',
    marketRegime: 'RISK_ON_SELECTIVE',
    radarPicks: [
      {
        symbol: 'RELIANCE',
        companyName: 'Reliance Industries',
        sector: 'Energy',
        closePrice: 2800,
        changePct: 1.5,
        ema21: 2760,
        ema44: 2710,
        delivPer: 61.2,
        rvol: 1.8,
        roePct: 'UNAVAILABLE',
        rocePct: 'UNAVAILABLE',
        debtToEquity: 'UNAVAILABLE',
        interestCoverage: 'UNAVAILABLE',
        buyZoneLow: 2750,
        buyZoneHigh: 2790,
        stopLoss: 2680,
        target1: 2940,
        target2: 3050,
        setupType: 'RETEST_ENTRY',
        actionStance: 'WAIT_PULLBACK',
        fundamentalStatus: 'PARTIAL',
        confidenceScore: 78,
      },
    ],
    requestedStocks: [],
    sectorRotation: {
      source: 'LIVE_DAMPED',
      asOf: '2026-12-18T10:00:00Z',
      sectors: [
        {
          sector: 'Energy',
          indexName: 'NIFTY ENERGY',
          primaryChangePct: 1.1,
          indexChangePct: 2.4,
          universeAvgChangePct: 0.23,
          heavyweightDivergenceDamped: true,
          breadthPct: 58,
          avgDeliveryPct: 55,
          rotationLabel: 'LEADING',
        },
      ],
    },
    logbookSummary: {
      windowStartDate: '2026-11-20',
      windowEndDate: '2026-12-18',
      totalObservations21d: 10,
      observingCount: 5,
      triggeredCount: 5,
      missedExpiredCount: 0,
      invalidatedCount: 0,
      triggeredWinRatePct: 60,
      avgTriggeredReturnPct: 4.5,
    },
    memory: aggregateMemoryFromLogbook(makeEmptyLogbook([])),
    recentBulkDeals: [],
  });

  // 1) Missing GEMINI_API_KEY -> graceful deterministic fallback
  const fallbackRes = await handleAdvisorChat(
    { prompt: 'Aaj ke top setups?' },
    {
      apiKey: '',
      contextBuilder: async () => sampleContext,
    }
  );
  assert.equal(fallbackRes.sourceMode, 'DETERMINISTIC_FALLBACK');
  assert.equal(fallbackRes.hasGeminiKey, false);
  assert.equal(fallbackRes.webGroundingUsed, false);
  assert.deepEqual(fallbackRes.citations, ['SCANNER_DATA', 'LOGBOOK_MEMORY']);
  assert.match(fallbackRes.answer, /GEMINI_API_KEY/);
  assert.match(fallbackRes.answer, /RELIANCE/);
  assert.match(fallbackRes.answer, /UNAVAILABLE/);
  assert.match(fallbackRes.answer, /heavyweight-damped/);

  // 2) Configured GEMINI_API_KEY + web grounding -> Interactions API url_citation separation
  const aiRes = await handleAdvisorChat(
    { prompt: 'Sector rotation overview', useWebGrounding: true },
    {
      apiKey: 'fake-unit-test-key',
      contextBuilder: async () => sampleContext,
      geminiClientFactory: () => ({
        interactions: {
          create: async (params) => {
            assert.equal(params.model, 'gemini-3.5-flash-lite');
            assert.deepEqual(params.tools, [{ type: 'google_search' }]);
            assert.equal(params.store, false);
            return {
              output_text:
                '[SCANNER DATA] Energy is +1.1% (heavyweight-damped).\n[LIVE WEB] Crude oil eased modestly.',
              steps: [
                {
                  type: 'model_output',
                  content: [
                    {
                      type: 'text',
                      text: 'Grounded reply',
                      annotations: [
                        {
                          type: 'url_citation',
                          url: 'https://www.nseindia.com/market-data',
                          title: 'NSE Market Data',
                        },
                      ],
                    },
                  ],
                },
              ],
            };
          },
        },
      }),
    }
  );

  assert.equal(aiRes.sourceMode, 'GEMINI_AI');
  assert.equal(aiRes.hasGeminiKey, true);
  assert.equal(aiRes.webGroundingUsed, true);
  assert.deepEqual(aiRes.citations, ['SCANNER_DATA', 'LOGBOOK_MEMORY', 'LIVE_WEB']);
  assert.equal(aiRes.groundingSources.length, 1);
  assert.equal(aiRes.groundingSources[0].url, 'https://www.nseindia.com/market-data');

  // 3) Upstream Gemini hang -> fast timeout fallback with honest reason
  const timedOutRes = await handleAdvisorChat(
    { prompt: 'Aaj ke top setups?' },
    {
      apiKey: 'fake-unit-test-key',
      timeoutMs: 30,
      contextBuilder: async () => sampleContext,
      geminiClientFactory: () => ({
        interactions: {
          create: () => new Promise(() => {}),
        },
      }),
    }
  );
  assert.equal(timedOutRes.sourceMode, 'DETERMINISTIC_FALLBACK');
  assert.equal(timedOutRes.hasGeminiKey, true);
  assert.match(timedOutRes.fallbackReason || '', /timed out/i);
  assert.match(timedOutRes.answer, /RELIANCE/);
});
