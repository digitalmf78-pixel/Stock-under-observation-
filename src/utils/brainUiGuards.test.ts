import test from 'node:test';
import assert from 'node:assert/strict';
import { canStartBrainSync, resolveBrokerReportAsOfDate, patternMemoryFailureState } from './brainUiGuards.ts';

test('Brain sync is blocked while initial brief load or another sync is active', () => {
  assert.equal(canStartBrainSync(true, false), false);
  assert.equal(canStartBrainSync(false, true), false);
  assert.equal(canStartBrainSync(true, true), false);
  assert.equal(canStartBrainSync(false, false), true);
});

test('broker report as-of date stays blank unless an explicit date is supplied', () => {
  assert.equal(resolveBrokerReportAsOfDate(null), '');
  assert.equal(resolveBrokerReportAsOfDate(undefined), '');
  assert.equal(resolveBrokerReportAsOfDate('   '), '');
  assert.equal(resolveBrokerReportAsOfDate(' 2026-12-22 '), '2026-12-22');
});


test('Pattern Memory failure state clears the previous horizon summary', () => {
  assert.deepEqual(patternMemoryFailureState('Pattern Memory request failed'), { summary: null, error: 'Pattern Memory request failed' });
});