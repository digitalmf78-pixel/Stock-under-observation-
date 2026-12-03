import type {
  AccumulationStageCategory,
  AccumulationStageEvaluation,
  DeliveryCategory,
  RvolBand,
} from '../src/types/trading.ts';
import {
  isDeliveryAB,
  isTradeToTradeSeries,
  isUnknownOrConflictingSeries,
} from './deliveryClassifier.ts';

export type { AccumulationStageCategory, AccumulationStageEvaluation };

export interface AccumulationClassificationInput {
  symbol: string;
  series?: string | null;
  isT2tSeries?: boolean;
  closePrice?: number | null;
  prevClose?: number | null;
  changePct?: number | null;
  delivPer?: number | null;
  avgDeliv5D?: number | null;
  delivQtyRatio?: number | null;
  deliveryCategory?: DeliveryCategory | string | null;
  valid30dCount?: number | null;
  dailyGt60Count?: number | null;
  maxConsecutiveRolling5dGt60?: number | null;
  rvol?: number | null;
  rvolBand?: RvolBand | string | null;
  avgTurnover20DCr?: number | null;
  liquidityPass?: boolean;
  ema21?: number | null;
  aboveEma21?: boolean | null;
  rsi14?: number | null;
  distFromHighPct?: number | null;
  stopDistancePct?: number | null;
  recentHistoryComplete?: boolean;
}

function buildSummary(
  category: AccumulationStageCategory,
  supporting: string[],
  missing: string[],
  waitReason: string | null
): string {
  const supText = supporting.length > 0 ? supporting.join('; ') : 'None';
  const misText = missing.length > 0 ? missing.join('; ') : 'None';
  const waitText = waitReason ? ` | WAIT Reason: ${waitReason}` : '';
  return `Category: ${category} | Supporting: ${supText} | Missing/Contradicting: ${misText}${waitText}`;
}

/**
 * Phase 4: Categorizes equity candidates into:
 * - EARLY ACCUMULATION (verified multi-day EQ delivery strength + constructive price structure near support, prior to breakout)
 * - BREAKOUT CONFIRMATION (actual price + volume/RVOL confirmation)
 * - WAIT / INSUFFICIENT DATA (missing data, T2T/unverified series, or unconfirmed single-day spikes)
 *
 * Rules:
 * - Never classifies single-day high delivery or oversold RSI alone as accumulation.
 * - Preserves all liquidity (>= ₹1.5 Cr), Mainboard EQ series, and indicator thresholds.
 * - Outputs Supporting evidence, Missing/Contradicting evidence, Category, and WAIT reason.
 */
export function evaluateAccumulationBreakoutStage(
  input: AccumulationClassificationInput
): AccumulationStageEvaluation {
  const supporting: string[] = [];
  const missing: string[] = [];

  // 1. Data-integrity & history completeness check
  if (input.recentHistoryComplete === false) {
    const waitReason = 'INCOMPLETE_RECENT_HISTORY: Recent NSE Bhavcopy history is incomplete or missing.';
    missing.push('Recent NSE Bhavcopy history incomplete');
    return {
      category: 'WAIT / INSUFFICIENT DATA',
      supportingEvidence: supporting,
      missingOrContradictingEvidence: missing,
      waitReason,
      summary: buildSummary('WAIT / INSUFFICIENT DATA', supporting, missing, waitReason),
    };
  }

  // 2. Series validation: normal EQ required; exclude UNKNOWN, CONFLICT, and Trade-to-Trade (BE/BZ)
  const seriesRaw = input.series ?? '';
  if (isUnknownOrConflictingSeries(seriesRaw)) {
    const waitReason = `UNVERIFIED_SERIES: Series code "${seriesRaw || 'UNKNOWN'}" is unknown or conflicting.`;
    missing.push(`Series code "${seriesRaw || 'UNKNOWN'}" lacks verified security master mapping`);
    return {
      category: 'WAIT / INSUFFICIENT DATA',
      supportingEvidence: supporting,
      missingOrContradictingEvidence: missing,
      waitReason,
      summary: buildSummary('WAIT / INSUFFICIENT DATA', supporting, missing, waitReason),
    };
  }

  const isT2t =
    input.isT2tSeries === true ||
    (Boolean(seriesRaw) && isTradeToTradeSeries(seriesRaw));
  if (isT2t) {
    const waitReason = `T2T_SERIES: Trade-to-Trade series (${seriesRaw}) mandates 100% gross settlement; delivery reflects settlement rules rather than discretionary institutional accumulation.`;
    missing.push(`T2T series (${seriesRaw}) excludes stock from discretionary EQ accumulation`);
    return {
      category: 'WAIT / INSUFFICIENT DATA',
      supportingEvidence: supporting,
      missingOrContradictingEvidence: missing,
      waitReason,
      summary: buildSummary('WAIT / INSUFFICIENT DATA', supporting, missing, waitReason),
    };
  }

  // 3. Price and turnover presence
  const close = input.closePrice;
  if (typeof close !== 'number' || !Number.isFinite(close) || close <= 0) {
    const waitReason = 'MISSING_PRICE: Closing price is missing or invalid.';
    missing.push('No valid closing price');
    return {
      category: 'WAIT / INSUFFICIENT DATA',
      supportingEvidence: supporting,
      missingOrContradictingEvidence: missing,
      waitReason,
      summary: buildSummary('WAIT / INSUFFICIENT DATA', supporting, missing, waitReason),
    };
  }

  const turnover = input.avgTurnover20DCr;
  if (typeof turnover !== 'number' || !Number.isFinite(turnover)) {
    const waitReason = 'MISSING_TURNOVER: 20-session turnover data is not available.';
    missing.push('Missing 20D turnover baseline');
    return {
      category: 'WAIT / INSUFFICIENT DATA',
      supportingEvidence: supporting,
      missingOrContradictingEvidence: missing,
      waitReason,
      summary: buildSummary('WAIT / INSUFFICIENT DATA', supporting, missing, waitReason),
    };
  }

  // 4. Mainboard Liquidity check (>= ₹1.5 Cr 20D turnover)
  if (turnover < 1.5 || input.liquidityPass === false) {
    const waitReason = `INSUFFICIENT_LIQUIDITY: 20-day average turnover ₹${turnover.toFixed(2)} Cr is below the ₹1.5 Cr threshold.`;
    missing.push(`20D turnover ₹${turnover.toFixed(2)} Cr < ₹1.5 Cr`);
    return {
      category: 'WAIT / INSUFFICIENT DATA',
      supportingEvidence: supporting,
      missingOrContradictingEvidence: missing,
      waitReason,
      summary: buildSummary('WAIT / INSUFFICIENT DATA', supporting, missing, waitReason),
    };
  }
  supporting.push(`Liquidity PASS (20D Turnover ₹${turnover.toFixed(2)} Cr >= ₹1.5 Cr)`);

  // 5. Delivery timeline completeness check
  const delivCat = input.deliveryCategory as DeliveryCategory | undefined;
  if (!delivCat || delivCat === 'WAIT_FOR_DATA') {
    const waitReason = 'WAIT_FOR_DATA: Insufficient delivery session history for 30D baseline.';
    missing.push('Insufficient 30D delivery timeline (< 5 valid sessions)');
    return {
      category: 'WAIT / INSUFFICIENT DATA',
      supportingEvidence: supporting,
      missingOrContradictingEvidence: missing,
      waitReason,
      summary: buildSummary('WAIT / INSUFFICIENT DATA', supporting, missing, waitReason),
    };
  }

  const hasDeliveryAB = isDeliveryAB(delivCat);
  const delivRatio = input.delivQtyRatio;
  const hasDelivQtyExpansion =
    typeof delivRatio === 'number' && Number.isFinite(delivRatio) && delivRatio >= 1.2;

  const rvol = input.rvol;
  const isHighRvol =
    typeof rvol === 'number' && Number.isFinite(rvol)
      ? rvol > 1.5
      : input.rvolBand === 'HIGH';

  const aboveEma21 = input.aboveEma21 === true;
  const changePct = input.changePct;
  const isGreenCandle = typeof changePct === 'number' && Number.isFinite(changePct) && changePct > 0;
  const isBreakoutGain = typeof changePct === 'number' && Number.isFinite(changePct) && changePct > 1.0;
  const nearRangeHigh =
    typeof input.distFromHighPct === 'number' &&
    Number.isFinite(input.distFromHighPct) &&
    input.distFromHighPct >= -3.5;
  const rsi = input.rsi14;
  const isRsiConstructive =
    typeof rsi === 'number' && Number.isFinite(rsi) && rsi >= 45 && rsi <= 78;

  // Rule 4: "Do NOT classify single-day high delivery or oversold RSI alone as accumulation."
  // Single-day delivery spike: has high latest delivPer (>=60%), but lacks multi-day qualification.
  const isSingleDayDeliverySpike =
    typeof input.delivPer === 'number' &&
    input.delivPer >= 60 &&
    !hasDeliveryAB &&
    (input.dailyGt60Count ?? 0) <= 1 &&
    (input.maxConsecutiveRolling5dGt60 ?? 0) <= 1;

  if (isSingleDayDeliverySpike) {
    const waitReason = `SINGLE_DAY_SPIKE: Single-day delivery spike (${input.delivPer?.toFixed(1)}%) lacks verified multi-day EQ delivery accumulation structure.`;
    supporting.push(`Single-day Delivery ${input.delivPer?.toFixed(1)}%`);
    missing.push('Lacks verified multi-day EQ delivery accumulation (Cycle A/B not met)');
    return {
      category: 'WAIT / INSUFFICIENT DATA',
      supportingEvidence: supporting,
      missingOrContradictingEvidence: missing,
      waitReason,
      summary: buildSummary('WAIT / INSUFFICIENT DATA', supporting, missing, waitReason),
    };
  }

  // Oversold RSI alone: RSI < 40 or < 30 without verified delivery accumulation
  const isOversoldRsiWithoutDelivery =
    typeof rsi === 'number' && rsi < 40 && !hasDeliveryAB;

  if (isOversoldRsiWithoutDelivery) {
    const waitReason = `OVERSOLD_RSI_WITHOUT_DELIVERY: Oversold RSI (${rsi.toFixed(1)}) without verified multi-day EQ delivery accumulation does not constitute accumulation.`;
    supporting.push(`RSI ${rsi.toFixed(1)}`);
    missing.push('Missing verified multi-day EQ delivery accumulation backing');
    return {
      category: 'WAIT / INSUFFICIENT DATA',
      supportingEvidence: supporting,
      missingOrContradictingEvidence: missing,
      waitReason,
      summary: buildSummary('WAIT / INSUFFICIENT DATA', supporting, missing, waitReason),
    };
  }

  // High RVOL without delivery accumulation:
  if (isHighRvol && !hasDeliveryAB && !hasDelivQtyExpansion) {
    const waitReason = `HIGH_RVOL_WITHOUT_DELIVERY: High RVOL (${rvol !== null && rvol !== undefined ? rvol.toFixed(2) + 'x' : 'HIGH'}) volume spike lacks verified multi-day EQ delivery accumulation backing.`;
    supporting.push(`High RVOL ${rvol !== null && rvol !== undefined ? rvol.toFixed(2) + 'x' : 'HIGH'}`);
    if (isGreenCandle) supporting.push(`Green Candle (+${changePct?.toFixed(2)}%)`);
    missing.push(`Delivery category is ${delivCat} (No verified Cycle A/B delivery accumulation)`);
    missing.push('DelivQty ratio < 1.2x');
    return {
      category: 'WAIT / INSUFFICIENT DATA',
      supportingEvidence: supporting,
      missingOrContradictingEvidence: missing,
      waitReason,
      summary: buildSummary('WAIT / INSUFFICIENT DATA', supporting, missing, waitReason),
    };
  }

  // 6. Evaluate BREAKOUT CONFIRMATION:
  // Actual price + volume/RVOL confirmation with accumulation backing
  const isBreakoutPriceConfirmed = aboveEma21 && (isBreakoutGain || nearRangeHigh);
  const isBreakoutVolumeConfirmed = isHighRvol && isGreenCandle;
  const hasAccumulationBacking = hasDeliveryAB || hasDelivQtyExpansion;

  if (isBreakoutPriceConfirmed && isBreakoutVolumeConfirmed && hasAccumulationBacking && isRsiConstructive) {
    supporting.push(`Price Breakout: Close ₹${close.toFixed(2)} > EMA21 (Gain +${changePct?.toFixed(2)}%)`);
    supporting.push(`Volume Confirmation: RVOL ${rvol !== null && rvol !== undefined ? rvol.toFixed(2) + 'x' : 'HIGH'} > 1.5x`);
    if (hasDeliveryAB) supporting.push(`Delivery Backing: Verified ${delivCat}`);
    if (hasDelivQtyExpansion) supporting.push(`DelivQty Expansion ${delivRatio?.toFixed(2)}x >= 1.2x`);
    supporting.push(`RSI(14): ${rsi?.toFixed(1)} (Constructive 45-78 band)`);

    return {
      category: 'BREAKOUT CONFIRMATION',
      supportingEvidence: supporting,
      missingOrContradictingEvidence: [],
      waitReason: null,
      summary: buildSummary('BREAKOUT CONFIRMATION', supporting, [], null),
    };
  }

  // 7. Evaluate EARLY ACCUMULATION:
  // Verified multi-day EQ delivery strength + constructive price structure near support, prior to breakout
  const hasMultiDayDeliveryProof =
    hasDeliveryAB &&
    ((input.dailyGt60Count ?? 0) >= 2 ||
      (input.maxConsecutiveRolling5dGt60 ?? 0) >= 2 ||
      (input.valid30dCount ?? 0) >= 5 ||
      (input.avgDeliv5D ?? 0) >= 50);

  const isConstructiveNearSupport =
    aboveEma21 &&
    hasDelivQtyExpansion &&
    (input.stopDistancePct === null || input.stopDistancePct === undefined || input.stopDistancePct <= 8);

  const isPriorToBreakout =
    !isHighRvol || (typeof changePct === 'number' && changePct <= 1.0);

  if (hasMultiDayDeliveryProof && isConstructiveNearSupport && isPriorToBreakout) {
    supporting.push(`Verified Multi-Day EQ Delivery Strength: ${delivCat}`);
    supporting.push(`Delivery Volume Expansion: DelivQty Ratio ${delivRatio?.toFixed(2)}x >= 1.2x`);
    supporting.push(`Constructive Price Structure: Close ₹${close.toFixed(2)} > EMA21`);
    if (input.avgDeliv5D !== null && input.avgDeliv5D !== undefined) {
      supporting.push(`5D Avg Delivery: ${input.avgDeliv5D.toFixed(1)}%`);
    }
    supporting.push('Pre-Breakout Base: Orderly consolidation near support without premature volume climax');

    if (!isHighRvol) {
      missing.push(`RVOL ${rvol !== null && rvol !== undefined ? rvol.toFixed(2) + 'x' : 'Normal'} <= 1.5x (Awaiting breakout confirmation)`);
    }
    if (typeof changePct === 'number' && changePct <= 1.0) {
      missing.push(`Price change ${changePct >= 0 ? '+' : ''}${changePct.toFixed(2)}% in base (Awaiting price breakout)`);
    }

    return {
      category: 'EARLY ACCUMULATION',
      supportingEvidence: supporting,
      missingOrContradictingEvidence: missing,
      waitReason: null,
      summary: buildSummary('EARLY ACCUMULATION', supporting, missing, null),
    };
  }

  // 8. Otherwise: WAIT / INSUFFICIENT DATA
  const waitReasons: string[] = [];
  if (!hasDeliveryAB) {
    waitReasons.push(`Delivery category is ${delivCat} (Missing verified Cycle A/B multi-day delivery)`);
    missing.push('No verified Cycle A/B multi-day delivery accumulation');
  } else {
    supporting.push(`Delivery ${delivCat}`);
  }

  if (!aboveEma21) {
    waitReasons.push('Price is below EMA21 (Trend structure not confirmed)');
    missing.push('Close < EMA21');
  } else {
    supporting.push('Close > EMA21');
  }

  if (!hasDelivQtyExpansion) {
    waitReasons.push(`DelivQty ratio ${delivRatio !== null && delivRatio !== undefined ? delivRatio.toFixed(2) + 'x' : 'N/A'} < 1.2x baseline`);
    missing.push('DelivQty ratio < 1.2x');
  } else {
    supporting.push(`DelivQty ratio ${delivRatio?.toFixed(2)}x >= 1.2x`);
  }

  if (!isHighRvol) {
    missing.push('RVOL <= 1.5x');
  } else {
    supporting.push(`RVOL ${rvol !== null && rvol !== undefined ? rvol.toFixed(2) + 'x' : 'HIGH'}`);
  }

  const waitReason =
    waitReasons.length > 0
      ? `UNCONFIRMED_SETUP: ${waitReasons.join('; ')}.`
      : 'WAIT_FOR_SETUP: Setup criteria not met.';

  return {
    category: 'WAIT / INSUFFICIENT DATA',
    supportingEvidence: supporting,
    missingOrContradictingEvidence: missing,
    waitReason,
    summary: buildSummary('WAIT / INSUFFICIENT DATA', supporting, missing, waitReason),
  };
}
