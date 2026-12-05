import type {
  BacktestBasisMetrics,
  BacktestResult,
  BacktestSignalBasis,
  BacktestSignalScope,
  BacktestStopMode,
  BacktestTrade,
  DailyBhavRow,
  DeliveryCategory,
  SignalLogEntry,
} from '../src/types/trading.ts';
import { nsePipeline } from './nsePipeline.ts';
import { parseJsonResponseSafe } from './safeHttpJson.ts';
import {
  calculateEmaSeries,
  calculateMarketAlignedRvolSeries,
} from './technicalIndicators.ts';
import {
  buildSeriesDeliveryTimeline,
  computeDeliveryCategoryAtSlice,
  computeDynamicDeliveryStreak,
  describeSeriesDeliveryContext,
  isDeliveryAB,
  isTradeToTradeSeries,
  isUnknownOrConflictingSeries,
} from './deliveryClassifier.ts';
import {
  detectAndAdjustYahooBhavcopyBars,
  type CorporateActionSeamMetadata,
  type VerifiedCorporateAction,
} from './corporateActionSeam.ts';
import { isNseTradingDay, loadNseTradingCalendar } from './liveFetcher.ts';

export interface BacktestYahooBar {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

interface RawMergedBar {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  series?: string;
  isNseBhavcopy: boolean;
  delivPer: number | null;
  delivQty: number | null;
}

export interface BacktestEvaluatedBar {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  series: string | null;
  isT2tSeries: boolean;
  isNseBhavcopy: boolean;
  delivPer: number | null;
  delivQty: number | null;
  deliveryCategory: DeliveryCategory | 'UNVERIFIED_6M';
  isIpoShortWindow: boolean;
  /** Consecutive latest trading sessions where both 30-session A and B pass. */
  consecutiveDeliveryABStreak: number;
  ema21: number | null;
  atr14: number | null;
  rvol20: number | null;
  prior20High: number | null;
  prior10High: number | null;
}

export interface BacktestSimulationOptions {
  holdDays?: number;
  targetR?: number;
  stopMode?: BacktestStopMode;
  signalScope?: BacktestSignalScope;
}

export interface BacktestSimulationInput {
  symbol: string;
  latestDate?: string;
  bhavHistory: ReadonlyArray<DailyBhavRow>;
  yahooBars?: ReadonlyArray<BacktestYahooBar>;
  verifiedCorporateActions?: ReadonlyArray<VerifiedCorporateAction>;
  signals?: ReadonlyArray<SignalLogEntry>;
  marketSessionDates?: ReadonlyArray<string>;
  rootDir?: string;
  isIpo?: boolean | ((isoDate: string) => boolean);
  options?: BacktestSimulationOptions;
}

const YAHOO_CHART_CACHE = new Map<
  string,
  { fetchedAt: number; bars: BacktestYahooBar[] }
>();
const CACHE_TTL_MS = 15 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

function toIstIsoDate(unixSeconds: number): string {
  // Shift by +05:30 to align UTC timestamp to IST trading date
  const istMs = unixSeconds * 1000 + 330 * 60 * 1000;
  return new Date(istMs).toISOString().slice(0, 10);
}

async function fetchYahoo6mHistory(symbol: string): Promise<BacktestYahooBar[]> {
  const sym = symbol.trim().toUpperCase();
  const cached = YAHOO_CHART_CACHE.get(sym);
  if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    return cached.bars;
  }

  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}.NS?range=3y&interval=1d`;
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(9000),
    });
    if (!res.ok) return [];
    const parsed = await parseJsonResponseSafe<{
      chart?: {
        result?: Array<{
          timestamp?: number[];
          indicators?: {
            quote?: Array<{
              open?: Array<number | null>;
              high?: Array<number | null>;
              low?: Array<number | null>;
              close?: Array<number | null>;
              volume?: Array<number | null>;
            }>;
          };
        }>;
      };
    }>(res, 'Yahoo Backtest Chart API');
    if (!parsed.ok || !parsed.data) return [];
    const json = parsed.data;

    const result = json.chart?.result?.[0];
    const ts = result?.timestamp ?? [];
    const quote = result?.indicators?.quote?.[0];
    if (!quote || ts.length === 0) return [];

    const byDate = new Map<string, BacktestYahooBar>();
    for (let i = 0; i < ts.length; i++) {
      const o = quote.open?.[i];
      const h = quote.high?.[i];
      const l = quote.low?.[i];
      const c = quote.close?.[i];
      const v = quote.volume?.[i] ?? 0;
      if (
        typeof o !== 'number' ||
        typeof h !== 'number' ||
        typeof l !== 'number' ||
        typeof c !== 'number' ||
        !Number.isFinite(c) ||
        c <= 0
      ) {
        continue;
      }
      const date = toIstIsoDate(ts[i]);
      byDate.set(date, {
        date,
        open: o,
        high: h,
        low: l,
        close: c,
        volume: typeof v === 'number' && Number.isFinite(v) ? v : 0,
      });
    }

    const bars = Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));
    YAHOO_CHART_CACHE.set(sym, { fetchedAt: Date.now(), bars });
    return bars;
  } catch {
    return [];
  }
}

function computeAtr14Series(
  bars: ReadonlyArray<{ high: number; low: number; close: number }>
): Array<number | null> {
  const out: Array<number | null> = new Array(bars.length).fill(null);
  if (bars.length < 15) return out;
  const trs: number[] = [bars[0].high - bars[0].low];
  for (let i = 1; i < bars.length; i++) {
    const curr = bars[i];
    const prevClose = bars[i - 1].close;
    const tr = Math.max(
      curr.high - curr.low,
      Math.abs(curr.high - prevClose),
      Math.abs(curr.low - prevClose)
    );
    trs.push(tr);
  }
  let atr = trs.slice(1, 15).reduce((a, b) => a + b, 0) / 14;
  out[14] = atr;
  for (let i = 15; i < trs.length; i++) {
    atr = (atr * 13 + trs[i]) / 14;
    out[i] = atr;
  }
  return out;
}

/**
 * Expands the canonical NSE trading session calendar between `minDate` and `maxDate` using
 * NSE weekend/holiday/special-session rules plus observed market sessions, ensuring missing
 * NSE sessions are never silently skipped across either delivery timelines or RVOL baselines.
 */
export function buildNseMarketSessionDates(
  minDate: string,
  maxDate: string,
  observedSessionDates: ReadonlyArray<string> = [],
  rootDir: string = process.cwd()
): string[] {
  if (!minDate || !maxDate || minDate > maxDate) {
    return Array.from(new Set(observedSessionDates.filter(Boolean))).sort((a, b) =>
      a < b ? -1 : a > b ? 1 : 0
    );
  }

  const startMs = Date.parse(`${minDate}T00:00:00Z`);
  const endMs = Date.parse(`${maxDate}T00:00:00Z`);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs > endMs) {
    return Array.from(new Set(observedSessionDates.filter(Boolean))).sort((a, b) =>
      a < b ? -1 : a > b ? 1 : 0
    );
  }

  const calendar = loadNseTradingCalendar(rootDir);
  const sessionSet = new Set<string>();

  for (let ms = startMs; ms <= endMs; ms += DAY_MS) {
    const iso = new Date(ms).toISOString().slice(0, 10);
    if (isNseTradingDay(iso, calendar)) {
      sessionSet.add(iso);
    }
  }

  for (const dt of observedSessionDates) {
    if (dt && dt >= minDate && dt <= maxDate) {
      sessionSet.add(dt);
    }
  }

  return Array.from(sessionSet).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function mergeYahooAndBhavcopyBars(
  bhavHistory: ReadonlyArray<DailyBhavRow>,
  yahooBars: ReadonlyArray<BacktestYahooBar> = [],
  verifiedCorporateActions?: ReadonlyArray<VerifiedCorporateAction>
): { bars: RawMergedBar[]; seamMeta: CorporateActionSeamMetadata } {
  const { bars, seamMeta } = detectAndAdjustYahooBhavcopyBars({
    bhavHistory,
    yahooBars,
    verifiedCorporateActions,
    preferBhavcopyOnOverlap: true,
  });
  return {
    bars: bars.map((b) => ({
      date: b.date,
      open: b.open,
      high: b.high,
      low: b.low,
      close: b.close,
      volume: b.volume,
      series: b.series,
      isNseBhavcopy: b.isNseBhavcopy,
      delivPer: b.delivPer,
      delivQty: b.delivQty,
    })),
    seamMeta,
  };
}

/**
 * Evaluates merged Yahoo/Bhavcopy historical bars through the exact unified delivery classifier
 * (`buildSeriesDeliveryTimeline` + `computeDeliveryCategoryAtSlice`) and NSE-session-aligned
 * technical baselines (`calculateEmaSeries`, `calculateMarketAlignedRvolSeries`), while detecting
 * and normalizing corporate-action split/bonus seams across Yahoo and NSE Bhavcopy histories.
 */
export function evaluateBacktestDeliveryTimeline(input: {
  bhavHistory: ReadonlyArray<DailyBhavRow>;
  yahooBars?: ReadonlyArray<BacktestYahooBar>;
  verifiedCorporateActions?: ReadonlyArray<VerifiedCorporateAction>;
  marketSessionDates?: ReadonlyArray<string>;
  rootDir?: string;
  isIpo?: boolean | ((isoDate: string) => boolean);
}): {
  bars: BacktestEvaluatedBar[];
  marketSessionDates: string[];
  seamMeta: CorporateActionSeamMetadata;
} {
  const { bars: rawBars, seamMeta } = mergeYahooAndBhavcopyBars(
    input.bhavHistory,
    input.yahooBars ?? [],
    input.verifiedCorporateActions
  );
  if (rawBars.length === 0) {
    return { bars: [], marketSessionDates: [], seamMeta };
  }

  const minDate = rawBars[0].date;
  const maxDate = rawBars[rawBars.length - 1].date;
  const observedMarketSessions = [
    ...(input.marketSessionDates ?? []),
    ...rawBars.filter((b) => b.isNseBhavcopy).map((b) => b.date),
  ];
  const marketSessionDates = buildNseMarketSessionDates(
    minDate,
    maxDate,
    observedMarketSessions,
    input.rootDir
  );

  const closes = rawBars.map((b) => b.close);
  const ema21Arr = calculateEmaSeries(closes, 21);
  const atr14Arr = computeAtr14Series(rawBars);
  const rvolMap = calculateMarketAlignedRvolSeries(rawBars, marketSessionDates, 20);
  const resolveIpoAtDate =
    typeof input.isIpo === 'function'
      ? input.isIpo
      : () => Boolean(input.isIpo);

  const bars: BacktestEvaluatedBar[] = rawBars.map((b, i) => {
    const rvol20 = rvolMap.get(b.date) ?? null;
    let prior20High: number | null = null;
    let prior10High: number | null = null;

    if (i >= 20) {
      const prev20 = rawBars.slice(i - 20, i);
      prior20High = Math.max(...prev20.map((p) => p.high));
    }
    if (i >= 10) {
      const prev10 = rawBars.slice(i - 10, i);
      prior10High = Math.max(...prev10.map((p) => p.high));
    }

    let deliveryCategory: DeliveryCategory | 'UNVERIFIED_6M' = 'UNVERIFIED_6M';
    let isIpoShortWindow = false;
    let consecutiveDeliveryABStreak = 0;

    if (b.isNseBhavcopy && isUnknownOrConflictingSeries(b.series)) {
      deliveryCategory = 'WAIT_FOR_DATA';
      isIpoShortWindow = false;
    } else if (b.isNseBhavcopy && b.delivPer !== null && b.series) {
      // Keep enough prior trading sessions to evaluate the 30-session window and its 5-session streak.
      const sliceStart = Math.max(0, i - 45);
      const seriesTimeline = buildSeriesDeliveryTimeline(
        rawBars.slice(sliceStart, i + 1),
        b.series,
        marketSessionDates
      );
      const isIpoToday = resolveIpoAtDate(b.date);
      const res = computeDeliveryCategoryAtSlice(seriesTimeline, b.date, isIpoToday);
      deliveryCategory = res.deliveryCategory;
      consecutiveDeliveryABStreak = computeDynamicDeliveryStreak(
        seriesTimeline,
        isIpoToday,
        b.date
      ).consecutiveStreak;
      // IPOs use the same full 30-trading-session window; no short-window exception.
      isIpoShortWindow = false;
    }

    return {
      date: b.date,
      open: b.open,
      high: b.high,
      low: b.low,
      close: b.close,
      volume: b.volume,
      series: b.series ?? null,
      isT2tSeries: isTradeToTradeSeries(b.series),
      isNseBhavcopy: b.isNseBhavcopy,
      delivPer: b.delivPer,
      delivQty: b.delivQty,
      deliveryCategory,
      isIpoShortWindow,
      consecutiveDeliveryABStreak,
      ema21: ema21Arr[i],
      atr14: atr14Arr[i],
      rvol20,
      prior20High,
      prior10High,
    };
  });

  return { bars, marketSessionDates, seamMeta };
}

function computeBasisMetrics(
  signalBasis: BacktestSignalBasis,
  trades: ReadonlyArray<BacktestTrade>,
  finalEquityFactor: number,
  maxDrawdownPct: number
): BacktestBasisMetrics {
  const closed = trades.filter((t) => t.outcome !== 'OPEN');
  const openTrades = trades.length - closed.length;
  const winTrades = closed.filter((t) => t.realizedR > 0);
  const lossTrades = closed.filter((t) => t.realizedR <= 0);

  const avg = (arr: number[]): number | null =>
    arr.length > 0 ? arr.reduce((a, b) => a + b, 0) / arr.length : null;

  const winRatePct = closed.length > 0 ? (winTrades.length / closed.length) * 100 : null;
  const avgWinPct = avg(winTrades.map((t) => t.returnPct));
  const avgLossPct = avg(lossTrades.map((t) => t.returnPct));
  const avgWinR = avg(winTrades.map((t) => t.realizedR));
  const avgLossR = avg(lossTrades.map((t) => t.realizedR));

  const avgRiskRewardRatio =
    avgWinR !== null && avgLossR !== null && avgLossR < 0
      ? Number((avgWinR / Math.abs(avgLossR)).toFixed(2))
      : avgWinR !== null && lossTrades.length === 0 && closed.length > 0
        ? Number(avgWinR.toFixed(2))
        : null;

  const expectancyR = avg(closed.map((t) => t.realizedR));
  const grossWinR = winTrades.reduce((s, t) => s + t.realizedR, 0);
  const grossLossR = Math.abs(lossTrades.reduce((s, t) => s + t.realizedR, 0));
  const profitFactor =
    closed.length === 0
      ? null
      : grossLossR > 0
        ? Number((grossWinR / grossLossR).toFixed(2))
        : grossWinR > 0
          ? 9.99
          : 0;

  return {
    signalBasis,
    totalSignals: trades.length,
    closedTrades: closed.length,
    openTrades,
    wins: winTrades.length,
    losses: lossTrades.length,
    winRatePct: winRatePct !== null ? Number(winRatePct.toFixed(1)) : null,
    avgWinPct: avgWinPct !== null ? Number(avgWinPct.toFixed(2)) : null,
    avgLossPct: avgLossPct !== null ? Number(avgLossPct.toFixed(2)) : null,
    avgWinR: avgWinR !== null ? Number(avgWinR.toFixed(2)) : null,
    avgLossR: avgLossR !== null ? Number(avgLossR.toFixed(2)) : null,
    avgRiskRewardRatio,
    expectancyR: expectancyR !== null ? Number(expectancyR.toFixed(2)) : null,
    profitFactor,
    compoundedReturnPct:
      closed.length > 0 ? Number(((finalEquityFactor - 1) * 100).toFixed(2)) : null,
    maxDrawdownPct: closed.length > 0 ? Number(maxDrawdownPct.toFixed(2)) : null,
    avgHoldDays:
      closed.length > 0
        ? Number((closed.reduce((s, t) => s + t.barsHeld, 0) / closed.length).toFixed(1))
        : null,
    ipoShortWindowSignals: trades.filter((t) => t.isIpoShortWindow === true).length,
  };
}

function emptyBasisMetrics(signalBasis: BacktestSignalBasis): BacktestBasisMetrics {
  return {
    signalBasis,
    totalSignals: 0,
    closedTrades: 0,
    openTrades: 0,
    wins: 0,
    losses: 0,
    winRatePct: null,
    avgWinPct: null,
    avgLossPct: null,
    avgWinR: null,
    avgLossR: null,
    avgRiskRewardRatio: null,
    expectancyR: null,
    profitFactor: null,
    compoundedReturnPct: null,
    maxDrawdownPct: null,
    avgHoldDays: null,
    ipoShortWindowSignals: 0,
  };
}

function simulateTrades(
  bars: ReadonlyArray<BacktestEvaluatedBar>,
  evalCutoffMs: number,
  loggedSignalsByDate: ReadonlySet<string>,
  opts: {
    holdDays: number;
    targetR: number;
    stopMode: BacktestStopMode;
    signalScope: BacktestSignalScope;
  },
  basisFilter: 'ALL' | BacktestSignalBasis
): {
  trades: BacktestTrade[];
  equityFactor: number;
  maxDrawdownPct: number;
} {
  const trades: BacktestTrade[] = [];
  let nextAllowedSignalIdx = 0;
  let equityFactor = 1.0;
  let peakEquity = 1.0;
  let maxDrawdownPct = 0;
  let cumR = 0;

  for (let i = 20; i < bars.length - 1; i++) {
    if (i < nextAllowedSignalIdx) continue;
    const b = bars[i];
    if (Date.parse(`${b.date}T00:00:00Z`) < evalCutoffMs) continue;

    const ema21 = b.ema21;
    const rvol = b.rvol20;
    const prior20High = b.prior20High;
    const prior10High = b.prior10High;
    if (ema21 === null || rvol === null || prior20High === null || prior10High === null) continue;

    const prevClose = bars[i - 1].close;
    const dayChangePct = prevClose > 0 ? ((b.close - prevClose) / prevClose) * 100 : 0;
    const range = Math.max(b.high - b.low, 0.0001);
    const clv = (b.close - b.low) / range;

    const hasUnknownOrConflictSeries =
      b.isNseBhavcopy && isUnknownOrConflictingSeries(b.series);
    const hasVerifiedDeliv =
      b.isNseBhavcopy &&
      b.delivPer !== null &&
      b.series !== null &&
      !hasUnknownOrConflictSeries;
    const isDelivAB =
      b.deliveryCategory !== 'UNVERIFIED_6M' &&
      isDeliveryAB(b.deliveryCategory) &&
      b.consecutiveDeliveryABStreak >= 5;
    const isLoggedSignal = loggedSignalsByDate.has(b.date);

    let signalBasis: BacktestSignalBasis | null = null;

    if (hasVerifiedDeliv) {
      // NSE Bhavcopy covered session: require verified Delivery A/B qualification + trend + RVOL breakout
      const breakoutTrigger =
        b.close > ema21 &&
        rvol >= 1.4 &&
        (b.close >= prior20High * 0.995 ||
          (b.close >= prior10High * 0.995 && dayChangePct >= 0.8) ||
          isLoggedSignal);
      if (isDelivAB && breakoutTrigger) {
        signalBasis = 'VERIFIED_DELIV_AB';
      }
    } else if (!hasUnknownOrConflictSeries && opts.signalScope === 'ALL_6M') {
      // Non-Bhavcopy / missing-delivery session: strict OHLCV proxy breakout (never labeled verified delivery)
      const proxyBreakout =
        b.close > ema21 &&
        rvol >= 1.5 &&
        b.close > prior20High &&
        dayChangePct >= 1.0 &&
        clv >= 0.55;
      if (proxyBreakout) {
        signalBasis = 'OHLCV_6M_PROXY';
      }
    }

    if (!signalBasis) continue;
    if (opts.signalScope === 'DELIV_AB_ONLY' && signalBasis !== 'VERIFIED_DELIV_AB') continue;
    if (basisFilter !== 'ALL' && signalBasis !== basisFilter) continue;

    // Enter at next session Open (lookahead-free)
    const entryIdx = i + 1;
    const entryBar = bars[entryIdx];
    const entryPrice = entryBar.open > 0 ? entryBar.open : b.close;

    let stopLoss: number;
    if (opts.stopMode === 'PCT_5') {
      stopLoss = entryPrice * 0.95;
    } else if (opts.stopMode === 'PCT_7') {
      stopLoss = entryPrice * 0.93;
    } else {
      const atr = b.atr14 ?? entryPrice * 0.035;
      const rawStop = entryPrice - 1.5 * atr;
      const maxCapStop = entryPrice * 0.92; // V8 8% max stop guard
      stopLoss = Math.max(rawStop, maxCapStop);
    }

    const riskPerShare = Math.max(entryPrice - stopLoss, entryPrice * 0.01);
    const stopPct = (riskPerShare / entryPrice) * 100;
    const targetPrice = entryPrice + opts.targetR * riskPerShare;

    const maxEndIdx = Math.min(entryIdx + opts.holdDays - 1, bars.length - 1);
    let exitIdx = maxEndIdx;
    let exitPrice = bars[maxEndIdx].close;
    let outcome: BacktestTrade['outcome'] =
      maxEndIdx - entryIdx + 1 < opts.holdDays ? 'OPEN' : 'TIME_EXIT';
    let maxHigh = entryPrice;
    let minLow = entryPrice;

    for (let j = entryIdx; j <= maxEndIdx; j++) {
      const bar = bars[j];
      if (bar.high > maxHigh) maxHigh = bar.high;
      if (bar.low < minLow) minLow = bar.low;

      // Conservative intraday check: stop hit takes precedence over target hit on same bar;
      // if session opens at or below stopLoss (gap-down), exit fills at bar.open instead of stopLoss.
      const hasGapDownStop = bar.open > 0 && bar.open <= stopLoss;
      if (hasGapDownStop || bar.low <= stopLoss) {
        exitIdx = j;
        exitPrice = bar.open > 0 && bar.open < stopLoss ? bar.open : stopLoss;
        outcome = 'STOP_HIT';
        break;
      }
      if (bar.high >= targetPrice) {
        exitIdx = j;
        exitPrice = targetPrice;
        outcome = 'TARGET_HIT';
        break;
      }
    }

    const rawReturnPct = ((exitPrice - entryPrice) / entryPrice) * 100;
    const returnPct = Number((rawReturnPct - 0.4).toFixed(2)); // 0.4% round-trip transaction cost
    const realizedR = Number(
      (((exitPrice - entryPrice) / riskPerShare) - 0.4 / (stopPct || 1)).toFixed(2)
    );
    const mfePct = ((maxHigh - entryPrice) / entryPrice) * 100;
    const maePct = ((minLow - entryPrice) / entryPrice) * 100;
    const barsHeld = exitIdx - entryIdx + 1;

    if (outcome !== 'OPEN') {
      equityFactor *= 1 + returnPct / 100;
      if (equityFactor > peakEquity) peakEquity = equityFactor;
      const dd = ((peakEquity - equityFactor) / peakEquity) * 100;
      if (dd > maxDrawdownPct) maxDrawdownPct = dd;
      cumR += realizedR;
    }

    const distFromEma21Pct = ema21 > 0 ? ((b.close - ema21) / ema21) * 100 : 0;
    const isOverextended = distFromEma21Pct > 12.0;

    let forward5dReturnPct: number | null = null;
    if (entryIdx + 5 < bars.length && bars[entryIdx + 5].close > 0) {
      forward5dReturnPct = Number(
        ((((bars[entryIdx + 5].close - entryPrice) / entryPrice) * 100) - 0.4).toFixed(2)
      );
    }
    let forward10dReturnPct: number | null = null;
    if (entryIdx + 10 < bars.length && bars[entryIdx + 10].close > 0) {
      forward10dReturnPct = Number(
        ((((bars[entryIdx + 10].close - entryPrice) / entryPrice) * 100) - 0.4).toFixed(2)
      );
    }

    const diagnosticTags: string[] = [];
    if (returnPct < 0 || outcome === 'STOP_HIT') {
      if (isOverextended) {
        diagnosticTags.push('OVEREXTENDED_ENTRY');
      }
      if (rvol < 1.5) {
        diagnosticTags.push('LOW_RVOL_NO_BREAKOUT');
      }
      if (signalBasis === 'OHLCV_6M_PROXY') {
        diagnosticTags.push('PROXY_WITHOUT_DELIV_AB');
      }
      if (outcome === 'STOP_HIT') {
        diagnosticTags.push('STOP_LOSS_HIT');
      }
    }

    trades.push({
      id: trades.length + 1,
      signalDate: b.date,
      entryDate: entryBar.date,
      exitDate: bars[exitIdx].date,
      signalBasis,
      series: b.series,
      isT2tSeries: b.isT2tSeries,
      deliveryCategory:
        signalBasis === 'VERIFIED_DELIV_AB' ? b.deliveryCategory : 'UNVERIFIED_6M',
      isIpoShortWindow:
        signalBasis === 'VERIFIED_DELIV_AB' ? b.isIpoShortWindow : false,
      delivPer: signalBasis === 'VERIFIED_DELIV_AB' ? b.delivPer : null,
      rvol: Number(rvol.toFixed(2)),
      entryPrice: Number(entryPrice.toFixed(2)),
      stopLoss: Number(stopLoss.toFixed(2)),
      targetPrice: Number(targetPrice.toFixed(2)),
      exitPrice: Number(exitPrice.toFixed(2)),
      stopPct: Number(stopPct.toFixed(2)),
      outcome,
      returnPct: Number(returnPct.toFixed(2)),
      realizedR: Number(realizedR.toFixed(2)),
      mfePct: Number(mfePct.toFixed(2)),
      maePct: Number(maePct.toFixed(2)),
      barsHeld,
      cumReturnPct: Number(((equityFactor - 1) * 100).toFixed(2)),
      cumR: Number(cumR.toFixed(2)),
      forward5dReturnPct,
      forward10dReturnPct,
      isOverextended,
      diagnosticTags,
    });

    // Enforce single active position per stock + 2-bar cooldown
    nextAllowedSignalIdx = exitIdx + 2;
  }

  return { trades, equityFactor, maxDrawdownPct };
}

/**
 * Pure deterministic historical backtest runner using unified NSE delivery validation,
 * calendar gap awareness, and separated performance reporting by `signalBasis`.
 */
export function runDeliveryBacktestSimulation(
  input: BacktestSimulationInput
): BacktestResult {
  const sym = input.symbol.trim().toUpperCase();
  const holdDays = Math.min(30, Math.max(3, Math.round(input.options?.holdDays ?? 10)));
  const targetR = Math.min(
    5,
    Math.max(1, Number((input.options?.targetR ?? 2).toFixed(1)))
  );
  const stopMode: BacktestStopMode =
    input.options?.stopMode === 'PCT_5' || input.options?.stopMode === 'PCT_7'
      ? input.options.stopMode
      : 'ATR_1_5';
  const signalScope: BacktestSignalScope =
    input.options?.signalScope === 'DELIV_AB_ONLY' ? 'DELIV_AB_ONLY' : 'ALL_6M';

  const { bars, seamMeta } = evaluateBacktestDeliveryTimeline({
    bhavHistory: input.bhavHistory,
    yahooBars: input.yahooBars,
    verifiedCorporateActions: input.verifiedCorporateActions,
    marketSessionDates: input.marketSessionDates,
    rootDir: input.rootDir,
    isIpo: input.isIpo,
  });

  const loggedSignalsByDate = new Set(
    (input.signals ?? [])
      .filter(
        (s) =>
          (s.deliveryCategory === 'A_AND_B' ||
            s.deliveryCategory === 'A_ONLY' ||
            s.deliveryCategory === 'B_ONLY') &&
          s.setupType === 'Breakout'
      )
      .map((s) => s.eodDate)
  );

  const latestDate = bars[bars.length - 1]?.date || input.latestDate || '';
  const evalCutoffMs = latestDate
    ? Date.parse(`${latestDate}T00:00:00Z`) - 183 * DAY_MS
    : 0;
  const evalBars = bars.filter(
    (b) => Date.parse(`${b.date}T00:00:00Z`) >= evalCutoffMs
  );
  const evalFromDate = evalBars[0]?.date || latestDate;
  const nseDeliverySessions = evalBars.filter(
    (b) => b.isNseBhavcopy && b.delivPer !== null
  ).length;
  const yahooEvalBars = evalBars.filter((b) => !b.isNseBhavcopy).length;

  const opts = { holdDays, targetR, stopMode, signalScope };

  const isQuarantined = seamMeta.hasUnadjustedSeamWarning;
  const emptySim = { trades: [], equityFactor: 1.0, maxDrawdownPct: 0 };

  const verifiedSim = isQuarantined
    ? emptySim
    : simulateTrades(bars, evalCutoffMs, loggedSignalsByDate, opts, 'VERIFIED_DELIV_AB');
  const verifiedMetrics = computeBasisMetrics(
    'VERIFIED_DELIV_AB',
    verifiedSim.trades,
    verifiedSim.equityFactor,
    verifiedSim.maxDrawdownPct
  );

  const proxySim =
    !isQuarantined && signalScope === 'ALL_6M'
      ? simulateTrades(bars, evalCutoffMs, loggedSignalsByDate, opts, 'OHLCV_6M_PROXY')
      : null;
  const proxyMetrics = proxySim
    ? computeBasisMetrics(
        'OHLCV_6M_PROXY',
        proxySim.trades,
        proxySim.equityFactor,
        proxySim.maxDrawdownPct
      )
    : emptyBasisMetrics('OHLCV_6M_PROXY');

  const combinedSim = isQuarantined
    ? emptySim
    : signalScope === 'DELIV_AB_ONLY'
      ? verifiedSim
      : simulateTrades(bars, evalCutoffMs, loggedSignalsByDate, opts, 'ALL');
  const combinedBasisMetrics = computeBasisMetrics(
    signalScope === 'DELIV_AB_ONLY' ? 'VERIFIED_DELIV_AB' : 'OHLCV_6M_PROXY',
    combinedSim.trades,
    combinedSim.equityFactor,
    combinedSim.maxDrawdownPct
  );

  const tradesWith5d = combinedSim.trades.filter(
    (t) => t.forward5dReturnPct !== null && t.forward5dReturnPct !== undefined
  );
  const wins5d = tradesWith5d.filter((t) => (t.forward5dReturnPct ?? 0) > 0).length;
  const horizon5d =
    tradesWith5d.length > 0
      ? {
          evaluatedCount: tradesWith5d.length,
          wins: wins5d,
          losses: tradesWith5d.length - wins5d,
          winRatePct: Number(((wins5d / tradesWith5d.length) * 100).toFixed(1)),
          avgReturnPct: Number(
            (
              tradesWith5d.reduce((s, t) => s + (t.forward5dReturnPct ?? 0), 0) /
              tradesWith5d.length
            ).toFixed(2)
          ),
        }
      : undefined;

  const tradesWith10d = combinedSim.trades.filter(
    (t) => t.forward10dReturnPct !== null && t.forward10dReturnPct !== undefined
  );
  const wins10d = tradesWith10d.filter((t) => (t.forward10dReturnPct ?? 0) > 0).length;
  const horizon10d =
    tradesWith10d.length > 0
      ? {
          evaluatedCount: tradesWith10d.length,
          wins: wins10d,
          losses: tradesWith10d.length - wins10d,
          winRatePct: Number(((wins10d / tradesWith10d.length) * 100).toFixed(1)),
          avgReturnPct: Number(
            (
              tradesWith10d.reduce((s, t) => s + (t.forward10dReturnPct ?? 0), 0) /
              tradesWith10d.length
            ).toFixed(2)
          ),
        }
      : undefined;

  const postMortemTagCounts: Record<string, number> = {};
  for (const t of combinedSim.trades) {
    if (t.diagnosticTags && t.diagnosticTags.length > 0) {
      for (const tag of t.diagnosticTags) {
        postMortemTagCounts[tag] = (postMortemTagCounts[tag] ?? 0) + 1;
      }
    }
  }

  const verifiedDelivSignals = combinedSim.trades.filter(
    (t) => t.signalBasis === 'VERIFIED_DELIV_AB'
  ).length;
  const proxySignals = combinedSim.trades.filter(
    (t) => t.signalBasis === 'OHLCV_6M_PROXY'
  ).length;

  const latestSeriesBar = [...bars].reverse().find((b) => Boolean(b.series));
  const seriesContext = describeSeriesDeliveryContext(latestSeriesBar?.series ?? null);
  const hasBhavBarSeries = Boolean(latestSeriesBar?.series);
  const baseSourceLabel =
    yahooEvalBars > 0 || (input.yahooBars?.length ?? 0) > 0
      ? `Yahoo 6M OHLCV (${evalBars.length}d) + NSE Bhavcopy Delivery (${nseDeliverySessions}d)`
      : `NSE Bhavcopy Cached (${nseDeliverySessions}d)`;
  const sourceLabel = isQuarantined
    ? `${baseSourceLabel} · WAIT / UNVERIFIED_DISCONTINUITY (Quarantined)`
    : seamMeta.adjustedCount > 0
      ? `${baseSourceLabel} · ${seamMeta.adjustedCount} Split/Bonus Seam Normalized`
      : baseSourceLabel;

  return {
    symbol: sym,
    params: {
      holdDays,
      targetR,
      stopMode,
      signalScope,
    },
    coverage: {
      fromDate: evalFromDate,
      toDate: latestDate,
      totalTradingSessions: evalBars.length,
      nseDeliverySessions,
      sourceLabel,
      series: hasBhavBarSeries ? seriesContext.series : null,
      isT2tSeries: seriesContext.isT2tSeries,
      settlementSeriesType: seriesContext.settlementSeriesType,
      t2tDeliveryNote: seriesContext.t2tDeliveryNote,
      corporateActionMeta: seamMeta,
    },
    metrics: {
      totalSignals: combinedBasisMetrics.totalSignals,
      closedTrades: combinedBasisMetrics.closedTrades,
      openTrades: combinedBasisMetrics.openTrades,
      wins: combinedBasisMetrics.wins,
      losses: combinedBasisMetrics.losses,
      winRatePct: combinedBasisMetrics.winRatePct,
      avgWinPct: combinedBasisMetrics.avgWinPct,
      avgLossPct: combinedBasisMetrics.avgLossPct,
      avgWinR: combinedBasisMetrics.avgWinR,
      avgLossR: combinedBasisMetrics.avgLossR,
      avgRiskRewardRatio: combinedBasisMetrics.avgRiskRewardRatio,
      expectancyR: combinedBasisMetrics.expectancyR,
      profitFactor: combinedBasisMetrics.profitFactor,
      compoundedReturnPct: combinedBasisMetrics.compoundedReturnPct,
      maxDrawdownPct: combinedBasisMetrics.maxDrawdownPct,
      avgHoldDays: combinedBasisMetrics.avgHoldDays,
      verifiedDelivSignals,
      proxySignals,
      ipoShortWindowSignals: combinedBasisMetrics.ipoShortWindowSignals,
      horizon5d,
      horizon10d,
      postMortemTagCounts,
    },
    metricsByBasis: {
      VERIFIED_DELIV_AB: verifiedMetrics,
      OHLCV_6M_PROXY: proxyMetrics,
    },
    trades: [...combinedSim.trades].reverse(),
  };
}

export async function runStockDeliveryBacktest(
  symbol: string,
  options?: BacktestSimulationOptions
): Promise<BacktestResult> {
  const ctx = nsePipeline.getBacktestContext(symbol);
  if (!ctx) {
    throw new Error(`Symbol ${symbol.toUpperCase()} not found in NSE Mainboard dataset.`);
  }

  const yahooBars = await fetchYahoo6mHistory(ctx.symbol);

  return runDeliveryBacktestSimulation({
    symbol: ctx.symbol,
    latestDate: ctx.latestDate,
    bhavHistory: ctx.history,
    yahooBars,
    signals: ctx.signals,
    marketSessionDates: ctx.marketSessionDates,
    rootDir: ctx.rootDir,
    isIpo: ctx.isIpoAtDate,
    options,
  });
}
