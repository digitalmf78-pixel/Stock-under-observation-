import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import {
  auditAndQuarantineYahooOverrides,
  buildFundamentalVaultSummary,
  evaluateStrongFundamentalGate,
  fetchScreenerBulkScreenSeed,
  isFinancialSectorProfile,
  parseOfficialCalendarDateIso,
  parseScreenerScreenHtml,
  selectLiquidSwingUniverse,
  syncOfficialResultCalendarBatch,
} from './fundamentalVault.ts';
import { loadCatalystCache } from './catalystFetcher.ts';
import { loadIndianFundamentalsCache, saveIndianFundamentalsEntry } from './indianFundamentals.ts';
import { loadLiveFundamentalOverrides, upsertAndSaveFundamentalOverrides } from './liveFetcher.ts';
import type { NseSecurityMasterRecord } from './nseSecurityMaster.ts';
import type { FundamentalProfile, ScreenerRow } from '../src/types/trading.ts';

function makeTmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'vault-phase2-test-'));
}

function makeScreenerRow(overrides: Partial<ScreenerRow> & { symbol: string }): ScreenerRow {
  const base: ScreenerRow = {
    symbol: overrides.symbol,
    companyName: overrides.companyName ?? overrides.symbol,
    series: overrides.series ?? 'EQ',
    latestDate: '2026-04-02',
    closePrice: overrides.closePrice ?? 500,
    prevClose: 494,
    changePct: 1.2,
    volume: 500000,
    turnoverCr: overrides.avgTurnover20DCr ?? 25,
    avgTurnover20DCr: overrides.avgTurnover20DCr === undefined ? 25 : overrides.avgTurnover20DCr,
    delivQty: 290000,
    delivPer: 58,
    avgDeliv5D: 55,
    delivQtyRatio: 1.4,
    delivValueCr: 14.5,
    deliveryCategory: 'A_AND_B',
    deliveryStatus: 'A+B',
    rolling5dGt60Count: 1,
    maxConsecutiveRolling5dGt60: 1,
    dailyGt60Count: 4,
    valid30dSessions: 30,
    consecutiveStreak: 2,
    totalQualifyingSessions: 5,
    firstStreakDate: '2026-03-25',
    rvol: 1.3,
    rvolBand: 'HIGH',
    liquidityTier: 'STRONG',
    liquidityPass: true,
    fundamentalCoverage: 'COMPLETE',
    fundamentalPassCount: 7,
    fundamentalFailCount: 0,
    fundamentalFreshness: 'LATEST',
    fundamentalAgeDays: 5,
    fundamentalRemark: 'Verified',
    fundamentalSources: ['Screener.in (Secondary)'],
    latestFilingDate: '2026-03-31',
    lastUpdatedUtc: '2026-04-02T10:00:00Z',
    providerSector: overrides.providerSector ?? 'Industrials',
    isIpo: false,
    listingDate: '2018-01-01',
    nextEarningsDate: '',
    sessionsCount: 250,
    sma20: 485,
    ema21: 482,
    ema44: 460,
    ema200: 420,
    aboveSma20: true,
    aboveEma21: true,
    aboveEma44: true,
    aboveEma200: true,
    ema21AboveEma44: true,
    ema21Cross44Bullish: false,
    ema21Cross44DaysAgo: null,
    marketCapCr: overrides.marketCapCr ?? 25000,
    marketCapInr: (overrides.marketCapCr ?? 25000) * 1e7,
    marketCapCategory: overrides.marketCapCategory ?? 'LARGE_CAP',
    rsi14: 58,
    atr14: 12,
    atrPct: 2.4,
    suggestedStopLoss: 470,
    suggestedStopPct: 6.0,
    distFrom35dHighPct: 3.5,
    upDownVolRatio10d: 1.5,
    swingTier: overrides.swingTier ?? 'NONE',
    clv: 0.75,
    xbrlFilingCount: 0,
    latestSignalSetup: null,
    latestV8Score: null,
    uTurnPeakPrice: null,
    uTurnTarget: null,
    uTurnDistPct: null,
    uTurnStatus: null,
    uTurnSubsequentCount: 0,
    uTurnBasis: null,
    topTurnTarget: null,
    topTurnDistPct: null,
    topTurnStatus: null,
    isT2tSeries: overrides.isT2tSeries ?? false,
  };
  return { ...base, ...overrides };
}

describe('Phase 2: Strong Fundamental Vault, Bank/NBFC Gate & Official Calendar', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir && fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it('filters liquid NSE EQ stocks (>= ₹3 Cr, >= ₹20) and excludes T2T, BE, ETF, REIT, INVIT & Rights', () => {
    const secMaster = new Map<string, NseSecurityMasterRecord>([
      ['RELIANCE', { symbol: 'RELIANCE', isin: 'INE002A01018', companyName: 'Reliance Industries', instrumentType: 'EQUITY', series: 'EQ' }],
      ['NIFTYBEES', { symbol: 'NIFTYBEES', isin: 'INF204KB14I2', companyName: 'Nippon ETF', instrumentType: 'ETF', series: 'EQ' }],
      ['EMBASSY', { symbol: 'EMBASSY', isin: 'INE041025011', companyName: 'Embassy REIT', instrumentType: 'REIT', series: 'RR' }],
      ['INDIGRID', { symbol: 'INDIGRID', isin: 'INE219X23014', companyName: 'IndiGrid InvIT', instrumentType: 'INVIT', series: 'EQ' }],
    ]);

    const rows = [
      makeScreenerRow({ symbol: 'RELIANCE', avgTurnover20DCr: 1200, closePrice: 2800 }),
      makeScreenerRow({ symbol: 'KPITTECH', avgTurnover20DCr: 140, closePrice: 1350 }),
      makeScreenerRow({ symbol: 'MICROCAP', avgTurnover20DCr: 1.8, closePrice: 120 }),
      makeScreenerRow({ symbol: 'PENNYEQ', avgTurnover20DCr: 15, closePrice: 14 }),
      makeScreenerRow({ symbol: 'T2TSTOCK', avgTurnover20DCr: 22, closePrice: 300, isT2tSeries: true }),
      makeScreenerRow({ symbol: 'BESTOCK', avgTurnover20DCr: 22, closePrice: 300, series: 'BE' }),
      makeScreenerRow({ symbol: 'NIFTYBEES', avgTurnover20DCr: 90, closePrice: 260 }),
      makeScreenerRow({ symbol: 'EMBASSY', avgTurnover20DCr: 45, closePrice: 360 }),
      makeScreenerRow({ symbol: 'INDIGRID', avgTurnover20DCr: 18, closePrice: 140 }),
      makeScreenerRow({ symbol: 'XYZ-RE', avgTurnover20DCr: 30, closePrice: 50 }),
    ];

    const selected = selectLiquidSwingUniverse(rows, {
      minAvgTurnoverCr: 3.0,
      minClosePrice: 20,
      securityMasterBySymbol: secMaster,
    });

    assert.deepEqual(
      selected.map((r) => r.symbol),
      ['RELIANCE', 'KPITTECH']
    );
  });

  it('defaults the Fundamental Vault liquidity universe to >= ₹5 Cr while preserving explicit overrides', () => {
    const rows = [
      makeScreenerRow({ symbol: 'BELOW5', avgTurnover20DCr: 4.9 }),
      makeScreenerRow({ symbol: 'AT5', avgTurnover20DCr: 5 }),
    ];

    assert.deepEqual(
      selectLiquidSwingUniverse(rows).map((row) => row.symbol),
      ['AT5']
    );
    assert.deepEqual(
      selectLiquidSwingUniverse(rows, { minAvgTurnoverCr: 3 }).map((row) => row.symbol),
      ['AT5', 'BELOW5']
    );
  });

  it('exempts Banks & NBFCs from D/E & ROCE while keeping Financial Software strictly Non-Financial', () => {
    assert.equal(
      isFinancialSectorProfile({ symbol: 'HDFCBANK', providerSector: 'Financial Services' }).isFinancial,
      true
    );
    assert.equal(
      isFinancialSectorProfile({
        symbol: 'OFSS',
        providerSector: 'IT - Software',
        companyName: 'Oracle Financial Services Software Limited',
      }).isFinancial,
      false
    );
    assert.equal(
      isFinancialSectorProfile({
        symbol: 'CUSTOMFIN',
        isFinancingFormat: true,
      }).isFinancial,
      true
    );

    const bankGate = evaluateStrongFundamentalGate({
      symbol: 'BAJFINANCE',
      companyName: 'Bajaj Finance Limited',
      providerSector: 'Financial Services',
      isFinancingFormat: true,
      source: 'Screener.in (Secondary)',
      fundamentalSources: ['Screener.in (Secondary)'],
      roePct: 21.4,
      rocePct: 11.2,
      debtToEquity: 4.8,
      interestCoverage: 1.4,
      operatingCashFlowInr: -5000 * 1e7,
      revenueGrowthPct: 24,
      profitGrowthPct: 19,
      trailingPE: 28,
      priceToBook: 5.5,
      promoterPledgePct: 0,
      quarterlyHistory: [
        { period: '2025-06-30', label: 'Jun 2025', salesCr: 15000, operatingProfitCr: 6000, opmPct: 40, netProfitCr: 3900, eps: 63, source: 'Screener.in (Secondary)', basis: 'CONSOLIDATED' },
        { period: '2025-09-30', label: 'Sep 2025', salesCr: 16000, operatingProfitCr: 6300, opmPct: 39, netProfitCr: 4050, eps: 65, source: 'Screener.in (Secondary)', basis: 'CONSOLIDATED' },
        { period: '2025-12-31', label: 'Dec 2025', salesCr: 17000, operatingProfitCr: 6700, opmPct: 39, netProfitCr: 4300, eps: 69, source: 'Screener.in (Secondary)', basis: 'CONSOLIDATED' },
        { period: '2026-03-31', label: 'Mar 2026', salesCr: 18200, operatingProfitCr: 7100, opmPct: 39, netProfitCr: 4600, eps: 74, source: 'Screener.in (Secondary)', basis: 'CONSOLIDATED' },
      ],
    });
    assert.equal(bankGate.sectorType, 'FINANCIAL');
    assert.equal(bankGate.status, 'STRONG_PASS');
    assert.ok(bankGate.exemptedRules.some((r) => r.includes('Debt/Equity')));
    assert.equal(bankGate.profitableQuarters4Q, 4);
  });

  it('evaluates Non-Financial rules strictly (Debt-Free IC exemption, Promoter Pledge risk, Yahoo block)', () => {
    const strongCorp = evaluateStrongFundamentalGate({
      symbol: 'TCS',
      companyName: 'Tata Consultancy Services',
      providerSector: 'IT - Software',
      source: 'Screener.in (Secondary)',
      fundamentalSources: ['Screener.in (Secondary)'],
      roePct: 51,
      rocePct: 64,
      debtToEquity: 0.03,
      interestCoverage: null,
      metricEvidence: {
        interestCoverage: {
          period: '2026-03-31',
          periodType: 'ANNUAL',
          source: 'Screener.in (Secondary)',
          sourceUrl: 'https://www.screener.in/company/TCS/',
          units: 'x',
          basis: 'CONSOLIDATED',
          calculationBasis: 'Debt-free zero interest',
          statusDetail: 'DEBT_FREE',
        },
      },
      operatingCashFlowInr: 44000 * 1e7,
      revenueGrowthPct: 8.5,
      profitGrowthPct: 11.2,
      promoterPledgePct: 0.5,
    });
    assert.equal(strongCorp.sectorType, 'NON_FINANCIAL');
    assert.equal(strongCorp.status, 'STRONG_PASS');
    assert.equal(strongCorp.isDebtFree, true);

    const pledgedCorp = evaluateStrongFundamentalGate({
      symbol: 'PLEDGEDCO',
      providerSector: 'Chemicals',
      source: 'Screener.in (Secondary)',
      fundamentalSources: ['Screener.in (Secondary)'],
      roePct: 18,
      rocePct: 22,
      debtToEquity: 0.4,
      interestCoverage: 6.5,
      operatingCashFlowInr: 300 * 1e7,
      revenueGrowthPct: 14,
      profitGrowthPct: 16,
      promoterPledgePct: 28.4,
    });
    assert.equal(pledgedCorp.status, 'FAIL_WEAK');
    assert.equal(pledgedCorp.pledgeRiskFlag, true);

    const yahooOnly = evaluateStrongFundamentalGate({
      symbol: 'YAHOOCORP',
      source: 'Yahoo Finance',
      fundamentalSources: ['Yahoo Finance'],
      roePct: 25,
      rocePct: 30,
      debtToEquity: 0.2,
    });
    assert.equal(yahooOnly.status, 'UNVERIFIED_BLOCKED');
    assert.equal(yahooOnly.hasQuarantinedYahooOnly, true);
    assert.equal(yahooOnly.qualityScore, 0);
  });

  it('parses Screener screen HTML tables dynamically and seeds missing cache without overwriting deep 4Q data', async () => {
    const tmpDir = makeTmpDir();
    tempDirs.push(tmpDir);

    // Pre-populate TCS with deep 4Q record that MUST NOT be overwritten by shallow bulk seed
    await saveIndianFundamentalsEntry(
      {
        symbol: 'TCS',
        asOfDate: '2026-04-01',
        source: 'Screener.in (Secondary)',
        sourceUrl: 'https://www.screener.in/company/TCS/',
        sources: ['Screener.in (Secondary)'],
        reportingBasis: 'CONSOLIDATED',
        financialPeriodEnd: '2026-03-31',
        companyName: 'Tata Consultancy Services',
        providerSector: 'IT',
        marketCapInr: 1400000 * 1e7,
        freeFloatMcapInr: null,
        enterpriseValueInr: null,
        currentPrice: 3800,
        trailingPE: 28,
        bookValuePerShare: 250,
        priceToBook: 15.2,
        dividendYieldPct: 1.5,
        roePct: 51,
        rocePct: 64,
        revenueGrowthPct: 9,
        profitGrowthPct: 12,
        debtToEquity: 0.04,
        interestCoverage: 45,
        operatingCashFlowInr: 44000 * 1e7,
        freeCashFlowInr: 41000 * 1e7,
        sharesOutstanding: 360 * 1e7,
        evToEbitda: null,
        epsCurr: 35,
        epsPrev: 32,
        epsCurrPeriod: '2026-03-31',
        epsPrevPeriod: '2025-12-31',
        epsTtmCurr: 135,
        epsTtmPrev: 120,
        promoterHoldingPct: 71.7,
        fiiHoldingPct: 12.5,
        diiHoldingPct: 10.8,
        publicHoldingPct: 5.0,
        shareholdingQuarters: [],
        annualYears: [
          {
            asOfDate: '2026-03-31',
            revenue: 250000 * 1e7,
            grossProfit: null,
            netIncome: 48000 * 1e7,
            ebit: 61000 * 1e7,
            interestExpense: 700 * 1e7,
            totalAssets: null,
            currentAssets: null,
            currentLiabilities: null,
            equity: 94000 * 1e7,
            totalDebt: 3800 * 1e7,
            ocf: 44000 * 1e7,
            fcf: 41000 * 1e7,
            shares: null,
            dilutedEps: 132,
          },
        ],
        quarterlyHistory: [
          { period: '2026-03-31', label: 'Mar 2026', salesCr: 64000, operatingProfitCr: 16000, opmPct: 25, netProfitCr: 12400, eps: 35, source: 'Screener.in (Secondary)', basis: 'CONSOLIDATED' },
        ],
        fetchedAtUtc: '2026-04-01T10:00:00Z',
      },
      tmpDir
    );

    const mockHtmlPage1 = `
      <html><body>
      <table class="data-table">
        <thead>
          <tr>
            <th>S.No.</th>
            <th>Name</th>
            <th>CMP Rs.</th>
            <th>P/E</th>
            <th>Mar Cap Rs.Cr.</th>
            <th>Div Yld %</th>
            <th>NP Qtr Rs.Cr.</th>
            <th>Qtr Profit Var %</th>
            <th>Sales Qtr Rs.Cr.</th>
            <th>Qtr Sales Var %</th>
            <th>ROCE %</th>
            <th>ROE %</th>
            <th>Debt / Eq</th>
          </tr>
        </thead>
        <tbody>
          <tr data-row-company-id="1">
            <td>1.</td>
            <td><a href="/company/TCS/consolidated/">TCS</a></td>
            <td>3810.00</td><td>27.5</td><td>1400000</td><td>1.5</td><td>12000</td><td>8.0</td><td>64000</td><td>7.0</td><td>59.0</td><td>48.0</td><td>0.05</td>
          </tr>
          <tr data-row-company-id="2">
            <td>2.</td>
            <td><a href="/company/KPITTECH/consolidated/">KPIT Tech</a></td>
            <td>1420.50</td><td>48.2</td><td>39000</td><td>0.6</td><td>210.4</td><td>31.5</td><td>1490.2</td><td>21.8</td><td>34.2</td><td>27.6</td><td>0.12</td>
          </tr>
        </tbody>
      </table>
      </body></html>
    `;

    const parsed = parseScreenerScreenHtml(mockHtmlPage1);
    assert.equal(parsed.rows.length, 2);
    assert.equal(parsed.rows[1].symbol, 'KPITTECH');
    assert.equal(parsed.rows[1].roePct, 27.6);
    assert.equal(parsed.rows[1].rocePct, 34.2);
    assert.equal(parsed.rows[1].debtToEquity, 0.12);
    assert.equal(parsed.rows[1].profitGrowthPct, 31.5);

    const seedRes = await fetchScreenerBulkScreenSeed({
      screenUrls: ['https://www.screener.in/screen/raw/?sort=Market+Capitalization'],
      maxPages: 1,
      targetSymbols: new Set(['TCS', 'KPITTECH']),
      rootDir: tmpDir,
      fetchImpl: async () => new Response(mockHtmlPage1, { status: 200 }),
    });

    assert.equal(seedRes.pagesFetched, 1);
    assert.equal(seedRes.totalRowsParsed, 2);
    assert.equal(seedRes.cacheEnrichedCount, 1); // Only KPITTECH enriched; TCS deep record preserved!

    const cacheAfter = loadIndianFundamentalsCache(tmpDir);
    assert.equal(cacheAfter.TCS.roePct, 51); // Preserved deep value
    assert.equal(cacheAfter.KPITTECH.roePct, 27.6);
    assert.equal(cacheAfter.KPITTECH.rocePct, 34.2);
    assert.equal(cacheAfter.KPITTECH.source, 'Screener.in (Secondary)');
  });

  it('syncs official NSE + BSE result dates and upgrades Yahoo ESTIMATED dates to OFFICIAL', async () => {
    const tmpDir = makeTmpDir();
    tempDirs.push(tmpDir);

    assert.equal(parseOfficialCalendarDateIso('24-Apr-2026'), '2026-04-24');
    assert.equal(parseOfficialCalendarDateIso('18/05/2026'), '2026-05-18');
    assert.equal(parseOfficialCalendarDateIso('2026-04-29T00:00:00Z'), '2026-04-29');

    // Existing override with stale Yahoo ESTIMATED date + leaked ratios
    await upsertAndSaveFundamentalOverrides(
      [
        {
          symbol: 'INFY',
          asOfDate: '2026-04-01',
          source: 'Yahoo Finance',
          sourceUrl: 'https://finance.yahoo.com/quote/INFY.NS',
          financialPeriodEnd: '2025-12-31',
          sources: ['Yahoo Finance'],
          providerSector: 'IT',
          nextEarningsDate: '2026-04-20',
          isEarningsDateEstimate: true,
          resultDateStatus: 'ESTIMATED',
          resultDateSource: 'Yahoo Finance Calendar',
          revenueGrowthPct: 12,
          profitGrowthPct: 15,
          roePct: 31,
          rocePct: 40,
          debtToEquity: 0.1,
          interestCoverage: 25,
          operatingCashFlowInr: 10000 * 1e7,
          freeCashFlowInr: null,
          trailingPE: 24,
          priceToBook: 7,
          marketCapInr: 650000 * 1e7,
          enterpriseValueInr: null,
          dividendYieldPct: null,
          promoterHoldingPct: null,
          epsPrev: null,
          epsCurr: null,
          epsPrevPeriod: '',
          epsCurrPeriod: '',
          epsTtmPrev: null,
          epsTtmCurr: null,
          fetchedAtUtc: '2026-04-01T10:00:00Z',
        },
      ],
      tmpDir
    );

    const syncRes = await syncOfficialResultCalendarBatch({
      refIso: '2026-04-05',
      rootDir: tmpDir,
      clients: {
        nseBoardMeetings: async () => [
          {
            bm_symbol: 'INFY',
            bm_date: '16-Apr-2026',
            bm_purpose: 'To consider and approve audited Financial Results',
            sm_name: 'Infosys Limited',
          },
          {
            bm_symbol: 'IGNOREME',
            bm_date: '19-Apr-2026',
            bm_purpose: 'General AGM & Director Appointment',
          },
        ],
        bseResultCalendar: async () => [
          {
            scripcode: '500180', // HDFCBANK if mapped in data/research/bse_scrip_map.json
            companyname: 'HDFC Bank Limited',
            resultdate: '22-Apr-2026',
          },
        ],
      },
    });

    assert.ok(syncRes.officialDatesMatched >= 1);
    const overridesAfter = loadLiveFundamentalOverrides(tmpDir);
    assert.equal(overridesAfter.INFY.nextEarningsDate, '2026-04-16');
    assert.equal(overridesAfter.INFY.resultDateStatus, 'OFFICIAL');
    assert.equal(overridesAfter.INFY.isEarningsDateEstimate, false);
    assert.equal(overridesAfter.INFY.resultDateSource, 'NSE Board Meeting Calendar');

    const catalystsAfter = loadCatalystCache(false, tmpDir);
    assert.equal(catalystsAfter.bySymbol.INFY.nextResultDate, '2026-04-16');
    assert.equal(catalystsAfter.bySymbol.INFY.resultDateStatus, 'OFFICIAL');

    // Also test quarantining leaked Yahoo numeric ratios while retaining OFFICIAL date
    const qRes = await auditAndQuarantineYahooOverrides({
      applyQuarantine: true,
      rootDir: tmpDir,
    });
    assert.equal(qRes.yahooOnlyCount, 1);
    assert.equal(qRes.quarantinedUpdatedCount, 1);

    const overridesQuarantined = loadLiveFundamentalOverrides(tmpDir);
    assert.equal(overridesQuarantined.INFY.roePct, null);
    assert.equal(overridesQuarantined.INFY.rocePct, null);
    assert.equal(overridesQuarantined.INFY.debtToEquity, null);
    assert.equal(overridesQuarantined.INFY.nextEarningsDate, '2026-04-16');
    assert.equal(overridesQuarantined.INFY.resultDateStatus, 'OFFICIAL');
  });

  it('builds a filterable Vault summary across FINANCIAL and NON_FINANCIAL candidates', () => {
    const tmpDir = makeTmpDir();
    tempDirs.push(tmpDir);

    const rows: ScreenerRow[] = [
      makeScreenerRow({ symbol: 'TCS', avgTurnover20DCr: 850, marketCapCategory: 'LARGE_CAP', providerSector: 'IT' }),
      makeScreenerRow({ symbol: 'HDFCBANK', avgTurnover20DCr: 1400, marketCapCategory: 'LARGE_CAP', providerSector: 'Banking' }),
      makeScreenerRow({ symbol: 'LOWLIQ', avgTurnover20DCr: 1.5, marketCapCategory: 'SMALL_CAP' }),
    ];

    const funds = new Map<string, FundamentalProfile>([
      [
        'TCS',
        {
          symbol: 'TCS',
          asOfDate: '2026-04-02',
          source: 'Screener.in (Secondary)',
          sourceUrl: 'https://www.screener.in/company/TCS/',
          reportingBasis: 'CONSOLIDATED',
          financialPeriodEnd: '2026-03-31',
          publicationDate: '',
          publicationDateStatus: 'UNVERIFIED',
          officialFilingUrl: '',
          officialFilingSource: '',
          bseFilingVerified: false,
          bseQuoteMapped: false,
          periodAlignmentStatus: 'VERIFIED',
          providerSector: 'IT',
          revenueGrowthPct: 9,
          profitGrowthPct: 12,
          roePct: 50,
          rocePct: 62,
          debtToEquity: 0.05,
          interestCoverage: 40,
          operatingCashFlowInr: 42000 * 1e7,
          freeCashFlowInr: 39000 * 1e7,
          earningsQualityStatus: 'GOOD',
          valuationStatus: 'FAIR',
          trailingPE: 27,
          priceToBook: 14,
          marketCapInr: 1350000 * 1e7,
          enterpriseValueInr: null,
          dividendYieldPct: 1.4,
          promoterHoldingPct: 71.7,
          fiiHoldingPct: 12,
          diiHoldingPct: 11,
          mfHoldingPct: 4.2,
          promoterPledgePct: 0,
          publicHoldingPct: 5.3,
          epsPrev: 32,
          epsCurr: 35,
          epsPrevPeriod: '',
          epsCurrPeriod: '',
          epsTtmPrev: null,
          epsTtmCurr: null,
          coverage: 'COMPLETE',
          availabilityStatus: 'COMPLETE',
          financialAuditStatus: 'PASS',
          fundamentalFreshness: 'LATEST',
          fundamentalAgeDays: 2,
          fundamentalRemark: 'Verified',
          fundamentalSources: ['Screener.in (Secondary)'],
          latestFilingDate: '2026-03-31',
          lastUpdatedUtc: '2026-04-02T10:00:00Z',
          checks: [],
          passCount: 7,
          failCount: 0,
          missingCount: 0,
          blockedCount: 0,
        },
      ],
      [
        'HDFCBANK',
        {
          symbol: 'HDFCBANK',
          asOfDate: '2026-04-02',
          source: 'Screener.in (Secondary)',
          sourceUrl: 'https://www.screener.in/company/HDFCBANK/',
          reportingBasis: 'STANDALONE',
          financialPeriodEnd: '2026-03-31',
          publicationDate: '',
          publicationDateStatus: 'UNVERIFIED',
          officialFilingUrl: '',
          officialFilingSource: '',
          bseFilingVerified: false,
          bseQuoteMapped: false,
          periodAlignmentStatus: 'VERIFIED',
          providerSector: 'Banking',
          isFinancingFormat: true,
          revenueGrowthPct: 18,
          profitGrowthPct: 16,
          roePct: 16.5,
          rocePct: 7.4,
          debtToEquity: 6.1,
          interestCoverage: 1.3,
          operatingCashFlowInr: -12000 * 1e7,
          freeCashFlowInr: null,
          earningsQualityStatus: 'GOOD',
          valuationStatus: 'FAIR',
          trailingPE: 18,
          priceToBook: 2.6,
          marketCapInr: 1200000 * 1e7,
          enterpriseValueInr: null,
          dividendYieldPct: 1.1,
          promoterHoldingPct: 0,
          fiiHoldingPct: 48,
          diiHoldingPct: 33,
          mfHoldingPct: 21,
          promoterPledgePct: 0,
          publicHoldingPct: 19,
          epsPrev: 21,
          epsCurr: 24,
          epsPrevPeriod: '',
          epsCurrPeriod: '',
          epsTtmPrev: null,
          epsTtmCurr: null,
          nextEarningsDate: '2026-04-20',
          resultDateStatus: 'OFFICIAL',
          resultDateSource: 'NSE Board Meeting Calendar',
          coverage: 'COMPLETE',
          availabilityStatus: 'COMPLETE',
          financialAuditStatus: 'PASS',
          fundamentalFreshness: 'LATEST',
          fundamentalAgeDays: 2,
          fundamentalRemark: 'Verified',
          fundamentalSources: ['Screener.in (Secondary)'],
          latestFilingDate: '2026-03-31',
          lastUpdatedUtc: '2026-04-02T10:00:00Z',
          checks: [],
          passCount: 5,
          failCount: 0,
          missingCount: 0,
          blockedCount: 2,
        },
      ],
    ]);

    const summary = buildFundamentalVaultSummary({
      screenerRows: rows,
      fundamentalsBySymbol: funds,
      refDateIso: '2026-04-02',
      rootDir: tmpDir,
      minAvgTurnoverCr: 3.0,
    });

    assert.equal(summary.liquidUniverseCount, 2); // LOWLIQ excluded
    assert.equal(summary.strongPassCount, 2);
    assert.equal(summary.financialCount, 1);
    assert.equal(summary.nonFinancialCount, 1);
    assert.equal(summary.officialResultDatesCount, 1);
    assert.equal(summary.rows[0].mfHoldingPct !== undefined, true);
  });

  it('computes ~500-stock Liquid Vault on real Bhavcopy archive while keeping Tier 1-3 Audit strictly scoped', async () => {
    const { getCachedBhavcopyDates } = await import('./liveFetcher.ts');
    const { NsePipelineEngine } = await import('./nsePipeline.ts');
    const cachedDates = getCachedBhavcopyDates();
    const latestIso = cachedDates[cachedDates.length - 1];
    const engine = new NsePipelineEngine({ referenceIsoDate: latestIso, asOfEodClosed: true });
    await engine.ensureLoadedAsync();

    const liquid = engine.getLiquidSwingUniverse();
    assert.ok(liquid.length >= 200 && liquid.length <= 1500, `Expected liquid EQ universe (~400-800), got ${liquid.length}`);
    for (const row of liquid) {
      assert.equal(row.series, 'EQ');
      assert.equal(row.isT2tSeries, false);
      assert.ok((row.avgTurnover20DCr ?? 0) >= 3.0);
    }

    const vault = engine.getFundamentalVaultSummary({ limit: 50 });
    assert.equal(vault.liquidUniverseCount, liquid.length);
    assert.ok(vault.financialCount > 0, 'Expected Bank/NBFC symbols classified as FINANCIAL');
    assert.ok(vault.nonFinancialCount > 0, 'Expected corporate symbols classified as NON_FINANCIAL');
    assert.equal(
      vault.strongPassCount + vault.watchPartialCount + vault.failWeakCount + vault.unverifiedBlockedCount,
      vault.liquidUniverseCount
    );

    const targets = engine.getLiquidSwingVaultTargets({ scope: 'ALL', limit: 15 });
    assert.equal(targets.length, 15);

    // Ensure existing Tier 1-3 Audit gate isolation is completely preserved
    const audit = engine.queryFundamentalAudit({ limit: 5000 });
    const tiered = engine.queryScreener({ swingTier: 'ANY_SWING', limit: 5000 });
    assert.equal(audit.total, tiered.total);
    assert.ok(audit.total <= liquid.length || tiered.total < 2000);
  });
});
