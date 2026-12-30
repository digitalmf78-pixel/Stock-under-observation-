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

test('event store deduplicates exact source replays but rejects changed immutable content', async () => {
  const ctx = setup();
  try {
    const first = await ctx.store.ingest(event());
    const duplicate = await ctx.store.ingest(event({ observedAtUtc: '2026-12-28T09:05:00.000Z' }));
    assert.equal(duplicate.duplicate, true);
    assert.equal(duplicate.event.eventId, first.event.eventId);
    assert.equal(duplicate.revision, first.revision);
    await assert.rejects(
      ctx.store.ingest(event({ payload: { headline: 'Changed syndicated headline' } })),
      /AGENT_EVENT_SOURCE_ID_CONFLICT/
    );
    assert.equal((await ctx.store.getStats()).total, 1);
  } finally {
    fs.rmSync(ctx.dir, { recursive: true, force: true });
  }
});

test('event store rejects source ID replays with changed time, symbols, URL or payload', async () => {
  const variants: Partial<AgentEventInput>[] = [
    { eventTimeUtc: '2026-12-28T09:02:00.000Z' },
    { symbols: ['XYZ'] },
    { sourceUrl: 'https://example.com/changed' },
    { payload: { headline: 'Different evidence' } },
  ];
  for (const variant of variants) {
    const ctx = setup();
    try {
      await ctx.store.ingest(event());
      await assert.rejects(
        ctx.store.ingest(event(variant)),
        /AGENT_EVENT_SOURCE_ID_CONFLICT/
      );
      assert.equal((await ctx.store.getStats()).total, 1);
    } finally {
      fs.rmSync(ctx.dir, { recursive: true, force: true });
    }
  }
});

test('concurrent exact and conflicting source-ID replays accept one immutable record only', async () => {
  const ctx = setup();
  try {
    const results = await Promise.allSettled([
      ctx.store.ingest(event()),
      ctx.store.ingest(event({ payload: { headline: 'Conflicting corrected headline' } })),
    ]);
    assert.equal(results.filter((item) => item.status === 'fulfilled').length, 1);
    assert.equal(results.filter((item) => item.status === 'rejected').length, 1);
    const rejected = results.find((item) => item.status === 'rejected');
    assert.match(rejected?.status === 'rejected' ? String(rejected.reason) : '', /AGENT_EVENT_SOURCE_ID_CONFLICT/);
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
    await assert.rejects(ctx.store.ingest(event({ sourceUrl: 'https://user:pass@example.com/story' })), /HTTP or HTTPS/);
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
    const claimed = await ctx.store.claimPending('capacity-test-worker', { limit: 1 });
    assert.equal(claimed.length, 1);
    assert.equal(await ctx.store.acknowledge(claimed[0]!.eventId, 'capacity-test-worker'), true);
    const next = await ctx.store.ingest(event({ sourceEventId: 'article-002' }));
    assert.equal(next.duplicate, false);
    assert.equal((await ctx.store.getStats()).total, 1);
    assert.equal((await ctx.store.getStats()).pending, 1);
  } finally {
    fs.rmSync(ctx.dir, { recursive: true, force: true });
  }
});

test('event store rejects parseable records with mismatched identity and leaves them untouched', async () => {
  const ctx = setup();
  try {
    await ctx.store.ingest(event());
    const before = JSON.parse(fs.readFileSync(ctx.storePath, 'utf8')) as { events: Array<Record<string, unknown>> };
    before.events[0].eventId = 'f'.repeat(64);
    const malformed = JSON.stringify(before);
    fs.writeFileSync(ctx.storePath, malformed, 'utf8');
    await assert.rejects(() => ctx.store.listPending(), /corrupted JSON store|schema/i);
    assert.equal(fs.readFileSync(ctx.storePath, 'utf8'), malformed);
  } finally {
    fs.rmSync(ctx.dir, { recursive: true, force: true });
  }
});

test('event store rejects mismatched dedupe keys and invalid terminal timestamps', async () => {
  const badKey = setup();
  try {
    await badKey.store.ingest(event());
    const raw = JSON.parse(fs.readFileSync(badKey.storePath, 'utf8')) as { events: Array<Record<string, unknown>> };
    raw.events[0].dedupeKey = 'OTHER:article-001';
    fs.writeFileSync(badKey.storePath, JSON.stringify(raw), 'utf8');
    await assert.rejects(() => badKey.store.listPending(), /corrupted JSON store|schema/i);
  } finally {
    fs.rmSync(badKey.dir, { recursive: true, force: true });
  }

  const badStatus = setup();
  try {
    await badStatus.store.ingest(event());
    const raw = JSON.parse(fs.readFileSync(badStatus.storePath, 'utf8')) as { events: Array<Record<string, unknown>> };
    raw.events[0].status = 'PROCESSED';
    raw.events[0].processedAtUtc = null;
    fs.writeFileSync(badStatus.storePath, JSON.stringify(raw), 'utf8');
    await assert.rejects(() => badStatus.store.listPending(), /corrupted JSON store|schema/i);
  } finally {
    fs.rmSync(badStatus.dir, { recursive: true, force: true });
  }
});

test('event store rejects duplicate event IDs and dedupe keys in one persisted document', async () => {
  const ctx = setup();
  try {
    const first = await ctx.store.ingest(event());
    const raw = JSON.parse(fs.readFileSync(ctx.storePath, 'utf8')) as { events: Array<Record<string, unknown>> };
    raw.events.push({ ...raw.events[0] });
    fs.writeFileSync(ctx.storePath, JSON.stringify(raw), 'utf8');
    await assert.rejects(() => ctx.store.listPending(), /corrupted JSON store|schema/i);
    assert.equal(first.event.eventId.length, 64);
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

test('event store leases pending work to one worker and acknowledges only lease owner', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-event-lease-'));
  try {
    const store = createAgentEventStore({ storePath: path.join(dir, 'events.json') });
    const ingested = await store.ingest(event());
    const [first, second] = await Promise.all([
      store.claimPending('worker-one', { leaseMs: 5_000 }),
      store.claimPending('worker-two', { leaseMs: 5_000 }),
    ]);
    assert.equal(first.length + second.length, 1);
    const claim = first[0] ?? second[0];
    assert.ok(claim);
    const owner = claim.leaseOwner as string;
    const other = owner === 'worker-one' ? 'worker-two' : 'worker-one';
    assert.equal(await store.acknowledge(ingested.event.eventId, other), false);
    assert.equal(await store.acknowledge(ingested.event.eventId, owner), true);
    assert.equal((await store.getStats()).processed, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('event store retries failed work after backoff and stops at max attempts', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-event-retry-'));
  let currentTime = new Date('2026-12-28T10:00:00.000Z');
  try {
    const store = createAgentEventStore({ storePath: path.join(dir, 'events.json'), now: () => currentTime });
    const ingested = await store.ingest(event());
    const first = await store.claimPending('worker-one', { maxAttempts: 2 });
    assert.equal(first[0]?.attemptCount, 1);
    assert.equal(await store.fail(ingested.event.eventId, 'worker-one', 'temporary failure', { retryDelayMs: 5_000, maxAttempts: 2 }), true);
    assert.equal((await store.claimPending('worker-two', { maxAttempts: 2 })).length, 0);
    currentTime = new Date('2026-12-28T10:00:05.001Z');
    const second = await store.claimPending('worker-two', { maxAttempts: 2 });
    assert.equal(second[0]?.attemptCount, 2);
    assert.equal(await store.fail(ingested.event.eventId, 'worker-two', 'terminal failure', { maxAttempts: 2 }), true);
    assert.equal((await store.getStats()).failed, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('event store recovers expired worker leases after restart', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-event-recovery-'));
  let currentTime = new Date('2026-12-28T10:00:00.000Z');
  try {
    const storePath = path.join(dir, 'events.json');
    const firstStore = createAgentEventStore({ storePath, now: () => currentTime });
    const ingested = await firstStore.ingest(event());
    const firstClaim = await firstStore.claimPending('worker-one', { leaseMs: 1_000 });
    assert.equal(firstClaim[0]?.attemptCount, 1);
    currentTime = new Date('2026-12-28T10:00:01.001Z');
    assert.equal(await firstStore.acknowledge(ingested.event.eventId, 'worker-one'), false);
    const restartedStore = createAgentEventStore({ storePath, now: () => currentTime });
    assert.equal((await restartedStore.claimPending('worker-two', { leaseMs: 1_000, retryBaseMs: 5_000 })).length, 0);
    currentTime = new Date('2026-12-28T10:00:06.001Z');
    const recovered = await restartedStore.claimPending('worker-two', { leaseMs: 1_000, retryBaseMs: 5_000 });
    assert.equal(recovered.length, 1);
    assert.equal(recovered[0]?.eventId, ingested.event.eventId);
    assert.equal(recovered[0]?.attemptCount, 2);
    assert.equal(await restartedStore.acknowledge(ingested.event.eventId, 'worker-one'), false);
    currentTime = new Date('2026-12-28T10:00:07.002Z');
    assert.equal((await restartedStore.claimPending('worker-three', {
      leaseMs: 1_000, retryBaseMs: 5_000, maxAttempts: 2,
    })).length, 0);
    assert.equal((await restartedStore.getStats()).failed, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test('event store renews only an unexpired lease owned by the requesting worker', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-event-lease-renew-'));
  let currentTime = new Date('2026-12-28T10:00:00.000Z');
  try {
    const store = createAgentEventStore({ storePath: path.join(dir, 'events.json'), now: () => currentTime });
    const ingested = await store.ingest(event());
    await store.claimPending('worker-one', { limit: 1, leaseMs: 5_000 });
    currentTime = new Date(currentTime.getTime() + 2_000);
    assert.equal(await store.renewLease(ingested.event.eventId, 'wrong-worker', 5_000), false);
    assert.equal(await store.renewLease(ingested.event.eventId, 'worker-one', 5_000), true);
    currentTime = new Date(currentTime.getTime() + 4_000);
    assert.equal(await store.acknowledge(ingested.event.eventId, 'worker-one'), true);
    currentTime = new Date(currentTime.getTime() + 6_000);
    assert.equal(await store.renewLease(ingested.event.eventId, 'worker-one', 5_000), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test('event store retains immutable dedupe tombstones after terminal-event eviction', async () => {
  const ctx = setup(1);
  try {
    const first = await ctx.store.ingest(event());
    const raw = JSON.parse(fs.readFileSync(ctx.storePath, 'utf8')) as { events: Array<Record<string, unknown>> };
    raw.events[0]!.status = 'PROCESSED';
    raw.events[0]!.attemptCount = 1;
    raw.events[0]!.processedAtUtc = '2026-12-28T10:00:00.000Z';
    fs.writeFileSync(ctx.storePath, JSON.stringify(raw));

    await ctx.store.ingest(event({ sourceEventId: 'article-002' }));
    const replay = await ctx.store.ingest(event({ observedAtUtc: '2026-12-28T09:10:00.000Z' }));
    assert.equal(replay.duplicate, true);
    assert.equal(replay.evictedTombstone, true);
    assert.equal(replay.event.eventId, first.event.eventId);
    assert.equal((await ctx.store.getStats()).dedupeTombstones, 1);
    await assert.rejects(
      ctx.store.ingest(event({ payload: { headline: 'Changed after eviction' } })),
      /AGENT_EVENT_SOURCE_ID_CONFLICT/
    );
  } finally {
    fs.rmSync(ctx.dir, { recursive: true, force: true });
  }
});

test('event store refuses terminal eviction when the immutable dedupe index is full', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-event-store-tombstone-cap-'));
  const storePath = path.join(dir, 'events.json');
  const store = createAgentEventStore({ storePath, maxEvents: 1, maxDedupeTombstones: 1, now: () => new Date('2026-12-28T10:00:00.000Z') });
  try {
    await store.ingest(event({ sourceEventId: 'article-001' }));
    const first = JSON.parse(fs.readFileSync(storePath, 'utf8')) as { events: Array<Record<string, unknown>> };
    first.events[0]!.status = 'PROCESSED';
    first.events[0]!.attemptCount = 1;
    first.events[0]!.processedAtUtc = '2026-12-28T10:00:00.000Z';
    fs.writeFileSync(storePath, JSON.stringify(first));
    await store.ingest(event({ sourceEventId: 'article-002' }));
    const second = JSON.parse(fs.readFileSync(storePath, 'utf8')) as { events: Array<Record<string, unknown>> };
    second.events[0]!.status = 'PROCESSED';
    second.events[0]!.attemptCount = 1;
    second.events[0]!.processedAtUtc = '2026-12-28T10:00:00.000Z';
    fs.writeFileSync(storePath, JSON.stringify(second));
    await assert.rejects(store.ingest(event({ sourceEventId: 'article-003' })), /AGENT_EVENT_DEDUPE_INDEX_FULL/);
    assert.equal((await store.getStats()).total, 1);
    assert.equal((await store.getStats()).dedupeTombstones, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('event store rejects identities duplicated between active events and dedupe tombstones', async () => {
  const ctx = setup(1);
  try {
    const first = await ctx.store.ingest(event());
    const claimed = await ctx.store.claimPending('cross-index-worker', { limit: 1 });
    assert.equal(claimed.length, 1);
    assert.equal(await ctx.store.acknowledge(first.event.eventId, 'cross-index-worker'), true);
    await ctx.store.ingest(event({ sourceEventId: 'article-002' }));

    const raw = JSON.parse(fs.readFileSync(ctx.storePath, 'utf8')) as {
      events: Array<Record<string, unknown>>;
      dedupeTombstones: Array<Record<string, unknown>>;
    };
    const tombstone = raw.dedupeTombstones.find((item) => item.eventId === first.event.eventId);
    assert.ok(tombstone);
    raw.events.push({
      schemaVersion: 1,
      eventId: tombstone.eventId,
      dedupeKey: tombstone.dedupeKey,
      eventType: tombstone.eventType,
      source: tombstone.source,
      sourceEventId: tombstone.sourceEventId,
      eventTimeUtc: tombstone.eventTimeUtc,
      observedAtUtc: tombstone.observedAtUtc,
      ingestedAtUtc: tombstone.ingestedAtUtc,
      symbols: [],
      sectors: [],
      sourceUrl: null,
      payload: {},
      status: tombstone.status,
      attemptCount: tombstone.attemptCount,
      lastError: tombstone.lastError,
      processedAtUtc: tombstone.processedAtUtc,
      leaseOwner: null,
      leaseExpiresAtUtc: null,
      nextAttemptAtUtc: null,
    });
    fs.writeFileSync(ctx.storePath, JSON.stringify(raw), 'utf8');
    // Remove the valid pre-corruption backup so this assertion exercises the
    // cross-index validator rather than the intentional backup-recovery path.
    fs.rmSync(`${ctx.storePath}.bak`, { force: true });

    await assert.rejects(() => ctx.store.listPending(), /corrupted JSON store|schema/i);
  } finally {
    fs.rmSync(ctx.dir, { recursive: true, force: true });
  }
});
