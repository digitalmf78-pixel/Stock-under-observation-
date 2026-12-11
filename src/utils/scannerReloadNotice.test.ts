import assert from 'node:assert/strict';
import test from 'node:test';
import { buildScannerReloadNotice, type ScannerReloadNoticePayload } from './scannerReloadNotice.ts';

const completeHealth: NonNullable<ScannerReloadNoticePayload['bhavcopyHealth']> = {
  dataContinuityStatus: 'COMPLETE',
  missingSessionCount: 0,
  invalidFileCount: 0,
  latestExpectedEodDate: '2026-12-07',
};

const archiveTriggered = {
  status: 'TRIGGERED' as const,
  message: 'Permanent GitHub archive workflow triggered.',
};

test('queued archive dispatch is not presented as persisted success', () => {
  const notice = buildScannerReloadNotice({
    reloaded: true,
    message: 'Scanner reloaded through latest validated EOD.',
    unavailableDates: [],
    repairedDates: [],
    bhavcopyHealth: completeHealth,
    backfillMeetsMinSessions: true,
    archivePersistence: archiveTriggered,
  });
  assert.equal(notice.tone, 'warn');
  assert.match(notice.text, /Scanner reloaded/);
  assert.match(notice.text, /archive workflow triggered/);
});

test('expected-unpublished current EOD date is not counted as a partial archive failure', () => {
  const notice = buildScannerReloadNotice({
    reloaded: true,
    message: 'Today\'s Bhavcopy has not been published yet.',
    unavailableDates: ['2026-12-08'],
    todayIstIso: '2026-12-08',
    todayPublishedYet: false,
    bhavcopyHealth: completeHealth,
    backfillMeetsMinSessions: true,
    archivePersistence: archiveTriggered,
  });
  assert.equal(notice.tone, 'warn');
  assert.doesNotMatch(notice.text, /unavailable session\(s\)/);
});

test('historical unavailable dates make the reload notice warning and expose the missing date', () => {
  const notice = buildScannerReloadNotice({
    reloaded: true,
    message: 'Scanner reloaded through latest validated EOD.',
    unavailableDates: ['2026-12-06', '2026-12-08'],
    todayIstIso: '2026-12-08',
    todayPublishedYet: false,
    bhavcopyHealth: completeHealth,
    archivePersistence: archiveTriggered,
  });
  assert.equal(notice.tone, 'warn');
  assert.match(notice.text, /1 unavailable session\(s\): 2026-12-06/);
});

test('incomplete health report or missing health evidence keeps reload notice warning', () => {
  const incomplete = buildScannerReloadNotice({
    reloaded: true,
    message: 'Scanner reloaded through latest validated EOD.',
    bhavcopyHealth: {
      ...completeHealth,
      dataContinuityStatus: 'INCOMPLETE_RECENT_HISTORY',
      missingSessionCount: 2,
      invalidFileCount: 1,
    },
    archivePersistence: archiveTriggered,
  });
  assert.equal(incomplete.tone, 'warn');
  assert.match(incomplete.text, /INCOMPLETE_RECENT_HISTORY/);
  assert.match(incomplete.text, /missing 2, invalid 1/);

  const unmetBackfill = buildScannerReloadNotice({
    reloaded: true,
    message: 'Scanner reloaded through latest validated EOD.',
    backfillMeetsMinSessions: false,
    bhavcopyHealth: completeHealth,
    archivePersistence: archiveTriggered,
  });
  assert.equal(unmetBackfill.tone, 'warn');
  assert.match(unmetBackfill.text, /did not reach the minimum 200 validated sessions/);

  const missingHealth = buildScannerReloadNotice({
    reloaded: true,
    message: 'Scanner reloaded through latest validated EOD.',
    archivePersistence: archiveTriggered,
  });
  assert.equal(missingHealth.tone, 'warn');
  assert.match(missingHealth.text, /health report was not returned/);
});


test('missing backfill confirmation keeps reload notice warning', () => {
  const notice = buildScannerReloadNotice({
    reloaded: true,
    message: 'Scanner reloaded through latest validated EOD.',
    bhavcopyHealth: completeHealth,
    archivePersistence: archiveTriggered,
  });
  assert.equal(notice.tone, 'warn');
  assert.match(notice.text, /backfill completion was not confirmed/);
});

test('missing server reload confirmation is warning even when health and archive look complete', () => {
  const notice = buildScannerReloadNotice({
    bhavcopyHealth: completeHealth,
    archivePersistence: archiveTriggered,
  });
  assert.equal(notice.tone, 'warn');
  assert.match(notice.text, /did not confirm that the scanner pipeline reload completed/);
});

test('failed or unconfigured permanent archive dispatch is warning even with complete EOD continuity', () => {
  const notice = buildScannerReloadNotice({
    reloaded: true,
    message: 'Scanner reloaded through latest validated EOD.',
    bhavcopyHealth: completeHealth,
    archivePersistence: { status: 'FAILED', message: 'Archive workflow dispatch failed.' },
  });
  assert.equal(notice.tone, 'warn');
  assert.match(notice.text, /dispatch failed/);
});
