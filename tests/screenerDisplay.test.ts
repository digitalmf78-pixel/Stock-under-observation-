import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  formatDeliveryCategoryLabel,
  formatFundamentalCoverageLabel,
  formatFundamentalFreshnessLabel,
  formatQualityTierLabel,
  formatSwingTierLabel,
  formatTopTurnStatusLabel,
  formatUTurnStatusLabel,
  getScreenerPresetPatch,
  isScreenerPresetActive,
  SCREENER_QUICK_PRESETS,
} from '../src/utils/screenerDisplay.ts';

describe('screenerDisplay human-readable labels', () => {
  it('maps internal delivery, tier, quality, U-Turn, and fundamental codes to human-friendly labels', () => {
    const deliv = formatDeliveryCategoryLabel('A_AND_B');
    assert.equal(deliv.label, 'High Deliv (A+B)');
    assert.ok(!deliv.label.includes('A_AND_B'));

    const t1 = formatSwingTierLabel('TIER_1_READY');
    const t2 = formatSwingTierLabel('TIER_2_ACCUMULATION');
    assert.equal(t1.shortLabel, 'T1 Ready');
    assert.equal(t2.shortLabel, 'T2 Accum');
    assert.ok(!t1.label.includes('TIER_1_READY'));
    assert.ok(!t2.label.includes('TIER_2_ACCUMULATION'));

    const uHold = formatUTurnStatusLabel('SUPPORT_HOLD');
    const uHoldAlias = formatUTurnStatusLabel('SUPP_HOLD');
    assert.equal(uHold.label, 'Support Hold');
    assert.equal(uHoldAlias.label, 'Support Hold');
    assert.ok(!uHold.label.includes('SUPP_HOLD'));
    assert.ok(!uHoldAlias.label.includes('SUPP_HOLD'));

    const overext = formatQualityTierLabel('OVEREXTENDED_CHASE', true);
    assert.equal(overext.label, 'Extended · Do Not Chase');
    assert.ok(!overext.label.includes('OVEREXTENDED_CHASE'));

    const topConf = formatTopTurnStatusLabel('CONFIRMED_TOP');
    assert.equal(topConf.label, 'Confirmed Top');

    const cov = formatFundamentalCoverageLabel('PARTIAL_DATA');
    assert.equal(cov.shortLabel, 'Partial');

    const fresh = formatFundamentalFreshnessLabel('LATEST');
    assert.equal(fresh.label, 'Fresh (<=90d)');
  });
});

describe('screenerDisplay quick filter presets', () => {
  it('includes All Stocks, Ready No-Chase, U-Turn Reversal, High-Deliv Breakout, and Clear Filters', () => {
    const labels = SCREENER_QUICK_PRESETS.map((p) => p.label);
    assert.ok(labels.includes('All Stocks'));
    assert.ok(labels.includes('Ready No-Chase'));
    assert.ok(labels.includes('U-Turn Reversal'));
    assert.ok(labels.includes('High-Deliv Breakout'));
    assert.ok(labels.includes('Clear Filters'));
  });

  it('produces valid V8 filter patches and detects active presets accurately', () => {
    const readyNoChase = getScreenerPresetPatch('READY_NO_CHASE');
    assert.equal(readyNoChase.delivery, 'UNION');
    assert.equal(readyNoChase.liquidity, 'PASS');
    assert.equal(readyNoChase.swingTier, 'T1_T2');
    assert.equal(readyNoChase.emaCross, 'BULLISH_ALIGNED');
    assert.equal(isScreenerPresetActive('READY_NO_CHASE', readyNoChase), true);
    assert.equal(isScreenerPresetActive('ALL_STOCKS', readyNoChase), false);

    const allStocks = getScreenerPresetPatch('ALL_STOCKS');
    assert.equal(allStocks.delivery, 'ALL');
    assert.equal(allStocks.liquidity, 'ALL');
    assert.equal(isScreenerPresetActive('ALL_STOCKS', allStocks), true);

    const uTurn = getScreenerPresetPatch('UTURN_READY');
    assert.equal(uTurn.uTurn, 'CONFIRMED_OR_TRIGGER');
    assert.equal(uTurn.sort, 'uTurn');
    assert.equal(isScreenerPresetActive('UTURN_READY', uTurn), true);

    const breakout = getScreenerPresetPatch('HIGH_DELIV_BREAKOUT');
    assert.equal(breakout.swingTier, 'TIER_1_READY');
    assert.equal(breakout.rvol, 'HIGH');
    assert.equal(isScreenerPresetActive('HIGH_DELIV_BREAKOUT', breakout), true);

    const cleared = getScreenerPresetPatch('CLEAR_FILTERS');
    assert.equal(cleared.delivery, 'UNION');
    assert.equal(cleared.liquidity, 'PASS');
    assert.equal(cleared.swingTier, 'ALL');
    assert.equal(isScreenerPresetActive('CLEAR_FILTERS', cleared), false);
  });
});
