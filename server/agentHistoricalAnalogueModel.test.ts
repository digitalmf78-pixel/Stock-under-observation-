import { describe, expect, test } from 'bun:test';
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

describe('AIMI historical analogue estimator', () => {
  test('builds deterministic PIT-safe estimates from matured EQ-only analogue windows', () => {
    const histories = Array.from({ length: 40 }, (_, i) =>
      makeHistory(`SYM${String(i).padStart(2, '0')}`, i));
    const target = histories[0]!;
    const asOf = target.bars.at(-1)!.date;
    const input = { symbol: target.symbol, horizon: 20 as const, asOfSessionDate: asOf, histories };
    const first = buildHistoricalAnalogueForecast(input);
    const second = buildHistoricalAnalogueForecast(input);

    expect(first.status).toBe('READY');
    expect(first.probabilityAboveBaselinePct).toBeGreaterThanOrEqual(0);
    expect(first.probabilityAboveBaselinePct).toBeLessThanOrEqual(100);
    expect(first.sampleCount).toBeGreaterThanOrEqual(30);
    expect(first.distinctSymbolCount).toBeGreaterThanOrEqual(10);
    expect(first.trainingDataCutoffDate).toBe(asOf);
    expect(first.trainingDatasetHash).toMatch(/^[a-f0-9]{64}$/);
    expect(first.trainingDatasetHash).toBe(second.trainingDatasetHash);
    expect(first.probabilityAboveBaselinePct).toBe(second.probabilityAboveBaselinePct);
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
    expect(after.trainingDatasetHash).toBe(before.trainingDatasetHash);
    expect(after.probabilityAboveBaselinePct).toBe(before.probabilityAboveBaselinePct);
  });

  test('insufficient cross-sectional breadth does not emit a probability', () => {
    const histories = Array.from({ length: 5 }, (_, i) =>
      makeHistory(`SYM${String(i).padStart(2, '0')}`, i));
    const asOf = histories[0]!.bars.at(-1)!.date;
    const result = buildHistoricalAnalogueForecast({
      symbol: 'SYM00', horizon: 20, asOfSessionDate: asOf, histories,
    });
    expect(result.status).toBe('INSUFFICIENT_ANALOGUES');
    expect(result.probabilityAboveBaselinePct).toBeNull();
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
    expect(result.status).toBe('DATA_QUALITY_BLOCKED');
    expect(result.probabilityAboveBaselinePct).toBeNull();
  });

  test('feature extraction requires a complete 60-session lookback', () => {
    const history = makeHistory('SYM00', 0, 60);
    expect(buildHistoricalAnalogueFeatures(history.bars, 59)).toBeNull();
    expect(buildHistoricalAnalogueFeatures(history.bars, 60)).not.toBeNull();
  });
});
