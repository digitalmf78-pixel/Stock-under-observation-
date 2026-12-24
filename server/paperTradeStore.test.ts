import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { PaperTrade } from '../src/types/trading.ts';
import { closePaperSellTrade, createPaperBuyTrade, deletePaperTrade, sanitizeIncomingPaperTrade, syncPaperTrades, listPaperPortfolioSummary } from './paperTradeStore.ts';

function makeTrade(overrides: Partial<PaperTrade> = {}): PaperTrade {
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
    notes: 'Original entry note',
    setupMetadata: null,
    createdAtUtc: '2026-12-01T10:00:00.000Z',
    closedAtUtc: null,
    ...overrides,
  };
}

test('incoming paper-trade sync preserves validated open trade source/date/price facts', () => {
  const cleaned = sanitizeIncomingPaperTrade(makeTrade());
  assert.ok(cleaned);
  assert.equal(cleaned.status, 'OPEN');
  assert.equal(cleaned.entryDate, '2026-12-01');
  assert.equal(cleaned.createdAtUtc, '2026-12-01T10:00:00.000Z');
  assert.equal(cleaned.entryPrice, 100);
  assert.equal(cleaned.entryPriceSource, 'NSE_EOD');
  assert.equal(cleaned.quantity, 10);
  assert.equal(cleaned.stopLoss, 90);
  assert.equal(cleaned.targetPrice, 120);
});

test('incoming paper-trade sync rejects missing, malformed, or invented entry facts', () => {
  assert.equal(sanitizeIncomingPaperTrade(makeTrade({ entryDate: '' })), null);
  assert.equal(sanitizeIncomingPaperTrade(makeTrade({ entryDate: '2026-02-30' })), null);
  assert.equal(sanitizeIncomingPaperTrade(makeTrade({ createdAtUtc: '' })), null);
  assert.equal(sanitizeIncomingPaperTrade(makeTrade({ createdAtUtc: 'not-a-timestamp' })), null);
  assert.equal(sanitizeIncomingPaperTrade(makeTrade({ createdAtUtc: '2026-02-30T10:00:00.000Z' })), null);
  assert.equal(sanitizeIncomingPaperTrade(makeTrade({ createdAtUtc: '2026-12-01T25:00:00.000Z' })), null);
  assert.equal(sanitizeIncomingPaperTrade(makeTrade({ entryPriceSource: undefined as any })), null);
  assert.equal(sanitizeIncomingPaperTrade(makeTrade({ entryPriceSource: 'UNKNOWN' as any })), null);
  assert.equal(sanitizeIncomingPaperTrade(makeTrade({ strategyTag: '' })), null);
  assert.equal(sanitizeIncomingPaperTrade(makeTrade({ strategyTag: undefined as any })), null);
  assert.equal(sanitizeIncomingPaperTrade(makeTrade({ entryPrice: '100' as any })), null);
  assert.equal(sanitizeIncomingPaperTrade(makeTrade({ status: 'PENDING' as any })), null);
  assert.equal(sanitizeIncomingPaperTrade(makeTrade({ stopLoss: 100 })), null);
  assert.equal(sanitizeIncomingPaperTrade(makeTrade({ targetPrice: 99 })), null);
  assert.equal(sanitizeIncomingPaperTrade(makeTrade({ stopLoss: 0 })), null);
});

test('incoming paper-trade sync requires complete validated exit facts for closed records', () => {
  const validClosed = makeTrade({
    status: 'CLOSED',
    exitDate: '2026-12-05',
    exitPrice: 110,
    exitPriceSource: 'MANUAL',
    realizedPnlInr: 9999,
    realizedPnlPct: 999,
    rMultiple: 999,
    closedAtUtc: '2026-12-05T10:00:00.000Z',
  });
  const cleaned = sanitizeIncomingPaperTrade(validClosed);
  assert.ok(cleaned);
  assert.equal(cleaned.status, 'CLOSED');
  assert.equal(cleaned.exitPrice, 110);
  assert.equal(cleaned.exitPriceSource, 'MANUAL');
  assert.equal(cleaned.exitDate, '2026-12-05');
  assert.equal(cleaned.grossPnlInr, 100);
  assert.equal(cleaned.totalChargesInr, 2.33);
  assert.equal(cleaned.netPnlInr, 97.67);
  assert.equal(cleaned.realizedPnlInr, 97.67);
  assert.equal(cleaned.realizedPnlPct, 9.77);
  assert.equal(cleaned.rMultiple, 0.98);

  assert.equal(sanitizeIncomingPaperTrade(makeTrade({ ...validClosed, exitPriceSource: null })), null);
  assert.equal(sanitizeIncomingPaperTrade(makeTrade({ ...validClosed, exitDate: 'bad-date' })), null);
  assert.equal(sanitizeIncomingPaperTrade(makeTrade({ ...validClosed, exitDate: '2026-11-30' })), null);
  assert.equal(sanitizeIncomingPaperTrade(makeTrade({ ...validClosed, closedAtUtc: '2026-11-30T09:00:00.000Z' })), null);
  assert.equal(sanitizeIncomingPaperTrade(makeTrade({ ...validClosed, closedAtUtc: null })), null);
  assert.equal(sanitizeIncomingPaperTrade(makeTrade({ ...validClosed, exitPrice: 0 })), null);
});

test('symbol-scoped paper portfolio stats and strategy breakdown exclude other symbols', async () => {
  const previousCwd = process.cwd();
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'paper-trade-symbol-scope-'));
  const dataDirectory = path.join(temporaryRoot, 'data', 'research');
  const tradesFile = path.join(dataDirectory, 'paper_trades.json');
  fs.mkdirSync(dataDirectory, { recursive: true });
  const aaaWin = makeTrade({
    id: 'aaa-win',
    symbol: 'AAA',
    strategyTag: 'Alpha',
    status: 'CLOSED',
    exitDate: '2026-12-05',
    exitPrice: 110,
    exitPriceSource: 'MANUAL',
    realizedPnlInr: 100,
    realizedPnlPct: 10,
    rMultiple: 1,
    closedAtUtc: '2026-12-05T10:00:00.000Z',
  });
  const bbbLoss = makeTrade({
    id: 'bbb-loss',
    symbol: 'BBB',
    strategyTag: 'Beta',
    status: 'CLOSED',
    exitDate: '2026-12-05',
    exitPrice: 90,
    exitPriceSource: 'MANUAL',
    realizedPnlInr: -100,
    realizedPnlPct: -10,
    rMultiple: -1,
    closedAtUtc: '2026-12-05T10:00:00.000Z',
  });
  const bbbOpen = makeTrade({ id: 'bbb-open', symbol: 'BBB', strategyTag: 'Beta' });
  fs.writeFileSync(tradesFile, JSON.stringify({
    updatedAtUtc: '2026-12-08T10:00:00.000Z',
    trades: [aaaWin, bbbLoss, bbbOpen],
    deletedIds: [],
  }), 'utf8');

  try {
    process.chdir(temporaryRoot);
    const aaa = await listPaperPortfolioSummary({ symbol: ' aaa ', fetchLive: false });
    assert.equal(aaa.trades.length, 1);
    assert.equal(aaa.stats.totalTrades, 1);
    assert.equal(aaa.stats.closedCount, 1);
    assert.equal(aaa.stats.openCount, 0);
    assert.equal(aaa.stats.wins, 1);
    assert.equal(aaa.stats.losses, 0);
    assert.equal(aaa.stats.winRatePct, 100);
    assert.equal(aaa.stats.totalRoiPct, 10);
    assert.equal(aaa.stats.openMtmComplete, true);
    assert.deepEqual(aaa.byStrategy.map((item) => item.strategyTag), ['Alpha']);
    assert.equal(aaa.byStrategy[0].totalTrades, 1);

    const bbb = await listPaperPortfolioSummary({ symbol: 'BBB', fetchLive: false });
    assert.equal(bbb.trades.length, 2);
    assert.equal(bbb.stats.totalTrades, 2);
    assert.equal(bbb.stats.closedCount, 1);
    assert.equal(bbb.stats.openCount, 1);
    assert.equal(bbb.stats.wins, 0);
    assert.equal(bbb.stats.losses, 1);
    assert.equal(bbb.stats.winRatePct, 0);
    assert.equal(bbb.stats.openMtmComplete, false);
    assert.equal(bbb.stats.totalRoiPct, null);
    assert.deepEqual(bbb.byStrategy.map((item) => item.strategyTag), ['Beta']);

    const all = await listPaperPortfolioSummary({ fetchLive: false });
    assert.equal(all.trades.length, 3);
    assert.equal(all.stats.totalTrades, 3);
    assert.equal(all.stats.closedCount, 2);
    assert.equal(all.stats.openCount, 1);
    assert.deepEqual(all.byStrategy.map((item) => item.strategyTag).sort(), ['Alpha', 'Beta']);
  } finally {
    process.chdir(previousCwd);
    fs.rmSync(temporaryRoot, { recursive: true, force: true });
  }
});

test('paper-trade sync restore atomically enforces open position and portfolio caps', async () => {
  const previousCwd = process.cwd();
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'paper-trade-sync-audit-'));
  const dataDirectory = path.join(temporaryRoot, 'data', 'research');
  const tradesFile = path.join(dataDirectory, 'paper_trades.json');
  fs.mkdirSync(dataDirectory, { recursive: true });
  const existingTrades = Array.from({ length: 3 }, (_, index) =>
    makeTrade({ id: `server-open-${index}`, entryPrice: 100, quantity: 250 })
  );
  fs.writeFileSync(tradesFile, JSON.stringify({
    updatedAtUtc: '2026-12-08T10:00:00.000Z',
    trades: existingTrades,
    deletedIds: [],
  }), 'utf8');

  try {
    process.chdir(temporaryRoot);
    const validRestore = makeTrade({ id: 'client-restored', entryPrice: 100, quantity: 250 });
    const result = await syncPaperTrades({ clientTrades: [validRestore], fetchLive: false });
    assert.equal(result.restoredCount, 1);

    const persistedAfterValidRestore = JSON.parse(fs.readFileSync(tradesFile, 'utf8'));
    assert.equal(persistedAfterValidRestore.trades.length, 4);

    const fifthOpen = makeTrade({ id: 'client-fifth-open', entryPrice: 100, quantity: 1 });
    await assert.rejects(
      syncPaperTrades({ clientTrades: [fifthOpen], fetchLive: false }),
      /Maximum four open paper positions/
    );

    const persistedAfterRejectedRestore = JSON.parse(fs.readFileSync(tradesFile, 'utf8'));
    assert.equal(persistedAfterRejectedRestore.trades.length, 4);
    assert.equal(persistedAfterRejectedRestore.trades.some((trade: PaperTrade) => trade.id === 'client-fifth-open'), false);
  } finally {
    process.chdir(previousCwd);
    fs.rmSync(temporaryRoot, { recursive: true, force: true });
  }
});

test('paper-trade sync refuses to overwrite persisted records with inconsistent realized P&L', async () => {
  const previousCwd = process.cwd();
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'paper-trade-corrupt-audit-'));
  const dataDirectory = path.join(temporaryRoot, 'data', 'research');
  const tradesFile = path.join(dataDirectory, 'paper_trades.json');
  fs.mkdirSync(dataDirectory, { recursive: true });
  const malformedClosed = makeTrade({
    id: 'corrupt-closed',
    status: 'CLOSED',
    exitDate: '2026-12-05',
    exitPrice: 110,
    exitPriceSource: 'MANUAL',
    realizedPnlInr: 999,
    realizedPnlPct: 10,
    rMultiple: 1,
    closedAtUtc: '2026-12-05T10:00:00.000Z',
  });
  const originalContent = JSON.stringify({
    updatedAtUtc: '2026-12-08T10:00:00.000Z',
    trades: [malformedClosed],
    deletedIds: [],
  }, null, 2);
  fs.writeFileSync(tradesFile, originalContent, 'utf8');

  try {
    process.chdir(temporaryRoot);
    await assert.rejects(
      syncPaperTrades({ clientTrades: [], fetchLive: false }),
      /Refusing to overwrite corrupted JSON store paper_trades\.json/
    );
    assert.equal(fs.readFileSync(tradesFile, 'utf8'), originalContent);
  } finally {
    process.chdir(previousCwd);
    fs.rmSync(temporaryRoot, { recursive: true, force: true });
  }
});

test('Paper SELL preserves capped entry and exit notes and remains valid in the persisted store', async () => {
  const previousCwd = process.cwd();
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'paper-trade-sell-audit-'));
  const dataDirectory = path.join(temporaryRoot, 'data', 'research');
  const tradesFile = path.join(dataDirectory, 'paper_trades.json');
  fs.mkdirSync(dataDirectory, { recursive: true });
  const openTrade = makeTrade({ id: 'long-notes', notes: 'e'.repeat(300) });
  fs.writeFileSync(tradesFile, JSON.stringify({
    updatedAtUtc: '2026-12-08T10:00:00.000Z',
    trades: [openTrade],
    deletedIds: [],
  }, null, 2), 'utf8');

  try {
    process.chdir(temporaryRoot);
    const closed = await closePaperSellTrade('long-notes', { exitPrice: 110, notes: 'x'.repeat(300) });
    assert.equal(closed.trade.status, 'CLOSED');
    assert.equal(closed.trade.exitPriceSource, 'MANUAL');
    assert.equal(closed.trade.grossPnlInr, 100);
    assert.equal(closed.trade.totalChargesInr, 2.33);
    assert.equal(closed.trade.netPnlInr, 97.67);
    assert.equal(closed.trade.realizedPnlInr, 97.67);
    assert.equal(closed.portfolio.stats.profitFactor, null);
    assert.equal(closed.portfolio.byStrategy[0].profitFactor, null);
    assert.equal(closed.portfolio.stats.profitFactorIsInfinite, true);
    assert.equal(closed.portfolio.byStrategy[0].profitFactorIsInfinite, true);
    assert.equal(closed.trade.notes.length, 600);

    const persisted = JSON.parse(fs.readFileSync(tradesFile, 'utf8'));
    assert.equal(persisted.trades[0].notes.length, 600);

    const reloaded = await listPaperPortfolioSummary({ fetchLive: false });
    assert.equal(reloaded.trades[0].notes.length, 600);
    assert.equal(reloaded.trades[0].grossPnlInr, 100);
    assert.equal(reloaded.trades[0].realizedPnlInr, 97.67);
  } finally {
    process.chdir(previousCwd);
    fs.rmSync(temporaryRoot, { recursive: true, force: true });
  }
});


test('PTS-06: server retains all deletion tombstones and rejects stale restores after more than 200 deletions', async () => {
  const previousCwd = process.cwd();
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'paper-trade-tombstone-201-audit-'));
  const dataDirectory = path.join(temporaryRoot, 'data', 'research');
  const tradesFile = path.join(dataDirectory, 'paper_trades.json');
  fs.mkdirSync(dataDirectory, { recursive: true });

  const seededTrades = Array.from({ length: 201 }, (_, index) => makeTrade({
    id: `tombstone-trade-${String(index).padStart(3, '0')}`,
    status: 'CLOSED',
    exitDate: '2026-12-02',
    exitPrice: 110,
    exitPriceSource: 'MANUAL',
    realizedPnlInr: 100,
    realizedPnlPct: 10,
    rMultiple: 1,
    closedAtUtc: '2026-12-02T10:00:00.000Z',
  }));
  const staleAgedOutTrade = { ...seededTrades[0] };
  const staleRetainedTrade = { ...seededTrades[200] };
  fs.writeFileSync(tradesFile, JSON.stringify({
    updatedAtUtc: '2026-12-08T10:00:00.000Z',
    trades: seededTrades,
    deletedIds: [],
  }, null, 2), 'utf8');

  try {
    process.chdir(temporaryRoot);

    for (const trade of seededTrades) {
      await deletePaperTrade(trade.id);
    }

    const afterDeletes = JSON.parse(fs.readFileSync(tradesFile, 'utf8'));
    assert.equal(afterDeletes.trades.length, 0);
    assert.equal(afterDeletes.deletedIds.length, 201);
    assert.equal(afterDeletes.deletedIds.includes(staleAgedOutTrade.id), true);
    assert.equal(afterDeletes.deletedIds.includes(staleRetainedTrade.id), true);

    const syncResult = await syncPaperTrades({
      clientTrades: [staleAgedOutTrade, staleRetainedTrade],
      deletedIds: [],
      fetchLive: false,
    });
    assert.equal(syncResult.restoredCount, 0);

    const afterStaleSync = JSON.parse(fs.readFileSync(tradesFile, 'utf8'));
    assert.equal(afterStaleSync.trades.some((trade: PaperTrade) => trade.id === staleAgedOutTrade.id), false);
    assert.equal(afterStaleSync.trades.some((trade: PaperTrade) => trade.id === staleRetainedTrade.id), false);
    assert.equal(afterStaleSync.deletedIds.length, 201);
    assert.equal(afterStaleSync.deletedIds.includes(staleAgedOutTrade.id), true);
    assert.equal(afterStaleSync.deletedIds.includes(staleRetainedTrade.id), true);

    // A client deletion marker must become durable even if the server never held that trade.
    await syncPaperTrades({
      clientTrades: [],
      deletedIds: ['client-only-deletion-marker'],
      fetchLive: false,
    });
    const afterClientMarkerSync = JSON.parse(fs.readFileSync(tradesFile, 'utf8'));
    assert.equal(afterClientMarkerSync.deletedIds.includes('client-only-deletion-marker'), true);
  } finally {
    process.chdir(previousCwd);
    fs.rmSync(temporaryRoot, { recursive: true, force: true });
  }
});

test('createPaperBuyTrade atomically blocks duplicate OPEN symbols and fresh live-price SL/R:R breaches', async () => {
  const previousCwd = process.cwd();
  const previousFetch = globalThis.fetch;
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'paper-trade-buy-guard-'));
  const dataDirectory = path.join(temporaryRoot, 'data', 'research');
  const tradesFile = path.join(dataDirectory, 'paper_trades.json');
  fs.mkdirSync(dataDirectory, { recursive: true });
  fs.writeFileSync(tradesFile, JSON.stringify({
    updatedAtUtc: '2026-12-24T09:00:00.000Z',
    trades: [
      makeTrade({ id: 'open-dup', symbol: 'DUPTEST', sector: 'Test Sector', status: 'OPEN', entryPrice: 100, quantity: 10 }),
    ],
    deletedIds: [],
  }, null, 2), 'utf8');

  const nowSec = Math.floor(Date.now() / 1000);
  const makeQuoteResponse = (sym: string, price: number) =>
    new Response(JSON.stringify({
      chart: {
        result: [{
          meta: {
            symbol: `${sym}.NS`,
            currency: 'INR',
            exchangeName: 'NSI',
            regularMarketPrice: price,
            regularMarketTime: nowSec,
            previousClose: 100,
          },
          timestamp: [nowSec],
          indicators: { quote: [{ close: [price], open: [price], high: [price], low: [price], volume: [10000] }] },
        }],
      },
    }), { status: 200, headers: { 'content-type': 'application/json' } });

  try {
    process.chdir(temporaryRoot);

    // 1) Duplicate OPEN symbol must be blocked
    await assert.rejects(
      createPaperBuyTrade({
        symbol: 'DUPTEST',
        quantity: 10,
        entryPrice: 100,
        stopLoss: 90,
        targetPrice: 120,
        preferLive: false,
      }),
      /Duplicate Paper BUY blocked/
    );

    // 2) Live price breaching stop-loss must be blocked
    globalThis.fetch = async () => makeQuoteResponse('NEWGUARD_SL', 89);
    await assert.rejects(
      createPaperBuyTrade({
        symbol: 'NEWGUARD_SL',
        quantity: 10,
        entryPrice: 100,
        stopLoss: 90,
        targetPrice: 120,
        preferLive: true,
      }),
      /has breached stop-loss/
    );

    // 3) Live price compressing R:R below 1:2 (105 -> SL 90 = 15 risk, T1 120 = 15 reward => 1:1) must be blocked
    globalThis.fetch = async () => makeQuoteResponse('NEWGUARD_RR', 105);
    await assert.rejects(
      createPaperBuyTrade({
        symbol: 'NEWGUARD_RR',
        quantity: 10,
        entryPrice: 100,
        stopLoss: 90,
        targetPrice: 120,
        preferLive: true,
      }),
      /live R:R .* below the mandatory 1:2 minimum/
    );

    const persisted = JSON.parse(fs.readFileSync(tradesFile, 'utf8'));
    assert.equal(persisted.trades.length, 1);
  } finally {
    globalThis.fetch = previousFetch;
    process.chdir(previousCwd);
    fs.rmSync(temporaryRoot, { recursive: true, force: true });
  }
});
