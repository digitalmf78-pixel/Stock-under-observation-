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

describe('Delivery Cycle A & Independent Rolling 5-Session Windows', () => {
  it('requires 5 CONSECUTIVE qualifying rolling 5-session windows for Cycle A (scattered >= 5 fails)', () => {
    // Windows 0..3 qualify (4 consecutive), then a low-delivery dip breaks the streak,
    // then 3 more windows qualify at the end -> total 7 qualifying rolling windows, max consecutive = 4.
    // Daily >= 60% count = 8 (>= 5 so Cycle B passes, Cycle A MUST FAIL -> B_ONLY).
    const sessions = makeSessions([
      65, 65, 65, 65, 65, // win0=65 (consec 1)
      65,                 // win1=65 (consec 2)
      65,                 // win2=65 (consec 3)
      65,                 // win3=65 (consec 4)
      10,                 // breaks streak
      35, 35, 35, 35, 35, // 35+65*4 = 59.0 (< 60) so tail windows only qualify once all 5 are 65
      65, 65, 65, 65, 65, // consec 1
      65,                 // consec 2
      65,                 // consec 3
    ]);

    const asOfDate = sessions[sessions.length - 1].date;
    const res = computeDeliveryCategoryAtSlice(sessions, asOfDate, false);

    assert.equal(res.rolling5dGt60Count, 7);
    assert.equal(res.maxConsecutiveRolling5dGt60, 4);
    assert.equal(res.passA, false);
    assert.equal(res.passB, true);
    assert.equal(res.deliveryCategory, 'B_ONLY');
  });

  it('passes Cycle A when at least 5 consecutive rolling 5-session windows independently average >= 60%', () => {
    // 9 sessions at 62% produce 5 consecutive rolling 5-session windows ([0..4]..[4..8]) >= 60%.
    const sessions = makeSessions([62, 62, 62, 62, 62, 62, 62, 62, 62]);
    const asOfDate = sessions[sessions.length - 1].date;
    const res = computeDeliveryCategoryAtSlice(sessions, asOfDate, false);

    assert.equal(res.rolling5dGt60Count, 5);
    assert.equal(res.maxConsecutiveRolling5dGt60, 5);
    assert.equal(res.passA, true);
    assert.equal(res.passB, true);
    assert.equal(res.deliveryCategory, 'A_AND_B');
  });

  it('evaluates each rolling 5-session window independently and does NOT skip/collapse null delivPer gaps', () => {
    // Two runs of 4 consecutive valid rolling windows separated by ONE null delivPer session.
    // Total >=60% days = 16, valid rolling windows = 8, but null breaks contiguity so maxConsec = 4 -> passA MUST be false!
    const sessions = makeSessions([
      65, 65, 65, 65, 65, 65, 65, 65, // 8 sessions -> 4 consecutive valid rolling windows
      null,                           // missing session breaks all 5 rolling windows touching it
      65, 65, 65, 65, 65, 65, 65, 65, // 8 sessions -> 4 consecutive valid rolling windows
    ]);
    const asOfDate = sessions[sessions.length - 1].date;
    const res = computeDeliveryCategoryAtSlice(sessions, asOfDate, false);

    assert.equal(res.rolling5dGt60Count, 8);
    assert.equal(res.maxConsecutiveRolling5dGt60, 4);
    assert.equal(res.passA, false);
    assert.equal(res.deliveryCategory, 'B_ONLY');

    // Average 5D on a 5-session tail containing a null session must be null (no stale gap-bridging)
    const sessionsEndingWithGap = makeSessions([70, 70, 70, 70, null, 70]);
    assert.equal(computeAverageDelivery5D(sessionsEndingWithGap, false), null);
  });

  it('preserves series-switch gaps via buildSeriesDeliveryTimeline so BE days never bridge EQ rolling windows', () => {
    const startMs = Date.parse('2026-11-01T00:00:00Z');
    const history: DeliverySessionInput[] = [
      ...[65, 65, 65, 65, 65, 65, 65, 65].map((dp, i) => ({
        date: new Date(startMs + i * 86_400_000).toISOString().slice(0, 10),
        series: 'EQ',
        delivPer: dp,
      })),
      {
        date: new Date(startMs + 8 * 86_400_000).toISOString().slice(0, 10),
        series: 'BE',
        delivPer: 100,
      },
      ...[65, 65, 65, 65, 65, 65, 65, 65].map((dp, i) => ({
        date: new Date(startMs + (9 + i) * 86_400_000).toISOString().slice(0, 10),
        series: 'EQ',
        delivPer: dp,
      })),
    ];

    const timeline = buildSeriesDeliveryTimeline(history, 'EQ');
    const res = computeDeliveryCategoryAtSlice(
      timeline,
      timeline[timeline.length - 1].date,
      false
    );
    assert.equal(res.maxConsecutiveRolling5dGt60, 4);
    assert.equal(res.passA, false);
  });

  it('ignores sessions strictly beyond asOfDate and outside the 30-calendar-day inclusive window', () => {
    const sessions = makeSessions([
      80, 80, 80, 80, 80, // outside 30-day window relative to day 35
      ...new Array(26).fill(40),
      80, 80, 80, 80, 80, // future relative to asOfIdx=30
    ]);

    const asOfDate = sessions[30].date; // only 1 day (idx 1..30) in window has 40%
    const res = computeDeliveryCategoryAtSlice(sessions, asOfDate, false);
    assert.equal(res.passA, false);
    assert.equal(res.passB, false);
    assert.equal(res.deliveryCategory, 'NONE');
  });
});

describe('Dynamic Streak Calculation (no hardcoded date overrides)', () => {
  it('computes dynamic streak accurately across all dates including 2026-11-13', () => {
    // End on 2026-11-13 to prove no static override alters dynamic results
    // 10 sessions ending 2026-11-13: first 4 < 5 valid sessions -> WAIT_FOR_DATA;
    // session index 4 (2026-11-08) reaches 5 valid >=60% sessions -> B_ONLY (NEW_QUALIFIER);
    // indices 5..7 stay B_ONLY; index 8 (2026-11-12) reaches 5 consecutive rolling 5D windows -> A_AND_B;
    // index 9 (2026-11-13) continues streak.
    const sessions = makeSessions(
      [62, 62, 62, 62, 62, 62, 62, 62, 62, 62],
      '2026-11-04'
    );
    assert.equal(sessions[sessions.length - 1].date, '2026-11-13');

    const streak = computeDynamicDeliveryStreak(sessions, false, '2026-11-13');
    assert.equal(streak.latestCategory, 'A_AND_B');
    assert.equal(streak.consecutiveStreak, 6); // indices 4..9
    assert.equal(streak.totalQualifyingSessions, 6);
    assert.equal(streak.firstStreakDate, '2026-11-08');
    assert.equal(streak.deliveryStatus, 'ACTIVE_STREAK_6D');
  });

  it('resets consecutiveStreak to 0 when the latest session fails A/B while preserving prior totalQualifyingSessions', () => {
    const sessions = makeSessions([
      65, 65, 65, 65, 65, // idx 4: B_ONLY (total 1)
      65,                 // idx 5: B_ONLY (total 2)
      10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10,
    ]);
    const streak = computeDynamicDeliveryStreak(sessions, false);
    assert.equal(streak.consecutiveStreak, 0);
    assert.equal(streak.firstStreakDate, '');
    assert.equal(streak.latestCategory, 'NONE');
    assert.equal(streak.deliveryStatus, 'NONE');
    assert.ok(streak.totalQualifyingSessions >= 2);
  });

  it('rejects 4 consecutive windows, enforces exact 60.00% vs 59.99% boundary, and handles duplicate dates / missing market sessions', () => {
    // Exactly 8 sessions at 60.0% => 4 consecutive rolling windows -> passA MUST be false
    const fourWin = makeSessions([60, 60, 60, 60, 60, 60, 60, 60]);
    const res4 = computeDeliveryCategoryAtSlice(fourWin, fourWin[fourWin.length - 1].date, false);
    assert.equal(res4.maxConsecutiveRolling5dGt60, 4);
    assert.equal(res4.passA, false);

    // 9 sessions: window 4 drops to 59.99% => only 4 consecutive >= 60%, NOT 5
    const dipWin = makeSessions([60, 60, 60, 60, 60, 60, 60, 60, 59.95]);
    const resDip = computeDeliveryCategoryAtSlice(dipWin, dipWin[dipWin.length - 1].date, false);
    assert.equal(resDip.maxConsecutiveRolling5dGt60, 4);
    assert.equal(resDip.passA, false);

    // Missing NSE market session in the middle creates a null gap so non-adjacent sessions never bridge a rolling 5D window
    const marketSessions = Array.from({ length: 17 }, (_, i) =>
      new Date(Date.parse('2026-11-01T00:00:00Z') + i * 86_400_000).toISOString().slice(0, 10)
    );
    const sparseHistory: DeliverySessionInput[] = marketSessions
      .filter((_, idx) => idx !== 8) // stock did not trade / missing Bhavcopy on index 8
      .map((date) => ({ date, series: 'EQ', delivPer: 70 }));

    // Even with duplicate BE row appearing after EQ on day 2, EQ must win
    sparseHistory.push({ date: marketSessions[2], series: 'BE', delivPer: 10 });

    const timeline = buildSeriesDeliveryTimeline(sparseHistory, 'EQ', marketSessions);
    assert.equal(timeline.length, 17);
    assert.equal(timeline[2].series, 'EQ');
    assert.equal(timeline[2].delivPer, 70);
    assert.equal(timeline[8].delivPer, null);

    const gapRes = computeDeliveryCategoryAtSlice(
      timeline,
      marketSessions[marketSessions.length - 1],
      false
    );
    assert.equal(gapRes.maxConsecutiveRolling5dGt60, 4);
    assert.equal(gapRes.passA, false);
  });
});

describe('Priority 3: Delivery Quantity Baseline (evaluateDeliveryQuantityRatio & computeDeliveryQuantityRatio)', () => {
  const sessions25 = Array.from({ length: 25 }, (_, i) =>
    new Date(Date.parse('2026-10-01T00:00:00Z') + i * 86_400_000).toISOString().slice(0, 10)
  );
  const asOfDate = sessions25[24];
  const prior20Dates = sessions25.slice(4, 24);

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
          aboveEma21: true,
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
          aboveEma21: true,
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
    const eqSessions = makeSessions(new Array(15).fill(70), '2026-11-01', 'EQ');
    const eqSlice = computeDeliveryCategoryAtSlice(
      eqSessions,
      eqSessions[eqSessions.length - 1].date,
      false
    );
    assert.equal(eqSlice.deliveryCategory, 'A_AND_B');
    assert.equal(
      classifySwingTier({
        deliveryCategory: eqSlice.deliveryCategory,
        series: 'EQ',
        isT2tSeries: false,
        maxConsecutiveRolling5dGt60: eqSlice.maxConsecutiveRolling5dGt60,
        dailyGt60Count: eqSlice.dailyGt60Count,
        avgTurnover20DCr: 12,
        liquidityPass: true,
        aboveEma21: true,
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
        aboveEma21: true,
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




