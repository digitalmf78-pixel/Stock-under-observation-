/** Prevent manual Brain sync while the initial cached brief is still loading or another sync is active. */
export function canStartBrainSync(loading: boolean, syncing: boolean): boolean {
  return !loading && !syncing;
}

/** An absent broker report as-of date stays explicitly blank; never invent a historical date. */
export function resolveBrokerReportAsOfDate(value: string | null | undefined): string {
  return typeof value === 'string' ? value.trim() : '';
}
