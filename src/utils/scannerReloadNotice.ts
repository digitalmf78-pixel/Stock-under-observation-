import type { BhavcopyHealthReport } from '../types/trading.ts';

export interface ScannerReloadNoticePayload {
  reloaded?: boolean;
  message?: string;
  latestSessionDate?: string;
  downloadedDates?: string[];
  repairedDates?: string[];
  unavailableDates?: string[];
  backfillMeetsMinSessions?: boolean | null;
  todayIstIso?: string;
  todayPublishedYet?: boolean;
  bhavcopyHealth?: Pick<
    BhavcopyHealthReport,
    'dataContinuityStatus' | 'missingSessionCount' | 'invalidFileCount' | 'latestExpectedEodDate'
  > | null;
  archivePersistence?: {
    status?: 'TRIGGERED' | 'NOT_CONFIGURED' | 'FAILED';
    message?: string;
    workflowUrl?: string;
  } | null;
}

export interface ScannerReloadNotice {
  tone: 'ok' | 'warn';
  text: string;
}

/** Surface partial EOD/archive refresh outcomes instead of treating a completed reload as fully green. */
export function buildScannerReloadNotice(payload: ScannerReloadNoticePayload): ScannerReloadNotice {
  const health = payload.bhavcopyHealth ?? null;
  const expectedDate = health?.latestExpectedEodDate;
  const todayDate = payload.todayIstIso;
  const todayIsNotExpectedYet =
    payload.todayPublishedYet === false &&
    typeof expectedDate === 'string' &&
    typeof todayDate === 'string' &&
    expectedDate < todayDate;
  const unavailableDates = (payload.unavailableDates ?? []).filter(
    (date) => !(todayIsNotExpectedYet && date === payload.todayIstIso)
  );
  const healthIncomplete = !health || health.dataContinuityStatus !== 'COMPLETE';
  const backfillIncomplete = payload.backfillMeetsMinSessions !== true;
  const reloadUnconfirmed = payload.reloaded !== true;
  const dataIncomplete = unavailableDates.length > 0 || healthIncomplete || backfillIncomplete || reloadUnconfirmed;
  const archiveQueued = payload.archivePersistence?.status === 'TRIGGERED';

  const mainMessage =
    payload.message || `Scanner reloaded through EOD ${payload.latestSessionDate || ''}.`;
  const dataWarnings: string[] = [];
  if (reloadUnconfirmed) {
    dataWarnings.push('Server did not confirm that the scanner pipeline reload completed.');
  }
  if (unavailableDates.length > 0) {
    const preview = unavailableDates.slice(0, 3).join(', ');
    const more = unavailableDates.length > 3 ? ` (+${unavailableDates.length - 3} more)` : '';
    dataWarnings.push(
      `Partial Bhavcopy catch-up: ${unavailableDates.length} unavailable session(s): ${preview}${more}.`
    );
  }
  if (payload.backfillMeetsMinSessions === false) {
    dataWarnings.push('Historical Bhavcopy backfill did not reach the minimum 200 validated sessions.');
  } else if (backfillIncomplete) {
    dataWarnings.push('Historical Bhavcopy backfill completion was not confirmed; the minimum 200 validated sessions are unverified.');
  }
  if (healthIncomplete) {
    dataWarnings.push(
      health
        ? `Bhavcopy archive continuity remains ${health.dataContinuityStatus} (missing ${health.missingSessionCount}, invalid ${health.invalidFileCount}).`
        : 'Bhavcopy health report was not returned; archive completeness is unverified.'
    );
  }

  const repairedCount = payload.repairedDates?.length ?? 0;
  const repairMessage = repairedCount > 0 ? `Repaired ${repairedCount} Bhavcopy file(s).` : '';
  const archiveMessage =
    payload.archivePersistence?.message ||
    'Permanent GitHub archive status was not returned by the server.';

  return {
    // HTTP 204 only confirms that GitHub accepted the workflow dispatch; it does not prove archive persistence.
    tone: 'warn',
    text: [mainMessage, ...dataWarnings, repairMessage, archiveMessage].filter(Boolean).join(' '),
  };
}
