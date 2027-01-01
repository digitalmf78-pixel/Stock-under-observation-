import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startAgentFeedScheduler } from './agentFeedPoller.ts';
import { startAgentEventConsumerScheduler } from './agentEventConsumer.ts';
import { startAgentPriceContextRefreshScheduler } from './agentPriceContextRefresh.ts';
import { startAgentForecastLifecycleScheduler } from './agentForecastLifecycleWorker.ts';
import { startAgentForecastGenerationScheduler } from './agentForecastGenerationWorker.ts';

test('all AI Brain schedulers drain their active cycle when stopped', async () => {
  const cases = [
    {
      name: 'feed poller',
      start: (worker: never) => startAgentFeedScheduler({ poller: worker, intervalMs: 60_000 }),
    },
    {
      name: 'event consumer',
      start: (worker: never) => startAgentEventConsumerScheduler({ consumer: worker, intervalMs: 1_000 }),
    },
    {
      name: 'price context refresh',
      start: (worker: never) => startAgentPriceContextRefreshScheduler({ refresher: worker, intervalMs: 10_000 }),
    },
    {
      name: 'forecast lifecycle',
      start: (worker: never) => startAgentForecastLifecycleScheduler({ worker, intervalMs: 10_000 }),
    },
    {
      name: 'forecast generation',
      start: (worker: never) => startAgentForecastGenerationScheduler({ worker, intervalMs: 60_000 }),
    },
  ];

  for (const item of cases) {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    const scheduler = item.start({ runCycle: () => pending } as never);
    let drained = false;
    const stopping = scheduler.stop().then(() => { drained = true; });
    await Promise.resolve();
    assert.equal(drained, false, item.name + ' must wait for its active cycle');
    release();
    await stopping;
    assert.equal(drained, true, item.name + ' must finish draining');
    assert.equal(await scheduler.runNow(), null, item.name + ' must reject new ticks after stop');
  }
});
