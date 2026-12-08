import assert from 'node:assert/strict';
import test from 'node:test';
import type { PaperTrade } from '../types/trading.ts';
import { buildFallbackPortfolioFromTrades } from './paperTradeClient.ts';

function makeTrade(overrides: Partial<PaperTrade>): PaperTrade {
  return {
    id: 'trade-id',
    symbol: 'TEST',
    sector: 'Test Sector',
    strategyTag: 'Manual',
    status: 'OPEN',
    quantity: 10,
    entryDate: '2026-12-01',
    entryPrice: 100,
    entryPriceSource: 'MANUAL',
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
    ...overrides,
  };
}

test('fallback portfolio marks open MTM unavailable instead of assuming entry price and zero P&L', () => {
  const portfolio = buildFallbackPortfolioFromTrades([makeTrade({})]);
  const open = portfolio.trades[0];

  assert.equal(open.status, 'OPEN');
  assert.equal(open.currentPrice, null);
  assert.equal(open.currentPriceSource, 'DATA NOT AVAILABLE');
  assert.equal(open.unrealizedPnlInr, null);
  assert.equal(open.unrealizedPnlPct, null);
  assert.equal(portfolio.stats.totalUnrealizedPnlInr, 0);
  assert.equal(portfolio.stats.totalRoiPct, null);
  assert.equal(portfolio.stats.openMtmComplete, false);
});
 
test('fallback portfolio preserves MANUAL exit-price provenance for closed trades', () => {
  const closed = makeTrade({
    id: 'closed-trade',
    status: 'CLOSED',
    exitDate: '2026-12-05',
    exitPrice: 110,
    exitPriceSource: 'MANUAL',
    realizedPnlInr: 100,
    realizedPnlPct: 10,
    rMultiple: 1,
    closedAtUtc: '2026-12-05T10:00:00.000Z',
  });
  const portfolio = buildFallbackPortfolioFromTrades([closed]);
  const marked = portfolio.trades[0];

  assert.equal(marked.currentPrice, 110);
  assert.equal(marked.currentPriceSource, 'MANUAL');
  assert.equal(marked.unrealizedPnlInr, null);
  assert.equal(portfolio.stats.totalRealizedPnlInr, 100);
});
