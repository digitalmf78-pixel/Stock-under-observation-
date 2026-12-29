import assert from 'node:assert/strict';
import test from 'node:test';
import { drainAgentWorkersWithinDeadline } from './agentWorkerShutdown.ts';

test('worker drain resolves true after every scheduler settles', async () => {
  assert.equal(await drainAgentWorkersWithinDeadline([
    Promise.resolve(),
    Promise.resolve('stopped'),
  ], 100), true);
});

test('worker drain reports false when a scheduler exceeds the bounded deadline', async () => {
  let release: (() => void) | undefined;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  assert.equal(await drainAgentWorkersWithinDeadline([pending], 10), false);
  release?.();
});

test('worker drain reports false when a scheduler stop rejects', async () => {
  assert.equal(await drainAgentWorkersWithinDeadline([
    Promise.resolve(),
    Promise.reject(new Error('stop failed')),
  ], 100), false);
});

test('worker drain rejects invalid deadlines', async () => {
  await assert.rejects(drainAgentWorkersWithinDeadline([], 0), /between 1 and 60000/);
  await assert.rejects(drainAgentWorkersWithinDeadline([], 60_001), /between 1 and 60000/);
});
