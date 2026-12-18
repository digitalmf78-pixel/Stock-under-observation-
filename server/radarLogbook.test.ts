import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type {
  DailyBhavRow,
  FundamentalProfile,
  ScreenerRow,
  SwingRadarItem,
} from '../src/types/trading.ts';
import { buildRadarLogbook, type StoredT1T2SnapshotEntry } from './radarLogbook.ts';

function makeBar(
  date: string,
  symbol: string,
  open: number,
  high: number,
  low: number,
  close: number,
  prevClose: number
): DailyBhavRow {
  return {
    date,
    symbol,
    series: 'EQ',
    prevClose,
    open,
    high,
    low,
    close,
    avgPrice: close,
    volume: 100_000,
    turnoverLacs: 500,
    trades: 2000,
    delivQty: 65_000,
    delivPer: 65,
  };
}

function buildBaselineBars(
  symbol: string,
  dates: string[],
  baseClose = 100,
  overrides: Record<string, Partial<DailyBhavRow>> = {}
): DailyBhavRow[] {
  let prev = baseClose;
  return dates.map((d) => {
    const ov = overrides[d] || {};
    const open = ov.open ?? prev;
    const close = ov.close ?? prev;
    const high = ov.high ?? Math.max(open, close) + 1;
    const low = ov.low ?? Math.min(open, close) - 1;
    const row = makeBar(d, symbol, open, high, low, close, prev);
    prev = close;
    return row;
  });
}

function makeSnapshot(
  symbol: string,
  tier: 'TIER_1_READY' | 'TIER_2_ACCUMULATION',
  closePrice: number,
  ema21: number
): StoredT1T2SnapshotEntry {
  return {
    symbol,
    companyName: `${symbol} Ltd`,
    sector: 'Industrials',
    isIpo: false,
    listingDate: '2015-01-01',
    sessionsCount: 200,
    swingTier: tier,
    closePrice,
    changePct: 2.0,
    rvol: 1.8,
    delivPer: 68,
    delivQtyRatio: 1.5,
    rsi14: 60,
    ema21,
    ema44: ema21 * 0.96,
    aboveEma44: true,
    aboveEma21: true,
    avgTurnover20DCr: 35,
  };
}

const SESSION_DATES: string[] = [];
for (let i = 1; i <= 50; i++) {
  const month = i <= 30 ? '11' : '12';
  const day = String(i <= 30 ? i : i - 30).padStart(2, '0');
  SESSION_DATES.push(`2026-${month}-${day}`);
}

describe('Zero-Kachra 21-Session T1/T2 & Swing Radar Logbook', () => {
  it('excludes raw SKIP/kachra stocks and includes only T1/T2 snapshots and My Swing Radar items', () => {
    const historyBySymbol = new Map<string, DailyBhavRow[]>();
    historyBySymbol.set('T1STOCK', buildBaselineBars('T1STOCK', SESSION_DATES, 100));
    historyBySymbol.set('RADARONLY', buildBaselineBars('RADARONLY', SESSION_DATES, 200));
    historyBySymbol.set('JUNK_SKIP', buildBaselineBars('JUNK_SKIP', SESSION_DATES, 50));

    const snapshotsByDate: Record<string, StoredT1T2SnapshotEntry[]> = {
      [SESSION_DATES[48]]: [makeSnapshot('T1STOCK', 'TIER_1_READY', 100, 99)],
    };

    const radarItem: SwingRadarItem = {
      symbol: 'RADARONLY',
      companyName: 'Radar Only Ltd',
      series: 'EQ',
      closePrice: 200,
      changePct: 1.2,
      avgTurnover20DCr: 40,
      marketCapCr: 15000,
      marketCapCategory: 'MID_CAP',
      providerSector: 'Healthcare',
      setupType: 'PULLBACK_IN_UPTREND',
      setupTitle: 'Pullback to EMA21 Support',
      setupDescription: 'fixture',
      confidenceScore: 80,
      actionStance: 'BUY_IN_ZONE',
      actionReason: 'In optimal zone',
      fundamentalStatus: 'STRONG_PASS',
      fundamentalQualityScore: 95,
      fundamentalSummary: 'Strong Quality',
      isDebtFree: true,
      roePct: 18,
      rocePct: 20,
      debtToEquity: 0,
      interestCoverage: 10,
      operatingCashFlowInr: 1_000_000_000,
      promoterHoldingPct: 60,
      fiiHoldingPct: 10,
      diiHoldingPct: 10,
      promoterPledgePct: 0,
      catalystsAndAnnouncements: {
        orderWins: [],
        positiveCatalysts: [],
        riskWarnings: [],
        hasPositiveOrderWin: false,
        hasRedFlagRisk: false,
        recentItems: [],
      },
      rvol: 1.3,
      delivPer: 64,
      delivQtyRatio: 1.4,
      deliveryCategory: 'A_ONLY',
      deliveryMean5: 62,
      aStreak21: 3,
      bStreak21: 0,
      dailyGt60Count: 10,
      valid30dSessions: 30,
      clv: 0.7,
      rsi14: 54,
      ema21: 199,
      ema44: 195,
      ema200: 180,
      distFromEma21Pct: 0.5,
      distFrom35dHighPct: -2,
      isVolumeCompressed: false,
      compressionDetail: 'Normal',
      relativeStrengthScore: 2,
      relativeStrengthLabel: 'Outperforming',
      tradePlan: {
        entryLow: 198,
        entryHigh: 202,
        idealEntry: 200,
        stopLoss: 192,
        target1: 216,
        target2: 224,
        target2RewardRisk: 3,
        target3: 236,
        target3RewardRisk: 4.5,
        scaleInTriggerPrice: 216,
        scaleInNote: 'note',
        riskRewardRatio: 2,
        riskPerShare: 8,
        suggestedQuantity: 10,
        capitalRequired: 2000,
        holdingWindow: '2-6 Weeks',
        exitPlaybook: [],
      },
    };

    const res = buildRadarLogbook({
      snapshotsByDate,
      swingRadarItems: [radarItem],
      historyBySymbol,
      screenerBySymbol: new Map<string, ScreenerRow>(),
      fundamentalsBySymbol: new Map<string, FundamentalProfile>(),
      sessionDates: SESSION_DATES,
      latestDate: SESSION_DATES[49],
      windowDays: 21,
      maxWaitSessions: 5,
    });

    const symbols = res.rows.map((r) => r.symbol);
    assert.deepEqual(new Set(symbols), new Set(['RADARONLY', 'T1STOCK']));
    assert.equal(symbols.includes('JUNK_SKIP'), false);
    assert.equal(res.summary.swingRadarCount, 1);
    assert.equal(res.summary.t1Count, 1);
  });

  it('keeps extended WAIT_PULLBACK stock in OBSERVING until pullback hits planned zone within wait window', () => {
    const detectDate = SESSION_DATES[45]; // 4 sessions before latest (idx 45 vs 49)
    const triggerDate = SESSION_DATES[47]; // 2 sessions wait
    const bars = buildBaselineBars('PULLBACK', SESSION_DATES, 100, {
      [detectDate]: { open: 103, high: 104.5, low: 102.5, close: 104 }, // > +3% above EMA21 (~100) -> WAIT_PULLBACK
      [SESSION_DATES[46]]: { open: 103.5, high: 104, low: 102.5, close: 103 }, // still above zone -> waiting
      [triggerDate]: { open: 102.2, high: 102.5, low: 100.5, close: 101.8 }, // pulls into EMA21 zone -> TRIGGERED
      [SESSION_DATES[48]]: { open: 102, high: 106, low: 101.5, close: 105.5 },
      [SESSION_DATES[49]]: { open: 106, high: 109, low: 105.5, close: 108.5 },
    });

    const res = buildRadarLogbook({
      snapshotsByDate: {
        [detectDate]: [makeSnapshot('PULLBACK', 'TIER_2_ACCUMULATION', 104, 100)],
      },
      swingRadarItems: [],
      historyBySymbol: new Map([['PULLBACK', bars]]),
      screenerBySymbol: new Map(),
      fundamentalsBySymbol: new Map(),
      sessionDates: SESSION_DATES,
      latestDate: SESSION_DATES[49],
      maxWaitSessions: 5,
    });

    assert.equal(res.rows.length, 1);
    const row = res.rows[0];
    assert.equal(row.initialActionLabel, 'WAIT_PULLBACK');
    assert.equal(row.observationState, 'ENTRY_TRIGGERED');
    assert.equal(row.entryTriggerDate, triggerDate);
    assert.equal(row.sessionsWaitedForEntry, 2);
    assert.ok((row.cumulativeReturnPct ?? 0) > 0);
    assert.equal(res.summary.triggeredCount, 1);
  });

  it('expires DO_NOT_CHASE stock as MISSED_EXPIRED when it never pulls back and excludes it from triggered P&L', () => {
    const detectDate = SESSION_DATES[42]; // 7 sessions ago (> 5 maxWait)
    const bars = buildBaselineBars('RUNNER', SESSION_DATES, 100, {
      [detectDate]: { open: 109, high: 113, low: 108.5, close: 112 }, // > +10% above EMA21 -> DO_NOT_CHASE
      [SESSION_DATES[43]]: { open: 112.5, high: 114, low: 112, close: 113 },
      [SESSION_DATES[44]]: { open: 113, high: 115, low: 112.5, close: 114 },
      [SESSION_DATES[45]]: { open: 114, high: 116, low: 113, close: 115 },
      [SESSION_DATES[46]]: { open: 115, high: 117, low: 114.5, close: 116 },
      [SESSION_DATES[47]]: { open: 116, high: 118, low: 115, close: 117 },
      [SESSION_DATES[48]]: { open: 117, high: 119, low: 116, close: 118 },
      [SESSION_DATES[49]]: { open: 118, high: 120, low: 117, close: 119 },
    });

    const res = buildRadarLogbook({
      snapshotsByDate: {
        [detectDate]: [makeSnapshot('RUNNER', 'TIER_2_ACCUMULATION', 112, 100)],
      },
      swingRadarItems: [],
      historyBySymbol: new Map([['RUNNER', bars]]),
      screenerBySymbol: new Map(),
      fundamentalsBySymbol: new Map(),
      sessionDates: SESSION_DATES,
      latestDate: SESSION_DATES[49],
      maxWaitSessions: 5,
    });

    assert.equal(res.rows.length, 1);
    const row = res.rows[0];
    assert.equal(row.initialActionLabel, 'DO_NOT_CHASE');
    assert.equal(row.observationState, 'MISSED_EXPIRED');
    assert.equal(row.cumulativeReturnPct, null);
    assert.equal(res.summary.missedExpiredCount, 1);
    assert.equal(res.summary.triggeredCount, 0);
    assert.equal(res.summary.avgTriggeredReturnPct, null);
  });

  it('marks breakdown below stopLoss before entry as INVALIDATED and excludes it from triggered P&L', () => {
    const detectDate = SESSION_DATES[46];
    const bars = buildBaselineBars('BROKEN', SESSION_DATES, 100, {
      [detectDate]: { open: 103, high: 104, low: 102.5, close: 103.5 }, // WAIT_PULLBACK
      [SESSION_DATES[47]]: { open: 94, high: 95, low: 88, close: 89 }, // gap-down crash through SL
      [SESSION_DATES[48]]: { open: 89, high: 91, low: 88, close: 90 },
      [SESSION_DATES[49]]: { open: 90, high: 92, low: 89, close: 91 },
    });

    const res = buildRadarLogbook({
      snapshotsByDate: {
        [detectDate]: [makeSnapshot('BROKEN', 'TIER_2_ACCUMULATION', 103.5, 100)],
      },
      swingRadarItems: [],
      historyBySymbol: new Map([['BROKEN', bars]]),
      screenerBySymbol: new Map(),
      fundamentalsBySymbol: new Map(),
      sessionDates: SESSION_DATES,
      latestDate: SESSION_DATES[49],
      maxWaitSessions: 5,
    });

    assert.equal(res.rows.length, 1);
    assert.equal(res.rows[0].observationState, 'INVALIDATED');
    assert.equal(res.rows[0].cumulativeReturnPct, null);
    assert.equal(res.summary.invalidatedCount, 1);
    assert.equal(res.summary.triggeredCount, 0);
  });

  it('rejects falling-knife red candle inside zone until a bounce-confirmed candle prints', () => {
    const detectDate = SESSION_DATES[45];
    const knifeDate = SESSION_DATES[46];
    const bounceDate = SESSION_DATES[47];
    const bars = buildBaselineBars('KNIFE', SESSION_DATES, 100, {
      [detectDate]: { open: 103, high: 104.5, low: 102.5, close: 104 }, // WAIT_PULLBACK
      // Falling knife: touches [99..101.5] but closes weak near bottom (red, CLV=0.1)
      [knifeDate]: { open: 103.5, high: 103.5, low: 100.0, close: 100.3 },
      // Next session: opens 100.2, bounces green to close 102 -> bounce confirmed!
      [bounceDate]: { open: 100.2, high: 102.5, low: 99.8, close: 102.0 },
      [SESSION_DATES[48]]: { open: 102, high: 105, low: 101.5, close: 104.5 },
      [SESSION_DATES[49]]: { open: 104.5, high: 106, low: 104, close: 105.5 },
    });

    const res = buildRadarLogbook({
      snapshotsByDate: {
        [detectDate]: [makeSnapshot('KNIFE', 'TIER_2_ACCUMULATION', 104, 100)],
      },
      swingRadarItems: [],
      historyBySymbol: new Map([['KNIFE', bars]]),
      screenerBySymbol: new Map(),
      fundamentalsBySymbol: new Map(),
      sessionDates: SESSION_DATES,
      latestDate: SESSION_DATES[49],
      maxWaitSessions: 5,
    });

    assert.equal(res.rows.length, 1);
    assert.equal(res.rows[0].observationState, 'ENTRY_TRIGGERED');
    assert.equal(res.rows[0].entryTriggerDate, bounceDate);
    assert.equal(res.rows[0].sessionsWaitedForEntry, 2);
  });

  it('locks T1 trail-to-cost P&L so a post-T1 dip never turns a winning trade negative', () => {
    const detectDate = SESSION_DATES[45];
    const bars = buildBaselineBars('TRAIL', SESSION_DATES, 100, {
      [detectDate]: { open: 100, high: 101, low: 99, close: 100 }, // BUY_IN_ZONE (SL ~97.5, T1 ~105, T2 ~107.5)
      [SESSION_DATES[46]]: { open: 100.5, high: 106.5, low: 100, close: 105.5 }, // hits T1
      [SESSION_DATES[47]]: { open: 104, high: 104.5, low: 98, close: 99 }, // pulls back to entry cost
      [SESSION_DATES[48]]: { open: 99, high: 99.5, low: 97, close: 98 },
      [SESSION_DATES[49]]: { open: 98, high: 99, low: 97, close: 98.5 },
    });

    const res = buildRadarLogbook({
      snapshotsByDate: {
        [detectDate]: [makeSnapshot('TRAIL', 'TIER_2_ACCUMULATION', 100, 100)],
      },
      swingRadarItems: [],
      historyBySymbol: new Map([['TRAIL', bars]]),
      screenerBySymbol: new Map(),
      fundamentalsBySymbol: new Map(),
      sessionDates: SESSION_DATES,
      latestDate: SESSION_DATES[49],
    });

    assert.equal(res.rows.length, 1);
    const row = res.rows[0];
    assert.equal(row.t1Hit, true);
    assert.equal(row.trailedStopHit, true);
    assert.equal(row.outcomeBadge, 'T1_TRAILED_COST');
    assert.ok((row.cumulativeReturnPct ?? 0) > 0);
  });

  it('opens a fresh active campaign when an older campaign hit SL and the symbol re-qualifies on My Swing Radar today', () => {
    const oldDate = SESSION_DATES[35];
    const latestDate = SESSION_DATES[49];
    const bars = buildBaselineBars('REQUAL', SESSION_DATES, 100, {
      [oldDate]: { open: 100, high: 101, low: 99, close: 100 }, // BUY_IN_ZONE old
      [SESSION_DATES[36]]: { open: 96, high: 96.5, low: 92, close: 93 }, // hits SL
      [SESSION_DATES[48]]: { open: 104, high: 106, low: 103.5, close: 105 },
      [latestDate]: { open: 105, high: 107, low: 104.5, close: 106 },
    });

    const srItem = {
      symbol: 'REQUAL',
      companyName: 'Requal Ltd',
      series: 'EQ',
      closePrice: 106,
      changePct: 1.0,
      avgTurnover20DCr: 40,
      marketCapCr: 15000,
      marketCapCategory: 'MID_CAP',
      providerSector: 'Industrials',
      setupType: 'PULLBACK_IN_UPTREND',
      setupTitle: 'Pullback to EMA21 Support',
      setupDescription: 'fixture',
      confidenceScore: 80,
      actionStance: 'BUY_IN_ZONE',
      actionReason: 'In optimal zone',
      fundamentalStatus: 'STRONG_PASS',
      fundamentalQualityScore: 95,
      fundamentalSummary: 'Strong Quality',
      isDebtFree: true,
      roePct: 18,
      rocePct: 20,
      debtToEquity: 0,
      interestCoverage: 10,
      operatingCashFlowInr: 1_000_000_000,
      promoterHoldingPct: 60,
      fiiHoldingPct: 10,
      diiHoldingPct: 10,
      promoterPledgePct: 0,
      catalystsAndAnnouncements: {
        orderWins: [],
        positiveCatalysts: [],
        riskWarnings: [],
        hasPositiveOrderWin: false,
        hasRedFlagRisk: false,
        recentItems: [],
      },
      rvol: 1.3,
      delivPer: 64,
      delivQtyRatio: 1.4,
      deliveryCategory: 'A_ONLY',
      deliveryMean5: 62,
      aStreak21: 3,
      bStreak21: 0,
      dailyGt60Count: 10,
      valid30dSessions: 30,
      clv: 0.7,
      rsi14: 54,
      ema21: 105,
      ema44: 102,
      ema200: 95,
      distFromEma21Pct: 0.95,
      distFrom35dHighPct: -2,
      isVolumeCompressed: false,
      compressionDetail: 'Normal',
      relativeStrengthScore: 2,
      relativeStrengthLabel: 'Outperforming',
      tradePlan: {
        entryLow: 104,
        entryHigh: 107,
        idealEntry: 106,
        stopLoss: 101,
        target1: 116,
        target2: 121,
        target2RewardRisk: 3,
        target3: 128.5,
        target3RewardRisk: 4.5,
        scaleInTriggerPrice: 116,
        scaleInNote: 'note',
        riskRewardRatio: 2,
        riskPerShare: 5,
        suggestedQuantity: 10,
        capitalRequired: 1060,
        holdingWindow: '2-6 Weeks',
        exitPlaybook: [],
      },
    } as SwingRadarItem;

    const res = buildRadarLogbook({
      snapshotsByDate: {
        [oldDate]: [makeSnapshot('REQUAL', 'TIER_2_ACCUMULATION', 100, 100)],
        [latestDate]: [makeSnapshot('REQUAL', 'TIER_2_ACCUMULATION', 106, 105)],
      },
      swingRadarItems: [srItem],
      historyBySymbol: new Map([['REQUAL', bars]]),
      screenerBySymbol: new Map(),
      fundamentalsBySymbol: new Map(),
      sessionDates: SESSION_DATES,
      latestDate,
    });

    assert.equal(res.rows.length, 2);
    const active = res.rows.find((r) => r.inSwingRadar);
    const closed = res.rows.find((r) => !r.inSwingRadar);
    assert.ok(active && closed);
    assert.equal(active.campaignNumber, 2);
    assert.equal(active.radarDetectedDate, latestDate);
    assert.equal(active.outcomeBadge, 'ACTIVE_OPEN');
    assert.equal(closed.campaignNumber, 1);
    assert.equal(closed.outcomeBadge, 'SL_HIT');
  });

  it('strictly excludes signals older than 21 calendar days and records trigger age + INR P&L for recent triggered entries', () => {
    const latestDate = SESSION_DATES[49]; // 2026-12-20 -> 21 calendar days back is 2026-11-29
    const staleDate = SESSION_DATES[27]; // 2026-11-28 (22 calendar days ago -> MUST BE EXCLUDED)
    const recentProfitDetect = SESSION_DATES[45]; // 2026-12-16
    const recentLossDetect = SESSION_DATES[46]; // 2026-12-17

    const staleBars = buildBaselineBars('TOO_OLD', SESSION_DATES, 100);
    const profitBars = buildBaselineBars('PROFIT_TRG', SESSION_DATES, 100, {
      [recentProfitDetect]: { open: 100, high: 101, low: 99, close: 100 }, // triggers immediately (4 calendar days ago)
      [SESSION_DATES[49]]: { open: 106, high: 108, low: 105, close: 107 },
    });
    const lossBars = buildBaselineBars('LOSS_TRG', SESSION_DATES, 100, {
      [recentLossDetect]: { open: 100, high: 101, low: 99, close: 100 }, // triggers immediately (3 calendar days ago)
      [SESSION_DATES[48]]: { open: 96, high: 97, low: 94, close: 95 }, // hits SL (~97.5)
      [SESSION_DATES[49]]: { open: 95, high: 96, low: 94, close: 95 },
    });

    const res = buildRadarLogbook({
      snapshotsByDate: {
        [staleDate]: [makeSnapshot('TOO_OLD', 'TIER_1_READY', 100, 99)],
        [recentProfitDetect]: [makeSnapshot('PROFIT_TRG', 'TIER_2_ACCUMULATION', 100, 100)],
        [recentLossDetect]: [makeSnapshot('LOSS_TRG', 'TIER_2_ACCUMULATION', 100, 100)],
      },
      swingRadarItems: [],
      historyBySymbol: new Map([
        ['TOO_OLD', staleBars],
        ['PROFIT_TRG', profitBars],
        ['LOSS_TRG', lossBars],
      ]),
      screenerBySymbol: new Map(),
      fundamentalsBySymbol: new Map(),
      sessionDates: SESSION_DATES,
      latestDate,
      windowDays: 21,
      maxWaitSessions: 5,
    });

    const symbols = res.rows.map((r) => r.symbol);
    assert.equal(symbols.includes('TOO_OLD'), false);
    assert.equal(res.summary.windowStartDate, '2026-11-29');
    assert.equal(res.summary.windowEndDate, '2026-12-20');
    assert.equal(res.summary.profitTradesCount, 1);
    assert.equal(res.summary.lossTradesCount, 1);

    const profitRow = res.rows.find((r) => r.symbol === 'PROFIT_TRG');
    const lossRow = res.rows.find((r) => r.symbol === 'LOSS_TRG');
    assert.ok(profitRow && lossRow);
    assert.equal(profitRow.daysAgoTriggered, 4);
    assert.equal(profitRow.sessionsSinceTriggered, 4);
    assert.equal(profitRow.profitLossStatus, 'PROFIT');
    assert.ok((profitRow.profitLossPerShareInr ?? 0) > 0);

    assert.equal(lossRow.daysAgoTriggered, 3);
    assert.equal(lossRow.sessionsSinceTriggered, 3);
    assert.equal(lossRow.profitLossStatus, 'LOSS');
    assert.ok((lossRow.profitLossPerShareInr ?? 0) < 0);
  });
});


