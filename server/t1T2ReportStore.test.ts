import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { DailyBhavRow } from '../src/types/trading.ts';
import { reviewSnapshotQuarantines, shouldEvaluateT1T2Snapshot } from './t1T2ReportStore.ts';

describe('T1/T2 snapshot persistence safety', () => {
  it('removes only entries with as-of discontinuity evidence and preserves entries when history is missing', () => {
    const entry = { symbol: 'TEST' } as never;
    const safeEntry = { symbol: 'SAFE' } as never;
    const store = {
      quarantineReviewed: undefined as true | undefined,
      updatedAtUtc: '',
      snapshotsByDate: {
        '2026-12-22': [entry],
        '2026-12-23': [entry],
        '2026-12-24': [entry, safeEntry],
      },
    };
    const testHistory = [
      { date: '2026-12-22', close: 100, prevClose: 100 },
      { date: '2026-12-23', close: 10, prevClose: 100 },
      { date: '2026-12-24', close: 11, prevClose: 10 },
    ] as DailyBhavRow[];
    assert.equal(reviewSnapshotQuarantines(store, (symbol) => symbol === 'TEST' ? testHistory : []), true);
    assert.deepEqual(store.snapshotsByDate, {
      '2026-12-22': [entry],
      '2026-12-23': [],
      '2026-12-24': [safeEntry],
    });
    assert.equal(store.quarantineReviewed, undefined);

    assert.equal(reviewSnapshotQuarantines(store, (symbol) => symbol === 'TEST'
      ? testHistory
      : [{ date: '2026-12-24', close: 50, prevClose: 50 } as DailyBhavRow]), true);
    assert.deepEqual(store.snapshotsByDate['2026-12-24'], [safeEntry]);
    assert.equal(store.quarantineReviewed, true);
    assert.equal(reviewSnapshotQuarantines(store, () => assert.fail('already reviewed')), false);
  });

  it('does not create a new snapshot while recent Bhavcopy history is incomplete', () => {
    assert.equal(
      shouldEvaluateT1T2Snapshot({
        recentHistoryComplete: false,
        existingSnapshot: undefined,
        isLatestDate: true,
      }),
      false
    );
  });

  it('does not overwrite an existing non-empty snapshot while history is incomplete', () => {
    assert.equal(
      shouldEvaluateT1T2Snapshot({
        recentHistoryComplete: false,
        existingSnapshot: [{ symbol: 'ABC', swingTier: 'TIER_1_READY', closePrice: 100 } as never],
        isLatestDate: true,
      }),
      false
    );
  });

  it('backfills missing dates once recent history is complete', () => {
    assert.equal(
      shouldEvaluateT1T2Snapshot({
        recentHistoryComplete: true,
        existingSnapshot: undefined,
        isLatestDate: false,
      }),
      true
    );
  });

  it('re-evaluates an empty snapshot and the latest session after data is complete', () => {
    assert.equal(
      shouldEvaluateT1T2Snapshot({
        recentHistoryComplete: true,
        existingSnapshot: [],
        isLatestDate: false,
      }),
      true
    );
    assert.equal(
      shouldEvaluateT1T2Snapshot({
        recentHistoryComplete: true,
        existingSnapshot: [{ symbol: 'ABC', swingTier: 'TIER_1_READY', closePrice: 100 } as never],
        isLatestDate: true,
      }),
      true
    );
  });

  it('preserves a non-empty historical snapshot when it is not the latest date', () => {
    assert.equal(
      shouldEvaluateT1T2Snapshot({
        recentHistoryComplete: true,
        existingSnapshot: [{ symbol: 'ABC', swingTier: 'TIER_1_READY', closePrice: 100 } as never],
        isLatestDate: false,
      }),
      false
    );
  });
});
