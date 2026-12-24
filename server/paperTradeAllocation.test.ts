import assert from 'node:assert/strict';
import test from 'node:test';
import {
  resolvePaperBuyAllocation,
  PAPER_TRADING_MAX_OPEN_POSITIONS,
  validatePaperBuyRiskLevels,
  normalizeIncomingPaperTradeQuantity,
  resolveOptionalPositivePrice,
  calculatePaperTradeRealizedMetrics,
  isPaperTradeMtmComplete,
} from './paperTradeAllocation.ts';

test('auto quantity fits the existing ₹25,000 per-position default exactly', () => {
  const allocation = resolvePaperBuyAllocation(100, undefined, []);
  assert.equal(allocation.quantity, 250);
  assert.equal(allocation.positionCapitalInr, 25_000);
  assert.equal(allocation.openPositionCount, 0);
  assert.equal(allocation.openCapitalInr, 0);
  assert.equal(allocation.remainingCapitalInr, 75_000);
});

test('auto quantity fails closed when one share exceeds the ₹25,000 default', () => {
  assert.throws(
    () => resolvePaperBuyAllocation(25_001, undefined, []),
    /No whole share fits within the ₹25,000/
  );
});

test('explicit quantity must be positive whole shares and obeys ₹25,000 per-position and ₹1,00,000 portfolio caps', () => {
  assert.throws(() => resolvePaperBuyAllocation(100, 0.5, []), /positive whole number/);
  assert.throws(() => resolvePaperBuyAllocation(100, 0, []), /positive whole number/);
  assert.throws(
    () => resolvePaperBuyAllocation(300, 100, []),
    /₹25,000 per-position allocation cap/
  );
  assert.throws(
    () => resolvePaperBuyAllocation(250, 400, []),
    /₹25,000 per-position allocation cap/
  );
  const exactSlot = resolvePaperBuyAllocation(250, 100, []);
  assert.equal(exactSlot.quantity, 100);
  assert.equal(exactSlot.positionCapitalInr, 25_000);
  assert.equal(exactSlot.remainingCapitalInr, 75_000);
  assert.throws(
    () => resolvePaperBuyAllocation(250, 100, [
      { status: 'OPEN', entryPrice: 100, quantity: 250 },
      { status: 'OPEN', entryPrice: 100, quantity: 250 },
      { status: 'OPEN', entryPrice: 100, quantity: 250 },
      { status: 'OPEN', entryPrice: 100, quantity: 10 },
    ]),
    /Maximum four open paper positions/
  );
  assert.throws(
    () => resolvePaperBuyAllocation(250, 100, [
      { status: 'OPEN', entryPrice: 250, quantity: 100 },
      { status: 'OPEN', entryPrice: 250, quantity: 100 },
      { status: 'OPEN', entryPrice: 260, quantity: 100 },
    ]),
    /₹1,00,000 total open-portfolio capital cap/
  );
});

test('closed trades do not consume open position count or portfolio allocation', () => {
  const allocation = resolvePaperBuyAllocation(100, 250, [
    { status: 'CLOSED', entryPrice: 200, quantity: 100 },
  ]);
  assert.equal(allocation.openPositionCount, 0);
  assert.equal(allocation.openCapitalInr, 0);
  assert.equal(allocation.remainingCapitalInr, 75_000);
});

test('allows an exact ₹1,00,000 portfolio exposure within four open positions', () => {
  const allocation = resolvePaperBuyAllocation(100, 250, [
    { status: 'OPEN', entryPrice: 100, quantity: 250 },
    { status: 'OPEN', entryPrice: 100, quantity: 250 },
    { status: 'OPEN', entryPrice: 100, quantity: 250 },
  ]);
  assert.equal(allocation.openPositionCount, 3);
  assert.equal(allocation.openCapitalInr, 75_000);
  assert.equal(allocation.positionCapitalInr, 25_000);
  assert.equal(allocation.remainingCapitalInr, 0);
});

test('blocks buys that exceed total portfolio capital or maximum open positions', () => {
  assert.throws(
    () => resolvePaperBuyAllocation(100, 250, [
      { status: 'OPEN', entryPrice: 100, quantity: 260 },
      { status: 'OPEN', entryPrice: 100, quantity: 250 },
      { status: 'OPEN', entryPrice: 100, quantity: 250 },
    ]),
    /₹1,00,000 total open-portfolio capital cap/
  );

  assert.throws(
    () => resolvePaperBuyAllocation(100, 100, Array.from(
      { length: PAPER_TRADING_MAX_OPEN_POSITIONS },
      () => ({ status: 'OPEN' as const, entryPrice: 100, quantity: 100 })
    )),
    /Maximum four open paper positions/
  );
});

test('blocks new buys if existing open allocation data is malformed', () => {
  assert.throws(
    () => resolvePaperBuyAllocation(100, 100, [
      { status: 'OPEN', entryPrice: Number.NaN, quantity: 10 },
    ]),
    /Existing open paper-trade allocation data is invalid/
  );
});

test('paper BUY risk levels require stop below entry and target above entry', () => {
  assert.deepEqual(validatePaperBuyRiskLevels(100, 90, 120), {
    stopLoss: 90,
    targetPrice: 120,
  });
  assert.throws(() => validatePaperBuyRiskLevels(100, 100, 120), /stop-loss strictly below entry/);
  assert.throws(() => validatePaperBuyRiskLevels(100, 101, 120), /stop-loss strictly below entry/);
  assert.throws(() => validatePaperBuyRiskLevels(100, 90, 100), /target strictly above entry/);
  assert.throws(() => validatePaperBuyRiskLevels(100, 90, Number.NaN), /target strictly above entry/);
});

test('incoming paper trade restore accepts only positive whole-share quantities', () => {
  assert.equal(normalizeIncomingPaperTradeQuantity(1), 1);
  assert.equal(normalizeIncomingPaperTradeQuantity('2'), 2);
  assert.equal(normalizeIncomingPaperTradeQuantity(1.5), null);
  assert.equal(normalizeIncomingPaperTradeQuantity(0), null);
  assert.equal(normalizeIncomingPaperTradeQuantity(-1), null);
  assert.equal(normalizeIncomingPaperTradeQuantity(Number.NaN), null);
});

test('optional supplied prices distinguish blank from invalid zero/negative/non-finite values', () => {
  assert.equal(resolveOptionalPositivePrice(undefined, 'entry price'), null);
  assert.equal(resolveOptionalPositivePrice('', 'entry price'), null);
  assert.equal(resolveOptionalPositivePrice(100, 'entry price'), 100);
  assert.equal(resolveOptionalPositivePrice('100.129', 'entry price'), 100.13);
  assert.throws(() => resolveOptionalPositivePrice(0, 'entry price'), /entry price must be finite and greater than zero/);
  assert.throws(() => resolveOptionalPositivePrice(-1, 'exit price'), /exit price must be finite and greater than zero/);
  assert.throws(() => resolveOptionalPositivePrice(Number.NaN, 'stop-loss'), /stop-loss must be finite and greater than zero/);
});

test('realized paper trade metrics consistently calculate long gross P&L, NSE delivery charges, and net P&L', () => {
  const win = calculatePaperTradeRealizedMetrics(100, 10, 110, 90);
  assert.equal(win.grossPnlInr, 100);
  assert.equal(win.grossPnlPct, 10);
  assert.equal(win.grossRMultiple, 1);
  assert.equal(win.totalChargesInr, 2.33);
  assert.equal(win.netPnlInr, 97.67);
  assert.equal(win.netPnlPct, 9.77);
  assert.equal(win.netRMultiple, 0.98);
  assert.equal(win.realizedPnlInr, 97.67);
  assert.equal(win.realizedPnlPct, 9.77);
  assert.equal(win.rMultiple, 0.98);

  const loss = calculatePaperTradeRealizedMetrics(100, 10, 90, 90);
  assert.equal(loss.grossPnlInr, -100);
  assert.equal(loss.grossPnlPct, -10);
  assert.equal(loss.grossRMultiple, -1);
  assert.ok(loss.totalChargesInr > 0);
  assert.equal(loss.netPnlInr, Number((-100 - loss.totalChargesInr).toFixed(2)));
  assert.ok(loss.netPnlInr < -100);

  const noSl = calculatePaperTradeRealizedMetrics(100, 10, 110, null);
  assert.equal(noSl.grossPnlInr, 100);
  assert.equal(noSl.grossRMultiple, null);
  assert.equal(noSl.netRMultiple, null);
  assert.equal(noSl.netPnlInr, 97.67);

  assert.throws(() => calculatePaperTradeRealizedMetrics(100, 1.5, 110, 90), /valid positive prices and whole-share quantity/);
});

test('MTM completeness requires sourced, non-stale marks for every open position', () => {
  assert.equal(isPaperTradeMtmComplete([]), true);
  assert.equal(isPaperTradeMtmComplete([
    { currentPrice: 100, currentPriceSource: 'NSE_EOD', unrealizedPnlInr: 0 },
  ]), true);
  assert.equal(isPaperTradeMtmComplete([
    { currentPrice: 100, currentPriceSource: 'LIVE_YAHOO', currentPriceIsStale: true, unrealizedPnlInr: 0 },
  ]), false);
  assert.equal(isPaperTradeMtmComplete([
    { currentPrice: null, currentPriceSource: 'DATA NOT AVAILABLE', unrealizedPnlInr: null },
  ]), false);
  assert.equal(isPaperTradeMtmComplete([
    { currentPrice: 100, currentPriceSource: 'NSE_EOD', unrealizedPnlInr: null },
  ]), false);
});

test('Radar paper preview matches automatic sizing without creating an order', async () => {
  const { defaultPaperShares } = await import('../src/utils/paperSizing.ts');
  for (const [price, expected] of [[41.12,607],[4337.90,5],[557.95,44]]) {
    assert.equal(defaultPaperShares(price),expected);
    assert.equal(resolvePaperBuyAllocation(price,undefined,[]).quantity,expected);
  }
  assert.equal(defaultPaperShares(25001),0);
});
