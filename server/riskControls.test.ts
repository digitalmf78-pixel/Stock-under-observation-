import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateRiskControls } from './riskControls.ts';
import type { RiskInput } from '../src/types/trading.ts';

function makeRiskInput(overrides: Partial<RiskInput> = {}): RiskInput {
  return {
    symbol: 'BEL',
    accountEquityInr: 100000,
    riskPerTradePct: 1,
    maxSinglePositionPct: 15,
    maxSectorExposurePct: 30,
    maxTotalExposurePct: 75,
    maxStopDistancePct: 8,
    currentTotalExposurePct: 20,
    currentSectorExposurePct: 0,
    maxOpenPositions: 8,
    currentOpenPositions: 2,
    entryPrice: 100,
    stopLoss: 95,
    targetPrice: 110,
    ...overrides,
  };
}

test('risk controls calculate share count, actual risk, and reward:risk consistently for valid long levels', () => {
  const result = evaluateRiskControls(makeRiskInput());

  assert.equal(result.status, 'PASS');
  assert.equal(result.stopDistanceInr, 5);
  assert.equal(result.stopDistancePct, 5);
  assert.equal(result.riskBudgetInr, 1000);
  assert.equal(result.rawSharesByRisk, 200);
  assert.equal(result.maxSharesBySingleCap, 150);
  assert.equal(result.recommendedShares, 150);
  assert.equal(result.positionValueInr, 15000);
  assert.equal(result.actualRiskInr, 750);
  assert.equal(result.rewardRiskRatio, 2);
  assert.equal(result.potentialProfitInr, 1500);
});

test('risk controls fail closed when required values are invalid or stop is not below entry', () => {
  const invalidInputs = [
    makeRiskInput({ accountEquityInr: 0 }),
    makeRiskInput({ riskPerTradePct: -1 }),
    makeRiskInput({ entryPrice: 0 }),
    makeRiskInput({ stopLoss: 0 }),
    makeRiskInput({ stopLoss: 100 }),
    makeRiskInput({ stopLoss: 101 }),
    makeRiskInput({ maxOpenPositions: 2.5 }),
    makeRiskInput({ currentOpenPositions: 1.5 }),
  ];

  for (const input of invalidInputs) {
    const result = evaluateRiskControls(input);
    assert.equal(result.status, 'WAIT_FOR_DATA');
    assert.equal(result.recommendedShares, 0);
    assert.equal(result.rewardRiskRatio, null);
    assert.equal(result.potentialProfitInr, null);
  }
});

test('risk controls reject stop distances beyond configured maximum and do not return deployable shares', () => {
  const result = evaluateRiskControls(makeRiskInput({ stopLoss: 90 }));

  assert.equal(result.status, 'REJECT_STOP_TOO_WIDE');
  assert.equal(result.recommendedShares, 0);
  assert.equal(result.positionValueInr, 0);
  assert.equal(result.actualRiskInr, 0);
});

test('risk controls leave reward:risk unavailable when target is not above entry', () => {
  for (const targetPrice of [100, 95, null]) {
    const result = evaluateRiskControls(makeRiskInput({ targetPrice }));
    assert.equal(result.status, 'PASS');
    assert.equal(result.rewardRiskRatio, null);
    assert.equal(result.potentialProfitInr, null);
  }
});

test('exact paise risk sizing keeps the final share without exceeding the budget', () => {
  const input = makeRiskInput({ accountEquityInr: 27000, entryPrice: 20, stopLoss: 18.65, targetPrice: 22.70 });
  const result = evaluateRiskControls(input);
  assert.equal(result.rawSharesByRisk, 200);
  assert.equal(result.recommendedShares, 200);
  assert.equal(result.actualRiskInr, 270);
  assert.equal(evaluateRiskControls({ ...input, accountEquityInr: 26999 }).recommendedShares, 199);
  assert.equal(evaluateRiskControls({ ...input, stopLoss: 18.649 }).recommendedShares, 199);
});
