import type { AgentEventPriceContext } from './agentPriceContext.ts';
import type { NiftyBenchmarkBar } from './niftyRelativeStrength.ts';

export type AgentBenchmarkKind = 'MARKET_MOVE' | 'SECTOR_MOVE';
export type AgentBenchmarkStatus =
  | 'READY'
  | 'MISSING_EVENT_BAR'
  | 'MISSING_BASELINE_BAR'
  | 'AMBIGUOUS_EVENT_BAR'
  | 'AMBIGUOUS_BASELINE_BAR'
  | 'INVALID_PRICE_CONTEXT'
  | 'INVALID_SERIES'
  | 'UNVERIFIED_SECTOR_MAPPING';

export interface AgentBenchmarkSeries {
  benchmarkKind: AgentBenchmarkKind;
  benchmarkName: string;
  symbol: string;
  source: string;
  fetchedAtUtc: string;
  asOfDate: string;
  bars: ReadonlyArray<NiftyBenchmarkBar>;
  mappingVerified?: boolean;
}

export interface AgentBenchmarkContext {
  schemaVersion: 1;
  benchmarkKind: AgentBenchmarkKind;
  benchmarkName: string;
  benchmarkSymbol: string;
  source: string;
  sourceFetchedAtUtc: string | null;
  baselineSessionDate: string;
  eventSessionDate: string;
  baselineClose: number | null;
  eventSessionClose: number | null;
  returnPct: number | null;
  excessReturnPct: number | null;
  stockReturnPct: number;
  status: AgentBenchmarkStatus;
  interpretation: 'BENCHMARK_CONTROL_ONLY_NOT_CAUSAL';
}

function validDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\\d{4}-\\d{2}-\\d{2}$/.test(value)) return false;
  const d = new Date(value + 'T00:00:00.000Z');
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

function validUtc(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d{1,3})?Z$/.test(value)) return false;
  return Number.isFinite(Date.parse(value));
}

/**
 * Aligns benchmark movement to the exact baseline/event sessions already
 * established by the stock EOD price context. Never substitutes a nearby bar,
 * zero return, current quote, or future observation.
 */
export function buildAgentBenchmarkContext(
  price: Pick<AgentEventPriceContext,
    'baselineSessionDate' | 'eventSessionDate' | 'baselineClose' |
    'eventSessionReturnPct' | 'asOfSessionDate' | 'status'>,
  series: AgentBenchmarkSeries
): AgentBenchmarkContext {
  const base: AgentBenchmarkContext = {
    schemaVersion: 1,
    benchmarkKind: series.benchmarkKind,
    benchmarkName: series.benchmarkName,
    benchmarkSymbol: series.symbol,
    source: series.source,
    sourceFetchedAtUtc: validUtc(series.fetchedAtUtc) ? series.fetchedAtUtc : null,
    baselineSessionDate: price.baselineSessionDate || '',
    eventSessionDate: price.eventSessionDate || '',
    baselineClose: null,
    eventSessionClose: null,
    returnPct: null,
    excessReturnPct: null,
    stockReturnPct: typeof price.eventSessionReturnPct === 'number' && Number.isFinite(price.eventSessionReturnPct)
      ? price.eventSessionReturnPct : 0,
    status: 'INVALID_PRICE_CONTEXT',
    interpretation: 'BENCHMARK_CONTROL_ONLY_NOT_CAUSAL',
  };
  if (series.benchmarkKind === 'SECTOR_MOVE' && series.mappingVerified !== true) {
    return { ...base, status: 'UNVERIFIED_SECTOR_MAPPING' };
  }
  if (!validDate(price.baselineSessionDate) || !validDate(price.eventSessionDate) ||
      !validDate(price.asOfSessionDate) || price.eventSessionDate > price.asOfSessionDate ||
      price.baselineSessionDate >= price.eventSessionDate ||
      price.status !== 'READY' && price.status !== 'PARTIAL' ||
      typeof price.eventSessionReturnPct !== 'number' || !Number.isFinite(price.eventSessionReturnPct)) {
    return base;
  }
  if (!Array.isArray(series.bars) || !validDate(series.asOfDate) ||
      series.asOfDate < price.eventSessionDate || !series.source.trim() ||
      !series.benchmarkName.trim() || !series.symbol.trim()) {
    return { ...base, status: 'INVALID_SERIES' };
  }
  const byDate = new Map<string, number | null>();
  for (const bar of series.bars) {
    if (!bar || !validDate(bar.date) || bar.date > price.asOfSessionDate) continue;
    const close = typeof bar.close === 'number' && Number.isFinite(bar.close) && bar.close > 0
      ? bar.close : null;
    if (byDate.has(bar.date)) {
      const prior = byDate.get(bar.date) ?? null;
      if (prior === null || close === null || prior !== close) byDate.set(bar.date, null);
    } else byDate.set(bar.date, close);
  }
  if (!byDate.has(price.baselineSessionDate)) return { ...base, status: 'MISSING_BASELINE_BAR' };
  if (!byDate.has(price.eventSessionDate)) return { ...base, status: 'MISSING_EVENT_BAR' };
  const baseline = byDate.get(price.baselineSessionDate);
  const eventClose = byDate.get(price.eventSessionDate);
  if (baseline === null) return { ...base, status: 'AMBIGUOUS_BASELINE_BAR' };
  if (eventClose === null) return { ...base, status: 'AMBIGUOUS_EVENT_BAR' };
  if (baseline === undefined || eventClose === undefined || baseline <= 0) {
    return { ...base, status: 'INVALID_SERIES' };
  }
  const ret = Number((((eventClose - baseline) / baseline) * 100).toFixed(2));
  return {
    ...base,
    baselineClose: baseline,
    eventSessionClose: eventClose,
    returnPct: ret,
    excessReturnPct: Number((price.eventSessionReturnPct - ret).toFixed(2)),
    status: 'READY',
  };
}
