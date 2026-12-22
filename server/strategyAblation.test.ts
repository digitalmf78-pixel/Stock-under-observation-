import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { DailyBhavRow } from '../src/types/trading.ts';
import {
  buildMissingRulesStrategyEvaluation,
  detectConfirmedRsiBullishDivergence,
  loadStrategyShadowEvaluations,
  runRsiDivergenceAblation,
  saveStrategyShadowEvaluation,
  summarizeShadowVerdictsForAdvisor,
} from './strategyAblation.ts';
import { evaluateBrainDiagnostics, formatBrainDiagLine } from './brainDiagnostics.ts';
import { formatRiskPlanSnippet, handleAdvisorChat, type AdvisorScannerContext } from './aiAdvisorAgent.ts';
import type { AvwapProxyMetrics } from './stockBehaviorLedger.ts';

function buildSeries(closes: number[], lows?: number[], highs?: number[], startIso = '2026-06-01'): DailyBhavRow[] {
  const startMs = Date.parse(`${startIso}T00:00:00Z`);
  return closes.map((c, i) => {
    const dt = new Date(startMs + i * 86_400_000).toISOString().slice(0, 10);
    const l = lows?.[i] ?? Number((c * 0.99).toFixed(2));
    const h = highs?.[i] ?? Number((c * 1.01).toFixed(2));
    return {
      date: dt,
      symbol: 'DIVTEST',
      series: 'EQ',
      prevClose: i > 0 ? closes[i - 1] : c,
      open: c,
      high: h,
      low: l,
      close: c,
      avgPrice: c,
      volume: 250_000,
      turnoverLacs: 250,
      trades: 2000,
      delivQty: 150_000,
      delivPer: 60,
    };
  });
}

function makeAvwap(retestState: AvwapProxyMetrics['primaryRetestState'], dist: number | null): AvwapProxyMetrics {
  return {
    proxyLabel: 'EOD_TYPICAL_PRICE_AVWAP_PROXY',
    asOfDate: '2026-12-21',
    closePrice: 120,
    sampleFlag: 'OK',
    status: retestState === 'QUARANTINED' ? 'QUARANTINED' : 'OK',
    anchors: {
      HIGH_RVOL_BRK_2BAR: {
        anchorType: 'HIGH_RVOL_BRK_2BAR',
        anchorDate: '2026-12-10',
        avwap: 118,
        distancePct: dist,
        retestState,
        barsSinceAnchor: 7,
        holdConfirmed2Bar: true,
        sampleFlag: 'OK',
      },
      SWING_LOW20_2BAR: {
        anchorType: 'SWING_LOW20_2BAR',
        anchorDate: null,
        avwap: null,
        distancePct: null,
        retestState: 'UNAVAILABLE',
        barsSinceAnchor: null,
        holdConfirmed2Bar: null,
        sampleFlag: 'LOW_SAMPLE',
      },
    },
    primaryAnchor: 'HIGH_RVOL_BRK_2BAR',
    primaryAvwap: 118,
    primaryDistancePct: dist,
    primaryRetestState: retestState,
  };
}

test('Confirmed-pivot RSI bullish divergence enforces strict zero-lookahead lag (rightBars=2)', () => {
  // Construct two clear swing lows: p1 sharp drop -> higher RSI recovery -> shallow lower low (REG_BULL)
  const closes = [
    120, 118, 116, 115, 114, 112, 110, 108, 106, 105,
    104, 103, 102, 101, 100, 96, 92, 90, 96, 102,
    108, 112, 115, 117, 114, 111, 108, 106, 104, 102,
    101, 100, 99, 98, 97, 96, 98, 101, 104,
  ];
  const lows = closes.map((c, i) => {
    if (i === 17) return 88; // p1 deep low
    if (i === 35) return 86; // p2 lower price low (Price LL)
    return Number((c - 0.5).toFixed(2));
  });
  const bars = buildSeries(closes, lows);

  // At index 35 (the low itself), p2 cannot be confirmed yet (needs +2 bars)
  const atLow = detectConfirmedRsiBullishDivergence(bars.slice(0, 36), bars[35].date);
  assert.equal(atLow.regularDetected, false);

  // At index 36 (only +1 bar after p2), still NOT confirmed!
  const atPlus1 = detectConfirmedRsiBullishDivergence(bars.slice(0, 37), bars[36].date);
  assert.equal(atPlus1.regularDetected, false);

  // At index 37 (+2 bars after p2), p2 IS now confirmed PIT-safely (zero lookahead!)
  const atPlus2 = detectConfirmedRsiBullishDivergence(bars.slice(0, 38), bars[37].date);
  assert.equal(atPlus2.pivotRightBars, 2);
  assert.ok(atPlus2.regularDetected || atPlus2.hiddenDetected);
  if (atPlus2.regularPair) {
    assert.ok(atPlus2.regularPair.confirmedAtIdx <= 37);
    assert.ok(atPlus2.regularPair.p2Low < atPlus2.regularPair.p1Low);
    assert.ok(atPlus2.regularPair.p2Rsi > atPlus2.regularPair.p1Rsi);
  }
});

test('runRsiDivergenceAblation excludes QUARANTINED symbols, Event Risk window, and warm-up bars with zero leaks', () => {
  const closes = Array.from({ length: 85 }, (_, i) => Number((100 + Math.sin(i / 4) * 5 + i * 0.1).toFixed(2)));
  const bars = buildSeries(closes);
  const entryDate = bars[40].date;
  const upcomingDate = new Date(Date.parse(`${entryDate}T00:00:00Z`) + 3 * 86_400_000).toISOString().slice(0, 10);

  const hist = new Map<string, DailyBhavRow[]>();
  hist.set('CLEANCO', bars.map((b) => ({ ...b, symbol: 'CLEANCO' })));
  hist.set('SPAL', bars.map((b) => ({ ...b, symbol: 'SPAL' })));
  hist.set('GAPCO', bars.map((b) => ({ ...b, symbol: 'GAPCO' })));
  hist.set('EVENTCO', bars.map((b) => ({ ...b, symbol: 'EVENTCO' })));

  const upcomingMap = new Map<string, string | null>([['EVENTCO', upcomingDate]]);

  const res = runRsiDivergenceAblation({
    asOfDate: bars[bars.length - 1].date,
    historyBySymbol: hist,
    upcomingResultDateBySymbol: upcomingMap,
    entries: [
      { eodDate: entryDate, symbol: 'CLEANCO', watchlistStatus: 'WATCH', closePrice: bars[40].close!, stopLoss: bars[40].close! * 0.92 },
      // Duplicate inside 10 sessions — must dedup
      { eodDate: bars[43].date, symbol: 'CLEANCO', watchlistStatus: 'WATCH', closePrice: bars[43].close!, stopLoss: bars[43].close! * 0.92 },
      // Early warm-up bar (< 25 bars) — must exclude apples-to-apples
      { eodDate: bars[10].date, symbol: 'CLEANCO', watchlistStatus: 'WATCH', closePrice: bars[10].close!, stopLoss: bars[10].close! * 0.92 },
      // Hard quarantined
      { eodDate: entryDate, symbol: 'SPAL', watchlistStatus: 'WATCH', closePrice: bars[40].close!, stopLoss: bars[40].close! * 0.92 },
      { eodDate: entryDate, symbol: 'GAPCO', watchlistStatus: 'WATCH', closePrice: bars[40].close!, stopLoss: bars[40].close! * 0.92 },
      // Event risk within 3 days
      { eodDate: entryDate, symbol: 'EVENTCO', watchlistStatus: 'WATCH', closePrice: bars[40].close!, stopLoss: bars[40].close! * 0.92 },
    ],
  });

  assert.equal(res.guardrailChecks.quarantineLeaks, 0);
  assert.equal(res.guardrailChecks.quarantineExcludedCount, 2);
  assert.equal(res.guardrailChecks.eventRiskExcludedCount, 1);
  assert.equal(res.guardrailChecks.eventRiskLeaks, 0);
  assert.equal(res.guardrailChecks.martingaleBlocked, true);
  assert.equal(res.guardrailChecks.pivotLookaheadBars, 0);

  // Only 1 valid deduped CLEANCO trade survives across mutually exclusive cohorts
  const mutexTotal =
    res.cohorts.BASELINE_NO_DIV.n +
    res.cohorts.ENTRY_PLUS_REGULAR_BULL_DIV.n +
    res.cohorts.ENTRY_PLUS_HIDDEN_BULL_DIV.n +
    res.cohorts.ENTRY_PLUS_BOTH_BULL_DIV.n;
  assert.equal(mutexTotal, 1);
  assert.equal(res.observationVerdict.status, 'SHADOW_UNVERIFIED');
  assert.equal(res.observationVerdict.shadowConfidenceCap, 50);
});

test('MISSING_EXACT_RULES strategy stays locked in SHADOW_UNVERIFIED (cap <= 50%) and persists atomically', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-eval-'));
  const filePath = path.join(tmpDir, 'strategy_shadow_evaluations.json');
  try {
    const rec = buildMissingRulesStrategyEvaluation({
      strategyTag: 'TRUNCATED_YT_SHADOW_V1',
      strategyName: 'Incomplete Video Heuristic',
      sourceRef: 'truncated-transcript',
      asOfDate: '2026-12-21',
      reason: 'Entry stop and RSI threshold missing in transcript',
    });
    assert.equal(rec.ruleStatus, 'MISSING_EXACT_RULES');
    assert.equal(rec.observationVerdict.status, 'SHADOW_UNVERIFIED');
    assert.equal(rec.observationVerdict.shadowConfidenceCap, 50);
    assert.equal(rec.cohorts.ENTRY_PLUS_ANY_BULL_DIV.winRatePct, null);

    saveStrategyShadowEvaluation(rec, filePath);
    const loaded = loadStrategyShadowEvaluations(filePath);
    assert.ok(loaded?.evaluations.TRUNCATED_YT_SHADOW_V1);

    const summaries = summarizeShadowVerdictsForAdvisor(filePath);
    assert.equal(summaries.length, 1);
    assert.equal(summaries[0].ruleStatus, 'MISSING_EXACT_RULES');
    assert.equal(summaries[0].shadowConfidenceCap, 50);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('BrainDiag briefing contract line, Event Risk suppression, and MISSING_EXACT_RULES cap hold in advisor', async () => {
  const bars = buildSeries(Array.from({ length: 50 }, (_, i) => 100 + i * 0.6));
  const diag = evaluateBrainDiagnostics({
    symbol: 'FORTIS',
    asOfDate: bars[bars.length - 1].date,
    history: bars,
    avwapProxy: makeAvwap('RETEST_RECLAIM', 1.2),
    strategyRuleStatus: 'MISSING_EXACT_RULES',
    walkForwardProof: { sessionsObserved: 45, candidateSlHitPct: 20, benchmarkHighRvolSlHitPct: 30 },
  });
  // Even with >=30 sessions, MISSING_EXACT_RULES forces SHADOW_UNVERIFIED & <=50%
  assert.equal(diag.observationVerdict.status, 'SHADOW_UNVERIFIED');
  assert.equal(diag.observationVerdict.shadowConfidenceCap, 50);
  assert.equal(diag.effectiveConfidenceCap, 50);
  assert.match(
    formatBrainDiagLine(diag),
    /^BrainDiag\[FORTIS\]: flow=[A-Z_]+ div=(NONE|REG_BULL|HID_BULL|BOTH) traps=none emotion=DISCIPLINED cap=50%$/
  );

  // Event Risk suppresses 30/70 clean sizing and never coerces null daysToResult to 0
  const eventRiskPlan = formatRiskPlanSnippet({
    avwapProxy: makeAvwap('RETEST_RECLAIM', 1.1),
    history: bars,
    asOfDate: bars[bars.length - 1].date,
    hasUpcomingResult: true,
    daysToResult: null,
  });
  assert.match(eventRiskPlan, /EVENT_RISK \(daysToResult=DATE_UNAVAILABLE\)/);
  assert.match(eventRiskPlan, /suppress 30\/70/);

  // Verify handleAdvisorChat injects brainDiagLines & strategyShadowVerdicts without raw history
  let capturedPrompt = '';
  const mockCtx: AdvisorScannerContext = {
    latestSessionDate: bars[bars.length - 1].date,
    marketRegime: 'CAUTIOUS_ACCUMULATION',
    topRadarPicks: [
      {
        symbol: 'FORTIS',
        companyName: 'Fortis Healthcare',
        sector: 'Healthcare',
        closePrice: 130,
        changePct: 1.2,
        ema21: 126,
        ema44: 122,
        delivPer: 62,
        rvol: 1.5,
        roePct: 14,
        rocePct: 17,
        debtToEquity: 0.2,
        interestCoverage: 8,
        buyZoneLow: 125,
        buyZoneHigh: 129,
        stopLoss: 119,
        target1: 140,
        target2: 150,
        setupType: 'PULLBACK_HOLD',
        actionStance: 'BUY_READY',
        fundamentalStatus: 'VERIFIED',
        confidenceScore: 76,
        avwapProxy: makeAvwap('RETEST_RECLAIM', 1.2),
        history: bars,
      },
    ],
    requestedStocks: [],
    sectorRotation: { source: 'EOD_FALLBACK', asOf: bars[bars.length - 1].date, sectors: [] },
    logbookSummary: {
      windowStartDate: bars[0].date,
      windowEndDate: bars[bars.length - 1].date,
      totalObservations21d: 5,
      observingCount: 2,
      triggeredCount: 3,
      missedExpiredCount: 0,
      invalidatedCount: 0,
      triggeredWinRatePct: 60,
      avgTriggeredReturnPct: 4.1,
    },
    episodicMemory: {
      lastUpdatedUtc: '2026-12-21T00:00:00Z',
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

  await handleAdvisorChat(
    { prompt: 'Check FORTIS with RSI divergence' },
    {
      apiKey: 'test_key',
      contextBuilder: async () => mockCtx,
      geminiClientFactory: () => ({
        interactions: {
          create: async (params) => {
            const inputArr = params.input as Array<{ content?: Array<{ text?: string }> }>;
            capturedPrompt = inputArr?.[0]?.content?.[0]?.text ?? '';
            return { output_text: 'Diagnostic response.' };
          },
        },
      }),
    }
  );
  assert.ok(capturedPrompt.includes('"brainDiagLines"'));
  assert.ok(capturedPrompt.includes('BrainDiag[FORTIS]: flow='));
  assert.ok(capturedPrompt.includes('"strategyShadowVerdicts"'));
  assert.equal(capturedPrompt.includes('"turnoverLacs":250'), false);
});
