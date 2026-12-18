import type { LiveEmaCandleSignal, ScreenerRow, SwingRadarItem } from '../types/trading';
import { toIstCalendarDate } from './quoteFreshness';
import { getIndianMarketSessionInfo } from './swingRadarLivePace';

export type PullbackLifecycleStage = 'DISCOVERED' | 'PULLBACK_RETEST' | 'TRIGGERED_BUY' | 'EXPIRED';

export type ObservationState = 'OBSERVING' | 'ENTRY_TRIGGERED' | 'MISSED_EXPIRED' | 'INVALIDATED';
export type ObservationSetupType = 'RETEST_ENTRY' | 'CONSOLIDATION_BREAKOUT' | 'PULLBACK_ENTRY';

export interface TrackedPullbackItem {
  symbol: string;
  companyName: string;
  sector: string;
  setupType: string;
  discoveryDate: string;
  discoveryPrice: number;
  ema21AtDiscovery?: number | null;
  ema44AtDiscovery?: number | null;
  stage: PullbackLifecycleStage;
  lastCheckedDate: string;
  lastEvaluatedSessionDate?: string | null;
  lastClosePrice: number;
  fundamentalStatus?: string;
  isDebtFree?: boolean;
  operatingCashFlowInr?: number | null;
  avgTurnover20DCr?: number | null;
  delivPer?: number | null;
  actionStance?: string;
  distFromEma21Pct?: number | null;
  notes?: string;

  // 2-Stage Observation -> Entry Execution Tracking fields
  observationState?: ObservationState;
  radarDetectedDate?: string;
  initialActionLabel?: string; // e.g. 'WAIT_PULLBACK', 'DO_NOT_CHASE', 'AVOID', 'BUY_IN_ZONE', 'READY'
  plannedEntryZone?: { low: number; high: number };
  entrySetupType?: ObservationSetupType;
  stopLoss?: number;
  target1?: number;
  target2?: number;
  entryTriggerDate?: string | null;
  entryTriggerPrice?: number | null;
  sessionsWaitedForEntry?: number | null;
  dailyReturnPct?: number | null;
  cumulativeReturnPct?: number | null;
  t1Hit?: boolean;
  t2Hit?: boolean;
  slHit?: boolean;
  netMonthlyReturnPct?: number | null;
  waitWindowSessions?: number;
  isOpeningNoiseHold?: boolean;
  stateReason?: string;
}

const STORAGE_KEY = 'nse_v8_pullback_lifecycle_tracker_v1';

const STAGE_ORDER: Record<PullbackLifecycleStage, number> = {
  DISCOVERED: 0,
  PULLBACK_RETEST: 1,
  TRIGGERED_BUY: 2,
  EXPIRED: 3,
};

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

function resolveSessionDateIso(refDateIso?: string | null): string {
  const trimmed = typeof refDateIso === 'string' ? refDateIso.trim() : '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  return toIstCalendarDate();
}

export function saveTrackedPullbackItems(items: TrackedPullbackItem[]): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
  } catch {
    // Ignore storage quota errors
  }
}

function mapSetupToObservationType(setupType: string): ObservationSetupType {
  const s = setupType.toUpperCase();
  if (s.includes('BREAKOUT') || s.includes('TIGHT_BASE')) return 'CONSOLIDATION_BREAKOUT';
  if (s.includes('RETEST') || s.includes('EMA')) return 'RETEST_ENTRY';
  return 'PULLBACK_ENTRY';
}

export interface ObservationStateOptions {
  now?: Date;
  isOpeningNoiseOverride?: boolean;
  hasCompleted5mConfirmation?: boolean;
}

export function evaluateObservationState(
  item: TrackedPullbackItem,
  currentPrice: number,
  sessionCountElapsed = 1,
  options?: ObservationStateOptions
): TrackedPullbackItem {
  const state = item.observationState ?? 'OBSERVING';
  const sl = item.stopLoss ?? (item.discoveryPrice * 0.94);
  const zone = item.plannedEntryZone ?? { low: item.discoveryPrice * 0.98, high: item.discoveryPrice * 1.01 };
  const waitMax = item.waitWindowSessions ?? 5;

  const now = options?.now ?? new Date();
  const sessionInfo = getIndianMarketSessionInfo(now);
  const isOpeningNoiseWindow =
    options?.isOpeningNoiseOverride ?? (sessionInfo.isOpen && sessionInfo.elapsedMinutes < 30);
  const isNoiseGuarded = isOpeningNoiseWindow && !options?.hasCompleted5mConfirmation;

  let nextState: ObservationState = state;
  let triggerPrice = item.entryTriggerPrice ?? null;
  let triggerDate = item.entryTriggerDate ?? null;
  let sessionsWaited = Math.max((item.sessionsWaitedForEntry ?? 0), sessionCountElapsed);
  let isOpeningNoiseHold = false;
  let stateReason = item.stateReason ?? '';

  if (state === 'OBSERVING') {
    if (currentPrice <= sl) {
      if (isNoiseGuarded) {
        // P0 Opening Noise Guardrail: Hold invalidation during 09:15–09:45 IST
        isOpeningNoiseHold = true;
        stateReason = 'Opening Noise Hold (09:15–09:45 IST)';
      } else {
        nextState = 'INVALIDATED';
        sessionsWaited = sessionCountElapsed;
        stateReason = `Broke SL ₹${sl.toFixed(2)} at ₹${currentPrice.toFixed(2)}`;
      }
    } else if (currentPrice >= zone.low && currentPrice <= zone.high * 1.015) {
      if (isNoiseGuarded) {
        // P0 Opening Noise Guardrail: Hold entry trigger & chime during 09:15–09:45 IST
        isOpeningNoiseHold = true;
        stateReason = 'Opening Noise Hold (09:15–09:45 IST)';
      } else {
        nextState = 'ENTRY_TRIGGERED';
        triggerPrice = triggerPrice ?? currentPrice;
        triggerDate = triggerDate ?? toIstCalendarDate(now);
        sessionsWaited = sessionCountElapsed;
        stateReason = `Entry triggered at ₹${triggerPrice.toFixed(2)} in zone [₹${zone.low.toFixed(1)}, ₹${zone.high.toFixed(1)}]`;

        if (typeof window !== 'undefined') {
          const dedupKey = `${item.symbol.toUpperCase()}_${item.radarDetectedDate || 'unknown'}_ENTRY_TRIGGERED_CHIME`;
          try {
            if (window.localStorage && !window.localStorage.getItem(dedupKey)) {
              window.localStorage.setItem(dedupKey, 'sent');
              import('./audioChime').then(({ playEntryTriggerChime }) => {
                playEntryTriggerChime();
              }).catch(() => {});
            }
          } catch {
            // ignore storage errors
          }
        }
      }
    } else if (sessionsWaited >= waitMax) {
      nextState = 'MISSED_EXPIRED';
      stateReason = `Expired: Waited ${sessionsWaited} sessions without entry confirmation`;
    }
  }

  let dailyRet = item.dailyReturnPct ?? null;
  let cumRet = item.cumulativeReturnPct ?? null;
  let t1Hit = item.t1Hit ?? false;
  let t2Hit = item.t2Hit ?? false;
  let slHit = item.slHit ?? false;
  let netMonthly = item.netMonthlyReturnPct ?? null;

  if (nextState === 'ENTRY_TRIGGERED' && triggerPrice !== null && triggerPrice > 0) {
    const prevClose = item.lastClosePrice || triggerPrice;
    dailyRet = Number((((currentPrice - prevClose) / prevClose) * 100).toFixed(2));
    cumRet = Number((((currentPrice - triggerPrice) / triggerPrice) * 100).toFixed(2));
    t1Hit = item.target1 ? currentPrice >= item.target1 : cumRet >= 6.0;
    t2Hit = item.target2 ? currentPrice >= item.target2 : cumRet >= 12.0;
    slHit = currentPrice <= sl;
    if (slHit) {
      if (isNoiseGuarded) {
        isOpeningNoiseHold = true;
        stateReason = 'Opening Noise Hold (09:15–09:45 IST): SL touch unconfirmed until 09:45 IST';
      } else {
        nextState = 'INVALIDATED';
        stateReason = `Broke SL ₹${sl.toFixed(2)} at ₹${currentPrice.toFixed(2)}`;
      }
    }
    netMonthly = cumRet;
  }

  if (nextState === 'INVALIDATED' || nextState === 'MISSED_EXPIRED') {
    netMonthly = 0;
    dailyRet = 0;
    cumRet = 0;
  }

  return {
    ...item,
    observationState: nextState,
    entryTriggerPrice: triggerPrice,
    entryTriggerDate: triggerDate,
    sessionsWaitedForEntry: sessionsWaited,
    dailyReturnPct: dailyRet,
    cumulativeReturnPct: cumRet,
    t1Hit,
    t2Hit,
    slHit,
    netMonthlyReturnPct: netMonthly,
    lastClosePrice: currentPrice,
    isOpeningNoiseHold,
    stateReason,
  };
}

export function addTrackedPullbackItem(item: Omit<TrackedPullbackItem, 'discoveryDate' | 'stage' | 'lastCheckedDate'> & { stage?: PullbackLifecycleStage }): TrackedPullbackItem[] {
  const items = loadTrackedPullbackItems();
  const symbol = item.symbol.trim().toUpperCase();
  const today = toIstCalendarDate();
  
  const existingIdx = items.findIndex((i) => i.symbol.trim().toUpperCase() === symbol);
  const previous = existingIdx >= 0 ? items[existingIdx] : undefined;

  const discoveryPrice = existingIdx >= 0 ? items[existingIdx].discoveryPrice : item.discoveryPrice;
  const stopLoss = item.stopLoss ?? previous?.stopLoss ?? Number((discoveryPrice * 0.95).toFixed(2));
  const target1 = item.target1 ?? previous?.target1 ?? Number((discoveryPrice * 1.08).toFixed(2));
  const target2 = item.target2 ?? previous?.target2 ?? Number((discoveryPrice * 1.15).toFixed(2));
  const plannedEntryZone = item.plannedEntryZone ?? previous?.plannedEntryZone ?? {
    low: Number((discoveryPrice * 0.985).toFixed(2)),
    high: Number((discoveryPrice * 1.01).toFixed(2)),
  };
  const entrySetupType = item.entrySetupType ?? mapSetupToObservationType(item.setupType);
  const initialActionLabel = item.initialActionLabel ?? item.actionStance ?? 'WAIT_PULLBACK';
  const observationState = item.observationState ?? previous?.observationState ?? 'OBSERVING';

  const newItem: TrackedPullbackItem = {
    ...previous,
    ...item,
    symbol,
    discoveryDate: existingIdx >= 0 ? items[existingIdx].discoveryDate : today,
    discoveryPrice,
    ema21AtDiscovery: existingIdx >= 0 ? items[existingIdx].ema21AtDiscovery : (item.ema21AtDiscovery ?? null),
    ema44AtDiscovery: existingIdx >= 0 ? items[existingIdx].ema44AtDiscovery : (item.ema44AtDiscovery ?? null),
    setupType: previous && STAGE_ORDER[previous.stage] > STAGE_ORDER[item.stage ?? 'DISCOVERED']
      ? previous.setupType : item.setupType,
    stage: previous ? advanceStage(previous.stage, item.stage ?? 'DISCOVERED') : item.stage ?? 'DISCOVERED',
    lastCheckedDate: today,
    lastEvaluatedSessionDate: previous?.lastEvaluatedSessionDate ?? today,
    lastClosePrice: item.lastClosePrice,
    observationState,
    radarDetectedDate: previous?.radarDetectedDate ?? today,
    initialActionLabel,
    plannedEntryZone,
    entrySetupType,
    stopLoss,
    target1,
    target2,
    sessionsWaitedForEntry: previous?.sessionsWaitedForEntry ?? 0,
    waitWindowSessions: item.waitWindowSessions ?? previous?.waitWindowSessions ?? 5,
  };

  const evaluated = evaluateObservationState(newItem, item.lastClosePrice, newItem.sessionsWaitedForEntry ?? 0);

  if (existingIdx >= 0) {
    items[existingIdx] = evaluated;
  } else {
    items.unshift(evaluated);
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
    initialActionLabel: 'BUY_IN_ZONE',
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
      const prevEvalDate = i.lastEvaluatedSessionDate || i.lastCheckedDate || '';
      const isNewSession = Boolean(prevEvalDate && today > prevEvalDate);
      const nextSessionsWaited = isNewSession
        ? (i.sessionsWaitedForEntry ?? 0) + 1
        : (i.sessionsWaitedForEntry ?? 0);
      const updatedItem = {
        ...i,
        stage,
        lastCheckedDate: today,
        lastEvaluatedSessionDate: today,
        lastClosePrice,
      };
      return evaluateObservationState(updatedItem, lastClosePrice, nextSessionsWaited);
    }
    return i;
  });
  saveTrackedPullbackItems(updated);
  return updated;
}

export function syncCandidatesFromSwingRadar(
  radarItems: SwingRadarItem[],
  sessionDate?: string
): TrackedPullbackItem[] {
  const items = loadTrackedPullbackItems();
  const today = resolveSessionDateIso(sessionDate);
  const bySymbol = new Map<string, TrackedPullbackItem>();
  const symbolOrder: string[] = [];
  for (const item of items) {
    const key = item.symbol.trim().toUpperCase();
    if (!bySymbol.has(key)) {
      bySymbol.set(key, item);
      symbolOrder.push(key);
    }
  }

  const qualifying = radarItems.filter((item) => {
    if (item.fundamentalStatus !== 'STRONG_PASS') return false;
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
    const existing = bySymbol.get(symbol);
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

    const plan = r.tradePlan;
    const stopLoss = plan?.stopLoss ?? Number((r.closePrice * 0.95).toFixed(2));
    const target1 = plan?.target1 ?? Number((r.closePrice * 1.08).toFixed(2));
    const target2 = plan?.target2 ?? Number((r.closePrice * 1.15).toFixed(2));
    const plannedEntryZone = plan ? { low: plan.entryLow, high: plan.entryHigh } : {
      low: Number((r.closePrice * 0.985).toFixed(2)),
      high: Number((r.closePrice * 1.01).toFixed(2)),
    };
    const initialActionLabel = r.actionStance || 'WAIT_PULLBACK';

    if (!existing) {
      const newItem: TrackedPullbackItem = {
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
        lastEvaluatedSessionDate: today,
        lastClosePrice: r.closePrice,
        fundamentalStatus: r.fundamentalStatus,
        isDebtFree: r.isDebtFree,
        operatingCashFlowInr: r.operatingCashFlowInr,
        avgTurnover20DCr: r.avgTurnover20DCr,
        delivPer: r.delivPer,
        actionStance: r.actionStance,
        distFromEma21Pct: r.distFromEma21Pct,
        observationState: 'OBSERVING',
        radarDetectedDate: today,
        initialActionLabel,
        plannedEntryZone,
        entrySetupType: mapSetupToObservationType(setupType),
        stopLoss,
        target1,
        target2,
        sessionsWaitedForEntry: 0,
        waitWindowSessions: 5,
      };
      bySymbol.set(symbol, evaluateObservationState(newItem, r.closePrice, 0));
      symbolOrder.unshift(symbol);
    } else {
      const nextStage = advanceStage(existing.stage, stage);
      const prevEvalDate = existing.lastEvaluatedSessionDate || existing.lastCheckedDate || '';
      const isNewSession = Boolean(prevEvalDate && today > prevEvalDate);
      const nextSessionsWaited = isNewSession
        ? (existing.sessionsWaitedForEntry ?? 0) + 1
        : (existing.sessionsWaitedForEntry ?? 0);

      const updatedExisting: TrackedPullbackItem = {
        ...existing,
        stage: nextStage,
        setupType,
        lastClosePrice: r.closePrice,
        lastCheckedDate: today,
        lastEvaluatedSessionDate: today,
        fundamentalStatus: r.fundamentalStatus,
        isDebtFree: r.isDebtFree,
        operatingCashFlowInr: r.operatingCashFlowInr,
        avgTurnover20DCr: r.avgTurnover20DCr,
        delivPer: r.delivPer,
        actionStance: r.actionStance,
        distFromEma21Pct: r.distFromEma21Pct,
        initialActionLabel,
      };

      const evaluated = evaluateObservationState(updatedExisting, r.closePrice, nextSessionsWaited);
      bySymbol.set(symbol, evaluated);
    }
  }

  const nextItems = symbolOrder
    .map((sym) => bySymbol.get(sym))
    .filter((i): i is TrackedPullbackItem => Boolean(i));
  const cleanRadarSymbols = new Set(qualifying.map((q) => q.symbol.trim().toUpperCase()));
  const verifiedItems = nextItems.filter(
    (i) => cleanRadarSymbols.has(i.symbol.trim().toUpperCase()) || i.fundamentalStatus === 'STRONG_PASS'
  );

  saveTrackedPullbackItems(verifiedItems);
  return verifiedItems;
}

export function syncCandidatesFromScreener(
  rows: ScreenerRow[] | SwingRadarItem[],
  sessionDate?: string
): TrackedPullbackItem[] {
  if (Array.isArray(rows) && rows.length > 0 && 'fundamentalStatus' in rows[0]) {
    return syncCandidatesFromSwingRadar(rows as SwingRadarItem[], sessionDate);
  }
  return loadTrackedPullbackItems();
}

export function syncTrackedItemsFromLiveSignals(
  signals: LiveEmaCandleSignal[],
  sessionDate?: string
): TrackedPullbackItem[] {
  const items = loadTrackedPullbackItems();
  if (items.length === 0 || !Array.isArray(signals) || signals.length === 0) {
    return items;
  }

  const signalBySymbol = new Map<string, LiveEmaCandleSignal>();
  for (const sig of signals) {
    signalBySymbol.set(sig.symbol.trim().toUpperCase(), sig);
  }

  const today = resolveSessionDateIso(sessionDate);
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

    const prevEvalDate = item.lastEvaluatedSessionDate || item.lastCheckedDate || '';
    const isNewSession = Boolean(prevEvalDate && today > prevEvalDate);
    const sessionsElapsed = isNewSession
      ? (item.sessionsWaitedForEntry ?? 0) + 1
      : (item.sessionsWaitedForEntry ?? 0);

    const evaluated = evaluateObservationState(
      {
        ...item,
        lastClosePrice: latestPrice,
        distFromEma21Pct: dist21,
        lastCheckedDate: today,
        lastEvaluatedSessionDate: today,
        ema21AtDiscovery: item.ema21AtDiscovery ?? sig.ema21,
        ema44AtDiscovery: item.ema44AtDiscovery ?? sig.ema44,
        delivPer: sig.delivPer ?? item.delivPer,
        stage: nextStage,
        setupType: nextSetupType,
        notes: nextNotes,
      },
      latestPrice,
      sessionsElapsed,
      {
        isOpeningNoiseOverride: sig.isOpeningNoiseActive,
        hasCompleted5mConfirmation:
          sig.candlePattern === 'BULLISH_WICK_HAMMER' && sig.antiTrapVerdict === 'VERIFIED_SAFE',
      }
    );

    hasChanges = true;
    return evaluated;
  });

  if (hasChanges) {
    saveTrackedPullbackItems(updated);
  }
  return updated;
}

