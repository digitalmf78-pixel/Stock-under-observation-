import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteJsonSync, readJsonSafe } from './filePersistence.ts';
import { FNO_EXPIRY_WEEK_FAST_SL_PCT } from './universeMembership.ts';
import {
  formatBrokerCallShadowNoteHinglish,
  type BrokerCallShadowNote,
} from './brokerCallExtractor.ts';
import {
  formatNoTradeFlagsHinglish,
  formatObservationDnaHinglish,
  type ObservationSnapshot,
} from './brainObservationDNA.ts';
import { isPublishedOnOrBeforeAsOfDate } from './shortlistCatalystNormalizer.ts';
import {
  formatShortlistDebateHinglishBlock,
  type ShortlistDebateResult,
} from './shortlistDebatePass.ts';
import {
  formatSlPostMortemHinglishBlock,
  type SlPostMortemReport,
} from './slPostMortemTagger.ts';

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

export const TELEGRAM_MAX_MESSAGE_LENGTH = 4000;

/**
 * Splits long Telegram messages on newline boundaries so single sendMessage payloads
 * never exceed Telegram Bot API's 4,096-character hard limit.
 */
export function splitTelegramMessage(
  text: string,
  maxLength: number = TELEGRAM_MAX_MESSAGE_LENGTH
): string[] {
  const safeMax = Math.max(200, Math.min(4096, Math.trunc(maxLength)));
  const normalized = String(text || '').trim();
  if (!normalized) return [];
  if (normalized.length <= safeMax) return [normalized];

  const lines = normalized.split('\n');
  const rawChunks: string[] = [];
  let current = '';

  for (const line of lines) {
    if (line.length > safeMax) {
      if (current) {
        rawChunks.push(current);
        current = '';
      }
      for (let i = 0; i < line.length; i += safeMax) {
        rawChunks.push(line.slice(i, i + safeMax));
      }
      continue;
    }
    const candidate = current ? `${current}\n${line}` : line;
    if (candidate.length <= safeMax) {
      current = candidate;
    } else {
      if (current) rawChunks.push(current);
      current = line;
    }
  }
  if (current) rawChunks.push(current);

  if (rawChunks.length <= 1) return rawChunks;
  return rawChunks.map((chunk, idx) => {
    const tag = `[Part ${idx + 1}/${rawChunks.length}]\n`;
    return tag.length + chunk.length <= 4096 ? `${tag}${chunk}` : chunk.slice(0, 4096);
  });
}

async function sendChunkedTelegramText(params: {
  token: string;
  chatId: string;
  text: string;
  signal: AbortSignal;
}): Promise<boolean> {
  const chunks = splitTelegramMessage(params.text, TELEGRAM_MAX_MESSAGE_LENGTH);
  if (chunks.length === 0) return false;
  const url = `https://api.telegram.org/bot${params.token}/sendMessage`;
  for (const chunk of chunks) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: params.chatId,
        text: chunk,
      }),
      signal: params.signal,
    });
    if (!res.ok) {
      return false;
    }
  }
  return true;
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

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 5000);

  try {
    const ok = await sendChunkedTelegramText({
      token,
      chatId,
      text: lines.join('\n'),
      signal: controller.signal,
    });

    if (ok) {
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
  brokerCallShadowNotes?: ReadonlyArray<BrokerCallShadowNote>;
  observationHighlights?: ReadonlyArray<ObservationSnapshot>;
  debatePass?: ShortlistDebateResult | null;
  slPostMortem?: SlPostMortemReport | null;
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

  const validShadowLines: string[] = [];
  if (Array.isArray(payload.brokerCallShadowNotes) && payload.brokerCallShadowNotes.length > 0) {
    const seenSyms = new Set<string>();
    for (const note of payload.brokerCallShadowNotes) {
      if (!note || !note.symbol || seenSyms.has(note.symbol)) continue;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(note.reportDate)) continue;
      if (/^\d{4}-\d{2}-\d{2}$/.test(sessionDate) && note.reportDate > sessionDate) continue;
      seenSyms.add(note.symbol);
      validShadowLines.push(`  - ${note.symbol}: ${formatBrokerCallShadowNoteHinglish(note)}`);
      if (validShadowLines.length >= 5) break;
    }
  }

  const obsLines: string[] = [];
  if (Array.isArray(payload.observationHighlights) && payload.observationHighlights.length > 0) {
    for (const obs of payload.observationHighlights.slice(0, 5)) {
      if (!obs || !obs.symbol) continue;
      if (
        /^\d{4}-\d{2}-\d{2}$/.test(sessionDate) &&
        /^\d{4}-\d{2}-\d{2}$/.test(obs.asOfDate) &&
        obs.asOfDate > sessionDate
      ) {
        continue;
      }
      const nt =
        obs.noTradeFlags.length > 0 ? ` | ${formatNoTradeFlagsHinglish(obs.noTradeFlags)}` : '';
      obsLines.push(`  - ${obs.symbol}: ${formatObservationDnaHinglish(obs)}${nt}`);
    }
  }

  const debateLines =
    payload.debatePass &&
    (!/^\d{4}-\d{2}-\d{2}$/.test(sessionDate) ||
      !payload.debatePass.asOfDate ||
      payload.debatePass.asOfDate <= sessionDate)
      ? formatShortlistDebateHinglishBlock(payload.debatePass)
      : [];

  const slPostMortemLines =
    payload.slPostMortem &&
    (!/^\d{4}-\d{2}-\d{2}$/.test(sessionDate) ||
      !payload.slPostMortem.asOfDate ||
      payload.slPostMortem.asOfDate <= sessionDate)
      ? formatSlPostMortemHinglishBlock({
          ...payload.slPostMortem,
          items: payload.slPostMortem.items.filter(
            (it) =>
              !/^\d{4}-\d{2}-\d{2}$/.test(sessionDate) ||
              !it.slDate ||
              it.slDate <= sessionDate
          ),
        })
      : [];

  const text = [
    `🧠 EOD AI BRAIN BRIEF | ${sessionDate} (Hinglish Brain)`,
    `• Market Mood: ${formatRegimeHinglish(payload.marketRegime)}`,
    `• Khaas Alerts: ${payload.anomalyCount}`,
    '',
    payload.summaryText,
    ...(obsLines.length > 0
      ? ['', '• Brain Observation & Stock-DNA (Shadow <= 50%):', ...obsLines]
      : []),
    ...(debateLines.length > 0 ? ['', ...debateLines] : []),
    ...(slPostMortemLines.length > 0 ? ['', ...slPostMortemLines] : []),
    ...(validShadowLines.length > 0
      ? ['', '• Broker Call Shadow Watch (12M Horizon, Unverified):', ...validShadowLines]
      : []),
  ].join('\n');

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 5000);

  try {
    const ok = await sendChunkedTelegramText({
      token,
      chatId,
      text,
      signal: controller.signal,
    });

    if (ok) {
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
  displayLabel?: string | null;
  isFno?: boolean | null;
  observationStatus?: 'SHADOW_UNVERIFIED' | 'PROVEN_READY' | 'QUARANTINED' | string | null;
  universePitStatus?: 'PIT_ALIGNED' | 'PIT_UNVERIFIED' | string | null;
  shadowConfidenceCap?: number | null;
  expiryWeekReminder?: string | null;
  rvol?: number | null;
  delivPer?: number | null;
  deliveryCategory?: string | null;
  entryLow?: number | null;
  entryHigh?: number | null;
  target1?: number | null;
  target2?: number | null;
  riskRewardRatio?: number | null;
  stopLoss?: number | null;
  invalidationFloor?: number | null;
  headline?: string | null;
  headlineSource?: string | null;
  headlineDate?: string | null;
  headlineSentiment?: string | null;
  brokerCallShadow?: BrokerCallShadowNote | null;
  observationDna?: ObservationSnapshot | null;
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
  displayLabel?: string | null;
  isFno?: boolean | null;
  observationStatus?: 'SHADOW_UNVERIFIED' | 'PROVEN_READY' | 'QUARANTINED' | string | null;
  universePitStatus?: 'PIT_ALIGNED' | 'PIT_UNVERIFIED' | string | null;
  shadowConfidenceCap?: number | null;
  expiryWeekReminder?: string | null;
  headline?: string | null;
  headlineSource?: string | null;
  headlineDate?: string | null;
  headlineSentiment?: string | null;
  brokerCallShadow?: BrokerCallShadowNote | null;
  observationDna?: ObservationSnapshot | null;
}

export interface TelegramEodDigestPayload {
  sessionDate: string;
  marketRegime: string;
  sectorSummary: string;
  items: TelegramEodDigestItem[];
  eventRiskItems?: TelegramEventRiskDigestItem[];
  upcomingResultSymbols?: ReadonlySet<string> | ReadonlyArray<string>;
  quarantinedSymbols?: ReadonlySet<string> | ReadonlyArray<string>;
  debatePass?: ShortlistDebateResult | null;
  slPostMortem?: SlPostMortemReport | null;
  nowMs?: number;
}

export interface PartitionedEodDigestResult {
  mainItems: TelegramEodDigestItem[];
  eventRiskItems: TelegramEventRiskDigestItem[];
  excludedQuarantinedSymbols: string[];
  mainSectionText: string;
  eventRiskSectionText: string;
  debatePass?: ShortlistDebateResult | null;
  slPostMortem?: SlPostMortemReport | null;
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

function formatRegimeHinglish(rawRegime: string): string {
  const clean = (rawRegime || '').trim();
  const upper = clean.toUpperCase();
  if (!clean || upper === 'UNAVAILABLE') return 'Data Unavailable';
  if (upper === 'CAUTION_50_PCT' || upper === 'CAUTION') return 'Savdhaan (Max 50% Cap)';
  if (upper === 'PROCEED' || upper === 'RISK_ON' || upper === 'ACCUMULATION') {
    return 'Positive / Normal Sizing (65% Max)';
  }
  if (upper === 'DEFENSIVE' || upper === 'RISK_OFF' || upper === 'BEARISH') {
    return 'Defensive (Risk-Off — Kam Size)';
  }
  return clean;
}

function formatInrPrice(val: number | 'UNAVAILABLE' | null | undefined): string {
  if (typeof val !== 'number' || !Number.isFinite(val)) return 'Unavailable';
  return `₹${val.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
}

function formatAnchorHinglish(anchorType: string): string {
  const upper = (anchorType || '').trim().toUpperCase();
  if (upper === 'HIGH_RVOL_BRK_2BAR') return 'High-Volume Breakout, AVWAP ke upar';
  if (upper === 'SWING_LOW20_2BAR') return 'Swing-Low Reclaim, AVWAP ke upar';
  if (upper) return `${anchorType} AVWAP ke upar`;
  return 'AVWAP ke upar';
}

function formatAvwapStateHinglish(state: string | null | undefined): string {
  const upper = (state || '').trim().toUpperCase();
  if (upper === 'ABOVE') return 'Upar';
  if (upper === 'RETEST_RECLAIM') return 'Support Reclaim';
  if (upper === 'BROKEN_BELOW') return 'Neeche';
  if (upper === 'QUARANTINED') return 'Quarantined';
  return 'Unavailable';
}

function formatCatalystHinglish(
  entry: {
    catalystStatus: string;
    headline?: string | null;
    headlineSource?: string | null;
    headlineDate?: string | null;
    headlineSentiment?: string | null;
  },
  sessionDate?: string
): string {
  const h = typeof entry.headline === 'string' ? entry.headline.trim() : '';
  const hasCutoff = Boolean(sessionDate && /^\d{4}-\d{2}-\d{2}$/.test(sessionDate));
  const headlineDatePitSafe = hasCutoff
    ? Boolean(entry.headlineDate && isPublishedOnOrBeforeAsOfDate(entry.headlineDate, sessionDate))
    : true;
  if (h && headlineDatePitSafe) {
    const src = entry.headlineSource ? `${entry.headlineSource}` : 'Filing/News';
    const pol = entry.headlineSentiment ? `/${entry.headlineSentiment}` : '';
    const dt = entry.headlineDate ? ` (${entry.headlineDate})` : '';
    const shortH = h.length > 90 ? `${h.slice(0, 87)}...` : h;
    return `[${src}${pol}] ${shortH}${dt}`;
  }
  switch ((entry.catalystStatus || '').toUpperCase()) {
    case 'UNVERIFIED_SPIKE':
      return 'Bina filing ke tezi — koi verified NSE/BSE order/result nahi';
    case 'FILINGS_UNAVAILABLE':
      return 'Exchange filing data abhi unavailable';
    case 'FILING_BACKED':
      return 'Verified NSE/BSE filing support';
    case 'NONE':
    default:
      return 'Koi nayi filing nahi';
  }
}

function formatMainPlanHinglish(item: TelegramEodDigestItem): string {
  const raw = (item.riskPlanText || '').trim();
  const floorMatch = raw.match(/Invalidation Floor:\s*([^|()]+)/i);
  const floorStr =
    typeof item.invalidationFloor === 'number' && Number.isFinite(item.invalidationFloor)
      ? formatInrPrice(item.invalidationFloor)
      : floorMatch
        ? floorMatch[1].trim()
        : 'Unavailable';

  const has3070 = raw.includes('30/70');
  const planCore = has3070
    ? '30/70 split (30% 1-bar reclaim, 70% 2-bar hold)'
    : raw.toLowerCase().includes('2-bar') || raw.toLowerCase().includes('reduced')
      ? '2 din hold confirm karein, chhoti size'
      : raw || '2 din hold confirm karein';

  const entryTargets =
    typeof item.entryLow === 'number' &&
    typeof item.entryHigh === 'number' &&
    typeof item.target1 === 'number'
      ? `Entry: ${formatInrPrice(item.entryLow)}–${formatInrPrice(item.entryHigh)} | T1: ${formatInrPrice(item.target1)}${
          typeof item.target2 === 'number' ? ` | T2: ${formatInrPrice(item.target2)}` : ''
        }${typeof item.riskRewardRatio === 'number' ? ` (1:${item.riskRewardRatio.toFixed(1)})` : ''}`
      : 'Entry/T1/T2: Pending setup rule';

  return `Plan: ${planCore} | Pakka SL Floor: ${floorStr} | ${entryTargets}`;
}

function formatFootprintHinglish(item: TelegramEodDigestItem): string {
  const parts: string[] = [];
  if (typeof item.rvol === 'number' && Number.isFinite(item.rvol)) {
    parts.push(`RVOL ${item.rvol.toFixed(2)}x`);
  }
  if (typeof item.delivPer === 'number' && Number.isFinite(item.delivPer)) {
    const cat = item.deliveryCategory ? ` (${item.deliveryCategory})` : '';
    parts.push(`Delivery ${item.delivPer.toFixed(1)}%${cat}`);
  }
  return parts.length > 0 ? parts.join(' | ') : 'RVOL/Delivery data unavailable';
}

function formatEventRiskNote(item: TelegramEventRiskDigestItem): string {
  const raw = typeof item.eventRiskNote === 'string' ? item.eventRiskNote.trim() : '';
  if (raw && !raw.includes('30/70')) {
    return raw;
  }
  if (typeof item.daysToResult !== 'number' || !Number.isFinite(item.daysToResult)) {
    return 'Result Date Unavailable — clean swing entry band';
  }
  if (item.daysToResult <= 5) {
    return 'Result bilkul paas — normal swing entry band';
  }
  return 'Result aane wala hai — normal swing entry ruki hui';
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
          ...(item.displayLabel !== undefined ? { displayLabel: item.displayLabel } : {}),
          ...(item.isFno !== undefined ? { isFno: item.isFno } : {}),
          ...(item.observationStatus !== undefined ? { observationStatus: item.observationStatus } : {}),
          ...(item.universePitStatus !== undefined ? { universePitStatus: item.universePitStatus } : {}),
          ...(item.shadowConfidenceCap !== undefined ? { shadowConfidenceCap: item.shadowConfidenceCap } : {}),
          ...(item.expiryWeekReminder !== undefined ? { expiryWeekReminder: item.expiryWeekReminder } : {}),
          ...(item.headline !== undefined ? { headline: item.headline } : {}),
          ...(item.headlineSource !== undefined ? { headlineSource: item.headlineSource } : {}),
          ...(item.headlineDate !== undefined ? { headlineDate: item.headlineDate } : {}),
          ...(item.headlineSentiment !== undefined ? { headlineSentiment: item.headlineSentiment } : {}),
          ...(item.brokerCallShadow !== undefined ? { brokerCallShadow: item.brokerCallShadow } : {}),
          ...(item.observationDna !== undefined ? { observationDna: item.observationDna } : {}),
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

  const formatUniverseTag = (entry: { displayLabel?: string | null; isFno?: boolean | null }): string => {
    const label =
      typeof entry.displayLabel === 'string' && entry.displayLabel.trim()
        ? entry.displayLabel.trim()
        : entry.isFno === true
          ? '[F&O]'
          : entry.isFno === false
            ? '[N500-CASH]'
            : '';
    return label ? ` ${label}` : '';
  };

  const formatBadgesHinglish = (entry: {
    isFno?: boolean | null;
    observationStatus?: string | null;
    shadowConfidenceCap?: number | null;
    universePitStatus?: string | null;
    capTier?: string | null;
    activeCapTier?: string | null;
  }): string => {
    const badges: string[] = [];
    if (entry.isFno === true) {
      badges.push(`[Expiry Week Guard: ${FNO_EXPIRY_WEEK_FAST_SL_PCT}% Day 1-2 Fast-SL Risk]`);
    }
    const hasShadowCap50 =
      entry.observationStatus === 'SHADOW_UNVERIFIED' ||
      (typeof entry.shadowConfidenceCap === 'number' && entry.shadowConfidenceCap <= 50) ||
      entry.capTier === 'CAP_50' ||
      entry.activeCapTier === 'CAP_50';
    if (hasShadowCap50) {
      badges.push('[Shadow Testing: Max 50% Limit — Abhi Proof Pending]');
    }
    if (entry.universePitStatus === 'PIT_UNVERIFIED') {
      badges.push('[PIT Unverified]');
    }
    return badges.length > 0 ? ` ${badges.join(' ')}` : '';
  };

  const isPitValidBrokerShadow = (note: BrokerCallShadowNote | null | undefined): note is BrokerCallShadowNote => {
    if (!note || !note.reportDate || !/^\d{4}-\d{2}-\d{2}$/.test(note.reportDate)) return false;
    if (/^\d{4}-\d{2}-\d{2}$/.test(sessionDate) && note.reportDate > sessionDate) return false;
    return true;
  };

  const isPitValidObservation = (snap: ObservationSnapshot | null | undefined): snap is ObservationSnapshot => {
    if (!snap) return false;
    if (/^\d{4}-\d{2}-\d{2}$/.test(sessionDate) && /^\d{4}-\d{2}-\d{2}$/.test(snap.asOfDate)) {
      return snap.asOfDate <= sessionDate;
    }
    return true;
  };

  const mainSectionLines = [
    '• Top Swing Stocks (Nazar Rakhne Layak):',
    ...(topMainItems.length > 0
      ? topMainItems.map((item) => {
          const distStr =
            item.avwapDistancePct === 'UNAVAILABLE'
              ? 'N/A'
              : `${item.avwapDistancePct >= 0 ? '+' : ''}${item.avwapDistancePct}%`;
          const uTag = formatUniverseTag(item);
          const badges = formatBadgesHinglish(item);
          const priceStr = formatInrPrice(item.closePrice);
          const anchorStr = formatAnchorHinglish(item.anchorType);
          const planStr = formatMainPlanHinglish(item);
          const catalystStr = formatCatalystHinglish(item, sessionDate);
          const footprintStr = formatFootprintHinglish(item);
          const obsDna = isPitValidObservation(item.observationDna) ? item.observationDna : null;
          const obsLine = obsDna ? `    ${formatObservationDnaHinglish(obsDna)}` : null;
          const noTradeLine =
            obsDna && obsDna.noTradeFlags.length > 0
              ? `    ${formatNoTradeFlagsHinglish(obsDna.noTradeFlags)}`
              : null;
          const brokerShadowLine = isPitValidBrokerShadow(item.brokerCallShadow)
            ? `    ${formatBrokerCallShadowNoteHinglish(item.brokerCallShadow)}`
            : null;
          return [
            `  - ${item.symbol}${uTag}${badges}: ${priceStr} (${distStr} ${anchorStr})`,
            `    ${planStr}`,
            `    Filing/News: ${catalystStr} | Footprint: ${footprintStr}`,
            ...(obsLine ? [obsLine] : []),
            ...(noTradeLine ? [noTradeLine] : []),
            ...(brokerShadowLine ? [brokerShadowLine] : []),
          ].join('\n');
        })
      : ['  - Koi clean swing candidate abhi ready nahi']),
  ];

  const eventRiskLines = [
    '• Result Risk (Normal Swing Entry Ruki Hui):',
    ...(topEventRiskItems.length > 0
      ? topEventRiskItems.map((item) => {
          const daysStr =
            typeof item.daysToResult === 'number' && Number.isFinite(item.daysToResult)
              ? `Result ${item.daysToResult} din baad`
              : 'Result: Date Unavailable';
          const avwapHinglish = formatAvwapStateHinglish(item.avwapProxyState);
          const catalystHinglish = formatCatalystHinglish(item, sessionDate);
          const uTag = formatUniverseTag(item);
          const badges = formatBadgesHinglish(item);
          const customNote =
            typeof item.eventRiskNote === 'string' && item.eventRiskNote.trim()
              ? ` | ${formatEventRiskNote(item)}`
              : '';
          const evObs = isPitValidObservation(item.observationDna) ? item.observationDna : null;
          const evNoTrade =
            evObs && evObs.noTradeFlags.length > 0
              ? ` | ${formatNoTradeFlagsHinglish(evObs.noTradeFlags)}`
              : '';
          const brokerShadowLine = isPitValidBrokerShadow(item.brokerCallShadow)
            ? `\n    ${formatBrokerCallShadowNoteHinglish(item.brokerCallShadow)}`
            : '';
          return `  - ${item.symbol}${uTag}${badges}: ${daysStr} | Filing: ${catalystHinglish} | AVWAP: ${avwapHinglish}${customNote}${evNoTrade}${brokerShadowLine}`;
        })
      : ['  - Koi upcoming result risk stock nahi']),
  ];

  const mainSectionText = mainSectionLines.join('\n');
  const eventRiskSectionText = eventRiskLines.join('\n');

  const pitFilteredDebate: ShortlistDebateResult | null = payload.debatePass
    ? {
        ...payload.debatePass,
        items: payload.debatePass.items
          .filter(
            (it) =>
              !/^\d{4}-\d{2}-\d{2}$/.test(sessionDate) ||
              !it.asOfDate ||
              it.asOfDate <= sessionDate
          )
          .slice(0, 3),
      }
    : null;
  const debateBlockLines = pitFilteredDebate
    ? formatShortlistDebateHinglishBlock(pitFilteredDebate)
    : [];

  const pitFilteredSlPostMortem: SlPostMortemReport | null = payload.slPostMortem
    ? {
        ...payload.slPostMortem,
        items: payload.slPostMortem.items
          .filter(
            (it) =>
              !/^\d{4}-\d{2}-\d{2}$/.test(sessionDate) ||
              !it.slDate ||
              it.slDate <= sessionDate
          )
          .slice(0, 5),
      }
    : null;
  const slBlockLines = pitFilteredSlPostMortem
    ? formatSlPostMortemHinglishBlock(pitFilteredSlPostMortem, 5)
    : [];

  const text = [
    `📊 NSE V8 EOD DIGEST | ${sessionDate} (Hinglish Brain)`,
    `• Market Mood: ${formatRegimeHinglish(payload.marketRegime)}`,
    `• Sector Rotation: ${payload.sectorSummary}`,
    '',
    mainSectionText,
    ...(debateBlockLines.length > 0 ? ['', ...debateBlockLines] : []),
    ...(slBlockLines.length > 0 ? ['', ...slBlockLines] : []),
    '',
    eventRiskSectionText,
    '',
    'Sirf research & alert ke liye — koi auto-trade execute nahi hua.',
  ].join('\n');

  return {
    mainItems: topMainItems,
    eventRiskItems: topEventRiskItems,
    excludedQuarantinedSymbols: Array.from(excludedQuarantined),
    mainSectionText,
    eventRiskSectionText,
    ...(pitFilteredDebate ? { debatePass: pitFilteredDebate } : {}),
    ...(pitFilteredSlPostMortem ? { slPostMortem: pitFilteredSlPostMortem } : {}),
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

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 5000);

  try {
    const ok = await sendChunkedTelegramText({
      token,
      chatId,
      text: formatted.text,
      signal: controller.signal,
    });

    if (ok) {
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
