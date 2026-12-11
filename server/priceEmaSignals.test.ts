import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateEmaSeries,
  calculatePriceEmaSignals,
  detectPriceCrossAboveEma,
  detectEmaRetestBounce,
  type PriceEmaBar,
} from './technicalIndicators.ts';

function createDummyBars(params: {
  count: number;
  basePrice?: number;
  trend?: number;
  startDate?: string;
  volume?: number;
}): PriceEmaBar[] {
  const count = params.count;
  const base = params.basePrice ?? 100;
  const trend = params.trend ?? 0;
  const vol = params.volume ?? 100_000;
  const bars: PriceEmaBar[] = [];

  for (let i = 0; i < count; i++) {
    const d = new Date(2026, 0, 1 + i);
    const dateStr = d.toISOString().slice(0, 10);
    const close = Number((base + i * trend).toFixed(2));
    bars.push({
      date: dateStr,
      open: close - 0.5,
      high: close + 1.0,
      low: close - 1.0,
      close,
      prevClose: i > 0 ? bars[i - 1].close : close,
      volume: vol,
      series: 'EQ',
    });
  }
  return bars;
}

describe('Price-vs-EMA Breakout and Retest Bounce Signals (4 Distinct Events)', () => {
  it('Event 1A (PRICE_CROSS_EMA21): Triggers when price crosses strictly above 21 EMA even when 21 EMA has NOT crossed 44 EMA', () => {
    // 50 bars in a downtrend where EMA 21 < EMA 44 (bearish EMA-to-EMA alignment)
    const bars = createDummyBars({ count: 50, basePrice: 200, trend: -1.0, volume: 50_000 });
    const closes = bars.map((b) => b.close!);
    const ema21 = calculateEmaSeries(closes, 21);
    const ema44 = calculateEmaSeries(closes, 44);

    const prevIdx = 48;
    const currIdx = 49;
    const prevEma21 = ema21[prevIdx]!;
    const currEma21 = ema21[currIdx]!;
    const currEma44 = ema44[currIdx]!;

    // Verify 21 EMA is BELOW 44 EMA (no EMA-to-EMA crossover)
    assert.ok(currEma21 < currEma44, '21 EMA must be below 44 EMA to test independence');

    // Prior close was below 21 EMA
    (bars[prevIdx] as any).close = prevEma21 - 2.0;
    (bars[prevIdx] as any).open = prevEma21 - 3.0;

    // Current close breaks strictly above 21 EMA, but remains below 44 EMA
    (bars[currIdx] as any).open = prevEma21 - 1.0;
    (bars[currIdx] as any).close = currEma21 + 2.0; // Above 21 EMA, below 44 EMA
    (bars[currIdx] as any).high = currEma21 + 3.0;
    (bars[currIdx] as any).low = prevEma21 - 1.5;
    (bars[currIdx] as any).volume = 120_000;

    const result = calculatePriceEmaSignals(bars);

    assert.equal(result.priceCrossEma21, true, 'PRICE_CROSS_EMA21 must be true');
    assert.equal(result.priceCrossEma44, false, 'PRICE_CROSS_EMA44 must be false');
    assert.equal(result.ema21RetestBounce, false, 'Breakout session itself is not a retest bounce');
    assert.ok(result.tags.includes('PRICE_CROSS_EMA21'), 'Tags must contain PRICE_CROSS_EMA21');
  });

  it('Event 1B (PRICE_CROSS_EMA44): Triggers when price crosses strictly above 44 EMA with valid EOD volume', () => {
    const bars = createDummyBars({ count: 55, basePrice: 150, trend: -0.5, volume: 80_000 });
    const closes = bars.map((b) => b.close!);
    const ema44 = calculateEmaSeries(closes, 44);

    const prevIdx = 53;
    const currIdx = 54;
    const prevEma44 = ema44[prevIdx]!;
    const currEma44 = ema44[currIdx]!;

    (bars[prevIdx] as any).close = prevEma44 - 1.5;
    (bars[currIdx] as any).open = prevEma44 - 0.5;
    (bars[currIdx] as any).close = currEma44 + 3.0;
    (bars[currIdx] as any).high = currEma44 + 4.0;
    (bars[currIdx] as any).low = prevEma44 - 1.0;
    (bars[currIdx] as any).volume = 200_000;

    const result = calculatePriceEmaSignals(bars);

    assert.equal(result.priceCrossEma44, true, 'PRICE_CROSS_EMA44 must be true');
    assert.ok(result.tags.includes('PRICE_CROSS_EMA44'), 'Tags must contain PRICE_CROSS_EMA44');
  });

  it('Event 2A (EMA21_RETEST_BOUNCE): Triggers on pullback to 21 EMA + bullish close after prior breakout', () => {
    // 35 bars: Uptrend base
    const bars = createDummyBars({ count: 35, basePrice: 100, trend: 0.8, volume: 100_000 });
    const breakoutIdx = 27;

    // Set up prior PRICE_CROSS_EMA21 breakout at bar index 27 (7 sessions ago)
    (bars[breakoutIdx - 1] as any).close = 110;
    (bars[breakoutIdx] as any).close = 118;
    (bars[breakoutIdx] as any).volume = 300_000; // Strong breakout volume

    // Sessions 28..33: Price rallied and then pulled back on lighter volume
    for (let i = 28; i < 34; i++) {
      (bars[i] as any).close = 117;
      (bars[i] as any).low = 115;
      (bars[i] as any).volume = 80_000; // Lighter pullback volume
    }

    // Latest session 34: Pullback tests 21 EMA zone (low touches EMA ~114.6) and bounces with bullish close
    const lastIdx = 34;
    (bars[lastIdx] as any).open = 115;
    (bars[lastIdx] as any).low = 114.5;
    (bars[lastIdx] as any).close = 117.5; // Bullish close > open and > EMA 21
    (bars[lastIdx] as any).high = 118;
    (bars[lastIdx] as any).volume = 120_000; // Below breakout volume (300k)

    const result = calculatePriceEmaSignals(bars);

    assert.equal(result.ema21RetestBounce, true, 'EMA21_RETEST_BOUNCE must trigger');
    assert.equal(result.priceCrossEma21, false, 'Retest session is distinct from breakout session');
    assert.ok(result.tags.includes('EMA21_RETEST_BOUNCE'), 'Tags must contain EMA21_RETEST_BOUNCE');
    assert.equal(result.ema21BreakoutDaysAgo, 7, 'Breakout occurred 7 sessions ago');
  });

  it('Event 2B (EMA44_RETEST_BOUNCE): Triggers on pullback to 44 EMA + bullish close after prior breakout', () => {
    const bars = createDummyBars({ count: 60, basePrice: 200, trend: 0.5, volume: 150_000 });
    let closes = bars.map((b) => b.close!);
    let ema44Series = calculateEmaSeries(closes, 44);

    // Prior breakout at bar 50 (10 sessions ago)
    const breakoutIdx = 50;
    (bars[breakoutIdx - 1] as any).close = ema44Series[breakoutIdx - 1]! - 2.0;
    (bars[breakoutIdx] as any).close = ema44Series[breakoutIdx]! + 4.0;
    (bars[breakoutIdx] as any).volume = 400_000; // High breakout volume

    // Sessions 51..58: Price holds above 44 EMA on lighter volume
    for (let i = 51; i < 59; i++) {
      const e = ema44Series[i]!;
      (bars[i] as any).close = e + 2.0;
      (bars[i] as any).low = e + 1.0;
      (bars[i] as any).volume = 110_000;
    }

    // Latest session 59: Retests 44 EMA zone and bounces with bullish close
    const lastIdx = 59;
    const currEma44 = ema44Series[lastIdx]!;
    (bars[lastIdx] as any).open = currEma44 + 0.5;
    (bars[lastIdx] as any).low = currEma44 * 1.01; // Dipped into 2% tolerance of 44 EMA
    (bars[lastIdx] as any).close = currEma44 + 3.5;
    (bars[lastIdx] as any).high = currEma44 + 4.0;
    (bars[lastIdx] as any).volume = 160_000;

    const result = calculatePriceEmaSignals(bars);

    assert.equal(result.ema44RetestBounce, true, 'EMA44_RETEST_BOUNCE must trigger');
    assert.ok(result.tags.includes('EMA44_RETEST_BOUNCE'), 'Tags must contain EMA44_RETEST_BOUNCE');
    assert.equal(result.ema44BreakoutDaysAgo, 9, 'Breakout occurred 9 sessions ago');
  });

  it('Retest Invalidation: Sustained multi-close breakdown below EMA invalidates retest bounce', () => {
    const bars = createDummyBars({ count: 35, basePrice: 100, trend: 0.8, volume: 100_000 });
    const closes = bars.map((b) => b.close!);
    const ema21 = calculateEmaSeries(closes, 21);

    // Prior breakout at 27
    const breakoutIdx = 27;
    (bars[breakoutIdx - 1] as any).close = ema21[breakoutIdx - 1]! - 1.0;
    (bars[breakoutIdx] as any).close = ema21[breakoutIdx]! + 2.5;

    // Sustained breakdown: 2 consecutive closes below EMA 21 at index 30 and 31
    (bars[30] as any).close = ema21[30]! - 1.5;
    (bars[31] as any).close = ema21[31]! - 2.0;

    // Latest bar attempts to bounce
    const lastIdx = 34;
    const currEma21 = ema21[lastIdx]!;
    (bars[lastIdx] as any).open = currEma21 + 0.1;
    (bars[lastIdx] as any).low = currEma21 * 1.005;
    (bars[lastIdx] as any).close = currEma21 + 1.5;

    const result = calculatePriceEmaSignals(bars);
    assert.equal(result.ema21RetestBounce, false, 'Retest must be invalidated after 2 consecutive closes below EMA');
  });

  it('Retest Invalidation: Deep close (>3%) breakdown below EMA invalidates retest bounce', () => {
    const bars = createDummyBars({ count: 35, basePrice: 100, trend: 0.8, volume: 100_000 });
    const closes = bars.map((b) => b.close!);
    const ema21 = calculateEmaSeries(closes, 21);

    const breakoutIdx = 27;
    (bars[breakoutIdx - 1] as any).close = ema21[breakoutIdx - 1]! - 1.0;
    (bars[breakoutIdx] as any).close = ema21[breakoutIdx]! + 2.5;

    // Deep breakdown: 1 close > 3% below EMA 21 at index 31
    (bars[31] as any).close = ema21[31]! * 0.95; // 5% below

    const lastIdx = 34;
    const currEma21 = ema21[lastIdx]!;
    (bars[lastIdx] as any).open = currEma21 + 0.1;
    (bars[lastIdx] as any).low = currEma21 * 1.005;
    (bars[lastIdx] as any).close = currEma21 + 1.5;

    const result = calculatePriceEmaSignals(bars);
    assert.equal(result.ema21RetestBounce, false, 'Retest must be invalidated after severe deep breakdown');
  });

  it('Safety Guard: Fails closed when history is insufficient (<21 for EMA21, <44 for EMA44)', () => {
    const shortBars15 = createDummyBars({ count: 15, basePrice: 100 });
    const res15 = calculatePriceEmaSignals(shortBars15);
    assert.equal(res15.priceCrossEma21, false);
    assert.equal(res15.ema21RetestBounce, false);
    assert.equal(res15.priceCrossEma44, false);
    assert.equal(res15.ema44RetestBounce, false);
    assert.equal(res15.tags.length, 0);

    const midBars30 = createDummyBars({ count: 30, basePrice: 100 });
    const res30 = calculatePriceEmaSignals(midBars30);
    // EMA44 requires 44 bars, so EMA44 signals must fail closed
    assert.equal(res30.priceCrossEma44, false);
    assert.equal(res30.ema44RetestBounce, false);
  });

  it('Safety Guard: Fails closed when corporate action discontinuity quarantine is active', () => {
    const bars = createDummyBars({ count: 50, basePrice: 100 });
    const closes = bars.map((b) => b.close!);
    const ema21 = calculateEmaSeries(closes, 21);

    (bars[48] as any).close = ema21[48]! - 2.0;
    (bars[49] as any).close = ema21[49]! + 2.0;

    // Normally would trigger PRICE_CROSS_EMA21, but quarantine is active
    const res = calculatePriceEmaSignals(bars, { quarantineDiscontinuity: true });
    assert.equal(res.priceCrossEma21, false, 'Must fail closed on corporate action quarantine');
    assert.equal(res.ema21RetestBounce, false);
    assert.equal(res.priceCrossEma44, false);
    assert.equal(res.ema44RetestBounce, false);
    assert.equal(res.tags.length, 0);
  });
});
