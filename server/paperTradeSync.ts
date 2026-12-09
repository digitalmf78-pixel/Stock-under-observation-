import type { PaperTrade } from '../src/types/trading.ts';
import { resolvePaperBuyAllocation, type PaperBuyAllocation } from './paperTradeAllocation.ts';



/** Enforce the same open-position and portfolio caps when restoring a client backup. */
export function validateOpenPaperTradeRestoreAllocation(
  restored: PaperTrade,
  currentTrades: PaperTrade[]
): PaperBuyAllocation | null {
  if (restored.status !== 'OPEN') return null;
  return resolvePaperBuyAllocation(restored.entryPrice, restored.quantity, currentTrades);
}

function sameMoney(a: number | null, b: number | null): boolean {
  if (a === null || b === null) return a === b;
  return Number.isFinite(a) && Number.isFinite(b) && Math.round(a * 100) === Math.round(b * 100);
}

function exitNotePreservesEntryNotes(existingNotes: string, restoredNotes: string): boolean {
  if (restoredNotes === existingNotes) return true;
  const prefix = existingNotes ? `${existingNotes} | Exit: ` : 'Exit: ';
  return restoredNotes.startsWith(prefix);
}

/**
 * A client backup may recover a server-rolled-back SELL, but it cannot rewrite
 * the server's original entry basis, sizing, risk levels, or strategy metadata.
 */
export function mergeClientClosedPaperTrade(
  existing: PaperTrade,
  restored: PaperTrade
): PaperTrade | null {
  const compatible =
    existing.status === 'OPEN' &&
    restored.status === 'CLOSED' &&
    existing.id === restored.id &&
    existing.symbol === restored.symbol &&
    existing.sector === restored.sector &&
    existing.strategyTag === restored.strategyTag &&
    existing.quantity === restored.quantity &&
    existing.entryDate === restored.entryDate &&
    sameMoney(existing.entryPrice, restored.entryPrice) &&
    existing.entryPriceSource === restored.entryPriceSource &&
    sameMoney(existing.stopLoss, restored.stopLoss) &&
    sameMoney(existing.targetPrice, restored.targetPrice) &&
    exitNotePreservesEntryNotes(existing.notes, restored.notes) &&
    restored.exitPrice !== null &&
    Number.isFinite(restored.exitPrice) &&
    restored.exitPrice > 0 &&
    restored.exitDate !== null &&
    restored.closedAtUtc !== null;

  if (!compatible) return null;

  return {
    ...existing,
    status: 'CLOSED',
    exitDate: restored.exitDate,
    exitPrice: restored.exitPrice,
    exitPriceSource: restored.exitPriceSource,
    realizedPnlInr: restored.realizedPnlInr,
    realizedPnlPct: restored.realizedPnlPct,
    rMultiple: restored.rMultiple,
    notes: restored.notes,
    closedAtUtc: restored.closedAtUtc,
  };
}
