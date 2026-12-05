import assert from 'node:assert/strict';
import test from 'node:test';
import type { DailyBhavRow } from '../src/types/trading.ts';
import {
  computeMarketSectorAlignment,
  evaluateAccumulationBreakoutStage,
  evaluateOverextensionGuard,
  evaluatePostMortemDiagnostics,
  type AccumulationClassificationInput,
} from './accumulationClassifier.ts';
import { runDeliveryBacktestSimulation } from './backtester.ts';

test('Quality Selection & Evaluation Layer', async (t) => {
  await t.test('1. Breakout / Confirmation Preference: distinguishes CONFIRMED_BREAKOUT from EARLY_ACCUMULATION and PULLBACK_SUPPORT', () => {
    // A: Confirmed breakout setup (RVOL > 1.5, close > EMA21, healthy distance < 12%)
    const breakoutInput: AccumulationClassificationInput = {
      symbol: 'BREAKOUT_CO',
      series: 'EQ',
      isT2tSeries: false,
      closePrice: 105.0,
      prevClose: 100.0,
      changePct: 5.0,
      delivPer: 62.0,
      avgDeliv5D: 58.0,
      delivQtyRatio: 1.5,
      deliveryCategory: 'A_AND_B',
      valid30dCount: 20,
      dailyGt60Count: 3,
      maxConsecutiveRolling5dGt60: 2,
      rvol: 2.2,
      avgTurnover20DCr: 15.0,
      liquidityPass: true,
      ema21: 100.0, // +5.0% above EMA21, well within 12%
      aboveEma21: true,
      ema44: 95.0,
      aboveEma44: true,
      ema21AboveEma44: true,
      rsi14: 64.0,
      distFromHighPct: -0.5,
      stopDistancePct: 4.0,
      recentHistoryComplete: true,
    };

    const breakoutResult = evaluateAccumulationBreakoutStage(breakoutInput);
    assert.equal(breakoutResult.category, 'BREAKOUT CONFIRMATION');
    assert.equal(breakoutResult.qualityTier, 'CONFIRMED_BREAKOUT');
    assert.equal(breakoutResult.isOverextended, false);
    assert.equal(breakoutResult.overextensionReason, null);
    assert.equal(breakoutResult.distFromEma21Pct, 5.0);

    // B: Early Accumulation base setup (RVOL <= 1.5, orderly multi-day delivery near support)
    const accumInput: AccumulationClassificationInput = {
      symbol: 'ACCUM_CO',
      series: 'EQ',
      isT2tSeries: false,
      closePrice: 101.5,
      prevClose: 101.0,
      changePct: 0.5,
      delivPer: 66.0,
      avgDeliv5D: 64.0,
      delivQtyRatio: 1.35,
      deliveryCategory: 'A_AND_B',
      valid30dCount: 20,
      dailyGt60Count: 4,
      maxConsecutiveRolling5dGt60: 3,
      rvol: 0.9,
      avgTurnover20DCr: 12.0,
      liquidityPass: true,
      ema21: 100.0,
      aboveEma21: true,
      ema44: 96.0,
      aboveEma44: true,
      ema21AboveEma44: true,
      rsi14: 54.0,
      distFromHighPct: -1.5,
      stopDistancePct: 3.5,
      recentHistoryComplete: true,
    };

    const accumResult = evaluateAccumulationBreakoutStage(accumInput);
    assert.equal(accumResult.category, 'EARLY ACCUMULATION');
    assert.equal(accumResult.qualityTier, 'EARLY_ACCUMULATION');
    assert.equal(accumResult.isOverextended, false);

    // C: Pullback to support setup (Close within 3.5% of EMA21, but lacks multi-day A_AND_B delivery)
    const pullbackInput: AccumulationClassificationInput = {
      symbol: 'PULLBACK_CO',
      series: 'EQ',
      isT2tSeries: false,
      closePrice: 102.0,
      prevClose: 103.0,
      changePct: -0.97,
      delivPer: 45.0,
      avgDeliv5D: 42.0,
      delivQtyRatio: 0.95,
      deliveryCategory: 'NONE',
      valid30dCount: 20,
      dailyGt60Count: 0,
      maxConsecutiveRolling5dGt60: 0,
      rvol: 0.85,
      avgTurnover20DCr: 8.0,
      liquidityPass: true,
      ema21: 100.0, // 2.0% above EMA21
      aboveEma21: true,
      rsi14: 51.0,
      distFromHighPct: -4.0,
      stopDistancePct: 3.0,
      recentHistoryComplete: true,
    };

    const pullbackResult = evaluateAccumulationBreakoutStage(pullbackInput);
    assert.equal(pullbackResult.category, 'WAIT / INSUFFICIENT DATA');
    assert.equal(pullbackResult.qualityTier, 'PULLBACK_SUPPORT');
    assert.equal(pullbackResult.isOverextended, false);
  });

  await t.test('2. Overextended / Chasing Guard: detects extended multi-day spikes and flags OVEREXTENDED_CHASE', () => {
    // Case A: Price extended > 12% above EMA21
    const guardEma21 = evaluateOverextensionGuard({
      closePrice: 115.0,
      ema21: 100.0, // +15.0% above EMA21
      ema44: 95.0,
      rsi14: 68.0,
    });
    assert.equal(guardEma21.isOverextended, true);
    assert.equal(guardEma21.distFromEma21Pct, 15.0);
    assert.ok(guardEma21.reason?.includes('> 12% overextended threshold'));

    // Case B: Price extended > 18% above EMA44
    const guardEma44 = evaluateOverextensionGuard({
      closePrice: 120.0,
      ema21: 110.0, // +9.1% above EMA21
      ema44: 100.0, // +20.0% above EMA44
      rsi14: 70.0,
    });
    assert.equal(guardEma44.isOverextended, true);
    assert.equal(guardEma44.distFromEma44Pct, 20.0);
    assert.ok(guardEma44.reason?.includes('> 18% overextended threshold'));

    // Case C: RSI >= 78 extreme overbought spike
    const guardRsi = evaluateOverextensionGuard({
      closePrice: 108.0,
      ema21: 100.0,
      ema44: 95.0,
      rsi14: 82.5,
    });
    assert.equal(guardRsi.isOverextended, true);
    assert.ok(guardRsi.reason?.includes('extreme overbought territory (>= 78)'));

    // Case D: Parabolic 3-day runup >= 20%
    const guardParabolic = evaluateOverextensionGuard({
      closePrice: 125.0,
      ema21: 115.0,
      gain3dPct: 24.5,
      rsi14: 72.0,
    });
    assert.equal(guardParabolic.isOverextended, true);
    assert.ok(guardParabolic.reason?.includes('exceeds parabolic threshold'));

    // Case E: Healthy consolidation near support (not overextended)
    const guardHealthy = evaluateOverextensionGuard({
      closePrice: 103.0,
      ema21: 100.0, // +3.0%
      ema44: 96.0,  // +7.3%
      rsi14: 56.0,
      gain3dPct: 2.5,
    });
    assert.equal(guardHealthy.isOverextended, false);
    assert.equal(guardHealthy.reason, null);

    // Case F1: Breakout confirmation with overextended price (>12% above EMA21)
    const overextBreakout = evaluateAccumulationBreakoutStage({
      symbol: 'CHASE_CO',
      series: 'EQ',
      isT2tSeries: false,
      closePrice: 115.0,
      prevClose: 110.0,
      changePct: 4.55,
      delivPer: 65.0,
      avgDeliv5D: 60.0,
      delivQtyRatio: 1.6,
      deliveryCategory: 'A_AND_B',
      valid30dCount: 20,
      dailyGt60Count: 3,
      maxConsecutiveRolling5dGt60: 2,
      rvol: 2.8,
      avgTurnover20DCr: 20.0,
      liquidityPass: true,
      ema21: 100.0, // +15.0% above EMA21
      aboveEma21: true,
      rsi14: 68.0,  // Constructive RSI
      distFromHighPct: -0.2,
      stopDistancePct: 5.0,
      recentHistoryComplete: true,
    });
    assert.equal(overextBreakout.category, 'BREAKOUT CONFIRMATION');
    assert.equal(overextBreakout.qualityTier, 'OVEREXTENDED_CHASE');
    assert.equal(overextBreakout.isOverextended, true);
    assert.ok(overextBreakout.missingOrContradictingEvidence.some((e) => e.includes('OVEREXTENDED_CHASE')));

    // Case F2: Setup with RSI >= 78 is marked OVEREXTENDED_CHASE
    const rsiOverbought = evaluateAccumulationBreakoutStage({
      symbol: 'RSI_OVERBOUGHT',
      series: 'EQ',
      isT2tSeries: false,
      closePrice: 115.0,
      prevClose: 110.0,
      changePct: 4.55,
      delivPer: 65.0,
      avgDeliv5D: 60.0,
      delivQtyRatio: 1.6,
      deliveryCategory: 'A_AND_B',
      valid30dCount: 20,
      dailyGt60Count: 3,
      maxConsecutiveRolling5dGt60: 2,
      rvol: 2.8,
      avgTurnover20DCr: 20.0,
      liquidityPass: true,
      ema21: 100.0,
      aboveEma21: true,
      rsi14: 81.0, // RSI >= 78
      distFromHighPct: -0.2,
      stopDistancePct: 5.0,
      recentHistoryComplete: true,
    });
    assert.equal(rsiOverbought.qualityTier, 'OVEREXTENDED_CHASE');
    assert.equal(rsiOverbought.isOverextended, true);
  });

  await t.test('3. Market & Sector Alignment: classifies SUPPORTIVE, MIXED, COUNTER_TREND, and WAIT_FOR_DATA', () => {
    // A: Full supportive alignment (Market PASS, Sector PASS, NIFTY outperforming)
    const supportive = computeMarketSectorAlignment({
      marketRegimeStatus: 'PASS',
      sectorStrengthStatus: 'PASS',
      niftyRsStatus: 'OUTPERFORMING',
      relativeStrengthNifty: 1.45,
    });
    assert.equal(supportive, 'SUPPORTIVE');

    // B: Counter-trend: Both broad market and sector failing
    const counterTrendBoth = computeMarketSectorAlignment({
      marketRegimeStatus: 'FAIL',
      sectorStrengthStatus: 'FAIL',
      niftyRsStatus: 'NEUTRAL',
      relativeStrengthNifty: 0.1,
    });
    assert.equal(counterTrendBoth, 'COUNTER_TREND');

    // C: Counter-trend: Market failing and stock underperforming NIFTY
    const counterTrendUnderperforming = computeMarketSectorAlignment({
      marketRegimeStatus: 'FAIL',
      sectorStrengthStatus: 'PASS',
      niftyRsStatus: 'UNDERPERFORMING',
      relativeStrengthNifty: -2.5,
    });
    assert.equal(counterTrendUnderperforming, 'COUNTER_TREND');

    // D: Mixed: Market PASS, Sector FAIL
    const mixed = computeMarketSectorAlignment({
      marketRegimeStatus: 'PASS',
      sectorStrengthStatus: 'FAIL',
      niftyRsStatus: 'OUTPERFORMING',
      relativeStrengthNifty: 1.2,
    });
    assert.equal(mixed, 'MIXED');

    // E: Incomplete data: Market regime or sector waiting for data
    const waiting = computeMarketSectorAlignment({
      marketRegimeStatus: 'WAIT_FOR_DATA',
      sectorStrengthStatus: 'PASS',
      niftyRsStatus: 'OUTPERFORMING',
    });
    assert.equal(waiting, 'WAIT_FOR_DATA');
  });

  await t.test('4. Post-Mortem Diagnostic Tagging: assigns appropriate tags on losing/stopped-out setups', () => {
    // Case A: Winning setup does NOT receive diagnostic tags
    const winTags = evaluatePostMortemDiagnostics({
      returnPct: 8.5,
      maePct: -1.2,
      stopDistancePct: 4.0,
      outcome: 'TARGET_HIT',
      isOverextended: false,
      marketSectorAlignment: 'SUPPORTIVE',
      rvol: 2.1,
    });
    assert.deepEqual(winTags, []);

    // Case B: Stopped out after chasing an overextended entry
    const overextLossTags = evaluatePostMortemDiagnostics({
      returnPct: -4.4,
      maePct: -4.5,
      stopDistancePct: 4.0,
      outcome: 'STOP_HIT',
      isOverextended: true,
      distFromEma21Pct: 14.5,
      rsi14: 76.0,
      marketSectorAlignment: 'MIXED',
      rvol: 2.0,
      setupType: 'Breakout',
    });
    assert.ok(overextLossTags.includes('OVEREXTENDED_ENTRY'));
    assert.ok(overextLossTags.includes('STOP_LOSS_HIT'));

    // Case C: Loss in a counter-trend market with weak RVOL
    const counterTrendLossTags = evaluatePostMortemDiagnostics({
      returnPct: -3.8,
      maePct: -5.0,
      stopDistancePct: 4.0,
      outcome: 'STOP_HIT',
      isOverextended: false,
      marketSectorAlignment: 'COUNTER_TREND',
      marketRegimeStatus: 'FAIL',
      sectorStrengthStatus: 'FAIL',
      rvol: 1.2,
      setupType: 'No Clear Setup',
    });
    assert.ok(counterTrendLossTags.includes('COUNTER_TREND_MARKET_SECTOR'));
    assert.ok(counterTrendLossTags.includes('LOW_RVOL_NO_BREAKOUT'));
    assert.ok(counterTrendLossTags.includes('STOP_LOSS_HIT'));

    // Case D: Unverified corporate action discontinuity tag
    const seamTags = evaluatePostMortemDiagnostics({
      returnPct: -12.0,
      maePct: -15.0,
      stopDistancePct: 5.0,
      outcome: 'STOP_HIT',
      hasCorporateActionDiscontinuity: true,
      rvol: 1.8,
    });
    assert.ok(seamTags.includes('UNVERIFIED_DISCONTINUITY'));
    assert.ok(seamTags.includes('STOP_LOSS_HIT'));
  });

  await t.test('5. 5D / 10D Evaluation Horizon in backtest simulation exposes forward performance and diagnostics', () => {
    // Construct 60 daily Bhavcopy sessions with 30+ baseline sessions and a verified Delivery A/B breakout
    const bhavHistory: DailyBhavRow[] = [];
    const sessions: string[] = [];
    const baseDate = Date.parse('2026-06-01T00:00:00Z');
    let price = 100.0;

    for (let i = 0; i < 60; i++) {
      const d = new Date(baseDate + i * 86_400_000).toISOString().slice(0, 10);
      sessions.push(d);
      let dayChange = 0.2;
      let vol = 100_000;
      let deliv = 70.0;

      if (i === 38) {
        // Breakout bar on session 38: price jumps +4.5%, high volume
        dayChange = 4.5;
        vol = 350_000;
        price = 115.0;
      } else if (i > 38 && i <= 44) {
        // Forward 5D sessions: sustained higher
        price += 1.5;
      } else if (i > 44 && i <= 50) {
        // Forward 10D sessions: continues higher
        price += 1.0;
      } else {
        price += dayChange;
      }

      bhavHistory.push({
        symbol: 'TESTSIM',
        date: d,
        series: 'EQ',
        prevClose: price - dayChange,
        open: price - 0.2,
        high: price + 1.0,
        low: price - 0.4,
        close: price,
        avgPrice: price,
        volume: vol,
        turnoverLacs: Number(((price * vol) / 100_000).toFixed(2)),
        trades: 1500,
        delivQty: Math.round(vol * (deliv / 100)),
        delivPer: deliv,
      });
    }

    const simResult = runDeliveryBacktestSimulation({
      symbol: 'TESTSIM',
      latestDate: sessions[sessions.length - 1],
      bhavHistory,
      yahooBars: [],
      signals: [],
      marketSessionDates: sessions,
      options: {
        holdDays: 10,
        targetR: 2.0,
        stopMode: 'PCT_5',
        signalScope: 'DELIV_AB_ONLY',
      },
    });

    assert.ok(simResult.trades.length > 0, 'Expected at least 1 simulated trade');
    const trade = simResult.trades[0];

    // Verify 5D and 10D forward returns are exposed on the trade
    assert.notEqual(trade.forward5dReturnPct, undefined);
    assert.notEqual(trade.forward10dReturnPct, undefined);
    assert.ok(typeof trade.forward5dReturnPct === 'number');
    assert.ok(typeof trade.forward10dReturnPct === 'number');

    // Verify forward horizon summary metrics on BacktestResult
    assert.ok(simResult.metrics.horizon5d, 'Expected horizon5d metrics on BacktestResult');
    assert.ok(simResult.metrics.horizon10d, 'Expected horizon10d metrics on BacktestResult');
    assert.equal(simResult.metrics.horizon5d.evaluatedCount, 1);
    assert.equal(simResult.metrics.horizon10d.evaluatedCount, 1);
    assert.equal(simResult.metrics.horizon5d.wins, 1);
    assert.equal(simResult.metrics.horizon10d.wins, 1);
    assert.equal(simResult.metrics.horizon5d.winRatePct, 100);
    assert.equal(simResult.metrics.horizon10d.winRatePct, 100);
    assert.ok(simResult.metrics.postMortemTagCounts !== undefined);
  });
});
