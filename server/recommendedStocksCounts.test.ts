import assert from 'node:assert/strict';
import test from 'node:test';
import { summarizeRecommendedStocksCounts } from './swingBotEngine.ts';

test('recommended stock response counts distinguish candidate pool, completed analyses, and displayed strict passes', () => {
  const counts = summarizeRecommendedStocksCounts({
    preScoreCandidateCount: 20,
    successfullyAnalyzedCount: 17,
    returnedPicks: [
      { tier: 'ALL_FILTER_PASS' },
      { tier: 'HIGH_CONFLUENCE_WATCH' },
      { tier: 'ALL_FILTER_PASS' },
      { tier: 'HIGH_CONFLUENCE_WATCH' },
      { tier: 'HIGH_CONFLUENCE_WATCH' },
      { tier: 'ALL_FILTER_PASS' },
      { tier: 'HIGH_CONFLUENCE_WATCH' },
      { tier: 'HIGH_CONFLUENCE_WATCH' },
    ],
  });

  assert.deepEqual(counts, {
    scannedUniverseCount: 20,
    successfullyAnalyzedCount: 17,
    strictPassCount: 3,
  });
});

test('recommended stock response strict-pass count is zero when no picks are returned', () => {
  assert.deepEqual(
    summarizeRecommendedStocksCounts({
      preScoreCandidateCount: 6,
      successfullyAnalyzedCount: 0,
      returnedPicks: [],
    }),
    {
      scannedUniverseCount: 6,
      successfullyAnalyzedCount: 0,
      strictPassCount: 0,
    }
  );
});
