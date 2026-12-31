import test from 'node:test';
import assert from 'node:assert/strict';
import { shouldAttemptBrainBriefSqlHydration } from './brainBriefSqlHydration.ts';

test('Brain SQL hydration checks durable freshness even when a valid local brief already exists', () => {
  assert.equal(shouldAttemptBrainBriefSqlHydration({
    sqlConfigured: true,
    localLastUpdatedUtc: '2026-12-30T10:00:00.000Z',
    lastAttemptAt: 0,
    now: 60_000,
  }), true);
  assert.equal(shouldAttemptBrainBriefSqlHydration({
    sqlConfigured: true,
    localLastUpdatedUtc: '2026-12-30T10:00:00.000Z',
    lastAttemptAt: 59_000,
    now: 60_000,
  }), false);
  assert.equal(shouldAttemptBrainBriefSqlHydration({
    sqlConfigured: false,
    lastAttemptAt: 0,
    now: 60_000,
  }), false);
});
