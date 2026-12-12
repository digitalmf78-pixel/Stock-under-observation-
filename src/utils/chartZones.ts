import type { FundamentalProfile, ScreenerRow } from '../types/trading.ts';
import type { HistoryBarWithIndicators } from './bhavcopyChartData.ts';

export type ChartZoneBasis = 'NSE_BSE_EPS' | 'TECHNICAL_EOD';

export interface ChartBandZone {
  low: number;
  high: number;
  basis: ChartZoneBasis;
  label: string;
}

export interface StockChartZones {
  supportZone: ChartBandZone;
  resistanceZone: ChartBandZone;
  hasVerifiedEpsZones: boolean;
}

function round2(value: number): number {
  return Number(value.toFixed(2));
}

function isPositiveFinite(val: unknown): val is number {
  return typeof val === 'number' && Number.isFinite(val) && val > 0;
}

function isYahooOnlyFundamentals(fundamentals: FundamentalProfile | null | undefined, summary: ScreenerRow): boolean {
  if (!fundamentals) return true;
  const rawSource = (fundamentals.source || '').toLowerCase();
  const fundSrcs = fundamentals.fundamentalSources || [];
  const hasIndianFundSource = fundSrcs.some((s) => {
    const lower = (s || '').toLowerCase();
    return (
      lower.includes('screener') ||
      lower.includes('nse xbrl') ||
      lower.includes('nse filing') ||
      lower.includes('bse official') ||
      lower.includes('bse live') ||
      lower.includes('testfixture')
    );
  });
  if (rawSource.includes('yahoo') && !hasIndianFundSource) {
    return true;
  }
  const allSrcs = [...fundSrcs, ...(summary.fundamentalSources || [])];
  const hasAnyIndianSource = allSrcs.some((s) => {
    const lower = (s || '').toLowerCase();
    return (
      lower.includes('screener') ||
      lower.includes('nse xbrl') ||
      lower.includes('nse filing') ||
      lower.includes('bse official') ||
      lower.includes('bse live') ||
      lower.includes('testfixture')
    );
  });
  return !hasAnyIndianSource;
}

export function findLocalSwingSupport(
  close: number,
  history: ReadonlyArray<HistoryBarWithIndicators>
): number | null {
  if (!history || history.length < 5 || close <= 0) return null;
  const valid = history.filter((h) => isPositiveFinite(h.low) || isPositiveFinite(h.close));
  if (valid.length < 5) return null;
  const recent = valid.slice(-120);
  const swingLows: number[] = [];
  for (let i = 2; i < recent.length - 2; i++) {
    const l = recent[i].low ?? recent[i].close;
    const l1 = recent[i - 1].low ?? recent[i - 1].close;
    const l2 = recent[i - 2].low ?? recent[i - 2].close;
    const r1 = recent[i + 1].low ?? recent[i + 1].close;
    const r2 = recent[i + 2].low ?? recent[i + 2].close;
    if (
      typeof l === 'number' &&
      typeof l1 === 'number' &&
      typeof l2 === 'number' &&
      typeof r1 === 'number' &&
      typeof r2 === 'number' &&
      l <= l1 &&
      l <= l2 &&
      l <= r1 &&
      l <= r2 &&
      l < close * 0.995
    ) {
      swingLows.push(round2(l));
    }
  }
  if (swingLows.length > 0) return Math.max(...swingLows);
  const lowsBelow = recent
    .map((h) => h.low ?? h.close)
    .filter((l): l is number => isPositiveFinite(l) && l < close * 0.995);
  return lowsBelow.length > 0 ? round2(Math.max(...lowsBelow)) : null;
}

export function findLocalSwingResistance(
  close: number,
  history: ReadonlyArray<HistoryBarWithIndicators>
): number | null {
  if (!history || history.length < 5 || close <= 0) return null;
  const valid = history.filter((h) => isPositiveFinite(h.high) || isPositiveFinite(h.close));
  if (valid.length < 5) return null;
  const recent = valid.slice(-120);
  const swingHighs: number[] = [];
  for (let i = 2; i < recent.length - 2; i++) {
    const h = recent[i].high ?? recent[i].close;
    const h1 = recent[i - 1].high ?? recent[i - 1].close;
    const h2 = recent[i - 2].high ?? recent[i - 2].close;
    const r1 = recent[i + 1].high ?? recent[i + 1].close;
    const r2 = recent[i + 2].high ?? recent[i + 2].close;
    if (
      typeof h === 'number' &&
      typeof h1 === 'number' &&
      typeof h2 === 'number' &&
      typeof r1 === 'number' &&
      typeof r2 === 'number' &&
      h >= h1 &&
      h >= h2 &&
      h >= r1 &&
      h >= r2 &&
      h > close * 1.005
    ) {
      swingHighs.push(round2(h));
    }
  }
  if (swingHighs.length > 0) return Math.min(...swingHighs);
  const highsAbove = recent
    .map((h) => h.high ?? h.close)
    .filter((h): h is number => isPositiveFinite(h) && h > close * 1.005);
  return highsAbove.length > 0 ? round2(Math.min(...highsAbove)) : null;
}

export function deriveStockChartZones(params: {
  summary: ScreenerRow;
  fundamentals: FundamentalProfile | null | undefined;
  history: ReadonlyArray<HistoryBarWithIndicators>;
  nearestSupport?: number | null;
  nearestResistance?: number | null;
}): StockChartZones | null {
  const { summary, fundamentals, history, nearestSupport, nearestResistance } = params;
  const close = isPositiveFinite(summary.closePrice) ? summary.closePrice : null;
  if (close === null) return null;

  const highs = history
    .map((b) => (isPositiveFinite(b.high) ? b.high : isPositiveFinite(b.close) ? b.close : null))
    .filter((v): v is number => v !== null);
  const lows = history
    .map((b) => (isPositiveFinite(b.low) ? b.low : isPositiveFinite(b.close) ? b.close : null))
    .filter((v): v is number => v !== null);

  const historyPeak = highs.length > 0 ? Math.max(...highs, close) : close;
  const uTurnPeak = isPositiveFinite(summary.uTurnPeakPrice) ? summary.uTurnPeakPrice : null;
  const peak = Math.max(historyPeak, uTurnPeak ?? 0);
  const historyLow = lows.length > 0 ? Math.min(...lows, close) : close;

  const localSwingSupport = findLocalSwingSupport(close, history);
  const localSwingResistance = findLocalSwingResistance(close, history);

  // Strict NSE/BSE-only fundamentals check: NEVER read Yahoo Finance EPS/PE values.
  const canUseIndianFundamentals =
    Boolean(fundamentals) && !isYahooOnlyFundamentals(fundamentals, summary);

  const epsPrev =
    canUseIndianFundamentals && typeof fundamentals?.epsPrev === 'number' && Number.isFinite(fundamentals.epsPrev)
      ? fundamentals.epsPrev
      : null;
  const epsCurr =
    canUseIndianFundamentals && typeof fundamentals?.epsCurr === 'number' && Number.isFinite(fundamentals.epsCurr)
      ? fundamentals.epsCurr
      : null;
  const epsTtmCurr =
    canUseIndianFundamentals && typeof fundamentals?.epsTtmCurr === 'number' && Number.isFinite(fundamentals.epsTtmCurr)
      ? fundamentals.epsTtmCurr
      : null;
  const trailingPE =
    canUseIndianFundamentals && isPositiveFinite(fundamentals?.trailingPE)
      ? fundamentals!.trailingPE
      : null;

  const twoQAnnualized =
    epsPrev !== null && epsCurr !== null ? (epsPrev + epsCurr) * 2 : null;
  const latestQAnnualized = epsCurr !== null ? epsCurr * 4 : null;

  // Denominator-aligned TTM EPS matches trailingPE (used for Peak P/E & growth support floor)
  const effectiveTtmEps =
    epsTtmCurr !== null && epsTtmCurr > 0
      ? epsTtmCurr
      : twoQAnnualized !== null && twoQAnnualized > 0
        ? twoQAnnualized
        : latestQAnnualized !== null && latestQAnnualized > 0
          ? latestQAnnualized
          : null;

  // Forward run-rate EPS prioritizes 2Q annualized run-rate (matching Panel & server Turnaround Top)
  const forwardRunRateEps =
    twoQAnnualized !== null && twoQAnnualized > 0
      ? twoQAnnualized
      : effectiveTtmEps;

  const peakPe =
    trailingPE !== null && effectiveTtmEps !== null && effectiveTtmEps > 0
      ? round2(Math.max(trailingPE, peak / effectiveTtmEps))
      : trailingPE;

  let supportZone: ChartBandZone | null = null;
  let resistanceZone: ChartBandZone | null = null;
  let hasVerifiedEpsZones = false;

  if (
    effectiveTtmEps !== null &&
    effectiveTtmEps > 0 &&
    forwardRunRateEps !== null &&
    forwardRunRateEps > 0 &&
    trailingPE !== null &&
    peakPe !== null
  ) {
    const epsDrop =
      epsPrev !== null && epsCurr !== null ? Math.max(0, epsPrev - epsCurr) : null;
    const hasDrop = epsDrop !== null && epsDrop > 0;
    const expectedCorrection = hasDrop
      ? Math.min(peak * 0.9, epsDrop * trailingPE)
      : null;

    let supportPrice =
      expectedCorrection !== null
        ? Math.max(0.05, peak - expectedCorrection)
        : Math.max(0.05, effectiveTtmEps * (trailingPE * 0.9));

    // Guard: If fundamental support was broken (sits > close * 1.01), anchor to realistic support floor below close
    if (supportPrice > close * 1.01) {
      const fallbackFloor =
        localSwingSupport ??
        (isPositiveFinite(summary.ema44) && summary.ema44 <= close * 1.01 ? summary.ema44 : close * 0.95);
      supportPrice = Math.min(supportPrice, Math.max(0.05, fallbackFloor));
    }

    const topTarget = Math.max(close * 1.04, round2(forwardRunRateEps * peakPe));

    if (supportPrice > 0 && topTarget > 0) {
      const supLow = round2(supportPrice * 0.98);
      const supHigh = round2(supportPrice * 1.02);
      let topLow = round2(topTarget * 0.96);
      let topHigh = round2(topTarget * 1.02);

      // Guard against tiny EPS drops (< 4% correction) placing Green inside Red
      if (topLow <= supHigh) {
        const adjustedTop = Math.max(topTarget, supHigh * 1.06);
        topLow = round2(adjustedTop * 0.96);
        topHigh = round2(adjustedTop * 1.02);
      }

      supportZone = {
        low: supLow,
        high: Math.max(supLow, supHigh),
        basis: 'NSE_BSE_EPS',
        label: 'NSE/BSE EPS',
      };
      resistanceZone = {
        low: topLow,
        high: Math.max(topLow, topHigh),
        basis: 'NSE_BSE_EPS',
        label: 'NSE/BSE EPS',
      };
      hasVerifiedEpsZones = true;
    }
  }

  // Fallback for stocks without verified NSE/BSE EPS or P/E (e.g., SBIN, LT, TATASTEEL):
  // Pure NSE Bhavcopy EOD technical support floor & swing ceiling (ZERO Yahoo data).
  if (!supportZone) {
    const supportCandidates = [
      isPositiveFinite(nearestSupport) && nearestSupport <= close * 1.01 ? nearestSupport : null,
      summary.uTurnStatus !== 'BROKEN_DOWN' &&
      isPositiveFinite(summary.uTurnTarget) &&
      summary.uTurnTarget <= close * 1.025
        ? summary.uTurnTarget
        : null,
      isPositiveFinite(summary.ema44) && summary.ema44 <= close * 1.01 ? summary.ema44 : null,
      isPositiveFinite(localSwingSupport) && localSwingSupport <= close * 1.01 ? localSwingSupport : null,
      historyLow <= close ? historyLow : null,
    ].filter((v): v is number => v !== null && v > 0);

    const supportAnchor = supportCandidates[0] ?? Math.max(0.05, close * 0.9);
    const supLow = Math.max(0.05, round2(supportAnchor * 0.98));
    const supHigh = Math.max(supLow + 0.05, round2(supportAnchor * 1.02));
    supportZone = {
      low: supLow,
      high: supHigh,
      basis: 'TECHNICAL_EOD',
      label: 'EOD Support',
    };
  }

  if (!resistanceZone) {
    const minCeiling = Math.max(close * 1.03, supportZone.high * 1.04);
    const resistanceCandidates = [
      isPositiveFinite(summary.topTurnTarget) && summary.topTurnTarget >= minCeiling ? summary.topTurnTarget : null,
      isPositiveFinite(nearestResistance) && nearestResistance >= minCeiling
        ? nearestResistance
        : null,
      isPositiveFinite(localSwingResistance) && localSwingResistance >= minCeiling
        ? localSwingResistance
        : null,
      peak >= minCeiling ? peak : null,
    ].filter((v): v is number => v !== null && v > 0);

    const ceilingAnchor = resistanceCandidates[0] ?? Math.max(peak, minCeiling * 1.04);
    const topLow = Math.max(round2(supportZone.high * 1.02), round2(ceilingAnchor * 0.97));
    const topHigh = Math.max(topLow + 0.05, round2(ceilingAnchor * 1.02));
    resistanceZone = {
      low: topLow,
      high: topHigh,
      basis: 'TECHNICAL_EOD',
      label: 'EOD Peak',
    };
  }

  return {
    supportZone,
    resistanceZone,
    hasVerifiedEpsZones,
  };
}
