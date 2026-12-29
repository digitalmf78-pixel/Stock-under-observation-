import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentServerLifecycle } from './agentServerLifecycle.ts';

test('server lifecycle cancels a delayed startup callback when shutdown begins', async () => {
  const lifecycle = createAgentServerLifecycle();
  let started = false;
  lifecycle.scheduleStartup(() => { started = true; }, 20);
  assert.equal(lifecycle.beginShutdown(), true);
  assert.equal(lifecycle.isShuttingDown(), true);
  assert.equal(lifecycle.beginShutdown(), false);
  await new Promise((resolve) => setTimeout(resolve, 35));
  assert.equal(started, false);
});

test('server lifecycle prevents worker bootstrap after deferred warmup completes during shutdown', async () => {
  const lifecycle = createAgentServerLifecycle();
  let releaseWarmup: (() => void) | undefined;
  let warmupStarted: (() => void) | undefined;
  const warmupStartedPromise = new Promise<void>((resolve) => { warmupStarted = resolve; });
  const warmupGate = new Promise<void>((resolve) => { releaseWarmup = resolve; });
  let workersStarted = false;

  const startup = (async () => {
    warmupStarted?.();
    await warmupGate;
    if (lifecycle.isShuttingDown()) return;
    workersStarted = true;
  })();

  await warmupStartedPromise;
  assert.equal(lifecycle.beginShutdown(), true);
  releaseWarmup?.();
  await startup;
  assert.equal(workersStarted, false);
});
