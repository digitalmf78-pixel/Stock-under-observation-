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
      avgTurnover20DCr: 1.5,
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
  it('accepts only 30-session A and B categories', () => {
    assert.equal(isCurrentDeliveryABCategory('A_AND_B'), true);
    assert.equal(isCurrentDeliveryABCategory('A_ONLY'), true);
    assert.equal(isCurrentDeliveryABCategory('B_ONLY'), true);
    assert.equal(isCurrentDeliveryABCategory('NONE'), false);
    assert.equal(isCurrentDeliveryABCategory('WAIT_FOR_DATA'), false);
    assert.equal(isCurrentDeliveryABCategory(null), false);
    assert.equal(isCurrentDeliveryABCategory('LEGACY_UNKNOWN'), false);
    const averageLabel = formatDeliveryCategoryLabel('A_ONLY');
    assert.equal(averageLabel.description, 'Mean delivery ≥60% across at least five valid EQ reports in the last 30 sessions');
    const combinedLabel = formatDeliveryCategoryLabel('A_AND_B');
    assert.equal(
      combinedLabel.description,
      'Mean ≥60% and at least five days ≥60% in the last 30 sessions'
    );
    const dailyLabel = formatDeliveryCategoryLabel('B_ONLY');
    assert.equal(dailyLabel.label, 'Delivery B only');
    assert.equal(dailyLabel.shortLabel, 'Deliv B');
    const waitingLabel = formatDeliveryCategoryLabel('WAIT_FOR_DATA');
    assert.equal(waitingLabel.description, 'Waiting for current EQ evidence and at least five valid reports in 30 sessions');
  });
  it('describes all remaining Tier 1 gates for a Tier 2 row', () => {
    const tier2Label = formatSwingTierLabel('TIER_2_ACCUMULATION');
    assert.match(tier2Label.description, /RVOL >1\.5x/);
    assert.match(tier2Label.description, /positive EOD close/);
    assert.match(tier2Label.description, /RSI 45–78/);
  });

  it('describes every T3 fallback gate shown by the classifier', () => {
    const tier3Label = formatSwingTierLabel('TIER_3_RVOL_WATCH');
    assert.match(tier3Label.description, /Delivery A\/B/);
    assert.match(tier3Label.description, /EMA44/);
    assert.match(tier3Label.description, /delivery-quantity expansion/);
  });

});

describe('30-session evidence display', () => {
  it('keeps coverage distinct from daily counts and never rounds a failed A to 60%', () => {
    assert.equal(deliveryWindowText({avgDeliv30D:59.999,valid30dSessions:25,dailyGt60Count:7}), 'A <60% (25/30 valid) · B 7/30');
    assert.equal(deliveryWindowText({avgDeliv30D:60,valid30dSessions:5,dailyGt60Count:5}), 'A 60.00% (5/30 valid) · B 5/30');
  });
});
