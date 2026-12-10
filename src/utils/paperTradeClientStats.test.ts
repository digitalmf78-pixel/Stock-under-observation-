import assert from 'node:assert/strict';
import test from 'node:test';
import type { PaperTradeMarked } from '../types/trading.ts';
import { isPositiveRealizedPaperPnl, summarizeTodayPaperPnl } from './paperTradeClientStats.ts';

function makeMarked(overrides: Partial<PaperTradeMarked> = {}): PaperTradeMarked {
  return {
    id: 'trade-1',
    symbol: 'TEST',
    sector: 'Test Sector',
    strategyTag: 'Manual',
    status: 'OPEN',
    quantity: 10,
    entryDate: '2026-12-01',
    entryPrice: 100,
    entryPriceSource: 'NSE_EOD',
    stopLoss: 90,
    targetPrice: 120,
    exitDate: null,
    exitPrice: null,
    exitPriceSource: null,
    realizedPnlInr: null,
    realizedPnlPct: null,
    rMultiple: null,
    notes: '',
    setupMetadata: null,
    createdAtUtc: '2026-12-01T10:00:00.000Z',
    closedAtUtc: null,
    currentPrice: 115,
    currentPriceSource: 'NSE_EOD',
    currentPriceIsStale: false,
    currentPriceIsLive: false,
    currentPriceIsMarketClosed: true,
    unrealizedPnlInr: 150,
    unrealizedPnlPct: 15,
    ...overrides,
  };
}

test("Today's headline P&L and ROI use only trades realized today; open MTM remains separate", () => {
  const summary = summarizeTodayPaperPnl([
    makeMarked({
      id: 'closed-today',
      status: 'CLOSED',
      exitDate: '2026-12-08',
      exitPrice: 105,
      exitPriceSource: 'MANUAL',
      realizedPnlInr: 50,
      realizedPnlPct: 5,
      rMultiple: 0.5,
      closedAtUtc: '2026-12-08T10:00:00.000Z',
    }),
  ], [makeMarked({ id: 'open-position' })], true);

  assert.equal(summary.realizedPnlInr, 50);
  assert.equal(summary.realizedRoiPct, 5);
  assert.equal(summary.openMtmInr, 150);
  assert.equal(summary.realizedTradeCount, 1);
  assert.equal(summary.openTradeCount, 1);
  assert.equal(summary.hasRealizedData, true);
});

test("Open-position MTM is not included in today's realized headline when no trade closed today", () => {
  const summary = summarizeTodayPaperPnl([], [makeMarked()], true);
  assert.equal(summary.realizedPnlInr, 0);
  assert.equal(summary.realizedRoiPct, null);
  assert.equal(summary.openMtmInr, 150);
  assert.equal(summary.hasRealizedData, false);
});

test('incomplete realized facts or open MTM evidence remain unavailable rather than defaulting to zero', () => {
  const summary = summarizeTodayPaperPnl([
    makeMarked({
      status: 'CLOSED',
      realizedPnlInr: null,
      exitDate: '2026-12-08',
      exitPrice: 105,
      exitPriceSource: 'MANUAL',
      closedAtUtc: '2026-12-08T10:00:00.000Z',
    }),
  ], [makeMarked({ unrealizedPnlInr: null })], false);

  assert.equal(summary.realizedPnlInr, null);
  assert.equal(summary.realizedRoiPct, null);
  assert.equal(summary.openMtmInr, null);
  assert.equal(summary.hasRealizedData, false);
});


test('breakeven realized P&L is not classified as a win', () => {
  assert.equal(isPositiveRealizedPaperPnl(0), false);
  assert.equal(isPositiveRealizedPaperPnl(null), false);
  assert.equal(isPositiveRealizedPaperPnl(-0.01), false);
  assert.equal(isPositiveRealizedPaperPnl(0.01), true);
});
