import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { PaperTrade } from '../src/types/trading.ts';
import {
  calculateNseDeliveryCharges,
  calculatePaperTradeNetMetrics,
  DEFAULT_NSE_DELIVERY_CHARGES_CONFIG,
} from '../src/utils/paperTradeCharges.ts';
import {
  closePaperSellTrade,
  listPaperPortfolioSummary,
  sanitizeIncomingPaperTrade,
  syncPaperTrades,
} from '../server/paperTradeStore.ts';

function createMockTrade(overrides: Partial<PaperTrade> = {}): PaperTrade {
  return {
    id: 'test-trade-' + Math.random().toString(36).slice(2, 8),
    symbol: 'TATASTEEL',
    sector: 'Metals',
    strategyTag: 'WaveBreakout',
    status: 'OPEN',
    quantity: 100,
    entryDate: '2026-12-01',
    entryPrice: 150.0,
    entryPriceSource: 'NSE_EOD',
    stopLoss: 140.0,
    targetPrice: 170.0,
    exitDate: null,
    exitPrice: null,
    exitPriceSource: null,
    grossPnlInr: null,
    grossPnlPct: null,
    totalChargesInr: null,
    charges: null,
    netPnlInr: null,
    netPnlPct: null,
    grossRMultiple: null,
    netRMultiple: null,
    realizedPnlInr: null,
    realizedPnlPct: null,
    rMultiple: null,
    notes: 'Audit test trade',
    setupMetadata: null,
    createdAtUtc: '2026-12-01T09:30:00.000Z',
    closedAtUtc: null,
    ...overrides,
  };
}

test('Audit 1-6: Statutory NSE cash delivery charges breakdown and tax exemption rules', () => {
  // Buy 100 shares @ ₹150 = ₹15,000 turnover
  // Sell 100 shares @ ₹180 = ₹18,000 turnover
  // Total turnover = ₹33,000
  const charges = calculateNseDeliveryCharges(150, 180, 100);

  // 1. Brokerage assumption: default is zero-brokerage discount model
  assert.equal(charges.brokerage, 0);
  assert.equal(charges.brokerageModel, 'ZERO_DELIVERY');

  // 2. STT: 0.1% Buy and 0.1% Sell
  // Buy STT = 15000 * 0.001 = 15.00
  // Sell STT = 18000 * 0.001 = 18.00
  assert.equal(charges.buyLeg.stt, 15.00);
  assert.equal(charges.sellLeg.stt, 18.00);
  assert.equal(charges.stt, 33.00);

  // 3. NSE Txn charges: 0.00297% (effective Oct 1, 2024 uniform flat fee)
  // Buy: 15000 * 0.0000297 = 0.4455 -> 0.45
  // Sell: 18000 * 0.0000297 = 0.5346 -> 0.53
  assert.equal(charges.buyLeg.exchangeTxnCharges, 0.45);
  assert.equal(charges.sellLeg.exchangeTxnCharges, 0.53);
  assert.equal(charges.exchangeTxnCharges, 0.98);

  // 4. SEBI Charges: ₹10/Crore (0.0001%)
  // Buy: 15000 * 0.000001 = 0.015 -> 0.02
  // Sell: 18000 * 0.000001 = 0.018 -> 0.02
  assert.equal(charges.sebiCharges, 0.03);

  // 5. Stamp Duty: 0.015% on BUY side only (exempt on sell)
  // Buy: 15000 * 0.00015 = 2.25
  // Sell: 0.00
  assert.equal(charges.buyLeg.stampDuty, 2.25);
  assert.equal(charges.sellLeg.stampDuty, 0.00);
  assert.equal(charges.stampDuty, 2.25);

  // 6. GST: 18% strictly on (Brokerage + NSE charges + SEBI charges)
  // STT (33.00) and Stamp Duty (2.25) are statutory taxes and MUST NOT be taxed with GST
  // Buy Base = 0 + 0.45 + 0.015 = 0.465 -> 18% of 0.465 = 0.0837 -> 0.08
  // Sell Base = 0 + 0.53 + 0.018 = 0.548 -> 18% of 0.548 = 0.0986 -> 0.10
  // Total GST = 0.08 + 0.10 = 0.18
  assert.equal(charges.buyLeg.gst, 0.08);
  assert.equal(charges.sellLeg.gst, 0.10);
  assert.equal(charges.gst, 0.18);

  // Total Charges = 33.00 (STT) + 0.98 (NSE) + 0.03 (SEBI) + 2.25 (Stamp) + 0.18 (GST) = 36.44
  assert.equal(charges.totalCharges, 36.44);
});

test('Audit 7-9: Profitable trade: Gross P&L, total charges, net P&L, net ROI %, and net R-multiple', () => {
  // Buy 100 shares @ ₹150, sell @ ₹180, StopLoss ₹140 (Risk = ₹10/share = ₹1,000)
  const metrics = calculatePaperTradeNetMetrics(150, 100, 180, 140);

  // Gross P&L: (180 - 150) * 100 = +₹3,000.00 (+20.00%)
  assert.equal(metrics.grossPnlInr, 3000.00);
  assert.equal(metrics.grossPnlPct, 20.00);
  assert.equal(metrics.grossRMultiple, 3.0);

  // Charges
  assert.equal(metrics.totalChargesInr, 36.44);

  // Net P&L = Gross P&L - Total applicable charges
  // 3000.00 - 36.44 = +₹2,963.56
  assert.equal(metrics.netPnlInr, 2963.56);
  // Net ROI % = (2963.56 / 15000) * 100 = 19.76%
  assert.equal(metrics.netPnlPct, 19.76);
  // Net R-Multiple = 2963.56 / 1000 = 2.96R
  assert.equal(metrics.netRMultiple, 2.96);

  // Primary realized fields reflect net P&L
  assert.equal(metrics.realizedPnlInr, 2963.56);
  assert.equal(metrics.realizedPnlPct, 19.76);
  assert.equal(metrics.rMultiple, 2.96);
});

test('Audit 7-9: Losing trade: Charges increase the total realized loss', () => {
  // Buy 100 shares @ ₹150 (₹15,000), sell @ ₹140 (₹14,000)
  const metrics = calculatePaperTradeNetMetrics(150, 100, 140, 140);

  // Gross loss is -₹1,000.00 (-6.67%)
  assert.equal(metrics.grossPnlInr, -1000.00);
  assert.equal(metrics.grossPnlPct, -6.67);
  assert.ok(metrics.totalChargesInr > 30.0);

  // Net loss is deeper than gross loss
  assert.equal(metrics.netPnlInr, Number((-1000 - metrics.totalChargesInr).toFixed(2)));
  assert.ok(metrics.netPnlInr < -1000.0);
  assert.ok(metrics.netPnlPct < -6.67);
});

test('Audit 7-9: Breakeven trade: Gross P&L = 0, Net P&L = negative equal to charges', () => {
  // Buy 100 shares @ ₹150, sell @ ₹150
  const metrics = calculatePaperTradeNetMetrics(150, 100, 150, 140);

  assert.equal(metrics.grossPnlInr, 0.00);
  assert.equal(metrics.grossPnlPct, 0.00);
  assert.ok(metrics.totalChargesInr > 0);
  assert.equal(metrics.netPnlInr, -metrics.totalChargesInr);
  assert.ok(metrics.netPnlInr < 0, 'Net P&L must be negative');
});

test('Audit 7-9: Small profit turned into net loss by transaction costs', () => {
  // Buy 100 shares @ ₹150 (₹15,000), sell @ ₹150.20 (₹15,020)
  // Gross profit is +₹20.00
  // Total charges are ~₹33.05
  // Net P&L is -₹13.05
  const metrics = calculatePaperTradeNetMetrics(150, 100, 150.20, 140);

  assert.equal(metrics.grossPnlInr, 20.00);
  assert.ok(metrics.grossPnlInr > 0, 'Gross profit is positive');
  assert.ok(metrics.totalChargesInr > 20.00, 'Charges exceed gross profit');
  assert.ok(metrics.netPnlInr < 0, 'Net P&L is negative');
  assert.equal(metrics.netPnlInr, Number((20 - metrics.totalChargesInr).toFixed(2)));
});

test('Audit: Different quantities (1 share to 1,000 shares) and price values (₹5 to ₹30,000)', () => {
  // 1 share of high-priced stock @ ₹30,000
  const highPriced = calculatePaperTradeNetMetrics(30000, 1, 31000, 29000);
  assert.equal(highPriced.grossPnlInr, 1000);
  assert.ok(highPriced.totalChargesInr > 60); // 0.1% STT on 30k + 31k = 61 STT alone
  assert.ok(highPriced.netPnlInr > 900);

  // 1,000 shares of low-priced stock @ ₹5
  const pennyStock = calculatePaperTradeNetMetrics(5, 1000, 6, 4.5);
  assert.equal(pennyStock.grossPnlInr, 1000);
  assert.ok(pennyStock.totalChargesInr > 10);
  assert.ok(pennyStock.netPnlInr > 980);
});

test('Audit 10: Backward compatibility with historical records without charges fields', () => {
  // Historical record from disk created before charges were introduced:
  // has realizedPnlInr = 100 (which was the old gross calculation), and no grossPnlInr or charges fields
  const legacyRecord: Partial<PaperTrade> = {
    id: 'legacy-trade-1',
    symbol: 'INFY',
    sector: 'IT',
    strategyTag: 'Swing',
    status: 'CLOSED',
    quantity: 10,
    entryDate: '2026-11-01',
    entryPrice: 100,
    entryPriceSource: 'NSE_EOD',
    stopLoss: 90,
    targetPrice: 120,
    exitDate: '2026-11-10',
    exitPrice: 110,
    exitPriceSource: 'MANUAL',
    realizedPnlInr: 100, // Legacy stored gross value
    realizedPnlPct: 10,
    rMultiple: 1,
    notes: 'Legacy record without charges',
    createdAtUtc: '2026-11-01T10:00:00.000Z',
    closedAtUtc: '2026-11-10T10:00:00.000Z',
  };

  const sanitized = sanitizeIncomingPaperTrade(legacyRecord);
  assert.ok(sanitized, 'Sanitizer must accept legacy records');
  assert.equal(sanitized.grossPnlInr, 100);
  assert.equal(sanitized.totalChargesInr, 2.33);
  assert.equal(sanitized.netPnlInr, 97.67);
  assert.ok(sanitized.charges);
});

test('Audit: Portfolio aggregation correctly sums gross P&L, charges, and net P&L', async () => {
  const previousCwd = process.cwd();
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'paper-trade-portfolio-audit-'));
  const dataDirectory = path.join(temporaryRoot, 'data', 'research');
  const tradesFile = path.join(dataDirectory, 'paper_trades.json');
  fs.mkdirSync(dataDirectory, { recursive: true });

  // Trade 1: Big win
  const trade1 = createMockTrade({
    id: 't1',
    status: 'CLOSED',
    entryPrice: 100,
    stopLoss: 90,
    quantity: 10,
    exitPrice: 120,
    exitDate: '2026-12-05',
    exitPriceSource: 'MANUAL',
    closedAtUtc: '2026-12-05T10:00:00.000Z',
  });
  // Trade 2: Breakeven (turns into small loss due to charges)
  const trade2 = createMockTrade({
    id: 't2',
    status: 'CLOSED',
    entryPrice: 100,
    stopLoss: 90,
    quantity: 10,
    exitPrice: 100,
    exitDate: '2026-12-05',
    exitPriceSource: 'MANUAL',
    closedAtUtc: '2026-12-05T10:00:00.000Z',
  });
  // Trade 3: Loss
  const trade3 = createMockTrade({
    id: 't3',
    status: 'CLOSED',
    entryPrice: 100,
    stopLoss: 90,
    quantity: 10,
    exitPrice: 90,
    exitDate: '2026-12-05',
    exitPriceSource: 'MANUAL',
    closedAtUtc: '2026-12-05T10:00:00.000Z',
  });

  const cleaned1 = sanitizeIncomingPaperTrade(trade1)!;
  const cleaned2 = sanitizeIncomingPaperTrade(trade2)!;
  const cleaned3 = sanitizeIncomingPaperTrade(trade3)!;

  fs.writeFileSync(tradesFile, JSON.stringify({
    updatedAtUtc: '2026-12-08T10:00:00.000Z',
    trades: [cleaned1, cleaned2, cleaned3],
    deletedIds: [],
  }, null, 2), 'utf8');

  try {
    process.chdir(temporaryRoot);
    const summary = await listPaperPortfolioSummary({ fetchLive: false });

    assert.equal(summary.stats.totalTrades, 3);
    assert.equal(summary.stats.closedCount, 3);
    // Win rate: only trade1 is a win (net > 0). Trade 2 (breakeven - charges) is a loss.
    assert.equal(summary.stats.wins, 1);
    assert.equal(summary.stats.losses, 2);

    // Sum of gross P&L: 200 (t1) + 0 (t2) - 100 (t3) = +100
    assert.equal(summary.stats.totalGrossPnlInr, 100.00);

    // Sum of charges:
    const expectedCharges = Number(
      (cleaned1.totalChargesInr! + cleaned2.totalChargesInr! + cleaned3.totalChargesInr!).toFixed(2)
    );
    assert.equal(summary.stats.totalChargesInr, expectedCharges);

    // Net Realized P&L = Gross P&L - Total applicable charges
    const expectedNetRealized = Number((100.00 - expectedCharges).toFixed(2));
    assert.equal(summary.stats.netRealizedPnlInr, expectedNetRealized);
    assert.equal(summary.stats.totalRealizedPnlInr, expectedNetRealized);
  } finally {
    process.chdir(previousCwd);
    fs.rmSync(temporaryRoot, { recursive: true, force: true });
  }
});
