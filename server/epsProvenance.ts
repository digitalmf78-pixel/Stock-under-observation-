import type { EpsFieldProvenance } from '../src/types/trading.ts';

export function mergeEpsFieldProvenance(
  incomingHasValue: boolean,
  incoming: EpsFieldProvenance | undefined,
  retainedHasValue: boolean,
  previous: EpsFieldProvenance | undefined,
): EpsFieldProvenance | undefined {
  if (incomingHasValue) return incoming ? { ...incoming } : undefined;
  if (retainedHasValue && previous) return { ...previous, status: 'RETAINED' };
  return undefined;
}

/** The existing NSE XBRL parser's adjacent-quarter interval. */
export function isAdjacentEpsQuarter(current: string, previous: string): boolean {
  const parse = (date: string): number => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return NaN;
    const ms = Date.parse(`${date}T00:00:00Z`);
    return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === date ? ms : NaN;
  };
  const days = (parse(current) - parse(previous)) / 86400000;
  return days >= 80 && days <= 115;
}

interface QuarterlyEpsPair {
  epsCurr?: number | null;
  epsPrev?: number | null;
  epsCurrPeriod?: string;
  epsPrevPeriod?: string;
  epsCurrProvenance?: EpsFieldProvenance;
  epsPrevProvenance?: EpsFieldProvenance;
}

/** Merge a complete source pair, never refill a rejected prior EPS from another record. */
export function mergeQuarterlyEpsPair(incoming: QuarterlyEpsPair, existing: QuarterlyEpsPair) {
  const finite = (value: number | null | undefined): value is number =>
    typeof value === 'number' && Number.isFinite(value);
  const useIncoming = finite(incoming.epsCurr);
  const pair = useIncoming ? incoming : existing;
  const epsCurr = finite(pair.epsCurr) ? pair.epsCurr : null;
  const epsCurrPeriod = epsCurr !== null ? pair.epsCurrPeriod || '' : '';
  const validPrevious = epsCurr !== null && finite(pair.epsPrev) &&
    isAdjacentEpsQuarter(epsCurrPeriod, pair.epsPrevPeriod || '') &&
    (!pair.epsCurrProvenance || pair.epsCurrProvenance.reportingPeriod === epsCurrPeriod) &&
    (!pair.epsPrevProvenance || pair.epsPrevProvenance.reportingPeriod === pair.epsPrevPeriod) &&
    (!pair.epsCurrProvenance || !pair.epsPrevProvenance ||
      pair.epsCurrProvenance.source === pair.epsPrevProvenance.source);
  return {
    epsCurr,
    epsCurrPeriod,
    epsCurrProvenance: mergeEpsFieldProvenance(
      useIncoming, incoming.epsCurrProvenance, epsCurr !== null, existing.epsCurrProvenance),
    epsPrev: validPrevious ? pair.epsPrev! : null,
    epsPrevPeriod: validPrevious ? pair.epsPrevPeriod! : '',
    epsPrevProvenance: validPrevious ? mergeEpsFieldProvenance(
      useIncoming, incoming.epsPrevProvenance, true, existing.epsPrevProvenance) : undefined,
  };
}
