import assert from 'node:assert/strict';
import test from 'node:test';
import {
  calculateNseDeliveryCharges,
  calculatePaperTradeNetMetrics,
  DEFAULT_NSE_DELIVERY_CHARGES_CONFIG,
} from './paperTradeCharges.ts';

test('NSE Cash Delivery: calculates accurate breakdown for profitable trade with zero-brokerage discount model', () => {
  // Buy 100 shares @ ₹100 = ₹10,000 turnover
  // Sell 100 shares @ ₹120 = ₹12,000 turnover
  // Total turnover = ₹22,000
  const charges = calculateNseDeliveryCharges(100, 120, 100);

  assert.equal(charges.buyTurnover, 10000);
  assert.equal(charges.sellTurnover, 12000);
  assert.equal(charges.totalTurnover, 22000);

  // 1. Brokerage default is ₹0 (Discount delivery)
  assert.equal(charges.brokerage, 0);

  // 2. STT: 0.1% Buy (₹10.00) + 0.1% Sell (₹12.00) = ₹22.00
  assert.equal(charges.buyLeg.stt, 10);
  assert.equal(charges.sellLeg.stt, 12);
  assert.equal(charges.stt, 22);

  // 3. NSE Txn Charges (0.00297% uniform Oct 2024):
  // Buy: 10000 * 0.0000297 = 0.30
  // Sell: 12000 * 0.0000297 = 0.36
  assert.equal(charges.buyLeg.exchangeTxnCharges, 0.30);
  assert.equal(charges.sellLeg.exchangeTxnCharges, 0.36);
  assert.equal(charges.exchangeTxnCharges, 0.66);

  // 4. SEBI Turnover Charges (0.0001% = ₹10/Cr):
  // Buy: 10000 * 0.000001 = 0.01
  // Sell: 12000 * 0.000001 = 0.012 -> 0.01
  // Total = 0.02
  assert.equal(charges.sebiCharges, 0.02);

  // 5. Stamp Duty: 0.015% on BUY side only:
  // Buy: 10000 * 0.00015 = 1.50
  // Sell: 0
  assert.equal(charges.buyLeg.stampDuty, 1.50);
  assert.equal(charges.sellLeg.stampDuty, 0);
  assert.equal(charges.stampDuty, 1.50);

  // 6. GST: 18% on (Brokerage + NSE + SEBI):
  // Buy Leg Base = 0.31 -> 18% of 0.31 = 0.0558 -> 0.06
  // Sell Leg Base = 0.372 -> 18% of 0.372 = 0.06696 -> 0.07
  // Total GST = 0.06 + 0.07 = 0.13
  // STT (22) and Stamp Duty (1.50) are statutory taxes and EXEMPT from GST
  assert.equal(charges.buyLeg.gst, 0.06);
  assert.equal(charges.sellLeg.gst, 0.07);
  assert.equal(charges.gst, 0.13);

  // Total Charges:
  // 0 + 22.00 + 0.66 + 0.02 + 1.50 + 0.13 = 24.31
  assert.equal(charges.totalCharges, 24.31);

  // Check Net Realized Metrics:
  const metrics = calculatePaperTradeNetMetrics(100, 100, 120, 90);
  assert.equal(metrics.grossPnlInr, 2000.00); // (120 - 100) * 100
  assert.equal(metrics.grossPnlPct, 20.00);
  assert.equal(metrics.totalChargesInr, 24.31);
  assert.equal(metrics.netPnlInr, 1975.69); // 2000 - 24.31
  assert.equal(metrics.netPnlPct, 19.76); // (1975.69 / 10000) * 100
  assert.equal(metrics.grossRMultiple, 2.0); // 20 / 10
  assert.equal(metrics.netRMultiple, 1.98); // 1975.69 / 1000
});

test('NSE Cash Delivery: losing trade accumulates charges on both legs increasing net loss', () => {
  // Buy 100 shares @ ₹100 = ₹10,000 turnover
  // Sell 100 shares @ ₹90 = ₹9,000 turnover
  const metrics = calculatePaperTradeNetMetrics(100, 100, 90, 90);

  assert.equal(metrics.grossPnlInr, -1000.00);
  assert.equal(metrics.grossPnlPct, -10.00);
  assert.ok(metrics.totalChargesInr > 0);
  // Net loss is strictly deeper than gross loss
  assert.ok(metrics.netPnlInr < metrics.grossPnlInr);
  assert.equal(metrics.netPnlInr, Number((-1000 - metrics.totalChargesInr).toFixed(2)));
});

test('NSE Cash Delivery: breakeven trade (gross = 0) yields net loss equal to total charges', () => {
  // Buy 100 shares @ ₹100, sell 100 shares @ ₹100
  const metrics = calculatePaperTradeNetMetrics(100, 100, 100, 95);

  assert.equal(metrics.grossPnlInr, 0);
  assert.equal(metrics.grossPnlPct, 0);
  assert.ok(metrics.totalChargesInr > 0);
  assert.equal(metrics.netPnlInr, -metrics.totalChargesInr);
  assert.ok(metrics.netPnlInr < 0);
});

test('NSE Cash Delivery: small gross profit is turned into net loss by statutory costs', () => {
  // Buy 100 shares @ ₹100 (₹10,000), sell @ ₹100.10 (₹10,010)
  // Gross profit = +₹10.00
  // Total charges are ~₹22.24
  // Net P&L is negative (-₹12.24)
  const metrics = calculatePaperTradeNetMetrics(100, 100, 100.10, 95);

  assert.equal(metrics.grossPnlInr, 10.00);
  assert.ok(metrics.grossPnlInr > 0, 'Gross P&L is positive');
  assert.ok(metrics.netPnlInr < 0, 'Net P&L is negative after charges');
  assert.equal(metrics.netPnlInr, Number((10 - metrics.totalChargesInr).toFixed(2)));
});

test('NSE Cash Delivery: different quantities (1 share vs 1,000 shares) and high-value share', () => {
  // 1 share of MRF at ₹1,00,000
  const mrf = calculatePaperTradeNetMetrics(100000, 1, 105000, 95000);
  assert.equal(mrf.grossPnlInr, 5000);
  assert.ok(mrf.totalChargesInr > 200); // 0.1% STT on 100k + 105k = 205 STT alone
  assert.ok(mrf.netPnlInr > 0);

  // 1,000 shares of low-priced stock at ₹10
  const smallCap = calculatePaperTradeNetMetrics(10, 1000, 11, 9);
  assert.equal(smallCap.grossPnlInr, 1000);
  assert.ok(smallCap.totalChargesInr > 0);
  assert.ok(smallCap.netPnlInr < smallCap.grossPnlInr);
});

test('NSE Cash Delivery: configurable brokerage models and DP charges', () => {
  // Flat ₹20 per executed order leg + ₹15.93 DP charge on sell
  const custom = calculatePaperTradeNetMetrics(100, 100, 110, 90, {
    brokerageModel: 'FLAT_PER_ORDER',
    flatBrokeragePerOrderInr: 20,
    dpChargesInr: 15.93,
  });

  assert.equal(custom.charges.brokerage, 40); // ₹20 buy + ₹20 sell
  assert.equal(custom.charges.dpCharges, 15.93);
  // GST now covers (40 brokerage + exchange fees + sebi fees)
  assert.ok(custom.charges.gst > 7.20); // 18% of >= 40
  assert.equal(custom.charges.buyLeg.brokerage, 20);
  assert.equal(custom.charges.sellLeg.brokerage, 20);
  assert.equal(custom.charges.sellLeg.dpCharges, 15.93);
});

test('NSE Cash Delivery: input validations reject invalid, negative or non-integer quantities', () => {
  assert.throws(() => calculateNseDeliveryCharges(100, 110, 1.5), /whole share quantity/);
  assert.throws(() => calculateNseDeliveryCharges(100, 110, -10), /positive whole share quantity/);
  assert.throws(() => calculateNseDeliveryCharges(0, 110, 10), /positive entry\/exit prices/);
  assert.throws(() => calculateNseDeliveryCharges(100, -5, 10), /positive entry\/exit prices/);
});
