import fs from 'node:fs';
import path from 'node:path';
import type {
  FundamentalCoverage,
  FundamentalFinancialStatus,
  FundamentalFreshness,
  FundamentalMetricCheck,
  FundamentalMetricEvidence,
  FundamentalPeriodType,
  FundamentalReportingBasis,
  SevenMetricKey,
} from '../src/types/trading.ts';

export const LATEST_DATA_MAX_AGE_DAYS = 90;
export const DEFAULT_MAX_DATA_AGE_DAYS = 548;
export const CRORE_IN_INR = 1e7;

export const SEVEN_METRIC_KEYS: readonly SevenMetricKey[] = [
  'revenueGrowthPct',
  'profitGrowthPct',
  'roePct',
  'rocePct',
  'debtToEquity',
  'interestCoverage',
  'operatingCashFlowInr',
];

export interface SevenMetricThresholdConfig {
  min_revenue_growth_pct: number;
  min_profit_growth_pct: number;
  min_roe_pct: number;
  min_roce_pct: number;
  max_debt_to_equity: number;
  min_interest_coverage: number;
  require_positive_operating_cash_flow: boolean;
}

export const DEFAULT_SEVEN_METRIC_THRESHOLDS: SevenMetricThresholdConfig = {
  min_revenue_growth_pct: 0,
  min_profit_growth_pct: 10,
  min_roe_pct: 12,
  min_roce_pct: 12,
  max_debt_to_equity: 1,
  min_interest_coverage: 3,
  require_positive_operating_cash_flow: true,
};

let cachedAuditThresholds: SevenMetricThresholdConfig | null = null;
export function loadSevenMetricThresholds(rootDir = process.cwd()): SevenMetricThresholdConfig {
  if (rootDir === process.cwd() && cachedAuditThresholds) return cachedAuditThresholds;
  try {
    const p = path.join(rootDir, 'data', 'inputs', 'fundamental_thresholds.json');
    if (fs.existsSync(p)) {
      const parsed = JSON.parse(fs.readFileSync(p, 'utf-8')) as Partial<SevenMetricThresholdConfig>;
      const merged = { ...DEFAULT_SEVEN_METRIC_THRESHOLDS, ...parsed };
      if (rootDir === process.cwd()) cachedAuditThresholds = merged;
      return merged;
    }
  } catch {
    // fallback to canonical defaults
  }
  return DEFAULT_SEVEN_METRIC_THRESHOLDS;
}

export function isYahooFundamentalSourceLabel(sourceLabel: string): boolean {
  const s = (sourceLabel || '').toLowerCase();
  return s.includes('yahoo') || s.includes('yfinance') || s.includes('finance.yahoo.com');
}

export function isOfficialIndianSourceLabel(sourceLabel: string): boolean {
  const s = (sourceLabel || '').trim().toLowerCase();
  return s === 'nse xbrl' || s === 'bse official filing' || s === 'nse official shareholding xbrl';
}

export function isScreenerSourceLabel(sourceLabel: string): boolean {
  const s = (sourceLabel || '').trim().toLowerCase();
  return s === 'screener.in' || s === 'screener.in (secondary)';
}

export function isUntrustedQuoteOrProxySource(sourceLabel: string): boolean {
  const s = (sourceLabel || '').trim().toLowerCase();
  return (
    s.includes('bse live quote') ||
    s.includes('nse live quote') ||
    s === 'bse (.bo)' ||
    s.includes('moneycontrol') ||
    isYahooFundamentalSourceLabel(s)
  );
}

export function isValidOfficialSourceUrl(url: string | undefined): boolean {
  const raw = (url || '').trim();
  if (!raw || raw.includes('/x/x/')) return false;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (!host) return false;
    if (
      host.includes('screener.in') ||
      host.includes('yahoo.com') ||
      host.includes('moneycontrol.com')
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function isValidScreenerUrl(url: string | undefined): boolean {
  const raw = (url || '').trim();
  if (!raw) return false;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    return parsed.hostname.toLowerCase().includes('screener.in');
  } catch {
    return false;
  }
}

export function isValidReportingPeriod(period: string | undefined): boolean {
  const raw = (period || '').trim();
  if (!raw) return false;
  const upper = raw.toUpperCase();
  if (
    upper === 'N/A' ||
    upper === 'PERIOD N/A' ||
    upper === 'UNKNOWN' ||
    upper === 'NULL' ||
    upper === 'NONE' ||
    raw === '—' ||
    raw === '-'
  ) {
    return false;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    const ms = Date.parse(`${raw}T00:00:00Z`);
    return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === raw;
  }
  return /^(?:(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{4}|FY\s*\d{2,4}(?:-\d{2,4})?|Q[1-4]\s*FY\s*\d{2,4}|TTM(?:\s+.+)?)$/i.test(
    raw
  );
}

export function isValidPeriodType(
  periodType: FundamentalPeriodType | undefined
): periodType is Exclude<FundamentalPeriodType, 'UNKNOWN'> {
  return (
    periodType === 'ANNUAL' ||
    periodType === 'QUARTERLY' ||
    periodType === 'TTM' ||
    periodType === 'POINT_IN_TIME'
  );
}

export function isValidReportingBasis(
  basis: FundamentalReportingBasis | undefined
): basis is Exclude<FundamentalReportingBasis, 'UNKNOWN'> {
  return basis === 'CONSOLIDATED' || basis === 'STANDALONE';
}

export function isValidUnits(units: string | undefined): boolean {
  const raw = (units || '').trim();
  if (!raw) return false;
  const upper = raw.toUpperCase();
  return upper !== 'UNKNOWN' && upper !== 'N/A' && upper !== 'NONE';
}

export function isValidCalculationBasis(calculationBasis: string | undefined): boolean {
  const raw = (calculationBasis || '').trim();
  if (!raw) return false;
  const lower = raw.toLowerCase();
  if (
    lower.startsWith('blocked') ||
    lower.startsWith('missing') ||
    lower.startsWith('unavailable') ||
    lower === 'verified indian fundamental payload' ||
    lower === 'n/a' ||
    lower === 'unknown'
  ) {
    return false;
  }
  return true;
}

const NON_COMPARABLE_PROFIT_STATUSES = new Set([
  'TURNAROUND',
  'LOSS_REDUCTION',
  'LOSS_EXPANSION',
  'LOSS_UNCHANGED',
  'ZERO_PRIOR',
]);

const NON_COMPUTABLE_IC_STATUSES = new Set([
  'DEBT_FREE',
  'ZERO_INTEREST',
  'MISSING_EBIT',
  'MISSING_INTEREST',
  'UNAVAILABLE',
]);

export interface AuditSevenMetricInput {
  revenueGrowthPct: number | null | undefined;
  profitGrowthPct: number | null | undefined;
  roePct: number | null | undefined;
  rocePct: number | null | undefined;
  debtToEquity: number | null | undefined;
  interestCoverage: number | null | undefined;
  operatingCashFlowInr: number | null | undefined;
  metricEvidence?: Partial<Record<SevenMetricKey, FundamentalMetricEvidence>>;
  interestCoverageStatus?: string;
  profitGrowthClassification?: string;
  thresholds?: SevenMetricThresholdConfig;
  untrustedFallbackReason?: string;
  forceAllBlockedReason?: string;
}

export interface AuditSevenMetricResult {
  metricChecks: FundamentalMetricCheck[];
  passCount: number;
  failCount: number;
  blockedCount: number;
  verifiedFieldsCount: number;
  scorePct: number;
  availabilityStatus: FundamentalCoverage;
  financialStatus: FundamentalFinancialStatus;
  officialSourceVerified: boolean;
  hasSecondaryMetrics: boolean;
  missingCoreFields: SevenMetricKey[];
  verifiedValues: {
    revenueGrowthPct: number | null;
    profitGrowthPct: number | null;
    roePct: number | null;
    rocePct: number | null;
    debtToEquity: number | null;
    interestCoverage: number | null;
    operatingCashFlowInr: number | null;
  };
}

function formatSpecialBlockedStatus(
  key: SevenMetricKey,
  statusDetail: string | undefined
): string | null {
  if (!statusDetail) return null;
  if (key === 'interestCoverage') {
    if (statusDetail === 'DEBT_FREE') return 'Debt-Free (Zero Interest)';
    if (statusDetail === 'ZERO_INTEREST') return 'Zero Interest';
    if (statusDetail === 'MISSING_EBIT') return 'Missing EBIT';
    if (statusDetail === 'MISSING_INTEREST') return 'Missing Interest';
  } else if (key === 'profitGrowthPct') {
    if (statusDetail === 'TURNAROUND') return 'Turnaround (Loss to Profit)';
    if (statusDetail === 'LOSS_REDUCTION') return 'Loss Narrowed (Non-comparable)';
    if (statusDetail === 'LOSS_EXPANSION') return 'Loss Widened (Non-comparable)';
    if (statusDetail === 'LOSS_UNCHANGED') return 'Unchanged Loss (Non-comparable)';
    if (statusDetail === 'ZERO_PRIOR') return 'Non-comparable (Zero Prior)';
  }
  return null;
}

function formatInrCroreCompact(val: number): string {
  const cr = val / CRORE_IN_INR;
  return `₹${cr.toFixed(2)} Cr`;
}

/**
 * Evaluates all 7 required fundamental metrics strictly and independently using per-metric
 * `metricEvidence[key]` records—with zero global fallbacks across metrics or payload-level fields.
 * Screener.in metrics remain visible as secondary-only information (`BLOCKED` from official PASS/FAIL).
 */
export function auditSevenMetricProfile(input: AuditSevenMetricInput): AuditSevenMetricResult {
  const t = input.thresholds ?? loadSevenMetricThresholds();

  const defs: Array<{
    key: SevenMetricKey;
    label: string;
    rawValue: number | null | undefined;
    formatFn: (v: number) => string;
    thresholdLabel: string;
    defaultUnits: string;
    passFn: (v: number) => boolean;
  }> = [
    {
      key: 'revenueGrowthPct',
      label: 'Revenue Growth (YoY)',
      rawValue: input.revenueGrowthPct,
      formatFn: (v) => `${v.toFixed(2)}%`,
      thresholdLabel: `>= ${t.min_revenue_growth_pct}%`,
      defaultUnits: '%',
      passFn: (v) => v >= t.min_revenue_growth_pct,
    },
    {
      key: 'profitGrowthPct',
      label: 'Profit Growth (YoY)',
      rawValue: input.profitGrowthPct,
      formatFn: (v) => `${v.toFixed(2)}%`,
      thresholdLabel: `>= ${t.min_profit_growth_pct}%`,
      defaultUnits: '%',
      passFn: (v) => v >= t.min_profit_growth_pct,
    },
    {
      key: 'roePct',
      label: 'ROE',
      rawValue: input.roePct,
      formatFn: (v) => `${v.toFixed(2)}%`,
      thresholdLabel: `>= ${t.min_roe_pct}%`,
      defaultUnits: '%',
      passFn: (v) => v >= t.min_roe_pct,
    },
    {
      key: 'rocePct',
      label: 'ROCE',
      rawValue: input.rocePct,
      formatFn: (v) => `${v.toFixed(2)}%`,
      thresholdLabel: `>= ${t.min_roce_pct}%`,
      defaultUnits: '%',
      passFn: (v) => v >= t.min_roce_pct,
    },
    {
      key: 'debtToEquity',
      label: 'Debt / Equity',
      rawValue: input.debtToEquity,
      formatFn: (v) => v.toFixed(2),
      thresholdLabel: `<= ${t.max_debt_to_equity}`,
      defaultUnits: 'Ratio',
      passFn: (v) => v <= t.max_debt_to_equity,
    },
    {
      key: 'interestCoverage',
      label: 'Interest Coverage',
      rawValue: input.interestCoverage,
      formatFn: (v) => `${v.toFixed(2)}x`,
      thresholdLabel: `>= ${t.min_interest_coverage}x`,
      defaultUnits: 'x',
      passFn: (v) => v >= t.min_interest_coverage,
    },
    {
      key: 'operatingCashFlowInr',
      label: 'Operating Cash Flow',
      rawValue: input.operatingCashFlowInr,
      formatFn: (v) => formatInrCroreCompact(v),
      thresholdLabel: t.require_positive_operating_cash_flow ? '> 0' : 'Optional',
      defaultUnits: 'INR',
      passFn: (v) => !t.require_positive_operating_cash_flow || v > 0,
    },
  ];

  const metricChecks: FundamentalMetricCheck[] = defs.map((d) => {
    const ev = input.metricEvidence?.[d.key];
    const statusDetail =
      ev?.statusDetail ??
      (d.key === 'interestCoverage'
        ? input.interestCoverageStatus
        : d.key === 'profitGrowthPct'
          ? input.profitGrowthClassification
          : undefined);

    const rawFinite =
      typeof d.rawValue === 'number' && Number.isFinite(d.rawValue) ? d.rawValue : null;

    const isNegativeDebtToEquity = d.key === 'debtToEquity' && rawFinite !== null && rawFinite < 0;
    const isNonComparableProfit =
      d.key === 'profitGrowthPct' &&
      Boolean(statusDetail && NON_COMPARABLE_PROFIT_STATUSES.has(statusDetail));
    const isNonComputableIc =
      d.key === 'interestCoverage' &&
      (Boolean(statusDetail && NON_COMPUTABLE_IC_STATUSES.has(statusDetail)) ||
        (rawFinite === 999 &&
          typeof input.debtToEquity === 'number' &&
          Number.isFinite(input.debtToEquity) &&
          input.debtToEquity <= 0.02 &&
          !ev));

    const validNumericValue =
      rawFinite !== null && !isNegativeDebtToEquity && !isNonComparableProfit && !isNonComputableIc
        ? rawFinite
        : null;

    const evSource = (ev?.source || '').trim();
    const evSourceUrl = (ev?.sourceUrl || '').trim();
    const metricIsYahoo =
      isYahooFundamentalSourceLabel(evSource) || isYahooFundamentalSourceLabel(evSourceUrl);
    const metricIsScreener =
      !metricIsYahoo &&
      (isScreenerSourceLabel(evSource) || isValidScreenerUrl(evSourceUrl));

    if (input.forceAllBlockedReason) {
      return {
        key: d.key,
        label: d.label,
        value: null,
        formattedValue: 'Blocked',
        thresholdLabel: d.thresholdLabel,
        status: 'BLOCKED',
        auditClassification: 'BLOCKED',
        ...(statusDetail ? { statusDetail } : {}),
        period: '',
        periodType: 'UNKNOWN',
        source: metricIsYahoo
          ? 'Unverified (Yahoo Finance — Price Only)'
          : input.untrustedFallbackReason || 'Missing Source',
        sourceUrl: '',
        units: d.defaultUnits,
        basis: 'UNKNOWN',
        calculationBasis: input.forceAllBlockedReason,
      };
    }

    if (metricIsYahoo) {
      return {
        key: d.key,
        label: d.label,
        value: null,
        formattedValue: 'Blocked',
        thresholdLabel: d.thresholdLabel,
        status: 'BLOCKED',
        auditClassification: 'BLOCKED',
        ...(statusDetail ? { statusDetail } : {}),
        period: '',
        periodType: 'UNKNOWN',
        source: 'Unverified (Yahoo Finance — Price Only)',
        sourceUrl: '',
        units: ev?.units?.trim() || d.defaultUnits,
        basis: 'UNKNOWN',
        calculationBasis:
          'Blocked: Yahoo Finance is price-only and is never a verified fundamental source',
      };
    }

    if (metricIsScreener) {
      const specialLabel = formatSpecialBlockedStatus(d.key, statusDetail);
      const secondaryFormatted =
        specialLabel ??
        (validNumericValue !== null ? `${d.formatFn(validNumericValue)} (Secondary Only)` : 'Unavailable');
      const scrUrl = isValidScreenerUrl(evSourceUrl) ? evSourceUrl : '';
      const scrPeriod = isValidReportingPeriod(ev?.period) ? ev!.period.trim() : '';
      const scrPeriodType = isValidPeriodType(ev?.periodType) ? ev!.periodType : 'UNKNOWN';
      const scrBasis = isValidReportingBasis(ev?.basis) ? ev!.basis : 'UNKNOWN';
      const scrUnits = isValidUnits(ev?.units) ? ev!.units.trim() : d.defaultUnits;
      const scrCalc = ev?.calculationBasis?.trim()
        ? `Secondary only (not official filing): ${ev.calculationBasis.trim()}`
        : 'Secondary only (Screener.in — official filing evidence required)';

      return {
        key: d.key,
        label: d.label,
        value: null,
        formattedValue: secondaryFormatted,
        thresholdLabel: d.thresholdLabel,
        status: 'BLOCKED',
        auditClassification:
          validNumericValue !== null ? 'SECONDARY_ONLY' : specialLabel ? 'BLOCKED' : 'UNAVAILABLE',
        ...(statusDetail
          ? { statusDetail }
          : validNumericValue === null && !specialLabel
            ? { statusDetail: 'UNAVAILABLE' }
            : {}),
        period: scrPeriod,
        periodType: scrPeriodType,
        source: 'Screener.in (Secondary)',
        sourceUrl: scrUrl,
        units: scrUnits,
        basis: scrBasis,
        calculationBasis: scrCalc,
        ...(validNumericValue !== null ? { secondaryValue: validNumericValue } : {}),
        secondarySource: 'Screener.in (Secondary)',
      };
    }

    // Strict per-metric official evidence validation (no global fallback rescue)
    const missingRequirements: string[] = [];
    if (validNumericValue === null) {
      missingRequirements.push(
        isNonComparableProfit
          ? 'non-comparable profit'
          : isNonComputableIc
            ? 'non-computable interest coverage'
            : isNegativeDebtToEquity
              ? 'negative D/E'
              : 'missing/non-finite value'
      );
    }
    if (!ev) {
      missingRequirements.push('missing per-metric evidence');
    } else {
      if (!isOfficialIndianSourceLabel(evSource) || isUntrustedQuoteOrProxySource(evSource)) {
        missingRequirements.push('non-official or missing source identity');
      }
      if (!isValidOfficialSourceUrl(evSourceUrl)) {
        missingRequirements.push('missing/invalid official sourceUrl');
      }
      if (!(ev.filingReference || '').trim()) {
        missingRequirements.push('missing filingReference');
      }
      if (!isValidReportingPeriod(ev.period)) {
        missingRequirements.push('missing/invalid reporting period');
      }
      if (!isValidPeriodType(ev.periodType)) {
        missingRequirements.push('UNKNOWN periodType');
      }
      if (!isValidReportingBasis(ev.basis)) {
        missingRequirements.push('UNKNOWN basis');
      }
      if (!isValidUnits(ev.units)) {
        missingRequirements.push('missing units');
      }
      if (!isValidCalculationBasis(ev.calculationBasis)) {
        missingRequirements.push('missing calculationBasis');
      }
    }

    if (missingRequirements.length === 0 && ev && validNumericValue !== null) {
      const passed = d.passFn(validNumericValue);
      return {
        key: d.key,
        label: d.label,
        value: validNumericValue,
        formattedValue: d.formatFn(validNumericValue),
        thresholdLabel: d.thresholdLabel,
        status: passed ? 'PASS' : 'FAIL',
        auditClassification: passed ? 'PASS' : 'FAIL',
        ...(statusDetail ? { statusDetail } : {}),
        period: ev.period.trim(),
        periodType: ev.periodType,
        source: evSource,
        sourceUrl: evSourceUrl,
        filingReference: ev.filingReference!.trim(),
        units: ev.units.trim(),
        basis: ev.basis,
        calculationBasis: ev.calculationBasis.trim(),
      };
    }

    const specialLabel = formatSpecialBlockedStatus(d.key, statusDetail);
    const hasOwnEv = Boolean(ev);
    const hasNoFilingEvidence =
      !hasOwnEv || (evSource === '' && evSourceUrl === '' && !(ev?.filingReference || '').trim());
    const untrustedReason = input.untrustedFallbackReason || '';
    const isTrulyUnavailable =
      validNumericValue === null &&
      !specialLabel &&
      hasNoFilingEvidence &&
      !isYahooFundamentalSourceLabel(untrustedReason) &&
      !untrustedReason.toLowerCase().includes('live quote');
    const resolvedStatusDetail =
      statusDetail ?? (isTrulyUnavailable ? 'UNAVAILABLE' : undefined);

    return {
      key: d.key,
      label: d.label,
      value: null,
      formattedValue: specialLabel ?? (isTrulyUnavailable ? 'Unavailable' : 'Blocked'),
      thresholdLabel: d.thresholdLabel,
      status: 'BLOCKED',
      auditClassification: isTrulyUnavailable ? 'UNAVAILABLE' : 'BLOCKED',
      ...(resolvedStatusDetail ? { statusDetail: resolvedStatusDetail } : {}),
      period: hasOwnEv && isValidReportingPeriod(ev?.period) ? ev!.period.trim() : '',
      periodType: hasOwnEv && isValidPeriodType(ev?.periodType) ? ev!.periodType : 'UNKNOWN',
      source: hasOwnEv && evSource ? evSource : input.untrustedFallbackReason || 'Missing Source',
      sourceUrl: hasOwnEv && isValidOfficialSourceUrl(evSourceUrl) ? evSourceUrl : '',
      ...(hasOwnEv && ev?.filingReference?.trim()
        ? { filingReference: ev.filingReference.trim() }
        : {}),
      units: hasOwnEv && isValidUnits(ev?.units) ? ev!.units.trim() : d.defaultUnits,
      basis: hasOwnEv && isValidReportingBasis(ev?.basis) ? ev!.basis : 'UNKNOWN',
      calculationBasis: isTrulyUnavailable
        ? hasOwnEv && ev?.calculationBasis?.trim()
          ? `Unavailable (${ev.calculationBasis.trim()})`
          : 'Unavailable: not reported in current filing'
        : hasOwnEv
          ? `Blocked (${missingRequirements.join(', ')})${
              ev?.calculationBasis?.trim() ? `: ${ev.calculationBasis.trim()}` : ''
            }`
          : input.untrustedFallbackReason
            ? `Blocked: ${input.untrustedFallbackReason}`
            : 'Blocked: missing per-metric official evidence',
    };
  });

  const passCount = metricChecks.filter((c) => c.status === 'PASS').length;
  const failCount = metricChecks.filter((c) => c.status === 'FAIL').length;
  const blockedCount = metricChecks.filter(
    (c) => c.status === 'BLOCKED' || c.status === 'MISSING'
  ).length;
  const verifiedFieldsCount = metricChecks.filter(
    (c) => c.status === 'PASS' || c.status === 'FAIL'
  ).length;
  const missingCoreFields = metricChecks
    .filter((c) => c.status === 'BLOCKED' || c.status === 'MISSING')
    .map((c) => c.key as SevenMetricKey);
  const hasSecondaryMetrics = metricChecks.some(
    (c) => c.secondarySource === 'Screener.in (Secondary)' || isScreenerSourceLabel(c.source)
  );

  const availabilityStatus: FundamentalCoverage =
    verifiedFieldsCount === 0
      ? 'MISSING'
      : verifiedFieldsCount === SEVEN_METRIC_KEYS.length
        ? 'COMPLETE'
        : 'PARTIAL_DATA';

  const financialStatus: FundamentalFinancialStatus =
    blockedCount > 0 ? 'BLOCKED' : failCount > 0 ? 'FAIL' : 'PASS';

  const byKey = new Map(metricChecks.map((c) => [c.key, c]));

  return {
    metricChecks,
    passCount,
    failCount,
    blockedCount,
    verifiedFieldsCount,
    scorePct: Math.round((verifiedFieldsCount / SEVEN_METRIC_KEYS.length) * 100),
    availabilityStatus,
    financialStatus,
    officialSourceVerified: verifiedFieldsCount > 0,
    hasSecondaryMetrics,
    missingCoreFields,
    verifiedValues: {
      revenueGrowthPct: byKey.get('revenueGrowthPct')?.value ?? null,
      profitGrowthPct: byKey.get('profitGrowthPct')?.value ?? null,
      roePct: byKey.get('roePct')?.value ?? null,
      rocePct: byKey.get('rocePct')?.value ?? null,
      debtToEquity: byKey.get('debtToEquity')?.value ?? null,
      interestCoverage: byKey.get('interestCoverage')?.value ?? null,
      operatingCashFlowInr: byKey.get('operatingCashFlowInr')?.value ?? null,
    },
  };
}

export interface ClassifyFundamentalFreshnessInput {
  readonly ageDays: number | null;
  readonly maxDataAgeDays?: number | null;
  readonly bestPeriod?: string;
  readonly sourcesLabel: string;
  readonly newerXbrlNote?: string;
}

export interface FundamentalFreshnessClassification {
  readonly fundamentalFreshness: FundamentalFreshness;
  readonly fundamentalAgeDays: number | null;
  readonly maxDataAgeDays: number;
  readonly fundamentalRemark: string;
}

/**
 * Resolves the active maximum allowed fundamental data age in days from `fundamental_thresholds.json`,
 * falling back to `DEFAULT_MAX_DATA_AGE_DAYS` (548 days) and never dropping below the 90-day LATEST tier.
 */
export function resolveMaxDataAgeDays(maxDataAgeDays?: number | null): number {
  if (
    typeof maxDataAgeDays === 'number' &&
    Number.isFinite(maxDataAgeDays) &&
    maxDataAgeDays > 0
  ) {
    return Math.max(LATEST_DATA_MAX_AGE_DAYS, Math.round(maxDataAgeDays));
  }
  return DEFAULT_MAX_DATA_AGE_DAYS;
}

/**
 * Classifies fundamental data freshness strictly in alignment with `max_data_age_days`
 * from `fundamental_thresholds.json`:
 * - `LATEST`:   ageDays <= 90 days
 * - `OLD_3M`:   91 .. maxDataAgeDays (default 548 days)
 * - `STALE`:    ageDays > maxDataAgeDays (or missing/unverified period date)
 */
export function classifyFundamentalFreshness(
  input: ClassifyFundamentalFreshnessInput
): FundamentalFreshnessClassification {
  const effectiveMaxAgeDays = resolveMaxDataAgeDays(input.maxDataAgeDays);
  const periodLabel = input.bestPeriod || '';
  const xbrlNote = input.newerXbrlNote || '';

  if (input.ageDays === null || !Number.isFinite(input.ageDays)) {
    return {
      fundamentalFreshness: 'STALE',
      fundamentalAgeDays: null,
      maxDataAgeDays: effectiveMaxAgeDays,
      fundamentalRemark: `Old / Date Unverified (Period date missing · ${input.sourcesLabel}${xbrlNote})`,
    };
  }

  if (input.ageDays <= LATEST_DATA_MAX_AGE_DAYS) {
    return {
      fundamentalFreshness: 'LATEST',
      fundamentalAgeDays: input.ageDays,
      maxDataAgeDays: effectiveMaxAgeDays,
      fundamentalRemark: `Latest (<=90d · ${input.ageDays}d ago · Period ${periodLabel} · ${input.sourcesLabel})`,
    };
  }

  if (input.ageDays <= effectiveMaxAgeDays) {
    return {
      fundamentalFreshness: 'OLD_3M',
      fundamentalAgeDays: input.ageDays,
      maxDataAgeDays: effectiveMaxAgeDays,
      fundamentalRemark: `3+ Months Old (91–${effectiveMaxAgeDays}d · ${input.ageDays}d ago · Period ${periodLabel} · ${input.sourcesLabel}${xbrlNote})`,
    };
  }

  return {
    fundamentalFreshness: 'STALE',
    fundamentalAgeDays: input.ageDays,
    maxDataAgeDays: effectiveMaxAgeDays,
    fundamentalRemark: `Old / Stale (>${effectiveMaxAgeDays}d · ${input.ageDays}d ago · Period ${periodLabel} · ${input.sourcesLabel}${xbrlNote})`,
  };
}


/**
 * Recommended Picks may use current or older-but-within-policy fundamentals,
 * but must never admit stale or undated fundamental periods.
 */
export function isEligibleRecommendedPickFreshness(
  freshness: FundamentalFreshness
): boolean {
  return freshness === 'LATEST' || freshness === 'OLD_3M';
}
