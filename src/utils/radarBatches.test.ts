import test from 'node:test';
import assert from 'node:assert/strict';
import type { LiveStockQuote } from '../types/trading';
import { radarBatches, readRadarQuoteBatches } from './radarBatches.ts';

test('Radar includes every displayed symbol once across quote requests', () => {
  for (const n of [0, 1, 50, 51, 60, 101]) {
    const symbols = Array.from({ length: n }, (_, i) => String(i));
    const batches = radarBatches([...symbols, ...symbols]);
    assert.deepEqual(batches.flat(), symbols);
    assert.ok(batches.every(batch => batch.length > 0 && batch.length <= 50));
  }
});

const quote = (symbol: string): LiveStockQuote => ({
  symbol, available: true, tickerUsed: symbol, livePrice: 101, prevClose: 100, changePct: 1,
  dayHigh: 102, dayLow: 99, volume: 1000, marketTimeIst: '', marketState: 'REGULAR',
  source: 'fixture', note: '',
});

test('partial and failed batches preserve other symbols and later batches', async () => {
  const symbols = Array.from({ length: 101 }, (_, i) => 'TEST' + i);
  const results: Record<string, LiveStockQuote | undefined> = {};
  const failure = await readRadarQuoteBatches(symbols, async batch => {
    if (batch[0] === 'TEST50') throw new Error('upstream timeout');
    return batch.length === 1 ? { TEST100: quote('TEST100') } : {
      TEST0: quote('TEST0'), TEST1: quote('OTHER'), EXTRA: quote('EXTRA'),
    };
  }, batch => Object.assign(results, batch), new AbortController().signal);
  assert.equal(failure, 'upstream timeout');
  assert.deepEqual(Object.keys(results), symbols);
  assert.deepEqual(Object.values(results).filter(Boolean).map(q => q!.symbol), ['TEST0', 'TEST100']);
});

test('changing the Radar request discards the pending batch and stops later requests', async () => {
  const controller = new AbortController();
  let reads = 0;
  const symbols = Array.from({ length: 60 }, (_, i) => 'TEST' + i);
  await readRadarQuoteBatches(symbols, async () => {
    reads++;
    controller.abort();
    return { TEST0: quote('TEST0') };
  }, () => assert.fail('cancelled result published'), controller.signal);
  assert.equal(reads, 1);
});
