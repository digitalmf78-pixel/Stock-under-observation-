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

test('deduplicates provider evaluations per unique (scopeType, scopeKey, eventId) within a cycle and preserves PRE_ARCHIVE status (CB-DATA-03, CB-DATA-04)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-price-refresh-dedup-'));
  const statePath = path.join(dir, 'state.json');
  const sharedEventId = 'd'.repeat(64);
  const sharedEvidence = {
    eventId: sharedEventId,
    eventType: 'NEWS_ITEM',
    source: 'STOCK_NEWS',
    eventTimeUtc: '2023-07-22T14:28:18.000Z',
    observedAtUtc: '2026-12-30T13:38:00.000Z',
    sourceUrl: 'https://example.com/old',
    headline: 'Pre-archive historical event',
  };
  const case1 = {
    schemaVersion: 1,
    caseId: '1'.repeat(64),
    scopeType: 'SYMBOL',
    scopeKey: 'AJOONI',
    symbols: ['AJOONI'],
    sectors: [],
    anchorEventId: sharedEventId,
    evidence: [sharedEvidence],
    firstEventTimeUtc: sharedEvidence.eventTimeUtc,
    lastEventTimeUtc: sharedEvidence.eventTimeUtc,
    lastObservedAtUtc: sharedEvidence.observedAtUtc,
    updatedAtUtc: sharedEvidence.observedAtUtc,
    assessmentStatus: 'EVIDENCE_LINKED',
    causalStatus: 'NOT_ESTABLISHED',
  } as unknown as AgentEventCaseRecord;
  const case2 = { ...case1, caseId: '2'.repeat(64), anchorEventId: 'e'.repeat(64) };

  let providerCalls = 0;
  const attached: Array<{ caseId: string; status: string; eventSessionDate: string | null }> = [];
  const refresher = createAgentPriceContextRefresher({
    casebook: {
      async listCases() { return [case1, case2]; },
      async attachPriceContext(caseId, _eventId, context) {
        attached.push({ caseId, status: context.status, eventSessionDate: context.eventSessionDate });
        return true;
      },
      async getStats() { return { revision: 0, totalCases: 2, evidenceLinks: 2, scopes: 1 }; },
    },
    provider: {
      evaluateEventSymbol(input, symbol) {
        providerCalls += 1;
        return buildAgentEventPriceContext(
          input,
          symbol,
          [{ date: '2026-10-26', symbol: 'AJOONI', series: 'EQ', prevClose: 10, open: 10, high: 11, low: 9, close: 10.5, avgPrice: 10.5, volume: 1000, turnoverLacs: 1, trades: 10, delivQty: null, delivPer: null }],
          '2026-10-26'
        );
      },
    },
    statePath,
    pageSize: 10,
    maxEvaluations: 10,
    now: () => new Date('2026-12-30T18:00:00.000Z'),
  });
  try {
    const result = await refresher.runCycle();
    assert.equal(result.status, 'SUCCESS');
    assert.equal(providerCalls, 1, 'duplicate symbol-event link should evaluate provider only once per cycle');
    assert.equal(attached.length, 2);
    assert.ok(attached.every((item) => item.status === 'PRE_ARCHIVE' && item.eventSessionDate === null));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
