import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateSimpleRiskSizer } from './riskSizer.ts';

test('quick risk sizing preserves the existing risk-budget share formula for valid long levels', () => {
  assert.deepEqual(
    calculateSimpleRiskSizer({
      capitalInr: 100000,
      riskPercent: 1,
      entryPrice: 304,
      stopLoss: 290,
    }),
    {
      available: true,
      riskBudgetInr: 1000,
      buyQuantity: 71,
      positionValueInr: 21584,
    }
  );
});

test('quick risk sizing fails closed when capital, risk percent, entry, or stop is invalid', () => {
  const invalidInputs = [
    { capitalInr: -100000, riskPercent: 1, entryPrice: 304, stopLoss: 290 },
    { capitalInr: 100000, riskPercent: 0, entryPrice: 304, stopLoss: 290 },
    { capitalInr: 100000, riskPercent: 1, entryPrice: 0, stopLoss: 290 },
    { capitalInr: 100000, riskPercent: 1, entryPrice: 304, stopLoss: 0 },
    { capitalInr: Number.NaN, riskPercent: 1, entryPrice: 304, stopLoss: 290 },
  ];

  for (const input of invalidInputs) {
    assert.deepEqual(calculateSimpleRiskSizer(input), {
      available: false,
      riskBudgetInr: null,
      buyQuantity: null,
      positionValueInr: null,
    });
  }
});

test('quick risk sizing fails closed when stop loss is equal to or above entry', () => {
  for (const stopLoss of [304, 305]) {
    assert.deepEqual(
      calculateSimpleRiskSizer({
        capitalInr: 100000,
        riskPercent: 1,
        entryPrice: 304,
        stopLoss,
      }),
      {
        available: false,
        riskBudgetInr: null,
        buyQuantity: null,
        positionValueInr: null,
      }
    );
  }
});

test('quick risk sizing preserves exact whole-paise share counts across IEEE-754 decimal subtractions', () => {
  assert.deepEqual(
    calculateSimpleRiskSizer({
      capitalInr: 101000,
      riskPercent: 1,
      entryPrice: 110.2,
      stopLoss: 100.1,
    }),
    {
      available: true,
      riskBudgetInr: 1010,
      buyQuantity: 100,
      positionValueInr: 11020,
    }
  );
});
