import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAgentEventCasebook } from './agentEventCasebook.ts';
import type { AgentEventRecord } from './agentEventStore.ts';

function event(id: string, overrides: Partial<AgentEventRecord> = {}): AgentEventRecord {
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
    payload: { headline: 'Company expansion notice' },
    status: 'PROCESSING',
    attemptCount: 1,
    lastError: null,
    processedAtUtc: null,
    leaseOwner: 'test-worker',
    leaseExpiresAtUtc: '2026-12-28T09:02:00.000Z',
    nextAttemptAtUtc: null,
    ...overrides,
  };
}

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-casebook-'));
  const casebookPath = path.join(dir, 'cases.json');
  const casebook = createAgentEventCasebook({
    casebookPath,
    now: () => new Date('2026-12-28T10:00:00.000Z'),
  });
  return { dir, casebook, casebookPath };
}

test('casebook creates symbol and sector evidence cases without asserting causation', async () => {
  const ctx = setup();
  try {
    const result = await ctx.casebook.upsertEvent(event('one'));
    assert.equal(result.createdCases, 2);
    const cases = await ctx.casebook.listCases();
    assert.equal(cases.length, 2);
    assert.equal(cases.every((item) => item.assessmentStatus === 'EVIDENCE_LINKED'), true);
    assert.equal(cases.every((item) => item.causalStatus === 'NOT_ESTABLISHED'), true);
    assert.equal(cases.every((item) => item.evidence.length === 1), true);
    assert.equal((await ctx.casebook.getStats()).scopes, 2);
  } finally {
    fs.rmSync(ctx.dir, { recursive: true, force: true });
  }
});

test('casebook links same-scope evidence within seven days and is idempotent on replay', async () => {
  const ctx = setup();
  try {
    await ctx.casebook.upsertEvent(event('one'));
    const second = await ctx.casebook.upsertEvent(event('two', {
      eventTimeUtc: '2026-12-30T09:00:00.000Z',
      observedAtUtc: '2026-12-30T09:01:00.000Z',
      ingestedAtUtc: '2026-12-30T09:01:01.000Z',
      payload: { headline: 'Company receives major order' },
    }));
    assert.equal(second.createdCases, 2);
    assert.equal(second.linkedCases, 2);
    const before = await ctx.casebook.getStats();
    assert.equal(before.totalCases, 4);
    assert.equal(before.evidenceLinks, 8);
    const replay = await ctx.casebook.upsertEvent(event('two', {
      eventTimeUtc: '2026-12-30T09:00:00.000Z',
      observedAtUtc: '2026-12-30T09:01:00.000Z',
      ingestedAtUtc: '2026-12-30T09:01:01.000Z',
      payload: { headline: 'Company receives major order' },
    }));
    assert.equal(replay.createdCases, 0);
    assert.equal(replay.linkedCases, 0);
    assert.equal((await ctx.casebook.getStats()).evidenceLinks, 8);
  } finally {
    fs.rmSync(ctx.dir, { recursive: true, force: true });
  }
});


test('casebook does not create transitive links beyond the seven-day anchor window', async () => {
  const ctx = setup();
  try {
    await ctx.casebook.upsertEvent(event('first', {
      eventTimeUtc: '2026-12-01T09:00:00.000Z',
      observedAtUtc: '2026-12-01T09:01:00.000Z',
      ingestedAtUtc: '2026-12-01T09:01:01.000Z',
    }));
    await ctx.casebook.upsertEvent(event('middle', {
      eventTimeUtc: '2026-12-07T09:00:00.000Z',
      observedAtUtc: '2026-12-07T09:01:00.000Z',
      ingestedAtUtc: '2026-12-07T09:01:01.000Z',
    }));
    await ctx.casebook.upsertEvent(event('last', {
      eventTimeUtc: '2026-12-13T09:00:00.000Z',
      observedAtUtc: '2026-12-13T09:01:00.000Z',
      ingestedAtUtc: '2026-12-13T09:01:01.000Z',
    }));
    const cases = await ctx.casebook.listCases(20);
    const first = cases.find((item) => item.anchorEventId === 'first'.padEnd(64, '0'));
    const middle = cases.find((item) => item.anchorEventId === 'middle'.padEnd(64, '0'));
    const last = cases.find((item) => item.anchorEventId === 'last'.padEnd(64, '0'));
    assert.deepEqual(first?.evidence.map((item) => item.eventId), [
      'first'.padEnd(64, '0'), 'middle'.padEnd(64, '0'),
    ]);
    assert.deepEqual(middle?.evidence.map((item) => item.eventId), [
      'first'.padEnd(64, '0'), 'middle'.padEnd(64, '0'), 'last'.padEnd(64, '0'),
    ]);
    assert.deepEqual(last?.evidence.map((item) => item.eventId), [
      'middle'.padEnd(64, '0'), 'last'.padEnd(64, '0'),
    ]);
  } finally {
    fs.rmSync(ctx.dir, { recursive: true, force: true });
  }
});

test('casebook keeps unrelated symbols separate and global events get a global scope', async () => {
  const ctx = setup();
  try {
    await ctx.casebook.upsertEvent(event('one'));
    await ctx.casebook.upsertEvent(event('two', { symbols: ['XYZ'], sectors: ['Healthcare'] }));
    await ctx.casebook.upsertEvent(event('three', { symbols: [], sectors: [] }));
    const cases = await ctx.casebook.listCases(20);
    assert.equal(cases.some((item) => item.scopeType === 'GLOBAL'), true);
    const abc = cases.find((item) => item.scopeType === 'SYMBOL' && item.scopeKey === 'ABC');
    const xyz = cases.find((item) => item.scopeType === 'SYMBOL' && item.scopeKey === 'XYZ');
    assert.equal(abc?.evidence.length, 1);
    assert.equal(xyz?.evidence.length, 1);
  } finally {
    fs.rmSync(ctx.dir, { recursive: true, force: true });
  }
});


test('attaches validated PIT price context only to matching symbol evidence and is idempotent', async () => {
  const ctx = setup();
  try {
    const sourceEvent = event('a', { eventTimeUtc: '2026-12-28T03:00:00.000Z' });
    await ctx.casebook.upsertEvent(sourceEvent);
    const symbolCase = (await ctx.casebook.listCases()).find((item) => item.scopeType === 'SYMBOL');
    assert.ok(symbolCase);
    const { buildAgentEventPriceContext } = await import('./agentPriceContext.ts');
    const history = [
      { date: '2026-12-25', symbol: 'ABC', series: 'EQ', prevClose: 99, open: 99, high: 101, low: 98, close: 100, avgPrice: 100, volume: 1000, turnoverLacs: 1, trades: 10, delivQty: null, delivPer: null },
      { date: '2026-12-28', symbol: 'ABC', series: 'EQ', prevClose: 100, open: 100, high: 102, low: 99, close: 101, avgPrice: 101, volume: 1000, turnoverLacs: 1, trades: 10, delivQty: null, delivPer: null },
    ] as const;
    const priceContext = buildAgentEventPriceContext(
      { eventId: sourceEvent.eventId, eventTimeUtc: sourceEvent.eventTimeUtc },
      'ABC',
      history as never,
      '2026-12-28'
    );
    assert.equal(await ctx.casebook.attachPriceContext(symbolCase.caseId, sourceEvent.eventId, priceContext), true);
    assert.equal(await ctx.casebook.attachPriceContext(symbolCase.caseId, sourceEvent.eventId, priceContext), false);
    const refreshed = (await ctx.casebook.listCases()).find((item) => item.caseId === symbolCase.caseId);
    assert.equal(refreshed?.evidence[0]?.priceContext?.eventId, sourceEvent.eventId);
    assert.equal(refreshed?.causalStatus, 'NOT_ESTABLISHED');
  } finally {
    fs.rmSync(ctx.dir, { recursive: true, force: true });
  }
});

test('forecast evidence query enforces same-symbol event-time and observation-time cutoffs', async () => {
  const ctx = setup();
  try {
    await ctx.casebook.upsertEvent(event('eligible'));
    await ctx.casebook.upsertEvent(event('after-close', {
      eventTimeUtc: '2026-12-28T10:01:00.000Z',
      observedAtUtc: '2026-12-28T10:02:00.000Z',
      ingestedAtUtc: '2026-12-28T10:02:01.000Z',
    }));
    await ctx.casebook.upsertEvent(event('late-observed', {
      eventTimeUtc: '2026-12-28T08:00:00.000Z',
      observedAtUtc: '2026-12-28T10:01:00.000Z',
      ingestedAtUtc: '2026-12-28T10:02:01.000Z',
    }));
    await ctx.casebook.upsertEvent(event('late-ingested', {
      eventTimeUtc: '2026-12-28T08:00:00.000Z',
      observedAtUtc: '2026-12-28T08:01:00.000Z',
      ingestedAtUtc: '2026-12-28T10:01:00.000Z',
    }));
    await ctx.casebook.upsertEvent(event('too-old', {
      eventTimeUtc: '2026-12-20T09:00:00.000Z',
      observedAtUtc: '2026-12-20T09:01:00.000Z',
      ingestedAtUtc: '2026-12-20T09:01:01.000Z',
    }));
    const evidence = await ctx.casebook.listSymbolEvidence('abc', {
      eventCutoffUtc: '2026-12-28T10:00:00.000Z',
      observedCutoffUtc: '2026-12-28T10:00:00.000Z',
      sinceEventUtc: '2026-12-21T10:00:00.000Z',
      limit: 50,
    });
    assert.deepEqual(evidence.map(item => item.eventId), ['eligible'.padEnd(64, '0')]);
    assert.deepEqual(await ctx.casebook.listSymbolEvidence('XYZ', {
      eventCutoffUtc: '2026-12-28T10:00:00.000Z',
      observedCutoffUtc: '2026-12-28T10:00:00.000Z',
      sinceEventUtc: '2026-12-21T10:00:00.000Z',
      limit: 50,
    }), []);
  } finally {
    fs.rmSync(ctx.dir, { recursive: true, force: true });
  }
});

test('casebook paginates case records without dropping older pages', async () => {
  const ctx = setup();
  try {
    await ctx.casebook.upsertEvent(event('one', { eventTimeUtc: '2026-12-01T09:00:00.000Z' }));
    await ctx.casebook.upsertEvent(event('two', { eventTimeUtc: '2026-12-20T09:00:00.000Z' }));
    const first = await ctx.casebook.listCases(2, 0);
    const second = await ctx.casebook.listCases(2, 2);
    assert.equal(first.length, 2);
    assert.equal(second.length, 2);
    assert.equal(new Set([...first, ...second].map((item) => item.caseId)).size, 4);
  } finally {
    fs.rmSync(ctx.dir, { recursive: true, force: true });
  }
});


test('casebook rejects malformed anchor identity and duplicate case IDs on read', async () => {
  const ctx = setup();
  try {
    await ctx.casebook.upsertEvent(event('identity-check'));
    const raw = JSON.parse(fs.readFileSync(ctx.casebookPath, 'utf8')) as {
      cases: Array<Record<string, unknown>>;
    };
    raw.cases[0].anchorEventId = 'f'.repeat(64);
    fs.writeFileSync(ctx.casebookPath, JSON.stringify(raw), 'utf8');
    fs.rmSync(ctx.casebookPath + '.bak', { force: true });
    await assert.rejects(() => ctx.casebook.listCases(), /corrupted JSON store|schema/i);
  } finally {
    fs.rmSync(ctx.dir, { recursive: true, force: true });
  }
});

test('casebook rejects duplicate deterministic case IDs and inconsistent scope keys', async () => {
  const duplicate = setup();
  try {
    await duplicate.casebook.upsertEvent(event('duplicate-id'));
    const raw = JSON.parse(fs.readFileSync(duplicate.casebookPath, 'utf8')) as {
      cases: Array<Record<string, unknown>>;
    };
    raw.cases[1] = { ...raw.cases[0] };
    fs.writeFileSync(duplicate.casebookPath, JSON.stringify(raw), 'utf8');
    fs.rmSync(duplicate.casebookPath + '.bak', { force: true });
    await assert.rejects(() => duplicate.casebook.listCases(), /corrupted JSON store|schema/i);
  } finally {
    fs.rmSync(duplicate.dir, { recursive: true, force: true });
  }

  const mismatched = setup();
  try {
    await mismatched.casebook.upsertEvent(event('scope-mismatch'));
    const raw = JSON.parse(fs.readFileSync(mismatched.casebookPath, 'utf8')) as {
      cases: Array<Record<string, unknown>>;
    };
    const symbolCase = raw.cases.find((item) => item.scopeType === 'SYMBOL');
    assert.ok(symbolCase);
    symbolCase.scopeKey = 'XYZ';
    fs.writeFileSync(mismatched.casebookPath, JSON.stringify(raw), 'utf8');
    fs.rmSync(mismatched.casebookPath + '.bak', { force: true });
    await assert.rejects(() => mismatched.casebook.listCases(), /corrupted JSON store|schema/i);
  } finally {
    fs.rmSync(mismatched.dir, { recursive: true, force: true });
  }
});

test('casebook persists verified source provenance and fail-closed impact metadata', async () => {
  const ctx = setup();
  try {
    await ctx.casebook.upsertEvent(event('verified', {
      payload: {
        headline: 'Official exchange filing',
        sourceVerification: 'OFFICIAL_PRIMARY',
        verificationReason: 'Verified NSE filing URL.',
        impactDirection: 'POSITIVE',
        impactDirectionBasis: 'EXPLICIT_STOCK_NEWS_CLASSIFICATION',
        impactDirectionReason: 'Explicit stock-news classification.',
        category: 'CORPORATE_ACTION',
        stale: false,
        unsafeOrMissingSourceUrl: false,
      },
    }));
    const symbolCase = (await ctx.casebook.listCases(20)).find((item) => item.scopeType === 'SYMBOL');
    assert.equal(symbolCase?.evidence[0]?.sourceVerification, 'OFFICIAL_PRIMARY');
    assert.equal(symbolCase?.evidence[0]?.impactDirection, 'POSITIVE');
    assert.equal(symbolCase?.evidence[0]?.impactDirectionBasis, 'EXPLICIT_STOCK_NEWS_CLASSIFICATION');
    assert.equal(symbolCase?.evidence[0]?.impactDirectionReason, 'Explicit stock-news classification.');
    assert.equal(symbolCase?.evidence[0]?.eventCategory, 'CORPORATE_ACTION');
    assert.equal(symbolCase?.evidence[0]?.verificationReason, 'Verified NSE filing URL.');
  } finally {
    fs.rmSync(ctx.dir, { recursive: true, force: true });
  }
});


test('casebook persists official exchange rule-classification provenance', async () => {
  const ctx = setup();
  try {
    await ctx.casebook.upsertEvent(event('official-announcement', {
      payload: {
        headline: 'Official order win filing',
        sourceVerification: 'OFFICIAL_PRIMARY',
        impactDirection: 'POSITIVE',
        impactDirectionBasis: 'OFFICIAL_EXCHANGE_RULE_CLASSIFICATION',
        impactDirectionReason: 'Verified official exchange filing classified as ORDER_WIN.',
      },
    }));
    const symbolCase = (await ctx.casebook.listCases(20)).find((item) => item.scopeType === 'SYMBOL');
    assert.equal(symbolCase?.evidence[0]?.impactDirection, 'POSITIVE');
    assert.equal(symbolCase?.evidence[0]?.impactDirectionBasis, 'OFFICIAL_EXCHANGE_RULE_CLASSIFICATION');
    assert.match(symbolCase?.evidence[0]?.impactDirectionReason ?? '', /ORDER_WIN/);
  } finally {
    fs.rmSync(ctx.dir, { recursive: true, force: true });
  }
});


test('casebook persists validated macro provenance while keeping exposure unmapped', async () => {
  const ctx = setup();
  try {
    await ctx.casebook.upsertEvent(event('macro-one', {
      eventType: 'GEOPOLITICAL_EVENT',
      source: 'MACRO_NEWS',
      symbols: [],
      sectors: ['Energy'],
      payload: {
        title: 'Regional shipping disruption',
        category: 'GEOPOLITICAL',
        sourceVerification: 'UNVERIFIED',
        impactDirection: 'UNKNOWN',
        classificationProvenance: {
          schemaVersion: 1,
          ruleId: 'MIDDLE_EAST_CONFLICT_MATRIX',
          ruleVersion: '1.0.0',
          basis: 'EXPLICIT_EVENT_STATE_RULE',
          rationale: 'Explicit escalation trigger matched.',
          impactDirection: 'UNKNOWN',
          exposureMappingStatus: 'UNMAPPED',
        },
        freshnessStatus: 'FRESH',
      },
    }));
    const cases = await ctx.casebook.listCases();
    assert.equal(cases.length, 1);
    const evidence = cases[0].evidence[0];
    assert.equal(evidence.sourceVerification, 'UNVERIFIED');
    assert.equal(evidence.impactDirection, 'UNKNOWN');
    assert.equal(evidence.companyExposureMappingStatus, 'UNMAPPED');
    assert.equal(evidence.macroFreshnessStatus, 'FRESH');
    assert.equal(evidence.macroClassificationProvenance?.ruleId, 'MIDDLE_EAST_CONFLICT_MATRIX');
  } finally {
    fs.rmSync(ctx.dir, { recursive: true, force: true });
  }
});


test('event ingested before forecast but linked into Casebook afterwards is excluded from PIT evidence', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-casebook-late-link-'));
  try {
    const casebook = createAgentEventCasebook({
      casebookPath: path.join(dir, 'cases.json'),
      now: () => new Date('2026-12-28T10:01:00.000Z'),
    });
    await casebook.upsertEvent(event('late-casebook-link', {
      eventTimeUtc: '2026-12-28T08:00:00.000Z',
      observedAtUtc: '2026-12-28T08:01:00.000Z',
      ingestedAtUtc: '2026-12-28T08:02:00.000Z',
    }));
    const evidence = await casebook.listSymbolEvidence('ABC', {
      eventCutoffUtc: '2026-12-28T10:00:00.000Z',
      observedCutoffUtc: '2026-12-28T10:00:00.000Z',
      sinceEventUtc: '2026-12-21T10:00:00.000Z',
      limit: 50,
    });
    assert.deepEqual(evidence, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test('casebook permits only an explicitly proven correction of a future-dated price context', async () => {
  const ctx = setup();
  try {
    const sourceEvent = event('future-correction', { eventTimeUtc: '2026-12-28T03:00:00.000Z' });
    await ctx.casebook.upsertEvent(sourceEvent);
    const symbolCase = (await ctx.casebook.listCases()).find((item) => item.scopeType === 'SYMBOL')!;
    const { buildAgentEventPriceContext } = await import('./agentPriceContext.ts');
    const history = [
      { date: '2026-12-25', symbol: 'ABC', series: 'EQ', prevClose: 99, open: 99, high: 101, low: 98, close: 100, avgPrice: 100, volume: 1000, turnoverLacs: 1, trades: 10, delivQty: null, delivPer: null },
      { date: '2026-12-29', symbol: 'ABC', series: 'EQ', prevClose: 100, open: 100, high: 102, low: 99, close: 101, avgPrice: 101, volume: 1000, turnoverLacs: 1, trades: 10, delivQty: null, delivPer: null },
    ] as const;
    const future = buildAgentEventPriceContext(
      { eventId: sourceEvent.eventId, eventTimeUtc: sourceEvent.eventTimeUtc }, 'ABC', history as never, '2026-12-30'
    );
    assert.equal(await ctx.casebook.attachPriceContext(symbolCase.caseId, sourceEvent.eventId, future), true);
    const validated = buildAgentEventPriceContext(
      { eventId: sourceEvent.eventId, eventTimeUtc: sourceEvent.eventTimeUtc }, 'ABC', history as never, '2026-12-29'
    );
    assert.equal(await ctx.casebook.attachPriceContext(symbolCase.caseId, sourceEvent.eventId, validated), false);
    assert.equal(await ctx.casebook.attachPriceContext(symbolCase.caseId, sourceEvent.eventId, validated, {
      validatedEodDate: '2026-12-29', reason: 'FUTURE_AS_OF_DATE_CORRECTION',
    }), true);
    const stored = (await ctx.casebook.listCases()).find((item) => item.caseId === symbolCase.caseId)?.evidence[0]?.priceContext;
    assert.equal(stored?.asOfSessionDate, '2026-12-29');
    assert.equal(await ctx.casebook.attachPriceContext(symbolCase.caseId, sourceEvent.eventId, validated, {
      validatedEodDate: '2026-12-29', reason: 'FUTURE_AS_OF_DATE_CORRECTION',
    }), false, 'same-date replay remains idempotent');
  } finally {
    fs.rmSync(ctx.dir, { recursive: true, force: true });
  }
});

test('casebook does not roll back a valid newer price context or accept an ambiguous correction', async () => {
  const ctx = setup();
  try {
    const sourceEvent = event('no-rollback', { eventTimeUtc: '2026-12-28T03:00:00.000Z' });
    await ctx.casebook.upsertEvent(sourceEvent);
    const symbolCase = (await ctx.casebook.listCases()).find((item) => item.scopeType === 'SYMBOL')!;
    const { buildAgentEventPriceContext } = await import('./agentPriceContext.ts');
    const history = [
      { date: '2026-12-25', symbol: 'ABC', series: 'EQ', prevClose: 99, open: 99, high: 101, low: 98, close: 100, avgPrice: 100, volume: 1000, turnoverLacs: 1, trades: 10, delivQty: null, delivPer: null },
      { date: '2026-12-30', symbol: 'ABC', series: 'EQ', prevClose: 100, open: 100, high: 102, low: 99, close: 101, avgPrice: 101, volume: 1000, turnoverLacs: 1, trades: 10, delivQty: null, delivPer: null },
    ] as const;
    const newer = buildAgentEventPriceContext(
      { eventId: sourceEvent.eventId, eventTimeUtc: sourceEvent.eventTimeUtc }, 'ABC', history as never, '2026-12-30'
    );
    assert.equal(await ctx.casebook.attachPriceContext(symbolCase.caseId, sourceEvent.eventId, newer), true);
    const older = buildAgentEventPriceContext(
      { eventId: sourceEvent.eventId, eventTimeUtc: sourceEvent.eventTimeUtc }, 'ABC', history as never, '2026-12-29'
    );
    assert.equal(await ctx.casebook.attachPriceContext(symbolCase.caseId, sourceEvent.eventId, older, {
      validatedEodDate: '2026-12-28', reason: 'FUTURE_AS_OF_DATE_CORRECTION',
    }), false);
  } finally {
    fs.rmSync(ctx.dir, { recursive: true, force: true });
  }
});
