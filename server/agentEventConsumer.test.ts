import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAgentEventStore } from './agentEventStore.ts';
import { createAgentEventCasebook } from './agentEventCasebook.ts';
import type { AgentEventRecord } from './agentEventStore.ts';
import { createAgentEventConsumer } from './agentEventConsumer.ts';

function event(id: string, attemptCount = 1): AgentEventRecord {
  return {
    schemaVersion: 1,
    eventId: id.padEnd(64, '0').slice(0, 64),
    dedupeKey: 'GNEWS:' + id,
    eventType: 'NEWS_ITEM',
    source: 'GNEWS',
    sourceEventId: id,
    eventTimeUtc: '2026-12-28T09:00:00.000Z',
    observedAtUtc: '2026-12-28T09:01:00.000Z',
    ingestedAtUtc: '2026-12-28T09:01:01.000Z',
    symbols: ['ABC'],
    sectors: ['Industrials'],
    sourceUrl: 'https://example.com/' + id,
    payload: { headline: 'Company event' },
    status: 'PROCESSING',
    attemptCount,
    lastError: null,
    processedAtUtc: null,
    leaseOwner: 'worker-01',
    leaseExpiresAtUtc: '2026-12-28T09:02:00.000Z',
    nextAttemptAtUtc: null,
  };
}

function fakeStore(events: AgentEventRecord[]) {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const remaining = [...events];
  return {
    calls,
    async claimPending(workerId: string, options?: { limit?: number; leaseMs?: number; maxAttempts?: number; retryBaseMs?: number }) {
      calls.push({ method: 'claim', args: [workerId, options] });
      return remaining.splice(0, options?.limit ?? 20);
    },
    async renewLease(eventId: string, workerId: string, leaseMs?: number) { calls.push({ method: 'renew', args: [eventId, workerId, leaseMs] }); return true; },
    async acknowledge(eventId: string, workerId: string) {
      calls.push({ method: 'ack', args: [eventId, workerId] });
      return true;
    },
    async fail(eventId: string, workerId: string, error: string, options?: { retryDelayMs?: number; maxAttempts?: number }) {
      calls.push({ method: 'fail', args: [eventId, workerId, error, options] });
      return true;
    },
    async getStats() {
      return { revision: 1, total: 1, pending: 0, processing: 0, processed: 1, failed: 0 };
    },
  };
}

test('consumer writes durable evidence case before acknowledging queue event', async () => {
  const queued = [event('one')];
  const store = fakeStore(queued);
  const casebookCalls: string[] = [];
  const consumer = createAgentEventConsumer({
    eventStore: store,
    casebook: {
      async upsertEvent(item) { casebookCalls.push(item.eventId); return { createdCases: 1, linkedCases: 0, revision: 1 }; },
      async getStats() { return { revision: 1, totalCases: 1, evidenceLinks: 1, scopes: 1 }; },
    },
    workerId: 'worker-01',
    now: () => new Date('2026-12-28T10:00:00.000Z'),
  });
  const result = await consumer.runCycle();
  assert.equal(result.claimed, 1);
  assert.equal(result.processed, 1);
  assert.deepEqual(casebookCalls, [queued[0]?.eventId]);
  assert.deepEqual(store.calls.map((item) => item.method), ['claim', 'ack', 'claim']);
});

test('consumer retries casebook failures with bounded exponential backoff', async () => {
  const store = fakeStore([event('two', 2)]);
  let capturedOptions: unknown = null;
  const consumer = createAgentEventConsumer({
    eventStore: store,
    casebook: {
      async upsertEvent() { throw new Error('casebook disk unavailable'); },
      async getStats() { return { revision: 0, totalCases: 0, evidenceLinks: 0, scopes: 0 }; },
    },
    workerId: 'worker-01',
    retryBaseMs: 10_000,
  });
  const originalFail = store.fail.bind(store);
  store.fail = async (eventId, workerId, error, options) => {
    capturedOptions = options;
    return originalFail(eventId, workerId, error, options);
  };
  const result = await consumer.runCycle();
  assert.equal(result.retried, 1);
  assert.equal(result.terminalFailed, 0);
  assert.deepEqual(store.calls.find((item) => item.method === 'claim')?.args[1], { limit: 1, leaseMs: 60_000, maxAttempts: 5, retryBaseMs: 10_000 });
  assert.deepEqual(capturedOptions, { retryDelayMs: 20_000, maxAttempts: 5 });
  assert.equal(store.calls.some((item) => item.method === 'ack'), false);
});

test('consumer marks final-attempt casebook failure terminal and reports lost leases', async () => {
  const store = fakeStore([event('three', 5)]);
  store.acknowledge = async () => false;
  const consumer = createAgentEventConsumer({
    eventStore: store,
    casebook: {
      async upsertEvent() { throw new Error('permanent invalid evidence'); },
      async getStats() { return { revision: 0, totalCases: 0, evidenceLinks: 0, scopes: 0 }; },
    },
    workerId: 'worker-01',
  });
  const result = await consumer.runCycle();
  assert.equal(result.terminalFailed, 1);
  assert.equal(result.lostLease, 0);
  assert.equal(store.calls.some((item) => item.method === 'fail'), true);
});

test('consumer records lost lease when acknowledgement is rejected after durable upsert', async () => {
  const store = fakeStore([event('four')]);
  store.acknowledge = async () => false;
  const consumer = createAgentEventConsumer({
    eventStore: store,
    casebook: {
      async upsertEvent() { return { createdCases: 1, linkedCases: 0, revision: 1 }; },
      async getStats() { return { revision: 1, totalCases: 1, evidenceLinks: 1, scopes: 1 }; },
    },
    workerId: 'worker-01',
  });
  const result = await consumer.runCycle();
  assert.equal(result.processed, 0);
  assert.equal(result.lostLease, 1);
});


test('consumer integrates real event store and persistent casebook before queue completion', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-consumer-integration-'));
  try {
    const eventStore = createAgentEventStore({ storePath: path.join(dir, 'events.json') });
    const casebook = createAgentEventCasebook({ casebookPath: path.join(dir, 'cases.json') });
    await eventStore.ingest({
      eventType: 'NEWS_ITEM',
      source: 'GNEWS',
      sourceEventId: 'integration-001',
      eventTimeUtc: '2026-12-28T09:00:00.000Z',
      observedAtUtc: '2026-12-28T09:01:00.000Z',
      symbols: ['ABC'],
      sectors: ['Industrials'],
      sourceUrl: 'https://example.com/integration',
      payload: { headline: 'ABC wins a new order' },
    });
    const consumer = createAgentEventConsumer({
      eventStore,
      casebook,
      workerId: 'integration-worker',
    });
    const result = await consumer.runCycle();
    assert.equal(result.claimed, 1);
    assert.equal(result.processed, 1);
    assert.equal((await eventStore.getStats()).processed, 1);
    const caseStats = await casebook.getStats();
    assert.equal(caseStats.totalCases, 2);
    assert.equal(caseStats.evidenceLinks, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test('consumer claims sequential events just in time so later items do not lose their lease in a slow batch', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-consumer-just-in-time-'));
  let currentTime = new Date('2026-12-28T10:00:00.000Z');
  try {
    const eventStore = createAgentEventStore({ storePath: path.join(dir, 'events.json'), now: () => currentTime });
    const casebook = createAgentEventCasebook({ casebookPath: path.join(dir, 'cases.json') });
    for (const id of ['slow-one', 'slow-two']) {
      await eventStore.ingest({
        eventType: 'NEWS_ITEM', source: 'GNEWS', sourceEventId: id,
        eventTimeUtc: '2026-12-28T09:00:00.000Z', observedAtUtc: '2026-12-28T09:01:00.000Z',
        symbols: ['ABC'], payload: { headline: id },
      });
    }
    const original = casebook.upsertEvent.bind(casebook);
    (casebook as unknown as { upsertEvent: typeof casebook.upsertEvent }).upsertEvent = async eventRecord => {
      const result = await original(eventRecord);
      currentTime = new Date(currentTime.getTime() + 40_000);
      return result;
    };
    const consumer = createAgentEventConsumer({
      eventStore, casebook, workerId: 'slow-batch-worker',
      batchSize: 2, leaseMs: 60_000, now: () => currentTime,
    });
    const result = await consumer.runCycle();
    assert.equal(result.claimed, 2);
    assert.equal(result.processed, 2);
    assert.equal(result.lostLease, 0);
    assert.equal((await eventStore.getStats()).processed, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test('consumer heartbeats a single event lease while casebook persistence exceeds the lease duration', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-consumer-heartbeat-'));
  try {
    const eventStore = createAgentEventStore({ storePath: path.join(dir, 'events.json') });
    const casebook = createAgentEventCasebook({ casebookPath: path.join(dir, 'cases.json') });
    await eventStore.ingest({
      eventType: 'NEWS_ITEM', source: 'GNEWS', sourceEventId: 'heartbeat-001',
      eventTimeUtc: '2026-12-28T09:00:00.000Z', observedAtUtc: '2026-12-28T09:01:00.000Z',
      symbols: ['ABC'], payload: { headline: 'Slow casebook write' },
    });
    const original = casebook.upsertEvent.bind(casebook);
    (casebook as unknown as { upsertEvent: typeof casebook.upsertEvent }).upsertEvent = async item => {
      await new Promise(resolve => setTimeout(resolve, 1_500));
      return original(item);
    };
    const consumer = createAgentEventConsumer({
      eventStore, casebook, workerId: 'heartbeat-worker',
      batchSize: 1, leaseMs: 1_000,
    });
    const result = await consumer.runCycle();
    assert.equal(result.claimed, 1);
    assert.equal(result.processed, 1);
    assert.equal(result.lostLease, 0);
    assert.equal((await eventStore.getStats()).processed, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('separate consumers cannot claim the same pending event concurrently in one process', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-consumer-concurrent-'));
  try {
    const eventStore = createAgentEventStore({ storePath: path.join(dir, 'events.json') });
    const casebook = createAgentEventCasebook({ casebookPath: path.join(dir, 'cases.json') });
    await eventStore.ingest({
      eventType: 'NEWS_ITEM', source: 'GNEWS', sourceEventId: 'concurrent-001',
      eventTimeUtc: '2026-12-28T09:00:00.000Z', observedAtUtc: '2026-12-28T09:01:00.000Z',
      symbols: ['ABC'], payload: { headline: 'Concurrent event' },
    });
    let upserts = 0;
    const original = casebook.upsertEvent.bind(casebook);
    (casebook as unknown as { upsertEvent: typeof casebook.upsertEvent }).upsertEvent = async eventRecord => {
      upserts += 1;
      await new Promise(resolve => setTimeout(resolve, 5));
      return original(eventRecord);
    };
    const makeConsumer = (workerId: string) => createAgentEventConsumer({ eventStore, casebook, workerId });
    const results = await Promise.all([makeConsumer('consumer-one').runCycle(), makeConsumer('consumer-two').runCycle()]);
    assert.equal(results.reduce((sum, result) => sum + result.claimed, 0), 1);
    assert.equal(upserts, 1);
    assert.equal((await eventStore.getStats()).processed, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('event consumer scheduler stop drains its active cycle', async () => {
  let release: (() => void) | undefined;
  let started: (() => void) | undefined;
  const startedPromise = new Promise<void>((resolve) => { started = resolve; });
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const consumer = {
    async runCycle() {
      started?.();
      await gate;
      return { claimed: 0, processed: 0, retried: 0, terminalFailed: 0, lostLease: 0, errors: [], completedAtUtc: '2026-12-28T10:05:00.000Z' };
    },
    async getStatus() { return {}; },
  };
  const { startAgentEventConsumerScheduler } = await import('./agentEventConsumer.ts');
  const scheduler = startAgentEventConsumerScheduler({
    consumer: consumer as unknown as ReturnType<typeof import('./agentEventConsumer.ts').createAgentEventConsumer>,
    intervalMs: 60_000,
  });
  await startedPromise;
  let drained = false;
  const stopping = scheduler.stop().then(() => { drained = true; });
  await Promise.resolve();
  assert.equal(drained, false);
  release?.();
  await stopping;
  assert.equal(drained, true);
  assert.equal(await scheduler.runNow(), null);
});

