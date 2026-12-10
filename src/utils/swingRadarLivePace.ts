/**
 * swingRadarLivePace.ts
 *
 * Shortlist-Only Daytime Live Quote and Volume Pacing Engine for Swing Radar.
 * Strictly adheres to 0-Fabrication guidelines:
 * - Computes real time-adjusted projected full-day RVOL against Indian market curve (09:15 - 15:30 IST).
 * - Distinguishes between "Triggering with Hold" (high volume holding above entry) vs "Gap-Up Fade" (gap without volume pace).
 * - Reminds traders that intraday tick data lacks authoritative Delivery % until NSE Bhavcopy arrives ~18:00 IST.
 */

export interface MarketSessionInfo {
  isOpen: boolean;
  isPreMarket: boolean;
  isPostMarket: boolean;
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

  // NSE timings in minutes from midnight IST:
  // Pre-market: 09:00 (540) to 09:15 (555)
  // Normal session: 09:15 (555) to 15:30 (930) = 375 minutes
  const marketOpenMinute = 9 * 60 + 15; // 555
  const marketCloseMinute = 15 * 60 + 30; // 930
  const totalSessionMinutes = 375;

  if (isWeekend) {
    return {
      isOpen: false,
      isPreMarket: false,
      isPostMarket: true,
      elapsedMinutes: totalSessionMinutes,
      totalSessionMinutes,
      sessionDateIst,
      timeIst,
    };
  }

  const isPreMarket = currentMinuteOfDay >= 540 && currentMinuteOfDay < marketOpenMinute;
  const isOpen = currentMinuteOfDay >= marketOpenMinute && currentMinuteOfDay <= marketCloseMinute;
  const isPostMarket = currentMinuteOfDay > marketCloseMinute;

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
    elapsedMinutes,
    totalSessionMinutes,
    sessionDateIst,
    timeIst,
  };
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
  volumeStatus: 'SURGING' | 'ABOVE_AVERAGE' | 'NORMAL' | 'QUIET' | 'MARKET_CLOSED' | 'WAIT_FOR_MARKET';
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

  let volumeStatus: VolumePaceResult['volumeStatus'] = 'NORMAL';
  let statusBadge = 'Normal Pace';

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
