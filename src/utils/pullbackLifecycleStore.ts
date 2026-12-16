import type { LiveEmaCandleSignal, ScreenerRow, SwingRadarItem } from '../types/trading';
import { toIstCalendarDate } from './quoteFreshness';

export type PullbackLifecycleStage = 'DISCOVERED' | 'PULLBACK_RETEST' | 'TRIGGERED_BUY' | 'EXPIRED';

export interface TrackedPullbackItem {
  symbol: string;
  companyName: string;
  sector: string;
  setupType: string;
  discoveryDate: string;
  discoveryPrice: number;
  ema21AtDiscovery: number | null;
  ema44AtDiscovery: number | null;
  stage: PullbackLifecycleStage;
  lastCheckedDate: string;
  lastClosePrice: number;
  fundamentalStatus?: string;
  isDebtFree?: boolean;
  operatingCashFlowInr?: number | null;
  avgTurnover20DCr?: number | null;
  delivPer?: number | null;
  actionStance?: string;
  distFromEma21Pct?: number | null;
  notes?: string;
}

const STORAGE_KEY = 'nse_v8_pullback_lifecycle_tracker_v1';

const STAGE_ORDER: Record<PullbackLifecycleStage, number> = {
  DISCOVERED: 0,
  PULLBACK_RETEST: 1,
  TRIGGERED_BUY: 2,
  EXPIRED: 3,
};

// Automatic refreshes and repeated adds cannot erase a recorded milestone.
// Explicit manual stage changes still go through updatePullbackItemStage.
function advanceStage(current: PullbackLifecycleStage, proposed: PullbackLifecycleStage): PullbackLifecycleStage {
  return STAGE_ORDER[proposed] > STAGE_ORDER[current] ? proposed : current;
}

function hasUsableQuote(signal: LiveEmaCandleSignal): boolean {
  const quote = signal.liveQuote;
  return Boolean(quote?.available && quote.isStale === false &&
    typeof quote.livePrice === 'number' && Number.isFinite(quote.livePrice) && quote.livePrice > 0 &&
    (!signal.isLiveMarketActive || (quote.isLive && !quote.isMarketClosed)));
}

export function loadTrackedPullbackItems(): TrackedPullbackItem[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveTrackedPullbackItems(items: TrackedPullbackItem[]): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
  } catch {
    // Ignore storage quota errors
  }
}

export function addTrackedPullbackItem(item: Omit<TrackedPullbackItem, 'discoveryDate' | 'stage' | 'lastCheckedDate'> & { stage?: PullbackLifecycleStage }): TrackedPullbackItem[] {
  const items = loadTrackedPullbackItems();
  const symbol = item.symbol.trim().toUpperCase();
  const today = toIstCalendarDate();
  
  const existingIdx = items.findIndex((i) => i.symbol.trim().toUpperCase() === symbol);
  const previous = existingIdx >= 0 ? items[existingIdx] : undefined;
  const newItem: TrackedPullbackItem = {
    ...previous,
    ...item,
    symbol,
    discoveryDate: existingIdx >= 0 ? items[existingIdx].discoveryDate : today,
    discoveryPrice: existingIdx >= 0 ? items[existingIdx].discoveryPrice : item.discoveryPrice,
    ema21AtDiscovery: existingIdx >= 0 ? items[existingIdx].ema21AtDiscovery : (item.ema21AtDiscovery ?? null),
    ema44AtDiscovery: existingIdx >= 0 ? items[existingIdx].ema44AtDiscovery : (item.ema44AtDiscovery ?? null),
    setupType: previous && STAGE_ORDER[previous.stage] > STAGE_ORDER[item.stage ?? 'DISCOVERED']
      ? previous.setupType : item.setupType,
    stage: previous ? advanceStage(previous.stage, item.stage ?? 'DISCOVERED') : item.stage ?? 'DISCOVERED',
    lastCheckedDate: today,
    lastClosePrice: item.lastClosePrice,
  };

  if (existingIdx >= 0) {
    items[existingIdx] = newItem;
  } else {
    items.unshift(newItem);
  }
  saveTrackedPullbackItems(items);
  return items;
}

export function addTrackedFromLiveSignal(signal: LiveEmaCandleSignal): TrackedPullbackItem[] {
  if (!hasUsableQuote(signal)) return loadTrackedPullbackItems();
  const hasRetest = signal.liveEma21RetestBounce || signal.liveEma44RetestBounce;
  const stage: PullbackLifecycleStage =
    hasRetest && signal.antiTrapVerdict === 'VERIFIED_SAFE'
      ? 'TRIGGERED_BUY'
      : hasRetest || signal.isInPullbackZone
        ? 'PULLBACK_RETEST'
        : 'DISCOVERED';

  const price = signal.liveQuote.livePrice ?? signal.eodClose;

  return addTrackedPullbackItem({
    symbol: signal.symbol,
    companyName: signal.companyName,
    sector: signal.sector,
    setupType: signal.liveSignalLabel,
    discoveryPrice: price,
    ema21AtDiscovery: signal.ema21,
    ema44AtDiscovery: signal.ema44,
    stage,
    lastClosePrice: price,
    fundamentalStatus: signal.fundamentalStatus,
    isDebtFree: signal.isDebtFree,
    operatingCashFlowInr: signal.operatingCashFlowInr,
    avgTurnover20DCr: signal.avgTurnover20DCr,
    delivPer: signal.delivPer,
    distFromEma21Pct: signal.distFromEma21Pct,
    notes: `Added from Live Scanner: ${signal.liveSignalDescription}`,
  });
}

export function removeTrackedPullbackItem(symbol: string): TrackedPullbackItem[] {
  const items = loadTrackedPullbackItems();
  const cleaned = items.filter((i) => i.symbol.trim().toUpperCase() !== symbol.trim().toUpperCase());
  saveTrackedPullbackItems(cleaned);
  return cleaned;
}

export function updatePullbackItemStage(symbol: string, stage: PullbackLifecycleStage, lastClosePrice: number): TrackedPullbackItem[] {
  const items = loadTrackedPullbackItems();
  const cleanedSymbol = symbol.trim().toUpperCase();
  const today = toIstCalendarDate();

  const updated = items.map((i) => {
    if (i.symbol.trim().toUpperCase() === cleanedSymbol) {
      return {
        ...i,
        stage,
        lastCheckedDate: today,
        lastClosePrice,
      };
    }
    return i;
  });
  saveTrackedPullbackItems(updated);
  return updated;
}

/**
 * Sync candidates strictly from My Swing Radar verified items.
 * Enforces Zero-Junk Policy: Only stocks with STRONG_PASS fundamentals,
 * liquid turnover, and confirmed EMA 21 / EMA 44 cross/retest triggers enter the tracker.
 */
export function syncCandidatesFromSwingRadar(radarItems: SwingRadarItem[]): TrackedPullbackItem[] {
  const items = loadTrackedPullbackItems();
  const today = toIstCalendarDate();
  const existingMap = new Map(items.map((i) => [i.symbol.trim().toUpperCase(), i]));

  const qualifying = radarItems.filter((item) => {
    // 1. Strict Strong Fundamental Gate (Zero-Junk)
    if (item.fundamentalStatus !== 'STRONG_PASS') return false;

    // 2. Strict EMA 21 / 44 Cross or Retest Pullback condition
    const hasEmaEvent =
      item.priceCrossEma21 ||
      item.priceCrossEma44 ||
      item.ema21RetestBounce ||
      item.ema44RetestBounce ||
      item.setupType === 'PULLBACK_IN_UPTREND' ||
      (typeof item.distFromEma21Pct === 'number' && item.distFromEma21Pct >= -3.0 && item.distFromEma21Pct <= 3.5);

    return Boolean(hasEmaEvent);
  });

  for (const r of qualifying) {
    const symbol = r.symbol.trim().toUpperCase();
    const existing = existingMap.get(symbol);
    const setupType = r.ema21RetestBounce
      ? '21 EMA Retest Bounce'
      : r.ema44RetestBounce
        ? '44 EMA Retest Bounce'
        : r.priceCrossEma21
          ? 'Price Cross 21 EMA'
          : r.priceCrossEma44
            ? 'Price Cross 44 EMA'
            : r.setupTitle || 'EMA 21 Pullback Retest';

    const stage: PullbackLifecycleStage =
      r.ema21RetestBounce || r.ema44RetestBounce || r.actionStance === 'BUY_IN_ZONE'
        ? 'TRIGGERED_BUY'
        : (typeof r.distFromEma21Pct === 'number' && r.distFromEma21Pct >= -2.0 && r.distFromEma21Pct <= 2.5)
          ? 'PULLBACK_RETEST'
          : 'DISCOVERED';

    if (!existing) {
      items.unshift({
        symbol,
        companyName: r.companyName || symbol,
        sector: r.providerSector || 'General',
        setupType,
        discoveryDate: today,
        discoveryPrice: r.closePrice,
        ema21AtDiscovery: r.ema21 ?? null,
        ema44AtDiscovery: r.ema44 ?? null,
        stage,
        lastCheckedDate: today,
        lastClosePrice: r.closePrice,
        fundamentalStatus: r.fundamentalStatus,
        isDebtFree: r.isDebtFree,
        operatingCashFlowInr: r.operatingCashFlowInr,
        avgTurnover20DCr: r.avgTurnover20DCr,
        delivPer: r.delivPer,
        actionStance: r.actionStance,
        distFromEma21Pct: r.distFromEma21Pct,
      });
    } else {
      const nextStage = advanceStage(existing.stage, stage);
      if (nextStage !== existing.stage) {
        existing.stage = nextStage;
        existing.setupType = setupType;
      }
      existing.lastClosePrice = r.closePrice;
      existing.lastCheckedDate = today;
      existing.fundamentalStatus = r.fundamentalStatus;
      existing.isDebtFree = r.isDebtFree;
      existing.operatingCashFlowInr = r.operatingCashFlowInr;
      existing.avgTurnover20DCr = r.avgTurnover20DCr;
      existing.delivPer = r.delivPer;
      existing.actionStance = r.actionStance;
      existing.distFromEma21Pct = r.distFromEma21Pct;
    }
  }

  // Keep verified items
  const cleanRadarSymbols = new Set(qualifying.map((q) => q.symbol.trim().toUpperCase()));
  const verifiedItems = items.filter(
    (i) => cleanRadarSymbols.has(i.symbol.trim().toUpperCase()) || i.fundamentalStatus === 'STRONG_PASS'
  );

  saveTrackedPullbackItems(verifiedItems);
  return verifiedItems;
}

export function syncCandidatesFromScreener(rows: ScreenerRow[] | SwingRadarItem[]): TrackedPullbackItem[] {
  // If passed SwingRadarItems, delegate to syncCandidatesFromSwingRadar directly
  if (Array.isArray(rows) && rows.length > 0 && 'fundamentalStatus' in rows[0]) {
    return syncCandidatesFromSwingRadar(rows as SwingRadarItem[]);
  }
  return loadTrackedPullbackItems();
}

/**
 * Auto-progress persistent tracked items based on live intraday candle signals:
 * - DISCOVERED -> PULLBACK_RETEST when entering EMA pullback zone
 * - DISCOVERED / PULLBACK_RETEST -> TRIGGERED_BUY when VERIFIED_SAFE + active cross/retest trigger
 * - Any active stage -> EXPIRED if price breaks >4.5% below 21 EMA and >3.5% below 44 EMA
 */
export function syncTrackedItemsFromLiveSignals(signals: LiveEmaCandleSignal[]): TrackedPullbackItem[] {
  const items = loadTrackedPullbackItems();
  if (items.length === 0 || !Array.isArray(signals) || signals.length === 0) {
    return items;
  }

  const signalBySymbol = new Map<string, LiveEmaCandleSignal>();
  for (const sig of signals) {
    signalBySymbol.set(sig.symbol.trim().toUpperCase(), sig);
  }

  const today = toIstCalendarDate();
  let hasChanges = false;

  const updated = items.map((item) => {
    const sym = item.symbol.trim().toUpperCase();
    const sig = signalBySymbol.get(sym);
    if (!sig || !hasUsableQuote(sig)) return item;

    const latestPrice = sig.liveQuote?.livePrice ?? sig.eodClose;
    const dist21 = sig.distFromEma21Pct;
    const dist44 = sig.distFromEma44Pct;

    let nextStage: PullbackLifecycleStage = item.stage;
    let nextNotes = item.notes;
    let nextSetupType = item.setupType;

    const isDeepBreakdown =
      typeof dist21 === 'number' &&
      dist21 < -4.5 &&
      (dist44 === null || dist44 < -3.5);

    const isVerifiedBuyTrigger =
      sig.antiTrapVerdict === 'VERIFIED_SAFE' &&
      (sig.liveEma21RetestBounce ||
        sig.liveEma44RetestBounce ||
        sig.livePriceCrossEma21 ||
        sig.livePriceCrossEma44);

    const isInRetestZone =
      sig.isInPullbackZone ||
      sig.liveEma21RetestBounce ||
      sig.liveEma44RetestBounce;

    if (item.stage !== 'EXPIRED') {
      if (isDeepBreakdown) {
        nextStage = 'EXPIRED';
        nextNotes = `Auto-expired (${today}): Slipped ${dist21.toFixed(1)}% below 21 EMA support.`;
      } else if (isVerifiedBuyTrigger && (item.stage === 'DISCOVERED' || item.stage === 'PULLBACK_RETEST')) {
        nextStage = 'TRIGGERED_BUY';
        nextSetupType = sig.liveSignalLabel;
        nextNotes = `Auto-progressed to TRIGGERED_BUY (${today}): ${sig.liveSignalLabel} · Trap-Free ${sig.antiTrapScore}/${sig.antiTrapMaxScore}.`;
      } else if (item.stage === 'DISCOVERED' && isInRetestZone) {
        nextStage = 'PULLBACK_RETEST';
        nextNotes = `Auto-progressed to PULLBACK_RETEST (${today}): Entered EMA pullback zone (${dist21 !== null ? `${dist21 >= 0 ? '+' : ''}${dist21.toFixed(1)}%` : 'zone'}).`;
      }
    }

    if (
      item.lastClosePrice !== latestPrice ||
      item.distFromEma21Pct !== dist21 ||
      item.stage !== nextStage ||
      item.lastCheckedDate !== today
    ) {
      hasChanges = true;
      return {
        ...item,
        lastClosePrice: latestPrice,
        distFromEma21Pct: dist21,
        lastCheckedDate: today,
        ema21AtDiscovery: item.ema21AtDiscovery ?? sig.ema21,
        ema44AtDiscovery: item.ema44AtDiscovery ?? sig.ema44,
        delivPer: sig.delivPer ?? item.delivPer,
        stage: nextStage,
        setupType: nextSetupType,
        notes: nextNotes,
      };
    }
    return item;
  });

  if (hasChanges) {
    saveTrackedPullbackItems(updated);
  }
  return updated;
}
