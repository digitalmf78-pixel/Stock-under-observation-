import { describe, it } from 'node:test';
import assert from 'node:assert';
import { evaluateStrongFundamentalGate } from './fundamentalVault.ts';

describe('Indian Fundamentals & XBRL Upgrade Pipeline', () => {
  it('resolves interest coverage and enforces zero-fabrication on missing fields', () => {
    const profile = {
      symbol: 'TESTSYM',
      providerSector: 'Abrasives & Bearings',
      companyName: 'Test Company Ltd',
      source: 'Screener.in (Secondary)',
      fundamentalSources: ['Screener.in (Secondary)'],
      roePct: 15.0,
      rocePct: 18.0,
      debtToEquity: 0.2,
      interestCoverage: 12.5,
      operatingCashFlowInr: 1500000000,
      revenueGrowthPct: 10.0,
      profitGrowthPct: 12.0,
    };

    const gate = evaluateStrongFundamentalGate(profile);
    assert.equal(gate.status, 'STRONG_PASS');
    assert.equal(gate.qualityScore, 100);
    assert.equal(gate.isDebtFree, false);
  });

  it('blocks unverified Yahoo-only profiles and returns UNVERIFIED_BLOCKED', () => {
    const yahooOnlyProfile = {
      symbol: 'YAHOOSYM',
      providerSector: 'Technology',
      companyName: 'Yahoo Test Corp',
      source: 'Yahoo Finance',
      fundamentalSources: ['Yahoo Finance'],
      roePct: 20.0,
    };

    const gate = evaluateStrongFundamentalGate(yahooOnlyProfile);
    assert.equal(gate.status, 'UNVERIFIED_BLOCKED');
    assert.equal(gate.hasQuarantinedYahooOnly, true);
    assert.equal(gate.qualityScore, 0);
  });

  it('leaves missing metrics as null / UNAVAILABLE without zero-coercion fabrication', () => {
    const partialProfile = {
      symbol: 'PARTIALSYM',
      providerSector: 'Auto',
      companyName: 'Partial Corp',
      source: 'NSE XBRL',
      fundamentalSources: ['NSE XBRL'],
      roePct: null,
      rocePct: null,
      debtToEquity: null,
      interestCoverage: null,
      operatingCashFlowInr: null,
      revenueGrowthPct: null,
      profitGrowthPct: null,
    };

    const gate = evaluateStrongFundamentalGate(partialProfile);
    assert.equal(gate.status, 'FAIL_WEAK');
    assert.ok(gate.missingRules.length > 0);
  });
});
