import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSwingRadarTradePlan } from './swingRadarEngine.ts';
import { computeSupportResistance } from './swingBotEngine.ts';
import { normalizeCandlestickLevels } from '../src/utils/bhavcopyChartData.ts';

test('exact paise risk division respects budget and multiplier', () => {
  const input = { closePrice:20, setupType:'U_TURN_BOTTOM' as const, atr14:0.9, ema21:null, ema44:null, portfolioCapitalInr:27000, riskPct:1 };
  const plan = buildSwingRadarTradePlan(input);
  assert.ok(plan);
  assert.equal(plan.riskPerShare,1.35);
  assert.equal(plan.baseSuggestedQuantity,200);
  assert.equal(plan.maxRiskInr,270);
  assert.equal(buildSwingRadarTradePlan({...input,positionSizeMultiplier:0.5})?.suggestedQuantity,100);
  assert.equal(buildSwingRadarTradePlan({...input,portfolioCapitalInr:26900})?.suggestedQuantity,199);
});

test('clustered S1/R1 preserve the source date and label of the retained price', () => {
  const bars = Array.from({length:5}, (_,i) => ({
    date:'2026-12-0'+(i+1), open:100, close:100, volume:100,
    high:i===2?101.5:101, low:i===2?98.5:99
  }));
  const result = computeSupportResistance(100,bars);
  assert.deepEqual(result.swingSupports[0],{ price:99, date:bars[4].date, label:'Classic Pivot S1' });
  assert.deepEqual(result.swingResistances[0],{ price:101, date:bars[4].date, label:'Classic Pivot R1' });
  assert.equal(result.riskRewardToR1,1);
});

test('a custom target reward ratio retains Radar precision in chart labels', () => {
  const levels = normalizeCandlestickLevels({buyZoneLow:98,buyZoneHigh:101,stopLoss:95,target1:110,target2:112.35,target2RewardRisk:2.47});
  assert.equal(levels.target2Label,'Target 2 (1:2.47)');
});
