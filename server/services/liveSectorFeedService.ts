import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NSEClient } from 'nse-bse-api';
import type {
  LiveSectorIndexItem,
  LiveSectorRotationResponse,
  LiveStockQuote,
  ScreenerRow,
  SectorSentimentItem,
} from '../../src/types/trading.ts';
import { mapSectorToNseIndex } from '../sectorRotationAnalytics.ts';
import { fetchBatchLiveYahooQuotes } from '../paperTradeStore.ts';
import { defaultIndianStockDataService } from './indianStockDataService.ts';
import {
  radarQuoteTime,
  getIndianMarketSessionInfo,
} from '../../src/utils/swingRadarLivePace.ts';
import { DEFAULT_MAX_QUOTE_AGE_MINUTES, extractQuoteTimestamp, getLastNseTradingSessionDate } from '../../src/utils/quoteFreshness.ts';
import { sectorConstituentObservation, type SectorVolumeHistory } from './sectorConstituentQuote.ts';

let sharedNseIndicesClient: NSEClient | null = null;
function getNseIndicesClient(): NSEClient {
  if (!sharedNseIndicesClient) {
    const cookieDir = path.join(os.tmpdir(), 'nse-bse-api-cache');
    fs.mkdirSync(cookieDir, { recursive: true });
    sharedNseIndicesClient = new NSEClient(cookieDir, {
      server: true,
      timeout: 7000,
    });
  }
  return sharedNseIndicesClient;
}

const YAHOO_INDEX_TARGETS: Array<{ sector: string; indexName: string; yahooSymbol: string }> = [
  { sector: 'Financial Services', indexName: 'NIFTY BANK', yahooSymbol: '^NSEBANK' },
  { sector: 'Financial Services (NBFC)', indexName: 'NIFTY FINANCIAL SERVICES', yahooSymbol: '^CNXFIN' },
  { sector: 'Technology', indexName: 'NIFTY IT', yahooSymbol: '^CNXIT' },
  { sector: 'Healthcare', indexName: 'NIFTY PHARMA', yahooSymbol: '^CNXPHARMA' },
  { sector: 'Auto', indexName: 'NIFTY AUTO', yahooSymbol: '^CNXAUTO' },
  { sector: 'Metals & Mining', indexName: 'NIFTY METAL', yahooSymbol: '^CNXMETAL' },
  { sector: 'Consumer Defensive', indexName: 'NIFTY FMCG', yahooSymbol: '^CNXFMCG' },
  { sector: 'Real Estate', indexName: 'NIFTY REALTY', yahooSymbol: '^CNXREALTY' },
  { sector: 'Energy', indexName: 'NIFTY ENERGY', yahooSymbol: '^CNXENERGY' },
  { sector: 'Industrials', indexName: 'NIFTY INFRA', yahooSymbol: '^CNXINFRA' },
  { sector: 'Media', indexName: 'NIFTY MEDIA', yahooSymbol: '^CNXMEDIA' },
  { sector: 'Consumer Cyclical', indexName: 'NIFTY CONSUMER DURABLES', yahooSymbol: 'NIFTY_CONSR_DURBL.NS' },
  { sector: 'Basic Materials', indexName: 'NIFTY COMMODITIES', yahooSymbol: '^CNXCMDT' },
];

const CACHE_OPEN_TTL_MS = 90 * 1000;
const CACHE_CLOSED_TTL_MS = 15 * 60 * 1000;

let liveSectorCache: { key: string; fetchedAtMs: number; data: LiveSectorRotationResponse } | null = null;
let liveSectorInFlight: { key: string; request: Promise<LiveSectorRotationResponse> } | null = null;

function sectorSessionKey(now: Date): string {
  const session = getIndianMarketSessionInfo(now);
  return [session.sessionDateIst, session.sessionWindow, session.isPostMarket].join('/');
}

export function getCachedLiveSectorRotationSnapshot(now = new Date()): LiveSectorRotationResponse | null {
  const session = getIndianMarketSessionInfo(now);
  const ttl = session.isOpen || session.isPreMarket ? CACHE_OPEN_TTL_MS : CACHE_CLOSED_TTL_MS;
  const age = liveSectorCache ? now.getTime() - liveSectorCache.fetchedAtMs : -1;
  return liveSectorCache?.key === sectorSessionKey(now) && age >= 0 && age < ttl ? liveSectorCache.data : null;
}

interface RawNseIndexRow {
  index?: string;
  indexSymbol?: string;
  timestamp?: string;
  lastUpdateTime?: string;
  last?: number | string;
  previousClose?: number | string;
  percentChange?: number | string;
  open?: number | string;
  high?: number | string;
  low?: number | string;
}

function toFinite(val: unknown): number | null {
  if (typeof val === 'number') return Number.isFinite(val) ? val : null;
  if (typeof val === 'string') {
    const cleaned = val.replace(/,/g, '').trim();
    if (!cleaned) return null;
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

interface IndexSnapshot {
  lastPrice: number;
  prevClose: number | null;
  changePct: number | null;
  openPrice: number | null;
  highPrice: number | null;
  lowPrice: number | null;
  marketDateIst: string;
}

function indexSessionDate(timestamp: string | number | undefined, now: Date): string | null {
  const parsed = extractQuoteTimestamp({ lastUpdated: timestamp });
  if (!parsed.hasTimeComponent || parsed.timestampMs === null || !Number.isFinite(parsed.timestampMs) ||
      parsed.timestampMs > now.getTime()) return null;
  const current = getIndianMarketSessionInfo(now);
  const observed = getIndianMarketSessionInfo(new Date(parsed.timestampMs));
  if (current.isOpen || current.isPreMarket) {
    const age = now.getTime() - parsed.timestampMs;
    return observed.sessionDateIst === current.sessionDateIst && observed.sessionWindow === current.sessionWindow &&
      age <= DEFAULT_MAX_QUOTE_AGE_MINUTES * 60000 ? observed.sessionDateIst : null;
  }
  const expected = current.isPostMarket && !current.isWeekend && !current.isHoliday
    ? current.sessionDateIst : getLastNseTradingSessionDate(current.sessionDateIst);
  return observed.sessionDateIst === expected && observed.timeIst >= '15:30' ? expected : null;
}

function preferNseIndex(nse: IndexSnapshot | undefined, yahoo: IndexSnapshot | null | undefined) {
  if (!nse || (nse.changePct === null && yahoo && yahoo.changePct !== null)) return yahoo;
  return nse;
}

async function fetchNseIndicesMap(now: Date): Promise<Map<string, IndexSnapshot>> {
  const out = new Map<string, IndexSnapshot>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const raw = await Promise.race([
      getNseIndicesClient().listIndices(),
      new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 6500); }),
    ]);
    const list: RawNseIndexRow[] = Array.isArray(raw) ? raw : Array.isArray(raw?.data) ? raw.data : [];
    for (const row of list) {
      if (!row) continue;
      const name = String(row.index || row.indexSymbol || '').trim().toUpperCase();
      const lastPrice = toFinite(row.last);
      const marketDateIst = indexSessionDate(row.timestamp ?? row.lastUpdateTime ?? raw.timestamp, now);
      if (!name || lastPrice === null || lastPrice <= 0 || !marketDateIst) continue;
      const prevClose = toFinite(row.previousClose);
      const changePct = toFinite(row.percentChange) ?? (prevClose !== null && prevClose > 0
        ? Number(((lastPrice / prevClose - 1) * 100).toFixed(2)) : null);
      out.set(name, { marketDateIst, lastPrice, prevClose, changePct, openPrice: toFinite(row.open),
        highPrice: toFinite(row.high), lowPrice: toFinite(row.low) });
    }
  } catch {
    // Missing or unusable NSE indices fall back to independently dated Yahoo quotes.
  } finally {
    clearTimeout(timer);
  }
  return out;
}

async function fetchYahooIndexSnapshot(yahooSymbol: string, now: Date): Promise<IndexSnapshot | null> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooSymbol)}?interval=5m&range=1d`;
      const res = await fetch(url, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
          Accept: 'application/json',
        },
        signal: controller.signal,
      });
      if (!res.ok) return null;
      const json = (await res.json()) as {
        chart?: {
          result?: Array<{
            meta?: {
              symbol?: string;
              regularMarketPrice?: number;
              chartPreviousClose?: number;
              previousClose?: number;
              regularMarketDayHigh?: number;
              regularMarketDayLow?: number;
              regularMarketOpen?: number;
              regularMarketTime?: number;
            };
          }>;
        };
      };
      const meta = json?.chart?.result?.[0]?.meta;
      if (!meta || (meta.symbol && meta.symbol !== yahooSymbol) || typeof meta.regularMarketPrice !== 'number' ||
          !Number.isFinite(meta.regularMarketPrice) || meta.regularMarketPrice <= 0) {
        return null;
      }
      const lastPrice = Number(meta.regularMarketPrice.toFixed(2));
      const prevCloseRaw = meta.chartPreviousClose ?? meta.previousClose ?? null;
      const prevClose =
        typeof prevCloseRaw === 'number' && Number.isFinite(prevCloseRaw) && prevCloseRaw > 0
          ? Number(prevCloseRaw.toFixed(2))
          : null;
      const changePct =
        prevClose !== null && prevClose > 0
          ? Number((((lastPrice - prevClose) / prevClose) * 100).toFixed(2))
          : null;
      const marketDateIst = indexSessionDate(meta.regularMarketTime, now);
      if (!marketDateIst) return null;

      return {
        lastPrice,
        prevClose,
        changePct,
        openPrice: typeof meta.regularMarketOpen === 'number' ? Number(meta.regularMarketOpen.toFixed(2)) : null,
        highPrice: typeof meta.regularMarketDayHigh === 'number' ? Number(meta.regularMarketDayHigh.toFixed(2)) : null,
        lowPrice: typeof meta.regularMarketDayLow === 'number' ? Number(meta.regularMarketDayLow.toFixed(2)) : null,
        marketDateIst,
      };
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return null;
  }
}

/**
 * Damps single-heavyweight stock distortion in sectoral indices (e.g. Reliance in Energy, HDFC Bank in Bank Nifty).
 * When market-cap weighted index change and equal-weighted constituent average diverge by >= divergenceThreshold (default 1.0%),
 * blends 40% market-cap index with 60% equal-weighted universe average.
 */
export function computeDampedSectorChange(
  indexChg: number | null,
  universeLiveAvgChangePct: number | null,
  divergenceThreshold = 1.0
): { primaryChange: number | null; heavyweightDivergenceDamped: boolean } {
  if (indexChg === null) {
    return { primaryChange: universeLiveAvgChangePct, heavyweightDivergenceDamped: false };
  }
  if (universeLiveAvgChangePct === null) {
    return { primaryChange: indexChg, heavyweightDivergenceDamped: false };
  }
  const divergence = Math.abs(indexChg - universeLiveAvgChangePct);
  if (divergence >= divergenceThreshold) {
    const blended = Number((0.4 * indexChg + 0.6 * universeLiveAvgChangePct).toFixed(2));
    return { primaryChange: blended, heavyweightDivergenceDamped: true };
  }
  return { primaryChange: indexChg, heavyweightDivergenceDamped: false };
}

export async function getLiveSectorRotationDashboard(params: {
  volumeHistory: SectorVolumeHistory;
  sectorSentiment: ReadonlyArray<SectorSentimentItem>;
  screenerRows: ReadonlyArray<ScreenerRow>;
  forceRefresh?: boolean;
  nowOverride?: Date;
}): Promise<LiveSectorRotationResponse> {
  const now = params.nowOverride ?? new Date();
  const session = getIndianMarketSessionInfo(now);
  const key = sectorSessionKey(now);
  if (!params.forceRefresh) {
    const cached = getCachedLiveSectorRotationSnapshot(now);
    if (cached) return cached;
  }
  if (liveSectorInFlight?.key === key) return liveSectorInFlight.request;

  const run = async (): Promise<LiveSectorRotationResponse> => {
    const [nseIndicesMap, niftyYahooFallback] = await Promise.all([
      fetchNseIndicesMap(now),
      fetchYahooIndexSnapshot('^NSEI', now),
    ]);

    const nseNifty = nseIndicesMap.get('NIFTY 50');
    const nifty = preferNseIndex(nseNifty, niftyYahooFallback);
    const niftyLast = nifty?.lastPrice ?? null;
    const niftyChg = nifty?.changePct ?? null;
    const niftySource = !nifty ? 'UNAVAILABLE' : nifty === nseNifty ? 'NSE_ALL_INDICES' : 'YAHOO_INDEX';

    // Select top liquid stocks per sector (up to 48 total symbols for safe, fast batch live quote lookup)
    const rowsBySector = new Map<string, ScreenerRow[]>();
    for (const r of params.screenerRows) {
      const sec = (r.providerSector || '').trim();
      if (!sec || !r.liquidityPass || r.isT2tSeries) continue;
      const arr = rowsBySector.get(sec);
      if (arr) arr.push(r);
      else rowsBySector.set(sec, [r]);
    }

    const sectorStocksTarget = new Map<string, ScreenerRow[]>();
    const sampledSymbols: string[] = [];
    const seenSym = new Set<string>();
    const maxSectorsToSample = params.sectorSentiment.slice(0, 14);

    for (const secItem of maxSectorsToSample) {
      const pool = (rowsBySector.get(secItem.sector) ?? [])
        .slice()
        .sort((a, b) => (b.avgTurnover20DCr ?? 0) - (a.avgTurnover20DCr ?? 0))
        .slice(0, 3);
      sectorStocksTarget.set(secItem.sector, pool);
      for (const r of pool) {
        const s = r.symbol.trim().toUpperCase();
        if (!seenSym.has(s) && sampledSymbols.length < 48) {
          seenSym.add(s);
          sampledSymbols.push(s);
        }
      }
    }

    // Fetch batch live quotes for sampled sector bellwethers + missing sectoral index proxies in parallel
    const neededYahooIndices = new Map<string, string>();
    for (const secItem of maxSectorsToSample) {
      const mapping = mapSectorToNseIndex(secItem.sector);
      if (mapping && nseIndicesMap.get(mapping.indexName.toUpperCase())?.changePct == null) {
        neededYahooIndices.set(mapping.indexName, mapping.yahooSymbol);
      }
    }
    for (const y of YAHOO_INDEX_TARGETS) {
      if (nseIndicesMap.get(y.indexName.toUpperCase())?.changePct == null && !neededYahooIndices.has(y.indexName)) {
        neededYahooIndices.set(y.indexName, y.yahooSymbol);
      }
    }

    const [batchQuotes, yahooIndicesEntries] = await Promise.all([
      sampledSymbols.length > 0
        ? fetchBatchLiveYahooQuotes(sampledSymbols, Boolean(params.forceRefresh))
        : Promise.resolve({} as Record<string, LiveStockQuote>),
      Promise.all(
        Array.from(neededYahooIndices.entries()).map(async ([idxName, ySym]) => {
          const snap = await fetchYahooIndexSnapshot(ySym, now);
          return [idxName.toUpperCase(), snap] as const;
        })
      ),
    ]);

    // During Pre-Market (09:00-09:15 IST), also check NSE pre-open IEP on top 10 sector bellwethers
    if (session.sessionWindow === 'PRE_MARKET' && sampledSymbols.length > 0) {
      const preOpenTop = sampledSymbols.slice(0, 10);
      await Promise.allSettled(
        preOpenTop.map(async (sym) => {
          const res = await defaultIndianStockDataService.getLiveQuote(sym, {
            forceRefresh: Boolean(params.forceRefresh),
          });
          if (res.ok && res.data) {
            const iep = res.data.preOpenIep ?? null;
            const data = res.data;
            if (data.exchange === 'NSE' && data.symbol === sym && iep !== null && iep > 0) {
              const indication: LiveStockQuote = {
                available: true,
                symbol: sym,
                tickerUsed: sym + '.NS',
                livePrice: iep,
                prevClose: data.previousClose,
                dayHigh: null,
                dayLow: null,
                note: 'NSE pre-open indicative equilibrium price',
                changePct: data.preOpenChangePct ?? (data.previousClose && data.previousClose > 0
                  ? Number(((iep / data.previousClose - 1) * 100).toFixed(2)) : null),
                marketState: data.marketState ?? '', isStale: data.isStale,
                marketDateIst: data.quoteDateIst, marketTimestampSec: null,
                lastUpdated: data.lastUpdated ?? data.timestamp, marketTimeIst: '',
                source: data.source, volume: null,
              };
              if (radarQuoteTime(indication, sym, now)) batchQuotes[sym] = indication;
            }
          }
        })
      );
    }

    const yahooIdxMap = new Map(yahooIndicesEntries);
    let lastMarketDateIst: string | null = nifty?.marketDateIst ?? null;

    const sessions = params.volumeHistory.getTradingSessionDates();
    const items: LiveSectorIndexItem[] = [];
    for (const secItem of params.sectorSentiment) {
      const mapping = mapSectorToNseIndex(secItem.sector);
      const idxKey = (mapping?.indexName || secItem.mappedIndexName || secItem.sector).toUpperCase();
      const nseIdx = nseIndicesMap.get(idxKey);
      const yIdx = yahooIdxMap.get(idxKey);

      const index = preferNseIndex(nseIdx, yIdx);
      const indexLast = index?.lastPrice ?? null;
      const indexChg = index?.changePct ?? null;
      lastMarketDateIst ??= index?.marketDateIst ?? null;

      const pool = sectorStocksTarget.get(secItem.sector) ?? [];
      let chgSum = 0;
      let chgCount = 0;
      let adv = 0;
      let dec = 0;
      let paceSum = 0;
      let paceCount = 0;
      const movers: LiveSectorIndexItem['topLiveMovers'] = [];

      for (const stockRow of pool) {
        const q = batchQuotes[stockRow.symbol.trim().toUpperCase()];
        const observation = sectorConstituentObservation(stockRow, q, now, sessions, params.volumeHistory);
        if (!observation) continue;
        lastMarketDateIst ??= observation.date;
        const chg = observation.changePct;
        if (chg !== null) {
          chgSum += chg;
          chgCount += 1;
          if (chg > 0.1) adv += 1;
          else if (chg < -0.1) dec += 1;
        }
        if (observation.paceRvol !== null) {
          paceSum += observation.paceRvol;
          paceCount += 1;
        }
        if (chg !== null) {
          movers.push({
            symbol: stockRow.symbol,
            livePrice: observation.livePrice,
            changePct: chg,
            paceRvol: observation.paceRvol,
          });
        }
      }

      movers.sort((a, b) => Math.abs(b.changePct) - Math.abs(a.changePct));
      const universeLiveAvgChangePct =
        chgCount > 0 ? Number((chgSum / chgCount).toFixed(2)) : null;
      const universeAvgPaceRvol =
        paceCount > 0 ? Number((paceSum / paceCount).toFixed(2)) : null;

      const { primaryChange, heavyweightDivergenceDamped } = computeDampedSectorChange(
        indexChg,
        universeLiveAvgChangePct,
        1.0
      );
      const relativeToNiftyPct =
        primaryChange !== null && niftyChg !== null
          ? Number((primaryChange - niftyChg).toFixed(2))
          : null;

      const indexSource: LiveSectorIndexItem['source'] = !index
        ? 'UNAVAILABLE' : index === nseIdx ? 'NSE_ALL_INDICES' : 'YAHOO_SECTOR_INDEX';
      const available = indexLast !== null || chgCount > 0;

      // Live Sector Leader Score combines live relative strength vs Nifty + breadth + pace RVOL + EOD score
      let liveLeaderScore: number | null = null;
      if (primaryChange !== null) {
        const rsPart = relativeToNiftyPct !== null ? Math.max(-15, Math.min(15, relativeToNiftyPct * 4)) : 0;
        const pacePart =
          universeAvgPaceRvol !== null
            ? Math.max(-6, Math.min(10, (universeAvgPaceRvol - 1.0) * 8))
            : 0;
        const breadthPart =
          adv + dec > 0 ? ((adv / (adv + dec)) - 0.5) * 16 : 0;
        liveLeaderScore = Math.max(
          0,
          Math.min(100, Math.round((secItem.rotationScore ?? 50) * 0.5 + 25 + rsPart + pacePart + breadthPart))
        );
      }

      items.push({
        sector: secItem.sector,
        indexName: mapping?.indexName || secItem.mappedIndexName || secItem.sector,
        source: indexSource,
        available,
        lastPrice: indexLast,
        prevClose: index?.prevClose ?? null,
        changePct: indexChg,
        openPrice: index?.openPrice ?? null,
        highPrice: index?.highPrice ?? null,
        lowPrice: index?.lowPrice ?? null,
        relativeToNiftyPct,
        universeLiveAvgChangePct,
        universeLiveAdvancers: adv,
        universeLiveDecliners: dec,
        universeSampleCount: chgCount,
        universeAvgPaceRvol,
        eodRotationScore: secItem.rotationScore ?? null,
        rrgQuadrant: secItem.rrgQuadrant ?? null,
        liveLeaderScore,
        topLiveMovers: movers.slice(0, 3),
        heavyweightDivergenceDamped,
        effectiveBlendedChangePct: heavyweightDivergenceDamped ? primaryChange : null,
      });
    }

    items.sort(
      (a, b) =>
        (b.liveLeaderScore ?? -1) - (a.liveLeaderScore ?? -1) ||
        (b.relativeToNiftyPct ?? -999) - (a.relativeToNiftyPct ?? -999)
    );

    const anyAvailable = items.some((x) => x.available) || niftyLast !== null;
    const allSectorIndicesOk = items.filter((x) => x.source !== 'UNAVAILABLE').length >= 3;
    const status: LiveSectorRotationResponse['status'] = !anyAvailable
      ? 'DATA NOT AVAILABLE'
      : allSectorIndicesOk && niftyChg !== null
        ? 'OK'
        : 'PARTIAL';

    const sessionLabel =
      session.sessionWindow === 'WEEKEND'
        ? 'Weekend Reference (Last Close)'
        : session.sessionWindow === 'HOLIDAY'
          ? 'Market Holiday (Last Close)'
          : session.sessionWindow === 'PRE_MARKET'
            ? 'Pre-Market Discovery (09:00–09:15 IST)'
            : session.sessionWindow === 'OPEN'
              ? `Live NSE Session (${session.timeIst} IST)`
              : `Post-Market Snapshot (${session.timeIst} IST)`;

    const payload: LiveSectorRotationResponse = {
      available: anyAvailable,
      status,
      sessionWindow: session.sessionWindow,
      sessionLabel,
      isMarketLive: session.isOpen || session.isPreMarket,
      fetchedAtUtc: now.toISOString(),
      lastMarketDateIst,
      nifty50: {
        available: niftyLast !== null,
        lastPrice: niftyLast,
        changePct: niftyChg,
        source: niftySource,
      },
      items,
      note: !anyAvailable
        ? 'DATA NOT AVAILABLE (NSE Indices and Yahoo index feeds unreachable)'
        : session.isOpen
          ? 'Live sectoral index prices blended with intraday volume pacing across top liquid sector leaders.'
          : session.isPreMarket
            ? 'Pre-open NSE equilibrium discovery active across sector bellwethers.'
            : 'Market closed — displaying latest verified sectoral close; live intraday pacing resumes 09:00 IST.',
    };

    return payload;
  };

  const request = run();
  liveSectorInFlight = { key, request };
  try {
    const data = await request;
    if (liveSectorInFlight?.request === request) liveSectorCache = { key, fetchedAtMs: now.getTime(), data };
    return data;
  } finally {
    if (liveSectorInFlight?.request === request) liveSectorInFlight = null;
  }
}
