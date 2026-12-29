import crypto from 'node:crypto';
import type { DailyBhavRow } from '../src/types/trading.ts';
import { detectUnadjustedDiscontinuityQuarantine } from './corporateActionSeam.ts';

export const AIMI_ANALOGUE_MODEL_ID = 'AIMI_PRICE_HISTORICAL_ANALOGUE';
export const AIMI_ANALOGUE_MODEL_VERSION = '1.0.0';
const MIN_LOOKBACK = 60;
const DEFAULT_NEIGHBOURS = 100;

export type AnalogueHorizon = 1 | 3 | 5 | 10 | 20;

export interface HistoricalPriceHistory {
  symbol: string;
  bars: ReadonlyArray<DailyBhavRow>;
}

export interface HistoricalAnalogueForecast {
  status: 'READY' | 'INSUFFICIENT_HISTORY' | 'INSUFFICIENT_ANALOGUES' | 'DATA_QUALITY_BLOCKED';
  symbol: string;
  horizon: AnalogueHorizon;
  target: 'CLOSE_ABOVE_BASELINE';
  modelId: string;
  modelVersion: string;
  asOfSessionDate: string;
  trainingDataCutoffDate: string;
  trainingDatasetHash: string | null;
  probabilityAboveBaselinePct: number | null;
  confidenceInterval95Pct: { lower: number; upper: number } | null;
  sampleCount: number;
  distinctSymbolCount: number;
  effectiveSampleSize: number;
  sampleQuality: 'LOW_SAMPLE' | 'PROVISIONAL';
  featureSnapshot: Record<string, number>;
  limitations: string[];
  counterEvidence: string[];
  invalidationConditions: string[];
}

interface FeatureVector {
  return5Pct: number;
  return20Pct: number;
  return60Pct: number;
  ema21GapPct: number;
  ema44GapPct: number;
  volatility20Pct: number;
  turnoverRatio5v20: number;
}

interface AnalogueSample {
  id: string;
  symbol: string;
  date: string;
  features: FeatureVector;
  outcome: 0 | 1;
}

const FEATURE_KEYS: Array<keyof FeatureVector> = [
  'return5Pct', 'return20Pct', 'return60Pct', 'ema21GapPct',
  'ema44GapPct', 'volatility20Pct', 'turnoverRatio5v20',
];

function toFeatureSnapshot(features: FeatureVector): Record<string, number> {
  return Object.fromEntries(
    FEATURE_KEYS.map(key => [key, Number(features[key].toFixed(6))]),
  ) as Record<string, number>;
}

function isIsoDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

function positive(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function validBar(bar: DailyBhavRow, symbol: string): boolean {
  return Boolean(bar && typeof bar.symbol === 'string' && bar.symbol.trim().toUpperCase() === symbol &&
    typeof bar.series === 'string' && bar.series.trim().toUpperCase() === 'EQ' &&
    isIsoDate(bar.date) && positive(bar.open) && positive(bar.high) &&
    positive(bar.low) && positive(bar.close) && positive(bar.volume) &&
    bar.high! >= bar.low! && bar.close! >= bar.low! && bar.close! <= bar.high! &&
    (bar.trades === null || (typeof bar.trades === 'number' && Number.isFinite(bar.trades) && bar.trades > 0)));
}

function ema(values: number[], period: number): number {
  const alpha = 2 / (period + 1);
  let result = values[0]!;
  for (let i = 1; i < values.length; i++) result = values[i]! * alpha + result * (1 - alpha);
  return result;
}

function mean(values: number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function standardDeviation(values: number[]): number {
  const avg = mean(values);
  return Math.sqrt(mean(values.map(value => (value - avg) ** 2)));
}

export function buildHistoricalAnalogueFeatures(history: ReadonlyArray<DailyBhavRow>, index: number): FeatureVector | null {
  if (!Number.isInteger(index) || index < MIN_LOOKBACK || index >= history.length) return null;
  const window = history.slice(index - MIN_LOOKBACK, index + 1);
  if (window.length !== MIN_LOOKBACK + 1) return null;
  const closes = window.map(bar => bar.close);
  const volumes = window.map(bar => bar.volume);
  if (closes.some(value => !positive(value)) || volumes.some(value => !positive(value))) return null;
  const numericCloses = closes as number[];
  const numericVolumes = volumes as number[];
  const returns20: number[] = [];
  for (let i = numericCloses.length - 20; i < numericCloses.length; i++) {
    const prior = numericCloses[i - 1]!;
    const current = numericCloses[i]!;
    if (!positive(prior) || !positive(current)) return null;
    returns20.push(Math.log(current / prior) * 100);
  }
  const latest = numericCloses.at(-1)!;
  const ema21 = ema(numericCloses.slice(-21), 21);
  const ema44 = ema(numericCloses.slice(-44), 44);
  const previous20Volume = mean(numericVolumes.slice(-25, -5));
  const recent5Volume = mean(numericVolumes.slice(-5));
  if (!positive(previous20Volume) || !positive(recent5Volume)) return null;
  return {
    return5Pct: (latest / numericCloses[numericCloses.length - 6]! - 1) * 100,
    return20Pct: (latest / numericCloses[numericCloses.length - 21]! - 1) * 100,
    return60Pct: (latest / numericCloses[0]! - 1) * 100,
    ema21GapPct: (latest / ema21 - 1) * 100,
    ema44GapPct: (latest / ema44 - 1) * 100,
    volatility20Pct: standardDeviation(returns20),
    turnoverRatio5v20: recent5Volume / previous20Volume,
  };
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

function scaleFor(values: number[]): { center: number; scale: number } {
  const center = median(values);
  const mad = median(values.map(value => Math.abs(value - center))) * 1.4826;
  const sd = standardDeviation(values);
  return { center, scale: mad > 1e-9 ? mad : sd > 1e-9 ? sd : 1 };
}

function distance(a: FeatureVector, b: FeatureVector, scales: Record<keyof FeatureVector, { center: number; scale: number }>): number {
  return mean(FEATURE_KEYS.map(key => ((a[key] - b[key]) / scales[key].scale) ** 2));
}

function wilsonInterval(probability: number, effectiveN: number): { lower: number; upper: number } {
  const z = 1.96;
  const z2 = z * z;
  const denominator = 1 + z2 / effectiveN;
  const center = (probability + z2 / (2 * effectiveN)) / denominator;
  const margin = z * Math.sqrt((probability * (1 - probability) / effectiveN) + z2 / (4 * effectiveN * effectiveN)) / denominator;
  return {
    lower: Math.max(0, (center - margin) * 100),
    upper: Math.min(100, (center + margin) * 100),
  };
}

function hashDataset(samples: AnalogueSample[], asOfDate: string, horizon: AnalogueHorizon): string {
  const payload = samples.map(sample => [sample.id, sample.outcome, ...FEATURE_KEYS.map(key => Number(sample.features[key].toFixed(6)))] );
  return crypto.createHash('sha256').update(JSON.stringify({ version: AIMI_ANALOGUE_MODEL_VERSION, asOfDate, horizon, payload })).digest('hex');
}

function baseResult(symbol: string, horizon: AnalogueHorizon, asOfDate: string, status: HistoricalAnalogueForecast['status']): HistoricalAnalogueForecast {
  return {
    status, symbol, horizon, target: 'CLOSE_ABOVE_BASELINE',
    modelId: AIMI_ANALOGUE_MODEL_ID, modelVersion: AIMI_ANALOGUE_MODEL_VERSION,
    asOfSessionDate: asOfDate, trainingDataCutoffDate: asOfDate,
    trainingDatasetHash: null, probabilityAboveBaselinePct: null,
    confidenceInterval95Pct: null, sampleCount: 0, distinctSymbolCount: 0,
    effectiveSampleSize: 0, sampleQuality: 'LOW_SAMPLE', featureSnapshot: {},
    limitations: [
      'Price-only historical analogues; no fundamentals, news, Scanner eligibility, or trading rules are inputs.',
      'The outcome is close above the baseline after exactly N subsequent valid EQ bars, not return magnitude, dividends, total return, or trade profitability.',
      'The current archive is a rolling 220-session window; results do not represent a multi-year or all-regime study.',
      'Analogue windows overlap across dates and are not statistically independent.',
      'The model is experimental and not yet empirically calibrated.',
    ],
    counterEvidence: [],
    invalidationConditions: [
      'Invalidate if the as-of EQ bar is revised, duplicated, or fails OHLCV validation.',
      'Invalidate if an unverified corporate-action price discontinuity is found in the feature or outcome window.',
      'Recompute if the validated Bhavcopy archive or feature implementation changes.',
    ],
  };
}

/**
 * Deterministic cross-sectional analogue estimator. Every training label must have
 * its complete N-session outcome window at or before the supplied as-of date.
 * No mutable Scanner snapshots or post-as-of fields are read.
 */
export function buildHistoricalAnalogueForecast(input: {
  symbol: string;
  horizon: AnalogueHorizon;
  asOfSessionDate: string;
  histories: ReadonlyArray<HistoricalPriceHistory>;
  maxNeighbours?: number;
}): HistoricalAnalogueForecast {
  const symbol = input.symbol.trim().toUpperCase();
  const { horizon, asOfSessionDate } = input;
  if (!/^[A-Z0-9&.-]{1,30}$/.test(symbol) || !isIsoDate(asOfSessionDate) ||
      ![1, 3, 5, 10, 20].includes(horizon)) {
    return baseResult(symbol, horizon, asOfSessionDate, 'DATA_QUALITY_BLOCKED');
  }
  const targetMatches = input.histories.filter(item => typeof item?.symbol === 'string' && item.symbol.trim().toUpperCase() === symbol);
  if (targetMatches.length !== 1) return baseResult(symbol, horizon, asOfSessionDate, targetMatches.length ? 'DATA_QUALITY_BLOCKED' : 'INSUFFICIENT_HISTORY');
  const targetHistory = targetMatches[0]!.bars;
  if (!Array.isArray(targetHistory)) return baseResult(symbol, horizon, asOfSessionDate, 'DATA_QUALITY_BLOCKED');
  const targetBars = targetHistory.filter(bar => bar && typeof bar.date === 'string' && bar.date <= asOfSessionDate && typeof bar.series === 'string' && bar.series.trim().toUpperCase() === 'EQ')
    .slice().sort((a, b) => a.date.localeCompare(b.date));
  if (targetBars.length < MIN_LOOKBACK + 1) return baseResult(symbol, horizon, asOfSessionDate, 'INSUFFICIENT_HISTORY');
  const targetIndex = targetBars.length - 1;
  if (targetBars[targetIndex]!.date !== asOfSessionDate) return baseResult(symbol, horizon, asOfSessionDate, 'INSUFFICIENT_HISTORY');
  const targetWindow = targetBars.slice(targetIndex - MIN_LOOKBACK, targetIndex + 1);
  if (targetWindow.length !== MIN_LOOKBACK + 1 ||
      targetWindow.some((bar, i) => !validBar(bar, symbol) || (i > 0 && targetWindow[i - 1]!.date >= bar.date))) {
    return baseResult(symbol, horizon, asOfSessionDate, 'DATA_QUALITY_BLOCKED');
  }
  if (detectUnadjustedDiscontinuityQuarantine(targetWindow, asOfSessionDate)?.quarantined) {
    return baseResult(symbol, horizon, asOfSessionDate, 'DATA_QUALITY_BLOCKED');
  }
  const targetFeatures = buildHistoricalAnalogueFeatures(targetBars, targetIndex);
  if (!targetFeatures) return baseResult(symbol, horizon, asOfSessionDate, 'INSUFFICIENT_HISTORY');

  const samples: AnalogueSample[] = [];
  const historySymbolCounts = new Map<string, number>();
  for (const item of input.histories) {
    if (typeof item?.symbol !== 'string') continue;
    const key = item.symbol.trim().toUpperCase();
    historySymbolCounts.set(key, (historySymbolCounts.get(key) ?? 0) + 1);
  }
  const seenSymbols = new Set<string>();
  const seenSampleIds = new Set<string>();
  for (const item of input.histories) {
    if (!item || typeof item.symbol !== 'string' || !Array.isArray(item.bars)) continue;
    const sampleSymbol = item.symbol.trim().toUpperCase();
    if (!/^[A-Z0-9&.-]{1,30}$/.test(sampleSymbol) || historySymbolCounts.get(sampleSymbol) !== 1 || seenSymbols.has(sampleSymbol)) continue;
    seenSymbols.add(sampleSymbol);
    const bars = item.bars.filter(bar => bar && typeof bar.date === 'string' && bar.date <= asOfSessionDate && typeof bar.series === 'string' && bar.series.trim().toUpperCase() === 'EQ')
      .slice().sort((a, b) => a.date.localeCompare(b.date));
    if (bars.length < MIN_LOOKBACK + horizon + 1) continue;
    const stride = Math.max(5, horizon);
    for (let index = MIN_LOOKBACK; index + horizon < bars.length; index += stride) {
      const baseline = bars[index]!;
      const forward = bars.slice(index + 1, index + horizon + 1);
      const featureWindow = bars.slice(index - MIN_LOOKBACK, index + 1);
      if (baseline.date >= asOfSessionDate || forward.length !== horizon ||
          forward[0]!.date <= baseline.date || forward.at(-1)!.date > asOfSessionDate ||
          featureWindow.length !== MIN_LOOKBACK + 1 ||
          featureWindow.some((bar, i) => !validBar(bar, sampleSymbol) || (i > 0 && featureWindow[i - 1]!.date >= bar.date)) ||
          forward.some((bar, i) => !validBar(bar, sampleSymbol) || (i > 0 && forward[i - 1]!.date >= bar.date))) continue;
      if (detectUnadjustedDiscontinuityQuarantine([...featureWindow, ...forward], asOfSessionDate)?.quarantined) continue;
      const features = buildHistoricalAnalogueFeatures(bars, index);
      if (!features) continue;
      const id = `${sampleSymbol}:${baseline.date}`;
      if (seenSampleIds.has(id)) continue;
      seenSampleIds.add(id);
      const exitClose = forward.at(-1)!.close!;
      samples.push({
        id,
        symbol: sampleSymbol,
        date: baseline.date,
        features,
        outcome: exitClose > baseline.close! ? 1 : 0,
      });
    }
  }
  if (samples.length < 30) return { ...baseResult(symbol, horizon, asOfSessionDate, 'INSUFFICIENT_ANALOGUES'), sampleCount: samples.length, featureSnapshot: toFeatureSnapshot(targetFeatures) };

  const scales = Object.fromEntries(FEATURE_KEYS.map(key => [key, scaleFor(samples.map(sample => sample.features[key]))])) as Record<keyof FeatureVector, { center: number; scale: number }>;
  const ranked = samples.map(sample => ({ sample, distance: distance(targetFeatures, sample.features, scales) }))
    .sort((a, b) => a.distance - b.distance || a.sample.id.localeCompare(b.sample.id));
  const requestedNeighbours = Number.isInteger(input.maxNeighbours) ? Number(input.maxNeighbours) : DEFAULT_NEIGHBOURS;
  const limit = Math.max(30, Math.min(requestedNeighbours, 500));
  const selected: typeof ranked = [];
  const perSymbol = new Map<string, number>();
  for (const candidate of ranked) {
    const count = perSymbol.get(candidate.sample.symbol) ?? 0;
    if (count >= 3) continue;
    selected.push(candidate);
    perSymbol.set(candidate.sample.symbol, count + 1);
    if (selected.length >= limit) break;
  }
  const distinctSymbolCount = perSymbol.size;
  if (selected.length < 30 || distinctSymbolCount < 10) {
    return { ...baseResult(symbol, horizon, asOfSessionDate, 'INSUFFICIENT_ANALOGUES'), sampleCount: selected.length, distinctSymbolCount, featureSnapshot: toFeatureSnapshot(targetFeatures) };
  }
  const weighted = selected.map(item => ({ outcome: item.sample.outcome, weight: 1 / (1 + Math.sqrt(item.distance)) }));
  const weightSum = weighted.reduce((sum, item) => sum + item.weight, 0);
  const weightSquaredSum = weighted.reduce((sum, item) => sum + item.weight ** 2, 0);
  const positiveWeight = weighted.reduce((sum, item) => sum + item.weight * item.outcome, 0);
  const probability = (positiveWeight + 1) / (weightSum + 2);
  const effectiveN = weightSum ** 2 / weightSquaredSum;
  const interval = wilsonInterval(probability, Math.max(1, effectiveN));
  const positiveCount = selected.filter(item => item.sample.outcome === 1).length;
  const negativeCount = selected.length - positiveCount;
  const sampleQuality = selected.length >= 100 && distinctSymbolCount >= 25 && effectiveN >= 50 ? 'PROVISIONAL' : 'LOW_SAMPLE';
  const result = baseResult(symbol, horizon, asOfSessionDate, 'READY');
  return {
    ...result,
    trainingDatasetHash: hashDataset(selected.map(item => item.sample), asOfSessionDate, horizon),
    probabilityAboveBaselinePct: Number((probability * 100).toFixed(2)),
    confidenceInterval95Pct: { lower: Number(interval.lower.toFixed(2)), upper: Number(interval.upper.toFixed(2)) },
    sampleCount: selected.length,
    distinctSymbolCount,
    effectiveSampleSize: Number(effectiveN.toFixed(2)),
    sampleQuality,
    featureSnapshot: toFeatureSnapshot(targetFeatures),
    counterEvidence: [
      `Nearest analogues: ${positiveCount} positive and ${negativeCount} non-positive outcomes.`,
      `The estimate is weighted by feature distance and shrunk toward 50%; the confidence interval remains wide when effective sample size is small.`,
    ],
  };
}
