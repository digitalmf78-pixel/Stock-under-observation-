import type { NiftyBenchmarkBar } from './niftyRelativeStrength.ts';
import {
  calculateEmaSeries,
  calculateLatestWilderRsi,
} from './technicalIndicators.ts';
import { isValidIsoCalendarDateFast } from './isoDateUtil.ts';

export interface TrendTemplateBar {
  date: string;
  close?: number | null;
  high?: number | null;
  low?: number | null;
}

interface NormalizedTrendBar {
  date: string;
  close: number;
  high: number | null;
  low: number | null;
}

export type FreshnessStatus =
  | 'LIVE'
  | 'EOD_FALLBACK'
  | 'CACHED_STALE'
  | 'NETWORK_BLOCKED_502_CACHED_FALLBACK';

export type Stage2ShadowTag =
  | 'STAGE2_ALIGNED_STUDY'
  | 'NON_STAGE2_STUDY'
  | 'INCOMPLETE_DATA';

export type EmaSlopeDirection = 'UP' | 'FLAT' | 'DOWN' | 'NULL';
export type EmaSlopeArrow = '↗' | '→' | '↘' | '—';

export type OverextensionGuardStatus =
  | 'OVEREXTENDED_NO_CHASE'
  | 'OK'
  | 'INCOMPLETE_DATA';

export type Range52WBasis =
  | 'FULL_252D'
  | 'PROXY_200D_PLUS'
  | 'EXPLICIT_INPUT'
  | 'INSUFFICIENT_HISTORY';

export interface EmaSlopePoint {
  direction: EmaSlopeDirection;
  arrow: EmaSlopeArrow;
  latest: number | null;
  prev5Bar: number | null;
  delta5BarPct: number | null;
}

export interface TrendTemplateOverextension {
  status: OverextensionGuardStatus;
  rsi14: number | null;
  ema21GapPct: number | null;
  triggeredBy: Array<'RSI14_GT_75' | 'EMA21_GAP_GTE_7PCT'>;
}

export interface TrendTemplateInput {
  symbol: string;
  asOfDate: string; // YYYY-MM-DD
  close: number | null;
  dma50: number | null;
  dma150: number | null;
  dma200: number | null;
  dma200Prev21d: number | null;
  low52W: number | null;
  high52W: number | null;
  rsProxyScore: number | null; // 0-100 weighted relative return percentile vs NIFTY50
  rsProxyMethod?: string | null;
  range52WBasis?: Range52WBasis;
  ema21Slope?: EmaSlopePoint | null;
  ema44Slope?: EmaSlopePoint | null;
  rsi14?: number | null;
  ema21GapPct?: number | null;
  freshnessStatus: FreshnessStatus;
  benchmarkHashPinned: boolean;
}

export interface TrendTemplateRules {
  priceAbove150And200Dma: boolean | null;
  dma150Above200Dma: boolean | null;
  dma200Rising1Month: boolean | null;
  dma50Above150And200Dma: boolean | null;
  priceAbove50Dma: boolean | null;
  pctAbove52WLowGte30: boolean | null;
  pctFrom52WHighLte25: boolean | null;
  rsProxyGte70: boolean | null;
}

export interface TrendTemplateReadOnlyTelemetry {
  schemaVersion: 'v8.28-tt-readonly-1.0';
  label: 'Trend Template (8-Rule Stage 2)';
  symbol: string;
  asOfDate: string;
  benchmarkSymbol: 'NIFTY50';
  telemetryMode: 'READ_ONLY_SHADOW_STUDY';
  affectsScannerScore: false;
  affectsSlFloor: false;
  shadowGuard: {
    observationStatus: 'SHADOW_UNVERIFIED';
    capPct: 50;
    autoBoostBlocked: true;
    autoPromoteBlocked: true;
  };
  rules: TrendTemplateRules;
  metrics: {
    close: number | null;
    dma50: number | null;
    dma150: number | null;
    dma200: number | null;
    dma200Delta21dPct: number | null;
    low52W: number | null;
    high52W: number | null;
    range52WBasis: Range52WBasis;
    pctAbove52WLow: number | null;
    pctFrom52WHigh: number | null;
    rsProxyScore: number | null;
    rsProxyMethod: string | null;
  };
  emaSlope: {
    ema21: EmaSlopePoint;
    ema44: EmaSlopePoint;
    hardGate: false;
  };
  overextension: TrendTemplateOverextension;
  summary: {
    passedCount: number;
    evaluatedCount: number;
    failClosedMissingCount: number;
    stage2ShadowTag: Stage2ShadowTag;
  };
  freshness: {
    status: FreshnessStatus;
    benchmarkHashPinned: boolean;
  };
  hinglishSummary: string;
}

export interface UniverseTrendTemplateSummary {
  schemaVersion: 'v8.28-tt-universe-1.0';
  label: 'Trend Template (8-Rule Stage 2)';
  asOfDate: string | null;
  benchmarkSymbol: 'NIFTY50';
  benchmarkLatestDate: string | null;
  rsProxyMethod: string;
  telemetryMode: 'READ_ONLY_SHADOW_STUDY';
  affectsScannerScore: false;
  affectsSlFloor: false;
  shadowGuard: {
    observationStatus: 'SHADOW_UNVERIFIED';
    capPct: 50;
    autoBoostBlocked: true;
    autoPromoteBlocked: true;
  };
  universeEvaluatedCount: number;
  stage2AlignedCount: number;
  nonStage2Count: number;
  incompleteDataCount: number;
  overextendedNoChaseCount: number;
  emaBothUpCount: number;
  topStage2Sample: Array<{
    symbol: string;
    passedCount: number;
    rsProxyScore: number | null;
    ema21Arrow: EmaSlopeArrow;
    ema44Arrow: EmaSlopeArrow;
    overextensionStatus: OverextensionGuardStatus;
    range52WBasis: Range52WBasis;
  }>;
  hinglishOverview: string;
}

export const TREND_TEMPLATE_RS_METHOD =
  'WEIGHTED_NIFTY50_EXCESS_PERCENTILE_21_63_126_252D' as const;
export const EMA_SLOPE_LOOKBACK_BARS = 5 as const;
export const EMA_SLOPE_DEADBAND_PCT = 0.25 as const;
export const OVEREXTENDED_RSI14_THRESHOLD = 75 as const;
export const OVEREXTENDED_EMA21_GAP_THRESHOLD_PCT = 7 as const;

const NULL_EMA_SLOPE: EmaSlopePoint = {
  direction: 'NULL',
  arrow: '—',
  latest: null,
  prev5Bar: null,
  delta5BarPct: null,
};

function finiteNum(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function round2(v: number): number {
  return Number(v.toFixed(2));
}

function computeSmaAt(closes: ReadonlyArray<number>, period: number, endIdx: number): number | null {
  if (endIdx < 0 || endIdx + 1 < period || endIdx >= closes.length) return null;
  let sum = 0;
  for (let i = endIdx - period + 1; i <= endIdx; i++) {
    const val = closes[i];
    if (!Number.isFinite(val) || val <= 0) return null;
    sum += val;
  }
  return sum / period;
}

/**
 * Computes observational EMA slope over the last `lookbackBars` EOD closes (default 5 bars, ±0.25% deadband).
 * Fail-closed: returns NULL / '—' whenever insufficient warm-up history exists. Never coerces missing values to 0.
 */
export function computeEmaSlopeTag(
  closes: ReadonlyArray<number>,
  period: 21 | 44,
  lookbackBars: number = EMA_SLOPE_LOOKBACK_BARS,
  deadbandPct: number = EMA_SLOPE_DEADBAND_PCT
): EmaSlopePoint {
  if (!Array.isArray(closes) || closes.length < period + lookbackBars) {
    return { ...NULL_EMA_SLOPE };
  }
  const series = calculateEmaSeries(closes, period);
  const lastIdx = series.length - 1;
  const prevIdx = lastIdx - (lookbackBars - 1);
  if (prevIdx < 0) return { ...NULL_EMA_SLOPE };

  const latest = finiteNum(series[lastIdx]);
  const prev5Bar = finiteNum(series[prevIdx]);
  if (latest === null || prev5Bar === null || prev5Bar <= 0) {
    return { ...NULL_EMA_SLOPE };
  }
  const deltaPct = ((latest - prev5Bar) / prev5Bar) * 100;
  let direction: EmaSlopeDirection = 'FLAT';
  let arrow: EmaSlopeArrow = '→';
  if (deltaPct >= deadbandPct) {
    direction = 'UP';
    arrow = '↗';
  } else if (deltaPct <= -deadbandPct) {
    direction = 'DOWN';
    arrow = '↘';
  }
  return {
    direction,
    arrow,
    latest: round2(latest),
    prev5Bar: round2(prev5Bar),
    delta5BarPct: round2(deltaPct),
  };
}

/**
 * Evaluates OVEREXTENDED_NO_CHASE strictly from RSI14 > 75 or EMA21 gap >= +7%.
 * Fail-closed: returns INCOMPLETE_DATA if both inputs are null/non-finite.
 */
export function evaluateOverextensionGuard(
  rsi14: number | null | undefined,
  ema21GapPct: number | null | undefined
): TrendTemplateOverextension {
  const rsi = finiteNum(rsi14);
  const gap = finiteNum(ema21GapPct);
  if (rsi === null && gap === null) {
    return { status: 'INCOMPLETE_DATA', rsi14: null, ema21GapPct: null, triggeredBy: [] };
  }
  const triggeredBy: Array<'RSI14_GT_75' | 'EMA21_GAP_GTE_7PCT'> = [];
  if (rsi !== null && rsi > OVEREXTENDED_RSI14_THRESHOLD) {
    triggeredBy.push('RSI14_GT_75');
  }
  if (gap !== null && gap >= OVEREXTENDED_EMA21_GAP_THRESHOLD_PCT) {
    triggeredBy.push('EMA21_GAP_GTE_7PCT');
  }
  return {
    status: triggeredBy.length > 0 ? 'OVEREXTENDED_NO_CHASE' : 'OK',
    rsi14: rsi !== null ? round2(rsi) : null,
    ema21GapPct: gap !== null ? round2(gap) : null,
    triggeredBy,
  };
}

export function formatTrendTemplateBriefLine(
  t: TrendTemplateReadOnlyTelemetry | null | undefined
): string {
  if (!t) {
    return 'Trend Template (8-Rule Stage 2): INCOMPLETE_DATA (read-only, score/SL untouched).';
  }
  const rsTxt = t.metrics.rsProxyScore !== null ? `RS ${t.metrics.rsProxyScore}` : 'RS NULL';
  const slopeTxt = `EMA21 ${t.emaSlope.ema21.arrow} / EMA44 ${t.emaSlope.ema44.arrow}`;
  const chaseTxt =
    t.overextension.status === 'OVEREXTENDED_NO_CHASE'
      ? ` | OVEREXTENDED_NO_CHASE (${t.overextension.triggeredBy.join(', ')})`
      : t.overextension.status === 'OK'
        ? ' | Extension OK'
        : '';
  const basisNote =
    t.metrics.range52WBasis === 'PROXY_200D_PLUS' ? ' [52W>=200d proxy]' : '';
  return `Trend Template (8-Rule Stage 2): ${t.summary.stage2ShadowTag} (${t.summary.passedCount}/${t.summary.evaluatedCount} pass, ${t.summary.failClosedMissingCount} null) | ${rsTxt} | ${slopeTxt}${chaseTxt}${basisNote} [READ_ONLY]`;
}

/**
 * Pure, strictly read-only 8-rule Mark Minervini Trend Template telemetry builder.
 * Never coerces null/NaN/Infinity to 0 or false; hardcodes affectsScannerScore: false and affectsSlFloor: false.
 */
export function buildTrendTemplateReadOnlyTelemetry(
  inp: TrendTemplateInput
): TrendTemplateReadOnlyTelemetry {
  const c = finiteNum(inp.close);
  const d50 = finiteNum(inp.dma50);
  const d150 = finiteNum(inp.dma150);
  const d200 = finiteNum(inp.dma200);
  const d200Prev = finiteNum(inp.dma200Prev21d);
  const l52 = finiteNum(inp.low52W);
  const h52 = finiteNum(inp.high52W);
  const rs = finiteNum(inp.rsProxyScore);

  const rules: TrendTemplateRules = {
    priceAbove150And200Dma:
      c !== null && d150 !== null && d200 !== null ? c > d150 && c > d200 : null,
    dma150Above200Dma:
      d150 !== null && d200 !== null ? d150 > d200 : null,
    dma200Rising1Month:
      d200 !== null && d200Prev !== null ? d200 > d200Prev : null,
    dma50Above150And200Dma:
      d50 !== null && d150 !== null && d200 !== null ? d50 > d150 && d50 > d200 : null,
    priceAbove50Dma:
      c !== null && d50 !== null ? c > d50 : null,
    pctAbove52WLowGte30:
      c !== null && l52 !== null && l52 > 0 ? (c - l52) / l52 >= 0.3 : null,
    pctFrom52WHighLte25:
      c !== null && h52 !== null && h52 > 0 ? (h52 - c) / h52 <= 0.25 : null,
    rsProxyGte70: rs !== null ? rs >= 70 : null,
  };

  const vals = Object.values(rules);
  const passedCount = vals.filter((v) => v === true).length;
  const failClosedMissingCount = vals.filter((v) => v === null).length;
  const evaluatedCount = 8 - failClosedMissingCount;

  const stage2ShadowTag: Stage2ShadowTag =
    failClosedMissingCount > 0
      ? 'INCOMPLETE_DATA'
      : passedCount >= 7
        ? 'STAGE2_ALIGNED_STUDY'
        : 'NON_STAGE2_STUDY';

  const ema21Slope = inp.ema21Slope ?? { ...NULL_EMA_SLOPE };
  const ema44Slope = inp.ema44Slope ?? { ...NULL_EMA_SLOPE };
  const computedEma21GapPct =
    finiteNum(inp.ema21GapPct) !== null
      ? finiteNum(inp.ema21GapPct)
      : c !== null && ema21Slope.latest !== null && ema21Slope.latest > 0
        ? ((c - ema21Slope.latest) / ema21Slope.latest) * 100
        : null;
  const overextension = evaluateOverextensionGuard(inp.rsi14, computedEma21GapPct);

  const range52WBasis: Range52WBasis =
    inp.range52WBasis ??
    (l52 !== null && h52 !== null ? 'EXPLICIT_INPUT' : 'INSUFFICIENT_HISTORY');

  const partial: TrendTemplateReadOnlyTelemetry = {
    schemaVersion: 'v8.28-tt-readonly-1.0',
    label: 'Trend Template (8-Rule Stage 2)',
    symbol: String(inp.symbol || '').trim().toUpperCase(),
    asOfDate: String(inp.asOfDate || '').trim(),
    benchmarkSymbol: 'NIFTY50',
    telemetryMode: 'READ_ONLY_SHADOW_STUDY',
    affectsScannerScore: false,
    affectsSlFloor: false,
    shadowGuard: {
      observationStatus: 'SHADOW_UNVERIFIED',
      capPct: 50,
      autoBoostBlocked: true,
      autoPromoteBlocked: true,
    },
    rules,
    metrics: {
      close: c !== null ? round2(c) : null,
      dma50: d50 !== null ? round2(d50) : null,
      dma150: d150 !== null ? round2(d150) : null,
      dma200: d200 !== null ? round2(d200) : null,
      dma200Delta21dPct:
        d200 !== null && d200Prev !== null && d200Prev !== 0
          ? round2(((d200 - d200Prev) / d200Prev) * 100)
          : null,
      low52W: l52 !== null ? round2(l52) : null,
      high52W: h52 !== null ? round2(h52) : null,
      range52WBasis,
      pctAbove52WLow:
        c !== null && l52 !== null && l52 > 0 ? round2(((c - l52) / l52) * 100) : null,
      pctFrom52WHigh:
        c !== null && h52 !== null && h52 > 0 ? round2(((h52 - c) / h52) * 100) : null,
      rsProxyScore: rs !== null ? Math.round(rs) : null,
      rsProxyMethod: inp.rsProxyMethod ?? null,
    },
    emaSlope: {
      ema21: ema21Slope,
      ema44: ema44Slope,
      hardGate: false,
    },
    overextension,
    summary: {
      passedCount,
      evaluatedCount,
      failClosedMissingCount,
      stage2ShadowTag,
    },
    freshness: {
      status: inp.freshnessStatus,
      benchmarkHashPinned: Boolean(inp.benchmarkHashPinned),
    },
    hinglishSummary: '',
  };

  partial.hinglishSummary = formatTrendTemplateBriefLine(partial);
  return partial;
}

function getPitSortedBars(
  history: ReadonlyArray<TrendTemplateBar> | null | undefined,
  asOfDate: string | null | undefined
): NormalizedTrendBar[] {
  if (!Array.isArray(history) || history.length === 0) return [];
  const validAsOf =
    typeof asOfDate === 'string' && isValidIsoCalendarDateFast(asOfDate.trim())
      ? asOfDate.trim()
      : null;
  const filtered: NormalizedTrendBar[] = [];
  for (const b of history) {
    if (
      !b ||
      typeof b.date !== 'string' ||
      !isValidIsoCalendarDateFast(b.date) ||
      (validAsOf && b.date > validAsOf) ||
      typeof b.close !== 'number' ||
      !Number.isFinite(b.close) ||
      b.close <= 0
    ) {
      continue;
    }
    filtered.push({
      date: b.date,
      close: b.close,
      high: finiteNum(b.high),
      low: finiteNum(b.low),
    });
  }
  // Most Bhavcopy histories are already sorted ascending; avoid sorting unless out of order
  let sorted = true;
  for (let i = 1; i < filtered.length; i++) {
    if (filtered[i].date < filtered[i - 1].date) {
      sorted = false;
      break;
    }
  }
  return sorted ? filtered : [...filtered].sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * Computes weighted relative return vs NIFTY50 over available horizons (21/63/126/252 bars,
 * weights 0.40/0.20/0.20/0.20 renormalized across aligned horizons).
 * Returns null if NIFTY50 benchmark bars are missing or the symbol has < 22 aligned sessions.
 */
function computeWeightedExcessReturnVsNifty(
  bars: ReadonlyArray<NormalizedTrendBar>,
  niftyCloseByDate: ReadonlyMap<string, number>
): number | null {
  if (bars.length < 22 || niftyCloseByDate.size < 22) return null;
  const last = bars[bars.length - 1];
  const nLast = niftyCloseByDate.get(last.date);
  if (!nLast || nLast <= 0) return null;

  const horizons: ReadonlyArray<[number, number]> = [
    [21, 0.4],
    [63, 0.2],
    [126, 0.2],
    [252, 0.2],
  ];
  let weightedExcessSum = 0;
  let weightSum = 0;
  for (const [offset, weight] of horizons) {
    const baseIdx = bars.length - 1 - offset;
    if (baseIdx < 0) continue;
    const base = bars[baseIdx];
    const nBase = niftyCloseByDate.get(base.date);
    if (!nBase || nBase <= 0 || base.close <= 0) continue;
    const symRet = (last.close - base.close) / base.close;
    const niftyRet = (nLast - nBase) / nBase;
    weightedExcessSum += (symRet - niftyRet) * weight;
    weightSum += weight;
  }
  if (weightSum <= 0) return null;
  return (weightedExcessSum / weightSum) * 100;
}

/**
 * Computes cross-sectional 0..100 RS proxy percentile scores across the FULL NSE/BSE universe
 * (no 170-stock restriction). Symbols lacking aligned NIFTY50 benchmark data are omitted (fail-closed -> null).
 */
export function computeUniverseRsProxyMap(params: {
  historyBySymbol: ReadonlyMap<string, ReadonlyArray<TrendTemplateBar>>;
  niftyBars?: ReadonlyArray<NiftyBenchmarkBar> | null;
  asOfDate?: string | null;
}): {
  rsScoreBySymbol: Map<string, number>;
  benchmarkLatestDate: string | null;
  cohortSize: number;
} {
  const rsScoreBySymbol = new Map<string, number>();
  const rawNifty = Array.isArray(params.niftyBars) ? params.niftyBars : [];
  if (rawNifty.length < 22) {
    return { rsScoreBySymbol, benchmarkLatestDate: null, cohortSize: 0 };
  }
  const validAsOf =
    typeof params.asOfDate === 'string' && isValidIsoCalendarDateFast(params.asOfDate.trim())
      ? params.asOfDate.trim()
      : null;

  const niftyCloseByDate = new Map<string, number>();
  let benchmarkLatestDate: string | null = null;
  for (const nb of rawNifty) {
    if (!nb || !isValidIsoCalendarDateFast(nb.date)) continue;
    if (validAsOf && nb.date > validAsOf) continue;
    if (typeof nb.close !== 'number' || !Number.isFinite(nb.close) || nb.close <= 0) continue;
    niftyCloseByDate.set(nb.date, nb.close);
    if (!benchmarkLatestDate || nb.date > benchmarkLatestDate) {
      benchmarkLatestDate = nb.date;
    }
  }
  if (niftyCloseByDate.size < 22) {
    return { rsScoreBySymbol, benchmarkLatestDate, cohortSize: 0 };
  }

  const scored: Array<{ sym: string; excess: number }> = [];
  for (const [rawSym, rawHist] of params.historyBySymbol.entries()) {
    const sym = String(rawSym || '').trim().toUpperCase();
    if (!sym) continue;
    const bars = getPitSortedBars(rawHist, validAsOf);
    const excess = computeWeightedExcessReturnVsNifty(bars, niftyCloseByDate);
    if (excess !== null && Number.isFinite(excess)) {
      scored.push({ sym, excess });
    }
  }

  if (scored.length === 0) {
    return { rsScoreBySymbol, benchmarkLatestDate, cohortSize: 0 };
  }
  scored.sort((a, b) => a.excess - b.excess);
  const n = scored.length;
  for (let i = 0; i < n; i++) {
    const pct = n === 1 ? 50 : Math.round((i / (n - 1)) * 100);
    rsScoreBySymbol.set(scored[i].sym, pct);
  }
  return { rsScoreBySymbol, benchmarkLatestDate, cohortSize: n };
}

/**
 * Builds TrendTemplateReadOnlyTelemetry for a single symbol strictly PIT-safe up to `asOfDate`.
 * Uses `rsProxyScore` if precomputed by `computeUniverseRsProxyMap` (or null fail-closed if unavailable).
 */
export function computeTrendTemplateFromHistory(params: {
  symbol: string;
  asOfDate: string | null | undefined;
  history: ReadonlyArray<TrendTemplateBar> | null | undefined;
  rsProxyScore?: number | null;
  rsProxyMethod?: string | null;
  freshnessStatus?: FreshnessStatus;
  benchmarkHashPinned?: boolean;
}): TrendTemplateReadOnlyTelemetry {
  const sym = String(params.symbol || '').trim().toUpperCase();
  const effectiveAsOf =
    typeof params.asOfDate === 'string' && isValidIsoCalendarDateFast(params.asOfDate.trim())
      ? params.asOfDate.trim()
      : '';
  const bars = getPitSortedBars(params.history, effectiveAsOf || null);
  const resolvedAsOf = effectiveAsOf || bars[bars.length - 1]?.date || '';
  const closes = bars.map((b) => b.close);
  const idx = closes.length - 1;

  const close = idx >= 0 ? closes[idx] : null;
  const dma50 = computeSmaAt(closes, 50, idx);
  const dma150 = computeSmaAt(closes, 150, idx);
  const dma200 = computeSmaAt(closes, 200, idx);
  const dma200Prev21d = computeSmaAt(closes, 200, idx - 21);

  let low52W: number | null = null;
  let high52W: number | null = null;
  let range52WBasis: Range52WBasis = 'INSUFFICIENT_HISTORY';
  if (bars.length >= 200) {
    const startIdx = Math.max(0, bars.length - 252);
    let minL = Number.POSITIVE_INFINITY;
    let maxH = Number.NEGATIVE_INFINITY;
    for (let i = startIdx; i < bars.length; i++) {
      const lo = finiteNum(bars[i].low) ?? bars[i].close;
      const hi = finiteNum(bars[i].high) ?? bars[i].close;
      if (lo > 0 && lo < minL) minL = lo;
      if (hi > 0 && hi > maxH) maxH = hi;
    }
    if (Number.isFinite(minL) && Number.isFinite(maxH) && minL > 0 && maxH >= minL) {
      low52W = minL;
      high52W = maxH;
      range52WBasis = bars.length >= 252 ? 'FULL_252D' : 'PROXY_200D_PLUS';
    }
  }

  const ema21Slope = computeEmaSlopeTag(closes, 21);
  const ema44Slope = computeEmaSlopeTag(closes, 44);
  const rsi14 = closes.length >= 15 ? calculateLatestWilderRsi(closes, 14) : null;
  const ema21GapPct =
    close !== null && ema21Slope.latest !== null && ema21Slope.latest > 0
      ? ((close - ema21Slope.latest) / ema21Slope.latest) * 100
      : null;

  return buildTrendTemplateReadOnlyTelemetry({
    symbol: sym,
    asOfDate: resolvedAsOf,
    close,
    dma50,
    dma150,
    dma200,
    dma200Prev21d,
    low52W,
    high52W,
    rsProxyScore: finiteNum(params.rsProxyScore),
    rsProxyMethod: params.rsProxyMethod ?? (finiteNum(params.rsProxyScore) !== null ? TREND_TEMPLATE_RS_METHOD : null),
    range52WBasis,
    ema21Slope,
    ema44Slope,
    rsi14,
    ema21GapPct,
    freshnessStatus: params.freshnessStatus ?? 'EOD_FALLBACK',
    benchmarkHashPinned: Boolean(params.benchmarkHashPinned),
  });
}

/**
 * Evaluates the FULL NSE/BSE universe (every symbol in `historyBySymbol`, never restricted to 170)
 * in read-only shadow mode and returns compact summary telemetry + per-symbol map for AI Brain context.
 */
export function evaluateUniverseTrendTemplateReadOnly(params: {
  historyBySymbol: ReadonlyMap<string, ReadonlyArray<TrendTemplateBar>>;
  niftyBars?: ReadonlyArray<NiftyBenchmarkBar> | null;
  asOfDate?: string | null;
  freshnessStatus?: FreshnessStatus;
  benchmarkHashPinned?: boolean;
  topSampleLimit?: number;
}): {
  summary: UniverseTrendTemplateSummary;
  bySymbol: Map<string, TrendTemplateReadOnlyTelemetry>;
} {
  const { rsScoreBySymbol, benchmarkLatestDate } = computeUniverseRsProxyMap({
    historyBySymbol: params.historyBySymbol,
    niftyBars: params.niftyBars,
    asOfDate: params.asOfDate,
  });

  const bySymbol = new Map<string, TrendTemplateReadOnlyTelemetry>();
  let stage2AlignedCount = 0;
  let nonStage2Count = 0;
  let incompleteDataCount = 0;
  let overextendedNoChaseCount = 0;
  let emaBothUpCount = 0;

  const stage2Candidates: TrendTemplateReadOnlyTelemetry[] = [];

  for (const [rawSym, hist] of params.historyBySymbol.entries()) {
    const sym = String(rawSym || '').trim().toUpperCase();
    if (!sym) continue;
    const rsScore = rsScoreBySymbol.has(sym) ? rsScoreBySymbol.get(sym)! : null;
    const tt = computeTrendTemplateFromHistory({
      symbol: sym,
      asOfDate: params.asOfDate,
      history: hist,
      rsProxyScore: rsScore,
      rsProxyMethod: rsScore !== null ? TREND_TEMPLATE_RS_METHOD : null,
      freshnessStatus: params.freshnessStatus ?? 'EOD_FALLBACK',
      benchmarkHashPinned: Boolean(params.benchmarkHashPinned),
    });
    bySymbol.set(sym, tt);

    if (tt.summary.stage2ShadowTag === 'STAGE2_ALIGNED_STUDY') {
      stage2AlignedCount += 1;
      stage2Candidates.push(tt);
    } else if (tt.summary.stage2ShadowTag === 'NON_STAGE2_STUDY') {
      nonStage2Count += 1;
    } else {
      incompleteDataCount += 1;
    }
    if (tt.overextension.status === 'OVEREXTENDED_NO_CHASE') overextendedNoChaseCount += 1;
    if (tt.emaSlope.ema21.direction === 'UP' && tt.emaSlope.ema44.direction === 'UP') {
      emaBothUpCount += 1;
    }
  }

  stage2Candidates.sort((a, b) => {
    const pDiff = b.summary.passedCount - a.summary.passedCount;
    if (pDiff !== 0) return pDiff;
    return (b.metrics.rsProxyScore ?? -1) - (a.metrics.rsProxyScore ?? -1);
  });

  const sampleLimit = Math.max(1, Math.min(25, Math.floor(params.topSampleLimit ?? 12)));
  const topStage2Sample = stage2Candidates.slice(0, sampleLimit).map((t) => ({
    symbol: t.symbol,
    passedCount: t.summary.passedCount,
    rsProxyScore: t.metrics.rsProxyScore,
    ema21Arrow: t.emaSlope.ema21.arrow,
    ema44Arrow: t.emaSlope.ema44.arrow,
    overextensionStatus: t.overextension.status,
    range52WBasis: t.metrics.range52WBasis,
  }));

  const total = bySymbol.size;
  const resolvedAsOf =
    typeof params.asOfDate === 'string' && isValidIsoCalendarDateFast(params.asOfDate.trim())
      ? params.asOfDate.trim()
      : null;

  const summary: UniverseTrendTemplateSummary = {
    schemaVersion: 'v8.28-tt-universe-1.0',
    label: 'Trend Template (8-Rule Stage 2)',
    asOfDate: resolvedAsOf,
    benchmarkSymbol: 'NIFTY50',
    benchmarkLatestDate,
    rsProxyMethod: TREND_TEMPLATE_RS_METHOD,
    telemetryMode: 'READ_ONLY_SHADOW_STUDY',
    affectsScannerScore: false,
    affectsSlFloor: false,
    shadowGuard: {
      observationStatus: 'SHADOW_UNVERIFIED',
      capPct: 50,
      autoBoostBlocked: true,
      autoPromoteBlocked: true,
    },
    universeEvaluatedCount: total,
    stage2AlignedCount,
    nonStage2Count,
    incompleteDataCount,
    overextendedNoChaseCount,
    emaBothUpCount,
    topStage2Sample,
    hinglishOverview: `Trend Template (8-Rule Stage 2) [READ_ONLY | ${total} stocks]: ${stage2AlignedCount} STAGE2_ALIGNED_STUDY, ${nonStage2Count} NON_STAGE2_STUDY, ${incompleteDataCount} INCOMPLETE_DATA | EMA21↗+EMA44↗: ${emaBothUpCount} | OVEREXTENDED_NO_CHASE: ${overextendedNoChaseCount} (score/SL untouched, cap <= 50%).`,
  };

  return { summary, bySymbol };
}
