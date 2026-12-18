import type {
  FundamentalMetricCheck,
  FundamentalMetricEvidence,
  SevenMetricKey,
} from '../src/types/trading.ts';
import { isOfficialIndianSourceLabel } from './fundamentalAudit.ts';

export interface OfficialMetricPayload {
  revenueGrowthPct: number | null;
  profitGrowthPct: number | null;
  roePct: number | null;
  rocePct: number | null;
  debtToEquity: number | null;
  interestCoverage: number | null;
  operatingCashFlowInr: number | null;
  metricEvidence?: Partial<Record<SevenMetricKey, FundamentalMetricEvidence>>;
}

export interface OfficialMetricOverrides {
  values: Partial<Record<SevenMetricKey, number>>;
  evidence: Partial<Record<SevenMetricKey, FundamentalMetricEvidence>>;
}

const SEVEN_KEYS: readonly SevenMetricKey[] = [
  'revenueGrowthPct',
  'profitGrowthPct',
  'roePct',
  'rocePct',
  'debtToEquity',
  'interestCoverage',
  'operatingCashFlowInr',
];

function finiteOrNull(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function hasAnyOfficialMetricEvidence(
  metricEvidence: Partial<Record<SevenMetricKey, FundamentalMetricEvidence>> | undefined
): boolean {
  if (!metricEvidence) return false;
  return SEVEN_KEYS.some((key) =>
    isOfficialIndianSourceLabel(metricEvidence[key]?.source ?? '')
  );
}

/**
 * Merges a single fundamental metric paired with its provenance evidence.
 * Secondary sources (e.g. Screener.in (Secondary)) must never overwrite or clear
 * verified official NSE XBRL / BSE Official Filing metric values or evidence.
 */
export function selectPreservedFundamentalMetric(params: {
  incomingValue: number | null | undefined;
  incomingEvidence: FundamentalMetricEvidence | undefined;
  existingValue: number | null | undefined;
  existingEvidence: FundamentalMetricEvidence | undefined;
}): { value: number | null; evidence: FundamentalMetricEvidence | undefined } {
  const finiteExisting = finiteOrNull(params.existingValue);
  const finiteIncoming = finiteOrNull(params.incomingValue);
  const existingOfficial = isOfficialIndianSourceLabel(params.existingEvidence?.source ?? '');
  const incomingOfficial = isOfficialIndianSourceLabel(params.incomingEvidence?.source ?? '');

  if (existingOfficial && finiteExisting !== null && !incomingOfficial) {
    return { value: finiteExisting, evidence: params.existingEvidence };
  }

  if (finiteIncoming !== null) {
    return {
      value: finiteIncoming,
      evidence: params.incomingEvidence ?? params.existingEvidence,
    };
  }

  if (params.incomingEvidence && (!existingOfficial || incomingOfficial)) {
    return { value: null, evidence: params.incomingEvidence };
  }

  if (finiteExisting !== null || params.existingEvidence) {
    return { value: finiteExisting, evidence: params.existingEvidence };
  }

  return { value: null, evidence: undefined };
}

export function mergeSevenMetricsWithOfficialPreservation(params: {
  incomingValues: Partial<Record<SevenMetricKey, number | null | undefined>>;
  incomingEvidence: Partial<Record<SevenMetricKey, FundamentalMetricEvidence>> | undefined;
  existingValues: Partial<Record<SevenMetricKey, number | null | undefined>>;
  existingEvidence: Partial<Record<SevenMetricKey, FundamentalMetricEvidence>> | undefined;
}): {
  values: Record<SevenMetricKey, number | null>;
  metricEvidence: Partial<Record<SevenMetricKey, FundamentalMetricEvidence>> | undefined;
} {
  const values = {} as Record<SevenMetricKey, number | null>;
  const evidenceMap: Partial<Record<SevenMetricKey, FundamentalMetricEvidence>> = {};
  let hasEvidence = false;

  for (const key of SEVEN_KEYS) {
    const merged = selectPreservedFundamentalMetric({
      incomingValue: params.incomingValues[key],
      incomingEvidence: params.incomingEvidence?.[key],
      existingValue: params.existingValues[key],
      existingEvidence: params.existingEvidence?.[key],
    });
    values[key] = merged.value;
    if (merged.evidence) {
      evidenceMap[key] = merged.evidence;
      hasEvidence = true;
    }
  }

  return {
    values,
    metricEvidence: hasEvidence ? evidenceMap : undefined,
  };
}

/**
 * Select only per-metric values already accepted by the strict integrity audit.
 * PASS and FAIL are both official, evidenced observations; BLOCKED/MISSING
 * secondary or incomplete evidence is never promoted.
 */
export function selectOfficialMetricOverrides(
  payload: OfficialMetricPayload,
  checks: readonly Pick<FundamentalMetricCheck, 'key' | 'status'>[]
): OfficialMetricOverrides {
  const values: Partial<Record<SevenMetricKey, number>> = {};
  const evidence: Partial<Record<SevenMetricKey, FundamentalMetricEvidence>> = {};

  for (const check of checks) {
    if (check.status !== 'PASS' && check.status !== 'FAIL') continue;
    const key = check.key as SevenMetricKey;
    const value = payload[key];
    const metricEvidence = payload.metricEvidence?.[key];
    if (typeof value !== 'number' || !Number.isFinite(value) || !metricEvidence) continue;
    values[key] = value;
    evidence[key] = metricEvidence;
  }

  return { values, evidence };
}

