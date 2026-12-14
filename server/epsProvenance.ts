import type { EpsPairProvenance } from '../src/types/trading.ts';

export function mergeEpsPairProvenance(
  incomingHasValue: boolean,
  incoming: EpsPairProvenance | undefined,
  retainedHasValue: boolean,
  previous: EpsPairProvenance | undefined,
): EpsPairProvenance | undefined {
  if (incomingHasValue && incoming) return { ...incoming, status: 'REFRESHED' };
  if (retainedHasValue && previous) return { ...previous, status: 'RETAINED' };
  return undefined;
}
