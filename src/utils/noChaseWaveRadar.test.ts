import assert from 'node:assert/strict';
import test from 'node:test';
import { computeHistoricalCatalystWinRate } from './noChaseWaveRadar.ts';
import type { DailyBhavRow } from '../types/trading.ts';

function makeBar(date: string, close: number): DailyBhavRow {
  return {
    symbol: 'TEST',
    date,
    series: 'EQ',
    open: close,
    high: close,
    low: close,
    close,
    prevClose: close,
    avgPrice: close,
    volume: 100000,
    turnoverLacs: 100,
    trades: 1000,
    delivQty: 60000,
    delivPer: 60,
  };
}

test('computeHistoricalCatalystWinRate populates matchedEvents sorted newest-first and respects minRequiredEvents guard', () => {
  const bars: DailyBhavRow[] = [
    makeBar('2026-01-01', 100),
    makeBar('2026-01-02', 102),
    makeBar('2026-01-05', 103),
    makeBar('2026-01-06', 105),
    makeBar('2026-01-07', 107),
    makeBar('2026-01-08', 110), // +5D from Jan 1 (+10%)
    makeBar('2026-01-09', 108),
    makeBar('2026-01-12', 104),
    makeBar('2026-01-13', 101),
    makeBar('2026-01-14', 99), // +5D from Jan 7 (107 -> 99 = -7.48%)
    makeBar('2026-01-15', 102),
    makeBar('2026-01-16', 106),
    makeBar('2026-01-19', 108),
    makeBar('2026-01-20', 112),
    makeBar('2026-01-21', 115), // +5D from Jan 14 (99 -> 115 = +16.16%)
  ];

  const events = [
    { dateIso: '2026-01-01', kind: 'ANNOUNCEMENT' as const, title: 'Order win ₹120 Cr', source: 'BSE' },
    { dateIso: '2026-01-07', kind: 'NEWS' as const, title: 'Margin commentary', source: 'News' },
    { dateIso: '2026-01-14', kind: 'BULK_BLOCK_DEAL' as const, title: 'Fund block buy', source: 'NSE' },
  ];

  const summary = computeHistoricalCatalystWinRate(events, bars);
  assert.equal(summary.status, 'ELIGIBLE');
  assert.equal(summary.matchedEventsCount, 3);
  assert.equal(summary.winCount, 2);
  assert.equal(summary.matchedEvents?.length, 3);
  assert.equal(summary.matchedEvents?.[0].dateIso, '2026-01-14');
  assert.equal(summary.matchedEvents?.[0].isWin, true);
  assert.equal(summary.matchedEvents?.[1].dateIso, '2026-01-07');
  assert.equal(summary.matchedEvents?.[1].isWin, false);

  const limited = computeHistoricalCatalystWinRate(events.slice(0, 2), bars);
  assert.equal(limited.status, 'INSUFFICIENT_DATA');
  assert.equal(limited.winRatePct, null);
  assert.equal(limited.matchedEvents?.length, 2);
});
