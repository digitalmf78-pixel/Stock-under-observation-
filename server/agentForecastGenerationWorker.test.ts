import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createAgentForecastGenerationWorker,
  type AgentForecastGenerationState,
} from './agentForecastGenerationWorker.ts';
import type { AgentScannerSnapshot } from './agentScannerAdapter.ts';
import type { AgentForecastLedgerDocument, AgentForecastHorizon } from './agentForecastLedger.ts';
import type { AgentHistoricalAnalogueGenerationResult } from './agentHistoricalAnalogueService.ts';

function snapshot(sessionDate: string, symbols: string[]): AgentScannerSnapshot {
  return {
    schemaVersion: 1, status: 'READY', source: 'EXISTING_NSE_SCANNER',
    readOnly: true, latestSessionDate: sessionDate, capturedAtUtc: '2026-12-29T01:00:00.000Z',
    freshnessStatus: 'NOT_EVALUATED', rowCount: symbols.length,
    rows: symbols.map(symbol => ({
      symbol, companyName: symbol, sector: 'UNAVAILABLE', series: 'EQ',
      asOfSessionDate: sessionDate, closePrice: 100, changePct: 0, volume: 1000,
      turnoverCr: 1, avgTurnover20DCr: 1, deliveryPct: null, avgDelivery5D: null,
      rvol: null, ema21: null, ema44: null, rsi14: null, atrPct: null,
      swingTier: 'NONE', deliveryCategory: 'NONE', liquidityPass: false,
      latestSignalSetup: null, latestV8Score: null, sourceUpdatedAtUtc: null,
    })),
  };
}

function emptyLedger(): AgentForecastLedgerDocument {
  return { schemaVersion: 1, revision: 0, updatedAtUtc: '2026-12-29T01:00:00.000Z', events: [] };
}

function recorded(symbol: string, horizon: AgentForecastHorizon): AgentHistoricalAnalogueGenerationResult {
  return {
    status: 'RECORDED',
    forecast: {
      status: 'READY', symbol, horizon, target: 'CLOSE_ABOVE_BASELINE',
      modelId: 'model', modelVersion: '1', asOfSessionDate: '2026-12-29',
      trainingDataCutoffDate: '2026-12-29', trainingDatasetHash: 'a'.repeat(64),
      probabilityAboveBaselinePct: 55, confidenceInterval95Pct: null,
      sampleCount: 30, distinctSymbolCount: 10, effectiveSampleSize: 20,
      sampleQuality: 'LOW_SAMPLE', featureSnapshot: {}, limitations: [],
      counterEvidence: [], invalidationConditions: [],
    },
    ledgerEvent: { forecastId: 'b'.repeat(64), eventType: 'ISSUED' },
    duplicate: false,
  };
}

test('automatic forecast generation processes a bounded Scanner batch and resumes from durable cursor', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-forecast-generation-'));
  const statePath = path.join(dir, 'state.json');
  let current = snapshot('2026-12-29', ['CCC', 'AAA', 'BBB']);
  const generated: Array<{ symbol: string; horizons: AgentForecastHorizon[] }> = [];
  const worker = createAgentForecastGenerationWorker({
    statePath,
    batchSize: 2,
    scanner: { async readSnapshot() { return current; } },
    ledger: { read: emptyLedger },
    generator: {
      async generateForSymbol(symbol, horizons) {
        generated.push({ symbol, horizons: [...horizons] });
        return horizons.map(horizon => recorded(symbol, horizon));
      },
    },
    now: () => new Date('2026-12-29T02:00:00.000Z'),
  });

  try {
    const first = await worker.runCycle();
    assert.equal(first.status, 'SUCCESS');
    assert.equal(first.scannerSymbols, 3);
    assert.equal(first.symbolsAttempted, 2);
    assert.equal(first.forecastsRecorded, 10);
    assert.deepEqual(generated.map(x => x.symbol), ['AAA', 'BBB']);

    const restartedWorker = createAgentForecastGenerationWorker({
      statePath,
      batchSize: 2,
      scanner: { async readSnapshot() { return current; } },
      ledger: { read: emptyLedger },
      generator: {
        async generateForSymbol(symbol, horizons) {
          generated.push({ symbol, horizons: [...horizons] });
          return horizons.map(horizon => recorded(symbol, horizon));
        },
      },
      now: () => new Date('2026-12-29T02:15:00.000Z'),
    });
    const second = await restartedWorker.runCycle();
    assert.equal(second.status, 'SESSION_COMPLETE');
    assert.equal(second.symbolsAttempted, 1);
    assert.equal(second.forecastsRecorded, 5);
    assert.deepEqual(generated.map(x => x.symbol), ['AAA', 'BBB', 'CCC']);

    const third = await restartedWorker.runCycle();
    assert.equal(third.status, 'SESSION_COMPLETE');
    assert.equal(third.symbolsAttempted, 0);
    assert.equal(generated.length, 3);

    const persisted = JSON.parse(fs.readFileSync(statePath, 'utf8')) as AgentForecastGenerationState;
    assert.equal(persisted.completedSessionDate, '2026-12-29');
    assert.equal(persisted.totalForecastsRecorded, 15);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('automatic generation resets the symbol cursor for a new validated session', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-forecast-generation-session-'));
  const statePath = path.join(dir, 'state.json');
  let current = snapshot('2026-12-29', ['AAA', 'BBB']);
  const generated: string[] = [];
  const worker = createAgentForecastGenerationWorker({
    statePath, batchSize: 1,
    scanner: { async readSnapshot() { return current; } },
    ledger: { read: emptyLedger },
    generator: {
      async generateForSymbol(symbol, horizons) {
        generated.push(symbol);
        return horizons.map(horizon => recorded(symbol, horizon));
      },
    },
  });
  try {
    await worker.runCycle();
    current = snapshot('2026-12-30', ['AAA', 'BBB']);
    const next = await worker.runCycle();
    assert.equal(next.sessionDate, '2026-12-30');
    assert.equal(next.symbolsAttempted, 1);
    assert.deepEqual(generated, ['AAA', 'AAA']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('unavailable Scanner snapshot never generates forecasts or advances a session cursor', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-forecast-generation-unavailable-'));
  const statePath = path.join(dir, 'state.json');
  let calls = 0;
  const worker = createAgentForecastGenerationWorker({
    statePath,
    scanner: {
      async readSnapshot() {
        return {
          schemaVersion: 1, status: 'UNAVAILABLE', source: 'EXISTING_NSE_SCANNER',
          readOnly: true, latestSessionDate: null, capturedAtUtc: '2026-12-29T01:00:00.000Z',
          freshnessStatus: 'NOT_EVALUATED', rowCount: 0, rows: [],
          unavailableReason: 'NO_VALIDATED_SESSION',
        };
      },
    },
    ledger: { read: emptyLedger },
    generator: { async generateForSymbol() { calls += 1; return []; } },
  });
  try {
    const result = await worker.runCycle();
    assert.equal(result.status, 'UNAVAILABLE');
    assert.equal(calls, 0);
    assert.equal((await worker.getStatus()).sessionDate, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test('automatic generation skips horizons already issued for the same symbol and session', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-forecast-generation-dedupe-'));
  const statePath = path.join(dir, 'state.json');
  let calls = 0;
  const events = ([1, 3, 5, 10, 20] as const).map((horizon, index) => ({
    schemaVersion: 1 as const, recordId: String(index).padStart(64, '0'),
    forecastId: String(index + 10).padStart(64, '0'), eventType: 'ISSUED' as const,
    recordedAtUtc: '2026-12-29T01:00:00.000Z',
    issue: { symbol: 'AAA', horizon, asOfSessionDate: '2026-12-29' },
  }));
  const worker = createAgentForecastGenerationWorker({
    statePath,
    scanner: { async readSnapshot() { return snapshot('2026-12-29', ['AAA']); } },
    ledger: { read: () => ({ ...emptyLedger(), events } as unknown as AgentForecastLedgerDocument) },
    generator: { async generateForSymbol() { calls += 1; return []; } },
  });
  try {
    const result = await worker.runCycle();
    assert.equal(result.status, 'SESSION_COMPLETE');
    assert.equal(result.alreadyIssued, 5);
    assert.equal(calls, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('generation failure does not advance the durable cursor past the failed symbol', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-forecast-generation-retry-'));
  const statePath = path.join(dir, 'state.json');
  let fail = true;
  const attempts: string[] = [];
  const worker = createAgentForecastGenerationWorker({
    statePath, batchSize: 1,
    scanner: { async readSnapshot() { return snapshot('2026-12-29', ['AAA', 'BBB']); } },
    ledger: { read: emptyLedger },
    generator: {
      async generateForSymbol(symbol, horizons) {
        attempts.push(symbol);
        if (fail) throw new Error('temporary model failure');
        return horizons.map(horizon => recorded(symbol, horizon));
      },
    },
  });
  try {
    const first = await worker.runCycle();
    assert.equal(first.status, 'PARTIAL');
    assert.equal((await worker.getStatus()).lastSymbol, null);
    fail = false;
    const second = await worker.runCycle();
    assert.equal(second.status, 'SUCCESS');
    assert.deepEqual(attempts, ['AAA', 'AAA']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test('automatic generation restarts the cursor when the Scanner universe changes within a session', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-forecast-generation-universe-'));
  const statePath = path.join(dir, 'state.json');
  let current = snapshot('2026-12-29', ['AAA', 'BBB']);
  const generated: string[] = [];
  const worker = createAgentForecastGenerationWorker({
    statePath, batchSize: 1,
    scanner: { async readSnapshot() { return current; } },
    ledger: { read: emptyLedger },
    generator: {
      async generateForSymbol(symbol, horizons) {
        generated.push(symbol);
        return horizons.map(horizon => recorded(symbol, horizon));
      },
    },
  });
  try {
    await worker.runCycle();
    current = snapshot('2026-12-29', ['AAA', 'BBB', 'CCC']);
    const result = await worker.runCycle();
    assert.equal(result.symbolsAttempted, 1);
    assert.deepEqual(generated, ['AAA', 'AAA']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an empty EQ Scanner universe is unavailable and is not marked complete', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-forecast-generation-empty-'));
  const statePath = path.join(dir, 'state.json');
  let calls = 0;
  const empty = snapshot('2026-12-29', []);
  const worker = createAgentForecastGenerationWorker({
    statePath,
    scanner: { async readSnapshot() { return empty; } },
    ledger: { read: emptyLedger },
    generator: { async generateForSymbol() { calls += 1; return []; } },
  });
  try {
    const result = await worker.runCycle();
    assert.equal(result.status, 'UNAVAILABLE');
    assert.equal(calls, 0);
    assert.equal((await worker.getStatus()).completedSessionDate, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test('separate forecast workers sharing a cursor serialize concurrent cycles', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-forecast-generation-concurrent-'));
  const statePath = path.join(dir, 'state.json');
  const generated: string[] = [];
  const makeWorker = () => createAgentForecastGenerationWorker({
    statePath, batchSize: 1,
    scanner: { async readSnapshot() { return snapshot('2026-12-29', ['AAA', 'BBB']); } },
    ledger: { read: emptyLedger },
    generator: {
      async generateForSymbol(symbol, horizons) {
        generated.push(symbol);
        await new Promise(resolve => setTimeout(resolve, 5));
        return horizons.map(horizon => recorded(symbol, horizon));
      },
    },
  });
  try {
    const results = await Promise.all([makeWorker().runCycle(), makeWorker().runCycle()]);
    assert.deepEqual(generated, ['AAA', 'BBB']);
    assert.deepEqual(results.map(result => result.symbolsAttempted), [1, 1]);
    const finalState = await makeWorker().getStatus();
    assert.equal(finalState.lastSymbol, null);
    assert.equal(finalState.completedSessionDate, '2026-12-29');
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
    async runCycle() { started?.(); await gate; return { status: 'SUCCESS' as const, sessionDate: '2026-12-28', scannerSymbols: 0, symbolsAttempted: 0, forecastsRecorded: 0, insufficient: 0, dataQualityBlocked: 0, alreadyIssued: 0, errors: [], completedAtUtc: '2026-12-28T10:05:00.000Z' }; },
    getStatus() { return {}; },
  };
  const { startAgentForecastGenerationScheduler } = await import('./agentForecastGenerationWorker.ts');
  const scheduler = startAgentForecastGenerationScheduler({
    worker: worker as unknown as ReturnType<typeof import('./agentForecastGenerationWorker.ts').createAgentForecastGenerationWorker>,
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


test('forecast generation retries a temporarily blocked symbol after bounded backoff, including after restart', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-forecast-generation-blocked-retry-'));
  const statePath = path.join(dir, 'state.json');
  let now = new Date('2026-12-29T02:00:00.000Z');
  let recovered = false;
  let attempts = 0;
  const makeWorker = () => createAgentForecastGenerationWorker({
    statePath, batchSize: 1,
    scanner: { async readSnapshot() { return snapshot('2026-12-29', ['AAA']); } },
    ledger: { read: emptyLedger },
    generator: {
      async generateForSymbol(symbol, horizons) {
        attempts += 1;
        return horizons.map((horizon) => {
          const base = recorded(symbol, horizon);
          return recovered ? base : {
            ...base,
            status: 'DATA_QUALITY_BLOCKED' as const,
            forecast: { ...base.forecast, status: 'DATA_QUALITY_BLOCKED' as const, probabilityAboveBaselinePct: null },
          };
        });
      },
    },
    now: () => now,
  });
  try {
    const first = await makeWorker().runCycle();
    assert.equal(first.status, 'PARTIAL');
    assert.equal((await makeWorker().getStatus()).retryQueue?.length, 1);
    assert.equal((await makeWorker().getStatus()).completedSessionDate, null);

    const beforeBackoff = await makeWorker().runCycle();
    assert.equal(beforeBackoff.status, 'PARTIAL');
    assert.equal(attempts, 1, 'must not hot-loop before retry time');

    now = new Date('2026-12-29T02:16:00.000Z');
    recovered = true;
    const afterRestart = await makeWorker().runCycle();
    assert.equal(afterRestart.status, 'SESSION_COMPLETE');
    assert.equal(afterRestart.forecastsRecorded, 5);
    assert.equal(attempts, 2);
    const state = await makeWorker().getStatus();
    assert.equal(state.retryQueue?.length, 0);
    assert.equal(state.completedSessionDate, '2026-12-29');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('insufficient-history retries are backoff-bounded and preserve an unavailable reason', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-forecast-generation-insufficient-retry-'));
  const statePath = path.join(dir, 'state.json');
  let now = new Date('2026-12-29T02:00:00.000Z');
  let attempts = 0;
  const worker = createAgentForecastGenerationWorker({
    statePath, batchSize: 1,
    scanner: { async readSnapshot() { return snapshot('2026-12-29', ['AAA']); } },
    ledger: { read: emptyLedger },
    generator: {
      async generateForSymbol(symbol, horizons) {
        attempts += 1;
        return horizons.map((horizon) => {
          const base = recorded(symbol, horizon);
          return {
            ...base,
            status: 'INSUFFICIENT_HISTORY' as const,
            forecast: { ...base.forecast, status: 'INSUFFICIENT_HISTORY' as const, probabilityAboveBaselinePct: null },
          };
        });
      },
    },
    now: () => now,
  });
  try {
    const first = await worker.runCycle();
    assert.equal(first.status, 'PARTIAL');
    assert.equal((await worker.getStatus()).retryQueue?.[0]?.attempts, 1);
    assert.match(String((await worker.getStatus()).lastUnavailableReason), /INSUFFICIENT_HISTORY/);
    const second = await worker.runCycle();
    assert.equal(second.status, 'PARTIAL');
    assert.equal(attempts, 1, 'backoff must prevent repeated immediate attempts');
    now = new Date('2026-12-29T02:16:00.000Z');
    await worker.runCycle();
    assert.equal(attempts, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
