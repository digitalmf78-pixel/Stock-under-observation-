import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { calculateWilderAtrSeries } from './wilderAtr.ts';

function makeBars(count: number): Array<{ open: number | null; high: number | null; low: number | null; close: number | null; prevClose: number | null }> {
  return Array.from({ length: count }, () => ({
    open: 100, high: 102, low: 98, close: 100, prevClose: 100,
  }));
}

describe('calculateWilderAtrSeries', () => {
  it('keeps ATR unavailable until 15 valid bars provide 14 true ranges', () => {
    const short = calculateWilderAtrSeries(makeBars(14));
    assert.equal(short.length, 14);
    assert.ok(short.every((value) => value === null));
    const ready = calculateWilderAtrSeries(makeBars(15));
    assert.equal(ready.slice(0, 14).every((value) => value === null), true);
    assert.equal(ready[14], 4);
  });

  it('uses Wilder smoothing after the initial 14-true-range SMA seed', () => {
    const bars = makeBars(16);
    bars[15] = { ...bars[15], high: 106, low: 100 };
    const values = calculateWilderAtrSeries(bars);
    assert.equal(values[14], 4);
    assert.ok(Math.abs((values[15] ?? 0) - (4 * 13 + 6) / 14) < 1e-12);
  });

  it('fails closed for missing or malformed OHLC and missing previous-close evidence', () => {
    const missingHigh = makeBars(15);
    missingHigh[7] = { ...missingHigh[7], high: null };
    assert.ok(calculateWilderAtrSeries(missingHigh).every((value) => value === null));
    const missingPrevClose = makeBars(15);
    missingPrevClose[9] = { ...missingPrevClose[9], prevClose: null };
    assert.ok(calculateWilderAtrSeries(missingPrevClose).every((value) => value === null));
  });

  it('rejects invalid periods', () => {
    assert.throws(() => calculateWilderAtrSeries(makeBars(15), 0), RangeError);
  });
});
