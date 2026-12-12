import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveCalculatorSizing, resolveRiskCalculatorPriceValues } from './riskCalculatorPrefill.ts';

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
