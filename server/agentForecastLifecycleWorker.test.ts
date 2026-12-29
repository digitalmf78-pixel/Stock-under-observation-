import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createAgentForecastLifecycleWorker,
  getDefaultAgentForecastLifecycleStatus,
  startAgentForecastLifecycleScheduler,
} from './agentForecastLifecycleWorker.ts';
import type { AgentForecastLedgerDocument, AgentForecastResolveResult } from './agentForecastLedger.ts';

function makeDoc(): AgentForecastLedgerDocument {
  const issue = (forecastId: string, symbol: string) => ({
    schemaVersion: 1 as const,
    recordId: 'r-' + forecastId,
    forecastId,
    eventType: 'ISSUED' as const,
    recordedAtUtc: '2026-12-29T01:00:00.000Z',
    issue: { symbol },
  });
  return {
    schemaVersion: 1,
    revision: 3,
    updatedAtUtc: '2026-12-29T01:00:00.000Z',
    events: [
      issue('a'.repeat(64), 'AAA'),
      issue('b'.repeat(64), 'BBB'),
      issue('c'.repeat(64), 'CCC'),
      {
        schemaVersion: 1,
        recordId: 'resolved-c',
        forecastId: 'c'.repeat(64),
        eventType: 'RESOLVED',
        recordedAtUtc: '2026-12-29T01:00:00.000Z',
      },
    ],
  } as unknown as AgentForecastLedgerDocument;
}


test('lifecycle resolves against validated EOD session when audit reference date is newer', async () => {
  const validatedSession = '2026-12-28';
  let receivedAsOf = '';
  const worker = createAgentForecastLifecycleWorker({
    ledger: {
      read: makeDoc,
      async resolveFromBars(_id, _history, resolutionAsOfDate) {
        receivedAsOf = resolutionAsOfDate;
        return { status: 'WAITING_FOR_MATURITY', requiredSessions: 5, availableSessions: 2 };
      },
    },
    priceSource: {
      getLatestValidatedSessionDate: () => validatedSession,
      getHistoryForSymbol: () => [{
        date: validatedSession, symbol: 'AAA', series: 'EQ', open: 10, high: 11, low: 9,
        close: 10, volume: 100, prevClose: 9, avgPrice: 10, turnoverLacs: 1,
        trades: 10, delivQty: null, delivPer: null,
      }],
    },
    now: () => new Date('2026-12-29T02:00:00.000Z'),
  });
  const result = await worker.runCycle();
  assert.equal(result.asOfSessionDate, validatedSession);
  assert.equal(receivedAsOf, validatedSession);
});

test('lifecycle worker resolves pending forecasts, leaves immature forecasts pending, and skips terminal rows', async () => {
  const calls: string[] = [];
  const results: Record<string, AgentForecastResolveResult> = {
    ['a'.repeat(64)]: { status: 'RESOLVED', event: {} as never },
    ['b'.repeat(64)]: { status: 'WAITING_FOR_MATURITY', requiredSessions: 5, availableSessions: 2 },
  };
  const worker = createAgentForecastLifecycleWorker({
    ledger: {
      read: makeDoc,
      async resolveFromBars(id) {
        calls.push(id);
        return results[id]!;
      },
    },
    priceSource: {
      getLatestValidatedSessionDate: () => '2026-12-28',
      getHistoryForSymbol: (symbol) => [{
        date: '2026-12-28', symbol, series: 'EQ', open: 10, high: 11, low: 9,
        close: 10, volume: 100, prevClose: 9, avgPrice: 10, turnoverLacs: 1,
        trades: 10, delivQty: null, delivPer: null,
      }],
    },
    now: () => new Date('2026-12-29T02:00:00.000Z'),
  });
  const result = await worker.runCycle();
  assert.equal(result.scanned, 2);
  assert.equal(result.resolved, 1);
  assert.equal(result.waitingForMaturity, 1);
  assert.deepEqual(calls, ['a'.repeat(64), 'b'.repeat(64)]);
  assert.equal(worker.getStatus().totalResolved, 1);
});

test('lifecycle worker bounds work per cycle and serializes overlapping calls', async () => {
  let calls = 0;
  let release: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const doc = makeDoc();
  const worker = createAgentForecastLifecycleWorker({
    ledger: {
      read: () => ({ ...doc, events: doc.events.slice(0, 3) }),
      async resolveFromBars() { calls += 1; await gate; return { status: 'WAITING_FOR_MATURITY', requiredSessions: 5, availableSessions: 0 }; },
    },
    priceSource: {
      getLatestValidatedSessionDate: () => '2026-12-28',
      getHistoryForSymbol: () => [],
    },
    maxPerCycle: 1,
  });
  const first = worker.runCycle();
  const second = worker.runCycle();
  await Promise.resolve();
  assert.equal(calls, 1);
  release?.();
  await Promise.all([first, second]);
});


test('default lifecycle status does not claim the scheduler is enabled before startup', () => {
  const status = getDefaultAgentForecastLifecycleStatus();
  assert.deepEqual(status.scheduler, { enabled: false, running: false, intervalMs: null });
});

test('lifecycle scheduler rejects intervals outside its supported bounds', () => {
  const worker = createAgentForecastLifecycleWorker({
    ledger: { read: makeDoc, async resolveFromBars() { return { status: 'WAITING_FOR_MATURITY', requiredSessions: 5, availableSessions: 0 }; } },
    priceSource: { getLatestValidatedSessionDate: () => '2026-12-28', getHistoryForSymbol: () => [] },
  });
  assert.throws(() => startAgentForecastLifecycleScheduler({ worker, intervalMs: 9_999 }), /between 10 seconds and 1 hour/);
  assert.throws(() => startAgentForecastLifecycleScheduler({ worker, intervalMs: 3_600_001 }), /between 10 seconds and 1 hour/);
});


test('forecast lifecycle cursor resumes after process restart without rescanning the first pending batch', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-forecast-lifecycle-cursor-'));
  const cursorPath = path.join(dir, 'cursor.json');
  const doc = {
    schemaVersion: 1,
    revision: 3,
    updatedAtUtc: '2026-12-29T01:00:00.000Z',
    events: ['a', 'b', 'c'].map((id) => ({
      schemaVersion: 1,
      recordId: 'record-' + id,
      forecastId: id.repeat(64),
      eventType: 'ISSUED',
      recordedAtUtc: '2026-12-29T01:00:00.000Z',
      issue: { symbol: id.toUpperCase() + 'AA' },
    })),
  } as unknown as AgentForecastLedgerDocument;
  const calls: string[] = [];
  const makeWorker = () => createAgentForecastLifecycleWorker({
    cursorPath,
    maxPerCycle: 1,
    ledger: {
      read: () => doc,
      async resolveFromBars(id): Promise<AgentForecastResolveResult> {
        calls.push(id);
        return { status: 'WAITING_FOR_MATURITY', requiredSessions: 5, availableSessions: 1 };
      },
    },
    priceSource: {
      getLatestValidatedSessionDate: () => '2026-12-28',
      getHistoryForSymbol: () => [],
    },
    now: () => new Date('2026-12-29T02:00:00.000Z'),
  });

  try {
    assert.equal((await makeWorker().runCycle()).scanned, 1);
    assert.equal(calls[0], 'a'.repeat(64));
    assert.equal((await makeWorker().runCycle()).scanned, 1);
    assert.equal(calls[1], 'b'.repeat(64));
    assert.equal((await makeWorker().runCycle()).scanned, 1);
    assert.equal(calls[2], 'c'.repeat(64));
    const persisted = JSON.parse(fs.readFileSync(cursorPath, 'utf8')) as { lastProcessedForecastId: string };
    assert.equal(persisted.lastProcessedForecastId, 'c'.repeat(64));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test('lifecycle cursor advances past a forecast that becomes terminal without starving later pending forecasts', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-forecast-lifecycle-fair-cursor-'));
  const cursorPath = path.join(dir, 'cursor.json');
  const ids = ['a', 'b', 'c'].map((id) => id.repeat(64));
  const doc = {
    schemaVersion: 1,
    revision: 3,
    updatedAtUtc: '2026-12-29T01:00:00.000Z',
    events: ids.map((forecastId, index) => ({
      schemaVersion: 1,
      recordId: 'record-' + index,
      forecastId,
      eventType: 'ISSUED',
      recordedAtUtc: '2026-12-29T01:00:00.000Z',
      issue: { symbol: ['AAA', 'BBB', 'CCC'][index] },
    })),
  } as unknown as AgentForecastLedgerDocument;
  const calls: string[] = [];
  const worker = createAgentForecastLifecycleWorker({
    cursorPath,
    maxPerCycle: 1,
    ledger: {
      read: () => doc,
      async resolveFromBars(id): Promise<AgentForecastResolveResult> {
        calls.push(id);
        return id === ids[0]
          ? { status: 'RESOLVED', event: {} as never }
          : { status: 'WAITING_FOR_MATURITY', requiredSessions: 5, availableSessions: 1 };
      },
    },
    priceSource: {
      getLatestValidatedSessionDate: () => '2026-12-28',
      getHistoryForSymbol: () => [],
    },
  });

  try {
    assert.equal((await worker.runCycle()).resolved, 1);
    assert.equal((await worker.runCycle()).waitingForMaturity, 1);
    assert.equal((await worker.runCycle()).waitingForMaturity, 1);
    assert.deepEqual(calls, ids);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test('separate lifecycle workers sharing a cursor serialize concurrent cycles', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-lifecycle-concurrent-'));
  const cursorPath = path.join(dir, 'cursor.json');
  const ids = ['a', 'b'].map(id => id.repeat(64));
  const doc = {
    schemaVersion: 1, revision: 2, updatedAtUtc: '2026-12-29T01:00:00.000Z',
    events: ids.map((forecastId, index) => ({
      schemaVersion: 1, recordId: 'record-' + index, forecastId,
      eventType: 'ISSUED', recordedAtUtc: '2026-12-29T01:00:00.000Z',
      issue: { symbol: index === 0 ? 'AAA' : 'BBB' },
    })),
  } as unknown as AgentForecastLedgerDocument;
  const calls: string[] = [];
  const makeWorker = () => createAgentForecastLifecycleWorker({
    cursorPath, maxPerCycle: 1,
    ledger: {
      read: () => doc,
      async resolveFromBars(id): Promise<AgentForecastResolveResult> {
        calls.push(id);
        await new Promise(resolve => setTimeout(resolve, 5));
        return { status: 'WAITING_FOR_MATURITY', requiredSessions: 5, availableSessions: 1 };
      },
    },
    priceSource: { getLatestValidatedSessionDate: () => '2026-12-28', getHistoryForSymbol: () => [] },
  });
  try {
    const results = await Promise.all([makeWorker().runCycle(), makeWorker().runCycle()]);
    assert.deepEqual(calls, ids);
    assert.deepEqual(results.map(result => result.scanned), [1, 1]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('scheduler stop drains its active cycle', async () => {
  let release: (() => void) | undefined;
  let started: (() => void) | undefined;
  const startedPromise = new Promise<void>((resolve) => { started = resolve; });
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const worker = {
    async runCycle() { started?.(); await gate; return { status: 'SUCCESS' as const, scanned: 0, resolved: 0, waitingForMaturity: 0, dataQualityBlocked: 0, alreadyTerminal: 0, errors: [], asOfSessionDate: '2026-12-28', completedAtUtc: '2026-12-28T10:05:00.000Z' }; },
    getStatus() { return {}; },
  };
  const { startAgentForecastLifecycleScheduler } = await import('./agentForecastLifecycleWorker.ts');
  const scheduler = startAgentForecastLifecycleScheduler({
    worker: worker as unknown as ReturnType<typeof import('./agentForecastLifecycleWorker.ts').createAgentForecastLifecycleWorker>,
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

test('lifecycle worker defers without reading ledger until NSE history is loaded', async () => {
  let ledgerRead = false;
  const worker = createAgentForecastLifecycleWorker({
    ledger: {
      read() { ledgerRead = true; throw new Error('ledger must not be read before EOD readiness'); },
      async resolveFromBars() { throw new Error('must not resolve before EOD readiness'); },
    },
    priceSource: {
      isLoaded: () => false,
      getLatestValidatedSessionDate: () => '',
      getHistoryForSymbol: () => [],
    },
  });
  const result = await worker.runCycle();
  assert.equal(result.status, 'PARTIAL');
  assert.equal(result.scanned, 0);
  assert.equal(ledgerRead, false);
  assert.ok(result.errors.some((error) => error.includes('deferred')));
});
