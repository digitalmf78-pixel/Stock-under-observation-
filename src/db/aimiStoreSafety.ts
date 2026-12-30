import crypto from 'node:crypto';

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
  if (!cutoffDate) {
    return {
      ...row,
      forwardOutcome5dPct: null,
      maxAdverseExcursionPct: null,
      sampleFlag: 'LOW_SAMPLE',
      lowSample: true,
    };
  }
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

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return Object.fromEntries(Object.keys(record).sort().map((key) => [key, canonicalize(record[key])]));
  }
  return value;
}

export function createCanonicalContentHash(value: unknown): string {
  const serialized = JSON.stringify(canonicalize(value));
  if (serialized === undefined) throw new Error('CONTENT_HASH_VALUE_NOT_SERIALIZABLE');
  return crypto.createHash('sha256').update(serialized).digest('hex');
}


export interface CanonicalAimiEventContent {
  eventKey: string;
  eventType: string;
  symbol: string | null;
  asOfDate: string;
  source: string;
  severity: string;
  payloadJson: Record<string, unknown>;
}

/** Compare pre-content_hash rows using the exact canonical event contract used by new writes. */
export function isLegacyAimiEventReplay(
  existing: CanonicalAimiEventContent,
  expected: CanonicalAimiEventContent,
): boolean {
  const canonicalExisting: CanonicalAimiEventContent = {
    eventKey: existing.eventKey,
    eventType: existing.eventType,
    symbol: existing.symbol ? existing.symbol.toUpperCase() : null,
    asOfDate: existing.asOfDate,
    source: existing.source,
    severity: existing.severity || 'INFO',
    payloadJson: existing.payloadJson ?? {},
  };
  return createCanonicalContentHash(canonicalExisting) === createCanonicalContentHash(expected);
}
