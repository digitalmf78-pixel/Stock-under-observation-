import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteJsonSync, readJsonSafe } from './filePersistence.ts';

export type TelegramAlertMode = 'DIGEST_ONLY' | 'CRITICAL_ONLY' | 'OFF';

export type CriticalAlertTransitionType = 'ENTRY_TRIGGERED' | 'T1_HIT' | 'T2_HIT' | 'SL_HIT';

export const CRITICAL_ALERT_TRANSITIONS: ReadonlySet<string> = new Set<CriticalAlertTransitionType>([
  'ENTRY_TRIGGERED',
  'T1_HIT',
  'T2_HIT',
  'SL_HIT',
]);

export const DEFAULT_SYMBOL_COOLDOWN_MINUTES = 120;
const MAX_PERSISTED_KEYS = 5_000;
const MAX_PERSISTED_SYMBOLS = 2_000;
const KEY_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const SYMBOL_COOLDOWN_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

export interface TelegramCriticalAlertPayload {
  symbol: string;
  transitionType: CriticalAlertTransitionType | string;
  setupType?: string;
  triggerPrice: number;
  entryZoneLow?: number | null;
  entryZoneHigh?: number | null;
  stopLoss?: number | null;
  target1?: number | null;
  target2?: number | null;
  source: string;
  sessionDate?: string;
  radarDetectedDate?: string;
  previousState?: string;
  nowMs?: number;
}

export interface TelegramEntryAlertPayload {
  symbol: string;
  setupType: string;
  triggerPrice: number;
  entryZoneLow: number;
  entryZoneHigh: number;
  stopLoss: number;
  target1: number;
  target2?: number | null;
  source: string;
  sessionDate?: string;
  radarDetectedDate?: string;
  nowMs?: number;
}

interface PersistedTelegramAlertsState {
  version: 1;
  sentKeys: Record<string, string>;
  lastSymbolAlertAtMs: Record<string, number>;
}

const DEFAULT_STATE_FILE = path.join(process.cwd(), 'data', 'research', 'telegram_alerts_state.json');

let stateFileOverride: string | null = null;
let memoryOnlyForTesting = false;
let stateLoadedFromDisk = false;
const sentAlertKeys = new Map<string, string>();
const lastSymbolAlertAtMs = new Map<string, number>();
const inFlightKeys = new Set<string>();
const inFlightSymbols = new Set<string>();

function resolveStateFilePath(): string {
  if (stateFileOverride) return stateFileOverride;
  const envPath = process.env.TELEGRAM_ALERTS_STATE_FILE?.trim();
  if (envPath) return envPath;
  return DEFAULT_STATE_FILE;
}

function isValidPersistedState(val: unknown): val is PersistedTelegramAlertsState {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  const obj = val as Record<string, unknown>;
  return (
    obj.sentKeys !== null &&
    typeof obj.sentKeys === 'object' &&
    !Array.isArray(obj.sentKeys) &&
    obj.lastSymbolAlertAtMs !== null &&
    typeof obj.lastSymbolAlertAtMs === 'object' &&
    !Array.isArray(obj.lastSymbolAlertAtMs)
  );
}

function pruneState(nowMs: number): void {
  const keyCutoffMs = nowMs - KEY_RETENTION_MS;
  for (const [key, iso] of sentAlertKeys.entries()) {
    const ts = Date.parse(iso);
    if (Number.isFinite(ts) && ts < keyCutoffMs) {
      sentAlertKeys.delete(key);
    }
  }
  if (sentAlertKeys.size > MAX_PERSISTED_KEYS) {
    const entries = Array.from(sentAlertKeys.entries()).sort((a, b) => a[1].localeCompare(b[1]));
    const dropCount = entries.length - MAX_PERSISTED_KEYS;
    for (let i = 0; i < dropCount; i++) {
      sentAlertKeys.delete(entries[i][0]);
    }
  }

  const symbolCutoffMs = nowMs - SYMBOL_COOLDOWN_RETENTION_MS;
  for (const [sym, ts] of lastSymbolAlertAtMs.entries()) {
    if (!Number.isFinite(ts) || ts < symbolCutoffMs) {
      lastSymbolAlertAtMs.delete(sym);
    }
  }
  if (lastSymbolAlertAtMs.size > MAX_PERSISTED_SYMBOLS) {
    const entries = Array.from(lastSymbolAlertAtMs.entries()).sort((a, b) => a[1] - b[1]);
    const dropCount = entries.length - MAX_PERSISTED_SYMBOLS;
    for (let i = 0; i < dropCount; i++) {
      lastSymbolAlertAtMs.delete(entries[i][0]);
    }
  }
}

function ensureStateLoaded(): void {
  if (stateLoadedFromDisk) return;
  stateLoadedFromDisk = true;
  if (memoryOnlyForTesting) return;

  const filePath = resolveStateFilePath();
  if (!fs.existsSync(filePath)) return;

  const parsed = readJsonSafe<PersistedTelegramAlertsState | null>(filePath, null, {
    validate: isValidPersistedState,
  });
  if (!parsed) return;

  for (const [k, v] of Object.entries(parsed.sentKeys)) {
    if (typeof k === 'string' && k && typeof v === 'string' && v) {
      sentAlertKeys.set(k, v);
    }
  }
  for (const [sym, ts] of Object.entries(parsed.lastSymbolAlertAtMs)) {
    if (typeof sym === 'string' && sym && typeof ts === 'number' && Number.isFinite(ts) && ts > 0) {
      lastSymbolAlertAtMs.set(sym.trim().toUpperCase(), ts);
    }
  }
  pruneState(Date.now());
}

function persistState(nowMs: number): void {
  if (memoryOnlyForTesting) return;
  pruneState(nowMs);
  const payload: PersistedTelegramAlertsState = {
    version: 1,
    sentKeys: Object.fromEntries(sentAlertKeys.entries()),
    lastSymbolAlertAtMs: Object.fromEntries(lastSymbolAlertAtMs.entries()),
  };
  try {
    atomicWriteJsonSync(resolveStateFilePath(), payload);
  } catch (err) {
    console.warn(`[telegramAlerts] Failed to persist alert dedup state: ${(err as Error)?.message ?? err}`);
  }
}

export function getTelegramAlertsMode(): TelegramAlertMode {
  const raw = (process.env.TELEGRAM_ALERTS_MODE || '').trim().toUpperCase();
  if (raw === 'OFF' || raw === 'DIGEST_ONLY' || raw === 'CRITICAL_ONLY') {
    return raw;
  }
  return 'CRITICAL_ONLY';
}

export function getTelegramSymbolCooldownMinutes(): number {
  const raw = process.env.TELEGRAM_SYMBOL_COOLDOWN_MINUTES?.trim();
  if (!raw) return DEFAULT_SYMBOL_COOLDOWN_MINUTES;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return DEFAULT_SYMBOL_COOLDOWN_MINUTES;
  return parsed;
}

export function buildCriticalAlertDedupKey(
  symbol: string,
  tradingDate: string,
  transitionType: string
): string {
  const cleanSymbol = symbol.trim().toUpperCase();
  const cleanDate = tradingDate.trim();
  const cleanTransition = transitionType.trim().toUpperCase();
  return `${cleanSymbol}|${cleanDate}|${cleanTransition}`;
}

export function setTelegramAlertsStatePathForTesting(filePath: string | null): void {
  stateFileOverride = filePath;
  memoryOnlyForTesting = false;
  stateLoadedFromDisk = false;
  sentAlertKeys.clear();
  lastSymbolAlertAtMs.clear();
  inFlightKeys.clear();
  inFlightSymbols.clear();
}

export function reloadTelegramAlertsStateFromDiskForTesting(): void {
  stateLoadedFromDisk = false;
  sentAlertKeys.clear();
  lastSymbolAlertAtMs.clear();
  inFlightKeys.clear();
  inFlightSymbols.clear();
  ensureStateLoaded();
}

export function resetTelegramAlertsDedupForTesting(): void {
  sentAlertKeys.clear();
  lastSymbolAlertAtMs.clear();
  inFlightKeys.clear();
  inFlightSymbols.clear();
  if (stateFileOverride || process.env.TELEGRAM_ALERTS_STATE_FILE?.trim()) {
    memoryOnlyForTesting = false;
    stateLoadedFromDisk = true;
    try {
      const target = resolveStateFilePath();
      if (fs.existsSync(target)) fs.unlinkSync(target);
    } catch {
      // ignore cleanup errors in tests
    }
  } else {
    // Keep tests isolated from the workspace production state file on disk
    memoryOnlyForTesting = true;
    stateLoadedFromDisk = true;
  }
}

function formatCriticalTransitionTitle(transitionType: CriticalAlertTransitionType): string {
  switch (transitionType) {
    case 'ENTRY_TRIGGERED':
      return 'ENTRY TRIGGERED';
    case 'T1_HIT':
      return 'TARGET 1 HIT';
    case 'T2_HIT':
      return 'TARGET 2 HIT';
    case 'SL_HIT':
      return 'STOP-LOSS HIT';
  }
}

/**
 * Sends a deduplicated, cooldown-gated high-priority Telegram alert strictly for
 * ENTRY_TRIGGERED, T1_HIT, T2_HIT, or SL_HIT transitions.
 * Respects TELEGRAM_ALERTS_MODE ("DIGEST_ONLY" | "CRITICAL_ONLY" | "OFF", default "CRITICAL_ONLY")
 * and TELEGRAM_SYMBOL_COOLDOWN_MINUTES (default 120).
 */
export async function sendCriticalTelegramAlert(
  payload: TelegramCriticalAlertPayload
): Promise<boolean> {
  if (getTelegramAlertsMode() !== 'CRITICAL_ONLY') {
    return false;
  }

  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  const chatId = process.env.TELEGRAM_CHAT_ID?.trim();
  if (!token || !chatId) {
    return false;
  }

  const transitionType = (payload.transitionType || '').trim().toUpperCase();
  if (!CRITICAL_ALERT_TRANSITIONS.has(transitionType)) {
    return false;
  }

  const symbol = (payload.symbol || '').trim().toUpperCase();
  if (!symbol) return false;

  const tradingDate = (
    payload.sessionDate ||
    payload.radarDetectedDate ||
    new Date().toISOString().slice(0, 10)
  ).trim();
  if (!tradingDate) return false;

  ensureStateLoaded();

  const dedupKey = buildCriticalAlertDedupKey(symbol, tradingDate, transitionType);
  if (sentAlertKeys.has(dedupKey) || inFlightKeys.has(dedupKey)) {
    return false;
  }

  const nowMs =
    typeof payload.nowMs === 'number' && Number.isFinite(payload.nowMs) ? payload.nowMs : Date.now();
  const cooldownMs = getTelegramSymbolCooldownMinutes() * 60_000;
  if (inFlightSymbols.has(symbol)) {
    return false;
  }
  const lastSentMs = lastSymbolAlertAtMs.get(symbol);
  if (cooldownMs > 0 && lastSentMs !== undefined && nowMs - lastSentMs < cooldownMs) {
    return false;
  }

  inFlightKeys.add(dedupKey);
  inFlightSymbols.add(symbol);

  const title = formatCriticalTransitionTitle(transitionType as CriticalAlertTransitionType);
  const transitionLabel = payload.previousState
    ? `${payload.previousState} -> ${transitionType}`
    : transitionType === 'ENTRY_TRIGGERED'
      ? 'OBSERVING -> ENTRY_TRIGGERED'
      : transitionType;

  const lines = [
    `[${title}] NSE V8 Alert`,
    `• Symbol: ${symbol}`,
    `• Date: ${tradingDate}`,
    `• Transition: ${transitionLabel}`,
    payload.setupType ? `• Setup Type: ${payload.setupType}` : '',
    `• Price: ₹${payload.triggerPrice.toFixed(2)}`,
    typeof payload.entryZoneLow === 'number' && typeof payload.entryZoneHigh === 'number'
      ? `• Entry Zone: ₹${payload.entryZoneLow.toFixed(2)} – ₹${payload.entryZoneHigh.toFixed(2)}`
      : '',
    typeof payload.stopLoss === 'number' ? `• Stop-Loss: ₹${payload.stopLoss.toFixed(2)}` : '',
    typeof payload.target1 === 'number' ? `• Target 1: ₹${payload.target1.toFixed(2)}` : '',
    typeof payload.target2 === 'number' ? `• Target 2: ₹${payload.target2.toFixed(2)}` : '',
    `• Source: ${payload.source}`,
  ].filter(Boolean);

  const url = `https://api.telegram.org/bot${token}/sendMessage`;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 5000);

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text: lines.join('\n'),
      }),
      signal: controller.signal,
    });

    if (res.ok) {
      sentAlertKeys.set(dedupKey, new Date(nowMs).toISOString());
      lastSymbolAlertAtMs.set(symbol, nowMs);
      persistState(nowMs);
      return true;
    }
    return false;
  } catch (err) {
    console.warn(
      `[telegramAlerts] Critical alert (${transitionType}) send failed for ${symbol}: ${(err as Error)?.message ?? err}`
    );
    return false;
  } finally {
    clearTimeout(timeoutId);
    inFlightKeys.delete(dedupKey);
    inFlightSymbols.delete(symbol);
  }
}

/**
 * Sends a deduplicated, cooldown-gated Telegram Bot alert when a stock transitions
 * strictly from OBSERVING -> ENTRY_TRIGGERED.
 */
export async function sendEntryTriggeredTelegramAlert(
  payload: TelegramEntryAlertPayload
): Promise<boolean> {
  return sendCriticalTelegramAlert({
    ...payload,
    transitionType: 'ENTRY_TRIGGERED',
    previousState: 'OBSERVING',
  });
}

export interface TelegramBrainDigestPayload {
  sessionDate: string;
  marketRegime: string;
  summaryText: string;
  anomalyCount: number;
}

/**
 * Sends a single deduplicated EOD Silent Brain digest per sessionDate.
 * Respects TELEGRAM_ALERTS_MODE: allowed in DIGEST_ONLY and CRITICAL_ONLY, suppressed in OFF.
 */
export async function sendBrainDailyDigestTelegramAlert(
  payload: TelegramBrainDigestPayload
): Promise<boolean> {
  const mode = getTelegramAlertsMode();
  if (mode === 'OFF') {
    return false;
  }

  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  const chatId = process.env.TELEGRAM_CHAT_ID?.trim();
  if (!token || !chatId) {
    return false;
  }

  const sessionDate = (payload.sessionDate || '').trim();
  if (!sessionDate) return false;

  ensureStateLoaded();

  const dedupKey = `BRAIN_DIGEST|${sessionDate}`;
  if (sentAlertKeys.has(dedupKey) || inFlightKeys.has(dedupKey)) {
    return false;
  }

  inFlightKeys.add(dedupKey);

  const text = [
    `🧠 EOD AI BRAIN BRIEF (${sessionDate})`,
    `• Regime: ${payload.marketRegime}`,
    `• Anomalies: ${payload.anomalyCount}`,
    '',
    payload.summaryText.slice(0, 1200),
  ].join('\n');

  const url = `https://api.telegram.org/bot${token}/sendMessage`;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 5000);

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text,
      }),
      signal: controller.signal,
    });

    if (res.ok) {
      const nowMs = Date.now();
      sentAlertKeys.set(dedupKey, new Date(nowMs).toISOString());
      persistState(nowMs);
      return true;
    }
    return false;
  } catch (err) {
    console.warn(`[telegramAlerts] Brain digest send failed for ${sessionDate}: ${(err as Error)?.message ?? err}`);
    return false;
  } finally {
    clearTimeout(timeoutId);
    inFlightKeys.delete(dedupKey);
  }
}

export interface TelegramEodDigestItem {
  symbol: string;
  closePrice: number | 'UNAVAILABLE';
  avwapDistancePct: number | 'UNAVAILABLE';
  anchorType: string;
  catalystStatus: 'FILING_BACKED' | 'UNVERIFIED_SPIKE' | 'FILINGS_UNAVAILABLE' | 'NONE';
  capTier: string;
  riskPlanText: string;
  avwapProxyState?: string | null;
  status?: 'OK' | 'UNAVAILABLE' | 'QUARANTINED' | string | null;
  quarantined?: boolean;
  hasUpcomingResult?: boolean;
  daysToResult?: number | null;
  resultDateStatus?: 'OFFICIAL' | 'ESTIMATED' | 'UNAVAILABLE' | string | null;
}

export interface TelegramEventRiskDigestItem {
  symbol: string;
  daysToResult: number | null;
  resultDateStatus?: 'OFFICIAL' | 'ESTIMATED' | 'UNAVAILABLE' | string | null;
  catalystStatus: 'FILING_BACKED' | 'UNVERIFIED_SPIKE' | 'FILINGS_UNAVAILABLE' | 'NONE';
  avwapProxyState: string | null;
  activeCapTier: string;
  status?: 'OK' | 'UNAVAILABLE' | 'QUARANTINED' | string | null;
  quarantined?: boolean;
  eventRiskNote?: string;
}

export interface TelegramEodDigestPayload {
  sessionDate: string;
  marketRegime: string;
  sectorSummary: string;
  items: TelegramEodDigestItem[];
  eventRiskItems?: TelegramEventRiskDigestItem[];
  upcomingResultSymbols?: ReadonlySet<string> | ReadonlyArray<string>;
  quarantinedSymbols?: ReadonlySet<string> | ReadonlyArray<string>;
  nowMs?: number;
}

export interface PartitionedEodDigestResult {
  mainItems: TelegramEodDigestItem[];
  eventRiskItems: TelegramEventRiskDigestItem[];
  excludedQuarantinedSymbols: string[];
  mainSectionText: string;
  eventRiskSectionText: string;
  text: string;
}

function isDigestEntryQuarantined(
  entry: {
    symbol?: string;
    quarantined?: boolean;
    status?: string | null;
    avwapProxyState?: string | null;
    riskPlanText?: string;
  },
  quarantinedSet: ReadonlySet<string>
): boolean {
  const sym = (entry.symbol || '').trim().toUpperCase();
  if (!sym) return true;
  if (quarantinedSet.has(sym)) return true;
  if (entry.quarantined === true) return true;
  if (String(entry.status || '').trim().toUpperCase() === 'QUARANTINED') return true;
  if (String(entry.avwapProxyState || '').trim().toUpperCase() === 'QUARANTINED') return true;
  if (
    typeof entry.riskPlanText === 'string' &&
    entry.riskPlanText.toUpperCase().includes('QUARANTINED')
  ) {
    return true;
  }
  return false;
}

function formatEventRiskNote(item: TelegramEventRiskDigestItem): string {
  const raw = typeof item.eventRiskNote === 'string' ? item.eventRiskNote.trim() : '';
  if (raw && !raw.includes('30/70')) {
    return raw.toUpperCase().startsWith('EVENT_RISK') ? raw : `EVENT_RISK — ${raw}`;
  }
  if (typeof item.daysToResult !== 'number' || !Number.isFinite(item.daysToResult)) {
    return 'EVENT_RISK — date unavailable; clean-swing sizing disabled until result date confirmed';
  }
  if (item.daysToResult <= 5) {
    return 'EVENT_RISK — earnings imminent; clean-swing sizing disabled (await result / reduced size only)';
  }
  return 'EVENT_RISK — upcoming result window; clean-swing sizing suspended (event-gated)';
}

export function partitionAndFormatDailyEodDigest(
  payload: TelegramEodDigestPayload
): PartitionedEodDigestResult {
  const sessionDate = (payload.sessionDate || '').trim() || 'UNAVAILABLE';
  const quarantinedSet = new Set<string>(
    Array.from(payload.quarantinedSymbols ?? [], (s) => String(s || '').trim().toUpperCase()).filter(Boolean)
  );
  const upcomingSet = new Set<string>(
    Array.from(payload.upcomingResultSymbols ?? [], (s) => String(s || '').trim().toUpperCase()).filter(Boolean)
  );

  for (const ev of payload.eventRiskItems ?? []) {
    const sym = (ev?.symbol || '').trim().toUpperCase();
    if (sym) upcomingSet.add(sym);
  }
  for (const it of payload.items ?? []) {
    const sym = (it?.symbol || '').trim().toUpperCase();
    if (!sym) continue;
    if (
      it.hasUpcomingResult === true ||
      (it.hasUpcomingResult !== false &&
        typeof it.daysToResult === 'number' &&
        Number.isFinite(it.daysToResult))
    ) {
      upcomingSet.add(sym);
    }
  }

  const excludedQuarantined = new Set<string>();
  const mainItems: TelegramEodDigestItem[] = [];
  const mainSeen = new Set<string>();
  const eventRiskBySymbol = new Map<string, TelegramEventRiskDigestItem>();

  for (const ev of payload.eventRiskItems ?? []) {
    const sym = (ev?.symbol || '').trim().toUpperCase();
    if (!sym) continue;
    if (isDigestEntryQuarantined(ev, quarantinedSet)) {
      excludedQuarantined.add(sym);
      continue;
    }
    const cleanDays =
      typeof ev.daysToResult === 'number' && Number.isFinite(ev.daysToResult)
        ? ev.daysToResult
        : null;
    eventRiskBySymbol.set(sym, {
      ...ev,
      symbol: sym,
      daysToResult: cleanDays,
      avwapProxyState: ev.avwapProxyState ?? null,
      activeCapTier: ev.activeCapTier || 'UNAVAILABLE',
    });
  }

  for (const item of payload.items ?? []) {
    const sym = (item?.symbol || '').trim().toUpperCase();
    if (!sym) continue;
    if (isDigestEntryQuarantined(item, quarantinedSet)) {
      excludedQuarantined.add(sym);
      continue;
    }
    if (upcomingSet.has(sym)) {
      if (!eventRiskBySymbol.has(sym)) {
        const cleanDays =
          typeof item.daysToResult === 'number' && Number.isFinite(item.daysToResult)
            ? item.daysToResult
            : null;
        eventRiskBySymbol.set(sym, {
          symbol: sym,
          daysToResult: cleanDays,
          resultDateStatus: item.resultDateStatus ?? null,
          catalystStatus: item.catalystStatus,
          avwapProxyState: item.avwapProxyState ?? null,
          activeCapTier: item.capTier || 'UNAVAILABLE',
        });
      }
      continue;
    }
    if (!mainSeen.has(sym)) {
      mainSeen.add(sym);
      mainItems.push({ ...item, symbol: sym });
    }
  }

  const topMainItems = mainItems.slice(0, 8);
  const topEventRiskItems = Array.from(eventRiskBySymbol.values()).slice(0, 8);

  const mainSectionLines = [
    '• Main Swing Setups (Top RETEST_RECLAIM Candidates):',
    ...(topMainItems.length > 0
      ? topMainItems.map((item) => {
          const distStr =
            item.avwapDistancePct === 'UNAVAILABLE'
              ? 'N/A'
              : `${item.avwapDistancePct >= 0 ? '+' : ''}${item.avwapDistancePct}%`;
          return `  - ${item.symbol}: ₹${item.closePrice} (${distStr} vs ${item.anchorType}) | Catalyst: ${item.catalystStatus} | Cap: ${item.capTier} | ${item.riskPlanText}`;
        })
      : ['  - NONE']),
  ];

  const eventRiskLines = [
    '• Event Risk (Upcoming Results):',
    ...(topEventRiskItems.length > 0
      ? topEventRiskItems.map((item) => {
          const daysStr =
            typeof item.daysToResult === 'number' && Number.isFinite(item.daysToResult)
              ? `${item.daysToResult}d`
              : 'DATE_UNAVAILABLE';
          const avwapStateStr =
            typeof item.avwapProxyState === 'string' && item.avwapProxyState.trim()
              ? item.avwapProxyState.trim()
              : 'UNAVAILABLE';
          const capTierStr =
            typeof item.activeCapTier === 'string' && item.activeCapTier.trim()
              ? item.activeCapTier.trim()
              : 'UNAVAILABLE';
          const noteStr = formatEventRiskNote(item);
          return `  - ${item.symbol}: daysToResult=${daysStr} | Catalyst: ${item.catalystStatus} | avwapProxy: ${avwapStateStr} | Cap: ${capTierStr} | ${noteStr}`;
        })
      : ['  - NONE']),
  ];

  const mainSectionText = mainSectionLines.join('\n');
  const eventRiskSectionText = eventRiskLines.join('\n');

  const text = [
    `📊 NSE V8 EOD DIGEST | ${sessionDate}`,
    `• Market Regime: ${payload.marketRegime}`,
    `• Sector Rotation: ${payload.sectorSummary}`,
    '',
    mainSectionText,
    '',
    eventRiskSectionText,
    '',
    'Decision-support research only — no auto-trades executed.',
  ].join('\n');

  return {
    mainItems: topMainItems,
    eventRiskItems: topEventRiskItems,
    excludedQuarantinedSymbols: Array.from(excludedQuarantined),
    mainSectionText,
    eventRiskSectionText,
    text,
  };
}

/**
 * Sends a deduplicated Daily EOD Digest (News + Sector Rotation + RiskPlan + Event Risk) per sessionDate.
 * Respects TELEGRAM_ALERTS_MODE (DIGEST_ONLY, CRITICAL_ONLY, OFF).
 */
export async function sendDailyEodDigestTelegramAlert(
  payload: TelegramEodDigestPayload
): Promise<boolean> {
  const mode = getTelegramAlertsMode();
  if (mode === 'OFF') {
    return false;
  }

  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  const chatId = process.env.TELEGRAM_CHAT_ID?.trim();
  if (!token || !chatId) {
    return false;
  }

  const sessionDate = (payload.sessionDate || '').trim();
  if (!sessionDate) return false;

  ensureStateLoaded();

  const dedupKey = `EOD_DIGEST|${sessionDate}`;
  if (sentAlertKeys.has(dedupKey) || inFlightKeys.has(dedupKey)) {
    return false;
  }

  inFlightKeys.add(dedupKey);

  const formatted = partitionAndFormatDailyEodDigest(payload);

  const url = `https://api.telegram.org/bot${token}/sendMessage`;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 5000);

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text: formatted.text,
      }),
      signal: controller.signal,
    });

    if (res.ok) {
      const nowMs =
        typeof payload.nowMs === 'number' && Number.isFinite(payload.nowMs)
          ? payload.nowMs
          : Date.now();
      sentAlertKeys.set(dedupKey, new Date(nowMs).toISOString());
      persistState(nowMs);
      return true;
    }
    return false;
  } catch (err) {
    console.warn(
      `[telegramAlerts] EOD digest send failed for ${sessionDate}: ${(err as Error)?.message ?? err}`
    );
    return false;
  } finally {
    clearTimeout(timeoutId);
    inFlightKeys.delete(dedupKey);
  }
}
