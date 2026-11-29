import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { LRUCache } from 'lru-cache';
import {
  evictIndianFundamentalsCacheStore,
  fetchTrustedIndianFundamentals,
  getScreenerRateLimitState,
  loadIndianFundamentalsCache,
  periodHeaderToIso,
  saveIndianFundamentalsEntry,
  type AnnualStatementYear,
  type IndianFundamentalsPayload,
} from '../indianFundamentals.ts';
import type {
  FundamentalCoverage,
  FundamentalFinancialStatus,
  FundamentalMetricCheck,
  FundamentalMetricEvidence,
  FundamentalPeriodType,
  FundamentalReportingBasis,
  SevenMetricKey,
  XbrlFiling,
} from '../../src/types/trading.ts';
import {
  defaultIndianStockDataService,
  IndianStockDataService,
  normalizeSymbol,
  type HistoricalPriceBar,
  type LiveQuote,
  type ParsedTableRow,
  type ScreenerFundamentals,
  type ServiceResult,
} from './indianStockDataService.ts';

export {
  defaultIndianStockDataService,
  IndianStockDataService,
  type HistoricalPriceBar,
  type LiveQuote,
  type ScreenerFundamentals,
  type ServiceResult,
};

export type FundamentalVerificationStatus =
  | 'VERIFIED'
  | 'PARTIAL'
  | 'BLOCKED'
  | 'STALE_CACHE'
  | 'UNAVAILABLE';

export interface FundamentalVerificationReport {
  status: FundamentalVerificationStatus;
  availabilityStatus: FundamentalCoverage;
  financialStatus: FundamentalFinancialStatus;
  scorePct: number;
  verifiedFieldsCount: number;
  totalCoreFields: number;
  missingCoreFields: string[];
  anomalies: string[];
  periodAgeDays: number | null;
  trustedIndianSource: boolean;
  officialSourceVerified: boolean;
  secondarySourceVerified: boolean;
  bseFilingVerified: boolean;
  bseQuoteMapped: boolean;
  reportingBasis: FundamentalReportingBasis;
  metricChecks: FundamentalMetricCheck[];
}

export interface FundamentalCacheMeta {
  fromCache: boolean;
  staleFallback: boolean;
  dedupedInFlight: boolean;
  ttlRemainingSec: number;
  fetchedAtUtc: string;
}

export interface VerifiedFundamentalResult {
  symbol: string;
  payload: IndianFundamentalsPayload | null;
  verification: FundamentalVerificationReport;
  cacheMeta: FundamentalCacheMeta;
  warnings: string[];
  error: string | null;
}

export interface FetchFundamentalOptions {
  xbrlFilings?: XbrlFiling[];
  forceRefresh?: boolean;
  forceBseProbe?: boolean;
  ttlMs?: number;
  /**
   * Preserved for API compatibility; live quote fallback now uses `nse-bse-api` only.
   */
  allowYahooSupplement?: boolean;
}

export interface FundamentalServiceHealth {
  cachedSymbolsCount: number;
  inFlightCount: number;
  metrics: {
    cacheHits: number;
    staleFallbacks: number;
    dedupedCalls: number;
    liveFetches: number;
    liveSuccesses: number;
    liveFailures: number;
    nseBseQuoteCalls: number;
    failureCooldownSkips: number;
  };
  screenerRateLimit: ReturnType<typeof getScreenerRateLimitState>;
  lruCache: ReturnType<IndianStockDataService['getCacheHealth']>;
  negativeCooldownSymbolsCount: number;
}

const DEFAULT_TTL_MS = 12 * 60 * 60 * 1000;
const FAILURE_COOLDOWN_MS = 10 * 60 * 1000;
const CRORE_IN_INR = 1e7;

const payloadLruCache = new LRUCache<string, IndianFundamentalsPayload>({
  max: 500,
  ttl: DEFAULT_TTL_MS,
});
const inFlightRequests = new Map<string, Promise<VerifiedFundamentalResult>>();
const failureCooldownMap = new Map<string, { untilMs: number; reason: string }>();

const serviceMetrics = {
  cacheHits: 0,
  staleFallbacks: 0,
  dedupedCalls: 0,
  liveFetches: 0,
  liveSuccesses: 0,
  liveFailures: 0,
  nseBseQuoteCalls: 0,
  failureCooldownSkips: 0,
};

function toIstDateIso(d: Date = new Date()): string {
  return new Date(d.getTime() + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

export function periodLabelToEndDate(periodLabel: string): string {
  return periodHeaderToIso(periodLabel);
}

function findRowNumber(
  rows: ParsedTableRow[],
  period: string,
  matchers: string[]
): number | null {
  for (const row of rows) {
    const norm = row.label.replace(/\+/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
    if (matchers.some((m) => norm.includes(m))) {
      return row.valuesByPeriod[period] ?? null;
    }
  }
  return null;
}

function extractPeriodsFromRows(rows: ParsedTableRow[]): string[] {
  if (rows.length === 0) return [];
  return Object.keys(rows[0].valuesByPeriod);
}

function computeYoYPct(curr: number | null, prev: number | null): number | null {
  if (curr === null || prev === null || prev === 0) return null;
  return Number((((curr - prev) / Math.abs(prev)) * 100).toFixed(2));
}

function findYoYPrevQuarter<T extends { period: string }>(records: T[]): T | null {
  if (records.length < 2) return null;
  const latest = records[records.length - 1];
  const latestIso = periodLabelToEndDate(latest.period);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(latestIso)) return null;
  const latestMs = Date.parse(`${latestIso}T00:00:00Z`);
  if (!Number.isFinite(latestMs)) return null;

  for (let i = records.length - 2; i >= 0; i--) {
    const candidateIso = periodLabelToEndDate(records[i].period);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(candidateIso)) continue;
    const diffDays = (latestMs - Date.parse(`${candidateIso}T00:00:00Z`)) / 86400000;
    if (diffDays >= 340 && diffDays <= 390) {
      return records[i];
    }
  }
  return null;
}

export function mapScreenerToIndianPayload(
  screener: ScreenerFundamentals,
  liveQuote: LiveQuote | null = null
): IndianFundamentalsPayload {
  const qRecords = screener.quarterlyResults.records;
  const qCount = qRecords.length;
  const latestQ = qCount >= 1 ? qRecords[qCount - 1] : null;
  const prevConsecutiveQ = qCount >= 2 ? qRecords[qCount - 2] : null;
  const yoyPrevQ = findYoYPrevQuarter(qRecords);

  // Compute TTM EPS (sum of last 4 quarters) & prior TTM EPS where available
  const epsVals = qRecords.map((r) => r.eps);
  let epsTtmCurr: number | null = null;
  if (qCount >= 4) {
    const last4 = epsVals.slice(-4);
    if (last4.every((v): v is number => v !== null)) {
      epsTtmCurr = Number(last4.reduce((a, b) => a + b, 0).toFixed(2));
    }
  }

  let epsTtmPrev: number | null = null;
  if (qCount >= 8) {
    const prev4 = epsVals.slice(-8, -4);
    if (prev4.every((v): v is number => v !== null)) {
      epsTtmPrev = Number(prev4.reduce((a, b) => a + b, 0).toFixed(2));
    }
  }

  const isFinFormat =
    screener.profitLossRows.some((r) => r.label.toLowerCase().includes('financing profit')) ||
    screener.quarterlyResults.rawRows.some((r) =>
      r.label.toLowerCase().includes('financing profit')
    );

  // Annual Profit & Loss + Cash Flow + Balance Sheet mapping
  const plPeriods = extractPeriodsFromRows(screener.profitLossRows).filter(
    (p) => p.toUpperCase() !== 'TTM'
  );
  const bsByPeriod = new Map(screener.balanceSheet.records.map((r) => [r.period, r]));

  const annualYears: AnnualStatementYear[] = plPeriods.slice(-5).map((period) => {
    const salesCr = findRowNumber(screener.profitLossRows, period, ['sales', 'revenue']);
    const opProfitCr = findRowNumber(screener.profitLossRows, period, [
      'operating profit',
      'financing profit',
    ]);
    const interestCr = findRowNumber(screener.profitLossRows, period, ['interest']);
    const depCr = findRowNumber(screener.profitLossRows, period, ['depreciation']);
    const pbtCr = findRowNumber(screener.profitLossRows, period, ['profit before tax']);
    const netProfitCr = findRowNumber(screener.profitLossRows, period, ['net profit']);
    const eps = findRowNumber(screener.profitLossRows, period, ['eps']);
    const ocfCr = findRowNumber(screener.cashFlowRows, period, ['cash from operating activit']);
    const fixedAssetsPurchasedCr = findRowNumber(screener.cashFlowRows, period, [
      'fixed assets purchased',
    ]);
    const bs = bsByPeriod.get(period);
    const equityCr =
      bs && bs.equityCapitalCr !== null && bs.reservesCr !== null
        ? bs.equityCapitalCr + bs.reservesCr
        : null;
    const ebitCr =
      isFinFormat && pbtCr !== null && interestCr !== null
        ? pbtCr + interestCr
        : opProfitCr !== null && depCr !== null
          ? opProfitCr - depCr
          : pbtCr !== null && interestCr !== null
            ? pbtCr + interestCr
            : opProfitCr;
    const ebitdaCr =
      isFinFormat && pbtCr !== null && interestCr !== null
        ? pbtCr + interestCr + (depCr ?? 0)
        : opProfitCr;
    const fcfCr =
      ocfCr !== null && fixedAssetsPurchasedCr !== null
        ? ocfCr - Math.abs(fixedAssetsPurchasedCr)
        : null;

    return {
      asOfDate: periodLabelToEndDate(period),
      revenue: salesCr !== null ? Math.round(salesCr * CRORE_IN_INR) : null,
      grossProfit: null,
      netIncome: netProfitCr !== null ? Math.round(netProfitCr * CRORE_IN_INR) : null,
      ebit: ebitCr !== null ? Math.round(ebitCr * CRORE_IN_INR) : null,
      ebitda: ebitdaCr !== null ? Math.round(ebitdaCr * CRORE_IN_INR) : null,
      interestExpense: interestCr !== null ? Math.round(interestCr * CRORE_IN_INR) : null,
      totalAssets:
        bs?.totalAssetsCr !== null && bs?.totalAssetsCr !== undefined
          ? Math.round(bs.totalAssetsCr * CRORE_IN_INR)
          : null,
      currentAssets: null,
      currentLiabilities: null,
      equity: equityCr !== null ? Math.round(equityCr * CRORE_IN_INR) : null,
      totalDebt:
        bs?.borrowingsCr !== null && bs?.borrowingsCr !== undefined
          ? Math.round(bs.borrowingsCr * CRORE_IN_INR)
          : null,
      ocf: ocfCr !== null ? Math.round(ocfCr * CRORE_IN_INR) : null,
      fcf: fcfCr !== null ? Math.round(fcfCr * CRORE_IN_INR) : null,
      shares: null,
      dilutedEps: eps,
    };
  });

  const latestAnnual = annualYears[annualYears.length - 1];
  const prevAnnual = annualYears.length >= 2 ? annualYears[annualYears.length - 2] : undefined;
  const latestQPeriodIso = latestQ ? periodLabelToEndDate(latestQ.period) : '';
  const yoyPrevQPeriodIso = yoyPrevQ ? periodLabelToEndDate(yoyPrevQ.period) : '';
  const annualPeriodIso = latestAnnual?.asOfDate || '';
  const prevAnnualPeriodIso = prevAnnual?.asOfDate || '';

  const usedQtrRev = Boolean(latestQ && yoyPrevQ);
  const latestQuarterlyRevGrowth =
    latestQ && yoyPrevQ
      ? computeYoYPct(latestQ.salesCr, yoyPrevQ.salesCr)
      : latestAnnual && prevAnnual
        ? computeYoYPct(latestAnnual.revenue, prevAnnual.revenue)
        : null;
  const latestQuarterlyProfitGrowth =
    latestQ && yoyPrevQ
      ? computeYoYPct(latestQ.netProfitCr, yoyPrevQ.netProfitCr)
      : latestAnnual && prevAnnual
        ? computeYoYPct(latestAnnual.netIncome, prevAnnual.netIncome)
        : null;

  const latestQEbitCr = latestQ
    ? isFinFormat && latestQ.pbtCr !== null && latestQ.interestCr !== null
      ? latestQ.pbtCr + latestQ.interestCr
      : latestQ.operatingProfitCr !== null
        ? latestQ.operatingProfitCr - (latestQ.depreciationCr ?? 0)
        : latestQ.pbtCr !== null && latestQ.interestCr !== null
          ? latestQ.pbtCr + latestQ.interestCr
          : null
    : null;

  // Compute Interest Coverage ONLY when interest expense is meaningfully non-zero (never fabricate 999)
  let interestCoverage: number | null = null;
  let icPeriodType: FundamentalPeriodType = 'UNKNOWN';
  let icPeriod = '';
  if (
    latestQEbitCr !== null &&
    latestQ?.interestCr !== null &&
    latestQ?.interestCr !== undefined &&
    Math.abs(latestQ.interestCr) > 0.05
  ) {
    interestCoverage = Number((latestQEbitCr / Math.abs(latestQ.interestCr)).toFixed(2));
    icPeriodType = 'QUARTERLY';
    icPeriod = latestQPeriodIso;
  }
  if (
    interestCoverage === null &&
    latestAnnual?.ebit !== null &&
    latestAnnual?.ebit !== undefined &&
    latestAnnual?.interestExpense !== null &&
    latestAnnual?.interestExpense !== undefined
  ) {
    const absIntCr = Math.abs(latestAnnual.interestExpense) / CRORE_IN_INR;
    if (absIntCr > 0.05) {
      interestCoverage = Number(
        (latestAnnual.ebit / Math.abs(latestAnnual.interestExpense)).toFixed(2)
      );
      icPeriodType = 'ANNUAL';
      icPeriod = annualPeriodIso;
    }
  }

  const latestBsRec =
    screener.balanceSheet.records.length > 0
      ? screener.balanceSheet.records[screener.balanceSheet.records.length - 1]
      : null;
  const bsPeriodIso = latestBsRec ? periodLabelToEndDate(latestBsRec.period) : '';

  const currentPrice = liveQuote?.lastPrice ?? screener.topRatios.currentPrice;
  const marketCapInr =
    screener.topRatios.marketCapCr !== null
      ? Math.round(screener.topRatios.marketCapCr * CRORE_IN_INR)
      : null;
  const bookValuePerShare = screener.topRatios.bookValue;
  const priceToBook =
    currentPrice !== null && bookValuePerShare !== null && bookValuePerShare > 0
      ? Number((currentPrice / bookValuePerShare).toFixed(2))
      : null;

  const latestSh = screener.shareholding[screener.shareholding.length - 1];
  const scrSourceLabel = 'Screener.in (Secondary)';
  const sources: string[] = [scrSourceLabel];
  const bseQuoteMapped = Boolean(liveQuote?.exchange === 'BSE' || liveQuote?.bseScripCode);
  if (liveQuote) {
    sources.push(liveQuote.exchange === 'BSE' ? 'BSE Live Quote' : 'NSE Live Quote');
  }

  const reportingBasis: FundamentalReportingBasis = screener.reportingBasis || 'UNKNOWN';
  const metricEvidence: Partial<Record<SevenMetricKey, FundamentalMetricEvidence>> = {
    revenueGrowthPct: {
      period: usedQtrRev ? latestQPeriodIso : annualPeriodIso,
      periodType:
        latestQuarterlyRevGrowth === null
          ? 'UNKNOWN'
          : usedQtrRev
            ? 'QUARTERLY'
            : 'ANNUAL',
      source: latestQuarterlyRevGrowth !== null ? scrSourceLabel : '',
      sourceUrl: latestQuarterlyRevGrowth !== null ? screener.sourceUrl : '',
      units: '%',
      basis: reportingBasis,
      calculationBasis:
        latestQuarterlyRevGrowth !== null
          ? usedQtrRev
            ? `YoY Quarterly Sales Growth (${latestQPeriodIso} vs ${yoyPrevQPeriodIso})`
            : `YoY Annual Sales Growth (${annualPeriodIso} vs ${prevAnnualPeriodIso})`
          : 'Unavailable on Screener statements',
    },
    profitGrowthPct: {
      period: usedQtrRev ? latestQPeriodIso : annualPeriodIso,
      periodType:
        latestQuarterlyProfitGrowth === null
          ? 'UNKNOWN'
          : usedQtrRev
            ? 'QUARTERLY'
            : 'ANNUAL',
      source: latestQuarterlyProfitGrowth !== null ? scrSourceLabel : '',
      sourceUrl: latestQuarterlyProfitGrowth !== null ? screener.sourceUrl : '',
      units: '%',
      basis: reportingBasis,
      calculationBasis:
        latestQuarterlyProfitGrowth !== null
          ? usedQtrRev
            ? `YoY Quarterly Net Profit Growth (${latestQPeriodIso} vs ${yoyPrevQPeriodIso})`
            : `YoY Annual Net Profit Growth (${annualPeriodIso} vs ${prevAnnualPeriodIso})`
          : 'Unavailable on Screener statements',
    },
    roePct: {
      period: annualPeriodIso,
      periodType: screener.roePct !== null && annualPeriodIso ? 'ANNUAL' : 'UNKNOWN',
      source: screener.roePct !== null ? scrSourceLabel : '',
      sourceUrl: screener.roePct !== null ? screener.sourceUrl : '',
      units: '%',
      basis: reportingBasis,
      calculationBasis:
        screener.roePct !== null
          ? `Screener ROE Ratio (${annualPeriodIso ? `FY ${annualPeriodIso}` : 'Latest FY'})`
          : 'Unavailable on Screener',
    },
    rocePct: {
      period: annualPeriodIso,
      periodType: screener.rocePct !== null && annualPeriodIso ? 'ANNUAL' : 'UNKNOWN',
      source: screener.rocePct !== null ? scrSourceLabel : '',
      sourceUrl: screener.rocePct !== null ? screener.sourceUrl : '',
      units: '%',
      basis: reportingBasis,
      calculationBasis:
        screener.rocePct !== null
          ? `Screener ROCE Ratio (${annualPeriodIso ? `FY ${annualPeriodIso}` : 'Latest FY'})`
          : 'Unavailable on Screener',
    },
    debtToEquity: {
      period: bsPeriodIso || annualPeriodIso,
      periodType:
        screener.debtToEquity !== null && (bsPeriodIso || annualPeriodIso)
          ? 'POINT_IN_TIME'
          : 'UNKNOWN',
      source: screener.debtToEquity !== null ? scrSourceLabel : '',
      sourceUrl: screener.debtToEquity !== null ? screener.sourceUrl : '',
      units: 'Ratio',
      basis: reportingBasis,
      calculationBasis:
        screener.debtToEquity !== null
          ? `Balance Sheet Borrowings / Equity (${bsPeriodIso || annualPeriodIso || 'Latest BS'})`
          : 'Unavailable on Screener Balance Sheet',
    },
    interestCoverage: {
      period: icPeriod,
      periodType: icPeriodType,
      source: interestCoverage !== null ? scrSourceLabel : '',
      sourceUrl: interestCoverage !== null ? screener.sourceUrl : '',
      units: 'x',
      basis: reportingBasis,
      calculationBasis:
        interestCoverage !== null
          ? `${icPeriodType === 'QUARTERLY' ? 'Latest Quarter' : 'Latest FY'} EBIT / Finance Costs (${icPeriod})`
          : 'Not computed: finance cost missing or near zero (no synthetic cap)',
    },
    operatingCashFlowInr: {
      period: annualPeriodIso,
      periodType:
        (latestAnnual?.ocf ?? null) !== null && annualPeriodIso ? 'ANNUAL' : 'UNKNOWN',
      source: (latestAnnual?.ocf ?? null) !== null ? scrSourceLabel : '',
      sourceUrl: (latestAnnual?.ocf ?? null) !== null ? screener.sourceUrl : '',
      units: 'INR',
      basis: reportingBasis,
      calculationBasis:
        (latestAnnual?.ocf ?? null) !== null
          ? `Annual Cash from Operating Activities (${annualPeriodIso || 'Latest FY'})`
          : 'Unavailable on Screener Cash Flow',
    },
  };

  return {
    symbol: screener.symbol,
    asOfDate: toIstDateIso(),
    source: sources.join(' + '),
    sourceUrl: screener.sourceUrl,
    sources,
    reportingBasis,
    financialPeriodEnd:
      [latestQPeriodIso, annualPeriodIso]
        .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
        .sort((a, b) => b.localeCompare(a))[0] || '',
    bseFilingVerified: false,
    bseQuoteMapped,
    companyName: liveQuote?.companyName || screener.companyName,
    providerSector: '',
    bseScripCode: liveQuote?.bseScripCode,
    marketCapInr,
    freeFloatMcapInr: null,
    enterpriseValueInr:
      marketCapInr !== null && latestAnnual?.totalDebt !== null && latestAnnual?.totalDebt !== undefined
        ? marketCapInr + latestAnnual.totalDebt
        : null,
    currentPrice,
    trailingPE: screener.peRatio,
    bookValuePerShare,
    priceToBook,
    dividendYieldPct: screener.topRatios.dividendYieldPct,
    roePct: screener.roePct,
    rocePct: screener.rocePct,
    revenueGrowthPct: latestQuarterlyRevGrowth,
    profitGrowthPct: latestQuarterlyProfitGrowth,
    debtToEquity: screener.debtToEquity,
    interestCoverage,
    operatingCashFlowInr: latestAnnual?.ocf ?? null,
    freeCashFlowInr: latestAnnual?.fcf ?? null,
    sharesOutstanding:
      marketCapInr !== null && currentPrice !== null && currentPrice > 0
        ? Math.round(marketCapInr / currentPrice)
        : null,
    evToEbitda: null,
    epsCurr: latestQ?.eps ?? null,
    epsPrev: prevConsecutiveQ?.eps ?? null,
    epsCurrPeriod: latestQPeriodIso || (latestQ?.period ?? ''),
    epsPrevPeriod:
      (prevConsecutiveQ ? periodLabelToEndDate(prevConsecutiveQ.period) : '') ||
      (prevConsecutiveQ?.period ?? ''),
    epsTtmCurr,
    epsTtmPrev,
    promoterHoldingPct: latestSh?.promoterPct ?? null,
    fiiHoldingPct: latestSh?.fiiPct ?? null,
    diiHoldingPct: latestSh?.diiPct ?? null,
    publicHoldingPct: latestSh?.publicPct ?? null,
    shareholdingQuarters: screener.shareholding.map((s) => ({
      period: s.period,
      promoterPct: s.promoterPct,
      fiiPct: s.fiiPct,
      diiPct: s.diiPct,
    })),
    annualYears,
    metricEvidence,
    fetchedAtUtc: screener.fetchedAtUtc,
  };
}

interface LoadedThresholds {
  min_revenue_growth_pct: number;
  min_profit_growth_pct: number;
  min_roe_pct: number;
  min_roce_pct: number;
  max_debt_to_equity: number;
  min_interest_coverage: number;
  require_positive_operating_cash_flow: boolean;
}

const DEFAULT_SEVEN_THRESHOLDS: LoadedThresholds = {
  min_revenue_growth_pct: 0,
  min_profit_growth_pct: 10,
  min_roe_pct: 12,
  min_roce_pct: 12,
  max_debt_to_equity: 1,
  min_interest_coverage: 3,
  require_positive_operating_cash_flow: true,
};

let cachedAuditThresholds: LoadedThresholds | null = null;
function loadSevenMetricThresholds(): LoadedThresholds {
  if (cachedAuditThresholds) return cachedAuditThresholds;
  try {
    const p = path.join(process.cwd(), 'data', 'inputs', 'fundamental_thresholds.json');
    if (fs.existsSync(p)) {
      const parsed = JSON.parse(fs.readFileSync(p, 'utf-8')) as Partial<LoadedThresholds>;
      cachedAuditThresholds = { ...DEFAULT_SEVEN_THRESHOLDS, ...parsed };
      return cachedAuditThresholds;
    }
  } catch {
    // fallback to canonical thresholds
  }
  cachedAuditThresholds = DEFAULT_SEVEN_THRESHOLDS;
  return cachedAuditThresholds;
}

export function isYahooFundamentalSourceLabel(sourceLabel: string): boolean {
  const s = (sourceLabel || '').toLowerCase();
  return s.includes('yahoo') || s.includes('yfinance') || s.includes('finance.yahoo.com');
}

export function isOfficialIndianSourceLabel(sourceLabel: string): boolean {
  const s = (sourceLabel || '').toLowerCase();
  return s === 'nse xbrl' || s === 'bse official filing' || s === 'nse official shareholding xbrl';
}

export function isScreenerSourceLabel(sourceLabel: string): boolean {
  const s = (sourceLabel || '').toLowerCase();
  return s === 'screener.in' || s === 'screener.in (secondary)';
}

function resolvePayloadBseProvenance(payload: IndianFundamentalsPayload): {
  bseFilingVerified: boolean;
  bseQuoteMapped: boolean;
} {
  if (typeof payload.bseFilingVerified === 'boolean') {
    return {
      bseFilingVerified: payload.bseFilingVerified,
      bseQuoteMapped: Boolean(
        payload.bseQuoteMapped ||
          payload.bseFilingVerified ||
          payload.bseScripCode ||
          payload.sources.some((s) => s === 'BSE Live Quote' || s === 'BSE (.BO)')
      ),
    };
  }
  const hasExplicitBseFiling = Boolean(
    payload.sources.includes('BSE Official Filing') ||
      (payload.officialFilingSource || '').toLowerCase().includes('bse') ||
      (payload.bseFilingPeriod && /^\d{4}-\d{2}-\d{2}$/.test(payload.bseFilingPeriod)) ||
      (payload.bseFilingUrl && payload.bseFilingUrl.startsWith('http')) ||
      (payload.sources.includes('BSE Official') &&
        !isYahooFundamentalSourceLabel(payload.source) &&
        !(payload.sourceUrl || '').includes('screener.in'))
  );
  const bseQuoteMapped = Boolean(
    hasExplicitBseFiling ||
      payload.bseScripCode ||
      payload.sources.some(
        (s) => s === 'BSE Live Quote' || s === 'BSE Official' || s === 'BSE (.BO)'
      )
  );
  return { bseFilingVerified: hasExplicitBseFiling, bseQuoteMapped };
}

export function verifyFundamentalIntegrity(
  payload: IndianFundamentalsPayload | null,
  staleFallback = false
): FundamentalVerificationReport {
  const t = loadSevenMetricThresholds();
  const sevenKeys: SevenMetricKey[] = [
    'revenueGrowthPct',
    'profitGrowthPct',
    'roePct',
    'rocePct',
    'debtToEquity',
    'interestCoverage',
    'operatingCashFlowInr',
  ];

  const makeEmptyBlockedChecks = (reason: string): FundamentalMetricCheck[] =>
    [
      ['revenueGrowthPct', 'Revenue Growth (YoY)', `>= ${t.min_revenue_growth_pct}%`, '%'],
      ['profitGrowthPct', 'Profit Growth (YoY)', `>= ${t.min_profit_growth_pct}%`, '%'],
      ['roePct', 'ROE', `>= ${t.min_roe_pct}%`, '%'],
      ['rocePct', 'ROCE', `>= ${t.min_roce_pct}%`, '%'],
      ['debtToEquity', 'Debt / Equity', `<= ${t.max_debt_to_equity}`, 'Ratio'],
      ['interestCoverage', 'Interest Coverage', `>= ${t.min_interest_coverage}x`, 'x'],
      [
        'operatingCashFlowInr',
        'Operating Cash Flow',
        t.require_positive_operating_cash_flow ? '> 0' : 'Optional',
        'INR',
      ],
    ].map(([key, label, thresholdLabel, units]) => ({
      key: key as SevenMetricKey,
      label,
      value: null,
      formattedValue: 'Blocked',
      thresholdLabel,
      status: 'BLOCKED' as const,
      period: '',
      periodType: 'UNKNOWN' as const,
      source: reason,
      sourceUrl: '',
      units,
      basis: 'UNKNOWN' as const,
      calculationBasis: reason,
    }));

  if (!payload) {
    return {
      status: 'BLOCKED',
      availabilityStatus: 'MISSING',
      financialStatus: 'BLOCKED',
      scorePct: 0,
      verifiedFieldsCount: 0,
      totalCoreFields: 7,
      missingCoreFields: [...sevenKeys],
      anomalies: ['No fundamental record available from verified sources or cache.'],
      periodAgeDays: null,
      trustedIndianSource: false,
      officialSourceVerified: false,
      secondarySourceVerified: false,
      bseFilingVerified: false,
      bseQuoteMapped: false,
      reportingBasis: 'UNKNOWN',
      metricChecks: makeEmptyBlockedChecks('No verified fundamental record available'),
    };
  }

  const { bseFilingVerified, bseQuoteMapped } = resolvePayloadBseProvenance(payload);
  const hasNseXbrl =
    payload.sources.includes('NSE XBRL') ||
    (Boolean(payload.officialFilingUrl) &&
      (payload.officialFilingSource || '').toLowerCase().includes('nse'));
  const secondarySourceVerified = payload.sources.some((s) => isScreenerSourceLabel(s));
  const officialSourceVerified = hasNseXbrl || bseFilingVerified;
  const trustedIndianSource = officialSourceVerified || secondarySourceVerified;

  const yahooOnlyOrUntrusted =
    !trustedIndianSource &&
    (payload.sources.some((s) => isYahooFundamentalSourceLabel(s)) ||
      isYahooFundamentalSourceLabel(payload.source) ||
      isYahooFundamentalSourceLabel(payload.sourceUrl));

  const anomalies: string[] = [];
  if (yahooOnlyOrUntrusted) {
    anomalies.push('Yahoo Finance is permitted for live price only and is not a verified fundamental source.');
  } else if (!trustedIndianSource) {
    anomalies.push(
      bseQuoteMapped
        ? 'BSE Live Quote alone does not constitute BSE Official Filing or verified financial statement evidence.'
        : 'Missing verified fundamental source (NSE XBRL, BSE Official Filing, or Screener.in Secondary).'
    );
  }
  if (payload.trailingPE !== null && (payload.trailingPE <= 0 || payload.trailingPE >= 1000)) {
    anomalies.push(`Outlier P/E detected (${payload.trailingPE}).`);
  }
  const shSum =
    (payload.promoterHoldingPct ?? 0) +
    (payload.fiiHoldingPct ?? 0) +
    (payload.diiHoldingPct ?? 0);
  if (shSum > 105) {
    anomalies.push(`Shareholding total exceeds 105% (${shSum.toFixed(1)}%).`);
  }

  const defaultBasis: FundamentalReportingBasis = payload.reportingBasis || 'UNKNOWN';
  const defaultSourceLabel = officialSourceVerified
    ? hasNseXbrl && secondarySourceVerified
      ? 'NSE XBRL / Screener.in (Secondary)'
      : hasNseXbrl
        ? 'NSE XBRL'
        : 'BSE Official Filing'
    : secondarySourceVerified
      ? 'Screener.in (Secondary)'
      : yahooOnlyOrUntrusted
        ? 'Unverified (Yahoo Finance — Price Only)'
        : bseQuoteMapped
          ? 'Unverified (BSE Live Quote Only)'
          : 'Missing Source';

  const defs: Array<{
    key: SevenMetricKey;
    label: string;
    rawValue: number | null;
    formatFn: (v: number | null) => string;
    thresholdLabel: string;
    units: string;
    passFn: (v: number) => boolean;
  }> = [
    {
      key: 'revenueGrowthPct',
      label: 'Revenue Growth (YoY)',
      rawValue: payload.revenueGrowthPct,
      formatFn: (v) => (v !== null ? `${v.toFixed(2)}%` : 'Blocked'),
      thresholdLabel: `>= ${t.min_revenue_growth_pct}%`,
      units: '%',
      passFn: (v) => v >= t.min_revenue_growth_pct,
    },
    {
      key: 'profitGrowthPct',
      label: 'Profit Growth (YoY)',
      rawValue: payload.profitGrowthPct,
      formatFn: (v) => (v !== null ? `${v.toFixed(2)}%` : 'Blocked'),
      thresholdLabel: `>= ${t.min_profit_growth_pct}%`,
      units: '%',
      passFn: (v) => v >= t.min_profit_growth_pct,
    },
    {
      key: 'roePct',
      label: 'ROE',
      rawValue: payload.roePct,
      formatFn: (v) => (v !== null ? `${v.toFixed(2)}%` : 'Blocked'),
      thresholdLabel: `>= ${t.min_roe_pct}%`,
      units: '%',
      passFn: (v) => v >= t.min_roe_pct,
    },
    {
      key: 'rocePct',
      label: 'ROCE',
      rawValue: payload.rocePct,
      formatFn: (v) => (v !== null ? `${v.toFixed(2)}%` : 'Blocked'),
      thresholdLabel: `>= ${t.min_roce_pct}%`,
      units: '%',
      passFn: (v) => v >= t.min_roce_pct,
    },
    {
      key: 'debtToEquity',
      label: 'Debt / Equity',
      rawValue:
        payload.debtToEquity !== null && payload.debtToEquity >= 0 ? payload.debtToEquity : null,
      formatFn: (v) => (v !== null ? v.toFixed(2) : 'Blocked'),
      thresholdLabel: `<= ${t.max_debt_to_equity}`,
      units: 'Ratio',
      passFn: (v) => v <= t.max_debt_to_equity,
    },
    {
      key: 'interestCoverage',
      label: 'Interest Coverage',
      rawValue: payload.interestCoverage,
      formatFn: (v) => (v !== null ? `${v.toFixed(2)}x` : 'Blocked'),
      thresholdLabel: `>= ${t.min_interest_coverage}x`,
      units: 'x',
      passFn: (v) => v >= t.min_interest_coverage,
    },
    {
      key: 'operatingCashFlowInr',
      label: 'Operating Cash Flow',
      rawValue: payload.operatingCashFlowInr,
      formatFn: (v) => {
        if (v === null) return 'Blocked';
        const cr = v / CRORE_IN_INR;
        return `₹${cr.toFixed(2)} Cr`;
      },
      thresholdLabel: t.require_positive_operating_cash_flow ? '> 0' : 'Optional',
      units: 'INR',
      passFn: (v) => !t.require_positive_operating_cash_flow || v > 0,
    },
  ];

  const metricChecks: FundamentalMetricCheck[] = defs.map((d) => {
    const ev = payload.metricEvidence?.[d.key];
    const finiteVal =
      typeof d.rawValue === 'number' && Number.isFinite(d.rawValue) ? d.rawValue : null;
    const metricSrc = ev?.source || defaultSourceLabel;
    const metricIsYahoo = isYahooFundamentalSourceLabel(metricSrc);
    const metricHasEvidence = Boolean(
      trustedIndianSource && !metricIsYahoo && finiteVal !== null
    );
    const status: FundamentalMetricCheck['status'] = !metricHasEvidence
      ? 'BLOCKED'
      : d.passFn(finiteVal!)
        ? 'PASS'
        : 'FAIL';

    return {
      key: d.key,
      label: d.label,
      value: metricHasEvidence ? finiteVal : null,
      formattedValue: metricHasEvidence ? d.formatFn(finiteVal) : 'Blocked',
      thresholdLabel: d.thresholdLabel,
      status,
      period: ev?.period || '',
      periodType: ev?.periodType || 'UNKNOWN',
      source: metricHasEvidence ? metricSrc : metricIsYahoo ? 'Unverified (Yahoo Finance)' : ev?.source || defaultSourceLabel,
      sourceUrl: metricHasEvidence ? ev?.sourceUrl || payload.sourceUrl || '' : '',
      filingReference: ev?.filingReference,
      units: ev?.units || d.units,
      basis: ev?.basis || defaultBasis,
      calculationBasis:
        ev?.calculationBasis ||
        (metricHasEvidence
          ? 'Verified Indian fundamental payload'
          : 'Blocked: missing verified fundamental source or metric value'),
    };
  });

  const verifiedFieldsCount = metricChecks.filter((c) => c.status !== 'BLOCKED').length;
  const failCount = metricChecks.filter((c) => c.status === 'FAIL').length;
  const blockedCount = metricChecks.filter((c) => c.status === 'BLOCKED').length;
  const missingCoreFields = metricChecks.filter((c) => c.status === 'BLOCKED').map((c) => c.key);

  const availabilityStatus: FundamentalCoverage =
    !trustedIndianSource || verifiedFieldsCount === 0
      ? 'MISSING'
      : verifiedFieldsCount === sevenKeys.length
        ? 'COMPLETE'
        : 'PARTIAL_DATA';

  const financialStatus: FundamentalFinancialStatus =
    blockedCount > 0 || !trustedIndianSource ? 'BLOCKED' : failCount > 0 ? 'FAIL' : 'PASS';

  let periodAgeDays: number | null = null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(payload.financialPeriodEnd)) {
    const ts = Date.parse(`${payload.financialPeriodEnd}T00:00:00Z`);
    if (Number.isFinite(ts)) {
      periodAgeDays = Math.max(0, Math.round((Date.now() - ts) / 86400000));
    }
  }

  let status: FundamentalVerificationStatus;
  if (!trustedIndianSource || blockedCount === sevenKeys.length || anomalies.some((a) => a.includes('Yahoo') || a.includes('BSE Live Quote'))) {
    status = 'BLOCKED';
  } else if (staleFallback) {
    status = 'STALE_CACHE';
  } else if (blockedCount === 0 && anomalies.length === 0) {
    status = 'VERIFIED';
  } else {
    status = 'BLOCKED';
  }

  return {
    status,
    availabilityStatus,
    financialStatus,
    scorePct: Math.round((verifiedFieldsCount / sevenKeys.length) * 100),
    verifiedFieldsCount,
    totalCoreFields: sevenKeys.length,
    missingCoreFields,
    anomalies,
    periodAgeDays,
    trustedIndianSource,
    officialSourceVerified,
    secondarySourceVerified,
    bseFilingVerified,
    bseQuoteMapped,
    reportingBasis: defaultBasis,
    metricChecks,
  };
}

/**
 * Fetch, verify, and LRU-cache fundamental data for an Indian equity symbol.
 * Uses `screener-india` for all fundamental metrics (P/E, ROE, ROCE, Debt/Equity,
 * quarterly results, balance sheet) and `nse-bse-api` strictly for live quote confirmation.
 */
export async function getVerifiedFundamentals(
  symbol: string,
  options: FetchFundamentalOptions = {}
): Promise<VerifiedFundamentalResult> {
  const sym = normalizeSymbol(symbol);
  if (!sym) {
    return {
      symbol: '',
      payload: null,
      verification: verifyFundamentalIntegrity(null),
      cacheMeta: {
        fromCache: false,
        staleFallback: false,
        dedupedInFlight: false,
        ttlRemainingSec: 0,
        fetchedAtUtc: '',
      },
      warnings: ['Empty symbol provided.'],
      error: 'Symbol is required.',
    };
  }

  const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
  const forceRefresh = Boolean(options.forceRefresh);
  const diskCache = loadIndianFundamentalsCache();
  const cachedEntry = payloadLruCache.get(sym) ?? diskCache[sym] ?? null;

  // 1. Fresh LRU / disk cache hit
  if (!forceRefresh && cachedEntry) {
    const ageMs = Date.now() - Date.parse(cachedEntry.fetchedAtUtc);
    const hasTrusted = cachedEntry.sources.some(
      (s) =>
        isScreenerSourceLabel(s) ||
        isOfficialIndianSourceLabel(s) ||
        resolvePayloadBseProvenance(cachedEntry).bseFilingVerified
    );
    if (Number.isFinite(ageMs) && ageMs >= 0 && ageMs < ttlMs && hasTrusted) {
      payloadLruCache.set(sym, cachedEntry);
      serviceMetrics.cacheHits += 1;
      const ttlRemainingSec = Math.max(0, Math.round((ttlMs - ageMs) / 1000));
      return {
        symbol: sym,
        payload: cachedEntry,
        verification: verifyFundamentalIntegrity(cachedEntry, false),
        cacheMeta: {
          fromCache: true,
          staleFallback: false,
          dedupedInFlight: false,
          ttlRemainingSec,
          fetchedAtUtc: cachedEntry.fetchedAtUtc,
        },
        warnings: [],
        error: null,
      };
    }
  }

  // 2. Negative-lookup cooldown check
  const negCooldown = failureCooldownMap.get(sym);
  if (!forceRefresh && negCooldown && Date.now() < negCooldown.untilMs) {
    serviceMetrics.failureCooldownSkips += 1;
    return {
      symbol: sym,
      payload: cachedEntry,
      verification: verifyFundamentalIntegrity(cachedEntry, Boolean(cachedEntry)),
      cacheMeta: {
        fromCache: Boolean(cachedEntry),
        staleFallback: Boolean(cachedEntry),
        dedupedInFlight: false,
        ttlRemainingSec: 0,
        fetchedAtUtc: cachedEntry?.fetchedAtUtc || '',
      },
      warnings: [
        `Skipped upstream call during failure cooldown (${negCooldown.reason}).`,
      ],
      error: cachedEntry ? null : negCooldown.reason,
    };
  }

  // 3. In-flight request deduplication
  const flightKey = `${sym}:${forceRefresh ? '1' : '0'}`;
  const existingFlight = inFlightRequests.get(flightKey);
  if (existingFlight) {
    serviceMetrics.dedupedCalls += 1;
    const shared = await existingFlight;
    return {
      ...shared,
      cacheMeta: {
        ...shared.cacheMeta,
        dedupedInFlight: true,
      },
    };
  }

  const task = (async (): Promise<VerifiedFundamentalResult> => {
    serviceMetrics.liveFetches += 1;
    const warnings: string[] = [];
    const rlState = getScreenerRateLimitState();
    if (rlState.cooldownActive) {
      warnings.push(
        `Screener.in rate-limit cooldown active (${rlState.cooldownRemainingSec}s remaining).`
      );
    }

    let payload: IndianFundamentalsPayload | null = null;
    let upstreamError: string | null = null;

    // Fetch fundamentals via `screener-india` and live quote via `nse-bse-api` concurrently
    serviceMetrics.nseBseQuoteCalls += 1;
    const [screenerRes, quoteRes] = await Promise.all([
      defaultIndianStockDataService.getFundamentals(sym, { forceRefresh }),
      defaultIndianStockDataService.getLiveQuote(sym, { forceRefresh }),
    ]);

    if (screenerRes.warnings.length > 0) {
      warnings.push(...screenerRes.warnings);
    }
    if (!quoteRes.ok && quoteRes.error) {
      warnings.push(`nse-bse-api live quote unavailable (${quoteRes.error}); using Screener price.`);
    }

    if (screenerRes.ok && screenerRes.data) {
      payload = mapScreenerToIndianPayload(screenerRes.data, quoteRes.data);
    } else {
      upstreamError = screenerRes.error || 'screener-india fetch failed';
      warnings.push(`screener-india failed: ${upstreamError}`);
    }

    // Optional NSE XBRL / BSE Official Filing merge if XBRL filings were passed or Screener failed
    if ((options.xbrlFilings && options.xbrlFilings.length > 0) || !payload) {
      try {
        const legacyIndian = await fetchTrustedIndianFundamentals(sym, options.xbrlFilings, {
          forceRefresh,
          forceBseProbe: options.forceBseProbe,
        });
        if (!payload) {
          payload = legacyIndian;
        } else {
          const pBasis = payload.reportingBasis || 'UNKNOWN';
          const lBasis = legacyIndian.reportingBasis || 'UNKNOWN';
          const basisCompatible =
            pBasis === 'UNKNOWN' || lBasis === 'UNKNOWN' || pBasis === lBasis;
          const mergedSources = Array.from(new Set([...payload.sources, ...legacyIndian.sources]));
          if (!basisCompatible) {
            warnings.push(
              `Skipped cross-basis ratio merge (${pBasis} vs ${lBasis}); preserved filing link only.`
            );
          }
          const mergedEvidence: Partial<Record<SevenMetricKey, FundamentalMetricEvidence>> = {
            ...(payload.metricEvidence ?? {}),
          };
          if (basisCompatible && legacyIndian.metricEvidence) {
            for (const k of [
              'revenueGrowthPct',
              'profitGrowthPct',
              'roePct',
              'rocePct',
              'debtToEquity',
              'interestCoverage',
              'operatingCashFlowInr',
            ] as SevenMetricKey[]) {
              if (payload[k] === null && legacyIndian[k] !== null && legacyIndian.metricEvidence[k]) {
                mergedEvidence[k] = legacyIndian.metricEvidence[k];
              }
            }
          }
          payload = {
            ...payload,
            sources: mergedSources,
            source: mergedSources.join(' + '),
            reportingBasis: pBasis !== 'UNKNOWN' ? pBasis : lBasis,
            financialPeriodEnd: payload.financialPeriodEnd || (basisCompatible ? legacyIndian.financialPeriodEnd : ''),
            publicationDate: legacyIndian.publicationDate ?? payload.publicationDate,
            officialFilingUrl: legacyIndian.officialFilingUrl ?? payload.officialFilingUrl,
            officialFilingSource: legacyIndian.officialFilingSource ?? payload.officialFilingSource,
            bseFilingVerified: Boolean(payload.bseFilingVerified || legacyIndian.bseFilingVerified),
            bseQuoteMapped: Boolean(payload.bseQuoteMapped || legacyIndian.bseQuoteMapped),
            bseFilingPeriod: payload.bseFilingPeriod || legacyIndian.bseFilingPeriod,
            providerSector: payload.providerSector || legacyIndian.providerSector,
            bseScripCode: payload.bseScripCode || legacyIndian.bseScripCode,
            nextEarningsDate: legacyIndian.nextEarningsDate ?? payload.nextEarningsDate,
            revenueGrowthPct: basisCompatible
              ? payload.revenueGrowthPct ?? legacyIndian.revenueGrowthPct
              : payload.revenueGrowthPct,
            profitGrowthPct: basisCompatible
              ? payload.profitGrowthPct ?? legacyIndian.profitGrowthPct
              : payload.profitGrowthPct,
            roePct: basisCompatible ? payload.roePct ?? legacyIndian.roePct : payload.roePct,
            rocePct: basisCompatible ? payload.rocePct ?? legacyIndian.rocePct : payload.rocePct,
            debtToEquity: basisCompatible
              ? payload.debtToEquity ?? legacyIndian.debtToEquity
              : payload.debtToEquity,
            interestCoverage: basisCompatible
              ? payload.interestCoverage ?? legacyIndian.interestCoverage
              : payload.interestCoverage,
            operatingCashFlowInr: basisCompatible
              ? payload.operatingCashFlowInr ?? legacyIndian.operatingCashFlowInr
              : payload.operatingCashFlowInr,
            metricEvidence: mergedEvidence,
          };
        }
      } catch (err) {
        if (!payload) {
          upstreamError =
            upstreamError || (err instanceof Error ? err.message : 'Indian sources unavailable');
        }
      }
    }

    if (payload) {
      serviceMetrics.liveSuccesses += 1;
      failureCooldownMap.delete(sym);
      payloadLruCache.set(sym, payload);
      await saveIndianFundamentalsEntry(payload).catch(() => {});

      const verification = verifyFundamentalIntegrity(payload, false);
      if (verification.anomalies.length > 0) {
        warnings.push(...verification.anomalies);
      }
      return {
        symbol: sym,
        payload,
        verification,
        cacheMeta: {
          fromCache: false,
          staleFallback: false,
          dedupedInFlight: false,
          ttlRemainingSec: Math.round(ttlMs / 1000),
          fetchedAtUtc: payload.fetchedAtUtc,
        },
        warnings: Array.from(new Set(warnings)),
        error: null,
      };
    }

    // 4. Stale-while-error cache fallback
    serviceMetrics.liveFailures += 1;
    const errMsg = upstreamError || `Unable to retrieve fundamental data for ${sym}`;
    failureCooldownMap.set(sym, {
      untilMs: Date.now() + FAILURE_COOLDOWN_MS,
      reason: errMsg,
    });

    if (cachedEntry) {
      serviceMetrics.staleFallbacks += 1;
      warnings.push('Returning stale cached fundamental data due to upstream error.');
      return {
        symbol: sym,
        payload: cachedEntry,
        verification: verifyFundamentalIntegrity(cachedEntry, true),
        cacheMeta: {
          fromCache: true,
          staleFallback: true,
          dedupedInFlight: false,
          ttlRemainingSec: 0,
          fetchedAtUtc: cachedEntry.fetchedAtUtc,
        },
        warnings: Array.from(new Set(warnings)),
        error: null,
      };
    }

    return {
      symbol: sym,
      payload: null,
      verification: verifyFundamentalIntegrity(null, false),
      cacheMeta: {
        fromCache: false,
        staleFallback: false,
        dedupedInFlight: false,
        ttlRemainingSec: 0,
        fetchedAtUtc: '',
      },
      warnings: Array.from(new Set(warnings)),
      error: errMsg,
    };
  })();

  inFlightRequests.set(flightKey, task);
  try {
    return await task;
  } finally {
    inFlightRequests.delete(flightKey);
  }
}

export async function getVerifiedFundamentalsBatch(
  symbols: string[],
  options: {
    xbrlBySymbol?: Map<string, XbrlFiling[]>;
    forceRefresh?: boolean;
    forceBseProbe?: boolean;
    concurrency?: number;
    delayBetweenBatchesMs?: number;
    allowYahooSupplement?: boolean;
  } = {}
): Promise<{
  results: Record<string, VerifiedFundamentalResult>;
  succeeded: string[];
  failed: Array<{ symbol: string; error: string }>;
  cacheHits: number;
  liveFetches: number;
}> {
  const unique = Array.from(
    new Set(symbols.map((s) => normalizeSymbol(s)).filter(Boolean))
  );
  const concurrency = Math.min(3, Math.max(1, options.concurrency ?? 2));
  const delayMs = Math.max(150, options.delayBetweenBatchesMs ?? 350);

  const results: Record<string, VerifiedFundamentalResult> = {};
  const succeeded: string[] = [];
  const failed: Array<{ symbol: string; error: string }> = [];
  let cacheHits = 0;
  let liveFetches = 0;

  for (let i = 0; i < unique.length; i += concurrency) {
    const chunk = unique.slice(i, i + concurrency);
    const settled = await Promise.all(
      chunk.map((sym) =>
        getVerifiedFundamentals(sym, {
          xbrlFilings: options.xbrlBySymbol?.get(sym),
          forceRefresh: options.forceRefresh,
          forceBseProbe: options.forceBseProbe,
          allowYahooSupplement: options.allowYahooSupplement,
        })
      )
    );

    for (const res of settled) {
      results[res.symbol] = res;
      if (res.cacheMeta.fromCache) cacheHits += 1;
      else liveFetches += 1;

      if (res.payload) {
        succeeded.push(res.symbol);
      } else {
        failed.push({ symbol: res.symbol, error: res.error || 'Unavailable' });
      }
    }

    if (i + concurrency < unique.length) {
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }

  return { results, succeeded, failed, cacheHits, liveFetches };
}

export async function getLiveQuote(
  symbol: string,
  options?: { exchange?: 'AUTO' | 'NSE' | 'BSE'; bseScripCode?: string; forceRefresh?: boolean }
): Promise<ServiceResult<LiveQuote>> {
  return defaultIndianStockDataService.getLiveQuote(symbol, options);
}

export async function getHistoricalPrices(
  symbol: string,
  options?: { fromDate?: Date; toDate?: Date; series?: string[]; forceRefresh?: boolean }
): Promise<ServiceResult<HistoricalPriceBar[]>> {
  return defaultIndianStockDataService.getHistoricalPrices(symbol, options);
}

export async function evictFundamentalCache(symbol?: string): Promise<{ clearedCount: number }> {
  defaultIndianStockDataService.evictSymbol(symbol);
  if (symbol) {
    const sym = normalizeSymbol(symbol);
    const hadLru = payloadLruCache.has(sym);
    payloadLruCache.delete(sym);
    failureCooldownMap.delete(sym);
    const storeCleared = await evictIndianFundamentalsCacheStore(sym);
    return { clearedCount: Math.max(storeCleared, hadLru ? 1 : 0) };
  }

  const hadLruCount = payloadLruCache.size;
  payloadLruCache.clear();
  failureCooldownMap.clear();
  const storeCleared = await evictIndianFundamentalsCacheStore();
  return { clearedCount: Math.max(storeCleared, hadLruCount) };
}

export function getFundamentalServiceHealth(): FundamentalServiceHealth {
  const cache = loadIndianFundamentalsCache();
  return {
    cachedSymbolsCount: Math.max(Object.keys(cache).length, payloadLruCache.size),
    inFlightCount: inFlightRequests.size,
    metrics: { ...serviceMetrics },
    screenerRateLimit: getScreenerRateLimitState(),
    lruCache: defaultIndianStockDataService.getCacheHealth(),
    negativeCooldownSymbolsCount: failureCooldownMap.size,
  };
}

// Standalone execution: `npx tsx server/services/fundamentalService.ts TCS`
const isDirectExecution =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  Boolean(process.argv[1]) &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isDirectExecution) {
  const targetSymbol = normalizeSymbol(process.argv[2] || 'TCS');
  (async () => {
    const [fundRes, quoteRes, histRes] = await Promise.all([
      defaultIndianStockDataService.getFundamentals(targetSymbol),
      defaultIndianStockDataService.getLiveQuote(targetSymbol),
      defaultIndianStockDataService.getHistoricalPrices(targetSymbol, {
        fromDate: new Date(Date.now() - 30 * 86_400_000),
        toDate: new Date(),
      }),
    ]);

    console.log(
      JSON.stringify(
        {
          symbol: targetSymbol,
          fundamentals: fundRes.data
            ? {
                companyName: fundRes.data.companyName,
                peRatio: fundRes.data.peRatio,
                roePct: fundRes.data.roePct,
                rocePct: fundRes.data.rocePct,
                debtToEquity: fundRes.data.debtToEquity,
                quarterlyPeriods: fundRes.data.quarterlyResults.periods.slice(-4),
                balanceSheetPeriods: fundRes.data.balanceSheet.periods.slice(-4),
              }
            : { error: fundRes.error },
          liveQuote: quoteRes.data ?? { error: quoteRes.error },
          historicalBarsCount: histRes.data?.length ?? 0,
        },
        null,
        2
      )
    );
  })().catch((err) => {
    console.error('CLI error:', err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
