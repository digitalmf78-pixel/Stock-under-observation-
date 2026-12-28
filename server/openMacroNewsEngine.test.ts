import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMacroDashboardCacheKey,
  MacroDashboardCacheStore,
  classifyMacroHeadline,
  isMacroItemFreshForSectorImpact,
  buildFreshMacroSectorImpacts,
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
  const futureCache = new MacroDashboardCacheStore();
  futureCache.setCached(baselineKey, dashboard, 2_000);
  assert.equal(futureCache.getCached(baselineKey, 1_500, 1_000), null);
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

test('macro geopolitical country mentions do not create directional sector impacts', () => {
  const result = classifyMacroHeadline('Iran and Israel discuss regional diplomatic relations');
  assert.equal(result.category, 'GEOPOLITICAL');
  assert.deepEqual(result.positiveSectors, []);
  assert.deepEqual(result.negativeSectors, []);
  const borderMention = classifyMacroHeadline('India-Pakistan border tension remains a concern in regional talks');
  assert.deepEqual(borderMention.positiveSectors, []);
  assert.deepEqual(borderMention.negativeSectors, []);
});

test('macro geopolitical escalation language may match the narrow event-state rule', () => {
  const result = classifyMacroHeadline('Iran launches missile strikes amid Middle East escalation');
  assert.equal(result.matchedRule, 'Middle East Conflict Matrix');
  assert.ok(result.negativeSectors.length > 0);
  assert.ok(result.positiveSectors.length > 0);
});

test('ceasefire and de-escalation wording do not inherit conflict sector impacts', () => {
  for (const title of [
    'Middle East ceasefire agreement announced after talks',
    'Israel and Iran de-escalate border tensions',
  ]) {
    const result = classifyMacroHeadline(title);
    assert.deepEqual(result.positiveSectors, []);
    assert.deepEqual(result.negativeSectors, []);
  }
});

test('macro sector-impact freshness excludes missing, invalid, stale and future timestamps', () => {
  const now = Date.parse('2026-12-28T12:00:00.000Z');
  assert.equal(isMacroItemFreshForSectorImpact({ publishedAtUtc: '' }, now), false);
  assert.equal(isMacroItemFreshForSectorImpact({ publishedAtUtc: 'not-a-date' }, now), false);
  assert.equal(isMacroItemFreshForSectorImpact({ publishedAtUtc: '2026-12-01T12:00:00.000Z' }, now), false);
  assert.equal(isMacroItemFreshForSectorImpact({ publishedAtUtc: '2026-12-29T12:00:00.000Z' }, now), false);
  assert.equal(isMacroItemFreshForSectorImpact({ publishedAtUtc: '2026-12-27T12:00:00.000Z' }, now), true);
});

test('latest in-memory dashboard is reusable only for matching fresh cache key', () => {
  const cache = new MacroDashboardCacheStore();
  const firstKey = key(62, 71.5);
  const otherKey = key(29, 71.5);
  const dashboard = makeDashboard('FIRST');
  cache.setCached(firstKey, dashboard, 1_000);
  assert.equal(cache.getLatest(firstKey, 1_500, 1_000), dashboard);
  assert.equal(cache.getLatest(otherKey, 1_500, 1_000), null);
  assert.equal(cache.getLatest(firstKey, 2_000, 1_000), null);
  assert.equal(cache.getLatest(firstKey, 900, 1_000), null);
});


test('fresh-only macro aggregation excludes stale and undated items but keeps fresh sector evidence', () => {
  const now = Date.parse('2026-12-29T00:00:00.000Z');
  const base = {
    url: 'https://example.com/news', source: 'Wire', category: 'GEOPOLITICAL' as const,
    horizon: 'STRUCTURAL' as const, matchedRule: 'Middle East Conflict Matrix',
    negativeSectors: ['Aviation'], positiveSectors: ['Defence'], sentiment: 'NEGATIVE' as const,
  };
  const items = [
    { ...base, title: 'Fresh event', publishedAtUtc: '2026-12-28T00:00:00.000Z' },
    { ...base, title: 'Old event', publishedAtUtc: '2026-12-01T00:00:00.000Z' },
    { ...base, title: 'Undated event', publishedAtUtc: '' },
  ] as MacroNewsDashboardResponse['newsItems'];
  const result = buildFreshMacroSectorImpacts(items, now);
  assert.equal(result.sectorImpacts.length, 2);
  assert.equal(result.sectorImpacts.find((item) => item.sector === 'Aviation')?.negativeHits, 1);
  assert.equal(result.sectorImpacts.find((item) => item.sector === 'Defence')?.positiveHits, 1);
  assert.deepEqual(result.geopoliticalAlerts, ['Middle East Conflict Matrix: Fresh event']);
});
