import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { LiveStockQuote } from '../src/types/trading.ts';
import { BhavcopyCandlestickChart } from '../src/components/BhavcopyCandlestickChart.tsx';
import {
  buildBhavcopyCandlestickDataset,
  deliveryPlotSegments,
  mergeLiveProvisionalCandle,
  type HistoryBarWithIndicators,
} from '../src/utils/bhavcopyChartData.ts';
import { getLastNseTradingSessionDate } from '../src/utils/quoteFreshness.ts';
import { IndianStockDataService } from '../server/services/indianStockDataService.ts';

function makeEodBar(overrides: Partial<HistoryBarWithIndicators> = {}): HistoryBarWithIndicators {
  return {
    symbol: 'BEL',
    series: 'EQ',
    date: '2026-12-10',
    open: 300,
    high: 306,
    low: 298,
    close: 304,
    prevClose: 300,
    avgPrice: 302,
    volume: 1200000,
    trades: 15000,
    delivQty: 780000,
    delivPer: 65,
    turnoverLacs: 3648,
    sma20: 298,
    ema20: 299,
    ema21: 300,
    ema44: 292,
    ema50: 289,
    rvol: 1.4,
    rsi14: 61,
    ...overrides,
  };
}

function makeLiveQuote(overrides: Partial<LiveStockQuote> = {}): LiveStockQuote {
  return {
    available: true,
    symbol: 'BEL',
    tickerUsed: 'BEL.NS',
    livePrice: 312.5,
    prevClose: 304,
    changePct: 2.8,
    dayOpen: 305.5,
    dayHigh: 314.0,
    dayLow: 304.8,
    volume: 1450000,
    marketTimeIst: '2026-12-11 11:45:00 IST',
    marketState: 'REGULAR',
    lastUpdated: '2026-12-11T06:15:00.000Z',
    marketTimestampSec: Math.floor(Date.parse('2026-12-11T06:15:00.000Z') / 1000),
    marketDateIst: '2026-12-11',
    systemDateIst: '2026-12-11',
    isLive: true,
    isStale: false,
    isMarketClosed: false,
    quoteAgeMinutes: 0.5,
    staleReason: null,
    source: 'nse-bse-api:NSE',
    note: 'Live / Intraday Reference Quote',
    ...overrides,
  };
}

describe('Live Provisional Today Candle pipeline', () => {
  it('appends a valid provisional today candle when quoteDate > lastEodDate without mutating EOD history', () => {
    const eodHistory: HistoryBarWithIndicators[] = [
      makeEodBar({ date: '2026-12-09', close: 300, ema20: 298.5, ema21: 299.6, ema44: 291.4, ema50: 288.4 }),
      makeEodBar({ date: '2026-12-10', close: 304, ema20: 299, ema21: 300, ema44: 292, ema50: 289 }),
    ];
    const snapshotBefore = JSON.stringify(eodHistory);
    const liveQuote = makeLiveQuote();

    // 2026-12-11 is a Friday (active NSE session)
    const now = new Date('2026-12-11T06:16:00.000Z');
    const merged = mergeLiveProvisionalCandle(eodHistory, liveQuote, { now });

    // Input EOD history must never be mutated
    assert.equal(JSON.stringify(eodHistory), snapshotBefore);
    assert.equal(eodHistory.length, 2);

    assert.ok(merged.provisionalBar !== null);
    assert.equal(merged.history.length, 3);
    assert.equal(merged.provisionalBar.date, '2026-12-11');
    assert.equal(merged.provisionalBar.open, 305.5);
    assert.equal(merged.provisionalBar.high, 314.0);
    assert.equal(merged.provisionalBar.low, 304.8);
    assert.equal(merged.provisionalBar.close, 312.5);
    assert.equal(merged.provisionalBar.volume, 1450000);
    assert.equal(merged.provisionalBar.delivPer, null);
    assert.equal(merged.provisionalBar.isLiveProvisional, true);

    // Live-updated EMAs from last EOD bar
    const expectedEma21 = Number(((312.5 - 300) * (2 / 22) + 300).toFixed(4));
    const expectedEma44 = Number(((312.5 - 292) * (2 / 45) + 292).toFixed(4));
    assert.equal(merged.provisionalBar.ema21, expectedEma21);
    assert.equal(merged.provisionalBar.ema44, expectedEma44);

    const dataset = buildBhavcopyCandlestickDataset(merged.history);
    assert.equal(dataset.candles.length, 3);
    assert.equal(dataset.latestMeta?.time, '2026-12-11');
    assert.equal(dataset.latestMeta?.isLiveProvisional, true);
    assert.equal(dataset.latestMeta?.delivPer, null);
    assert.equal(dataset.latestMeta?.ema21, expectedEma21);
    assert.equal(dataset.latestMeta?.ema44, expectedEma44);
  });

  it('uses the selected EOD row’s reported previous close, including on the first visible candle', () => {
    const result = buildBhavcopyCandlestickDataset([
      makeEodBar({ date: '2026-12-08', close: 300, prevClose: 250 }),
      makeEodBar({ date: '2026-12-10', close: 304, prevClose: 320 }),
      makeEodBar({ date: '2026-12-11', prevClose: null }),
    ]);
    assert.equal(result.metaByTime['2026-12-08'].changePct, 20);
    assert.equal(result.metaByTime['2026-12-10'].changePct, -5);
    assert.equal(result.metaByTime['2026-12-11'].changePct, null);
  });

  it('keeps fresh live OHLC while withholding averages across a missing EOD session', () => {
    const now = new Date('2026-12-11T06:16:00Z');
    const bars: HistoryBarWithIndicators[] = [];
    let date = '2026-12-09';
    for (let i = 0; i < 55; i++) {
      bars.push(makeEodBar({ date, ema20: null, ema50: null }));
      date = getLastNseTradingSessionDate(date);
    }
    const merged = mergeLiveProvisionalCandle(bars, makeLiveQuote({ prevClose: 312.5 }), { now });
    assert.equal(merged.provisionalBar?.sma20, null);
    const meta = buildBhavcopyCandlestickDataset(merged.history).latestMeta;
    assert.equal(meta?.close, 312.5);
    assert.equal(meta.changePct, 0);
    for (const key of ['ema20', 'ema21', 'ema44', 'ema50'] as const) assert.equal(meta[key], null);
    const missing = mergeLiveProvisionalCandle(bars, makeLiveQuote({ prevClose: null }), { now });
    assert.equal(missing.provisionalBar?.prevClose, null);
  });

  it('uses the preceding trading session across a weekend when a quote omits previous close', () => {
    const quote = makeLiveQuote({ prevClose: null, marketDateIst: '2026-12-14',
      marketTimeIst: '2026-12-14 11:45:00 IST', lastUpdated: '2026-12-14T06:15:00Z',
      marketTimestampSec: Date.parse('2026-12-14T06:15:00Z') / 1000 });
    const result = mergeLiveProvisionalCandle([makeEodBar({ date: '2026-12-11' })], quote,
      { now: new Date('2026-12-14T06:16:00Z') });
    assert.equal(result.provisionalBar?.prevClose, 304);
    assert.equal(result.provisionalBar?.ema44, Number((292 + (312.5 - 292) * 2 / 45).toFixed(4)));
  });

  it('automatically supersedes provisional candle once official EOD Bhavcopy for quoteDate arrives', () => {
    const eodWithToday: HistoryBarWithIndicators[] = [
      makeEodBar({ date: '2026-12-10', close: 304, delivPer: 65 }),
      makeEodBar({ date: '2026-12-11', open: 305.5, high: 315, low: 304.8, close: 314.2, delivPer: 68.4 }),
    ];
    const liveQuote = makeLiveQuote({
      marketDateIst: '2026-12-11',
      systemDateIst: '2026-12-11',
      livePrice: 312.5,
    });
    const now = new Date('2026-12-11T12:30:00.000Z');
    const merged = mergeLiveProvisionalCandle(eodWithToday, liveQuote, { now });

    assert.equal(merged.provisionalBar, null);
    assert.equal(merged.history.length, 2);

    const dataset = buildBhavcopyCandlestickDataset(merged.history);
    assert.equal(dataset.candles.length, 2);
    assert.equal(dataset.latestMeta?.time, '2026-12-11');
    assert.equal(dataset.latestMeta?.close, 314.2);
    assert.equal(dataset.latestMeta?.delivPer, 68.4);
    assert.equal(dataset.latestMeta?.isLiveProvisional, false);

    // Even if both an official EOD bar and a provisional bar for the same date exist, official wins
    const colliding = buildBhavcopyCandlestickDataset([
      makeEodBar({ date: '2026-12-10' }),
      makeEodBar({ date: '2026-12-11', high: 316, close: 314.2, delivPer: 68.4 }),
      makeEodBar({ date: '2026-12-11', high: 316, close: 310.0, delivPer: null, isLiveProvisional: true }),
    ]);
    assert.equal(colliding.candles.length, 2);
    assert.equal(colliding.latestMeta?.close, 314.2);
    assert.equal(colliding.latestMeta?.delivPer, 68.4);
    assert.equal(colliding.latestMeta?.isLiveProvisional, false);
  });

  it('fails closed on weekend, NSE holiday, stale quote, stale date, or invalid OHLC (zero fake candles)', () => {
    const eodHistory = [makeEodBar({ date: '2026-12-10' })];

    // 1. Weekend (2026-12-12 is Saturday)
    const saturday = new Date('2026-12-12T06:00:00.000Z');
    const weekendRes = mergeLiveProvisionalCandle(
      eodHistory,
      makeLiveQuote({ marketDateIst: '2026-12-12', systemDateIst: '2026-12-12' }),
      { now: saturday }
    );
    assert.equal(weekendRes.provisionalBar, null);
    assert.equal(weekendRes.history.length, 1);

    // 2. NSE Holiday (2026-10-02 Gandhi Jayanti)
    const holidayNow = new Date('2026-10-02T06:00:00.000Z');
    const holidayRes = mergeLiveProvisionalCandle(
      [makeEodBar({ date: '2026-10-01' })],
      makeLiveQuote({
        marketDateIst: '2026-10-02',
        systemDateIst: '2026-10-02',
        lastUpdated: '2026-10-02T06:00:00.000Z',
      }),
      { now: holidayNow }
    );
    assert.equal(holidayRes.provisionalBar, null);

    // 3. Stale quote flag
    const fridayNow = new Date('2026-12-11T06:16:00.000Z');
    const staleFlagRes = mergeLiveProvisionalCandle(
      eodHistory,
      makeLiveQuote({ isStale: true }),
      { now: fridayNow }
    );
    assert.equal(staleFlagRes.provisionalBar, null);

    // 4. Quote date older than today
    const oldQuoteRes = mergeLiveProvisionalCandle(
      eodHistory,
      makeLiveQuote({ marketDateIst: '2026-12-10', systemDateIst: '2026-12-11' }),
      { now: fridayNow }
    );
    assert.equal(oldQuoteRes.provisionalBar, null);

    // 5. Missing dayOpen or invalid zero price or inverted high < low
    const missingOpenRes = mergeLiveProvisionalCandle(
      eodHistory,
      makeLiveQuote({ dayOpen: null }),
      { now: fridayNow }
    );
    assert.equal(missingOpenRes.provisionalBar, null);

    const zeroLtpRes = mergeLiveProvisionalCandle(
      eodHistory,
      makeLiveQuote({ livePrice: 0 }),
      { now: fridayNow }
    );
    assert.equal(zeroLtpRes.provisionalBar, null);

    const invertedRangeRes = mergeLiveProvisionalCandle(
      eodHistory,
      makeLiveQuote({ dayHigh: 300, dayLow: 310 }),
      { now: fridayNow }
    );
    assert.equal(invertedRangeRes.provisionalBar, null);
  });

  it('renders live provisional badge, Deliv %: Live Pending readout, and Refresh Live Candle button on BhavcopyCandlestickChart', () => {
    const eodHistory: HistoryBarWithIndicators[] = [
      makeEodBar({ date: '2026-12-09', close: 300 }),
      makeEodBar({ date: '2026-12-10', close: 304, delivPer: 59.99 }),
    ];
    const now = new Date('2026-12-11T06:16:00.000Z');
    const merged = mergeLiveProvisionalCandle(eodHistory, makeLiveQuote(), { now });

    const html = renderToStaticMarkup(
      React.createElement(BhavcopyCandlestickChart, {
        symbol: 'BEL',
        history: merged.history,
        levels: {
          buyZoneLow: 300,
          buyZoneHigh: 307.5,
          stopLoss: 290,
          target1: 325,
          target2: 339,
        },
        onRefreshLiveCandle: () => {},
      })
    );

    assert.ok(html.includes('LIVE SESSION CANDLE (Provisional • EOD Delivery Pending)'));
    assert.ok(html.includes('Deliv %: Live Pending'));
    assert.ok(html.includes('Refresh Live Candle'));
    assert.ok(html.includes('2026-12-11'));

    // When only EOD bars exist (provisional superseded), badge and Live Pending text do not appear
    const eodOnlyHtml = renderToStaticMarkup(
      React.createElement(BhavcopyCandlestickChart, {
        symbol: 'BEL',
        history: eodHistory,
        levels: { buyZoneLow: 300, buyZoneHigh: 307.5, stopLoss: 290 },
      })
    );
    assert.ok(!eodOnlyHtml.includes('LIVE SESSION CANDLE'));
    assert.ok(!eodOnlyHtml.includes('Deliv %: Live Pending'));
    assert.ok(eodOnlyHtml.includes('Deliv 59.99%'));
  });

  it('prefers NSE trade_info securityWiseDP.quantityTraded for live intraday volume when available', async () => {
    const service = new IndianStockDataService({
      screenerClient: {
        async getCompany() {
          throw new Error('unused');
        },
      },
      nseClient: {
        async quote({ section }) {
          if (section === 'trade_info') {
            return {
              securityWiseDP: { quantityTraded: 2850000 },
            };
          }
          return {
            metadata: { lastUpdateTime: '11-Dec-2026 11:45:00' },
            priceInfo: {
              lastPrice: 312.5,
              open: 305.5,
              previousClose: 304,
              intraDayHighLow: { max: 314, min: 304.8 },
            },
            preOpenMarket: { totalTradedVolume: 45000 },
          };
        },
        async equityQuote() {
          throw new Error('unused');
        },
        async fetch_equity_historical_data() {
          return [];
        },
      },
      bseClient: {
        async getScripCode() {
          return '500049';
        },
        async quote() {
          return {};
        },
      },
    });

    const quote = await service.getLiveQuote('BEL', {
      now: new Date('2026-12-11T06:16:00.000Z'),
    });
    assert.equal(quote.ok, true);
    assert.equal(quote.data?.volume, 2850000);
    assert.equal(quote.data?.open, 305.5);
    assert.equal(quote.data?.high, 314);
    assert.equal(quote.data?.low, 304.8);
    assert.equal(quote.data?.lastPrice, 312.5);
  });
});

describe('Chart session integrity', () => {
  const now = new Date('2026-12-11T06:16:00Z');
  const history = [makeEodBar({date:'2026-12-09'}), makeEodBar({rsi14: 62.21})];
  it('rejects mismatched symbols and invalid OHLC instead of widening ranges', () => {
    for (const patch of [{symbol:'OTHER'}, {dayHigh:310}, {dayLow:306}, {dayOpen:315}, {livePrice:300}]) {
      assert.equal(mergeLiveProvisionalCandle(history, makeLiveQuote(patch), {now}).provisionalBar, null);
    }
  });
  it('rechecks cached quote age and timestamp rather than trusting stale fetch-time metadata', () => {
    const quote = makeLiveQuote();
    assert.ok(mergeLiveProvisionalCandle(history, quote, { now }).provisionalBar);
    for (const later of [
      new Date('2026-12-11T06:45:00Z'), // quote now 30 minutes old
      new Date('2026-12-11T12:00:00Z'), // morning quote frozen after close
      new Date('2026-12-14T06:16:00Z'), // next session, cached systemDateIst still Friday
    ]) {
      assert.equal(mergeLiveProvisionalCandle(history, quote, { now: later }).provisionalBar, null);
    }
    assert.equal(mergeLiveProvisionalCandle(history, makeLiveQuote({ isStale: undefined }), { now }).provisionalBar, null);
    assert.equal(mergeLiveProvisionalCandle(history, makeLiveQuote({
      marketTimestampSec: Date.parse('2026-12-10T06:15:00Z') / 1000,
    }), { now }).provisionalBar, null);
    assert.equal(mergeLiveProvisionalCandle(history, makeLiveQuote({
      marketTimestampSec: null, lastUpdated: null, marketTimeIst: undefined,
    }), { now }).provisionalBar, null);
    const closeTime = new Date('2026-12-11T10:00:00Z');
    const closing = makeLiveQuote({
      marketTimestampSec: closeTime.getTime() / 1000, lastUpdated: closeTime.toISOString(),
      marketTimeIst: '2026-12-11 15:30:00 IST', marketState: 'CLOSED',
      isLive: false, isMarketClosed: true,
    });
    assert.ok(mergeLiveProvisionalCandle(history, closing, { now: new Date('2026-12-11T12:00:00Z') }).provisionalBar);
  });

  it('does not highlight impossible delivery percentages or display provisional turnover as official', () => {
    const invalid = buildBhavcopyCandlestickDataset([makeEodBar({ delivPer: 101 })]);
    const ordinary = buildBhavcopyCandlestickDataset([makeEodBar({ delivPer: 59 })]);
    const exact = buildBhavcopyCandlestickDataset([makeEodBar({ delivPer: 60 })]);
    assert.equal(invalid.latestMeta?.delivPer, null);
    assert.equal(invalid.volume[0].color, ordinary.volume[0].color);
    assert.notEqual(exact.volume[0].color, ordinary.volume[0].color);
    const provisional = buildBhavcopyCandlestickDataset([
      makeEodBar({ date: '2026-12-11', isLiveProvisional: true, turnoverLacs: 999 }),
    ]);
    assert.equal(provisional.latestMeta?.turnoverLacs, null);
  });

  it('replaces provisional data, never invents turnover, and clears a stale quote', () => {
    const first = mergeLiveProvisionalCandle(history, makeLiveQuote(), {now});
    const next = mergeLiveProvisionalCandle(first.history, makeLiveQuote({livePrice:313}), {now});
    assert.equal(next.history.length, 3);
    assert.equal(next.provisionalBar?.turnoverLacs, null);
    assert.equal(buildBhavcopyCandlestickDataset(next.history).latestMeta?.rsi14, null);
    assert.deepEqual(mergeLiveProvisionalCandle(next.history, null, {now}).history, history);
  });
  it('preserves EOD RSI boundaries and renders support, resistance and full volume', () => {
    for (const rsi14 of [0,100,-1,101,NaN]) {
      const m = buildBhavcopyCandlestickDataset([makeEodBar({rsi14})]).latestMeta;
      assert.equal(m?.rsi14, rsi14 >= 0 && rsi14 <= 100 ? rsi14 : null);
    }
    const html = renderToStaticMarkup(React.createElement(BhavcopyCandlestickChart,{
      symbol:'BEL', history, levels:{buyZoneLow:300,buyZoneHigh:304,stopLoss:290,target1:315,target2:325},
      support:299.75, resistance:310.5,
    }));
    for (const label of ['RSI14 62.21','EOD S1 ₹299.75','EOD R1 ₹310.50','12,00,000 shares','₹290.00','₹315.00','₹325.00']) {
      assert.ok(html.includes(label), label);
    }
  });
});

describe('Delivery and RVOL chart readout', () => {
  it('does not interpolate across missing delivery or drop a real zero', () => {
    const parts = deliveryPlotSegments([0,59.99,null,61,NaN,101,65].map(delivPer => ({delivPer})));
    assert.deepEqual(parts, [[{index:0,value:0},{index:1,value:59.99}],[{index:3,value:61}],[{index:6,value:65}]]);
  });
  it('uses the selected session and never carries EOD RVOL onto a provisional candle', () => {
    const bars = [makeEodBar({ rvol: 1.54 }),makeEodBar({date:'2026-12-11',rvol:1.54,isLiveProvisional:true})];
    const data = buildBhavcopyCandlestickDataset(bars);
    assert.equal(data.metaByTime['2026-12-10'].rvol,1.54);
    assert.equal(data.latestMeta?.rvol,null);
  });
});
