import type { EpsPairProvenance } from '../src/types/trading.ts';

export function mergeEpsPairProvenance(
  incomingHasValue: boolean,
  incoming: EpsPairProvenance | undefined,
  retainedHasValue: boolean,
  previous: EpsPairProvenance | undefined,
): EpsPairProvenance | undefined {
  if (incomingHasValue) return incoming ? { ...incoming, status: 'REFRESHED' } : undefined;
  if (retainedHasValue && previous) return { ...previous, status: 'RETAINED' };
  return undefined;
}
