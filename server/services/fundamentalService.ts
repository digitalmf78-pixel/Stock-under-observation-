import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { LRUCache } from 'lru-cache';
import {
  computeYoYPct,
  evaluateProfitGrowth,
  evictIndianFundamentalsCacheStore,
  fetchBseOfficialData,
  fetchTrustedIndianFundamentals,
  getScreenerRateLimitState,
  loadIndianFundamentalsCache,
  periodHeaderToIso,
  saveIndianFundamentalsEntry,
  type AnnualStatementYear,
  type IndianFundamentalsPayload,
  type ProfitGrowthClassification,
  type ProfitGrowthResult,
} from '../indianFundamentals.ts';

export {
  computeYoYPct,
  evaluateProfitGrowth,
  type ProfitGrowthClassification,
  type ProfitGrowthResult,
};
import {
  auditSevenMetricProfile,
  isOfficialIndianSourceLabel,
  isScreenerSourceLabel,
  isYahooFundamentalSourceLabel,
  loadSevenMetricThresholds,
  SEVEN_METRIC_KEYS,
} from '../fundamentalAudit.ts';
import type {
  FundamentalCoverage,
  FundamentalFinancialStatus,
  FundamentalMetricCheck,
  FundamentalMetricEvidence,
  FundamentalPeriodType,
  FundamentalReportingBasis,
  QuarterlyFinancialPoint,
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
import { normalizeUpstreamJsonError } from '../safeHttpJson.ts';
import { hasUnattemptedNseXbrlFiling } from '../fundamentalXbrlCache.ts';
import { selectOfficialMetricOverrides } from '../fundamentalMetricMerge.ts';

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
  | 'SECONDARY_ONLY'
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

function normalizeStatementLabel(label: string): string {
  return label.replace(/\+/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
}

function findRowNumber(
  rows: ParsedTableRow[],
  period: string,
  matchers: string[],
  exactFirst = false,
  excludeMatchers: string[] = []
): number | null {
  if (exactFirst) {
    for (const row of rows) {
      const norm = normalizeStatementLabel(row.label);
      if (excludeMatchers.some((ex) => norm.includes(ex))) continue;
      if (matchers.some((m) => norm === m)) {
        return row.valuesByPeriod[period] ?? null;
      }
    }
  }
  for (const row of rows) {
    const norm = normalizeStatementLabel(row.label);
    if (excludeMatchers.some((ex) => norm.includes(ex))) continue;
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

function isStandalonePeriodLabel(period: string): boolean {
  return /\(\s*S\s*\)/i.test(period);
}

function isAggregateOrTtmPeriod(period: string): boolean {
  const trimmed = period.trim();
  return /^\s*(TTM|12M|9M|6M|3M|FY)\b/i.test(trimmed) || /\bTTM\b/i.test(trimmed);
}

// Profit growth & YoY percentage helpers imported from `../indianFundamentals.ts` and re-exported above.

export type InterestCoverageStatus =
  | 'COMPUTED'
  | 'DEBT_FREE'
  | 'ZERO_INTEREST'
  | 'MISSING_EBIT'
  | 'MISSING_INTEREST'
  | 'MISSING_DATA';

export interface InterestCoverageResult {
  ratio: number | null;
  status: InterestCoverageStatus;
  statusDetail: string;
  formattedValue: string;
  calculationBasis: string;
  ebitCr: number | null;
  interestCr: number | null;
  period: string;
  periodType: FundamentalPeriodType;
}

const IMMATERIAL_INTEREST_CR = 0.05;

export function computePeriodEbitCr(params: {
  operatingProfitCr: number | null;
  depreciationCr: number | null;
  pbtCr: number | null;
  interestCr: number | null;
  isFinFormat?: boolean;
}): { ebitCr: number | null; ebitMethod: string | null } {
  const { operatingProfitCr, depreciationCr, pbtCr, interestCr, isFinFormat } = params;

  if (
    isFinFormat &&
    pbtCr !== null &&
    Number.isFinite(pbtCr) &&
    interestCr !== null &&
    Number.isFinite(interestCr) &&
    interestCr >= 0
  ) {
    return {
      ebitCr: pbtCr + interestCr,
      ebitMethod: 'PBT + Interest (Financing Format)',
    };
  }

  // Standard corporate P&L: Screener Operating Profit is EBITDA; actual Depreciation is required for EBIT
  if (
    operatingProfitCr !== null &&
    Number.isFinite(operatingProfitCr) &&
    depreciationCr !== null &&
    Number.isFinite(depreciationCr)
  ) {
    return {
      ebitCr: operatingProfitCr - depreciationCr,
      ebitMethod: 'Operating Profit - Depreciation',
    };
  }

  if (
    pbtCr !== null &&
    Number.isFinite(pbtCr) &&
    interestCr !== null &&
    Number.isFinite(interestCr) &&
    interestCr >= 0
  ) {
    return {
      ebitCr: pbtCr + interestCr,
      ebitMethod: 'PBT + Interest',
    };
  }

  return { ebitCr: null, ebitMethod: null };
}

export function computeInterestCoverage(params: {
  ebitCr: number | null;
  interestCr: number | null;
  totalDebtCr?: number | null;
  debtToEquity?: number | null;
  period?: string;
  periodType?: FundamentalPeriodType;
  ebitMethod?: string | null;
}): InterestCoverageResult {
  const {
    ebitCr,
    interestCr,
    totalDebtCr = null,
    debtToEquity = null,
    period = '',
    periodType = 'UNKNOWN',
    ebitMethod = null,
  } = params;
  const hasValidEbit = ebitCr !== null && Number.isFinite(ebitCr);
  const hasValidInterest = interestCr !== null && Number.isFinite(interestCr);
  const periodPrefix =
    periodType === 'QUARTERLY'
      ? `Latest Quarter (${period || 'Unknown'})`
      : periodType === 'ANNUAL'
        ? `Latest FY (${period || 'Unknown'})`
        : period
          ? `Period (${period})`
          : 'Statement period';

  const isDebtFree =
    (totalDebtCr !== null && Number.isFinite(totalDebtCr) && totalDebtCr <= 0.05) ||
    (debtToEquity !== null && Number.isFinite(debtToEquity) && debtToEquity <= 0.05);

  if (!hasValidInterest) {
    if (!hasValidEbit) {
      return {
        ratio: null,
        status: 'MISSING_DATA',
        statusDetail: 'MISSING_DATA',
        formattedValue: 'Unavailable',
        calculationBasis: `${periodPrefix}: EBIT and finance cost both unavailable`,
        ebitCr: null,
        interestCr: null,
        period,
        periodType,
      };
    }
    return {
      ratio: null,
      status: 'MISSING_INTEREST',
      statusDetail: 'MISSING_INTEREST',
      formattedValue: 'Missing Interest',
      calculationBasis: `${periodPrefix}: finance cost unavailable (never fabricated as positive or 999)`,
      ebitCr,
      interestCr: null,
      period,
      periodType,
    };
  }

  if (interestCr < 0) {
    return {
      ratio: null,
      status: isDebtFree ? 'DEBT_FREE' : 'ZERO_INTEREST',
      statusDetail: isDebtFree ? 'DEBT_FREE' : 'ZERO_INTEREST',
      formattedValue: isDebtFree ? 'Debt-Free (Zero Interest)' : 'Zero / Net-Credit Interest',
      calculationBasis: `${periodPrefix}: reported negative/net-credit finance cost (₹${interestCr.toFixed(2)} Cr); ratio not computed`,
      ebitCr: hasValidEbit ? ebitCr : null,
      interestCr,
      period,
      periodType,
    };
  }

  if (interestCr <= IMMATERIAL_INTEREST_CR) {
    const status: InterestCoverageStatus = isDebtFree ? 'DEBT_FREE' : 'ZERO_INTEREST';
    return {
      ratio: null,
      status,
      statusDetail: status,
      formattedValue: isDebtFree
        ? 'Debt-Free (Zero Interest)'
        : interestCr === 0
          ? 'Zero Interest'
          : 'Zero / Negligible Interest',
      calculationBasis: `${periodPrefix}: ${isDebtFree ? 'debt-free / ' : ''}zero or immaterial finance cost (₹${interestCr.toFixed(2)} Cr; no synthetic 999)`,
      ebitCr: hasValidEbit ? ebitCr : null,
      interestCr,
      period,
      periodType,
    };
  }

  if (!hasValidEbit) {
    return {
      ratio: null,
      status: 'MISSING_EBIT',
      statusDetail: 'MISSING_EBIT',
      formattedValue: 'Missing EBIT',
      calculationBasis: `${periodPrefix}: EBIT unavailable (depreciation or PBT missing; EBITDA not substituted)`,
      ebitCr: null,
      interestCr,
      period,
      periodType,
    };
  }

  const ratio = Number((ebitCr / interestCr).toFixed(2));
  return {
    ratio,
    status: 'COMPUTED',
    statusDetail: 'COMPUTED',
    formattedValue: `${ratio.toFixed(2)}x`,
    calculationBasis: `${periodType === 'QUARTERLY' ? 'Latest Quarter' : 'Latest FY'} EBIT${ebitMethod ? ` (${ebitMethod})` : ''} / Finance Costs (${period})`,
    ebitCr,
    interestCr,
    period,
    periodType,
  };
}

function findYoYPrevQuarter<T extends { period: string }>(records: T[]): T | null {
  if (records.length < 2) return null;
  const latest = records[records.length - 1];
  const latestIso = periodLabelToEndDate(latest.period);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(latestIso)) return null;
  const latestMs = Date.parse(`${latestIso}T00:00:00Z`);
  if (!Number.isFinite(latestMs)) return null;
  const latestStandalone = isStandalonePeriodLabel(latest.period);

  for (let i = records.length - 2; i >= 0; i--) {
    if (isStandalonePeriodLabel(records[i].period) !== latestStandalone) continue;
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
  const datedQuarters = screener.quarterlyResults.records
    .map((rec, idx) => {
      const iso = periodLabelToEndDate(rec.period);
      const ms = /^\d{4}-\d{2}-\d{2}$/.test(iso) ? Date.parse(`${iso}T00:00:00Z`) : NaN;
      return { rec, iso, ms, idx };
    })
    .filter((entry) => !isAggregateOrTtmPeriod(entry.rec.period) && Number.isFinite(entry.ms))
    .sort((a, b) => (a.ms !== b.ms ? a.ms - b.ms : a.idx - b.idx));

  const qRecords = datedQuarters.map((d) => d.rec);
  const qCount = qRecords.length;
  const latestQ = qCount >= 1 ? qRecords[qCount - 1] : null;
  const yoyPrevQ = findYoYPrevQuarter(qRecords);

  const latestQIso = latestQ ? periodLabelToEndDate(latestQ.period) : '';
  const latestQMs = /^\d{4}-\d{2}-\d{2}$/.test(latestQIso)
    ? Date.parse(`${latestQIso}T00:00:00Z`)
    : NaN;
  const latestQStandalone = latestQ ? isStandalonePeriodLabel(latestQ.period) : false;
  let prevConsecutiveQ = null;
  if (latestQ && Number.isFinite(latestQMs)) {
    for (let i = qCount - 2; i >= 0; i--) {
      if (isStandalonePeriodLabel(qRecords[i].period) !== latestQStandalone) continue;
      const candIso = periodLabelToEndDate(qRecords[i].period);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(candIso)) continue;
      const gap = (latestQMs - Date.parse(`${candIso}T00:00:00Z`)) / 86400000;
      if (gap >= 60 && gap <= 125) {
        prevConsecutiveQ = qRecords[i];
        break;
      }
    }
  }

  // Compute TTM EPS (sum of last 4 matching-basis quarters) & prior TTM EPS where available
  const sameBasisQuarters = latestQ
    ? qRecords.filter((r) => isStandalonePeriodLabel(r.period) === latestQStandalone)
    : qRecords;
  const epsVals = sameBasisQuarters.map((r) => r.eps);
  let epsTtmCurr: number | null = null;
  if (epsVals.length >= 4) {
    const last4 = epsVals.slice(-4);
    if (last4.every((v): v is number => v !== null)) {
      epsTtmCurr = Number(last4.reduce((a, b) => a + b, 0).toFixed(2));
    }
  }

  let epsTtmPrev: number | null = null;
  if (epsVals.length >= 8) {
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

  // Annual Profit & Loss + Cash Flow + Balance Sheet mapping (chronologically sorted, excluding TTM/partial)
  const datedPlPeriods = extractPeriodsFromRows(screener.profitLossRows)
    .map((period, idx) => {
      const iso = periodLabelToEndDate(period);
      const ms = /^\d{4}-\d{2}-\d{2}$/.test(iso) ? Date.parse(`${iso}T00:00:00Z`) : NaN;
      return { period, iso, ms, idx, standalone: isStandalonePeriodLabel(period) };
    })
    .filter((entry) => !isAggregateOrTtmPeriod(entry.period) && Number.isFinite(entry.ms))
    .sort((a, b) => (a.ms !== b.ms ? a.ms - b.ms : a.idx - b.idx));

  const bsByPeriod = new Map(screener.balanceSheet.records.map((r) => [r.period, r]));

  const mappedAnnualEntries = datedPlPeriods.slice(-5).map((entry) => {
    const period = entry.period;
    const salesCr = findRowNumber(
      screener.profitLossRows,
      period,
      ['sales', 'revenue', 'interest earned'],
      true
    );
    const opProfitCr = findRowNumber(
      screener.profitLossRows,
      period,
      ['operating profit', 'financing profit'],
      true
    );
    const interestCr = findRowNumber(
      screener.profitLossRows,
      period,
      ['interest', 'finance cost', 'finance costs', 'interest expense', 'interest expenses'],
      true,
      ['interest earned', 'interest income', 'interest received']
    );
    const depCr = findRowNumber(screener.profitLossRows, period, ['depreciation'], true);
    const pbtCr = findRowNumber(screener.profitLossRows, period, ['profit before tax']);
    const netProfitCr = findRowNumber(screener.profitLossRows, period, ['net profit'], true);
    const eps = findRowNumber(screener.profitLossRows, period, ['eps in rs', 'eps'], true);
    const ocfCr = findRowNumber(screener.cashFlowRows, period, ['cash from operating activit']);
    const fixedAssetsPurchasedCr = findRowNumber(screener.cashFlowRows, period, [
      'fixed assets purchased',
    ]);
    const bs = bsByPeriod.get(period);
    const equityCr =
      bs && bs.equityCapitalCr !== null && bs.reservesCr !== null
        ? bs.equityCapitalCr + bs.reservesCr
        : null;
    const { ebitCr, ebitMethod } = computePeriodEbitCr({
      operatingProfitCr: opProfitCr,
      depreciationCr: depCr,
      pbtCr,
      interestCr,
      isFinFormat,
    });
    const ebitdaCr =
      isFinFormat &&
      pbtCr !== null &&
      interestCr !== null &&
      interestCr >= 0 &&
      depCr !== null
        ? pbtCr + interestCr + depCr
        : opProfitCr;
    const fcfCr =
      ocfCr !== null && fixedAssetsPurchasedCr !== null
        ? ocfCr - Math.abs(fixedAssetsPurchasedCr)
        : null;

    return {
      period,
      iso: entry.iso,
      ms: entry.ms,
      standalone: entry.standalone,
      ebitMethod,
      annualYear: {
        asOfDate: entry.iso,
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
      } satisfies AnnualStatementYear,
    };
  });

  const annualYears: AnnualStatementYear[] = mappedAnnualEntries.map((m) => m.annualYear);

  const latestAnnualEntry =
    mappedAnnualEntries.length >= 1 ? mappedAnnualEntries[mappedAnnualEntries.length - 1] : undefined;
  let prevAnnualEntry: (typeof mappedAnnualEntries)[number] | undefined;
  if (latestAnnualEntry) {
    for (let i = mappedAnnualEntries.length - 2; i >= 0; i--) {
      const candidate = mappedAnnualEntries[i];
      if (candidate.standalone !== latestAnnualEntry.standalone) continue;
      const diffDays = (latestAnnualEntry.ms - candidate.ms) / 86400000;
      if (diffDays >= 340 && diffDays <= 390) {
        prevAnnualEntry = candidate;
        break;
      }
    }
  }

  const latestAnnual = latestAnnualEntry?.annualYear;
  const prevAnnual = prevAnnualEntry?.annualYear;
  const latestQPeriodIso = latestQIso;
  const yoyPrevQPeriodIso = yoyPrevQ ? periodLabelToEndDate(yoyPrevQ.period) : '';
  const annualPeriodIso = latestAnnual?.asOfDate || '';
  const prevAnnualPeriodIso = prevAnnual?.asOfDate || '';

  // Revenue Growth: strictly match comparable YoY quarters first; only fall back to annual YoY (~12m) when quarterly sales pair is missing.
  const hasQtrRevInputs = Boolean(
    latestQ && yoyPrevQ && latestQ.salesCr !== null && yoyPrevQ.salesCr !== null
  );
  const hasAnnualRevInputs = Boolean(
    latestAnnual &&
      prevAnnual &&
      latestAnnual.revenue !== null &&
      prevAnnual.revenue !== null
  );
  const revPeriodType: FundamentalPeriodType = hasQtrRevInputs
    ? 'QUARTERLY'
    : hasAnnualRevInputs
      ? 'ANNUAL'
      : 'UNKNOWN';
  const revPeriod =
    revPeriodType === 'QUARTERLY'
      ? latestQPeriodIso
      : revPeriodType === 'ANNUAL'
        ? annualPeriodIso
        : '';
  const latestQuarterlyRevGrowth =
    revPeriodType === 'QUARTERLY'
      ? computeYoYPct(latestQ!.salesCr, yoyPrevQ!.salesCr)
      : revPeriodType === 'ANNUAL'
        ? computeYoYPct(latestAnnual!.revenue, prevAnnual!.revenue)
        : null;
  const revCalcBasis =
    revPeriodType === 'QUARTERLY'
      ? latestQuarterlyRevGrowth !== null
        ? `YoY Quarterly Sales Growth (${latestQPeriodIso} vs ${yoyPrevQPeriodIso})`
        : `Non-comparable Quarterly Sales (prior ${yoyPrevQPeriodIso} <= 0)`
      : revPeriodType === 'ANNUAL'
        ? latestQuarterlyRevGrowth !== null
          ? `YoY Annual Sales Growth (${annualPeriodIso} vs ${prevAnnualPeriodIso})`
          : `Non-comparable Annual Sales (prior ${prevAnnualPeriodIso} <= 0)`
        : 'Unavailable on Screener statements';

  // Profit Growth: evaluate all sign combinations cleanly without fabricating positive % on loss reduction or turnaround.
  // Never fall back to annual profit growth when a comparable quarterly period pair already exists (even if turnaround/loss-reduction).
  const hasQtrProfitInputs = Boolean(
    latestQ && yoyPrevQ && latestQ.netProfitCr !== null && yoyPrevQ.netProfitCr !== null
  );
  const hasAnnualProfitInputs = Boolean(
    latestAnnual &&
      prevAnnual &&
      latestAnnual.netIncome !== null &&
      prevAnnual.netIncome !== null
  );
  const profitPeriodType: FundamentalPeriodType = hasQtrProfitInputs
    ? 'QUARTERLY'
    : hasAnnualProfitInputs
      ? 'ANNUAL'
      : 'UNKNOWN';
  const profitPeriod =
    profitPeriodType === 'QUARTERLY'
      ? latestQPeriodIso
      : profitPeriodType === 'ANNUAL'
        ? annualPeriodIso
        : '';
  const profitGrowthEval =
    profitPeriodType === 'QUARTERLY'
      ? evaluateProfitGrowth(latestQ!.netProfitCr, yoyPrevQ!.netProfitCr)
      : profitPeriodType === 'ANNUAL'
        ? evaluateProfitGrowth(latestAnnual!.netIncome, prevAnnual!.netIncome)
        : evaluateProfitGrowth(null, null);
  const latestQuarterlyProfitGrowth = profitGrowthEval.pct;
  const profitCalcBasis =
    profitPeriodType === 'UNKNOWN'
      ? 'Unavailable on Screener statements'
      : profitGrowthEval.comparable
        ? profitPeriodType === 'QUARTERLY'
          ? `YoY Quarterly Net Profit Growth (${latestQPeriodIso} vs ${yoyPrevQPeriodIso})`
          : `YoY Annual Net Profit Growth (${annualPeriodIso} vs ${prevAnnualPeriodIso})`
        : `${profitGrowthEval.label} (${profitPeriod} vs ${profitPeriodType === 'QUARTERLY' ? yoyPrevQPeriodIso : prevAnnualPeriodIso})`;

  // Interest Coverage: computed from actual EBIT & actual positive interest expense in an identified period (never 999)
  const latestBsRec =
    screener.balanceSheet.records.length > 0
      ? screener.balanceSheet.records[screener.balanceSheet.records.length - 1]
      : null;
  const bsPeriodIso = latestBsRec ? periodLabelToEndDate(latestBsRec.period) : '';

  const qEbit = latestQ
    ? computePeriodEbitCr({
        operatingProfitCr: latestQ.operatingProfitCr,
        depreciationCr: latestQ.depreciationCr,
        pbtCr: latestQ.pbtCr,
        interestCr: latestQ.interestCr,
        isFinFormat,
      })
    : { ebitCr: null, ebitMethod: null };

  const qIcResult = latestQ
    ? computeInterestCoverage({
        ebitCr: qEbit.ebitCr,
        interestCr: latestQ.interestCr,
        totalDebtCr: latestBsRec?.borrowingsCr ?? null,
        debtToEquity: screener.debtToEquity,
        period: latestQPeriodIso,
        periodType: 'QUARTERLY',
        ebitMethod: qEbit.ebitMethod,
      })
    : null;

  const annualIcResult = latestAnnual
    ? computeInterestCoverage({
        ebitCr:
          latestAnnual.ebit !== null && latestAnnual.ebit !== undefined
            ? latestAnnual.ebit / CRORE_IN_INR
            : null,
        interestCr:
          latestAnnual.interestExpense !== null && latestAnnual.interestExpense !== undefined
            ? latestAnnual.interestExpense / CRORE_IN_INR
            : null,
        totalDebtCr:
          latestAnnual.totalDebt !== null && latestAnnual.totalDebt !== undefined
            ? latestAnnual.totalDebt / CRORE_IN_INR
            : latestBsRec?.borrowingsCr ?? null,
        debtToEquity: screener.debtToEquity,
        period: annualPeriodIso,
        periodType: 'ANNUAL',
        ebitMethod: latestAnnualEntry?.ebitMethod ?? null,
      })
    : null;

  let icResult: InterestCoverageResult;
  if (
    qIcResult &&
    (qIcResult.status === 'COMPUTED' ||
      qIcResult.status === 'DEBT_FREE' ||
      qIcResult.status === 'ZERO_INTEREST')
  ) {
    icResult = qIcResult;
  } else if (
    annualIcResult &&
    (annualIcResult.status === 'COMPUTED' ||
      annualIcResult.status === 'DEBT_FREE' ||
      annualIcResult.status === 'ZERO_INTEREST' ||
      annualIcResult.status === 'MISSING_EBIT' ||
      annualIcResult.status === 'MISSING_INTEREST')
  ) {
    icResult = annualIcResult;
  } else if (qIcResult) {
    icResult = qIcResult;
  } else if (annualIcResult) {
    icResult = annualIcResult;
  } else {
    icResult = computeInterestCoverage({ ebitCr: null, interestCr: null });
  }

  const interestCoverage = icResult.ratio;
  const icPeriodType = icResult.periodType;
  const icPeriod = icResult.period;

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
      period: revPeriod,
      periodType: revPeriodType,
      source: latestQuarterlyRevGrowth !== null ? scrSourceLabel : '',
      sourceUrl: latestQuarterlyRevGrowth !== null ? screener.sourceUrl : '',
      units: '%',
      basis: reportingBasis,
      calculationBasis: revCalcBasis,
    },
    profitGrowthPct: {
      period: profitPeriod,
      periodType: profitPeriodType,
      source:
        latestQuarterlyProfitGrowth !== null || profitGrowthEval.classification !== 'MISSING'
          ? scrSourceLabel
          : '',
      sourceUrl:
        latestQuarterlyProfitGrowth !== null || profitGrowthEval.classification !== 'MISSING'
          ? screener.sourceUrl
          : '',
      units: '%',
      basis: reportingBasis,
      calculationBasis: profitCalcBasis,
      statusDetail: profitGrowthEval.classification,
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
      source: scrSourceLabel,
      sourceUrl: screener.sourceUrl,
      units: 'x',
      basis: reportingBasis,
      calculationBasis: icResult.calculationBasis,
      statusDetail: icResult.status,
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

  const quarterlyHistory: QuarterlyFinancialPoint[] | undefined = (() => {
    const filtered = datedQuarters
      .filter((d) => !latestQ || isStandalonePeriodLabel(d.rec.period) === latestQStandalone)
      .slice(-8)
      .map((d) => {
        const salesCr = d.rec.salesCr;
        const operatingProfitCr = d.rec.operatingProfitCr;
        let opmPct = d.rec.opmPct;
        if (opmPct === null && operatingProfitCr !== null && salesCr !== null && salesCr > 0) {
          opmPct = Number(((operatingProfitCr / salesCr) * 100).toFixed(2));
        }
        return {
          period: d.iso,
          label: d.rec.period.replace(/\s*\([CS]\)\s*/i, '').trim(),
          salesCr,
          operatingProfitCr,
          opmPct,
          netProfitCr: d.rec.netProfitCr,
          eps: d.rec.eps,
          source: scrSourceLabel,
          basis: reportingBasis,
        } satisfies QuarterlyFinancialPoint;
      })
      .filter(
        (q) =>
          q.salesCr !== null ||
          q.operatingProfitCr !== null ||
          q.netProfitCr !== null ||
          q.eps !== null
      );
    return filtered.length > 0 ? filtered : undefined;
  })();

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
    quarterlyHistory,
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
    profitGrowthClassification: profitGrowthEval.classification,
    debtToEquity: screener.debtToEquity,
    interestCoverage,
    interestCoverageStatus: icResult.status,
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
    isFinancingFormat: isFinFormat,
    metricEvidence,
    fetchedAtUtc: screener.fetchedAtUtc,
  };
}

export {
  isYahooFundamentalSourceLabel,
  isOfficialIndianSourceLabel,
  isScreenerSourceLabel,
};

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
  const sevenKeys = [...SEVEN_METRIC_KEYS];

  if (!payload) {
    const emptyAudit = auditSevenMetricProfile({
      revenueGrowthPct: null,
      profitGrowthPct: null,
      roePct: null,
      rocePct: null,
      debtToEquity: null,
      interestCoverage: null,
      operatingCashFlowInr: null,
      thresholds: t,
      untrustedFallbackReason: 'No verified fundamental record available',
      forceAllBlockedReason: 'No verified fundamental record available',
    });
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
      metricChecks: emptyAudit.metricChecks,
    };
  }

  const { bseFilingVerified, bseQuoteMapped } = resolvePayloadBseProvenance(payload);
  const metricEvEntries = Object.values(payload.metricEvidence ?? {});
  const hasMetricOfficialEvidence = metricEvEntries.some((ev) =>
    isOfficialIndianSourceLabel(ev?.source || '')
  );
  const hasMetricSecondaryEvidence = metricEvEntries.some((ev) =>
    isScreenerSourceLabel(ev?.source || '')
  );

  const hasNseXbrlClaim =
    payload.sources.includes('NSE XBRL') ||
    (Boolean(payload.officialFilingUrl) &&
      (payload.officialFilingSource || '').toLowerCase().includes('nse'));
  const hasOfficialClaim = hasNseXbrlClaim || bseFilingVerified || hasMetricOfficialEvidence;
  const secondarySourceVerified =
    payload.sources.some((s) => isScreenerSourceLabel(s)) ||
    isScreenerSourceLabel(payload.source) ||
    hasMetricSecondaryEvidence;
  const trustedClaimedSource = hasOfficialClaim || secondarySourceVerified;

  const yahooOnlyOrUntrusted =
    !trustedClaimedSource &&
    (payload.sources.some((s) => isYahooFundamentalSourceLabel(s)) ||
      isYahooFundamentalSourceLabel(payload.source) ||
      isYahooFundamentalSourceLabel(payload.sourceUrl));

  const anomalies: string[] = [];
  if (yahooOnlyOrUntrusted) {
    anomalies.push('Yahoo Finance is permitted for live price only and is not a verified fundamental source.');
  } else if (!trustedClaimedSource) {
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
  const untrustedFallbackReason = yahooOnlyOrUntrusted
    ? 'Unverified (Yahoo Finance — Price Only)'
    : !trustedClaimedSource && bseQuoteMapped
      ? 'Unverified (BSE Live Quote Only)'
      : 'Missing Source';

  const forceAllBlockedReason = yahooOnlyOrUntrusted
    ? 'Yahoo Finance is permitted for live price only and is not a verified fundamental source.'
    : !trustedClaimedSource
      ? bseQuoteMapped
        ? 'Blocked: BSE Live Quote alone does not constitute official financial statement evidence'
        : 'Blocked: missing verified official filing source'
      : undefined;

  const audit = auditSevenMetricProfile({
    revenueGrowthPct: payload.revenueGrowthPct,
    profitGrowthPct: payload.profitGrowthPct,
    roePct: payload.roePct,
    rocePct: payload.rocePct,
    debtToEquity: payload.debtToEquity,
    interestCoverage: payload.interestCoverage,
    operatingCashFlowInr: payload.operatingCashFlowInr,
    metricEvidence: payload.metricEvidence,
    interestCoverageStatus: payload.interestCoverageStatus,
    profitGrowthClassification: payload.profitGrowthClassification,
    thresholds: t,
    untrustedFallbackReason,
    forceAllBlockedReason,
  });

  const effectiveSecondaryVerified = secondarySourceVerified || audit.hasSecondaryMetrics;
  const officialSourceVerified = audit.officialSourceVerified;
  const trustedIndianSource = officialSourceVerified || effectiveSecondaryVerified;

  let periodAgeDays: number | null = null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(payload.financialPeriodEnd)) {
    const ts = Date.parse(`${payload.financialPeriodEnd}T00:00:00Z`);
    if (Number.isFinite(ts)) {
      periodAgeDays = Math.max(0, Math.round((Date.now() - ts) / 86400000));
    }
  }

  let status: FundamentalVerificationStatus;
  if (
    yahooOnlyOrUntrusted ||
    (!trustedIndianSource && anomalies.length > 0)
  ) {
    status = 'BLOCKED';
  } else if (staleFallback) {
    status = 'STALE_CACHE';
  } else if (audit.blockedCount === 0 && audit.verifiedFieldsCount === sevenKeys.length) {
    status = 'VERIFIED';
  } else if (audit.verifiedFieldsCount > 0) {
    status = 'PARTIAL';
  } else if (effectiveSecondaryVerified) {
    // Screener.in secondary-only evidence can NEVER produce 'VERIFIED' or 'PASS'
    status = 'SECONDARY_ONLY';
  } else {
    status = 'BLOCKED';
  }

  return {
    status,
    availabilityStatus: audit.availabilityStatus,
    financialStatus: audit.financialStatus,
    scorePct: audit.scorePct,
    verifiedFieldsCount: audit.verifiedFieldsCount,
    totalCoreFields: sevenKeys.length,
    missingCoreFields: audit.missingCoreFields,
    anomalies,
    periodAgeDays,
    trustedIndianSource,
    officialSourceVerified,
    secondarySourceVerified: effectiveSecondaryVerified,
    bseFilingVerified,
    bseQuoteMapped,
    reportingBasis: defaultBasis,
    metricChecks: audit.metricChecks,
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
    if (
      Number.isFinite(ageMs) &&
      ageMs >= 0 &&
      ageMs < ttlMs &&
      hasTrusted &&
      !hasUnattemptedNseXbrlFiling(options.xbrlFilings, cachedEntry)
    ) {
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
      warnings.push(
        `nse-bse-api live quote unavailable (${normalizeUpstreamJsonError(
          quoteRes.error,
          'NSE/BSE Quote'
        )}); using Screener price.`
      );
    }

    if (screenerRes.ok && screenerRes.data) {
      payload = mapScreenerToIndianPayload(screenerRes.data, quoteRes.data);
    } else {
      upstreamError = normalizeUpstreamJsonError(
        screenerRes.error || 'screener-india fetch failed',
        'Screener.in'
      );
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
          const officialMetricOverrides = basisCompatible
            ? selectOfficialMetricOverrides(
                legacyIndian,
                verifyFundamentalIntegrity(legacyIndian).metricChecks
              )
            : { values: {}, evidence: {} };
          const mergedEvidence: Partial<Record<SevenMetricKey, FundamentalMetricEvidence>> = {
            ...(payload.metricEvidence ?? {}),
            ...officialMetricOverrides.evidence,
          };
          payload = {
            ...payload,
            sources: mergedSources,
            source: mergedSources.join(' + '),
            reportingBasis: pBasis !== 'UNKNOWN' ? pBasis : lBasis,
            financialPeriodEnd: payload.financialPeriodEnd || (basisCompatible ? legacyIndian.financialPeriodEnd : ''),
            publicationDate: legacyIndian.publicationDate ?? payload.publicationDate,
            officialFilingUrl: legacyIndian.officialFilingUrl ?? payload.officialFilingUrl,
            officialFilingSource: legacyIndian.officialFilingSource ?? payload.officialFilingSource,
            xbrlAttemptedFilingUrl:
              legacyIndian.xbrlAttemptedFilingUrl ?? payload.xbrlAttemptedFilingUrl,
            bseFilingVerified: Boolean(payload.bseFilingVerified || legacyIndian.bseFilingVerified),
            bseQuoteMapped: Boolean(payload.bseQuoteMapped || legacyIndian.bseQuoteMapped),
            bseFilingPeriod: payload.bseFilingPeriod || legacyIndian.bseFilingPeriod,
            providerSector: payload.providerSector || legacyIndian.providerSector,
            bseScripCode: payload.bseScripCode || legacyIndian.bseScripCode,
            nextEarningsDate: legacyIndian.nextEarningsDate ?? payload.nextEarningsDate,
            isEarningsDateEstimate:
              legacyIndian.nextEarningsDate
                ? legacyIndian.isEarningsDateEstimate ?? false
                : payload.isEarningsDateEstimate,
            resultDateStatus:
              legacyIndian.nextEarningsDate
                ? legacyIndian.resultDateStatus ?? 'OFFICIAL'
                : payload.resultDateStatus,
            resultDateSource:
              legacyIndian.nextEarningsDate
                ? legacyIndian.resultDateSource ?? 'BSE Forthcoming Results'
                : payload.resultDateSource,
            resultDateUpdatedUtc:
              legacyIndian.resultDateUpdatedUtc ?? payload.resultDateUpdatedUtc,
            quarterlyHistory:
              basisCompatible
                ? payload.quarterlyHistory ?? legacyIndian.quarterlyHistory
                : payload.quarterlyHistory,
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
          // An officially evidenced XBRL value supersedes the secondary value
          // for that same metric; BLOCKED/secondary metrics remain untouched.
          payload = {
            ...payload,
            ...officialMetricOverrides.values,
            metricEvidence: mergedEvidence,
          };
        }
      } catch (err) {
        if (!payload) {
          upstreamError =
            upstreamError || normalizeUpstreamJsonError(err, 'Indian fundamentals');
        }
      }
    } else if (payload && options.forceBseProbe !== false && !payload.nextEarningsDate) {
      try {
        const bse = await fetchBseOfficialData(sym, payload.bseScripCode, {
          scripCode: payload.bseScripCode,
        });
        if (bse?.nextEarningsDate) {
          payload = {
            ...payload,
            bseScripCode: payload.bseScripCode || bse.scripCode,
            bseQuoteMapped: Boolean(payload.bseQuoteMapped || bse.hasQuoteEvidence),
            bseFilingVerified: Boolean(payload.bseFilingVerified || bse.hasFilingEvidence),
            nextEarningsDate: bse.nextEarningsDate,
            isEarningsDateEstimate: false,
            resultDateStatus: 'OFFICIAL',
            resultDateSource: 'BSE Forthcoming Results',
            resultDateUpdatedUtc: new Date().toISOString(),
          };
        }
      } catch {
        // ignore optional BSE forthcoming probe error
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
