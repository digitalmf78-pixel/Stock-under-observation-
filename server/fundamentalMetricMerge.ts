import type {
  FundamentalMetricCheck,
  FundamentalMetricEvidence,
  SevenMetricKey,
} from '../src/types/trading.ts';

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
