import type {
  AccumulationStageCategory,
  AccumulationStageEvaluation,
  DeliveryCategory,
  MarketSectorAlignment,
  QualitySetupTier,
  RvolBand,
} from '../src/types/trading.ts';
import {
  isTradeToTradeSeries,
  isUnknownOrConflictingSeries,
} from './deliveryClassifier.ts';
import { isDeliveryABCategory } from './funnelClassifier.ts';

export type { AccumulationStageCategory, AccumulationStageEvaluation, MarketSectorAlignment, QualitySetupTier };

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
  ema44?: number | null;
  aboveEma44?: boolean | null;
  ema21AboveEma44?: boolean | null;
  rsi14?: number | null;
  distFromHighPct?: number | null;
  stopDistancePct?: number | null;
  recentHistoryComplete?: boolean;
  consecutiveUpDays?: number | null;
  gain3dPct?: number | null;
}

export interface OverextensionGuardResult {
  isOverextended: boolean;
  distFromEma21Pct: number | null;
  distFromEma44Pct: number | null;
  reason: string | null;
}

export function evaluateOverextensionGuard(input: {
  closePrice?: number | null;
  ema21?: number | null;
  ema44?: number | null;
  rsi14?: number | null;
  gain3dPct?: number | null;
  consecutiveUpDays?: number | null;
}): OverextensionGuardResult {
  const close = input.closePrice;
  if (typeof close !== 'number' || !Number.isFinite(close) || close <= 0) {
    return { isOverextended: false, distFromEma21Pct: null, distFromEma44Pct: null, reason: null };
  }

  let distFromEma21Pct: number | null = null;
  if (typeof input.ema21 === 'number' && Number.isFinite(input.ema21) && input.ema21 > 0) {
    distFromEma21Pct = Number((((close - input.ema21) / input.ema21) * 100).toFixed(2));
  }

  let distFromEma44Pct: number | null = null;
  if (typeof input.ema44 === 'number' && Number.isFinite(input.ema44) && input.ema44 > 0) {
    distFromEma44Pct = Number((((close - input.ema44) / input.ema44) * 100).toFixed(2));
  }

  const rsi = input.rsi14;
  const reasons: string[] = [];

  // 1. Price stretched > 12% above short-term EMA 21
  if (distFromEma21Pct !== null && distFromEma21Pct > 12.0) {
    reasons.push(`Price +${distFromEma21Pct.toFixed(1)}% above EMA21 (> 12% overextended threshold)`);
  }

  // 2. Price stretched > 18% above EMA 44
  if (distFromEma44Pct !== null && distFromEma44Pct > 18.0) {
    reasons.push(`Price +${distFromEma44Pct.toFixed(1)}% above EMA44 (> 18% overextended threshold)`);
  }

  // 3. RSI >= 78.0 extreme momentum exhaustion / overbought spike
  if (typeof rsi === 'number' && Number.isFinite(rsi) && rsi >= 78.0) {
    reasons.push(`RSI(14) ${rsi.toFixed(1)} in extreme overbought territory (>= 78)`);
  }

  // 4. Parabolic 3-day runup >= 20%
  if (typeof input.gain3dPct === 'number' && Number.isFinite(input.gain3dPct) && input.gain3dPct >= 20.0) {
    reasons.push(`3-day price gain +${input.gain3dPct.toFixed(1)}% exceeds parabolic threshold`);
  }

  const isOverextended = reasons.length > 0;
  return {
    isOverextended,
    distFromEma21Pct,
    distFromEma44Pct,
    reason: isOverextended ? `OVEREXTENDED_CHASE: ${reasons.join('; ')}` : null,
  };
}

export interface MarketSectorAlignmentInput {
  marketRegimeStatus?: string | null;
  sectorStrengthStatus?: string | null;
  niftyRsStatus?: string | null;
  relativeStrengthNifty?: number | null;
}

export function computeMarketSectorAlignment(
  input: MarketSectorAlignmentInput
): MarketSectorAlignment {
  const mStatus = input.marketRegimeStatus ?? 'WAIT_FOR_DATA';
  const sStatus = input.sectorStrengthStatus ?? 'WAIT_FOR_DATA';

  if (mStatus === 'WAIT_FOR_DATA' || sStatus === 'WAIT_FOR_DATA') {
    return 'WAIT_FOR_DATA';
  }

  const isNiftyOutperforming =
    input.niftyRsStatus === 'OUTPERFORMING' ||
    (typeof input.relativeStrengthNifty === 'number' &&
      Number.isFinite(input.relativeStrengthNifty) &&
      input.relativeStrengthNifty > 0);

  const isNiftyUnderperforming =
    input.niftyRsStatus === 'UNDERPERFORMING' ||
    (typeof input.relativeStrengthNifty === 'number' &&
      Number.isFinite(input.relativeStrengthNifty) &&
      input.relativeStrengthNifty < -1.0);

  const isMarketPass = mStatus === 'PASS';
  const isSectorPass = sStatus === 'PASS';
  const isMarketFail = mStatus === 'FAIL';
  const isSectorFail = sStatus === 'FAIL';

  // 1. Supportive: Broad market PASS + Sector strength PASS + stock outperforming NIFTY
  if (isMarketPass && isSectorPass && isNiftyOutperforming) {
    return 'SUPPORTIVE';
  }

  // 2. Counter-trend: Both market and sector failing, or market failing and stock underperforming NIFTY
  if (
    (isMarketFail && isSectorFail) ||
    (isMarketFail && isNiftyUnderperforming) ||
    (isSectorFail && isNiftyUnderperforming)
  ) {
    return 'COUNTER_TREND';
  }

  // 3. Mixed: e.g. Market passes but sector fails, or sector passes but RS neutral/underperforming
  return 'MIXED';
}

export interface PostMortemDiagnosticInput {
  returnPct?: number | null;
  maePct?: number | null;
  stopDistancePct?: number | null;
  outcome?: 'STOP_HIT' | 'TARGET_HIT' | 'TIME_EXIT' | 'OPEN' | string | null;
  isOverextended?: boolean;
  distFromEma21Pct?: number | null;
  rsi14?: number | null;
  marketSectorAlignment?: MarketSectorAlignment | null;
  marketRegimeStatus?: string | null;
  sectorStrengthStatus?: string | null;
  rvol?: number | null;
  setupType?: string | null;
  hasCorporateActionDiscontinuity?: boolean;
}

export function evaluatePostMortemDiagnostics(
  input: PostMortemDiagnosticInput
): string[] {
  const isLoss =
    (typeof input.returnPct === 'number' && input.returnPct < 0) ||
    input.outcome === 'STOP_HIT' ||
    (typeof input.maePct === 'number' &&
      typeof input.stopDistancePct === 'number' &&
      input.stopDistancePct > 0 &&
      input.maePct <= -Math.abs(input.stopDistancePct));

  if (!isLoss) {
    return [];
  }

  const tags: string[] = [];

  // Tag 1: OVEREXTENDED_ENTRY
  if (
    input.isOverextended === true ||
    (typeof input.distFromEma21Pct === 'number' && input.distFromEma21Pct > 12) ||
    (typeof input.rsi14 === 'number' && input.rsi14 >= 75)
  ) {
    tags.push('OVEREXTENDED_ENTRY');
  }

  // Tag 2: COUNTER_TREND_MARKET_SECTOR
  if (
    input.marketSectorAlignment === 'COUNTER_TREND' ||
    input.marketRegimeStatus === 'FAIL' ||
    input.sectorStrengthStatus === 'FAIL'
  ) {
    tags.push('COUNTER_TREND_MARKET_SECTOR');
  }

  // Tag 3: LOW_RVOL_NO_BREAKOUT
  if (
    (typeof input.rvol === 'number' && input.rvol <= 1.5) ||
    input.setupType === 'No Clear Setup'
  ) {
    tags.push('LOW_RVOL_NO_BREAKOUT');
  }

  // Tag 4: UNVERIFIED_DISCONTINUITY
  if (input.hasCorporateActionDiscontinuity === true) {
    tags.push('UNVERIFIED_DISCONTINUITY');
  }

  // Tag 5: STOP_LOSS_HIT
  if (
    input.outcome === 'STOP_HIT' ||
    (typeof input.maePct === 'number' &&
      typeof input.stopDistancePct === 'number' &&
      input.stopDistancePct > 0 &&
      input.maePct <= -Math.abs(input.stopDistancePct))
  ) {
    tags.push('STOP_LOSS_HIT');
  }

  return tags;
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

  const hasDeliveryAB = isDeliveryABCategory(delivCat);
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

  // Evaluate Overextension Guard (distance from EMA21 > 12%, distance from EMA44 > 18%, RSI >= 78, or gain3d >= 20%)
  const overext = evaluateOverextensionGuard({
    closePrice: close,
    ema21: input.ema21,
    ema44: input.ema44,
    rsi14: input.rsi14,
    gain3dPct: input.gain3dPct,
    consecutiveUpDays: input.consecutiveUpDays,
  });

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

    const missingBreakout: string[] = [];
    let qualityTier: QualitySetupTier = 'CONFIRMED_BREAKOUT';
    if (overext.isOverextended && overext.reason) {
      qualityTier = 'OVEREXTENDED_CHASE';
      missingBreakout.push(overext.reason);
    }

    return {
      category: 'BREAKOUT CONFIRMATION',
      qualityTier,
      isOverextended: overext.isOverextended,
      overextensionReason: overext.reason,
      distFromEma21Pct: overext.distFromEma21Pct,
      supportingEvidence: supporting,
      missingOrContradictingEvidence: missingBreakout,
      waitReason: null,
      summary: buildSummary('BREAKOUT CONFIRMATION', supporting, missingBreakout, null),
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
      qualityTier: 'EARLY_ACCUMULATION',
      isOverextended: overext.isOverextended,
      overextensionReason: overext.reason,
      distFromEma21Pct: overext.distFromEma21Pct,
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

  const isPullback =
    aboveEma21 &&
    typeof overext.distFromEma21Pct === 'number' &&
    overext.distFromEma21Pct >= 0 &&
    overext.distFromEma21Pct <= 3.5 &&
    isRsiConstructive;

  const waitQualityTier: QualitySetupTier = overext.isOverextended
    ? 'OVEREXTENDED_CHASE'
    : isPullback
      ? 'PULLBACK_SUPPORT'
      : 'UNCONFIRMED';

  return {
    category: 'WAIT / INSUFFICIENT DATA',
    qualityTier: waitQualityTier,
    isOverextended: overext.isOverextended,
    overextensionReason: overext.reason,
    distFromEma21Pct: overext.distFromEma21Pct,
    supportingEvidence: supporting,
    missingOrContradictingEvidence: missing,
    waitReason,
    summary: buildSummary('WAIT / INSUFFICIENT DATA', supporting, missing, waitReason),
  };
}
