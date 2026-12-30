import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildAimiWorkerCheckpointProjection,
  deriveAimiEventConsumerResultStatus,
  mapAimiWorkerStatusToCheckpointStatus,
} from './agentWorkerCheckpoint.ts';

test('worker status vocabulary maps explicitly to the bounded checkpoint enum', () => {
  assert.equal(mapAimiWorkerStatusToCheckpointStatus('IDLE'), 'IDLE');
  assert.equal(mapAimiWorkerStatusToCheckpointStatus('RUNNING'), 'RUNNING');
  assert.equal(mapAimiWorkerStatusToCheckpointStatus('SUCCESS'), 'OK');
  assert.equal(mapAimiWorkerStatusToCheckpointStatus('SESSION_COMPLETE'), 'OK');
  assert.equal(mapAimiWorkerStatusToCheckpointStatus('PARTIAL'), 'FAILED');
  assert.equal(mapAimiWorkerStatusToCheckpointStatus('UNAVAILABLE'), 'FAILED');
  assert.equal(mapAimiWorkerStatusToCheckpointStatus('FAILED'), 'FAILED');
  assert.equal(mapAimiWorkerStatusToCheckpointStatus('UNKNOWN'), null);
});

test('checkpoint projection retains the original result status and worker metadata', () => {
  const projection = buildAimiWorkerCheckpointProjection({
    resultStatus: 'UNAVAILABLE',
    lastSessionDate: '2026-12-29',
    metadata: { scannerSymbols: 0, feedAccepted: 12 },
    errors: ['Scanner unavailable'],
  });
  assert.ok(projection);
  assert.equal(projection.lastStatus, 'FAILED');
  assert.equal(projection.lastSessionDate, '2026-12-29');
  assert.equal(projection.lastError, 'Scanner unavailable');
  assert.deepEqual(projection.cursorJson, {
    schemaVersion: 1,
    resultStatus: 'UNAVAILABLE',
    scannerSymbols: 0,
    feedAccepted: 12,
    errorCount: 1,
  });
});

test('unknown worker result status is rejected rather than downgraded to success', () => {
  assert.equal(buildAimiWorkerCheckpointProjection({ resultStatus: 'DONE' }), null);
});

test('checkpoint error text is bounded without changing the result classification', () => {
  const projection = buildAimiWorkerCheckpointProjection({
    resultStatus: 'PARTIAL',
    errors: Array.from({ length: 25 }, (_, i) => String(i).repeat(400)),
  });
  assert.ok(projection);
  assert.equal(projection.lastStatus, 'FAILED');
  assert.ok((projection.lastError ?? '').length <= 500);
  assert.equal(projection.cursorJson.errorCount, 20);
});

test('event consumer counters derive IDLE, SUCCESS and PARTIAL distinctly', () => {
  assert.equal(deriveAimiEventConsumerResultStatus({
    claimed: 0, retried: 0, terminalFailed: 0, lostLease: 0, errors: [],
  }), 'IDLE');
  assert.equal(deriveAimiEventConsumerResultStatus({
    claimed: 3, retried: 0, terminalFailed: 0, lostLease: 0, errors: [],
  }), 'SUCCESS');
  assert.equal(deriveAimiEventConsumerResultStatus({
    claimed: 3, retried: 1, terminalFailed: 0, lostLease: 0, errors: [],
  }), 'PARTIAL');
  assert.equal(deriveAimiEventConsumerResultStatus({
    claimed: 3, retried: 0, terminalFailed: 1, lostLease: 0, errors: [],
  }), 'PARTIAL');
  assert.equal(deriveAimiEventConsumerResultStatus({
    claimed: 3, retried: 0, terminalFailed: 0, lostLease: 1, errors: [],
  }), 'PARTIAL');
  assert.equal(deriveAimiEventConsumerResultStatus({
    claimed: 3, retried: 0, terminalFailed: 0, lostLease: 0, errors: ['failed'],
  }), 'PARTIAL');
});

test('oversized or non-serializable checkpoint metadata is replaced by a bounded summary', () => {
  const oversized = buildAimiWorkerCheckpointProjection({
    resultStatus: 'PARTIAL',
    metadata: {
      scannerSymbols: 500,
      errors: Array.from({ length: 500 }, (_, i) => `error-${i}-${'x'.repeat(500)}`),
    },
    errors: Array.from({ length: 500 }, (_, i) => `worker-error-${i}-${'y'.repeat(500)}`),
  });
  assert.ok(oversized);
  assert.equal(oversized.cursorJson.metadataTruncated, true);
  assert.ok(Number(oversized.cursorJson.metadataOriginalBytes) > 12 * 1024);
  assert.ok(Buffer.byteLength(JSON.stringify(oversized.cursorJson), 'utf8') <= 12 * 1024);
  assert.equal(oversized.cursorJson.metadataKeyCount, 2);
  assert.deepEqual(oversized.cursorJson.metadataKeys, ['scannerSymbols', 'errors']);

  const circular: Record<string, unknown> = {};
  circular.self = circular;
  const nonSerializable = buildAimiWorkerCheckpointProjection({
    resultStatus: 'FAILED',
    metadata: circular,
  });
  assert.ok(nonSerializable);
  assert.equal(nonSerializable.cursorJson.metadataTruncated, true);
  assert.equal(nonSerializable.cursorJson.metadataOriginalBytes, null);
});


test('checkpoint envelope stays within 12 KiB when metadata is just below its standalone limit', () => {
  const projection = buildAimiWorkerCheckpointProjection({
    resultStatus: 'PARTIAL',
    metadata: { detail: 'x'.repeat(12 * 1024 - 20) },
  });
  assert.ok(projection);
  assert.equal(projection.cursorJson.metadataTruncated, true);
  assert.ok(Buffer.byteLength(JSON.stringify(projection.cursorJson), 'utf8') <= 12 * 1024);
});
