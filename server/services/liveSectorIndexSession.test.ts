import assert from 'node:assert/strict';
import test from 'node:test';
import { NSEClient } from 'nse-bse-api';
import type { SectorSentimentItem } from '../../src/types/trading.ts';
import { getLiveSectorRotationDashboard } from './liveSectorFeedService.ts';

test('sector dashboard aligns NSE and Yahoo index observations to the active or completed session', async t => {
  let snapshot: unknown = {};
  const yahoo = new Map<string, object>();
  t.mock.method(NSEClient.prototype, 'listIndices', async () => snapshot);
  t.mock.method(globalThis, 'fetch', async (input: string) => {
    const symbol = decodeURIComponent(new URL(input).pathname.split('/').pop()!);
    const meta = yahoo.get(symbol);
    return Response.json({ chart: { result: meta ? [{ meta }] : [] } });
  });
  const dashboard = (iso = '2026-12-31T12:00:00Z') => getLiveSectorRotationDashboard({
    sectorSentiment: [{ sector: 'Technology', rotationScore: 60 } as SectorSentimentItem],
    screenerRows: [], volumeHistory: { getTradingSessionDates: () => [], getHistoryForSymbol: () => [] },
    forceRefresh: true, nowOverride: new Date(iso),
  });
  const nifty = { index: 'NIFTY 50', last: 101, percentChange: 1 };
  const it = { index: 'NIFTY IT', last: 103, percentChange: 3 };
  const close = '31-Dec-2026 15:30:00';
  const yesterday = '30-Dec-2026 15:30:00';
  snapshot = { timestamp: close, data: [nifty, { ...it, timestamp: yesterday }] };
  let result = await dashboard();
  assert.equal(result.items[0].relativeToNiftyPct, null, 'a prior-session sector cannot be compared to today’s benchmark');
  assert.equal(result.nifty50.changePct, 1);
  assert.equal(result.lastMarketDateIst, '2026-12-31');

  const yahooIt = { symbol: '^CNXIT', regularMarketPrice: 102, chartPreviousClose: 100,
    regularMarketTime: Date.parse('2026-12-31T10:00:00Z') / 1000 };
  yahoo.set('^CNXIT', yahooIt);
  result = await dashboard();
  assert.equal(result.items[0].source, 'YAHOO_SECTOR_INDEX');
  assert.equal(result.items[0].relativeToNiftyPct, 1);

  snapshot = { timestamp: close, data: [nifty, { index: 'NIFTY IT', last: 109 }] };
  result = await dashboard();
  assert.equal(result.items[0].source, 'YAHOO_SECTOR_INDEX');
  assert.equal(result.items[0].lastPrice, 102);
  yahoo.set('^CNXIT', { ...yahooIt, regularMarketTime: Date.parse('2026-12-30T10:00:00Z') / 1000 });
  result = await dashboard();
  assert.equal(result.items[0].source, 'NSE_ALL_INDICES');
  assert.equal(result.items[0].lastPrice, 109);
  assert.equal(result.items[0].relativeToNiftyPct, null);
  yahoo.set('^CNXIT', yahooIt);
  snapshot = { timestamp: yesterday, data: [nifty, it] };
  result = await dashboard();
  assert.equal(result.nifty50.available, false);
  assert.equal(result.items[0].relativeToNiftyPct, null);
  yahoo.clear();
  result = await dashboard();
  assert.equal(result.status, 'DATA NOT AVAILABLE');
  assert.equal(result.lastMarketDateIst, null);

  snapshot = { timestamp: '24-Dec-2026 15:30:00', data: [nifty, it] };
  result = await dashboard('2026-12-27T09:30:00Z');
  assert.equal(result.lastMarketDateIst, '2026-12-24');
  assert.equal(result.items[0].relativeToNiftyPct, 2);

  snapshot = { timestamp: '31-Dec-2026 10:00:00', data: [nifty, it] };
  assert.equal((await dashboard('2026-12-31T04:35:00Z')).items[0].relativeToNiftyPct, 2);
  assert.equal((await dashboard('2026-12-31T05:00:00Z')).status, 'DATA NOT AVAILABLE');
  assert.equal((await dashboard()).status, 'DATA NOT AVAILABLE');
  snapshot = { data: [nifty, it] };
  assert.equal((await dashboard()).status, 'DATA NOT AVAILABLE');
});
