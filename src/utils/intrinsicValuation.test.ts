import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { computeIntrinsicValuationSnapshot } from './intrinsicValuation.ts';
import type { FundamentalProfile } from '../types/trading.ts';

function makeFund(overrides: Partial<FundamentalProfile> = {}): FundamentalProfile {
  return {
    symbol: 'VALTEST',
    asOfDate: '2026-10-20',
    source: 'Screener.in (Secondary)',
    sourceUrl: 'https://www.screener.in/company/VALTEST/',
    reportingBasis: 'CONSOLIDATED',
    financialPeriodEnd: '2026-09-30',
    publicationDate: '2026-10-18',
    publicationDateStatus: 'VERIFIED',
    officialFilingUrl: '',
    officialFilingSource: '',
    periodAlignmentStatus: 'ALIGNED',
    providerSector: 'Capital Goods',
    revenueGrowthPct: 20,
    profitGrowthPct: 14,
    roePct: 18,
    rocePct: 21,
    debtToEquity: 0.15,
    interestCoverage: 10,
    operatingCashFlowInr: 1_200_000_000,
    freeCashFlowInr: 800_000_000,
    earningsQualityStatus: 'HIGH',
    valuationStatus: 'FAIR',
    trailingPE: 20,
    bookValuePerShare: 150,
    priceToBook: 2.0,
    marketCapInr: 30_000_000_000,
    enterpriseValueInr: 30_500_000_000,
    evToEbitda: 12.5,
    sharesOutstanding: 100_000_000,
    dividendYieldPct: 1.0,
    promoterHoldingPct: 60,
    fiiHoldingPct: 15,
    diiHoldingPct: 12,
    publicHoldingPct: 13,
    epsPrev: 4.5,
    epsCurr: 5.5,
    epsPrevPeriod: '2026-06-30',
    epsCurrPeriod: '2026-09-30',
    epsTtmPrev: 15,
    epsTtmCurr: 18,
    coverage: 'COMPLETE',
    fundamentalFreshness: 'LATEST',
    fundamentalAgeDays: 20,
    fundamentalRemark: '',
    fundamentalSources: ['Screener.in (Secondary)'],
    latestFilingDate: '2026-10-18',
    lastUpdatedUtc: '2026-10-20T00:00:00Z',
    checks: [],
    passCount: 7,
    failCount: 0,
    missingCount: 0,
    blockedCount: 0,
    ...overrides,
  };
}

describe('computeIntrinsicValuationSnapshot', () => {
  it('computes Graham Number, 5Y DCF, 2Q P/E Fair Value, and Margin of Safety accurately', () => {
    const snap = computeIntrinsicValuationSnapshot({
      closePrice: 220,
      fundamentals: makeFund(),
    });
    assert.equal(snap.bookValuePerShare, 150);
    assert.equal(snap.evToEbitda, 12.5);
    assert.ok(snap.grahamNumber !== null && snap.grahamNumber > 200);
    assert.ok(snap.dcfIntrinsicPerShare !== null && snap.dcfIntrinsicPerShare > 100);
    assert.equal(snap.forwardPeFairValue, 400); // (4.5 + 5.5) * 2 * 20
    assert.ok(snap.intrinsicFairValue !== null);
    assert.ok(snap.marginOfSafetyPct !== null);
    assert.equal(snap.modelBasis, 'Graham Number + 5Y DCF');
  });

  it('returns UNAVAILABLE with zero fabrication when required valuation inputs are null', () => {
    const snap = computeIntrinsicValuationSnapshot({
      closePrice: 220,
      fundamentals: makeFund({
        trailingPE: null,
        bookValuePerShare: null,
        priceToBook: null,
        freeCashFlowInr: null,
        sharesOutstanding: null,
        epsPrev: null,
        epsCurr: null,
        epsTtmCurr: null,
        evToEbitda: null,
        operatingCashFlowInr: null,
      }),
    });
    assert.equal(snap.bookValuePerShare, null);
    assert.equal(snap.grahamNumber, null);
    assert.equal(snap.dcfIntrinsicPerShare, null);
    assert.equal(snap.forwardPeFairValue, null);
    assert.equal(snap.intrinsicFairValue, null);
    assert.equal(snap.marginOfSafetyPct, null);
    assert.equal(snap.valuationStatus, 'UNAVAILABLE');
    assert.equal(snap.modelBasis, 'UNAVAILABLE');
  });
});
