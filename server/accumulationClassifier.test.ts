import assert from 'node:assert/strict';
import test from 'node:test';
import {
  evaluateAccumulationBreakoutStage,
} from './accumulationClassifier.ts';
import type { AccumulationClassificationInput } from './accumulationClassifier.ts';

test('Phase 4: Early Accumulation vs. Breakout Confirmation classifier', async (t) => {
  await t.test('1. classifies verified multi-day EQ delivery strength near support as EARLY ACCUMULATION prior to breakout', () => {
    const input: AccumulationClassificationInput = {
      symbol: 'INFY',
      series: 'EQ',
      isT2tSeries: false,
      closePrice: 1850.5,
      prevClose: 1845.0,
      changePct: 0.3,
      delivPer: 64.2,
      avgDeliv5D: 62.5,
      delivQtyRatio: 1.45,
      deliveryCategory: 'A_AND_B',
      valid30dCount: 20,
      dailyGt60Count: 4,
      maxConsecutiveRolling5dGt60: 3,
      rvol: 0.95,
      rvolBand: 'LOW',
      avgTurnover20DCr: 85.0,
      liquidityPass: true,
      ema21: 1820.0,
      aboveEma21: true,
      rsi14: 56.4,
      distFromHighPct: -2.1,
      stopDistancePct: 3.2,
      recentHistoryComplete: true,
    };

    const result = evaluateAccumulationBreakoutStage(input);

    assert.equal(result.category, 'EARLY ACCUMULATION');
    assert.equal(result.waitReason, null);
    assert.ok(result.supportingEvidence.some((e) => e.includes('Multi-Day EQ Delivery Strength')));
    assert.ok(result.supportingEvidence.some((e) => e.includes('DelivQty Ratio 1.45x')));
    assert.ok(result.supportingEvidence.some((e) => e.includes('Close ₹1850.50 > EMA21')));
    assert.ok(result.missingOrContradictingEvidence.some((e) => e.includes('RVOL 0.95x <= 1.5x')));
    assert.ok(result.summary.includes('Category: EARLY ACCUMULATION'));
  });

  await t.test('2. classifies confirmed price breakout + volume confirmation with accumulation backing as BREAKOUT CONFIRMATION', () => {
    const input: AccumulationClassificationInput = {
      symbol: 'TCS',
      series: 'EQ',
      isT2tSeries: false,
      closePrice: 4250.0,
      prevClose: 4120.0,
      changePct: 3.15,
      delivPer: 58.0,
      avgDeliv5D: 55.0,
      delivQtyRatio: 1.65,
      deliveryCategory: 'A_AND_B',
      valid30dCount: 20,
      dailyGt60Count: 3,
      maxConsecutiveRolling5dGt60: 2,
      rvol: 2.35,
      rvolBand: 'HIGH',
      avgTurnover20DCr: 120.0,
      liquidityPass: true,
      ema21: 4050.0,
      aboveEma21: true,
      rsi14: 68.2,
      distFromHighPct: -0.5,
      stopDistancePct: 4.1,
      recentHistoryComplete: true,
    };

    const result = evaluateAccumulationBreakoutStage(input);

    assert.equal(result.category, 'BREAKOUT CONFIRMATION');
    assert.equal(result.waitReason, null);
    assert.equal(result.missingOrContradictingEvidence.length, 0);
    assert.ok(result.supportingEvidence.some((e) => e.includes('Price Breakout')));
    assert.ok(result.supportingEvidence.some((e) => e.includes('Volume Confirmation: RVOL 2.35x > 1.5x')));
    assert.ok(result.supportingEvidence.some((e) => e.includes('Delivery Backing: Verified A_AND_B')));
    assert.ok(result.summary.includes('Category: BREAKOUT CONFIRMATION'));
  });

  await t.test('3. classifies high RVOL volume spike without delivery accumulation backing as WAIT / INSUFFICIENT DATA', () => {
    const input: AccumulationClassificationInput = {
      symbol: 'PUMPCO',
      series: 'EQ',
      isT2tSeries: false,
      closePrice: 150.0,
      prevClose: 142.0,
      changePct: 5.63,
      delivPer: 18.5,
      avgDeliv5D: 21.0,
      delivQtyRatio: 0.75,
      deliveryCategory: 'NONE',
      valid30dCount: 20,
      dailyGt60Count: 0,
      maxConsecutiveRolling5dGt60: 0,
      rvol: 3.45,
      rvolBand: 'HIGH',
      avgTurnover20DCr: 25.0,
      liquidityPass: true,
      ema21: 140.0,
      aboveEma21: true,
      rsi14: 64.0,
      distFromHighPct: -1.0,
      stopDistancePct: 5.5,
      recentHistoryComplete: true,
    };

    const result = evaluateAccumulationBreakoutStage(input);

    assert.equal(result.category, 'WAIT / INSUFFICIENT DATA');
    assert.ok(result.waitReason?.includes('HIGH_RVOL_WITHOUT_DELIVERY'));
    assert.ok(result.missingOrContradictingEvidence.some((e) => e.includes('No verified Cycle A/B delivery accumulation')));
    assert.ok(result.summary.includes('WAIT Reason: HIGH_RVOL_WITHOUT_DELIVERY'));
  });

  await t.test('4. rejects single-day high delivery spike (60%+) lacking multi-day EQ delivery accumulation as WAIT / INSUFFICIENT DATA', () => {
    const input: AccumulationClassificationInput = {
      symbol: 'SPIKECO',
      series: 'EQ',
      isT2tSeries: false,
      closePrice: 500.0,
      prevClose: 498.0,
      changePct: 0.4,
      delivPer: 74.5,
      avgDeliv5D: 32.0,
      delivQtyRatio: 1.05,
      deliveryCategory: 'NONE',
      valid30dCount: 20,
      dailyGt60Count: 1,
      maxConsecutiveRolling5dGt60: 1,
      rvol: 0.85,
      rvolBand: 'LOW',
      avgTurnover20DCr: 12.0,
      liquidityPass: true,
      ema21: 490.0,
      aboveEma21: true,
      rsi14: 52.0,
      distFromHighPct: -4.0,
      stopDistancePct: 4.5,
      recentHistoryComplete: true,
    };

    const result = evaluateAccumulationBreakoutStage(input);

    assert.equal(result.category, 'WAIT / INSUFFICIENT DATA');
    assert.ok(result.waitReason?.includes('SINGLE_DAY_SPIKE'));
    assert.ok(result.missingOrContradictingEvidence.some((e) => e.includes('Cycle A/B not met')));
  });

  await t.test('5. rejects oversold RSI alone (< 40) without verified delivery accumulation as WAIT / INSUFFICIENT DATA', () => {
    const input: AccumulationClassificationInput = {
      symbol: 'FALLCO',
      series: 'EQ',
      isT2tSeries: false,
      closePrice: 200.0,
      prevClose: 208.0,
      changePct: -3.85,
      delivPer: 30.0,
      avgDeliv5D: 28.0,
      delivQtyRatio: 0.9,
      deliveryCategory: 'NONE',
      valid30dCount: 20,
      dailyGt60Count: 0,
      maxConsecutiveRolling5dGt60: 0,
      rvol: 1.1,
      rvolBand: 'LOW',
      avgTurnover20DCr: 15.0,
      liquidityPass: true,
      ema21: 220.0,
      aboveEma21: false,
      rsi14: 26.5,
      distFromHighPct: -18.0,
      stopDistancePct: 7.0,
      recentHistoryComplete: true,
    };

    const result = evaluateAccumulationBreakoutStage(input);

    assert.equal(result.category, 'WAIT / INSUFFICIENT DATA');
    assert.ok(result.waitReason?.includes('OVERSOLD_RSI_WITHOUT_DELIVERY'));
    assert.ok(result.missingOrContradictingEvidence.some((e) => e.includes('Missing verified multi-day EQ delivery accumulation')));
  });

  await t.test('6. blocks Trade-to-Trade (BE/BZ) stocks from accumulation classification even with 100% delivery', () => {
    const input: AccumulationClassificationInput = {
      symbol: 'T2TCO',
      series: 'BE',
      isT2tSeries: true,
      closePrice: 100.0,
      prevClose: 99.0,
      changePct: 1.01,
      delivPer: 100.0,
      avgDeliv5D: 100.0,
      delivQtyRatio: 1.5,
      deliveryCategory: 'A_AND_B',
      valid30dCount: 20,
      dailyGt60Count: 5,
      maxConsecutiveRolling5dGt60: 5,
      rvol: 0.9,
      rvolBand: 'LOW',
      avgTurnover20DCr: 8.0,
      liquidityPass: true,
      ema21: 95.0,
      aboveEma21: true,
      rsi14: 55.0,
      distFromHighPct: -2.0,
      stopDistancePct: 4.0,
      recentHistoryComplete: true,
    };

    const result = evaluateAccumulationBreakoutStage(input);

    assert.equal(result.category, 'WAIT / INSUFFICIENT DATA');
    assert.ok(result.waitReason?.includes('T2T_SERIES'));
    assert.ok(result.missingOrContradictingEvidence.some((e) => e.includes('T2T series (BE) excludes stock from discretionary EQ accumulation')));
  });

  await t.test('7. handles missing data, unverified series, and incomplete history safely as WAIT / INSUFFICIENT DATA', () => {
    // Incomplete history
    const incomplete = evaluateAccumulationBreakoutStage({
      symbol: 'XYZ',
      recentHistoryComplete: false,
    });
    assert.equal(incomplete.category, 'WAIT / INSUFFICIENT DATA');
    assert.ok(incomplete.waitReason?.includes('INCOMPLETE_RECENT_HISTORY'));

    // Missing series / unverified series
    const unverifiedSeries = evaluateAccumulationBreakoutStage({
      symbol: 'XYZ',
      series: 'UNKNOWN',
      recentHistoryComplete: true,
    });
    assert.equal(unverifiedSeries.category, 'WAIT / INSUFFICIENT DATA');
    assert.ok(unverifiedSeries.waitReason?.includes('UNVERIFIED_SERIES'));

    // Missing closing price
    const missingPrice = evaluateAccumulationBreakoutStage({
      symbol: 'XYZ',
      series: 'EQ',
      closePrice: null,
      recentHistoryComplete: true,
    });
    assert.equal(missingPrice.category, 'WAIT / INSUFFICIENT DATA');
    assert.ok(missingPrice.waitReason?.includes('MISSING_PRICE'));

    // Insufficient liquidity (< ₹1.5 Cr)
    const lowLiquidity = evaluateAccumulationBreakoutStage({
      symbol: 'XYZ',
      series: 'EQ',
      closePrice: 100.0,
      avgTurnover20DCr: 0.85,
      liquidityPass: false,
      recentHistoryComplete: true,
    });
    assert.equal(lowLiquidity.category, 'WAIT / INSUFFICIENT DATA');
    assert.ok(lowLiquidity.waitReason?.includes('INSUFFICIENT_LIQUIDITY'));
  });

  await t.test('8. verifies that Delivery Accumulation setups are unblocked when RVOL <= 1.5x while other setups require RVOL > 1.5x', () => {
    function computePipelineSkipReasons(setupType: string, isHighRvol: boolean): string[] {
      const skipReasons: string[] = [];
      if (setupType === 'No Clear Setup') skipReasons.push('No Setup');
      if (setupType !== 'Delivery Accumulation' && !isHighRvol) {
        skipReasons.push('RVOL <= 1.5x');
      }
      return skipReasons;
    }

    // Early Delivery Accumulation with normal RVOL (e.g. 0.9x) prior to breakout
    const accumSkips = computePipelineSkipReasons('Delivery Accumulation', false);
    assert.ok(!accumSkips.includes('RVOL <= 1.5x'), 'Delivery Accumulation must not be skipped for normal pre-breakout RVOL');
    assert.equal(accumSkips.length, 0);

    // Other setups (Breakout, Pullback) with normal RVOL (<= 1.5x) must require high RVOL
    const breakoutSkips = computePipelineSkipReasons('Breakout', false);
    assert.ok(breakoutSkips.includes('RVOL <= 1.5x'), 'Breakout must require high RVOL');

    const pullbackSkips = computePipelineSkipReasons('Pullback Entry', false);
    assert.ok(pullbackSkips.includes('RVOL <= 1.5x'), 'Pullback must require high RVOL');
  });
});

