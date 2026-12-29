export interface CasebookOutcomeFields {
  forwardOutcome5dPct: number | null;
  maxAdverseExcursionPct: number | null;
  forwardOutcomeMaturityDate: string | null;
  sampleFlag: string;
  lowSample: boolean;
}

function isIsoCalendarDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value + 'T00:00:00.000Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/**
 * Hide forward-looking results until their maturity date is inside the
 * caller's point-in-time cutoff. Case metadata remains available for analogs.
 * Invalid or absent cutoffs/maturity dates fail closed.
 */
export function maskImmatureCasebookOutcomes<T extends CasebookOutcomeFields>(
  row: T,
  cutoffDate?: string,
): T {
  if (!cutoffDate) return row;
  const maturityDate = row.forwardOutcomeMaturityDate;
  if (isIsoCalendarDate(cutoffDate) && isIsoCalendarDate(maturityDate) && maturityDate <= cutoffDate) {
    return row;
  }
  return {
    ...row,
    forwardOutcome5dPct: null,
    maxAdverseExcursionPct: null,
    sampleFlag: 'LOW_SAMPLE',
    lowSample: true,
  };
}
