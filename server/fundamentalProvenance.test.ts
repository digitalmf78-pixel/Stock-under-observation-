import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  selectLatestEpsSource,
  type IndianFundamentalsPayload,
} from './indianFundamentals.ts';
import {
  computeYoYPct,
  evaluateProfitGrowth,
  mapScreenerToIndianPayload,
  verifyFundamentalIntegrity,
  type ScreenerFundamentals,
} from './services/fundamentalService.ts';
import {
  isNseTradingDay,
  loadNseTradingCalendar,
  sanitizeLegacyFundamentalOverrides,
  toLiveFundamentalRecord,
} from './liveFetcher.ts';
import { auditSevenMetricProfile } from './fundamentalAudit.ts';
import { NsePipelineEngine } from './nsePipeline.ts';
import { writeNseSecurityMasterTestFixture } from '../tests/helpers/nseSecurityMasterFixture.ts';
import { resolveBotInterestCoverage } from './swingBotEngine.ts';

const CSV_HEADER =
  'SYMBOL, SERIES, DATE1, PREV_CLOSE, OPEN_PRICE, HIGH_PRICE, LOW_PRICE, LAST_PRICE, CLOSE_PRICE, AVG_PRICE, TTL_TRD_QNTY, TURNOVER_LACS, NO_OF_TRADES, DELIV_QTY, DELIV_PER';
const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function isoToBhavDate(iso: string): string {
  const [y, m, d] = iso.split('-');
  return `${d}-${MONTHS_SHORT[Number(m) - 1]}-${y}`;
}

function isoToFilename(iso: string): string {
  const [y, m, d] = iso.split('-');
  return `sec_bhavdata_full_${d}${m}${y}.csv`;
}

function listTradingDaysInRange(startIso: string, endIso: string): string[] {
  const cal = loadNseTradingCalendar(process.cwd());
  const out: string[] = [];
  for (
    let ms = Date.parse(`${startIso}T00:00:00Z`);
    ms <= Date.parse(`${endIso}T00:00:00Z`);
    ms += 86_400_000
  ) {
    const iso = new Date(ms).toISOString().slice(0, 10);
    if (isNseTradingDay(iso, cal)) out.push(iso);
  }
  return out;
}

function createIsolatedFundRoot(params: {
  symbols: string[];
  overrides?: Record<string, Record<string, unknown>>;
  indianCache?: Record<string, Record<string, unknown>>;
  csvRows?: string[];
}): string {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nse-fund-prov-'));
  const inputsDir = path.join(tmpRoot, 'data', 'inputs');
  const researchDir = path.join(tmpRoot, 'data', 'research');
  const deliveryDir = path.join(tmpRoot, 'data', 'cache', 'delivery');
  fs.mkdirSync(inputsDir, { recursive: true });
  fs.mkdirSync(researchDir, { recursive: true });
  fs.mkdirSync(deliveryDir, { recursive: true });

  fs.copyFileSync(
    path.join(process.cwd(), 'data', 'inputs', 'nse_trading_calendar.json'),
    path.join(inputsDir, 'nse_trading_calendar.json')
  );
  fs.copyFileSync(
    path.join(process.cwd(), 'data', 'inputs', 'fundamental_thresholds.json'),
    path.join(inputsDir, 'fundamental_thresholds.json')
  );

  if (params.overrides) {
    fs.writeFileSync(
      path.join(researchDir, 'live_fundamental_overrides.json'),
      JSON.stringify(params.overrides, null, 2),
      'utf-8'
    );
  }
  if (params.indianCache) {
    fs.writeFileSync(
      path.join(researchDir, 'indian_fundamentals_cache.json'),
      JSON.stringify(params.indianCache, null, 2),
      'utf-8'
    );
  }
  if (params.csvRows && params.csvRows.length > 0) {
    fs.writeFileSync(
      path.join(inputsDir, 'fundamental_metrics.csv'),
      [
        'Symbol,AsOfDate,Source,FinancialPeriodEnd,CompanyName,InstrumentType,ProviderSector,RevenueGrowthPct,ProfitGrowthPct,RoePct,RocePct,DebtToEquity,InterestCoverage,OperatingCashFlowINR,MarketCapitalizationINR',
        ...params.csvRows,
      ].join('\n'),
      'utf-8'
    );
  }

  // Write 25 clean trading sessions so symbols build valid liquid Mainboard series rows
  const days = listTradingDaysInRange('2026-09-14', '2026-10-20');
  for (let i = 0; i < days.length; i++) {
    const iso = days[i];
    const bhavDate = isoToBhavDate(iso);
    const lines = [CSV_HEADER];
    for (const sym of params.symbols) {
      const close = 500 + i * 2;
      const prev = close - 2;
      lines.push(
        `${sym}, EQ, ${bhavDate}, ${prev}, ${prev}, ${close + 3}, ${prev - 2}, ${close}, ${close}, ${close}, 600000, 3000, 12000, 360000, 60.00`
      );
    }
    fs.writeFileSync(path.join(deliveryDir, isoToFilename(iso)), lines.join('\n'), 'utf-8');
  }

  writeNseSecurityMasterTestFixture(tmpRoot);
  return tmpRoot;
}

function makeBasePayload(overrides: Partial<IndianFundamentalsPayload>): IndianFundamentalsPayload {
  return {
    symbol: 'TESTCO',
    asOfDate: '2026-10-20',
    source: '',
    sourceUrl: '',
    sources: [],
    reportingBasis: 'CONSOLIDATED',
    financialPeriodEnd: '2026-09-30',
    companyName: 'TestCo Ltd',
    providerSector: 'Capital Goods',
    marketCapInr: 15_000_00_00_000,
    freeFloatMcapInr: null,
    enterpriseValueInr: null,
    currentPrice: 550,
    trailingPE: 22,
    bookValuePerShare: 150,
    priceToBook: 3.67,
    dividendYieldPct: 1.1,
    roePct: 18.5,
    rocePct: 21.2,
    revenueGrowthPct: 16.4,
    profitGrowthPct: 24.0,
    debtToEquity: 0.25,
    interestCoverage: 9.5,
    operatingCashFlowInr: 4_200_000_000,
    freeCashFlowInr: 3_100_000_000,
    sharesOutstanding: null,
    evToEbitda: null,
    epsCurr: 14.2,
    epsPrev: 11.4,
    epsCurrPeriod: '2026-09-30',
    epsPrevPeriod: '2026-06-30',
    epsTtmCurr: 51.0,
    epsTtmPrev: 42.0,
    promoterHoldingPct: 58,
    fiiHoldingPct: 14,
    diiHoldingPct: 12,
    publicHoldingPct: 16,
    shareholdingQuarters: [],
    annualYears: [],
    fetchedAtUtc: '2026-10-20T09:00:00.000Z',
    ...overrides,
  };
}

describe('Fundamental Source Provenance & 7-Metric Evidence Verification', () => {
  it('BSE quote-only records never qualify as BSE Verified and evaluate strictly as BLOCKED', () => {
    const bseQuotePayload = makeBasePayload({
      symbol: 'QUOTEONLY',
      source: 'BSE Live Quote',
      sources: ['BSE Live Quote', 'BSE (.BO)'],
      bseScripCode: '500112',
      bseFilingVerified: false,
      bseQuoteMapped: true,
    });

    const report = verifyFundamentalIntegrity(bseQuotePayload);
    assert.equal(report.bseFilingVerified, false);
    assert.equal(report.bseQuoteMapped, true);
    assert.equal(report.officialSourceVerified, false);
    assert.equal(report.trustedIndianSource, false);
    assert.equal(report.status, 'BLOCKED');
    assert.equal(report.financialStatus, 'BLOCKED');
    assert.equal(report.availabilityStatus, 'MISSING');
    assert.equal(report.verifiedFieldsCount, 0);
    assert.equal(report.totalCoreFields, 7);
    assert.ok(
      report.metricChecks.every((c) => c.status === 'BLOCKED' && c.value === null),
      'All 7 metric checks must be BLOCKED for BSE quote-only records'
    );

    const root = createIsolatedFundRoot({
      symbols: ['QUOTEONLY'],
      overrides: {
        QUOTEONLY: {
          symbol: 'QUOTEONLY',
          asOfDate: '2026-10-20',
          source: 'BSE (.BO)',
          sources: ['BSE (.BO)', 'BSE Live Quote'],
          companyName: 'Quote Only Ltd',
          instrumentType: 'EQUITY',
          providerSector: 'Industrials',
          bseScripCode: '500112',
          revenueGrowthPct: 22,
          profitGrowthPct: 25,
          roePct: 20,
          rocePct: 22,
          debtToEquity: 0.2,
          interestCoverage: 12,
          operatingCashFlowInr: 1e9,
        },
      },
    });
    const engine = new NsePipelineEngine({
      rootDir: root,
      referenceIsoDate: '2026-10-20',
      asOfEodClosed: true,
      minRows: 1,
      minSessions: 20,
    });
    const detail = engine.getStockDetail('QUOTEONLY');
    assert.ok(detail);
    assert.equal(detail.summary.bseFilingVerified, false);
    assert.equal(detail.summary.bseQuoteMapped, true);
    assert.equal(detail.summary.fundamentalVerified, false);
    assert.equal(detail.fundamentals?.financialAuditStatus, 'BLOCKED');
    assert.equal(detail.fundamentals?.passCount, 0);
    assert.equal(detail.fundamentals?.blockedCount, 7);
    assert.ok(detail.fundamentals?.checks.every((c) => c.status === 'BLOCKED'));
    const audit = engine.queryFundamentalAudit({ limit: 50 });
    const entry = audit.rows.find((r) => r.symbol === 'QUOTEONLY');
    if (entry) {
      assert.equal(entry.bseFilingVerified, false);
      assert.equal(entry.bseQuoteMapped, true);
      assert.equal(entry.bseMapped, false);
      assert.equal(entry.financialAuditStatus, 'BLOCKED');
    }
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('BSE Official Filing records require real filing evidence, verify all 7 metrics, and never fabricate URLs', () => {
    const filingPayload = makeBasePayload({
      symbol: 'BSEFILED',
      source: 'BSE Official Filing',
      sourceUrl: 'https://www.bseindia.com/stock-share-price/bsefiled/bsefiled/500999/financials-results/',
      sources: ['BSE Official Filing'],
      reportingBasis: 'CONSOLIDATED',
      bseScripCode: '500999',
      bseFilingVerified: true,
      bseQuoteMapped: true,
      bseFilingPeriod: '2026-09-30',
      metricEvidence: {
        revenueGrowthPct: {
          period: '2026-09-30',
          periodType: 'QUARTERLY',
          source: 'BSE Official Filing',
          sourceUrl: 'https://www.bseindia.com/stock-share-price/bsefiled/bsefiled/500999/financials-results/',
          filingReference: 'BSE TabResults_New · Scrip 500999 · 2026-09-30',
          units: '%',
          basis: 'CONSOLIDATED',
          calculationBasis: 'YoY Quarterly Revenue from BSE filing',
        },
        profitGrowthPct: {
          period: '2026-09-30',
          periodType: 'QUARTERLY',
          source: 'BSE Official Filing',
          sourceUrl: 'https://www.bseindia.com/stock-share-price/bsefiled/bsefiled/500999/financials-results/',
          filingReference: 'BSE TabResults_New · Scrip 500999 · 2026-09-30',
          units: '%',
          basis: 'CONSOLIDATED',
          calculationBasis: 'YoY Quarterly Net Profit from BSE filing',
        },
        roePct: {
          period: '2026-03-31',
          periodType: 'ANNUAL',
          source: 'BSE Official Filing',
          sourceUrl: 'https://www.bseindia.com/stock-share-price/bsefiled/bsefiled/500999/financials-results/',
          filingReference: 'BSE AR · Scrip 500999 · 2026-03-31',
          units: '%',
          basis: 'CONSOLIDATED',
          calculationBasis: 'FY26 Return on Equity',
        },
        rocePct: {
          period: '2026-03-31',
          periodType: 'ANNUAL',
          source: 'BSE Official Filing',
          sourceUrl: 'https://www.bseindia.com/stock-share-price/bsefiled/bsefiled/500999/financials-results/',
          filingReference: 'BSE AR · Scrip 500999 · 2026-03-31',
          units: '%',
          basis: 'CONSOLIDATED',
          calculationBasis: 'FY26 Return on Capital Employed',
        },
        debtToEquity: {
          period: '2026-09-30',
          periodType: 'POINT_IN_TIME',
          source: 'BSE Official Filing',
          sourceUrl: 'https://www.bseindia.com/stock-share-price/bsefiled/bsefiled/500999/financials-results/',
          filingReference: 'BSE BS · Scrip 500999 · 2026-09-30',
          units: 'Ratio',
          basis: 'CONSOLIDATED',
          calculationBasis: 'Sep-2026 Debt / Equity',
        },
        interestCoverage: {
          period: '2026-09-30',
          periodType: 'QUARTERLY',
          source: 'BSE Official Filing',
          sourceUrl: 'https://www.bseindia.com/stock-share-price/bsefiled/bsefiled/500999/financials-results/',
          filingReference: 'BSE TabResults_New · Scrip 500999 · 2026-09-30',
          units: 'x',
          basis: 'CONSOLIDATED',
          calculationBasis: 'Q2 FY27 EBIT / Interest Expense',
        },
        operatingCashFlowInr: {
          period: '2026-03-31',
          periodType: 'ANNUAL',
          source: 'BSE Official Filing',
          sourceUrl: 'https://www.bseindia.com/stock-share-price/bsefiled/bsefiled/500999/financials-results/',
          filingReference: 'BSE CF · Scrip 500999 · 2026-03-31',
          units: 'INR',
          basis: 'CONSOLIDATED',
          calculationBasis: 'FY26 Cash Flow from Operations',
        },
      },
    });

    const report = verifyFundamentalIntegrity(filingPayload);
    assert.equal(report.bseFilingVerified, true);
    assert.equal(report.bseQuoteMapped, true);
    assert.equal(report.officialSourceVerified, true);
    assert.equal(report.status, 'VERIFIED');
    assert.equal(report.availabilityStatus, 'COMPLETE');
    assert.equal(report.financialStatus, 'PASS');
    assert.equal(report.reportingBasis, 'CONSOLIDATED');
    assert.equal(report.verifiedFieldsCount, 7);
    assert.ok(report.metricChecks.every((c) => c.status === 'PASS'));
    assert.ok(!report.metricChecks.some((c) => c.sourceUrl.includes('/x/x/')));
    assert.equal(report.metricChecks[0].period, '2026-09-30');
    assert.equal(report.metricChecks[0].periodType, 'QUARTERLY');
    assert.equal(report.metricChecks[2].period, '2026-03-31');
    assert.equal(report.metricChecks[2].periodType, 'ANNUAL');

    const root = createIsolatedFundRoot({
      symbols: ['BSEFILED'],
      overrides: {
        BSEFILED: filingPayload as unknown as Record<string, unknown>,
      },
    });
    const engine = new NsePipelineEngine({
      rootDir: root,
      referenceIsoDate: '2026-10-20',
      asOfEodClosed: true,
      minRows: 1,
      minSessions: 20,
    });
    const detail = engine.getStockDetail('BSEFILED');
    assert.ok(detail);
    assert.equal(detail.summary.bseFilingVerified, true);
    assert.equal(detail.summary.bseQuoteMapped, true);
    assert.equal(detail.summary.reportingBasis, 'CONSOLIDATED');
    assert.equal(detail.summary.fundamentalVerified, true);
    assert.equal(detail.fundamentals?.financialAuditStatus, 'PASS');
    assert.equal(detail.fundamentals?.passCount, 7);
    assert.equal(detail.fundamentals?.blockedCount, 0);
    assert.ok(!detail.fundamentals?.officialFilingUrl.includes('/x/x/'));
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('Screener-only records label Screener as Secondary, keep per-metric periods distinct, and avoid 999 synthetic values', () => {
    const screenerFixture: ScreenerFundamentals = {
      symbol: 'SCRONLY',
      companyName: 'Screener Only Industries Ltd',
      mode: 'consolidated',
      reportingBasis: 'CONSOLIDATED',
      sourceUrl: 'https://www.screener.in/company/SCRONLY/consolidated/',
      fetchedAtUtc: '2026-10-20T08:00:00.000Z',
      topRatios: {
        marketCapCr: 2500,
        currentPrice: 540,
        high52Week: 600,
        low52Week: 350,
        peRatio: 21,
        bookValue: 180,
        dividendYieldPct: 0.8,
        rocePct: 19.5,
        roePct: 16.2,
        debtToEquity: 0.01,
        faceValue: 10,
      },
      peRatio: 21,
      roePct: 16.2,
      rocePct: 19.5,
      debtToEquity: 0.01,
      quarterlyResults: {
        periods: ['Sep 2025', 'Jun 2026', 'Sep 2026'],
        records: [
          {
            period: 'Sep 2025',
            salesCr: 400,
            expensesCr: 320,
            operatingProfitCr: 80,
            opmPct: 20,
            otherIncomeCr: 5,
            interestCr: 0.01,
            depreciationCr: 10,
            pbtCr: 75,
            taxPct: 25,
            netProfitCr: 56,
            eps: 5.6,
          },
          {
            period: 'Jun 2026',
            salesCr: 460,
            expensesCr: 365,
            operatingProfitCr: 95,
            opmPct: 20.6,
            otherIncomeCr: 4,
            interestCr: 0.01,
            depreciationCr: 11,
            pbtCr: 88,
            taxPct: 25,
            netProfitCr: 66,
            eps: 6.6,
          },
          {
            period: 'Sep 2026',
            salesCr: 480,
            expensesCr: 375,
            operatingProfitCr: 105,
            opmPct: 21.8,
            otherIncomeCr: 5,
            interestCr: 0.01, // near-zero interest -> must NOT fabricate 999
            depreciationCr: 12,
            pbtCr: 98,
            taxPct: 25,
            netProfitCr: 73.5,
            eps: 7.35,
          },
        ],
        rawRows: [],
      },
      balanceSheet: {
        periods: ['Mar 2026', 'Sep 2026'],
        records: [
          {
            period: 'Mar 2026',
            equityCapitalCr: 100,
            reservesCr: 900,
            borrowingsCr: 10,
            otherLiabilitiesCr: 120,
            totalLiabilitiesCr: 1130,
            fixedAssetsCr: 400,
            cwipCr: 20,
            investmentsCr: 50,
            otherAssetsCr: 660,
            totalAssetsCr: 1130,
            debtToEquity: 0.01,
          },
          {
            period: 'Sep 2026',
            equityCapitalCr: 100,
            reservesCr: 950,
            borrowingsCr: 10,
            otherLiabilitiesCr: 110,
            totalLiabilitiesCr: 1170,
            fixedAssetsCr: 410,
            cwipCr: 15,
            investmentsCr: 55,
            otherAssetsCr: 690,
            totalAssetsCr: 1170,
            debtToEquity: 0.01,
          },
        ],
        rawRows: [],
      },
      profitLossRows: [
        { label: 'Sales', valuesByPeriod: { 'Mar 2025': 1500, 'Mar 2026': 1800 }, rawByPeriod: {} },
        { label: 'Operating Profit', valuesByPeriod: { 'Mar 2025': 300, 'Mar 2026': 380 }, rawByPeriod: {} },
        { label: 'Interest', valuesByPeriod: { 'Mar 2025': 0.02, 'Mar 2026': 0.02 }, rawByPeriod: {} },
        { label: 'Depreciation', valuesByPeriod: { 'Mar 2025': 38, 'Mar 2026': 44 }, rawByPeriod: {} },
        { label: 'Profit before tax', valuesByPeriod: { 'Mar 2025': 265, 'Mar 2026': 340 }, rawByPeriod: {} },
        { label: 'Net Profit', valuesByPeriod: { 'Mar 2025': 198, 'Mar 2026': 255 }, rawByPeriod: {} },
      ],
      cashFlowRows: [
        {
          label: 'Cash from Operating Activity',
          valuesByPeriod: { 'Mar 2025': 220, 'Mar 2026': 290 },
          rawByPeriod: {},
        },
        {
          label: 'Fixed Assets Purchased',
          valuesByPeriod: { 'Mar 2025': -40, 'Mar 2026': -50 },
          rawByPeriod: {},
        },
      ],
      ratiosRows: [],
      shareholding: [
        { period: 'Sep 2026', promoterPct: 62, fiiPct: 12, diiPct: 10, publicPct: 16 },
      ],
      pros: [],
      cons: [],
      warnings: [],
    };

    const mapped = mapScreenerToIndianPayload(screenerFixture, {
      symbol: 'SCRONLY',
      exchange: 'BSE',
      bseScripCode: '543210',
      lastPrice: 542,
      open: 538,
      high: 545,
      low: 536,
      previousClose: 537,
      change: 5,
      changePct: 0.93,
      volume: 10000,
      timestamp: '2026-10-20T10:00:00Z',
      source: 'nse-bse-api:BSE',
    });

    assert.ok(mapped.sources.includes('Screener.in (Secondary)'));
    assert.ok(mapped.sources.includes('BSE Live Quote'));
    assert.equal(mapped.bseFilingVerified, false);
    assert.equal(mapped.bseQuoteMapped, true);
    assert.equal(mapped.reportingBasis, 'CONSOLIDATED');
    // Zero-interest must stay null rather than fabricated 999
    assert.equal(mapped.interestCoverage, null);

    const report = verifyFundamentalIntegrity(mapped);
    assert.equal(report.officialSourceVerified, false);
    assert.equal(report.secondarySourceVerified, true);
    assert.equal(report.bseFilingVerified, false);
    assert.equal(report.bseQuoteMapped, true);
    // Screener-only records stay SECONDARY_ONLY + BLOCKED and never promote to VERIFIED or PASS
    assert.notEqual(report.status, 'VERIFIED');
    assert.equal(report.status, 'SECONDARY_ONLY');
    assert.equal(report.availabilityStatus, 'MISSING');
    assert.equal(report.financialStatus, 'BLOCKED');
    assert.equal(report.verifiedFieldsCount, 0);

    const rev = report.metricChecks.find((c) => c.key === 'revenueGrowthPct')!;
    const roe = report.metricChecks.find((c) => c.key === 'roePct')!;
    const de = report.metricChecks.find((c) => c.key === 'debtToEquity')!;
    const ic = report.metricChecks.find((c) => c.key === 'interestCoverage')!;
    const ocf = report.metricChecks.find((c) => c.key === 'operatingCashFlowInr')!;

    assert.equal(rev.status, 'BLOCKED');
    assert.equal(rev.value, null);
    assert.equal(rev.secondaryValue, 20);
    assert.ok(rev.formattedValue.includes('Secondary Only'));
    assert.equal(rev.period, '2026-09-30');
    assert.equal(rev.periodType, 'QUARTERLY');
    assert.equal(rev.source, 'Screener.in (Secondary)');
    assert.equal(rev.basis, 'CONSOLIDATED');
    assert.equal(roe.status, 'BLOCKED');
    assert.equal(roe.period, '2026-03-31');
    assert.equal(roe.periodType, 'ANNUAL');
    assert.equal(de.status, 'BLOCKED');
    assert.equal(de.period, '2026-09-30');
    assert.equal(de.periodType, 'POINT_IN_TIME');
    assert.equal(ocf.status, 'BLOCKED');
    assert.equal(ocf.period, '2026-03-31');
    assert.equal(ocf.periodType, 'ANNUAL');
    assert.equal(ocf.units, 'INR');
    assert.equal(ic.status, 'BLOCKED');
    assert.equal(ic.value, null);
  });

  it('Yahoo-only records are never treated as verified fundamentals while preserving entity metadata', () => {
    const yahooPayload = makeBasePayload({
      symbol: 'YFONLY',
      source: 'Yahoo Finance via yfinance',
      sourceUrl: 'https://finance.yahoo.com/quote/YFONLY.NS',
      sources: ['YFinance (.NS)'],
    });

    const report = verifyFundamentalIntegrity(yahooPayload);
    assert.equal(report.trustedIndianSource, false);
    assert.equal(report.officialSourceVerified, false);
    assert.equal(report.secondarySourceVerified, false);
    assert.equal(report.status, 'BLOCKED');
    assert.equal(report.financialStatus, 'BLOCKED');
    assert.equal(report.availabilityStatus, 'MISSING');
    assert.equal(report.verifiedFieldsCount, 0);
    assert.ok(report.anomalies.some((a) => /Yahoo Finance/i.test(a)));
    assert.ok(report.metricChecks.every((c) => c.status === 'BLOCKED' && c.value === null));

    const root = createIsolatedFundRoot({
      symbols: ['YFONLY'],
      csvRows: [
        'YFONLY,2026-10-15,Yahoo Finance via yfinance,2026-09-30,Yahoo Price Only Corp,EQUITY,IT Services,25.0,30.0,22.0,26.0,0.1,999,5000000000,120000000000',
      ],
      overrides: {
        YFONLY: {
          symbol: 'YFONLY',
          asOfDate: '2026-10-18',
          source: 'YFinance (.NS)',
          sourceUrl: 'https://finance.yahoo.com/quote/YFONLY.NS',
          sources: ['YFinance (.NS)'],
          companyName: 'Yahoo Price Only Corp',
          instrumentType: 'EQUITY',
          providerSector: 'IT Services',
          revenueGrowthPct: 25,
          profitGrowthPct: 30,
          roePct: 22,
          rocePct: 26,
          debtToEquity: 0,
          interestCoverage: 999,
          operatingCashFlowInr: 5e9,
        },
      },
    });
    const engine = new NsePipelineEngine({
      rootDir: root,
      referenceIsoDate: '2026-10-20',
      asOfEodClosed: true,
      minRows: 1,
      minSessions: 20,
    });
    const detail = engine.getStockDetail('YFONLY');
    assert.ok(detail, 'Entity must remain in Main Board universe with EQUITY metadata preserved');
    assert.equal(detail.summary.companyName, 'Yahoo Price Only Corp');
    assert.equal(detail.summary.fundamentalVerified, false);
    assert.equal(detail.summary.fundamentalFreshness, 'NOT_AVAILABLE');
    assert.equal(detail.fundamentals?.availabilityStatus, 'MISSING');
    assert.equal(detail.fundamentals?.financialAuditStatus, 'BLOCKED');
    assert.equal(detail.fundamentals?.passCount, 0);
    assert.equal(detail.fundamentals?.blockedCount, 7);
    assert.equal(detail.fundamentals?.interestCoverage, null);
    assert.ok(detail.fundamentals?.checks.every((c) => c.status === 'BLOCKED' && c.value === null));
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('prevents silent merging of CONSOLIDATED and STANDALONE payloads across caches', () => {
    const root = createIsolatedFundRoot({
      symbols: ['BASISTEST'],
      overrides: {
        BASISTEST: {
          symbol: 'BASISTEST',
          asOfDate: '2026-10-18',
          source: 'NSE XBRL',
          sources: ['NSE XBRL'],
          reportingBasis: 'STANDALONE',
          financialPeriodEnd: '2026-06-30',
          companyName: 'Basis Test Corp',
          instrumentType: 'EQUITY',
          providerSector: 'Chemicals',
          revenueGrowthPct: 12,
          profitGrowthPct: 15,
          roePct: 14,
          rocePct: 16,
          debtToEquity: 0.4,
          interestCoverage: 5.5,
          operatingCashFlowInr: 2e9,
        },
      },
      indianCache: {
        BASISTEST: {
          symbol: 'BASISTEST',
          asOfDate: '2026-10-20',
          source: 'NSE XBRL',
          sourceUrl: 'https://archives.nseindia.com/xbrl/BASISTEST_CONSOL.xml',
          sources: ['NSE XBRL'],
          reportingBasis: 'CONSOLIDATED',
          financialPeriodEnd: '2026-09-30',
          companyName: 'Basis Test Corp',
          providerSector: 'Chemicals',
          revenueGrowthPct: 28,
          profitGrowthPct: 35,
          roePct: 24,
          rocePct: null, // missing on consolidated -> must NOT pull standalone 16!
          debtToEquity: 0.15,
          interestCoverage: 11.0,
          operatingCashFlowInr: 5e9,
          metricEvidence: {
            revenueGrowthPct: {
              period: '2026-09-30',
              periodType: 'QUARTERLY',
              source: 'NSE XBRL',
              sourceUrl: 'https://archives.nseindia.com/xbrl/BASISTEST_CONSOL.xml',
              filingReference: 'NSE-XBRL-BASIS-Q2',
              units: '%',
              basis: 'CONSOLIDATED',
              calculationBasis: 'Consolidated Q2 YoY Revenue',
            },
            profitGrowthPct: {
              period: '2026-09-30',
              periodType: 'QUARTERLY',
              source: 'NSE XBRL',
              sourceUrl: 'https://archives.nseindia.com/xbrl/BASISTEST_CONSOL.xml',
              filingReference: 'NSE-XBRL-BASIS-Q2',
              units: '%',
              basis: 'CONSOLIDATED',
              calculationBasis: 'Consolidated Q2 YoY Profit',
            },
            roePct: {
              period: '2026-03-31',
              periodType: 'ANNUAL',
              source: 'NSE XBRL',
              sourceUrl: 'https://archives.nseindia.com/xbrl/BASISTEST_FY26.xml',
              filingReference: 'NSE-XBRL-BASIS-FY26',
              units: '%',
              basis: 'CONSOLIDATED',
              calculationBasis: 'Consolidated FY26 ROE',
            },
            debtToEquity: {
              period: '2026-09-30',
              periodType: 'POINT_IN_TIME',
              source: 'NSE XBRL',
              sourceUrl: 'https://archives.nseindia.com/xbrl/BASISTEST_CONSOL.xml',
              filingReference: 'NSE-XBRL-BASIS-BS',
              units: 'Ratio',
              basis: 'CONSOLIDATED',
              calculationBasis: 'Consolidated Sep-2026 Debt/Equity',
            },
            interestCoverage: {
              period: '2026-09-30',
              periodType: 'QUARTERLY',
              source: 'NSE XBRL',
              sourceUrl: 'https://archives.nseindia.com/xbrl/BASISTEST_CONSOL.xml',
              filingReference: 'NSE-XBRL-BASIS-Q2',
              units: 'x',
              basis: 'CONSOLIDATED',
              calculationBasis: 'Consolidated Q2 Interest Coverage',
            },
            operatingCashFlowInr: {
              period: '2026-03-31',
              periodType: 'ANNUAL',
              source: 'NSE XBRL',
              sourceUrl: 'https://archives.nseindia.com/xbrl/BASISTEST_FY26.xml',
              filingReference: 'NSE-XBRL-BASIS-FY26',
              units: 'INR',
              basis: 'CONSOLIDATED',
              calculationBasis: 'Consolidated FY26 Operating Cash Flow',
            },
          },
          fetchedAtUtc: '2026-10-20T09:00:00.000Z',
        },
      },
    });
    const engine = new NsePipelineEngine({
      rootDir: root,
      referenceIsoDate: '2026-10-20',
      asOfEodClosed: true,
      minRows: 1,
      minSessions: 20,
    });
    const detail = engine.getStockDetail('BASISTEST');
    assert.ok(detail?.fundamentals);
    assert.equal(detail.fundamentals.reportingBasis, 'CONSOLIDATED');
    assert.equal(detail.fundamentals.revenueGrowthPct, 28);
    assert.equal(detail.fundamentals.rocePct, null, 'Must not silently merge STANDALONE rocePct into CONSOLIDATED payload');
    const roceChk = detail.fundamentals.checks.find((c) => c.key === 'rocePct')!;
    assert.equal(roceChk.status, 'BLOCKED');
    assert.equal(detail.fundamentals.availabilityStatus, 'PARTIAL_DATA');
    assert.equal(detail.fundamentals.financialAuditStatus, 'BLOCKED');
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('never marks Screener-only 7/7 payloads VERIFIED, keeps per-metric evidence independent, and keeps missing/secondary metrics BLOCKED', () => {
    // 1. Negative/zero prior profit and negative-to-negative classification checks
    assert.equal(computeYoYPct(-20, -100), null);
    assert.equal(computeYoYPct(50, -100), null);
    assert.equal(computeYoYPct(50, 0), null);
    const negToNeg = evaluateProfitGrowth(-20, -100);
    assert.equal(negToNeg.pct, null);
    assert.equal(negToNeg.classification, 'LOSS_REDUCTION');
    assert.equal(negToNeg.comparable, false);

    // 2. Complete 7/7 Screener-only payload must NEVER receive VERIFIED or PASS status
    const screenerComplete = makeBasePayload({
      symbol: 'SCRFULL',
      source: 'Screener.in (Secondary)',
      sourceUrl: 'https://www.screener.in/company/SCRFULL/consolidated/',
      sources: ['Screener.in (Secondary)'],
      reportingBasis: 'CONSOLIDATED',
      bseFilingVerified: false,
    });
    const scrReport = verifyFundamentalIntegrity(screenerComplete);
    assert.equal(scrReport.officialSourceVerified, false);
    assert.equal(scrReport.secondarySourceVerified, true);
    assert.equal(scrReport.verifiedFieldsCount, 0);
    assert.equal(scrReport.status, 'SECONDARY_ONLY');
    assert.equal(scrReport.financialStatus, 'BLOCKED');
    assert.notEqual(scrReport.status, 'VERIFIED');
    assert.ok(scrReport.metricChecks.every((c) => c.status === 'BLOCKED' && c.value === null));

    // 3. Mixed NSE XBRL + Screener secondary + missing metric: each of 7 metrics keeps its own provenance; Screener & missing remain BLOCKED
    const mixedOfficial = makeBasePayload({
      symbol: 'MIXEDPROV',
      source: 'NSE XBRL + Screener.in (Secondary)',
      sourceUrl: 'https://www.screener.in/company/MIXEDPROV/',
      officialFilingUrl: 'https://archives.nseindia.com/xbrl/MIXEDPROV_Q2.xml',
      officialFilingSource: 'NSE XBRL',
      sources: ['NSE XBRL', 'Screener.in (Secondary)'],
      reportingBasis: 'STANDALONE',
      rocePct: null, // missing evidence -> must remain BLOCKED without fabricated value/period/URL
      profitGrowthPct: 80, // stale positive value alongside LOSS_REDUCTION classification -> must stay BLOCKED
      profitGrowthClassification: 'LOSS_REDUCTION',
      metricEvidence: {
        revenueGrowthPct: {
          period: '2026-09-30',
          periodType: 'QUARTERLY',
          source: 'NSE XBRL',
          sourceUrl: 'https://archives.nseindia.com/xbrl/MIXEDPROV_Q2.xml',
          filingReference: 'NSE-XBRL-MIXED-Q2',
          units: '%',
          basis: 'STANDALONE',
          calculationBasis: 'NSE XBRL Q2 FY27 YoY Revenue',
        },
        profitGrowthPct: {
          period: '2026-09-30',
          periodType: 'QUARTERLY',
          source: 'NSE XBRL',
          sourceUrl: 'https://archives.nseindia.com/xbrl/MIXEDPROV_Q2.xml',
          filingReference: 'NSE-XBRL-MIXED-Q2',
          units: '%',
          basis: 'STANDALONE',
          calculationBasis: 'Loss Narrowed (-100 Cr to -20 Cr; non-comparable)',
          statusDetail: 'LOSS_REDUCTION',
        },
        roePct: {
          period: '2026-03-31',
          periodType: 'ANNUAL',
          source: 'Screener.in (Secondary)',
          sourceUrl: 'https://www.screener.in/company/MIXEDPROV/',
          units: '%',
          basis: 'STANDALONE',
          calculationBasis: 'Screener FY26 ROE',
        },
        debtToEquity: {
          period: '2026-09-30',
          periodType: 'POINT_IN_TIME',
          source: 'NSE XBRL',
          sourceUrl: 'https://archives.nseindia.com/xbrl/MIXEDPROV_BS.xml',
          filingReference: 'NSE-XBRL-MIXED-BS',
          units: 'Ratio',
          basis: 'STANDALONE',
          calculationBasis: 'Sep-2026 Balance Sheet Borrowings / Equity',
        },
        interestCoverage: {
          period: '2026-09-30',
          periodType: 'QUARTERLY',
          source: 'NSE XBRL',
          sourceUrl: 'https://archives.nseindia.com/xbrl/MIXEDPROV_Q2.xml',
          filingReference: 'NSE-XBRL-MIXED-Q2',
          units: 'x',
          basis: 'STANDALONE',
          calculationBasis: 'Q2 FY27 EBIT / Interest',
        },
        operatingCashFlowInr: {
          period: '2026-03-31',
          periodType: 'ANNUAL',
          source: 'Screener.in (Secondary)',
          sourceUrl: 'https://www.screener.in/company/MIXEDPROV/',
          units: 'INR',
          basis: 'STANDALONE',
          calculationBasis: 'FY26 Cash from Operations',
        },
      },
    });
    const mixedReport = verifyFundamentalIntegrity(mixedOfficial);
    assert.equal(mixedReport.officialSourceVerified, true);
    assert.equal(mixedReport.secondarySourceVerified, true);
    assert.equal(mixedReport.status, 'PARTIAL');
    assert.equal(mixedReport.financialStatus, 'BLOCKED');
    assert.equal(mixedReport.availabilityStatus, 'PARTIAL_DATA');
    assert.equal(mixedReport.verifiedFieldsCount, 3);

    const byKey = new Map(mixedReport.metricChecks.map((c) => [c.key, c]));
    assert.equal(byKey.get('revenueGrowthPct')?.status, 'PASS');
    assert.equal(byKey.get('revenueGrowthPct')?.source, 'NSE XBRL');
    assert.equal(byKey.get('revenueGrowthPct')?.periodType, 'QUARTERLY');
    assert.equal(byKey.get('revenueGrowthPct')?.filingReference, 'NSE-XBRL-MIXED-Q2');
    assert.equal(byKey.get('debtToEquity')?.status, 'PASS');
    assert.equal(byKey.get('debtToEquity')?.periodType, 'POINT_IN_TIME');
    assert.equal(byKey.get('debtToEquity')?.sourceUrl, 'https://archives.nseindia.com/xbrl/MIXEDPROV_BS.xml');
    assert.equal(byKey.get('interestCoverage')?.status, 'PASS');

    // Screener-only metrics in mixed payload stay visible as secondary info AND BLOCKED
    const roeChk = byKey.get('roePct')!;
    assert.equal(roeChk.status, 'BLOCKED');
    assert.equal(roeChk.value, null);
    assert.equal(roeChk.source, 'Screener.in (Secondary)');
    assert.equal(roeChk.periodType, 'ANNUAL');
    assert.equal(roeChk.secondaryValue, mixedOfficial.roePct);

    const ocfChk = byKey.get('operatingCashFlowInr')!;
    assert.equal(ocfChk.status, 'BLOCKED');
    assert.equal(ocfChk.value, null);
    assert.equal(ocfChk.source, 'Screener.in (Secondary)');

    // Missing rocePct must stay BLOCKED without fabricated period/URL/value
    const roceChk = byKey.get('rocePct')!;
    assert.equal(roceChk.status, 'BLOCKED');
    assert.equal(roceChk.value, null);
    assert.equal(roceChk.period, '');
    assert.equal(roceChk.periodType, 'UNKNOWN');
    assert.equal(roceChk.sourceUrl, '');

    // Non-comparable LOSS_REDUCTION must stay BLOCKED with null value even if cached payload had numeric profitGrowthPct
    const pgChk = byKey.get('profitGrowthPct')!;
    assert.equal(pgChk.status, 'BLOCKED');
    assert.equal(pgChk.value, null);
    assert.equal(pgChk.statusDetail, 'LOSS_REDUCTION');

    // Verify NsePipelineEngine matches exact same mixed-source blocking rules
    const mixedRoot = createIsolatedFundRoot({
      symbols: ['MIXEDPROV'],
      overrides: {
        MIXEDPROV: mixedOfficial as unknown as Record<string, unknown>,
      },
    });
    const mixedEngine = new NsePipelineEngine({
      rootDir: mixedRoot,
      referenceIsoDate: '2026-10-20',
      asOfEodClosed: true,
      minRows: 1,
      minSessions: 20,
    });
    const mixedDetail = mixedEngine.getStockDetail('MIXEDPROV');
    assert.ok(mixedDetail?.fundamentals);
    assert.equal(mixedDetail.fundamentals.passCount, 3);
    assert.equal(mixedDetail.fundamentals.blockedCount, 4);
    assert.equal(mixedDetail.fundamentals.financialAuditStatus, 'BLOCKED');
    assert.equal(mixedDetail.fundamentals.availabilityStatus, 'PARTIAL_DATA');
    fs.rmSync(mixedRoot, { recursive: true, force: true });
  });

  it('does not pair a retained stale metric value with newer cache filing evidence', () => {
    const oldUrl = 'https://archives.nseindia.com/xbrl/STALEVALUE_Q1.xml';
    const newUrl = 'https://archives.nseindia.com/xbrl/STALEVALUE_Q2.xml';
    const oldPayload = makeBasePayload({
      symbol: 'STALEVALUE',
      source: 'NSE XBRL',
      sourceUrl: oldUrl,
      sources: ['NSE XBRL'],
      officialFilingSource: 'NSE XBRL',
      reportingBasis: 'CONSOLIDATED',
      financialPeriodEnd: '2026-06-30',
      revenueGrowthPct: 16.4,
      metricEvidence: {
        revenueGrowthPct: {
          period: '2026-06-30',
          periodType: 'QUARTERLY',
          source: 'NSE XBRL',
          sourceUrl: oldUrl,
          filingReference: 'NSE-XBRL-STALEVALUE-Q1',
          units: '%',
          basis: 'CONSOLIDATED',
          calculationBasis: 'Q1 YoY revenue growth',
        },
      },
    });
    const newerCache = makeBasePayload({
      symbol: 'STALEVALUE',
      source: 'NSE XBRL',
      sourceUrl: newUrl,
      sources: ['NSE XBRL'],
      officialFilingSource: 'NSE XBRL',
      reportingBasis: 'CONSOLIDATED',
      financialPeriodEnd: '2026-09-30',
      revenueGrowthPct: null,
      metricEvidence: {
        revenueGrowthPct: {
          period: '2026-09-30',
          periodType: 'QUARTERLY',
          source: 'NSE XBRL',
          sourceUrl: newUrl,
          filingReference: 'NSE-XBRL-STALEVALUE-Q2',
          units: '%',
          basis: 'CONSOLIDATED',
          calculationBasis: 'Q2 YoY revenue growth; value unavailable',
        },
      },
    });
    const root = createIsolatedFundRoot({
      symbols: ['STALEVALUE'],
      overrides: {
        STALEVALUE: oldPayload as unknown as Record<string, unknown>,
      },
      indianCache: {
        STALEVALUE: newerCache as unknown as Record<string, unknown>,
      },
    });
    const engine = new NsePipelineEngine({
      rootDir: root,
      referenceIsoDate: '2026-10-20',
      asOfEodClosed: true,
      minRows: 1,
      minSessions: 20,
    });
    const detail = engine.getStockDetail('STALEVALUE');
    assert.ok(detail?.fundamentals);
    const revenueCheck = detail.fundamentals.checks.find((check) => check.key === 'revenueGrowthPct');
    assert.ok(revenueCheck);
    assert.equal(revenueCheck.status, 'BLOCKED');
    assert.equal(revenueCheck.value, null);
    assert.equal(revenueCheck.period, '2026-09-30');
    assert.equal(revenueCheck.sourceUrl, newUrl);
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('resolveBotInterestCoverage never emits synthetic 999 for zero or missing interest', () => {
    // 1) Zero interest expense + positive EBIT + debt-free -> ratio null with DEBT_FREE status (no 999)
    const debtFree = resolveBotInterestCoverage({
      yr0: { ebit: 120, interestExpense: 0 },
      de0: 0,
    });
    assert.equal(debtFree.interestCoverage, null);
    assert.equal(debtFree.status, 'DEBT_FREE');
    assert.notEqual(debtFree.interestCoverage, 999);

    // 2) Missing interest expense even when D/E is low -> UNAVAILABLE (no synthetic 999)
    const missingInt = resolveBotInterestCoverage({
      yr0: { ebit: 120, interestExpense: null },
      de0: 0.01,
    });
    assert.equal(missingInt.interestCoverage, null);
    assert.equal(missingInt.status, 'UNAVAILABLE');

    // 3) Negative EBIT with positive interest -> computes negative ratio accurately
    const negEbit = resolveBotInterestCoverage({
      yr0: { ebit: -25, interestExpense: 10 },
      de0: 1.2,
    });
    assert.equal(negEbit.interestCoverage, -2.5);
    assert.equal(negEbit.status, 'COMPUTED');

    // 4) Legacy cached 999 on a debt-free stock is sanitized to null / DEBT_FREE
    const sanitizedLegacy = resolveBotInterestCoverage({
      yr0: null,
      de0: 0.0,
      indianFund: { interestCoverage: 999 },
    });
    assert.equal(sanitizedLegacy.interestCoverage, null);
    assert.equal(sanitizedLegacy.status, 'DEBT_FREE');
  });
});



describe('EPS source period consistency', () => {
  it('selects the newest verified reporting period instead of always preferring Screener', () => {
    const selected = selectLatestEpsSource([
      {
        source: 'Screener.in',
        period: '2026-06-30',
        epsCurr: 8.5,
        epsPrev: 7.2,
        epsCurrPeriod: '2026-06-30',
        epsPrevPeriod: '2026-03-31',
      },
      {
        source: 'BSE Official Filing',
        period: '2026-09-30',
        epsCurr: 9.4,
        epsPrev: 8.1,
        epsCurrPeriod: '2026-09-30',
        epsPrevPeriod: '2026-06-30',
      },
      {
        source: 'NSE XBRL',
        period: '2026-03-31',
        epsCurr: 7.8,
        epsPrev: 6.9,
        epsCurrPeriod: '2026-03-31',
        epsPrevPeriod: '2025-12-31',
      },
    ]);

    assert.deepEqual(selected, {
      source: 'BSE Official Filing',
      period: '2026-09-30',
      epsCurr: 9.4,
      epsPrev: 8.1,
      epsCurrPeriod: '2026-09-30',
      epsPrevPeriod: '2026-06-30',
    });
  });

  it('keeps current and prior EPS from the same source and reporting pair', () => {
    const selected = selectLatestEpsSource([
      {
        source: 'Screener.in',
        period: '2026-09-30',
        epsCurr: 10,
        epsPrev: 8,
        epsCurrPeriod: '2026-09-30',
        epsPrevPeriod: '2026-06-30',
      },
      {
        source: 'BSE Official Filing',
        period: '2026-09-30',
        epsCurr: 11,
        epsPrev: 9,
        epsCurrPeriod: '2026-09-30',
        epsPrevPeriod: '2026-06-30',
      },
    ]);

    // Keep both values from the preferred official filing.
    assert.equal(selected?.source, 'BSE Official Filing');
    assert.equal(selected?.epsCurr, 11);
    assert.equal(selected?.epsPrev, 9);
    assert.equal(selected?.epsPrevPeriod, '2026-06-30');
  });

  it('uses official EPS pairs in order, keeping a newer reporting period first', () => {
    const pair = { period: '2026-09-30', epsCurrPeriod: '2026-09-30',
      epsPrevPeriod: '2026-06-30', epsCurr: 8, epsPrev: 5 };
    const scr = { ...pair, source: 'Screener.in' as const };
    const nse = { ...pair, source: 'NSE XBRL' as const, epsCurr: 9 };
    const bse = { ...pair, source: 'BSE Official Filing' as const, epsCurr: 10 };
    assert.deepEqual(selectLatestEpsSource([scr, nse, bse]), bse);
    assert.deepEqual(selectLatestEpsSource([scr, nse, { ...bse, epsCurr: null }]), nse);
    assert.deepEqual(selectLatestEpsSource([scr, { ...nse, epsCurr: null }]), scr);
    assert.deepEqual(selectLatestEpsSource([scr, { ...bse, period: '2026-06-30',
      epsCurrPeriod: '2026-06-30', epsPrevPeriod: '2026-03-31' }]), scr);
  });

  it('ignores invalid period dates and non-finite EPS values', () => {
    const selected = selectLatestEpsSource([
      {
        source: 'Screener.in',
        period: '2026-02-30',
        epsCurr: 99,
        epsPrev: 88,
        epsCurrPeriod: '2026-02-30',
        epsPrevPeriod: '2025-02-28',
      },
      {
        source: 'NSE XBRL',
        period: '2026-09-30',
        epsCurr: Number.NaN,
        epsPrev: 5,
        epsCurrPeriod: '2026-09-30',
        epsPrevPeriod: '2025-09-30',
      },
    ]);

    assert.equal(selected, null);
  });
});


describe('live fundamental override dataset integrity', () => {
  it('does not contain the synthetic TT-45 audit fixture record', () => {
    const overridesPath = path.join(
      process.cwd(),
      'data',
      'research',
      'live_fundamental_overrides.json'
    );
    const overrides = JSON.parse(fs.readFileSync(overridesPath, 'utf8')) as Record<
      string,
      { companyName?: string }
    >;
    assert.equal(Object.prototype.hasOwnProperty.call(overrides, 'TT45TEST'), false);
    assert.equal(
      Object.values(overrides).some((record) => record.companyName === 'Test Co'),
      false
    );
  });
});

describe('P0-1 period/timestamp merge guard, P1-1 extended fields, and UNAVAILABLE vs BLOCKED audit classification', () => {
  it('prevents older indian_fundamentals_cache from overwriting newer live_fundamental_overrides while backfilling missing extended fields', () => {
    const newerOverride = makeBasePayload({
      symbol: 'MERGEGUARD',
      source: 'NSE XBRL',
      sourceUrl: 'https://nsearchives.nseindia.in/corporate/xbrl/MERGEGUARD_Q3.xml',
      officialFilingUrl: 'https://nsearchives.nseindia.in/corporate/xbrl/MERGEGUARD_Q3.xml',
      officialFilingSource: 'NSE XBRL',
      sources: ['NSE XBRL'],
      reportingBasis: 'CONSOLIDATED',
      financialPeriodEnd: '2026-09-30',
      fetchedAtUtc: '2026-11-05T10:00:00.000Z',
      revenueGrowthPct: 31.5,
      roePct: 24.0,
      bookValuePerShare: null,
      mfHoldingPct: 9.4,
      promoterPledgePct: 0.5,
      metricEvidence: {
        revenueGrowthPct: {
          period: '2026-09-30',
          periodType: 'QUARTERLY',
          source: 'NSE XBRL',
          sourceUrl: 'https://nsearchives.nseindia.in/corporate/xbrl/MERGEGUARD_Q3.xml',
          filingReference: 'NSE-XBRL-MG-Q3',
          units: '%',
          basis: 'CONSOLIDATED',
          calculationBasis: 'Q3 FY27 YoY revenue growth',
        },
        roePct: {
          period: '2026-09-30',
          periodType: 'QUARTERLY',
          source: 'NSE XBRL',
          sourceUrl: 'https://nsearchives.nseindia.in/corporate/xbrl/MERGEGUARD_Q3.xml',
          filingReference: 'NSE-XBRL-MG-Q3',
          units: '%',
          basis: 'CONSOLIDATED',
          calculationBasis: 'Q3 FY27 ROE',
        },
      },
    });
    const olderCache = makeBasePayload({
      symbol: 'MERGEGUARD',
      source: 'Screener.in (Secondary)',
      sourceUrl: 'https://www.screener.in/company/MERGEGUARD/consolidated/',
      sources: ['Screener.in (Secondary)'],
      reportingBasis: 'CONSOLIDATED',
      financialPeriodEnd: '2026-06-30',
      fetchedAtUtc: '2026-08-15T10:00:00.000Z',
      revenueGrowthPct: 8.2,
      roePct: 11.0,
      bookValuePerShare: 215.5,
      mfHoldingPct: 7.1,
      promoterPledgePct: 1.2,
      shareholdingQuarters: [
        { period: 'Mar 2026', promoterPct: 54.0, fiiPct: 15.0, diiPct: 18.0, mfPct: 6.8 },
        { period: 'Jun 2026', promoterPct: 54.2, fiiPct: 15.4, diiPct: 18.5, mfPct: 7.1 },
      ],
    });

    const root = createIsolatedFundRoot({
      symbols: ['MERGEGUARD'],
      overrides: {
        MERGEGUARD: toLiveFundamentalRecord(newerOverride) as unknown as Record<string, unknown>,
      },
      indianCache: {
        MERGEGUARD: olderCache as unknown as Record<string, unknown>,
      },
    });

    const engine = new NsePipelineEngine({
      rootDir: root,
      referenceIsoDate: '2026-11-10',
      asOfEodClosed: true,
      minRows: 1,
      minSessions: 20,
    });
    const detail = engine.getStockDetail('MERGEGUARD');
    assert.ok(detail?.fundamentals);
    assert.equal(detail.fundamentals.financialPeriodEnd, '2026-09-30');
    assert.equal(detail.fundamentals.revenueGrowthPct, 31.5);
    assert.equal(detail.fundamentals.roePct, 24.0);
    // Extended fields on newer override remain intact, while missing fields backfill safely
    assert.equal(detail.fundamentals.mfHoldingPct, 9.4);
    assert.equal(detail.fundamentals.promoterPledgePct, 0.5);
    assert.equal(detail.fundamentals.bookValuePerShare, 215.5);
    assert.equal(detail.fundamentals.shareholdingQuarters?.length, 2);
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('preserves extended Screener fields across toLiveFundamentalRecord and mergeLiveOverrides', () => {
    const fullPayload = makeBasePayload({
      symbol: 'EXTFIELDS',
      source: 'Screener.in (Secondary)',
      sourceUrl: 'https://www.screener.in/company/EXTFIELDS/consolidated/',
      sources: ['Screener.in (Secondary)'],
      reportingBasis: 'CONSOLIDATED',
      financialPeriodEnd: '2026-09-30',
      bookValuePerShare: 312.4,
      sharesOutstanding: 45_000_000,
      evToEbitda: 14.8,
      mfHoldingPct: 11.2,
      promoterPledgePct: 0.25,
      fiiHoldingPct: 19.5,
      diiHoldingPct: 22.1,
      publicHoldingPct: 12.4,
      isFinancingFormat: false,
      shareholdingQuarters: [
        { period: 'Jun 2026', promoterPct: 46.0, fiiPct: 19.0, diiPct: 21.5, mfPct: 10.8 },
        { period: 'Sep 2026', promoterPct: 46.0, fiiPct: 19.5, diiPct: 22.1, mfPct: 11.2 },
      ],
    });
    const liveRec = toLiveFundamentalRecord(fullPayload);
    assert.equal(liveRec.bookValuePerShare, 312.4);
    assert.equal(liveRec.mfHoldingPct, 11.2);
    assert.equal(liveRec.promoterPledgePct, 0.25);
    assert.equal(liveRec.sharesOutstanding, 45_000_000);
    assert.equal(liveRec.evToEbitda, 14.8);
    assert.equal(liveRec.shareholdingQuarters?.length, 2);

    const root = createIsolatedFundRoot({
      symbols: ['EXTFIELDS'],
      overrides: {
        EXTFIELDS: liveRec as unknown as Record<string, unknown>,
      },
    });
    const engine = new NsePipelineEngine({
      rootDir: root,
      referenceIsoDate: '2026-10-20',
      asOfEodClosed: true,
      minRows: 1,
      minSessions: 20,
    });
    const detail = engine.getStockDetail('EXTFIELDS');
    assert.ok(detail?.fundamentals);
    assert.equal(detail.fundamentals.bookValuePerShare, 312.4);
    assert.equal(detail.fundamentals.mfHoldingPct, 11.2);
    assert.equal(detail.fundamentals.promoterPledgePct, 0.25);
    assert.equal(detail.fundamentals.evToEbitda, 14.8);
    assert.equal(detail.fundamentals.shareholdingQuarters?.length, 2);
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('distinguishes UNAVAILABLE vs SECONDARY_ONLY vs BLOCKED in auditSevenMetricProfile', () => {
    const audit = auditSevenMetricProfile({
      revenueGrowthPct: 22,
      profitGrowthPct: null,
      roePct: 18,
      rocePct: null,
      debtToEquity: 0.2,
      interestCoverage: null,
      operatingCashFlowInr: null,
      metricEvidence: {
        revenueGrowthPct: {
          period: '2026-09-30',
          periodType: 'QUARTERLY',
          source: 'NSE XBRL',
          sourceUrl: 'https://nsearchives.nseindia.in/corporate/xbrl/AUDIT_CLS.xml',
          filingReference: 'NSE-XBRL-AUDIT',
          units: '%',
          basis: 'CONSOLIDATED',
          calculationBasis: 'Q2 YoY Revenue',
        },
        roePct: {
          period: '2026-03-31',
          periodType: 'ANNUAL',
          source: 'Screener.in (Secondary)',
          sourceUrl: 'https://www.screener.in/company/AUDITCLS/',
          units: '%',
          basis: 'CONSOLIDATED',
          calculationBasis: 'Screener ROE',
        },
        debtToEquity: {
          period: '2026-09-30',
          periodType: 'POINT_IN_TIME',
          source: 'Yahoo Finance',
          sourceUrl: 'https://finance.yahoo.com/quote/AUDITCLS.NS',
          units: 'Ratio',
          basis: 'CONSOLIDATED',
          calculationBasis: 'Yahoo proxy',
        },
      },
    });
    const byKey = new Map(audit.metricChecks.map((c) => [c.key, c]));
    assert.equal(byKey.get('revenueGrowthPct')?.auditClassification, 'PASS');
    assert.equal(byKey.get('roePct')?.status, 'BLOCKED');
    assert.equal(byKey.get('roePct')?.auditClassification, 'SECONDARY_ONLY');
    assert.equal(byKey.get('debtToEquity')?.status, 'BLOCKED');
    assert.equal(byKey.get('debtToEquity')?.auditClassification, 'BLOCKED');
    assert.equal(byKey.get('debtToEquity')?.formattedValue, 'Blocked');
    assert.equal(byKey.get('rocePct')?.status, 'BLOCKED');
    assert.equal(byKey.get('rocePct')?.auditClassification, 'UNAVAILABLE');
    assert.equal(byKey.get('rocePct')?.formattedValue, 'Unavailable');
    assert.equal(byKey.get('rocePct')?.statusDetail, 'UNAVAILABLE');
  });

  it('skips Yahoo-only overrides and strips unverified zero interestCoverage while preserving verified Indian records', async () => {
    const yahooOnlyRec = {
      symbol: 'YFSKIP',
      asOfDate: '2026-10-18',
      source: 'Yahoo Finance (Price Only — Quarantined)',
      sourceUrl: '',
      sources: [],
      companyName: 'Should Be Skipped From Overrides',
      providerSector: 'Tech',
      roePct: 22,
      interestCoverage: 0,
      fetchedAtUtc: '2026-10-18T00:00:00.000Z',
    };
    const zeroIcUnverified = makeBasePayload({
      symbol: 'ZEROUNV',
      source: 'NSE XBRL',
      sourceUrl: 'https://nsearchives.nseindia.com/corporate/xbrl/ZEROUNV_Q2.xml',
      officialFilingUrl: 'https://nsearchives.nseindia.com/corporate/xbrl/ZEROUNV_Q2.xml',
      officialFilingSource: 'NSE XBRL',
      sources: ['NSE XBRL', 'YFinance (.NS)'],
      reportingBasis: 'CONSOLIDATED',
      financialPeriodEnd: '2026-09-30',
      debtToEquity: 0,
      interestCoverage: 0,
      metricEvidence: {},
    });
    const zeroIcVerified = makeBasePayload({
      symbol: 'ZEROVER',
      source: 'NSE XBRL',
      sourceUrl: 'https://nsearchives.nseindia.com/corporate/xbrl/ZEROVER_Q2.xml',
      officialFilingUrl: 'https://nsearchives.nseindia.com/corporate/xbrl/ZEROVER_Q2.xml',
      officialFilingSource: 'NSE XBRL',
      sources: ['NSE XBRL'],
      reportingBasis: 'CONSOLIDATED',
      financialPeriodEnd: '2026-09-30',
      interestCoverage: 0,
      interestCoverageStatus: 'COMPUTED',
      metricEvidence: {
        interestCoverage: {
          period: '2026-09-30',
          periodType: 'QUARTERLY',
          source: 'NSE XBRL',
          sourceUrl: 'https://nsearchives.nseindia.com/corporate/xbrl/ZEROVER_Q2.xml',
          filingReference: 'NSE-XBRL-ZEROVER-Q2',
          units: 'x',
          basis: 'CONSOLIDATED',
          calculationBasis: 'Zero EBIT / positive finance cost',
          statusDetail: 'COMPUTED',
        },
      },
    });

    const root = createIsolatedFundRoot({
      symbols: ['YFSKIP', 'ZEROUNV', 'ZEROVER'],
      overrides: {
        YFSKIP: yahooOnlyRec,
        ZEROUNV: toLiveFundamentalRecord(zeroIcUnverified) as unknown as Record<string, unknown>,
        ZEROVER: toLiveFundamentalRecord(zeroIcVerified) as unknown as Record<string, unknown>,
      },
      indianCache: {
        ZEROUNV: {
          ...zeroIcUnverified,
          interestCoverage: 0,
          metricEvidence: {},
        } as unknown as Record<string, unknown>,
      },
    });

    const engine = new NsePipelineEngine({
      rootDir: root,
      referenceIsoDate: '2026-10-20',
      asOfEodClosed: true,
      minRows: 1,
      minSessions: 20,
    });

    const skipDetail = engine.getStockDetail('YFSKIP');
    assert.ok(skipDetail);
    assert.equal(skipDetail.summary.companyName, '');
    assert.equal(skipDetail.fundamentals?.roePct, null);

    const unvDetail = engine.getStockDetail('ZEROUNV');
    assert.ok(unvDetail?.fundamentals);
    assert.equal(unvDetail.fundamentals.interestCoverage, null);

    const verDetail = engine.getStockDetail('ZEROVER');
    assert.ok(verDetail?.fundamentals);
    assert.equal(verDetail.fundamentals.interestCoverage, 0);

    // Run non-destructive sanitization helper and verify purged + cleaned counts
    const cleanRes = await sanitizeLegacyFundamentalOverrides({ rootDir: root, apply: true });
    assert.equal(cleanRes.purgedYahooCount, 1);
    assert.equal(cleanRes.strippedMixedYahooSourceCount, 1);
    assert.equal(cleanRes.sanitizedZeroIcCount, 1);
    assert.equal(cleanRes.preservedValidCount, 2);
    assert.equal(cleanRes.indianCacheZeroIcSanitizedCount, 1);

    const persistedOverrides = JSON.parse(
      fs.readFileSync(path.join(root, 'data', 'research', 'live_fundamental_overrides.json'), 'utf8')
    ) as Record<string, { interestCoverage?: number | null; sources?: string[] }>;
    assert.equal(Object.prototype.hasOwnProperty.call(persistedOverrides, 'YFSKIP'), false);
    assert.equal(persistedOverrides.ZEROUNV.interestCoverage, null);
    assert.deepEqual(persistedOverrides.ZEROUNV.sources, ['NSE XBRL']);
    assert.equal(persistedOverrides.ZEROVER.interestCoverage, 0);

    fs.rmSync(root, { recursive: true, force: true });
  });
});

