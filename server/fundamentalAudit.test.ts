import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  classifyFundamentalFreshness,
  DEFAULT_MAX_DATA_AGE_DAYS,
  resolveMaxDataAgeDays,
} from './fundamentalAudit.ts';

describe('Fundamental Audit Freshness Classification (aligned with fundamental_thresholds.json max_data_age_days)', () => {
  it('reads max_data_age_days = 548 from fundamental_thresholds.json and aligns STALE threshold strictly to 548 days', () => {
    const thresholdsPath = path.join(
      process.cwd(),
      'data',
      'inputs',
      'fundamental_thresholds.json'
    );
    const thresholds = JSON.parse(fs.readFileSync(thresholdsPath, 'utf-8')) as {
      max_data_age_days: number;
    };
    assert.equal(thresholds.max_data_age_days, 548);
    assert.equal(resolveMaxDataAgeDays(thresholds.max_data_age_days), 548);

    // <= 90 days -> LATEST
    const latest = classifyFundamentalFreshness({
      ageDays: 90,
      maxDataAgeDays: thresholds.max_data_age_days,
      bestPeriod: '2026-09-30',
      sourcesLabel: 'Screener.in',
    });
    assert.equal(latest.fundamentalFreshness, 'LATEST');

    // 181..548 days -> OLD_3M (must NOT be STALE while within max_data_age_days = 548)
    for (const withinMaxAge of [91, 180, 181, 365, 548]) {
      const res = classifyFundamentalFreshness({
        ageDays: withinMaxAge,
        maxDataAgeDays: thresholds.max_data_age_days,
        bestPeriod: '2025-09-30',
        sourcesLabel: 'Screener.in',
      });
      assert.equal(
        res.fundamentalFreshness,
        'OLD_3M',
        `Expected ${withinMaxAge}d to be OLD_3M within ${thresholds.max_data_age_days}d limit`
      );
      assert.ok(res.fundamentalRemark.includes('91–548d'));
    }

    // > 548 days -> STALE
    const stale = classifyFundamentalFreshness({
      ageDays: 549,
      maxDataAgeDays: thresholds.max_data_age_days,
      bestPeriod: '2025-03-31',
      sourcesLabel: 'Screener.in',
    });
    assert.equal(stale.fundamentalFreshness, 'STALE');
    assert.ok(stale.fundamentalRemark.includes('>548d'));
  });

  it('honors custom max_data_age_days overrides and handles missing/null period dates cleanly', () => {
    const custom180 = classifyFundamentalFreshness({
      ageDays: 181,
      maxDataAgeDays: 180,
      bestPeriod: '2026-03-31',
      sourcesLabel: 'BSE Official',
    });
    assert.equal(custom180.fundamentalFreshness, 'STALE');
    assert.ok(custom180.fundamentalRemark.includes('>180d'));

    const missingDate = classifyFundamentalFreshness({
      ageDays: null,
      maxDataAgeDays: DEFAULT_MAX_DATA_AGE_DAYS,
      sourcesLabel: 'None',
    });
    assert.equal(missingDate.fundamentalFreshness, 'STALE');
    assert.equal(missingDate.fundamentalAgeDays, null);
  });
});

describe('Tier 1-3 Fundamental Deep Audit Scope & 7-Metric Data Validation', async () => {
  const { nsePipeline } = await import('./nsePipeline.ts');

  it('runs Fundamental Deep Audit strictly on Tier 1, Tier 2, and Tier 3 stocks (never Main Board-wide)', { timeout: 60000 }, () => {
    const overview = nsePipeline.getOverview();
    const tieredExpected =
      overview.funnel.tier1ReadyCount +
      overview.funnel.tier2AccumulationCount +
      overview.funnel.tier3RvolWatchCount;

    assert.ok(tieredExpected > 0, 'Expected at least 1 tiered swing stock');
    assert.ok(
      tieredExpected < overview.funnel.universeMainboard,
      'Tiered watchlist must be strictly smaller than Main Board universe'
    );

    // 1. Overview Fundamental Audit breakdown must equal Tier 1+2+3 count
    assert.equal(overview.fundamentalAudit.totalStocks, tieredExpected);
    const freshnessSum =
      overview.fundamentalAudit.latestCount +
      overview.fundamentalAudit.old3mCount +
      overview.fundamentalAudit.staleCount +
      overview.fundamentalAudit.notAvailableCount;
    assert.equal(freshnessSum, tieredExpected);

    // 2. queryFundamentalAudit must strictly contain only Tier 1/2/3 stocks
    const tieredScreener = nsePipeline.queryScreener({ swingTier: 'ANY_SWING', limit: 5000 });
    const tieredSymbolSet = new Set(tieredScreener.rows.map((r) => r.symbol));
    assert.equal(tieredSymbolSet.size, tieredExpected);

    const auditQuery = nsePipeline.queryFundamentalAudit({ limit: 5000 });
    assert.equal(auditQuery.counts.nseMapped, tieredExpected);
    assert.equal(auditQuery.total, tieredExpected);
    for (const entry of auditQuery.rows) {
      assert.ok(
        tieredSymbolSet.has(entry.symbol),
        `Non-tiered stock ${entry.symbol} leaked into queryFundamentalAudit`
      );
    }

    // 3. Collection target pools must never return swingTier === NONE stocks
    for (const scope of ['ALL', 'MISSING_OR_OLD', 'NOT_AVAILABLE', 'LIQUID'] as const) {
      const targets = nsePipeline.getAuditCollectionTargets(scope);
      for (const sym of targets) {
        assert.ok(
          tieredSymbolSet.has(sym),
          `Non-tiered stock ${sym} leaked into getAuditCollectionTargets(${scope})`
        );
      }
    }
    for (const sym of nsePipeline.getMissingFundamentalCandidates(500)) {
      assert.ok(
        tieredSymbolSet.has(sym),
        `Non-tiered stock ${sym} leaked into getMissingFundamentalCandidates`
      );
    }
  });

  it('rejects corrupted Moneycontrol clone rows and keeps 7 metrics finite and accurately checked', async () => {
    // Previously 104 unrelated stocks in fundamental_free_source_cache.csv received identical
    // fabricated Moneycontrol ratios (rocePct=40.99, interestCoverage=21686.25).
    for (const sym of ['ARIS', 'CEATLTD', 'BORORENEW', 'ADOR', 'AUROPHARMA']) {
      const detail = nsePipeline.getStockDetail(sym);
      const f = detail?.fundamentals;
      if (!f) continue;
      const isFabricatedClone =
        f.rocePct === 40.99 &&
        f.roePct === 37.41 &&
        f.interestCoverage === 21686.25 &&
        f.revenueGrowthPct === 59.53;
      assert.equal(
        isFabricatedClone,
        false,
        `${sym} must not carry corrupted Moneycontrol cloned ratios`
      );
      for (const chk of f.checks) {
        if (chk.value !== null) {
          assert.ok(Number.isFinite(chk.value), `${sym}.${chk.key} must be finite or null`);
        }
        if (chk.key === 'debtToEquity' && chk.value !== null) {
          assert.ok(chk.value >= 0, `${sym}.debtToEquity must be non-negative`);
        }
      }
    }

    // Negative finite interestCoverage must be preserved as FAIL (never dropped to MISSING)
    const { verifyFundamentalIntegrity } = await import('./services/fundamentalService.ts');
    const negPayload = {
      symbol: 'TESTNEG',
      asOfDate: '2026-11-29',
      source: 'NSE XBRL',
      sourceUrl: '',
      sources: ['NSE XBRL'],
      reportingBasis: 'STANDALONE' as const,
      financialPeriodEnd: '2026-03-31',
      bseFilingVerified: true,
      bseQuoteMapped: true,
      companyName: 'Test Neg IC',
      providerSector: 'Infra',
      marketCapInr: 1000e7,
      freeFloatMcapInr: null,
      enterpriseValueInr: null,
      currentPrice: 100,
      trailingPE: 15,
      bookValuePerShare: 50,
      priceToBook: 2,
      dividendYieldPct: 1,
      roePct: 15,
      rocePct: 18,
      revenueGrowthPct: 20,
      profitGrowthPct: 15,
      debtToEquity: 1.5,
      interestCoverage: -1.5,
      operatingCashFlowInr: 50e7,
      freeCashFlowInr: 20e7,
      sharesOutstanding: 10e6,
      evToEbitda: 10,
      epsCurr: 10,
      epsPrev: 8,
      epsCurrPeriod: '2026-03-31',
      epsPrevPeriod: '2025-03-31',
      epsTtmCurr: 10,
      epsTtmPrev: 8,
      promoterHoldingPct: 50,
      fiiHoldingPct: 10,
      diiHoldingPct: 10,
      publicHoldingPct: 30,
      shareholdingQuarters: [],
      annualYears: [],
      fetchedAtUtc: '2026-11-29T00:00:00Z',
    };
    const negReport = verifyFundamentalIntegrity(negPayload);
    const icCheck = negReport.metricChecks.find((c: { key: string }) => c.key === 'interestCoverage');
    assert.equal(icCheck?.status, 'FAIL');
    assert.equal(negReport.financialStatus, 'FAIL');
  });

  it('enforces isSymbolEligibleForFundamentalAudit allowlist across fetcher helpers (Tier 1-3 pass, NONE blocked)', async () => {
    const { saveSymbolFundamentalsToCache, refreshFundamentalsBatch } = await import(
      './liveFetcher.ts'
    );
    const eligibleSet = nsePipeline.getEligibleAuditSymbolSet();
    const allRows = nsePipeline.getAllScreenerRows();
    const firstEligible = allRows.find((r) => eligibleSet.has(r.symbol));
    const firstNonTiered = allRows.find((r) => r.swingTier === 'NONE');

    assert.ok(firstEligible, 'Expected at least one eligible tiered symbol');
    assert.ok(firstNonTiered, 'Expected at least one NONE non-tiered symbol');

    assert.equal(nsePipeline.isSymbolEligibleForFundamentalAudit(firstEligible.symbol), true);
    assert.equal(nsePipeline.isSymbolEligibleForFundamentalAudit(firstNonTiered.symbol), false);
    assert.equal(nsePipeline.isSymbolEligibleForFundamentalAudit('NONEXISTENT_SYM_XYZ'), false);

    const saveRejected = await saveSymbolFundamentalsToCache(
      firstNonTiered.symbol,
      undefined,
      false,
      { isEligible: (s) => nsePipeline.isSymbolEligibleForFundamentalAudit(s) }
    );
    assert.ok(saveRejected.error?.includes('Tier 1, Tier 2, or Tier 3'));

    const batchRes = await refreshFundamentalsBatch(
      [firstNonTiered.symbol],
      undefined,
      false,
      { isEligible: (s) => nsePipeline.isSymbolEligibleForFundamentalAudit(s) }
    );
    assert.deepEqual(batchRes.succeeded, []);
    assert.equal(batchRes.failed.length, 1);
    assert.equal(batchRes.failed[0].symbol, firstNonTiered.symbol);
  });
});

describe('Fundamental Source Provenance & Seven-Metric Evidence Audit', async () => {
  const { verifyFundamentalIntegrity } = await import('./services/fundamentalService.ts');

  it('handles BSE quote-only records as unverified/blocked for fundamentals', () => {
    const payload = {
      symbol: 'TESTQ',
      asOfDate: '2026-11-29',
      source: 'BSE Live Quote',
      sourceUrl: '',
      sources: ['BSE Live Quote'],
      reportingBasis: 'STANDALONE' as const,
      financialPeriodEnd: '2026-03-31',
      companyName: 'Test Quote Only',
      providerSector: 'IT',
      marketCapInr: 1000e7,
      freeFloatMcapInr: null,
      enterpriseValueInr: null,
      currentPrice: 500,
      trailingPE: 20,
      bookValuePerShare: 50,
      priceToBook: 10,
      dividendYieldPct: 1,
      roePct: 15,
      rocePct: 18,
      revenueGrowthPct: 20,
      profitGrowthPct: 15,
      debtToEquity: 0.2,
      interestCoverage: 5,
      operatingCashFlowInr: 100e7,
      freeCashFlowInr: 80e7,
      sharesOutstanding: 20e6,
      evToEbitda: 12,
      epsCurr: 25,
      epsPrev: 20,
      epsCurrPeriod: '2026-03-31',
      epsPrevPeriod: '2025-03-31',
      epsTtmCurr: 25,
      epsTtmPrev: 20,
      promoterHoldingPct: 50,
      fiiHoldingPct: 10,
      diiHoldingPct: 15,
      publicHoldingPct: 25,
      shareholdingQuarters: [],
      annualYears: [],
      fetchedAtUtc: '2026-11-29T00:00:00Z',
    };

    const report = verifyFundamentalIntegrity(payload);
    assert.equal(report.bseFilingVerified, false);
    assert.equal(report.bseQuoteMapped, true);
    assert.equal(report.trustedIndianSource, false);
    assert.equal(report.financialStatus, 'BLOCKED');
    assert.equal(report.availabilityStatus, 'MISSING');
    for (const chk of report.metricChecks) {
      assert.equal(chk.status, 'BLOCKED');
    }
  });

  it('handles BSE filing records with true verification', () => {
    const payload = {
      symbol: 'TESTBSE',
      asOfDate: '2026-11-29',
      source: 'BSE Official Filing',
      sourceUrl: 'https://www.bseindia.com/filing/123',
      sources: ['BSE Official Filing'],
      reportingBasis: 'STANDALONE' as const,
      financialPeriodEnd: '2026-03-31',
      bseFilingVerified: true,
      bseQuoteMapped: true,
      bseFilingPeriod: '2026-03-31',
      bseFilingUrl: 'https://www.bseindia.com/filing/123',
      companyName: 'Test BSE Filing',
      providerSector: 'Banking',
      marketCapInr: 5000e7,
      freeFloatMcapInr: null,
      enterpriseValueInr: null,
      currentPrice: 1000,
      trailingPE: 15,
      bookValuePerShare: 100,
      priceToBook: 10,
      dividendYieldPct: 1.5,
      roePct: 16,
      rocePct: 19,
      revenueGrowthPct: 22,
      profitGrowthPct: 18,
      debtToEquity: 0.4,
      interestCoverage: 6,
      operatingCashFlowInr: 300e7,
      freeCashFlowInr: 200e7,
      sharesOutstanding: 50e6,
      evToEbitda: 10,
      epsCurr: 60,
      epsPrev: 50,
      epsCurrPeriod: '2026-03-31',
      epsPrevPeriod: '2025-03-31',
      epsTtmCurr: 60,
      epsTtmPrev: 50,
      promoterHoldingPct: 55,
      fiiHoldingPct: 15,
      diiHoldingPct: 10,
      publicHoldingPct: 20,
      shareholdingQuarters: [],
      annualYears: [],
      fetchedAtUtc: '2026-11-29T00:00:00Z',
    };

    const report = verifyFundamentalIntegrity(payload);
    assert.equal(report.bseFilingVerified, true);
    assert.equal(report.trustedIndianSource, true);
    assert.equal(report.financialStatus, 'PASS');
    assert.equal(report.availabilityStatus, 'COMPLETE');
    for (const chk of report.metricChecks) {
      assert.equal(chk.status, 'PASS');
      assert.ok(chk.period);
      assert.ok(chk.source);
    }
  });

  it('handles Screener-only records as secondary verified source', () => {
    const payload = {
      symbol: 'TESTSCR',
      asOfDate: '2026-11-29',
      source: 'Screener.in (Secondary)',
      sourceUrl: 'https://www.screener.in/company/TESTSCR/',
      sources: ['Screener.in (Secondary)'],
      reportingBasis: 'CONSOLIDATED' as const,
      financialPeriodEnd: '2026-03-31',
      companyName: 'Test Screener',
      providerSector: 'Pharma',
      marketCapInr: 2000e7,
      freeFloatMcapInr: null,
      enterpriseValueInr: null,
      currentPrice: 400,
      trailingPE: 25,
      bookValuePerShare: 40,
      priceToBook: 10,
      dividendYieldPct: 0.8,
      roePct: 14,
      rocePct: 16,
      revenueGrowthPct: 12,
      profitGrowthPct: 14,
      debtToEquity: 0.5,
      interestCoverage: 4.5,
      operatingCashFlowInr: 150e7,
      freeCashFlowInr: 100e7,
      sharesOutstanding: 50e6,
      evToEbitda: 14,
      epsCurr: 16,
      epsPrev: 14,
      epsCurrPeriod: '2026-03-31',
      epsPrevPeriod: '2025-03-31',
      epsTtmCurr: 16,
      epsTtmPrev: 14,
      promoterHoldingPct: 60,
      fiiHoldingPct: 12,
      diiHoldingPct: 8,
      publicHoldingPct: 20,
      shareholdingQuarters: [],
      annualYears: [],
      fetchedAtUtc: '2026-11-29T00:00:00Z',
    };

    const report = verifyFundamentalIntegrity(payload);
    assert.equal(report.secondarySourceVerified, true);
    assert.equal(report.trustedIndianSource, true);
    assert.equal(report.financialStatus, 'PASS');
    assert.equal(report.availabilityStatus, 'COMPLETE');
  });

  it('handles Yahoo-only records as unverified fundamental source', () => {
    const payload = {
      symbol: 'TESTYAHOO',
      asOfDate: '2026-11-29',
      source: 'Yahoo Finance (Price Only — Unverified)',
      sourceUrl: 'https://finance.yahoo.com/quote/TESTYAHOO',
      sources: ['Yahoo Finance'],
      reportingBasis: 'UNKNOWN' as const,
      financialPeriodEnd: '',
      companyName: 'Test Yahoo',
      providerSector: 'Tech',
      marketCapInr: 500e7,
      freeFloatMcapInr: null,
      enterpriseValueInr: null,
      currentPrice: 100,
      trailingPE: 30,
      bookValuePerShare: 10,
      priceToBook: 10,
      dividendYieldPct: 0,
      roePct: 20,
      rocePct: 22,
      revenueGrowthPct: 25,
      profitGrowthPct: 20,
      debtToEquity: 0.1,
      interestCoverage: 10,
      operatingCashFlowInr: 50e7,
      freeCashFlowInr: 40e7,
      sharesOutstanding: 5e6,
      evToEbitda: 8,
      epsCurr: 3,
      epsPrev: 2.5,
      epsCurrPeriod: '',
      epsPrevPeriod: '',
      epsTtmCurr: 3,
      epsTtmPrev: 2.5,
      promoterHoldingPct: 70,
      fiiHoldingPct: 5,
      diiHoldingPct: 5,
      publicHoldingPct: 20,
      shareholdingQuarters: [],
      annualYears: [],
      fetchedAtUtc: '2026-11-29T00:00:00Z',
    };

    const report = verifyFundamentalIntegrity(payload);
    assert.equal(report.trustedIndianSource, false);
    assert.equal(report.financialStatus, 'BLOCKED');
    assert.equal(report.availabilityStatus, 'MISSING');
    assert.ok(report.anomalies.some((a) => a.includes('Yahoo Finance')));
    for (const chk of report.metricChecks) {
      assert.equal(chk.status, 'BLOCKED');
    }
  });
});


