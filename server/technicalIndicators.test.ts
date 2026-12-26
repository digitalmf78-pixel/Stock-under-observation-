import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateAnchoredVwap,
  calculateEmaRibbonLatest,
  calculateEmaRibbonSeries,
  calculateEmaSeries,
  calculateLatestEma,
  calculateLatestRvol,
  calculateMarketAlignedLatestRvol,
  calculateMarketAlignedRvolSeries,
  calculateLatestWilderRsi,
  calculateMarketAlignedReturnPct,
  calculateMarketAlignedAvgTurnover20DCr,
  calculateMarketAlignedObvSeries,
  calculateMarketAlignedRollingVwapSeries,
  calculateRvolSeries,
  calculateUpDownVolumeRatio10D,
  calculateWilderRsiSeries,
  summarizeMarketAlignedObv,
  selectTradedPriceBarsForSeries,
  selectMarketVolumeRowsForSeries,
  selectMarketTurnoverRowsForSeries,
  type NumericInput,
} from './technicalIndicators.ts';

function assertClose(actual: number | null, expected: number | null, epsilon = 1e-9): void {
  assert.notEqual(expected, null, 'Expected reference value must not be null');
  assert.notEqual(actual, null, `Expected number near ${expected}, got null`);
  assert.ok(
    Math.abs((actual as number) - (expected as number)) <= epsilon,
    `Expected ${actual} to be within ${epsilon} of ${expected}`
  );
}

describe('Technical traded-price history series provenance', () => {
  const rows = [
    { date: '2026-10-01', series: 'EQ', close: 100, volume: 1000, trades: 100 },
    { date: '2026-10-02', series: 'BE', close: 150, volume: 2000, trades: 200 },
    { date: '2026-10-03', series: 'EQ', close: 102, volume: 1200, trades: 110 },
    { date: '2026-10-04', series: 'EQ', close: 102, volume: 0, trades: 0 },
    { date: '2026-10-05', series: 'EQ', close: 104, volume: 1300, trades: 120 },
  ];

  it('uses only the current NSE series and skips explicitly verified no-trade rows', () => {
    const selected = selectTradedPriceBarsForSeries(rows, 'EQ');
    assert.deepEqual(selected?.map((row) => row.close), [100, 102, 104]);
    assert.equal(selectTradedPriceBarsForSeries(rows, 'BE')?.length, 1);
  });

  it('blocks malformed or duplicate same-series observations instead of silently compressing them', () => {
    assert.equal(
      selectTradedPriceBarsForSeries([...rows, { date: '2026-10-06', series: 'EQ', close: null, volume: 100, trades: 10 }], 'EQ'),
      null
    );
    assert.equal(
      selectTradedPriceBarsForSeries([...rows, { date: '2026-10-05', series: 'EQ', close: 104, volume: 1300, trades: 120 }], 'EQ'),
      null
    );
    assert.equal(
      selectTradedPriceBarsForSeries([...rows, { date: '2026-10-04', series: 'EQ', close: 104, volume: 1300, trades: 120 }], 'EQ'),
      null
    );
  });

  it('does not calculate technical history for unknown or conflicting series labels', () => {
    assert.equal(selectTradedPriceBarsForSeries(rows, 'UNKNOWN'), null);
    assert.equal(selectTradedPriceBarsForSeries(rows, 'EQ_DUPLICATE_CONFLICT'), null);
  });
});

describe('Market turnover series provenance', () => {
  it('keeps EQ turnover baselines separate from interleaved BE/BZ observations', () => {
    const rows = [
      { date: '2026-10-01', series: 'EQ', turnoverLacs: 1000, volume: 10000 },
      { date: '2026-10-02', series: 'BE', turnoverLacs: 9000, volume: 90000 },
      { date: '2026-10-03', series: 'BZ', turnoverLacs: 8000, volume: 80000 },
      { date: '2026-10-04', series: 'EQ', turnoverLacs: 1200, volume: 12000 },
    ];
    assert.deepEqual(
      selectMarketTurnoverRowsForSeries(rows, 'EQ'),
      [
        { date: '2026-10-01', turnoverLacs: 1000, volume: 10000 },
        { date: '2026-10-04', turnoverLacs: 1200, volume: 12000 },
      ]
    );
    assert.deepEqual(selectMarketTurnoverRowsForSeries(rows, 'BE'), [
      { date: '2026-10-02', turnoverLacs: 9000, volume: 90000 },
    ]);
    assert.deepEqual(selectMarketTurnoverRowsForSeries(rows, 'UNKNOWN'), []);
  });

  it('prevents a high-turnover BE session from inflating the EQ liquidity baseline', () => {
    const sessions = Array.from(
      { length: 20 },
      (_, index) => `2026-10-${String(index + 1).padStart(2, '0')}`
    );
    const mixedRows = sessions.map((date, index) => ({
      date,
      series: index === 9 ? 'BE' : 'EQ',
      turnoverLacs: index === 9 ? 10000 : 150,
      volume: index === 9 ? 1000000 : 15000,
    }));
    const eqRows = selectMarketTurnoverRowsForSeries(mixedRows, 'EQ');
    const contaminatedAverage = calculateMarketAlignedAvgTurnover20DCr(
      mixedRows,
      sessions,
      sessions[19],
      false,
      20
    );
    const eqAverage = calculateMarketAlignedAvgTurnover20DCr(
      eqRows,
      sessions,
      sessions[19],
      false,
      20
    );
    assert.ok((contaminatedAverage ?? 0) > 1.5);
    assert.equal(eqAverage, 1.425);
  });
});

describe('EMA (21, 44, 200) - SMA-seeded recursive calculation & index alignment', () => {
  it('returns all nulls when close array is shorter than period and rejects invalid periods', () => {
    const shortCloses = Array.from({ length: 20 }, (_, i) => 100 + i);
    const ema21 = calculateEmaSeries(shortCloses, 21);
    assert.equal(ema21.length, 20);
    assert.ok(ema21.every((v) => v === null));
    assert.equal(calculateLatestEma(shortCloses, 21), null);

    assert.throws(() => calculateEmaSeries(shortCloses, 0), RangeError);
    assert.throws(() => calculateEmaSeries(shortCloses, -5), RangeError);
    assert.throws(() => calculateEmaSeries(shortCloses, 14.5), RangeError);
  });

  it('fails closed when finite closes overflow EMA seed or recursion arithmetic', () => {
    const overflowSeed = [Number.MAX_VALUE, Number.MAX_VALUE, 1];
    const seedResult = calculateEmaSeries(overflowSeed, 2);
    assert.equal(seedResult[1], null);
    assert.ok(seedResult.every((value) => value === null || Number.isFinite(value)));

    const overflowRecursion = [Number.MAX_VALUE, -Number.MAX_VALUE];
    const recursiveResult = calculateEmaSeries(overflowRecursion, 1);
    assert.ok(recursiveResult.every((value) => value === null || Number.isFinite(value)));
  });

  it('seeds EMA(21) with SMA(21) at index 20 and applies (Close - PrevEMA) * (2/22) + PrevEMA', () => {
    const first21 = Array.from({ length: 21 }, (_, i) => 10 + i);
    const closes = [...first21, 42, 31];

    const series = calculateEmaSeries(closes, 21);
    assert.equal(series.length, closes.length);
    for (let i = 0; i < 20; i++) {
      assert.equal(series[i], null);
    }

    const expectedSeed = 20;
    assertClose(series[20], expectedSeed);

    const k = 2 / 22;
    const expected21 = (42 - expectedSeed) * k + expectedSeed;
    assertClose(series[21], expected21);

    const expected22 = (31 - expected21) * k + expected21;
    assertClose(series[22], expected22);
    assertClose(calculateLatestEma(closes, 21), expected22);
  });

  it('computes EMA(44) and EMA(200) accurately via calculateEmaRibbonSeries & calculateEmaRibbonLatest', () => {
    const closes = [...Array.from({ length: 200 }, (_, i) => i + 1), 250, 260];

    const ribbon = calculateEmaRibbonSeries(closes);
    assert.equal(ribbon.ema21.length, closes.length);
    assert.equal(ribbon.ema44.length, closes.length);
    assert.equal(ribbon.ema200.length, closes.length);
    assert.equal(ribbon.ema21.slice(0, 20).every((v) => v === null), true);
    assert.equal(ribbon.ema44.slice(0, 43).every((v) => v === null), true);
    assert.equal(ribbon.ema200.slice(0, 199).every((v) => v === null), true);

    assertClose(ribbon.ema44[43], 22.5);
    const k44 = 2 / (44 + 1);
    assertClose(ribbon.ema44[44], (45 - 22.5) * k44 + 22.5);

    assertClose(ribbon.ema200[199], 100.5);
    const k200 = 2 / (200 + 1);
    const ema200Bar200 = (250 - 100.5) * k200 + 100.5;
    const ema200Bar201 = (260 - ema200Bar200) * k200 + ema200Bar200;
    assertClose(ribbon.ema200[200], ema200Bar200);
    assertClose(ribbon.ema200[201], ema200Bar201);

    const latest = calculateEmaRibbonLatest(closes);
    assertClose(latest.ema21, ribbon.ema21[201]);
    assertClose(latest.ema44, ribbon.ema44[201]);
    assertClose(latest.ema200, ema200Bar201);
  });

  it('preserves exact date/index alignment without splicing or filtering warm-up null and NaN entries', () => {
    // 2 leading invalid values + 21 valid [10..30] + 1 mid-series NaN + 1 valid 42 = 25 points
    const dates = Array.from({ length: 25 }, (_, i) => `2026-10-${String(i + 1).padStart(2, '0')}`);
    const closes: NumericInput[] = [
      null,
      Number.NaN,
      ...Array.from({ length: 21 }, (_, i) => 10 + i),
      Number.NaN,
      42,
    ];

    const ema21 = calculateEmaSeries(closes, 21);

    // Output length MUST equal input dates length; no warm-up nulls/NaNs spliced out
    assert.equal(ema21.length, dates.length);
    for (let i = 0; i < 22; i++) {
      assert.equal(ema21[i], null);
    }
    // Seed at index 22 (aligned with 2026-10-23) = SMA([10..30]) = 20
    assertClose(ema21[22], 20);
    // Mid-series NaN at index 23 stays null in place
    assert.equal(ema21[23], null);
    // Index 24 (aligned with 2026-10-25) resumes cleanly from PrevEMA = 20
    assertClose(ema21[24], (42 - 20) * (2 / 22) + 20);
  });
});

describe("RSI (14) - Wilder's Smoothing & index alignment", () => {
  it('returns null series when length <= period and rejects invalid periods', () => {
    const closes = Array.from({ length: 14 }, (_, i) => 100 + i);
    const rsi = calculateWilderRsiSeries(closes, 14);
    assert.equal(rsi.length, 14);
    assert.ok(rsi.every((v) => v === null));
    assert.equal(calculateLatestWilderRsi(closes, 14), null);

    assert.throws(() => calculateWilderRsiSeries(closes, 0), RangeError);
  });

  it('fails closed when finite closes overflow RSI price-change or average arithmetic', () => {
    const closes: NumericInput[] = [
      ...Array.from({ length: 15 }, (_, i) => i % 2 === 0 ? Number.MAX_VALUE : -Number.MAX_VALUE),
      Number.MAX_VALUE,
    ];
    const result = calculateWilderRsiSeries(closes, 14);
    assert.ok(result.every((value) => value === null || (Number.isFinite(value) && value >= 0 && value <= 100)));
  });

  it("matches exact Wilder's Smoothing ((PrevAvg * 13 + Current) / 14) and preserves index alignment across null/NaN", () => {
    const baseCloses = [
      44.34, 44.09, 44.15, 43.61, 44.33, 44.83, 45.10, 45.42, 45.84, 46.08,
      45.89, 46.03, 45.61, 46.28, 46.28, 46.00, 46.03,
    ];
    // Prepend 2 warm-up null/NaN entries; indices must shift by +2 and never be spliced out
    const paddedCloses: NumericInput[] = [null, Number.NaN, ...baseCloses];
    const series = calculateWilderRsiSeries(paddedCloses, 14);

    assert.equal(series.length, paddedCloses.length);
    for (let i = 0; i < 16; i++) {
      assert.equal(series[i], null);
    }

    let initGains = 0;
    let initLosses = 0;
    for (let i = 1; i <= 14; i++) {
      const diff = baseCloses[i] - baseCloses[i - 1];
      if (diff > 0) initGains += diff;
      else if (diff < 0) initLosses += Math.abs(diff);
    }
    let avgGain = initGains / 14;
    let avgLoss = initLosses / 14;
    assertClose(series[16], 100 - 100 / (1 + avgGain / avgLoss), 1e-7);

    avgGain = (avgGain * 13 + 0) / 14;
    avgLoss = (avgLoss * 13 + 0.28) / 14;
    assertClose(series[17], 100 - 100 / (1 + avgGain / avgLoss), 1e-7);

    avgGain = (avgGain * 13 + 0.03) / 14;
    avgLoss = (avgLoss * 13 + 0) / 14;
    const expectedLast = 100 - 100 / (1 + avgGain / avgLoss);
    assertClose(series[18], expectedLast, 1e-7);
    assertClose(calculateLatestWilderRsi(paddedCloses, 14), expectedLast, 1e-7);
  });

  it('handles monotonic uptrends (100), monotonic downtrends (0), and flat series (50)', () => {
    const up = Array.from({ length: 16 }, (_, i) => 100 + i);
    const down = Array.from({ length: 16 }, (_, i) => 200 - i);
    const flat = new Array(16).fill(150);

    assert.equal(calculateLatestWilderRsi(up, 14), 100);
    assert.equal(calculateLatestWilderRsi(down, 14), 0);
    assert.equal(calculateLatestWilderRsi(flat, 14), 50);
  });
});

describe('RVOL (Relative Volume) - 21-point guard clause & NaN/Infinity prevention', () => {
  it('returns null (never 0 or Infinity) when historical volume array length is < 21', () => {
    const volumes20 = new Array(20).fill(100_000);
    assert.equal(calculateLatestRvol(volumes20), null);
    assert.equal(calculateLatestRvol([]), null);

    const series20 = calculateRvolSeries(volumes20);
    assert.equal(series20.length, 20);
    assert.ok(series20.every((v) => v === null));
  });

  it('computes exact RVOL once 21 data points exist and keeps 20 warm-up indices as null', () => {
    // 20 prior bars of 100,000 + current bar of 250,000 -> RVOL = 2.5x
    const volumes = [...new Array(20).fill(100_000), 250_000, 150_000];
    const series = calculateRvolSeries(volumes, 20);

    assert.equal(series.length, 22);
    for (let i = 0; i < 20; i++) {
      assert.equal(series[i], null);
    }
    assertClose(series[20], 2.5);

    // Index 21: prior 20 bars = 19 * 100,000 + 250,000 = 2,150,000 -> avg = 107,500
    const expected21 = 150_000 / 107_500;
    assertClose(series[21], expected21);
    assertClose(calculateLatestRvol(volumes, 20), expected21);
  });

  it('returns null instead of Infinity, 0, or NaN when baseline average is 0 or inputs contain null/NaN', () => {
    const zeroBaseline = [...new Array(20).fill(0), 50_000];
    assert.equal(calculateLatestRvol(zeroBaseline), null);
    assert.equal(calculateRvolSeries(zeroBaseline)[20], null);

    const zeroCurrent = [...new Array(20).fill(100_000), 0];
    assert.equal(calculateLatestRvol(zeroCurrent), null);

    const withNaN = [...new Array(19).fill(100_000), Number.NaN, 200_000];
    assert.equal(calculateLatestRvol(withNaN), null);

    const withNull = [...new Array(19).fill(100_000), null, 200_000];
    assert.equal(calculateLatestRvol(withNull), null);
  });
});

describe('Market-aligned RVOL calendar and source integrity', () => {
  const sessions = Array.from({ length: 21 }, (_, i) =>
    new Date(Date.parse('2026-10-01T00:00:00Z') + i * 86_400_000).toISOString().slice(0, 10)
  );
  const rows = sessions.map((date, i) => ({ date, volume: i === 20 ? 2000 : 1000 }));

  it('isolates RVOL volume history by selected NSE series and preserves valid zero-volume sessions', () => {
    const mixedRows = [
      { date: sessions[0], series: 'EQ', volume: 1000 },
      { date: sessions[1], series: 'BE', volume: 9000 },
      { date: sessions[2], series: 'EQ', volume: 0 },
      ...sessions.slice(3, 20).map((date) => ({ date, series: 'EQ', volume: 1000 })),
      { date: sessions[20], series: 'EQ', volume: 2000 },
    ];
    const eqRows = selectMarketVolumeRowsForSeries(mixedRows, 'EQ');
    assert.equal(eqRows.length, 20);
    assert.equal(eqRows[1].volume, 0, 'A valid zero-volume EQ session remains part of the baseline');
    assert.equal(calculateMarketAlignedLatestRvol(eqRows, sessions, sessions[20]), null,
      'A missing EQ observation in the 20-session window must not be backfilled with BE volume');

    const completeEqRows = sessions.map((date, i) => ({
      date,
      series: 'EQ',
      volume: i === 20 ? 2000 : 1000,
    }));
    assertClose(
      calculateMarketAlignedLatestRvol(
        selectMarketVolumeRowsForSeries(completeEqRows, 'EQ'),
        sessions,
        sessions[20]
      ),
      2
    );
    assert.deepEqual(selectMarketVolumeRowsForSeries(mixedRows, 'UNKNOWN'), []);
  });

  it('calculates RVOL on 20 prior sessions plus the current NSE session', () => {
    assertClose(calculateMarketAlignedLatestRvol(rows, sessions, sessions[20]), 2);
  });

  it('fails closed on duplicate, malformed, or impossible NSE calendar dates', () => {
    assert.equal(calculateMarketAlignedLatestRvol(rows, [...sessions, sessions[20]], sessions[20]), null);
    assert.equal(calculateMarketAlignedLatestRvol(rows, [...sessions.slice(0, 20), '2026-02-30'], '2026-02-30'), null);
    assert.equal(calculateMarketAlignedRvolSeries(rows, [...sessions, sessions[20]]).size, 0);
  });

  it('fails closed when source rows contain malformed, missing, or off-calendar dates', () => {
    assert.equal(
      calculateMarketAlignedLatestRvol([...rows, { date: '', volume: 1000 }], sessions, sessions[20]),
      null
    );
    assert.equal(
      calculateMarketAlignedLatestRvol([...rows, { date: '2026-02-30', volume: 1000 }], sessions, sessions[20]),
      null
    );
    assert.equal(
      calculateMarketAlignedLatestRvol([...rows, { date: '2026-09-30', volume: 1000 }], sessions, sessions[20]),
      null
    );
    assert.equal(
      calculateMarketAlignedRvolSeries([...rows, { date: '2026-09-30', volume: 1000 }], sessions).size,
      0
    );
  });

  it('keeps sector RVOL null until a complete 20-market-session baseline exists and across missing sector sessions', () => {
    const longSessions = Array.from({ length: 32 }, (_, i) =>
      new Date(Date.parse('2026-08-03T00:00:00Z') + i * 86_400_000).toISOString().slice(0, 10)
    );
    const completeRows = longSessions.map((date, i) => ({
      date,
      volume: i === 20 || i === 31 ? 2000 : 1000,
    }));
    const completeSeries = calculateMarketAlignedRvolSeries(completeRows, longSessions, 20);
    assert.equal(completeSeries.get(longSessions[19]), null, 'The first 20 observations have no 20-session baseline');
    assertClose(completeSeries.get(longSessions[20]) ?? null, 2);

    const postGapRows = longSessions.map((date, i) => ({
      date,
      volume: i === 31 ? 2000 : 1000,
    }));
    const missingSectorSessionRows = postGapRows.filter((row) => row.date !== longSessions[10]);
    const gapSeries = calculateMarketAlignedRvolSeries(missingSectorSessionRows, longSessions, 20);
    assert.equal(gapSeries.get(longSessions[20]), null, 'A missing sector aggregate inside the prior 20 sessions invalidates RVOL');
    assertClose(gapSeries.get(longSessions[31]) ?? null, 2, 1e-9);
  });

  it('invalidates conflicting same-session volume observations instead of choosing one', () => {
    const conflictingRows = [...rows, { date: sessions[20], volume: 9000 }];
    assert.equal(calculateMarketAlignedLatestRvol(conflictingRows, sessions, sessions[20]), null);
    assert.equal(calculateMarketAlignedRvolSeries(conflictingRows, sessions).get(sessions[20]), null);
  });
});

describe('Calendar-Aligned OBV & Multi-Day Rolling / Anchored VWAP', () => {
  const sessions = Array.from({ length: 10 }, (_, i) =>
    new Date(Date.parse('2026-10-05T00:00:00Z') + i * 86_400_000).toISOString().slice(0, 10)
  );

  it('computes calendar-aligned OBV preserving missing NSE sessions without corrupting reference close', () => {
    // Session[2] is intentionally missing (holiday/no data gap); close rises across gap from 105 -> 110
    const rows = [
      { date: sessions[0], close: 100, volume: 1000 },
      { date: sessions[1], close: 105, volume: 2000 }, // +2000 -> OBV = 2000
      // sessions[2] missing -> OBV holds 2000
      { date: sessions[3], close: 110, volume: 1500 }, // 110 > 105 -> +1500 -> OBV = 3500
      { date: sessions[4], close: 108, volume: 500 },  // 108 < 110 -> -500 -> OBV = 3000
      { date: sessions[5], close: 108, volume: 900 },  // flat -> OBV = 3000
    ];

    const series = calculateMarketAlignedObvSeries(rows, sessions);
    assert.equal(series.get(sessions[0]), 0);
    assert.equal(series.get(sessions[1]), 2000);
    assert.equal(series.get(sessions[2]), 2000);
    assert.equal(series.get(sessions[3]), 3500);
    assert.equal(series.get(sessions[4]), 3000);
    assert.equal(series.get(sessions[5]), 3000);

    const snap = summarizeMarketAlignedObv(rows, sessions, sessions[5], 5);
    assert.equal(snap.latestObv, 3000);
    assert.equal(snap.obvLookback, 0);
    assert.equal(snap.obvChange, 3000);
    assert.equal(snap.obvTrend, 'RISING');
    assert.equal(snap.validSessions, 5);
  });

  it('computes true volume-weighted multi-day rolling VWAP distinct from single-day avgPrice', () => {
    // 5 sessions: Day 0..3 heavy volume at ~100, Day 4 light volume at 120 (singleDay avgPrice = 120!)
    // Rolling 5D VWAP must stay volume-weighted near ~100.49, NOT equal 120!
    const rows = [
      { date: sessions[0], close: 100, avgPrice: 100, volume: 100_000, turnoverLacs: 100 },
      { date: sessions[1], close: 100, avgPrice: 100, volume: 100_000, turnoverLacs: 100 },
      { date: sessions[2], close: 100, avgPrice: 100, volume: 100_000, turnoverLacs: 100 },
      { date: sessions[3], close: 100, avgPrice: 100, volume: 100_000, turnoverLacs: 100 },
      { date: sessions[4], close: 120, avgPrice: 120, volume: 10_000, turnoverLacs: 12 },
    ];

    const rolling5 = calculateMarketAlignedRollingVwapSeries(rows, sessions, 5);
    // Warm-up days return null
    assert.equal(rolling5.get(sessions[0]), null);
    assert.equal(rolling5.get(sessions[3]), null);

    // Total value = 412 Lacs = 41,200,000; Total volume = 410,000 -> 41,200,000 / 410,000 = 100.4878
    assertClose(rolling5.get(sessions[4]) ?? null, 100.4878, 1e-4);

    // Anchored VWAP from sessions[1] through sessions[4]: value=312 Lacs, vol=310,000 -> 100.6452
    const anchored = calculateAnchoredVwap(rows, sessions, sessions[1], sessions[4]);
    assertClose(anchored, 100.6452, 1e-4);
  });

  it('rejects conflicting duplicate-date OBV and VWAP rows while accepting exact duplicates', () => {
    const exactObvRows = [
      { date: '2026-10-04', close: 99, volume: 500 },
      { date: sessions[0], close: 100, volume: 1000 },
      { date: sessions[1], close: 105, volume: 2000 },
      { date: sessions[1], close: 105, volume: 2000 },
      { date: sessions[2], close: 110, volume: 1500 },
    ];
    const exactObv = calculateMarketAlignedObvSeries(exactObvRows, sessions);
    assert.equal(exactObv.get(sessions[2]), 3500);
    assert.equal(summarizeMarketAlignedObv(exactObvRows, sessions, sessions[2], 1).validSessions, 3);

    const obvRows = [
      { date: sessions[0], close: 100, volume: 1000 },
      { date: sessions[1], close: 105, volume: 2000 },
      { date: sessions[1], close: 105, volume: 9000 },
      { date: sessions[2], close: 110, volume: 1500 },
    ];
    const obv = calculateMarketAlignedObvSeries(obvRows, sessions);
    assert.equal(obv.get(sessions[1]), null, 'Conflicting source rows must not carry forward a stale OBV value');
    assert.equal(obv.get(sessions[2]), 0, 'OBV starts a new comparable segment after a conflicted session');
    const conflictedAsOfSnapshot = summarizeMarketAlignedObv(obvRows, sessions, sessions[1], 1);
    assert.equal(conflictedAsOfSnapshot.latestObv, null);
    assert.equal(conflictedAsOfSnapshot.obvTrend, 'DATA NOT AVAILABLE');
    const obvSnapshot = summarizeMarketAlignedObv(obvRows, sessions, sessions[2], 1);
    assert.equal(obvSnapshot.validSessions, 2);
    assert.equal(obvSnapshot.latestObv, null, 'A conflict inside the comparison window invalidates the OBV trend');
    assert.equal(obvSnapshot.obvTrend, 'DATA NOT AVAILABLE');
    const postConflictRows = [...obvRows, { date: sessions[3], close: 112, volume: 2000 }];
    const postConflictSnapshot = summarizeMarketAlignedObv(postConflictRows, sessions, sessions[3], 1);
    assert.equal(postConflictSnapshot.obvTrend, 'RISING', 'A complete comparison window after the reset may be evaluated');

    const exactVwapRows = [
      { date: sessions[0], close: 100, avgPrice: 100, volume: 1000 },
      { date: sessions[1], close: 101, avgPrice: 101, volume: 1000 },
      { date: sessions[2], close: 102, avgPrice: 102, volume: 1000 },
      { date: sessions[3], close: 103, avgPrice: 103, volume: 1000 },
      { date: sessions[4], close: 104, avgPrice: 104, volume: 1000 },
      { date: sessions[4], close: 104, avgPrice: 104, volume: 1000 },
    ];
    const exactRolling = calculateMarketAlignedRollingVwapSeries(exactVwapRows, sessions, 5);
    assertClose(exactRolling.get(sessions[4]) ?? null, 102);
    assertClose(
      calculateAnchoredVwap(exactVwapRows, sessions, sessions[0], sessions[4]),
      102
    );

    const conflictingVwapRows = [
      ...exactVwapRows.slice(0, -1),
      { date: sessions[4], close: 104, avgPrice: 104, volume: 2000 },
    ];
    const conflictingRolling = calculateMarketAlignedRollingVwapSeries(conflictingVwapRows, sessions, 5);
    assert.equal(conflictingRolling.get(sessions[4]), null);
    assert.equal(
      calculateAnchoredVwap(conflictingVwapRows, sessions, sessions[0], sessions[4]),
      null
    );

    const invalidPriorVwapRows = exactVwapRows.slice(0, -1).map((row) =>
      row.date === sessions[2] ? { ...row, volume: -1 } : row
    );
    assert.equal(
      calculateMarketAlignedRollingVwapSeries(invalidPriorVwapRows, sessions, 5).get(sessions[4]),
      null,
      'A present but invalid prior source row must block a partial rolling VWAP'
    );
    assert.equal(
      calculateAnchoredVwap(invalidPriorVwapRows, sessions, sessions[0], sessions[4]),
      null,
      'A present but invalid prior source row must block anchored VWAP'
    );

    const zeroVolumePriorRows = exactVwapRows.slice(0, -1).map((row) =>
      row.date === sessions[2] ? { ...row, volume: 0 } : row
    );
    zeroVolumePriorRows.push({ ...zeroVolumePriorRows[2] });
    assert.notEqual(
      calculateMarketAlignedRollingVwapSeries(zeroVolumePriorRows, sessions, 5).get(sessions[4]),
      null,
      'Exact duplicate zero-volume no-trade rows must not be mistaken for conflicting evidence'
    );
    assert.notEqual(
      calculateAnchoredVwap(zeroVolumePriorRows, sessions, sessions[0], sessions[4]),
      null,
      'Anchored VWAP may skip a valid no-trade session'
    );

    const invalidLatestVwapRows = exactVwapRows.map((row) =>
      row.date === sessions[4] ? { ...row, volume: 0 } : row
    );
    assert.equal(
      calculateMarketAlignedRollingVwapSeries(invalidLatestVwapRows, sessions, 5).get(sessions[4]),
      null
    );
    assert.equal(
      calculateAnchoredVwap(invalidLatestVwapRows, sessions, sessions[0], sessions[4]),
      null
    );
    assert.equal(
      calculateAnchoredVwap(exactVwapRows.slice(0, -2), sessions, sessions[0], sessions[4]),
      null,
      'Anchored VWAP must not return a stale value when the as-of session is missing'
    );
  });
});



describe('10-session up/down volume ratio', () => {
  it('excludes flat-close volume and requires ten complete traded bars', () => {
    const bars = [
      { close: 101, prevClose: 100, volume: 100 },
      { close: 99, prevClose: 100, volume: 100 },
      { close: 100, prevClose: 100, volume: 100 },
      { close: 102, prevClose: 100, volume: 100 },
      { close: 98, prevClose: 100, volume: 100 },
      { close: 100, prevClose: 100, volume: 100 },
      { close: 103, prevClose: 100, volume: 100 },
      { close: 97, prevClose: 100, volume: 100 },
      { close: 100, prevClose: 100, volume: 100 },
      { close: 100, prevClose: 100, volume: 100 },
    ];
    assertClose(calculateUpDownVolumeRatio10D(bars), 1);
    assert.equal(calculateUpDownVolumeRatio10D(bars.slice(0, 9)), null);
    assert.equal(
      calculateUpDownVolumeRatio10D(bars.map((bar) => ({ ...bar, close: 100, prevClose: 100 }))),
      null,
      'All-flat volume is not directional evidence'
    );
    assert.equal(
      calculateUpDownVolumeRatio10D(bars.map((bar, idx) => idx === 4 ? { ...bar, prevClose: null } : bar)),
      null,
      'A missing previous close blocks the 10-bar ratio'
    );
    assert.equal(
      calculateUpDownVolumeRatio10D(bars.map((bar) => ({ ...bar, close: 101, prevClose: 100 }))),
      5,
      'The no-down-volume cap remains unchanged'
    );
  });
});

describe('Exact-session aligned return calculation', () => {
  const sessions = Array.from({ length: 25 }, (_, i) =>
    new Date(Date.parse('2026-10-05T00:00:00Z') + i * 86_400_000).toISOString().slice(0, 10)
  );

  it('uses exactly 20 NSE session intervals and accepts exact duplicate closes', () => {
    const rows = sessions.slice(-21).map((date, index) => ({
      date,
      close: 100 + index,
    }));
    const exactDuplicate = { ...rows[5] };
    assert.equal(calculateMarketAlignedReturnPct([...rows, exactDuplicate], sessions, sessions[24]), 20);
  });

  it('returns unavailable rather than stretching the sample across a missing session', () => {
    const rows = sessions.slice(-21).map((date, index) => ({
      date,
      close: 100 + index,
    })).filter((row) => row.date !== sessions[12]);
    assert.equal(calculateMarketAlignedReturnPct(rows, sessions, sessions[24]), null);
  });

  it('rejects invalid and conflicting as-of or historical closes', () => {
    const rows = sessions.slice(-21).map((date, index) => ({
      date,
      close: 100 + index,
    }));
    assert.equal(
      calculateMarketAlignedReturnPct(rows.map((row, index) => index === 20 ? { ...row, close: 0 } : row), sessions, sessions[24]),
      null
    );
    assert.equal(
      calculateMarketAlignedReturnPct([...rows, { ...rows[7], close: 999 }], sessions, sessions[24]),
      null
    );
    assert.equal(calculateMarketAlignedReturnPct(rows, sessions, '2026-12-31'), null);
  });
});


describe('20-session market-aligned average turnover integrity', () => {
  const sessions = Array.from({ length: 20 }, (_, i) => `2026-11-${String(i + 1).padStart(2, '0')}`);
  const asOfDate = sessions[19];

  it('requires a full 20-session non-IPO window and the as-of row', () => {
    const fullRows = sessions.map((date) => ({ date, turnoverLacs: 1000, volume: 100_000 }));
    assertClose(calculateMarketAlignedAvgTurnover20DCr(fullRows, sessions, asOfDate, false), 10);
    assert.equal(
      calculateMarketAlignedAvgTurnover20DCr(fullRows.slice(0, 19), sessions, asOfDate, false),
      null,
      'Missing as-of row must block the liquidity average'
    );
    assert.equal(
      calculateMarketAlignedAvgTurnover20DCr(fullRows.slice(1), sessions.slice(1), asOfDate, false),
      null,
      'A non-IPO with fewer than 20 market sessions must not use a shortened window'
    );
  });

  it('treats absent stock rows conservatively as zero turnover, but never treats a corrupt present row as zero', () => {
    const fullRows = sessions.map((date) => ({ date, turnoverLacs: 1000, volume: 100_000 }));
    const oneMissing = fullRows.filter((row) => row.date !== sessions[0]);
    assertClose(calculateMarketAlignedAvgTurnover20DCr(oneMissing, sessions, asOfDate, false), 9.5);

    const corruptPresent = fullRows.map((row, i) =>
      i === 4 ? { ...row, turnoverLacs: null } : row
    );
    assert.equal(
      calculateMarketAlignedAvgTurnover20DCr(corruptPresent, sessions, asOfDate, false),
      null,
      'A present row with missing turnover is corrupt evidence, not a zero'
    );
  });

  it('accepts exact duplicate session rows but invalidates conflicting duplicate turnover evidence', () => {
    const fullRows = sessions.map((date) => ({ date, turnoverLacs: 1000, volume: 100_000 }));
    assertClose(
      calculateMarketAlignedAvgTurnover20DCr([...fullRows, { ...fullRows[3] }], sessions, asOfDate, false),
      10
    );
    const conflicting = [...fullRows, { date: sessions[3], turnoverLacs: 2000, volume: 100_000 }];
    assert.equal(
      calculateMarketAlignedAvgTurnover20DCr(conflicting, sessions, asOfDate, false),
      null,
      'Conflicting duplicate turnover values must invalidate the window'
    );
  });

  it('does not turn one IPO observation into a liquid 20-session average', () => {
    const row = { date: asOfDate, volume: 100_000, turnoverLacs: 20_000 };
    for (const verified of [false, true]) {
      assert.equal(calculateMarketAlignedAvgTurnover20DCr(
        [row, row], sessions, asOfDate, true, 20, sessions[18], [], verified
      ), null);
    }
  });

  it('uses a bounded two-session minimum for recent IPO turnover history', () => {
    const ipoSessions = sessions.slice(-2);
    const ipoRows = ipoSessions.map((date) => ({ date, turnoverLacs: 500, volume: 50_000 }));
    assertClose(
      calculateMarketAlignedAvgTurnover20DCr(ipoRows, sessions, asOfDate, true, 20, ipoSessions[0], [], true),
      5
    );
  });
});
