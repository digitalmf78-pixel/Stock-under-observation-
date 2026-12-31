import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyLiveCandlePattern,
  priorEmaVolumeWindow,
  evaluateLiveCandleEmaSignal,
} from './liveEmaCandleTracker.ts';
import { getLastNseTradingSessionDate } from '../src/utils/quoteFreshness.ts';
import type { LiveStockQuote } from '../src/types/trading.ts';

describe('Live EMA 21 & 44 Candle Cross & Retest Tracker', () => {
  it('ends the volume window before the quote session on both live and archived data', () => {
    const sessions = ['2026-12-11'];
    while (sessions.length < 20) sessions.unshift(getLastNseTradingSessionDate(sessions[0]));
    const before = priorEmaVolumeWindow(sessions, '2026-12-14');
    assert.deepEqual([...before], sessions);
    assert.deepEqual(priorEmaVolumeWindow([...sessions, '2026-12-14'], '2026-12-14'), before);
    assert.equal(priorEmaVolumeWindow(sessions.slice(0, -1), '2026-12-14').size, 0);
  });

  it('Classifies candlestick patterns accurately', () => {
    // Bullish hammer / support wick rejection
    const hammer = classifyLiveCandlePattern({
      open: 102,
      high: 105,
      low: 95,
      close: 104,
    });
    assert.equal(hammer, 'BULLISH_WICK_HAMMER', 'Lower wick should be recognized as bullish hammer rejection');

    // Strong bullish expansion candle
    const expansion = classifyLiveCandlePattern({
      open: 100,
      high: 110,
      low: 99.5,
      close: 109.5,
    });
    assert.equal(expansion, 'STRONG_EXPANSION', 'Large body near high should be recognized as strong expansion');

    // Doji indecision
    const doji = classifyLiveCandlePattern({
      open: 100,
      high: 105,
      low: 95,
      close: 100.2,
    });
    assert.equal(doji, 'DOJI_INDECISION', 'Tight body relative to range should be recognized as doji');
  });

  it('Event 1: Live Candle 21 EMA Retest Bounce triggers with tight stop-loss and holding support', () => {
    const ema21 = 500;
    const ema44 = 480;
    const eodClose = 510;
    const prevClose = 512;

    // Live candle: Open 512, Dipped to Low 498 (tested 21 EMA support), bounced to CMP 508
    const quote: LiveStockQuote = {
      available: true,
      symbol: 'TCS',
      tickerUsed: 'TCS.NS',
      livePrice: 508,
      prevClose: 512,
      changePct: -0.78,
      dayOpen: 512,
      dayHigh: 515,
      dayLow: 498, // Tested 21 EMA (500)
      volume: 1200000,
      marketTimeIst: '11:45:00',
      marketState: 'REGULAR',
      lastUpdated: '2026-12-14T11:45:00Z',
      marketTimestampSec: Date.parse('2026-12-14T11:45:00Z') / 1000,
      marketDateIst: '2026-12-14',
      systemDateIst: '2026-12-14',
      isLive: true,
      isStale: false,
      isMarketClosed: false,
      quoteAgeMinutes: 1,
      source: 'Yahoo Finance',
      note: 'Test quote',
    };

    const signal = evaluateLiveCandleEmaSignal({
      symbol: 'TCS',
      companyName: 'Tata Consultancy Services',
      sector: 'IT - Software',
      series: 'EQ',
      marketCapCategory: 'LARGE_CAP',
      fundamentalStatus: 'STRONG_PASS',
      isDebtFree: true,
      operatingCashFlowInr: 45000e7,
      avgTurnover20DCr: 850,
      delivPer: 62,
      eodClose,
      prevClose,
      ema21,
      ema44,
      quote,
      isLiveMarket: true,
    });

    assert.ok(signal, 'Signal must be generated');
    assert.equal(signal.liveEma21RetestBounce, true, 'Must detect 21 EMA retest bounce');
    assert.equal(signal.primaryLiveTrigger, 'LIVE_21_EMA_RETEST_BOUNCE');
    assert.ok(signal.suggestedStopLoss < 498, 'Stop loss must be placed safely below candle low / EMA support');
    assert.ok(signal.suggestedRiskPct < 3.0, 'Stop loss risk must be very tight (< 3%)');
    assert.ok(signal.rewardRiskRatio >= 2.0, 'Must have at least 2R reward:risk ratio');
  });

  it('Event 2: Live Candle Price Cross Above 21 EMA triggers when previous close was below EMA', () => {
    const ema21 = 200;
    const ema44 = 215;
    const prevClose = 196; // Below 21 EMA yesterday
    const eodClose = 196;

    // Today's live candle broke through 21 EMA: Open 197, Low 196, High 206, CMP 204
    const quote: LiveStockQuote = {
      available: true,
      symbol: 'INFY',
      tickerUsed: 'INFY.NS',
      livePrice: 204,
      prevClose: 196,
      changePct: 4.08,
      dayOpen: 197,
      dayHigh: 206,
      dayLow: 196,
      volume: 850000,
      marketTimeIst: '10:15:00',
      marketState: 'REGULAR',
      lastUpdated: '2026-12-14T10:15:00Z',
      marketTimestampSec: Date.parse('2026-12-14T10:15:00Z') / 1000,
      marketDateIst: '2026-12-14',
      systemDateIst: '2026-12-14',
      isLive: true,
      isStale: false,
      isMarketClosed: false,
      quoteAgeMinutes: 1,
      source: 'Yahoo Finance',
      note: 'Test quote',
    };

    const signal = evaluateLiveCandleEmaSignal({
      symbol: 'INFY',
      companyName: 'Infosys Limited',
      sector: 'IT - Software',
      series: 'EQ',
      marketCapCategory: 'LARGE_CAP',
      fundamentalStatus: 'STRONG_PASS',
      isDebtFree: true,
      operatingCashFlowInr: 25000e7,
      avgTurnover20DCr: 650,
      delivPer: 58,
      eodClose,
      prevClose,
      ema21,
      ema44,
      quote,
      isLiveMarket: true,
    });

    assert.ok(signal, 'Signal must be generated');
    assert.equal(signal.livePriceCrossEma21, true, 'Must detect live price cross above 21 EMA');
    assert.equal(signal.primaryLiveTrigger, 'LIVE_21_EMA_CROSS');
  });

  it('rejects stale, missing, mismatched and invalid candle evidence instead of manufacturing EMA signals from EOD', () => {
    const quote: LiveStockQuote = {
      available: true, symbol: 'TEST', tickerUsed: 'TEST.NS',
      livePrice: 204, prevClose: 196, changePct: 4.08,
      dayOpen: 197, dayHigh: 206, dayLow: 196, volume: 850000,
      marketTimeIst: '11:30:00', marketState: 'REGULAR',
      isLive: true, isStale: false, isMarketClosed: false,
      source: 'fixture', note: 'fixture',
    };
    const base = {
      symbol: 'TEST', companyName: 'Test', sector: 'Industrials',
      series: 'EQ', marketCapCategory: 'MID_CAP' as const,
      fundamentalStatus: 'STRONG_PASS' as const, isDebtFree: true,
      operatingCashFlowInr: 100e7, avgTurnover20DCr: 20, delivPer: 62,
      eodClose: 196, prevClose: 196, ema21: 200, ema44: 198,
      isLiveMarket: true, dateOverride: new Date('2026-12-14T06:00:00Z'),
    };
    const observed = { ...quote, marketDateIst: '2026-12-14', lastUpdated: '2026-12-14T05:55:00Z' };
    const volumeInputs = { ...base, eodRvol: 4, avg20dVolume: 1_000_000 };
    for (const invalidVolume of [null, -1, NaN, Infinity]) {
      const missing = evaluateLiveCandleEmaSignal({
        ...volumeInputs, quote: { ...observed, volume: invalidVolume },
      });
      assert.equal(missing?.rvolConfirmationStatus, 'WAIT_VOLUME');
      assert.equal(missing.liveVolumePace.projectedRvol, null);
      assert.equal(missing.liveQuote.volume, null);
      assert.notEqual(missing.antiTrapVerdict, 'VERIFIED_SAFE');
    }
    const noBaseline = evaluateLiveCandleEmaSignal({ ...volumeInputs, avg20dVolume: null, quote: observed });
    assert.equal(noBaseline?.rvolConfirmationStatus, 'WAIT_VOLUME');
    const zero = evaluateLiveCandleEmaSignal({ ...volumeInputs, quote: { ...observed, volume: 0 } });
    assert.equal(zero?.liveVolumePace.projectedRvol, 0);
    const expired = evaluateLiveCandleEmaSignal({
      ...volumeInputs, quote: { ...observed, lastUpdated: '2026-12-14T05:40:00Z' },
    });
    assert.equal(expired?.liveVolumePace.projectedRvol, null);
    const partialClose = evaluateLiveCandleEmaSignal({
      ...volumeInputs, isLiveMarket: false, dateOverride: new Date('2026-12-14T11:00:00Z'),
      quote: { ...observed, isLive: false, isMarketClosed: true, marketState: 'CLOSED' },
    });
    assert.equal(partialClose?.rvolConfirmationStatus, 'WAIT_VOLUME');
    const valid = evaluateLiveCandleEmaSignal({ ...base, quote });
    assert.ok(valid?.livePriceCrossEma21);
    assert.ok(valid?.livePriceCrossEma44);
    const invalid: Array<LiveStockQuote | null> = [
      null, { ...quote, available: false }, { ...quote, isStale: true },
      { ...quote, isStale: undefined }, { ...quote, isLive: false },
      { ...quote, isMarketClosed: true }, { ...quote, symbol: 'OTHER' },
      { ...quote, dayOpen: null }, { ...quote, dayLow: null },
      { ...quote, dayHigh: null }, { ...quote, livePrice: Infinity },
      { ...quote, dayHigh: 203 }, { ...quote, dayLow: 198 },
    ];
    for (const badQuote of invalid) {
      assert.equal(evaluateLiveCandleEmaSignal({ ...base, quote: badQuote }), null);
    }
    const closed = evaluateLiveCandleEmaSignal({
      ...base, isLiveMarket: false, dateOverride: new Date('2026-12-14T11:00:00Z'),
      quote: { ...quote, isLive: false, isMarketClosed: true, marketState: 'CLOSED' },
    });
    assert.ok(closed?.livePriceCrossEma21, 'Valid closing candle remains available for review');
  });

  it('Event 3: Live Candle 44 EMA Retest Bounce triggers when dipping to 44 EMA and holding', () => {
    const ema21 = 320;
    const ema44 = 300;
    const prevClose = 315;
    const eodClose = 315;

    // Live candle dipped to test 44 EMA: Low 298 (tested 300), bounced to 304
    const quote: LiveStockQuote = {
      available: true,
      symbol: 'HDFCBANK',
      tickerUsed: 'HDFCBANK.NS',
      livePrice: 304,
      prevClose: 315,
      changePct: -3.49,
      dayOpen: 312,
      dayHigh: 313,
      dayLow: 298, // Tested 44 EMA
      volume: 2400000,
      marketTimeIst: '13:30:00',
      marketState: 'REGULAR',
      lastUpdated: '2026-12-14T13:30:00Z',
      marketTimestampSec: Date.parse('2026-12-14T13:30:00Z') / 1000,
      marketDateIst: '2026-12-14',
      systemDateIst: '2026-12-14',
      isLive: true,
      isStale: false,
      isMarketClosed: false,
      quoteAgeMinutes: 1,
      source: 'Yahoo Finance',
      note: 'Test quote',
    };

    const signal = evaluateLiveCandleEmaSignal({
      symbol: 'HDFCBANK',
      companyName: 'HDFC Bank',
      sector: 'Banking',
      series: 'EQ',
      marketCapCategory: 'LARGE_CAP',
      fundamentalStatus: 'STRONG_PASS',
      isDebtFree: true,
      operatingCashFlowInr: 35000e7,
      avgTurnover20DCr: 1200,
      delivPer: 64,
      eodClose,
      prevClose,
      ema21,
      ema44,
      quote,
      isLiveMarket: true,
    });

    assert.ok(signal, 'Signal must be generated');
    assert.equal(signal.liveEma44RetestBounce, true, 'Must detect 44 EMA retest bounce');
    assert.equal(signal.primaryLiveTrigger, 'LIVE_44_EMA_RETEST_BOUNCE');
  });

  it('Anti-Trap 1: Verified Safe 6/6 Retest Bounce when RVOL confirms demand & candle closes strong', () => {
    // 11:30 IST on Monday 2026-12-14 (06:00 UTC)
    const testDate = new Date('2026-12-14T06:00:00Z');
    const quote: LiveStockQuote = {
      available: true,
      symbol: 'BEL',
      tickerUsed: 'BEL.NS',
      livePrice: 306,
      prevClose: 304,
      changePct: 0.66,
      dayOpen: 304,
      dayHigh: 307,
      dayLow: 299, // Tested 21 EMA at 300 and bounced with strong hammer
      volume: 700_000, // At 11:30 IST (~34% of day), projects to ~2.0M vs avg 1.0M -> ~2.0x RVOL
      marketTimeIst: '11:30:00',
      marketState: 'REGULAR',
      lastUpdated: '2026-12-14T06:00:00Z',
      marketTimestampSec: Date.parse('2026-12-14T06:00:00Z') / 1000,
      marketDateIst: '2026-12-14',
      systemDateIst: '2026-12-14',
      isLive: true,
      isStale: false,
      isMarketClosed: false,
      quoteAgeMinutes: 1,
      source: 'Yahoo Finance',
      note: 'Test quote',
    };

    const signal = evaluateLiveCandleEmaSignal({
      symbol: 'BEL',
      companyName: 'Bharat Electronics',
      sector: 'Defence',
      series: 'EQ',
      marketCapCategory: 'LARGE_CAP',
      fundamentalStatus: 'STRONG_PASS',
      isDebtFree: true,
      operatingCashFlowInr: 4000e7,
      avgTurnover20DCr: 30,
      delivPer: 61,
      deliveryCategory: 'A_AND_B',
      avg20dVolume: 1_000_000,
      eodRvol: 1.0,
      eodClose: 304,
      prevClose: 304,
      ema21: 300,
      ema44: 285,
      quote,
      isLiveMarket: true,
      dateOverride: testDate,
    });

    assert.ok(signal);
    assert.equal(signal.liveEma21RetestBounce, true);
    assert.equal(signal.rvolConfirmationStatus, 'CONFIRMED_DEMAND');
    assert.equal(signal.antiTrapVerdict, 'VERIFIED_SAFE');
    assert.equal(signal.antiTrapScore, 6);
    assert.equal(signal.trapWarnings.length, 0);
  });

  it('Anti-Trap 2: Flags LOW_VOL_TRAP & HIGH_TRAP_RISK on low-volume fake EMA cross', () => {
    const testDate = new Date('2026-12-14T11:00:00Z'); // Post-market (16:30 IST), full day volume = 400k vs 1M avg = 0.4x RVOL
    const quote: LiveStockQuote = {
      available: true,
      symbol: 'FAKECROSS',
      tickerUsed: 'FAKECROSS.NS',
      livePrice: 203,
      prevClose: 197,
      changePct: 3.05,
      dayOpen: 198,
      dayHigh: 204,
      dayLow: 197,
      volume: 400_000,
      marketTimeIst: '15:30:00',
      marketState: 'CLOSED',
      lastUpdated: '2026-12-14T10:00:00Z',
      marketTimestampSec: Date.parse('2026-12-14T10:00:00Z') / 1000,
      marketDateIst: '2026-12-14',
      systemDateIst: '2026-12-14',
      isLive: false,
      isStale: false,
      isMarketClosed: true,
      quoteAgeMinutes: 30,
      source: 'Yahoo Finance',
      note: 'Test quote',
    };

    const signal = evaluateLiveCandleEmaSignal({
      symbol: 'FAKECROSS',
      companyName: 'Fake Cross Ltd',
      sector: 'Industrials',
      series: 'EQ',
      marketCapCategory: 'MID_CAP',
      fundamentalStatus: 'STRONG_PASS',
      isDebtFree: true,
      operatingCashFlowInr: 1000e7,
      avgTurnover20DCr: 20,
      delivPer: 42,
      avg20dVolume: 1_000_000,
      eodRvol: 1.0,
      eodClose: 197,
      prevClose: 197,
      ema21: 200,
      ema44: 210,
      quote,
      isLiveMarket: false,
      dateOverride: testDate,
    });

    assert.ok(signal);
    assert.equal(signal.livePriceCrossEma21, true);
    assert.equal(signal.rvolConfirmationStatus, 'LOW_VOL_TRAP');
    assert.equal(signal.antiTrapVerdict, 'HIGH_TRAP_RISK');
    assert.ok(signal.trapWarnings.some((w) => /Low Volume Fake Breakout/i.test(w)));
  });

  it('Anti-Trap 3: Flags DISTRIBUTION_TRAP on heavy-volume selling retest with weak close', () => {
    const testDate = new Date('2026-12-14T11:00:00Z');
    const quote: LiveStockQuote = {
      available: true,
      symbol: 'DUMPTRAP',
      tickerUsed: 'DUMPTRAP.NS',
      livePrice: 299.5, // Weak bounce barely above low, well below open 309
      prevClose: 308,
      changePct: -2.76,
      dayOpen: 309,
      dayHigh: 310,
      dayLow: 298, // CLV = (299.5 - 298) / 12 = 0.125 (very weak close!)
      volume: 2_200_000, // 2.2x RVOL selling pressure
      marketTimeIst: '15:30:00',
      marketState: 'CLOSED',
      lastUpdated: '2026-12-14T10:00:00Z',
      marketTimestampSec: Date.parse('2026-12-14T10:00:00Z') / 1000,
      marketDateIst: '2026-12-14',
      systemDateIst: '2026-12-14',
      isLive: false,
      isStale: false,
      isMarketClosed: true,
      quoteAgeMinutes: 30,
      source: 'Yahoo Finance',
      note: 'Test quote',
    };

    const signal = evaluateLiveCandleEmaSignal({
      symbol: 'DUMPTRAP',
      companyName: 'Dump Trap Ltd',
      sector: 'Auto',
      series: 'EQ',
      marketCapCategory: 'MID_CAP',
      fundamentalStatus: 'STRONG_PASS',
      isDebtFree: true,
      operatingCashFlowInr: 1000e7,
      avgTurnover20DCr: 30,
      delivPer: 38,
      avg20dVolume: 1_000_000,
      eodRvol: 1.0,
      eodClose: 308,
      prevClose: 308,
      ema21: 300,
      ema44: 290,
      quote,
      isLiveMarket: false,
      dateOverride: testDate,
    });

    assert.ok(signal);
    assert.equal(signal.rvolConfirmationStatus, 'DISTRIBUTION_TRAP');
    assert.equal(signal.antiTrapVerdict, 'HIGH_TRAP_RISK');
    assert.ok(signal.trapWarnings.some((w) => /Heavy Selling Distribution/i.test(w)));
  });

  it('Phase 3 Guard 1: Opening Noise (09:25 IST) blocks VERIFIED_SAFE even on clean retest', () => {
    // 09:25 IST on Monday 2026-12-14 -> 03:55 UTC
    const openingTime = new Date('2026-12-14T03:55:00Z');
    const quote: LiveStockQuote = {
      available: true,
      symbol: 'BEL',
      tickerUsed: 'BEL.NS',
      livePrice: 306,
      prevClose: 304,
      changePct: 0.66,
      dayOpen: 304,
      dayHigh: 307,
      dayLow: 299,
      volume: 150_000,
      marketTimeIst: '09:25:00',
      marketState: 'REGULAR',
      lastUpdated: '2026-12-14T03:55:00Z',
      marketTimestampSec: Date.parse('2026-12-14T03:55:00Z') / 1000,
      marketDateIst: '2026-12-14',
      systemDateIst: '2026-12-14',
      isLive: true,
      isStale: false,
      isMarketClosed: false,
      quoteAgeMinutes: 1,
      source: 'Yahoo Finance',
      note: 'Test quote',
    };

    const signal = evaluateLiveCandleEmaSignal({
      symbol: 'BEL',
      companyName: 'Bharat Electronics',
      sector: 'Defence',
      series: 'EQ',
      marketCapCategory: 'LARGE_CAP',
      fundamentalStatus: 'STRONG_PASS',
      isDebtFree: true,
      operatingCashFlowInr: 4000e7,
      avgTurnover20DCr: 30,
      delivPer: 61,
      deliveryCategory: 'A_AND_B',
      avg20dVolume: 1_000_000,
      eodRvol: 1.0,
      eodClose: 304,
      prevClose: 304,
      ema21: 300,
      ema44: 285,
      quote,
      isLiveMarket: true,
      dateOverride: openingTime,
    });

    assert.ok(signal);
    assert.equal(signal.isOpeningNoiseActive, true);
    assert.notEqual(signal.antiTrapVerdict, 'VERIFIED_SAFE', 'Must pause VERIFIED_SAFE during 09:15-09:45 IST');
    assert.equal(signal.antiTrapVerdict, 'WATCH_CONFIRMATION');
    assert.ok(signal.trapWarnings.some((w) => /Opening Noise/i.test(w)));
  });

  it('Phase 3 Guard 2: Flags Earnings Trap Risk (<= 5d) as HIGH_TRAP_RISK & tracks Sector RRG', () => {
    const testDate = new Date('2026-12-14T06:00:00Z'); // 11:30 IST
    const quote: LiveStockQuote = {
      available: true,
      symbol: 'TCS',
      tickerUsed: 'TCS.NS',
      livePrice: 508,
      prevClose: 505,
      changePct: 0.59,
      dayOpen: 505,
      dayHigh: 509,
      dayLow: 499,
      volume: 800_000,
      marketTimeIst: '11:30:00',
      marketState: 'REGULAR',
      lastUpdated: '2026-12-14T06:00:00Z',
      marketTimestampSec: Date.parse('2026-12-14T06:00:00Z') / 1000,
      marketDateIst: '2026-12-14',
      systemDateIst: '2026-12-14',
      isLive: true,
      isStale: false,
      isMarketClosed: false,
      quoteAgeMinutes: 1,
      source: 'Yahoo Finance',
      note: 'Test quote',
    };

    const signal = evaluateLiveCandleEmaSignal({
      symbol: 'TCS',
      companyName: 'Tata Consultancy Services',
      sector: 'IT - Software',
      series: 'EQ',
      marketCapCategory: 'LARGE_CAP',
      fundamentalStatus: 'STRONG_PASS',
      isDebtFree: true,
      operatingCashFlowInr: 45000e7,
      avgTurnover20DCr: 850,
      delivPer: 62,
      deliveryCategory: 'A_AND_B',
      avg20dVolume: 1_000_000,
      eodRvol: 1.0,
      eodClose: 505,
      prevClose: 505,
      ema21: 500,
      ema44: 480,
      quote,
      isLiveMarket: true,
      dateOverride: testDate,
      nextEarningsDate: '2026-12-17', // 3 days away!
      sectorRrgQuadrant: 'LEADING',
      sectorRankDelta: 2,
    });

    assert.ok(signal);
    assert.equal(signal.isEarningsTrapRisk, true);
    assert.equal(signal.upcomingResultDays, 3);
    assert.equal(signal.antiTrapVerdict, 'HIGH_TRAP_RISK');
    assert.equal(signal.sectorRrgQuadrant, 'LEADING');
    assert.equal(signal.sectorRankDelta, 2);
    assert.ok(signal.trapWarnings.some((w) => /Earnings Result in 3d/i.test(w)));
  });

  it('Phase 3 Feature 3: Detects Dual 21+44 EMA Confluence when EMAs converge within 2.2%', () => {
    const testDate = new Date('2026-12-14T06:00:00Z');
    const quote: LiveStockQuote = {
      available: true,
      symbol: 'HAL',
      tickerUsed: 'HAL.NS',
      livePrice: 305,
      prevClose: 303,
      changePct: 0.66,
      dayOpen: 303,
      dayHigh: 306,
      dayLow: 297, // Tested Dual 21 (300) + 44 (296) EMA confluence zone
      volume: 700_000,
      marketTimeIst: '11:30:00',
      marketState: 'REGULAR',
      lastUpdated: '2026-12-14T06:00:00Z',
      marketTimestampSec: Date.parse('2026-12-14T06:00:00Z') / 1000,
      marketDateIst: '2026-12-14',
      systemDateIst: '2026-12-14',
      isLive: true,
      isStale: false,
      isMarketClosed: false,
      quoteAgeMinutes: 1,
      source: 'Yahoo Finance',
      note: 'Test quote',
    };

    const signal = evaluateLiveCandleEmaSignal({
      symbol: 'HAL',
      companyName: 'Hindustan Aeronautics',
      sector: 'Defence',
      series: 'EQ',
      marketCapCategory: 'LARGE_CAP',
      fundamentalStatus: 'STRONG_PASS',
      isDebtFree: true,
      operatingCashFlowInr: 4000e7,
      avgTurnover20DCr: 150,
      delivPer: 60,
      deliveryCategory: 'A_AND_B',
      avg20dVolume: 1_000_000,
      eodRvol: 1.0,
      eodClose: 303,
      prevClose: 303,
      ema21: 300,
      ema44: 296, // 1.35% gap -> Dual EMA Confluence
      quote,
      isLiveMarket: true,
      dateOverride: testDate,
    });

    assert.ok(signal);
    assert.equal(signal.isDualEmaConfluence, true);
    assert.ok(signal.emaConfluenceGapPct !== null && signal.emaConfluenceGapPct <= 2.2);
    assert.match(signal.liveSignalDescription, /Dual 21\+44 EMA Confluence/i);
  });

  it('Sector Tailwind: Correctly marks LEADING/IMPROVING sectors as isBullishSector=true and LAGGING as false', () => {
    const testDate = new Date('2026-12-14T06:00:00Z');
    const quote: LiveStockQuote = {
      available: true,
      symbol: 'BEL',
      tickerUsed: 'BEL.NS',
      livePrice: 306,
      prevClose: 304,
      changePct: 0.66,
      dayOpen: 304,
      dayHigh: 307,
      dayLow: 299,
      volume: 700_000,
      marketTimeIst: '11:30:00',
      marketState: 'REGULAR',
      lastUpdated: '2026-12-14T06:00:00Z',
      marketTimestampSec: Date.parse('2026-12-14T06:00:00Z') / 1000,
      marketDateIst: '2026-12-14',
      systemDateIst: '2026-12-14',
      isLive: true,
      isStale: false,
      isMarketClosed: false,
      quoteAgeMinutes: 1,
      source: 'Yahoo Finance',
      note: 'Test quote',
    };

    const leadingSig = evaluateLiveCandleEmaSignal({
      symbol: 'BEL',
      companyName: 'Bharat Electronics',
      sector: 'Defence',
      series: 'EQ',
      marketCapCategory: 'LARGE_CAP',
      fundamentalStatus: 'STRONG_PASS',
      isDebtFree: true,
      operatingCashFlowInr: 4000e7,
      avgTurnover20DCr: 30,
      delivPer: 61,
      eodClose: 304,
      prevClose: 304,
      ema21: 300,
      ema44: 285,
      quote,
      isLiveMarket: true,
      dateOverride: testDate,
      sectorRegime: 'LEADING',
      sectorRrgQuadrant: 'LEADING',
      sectorRotationScore: 76,
      sectorBreadthPct: 71.5,
      sectorAvgChangePct: 1.45,
      sectorRankCurrent: 1,
    });

    assert.ok(leadingSig);
    assert.equal(leadingSig.isBullishSector, true);
    assert.equal(leadingSig.sectorRegime, 'LEADING');
    assert.equal(leadingSig.sectorRotationScore, 76);

    const laggingSig = evaluateLiveCandleEmaSignal({
      symbol: 'BEL',
      companyName: 'Bharat Electronics',
      sector: 'Media',
      series: 'EQ',
      marketCapCategory: 'LARGE_CAP',
      fundamentalStatus: 'STRONG_PASS',
      isDebtFree: true,
      operatingCashFlowInr: 4000e7,
      avgTurnover20DCr: 30,
      delivPer: 61,
      eodClose: 304,
      prevClose: 304,
      ema21: 300,
      ema44: 285,
      quote,
      isLiveMarket: true,
      dateOverride: testDate,
      sectorRegime: 'LAGGING',
      sectorRrgQuadrant: 'LAGGING',
      sectorRotationScore: 31,
      sectorBreadthPct: 24,
      sectorAvgChangePct: -0.9,
      sectorRankCurrent: 18,
    });

    assert.ok(laggingSig);
    assert.equal(laggingSig.isBullishSector, false);
    assert.equal(laggingSig.sectorRegime, 'LAGGING');
  });
});
