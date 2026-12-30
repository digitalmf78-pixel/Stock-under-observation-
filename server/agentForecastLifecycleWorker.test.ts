import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  createAgentForecastLifecycleWorker,
  getDefaultAgentForecastLifecycleStatus,
  startAgentForecastLifecycleScheduler,
  type AgentForecastLifecycleState,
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

function makeManyPendingDoc(count: number): AgentForecastLedgerDocument {
  const events = Array.from({ length: count }, (_unused, idx) => {
    const forecastId = idx.toString(16).padStart(64, '0');
    return {
      schemaVersion: 1 as const,
      recordId: 'r-' + forecastId,
      forecastId,
      eventType: 'ISSUED' as const,
      recordedAtUtc: '2026-12-29T01:00:00.000Z',
      issue: { symbol: `SYM${idx}` },
    };
  });
  return {
    schemaVersion: 1,
    revision: count,
    updatedAtUtc: '2026-12-29T01:00:00.000Z',
    events,
  } as unknown as AgentForecastLedgerDocument;
}

test('lifecycle worker resolves pending forecasts, leaves immature forecasts pending, and skips terminal rows', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-lifecycle-basic-'));
  const statePath = path.join(dir, 'state.json');
  const calls: string[] = [];
  const results: Record<string, AgentForecastResolveResult> = {
    ['a'.repeat(64)]: { status: 'RESOLVED', event: {} as never },
    ['b'.repeat(64)]: { status: 'WAITING_FOR_MATURITY', requiredSessions: 5, availableSessions: 2 },
  };
  try {
    const worker = createAgentForecastLifecycleWorker({
      statePath,
      ledger: {
        read: makeDoc,
        async resolveFromBars(id) {
          calls.push(id);
          return results[id]!;
        },
      },
      priceSource: {
        getLatestSessionRefIso: () => '2026-12-28',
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
    const status = worker.getStatus();
    assert.equal(status.totalResolved, 1);
    assert.equal(status.totalCycles, 1);
    assert.equal(status.lastCycleAt, '2026-12-29T02:00:00.000Z');
    assert.equal(status.lastProcessedForecastId, 'b'.repeat(64));
    assert.equal(status.lastError, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('lifecycle worker bounds work per cycle and serializes overlapping calls', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-lifecycle-serialize-'));
  const statePath = path.join(dir, 'state.json');
  let calls = 0;
  let release: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const doc = makeDoc();
  try {
    const worker = createAgentForecastLifecycleWorker({
      statePath,
      ledger: {
        read: () => ({ ...doc, events: doc.events.slice(0, 3) }),
        async resolveFromBars() { calls += 1; await gate; return { status: 'WAITING_FOR_MATURITY', requiredSessions: 5, availableSessions: 0 }; },
      },
      priceSource: {
        getLatestSessionRefIso: () => '2026-12-28',
        getHistoryForSymbol: () => [],
      },
      maxPerCycle: 1,
    });
    const first = worker.runCycle();
    const second = worker.runCycle();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(calls, 1);
    release?.();
    await Promise.all([first, second]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('lifecycle worker persists round-robin cursor across restarts and prevents starvation past index 100', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-lifecycle-restart-'));
  const statePath = path.join(dir, 'agent_forecast_lifecycle_state.json');
  const doc = makeManyPendingDoc(125);
  const priceSource = {
    getLatestSessionRefIso: () => '2026-12-28',
    getHistoryForSymbol: () => [],
  };
  try {
    const cycle1Scanned: string[] = [];
    const worker1 = createAgentForecastLifecycleWorker({
      statePath,
      maxPerCycle: 100,
      ledger: {
        read: () => doc,
        async resolveFromBars(id) {
          cycle1Scanned.push(id);
          return { status: 'WAITING_FOR_MATURITY', requiredSessions: 5, availableSessions: 1 };
        },
      },
      priceSource,
      now: () => new Date('2026-12-29T03:00:00.000Z'),
    });
    const r1 = await worker1.runCycle();
    assert.equal(r1.scanned, 100);
    assert.equal(cycle1Scanned[0], (0).toString(16).padStart(64, '0'));
    assert.equal(cycle1Scanned[99], (99).toString(16).padStart(64, '0'));
    assert.equal(fs.existsSync(statePath), true);
    assert.equal(fs.existsSync(`${statePath}.bak`), true);

    // Simulate process restart with a brand new worker instance reading persisted statePath
    const cycle2Scanned: string[] = [];
    const worker2 = createAgentForecastLifecycleWorker({
      statePath,
      maxPerCycle: 100,
      ledger: {
        read: () => doc,
        async resolveFromBars(id) {
          cycle2Scanned.push(id);
          return { status: 'WAITING_FOR_MATURITY', requiredSessions: 5, availableSessions: 1 };
        },
      },
      priceSource,
      now: () => new Date('2026-12-29T03:05:00.000Z'),
    });

    const preCycleStatus = worker2.getStatus();
    assert.equal(preCycleStatus.totalCycles, 1);
    assert.equal(preCycleStatus.lastProcessedForecastId, (99).toString(16).padStart(64, '0'));
    assert.equal(preCycleStatus.lastCycleAt, '2026-12-29T03:00:00.000Z');

    const r2 = await worker2.runCycle();
    assert.equal(r2.scanned, 100);
    // Must resume at index 100 and cover indices 100..124 before wrapping to 0..74
    assert.equal(cycle2Scanned[0], (100).toString(16).padStart(64, '0'));
    assert.equal(cycle2Scanned[24], (124).toString(16).padStart(64, '0'));
    assert.equal(cycle2Scanned[25], (0).toString(16).padStart(64, '0'));
    const allCovered = new Set([...cycle1Scanned, ...cycle2Scanned]);
    assert.equal(allCovered.size, 125);

    const persisted = JSON.parse(fs.readFileSync(statePath, 'utf8')) as AgentForecastLifecycleState;
    assert.equal(persisted.totalCycles, 2);
    assert.equal(persisted.lastCycleAt, '2026-12-29T03:05:00.000Z');
    assert.equal(persisted.lastProcessedForecastId, (74).toString(16).padStart(64, '0'));
    assert.equal(persisted.lastError, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('lifecycle worker recovers persisted cursor from .bak backup when primary state JSON is corrupt and records lastError', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-lifecycle-backup-'));
  const statePath = path.join(dir, 'agent_forecast_lifecycle_state.json');
  const doc = makeDoc();
  try {
    const worker1 = createAgentForecastLifecycleWorker({
      statePath,
      maxPerCycle: 1,
      ledger: {
        read: () => doc,
        async resolveFromBars() {
          throw new Error('simulated transient bar error');
        },
      },
      priceSource: { getLatestSessionRefIso: () => '2026-12-28', getHistoryForSymbol: () => [] },
      now: () => new Date('2026-12-29T04:00:00.000Z'),
    });
    const res1 = await worker1.runCycle();
    assert.equal(res1.status, 'PARTIAL');
    assert.match(worker1.getStatus().lastError ?? '', /simulated transient bar error/);

    // Run a second cycle so .bak also captures valid state
    const worker2 = createAgentForecastLifecycleWorker({
      statePath,
      maxPerCycle: 1,
      ledger: {
        read: () => doc,
        async resolveFromBars() {
          return { status: 'WAITING_FOR_MATURITY', requiredSessions: 5, availableSessions: 1 };
        },
      },
      priceSource: { getLatestSessionRefIso: () => '2026-12-28', getHistoryForSymbol: () => [] },
      now: () => new Date('2026-12-29T04:05:00.000Z'),
    });
    await worker2.runCycle();

    // Corrupt primary JSON
    fs.writeFileSync(statePath, '{CORRUPT_JSON', 'utf8');
    const recoveredStatus = worker2.getStatus();
    assert.ok(recoveredStatus.totalCycles >= 1);
    assert.ok(recoveredStatus.lastProcessedForecastId !== null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('default lifecycle status does not claim the scheduler is enabled before startup', () => {
  const status = getDefaultAgentForecastLifecycleStatus();
  assert.deepEqual(status.scheduler, { enabled: false, running: false, intervalMs: null });
});

test('lifecycle scheduler rejects intervals outside its supported bounds', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-lifecycle-bounds-'));
  const statePath = path.join(dir, 'state.json');
  try {
    const worker = createAgentForecastLifecycleWorker({
      statePath,
      ledger: { read: makeDoc, async resolveFromBars() { return { status: 'WAITING_FOR_MATURITY', requiredSessions: 5, availableSessions: 0 }; } },
      priceSource: { getLatestSessionRefIso: () => '2026-12-28', getHistoryForSymbol: () => [] },
    });
    assert.throws(() => startAgentForecastLifecycleScheduler({ worker, intervalMs: 9_999 }), /between 10 seconds and 1 hour/);
    assert.throws(() => startAgentForecastLifecycleScheduler({ worker, intervalMs: 3_600_001 }), /between 10 seconds and 1 hour/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('lifecycle worker does not reset cursor or starve index >= 100 when lastProcessedForecastId resolves in previous cycle', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-lifecycle-terminal-boundary-'));
  const statePath = path.join(dir, 'agent_forecast_lifecycle_state.json');
  const baseDoc = makeManyPendingDoc(125);
  const terminalIds = new Set<string>();
  const docWithTerminals = (): AgentForecastLedgerDocument => ({
    ...baseDoc,
    events: [
      ...baseDoc.events,
      ...Array.from(terminalIds).map((forecastId) => ({
        schemaVersion: 1 as const,
        recordId: 'res-' + forecastId,
        forecastId,
        eventType: 'RESOLVED' as const,
        recordedAtUtc: '2026-12-29T03:00:00.000Z',
      })),
    ],
  } as unknown as AgentForecastLedgerDocument);
  const priceSource = {
    getLatestSessionRefIso: () => '2026-12-28',
    getHistoryForSymbol: () => [],
  };

  try {
    const boundaryId = (99).toString(16).padStart(64, '0');
    const cycle1Scanned: string[] = [];
    const worker1 = createAgentForecastLifecycleWorker({
      statePath,
      maxPerCycle: 100,
      ledger: {
        read: docWithTerminals,
        async resolveFromBars(id) {
          cycle1Scanned.push(id);
          if (id === boundaryId) {
            terminalIds.add(id);
            return { status: 'RESOLVED', event: {} as never };
          }
          return { status: 'WAITING_FOR_MATURITY', requiredSessions: 5, availableSessions: 1 };
        },
      },
      priceSource,
      now: () => new Date('2026-12-29T03:00:00.000Z'),
    });
    const r1 = await worker1.runCycle();
    assert.equal(r1.scanned, 100);
    assert.equal(r1.resolved, 1);
    assert.equal(worker1.getStatus().lastProcessedForecastId, boundaryId);

    // After restart, boundaryId is now terminal and excluded from pending list; Cycle 2 MUST still start at index 100.
    const cycle2Scanned: string[] = [];
    const worker2 = createAgentForecastLifecycleWorker({
      statePath,
      maxPerCycle: 100,
      ledger: {
        read: docWithTerminals,
        async resolveFromBars(id) {
          cycle2Scanned.push(id);
          return { status: 'WAITING_FOR_MATURITY', requiredSessions: 5, availableSessions: 1 };
        },
      },
      priceSource,
      now: () => new Date('2026-12-29T03:05:00.000Z'),
    });
    const r2 = await worker2.runCycle();
    assert.equal(r2.scanned, 100);
    assert.equal(cycle2Scanned[0], (100).toString(16).padStart(64, '0'));
    assert.equal(cycle2Scanned[24], (124).toString(16).padStart(64, '0'));
    assert.equal(cycle2Scanned.includes(boundaryId), false);
    assert.equal(new Set([...cycle1Scanned, ...cycle2Scanned]).size, 125);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('lifecycle worker refuses silent empty replacement when primary state JSON is corrupt without valid .bak', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-lifecycle-corrupt-nobak-'));
  const statePath = path.join(dir, 'agent_forecast_lifecycle_state.json');
  try {
    fs.writeFileSync(statePath, '{CORRUPT_PRIMARY', 'utf8');
    const worker = createAgentForecastLifecycleWorker({
      statePath,
      ledger: { read: makeDoc, async resolveFromBars() { return { status: 'WAITING_FOR_MATURITY', requiredSessions: 5, availableSessions: 0 }; } },
      priceSource: { getLatestSessionRefIso: () => '2026-12-28', getHistoryForSymbol: () => [] },
    });

    assert.throws(() => worker.getStatus());
    await assert.rejects(() => worker.runCycle());
    // Corrupt file must remain untouched rather than being silently overwritten with empty default
    assert.equal(fs.readFileSync(statePath, 'utf8'), '{CORRUPT_PRIMARY');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

