import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { PaperTrade } from '../src/types/trading.ts';
import { sanitizeIncomingPaperTrade, syncPaperTrades } from './paperTradeStore.ts';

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
  assert.equal(cleaned.closedAtUtc, '2026-12-05T10:00:00.000Z');
  assert.equal(cleaned.realizedPnlInr, 100);
  assert.equal(cleaned.realizedPnlPct, 10);
  assert.equal(cleaned.rMultiple, 1);

  assert.equal(sanitizeIncomingPaperTrade(makeTrade({ ...validClosed, exitPriceSource: null })), null);
  assert.equal(sanitizeIncomingPaperTrade(makeTrade({ ...validClosed, exitDate: 'bad-date' })), null);
  assert.equal(sanitizeIncomingPaperTrade(makeTrade({ ...validClosed, closedAtUtc: null })), null);
  assert.equal(sanitizeIncomingPaperTrade(makeTrade({ ...validClosed, exitPrice: 0 })), null);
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
