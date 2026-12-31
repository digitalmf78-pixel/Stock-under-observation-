import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAgentEventStore, type AgentEventInput } from './agentEventStore.ts';

function makeEvent(sourceEventId: string): AgentEventInput {
  return {
    eventType: 'NEWS_ITEM',
    source: 'GNEWS',
    sourceEventId,
    eventTimeUtc: '2026-12-31T09:00:00.000Z',
    observedAtUtc: '2026-12-31T09:01:00.000Z',
    symbols: ['ABC'],
    sectors: ['Industrials'],
    sourceUrl: 'https://example.com/article',
    payload: { headline: 'Company announces expansion' },
  };
}

test('Cloud SQL upsert socket failure keeps local JSON durable and suppresses retries during cooldown', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-event-upsert-fallback-'));
  const storePath = path.join(dir, 'events.json');
  let listCalls = 0;
  let upsertCalls = 0;
  const now = () => new Date('2026-12-31T10:00:00.000Z');
  try {
    const store = createAgentEventStore({
      storePath,
      now,
      sqlStore: {
        listEvents: async () => {
          listCalls += 1;
          return [];
        },
        upsertEvents: async () => {
          upsertCalls += 1;
          throw Object.assign(new Error('connect ENOENT /app/cloudsql/test/.s.PGSQL.5432'), { code: 'ENOENT' });
        },
      },
    });

    const first = await store.ingest(makeEvent('article-upsert-001'));
    const second = await store.ingest(makeEvent('article-upsert-002'));

    assert.equal(first.duplicate, false);
    assert.equal(second.duplicate, false);
    assert.equal(listCalls, 1);
    assert.equal(upsertCalls, 1);

    const persisted = JSON.parse(fs.readFileSync(storePath, 'utf8')) as {
      events: Array<{ sourceEventId: string }>;
    };
    assert.deepEqual(
      persisted.events.map((record) => record.sourceEventId).sort(),
      ['article-upsert-001', 'article-upsert-002'],
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
