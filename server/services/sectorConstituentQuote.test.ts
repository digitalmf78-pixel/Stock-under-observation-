import assert from 'node:assert/strict';
import test from 'node:test';
import type { LiveStockQuote } from '../../src/types/trading.ts';
import { getLastNseTradingSessionDate } from '../../src/utils/quoteFreshness.ts';
import { sectorConstituentObservation } from './sectorConstituentQuote.ts';

const date = '2026-12-14';
const sessions = [date];
while (sessions.length < 21) sessions.unshift(getLastNseTradingSessionDate(sessions[0]));
const bars = sessions.map(day => ({ date: day, series: 'EQ', volume: day === date ? 999999 : 1000 }));
const quote: LiveStockQuote = {
  available: true, symbol: 'BEL', tickerUsed: 'BEL.NS', livePrice: 100, prevClose: 98, changePct: 2.04,
  dayHigh: 104, dayLow: 97, volume: 240, marketTimeIst: '', marketState: 'REGULAR',
  lastUpdated: date + 'T04:45:00Z', marketDateIst: date, isStale: false, isLive: true, source: 'fixture', note: '',
};
const row = { symbol: 'BEL', series: 'EQ' };
function sample(overrides: Partial<LiveStockQuote> = {}, now = date + 'T04:50:00Z', history = bars) {
  return sectorConstituentObservation(row, { ...quote, ...overrides }, new Date(now), sessions, {
    getTradingSessionDates: () => sessions, getHistoryForSymbol: () => history,
  });
}

test('uses reported shares, the prior 20 same-series sessions and the 10:15 IST tick time', () => {
  assert.equal(sample()?.paceRvol, 1);
  assert.equal(sample({ volume: 0 })?.paceRvol, 0);
  for (const volume of [null, -1, NaN]) assert.equal(sample({ volume })?.paceRvol, null);
  assert.equal(sample({}, undefined, [{ ...bars[0], series: 'BE' }, ...bars.slice(1)])?.paceRvol, null);
  assert.equal(sample({ tickerUsed: 'BEL.BO' })?.paceRvol, null);
});

test('excludes stale, wrong-session and wrong-symbol constituents from movers and breadth', () => {
  for (const invalid of [{ isStale: true }, { symbol: 'OTHER' }, { marketDateIst: '2026-12-11' },
    { lastUpdated: '2026-12-11T10:00:00Z' }, { livePrice: NaN }]) assert.equal(sample(invalid), null);
  assert.equal(sample({}, date + 'T06:00:00Z'), null);
});

test('closed snapshots require the latest completed session and a closing print, including weekends', () => {
  const closed = { marketState: 'CLOSED', isMarketClosed: true, isLive: false };
  assert.equal(sample({ ...closed, lastUpdated: date + 'T09:59:00Z' }, date + 'T11:00:00Z'), null);
  assert.equal(sample({ ...closed, lastUpdated: date + 'T10:00:00Z' }, date + 'T11:00:00Z')?.paceRvol, 0.24);
  const fri = { ...closed, marketDateIst: '2026-12-11', lastUpdated: '2026-12-11T10:00:00Z' };
  assert.equal(sample(fri, '2026-12-12T07:00:00Z')?.date, '2026-12-11');
  assert.equal(sample({ ...fri, lastUpdated: '2026-12-11T08:00:00Z' }, '2026-12-12T07:00:00Z'), null);
  assert.equal(sample(fri, date + 'T11:00:00Z'), null);
});

test('only a current pre-open observation contributes a price and pre-open volume has no pace', () => {
  const now = date + 'T03:40:00Z';
  const pre = { lastUpdated: date + 'T03:38:00Z', marketState: 'PRE', isLive: false };
  assert.equal(sample(pre, now)?.livePrice, 100);
  assert.equal(sample(pre, now)?.paceRvol, null);
  assert.equal(sample({ ...pre, lastUpdated: '2026-12-11T10:00:00Z' }, now), null);
});
