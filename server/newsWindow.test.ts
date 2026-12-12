import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inNewsWindow } from './catalystFetcher.ts';

test('seven IST dates ending on report day exclude stale, future and undated headlines', () => {
  const allowed = (iso: string) => inNewsWindow(Date.parse(iso), '2026-12-11');
  assert.equal(allowed('2026-12-04T18:29:59Z'), false);
  assert.equal(allowed('2026-12-04T18:30:00Z'), true);
  assert.equal(allowed('2026-12-11T18:29:59Z'), true);
  assert.equal(allowed('2026-12-11T18:30:00Z'), false);
  assert.equal(allowed(''), false);
});
