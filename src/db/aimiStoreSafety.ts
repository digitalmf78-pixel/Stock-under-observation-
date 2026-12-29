export interface CasebookOutcomeFields {
  forwardOutcome5dPct: number | null;
  maxAdverseExcursionPct: number | null;
  forwardOutcomeMaturityDate: string | null;
  sampleFlag: string;
  lowSample: boolean;
}

/**
 * Hide forward-looking results until their maturity date is inside the
 * caller's point-in-time cutoff. Case metadata remains available for analogs.
 */
export function maskImmatureCasebookOutcomes<T extends CasebookOutcomeFields>(
  row: T,
  cutoffDate?: string,
): T {
  if (!cutoffDate) return row;
  const maturityDate = row.forwardOutcomeMaturityDate;
  if (maturityDate && /^\d{4}-\d{2}-\d{2}$/.test(maturityDate) && maturityDate <= cutoffDate) {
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
