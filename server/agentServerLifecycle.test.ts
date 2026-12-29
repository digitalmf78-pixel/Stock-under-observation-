import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { createAgentServerLifecycle, registerAgentServerShutdownSignals } from './agentServerLifecycle.ts';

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


test('repeated termination signals remain handled while graceful shutdown is in progress', () => {
  const signalSource = new EventEmitter();
  const lifecycle = createAgentServerLifecycle();
  let shutdownStarted = 0;
  const shutdown = () => {
    if (lifecycle.beginShutdown()) shutdownStarted += 1;
  };

  registerAgentServerShutdownSignals(signalSource, shutdown);
  signalSource.emit('SIGTERM');
  signalSource.emit('SIGTERM');
  signalSource.emit('SIGINT');

  assert.equal(shutdownStarted, 1);
  assert.equal(signalSource.listenerCount('SIGTERM'), 1);
  assert.equal(signalSource.listenerCount('SIGINT'), 1);
});
