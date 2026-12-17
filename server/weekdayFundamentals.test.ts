import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FundamentalProfile, XbrlFiling } from '../src/types/trading.ts';
import { needsFundamentalRefresh, selectWeekdayTargets } from './weekdayFundamentals.ts';

function complete(): FundamentalProfile {
  return {
    fundamentalFreshness: 'LATEST', coverage: 'COMPLETE', reportingBasis: 'CONSOLIDATED',
    lastUpdatedUtc: '2026-11-01T00:00:00Z',
    quarterlyHistory: ['2025-12-31','2026-03-31','2026-06-30','2026-09-30'].map(period =>
      ({ period, eps: 0, netProfitCr: -2, basis: 'CONSOLIDATED' })),
    checks: ['revenueGrowthPct','profitGrowthPct','roePct','rocePct','debtToEquity','interestCoverage','operatingCashFlowInr']
      .map(key => ({ key, status: 'FAIL' })),
  } as FundamentalProfile;
}

test('a measured failure is complete; missing evidence, gaps and a revised filing require refresh', () => {
  const f = complete();
  assert.equal(needsFundamentalRefresh(f, []), false);
  assert.equal(needsFundamentalRefresh(f, [{financialPeriodEnd:'2026-09-30',publicationDate:'2026-11-02'} as XbrlFiling]), true);
  f.checks[1].status = 'BLOCKED';
  assert.equal(needsFundamentalRefresh(f, []), true);
  f.checks[1].status = 'PASS';
  f.quarterlyHistory![2].period = '2026-03-31';
  assert.equal(needsFundamentalRefresh(f, []), true);
});

test('deduplicates overlapping shortlists, skips same session attempts and progresses through backlog', () => {
  assert.deepEqual(selectWeekdayTargets(['A','B'],['B','C','D'], s => s !== 'D',
    { A:'2026-12-15', B:'2026-12-16' },'2026-12-16',2), ['C','A']);
  assert.deepEqual(selectWeekdayTargets(['A','B'],['B','C'], () => true, {},'2026-12-16',2), ['A','B']);
});
