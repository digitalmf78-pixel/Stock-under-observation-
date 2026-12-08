import { calculateMarketAlignedReturnPct } from './technicalIndicators.ts';

export interface NiftyBenchmarkBar {
  date: string; // YYYY-MM-DD
  close: number;
}

export interface NiftyBenchmarkSeriesCache {
  symbol: '^NSEI';
  source: string;
  fetchedAtUtc: string;
  latestDate: string;
  bars: NiftyBenchmarkBar[];
}

export function normalizeNiftyBenchmarkBars(bars: NiftyBenchmarkBar[]): NiftyBenchmarkBar[] {
  const byDate = new Map<string, number | null>();
  for (const bar of bars || []) {
    if (!bar || typeof bar.date !== 'string') continue;
    const d = bar.date.trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;
    const close = typeof bar.close === 'number' && Number.isFinite(bar.close) && bar.close > 0
      ? Number(bar.close.toFixed(2))
      : null;
    if (byDate.has(d)) {
      const previous = byDate.get(d) ?? null;
      if (previous === null || close === null || previous !== close) byDate.set(d, null);
    } else {
      byDate.set(d, close);
    }
  }
  return Array.from(byDate.entries())
    .filter((entry): entry is [string, number] => entry[1] !== null)
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([date, close]) => ({ date, close }));
}

/**
 * Resolves verified 20-session (~1 month) NIFTY 50 return for an exact EOD date.
 *
 * Rules:
 * - Requires an exact matching date bar in verified NIFTY history (rejects stale/unmatched dates).
 * - Requires at least `lookback` (20) prior verified sessions before `targetDate`.
 * - Rejects corrupted/gapped windows spanning more than `maxCalendarSpanDays` (45 calendar days).
 * - Returns `null` when missing or stale (never fabricates or defaults to 0).
 */
export function getNiftyReturn1mPctForDate(params: {
  bars: NiftyBenchmarkBar[];
  targetDate: string;
  lookback?: number;
  maxCalendarSpanDays?: number;
  marketSessionDates?: ReadonlyArray<string>;
}): number | null {
  const targetDate = (params.targetDate || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(targetDate)) return null;

  const lookback = params.lookback ?? 20;
  const maxSpan = params.maxCalendarSpanDays ?? 45;
  if (lookback < 1) return null;

  const normalized = normalizeNiftyBenchmarkBars(params.bars);
  if (params.marketSessionDates) {
    return calculateMarketAlignedReturnPct(
      normalized,
      params.marketSessionDates,
      targetDate,
      lookback
    );
  }
  const idx = normalized.findIndex((b) => b.date === targetDate);
  if (idx === -1) return null;

  const baseIdx = idx - lookback;
  if (baseIdx < 0) return null;

  const baseBar = normalized[baseIdx];
  const latestBar = normalized[idx];
  const latestMs = Date.parse(`${latestBar.date}T00:00:00Z`);
  const baseMs = Date.parse(`${baseBar.date}T00:00:00Z`);
  const spanDays = (latestMs - baseMs) / (1000 * 60 * 60 * 24);
  if (!Number.isFinite(spanDays) || spanDays < lookback || spanDays > maxSpan) {
    return null;
  }

  if (baseBar.close <= 0 || latestBar.close <= 0) return null;
  return Number((((latestBar.close - baseBar.close) / baseBar.close) * 100).toFixed(2));
}

export interface NiftyRelativeStrengthResult {
  available: boolean;
  relativeStrength: number | null; // e.g. +3.42 or -1.15 (% outperformance)
  statusLabel: 'OUTPERFORMING' | 'UNDERPERFORMING' | 'NEUTRAL' | 'NOT AVAILABLE';
  stockReturn1mPct: number | null;
  niftyReturn1mPct: number | null;
  lookbackSessions: number;
  detail: string;
}

/**
 * Computes verified 20-session (~1 month) Relative Strength vs NIFTY 50 benchmark.
 *
 * Rules:
 * - Calculate NIFTY relative strength ONLY when verified historical data exists for both stock and benchmark.
 * - Explicitly return NOT AVAILABLE (relativeStrength: null, statusLabel: 'NOT AVAILABLE') when missing or incomplete.
 * - Never estimate, fabricate, or substitute zero for missing data.
 */
export function computeNiftyRelativeStrengthFromReturn(params: {
  stockReturn1mPct: number | null;
  niftyReturn1mPct?: number | null;
  lookback?: number;
}): NiftyRelativeStrengthResult {
  const lookback = params.lookback ?? 20;
  const stockReturn1mPct = typeof params.stockReturn1mPct === 'number' && Number.isFinite(params.stockReturn1mPct)
    ? params.stockReturn1mPct
    : null;
  const nifty1m = typeof params.niftyReturn1mPct === 'number' && Number.isFinite(params.niftyReturn1mPct)
    ? params.niftyReturn1mPct
    : null;

  if (stockReturn1mPct === null) {
    return {
      available: false,
      relativeStrength: null,
      statusLabel: 'NOT AVAILABLE',
      stockReturn1mPct: null,
      niftyReturn1mPct: nifty1m,
      lookbackSessions: lookback,
      detail: `NOT AVAILABLE: Exact ${lookback}-session stock price history is missing, invalid, or conflicting.`,
    };
  }

  if (nifty1m === null) {
    return {
      available: false,
      relativeStrength: null,
      statusLabel: 'NOT AVAILABLE',
      stockReturn1mPct,
      niftyReturn1mPct: null,
      lookbackSessions: lookback,
      detail: 'NOT AVAILABLE: NIFTY 50 benchmark 1M return data is not available or unverified.',
    };
  }

  const rs = Number((stockReturn1mPct - nifty1m).toFixed(2));
  const statusLabel: NiftyRelativeStrengthResult['statusLabel'] =
    rs > 0.5 ? 'OUTPERFORMING' : rs < -0.5 ? 'UNDERPERFORMING' : 'NEUTRAL';
  const detail = `Stock 1M (${stockReturn1mPct >= 0 ? '+' : ''}${stockReturn1mPct.toFixed(2)}%) vs NIFTY 50 1M (${nifty1m >= 0 ? '+' : ''}${nifty1m.toFixed(2)}%) · Outperformance: ${rs >= 0 ? '+' : ''}${rs.toFixed(2)}%`;

  return {
    available: true,
    relativeStrength: rs,
    statusLabel,
    stockReturn1mPct,
    niftyReturn1mPct: nifty1m,
    lookbackSessions: lookback,
    detail,
  };
}

/**
 * Compatibility helper for callers that already provide an uninterrupted close sequence.
 * It refuses to filter invalid closes or shorten a 20-session return to a 15-session proxy.
 * Date-aware scanner code should use computeNiftyRelativeStrengthForHistory instead.
 */
export function computeNiftyRelativeStrength(params: {
  stockCloses: number[];
  niftyReturn1mPct?: number | null;
  lookback?: number;
}): NiftyRelativeStrengthResult {
  const lookback = params.lookback ?? 20;
  const closes = params.stockCloses ?? [];
  const validWindow = closes.length >= lookback + 1
    ? closes.slice(-(lookback + 1)).every((close) =>
        typeof close === 'number' && Number.isFinite(close) && close > 0
      )
    : false;
  const sample = validWindow ? closes.slice(-(lookback + 1)) : [];
  const stockReturn1mPct = sample.length === lookback + 1
    ? Number((((sample[sample.length - 1] - sample[0]) / sample[0]) * 100).toFixed(2))
    : null;
  return computeNiftyRelativeStrengthFromReturn({
    stockReturn1mPct,
    niftyReturn1mPct: params.niftyReturn1mPct,
    lookback,
  });
}

/** Computes relative strength from a date-aligned stock history and verified NSE session calendar. */
export function computeNiftyRelativeStrengthForHistory(params: {
  stockHistory: ReadonlyArray<{ readonly date: string; readonly close: number | null }>;
  marketSessionDates: ReadonlyArray<string>;
  targetDate: string;
  niftyReturn1mPct?: number | null;
  lookback?: number;
}): NiftyRelativeStrengthResult {
  const lookback = params.lookback ?? 20;
  const stockReturn1mPct = calculateMarketAlignedReturnPct(
    params.stockHistory,
    params.marketSessionDates,
    params.targetDate,
    lookback
  );
  return computeNiftyRelativeStrengthFromReturn({
    stockReturn1mPct,
    niftyReturn1mPct: params.niftyReturn1mPct,
    lookback,
  });
}): NiftyRelativeStrengthResult {
  const lookback = params.lookback ?? 20;
  const closes = (params.stockCloses || []).filter(
    (c) => typeof c === 'number' && Number.isFinite(c) && c > 0
  );

  // Require at least 15 valid price sessions for a reliable 1-month baseline
  if (closes.length < Math.min(15, lookback + 1)) {
    return {
      available: false,
      relativeStrength: null,
      statusLabel: 'NOT AVAILABLE',
      stockReturn1mPct: null,
      niftyReturn1mPct:
        typeof params.niftyReturn1mPct === 'number' && Number.isFinite(params.niftyReturn1mPct)
          ? params.niftyReturn1mPct
          : null,
      lookbackSessions: lookback,
      detail: 'NOT AVAILABLE: Insufficient stock price history for 20-session relative strength baseline.',
    };
  }

  const latestClose = closes[closes.length - 1];
  const baseIdx = Math.max(0, closes.length - 1 - lookback);
  const baseClose = closes[baseIdx];

  if (!baseClose || baseClose <= 0 || !latestClose || latestClose <= 0) {
    return {
      available: false,
      relativeStrength: null,
      statusLabel: 'NOT AVAILABLE',
      stockReturn1mPct: null,
      niftyReturn1mPct:
        typeof params.niftyReturn1mPct === 'number' && Number.isFinite(params.niftyReturn1mPct)
          ? params.niftyReturn1mPct
          : null,
      lookbackSessions: lookback,
      detail: 'NOT AVAILABLE: Invalid stock close prices for lookback period.',
    };
  }

  const stockReturn1mPct = Number((((latestClose - baseClose) / baseClose) * 100).toFixed(2));

  const nifty1m = params.niftyReturn1mPct;
  if (typeof nifty1m !== 'number' || !Number.isFinite(nifty1m)) {
    return {
      available: false,
      relativeStrength: null,
      statusLabel: 'NOT AVAILABLE',
      stockReturn1mPct,
      niftyReturn1mPct: null,
      lookbackSessions: lookback,
      detail: 'NOT AVAILABLE: NIFTY 50 benchmark 1M return data is not available or unverified.',
    };
  }

  const rs = Number((stockReturn1mPct - nifty1m).toFixed(2));
  const statusLabel: NiftyRelativeStrengthResult['statusLabel'] =
    rs > 0.5 ? 'OUTPERFORMING' : rs < -0.5 ? 'UNDERPERFORMING' : 'NEUTRAL';

  const detail = `Stock 1M (${stockReturn1mPct >= 0 ? '+' : ''}${stockReturn1mPct.toFixed(2)}%) vs NIFTY 50 1M (${nifty1m >= 0 ? '+' : ''}${nifty1m.toFixed(2)}%) · Outperformance: ${rs >= 0 ? '+' : ''}${rs.toFixed(2)}%`;

  return {
    available: true,
    relativeStrength: rs,
    statusLabel,
    stockReturn1mPct,
    niftyReturn1mPct: nifty1m,
    lookbackSessions: lookback,
    detail,
  };
}
