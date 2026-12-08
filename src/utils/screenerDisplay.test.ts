import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { formatDeliveryCategoryLabel, formatSwingTierLabel, isCurrentDeliveryABCategory, resolveLiquidityGatePass } from './screenerDisplay.ts';

describe('Swing tier liquidity gate display', () => {
  it('shows unavailable archive evidence as N/A instead of a false threshold failure', () => {
    assert.equal(resolveLiquidityGatePass({
      avgTurnover20DCr: 2.4,
      liquidityPass: false,
      liquidityTier: 'WAIT_FOR_DATA',
    } as any), null);
    assert.equal(resolveLiquidityGatePass({
      avgTurnover20DCr: 1.2,
      liquidityPass: false,
      liquidityTier: 'BELOW_MIN',
    } as any), false);
    assert.equal(resolveLiquidityGatePass({
      avgTurnover20DCr: 1.5,
      liquidityPass: true,
      liquidityTier: 'LOW',
    } as any), true);
    assert.equal(resolveLiquidityGatePass({
      avgTurnover20DCr: null,
      liquidityPass: false,
      liquidityTier: 'WAIT_FOR_DATA',
    } as any), null);
  });
});

describe('Current Delivery A/B UI eligibility', () => {
  it('accepts only latest-five-session A categories', () => {
    assert.equal(isCurrentDeliveryABCategory('A_AND_B'), true);
    assert.equal(isCurrentDeliveryABCategory('A_ONLY'), true);
    assert.equal(isCurrentDeliveryABCategory('B_ONLY'), false);
    assert.equal(isCurrentDeliveryABCategory('NONE'), false);
    assert.equal(isCurrentDeliveryABCategory('WAIT_FOR_DATA'), false);
    assert.equal(isCurrentDeliveryABCategory(null), false);
    assert.equal(isCurrentDeliveryABCategory('LEGACY_UNKNOWN'), false);
    const averageLabel = formatDeliveryCategoryLabel('A_ONLY');
    assert.equal(averageLabel.description, 'Latest five-session average delivery is at least 60%');
    const combinedLabel = formatDeliveryCategoryLabel('A_AND_B');
    assert.equal(
      combinedLabel.description,
      'Latest 5-session average >=60% and each of those five sessions individually >=60%'
    );
    const legacyLabel = formatDeliveryCategoryLabel('B_ONLY');
    assert.equal(legacyLabel.label, 'Legacy B · Not Eligible');
    assert.equal(legacyLabel.shortLabel, 'Legacy B');
    const waitingLabel = formatDeliveryCategoryLabel('WAIT_FOR_DATA');
    assert.equal(waitingLabel.description, 'Waiting for the latest five consecutive NSE trading sessions');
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
    assert.match(tier3Label.description, /EMA21/);
    assert.match(tier3Label.description, /delivery-quantity expansion/);
  });

});
