import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMacroDashboardCacheKey,
  MacroDashboardCacheStore,
} from './openMacroNewsEngine.ts';
import type { MacroNewsDashboardResponse } from '../src/types/trading.ts';

function makeDashboard(label: string): MacroNewsDashboardResponse {
  return { regime: { regimeVerdict: label } } as unknown as MacroNewsDashboardResponse;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const key = (marketSentimentScore: number | null, ema21BreadthPct: number | null) =>
  buildMacroDashboardCacheKey({ marketSentimentScore, ema21BreadthPct });

test('macro dashboard cache key is stable for identical scanner inputs', () => {
  assert.equal(key(62, 71.5), key(62, 71.5));
});

test('macro dashboard cache key changes when market sentiment or EMA21 breadth changes', () => {
  assert.notEqual(key(62, 71.5), key(29, 71.5));
  assert.notEqual(key(62, 71.5), key(62, 54.2));
});

test('macro dashboard cache key distinguishes unavailable inputs from zero', () => {
  assert.notEqual(key(null, null), key(0, 0));
});

test('production cache store returns cached data only for matching inputs within TTL', () => {
  const cache = new MacroDashboardCacheStore();
  const baselineKey = key(62, 71.5);
  const dashboard = makeDashboard('BASELINE');
  cache.setCached(baselineKey, dashboard, 1_000);

  assert.equal(cache.getCached(baselineKey, 1_500, 1_000), dashboard);
  assert.equal(cache.getCached(key(29, 71.5), 1_500, 1_000), null);
  assert.equal(cache.getCached(key(62, 54.2), 1_500, 1_000), null);
  assert.equal(cache.getCached(baselineKey, 2_000, 1_000), null);
});

test('production cache store deduplicates only in-flight requests with matching inputs', () => {
  const cache = new MacroDashboardCacheStore();
  const baseline = deferred<MacroNewsDashboardResponse>();
  const changed = deferred<MacroNewsDashboardResponse>();

  cache.setInFlight(key(62, 71.5), baseline.promise);
  cache.setInFlight(key(29, 71.5), changed.promise);

  assert.equal(cache.getInFlight(key(29, 71.5)), changed.promise);
  assert.equal(cache.getInFlight(key(62, 71.5)), null);
  assert.equal(cache.getInFlight(key(62, 54.2)), null);
});

test('older in-flight completion cannot clear a newer request', () => {
  const cache = new MacroDashboardCacheStore();
  const older = deferred<MacroNewsDashboardResponse>();
  const newer = deferred<MacroNewsDashboardResponse>();

  cache.setInFlight(key(62, 71.5), older.promise);
  cache.setInFlight(key(29, 71.5), newer.promise);
  cache.clearInFlightIfCurrent(older.promise);

  assert.equal(cache.getInFlight(key(29, 71.5)), newer.promise);
  cache.clearInFlightIfCurrent(newer.promise);
  assert.equal(cache.getInFlight(key(29, 71.5)), null);
});
