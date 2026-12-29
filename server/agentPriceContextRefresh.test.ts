import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildAgentEventPriceContext } from './agentPriceContext.ts';
import { createAgentPriceContextRefresher } from './agentPriceContextRefresh.ts';
import type { AgentEventCaseRecord } from './agentEventCasebook.ts';

function makeContext(eventId: string, eventTimeUtc: string) {
  return buildAgentEventPriceContext(
    { eventId, eventTimeUtc },
    'ABC',
    [
      { date: '2026-12-24', symbol: 'ABC', series: 'EQ', prevClose: 99, open: 99, high: 101, low: 98, close: 100, avgPrice: 100, volume: 1000, turnoverLacs: 1, trades: 10, delivQty: null, delivPer: null },
      { date: '2026-12-25', symbol: 'ABC', series: 'EQ', prevClose: 100, open: 100, high: 102, low: 99, close: 101, avgPrice: 101, volume: 1000, turnoverLacs: 1, trades: 10, delivQty: null, delivPer: null },
      { date: '2026-12-28', symbol: 'ABC', series: 'EQ', prevClose: 101, open: 101, high: 103, low: 100, close: 102, avgPrice: 102, volume: 1000, turnoverLacs: 1, trades: 10, delivQty: null, delivPer: null },
      { date: '2026-12-29', symbol: 'ABC', series: 'EQ', prevClose: 102, open: 102, high: 104, low: 101, close: 103, avgPrice: 103, volume: 1000, turnoverLacs: 1, trades: 10, delivQty: null, delivPer: null },
      { date: '2026-12-30', symbol: 'ABC', series: 'EQ', prevClose: 103, open: 103, high: 105, low: 102, close: 104, avgPrice: 104, volume: 1000, turnoverLacs: 1, trades: 10, delivQty: null, delivPer: null },
      { date: '2026-12-31', symbol: 'ABC', series: 'EQ', prevClose: 104, open: 104, high: 106, low: 103, close: 105, avgPrice: 105, volume: 1000, turnoverLacs: 1, trades: 10, delivQty: null, delivPer: null },
    ],
    '2026-12-31'
  );
}

test('refreshes symbol evidence in bounded batches and resumes its cursor after restart', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-price-refresh-'));
  const statePath = path.join(dir, 'state.json');
  const eventIds = ['a', 'b', 'c'].map((letter) => letter.repeat(64));
  const evidence = eventIds.map((eventId) => ({
    eventId,
    eventType: 'NEWS_ITEM',
    source: 'GNEWS',
    eventTimeUtc: '2026-12-25T03:00:00.000Z',
    observedAtUtc: '2026-12-25T03:01:00.000Z',
    sourceUrl: null,
    headline: 'Test event',
  }));
  const record = {
    schemaVersion: 1,
    caseId: 'f'.repeat(64),
    scopeType: 'SYMBOL',
    scopeKey: 'ABC',
    symbols: ['ABC'],
    sectors: [],
    anchorEventId: eventIds[0],
    evidence,
    firstEventTimeUtc: '2026-12-25T03:00:00.000Z',
    lastEventTimeUtc: '2026-12-25T03:00:00.000Z',
    lastObservedAtUtc: '2026-12-25T03:01:00.000Z',
    updatedAtUtc: '2026-12-25T03:02:00.000Z',
    assessmentStatus: 'EVIDENCE_LINKED',
    causalStatus: 'NOT_ESTABLISHED',
  } as unknown as AgentEventCaseRecord;
  const attached: string[] = [];
  const casebook = {
    async listCases() { return [record]; },
    async attachPriceContext(_caseId: string, eventId: string) { attached.push(eventId); return true; },
    async getStats() { return { revision: 0, totalCases: 1, evidenceLinks: 3, scopes: 1 }; },
  };
  const provider = {
    evaluateEventSymbol(input: { eventId: string; eventTimeUtc: string }) {
      return makeContext(input.eventId, input.eventTimeUtc);
    },
  };
  const deps = {
    casebook,
    provider,
    statePath,
    pageSize: 10,
    maxEvaluations: 1,
    now: () => new Date('2026-12-31T12:00:00.000Z'),
  };
  try {
    const first = createAgentPriceContextRefresher(deps);
    assert.equal((await first.runCycle()).evaluated, 1);
    const resumed = createAgentPriceContextRefresher(deps);
    assert.equal((await resumed.runCycle()).evaluated, 1);
    assert.equal((await resumed.runCycle()).evaluated, 1);
    assert.deepEqual(attached, eventIds);
    const status = await resumed.getStatus();
    assert.equal(status.totalEvaluated, 3);
    assert.equal(status.nextCaseOffset, 0);
    assert.equal(status.nextEvidenceIndex, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});



test('stable evidence cursor does not skip records when older evidence is inserted before the cursor', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-price-refresh-insert-'));
  const statePath = path.join(dir, 'state.json');
  const ids = ['a', 'b', 'c', 'd'].map(letter => letter.repeat(64));
  const evidence = [
    { eventId: ids[0], eventType: 'NEWS_ITEM', source: 'GNEWS', eventTimeUtc: '2026-12-25T10:00:00.000Z', observedAtUtc: '2026-12-25T10:01:00.000Z', sourceUrl: null, headline: 'A' },
    { eventId: ids[1], eventType: 'NEWS_ITEM', source: 'GNEWS', eventTimeUtc: '2026-12-25T11:00:00.000Z', observedAtUtc: '2026-12-25T11:01:00.000Z', sourceUrl: null, headline: 'B' },
    { eventId: ids[2], eventType: 'NEWS_ITEM', source: 'GNEWS', eventTimeUtc: '2026-12-25T12:00:00.000Z', observedAtUtc: '2026-12-25T12:01:00.000Z', sourceUrl: null, headline: 'C' },
  ];
  const record = {
    schemaVersion: 1, caseId: 'f'.repeat(64), scopeType: 'SYMBOL', scopeKey: 'ABC',
    symbols: ['ABC'], sectors: [], anchorEventId: ids[0], evidence,
    firstEventTimeUtc: evidence[0]!.eventTimeUtc, lastEventTimeUtc: evidence[2]!.eventTimeUtc,
    lastObservedAtUtc: evidence[2]!.observedAtUtc, updatedAtUtc: '2026-12-25T12:02:00.000Z',
    assessmentStatus: 'EVIDENCE_LINKED', causalStatus: 'NOT_ESTABLISHED',
  } as unknown as AgentEventCaseRecord;
  const evaluated: string[] = [];
  const casebook = {
    async listCases() { return [record]; },
    async attachPriceContext(_caseId: string, eventId: string) { return true; },
    async getStats() { return { revision: 0, totalCases: 1, evidenceLinks: evidence.length, scopes: 1 }; },
  };
  const refresher = createAgentPriceContextRefresher({
    casebook, statePath, pageSize: 10, maxEvaluations: 1,
    provider: {
      evaluateEventSymbol(input) { evaluated.push(input.eventId); return makeContext(input.eventId, input.eventTimeUtc); },
    },
    now: () => new Date('2026-12-31T12:00:00.000Z'),
  });
  try {
    await refresher.runCycle();
    evidence.unshift({
      eventId: ids[3], eventType: 'NEWS_ITEM', source: 'GNEWS',
      eventTimeUtc: '2026-12-25T09:00:00.000Z', observedAtUtc: '2026-12-25T09:01:00.000Z',
      sourceUrl: null, headline: 'Inserted older evidence',
    });
    await refresher.runCycle();
    await refresher.runCycle();
    await refresher.runCycle();
    assert.deepEqual(evaluated, [ids[0], ids[1], ids[2], ids[3]]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('separate refresher instances serialize cursor reads and avoid duplicate evidence evaluation', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-price-refresh-concurrent-'));
  const statePath = path.join(dir, 'state.json');
  const ids = ['a'.repeat(64), 'b'.repeat(64)];
  const evidence = ids.map((eventId) => ({
    eventId, eventType: 'NEWS_ITEM', source: 'GNEWS',
    eventTimeUtc: '2026-12-25T03:00:00.000Z',
    observedAtUtc: '2026-12-25T03:01:00.000Z',
    sourceUrl: null, headline: 'Concurrent test event',
  }));
  const record = {
    schemaVersion: 1, caseId: 'e'.repeat(64), scopeType: 'SYMBOL', scopeKey: 'ABC',
    symbols: ['ABC'], sectors: [], anchorEventId: ids[0], evidence,
    firstEventTimeUtc: '2026-12-25T03:00:00.000Z',
    lastEventTimeUtc: '2026-12-25T03:00:00.000Z',
    lastObservedAtUtc: '2026-12-25T03:01:00.000Z',
    updatedAtUtc: '2026-12-25T03:02:00.000Z',
    assessmentStatus: 'EVIDENCE_LINKED', causalStatus: 'NOT_ESTABLISHED',
  } as unknown as AgentEventCaseRecord;
  const evaluated: string[] = [];
  const attached: string[] = [];
  const casebook = {
    async listCases() { return [record]; },
    async attachPriceContext(_caseId: string, eventId: string) { attached.push(eventId); return true; },
    async getStats() { return { revision: 0, totalCases: 1, evidenceLinks: 2, scopes: 1 }; },
  };
  const provider = {
    evaluateEventSymbol(input: { eventId: string; eventTimeUtc: string }) {
      evaluated.push(input.eventId);
      return makeContext(input.eventId, input.eventTimeUtc);
    },
  };
  const deps = {
    casebook, provider, statePath, pageSize: 10, maxEvaluations: 1,
    now: () => new Date('2026-12-31T12:00:00.000Z'),
  };
  try {
    const first = createAgentPriceContextRefresher(deps);
    const second = createAgentPriceContextRefresher(deps);
    const results = await Promise.all([first.runCycle(), second.runCycle()]);
    assert.deepEqual(evaluated, ids);
    assert.deepEqual(attached, ids);
    assert.deepEqual(results.map((result) => result.evaluated), [1, 1]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('scheduler stop drains its active cycle', async () => {
  let release: (() => void) | undefined;
  let started: (() => void) | undefined;
  const startedPromise = new Promise<void>((resolve) => { started = resolve; });
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const refresher = {
    async runCycle() { started?.(); await gate; return { status: 'SUCCESS' as const, casesScanned: 0, evaluated: 0, attached: 0, skippedNonSymbolCases: 0, errors: [], completedAtUtc: '2026-12-28T10:05:00.000Z' }; },
    getStatus() { return {}; },
  };
  const { startAgentPriceContextRefreshScheduler } = await import('./agentPriceContextRefresh.ts');
  const scheduler = startAgentPriceContextRefreshScheduler({
    refresher: refresher as unknown as ReturnType<typeof import('./agentPriceContextRefresh.ts').createAgentPriceContextRefresher>,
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


test('scheduler records a non-blocking price-context checkpoint projection', async () => {
  const recorded: { current: Record<string, unknown> | null } = { current: null };
  let resolveRecorded: (() => void) | undefined;
  const recordedPromise = new Promise<void>((resolve) => { resolveRecorded = resolve; });
  const refresher = {
    async runCycle() {
      return {
        status: 'PARTIAL' as const, casesScanned: 8, evaluated: 3, attached: 2,
        skippedNonSymbolCases: 1, errors: ['one evidence item unavailable'],
        completedAtUtc: '2026-12-29T10:05:00.000Z',
      };
    },
    getStatus() { return {}; },
  };
  const { startAgentPriceContextRefreshScheduler } = await import('./agentPriceContextRefresh.ts');
  const scheduler = startAgentPriceContextRefreshScheduler({
    refresher: refresher as unknown as ReturnType<typeof import('./agentPriceContextRefresh.ts').createAgentPriceContextRefresher>,
    intervalMs: 60_000,
    checkpointMirror: {
      async record(input) {
        recorded.current = input as unknown as Record<string, unknown>;
        resolveRecorded?.();
        return true;
      },
    },
  });
  try {
    await recordedPromise;
    assert.equal(recorded.current?.workerName, 'aimi-price-context-refresh');
    assert.equal(recorded.current?.resultStatus, 'PARTIAL');
    assert.deepEqual(recorded.current?.metadata, {
      casesScanned: 8, evaluated: 3, attached: 2,
      skippedNonSymbolCases: 1, errors: ['one evidence item unavailable'],
    });
  } finally {
    await scheduler.stop();
  }
});

test('price context refresher defers without scanning cases until EOD history is ready', async () => {
  let casesRead = false;
  const refresher = createAgentPriceContextRefresher({
    casebook: {
      async listCases() { casesRead = true; throw new Error('cases must not be read before readiness'); },
      async attachPriceContext() { throw new Error('must not attach before readiness'); },
      async getStats() { return { revision: 0, totalCases: 0, evidenceLinks: 0, scopes: 0 }; },
    },
    provider: {
      isReady: () => false,
      evaluateEventSymbol() { throw new Error('must not evaluate before readiness'); },
    },
  });
  const result = await refresher.runCycle();
  assert.equal(result.status, 'PARTIAL');
  assert.equal(result.evaluated, 0);
  assert.equal(casesRead, false);
  assert.ok(result.errors.some((error) => error.includes('deferred')));
});
