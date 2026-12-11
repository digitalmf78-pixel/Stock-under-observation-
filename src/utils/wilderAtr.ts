export interface WilderAtrBar {
  readonly open: number | null | undefined;
  readonly high: number | null | undefined;
  readonly low: number | null | undefined;
  readonly close: number | null | undefined;
  readonly prevClose: number | null | undefined;
}

/**
 * Builds a date-aligned Wilder ATR series using the same inputs and warm-up
 * semantics as the NSE scanner: 14 true ranges require 15 traded bars, each
 * bar must have valid OHLC, and each current bar must carry a valid prevClose.
 * Any malformed bar fails the complete series closed to avoid a partial ATR.
 */
export function calculateWilderAtrSeries(
  history: ReadonlyArray<WilderAtrBar>,
  period = 14
): Array<number | null> {
  if (!Number.isInteger(period) || period < 1) {
    throw new RangeError(`ATR period must be a positive integer, received ${period}`);
  }

  const out: Array<number | null> = new Array(history.length).fill(null);
  if (history.length < period + 1) return out;

  const trueRanges: number[] = [];
  for (let i = 0; i < history.length; i++) {
    const bar = history[i];
    const { open, high, low, close } = bar;
    if (
      !Number.isFinite(open) || !Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(close) ||
      (open as number) <= 0 || (high as number) <= 0 || (low as number) <= 0 || (close as number) <= 0 ||
      (high as number) < (low as number) ||
      (open as number) < (low as number) || (open as number) > (high as number) ||
      (close as number) < (low as number) || (close as number) > (high as number)
    ) return out;

    if (i === 0) continue;
    const prevClose = bar.prevClose;
    if (!Number.isFinite(prevClose) || (prevClose as number) <= 0) return out;
    const tr = Math.max(
      (high as number) - (low as number),
      Math.abs((high as number) - (prevClose as number)),
      Math.abs((low as number) - (prevClose as number))
    );
    if (!Number.isFinite(tr) || tr < 0) return out;
    trueRanges.push(tr);
  }

  if (trueRanges.length < period) return out;
  let atr = trueRanges.slice(0, period).reduce((sum, value) => sum + value, 0) / period;
  out[period] = atr;
  for (let i = period; i < trueRanges.length; i++) {
    atr = (atr * (period - 1) + trueRanges[i]) / period;
    out[i + 1] = atr;
  }
  return out;
}
