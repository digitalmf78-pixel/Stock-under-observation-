import type {
  BulkBlockDealItem,
  DailyBhavRow,
  MarketAnnouncementItem,
  RadarLogbookEntry,
} from '../src/types/trading.ts';
import type { MinimalOhlcBar } from './pitAuditHelpers.ts';
import { calculatePaperTradeNetMetrics } from '../src/utils/paperTradeCharges.ts';
import {
  resolveReadOnlyTickerAlias,
  type CatalystSidecarItem,
  type CatalystSidecarSnapshot,
} from './catalystSidecar.ts';
import { detectUnadjustedDiscontinuityQuarantine } from './corporateActionSeam.ts';
import { isValidIsoCalendarDateFast } from './isoDateUtil.ts';
import {
  classifyTypedNewsSentiment,
  type RawNewsSentimentInput,
  type SectorRotationSidecarReport,
} from './sectorRotationSidecar.ts';
import {
  classifyEmaRegime,
  HARD_QUARANTINED_SYMBOLS,
  type EmaRegimeBucket,
} from './strategyAblation.ts';
import { calculateEmaSeries } from './technicalIndicators.ts';

export const CATALYST_SHADOW_EVALUATOR_VERSION = 'catalyst-shadow-evaluator-1.0' as const;

export const CATALYST_COHORT_TAGS = [
  'EARNINGS_BEAT',
  'BULK_BLOCK_BUY',
  'SECTOR_TAILWIND',
] as const;

export type CatalystCohortTag = (typeof CATALYST_COHORT_TAGS)[number];

export type CatalystShadowStatus =
  | 'INSUFFICIENT_DATA'
  | 'SHADOW_REJECTED'
  | 'CONTEXT_ONLY'
  | 'SHADOW_CANDIDATE';

export const DEFAULT_MIN_CLOSED_TRADES = 30 as const;
export const DEFAULT_MIN_DISTINCT_SESSIONS = 15 as const;
export const DEFAULT_DEDUP_SESSIONS = 10 as const;
export const DEFAULT_MIN_REALIZED_R = 2.0 as const;
export const DEFAULT_MAX_DRAWDOWN_PCT = 12.0 as const;
export const DEFAULT_SHADOW_CONFIDENCE_CAP_PCT = 50 as const;
export const DEFAULT_TAG_LOOKBACK_DAYS = 20 as const;
export const DEFAULT_POSITION_CAPITAL_INR = 25_000 as const;
export const DEFAULT_SHADOW_EQUITY_INR = 100_000 as const;
export const DEFAULT_SLIPPAGE_BPS_PER_SIDE = 5 as const; // 5 bps buy + 5 bps sell = 10 bps round-trip

export interface CatalystShadowEvaluatorOptions {
  minClosedTrades?: number;
  minDistinctSessions?: number;
  dedupSessions?: number;
  minRealizedR?: number;
  maxDrawdownPct?: number;
  lookbackDaysForTag?: number;
  positionCapitalInr?: number;
  initialEquityInr?: number;
  slippageBpsPerSide?: number;
}

export interface CatalystShadowGateBreakdown {
  sampleGate: {
    passed: boolean;
    closedTradesCount: number;
    minClosedTrades: number;
    distinctSessionsCount: number;
    minDistinctSessions: number;
    dedupSessions: number;
    deduplicatedOutCount: number;
    quarantinedExcludedCount: number;
    unresolvedExcludedCount: number;
  };
  rewardRiskGate: {
    passed: boolean;
    minRealizedR: number;
    winsCount: number;
    lossesCount: number;
    winRatePct: number | null;
    grossAvgR: number | null;
    avgWinR: number | null;
    avgLossR: number | null;
    realizedRewardToRiskRatio: number | null;
    rrLabel: string | null;
    expectancyR: number | null;
    profitFactor: number | null;
    totalGrossPnlInr: number | null;
    totalChargesInr: number | null;
    totalNetPnlInr: number | null;
  };
  drawdownGate: {
    passed: boolean;
    maxDrawdownPct: number | null;
    maxDrawdownLimitPct: number;
    maxConsecutiveLosses: number;
    startingEquityInr: number;
    endingEquityInr: number | null;
    netReturnPct: number | null;
  };
  regimeAndSidecarGate: {
    passed: boolean;
    emaRegimeCounts: Record<EmaRegimeBucket, number>;
    ema200UnavailableShare: number | null;
    distinctKnownRegimes: number;
    dominantKnownRegimeShare: number | null;
    bearishWarningTradeCount: number;
    activeSidecarBearishWarningsCount: number;
    bearishCatalystClusterSectors: string[];
    downgradeReasons: string[];
  };
}

export interface CatalystShadowCohortEvaluation {
  tag: CatalystCohortTag;
  status: CatalystShadowStatus;
  readOnly: true;
  affectsScannerScore: false;
  affectsSlFloor: false;
  affectsPaperBuyGuards: false;
  autoPromoteBlocked: true;
  confidenceCapPct: number;
  gates: CatalystShadowGateBreakdown;
  summaryReason: string;
}

export interface CatalystShadowEvaluationReport {
  version: typeof CATALYST_SHADOW_EVALUATOR_VERSION;
  readOnly: true;
  affectsScannerScore: false;
  affectsSlFloor: false;
  affectsPaperBuyGuards: false;
  autoPromoteBlocked: true;
  confidenceCapPct: typeof DEFAULT_SHADOW_CONFIDENCE_CAP_PCT;
  asOfDate: string | null;
  evaluatedAtUtc: string;
  thresholds: {
    minClosedTrades: number;
    minDistinctSessions: number;
    dedupSessions: number;
    minRealizedR: number;
    maxDrawdownPct: number;
    lookbackDaysForTag: number;
    slippageBpsPerSide: number;
  };
  cohorts: Record<CatalystCohortTag, CatalystShadowCohortEvaluation>;
  summaryCounts: {
    shadowCandidate: number;
    contextOnly: number;
    shadowRejected: number;
    insufficientData: number;
  };
}

export interface EvaluateCatalystShadowParams {
  asOfDate: string | null;
  logbookRows: ReadonlyArray<RadarLogbookEntry>;
  historyBySymbol?: ReadonlyMap<
    string,
    ReadonlyArray<MinimalOhlcBar & { prevClose?: number | null; volume?: number | null }>
  >;
  sidecarSnapshot?: CatalystSidecarSnapshot | null;
  announcements?: ReadonlyArray<MarketAnnouncementItem> | null;
  bulkDeals?: ReadonlyArray<BulkBlockDealItem> | null;
  sectorRotationSidecar?: SectorRotationSidecarReport | null;
  marketRegime?: string | null;
  options?: CatalystShadowEvaluatorOptions;
}

interface PitClosedTrade {
  campaignId: string;
  symbol: string;
  sector: string;
  sectorKey: string;
  entryDate: string;
  exitDate: string;
  entryPrice: number;
  exitPrice: number;
  stopLoss: number;
  inTop3Sector: boolean | null;
  emaRegime: EmaRegimeBucket;
}

interface PricedClosedTrade extends PitClosedTrade {
  quantity: number;
  grossPnlInr: number;
  chargesInr: number;
  netPnlInr: number;
  grossRMultiple: number;
  netRMultiple: number;
}

interface PreparedSymbolHistory {
  bars: Array<MinimalOhlcBar & { prevClose?: number | null; volume?: number | null }>;
  idxByDate: Map<string, number>;
  ema44: Array<number | null>;
  ema200: Array<number | null>;
  quarantined: boolean;
}

function round2(v: number): number {
  return Number(v.toFixed(2));
}

function round3(v: number): number {
  return Number(v.toFixed(3));
}

function finitePos(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;
}

function normalizeSectorKey(sector: string | null | undefined): string {
  return String(sector ?? '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim();
}

function extractStrictIso(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const m = /^(\d{4}-\d{2}-\d{2})(?:$|T|\s)/.exec(trimmed);
  if (m && isValidIsoCalendarDateFast(m[1])) {
    return m[1];
  }
  const ms = Date.parse(trimmed);
  if (Number.isFinite(ms)) {
    const iso = new Date(ms).toISOString().slice(0, 10);
    return isValidIsoCalendarDateFast(iso) ? iso : null;
  }
  return null;
}

function subtractDaysIso(dateIso: string, days: number): string {
  if (!isValidIsoCalendarDateFast(dateIso)) return '';
  const ms = Date.parse(`${dateIso}T00:00:00Z`);
  if (!Number.isFinite(ms)) return '';
  return new Date(ms - Math.max(0, days) * 86_400_000).toISOString().slice(0, 10);
}

function diffCalendarDaysIso(fromIso: string, toIso: string): number | null {
  if (!isValidIsoCalendarDateFast(fromIso) || !isValidIsoCalendarDateFast(toIso)) return null;
  const fromMs = Date.parse(`${fromIso}T00:00:00Z`);
  const toMs = Date.parse(`${toIso}T00:00:00Z`);
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) return null;
  return Math.round((toMs - fromMs) / 86_400_000);
}

function prepareSymbolHistory(
  symbol: string,
  historyBySymbol:
    | ReadonlyMap<
        string,
        ReadonlyArray<MinimalOhlcBar & { prevClose?: number | null; volume?: number | null }>
      >
    | undefined,
  asOfDate: string | null,
  cache: Map<string, PreparedSymbolHistory>
): PreparedSymbolHistory {
  const existing = cache.get(symbol);
  if (existing) return existing;

  const raw = historyBySymbol?.get(symbol) ?? [];
  const bars = raw
    .filter(
      (b) =>
        b &&
        typeof b.date === 'string' &&
        isValidIsoCalendarDateFast(b.date) &&
        (!asOfDate || b.date <= asOfDate) &&
        typeof b.close === 'number' &&
        Number.isFinite(b.close) &&
        b.close > 0
    )
    .slice()
    .sort((a, b) => a.date.localeCompare(b.date));

  const idxByDate = new Map<string, number>();
  for (let i = 0; i < bars.length; i++) {
    idxByDate.set(bars[i].date, i);
  }
  const closes = bars.map((b) => b.close as number);
  const ema44 = closes.length >= 44 ? calculateEmaSeries(closes, 44) : new Array<number | null>(bars.length).fill(null);
  const ema200 = closes.length >= 200 ? calculateEmaSeries(closes, 200) : new Array<number | null>(bars.length).fill(null);
  const quarantined =
    bars.length > 0 && asOfDate
      ? detectUnadjustedDiscontinuityQuarantine(bars as unknown as DailyBhavRow[], asOfDate) !== null
      : false;

  const prep: PreparedSymbolHistory = {
    bars,
    idxByDate,
    ema44,
    ema200,
    quarantined,
  };
  cache.set(symbol, prep);
  return prep;
}

function findBarIdxOnOrBefore(bars: ReadonlyArray<MinimalOhlcBar>, dateIso: string): number {
  let lo = 0;
  let hi = bars.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid].date <= dateIso) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

function resolveExitDetails(
  row: RadarLogbookEntry,
  entryDate: string,
  entryPrice: number,
  stopLoss: number,
  asOfDate: string | null,
  prep: PreparedSymbolHistory
): { exitDate: string; exitPrice: number } | null {
  const riskPerShare = entryPrice - stopLoss;
  if (riskPerShare <= 0) return null;

  const resolveByReturnPct = (fallbackPrice: number): number | null => {
    const pct =
      typeof row.cumulativeReturnPct === 'number' && Number.isFinite(row.cumulativeReturnPct)
        ? row.cumulativeReturnPct
        : null;
    if (pct !== null) {
      const p = round2(entryPrice * (1 + pct / 100));
      if (Number.isFinite(p) && p > 0) return p;
    }
    return finitePos(fallbackPrice);
  };

  let exitDate: string | null = null;
  let exitPrice: number | null = null;

  if (row.outcomeBadge === 'SL_HIT' || (row.slHit && !row.t1Hit && !row.t2Hit)) {
    exitDate = extractStrictIso(row.slHitDate) ?? extractStrictIso(row.latestSeenDate);
    exitPrice = resolveByReturnPct(stopLoss);
  } else if (row.outcomeBadge === 'T2_HIT' || (row.t2Hit && row.t2HitDate)) {
    exitDate = extractStrictIso(row.t2HitDate) ?? extractStrictIso(row.latestSeenDate);
    exitPrice = resolveByReturnPct(finitePos(row.target2) ?? round2(entryPrice + riskPerShare * 3));
  } else if (row.outcomeBadge === 'T1_TRAILED_COST') {
    exitDate =
      extractStrictIso(row.slHitDate) ??
      extractStrictIso(row.t1HitDate) ??
      extractStrictIso(row.latestSeenDate);
    exitPrice = resolveByReturnPct(entryPrice);
  } else if (row.outcomeBadge === 'T1_HIT' || (row.t1Hit && row.t1HitDate)) {
    exitDate = extractStrictIso(row.t1HitDate) ?? extractStrictIso(row.latestSeenDate);
    exitPrice = resolveByReturnPct(finitePos(row.target1) ?? round2(entryPrice + riskPerShare * 2));
  } else if (
    row.shadowExits?.fixedBaseline &&
    row.shadowExits.fixedBaseline.exitReason !== 'OPEN' &&
    row.shadowExits.fixedBaseline.exitReason !== 'UNAVAILABLE' &&
    typeof row.shadowExits.fixedBaseline.returnPct === 'number' &&
    Number.isFinite(row.shadowExits.fixedBaseline.returnPct)
  ) {
    const fixed = row.shadowExits.fixedBaseline;
    const fixedReturnPct = fixed.returnPct as number;
    if (fixed.exitReason === 'T2') exitDate = extractStrictIso(row.t2HitDate);
    else if (fixed.exitReason === 'T1') exitDate = extractStrictIso(row.t1HitDate);
    else if (fixed.exitReason === 'SL') exitDate = extractStrictIso(row.slHitDate);

    if (!exitDate && typeof fixed.exitSessionOffset === 'number' && fixed.exitSessionOffset >= 1) {
      const entryIdx = prep.idxByDate.get(entryDate);
      if (entryIdx !== undefined && entryIdx + fixed.exitSessionOffset < prep.bars.length) {
        exitDate = prep.bars[entryIdx + fixed.exitSessionOffset].date;
      }
    }
    if (!exitDate) {
      exitDate = extractStrictIso(row.latestSeenDate);
    }
    exitPrice = round2(entryPrice * (1 + fixedReturnPct / 100));
  }

  if (!exitDate || !isValidIsoCalendarDateFast(exitDate)) return null;
  if (exitDate < entryDate) return null;
  if (asOfDate && exitDate > asOfDate) return null;
  if (exitPrice === null || !Number.isFinite(exitPrice) || exitPrice <= 0) return null;

  return { exitDate, exitPrice };
}

function resolveSessionDistance(
  sym: string,
  prevDate: string,
  currDate: string,
  prepCache: Map<string, PreparedSymbolHistory>
): number {
  const prep = prepCache.get(sym);
  if (prep && prep.bars.length > 0) {
    const i1 = findBarIdxOnOrBefore(prep.bars, prevDate);
    const i2 = findBarIdxOnOrBefore(prep.bars, currDate);
    if (i1 >= 0 && i2 >= i1 && prep.bars[i1].date === prevDate && prep.bars[i2].date === currDate) {
      return i2 - i1;
    }
  }
  const calDays = diffCalendarDaysIso(prevDate, currDate);
  if (calDays === null) return 0;
  // Approximate trading sessions from calendar days (~5 NSE sessions / 7 calendar days)
  return Math.floor((Math.max(0, calDays) * 5) / 7);
}

interface PitCatalystIndex {
  sidecarBySym: Map<string, CatalystSidecarItem[]>;
  announcementsBySym: Map<
    string,
    Array<{
      publishedAt: string;
      category: string;
      headline: string;
      isEarningsBeat: boolean;
      isBearishWarning: boolean;
    }>
  >;
  bulkDealsBySym: Map<
    string,
    Array<{
      date: string;
      buySell: 'BUY' | 'SELL' | 'UNVERIFIED';
      valueCr: number;
      verified: boolean;
    }>
  >;
  sectorTypedNewsByKey: Map<
    string,
    Array<{
      publishedAt: string;
      weight: number;
      isNoise: boolean;
      isBearishWarning: boolean;
    }>
  >;
  sectorSidecarByKey: Map<
    string,
    {
      quadrant: string;
      earlyWarning: string;
      bearishWarningCount20d: number;
      asOfDate: string | null;
    }
  >;
  activeBearishWarningsBySym: Map<string, number>;
}

function buildPitCatalystIndex(params: EvaluateCatalystShadowParams): PitCatalystIndex {
  const asOfDate =
    typeof params.asOfDate === 'string' && isValidIsoCalendarDateFast(params.asOfDate.trim())
      ? params.asOfDate.trim()
      : null;

  const sidecarBySym = new Map<string, CatalystSidecarItem[]>();
  const activeBearishWarningsBySym = new Map<string, number>();

  for (const item of params.sidecarSnapshot?.items ?? []) {
    if (!item || !isValidIsoCalendarDateFast(item.publishedAt)) continue;
    if (asOfDate && item.publishedAt > asOfDate) continue;
    const sym = resolveReadOnlyTickerAlias(item.symbol, item.headline) ?? item.symbol.trim().toUpperCase();
    if (!sym) continue;
    const list = sidecarBySym.get(sym) ?? [];
    list.push(item);
    sidecarBySym.set(sym, list);
    if (item.isBearishWarning) {
      activeBearishWarningsBySym.set(sym, (activeBearishWarningsBySym.get(sym) ?? 0) + 1);
    }
  }

  const announcementsBySym = new Map<
    string,
    Array<{
      publishedAt: string;
      category: string;
      headline: string;
      isEarningsBeat: boolean;
      isBearishWarning: boolean;
    }>
  >();
  const sectorTypedNewsByKey = new Map<
    string,
    Array<{
      publishedAt: string;
      weight: number;
      isNoise: boolean;
      isBearishWarning: boolean;
    }>
  >();

  const pushSectorNews = (
    sectorRaw: string | null | undefined,
    entry: RawNewsSentimentInput & { publishedAt: string }
  ) => {
    const secKey = normalizeSectorKey(sectorRaw);
    if (!secKey) return;
    const classified = classifyTypedNewsSentiment({
      headline: entry.headline ?? '',
      summary: entry.summary,
      category: entry.category ?? entry.type,
      sentiment: entry.sentiment,
      isBearishWarning: entry.isBearishWarning,
    });
    const list = sectorTypedNewsByKey.get(secKey) ?? [];
    list.push({
      publishedAt: entry.publishedAt,
      weight: classified.weight,
      isNoise: classified.isNoise,
      isBearishWarning: classified.isBearishWarning,
    });
    sectorTypedNewsByKey.set(secKey, list);
  };

  for (const ann of params.announcements ?? []) {
    if (!ann) continue;
    const publishedAt = extractStrictIso(ann.publishedAtUtc || ann.publishedIstLabel);
    if (!publishedAt || (asOfDate && publishedAt > asOfDate)) continue;
    const sym =
      resolveReadOnlyTickerAlias(ann.symbol || ann.companyName, ann.headline) ??
      (ann.symbol || '').trim().toUpperCase();
    const classified = classifyTypedNewsSentiment({
      headline: ann.headline,
      summary: ann.detail,
      category: ann.category,
      sentiment: ann.sentiment,
    });
    const isEarningsBeat =
      classified.category === 'EARNINGS_BEAT' ||
      (ann.category === 'EARNINGS_RESULTS' && ann.sentiment === 'POSITIVE');
    if (sym) {
      const list = announcementsBySym.get(sym) ?? [];
      list.push({
        publishedAt,
        category: ann.category,
        headline: ann.headline,
        isEarningsBeat,
        isBearishWarning: classified.isBearishWarning,
      });
      announcementsBySym.set(sym, list);
    }
    pushSectorNews(ann.sector, {
      publishedAt,
      headline: ann.headline,
      summary: ann.detail,
      category: ann.category,
      sentiment: ann.sentiment,
    });
  }

  // Also index sidecar items into sectorTypedNews when sector can be matched via logbook rows
  const symSectorBySym = new Map<string, string>();
  for (const r of params.logbookRows) {
    const sym = (r?.symbol || '').trim().toUpperCase();
    const sec = (r?.sector || '').trim();
    if (sym && sec && !symSectorBySym.has(sym)) symSectorBySym.set(sym, sec);
  }
  for (const [sym, items] of sidecarBySym.entries()) {
    const sec = symSectorBySym.get(sym);
    if (!sec) continue;
    for (const it of items) {
      pushSectorNews(sec, {
        publishedAt: it.publishedAt,
        headline: it.headline,
        category: it.category,
        sentiment: it.sentiment,
        isBearishWarning: it.isBearishWarning,
      });
    }
  }

  const bulkDealsBySym = new Map<
    string,
    Array<{
      date: string;
      buySell: 'BUY' | 'SELL' | 'UNVERIFIED';
      valueCr: number;
      verified: boolean;
    }>
  >();
  for (const deal of params.bulkDeals ?? []) {
    if (!deal || !isValidIsoCalendarDateFast(deal.date)) continue;
    if (asOfDate && deal.date > asOfDate) continue;
    const sym =
      resolveReadOnlyTickerAlias(deal.symbol) ?? (deal.symbol || '').trim().toUpperCase();
    if (!sym) continue;
    const list = bulkDealsBySym.get(sym) ?? [];
    list.push({
      date: deal.date,
      buySell: deal.buySell,
      valueCr: Number.isFinite(deal.valueCr) ? deal.valueCr : 0,
      verified: deal.verificationStatus !== 'UNVERIFIED',
    });
    bulkDealsBySym.set(sym, list);
  }

  const sectorSidecarByKey = new Map<
    string,
    {
      quadrant: string;
      earlyWarning: string;
      bearishWarningCount20d: number;
      asOfDate: string | null;
    }
  >();
  const rot = params.sectorRotationSidecar;
  if (rot && (!asOfDate || !rot.asOfDate || rot.asOfDate <= asOfDate)) {
    for (const sec of rot.sectors ?? []) {
      const secKey = normalizeSectorKey(sec.sector);
      if (!secKey) continue;
      sectorSidecarByKey.set(secKey, {
        quadrant: sec.quadrant,
        earlyWarning: sec.earlyWarning,
        bearishWarningCount20d: sec.bearishWarningCount20d,
        asOfDate: rot.asOfDate ?? null,
      });
    }
  }

  return {
    sidecarBySym,
    announcementsBySym,
    bulkDealsBySym,
    sectorTypedNewsByKey,
    sectorSidecarByKey,
    activeBearishWarningsBySym,
  };
}

function isBulkSidecarItem(item: CatalystSidecarItem): boolean {
  const cat = item.category.toUpperCase();
  if (
    cat === 'BULK_BLOCK_BUY' ||
    cat === 'BULK_BUY' ||
    cat === 'BLOCK_BUY' ||
    cat === 'VERIFIED_BULK_BUY'
  ) {
    return item.sentiment === 'BULLISH' && !item.isBearishWarning;
  }
  if (
    (cat === 'BULK_DEAL' || cat === 'BLOCK_DEAL' || cat === 'BULK_BLOCK') &&
    item.sentiment === 'BULLISH' &&
    !item.isBearishWarning
  ) {
    return true;
  }
  return false;
}

function isEarningsBeatSidecarItem(item: CatalystSidecarItem): boolean {
  const cat = item.category.toUpperCase();
  if (cat === 'EARNINGS_BEAT') return !item.isBearishWarning;
  if ((cat === 'EARNINGS_RESULTS' || cat === 'EARNINGS') && item.sentiment === 'BULLISH') {
    return !item.isBearishWarning;
  }
  const classified = classifyTypedNewsSentiment({
    headline: item.headline,
    category: item.category,
    sentiment: item.sentiment,
    isBearishWarning: item.isBearishWarning,
  });
  return classified.category === 'EARNINGS_BEAT';
}

function tradeMatchesCohort(
  trade: PitClosedTrade,
  tag: CatalystCohortTag,
  index: PitCatalystIndex,
  lookbackDays: number
): boolean {
  const windowStart = subtractDaysIso(trade.entryDate, lookbackDays);
  if (!windowStart) return false;

  if (tag === 'EARNINGS_BEAT') {
    const sidecarItems = (index.sidecarBySym.get(trade.symbol) ?? []).filter(
      (it) => it.publishedAt >= windowStart && it.publishedAt <= trade.entryDate
    );
    if (sidecarItems.some(isEarningsBeatSidecarItem)) return true;

    const anns = (index.announcementsBySym.get(trade.symbol) ?? []).filter(
      (a) => a.publishedAt >= windowStart && a.publishedAt <= trade.entryDate
    );
    if (anns.some((a) => a.isEarningsBeat)) return true;
    return false;
  }

  if (tag === 'BULK_BLOCK_BUY') {
    const deals = (index.bulkDealsBySym.get(trade.symbol) ?? []).filter(
      (d) => d.verified && d.date >= windowStart && d.date <= trade.entryDate
    );
    if (deals.length > 0) {
      let buyCr = 0;
      let sellCr = 0;
      let buyCount = 0;
      for (const d of deals) {
        if (d.buySell === 'BUY') {
          buyCr += d.valueCr;
          buyCount += 1;
        } else if (d.buySell === 'SELL') {
          sellCr += d.valueCr;
        }
      }
      if (buyCount > 0 && buyCr > sellCr) return true;
    }

    const sidecarItems = (index.sidecarBySym.get(trade.symbol) ?? []).filter(
      (it) => it.publishedAt >= windowStart && it.publishedAt <= trade.entryDate
    );
    return sidecarItems.some(isBulkSidecarItem);
  }

  // SECTOR_TAILWIND
  if (trade.inTop3Sector === true) {
    return true;
  }
  if (trade.sectorKey) {
    const secNews = (index.sectorTypedNewsByKey.get(trade.sectorKey) ?? []).filter(
      (n) => !n.isNoise && n.publishedAt >= windowStart && n.publishedAt <= trade.entryDate
    );
    if (secNews.length > 0) {
      const meanWeight = secNews.reduce((s, n) => s + n.weight, 0) / secNews.length;
      const warningsInWin = secNews.filter((n) => n.isBearishWarning).length;
      if (meanWeight >= 0.25 && warningsInWin === 0) return true;
    }

    const rotEntry = index.sectorSidecarByKey.get(trade.sectorKey);
    if (
      rotEntry &&
      trade.inTop3Sector !== false &&
      (rotEntry.quadrant === 'LEADING' || rotEntry.quadrant === 'IMPROVING') &&
      rotEntry.earlyWarning !== 'BEARISH_CATALYST_CLUSTER'
    ) {
      const ageFromAsOf = rotEntry.asOfDate
        ? diffCalendarDaysIso(trade.entryDate, rotEntry.asOfDate)
        : 0;
      if (ageFromAsOf !== null && ageFromAsOf >= 0 && ageFromAsOf <= 30) {
        return true;
      }
    }
  }
  return false;
}

function tradeHasPitBearishWarning(
  trade: PitClosedTrade,
  index: PitCatalystIndex,
  lookbackDays: number
): boolean {
  const windowStart = subtractDaysIso(trade.entryDate, lookbackDays);
  if (!windowStart) return false;
  const sidecarWarnings = (index.sidecarBySym.get(trade.symbol) ?? []).some(
    (it) =>
      it.isBearishWarning &&
      it.publishedAt >= windowStart &&
      it.publishedAt <= trade.entryDate
  );
  if (sidecarWarnings) return true;
  return (index.announcementsBySym.get(trade.symbol) ?? []).some(
    (a) =>
      a.isBearishWarning &&
      a.publishedAt >= windowStart &&
      a.publishedAt <= trade.entryDate
  );
}

function emptyEmaRegimeCounts(): Record<EmaRegimeBucket, number> {
  return {
    ABOVE_EMA44_ABOVE_EMA200: 0,
    ABOVE_EMA44_BELOW_EMA200: 0,
    BELOW_EMA44_ABOVE_EMA200: 0,
    BELOW_EMA44_BELOW_EMA200: 0,
    EMA200_UNAVAILABLE: 0,
  };
}

function evaluateSingleCohort(params: {
  tag: CatalystCohortTag;
  matchedTrades: PitClosedTrade[];
  quarantinedExcludedCount: number;
  unresolvedExcludedCount: number;
  prepCache: Map<string, PreparedSymbolHistory>;
  index: PitCatalystIndex;
  marketRegime: string | null;
  cfg: Required<CatalystShadowEvaluatorOptions>;
}): CatalystShadowCohortEvaluation {
  const { tag, matchedTrades, cfg, prepCache, index } = params;

  // Sort strictly chronologically by entryDate asc before 10-session per-(tag, symbol) dedup
  const sortedMatched = matchedTrades
    .slice()
    .sort((a, b) =>
      a.entryDate !== b.entryDate
        ? a.entryDate.localeCompare(b.entryDate)
        : a.symbol !== b.symbol
          ? a.symbol.localeCompare(b.symbol)
          : a.campaignId.localeCompare(b.campaignId)
    );

  const lastEntryBySym = new Map<string, string>();
  const dedupedTrades: PitClosedTrade[] = [];
  let deduplicatedOutCount = 0;

  for (const t of sortedMatched) {
    const prevDate = lastEntryBySym.get(t.symbol);
    if (prevDate) {
      const dist = resolveSessionDistance(t.symbol, prevDate, t.entryDate, prepCache);
      if (dist < cfg.dedupSessions) {
        deduplicatedOutCount += 1;
        continue;
      }
    }
    lastEntryBySym.set(t.symbol, t.entryDate);
    dedupedTrades.push(t);
  }

  const closedTradesCount = dedupedTrades.length;
  const distinctSessionsCount = new Set(dedupedTrades.map((t) => t.entryDate)).size;
  const samplePassed =
    closedTradesCount >= cfg.minClosedTrades &&
    distinctSessionsCount >= cfg.minDistinctSessions;

  // Gate 2: NSE delivery + slippage post-cost metrics
  const slippageRate = cfg.slippageBpsPerSide / 10_000;
  const pricedTrades: PricedClosedTrade[] = [];

  for (const t of dedupedTrades) {
    const effEntry = round2(t.entryPrice * (1 + slippageRate));
    const effExit = round2(Math.max(0.05, t.exitPrice * (1 - slippageRate)));
    const qty = Math.max(1, Math.floor(cfg.positionCapitalInr / effEntry));
    const metrics = calculatePaperTradeNetMetrics(effEntry, qty, effExit, t.stopLoss);
    const initialRiskInr = (t.entryPrice - t.stopLoss) * qty;
    const grossR = initialRiskInr > 0 ? round3(((t.exitPrice - t.entryPrice) * qty) / initialRiskInr) : 0;
    const netR = initialRiskInr > 0 ? round3(metrics.netPnlInr / initialRiskInr) : 0;
    pricedTrades.push({
      ...t,
      quantity: qty,
      grossPnlInr: round2((t.exitPrice - t.entryPrice) * qty),
      chargesInr: metrics.totalChargesInr,
      netPnlInr: metrics.netPnlInr,
      grossRMultiple: grossR,
      netRMultiple: netR,
    });
  }

  const wins = pricedTrades.filter((t) => t.netPnlInr > 0);
  const losses = pricedTrades.filter((t) => t.netPnlInr <= 0);
  const winsCount = wins.length;
  const lossesCount = losses.length;
  const winRatePct =
    closedTradesCount > 0 ? round2((winsCount / closedTradesCount) * 100) : null;

  const grossAvgR =
    closedTradesCount > 0
      ? round3(pricedTrades.reduce((s, t) => s + t.grossRMultiple, 0) / closedTradesCount)
      : null;
  const expectancyR =
    closedTradesCount > 0
      ? round3(pricedTrades.reduce((s, t) => s + t.netRMultiple, 0) / closedTradesCount)
      : null;
  const avgWinR =
    winsCount > 0
      ? round3(wins.reduce((s, t) => s + t.netRMultiple, 0) / winsCount)
      : null;
  const avgLossR =
    lossesCount > 0
      ? round3(losses.reduce((s, t) => s + Math.abs(t.netRMultiple), 0) / lossesCount)
      : null;

  const realizedRewardToRiskRatio =
    avgWinR !== null && avgLossR !== null && avgLossR > 0
      ? round2(avgWinR / avgLossR)
      : avgWinR !== null && lossesCount === 0 && closedTradesCount > 0
        ? round2(avgWinR)
        : null;

  const rrLabel =
    realizedRewardToRiskRatio !== null ? `R:R 1:${realizedRewardToRiskRatio.toFixed(2)}` : null;

  const grossWinInr = wins.reduce((s, t) => s + t.netPnlInr, 0);
  const grossLossInr = Math.abs(losses.reduce((s, t) => s + t.netPnlInr, 0));
  const profitFactor =
    closedTradesCount > 0 && winsCount > 0 && grossLossInr > 0
      ? round2(grossWinInr / grossLossInr)
      : null;

  const totalGrossPnlInr =
    closedTradesCount > 0 ? round2(pricedTrades.reduce((s, t) => s + t.grossPnlInr, 0)) : null;
  const totalChargesInr =
    closedTradesCount > 0 ? round2(pricedTrades.reduce((s, t) => s + t.chargesInr, 0)) : null;
  const totalNetPnlInr =
    closedTradesCount > 0 ? round2(pricedTrades.reduce((s, t) => s + t.netPnlInr, 0)) : null;

  const rewardRiskPassed =
    closedTradesCount > 0 &&
    realizedRewardToRiskRatio !== null &&
    realizedRewardToRiskRatio >= cfg.minRealizedR &&
    expectancyR !== null &&
    expectancyR > 0;

  // Gate 3: Chronological shadow equity drawdown & max consecutive losses
  const equityOrdered = pricedTrades
    .slice()
    .sort((a, b) =>
      a.exitDate !== b.exitDate
        ? a.exitDate.localeCompare(b.exitDate)
        : a.entryDate !== b.entryDate
          ? a.entryDate.localeCompare(b.entryDate)
          : a.symbol.localeCompare(b.symbol)
    );

  let equity = cfg.initialEquityInr;
  let peakEquity = cfg.initialEquityInr;
  let maxDdPct = 0;
  let currentLossStreak = 0;
  let maxConsecutiveLosses = 0;

  for (const t of equityOrdered) {
    equity += t.netPnlInr;
    if (equity > peakEquity) peakEquity = equity;
    if (peakEquity > 0) {
      const dd = ((peakEquity - equity) / peakEquity) * 100;
      if (dd > maxDdPct) maxDdPct = dd;
    }
    if (t.netPnlInr <= 0) {
      currentLossStreak += 1;
      if (currentLossStreak > maxConsecutiveLosses) {
        maxConsecutiveLosses = currentLossStreak;
      }
    } else {
      currentLossStreak = 0;
    }
  }

  const maxDrawdownPct = closedTradesCount > 0 ? round2(maxDdPct) : null;
  const endingEquityInr = closedTradesCount > 0 ? round2(equity) : null;
  const netReturnPct =
    closedTradesCount > 0 && endingEquityInr !== null
      ? round2(((endingEquityInr - cfg.initialEquityInr) / cfg.initialEquityInr) * 100)
      : null;

  const drawdownPassed =
    closedTradesCount > 0 && maxDrawdownPct !== null && maxDrawdownPct <= cfg.maxDrawdownPct;

  // Gate 4: EMA44/EMA200 regime coverage & sidecar BEARISH_WARNING / BEARISH_CATALYST_CLUSTER guardrail
  const emaRegimeCounts = emptyEmaRegimeCounts();
  let bearishWarningTradeCount = 0;
  const cohortSymbols = new Set<string>();
  const cohortSectorKeys = new Set<string>();

  for (const t of dedupedTrades) {
    emaRegimeCounts[t.emaRegime] += 1;
    cohortSymbols.add(t.symbol);
    if (t.sectorKey) cohortSectorKeys.add(t.sectorKey);
    if (tradeHasPitBearishWarning(t, index, cfg.lookbackDaysForTag)) {
      bearishWarningTradeCount += 1;
    }
  }

  const unavailableCount = emaRegimeCounts.EMA200_UNAVAILABLE;
  const ema200UnavailableShare =
    closedTradesCount > 0 ? round3(unavailableCount / closedTradesCount) : null;

  const knownCounts = (
    [
      emaRegimeCounts.ABOVE_EMA44_ABOVE_EMA200,
      emaRegimeCounts.ABOVE_EMA44_BELOW_EMA200,
      emaRegimeCounts.BELOW_EMA44_ABOVE_EMA200,
      emaRegimeCounts.BELOW_EMA44_BELOW_EMA200,
    ] as number[]
  ).filter((c) => c > 0);
  const distinctKnownRegimes = knownCounts.length;
  const knownTotal = knownCounts.reduce((s, c) => s + c, 0);
  const dominantKnownRegimeShare =
    knownTotal > 0 ? round3(Math.max(...knownCounts) / knownTotal) : null;

  let activeSidecarBearishWarningsCount = 0;
  for (const sym of cohortSymbols) {
    activeSidecarBearishWarningsCount += index.activeBearishWarningsBySym.get(sym) ?? 0;
  }

  const bearishCatalystClusterSectors: string[] = [];
  for (const secKey of cohortSectorKeys) {
    const rot = index.sectorSidecarByKey.get(secKey);
    if (rot && rot.earlyWarning === 'BEARISH_CATALYST_CLUSTER') {
      bearishCatalystClusterSectors.push(secKey);
    }
  }

  const downgradeReasons: string[] = [];
  if (closedTradesCount > 0) {
    if (ema200UnavailableShare !== null && ema200UnavailableShare > 0.5) {
      downgradeReasons.push(
        `EMA200_COVERAGE_INSUFFICIENT (${unavailableCount}/${closedTradesCount} lack EMA200 history)`
      );
    } else if (distinctKnownRegimes < 2 || (dominantKnownRegimeShare !== null && dominantKnownRegimeShare > 0.85)) {
      downgradeReasons.push(
        `SINGLE_REGIME_OVERFIT (distinctRegimes=${distinctKnownRegimes}, dominantShare=${dominantKnownRegimeShare ?? 'NA'})`
      );
    }
    if ((params.marketRegime || '').trim().toUpperCase() === 'HARD_STOP') {
      downgradeReasons.push('MARKET_REGIME_HARD_STOP');
    }
    if (
      bearishWarningTradeCount / closedTradesCount >= 0.15 ||
      activeSidecarBearishWarningsCount >= 2
    ) {
      downgradeReasons.push(
        `BEARISH_WARNING_SIDECAR (pitTrades=${bearishWarningTradeCount}, activeWarnings=${activeSidecarBearishWarningsCount})`
      );
    }
    if (bearishCatalystClusterSectors.length > 0) {
      downgradeReasons.push(
        `BEARISH_CATALYST_CLUSTER (${bearishCatalystClusterSectors.join(', ')})`
      );
    }
  }

  const regimeAndSidecarPassed = closedTradesCount > 0 && downgradeReasons.length === 0;

  let status: CatalystShadowStatus;
  let confidenceCapPct: number;
  let summaryReason: string;

  if (!samplePassed) {
    status = 'INSUFFICIENT_DATA';
    confidenceCapPct = 25;
    summaryReason = `INSUFFICIENT_DATA (cap <= 25%): ${closedTradesCount}/${cfg.minClosedTrades} closed trades, ${distinctSessionsCount}/${cfg.minDistinctSessions} distinct sessions (10-session dedup).`;
  } else if (!rewardRiskPassed || !drawdownPassed) {
    status = 'SHADOW_REJECTED';
    confidenceCapPct = 0;
    const fails: string[] = [];
    if (!rewardRiskPassed) {
      fails.push(
        `${rrLabel ?? 'R:R NA'} < 1:${cfg.minRealizedR.toFixed(2)} or expectancyR=${expectancyR ?? 'NA'}`
      );
    }
    if (!drawdownPassed) {
      fails.push(`maxDD=${maxDrawdownPct ?? 'NA'}% > ${cfg.maxDrawdownPct}%`);
    }
    summaryReason = `SHADOW_REJECTED (cap 0%): failed ${fails.join('; ')} over ${closedTradesCount} closed trades.`;
  } else if (!regimeAndSidecarPassed) {
    status = 'CONTEXT_ONLY';
    confidenceCapPct = 35;
    summaryReason = `CONTEXT_ONLY (cap <= 35%): passed sample/R:R/DD gates (${rrLabel}, expR=${expectancyR}, maxDD=${maxDrawdownPct}%), downgraded by ${downgradeReasons.join('; ')}.`;
  } else {
    status = 'SHADOW_CANDIDATE';
    confidenceCapPct = DEFAULT_SHADOW_CONFIDENCE_CAP_PCT;
    summaryReason = `SHADOW_CANDIDATE (readOnly, autoPromoteBlocked, cap <= 50%): n=${closedTradesCount} (${distinctSessionsCount} sessions), ${rrLabel}, expR=${expectancyR}, maxDD=${maxDrawdownPct}%, EMA44/EMA200 regimes=${distinctKnownRegimes}.`;
  }

  return {
    tag,
    status,
    readOnly: true,
    affectsScannerScore: false,
    affectsSlFloor: false,
    affectsPaperBuyGuards: false,
    autoPromoteBlocked: true,
    confidenceCapPct,
    gates: {
      sampleGate: {
        passed: samplePassed,
        closedTradesCount,
        minClosedTrades: cfg.minClosedTrades,
        distinctSessionsCount,
        minDistinctSessions: cfg.minDistinctSessions,
        dedupSessions: cfg.dedupSessions,
        deduplicatedOutCount,
        quarantinedExcludedCount: params.quarantinedExcludedCount,
        unresolvedExcludedCount: params.unresolvedExcludedCount,
      },
      rewardRiskGate: {
        passed: rewardRiskPassed,
        minRealizedR: cfg.minRealizedR,
        winsCount,
        lossesCount,
        winRatePct,
        grossAvgR,
        avgWinR,
        avgLossR,
        realizedRewardToRiskRatio,
        rrLabel,
        expectancyR,
        profitFactor,
        totalGrossPnlInr,
        totalChargesInr,
        totalNetPnlInr,
      },
      drawdownGate: {
        passed: drawdownPassed,
        maxDrawdownPct,
        maxDrawdownLimitPct: cfg.maxDrawdownPct,
        maxConsecutiveLosses,
        startingEquityInr: cfg.initialEquityInr,
        endingEquityInr,
        netReturnPct,
      },
      regimeAndSidecarGate: {
        passed: regimeAndSidecarPassed,
        emaRegimeCounts,
        ema200UnavailableShare,
        distinctKnownRegimes,
        dominantKnownRegimeShare,
        bearishWarningTradeCount,
        activeSidecarBearishWarningsCount,
        bearishCatalystClusterSectors,
        downgradeReasons,
      },
    },
    summaryReason,
  };
}

/**
 * Strictly read-only evaluator for catalyst-backed shadow strategies
 * (`EARNINGS_BEAT`, `BULK_BLOCK_BUY`, `SECTOR_TAILWIND`) against all 4 promotion gates.
 * Never mutates input rows, live scanner scores, SL floors, or Paper BUY guards.
 */
export function evaluateCatalystShadowStrategies(
  params: EvaluateCatalystShadowParams
): CatalystShadowEvaluationReport {
  const cfg: Required<CatalystShadowEvaluatorOptions> = {
    minClosedTrades: params.options?.minClosedTrades ?? DEFAULT_MIN_CLOSED_TRADES,
    minDistinctSessions: params.options?.minDistinctSessions ?? DEFAULT_MIN_DISTINCT_SESSIONS,
    dedupSessions: params.options?.dedupSessions ?? DEFAULT_DEDUP_SESSIONS,
    minRealizedR: params.options?.minRealizedR ?? DEFAULT_MIN_REALIZED_R,
    maxDrawdownPct: params.options?.maxDrawdownPct ?? DEFAULT_MAX_DRAWDOWN_PCT,
    lookbackDaysForTag: params.options?.lookbackDaysForTag ?? DEFAULT_TAG_LOOKBACK_DAYS,
    positionCapitalInr: params.options?.positionCapitalInr ?? DEFAULT_POSITION_CAPITAL_INR,
    initialEquityInr: params.options?.initialEquityInr ?? DEFAULT_SHADOW_EQUITY_INR,
    slippageBpsPerSide: params.options?.slippageBpsPerSide ?? DEFAULT_SLIPPAGE_BPS_PER_SIDE,
  };

  const rawAsOf = typeof params.asOfDate === 'string' ? params.asOfDate.trim() : '';
  const asOfDate = rawAsOf && isValidIsoCalendarDateFast(rawAsOf) ? rawAsOf : null;

  const prepCache = new Map<string, PreparedSymbolHistory>();
  const pitClosedTrades: PitClosedTrade[] = [];
  let quarantinedExcludedCount = 0;
  let unresolvedExcludedCount = 0;

  for (const row of params.logbookRows ?? []) {
    if (!row) continue;
    const rawSym = (row.symbol || '').trim().toUpperCase();
    if (!rawSym) continue;
    const sym = resolveReadOnlyTickerAlias(rawSym) ?? rawSym;

    if (HARD_QUARANTINED_SYMBOLS.has(sym) || HARD_QUARANTINED_SYMBOLS.has(rawSym)) {
      quarantinedExcludedCount += 1;
      continue;
    }

    if (row.observationState !== 'ENTRY_TRIGGERED') {
      unresolvedExcludedCount += 1;
      continue;
    }

    const entryDate =
      extractStrictIso(row.entryTriggerDate) ?? extractStrictIso(row.radarDetectedDate);
    if (!entryDate || (asOfDate && entryDate > asOfDate)) {
      unresolvedExcludedCount += 1;
      continue;
    }

    const entryPrice = finitePos(row.entryTriggerPrice) ?? finitePos(row.detectClosePrice);
    const stopLoss = finitePos(row.stopLoss);
    if (entryPrice === null || stopLoss === null || stopLoss >= entryPrice) {
      unresolvedExcludedCount += 1;
      continue;
    }

    const prep = prepareSymbolHistory(sym, params.historyBySymbol, asOfDate, prepCache);
    if (prep.quarantined) {
      quarantinedExcludedCount += 1;
      continue;
    }

    const exitDetails = resolveExitDetails(
      row,
      entryDate,
      entryPrice,
      stopLoss,
      asOfDate,
      prep
    );
    if (!exitDetails) {
      unresolvedExcludedCount += 1;
      continue;
    }

    let emaRegime: EmaRegimeBucket = 'EMA200_UNAVAILABLE';
    const entryBarIdx = findBarIdxOnOrBefore(prep.bars, entryDate);
    if (entryBarIdx >= 0 && prep.bars[entryBarIdx].date === entryDate) {
      emaRegime = classifyEmaRegime(
        entryPrice,
        prep.ema44[entryBarIdx],
        prep.ema200[entryBarIdx]
      );
    }

    pitClosedTrades.push({
      campaignId: row.campaignId || `${sym}-${entryDate}`,
      symbol: sym,
      sector: (row.sector || '').trim(),
      sectorKey: normalizeSectorKey(row.sector),
      entryDate,
      exitDate: exitDetails.exitDate,
      entryPrice,
      exitPrice: exitDetails.exitPrice,
      stopLoss,
      inTop3Sector: row.shadowFilterTags?.inTop3Sector ?? null,
      emaRegime,
    });
  }

  const index = buildPitCatalystIndex(params);
  const cohorts = {} as Record<CatalystCohortTag, CatalystShadowCohortEvaluation>;
  const summaryCounts = {
    shadowCandidate: 0,
    contextOnly: 0,
    shadowRejected: 0,
    insufficientData: 0,
  };

  for (const tag of CATALYST_COHORT_TAGS) {
    const matchedTrades = pitClosedTrades.filter((t) =>
      tradeMatchesCohort(t, tag, index, cfg.lookbackDaysForTag)
    );
    const evaluation = evaluateSingleCohort({
      tag,
      matchedTrades,
      quarantinedExcludedCount,
      unresolvedExcludedCount,
      prepCache,
      index,
      marketRegime: params.marketRegime ?? null,
      cfg,
    });
    cohorts[tag] = evaluation;
    if (evaluation.status === 'SHADOW_CANDIDATE') summaryCounts.shadowCandidate += 1;
    else if (evaluation.status === 'CONTEXT_ONLY') summaryCounts.contextOnly += 1;
    else if (evaluation.status === 'SHADOW_REJECTED') summaryCounts.shadowRejected += 1;
    else summaryCounts.insufficientData += 1;
  }

  return {
    version: CATALYST_SHADOW_EVALUATOR_VERSION,
    readOnly: true,
    affectsScannerScore: false,
    affectsSlFloor: false,
    affectsPaperBuyGuards: false,
    autoPromoteBlocked: true,
    confidenceCapPct: DEFAULT_SHADOW_CONFIDENCE_CAP_PCT,
    asOfDate,
    evaluatedAtUtc: new Date().toISOString(),
    thresholds: {
      minClosedTrades: cfg.minClosedTrades,
      minDistinctSessions: cfg.minDistinctSessions,
      dedupSessions: cfg.dedupSessions,
      minRealizedR: cfg.minRealizedR,
      maxDrawdownPct: cfg.maxDrawdownPct,
      lookbackDaysForTag: cfg.lookbackDaysForTag,
      slippageBpsPerSide: cfg.slippageBpsPerSide,
    },
    cohorts,
    summaryCounts,
  };
}
