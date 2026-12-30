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
import {
  formatSectorRotationSidecarHinglishBlock,
  type SectorRotationSidecarReport,
} from './sectorRotationSidecar.ts';

export type TelegramAlertMode = 'DIGEST_ONLY' | 'CRITICAL_ONLY' | 'OFF';

export type TelegramDedupPersistenceStatus = 'NOT_ATTEMPTED' | 'PERSISTED' | 'SENT_BUT_DEDUP_UNPERSISTED' | 'MEMORY_ONLY_TEST' | 'ALREADY_DEDUPED' | 'IN_FLIGHT' | 'NOT_CONFIGURED' | 'DISABLED' | 'SEND_FAILED';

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
let lastTelegramDedupPersistenceStatus: TelegramDedupPersistenceStatus = 'NOT_ATTEMPTED';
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

function persistState(nowMs: number): boolean {
  if (memoryOnlyForTesting) {
    lastTelegramDedupPersistenceStatus = 'MEMORY_ONLY_TEST';
    return true;
  }
  pruneState(nowMs);
  const payload: PersistedTelegramAlertsState = {
    version: 1,
    sentKeys: Object.fromEntries(sentAlertKeys.entries()),
    lastSymbolAlertAtMs: Object.fromEntries(lastSymbolAlertAtMs.entries()),
  };
  try {
    atomicWriteJsonSync(resolveStateFilePath(), payload);
    lastTelegramDedupPersistenceStatus = 'PERSISTED';
    return true;
  } catch (err) {
    lastTelegramDedupPersistenceStatus = 'SENT_BUT_DEDUP_UNPERSISTED';
    console.warn(`[telegramAlerts] Failed to persist alert dedup state: ${(err as Error)?.message ?? err}`);
    return false;
  }
}

export function getTelegramAlertsPersistenceStatus(): TelegramDedupPersistenceStatus {
  return lastTelegramDedupPersistenceStatus;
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
  lastTelegramDedupPersistenceStatus = 'NOT_ATTEMPTED';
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
  lastTelegramDedupPersistenceStatus = 'NOT_ATTEMPTED';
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
      return 'एंट्री ट्रिगर';
    case 'T1_HIT':
      return 'टारगेट 1 हासिल';
    case 'T2_HIT':
      return 'टारगेट 2 हासिल';
    case 'SL_HIT':
      return 'स्टॉप-लॉस हिट';
  }
}

function formatCriticalActionLine(transitionType: CriticalAlertTransitionType): string {
  switch (transitionType) {
    case 'ENTRY_TRIGGERED':
      return '• एक्शन: तय प्लान के अनुसार 2-बार होल्ड और स्टॉप-लॉस अनुशासन रखें';
    case 'T1_HIT':
      return '• एक्शन: आंशिक मुनाफ़ा बुक करने व स्टॉप-लॉस सुरक्षित करने पर विचार करें';
    case 'T2_HIT':
      return '• एक्शन: लक्ष्य पूरा — बचा हिस्सा ट्रेलिंग स्टॉप के साथ मैनेज करें';
    case 'SL_HIT':
      return '• एक्शन: नियम के अनुसार बाहर निकलें और री-एंट्री की जल्दबाज़ी न करें';
  }
}

export const TELEGRAM_MAX_MESSAGE_LENGTH = 3500;

export function escapeTelegramHtml(text: string): string {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function htmlBold(text: string): string {
  return `<b>${escapeTelegramHtml(text)}</b>`;
}

function computeRiskRewardLabel(
  entryPrice: number | null | undefined,
  stopLoss: number | null | undefined,
  target1: number | null | undefined
): string | null {
  if (
    typeof entryPrice !== 'number' ||
    typeof stopLoss !== 'number' ||
    typeof target1 !== 'number' ||
    !Number.isFinite(entryPrice) ||
    !Number.isFinite(stopLoss) ||
    !Number.isFinite(target1)
  ) {
    return null;
  }
  const risk = entryPrice - stopLoss;
  const reward = target1 - entryPrice;
  if (risk <= 0 || reward <= 0) return null;
  return `R:R 1:${(reward / risk).toFixed(2)}`;
}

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
  dedupKey?: string;
  nowMs?: number;
  timeoutMs?: number;
}): Promise<boolean> {
  const chunks = splitTelegramMessage(params.text, TELEGRAM_MAX_MESSAGE_LENGTH);
  if (chunks.length === 0) return false;
  const url = `https://api.telegram.org/bot${params.token}/sendMessage`;
  const perChunkTimeoutMs =
    typeof params.timeoutMs === 'number' && Number.isFinite(params.timeoutMs) && params.timeoutMs > 0
      ? params.timeoutMs
      : 5000;
  const refNowMs =
    typeof params.nowMs === 'number' && Number.isFinite(params.nowMs) ? params.nowMs : Date.now();
  const chunkKeys: string[] = [];

  for (let idx = 0; idx < chunks.length; idx++) {
    const chunkKey = params.dedupKey ? `${params.dedupKey}|CHUNK|${idx}` : null;
    if (chunkKey) {
      chunkKeys.push(chunkKey);
      if (sentAlertKeys.has(chunkKey)) {
        continue;
      }
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), perChunkTimeoutMs);
    let ok = false;
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: params.chatId,
          text: chunks[idx],
          parse_mode: 'HTML',
        }),
        signal: controller.signal,
      });
      ok = res.ok;
    } finally {
      clearTimeout(timeoutId);
    }

    if (!ok) {
      return false;
    }

    if (chunkKey) {
      sentAlertKeys.set(chunkKey, new Date(refNowMs).toISOString());
      persistState(refNowMs);
    }
  }

  for (const ck of chunkKeys) {
    sentAlertKeys.delete(ck);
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

  const rrEntry =
    typeof payload.entryZoneHigh === 'number' && Number.isFinite(payload.entryZoneHigh) && payload.entryZoneHigh > 0
      ? payload.entryZoneHigh
      : payload.triggerPrice;
  const rrLabel = computeRiskRewardLabel(rrEntry, payload.stopLoss, payload.target1);

  const bodyLines = [
    htmlBold(`[${title}] NSE V8 अलर्ट`),
    escapeTelegramHtml(`• स्टॉक: ${symbol}`),
    escapeTelegramHtml(`• तारीख: ${tradingDate}`),
    escapeTelegramHtml(`• बदलाव: ${transitionLabel}`),
    ...(payload.setupType ? [escapeTelegramHtml(`• सेटअप: ${payload.setupType}`)] : []),
    escapeTelegramHtml(`• भाव: ₹${payload.triggerPrice.toFixed(2)}`),
    ...(typeof payload.entryZoneLow === 'number' && typeof payload.entryZoneHigh === 'number'
      ? [
          escapeTelegramHtml(
            `• एंट्री ज़ोन: ₹${payload.entryZoneLow.toFixed(2)} – ₹${payload.entryZoneHigh.toFixed(2)}`
          ),
        ]
      : []),
    ...(typeof payload.stopLoss === 'number'
      ? [escapeTelegramHtml(`• स्टॉप-लॉस: ₹${payload.stopLoss.toFixed(2)}`)]
      : []),
    ...(typeof payload.target1 === 'number'
      ? [escapeTelegramHtml(`• टारगेट 1: ₹${payload.target1.toFixed(2)}`)]
      : []),
    ...(typeof payload.target2 === 'number'
      ? [escapeTelegramHtml(`• टारगेट 2: ₹${payload.target2.toFixed(2)}`)]
      : []),
    ...(rrLabel ? [escapeTelegramHtml(`• जोखिम-प्रतिफल: ${rrLabel}`)] : []),
    escapeTelegramHtml(`• स्रोत: ${payload.source}`),
    escapeTelegramHtml(formatCriticalActionLine(transitionType as CriticalAlertTransitionType)),
  ];
  const lines = [
    ...bodyLines,
    '',
    escapeTelegramHtml('केवल रिसर्च अलर्ट · कोई ऑटो-ट्रेड नहीं · स्कोर/SL अपरिवर्तित'),
  ];

  try {
    const ok = await sendChunkedTelegramText({
      token,
      chatId,
      text: lines.join('\n'),
      dedupKey,
      nowMs,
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

export interface TelegramCatalystSidecarSummary {
  version?: string;
  freshness?: string;
  itemsCount: number;
  warningsCount: number;
  readOnly?: boolean;
  affectsScannerScore?: boolean;
  affectsSlFloor?: boolean;
}

export interface TelegramFootprintSummary {
  selectedCount: number;
  maxPositions?: number;
  allocatedCapitalInr: number;
  cashRemainingInr: number;
}

export interface TelegramIpoSummary {
  verifiedCount: number;
  liquidDeliveryABCount: number;
  totalDeliveryABCount?: number;
  readOnly?: boolean;
  affectsScannerScore?: false;
  affectsSlFloor?: false;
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
  catalystSidecar?: TelegramCatalystSidecarSummary | null;
  sectorRotationSidecar?: SectorRotationSidecarReport | null;
  footprintSummary?: TelegramFootprintSummary | null;
  ipoSummary?: TelegramIpoSummary | null;
  nowMs?: number;
}

function formatCatalystSidecarLine(sidecar: TelegramCatalystSidecarSummary): string {
  const version = (sidecar.version || 'catalyst-bridge-3.1').trim();
  const freshness = (sidecar.freshness || 'CACHED_STALE').trim();
  return `• कैटेलिस्ट साइडकार (${version} | ${freshness} | केवल पठन): ${sidecar.itemsCount} आइटम, ${sidecar.warningsCount} चेतावनी (स्कोर/SL अपरिवर्तित)`;
}

function formatFootprintSummaryLine(summary: TelegramFootprintSummary): string {
  const maxPos =
    typeof summary.maxPositions === 'number' && summary.maxPositions > 0 ? summary.maxPositions : 4;
  return `• इंस्टिट्यूशनल फ़ुटप्रिंट: ${summary.selectedCount}/${maxPos} चयनित · आवंटित ${formatInrPrice(summary.allocatedCapitalInr)} · नकद शेष ${formatInrPrice(summary.cashRemainingInr)}`;
}

function formatIpoSummaryLine(summary: TelegramIpoSummary): string {
  return `• IPO (< 1Y सत्यापित): ${summary.verifiedCount} | लिक्विड डिलीवरी A/B: ${summary.liquidDeliveryABCount}`;
}

function sanitizeBrainSummaryText(raw: string): string {
  const lines = String(raw || '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .filter(
      (l) =>
        !/^session\s+\d{4}-\d{2}-\d{2}\s*\|\s*market\s+mood\s*:/i.test(l) &&
        !/^market\s+mood\s*:/i.test(l) &&
        !/^khaas\s+alerts\s*\(/i.test(l)
    );
  return lines.join('\n');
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
    lastTelegramDedupPersistenceStatus = 'DISABLED';
    return false;
  }

  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  const chatId = process.env.TELEGRAM_CHAT_ID?.trim();
  if (!token || !chatId) {
    lastTelegramDedupPersistenceStatus = 'NOT_CONFIGURED';
    return false;
  }

  const sessionDate = (payload.sessionDate || '').trim();
  if (!sessionDate) {
    lastTelegramDedupPersistenceStatus = 'NOT_ATTEMPTED';
    return false;
  }

  ensureStateLoaded();

  const dedupKey = `BRAIN_DIGEST|${sessionDate}`;
  if (sentAlertKeys.has(dedupKey)) {
    lastTelegramDedupPersistenceStatus = 'ALREADY_DEDUPED';
    return false;
  }
  if (inFlightKeys.has(dedupKey)) {
    lastTelegramDedupPersistenceStatus = 'IN_FLIGHT';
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

  const sectorRotationLines = payload.sectorRotationSidecar
    ? formatSectorRotationSidecarHinglishBlock(payload.sectorRotationSidecar, 4, 3)
    : [];

  const formatSubBlock = (lines: string[]): string[] =>
    lines.map((line, i) => (i === 0 ? htmlBold(line) : escapeTelegramHtml(line)));

  const catalystLines =
    payload.catalystSidecar &&
    (payload.catalystSidecar.itemsCount > 0 || payload.catalystSidecar.warningsCount > 0 || payload.catalystSidecar.freshness)
      ? [escapeTelegramHtml(formatCatalystSidecarLine(payload.catalystSidecar))]
      : [];

  const footprintLines = payload.footprintSummary
    ? [escapeTelegramHtml(formatFootprintSummaryLine(payload.footprintSummary))]
    : [];

  const ipoLines = payload.ipoSummary
    ? [escapeTelegramHtml(formatIpoSummaryLine(payload.ipoSummary))]
    : [];

  const cleanedSummary = sanitizeBrainSummaryText(payload.summaryText);
  const summaryLines = cleanedSummary
    ? cleanedSummary.split('\n').map((line) => escapeTelegramHtml(line))
    : [];

  const text = [
    htmlBold(`🧠 EOD AI ब्रेन ब्रीफ़ | ${sessionDate}`),
    escapeTelegramHtml(`• बाज़ार का मूड: ${formatRegimeHinglish(payload.marketRegime)}`),
    escapeTelegramHtml(`• मुख्य अलर्ट: ${payload.anomalyCount}`),
    ...(summaryLines.length > 0 ? ['', ...summaryLines] : []),
    ...(catalystLines.length > 0 ? ['', ...catalystLines] : []),
    ...(footprintLines.length > 0 ? [...footprintLines] : []),
    ...(ipoLines.length > 0 ? [...ipoLines] : []),
    ...(sectorRotationLines.length > 0 ? ['', ...formatSubBlock(sectorRotationLines)] : []),
    ...(obsLines.length > 0
      ? ['', htmlBold(`• ब्रेन ऑब्ज़र्वेशन व स्टॉक-DNA (शैडो <= 50%):`), ...obsLines.map((l) => escapeTelegramHtml(l))]
      : []),
    ...(debateLines.length > 0 ? ['', ...formatSubBlock(debateLines)] : []),
    ...(slPostMortemLines.length > 0 ? ['', ...formatSubBlock(slPostMortemLines)] : []),
    ...(validShadowLines.length > 0
      ? [
          '',
          htmlBold('• ब्रोकर कॉल शैडो वॉच (12M अवधि, असत्यापित):'),
          ...validShadowLines.map((l) => escapeTelegramHtml(l)),
        ]
      : []),
    '',
    escapeTelegramHtml('केवल रिसर्च सारांश · कोई ऑटो-ट्रेड नहीं · स्कोर/SL अपरिवर्तित'),
  ].join('\n');

  const nowMs =
    typeof payload.nowMs === 'number' && Number.isFinite(payload.nowMs) ? payload.nowMs : Date.now();

  try {
    const ok = await sendChunkedTelegramText({
      token,
      chatId,
      text,
      dedupKey,
      nowMs,
    });

    if (ok) {
      sentAlertKeys.set(dedupKey, new Date(nowMs).toISOString());
      persistState(nowMs);
      return true;
    }
    return false;
  } catch (err) {
    lastTelegramDedupPersistenceStatus = 'SEND_FAILED';
    console.warn(`[telegramAlerts] Brain digest send failed for ${sessionDate}: ${(err as Error)?.message ?? err}`);
    return false;
  } finally {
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
  catalystSidecar?: TelegramCatalystSidecarSummary | null;
  sectorRotationSidecar?: SectorRotationSidecarReport | null;
  footprintSummary?: TelegramFootprintSummary | null;
  ipoSummary?: TelegramIpoSummary | null;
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
  sectorRotationSidecar?: SectorRotationSidecarReport | null;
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
  if (!clean || upper === 'UNAVAILABLE') return 'डेटा उपलब्ध नहीं';
  if (upper === 'CAUTION_50_PCT' || upper === 'CAUTION') return 'सावधान (अधिकतम 50% सीमा)';
  if (upper === 'PROCEED' || upper === 'RISK_ON' || upper === 'ACCUMULATION' || upper === 'DEPLOY') {
    return 'सकारात्मक / सामान्य आकार (अधिकतम 65%)';
  }
  if (upper === 'DEFENSIVE' || upper === 'RISK_OFF' || upper === 'BEARISH') {
    return 'रक्षात्मक (जोखिम कम — छोटा आकार)';
  }
  return clean;
}

function formatInrPrice(val: number | 'UNAVAILABLE' | null | undefined): string {
  if (typeof val !== 'number' || !Number.isFinite(val)) return 'उपलब्ध नहीं';
  return `₹${val.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
}

function formatAnchorHinglish(anchorType: string): string {
  const upper = (anchorType || '').trim().toUpperCase();
  if (upper === 'HIGH_RVOL_BRK_2BAR') return 'हाई-वॉल्यूम ब्रेकआउट, AVWAP के ऊपर';
  if (upper === 'SWING_LOW20_2BAR') return 'स्विंग-लो रीक्लेम, AVWAP के ऊपर';
  if (upper) return `${anchorType} AVWAP के ऊपर`;
  return 'AVWAP के ऊपर';
}

function formatAvwapStateHinglish(state: string | null | undefined): string {
  const upper = (state || '').trim().toUpperCase();
  if (upper === 'ABOVE') return 'ऊपर';
  if (upper === 'RETEST_RECLAIM') return 'सपोर्ट रीक्लेम';
  if (upper === 'BROKEN_BELOW') return 'नीचे';
  if (upper === 'QUARANTINED') return 'क्वारंटाइन';
  return 'उपलब्ध नहीं';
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
      return 'बिना फ़ाइलिंग की तेज़ी — कोई सत्यापित NSE/BSE सूचना नहीं';
    case 'FILINGS_UNAVAILABLE':
      return 'एक्सचेंज फ़ाइलिंग डेटा अभी उपलब्ध नहीं';
    case 'FILING_BACKED':
      return 'सत्यापित NSE/BSE फ़ाइलिंग समर्थन';
    case 'NONE':
    default:
      return 'कोई नई फ़ाइलिंग नहीं';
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
        : 'उपलब्ध नहीं';

  const has3070 = raw.includes('30/70');
  const planCore = has3070
    ? '30/70 विभाजन (30% 1-बार रीक्लेम, 70% 2-बार होल्ड)'
    : raw.toLowerCase().includes('2-bar') || raw.toLowerCase().includes('reduced')
      ? '2 दिन होल्ड की पुष्टि करें, छोटा आकार'
      : raw || '2 दिन होल्ड की पुष्टि करें';

  const rrSuffix =
    typeof item.riskRewardRatio === 'number' && Number.isFinite(item.riskRewardRatio) && item.riskRewardRatio > 0
      ? ` | R:R 1:${item.riskRewardRatio.toFixed(2)}`
      : '';

  const entryTargets =
    typeof item.entryLow === 'number' &&
    typeof item.entryHigh === 'number' &&
    typeof item.target1 === 'number'
      ? `एंट्री: ${formatInrPrice(item.entryLow)}–${formatInrPrice(item.entryHigh)} | T1: ${formatInrPrice(item.target1)}${
          typeof item.target2 === 'number' ? ` | T2: ${formatInrPrice(item.target2)}` : ''
        }${rrSuffix}`
      : 'एंट्री/T1/T2: सेटअप नियम प्रतीक्षित';

  return `प्लान: ${planCore} | पक्का SL फ़्लोर: ${floorStr} | ${entryTargets}`;
}

function formatFootprintHinglish(item: TelegramEodDigestItem): string {
  const parts: string[] = [];
  if (typeof item.rvol === 'number' && Number.isFinite(item.rvol)) {
    parts.push(`RVOL ${item.rvol.toFixed(2)}x`);
  }
  if (typeof item.delivPer === 'number' && Number.isFinite(item.delivPer)) {
    const cat = item.deliveryCategory ? ` (${item.deliveryCategory})` : '';
    parts.push(`डिलीवरी ${item.delivPer.toFixed(1)}%${cat}`);
  }
  return parts.length > 0 ? parts.join(' | ') : 'RVOL/डिलीवरी डेटा उपलब्ध नहीं';
}

function formatEventRiskNote(item: TelegramEventRiskDigestItem): string {
  const raw = typeof item.eventRiskNote === 'string' ? item.eventRiskNote.trim() : '';
  if (raw && !raw.includes('30/70')) {
    return raw;
  }
  if (typeof item.daysToResult !== 'number' || !Number.isFinite(item.daysToResult)) {
    return 'रिज़ल्ट तारीख उपलब्ध नहीं — स्विंग एंट्री रुकी हुई';
  }
  if (item.daysToResult <= 5) {
    return 'रिज़ल्ट बहुत पास — सामान्य स्विंग एंट्री रुकी हुई';
  }
  return 'रिज़ल्ट आने वाला है — सामान्य स्विंग एंट्री रुकी हुई';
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
    htmlBold('• प्रमुख स्विंग सेटअप (नज़र रखें):'),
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
            escapeTelegramHtml(`  - ${item.symbol}${uTag}${badges}: ${priceStr} (${distStr} ${anchorStr})`),
            escapeTelegramHtml(`    ${planStr}`),
            escapeTelegramHtml(`    फ़ाइलिंग/ख़बर: ${catalystStr} | फ़ुटप्रिंट: ${footprintStr}`),
            ...(obsLine ? [escapeTelegramHtml(obsLine)] : []),
            ...(noTradeLine ? [escapeTelegramHtml(noTradeLine)] : []),
            ...(brokerShadowLine ? [escapeTelegramHtml(brokerShadowLine)] : []),
          ].join('\n');
        })
      : [escapeTelegramHtml('  - अभी कोई साफ़ स्विंग सेटअप तैयार नहीं')]),
  ];

  const eventRiskLines = [
    htmlBold('• रिज़ल्ट जोखिम (सामान्य स्विंग एंट्री रुकी हुई):'),
    ...(topEventRiskItems.length > 0
      ? topEventRiskItems.map((item) => {
          const daysStr =
            typeof item.daysToResult === 'number' && Number.isFinite(item.daysToResult)
              ? `रिज़ल्ट ${item.daysToResult} दिन बाद`
              : 'रिज़ल्ट: तारीख उपलब्ध नहीं';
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
          return escapeTelegramHtml(
            `  - ${item.symbol}${uTag}${badges}: ${daysStr} | फ़ाइलिंग: ${catalystHinglish} | AVWAP: ${avwapHinglish}${customNote}${evNoTrade}${brokerShadowLine}`
          );
        })
      : [escapeTelegramHtml('  - कोई आगामी रिज़ल्ट जोखिम वाला स्टॉक नहीं')]),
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

  const sectorRotationLines = payload.sectorRotationSidecar
    ? formatSectorRotationSidecarHinglishBlock(payload.sectorRotationSidecar, 4, 3)
    : [];

  const formatSubBlock = (lines: string[]): string[] =>
    lines.map((line, i) => (i === 0 ? htmlBold(line) : escapeTelegramHtml(line)));

  const catalystLines =
    payload.catalystSidecar &&
    (payload.catalystSidecar.itemsCount > 0 || payload.catalystSidecar.warningsCount > 0 || payload.catalystSidecar.freshness)
      ? [escapeTelegramHtml(formatCatalystSidecarLine(payload.catalystSidecar))]
      : [];

  const footprintLines = payload.footprintSummary
    ? [escapeTelegramHtml(formatFootprintSummaryLine(payload.footprintSummary))]
    : [];

  const ipoLines = payload.ipoSummary
    ? [escapeTelegramHtml(formatIpoSummaryLine(payload.ipoSummary))]
    : [];

  const text = [
    htmlBold(`📊 NSE V8 दैनिक सारांश | ${sessionDate}`),
    escapeTelegramHtml(`• बाज़ार का मूड: ${formatRegimeHinglish(payload.marketRegime)}`),
    escapeTelegramHtml(`• सेक्टर रुझान: ${payload.sectorSummary}`),
    ...(footprintLines.length > 0 ? [...footprintLines] : []),
    ...(ipoLines.length > 0 ? [...ipoLines] : []),
    ...(catalystLines.length > 0 ? [...catalystLines] : []),
    ...(sectorRotationLines.length > 0 ? [...formatSubBlock(sectorRotationLines)] : []),
    '',
    mainSectionText,
    ...(debateBlockLines.length > 0 ? ['', ...formatSubBlock(debateBlockLines)] : []),
    ...(slBlockLines.length > 0 ? ['', ...formatSubBlock(slBlockLines)] : []),
    '',
    eventRiskSectionText,
    '',
    escapeTelegramHtml('केवल रिसर्च और अलर्ट हेतु · कोई ऑटो-ट्रेड निष्पादित नहीं हुआ · स्कोर/SL अपरिवर्तित'),
  ].join('\n');

  return {
    mainItems: topMainItems,
    eventRiskItems: topEventRiskItems,
    excludedQuarantinedSymbols: Array.from(excludedQuarantined),
    mainSectionText,
    eventRiskSectionText,
    ...(pitFilteredDebate ? { debatePass: pitFilteredDebate } : {}),
    ...(pitFilteredSlPostMortem ? { slPostMortem: pitFilteredSlPostMortem } : {}),
    ...(payload.sectorRotationSidecar ? { sectorRotationSidecar: payload.sectorRotationSidecar } : {}),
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

  const nowMs =
    typeof payload.nowMs === 'number' && Number.isFinite(payload.nowMs)
      ? payload.nowMs
      : Date.now();

  try {
    const ok = await sendChunkedTelegramText({
      token,
      chatId,
      text: formatted.text,
      dedupKey,
      nowMs,
    });

    if (ok) {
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
    inFlightKeys.delete(dedupKey);
  }
}
