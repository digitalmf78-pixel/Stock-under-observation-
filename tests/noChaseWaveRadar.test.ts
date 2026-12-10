import assert from 'node:assert/strict';
import test from 'node:test';
import type { DailyBhavRow, ScreenerRow } from '../src/types/trading.ts';
import {
  buildNoChasePaperBuyPayload,
  computeHistoricalCatalystWinRate,
  computeVolumeDryUpAndTightRange,
  filterNoChaseWaveSetups,
  type HistoricalCatalystEvent,
} from '../src/utils/noChaseWaveRadar.ts';

function createMockScreenerRow(overrides: Partial<ScreenerRow> = {}): ScreenerRow {
  return {
    symbol: 'TESTCO',
    series: 'EQ',
    latestDate: '2026-12-04',
    closePrice: 105.0,
    prevClose: 103.0,
    changePct: 1.94,
    volume: 500000,
    turnoverCr: 5.2,
    avgTurnover20DCr: 3.5,
    delivQty: 300000,
    delivPer: 60.0,
    avgDeliv5D: 55.0,
    delivQtyRatio: 1.3,
    delivValueCr: 3.1,
    deliveryCategory: 'A_AND_B',
    deliveryStatus: 'PASS',
    rolling5dGt60Count: 3,
    dailyGt60Count: 2,
    valid30dSessions: 20,
    consecutiveStreak: 5,
    totalQualifyingSessions: 5,
    firstStreakDate: '2026-11-20',
    rvol: 1.2,
    rvolBand: 'HIGH',
    liquidityTier: 'STRONG',
    liquidityPass: true,
    fundamentalCoverage: 'COMPLETE',
    fundamentalPassCount: 6,
    fundamentalFailCount: 0,
    fundamentalFreshness: 'LATEST',
    fundamentalAgeDays: 30,
    fundamentalRemark: 'Passed',
    fundamentalSources: ['Screener.in'],
    latestFilingDate: '2026-09-30',
    lastUpdatedUtc: '2026-12-04T18:00:00Z',
    providerSector: 'IT',
    isIpo: false,
    listingDate: '2020-01-01',
    sessionsCount: 500,
    sma20: 102.0,
    ema21: 100.0,
    ema44: 95.0,
    aboveSma20: true,
    aboveEma21: true,
    ema21AboveEma44: true,
    ema21Cross44Bullish: false,
    ema21Cross44DaysAgo: null,
    marketCapInr: 10000000000,
    marketCapCr: 10000,
    marketCapCategory: 'MID_CAP',
    rsi14: 58.0,
    atr14: 2.5,
    atrPct: 2.38,
    suggestedStopLoss: 97.0,
    suggestedStopPct: 7.62,
    distFrom35dHighPct: -2.0,
    upDownVolRatio10d: 1.5,
    swingTier: 'TIER_2_ACCUMULATION',
    clv: 0.7,
    xbrlFilingCount: 2,
    latestSignalSetup: 'Delivery Accumulation',
    latestV8Score: 78,
    uTurnPeakPrice: null,
    uTurnTarget: null,
    uTurnDistPct: null,
    uTurnStatus: null,
    uTurnSubsequentCount: 0,
    uTurnBasis: null,
    topTurnTarget: null,
    topTurnDistPct: null,
    topTurnStatus: null,
    qualityTier: 'EARLY_ACCUMULATION',
    isOverextended: false,
    ...overrides,
  };
}

function generateMockBars(count: number, opts?: { dryUpLast5?: boolean }): DailyBhavRow[] {
  const bars: DailyBhavRow[] = [];
  for (let i = 0; i < count; i++) {
    const isLast5 = i >= count - 5;
    const day = String(i + 1).padStart(2, '0');
    const close = 100;
    const spread = opts?.dryUpLast5 && isLast5 ? 1.0 : 5.0; // tight 2% range vs 10% range
    const volume = opts?.dryUpLast5 && isLast5 ? 40000 : 100000; // dry-up 0.40x vs 1.0x
    bars.push({
      symbol: 'TESTCO',
      series: 'EQ',
      date: `2026-11-${day}`,
      prevClose: close,
      open: close,
      high: close + spread / 2,
      low: close - spread / 2,
      close,
      avgPrice: close,
      volume,
      turnoverLacs: (close * volume) / 100000,
      trades: 1000,
      delivQty: volume * 0.6,
      delivPer: 60,
    });
  }
  return bars;
}

test('No-Chase Wave Radar Helper & Threshold Audit', async (t) => {
  await t.test('0. Fails closed without EMA21 and calculates distance below EMA21 accurately', () => {
    const missingEma = createMockScreenerRow({ symbol: 'NOEMA', ema21: null });
    const belowEma = createMockScreenerRow({
      symbol: 'BELOWEMA',
      closePrice: 95,
      ema21: 100,
      aboveEma21: false,
      qualityTier: 'PULLBACK_SUPPORT',
      swingTier: 'TIER_2_ACCUMULATION',
    });
    const results = filterNoChaseWaveSetups([missingEma, belowEma]);
    assert.equal(results.length, 1);
    assert.equal(results[0].symbol, 'BELOWEMA');
    assert.equal(results[0].ema21, 100);
    assert.equal(results[0].distFromEma21Pct, -5);
  });

  await t.test('0b. Refuses to build a Paper BUY payload for a DO NOT CHASE setup', () => {
    const row = createMockScreenerRow({
      symbol: 'ABOVECAP',
      closePrice: 105.5,
      ema21: 100,
      aboveEma21: true,
    });
    const [item] = filterNoChaseWaveSetups([row]);
    assert.equal(item.isDoNotChase, true);
    assert.throws(
      () => buildNoChasePaperBuyPayload(item, 'BULLISH'),
      /Paper BUY blocked: this setup is marked DO NOT CHASE/
    );
  });

  await t.test('1. Rejects overextended stocks (OVEREXTENDED_CHASE or distFromEma21 > 6%)', () => {
    const normalRow = createMockScreenerRow({ symbol: 'NORMAL', closePrice: 103.0, ema21: 100.0, isOverextended: false });
    const extendedByFlag = createMockScreenerRow({
      symbol: 'EXTFLAG',
      qualityTier: 'OVEREXTENDED_CHASE',
      isOverextended: true,
    });
    const extendedByDistance = createMockScreenerRow({
      symbol: 'EXTDIST',
      closePrice: 110.0,
      ema21: 100.0, // +10% above EMA21 (> 6% cap)
      aboveEma21: true,
      isOverextended: false,
    });

    const results = filterNoChaseWaveSetups([normalRow, extendedByFlag, extendedByDistance]);
    assert.equal(results.length, 1);
    assert.equal(results[0].symbol, 'NORMAL');
    assert.equal(results[0].isDoNotChase, false);
  });

  await t.test('2. Flags DO NOT CHASE when price exceeds maxChaseCap (+5% above EMA21)', () => {
    const aboveCapRow = createMockScreenerRow({
      symbol: 'ABOVECAP',
      qualityTier: 'EARLY_ACCUMULATION',
      closePrice: 105.5,
      ema21: 100.0, // maxChaseCap = 105.0, dist = +5.5% (passes <=6% filter, triggers DO NOT CHASE)
      aboveEma21: true,
    });

    const results = filterNoChaseWaveSetups([aboveCapRow]);
    assert.equal(results.length, 1);
    assert.equal(results[0].maxChaseCap, 105.0);
    assert.equal(results[0].isDoNotChase, true);
  });

  await t.test('3. Computes Volume Dry-Up & Tight Range from real Bhavcopy bars and fails closed when insufficient', () => {
    const dryUpBars = generateMockBars(25, { dryUpLast5: true });
    const dryUpResult = computeVolumeDryUpAndTightRange(dryUpBars);
    assert.equal(dryUpResult.status, 'DRY_UP_AND_TIGHT');
    assert.equal(dryUpResult.volumeDryUp, true);
    assert.equal(dryUpResult.tightRange, true);
    assert.ok((dryUpResult.recent5dAvgVolRatio ?? 1) < 0.85);
    assert.ok((dryUpResult.consolidationRange5dPct ?? 99) <= 6.5);

    const shortBars = generateMockBars(10, { dryUpLast5: true });
    const insufficientResult = computeVolumeDryUpAndTightRange(shortBars);
    assert.equal(insufficientResult.status, 'INSUFFICIENT_DATA');
    assert.equal(insufficientResult.volumeDryUp, null);
    assert.equal(insufficientResult.tightRange, null);
    assert.equal(insufficientResult.recent5dAvgVolRatio, null);
    assert.equal(insufficientResult.barsUsed, 10);
  });

  await t.test('4. Preserves Nifty 21D RS context and attaches setupMetadata on Paper BUY payload', () => {
    const row = createMockScreenerRow({
      symbol: 'LEADCO',
      closePrice: 101.5,
      ema21: 100.0,
      relativeStrengthNifty: 4.75,
      niftyRsStatus: 'OUTPERFORMING',
      marketSectorAlignment: 'SUPPORTIVE',
    });
    const dryUpBars = generateMockBars(25, { dryUpLast5: true });
    const [item] = filterNoChaseWaveSetups([row], {
      historyBySymbol: { LEADCO: dryUpBars },
    });
    assert.equal(item.relativeStrengthNifty, 4.75);
    assert.equal(item.niftyRsStatus, 'OUTPERFORMING');
    assert.equal(item.volumeDryUpTightRange.status, 'DRY_UP_AND_TIGHT');

    const payload = buildNoChasePaperBuyPayload(item, 'BULLISH');
    assert.equal(payload.symbol, 'LEADCO');
    assert.equal(payload.strategyTag, 'No-Chase Wave Radar');
    assert.equal(payload.setupMetadata.sourceModule, 'NO_CHASE_WAVE_RADAR');
    assert.equal(payload.setupMetadata.buyZoneHigh, 102.5);
    assert.equal(payload.setupMetadata.maxChaseCap, 105.0);
    assert.equal(payload.setupMetadata.relativeStrengthNifty, 4.75);
    assert.equal(payload.setupMetadata.niftyTrendStatus, 'BULLISH');
    assert.equal(payload.setupMetadata.volumeDryUpStatus, 'DRY_UP_AND_TIGHT');
    assert.match(payload.notes, /RS21D: OUTPERFORMING \(\+4\.75%\)/);
  });

  await t.test('5. Computes Historical Catalyst & Bulk/Block Deal +5D win rate when >= 3 events match Bhavcopy bars', () => {
    // Build 25 trading bars with known closes on specific dates
    const bars = generateMockBars(25).map((b, idx) => {
      // Base close = 100; lift closes on +5D targets for events #1 and #2, drop for event #3
      let close = 100;
      if (idx === 6) close = 106; // +5D after idx 1 (2026-11-02 -> 2026-11-07): +6%
      if (idx === 12) close = 103; // +5D after idx 7 (2026-11-08 -> 2026-11-13): +3%
      if (idx === 18) close = 98; // +5D after idx 13 (2026-11-14 -> 2026-11-19): -2%
      return { ...b, close };
    });

    const events: HistoricalCatalystEvent[] = [
      {
        dateIso: '2026-11-02',
        kind: 'ANNOUNCEMENT',
        title: 'Q2 Results Approval',
        source: 'BSE Announcements',
      },
      {
        dateIso: '2026-11-08',
        kind: 'BULK_BLOCK_DEAL',
        title: 'BULK BUY Fund A',
        source: 'NSE Bulk/Block',
      },
      {
        dateIso: '2026-11-14',
        kind: 'NEWS',
        title: 'Capacity Expansion Update',
        source: 'Economic Times',
      },
    ];

    const summary = computeHistoricalCatalystWinRate(events, bars);
    assert.equal(summary.status, 'ELIGIBLE');
    assert.equal(summary.matchedEventsCount, 3);
    assert.equal(summary.winCount, 2);
    assert.equal(summary.winRatePct, 66.7);
    assert.equal(summary.avgForwardReturnPct, 2.33); // (6 + 3 - 2) / 3 = 2.33
    assert.equal(summary.announcementEventsCount, 1);
    assert.equal(summary.bulkBlockEventsCount, 1);
    assert.equal(summary.newsEventsCount, 1);
    assert.match(summary.label, /66\.7% \(2\/3/);

    const row = createMockScreenerRow({ symbol: 'CATCO' });
    const [radarItem] = filterNoChaseWaveSetups([row], {
      historyBySymbol: { CATCO: bars },
      catalystEventsBySymbol: { CATCO: events },
    });
    assert.equal(radarItem.catalystWinRate.status, 'ELIGIBLE');
    assert.equal(radarItem.catalystWinRate.winRatePct, 66.7);
    assert.equal(radarItem.catalystWaveSummary.status, 'BULLISH_WAVE');
    assert.match(radarItem.catalystWaveSummary.note, /Matched 3 historical catalyst\/deal events/);
  });

  await t.test('6. Fails closed (zero fabrication) when catalyst events are missing, <3, same-day duplicated, or lack +5D Bhavcopy bars', () => {
    const bars = generateMockBars(20);

    // 6a. Empty events -> INSUFFICIENT_DATA, null metrics, No Data label
    const emptySummary = computeHistoricalCatalystWinRate([], bars);
    assert.equal(emptySummary.status, 'INSUFFICIENT_DATA');
    assert.equal(emptySummary.matchedEventsCount, 0);
    assert.equal(emptySummary.winCount, null);
    assert.equal(emptySummary.winRatePct, null);
    assert.equal(emptySummary.avgForwardReturnPct, null);
    assert.equal(emptySummary.label, 'Catalyst History: No Data');

    // 6b. 3 syndicated NEWS items on the SAME day deduplicate to 1 event + 1 recent event lacking +5D bar
    const dupAndPendingEvents: HistoricalCatalystEvent[] = [
      { dateIso: '2026-11-02', kind: 'NEWS', title: 'Headline 1', source: 'ET' },
      { dateIso: '2026-11-02', kind: 'NEWS', title: 'Headline 1 Copy', source: 'BS' },
      { dateIso: '2026-11-02', kind: 'NEWS', title: 'Headline 1 Wire', source: 'MC' },
      { dateIso: '2026-11-19', kind: 'ANNOUNCEMENT', title: 'Too recent for +5D', source: 'BSE' },
    ];
    const limitedSummary = computeHistoricalCatalystWinRate(dupAndPendingEvents, bars);
    assert.equal(limitedSummary.status, 'INSUFFICIENT_DATA');
    assert.equal(limitedSummary.matchedEventsCount, 1);
    assert.equal(limitedSummary.winRatePct, null);
    assert.equal(limitedSummary.avgForwardReturnPct, null);
    assert.match(limitedSummary.label, /Limited \(1\/3 Events\)/);

    // 6c. Filter preserves explicit missing/limited note rather than fabricating bullish catalyst text
    const row = createMockScreenerRow({ symbol: 'NODATACO', swingTier: 'TIER_2_ACCUMULATION' });
    const [radarItem] = filterNoChaseWaveSetups([row]);
    assert.equal(radarItem.catalystWinRate.status, 'INSUFFICIENT_DATA');
    assert.equal(radarItem.catalystWinRate.winRatePct, null);
    assert.match(radarItem.catalystWaveSummary.note, /No historical catalyst data/);
  });
});
