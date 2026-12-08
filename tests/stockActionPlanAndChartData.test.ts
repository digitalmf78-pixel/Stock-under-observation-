import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { PreResultTradePlan, ScreenerRow } from '../src/types/trading.ts';
import type { InstitutionalFootprintRecord } from '../src/types/institutionalFootprint.ts';
import { BhavcopyCandlestickChart } from '../src/components/BhavcopyCandlestickChart.tsx';
import {
  buildBhavcopyCandlestickDataset,
  computeCandlestickAutoscaleRange,
  formatVolumeShares,
  fromInstitutionalFootprintRecord,
  fromPreResultTradePlan,
  fromStockActionPlan,
  normalizeCandlestickLevels,
  type HistoryBarWithIndicators,
} from '../src/utils/bhavcopyChartData.ts';
import { deriveStockActionPlan } from '../src/utils/stockActionPlan.ts';

function makeBaseRow(overrides: Partial<ScreenerRow> = {}): ScreenerRow {
  return {
    symbol: 'BEL',
    series: 'EQ',
    latestDate: '2026-12-04',
    closePrice: 304,
    prevClose: 300,
    changePct: 1.33,
    volume: 1200000,
    turnoverCr: 36.4,
    avgTurnover20DCr: 32.0,
    delivQty: 780000,
    delivPer: 65.0,
    avgDeliv5D: 62.5,
    delivQtyRatio: 1.4,
    delivValueCr: 23.6,
    deliveryCategory: 'A_AND_B',
    deliveryStatus: 'VERIFIED',
    rolling5dGt60Count: 4,
    dailyGt60Count: 6,
    valid30dSessions: 25,
    consecutiveStreak: 3,
    totalQualifyingSessions: 12,
    firstStreakDate: '2026-11-28',
    rvol: 1.5,
    rvolBand: 'HIGH',
    liquidityTier: 'STRONG',
    liquidityPass: true,
    fundamentalCoverage: 'COMPLETE',
    fundamentalPassCount: 6,
    fundamentalFailCount: 0,
    fundamentalFreshness: 'LATEST',
    fundamentalAgeDays: 20,
    fundamentalRemark: 'Verified latest results',
    fundamentalSources: ['NSE_XBRL'],
    latestFilingDate: '2026-11-12',
    lastUpdatedUtc: '2026-12-04T12:00:00Z',
    providerSector: 'Capital Goods',
    isIpo: false,
    listingDate: '2000-01-01',
    sessionsCount: 250,
    sma20: 298,
    ema21: 300,
    ema44: 290,
    ema200: 265,
    aboveSma20: true,
    aboveEma21: true,
    aboveEma44: true,
    aboveEma200: true,
    ema21AboveEma44: true,
    ema21Cross44Bullish: false,
    ema21Cross44DaysAgo: null,
    marketCapInr: 220000000000,
    marketCapCr: 22000,
    marketCapCategory: 'LARGE_CAP',
    rsi14: 58.2,
    atr14: 6.5,
    atrPct: 2.14,
    suggestedStopLoss: 290,
    suggestedStopPct: 4.6,
    distFrom35dHighPct: -2.1,
    upDownVolRatio10d: 1.4,
    swingTier: 'TIER_1_READY',
    clv: 0.72,
    xbrlFilingCount: 4,
    latestSignalSetup: 'Delivery A/B Breakout',
    latestV8Score: 84,
    uTurnPeakPrice: 340,
    uTurnTarget: 335,
    uTurnDistPct: 10.2,
    uTurnStatus: null,
    uTurnSubsequentCount: 0,
    uTurnBasis: null,
    uTurnStopLoss: null,
    topTurnTarget: null,
    topTurnDistPct: null,
    topTurnStatus: null,
    qualityTier: 'EARLY_ACCUMULATION',
    isOverextended: false,
    ...overrides,
  };
}

describe('deriveStockActionPlan', () => {
  it('returns BUY IN ZONE when price sits cleanly inside buyZone with strong delivery & constructive tier', () => {
    const plan = deriveStockActionPlan(makeBaseRow({ closePrice: 304, ema21: 300 }));
    assert.equal(plan.stance, 'BUY_IN_ZONE');
    assert.equal(plan.stanceLabel, 'BUY IN ZONE');
    assert.equal(plan.buyZoneLow, 300);
    assert.equal(plan.buyZoneHigh, 307.5);
    assert.equal(plan.maxChaseCap, 315);
    assert.equal(plan.stopLoss, 290);
    assert.equal(plan.rewardRiskRatio, 2.2);
    assert.equal(plan.isDoNotChase, false);
    assert.equal(plan.uTurnTarget, 335);
  });

  it('returns DO NOT CHASE when price exceeds maxChaseCap or isOverextended is true', () => {
    const extendedPlan = deriveStockActionPlan(
      makeBaseRow({ closePrice: 325, ema21: 300, qualityTier: 'OVEREXTENDED_CHASE', isOverextended: true })
    );
    assert.equal(extendedPlan.stance, 'DO_NOT_CHASE');
    assert.equal(extendedPlan.stanceLabel, 'DO NOT CHASE');
    assert.equal(extendedPlan.isDoNotChase, true);
  });

  it('returns WAIT PULLBACK when valid stock sits between buyZoneHigh and maxChaseCap', () => {
    const waitPlan = deriveStockActionPlan(
      makeBaseRow({ closePrice: 311, ema21: 300, qualityTier: 'CONFIRMED_BREAKOUT' })
    );
    assert.equal(waitPlan.stance, 'WAIT_PULLBACK');
    assert.equal(waitPlan.stanceLabel, 'WAIT PULLBACK');
    assert.equal(waitPlan.isDoNotChase, false);
  });

  it('returns AVOID for illiquid, broken U-Turn, or fundamental-blocked rows without fabricating values', () => {
    const brokenUTurn = deriveStockActionPlan(
      makeBaseRow({ uTurnStatus: 'BROKEN_DOWN', uTurnStopLoss: 285 })
    );
    assert.equal(brokenUTurn.stance, 'AVOID');
    assert.equal(brokenUTurn.stanceLabel, 'AVOID');

    const illiquid = deriveStockActionPlan(
      makeBaseRow({
        liquidityPass: false,
        closePrice: 0,
        ema21: null,
        suggestedStopLoss: null,
      })
    );
    assert.equal(illiquid.stance, 'AVOID');
    assert.equal(illiquid.refPrice, null);
    assert.equal(illiquid.buyZoneLow, null);
    assert.equal(illiquid.stopLoss, null);
  });

  it('recalculates stance and R:R dynamically against EOD EMA21, Buy Zone, Max Chase Cap, and Stop-Loss when livePrice updates', () => {
    const base = makeBaseRow({
      closePrice: 304,
      ema21: 300,
      suggestedStopLoss: 290,
      qualityTier: 'EARLY_ACCUMULATION',
      swingTier: 'TIER_1_READY',
    });

    // Live rally between buyZoneHigh (307.5) and maxChaseCap (315) -> WAIT PULLBACK with tighter R:R
    const waitLive = deriveStockActionPlan(base, 312);
    assert.equal(waitLive.stance, 'WAIT_PULLBACK');
    assert.equal(waitLive.buyZoneHigh, 307.5);
    assert.equal(waitLive.maxChaseCap, 315);
    assert.equal(waitLive.stopLoss, 290);
    assert.ok(waitLive.rewardRiskRatio !== null && waitLive.rewardRiskRatio < 2.2);

    // Live spike above maxChaseCap (315) -> DO NOT CHASE
    const chaseLive = deriveStockActionPlan(base, 321);
    assert.equal(chaseLive.stance, 'DO_NOT_CHASE');
    assert.equal(chaseLive.isDoNotChase, true);

    // Live pullback right to EMA21 inside Buy Zone -> BUY IN ZONE with improved R:R
    const buyPullbackLive = deriveStockActionPlan(base, 300.5);
    assert.equal(buyPullbackLive.stance, 'BUY_IN_ZONE');
    assert.ok(buyPullbackLive.rewardRiskRatio !== null && buyPullbackLive.rewardRiskRatio > 2.2);

    // Live breakdown below Stop-Loss (290) -> AVOID
    const stoppedLive = deriveStockActionPlan(base, 288);
    assert.equal(stoppedLive.stance, 'AVOID');
    assert.equal(stoppedLive.rewardRiskRatio, null);
    assert.equal(stoppedLive.target1Price, null);
    assert.equal(stoppedLive.target2Price, null);
    assert.equal(stoppedLive.holdingWindow.available, false);
    assert.equal(stoppedLive.holdingWindow.label, 'N/A');
  });

  it('computes Target 1, Target 2, and honest ATR holding window, returning N/A when ATR or session count is insufficient', () => {
    const valid = deriveStockActionPlan(
      makeBaseRow({ closePrice: 304, ema21: 300, suggestedStopLoss: 290, atrPct: 2.14, sessionsCount: 120 })
    );
    assert.equal(valid.target1Price, 325); // 304 + 14 * 1.5
    assert.equal(valid.target1RewardRisk, 1.5);
    assert.equal(valid.target2Price, 339); // 304 + 14 * 2.5
    assert.equal(valid.target2RewardRisk, 2.5);
    assert.equal(valid.holdingWindow.available, true);
    assert.ok(valid.holdingWindow.label.includes('(est.)'));
    assert.ok(
      valid.holdingWindow.minSessions !== null &&
        valid.holdingWindow.maxSessions !== null &&
        valid.holdingWindow.maxSessions > valid.holdingWindow.minSessions
    );

    // Missing ATR -> N/A holding window without fabricating days
    const noAtr = deriveStockActionPlan(makeBaseRow({ atrPct: null, sessionsCount: 120 }));
    assert.equal(noAtr.target1Price, 325);
    assert.equal(noAtr.holdingWindow.available, false);
    assert.equal(noAtr.holdingWindow.label, 'N/A');

    // Too few sessions -> N/A holding window
    const shortHistory = deriveStockActionPlan(makeBaseRow({ atrPct: 2.5, sessionsCount: 8 }));
    assert.equal(shortHistory.holdingWindow.available, false);
    assert.equal(shortHistory.holdingWindow.label, 'N/A');
  });
});

function makeBar(overrides: Partial<HistoryBarWithIndicators> = {}) {
  return {
    symbol: 'BEL',
    series: 'EQ',
    date: '2026-12-01',
    open: 300,
    high: 305,
    low: 298,
    close: 304,
    prevClose: 300,
    avgPrice: 302,
    volume: 100000,
    trades: 1200,
    delivQty: 65000,
    delivPer: 65,
    turnoverLacs: 304,
    ema21: 298,
    ema44: 290,
    ...overrides,
  };
}

describe('buildBhavcopyCandlestickDataset', () => {
  it('sorts ascending, deduplicates dates, preserves real indicators, skips invalid OHLC bars, and never fabricates EMA20/50 on short history', () => {
    const dataset = buildBhavcopyCandlestickDataset([
      makeBar({
        date: '2026-12-03',
        open: 301,
        high: 306,
        low: 299,
        close: 304,
        prevClose: 300,
        volume: 100000,
        delivQty: 65000,
        delivPer: 65,
        turnoverLacs: 304,
        ema21: 298,
        ema44: 290,
      }),
      // Invalid zero-close bar should be skipped
      makeBar({
        date: '2026-12-02',
        open: 0,
        high: 0,
        low: 0,
        close: 0,
        prevClose: null,
        avgPrice: null,
        volume: 0,
        trades: null,
        delivQty: null,
        delivPer: null,
        turnoverLacs: null,
        ema21: null,
        ema44: null,
      }),
      // Earlier valid bar out of chronological order
      makeBar({
        date: '2026-12-01',
        open: 295,
        high: 301,
        low: 294,
        close: 300,
        prevClose: 295,
        volume: 90000,
        delivQty: 45000,
        delivPer: 50,
        turnoverLacs: 270,
        ema21: 297,
        ema44: null,
      }),
      // Duplicate date keeps latest entry cleanly
      makeBar({
        date: '2026-12-03',
        open: 301,
        high: 307,
        low: 299,
        close: 305,
        prevClose: 300,
        volume: 110000,
        delivQty: 70000,
        delivPer: 63.6,
        turnoverLacs: 335.5,
        ema21: 299,
        ema44: 291,
      }),
    ]);

    assert.equal(dataset.candles.length, 2);
    assert.equal(dataset.skippedBarsCount, 1);
    assert.equal(dataset.candles[0].time, '2026-12-01');
    assert.equal(dataset.candles[1].time, '2026-12-03');
    assert.equal(dataset.candles[1].close, 305);
    assert.equal(dataset.ema20.length, 0);
    assert.equal(dataset.ema50.length, 0);
    assert.equal(dataset.ema21.length, 2);
    assert.equal(dataset.ema44.length, 1);
    assert.equal(dataset.latestMeta?.delivPer, 63.6);
    assert.equal(formatVolumeShares(dataset.latestMeta?.volume), '1.10 L');
  });

  it('computes standard EMA20 and EMA50 accurately when >= 50 valid sessions are supplied', () => {
    const bars: HistoryBarWithIndicators[] = [];
    for (let i = 0; i < 55; i++) {
      const dd = String((i % 28) + 1).padStart(2, '0');
      const mm = i < 28 ? '10' : '11';
      bars.push(
        makeBar({
          date: `2026-${mm}-${dd}`,
          open: 100 + i,
          high: 103 + i,
          low: 99 + i,
          close: 101 + i,
          ema21: null,
          ema44: null,
        })
      );
    }
    const dataset = buildBhavcopyCandlestickDataset(bars);
    assert.equal(dataset.ema20.length, 55 - 19);
    assert.equal(dataset.ema50.length, 55 - 49);
    assert.ok(dataset.latestMeta !== null);
    assert.ok(dataset.latestMeta.ema20 !== null && dataset.latestMeta.ema20 > 130);
    assert.ok(dataset.latestMeta.ema50 !== null && dataset.latestMeta.ema50 > 115);
  });

  it('returns empty series safely when history is empty or missing', () => {
    const empty = buildBhavcopyCandlestickDataset([]);
    assert.equal(empty.candles.length, 0);
    assert.equal(empty.latestMeta, null);
  });
});

describe('Candlestick level mapping & Y-axis autoscale', () => {
  it('maps Entry Zone, Stop Loss, Target 1 (1:R), and Target 2 (1:R) from StockActionPlan and expands Y-axis bounds', () => {
    const plan = deriveStockActionPlan(
      makeBaseRow({ closePrice: 304, ema21: 300, suggestedStopLoss: 290 })
    );
    const levels = fromStockActionPlan(plan);
    const normalized = normalizeCandlestickLevels(levels);

    assert.equal(normalized.isMapped, true);
    assert.equal(normalized.entryLow, 300);
    assert.equal(normalized.entryHigh, 307.5);
    assert.equal(normalized.hasEntryBand, true);
    assert.equal(normalized.stopLoss, 290);
    assert.equal(normalized.target1, 325);
    assert.equal(normalized.target1Label, 'Target 1 (1:1.5)');
    assert.equal(normalized.target2, 339);
    assert.equal(normalized.target2Label, 'Target 2 (1:2.5)');

    const candles = [
      { time: '2026-12-03', open: 299, high: 306, low: 297, close: 304 },
      { time: '2026-12-04', open: 303, high: 308, low: 301, close: 304 },
    ];
    const scaled = computeCandlestickAutoscaleRange(
      { minValue: 297, maxValue: 308 },
      candles,
      normalized,
      true
    );
    assert.ok(scaled !== null);
    assert.ok(scaled.minValue < 290, 'Y-axis must include Stop-Loss below candle range');
    assert.ok(scaled.maxValue > 339, 'Y-axis must include Target 2 above candle range');

    const unscaled = computeCandlestickAutoscaleRange(
      { minValue: 297, maxValue: 308 },
      candles,
      normalized,
      false
    );
    assert.deepEqual(unscaled, { minValue: 297, maxValue: 308 });
  });

  it('maps Institutional Footprint and Pre-Result trade plans cleanly, and returns unmapped state when absent or restricted', () => {
    const footprintLevels = normalizeCandlestickLevels(
      fromInstitutionalFootprintRecord({
        symbol: 'HAL',
        recommendedEntryZone: { low: 4100, high: 4200 },
        stopLoss: 3950,
        target1: 4700,
        target2: 4950,
        riskRewardRatio: 2,
      } as InstitutionalFootprintRecord)
    );
    assert.equal(footprintLevels.isMapped, true);
    assert.equal(footprintLevels.sourceLabel, 'Institutional Footprint');
    assert.equal(footprintLevels.target1Label, 'Target 1 (1:2)');
    assert.equal(footprintLevels.target2Label, 'Target 2 (1:3)');

    const restrictedPlan: PreResultTradePlan = {
      entryZoneLow: 400,
      entryZoneHigh: 415,
      stopLoss: 380,
      stopDistancePct: 6,
      target1: 485,
      target2: 520,
      rewardRiskRatio: 2,
      rrValid: true,
      eventRiskLevel: 'HIGH_IMMINENT',
      newEntryRestricted: true,
      eventGapWarning: 'Results in 2 days',
      calculationBasis: 'ATR-based',
    };
    const restrictedLevels = normalizeCandlestickLevels(fromPreResultTradePlan(restrictedPlan));
    assert.equal(restrictedLevels.isMapped, false);
    assert.equal(restrictedLevels.target1, null);

    const avoidLevels = normalizeCandlestickLevels(
      fromStockActionPlan(deriveStockActionPlan(makeBaseRow({ liquidityPass: false })))
    );
    assert.equal(avoidLevels.isMapped, false);
    assert.equal(avoidLevels.stopLoss, null);
    assert.equal(avoidLevels.target1, null);
    assert.equal(avoidLevels.target2, null);
  });
});

describe('BhavcopyCandlestickChart component output', () => {
  const sampleHistory: HistoryBarWithIndicators[] = [
    makeBar({
      date: '2026-12-03',
      open: 298,
      high: 303,
      low: 296,
      close: 301,
      volume: 850000,
      delivPer: 61.5,
      ema21: 297,
      ema44: 290,
    }),
    makeBar({
      date: '2026-12-04',
      open: 301,
      high: 306,
      low: 299,
      close: 304,
      volume: 1200000,
      delivPer: 65.0,
      ema21: 300,
      ema44: 291,
    }),
  ];

  it('renders mapped Entry Zone, SL, Target 1 (1:R), Target 2 (1:R), Volume, and OHLC readout', () => {
    const plan = deriveStockActionPlan(makeBaseRow());
    const html = renderToStaticMarkup(
      React.createElement(BhavcopyCandlestickChart, {
        symbol: 'BEL',
        history: sampleHistory,
        levels: fromStockActionPlan(plan),
      })
    );

    assert.ok(html.includes('2026-12-04'));
    assert.ok(html.includes('Vol 12.00 L'));
    assert.ok(html.includes('Entry: ₹300.00–₹307.50'));
    assert.ok(html.includes('SL: ₹290.00'));
    assert.ok(html.includes('Target 1 (1:1.5): ₹325.00'));
    assert.ok(html.includes('Target 2 (1:2.5): ₹339.00'));
    assert.ok(!html.includes('Trade Levels: Not Mapped / Unconfirmed'));
  });

  it('renders honest unmapped badge when trade levels are absent and insufficient-data message when <2 bars exist', () => {
    const unmappedHtml = renderToStaticMarkup(
      React.createElement(BhavcopyCandlestickChart, {
        symbol: 'BEL',
        history: sampleHistory,
        levels: {
          buyZoneLow: null,
          buyZoneHigh: null,
          stopLoss: null,
          target1: null,
          target2: null,
        },
      })
    );
    assert.ok(unmappedHtml.includes('Trade Levels: Not Mapped / Unconfirmed'));

    const emptyHtml = renderToStaticMarkup(
      React.createElement(BhavcopyCandlestickChart, {
        symbol: 'BEL',
        history: [sampleHistory[0]],
        levels: {
          buyZoneLow: null,
          buyZoneHigh: null,
          stopLoss: null,
        },
      })
    );
    assert.ok(emptyHtml.includes('Candlesticks are never fabricated from missing data'));
  });
});

