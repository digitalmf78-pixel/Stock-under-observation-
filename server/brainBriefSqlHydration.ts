export const BRAIN_BRIEF_SQL_HYDRATION_INTERVAL_MS = 60_000;

export function shouldAttemptBrainBriefSqlHydration(params: {
  sqlConfigured: boolean;
  localLastUpdatedUtc?: string | null;
  lastAttemptAt: number;
  now: number;
  intervalMs?: number;
}): boolean {
  // A valid local brief is not proof that it is newer than the durable SQL copy.
  // Compare against SQL on a bounded cadence even when localLastUpdatedUtc exists.
  return params.sqlConfigured &&
    Number.isFinite(params.lastAttemptAt) &&
    Number.isFinite(params.now) &&
    params.now - params.lastAttemptAt >= (params.intervalMs ?? BRAIN_BRIEF_SQL_HYDRATION_INTERVAL_MS);
}
