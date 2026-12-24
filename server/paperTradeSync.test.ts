import assert from 'node:assert/strict';
import test from 'node:test';
import type { PaperTrade } from '../src/types/trading.ts';
import { mergeClientClosedPaperTrade, validateOpenPaperTradeRestoreAllocation } from './paperTradeSync.ts';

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

function makeRestoredClosed(overrides: Partial<PaperTrade> = {}): PaperTrade {
  return makeTrade({
    status: 'CLOSED',
    exitDate: '2026-12-05',
    exitPrice: 110,
    exitPriceSource: 'MANUAL',
    realizedPnlInr: 100,
    realizedPnlPct: 10,
    rMultiple: 1,
    notes: 'Original entry note | Exit: target reached',
    closedAtUtc: '2026-12-05T10:00:00.000Z',
    ...overrides,
  });
}



test('client vault restore applies the existing four-position and ₹1 lakh open allocation caps', () => {
  const threeOpenPositions = Array.from({ length: 3 }, (_, index) =>
    makeTrade({ id: `existing-${index}`, entryPrice: 100, quantity: 250 })
  );
  const validRestore = makeTrade({ id: 'restored', entryPrice: 100, quantity: 250 });
  const allocation = validateOpenPaperTradeRestoreAllocation(validRestore, threeOpenPositions);
  assert.ok(allocation);
  assert.equal(allocation.openPositionCount, 3);
  assert.equal(allocation.openCapitalInr, 75_000);
  assert.equal(allocation.positionCapitalInr, 25_000);
  assert.equal(allocation.remainingCapitalInr, 0);

  assert.throws(
    () => validateOpenPaperTradeRestoreAllocation(
      makeTrade({ id: 'over-slot', entryPrice: 100, quantity: 251 }),
      threeOpenPositions
    ),
    /₹25,000 per-position allocation cap/
  );

  const threeOpenOver75k = [
    makeTrade({ id: 'existing-0', entryPrice: 100, quantity: 260 }),
    makeTrade({ id: 'existing-1', entryPrice: 100, quantity: 250 }),
    makeTrade({ id: 'existing-2', entryPrice: 100, quantity: 250 }),
  ];
  assert.throws(
    () => validateOpenPaperTradeRestoreAllocation(
      makeTrade({ id: 'over-cap', entryPrice: 100, quantity: 250 }),
      threeOpenOver75k
    ),
    /₹1,00,000 total open-portfolio capital cap/
  );

  const fourOpenPositions = Array.from({ length: 4 }, (_, index) =>
    makeTrade({ id: `existing-${index}`, entryPrice: 100, quantity: 1 })
  );
  assert.throws(
    () => validateOpenPaperTradeRestoreAllocation(
      makeTrade({ id: 'fifth-open', entryPrice: 100, quantity: 1 }),
      fourOpenPositions
    ),
    /Maximum four open paper positions/
  );
});

test('closed client-vault restore does not consume open allocation slots', () => {
  const closed = makeRestoredClosed({ id: 'closed-restore' });
  assert.equal(validateOpenPaperTradeRestoreAllocation(closed, []), null);
});

test('compatible client close restore preserves server entry basis and copies only exit facts', () => {
  const existing = makeTrade({ setupMetadata: { sourceModule: 'V8_SCREENER' } as PaperTrade['setupMetadata'] });
  const restored = makeRestoredClosed({ entryPrice: 100, quantity: 10 });
  const merged = mergeClientClosedPaperTrade(existing, restored);

  assert.ok(merged);
  assert.equal(merged.status, 'CLOSED');
  assert.equal(merged.entryPrice, existing.entryPrice);
  assert.equal(merged.quantity, existing.quantity);
  assert.equal(merged.stopLoss, existing.stopLoss);
  assert.equal(merged.targetPrice, existing.targetPrice);
  assert.deepEqual(merged.setupMetadata, existing.setupMetadata);
  assert.equal(merged.exitPrice, 110);
  assert.equal(merged.realizedPnlInr, 97.67);
  assert.equal(merged.notes, restored.notes);
});

test('client close restore is rejected if immutable entry basis, quantity, or strategy changed', () => {
  const existing = makeTrade();
  assert.equal(mergeClientClosedPaperTrade(existing, makeRestoredClosed({ entryPrice: 101 })), null);
  assert.equal(mergeClientClosedPaperTrade(existing, makeRestoredClosed({ quantity: 11 })), null);
  assert.equal(mergeClientClosedPaperTrade(existing, makeRestoredClosed({ stopLoss: 85 })), null);
  assert.equal(mergeClientClosedPaperTrade(existing, makeRestoredClosed({ targetPrice: 125 })), null);
  assert.equal(mergeClientClosedPaperTrade(existing, makeRestoredClosed({ strategyTag: 'U-Turn' })), null);
  assert.equal(mergeClientClosedPaperTrade(existing, makeRestoredClosed({ symbol: 'OTHER' })), null);
});

test('client close restore rejects a rewritten entry note or missing exit facts', () => {
  const existing = makeTrade();
  assert.equal(mergeClientClosedPaperTrade(existing, makeRestoredClosed({ notes: 'changed note' })), null);
  assert.equal(mergeClientClosedPaperTrade(existing, makeRestoredClosed({ exitPrice: null })), null);
  assert.equal(mergeClientClosedPaperTrade(existing, makeRestoredClosed({ exitDate: null })), null);
  assert.equal(mergeClientClosedPaperTrade(existing, makeRestoredClosed({ closedAtUtc: null })), null);
});

test('PTS-07: recovered closed trade contains complete and consistent financial breakdown', () => {
  const existing = makeTrade({ entryPrice: 100, quantity: 10, stopLoss: 90 });
  const restored = makeRestoredClosed({ exitPrice: 110 });
  const merged = mergeClientClosedPaperTrade(existing, restored);

  assert.ok(merged);
  assert.equal(merged.status, 'CLOSED');
  assert.equal(merged.grossPnlInr, 100);
  assert.ok(merged.charges !== null);
  assert.equal(merged.totalChargesInr, 2.33);
  assert.equal(merged.netPnlInr, 97.67);
  assert.equal(merged.netPnlPct, 9.77);
  assert.equal(merged.grossRMultiple, 1);
  assert.equal(merged.netRMultiple, 0.98);
  assert.equal(merged.realizedPnlInr, 97.67);
  assert.equal(merged.rMultiple, 0.98);
});
