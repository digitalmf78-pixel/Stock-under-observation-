import test from 'node:test';
import assert from 'node:assert/strict';
import { radarBatches } from './radarBatches.ts';

test('Radar includes every displayed symbol once across quote requests', () => {
  for (const n of [0, 1, 50, 51, 60, 101]) {
    const symbols = Array.from({ length: n }, (_, i) => String(i));
    const batches = radarBatches([...symbols, ...symbols]);
    assert.deepEqual(batches.flat(), symbols);
    assert.ok(batches.every(batch => batch.length > 0 && batch.length <= 50));
  }
});
