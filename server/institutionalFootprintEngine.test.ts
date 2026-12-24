import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateLiquidityEngine,
  evaluatePriceStructure,
  evaluateVolumeConfirmation,
  evaluateVolumeProfile,
  evaluateAccumulationDistribution,
  evaluateBigPlayerEvidence,
  evaluateRelativeStrength,
  evaluateBreakoutConfirmation,
  evaluateRiskFundamentals,
  evaluateInstitutionalFootprintRecord,
  netSameDayClientDeals,
} from './institutionalFootprintEngine.ts';
import {
  extractOfficialFootprintFundamentals,
  InstitutionalFootprintStore,
  institutionalFootprintStore,
  selectAndAllocateFinalCandidates,
} from './institutionalFootprintStore.ts';
import { nsePipeline } from './nsePipeline.ts';
import type { InstitutionalFootprintRecord } from '../src/types/institutionalFootprint.ts';
import type { DailyBhavRow } from '../src/types/trading.ts';
import { calculateEmaSeries } from './technicalIndicators.ts';

function generateMockHistory(count = 70, basePrice = 100, turnoverCr = 15): DailyBhavRow[] {
  const rows: DailyBhavRow[] = [];
  for (let i = 0; i < count; i++) {
    const dt = new Date(2026, 0, i + 1).toISOString().slice(0, 10);
    const px = basePrice + Math.sin(i * 0.2) * 5 + i * 0.2;
    rows.push({
      date: dt,
      symbol: 'TESTSYM',
      series: 'EQ',
      prevClose: px - 1,
      open: px - 0.5,
      high: px + 2,
      low: px - 1.5,
      close: px,
      avgPrice: px,
      volume: 500000 + (i % 5) * 50000,
      turnoverLacs: turnoverCr * 100,
      trades: 1200,
      delivQty: (500000 + (i % 5) * 50000) * 0.6,
      delivPer: 60.0,
    });
  }
  return rows;
}

test('Institutional Footprint Swing Engine - Extended 100-Pt & Cash Preservation Tests', async (t) => {
  await t.test('1. Liquidity Engine enforces Mainboard EQ series and turnover thresholds', () => {
    const history = generateMockHistory(60, 200, 15);
    const validRes = evaluateLiquidityEngine({ symbol: 'INFY', series: 'EQ', history });
    assert.equal(validRes.isEligibleMainboard.value, true);
    assert.equal(validRes.liquidityPass.value, true);
    assert.equal(validRes.bidAskSpreadStatus.value, 'UNAVAILABLE');
    const customThresholdPass = evaluateLiquidityEngine({
      symbol: 'CUSTOM',
      series: 'EQ',
      history,
      min20dMedianCr: 15,
      min60dMedianCr: 15,
    });
    assert.equal(customThresholdPass.liquidityPass.value, true, 'Custom thresholds are inclusive at exact median boundaries');
    assert.ok(
      customThresholdPass.liquidityScore.calculationRationale.includes('fixed bands'),
      'Liquidity score rationale must distinguish fixed score bands from configurable pass thresholds'
    );
    const customThresholdFail = evaluateLiquidityEngine({
      symbol: 'CUSTOM',
      series: 'EQ',
      history,
      min20dMedianCr: 15.01,
      min60dMedianCr: 15,
    });
    assert.equal(customThresholdFail.liquidityPass.value, false, 'Custom 20D threshold above the median must fail');

    const lowHist = generateMockHistory(60, 100, 4); // ₹4 Cr turnover (< ₹10 Cr min)
    const lowRes = evaluateLiquidityEngine({ symbol: 'LOWCO', series: 'EQ', history: lowHist });
    assert.equal(lowRes.liquidityPass.value, false);

    const boundaryHistory = generateMockHistory(60, 200, 15);
    boundaryHistory.forEach((bar, index) => {
      if (index >= 40 && index < 50) bar.turnoverLacs = 999;
      if (index >= 50) bar.turnoverLacs = 1000;
    });
    const boundaryResult = evaluateLiquidityEngine({
      symbol: 'BOUNDARY',
      series: 'EQ',
      history: boundaryHistory,
      marketSessionDates: boundaryHistory.map((bar) => bar.date),
      asOfDate: boundaryHistory[59].date,
    });
    assert.ok(Math.abs((boundaryResult.medianTurnover20DCr.value ?? 0) - 9.995) < 1e-9);
    assert.equal(boundaryResult.liquidityPass.value, false, 'Unrounded median below ₹10 Cr must not round up into a PASS');
    assert.equal(boundaryResult.volumeStabilityScore.value, null);
    assert.ok(boundaryResult.volumeStabilityScore.calculationRationale.includes('no approved statistical stability methodology'));

    const insufficientHistory = evaluateLiquidityEngine({
      symbol: 'SHORT',
      series: 'EQ',
      history: generateMockHistory(19, 200, 15),
    });
    assert.equal(insufficientHistory.medianTurnover20DCr.value, null);
    assert.equal(insufficientHistory.volumeStabilityScore.value, null);
    assert.ok(insufficientHistory.volumeStabilityScore.calculationRationale.includes('NOT AVAILABLE'));
    assert.throws(
      () => evaluateLiquidityEngine({ symbol: 'BAD', series: 'EQ', history, min20dMedianCr: -1 }),
      RangeError
    );
    assert.throws(
      () => evaluateLiquidityEngine({ symbol: 'BAD', series: 'EQ', history, min60dMedianCr: Number.NaN }),
      RangeError
    );
  });

  await t.test('1A. Duplicate-date Bhavcopy conflicts block footprint liquidity and volume signals', () => {
    const history = generateMockHistory(21, 200, 15);
    const dates = history.map((bar) => bar.date);
    const latestDate = history[history.length - 1].date;

    const flatHistory = history.map((bar) => ({ ...bar, close: 200 }));
    const flatResult = evaluateVolumeConfirmation(flatHistory, dates, latestDate);
    assert.equal(
      flatResult.upDayVsDownDayVolBalance.value,
      'NEUTRAL',
      'Flat-close sessions must not be counted as up-day accumulation volume'
    );

    const exactDuplicate = [...history, { ...history[history.length - 1] }];
    const exactResult = evaluateVolumeConfirmation(exactDuplicate, dates, latestDate);
    assert.notEqual(exactResult.rvol.value, null, 'Exact duplicate source rows should remain usable');

    const conflictingLatest = [
      ...history,
      { ...history[history.length - 1], volume: (history[history.length - 1].volume ?? 0) + 500000 },
    ];
    const latestConflictResult = evaluateVolumeConfirmation(conflictingLatest, dates, latestDate);
    assert.equal(latestConflictResult.rvol.value, null, 'Conflicting latest-session volume must block RVOL');

    const conflictingPrior = [
      ...history,
      { ...history[history.length - 2], volume: (history[history.length - 2].volume ?? 0) + 500000 },
    ];
    const priorConflictResult = evaluateVolumeConfirmation(conflictingPrior, dates, latestDate);
    assert.equal(priorConflictResult.rvol.value, null, 'Conflicting baseline volume must block RVOL');

    const longHistory = generateMockHistory(60, 200, 15);
    const longDates = longHistory.map((bar) => bar.date);
    const longLatest = longHistory[longHistory.length - 1];
    const conflictingLiquidityHistory = [
      ...longHistory,
      { ...longLatest, turnoverLacs: (longLatest.turnoverLacs ?? 0) + 1000 },
    ];
    const liquidity = evaluateLiquidityEngine({
      symbol: 'TESTSYM',
      series: 'EQ',
      history: conflictingLiquidityHistory,
      marketSessionDates: longDates,
      asOfDate: longLatest.date,
    });
    assert.equal(liquidity.liquidityPass.value, false, 'Conflicting latest turnover must block liquidity qualification');

    const exactDuplicateLiquidity = evaluateLiquidityEngine({
      symbol: 'TESTSYM',
      series: 'EQ',
      history: [...longHistory, { ...longLatest }],
    });
    assert.equal(exactDuplicateLiquidity.liquidityPass.value, true, 'Exact duplicate turnover rows should be deduplicated');

    const conflictingLiquidityWithoutCalendar = evaluateLiquidityEngine({
      symbol: 'TESTSYM',
      series: 'EQ',
      history: [
        ...longHistory,
        { ...longLatest, turnoverLacs: (longLatest.turnoverLacs ?? 0) + 1000 },
      ],
    });
    assert.equal(
      conflictingLiquidityWithoutCalendar.liquidityPass.value,
      false,
      'Fallback path must not bypass a duplicate-date turnover conflict when calendar is unavailable'
    );

    const only59UniqueSessions = generateMockHistory(59, 200, 15);
    const insufficientUniqueLiquidity = evaluateLiquidityEngine({
      symbol: 'TESTSYM',
      series: 'EQ',
      history: [...only59UniqueSessions, { ...only59UniqueSessions[58] }],
    });
    assert.equal(
      insufficientUniqueLiquidity.liquidityPass.value,
      false,
      'A duplicate row must not satisfy the 60-unique-session turnover baseline'
    );

    const missingOlderArchiveDate = longDates[longDates.length - 30];
    const missingOlderArchiveLiquidity = evaluateLiquidityEngine({
      symbol: 'TESTSYM',
      series: 'EQ',
      history: longHistory.filter((bar) => bar.date !== missingOlderArchiveDate),
      marketSessionDates: longDates.filter((date) => date !== missingOlderArchiveDate),
      untrustedArchiveSessionDates: [missingOlderArchiveDate],
      asOfDate: longLatest.date,
    });
    assert.equal(missingOlderArchiveLiquidity.medianTurnover20DCr.value, 15);
    assert.equal(
      missingOlderArchiveLiquidity.medianTurnover60DCr.value,
      null,
      'A missing archive day inside the 60-session window must block the 60D median'
    );
    assert.equal(missingOlderArchiveLiquidity.liquidityPass.value, false);

    const duplicateArchiveDate = longDates[longDates.length - 30];
    const duplicateArchiveLiquidity = evaluateLiquidityEngine({
      symbol: 'TESTSYM',
      series: 'EQ',
      history: longHistory,
      marketSessionDates: longDates,
      untrustedArchiveSessionDates: [duplicateArchiveDate],
      asOfDate: longLatest.date,
    });
    assert.equal(duplicateArchiveLiquidity.medianTurnover20DCr.value, 15);
    assert.equal(
      duplicateArchiveLiquidity.medianTurnover60DCr.value,
      null,
      'An invalid/duplicate Bhavcopy file for a session must block the 60D baseline even if another file exists'
    );

    const missingRecentArchiveDate = longDates[longDates.length - 5];
    const missingRecentArchiveLiquidity = evaluateLiquidityEngine({
      symbol: 'TESTSYM',
      series: 'EQ',
      history: longHistory.filter((bar) => bar.date !== missingRecentArchiveDate),
      marketSessionDates: longDates.filter((date) => date !== missingRecentArchiveDate),
      untrustedArchiveSessionDates: [missingRecentArchiveDate],
      asOfDate: longLatest.date,
    });
    assert.equal(
      missingRecentArchiveLiquidity.medianTurnover20DCr.value,
      null,
      'A missing archive day inside the 20-session window must block the 20D median'
    );
    assert.equal(missingRecentArchiveLiquidity.liquidityPass.value, false);

    const profileHistory = generateMockHistory(20, 200, 15);
    const exactProfile = evaluateVolumeProfile([...profileHistory, { ...profileHistory[19] }], 20);
    assert.notEqual(exactProfile.pocPrice.value, null, 'Exact duplicate volume-profile row should be deduplicated');
    const conflictProfile = evaluateVolumeProfile([
      ...profileHistory,
      { ...profileHistory[19], volume: (profileHistory[19].volume ?? 0) + 100000 },
    ], 20);
    assert.equal(conflictProfile.pocPrice.value, null, 'Conflicting volume-profile row must block the calculation');
    const zeroVolumeProfile = evaluateVolumeProfile(
      profileHistory.map((bar) => ({ ...bar, volume: 0 })),
      20
    );
    assert.equal(zeroVolumeProfile.pocPrice.value, null, 'Zero total traded volume must not produce a synthetic POC');
    const flatRangeProfile = evaluateVolumeProfile(
      profileHistory.map((bar) => ({
        ...bar,
        high: 100,
        low: 100,
        close: 100,
        volume: 1000,
      })),
      20
    );
    assert.equal(flatRangeProfile.pocPrice.value, 100, 'Zero-range candles must allocate volume to their actual price');

    const priceHistory = generateMockHistory(60, 200, 15);
    const exactPriceStructure = evaluatePriceStructure([...priceHistory, { ...priceHistory[59] }]);
    assert.ok(exactPriceStructure.rationale.startsWith('Price Structure Score:'), 'Exact duplicate price row should be deduplicated');
    const conflictingPriceStructure = evaluatePriceStructure([
      ...priceHistory,
      { ...priceHistory[30], close: (priceHistory[30].close ?? 0) + 5 },
    ]);
    assert.ok(conflictingPriceStructure.priceStructureScore.value === null);
    assert.ok(conflictingPriceStructure.rationale.startsWith('Price Structure NOT AVAILABLE:'));

    const exactBreakout = evaluateBreakoutConfirmation({ history: [...priceHistory, { ...priceHistory[59] }] });
    assert.notEqual(exactBreakout.resistanceLevel.value, null, 'Exact duplicate breakout row should be deduplicated');
    const conflictingBreakout = evaluateBreakoutConfirmation({
      history: [...priceHistory, { ...priceHistory[40], volume: (priceHistory[40].volume ?? 0) + 1 }],
    });
    assert.equal(conflictingBreakout.resistanceLevel.value, null, 'Conflicting breakout source row must block confirmation');

    const deliveryHistory = generateMockHistory(60, 200, 15);
    const deliveryDates = deliveryHistory.map((bar) => bar.date);
    const deliveryLatest = deliveryHistory[59].date;
    const exactDelivery = evaluateAccumulationDistribution(
      [...deliveryHistory, { ...deliveryHistory[10] }],
      deliveryDates,
      deliveryLatest
    );
    assert.notEqual(exactDelivery.deliverySurgeRatio.value, null, 'Exact duplicate prior delivery row should be accepted');
    const conflictingDelivery = evaluateAccumulationDistribution(
      [...deliveryHistory, { ...deliveryHistory[10], delivPer: 95 }],
      deliveryDates,
      deliveryLatest
    );
    assert.equal(conflictingDelivery.deliverySurgeRatio.value, null, 'Conflicting prior delivery row must block the baseline');

    const mismatchedPriorDelivery = [...deliveryHistory];
    mismatchedPriorDelivery[10] = { ...mismatchedPriorDelivery[10], delivPer: 90 };
    const mismatchResult = evaluateAccumulationDistribution(
      mismatchedPriorDelivery,
      deliveryDates,
      deliveryLatest
    );
    assert.equal(mismatchResult.deliverySurgeRatio.value, null, 'DELIV_PER inconsistent with source quantity must block the baseline');

    const missingLatestQuantity = [...deliveryHistory];
    missingLatestQuantity[59] = { ...missingLatestQuantity[59], delivQty: null };
    const missingQuantityResult = evaluateAccumulationDistribution(
      missingLatestQuantity,
      deliveryDates,
      deliveryLatest
    );
    assert.equal(missingQuantityResult.accumulationScore.value, 0, 'Missing latest delivery quantity must block accumulation evidence');

    const fullRecordHistory = generateMockHistory(70, 200, 15);
    fullRecordHistory[69] = { ...fullRecordHistory[69], delivQty: null };
    const fullRecord = evaluateInstitutionalFootprintRecord({
      symbol: 'TESTSYM',
      companyName: 'Test Company Ltd',
      series: 'EQ',
      history: fullRecordHistory,
      marketSessionDates: fullRecordHistory.map((bar) => bar.date),
      asOfDate: fullRecordHistory[69].date,
    });
    assert.equal(fullRecord?.deliveryEligibility.category, 'WAIT_FOR_DATA', 'A/B must receive raw source evidence and block missing delivery quantity');

    const asOfHistory = generateMockHistory(70, 200, 15);
    const asOfDate = asOfHistory[64].date;
    for (let i = 65; i < asOfHistory.length; i++) {
      asOfHistory[i] = {
        ...asOfHistory[i],
        close: 9999,
        high: 10000,
        low: 9998,
        avgPrice: 9999,
        volume: 10000000,
        turnoverLacs: 200000,
        delivQty: 10000000,
        delivPer: 100,
      };
    }
    const asOfRecord = evaluateInstitutionalFootprintRecord({
      symbol: 'TESTSYM',
      companyName: 'Test Company Ltd',
      series: 'EQ',
      history: asOfHistory,
      marketSessionDates: asOfHistory.map((bar) => bar.date),
      asOfDate,
    });
    assert.equal(asOfRecord?.eodDate, asOfDate, 'Footprint record must be anchored to the requested EOD date');
    assert.equal(
      asOfRecord?.recommendedEntryZone.low,
      Number((asOfHistory[64].close! * 0.99).toFixed(2)),
      'Future price rows must not leak into the requested as-of evaluation'
    );
  });

  await t.test('2. Price Structure & Volume Confirmation sub-engines evaluate correctly', () => {
    const history = generateMockHistory(60, 500, 20);
    const struct = evaluatePriceStructure(history);
    const volConf = evaluateVolumeConfirmation(history);

    assert.ok(struct.priceStructureScore.value !== null);
    if (struct.priceStructureScore.value !== null) {
      assert.ok(struct.priceStructureScore.value >= 0 && struct.priceStructureScore.value <= 15);
    }
    assert.ok(volConf.volumeConfirmationScore.value >= 0 && volConf.volumeConfirmationScore.value <= 15);

    const zeroLatestVolume = evaluateVolumeConfirmation(
      history.map((bar, index) => index === history.length - 1 ? { ...bar, volume: 0 } : bar),
      history.map((bar) => bar.date),
      history[history.length - 1].date
    );
    assert.equal(zeroLatestVolume.rvol.value, null, 'Zero-volume as-of rows must not be treated as valid current trading evidence');
    assert.equal(zeroLatestVolume.volumeConfirmationScore.value, 0, 'Invalid current volume must not earn volume-confirmation points');

    const zeroBaselineVolume = evaluateVolumeConfirmation(
      history.map((bar, index) => index === history.length - 5 ? { ...bar, volume: 0 } : bar),
      history.map((bar) => bar.date),
      history[history.length - 1].date
    );
    assert.equal(zeroBaselineVolume.rvol.value, null, 'A zero-volume baseline session invalidates the full 20-session RVOL sample');
    assert.equal(zeroBaselineVolume.volumeConfirmationScore.value, 0);

    const zeroVolumeProfile = evaluateVolumeProfile(
      history.map((bar, index) => index === history.length - 5 ? { ...bar, volume: 0 } : bar),
      20
    );
    assert.equal(zeroVolumeProfile.pocPrice.value, null, 'A zero-volume session invalidates the full volume-profile window');
    assert.equal(zeroVolumeProfile.vahPrice.value, null);
  });

  await t.test('2A. Price Structure uses aligned sessions, exact EMA slope timing, and honest availability', () => {
    const history = generateMockHistory(60, 100, 15);
    history.forEach((bar, index) => {
      const close = index < 50 ? 100 : 103.1;
      bar.open = close;
      bar.close = close;
      bar.high = close + 1;
      bar.low = close - 1;
    });
    // Two confirmed pivot lows: the later pivot is 5.5% higher than the earlier one.
    history[20].low = 90;
    history[40].low = 95;
    // This is the 25th completed session before the latest session and must be included in resistance.
    history[34].high = 200;
    const sessions = history.map((bar) => bar.date);
    const asOfDate = history[history.length - 1].date;

    const structure = evaluatePriceStructure(history, sessions, [], asOfDate);
    const ema50Series = calculateEmaSeries(history.map((bar) => bar.close), 50);
    const ema50Now = ema50Series[ema50Series.length - 1] as number;
    const ema50TenSessionsAgo = ema50Series[ema50Series.length - 11] as number;
    assert.ok(ema50Now > ema50TenSessionsAgo * 1.01);
    assert.equal(structure.ema50Slope.value, 'RISING', 'Slope must compare with the value exactly 10 sessions earlier');
    assert.equal(structure.higherLowStructure.value, true);
    assert.equal(structure.higherHighHigherLow.value, null, 'Higher-low evidence must not be mislabeled as HHHL');
    assert.equal(
      structure.distanceFromResistancePct.value,
      Number((((200 - 103.1) / 103.1) * 100).toFixed(2)),
      'Resistance must include all 25 completed sessions before the latest bar'
    );
    assert.ok(structure.priceStructureScore.value !== null);

    const missingArchiveDate = sessions[30];
    const missingArchive = evaluatePriceStructure(
      history.filter((bar) => bar.date !== missingArchiveDate),
      sessions.filter((date) => date !== missingArchiveDate),
      [missingArchiveDate],
      asOfDate
    );
    assert.equal(missingArchive.priceStructureScore.value, null);
    assert.equal(missingArchive.ema50Slope.value, 'NOT_AVAILABLE');

    const missingSecurityRow = evaluatePriceStructure(
      history.filter((bar) => bar.date !== sessions[30]),
      sessions,
      [],
      asOfDate
    );
    assert.equal(missingSecurityRow.priceStructureScore.value, null);

    const conflictingDuplicate = evaluatePriceStructure(
      [...history, { ...history[10], close: 99 }],
      sessions,
      [],
      asOfDate
    );
    assert.equal(conflictingDuplicate.priceStructureScore.value, null);

    const invalidOhlc = evaluatePriceStructure(
      history.map((bar, index) => index === 59 ? { ...bar, close: Number.NaN } : bar),
      sessions,
      [],
      asOfDate
    );
    assert.equal(invalidOhlc.priceStructureScore.value, null);

    const shortSlopeHistory = evaluatePriceStructure(history.slice(0, 59), sessions.slice(0, 59));
    assert.notEqual(shortSlopeHistory.priceStructureScore.value, null, 'The original 50-session EMA50 seed requirement remains sufficient for price structure');
    assert.equal(shortSlopeHistory.ema50Slope.value, 'NOT_AVAILABLE', 'The 10-session EMA50 slope requires 60 sessions');

    const insufficient = evaluatePriceStructure(history.slice(0, 49), sessions.slice(0, 49));
    assert.equal(insufficient.priceStructureScore.value, null);
    assert.equal(insufficient.ema20PriceRelation.value, 'NOT_AVAILABLE');

    const staleAsOf = evaluatePriceStructure(history, sessions, [], '2026-04-01');
    assert.equal(staleAsOf.priceStructureScore.value, null, 'A later as-of date without an EOD row must not reuse stale EMA values');

    const breakout = evaluateBreakoutConfirmation({
      history,
      marketSessionDates: sessions,
      asOfDate,
    });
    assert.notEqual(breakout.confirmationScore.value, null);
    assert.equal(
      breakout.resistanceLevel.value,
      Math.max(...history.slice(-26, -1).map((bar) => bar.high as number)),
      'Breakout resistance must use the preceding 25 consecutive NSE sessions'
    );

    const shortBreakout = evaluateBreakoutConfirmation({
      history: history.slice(-26),
      marketSessionDates: sessions.slice(-26),
      asOfDate,
    });
    assert.notEqual(shortBreakout.confirmationScore.value, null, 'The original 26-session resistance minimum remains sufficient');
    assert.equal(shortBreakout.retestConfirmation.value, null, 'Retest stays unavailable without the extra five-session lookback');

    const retestOnlyArchiveGap = evaluateBreakoutConfirmation({
      history,
      marketSessionDates: sessions,
      untrustedArchiveSessionDates: [sessions[30]],
      asOfDate,
    });
    assert.notEqual(retestOnlyArchiveGap.confirmationScore.value, null, 'An archive gap outside the 26-session resistance window must not erase valid breakout evidence');
    assert.equal(retestOnlyArchiveGap.retestConfirmation.value, null, 'An archive gap in the additional retest lookback blocks only retest confirmation');

    const zeroVolumeBreakout = evaluateBreakoutConfirmation({
      history: history.map((bar, index) => index === history.length - 1 ? { ...bar, volume: 0 } : bar),
      marketSessionDates: sessions,
      asOfDate,
    });
    assert.equal(zeroVolumeBreakout.rvol.value, null, 'Zero-volume sessions must not enter the RVOL denominator or current-volume evidence');

    const breakoutMissingArchive = evaluateBreakoutConfirmation({
      history,
      marketSessionDates: sessions,
      untrustedArchiveSessionDates: [sessions[45]],
      asOfDate,
    });
    assert.equal(breakoutMissingArchive.confirmationScore.value, null);
    assert.equal(breakoutMissingArchive.closedAboveResistance.value, null);

    const breakoutMissingSecurityRow = evaluateBreakoutConfirmation({
      history: history.filter((bar) => bar.date !== sessions[45]),
      marketSessionDates: sessions,
      asOfDate,
    });
    assert.equal(breakoutMissingSecurityRow.confirmationScore.value, null);

    const breakoutConflictingDuplicate = evaluateBreakoutConfirmation({
      history: [...history, { ...history[45], close: (history[45].close as number) + 1 }],
      marketSessionDates: sessions,
      asOfDate,
    });
    assert.equal(breakoutConflictingDuplicate.confirmationScore.value, null);

    const breakoutStaleAsOf = evaluateBreakoutConfirmation({
      history,
      marketSessionDates: sessions,
      asOfDate: '2026-04-01',
    });
    assert.equal(breakoutStaleAsOf.confirmationScore.value, null);
  });

  await t.test('3. Risk Fundamentals enforces hard vetoes (R:R < 1:2 and T2T series)', () => {
    const riskBadRR = evaluateRiskFundamentals({
      series: 'EQ',
      riskRewardRatio: 1.2, // < 2.0 minimum
    });
    assert.equal(riskBadRR.vetoTriggered.value, true);
    assert.ok(riskBadRR.vetoReason.value?.includes('Risk/Reward'));
    assert.ok(riskBadRR.activeWarnings.value.some((warning) => warning.includes('Corporate-action discontinuity check NOT AVAILABLE')));

    const verifiedNoGap = evaluateRiskFundamentals({
      series: 'EQ',
      riskRewardRatio: 2,
      hasCorporateActionGap: false,
    });
    assert.equal(
      verifiedNoGap.activeWarnings.value.some((warning) => warning.includes('Corporate-action discontinuity check NOT AVAILABLE')),
      false
    );

    const unverifiedGap = evaluateRiskFundamentals({
      series: 'EQ',
      riskRewardRatio: 2,
      hasCorporateActionGap: true,
    });
    assert.equal(unverifiedGap.vetoTriggered.value, true);
    assert.ok(unverifiedGap.vetoReason.value?.includes('corporate action gap'));

    const riskT2T = evaluateRiskFundamentals({
      series: 'BE', // Trade-to-Trade
      riskRewardRatio: 2.5,
    });
    assert.equal(riskT2T.vetoTriggered.value, true);
    assert.ok(riskT2T.vetoReason.value?.includes('Trade-to-Trade'));
  });

  await t.test('4. Full Record Evaluation and Position Sizing computation', () => {
    const history = generateMockHistory(60, 400, 18);
    const rec = evaluateInstitutionalFootprintRecord({
      symbol: 'TESTSYM',
      companyName: 'Test Company Ltd',
      series: 'EQ',
      history,
      sectorRs: 2.5,
      niftyRs: 1.8,
    });

    assert.notEqual(rec, null);
    if (rec) {
      assert.ok(rec.total100Score >= 0 && rec.total100Score <= 100);
      assert.ok(rec.positionQuantity > 0);
      assert.equal(rec.holdingHorizon, '2-4 weeks');
      assert.ok(rec.target1 > rec.recommendedEntryZone.low);
    }
  });

  await t.test('5. Institutional selection applies Delivery A OR B on the latest five NSE sessions', () => {
    const make = (values: number[], asOfOffsetDays = 0) => {
      const history = generateMockHistory(70, 100, 15);
      values.forEach((value, index) => {
        const row = history[history.length - 5 + index];
        row.delivPer = value;
        row.delivQty = Math.round((row.volume ?? 0) * value / 100);
      });
      const dates = history.map((bar) => bar.date);
      const latestDate = history[history.length - 1].date;
      const asOfDate = asOfOffsetDays === 0
        ? latestDate
        : new Date(Date.parse(latestDate + 'T00:00:00Z') + asOfOffsetDays * 86400000).toISOString().slice(0, 10);
      return evaluateInstitutionalFootprintRecord({
        symbol: 'TESTSYM',
        companyName: 'Test Company Ltd',
        series: 'EQ',
        history,
        marketSessionDates: dates,
        asOfDate,
      });
    };

    const aOnly = make([70, 65, 58, 68, 64]);
    assert.equal(aOnly?.deliveryEligibility.category, 'A_ONLY');
    assert.equal(aOnly?.deliveryEligibility.passA, true);
    assert.equal(aOnly?.deliveryEligibility.passB, false);
    assert.equal(aOnly?.deliveryEligibility.average5D, 65);

    const both = make([70, 62, 65, 68, 75]);
    assert.equal(both?.deliveryEligibility.category, 'A_AND_B');
    assert.equal(both?.deliveryEligibility.passA, true);
    assert.equal(both?.deliveryEligibility.passB, true);

    const neither = make([55, 52, 58, 65, 60]);
    assert.equal(neither?.deliveryEligibility.category, 'NONE');

    const missingLatest = make([70, 65, 58, 68, 64], 1);
    assert.equal(missingLatest?.deliveryEligibility.category, 'WAIT_FOR_DATA');
    assert.equal(missingLatest?.deliveryEligibility.average5D, null);
    assert.deepEqual(missingLatest?.deliveryEligibility.latestFiveDeliveryPct, []);
    assert.equal(
      missingLatest?.priceStructure.priceStructureScore.value,
      null,
      'A WAIT_FOR_DATA record must not reuse prior-session price structure when the requested as-of NSE session is absent'
    );
    assert.equal(
      missingLatest?.actionableBucket,
      'WAIT_FOR_DATA',
      'Missing latest EOD session must never be promoted to an actionable bucket'
    );
  });

  await t.test('6. Store Scan handles zero qualifying setups cleanly ("NO QUALIFYING SETUP – STAY IN CASH")', () => {
    const scan = institutionalFootprintStore.runScan(true);
    assert.ok(typeof scan.selectionStatusMessage === 'string');
    assert.ok(Array.isArray(scan.selectedFinalCandidates));
    assert.ok(scan.selectedFinalCandidates.length <= 4);
    if (scan.selectedFinalCandidates.length === 0) {
      assert.equal(scan.selectionStatusMessage, 'NO QUALIFYING SETUP – STAY IN CASH');
    }
  });
});


test('Institutional Footprint hard-vetoes an unverified split-sized discontinuity in NSE history', () => {
  const history = generateMockHistory(70, 500, 20);
  // Simulate a 5:1 split-sized price discontinuity without attaching official action proof.
  for (let i = 35; i < history.length; i++) {
    const bar = history[i];
    bar.open = (bar.open as number) / 5;
    bar.high = (bar.high as number) / 5;
    bar.low = (bar.low as number) / 5;
    bar.close = (bar.close as number) / 5;
    bar.prevClose = bar.prevClose === null ? null : (bar.prevClose as number) / 5;
    bar.avgPrice = bar.avgPrice === null ? null : (bar.avgPrice as number) / 5;
    bar.volume = (bar.volume as number) * 5;
    bar.delivQty = (bar.delivQty as number) * 5;
  }

  const rec = evaluateInstitutionalFootprintRecord({
    symbol: 'SPLITGAP',
    companyName: 'Split Gap Test Ltd',
    series: 'EQ',
    history,
  });

  assert.notEqual(rec, null);
  assert.equal(rec?.riskFundamentals.vetoTriggered.value, true);
  assert.ok(rec?.riskFundamentals.vetoReason.value?.includes('corporate action gap'));
  assert.ok(rec?.riskFundamentals.activeWarnings.value.some((warning) => warning.includes('corporate action gap')));
});

test('Institutional Footprint fails closed when EOD volume or delivery evidence is missing', () => {
  const history = generateMockHistory(70, 500, 20);
  const sessions = history.map((bar) => bar.date);
  const asOfDate = history[history.length - 1].date;
  const missingLatestVolume = history.map((bar, index) =>
    index === history.length - 1 ? { ...bar, volume: null } : bar
  );

  const volume = evaluateVolumeConfirmation(missingLatestVolume, sessions, asOfDate);
  assert.equal(volume.rvol.value, null);
  assert.equal(volume.volumeConfirmationScore.value, 0);

  const breakout = evaluateBreakoutConfirmation({
    history: missingLatestVolume,
    marketSessionDates: sessions,
    asOfDate,
  });
  assert.equal(breakout.rvol.value, null);
  assert.ok(typeof breakout.confirmationScore.value === 'number' && breakout.confirmationScore.value <= 5);

  const profile = evaluateVolumeProfile(missingLatestVolume, 20);
  assert.equal(profile.pocPrice.value, null);
  assert.match(profile.rationale, /Insufficient EOD bars/);

  const missingLatestDelivery = history.map((bar, index) =>
    index === history.length - 1 ? { ...bar, delivPer: null } : bar
  );
  const accumulation = evaluateAccumulationDistribution(missingLatestDelivery, sessions, asOfDate);
  assert.equal(accumulation.deliverySurgeRatio.value, null);
  assert.equal(accumulation.accumulationScore.value, 0);
  assert.match(accumulation.rationale, /Insufficient history/);
});

test('High-priced share exceeding ₹25,000 per-slot cap sizes to 0 (no forced single-share floor)', () => {
  const history = generateMockHistory(70, 30000, 20);
  const sessions = history.map((bar) => bar.date);
  const rec = evaluateInstitutionalFootprintRecord({
    symbol: 'EXPENSIVE',
    companyName: 'Expensive Share Ltd',
    series: 'EQ',
    history,
    marketSessionDates: sessions,
    asOfDate: history[history.length - 1].date,
    sectorRs: 2.5,
    niftyRs: 1.8,
  });

  assert.ok(rec);
  if (!rec) return;
  assert.equal(rec.positionQuantity, 0);
  assert.equal(rec.estimatedCapitalRequired, 0);
  assert.ok(rec.target2 > rec.target1);
});

test('Circuit-locked latest session (high === low) triggers hard risk veto', () => {
  const history = generateMockHistory(70, 200, 15);
  const last = history[history.length - 1];
  history[history.length - 1] = {
    ...last,
    open: last.close,
    high: last.close,
    low: last.close,
  };
  const sessions = history.map((bar) => bar.date);
  const rec = evaluateInstitutionalFootprintRecord({
    symbol: 'LOCKED',
    companyName: 'Circuit Locked Ltd',
    series: 'EQ',
    history,
    marketSessionDates: sessions,
    asOfDate: last.date,
    sectorRs: 2.5,
    niftyRs: 1.8,
  });

  assert.ok(rec);
  if (!rec) return;
  assert.equal(rec.vetoTriggered, true);
  assert.match(rec.vetoReason || '', /circuit-locked/i);
  assert.equal(rec.total100Score, 0);
  assert.equal(rec.actionableBucket, 'DISTRIBUTION_TRAP');
});

test('Final Footprint allocation enforces ₹25,000 per-slot cap, 0.25% charges buffer, and cash preservation', () => {
  const makeCandidate = (
    symbol: string,
    score: number,
    entryPrice: number,
    quantity: number
  ) => ({
    symbol,
    actionableBucket: 'EARLY_ACCUMULATION',
    deliveryEligibility: { category: 'A_ONLY' },
    riskFundamentals: {
      fundamentalCoverage: { value: 'COMPLETE' },
      riskFundamentalsScore: { value: 8 },
    },
    total100Score: score,
    riskRewardRatio: 2.1,
    vetoTriggered: false,
    positionQuantity: quantity,
    estimatedCapitalRequired: entryPrice * quantity,
    recommendedEntryZone: { low: entryPrice * 0.99, high: entryPrice },
  }) as unknown as InstitutionalFootprintRecord;

  const candidates = [
    makeCandidate('TIGHT', 90, 500, 150), // ₹75,000 requested -> must cap to ₹25k slot minus 0.25% buffer (49 shares = ₹24,500)
    makeCandidate('OVER_SLOT', 85, 30000, 1), // 1 share > ₹25k slot -> skipped
    makeCandidate('SECOND', 80, 100, 250), // 249 shares = ₹24,900 with 0.25% buffer
  ];
  const allocated = selectAndAllocateFinalCandidates(candidates);
  const totalCapital = allocated.reduce((sum, item) => sum + item.estimatedCapitalRequired, 0);

  assert.deepEqual(allocated.map((item) => item.symbol), ['TIGHT', 'SECOND']);
  assert.equal(allocated[0].positionQuantity, 49);
  assert.equal(allocated[0].estimatedCapitalRequired, 24500);
  assert.equal(allocated[1].positionQuantity, 249);
  assert.equal(allocated[1].estimatedCapitalRequired, 24900);
  assert.ok(allocated.every((item) => item.estimatedCapitalRequired <= 25000));
  assert.ok(totalCapital < 100000);
  assert.equal(totalCapital, 49400); // Remaining ₹50,600 preserved in cash
});

test('FINAL ENTRY excludes candidates without complete official fundamentals or 8/10 PASS', () => {
  const candidate = {
    symbol: 'BLOCKED',
    actionableBucket: 'EARLY_ACCUMULATION',
    deliveryEligibility: { category: 'A_ONLY' },
    riskFundamentals: {
      fundamentalCoverage: { value: 'SECONDARY_ONLY' },
      riskFundamentalsScore: { value: 0 },
    },
    total100Score: 90,
    riskRewardRatio: 2.1,
    vetoTriggered: false,
    positionQuantity: 1,
    estimatedCapitalRequired: 10000,
    recommendedEntryZone: { low: 9900, high: 10000 },
  } as unknown as InstitutionalFootprintRecord;
  assert.deepEqual(selectAndAllocateFinalCandidates([candidate]), []);
});


test('Confirmed Swing requires a prior breakout followed by a valid retest', () => {
  const makeBar = (index: number, overrides: Partial<DailyBhavRow> = {}): DailyBhavRow => {
    const price = 100;
    return {
      date: new Date(Date.UTC(2026, 0, index + 1)).toISOString().slice(0, 10),
      symbol: 'RETEST',
      series: 'EQ',
      prevClose: price,
      open: price,
      high: 101,
      low: 99,
      close: price,
      avgPrice: price,
      volume: 1000,
      turnoverLacs: 1000,
      trades: 100,
      delivQty: 600,
      delivPer: 60,
      ...overrides,
    };
  };
  const base = Array.from({ length: 40 }, (_, index) => makeBar(index));
  base.push(makeBar(40, { prevClose: 100, open: 102, high: 106, low: 100.5, close: 105, volume: 2000 }));
  base.push(makeBar(41, { prevClose: 105, open: 102, high: 103, low: 100.5, close: 102, volume: 1200 }));
  const sessions = base.map((bar) => bar.date);
  const retest = evaluateBreakoutConfirmation({
    history: base,
    marketSessionDates: sessions,
    asOfDate: base[base.length - 1].date,
  });
  assert.equal(retest.retestConfirmation.value, true);
  assert.equal(retest.closedAboveResistance.value, true);
  assert.equal(retest.confirmationScore.value, 7);

  const noRetestHistory = base.map((bar, index) =>
    index === base.length - 1
      ? { ...bar, high: 103.5, low: 102.7, close: 103 }
      : bar
  );
  const noRetest = evaluateBreakoutConfirmation({
    history: noRetestHistory,
    marketSessionDates: sessions,
    asOfDate: noRetestHistory[noRetestHistory.length - 1].date,
  });
  assert.equal(noRetest.retestConfirmation.value, false);
  assert.ok(typeof noRetest.confirmationScore.value === 'number' && noRetest.confirmationScore.value < 7);
});


test('Footprint fundamentals score only metric-level official filing evidence', () => {
  const baseProfile = {
    roePct: 15,
    rocePct: 20,
    debtToEquity: 0.4,
    interestCoverage: 4,
    operatingCashFlowInr: 1000000,
    financialPeriodEnd: '2026-09-30',
    asOfDate: '2026-10-15',
  };
  const evidence = (source: string) => ({ source });
  const checksFor = (source: string, overrides: Record<string, 'PASS' | 'FAIL'> = {}) =>
    ['roePct', 'rocePct', 'debtToEquity', 'interestCoverage', 'operatingCashFlowInr'].map((key) => ({
      key,
      source,
      status: overrides[key] ?? 'PASS',
    }));
  const secondaryProfile = {
    ...baseProfile,
    checks: checksFor('Screener.in'),
    metricEvidence: {
      roePct: evidence('Screener.in'),
      rocePct: evidence('Screener.in'),
      debtToEquity: evidence('Screener.in'),
      interestCoverage: evidence('Screener.in'),
      operatingCashFlowInr: evidence('Screener.in'),
    },
  } as unknown as Parameters<typeof extractOfficialFootprintFundamentals>[0];

  const secondary = extractOfficialFootprintFundamentals(secondaryProfile);
  assert.equal(secondary.roe, null);
  assert.equal(secondary.roce, null);
  assert.equal(secondary.debtToEquity, null);
  assert.equal(secondary.interestCoverage, null);
  assert.equal(secondary.operatingCashFlowPositive, null);
  assert.equal(secondary.reportingPeriod, null);
  const secondaryScore = evaluateRiskFundamentals({
    series: 'EQ',
    riskRewardRatio: 2,
    fundamentals: secondary,
  });
  assert.equal(secondaryScore.fundamentalCoverage.value, 'WAIT_FOR_DATA');
  assert.equal(secondaryScore.riskFundamentalsScore.value, 0);

  const officialProfile = {
    ...baseProfile,
    checks: checksFor('NSE XBRL'),
    metricEvidence: {
      roePct: evidence('NSE XBRL'),
      rocePct: evidence('NSE XBRL'),
      debtToEquity: evidence('NSE XBRL'),
      interestCoverage: evidence('NSE XBRL'),
      operatingCashFlowInr: evidence('NSE XBRL'),
    },
  } as unknown as Parameters<typeof extractOfficialFootprintFundamentals>[0];
  const official = extractOfficialFootprintFundamentals(officialProfile);
  assert.equal(official.roe, 15);
  assert.equal(official.roce, 20);
  assert.equal(official.debtToEquity, 0.4);
  assert.equal(official.interestCoverage, 4);
  assert.equal(official.operatingCashFlowPositive, true);
  assert.equal(official.reportingPeriod, '2026-09-30');
  const officialScore = evaluateRiskFundamentals({
    series: 'EQ',
    riskRewardRatio: 2,
    fundamentals: official,
  });
  assert.equal(officialScore.fundamentalCoverage.value, 'COMPLETE');
  assert.equal(officialScore.riskFundamentalsScore.value, 10);

  const weakOfficialProfile = {
    ...officialProfile,
    checks: checksFor('NSE XBRL', { roePct: 'FAIL', operatingCashFlowInr: 'FAIL' }),
  } as unknown as Parameters<typeof extractOfficialFootprintFundamentals>[0];
  const weakOfficial = extractOfficialFootprintFundamentals(weakOfficialProfile);
  const weakScore = evaluateRiskFundamentals({
    series: 'EQ',
    riskRewardRatio: 2,
    hasCorporateActionGap: false,
    fundamentals: weakOfficial,
  });
  assert.equal(weakScore.fundamentalCoverage.value, 'COMPLETE');
  assert.equal(weakScore.riskFundamentalsScore.value, 6);
  assert.equal(weakScore.activeWarnings.value.length, 2);
});

test('Big Player Evidence attaches honest T-1 EOD Verified provenance badge and never claims intraday live block-deal ingestion', () => {
  const resultWithDate = evaluateBigPlayerEvidence({
    symbol: 'HONASA',
    bulkDeals: [
      {
        symbol: 'HONASA',
        clientName: 'PEAK XV PARTNERS',
        dealType: 'BLOCK',
        buySell: 'SELL',
        quantity: 25000000,
        tradedPrice: 512,
        date: '2026-12-17',
      },
    ],
    latestDealDate: '2026-12-17',
  });

  assert.ok(resultWithDate.provenanceBadge);
  assert.equal(resultWithDate.provenanceBadge.value, 'Bulk Deals: As of T-1 Close (2026-12-17 EOD Verified)');
  assert.equal(resultWithDate.latestDisclosedDealDate?.value, '2026-12-17');
  assert.match(resultWithDate.provenanceBadge.calculationRationale, /NSE bulk & block deals are officially filed after 18:30 IST/);

  // When no deals are present
  const resultEmpty = evaluateBigPlayerEvidence({
    symbol: 'NODEALS',
    bulkDeals: [],
  });
  assert.ok(resultEmpty.provenanceBadge);
  assert.equal(resultEmpty.provenanceBadge.value, 'Bulk Deals: As of T-1 Close (EOD Verified)');
});

test('InstitutionalFootprintStore invalidates its cache automatically when fundamentalsRevision advances', () => {
  const store = new InstitutionalFootprintStore();
  const history = generateMockHistory(70, 100, 20);
  const latestDate = history[history.length - 1].date;
  let mockRevision = 10;
  let mockRoePct = 16;

  const origGetScreenerSessionMeta = nsePipeline.getScreenerSessionMeta.bind(nsePipeline);
  const origGetFundamentalsRevision = nsePipeline.getFundamentalsRevision.bind(nsePipeline);
  const origGetFundamentalsMap = nsePipeline.getFundamentalsMap.bind(nsePipeline);
  const origGetHistoryForSymbol = nsePipeline.getHistoryForSymbol.bind(nsePipeline);
  const origGetSector1mReturnMap = nsePipeline.getSector1mReturnMap.bind(nsePipeline);
  const origGetCachedBhavcopyAudit = nsePipeline.getCachedBhavcopyAudit.bind(nsePipeline);
  const origGetTradingSessionDates = nsePipeline.getTradingSessionDates.bind(nsePipeline);

  let fundamentalsMapCalls = 0;

  try {
    (nsePipeline as unknown as Record<string, unknown>).getScreenerSessionMeta = () => ({
      latestDate,
      rows: [
        {
          symbol: 'TESTSYM',
          companyName: 'Test Symbol Ltd',
          series: 'EQ',
          providerSector: 'IT',
        },
      ],
    });
    (nsePipeline as unknown as Record<string, unknown>).getFundamentalsRevision = () => mockRevision;
    (nsePipeline as unknown as Record<string, unknown>).getFundamentalsMap = () => {
      fundamentalsMapCalls += 1;
      return new Map([
        [
          'TESTSYM',
          {
            roePct: mockRoePct,
            rocePct: 22,
            debtToEquity: 0.2,
            interestCoverage: 8,
            operatingCashFlowInr: 1000,
            financialPeriodEnd: '2025-12-31',
            asOfDate: '2025-12-31',
            checks: [
              { key: 'roePct', source: 'NSE XBRL', status: 'PASS' },
              { key: 'rocePct', source: 'NSE XBRL', status: 'PASS' },
              { key: 'debtToEquity', source: 'NSE XBRL', status: 'PASS' },
              { key: 'interestCoverage', source: 'NSE XBRL', status: 'PASS' },
              { key: 'operatingCashFlowInr', source: 'NSE XBRL', status: 'PASS' },
            ],
            metricEvidence: {
              roePct: { source: 'NSE XBRL', basis: 'Consolidated' },
              rocePct: { source: 'NSE XBRL', basis: 'Consolidated' },
              debtToEquity: { source: 'NSE XBRL', basis: 'Consolidated' },
              interestCoverage: { source: 'NSE XBRL', basis: 'Consolidated' },
              operatingCashFlowInr: { source: 'NSE XBRL', basis: 'Consolidated' },
            },
          },
        ],
      ]);
    };
    (nsePipeline as unknown as Record<string, unknown>).getHistoryForSymbol = () => history;
    (nsePipeline as unknown as Record<string, unknown>).getSector1mReturnMap = () => new Map([['IT', 3.5]]);
    (nsePipeline as unknown as Record<string, unknown>).getCachedBhavcopyAudit = () => null;
    (nsePipeline as unknown as Record<string, unknown>).getTradingSessionDates = () => history.map((h) => h.date);

    const firstScan = store.runScan(false);
    assert.equal(fundamentalsMapCalls, 1);
    assert.equal(firstScan.totalAnalyzed, 1);
    assert.equal(firstScan.records[0]?.riskFundamentals.roe.value, 16);

    // Same session date + same fundamentalsRevision must hit cache without recomputing
    mockRoePct = 24;
    const cachedScan = store.runScan(false);
    assert.equal(fundamentalsMapCalls, 1);
    assert.equal(cachedScan.records[0]?.riskFundamentals.roe.value, 16);

    // Advancing fundamentalsRevision must invalidate cache even on same session date
    mockRevision += 1;
    const invalidatedScan = store.runScan(false);
    assert.equal(fundamentalsMapCalls, 2);
    assert.equal(invalidatedScan.records[0]?.riskFundamentals.roe.value, 24);

    // Explicit default (10, 5) hits the same default cache entry without recomputing
    const explicitDefaultScan = store.runScan(false, { min20: 10, min60: 5 });
    assert.equal(fundamentalsMapCalls, 2);
    assert.equal(explicitDefaultScan.records[0]?.liquidity.liquidityPass.value, true);

    // Custom threshold scan (min20: 25, min60: 10) computes separately and MUST NOT poison default cache or getRecord()
    const customScan = store.runScan(false, { min20: 25, min60: 10 });
    assert.equal(fundamentalsMapCalls, 3);
    assert.equal(customScan.totalAnalyzed, 0);
    assert.equal(customScan.records.length, 0);

    // Subsequent default scan + getRecord() must still hit the warm default (10, 5) cache with liquidityPass=true
    const afterCustomDefault = store.runScan(false);
    assert.equal(fundamentalsMapCalls, 3);
    assert.equal(afterCustomDefault.totalAnalyzed, 1);
    assert.equal(afterCustomDefault.records[0]?.liquidity.liquidityPass.value, true);
    assert.equal(store.getRecord('TESTSYM')?.liquidity.liquidityPass.value, true);
  } finally {
    (nsePipeline as unknown as Record<string, unknown>).getScreenerSessionMeta = origGetScreenerSessionMeta;
    (nsePipeline as unknown as Record<string, unknown>).getFundamentalsRevision = origGetFundamentalsRevision;
    (nsePipeline as unknown as Record<string, unknown>).getFundamentalsMap = origGetFundamentalsMap;
    (nsePipeline as unknown as Record<string, unknown>).getHistoryForSymbol = origGetHistoryForSymbol;
    (nsePipeline as unknown as Record<string, unknown>).getSector1mReturnMap = origGetSector1mReturnMap;
    (nsePipeline as unknown as Record<string, unknown>).getCachedBhavcopyAudit = origGetCachedBhavcopyAudit;
    (nsePipeline as unknown as Record<string, unknown>).getTradingSessionDates = origGetTradingSessionDates;
  }
});

test('Big Player Evidence nets same-day HFT wash round-trips, excludes HUF/promoter rows, and returns null netValueCr when empty', () => {
  // 1) Empty deals -> netDisclosedDealValueCr must be null (never 0)
  const emptyRes = evaluateBigPlayerEvidence({ symbol: 'APOLLOHOSP', bulkDeals: [] });
  assert.equal(emptyRes.netDisclosedDealValueCr.value, null);
  assert.equal(emptyRes.bigPlayerConfidenceScore.value, 0);
  assert.equal(emptyRes.dealQualityTag?.value, 'NO_DEALS');

  // 2) DATAPATTNS / KITEX style intraday HFT round-trips (gross ~1182 Cr, net +0.91 Cr = 0.08%)
  const washRes = evaluateBigPlayerEvidence({
    symbol: 'DATAPATTNS',
    bulkDeals: [
      {
        symbol: 'DATAPATTNS',
        clientName: 'GRAVITON RESEARCH CAPITAL LLP',
        dealType: 'BULK',
        buySell: 'BUY',
        quantity: 1_000_000,
        tradedPrice: 2055,
        date: '2026-12-16',
      },
      {
        symbol: 'DATAPATTNS',
        clientName: 'GRAVITON RESEARCH CAPITAL LLP',
        dealType: 'BULK',
        buySell: 'SELL',
        quantity: 988_000,
        tradedPrice: 2054,
        date: '2026-12-16',
      },
    ],
    asOfDate: '2026-12-18',
  });
  assert.equal(washRes.dealQualityTag?.value, 'NON_INSTITUTIONAL_WASH');
  assert.equal(washRes.washPairsExcluded?.value, 1);
  assert.equal(washRes.bigPlayerConfidenceScore.value, 0);

  // 3) HUF / promoter transfer excluded from institutional +8 credit
  const hufRes = evaluateBigPlayerEvidence({
    symbol: 'MKJEWELS',
    bulkDeals: [
      {
        symbol: 'MKJEWELS',
        clientName: 'SAPAN ANIL SHAH HUF',
        dealType: 'BULK',
        buySell: 'BUY',
        quantity: 500_000,
        tradedPrice: 200,
        date: '2026-12-18',
      },
    ],
    asOfDate: '2026-12-18',
  });
  assert.equal(hufRes.dealQualityTag?.value, 'HUF_OR_PROMOTER');
  assert.equal(hufRes.bigPlayerConfidenceScore.value, 0);

  // 4) Clean directional institutional accumulation (>= ₹5 Cr, >= 15% net/gross) earns +8
  const cleanSummary = netSameDayClientDeals([
    {
      symbol: 'TEMPSENS',
      clientName: 'FIDELITY FUNDS',
      dealType: 'BLOCK',
      buySell: 'BUY',
      quantity: 1_000_000,
      tradedPrice: 300,
      date: '2026-12-17',
    },
  ]);
  assert.equal(cleanSummary.dealQualityTag, 'CLEAN_DIRECTIONAL');
  const cleanRes = evaluateBigPlayerEvidence({
    symbol: 'TEMPSENS',
    bulkDeals: [
      {
        symbol: 'TEMPSENS',
        clientName: 'FIDELITY FUNDS',
        dealType: 'BLOCK',
        buySell: 'BUY',
        quantity: 1_000_000,
        tradedPrice: 300,
        date: '2026-12-17',
      },
    ],
    asOfDate: '2026-12-18',
  });
  assert.equal(cleanRes.bigPlayerConfidenceScore.value, 8);
  assert.equal(cleanRes.netDisclosedDealValueCr.value, 30);

  // 5) Future deal beyond asOfDate is excluded by PIT filter
  const pitRes = evaluateBigPlayerEvidence({
    symbol: 'TEMPSENS',
    bulkDeals: [
      {
        symbol: 'TEMPSENS',
        clientName: 'FIDELITY FUNDS',
        dealType: 'BLOCK',
        buySell: 'BUY',
        quantity: 1_000_000,
        tradedPrice: 300,
        date: '2026-12-20',
      },
    ],
    asOfDate: '2026-12-18',
  });
  assert.equal(pitRes.bulkBlockDealsCount.value, 0);
  assert.equal(pitRes.netDisclosedDealValueCr.value, null);
});

test('extractOfficialFootprintFundamentals fails closed on future filing dates relative to asOfDate', () => {
  const mkCheck = (key: string) => ({
    key,
    label: key,
    status: 'PASS',
    source: 'NSE XBRL',
    valueText: 'ok',
    reason: 'ok',
  });
  const mkEv = () => ({ source: 'NSE XBRL', fetchedAtUtc: '2026-12-18T00:00:00Z' });
  const futureProfile = {
    roePct: 18,
    rocePct: 22,
    debtToEquity: 0.2,
    interestCoverage: 6,
    operatingCashFlowInr: 1000,
    financialPeriodEnd: '2026-12-31',
    asOfDate: '2026-12-31',
    checks: [
      mkCheck('roePct'),
      mkCheck('rocePct'),
      mkCheck('debtToEquity'),
      mkCheck('interestCoverage'),
      mkCheck('operatingCashFlowInr'),
    ],
    metricEvidence: {
      roePct: mkEv(),
      rocePct: mkEv(),
      debtToEquity: mkEv(),
      interestCoverage: mkEv(),
      operatingCashFlowInr: mkEv(),
    },
  } as unknown as Parameters<typeof extractOfficialFootprintFundamentals>[0];

  const blocked = extractOfficialFootprintFundamentals(futureProfile, '2026-12-18');
  assert.equal(blocked.roe, null);
  assert.equal(blocked.roce, null);
  assert.equal(blocked.reportingPeriod, null);
  assert.equal(blocked.metricStatuses.roe, 'BLOCKED');

  const allowed = extractOfficialFootprintFundamentals(futureProfile, '2026-12-31');
  assert.equal(allowed.roe, 18);
  assert.equal(allowed.reportingPeriod, '2026-12-31');
});

test('Unified 0.45 discontinuity quarantine hard-vetoes 45.5% drop and emits qualificationFlags', () => {
  // Build 70-bar history with a -45.5% single-session drop (between 0.45 and 1.85x seam = 45.95%!)
  const history = generateMockHistory(70, 100, 20);
  const dropIdx = 55;
  const prevClose = history[dropIdx - 1].close as number;
  const droppedClose = Number((prevClose * 0.545).toFixed(2));
  for (let i = dropIdx; i < history.length; i += 1) {
    const vol = history[i].volume as number;
    if (i === dropIdx) {
      history[i] = {
        ...history[i],
        prevClose,
        open: droppedClose,
        high: Number((droppedClose * 1.01).toFixed(2)),
        low: Number((droppedClose * 0.99).toFixed(2)),
        close: droppedClose,
        delivQty: Math.round(vol * 0.4),
        delivPer: 40,
      };
    } else {
      const scaled = Number((droppedClose * (1 + (i - dropIdx) * 0.002)).toFixed(2));
      history[i] = {
        ...history[i],
        prevClose: history[i - 1].close as number,
        open: scaled,
        high: Number((scaled * 1.01).toFixed(2)),
        low: Number((scaled * 0.99).toFixed(2)),
        close: scaled,
        delivQty: Math.round(vol * 0.4),
        delivPer: 40,
      };
    }
  }

  const record = evaluateInstitutionalFootprintRecord({
    symbol: 'GAP455',
    companyName: 'Gap 45.5 Test Co',
    series: 'EQ',
    history,
    marketSessionDates: history.map((b) => b.date),
    asOfDate: history[history.length - 1].date,
  });

  assert.ok(record);
  assert.equal(record.vetoTriggered, true);
  assert.equal(record.total100Score, 0);
  assert.equal(record.actionableBucket, 'DISTRIBUTION_TRAP');
  assert.ok(record.qualificationFlags?.includes('QUARANTINED_DISCONTINUITY'));
  assert.ok(record.qualificationFlags?.includes('NON_QUALIFIED_DELIVERY'));
});




