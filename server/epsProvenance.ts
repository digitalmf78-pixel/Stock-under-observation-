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
