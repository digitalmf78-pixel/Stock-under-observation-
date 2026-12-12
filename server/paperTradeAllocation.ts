import { defaultPaperShares, PAPER_TRADING_MAX_POSITION_CAPITAL_INR } from '../src/utils/paperSizing.ts';
export const PAPER_TRADING_MAX_OPEN_POSITIONS = 4;
export { PAPER_TRADING_MAX_POSITION_CAPITAL_INR } from '../src/utils/paperSizing.ts';
export const PAPER_TRADING_MAX_PORTFOLIO_CAPITAL_INR = 100_000;

export interface PaperTradingOpenPosition {
  status: 'OPEN' | 'CLOSED';
  entryPrice: number;
  quantity: number;
}

export interface PaperBuyAllocation {
  quantity: number;
  positionCapitalInr: number;
  openPositionCount: number;
  openCapitalInr: number;
  remainingCapitalInr: number;
}

/**
 * Resolve and enforce the existing paper-allocation limits server-side.
 * Price must already be normalized to paise (two decimals).
 */
export function resolvePaperBuyAllocation(
  entryPrice: number,
  requestedQuantity: unknown,
  trades: PaperTradingOpenPosition[]
): PaperBuyAllocation {
  if (!Number.isFinite(entryPrice) || entryPrice <= 0) {
    throw new Error('Paper BUY entry price must be finite and greater than zero.');
  }

  const autoQuantity =
    requestedQuantity === undefined || requestedQuantity === null || requestedQuantity === ''
      ? true
      : false;

  let quantity: number;
  if (autoQuantity) {
    quantity = defaultPaperShares(entryPrice);
    if (quantity < 1) {
      throw new Error('No whole share fits within the ₹25,000 default paper-position allocation.');
    }
  } else {
    const requested = Number(requestedQuantity);
    if (!Number.isFinite(requested) || requested <= 0 || !Number.isInteger(requested)) {
      throw new Error('Paper BUY quantity must be a positive whole number of shares.');
    }
    quantity = requested;
  }

  const positionCapitalPaise = Math.round(entryPrice * 100) * quantity;
  const maxPositionCapitalPaise = PAPER_TRADING_MAX_POSITION_CAPITAL_INR * 100;
  if (autoQuantity && positionCapitalPaise > maxPositionCapitalPaise) {
    throw new Error('Auto-sized Paper BUY position capital exceeds the ₹25,000 default allocation cap.');
  }

  const openTrades = trades.filter((trade) => trade.status === 'OPEN');
  let openCapitalPaise = 0;
  for (const trade of openTrades) {
    if (
      !Number.isFinite(trade.entryPrice) ||
      trade.entryPrice <= 0 ||
      !Number.isFinite(trade.quantity) ||
      trade.quantity <= 0 ||
      !Number.isInteger(trade.quantity)
    ) {
      throw new Error('Existing open paper-trade allocation data is invalid; new BUY is blocked.');
    }
    openCapitalPaise += Math.round(trade.entryPrice * 100) * trade.quantity;
  }

  if (openTrades.length >= PAPER_TRADING_MAX_OPEN_POSITIONS) {
    throw new Error('Maximum four open paper positions are already allocated.');
  }

  const totalAfterBuyPaise = openCapitalPaise + positionCapitalPaise;
  const maxPortfolioCapitalPaise = PAPER_TRADING_MAX_PORTFOLIO_CAPITAL_INR * 100;
  if (totalAfterBuyPaise > maxPortfolioCapitalPaise) {
    throw new Error('Paper BUY would exceed the ₹1,00,000 total open-portfolio capital cap.');
  }

  return {
    quantity,
    positionCapitalInr: Number((positionCapitalPaise / 100).toFixed(2)),
    openPositionCount: openTrades.length,
    openCapitalInr: Number((openCapitalPaise / 100).toFixed(2)),
    remainingCapitalInr: Number(((maxPortfolioCapitalPaise - totalAfterBuyPaise) / 100).toFixed(2)),
  };
}

export function validatePaperBuyRiskLevels(
  entryPrice: number,
  stopLoss: number,
  targetPrice: number
): { stopLoss: number; targetPrice: number } {
  if (
    !Number.isFinite(entryPrice) ||
    entryPrice <= 0 ||
    !Number.isFinite(stopLoss) ||
    stopLoss <= 0 ||
    stopLoss >= entryPrice
  ) {
    throw new Error('Paper BUY requires a finite positive stop-loss strictly below entry.');
  }
  if (!Number.isFinite(targetPrice) || targetPrice <= entryPrice) {
    throw new Error('Paper BUY requires a finite positive target strictly above entry.');
  }
  return {
    stopLoss: Number(stopLoss.toFixed(2)),
    targetPrice: Number(targetPrice.toFixed(2)),
  };
}

/** Reject fractional share counts when restoring locally persisted paper trades. */
export function normalizeIncomingPaperTradeQuantity(raw: unknown): number | null {
  const quantity = Number(raw);
  return Number.isFinite(quantity) && quantity > 0 && Number.isInteger(quantity)
    ? quantity
    : null;
}

/** Missing optional prices return null; supplied invalid prices throw rather than silently falling back. */
export function resolveOptionalPositivePrice(raw: unknown, label: string): number | null {
  if (raw === undefined || raw === null || raw === '') return null;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`A supplied ${label} must be finite and greater than zero.`);
  }
  return Number(value.toFixed(2));
}

export interface PaperTradeRealizedMetrics {
  realizedPnlInr: number;
  realizedPnlPct: number;
  rMultiple: number | null;
}

/** Calculate long equity trade P&L consistently at close and during client-record restoration. */
export function calculatePaperTradeRealizedMetrics(
  entryPrice: number,
  quantity: number,
  exitPrice: number,
  stopLoss: number | null
): PaperTradeRealizedMetrics {
  if (
    !Number.isFinite(entryPrice) ||
    entryPrice <= 0 ||
    !Number.isFinite(quantity) ||
    quantity <= 0 ||
    !Number.isInteger(quantity) ||
    !Number.isFinite(exitPrice) ||
    exitPrice <= 0
  ) {
    throw new Error('Paper trade realized metrics require valid positive prices and whole-share quantity.');
  }
  const realizedPnlInr = Number(((exitPrice - entryPrice) * quantity).toFixed(2));
  const realizedPnlPct = Number((((exitPrice - entryPrice) / entryPrice) * 100).toFixed(2));
  const riskPerShare =
    stopLoss !== null && Number.isFinite(stopLoss) && stopLoss > 0 && entryPrice > stopLoss
      ? entryPrice - stopLoss
      : null;
  const rMultiple =
    riskPerShare !== null && riskPerShare > 0
      ? Number(((exitPrice - entryPrice) / riskPerShare).toFixed(2))
      : null;
  return { realizedPnlInr, realizedPnlPct, rMultiple };
}

export interface PaperTradeMtmEvidence {
  currentPrice: number | null;
  currentPriceSource: 'LIVE_YAHOO' | 'NSE_EOD' | 'MANUAL' | 'DATA NOT AVAILABLE';
  currentPriceIsStale?: boolean;
  unrealizedPnlInr: number | null;
}

/** ROI is complete only when every open position has a non-stale, sourced mark and computed MTM. */
export function isPaperTradeMtmComplete(openTrades: PaperTradeMtmEvidence[]): boolean {
  return openTrades.every(
    (trade) =>
      trade.currentPrice !== null &&
      trade.currentPriceSource !== 'DATA NOT AVAILABLE' &&
      trade.currentPriceIsStale !== true &&
      trade.unrealizedPnlInr !== null
  );
}
