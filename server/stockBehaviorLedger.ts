import fs from 'node:fs';
import path from 'node:path';
import type { DailyBhavRow, SeriesQuarantineMetadata } from '../src/types/trading.ts';
import { atomicWriteJsonSync, readJsonSafe } from './filePersistence.ts';
import { calculateEmaSeries } from './technicalIndicators.ts';
import { detectUnadjustedDiscontinuityQuarantine } from './corporateActionSeam.ts';

export const STOCK_BEHAVIOR_LEDGER_PATH = path.join(
  process.cwd(),
  'data',
  'research',
  'stock_behavior_ledger.json'
);

export const SPIKE_CASEBOOK_PATH = path.join(
  process.cwd(),
  'data',
  'research',
  'spike_casebook.json'
);

export const DEFAULT_LEDGER_MAX_ENTRIES = 300;
export const DEFAULT_LEDGER_MAX_AGE_DAYS = 45;

export const AVWAP_PROXY_LABEL = 'EOD_TYPICAL_PRICE_AVWAP_PROXY' as const;

export type SupportSampleFlag = 'LOW_SAMPLE' | 'OK';
export type AvwapSampleFlag = 'OK' | 'LOW_SAMPLE' | 'QUARANTINED';
export type AvwapRetestState =
  | 'ABOVE'
  | 'RETEST_RECLAIM'
  | 'BROKEN_BELOW'
  | 'UNAVAILABLE'
  | 'QUARANTINED';
export type AvwapAnchorKey = 'HIGH_RVOL_BRK_2BAR' | 'SWING_LOW20_2BAR';

export interface AvwapAnchorMetrics {
  anchorType: AvwapAnchorKey;
  anchorDate: string | null;
  avwap: number | null;
  distancePct: number | null;
  retestState: AvwapRetestState;
  barsSinceAnchor: number | null;
  holdConfirmed2Bar: boolean | null;
  sampleFlag: AvwapSampleFlag;
}

export interface AvwapProxyMetrics {
  proxyLabel: typeof AVWAP_PROXY_LABEL;
  asOfDate: string;
  closePrice: number | null;
  sampleFlag: AvwapSampleFlag;
  status: 'OK' | 'UNAVAILABLE' | 'QUARANTINED';
  anchors: {
    HIGH_RVOL_BRK_2BAR: AvwapAnchorMetrics;
    SWING_LOW20_2BAR: AvwapAnchorMetrics;
  };
  primaryAnchor: AvwapAnchorKey | null;
  primaryAvwap: number | null;
  primaryDistancePct: number | null;
  primaryRetestState: AvwapRetestState;
}

export interface SupportBehaviorMetrics {
  medianPullbackDepthPct: number | null;
  p75PullbackDepthPct: number | null;
  medianRecoverySessions: number | null;
  slFailureRatePct: number | null;
  fastSl1to2dSharePct: number | null;
  whipsawPos21SharePct: number | null;
  sampleSize: number;
  sampleFlag: SupportSampleFlag;
}

export interface StockBehaviorRecord {
  symbol: string;
  asOfDate: string;
  typicalPullbackDepthPct: number | null;
  recoverySessionsMedian: number | null;
  normalDeliveryBaselinePct: number | null;
  spikeDeliveryDeviationPct: number | null;
  mfeMaeHistory: {
    t1: { avgMfe: number | null; avgMae: number | null; sampleSize: number };
    t3: { avgMfe: number | null; avgMae: number | null; sampleSize: number };
    t5: { avgMfe: number | null; avgMae: number | null; sampleSize: number };
    t21: { avgMfe: number | null; avgMae: number | null; sampleSize: number };
  };
  slFailurePatternRate: number | null;
  supportBehavior: SupportBehaviorMetrics;
  avwapProxy?: AvwapProxyMetrics | null;
  lowSample: boolean;
  status?: 'OK' | 'QUARANTINED';
  quarantine?: SeriesQuarantineMetadata | null;
}

export interface SpikeCaseEntry {
  symbol: string;
  spikeDate: string;
  rvol: number | null;
  deliveryPct: number | null;
  sectorRank: string;
  catalystTag: string;
  preSpikeEmaStructure: string;
  forwardOutcome5dPct: number | null;
  maxAdverseExcursionPct: number | null;
  lowSample: boolean;
}

export interface LoadBehaviorLedgerOptions {
  ledgerPath?: string;
  maxEntries?: number;
  maxAgeDays?: number;
  forceRefresh?: boolean;
}

function round2(n: number): number {
  return Number(n.toFixed(2));
}

function finiteOrNull(n: unknown): number | null {
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
}

function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 1) return round2(sorted[0]);
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  const weight = idx - lo;
  return round2(sorted[lo] * (1 - weight) + sorted[hi] * weight);
}

function emptySupportBehavior(): SupportBehaviorMetrics {
  return {
    medianPullbackDepthPct: null,
    p75PullbackDepthPct: null,
    medianRecoverySessions: null,
    slFailureRatePct: null,
    fastSl1to2dSharePct: null,
    whipsawPos21SharePct: null,
    sampleSize: 0,
    sampleFlag: 'LOW_SAMPLE',
  };
}

function filterPitBars(
  history: ReadonlyArray<DailyBhavRow>,
  asOfDate: string
): DailyBhavRow[] {
  return history
    .filter(
      (b) =>
        b &&
        typeof b.date === 'string' &&
        b.date.length > 0 &&
        b.date <= asOfDate &&
        typeof b.close === 'number' &&
        Number.isFinite(b.close) &&
        b.close > 0
    )
    .sort((a, b) => a.date.localeCompare(b.date));
}

function finitePositiveOrNull(n: unknown): number | null {
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : null;
}

function emptyAvwapAnchor(
  anchorType: AvwapAnchorKey,
  state: 'UNAVAILABLE' | 'QUARANTINED'
): AvwapAnchorMetrics {
  return {
    anchorType,
    anchorDate: null,
    avwap: null,
    distancePct: null,
    retestState: state,
    barsSinceAnchor: null,
    holdConfirmed2Bar: null,
    sampleFlag: state === 'QUARANTINED' ? 'QUARANTINED' : 'LOW_SAMPLE',
  };
}

function emptyAvwapProxy(
  asOfDate: string,
  state: 'UNAVAILABLE' | 'QUARANTINED'
): AvwapProxyMetrics {
  return {
    proxyLabel: AVWAP_PROXY_LABEL,
    asOfDate,
    closePrice: null,
    sampleFlag: state === 'QUARANTINED' ? 'QUARANTINED' : 'LOW_SAMPLE',
    status: state,
    anchors: {
      HIGH_RVOL_BRK_2BAR: emptyAvwapAnchor('HIGH_RVOL_BRK_2BAR', state),
      SWING_LOW20_2BAR: emptyAvwapAnchor('SWING_LOW20_2BAR', state),
    },
    primaryAnchor: null,
    primaryAvwap: null,
    primaryDistancePct: null,
    primaryRetestState: state,
  };
}

/**
 * Computes cumulative EOD typical-price AVWAP ((H+L+C)/3 * volume) from anchorIdx to endIdx (inclusive).
 * Zero coercion: if any bar in [anchorIdx..endIdx] lacks finite positive OHLC or volume, returns null.
 */
function calcTypicalPriceAvwapRange(
  bars: ReadonlyArray<DailyBhavRow>,
  anchorIdx: number,
  endIdx: number
): number | null {
  if (anchorIdx < 0 || endIdx < anchorIdx || endIdx >= bars.length) return null;
  let sumPv = 0;
  let sumVol = 0;
  for (let i = anchorIdx; i <= endIdx; i++) {
    const b = bars[i];
    const h = finitePositiveOrNull(b.high);
    const l = finitePositiveOrNull(b.low);
    const c = finitePositiveOrNull(b.close);
    const v = finitePositiveOrNull(b.volume);
    if (h === null || l === null || c === null || v === null) {
      return null;
    }
    const tp = (h + l + c) / 3;
    sumPv += tp * v;
    sumVol += v;
  }
  if (!Number.isFinite(sumVol) || sumVol <= 0 || !Number.isFinite(sumPv)) return null;
  return round2(sumPv / sumVol);
}

function evaluateAvwapAnchorAtLatest(
  bars: ReadonlyArray<DailyBhavRow>,
  anchorType: AvwapAnchorKey,
  anchorIdx: number,
  sampleFlag: AvwapSampleFlag
): AvwapAnchorMetrics {
  const lastIdx = bars.length - 1;
  if (anchorIdx < 0 || anchorIdx > lastIdx) {
    return emptyAvwapAnchor(anchorType, 'UNAVAILABLE');
  }

  const anchorDate = bars[anchorIdx].date;
  const avwapCurr = calcTypicalPriceAvwapRange(bars, anchorIdx, lastIdx);
  const curr = bars[lastIdx];
  const currClose = finitePositiveOrNull(curr.close);
  const currOpen = finitePositiveOrNull(curr.open);
  const currLow = finitePositiveOrNull(curr.low);

  if (avwapCurr === null || currClose === null) {
    return {
      anchorType,
      anchorDate,
      avwap: null,
      distancePct: null,
      retestState: 'UNAVAILABLE',
      barsSinceAnchor: lastIdx - anchorIdx,
      holdConfirmed2Bar: null,
      sampleFlag: 'LOW_SAMPLE',
    };
  }

  const distancePct = round2(((currClose - avwapCurr) / avwapCurr) * 100);
  const barsSinceAnchor = lastIdx - anchorIdx;

  if (currClose < avwapCurr) {
    return {
      anchorType,
      anchorDate,
      avwap: avwapCurr,
      distancePct,
      retestState: 'BROKEN_BELOW',
      barsSinceAnchor,
      holdConfirmed2Bar: false,
      sampleFlag,
    };
  }

  // Require 2-bar hold above AVWAP before emitting RETEST_RECLAIM
  let holdConfirmed2Bar = false;
  let isRetestReclaim = false;
  if (lastIdx - 1 >= anchorIdx) {
    const prev = bars[lastIdx - 1];
    const avwapPrev = calcTypicalPriceAvwapRange(bars, anchorIdx, lastIdx - 1);
    const prevClose = finitePositiveOrNull(prev.close);
    const prevOpen = finitePositiveOrNull(prev.open);
    const prevLow = finitePositiveOrNull(prev.low);

    if (avwapPrev !== null && prevClose !== null) {
      const twoBarHoldAbove = prevClose > avwapPrev && currClose > avwapCurr;
      holdConfirmed2Bar = twoBarHoldAbove;

      const prevBarRetested =
        prevOpen !== null &&
        prevLow !== null &&
        prevLow <= avwapPrev * 1.015 &&
        prevClose > avwapPrev &&
        prevClose > prevOpen;

      const currBarRetested =
        currOpen !== null &&
        currLow !== null &&
        currLow <= avwapCurr * 1.015 &&
        currClose > avwapCurr &&
        currClose > currOpen;

      isRetestReclaim = twoBarHoldAbove && (prevBarRetested || currBarRetested);
    }
  }

  return {
    anchorType,
    anchorDate,
    avwap: avwapCurr,
    distancePct,
    retestState: isRetestReclaim ? 'RETEST_RECLAIM' : 'ABOVE',
    barsSinceAnchor,
    holdConfirmed2Bar,
    sampleFlag,
  };
}

/**
 * Computes strictly point-in-time (bars <= asOfDate), quarantine-safe EOD typical-price
 * AVWAP proxy metrics for HIGH_RVOL_BRK_2BAR and SWING_LOW20_2BAR anchors.
 * Explicitly labeled "EOD_TYPICAL_PRICE_AVWAP_PROXY" (not tick/intraday VWAP).
 * Zero coercion: missing volume/OHLC yields null / UNAVAILABLE.
 */
export function computeAvwapProxyMetrics(
  history: ReadonlyArray<DailyBhavRow>,
  asOfDate: string,
  options?: { quarantined?: boolean }
): AvwapProxyMetrics {
  const bars = filterPitBars(history, asOfDate);
  if (options?.quarantined || detectUnadjustedDiscontinuityQuarantine(bars, asOfDate) !== null) {
    return emptyAvwapProxy(asOfDate, 'QUARANTINED');
  }
  if (bars.length < 2) {
    return emptyAvwapProxy(asOfDate, 'UNAVAILABLE');
  }

  const lastIdx = bars.length - 1;
  const closePrice = finitePositiveOrNull(bars[lastIdx].close);
  const swingSampleFlag: AvwapSampleFlag = bars.length >= 21 ? 'OK' : 'LOW_SAMPLE';

  // 1. SWING_LOW20_2BAR: lowest low bar in prior 20 bars (excluding current bar)
  const swingStart = Math.max(0, lastIdx - 20);
  let swingLowIdx = -1;
  let lowestLow = Infinity;
  for (let i = swingStart; i < lastIdx; i++) {
    const low = finitePositiveOrNull(bars[i].low);
    if (low !== null && low < lowestLow) {
      lowestLow = low;
      swingLowIdx = i;
    }
  }
  const swingLowAnchor =
    swingLowIdx >= 0
      ? evaluateAvwapAnchorAtLatest(bars, 'SWING_LOW20_2BAR', swingLowIdx, swingSampleFlag)
      : emptyAvwapAnchor('SWING_LOW20_2BAR', 'UNAVAILABLE');

  // 2. HIGH_RVOL_BRK_2BAR: most recent bar with RVOL >= 2.0 and close > open
  // Prefer bars <= lastIdx - 1 so 2-bar hold can be evaluated; fallback to lastIdx if only today broke out.
  let highRvolIdx = -1;
  const findBreakoutIdx = (upperInclusive: number): number => {
    for (let i = upperInclusive; i >= 20; i--) {
      const b = bars[i];
      const v = finitePositiveOrNull(b.volume);
      const o = finitePositiveOrNull(b.open);
      const c = finitePositiveOrNull(b.close);
      if (v === null || o === null || c === null || c <= o) continue;
      let volSum = 0;
      let volCount = 0;
      for (let j = i - 20; j < i; j++) {
        const pv = finitePositiveOrNull(bars[j].volume);
        if (pv !== null) {
          volSum += pv;
          volCount++;
        }
      }
      if (volCount < 15) continue;
      const avgVol = volSum / volCount;
      if (avgVol > 0 && v / avgVol >= 2.0) {
        return i;
      }
    }
    return -1;
  };
  highRvolIdx = findBreakoutIdx(lastIdx - 1);
  if (highRvolIdx < 0) {
    highRvolIdx = findBreakoutIdx(lastIdx);
  }
  const rvolSampleFlag: AvwapSampleFlag = bars.length >= 21 ? 'OK' : 'LOW_SAMPLE';
  const highRvolAnchor =
    highRvolIdx >= 0
      ? evaluateAvwapAnchorAtLatest(bars, 'HIGH_RVOL_BRK_2BAR', highRvolIdx, rvolSampleFlag)
      : emptyAvwapAnchor('HIGH_RVOL_BRK_2BAR', 'UNAVAILABLE');

  const hasHighRvol = highRvolAnchor.avwap !== null;
  const hasSwingLow = swingLowAnchor.avwap !== null;
  const primaryAnchor: AvwapAnchorKey | null = hasHighRvol
    ? 'HIGH_RVOL_BRK_2BAR'
    : hasSwingLow
      ? 'SWING_LOW20_2BAR'
      : null;
  const primary =
    primaryAnchor === 'HIGH_RVOL_BRK_2BAR'
      ? highRvolAnchor
      : primaryAnchor === 'SWING_LOW20_2BAR'
        ? swingLowAnchor
        : null;

  const overallSampleFlag: AvwapSampleFlag =
    primary === null
      ? 'LOW_SAMPLE'
      : primary.sampleFlag;

  return {
    proxyLabel: AVWAP_PROXY_LABEL,
    asOfDate,
    closePrice,
    sampleFlag: overallSampleFlag,
    status: primary === null ? 'UNAVAILABLE' : 'OK',
    anchors: {
      HIGH_RVOL_BRK_2BAR: highRvolAnchor,
      SWING_LOW20_2BAR: swingLowAnchor,
    },
    primaryAnchor,
    primaryAvwap: primary?.avwap ?? null,
    primaryDistancePct: primary?.distancePct ?? null,
    primaryRetestState: primary?.retestState ?? 'UNAVAILABLE',
  };
}

export type AvwapResolutionSource =
  | 'LEDGER_OK'
  | 'IN_MEMORY_FALLBACK'
  | 'QUARANTINED'
  | 'UNAVAILABLE';

export interface ResolvedAvwapProxyResult {
  avwapProxy: AvwapProxyMetrics | null;
  avwapSource: AvwapResolutionSource;
  ledgerAsOfDate: string | null;
  staleLedgerBypassed: boolean;
  discontinuityQuarantined: boolean;
}

const ISO_DATE_STRICT_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Strictly read-only, zero-write AVWAP resolver reused by aiAdvisorAgent, shortlistDebatePass,
 * and FVG audit callers.
 *
 * Precedence (fail-closed):
 * 1. Missing/invalid asOfDate -> UNAVAILABLE (never leaks future bars).
 * 2. Explicit quarantine OR detectUnadjustedDiscontinuityQuarantine(bars <= asOfDate) -> QUARANTINED.
 * 3. Fresh ledger avwapProxy (ledgerRec.asOfDate === asOfDate && avwapProxy.asOfDate === asOfDate) -> LEDGER_OK (or QUARANTINED).
 * 4. Missing or stale ledger avwapProxy (e.g. 2026-12-18 snapshot on 2026-12-21 audit) ->
 *    in-memory computeAvwapProxyMetrics(history <= asOfDate) tagged IN_MEMORY_FALLBACK.
 * 5. Insufficient OHLCV evidence -> UNAVAILABLE (never coerces to 0).
 */
export function resolveAvwapProxyReadOnly(params: {
  ledgerRec?: StockBehaviorRecord | null;
  history?: ReadonlyArray<DailyBhavRow> | null;
  asOfDate: string | null | undefined;
  quarantined?: boolean;
}): ResolvedAvwapProxyResult {
  const rawAsOf = typeof params.asOfDate === 'string' ? params.asOfDate.trim() : '';
  const ledgerRec = params.ledgerRec ?? null;
  const ledgerAsOfDate =
    typeof ledgerRec?.asOfDate === 'string' && ledgerRec.asOfDate.trim()
      ? ledgerRec.asOfDate.trim()
      : null;

  if (!ISO_DATE_STRICT_RE.test(rawAsOf)) {
    return {
      avwapProxy: null,
      avwapSource: 'UNAVAILABLE',
      ledgerAsOfDate,
      staleLedgerBypassed: false,
      discontinuityQuarantined: false,
    };
  }

  const asOfDate = rawAsOf;
  const pitBars =
    Array.isArray(params.history) && params.history.length > 0
      ? filterPitBars(params.history, asOfDate)
      : [];

  const explicitQuarantine =
    params.quarantined === true || ledgerRec?.status === 'QUARANTINED';
  const discontinuityQuarantined =
    pitBars.length > 0
      ? detectUnadjustedDiscontinuityQuarantine(pitBars, asOfDate) !== null
      : false;

  if (explicitQuarantine || discontinuityQuarantined) {
    return {
      avwapProxy: emptyAvwapProxy(asOfDate, 'QUARANTINED'),
      avwapSource: 'QUARANTINED',
      ledgerAsOfDate,
      staleLedgerBypassed: false,
      discontinuityQuarantined,
    };
  }

  const ledgerAvwap = ledgerRec?.avwapProxy ?? null;
  const ledgerFresh =
    Boolean(ledgerAvwap) &&
    ledgerAsOfDate === asOfDate &&
    ledgerAvwap?.asOfDate === asOfDate;

  if (ledgerFresh && ledgerAvwap) {
    if (ledgerAvwap.status === 'QUARANTINED' || ledgerAvwap.primaryRetestState === 'QUARANTINED') {
      return {
        avwapProxy: ledgerAvwap,
        avwapSource: 'QUARANTINED',
        ledgerAsOfDate,
        staleLedgerBypassed: false,
        discontinuityQuarantined: false,
      };
    }
    if (ledgerAvwap.status === 'OK') {
      return {
        avwapProxy: ledgerAvwap,
        avwapSource: 'LEDGER_OK',
        ledgerAsOfDate,
        staleLedgerBypassed: false,
        discontinuityQuarantined: false,
      };
    }
  }

  const staleLedgerBypassed = Boolean(
    ledgerRec && ledgerAsOfDate !== null && ledgerAsOfDate !== asOfDate
  );

  if (pitBars.length >= 2) {
    const computed = computeAvwapProxyMetrics(pitBars, asOfDate, { quarantined: false });
    if (computed.status === 'QUARANTINED') {
      return {
        avwapProxy: computed,
        avwapSource: 'QUARANTINED',
        ledgerAsOfDate,
        staleLedgerBypassed,
        discontinuityQuarantined: true,
      };
    }
    if (computed.status === 'OK') {
      return {
        avwapProxy: computed,
        avwapSource: 'IN_MEMORY_FALLBACK',
        ledgerAsOfDate,
        staleLedgerBypassed,
        discontinuityQuarantined: false,
      };
    }
    return {
      avwapProxy: computed,
      avwapSource: 'UNAVAILABLE',
      ledgerAsOfDate,
      staleLedgerBypassed,
      discontinuityQuarantined: false,
    };
  }

  return {
    avwapProxy: null,
    avwapSource: 'UNAVAILABLE',
    ledgerAsOfDate,
    staleLedgerBypassed,
    discontinuityQuarantined: false,
  };
}

/**
 * Computes strictly point-in-time (bars <= asOfDate) support-buy behavior metrics
 * (EMA44 / EMA200 / prior 20-bar swing-support pullback + bullish reclaim).
 * Missing/undefined ratios remain strictly null (never coerced to 0).
 */
export function computeSupportBehaviorMetrics(
  history: ReadonlyArray<DailyBhavRow>,
  asOfDate: string
): SupportBehaviorMetrics {
  const bars = filterPitBars(history, asOfDate);
  if (bars.length < 46) {
    return emptySupportBehavior();
  }

  const closes = bars.map((b) => b.close as number);
  const ema44Series = calculateEmaSeries(closes, 44);
  const ema200Series =
    bars.length >= 200 ? calculateEmaSeries(closes, 200) : new Array<number | null>(bars.length).fill(null);

  const pullbackDepths: number[] = [];
  const recoverySessions: number[] = [];
  let sampleSize = 0;
  let slHits = 0;
  let targetHits = 0;
  let fastSl1to2d = 0;
  let maturedSlHits = 0;
  let whipsawPos21 = 0;
  let lastTriggerIdx = -999;

  for (let i = 45; i < bars.length; i++) {
    if (i - lastTriggerIdx < 10) continue;

    const bar = bars[i];
    const prev = bars[i - 1];
    const open = finiteOrNull(bar.open);
    const high = finiteOrNull(bar.high) ?? (bar.close as number);
    const low = finiteOrNull(bar.low);
    const prevLow = finiteOrNull(prev.low);
    const close = bar.close as number;
    const prevClose = prev.close as number;

    if (open === null || low === null || prevLow === null || !Number.isFinite(high)) continue;

    const bullishReclaim = close > open && close > prevClose;
    if (!bullishReclaim) continue;

    const ema44 = ema44Series[i];
    const ema44Prev = ema44Series[i - 1];
    const ema44Prev5 = ema44Series[i - 5];
    const ema200 = ema200Series[i];
    const ema200Prev = ema200Series[i - 1];

    let priorHigh20 = -Infinity;
    let priorLow20 = Infinity;
    const winStart = Math.max(0, i - 20);
    for (let j = winStart; j < i; j++) {
      const bjHigh = finiteOrNull(bars[j].high) ?? (bars[j].close as number);
      const bjLow = finiteOrNull(bars[j].low) ?? (bars[j].close as number);
      if (bjHigh > priorHigh20) priorHigh20 = bjHigh;
      if (bjLow < priorLow20) priorLow20 = bjLow;
    }

    const hitEma44 =
      ema44 !== null &&
      ema44Prev5 !== null &&
      ema44 >= ema44Prev5 * 0.99 &&
      (low <= ema44 * 1.015 || prevLow <= (ema44Prev ?? ema44) * 1.015) &&
      close > ema44 &&
      close <= ema44 * 1.05;

    const hitEma200 =
      ema200 !== null &&
      (low <= ema200 * 1.015 || prevLow <= (ema200Prev ?? ema200) * 1.015) &&
      close > ema200 &&
      close <= ema200 * 1.05;

    const hitSwing20 =
      Number.isFinite(priorLow20) &&
      priorLow20 > 0 &&
      low <= priorLow20 * 1.02 &&
      low >= priorLow20 * 0.96 &&
      close > priorLow20 &&
      close <= priorLow20 * 1.06;

    if (!hitEma44 && !hitEma200 && !hitSwing20) continue;

    const entry = close;
    const swingLow = Math.min(low, prevLow);
    const stopLoss = swingLow * 0.99;
    const risk = entry - stopLoss;
    const stopDistPct = (risk / entry) * 100;
    if (!Number.isFinite(risk) || risk <= 0 || stopDistPct < 0.5 || stopDistPct > 12) continue;

    lastTriggerIdx = i;
    sampleSize++;

    if (Number.isFinite(priorHigh20) && priorHigh20 > 0) {
      const depthPct = ((swingLow - priorHigh20) / priorHigh20) * 100;
      if (Number.isFinite(depthPct) && depthPct <= 0) {
        pullbackDepths.push(depthPct);
      }
      for (let j = i + 1; j <= Math.min(bars.length - 1, i + 21); j++) {
        if ((bars[j].close as number) >= priorHigh20 * 0.99) {
          recoverySessions.push(j - i);
          break;
        }
      }
    }

    const t1 = entry + 2 * risk;
    const t2 = entry + 3 * risk;
    const fwdEnd = Math.min(bars.length - 1, i + 21);
    let outcome: 'SL_HIT' | 'T1_HIT' | 'T2_HIT' | 'OPEN' = 'OPEN';
    let daysToSl: number | null = null;
    let sawT1 = false;

    for (let j = i + 1; j <= fwdEnd; j++) {
      const fb = bars[j];
      const fbLow = finiteOrNull(fb.low) ?? (fb.close as number);
      const fbHigh = finiteOrNull(fb.high) ?? (fb.close as number);
      if (fbLow <= stopLoss) {
        if (sawT1) {
          outcome = 'T1_HIT';
        } else {
          outcome = 'SL_HIT';
          daysToSl = j - i;
        }
        break;
      }
      if (fbHigh >= t2) {
        outcome = 'T2_HIT';
        break;
      }
      if (fbHigh >= t1 && !sawT1) {
        sawT1 = true;
        outcome = 'T1_HIT';
      }
    }

    if (outcome === 'SL_HIT') {
      slHits++;
      if (daysToSl !== null && daysToSl <= 2) {
        fastSl1to2d++;
      }
      if (i + 21 < bars.length) {
        maturedSlHits++;
        const close21 = bars[i + 21].close as number;
        if (close21 > entry) {
          whipsawPos21++;
        }
      }
    } else if (outcome === 'T1_HIT' || outcome === 'T2_HIT') {
      targetHits++;
    }
  }

  // Pullback depths are negative percentages (e.g. -4.5%, -8.2%).
  // Sort by magnitude so p75 represents the deeper (worse) 75th-percentile pullback.
  const absDepths = pullbackDepths.map((d) => Math.abs(d));
  const medAbs = percentile(absDepths, 0.5);
  const p75Abs = percentile(absDepths, 0.75);
  const medianPullbackDepthPct = medAbs !== null ? round2(-medAbs) : null;
  const p75PullbackDepthPct = p75Abs !== null ? round2(-p75Abs) : null;
  const medianRecoverySessions = percentile(recoverySessions, 0.5);

  const resolved = slHits + targetHits;
  const slFailureRatePct = resolved > 0 ? round2((slHits / resolved) * 100) : null;
  const fastSl1to2dSharePct = slHits > 0 ? round2((fastSl1to2d / slHits) * 100) : null;
  const whipsawPos21SharePct = maturedSlHits > 0 ? round2((whipsawPos21 / maturedSlHits) * 100) : null;

  return {
    medianPullbackDepthPct,
    p75PullbackDepthPct,
    medianRecoverySessions,
    slFailureRatePct,
    fastSl1to2dSharePct,
    whipsawPos21SharePct,
    sampleSize,
    sampleFlag: sampleSize < 5 ? 'LOW_SAMPLE' : 'OK',
  };
}

export function computeStockBehaviorLedgerRecord(
  symbol: string,
  history: ReadonlyArray<DailyBhavRow>,
  asOfDate: string
): StockBehaviorRecord {
  const sym = symbol.trim().toUpperCase();
  const bars = filterPitBars(history, asOfDate);
  const quarantine = detectUnadjustedDiscontinuityQuarantine(bars, asOfDate);

  if (quarantine !== null) {
    return {
      symbol: sym,
      asOfDate,
      typicalPullbackDepthPct: null,
      recoverySessionsMedian: null,
      normalDeliveryBaselinePct: null,
      spikeDeliveryDeviationPct: null,
      mfeMaeHistory: {
        t1: { avgMfe: null, avgMae: null, sampleSize: 0 },
        t3: { avgMfe: null, avgMae: null, sampleSize: 0 },
        t5: { avgMfe: null, avgMae: null, sampleSize: 0 },
        t21: { avgMfe: null, avgMae: null, sampleSize: 0 },
      },
      slFailurePatternRate: null,
      supportBehavior: emptySupportBehavior(),
      avwapProxy: emptyAvwapProxy(asOfDate, 'QUARANTINED'),
      lowSample: true,
      status: 'QUARANTINED',
      quarantine,
    };
  }

  if (bars.length < 25) {
    return {
      symbol: sym,
      asOfDate,
      typicalPullbackDepthPct: null,
      recoverySessionsMedian: null,
      normalDeliveryBaselinePct: null,
      spikeDeliveryDeviationPct: null,
      mfeMaeHistory: {
        t1: { avgMfe: null, avgMae: null, sampleSize: 0 },
        t3: { avgMfe: null, avgMae: null, sampleSize: 0 },
        t5: { avgMfe: null, avgMae: null, sampleSize: 0 },
        t21: { avgMfe: null, avgMae: null, sampleSize: 0 },
      },
      slFailurePatternRate: null,
      supportBehavior: emptySupportBehavior(),
      avwapProxy: computeAvwapProxyMetrics(bars, asOfDate),
      lowSample: true,
    };
  }

  const delivs = bars.map((b) => finiteOrNull(b.delivPer)).filter((d): d is number => d !== null);
  const normalDeliveryBaselinePct =
    delivs.length >= 10 ? round2(delivs.reduce((a, b) => a + b, 0) / delivs.length) : null;

  const maxDeliv = delivs.length > 0 ? Math.max(...delivs) : null;
  const spikeDeliveryDeviationPct =
    normalDeliveryBaselinePct !== null && maxDeliv !== null
      ? round2(maxDeliv - normalDeliveryBaselinePct)
      : null;

  const pullbacks: number[] = [];
  const recoveries: number[] = [];
  const mfe1: number[] = [];
  const mae1: number[] = [];
  const mfe3: number[] = [];
  const mae3: number[] = [];
  const mfe5: number[] = [];
  const mae5: number[] = [];
  const mfe21: number[] = [];
  const mae21: number[] = [];
  let slHits = 0;
  let slTriggers = 0;

  for (let i = 20; i < bars.length - 21; i++) {
    const entryBar = bars[i];
    const entryClose = entryBar.close as number;
    const priorHigh = Math.max(...bars.slice(i - 20, i).map((b) => b.high ?? (b.close as number)));
    const drawdown = ((entryClose - priorHigh) / priorHigh) * 100;
    if (drawdown < -2.0) {
      pullbacks.push(drawdown);
      let recoveredIdx = -1;
      for (let j = i + 1; j < Math.min(bars.length, i + 15); j++) {
        if ((bars[j].close as number) >= priorHigh * 0.99) {
          recoveredIdx = j - i;
          break;
        }
      }
      if (recoveredIdx > 0) recoveries.push(recoveredIdx);
    }

    const stopLevel = entryClose * 0.96;
    let hitSl = false;
    for (let j = i + 1; j <= Math.min(bars.length - 1, i + 10); j++) {
      if ((bars[j].low ?? (bars[j].close as number)) <= stopLevel) {
        hitSl = true;
        break;
      }
    }
    slTriggers++;
    if (hitSl) slHits++;

    const future = bars.slice(i + 1, i + 22);
    if (future.length >= 1) {
      const closes = future.map((f) => f.close as number);
      const highs = future.map((f) => f.high ?? (f.close as number));
      const lows = future.map((f) => f.low ?? (f.close as number));

      const calcMfeMae = (horizon: number) => {
        const subH = closes.slice(0, horizon);
        const subHi = highs.slice(0, horizon);
        const subLo = lows.slice(0, horizon);
        if (subH.length === 0) return null;
        const maxP = Math.max(...subHi);
        const minP = Math.min(...subLo);
        const mfe = ((maxP - entryClose) / entryClose) * 100;
        const mae = ((minP - entryClose) / entryClose) * 100;
        return { mfe, mae };
      };

      const res1 = calcMfeMae(1);
      if (res1) { mfe1.push(res1.mfe); mae1.push(res1.mae); }
      const res3 = calcMfeMae(3);
      if (res3) { mfe3.push(res3.mfe); mae3.push(res3.mae); }
      const res5 = calcMfeMae(5);
      if (res5) { mfe5.push(res5.mfe); mae5.push(res5.mae); }
      const res21 = calcMfeMae(21);
      if (res21) { mfe21.push(res21.mfe); mae21.push(res21.mae); }
    }
  }

  const avgList = (arr: number[]) =>
    arr.length > 0 ? round2(arr.reduce((a, b) => a + b, 0) / arr.length) : null;
  const medList = (arr: number[]) => {
    if (arr.length === 0) return null;
    const sorted = [...arr].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)];
  };

  const supportBehavior = computeSupportBehaviorMetrics(bars, asOfDate);
  const avwapProxy = computeAvwapProxyMetrics(bars, asOfDate);
  const sampleSize = mfe5.length;
  const lowSample = sampleSize < 5 || supportBehavior.sampleFlag === 'LOW_SAMPLE';

  return {
    symbol: sym,
    asOfDate,
    typicalPullbackDepthPct: avgList(pullbacks),
    recoverySessionsMedian: medList(recoveries),
    normalDeliveryBaselinePct,
    spikeDeliveryDeviationPct,
    mfeMaeHistory: {
      t1: { avgMfe: avgList(mfe1), avgMae: avgList(mae1), sampleSize: mfe1.length },
      t3: { avgMfe: avgList(mfe3), avgMae: avgList(mae3), sampleSize: mfe3.length },
      t5: { avgMfe: avgList(mfe5), avgMae: avgList(mae5), sampleSize: mfe5.length },
      t21: { avgMfe: avgList(mfe21), avgMae: avgList(mae21), sampleSize: mfe21.length },
    },
    slFailurePatternRate: slTriggers > 0 ? round2((slHits / slTriggers) * 100) : null,
    supportBehavior,
    avwapProxy,
    lowSample,
  };
}

function isValidLedgerMap(val: unknown): val is Record<string, StockBehaviorRecord> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function hasCompleteSupportBehavior(rec: StockBehaviorRecord | undefined): boolean {
  return Boolean(
    rec &&
      rec.supportBehavior &&
      typeof rec.supportBehavior.sampleSize === 'number' &&
      (rec.supportBehavior.sampleFlag === 'LOW_SAMPLE' || rec.supportBehavior.sampleFlag === 'OK')
  );
}

function pruneLedgerEntries(
  ledger: Record<string, StockBehaviorRecord>,
  asOfDate: string,
  prioritySymbols: ReadonlySet<string>,
  maxEntries: number,
  maxAgeDays: number
): boolean {
  let pruned = false;
  const refMs = Date.parse(`${asOfDate}T00:00:00Z`);
  const cutoffMs = Number.isFinite(refMs) ? refMs - maxAgeDays * 86_400_000 : null;

  for (const [sym, rec] of Object.entries(ledger)) {
    if (!rec || typeof rec !== 'object' || typeof rec.asOfDate !== 'string') {
      delete ledger[sym];
      pruned = true;
      continue;
    }
    if (cutoffMs !== null && !prioritySymbols.has(sym)) {
      const recMs = Date.parse(`${rec.asOfDate}T00:00:00Z`);
      if (Number.isFinite(recMs) && recMs < cutoffMs) {
        delete ledger[sym];
        pruned = true;
      }
    }
  }

  const keys = Object.keys(ledger);
  if (keys.length > maxEntries) {
    keys.sort((a, b) => {
      const aPrio = prioritySymbols.has(a) ? 1 : 0;
      const bPrio = prioritySymbols.has(b) ? 1 : 0;
      if (aPrio !== bPrio) return bPrio - aPrio;
      const d = (ledger[b].asOfDate || '').localeCompare(ledger[a].asOfDate || '');
      if (d !== 0) return d;
      return a.localeCompare(b);
    });
    for (let i = maxEntries; i < keys.length; i++) {
      delete ledger[keys[i]];
      pruned = true;
    }
  }

  return pruned;
}

/**
 * Lazy read-only loader so cold restarts can inspect persisted shortlist analogs
 * without triggering computation or disk writes.
 */
export function loadPersistedStockBehaviorLedger(
  ledgerPath = STOCK_BEHAVIOR_LEDGER_PATH
): Record<string, StockBehaviorRecord> {
  if (!fs.existsSync(ledgerPath)) return {};
  return readJsonSafe<Record<string, StockBehaviorRecord>>(ledgerPath, {}, {
    validate: isValidLedgerMap,
  });
}

/**
 * Lazily hydrates or refreshes shortlist-only behavior records and persists atomically
 * with bounded retention (default max 300 entries, 45-day staleness pruning).
 */
export function loadOrBuildStockBehaviorLedger(
  shortlistSymbols: ReadonlyArray<string>,
  historyMap: ReadonlyMap<string, ReadonlyArray<DailyBhavRow>>,
  asOfDate: string,
  forceRefreshOrOptions: boolean | LoadBehaviorLedgerOptions = false
): Record<string, StockBehaviorRecord> {
  const opts: LoadBehaviorLedgerOptions =
    typeof forceRefreshOrOptions === 'boolean'
      ? { forceRefresh: forceRefreshOrOptions }
      : forceRefreshOrOptions;
  const ledgerPath = opts.ledgerPath ?? STOCK_BEHAVIOR_LEDGER_PATH;
  const maxEntries = Math.max(1, Math.trunc(opts.maxEntries ?? DEFAULT_LEDGER_MAX_ENTRIES));
  const maxAgeDays = Math.max(1, Math.trunc(opts.maxAgeDays ?? DEFAULT_LEDGER_MAX_AGE_DAYS));
  const forceRefresh = Boolean(opts.forceRefresh);

  const existing: Record<string, StockBehaviorRecord> = {
    ...loadPersistedStockBehaviorLedger(ledgerPath),
  };

  // Deduplicate shortlist symbols and strictly cap work to bounded shortlist scope
  const cleanShortlist: string[] = [];
  const seen = new Set<string>();
  for (const sym of shortlistSymbols) {
    const cleanSym = (sym || '').trim().toUpperCase();
    if (!cleanSym || seen.has(cleanSym)) continue;
    seen.add(cleanSym);
    cleanShortlist.push(cleanSym);
    if (cleanShortlist.length >= maxEntries) break;
  }

  let updated = false;
  for (const cleanSym of cleanShortlist) {
    const current = existing[cleanSym];
    const history = historyMap.get(cleanSym);
    const hasDiscontinuity =
      history && history.length > 0
        ? detectUnadjustedDiscontinuityQuarantine(history, asOfDate) !== null
        : false;
    const needsCompute =
      forceRefresh ||
      !current ||
      current.asOfDate !== asOfDate ||
      !hasCompleteSupportBehavior(current) ||
      !current.avwapProxy ||
      (hasDiscontinuity && current.status !== 'QUARANTINED');

    if (needsCompute && history && history.length > 0) {
      existing[cleanSym] = computeStockBehaviorLedgerRecord(cleanSym, history, asOfDate);
      updated = true;
    }
  }

  if (pruneLedgerEntries(existing, asOfDate, seen, maxEntries, maxAgeDays)) {
    updated = true;
  }

  if (updated) {
    try {
      atomicWriteJsonSync(ledgerPath, existing, { pretty: true, preserveBackup: false });
    } catch {
      // ignore write errors on read-only environments
    }
  }
  return existing;
}
