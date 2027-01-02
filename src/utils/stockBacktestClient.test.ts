import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fetchStockBacktest, formatBacktestProfitFactor } from './stockBacktestClient.ts';

test('accepts only the stock and four settings requested by the backtest controls', async t => {
  const params = { holdDays: 10, targetR: 2.5, stopMode: 'PCT_5', signalScope: 'DELIV_AB_ONLY' } as const;
  const good = { symbol: 'M&M', params };
  let reply: unknown = good;
  const controller = new AbortController();
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, '/api/stock/M%26M/backtest?holdDays=10&targetR=2.5&stopMode=PCT_5&signalScope=DELIV_AB_ONLY');
    assert.equal(init.signal, controller.signal);
    return Response.json(reply);
  });
  const read = () => fetchStockBacktest('M&M', params, controller.signal);
  assert.deepEqual(await read(), good);
  for (const invalid of [
    { ...good, symbol: 'BEL' }, { symbol: 'M&M' },
    ...[{ holdDays: 5 }, { targetR: 2 }, { stopMode: 'PCT_7' }, { signalScope: 'ALL_6M' }]
      .map(change => ({ ...good, params: { ...params, ...change } })),
  ]) {
    reply = invalid;
    await assert.rejects(read(), /does not match/);
  }
});

test('distinguishes a measured factor, no gross losses and no usable ratio', () => {
  assert.equal(formatBacktestProfitFactor({ profitFactor: 0, wins: 0 }), '0.00');
  assert.equal(formatBacktestProfitFactor({ profitFactor: 1.25, wins: 2 }), '1.25');
  assert.equal(formatBacktestProfitFactor({ profitFactor: null, wins: 1 }), 'No gross loss');
  assert.equal(formatBacktestProfitFactor({ profitFactor: null, wins: 0 }), '—');
});
