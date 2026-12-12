import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeQuickPositionSizing,
  resolveCalculatorSizing,
  resolveRiskCalculatorPriceValues,
} from './riskCalculatorPrefill.ts';

test('risk calculator uses demonstration defaults only when no prefill is present', () => {
  assert.deepEqual(resolveRiskCalculatorPriceValues(), {
    entryPrice: 1175,
    stopLoss: 1095,
    targetPrice: 1360,
  });
  assert.deepEqual(resolveRiskCalculatorPriceValues(null), {
    entryPrice: 1175,
    stopLoss: 1095,
    targetPrice: 1360,
  });
});

test('risk calculator preserves zero/invalid prefills so backend validation can fail closed', () => {
  assert.deepEqual(
    resolveRiskCalculatorPriceValues({
      entryPrice: 0,
      stopLoss: 0,
      targetPrice: null,
    }),
    {
      entryPrice: 0,
      stopLoss: 0,
      targetPrice: null,
    }
  );
});

test('missing prefilled target clears any stale prior target instead of retaining it', () => {
  assert.deepEqual(
    resolveRiskCalculatorPriceValues({
      entryPrice: 300,
      stopLoss: 285,
    }),
    {
      entryPrice: 300,
      stopLoss: 285,
      targetPrice: null,
    }
  );
});

test('Radar supplies its actual capital and risk without overriding calculator position limits', () => {
  assert.deepEqual(resolveCalculatorSizing({ capital: 100000, riskPct: 0.5, radarShares: 2 }),
    { accountEquityInr: 100000, riskPerTradePct: 0.5 });
  assert.deepEqual(resolveCalculatorSizing(), { accountEquityInr: 1000000, riskPerTradePct: 1 });
});

test('computeQuickPositionSizing calculates exact risk budget shares, caps at 15% single position, and fails closed', () => {
  // Risk-limited sizing: 1,000,000 capital, 1% risk = ₹10,000 budget. Entry ₹500, Stop ₹450 => ₹50 risk/share => 200 shares (₹1,00,000 = 10% < 15% cap)
  const riskLimited = computeQuickPositionSizing({
    capitalInr: 1_000_000,
    riskPct: 1,
    entryPrice: 500,
    stopLoss: 450,
    targetPrice: 600,
  });
  assert.equal(riskLimited.valid, true);
  assert.equal(riskLimited.shares, 200);
  assert.equal(riskLimited.cappedBySinglePosition, false);
  assert.equal(riskLimited.rewardRiskRatio, 2);
  assert.equal(riskLimited.expectedProfitInr, 20_000);

  // Single-position capped sizing: tight 1% stop => raw risk shares 1000 > 15% cap (300 shares)
  const capped = computeQuickPositionSizing({
    capitalInr: 1_000_000,
    riskPct: 1,
    entryPrice: 500,
    stopLoss: 490,
    targetPrice: 530,
  });
  assert.equal(capped.valid, true);
  assert.equal(capped.rawSharesByRisk, 1000);
  assert.equal(capped.maxSharesBySingleCap, 300);
  assert.equal(capped.shares, 300);
  assert.equal(capped.cappedBySinglePosition, true);
  assert.equal(capped.rewardRiskRatio, 3);

  // Invalid stop >= entry fails closed
  const invalid = computeQuickPositionSizing({
    capitalInr: 1_000_000,
    riskPct: 1,
    entryPrice: 100,
    stopLoss: 105,
  });
  assert.equal(invalid.valid, false);
  assert.equal(invalid.shares, 0);

  // Whole-paise precision avoids 110.20 - 100.10 = 10.100000000000009 yielding 99 shares instead of 100
  const paiseExact = computeQuickPositionSizing({
    capitalInr: 101_000,
    riskPct: 1,
    entryPrice: 110.2,
    stopLoss: 100.1,
    targetPrice: 130.4,
  });
  assert.equal(paiseExact.valid, true);
  assert.equal(paiseExact.riskPerShare, 10.1);
  assert.equal(paiseExact.rawSharesByRisk, 100);
  assert.equal(paiseExact.shares, 100);
  assert.equal(paiseExact.rewardPerShare, 20.2);
  assert.equal(paiseExact.rewardRiskRatio, 2);
});

