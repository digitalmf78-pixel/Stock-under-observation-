import type { DailyBhavRow, PreResultTradePlan } from '../types/trading.ts';
import type { InstitutionalFootprintRecord } from '../types/institutionalFootprint.ts';
import type { StockActionPlan } from './stockActionPlan.ts';

export type HistoryBarWithIndicators = DailyBhavRow & {
  sma20?: number | null;
  ema20?: number | null;
  ema21?: number | null;
  ema44?: number | null;
  ema50?: number | null;
  rvol?: number | null;
  rsi14?: number | null;
};

export interface CandlePoint {
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
}

export interface LinePoint {
  time: string;
  value: number;
}

export interface VolumePoint {
  time: string;
  value: number;
  color: string;
}

export interface ChartSessionMeta {
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number | null;
  delivPer: number | null;
  turnoverLacs: number | null;
  ema20: number | null;
  ema21: number | null;
  ema44: number | null;
  ema50: number | null;
}

export interface BhavcopyCandlestickDataset {
  candles: CandlePoint[];
  volume: VolumePoint[];
  ema20: LinePoint[];
  ema21: LinePoint[];
  ema44: LinePoint[];
  ema50: LinePoint[];
  metaByTime: Record<string, ChartSessionMeta>;
  latestMeta: ChartSessionMeta | null;
  skippedBarsCount: number;
}

export interface CandlestickPriceLevels {
  buyZoneLow: number | null;
  buyZoneHigh: number | null;
  maxChaseCap?: number | null;
  stopLoss: number | null;
  target1?: number | null;
  target1RewardRisk?: number | null;
  target2?: number | null;
  target2RewardRisk?: number | null;
  uTurnTarget?: number | null;
  uTurnStopLoss?: number | null;
  sourceLabel?: string | null;
}

export interface NormalizedCandlestickLevels {
  entryLow: number | null;
  entryHigh: number | null;
  hasEntryBand: boolean;
  maxChaseCap: number | null;
  stopLoss: number | null;
  target1: number | null;
  target1RewardRisk: number | null;
  target1Label: string;
  target2: number | null;
  target2RewardRisk: number | null;
  target2Label: string;
  uTurnTarget: number | null;
  uTurnStopLoss: number | null;
  sourceLabel: string | null;
  isMapped: boolean;
}

export interface ChartTradePlanOverride {
  symbol: string;
  sourceLabel: string;
  levels: CandlestickPriceLevels;
}

function isStrictIsoCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const ms = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

function isPositiveFinite(val: unknown): val is number {
  return typeof val === 'number' && Number.isFinite(val) && val > 0;
}

function sanitizePositive(val: number | null | undefined): number | null {
  return isPositiveFinite(val) ? Number(val.toFixed(2)) : null;
}

function sanitizePositiveRatio(val: number | null | undefined): number | null {
  return typeof val === 'number' && Number.isFinite(val) && val > 0
    ? Number(val.toFixed(2))
    : null;
}

function computeEmaFallback(closes: ReadonlyArray<number>, period: number): Array<number | null> {
  const out = new Array<number | null>(closes.length).fill(null);
  if (closes.length < period) return out;
  let sum = 0;
  for (let i = 0; i < period; i++) {
    sum += closes[i];
  }
  let ema = sum / period;
  out[period - 1] = Number(ema.toFixed(2));
  const k = 2 / (period + 1);
  for (let i = period; i < closes.length; i++) {
    ema = closes[i] * k + ema * (1 - k);
    out[i] = Number(ema.toFixed(2));
  }
  return out;
}

export function formatVolumeShares(volume: number | null | undefined): string {
  if (typeof volume !== 'number' || !Number.isFinite(volume) || volume < 0) {
    return '—';
  }
  if (volume >= 1e7) return `${(volume / 1e7).toFixed(2)} Cr`;
  if (volume >= 1e5) return `${(volume / 1e5).toFixed(2)} L`;
  if (volume >= 1e3) return `${(volume / 1e3).toFixed(1)} K`;
  return Math.round(volume).toLocaleString('en-IN');
}

export function buildBhavcopyCandlestickDataset(
  history: ReadonlyArray<HistoryBarWithIndicators> | null | undefined
): BhavcopyCandlestickDataset {
  const byDate = new Map<string, HistoryBarWithIndicators>();
  let skippedBarsCount = 0;

  for (const bar of Array.isArray(history) ? history : []) {
    if (!bar || typeof bar.date !== 'string') {
      skippedBarsCount += 1;
      continue;
    }
    const date = bar.date.trim().slice(0, 10);
    if (!isStrictIsoCalendarDate(date)) {
      skippedBarsCount += 1;
      continue;
    }
    if (
      !isPositiveFinite(bar.open) ||
      !isPositiveFinite(bar.high) ||
      !isPositiveFinite(bar.low) ||
      !isPositiveFinite(bar.close) ||
      bar.high < bar.low
    ) {
      skippedBarsCount += 1;
      continue;
    }
    byDate.set(date, { ...bar, date });
  }

  const sortedBars = Array.from(byDate.values()).sort((a, b) =>
    a.date.localeCompare(b.date)
  );

  // If the caller already provides backend EMA20/EMA50, keep them verbatim.
  // Otherwise compute standard 20/50 EMA strictly when enough valid sessions exist (never shorten periods).
  const validCloses = sortedBars.map((b) => b.close as number);
  const hasAnyBackendEma20 = sortedBars.some((b) => isPositiveFinite(b.ema20));
  const hasAnyBackendEma50 = sortedBars.some((b) => isPositiveFinite(b.ema50));
  const computedEma20 = hasAnyBackendEma20 ? null : computeEmaFallback(validCloses, 20);
  const computedEma50 = hasAnyBackendEma50 ? null : computeEmaFallback(validCloses, 50);

  const candles: CandlePoint[] = [];
  const volume: VolumePoint[] = [];
  const ema20: LinePoint[] = [];
  const ema21: LinePoint[] = [];
  const ema44: LinePoint[] = [];
  const ema50: LinePoint[] = [];
  const metaByTime: Record<string, ChartSessionMeta> = {};

  for (let idx = 0; idx < sortedBars.length; idx++) {
    const bar = sortedBars[idx];
    const open = bar.open as number;
    const close = bar.close as number;
    const high = Math.max(bar.high as number, open, close);
    const low = Math.min(bar.low as number, open, close);

    candles.push({
      time: bar.date,
      open,
      high,
      low,
      close,
    });

    const isUp = close >= open;
    const hasHighDeliv = (bar.delivPer ?? 0) >= 60;
    if (typeof bar.volume === 'number' && Number.isFinite(bar.volume) && bar.volume >= 0) {
      volume.push({
        time: bar.date,
        value: bar.volume,
        color: isUp
          ? hasHighDeliv
            ? 'rgba(5, 150, 105, 0.42)'
            : 'rgba(16, 185, 129, 0.25)'
          : 'rgba(225, 29, 72, 0.25)',
      });
    }

    const barEma20 = isPositiveFinite(bar.ema20)
      ? bar.ema20
      : computedEma20 && isPositiveFinite(computedEma20[idx])
        ? computedEma20[idx]
        : null;
    const barEma21 = isPositiveFinite(bar.ema21) ? bar.ema21 : null;
    const barEma44 = isPositiveFinite(bar.ema44) ? bar.ema44 : null;
    const barEma50 = isPositiveFinite(bar.ema50)
      ? bar.ema50
      : computedEma50 && isPositiveFinite(computedEma50[idx])
        ? computedEma50[idx]
        : null;

    if (barEma20 !== null) {
      ema20.push({ time: bar.date, value: barEma20 });
    }
    if (barEma21 !== null) {
      ema21.push({ time: bar.date, value: barEma21 });
    }
    if (barEma44 !== null) {
      ema44.push({ time: bar.date, value: barEma44 });
    }
    if (barEma50 !== null) {
      ema50.push({ time: bar.date, value: barEma50 });
    }

    metaByTime[bar.date] = {
      time: bar.date,
      open,
      high,
      low,
      close,
      volume:
        typeof bar.volume === 'number' && Number.isFinite(bar.volume)
          ? bar.volume
          : null,
      delivPer:
        typeof bar.delivPer === 'number' && Number.isFinite(bar.delivPer)
          ? bar.delivPer
          : null,
      turnoverLacs:
        typeof bar.turnoverLacs === 'number' && Number.isFinite(bar.turnoverLacs)
          ? bar.turnoverLacs
          : null,
      ema20: barEma20,
      ema21: barEma21,
      ema44: barEma44,
      ema50: barEma50,
    };
  }

  const latestCandle = candles[candles.length - 1];
  const latestMeta = latestCandle ? metaByTime[latestCandle.time] ?? null : null;

  return {
    candles,
    volume,
    ema20,
    ema21,
    ema44,
    ema50,
    metaByTime,
    latestMeta,
    skippedBarsCount,
  };
}

function formatRatioTag(ratio: number | null): string {
  if (ratio === null) return '';
  const text = Number.isInteger(ratio) ? String(ratio) : ratio.toFixed(1).replace(/\.0$/, '');
  return ` (1:${text})`;
}

export function normalizeCandlestickLevels(
  levels: CandlestickPriceLevels | null | undefined
): NormalizedCandlestickLevels {
  if (!levels) {
    return {
      entryLow: null,
      entryHigh: null,
      hasEntryBand: false,
      maxChaseCap: null,
      stopLoss: null,
      target1: null,
      target1RewardRisk: null,
      target1Label: 'Target 1',
      target2: null,
      target2RewardRisk: null,
      target2Label: 'Target 2',
      uTurnTarget: null,
      uTurnStopLoss: null,
      sourceLabel: null,
      isMapped: false,
    };
  }

  const rawLow = sanitizePositive(levels.buyZoneLow);
  const rawHigh = sanitizePositive(levels.buyZoneHigh);
  let entryLow: number | null = rawLow;
  let entryHigh: number | null = rawHigh;
  if (rawLow !== null && rawHigh !== null) {
    entryLow = Math.min(rawLow, rawHigh);
    entryHigh = Math.max(rawLow, rawHigh);
  } else if (rawLow !== null && rawHigh === null) {
    entryHigh = rawLow;
  }

  const hasEntryBand =
    entryLow !== null && entryHigh !== null && Math.abs(entryHigh - entryLow) >= 0.05;

  const maxChaseCap = sanitizePositive(levels.maxChaseCap);
  const stopLoss = sanitizePositive(levels.stopLoss);
  const target1 = sanitizePositive(levels.target1);
  const target1RewardRisk = sanitizePositiveRatio(levels.target1RewardRisk);
  const target2 = sanitizePositive(levels.target2);
  const target2RewardRisk = sanitizePositiveRatio(levels.target2RewardRisk);
  const uTurnTarget = sanitizePositive(levels.uTurnTarget);
  const uTurnStopLoss = sanitizePositive(levels.uTurnStopLoss);

  const isMapped = Boolean(
    entryLow !== null ||
      entryHigh !== null ||
      stopLoss !== null ||
      target1 !== null ||
      target2 !== null
  );

  return {
    entryLow,
    entryHigh,
    hasEntryBand,
    maxChaseCap,
    stopLoss,
    target1,
    target1RewardRisk,
    target1Label: `Target 1${formatRatioTag(target1RewardRisk)}`,
    target2,
    target2RewardRisk,
    target2Label: `Target 2${formatRatioTag(target2RewardRisk)}`,
    uTurnTarget,
    uTurnStopLoss,
    sourceLabel: levels.sourceLabel ?? null,
    isMapped,
  };
}

export function computeCandlestickAutoscaleRange(
  baseRange: { minValue: number; maxValue: number } | null | undefined,
  candles: ReadonlyArray<CandlePoint>,
  levels: NormalizedCandlestickLevels,
  includeLevels: boolean
): { minValue: number; maxValue: number } | null {
  let minValue =
    baseRange && Number.isFinite(baseRange.minValue)
      ? baseRange.minValue
      : Number.POSITIVE_INFINITY;
  let maxValue =
    baseRange && Number.isFinite(baseRange.maxValue)
      ? baseRange.maxValue
      : Number.NEGATIVE_INFINITY;

  if (!Number.isFinite(minValue) || !Number.isFinite(maxValue)) {
    for (const c of candles) {
      if (c.low < minValue) minValue = c.low;
      if (c.high > maxValue) maxValue = c.high;
    }
  }

  if (!Number.isFinite(minValue) || !Number.isFinite(maxValue)) {
    return null;
  }

  if (includeLevels && levels.isMapped) {
    const mappedPrices = [
      levels.entryLow,
      levels.entryHigh,
      levels.maxChaseCap,
      levels.stopLoss,
      levels.target1,
      levels.target2,
      levels.uTurnTarget,
      levels.uTurnStopLoss,
    ].filter((p): p is number => typeof p === 'number' && Number.isFinite(p) && p > 0);

    for (const p of mappedPrices) {
      if (p < minValue) minValue = p;
      if (p > maxValue) maxValue = p;
    }

    const span = Math.max(0.5, maxValue - minValue);
    const pad = span * 0.03;
    return {
      minValue: Math.max(0.05, Number((minValue - pad).toFixed(2))),
      maxValue: Number((maxValue + pad).toFixed(2)),
    };
  }

  return { minValue, maxValue };
}

export function fromStockActionPlan(
  plan: StockActionPlan | null | undefined
): CandlestickPriceLevels {
  if (!plan || plan.stance === 'AVOID') {
    return {
      buyZoneLow: null,
      buyZoneHigh: null,
      maxChaseCap: null,
      stopLoss: null,
      target1: null,
      target1RewardRisk: null,
      target2: null,
      target2RewardRisk: null,
      uTurnTarget: plan?.uTurnTarget ?? null,
      uTurnStopLoss: plan?.uTurnStopLoss ?? null,
      sourceLabel: 'NSE V8 Plan',
    };
  }
  return {
    buyZoneLow: plan.buyZoneLow,
    buyZoneHigh: plan.buyZoneHigh,
    maxChaseCap: plan.maxChaseCap,
    stopLoss: plan.stopLoss,
    target1: plan.target1Price,
    target1RewardRisk: plan.target1RewardRisk,
    target2: plan.target2Price,
    target2RewardRisk: plan.target2RewardRisk,
    uTurnTarget: plan.uTurnTarget,
    uTurnStopLoss: plan.uTurnStopLoss,
    sourceLabel: 'NSE V8 Plan',
  };
}

export function fromInstitutionalFootprintRecord(
  rec: InstitutionalFootprintRecord
): CandlestickPriceLevels {
  const entryLow = sanitizePositive(rec.recommendedEntryZone?.low);
  const entryHigh = sanitizePositive(rec.recommendedEntryZone?.high);
  const stopLoss = sanitizePositive(rec.stopLoss);
  const target1 = sanitizePositive(rec.target1);
  const target2 = sanitizePositive(rec.target2);

  const entryAnchor =
    entryHigh ?? entryLow ?? null;
  const risk =
    entryAnchor !== null && stopLoss !== null && entryAnchor > stopLoss
      ? entryAnchor - stopLoss
      : null;

  const t1Ratio =
    risk !== null && target1 !== null && target1 > entryAnchor!
      ? Number(((target1 - entryAnchor!) / risk).toFixed(1))
      : sanitizePositiveRatio(rec.riskRewardRatio) ?? 2;
  const t2Ratio =
    risk !== null && target2 !== null && target2 > entryAnchor!
      ? Number(((target2 - entryAnchor!) / risk).toFixed(1))
      : 3;

  return {
    buyZoneLow: entryLow,
    buyZoneHigh: entryHigh,
    maxChaseCap: null,
    stopLoss,
    target1,
    target1RewardRisk: t1Ratio,
    target2,
    target2RewardRisk: t2Ratio,
    sourceLabel: 'Institutional Footprint',
  };
}

export function fromPreResultTradePlan(
  plan: PreResultTradePlan | null | undefined
): CandlestickPriceLevels {
  if (!plan || plan.newEntryRestricted) {
    return {
      buyZoneLow: null,
      buyZoneHigh: null,
      maxChaseCap: null,
      stopLoss: null,
      target1: null,
      target1RewardRisk: null,
      target2: null,
      target2RewardRisk: null,
      sourceLabel: 'Pre-Result 3M Gate',
    };
  }
  const entryLow = sanitizePositive(plan.entryZoneLow);
  const entryHigh = sanitizePositive(plan.entryZoneHigh);
  const stopLoss = sanitizePositive(plan.stopLoss);
  const target1 = sanitizePositive(plan.target1);
  const target2 = sanitizePositive(plan.target2);
  const anchor = entryHigh ?? entryLow ?? null;
  const risk =
    anchor !== null && stopLoss !== null && anchor > stopLoss ? anchor - stopLoss : null;

  const t1Ratio =
    risk !== null && target1 !== null && target1 > anchor!
      ? Number(((target1 - anchor!) / risk).toFixed(1))
      : sanitizePositiveRatio(plan.rewardRiskRatio);
  const t2Ratio =
    risk !== null && target2 !== null && target2 > anchor!
      ? Number(((target2 - anchor!) / risk).toFixed(1))
      : null;

  return {
    buyZoneLow: entryLow,
    buyZoneHigh: entryHigh,
    maxChaseCap: null,
    stopLoss,
    target1,
    target1RewardRisk: t1Ratio,
    target2,
    target2RewardRisk: t2Ratio,
    sourceLabel: 'Pre-Result 3M Gate',
  };
}
