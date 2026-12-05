import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { shouldEvaluateT1T2Snapshot } from './t1T2ReportStore.ts';

describe('T1/T2 snapshot persistence safety', () => {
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
