import type {
  DailyBhavRow,
  TurnaroundTopChartPoint,
  TurnaroundTopEvaluation,
  TurnaroundTopSessionCheck,
  TurnaroundTopStatus,
  UTurnChartPoint,
  UTurnEvaluation,
  UTurnSessionCheck,
  UTurnStatus,
} from '../src/types/trading.ts';
import {
  calculateEmaSeries,
  calculateMarketAlignedRvolSeries,
  calculateWilderRsiSeries,
} from './technicalIndicators.ts';
import { isNseTradingDay, loadNseTradingCalendar } from './liveFetcher.ts';
import {
  isTradeToTradeSeries,
  isUnknownOrConflictingSeries,
} from './deliveryClassifier.ts';

export interface UTurnOptions {
  symbol?: string;
  customPeakPrice?: number;
  correctionMode?: 'EPS_VALUATION' | 'PCT' | 'INR';
  epsPrev?: number | null;
  epsCurr?: number | null;
  epsPrevPeriod?: string;
  epsCurrPeriod?: string;
  avgPeRatio?: number | null;
  correctionPct?: number;
  correctionInr?: number;
  zoneTolerancePct?: number;
  marketSessionDates?: ReadonlyArray<string>;
  series?: string | null;
  isT2tSeries?: boolean;
  liquidityPass?: boolean;
}

const DAY_MS = 86_400_000;

function round2(n: number): number {
  return Number(n.toFixed(2));
}

function resolveUturnMarketSessionDates(
  history: ReadonlyArray<DailyBhavRow>,
  providedDates?: ReadonlyArray<string>
): string[] {
  if (providedDates && providedDates.length > 0) {
    return Array.from(new Set(providedDates.filter(Boolean))).sort();
  }
  const observed = history.map((r) => r.date).filter(Boolean).sort();
  if (observed.length === 0) return [];
  const startIso = observed[0];
  const endIso = observed[observed.length - 1];
  const startMs = Date.parse(`${startIso}T00:00:00Z`);
  const endMs = Date.parse(`${endIso}T00:00:00Z`);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs > endMs) {
    return Array.from(new Set(observed));
  }
  const cal = loadNseTradingCalendar();
  const out = new Set<string>(observed);
  for (let ms = startMs; ms <= endMs; ms += DAY_MS) {
    const iso = new Date(ms).toISOString().slice(0, 10);
    if (isNseTradingDay(iso, cal)) out.add(iso);
  }
  return Array.from(out).sort();
}

function computeBarClv(b: DailyBhavRow & { close: number }): number | null {
  if (b.high !== null && b.low !== null && b.high > b.low) {
    return (b.close - b.low) / (b.high - b.low);
  }
  return null;
}

function isCircuitLockedPriceBar(b: DailyBhavRow & { close: number }): boolean {
  return (
    typeof b.high === 'number' &&
    typeof b.low === 'number' &&
    Number.isFinite(b.high) &&
    Number.isFinite(b.low) &&
    b.high > 0 &&
    b.low > 0 &&
    b.high === b.low
  );
}

function isTradedNonCircuitBar(b: DailyBhavRow & { close: number }): boolean {
  return (
    typeof b.volume === 'number' &&
    Number.isFinite(b.volume) &&
    b.volume > 0 &&
    !isCircuitLockedPriceBar(b)
  );
}

function isBarBullishCandle(
  b: DailyBhavRow & { close: number },
  prevClose: number | null,
  clv: number | null
): boolean {
  if (b.open !== null && b.open > 0) {
    if (b.close <= b.open) return false;
    const upVsPrev = prevClose !== null && prevClose > 0 && b.close > prevClose;
    const upperRangeClose = clv !== null && clv >= 0.55;
    return upVsPrev || upperRangeClose;
  }
  return prevClose !== null && prevClose > 0 && b.close > prevClose && (clv === null || clv >= 0.5);
}

function isBarReclaim(
  b: DailyBhavRow & { close: number },
  prevBar: (DailyBhavRow & { close: number }) | null,
  isBullish: boolean,
  clv: number | null
): boolean {
  if (!prevBar || !isBullish) return false;
  if (b.close <= prevBar.close) return false;
  if (prevBar.high !== null && prevBar.high > 0) {
    if (b.close >= prevBar.high) return true;
    if (prevBar.low !== null && prevBar.low > 0) {
      const midpoint = (prevBar.high + prevBar.low) / 2;
      return b.close >= midpoint && (clv === null || clv >= 0.55);
    }
  }
  return true;
}

function evaluateBarRsiMomentum(
  rsi: number | null,
  prevRsi: number | null
): boolean | null {
  if (rsi === null) return null;
  // Reject oversold bars where RSI is still falling or fails to turn upward
  if (rsi < 30 && (prevRsi === null || rsi <= prevRsi)) {
    return false;
  }
  // Below 25 requires a clear upward inflection (+2 RSI pts) rather than a dead-cat tick
  if (rsi < 25 && prevRsi !== null && rsi - prevRsi < 2) {
    return false;
  }
  return true;
}

export function evaluateUTurnConfirmation(
  history: DailyBhavRow[],
  options?: UTurnOptions
): UTurnEvaluation | null {
  const valid = history.filter(
    (d): d is DailyBhavRow & { close: number } => d.close !== null && d.close > 0
  );
  if (valid.length < 2) return null;

  const symbol = (options?.symbol || valid[0].symbol || '').trim().toUpperCase();
  const lastIdx = valid.length - 1;
  const latestBar = valid[lastIdx];
  const latestClose = latestBar.close;

  const zoneTolerancePct =
    typeof options?.zoneTolerancePct === 'number' && options.zoneTolerancePct === 3 ? 3 : 2;
  const tolFrac = zoneTolerancePct / 100;

  // Series & liquidity eligibility context (defaults to eligible when omitted in standalone calls)
  const hasT2tOrInvalidSeries =
    Boolean(options?.isT2tSeries) ||
    (options?.series !== undefined &&
      (isTradeToTradeSeries(options.series) || isUnknownOrConflictingSeries(options.series)));
  const seriesEligible = !hasT2tOrInvalidSeries;
  const liquidityEligible = options?.liquidityPass !== false;
  const seriesLiquidityPass = seriesEligible && liquidityEligible;

  // Precompute NSE calendar-aligned RVOL, Wilder RSI(14), and SMA-seeded EMA(21)
  const marketSessionDates = resolveUturnMarketSessionDates(
    history,
    options?.marketSessionDates
  );
  const rvolMap = calculateMarketAlignedRvolSeries(history, marketSessionDates, 20);
  const rvolSeries: Array<number | null> = valid.map((b) => rvolMap.get(b.date) ?? null);

  const closes = valid.map((b) => b.close);
  const rsiSeries = calculateWilderRsiSeries(closes, 14);
  const ema21Series = calculateEmaSeries(closes, 21);

  const rsi14LatestRaw = rsiSeries[lastIdx];
  const rsi14Latest = rsi14LatestRaw !== null ? round2(rsi14LatestRaw) : null;
  const ema21LatestRaw = ema21Series[lastIdx];
  const ema21Latest = ema21LatestRaw !== null ? round2(ema21LatestRaw) : null;
  const aboveEma21 = ema21Latest !== null ? latestClose > ema21Latest : null;

  // Auto-detect Peak Price & Date from cached window (take latest occurrence if tied)
  let autoPeakIdx = 0;
  let autoPeakPrice = -1;
  for (let i = 0; i < valid.length; i++) {
    const h = valid[i].high ?? valid[i].close;
    if (h >= autoPeakPrice) {
      autoPeakPrice = h;
      autoPeakIdx = i;
    }
  }

  const hasCustomPeak =
    typeof options?.customPeakPrice === 'number' &&
    Number.isFinite(options.customPeakPrice) &&
    options.customPeakPrice > 0;

  const isCustomPeak =
    hasCustomPeak && Math.abs((options!.customPeakPrice as number) - autoPeakPrice) > 0.01;

  const peakPrice = isCustomPeak ? (options!.customPeakPrice as number) : autoPeakPrice;

  // Find peak anchor index when custom peak sits inside window; if above window max (e.g. 52W peak), scan entire window
  let peakIdx = autoPeakIdx;
  let peakDate = valid[autoPeakIdx].date;
  let scanStartIdx = autoPeakIdx + 1;

  if (isCustomPeak) {
    if (peakPrice > autoPeakPrice * 1.01) {
      peakIdx = 0;
      peakDate = 'External / Prior Peak';
      scanStartIdx = 0;
    } else {
      let matchedIdx = -1;
      for (let i = valid.length - 1; i >= 0; i--) {
        const h = valid[i].high ?? valid[i].close;
        if (h >= peakPrice * 0.995) {
          matchedIdx = i;
          break;
        }
      }
      if (matchedIdx >= 0) {
        peakIdx = matchedIdx;
        peakDate = valid[matchedIdx].date;
        scanStartIdx = matchedIdx + 1;
      } else {
        peakIdx = 0;
        peakDate = valid[0].date;
        scanStartIdx = 0;
      }
    }
  }

  const epsPrev =
    typeof options?.epsPrev === 'number' && Number.isFinite(options.epsPrev)
      ? round2(options.epsPrev)
      : null;
  const epsCurr =
    typeof options?.epsCurr === 'number' && Number.isFinite(options.epsCurr)
      ? round2(options.epsCurr)
      : null;
  const avgPeRatio =
    typeof options?.avgPeRatio === 'number' &&
    Number.isFinite(options.avgPeRatio) &&
    options.avgPeRatio > 0
      ? round2(options.avgPeRatio)
      : null;
  const epsPrevPeriod = options?.epsPrevPeriod || '';
  const epsCurrPeriod = options?.epsCurrPeriod || '';
  const epsDrop = epsPrev !== null && epsCurr !== null ? round2(epsPrev - epsCurr) : null;

  const requestedMode = options?.correctionMode;
  const correctionMode: 'EPS_VALUATION' | 'PCT' | 'INR' =
    requestedMode === 'EPS_VALUATION' || requestedMode === 'INR' || requestedMode === 'PCT'
      ? requestedMode
      : 'EPS_VALUATION';
  const uTurnBasis: 'EPS_PE' | 'PCT_10' | 'INR' =
    correctionMode === 'EPS_VALUATION'
      ? 'EPS_PE'
      : correctionMode === 'INR'
        ? 'INR'
        : 'PCT_10';

  let expectedCorrectionPct: number;
  let expectedCorrectionInr: number;
  let noEpsDropInData = false;

  if (correctionMode === 'EPS_VALUATION') {
    if (epsDrop !== null && epsDrop > 0 && avgPeRatio !== null && avgPeRatio > 0) {
      const rawCorr = epsDrop * avgPeRatio;
      expectedCorrectionInr = Math.min(peakPrice * 0.9, Math.max(0, rawCorr));
      expectedCorrectionPct = (expectedCorrectionInr / peakPrice) * 100;
    } else {
      noEpsDropInData = true;
      expectedCorrectionInr = 0;
      expectedCorrectionPct = 0;
    }
  } else if (correctionMode === 'INR') {
    const rawInr =
      typeof options?.correctionInr === 'number' && Number.isFinite(options.correctionInr)
        ? options.correctionInr
        : peakPrice * 0.1;
    expectedCorrectionInr = Math.min(peakPrice * 0.9, Math.max(0.05, rawInr));
    expectedCorrectionPct = (expectedCorrectionInr / peakPrice) * 100;
  } else {
    const rawPct =
      typeof options?.correctionPct === 'number' && Number.isFinite(options.correctionPct)
        ? options.correctionPct
        : 10;
    expectedCorrectionPct = Math.min(90, Math.max(1, rawPct));
    expectedCorrectionInr = peakPrice * (expectedCorrectionPct / 100);
  }

  const uTurnTarget = Math.max(0.05, peakPrice - expectedCorrectionInr);
  const zoneLow = uTurnTarget * (1 - tolFrac);
  const zoneHigh = uTurnTarget * (1 + tolFrac);
  const distFromTargetPct = ((latestClose - uTurnTarget) / uTurnTarget) * 100;
  const inTargetZoneNow = !noEpsDropInData && latestClose >= zoneLow && latestClose <= zoneHigh;

  const barTouchesZone = (b: DailyBhavRow & { close: number }): boolean => {
    const lo = b.low ?? b.close;
    const hi = b.high ?? b.close;
    return (b.close >= zoneLow && b.close <= zoneHigh) || (lo <= zoneHigh && hi >= zoneLow);
  };

  // Track post-peak swing low
  let swingLowAfterPeak: number | null = null;
  if (scanStartIdx < valid.length) {
    let minLow = Infinity;
    for (let i = scanStartIdx; i < valid.length; i++) {
      const l = valid[i].low ?? valid[i].close;
      if (l < minLow) minLow = l;
    }
    if (Number.isFinite(minLow)) swingLowAfterPeak = round2(minLow);
  } else {
    swingLowAfterPeak = round2(latestBar.low ?? latestBar.close);
  }

  // Scan sessions after Peak to locate first entry into Target Zone (only when a valid target exists)
  let zoneTouchIdx: number | null = null;
  if (!noEpsDropInData) {
    for (let i = Math.min(scanStartIdx, valid.length); i < valid.length; i++) {
      if (barTouchesZone(valid[i])) {
        zoneTouchIdx = i;
        break;
      }
    }
  }

  const touchedTargetZone = !noEpsDropInData && zoneTouchIdx !== null;
  const latestRvol = rvolSeries[lastIdx];
  const latestDelivPer = latestBar.delivPer;

  // Compute swing low from support-holding bars in zone to anchor explicit stop-loss / invalidation price
  let zoneSwingLow: number | null = null;
  if (!noEpsDropInData && zoneTouchIdx !== null) {
    let minL = Infinity;
    for (let i = zoneTouchIdx; i < valid.length; i++) {
      if (valid[i].close >= zoneLow) {
        const l = valid[i].low ?? valid[i].close;
        if (l < minL) minL = l;
      }
    }
    if (Number.isFinite(minL)) zoneSwingLow = minL;
  }

  const stopLoss: number | null = noEpsDropInData
    ? null
    : zoneSwingLow !== null
      ? round2(
          Math.max(
            0.05,
            Math.min(zoneLow * 0.985, Math.max(zoneLow * 0.95, zoneSwingLow * 0.995))
          )
        )
      : round2(Math.max(0.05, zoneLow * 0.985));

  const hasHigherLowAt = (idx: number): boolean => {
    if (idx < 1) return true;
    const curr = valid[idx];
    const currLow = curr.low ?? curr.close;
    const prev1Low = valid[idx - 1].low ?? valid[idx - 1].close;
    const priorMinLow =
      idx >= 2
        ? Math.min(prev1Low, valid[idx - 2].low ?? valid[idx - 2].close)
        : prev1Low;
    return currLow >= priorMinLow && curr.close > valid[idx - 1].close;
  };

  // Evaluate all sessions from zoneTouchIdx onward (touch day + subsequent sessions)
  const subsequentSessions: UTurnSessionCheck[] = [];
  let triggerIdx: number | null = null;
  let sawBreakInScan = false;
  let latestGuardRejection: string | null = null;
  let anyReclaimConfirmed = false;

  if (!noEpsDropInData && zoneTouchIdx !== null) {
    for (let i = zoneTouchIdx; i < valid.length; i++) {
      const b = valid[i];
      const prevBar = i > 0 ? valid[i - 1] : null;
      const prevC = prevBar ? prevBar.close : b.prevClose;
      const changePct = prevC && prevC > 0 ? ((b.close - prevC) / prevC) * 100 : null;
      const rvol = rvolSeries[i];
      const rsi = rsiSeries[i];
      const prevRsi = i > 0 ? rsiSeries[i - 1] : null;
      const clv = computeBarClv(b);
      const isBullishCandle = isBarBullishCandle(b, prevC, clv);
      const reclaimBar = isBarReclaim(b, prevBar, isBullishCandle, clv);
      const barMomentumOk = evaluateBarRsiMomentum(rsi, prevRsi);
      const tradedBar = isTradedNonCircuitBar(b);

      const inZone = barTouchesZone(b);
      const delivOk = (b.delivPer ?? 0) >= 60;
      const rvolOk = (rvol ?? 0) >= 1.5;
      const baseSignalMet = inZone && delivOk && rvolOk && tradedBar;

      let guardFailureReason: string | null = null;
      if (baseSignalMet) {
        if (!isBullishCandle) {
          guardFailureReason = 'Red/distribution candle rejected';
        } else if (barMomentumOk === false) {
          guardFailureReason = 'RSI(14) oversold freefall';
        } else if (sawBreakInScan && (!reclaimBar || !hasHigherLowAt(i))) {
          guardFailureReason = 'Prior zone breach — awaiting higher-low reclaim';
        }
      }

      const techTriggerMet = baseSignalMet && guardFailureReason === null;

      if (i > zoneTouchIdx && b.close < zoneLow) {
        sawBreakInScan = true;
        // A zone breakdown invalidates any earlier trigger on the old leg
        triggerIdx = null;
        anyReclaimConfirmed = false;
      }

      if (techTriggerMet && triggerIdx === null) {
        triggerIdx = i;
      }

      if (triggerIdx !== null && i >= triggerIdx && b.close >= zoneLow) {
        if (reclaimBar || (i > triggerIdx && b.close > valid[triggerIdx].close && isBullishCandle)) {
          anyReclaimConfirmed = true;
        }
      }

      if (i === lastIdx && guardFailureReason) {
        latestGuardRejection = guardFailureReason;
      }

      let action: UTurnSessionCheck['action'];
      if (b.close < zoneLow) {
        action = 'BROKE_BELOW';
      } else if (techTriggerMet && b.close >= zoneLow && b.close <= zoneHigh) {
        action = 'IN_ZONE_TRIGGER';
      } else if (b.close > zoneHigh) {
        action = 'BOUNCED_ABOVE';
      } else if (i === zoneTouchIdx) {
        action = 'IN_ZONE';
      } else {
        action = 'HELD_SUPPORT';
      }

      subsequentSessions.push({
        date: b.date,
        open: b.open,
        high: b.high,
        low: b.low,
        close: round2(b.close),
        changePct: changePct !== null ? round2(changePct) : null,
        delivPer: b.delivPer !== null ? round2(b.delivPer) : null,
        rvol: rvol !== null ? round2(rvol) : null,
        vsTargetPct: round2(((b.close - uTurnTarget) / uTurnTarget) * 100),
        inZone,
        techTriggerMet,
        isBullishCandle,
        clv: clv !== null ? round2(clv) : null,
        rsi14: rsi !== null ? round2(rsi) : null,
        reclaimBar,
        guardFailureReason,
        action,
      });
    }
  }

  const afterTouch = subsequentSessions.slice(1);
  const subsequentSessionsCount = afterTouch.length;
  const heldSessionsCount = afterTouch.filter((s) => s.close >= zoneLow).length;
  const brokeSessionsCount = afterTouch.filter((s) => s.close < zoneLow).length;

  const lowestCloseAfterZone =
    afterTouch.length > 0 ? round2(Math.min(...afterTouch.map((s) => s.close))) : null;
  const highestCloseAfterZone =
    afterTouch.length > 0 ? round2(Math.max(...afterTouch.map((s) => s.close))) : null;
  const bounceFromTargetPct =
    subsequentSessions.length > 0
      ? round2(((latestClose - uTurnTarget) / uTurnTarget) * 100)
      : null;

  // Determine Reference Delivery & RVOL (trigger session if fired, else latest session)
  const triggerBar = triggerIdx !== null ? valid[triggerIdx] : null;
  const triggerRvol = triggerIdx !== null ? rvolSeries[triggerIdx] : null;
  const refDeliv = triggerBar ? triggerBar.delivPer : latestDelivPer;
  const refRvol = triggerBar ? triggerRvol : latestRvol;

  const latestPrevBar = lastIdx > 0 ? valid[lastIdx - 1] : null;
  const latestPrevClose = latestPrevBar ? latestPrevBar.close : latestBar.prevClose;
  const latestClv = computeBarClv(latestBar);
  const isLatestBullish = isBarBullishCandle(latestBar, latestPrevClose, latestClv);
  const latestReclaimBar = isBarReclaim(latestBar, latestPrevBar, isLatestBullish, latestClv);
  const latestMomentumOk = evaluateBarRsiMomentum(
    rsiSeries[lastIdx],
    lastIdx > 0 ? rsiSeries[lastIdx - 1] : null
  );
  const latestTraded = isTradedNonCircuitBar(latestBar);

  // Higher-low / trigger follow-through structure guard
  let structureHigherLowPass: boolean | null = null;
  let staleTrigger = false;
  if (!noEpsDropInData && zoneTouchIdx !== null) {
    if (latestClose < zoneLow || (stopLoss !== null && latestClose < stopLoss)) {
      structureHigherLowPass = false;
    } else if (triggerIdx !== null) {
      const trigBar = valid[triggerIdx];
      const trigLow = trigBar.low ?? trigBar.close;
      const closedBelowTrigLow = valid
        .slice(triggerIdx + 1)
        .some((x) => x.close < trigLow);
      const threeBarFallingKnife =
        lastIdx >= 2 &&
        valid[lastIdx].close < valid[lastIdx - 1].close &&
        valid[lastIdx - 1].close < valid[lastIdx - 2].close &&
        (valid[lastIdx].low ?? valid[lastIdx].close) <
          (valid[lastIdx - 1].low ?? valid[lastIdx - 1].close) &&
        (valid[lastIdx - 1].low ?? valid[lastIdx - 1].close) <
          (valid[lastIdx - 2].low ?? valid[lastIdx - 2].close);

      const sessionsSinceTrigger = lastIdx - triggerIdx;
      staleTrigger =
        sessionsSinceTrigger >= 10 &&
        latestClose < trigBar.close &&
        latestClose <= zoneHigh &&
        (aboveEma21 === false || !isLatestBullish);

      structureHigherLowPass = !closedBelowTrigLow && !threeBarFallingKnife;
    } else if (brokeSessionsCount > 0) {
      structureHigherLowPass = false;
    } else if (afterTouch.length > 0) {
      structureHigherLowPass = latestClose >= zoneLow;
    }
  }

  // Latest RSI(14) momentum recovery check
  let momentumRecoveryPass: boolean | null = null;
  if (rsi14LatestRaw !== null) {
    const prevRsiRaw = lastIdx > 0 ? rsiSeries[lastIdx - 1] : null;
    if (latestMomentumOk === false) {
      momentumRecoveryPass = false;
    } else if (rsi14LatestRaw < 35 && prevRsiRaw !== null && rsi14LatestRaw < prevRsiRaw - 2) {
      momentumRecoveryPass = false;
    } else {
      momentumRecoveryPass = true;
    }
  }

  const bullishCandlePass = triggerBar
    ? isBarBullishCandle(
        triggerBar,
        triggerIdx! > 0 ? valid[triggerIdx! - 1].close : triggerBar.prevClose,
        computeBarClv(triggerBar)
      )
    : isLatestBullish;

  const deliveryPass = (refDeliv ?? 0) >= 60;
  const rvolPass = (refRvol ?? 0) >= 1.5;
  const targetZonePass = !noEpsDropInData && (inTargetZoneNow || touchedTargetZone);
  const subsequentSupportPass: boolean | null =
    afterTouch.length > 0
      ? triggerIdx !== null
        ? valid.slice(triggerIdx + 1).every((x) => x.close >= zoneLow) &&
          latestClose >= zoneLow &&
          structureHigherLowPass !== false
        : brokeSessionsCount === 0 && latestClose >= zoneLow
      : null;

  const reclaimConfirmed =
    anyReclaimConfirmed ||
    (triggerIdx === lastIdx && latestReclaimBar) ||
    (afterTouch.length > 0 && latestClose > zoneHigh && isLatestBullish);

  const latestTechTriggerMet =
    inTargetZoneNow &&
    (latestDelivPer ?? 0) >= 60 &&
    (latestRvol ?? 0) >= 1.5 &&
    latestTraded &&
    isLatestBullish &&
    latestMomentumOk !== false &&
    (!sawBreakInScan || (latestReclaimBar && hasHigherLowAt(lastIdx)));

  const contextNotes: string[] = [];
  if (!seriesEligible) {
    contextNotes.push(
      `Non-EQ/T2T series (${options?.series || 'T2T'}) — U-Turn confirmation capped`
    );
  }
  if (!liquidityEligible) {
    contextNotes.push('Below ₹1.5 Cr liquidity threshold — U-Turn confirmation capped');
  }
  if (uTurnBasis === 'PCT_10') {
    contextNotes.push('10% pullback technical fallback (EPS×PE unavailable)');
  }
  const contextWarning = contextNotes.length > 0 ? contextNotes.join('; ') : null;

  const sessionsAfterActiveTrigger = triggerIdx !== null ? lastIdx - triggerIdx : 0;

  let status: UTurnStatus;
  let verdictLabel: string;
  let verdictDetail: string;

  if (noEpsDropInData) {
    status = 'INSUFFICIENT_DATA';
    if (epsPrev === null || epsCurr === null || avgPeRatio === null) {
      verdictLabel = 'EPS / PE Data Unavailable for Valuation Formula';
      verdictDetail =
        'Quarterly EPS or Average PE is not available yet. Click "Fetch Live EPS & PE", enter EPS Prev / EPS Curr / Avg PE manually, or switch to % Drop mode.';
    } else {
      verdictLabel = `No Quarterly EPS Drop (EPS ${epsPrev.toFixed(2)} -> ${epsCurr.toFixed(2)})`;
      verdictDetail = `Latest quarter EPS did not decline (${epsPrevPeriod || 'Prev'} ₹${epsPrev.toFixed(2)} -> ${epsCurrPeriod || 'Curr'} ₹${epsCurr.toFixed(2)}), so EPS Drop = ₹0.00. Enter a prior peak-quarter EPS manually or switch to % Drop mode.`;
    }
  } else if (latestClose < zoneLow || (stopLoss !== null && latestClose < stopLoss)) {
    status = 'BROKEN_DOWN';
    verdictLabel = `Zone Broken Down (Invalidation < ₹${(stopLoss ?? zoneLow).toFixed(2)})`;
    verdictDetail = `Latest close ₹${latestClose.toFixed(2)} slipped below Zone Low ₹${zoneLow.toFixed(2)} / Stop ₹${(stopLoss ?? zoneLow).toFixed(2)} (${distFromTargetPct.toFixed(1)}% vs Target). Support failed — avoid catching falling knife.`;
  } else if (!touchedTargetZone) {
    status = 'ABOVE_ZONE';
    verdictLabel = 'Above Target Zone (Pullback Pending)';
    verdictDetail = `Price (₹${latestClose.toFixed(2)}) is +${distFromTargetPct.toFixed(1)}% above U-Turn Target ₹${uTurnTarget.toFixed(2)}. Wait for correction into ₹${zoneLow.toFixed(2)}–₹${zoneHigh.toFixed(2)} zone.`;
  } else if (afterTouch.length === 0) {
    if (latestTechTriggerMet && seriesLiquidityPass) {
      status = 'ACTIVE_TRIGGER';
      verdictLabel = 'Active Bullish U-Turn Trigger — Check Next Sessions';
      verdictDetail = `Bullish green candle entered ±${zoneTolerancePct}% Target Zone (₹${zoneLow.toFixed(2)}–₹${zoneHigh.toFixed(2)}) with Delivery ${latestDelivPer?.toFixed(1)}% (>=60%) & RVOL ${latestRvol?.toFixed(2)}x (>=1.5x). Stop-Loss ₹${(stopLoss ?? zoneLow * 0.985).toFixed(2)}; verify next session holds above ₹${zoneLow.toFixed(2)}.`;
    } else if (latestTechTriggerMet && !seriesLiquidityPass) {
      status = 'IN_ZONE';
      verdictLabel = 'In Zone (T2T / Low-Liquidity Cap)';
      verdictDetail = `Technical trigger aligned inside ₹${zoneLow.toFixed(2)}–₹${zoneHigh.toFixed(2)}, but ${!seriesEligible ? `non-EQ/T2T series (${options?.series || 'T2T'})` : 'low liquidity (<₹1.5 Cr)'} blocks high-conviction trigger.`;
    } else {
      status = 'IN_ZONE';
      verdictLabel = latestGuardRejection
        ? `In Target Zone — ${latestGuardRejection}`
        : `In Target Zone (±${zoneTolerancePct}%) — Awaiting Bullish Reclaim & Deliv/RVOL`;
      verdictDetail = latestGuardRejection
        ? `Price touched ₹${latestClose.toFixed(2)} with volume/delivery, but ${latestGuardRejection.toLowerCase()}. Wait for a green bullish reversal bar holding >= ₹${zoneLow.toFixed(2)}.`
        : `Price touched Target Zone today (₹${latestClose.toFixed(2)}); confirm green bullish candle, Delivery >=60%, RVOL >=1.5x, and hold above ₹${zoneLow.toFixed(2)}.`;
    }
  } else if (latestTechTriggerMet && triggerIdx === lastIdx) {
    if (!seriesLiquidityPass) {
      status = 'IN_ZONE';
      verdictLabel = 'In Zone (T2T / Low-Liquidity Cap)';
      verdictDetail = `Bullish reclaim inside ₹${zoneLow.toFixed(2)}–₹${zoneHigh.toFixed(2)} capped due to ${!seriesEligible ? `non-EQ/T2T series (${options?.series || 'T2T'})` : 'below-threshold liquidity'}.`;
    } else {
      status = 'ACTIVE_TRIGGER';
      verdictLabel =
        brokeSessionsCount > 0
          ? 'Higher-Low Reclaim Trigger After Breach — Verify Follow-Through'
          : 'Active Bullish U-Turn Trigger — Check Next Sessions';
      verdictDetail =
        brokeSessionsCount > 0
          ? `After ${brokeSessionsCount} prior close(s) below ₹${zoneLow.toFixed(2)}, latest session fired a higher-low bullish reclaim with Deliv ${latestDelivPer?.toFixed(1)}% & RVOL ${latestRvol?.toFixed(2)}x. Stop-Loss ₹${(stopLoss ?? zoneLow * 0.985).toFixed(2)}; confirm follow-through.`
          : `Latest session fired bullish reversal inside Target Zone (Deliv ${latestDelivPer?.toFixed(1)}%, RVOL ${latestRvol?.toFixed(2)}x). Stop-Loss ₹${(stopLoss ?? zoneLow * 0.985).toFixed(2)}; verify next session holds >= ₹${zoneLow.toFixed(2)}.`;
    }
  } else if (triggerIdx !== null && sessionsAfterActiveTrigger >= 1) {
    if (!seriesLiquidityPass) {
      status = 'SUPPORT_HOLD';
      verdictLabel = 'Support Held — Capped by Series / Liquidity';
      verdictDetail = `Held >= ₹${zoneLow.toFixed(2)} after trigger on ${valid[triggerIdx].date}, but ${!seriesEligible ? `non-EQ/T2T series (${options?.series || 'T2T'})` : 'low liquidity (<₹1.5 Cr)'} prevents full confirmation.`;
    } else if (structureHigherLowPass === false) {
      status = 'SUPPORT_HOLD';
      verdictLabel = 'Trigger Low Breached — Awaiting Fresh Bullish Reclaim';
      verdictDetail = `Held >= ₹${zoneLow.toFixed(2)}, but price slipped below trigger candle low ₹${(valid[triggerIdx].low ?? valid[triggerIdx].close).toFixed(2)} or formed consecutive lower lows. Wait for a fresh green reclaim.`;
    } else if (momentumRecoveryPass === false) {
      status = 'SUPPORT_HOLD';
      verdictLabel = 'Support Held — RSI(14) Oversold Weakness';
      verdictDetail = `Held >= ₹${zoneLow.toFixed(2)} after ${valid[triggerIdx].date}, but RSI(14) (${rsi14Latest?.toFixed(1) ?? '—'}) has not stabilized out of oversold weakness.`;
    } else if (staleTrigger) {
      status = 'SUPPORT_HOLD';
      verdictLabel = 'Stale Trigger — Weak Follow-Through';
      verdictDetail = `Trigger on ${valid[triggerIdx].date} (${sessionsAfterActiveTrigger} sessions ago) lacked follow-through above trigger close ₹${valid[triggerIdx].close.toFixed(2)}. Wait for fresh reclaim.`;
    } else {
      status = 'CONFIRMED_SUPPORT';
      verdictLabel = 'U-Turn Confirmed (Bullish Reclaim + Support Held)';
      verdictDetail = `Touched zone on ${valid[zoneTouchIdx!].date}, fired bullish trigger (Deliv ${refDeliv?.toFixed(1)}% & RVOL ${refRvol?.toFixed(2)}x) on ${valid[triggerIdx].date}, and held >= ₹${zoneLow.toFixed(2)} with Stop ₹${(stopLoss ?? zoneLow * 0.985).toFixed(2)} (${bounceFromTargetPct !== null && bounceFromTargetPct >= 0 ? '+' : ''}${bounceFromTargetPct?.toFixed(1)}% vs target).`;
    }
  } else if (brokeSessionsCount > 0) {
    if (inTargetZoneNow) {
      status = 'IN_ZONE';
      verdictLabel = latestGuardRejection
        ? `Prior Breach — ${latestGuardRejection}`
        : 'In Zone After Prior Breach — Awaiting Higher-Low Reclaim';
      verdictDetail = latestGuardRejection
        ? `Price had ${brokeSessionsCount} close(s) below ₹${zoneLow.toFixed(2)}; ${latestGuardRejection.toLowerCase()}. Needs a higher-low green reclaim with Deliv >=60% & RVOL >=1.5x.`
        : `Price had ${brokeSessionsCount} close(s) below ₹${zoneLow.toFixed(2)} after touching zone on ${valid[zoneTouchIdx!].date}. Needs higher-low bullish reclaim with Deliv >=60% & RVOL >=1.5x.`;
    } else {
      status = 'BROKEN_DOWN';
      verdictLabel = 'Prior Support Breached Below Zone';
      verdictDetail = `After touching Target Zone on ${valid[zoneTouchIdx!].date}, ${brokeSessionsCount} of ${subsequentSessionsCount} subsequent session(s) closed below ₹${zoneLow.toFixed(2)} without a confirmed higher-low reclaim.`;
    }
  } else if (valid.length < 5 || latestRvol === null) {
    status = 'IN_ZONE';
    verdictLabel = 'In Zone — Awaiting >=5 Sessions & RVOL Baseline';
    verdictDetail = `Held >= ₹${zoneLow.toFixed(2)} across ${valid.length} session(s), but insufficient trading history/RVOL baseline (${valid.length}/20 sessions) to classify as Support Hold.`;
  } else {
    status = 'SUPPORT_HOLD';
    verdictLabel = latestGuardRejection
      ? `Support Held — ${latestGuardRejection}`
      : 'Price Support Held — Awaiting Bullish Deliv/RVOL Trigger';
    verdictDetail = latestGuardRejection
      ? `Held >= ₹${zoneLow.toFixed(2)} across ${subsequentSessionsCount} session(s) since ${valid[zoneTouchIdx!].date}, but trigger blocked (${latestGuardRejection.toLowerCase()}).`
      : `Held >= ₹${zoneLow.toFixed(2)} across ${subsequentSessionsCount} subsequent session(s) since ${valid[zoneTouchIdx!].date}, without an aligned bullish candle + Deliv >=60% + RVOL >=1.5x trigger.`;
  }

  // Build trajectory chart points from just before Peak through latest session
  const chartStart = Math.max(0, peakIdx - 2);
  const subByDate = new Map(subsequentSessions.map((s) => [s.date, s]));
  const chartPoints: UTurnChartPoint[] = [];
  for (let i = chartStart; i < valid.length; i++) {
    const b = valid[i];
    const sub = subByDate.get(b.date);
    chartPoints.push({
      date: b.date,
      close: round2(b.close),
      high: round2(b.high ?? b.close),
      low: round2(b.low ?? b.close),
      delivPer: b.delivPer !== null ? round2(b.delivPer) : null,
      rvol: rvolSeries[i] !== null ? round2(rvolSeries[i]!) : null,
      isPeak: i === peakIdx && !isCustomPeak,
      isZoneTouch: i === zoneTouchIdx,
      action: sub ? sub.action : 'PRE_ZONE',
    });
  }

  return {
    symbol,
    latestDate: latestBar.date,
    latestClose: round2(latestClose),
    peakPrice: round2(peakPrice),
    peakDate,
    isCustomPeak,
    correctionMode,
    uTurnBasis,
    epsPrev,
    epsCurr,
    epsPrevPeriod,
    epsCurrPeriod,
    epsDrop,
    avgPeRatio,
    noEpsDropInData,
    zoneTolerancePct,
    expectedCorrectionPct: round2(expectedCorrectionPct),
    expectedCorrectionInr: round2(expectedCorrectionInr),
    uTurnTarget: round2(uTurnTarget),
    zoneLow: round2(zoneLow),
    zoneHigh: round2(zoneHigh),
    stopLoss,
    invalidationPrice: stopLoss,
    swingLowAfterPeak,
    rsi14Latest,
    ema21Latest,
    aboveEma21,
    reclaimConfirmed,
    seriesEligible,
    liquidityEligible,
    contextWarning,
    distFromTargetPct: round2(distFromTargetPct),
    inTargetZoneNow,
    touchedTargetZone,
    zoneTouchDate: zoneTouchIdx !== null ? valid[zoneTouchIdx].date : null,
    triggerDate: triggerBar ? triggerBar.date : null,
    triggerDelivPer: refDeliv !== null ? round2(refDeliv) : null,
    triggerRvol: refRvol !== null ? round2(refRvol) : null,
    latestDelivPer: latestDelivPer !== null ? round2(latestDelivPer) : null,
    latestRvol: latestRvol !== null ? round2(latestRvol) : null,
    gates: {
      targetZonePass,
      deliveryPass,
      rvolPass,
      subsequentSupportPass,
      bullishCandlePass,
      momentumRecoveryPass,
      structureHigherLowPass,
      reclaimPass: reclaimConfirmed,
      seriesLiquidityPass,
    },
    subsequentSessionsCount,
    heldSessionsCount,
    brokeSessionsCount,
    lowestCloseAfterZone,
    highestCloseAfterZone,
    bounceFromTargetPct,
    status,
    verdictLabel,
    verdictDetail,
    subsequentSessions,
    chartPoints,
  };
}

export function hasAutomaticTurnaroundTopEligibility(
  options: Pick<TurnaroundTopOptions, 'epsQPrev' | 'epsQCurr' | 'epsTtmCurr' | 'liveTrailingPE'>
): boolean {
  const prev = options.epsQPrev;
  const curr = options.epsQCurr;
  if (typeof prev !== 'number' || !Number.isFinite(prev) ||
      typeof curr !== 'number' || !Number.isFinite(curr) || curr <= prev) return false;
  const twoQuarterAnnualized = (prev + curr) * 2;
  const latestQuarterAnnualized = curr * 4;
  const reportedTtm = options.epsTtmCurr;
  const effectiveEps =
    Number.isFinite(twoQuarterAnnualized) && twoQuarterAnnualized > 0
      ? twoQuarterAnnualized
      : typeof reportedTtm === 'number' && Number.isFinite(reportedTtm) && reportedTtm > 0
        ? reportedTtm
        : Number.isFinite(latestQuarterAnnualized) && latestQuarterAnnualized > 0
          ? latestQuarterAnnualized
          : null;
  return effectiveEps !== null &&
    typeof options.liveTrailingPE === 'number' &&
    Number.isFinite(options.liveTrailingPE) &&
    options.liveTrailingPE > 0;
}

export interface TurnaroundTopOptions {
  symbol?: string;
  epsQPrev?: number | null;
  epsQCurr?: number | null;
  epsPrevPeriod?: string;
  epsCurrPeriod?: string;
  epsTtmPrev?: number | null;
  epsTtmCurr?: number | null;
  liveTrailingPE?: number | null;
  customEffectiveEps?: number | null;
  customPeakPe?: number | null;
  marketSessionDates?: ReadonlyArray<string>;
  series?: string;
  isT2tSeries?: boolean;
  liquidityPass?: boolean;
}

export function evaluateTurnaroundTopConfirmation(
  history: DailyBhavRow[],
  options?: TurnaroundTopOptions
): TurnaroundTopEvaluation | null {
  const valid = history.filter(
    (d): d is DailyBhavRow & { close: number } => d.close !== null && d.close > 0
  );
  if (valid.length < 2) return null;

  const symbol = (options?.symbol || valid[0].symbol || '').trim().toUpperCase();
  const lastIdx = valid.length - 1;
  const latestBar = valid[lastIdx];
  const latestClose = latestBar.close;

  const marketSessionDates = resolveUturnMarketSessionDates(
    history,
    options?.marketSessionDates
  );
  const rvolMap = calculateMarketAlignedRvolSeries(history, marketSessionDates, 20);
  const rvolSeries: Array<number | null> = valid.map((b) => rvolMap.get(b.date) ?? null);

  const avgDelivSeries: Array<number | null> = valid.map((_b, i) => {
    if (i < 2) return null;
    const start = Math.max(0, i - 20);
    const priorDeliv = valid
      .slice(start, i)
      .map((p) => p.delivPer)
      .filter((d): d is number => d !== null && Number.isFinite(d));
    if (priorDeliv.length < 2) return null;
    return priorDeliv.reduce((s, d) => s + d, 0) / priorDeliv.length;
  });

  const avgDelivery20D = avgDelivSeries[lastIdx];
  const latestRvol = rvolSeries[lastIdx];
  const latestDelivPer = latestBar.delivPer;

  let autoPeakPrice = -1;
  for (let i = 0; i < valid.length; i++) {
    const h = valid[i].high ?? valid[i].close;
    if (h >= autoPeakPrice) {
      autoPeakPrice = h;
    }
  }

  const epsQPrev =
    typeof options?.epsQPrev === 'number' && Number.isFinite(options.epsQPrev)
      ? round2(options.epsQPrev)
      : null;
  const epsQCurr =
    typeof options?.epsQCurr === 'number' && Number.isFinite(options.epsQCurr)
      ? round2(options.epsQCurr)
      : null;
  const epsPrevPeriod = options?.epsPrevPeriod || '';
  const epsCurrPeriod = options?.epsCurrPeriod || '';

  let epsJumpPct: number | null = null;
  if (epsQPrev !== null && epsQCurr !== null && Math.abs(epsQPrev) > 0) {
    epsJumpPct = round2(((epsQCurr - epsQPrev) / Math.abs(epsQPrev)) * 100);
  }

  const epsTtmPrev =
    typeof options?.epsTtmPrev === 'number' && Number.isFinite(options.epsTtmPrev)
      ? round2(options.epsTtmPrev)
      : null;
  const epsTtmCurr =
    typeof options?.epsTtmCurr === 'number' && Number.isFinite(options.epsTtmCurr)
      ? round2(options.epsTtmCurr)
      : null;
  const liveTrailingPE =
    typeof options?.liveTrailingPE === 'number' &&
    Number.isFinite(options.liveTrailingPE) &&
    options.liveTrailingPE > 0
      ? round2(options.liveTrailingPE)
      : null;

  const hasCustomEps =
    typeof options?.customEffectiveEps === 'number' &&
    Number.isFinite(options.customEffectiveEps) &&
    options.customEffectiveEps > 0;
  const hasCustomPe =
    typeof options?.customPeakPe === 'number' &&
    Number.isFinite(options.customPeakPe) &&
    options.customPeakPe > 0;
  const hasCustomOverride = hasCustomEps || hasCustomPe;

  const twoQAnnualized =
    epsQPrev !== null && epsQCurr !== null ? round2((epsQPrev + epsQCurr) * 2) : null;
  const latestQAnnualized = epsQCurr !== null ? round2(epsQCurr * 4) : null;

  const baselineTtmEps =
    epsTtmCurr !== null && epsTtmCurr > 0
      ? epsTtmCurr
      : twoQAnnualized !== null && twoQAnnualized > 0
        ? twoQAnnualized
        : latestQAnnualized !== null && latestQAnnualized > 0
          ? latestQAnnualized
          : hasCustomEps
            ? round2(options!.customEffectiveEps!)
            : null;

  const effectiveEps = hasCustomEps
    ? round2(options!.customEffectiveEps!)
    : twoQAnnualized !== null && twoQAnnualized > 0
      ? twoQAnnualized
      : epsTtmCurr !== null && epsTtmCurr > 0
        ? epsTtmCurr
        : latestQAnnualized !== null && latestQAnnualized > 0
          ? latestQAnnualized
          : null;

  const effectiveEpsBasis =
    hasCustomEps
      ? 'MANUAL_OVERRIDE'
      : twoQAnnualized !== null && twoQAnnualized > 0
        ? 'TWO_QUARTER_ANNUALIZED'
        : epsTtmCurr !== null && epsTtmCurr > 0
          ? 'REPORTED_TTM'
          : latestQAnnualized !== null && latestQAnnualized > 0
            ? 'LATEST_QUARTER_ANNUALIZED'
            : 'UNAVAILABLE';
  const isManualEffectiveEpsOverride = effectiveEpsBasis === 'MANUAL_OVERRIDE';

  const peakPeRatio = hasCustomPe
    ? round2(options!.customPeakPe!)
    : liveTrailingPE !== null && baselineTtmEps !== null && baselineTtmEps > 0
      ? round2(Math.max(liveTrailingPE, autoPeakPrice / baselineTtmEps))
      : liveTrailingPE;

  const noEpsJump =
    !hasCustomOverride &&
    epsQPrev !== null &&
    epsQCurr !== null &&
    epsQCurr <= epsQPrev;

  const noDataOrNoJump =
    noEpsJump ||
    effectiveEps === null ||
    effectiveEps <= 0 ||
    peakPeRatio === null ||
    peakPeRatio <= 0;

  const topTargetPrice =
    !noDataOrNoJump && effectiveEps !== null && peakPeRatio !== null
      ? round2(effectiveEps * peakPeRatio)
      : null;
  const zoneLow = topTargetPrice !== null ? round2(topTargetPrice * 0.96) : null;
  const zoneHigh = topTargetPrice !== null ? round2(topTargetPrice * 1.02) : null;
  const distFromTopPct =
    topTargetPrice !== null && topTargetPrice > 0
      ? round2(((latestClose - topTargetPrice) / topTargetPrice) * 100)
      : null;

  const inTopZoneNow =
    zoneLow !== null &&
    zoneHigh !== null &&
    latestClose >= zoneLow &&
    latestClose <= zoneHigh;

  const isLowDelivBar = (delivPer: number | null, priorAvg: number | null): boolean => {
    if (delivPer === null) return false;
    return delivPer < 50 || (priorAvg !== null && delivPer <= priorAvg - 5);
  };

  if (noDataOrNoJump || topTargetPrice === null || zoneLow === null || zoneHigh === null) {
    const reasonLabel = noEpsJump
      ? `No Quarterly EPS Turnaround Jump (EPS ${epsQPrev?.toFixed(2) ?? '—'} -> ${epsQCurr?.toFixed(2) ?? '—'})`
      : 'Turnaround Top EPS / Peak PE Data Unavailable';
    const reasonDetail = noEpsJump
      ? `Latest quarter EPS did not rebound higher (${epsPrevPeriod || 'Prev'} ₹${epsQPrev?.toFixed(2) ?? '—'} -> ${epsCurrPeriod || 'Curr'} ₹${epsQCurr?.toFixed(2) ?? '—'}). Enter Effective EPS & Peak PE manually to model a turnaround top scenario.`
      : 'Trailing TTM EPS or Peak PE is missing. Enter Effective EPS & Peak PE manually to compute Top Price = EPS × Peak PE.';

    return {
      symbol,
      latestDate: latestBar.date,
      latestClose: round2(latestClose),
      epsQPrev,
      epsQCurr,
      epsPrevPeriod,
      epsCurrPeriod,
      epsJumpPct,
      epsTtmPrev,
      epsTtmCurr,
      effectiveEps,
      effectiveEpsBasis,
      isManualEffectiveEpsOverride,
      epsJumpGateBypassed: hasCustomOverride,
      liveTrailingPE,
      peakPeRatio,
      topTargetPrice,
      zoneLow,
      zoneHigh,
      distFromTopPct,
      avgDelivery20D: avgDelivery20D !== null ? round2(avgDelivery20D) : null,
      latestDelivPer: latestDelivPer !== null ? round2(latestDelivPer) : null,
      latestRvol: latestRvol !== null ? round2(latestRvol) : null,
      triggerDate: null,
      triggerDelivPer: null,
      triggerRvol: null,
      zoneTouchDate: null,
      inTopZoneNow: false,
      touchedTopZone: false,
      noDataOrNoJump: true,
      gates: {
        topZonePass: false,
        highRvolPass: (latestRvol ?? 0) >= 1.5,
        lowDeliveryPass: isLowDelivBar(latestDelivPer, avgDelivery20D),
        subsequentTopPass: null,
      },
      subsequentSessionsCount: 0,
      rejectedSessionsCount: 0,
      breakoutSessionsCount: 0,
      status: 'INSUFFICIENT_DATA',
      verdictLabel: reasonLabel,
      verdictDetail: reasonDetail,
      subsequentSessions: [],
      chartPoints: valid.slice(-30).map((b, idx, arr) => {
        const origIdx = valid.length - arr.length + idx;
        return {
          date: b.date,
          close: round2(b.close),
          high: round2(b.high ?? b.close),
          low: round2(b.low ?? b.close),
          delivPer: b.delivPer !== null ? round2(b.delivPer) : null,
          rvol: rvolSeries[origIdx] !== null ? round2(rvolSeries[origIdx]!) : null,
          action: 'PRE_TOP',
        };
      }),
    };
  }

  const barTouchesTopZone = (b: DailyBhavRow & { close: number }): boolean => {
    const hi = b.high ?? b.close;
    const lo = b.low ?? b.close;
    return (b.close >= zoneLow && b.close <= zoneHigh) || (hi >= zoneLow && lo <= zoneHigh);
  };

  const seriesNormalized = (options?.series || '').trim().toUpperCase();
  const seriesEligible =
    options?.isT2tSeries === true
      ? false
      : !seriesNormalized || seriesNormalized === 'EQ';
  const liquidityEligible = options?.liquidityPass !== false;
  const seriesLiquidityPass = seriesEligible && liquidityEligible;

  let zoneTouchIdx: number | null = null;
  for (let i = 0; i < valid.length; i++) {
    if (barTouchesTopZone(valid[i]) || valid[i].close >= zoneLow) {
      zoneTouchIdx = i;
      break;
    }
  }

  const touchedTopZone = zoneTouchIdx !== null;
  const subsequentSessions: TurnaroundTopSessionCheck[] = [];
  let triggerIdx: number | null = null;

  if (zoneTouchIdx !== null) {
    const touchClose = valid[zoneTouchIdx].close;
    for (let i = zoneTouchIdx; i < valid.length; i++) {
      const b = valid[i];
      const prevC = i > 0 ? valid[i - 1].close : b.prevClose;
      const changePct = prevC && prevC > 0 ? ((b.close - prevC) / prevC) * 100 : null;
      const rvol = rvolSeries[i];
      const priorAvgDeliv = avgDelivSeries[i];
      const inTopZone = barTouchesTopZone(b);
      const tradedBar = isTradedNonCircuitBar(b);
      const rvolOk = (rvol ?? 0) >= 1.5;
      const lowDelivOk = isLowDelivBar(b.delivPer, priorAvgDeliv);
      const exhaustionTriggerMet = inTopZone && rvolOk && lowDelivOk && tradedBar;

      if (exhaustionTriggerMet && triggerIdx === null) {
        triggerIdx = i;
      }

      let action: TurnaroundTopSessionCheck['action'];
      if (tradedBar && b.close > zoneHigh && (b.delivPer ?? 0) >= 50) {
        action = 'TOP_BREAKOUT';
      } else if (exhaustionTriggerMet && b.close >= zoneLow && b.close <= zoneHigh) {
        action = 'TOP_TRIGGER';
      } else if (
        i > zoneTouchIdx &&
        tradedBar &&
        (b.close < touchClose || b.close < topTargetPrice * 0.98 || b.close < zoneLow)
      ) {
        action = 'TOP_REJECTION';
      } else {
        action = 'TOP_ZONE';
      }

      subsequentSessions.push({
        date: b.date,
        open: b.open,
        high: b.high,
        low: b.low,
        close: round2(b.close),
        changePct: changePct !== null ? round2(changePct) : null,
        delivPer: b.delivPer !== null ? round2(b.delivPer) : null,
        rvol: rvol !== null ? round2(rvol) : null,
        vsTopPct: round2(((b.close - topTargetPrice) / topTargetPrice) * 100),
        inTopZone,
        exhaustionTriggerMet,
        action,
      });
    }
  }

  const afterTouch = subsequentSessions.slice(1);
  const subsequentSessionsCount = afterTouch.length;
  const rejectedSessionsCount = afterTouch.filter((s) => s.action === 'TOP_REJECTION').length;
  const breakoutSessionsCount = afterTouch.filter((s) => s.action === 'TOP_BREAKOUT').length;

  const triggerBar = triggerIdx !== null ? valid[triggerIdx] : null;
  const triggerRvol = triggerIdx !== null ? rvolSeries[triggerIdx] : null;
  const triggerPriorAvgDeliv = triggerIdx !== null ? avgDelivSeries[triggerIdx] : avgDelivery20D;

  const refDeliv = triggerBar ? triggerBar.delivPer : latestDelivPer;
  const refRvol = triggerBar ? triggerRvol : latestRvol;
  const refAvgDeliv = triggerBar ? triggerPriorAvgDeliv : avgDelivery20D;

  const topZonePass = inTopZoneNow || touchedTopZone;
  const highRvolPass = (refRvol ?? 0) >= 1.5;
  const lowDeliveryPass = isLowDelivBar(refDeliv, refAvgDeliv);
  const latestTraded = isTradedNonCircuitBar(latestBar);
  const subsequentTopPass: boolean | null =
    afterTouch.length > 0
      ? rejectedSessionsCount > 0 && !(latestClose > zoneHigh && (latestDelivPer ?? 0) >= 50)
      : null;

  const latestExhaustionMet =
    inTopZoneNow &&
    latestTraded &&
    (latestRvol ?? 0) >= 1.5 &&
    isLowDelivBar(latestDelivPer, avgDelivery20D);

  let status: TurnaroundTopStatus;
  let verdictLabel: string;
  let verdictDetail: string;

  if (latestTraded && latestClose > zoneHigh && (latestDelivPer ?? 0) >= 50) {
    status = 'TOP_BREAKOUT';
    verdictLabel = 'Upside Breakout Above Top Target (Strong Delivery)';
    verdictDetail = `Latest close ₹${latestClose.toFixed(2)} cleared Top Zone High ₹${zoneHigh.toFixed(2)} with strong Delivery ${latestDelivPer?.toFixed(1) ?? '—'}% (>=50%) — valuation expansion continues.`;
  } else if (!touchedTopZone) {
    status = 'BELOW_TOP_ZONE';
    verdictLabel = 'Below Top Target Zone (Runway Remaining)';
    verdictDetail = `Price (₹${latestClose.toFixed(2)}) is ${distFromTopPct?.toFixed(1)}% vs Top Target ₹${topTargetPrice.toFixed(2)} (Zone ₹${zoneLow.toFixed(2)}–₹${zoneHigh.toFixed(2)}). Watch for exhaustion when price reaches this band with RVOL >= 1.5x & falling delivery.`;
  } else if (afterTouch.length === 0) {
    if (latestExhaustionMet && seriesLiquidityPass) {
      status = 'ACTIVE_TOP_TRIGGER';
      verdictLabel = 'Active Top Exhaustion Warning — Watch Next Sessions';
      verdictDetail = `Price reached Top Zone (₹${zoneLow.toFixed(2)}–₹${zoneHigh.toFixed(2)}) with heavy RVOL ${latestRvol?.toFixed(2)}x (>=1.5x) & low Delivery ${latestDelivPer?.toFixed(1)}% (20D avg ${avgDelivery20D?.toFixed(1) ?? '—'}%) — watch subsequent closes for distribution top.`;
    } else if (latestExhaustionMet && !seriesLiquidityPass) {
      status = 'TOP_ZONE_WATCH';
      verdictLabel = 'Top Zone Watch (T2T / Low-Liquidity Cap)';
      verdictDetail = `Exhaustion trigger inside ₹${zoneLow.toFixed(2)}–₹${zoneHigh.toFixed(2)} capped because ${!seriesEligible ? `non-EQ/T2T series (${options?.series || 'T2T'})` : 'liquidity is below ₹5 Cr threshold'}.`;
    } else {
      status = 'TOP_ZONE_WATCH';
      verdictLabel = 'Inside Top Target Zone — Check RVOL & Delivery Drop';
      verdictDetail = `Price entered Top Target Zone today (₹${latestClose.toFixed(2)}); confirm RVOL >= 1.5x with falling delivery (<50% or <=20D avg - 5%) before calling major top.`;
    }
  } else if (
    triggerIdx !== null &&
    seriesLiquidityPass &&
    rejectedSessionsCount >= 1 &&
    latestTraded &&
    (latestClose < valid[triggerIdx].close || latestClose < topTargetPrice * 0.98)
  ) {
    status = 'CONFIRMED_TOP';
    verdictLabel = 'Turnaround Major Top Confirmed (Distribution)';
    verdictDetail = `Entered Top Zone ₹${zoneLow.toFixed(2)}–₹${zoneHigh.toFixed(2)} on ${valid[zoneTouchIdx!].date}, flashed RVOL ${refRvol?.toFixed(2) ?? '—'}x with weak Delivery ${refDeliv?.toFixed(1) ?? '—'}% on ${valid[triggerIdx].date}, and rejected in ${rejectedSessionsCount}/${subsequentSessionsCount} subsequent session(s) (latest ₹${latestClose.toFixed(2)}).`;
  } else if (latestExhaustionMet && seriesLiquidityPass) {
    status = 'ACTIVE_TOP_TRIGGER';
    verdictLabel = 'Active Top Exhaustion Warning — Check Next Sessions';
    verdictDetail = `Latest session triggered high RVOL ${latestRvol?.toFixed(2)}x with weak Delivery ${latestDelivPer?.toFixed(1)}% inside Top Zone ₹${zoneLow.toFixed(2)}–₹${zoneHigh.toFixed(2)}. Watch next closes for reversal confirmation.`;
  } else {
    status = 'TOP_ZONE_WATCH';
    verdictLabel = !seriesLiquidityPass
      ? 'Top Zone Watch (T2T / Low-Liquidity Cap)'
      : 'Top Zone Tested — Exhaustion Signal Unconfirmed';
    verdictDetail = !seriesLiquidityPass
      ? `Touched Top Zone ₹${zoneLow.toFixed(2)}–₹${zoneHigh.toFixed(2)}, but ${!seriesEligible ? `non-EQ/T2T series (${options?.series || 'T2T'})` : 'below-threshold liquidity'} blocks top confirmation.`
      : `Touched Top Zone ₹${zoneLow.toFixed(2)}–₹${zoneHigh.toFixed(2)} on ${valid[zoneTouchIdx!].date} with ${subsequentSessionsCount} subsequent session(s), without confirmed volume rejection after exhaustion trigger.`;
  }

  const chartStart = Math.max(0, (zoneTouchIdx ?? lastIdx) - 10);
  const subByDate = new Map(subsequentSessions.map((s) => [s.date, s]));
  const chartPoints: TurnaroundTopChartPoint[] = [];
  for (let i = chartStart; i < valid.length; i++) {
    const b = valid[i];
    const sub = subByDate.get(b.date);
    chartPoints.push({
      date: b.date,
      close: round2(b.close),
      high: round2(b.high ?? b.close),
      low: round2(b.low ?? b.close),
      delivPer: b.delivPer !== null ? round2(b.delivPer) : null,
      rvol: rvolSeries[i] !== null ? round2(rvolSeries[i]!) : null,
      action: sub ? sub.action : 'PRE_TOP',
    });
  }

  return {
    symbol,
    latestDate: latestBar.date,
    latestClose: round2(latestClose),
    epsQPrev,
    epsQCurr,
    epsPrevPeriod,
    epsCurrPeriod,
    epsJumpPct,
    epsTtmPrev,
    epsTtmCurr,
    effectiveEps,
    effectiveEpsBasis,
    isManualEffectiveEpsOverride,
    epsJumpGateBypassed: hasCustomOverride,
    liveTrailingPE,
    peakPeRatio,
    topTargetPrice,
    zoneLow,
    zoneHigh,
    distFromTopPct,
    avgDelivery20D: avgDelivery20D !== null ? round2(avgDelivery20D) : null,
    latestDelivPer: latestDelivPer !== null ? round2(latestDelivPer) : null,
    latestRvol: latestRvol !== null ? round2(latestRvol) : null,
    triggerDate: triggerBar ? triggerBar.date : null,
    triggerDelivPer: refDeliv !== null ? round2(refDeliv) : null,
    triggerRvol: refRvol !== null ? round2(refRvol) : null,
    zoneTouchDate: zoneTouchIdx !== null ? valid[zoneTouchIdx].date : null,
    inTopZoneNow,
    touchedTopZone,
    noDataOrNoJump: false,
    gates: {
      topZonePass,
      highRvolPass,
      lowDeliveryPass,
      subsequentTopPass,
    },
    subsequentSessionsCount,
    rejectedSessionsCount,
    breakoutSessionsCount,
    status,
    verdictLabel,
    verdictDetail,
    subsequentSessions,
    chartPoints,
  };
}

