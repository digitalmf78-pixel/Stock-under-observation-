import assert from 'node:assert/strict';
import test from 'node:test';
import type { PaperPortfolioSummary, PaperTrade } from '../types/trading.ts';
import { buildFallbackPortfolioFromTrades, sanitizePaperTradeVaultRecord, mergePortfolioIntoVault } from './paperTradeClient.ts';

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
  assert.equal(portfolio.stats.profitFactor, null);
  assert.equal(portfolio.stats.profitFactorIsInfinite, true);
});

test('browser vault sanitizer preserves valid trade facts without inventing defaults', () => {
  const valid = sanitizePaperTradeVaultRecord(makeTrade({}));
  assert.ok(valid);
  assert.equal(valid.quantity, 10);
  assert.equal(valid.entryPrice, 100);
  assert.equal(valid.entryDate, '2026-12-01');
  assert.equal(valid.createdAtUtc, '2026-12-01T10:00:00.000Z');

  assert.equal(sanitizePaperTradeVaultRecord(makeTrade({ quantity: 1.5 })), null);
  assert.equal(sanitizePaperTradeVaultRecord(makeTrade({ entryPrice: 0 })), null);
  assert.equal(sanitizePaperTradeVaultRecord(makeTrade({ entryDate: 'not-a-date' })), null);
  assert.equal(sanitizePaperTradeVaultRecord(makeTrade({ createdAtUtc: '' })), null);
  assert.equal(sanitizePaperTradeVaultRecord(makeTrade({ createdAtUtc: '2026-02-30T10:00:00.000Z' })), null);
  assert.equal(sanitizePaperTradeVaultRecord(makeTrade({ createdAtUtc: '2026-12-01T25:00:00.000Z' })), null);
  assert.equal(sanitizePaperTradeVaultRecord(makeTrade({ entryPriceSource: undefined })), null);
  assert.equal(sanitizePaperTradeVaultRecord(makeTrade({ stopLoss: 100 })), null);
});

test('browser vault sanitizer rejects closed trades without complete valid exit facts', () => {
  assert.equal(sanitizePaperTradeVaultRecord(makeTrade({
    status: 'CLOSED',
    exitPrice: null,
    exitDate: null,
    exitPriceSource: null,
    closedAtUtc: null,
  })), null);

  const validClosed = sanitizePaperTradeVaultRecord(makeTrade({
    status: 'CLOSED',
    exitDate: '2026-12-05',
    exitPrice: 110,
    exitPriceSource: 'MANUAL',
    realizedPnlInr: 9999,
    realizedPnlPct: 999,
    rMultiple: 99,
    closedAtUtc: '2026-12-05T10:00:00.000Z',
  }));
  assert.ok(validClosed);
  assert.equal(validClosed.exitPrice, 110);
  assert.equal(validClosed.exitPriceSource, 'MANUAL');
  assert.equal(validClosed.exitDate, '2026-12-05');
  assert.equal(sanitizePaperTradeVaultRecord(makeTrade({ ...validClosed, exitDate: '2026-11-30' })), null);
  assert.equal(sanitizePaperTradeVaultRecord(makeTrade({ ...validClosed, closedAtUtc: '2026-11-30T09:00:00.000Z' })), null);
  assert.equal(validClosed.grossPnlInr, 100);
  assert.equal(validClosed.totalChargesInr, 2.33);
  assert.equal(validClosed.netPnlInr, 97.67);
  assert.equal(validClosed.realizedPnlInr, 97.67);
  assert.equal(validClosed.realizedPnlPct, 9.77);
  assert.equal(validClosed.rMultiple, 0.98);
});

test('PTS-05: localStorage vault write failure is observable and throws when setItem fails', () => {
  const origWindow = (global as any).window;
  const mockStorage = { setItem: () => { throw new Error('QuotaExceededError'); } };
  (global as any).window = { localStorage: mockStorage };
  try {
    assert.throws(
      () => mergePortfolioIntoVault([makeTrade({ id: 'quota-test' })]),
      /LocalStorage vault write failed/
    );
  } finally {
    (global as any).window = origWindow;
  }
});


function makePortfolio(trade: PaperTrade): PaperPortfolioSummary {
  return { trades: [trade] } as unknown as PaperPortfolioSummary;
}

function installFailedVaultAndServerResponse(body: unknown): {
  getRequestCount: () => number;
  restore: () => void;
} {
  const originalFetch = globalThis.fetch;
  const originalWindow = (globalThis as any).window;
  let requestCount = 0;
  globalThis.fetch = (async () => {
    requestCount += 1;
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
  (globalThis as any).window = {
    localStorage: {
      getItem: () => null,
      setItem: () => { throw new Error('QuotaExceededError'); },
    },
    dispatchEvent: () => true,
  };
  return {
    getRequestCount: () => requestCount,
    restore: () => {
      globalThis.fetch = originalFetch;
      (globalThis as any).window = originalWindow;
    },
  };
}

test('PTS-08 BUY: server success remains authoritative when local vault write fails; no POST retry', async () => {
  const trade = makeTrade({ id: 'pts08-buy' });
  const mock = installFailedVaultAndServerResponse({ trade, portfolio: makePortfolio(trade) });
  try {
    const result = await (await import('./paperTradeClient.ts')).executePaperBuy({ symbol: 'TEST' });
    assert.equal(result.trade.id, 'pts08-buy');
    assert.equal(result.portfolio.trades[0].id, 'pts08-buy');
    assert.match(result.localBackupError || '', /LocalStorage vault write failed/);
    assert.equal(mock.getRequestCount(), 1);
  } finally {
    mock.restore();
  }
});

test('PTS-08 SELL: server CLOSED trade and metrics remain authoritative when local vault write fails; no POST retry', async () => {
  const trade = makeTrade({
    id: 'pts08-sell',
    status: 'CLOSED',
    exitDate: '2026-12-05',
    exitPrice: 110,
    exitPriceSource: 'MANUAL',
    closedAtUtc: '2026-12-05T10:00:00.000Z',
  });
  const mock = installFailedVaultAndServerResponse({ trade, portfolio: makePortfolio(trade) });
  try {
    const result = await (await import('./paperTradeClient.ts')).executePaperSell('pts08-sell');
    assert.equal(result.trade.id, 'pts08-sell');
    assert.equal(result.trade.status, 'CLOSED');
    assert.equal(result.portfolio.trades[0].id, 'pts08-sell');
    assert.match(result.localBackupError || '', /LocalStorage vault write failed/);
    assert.equal(mock.getRequestCount(), 1);
  } finally {
    mock.restore();
  }
});

test('PTS-08 sync: server portfolio is returned when local vault backup write fails', async () => {
  const trade = makeTrade({ id: 'pts08-sync' });
  const mock = installFailedVaultAndServerResponse({
    portfolio: makePortfolio(trade),
    restoredCount: 0,
  });
  try {
    const result = await (await import('./paperTradeClient.ts')).syncAndLoadPaperPortfolio({ forceSync: true });
    assert.equal(result.portfolio.trades[0].id, 'pts08-sync');
    assert.match(result.localBackupError || '', /LocalStorage vault write failed/);
    assert.equal(mock.getRequestCount(), 1);
  } finally {
    mock.restore();
  }
});


test('PTS-08 negative control: server BUY rejection remains an operation failure', async () => {
  const originalFetch = globalThis.fetch;
  const originalWindow = (globalThis as any).window;
  let requestCount = 0;
  globalThis.fetch = (async () => {
    requestCount += 1;
    return new Response(JSON.stringify({ error: 'Server rejected BUY' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
  (globalThis as any).window = {
    localStorage: {
      getItem: () => null,
      setItem: () => { throw new Error('QuotaExceededError'); },
    },
    dispatchEvent: () => true,
  };
  try {
    await assert.rejects(
      (await import('./paperTradeClient.ts')).executePaperBuy({ symbol: 'TEST' }),
      /Server rejected BUY|HTTP 400/
    );
    assert.equal(requestCount, 1);
  } finally {
    globalThis.fetch = originalFetch;
    (globalThis as any).window = originalWindow;
  }
});
