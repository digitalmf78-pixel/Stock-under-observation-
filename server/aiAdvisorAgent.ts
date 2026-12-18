import { GoogleGenAI } from '@google/genai';
import { nsePipeline } from './nsePipeline.ts';
import {
  loadAgentMemory,
  updateMemoryFromLogbook,
  type AgentEpisodicMemory,
} from './agentMemoryStore.ts';
import { getAllBulkBlockDeals30D } from './catalystFetcher.ts';
import { getCachedStockNewsSync } from './stockNewsFetcher.ts';
import { buildRadarLogbook } from './radarLogbook.ts';
import { syncT1T2DailySnapshots } from './t1T2ReportStore.ts';
import {
  getCachedLiveSectorRotationSnapshot,
  getLiveSectorRotationDashboard,
} from './services/liveSectorFeedService.ts';
import type { AiGroundingSource, LiveSectorRotationResponse } from '../src/types/trading.ts';

export const ADVISOR_MODEL = 'gemini-3.5-flash-lite';
export const ADVISOR_TIMEOUT_MS = 18_000;
export const ADVISOR_WEB_TIMEOUT_MS = 22_000;

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${label} timed out after ${Math.round(timeoutMs / 1000)}s`)),
          timeoutMs
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export type AdvisorCitationBadge = 'SCANNER_DATA' | 'LOGBOOK_MEMORY' | 'LIVE_WEB';

export interface AdvisorToolRadarPick {
  symbol: string;
  companyName: string;
  sector: string;
  closePrice: number | 'UNAVAILABLE';
  changePct: number | 'UNAVAILABLE';
  ema21: number | 'UNAVAILABLE';
  ema44: number | 'UNAVAILABLE';
  delivPer: number | 'UNAVAILABLE';
  rvol: number | 'UNAVAILABLE';
  roePct: number | 'UNAVAILABLE';
  rocePct: number | 'UNAVAILABLE';
  debtToEquity: number | 'UNAVAILABLE';
  interestCoverage: number | 'UNAVAILABLE';
  buyZoneLow: number | 'UNAVAILABLE';
  buyZoneHigh: number | 'UNAVAILABLE';
  stopLoss: number | 'UNAVAILABLE';
  target1: number | 'UNAVAILABLE';
  target2: number | 'UNAVAILABLE';
  setupType: string;
  actionStance: string;
  fundamentalStatus: string;
  confidenceScore: number | 'UNAVAILABLE';
}

export interface AdvisorStockSnapshot {
  symbol: string;
  companyName: string;
  sector: string;
  latestDate: string;
  closePrice: number | 'UNAVAILABLE';
  ema21: number | 'UNAVAILABLE';
  ema44: number | 'UNAVAILABLE';
  delivPer: number | 'UNAVAILABLE';
  rvol: number | 'UNAVAILABLE';
  swingTier: string;
  roePct: number | 'UNAVAILABLE';
  rocePct: number | 'UNAVAILABLE';
  debtToEquity: number | 'UNAVAILABLE';
  interestCoverage: number | 'UNAVAILABLE';
  operatingCashFlowInr: number | 'UNAVAILABLE';
  fundamentalSource: string;
  newsRiskAlert: boolean | 'UNAVAILABLE';
  recentHeadlines: string[];
  recentBulkDeals: Array<{
    date: string;
    dealType: string;
    buySell: string;
    clientName: string;
    tradePrice: number | 'UNAVAILABLE';
    quantity: number | 'UNAVAILABLE';
  }>;
}

export interface AdvisorSectorOverviewItem {
  sector: string;
  indexName: string;
  primaryChangePct: number | 'UNAVAILABLE';
  indexChangePct: number | 'UNAVAILABLE';
  universeAvgChangePct: number | 'UNAVAILABLE';
  heavyweightDivergenceDamped: boolean;
  breadthPct: number | 'UNAVAILABLE';
  avgDeliveryPct: number | 'UNAVAILABLE';
  rotationLabel: string;
}

export interface AdvisorScannerContext {
  latestSessionDate: string;
  marketRegime: string;
  topRadarPicks: AdvisorToolRadarPick[];
  requestedStocks: AdvisorStockSnapshot[];
  sectorRotation: {
    source: 'LIVE_DAMPED' | 'EOD_FALLBACK' | 'UNAVAILABLE';
    asOf: string;
    sectors: AdvisorSectorOverviewItem[];
  };
  logbookSummary: {
    windowStartDate: string;
    windowEndDate: string;
    totalObservations21d: number;
    observingCount: number;
    triggeredCount: number;
    missedExpiredCount: number;
    invalidatedCount: number;
    triggeredWinRatePct: number | 'UNAVAILABLE';
    avgTriggeredReturnPct: number | 'UNAVAILABLE';
  };
  episodicMemory: {
    lastUpdatedUtc: string;
    totalLogbookEntriesAnalyzed: number;
    overallWinRatePct: number | 'UNAVAILABLE';
    overallAvgReturnPct: number | 'UNAVAILABLE';
    setupStats: AgentEpisodicMemory['setupStats'];
    topSectors: Array<{
      sector: string;
      evaluatedCount: number;
      winRatePct: number | 'UNAVAILABLE';
      avgReturnPct: number | 'UNAVAILABLE';
    }>;
    newsRedFlags: AgentEpisodicMemory['newsRedFlags'];
    keyLessons: string[];
    recentFailurePatterns: string[];
  };
  recentBulkDeals: Array<{
    symbol: string;
    date: string;
    dealType: string;
    buySell: string;
    clientName: string;
    tradePrice: number | 'UNAVAILABLE';
    quantity: number | 'UNAVAILABLE';
  }>;
  unavailableFields: string[];
}

export interface AdvisorChatRequest {
  prompt: string;
  useWebGrounding?: boolean;
  history?: Array<{ role: 'user' | 'model'; text: string }>;
  symbol?: string;
}

export interface AdvisorChatResponse {
  answer: string;
  sourceMode: 'GEMINI_AI' | 'DETERMINISTIC_FALLBACK';
  citations: AdvisorCitationBadge[];
  groundingSources: AiGroundingSource[];
  webSearchQueries: string[];
  scannerDataTimestamp: string;
  hasGeminiKey: boolean;
  webGroundingRequested: boolean;
  webGroundingUsed: boolean;
  fallbackReason: string | null;
  model: string;
}

export interface AdvisorInteractionClient {
  interactions: {
    create: (params: Record<string, unknown>) => Promise<{
      output_text?: string;
      steps?: Array<{
        type?: string;
        content?: Array<{
          type?: string;
          text?: string;
          annotations?: Array<{
            type?: string;
            url?: string;
            title?: string;
          }>;
        }>;
      }>;
    }>;
  };
}

export interface HandleAdvisorChatDeps {
  apiKey?: string | null;
  timeoutMs?: number;
  contextBuilder?: (prompt: string, explicitSymbol?: string) => Promise<AdvisorScannerContext>;
  geminiClientFactory?: (apiKey: string) => AdvisorInteractionClient;
}

export function valOrUnavailable<T extends number | string | boolean>(
  value: T | null | undefined
): T | 'UNAVAILABLE' {
  if (value === null || value === undefined) return 'UNAVAILABLE';
  if (typeof value === 'number' && !Number.isFinite(value)) return 'UNAVAILABLE';
  if (typeof value === 'string' && value.trim() === '') return 'UNAVAILABLE';
  return value;
}

export function numOrUnavailable(value: number | null | undefined): number | 'UNAVAILABLE' {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'UNAVAILABLE';
  return value;
}

function getAdvisorGeminiClient(apiKeyOverride?: string | null): AdvisorInteractionClient | null {
  const apiKey = (apiKeyOverride !== undefined ? apiKeyOverride : process.env.GEMINI_API_KEY)?.trim();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  }) as unknown as AdvisorInteractionClient;
}

function isSafeHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function extractInteractionGroundingSources(interaction: {
  steps?: Array<{
    type?: string;
    content?: Array<{
      type?: string;
      annotations?: Array<{
        type?: string;
        url?: string;
        title?: string;
      }>;
    }>;
  }>;
}): { groundingSources: AiGroundingSource[]; webSearchQueries: string[] } {
  const seenUrls = new Set<string>();
  const groundingSources: AiGroundingSource[] = [];

  for (const step of interaction.steps ?? []) {
    if (step?.type !== 'model_output') continue;
    for (const block of step.content ?? []) {
      if (block?.type !== 'text') continue;
      for (const ann of block.annotations ?? []) {
        if (ann?.type !== 'url_citation' || typeof ann.url !== 'string') continue;
        const rawUri = ann.url.trim();
        if (!rawUri || !isSafeHttpUrl(rawUri) || seenUrls.has(rawUri)) continue;
        seenUrls.add(rawUri);
        const title =
          typeof ann.title === 'string' && ann.title.trim() ? ann.title.trim() : rawUri;
        groundingSources.push({ title, url: rawUri });
      }
    }
  }

  return { groundingSources, webSearchQueries: [] };
}

function extractMentionedSymbols(prompt: string, explicitSymbol?: string): string[] {
  const out = new Set<string>();
  if (explicitSymbol && /^[A-Z0-9&-]{2,20}$/i.test(explicitSymbol.trim())) {
    out.add(explicitSymbol.trim().toUpperCase());
  }
  const stopWords = new Set([
    'NSE', 'BSE', 'EMA', 'RSI', 'ROE', 'ROCE', 'RVOL', 'IST', 'EOD', 'T1', 'T2', 'SL',
    'AI', 'API', 'WEB', 'LIVE', 'BUY', 'SELL', 'HOLD', 'TOP', 'BEST', 'AAJ', 'KE', 'KI',
    'SE', 'OR', 'AND', 'THE', 'FOR', 'NOT', 'WITH', 'DATA', 'PASS', 'FAIL', 'NEWS',
    'IPO', 'FII', 'DII', 'NIFTY', 'BANK', 'IT', 'AUTO', 'FMCG', 'PHARMA', 'METAL',
  ]);
  const tokens = prompt.match(/\b[A-Z][A-Z0-9&-]{1,14}\b/g) ?? [];
  for (const token of tokens) {
    const clean = token.toUpperCase();
    if (!stopWords.has(clean)) {
      out.add(clean);
    }
    if (out.size >= 3) break;
  }
  return Array.from(out);
}

// --- Read-Only Internal Tool Functions ---

function mapSwingRadarPicks(
  swingRadar: Awaited<ReturnType<typeof nsePipeline.getSwingRadarSummary>>,
  limit = 10
): AdvisorToolRadarPick[] {
  return (swingRadar.items ?? []).slice(0, limit).map((item) => ({
    symbol: item.symbol,
    companyName: item.companyName || 'UNAVAILABLE',
    sector: item.providerSector || 'UNAVAILABLE',
    closePrice: valOrUnavailable(item.closePrice),
    changePct: valOrUnavailable(item.changePct),
    ema21: valOrUnavailable(item.ema21),
    ema44: valOrUnavailable(item.ema44),
    delivPer: valOrUnavailable(item.delivPer),
    rvol: valOrUnavailable(item.rvol),
    roePct: valOrUnavailable(item.roePct),
    rocePct: valOrUnavailable(item.rocePct),
    debtToEquity: valOrUnavailable(item.debtToEquity),
    interestCoverage: valOrUnavailable(item.interestCoverage),
    buyZoneLow: numOrUnavailable(item.tradePlan?.entryLow),
    buyZoneHigh: numOrUnavailable(item.tradePlan?.entryHigh),
    stopLoss: numOrUnavailable(item.tradePlan?.stopLoss),
    target1: numOrUnavailable(item.tradePlan?.target1),
    target2: numOrUnavailable(item.tradePlan?.target2),
    setupType: valOrUnavailable(item.setupType),
    actionStance: valOrUnavailable(item.actionStance),
    fundamentalStatus: valOrUnavailable(item.fundamentalStatus),
    confidenceScore: numOrUnavailable(item.confidenceScore),
  }));
}

export async function toolGetRadarPicks(limit = 10): Promise<{
  latestDate: string;
  marketRegime: string;
  picks: AdvisorToolRadarPick[];
}> {
  const meta = nsePipeline.getScreenerSessionMeta();
  const latestDate = meta?.latestDate || 'UNAVAILABLE';
  const swingRadar = await nsePipeline.getSwingRadarSummary({
    maxItems: Math.max(10, limit),
    enrichNews: false,
  });

  return {
    latestDate,
    marketRegime: valOrUnavailable(swingRadar.regimeVerdict),
    picks: mapSwingRadarPicks(swingRadar, limit),
  };
}

export async function toolGetLogbookStats(
  windowDays = 21,
  preloadedSwingRadar?: Awaited<ReturnType<typeof nsePipeline.getSwingRadarSummary>>
) {
  const swingRadar =
    preloadedSwingRadar ??
    (await nsePipeline.getSwingRadarSummary({
      maxItems: 60,
      enrichNews: false,
    }));
  const snapshotsStore = syncT1T2DailySnapshots();
  const ctx = nsePipeline.getRadarLogbookContext();
  const logbook = buildRadarLogbook({
    snapshotsByDate: snapshotsStore.snapshotsByDate,
    swingRadarItems: swingRadar.items,
    historyBySymbol: ctx.historyBySymbol,
    screenerBySymbol: ctx.screenerBySymbol,
    fundamentalsBySymbol: ctx.fundamentalsBySymbol,
    sessionDates: ctx.sessionDates,
    latestDate: ctx.latestDate,
    windowDays,
    maxWaitSessions: 5,
  });
  return {
    logbook,
    marketRegime: valOrUnavailable(swingRadar.regimeVerdict),
  };
}

export function toolGetStockFundamentalsAndNews(symbol: string): AdvisorStockSnapshot | null {
  const cleanSym = symbol.trim().toUpperCase();
  if (!cleanSym) return null;
  const detail = nsePipeline.getStockDetail(cleanSym);
  if (!detail) return null;

  const s = detail.summary;
  const f = detail.fundamentals;
  const cachedNews = getCachedStockNewsSync(cleanSym);
  const meta = nsePipeline.getScreenerSessionMeta();
  const refIso = meta?.latestDate || s.latestDate;
  const bulkSnapshot = getAllBulkBlockDeals30D({ days: 30, limit: 20, refIso });
  const symDeals = bulkSnapshot.deals
    .filter((d) => d.symbol.toUpperCase() === cleanSym)
    .slice(0, 5)
    .map((d) => ({
      date: d.date,
      dealType: d.dealType,
      buySell: d.buySell,
      clientName: d.clientName,
      tradePrice: valOrUnavailable(d.tradePrice),
      quantity: valOrUnavailable(d.quantity),
    }));

  return {
    symbol: s.symbol,
    companyName: s.companyName || 'UNAVAILABLE',
    sector: s.providerSector || 'UNAVAILABLE',
    latestDate: s.latestDate || 'UNAVAILABLE',
    closePrice: valOrUnavailable(s.closePrice),
    ema21: valOrUnavailable(s.ema21),
    ema44: valOrUnavailable(s.ema44),
    delivPer: valOrUnavailable(s.delivPer),
    rvol: valOrUnavailable(s.rvol),
    swingTier: valOrUnavailable(s.swingTier),
    roePct: valOrUnavailable(f?.roePct),
    rocePct: valOrUnavailable(f?.rocePct),
    debtToEquity: valOrUnavailable(f?.debtToEquity),
    interestCoverage: valOrUnavailable(f?.interestCoverage),
    operatingCashFlowInr: valOrUnavailable(f?.operatingCashFlowInr),
    fundamentalSource: valOrUnavailable(f?.source),
    newsRiskAlert: cachedNews ? Boolean(cachedNews.hasRiskAlert) : 'UNAVAILABLE',
    recentHeadlines: cachedNews ? cachedNews.items.slice(0, 4).map((n) => n.headline) : [],
    recentBulkDeals: symDeals,
  };
}

export async function toolGetSectorRotation(): Promise<AdvisorScannerContext['sectorRotation']> {
  const overview = nsePipeline.getOverview();
  const eodBySector = new Map(
    (overview.sectorSentiment ?? []).map((s) => [s.sector, s] as const)
  );
  const mapLiveSectors = (live: LiveSectorRotationResponse): AdvisorScannerContext['sectorRotation'] => {
    const sectors: AdvisorSectorOverviewItem[] = (live.items ?? []).slice(0, 12).map((sec) => {
      const eod = eodBySector.get(sec.sector);
      return {
        sector: sec.sector,
        indexName: sec.indexName || 'UNAVAILABLE',
        primaryChangePct: numOrUnavailable(sec.effectiveBlendedChangePct ?? sec.changePct),
        indexChangePct: numOrUnavailable(sec.changePct),
        universeAvgChangePct: numOrUnavailable(sec.universeLiveAvgChangePct),
        heavyweightDivergenceDamped: Boolean(sec.heavyweightDivergenceDamped),
        breadthPct: numOrUnavailable(eod?.breadthPct),
        avgDeliveryPct: numOrUnavailable(eod?.avgDeliveryPct),
        rotationLabel: valOrUnavailable(sec.rrgQuadrant ?? eod?.regime),
      };
    });
    return {
      source: 'LIVE_DAMPED',
      asOf: live.fetchedAtUtc || overview.latestSessionDate || 'UNAVAILABLE',
      sectors,
    };
  };

  // Serve warm in-memory snapshot immediately so advisor chat never blocks on NSE/Yahoo calls.
  const cached = getCachedLiveSectorRotationSnapshot();
  if (cached && Array.isArray(cached.items) && cached.items.length > 0) {
    return mapLiveSectors(cached);
  }

  const screenerRows = nsePipeline.getAllScreenerRows();
  try {
    const live: LiveSectorRotationResponse = await withTimeout(
      getLiveSectorRotationDashboard({
        sectorSentiment: overview.sectorSentiment,
        screenerRows,
        forceRefresh: false,
      }),
      1500,
      'Sector rotation'
    );
    return mapLiveSectors(live);
  } catch {
    const fallbackSectors: AdvisorSectorOverviewItem[] = (overview.sectorSentiment ?? [])
      .slice(0, 12)
      .map((sec) => ({
        sector: sec.sector,
        indexName: 'UNAVAILABLE',
        primaryChangePct: valOrUnavailable(sec.avgChangePct),
        indexChangePct: 'UNAVAILABLE',
        universeAvgChangePct: valOrUnavailable(sec.avgChangePct),
        heavyweightDivergenceDamped: false,
        breadthPct: valOrUnavailable(sec.breadthPct),
        avgDeliveryPct: valOrUnavailable(sec.avgDeliveryPct),
        rotationLabel: valOrUnavailable(sec.regime),
      }));

    return {
      source: fallbackSectors.length > 0 ? 'EOD_FALLBACK' : 'UNAVAILABLE',
      asOf: overview.latestSessionDate || 'UNAVAILABLE',
      sectors: fallbackSectors,
    };
  }
}

export function toolGetEpisodicMemoryLessons(): AgentEpisodicMemory {
  return loadAgentMemory();
}

export function buildZeroFabricationContext(params: {
  latestSessionDate: string | null | undefined;
  marketRegime: string | null | undefined;
  radarPicks: AdvisorToolRadarPick[];
  requestedStocks: AdvisorStockSnapshot[];
  sectorRotation: AdvisorScannerContext['sectorRotation'];
  logbookSummary: {
    windowStartDate: string | null | undefined;
    windowEndDate: string | null | undefined;
    totalObservations21d: number;
    observingCount: number;
    triggeredCount: number;
    missedExpiredCount: number;
    invalidatedCount: number;
    triggeredWinRatePct: number | null | undefined;
    avgTriggeredReturnPct: number | null | undefined;
  };
  memory: AgentEpisodicMemory;
  recentBulkDeals: AdvisorScannerContext['recentBulkDeals'];
}): AdvisorScannerContext {
  const unavailableFields = new Set<string>();

  for (const pick of params.radarPicks) {
    if (pick.closePrice === 'UNAVAILABLE') unavailableFields.add(`${pick.symbol}.closePrice`);
    if (pick.ema21 === 'UNAVAILABLE') unavailableFields.add(`${pick.symbol}.ema21`);
    if (pick.delivPer === 'UNAVAILABLE') unavailableFields.add(`${pick.symbol}.delivPer`);
    if (pick.roePct === 'UNAVAILABLE') unavailableFields.add(`${pick.symbol}.roePct`);
    if (pick.rocePct === 'UNAVAILABLE') unavailableFields.add(`${pick.symbol}.rocePct`);
    if (pick.target1 === 'UNAVAILABLE') unavailableFields.add(`${pick.symbol}.target1`);
    if (pick.target2 === 'UNAVAILABLE') unavailableFields.add(`${pick.symbol}.target2`);
    if (pick.stopLoss === 'UNAVAILABLE') unavailableFields.add(`${pick.symbol}.stopLoss`);
  }

  for (const stock of params.requestedStocks) {
    for (const [k, v] of Object.entries(stock)) {
      if (v === 'UNAVAILABLE') unavailableFields.add(`${stock.symbol}.${k}`);
    }
  }

  const topSectors = Object.values(params.memory.sectorPerformance)
    .sort((a, b) => b.evaluatedCount - a.evaluatedCount || b.totalObserved - a.totalObserved)
    .slice(0, 6)
    .map((sec) => ({
      sector: sec.sector,
      evaluatedCount: sec.evaluatedCount,
      winRatePct: valOrUnavailable(sec.winRatePct),
      avgReturnPct: valOrUnavailable(sec.avgReturnPct),
    }));

  return {
    latestSessionDate: valOrUnavailable(params.latestSessionDate),
    marketRegime: valOrUnavailable(params.marketRegime),
    topRadarPicks: params.radarPicks,
    requestedStocks: params.requestedStocks,
    sectorRotation: params.sectorRotation,
    logbookSummary: {
      windowStartDate: valOrUnavailable(params.logbookSummary.windowStartDate),
      windowEndDate: valOrUnavailable(params.logbookSummary.windowEndDate),
      totalObservations21d: params.logbookSummary.totalObservations21d,
      observingCount: params.logbookSummary.observingCount,
      triggeredCount: params.logbookSummary.triggeredCount,
      missedExpiredCount: params.logbookSummary.missedExpiredCount,
      invalidatedCount: params.logbookSummary.invalidatedCount,
      triggeredWinRatePct: valOrUnavailable(params.logbookSummary.triggeredWinRatePct),
      avgTriggeredReturnPct: valOrUnavailable(params.logbookSummary.avgTriggeredReturnPct),
    },
    episodicMemory: {
      lastUpdatedUtc: params.memory.lastUpdatedUtc || 'UNAVAILABLE',
      totalLogbookEntriesAnalyzed: params.memory.totalLogbookEntriesAnalyzed,
      overallWinRatePct: valOrUnavailable(params.memory.overallWinRatePct),
      overallAvgReturnPct: valOrUnavailable(params.memory.overallAvgReturnPct),
      setupStats: params.memory.setupStats,
      topSectors,
      newsRedFlags: params.memory.newsRedFlags,
      keyLessons: params.memory.keyLessons,
      recentFailurePatterns: params.memory.recentFailurePatterns,
    },
    recentBulkDeals: params.recentBulkDeals,
    unavailableFields: Array.from(unavailableFields).slice(0, 25),
  };
}

export async function gatherScannerContextPayload(
  prompt = '',
  explicitSymbol?: string
): Promise<AdvisorScannerContext> {
  const meta = nsePipeline.getScreenerSessionMeta();
  const latestDate = meta?.latestDate || 'UNAVAILABLE';
  const [swingRadar, sectorRotation] = await Promise.all([
    nsePipeline.getSwingRadarSummary({ maxItems: 60, enrichNews: false }),
    toolGetSectorRotation(),
  ]);
  const radarRes = {
    latestDate,
    marketRegime: valOrUnavailable(swingRadar.regimeVerdict),
    picks: mapSwingRadarPicks(swingRadar, 10),
  };
  const logbookRes = await toolGetLogbookStats(21, swingRadar);

  const newsRedFlagsBySymbol: Record<string, string[]> = {};
  for (const row of logbookRes.logbook.rows) {
    const cachedNews = getCachedStockNewsSync(row.symbol);
    if (cachedNews?.hasRiskAlert) {
      newsRedFlagsBySymbol[row.symbol] = cachedNews.items
        .slice(0, 2)
        .map((n) => n.headline)
        .filter(Boolean);
    }
  }

  const memory = updateMemoryFromLogbook(logbookRes.logbook, {
    marketRegime: radarRes.marketRegime === 'UNAVAILABLE' ? null : radarRes.marketRegime,
    newsRedFlagsBySymbol,
  });

  const symbols = extractMentionedSymbols(prompt, explicitSymbol);
  const requestedStocks = symbols
    .map((sym) => toolGetStockFundamentalsAndNews(sym))
    .filter((snap): snap is AdvisorStockSnapshot => snap !== null);

  const bulkDeals = getAllBulkBlockDeals30D({
    days: 30,
    limit: 10,
    refIso: radarRes.latestDate === 'UNAVAILABLE' ? undefined : radarRes.latestDate,
  });

  return buildZeroFabricationContext({
    latestSessionDate: radarRes.latestDate,
    marketRegime: radarRes.marketRegime,
    radarPicks: radarRes.picks,
    requestedStocks,
    sectorRotation,
    logbookSummary: logbookRes.logbook.summary,
    memory,
    recentBulkDeals: bulkDeals.deals.slice(0, 8).map((d) => ({
      symbol: d.symbol,
      date: d.date,
      dealType: d.dealType,
      buySell: d.buySell,
      clientName: d.clientName,
      tradePrice: valOrUnavailable(d.tradePrice),
      quantity: valOrUnavailable(d.quantity),
    })),
  });
}

function formatMetric(value: number | string, suffix = '', prefix = ''): string {
  if (value === 'UNAVAILABLE') return 'UNAVAILABLE';
  return `${prefix}${value}${suffix}`;
}

export function buildDeterministicAdvisorAnswer(
  context: AdvisorScannerContext,
  options: { hasGeminiKey: boolean; fallbackReason?: string | null }
): string {
  const headerNote = options.hasGeminiKey
    ? `Live AI synthesis is temporarily unavailable (${options.fallbackReason || 'upstream error'}). Showing verified deterministic advisor brief.`
    : 'Gemini AI advisor key is not configured on the server. Showing verified deterministic brief grounded in your local scanner data and episodic memory (set GEMINI_API_KEY in server environment secrets to enable conversational AI and optional live web search grounding).';

  const topPicksText =
    context.topRadarPicks.length > 0
      ? context.topRadarPicks
          .slice(0, 5)
          .map(
            (p) =>
              `- **${p.symbol}** (${p.setupType}, ${p.actionStance}): Close ${formatMetric(p.closePrice, '', '₹')} | EMA21 ${formatMetric(p.ema21, '', '₹')} | Deliv ${formatMetric(p.delivPer, '%')} | RVOL ${formatMetric(p.rvol, 'x')} | ROE ${formatMetric(p.roePct, '%')} | ROCE ${formatMetric(p.rocePct, '%')} | T1 ${formatMetric(p.target1, '', '₹')} | SL ${formatMetric(p.stopLoss, '', '₹')}`
          )
          .join('\n')
      : '- No active Swing Radar setups available for this session.';

  const setupLines = Object.values(context.episodicMemory.setupStats)
    .map(
      (s) =>
        `- **${s.setupType}**: Observed ${s.totalObserved}, Triggered ${s.triggeredCount}, Evaluated ${s.evaluatedCount}, Win Rate ${s.winRatePct === null ? 'UNAVAILABLE' : `${s.winRatePct}%`}, Avg Return ${s.avgReturnPct === null ? 'UNAVAILABLE' : `${s.avgReturnPct}%`}`
    )
    .join('\n');

  const sectorLines =
    context.sectorRotation.sectors.length > 0
      ? context.sectorRotation.sectors
          .slice(0, 6)
          .map(
            (sec) =>
              `- **${sec.sector}**: ${formatMetric(sec.primaryChangePct, '%')}${sec.heavyweightDivergenceDamped ? ' (heavyweight-damped)' : ''} | Breadth ${formatMetric(sec.breadthPct, '%')} | Status ${sec.rotationLabel}`
          )
          .join('\n')
      : '- Sector rotation data is currently UNAVAILABLE.';

  const stockLines =
    context.requestedStocks.length > 0
      ? `\n\n### Requested Stock Snapshot [SCANNER DATA]\n` +
        context.requestedStocks
          .map(
            (st) =>
              `- **${st.symbol}** (${st.sector}, ${st.latestDate}): Close ${formatMetric(st.closePrice, '', '₹')} | EMA21 ${formatMetric(st.ema21, '', '₹')} | Deliv ${formatMetric(st.delivPer, '%')} | ROE ${formatMetric(st.roePct, '%')} | ROCE ${formatMetric(st.rocePct, '%')} | D/E ${formatMetric(st.debtToEquity)} | News Risk: ${st.newsRiskAlert === 'UNAVAILABLE' ? 'UNAVAILABLE' : st.newsRiskAlert ? 'ALERT' : 'NONE'}`
          )
          .join('\n')
      : '';

  return `${headerNote}

### Market Regime & Radar [SCANNER DATA]
- **Latest Session**: ${context.latestSessionDate}
- **Regime Verdict**: ${context.marketRegime}
- **Sector Feed Mode**: ${context.sectorRotation.source} (${context.sectorRotation.asOf})

### Top Swing Radar Setups [SCANNER DATA]
${topPicksText}${stockLines}

### Sector Rotation (Heavyweight-Damped) [SCANNER DATA]
${sectorLines}

### 21-Session Logbook & Episodic Memory [LOGBOOK MEMORY]
- **Window**: ${context.logbookSummary.windowStartDate} to ${context.logbookSummary.windowEndDate} (${context.logbookSummary.totalObservations21d} observations)
- **Overall Win Rate**: ${formatMetric(context.episodicMemory.overallWinRatePct, '%')} (evaluated n=${context.episodicMemory.totalLogbookEntriesAnalyzed > 0 ? Object.values(context.episodicMemory.setupStats).reduce((acc, s) => acc + s.evaluatedCount, 0) : 0})
${setupLines}

### Key Disciplined Lessons [LOGBOOK MEMORY]
${context.episodicMemory.keyLessons.map((l) => `- ${l}`).join('\n')}

*Decision-support research only — no trades are auto-executed.*`;
}

export async function handleAdvisorChat(
  req: AdvisorChatRequest,
  deps?: HandleAdvisorChatDeps
): Promise<AdvisorChatResponse> {
  const userPrompt = req.prompt?.trim() || 'Aaj ke top setups aur sector rotation overview dijiye.';
  const contextBuilder = deps?.contextBuilder ?? gatherScannerContextPayload;
  const scannerData = await contextBuilder(userPrompt, req.symbol);
  const rawApiKey = deps?.apiKey !== undefined ? deps.apiKey : process.env.GEMINI_API_KEY;
  const hasGeminiKey = Boolean(rawApiKey?.trim());
  const ai = deps?.geminiClientFactory
    ? hasGeminiKey
      ? deps.geminiClientFactory(rawApiKey!.trim())
      : null
    : getAdvisorGeminiClient(rawApiKey);

  const baseCitations: AdvisorCitationBadge[] = ['SCANNER_DATA', 'LOGBOOK_MEMORY'];

  if (!ai) {
    return {
      answer: buildDeterministicAdvisorAnswer(scannerData, { hasGeminiKey: false }),
      sourceMode: 'DETERMINISTIC_FALLBACK',
      citations: baseCitations,
      groundingSources: [],
      webSearchQueries: [],
      scannerDataTimestamp: scannerData.latestSessionDate,
      hasGeminiKey: false,
      webGroundingRequested: Boolean(req.useWebGrounding),
      webGroundingUsed: false,
      fallbackReason: 'GEMINI_API_KEY is not configured in server environment secrets.',
      model: ADVISOR_MODEL,
    };
  }

  const systemInstruction = `You are a disciplined quantitative trading research advisor for Indian equities (NSE/BSE) inside the NSE V8 Swing Radar workstation.
Rules:
1. Ground EVERY number (price, EMA21, EMA44, delivery %, RVOL, ROE, ROCE, D/E, T1, T2, SL, win rates) strictly in the supplied [SCANNER DATA] and [LOGBOOK MEMORY] JSON.
2. ZERO FABRICATION: If a metric is "UNAVAILABLE" or absent, state "UNAVAILABLE" explicitly. Never guess, round into invented targets, or fill missing values.
3. Explicitly tag factual blocks using [SCANNER DATA], [LOGBOOK MEMORY], and (only when live web search returns context) [LIVE WEB].
4. Never auto-execute trades or promise guaranteed returns. Highlight the 09:15-09:45 IST opening noise guard, stop-loss discipline, and news red-flags where relevant.
5. Respond in clear Hinglish or English matching the user's question.`;

  const priorTurns = Array.isArray(req.history)
    ? req.history
        .filter(
          (t) =>
            t &&
            (t.role === 'user' || t.role === 'model') &&
            typeof t.text === 'string' &&
            t.text.trim().length > 0
        )
        .slice(-6)
        .map((t) => ({
          type: t.role === 'user' ? 'user_input' : 'model_output',
          content: [{ type: 'text', text: t.text.trim().slice(0, 2500) }],
        }))
    : [];

  const compactPromptContext = {
    latestSessionDate: scannerData.latestSessionDate,
    marketRegime: scannerData.marketRegime,
    topRadarPicks: scannerData.topRadarPicks.slice(0, 6),
    requestedStocks: scannerData.requestedStocks.slice(0, 3),
    sectorRotation: {
      source: scannerData.sectorRotation.source,
      asOf: scannerData.sectorRotation.asOf,
      sectors: scannerData.sectorRotation.sectors.slice(0, 8),
    },
    logbookSummary: scannerData.logbookSummary,
    episodicMemory: {
      overallWinRatePct: scannerData.episodicMemory.overallWinRatePct,
      overallAvgReturnPct: scannerData.episodicMemory.overallAvgReturnPct,
      setupStats: Object.fromEntries(
        Object.entries(scannerData.episodicMemory.setupStats).map(([k, s]) => [
          k,
          {
            obs: s.totalObserved,
            trig: s.triggeredCount,
            eval: s.evaluatedCount,
            winRatePct: valOrUnavailable(s.winRatePct),
            avgRetPct: valOrUnavailable(s.avgReturnPct),
            t1: s.t1HitCount,
            t2: s.t2HitCount,
            sl: s.slHitCount,
          },
        ])
      ),
      topSectors: scannerData.episodicMemory.topSectors.slice(0, 4),
      newsRedFlags: scannerData.episodicMemory.newsRedFlags.slice(0, 3).map((r) => ({
        pattern: r.pattern,
        count: r.count,
        example: r.examples[0] ?? 'UNAVAILABLE',
      })),
      keyLessons: scannerData.episodicMemory.keyLessons.slice(0, 4),
    },
    recentBulkDeals: scannerData.recentBulkDeals.slice(0, 5),
    unavailableFields: scannerData.unavailableFields.slice(0, 12),
  };

  const contextMessage = `[SCANNER DATA & LOGBOOK MEMORY]:
${JSON.stringify(compactPromptContext)}

User Question: ${userPrompt}`;

  try {
    const useWeb = Boolean(req.useWebGrounding);
    const timeoutMs = deps?.timeoutMs ?? (useWeb ? ADVISOR_WEB_TIMEOUT_MS : ADVISOR_TIMEOUT_MS);
    const interaction = await withTimeout(
      ai.interactions.create({
        model: ADVISOR_MODEL,
        input: [
          ...priorTurns,
          {
            type: 'user_input',
            content: [{ type: 'text', text: contextMessage }],
          },
        ],
        system_instruction: systemInstruction,
        generation_config: { thinking_level: 'minimal' },
        tools: useWeb ? [{ type: 'google_search' }] : undefined,
        store: false,
      }),
      timeoutMs,
      useWeb ? 'Gemini web-grounded advisor' : 'Gemini advisor'
    );

    const answer = interaction.output_text?.trim();
    if (!answer) {
      throw new Error('Gemini advisor returned an empty response.');
    }

    const { groundingSources, webSearchQueries } = useWeb
      ? extractInteractionGroundingSources(interaction)
      : { groundingSources: [], webSearchQueries: [] };

    const citations: AdvisorCitationBadge[] = [...baseCitations];
    if (useWeb && groundingSources.length > 0) {
      citations.push('LIVE_WEB');
    }

    return {
      answer,
      sourceMode: 'GEMINI_AI',
      citations,
      groundingSources,
      webSearchQueries,
      scannerDataTimestamp: scannerData.latestSessionDate,
      hasGeminiKey: true,
      webGroundingRequested: useWeb,
      webGroundingUsed: useWeb && groundingSources.length > 0,
      fallbackReason: null,
      model: ADVISOR_MODEL,
    };
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    return {
      answer: buildDeterministicAdvisorAnswer(scannerData, {
        hasGeminiKey: true,
        fallbackReason: errorMsg,
      }),
      sourceMode: 'DETERMINISTIC_FALLBACK',
      citations: baseCitations,
      groundingSources: [],
      webSearchQueries: [],
      scannerDataTimestamp: scannerData.latestSessionDate,
      hasGeminiKey: true,
      webGroundingRequested: Boolean(req.useWebGrounding),
      webGroundingUsed: false,
      fallbackReason: errorMsg,
      model: ADVISOR_MODEL,
    };
  }
}
