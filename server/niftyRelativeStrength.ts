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
export function computeNiftyRelativeStrength(params: {
  stockCloses: number[];
  niftyReturn1mPct?: number | null;
  lookback?: number;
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
