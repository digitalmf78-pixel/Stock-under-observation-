import { deliveryWindowText } from './screenerDisplay.ts';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { formatDeliveryCategoryLabel, formatSwingTierLabel, isCurrentDeliveryABCategory, resolveLiquidityGatePass } from './screenerDisplay.ts';

describe('Swing tier liquidity gate display', () => {
  it('shows unavailable archive evidence as N/A instead of a false threshold failure', () => {
    assert.equal(resolveLiquidityGatePass({
      avgTurnover20DCr: 2.4,
      liquidityPass: false,
      liquidityTier: 'WAIT_FOR_DATA',
    }), null);
    assert.equal(resolveLiquidityGatePass({
      avgTurnover20DCr: 1.2,
      liquidityPass: false,
      liquidityTier: 'BELOW_MIN',
    }), false);
    assert.equal(resolveLiquidityGatePass({
      avgTurnover20DCr: 5,
      liquidityPass: true,
      liquidityTier: 'LOW',
    }), true);
    assert.equal(resolveLiquidityGatePass({
      avgTurnover20DCr: null,
      liquidityPass: false,
      liquidityTier: 'WAIT_FOR_DATA',
    }), null);
  });
});

describe('Current Delivery A/B UI eligibility', () => {
  it('accepts only 5-session A and B categories', () => {
    assert.equal(isCurrentDeliveryABCategory('A_AND_B'), true);
    assert.equal(isCurrentDeliveryABCategory('A_ONLY'), true);
    assert.equal(isCurrentDeliveryABCategory('B_ONLY'), false);
    assert.equal(isCurrentDeliveryABCategory('NONE'), false);
    assert.equal(isCurrentDeliveryABCategory('WAIT_FOR_DATA'), false);
    assert.equal(isCurrentDeliveryABCategory(null), false);
    assert.equal(isCurrentDeliveryABCategory('LEGACY_UNKNOWN'), false);
    const averageLabel = formatDeliveryCategoryLabel('A_ONLY');
    assert.equal(averageLabel.description, 'Latest 5 consecutive EQ sessions average ≥60%');
    const combinedLabel = formatDeliveryCategoryLabel('A_AND_B');
    assert.equal(
      combinedLabel.description,
      'Each of the latest 5 EQ sessions ≥60%'
    );
    const dailyLabel = formatDeliveryCategoryLabel('B_ONLY');
    assert.equal(dailyLabel.label, 'Delivery B only');
    assert.equal(dailyLabel.shortLabel, 'Deliv B');
    const waitingLabel = formatDeliveryCategoryLabel('WAIT_FOR_DATA');
    assert.equal(waitingLabel.description, 'Waiting for 5 consecutive valid EQ sessions');
  });
  it('describes all remaining Tier 1 gates for a Tier 2 row', () => {
    const tier2Label = formatSwingTierLabel('TIER_2_ACCUMULATION');
    assert.match(tier2Label.description, /RVOL >1\.5x/);
    assert.match(tier2Label.description, /positive EOD close/);
    assert.doesNotMatch(tier2Label.description, /RSI/);
  });

  it('describes every T3 fallback gate shown by the classifier', () => {
    const tier3Label = formatSwingTierLabel('TIER_3_RVOL_WATCH');
    assert.match(tier3Label.description, /Delivery A\/B/);
    assert.match(tier3Label.description, /EMA44/);
    assert.match(tier3Label.description, /delivery-quantity expansion/);
  });

});

describe('Delivery streak display', () => {
  it('shows separate session counts and hides incomplete evidence', () => {
    assert.equal(deliveryWindowText({deliveryMean5:61,aStreak21:7,bStreak21:3}), 'A 61.00% · 7/21 · B 3/21');
    assert.equal(deliveryWindowText({deliveryCategory:'WAIT_FOR_DATA'}), 'WAIT_FOR_DATA');
  });
});
