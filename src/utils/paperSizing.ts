export const PAPER_TRADING_MAX_POSITION_CAPITAL_INR = 25_000;

// Preview the existing automatic allocation before portfolio-wide checks.
export function defaultPaperShares(entryPrice: number): number {
  if (!Number.isFinite(entryPrice) || entryPrice <= 0) return 0;
  return Math.floor(PAPER_TRADING_MAX_POSITION_CAPITAL_INR / entryPrice);
}
