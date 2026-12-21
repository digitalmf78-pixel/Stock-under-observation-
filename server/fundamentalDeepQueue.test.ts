import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  loadFundamentalDeepAttempts,
  recordFundamentalDeepAttempts,
  selectFundamentalDeepTargets,
} from './fundamentalDeepQueue.ts';

test('deep queue prioritizes untouched symbols and preserves liquidity order for ties', () => {
  assert.deepEqual(
    selectFundamentalDeepTargets(
      ['TOP', 'NEXT', 'THIRD', 'FOURTH'],
      { TOP: '2026-12-20T10:00:00.000Z', NEXT: '2026-12-20T10:00:00.000Z' },
      3,
    ),
    ['THIRD', 'FOURTH', 'TOP'],
  );
});

test('deep queue rotates attempted symbols behind untouched backlog and retries oldest first', () => {
  const first = selectFundamentalDeepTargets(['A', 'B', 'C', 'D'], {}, 2);
  assert.deepEqual(first, ['A', 'B']);
  const attempts = { A: '2026-12-20T10:00:00.000Z', B: '2026-12-20T10:00:00.000Z' };
  assert.deepEqual(selectFundamentalDeepTargets(['A', 'B', 'C', 'D'], attempts, 2), ['C', 'D']);
  assert.deepEqual(selectFundamentalDeepTargets(['A', 'B'], attempts, 2), ['A', 'B']);
});

test('deep queue persists each chunk atomically and reloads its checkpoint', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fundamental-deep-queue-'));
  try {
    await recordFundamentalDeepAttempts(['tcs', ' INFY '], '2026-12-21T00:00:00.000Z', root);
    const saved = loadFundamentalDeepAttempts(root);
    assert.deepEqual(saved, { TCS: '2026-12-21T00:00:00.000Z', INFY: '2026-12-21T00:00:00.000Z' });
    await recordFundamentalDeepAttempts(['TCS'], '2026-12-22T00:00:00.000Z', root);
    assert.equal(loadFundamentalDeepAttempts(root).TCS, '2026-12-22T00:00:00.000Z');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
