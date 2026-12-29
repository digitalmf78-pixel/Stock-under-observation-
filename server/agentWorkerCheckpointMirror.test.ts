import assert from 'node:assert/strict';
import test from 'node:test';
import { createAimiWorkerCheckpointMirror } from './agentWorkerCheckpointMirror.ts';

test('checkpoint mirror is disabled by default and performs no SQL write', async () => {
  let writes = 0;
  const mirror = createAimiWorkerCheckpointMirror({
    upsert: async () => { writes += 1; return undefined as never; },
  });
  assert.equal(await mirror.record({
    workerName: 'aimi-feed-poller',
    resultStatus: 'SUCCESS',
    completedAtUtc: '2026-12-29T10:00:00.000Z',
  }), false);
  assert.equal(writes, 0);
});

test('checkpoint mirror writes normalized status and preserves worker result metadata', async () => {
  const writes: Array<Record<string, unknown>> = [];
  const mirror = createAimiWorkerCheckpointMirror({
    enabled: true,
    upsert: async (input) => { writes.push(input as unknown as Record<string, unknown>); return undefined as never; },
  });
  assert.equal(await mirror.record({
    workerName: 'aimi-feed-poller',
    resultStatus: 'PARTIAL',
    completedAtUtc: '2026-12-29T10:00:00.000Z',
    lastSessionDate: '2026-12-29',
    metadata: { scannerSymbols: 0, acceptedAnnouncements: 4 },
    errors: ['scanner unavailable'],
  }), true);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].lastStatus, 'FAILED');
  assert.equal(writes[0].lastSessionDate, '2026-12-29');
  assert.equal(writes[0].lastError, 'scanner unavailable');
  assert.deepEqual(writes[0].cursorJson, {
    schemaVersion: 1,
    resultStatus: 'PARTIAL',
    scannerSymbols: 0,
    acceptedAnnouncements: 4,
    errorCount: 1,
  });
});

test('SQL checkpoint mirror outage is isolated and reported without throwing', async () => {
  let reported = 0;
  const mirror = createAimiWorkerCheckpointMirror({
    enabled: true,
    upsert: async () => { throw new Error('database unavailable'); },
    onError: () => { reported += 1; },
  });
  assert.equal(await mirror.record({
    workerName: 'aimi-forecast-generation',
    resultStatus: 'UNAVAILABLE',
    completedAtUtc: '2026-12-29T10:00:00.000Z',
  }), false);
  assert.equal(reported, 1);
});

test('unknown worker result status never reaches SQL', async () => {
  let writes = 0;
  const mirror = createAimiWorkerCheckpointMirror({
    enabled: true,
    upsert: async () => { writes += 1; return undefined as never; },
  });
  assert.equal(await mirror.record({
    workerName: 'aimi-feed-poller',
    resultStatus: 'DONE' as never,
    completedAtUtc: '2026-12-29T10:00:00.000Z',
  }), false);
  assert.equal(writes, 0);
});
