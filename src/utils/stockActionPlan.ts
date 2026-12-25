import type { HistoricalCatalystWinRateSummary, ScreenerRow } from '../types/trading.ts';

export type StockActionStance =
  | 'BUY_IN_ZONE'
  | 'WAIT_PULLBACK'
  | 'DO_NOT_CHASE'
  | 'AVOID';

export interface EstimatedHoldingWindow {
  available: boolean;
  minSessions: number | null;
  maxSessions: number | null;
  label: string;
  basis: string;
}

export interface StockActionPlan {
  symbol: string;
  refPrice: number | null;
  ema21: number | null;
  ema44: number | null;
  distFromEma21Pct: number | null;
  buyZoneLow: number | null;
  buyZoneHigh: number | null;
  maxChaseCap: number | null;
  stopLoss: number | null;
  targetPrice: number | null;
  rewardRiskRatio: number | null;
  target1Price: number | null;
  target1RewardRisk: number | null;
  target2Price: number | null;
  target2RewardRisk: number | null;
  holdingWindow: EstimatedHoldingWindow;
  uTurnTarget: number | null;
  uTurnStopLoss: number | null;
  isDoNotChase: boolean;
  stance: StockActionStance;
  stanceLabel: 'BUY IN ZONE' | 'WAIT PULLBACK' | 'DO NOT CHASE' | 'AVOID';
  stanceReason: string;
}

function round2(value: number): number {
  return Number(value.toFixed(2));
}

function roundRewardRiskRatio(value: number): number {
  // Add a tiny decimal tolerance to prevent binary floating-point midpoints rounding down.
  return Number((Math.round((value + 1e-12) * 10) / 10).toFixed(1));
}

export function computeEstimatedHoldingWindow(params: {
  refPrice: number | null;
  stopLoss: number | null;
  target1Price: number | null;
  target2Price: number | null;
  atrPct: number | null;
  sessionsCount?: number | null;
  uTurnStatus?: ScreenerRow['uTurnStatus'];
  isContracting?: boolean;
  catalystWinRate?: HistoricalCatalystWinRateSummary | null;
}): EstimatedHoldingWindow {
  const {
    refPrice,
    stopLoss,
    target1Price,
    target2Price,
    atrPct,
    sessionsCount,
    uTurnStatus,
    isContracting,
    catalystWinRate,
  } = params;

  if (
    refPrice === null ||
    stopLoss === null ||
    target1Price === null ||
    target2Price === null ||
    refPrice <= stopLoss ||
    target1Price <= refPrice ||
    target2Price <= refPrice ||
    typeof atrPct !== 'number' ||
    !Number.isFinite(atrPct) ||
    atrPct <= 0 ||
    (typeof sessionsCount === 'number' && sessionsCount < 14)
  ) {
    return {
      available: false,
      minSessions: null,
      maxSessions: null,
      label: 'N/A',
      basis: 'Insufficient ATR(14) or valid entry/stop/target levels to estimate holding duration.',
    };
  }

  const t1DistPct = ((target1Price - refPrice) / refPrice) * 100;
  const t2DistPct = ((target2Price - refPrice) / refPrice) * 100;

  let minSessions = Math.round(Math.max(2, t1DistPct / (atrPct * 0.65)));
  let maxSessions = Math.round(Math.max(minSessions + 3, t2DistPct / (atrPct * 0.42)));

  if (uTurnStatus === 'ACTIVE_TRIGGER' || uTurnStatus === 'CONFIRMED_SUPPORT') {
    maxSessions += 2;
  }
  if (isContracting) {
    minSessions = Math.max(2, minSessions);
  }

  minSessions = Math.min(30, Math.max(2, minSessions));
  maxSessions = Math.min(45, Math.max(minSessions + 2, maxSessions));

  const catalystClause =
    catalystWinRate?.status === 'ELIGIBLE' && catalystWinRate.matchedEventsCount >= 3
      ? ` & ${catalystWinRate.matchedEventsCount} prior +5D catalyst reactions`
      : '';

  return {
    available: true,
    minSessions,
    maxSessions,
    label: `${minSessions}–${maxSessions} sessions (est.)`,
    basis: `Indicative estimate from ATR(14) ${atrPct.toFixed(1)}% vs T1 (+${t1DistPct.toFixed(1)}%) & T2 (+${t2DistPct.toFixed(1)}%)${catalystClause} — pace is not guaranteed.`,
  };
}

export function isValidLongRiskPlan(
  plan: Pick<StockActionPlan, 'refPrice' | 'stopLoss' | 'targetPrice'> | null | undefined
): boolean {
  const isPositiveFinite = (value: number | null): value is number =>
    typeof value === 'number' && Number.isFinite(value) && value > 0;

  return Boolean(
    plan &&
      isPositiveFinite(plan.refPrice) &&
      isPositiveFinite(plan.stopLoss) &&
      isPositiveFinite(plan.targetPrice) &&
      plan.stopLoss < plan.refPrice &&
      plan.targetPrice > plan.refPrice
  );
}

export function deriveStockActionPlan(
  summary: ScreenerRow,
  livePrice?: number | null,
  catalystWinRate?: HistoricalCatalystWinRateSummary | null
): StockActionPlan {
  const hasLivePrice =
    typeof livePrice === 'number' && Number.isFinite(livePrice) && livePrice > 0;

  const eodClose =
    typeof summary.closePrice === 'number' &&
    Number.isFinite(summary.closePrice) &&
    summary.closePrice > 0
      ? round2(summary.closePrice)
      : null;

  const refPrice = hasLivePrice ? round2(livePrice as number) : eodClose;
  const anchorPrice = eodClose ?? refPrice;

  const ema21 =
    typeof summary.ema21 === 'number' && Number.isFinite(summary.ema21) && summary.ema21 > 0
      ? round2(summary.ema21)
      : null;

  const ema44 =
    typeof summary.ema44 === 'number' && Number.isFinite(summary.ema44) && summary.ema44 > 0
      ? round2(summary.ema44)
      : null;

  const distFromEma21Pct =
    refPrice !== null && ema21 !== null && ema21 > 0
      ? round2(((refPrice - ema21) / ema21) * 100)
      : typeof summary.accumulationStage?.distFromEma21Pct === 'number' &&
          Number.isFinite(summary.accumulationStage.distFromEma21Pct)
        ? round2(summary.accumulationStage.distFromEma21Pct)
        : null;

  // Entry bands and chase limits require the actual EMA21 input; do not synthesize
  // indicator levels from the closing price when EMA21 is unavailable.
  const buyZoneLow =
    anchorPrice !== null && ema21 !== null
      ? round2(Math.max(ema21 * 0.985, Math.min(anchorPrice, ema21)))
      : null;

  const buyZoneHigh = ema21 !== null ? round2(ema21 * 1.025) : null;

  const maxChaseCap = ema21 !== null ? round2(ema21 * 1.05) : null;

  const hasValidUTurnBottom =
    summary.uTurnStatus === 'ACTIVE_TRIGGER' ||
    summary.uTurnStatus === 'CONFIRMED_SUPPORT';

  const uTurnTarget =
    typeof summary.uTurnTarget === 'number' &&
    Number.isFinite(summary.uTurnTarget) &&
    summary.uTurnTarget > 0
      ? round2(summary.uTurnTarget)
      : null;

  const uTurnStopLoss =
    typeof summary.uTurnStopLoss === 'number' &&
    Number.isFinite(summary.uTurnStopLoss) &&
    summary.uTurnStopLoss > 0
      ? round2(summary.uTurnStopLoss)
      : null;

  // Only use an actual supplied stop or the recorded U-Turn invalidation level.
  // A percentage-derived stop would look like sourced data and can falsely validate a trade.
  const stopLoss =
    typeof summary.suggestedStopLoss === 'number' &&
    Number.isFinite(summary.suggestedStopLoss) &&
    summary.suggestedStopLoss > 0
      ? round2(summary.suggestedStopLoss)
      : hasValidUTurnBottom && uTurnStopLoss !== null
        ? uTurnStopLoss
        : null;

  const anchorRiskPerShare =
    anchorPrice !== null && stopLoss !== null && anchorPrice > stopLoss
      ? Math.max(0.50, anchorPrice - stopLoss)
      : null;

  const targetPrice =
    anchorPrice !== null && anchorRiskPerShare !== null
      ? round2(anchorPrice + anchorRiskPerShare * 2.2)
      : null;

  const target1Price =
    anchorPrice !== null && anchorRiskPerShare !== null
      ? hasValidUTurnBottom &&
        uTurnTarget !== null &&
        uTurnTarget >= anchorPrice + anchorRiskPerShare * 1.1 &&
        uTurnTarget <= anchorPrice + anchorRiskPerShare * 2.1
        ? uTurnTarget
        : round2(anchorPrice + anchorRiskPerShare * 1.5)
      : null;

  const target2Price =
    anchorPrice !== null && anchorRiskPerShare !== null && target1Price !== null
      ? round2(
          Math.max(
            target1Price + anchorRiskPerShare * 0.8,
            anchorPrice + anchorRiskPerShare * 2.5
          )
        )
      : null;

  // R:R uses the actual live entry-to-stop distance and returns null if live price already exceeded target.
  const liveRiskPerShare =
    refPrice !== null && stopLoss !== null && refPrice > stopLoss
      ? refPrice - stopLoss
      : null;

  const rewardRiskRatio =
    refPrice !== null && targetPrice !== null && targetPrice > refPrice && liveRiskPerShare !== null
      ? roundRewardRiskRatio((targetPrice - refPrice) / liveRiskPerShare)
      : null;

  const target1RewardRisk =
    refPrice !== null && target1Price !== null && target1Price > refPrice && liveRiskPerShare !== null
      ? roundRewardRiskRatio((target1Price - refPrice) / liveRiskPerShare)
      : null;

  const target2RewardRisk =
    refPrice !== null && target2Price !== null && target2Price > refPrice && liveRiskPerShare !== null
      ? roundRewardRiskRatio((target2Price - refPrice) / liveRiskPerShare)
      : null;

  const isOverextended = hasLivePrice
    ? Boolean(
        (distFromEma21Pct !== null && distFromEma21Pct > 6.0) ||
          (ema21 === null && summary.isOverextended)
      )
    : Boolean(
        summary.isOverextended ||
          summary.qualityTier === 'OVEREXTENDED_CHASE' ||
          (distFromEma21Pct !== null && distFromEma21Pct > 6.0)
      );

  const isDoNotChase = Boolean(
    isOverextended ||
      (refPrice !== null && maxChaseCap !== null && refPrice > maxChaseCap)
  );

  const isAboveEma21 =
    hasLivePrice && refPrice !== null && ema21 !== null
      ? refPrice >= ema21
      : summary.aboveEma21;

  const brokeBelowStopLoss = Boolean(
    refPrice !== null && stopLoss !== null && refPrice <= stopLoss
  );

  const hasAvoidRisk =
    refPrice === null ||
    !isValidLongRiskPlan({ refPrice, stopLoss, targetPrice }) ||
    brokeBelowStopLoss ||
    summary.liquidityPass === false ||
    summary.uTurnStatus === 'BROKEN_DOWN' ||
    (summary.fundamentalFailCount ?? 0) >= 3 ||
    (isAboveEma21 === false &&
      !hasValidUTurnBottom &&
      summary.swingTier === 'NONE');

  const hasStrongDeliv =
    summary.deliveryCategory === 'A_AND_B' ||
    summary.deliveryCategory === 'A_ONLY';

  const hasConstructiveSetup =
    summary.swingTier === 'TIER_1_READY' ||
    summary.swingTier === 'TIER_2_ACCUMULATION' ||
    summary.qualityTier === 'EARLY_ACCUMULATION' ||
    summary.qualityTier === 'PULLBACK_SUPPORT' ||
    hasValidUTurnBottom;

  const inBuyZone =
    refPrice !== null &&
    buyZoneLow !== null &&
    buyZoneHigh !== null &&
    refPrice <= buyZoneHigh &&
    refPrice >= buyZoneLow * 0.985;

  let stance: StockActionStance;
  let stanceLabel: StockActionPlan['stanceLabel'];
  let stanceReason: string;

  if (hasAvoidRisk) {
    stance = 'AVOID';
    stanceLabel = 'AVOID';
    if (refPrice === null) {
      stanceReason = 'Valid closing price unavailable';
    } else if (brokeBelowStopLoss && stopLoss !== null) {
      stanceReason = `Reference price is at or below stop-loss ₹${stopLoss.toFixed(2)}`;
    } else if (!isValidLongRiskPlan({ refPrice, stopLoss, targetPrice })) {
      stanceReason = 'Valid entry, stop-loss below entry, and target above entry are required';
    } else if (summary.liquidityPass === false) {
      stanceReason = summary.liquidityTier === 'WAIT_FOR_DATA'
        ? 'WAIT_FOR_DATA · Liquidity cannot be verified for this session'
        : 'Turnover below minimum liquidity threshold';
    } else if (summary.uTurnStatus === 'BROKEN_DOWN') {
      stanceReason = 'U-Turn support broken below stop-loss';
    } else if ((summary.fundamentalFailCount ?? 0) >= 3) {
      stanceReason = `${summary.fundamentalFailCount} fundamental audit gates failed`;
    } else {
      stanceReason = 'Below EMA21 with no active reversal trigger';
    }
  } else if (isDoNotChase) {
    stance = 'DO_NOT_CHASE';
    stanceLabel = 'DO NOT CHASE';
    stanceReason =
      distFromEma21Pct !== null
        ? `Extended +${distFromEma21Pct.toFixed(1)}% above EMA21 (wait pullback)`
        : 'Price exceeds max chase cap';
  } else if (
    inBuyZone &&
    hasConstructiveSetup &&
    (isAboveEma21 === true || hasValidUTurnBottom) &&
    (hasStrongDeliv || hasValidUTurnBottom)
  ) {
    stance = 'BUY_IN_ZONE';
    stanceLabel = 'BUY IN ZONE';
    stanceReason = hasValidUTurnBottom
      ? `Active ${summary.uTurnStatus?.replace(/_/g, ' ')} near zone`
      : 'Near EMA21 base with verified delivery backing';
  } else {
    stance = 'WAIT_PULLBACK';
    stanceLabel = 'WAIT PULLBACK';
    stanceReason =
      refPrice !== null && buyZoneHigh !== null && refPrice > buyZoneHigh
        ? `Above buy zone (wait dip toward ₹${buyZoneHigh.toFixed(0)})`
        : 'Wait for EMA21 reclaim or stronger delivery confirmation';
  }

  const holdingWindow = computeEstimatedHoldingWindow({
    refPrice,
    stopLoss,
    target1Price: hasAvoidRisk ? null : target1Price,
    target2Price: hasAvoidRisk ? null : target2Price,
    atrPct: summary.atrPct,
    sessionsCount: summary.sessionsCount,
    uTurnStatus: summary.uTurnStatus,
    isContracting:
      summary.baseContraction?.status === 'DRY_UP_AND_TIGHT' ||
      summary.baseContraction?.status === 'VOLUME_DRY_UP' ||
      summary.baseContraction?.status === 'TIGHT_RANGE',
    catalystWinRate: catalystWinRate ?? null,
  });

  return {
    symbol: summary.symbol,
    refPrice,
    ema21,
    ema44,
    distFromEma21Pct,
    buyZoneLow,
    buyZoneHigh,
    maxChaseCap,
    stopLoss,
    targetPrice,
    rewardRiskRatio,
    target1Price: hasAvoidRisk ? null : target1Price,
    target1RewardRisk: hasAvoidRisk ? null : target1RewardRisk,
    target2Price: hasAvoidRisk ? null : target2Price,
    target2RewardRisk: hasAvoidRisk ? null : target2RewardRisk,
    holdingWindow,
    uTurnTarget,
    uTurnStopLoss,
    isDoNotChase,
    stance,
    stanceLabel,
    stanceReason,
  };
}
