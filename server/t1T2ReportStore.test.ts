import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { nsePipeline } from './nsePipeline.ts';
import type { DailyBhavRow } from '../src/types/trading.ts';
import { buildT1T2DailyReport, formatT1T2ReportCsv, reviewSnapshotQuarantines, shouldEvaluateT1T2Snapshot, syncT1T2DailySnapshots } from './t1T2ReportStore.ts';

describe('T1/T2 snapshot persistence safety', () => {
  it('removes only entries with as-of discontinuity evidence and preserves entries when history is missing', () => {
    const entry = { symbol: 'TEST' } as never;
    const safeEntry = { symbol: 'SAFE' } as never;
    const store = {
      quarantineReviewed: undefined as true | undefined,
      updatedAtUtc: '',
      snapshotsByDate: {
        '2026-12-22': [entry],
        '2026-12-23': [entry],
        '2026-12-24': [entry, safeEntry],
      },
    };
    const testHistory = [
      { date: '2026-12-22', close: 100, prevClose: 100 },
      { date: '2026-12-23', close: 10, prevClose: 100 },
      { date: '2026-12-24', close: 11, prevClose: 10 },
    ] as DailyBhavRow[];
    assert.equal(reviewSnapshotQuarantines(store, (symbol) => symbol === 'TEST' ? testHistory : []), true);
    assert.deepEqual(store.snapshotsByDate, {
      '2026-12-22': [entry],
      '2026-12-23': [],
      '2026-12-24': [safeEntry],
    });
    assert.equal(store.quarantineReviewed, undefined);

    assert.equal(reviewSnapshotQuarantines(store, (symbol) => symbol === 'TEST'
      ? testHistory
      : [{ date: '2026-12-24', close: 50, prevClose: 50 } as DailyBhavRow]), true);
    assert.deepEqual(store.snapshotsByDate['2026-12-24'], [safeEntry]);
    assert.equal(store.quarantineReviewed, true);
    assert.equal(reviewSnapshotQuarantines(store, () => assert.fail('already reviewed')), false);
  });

  it('does not create a new snapshot while recent Bhavcopy history is incomplete', () => {
    assert.equal(
      shouldEvaluateT1T2Snapshot({
        recentHistoryComplete: false,
        existingSnapshot: undefined,
        isLatestDate: true,
      }),
      false
    );
  });

  it('does not overwrite an existing non-empty snapshot while history is incomplete', () => {
    assert.equal(
      shouldEvaluateT1T2Snapshot({
        recentHistoryComplete: false,
        existingSnapshot: [{ symbol: 'ABC', swingTier: 'TIER_1_READY', closePrice: 100 } as never],
        isLatestDate: true,
      }),
      false
    );
  });

  it('backfills missing dates once recent history is complete', () => {
    assert.equal(
      shouldEvaluateT1T2Snapshot({
        recentHistoryComplete: true,
        existingSnapshot: undefined,
        isLatestDate: false,
      }),
      true
    );
  });

  it('re-evaluates an empty snapshot and the latest session after data is complete', () => {
    assert.equal(
      shouldEvaluateT1T2Snapshot({
        recentHistoryComplete: true,
        existingSnapshot: [],
        isLatestDate: false,
      }),
      true
    );
    assert.equal(
      shouldEvaluateT1T2Snapshot({
        recentHistoryComplete: true,
        existingSnapshot: [{ symbol: 'ABC', swingTier: 'TIER_1_READY', closePrice: 100 } as never],
        isLatestDate: true,
      }),
      true
    );
  });

  it('preserves a non-empty historical snapshot when it is not the latest date', () => {
    assert.equal(
      shouldEvaluateT1T2Snapshot({
        recentHistoryComplete: true,
        existingSnapshot: [{ symbol: 'ABC', swingTier: 'TIER_1_READY', closePrice: 100 } as never],
        isLatestDate: false,
      }),
      false
    );
  });
});

it('recovers a structurally damaged T1/T2 history without replacing a good backup during sync', t => {
  const cwd = process.cwd();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 't1t2-archive-'));
  try {
    process.chdir(root);
    const dir = path.join(root, 'data', 'research');
    fs.mkdirSync(dir, { recursive: true });
    const primary = path.join(dir, 't1_t2_daily_snapshots.json');
    const good = JSON.stringify({ snapshotsByDate: { '2026-12-30': [] }, quarantineReviewed: true });
    const date = '2026-12-31';
    t.mock.method(nsePipeline, 'getScreenerSessionMeta', () => ({ latestDate: date, sessionDates: [date], rows: [] }));
    t.mock.method(nsePipeline, 'isRecentHistoryComplete', () => true);
    t.mock.method(nsePipeline, 'getT1T2SnapshotForDate', () => []);
    for (const invalid of [{}, { snapshotsByDate: [] }, { snapshotsByDate: { [date]: {} } },
      { snapshotsByDate: { [date]: [{ symbol: 'MISSING_PRICE', swingTier: 'TIER_1_READY' }] } }]) {
      fs.writeFileSync(primary, JSON.stringify(invalid));
      fs.writeFileSync(primary + '.bak', good);
      const store = syncT1T2DailySnapshots();
      assert.deepEqual(Object.keys(store.snapshotsByDate).sort(), ['2026-12-30', date]);
      assert.equal(fs.readFileSync(primary + '.bak', 'utf8'), good);
    }
    fs.writeFileSync(primary, '{}');
    t.mock.method(nsePipeline, 'isRecentHistoryComplete', () => false);
    assert.deepEqual(Object.keys(syncT1T2DailySnapshots().snapshotsByDate), ['2026-12-30']);
    assert.deepEqual(JSON.parse(fs.readFileSync(primary, 'utf8')).snapshotsByDate, { '2026-12-30': [] });
    assert.equal(fs.readFileSync(primary + '.bak', 'utf8'), good);

    fs.writeFileSync(primary, '{}');
    fs.unlinkSync(primary + '.bak');
    assert.throws(() => syncT1T2DailySnapshots(), /RECOVERY_REQUIRED/);
    assert.equal(fs.readFileSync(primary, 'utf8'), '{}');
  } finally {
    process.chdir(cwd);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it('compares adjacent NSE sessions, stops streaks at gaps and excludes future appearances', async t => {
  const cwd = process.cwd();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 't1t2-session-pair-'));
  const date = '2026-12-29';
  const previous = '2026-12-28';
  const row = { symbol: 'TEST', swingTier: 'TIER_1_READY', closePrice: 100, changePct: 0, rvol: 1,
    delivPer: 65, delivQtyRatio: 1, rsi14: 55, ema21: 98, avgTurnover20DCr: 7 };
  try {
    process.chdir(root);
    fs.mkdirSync('data/research', { recursive: true });
    const save = (snapshotsByDate: Record<string, typeof row[]>) =>
      fs.writeFileSync('data/research/t1_t2_daily_snapshots.json', JSON.stringify({ snapshotsByDate }));
    t.mock.method(nsePipeline, 'getScreenerSessionMeta', () => ({ latestDate: date, sessionDates: [], rows: [] }));
    t.mock.method(nsePipeline, 'isRecentHistoryComplete', () => false);
    const history = { '2026-12-24': [row], [date]: [row], '2026-12-30': [row] };
    save(history);
    const missingPrior = await buildT1T2DailyReport();
    assert.equal(missingPrior.yesterdayDate, previous);
    assert.equal(missingPrior.counts.todayTotal, 1);
    assert.equal(missingPrior.counts.dailyRepeatCount, null);
    assert.equal(missingPrior.counts.newTodayCount, null);
    assert.equal(missingPrior.items[0].presenceStatus, 'WAIT_FOR_DATA');
    assert.equal(missingPrior.items[0].consecutiveDays, 1);
    assert.deepEqual(missingPrior.items[0].datesAppeared, [date, '2026-12-24']);
    assert.deepEqual(missingPrior.memorizedDates, ['2026-12-24', date]);
    assert.match(formatT1T2ReportCsv(missingPrior), /WAIT_FOR_DATA,WAIT_FOR_DATA,1,2,/);

    save({ ...history, [previous]: [row] });
    const holiday = await buildT1T2DailyReport();
    assert.equal(holiday.counts.dailyRepeatCount, 1);
    assert.equal(holiday.items[0].consecutiveDays, 3);

    save({ ...history, [previous]: [] });
    const emptyPrior = await buildT1T2DailyReport();
    assert.equal(emptyPrior.counts.yesterdayTotal, 0);
    assert.equal(emptyPrior.counts.newTodayCount, 1);

    save({ [previous]: [row] });
    const missingToday = await buildT1T2DailyReport();
    assert.equal(missingToday.counts.todayTotal, null);
    assert.equal(missingToday.counts.yesterdayOnlyCount, null);
    assert.equal(missingToday.items[0].presenceStatus, 'WAIT_FOR_DATA');

    save({ [previous]: [row], [date]: [] });
    const emptyToday = await buildT1T2DailyReport();
    assert.equal(emptyToday.counts.todayTotal, 0);
    assert.equal(emptyToday.counts.yesterdayOnlyCount, 1);
  } finally {
    process.chdir(cwd);
    fs.rmSync(root, { recursive: true, force: true });
  }
});
