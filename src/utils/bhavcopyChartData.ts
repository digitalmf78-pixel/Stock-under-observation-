import type { DailyBhavRow } from '../types/trading.ts';

export type HistoryBarWithIndicators = DailyBhavRow & {
  sma20?: number | null;
  ema21?: number | null;
  ema44?: number | null;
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
  ema21: number | null;
  ema44: number | null;
}

export interface BhavcopyCandlestickDataset {
  candles: CandlePoint[];
  volume: VolumePoint[];
  ema21: LinePoint[];
  ema44: LinePoint[];
  metaByTime: Record<string, ChartSessionMeta>;
  latestMeta: ChartSessionMeta | null;
  skippedBarsCount: number;
}

function isStrictIsoCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const ms = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

function isPositiveFinite(val: unknown): val is number {
  return typeof val === 'number' && Number.isFinite(val) && val > 0;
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

  const candles: CandlePoint[] = [];
  const volume: VolumePoint[] = [];
  const ema21: LinePoint[] = [];
  const ema44: LinePoint[] = [];
  const metaByTime: Record<string, ChartSessionMeta> = {};

  for (const bar of sortedBars) {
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

    if (isPositiveFinite(bar.ema21)) {
      ema21.push({ time: bar.date, value: bar.ema21 });
    }
    if (isPositiveFinite(bar.ema44)) {
      ema44.push({ time: bar.date, value: bar.ema44 });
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
      ema21: isPositiveFinite(bar.ema21) ? bar.ema21 : null,
      ema44: isPositiveFinite(bar.ema44) ? bar.ema44 : null,
    };
  }

  const latestCandle = candles[candles.length - 1];
  const latestMeta = latestCandle ? metaByTime[latestCandle.time] ?? null : null;

  return {
    candles,
    volume,
    ema21,
    ema44,
    metaByTime,
    latestMeta,
    skippedBarsCount,
  };
}
