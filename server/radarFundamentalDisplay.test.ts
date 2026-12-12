import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildOwnershipMeta } from './swingRadarEngine';
import type { FundamentalProfile } from '../src/types/trading';

const read = (...periods: string[]) => buildOwnershipMeta('TEST', {
  promoterHoldingPct: 50,
  shareholdingQuarters: periods.map((period, i) => ({
    period, promoterPct: i ? 43.75 : 41.55, fiiPct: 0, diiPct: null,
  })),
} as FundamentalProfile);

test('Radar pairs ownership and pp change with the same quarter, newest first', () => {
  const data = read('Sep 2026', 'Jun 2026');
  assert.equal(data?.promoterPct, 41.55);
  assert.equal(data?.promoterDeltaPct, -2.2);
  assert.equal(data?.fiiDeltaPct, 0);
  assert.equal(data?.mfDeltaPct, null);
  assert.equal(read('Dec 2025', '2026-03-31')?.promoterDeltaPct, 2.2);
});
test('Radar omits ambiguous or nonconsecutive QoQ comparisons', () => {
  for (const periods of [['Sep 2026','Mar 2026'], ['Sep 2026','unknown'],
    ['Sep 2026','Sep 2026','Jun 2026'], ['Sep 2026','Jun 2026','Jun 2026']]) {
    assert.equal(read(...periods)?.promoterDeltaPct, null);
  }
});
