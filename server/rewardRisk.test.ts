import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateRewardRiskRatio } from './rewardRisk.ts';

test('reward:risk uses the actual entry-zone high, stop, and target prices', () => {
  assert.equal(calculateRewardRiskRatio(100.5, 85, 130), 1.90);
});

test('reward:risk does not use the target-construction floor as the actual stop denominator', () => {
  assert.equal(calculateRewardRiskRatio(0.07, 0.05, 0.17), 5.00);
});

test('reward:risk is unavailable when long entry/stop/target ordering is invalid', () => {
  assert.equal(calculateRewardRiskRatio(100, 100, 120), null);
  assert.equal(calculateRewardRiskRatio(100, 101, 120), null);
  assert.equal(calculateRewardRiskRatio(100, 90, 100), null);
  assert.equal(calculateRewardRiskRatio(Number.NaN, 90, 120), null);
});
