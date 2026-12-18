import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  mergeSevenMetricsWithOfficialPreservation,
  selectOfficialMetricOverrides,
} from './fundamentalMetricMerge.ts';
import type { FundamentalMetricEvidence, SevenMetricKey } from '../src/types/trading.ts';

const evidence = (source: string): FundamentalMetricEvidence => ({
  period: '2026-09-30',
  periodType: 'QUARTERLY',
  source,
  sourceUrl: source === 'NSE XBRL'
    ? 'https://nsearchives.nseindia.in/corporate/xbrl/filing.xml'
    : source === 'BSE Official Filing'
      ? 'https://www.bseindia.com/xml-data/corpfiling/AttachLive/test.pdf'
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

  it('preserves existing NSE XBRL and BSE Official Filing metricEvidence when Screener.in (Secondary) merges afterward', () => {
    const merged = mergeSevenMetricsWithOfficialPreservation({
      existingValues: {
        revenueGrowthPct: 21,
        profitGrowthPct: 25,
        roePct: 19,
        rocePct: 22,
        debtToEquity: 0.15,
        interestCoverage: 14,
        operatingCashFlowInr: 1.5e9,
      },
      existingEvidence: {
        revenueGrowthPct: evidence('NSE XBRL'),
        profitGrowthPct: evidence('NSE XBRL'),
        roePct: evidence('BSE Official Filing'),
        rocePct: evidence('Screener.in (Secondary)'),
        debtToEquity: evidence('NSE XBRL'),
        interestCoverage: evidence('NSE XBRL'),
        operatingCashFlowInr: evidence('BSE Official Filing'),
      },
      incomingValues: {
        revenueGrowthPct: 18,
        profitGrowthPct: 20,
        roePct: 17,
        rocePct: 24,
        debtToEquity: 0.25,
        interestCoverage: 10,
        operatingCashFlowInr: 1.2e9,
      },
      incomingEvidence: {
        revenueGrowthPct: evidence('Screener.in (Secondary)'),
        profitGrowthPct: evidence('Screener.in (Secondary)'),
        roePct: evidence('Screener.in (Secondary)'),
        rocePct: evidence('Screener.in (Secondary)'),
        debtToEquity: evidence('Screener.in (Secondary)'),
        interestCoverage: evidence('Screener.in (Secondary)'),
        operatingCashFlowInr: evidence('Screener.in (Secondary)'),
      },
    });

    assert.equal(merged.values.revenueGrowthPct, 21);
    assert.equal(merged.metricEvidence?.revenueGrowthPct?.source, 'NSE XBRL');
    assert.equal(merged.values.roePct, 19);
    assert.equal(merged.metricEvidence?.roePct?.source, 'BSE Official Filing');
    assert.equal(merged.values.operatingCashFlowInr, 1.5e9);
    assert.equal(merged.metricEvidence?.operatingCashFlowInr?.source, 'BSE Official Filing');
    // Secondary metric updates cleanly when no official filing existed previously
    assert.equal(merged.values.rocePct, 24);
    assert.equal(merged.metricEvidence?.rocePct?.source, 'Screener.in (Secondary)');
  });
});

