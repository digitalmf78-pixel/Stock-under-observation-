/** Only a completed coordinator run counts as a successful Brain Watch workflow. */
export function isBrainWatchSuccessful(summary: { status?: unknown } | null | undefined): boolean {
  return summary?.status === 'OK';
}
