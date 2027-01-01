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
  const casebook = createAgentEventCasebook({
    casebookPath: path.join(dir, 'cases.json'),
    now: () => new Date('2026-12-28T10:00:00.000Z'),
  });
  return { dir, casebook };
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

test('casebook preserves stock-news freshness metadata and does not silently default aged records to fresh (CB-DATA-01)', async () => {
  const ctx = setup();
  try {
    await ctx.casebook.upsertEvent(event('stock-stale', {
      source: 'STOCK_NEWS',
      eventTimeUtc: '2025-01-01T09:00:00.000Z',
      observedAtUtc: '2026-12-28T09:01:00.000Z',
      ingestedAtUtc: '2026-12-28T09:01:01.000Z',
      payload: {
        headline: 'Aged stock news article',
        isFresh: false,
        ageDays: 726,
        stale: true,
      },
    }));
    await ctx.casebook.upsertEvent(event('stock-legacy-no-flags', {
      source: 'STOCK_NEWS',
      eventTimeUtc: '2025-06-01T09:00:00.000Z',
      observedAtUtc: '2026-12-28T09:01:00.000Z',
      ingestedAtUtc: '2026-12-28T09:01:01.000Z',
      payload: { headline: 'Legacy stock news without freshness flags' },
    }));
    await ctx.casebook.upsertEvent(event('stock-fresh', {
      source: 'STOCK_NEWS',
      eventTimeUtc: '2026-12-27T09:00:00.000Z',
      observedAtUtc: '2026-12-28T09:01:00.000Z',
      ingestedAtUtc: '2026-12-28T09:01:01.000Z',
      payload: {
        headline: 'Fresh stock news article',
        isFresh: true,
        ageDays: 1,
        stale: false,
      },
    }));
    const symCases = (await ctx.casebook.listCases(20)).filter((c) => c.scopeType === 'SYMBOL');
    const staleAnchor = symCases.find((c) => c.anchorEventId === 'stock-stale'.padEnd(64, '0'));
    const legacyAnchor = symCases.find((c) => c.anchorEventId === 'stock-legacy-no-flags'.padEnd(64, '0'));
    const freshAnchor = symCases.find((c) => c.anchorEventId === 'stock-fresh'.padEnd(64, '0'));

    assert.equal(staleAnchor?.evidence[0]?.stale, true);
    assert.equal(staleAnchor?.evidence[0]?.isFresh, false);
    assert.equal(staleAnchor?.evidence[0]?.ageDays, 726);
    assert.equal(legacyAnchor?.evidence[0]?.stale, true);
    assert.equal(freshAnchor?.evidence[0]?.stale, false);
    assert.equal(freshAnchor?.evidence[0]?.isFresh, true);
    assert.equal(freshAnchor?.evidence[0]?.ageDays, 1);

    // PIT 7-day forecast query still excludes aged items
    const pit = await ctx.casebook.listSymbolEvidence('ABC', {
      eventCutoffUtc: '2026-12-28T10:00:00.000Z',
      observedCutoffUtc: '2026-12-28T10:00:00.000Z',
      sinceEventUtc: '2026-12-21T10:00:00.000Z',
      limit: 50,
    });
    assert.deepEqual(pit.map((e) => e.eventId), ['stock-fresh'.padEnd(64, '0')]);
  } finally {
    fs.rmSync(ctx.dir, { recursive: true, force: true });
  }
});

test('casebook getStats reconciles raw links against unique symbol-event pairs without altering anchor links (CB-DATA-04)', async () => {
  const ctx = setup();
  try {
    await ctx.casebook.upsertEvent(event('e1', {
      source: 'STOCK_NEWS',
      eventTimeUtc: '2026-12-25T09:00:00.000Z',
      observedAtUtc: '2026-12-28T09:01:00.000Z',
      payload: { headline: 'First event', stale: false, sourceVerification: 'UNVERIFIED' },
    }));
    await ctx.casebook.upsertEvent(event('e2', {
      source: 'STOCK_NEWS',
      eventTimeUtc: '2026-12-26T09:00:00.000Z',
      observedAtUtc: '2026-12-28T09:01:00.000Z',
      payload: { headline: 'Second event', stale: false, sourceVerification: 'OFFICIAL_PRIMARY' },
    }));
    const stats = await ctx.casebook.getStats();
    assert.equal(stats.totalCases, 4); // 2 events x (SYMBOL + SECTOR)
    assert.equal(stats.evidenceLinks, 8); // 4 cases x 2 linked refs
    assert.equal(stats.uniqueScopeEventPairs, 4); // 2 scopes x 2 events
    assert.equal(stats.symbolCases, 2);
    assert.equal(stats.symbolEvidenceLinks, 4);
    assert.equal(stats.uniqueSymbolEventPairs, 2);
    assert.equal(stats.uniqueEventIds, 2);
    assert.equal(stats.freshEvidenceLinks, 8);
    assert.equal(stats.staleEvidenceLinks, 0);
    assert.equal(stats.unverifiedEvidenceLinks, 4);
  } finally {
    fs.rmSync(ctx.dir, { recursive: true, force: true });
  }
});

test('casebook upsertEvent does not mutate updatedAtUtc on unchanged sibling cases (CB-DATA-06)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-casebook-ts-'));
  let clock = '2026-12-28T10:00:00.000Z';
  try {
    const casebook = createAgentEventCasebook({
      casebookPath: path.join(dir, 'cases.json'),
      now: () => new Date(clock),
    });
    const ev1 = event('sib-1', { eventTimeUtc: '2026-12-20T09:00:00.000Z' });
    const ev2 = event('sib-2', { eventTimeUtc: '2026-12-21T09:00:00.000Z' });
    await casebook.upsertEvent(ev1);
    clock = '2026-12-28T10:05:00.000Z';
    await casebook.upsertEvent(ev2);

    const beforeReplay = await casebook.listCases(20);
    const sib1Before = beforeReplay.find((c) => c.scopeType === 'SYMBOL' && c.anchorEventId === ev1.eventId);
    const sib2Before = beforeReplay.find((c) => c.scopeType === 'SYMBOL' && c.anchorEventId === ev2.eventId);
    assert.equal(sib1Before?.updatedAtUtc, '2026-12-28T10:05:00.000Z');
    assert.equal(sib2Before?.updatedAtUtc, '2026-12-28T10:05:00.000Z');

    // Replaying ev2 at a later timestamp must not bump either case's updatedAtUtc or revision
    clock = '2026-12-28T11:00:00.000Z';
    const replayStatsBefore = await casebook.getStats();
    await casebook.upsertEvent(ev2);
    const afterReplay = await casebook.listCases(20);
    const sib1After = afterReplay.find((c) => c.scopeType === 'SYMBOL' && c.anchorEventId === ev1.eventId);
    const sib2After = afterReplay.find((c) => c.scopeType === 'SYMBOL' && c.anchorEventId === ev2.eventId);
    assert.equal(sib1After?.updatedAtUtc, sib1Before?.updatedAtUtc);
    assert.equal(sib2After?.updatedAtUtc, sib2Before?.updatedAtUtc);
    assert.equal((await casebook.getStats()).revision, replayStatsBefore.revision);

    // Adding a new event near sib-2 only (outside ±7d of ev1? let's make ev3 at 2026-12-28 so near sib-2 [12-21..12-28] = 7d, outside sib-1 [12-20..12-28] = 8d)
    const ev3 = event('sib-3', { eventTimeUtc: '2026-12-28T09:00:00.000Z', observedAtUtc: '2026-12-28T09:01:00.000Z' });
    clock = '2026-12-28T12:00:00.000Z';
    await casebook.upsertEvent(ev3);
    const afterEv3 = await casebook.listCases(20);
    const sib1Final = afterEv3.find((c) => c.scopeType === 'SYMBOL' && c.anchorEventId === ev1.eventId);
    const sib2Final = afterEv3.find((c) => c.scopeType === 'SYMBOL' && c.anchorEventId === ev2.eventId);
    assert.equal(sib1Final?.updatedAtUtc, '2026-12-28T10:05:00.000Z');
    assert.equal(sib2Final?.updatedAtUtc, '2026-12-28T12:00:00.000Z');

    // Now test SQL/JSON consistency: adding a sibling already in ev2 via replay leaves SQL untouched
    const sqlWrites: string[][] = [];
    const sqlCasebook = createAgentEventCasebook({
      casebookPath: path.join(dir, 'cases-sql.json'),
      now: () => new Date(clock),
      sqlStore: {
        async listCases() { return []; },
        async upsertCases(records) {
          sqlWrites.push(records.map((r) => r.caseId));
          return records.length;
        },
      },
    });
    await sqlCasebook.upsertEvent(ev1);
    clock = '2026-12-28T12:30:00.000Z';
    sqlWrites.length = 0;
    await sqlCasebook.upsertEvent(ev1);
    assert.deepEqual(sqlWrites, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test('SQL/local casebook merge keeps newest bounded evidence and marks truncation', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-casebook-merge-cap-'));
  const casebookPath = path.join(dir, 'cases.json');
  const makeEvidence = (index: number) => {
    const eventId = String(index).padStart(64, '0');
    const eventTimeUtc = new Date(Date.parse('2026-01-01T00:00:00.000Z') + index * 60_000).toISOString();
    return {
      eventId,
      eventType: 'NEWS_ITEM' as const,
      source: 'GNEWS',
      eventTimeUtc,
      observedAtUtc: new Date(Date.parse(eventTimeUtc) + 1_000).toISOString(),
      ingestedAtUtc: new Date(Date.parse(eventTimeUtc) + 2_000).toISOString(),
      casebookLinkedAtUtc: new Date(Date.parse(eventTimeUtc) + 3_000).toISOString(),
      sourceUrl: `https://example.com/${index}`,
      headline: `Evidence ${index}`,
    };
  };
  const makeCase = (start: number, end: number) => {
    const evidence = Array.from({ length: end - start }, (_, offset) => makeEvidence(start + offset));
    return {
      schemaVersion: 1 as const,
      caseId: 'c'.repeat(64),
      scopeType: 'SYMBOL' as const,
      scopeKey: 'ABC',
      symbols: ['ABC'],
      sectors: ['Industrials'],
      anchorEventId: makeEvidence(0).eventId,
      evidence,
      firstEventTimeUtc: makeEvidence(0).eventTimeUtc,
      lastEventTimeUtc: makeEvidence(299).eventTimeUtc,
      lastObservedAtUtc: evidence[evidence.length - 1]!.observedAtUtc,
      updatedAtUtc: '2026-01-02T00:00:00.000Z',
      assessmentStatus: 'EVIDENCE_LINKED' as const,
      causalStatus: 'NOT_ESTABLISHED' as const,
    };
  };
  const localCase = makeCase(0, 150);
  const sqlCase = makeCase(150, 300);
  fs.writeFileSync(casebookPath, JSON.stringify({
    schemaVersion: 1,
    revision: 1,
    updatedAtUtc: '2026-01-02T00:00:00.000Z',
    cases: [localCase],
  }));
  const casebook = createAgentEventCasebook({
    casebookPath,
    now: () => new Date('2026-01-02T00:00:00.000Z'),
    sqlStore: {
      async listCases() { return [sqlCase]; },
      async upsertCases(records) { return records.length; },
    },
  });
  try {
    await casebook.hydrateFromSql();
    const [merged] = await casebook.listCases();
    assert.equal(merged?.evidence.length, 250);
    assert.equal(merged?.evidenceTruncated, true);
    assert.equal(merged?.evidence[0]?.eventId, makeEvidence(50).eventId);
    assert.equal(merged?.evidence.at(-1)?.eventId, makeEvidence(299).eventId);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('point-in-time symbol evidence reports when the 50-reference limit truncates results', async () => {
  const ctx = setup();
  try {
    for (let i = 0; i < 51; i += 1) {
      await ctx.casebook.upsertEvent(event('coverage-' + i, {
        eventTimeUtc: '2026-12-28T09:00:00.000Z',
        observedAtUtc: '2026-12-28T09:01:00.000Z',
        ingestedAtUtc: '2026-12-28T09:01:01.000Z',
        payload: { headline: 'Distinct event ' + i },
      }));
    }
    const result = await ctx.casebook.listSymbolEvidenceWithCoverage('ABC', {
      eventCutoffUtc: '2026-12-28T10:00:00.000Z',
      observedCutoffUtc: '2026-12-28T10:00:00.000Z',
      sinceEventUtc: '2026-12-21T10:00:00.000Z',
      limit: 50,
    });
    assert.equal(result.items.length, 50);
    assert.equal(result.totalEligible, 51);
    assert.equal(result.truncated, true);
    assert.equal(result.sourceRetentionTruncated, false);
    assert.equal(new Set(result.items.map((item) => item.eventId)).size, 50);
  } finally {
    fs.rmSync(ctx.dir, { recursive: true, force: true });
  }
});
