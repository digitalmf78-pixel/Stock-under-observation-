import test from 'node:test';
import assert from 'node:assert/strict';
import { requireCompleteBhavcopyRetention } from './bhavcopyArchiveRetention.ts';

test('archive workflow accepts an exactly completed 220-session retention result', () => {
  assert.doesNotThrow(() =>
    requireCompleteBhavcopyRetention({
      pruned: true,
      reason: 'Retained the latest 220 consecutive validated NSE sessions.',
      retainedSessions: 220,
      removedFiles: ['oldest.csv'],
    })
  );
});

test('archive workflow fails when the latest 220-session window is incomplete', () => {
  assert.throws(
    () =>
      requireCompleteBhavcopyRetention({
        pruned: false,
        reason: 'Retention skipped: latest 220 consecutive validated sessions are not complete.',
        retainedSessions: 219,
        removedFiles: [],
      }),
    /expected 220 validated sessions; retained 219/
  );
});

test('archive workflow fails if a successful retention result reports the wrong session count', () => {
  assert.throws(
    () =>
      requireCompleteBhavcopyRetention({
        pruned: true,
        reason: 'Unexpected retained count.',
        retainedSessions: 219,
        removedFiles: [],
      }),
    /expected 220 validated sessions; retained 219/
  );
});
