import { TREND_TEMPLATE_REQUIRED_HISTORY_SESSIONS } from './bhavcopyHistoryRequirements.ts';

export interface BhavcopyRetentionResult {
  pruned: boolean;
  reason: string;
  retainedSessions: number;
  removedFiles: string[];
}

/**
 * Fail the archive workflow when the requested validated-session window was
 * not actually retained. A successful recent-history check alone is not
 * sufficient evidence that the full retention window is complete.
 */
export function requireCompleteBhavcopyRetention(
  result: BhavcopyRetentionResult,
  targetSessions = TREND_TEMPLATE_REQUIRED_HISTORY_SESSIONS
): void {
  if (!result.pruned || result.retainedSessions !== targetSessions) {
    throw new Error(
      `Bhavcopy archive retention incomplete: expected ${targetSessions} validated sessions; retained ${result.retainedSessions}. ${result.reason}`
    );
  }
}
