import assert from 'node:assert/strict';
import test from 'node:test';
import { isEodAtLeastAsRecentAsStaleQuote, resolveAutoPaperTradePrice } from './paperTradePrice.ts';

test('fresh Yahoo quote is selected over EOD reference', () => {
  assert.deepEqual(resolveAutoPaperTradePrice({
    quoteAvailable: true,
    quotePrice: 101.25,
    quoteIsStale: false,
    quoteMarketDateIst: '2026-12-08',
    eodPrice: 100,
    eodDate: '2026-12-08',
  }), { price: 101.25, source: 'LIVE_YAHOO' });
});

test('stale same-session quote yields to matching NSE EOD close', () => {
  assert.deepEqual(resolveAutoPaperTradePrice({
    quoteAvailable: true,
    quotePrice: 99,
    quoteIsStale: true,
    quoteMarketDateIst: '2026-12-08',
    eodPrice: 100,
    eodDate: '2026-12-08',
  }), { price: 100, source: 'NSE_EOD' });
});

test('stale quote newer than available EOD is blocked rather than using an older close', () => {
  assert.throws(() => resolveAutoPaperTradePrice({
    quoteAvailable: true,
    quotePrice: 101,
    quoteIsStale: true,
    quoteMarketDateIst: '2026-12-08',
    eodPrice: 100,
    eodDate: '2026-12-05',
  }), /stale Yahoo quote is newer than the available NSE EOD reference/);
});

test('stale quote without a valid EOD reference requires manual price', () => {
  assert.throws(() => resolveAutoPaperTradePrice({
    quoteAvailable: true,
    quotePrice: 101,
    quoteIsStale: true,
    quoteMarketDateIst: '2026-12-08',
    eodPrice: null,
    eodDate: null,
  }), /Yahoo quote is stale and no valid NSE EOD reference/);
});

test('unavailable Yahoo quote uses valid EOD fallback and blocks if both are unavailable', () => {
  assert.deepEqual(resolveAutoPaperTradePrice({
    quoteAvailable: false,
    quotePrice: null,
    quoteIsStale: true,
    quoteMarketDateIst: null,
    eodPrice: 100,
    eodDate: '2026-12-08',
  }), { price: 100, source: 'NSE_EOD' });

  assert.throws(() => resolveAutoPaperTradePrice({
    quoteAvailable: false,
    quotePrice: null,
    quoteIsStale: true,
    quoteMarketDateIst: null,
    eodPrice: 0,
    eodDate: null,
  }), /No valid Yahoo or NSE EOD paper-trade price/);
});

test('MTM comparison prefers EOD for same-date or newer sessions over a stale quote', () => {
  assert.equal(isEodAtLeastAsRecentAsStaleQuote('2026-12-08', '2026-12-08'), true);
  assert.equal(isEodAtLeastAsRecentAsStaleQuote('2026-12-05', '2026-12-08'), true);
  assert.equal(isEodAtLeastAsRecentAsStaleQuote('2026-12-08', '2026-12-05'), false);
  assert.equal(isEodAtLeastAsRecentAsStaleQuote(null, '2026-12-08'), true);
  assert.equal(isEodAtLeastAsRecentAsStaleQuote('2026-12-08', null), false);
});
