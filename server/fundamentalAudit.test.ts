import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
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
  const { getCachedBhavcopyDates } = await import('./liveFetcher.ts');
  const { NsePipelineEngine } = await import('./nsePipeline.ts');
  // This deep-audit test calls getOverview(), which can generate and persist signal sessions.
  // Give it a private copy of the repository data so it cannot mutate the checkout or race
  // other tests that read/write the same signal-history files.
  const testRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fundamental-audit-'));
  fs.cpSync(path.join(process.cwd(), 'data'), path.join(testRoot, 'data'), { recursive: true });
  after(() => fs.rmSync(testRoot, { recursive: true, force: true }));
  const testDeliveryDir = path.join(testRoot, 'data', 'cache', 'delivery');
  const cachedDates = getCachedBhavcopyDates(testDeliveryDir);
  const latestCachedIso = cachedDates[cachedDates.length - 1];
  const nsePipeline = new NsePipelineEngine({
    rootDir: testRoot,
    referenceIsoDate: latestCachedIso,
    asOfEodClosed: true,
  });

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

    // 3. Collection target pools prioritize Tier 1-3 first and also include liquid Swing Radar candidates (liquidityPass)
    const eligibleSet = nsePipeline.getEligibleAuditSymbolSet();
    const rowBySym = new Map(nsePipeline.getAllScreenerRows().map((r) => [r.symbol, r]));
    for (const scope of ['ALL', 'MISSING_OR_OLD', 'NOT_AVAILABLE', 'LIQUID'] as const) {
      const targets = nsePipeline.getAuditCollectionTargets(scope);
      let seenNonTiered = false;
      for (const sym of targets) {
        const row = rowBySym.get(sym);
        assert.ok(eligibleSet.has(sym), `Ineligible stock ${sym} leaked into getAuditCollectionTargets(${scope})`);
        assert.ok(
          tieredSymbolSet.has(sym) || Boolean(row?.liquidityPass),
          `Illiquid non-tiered stock ${sym} leaked into getAuditCollectionTargets(${scope})`
        );
        if (tieredSymbolSet.has(sym)) {
          assert.equal(
            seenNonTiered,
            false,
            `Tiered stock ${sym} appeared after non-tiered liquid stock in getAuditCollectionTargets(${scope})`
          );
        } else {
          seenNonTiered = true;
        }
      }
    }
    for (const sym of nsePipeline.getMissingFundamentalCandidates(500)) {
      assert.ok(
        eligibleSet.has(sym),
        `Ineligible stock ${sym} leaked into getMissingFundamentalCandidates`
      );
    }
  });

  it('keeps T1, T2 and combined T1+T2 dashboard counts equal to their screener presets', () => {
    const overview = nsePipeline.getOverview();
    const { funnel } = overview;
    // OverviewView uses these exact tier and liquidity presets with all other filters reset.
    const t1 = nsePipeline.queryScreener({ swingTier: 'TIER_1_READY', liquidity: 'PASS', limit: 5000 });
    const t2 = nsePipeline.queryScreener({ swingTier: 'TIER_2_ACCUMULATION', liquidity: 'PASS', limit: 5000 });
    const combined = nsePipeline.queryScreener({ swingTier: 'T1_T2', liquidity: 'PASS', limit: 5000 });
    assert.equal(t1.total, funnel.sequentialTier1Count);
    assert.equal(t2.total, funnel.sequentialTier2Count);
    assert.equal(t1.total, funnel.tier1ReadyCount);
    assert.equal(t2.total, funnel.tier2AccumulationCount);
    assert.equal(combined.total, t1.total + t2.total);
    assert.equal(combined.total, combined.rows.length);
    assert.equal(t1.latestDate, overview.latestSessionDate);
    assert.equal(t2.latestDate, overview.latestSessionDate);
    assert.equal(combined.latestDate, overview.latestSessionDate);
    const t1Symbols = new Set(t1.rows.map(row => row.symbol));
    const t2Symbols = new Set(t2.rows.map(row => row.symbol));
    assert.equal(t1Symbols.size, t1.total);
    assert.equal(t2Symbols.size, t2.total);
    for (const symbol of t1Symbols) assert.ok(!t2Symbols.has(symbol), symbol + ' appears in both tiers');
    assert.deepEqual(new Set(combined.rows.map(row => row.symbol)), new Set([...t1Symbols, ...t2Symbols]));
    // The total is the full matching universe, not the size of the visible page.
    const firstPage = nsePipeline.queryScreener({ swingTier: 'T1_T2', liquidity: 'PASS', limit: 1 });
    assert.equal(firstPage.total, combined.total);
    assert.equal(firstPage.rows.length, Math.min(1, combined.total));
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

    // Negative finite interestCoverage must be preserved as FAIL (never dropped to MISSING) when official evidence is complete
    const { verifyFundamentalIntegrity } = await import('./services/fundamentalService.ts');
    const negPayload = {
      symbol: 'TESTNEG',
      asOfDate: '2026-11-29',
      source: 'NSE XBRL',
      sourceUrl: 'https://archives.nseindia.com/xbrl/TESTNEG_FY26.xml',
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
      metricEvidence: {
        revenueGrowthPct: {
          period: '2026-03-31',
          periodType: 'QUARTERLY' as const,
          source: 'NSE XBRL',
          sourceUrl: 'https://archives.nseindia.com/xbrl/TESTNEG_Q4.xml',
          filingReference: 'NSE-XBRL-TESTNEG-Q4-2026',
          units: '%',
          basis: 'STANDALONE' as const,
          calculationBasis: 'Q4 FY26 YoY Revenue Growth',
        },
        profitGrowthPct: {
          period: '2026-03-31',
          periodType: 'QUARTERLY' as const,
          source: 'NSE XBRL',
          sourceUrl: 'https://archives.nseindia.com/xbrl/TESTNEG_Q4.xml',
          filingReference: 'NSE-XBRL-TESTNEG-Q4-2026',
          units: '%',
          basis: 'STANDALONE' as const,
          calculationBasis: 'Q4 FY26 YoY Net Profit Growth',
        },
        roePct: {
          period: '2026-03-31',
          periodType: 'ANNUAL' as const,
          source: 'NSE XBRL',
          sourceUrl: 'https://archives.nseindia.com/xbrl/TESTNEG_FY26.xml',
          filingReference: 'NSE-XBRL-TESTNEG-FY26',
          units: '%',
          basis: 'STANDALONE' as const,
          calculationBasis: 'FY26 Return on Equity',
        },
        rocePct: {
          period: '2026-03-31',
          periodType: 'ANNUAL' as const,
          source: 'NSE XBRL',
          sourceUrl: 'https://archives.nseindia.com/xbrl/TESTNEG_FY26.xml',
          filingReference: 'NSE-XBRL-TESTNEG-FY26',
          units: '%',
          basis: 'STANDALONE' as const,
          calculationBasis: 'FY26 Return on Capital Employed',
        },
        debtToEquity: {
          period: '2026-03-31',
          periodType: 'POINT_IN_TIME' as const,
          source: 'NSE XBRL',
          sourceUrl: 'https://archives.nseindia.com/xbrl/TESTNEG_FY26.xml',
          filingReference: 'NSE-XBRL-TESTNEG-FY26',
          units: 'Ratio',
          basis: 'STANDALONE' as const,
          calculationBasis: 'FY26 Total Debt / Shareholders Equity',
        },
        interestCoverage: {
          period: '2026-03-31',
          periodType: 'QUARTERLY' as const,
          source: 'NSE XBRL',
          sourceUrl: 'https://archives.nseindia.com/xbrl/TESTNEG_Q4.xml',
          filingReference: 'NSE-XBRL-TESTNEG-Q4-2026',
          units: 'x',
          basis: 'STANDALONE' as const,
          calculationBasis: 'Q4 FY26 EBIT / Finance Costs (-1.50x)',
        },
        operatingCashFlowInr: {
          period: '2026-03-31',
          periodType: 'ANNUAL' as const,
          source: 'NSE XBRL',
          sourceUrl: 'https://archives.nseindia.com/xbrl/TESTNEG_FY26.xml',
          filingReference: 'NSE-XBRL-TESTNEG-FY26',
          units: 'INR',
          basis: 'STANDALONE' as const,
          calculationBasis: 'FY26 Cash Flow from Operating Activities',
        },
      },
      fetchedAtUtc: '2026-11-29T00:00:00Z',
    };
    const negReport = verifyFundamentalIntegrity(negPayload);
    const icCheck = negReport.metricChecks.find((c: { key: string }) => c.key === 'interestCoverage');
    assert.equal(icCheck?.status, 'FAIL');
    assert.equal(negReport.status, 'VERIFIED');
    assert.equal(negReport.financialStatus, 'FAIL');
  });

  it('expands collection eligibility to Tier 1-3 + liquidityPass while allowing manual Collect Live on any valid NSE/BSE symbol', async () => {
    const { saveSymbolFundamentalsToCache, refreshFundamentalsBatch } = await import(
      './liveFetcher.ts'
    );
    const eligibleSet = nsePipeline.getEligibleAuditSymbolSet();
    const allRows = nsePipeline.getAllScreenerRows();
    const firstEligible = allRows.find((r) => eligibleSet.has(r.symbol));
    const firstLiquidNonTiered = allRows.find((r) => r.swingTier === 'NONE' && r.liquidityPass);
    const firstIlliquidNonTiered = allRows.find((r) => r.swingTier === 'NONE' && !r.liquidityPass);

    assert.ok(firstEligible, 'Expected at least one eligible tiered/liquid symbol');
    assert.ok(firstLiquidNonTiered, 'Expected at least one NONE liquidityPass Swing Radar symbol');
    assert.ok(firstIlliquidNonTiered, 'Expected at least one illiquid NONE non-tiered symbol');

    assert.equal(nsePipeline.isSymbolEligibleForFundamentalAudit(firstEligible.symbol), true);
    assert.equal(nsePipeline.isSymbolEligibleForFundamentalAudit(firstLiquidNonTiered.symbol), true);
    assert.equal(nsePipeline.isSymbolEligibleForFundamentalAudit(firstIlliquidNonTiered.symbol), false);
    assert.equal(nsePipeline.isSymbolEligibleForFundamentalAudit('NONEXISTENT_SYM_XYZ'), false);

    // Manual Collect Live allows any valid NSE/BSE symbol while rejecting unknown symbols
    assert.equal(nsePipeline.isValidCollectableSymbol(firstIlliquidNonTiered.symbol), true);
    assert.equal(nsePipeline.isValidCollectableSymbol('NONEXISTENT_SYM_XYZ'), false);

    const saveRejectedUnknown = await saveSymbolFundamentalsToCache(
      'NONEXISTENT_SYM_XYZ',
      undefined,
      false,
      { isEligible: (s) => nsePipeline.isValidCollectableSymbol(s) }
    );
    assert.ok(saveRejectedUnknown.error?.includes('not eligible'));

    const batchRes = await refreshFundamentalsBatch(
      [firstIlliquidNonTiered.symbol],
      undefined,
      false,
      { isEligible: (s) => nsePipeline.isSymbolEligibleForFundamentalAudit(s) }
    );
    assert.deepEqual(batchRes.succeeded, []);
    assert.equal(batchRes.failed.length, 1);
    assert.equal(batchRes.failed[0].symbol, firstIlliquidNonTiered.symbol);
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

  it('handles BSE filing records only when each metric carries independent official evidence (rejecting global fallbacks)', () => {
    const baseBse = {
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

    // Without per-metric evidence, global bseFilingUrl / financialPeriodEnd must NOT verify the 7 metrics
    const noMetricEvidenceReport = verifyFundamentalIntegrity(baseBse);
    assert.equal(noMetricEvidenceReport.financialStatus, 'BLOCKED');
    assert.equal(noMetricEvidenceReport.availabilityStatus, 'MISSING');
    assert.equal(noMetricEvidenceReport.verifiedFieldsCount, 0);
    assert.ok(noMetricEvidenceReport.metricChecks.every((c) => c.status === 'BLOCKED'));

    const completeBse = {
      ...baseBse,
      metricEvidence: {
        revenueGrowthPct: {
          period: '2026-03-31',
          periodType: 'QUARTERLY' as const,
          source: 'BSE Official Filing',
          sourceUrl: 'https://www.bseindia.com/filing/123',
          filingReference: 'BSE-FILING-123-Q4',
          units: '%',
          basis: 'STANDALONE' as const,
          calculationBasis: 'Q4 FY26 YoY Revenue Growth',
        },
        profitGrowthPct: {
          period: '2026-03-31',
          periodType: 'QUARTERLY' as const,
          source: 'BSE Official Filing',
          sourceUrl: 'https://www.bseindia.com/filing/123',
          filingReference: 'BSE-FILING-123-Q4',
          units: '%',
          basis: 'STANDALONE' as const,
          calculationBasis: 'Q4 FY26 YoY Net Profit Growth',
        },
        roePct: {
          period: '2026-03-31',
          periodType: 'ANNUAL' as const,
          source: 'BSE Official Filing',
          sourceUrl: 'https://www.bseindia.com/filing/123',
          filingReference: 'BSE-FILING-123-AR',
          units: '%',
          basis: 'STANDALONE' as const,
          calculationBasis: 'FY26 Return on Equity',
        },
        rocePct: {
          period: '2026-03-31',
          periodType: 'ANNUAL' as const,
          source: 'BSE Official Filing',
          sourceUrl: 'https://www.bseindia.com/filing/123',
          filingReference: 'BSE-FILING-123-AR',
          units: '%',
          basis: 'STANDALONE' as const,
          calculationBasis: 'FY26 Return on Capital Employed',
        },
        debtToEquity: {
          period: '2026-03-31',
          periodType: 'POINT_IN_TIME' as const,
          source: 'BSE Official Filing',
          sourceUrl: 'https://www.bseindia.com/filing/123',
          filingReference: 'BSE-FILING-123-BS',
          units: 'Ratio',
          basis: 'STANDALONE' as const,
          calculationBasis: 'FY26 Debt / Equity',
        },
        interestCoverage: {
          period: '2026-03-31',
          periodType: 'QUARTERLY' as const,
          source: 'BSE Official Filing',
          sourceUrl: 'https://www.bseindia.com/filing/123',
          filingReference: 'BSE-FILING-123-Q4',
          units: 'x',
          basis: 'STANDALONE' as const,
          calculationBasis: 'Q4 FY26 EBIT / Interest Expense',
        },
        operatingCashFlowInr: {
          period: '2026-03-31',
          periodType: 'ANNUAL' as const,
          source: 'BSE Official Filing',
          sourceUrl: 'https://www.bseindia.com/filing/123',
          filingReference: 'BSE-FILING-123-CF',
          units: 'INR',
          basis: 'STANDALONE' as const,
          calculationBasis: 'FY26 Cash from Operating Activities',
        },
      },
    };

    const report = verifyFundamentalIntegrity(completeBse);
    assert.equal(report.bseFilingVerified, true);
    assert.equal(report.officialSourceVerified, true);
    assert.equal(report.trustedIndianSource, true);
    assert.equal(report.status, 'VERIFIED');
    assert.equal(report.financialStatus, 'PASS');
    assert.equal(report.availabilityStatus, 'COMPLETE');
    for (const chk of report.metricChecks) {
      assert.equal(chk.status, 'PASS');
      assert.ok(chk.period);
      assert.ok(chk.source);
      assert.ok(chk.filingReference);
    }
  });

  it('keeps Screener-only records visible as SECONDARY_ONLY and BLOCKED (never VERIFIED or PASS)', () => {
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
      metricEvidence: {
        revenueGrowthPct: {
          period: '2026-03-31',
          periodType: 'QUARTERLY' as const,
          source: 'Screener.in (Secondary)',
          sourceUrl: 'https://www.screener.in/company/TESTSCR/',
          units: '%',
          basis: 'CONSOLIDATED' as const,
          calculationBasis: 'Screener Q4 YoY Sales Growth',
        },
        roePct: {
          period: '2026-03-31',
          periodType: 'ANNUAL' as const,
          source: 'Screener.in (Secondary)',
          sourceUrl: 'https://www.screener.in/company/TESTSCR/',
          units: '%',
          basis: 'CONSOLIDATED' as const,
          calculationBasis: 'Screener FY26 ROE',
        },
      },
      fetchedAtUtc: '2026-11-29T00:00:00Z',
    };

    const report = verifyFundamentalIntegrity(payload);
    assert.equal(report.secondarySourceVerified, true);
    assert.equal(report.officialSourceVerified, false);
    assert.equal(report.status, 'SECONDARY_ONLY');
    assert.notEqual(report.status, 'VERIFIED');
    assert.equal(report.financialStatus, 'BLOCKED');
    assert.equal(report.availabilityStatus, 'MISSING');
    assert.equal(report.verifiedFieldsCount, 0);
    for (const chk of report.metricChecks) {
      assert.equal(chk.status, 'BLOCKED');
      assert.equal(chk.value, null);
    }
    const rev = report.metricChecks.find((c) => c.key === 'revenueGrowthPct')!;
    assert.equal(rev.source, 'Screener.in (Secondary)');
    assert.equal(rev.secondaryValue, 12);
    assert.ok(rev.formattedValue.includes('Secondary Only'));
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

  it('validates each of the 7 metrics independently across all 9 required evidence fields with zero global fallback', async () => {
    const { auditSevenMetricProfile } = await import('./fundamentalAudit.ts');
    const makeOfficialEv = (filingRef: string) => ({
      period: '2026-03-31',
      periodType: 'ANNUAL' as 'ANNUAL' | 'QUARTERLY' | 'TTM' | 'POINT_IN_TIME' | 'UNKNOWN',
      source: 'NSE XBRL',
      sourceUrl: 'https://archives.nseindia.com/xbrl/STRICT_FY26.xml',
      filingReference: filingRef,
      units: '%',
      basis: 'CONSOLIDATED' as 'CONSOLIDATED' | 'STANDALONE' | 'UNKNOWN',
      calculationBasis: 'FY26 Official XBRL statement',
    });

    const fullInput = {
      revenueGrowthPct: 15,
      profitGrowthPct: 22,
      roePct: 18,
      rocePct: 21,
      debtToEquity: 0.25,
      interestCoverage: 8,
      operatingCashFlowInr: 120e7,
      metricEvidence: {
        revenueGrowthPct: { ...makeOfficialEv('REF-REV'), periodType: 'QUARTERLY' as const },
        profitGrowthPct: { ...makeOfficialEv('REF-PROF'), periodType: 'QUARTERLY' as const },
        roePct: makeOfficialEv('REF-ROE'),
        rocePct: makeOfficialEv('REF-ROCE'),
        debtToEquity: { ...makeOfficialEv('REF-DE'), periodType: 'POINT_IN_TIME' as const, units: 'Ratio' },
        interestCoverage: { ...makeOfficialEv('REF-IC'), periodType: 'QUARTERLY' as const, units: 'x' },
        operatingCashFlowInr: { ...makeOfficialEv('REF-OCF'), units: 'INR' },
      },
    };

    const fullOk = auditSevenMetricProfile(fullInput);
    assert.equal(fullOk.financialStatus, 'PASS');
    assert.equal(fullOk.passCount, 7);
    assert.equal(fullOk.blockedCount, 0);

    // Fail each required dimension independently on roePct while keeping the other 6 valid:
    const faultCases: Array<{ label: string; mutate: () => typeof fullInput }> = [
      {
        label: 'non-finite value',
        mutate: () => ({ ...fullInput, roePct: Number.NaN }),
      },
      {
        label: 'non-official source',
        mutate: () => ({
          ...fullInput,
          metricEvidence: {
            ...fullInput.metricEvidence,
            roePct: { ...fullInput.metricEvidence.roePct, source: 'BSE Live Quote' },
          },
        }),
      },
      {
        label: 'invalid/Screener sourceUrl',
        mutate: () => ({
          ...fullInput,
          metricEvidence: {
            ...fullInput.metricEvidence,
            roePct: {
              ...fullInput.metricEvidence.roePct,
              sourceUrl: 'https://www.screener.in/company/FOO/',
            },
          },
        }),
      },
      {
        label: 'missing filingReference',
        mutate: () => ({
          ...fullInput,
          metricEvidence: {
            ...fullInput.metricEvidence,
            roePct: { ...fullInput.metricEvidence.roePct, filingReference: '' },
          },
        }),
      },
      {
        label: 'missing reporting period',
        mutate: () => ({
          ...fullInput,
          metricEvidence: {
            ...fullInput.metricEvidence,
            roePct: { ...fullInput.metricEvidence.roePct, period: 'Period N/A' },
          },
        }),
      },
      {
        label: 'UNKNOWN periodType',
        mutate: () => ({
          ...fullInput,
          metricEvidence: {
            ...fullInput.metricEvidence,
            roePct: { ...fullInput.metricEvidence.roePct, periodType: 'UNKNOWN' as const },
          },
        }),
      },
      {
        label: 'UNKNOWN basis',
        mutate: () => ({
          ...fullInput,
          metricEvidence: {
            ...fullInput.metricEvidence,
            roePct: { ...fullInput.metricEvidence.roePct, basis: 'UNKNOWN' as const },
          },
        }),
      },
      {
        label: 'missing units',
        mutate: () => ({
          ...fullInput,
          metricEvidence: {
            ...fullInput.metricEvidence,
            roePct: { ...fullInput.metricEvidence.roePct, units: '' },
          },
        }),
      },
      {
        label: 'missing calculationBasis',
        mutate: () => ({
          ...fullInput,
          metricEvidence: {
            ...fullInput.metricEvidence,
            roePct: { ...fullInput.metricEvidence.roePct, calculationBasis: '' },
          },
        }),
      },
    ];

    for (const fc of faultCases) {
      const res = auditSevenMetricProfile(fc.mutate());
      const roe = res.metricChecks.find((c) => c.key === 'roePct')!;
      assert.equal(roe.status, 'BLOCKED', `${fc.label} must BLOCK roePct`);
      assert.equal(roe.value, null, `${fc.label} must null roePct verified value`);
      assert.equal(res.financialStatus, 'BLOCKED', `${fc.label} must BLOCK overall financialStatus`);
      assert.equal(res.passCount, 6, `${fc.label} must leave the other 6 independent metrics PASS`);
      assert.equal(res.blockedCount, 1);
    }

    // One filing on revenueGrowthPct must never verify the remaining 6 metrics
    const singleMetricOnly = auditSevenMetricProfile({
      ...fullInput,
      metricEvidence: {
        revenueGrowthPct: fullInput.metricEvidence.revenueGrowthPct,
      },
    });
    assert.equal(singleMetricOnly.passCount, 1);
    assert.equal(singleMetricOnly.blockedCount, 6);
    assert.equal(singleMetricOnly.financialStatus, 'BLOCKED');
  });
});


