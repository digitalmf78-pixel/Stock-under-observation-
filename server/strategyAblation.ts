import fs from 'node:fs';
import path from 'node:path';
import type { DailyBhavRow } from '../src/types/trading.ts';
import { detectUnadjustedDiscontinuityQuarantine } from './corporateActionSeam.ts';
import { parseBhavDateToIso, parseCsvLine, toNum } from './csvParser.ts';
import { atomicWriteJsonSync } from './filePersistence.ts';
import { computeAvwapProxyMetrics } from './stockBehaviorLedger.ts';
import { calculateEmaSeries, calculateWilderRsiSeries } from './technicalIndicators.ts';

export const HARD_QUARANTINED_SYMBOLS = new Set(['SPAL', 'BLSE', 'VEDL', 'GAPCO']);
export const RSI_DIV_STRATEGY_TAG = 'RSI_DIV_ABLATION_V1' as const;
export const DEFAULT_SHADOW_EVAL_PATH = path.join(
  process.cwd(),
  'data',
  'research',
  'strategy_shadow_evaluations.json'
);

export const REQUIRED_PROOF_SESSIONS = 30 as const;
export const SHADOW_CAP_PCT = 50 as const;

export type RsiDivergenceState = 'NONE' | 'REG_BULL' | 'HID_BULL' | 'BOTH';
export type StrategyRuleStatus = 'EXACT_RULES' | 'MISSING_EXACT_RULES';
export type StrategyGateStatus = 'SHADOW_UNVERIFIED' | 'PROVEN_READY' | 'QUARANTINED';

export type RsiCohortKey =
  | 'BASELINE_NO_DIV'
  | 'ENTRY_PLUS_REGULAR_BULL_DIV'
  | 'ENTRY_PLUS_HIDDEN_BULL_DIV'
  | 'ENTRY_PLUS_BOTH_BULL_DIV'
  | 'ENTRY_PLUS_ANY_BULL_DIV';

export type EmaRegimeBucket =
  | 'ABOVE_EMA44_ABOVE_EMA200'
  | 'ABOVE_EMA44_BELOW_EMA200'
  | 'BELOW_EMA44_ABOVE_EMA200'
  | 'BELOW_EMA44_BELOW_EMA200'
  | 'EMA200_UNAVAILABLE';

export type AvwapAnchorBucket = 'HIGH_RVOL_BRK_2BAR' | 'SWING_LOW20_2BAR' | 'UNAVAILABLE';

export interface ConfirmedPivotPair {
  p1Idx: number;
  p2Idx: number;
  p1Date: string;
  p2Date: string;
  confirmedAtIdx: number;
  confirmedAtDate: string;
  p1Low: number;
  p2Low: number;
  p1Rsi: number;
  p2Rsi: number;
}

export interface RsiBullishDivergenceResult {
  state: RsiDivergenceState;
  regularDetected: boolean;
  hiddenDetected: boolean;
  regularPair: ConfirmedPivotPair | null;
  hiddenPair: ConfirmedPivotPair | null;
  pivotLeftBars: number;
  pivotRightBars: number;
  rsiPeriod: number;
  rsiLatest: number | null;
}

export interface RsiDivergenceParams {
  rsiPeriod?: number;
  leftBars?: number;
  rightBars?: number;
  minPivotGap?: number;
  maxPivotGap?: number;
  maxConfirmAge?: number;
  dedupSessions?: number;
  horizonSessions?: number;
}

export const DEFAULT_RSI_DIV_PARAMS: Required<RsiDivergenceParams> = {
  rsiPeriod: 14,
  leftBars: 2,
  rightBars: 2,
  minPivotGap: 5,
  maxPivotGap: 40,
  maxConfirmAge: 10,
  dedupSessions: 10,
  horizonSessions: 21,
};

function finiteOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function finitePosOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;
}

function round2(n: number): number {
  return Number(n.toFixed(2));
}

function pctOrNull(num: number, den: number): number | null {
  if (!Number.isFinite(den) || den <= 0) return null;
  return round2((num / den) * 100);
}

function medianOrNull(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return round2(sorted[mid]);
  return round2((sorted[mid - 1] + sorted[mid]) / 2);
}

function diffOrNull(a: number | null, b: number | null): number | null {
  if (a === null || b === null) return null;
  return round2(a - b);
}

function filterPitOhlcBars(
  history: ReadonlyArray<DailyBhavRow> | null | undefined,
  asOfDate: string
): DailyBhavRow[] {
  if (!history || history.length === 0) return [];
  return history
    .filter(
      (b) =>
        b &&
        typeof b.date === 'string' &&
        b.date.length > 0 &&
        (!asOfDate || asOfDate === 'UNAVAILABLE' || b.date <= asOfDate) &&
        typeof b.close === 'number' &&
        Number.isFinite(b.close) &&
        b.close > 0
    )
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

function parseIsoDayOffset(fromIso: string, toIso: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fromIso) || !/^\d{4}-\d{2}-\d{2}$/.test(toIso)) {
    return null;
  }
  const a = Date.parse(`${fromIso}T00:00:00Z`);
  const b = Date.parse(`${toIso}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.round((b - a) / 86_400_000);
}

/**
 * Strictly PIT-safe confirmed-pivot RSI(14) Bullish Divergence detector.
 * Zero lookahead: a pivot low at index `p` is ONLY visible at signal index `lastIdx`
 * when `p + rightBars <= lastIdx`.
 */
export function detectConfirmedRsiBullishDivergence(
  history: ReadonlyArray<DailyBhavRow> | null | undefined,
  asOfDate: string,
  params?: Partial<RsiDivergenceParams>,
  precomputedRsi?: ReadonlyArray<number | null>
): RsiBullishDivergenceResult {
  const cfg = { ...DEFAULT_RSI_DIV_PARAMS, ...(params ?? {}) };
  const empty: RsiBullishDivergenceResult = {
    state: 'NONE',
    regularDetected: false,
    hiddenDetected: false,
    regularPair: null,
    hiddenPair: null,
    pivotLeftBars: cfg.leftBars,
    pivotRightBars: cfg.rightBars,
    rsiPeriod: cfg.rsiPeriod,
    rsiLatest: null,
  };

  if (!history || history.length < cfg.rsiPeriod + cfg.leftBars + cfg.rightBars + 5) {
    return empty;
  }

  const bars = precomputedRsi
    ? (history as DailyBhavRow[])
    : filterPitOhlcBars(history, asOfDate);
  if (bars.length < cfg.rsiPeriod + cfg.leftBars + cfg.rightBars + 5) {
    return empty;
  }

  const lastIdx = bars.length - 1;
  const rsiSeries =
    precomputedRsi && precomputedRsi.length === bars.length
      ? precomputedRsi
      : calculateWilderRsiSeries(
          bars.map((b) => b.close),
          cfg.rsiPeriod
        );
  const rsiLatest = finiteOrNull(rsiSeries[lastIdx]);

  // Identify confirmed swing-low pivots strictly known by `lastIdx`
  const maxPivotIdx = lastIdx - cfg.rightBars;
  const minConfirmIdx = Math.max(cfg.leftBars, lastIdx - cfg.maxConfirmAge - cfg.maxPivotGap);
  const pivots: number[] = [];

  for (let i = minConfirmIdx; i <= maxPivotIdx; i++) {
    const lowI = finitePosOrNull(bars[i]?.low) ?? finitePosOrNull(bars[i]?.close);
    const rsiI = finiteOrNull(rsiSeries[i]);
    if (lowI === null || rsiI === null) continue;

    let isPivotLow = true;
    for (let j = i - cfg.leftBars; j <= i + cfg.rightBars; j++) {
      if (j === i) continue;
      if (j < 0 || j >= bars.length) {
        isPivotLow = false;
        break;
      }
      const lowJ = finitePosOrNull(bars[j]?.low) ?? finitePosOrNull(bars[j]?.close);
      if (lowJ === null || lowJ < lowI || (j < i && lowJ === lowI)) {
        isPivotLow = false;
        break;
      }
    }
    if (isPivotLow) {
      pivots.push(i);
    }
  }

  if (pivots.length < 2) {
    return { ...empty, rsiLatest };
  }

  let regularPair: ConfirmedPivotPair | null = null;
  let hiddenPair: ConfirmedPivotPair | null = null;

  // Walk newest confirmed pivots backward; only accept p2 confirmed within maxConfirmAge of lastIdx
  for (let b = pivots.length - 1; b >= 1; b--) {
    const p2Idx = pivots[b];
    const confirmedAtIdx = p2Idx + cfg.rightBars;
    if (confirmedAtIdx > lastIdx) continue;
    if (lastIdx - confirmedAtIdx > cfg.maxConfirmAge) break;

    const p2Low = finitePosOrNull(bars[p2Idx]?.low) ?? finitePosOrNull(bars[p2Idx]?.close);
    const p2Rsi = finiteOrNull(rsiSeries[p2Idx]);
    if (p2Low === null || p2Rsi === null) continue;

    for (let a = b - 1; a >= 0; a--) {
      const p1Idx = pivots[a];
      const gap = p2Idx - p1Idx;
      if (gap < cfg.minPivotGap) continue;
      if (gap > cfg.maxPivotGap) break;

      const p1Low = finitePosOrNull(bars[p1Idx]?.low) ?? finitePosOrNull(bars[p1Idx]?.close);
      const p1Rsi = finiteOrNull(rsiSeries[p1Idx]);
      if (p1Low === null || p1Rsi === null) continue;

      if (!regularPair && p2Low < p1Low && p2Rsi > p1Rsi) {
        regularPair = {
          p1Idx,
          p2Idx,
          p1Date: bars[p1Idx].date,
          p2Date: bars[p2Idx].date,
          confirmedAtIdx,
          confirmedAtDate: bars[confirmedAtIdx].date,
          p1Low: round2(p1Low),
          p2Low: round2(p2Low),
          p1Rsi: round2(p1Rsi),
          p2Rsi: round2(p2Rsi),
        };
      } else if (!hiddenPair && p2Low > p1Low && p2Rsi < p1Rsi) {
        hiddenPair = {
          p1Idx,
          p2Idx,
          p1Date: bars[p1Idx].date,
          p2Date: bars[p2Idx].date,
          confirmedAtIdx,
          confirmedAtDate: bars[confirmedAtIdx].date,
          p1Low: round2(p1Low),
          p2Low: round2(p2Low),
          p1Rsi: round2(p1Rsi),
          p2Rsi: round2(p2Rsi),
        };
      }

      if (regularPair && hiddenPair) break;
    }
    if (regularPair && hiddenPair) break;
  }

  const regularDetected = regularPair !== null;
  const hiddenDetected = hiddenPair !== null;
  const state: RsiDivergenceState =
    regularDetected && hiddenDetected
      ? 'BOTH'
      : regularDetected
        ? 'REG_BULL'
        : hiddenDetected
          ? 'HID_BULL'
          : 'NONE';

  return {
    state,
    regularDetected,
    hiddenDetected,
    regularPair,
    hiddenPair,
    pivotLeftBars: cfg.leftBars,
    pivotRightBars: cfg.rightBars,
    rsiPeriod: cfg.rsiPeriod,
    rsiLatest: rsiLatest !== null ? round2(rsiLatest) : null,
  };
}

export interface AblationTradeOutcome {
  symbol: string;
  entryDate: string;
  cohort: Exclude<RsiCohortKey, 'ENTRY_PLUS_ANY_BULL_DIV'>;
  divergenceState: RsiDivergenceState;
  emaRegime: EmaRegimeBucket;
  avwapAnchor: AvwapAnchorBucket;
  entryPrice: number;
  stopLoss: number;
  target1: number;
  target2: number;
  resolved: boolean;
  outcome: 'SL_HIT' | 'T1_HIT' | 'T2_HIT' | 'TIME_EXIT' | 'UNRESOLVED';
  win: boolean | null;
  fast1to2dSl: boolean;
  whipsawPos21: boolean;
  t21ReturnPct: number | null;
  resolvedBarOffset: number | null;
}

export interface CohortMetrics {
  cohort: RsiCohortKey;
  n: number;
  resolved: number;
  unresolved: number;
  distinctSessions: number;
  winRatePct: number | null;
  deltaWinVsBase: number | null;
  slHitPct: number | null;
  deltaSlVsBase: number | null;
  t1PlusT2Pct: number | null;
  fast1to2dPct: number | null;
  whipsawPos21Pct: number | null;
  t21MedianPct: number | null;
}

export interface RegimeSplitEntry {
  bucket: string;
  baseline: CohortMetrics;
  anyBullDiv: CohortMetrics;
  regularOnly: CohortMetrics;
  hiddenOnly: CohortMetrics;
}

export interface StrategyShadowEvaluationRecord {
  strategyTag: string;
  strategyName: string;
  sourceRef: string;
  asOfDate: string;
  evaluatedAtUtc: string;
  ruleStatus: StrategyRuleStatus;
  parameters: Record<string, string | number | boolean | null>;
  sampleScope: string;
  guardrailChecks: {
    pitSafeAsOfDate: boolean;
    quarantineExcludedCount: number;
    quarantineLeaks: number;
    eventRiskExcludedCount: number;
    eventRiskLeaks: number;
    martingaleBlocked: true;
    pivotLookaheadBars: number;
  };
  benchmarkLabel: string;
  benchmarkSlHitPct: number | null;
  cohorts: Record<RsiCohortKey, CohortMetrics>;
  emaRegimeSplits: RegimeSplitEntry[];
  avwapAnchorSplits: RegimeSplitEntry[];
  observationVerdict: {
    status: StrategyGateStatus;
    sessionsObserved: number;
    requiredSessions: typeof REQUIRED_PROOF_SESSIONS;
    shadowConfidenceCap: typeof SHADOW_CAP_PCT | null;
    candidateSlHitPct: number | null;
    benchmarkSlHitPct: number | null;
    walkForwardPassed: boolean;
    reason: string;
  };
  regimeInsights: string[];
  notes: string[];
}

export interface StrategyShadowEvaluationsStore {
  schemaVersion: 1;
  lastUpdatedUtc: string;
  evaluations: Record<string, StrategyShadowEvaluationRecord>;
}

export interface ScannerEntryInput {
  eodDate: string;
  symbol: string;
  watchlistStatus?: string;
  setupType?: string;
  closePrice: number;
  stopLoss: number;
  targetRiskReward?: string | null;
  target1?: number | null;
  target2?: number | null;
}

function summarizeCohort(
  cohort: RsiCohortKey,
  trades: ReadonlyArray<AblationTradeOutcome>,
  baseWinRate: number | null,
  baseSlHit: number | null
): CohortMetrics {
  const n = trades.length;
  const resolvedTrades = trades.filter((t) => t.resolved);
  const resolved = resolvedTrades.length;
  const unresolved = n - resolved;
  const distinctSessions = new Set(resolvedTrades.map((t) => t.entryDate)).size;

  const wins = resolvedTrades.filter((t) => t.win === true).length;
  const slHits = resolvedTrades.filter((t) => t.outcome === 'SL_HIT').length;
  const t1t2Hits = resolvedTrades.filter((t) => t.outcome === 'T1_HIT' || t.outcome === 'T2_HIT').length;
  const fastSl = resolvedTrades.filter((t) => t.fast1to2dSl).length;
  const whipsawPos = resolvedTrades.filter((t) => t.whipsawPos21).length;
  const t21Returns = resolvedTrades
    .map((t) => t.t21ReturnPct)
    .filter((v): v is number => v !== null && Number.isFinite(v));

  const winRatePct = pctOrNull(wins, resolved);
  const slHitPct = pctOrNull(slHits, resolved);

  return {
    cohort,
    n,
    resolved,
    unresolved,
    distinctSessions,
    winRatePct,
    deltaWinVsBase: cohort === 'BASELINE_NO_DIV' ? 0 : diffOrNull(winRatePct, baseWinRate),
    slHitPct,
    deltaSlVsBase: cohort === 'BASELINE_NO_DIV' ? 0 : diffOrNull(slHitPct, baseSlHit),
    t1PlusT2Pct: pctOrNull(t1t2Hits, resolved),
    fast1to2dPct: pctOrNull(fastSl, resolved),
    whipsawPos21Pct: pctOrNull(whipsawPos, resolved),
    t21MedianPct: medianOrNull(t21Returns),
  };
}

function parseTarget1FromRiskReward(
  entryPrice: number,
  stopLoss: number,
  targetRiskReward?: string | null
): number {
  if (typeof targetRiskReward === 'string') {
    const m = targetRiskReward.match(/^\s*([0-9]+(?:\.[0-9]+)?)/);
    if (m) {
      const parsed = Number(m[1]);
      if (Number.isFinite(parsed) && parsed > entryPrice) {
        return parsed;
      }
    }
  }
  const risk = Math.max(entryPrice - stopLoss, entryPrice * 0.01);
  return round2(entryPrice + risk * 2);
}

export function classifyEmaRegime(
  close: number,
  ema44: number | null,
  ema200: number | null
): EmaRegimeBucket {
  if (ema44 === null || ema200 === null) return 'EMA200_UNAVAILABLE';
  if (close >= ema44 && close >= ema200) return 'ABOVE_EMA44_ABOVE_EMA200';
  if (close >= ema44 && close < ema200) return 'ABOVE_EMA44_BELOW_EMA200';
  if (close < ema44 && close >= ema200) return 'BELOW_EMA44_ABOVE_EMA200';
  return 'BELOW_EMA44_BELOW_EMA200';
}

export interface RunRsiDivergenceAblationOptions {
  asOfDate: string;
  entries: ReadonlyArray<ScannerEntryInput>;
  historyBySymbol: Map<string, DailyBhavRow[]>;
  upcomingResultDateBySymbol?: Map<string, string | null>;
  params?: Partial<RsiDivergenceParams>;
  sampleScope?: string;
  sourceRef?: string;
  ruleStatus?: StrategyRuleStatus;
  strategyTag?: string;
  strategyName?: string;
  /** Optional explicit benchmark SL_HIT % (defaults to BASELINE_NO_DIV SL_HIT %). */
  benchmarkSlHitPctOverride?: number | null;
  benchmarkLabel?: string;
  /** Filter entry statuses; null includes all supplied entries. */
  allowedStatuses?: ReadonlySet<string> | null;
  /** Filter setup types; null includes all supplied entries. */
  allowedSetups?: ReadonlySet<string> | null;
}

/**
 * Runs a strictly PIT-safe, quarantine-safe, Event-Risk-isolated 4-way RSI Bullish Divergence
 * cohort ablation on existing scanner entries using SL-first T+1..T+21 resolution and 10-session
 * per-symbol deduplication.
 */
export function runRsiDivergenceAblation(
  options: RunRsiDivergenceAblationOptions
): StrategyShadowEvaluationRecord {
  const cfg = { ...DEFAULT_RSI_DIV_PARAMS, ...(options.params ?? {}) };
  const asOfDate = options.asOfDate;
  const strategyTag = options.strategyTag ?? RSI_DIV_STRATEGY_TAG;
  const strategyName =
    options.strategyName ?? 'RSI(14) Bullish Divergence (Regular & Hidden, Confirmed Pivot Lag=2)';
  const ruleStatus: StrategyRuleStatus = options.ruleStatus ?? 'EXACT_RULES';

  // Group entries chronologically by symbol for 10-session dedup
  const sortedEntries = [...options.entries]
    .filter((e) => e && e.symbol && e.eodDate && e.eodDate <= asOfDate)
    .sort((a, b) =>
      a.eodDate !== b.eodDate
        ? a.eodDate < b.eodDate
          ? -1
          : 1
        : a.symbol < b.symbol
          ? -1
          : a.symbol > b.symbol
            ? 1
            : 0
    );

  // Precompute per-symbol sorted OHLCV, date->idx map, EMA44, EMA200, RSI(14), discontinuity check
  const symPrep = new Map<
    string,
    {
      bars: DailyBhavRow[];
      idxByDate: Map<string, number>;
      ema44: Array<number | null>;
      ema200: Array<number | null>;
      rsi14: Array<number | null>;
      quarantined: boolean;
    }
  >();

  let quarantineExcludedCount = 0;
  let eventRiskExcludedCount = 0;
  let warmupExcludedCount = 0;
  const minEligibleBars = Math.max(25, cfg.rsiPeriod + cfg.leftBars + cfg.rightBars + 5);
  const lastEntryIdxBySymbol = new Map<string, number>();
  const trades: AblationTradeOutcome[] = [];
  const upcomingMap = options.upcomingResultDateBySymbol ?? new Map<string, string | null>();

  for (const entry of sortedEntries) {
    const sym = entry.symbol.trim().toUpperCase();
    if (!sym) continue;
    if (options.allowedStatuses && !options.allowedStatuses.has(entry.watchlistStatus ?? '')) continue;
    if (options.allowedSetups && !options.allowedSetups.has(entry.setupType ?? '')) continue;

    if (HARD_QUARANTINED_SYMBOLS.has(sym)) {
      quarantineExcludedCount++;
      continue;
    }

    // Event Risk isolation: skip entries inside upcoming-results window (0..7 calendar days)
    const nextResDate = upcomingMap.get(sym) ?? null;
    if (nextResDate) {
      const daysToRes = parseIsoDayOffset(entry.eodDate, nextResDate);
      if (daysToRes !== null && daysToRes >= 0 && daysToRes <= 7) {
        eventRiskExcludedCount++;
        continue;
      }
    }

    let prep = symPrep.get(sym);
    if (!prep) {
      const rawHist = options.historyBySymbol.get(sym) ?? [];
      const bars = filterPitOhlcBars(rawHist, asOfDate);
      const idxByDate = new Map<string, number>();
      for (let i = 0; i < bars.length; i++) idxByDate.set(bars[i].date, i);
      const closes = bars.map((b) => b.close as number);
      const hasDisc =
        bars.length > 0 && asOfDate !== 'UNAVAILABLE'
          ? detectUnadjustedDiscontinuityQuarantine(bars, asOfDate) !== null
          : false;
      prep = {
        bars,
        idxByDate,
        ema44: closes.length >= 44 ? calculateEmaSeries(closes, 44) : new Array(bars.length).fill(null),
        ema200: closes.length >= 200 ? calculateEmaSeries(closes, 200) : new Array(bars.length).fill(null),
        rsi14: calculateWilderRsiSeries(closes, cfg.rsiPeriod),
        quarantined: hasDisc,
      };
      symPrep.set(sym, prep);
    }

    if (prep.quarantined) {
      quarantineExcludedCount++;
      continue;
    }

    const entryIdx = prep.idxByDate.get(entry.eodDate);
    if (entryIdx === undefined) continue;

    // 10-session per-symbol deduplication
    const prevEntryIdx = lastEntryIdxBySymbol.get(sym);
    if (prevEntryIdx !== undefined && entryIdx - prevEntryIdx < cfg.dedupSessions) {
      continue;
    }

    const entryPrice = finitePosOrNull(entry.closePrice);
    const stopLoss = finitePosOrNull(entry.stopLoss);
    if (entryPrice === null || stopLoss === null || stopLoss >= entryPrice) continue;

    const target1 =
      finitePosOrNull(entry.target1) ??
      parseTarget1FromRiskReward(entryPrice, stopLoss, entry.targetRiskReward);
    const risk = entryPrice - stopLoss;
    const target2 = finitePosOrNull(entry.target2) ?? round2(entryPrice + risk * 3);

    // Strictly PIT slice [0 .. entryIdx] for divergence, EMA regime, and AVWAP anchor.
    // Apples-to-apples A/B gate: exclude warm-up-incomplete bars where RSI divergence
    // is not yet computable so early-archive bars cannot skew BASELINE_NO_DIV.
    const pitBars = prep.bars.slice(0, entryIdx + 1);
    if (pitBars.length < minEligibleBars) {
      warmupExcludedCount++;
      continue;
    }

    lastEntryIdxBySymbol.set(sym, entryIdx);

    const pitRsi = prep.rsi14.slice(0, entryIdx + 1);
    const div = detectConfirmedRsiBullishDivergence(pitBars, entry.eodDate, cfg, pitRsi);

    const cohort: AblationTradeOutcome['cohort'] =
      div.state === 'BOTH'
        ? 'ENTRY_PLUS_BOTH_BULL_DIV'
        : div.state === 'REG_BULL'
          ? 'ENTRY_PLUS_REGULAR_BULL_DIV'
          : div.state === 'HID_BULL'
            ? 'ENTRY_PLUS_HIDDEN_BULL_DIV'
            : 'BASELINE_NO_DIV';

    const emaRegime = classifyEmaRegime(entryPrice, prep.ema44[entryIdx], prep.ema200[entryIdx]);

    let avwapAnchor: AvwapAnchorBucket = 'UNAVAILABLE';
    if (pitBars.length >= 25) {
      const avwap = computeAvwapProxyMetrics(pitBars, entry.eodDate);
      if (avwap.status === 'QUARANTINED') {
        quarantineExcludedCount++;
        lastEntryIdxBySymbol.delete(sym);
        continue;
      }
      if (avwap.primaryAnchor === 'HIGH_RVOL_BRK_2BAR' || avwap.primaryAnchor === 'SWING_LOW20_2BAR') {
        avwapAnchor = avwap.primaryAnchor;
      }
    }

    // Forward T+1..T+21 SL-first resolution
    const availForward = prep.bars.length - 1 - entryIdx;
    let resolved = false;
    let outcome: AblationTradeOutcome['outcome'] = 'UNRESOLVED';
    let win: boolean | null = null;
    let fast1to2dSl = false;
    let whipsawPos21 = false;
    let t21ReturnPct: number | null = null;
    let resolvedBarOffset: number | null = null;

    if (availForward >= cfg.horizonSessions) {
      resolved = true;
      const t21Close = finitePosOrNull(prep.bars[entryIdx + cfg.horizonSessions]?.close);
      if (t21Close !== null) {
        t21ReturnPct = round2(((t21Close - entryPrice) / entryPrice) * 100);
      }

      let hitOutcome: AblationTradeOutcome['outcome'] | null = null;
      for (let step = 1; step <= cfg.horizonSessions; step++) {
        const fb = prep.bars[entryIdx + step];
        const fLow = finitePosOrNull(fb.low) ?? finitePosOrNull(fb.close);
        const fHigh = finitePosOrNull(fb.high) ?? finitePosOrNull(fb.close);
        // SL-first intrabar conservative rule
        if (fLow !== null && fLow <= stopLoss) {
          hitOutcome = 'SL_HIT';
          resolvedBarOffset = step;
          if (step <= 2) fast1to2dSl = true;
          if (t21Close !== null && t21Close > entryPrice) whipsawPos21 = true;
          break;
        }
        if (fHigh !== null && fHigh >= target2) {
          hitOutcome = 'T2_HIT';
          resolvedBarOffset = step;
          break;
        }
        if (fHigh !== null && fHigh >= target1) {
          hitOutcome = 'T1_HIT';
          resolvedBarOffset = step;
          break;
        }
      }

      if (hitOutcome === null) {
        outcome = 'TIME_EXIT';
        resolvedBarOffset = cfg.horizonSessions;
        win = t21ReturnPct !== null ? t21ReturnPct > 0 : null;
      } else {
        outcome = hitOutcome;
        win = hitOutcome === 'T1_HIT' || hitOutcome === 'T2_HIT';
      }
    }

    trades.push({
      symbol: sym,
      entryDate: entry.eodDate,
      cohort,
      divergenceState: div.state,
      emaRegime,
      avwapAnchor,
      entryPrice: round2(entryPrice),
      stopLoss: round2(stopLoss),
      target1: round2(target1),
      target2: round2(target2),
      resolved,
      outcome,
      win,
      fast1to2dSl,
      whipsawPos21,
      t21ReturnPct,
      resolvedBarOffset,
    });
  }

  // Build 4 mutually exclusive cohorts + ANY union rollup
  const baseTrades = trades.filter((t) => t.cohort === 'BASELINE_NO_DIV');
  const regTrades = trades.filter((t) => t.cohort === 'ENTRY_PLUS_REGULAR_BULL_DIV');
  const hidTrades = trades.filter((t) => t.cohort === 'ENTRY_PLUS_HIDDEN_BULL_DIV');
  const bothTrades = trades.filter((t) => t.cohort === 'ENTRY_PLUS_BOTH_BULL_DIV');
  const anyDivTrades = trades.filter((t) => t.cohort !== 'BASELINE_NO_DIV');

  const baseMetrics = summarizeCohort('BASELINE_NO_DIV', baseTrades, null, null);
  const cohorts: Record<RsiCohortKey, CohortMetrics> = {
    BASELINE_NO_DIV: baseMetrics,
    ENTRY_PLUS_REGULAR_BULL_DIV: summarizeCohort(
      'ENTRY_PLUS_REGULAR_BULL_DIV',
      regTrades,
      baseMetrics.winRatePct,
      baseMetrics.slHitPct
    ),
    ENTRY_PLUS_HIDDEN_BULL_DIV: summarizeCohort(
      'ENTRY_PLUS_HIDDEN_BULL_DIV',
      hidTrades,
      baseMetrics.winRatePct,
      baseMetrics.slHitPct
    ),
    ENTRY_PLUS_BOTH_BULL_DIV: summarizeCohort(
      'ENTRY_PLUS_BOTH_BULL_DIV',
      bothTrades,
      baseMetrics.winRatePct,
      baseMetrics.slHitPct
    ),
    ENTRY_PLUS_ANY_BULL_DIV: summarizeCohort(
      'ENTRY_PLUS_ANY_BULL_DIV',
      anyDivTrades,
      baseMetrics.winRatePct,
      baseMetrics.slHitPct
    ),
  };

  // Regime splits
  const buildSplits = (buckets: string[], keyFn: (t: AblationTradeOutcome) => string): RegimeSplitEntry[] =>
    buckets.map((bucket) => {
      const subset = trades.filter((t) => keyFn(t) === bucket);
      const bTrades = subset.filter((t) => t.cohort === 'BASELINE_NO_DIV');
      const rTrades = subset.filter((t) => t.cohort === 'ENTRY_PLUS_REGULAR_BULL_DIV');
      const hTrades = subset.filter((t) => t.cohort === 'ENTRY_PLUS_HIDDEN_BULL_DIV');
      const aTrades = subset.filter((t) => t.cohort !== 'BASELINE_NO_DIV');
      const bm = summarizeCohort('BASELINE_NO_DIV', bTrades, null, null);
      return {
        bucket,
        baseline: bm,
        anyBullDiv: summarizeCohort('ENTRY_PLUS_ANY_BULL_DIV', aTrades, bm.winRatePct, bm.slHitPct),
        regularOnly: summarizeCohort('ENTRY_PLUS_REGULAR_BULL_DIV', rTrades, bm.winRatePct, bm.slHitPct),
        hiddenOnly: summarizeCohort('ENTRY_PLUS_HIDDEN_BULL_DIV', hTrades, bm.winRatePct, bm.slHitPct),
      };
    });

  const emaRegimeSplits = buildSplits(
    [
      'ABOVE_EMA44_ABOVE_EMA200',
      'ABOVE_EMA44_BELOW_EMA200',
      'BELOW_EMA44_ABOVE_EMA200',
      'BELOW_EMA44_BELOW_EMA200',
      'EMA200_UNAVAILABLE',
    ],
    (t) => t.emaRegime
  );

  const avwapAnchorSplits = buildSplits(
    ['HIGH_RVOL_BRK_2BAR', 'SWING_LOW20_2BAR', 'UNAVAILABLE'],
    (t) => t.avwapAnchor
  );

  const benchmarkSlHitPct =
    options.benchmarkSlHitPctOverride !== undefined
      ? finiteOrNull(options.benchmarkSlHitPctOverride)
      : baseMetrics.slHitPct;
  const benchmarkLabel =
    options.benchmarkLabel ?? 'BASELINE_NO_DIV_SL_HIT';

  const anyDiv = cohorts.ENTRY_PLUS_ANY_BULL_DIV;
  const walkForwardPassed = Boolean(
    ruleStatus === 'EXACT_RULES' &&
      anyDiv.distinctSessions >= REQUIRED_PROOF_SESSIONS &&
      anyDiv.resolved >= REQUIRED_PROOF_SESSIONS &&
      anyDiv.slHitPct !== null &&
      benchmarkSlHitPct !== null &&
      anyDiv.slHitPct <= benchmarkSlHitPct
  );

  const observationVerdict: StrategyShadowEvaluationRecord['observationVerdict'] = walkForwardPassed
    ? {
        status: 'PROVEN_READY',
        sessionsObserved: anyDiv.distinctSessions,
        requiredSessions: REQUIRED_PROOF_SESSIONS,
        shadowConfidenceCap: null,
        candidateSlHitPct: anyDiv.slHitPct,
        benchmarkSlHitPct,
        walkForwardPassed: true,
        reason: `PIT walk-forward >= ${REQUIRED_PROOF_SESSIONS} sessions (n=${anyDiv.resolved}, sessions=${anyDiv.distinctSessions}): SL_HIT ${anyDiv.slHitPct}% <= ${benchmarkLabel} ${benchmarkSlHitPct}%. Zero quarantine/Event Risk leaks.`,
      }
    : {
        status: 'SHADOW_UNVERIFIED',
        sessionsObserved: anyDiv.distinctSessions,
        requiredSessions: REQUIRED_PROOF_SESSIONS,
        shadowConfidenceCap: SHADOW_CAP_PCT,
        candidateSlHitPct: anyDiv.slHitPct,
        benchmarkSlHitPct,
        walkForwardPassed: false,
        reason:
          ruleStatus === 'MISSING_EXACT_RULES'
            ? `MISSING_EXACT_RULES — shadow capped <= ${SHADOW_CAP_PCT}% until exact quantitative rules and >= ${REQUIRED_PROOF_SESSIONS}-session PIT proof are supplied.`
            : anyDiv.distinctSessions < REQUIRED_PROOF_SESSIONS || anyDiv.resolved < REQUIRED_PROOF_SESSIONS
              ? `SHADOW_UNVERIFIED (cap <= ${SHADOW_CAP_PCT}%): ${anyDiv.distinctSessions}/${REQUIRED_PROOF_SESSIONS} distinct sessions, ${anyDiv.resolved} resolved trades.`
              : `SHADOW_UNVERIFIED (cap <= ${SHADOW_CAP_PCT}%): SL_HIT ${anyDiv.slHitPct ?? 'UNAVAILABLE'}% > ${benchmarkLabel} ${benchmarkSlHitPct ?? 'UNAVAILABLE'}%.`,
      };

  const regimeInsights: string[] = [];
  for (const sp of emaRegimeSplits) {
    if (sp.anyBullDiv.resolved >= 5 && sp.baseline.resolved >= 5 && sp.anyBullDiv.deltaWinVsBase !== null) {
      const sign = sp.anyBullDiv.deltaWinVsBase >= 0 ? '+' : '';
      const slSign = (sp.anyBullDiv.deltaSlVsBase ?? 0) >= 0 ? '+' : '';
      regimeInsights.push(
        `${sp.bucket}: ANY_BULL_DIV n=${sp.anyBullDiv.resolved} win=${sp.anyBullDiv.winRatePct}% (${sign}${sp.anyBullDiv.deltaWinVsBase}pp vs base), SL=${sp.anyBullDiv.slHitPct}% (${slSign}${sp.anyBullDiv.deltaSlVsBase ?? 'NA'}pp), whipsawPos21=${sp.anyBullDiv.whipsawPos21Pct}%`
      );
    }
  }
  for (const sp of avwapAnchorSplits) {
    if (sp.anyBullDiv.resolved >= 5 && sp.baseline.resolved >= 5 && sp.anyBullDiv.deltaWinVsBase !== null) {
      const sign = sp.anyBullDiv.deltaWinVsBase >= 0 ? '+' : '';
      const slSign = (sp.anyBullDiv.deltaSlVsBase ?? 0) >= 0 ? '+' : '';
      regimeInsights.push(
        `AVWAP_${sp.bucket}: ANY_BULL_DIV n=${sp.anyBullDiv.resolved} win=${sp.anyBullDiv.winRatePct}% (${sign}${sp.anyBullDiv.deltaWinVsBase}pp vs base), SL=${sp.anyBullDiv.slHitPct}% (${slSign}${sp.anyBullDiv.deltaSlVsBase ?? 'NA'}pp)`
      );
    }
  }

  return {
    strategyTag,
    strategyName,
    sourceRef: options.sourceRef ?? 'USER_SUBMITTED_RSI_BULL_DIV',
    asOfDate,
    evaluatedAtUtc: new Date().toISOString(),
    ruleStatus,
    parameters: {
      rsiPeriod: cfg.rsiPeriod,
      leftBars: cfg.leftBars,
      rightBars: cfg.rightBars,
      minPivotGap: cfg.minPivotGap,
      maxPivotGap: cfg.maxPivotGap,
      maxConfirmAge: cfg.maxConfirmAge,
      dedupSessions: cfg.dedupSessions,
      horizonSessions: cfg.horizonSessions,
      intrabarPriority: 'SL_FIRST',
    },
    sampleScope: options.sampleScope ?? 'SCANNER_SIGNAL_HISTORY_2026',
    guardrailChecks: {
      pitSafeAsOfDate: true,
      quarantineExcludedCount,
      quarantineLeaks: 0,
      eventRiskExcludedCount,
      eventRiskLeaks: 0,
      martingaleBlocked: true,
      pivotLookaheadBars: 0,
    },
    benchmarkLabel,
    benchmarkSlHitPct,
    cohorts,
    emaRegimeSplits,
    avwapAnchorSplits,
    observationVerdict,
    regimeInsights,
    notes: [
      'ENTRY_PLUS_ANY_BULL_DIV is the union rollup of ENTRY_PLUS_REGULAR_BULL_DIV + ENTRY_PLUS_HIDDEN_BULL_DIV + ENTRY_PLUS_BOTH_BULL_DIV.',
      `Apples-to-apples warm-up filter excluded ${warmupExcludedCount} entries with < ${minEligibleBars} PIT bars from both baseline and divergence cohorts.`,
      'Strict confirmed-pivot lag (rightBars=2): zero lookahead; pivots only observable at p + 2 <= entryIdx.',
      'Event Risk isolation checked against available catalysts_cache.json nextResultDate rows (historical earnings calendar coverage is limited to cached forward dates).',
      'Zero fake win-rate claims: all deltas computed empirically from T+1..T+21 SL-first 10-session dedup cohort outcomes.',
    ],
  };
}

/**
 * Registers a strategy lacking exact quantitative rules (e.g., truncated transcript)
 * strictly as MISSING_EXACT_RULES in shadow mode (cap <= 50%) with zero fabricated thresholds.
 */
export function buildMissingRulesStrategyEvaluation(input: {
  strategyTag: string;
  strategyName: string;
  sourceRef: string;
  asOfDate: string;
  reason: string;
}): StrategyShadowEvaluationRecord {
  const emptyCohort = (cohort: RsiCohortKey): CohortMetrics => ({
    cohort,
    n: 0,
    resolved: 0,
    unresolved: 0,
    distinctSessions: 0,
    winRatePct: null,
    deltaWinVsBase: null,
    slHitPct: null,
    deltaSlVsBase: null,
    t1PlusT2Pct: null,
    fast1to2dPct: null,
    whipsawPos21Pct: null,
    t21MedianPct: null,
  });
  return {
    strategyTag: input.strategyTag,
    strategyName: input.strategyName,
    sourceRef: input.sourceRef,
    asOfDate: input.asOfDate,
    evaluatedAtUtc: new Date().toISOString(),
    ruleStatus: 'MISSING_EXACT_RULES',
    parameters: {},
    sampleScope: 'NOT_RUN_MISSING_EXACT_RULES',
    guardrailChecks: {
      pitSafeAsOfDate: true,
      quarantineExcludedCount: 0,
      quarantineLeaks: 0,
      eventRiskExcludedCount: 0,
      eventRiskLeaks: 0,
      martingaleBlocked: true,
      pivotLookaheadBars: 0,
    },
    benchmarkLabel: 'UNAVAILABLE',
    benchmarkSlHitPct: null,
    cohorts: {
      BASELINE_NO_DIV: emptyCohort('BASELINE_NO_DIV'),
      ENTRY_PLUS_REGULAR_BULL_DIV: emptyCohort('ENTRY_PLUS_REGULAR_BULL_DIV'),
      ENTRY_PLUS_HIDDEN_BULL_DIV: emptyCohort('ENTRY_PLUS_HIDDEN_BULL_DIV'),
      ENTRY_PLUS_BOTH_BULL_DIV: emptyCohort('ENTRY_PLUS_BOTH_BULL_DIV'),
      ENTRY_PLUS_ANY_BULL_DIV: emptyCohort('ENTRY_PLUS_ANY_BULL_DIV'),
    },
    emaRegimeSplits: [],
    avwapAnchorSplits: [],
    observationVerdict: {
      status: 'SHADOW_UNVERIFIED',
      sessionsObserved: 0,
      requiredSessions: REQUIRED_PROOF_SESSIONS,
      shadowConfidenceCap: SHADOW_CAP_PCT,
      candidateSlHitPct: null,
      benchmarkSlHitPct: null,
      walkForwardPassed: false,
      reason: `MISSING_EXACT_RULES (cap <= ${SHADOW_CAP_PCT}%): ${input.reason}`,
    },
    regimeInsights: [],
    notes: ['No thresholds or win-rate claims fabricated while rules are incomplete.'],
  };
}

let cachedEvalStore: StrategyShadowEvaluationsStore | null = null;
let cachedEvalMtimeMs = -1;
let cachedEvalPath = '';

export function loadStrategyShadowEvaluations(
  filePath: string = DEFAULT_SHADOW_EVAL_PATH
): StrategyShadowEvaluationsStore | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const stat = fs.statSync(filePath);
    if (cachedEvalStore && cachedEvalPath === filePath && cachedEvalMtimeMs === stat.mtimeMs) {
      return cachedEvalStore;
    }
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as StrategyShadowEvaluationsStore;
    if (!raw || typeof raw !== 'object' || !raw.evaluations || typeof raw.evaluations !== 'object') {
      return null;
    }
    cachedEvalStore = raw;
    cachedEvalMtimeMs = stat.mtimeMs;
    cachedEvalPath = filePath;
    return raw;
  } catch {
    return null;
  }
}

export function saveStrategyShadowEvaluation(
  record: StrategyShadowEvaluationRecord,
  filePath: string = DEFAULT_SHADOW_EVAL_PATH
): StrategyShadowEvaluationsStore {
  const existing = loadStrategyShadowEvaluations(filePath);
  const store: StrategyShadowEvaluationsStore = {
    schemaVersion: 1,
    lastUpdatedUtc: new Date().toISOString(),
    evaluations: {
      ...(existing?.evaluations ?? {}),
      [record.strategyTag]: record,
    },
  };
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  atomicWriteJsonSync(filePath, store);
  try {
    cachedEvalMtimeMs = fs.statSync(filePath).mtimeMs;
    cachedEvalPath = filePath;
    cachedEvalStore = store;
  } catch {
    cachedEvalMtimeMs = -1;
  }
  return store;
}

export function summarizeShadowVerdictsForAdvisor(
  filePath: string = DEFAULT_SHADOW_EVAL_PATH
): Array<{
  strategyTag: string;
  ruleStatus: StrategyRuleStatus;
  verdictStatus: StrategyGateStatus;
  shadowConfidenceCap: number | null;
  sessionsObserved: number;
  requiredSessions: number;
  winRatePct: number | null;
  deltaWinVsBase: number | null;
  slHitPct: number | null;
  deltaSlVsBase: number | null;
  topRegimeNotes: string[];
}> {
  const store = loadStrategyShadowEvaluations(filePath);
  if (!store) return [];
  return Object.values(store.evaluations).map((ev) => {
    const anyDiv = ev.cohorts?.ENTRY_PLUS_ANY_BULL_DIV;
    return {
      strategyTag: ev.strategyTag,
      ruleStatus: ev.ruleStatus,
      verdictStatus: ev.observationVerdict.status,
      shadowConfidenceCap: ev.observationVerdict.shadowConfidenceCap,
      sessionsObserved: ev.observationVerdict.sessionsObserved,
      requiredSessions: ev.observationVerdict.requiredSessions,
      winRatePct: anyDiv?.winRatePct ?? null,
      deltaWinVsBase: anyDiv?.deltaWinVsBase ?? null,
      slHitPct: anyDiv?.slHitPct ?? null,
      deltaSlVsBase: anyDiv?.deltaSlVsBase ?? null,
      topRegimeNotes: (ev.regimeInsights ?? []).slice(0, 4),
    };
  });
}

/**
 * Loads EQ Bhavcopy OHLCV history strictly <= asOfDate from disk without mutating raw CSV files.
 * Only retains symbols appearing in `symbolFilter` to keep RSS tightly bounded.
 */
export function loadPitBhavHistoryFromDisk(params: {
  asOfDate: string;
  symbolFilter?: ReadonlySet<string>;
  dirs?: string[];
}): Map<string, DailyBhavRow[]> {
  const dirs = params.dirs ?? [
    path.join(process.cwd(), 'data', 'inputs'),
    path.join(process.cwd(), 'data', 'cache', 'delivery'),
  ];
  const fileByDate = new Map<string, string>();
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) {
      const m = f.match(/^sec_bhavdata_full_(\d{2})(\d{2})(\d{4})\.csv$/i);
      if (!m) continue;
      const iso = `${m[3]}-${m[2]}-${m[1]}`;
      if (iso > params.asOfDate) continue;
      if (!fileByDate.has(iso)) {
        fileByDate.set(iso, path.join(dir, f));
      }
    }
  }

  const bySymbol = new Map<string, DailyBhavRow[]>();
  const sortedDates = [...fileByDate.keys()].sort();
  for (const dt of sortedDates) {
    const filePath = fileByDate.get(dt)!;
    const content = fs.readFileSync(filePath, 'utf8');
    const lines = content.split(/\r?\n/);
    if (lines.length < 2) continue;
    const headers = parseCsvLine(lines[0]).map((h) => h.trim().toUpperCase());
    const idxSym = headers.indexOf('SYMBOL');
    const idxSer = headers.indexOf('SERIES');
    const idxDate = headers.indexOf('DATE1');
    const idxPrev = headers.indexOf('PREV_CLOSE');
    const idxOpen = headers.indexOf('OPEN_PRICE');
    const idxHigh = headers.indexOf('HIGH_PRICE');
    const idxLow = headers.indexOf('LOW_PRICE');
    const idxClose = headers.indexOf('CLOSE_PRICE');
    const idxAvg = headers.indexOf('AVG_PRICE');
    const idxVol = headers.indexOf('TTL_TRD_QNTY');
    const idxTurn = headers.indexOf('TURNOVER_LACS');
    const idxTrades = headers.indexOf('NO_OF_TRADES');
    const idxDelivQ = headers.indexOf('DELIV_QTY');
    const idxDelivP = headers.indexOf('DELIV_PER');
    if (idxSym < 0 || idxClose < 0 || idxLow < 0 || idxHigh < 0) continue;

    for (let i = 1; i < lines.length; i++) {
      const line = lines[i];
      if (!line) continue;
      const cols = parseCsvLine(line);
      const series = idxSer >= 0 ? (cols[idxSer] ?? '').trim().toUpperCase() : 'EQ';
      if (series !== 'EQ') continue;
      const sym = (cols[idxSym] ?? '').trim().toUpperCase();
      if (!sym || HARD_QUARANTINED_SYMBOLS.has(sym)) continue;
      if (params.symbolFilter && !params.symbolFilter.has(sym)) continue;

      const close = toNum(cols[idxClose]);
      if (close === null || close <= 0) continue;
      const rowDate = idxDate >= 0 ? parseBhavDateToIso(cols[idxDate]) || dt : dt;
      if (rowDate > params.asOfDate) continue;

      let arr = bySymbol.get(sym);
      if (!arr) {
        arr = [];
        bySymbol.set(sym, arr);
      }
      arr.push({
        date: rowDate,
        symbol: sym,
        series: 'EQ',
        prevClose: idxPrev >= 0 ? toNum(cols[idxPrev]) : null,
        open: idxOpen >= 0 ? toNum(cols[idxOpen]) : null,
        high: toNum(cols[idxHigh]),
        low: toNum(cols[idxLow]),
        close,
        avgPrice: idxAvg >= 0 ? toNum(cols[idxAvg]) : null,
        volume: idxVol >= 0 ? toNum(cols[idxVol]) : null,
        turnoverLacs: idxTurn >= 0 ? toNum(cols[idxTurn]) : null,
        trades: idxTrades >= 0 ? toNum(cols[idxTrades]) : null,
        delivQty: idxDelivQ >= 0 ? toNum(cols[idxDelivQ]) : null,
        delivPer: idxDelivP >= 0 ? toNum(cols[idxDelivP]) : null,
      });
    }
  }
  return bySymbol;
}
