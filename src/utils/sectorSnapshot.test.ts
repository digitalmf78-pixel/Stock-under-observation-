import test from 'node:test';
import assert from 'node:assert/strict';
import { rankSectorSnapshot, sectorChange, sectorSnapshotLabel } from './sectorSnapshot.ts';
import type { LiveSectorIndexItem, LiveSectorRotationResponse } from '../types/trading.ts';

function item(sector: string, changePct: number, relativeToNiftyPct: number | null) {
  return { sector, indexName: sector, changePct, relativeToNiftyPct, available: true } as LiveSectorIndexItem;
}

const snapshot = {
  available: true, status: 'PARTIAL', isMarketLive: true, sessionWindow: 'OPEN',
  lastMarketDateIst: '2026-12-31', nifty50: { available: true, changePct: 2 },
  items: [item('IT', 3, 1), item('Energy', 1, -1), item('Other', 10, null)],
} as LiveSectorRotationResponse;

test('compares only sectors with a measured Nifty spread when ranking against Nifty', () => {
  const ranked = rankSectorSnapshot(snapshot);
  assert.equal(ranked.relative, true);
  assert.deepEqual(ranked.rising.map(row => row.sector), ['IT']);
  assert.deepEqual(ranked.falling.map(row => row.sector), ['Energy']);
  assert.equal(sectorSnapshotLabel(snapshot), 'Live · partial coverage');
});

test('missing Nifty uses sector change throughout and cannot turn a gain into a decliner', () => {
  const ranked = rankSectorSnapshot({ ...snapshot, nifty50: { ...snapshot.nifty50, available: false, changePct: null } });
  assert.equal(ranked.relative, false);
  assert.deepEqual(ranked.rising.map(row => row.sector), ['Other', 'IT', 'Energy']);
  assert.deepEqual(ranked.falling, []);
  const flat = { ...item('Flat', 0, 0), changePct: null, universeLiveAvgChangePct: 0 };
  assert.equal(sectorChange(flat), 0);
  const zero = rankSectorSnapshot({ ...snapshot, items: [flat] });
  assert.equal(zero.hasReturns, true);
  assert.deepEqual([...zero.rising, ...zero.falling], []);
});

test('marks closing and missing data explicitly and filters undated snapshots', () => {
  assert.equal(sectorSnapshotLabel({ ...snapshot, isMarketLive: false, sessionWindow: 'WEEKEND' }), 'Last close · partial coverage');
  assert.equal(rankSectorSnapshot({ ...snapshot, lastMarketDateIst: null }).hasReturns, false);
  assert.equal(sectorSnapshotLabel({ ...snapshot, available: false }), 'Data unavailable');
});
