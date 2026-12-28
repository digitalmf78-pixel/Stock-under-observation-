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
  mappingVersion?: string;
  mappingSourceUrl?: string;
  classificationSnapshotVerified?: boolean;
  classificationSource?: string;
  classificationAsOfDate?: string | null;
  classificationSourceUpdatedAtUtc?: string | null;
}

export interface AgentBenchmarkContext {
  schemaVersion: 1;
  benchmarkKind: AgentBenchmarkKind;
  benchmarkName: string;
  benchmarkSymbol: string;
  source: string;
  sourceFetchedAtUtc: string | null;
  mappingVersion?: string | null;
  mappingSourceUrl?: string | null;
  classificationSnapshotVerified?: boolean;
  classificationSource?: string | null;
  classificationAsOfDate?: string | null;
  classificationSourceUpdatedAtUtc?: string | null;
  baselineSessionDate: string;
  eventSessionDate: string;
  baselineClose: number | null;
  eventSessionClose: number | null;
  returnPct: number | null;
  excessReturnPct: number | null;
  stockReturnPct: number | null;
  status: AgentBenchmarkStatus;
  interpretation: 'BENCHMARK_CONTROL_ONLY_NOT_CAUSAL';
}

function validDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(value + 'T00:00:00.000Z');
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

function validUtc(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)) return false;
  return Number.isFinite(Date.parse(value));
}

/** Exact event-session benchmark comparison; no nearest-bar or zero fallback. */
export function buildAgentBenchmarkContext(
  price: Pick<AgentEventPriceContext,
    'baselineSessionDate' | 'eventSessionDate' | 'eventSessionReturnPct' |
    'asOfSessionDate' | 'status' | 'sourceEventTimeUtc'>,
  series: AgentBenchmarkSeries
): AgentBenchmarkContext {
  const stockReturn = typeof price?.eventSessionReturnPct === 'number' &&
    Number.isFinite(price.eventSessionReturnPct) ? price.eventSessionReturnPct : null;
  const benchmarkKind: AgentBenchmarkKind =
    series?.benchmarkKind === 'MARKET_MOVE' || series?.benchmarkKind === 'SECTOR_MOVE'
      ? series.benchmarkKind : 'MARKET_MOVE';
  const benchmarkName = typeof series?.benchmarkName === 'string' ? series.benchmarkName : '';
  const benchmarkSymbol = typeof series?.symbol === 'string' ? series.symbol : '';
  const source = typeof series?.source === 'string' ? series.source : '';
  const sourceFetchedAtUtc = validUtc(series?.fetchedAtUtc) ? series.fetchedAtUtc : null;
  const classificationSourceUpdatedAtUtc = series?.classificationSourceUpdatedAtUtc;
  const sourceEventTimeUtc = price.sourceEventTimeUtc;
  const base: AgentBenchmarkContext = {
    schemaVersion: 1,
    benchmarkKind,
    benchmarkName,
    benchmarkSymbol,
    source,
    sourceFetchedAtUtc,
    mappingVersion: typeof series?.mappingVersion === 'string' ? series.mappingVersion : null,
    mappingSourceUrl: typeof series?.mappingSourceUrl === 'string' ? series.mappingSourceUrl : null,
    classificationSnapshotVerified: series?.classificationSnapshotVerified === true,
    classificationSource: typeof series?.classificationSource === 'string' ? series.classificationSource : null,
    classificationAsOfDate: typeof series?.classificationAsOfDate === 'string' ? series.classificationAsOfDate : null,
    classificationSourceUpdatedAtUtc: typeof series?.classificationSourceUpdatedAtUtc === 'string' ? series.classificationSourceUpdatedAtUtc : null,
    baselineSessionDate: price.baselineSessionDate || '',
    eventSessionDate: price.eventSessionDate || '',
    baselineClose: null,
    eventSessionClose: null,
    returnPct: null,
    excessReturnPct: null,
    stockReturnPct: stockReturn,
    status: 'INVALID_PRICE_CONTEXT',
    interpretation: 'BENCHMARK_CONTROL_ONLY_NOT_CAUSAL',
  };
  if (benchmarkKind === 'SECTOR_MOVE' && (series?.mappingVerified !== true || series?.classificationSnapshotVerified !== true ||
      !validDate(price.baselineSessionDate) || series?.classificationAsOfDate !== price.baselineSessionDate ||
      !validUtc(classificationSourceUpdatedAtUtc) || !validUtc(sourceEventTimeUtc) ||
      Date.parse(classificationSourceUpdatedAtUtc) > Date.parse(sourceEventTimeUtc))) {
    return { ...base, status: 'UNVERIFIED_SECTOR_MAPPING' };
  }
  if (!validDate(price.baselineSessionDate) || !validDate(price.eventSessionDate) ||
      !validDate(price.asOfSessionDate) || price.eventSessionDate > price.asOfSessionDate ||
      price.baselineSessionDate >= price.eventSessionDate ||
      (price.status !== 'READY' && price.status !== 'PARTIAL') || stockReturn === null) {
    return base;
  }
  if (!series || (series.benchmarkKind !== 'MARKET_MOVE' && series.benchmarkKind !== 'SECTOR_MOVE') ||
      !Array.isArray(series.bars) || !validDate(series.asOfDate) ||
      series.asOfDate < price.eventSessionDate || !source.trim() ||
      !benchmarkName.trim() || !benchmarkSymbol.trim() || !sourceFetchedAtUtc) {
    return { ...base, status: 'INVALID_SERIES' };
  }
  const byDate = new Map<string, number | null>();
  for (const bar of series.bars) {
    if (!bar || !validDate(bar.date) || bar.date > price.asOfSessionDate) continue;
    const close = typeof bar.close === 'number' && Number.isFinite(bar.close) && bar.close > 0
      ? bar.close : null;
    if (byDate.has(bar.date)) byDate.set(bar.date, null);
    else byDate.set(bar.date, close);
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
    excessReturnPct: Number((stockReturn - ret).toFixed(2)),
    status: 'READY',
  };
}
