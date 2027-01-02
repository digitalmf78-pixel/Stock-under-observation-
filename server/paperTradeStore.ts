import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  LiveStockQuote,
  PaperPortfolioSummary,
  PaperStrategyStat,
  PaperTrade,
  PaperTradeMarked,
  PaperTradeSetupMetadata,
} from '../src/types/trading.ts';
import {
  atomicWriteJsonSync,
  readJsonSafe,
  withFileLock,
} from './filePersistence.ts';
import { loadNseTradingCalendar, toIstDateIso } from './liveFetcher.ts';
import { nsePipeline } from './nsePipeline.ts';
import {
  evaluateQuoteFreshness,
  extractQuoteTimestamp,
  NSE_SPECIAL_SESSIONS,
  NSE_TRADING_CALENDAR_HOLIDAYS,
  toIstCalendarDate,
} from '../src/utils/quoteFreshness.ts';
import { defaultIndianStockDataService } from './services/indianStockDataService.ts';
import { parseJsonResponseSafe } from './safeHttpJson.ts';
import { mergeClientClosedPaperTrade, validateOpenPaperTradeRestoreAllocation } from './paperTradeSync.ts';
import { MAX_PAPER_TRADES_FILE_BYTES, serializePaperTradesPayloadWithinLimit } from './paperTradePersistence.ts';
import { isEodAtLeastAsRecentAsStaleQuote, resolveAutoPaperTradePrice } from './paperTradePrice.ts';
import { calculatePaperTradeRealizedMetrics, isPaperTradeMtmComplete, normalizeIncomingPaperTradeQuantity, PAPER_TRADING_MAX_POSITIONS_PER_SECTOR, resolveOptionalPositivePrice, resolvePaperBuyAllocation, validatePaperBuyRiskLevels } from './paperTradeAllocation.ts';

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

interface PaperTradesFile {
  updatedAtUtc: string;
  trades: PaperTrade[];
  deletedIds?: string[];
}

const LIVE_QUOTE_TTL_MS = 25 * 1000;
const liveQuoteCache = new Map<string, { fetchedAt: number; quote: LiveStockQuote }>();

function withWriteLock<T>(fn: () => Promise<T>): Promise<T> {
  return withFileLock(paperTradesPath(), fn);
}

function paperTradesPath(): string {
  return path.join(process.cwd(), 'data', 'research', 'paper_trades.json');
}

function atomicWriteJson(filePath: string, data: PaperTradesFile): void {
  serializePaperTradesPayloadWithinLimit(data);
  const currentFileBytes = fs.existsSync(filePath) ? fs.statSync(filePath).size : 0;
  atomicWriteJsonSync(filePath, data, {
    pretty: true,
    preserveBackup: currentFileBytes <= MAX_PAPER_TRADES_FILE_BYTES,
  });
}

function isStoredPaperTradeRecordShape(raw: unknown): boolean {
  const normalized = sanitizeIncomingPaperTrade(raw);
  if (!normalized || !raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const record = raw as Partial<PaperTrade>;

  // Allow historical records where realizedPnlInr was stored as grossPnlInr,
  // or modern records where realizedPnlInr is netPnlInr
  const realizedPnlMatches =
    record.realizedPnlInr === normalized.realizedPnlInr ||
    record.realizedPnlInr === normalized.grossPnlInr;

  const realizedPctMatches =
    record.realizedPnlPct === normalized.realizedPnlPct ||
    record.realizedPnlPct === normalized.grossPnlPct;

  const rMultipleMatches =
    record.rMultiple === normalized.rMultiple ||
    record.rMultiple === normalized.grossRMultiple;

  const grossPnlMatches =
    record.grossPnlInr === undefined ||
    record.grossPnlInr === null ||
    record.grossPnlInr === normalized.grossPnlInr;

  const netPnlMatches =
    record.netPnlInr === undefined ||
    record.netPnlInr === null ||
    record.netPnlInr === normalized.netPnlInr;

  return (
    record.id === normalized.id &&
    record.symbol === normalized.symbol &&
    record.sector === normalized.sector &&
    record.strategyTag === normalized.strategyTag &&
    record.status === normalized.status &&
    record.quantity === normalized.quantity &&
    record.entryDate === normalized.entryDate &&
    record.entryPrice === normalized.entryPrice &&
    record.entryPriceSource === normalized.entryPriceSource &&
    record.stopLoss === normalized.stopLoss &&
    record.targetPrice === normalized.targetPrice &&
    record.exitDate === normalized.exitDate &&
    record.exitPrice === normalized.exitPrice &&
    record.exitPriceSource === normalized.exitPriceSource &&
    realizedPnlMatches &&
    realizedPctMatches &&
    rMultipleMatches &&
    grossPnlMatches &&
    netPnlMatches &&
    record.notes === normalized.notes &&
    record.createdAtUtc === normalized.createdAtUtc &&
    record.closedAtUtc === normalized.closedAtUtc
  );
}

function isPaperTradesShape(val: unknown): val is Partial<PaperTradesFile> {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  const payload = val as Partial<PaperTradesFile>;
  return (
    typeof payload.updatedAtUtc === 'string' &&
    Array.isArray(payload.trades) &&
    payload.trades.every(isStoredPaperTradeRecordShape) &&
    (payload.deletedIds === undefined ||
      (Array.isArray(payload.deletedIds) && payload.deletedIds.every((id) => typeof id === 'string')))
  );
}

function loadPaperTradesFile(throwOnCorruptWithoutBackup = true): PaperTradesFile {
  const parsed = readJsonSafe<Partial<PaperTradesFile>>(
    paperTradesPath(),
    { updatedAtUtc: '', trades: [], deletedIds: [] },
    {
      validate: isPaperTradesShape,
      throwOnCorruptWithoutBackup,
    }
  );
  return {
    updatedAtUtc: typeof parsed.updatedAtUtc === 'string' ? parsed.updatedAtUtc : '',
    trades: Array.isArray(parsed.trades) ? parsed.trades : [],
    deletedIds: Array.isArray(parsed.deletedIds) ? parsed.deletedIds : [],
  };
}

function formatIstTimestamp(unixSec: number | undefined): string {
  if (!unixSec || !Number.isFinite(unixSec) || unixSec <= 0) return '';
  const d = new Date((unixSec + 19800) * 1000);
  return d.toISOString().replace('T', ' ').slice(0, 19) + ' IST';
}

export function getNseCalendarSets(): { holidays: string[]; specialSessions: string[] } {
  const cal = loadNseTradingCalendar();
  if (cal.holidaysByYear.size === 0 && cal.specialSessions.size === 0) {
    return {
      holidays: [...NSE_TRADING_CALENDAR_HOLIDAYS],
      specialSessions: [...NSE_SPECIAL_SESSIONS],
    };
  }
  const holidays = new Set<string>();
  for (const yearSet of cal.holidaysByYear.values()) {
    for (const d of yearSet) holidays.add(d);
  }
  return {
    holidays: Array.from(holidays),
    specialSessions: Array.from(cal.specialSessions),
  };
}

async function fetchSingleYahooQuote(tickerWithSuffix: string): Promise<LiveStockQuote | null> {
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
      tickerWithSuffix
    )}?range=2d&interval=5m`;
    const res = await fetch(url, {
      headers: { 'User-Agent': UA, Accept: 'application/json' },
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) return null;
    const parsed = await parseJsonResponseSafe<{
      chart?: {
        result?: Array<{
          meta?: {
            symbol?: string;
            regularMarketPrice?: number;
            regularMarketOpen?: number;
            chartPreviousClose?: number;
            previousClose?: number;
            regularMarketDayHigh?: number;
            regularMarketDayLow?: number;
            regularMarketVolume?: number;
            regularMarketTime?: number;
            marketState?: string;
          };
          timestamp?: number[];
          indicators?: {
            quote?: Array<{
              open?: Array<number | null>;
            }>;
          };
        }>;
      };
    }>(res, 'Yahoo Paper Quote API');
    if (!parsed.ok || !parsed.data) return null;
    const json = parsed.data;
    const result0 = json.chart?.result?.[0];
    const meta = result0?.meta;
    const price = meta?.regularMarketPrice;
    if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0) {
      return null;
    }
    const prev =
      typeof meta?.previousClose === 'number' && meta.previousClose > 0
        ? meta.previousClose
        : typeof meta?.chartPreviousClose === 'number' && meta.chartPreviousClose > 0
          ? meta.chartPreviousClose
          : null;
    const changePct =
      prev !== null ? Number((((price - prev) / prev) * 100).toFixed(2)) : null;

    const marketTimeSec =
      typeof meta?.regularMarketTime === 'number' &&
      Number.isFinite(meta.regularMarketTime) &&
      meta.regularMarketTime > 0
        ? meta.regularMarketTime
        : null;
    const lastUpdated =
      marketTimeSec !== null ? new Date(marketTimeSec * 1000).toISOString() : null;
    const marketTimeIst = formatIstTimestamp(marketTimeSec ?? undefined);
    const marketState = String(meta?.marketState || '');
    const calSets = getNseCalendarSets();
    const freshness = evaluateQuoteFreshness({
      lastUpdated,
      marketTimeUnixSec: marketTimeSec,
      marketTimeIst,
      marketState,
      holidays: calSets.holidays,
      specialSessions: calSets.specialSessions,
    });

    let dayOpen: number | null =
      typeof meta?.regularMarketOpen === 'number' &&
      Number.isFinite(meta.regularMarketOpen) &&
      meta.regularMarketOpen > 0
        ? Number(meta.regularMarketOpen.toFixed(2))
        : null;

    if (dayOpen === null && freshness.quoteDateIst && Array.isArray(result0?.timestamp)) {
      const opens = result0.indicators?.quote?.[0]?.open;
      if (Array.isArray(opens)) {
        for (let i = 0; i < result0.timestamp.length; i++) {
          const ts = result0.timestamp[i];
          const barOpen = opens[i];
          if (
            typeof ts === 'number' &&
            Number.isFinite(ts) &&
            ts > 0 &&
            typeof barOpen === 'number' &&
            Number.isFinite(barOpen) &&
            barOpen > 0 &&
            toIstCalendarDate(new Date(ts * 1000)) === freshness.quoteDateIst
          ) {
            dayOpen = Number(barOpen.toFixed(2));
            break;
          }
        }
      }
    }

    return {
      available: true,
      symbol: tickerWithSuffix.replace(/\.(NS|BO)$/i, ''),
      tickerUsed: tickerWithSuffix,
      livePrice: Number(price.toFixed(2)),
      prevClose: prev !== null ? Number(prev.toFixed(2)) : null,
      changePct,
      dayOpen,
      dayHigh:
        typeof meta?.regularMarketDayHigh === 'number' && Number.isFinite(meta.regularMarketDayHigh)
          ? Number(meta.regularMarketDayHigh.toFixed(2))
          : null,
      dayLow:
        typeof meta?.regularMarketDayLow === 'number' && Number.isFinite(meta.regularMarketDayLow)
          ? Number(meta.regularMarketDayLow.toFixed(2))
          : null,
      volume:
        typeof meta?.regularMarketVolume === 'number' && Number.isFinite(meta.regularMarketVolume)
          ? meta.regularMarketVolume
          : null,
      marketTimeIst,
      marketState,
      lastUpdated,
      marketTimestampSec: marketTimeSec,
      marketDateIst: freshness.quoteDateIst,
      systemDateIst: freshness.systemDateIst,
      isLive: freshness.isLive,
      isStale: freshness.isStale,
      isMarketClosed: freshness.isMarketClosed,
      quoteAgeMinutes: freshness.quoteAgeMinutes,
      staleReason: freshness.reason,
      source: `Yahoo Finance (${tickerWithSuffix})`,
      note: 'Checking / Paper Trading Reference Quote (Yahoo Finance free feed)',
    };
  } catch {
    return null;
  }
}

export function applyLiveQuoteFreshness(
  quote: LiveStockQuote,
  now: Date = new Date(),
  options?: {
    maxQuoteAgeMinutes?: number;
    holidays?: Iterable<string>;
    specialSessions?: Iterable<string>;
    isHoliday?: boolean;
    isTradingDay?: boolean;
  }
): LiveStockQuote {
  if (!quote.available) return quote;
  const calSets = getNseCalendarSets();
  const freshness = evaluateQuoteFreshness({
    lastUpdated: quote.lastUpdated ?? quote.marketTimeIst,
    marketTimeUnixSec: quote.marketTimestampSec,
    marketTimeIst: quote.marketTimeIst,
    marketDateIst: quote.marketDateIst,
    marketState: quote.marketState,
    now,
    maxQuoteAgeMinutes: options?.maxQuoteAgeMinutes,
    holidays: options?.holidays ?? calSets.holidays,
    specialSessions: options?.specialSessions ?? calSets.specialSessions,
    isHoliday: options?.isHoliday,
    isTradingDay: options?.isTradingDay,
  });
  return {
    ...quote,
    marketDateIst: freshness.quoteDateIst,
    systemDateIst: freshness.systemDateIst,
    isLive: freshness.isLive,
    isStale: freshness.isStale,
    isMarketClosed: freshness.isMarketClosed,
    quoteAgeMinutes: freshness.quoteAgeMinutes,
    staleReason: freshness.reason,
  };
}

export function getCachedLiveYahooQuote(
  symbol: string,
  now?: Date
): LiveStockQuote | null {
  const sym = symbol.trim().toUpperCase();
  if (!sym) return null;
  const cached = liveQuoteCache.get(sym);
  if (!cached || Date.now() - cached.fetchedAt >= LIVE_QUOTE_TTL_MS) {
    return null;
  }
  return applyLiveQuoteFreshness(cached.quote, now);
}

export async function fetchLiveYahooQuote(
  symbol: string,
  forceRefresh = false,
  now?: Date
): Promise<LiveStockQuote> {
  const sym = symbol.trim().toUpperCase();
  if (!sym) {
    return {
      available: false,
      symbol: '',
      tickerUsed: '',
      livePrice: null,
      prevClose: null,
      changePct: null,
      dayOpen: null,
      dayHigh: null,
      dayLow: null,
      volume: null,
      marketTimeIst: '',
      marketState: '',
      lastUpdated: null,
      marketTimestampSec: null,
      marketDateIst: null,
      systemDateIst: toIstDateIso(now),
      isLive: false,
      isStale: true,
      isMarketClosed: false,
      quoteAgeMinutes: null,
      staleReason: 'Empty symbol',
      source: 'Yahoo Finance',
      note: 'DATA NOT AVAILABLE',
    };
  }

  const cached = liveQuoteCache.get(sym);
  if (!forceRefresh && cached && Date.now() - cached.fetchedAt < LIVE_QUOTE_TTL_MS) {
    return applyLiveQuoteFreshness(cached.quote, now);
  }

  const nsQuote = await fetchSingleYahooQuote(`${sym}.NS`);
  const resolved = nsQuote ?? (await fetchSingleYahooQuote(`${sym}.BO`));
  if (resolved) {
    const checked = applyLiveQuoteFreshness(resolved, now);
    liveQuoteCache.set(sym, { fetchedAt: Date.now(), quote: checked });
    return checked;
  }

  const unavailable: LiveStockQuote = {
    available: false,
    symbol: sym,
    tickerUsed: `${sym}.NS`,
    livePrice: null,
    prevClose: null,
    changePct: null,
    dayOpen: null,
    dayHigh: null,
    dayLow: null,
    volume: null,
    marketTimeIst: '',
    marketState: '',
    lastUpdated: null,
    marketTimestampSec: null,
    marketDateIst: null,
    systemDateIst: toIstDateIso(now),
    isLive: false,
    isStale: true,
    isMarketClosed: false,
    quoteAgeMinutes: null,
    staleReason: 'Quote unreachable',
    source: 'Yahoo Finance',
    note: 'DATA NOT AVAILABLE (Yahoo live quote unreachable — using EOD or manual check)',
  };
  liveQuoteCache.set(sym, { fetchedAt: Date.now(), quote: unavailable });
  return unavailable;
}

export const fetchLiveQuote = fetchLiveYahooQuote;

function hasValidIntradayOhlc(quote: {
  dayOpen?: number | null;
  dayHigh?: number | null;
  dayLow?: number | null;
  livePrice?: number | null;
}): boolean {
  return (
    typeof quote.dayOpen === 'number' &&
    Number.isFinite(quote.dayOpen) &&
    quote.dayOpen > 0 &&
    typeof quote.dayHigh === 'number' &&
    Number.isFinite(quote.dayHigh) &&
    quote.dayHigh > 0 &&
    typeof quote.dayLow === 'number' &&
    Number.isFinite(quote.dayLow) &&
    quote.dayLow > 0 &&
    typeof quote.livePrice === 'number' &&
    Number.isFinite(quote.livePrice) &&
    quote.livePrice > 0 &&
    quote.dayHigh >= quote.dayLow
  );
}

/**
 * Primary free live quote resolver for Stock Deep Dive & Live Provisional Candle:
 * 1) Prefers `nse-bse-api` via `defaultIndianStockDataService.getLiveQuote()` (30s TTL cache),
 * 2) Falls back safely to free Yahoo quote (`fetchLiveYahooQuote`, 25s TTL cache)
 *    if `nse-bse-api` fails, is stale, or lacks OHLC bounds.
 */
export async function fetchLiveStockQuoteWithFallback(
  symbol: string,
  forceRefresh = false,
  now?: Date
): Promise<LiveStockQuote> {
  const sym = symbol.trim().toUpperCase();
  if (!sym) {
    return fetchLiveYahooQuote(symbol, forceRefresh, now);
  }

  let primaryQuote: LiveStockQuote | null = null;
  try {
    const res = await defaultIndianStockDataService.getLiveQuote(sym, {
      forceRefresh,
      now,
    });
    if (res.ok && res.data && Number.isFinite(res.data.lastPrice) && res.data.lastPrice > 0) {
      const q = res.data;
      const parsedTs = extractQuoteTimestamp({
        lastUpdated: q.lastUpdated ?? q.timestamp,
        marketDateIst: q.quoteDateIst,
        timestamp: q.timestamp,
      });
      const marketTimestampSec =
        parsedTs.timestampMs !== null ? Math.floor(parsedTs.timestampMs / 1000) : null;
      const marketTimeIst =
        marketTimestampSec !== null
          ? formatIstTimestamp(marketTimestampSec)
          : q.timestamp || '';

      primaryQuote = applyLiveQuoteFreshness(
        {
          available: true,
          symbol: sym,
          tickerUsed:
            q.exchange === 'BSE' && q.bseScripCode
              ? `${sym}.BO (${q.bseScripCode})`
              : `${sym}.NS`,
          livePrice: Number(q.lastPrice.toFixed(2)),
          prevClose:
            q.previousClose !== null && Number.isFinite(q.previousClose)
              ? Number(q.previousClose.toFixed(2))
              : null,
          changePct:
            q.changePct !== null && Number.isFinite(q.changePct)
              ? Number(q.changePct.toFixed(2))
              : null,
          dayOpen:
            q.open !== null && Number.isFinite(q.open) ? Number(q.open.toFixed(2)) : null,
          dayHigh:
            q.high !== null && Number.isFinite(q.high) ? Number(q.high.toFixed(2)) : null,
          dayLow:
            q.low !== null && Number.isFinite(q.low) ? Number(q.low.toFixed(2)) : null,
          volume:
            q.volume !== null && Number.isFinite(q.volume) ? Math.round(q.volume) : null,
          marketTimeIst,
          marketState: q.isMarketClosed ? 'CLOSED' : q.isLive ? 'REGULAR' : '',
          lastUpdated: q.lastUpdated ?? (q.timestamp || null),
          marketTimestampSec,
          marketDateIst: q.quoteDateIst ?? parsedTs.quoteDateIst,
          systemDateIst: q.systemDateIst ?? toIstDateIso(now),
          isLive: q.isLive,
          isStale: q.isStale,
          isMarketClosed: q.isMarketClosed,
          quoteAgeMinutes: q.quoteAgeMinutes,
          staleReason: q.staleReason,
          source: q.source,
          note: `Live / Intraday Reference Quote (${q.source} free feed)`,
        },
        now
      );
    }
  } catch {
    primaryQuote = null;
  }

  if (
    primaryQuote &&
    primaryQuote.available &&
    primaryQuote.isStale !== true &&
    hasValidIntradayOhlc(primaryQuote)
  ) {
    return primaryQuote;
  }

  const yahooQuote = await fetchLiveYahooQuote(sym, forceRefresh, now);
  if (
    yahooQuote.available &&
    yahooQuote.isStale !== true &&
    hasValidIntradayOhlc(yahooQuote)
  ) {
    return yahooQuote;
  }

  if (primaryQuote && primaryQuote.available && primaryQuote.isStale !== true) {
    return primaryQuote;
  }

  if (yahooQuote.available) {
    return yahooQuote;
  }

  return primaryQuote ?? yahooQuote;
}

export async function fetchBatchLiveYahooQuotes(
  symbols: string[],
  forceRefresh = false
): Promise<Record<string, LiveStockQuote>> {
  const cleaned = Array.from(
    new Set(
      symbols
        .map((s) => String(s || '').trim().toUpperCase())
        .filter((s) => s.length > 0 && s.length <= 24)
    )
  ).slice(0, 50);

  const result: Record<string, LiveStockQuote> = {};
  for (let i = 0; i < cleaned.length; i += 8) {
    const chunk = cleaned.slice(i, i + 8);
    const quotes = await Promise.all(
      chunk.map((sym) => fetchLiveYahooQuote(sym, forceRefresh))
    );
    for (let j = 0; j < chunk.length; j++) {
      result[chunk[j]] = quotes[j];
    }
  }
  return result;
}

function summarizeStrategyStats(
  strategyTag: string,
  trades: PaperTradeMarked[]
): PaperStrategyStat {
  const openList = trades.filter((t) => t.status === 'OPEN');
  const closed = trades.filter((t) => t.status === 'CLOSED');
  const openMtmComplete = isPaperTradeMtmComplete(openList);

  const totalGrossPnlInr = Number(
    closed.reduce((acc, t) => acc + (t.grossPnlInr ?? t.realizedPnlInr ?? 0), 0).toFixed(2)
  );
  const totalChargesInr = Number(
    closed.reduce((acc, t) => acc + (t.totalChargesInr ?? t.charges?.totalCharges ?? 0), 0).toFixed(2)
  );
  const netRealizedPnlInr = Number(
    closed.reduce((acc, t) => acc + (t.netPnlInr ?? t.realizedPnlInr ?? 0), 0).toFixed(2)
  );

  // Wins and losses based on honest NET P&L after applicable transaction charges:
  const wins = closed.filter((t) => (t.netPnlInr ?? t.realizedPnlInr ?? 0) > 0).length;
  const losses = closed.filter((t) => (t.netPnlInr ?? t.realizedPnlInr ?? 0) <= 0).length;

  const capitalDeployedInr = Number(
    trades.reduce((acc, t) => acc + t.entryPrice * t.quantity, 0).toFixed(2)
  );
  const closedCapitalInr = Number(
    closed.reduce((acc, t) => acc + t.entryPrice * t.quantity, 0).toFixed(2)
  );

  const realizedPnlInr = netRealizedPnlInr;
  const unrealizedPnlInr = Number(
    openList.reduce((acc, t) => acc + (t.unrealizedPnlInr ?? 0), 0).toFixed(2)
  );
  const netPnlInr = Number((realizedPnlInr + unrealizedPnlInr).toFixed(2));

  const grossWin = closed
    .filter((t) => (t.netPnlInr ?? t.realizedPnlInr ?? 0) > 0)
    .reduce((acc, t) => acc + (t.netPnlInr ?? t.realizedPnlInr ?? 0), 0);
  const grossLoss = Math.abs(
    closed
      .filter((t) => (t.netPnlInr ?? t.realizedPnlInr ?? 0) < 0)
      .reduce((acc, t) => acc + (t.netPnlInr ?? t.realizedPnlInr ?? 0), 0)
  );

  const returns = closed
    .map((t) => t.netPnlPct ?? t.realizedPnlPct)
    .filter((r): r is number => r !== null);
  const avgReturnPct =
    returns.length > 0
      ? Number((returns.reduce((a, b) => a + b, 0) / returns.length).toFixed(2))
      : null;

  const rMults = closed
    .map((t) => t.netRMultiple ?? t.rMultiple)
    .filter((r): r is number => r !== null);
  const avgRMultiple =
    rMults.length > 0
      ? Number((rMults.reduce((a, b) => a + b, 0) / rMults.length).toFixed(2))
      : null;

  const roiPct =
    capitalDeployedInr > 0 && openMtmComplete
      ? Number(((netPnlInr / capitalDeployedInr) * 100).toFixed(2))
      : null;

  return {
    strategyTag,
    totalTrades: trades.length,
    openTrades: openList.length,
    closedTrades: closed.length,
    wins,
    losses,
    winRatePct:
      closed.length > 0 ? Number(((wins / closed.length) * 100).toFixed(1)) : null,
    capitalDeployedInr,
    closedCapitalInr,
    totalGrossPnlInr,
    totalChargesInr,
    netRealizedPnlInr,
    realizedPnlInr,
    unrealizedPnlInr,
    netPnlInr,
    roiPct,
    avgReturnPct,
    avgRMultiple,
    profitFactor: grossLoss > 0 ? Number((grossWin / grossLoss).toFixed(2)) : null,
    profitFactorIsInfinite: grossLoss === 0 && grossWin > 0,
    openMtmComplete,
  };
}

export async function listPaperPortfolioSummary(options?: {
  symbol?: string;
  fetchLive?: boolean;
}): Promise<PaperPortfolioSummary> {
  const file = loadPaperTradesFile();
  const symFilter = options?.symbol ? options.symbol.trim().toUpperCase() : '';
  const allTrades = [...file.trades].sort((a, b) =>
    b.createdAtUtc.localeCompare(a.createdAtUtc)
  );

  const openSymbols = Array.from(
    new Set(allTrades.filter((t) => t.status === 'OPEN').map((t) => t.symbol))
  );

  const liveMap = new Map<string, LiveStockQuote>();
  if (options?.fetchLive !== false && openSymbols.length > 0) {
    const batch = await fetchBatchLiveYahooQuotes(openSymbols, false);
    for (const [s, q] of Object.entries(batch)) {
      liveMap.set(s, q);
    }
  }

  const markTrade = (t: PaperTrade): PaperTradeMarked => {
    if (t.status === 'CLOSED') {
      return {
        ...t,
        currentPrice: t.exitPrice,
        currentPriceSource:
          t.exitPriceSource === 'LIVE_YAHOO'
            ? 'LIVE_YAHOO'
            : t.exitPriceSource === 'NSE_EOD'
              ? 'NSE_EOD'
              : t.exitPriceSource === 'MANUAL'
                ? 'MANUAL'
                : 'DATA NOT AVAILABLE',
        currentPriceIsLive: false,
        currentPriceIsMarketClosed: false,
        unrealizedPnlInr: null,
        unrealizedPnlPct: null,
      };
    }

    const liveQ = liveMap.get(t.symbol);
    const eodRow = nsePipeline.getStockDetail(t.symbol)?.summary ?? null;
    let currentPrice: number | null = null;
    let currentPriceSource: PaperTradeMarked['currentPriceSource'] = 'DATA NOT AVAILABLE';
    let currentPriceTimestamp: string | null = null;
    let currentPriceIsStale = false;
    let currentPriceIsLive = false;
    let currentPriceIsMarketClosed = false;

    const eodIsAtLeastAsRecentAsStaleLive = Boolean(
      liveQ?.isStale &&
        eodRow &&
        eodRow.closePrice > 0 &&
        isEodAtLeastAsRecentAsStaleQuote(liveQ.marketDateIst ?? null, eodRow.latestDate ?? null)
    );

    if (liveQ?.available && liveQ.livePrice !== null && !eodIsAtLeastAsRecentAsStaleLive) {
      currentPrice = liveQ.livePrice;
      currentPriceSource = 'LIVE_YAHOO';
      currentPriceTimestamp = liveQ.lastUpdated ?? (liveQ.marketTimeIst || null);
      currentPriceIsStale = Boolean(liveQ.isStale);
      currentPriceIsLive = Boolean(liveQ.isLive);
      currentPriceIsMarketClosed = Boolean(liveQ.isMarketClosed);
    } else if (eodRow && eodRow.closePrice > 0) {
      currentPrice = eodRow.closePrice;
      currentPriceSource = 'NSE_EOD';
      currentPriceTimestamp = eodRow.latestDate || null;
      currentPriceIsStale = false;
      currentPriceIsMarketClosed = true;
    }

    const unrealizedPnlInr =
      currentPrice !== null
        ? Number(((currentPrice - t.entryPrice) * t.quantity).toFixed(2))
        : null;
    const unrealizedPnlPct =
      currentPrice !== null && t.entryPrice > 0
        ? Number((((currentPrice - t.entryPrice) / t.entryPrice) * 100).toFixed(2))
        : null;

    return {
      ...t,
      currentPrice,
      currentPriceSource,
      currentPriceTimestamp,
      currentPriceIsStale,
      currentPriceIsLive,
      currentPriceIsMarketClosed,
      unrealizedPnlInr,
      unrealizedPnlPct,
    };
  };

  const markedAll = allTrades.map(markTrade);
  // Keep the response's trades and every aggregate on the same symbol scope.
  // Mark all open symbols above so ALL mode and per-symbol mode share identical pricing rules.
  const scopedTrades = symFilter ? markedAll.filter((t) => t.symbol === symFilter) : markedAll;
  const trades = scopedTrades;

  const openTrades = scopedTrades.filter((t) => t.status === 'OPEN');
  const closedTrades = scopedTrades.filter((t) => t.status === 'CLOSED');
  const openMtmComplete = isPaperTradeMtmComplete(openTrades);

  const totalGrossPnlInr = Number(
    closedTrades.reduce((acc, t) => acc + (t.grossPnlInr ?? t.realizedPnlInr ?? 0), 0).toFixed(2)
  );
  const totalChargesInr = Number(
    closedTrades.reduce((acc, t) => acc + (t.totalChargesInr ?? t.charges?.totalCharges ?? 0), 0).toFixed(2)
  );
  const netRealizedPnlInr = Number(
    closedTrades.reduce((acc, t) => acc + (t.netPnlInr ?? t.realizedPnlInr ?? 0), 0).toFixed(2)
  );

  const wins = closedTrades.filter((t) => (t.netPnlInr ?? t.realizedPnlInr ?? 0) > 0).length;
  const losses = closedTrades.filter((t) => (t.netPnlInr ?? t.realizedPnlInr ?? 0) <= 0).length;

  const totalRealizedPnlInr = netRealizedPnlInr;
  const totalUnrealizedPnlInr = Number(
    openTrades.reduce((acc, t) => acc + (t.unrealizedPnlInr ?? 0), 0).toFixed(2)
  );
  const netPnlInr = Number((totalRealizedPnlInr + totalUnrealizedPnlInr).toFixed(2));
  const openCapitalInr = Number(
    openTrades.reduce((acc, t) => acc + t.entryPrice * t.quantity, 0).toFixed(2)
  );
  const closedInvestedCapitalInr = Number(
    closedTrades.reduce((acc, t) => acc + t.entryPrice * t.quantity, 0).toFixed(2)
  );
  const totalInvestedCapitalInr = Number(
    (openCapitalInr + closedInvestedCapitalInr).toFixed(2)
  );

  const overallClosedStat = summarizeStrategyStats('ALL', scopedTrades);

  const winPcts = closedTrades
    .filter((t) => (t.netPnlInr ?? t.realizedPnlInr ?? 0) > 0 && (t.netPnlPct ?? t.realizedPnlPct) !== null)
    .map((t) => (t.netPnlPct ?? t.realizedPnlPct) as number);
  const lossPcts = closedTrades
    .filter((t) => (t.netPnlInr ?? t.realizedPnlInr ?? 0) <= 0 && (t.netPnlPct ?? t.realizedPnlPct) !== null)
    .map((t) => (t.netPnlPct ?? t.realizedPnlPct) as number);
  const avgWinPct =
    winPcts.length > 0
      ? Number((winPcts.reduce((a, b) => a + b, 0) / winPcts.length).toFixed(2))
      : null;
  const avgLossPct =
    lossPcts.length > 0
      ? Number((lossPcts.reduce((a, b) => a + b, 0) / lossPcts.length).toFixed(2))
      : null;

  const realizedRoiPct =
    closedInvestedCapitalInr > 0
      ? Number(((totalRealizedPnlInr / closedInvestedCapitalInr) * 100).toFixed(2))
      : null;
  const totalRoiPct =
    totalInvestedCapitalInr > 0 && openMtmComplete
      ? Number(((netPnlInr / totalInvestedCapitalInr) * 100).toFixed(2))
      : null;

  const stratMap = new Map<string, PaperTradeMarked[]>();
  for (const t of scopedTrades) {
    const tag = t.strategyTag || 'Manual';
    const arr = stratMap.get(tag) || [];
    arr.push(t);
    stratMap.set(tag, arr);
  }
  const byStrategy = Array.from(stratMap.entries())
    .map(([tag, list]) => summarizeStrategyStats(tag, list))
    .sort((a, b) => b.totalTrades - a.totalTrades);

  return {
    trades,
    stats: {
      totalTrades: scopedTrades.length,
      openCount: openTrades.length,
      closedCount: closedTrades.length,
      wins,
      losses,
      winRatePct: overallClosedStat.winRatePct,
      totalGrossPnlInr,
      totalChargesInr,
      netRealizedPnlInr,
      totalRealizedPnlInr,
      totalUnrealizedPnlInr,
      netPnlInr,
      avgReturnPct: overallClosedStat.avgReturnPct,
      avgWinPct,
      avgLossPct,
      avgRMultiple: overallClosedStat.avgRMultiple,
      profitFactor: overallClosedStat.profitFactor,
      profitFactorIsInfinite: overallClosedStat.profitFactorIsInfinite,
      openCapitalInr,
      closedInvestedCapitalInr,
      totalInvestedCapitalInr,
      realizedRoiPct,
      totalRoiPct,
      openMtmComplete,
    },
    byStrategy,
  };
}

function sanitizeSetupMetadata(raw: unknown): PaperTradeSetupMetadata | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const str = (v: unknown, max = 64): string | null =>
    typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null;
  const num = (v: unknown): number | null =>
    typeof v === 'number' && Number.isFinite(v) ? Number(v.toFixed(2)) : null;

  const sourceModule =
    r.sourceModule === 'NO_CHASE_WAVE_RADAR' || r.sourceModule === 'V8_SCREENER'
      ? r.sourceModule
      : 'OTHER';

  return {
    sourceModule,
    qualityTier: str(r.qualityTier),
    swingTier: str(r.swingTier),
    setupType: str(r.setupType, 80),
    buyZoneLow: num(r.buyZoneLow),
    buyZoneHigh: num(r.buyZoneHigh),
    maxChaseCap: num(r.maxChaseCap),
    isDoNotChase: typeof r.isDoNotChase === 'boolean' ? r.isDoNotChase : undefined,
    rewardRiskRatio: num(r.rewardRiskRatio),
    baseScore: num(r.baseScore),
    relativeStrengthNifty: num(r.relativeStrengthNifty),
    niftyRsStatus: str(r.niftyRsStatus, 32),
    niftyTrendStatus: str(r.niftyTrendStatus, 32),
    volumeDryUpStatus: str(r.volumeDryUpStatus, 32),
    recent5dAvgVolRatio: num(r.recent5dAvgVolRatio),
    consolidationRange5dPct: num(r.consolidationRange5dPct),
    deliveryCategory: str(r.deliveryCategory, 32),
  };
}

export async function createPaperBuyTrade(input: {
  symbol: string;
  quantity?: unknown;
  entryPrice?: unknown;
  stopLoss?: unknown;
  targetPrice?: unknown;
  strategyTag?: unknown;
  notes?: unknown;
  setupMetadata?: unknown;
  preferLive?: boolean;
}): Promise<{ trade: PaperTrade; portfolio: PaperPortfolioSummary }> {
  const sym = input.symbol.trim().toUpperCase();
  if (!sym) throw new Error('Symbol is required.');
  if (sym.length > 24) throw new Error('Paper-trade symbol must be at most 24 characters.');
  const detail = nsePipeline.getStockDetail(sym);

  const suppliedEntryPrice = resolveOptionalPositivePrice(input.entryPrice, 'Paper BUY entry price');
  const entryWasProvided = suppliedEntryPrice !== null;
  let entryPrice = suppliedEntryPrice ?? Number.NaN;
  let entryPriceSource: PaperTrade['entryPriceSource'] = 'MANUAL';

  let liveQuote: LiveStockQuote | null = null;
  if (entryWasProvided) {
    if (input.preferLive !== false) {
      liveQuote = await fetchLiveYahooQuote(sym, false);
      if (liveQuote.available && liveQuote.livePrice === entryPrice && !liveQuote.isStale) {
        entryPriceSource = 'LIVE_YAHOO';
      } else if (detail && detail.summary.closePrice === entryPrice) {
        entryPriceSource = 'NSE_EOD';
      }
    }
  } else {
    liveQuote = input.preferLive !== false ? await fetchLiveYahooQuote(sym, false) : null;
    const autoPrice = resolveAutoPaperTradePrice({
      quoteAvailable: Boolean(liveQuote?.available),
      quotePrice: liveQuote?.livePrice ?? null,
      quoteIsStale: Boolean(liveQuote?.isStale),
      quoteMarketDateIst: liveQuote?.marketDateIst ?? null,
      eodPrice: detail?.summary.closePrice ?? null,
      eodDate: detail?.summary.latestDate ?? null,
    });
    entryPrice = autoPrice.price;
    entryPriceSource = autoPrice.source;
  }

  const suppliedStopLoss = resolveOptionalPositivePrice(input.stopLoss, 'Paper BUY stop-loss');
  const stopLoss =
    suppliedStopLoss ?? detail?.summary.suggestedStopLoss ?? Number((entryPrice * 0.92).toFixed(2));

  const suppliedTargetPrice = resolveOptionalPositivePrice(input.targetPrice, 'Paper BUY target');
  const targetPrice = suppliedTargetPrice ?? Number((entryPrice * 1.16).toFixed(2));
  const validatedLevels = validatePaperBuyRiskLevels(entryPrice, stopLoss, targetPrice);
  const rr = (validatedLevels.targetPrice - entryPrice) / (entryPrice - validatedLevels.stopLoss);
  if (rr + 1e-9 < 2.0) {
    throw new Error(
      `Paper BUY blocked: R:R (${rr.toFixed(2)}:1) is below the mandatory 1:2 minimum.`
    );
  }

  const normalizedSector =
    typeof detail?.summary.providerSector === 'string' && detail.summary.providerSector.trim()
      ? detail.summary.providerSector.trim().slice(0, 60)
      : 'Unclassified';
  const nowUtc = new Date().toISOString();
  const trade: PaperTrade = {
    id: crypto.randomUUID(),
    symbol: sym,
    sector: normalizedSector,
    strategyTag:
      typeof input.strategyTag === 'string' && input.strategyTag.trim()
        ? input.strategyTag.trim().slice(0, 50)
        : 'v3 Bot',
    status: 'OPEN',
    quantity: 1,
    entryDate: toIstDateIso(),
    entryPrice,
    entryPriceSource,
    stopLoss,
    targetPrice,
    exitDate: null,
    exitPrice: null,
    exitPriceSource: null,
    realizedPnlInr: null,
    realizedPnlPct: null,
    rMultiple: null,
    notes: typeof input.notes === 'string' ? input.notes.trim().slice(0, 300) : '',
    setupMetadata: sanitizeSetupMetadata(input.setupMetadata),
    createdAtUtc: nowUtc,
    closedAtUtc: null,
  };

  const allocatedTrade = await withWriteLock(async () => {
    const file = loadPaperTradesFile(true);
    const openTrades = file.trades.filter((t) => t.status === 'OPEN');

    if (openTrades.some((t) => t.symbol.trim().toUpperCase() === sym)) {
      throw new Error(`Duplicate Paper BUY blocked: ${sym} already has an OPEN position.`);
    }

    const sectorKey = normalizedSector.trim().toUpperCase();
    if (sectorKey && sectorKey !== 'UNCLASSIFIED' && sectorKey !== 'UNKNOWN') {
      const openSameSector = openTrades.filter(
        (t) => (t.sector || '').trim().toUpperCase() === sectorKey
      ).length;
      if (openSameSector >= PAPER_TRADING_MAX_POSITIONS_PER_SECTOR) {
        throw new Error(
          `Sector concentration limit reached: maximum ${PAPER_TRADING_MAX_POSITIONS_PER_SECTOR} open positions allowed in ${normalizedSector}.`
        );
      }
    }

    if (
      liveQuote &&
      liveQuote.available &&
      !liveQuote.isStale &&
      typeof liveQuote.livePrice === 'number' &&
      Number.isFinite(liveQuote.livePrice) &&
      liveQuote.livePrice > 0
    ) {
      const livePrice = liveQuote.livePrice;
      if (livePrice <= validatedLevels.stopLoss) {
        throw new Error(
          `Paper BUY blocked: fresh live price ₹${livePrice.toFixed(2)} has breached stop-loss ₹${validatedLevels.stopLoss.toFixed(2)}.`
        );
      }
      if (livePrice >= validatedLevels.targetPrice) {
        throw new Error(
          `Paper BUY blocked: fresh live price ₹${livePrice.toFixed(2)} is already at or above target ₹${validatedLevels.targetPrice.toFixed(2)}.`
        );
      }
      const liveRr = (validatedLevels.targetPrice - livePrice) / (livePrice - validatedLevels.stopLoss);
      if (liveRr + 1e-9 < 2.0) {
        throw new Error(
          `Paper BUY blocked: live R:R (${liveRr.toFixed(2)}:1 at ₹${livePrice.toFixed(2)}) is below the mandatory 1:2 minimum.`
        );
      }
    }

    const allocation = resolvePaperBuyAllocation(entryPrice, input.quantity, file.trades);
    const nextTrade: PaperTrade = {
      ...trade,
      quantity: allocation.quantity,
      stopLoss: validatedLevels.stopLoss,
      targetPrice: validatedLevels.targetPrice,
    };
    const nextTrades = [nextTrade, ...file.trades];
    atomicWriteJson(paperTradesPath(), {
      updatedAtUtc: nowUtc,
      trades: nextTrades,
      deletedIds: file.deletedIds || [],
    });
    return nextTrade;
  });

  const portfolio = await listPaperPortfolioSummary({ fetchLive: true });
  return { trade: allocatedTrade, portfolio };
}

export async function closePaperSellTrade(
  id: string,
  input?: { exitPrice?: unknown; notes?: unknown }
): Promise<{ trade: PaperTrade; portfolio: PaperPortfolioSummary }> {
  const fileSnapshot = loadPaperTradesFile(false);
  const cur = fileSnapshot.trades.find((t) => t.id === id);
  if (!cur) throw new Error(`Paper trade ${id} not found.`);
  if (cur.status === 'CLOSED') {
    throw new Error(`Paper trade ${cur.symbol} is already closed.`);
  }

  const suppliedExitPrice = resolveOptionalPositivePrice(input?.exitPrice, 'Paper SELL exit price');
  const exitWasProvided = suppliedExitPrice !== null;
  let exitPrice = suppliedExitPrice ?? Number.NaN;
  let exitPriceSource: PaperTrade['exitPriceSource'] = 'MANUAL';

  if (!exitWasProvided) {
    const liveQ = await fetchLiveYahooQuote(cur.symbol, true);
    const eodDetail = nsePipeline.getStockDetail(cur.symbol)?.summary;
    const autoPrice = resolveAutoPaperTradePrice({
      quoteAvailable: Boolean(liveQ.available),
      quotePrice: liveQ.livePrice ?? null,
      quoteIsStale: Boolean(liveQ.isStale),
      quoteMarketDateIst: liveQ.marketDateIst ?? null,
      eodPrice: eodDetail?.closePrice ?? null,
      eodDate: eodDetail?.latestDate ?? null,
    });
    exitPrice = autoPrice.price;
    exitPriceSource = autoPrice.source;
  }

  const updated = await withWriteLock(async () => {
    const file = loadPaperTradesFile(true);
    const idx = file.trades.findIndex((t) => t.id === id);
    if (idx < 0) throw new Error(`Paper trade ${id} not found.`);
    const latest = file.trades[idx];
    if (latest.status === 'CLOSED') {
      throw new Error(`Paper trade ${latest.symbol} is already closed.`);
    }

    const realizedMetrics = calculatePaperTradeRealizedMetrics(
      latest.entryPrice,
      latest.quantity,
      exitPrice,
      latest.stopLoss
    );

    const nowUtc = new Date().toISOString();
    const extraNote =
      typeof input?.notes === 'string' && input.notes.trim() ? input.notes.trim().slice(0, 300) : '';

    const closedTrade: PaperTrade = {
      ...latest,
      status: 'CLOSED',
      exitDate: toIstDateIso(),
      exitPrice,
      exitPriceSource,
      grossPnlInr: realizedMetrics.grossPnlInr,
      grossPnlPct: realizedMetrics.grossPnlPct,
      totalChargesInr: realizedMetrics.totalChargesInr,
      charges: realizedMetrics.charges,
      netPnlInr: realizedMetrics.netPnlInr,
      netPnlPct: realizedMetrics.netPnlPct,
      grossRMultiple: realizedMetrics.grossRMultiple,
      netRMultiple: realizedMetrics.netRMultiple,
      realizedPnlInr: realizedMetrics.realizedPnlInr,
      realizedPnlPct: realizedMetrics.realizedPnlPct,
      rMultiple: realizedMetrics.rMultiple,
      notes: (extraNote
        ? latest.notes
          ? `${latest.notes} | Exit: ${extraNote}`
          : `Exit: ${extraNote}`
        : latest.notes).slice(0, 600),
      closedAtUtc: nowUtc,
    };

    file.trades[idx] = closedTrade;
    atomicWriteJson(paperTradesPath(), {
      updatedAtUtc: nowUtc,
      trades: file.trades,
      deletedIds: file.deletedIds || [],
    });
    return closedTrade;
  });

  const portfolio = await listPaperPortfolioSummary({ fetchLive: true });
  return { trade: updated, portfolio };
}

export async function deletePaperTrade(id: string): Promise<PaperPortfolioSummary> {
  await withWriteLock(async () => {
    const file = loadPaperTradesFile(true);
    const next = file.trades.filter((t) => t.id !== id);
    if (next.length === file.trades.length) {
      throw new Error(`Paper trade ${id} not found.`);
    }
    const deletedSet = new Set(file.deletedIds || []);
    deletedSet.add(id);
    atomicWriteJson(paperTradesPath(), {
      updatedAtUtc: new Date().toISOString(),
      trades: next,
      deletedIds: Array.from(deletedSet),
    });
  });
  return listPaperPortfolioSummary({ fetchLive: true });
}

export function sanitizeIncomingPaperTrade(raw: unknown): PaperTrade | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Partial<PaperTrade>;
  const id = typeof r.id === 'string' ? r.id.trim() : '';
  const symbol = typeof r.symbol === 'string' ? r.symbol.trim().toUpperCase() : '';
  const entryPrice = r.entryPrice;
  const quantity = normalizeIncomingPaperTradeQuantity(r.quantity);
  const status = r.status === 'OPEN' || r.status === 'CLOSED' ? r.status : null;
  const entryPriceSource =
    r.entryPriceSource === 'MANUAL' || r.entryPriceSource === 'LIVE_YAHOO' || r.entryPriceSource === 'NSE_EOD'
      ? r.entryPriceSource
      : null;
  const strategyTag = typeof r.strategyTag === 'string' ? r.strategyTag.trim() : '';

  const isValidIsoDate = (value: unknown): value is string => {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const parsed = new Date(value + 'T00:00:00.000Z');
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  };
  const isValidIsoTimestamp = (value: unknown): value is string => {
    if (typeof value !== 'string') return false;
    const match = value.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?Z$/);
    if (!match || !isValidIsoDate(match[1])) return false;
    const parsed = Date.parse(value);
    if (!Number.isFinite(parsed)) return false;
    const normalizedFraction = (match[5] ?? '').padEnd(3, '0');
    const expected = match[1] + 'T' + match[2] + ':' + match[3] + ':' + match[4] + '.' + normalizedFraction + 'Z';
    return new Date(parsed).toISOString() === expected;
  };

  if (
    !id ||
    !symbol ||
    !status ||
    typeof entryPrice !== 'number' ||
    !Number.isFinite(entryPrice) ||
    entryPrice <= 0 ||
    quantity === null ||
    !entryPriceSource ||
    !strategyTag ||
    strategyTag.length > 50 ||
    !isValidIsoDate(r.entryDate) ||
    !isValidIsoTimestamp(r.createdAtUtc)
  ) {
    return null;
  }

  const normalizedEntryPrice = Number(entryPrice.toFixed(2));
  const normalizeNullablePositivePrice = (value: unknown): number | null | undefined => {
    if (value === null || value === undefined) return null;
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return undefined;
    return Number(value.toFixed(2));
  };
  const normalizedStopLoss = normalizeNullablePositivePrice(r.stopLoss);
  const normalizedTargetPrice = normalizeNullablePositivePrice(r.targetPrice);
  if (normalizedStopLoss === undefined || normalizedTargetPrice === undefined) return null;
  if (normalizedStopLoss !== null && normalizedStopLoss >= normalizedEntryPrice) return null;
  if (normalizedTargetPrice !== null && normalizedTargetPrice <= normalizedEntryPrice) return null;

  let normalizedExitPrice: number | null = null;
  let exitPriceSource: PaperTrade['exitPriceSource'] = null;
  let exitDate: string | null = null;
  let closedAtUtc: string | null = null;
  if (status === 'CLOSED') {
    if (
      typeof r.exitPrice !== 'number' ||
      !Number.isFinite(r.exitPrice) ||
      r.exitPrice <= 0 ||
      (r.exitPriceSource !== 'MANUAL' && r.exitPriceSource !== 'LIVE_YAHOO' && r.exitPriceSource !== 'NSE_EOD') ||
      !isValidIsoDate(r.exitDate) ||
      !isValidIsoTimestamp(r.closedAtUtc)
    ) {
      return null;
    }
    if (r.exitDate < r.entryDate || Date.parse(r.closedAtUtc) < Date.parse(r.createdAtUtc)) return null;
    normalizedExitPrice = Number(r.exitPrice.toFixed(2));
    exitPriceSource = r.exitPriceSource;
    exitDate = r.exitDate;
    closedAtUtc = r.closedAtUtc;
  }

  const realizedMetrics =
    status === 'CLOSED' && normalizedExitPrice !== null
      ? calculatePaperTradeRealizedMetrics(normalizedEntryPrice, quantity, normalizedExitPrice, normalizedStopLoss)
      : null;

  return {
    id: id.slice(0, 80),
    symbol: symbol.slice(0, 24),
    sector: typeof r.sector === 'string' && r.sector.trim() ? r.sector.trim().slice(0, 60) : 'Unclassified',
    strategyTag,
    status,
    quantity,
    entryDate: r.entryDate,
    entryPrice: normalizedEntryPrice,
    entryPriceSource,
    stopLoss: normalizedStopLoss,
    targetPrice: normalizedTargetPrice,
    exitDate,
    exitPrice: normalizedExitPrice,
    exitPriceSource,
    grossPnlInr: realizedMetrics?.grossPnlInr ?? null,
    grossPnlPct: realizedMetrics?.grossPnlPct ?? null,
    totalChargesInr: realizedMetrics?.totalChargesInr ?? null,
    charges: realizedMetrics?.charges ?? null,
    netPnlInr: realizedMetrics?.netPnlInr ?? null,
    netPnlPct: realizedMetrics?.netPnlPct ?? null,
    grossRMultiple: realizedMetrics?.grossRMultiple ?? null,
    netRMultiple: realizedMetrics?.netRMultiple ?? null,
    realizedPnlInr: realizedMetrics?.realizedPnlInr ?? null,
    realizedPnlPct: realizedMetrics?.realizedPnlPct ?? null,
    rMultiple: realizedMetrics?.rMultiple ?? null,
    notes: typeof r.notes === 'string' ? r.notes.slice(0, 600) : '',
    setupMetadata: sanitizeSetupMetadata(r.setupMetadata),
    createdAtUtc: r.createdAtUtc,
    closedAtUtc,
  };
}
export async function syncPaperTrades(options: {
  clientTrades?: unknown[];
  deletedIds?: unknown[];
  fetchLive?: boolean;
}): Promise<{ restoredCount: number; portfolio: PaperPortfolioSummary }> {
  const restoredCount = await withWriteLock(async () => {
    const file = loadPaperTradesFile(true);
    const serverDeleted = new Set(file.deletedIds || []);
    const clientDeleted = new Set(
      Array.isArray(options.deletedIds)
        ? options.deletedIds.filter((x): x is string => typeof x === 'string')
        : []
    );

    const byId = new Map<string, PaperTrade>();
    for (const st of file.trades) {
      if (!clientDeleted.has(st.id)) {
        byId.set(st.id, st);
      }
    }

    let restored = 0;
    let changed =
      (clientDeleted.size > 0 && byId.size !== file.trades.length) ||
      Array.from(clientDeleted).some((id) => !serverDeleted.has(id));

    if (Array.isArray(options.clientTrades)) {
      for (const raw of options.clientTrades) {
        const ct = sanitizeIncomingPaperTrade(raw);
        if (!ct) continue;
        if (serverDeleted.has(ct.id) || clientDeleted.has(ct.id)) continue;

        const existing = byId.get(ct.id);
        if (!existing) {
          // Restore may recover client-only trades, but must not bypass server-side open allocation caps.
          validateOpenPaperTradeRestoreAllocation(ct, Array.from(byId.values()));
          byId.set(ct.id, ct);
          restored += 1;
          changed = true;
        } else if (existing.status === 'OPEN' && ct.status === 'CLOSED') {
          // Recover a client-recorded SELL only when immutable server entry basis still matches.
          const recoveredClosedTrade = mergeClientClosedPaperTrade(existing, ct);
          if (recoveredClosedTrade) {
            byId.set(ct.id, recoveredClosedTrade);
            changed = true;
          }
        }
      }
    }

    if (changed) {
      const mergedDeleted = Array.from(new Set([...serverDeleted, ...clientDeleted]));
      const mergedTrades = Array.from(byId.values()).sort((a, b) =>
        b.createdAtUtc.localeCompare(a.createdAtUtc)
      );
      atomicWriteJson(paperTradesPath(), {
        updatedAtUtc: new Date().toISOString(),
        trades: mergedTrades,
        deletedIds: mergedDeleted,
      });
    }

    return restored;
  });

  const portfolio = await listPaperPortfolioSummary({ fetchLive: options.fetchLive !== false });
  return { restoredCount, portfolio };
}
