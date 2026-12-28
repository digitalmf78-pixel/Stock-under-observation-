import { computeCandleClv, computeOhlcRangeRatio10to40, type MinimalOhlcBar } from './pitAuditHelpers.ts';
import type { AvwapProxyMetrics, StockBehaviorRecord } from './stockBehaviorLedger.ts';
import {
  detectConfirmedRsiBullishDivergence,
  REQUIRED_PROOF_SESSIONS,
  SHADOW_CAP_PCT,
} from './strategyAblation.ts';
import { calculateEmaSeries } from './technicalIndicators.ts';

export interface ObservationBarInput {
  date: string;
  close: number | null | undefined;
  high?: number | null | undefined;
  low?: number | null | undefined;
  open?: number | null | undefined;
  volume?: number | null | undefined;
  turnoverLacs?: number | null | undefined;
  delivPer?: number | null | undefined;
}

export type ObservationMarketRegime = 'UPTREND' | 'PULLBACK' | 'SIDEWAYS' | 'DOWNTREND';
export type ObservationFootprintLabel = 'STRONG_SMART_MONEY' | 'MIXED' | 'UNVERIFIED_SPIKE';
export type ObservationAvwapState = 'ABOVE' | 'RETEST_RECLAIM' | 'BROKEN_BELOW' | 'UNAVAILABLE';
export type ObservationNoTradeFlag =
  | 'EVENT_RISK'
  | 'DISTRIBUTION_BELOW_AVWAP'
  | 'UNVERIFIED_SPIKE'
  | 'CAUTION_REGIME'
  | 'FNO_EXPIRY_WHIPSAW';

export interface ObservationSnapshot {
  symbol: string;
  asOfDate: string;
  liquiditySweep: {
    detected: boolean;
    sweptLow20: number | null;
    closeReclaimStrength: number | null;
    rvolConfirmed: boolean;
  };
  marketStructure: {
    regime: ObservationMarketRegime;
    aboveEma44: boolean | null;
    aboveEma200: boolean | null;
    bosOrTrendlineShift: boolean;
  };
  institutionalFootprint: {
    deliveryPct: number | null;
    rvol: number | null;
    hasBulkOrBlock: boolean;
    label: ObservationFootprintLabel;
  };
  avwapAndProfile: {
    avwapState: ObservationAvwapState;
    vcpTightening: boolean;
  };
  hiddenBullDiv: {
    detected: boolean;
    contextValid: boolean;
  };
  stockDNA: {
    breakoutFollowThroughRate: number | null;
    whipsawFastSlRate: number | null;
    sampleCount: number;
    status: 'PROVEN' | 'INSUFFICIENT_SAMPLE';
  };
  noTradeFlags: ObservationNoTradeFlag[];
  funnel: {
    stage1FastPass: {
      passed: boolean;
      isNifty500: boolean;
      liquidityPassed: boolean;
      medianTurnoverCr: number | null;
      rvolDeliveryAvwapOk: boolean;
      reason: string;
    };
    stage2Observation: {
      status: 'SHADOW_UNVERIFIED';
      confidenceCap: 50;
      resolvedSessions: number;
      requiredSessions: 30;
      autoBoostBlocked: true;
    };
    stage3PromotionGate: {
      promotionReady: boolean;
      resolvedSessions: number;
      requiredSessions: 30;
      edgePct: number | null;
      baselineWinRatePct: number | null;
      reason: string;
    };
  };
}

export interface ObservationSnapshotInput {
  symbol: string;
  asOfDate: string;
  bars?: ReadonlyArray<ObservationBarInput> | null;
  avwapProxy?: AvwapProxyMetrics | null;
  avwapState?: string | null;
  ledgerRecord?: StockBehaviorRecord | null;
  rvol?: number | null;
  deliveryPct?: number | null;
  hasBulkOrBlock?: boolean;
  netBulkBuy?: boolean;
  unverifiedSpike?: boolean;
  filingsUnavailable?: boolean;
  hasUpcomingResult?: boolean;
  daysToResult?: number | null;
  marketRegime?: string | null;
  isNifty500?: boolean;
  isFno?: boolean | null;
  liquidityPass?: boolean;
  resolvedShadowSessions?: number | null;
  shadowWinRatePct?: number | null;
  baselineWinRatePct?: number | null;
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_INLINE_BARS = 260;

function finiteOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function finitePosOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;
}

function round2(val: number): number {
  return Math.round(val * 100) / 100;
}

function medianOf(values: ReadonlyArray<number>): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return round2(sorted[mid]);
  return round2((sorted[mid - 1] + sorted[mid]) / 2);
}


/** Compute a 20-session median only when all 20 sessions have valid turnover evidence. */
export function computeMedianTurnoverCrFromRecent20Bars(bars: ReadonlyArray<ObservationBarInput>): number | null {
  if (!Array.isArray(bars) || bars.length < 20) return null;
  const values: number[] = [];
  for (const bar of bars.slice(-20)) {
    const turnoverLacs = finitePosOrNull(bar.turnoverLacs);
    if (turnoverLacs !== null) {
      values.push(turnoverLacs / 100);
      continue;
    }
    const volume = finitePosOrNull(bar.volume);
    const close = finitePosOrNull(bar.close);
    if (volume === null || close === null) return null;
    values.push((volume * close) / 1e7);
  }
  return values.length === 20 ? medianOf(values) : null;
}

interface ValidPitBar extends ObservationBarInput {
  close: number;
}

/**
 * Strictly PIT-filtered slice (date <= asOfDate, capped to trailing 260 sessions to avoid large allocations).
 */
function selectPitBars(
  bars: ReadonlyArray<ObservationBarInput> | null | undefined,
  asOfDate: string
): ValidPitBar[] {
  if (!Array.isArray(bars) || bars.length === 0 || !ISO_DATE_RE.test(asOfDate)) return [];
  const filtered: ValidPitBar[] = [];
  let inOrder = true;
  let prevDate = '';
  for (const b of bars) {
    if (!b || typeof b.date !== 'string' || !ISO_DATE_RE.test(b.date)) continue;
    if (b.date > asOfDate) continue;
    const close = finitePosOrNull(b.close);
    if (close === null) continue;
    if (prevDate && b.date < prevDate) inOrder = false;
    prevDate = b.date;
    filtered.push({ ...b, close });
  }
  const ordered = inOrder ? filtered : filtered.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return ordered.length > MAX_INLINE_BARS ? ordered.slice(-MAX_INLINE_BARS) : ordered;
}

function resolveAvwapState(
  rawState: string | null | undefined,
  aboveEma44: boolean | null
): ObservationAvwapState {
  const upper = String(rawState || '').trim().toUpperCase();
  if (upper === 'ABOVE') return 'ABOVE';
  if (upper === 'RETEST_RECLAIM') return 'RETEST_RECLAIM';
  if (upper === 'BROKEN_BELOW') return 'BROKEN_BELOW';
  if (aboveEma44 === false) return 'BROKEN_BELOW';
  if (aboveEma44 === true) return 'ABOVE';
  return 'UNAVAILABLE';
}

/**
 * Computes a compact, PIT-safe ObservationSnapshot & Stock-DNA report strictly in SHADOW_UNVERIFIED mode.
 * Zero lookahead, zero auto-boosting, zero cache writes.
 */
export function computeObservationSnapshot(input: ObservationSnapshotInput): ObservationSnapshot {
  const symbol = (input.symbol || '').trim().toUpperCase() || 'UNKNOWN';
  const asOfDate = ISO_DATE_RE.test((input.asOfDate || '').trim())
    ? input.asOfDate.trim()
    : 'UNAVAILABLE';
  const pitBars = asOfDate !== 'UNAVAILABLE' ? selectPitBars(input.bars, asOfDate) : [];
  const latestBar = pitBars.length > 0 ? pitBars[pitBars.length - 1] : null;
  const closes = pitBars.map((b) => b.close);

  // Compute RVOL inline from latest PIT bar if not explicitly supplied
  let rvol = finiteOrNull(input.rvol);
  if (rvol === null && pitBars.length >= 21 && latestBar && finitePosOrNull(latestBar.volume) !== null) {
    const priorVols = pitBars
      .slice(-21, -1)
      .map((b) => finitePosOrNull(b.volume))
      .filter((v): v is number => v !== null);
    if (priorVols.length >= 10) {
      const avgVol = priorVols.reduce((acc, v) => acc + v, 0) / priorVols.length;
      if (avgVol > 0) rvol = round2((latestBar.volume as number) / avgVol);
    }
  }

  const deliveryPct =
    finiteOrNull(input.deliveryPct) ??
    (latestBar ? finiteOrNull(latestBar.delivPer) : null);

  // 1. Liquidity Sweep (break below prior 20D low + reclaim close + RVOL >= 1.5x)
  let sweptLow20: number | null = null;
  let closeReclaimStrength: number | null = null;
  const rvolConfirmed = rvol !== null && rvol >= 1.5;
  let sweepDetected = false;
  if (pitBars.length >= 21 && latestBar) {
    const prior20Lows = pitBars
      .slice(-21, -1)
      .map((b) => finitePosOrNull(b.low) ?? finitePosOrNull(b.close))
      .filter((v): v is number => v !== null);
    const lbLow = finitePosOrNull(latestBar.low);
    const lbClose = finitePosOrNull(latestBar.close);
    if (prior20Lows.length >= 15 && lbLow !== null && lbClose !== null) {
      sweptLow20 = round2(Math.min(...prior20Lows));
      closeReclaimStrength = computeCandleClv({
        date: latestBar.date,
        high: latestBar.high,
        low: latestBar.low,
        close: latestBar.close,
      });
      sweepDetected = lbLow < sweptLow20 && lbClose > sweptLow20 && rvolConfirmed;
    }
  }

  // 2. Market Structure (PIT EMAs <= asOfDate)
  const latestClose = latestBar ? finitePosOrNull(latestBar.close) : null;
  let ema21: number | null = null;
  let ema44: number | null = null;
  let ema200: number | null = null;
  if (closes.length >= 21) {
    const s21 = calculateEmaSeries(closes, 21);
    ema21 = finitePosOrNull(s21[s21.length - 1]);
  }
  if (closes.length >= 44) {
    const s44 = calculateEmaSeries(closes, 44);
    ema44 = finitePosOrNull(s44[s44.length - 1]);
  }
  if (closes.length >= 200) {
    const s200 = calculateEmaSeries(closes, 200);
    ema200 = finitePosOrNull(s200[s200.length - 1]);
  }
  const aboveEma44 = latestClose !== null && ema44 !== null ? latestClose > ema44 : null;
  const aboveEma200 = latestClose !== null && ema200 !== null ? latestClose > ema200 : null;

  let bosOrTrendlineShift = false;
  if (pitBars.length >= 12 && latestBar && latestClose !== null) {
    const prior10High = Math.max(
      ...pitBars.slice(-11, -1).map((b) => finitePosOrNull(b.high) ?? b.close)
    );
    const emaAnchor = ema21 ?? ema44;
    const prevWasBelow =
      emaAnchor !== null &&
      pitBars.slice(-6, -1).some((b) => b.close < emaAnchor);
    bosOrTrendlineShift =
      latestClose > prior10High ||
      Boolean(prevWasBelow && emaAnchor !== null && latestClose > emaAnchor);
  }

  const avwapState = resolveAvwapState(
    input.avwapState ?? input.avwapProxy?.primaryRetestState,
    aboveEma44
  );

  let regime: ObservationMarketRegime = 'SIDEWAYS';
  if (
    aboveEma44 === false &&
    (aboveEma200 === false || avwapState === 'BROKEN_BELOW' || (ema21 !== null && ema44 !== null && ema21 < ema44))
  ) {
    regime = 'DOWNTREND';
  } else if (
    (aboveEma44 === true || avwapState === 'RETEST_RECLAIM') &&
    aboveEma200 !== false &&
    (avwapState === 'RETEST_RECLAIM' || (ema21 !== null && latestClose !== null && latestClose <= ema21 * 1.015))
  ) {
    regime = 'PULLBACK';
  } else if (aboveEma44 === true && aboveEma200 !== false) {
    regime = 'UPTREND';
  } else {
    regime = 'SIDEWAYS';
  }

  // 3. Institutional Footprint
  const hasBulkOrBlock = Boolean(input.hasBulkOrBlock);
  let footprintLabel: ObservationFootprintLabel = 'MIXED';
  if (
    input.unverifiedSpike === true ||
    (rvol !== null && rvol >= 1.8 && input.filingsUnavailable === true && !hasBulkOrBlock && (deliveryPct === null || deliveryPct < 55)) ||
    (deliveryPct !== null && deliveryPct < 35 && rvol !== null && rvol >= 1.5)
  ) {
    footprintLabel = 'UNVERIFIED_SPIKE';
  } else if (
    (deliveryPct !== null && deliveryPct >= 55 && rvol !== null && rvol >= 1.3) ||
    (hasBulkOrBlock && input.netBulkBuy === true && (deliveryPct === null || deliveryPct >= 50))
  ) {
    footprintLabel = 'STRONG_SMART_MONEY';
  }

  // 4. AVWAP & VCP Tightening
  let vcpTightening = false;
  if (asOfDate !== 'UNAVAILABLE' && pitBars.length >= 30) {
    const minBars: MinimalOhlcBar[] = pitBars.map((b) => ({
      date: b.date,
      high: b.high,
      low: b.low,
      close: b.close,
    }));
    const ratio = computeOhlcRangeRatio10to40(minBars, asOfDate);
    vcpTightening = ratio !== null && ratio <= 0.78;
  }

  // 5. Hidden Bullish Divergence (confirmed pivot lag + 10-session dedup, strictly context-gated)
  let hiddenDetected = false;
  if (asOfDate !== 'UNAVAILABLE' && pitBars.length >= 23) {
    const divRes = detectConfirmedRsiBullishDivergence(
      pitBars as unknown as Parameters<typeof detectConfirmedRsiBullishDivergence>[0],
      asOfDate,
      {
        dedupSessions: 10,
        leftBars: 2,
        rightBars: 2,
      }
    );
    hiddenDetected = Boolean(divRes.hiddenDetected || divRes.state === 'HID_BULL' || divRes.state === 'BOTH');
  }
  const hiddenContextValid = Boolean(
    hiddenDetected &&
      (regime === 'UPTREND' || regime === 'PULLBACK') &&
      avwapState === 'RETEST_RECLAIM'
  );

  // 6. Stock-DNA (read-only from existing ledger record, zero fabrication)
  const sb = input.ledgerRecord?.supportBehavior;
  const sampleCount =
    finiteOrNull(sb?.sampleSize) ??
    finiteOrNull(input.ledgerRecord?.mfeMaeHistory?.t21?.sampleSize) ??
    0;
  const slFail = finiteOrNull(sb?.slFailureRatePct);
  const breakoutFollowThroughRate = slFail !== null ? round2(100 - slFail) : null;
  const whipsawFastSlRate =
    finiteOrNull(sb?.fastSl1to2dSharePct) ??
    finiteOrNull(sb?.whipsawPos21SharePct) ??
    null;
  const dnaStatus: 'PROVEN' | 'INSUFFICIENT_SAMPLE' =
    sampleCount >= REQUIRED_PROOF_SESSIONS ? 'PROVEN' : 'INSUFFICIENT_SAMPLE';

  // 7. No-Trade Flags
  const noTradeFlags: ObservationNoTradeFlag[] = [];
  const daysToResult = finiteOrNull(input.daysToResult);
  if (input.hasUpcomingResult === true || (daysToResult !== null && daysToResult >= 0 && daysToResult <= 10)) {
    noTradeFlags.push('EVENT_RISK');
  }
  if (avwapState === 'BROKEN_BELOW') {
    noTradeFlags.push('DISTRIBUTION_BELOW_AVWAP');
  }
  if (footprintLabel === 'UNVERIFIED_SPIKE' || input.unverifiedSpike === true) {
    noTradeFlags.push('UNVERIFIED_SPIKE');
  }
  const regimeUpper = String(input.marketRegime || '').trim().toUpperCase();
  if (/CAUTION|DEFENSIVE|RISK_OFF|BEAR/.test(regimeUpper)) {
    noTradeFlags.push('CAUTION_REGIME');
  }
  if (input.isFno === true) {
    noTradeFlags.push('FNO_EXPIRY_WHIPSAW');
  }

  // 8. 3-Stage Shadow Funnel (strict SHADOW_UNVERIFIED <= 50% lock, never auto-boosts)
  const medianTurnoverCr = computeMedianTurnoverCrFromRecent20Bars(pitBars);
  // Unknown membership must fail closed; never infer Nifty 500 from a missing flag.
  const isNifty500 = input.isNifty500 === true;
  const liquidityPassed =
    medianTurnoverCr !== null ? medianTurnoverCr >= 5 : Boolean(input.liquidityPass);
  const rvolDeliveryAvwapOk =
    avwapState !== 'BROKEN_BELOW' &&
    avwapState !== 'UNAVAILABLE' &&
    rvol !== null &&
    rvol >= 1.2 &&
    deliveryPct !== null &&
    deliveryPct >= 45;
  const stage1Passed = isNifty500 && liquidityPassed && rvolDeliveryAvwapOk;

  const resolvedSessions = Math.max(
    0,
    Math.trunc(finiteOrNull(input.resolvedShadowSessions) ?? sampleCount)
  );
  const baselineWin = finiteOrNull(input.baselineWinRatePct);
  const shadowWin = finiteOrNull(input.shadowWinRatePct) ?? breakoutFollowThroughRate;
  const edgePct =
    shadowWin !== null && baselineWin !== null ? round2(shadowWin - baselineWin) : null;
  const promotionReady = Boolean(
    resolvedSessions >= REQUIRED_PROOF_SESSIONS && edgePct !== null && edgePct > 0
  );

  return {
    symbol,
    asOfDate,
    liquiditySweep: {
      detected: sweepDetected,
      sweptLow20,
      closeReclaimStrength,
      rvolConfirmed,
    },
    marketStructure: {
      regime,
      aboveEma44,
      aboveEma200,
      bosOrTrendlineShift,
    },
    institutionalFootprint: {
      deliveryPct,
      rvol,
      hasBulkOrBlock,
      label: footprintLabel,
    },
    avwapAndProfile: {
      avwapState,
      vcpTightening,
    },
    hiddenBullDiv: {
      detected: hiddenDetected,
      contextValid: hiddenContextValid,
    },
    stockDNA: {
      breakoutFollowThroughRate,
      whipsawFastSlRate,
      sampleCount,
      status: dnaStatus,
    },
    noTradeFlags,
    funnel: {
      stage1FastPass: {
        passed: stage1Passed,
        isNifty500,
        liquidityPassed,
        medianTurnoverCr,
        rvolDeliveryAvwapOk,
        reason: stage1Passed
          ? 'Passed Nifty 500 + liquidity >= ₹5 Cr + RVOL/Delivery/AVWAP filter.'
          : !isNifty500
            ? 'Excluded: non-Nifty 500 symbol.'
            : !liquidityPassed
              ? 'Filtered: median turnover < ₹5 Cr.'
              : 'Filtered: RVOL/Delivery/AVWAP condition failed.',
      },
      stage2Observation: {
        status: 'SHADOW_UNVERIFIED',
        confidenceCap: SHADOW_CAP_PCT,
        resolvedSessions,
        requiredSessions: REQUIRED_PROOF_SESSIONS,
        autoBoostBlocked: true,
      },
      stage3PromotionGate: {
        promotionReady,
        resolvedSessions,
        requiredSessions: REQUIRED_PROOF_SESSIONS,
        edgePct,
        baselineWinRatePct: baselineWin,
        reason: promotionReady
          ? `Edge +${edgePct}% over ${resolvedSessions} resolved T+21 sessions (>= 30); eligible for manual review only (never auto-promoted).`
          : `Shadow locked (<= ${SHADOW_CAP_PCT}%): ${resolvedSessions}/${REQUIRED_PROOF_SESSIONS} resolved T+21 sessions.`,
      },
    },
  };
}

export function formatObservationDnaHinglish(snap: ObservationSnapshot): string {
  const obsTags: string[] = [];
  if (snap.liquiditySweep.detected) {
    obsTags.push('Liquidity Sweep');
  }
  if (snap.hiddenBullDiv.detected) {
    obsTags.push(
      snap.hiddenBullDiv.contextValid
        ? 'Hidden Bull Div (Valid)'
        : 'Hidden Bull Div (Weak Context)'
    );
  }
  if (snap.avwapAndProfile.vcpTightening) {
    obsTags.push('VCP Tight');
  }
  if (obsTags.length === 0) {
    obsTags.push(`${snap.marketStructure.regime} / AVWAP ${snap.avwapAndProfile.avwapState}`);
  }

  const rvolStr =
    typeof snap.institutionalFootprint.rvol === 'number'
      ? `${snap.institutionalFootprint.rvol.toFixed(1)}x`
      : 'N/A';
  const delStr =
    typeof snap.institutionalFootprint.deliveryPct === 'number'
      ? `${Math.round(snap.institutionalFootprint.deliveryPct)}%`
      : 'N/A';
  const bulkTag = snap.institutionalFootprint.hasBulkOrBlock ? ' + Bulk' : '';

  const dnaText =
    snap.stockDNA.status === 'PROVEN' && snap.stockDNA.breakoutFollowThroughRate !== null
      ? `DNA: ${snap.stockDNA.breakoutFollowThroughRate}% follow-through (${snap.stockDNA.sampleCount} trades, Shadow <= 50%)`
      : 'DNA: Sample kam (Shadow <= 50%)';

  return `Observation: ${obsTags.join(' + ')} | Footprint: RVOL ${rvolStr}, Del ${delStr}${bulkTag} | ${dnaText}`;
}

export function formatNoTradeFlagsHinglish(
  flags: ReadonlyArray<ObservationNoTradeFlag>
): string {
  if (!flags || flags.length === 0) return '';
  const labels = flags.map((f) => {
    switch (f) {
      case 'EVENT_RISK':
        return 'Result Risk';
      case 'DISTRIBUTION_BELOW_AVWAP':
        return 'AVWAP Neeche Distribution';
      case 'UNVERIFIED_SPIKE':
        return 'Bina Filing Spike';
      case 'CAUTION_REGIME':
        return 'Market Caution';
      case 'FNO_EXPIRY_WHIPSAW':
        return 'F&O Expiry Fast-SL';
    }
  });
  return `No-Trade Guard: ${labels.join(', ')}`;
}
