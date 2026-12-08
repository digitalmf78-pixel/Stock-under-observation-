import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { formatDeliveryCategoryLabel, isCurrentDeliveryABCategory } from './screenerDisplay.ts';

describe('Current Delivery A/B UI eligibility', () => {
  it('accepts only latest-five-session A categories', () => {
    assert.equal(isCurrentDeliveryABCategory('A_AND_B'), true);
    assert.equal(isCurrentDeliveryABCategory('A_ONLY'), true);
    assert.equal(isCurrentDeliveryABCategory('B_ONLY'), false);
    assert.equal(isCurrentDeliveryABCategory('NONE'), false);
    assert.equal(isCurrentDeliveryABCategory('WAIT_FOR_DATA'), false);
    assert.equal(isCurrentDeliveryABCategory(null), false);
    assert.equal(isCurrentDeliveryABCategory('LEGACY_UNKNOWN'), false);
    const legacyLabel = formatDeliveryCategoryLabel('B_ONLY');
    assert.equal(legacyLabel.label, 'Legacy B · Not Eligible');
    assert.equal(legacyLabel.shortLabel, 'Legacy B');
    const waitingLabel = formatDeliveryCategoryLabel('WAIT_FOR_DATA');
    assert.equal(waitingLabel.description, 'Waiting for the latest five consecutive NSE trading sessions');
  });
});
