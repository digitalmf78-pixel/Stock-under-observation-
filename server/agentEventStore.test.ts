import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAgentEventStore, type AgentEventInput } from './agentEventStore.ts';

function event(overrides: Partial<AgentEventInput> = {}): AgentEventInput {
  return {
    eventType: 'NEWS_ITEM',
    source: 'GNEWS',
    sourceEventId: 'article-001',
    eventTimeUtc: '2026-12-28T09:00:00.000Z',
    observedAtUtc: '2026-12-28T09:01:00.000Z',
    symbols: ['ABC'],
    sectors: ['Industrials'],
    sourceUrl: 'https://example.com/article',
    payload: { headline: 'Company announces expansion' },
    ...overrides,
  };
}

function setup(maxEvents = 100) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-event-store-'));
  const storePath = path.join(dir, 'events.json');
  const store = createAgentEventStore({ storePath, maxEvents, now: () => new Date('2026-12-28T10:00:00.000Z') });
  return { dir, store, storePath };
}

test('event store persists validated source events and returns them after recreation', async () => {
  const ctx = setup();
  try {
    const result = await ctx.store.ingest(event());
    assert.equal(result.duplicate, false);
    assert.equal(result.event.status, 'PENDING');
    assert.equal(result.event.source, 'GNEWS');
    const recreated = createAgentEventStore({ storePath: ctx.storePath });
    const pending = await recreated.listPending();
    assert.equal(pending.length, 1);
    assert.equal(pending[0]?.eventId, result.event.eventId);
    assert.equal(pending[0]?.payload.headline, 'Company announces expansion');
  } finally {
    fs.rmSync(ctx.dir, { recursive: true, force: true });
  }
});

test('event store deduplicates source event IDs without incrementing revision', async () => {
  const ctx = setup();
  try {
    const first = await ctx.store.ingest(event());
    const duplicate = await ctx.store.ingest(event({ payload: { headline: 'Changed syndicated headline' } }));
    assert.equal(duplicate.duplicate, true);
    assert.equal(duplicate.event.eventId, first.event.eventId);
    assert.equal(duplicate.revision, first.revision);
    assert.equal((await ctx.store.getStats()).total, 1);
  } finally {
    fs.rmSync(ctx.dir, { recursive: true, force: true });
  }
});

test('event store rejects invalid timestamps, unsafe URLs, symbols and oversized payloads', async () => {
  const ctx = setup();
  try {
    await assert.rejects(ctx.store.ingest(event({ eventTimeUtc: 'not-a-date' })), /timestamps/);
    await assert.rejects(ctx.store.ingest(event({ eventTimeUtc: '2026-02-31T09:00:00.000Z' })), /timestamps/);
    await assert.rejects(ctx.store.ingest(event({ sourceUrl: 'javascript:alert(1)' })), /HTTP or HTTPS/);
    await assert.rejects(ctx.store.ingest(event({ symbols: ['abc lower'] })), /symbols/);
    await assert.rejects(ctx.store.ingest(event({ payload: { blob: 'x'.repeat(70_000) } })), /64 KiB/);
    assert.equal((await ctx.store.getStats()).total, 0);
  } finally {
    fs.rmSync(ctx.dir, { recursive: true, force: true });
  }
});

test('event store never evicts pending work when at capacity', async () => {
  const ctx = setup(1);
  try {
    await ctx.store.ingest(event());
    await assert.rejects(ctx.store.ingest(event({ sourceEventId: 'article-002' })), /pending events will not be discarded/);
    assert.equal((await ctx.store.getStats()).pending, 1);
  } finally {
    fs.rmSync(ctx.dir, { recursive: true, force: true });
  }
});

test('event store evicts terminal events before accepting new events at capacity', async () => {
  const ctx = setup(1);
  try {
    await ctx.store.ingest(event());
    const raw = JSON.parse(fs.readFileSync(ctx.storePath, 'utf8')) as { events: Array<Record<string, unknown>> };
    raw.events[0].status = 'PROCESSED';
    raw.events[0].processedAtUtc = '2026-12-28T10:00:00.000Z';
    fs.writeFileSync(ctx.storePath, JSON.stringify(raw));
    const next = await ctx.store.ingest(event({ sourceEventId: 'article-002' }));
    assert.equal(next.duplicate, false);
    assert.equal((await ctx.store.getStats()).total, 1);
    assert.equal((await ctx.store.getStats()).pending, 1);
  } finally {
    fs.rmSync(ctx.dir, { recursive: true, force: true });
  }
});

test('event store refuses corrupt persisted data rather than replacing it with an empty store', async () => {
  const ctx = setup();
  try {
    fs.writeFileSync(ctx.storePath, '{corrupt', 'utf8');
    await assert.rejects(ctx.store.ingest(event()), /Refusing to overwrite corrupted JSON store/);
  } finally {
    fs.rmSync(ctx.dir, { recursive: true, force: true });
  }
});

test('event store serializes concurrent duplicate ingestion', async () => {
  const ctx = setup();
  try {
    const results = await Promise.all(Array.from({ length: 10 }, () => ctx.store.ingest(event())));
    assert.equal(results.filter((result) => !result.duplicate).length, 1);
    assert.equal((await ctx.store.getStats()).total, 1);
  } finally {
    fs.rmSync(ctx.dir, { recursive: true, force: true });
  }
});

test('event payload is detached from caller mutation and deeply immutable', async () => {
  const ctx = setup();
  try {
    const input = event({ payload: { headline: 'Original', meta: { category: 'results' } } });
    const result = await ctx.store.ingest(input);
    (input.payload.meta as { category: string }).category = 'changed';
    assert.equal((result.event.payload.meta as { category: string }).category, 'results');
    assert.equal(Object.isFrozen(result.event.payload), true);
    assert.equal(Object.isFrozen(result.event.payload.meta), true);
  } finally {
    fs.rmSync(ctx.dir, { recursive: true, force: true });
  }
});

test('event store rejects invalid capacity configuration', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-event-store-config-'));
  try {
    assert.throws(() => createAgentEventStore({ storePath: path.join(dir, 'events.json'), maxEvents: 0 }), /maxEvents/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
