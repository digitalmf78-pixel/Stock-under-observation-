import { selectStockDetailInputs } from '../src/utils/stockDetailSelection.ts';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { LiveStockQuote } from '../src/types/trading.ts';
import { resolveStockQuotePresentation } from '../src/utils/liveQuoteDisplay.ts';

function makeQuote(overrides: Partial<LiveStockQuote> = {}): LiveStockQuote {
  return {
    available: true,
    symbol: 'BEL',
    tickerUsed: 'BEL.NS',
    livePrice: 312.5,
    prevClose: 304,
    changePct: 2.8,
    dayHigh: 314,
    dayLow: 305,
    volume: 950000,
    marketTimeIst: '2026-12-07 11:28:00 IST',
    marketState: 'REGULAR',
    lastUpdated: '2026-12-07T05:58:00.000Z',
    marketTimestampSec: Math.floor(Date.parse('2026-12-07T05:58:00.000Z') / 1000),
    marketDateIst: '2026-12-07',
    systemDateIst: '2026-12-07',
    isLive: true,
    isStale: false,
    isMarketClosed: false,
    quoteAgeMinutes: 2,
    staleReason: null,
    source: 'Yahoo Finance',
    note: 'Live NSE quote',
    ...overrides,
  };
}

describe('resolveStockQuotePresentation', () => {
  it('shows Live Quote and uses livePrice during active NSE market hours', () => {
    const activeNow = new Date('2026-12-07T06:00:00.000Z'); // Monday 11:30 IST
    const res = resolveStockQuotePresentation({
      eodClose: 304,
      eodChangePct: 1.33,
      eodDate: '2026-12-04',
      liveQuote: makeQuote(),
      lastCheckedIso: activeNow.toISOString(),
      now: activeNow,
    });

    assert.equal(res.status, 'LIVE_QUOTE');
    assert.equal(res.badgeLabel, 'Live Quote');
    assert.equal(res.displayPrice, 312.5);
    assert.equal(res.livePriceForActionPlan, 312.5);
    assert.equal(res.isUsingLivePrice, true);
    assert.equal(res.displayChangePct, 2.8);
    assert.match(res.timestampLabel, /11:28 IST/);
  });

  it('falls back to EOD Bhavcopy cleanly when market is closed (weekend / post-close)', () => {
    const weekendNow = new Date('2026-12-06T06:00:00.000Z'); // Sunday 11:30 IST
    const res = resolveStockQuotePresentation({
      eodClose: 304,
      eodChangePct: 1.33,
      eodDate: '2026-12-04',
      liveQuote: makeQuote({
        livePrice: 306,
        marketState: 'CLOSED',
        marketDateIst: '2026-12-04',
        lastUpdated: '2026-12-04T10:00:00.000Z',
        marketTimestampSec: Math.floor(Date.parse('2026-12-04T10:00:00.000Z') / 1000),
      }),
      lastCheckedIso: weekendNow.toISOString(),
      now: weekendNow,
    });

    assert.equal(res.status, 'EOD_BHAVCOPY');
    assert.equal(res.badgeLabel, 'EOD Bhavcopy');
    assert.equal(res.displayPrice, 304);
    assert.equal(res.livePriceForActionPlan, null);
    assert.equal(res.isUsingLivePrice, false);
    assert.match(res.timestampLabel, /Market Closed/);
  });

  it('shows Quote Unavailable and falls back to EOD Bhavcopy when quote fetch fails or returns unavailable', () => {
    const now = new Date('2026-12-07T06:00:00.000Z');
    const failed = resolveStockQuotePresentation({
      eodClose: 304,
      eodChangePct: 1.33,
      eodDate: '2026-12-04',
      liveQuote: null,
      liveQuoteError: 'Quote unavailable (HTTP 503)',
      lastCheckedIso: now.toISOString(),
      now,
    });

    assert.equal(failed.status, 'QUOTE_UNAVAILABLE');
    assert.equal(failed.badgeLabel, 'Quote Unavailable');
    assert.equal(failed.displayPrice, 304);
    assert.equal(failed.livePriceForActionPlan, null);
    assert.equal(failed.isUsingLivePrice, false);
    assert.match(failed.timestampLabel, /Checked 11:30 IST/);

    const unavailablePayload = resolveStockQuotePresentation({
      eodClose: 304,
      eodChangePct: 1.33,
      eodDate: '2026-12-04',
      liveQuote: makeQuote({
        available: false,
        livePrice: null,
        staleReason: 'Quote unreachable',
      }),
      lastCheckedIso: now.toISOString(),
      now,
    });

    assert.equal(unavailablePayload.status, 'QUOTE_UNAVAILABLE');
    assert.equal(unavailablePayload.displayPrice, 304);
    assert.equal(unavailablePayload.livePriceForActionPlan, null);
  });
});


it('keeps the selected detail and quote paired during either response order', () => {
  const bel = { summary: { symbol: 'BEL', closePrice: 304 } };
  const kims = { summary: { symbol: 'KIMS', closePrice: 800 } };
  const belQuote = makeQuote();
  const kimsQuote = makeQuote({ symbol: 'KIMS', livePrice: 815 });
  const now = new Date('2026-12-07T06:00:00Z');

  function priceForSelection(detail: typeof bel, quote: LiveStockQuote) {
    const current = selectStockDetailInputs(' kims ', detail, quote);
    if (!current.data) return null;
    const price = resolveStockQuotePresentation({
      eodClose: current.data.summary.closePrice, eodDate: '2026-12-04', eodChangePct: null,
      liveQuote: current.liveQuote, now,
    });
    return [current.data.summary.symbol, price.displayPrice, price.livePriceForActionPlan];
  }

  assert.equal(priceForSelection(bel, belQuote), null);
  assert.equal(priceForSelection(bel, kimsQuote), null);
  assert.deepEqual(priceForSelection(kims, belQuote), ['KIMS', 800, null]);
  assert.deepEqual(priceForSelection(kims, kimsQuote), ['KIMS', 815, 815]);
  assert.equal(selectStockDetailInputs('', bel, belQuote).data, null);
});
