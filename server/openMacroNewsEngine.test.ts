import test from 'node:test';
import assert from 'node:assert/strict';
import { buildMacroDashboardCacheKey } from './openMacroNewsEngine.ts';

test('macro dashboard cache key is stable for identical scanner inputs', () => {
  const first = buildMacroDashboardCacheKey({
    marketSentimentScore: 62,
    ema21BreadthPct: 71.5,
  });
  const second = buildMacroDashboardCacheKey({
    marketSentimentScore: 62,
    ema21BreadthPct: 71.5,
  });

  assert.equal(first, second);
});

test('macro dashboard cache key changes when market sentiment changes', () => {
  const baseline = buildMacroDashboardCacheKey({
    marketSentimentScore: 62,
    ema21BreadthPct: 71.5,
  });
  const changedSentiment = buildMacroDashboardCacheKey({
    marketSentimentScore: 29,
    ema21BreadthPct: 71.5,
  });

  assert.notEqual(baseline, changedSentiment);
});

test('macro dashboard cache key changes when EMA21 breadth changes', () => {
  const baseline = buildMacroDashboardCacheKey({
    marketSentimentScore: 62,
    ema21BreadthPct: 71.5,
  });
  const changedBreadth = buildMacroDashboardCacheKey({
    marketSentimentScore: 62,
    ema21BreadthPct: 54.2,
  });

  assert.notEqual(baseline, changedBreadth);
});

test('macro dashboard cache key distinguishes unavailable inputs from zero', () => {
  const unavailable = buildMacroDashboardCacheKey({
    marketSentimentScore: null,
    ema21BreadthPct: null,
  });
  const zero = buildMacroDashboardCacheKey({
    marketSentimentScore: 0,
    ema21BreadthPct: 0,
  });

  assert.notEqual(unavailable, zero);
});
