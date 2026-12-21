import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FundamentalProfile, XbrlFiling } from '../src/types/trading.ts';
import { needsFundamentalRefresh, selectWeekdayTargets } from './weekdayFundamentals.ts';

function complete(periods = ['2025-12-31','2026-03-31','2026-06-30','2026-09-30']): FundamentalProfile {
  return {
    fundamentalFreshness: 'LATEST', coverage: 'COMPLETE', reportingBasis: 'CONSOLIDATED',
    lastUpdatedUtc: '2026-11-01T00:00:00Z',
    quarterlyHistory: periods.map(period => ({
      period, salesCr: 100, operatingProfitCr: 20, opmPct: 20,
      netProfitCr: -2, eps: 0, basis: 'CONSOLIDATED',
    })),
    checks: ['revenueGrowthPct','profitGrowthPct','roePct','rocePct','debtToEquity','interestCoverage','operatingCashFlowInr']
      .map(key => ({ key, status: 'FAIL' })),
  } as FundamentalProfile;
}

test('complete five-metric four-quarter history is current; missing evidence and revised filings require refresh', () => {
  const f = complete();
  assert.equal(needsFundamentalRefresh(f, []), false);
  assert.equal(needsFundamentalRefresh(f, [{financialPeriodEnd:'2026-09-30',publicationDate:'2026-11-02'} as XbrlFiling]), true);
  f.checks[1].status = 'BLOCKED';
  assert.equal(needsFundamentalRefresh(f, []), true);
  f.checks[1].status = 'PASS';
  f.quarterlyHistory![2].period = '2026-03-31';
  assert.equal(needsFundamentalRefresh(f, []), true);
});

test('each missing quarterly metric independently keeps the symbol refresh-eligible', () => {
  for (const key of ['salesCr','operatingProfitCr','opmPct','netProfitCr','eps'] as const) {
    const f = complete();
    f.quarterlyHistory![3][key] = null;
    assert.equal(needsFundamentalRefresh(f, []), true, `missing ${key}`);
  }
});

test('three complete adjacent latest quarters are accepted when no fourth quarter is available', () => {
  const f = complete(['2026-03-31','2026-06-30','2026-09-30']);
  assert.equal(needsFundamentalRefresh(f, []), false);
});

test('three quarters with any missing quarterly metric remain refresh-eligible', () => {
  const f = complete(['2026-03-31','2026-06-30','2026-09-30']);
  f.quarterlyHistory![1].operatingProfitCr = null;
  assert.equal(needsFundamentalRefresh(f, []), true);
});

test('a four-row history with one incomplete quarter is not silently downgraded to three', () => {
  const f = complete();
  f.quarterlyHistory![0].salesCr = null;
  assert.equal(needsFundamentalRefresh(f, []), true);
});

test('deduplicates overlapping shortlists, skips same session attempts and progresses through backlog', () => {
  assert.deepEqual(selectWeekdayTargets(['A','B'],['B','C','D'], s => s !== 'D',
    { A:'2026-12-15', B:'2026-12-16' },'2026-12-16',2), ['C','A']);
  assert.deepEqual(selectWeekdayTargets(['A','B'],['B','C'], () => true, {},'2026-12-16',2), ['A','B']);
});
