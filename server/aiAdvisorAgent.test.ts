import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { LiveSectorIndexItem, LiveSectorRotationResponse, SectorSentimentItem, RadarLogbookEntry, RadarLogbookResponse } from '../src/types/trading.ts';
import {
  aggregateMemoryFromLogbook,
  loadAgentMemory,
  updateMemoryFromLogbook,
} from './agentMemoryStore.ts';
import {
  buildZeroFabricationContext,
  computeEodAtr14,
  evaluateAdvisorFilingSignal,
  evaluateSpikeAnalogSummary,
  evaluateSupportBuyGate,
  formatAvwapBriefSnippet,
  formatRiskPlanSnippet,
  handleAdvisorChat,
  numOrUnavailable,
  resolveNseFilingsStatus,
  resolveAdvisorSectorRotation,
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

    assert.equal(updated.persistenceStatus, 'PERSISTED');
    assert.equal(updated.persistenceError, null);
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
  assert.equal(memory.keyLessons.some((l) => l.includes('Top observed setup:')), false);
});

test('agentMemoryStore labels a single resolved setup as low-sample instead of top-ranked', () => {
  const oneResolved = makeEmptyLogbook([
    makeSampleEntry({
      symbol: 'ONECO',
      entrySetupType: 'PULLBACK_ENTRY',
      observationState: 'ENTRY_TRIGGERED',
      t1Hit: true,
      t2Hit: false,
      slHit: false,
      cumulativeReturnPct: 2,
      outcomeBadge: 'T1_HIT',
    }),
  ]);
  const memory = aggregateMemoryFromLogbook(oneResolved);
  assert.ok(memory.keyLessons.some((l) => l.includes('Low-sample setup observation only')));
  assert.equal(memory.keyLessons.some((l) => l.includes('Top observed setup:')), false);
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
    forecastContext: {
      schemaVersion: 1,
      status: 'AVAILABLE',
      generatedAtUtc: '2026-12-18T11:00:00.000Z',
      asOfCutoffUtc: '2026-12-18T11:00:00.000Z',
      requestedSymbols: ['RELIANCE'],
      forecasts: [{
        forecastId: 'f'.repeat(64),
        symbol: 'RELIANCE',
        horizon: 3,
        target: 'CLOSE_ABOVE_BASELINE',
        probabilityPct: 62,
        confidenceInterval95Pct: { lowerPct: 48, upperPct: 74 },
        effectiveSampleSize: 54,
        sampleCount: 120,
        distinctSymbolCount: 30,
        sampleQuality: 'PROVISIONAL',
        modelId: 'price-analogue',
        modelVersion: 'v1',
        issuedAtUtc: '2026-12-18T10:00:00.000Z',
        asOfSessionDate: '2026-12-18',
        trainingDataCutoffDate: '2026-12-18',
        trainingDatasetHash: 'a'.repeat(64),
        lifecycle: 'ISSUED',
        resolvedOutcome: null,
        resolvedAtUtc: null,
        exitSessionDate: null,
        evidenceRefs: [],
        limitations: ['price-only model'],
        counterEvidence: ['mixed market breadth'],
        invalidationConditions: ['data quality failure'],
      }],
      calibration: [],
      truncated: false,
      limitations: ['Calibration diagnostics are descriptive only.'],
    },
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
  assert.match(fallbackRes.answer, /AIMI Forecast Context/);
  assert.match(fallbackRes.answer, /RELIANCE 3 sessions: 62%/);
  assert.match(fallbackRes.answer, /CLOSE_ABOVE_BASELINE/);
  assert.match(fallbackRes.answer, /Calibration diagnostics are descriptive only/);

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
            assert.match(JSON.stringify(params.input), /CLOSE_ABOVE_BASELINE/);
            assert.match(JSON.stringify(params.input), /62/);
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

test('evaluateAdvisorFilingSignal maps UNAVAILABLE filings to FILINGS_UNAVAILABLE with confidence cap instead of confirmed FADE_RISK', () => {
  const spikeWhenUnavailable = evaluateAdvisorFilingSignal({
    symbol: 'SPIKECO',
    nseAnnouncementsStatus: 'UNAVAILABLE',
    changePct: 6.4,
    rvol: 2.8,
    matchedAnnouncements: [],
    recentHeadlines: [],
    recentBulkDeals: [],
    rawConfidence: 84,
    actionStance: 'BUY_IN_ZONE',
  });
  assert.equal(spikeWhenUnavailable.filingStatus, 'FILINGS_UNAVAILABLE');
  assert.equal(spikeWhenUnavailable.filingFlag, 'FILINGS_UNAVAILABLE');
  assert.equal(spikeWhenUnavailable.verdict, 'FILINGS_UNAVAILABLE');
  assert.notEqual(spikeWhenUnavailable.verdict, 'FADE_RISK');
  assert.equal(spikeWhenUnavailable.unverifiedSpike, true);
  assert.equal(spikeWhenUnavailable.confidenceCap, 55);
  assert.equal(spikeWhenUnavailable.effectiveConfidence, 55);

  const spikeWithUnverifiedRssWhenBreakerOpen = evaluateAdvisorFilingSignal({
    symbol: 'RSSSPIKE',
    nseAnnouncementsStatus: 'CIRCUIT_OPEN',
    changePct: 4.2,
    rvol: 2.1,
    matchedAnnouncements: [{ verified: false, source: 'RSS_NEWS', sentiment: 'POSITIVE' }],
    rawConfidence: 80,
    actionStance: 'WAIT_PULLBACK',
  });
  assert.equal(spikeWithUnverifiedRssWhenBreakerOpen.verdict, 'FILINGS_UNAVAILABLE');
  assert.equal(spikeWithUnverifiedRssWhenBreakerOpen.unverifiedSpike, true);
  assert.equal(spikeWithUnverifiedRssWhenBreakerOpen.confidenceCap, 65);
  assert.equal(spikeWithUnverifiedRssWhenBreakerOpen.effectiveConfidence, 65);

  const unverifiedSpikeWhenNseOk = evaluateAdvisorFilingSignal({
    symbol: 'NOCATSPIKE',
    nseAnnouncementsStatus: 'OK',
    changePct: 5.5,
    rvol: 2.5,
    matchedAnnouncements: [],
    recentHeadlines: [],
    recentBulkDeals: [],
    rawConfidence: 76,
  });
  assert.equal(unverifiedSpikeWhenNseOk.filingStatus, 'NO_CATALYST_CONFIRMED');
  assert.equal(unverifiedSpikeWhenNseOk.filingFlag, 'UNVERIFIED_SPIKE');
  assert.equal(unverifiedSpikeWhenNseOk.verdict, 'FADE_RISK');
  assert.equal(unverifiedSpikeWhenNseOk.confidenceCap, 50);
  assert.equal(unverifiedSpikeWhenNseOk.effectiveConfidence, 50);

  const confirmedNegativeRisk = evaluateAdvisorFilingSignal({
    symbol: 'RISKCO',
    nseAnnouncementsStatus: 'UNAVAILABLE',
    changePct: 4.0,
    rvol: 2.0,
    newsRiskAlert: true,
    rawConfidence: 70,
  });
  assert.equal(confirmedNegativeRisk.verdict, 'FADE_RISK');
  assert.equal(confirmedNegativeRisk.confidenceCap, 45);
  assert.equal(confirmedNegativeRisk.effectiveConfidence, 45);

  assert.equal(resolveNseFilingsStatus(null), 'UNAVAILABLE');
});

test('handleAdvisorChat surfaces FILINGS_UNAVAILABLE status and capped confidence in brief when NSE filings feed is down', async () => {
  const filingsDownContext = buildZeroFabricationContext({
    latestSessionDate: '2026-12-18',
    marketRegime: 'NEUTRAL',
    radarPicks: [
      {
        symbol: 'BEL',
        companyName: 'Bharat Electronics Ltd',
        sector: 'Capital Goods',
        closePrice: 300,
        changePct: 4.5,
        ema21: 290,
        ema44: 280,
        delivPer: 64,
        rvol: 2.3,
        roePct: 24,
        rocePct: 31,
        debtToEquity: 0,
        interestCoverage: 40,
        buyZoneLow: 290,
        buyZoneHigh: 298,
        stopLoss: 278,
        target1: 318,
        target2: 332,
        setupType: 'PULLBACK_IN_UPTREND',
        actionStance: 'WAIT_PULLBACK',
        fundamentalStatus: 'STRONG_PASS',
        confidenceScore: 82,
        filingFlag: 'FILINGS_UNAVAILABLE',
        verdict: 'FILINGS_UNAVAILABLE',
        unverifiedSpike: true,
        cappedConfidenceScore: 55,
      },
    ],
    requestedStocks: [],
    sectorRotation: { source: 'EOD_FALLBACK', asOf: '2026-12-18', sectors: [] },
    announcementsMeta: {
      nseAnnouncementsStatus: 'UNAVAILABLE',
      filingsFlag: 'FILINGS_UNAVAILABLE',
      lastFetchedAt: '2026-12-18T12:00:00.000Z',
      scope: 'SHORTLIST_ONLY',
      confidenceCapApplied: 65,
    },
    logbookSummary: {
      windowStartDate: '2026-11-20',
      windowEndDate: '2026-12-18',
      totalObservations21d: 1,
      observingCount: 1,
      triggeredCount: 0,
      missedExpiredCount: 0,
      invalidatedCount: 0,
      triggeredWinRatePct: null,
      avgTriggeredReturnPct: null,
    },
    memory: aggregateMemoryFromLogbook(makeEmptyLogbook([])),
    recentBulkDeals: [],
  });

  const res = await handleAdvisorChat(
    { prompt: 'Check BEL setup' },
    { apiKey: '', contextBuilder: async () => filingsDownContext }
  );
  assert.match(res.answer, /FILINGS_UNAVAILABLE/);
  assert.match(res.answer, /NOT treated as confirmed FADE_RISK/);
  assert.match(res.answer, /55%/);
  assert.match(res.answer, /UNVERIFIED SPIKE/);
});

test('evaluateSupportBuyGate flags whipsaw-prone names, caps LOW_SAMPLE/unverified spikes, and never coerces null confidence', () => {
  // 1. Whipsaw-prone stock with adequate sample size -> 2-bar hold / wider structural stop + cap 55
  const whipsaw = evaluateSupportBuyGate({
    symbol: 'WHIPCO',
    supportBehavior: {
      medianPullbackDepthPct: -5.4,
      p75PullbackDepthPct: -7.8,
      medianRecoverySessions: 6,
      slFailureRatePct: 68.5,
      fastSl1to2dSharePct: 31.0,
      whipsawPos21SharePct: 27.5,
      sampleSize: 12,
      sampleFlag: 'OK',
    },
    unverifiedSpike: false,
    rawConfidence: 84,
  });
  assert.equal(whipsaw.whipsawProne, true);
  assert.equal(whipsaw.recommendedEntryRule, 'TWO_BAR_HOLD_WIDER_STOP');
  assert.equal(whipsaw.confidenceCap, 55);
  assert.equal(whipsaw.effectiveConfidence, 55);
  assert.ok(whipsaw.flags.includes('WHIPSAW_PRONE'));
  assert.match(whipsaw.suggestedStopReview ?? '', /2-bar close hold/);
  assert.match(whipsaw.suggestedStopReview ?? '', /-7\.8%/);

  // 2. LOW_SAMPLE (n < 5) with null rawConfidence -> caps at 60, preserves null effectiveConfidence (zero coercion)
  const lowSample = evaluateSupportBuyGate({
    symbol: 'NEWCO',
    supportBehavior: {
      medianPullbackDepthPct: -4.1,
      p75PullbackDepthPct: -4.9,
      medianRecoverySessions: null,
      slFailureRatePct: 50,
      fastSl1to2dSharePct: 50,
      whipsawPos21SharePct: null,
      sampleSize: 2,
      sampleFlag: 'LOW_SAMPLE',
    },
    unverifiedSpike: false,
    rawConfidence: null,
  });
  assert.equal(lowSample.sampleFlag, 'LOW_SAMPLE');
  assert.equal(lowSample.confidenceCap, 60);
  assert.equal(lowSample.effectiveConfidence, null);
  assert.ok(lowSample.flags.includes('LOW_SAMPLE'));

  // 3. Unverified/no-catalyst spike + whipsaw -> AVOID_UNTIL_CONFIRMED + cap 50
  const unverifiedWhipsaw = evaluateSupportBuyGate({
    symbol: 'SPIKECO',
    supportBehavior: {
      medianPullbackDepthPct: -5.0,
      p75PullbackDepthPct: -6.8,
      medianRecoverySessions: 8,
      slFailureRatePct: 72,
      fastSl1to2dSharePct: 35,
      whipsawPos21SharePct: 24,
      sampleSize: 9,
      sampleFlag: 'OK',
    },
    unverifiedSpike: true,
    rawConfidence: 78,
  });
  assert.equal(unverifiedWhipsaw.recommendedEntryRule, 'AVOID_UNTIL_CONFIRMED');
  assert.equal(unverifiedWhipsaw.confidenceCap, 50);
  assert.equal(unverifiedWhipsaw.effectiveConfidence, 50);
  assert.ok(unverifiedWhipsaw.flags.includes('UNVERIFIED_SPIKE'));
  assert.ok(unverifiedWhipsaw.flags.includes('WHIPSAW_PRONE'));

  // 4. Clean stock with OK sample & low SL failure -> STANDARD_RECLAIM, uncapped
  const clean = evaluateSupportBuyGate({
    symbol: 'CLEANCO',
    supportBehavior: {
      medianPullbackDepthPct: -3.2,
      p75PullbackDepthPct: -4.5,
      medianRecoverySessions: 4,
      slFailureRatePct: 35,
      fastSl1to2dSharePct: 10,
      whipsawPos21SharePct: 12,
      sampleSize: 14,
      sampleFlag: 'OK',
    },
    unverifiedSpike: false,
    rawConfidence: 82,
  });
  assert.equal(clean.whipsawProne, false);
  assert.equal(clean.recommendedEntryRule, 'STANDARD_RECLAIM');
  assert.equal(clean.confidenceCap, null);
  assert.equal(clean.effectiveConfidence, 82);
  assert.equal(clean.flags.length, 0);
});

test('evaluateSpikeAnalogSummary enforces LOW_SAMPLE cap, preserves null/UNAVAILABLE outcomes, and surfaces analogs in brief', async () => {
  const unavailableSummary = evaluateSpikeAnalogSummary(null, true);
  assert.equal(unavailableSummary.sampleFlag, 'UNAVAILABLE');
  assert.equal(unavailableSummary.medianForward5dPct, 'UNAVAILABLE');
  assert.equal(unavailableSummary.medianMaePct, 'UNAVAILABLE');
  assert.equal(unavailableSummary.confidenceCap, 55);

  const lowSampleNullOutcomes = evaluateSpikeAnalogSummary(
    {
      analogCount: 0,
      totalSpikeEvents: 2,
      avgForward5dPct: null,
      medianForward5dPct: null,
      medianMaePct: null,
      lowSample: true,
      sampleFlag: 'LOW_SAMPLE',
      matchingCases: [],
    },
    true
  );
  assert.equal(lowSampleNullOutcomes.sampleFlag, 'LOW_SAMPLE');
  assert.equal(lowSampleNullOutcomes.medianForward5dPct, 'UNAVAILABLE');
  assert.equal(lowSampleNullOutcomes.medianMaePct, 'UNAVAILABLE');
  assert.equal(lowSampleNullOutcomes.confidenceCap, 50);

  const okSummary = evaluateSpikeAnalogSummary(
    {
      analogCount: 6,
      totalSpikeEvents: 6,
      avgForward5dPct: 4.5,
      medianForward5dPct: 4.1,
      medianMaePct: -2.3,
      lowSample: false,
      sampleFlag: 'OK',
      matchingCases: [],
    },
    false
  );
  assert.equal(okSummary.sampleFlag, 'OK');
  assert.equal(okSummary.medianForward5dPct, 4.1);
  assert.equal(okSummary.medianMaePct, -2.3);
  assert.equal(okSummary.confidenceCap, null);

  const ctx = buildZeroFabricationContext({
    latestSessionDate: '2026-12-18',
    marketRegime: 'NEUTRAL',
    radarPicks: [
      {
        symbol: 'SPIKECO',
        companyName: 'Spike Co Ltd',
        sector: 'Pharma',
        closePrice: 500,
        changePct: 4.8,
        ema21: 480,
        ema44: 465,
        delivPer: 58,
        rvol: 2.6,
        roePct: 18,
        rocePct: 22,
        debtToEquity: 0.1,
        interestCoverage: 20,
        buyZoneLow: 480,
        buyZoneHigh: 495,
        stopLoss: 460,
        target1: 530,
        target2: 560,
        setupType: 'CONSOLIDATION_BREAKOUT',
        actionStance: 'WAIT_PULLBACK',
        fundamentalStatus: 'STRONG_PASS',
        confidenceScore: 80,
        spikeAnalogs: lowSampleNullOutcomes,
      },
    ],
    requestedStocks: [],
    sectorRotation: { source: 'EOD_FALLBACK', asOf: '2026-12-18', sectors: [] },
    logbookSummary: {
      windowStartDate: '2026-11-20',
      windowEndDate: '2026-12-18',
      totalObservations21d: 1,
      observingCount: 1,
      triggeredCount: 0,
      missedExpiredCount: 0,
      invalidatedCount: 0,
      triggeredWinRatePct: null,
      avgTriggeredReturnPct: null,
    },
    memory: aggregateMemoryFromLogbook(makeEmptyLogbook([])),
    recentBulkDeals: [],
  });

  const res = await handleAdvisorChat(
    { prompt: 'Check SPIKECO analogs' },
    { apiKey: '', contextBuilder: async () => ctx }
  );
  assert.match(res.answer, /Spike Analogs: n=0 \[LOW_SAMPLE\], Med 5D UNAVAILABLE, Med MAE UNAVAILABLE/);
});

test('advisor surfaces EOD_TYPICAL_PRICE_AVWAP_PROXY without overriding confidence caps or quarantined zero credit', async () => {
  const avwapReclaim = {
    proxyLabel: 'EOD_TYPICAL_PRICE_AVWAP_PROXY' as const,
    asOfDate: '2026-12-18',
    closePrice: 909.55,
    sampleFlag: 'OK' as const,
    status: 'OK' as const,
    anchors: {
      HIGH_RVOL_BRK_2BAR: {
        anchorType: 'HIGH_RVOL_BRK_2BAR' as const,
        anchorDate: '2026-12-03',
        avwap: 877.15,
        distancePct: 3.69,
        retestState: 'RETEST_RECLAIM' as const,
        barsSinceAnchor: 11,
        holdConfirmed2Bar: true,
        sampleFlag: 'OK' as const,
      },
      SWING_LOW20_2BAR: {
        anchorType: 'SWING_LOW20_2BAR' as const,
        anchorDate: '2026-11-19',
        avwap: 860.98,
        distancePct: 5.64,
        retestState: 'ABOVE' as const,
        barsSinceAnchor: 20,
        holdConfirmed2Bar: true,
        sampleFlag: 'OK' as const,
      },
    },
    primaryAnchor: 'HIGH_RVOL_BRK_2BAR' as const,
    primaryAvwap: 877.15,
    primaryDistancePct: 3.69,
    primaryRetestState: 'RETEST_RECLAIM' as const,
  };

  const avwapQuarantined = {
    proxyLabel: 'EOD_TYPICAL_PRICE_AVWAP_PROXY' as const,
    asOfDate: '2026-12-18',
    closePrice: null,
    sampleFlag: 'QUARANTINED' as const,
    status: 'QUARANTINED' as const,
    anchors: {
      HIGH_RVOL_BRK_2BAR: {
        anchorType: 'HIGH_RVOL_BRK_2BAR' as const,
        anchorDate: null,
        avwap: null,
        distancePct: null,
        retestState: 'QUARANTINED' as const,
        barsSinceAnchor: null,
        holdConfirmed2Bar: null,
        sampleFlag: 'QUARANTINED' as const,
      },
      SWING_LOW20_2BAR: {
        anchorType: 'SWING_LOW20_2BAR' as const,
        anchorDate: null,
        avwap: null,
        distancePct: null,
        retestState: 'QUARANTINED' as const,
        barsSinceAnchor: null,
        holdConfirmed2Bar: null,
        sampleFlag: 'QUARANTINED' as const,
      },
    },
    primaryAnchor: null,
    primaryAvwap: null,
    primaryDistancePct: null,
    primaryRetestState: 'QUARANTINED' as const,
  };

  assert.match(
    formatAvwapBriefSnippet(avwapReclaim),
    /EOD_TYPICAL_PRICE_AVWAP_PROXY, HIGH_RVOL_BRK_2BAR @ 2026-12-03\): ₹877\.15 \(\+3\.69%\) \[RETEST_RECLAIM\]/
  );
  assert.match(formatAvwapBriefSnippet(avwapQuarantined), /EOD_TYPICAL_PRICE_AVWAP_PROXY\): QUARANTINED/);

  const whipsawGate = evaluateSupportBuyGate({
    symbol: 'FORTIS',
    supportBehavior: {
      medianPullbackDepthPct: -5.2,
      p75PullbackDepthPct: -7.1,
      medianRecoverySessions: 6,
      slFailureRatePct: 80,
      fastSl1to2dSharePct: 30,
      whipsawPos21SharePct: 40,
      sampleSize: 10,
      sampleFlag: 'OK',
    },
    unverifiedSpike: false,
    rawConfidence: 88,
  });
  assert.equal(whipsawGate.confidenceCap, 55);
  assert.equal(whipsawGate.effectiveConfidence, 55);

  const ctx = buildZeroFabricationContext({
    latestSessionDate: '2026-12-18',
    marketRegime: 'NEUTRAL',
    radarPicks: [
      {
        symbol: 'FORTIS',
        companyName: 'Fortis Healthcare',
        sector: 'Healthcare',
        closePrice: 909.55,
        changePct: 1.66,
        ema21: 880,
        ema44: 840,
        delivPer: 58,
        rvol: 1.4,
        roePct: 12,
        rocePct: 14,
        debtToEquity: 0.2,
        interestCoverage: 8,
        buyZoneLow: 865,
        buyZoneHigh: 885,
        stopLoss: 802.93,
        target1: 960,
        target2: 1010,
        setupType: 'RETEST_ENTRY',
        actionStance: 'WAIT_PULLBACK',
        fundamentalStatus: 'STRONG_PASS',
        confidenceScore: 88,
        cappedConfidenceScore: whipsawGate.effectiveConfidence ?? 'UNAVAILABLE',
        supportBuyGate: whipsawGate,
        avwapProxy: avwapReclaim,
      },
    ],
    requestedStocks: [
      {
        symbol: 'SPAL',
        companyName: 'S.P. Apparels',
        sector: 'Textiles',
        latestDate: '2026-12-18',
        closePrice: 214,
        ema21: 'UNAVAILABLE',
        ema44: 'UNAVAILABLE',
        delivPer: 40,
        rvol: 'UNAVAILABLE',
        swingTier: 'QUARANTINED',
        roePct: 'UNAVAILABLE',
        rocePct: 'UNAVAILABLE',
        debtToEquity: 'UNAVAILABLE',
        interestCoverage: 'UNAVAILABLE',
        operatingCashFlowInr: 'UNAVAILABLE',
        fundamentalSource: 'UNAVAILABLE',
        newsRiskAlert: 'UNAVAILABLE',
        recentHeadlines: [],
        recentBulkDeals: [],
        avwapProxy: avwapQuarantined,
      },
    ],
    sectorRotation: { source: 'EOD_FALLBACK', asOf: '2026-12-18', sectors: [] },
    logbookSummary: {
      windowStartDate: '2026-11-20',
      windowEndDate: '2026-12-18',
      totalObservations21d: 1,
      observingCount: 1,
      triggeredCount: 0,
      missedExpiredCount: 0,
      invalidatedCount: 0,
      triggeredWinRatePct: null,
      avgTriggeredReturnPct: null,
    },
    memory: aggregateMemoryFromLogbook(makeEmptyLogbook([])),
    recentBulkDeals: [],
  });

  const detRes = await handleAdvisorChat(
    { prompt: 'Check FORTIS and SPAL' },
    { apiKey: '', contextBuilder: async () => ctx }
  );
  assert.match(detRes.answer, /Conf 55% \(capped: WHIPSAW_PRONE\)/);
  assert.match(detRes.answer, /AVWAP\(EOD_TYPICAL_PRICE_AVWAP_PROXY, HIGH_RVOL_BRK_2BAR @ 2026-12-03\): ₹877\.15 \(\+3\.69%\) \[RETEST_RECLAIM\]/);
  assert.match(detRes.answer, /SPAL[\s\S]*AVWAP\(EOD_TYPICAL_PRICE_AVWAP_PROXY\): QUARANTINED/);

  // Verify Gemini instruction explicitly includes the proxy label & cap rule
  let seenSysInstruction = '';
  await handleAdvisorChat(
    { prompt: 'Check FORTIS' },
    {
      apiKey: 'fake-unit-test-key',
      contextBuilder: async () => ctx,
      geminiClientFactory: () => ({
        interactions: {
          create: async (params) => {
            seenSysInstruction = String(params.system_instruction || '');
            return { output_text: '[SCANNER DATA] FORTIS AVWAP verified.' };
          },
        },
      }),
    }
  );
  assert.match(seenSysInstruction, /EOD_TYPICAL_PRICE_AVWAP_PROXY/);
  assert.match(seenSysInstruction, /WHIPSAW_PRONE \(55%\)/);
  assert.match(seenSysInstruction, /LOW_SAMPLE \(60%\)/);
  assert.match(seenSysInstruction, /FILINGS_UNAVAILABLE \(55%\)/);
  assert.match(seenSysInstruction, /UNVERIFIED_SPIKE \(50%\)/);
});

test('computeEodAtr14 and formatRiskPlanSnippet handle ATR floors, 30/70 splits, cap tiers, and quarantined suppression correctly', () => {
  const bars = Array.from({ length: 25 }, (_, i) => ({
    date: `2026-11-${String(i + 1).padStart(2, '0')}`,
    symbol: 'TESTCO',
    series: 'EQ',
    open: 100 + i,
    high: 105 + i,
    low: 98 + i,
    close: 102 + i,
    prevClose: 100 + i,
    avgPrice: 101 + i,
    volume: 200_000,
    turnoverLacs: 2000,
    trades: 500,
    delivQty: 100_000,
    delivPer: 50,
  }));

  const atr = computeEodAtr14(bars, '2026-11-25');
  assert.ok(atr !== null && Number.isFinite(atr) && atr > 0);

  const shortBars = bars.slice(0, 10);
  assert.equal(computeEodAtr14(shortBars, '2026-11-10'), null);

  const avwapClean = {
    proxyLabel: 'EOD_TYPICAL_PRICE_AVWAP_PROXY' as const,
    asOfDate: '2026-11-25',
    closePrice: 120,
    sampleFlag: 'OK' as const,
    status: 'OK' as const,
    anchors: {
      HIGH_RVOL_BRK_2BAR: {
        anchorType: 'HIGH_RVOL_BRK_2BAR' as const,
        anchorDate: '2026-11-15',
        avwap: 115,
        distancePct: 4.35,
        retestState: 'RETEST_RECLAIM' as const,
        barsSinceAnchor: 10,
        holdConfirmed2Bar: true,
        sampleFlag: 'OK' as const,
      },
      SWING_LOW20_2BAR: {
        anchorType: 'SWING_LOW20_2BAR' as const,
        anchorDate: '2026-11-10',
        avwap: 112,
        distancePct: 7.14,
        retestState: 'ABOVE' as const,
        barsSinceAnchor: 15,
        holdConfirmed2Bar: true,
        sampleFlag: 'OK' as const,
      },
    },
    primaryAnchor: 'HIGH_RVOL_BRK_2BAR' as const,
    primaryAvwap: 115,
    primaryDistancePct: 4.35,
    primaryRetestState: 'RETEST_RECLAIM' as const,
  };

  const planClean = formatRiskPlanSnippet({
    avwapProxy: avwapClean,
    supportBuyGate: {
      whipsawProne: false,
      recommendedEntryRule: 'STANDARD_RECLAIM',
      suggestedStopReview: null,
      sampleSize: 10,
      sampleFlag: 'OK',
      unverifiedSpike: false,
      rawConfidence: 85,
      confidenceCap: null,
      effectiveConfidence: 85,
      flags: [],
      note: 'OK',
    },
    history: bars,
    asOfDate: '2026-11-25',
  });
  assert.match(planClean, /RiskPlan: 30\/70 split \(30% 1-bar reclaim, 70% 2-bar hold\)/);
  assert.match(planClean, /Invalidation Floor: ₹/);

  const planCapped = formatRiskPlanSnippet({
    avwapProxy: avwapClean,
    supportBuyGate: {
      whipsawProne: true,
      recommendedEntryRule: 'TWO_BAR_HOLD_WIDER_STOP',
      suggestedStopReview: 'Wider stop',
      sampleSize: 10,
      sampleFlag: 'OK',
      unverifiedSpike: false,
      rawConfidence: 85,
      confidenceCap: 55,
      effectiveConfidence: 55,
      flags: ['WHIPSAW_PRONE'],
      note: 'Whipsaw prone',
    },
    history: bars,
    asOfDate: '2026-11-25',
  });
  assert.match(planCapped, /RiskPlan: 2-bar hold \/ reduced size \(capped: WHIPSAW_PRONE\)/);
  assert.match(planCapped, /caps NOT raised/);

  const planQuarantined = formatRiskPlanSnippet({
    avwapProxy: {
      ...avwapClean,
      status: 'QUARANTINED',
      primaryRetestState: 'QUARANTINED',
    },
    supportBuyGate: null,
    history: bars,
    asOfDate: '2026-11-25',
  });
  assert.match(planQuarantined, /QUARANTINED \/ UNAVAILABLE — no tranche sizing or analog credit/);
});



test('agentMemoryStore rejects parseable but malformed nested memory records', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-mem-schema-'));
  const tmpFile = path.join(tmpDir, 'agent_memory.json');
  try {
    updateMemoryFromLogbook(makeEmptyLogbook([]), { memoryPath: tmpFile });
    const valid = JSON.parse(fs.readFileSync(tmpFile, 'utf-8')) as Record<string, unknown>;
    fs.writeFileSync(tmpFile, JSON.stringify({ ...valid, setupStats: [] }), 'utf-8');
    const reloaded = loadAgentMemory(tmpFile);
    assert.deepEqual(reloaded.setupStats, {});
    assert.equal(reloaded.totalLogbookEntriesAnalyzed, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('agentMemoryStore reports when computed memory could not be persisted', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-mem-write-failure-'));
  try {
    const result = updateMemoryFromLogbook(makeEmptyLogbook([]), { memoryPath: tmpDir });
    assert.equal(result.persistenceStatus, 'NOT_PERSISTED');
    assert.equal(typeof result.persistenceError, 'string');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});


test('advisor sector context uses observed session, constituent changes and dated EOD fallback', () => {
  const overview = { latestSessionDate: '2026-12-24', sectorSentiment: [
    { sector: 'Technology', avgChangePct: 1.7 } as SectorSentimentItem,
  ] };
  const quote = { sector: 'Technology', available: true, changePct: null, universeLiveAvgChangePct: 0 } as LiveSectorIndexItem;
  const snapshot = {
    available: true, status: 'PARTIAL', isMarketLive: false, items: [quote],
    lastMarketDateIst: '2026-12-24', fetchedAtUtc: '2026-12-27T08:00:00Z',
  } as LiveSectorRotationResponse;
  const closed = resolveAdvisorSectorRotation(snapshot, overview);
  assert.equal(closed.source, 'CLOSING_SNAPSHOT');
  assert.equal(closed.asOf, '2026-12-24');
  assert.equal(closed.sectors[0].primaryChangePct, 0);
  assert.equal(closed.sectors[0].indexChangePct, 'UNAVAILABLE');
  const undated = resolveAdvisorSectorRotation({ ...snapshot, lastMarketDateIst: null }, overview);
  assert.equal(undated.source, 'EOD_FALLBACK');
  assert.equal(undated.asOf, overview.latestSessionDate);
  const empty = { ...snapshot, items: [{ ...quote, available: false }] };
  assert.equal(resolveAdvisorSectorRotation(empty, overview).source, 'EOD_FALLBACK');
  assert.equal(resolveAdvisorSectorRotation(empty, { ...overview, sectorSentiment: [] }).source, 'UNAVAILABLE');
  assert.equal(resolveAdvisorSectorRotation({ ...snapshot, isMarketLive: true }, overview).source, 'LIVE_DAMPED');
});
