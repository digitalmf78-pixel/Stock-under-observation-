/** Actual long-side reward/risk ratio from the displayed entry, stop, and target levels. */
export function calculateRewardRiskRatio(
  entryPrice: number,
  stopLoss: number,
  targetPrice: number
): number | null {
  const isPositiveFinite = (value: number): boolean =>
    typeof value === 'number' && Number.isFinite(value) && value > 0;

  if (
    !isPositiveFinite(entryPrice) ||
    !isPositiveFinite(stopLoss) ||
    !isPositiveFinite(targetPrice) ||
    stopLoss >= entryPrice ||
    targetPrice <= entryPrice
  ) {
    return null;
  }

  const riskPerShare = entryPrice - stopLoss;
  const rewardPerShare = targetPrice - entryPrice;
  const ratio = rewardPerShare / riskPerShare;
  return Number.isFinite(ratio) && ratio > 0 ? Number(ratio.toFixed(2)) : null;
}
