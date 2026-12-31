/**
 * swingRadarLivePace.ts
 *
 * Shortlist-Only Daytime Live Quote and Volume Pacing Engine for Swing Radar.
 * Strictly adheres to 0-Fabrication guidelines:
 * - Computes real time-adjusted projected full-day RVOL against Indian market curve (09:15 - 15:30 IST).
 * - Distinguishes between "Triggering with Hold" (high volume holding above entry) vs "Gap-Up Fade" (gap without volume pace).
 * - Reminds traders that intraday tick data lacks authoritative Delivery % until NSE Bhavcopy arrives ~18:00 IST.
 */

import { DEFAULT_MAX_QUOTE_AGE_MINUTES, evaluateQuoteFreshness, NSE_TRADING_CALENDAR_HOLIDAYS } from './quoteFreshness.ts';
import type { LiveStockQuote, MarketSessionWindow } from '../types/trading.ts';

const HOLIDAY_SET = new Set<string>(NSE_TRADING_CALENDAR_HOLIDAYS);

export interface MarketSessionInfo {
  isOpen: boolean;
  isPreMarket: boolean;
  isPostMarket: boolean;
  isWeekend: boolean;
  isHoliday: boolean;
  sessionWindow: MarketSessionWindow;
  elapsedMinutes: number;
  totalSessionMinutes: number;
  sessionDateIst: string;
  timeIst: string;
}

export function getIndianMarketSessionInfo(dateOverride?: Date): MarketSessionInfo {
  const now = dateOverride ?? new Date();
  // IST is UTC + 5.5 hours
  const istOffsetMs = 5.5 * 60 * 60 * 1000;
  const istDate = new Date(now.getTime() + istOffsetMs);

  const year = istDate.getUTCFullYear();
  const month = String(istDate.getUTCMonth() + 1).padStart(2, '0');
  const day = String(istDate.getUTCDate()).padStart(2, '0');
  const sessionDateIst = `${year}-${month}-${day}`;

  const hours = istDate.getUTCHours();
  const minutes = istDate.getUTCMinutes();
  const currentMinuteOfDay = hours * 60 + minutes;
  const timeIst = `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;

  const dayOfWeek = istDate.getUTCDay(); // 0 = Sun, 6 = Sat
  const isWeekend = dayOfWeek === 0 || dayOfWeek === 6;
  const isHoliday = !isWeekend && HOLIDAY_SET.has(sessionDateIst);

  // NSE timings in minutes from midnight IST:
  // Pre-market: 09:00 (540) to 09:15 (555)
  // Normal session: 09:15 (555) to 15:30 (930) = 375 minutes
  const marketOpenMinute = 9 * 60 + 15; // 555
  const marketCloseMinute = 15 * 60 + 30; // 930
  const totalSessionMinutes = 375;

  if (isWeekend || isHoliday) {
    return {
      isOpen: false,
      isPreMarket: false,
      isPostMarket: true,
      isWeekend,
      isHoliday,
      sessionWindow: isWeekend ? 'WEEKEND' : 'HOLIDAY',
      elapsedMinutes: totalSessionMinutes,
      totalSessionMinutes,
      sessionDateIst,
      timeIst,
    };
  }

  const isPreMarket = currentMinuteOfDay >= 540 && currentMinuteOfDay < marketOpenMinute;
  const isOpen = currentMinuteOfDay >= marketOpenMinute && currentMinuteOfDay <= marketCloseMinute;
  const isPostMarket = currentMinuteOfDay > marketCloseMinute;
  const sessionWindow: MarketSessionWindow = isPreMarket
    ? 'PRE_MARKET'
    : isOpen
      ? 'OPEN'
      : 'POST_MARKET';

  let elapsedMinutes = 0;
  if (isOpen) {
    elapsedMinutes = Math.min(
      totalSessionMinutes,
      Math.max(15, currentMinuteOfDay - marketOpenMinute)
    );
  } else if (isPostMarket) {
    elapsedMinutes = totalSessionMinutes;
  }

  return {
    isOpen,
    isPreMarket,
    isPostMarket,
    isWeekend: false,
    isHoliday: false,
    sessionWindow,
    elapsedMinutes,
    totalSessionMinutes,
    sessionDateIst,
    timeIst,
  };
}

/** Exchange observation time for a usable active tick or current pre-open indication. */
export function radarQuoteTime(quote: LiveStockQuote | undefined, symbol: string, now: Date): Date | null {
  if (!quote?.available || quote.isStale !== false || quote.symbol !== symbol) return null;
  const freshness = evaluateQuoteFreshness({ ...quote, marketTimeUnixSec: quote.marketTimestampSec, now });
  if (freshness.isStale || !freshness.isSameTradingDay || !freshness.quoteTimestampIso ||
      (quote.marketDateIst && quote.marketDateIst !== freshness.quoteDateIst)) return null;
  const at = new Date(freshness.quoteTimestampIso);
  const window = getIndianMarketSessionInfo(now).sessionWindow;
  if (getIndianMarketSessionInfo(at).sessionWindow !== window) return null;
  if (window === 'OPEN' && freshness.isLive && quote.isLive !== false) return at;
  if (window === 'PRE_MARKET' && freshness.marketSessionStatus === 'PRE_MARKET' &&
      freshness.quoteAgeMinutes !== null && freshness.quoteAgeMinutes <= DEFAULT_MAX_QUOTE_AGE_MINUTES) return at;
  return null;
}

/**
 * Expected cumulative intraday volume fraction based on empirical Indian equity market curve:
 * - 09:15-10:15 (First 60 mins): ~24% of day volume
 * - 10:15-13:30 (Midday 195 mins): ~38% of day volume (slower pace)
 * - 13:30-15:30 (Final 120 mins): ~38% of day volume (closing rush & MOC)
 */
function getExpectedVolumeFraction(elapsedMinutes: number): number {
  const m = Math.max(0, Math.min(375, elapsedMinutes));
  if (m <= 60) {
    return (m / 60) * 0.24;
  } else if (m <= 255) {
    return 0.24 + ((m - 60) / 195) * 0.38;
  } else {
    return 0.62 + ((m - 255) / 120) * 0.38;
  }
}

export interface VolumePaceResult {
  projectedDayVolume: number | null;
  projectedRvol: number | null;
  pacingFactor: number | null;
  volumeStatus: 'SURGING' | 'ABOVE_AVERAGE' | 'NORMAL' | 'QUIET' | 'BASELINE_UNAVAILABLE' | 'MARKET_CLOSED' | 'WAIT_FOR_MARKET';
  statusBadge: string;
  note: string;
}

export function computeTimeAdjustedVolumePace(params: {
  liveVolume: number | null | undefined;
  avg20dVolume: number | null | undefined;
  dateOverride?: Date;
}): VolumePaceResult {
  const session = getIndianMarketSessionInfo(params.dateOverride);
  const liveVol = typeof params.liveVolume === 'number' && Number.isFinite(params.liveVolume) && params.liveVolume >= 0
    ? params.liveVolume
    : null;
  const avgVol = typeof params.avg20dVolume === 'number' && Number.isFinite(params.avg20dVolume) && params.avg20dVolume > 0
    ? params.avg20dVolume
    : null;

  if (liveVol === null) {
    return {
      projectedDayVolume: null,
      projectedRvol: null,
      pacingFactor: null,
      volumeStatus: 'WAIT_FOR_MARKET',
      statusBadge: 'Volume N/A',
      note: 'Live tick volume not reported by provider',
    };
  }

  // If market is not yet open:
  if (session.isPreMarket) {
    return {
      projectedDayVolume: null,
      projectedRvol: null,
      pacingFactor: null,
      volumeStatus: 'WAIT_FOR_MARKET',
      statusBadge: 'Pre-Market (09:00–09:15)',
      note: 'Pre-market order matching underway — session opens 09:15 IST',
    };
  }

  // If market has concluded or is weekend, liveVolume is full session volume:
  if (session.isPostMarket) {
    const finalRvol = avgVol ? Number((liveVol / avgVol).toFixed(2)) : null;
    return {
      projectedDayVolume: liveVol,
      projectedRvol: finalRvol,
      pacingFactor: 1.0,
      volumeStatus: 'MARKET_CLOSED',
      statusBadge: finalRvol !== null ? `${finalRvol}x Final RVOL` : 'Market Closed',
      note: 'Session concluded — awaiting official NSE Bhavcopy delivery sync (~18:00 IST)',
    };
  }

  // Market is OPEN (09:15 - 15:30 IST):
  const expectedFraction = getExpectedVolumeFraction(session.elapsedMinutes);
  const safeFraction = Math.max(0.04, expectedFraction);

  const projectedDayVolume = Math.round(liveVol / safeFraction);
  const projectedRvol = avgVol ? Number((projectedDayVolume / avgVol).toFixed(2)) : null;

  // Expected volume so far:
  const expectedVolumeSoFar = avgVol ? avgVol * safeFraction : null;
  const pacingFactor = expectedVolumeSoFar && expectedVolumeSoFar > 0
    ? Number((liveVol / expectedVolumeSoFar).toFixed(2))
    : null;

  let volumeStatus: VolumePaceResult['volumeStatus'] = 'BASELINE_UNAVAILABLE';
  let statusBadge = 'RVOL N/A · 20-session volume unavailable';

  if (projectedRvol !== null) {
    if (projectedRvol >= 2.0) {
      volumeStatus = 'SURGING';
      statusBadge = `🔥 Surging (${projectedRvol}x Proj RVOL)`;
    } else if (projectedRvol >= 1.4) {
      volumeStatus = 'ABOVE_AVERAGE';
      statusBadge = `⚡ Strong (${projectedRvol}x Proj RVOL)`;
    } else if (projectedRvol >= 0.8) {
      volumeStatus = 'NORMAL';
      statusBadge = `🟢 Normal (${projectedRvol}x Proj RVOL)`;
    } else {
      volumeStatus = 'QUIET';
      statusBadge = `⚪ Quiet (${projectedRvol}x Proj RVOL)`;
    }
  }

  const elapsedMinsStr = `${session.elapsedMinutes}m into session`;
  const note = pacingFactor !== null
    ? `Pacing at ${pacingFactor}x normal volume for ${elapsedMinsStr} (Projected ${projectedRvol}x RVOL)`
    : `Projected full-day volume: ${projectedDayVolume.toLocaleString('en-IN')}`;

  return {
    projectedDayVolume,
    projectedRvol,
    pacingFactor,
    volumeStatus,
    statusBadge,
    note,
  };
}

export type LiveSwingActionStance =
  | 'BUY_IN_ZONE'
  | 'WAIT_PULLBACK'
  | 'DO_NOT_CHASE'
  | 'STOPPED_OUT'
  | 'WAIT_FOR_DATA';

export interface LiveSwingRadarEvaluation {
  livePrice: number | null;
  liveChangePct: number | null;
  liveStance: LiveSwingActionStance;
  stanceLabel: string;
  stanceColorClass: string;
  intradayNewsFlag: string | null;
  warningNote: string | null;
  isTriggeringWithHold: boolean;
  isGapUpFadeRisk: boolean;
  deliveryNotice: string;
}

export function evaluateLiveSwingRadarAction(params: {
  livePrice: number | null | undefined;
  prevClose: number | null | undefined;
  idealEntry: number;
  stopLoss: number;
  target1: number;
  eodDeliveryPer: number | null | undefined;
  liveVolume?: number | null;
  avg20dVolume?: number | null;
  dateOverride?: Date;
}): LiveSwingRadarEvaluation {
  const livePrice = typeof params.livePrice === 'number' && Number.isFinite(params.livePrice) && params.livePrice > 0
    ? Number(params.livePrice.toFixed(2))
    : null;

  const prevClose = typeof params.prevClose === 'number' && Number.isFinite(params.prevClose) && params.prevClose > 0
    ? params.prevClose
    : null;

  const liveChangePct = livePrice !== null && prevClose !== null
    ? Number((((livePrice - prevClose) / prevClose) * 100).toFixed(2))
    : null;

  const volumePace = computeTimeAdjustedVolumePace({
    liveVolume: params.liveVolume,
    avg20dVolume: params.avg20dVolume,
    dateOverride: params.dateOverride,
  });

  const eodDeliv = typeof params.eodDeliveryPer === 'number' && Number.isFinite(params.eodDeliveryPer)
    ? params.eodDeliveryPer
    : null;

  const deliveryNotice = eodDeliv !== null
    ? `Latest EOD Delivery: ${eodDeliv.toFixed(1)}% (Institutional delivery confirmation)`
    : 'EOD Delivery % will confirm at 18:00 IST via NSE Bhavcopy';

  if (livePrice === null) {
    return {
      livePrice: null,
      liveChangePct: null,
      liveStance: 'WAIT_FOR_DATA',
      stanceLabel: 'Waiting for Live Quote',
      stanceColorClass: 'text-slate-600 bg-slate-100 border-slate-200',
      intradayNewsFlag: null,
      warningNote: 'Live tick unavailable — check broker quote before ordering',
      isTriggeringWithHold: false,
      isGapUpFadeRisk: false,
      deliveryNotice,
    };
  }

  // Zone thresholds:
  // Ideal Entry pocket: [stopLoss, idealEntry * 1.015]
  // Wait Pullback: (idealEntry * 1.015, idealEntry * 1.045]
  // Do Not Chase: > idealEntry * 1.045
  // Stopped out: < stopLoss
  const buyPocketHigh = Number((params.idealEntry * 1.015).toFixed(2));
  const maxChaseCap = Number((params.idealEntry * 1.045).toFixed(2));

  let liveStance: LiveSwingActionStance = 'BUY_IN_ZONE';
  let stanceLabel = 'BUY IN ZONE';
  let stanceColorClass = 'text-emerald-700 bg-emerald-50 border-emerald-300';
  let warningNote: string | null = null;

  if (livePrice < params.stopLoss) {
    liveStance = 'STOPPED_OUT';
    stanceLabel = '🔴 BELOW STOP-LOSS';
    stanceColorClass = 'text-rose-700 bg-rose-50 border-rose-300';
    warningNote = `Price ₹${livePrice} breached Stop-Loss (₹${params.stopLoss}) — abort entry`;
  } else if (livePrice > maxChaseCap) {
    liveStance = 'DO_NOT_CHASE';
    const extPct = (((livePrice - params.idealEntry) / params.idealEntry) * 100).toFixed(1);
    stanceLabel = '⚠️ DO NOT CHASE (EXTENDED)';
    stanceColorClass = 'text-amber-800 bg-amber-50 border-amber-300';
    warningNote = `Trading +${extPct}% above Ideal Entry (₹${params.idealEntry}) — wait for calm pullback`;
  } else if (livePrice > buyPocketHigh) {
    liveStance = 'WAIT_PULLBACK';
    const extPct = (((livePrice - params.idealEntry) / params.idealEntry) * 100).toFixed(1);
    stanceLabel = '🟡 WAIT PULLBACK';
    stanceColorClass = 'text-amber-700 bg-amber-50 border-amber-200';
    warningNote = `Sitting +${extPct}% slightly above Entry Pocket — wait for retest towards ₹${params.idealEntry}`;
  } else {
    liveStance = 'BUY_IN_ZONE';
    stanceLabel = '🟢 BUY IN ZONE';
    stanceColorClass = 'text-emerald-700 bg-emerald-50 border-emerald-300';
  }

  // Intraday Volume & Price Action Detection
  const isSurgingVolume = volumePace.projectedRvol !== null && volumePace.projectedRvol >= 1.4;
  const isWeakVolume = volumePace.projectedRvol !== null && volumePace.projectedRvol < 0.9;
  const isHighGap = liveChangePct !== null && liveChangePct >= 2.0;

  let isTriggeringWithHold = false;
  let isGapUpFadeRisk = false;
  let intradayNewsFlag: string | null = null;

  if (isHighGap && isWeakVolume && livePrice > buyPocketHigh) {
    isGapUpFadeRisk = true;
    intradayNewsFlag = `⚠️ Gap-Up Fade Risk: Gapping +${liveChangePct?.toFixed(1)}% on subdued volume (${volumePace.projectedRvol ?? 0}x Proj RVOL). Wait for EOD close confirmation.`;
  } else if (isSurgingVolume && livePrice >= params.idealEntry && livePrice <= maxChaseCap) {
    isTriggeringWithHold = true;
    intradayNewsFlag = `🔥 Triggering with Strong Volume Hold: Pacing at ${volumePace.projectedRvol}x projected RVOL while holding above Entry (₹${params.idealEntry}).`;
  } else if (isSurgingVolume && liveStance === 'BUY_IN_ZONE') {
    intradayNewsFlag = `⚡ Institutional accumulation active in buy zone (${volumePace.projectedRvol}x volume pace).`;
  }

  return {
    livePrice,
    liveChangePct,
    liveStance,
    stanceLabel,
    stanceColorClass,
    intradayNewsFlag,
    warningNote,
    isTriggeringWithHold,
    isGapUpFadeRisk,
    deliveryNotice,
  };
}

export type PreMarketIntradaySignal =
  | 'GAP_AND_GO'
  | 'GAP_AND_FADE_TRAP'
  | 'PRE_OPEN_CATALYST_ALIGN'
  | 'PRE_OPEN_EXTENDED_WAIT'
  | 'FRESH_BREAKOUT_PACE'
  | 'PRICED_IN_RISK'
  | 'BUY_IN_ZONE_HOLD'
  | 'SYMPATHY_WATCH'
  | 'STOPPED_OUT'
  | 'WEEKEND_PREP';

export interface PreMarketAndIntradaySetupResult {
  sessionWindow: MarketSessionWindow;
  signal: PreMarketIntradaySignal;
  label: string;
  detail: string;
  tone: 'emerald' | 'blue' | 'amber' | 'rose' | 'slate';
  gapPct: number | null;
  projectedRvol: number | null;
}

export function evaluatePreMarketAndIntradaySetup(params: {
  livePrice?: number | null;
  preOpenIep?: number | null;
  dayOpen?: number | null;
  prevClose: number | null | undefined;
  idealEntry: number;
  stopLoss: number;
  liveVolume?: number | null;
  avg20dVolume?: number | null;
  hasWeekendCatalyst?: boolean;
  weekendCatalystSentiment?: 'POSITIVE' | 'NEGATIVE' | 'NEUTRAL' | null;
  isSympathyPeer?: boolean;
  dateOverride?: Date;
}): PreMarketAndIntradaySetupResult {
  const session = getIndianMarketSessionInfo(params.dateOverride);
  const prevClose =
    typeof params.prevClose === 'number' && Number.isFinite(params.prevClose) && params.prevClose > 0
      ? params.prevClose
      : null;
  const iep =
    typeof params.preOpenIep === 'number' && Number.isFinite(params.preOpenIep) && params.preOpenIep > 0
      ? params.preOpenIep
      : null;
  const live =
    typeof params.livePrice === 'number' && Number.isFinite(params.livePrice) && params.livePrice > 0
      ? params.livePrice
      : null;
  const openPrice =
    typeof params.dayOpen === 'number' && Number.isFinite(params.dayOpen) && params.dayOpen > 0
      ? params.dayOpen
      : null;

  const volumePace = computeTimeAdjustedVolumePace({
    liveVolume: params.liveVolume,
    avg20dVolume: params.avg20dVolume,
    dateOverride: params.dateOverride,
  });

  const referencePrice =
    session.sessionWindow === 'PRE_MARKET' ? iep ?? live : live ?? iep;
  const gapBasisPrice = openPrice ?? iep ?? live;
  const gapPct =
    prevClose !== null && gapBasisPrice !== null
      ? Number((((gapBasisPrice - prevClose) / prevClose) * 100).toFixed(2))
      : null;
  const maxChaseCap = Number((params.idealEntry * 1.045).toFixed(2));
  const buyPocketHigh = Number((params.idealEntry * 1.015).toFixed(2));

  if (session.sessionWindow === 'WEEKEND' || session.sessionWindow === 'HOLIDAY') {
    if (params.hasWeekendCatalyst && params.weekendCatalystSentiment === 'NEGATIVE') {
      return {
        sessionWindow: session.sessionWindow,
        signal: 'PRICED_IN_RISK',
        label: 'Weekend Risk Alert',
        detail: 'Off-market negative filing detected; wait for 09:00–09:15 IST pre-open absorption before touching.',
        tone: 'rose',
        gapPct: null,
        projectedRvol: volumePace.projectedRvol,
      };
    }
    if (params.isSympathyPeer) {
      return {
        sessionWindow: session.sessionWindow,
        signal: 'SYMPATHY_WATCH',
        label: 'Monday Sympathy Watch',
        detail: 'Sector peer dropped material weekend news while this stock sits calmly near EOD base; track 09:08 IEP.',
        tone: 'blue',
        gapPct: null,
        projectedRvol: volumePace.projectedRvol,
      };
    }
    if (params.hasWeekendCatalyst && params.weekendCatalystSentiment === 'POSITIVE') {
      return {
        sessionWindow: session.sessionWindow,
        signal: 'PRE_OPEN_CATALYST_ALIGN',
        label: 'Weekend Catalyst · Watch 09:08 IEP',
        detail: 'Fresh weekend positive announcement on radar; confirm opening gap <= 4.5% above Ideal Entry at 09:08 IST.',
        tone: 'emerald',
        gapPct: null,
        projectedRvol: volumePace.projectedRvol,
      };
    }
    return {
      sessionWindow: session.sessionWindow,
      signal: 'WEEKEND_PREP',
      label: session.isWeekend ? 'Weekend Prep · EOD Validated' : 'Market Holiday · Prep Mode',
      detail: 'NSE/BSE closed; EOD institutional levels hold until 09:00 IST pre-market discovery.',
      tone: 'slate',
      gapPct: null,
      projectedRvol: volumePace.projectedRvol,
    };
  }

  if (session.sessionWindow === 'PRE_MARKET') {
    if (referencePrice !== null && referencePrice < params.stopLoss) {
      return {
        sessionWindow: session.sessionWindow,
        signal: 'STOPPED_OUT',
        label: 'Pre-Open Below Stop',
        detail: `Indicative price ₹${referencePrice.toFixed(2)} below stop-loss ₹${params.stopLoss.toFixed(2)} — avoid gap-down.`,
        tone: 'rose',
        gapPct,
        projectedRvol: null,
      };
    }
    if (referencePrice !== null && referencePrice > maxChaseCap) {
      return {
        sessionWindow: session.sessionWindow,
        signal: 'PRE_OPEN_EXTENDED_WAIT',
        label: 'Pre-Open Gap Extended',
        detail: `IEP ₹${referencePrice.toFixed(2)} (${gapPct !== null ? `${gapPct >= 0 ? '+' : ''}${gapPct}%` : ''}) above chase cap ₹${maxChaseCap} — let opening 15m settle.`,
        tone: 'amber',
        gapPct,
        projectedRvol: null,
      };
    }
    if (referencePrice !== null && (params.hasWeekendCatalyst || (gapPct !== null && gapPct >= 0.4))) {
      return {
        sessionWindow: session.sessionWindow,
        signal: 'PRE_OPEN_CATALYST_ALIGN',
        label: 'Pre-Open Gap Aligned',
        detail: `IEP ₹${referencePrice.toFixed(2)} holds inside safe entry envelope; watch 09:15–09:30 IST volume follow-through.`,
        tone: 'emerald',
        gapPct,
        projectedRvol: null,
      };
    }
    return {
      sessionWindow: session.sessionWindow,
      signal: 'WEEKEND_PREP',
      label: 'Pre-Market Discovery (09:00–09:15)',
      detail: 'NSE equilibrium discovery active; wait for 09:08–09:15 indicative price settle.',
      tone: 'slate',
      gapPct,
      projectedRvol: null,
    };
  }

  // OPEN or POST_MARKET evaluation when live price exists
  if (live !== null && live < params.stopLoss) {
    return {
      sessionWindow: session.sessionWindow,
      signal: 'STOPPED_OUT',
      label: 'Below Stop-Loss',
      detail: `Live ₹${live.toFixed(2)} < SL ₹${params.stopLoss.toFixed(2)} — skip entry.`,
      tone: 'rose',
      gapPct,
      projectedRvol: volumePace.projectedRvol,
    };
  }

  const projRvol = volumePace.projectedRvol;
  const holdingAboveOpen = openPrice === null || (live !== null && live >= openPrice * 0.996);

  if (gapPct !== null && gapPct >= 1.5 && projRvol !== null && projRvol < 0.9) {
    return {
      sessionWindow: session.sessionWindow,
      signal: 'GAP_AND_FADE_TRAP',
      label: 'Gap-Up Fade Trap Risk',
      detail: `Opened +${gapPct.toFixed(1)}% with weak ${projRvol}x pace RVOL — classic opening exhaustion without institutional follow-through.`,
      tone: 'rose',
      gapPct,
      projectedRvol: projRvol,
    };
  }

  if (
    gapPct !== null &&
    gapPct >= 1.2 &&
    live !== null &&
    live > maxChaseCap &&
    !holdingAboveOpen
  ) {
    return {
      sessionWindow: session.sessionWindow,
      signal: 'GAP_AND_FADE_TRAP',
      label: 'Gap & Fade Slippage',
      detail: `Extended gap (${gapPct >= 0 ? '+' : ''}${gapPct.toFixed(1)}%) slipping below open ₹${openPrice?.toFixed(2)} — avoid chasing.`,
      tone: 'rose',
      gapPct,
      projectedRvol: projRvol,
    };
  }

  if (
    live !== null &&
    gapPct !== null &&
    gapPct >= 0.8 &&
    live <= maxChaseCap &&
    holdingAboveOpen &&
    projRvol !== null &&
    projRvol >= 1.4
  ) {
    return {
      sessionWindow: session.sessionWindow,
      signal: 'GAP_AND_GO',
      label: `Gap & Go Confirmed (${projRvol}x Pace)`,
      detail: `Holding above open on ${projRvol}x projected RVOL inside safe buy envelope.`,
      tone: 'emerald',
      gapPct,
      projectedRvol: projRvol,
    };
  }

  if (live !== null && live > maxChaseCap) {
    return {
      sessionWindow: session.sessionWindow,
      signal: 'PRICED_IN_RISK',
      label: 'Extended / Priced-In',
      detail: `Trading > 4.5% above Ideal Entry ₹${params.idealEntry.toFixed(2)} — wait for intraday pullback.`,
      tone: 'amber',
      gapPct,
      projectedRvol: projRvol,
    };
  }

  if (live !== null && projRvol !== null && projRvol >= 1.5 && live <= maxChaseCap) {
    return {
      sessionWindow: session.sessionWindow,
      signal: 'FRESH_BREAKOUT_PACE',
      label: `Fresh Breakout Pace (${projRvol}x)`,
      detail: `Institutional intraday pace (${projRvol}x projected RVOL) active without overextension.`,
      tone: 'emerald',
      gapPct,
      projectedRvol: projRvol,
    };
  }

  if (params.isSympathyPeer && live !== null && live <= buyPocketHigh) {
    return {
      sessionWindow: session.sessionWindow,
      signal: 'SYMPATHY_WATCH',
      label: 'Sympathy Base Opportunity',
      detail: 'Sector catalyst active while peer remains calm inside buy zone.',
      tone: 'blue',
      gapPct,
      projectedRvol: projRvol,
    };
  }

  return {
    sessionWindow: session.sessionWindow,
    signal: 'BUY_IN_ZONE_HOLD',
    label: live !== null && live <= buyPocketHigh ? 'In Zone · Calm Hold' : 'Watch Pullback',
    detail:
      projRvol !== null
        ? `Intraday volume pacing ${projRvol}x around ₹${params.idealEntry.toFixed(2)} reference.`
        : `Price tracking near ₹${params.idealEntry.toFixed(2)} entry zone.`,
    tone: live !== null && live <= buyPocketHigh ? 'emerald' : 'slate',
    gapPct,
    projectedRvol: projRvol,
  };
}

