import assert from 'node:assert/strict';
import test from 'node:test';
import {
  deriveBrainCatalystTag,
  evaluateBrainDiagnostics,
  formatBrainDiagnosticBriefSnippet,
  type BrainDiagnosticSignal,
} from './brainDiagnostics.ts';
import { handleAdvisorChat, type AdvisorScannerContext } from './aiAdvisorAgent.ts';
import type { AvwapProxyMetrics } from './stockBehaviorLedger.ts';
import type { DailyBhavRow } from '../src/types/trading.ts';

function makeBars(count: number, startClose = 100, stepPct = 0.4, spikeGapIdx?: number): DailyBhavRow[] {
  const bars: DailyBhavRow[] = [];
  let price = startClose;
  const startMs = Date.parse('2026-09-01T00:00:00Z');
  for (let i = 0; i < count; i++) {
    const dt = new Date(startMs + i * 86_400_000).toISOString().slice(0, 10);
    const prev = price;
    price = spikeGapIdx === i ? Number((prev * 0.48).toFixed(2)) : Number((prev * (1 + stepPct / 100)).toFixed(2));
    const open = Number((price * 0.995).toFixed(2));
    const high = Number((price * 1.008).toFixed(2));
    const low = Number((price * 0.99).toFixed(2));
    bars.push({
      date: dt,
      symbol: 'TESTCO',
      series: 'EQ',
      prevClose: prev,
      open,
      high,
      low,
      close: price,
      avgPrice: price,
      volume: 500_000,
      turnoverLacs: 500,
      trades: 4000,
      delivQty: 300_000,
      delivPer: 60,
    });
  }
  return bars;
}

function makeAvwap(retestState: AvwapProxyMetrics['primaryRetestState'], distancePct: number | null): AvwapProxyMetrics {
  const status = retestState === 'QUARANTINED' ? 'QUARANTINED' : retestState === 'UNAVAILABLE' ? 'UNAVAILABLE' : 'OK';
  return {
    proxyLabel: 'EOD_TYPICAL_PRICE_AVWAP_PROXY',
    asOfDate: '2026-12-18',
    closePrice: status === 'OK' ? 210 : null,
    sampleFlag: status === 'QUARANTINED' ? 'QUARANTINED' : 'OK',
    status,
    anchors: {
      HIGH_RVOL_BRK_2BAR: {
        anchorType: 'HIGH_RVOL_BRK_2BAR',
        anchorDate: status === 'OK' ? '2026-12-05' : null,
        avwap: status === 'OK' ? 205 : null,
        distancePct,
        retestState,
        barsSinceAnchor: status === 'OK' ? 8 : null,
        holdConfirmed2Bar: retestState === 'RETEST_RECLAIM' || retestState === 'ABOVE',
        sampleFlag: status === 'QUARANTINED' ? 'QUARANTINED' : 'OK',
      },
      SWING_LOW20_2BAR: {
        anchorType: 'SWING_LOW20_2BAR',
        anchorDate: null,
        avwap: null,
        distancePct: null,
        retestState: status === 'QUARANTINED' ? 'QUARANTINED' : 'UNAVAILABLE',
        barsSinceAnchor: null,
        holdConfirmed2Bar: null,
        sampleFlag: status === 'QUARANTINED' ? 'QUARANTINED' : 'LOW_SAMPLE',
      },
    },
    primaryAnchor: status === 'OK' ? 'HIGH_RVOL_BRK_2BAR' : null,
    primaryAvwap: status === 'OK' ? 205 : null,
    primaryDistancePct: distancePct,
    primaryRetestState: retestState,
  };
}

test('BrainDiagnostics: Market Structure Reader classifies HH_HL_TREND vs BREAKDOWN_RETEST PIT-safely', () => {
  const bars = makeBars(60, 100, 0.5);
  const lastDate = bars[bars.length - 1].date;
  const hhHl = evaluateBrainDiagnostics({
    symbol: 'FORTIS',
    asOfDate: lastDate,
    history: bars,
    avwapProxy: makeAvwap('ABOVE', 2.4),
  });
  assert.equal(hhHl.structureState.flowState, 'HH_HL_TREND');
  assert.equal(hhHl.structureState.ema44Relation, 'ABOVE');
  assert.equal(hhHl.observationVerdict.status, 'SHADOW_UNVERIFIED');
  assert.equal(hhHl.observationVerdict.shadowConfidenceCap, 50);

  const reclaimAbove = evaluateBrainDiagnostics({
    symbol: 'FORTIS',
    asOfDate: lastDate,
    history: bars,
    avwapProxy: makeAvwap('RETEST_RECLAIM', 0.8),
  });
  assert.equal(reclaimAbove.structureState.flowState, 'HH_HL_TREND');
  assert.equal(reclaimAbove.emotionProxy.martingaleBlocked, true);

  const atSupportRetest = evaluateBrainDiagnostics({
    symbol: 'FORTIS',
    asOfDate: lastDate,
    history: bars,
    closePrice: bars[bars.length - 1].close!,
    ema44: bars[bars.length - 1].close! * 0.995,
    avwapProxy: makeAvwap('RETEST_RECLAIM', 0.8),
  });
  assert.equal(atSupportRetest.structureState.flowState, 'BREAKDOWN_RETEST');
});

test('BrainDiagnostics: Quarantines SPAL/BLSE/VEDL/GAPCO and >=45% discontinuity with zero analog credit', () => {
  const cleanBars = makeBars(50, 100, 0.2);
  for (const sym of ['SPAL', 'BLSE', 'VEDL', 'GAPCO']) {
    const q = evaluateBrainDiagnostics({
      symbol: sym,
      asOfDate: cleanBars[cleanBars.length - 1].date,
      history: cleanBars,
      existingConfidenceCap: 65,
    });
    assert.equal(q.structureState.flowState, 'QUARANTINED');
    assert.ok(q.trapFlags.includes('CORPORATE_ACTION_DISCONTINUITY'));
    assert.equal(q.observationVerdict.status, 'QUARANTINED');
    assert.equal(q.effectiveConfidenceCap, null);
    assert.equal(q.emotionProxy.martingaleBlocked, true);
  }

  const gapBars = makeBars(50, 200, 0.2, 35);
  const dynQ = evaluateBrainDiagnostics({
    symbol: 'GAPCHECK',
    asOfDate: gapBars[gapBars.length - 1].date,
    history: gapBars,
  });
  assert.equal(dynQ.structureState.flowState, 'QUARANTINED');
  assert.ok(dynQ.trapFlags.includes('CORPORATE_ACTION_DISCONTINUITY'));
  assert.equal(dynQ.effectiveConfidenceCap, null);
});

test('BrainDiagnostics: Detects trapFlags, FOMO_CHASE, CHOP_WHIPSAW, STREAK_TILT, and blocks Martingale / 5x scaling', () => {
  const bars = makeBars(50, 100, 0.3);
  const diag = evaluateBrainDiagnostics({
    symbol: 'SPIKECO',
    asOfDate: bars[bars.length - 1].date,
    history: bars,
    rvol: 3.1,
    avwapProxy: makeAvwap('ABOVE', 8.4),
    unverifiedSpike: true,
    filingsUnavailable: true,
    whipsawProne: true,
    hasUpcomingResult: true,
    daysToResult: 3,
    recentSlHitsCount: 4,
    userPrompt: 'Should I use martingale 5x size after loss streak to recover?',
    existingConfidenceCap: 55,
    supportBehavior: {
      medianPullbackDepthPct: -5,
      p75PullbackDepthPct: -8,
      medianRecoverySessions: 4,
      slFailureRatePct: 62,
      fastSl1to2dSharePct: 35,
      whipsawPos21SharePct: 40,
      sampleSize: 8,
      sampleFlag: 'OK',
    },
  });

  assert.ok(diag.trapFlags.includes('UNVERIFIED_SPIKE'));
  assert.ok(diag.trapFlags.includes('FILINGS_UNAVAILABLE'));
  assert.ok(diag.trapFlags.includes('EVENT_RISK_PROXIMITY'));
  assert.ok(diag.trapFlags.includes('HIGH_SL_CHURN'));

  assert.ok(diag.emotionProxy.tags.includes('FOMO_CHASE'));
  assert.ok(diag.emotionProxy.tags.includes('CHOP_WHIPSAW'));
  assert.ok(diag.emotionProxy.tags.includes('STREAK_TILT'));
  assert.ok(diag.emotionProxy.tags.includes('SIZE_ESCALATION_BLOCKED'));
  assert.equal(diag.emotionProxy.martingaleBlocked, true);
  assert.equal(diag.effectiveConfidenceCap, 50);
  assert.match(formatBrainDiagnosticBriefSnippet(diag), /FOMO_CHASE/);
});

test('BrainDiagnostics: 30-session Observation Gate enforces SHADOW_UNVERIFIED <= 50% until walk-forward proof passes', () => {
  const bars = makeBars(50, 100, 0.3);
  const insufficient = evaluateBrainDiagnostics({
    symbol: 'TESTCO',
    asOfDate: bars[bars.length - 1].date,
    history: bars,
    walkForwardProof: { sessionsObserved: 29, candidateSlHitPct: 28, benchmarkHighRvolSlHitPct: 33.7 },
  });
  assert.equal(insufficient.observationVerdict.status, 'SHADOW_UNVERIFIED');
  assert.equal(insufficient.observationVerdict.walkForwardPassed, false);
  assert.equal(insufficient.effectiveConfidenceCap, 50);

  const worseSl = evaluateBrainDiagnostics({
    symbol: 'TESTCO',
    asOfDate: bars[bars.length - 1].date,
    history: bars,
    walkForwardProof: { sessionsObserved: 35, candidateSlHitPct: 42, benchmarkHighRvolSlHitPct: 33.7 },
  });
  assert.equal(worseSl.observationVerdict.status, 'SHADOW_UNVERIFIED');
  assert.equal(worseSl.observationVerdict.walkForwardPassed, false);

  const proven = evaluateBrainDiagnostics({
    symbol: 'TESTCO',
    asOfDate: bars[bars.length - 1].date,
    history: bars,
    walkForwardProof: { sessionsObserved: 30, candidateSlHitPct: 31.2, benchmarkHighRvolSlHitPct: 33.7 },
  });
  assert.equal(proven.observationVerdict.status, 'PROVEN_READY');
  assert.equal(proven.observationVerdict.walkForwardPassed, true);
  assert.equal(proven.observationVerdict.shadowConfidenceCap, null);
});

test('handleAdvisorChat attaches brainDiagnostics without leaking raw history into Gemini prompt', async () => {
  const bars = makeBars(50, 150, 0.4);
  const mockContext: AdvisorScannerContext = {
    latestSessionDate: bars[bars.length - 1].date,
    marketRegime: 'CAUTIOUS_ACCUMULATION',
    topRadarPicks: [
      {
        symbol: 'FORTIS',
        companyName: 'Fortis Healthcare',
        sector: 'Healthcare',
        closePrice: 180,
        changePct: 1.5,
        ema21: 175,
        ema44: 170,
        delivPer: 64,
        rvol: 1.6,
        roePct: 15,
        rocePct: 18,
        debtToEquity: 0.2,
        interestCoverage: 8,
        buyZoneLow: 174,
        buyZoneHigh: 179,
        stopLoss: 168,
        target1: 192,
        target2: 204,
        setupType: 'PULLBACK_HOLD',
        actionStance: 'BUY_READY',
        fundamentalStatus: 'VERIFIED',
        confidenceScore: 78,
        avwapProxy: makeAvwap('RETEST_RECLAIM', 1.1),
        history: bars,
      },
    ],
    requestedStocks: [],
    sectorRotation: { source: 'EOD_FALLBACK', asOf: bars[bars.length - 1].date, sectors: [] },
    logbookSummary: {
      windowStartDate: bars[0].date,
      windowEndDate: bars[bars.length - 1].date,
      totalObservations21d: 10,
      observingCount: 3,
      triggeredCount: 5,
      missedExpiredCount: 1,
      invalidatedCount: 1,
      triggeredWinRatePct: 60,
      avgTriggeredReturnPct: 4.5,
    },
    episodicMemory: {
      lastUpdatedUtc: '2026-12-18T12:00:00Z',
      totalLogbookEntriesAnalyzed: 10,
      overallWinRatePct: 60,
      overallAvgReturnPct: 4.5,
      setupStats: {},
      topSectors: [],
      newsRedFlags: [],
      keyLessons: [],
      recentFailurePatterns: [],
    },
    recentBulkDeals: [],
    unavailableFields: [],
  };

  let capturedPromptText = '';
  const res = await handleAdvisorChat(
    { prompt: 'Evaluate FORTIS structure and should I 5x size?' },
    {
      apiKey: 'dummy_key',
      contextBuilder: async () => mockContext,
      geminiClientFactory: () => ({
        interactions: {
          create: async (params) => {
            const inputArr = params.input as Array<{ content?: Array<{ text?: string }> }>;
            capturedPromptText = inputArr?.[0]?.content?.[0]?.text ?? '';
            return { output_text: 'Diagnostic summary for FORTIS.' };
          },
        },
      }),
    }
  );

  assert.equal(res.sourceMode, 'GEMINI_AI');
  assert.equal(res.brainDiagnostics?.length, 1);
  const diag = res.brainDiagnostics![0];
  assert.equal(diag.symbol, 'FORTIS');
  assert.equal(diag.structureState.flowState, 'HH_HL_TREND');
  assert.ok(diag.emotionProxy.tags.includes('STREAK_TILT'));
  assert.equal(diag.emotionProxy.martingaleBlocked, true);
  assert.equal(diag.observationVerdict.status, 'SHADOW_UNVERIFIED');
  assert.equal(capturedPromptText.includes('"turnoverLacs":500'), false);
  assert.ok(capturedPromptText.includes('"brainDiagnostic"'));
});

test('BrainDiagnosticSignal schema matches canonical cleanSwing, whipsaw, and upcomingResult sample contracts', () => {
  const samples: Record<'cleanSwingSample' | 'whipsawSample' | 'upcomingResultSample', BrainDiagnosticSignal> = {
    cleanSwingSample: {
      symbol: 'SAMPLE_CLEAN_SWING',
      asOfDate: '2026-12-18',
      sourceTag: 'BAZAAR_KE_MAHIR_SHADOW_V1',
      structureState: {
        flowState: 'HH_HL_TREND',
        ema44Relation: 'ABOVE',
        ema200Relation: 'ABOVE',
        avwapRetestState: 'RETEST_RECLAIM',
        avwapDistancePct: 1.1,
        rangeCompressionRatio: 0.62,
        note: 'Clean 2-bar AVWAP proxy hold with liquidityPass',
      },
      trapFlags: [],
      emotionProxy: {
        tags: ['DISCIPLINED'],
        fomoExtensionPct: 1.1,
        whipsawPos21Pct: 14.0,
        consecutiveSlRisk: false,
        martingaleBlocked: true,
        confidenceCap: null,
        cautionNote: 'No chase or churn detected; standard risk plan eligible',
      },
      observationVerdict: {
        status: 'PROVEN_READY',
        sessionsObserved: 45,
        requiredSessions: 30,
        shadowConfidenceCap: null,
        candidateSlHitPct: 24.0,
        benchmarkHighRvolSlHitPct: 29.5,
        walkForwardPassed: true,
        reason: 'PIT walk-forward >= 30 sessions within benchmark',
      },
      effectiveConfidenceCap: null,
    },
    whipsawSample: {
      symbol: 'SAMPLE_WHIPSAW',
      asOfDate: '2026-12-18',
      sourceTag: 'BAZAAR_KE_MAHIR_SHADOW_V1',
      structureState: {
        flowState: 'RANGE_COMPRESSION',
        ema44Relation: 'NEAR_CHOP',
        ema200Relation: 'ABOVE',
        avwapRetestState: 'FAILED_RECLAIM',
        avwapDistancePct: -0.8,
        rangeCompressionRatio: 1.18,
        note: 'Repeated failed breakouts inside choppy range',
      },
      trapFlags: ['FAILED_BREAKOUT', 'HIGH_SL_CHURN'],
      emotionProxy: {
        tags: ['CHOP_WHIPSAW', 'STREAK_TILT', 'SIZE_ESCALATION_BLOCKED'],
        fomoExtensionPct: 0.4,
        whipsawPos21Pct: 58.0,
        consecutiveSlRisk: true,
        martingaleBlocked: true,
        confidenceCap: 55,
        cautionNote: 'Loss-streak 5x scaling blocked; avoid chasing next candle',
      },
      observationVerdict: {
        status: 'SHADOW_UNVERIFIED',
        sessionsObserved: 18,
        requiredSessions: 30,
        shadowConfidenceCap: 50,
        candidateSlHitPct: 44.0,
        benchmarkHighRvolSlHitPct: 29.5,
        walkForwardPassed: false,
        reason: 'Below 30-session gate and SL_HIT above benchmark',
      },
      effectiveConfidenceCap: 50,
    },
    upcomingResultSample: {
      symbol: 'SAMPLE_UPCOMING_RESULT',
      asOfDate: '2026-12-18',
      sourceTag: 'BAZAAR_KE_MAHIR_SHADOW_V1',
      structureState: {
        flowState: 'HH_HL_TREND',
        ema44Relation: 'ABOVE',
        ema200Relation: 'ABOVE',
        avwapRetestState: 'EXTENDED_ABOVE',
        avwapDistancePct: 6.4,
        rangeCompressionRatio: 0.88,
        note: 'Route to Event Risk section; daysToResult preserved as non-null or DATE_UNAVAILABLE',
      },
      trapFlags: ['EVENT_RISK_PROXIMITY'],
      emotionProxy: {
        tags: ['FOMO_CHASE'],
        fomoExtensionPct: 6.4,
        whipsawPos21Pct: 31.0,
        consecutiveSlRisk: false,
        martingaleBlocked: true,
        confidenceCap: 60,
        cautionNote: 'Pre-result extension FOMO flag; suppress 30/70 clean sizing',
      },
      observationVerdict: {
        status: 'SHADOW_UNVERIFIED',
        sessionsObserved: 24,
        requiredSessions: 30,
        shadowConfidenceCap: 50,
        candidateSlHitPct: 33.0,
        benchmarkHighRvolSlHitPct: 29.5,
        walkForwardPassed: false,
        reason: 'Event window isolated; awaiting 30-session PIT proof',
      },
      effectiveConfidenceCap: 50,
    },
  };

  assert.equal(samples.cleanSwingSample.effectiveConfidenceCap, null);
  assert.equal(samples.whipsawSample.effectiveConfidenceCap, 50);
  assert.equal(samples.upcomingResultSample.effectiveConfidenceCap, 50);
});

test('BrainDiagnostics: Enforces <=50% SHADOW_UNVERIFIED caps for BULK_MIXED_CHURN, FOMO >6% news/bulk, and <30-session catalysts', () => {
  const bars = makeBars(50, 100, 0.3);
  const lastDate = bars[bars.length - 1].date;

  assert.equal(
    deriveBrainCatalystTag({ bulkBuyCount: 2, bulkSellCount: 1, hasBullNewsCatalyst: true }),
    'BULK_MIXED_CHURN'
  );
  assert.equal(
    deriveBrainCatalystTag({ bulkBuyCount: 2, bulkSellCount: 0, hasBullNewsCatalyst: false }),
    'VERIFIED_BULK_BUY'
  );

  const churn = evaluateBrainDiagnostics({
    symbol: 'CHURNCO',
    asOfDate: lastDate,
    history: bars,
    sectorQuadrant: 'IMPROVING',
    catalystTag: 'BULK_MIXED_CHURN',
    walkForwardProof: { sessionsObserved: 45, candidateSlHitPct: 26, benchmarkHighRvolSlHitPct: 33 },
  });
  assert.equal(churn.sectorQuadrant, 'IMPROVING');
  assert.equal(churn.catalystTag, 'BULK_MIXED_CHURN');
  assert.equal(churn.observationVerdict.status, 'SHADOW_UNVERIFIED');
  assert.equal(churn.effectiveConfidenceCap, 50);
  assert.ok(churn.policyNote?.includes('BULK_MIXED_CHURN'));
  assert.ok(churn.policyNote?.includes('32.20%'));
  assert.ok(churn.shadowTrainingRecord?.shadowCapReasons.includes('BULK_MIXED_CHURN'));

  const extendedBull = evaluateBrainDiagnostics({
    symbol: 'FOMOBULL',
    asOfDate: lastDate,
    history: bars,
    sectorQuadrant: 'LEADING',
    catalystTag: 'BULL_NEWS_CATALYST',
    catalystSessionsObserved: 40,
    fomoExtendedAbove6Pct: true,
    walkForwardProof: { sessionsObserved: 45, candidateSlHitPct: 26, benchmarkHighRvolSlHitPct: 33 },
  });
  assert.equal(extendedBull.fomoExtendedAbove6Pct, true);
  assert.equal(extendedBull.observationVerdict.status, 'SHADOW_UNVERIFIED');
  assert.equal(extendedBull.effectiveConfidenceCap, 50);
  assert.ok(extendedBull.emotionProxy.tags.includes('FOMO_CHASE'));
  assert.ok(extendedBull.policyNote?.includes('FOMO_CHASE'));

  const extendedBulk = evaluateBrainDiagnostics({
    symbol: 'FOMOBULK',
    asOfDate: lastDate,
    history: bars,
    closePrice: 220,
    ema21: 200, // +10% extended > 6%
    sectorQuadrant: 'IMPROVING',
    catalystTag: 'VERIFIED_BULK_BUY',
    catalystSessionsObserved: 40,
    walkForwardProof: { sessionsObserved: 45, candidateSlHitPct: 26, benchmarkHighRvolSlHitPct: 33 },
  });
  assert.equal(extendedBulk.fomoExtendedAbove6Pct, true);
  assert.equal(extendedBulk.observationVerdict.status, 'SHADOW_UNVERIFIED');
  assert.equal(extendedBulk.effectiveConfidenceCap, 50);
  assert.ok(extendedBulk.policyNote?.includes('FOMO_CHASE'));

  const unverifiedLt30 = evaluateBrainDiagnostics({
    symbol: 'NEWSCAT',
    asOfDate: lastDate,
    history: bars,
    sectorQuadrant: 'LEADING',
    catalystTag: 'BULL_NEWS_CATALYST',
    catalystSessionsObserved: 14,
    fomoExtendedAbove6Pct: false,
    walkForwardProof: { sessionsObserved: 45, candidateSlHitPct: 26, benchmarkHighRvolSlHitPct: 33 },
  });
  assert.equal(unverifiedLt30.observationVerdict.status, 'SHADOW_UNVERIFIED');
  assert.equal(unverifiedLt30.effectiveConfidenceCap, 50);
  assert.ok(unverifiedLt30.shadowTrainingRecord?.shadowCapReasons.includes('NEWS_BUCKET_LT_30_SESSIONS'));
});

test('handleAdvisorChat forwards sectorQuadrant, catalystTag, and fomoExtendedAbove6Pct into BrainDiag', async () => {
  const bars = makeBars(50, 150, 0.4);
  const lastDate = bars[bars.length - 1].date;
  const mockContext: AdvisorScannerContext = {
    latestSessionDate: lastDate,
    marketRegime: 'PROCEED',
    topRadarPicks: [
      {
        symbol: 'BEL',
        companyName: 'Bharat Electronics',
        sector: 'Defence',
        closePrice: 320,
        changePct: 2.1,
        ema21: 295,
        ema44: 280,
        delivPer: 62,
        rvol: 1.8,
        roePct: 24,
        rocePct: 30,
        debtToEquity: 0,
        interestCoverage: 25,
        buyZoneLow: 295,
        buyZoneHigh: 305,
        stopLoss: 282,
        target1: 345,
        target2: 370,
        setupType: 'TIGHT_BASE_BREAKOUT',
        actionStance: 'DO_NOT_CHASE',
        fundamentalStatus: 'STRONG_PASS',
        confidenceScore: 78,
        displayLabel: '[F&O]',
        isFno: true,
        universePitStatus: 'PIT_ALIGNED',
        sectorQuadrant: 'LEADING',
        sectorQuadrantWeekly: 'IMPROVING',
        catalystTag: 'BULL_NEWS_CATALYST',
        fomoExtendedAbove6Pct: true,
        avwapProxy: makeAvwap('ABOVE', 7.8),
        history: bars,
      },
    ],
    requestedStocks: [],
    sectorRotation: { source: 'EOD_FALLBACK', asOf: lastDate, sectors: [] },
    logbookSummary: {
      windowStartDate: bars[0].date,
      windowEndDate: lastDate,
      totalObservations21d: 5,
      observingCount: 2,
      triggeredCount: 2,
      missedExpiredCount: 1,
      invalidatedCount: 0,
      triggeredWinRatePct: 60,
      avgTriggeredReturnPct: 4.1,
    },
    episodicMemory: {
      lastUpdatedUtc: '2026-12-21T12:00:00Z',
      totalLogbookEntriesAnalyzed: 5,
      overallWinRatePct: 60,
      overallAvgReturnPct: 4.1,
      setupStats: {},
      topSectors: [],
      newsRedFlags: [],
      keyLessons: [],
      recentFailurePatterns: [],
    },
    recentBulkDeals: [],
    unavailableFields: [],
  };

  const res = await handleAdvisorChat(
    { prompt: 'Check BEL setup' },
    { apiKey: '', contextBuilder: async () => mockContext }
  );
  assert.equal(res.brainDiagnostics?.length, 1);
  const diag = res.brainDiagnostics![0];
  assert.equal(diag.sectorQuadrant, 'LEADING');
  assert.equal(diag.sectorQuadrantWeekly, 'IMPROVING');
  assert.equal(diag.catalystTag, 'BULL_NEWS_CATALYST');
  assert.equal(diag.fomoExtendedAbove6Pct, true);
  assert.equal(diag.effectiveConfidenceCap, 50);
  assert.equal(diag.observationVerdict.status, 'SHADOW_UNVERIFIED');
});




test('BrainDiagnostics excludes non-EQ history before EMA and market-structure calculations', () => {
  const eqBars = makeBars(43, 100, 0.2).map((bar) => ({ ...bar, series: 'EQ' as const }));
  const nonEqBars = makeBars(80, 150, 0.5).map((bar) => ({ ...bar, series: 'BE' as const }));
  const diag = evaluateBrainDiagnostics({
    symbol: 'MIXEDSERIES',
    asOfDate: eqBars[eqBars.length - 1]!.date,
    history: [...eqBars, ...nonEqBars],
    closePrice: eqBars[eqBars.length - 1]!.close,
  });
  assert.equal(diag.structureState.ema44Relation, 'UNAVAILABLE');
});
