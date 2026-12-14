import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { selectOfficialMetricOverrides } from './fundamentalMetricMerge.ts';
import type { FundamentalMetricEvidence, SevenMetricKey } from '../src/types/trading.ts';

const evidence = (source: string): FundamentalMetricEvidence => ({
  period: '2026-09-30',
  periodType: 'QUARTERLY',
  source,
  sourceUrl: source === 'NSE XBRL'
    ? 'https://nsearchives.nseindia.in/corporate/xbrl/filing.xml'
    : 'https://www.screener.in/company/TEST/',
  ...(source === 'NSE XBRL' ? { filingReference: 'TEST Original Consolidated Un-Audited' } : {}),
  units: '%',
  basis: 'CONSOLIDATED',
  calculationBasis: 'Verified source calculation',
});

describe('official fundamental metric merge selection', () => {
  it('promotes only per-metric PASS/FAIL checks and never BLOCKED secondary values', () => {
    const payload = {
      revenueGrowthPct: 18,
      profitGrowthPct: 12,
      roePct: 14,
      rocePct: 16,
      debtToEquity: 0.4,
      interestCoverage: 4,
      operatingCashFlowInr: 9000000,
      metricEvidence: {
        revenueGrowthPct: evidence('NSE XBRL'),
        profitGrowthPct: evidence('Screener.in (Secondary)'),
        roePct: evidence('NSE XBRL'),
        debtToEquity: evidence('NSE XBRL'),
      } as Partial<Record<SevenMetricKey, FundamentalMetricEvidence>>,
    };
    const result = selectOfficialMetricOverrides(payload, [
      { key: 'revenueGrowthPct', status: 'PASS' },
      { key: 'profitGrowthPct', status: 'BLOCKED' },
      { key: 'roePct', status: 'FAIL' },
      { key: 'debtToEquity', status: 'PASS' },
      { key: 'rocePct', status: 'BLOCKED' },
    ]);

    assert.deepEqual(result.values, {
      revenueGrowthPct: 18,
      roePct: 14,
      debtToEquity: 0.4,
    });
    assert.equal(result.evidence.revenueGrowthPct?.source, 'NSE XBRL');
    assert.equal(result.evidence.profitGrowthPct, undefined);
    assert.equal(result.evidence.rocePct, undefined);
  });

  it('does not promote a metric without a numeric value and evidence record', () => {
    const payload = {
      revenueGrowthPct: null,
      profitGrowthPct: 12,
      roePct: null,
      rocePct: null,
      debtToEquity: null,
      interestCoverage: null,
      operatingCashFlowInr: null,
      metricEvidence: {},
    };
    const result = selectOfficialMetricOverrides(payload, [
      { key: 'revenueGrowthPct', status: 'PASS' },
      { key: 'profitGrowthPct', status: 'PASS' },
    ]);
    assert.deepEqual(result.values, {});
    assert.deepEqual(result.evidence, {});
  });
});
