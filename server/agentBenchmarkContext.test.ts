import assert from 'node:assert/strict';
import test from 'node:test';
import { buildAgentBenchmarkContext, type AgentBenchmarkSeries } from './agentBenchmarkContext.ts';

const price = {
  baselineSessionDate: '2026-12-01',
  eventSessionDate: '2026-12-02',
  sourceEventTimeUtc: '2026-12-02T03:00:00.000Z',
  eventSessionReturnPct: 3,
  asOfSessionDate: '2026-12-08',
  status: 'READY' as const,
};
const series = (overrides: Partial<AgentBenchmarkSeries> = {}): AgentBenchmarkSeries => ({
  benchmarkKind: 'MARKET_MOVE',
  benchmarkName: 'NIFTY 50',
  symbol: '^NSEI',
  source: 'Yahoo Finance',
  fetchedAtUtc: '2026-12-08T12:00:00.000Z',
  asOfDate: '2026-12-08',
  bars: [
    { date: '2026-12-01', close: 25000 },
    { date: '2026-12-02', close: 25250 },
    { date: '2026-12-03', close: 25300 },
  ],
  ...overrides,
});

test('aligns market return to exact stock baseline and event sessions', () => {
  const result = buildAgentBenchmarkContext(price, series());
  assert.equal(result.status, 'READY');
  assert.equal(result.returnPct, 1);
  assert.equal(result.excessReturnPct, 2);
  assert.equal(result.interpretation, 'BENCHMARK_CONTROL_ONLY_NOT_CAUSAL');
});

test('does not use a nearby session when the exact event bar is missing', () => {
  const result = buildAgentBenchmarkContext(price, series({
    bars: [{ date: '2026-12-01', close: 25000 }, { date: '2026-12-03', close: 25300 }],
  }));
  assert.equal(result.status, 'MISSING_EVENT_BAR');
  assert.equal(result.returnPct, null);
});

test('missing baseline remains unavailable', () => {
  const result = buildAgentBenchmarkContext(price, series({
    bars: [{ date: '2026-12-02', close: 25250 }],
  }));
  assert.equal(result.status, 'MISSING_BASELINE_BAR');
  assert.equal(result.returnPct, null);
});

test('duplicate event-session rows fail closed even if their values match', () => {
  const result = buildAgentBenchmarkContext(price, series({
    bars: [
      { date: '2026-12-01', close: 25000 },
      { date: '2026-12-02', close: 25250 },
      { date: '2026-12-02', close: 25250 },
    ],
  }));
  assert.equal(result.status, 'AMBIGUOUS_EVENT_BAR');
  assert.equal(result.returnPct, null);
});

test('future benchmark bars are excluded by stock price-context as-of cutoff', () => {
  const result = buildAgentBenchmarkContext(price, series({
    bars: [
      { date: '2026-12-01', close: 25000 },
      { date: '2026-12-02', close: 25250 },
      { date: '2026-12-09', close: 30000 },
    ],
  }));
  assert.equal(result.status, 'READY');
  assert.equal(result.returnPct, 1);
});

test('unverified sector mapping cannot produce a sector benchmark control', () => {
  const result = buildAgentBenchmarkContext(price, series({
    benchmarkKind: 'SECTOR_MOVE',
    benchmarkName: 'NIFTY IT',
    symbol: '^CNXIT',
    mappingVerified: false,
  }));
  assert.equal(result.status, 'UNVERIFIED_SECTOR_MAPPING');
  assert.equal(result.returnPct, null);
});

test('verified sector mapping uses the same exact-session alignment', () => {
  const result = buildAgentBenchmarkContext(price, series({
    benchmarkKind: 'SECTOR_MOVE',
    benchmarkName: 'NIFTY IT',
    symbol: '^CNXIT',
    mappingVerified: true,
    classificationSnapshotVerified: true,
    classificationSource: 'EXISTING_NSE_SCANNER_PROVIDER_SECTOR',
    classificationAsOfDate: '2026-12-01',
    classificationSourceUpdatedAtUtc: '2026-12-01T12:00:00.000Z',
    bars: [
      { date: '2026-12-01', close: 40000 },
      { date: '2026-12-02', close: 40400 },
    ],
  }));
  assert.equal(result.status, 'READY');
  assert.equal(result.returnPct, 1);
  assert.equal(result.excessReturnPct, 2);
});

test('invalid dates and non-ready stock price context fail closed', () => {
  assert.equal(buildAgentBenchmarkContext({ ...price, eventSessionDate: '2026-02-30' }, series()).status, 'INVALID_PRICE_CONTEXT');
  assert.equal(buildAgentBenchmarkContext({ ...price, status: 'AWAITING_PRICE_SESSION' }, series()).status, 'INVALID_PRICE_CONTEXT');
});

test('invalid benchmark close does not become a zero return', () => {
  const result = buildAgentBenchmarkContext(price, series({
    bars: [
      { date: '2026-12-01', close: 25000 },
      { date: '2026-12-02', close: Number.NaN },
    ],
  }));
  assert.equal(result.status, 'AMBIGUOUS_EVENT_BAR');
  assert.equal(result.returnPct, null);
});

test('rejects missing or invalid benchmark fetch provenance even when bars exist', () => {
  const result = buildAgentBenchmarkContext(price, series({ fetchedAtUtc: '' }));
  assert.equal(result.status, 'INVALID_SERIES');
  assert.equal(result.returnPct, null);
});

test('rejects malformed runtime series metadata without throwing', () => {
  const malformed = { ...series(), source: 42 } as unknown as AgentBenchmarkSeries;
  const result = buildAgentBenchmarkContext(price, malformed);
  assert.equal(result.status, 'INVALID_SERIES');
  assert.equal(result.returnPct, null);
});


test('sector index mapping alone is insufficient without same-session Scanner classification provenance', () => {
  const result = buildAgentBenchmarkContext(price, series({
    benchmarkKind: 'SECTOR_MOVE',
    benchmarkName: 'NIFTY IT',
    symbol: 'NIFTY IT',
    mappingVerified: true,
    classificationSnapshotVerified: false,
    bars: [
      { date: '2026-12-01', close: 40000 },
      { date: '2026-12-02', close: 40400 },
    ],
  }));
  assert.equal(result.status, 'UNVERIFIED_SECTOR_MAPPING');
  assert.equal(result.returnPct, null);
});
