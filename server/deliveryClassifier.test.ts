import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  CONFLICT_SERIES_TOKEN,
  buildSeriesDeliveryTimeline,
  classifySettlementSeries,
  computeAverageDelivery5D,
  computeDeliveryCategoryAtSlice,
  computeDeliveryQuantityRatio,
  computeDynamicDeliveryStreak,
  describeSeriesDeliveryContext,
  evaluateDeliveryQuantityRatio,
  isTradeToTradeSeries,
  isDeliveryAB,
  isUnknownOrConflictingSeries,
  normalizeSeriesCode,
  type DeliveryQuantityInput,
  type DeliverySessionInput,
} from './deliveryClassifier.ts';
import {
  classifySwingTier,
  computeFunnelTierCounts,
  resolveValidatedDeliveryCategory,
} from './funnelClassifier.ts';

function makeSessions(
  values: Array<number | null>,
  startIso = '2026-11-01',
  series = 'EQ'
): DeliverySessionInput[] {
  const startMs = Date.parse(`${startIso}T00:00:00Z`);
  return values.map((delivPer, idx) => ({
    date: new Date(startMs + idx * 86_400_000).toISOString().slice(0, 10),
    series,
    delivPer,
  }));
}

describe('Delivery A/B over up to 30 trading sessions', () => {
  it('passes A and B at the inclusive 60% boundary on the latest five sessions', () => {
    const sessions = makeSessions(new Array(5).fill(60));
    const res = computeDeliveryCategoryAtSlice(sessions, sessions[4].date, false);
    assert.equal(res.total30dSessions, 5);
    assert.equal(res.valid30dCount, 5);
    assert.equal(res.dailyGt60Count, 5);
    assert.equal(res.rolling5dGt60Count, 5);
    assert.equal(res.passA, true);
    assert.equal(res.passB, true);
    assert.equal(res.deliveryCategory, 'A_AND_B');
  });

  it('counts qualifying days anywhere in the last 30 and accepts exact 60 percent mean', () => {
    const olderFiveOnly = makeSessions([...new Array(5).fill(80), ...new Array(10).fill(40)]);
    const res = computeDeliveryCategoryAtSlice(olderFiveOnly, olderFiveOnly[14].date, false);
    assert.equal(res.total30dSessions, 15);
    assert.equal(res.valid30dCount, 15);
    assert.equal(res.dailyGt60Count, 5);
    assert.equal(res.passA, false);
    assert.equal(res.passB, true);
    assert.equal(res.deliveryCategory, 'B_ONLY');

    const oldSixOnly = makeSessions([...new Array(6).fill(100), ...new Array(24).fill(50)]);
    const six = computeDeliveryCategoryAtSlice(oldSixOnly, oldSixOnly[29].date, false);
    assert.equal(six.dailyGt60Count, 6);
    assert.equal(six.average30d, 60);
    assert.equal(six.passA, true);
    assert.equal(six.passB, true);
    assert.equal(six.deliveryCategory, 'A_AND_B');
  });

  it('requires five valid EQ observations and distinguishes mean from daily count', () => {
    const oneBelow = makeSessions([70, 70, 70, 70, 59]);
    const below = computeDeliveryCategoryAtSlice(oneBelow, oneBelow[4].date, false);
    assert.equal(below.passA, true);
    assert.equal(below.passB, false);
    assert.equal(below.deliveryCategory, 'A_ONLY');

    const oneMissing = makeSessions([70, 70, 70, 70, null]);
    const missing = computeDeliveryCategoryAtSlice(oneMissing, oneMissing[4].date, false);
    assert.equal(missing.deliveryCategory, 'WAIT_FOR_DATA');
    assert.equal(missing.passA, false);
    assert.equal(missing.passB, false);
  });

  it('excludes all observations older than 30 sessions', () => {
    const sessions = makeSessions([...new Array(30).fill(70), ...new Array(30).fill(10)]);
    const first = computeDeliveryCategoryAtSlice(sessions, sessions[29].date, false);
    assert.equal(first.total30dSessions, 30);
    assert.equal(first.deliveryCategory, 'A_AND_B');
    const later = computeDeliveryCategoryAtSlice(sessions, sessions[59].date, false);
    assert.equal(later.total30dSessions, 30);
    assert.equal(later.deliveryCategory, 'NONE');
  });

  it('waits when fewer than five valid observations or latest series evidence is missing', () => {
    const four = makeSessions(new Array(4).fill(80));
    assert.equal(computeDeliveryCategoryAtSlice(four, four[3].date, false).deliveryCategory, 'WAIT_FOR_DATA');

    const five = makeSessions([...new Array(4).fill(80), null]);
    const shortValid = computeDeliveryCategoryAtSlice(five, five[4].date, false);
    assert.equal(shortValid.deliveryCategory, 'WAIT_FOR_DATA');
    assert.equal(shortValid.valid30dCount, 4);

    const missingLatestSeries = makeSessions(new Array(5).fill(80));
    missingLatestSeries[4] = { date: missingLatestSeries[4].date, series: undefined, delivPer: null };
    assert.equal(
      computeDeliveryCategoryAtSlice(missingLatestSeries, missingLatestSeries[4].date, false).deliveryCategory,
      'WAIT_FOR_DATA'
    );
  });

  it('fails closed on conflicting duplicate dates even when callers bypass the timeline builder', () => {
    const eq = makeSessions(new Array(5).fill(80), '2026-11-02', 'EQ');
    const exact = [...eq, { ...eq[0] }];
    assert.equal(computeDeliveryCategoryAtSlice(exact, eq[4].date, false).deliveryCategory, 'A_AND_B');
    assert.equal(computeAverageDelivery5D(exact, false, eq[4].date), 80);

    const mixedSeries = [...eq, { ...eq[0], series: 'BE', delivPer: 100 }];
    assert.equal(
      computeDeliveryCategoryAtSlice(mixedSeries, eq[4].date, false).deliveryCategory,
      'WAIT_FOR_DATA'
    );
    assert.equal(computeAverageDelivery5D(mixedSeries, false, eq[4].date), null);

    const conflictingValue = [...eq, { ...eq[0], delivPer: 99 }];
    assert.equal(
      computeDeliveryCategoryAtSlice(conflictingValue, eq[4].date, false).deliveryCategory,
      'WAIT_FOR_DATA'
    );
    assert.equal(computeAverageDelivery5D(conflictingValue, false, eq[4].date), null);
  });

  it('computes the five-day delivery average only from valid EQ observations', () => {
    const eq = makeSessions(new Array(5).fill(80), '2026-11-02', 'EQ');
    assert.equal(computeAverageDelivery5D(eq, false, eq[4].date), 80);

    for (const nonEqSeries of ['BE', 'BZ', 'SM', 'ST', 'ZZ']) {
      const rows = makeSessions(new Array(5).fill(100), '2026-11-02', nonEqSeries);
      assert.equal(computeAverageDelivery5D(rows, false, rows[4].date), null, nonEqSeries);
    }

    const unknown = makeSessions(new Array(5).fill(80), '2026-11-02');
    unknown[4] = { ...unknown[4], series: undefined };
    assert.equal(computeAverageDelivery5D(unknown, false, unknown[4].date), null);

    const ipoNonEq = makeSessions([80, 80, 80], '2026-11-02', 'BE');
    assert.equal(computeAverageDelivery5D(ipoNonEq, true, ipoNonEq[2].date), null);

    // IPO history does not turn a 2-4 session partial mean into a metric labelled 5D.
    for (const count of [2, 3, 4]) {
      const shortIpo = makeSessions(new Array(count).fill(80), '2026-11-02', 'EQ');
      assert.equal(computeAverageDelivery5D(shortIpo, true, shortIpo[count - 1].date), null);
      assert.equal(
        computeDeliveryCategoryAtSlice(shortIpo, shortIpo[count - 1].date, true).deliveryCategory,
        'WAIT_FOR_DATA'
      );
    }

    const fiveSessionIpo = makeSessions(new Array(5).fill(80), '2026-11-02', 'EQ');
    assert.equal(computeAverageDelivery5D(fiveSessionIpo, true, fiveSessionIpo[4].date), 80);
  });

  it('does not reuse a prior five-session PASS when the latest NSE market session row is missing', () => {
    const validRows = makeSessions(new Array(5).fill(80), '2026-11-02');
    const latestMarketSession = '2026-11-09';
    const marketSessions = [...validRows.map((row) => row.date), latestMarketSession];
    const timeline = buildSeriesDeliveryTimeline(validRows, 'EQ', marketSessions);

    assert.equal(timeline[timeline.length - 1]?.date, latestMarketSession);
    assert.equal(timeline[timeline.length - 1]?.delivPer, null);
    assert.equal(
      computeDeliveryCategoryAtSlice(timeline, latestMarketSession, false).deliveryCategory,
      'WAIT_FOR_DATA'
    );
    assert.equal(computeAverageDelivery5D(timeline, false, latestMarketSession), null);
    const streak = computeDynamicDeliveryStreak(timeline, false, latestMarketSession);
    assert.equal(streak.latestCategory, 'WAIT_FOR_DATA');
  });

  it('invalidates duplicate same-date delivery rows when series or delivery evidence conflicts', () => {
    const base = makeSessions([80, 80, 80, 80, 80], '2026-11-02');
    const mixedSeries = [
      base[0],
      { ...base[0], series: 'BE', delivPer: 100 },
      ...base.slice(1),
    ];
    const mixedTimeline = buildSeriesDeliveryTimeline(mixedSeries, 'EQ');
    assert.equal(mixedTimeline[0].series, CONFLICT_SERIES_TOKEN);
    assert.equal(mixedTimeline[0].delivPer, null);
    assert.equal(
      computeDeliveryCategoryAtSlice(mixedTimeline, base[4].date, false).deliveryCategory,
      'WAIT_FOR_DATA'
    );

    const mixedValues = [
      base[0],
      { ...base[0], delivPer: 95 },
      ...base.slice(1),
    ];
    const valueTimeline = buildSeriesDeliveryTimeline(mixedValues, 'EQ');
    assert.equal(valueTimeline[0].series, CONFLICT_SERIES_TOKEN);
    assert.equal(valueTimeline[0].delivPer, null);
    assert.equal(
      computeDeliveryCategoryAtSlice(valueTimeline, base[4].date, false).deliveryCategory,
      'WAIT_FOR_DATA'
    );

    const evidenceBase = base.map((row) => ({
      ...row,
      volume: 100_000,
      trades: 1_000,
      delivQty: 80_000,
    }));
    const samePercentageConflictingSource = [
      evidenceBase[0],
      { ...evidenceBase[0], volume: 200_000, trades: 2_000, delivQty: 160_000 },
      ...evidenceBase.slice(1),
    ];
    const sourceConflictTimeline = buildSeriesDeliveryTimeline(
      samePercentageConflictingSource,
      'EQ'
    );
    assert.equal(sourceConflictTimeline[0].series, CONFLICT_SERIES_TOKEN);
    assert.equal(sourceConflictTimeline[0].delivPer, null);
    assert.equal(
      computeDeliveryCategoryAtSlice(sourceConflictTimeline, base[4].date, false).deliveryCategory,
      'WAIT_FOR_DATA'
    );
    assert.equal(computeAverageDelivery5D(sourceConflictTimeline, false, base[4].date), null);

    const exactDuplicates = [base[0], { ...base[0] }, ...base.slice(1)];
    const exactTimeline = buildSeriesDeliveryTimeline(exactDuplicates, 'EQ');
    assert.equal(exactTimeline[0].series, 'EQ');
    assert.equal(exactTimeline[0].delivPer, 80);
    assert.equal(
      computeDeliveryCategoryAtSlice(exactTimeline, base[4].date, false).deliveryCategory,
      'A_AND_B'
    );
  });

  it('rejects delivery percentages on no-trade or impossible delivery-quantity rows', () => {
    const base = makeSessions(new Array(5).fill(80), '2026-11-02');
    const noTrade = base.map((row, idx) => ({
      ...row,
      volume: idx === 4 ? 0 : 100_000,
      delivQty: idx === 4 ? 0 : 80_000,
    }));
    const noTradeTimeline = buildSeriesDeliveryTimeline(noTrade, 'EQ');
    assert.equal(noTradeTimeline[4].delivPer, null);
    assert.equal(
      computeDeliveryCategoryAtSlice(noTradeTimeline, base[4].date, false).deliveryCategory,
      'WAIT_FOR_DATA'
    );

    const zeroTrades = base.map((row, idx) => ({
      ...row,
      volume: 100_000,
      trades: idx === 4 ? 0 : 1_000,
      delivQty: 80_000,
    }));
    const zeroTradesTimeline = buildSeriesDeliveryTimeline(zeroTrades, 'EQ');
    assert.equal(zeroTradesTimeline[4].delivPer, null);
    assert.equal(
      computeDeliveryCategoryAtSlice(zeroTradesTimeline, base[4].date, false).deliveryCategory,
      'WAIT_FOR_DATA'
    );

    const impossibleQuantity = base.map((row, idx) => ({
      ...row,
      volume: 100_000,
      delivQty: idx === 4 ? 100_001 : 80_000,
    }));
    const corruptTimeline = buildSeriesDeliveryTimeline(impossibleQuantity, 'EQ');
    assert.equal(corruptTimeline[4].delivPer, null);
    assert.equal(
      computeDeliveryCategoryAtSlice(corruptTimeline, base[4].date, false).deliveryCategory,
      'WAIT_FOR_DATA'
    );

    const inconsistentPercentage = base.map((row, idx) => ({
      ...row,
      volume: 100_000,
      trades: 1_000,
      delivQty: idx === 4 ? 20_000 : 80_000,
      delivPer: 80,
    }));
    const inconsistentTimeline = buildSeriesDeliveryTimeline(inconsistentPercentage, 'EQ');
    assert.equal(inconsistentTimeline[4].delivPer, null);
    assert.equal(
      computeDeliveryCategoryAtSlice(inconsistentTimeline, base[4].date, false).deliveryCategory,
      'WAIT_FOR_DATA'
    );
    assert.equal(computeAverageDelivery5D(inconsistentTimeline, false, base[4].date), null);

    // Direct public calculation paths must apply the same raw-source integrity checks.
    assert.equal(
      computeDeliveryCategoryAtSlice(inconsistentPercentage, base[4].date, false).deliveryCategory,
      'WAIT_FOR_DATA'
    );
    assert.equal(computeAverageDelivery5D(inconsistentPercentage, false, base[4].date), null);

    // Real NSE data is rounded to two decimals; this valid rounded percentage must remain accepted.
    const roundedValid = base.map((row) => ({
      ...row,
      volume: 43_393,
      trades: 1_714,
      delivQty: 24_470,
      delivPer: 56.39,
    }));
    assert.equal(computeAverageDelivery5D(roundedValid, false, base[4].date), 56.39);
    assert.equal(
      computeDeliveryCategoryAtSlice(roundedValid, base[4].date, false).deliveryCategory,
      'NONE'
    );

    const missingDeliveryQuantity = base.map((row, idx) => ({
      ...row,
      volume: 100_000,
      trades: 500,
      delivQty: idx === 4 ? null : 80_000,
    }));
    const missingQtyTimeline = buildSeriesDeliveryTimeline(missingDeliveryQuantity, 'EQ');
    assert.equal(missingQtyTimeline[4].delivPer, null);
    assert.equal(
      computeDeliveryCategoryAtSlice(missingQtyTimeline, base[4].date, false).deliveryCategory,
      'WAIT_FOR_DATA'
    );
  });

  it('does not bridge series-switch gaps or promote BE/BZ mandatory delivery', () => {
    const eqHistory = makeSessions(new Array(10).fill(80));
    const withGap = eqHistory.map((row, idx) => idx === 4 ? { ...row, series: 'BE', delivPer: 100 } : row);
    const timeline = buildSeriesDeliveryTimeline(withGap, 'EQ');
    const gapRes = computeDeliveryCategoryAtSlice(timeline, timeline[9].date, false);
    assert.equal(gapRes.deliveryCategory, 'A_AND_B');
    assert.equal(gapRes.valid30dCount, 9);

    for (const series of ['BE', 'BZ']) {
      const t2t = makeSessions(new Array(10).fill(100), '2026-11-01', series);
      const res = computeDeliveryCategoryAtSlice(t2t, t2t[9].date, false);
      assert.equal(res.passA, false);
      assert.equal(res.passB, false);
      assert.equal(res.deliveryCategory, 'NONE');
    }
  });
});
describe('Dynamic five-session A_AND_B streak', () => {
  it('requires five consecutive daily evaluations where both A and B pass', () => {
    const sessions = makeSessions(new Array(34).fill(70), '2026-10-01');
    const streak4 = computeDynamicDeliveryStreak(sessions.slice(0, 33), false);
    assert.equal(streak4.latestCategory, 'A_AND_B');
    assert.equal(streak4.consecutiveStreak, 29);

    const streak5 = computeDynamicDeliveryStreak(sessions, false);
    assert.equal(streak5.latestCategory, 'A_AND_B');
    assert.equal(streak5.consecutiveStreak, 30);
    assert.equal(streak5.totalQualifyingSessions, 30);
    assert.equal(streak5.firstStreakDate, sessions[4].date);
    assert.equal(streak5.deliveryStatus, 'ACTIVE_STREAK_30D');
  });

  it('resets the current streak when either A or B fails and starts a new streak after recovery', () => {
    const values = [
      ...new Array(34).fill(70),
      ...new Array(5).fill(0),
      ...new Array(31).fill(70),
    ];
    const sessions = makeSessions(values, '2026-09-01');
    const streak = computeDynamicDeliveryStreak(sessions, false);
    assert.equal(streak.latestCategory, 'A_AND_B');
    assert.equal(streak.consecutiveStreak, 27);
    assert.equal(streak.totalQualifyingSessions, 57);
    assert.equal(streak.firstStreakDate, sessions[43].date);
  });

  it('keeps unknown/conflicting endpoint series in WAIT state', () => {
    const sessions = makeSessions(new Array(30).fill(80));
    sessions[29] = { ...sessions[29], series: CONFLICT_SERIES_TOKEN, delivPer: null };
    const conflict = computeDynamicDeliveryStreak(sessions, false);
    assert.equal(conflict.latestCategory, 'WAIT_FOR_DATA');
    assert.equal(conflict.deliveryStatus, 'SERIES_CONFLICT_WAIT');
  });
});

describe('Priority 3: Delivery Quantity Baseline (evaluateDeliveryQuantityRatio & computeDeliveryQuantityRatio)', () => {
  const sessions25 = Array.from({ length: 25 }, (_, i) =>
    new Date(Date.parse('2026-10-01T00:00:00Z') + i * 86_400_000).toISOString().slice(0, 10)
  );
  const asOfDate = sessions25[24];
  const prior20Dates = sessions25.slice(4, 24);

  it('excludes prior non-EQ series from the EQ delivery quantity baseline', () => {
    const rows: DeliveryQuantityInput[] = [
      ...prior20Dates.map((date, idx) =>
        idx < 15
          ? { date, delivQty: 1000, volume: 5000, series: 'EQ' }
          : { date, delivQty: 9000, volume: 10000, series: 'BE' }
      ),
      { date: asOfDate, delivQty: 2000, volume: 6000, series: 'EQ' },
    ];

    const result = evaluateDeliveryQuantityRatio(rows, sessions25, asOfDate, false);
    assert.equal(result.status, 'OK');
    assert.equal(result.activeValidCount, 15);
    assert.equal(result.unknownCount, 5);
    assert.equal(result.baselineAvgDelivQty, 1000);
    assert.equal(result.ratio, 2);
  });

  it('does not accept production EQ delivery quantities when total traded volume is missing', () => {
    const missingVolumeBaseline: DeliveryQuantityInput[] = [
      ...prior20Dates.map((date, idx) => ({
        date,
        delivQty: 1000,
        volume: idx < 11 ? null : 5000,
        series: 'EQ',
      })),
      { date: asOfDate, delivQty: 2000, volume: 6000, series: 'EQ' },
    ];
    const baselineResult = evaluateDeliveryQuantityRatio(
      missingVolumeBaseline,
      sessions25,
      asOfDate,
      false
    );
    assert.equal(baselineResult.status, 'INSUFFICIENT_DATA');
    assert.equal(baselineResult.activeValidCount, 9);
    assert.equal(baselineResult.unknownCount, 11);
    assert.equal(baselineResult.ratio, null);

    const missingLatestVolume = evaluateDeliveryQuantityRatio(
      [
        ...prior20Dates.map((date) => ({ date, delivQty: 1000, volume: 5000, series: 'EQ' })),
        { date: asOfDate, delivQty: 2000, volume: null, series: 'EQ' },
      ],
      sessions25,
      asOfDate,
      false
    );
    assert.equal(missingLatestVolume.status, 'INSUFFICIENT_DATA');
    assert.equal(missingLatestVolume.ratio, null);
  });

  it('rejects conflicting duplicate-date rows whose series differs even when quantities match', () => {
    const duplicateDate = prior20Dates[0];
    const rows: DeliveryQuantityInput[] = [
      ...prior20Dates.map((date) => ({ date, delivQty: 1000, volume: 5000, series: 'EQ' })),
      { date: duplicateDate, delivQty: 1000, volume: 5000, series: 'BE' },
      { date: asOfDate, delivQty: 2000, volume: 6000, series: 'EQ' },
    ];

    const result = evaluateDeliveryQuantityRatio(rows, sessions25, asOfDate, false);
    assert.equal(result.status, 'CORRUPT_DATA');
    assert.equal(result.ratio, null);
    assert.equal(result.corruptCount, 1);
  });

  it('includes valid zero-delivery traded sessions in baseline and returns ratio 0 when latest traded session has zero delivery', () => {
    const rows: DeliveryQuantityInput[] = [
      ...prior20Dates.map((date, idx) => ({
        date,
        delivQty: idx < 2 ? 0 : 1000,
        volume: 5000,
      })),
      { date: asOfDate, delivQty: 0, volume: 4000 },
    ];

    const evalRes = evaluateDeliveryQuantityRatio(rows, sessions25, asOfDate, false);
    assert.equal(evalRes.status, 'OK');
    assert.equal(evalRes.validZeroCount, 2);
    assert.equal(evalRes.activeValidCount, 20);
    // Mean across 20 traded sessions: (18 * 1000 + 2 * 0) / 20 = 900
    assert.equal(evalRes.baselineAvgDelivQty, 900);
    assert.equal(evalRes.ratio, 0);
    assert.equal(computeDeliveryQuantityRatio(rows, sessions25, asOfDate, false), 0);
  });

  it('distinguishes no-trade latest session from zero delivery and rejects baselines dominated by no-trade sessions', () => {
    // Case A: latest session has volume=0, delivQty=0 -> NO_TRADE_SESSION (ratio null)
    const noTradeLatestRows: DeliveryQuantityInput[] = [
      ...prior20Dates.map((date) => ({ date, delivQty: 1000, volume: 5000 })),
      { date: asOfDate, delivQty: 0, volume: 0 },
    ];
    const noTradeLatest = evaluateDeliveryQuantityRatio(noTradeLatestRows, sessions25, asOfDate, false);
    assert.equal(noTradeLatest.status, 'NO_TRADE_SESSION');
    assert.equal(noTradeLatest.ratio, null);
    assert.equal(computeDeliveryQuantityRatio(noTradeLatestRows, sessions25, asOfDate, false), null);

    // Case B: 12 no-trade sessions in prior 20 leaves only 8 active traded sessions (< minRequiredCount = 10)
    // Must return INSUFFICIENT_DATA instead of letting 12 zeros drag down the average and inflate ratio
    const mostlyNoTradeRows: DeliveryQuantityInput[] = [
      ...prior20Dates.map((date, idx) =>
        idx < 12
          ? { date, delivQty: 0, volume: 0 }
          : { date, delivQty: 1000, volume: 5000 }
      ),
      { date: asOfDate, delivQty: 2000, volume: 6000 },
    ];
    const deadBaseline = evaluateDeliveryQuantityRatio(mostlyNoTradeRows, sessions25, asOfDate, false);
    assert.equal(deadBaseline.status, 'INSUFFICIENT_DATA');
    assert.equal(deadBaseline.noTradeCount, 12);
    assert.equal(deadBaseline.activeValidCount, 8);
    assert.equal(deadBaseline.ratio, null);

    // Case C: bounded no-trade sessions (e.g. 2 out of 20) still allow baseline when >= 10 active sessions exist
    const twoNoTradeRows: DeliveryQuantityInput[] = [
      ...prior20Dates.map((date, idx) =>
        idx < 2
          ? { date, delivQty: 0, volume: 0 }
          : { date, delivQty: 1000, volume: 5000 }
      ),
      { date: asOfDate, delivQty: 1800, volume: 6000 },
    ];
    const boundedRes = evaluateDeliveryQuantityRatio(twoNoTradeRows, sessions25, asOfDate, false);
    assert.equal(boundedRes.status, 'OK');
    assert.equal(boundedRes.noTradeCount, 2);
    assert.equal(boundedRes.activeValidCount, 18);
    assert.equal(boundedRes.baselineAvgDelivQty, 900);
    assert.equal(boundedRes.ratio, 2);
  });

  it('never converts missing rows to zero and returns INSUFFICIENT_DATA or MISSING_LATEST_ROW', () => {
    // Missing latest row on asOfDate -> MISSING_LATEST_ROW
    const missingLatestRows: DeliveryQuantityInput[] = prior20Dates.map((date) => ({
      date,
      delivQty: 1000,
      volume: 5000,
    }));
    const latestMissingRes = evaluateDeliveryQuantityRatio(missingLatestRows, sessions25, asOfDate, false);
    assert.equal(latestMissingRes.status, 'MISSING_LATEST_ROW');
    assert.equal(latestMissingRes.ratio, null);

    // 11 missing rows inside the strict 20-NSE-session window leaves only 9 active sessions (< 10)
    // Even if earlier rows exist outside the 20-session window (sessions25[0..3]), lookback must stay 20
    const sparse20Rows: DeliveryQuantityInput[] = [
      ...sessions25.slice(0, 4).map((date) => ({ date, delivQty: 1000, volume: 5000 })),
      ...prior20Dates.slice(11).map((date) => ({ date, delivQty: 1000, volume: 5000 })),
      { date: asOfDate, delivQty: 2000, volume: 5000 },
    ];
    const sparseRes = evaluateDeliveryQuantityRatio(sparse20Rows, sessions25, asOfDate, false);
    assert.equal(sparseRes.status, 'INSUFFICIENT_DATA');
    assert.equal(sparseRes.windowSessionCount, 20);
    assert.equal(sparseRes.missingRowCount, 11);
    assert.equal(sparseRes.activeValidCount, 9);
    assert.equal(sparseRes.ratio, null);

    // 5 missing rows leaves 15 valid observations -> divided by 15 (not diluted by 5 fabricated zeros)
    const partialRows: DeliveryQuantityInput[] = [
      ...prior20Dates.slice(5).map((date) => ({ date, delivQty: 1000, volume: 5000 })),
      { date: asOfDate, delivQty: 2000, volume: 6000 },
    ];
    const partialRes = evaluateDeliveryQuantityRatio(partialRows, sessions25, asOfDate, false);
    assert.equal(partialRes.status, 'OK');
    assert.equal(partialRes.missingRowCount, 5);
    assert.equal(partialRes.activeValidCount, 15);
    assert.equal(partialRes.baselineAvgDelivQty, 1000);
    assert.equal(partialRes.ratio, 2);
  });

  it('requires at least 75% known baseline coverage and blocks archive-missing NSE sessions', () => {
    const halfCoverageRows: DeliveryQuantityInput[] = [
      ...prior20Dates.slice(10).map((date) => ({ date, delivQty: 1000, volume: 5000 })),
      { date: asOfDate, delivQty: 2000, volume: 5000 },
    ];
    const halfCoverage = evaluateDeliveryQuantityRatio(halfCoverageRows, sessions25, asOfDate, false);
    assert.equal(halfCoverage.status, 'INSUFFICIENT_DATA');
    assert.equal(halfCoverage.activeValidCount, 10);
    assert.equal(halfCoverage.missingRowCount, 10);
    assert.equal(halfCoverage.ratio, null);

    const mostlyCoveredRows: DeliveryQuantityInput[] = [
      ...prior20Dates.slice(5).map((date) => ({ date, delivQty: 1000, volume: 5000 })),
      { date: asOfDate, delivQty: 2000, volume: 5000 },
    ];
    const mostlyCovered = evaluateDeliveryQuantityRatio(mostlyCoveredRows, sessions25, asOfDate, false);
    assert.equal(mostlyCovered.status, 'OK');
    assert.equal(mostlyCovered.activeValidCount, 15);
    assert.equal(mostlyCovered.ratio, 2);

    const unavailableDate = prior20Dates[4];
    const archiveGap = evaluateDeliveryQuantityRatio(
      mostlyCoveredRows,
      sessions25,
      asOfDate,
      false,
      20,
      undefined,
      [unavailableDate]
    );
    assert.equal(archiveGap.status, 'CORRUPT_DATA');
    assert.equal(archiveGap.ratio, null);
    assert.equal(archiveGap.corruptCount, 1);
    assert.equal(
      computeDeliveryQuantityRatio(
        mostlyCoveredRows,
        sessions25,
        asOfDate,
        false,
        20,
        undefined,
        [unavailableDate]
      ),
      null,
      'The numeric ratio wrapper must preserve archive-unavailable session blocking'
    );

    const knownNoTradeRows: DeliveryQuantityInput[] = [
      ...prior20Dates.slice(0, 5).map((date) => ({ date, delivQty: 0, volume: 0, trades: 0 })),
      ...prior20Dates.slice(10).map((date) => ({ date, delivQty: 1000, volume: 5000 })),
      { date: asOfDate, delivQty: 2000, volume: 5000 },
    ];
    const knownNoTrade = evaluateDeliveryQuantityRatio(knownNoTradeRows, sessions25, asOfDate, false);
    assert.equal(knownNoTrade.status, 'OK');
    assert.equal(knownNoTrade.activeValidCount, 10);
    assert.equal(knownNoTrade.noTradeCount, 5);
    assert.equal(knownNoTrade.validCount, 15);
    assert.equal(knownNoTrade.baselineAvgDelivQty, 1000 * 10 / 15);

    const latestArchiveGap = evaluateDeliveryQuantityRatio(
      mostlyCoveredRows,
      sessions25,
      asOfDate,
      false,
      20,
      undefined,
      [asOfDate]
    );
    assert.equal(latestArchiveGap.status, 'CORRUPT_DATA');
    assert.equal(latestArchiveGap.ratio, null);
  });

  it('rejects corrupt delivery/volume values instead of silently dropping them or clamping to zero', () => {
    const corruptCases: DeliveryQuantityInput[] = [
      { date: prior20Dates[5], delivQty: -10, volume: 5000 },
      { date: prior20Dates[5], delivQty: Number.NaN, volume: 5000 },
      { date: prior20Dates[5], delivQty: 6000, volume: 5000 }, // delivQty > volume
      { date: prior20Dates[5], delivQty: 1000, volume: -5 },
    ];

    for (const badRow of corruptCases) {
      const rows: DeliveryQuantityInput[] = [
        ...prior20Dates.map((date) => (date === badRow.date ? badRow : { date, delivQty: 1000, volume: 5000 })),
        { date: asOfDate, delivQty: 2000, volume: 5000 },
      ];
      const res = evaluateDeliveryQuantityRatio(rows, sessions25, asOfDate, false);
      assert.equal(res.status, 'CORRUPT_DATA');
      assert.equal(res.corruptCount, 1);
      assert.equal(res.ratio, null);
    }

    // Corrupt latest session also yields CORRUPT_DATA
    const corruptLatestRows: DeliveryQuantityInput[] = [
      ...prior20Dates.map((date) => ({ date, delivQty: 1000, volume: 5000 })),
      { date: asOfDate, delivQty: 7000, volume: 5000 },
    ];
    const latestRes = evaluateDeliveryQuantityRatio(corruptLatestRows, sessions25, asOfDate, false);
    assert.equal(latestRes.status, 'CORRUPT_DATA');
    assert.equal(latestRes.ratio, null);
  });

  it('rejects contradictory zero-volume/trade-count evidence as corrupt', () => {
    const validPrior = prior20Dates.map((date) => ({
      date,
      delivQty: 1_000,
      volume: 5_000,
      trades: 100,
    }));
    const volumeWithoutTrades = evaluateDeliveryQuantityRatio(
      [
        ...validPrior,
        { date: asOfDate, delivQty: 0, volume: 5_000, trades: 0 },
      ],
      sessions25,
      asOfDate,
      false
    );
    assert.equal(volumeWithoutTrades.status, 'CORRUPT_DATA');
    assert.equal(volumeWithoutTrades.ratio, null);

    const tradesWithoutVolume = evaluateDeliveryQuantityRatio(
      [
        ...validPrior.slice(0, 19),
        { date: prior20Dates[19], delivQty: 0, volume: 0, trades: 10 },
        { date: asOfDate, delivQty: 1_000, volume: 5_000, trades: 100 },
      ],
      sessions25,
      asOfDate,
      false
    );
    assert.equal(tradesWithoutVolume.status, 'CORRUPT_DATA');
    assert.equal(tradesWithoutVolume.ratio, null);
    assert.equal(tradesWithoutVolume.corruptCount, 1);
  });

  it('rejects conflicting duplicate dates in delivery quantity baseline inputs', () => {
    const cleanRows: DeliveryQuantityInput[] = [
      ...prior20Dates.map((date) => ({ date, delivQty: 1000, volume: 5000, trades: 100 })),
      { date: asOfDate, delivQty: 2000, volume: 6000, trades: 120 },
    ];
    const exactDuplicates = [
      ...cleanRows,
      { ...cleanRows[0] },
      { ...cleanRows[cleanRows.length - 1] },
    ];
    assert.equal(
      evaluateDeliveryQuantityRatio(exactDuplicates, sessions25, asOfDate, false).status,
      'OK'
    );

    const conflictingPrior = [
      ...cleanRows,
      { ...cleanRows[0], delivQty: 1500 },
    ];
    const priorResult = evaluateDeliveryQuantityRatio(
      conflictingPrior,
      sessions25,
      asOfDate,
      false
    );
    assert.equal(priorResult.status, 'CORRUPT_DATA');
    assert.equal(priorResult.corruptCount, 1);
    assert.equal(priorResult.ratio, null);

    const conflictingLatest = [
      ...cleanRows,
      { ...cleanRows[cleanRows.length - 1], delivQty: 2500 },
    ];
    const latestResult = evaluateDeliveryQuantityRatio(
      conflictingLatest,
      sessions25,
      asOfDate,
      false
    );
    assert.equal(latestResult.status, 'CORRUPT_DATA');
    assert.equal(latestResult.ratio, null);
  });

  it('returns ZERO_BASELINE when valid baseline average is 0 and enforces IPO vs standard insufficient-data cutoffs', () => {
    // Valid traded sessions with zero delivery across all 20 days -> ZERO_BASELINE (never divides by zero)
    const allZeroRows: DeliveryQuantityInput[] = [
      ...prior20Dates.map((date) => ({ date, delivQty: 0, volume: 2000 })),
      { date: asOfDate, delivQty: 500, volume: 2000 },
    ];
    const zeroBaseRes = evaluateDeliveryQuantityRatio(allZeroRows, sessions25, asOfDate, false);
    assert.equal(zeroBaseRes.status, 'ZERO_BASELINE');
    assert.equal(zeroBaseRes.baselineAvgDelivQty, 0);
    assert.equal(zeroBaseRes.ratio, null);

    // Fewer than 20 NSE market sessions available for non-IPO -> INSUFFICIENT_DATA
    const shortSessions = sessions25.slice(0, 15);
    const shortRows = shortSessions.map((date) => ({ date, delivQty: 1000, volume: 5000 }));
    const shortNonIpo = evaluateDeliveryQuantityRatio(
      shortRows,
      shortSessions,
      shortSessions[shortSessions.length - 1],
      false
    );
    assert.equal(shortNonIpo.status, 'INSUFFICIENT_DATA');
    assert.equal(shortNonIpo.ratio, null);

    // IPO with 1 prior session -> INSUFFICIENT_DATA; IPO with 2 prior sessions -> OK
    const ipo1Prior = evaluateDeliveryQuantityRatio(
      shortRows.slice(0, 2),
      shortSessions.slice(0, 2),
      shortSessions[1],
      true,
      20,
      shortSessions[0]
    );
    assert.equal(ipo1Prior.status, 'INSUFFICIENT_DATA');
    assert.equal(ipo1Prior.ratio, null);

    const ipo2Prior = evaluateDeliveryQuantityRatio(
      [
        { date: shortSessions[0], delivQty: 1000, volume: 5000 },
        { date: shortSessions[1], delivQty: 1000, volume: 5000 },
        { date: shortSessions[2], delivQty: 2500, volume: 5000 },
      ],
      shortSessions.slice(0, 3),
      shortSessions[2],
      true,
      20,
      shortSessions[0]
    );
    assert.equal(ipo2Prior.status, 'OK');
    assert.equal(ipo2Prior.ratio, 2.5);
  });
});

describe('Trade-to-Trade (BE/BZ) settlement classification & accumulation clarity', () => {
  it('explicitly flags BE and BZ series as T2T_MANDATORY with explanatory note while leaving EQ clean', () => {
    assert.equal(isTradeToTradeSeries('BE'), true);
    assert.equal(isTradeToTradeSeries('bz'), true);
    assert.equal(isTradeToTradeSeries('EQ'), false);
    assert.equal(isTradeToTradeSeries(null), false);

    assert.equal(classifySettlementSeries('EQ'), 'EQ_NORMAL');
    assert.equal(classifySettlementSeries('BE'), 'T2T_MANDATORY');
    assert.equal(classifySettlementSeries('BZ'), 'T2T_MANDATORY');
    assert.equal(classifySettlementSeries('SM'), 'OTHER');

    const beCtx = describeSeriesDeliveryContext('be');
    assert.equal(beCtx.series, 'BE');
    assert.equal(beCtx.isT2tSeries, true);
    assert.equal(beCtx.settlementSeriesType, 'T2T_MANDATORY');
    assert.ok(beCtx.t2tDeliveryNote?.includes('100% gross delivery settlement'));

    const eqCtx = describeSeriesDeliveryContext('EQ');
    assert.equal(eqCtx.series, 'EQ');
    assert.equal(eqCtx.isT2tSeries, false);
    assert.equal(eqCtx.settlementSeriesType, 'EQ_NORMAL');
    assert.equal(eqCtx.t2tDeliveryNote, null);
  });

  it('never promotes 100% BE/BZ T2T delivery to confirmed EQ accumulation (A/B or T1/T2) while permitting T3 RVOL tracking', () => {
    for (const t2tSeries of ['BE', 'BZ'] as const) {
      const sessions = makeSessions(new Array(15).fill(100), '2026-11-01', t2tSeries);
      const asOfDate = sessions[sessions.length - 1].date;

      const slice = computeDeliveryCategoryAtSlice(sessions, asOfDate, false);
      assert.equal(slice.passA, false);
      assert.equal(slice.passB, false);
      assert.equal(slice.deliveryCategory, 'NONE');

      const streak = computeDynamicDeliveryStreak(sessions, false, asOfDate);
      assert.equal(streak.latestCategory, 'NONE');
      assert.equal(streak.consecutiveStreak, 0);
      assert.equal(streak.totalQualifyingSessions, 0);
      assert.equal(streak.deliveryStatus, 'T2T_MANDATORY_DELIVERY');

      // Funnel classification blocks T1_READY and T2_ACCUMULATION even with A_AND_B input,
      // while allowing T3_RVOL_WATCH for liquid high-RVOL green candles.
      assert.equal(
        resolveValidatedDeliveryCategory({
          deliveryCategory: 'A_AND_B',
          series: t2tSeries,
          isT2tSeries: true,
          maxConsecutiveRolling5dGt60: 10,
          dailyGt60Count: 15,
        }),
        'NONE'
      );

      assert.equal(
        classifySwingTier({
          deliveryCategory: 'A_AND_B',
          series: t2tSeries,
          isT2tSeries: true,
          maxConsecutiveRolling5dGt60: 10,
          dailyGt60Count: 15,
          avgTurnover20DCr: 12,
          liquidityPass: true,
          aboveEma44: true,
          delivQtyRatio: 2.0,
          rvol: 2.2,
          rvolBand: 'HIGH',
          changePct: 2.5,
          rsi14: 60,
        }),
        'TIER_3_RVOL_WATCH'
      );

      assert.equal(
        classifySwingTier({
          deliveryCategory: 'A_AND_B',
          series: t2tSeries,
          isT2tSeries: true,
          avgTurnover20DCr: 12,
          liquidityPass: true,
          aboveEma44: true,
          delivQtyRatio: 2.0,
          rvol: 1.1,
          rvolBand: 'LOW',
          changePct: 0.5,
          rsi14: 60,
        }),
        'NONE'
      );
    }

    // Valid EQ control with same 70% metrics qualifies cleanly as A_AND_B and TIER_1_READY
    const eqSessions = makeSessions(new Array(34).fill(70), '2026-11-01', 'EQ');
    const eqSlice = computeDeliveryCategoryAtSlice(
      eqSessions,
      eqSessions[eqSessions.length - 1].date,
      false
    );
    assert.equal(eqSlice.deliveryCategory, 'A_AND_B');
    assert.equal(
      classifySwingTier({
        deliveryCategory: 'A_AND_B',
        series: 'EQ',
        isT2tSeries: false,
        maxConsecutiveRolling5dGt60: 5,
        valid30dCount: 30,
        dailyGt60Count: 30,
        avgTurnover20DCr: 12,
        liquidityPass: true,
        aboveEma44: true,
        delivQtyRatio: 2.0,
        rvol: 2.2,
        rvolBand: 'HIGH',
        changePct: 2.5,
        rsi14: 60,
      }),
      'TIER_1_READY'
    );
  });

  it('never defaults missing series to EQ and marks missing or conflicting series as UNKNOWN / WAIT', () => {
    for (const missing of [undefined, null, '', '-', 'NA', 'UNKNOWN']) {
      assert.equal(normalizeSeriesCode(missing), 'UNKNOWN');
      assert.equal(isUnknownOrConflictingSeries(missing), true);
      assert.equal(classifySettlementSeries(missing), 'UNKNOWN');
      const ctx = describeSeriesDeliveryContext(missing);
      assert.equal(ctx.series, 'UNKNOWN');
      assert.equal(ctx.isT2tSeries, false);
      assert.equal(ctx.settlementSeriesType, 'UNKNOWN');
    }

    assert.equal(isUnknownOrConflictingSeries(CONFLICT_SERIES_TOKEN), true);
    assert.equal(classifySettlementSeries(CONFLICT_SERIES_TOKEN), 'UNKNOWN');

    // Timeline with missing series values never promotes to EQ
    const missingSeriesSessions: DeliverySessionInput[] = Array.from({ length: 12 }, (_, idx) => ({
      date: new Date(Date.parse('2026-11-01T00:00:00Z') + idx * 86_400_000).toISOString().slice(0, 10),
      series: idx === 11 ? undefined : 'EQ',
      delivPer: 85,
    }));
    const missingTimeline = buildSeriesDeliveryTimeline(missingSeriesSessions, 'UNKNOWN');
    assert.ok(missingTimeline.every((d) => d.delivPer === null));
    const missingSlice = computeDeliveryCategoryAtSlice(
      missingSeriesSessions,
      missingSeriesSessions[11].date,
      false
    );
    assert.equal(missingSlice.deliveryCategory, 'WAIT_FOR_DATA');
    assert.equal(missingSlice.passA, false);
    assert.equal(missingSlice.passB, false);

    const missingStreak = computeDynamicDeliveryStreak(missingSeriesSessions, false);
    assert.equal(missingStreak.latestCategory, 'WAIT_FOR_DATA');
    assert.equal(missingStreak.deliveryStatus, 'UNKNOWN_SERIES_WAIT');

    // Conflicting series endpoint yields WAIT_FOR_DATA / SERIES_CONFLICT_WAIT & NONE tier
    const conflictSessions: DeliverySessionInput[] = Array.from({ length: 12 }, (_, idx) => ({
      date: new Date(Date.parse('2026-11-01T00:00:00Z') + idx * 86_400_000).toISOString().slice(0, 10),
      series: idx === 11 ? CONFLICT_SERIES_TOKEN : 'EQ',
      delivPer: idx === 11 ? null : 85,
    }));
    const conflictSlice = computeDeliveryCategoryAtSlice(
      conflictSessions,
      conflictSessions[11].date,
      false
    );
    assert.equal(conflictSlice.deliveryCategory, 'WAIT_FOR_DATA');
    const conflictStreak = computeDynamicDeliveryStreak(conflictSessions, false);
    assert.equal(conflictStreak.deliveryStatus, 'SERIES_CONFLICT_WAIT');

    const counts = computeFunnelTierCounts([
      {
        symbol: 'CONF1',
        series: CONFLICT_SERIES_TOKEN,
        deliveryCategory: 'A_AND_B',
        swingTier: 'TIER_1_READY',
        avgTurnover20DCr: 20,
        liquidityPass: true,
        aboveEma44: true,
        delivQtyRatio: 2,
        rvol: 3,
        changePct: 2,
        rsi14: 60,
      },
      {
        symbol: 'MISS1',
        series: 'UNKNOWN',
        deliveryCategory: 'A_AND_B',
        swingTier: 'TIER_2_ACCUMULATION',
      },
    ]);
    assert.equal(counts.tieredWatchlistCount, 0);
    assert.equal(counts.noneCount, 2);
  });
});





describe('Stock selection Delivery A OR B eligibility helper', () => {
  it('accepts A_AND_B and A_ONLY, but rejects NONE and WAIT_FOR_DATA', () => {
    assert.equal(isDeliveryAB('A_AND_B'), true);
    assert.equal(isDeliveryAB('A_ONLY'), true);
    assert.equal(isDeliveryAB('NONE'), false);
    assert.equal(isDeliveryAB('WAIT_FOR_DATA'), false);
  });

  it('preserves the legacy B_ONLY category as eligible without making it a required path', () => {
    assert.equal(isDeliveryAB('B_ONLY'), true);
  });
});


describe('Delivery quantity ratio calendar integrity', () => {
  // Actual NSE Capital Market sessions: weekdays excluding the official 2026-10-02
  // and 2026-10-20 market holidays. 2026-10-31 is intentionally not a session.
  const sessions = [
    '2026-10-01',
    '2026-10-05', '2026-10-06', '2026-10-07', '2026-10-08', '2026-10-09',
    '2026-10-12', '2026-10-13', '2026-10-14', '2026-10-15', '2026-10-16',
    '2026-10-19',
    '2026-10-21', '2026-10-22', '2026-10-23',
    '2026-10-26', '2026-10-27', '2026-10-28', '2026-10-29', '2026-10-30',
    '2026-11-02', '2026-11-03',
  ];
  const asOfDate = sessions[sessions.length - 1];
  const rows = sessions.map((date, idx) => ({
    date,
    delivQty: idx === 21 ? 2_000 : 1_000,
    volume: 10_000,
    trades: 100,
  }));

  it('rejects duplicate or malformed NSE market-session dates instead of silently deduplicating them', () => {
    const duplicateCalendar = [...sessions.slice(0, 10), sessions[9], ...sessions.slice(10)];
    const duplicateResult = evaluateDeliveryQuantityRatio(
      rows,
      duplicateCalendar,
      asOfDate,
      false,
      20
    );
    assert.equal(duplicateResult.ratio, null);
    assert.equal(duplicateResult.status, 'CORRUPT_DATA');

    const malformedCalendar = [...sessions];
    malformedCalendar[4] = '2026-02-30';
    const malformedResult = evaluateDeliveryQuantityRatio(
      rows,
      malformedCalendar,
      asOfDate,
      false,
      20
    );
    assert.equal(malformedResult.ratio, null);
    assert.equal(malformedResult.status, 'CORRUPT_DATA');
  });

  it('rejects malformed source dates rather than allowing them into IPO listing-date inference', () => {
    const malformedRows = [...rows, {
      date: '2026-13-40',
      delivQty: 50_000,
      volume: 50_000,
      trades: 500,
    }];
    const result = evaluateDeliveryQuantityRatio(
      malformedRows,
      sessions,
      asOfDate,
      true,
      20
    );
    assert.equal(result.ratio, null);
    assert.equal(result.status, 'CORRUPT_DATA');
  });

  it('rejects valid-looking source dates that are not NSE market sessions', () => {
    const offCalendarRows = [...rows, {
      date: '2026-10-31',
      delivQty: 50_000,
      volume: 50_000,
      trades: 500,
    }];
    const result = evaluateDeliveryQuantityRatio(
      offCalendarRows,
      sessions,
      asOfDate,
      true,
      20
    );
    assert.equal(result.ratio, null);
    assert.equal(result.status, 'CORRUPT_DATA');
  });

  it('does not replace an invalid or future explicit IPO listing date with the first available row', () => {
    for (const listingDateIso of ['2026-02-30', '2026-12-01']) {
      const result = evaluateDeliveryQuantityRatio(
        rows,
        sessions,
        asOfDate,
        true,
        20,
        listingDateIso
      );
      assert.equal(result.ratio, null);
      assert.equal(result.status, 'INSUFFICIENT_DATA');
    }
  });
});

describe('30-session delivery boundaries', () => {
  it('counts nonconsecutive distinct EQ dates, expires session 31 and ignores future rows', () => {
    const days = makeSessions(Array.from({length: 32}, (_, i) => i % 6 === 0 ? 60 : 20));
    const sample = [...days, {...days[6]}].reverse();
    const first = computeDeliveryCategoryAtSlice(sample, days[29].date, false);
    assert.equal(first.deliveryCategory, 'B_ONLY');
    assert.equal(first.dailyGt60Count, 5);
    assert.equal(first.valid30dCount, 30);
    assert.equal(first.rolling5dGt60Count, 0);
    const shifted = sample.map(d => d.date === days[30].date ? {...d, delivPer:20} : d);
    const next = computeDeliveryCategoryAtSlice(shifted, days[30].date, false);
    assert.equal(next.dailyGt60Count, 4);
    assert.equal(next.deliveryCategory, 'NONE');
  });

  it('averages all valid values including lows and leaves five-day average independent', () => {
    const days = makeSessions([80, null, 70, null, 40, 55, 55]);
    const result = computeDeliveryCategoryAtSlice(days, days[6].date, false);
    assert.equal(result.valid30dCount, 5);
    assert.equal(result.average30d, 60);
    assert.equal(result.dailyGt60Count, 2);
    assert.equal(result.deliveryCategory, 'A_ONLY');
    assert.equal(computeAverageDelivery5D(days, false), null);
    const below = [...days.slice(0,6), {...days[6], delivPer:54.99}];
    assert.equal(computeDeliveryCategoryAtSlice(below, days[6].date, false).deliveryCategory, 'NONE');
  });
});
