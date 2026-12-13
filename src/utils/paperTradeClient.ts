import type {
  PaperPortfolioSummary,
  PaperTrade,
  PaperTradeMarked,
  PaperTradeSetupMetadata,
} from '../types/trading';
import { authFetch, hasAdminToken } from './authClient';
import { calculatePaperTradeNetMetrics } from './paperTradeCharges';
import { parseJsonResponseSafe } from './safeJsonFetch';

const VAULT_STORAGE_KEY = 'nse_scanner_paper_vault_v1';

interface PaperVaultPayload {
  updatedAtUtc: string;
  trades: PaperTrade[];
  deletedIds: string[];
}

function isValidIsoDate(raw: unknown): raw is string {
  if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return false;
  const parsed = new Date(`${raw}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === raw;
}

function isValidIsoTimestamp(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const match = raw.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?Z$/);
  if (!match || !isValidIsoDate(match[1])) return false;
  const parsed = Date.parse(raw);
  if (!Number.isFinite(parsed)) return false;
  const normalizedFraction = (match[5] ?? '').padEnd(3, '0');
  const expected = match[1] + 'T' + match[2] + ':' + match[3] + ':' + match[4] + '.' + normalizedFraction + 'Z';
  return new Date(parsed).toISOString() === expected;
}

/** Validate local vault rows without inventing a share count, price, date, or source. */
export function sanitizePaperTradeVaultRecord(raw: unknown): PaperTrade | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const t = raw as Record<string, unknown>;
  const id = typeof t.id === 'string' ? t.id.trim().slice(0, 80) : '';
  const symbol = typeof t.symbol === 'string' ? t.symbol.trim().toUpperCase().slice(0, 32) : '';
  const status = t.status === 'OPEN' || t.status === 'CLOSED' ? t.status : null;
  const quantity = t.quantity;
  const entryPrice = t.entryPrice;
  const entryPriceSource =
    t.entryPriceSource === 'MANUAL' || t.entryPriceSource === 'LIVE_YAHOO' || t.entryPriceSource === 'NSE_EOD'
      ? t.entryPriceSource
      : null;

  if (
    !id ||
    !symbol ||
    !status ||
    typeof quantity !== 'number' ||
    !Number.isFinite(quantity) ||
    quantity <= 0 ||
    !Number.isInteger(quantity) ||
    typeof entryPrice !== 'number' ||
    !Number.isFinite(entryPrice) ||
    entryPrice <= 0 ||
    !entryPriceSource ||
    !isValidIsoDate(t.entryDate) ||
    !isValidIsoTimestamp(t.createdAtUtc)
  ) {
    return null;
  }

  const optionalPositivePrice = (value: unknown): number | null | undefined => {
    if (value === null || value === undefined) return null;
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return undefined;
    return Number(value.toFixed(2));
  };
  const stopLoss = optionalPositivePrice(t.stopLoss);
  const targetPrice = optionalPositivePrice(t.targetPrice);
  if (stopLoss === undefined || targetPrice === undefined) return null;
  if (stopLoss !== null && stopLoss >= entryPrice) return null;
  if (targetPrice !== null && targetPrice <= entryPrice) return null;

  const exitPriceSource =
    t.exitPriceSource === 'MANUAL' || t.exitPriceSource === 'LIVE_YAHOO' || t.exitPriceSource === 'NSE_EOD'
      ? t.exitPriceSource
      : null;
  let exitPrice: number | null = null;
  let exitDate: string | null = null;
  let closedAtUtc: string | null = null;
  if (status === 'CLOSED') {
    if (
      typeof t.exitPrice !== 'number' ||
      !Number.isFinite(t.exitPrice) ||
      t.exitPrice <= 0 ||
      !exitPriceSource ||
      !isValidIsoDate(t.exitDate) ||
      !isValidIsoTimestamp(t.closedAtUtc)
    ) {
      return null;
    }
    if (t.exitDate < t.entryDate || Date.parse(t.closedAtUtc) < Date.parse(t.createdAtUtc)) return null;
    exitPrice = Number(t.exitPrice.toFixed(2));
    exitDate = t.exitDate;
    closedAtUtc = t.closedAtUtc;
  }

  const metrics =
    status === 'CLOSED' && exitPrice !== null
      ? calculatePaperTradeNetMetrics(entryPrice, quantity, exitPrice, stopLoss)
      : null;
  const sector = typeof t.sector === 'string' && t.sector.trim() ? t.sector.trim().slice(0, 80) : 'Unclassified';
  const strategyTag =
    typeof t.strategyTag === 'string' && t.strategyTag.trim() ? t.strategyTag.trim().slice(0, 50) : 'Unclassified';
  const notes = typeof t.notes === 'string' ? t.notes.trim().slice(0, 600) : '';
  const setupMetadata =
    t.setupMetadata && typeof t.setupMetadata === 'object' && !Array.isArray(t.setupMetadata)
      ? (t.setupMetadata as PaperTradeSetupMetadata)
      : null;

  return {
    id,
    symbol,
    sector,
    strategyTag,
    status,
    quantity,
    entryDate: t.entryDate,
    entryPrice: Number(entryPrice.toFixed(2)),
    entryPriceSource,
    stopLoss,
    targetPrice,
    exitDate,
    exitPrice,
    exitPriceSource: status === 'CLOSED' ? exitPriceSource : null,
    grossPnlInr: metrics?.grossPnlInr ?? null,
    grossPnlPct: metrics?.grossPnlPct ?? null,
    totalChargesInr: metrics?.totalChargesInr ?? null,
    charges: metrics?.charges ?? null,
    netPnlInr: metrics?.netPnlInr ?? null,
    netPnlPct: metrics?.netPnlPct ?? null,
    grossRMultiple: metrics?.grossRMultiple ?? null,
    netRMultiple: metrics?.netRMultiple ?? null,
    realizedPnlInr: metrics?.realizedPnlInr ?? null,
    realizedPnlPct: metrics?.realizedPnlPct ?? null,
    rMultiple: metrics?.rMultiple ?? null,
    notes,
    setupMetadata,
    createdAtUtc: t.createdAtUtc,
    closedAtUtc,
  };
}

function stripMarks(t: PaperTrade | PaperTradeMarked): PaperTrade | null {
  return sanitizePaperTradeVaultRecord(t);
}

export function readPaperVault(): PaperVaultPayload {
  if (typeof window === 'undefined') {
    return { updatedAtUtc: '', trades: [], deletedIds: [] };
  }
  try {
    const raw = window.localStorage.getItem(VAULT_STORAGE_KEY);
    if (!raw) return { updatedAtUtc: '', trades: [], deletedIds: [] };
    const parsed = JSON.parse(raw) as Partial<PaperVaultPayload>;
    return {
      updatedAtUtc: typeof parsed.updatedAtUtc === 'string' ? parsed.updatedAtUtc : '',
      trades: Array.isArray(parsed.trades)
        ? parsed.trades.map(sanitizePaperTradeVaultRecord).filter((trade): trade is PaperTrade => trade !== null)
        : [],
      deletedIds: Array.isArray(parsed.deletedIds)
        ? parsed.deletedIds.filter((x): x is string => typeof x === 'string')
        : [],
    };
  } catch {
    return { updatedAtUtc: '', trades: [], deletedIds: [] };
  }
}

function writePaperVault(payload: PaperVaultPayload): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(VAULT_STORAGE_KEY, JSON.stringify(payload));
  } catch (err) {
    throw new Error(`LocalStorage vault write failed: ${(err as Error).message || 'Quota exceeded or storage unavailable'}`);
  }
}

function getLocalBackupErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : 'Browser backup could not be updated.';
}

function notifyPortfolioUpdated(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('paper-portfolio-updated'));
  }
}

export function getOpenVaultSymbolCounts(): Record<string, number> {
  const vault = readPaperVault();
  const counts: Record<string, number> = {};
  for (const t of vault.trades) {
    if (t.status === 'OPEN' && t.symbol) {
      const sym = t.symbol.toUpperCase();
      counts[sym] = (counts[sym] || 0) + 1;
    }
  }
  return counts;
}

export function mergePortfolioIntoVault(
  serverTrades: Array<PaperTrade | PaperTradeMarked>,
  extraTrade?: PaperTrade
): void {
  const vault = readPaperVault();
  const deletedSet = new Set(vault.deletedIds);
  const byId = new Map<string, PaperTrade>();

  for (const t of vault.trades) {
    if (!deletedSet.has(t.id)) {
      byId.set(t.id, t);
    }
  }
  for (const t of serverTrades) {
    const cleaned = stripMarks(t);
    if (cleaned && !deletedSet.has(cleaned.id)) {
      byId.set(cleaned.id, cleaned);
    }
  }
  if (extraTrade) {
    const cleaned = stripMarks(extraTrade);
    if (cleaned && !deletedSet.has(cleaned.id)) {
      byId.set(cleaned.id, cleaned);
    }
  }

  const merged = Array.from(byId.values()).sort((a, b) =>
    b.createdAtUtc.localeCompare(a.createdAtUtc)
  );
  writePaperVault({
    updatedAtUtc: new Date().toISOString(),
    trades: merged,
    deletedIds: vault.deletedIds.slice(-200),
  });
}

export function removeTradeFromVault(id: string): void {
  const vault = readPaperVault();
  const deletedSet = new Set(vault.deletedIds);
  deletedSet.add(id);
  writePaperVault({
    updatedAtUtc: new Date().toISOString(),
    trades: vault.trades.filter((t) => t.id !== id),
    deletedIds: Array.from(deletedSet).slice(-200),
  });
}

export function buildFallbackPortfolioFromVault(): PaperPortfolioSummary {
  return buildFallbackPortfolioFromTrades(readPaperVault().trades);
}

export function buildFallbackPortfolioFromTrades(trades: PaperTrade[]): PaperPortfolioSummary {
  const marked: PaperTradeMarked[] = trades.map((t) => ({
    ...t,
    currentPrice: t.status === 'CLOSED' ? t.exitPrice : null,
    currentPriceSource:
      t.status === 'CLOSED'
        ? t.exitPriceSource === 'LIVE_YAHOO'
          ? 'LIVE_YAHOO'
          : t.exitPriceSource === 'NSE_EOD'
            ? 'NSE_EOD'
            : t.exitPriceSource === 'MANUAL'
              ? 'MANUAL'
              : 'DATA NOT AVAILABLE'
        : 'DATA NOT AVAILABLE',
    unrealizedPnlInr: null,
    unrealizedPnlPct: null,
  }));
  const openTrades = marked.filter((t) => t.status === 'OPEN');
  const closedTrades = marked.filter((t) => t.status === 'CLOSED');
  const totalGrossPnlInr = Number(
    closedTrades.reduce((acc, t) => acc + (t.grossPnlInr ?? t.realizedPnlInr ?? 0), 0).toFixed(2)
  );
  const totalChargesInr = Number(
    closedTrades.reduce((acc, t) => acc + (t.totalChargesInr ?? t.charges?.totalCharges ?? 0), 0).toFixed(2)
  );
  const netRealizedPnlInr = Number(
    closedTrades.reduce((acc, t) => acc + (t.netPnlInr ?? t.realizedPnlInr ?? 0), 0).toFixed(2)
  );
  const totalRealizedPnlInr = netRealizedPnlInr;

  const wins = closedTrades.filter((t) => (t.netPnlInr ?? t.realizedPnlInr ?? 0) > 0).length;
  const losses = closedTrades.filter((t) => (t.netPnlInr ?? t.realizedPnlInr ?? 0) <= 0).length;

  const openCapitalInr = Number(
    openTrades.reduce((acc, t) => acc + t.entryPrice * t.quantity, 0).toFixed(2)
  );
  const closedInvestedCapitalInr = Number(
    closedTrades.reduce((acc, t) => acc + t.entryPrice * t.quantity, 0).toFixed(2)
  );
  const grossWin = closedTrades
    .filter((trade) => (trade.netPnlInr ?? trade.realizedPnlInr ?? 0) > 0)
    .reduce((sum, trade) => sum + (trade.netPnlInr ?? trade.realizedPnlInr ?? 0), 0);
  const grossLoss = Math.abs(
    closedTrades
      .filter((trade) => (trade.netPnlInr ?? trade.realizedPnlInr ?? 0) < 0)
      .reduce((sum, trade) => sum + (trade.netPnlInr ?? trade.realizedPnlInr ?? 0), 0)
  );
  const profitFactor = grossLoss > 0 ? Number((grossWin / grossLoss).toFixed(2)) : null;
  const profitFactorIsInfinite = grossLoss === 0 && grossWin > 0;

  return {
    trades: marked,
    stats: {
      totalTrades: marked.length,
      openCount: openTrades.length,
      closedCount: closedTrades.length,
      wins,
      losses,
      winRatePct: closedTrades.length > 0 ? Number(((wins / closedTrades.length) * 100).toFixed(1)) : null,
      totalGrossPnlInr,
      totalChargesInr,
      netRealizedPnlInr,
      totalRealizedPnlInr,
      totalUnrealizedPnlInr: 0,
      netPnlInr: totalRealizedPnlInr,
      avgReturnPct: null,
      avgWinPct: null,
      avgLossPct: null,
      avgRMultiple: null,
      profitFactor,
      profitFactorIsInfinite,
      openCapitalInr,
      closedInvestedCapitalInr,
      totalInvestedCapitalInr: Number((openCapitalInr + closedInvestedCapitalInr).toFixed(2)),
      realizedRoiPct: null,
      totalRoiPct: null,
      openMtmComplete: openTrades.every(
        (t) => t.currentPrice !== null && t.currentPriceSource !== 'DATA NOT AVAILABLE' && t.unrealizedPnlInr !== null
      ),
    },
    byStrategy: [],
  };
}

export async function syncAndLoadPaperPortfolio(options?: {
  live?: boolean;
  forceSync?: boolean;
}): Promise<{ portfolio: PaperPortfolioSummary; restoredCount: number; localBackupError?: string }> {
  const vault = readPaperVault();
  const liveFlag = options?.live !== false;

  if (!hasAdminToken() && !options?.forceSync) {
    const res = await fetch(`/api/paper-trades?live=${liveFlag ? '1' : '0'}`);
    const portfolio = await parseJsonResponseSafe<PaperPortfolioSummary>(res);
    let localBackupError: string | undefined;
    if (Array.isArray(portfolio.trades)) {
      try {
        mergePortfolioIntoVault(portfolio.trades);
      } catch (err) {
        localBackupError = getLocalBackupErrorMessage(err);
      }
    }
    notifyPortfolioUpdated();
    return {
      portfolio,
      restoredCount: 0,
      ...(localBackupError ? { localBackupError } : {}),
    };
  }

  const res = await authFetch('/api/paper-trades/sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      trades: vault.trades,
      deletedIds: vault.deletedIds,
      fetchLive: liveFlag,
    }),
  });
  const json = await parseJsonResponseSafe<{
    portfolio: PaperPortfolioSummary;
    restoredCount?: number;
  }>(res);

  const portfolio = json.portfolio as PaperPortfolioSummary;
  const serverIds = new Set(portfolio.trades.map((t) => t.id));
  // Persist authoritative merged trades to vault (and clear deletedIds already acknowledged)
  let localBackupError: string | undefined;
  try {
    writePaperVault({
      updatedAtUtc: new Date().toISOString(),
      trades: portfolio.trades.map(stripMarks).filter((trade): trade is PaperTrade => trade !== null),
      deletedIds: vault.deletedIds.filter((id) => serverIds.has(id)).slice(-200),
    });
  } catch (err) {
    localBackupError = getLocalBackupErrorMessage(err);
  }
  notifyPortfolioUpdated();
  return {
    portfolio,
    restoredCount: Number(json.restoredCount) || 0,
    ...(localBackupError ? { localBackupError } : {}),
  };
}

export async function fetchPaperPortfolioSummary(symbol: string): Promise<PaperPortfolioSummary> {
  const normalizedSymbol = symbol.trim().toUpperCase();
  if (!normalizedSymbol) throw new Error('A symbol is required for scoped paper portfolio stats.');
  const res = await fetch(`/api/paper-trades?symbol=${encodeURIComponent(normalizedSymbol)}&live=1`);
  return parseJsonResponseSafe<PaperPortfolioSummary>(res);
}

export async function executePaperBuy(payload: {
  symbol: string;
  quantity?: number;
  entryPrice?: number;
  stopLoss?: number;
  targetPrice?: number;
  strategyTag?: string;
  notes?: string;
  setupMetadata?: PaperTradeSetupMetadata | null;
  preferLive?: boolean;
}): Promise<{ trade: PaperTrade; portfolio: PaperPortfolioSummary; localBackupError?: string }> {
  const res = await authFetch('/api/paper-trades/buy', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const json = await parseJsonResponseSafe<{
    trade: PaperTrade;
    portfolio: PaperPortfolioSummary;
  }>(res);
  let localBackupError: string | undefined;
  try {
    mergePortfolioIntoVault(json.portfolio?.trades || [], json.trade);
  } catch (err) {
    localBackupError = getLocalBackupErrorMessage(err);
  }
  notifyPortfolioUpdated();
  return {
    ...json,
    ...(localBackupError ? { localBackupError } : {}),
  };
}

export async function executePaperSell(
  id: string,
  payload?: { exitPrice?: number; notes?: string }
): Promise<{ trade: PaperTrade; portfolio: PaperPortfolioSummary; localBackupError?: string }> {
  const res = await authFetch(`/api/paper-trades/${encodeURIComponent(id)}/sell`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload || {}),
  });
  const json = await parseJsonResponseSafe<{
    trade: PaperTrade;
    portfolio: PaperPortfolioSummary;
  }>(res);
  let localBackupError: string | undefined;
  try {
    mergePortfolioIntoVault(json.portfolio?.trades || [], json.trade);
  } catch (err) {
    localBackupError = getLocalBackupErrorMessage(err);
  }
  notifyPortfolioUpdated();
  return {
    ...json,
    ...(localBackupError ? { localBackupError } : {}),
  };
}

export async function executePaperDelete(id: string): Promise<PaperPortfolioSummary> {
  const res = await authFetch(`/api/paper-trades/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
  const json = await parseJsonResponseSafe<PaperPortfolioSummary>(res);
  removeTradeFromVault(id);
  notifyPortfolioUpdated();
  return json;
}
