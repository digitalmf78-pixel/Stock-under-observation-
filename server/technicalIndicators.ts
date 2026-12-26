import { isValidIsoCalendarDateFast } from './isoDateUtil.ts';

export type EmaPeriod = 21 | 44 | 200 | number;
export type NumericInput = number | null | undefined;

export interface EmaRibbonSnapshot {
  readonly ema21: number | null;
  readonly ema44: number | null;
  readonly ema200: number | null;
}

export interface EmaRibbonSeries {
  readonly ema21: Array<number | null>;
  readonly ema44: Array<number | null>;
  readonly ema200: Array<number | null>;
}

function assertValidPeriod(period: number, indicatorName: string): void {
  if (!Number.isInteger(period) || period < 1) {
    throw new RangeError(`${indicatorName} period must be a positive integer, received ${period}`);
  }
}

function isFiniteNumber(value: NumericInput): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export interface TechnicalPriceBarInput {
  readonly date: string;
  readonly series: string;
  readonly close: NumericInput;
  readonly volume: NumericInput;
  readonly trades: NumericInput;
}

/**
 * Selects traded price bars from one continuous NSE series without mixing EQ and T2T data.
 * Returns null (not a partial history) when the selected series contains malformed,
 * duplicate, or out-of-order observations. Explicit zero-volume/zero-trade rows are
 * valid no-trade sessions and are skipped.
 */
export function selectTradedPriceBarsForSeries<T extends TechnicalPriceBarInput>(
  rows: ReadonlyArray<T>,
  expectedSeries: string
): T[] | null {
  const series = expectedSeries.trim().toUpperCase();
  if (!['EQ', 'BE', 'BZ'].includes(series)) return null;

  const selected: T[] = [];
  const seenDates = new Set<string>();
  let previousDate = '';

  for (const row of rows) {
    if (row.series.trim().toUpperCase() !== series) continue;
    if (!isValidIsoCalendarDate(row.date) || seenDates.has(row.date) || (previousDate && row.date <= previousDate)) {
      return null;
    }
    seenDates.add(row.date);
    previousDate = row.date;

    if (row.volume === 0 && row.trades === 0) continue;
    if (
      !isFiniteNumber(row.volume) ||
      row.volume <= 0 ||
      !(row.trades === null || (isFiniteNumber(row.trades) && row.trades > 0)) ||
      !isFiniteNumber(row.close) ||
      row.close <= 0
    ) {
      return null;
    }
    selected.push(row);
  }

  return selected;
}

function isValidIsoCalendarDate(value: string): boolean {
  return isValidIsoCalendarDateFast(value);
}

/**
 * Calculates Simple Moving Average over the first `period` entries of `values`.
 * Returns `null` if insufficient entries or if any entry is `null`, `undefined`, or `NaN`.
 */
export function calculateSma(
  values: ReadonlyArray<NumericInput>,
  period: number
): number | null {
  assertValidPeriod(period, 'SMA');
  if (values.length < period) return null;

  let sum = 0;
  for (let i = 0; i < period; i++) {
    const val = values[i];
    if (!isFiniteNumber(val)) return null;
    sum += val;
  }
  return sum / period;
}

/**
 * Calculates SMA-seeded Exponential Moving Average (EMA) series while strictly preserving
 * 1:1 index alignment with the input `closes` / date array.
 *
 * - Warm-up slots and any `null` / `undefined` / `NaN` positions stay `null` in place (never spliced/filtered).
 * - First EMA value (once `period` valid finite closes have accumulated) is the SMA of that window.
 * - Subsequent values use:
 *   `EMA = (Close - Previous EMA) * (2 / (Period + 1)) + Previous EMA`
 */
export function calculateEmaSeries(
  closes: ReadonlyArray<NumericInput>,
  period: EmaPeriod
): Array<number | null> {
  assertValidPeriod(period, 'EMA');
  const out: Array<number | null> = new Array<number | null>(closes.length).fill(null);
  if (closes.length < period) return out;

  const multiplier = 2 / (period + 1);
  let seedSum = 0;
  let validRunCount = 0;
  let prevEma: number | null = null;

  for (let i = 0; i < closes.length; i++) {
    const close = closes[i];
    if (!isFiniteNumber(close)) {
      if (prevEma === null) {
        // Reset incomplete seed window before a valid SMA seed is established
        seedSum = 0;
        validRunCount = 0;
      }
      // Keep out[i] === null to maintain date/index alignment
      continue;
    }

    if (prevEma === null) {
      seedSum += close;
      validRunCount++;
      if (!Number.isFinite(seedSum)) {
        // Finite source values can still overflow during aggregation. Fail closed
        // and begin a fresh seed window instead of exposing an Infinity EMA.
        seedSum = 0;
        validRunCount = 0;
        continue;
      }
      if (validRunCount === period) {
        const seed = seedSum / period;
        if (!Number.isFinite(seed)) {
          seedSum = 0;
          validRunCount = 0;
          continue;
        }
        prevEma = seed;
        out[i] = seed;
      }
    } else {
      const ema: number = (close - prevEma) * multiplier + prevEma;
      if (!Number.isFinite(ema)) {
        prevEma = null;
        seedSum = 0;
        validRunCount = 0;
        continue;
      }
      out[i] = ema;
      prevEma = ema;
    }
  }

  return out;
}

/**
 * Returns the latest SMA-seeded EMA value for the given period, or `null` if insufficient bars.
 */
export function calculateLatestEma(
  closes: ReadonlyArray<NumericInput>,
  period: EmaPeriod
): number | null {
  const series = calculateEmaSeries(closes, period);
  return series.length > 0 ? (series[series.length - 1] ?? null) : null;
}

/**
 * Computes full SMA-seeded EMA(21), EMA(44), and EMA(200) series in one reusable call.
 */
export function calculateEmaRibbonSeries(
  closes: ReadonlyArray<NumericInput>
): EmaRibbonSeries {
  return {
    ema21: calculateEmaSeries(closes, 21),
    ema44: calculateEmaSeries(closes, 44),
    ema200: calculateEmaSeries(closes, 200),
  };
}

/**
 * Computes latest EMA(21), EMA(44), and EMA(200) values for a close price array.
 */
export function calculateEmaRibbonLatest(
  closes: ReadonlyArray<NumericInput>
): EmaRibbonSnapshot {
  return {
    ema21: calculateLatestEma(closes, 21),
    ema44: calculateLatestEma(closes, 44),
    ema200: calculateLatestEma(closes, 200),
  };
}

function computeRsiFromAverages(avgGain: number, avgLoss: number): number {
  if (avgGain === 0 && avgLoss === 0) return 50;
  if (avgLoss === 0) return 100;
  if (avgGain === 0) return 0;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
}

/**
 * Calculates Wilder's Smoothed Relative Strength Index (RSI) series while strictly preserving
 * 1:1 index alignment with the input `closes` / date array.
 *
 * - Warm-up slots and any `null` / `undefined` / `NaN` positions stay `null` in place (never spliced/filtered).
 * - Seed: arithmetic mean of the first `period` valid price changes.
 * - Subsequent values: Wilder's Smoothing:
 *   `AvgGain = (Previous AvgGain * (period - 1) + Current Gain) / period`
 *   `AvgLoss = (Previous AvgLoss * (period - 1) + Current Loss) / period`
 *   (For `period = 14`, `(Previous Avg * 13 + Current Gain/Loss) / 14`.)
 */
export function calculateWilderRsiSeries(
  closes: ReadonlyArray<NumericInput>,
  period = 14
): Array<number | null> {
  assertValidPeriod(period, 'RSI');
  const out: Array<number | null> = new Array<number | null>(closes.length).fill(null);
  if (closes.length <= period) return out;

  const prevWeight = period - 1;
  let lastValidClose: number | null = null;
  let gainSum = 0;
  let lossSum = 0;
  let diffCount = 0;
  let avgGain: number | null = null;
  let avgLoss: number | null = null;

  for (let i = 0; i < closes.length; i++) {
    const curr = closes[i];
    if (!isFiniteNumber(curr)) {
      // Keep out[i] === null to preserve index/date alignment
      continue;
    }

    if (lastValidClose === null) {
      lastValidClose = curr;
      continue;
    }

    const diff = curr - lastValidClose;
    lastValidClose = curr;
    if (!Number.isFinite(diff)) {
      // Restart the RSI seed after an unrepresentable price change.
      gainSum = 0;
      lossSum = 0;
      diffCount = 0;
      avgGain = null;
      avgLoss = null;
      continue;
    }
    const currentGain = diff > 0 ? diff : 0;
    const currentLoss = diff < 0 ? Math.abs(diff) : 0;

    if (avgGain === null || avgLoss === null) {
      gainSum += currentGain;
      lossSum += currentLoss;
      diffCount++;
      if (!Number.isFinite(gainSum) || !Number.isFinite(lossSum)) {
        gainSum = 0;
        lossSum = 0;
        diffCount = 0;
        continue;
      }
      if (diffCount === period) {
        const nextAvgGain = gainSum / period;
        const nextAvgLoss = lossSum / period;
        const rsi = computeRsiFromAverages(nextAvgGain, nextAvgLoss);
        if (Number.isFinite(nextAvgGain) && Number.isFinite(nextAvgLoss) && Number.isFinite(rsi)) {
          avgGain = nextAvgGain;
          avgLoss = nextAvgLoss;
          out[i] = rsi;
        } else {
          gainSum = 0;
          lossSum = 0;
          diffCount = 0;
        }
      }
    } else {
      const nextAvgGain: number = ((avgGain as number) * prevWeight + currentGain) / period;
      const nextAvgLoss: number = ((avgLoss as number) * prevWeight + currentLoss) / period;
      const rsi = computeRsiFromAverages(nextAvgGain, nextAvgLoss);
      if (Number.isFinite(nextAvgGain) && Number.isFinite(nextAvgLoss) && Number.isFinite(rsi)) {
        avgGain = nextAvgGain;
        avgLoss = nextAvgLoss;
        out[i] = rsi;
      } else {
        gainSum = 0;
        lossSum = 0;
        diffCount = 0;
        avgGain = null;
        avgLoss = null;
      }
    }
  }

  return out;
}

/**
 * Returns the latest Wilder's Smoothed RSI value (default period 14), or `null` if insufficient bars.
 */
export function calculateLatestWilderRsi(
  closes: ReadonlyArray<NumericInput>,
  period = 14
): number | null {
  const series = calculateWilderRsiSeries(closes, period);
  return series.length > 0 ? (series[series.length - 1] ?? null) : null;
}

/**
 * Calculates Relative Volume (RVOL) for the latest bar in `volumes`.
 *
 * Guard clause: requires at least `lookback + 1` data points (21 by default: 20-day baseline + 1 current day).
 * Never returns `0` (on invalid data) or `Infinity` (on zero baseline volume); returns `null` instead.
 */
export function calculateLatestRvol(
  volumes: ReadonlyArray<NumericInput>,
  lookback = 20
): number | null {
  assertValidPeriod(lookback, 'RVOL');
  const minRequiredPoints = lookback + 1; // 21 for 20-day average + 1 current day
  if (volumes.length < minRequiredPoints) return null;

  const currentIdx = volumes.length - 1;
  const currentVol = volumes[currentIdx];
  if (!isFiniteNumber(currentVol) || currentVol <= 0) return null;

  let priorSum = 0;
  for (let i = currentIdx - lookback; i < currentIdx; i++) {
    const v = volumes[i];
    if (!isFiniteNumber(v) || v < 0) return null;
    priorSum += v;
  }

  const avgVol = priorSum / lookback;
  if (!Number.isFinite(avgVol) || avgVol <= 0) return null;

  const rvol = currentVol / avgVol;
  return Number.isFinite(rvol) ? rvol : null;
}

/**
 * Calculates an index-aligned Relative Volume (RVOL) series matching the exact length of `volumes`.
 *
 * - Guard clause: if `volumes.length < lookback + 1` (21 by default), returns all `null`s.
 * - Warm-up slots (`0 .. lookback - 1`) and invalid/zero-average bars stay `null` in place (never spliced).
 */
export function calculateRvolSeries(
  volumes: ReadonlyArray<NumericInput>,
  lookback = 20
): Array<number | null> {
  assertValidPeriod(lookback, 'RVOL');
  const out: Array<number | null> = new Array<number | null>(volumes.length).fill(null);
  const minRequiredPoints = lookback + 1; // 21 for 20-day average + 1 current day
  if (volumes.length < minRequiredPoints) return out;

  for (let i = lookback; i < volumes.length; i++) {
    const currentVol = volumes[i];
    if (!isFiniteNumber(currentVol) || currentVol <= 0) continue;

    let priorSum = 0;
    let validWindow = true;
    for (let j = i - lookback; j < i; j++) {
      const priorVol = volumes[j];
      if (!isFiniteNumber(priorVol) || priorVol < 0) {
        validWindow = false;
        break;
      }
      priorSum += priorVol;
    }

    if (!validWindow) continue;
    const avgVol = priorSum / lookback;
    if (!Number.isFinite(avgVol) || avgVol <= 0) continue;

    const rvol = currentVol / avgVol;
    if (Number.isFinite(rvol)) {
      out[i] = rvol;
    }
  }

  return out;
}

export interface MarketVolumeRow {
  readonly date: string;
  readonly volume: NumericInput;
}

/**
 * Keeps volume observations from one NSE series while preserving zero-volume sessions
 * and malformed source values for the calendar-aligned RVOL validator to handle.
 * Other-series dates remain absent and therefore cannot contaminate the baseline.
 */
export function selectMarketVolumeRowsForSeries(
  rows: ReadonlyArray<MarketVolumeRow & { readonly series: string }>,
  expectedSeries: string
): MarketVolumeRow[] {
  const series = expectedSeries.trim().toUpperCase();
  if (!['EQ', 'BE', 'BZ'].includes(series)) return [];
  return rows
    .filter((row) => row.series.trim().toUpperCase() === series)
    .map(({ date, volume }) => ({ date, volume }));
}

export function calculateMarketAlignedReturnPct(
  rows: ReadonlyArray<{ readonly date: string; readonly close: NumericInput }>,
  marketSessionDates: ReadonlyArray<string>,
  asOfDate: string,
  lookback = 20
): number | null {
  assertValidPeriod(lookback, 'Market-aligned return');
  const sessions = normalizeMarketSessionDates(marketSessionDates);
  const asOfIdx = resolveAsOfSessionIndex(sessions, asOfDate);
  if (asOfIdx < lookback) return null;

  const sampleSessions = sessions.slice(asOfIdx - lookback, asOfIdx + 1);
  const minDate = sampleSessions[0];
  const byDate = new Map<string, number | null>();
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (!row.date || row.date < minDate || row.date > asOfDate) continue;
    const close = isFiniteNumber(row.close) && row.close > 0 ? row.close : null;
    if (byDate.has(row.date)) {
      const previous = byDate.get(row.date) ?? null;
      if (previous === null || close === null || previous !== close) {
        byDate.set(row.date, null);
      }
    } else {
      byDate.set(row.date, close);
    }
  }

  const baseClose = byDate.get(sampleSessions[0]) ?? null;
  const latestClose = byDate.get(sampleSessions[sampleSessions.length - 1]) ?? null;
  if (baseClose === null || latestClose === null || baseClose <= 0 || latestClose <= 0) {
    return null;
  }
  for (let i = 1; i < sampleSessions.length - 1; i++) {
    const c = byDate.get(sampleSessions[i]) ?? null;
    if (c === null) return null;
  }
  return Number((((latestClose - baseClose) / baseClose) * 100).toFixed(2));
}

export interface MarketTurnoverRow {
  readonly date: string;
  readonly turnoverLacs: NumericInput;
  readonly volume: NumericInput;
}

/**
 * Keeps turnover/volume observations from one NSE series. EQ, BE and BZ are
 * separate trading/settlement series; their turnover must not share one baseline.
 */
export function selectMarketTurnoverRowsForSeries(
  rows: ReadonlyArray<MarketTurnoverRow & { readonly series?: string | null }>,
  expectedSeries: string
): MarketTurnoverRow[] {
  const series = expectedSeries.trim().toUpperCase();
  if (!['EQ', 'BE', 'BZ'].includes(series)) return [];
  return rows
    .filter(
      (row) =>
        typeof row.series === 'string' &&
        row.series.trim().toUpperCase() === series
    )
    .map(({ date, turnoverLacs, volume }) => ({ date, turnoverLacs, volume }));
}

function normalizeMarketSessionDates(marketSessionDates: ReadonlyArray<string>): string[] {
  let prev = '';
  let alreadyCanonical = true;
  for (let i = 0; i < marketSessionDates.length; i++) {
    const d = marketSessionDates[i];
    if (!d || d <= prev) {
      alreadyCanonical = false;
      break;
    }
    prev = d;
  }
  if (alreadyCanonical) {
    return marketSessionDates as string[];
  }
  const unique = new Set<string>();
  for (const d of marketSessionDates) {
    if (d) unique.add(d);
  }
  return Array.from(unique).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function resolveAsOfSessionIndex(
  sortedSessions: ReadonlyArray<string>,
  asOfDate: string
): number {
  for (let i = sortedSessions.length - 1; i >= 0; i--) {
    if (sortedSessions[i] === asOfDate) return i;
  }
  return -1;
}

function normalizeRvolSessionDates(
  marketSessionDates: ReadonlyArray<string>
): { sessions: string[]; sessionSet: Set<string> } | null {
  const unique = new Set<string>();
  let isAlreadySorted = true;
  let prev = '';
  for (let i = 0; i < marketSessionDates.length; i++) {
    const date = marketSessionDates[i];
    if (!isValidIsoCalendarDateFast(date) || unique.has(date)) {
      return null;
    }
    if (prev && date < prev) isAlreadySorted = false;
    prev = date;
    unique.add(date);
  }
  const sessions = isAlreadySorted
    ? (marketSessionDates as string[])
    : Array.from(unique).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return { sessions, sessionSet: unique };
}

/**
 * Computes latest RVOL aligned strictly to the actual NSE trading session calendar (`lookback + 1`
 * consecutive market sessions ending on `asOfDate`), rather than raw per-symbol rows.
 *
 * - Missing stock rows inside the 20-session prior window stay `null` (so RVOL never stretches past
 *   20 market sessions to backfill missing dates).
 * - Corrupted/negative/missing volume fields stay `null`.
 * - Valid zero-volume sessions (`volume === 0`) are included in the 20-session baseline average.
 */
export function calculateMarketAlignedLatestRvol(
  rows: ReadonlyArray<MarketVolumeRow>,
  marketSessionDates: ReadonlyArray<string>,
  asOfDate: string,
  lookback = 20,
  unavailableSessionDates: ReadonlyArray<string> = []
): number | null {
  assertValidPeriod(lookback, 'RVOL');
  if (!isValidIsoCalendarDateFast(asOfDate)) return null;
  const normalized = normalizeRvolSessionDates(marketSessionDates);
  if (!normalized) return null;
  const { sessions, sessionSet } = normalized;
  const asOfIdx = resolveAsOfSessionIndex(sessions, asOfDate);
  if (asOfIdx < lookback) return null;

  const byDate = new Map<string, number | null>();
  for (const row of rows) {
    if (!row.date || !isValidIsoCalendarDateFast(row.date)) return null;
    if (!sessionSet.has(row.date)) return null;
    if (row.date > asOfDate) continue;
    const v = row.volume;
    const normalizedVolume = isFiniteNumber(v) && v >= 0 ? v : null;
    if (byDate.has(row.date)) {
      const previousVolume = byDate.get(row.date) ?? null;
      // Duplicate source rows for one NSE session must agree. Conflicting evidence
      // (including valid-vs-corrupt) invalidates that session instead of last-row-wins.
      if (previousVolume !== normalizedVolume) byDate.set(row.date, null);
    } else {
      byDate.set(row.date, normalizedVolume);
    }
  }

  const windowDates = sessions.slice(asOfIdx - lookback, asOfIdx + 1);
  if (unavailableSessionDates.length > 0) {
    const unavailableSet = new Set(unavailableSessionDates);
    for (const dt of windowDates) {
      if (unavailableSet.has(dt)) return null;
    }
  }
  const alignedVolumes = windowDates.map((dt) =>
    byDate.has(dt) ? (byDate.get(dt) ?? null) : null
  );
  return calculateLatestRvol(alignedVolumes, lookback);
}

/**
 * Computes RVOL per traded date aligned to the actual NSE trading session grid from the stock's
 * first observed date through its latest observed date.
 */
export function calculateMarketAlignedRvolSeries(
  rows: ReadonlyArray<MarketVolumeRow>,
  marketSessionDates: ReadonlyArray<string>,
  lookback = 20
): Map<string, number | null> {
  assertValidPeriod(lookback, 'RVOL');
  const out = new Map<string, number | null>();
  if (rows.length === 0) return out;
  const normalized = normalizeRvolSessionDates(marketSessionDates);
  if (!normalized) return out;
  const { sessions, sessionSet } = normalized;

  const byDate = new Map<string, number | null>();
  let minDate = '';
  let maxDate = '';
  for (const row of rows) {
    if (!row.date || !isValidIsoCalendarDateFast(row.date) || !sessionSet.has(row.date)) return new Map();
    if (!minDate || row.date < minDate) minDate = row.date;
    if (!maxDate || row.date > maxDate) maxDate = row.date;
    const v = row.volume;
    const normalizedVolume = isFiniteNumber(v) && v >= 0 ? v : null;
    if (byDate.has(row.date)) {
      const previousVolume = byDate.get(row.date) ?? null;
      // Duplicate source rows for one NSE session must agree. Conflicting evidence
      // (including valid-vs-corrupt) invalidates that session instead of last-row-wins.
      if (previousVolume !== normalizedVolume) byDate.set(row.date, null);
    } else {
      byDate.set(row.date, normalizedVolume);
    }
  }
  if (!minDate || !maxDate) return out;

  const alignedSessions = sessions.filter((dt) => dt >= minDate && dt <= maxDate);
  if (alignedSessions.length === 0) return out;

  const alignedVolumes = alignedSessions.map((dt) =>
    byDate.has(dt) ? (byDate.get(dt) ?? null) : null
  );
  const series = calculateRvolSeries(alignedVolumes, lookback);
  for (let i = 0; i < alignedSessions.length; i++) {
    if (byDate.has(alignedSessions[i])) {
      out.set(alignedSessions[i], series[i] ?? null);
    }
  }
  return out;
}

/**
 * Computes 20-session average turnover (in Cr) anchored strictly to actual NSE trading sessions
 * ending on `asOfDate`. An adaptive `2..20`-session IPO window is allowed only when the caller
 * explicitly supplies a source-verified listing date; unverified first-observed dates do not shorten
 * the required 20-session window.
 *
 * - A missing stock row on a validated NSE session contributes `0` over the full NSE session count.
 * - A missing/invalid Bhavcopy session file must be supplied through `unavailableSessionDates` and
 *   invalidates any window that crosses it; the expected NSE calendar must not be shortened to valid files.
 * - Present rows require finite, non-negative turnover and traded quantity, with both zero together
 *   or both positive; contradictory or conflicting duplicate evidence invalidates the window.
 * - Valid zero-turnover/zero-volume no-trade sessions remain included as zero.
 */
export function calculateMarketAlignedAvgTurnover20DCr(
  rows: ReadonlyArray<MarketTurnoverRow>,
  marketSessionDates: ReadonlyArray<string>,
  asOfDate: string,
  isIpo: boolean,
  lookback = 20,
  listingDateIso?: string,
  unavailableSessionDates: ReadonlyArray<string> = [],
  listingDateVerified = false
): number | null {
  assertValidPeriod(lookback, 'Turnover');
  const sessions = normalizeMarketSessionDates(marketSessionDates);
  const asOfIdx = resolveAsOfSessionIndex(sessions, asOfDate);
  if (asOfIdx < 0) return null;

  const byDate = new Map<string, { turnoverLacs: number; volume: number } | null>();
  for (const row of rows) {
    if (!row.date || row.date > asOfDate) continue;
    const t = row.turnoverLacs;
    const v = row.volume;
    const validPair =
      isFiniteNumber(t) &&
      t >= 0 &&
      isFiniteNumber(v) &&
      v >= 0 &&
      ((t === 0 && v === 0) || (t > 0 && v > 0));
    const normalized = validPair ? { turnoverLacs: t, volume: v } : null;
    if (byDate.has(row.date)) {
      const previous = byDate.get(row.date) ?? null;
      // Same-date rows must agree on both source measures; a zero/non-zero mismatch
      // or a missing/corrupt counterpart invalidates the session.
      if (
        !previous ||
        !normalized ||
        previous.turnoverLacs !== normalized.turnoverLacs ||
        previous.volume !== normalized.volume
      ) {
        byDate.set(row.date, null);
      }
    } else {
      byDate.set(row.date, normalized);
    }
  }
  if (!byDate.has(asOfDate)) return null;

  let startIdx = asOfIdx - lookback + 1;
  if (isIpo && listingDateVerified) {
    if (
      !listingDateIso ||
      !isValidIsoCalendarDate(listingDateIso) ||
      listingDateIso > asOfDate
    ) return null;
    const firstActiveIdx = sessions.findIndex((d) => d >= listingDateIso);
    if (firstActiveIdx < 0) return null;
    startIdx = Math.max(0, asOfIdx - lookback + 1, firstActiveIdx);
    if (asOfIdx - startIdx + 1 < 2) return null;
  } else if (startIdx < 0) {
    // An IPO label or first-observed Bhavcopy date without field-level listing-date
    // provenance cannot reduce the minimum sample below the full lookback.
    return null;
  }

  const windowDates = sessions.slice(startIdx, asOfIdx + 1);
  const unavailableDates = new Set(unavailableSessionDates);
  let sumLacs = 0;
  let observedSessions = 0;
  for (const dt of windowDates) {
    if (unavailableDates.has(dt)) return null;
    if (byDate.has(dt)) {
      const val = byDate.get(dt);
      if (val === null || val === undefined) {
        return null;
      }
      observedSessions++;
      sumLacs += val.turnoverLacs;
    }
  }

  // A single IPO print cannot establish liquidity, even in a full market window.
  if (isIpo && observedSessions < 2) return null;
  const avgLacs = sumLacs / windowDates.length;
  return Number.isFinite(avgLacs) ? avgLacs / 100 : null;
}

export interface MarketObvRow {
  readonly date: string;
  readonly close: number | null;
  readonly volume: number | null;
}

export interface MarketObvSnapshot {
  readonly latestObv: number | null;
  readonly obvLookback: number | null;
  readonly obvChange: number | null;
  readonly obvTrend: 'RISING' | 'FALLING' | 'FLAT' | 'DATA NOT AVAILABLE';
  readonly validSessions: number;
}

/**
 * Computes cumulative On-Balance Volume (OBV) aligned strictly to the NSE trading session
 * calendar (`marketSessionDates`) from the stock's first observed date through its latest date.
 *
 * - A genuinely absent stock row on a validated NSE session holds prior OBV unchanged.
 * - Present invalid or conflicting source rows are explicitly unavailable and reset the cumulative
 *   segment; they are never treated as a no-trade/missing row.
 * - First valid close after the start or an invalid row initializes OBV at `0`.
 */
export function calculateMarketAlignedObvSeries(
  rows: ReadonlyArray<MarketObvRow>,
  marketSessionDates: ReadonlyArray<string>,
  asOfDate?: string
): Map<string, number | null> {
  const out = new Map<string, number | null>();
  if (rows.length === 0) return out;

  const byDate = new Map<string, { close: number | null; volume: number | null } | null>();
  let minDate = '';
  let maxDate = '';

  for (const row of rows) {
    if (!row.date) continue;
    if (asOfDate && row.date > asOfDate) continue;
    if (!minDate || row.date < minDate) minDate = row.date;
    if (!maxDate || row.date > maxDate) maxDate = row.date;
    const close = isFiniteNumber(row.close) && row.close > 0 ? row.close : null;
    const volume = isFiniteNumber(row.volume) && row.volume >= 0 ? row.volume : null;
    const previous = byDate.get(row.date);
    if (byDate.has(row.date)) {
      if (
        previous === null ||
        previous === undefined ||
        previous.close !== close ||
        previous.volume !== volume
      ) {
        byDate.set(row.date, null);
      }
    } else {
      byDate.set(row.date, { close, volume });
    }
  }
  if (!minDate || !maxDate) return out;

  const sessions = normalizeMarketSessionDates(marketSessionDates).filter(
    (dt) => dt >= minDate && dt <= maxDate
  );
  if (sessions.length === 0) return out;

  let prevValidClose: number | null = null;
  let runningObv: number | null = null;

  for (const dt of sessions) {
    if (!byDate.has(dt)) {
      // A missing security row on a validated NSE session is a no-trade gap.
      if (runningObv !== null) out.set(dt, runningObv);
      continue;
    }

    const entry = byDate.get(dt);
    if (!entry || entry.close === null || entry.volume === null) {
      // A present but invalid/conflicting row is not equivalent to a no-trade gap.
      out.set(dt, null);
      runningObv = null;
      prevValidClose = null;
      continue;
    }

    if (prevValidClose === null || runningObv === null) {
      runningObv = 0;
      prevValidClose = entry.close;
      out.set(dt, runningObv);
      continue;
    }

    if (entry.close > prevValidClose) {
      runningObv += entry.volume;
    } else if (entry.close < prevValidClose) {
      runningObv -= entry.volume;
    }
    prevValidClose = entry.close;
    out.set(dt, runningObv);
  }

  return out;
}

/**
 * Summarizes calendar-aligned OBV change over the trailing `lookback` NSE sessions ending on `asOfDate`.
 */
export function summarizeMarketAlignedObv(
  rows: ReadonlyArray<MarketObvRow>,
  marketSessionDates: ReadonlyArray<string>,
  asOfDate: string,
  lookback = 20
): MarketObvSnapshot {
  assertValidPeriod(lookback, 'OBV');
  const sessions = normalizeMarketSessionDates(marketSessionDates);
  const asOfIdx = resolveAsOfSessionIndex(sessions, asOfDate);
  if (asOfIdx < 0) {
    return {
      latestObv: null,
      obvLookback: null,
      obvChange: null,
      obvTrend: 'DATA NOT AVAILABLE',
      validSessions: 0,
    };
  }

  const obvSeries = calculateMarketAlignedObvSeries(rows, sessions, asOfDate);
  const latestObv = obvSeries.get(asOfDate) ?? null;

  const validByDate = new Map<string, { close: number; volume: number } | null>();
  for (const row of rows) {
    if (!row.date || row.date > asOfDate) continue;
    const close = isFiniteNumber(row.close) && row.close > 0 ? row.close : null;
    const volume = isFiniteNumber(row.volume) && row.volume >= 0 ? row.volume : null;
    const normalized = close !== null && volume !== null ? { close, volume } : null;
    if (validByDate.has(row.date)) {
      const previous = validByDate.get(row.date) ?? null;
      if (
        previous === null ||
        normalized === null ||
        previous.close !== normalized.close ||
        previous.volume !== normalized.volume
      ) {
        validByDate.set(row.date, null);
      }
    } else {
      validByDate.set(row.date, normalized);
    }
  }
  const validSessions = Array.from(validByDate.entries()).filter(
    ([date, value]) => sessions.includes(date) && value !== null
  ).length;

  const lookbackIdx = asOfIdx - lookback;
  const obvLookback = lookbackIdx >= 0 ? (obvSeries.get(sessions[lookbackIdx]) ?? null) : null;
  const hasInvalidEvidenceInComparisonWindow =
    lookbackIdx >= 0 &&
    sessions.slice(lookbackIdx, asOfIdx + 1).some(
      (date) => obvSeries.has(date) && obvSeries.get(date) === null
    );

  if (hasInvalidEvidenceInComparisonWindow) {
    return {
      latestObv: null,
      obvLookback: null,
      obvChange: null,
      obvTrend: 'DATA NOT AVAILABLE',
      validSessions,
    };
  }
  if (latestObv === null || obvLookback === null) {
    return {
      latestObv,
      obvLookback,
      obvChange: null,
      obvTrend: 'DATA NOT AVAILABLE',
      validSessions,
    };
  }

  const obvChange = latestObv - obvLookback;
  const obvTrend: MarketObvSnapshot['obvTrend'] =
    obvChange > 0 ? 'RISING' : obvChange < 0 ? 'FALLING' : 'FLAT';

  return {
    latestObv,
    obvLookback,
    obvChange,
    obvTrend,
    validSessions,
  };
}

export interface MarketVwapRow {
  readonly date: string;
  readonly high?: number | null;
  readonly low?: number | null;
  readonly close: number | null;
  readonly avgPrice?: number | null;
  readonly turnoverLacs?: number | null;
  readonly volume: number | null;
}

function resolveSessionTradedValueAndVolume(
  row: MarketVwapRow
): { tradedValue: number; volume: number } | null {
  if (!isFiniteNumber(row.volume) || row.volume <= 0) return null;
  const volume = row.volume;

  if (isFiniteNumber(row.turnoverLacs) && row.turnoverLacs > 0) {
    return { tradedValue: row.turnoverLacs * 1e5, volume };
  }
  if (isFiniteNumber(row.avgPrice) && row.avgPrice > 0) {
    return { tradedValue: row.avgPrice * volume, volume };
  }
  if (isFiniteNumber(row.close) && row.close > 0) {
    const high = isFiniteNumber(row.high) && row.high > 0 ? row.high : row.close;
    const low = isFiniteNumber(row.low) && row.low > 0 ? row.low : row.close;
    const typicalPrice = (high + low + row.close) / 3;
    return { tradedValue: typicalPrice * volume, volume };
  }
  return null;
}

function isInvalidVwapSourceRow(row: MarketVwapRow): boolean {
  if (!isFiniteNumber(row.volume) || row.volume < 0) return true;
  // A finite zero-volume row is a legitimate no-trade session, not corrupt evidence.
  return row.volume > 0 && resolveSessionTradedValueAndVolume(row) === null;
}

function sameVwapSourceRow(a: MarketVwapRow, b: MarketVwapRow): boolean {
  return a.high === b.high &&
    a.low === b.low &&
    a.close === b.close &&
    a.avgPrice === b.avgPrice &&
    a.turnoverLacs === b.turnoverLacs &&
    a.volume === b.volume;
}

/**
 * Computes multi-day rolling VWAP aligned strictly to NSE `marketSessionDates`:
 * `sum(sessionTurnover) / sum(sessionVolume)` across the trailing `lookback` NSE sessions.
 * Unlike single-day `avgPrice`, this reflects multi-session volume-weighted fair value.
 */
export function calculateMarketAlignedRollingVwapSeries(
  rows: ReadonlyArray<MarketVwapRow>,
  marketSessionDates: ReadonlyArray<string>,
  lookback = 20,
  minValidBars?: number
): Map<string, number | null> {
  assertValidPeriod(lookback, 'Rolling VWAP');
  const out = new Map<string, number | null>();
  if (rows.length === 0) return out;

  const byDate = new Map<string, { tradedValue: number; volume: number } | null>();
  const conflictedDates = new Set<string>();
  const invalidDates = new Set<string>();
  const sourceByDate = new Map<string, MarketVwapRow>();
  let minDate = '';
  let maxDate = '';

  for (const row of rows) {
    if (!row.date) continue;
    if (!minDate || row.date < minDate) minDate = row.date;
    if (!maxDate || row.date > maxDate) maxDate = row.date;
    const resolved = resolveSessionTradedValueAndVolume(row);
    if (isInvalidVwapSourceRow(row)) invalidDates.add(row.date);
    if (byDate.has(row.date)) {
      const previousSource = sourceByDate.get(row.date);
      if (!previousSource || !sameVwapSourceRow(previousSource, row)) {
        byDate.set(row.date, null);
        conflictedDates.add(row.date);
      }
    } else {
      byDate.set(row.date, resolved);
      sourceByDate.set(row.date, row);
    }
  }
  if (!minDate || !maxDate) return out;

  const sessions = normalizeMarketSessionDates(marketSessionDates).filter(
    (dt) => dt >= minDate && dt <= maxDate
  );
  if (sessions.length === 0) return out;

  const requiredBars = minValidBars ?? Math.min(lookback, Math.max(2, Math.ceil(lookback * 0.6)));

  for (let i = 0; i < sessions.length; i++) {
    const dt = sessions[i];
    if (!byDate.has(dt)) continue;
    if (conflictedDates.has(dt)) {
      out.set(dt, null);
      continue;
    }
    if (byDate.get(dt) === null || byDate.get(dt) === undefined) {
      out.set(dt, null);
      continue;
    }
    if (i < lookback - 1) {
      out.set(dt, null);
      continue;
    }

    let sumVal = 0;
    let sumVol = 0;
    let validCount = 0;
    let hasConflict = false;
    for (let j = i - lookback + 1; j <= i; j++) {
      if (conflictedDates.has(sessions[j]) || invalidDates.has(sessions[j])) {
        hasConflict = true;
        break;
      }
      const entry = byDate.get(sessions[j]);
      if (entry && entry.volume > 0) {
        sumVal += entry.tradedValue;
        sumVol += entry.volume;
        validCount++;
      }
    }

    if (!hasConflict && validCount >= requiredBars && sumVol > 0) {
      out.set(dt, Number((sumVal / sumVol).toFixed(4)));
    } else {
      out.set(dt, null);
    }
  }

  return out;
}

/**
 * Computes anchored VWAP from `anchorDate` (inclusive) through `asOfDate` (inclusive)
 * strictly along NSE `marketSessionDates`.
 */
export function calculateAnchoredVwap(
  rows: ReadonlyArray<MarketVwapRow>,
  marketSessionDates: ReadonlyArray<string>,
  anchorDate: string,
  asOfDate: string
): number | null {
  if (!anchorDate || !asOfDate || anchorDate > asOfDate) return null;
  const sessions = normalizeMarketSessionDates(marketSessionDates).filter(
    (dt) => dt >= anchorDate && dt <= asOfDate
  );
  if (sessions.length === 0) return null;

  const byDate = new Map<string, { tradedValue: number; volume: number } | null>();
  const conflictedDates = new Set<string>();
  const invalidDates = new Set<string>();
  const sourceByDate = new Map<string, MarketVwapRow>();
  for (const row of rows) {
    if (!row.date || row.date < anchorDate || row.date > asOfDate) continue;
    const resolved = resolveSessionTradedValueAndVolume(row);
    if (isInvalidVwapSourceRow(row)) invalidDates.add(row.date);
    if (byDate.has(row.date)) {
      const previousSource = sourceByDate.get(row.date);
      if (!previousSource || !sameVwapSourceRow(previousSource, row)) {
        byDate.set(row.date, null);
        conflictedDates.add(row.date);
      }
    } else {
      byDate.set(row.date, resolved);
      sourceByDate.set(row.date, row);
    }
  }

  if (
    !byDate.has(asOfDate) ||
    byDate.get(asOfDate) === null ||
    invalidDates.has(asOfDate) ||
    conflictedDates.has(asOfDate)
  ) return null;

  let sumVal = 0;
  let sumVol = 0;
  for (const dt of sessions) {
    if (conflictedDates.has(dt) || invalidDates.has(dt)) return null;
    const entry = byDate.get(dt);
    if (entry && entry.volume > 0) {
      sumVal += entry.tradedValue;
      sumVol += entry.volume;
    }
  }

  return sumVol > 0 ? Number((sumVal / sumVol).toFixed(4)) : null;
}




export interface UpDownVolumeRow {
  readonly close: NumericInput;
  readonly prevClose: NumericInput;
  readonly volume: NumericInput;
}

/**
 * Calculates the last 10 traded-bar up/down volume ratio.
 * Flat-close volume is non-directional and is excluded from both sides.
 * Missing or invalid evidence in the 10-bar window returns null.
 */
export function calculateUpDownVolumeRatio10D(
  rows: ReadonlyArray<UpDownVolumeRow>
): number | null {
  if (rows.length < 10) return null;
  const last10 = rows.slice(-10);
  const validWindow = last10.every(
    (bar) =>
      isFiniteNumber(bar.close) &&
      bar.close > 0 &&
      isFiniteNumber(bar.prevClose) &&
      bar.prevClose > 0 &&
      isFiniteNumber(bar.volume) &&
      bar.volume > 0
  );
  if (!validWindow) return null;

  let upVolume = 0;
  let downVolume = 0;
  for (const bar of last10) {
    if (bar.close! > bar.prevClose!) upVolume += bar.volume!;
    else if (bar.close! < bar.prevClose!) downVolume += bar.volume!;
    // Flat close is deliberately non-directional.
  }
  return downVolume > 0 ? upVolume / downVolume : upVolume > 0 ? 5.0 : null;
}

export type PriceEmaSignalTag =
  | 'PRICE_CROSS_EMA21'
  | 'EMA21_RETEST_BOUNCE'
  | 'PRICE_CROSS_EMA44'
  | 'EMA44_RETEST_BOUNCE';

export interface PriceEmaBar {
  readonly date: string;
  readonly open?: number | null;
  readonly high?: number | null;
  readonly low?: number | null;
  readonly close: number | null;
  readonly prevClose?: number | null;
  readonly volume: number | null;
  readonly trades?: number | null;
  readonly series?: string;
}

export interface PriceEmaSignalsResult {
  readonly priceCrossEma21: boolean;
  readonly ema21RetestBounce: boolean;
  readonly priceCrossEma44: boolean;
  readonly ema44RetestBounce: boolean;
  readonly tags: PriceEmaSignalTag[];
  readonly ema21BreakoutDate?: string | null;
  readonly ema21BreakoutDaysAgo?: number | null;
  readonly ema44BreakoutDate?: string | null;
  readonly ema44BreakoutDaysAgo?: number | null;
}

/**
 * Detects whether the latest price bar crossed above an EMA line:
 * - Prior valid session had prevClose <= prevEma
 * - Latest session closed strictly above EMA (close > currEma)
 * - Valid EOD traded volume and price
 */
export function detectPriceCrossAboveEma(
  closes: ReadonlyArray<NumericInput>,
  emaSeries: ReadonlyArray<NumericInput>,
  volumes?: ReadonlyArray<NumericInput>
): boolean {
  if (closes.length < 2 || emaSeries.length < 2) return false;
  const n = closes.length;
  const currClose = closes[n - 1];
  const prevClose = closes[n - 2];
  const currEma = emaSeries[n - 1];
  const prevEma = emaSeries[n - 2];

  if (!isFiniteNumber(currClose) || currClose <= 0) return false;
  if (!isFiniteNumber(prevClose) || prevClose <= 0) return false;
  if (!isFiniteNumber(currEma) || !isFiniteNumber(prevEma)) return false;

  if (volumes && volumes.length >= n) {
    const currVol = volumes[n - 1];
    if (!isFiniteNumber(currVol) || currVol <= 0) return false;
  }

  return prevClose <= prevEma && currClose > currEma;
}

/**
 * Detects whether price pulled back and executed a retest bounce of an EMA line:
 * - Prior PRICE_CROSS_EMA breakout occurred within `[lookbackMin, lookbackMax]` sessions ago.
 * - No sustained breakdown between breakout and current bar (no 2 consecutive closes below EMA, and no >3% deep close below EMA).
 * - Price touched or dipped into the EMA zone: `low <= ema * (1 + tolerance)` on either current or prior session while holding support.
 * - Retest volume shows lighter pullback volume (not high distribution dump) compared to breakout session.
 * - Current session closes bullishly: `close > open` and `close > currEma`.
 */
export function detectEmaRetestBounce(params: {
  bars: ReadonlyArray<PriceEmaBar>;
  emaSeries: ReadonlyArray<NumericInput>;
  period: 21 | 44;
  lookbackMin?: number;
  lookbackMax?: number;
  tolerance?: number;
}): {
  isBounce: boolean;
  breakoutIdx: number | null;
  breakoutDate: string | null;
  daysAgo: number | null;
} {
  const { bars, emaSeries, period } = params;
  const lookbackMin = params.lookbackMin ?? 2;
  const lookbackMax = params.lookbackMax ?? (period === 21 ? 15 : 20);
  const tolerance = params.tolerance ?? (period === 21 ? 0.015 : 0.02);

  const fail = { isBounce: false, breakoutIdx: null, breakoutDate: null, daysAgo: null };

  if (bars.length < period || emaSeries.length < period || bars.length !== emaSeries.length) {
    return fail;
  }

  const n = bars.length;
  const lastIdx = n - 1;
  const currBar = bars[lastIdx];
  const currClose = currBar.close;
  const currEma = emaSeries[lastIdx];

  if (!isFiniteNumber(currClose) || currClose <= 0 || !isFiniteNumber(currEma) || currEma <= 0) {
    return fail;
  }

  // 1. Current bar must close strictly above EMA
  if (currClose <= currEma) return fail;

  // 2. Current bar must close bullishly (close > open)
  const prevBar = bars[lastIdx - 1];
  const refOpen = isFiniteNumber(currBar.open) && currBar.open > 0
    ? currBar.open
    : isFiniteNumber(prevBar?.close)
      ? prevBar.close
      : null;
  if (refOpen === null || currClose <= refOpen) {
    return fail;
  }

  // 3. Price tested the EMA zone: low <= ema * (1 + tolerance)
  // Check either current bar or prior bar
  const currLow = isFiniteNumber(currBar.low) && currBar.low > 0 ? currBar.low : currClose;
  const prevEma = emaSeries[lastIdx - 1];
  const prevLow = isFiniteNumber(prevBar?.low) && prevBar.low > 0 ? prevBar.low : prevBar?.close;

  const currTested = currLow <= currEma * (1 + tolerance);
  const prevTested = prevEma !== null && prevLow !== null && isFiniteNumber(prevLow) && isFiniteNumber(prevEma)
    ? prevLow <= prevEma * (1 + tolerance)
    : false;

  if (!currTested && !prevTested) {
    return fail;
  }

  // 4. Find prior Price-Above-EMA breakout in the lookback window [lookbackMin, lookbackMax]
  const minBreakoutIdx = Math.max(period - 1, lastIdx - lookbackMax);
  const maxBreakoutIdx = lastIdx - lookbackMin;

  let matchedBreakoutIdx: number | null = null;
  let matchedBreakoutDate: string | null = null;
  let matchedDaysAgo: number | null = null;

  for (let b = maxBreakoutIdx; b >= minBreakoutIdx; b--) {
    if (b < 1) break;
    const bClose = bars[b].close;
    const bPrevClose = bars[b - 1].close;
    const bEma = emaSeries[b];
    const bPrevEma = emaSeries[b - 1];

    if (
      isFiniteNumber(bClose) &&
      isFiniteNumber(bPrevClose) &&
      isFiniteNumber(bEma) &&
      isFiniteNumber(bPrevEma) &&
      bPrevClose <= bPrevEma &&
      bClose > bEma
    ) {
      // Prior PRICE_CROSS_EMA breakout found!
      // 5. Invalidation check between breakout bar b and current bar lastIdx:
      // - No 2 consecutive closes below EMA
      // - No deep breakdown (>3% below EMA)
      let sustainedBreakdown = false;
      let consecutiveClosesBelow = 0;

      for (let k = b + 1; k < lastIdx; k++) {
        const kClose = bars[k].close;
        const kEma = emaSeries[k];
        if (!isFiniteNumber(kClose) || !isFiniteNumber(kEma)) continue;

        if (kClose < kEma) {
          consecutiveClosesBelow++;
          if (consecutiveClosesBelow >= 2) {
            sustainedBreakdown = true;
            break;
          }
          if (kClose < kEma * 0.97) {
            sustainedBreakdown = true;
            break;
          }
        } else {
          consecutiveClosesBelow = 0;
        }
      }

      if (sustainedBreakdown) continue;

      // 6. Volume confirmation: Pullback volume should not exceed breakout volume by heavy margin
      const breakoutVol = bars[b].volume;
      const retestVol = currBar.volume;
      if (
        isFiniteNumber(breakoutVol) &&
        breakoutVol > 0 &&
        isFiniteNumber(retestVol) &&
        retestVol > breakoutVol * 1.25
      ) {
        // High-volume distribution on retest/bounce
        continue;
      }

      matchedBreakoutIdx = b;
      matchedBreakoutDate = bars[b].date;
      matchedDaysAgo = lastIdx - b;
      break;
    }
  }

  if (matchedBreakoutIdx === null) {
    return fail;
  }

  return {
    isBounce: true,
    breakoutIdx: matchedBreakoutIdx,
    breakoutDate: matchedBreakoutDate,
    daysAgo: matchedDaysAgo,
  };
}

/**
 * Comprehensive calculator for all 4 distinct Price-vs-EMA signals:
 * 1. PRICE_CROSS_EMA21 (Event 1A): Initial Price breakout above 21 EMA
 * 2. EMA21_RETEST_BOUNCE (Event 2A): Pullback retest of 21 EMA holding support and bouncing bullishly
 * 3. PRICE_CROSS_EMA44 (Event 1B): Initial Price breakout above 44 EMA
 * 4. EMA44_RETEST_BOUNCE (Event 2B): Pullback retest of 44 EMA holding support and bouncing bullishly
 *
 * Strict Rules:
 * - Fail closed if history < 21 (for EMA21) or < 44 (for EMA44).
 * - Fail closed if corporate action discontinuity quarantine is active.
 * - Distinct from EMA-to-EMA crossover (21 EMA crossing 44 EMA).
 */
export function calculatePriceEmaSignals(
  bars: ReadonlyArray<PriceEmaBar>,
  options?: {
    quarantineDiscontinuity?: boolean;
    ema21Series?: Array<number | null>;
    ema44Series?: Array<number | null>;
  }
): PriceEmaSignalsResult {
  const empty: PriceEmaSignalsResult = {
    priceCrossEma21: false,
    ema21RetestBounce: false,
    priceCrossEma44: false,
    ema44RetestBounce: false,
    tags: [],
    ema21BreakoutDate: null,
    ema21BreakoutDaysAgo: null,
    ema44BreakoutDate: null,
    ema44BreakoutDaysAgo: null,
  };

  if (options?.quarantineDiscontinuity) {
    return empty;
  }

  if (!bars || bars.length < 21) {
    return empty;
  }

  const closes = bars.map((b) => b.close);
  const volumes = bars.map((b) => b.volume);

  const ema21Series = options?.ema21Series ?? calculateEmaSeries(closes, 21);
  const ema44Series = bars.length >= 44
    ? (options?.ema44Series ?? calculateEmaSeries(closes, 44))
    : [];

  // 1. Event 1A: PRICE_CROSS_EMA21
  const priceCrossEma21 = detectPriceCrossAboveEma(closes, ema21Series, volumes);

  // 2. Event 2A: EMA21_RETEST_BOUNCE
  // If price broke out today, it is Event 1A (initial breakout), not retest bounce
  let ema21RetestBounce = false;
  let ema21BreakoutDate: string | null = null;
  let ema21BreakoutDaysAgo: number | null = null;

  if (!priceCrossEma21) {
    const retest21 = detectEmaRetestBounce({
      bars,
      emaSeries: ema21Series,
      period: 21,
    });
    ema21RetestBounce = retest21.isBounce;
    ema21BreakoutDate = retest21.breakoutDate;
    ema21BreakoutDaysAgo = retest21.daysAgo;
  }

  // 3. Event 1B: PRICE_CROSS_EMA44
  let priceCrossEma44 = false;
  let ema44RetestBounce = false;
  let ema44BreakoutDate: string | null = null;
  let ema44BreakoutDaysAgo: number | null = null;

  if (bars.length >= 44 && ema44Series.length >= 44) {
    priceCrossEma44 = detectPriceCrossAboveEma(closes, ema44Series, volumes);

    // 4. Event 2B: EMA44_RETEST_BOUNCE
    if (!priceCrossEma44) {
      const retest44 = detectEmaRetestBounce({
        bars,
        emaSeries: ema44Series,
        period: 44,
      });
      ema44RetestBounce = retest44.isBounce;
      ema44BreakoutDate = retest44.breakoutDate;
      ema44BreakoutDaysAgo = retest44.daysAgo;
    }
  }

  const tags: PriceEmaSignalTag[] = [];
  if (priceCrossEma21) tags.push('PRICE_CROSS_EMA21');
  if (ema21RetestBounce) tags.push('EMA21_RETEST_BOUNCE');
  if (priceCrossEma44) tags.push('PRICE_CROSS_EMA44');
  if (ema44RetestBounce) tags.push('EMA44_RETEST_BOUNCE');

  return {
    priceCrossEma21,
    ema21RetestBounce,
    priceCrossEma44,
    ema44RetestBounce,
    tags,
    ema21BreakoutDate,
    ema21BreakoutDaysAgo,
    ema44BreakoutDate,
    ema44BreakoutDaysAgo,
  };
}
