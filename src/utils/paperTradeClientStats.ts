import type { PaperTradeMarked } from '../types/trading.ts';

/** Win classification shared with the journal cards: breakeven is not a win. */
export function isPositiveRealizedPaperPnl(realizedPnlInr: number | null): boolean {
  return (realizedPnlInr ?? 0) > 0;
}

export interface TodayPaperPnlSummary {
  realizedPnlInr: number | null;
  realizedRoiPct: number | null;
  openMtmInr: number | null;
  realizedTradeCount: number;
  openTradeCount: number;
  hasRealizedData: boolean;
}

/** Keep today's realized results separate from open-position MTM measured since entry. */
export function summarizeTodayPaperPnl(
  closedToday: PaperTradeMarked[],
  openTrades: PaperTradeMarked[],
  openMtmComplete: boolean
): TodayPaperPnlSummary {
  const realizedFactsValid = closedToday.every((trade) =>
    trade.realizedPnlInr !== null &&
    Number.isFinite(trade.realizedPnlInr) &&
    Number.isFinite(trade.entryPrice) &&
    trade.entryPrice > 0 &&
    Number.isFinite(trade.quantity) &&
    trade.quantity > 0 &&
    Number.isInteger(trade.quantity)
  );
  const capitalFactsValid = closedToday.every((trade) =>
    Number.isFinite(trade.entryPrice * trade.quantity) && trade.entryPrice * trade.quantity > 0
  );
  const realizedPnlInr =
    closedToday.length === 0
      ? 0
      : realizedFactsValid
        ? Number(closedToday.reduce((sum, trade) => sum + (trade.realizedPnlInr as number), 0).toFixed(2))
        : null;
  const realizedCapitalInr =
    closedToday.length > 0 && capitalFactsValid
      ? closedToday.reduce((sum, trade) => sum + trade.entryPrice * trade.quantity, 0)
      : 0;
  const realizedRoiPct =
    realizedPnlInr !== null && realizedCapitalInr > 0
      ? Number(((realizedPnlInr / realizedCapitalInr) * 100).toFixed(2))
      : null;

  const openMtmFactsValid = openTrades.every((trade) =>
    trade.unrealizedPnlInr !== null && Number.isFinite(trade.unrealizedPnlInr)
  );
  const openMtmInr =
    openTrades.length === 0
      ? 0
      : openMtmComplete && openMtmFactsValid
        ? Number(openTrades.reduce((sum, trade) => sum + (trade.unrealizedPnlInr as number), 0).toFixed(2))
        : null;

  return {
    realizedPnlInr,
    realizedRoiPct,
    openMtmInr,
    realizedTradeCount: closedToday.length,
    openTradeCount: openTrades.length,
    hasRealizedData: closedToday.length > 0 && realizedPnlInr !== null,
  };
}
