import test from 'node:test';
import assert from 'node:assert/strict';
import type { DailyBhavRow } from '../src/types/trading.ts';
import {
  buildHistoricalAnalogueForecast,
  buildHistoricalAnalogueFeatures,
  type HistoricalPriceHistory,
} from './agentHistoricalAnalogueModel.ts';

function tradingDates(count: number): string[] {
  const dates: string[] = [];
  const cursor = new Date('2026-01-01T00:00:00.000Z');
  while (dates.length < count) {
    const day = cursor.getUTCDay();
    if (day !== 0 && day !== 6) dates.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return dates;
}

function makeHistory(symbol: string, symbolIndex: number, count = 160): HistoricalPriceHistory {
  const dates = tradingDates(count);
  const bars: DailyBhavRow[] = dates.map((date, index) => {
    const close = 100 + symbolIndex * 3 + index * 0.1 +
      Math.sin(index / 4 + symbolIndex) * 2 + Math.cos(index / 9) * 1.5;
    return {
      date, symbol, series: 'EQ',
      prevClose: index ? 100 + symbolIndex * 3 + (index - 1) * 0.1 +
        Math.sin((index - 1) / 4 + symbolIndex) * 2 + Math.cos((index - 1) / 9) * 1.5 : close,
      open: close * 0.998, high: close * 1.01, low: close * 0.99,
      close, avgPrice: close, volume: 10_000 + index * 10 + symbolIndex * 30,
      turnoverLacs: 100, trades: 500, delivQty: 5_000, delivPer: 50,
    };
  });
  return { symbol, bars };
}

test('builds deterministic PIT-safe estimates from matured EQ-only analogue windows', () => {
  const histories = Array.from({ length: 40 }, (_, i) =>
    makeHistory(`SYM${String(i).padStart(2, '0')}`, i));
  const target = histories[0]!;
  const asOf = target.bars.at(-1)!.date;
  const input = { symbol: target.symbol, horizon: 20 as const, asOfSessionDate: asOf, histories };
  const first = buildHistoricalAnalogueForecast(input);
  const second = buildHistoricalAnalogueForecast(input);

  assert.equal(first.status, 'READY');
  assert.ok((first.probabilityAboveBaselinePct ?? -1) >= 0);
  assert.ok((first.probabilityAboveBaselinePct ?? 101) <= 100);
  assert.ok(first.sampleCount >= 30);
  assert.ok(first.distinctSymbolCount >= 10);
  assert.equal(first.trainingDataCutoffDate, asOf);
  assert.match(first.trainingDatasetHash ?? '', /^[a-f0-9]{64}$/);
  assert.equal(first.trainingDatasetHash, second.trainingDatasetHash);
  assert.equal(first.probabilityAboveBaselinePct, second.probabilityAboveBaselinePct);
});

test('supports all approved forecast horizons', () => {
  const histories = Array.from({ length: 40 }, (_, i) =>
    makeHistory(`SYM${String(i).padStart(2, '0')}`, i));
  const asOf = histories[0]!.bars.at(-1)!.date;
  for (const horizon of [1, 3, 5, 10, 20] as const) {
    const result = buildHistoricalAnalogueForecast({
      symbol: 'SYM00', horizon, asOfSessionDate: asOf, histories,
    });
    assert.equal(result.status, 'READY', `horizon ${horizon}`);
  }
});

test('future bars beyond the as-of cutoff cannot change the training dataset', () => {
  const histories = Array.from({ length: 40 }, (_, i) =>
    makeHistory(`SYM${String(i).padStart(2, '0')}`, i));
  const asOf = histories[0]!.bars.at(-1)!.date;
  const before = buildHistoricalAnalogueForecast({
    symbol: 'SYM00', horizon: 5, asOfSessionDate: asOf, histories,
  });
  const withFuture = histories.map(item => ({
    ...item,
    bars: [...item.bars, {
      ...item.bars.at(-1)!,
      date: '2026-12-31',
      close: item.bars.at(-1)!.close! * 4,
      open: item.bars.at(-1)!.close! * 4,
      high: item.bars.at(-1)!.close! * 4.1,
      low: item.bars.at(-1)!.close! * 3.9,
    }],
  }));
  const after = buildHistoricalAnalogueForecast({
    symbol: 'SYM00', horizon: 5, asOfSessionDate: asOf, histories: withFuture,
  });
  assert.equal(after.trainingDatasetHash, before.trainingDatasetHash);
  assert.equal(after.probabilityAboveBaselinePct, before.probabilityAboveBaselinePct);
});

test('duplicate baseline-date rows cannot be counted as future horizon bars', () => {
  const histories = Array.from({ length: 40 }, (_, i) => makeHistory(`SYM${String(i).padStart(2, '0')}`, i));
  const asOf = histories[0]!.bars.at(-1)!.date;
  const clean = buildHistoricalAnalogueForecast({
    symbol: 'SYM00', horizon: 5, asOfSessionDate: asOf, histories,
  });
  const corrupted = histories.map((history, index) => {
    if (index === 0) return history;
    const bars = [...history.bars];
    bars.splice(61, 0, { ...bars[60]! });
    return { ...history, bars };
  });
  const guarded = buildHistoricalAnalogueForecast({
    symbol: 'SYM00', horizon: 5, asOfSessionDate: asOf, histories: corrupted,
  });
  assert.notEqual(guarded.trainingDatasetHash, clean.trainingDatasetHash);
});

test('ambiguous duplicate symbol histories are excluded from the analogue pool', () => {
  const histories = Array.from({ length: 40 }, (_, i) => makeHistory(`SYM${String(i).padStart(2, '0')}`, i));
  const asOf = histories[0]!.bars.at(-1)!.date;
  const baseline = buildHistoricalAnalogueForecast({
    symbol: 'SYM00', horizon: 5, asOfSessionDate: asOf, histories,
  });
  const duplicated = [...histories, makeHistory('SYM01', 999)];
  const guarded = buildHistoricalAnalogueForecast({
    symbol: 'SYM00', horizon: 5, asOfSessionDate: asOf, histories: duplicated,
  });
  assert.notEqual(guarded.trainingDatasetHash, baseline.trainingDatasetHash);
});

test('insufficient cross-sectional breadth does not emit a probability', () => {
  const histories = Array.from({ length: 5 }, (_, i) =>
    makeHistory(`SYM${String(i).padStart(2, '0')}`, i));
  const asOf = histories[0]!.bars.at(-1)!.date;
  const result = buildHistoricalAnalogueForecast({
    symbol: 'SYM00', horizon: 20, asOfSessionDate: asOf, histories,
  });
  assert.equal(result.status, 'INSUFFICIENT_ANALOGUES');
  assert.equal(result.probabilityAboveBaselinePct, null);
});

test('unverified discontinuity in the target feature window fails closed', () => {
  const histories = Array.from({ length: 40 }, (_, i) =>
    makeHistory(`SYM${String(i).padStart(2, '0')}`, i));
  const target = histories[0]!;
  const last = target.bars.at(-1)!;
  const previous = target.bars.at(-2)!;
  const altered = {
    ...target,
    bars: [...target.bars.slice(0, -1), {
      ...last,
      open: previous.close! * 0.5,
      high: previous.close! * 0.51,
      low: previous.close! * 0.49,
      close: previous.close! * 0.5,
      prevClose: previous.close,
    }],
  };
  const result = buildHistoricalAnalogueForecast({
    symbol: target.symbol, horizon: 3, asOfSessionDate: last.date,
    histories: [altered, ...histories.slice(1)],
  });
  assert.equal(result.status, 'DATA_QUALITY_BLOCKED');
  assert.equal(result.probabilityAboveBaselinePct, null);
});

test('feature extraction requires a complete 60-session lookback', () => {
  const history = makeHistory('SYM00', 0, 61);
  assert.equal(buildHistoricalAnalogueFeatures(history.bars, 59), null);
  assert.ok(buildHistoricalAnalogueFeatures(history.bars, 60));
});
