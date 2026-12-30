import crypto from 'node:crypto';
import { isValidIsoCalendarDateFast } from './isoDateUtil.ts';
import { resolveReadOnlyTickerAlias } from './catalystSidecar.ts';
import { toIstDateIso } from './liveFetcher.ts';
import type {
  LiveSectorRotationResponse,
  MarketAnnouncementItem,
  SectorSentimentItem,
} from '../src/types/trading.ts';

export type TypedNewsSentimentCategory =
  | 'ORDER_WIN'
  | 'EARNINGS_BEAT'
  | 'UPGRADE_GUIDANCE'
  | 'BULLISH_CATALYST'
  | 'BEARISH_WARNING'
  | 'EARNINGS_MISS'
  | 'BEARISH_RISK'
  | 'PR_NOISE'
  | 'NEUTRAL_MATERIAL';

export type SectorRotationQuadrant = 'LEADING' | 'IMPROVING' | 'WEAKENING' | 'LAGGING';

export type SectorEarlyWarningSignal =
  | 'BREAKOUT_ROTATION_WATCH'
  | 'DISTRIBUTION_DRAG_WATCH'
  | 'BEARISH_CATALYST_CLUSTER'
  | 'NONE';

export const TYPED_SENTIMENT_WEIGHTS: Readonly<Record<TypedNewsSentimentCategory, number>> = {
  ORDER_WIN: 1.0,
  EARNINGS_BEAT: 0.9,
  UPGRADE_GUIDANCE: 0.6,
  BULLISH_CATALYST: 0.4,
  NEUTRAL_MATERIAL: 0,
  PR_NOISE: 0,
  BEARISH_RISK: -0.5,
  EARNINGS_MISS: -0.85,
  BEARISH_WARNING: -1.2,
};

export interface RawNewsSentimentInput {
  symbol?: string | null;
  ticker?: string | null;
  companyName?: string | null;
  sector?: string | null;
  headline?: string | null;
  summary?: string | null;
  publishedAt?: string | null;
  publishedAtUtc?: string | null;
  publishedIstLabel?: string | null;
  date?: string | null;
  category?: string | null;
  type?: string | null;
  sentiment?: string | null;
  isBearishWarning?: boolean;
  source?: string | null;
  url?: string | null;
  sourceVerification?: 'OFFICIAL_PRIMARY' | 'INDEPENDENT_CORROBORATED' | 'UNVERIFIED' | null;
}

export interface NormalizedTypedNewsItem {
  id: string;
  symbol: string;
  sector: string | null;
  publishedAt: string; // YYYY-MM-DD
  headline: string;
  category: TypedNewsSentimentCategory;
  weight: number;
  isNoise: boolean;
  isBearishWarning: boolean;
  source: string;
  sourceRank: number;
  url: string | null;
  publishedAtUtc?: string | null;
  sourceVerification?: 'OFFICIAL_PRIMARY' | 'INDEPENDENT_CORROBORATED' | 'UNVERIFIED';
}

export interface TypedNewsSentimentResult {
  readOnly: true;
  affectsScannerScore: false;
  affectsSlFloor: false;
  asOfDate: string | null;
  rawCount: number;
  dedupedCount: number;
  excludedPitCount: number;
  noiseCount: number;
  materialCount: number;
  warningsCount: number;
  items: NormalizedTypedNewsItem[];
  topDrivers: NormalizedTypedNewsItem[];
  bySymbol: Record<string, NormalizedTypedNewsItem[]>;
  bySector: Record<string, NormalizedTypedNewsItem[]>;
}

export interface SectorRotationSidecarInputRow {
  sector: string;
  rsScorePct?: number | null; // e.g., relative strength / 1M return delta vs NIFTY or sector blend
  emaRegime?: string | null; // e.g., BULLISH / UP / STAGE2 / SIDEWAYS / BEARISH / DOWN
  primaryChangePct?: number | null;
  breadthPct?: number | null; // 0..100
  avgDeliveryPct?: number | null; // 0..100
  deliveryHitsCount?: number | null;
  existingQuadrant?: string | null;
}

export interface SectorRotationSidecarEntry {
  sector: string;
  quadrant: SectorRotationQuadrant;
  earlyWarning: SectorEarlyWarningSignal;
  compositeScore: number | null;
  momentumDelta: number | null;
  rsScorePct: number | null;
  primaryChangePct: number | null;
  emaRegime: string | null;
  breadthPct: number | null;
  avgDeliveryPct: number | null;
  deliveryHitsCount: number | null;
  sentiment5dMean: number | null;
  sentiment20dMean: number | null;
  sentimentDelta5dVs20d: number | null;
  materialCount5d: number;
  materialCount20d: number;
  bearishWarningCount20d: number;
  prNoiseFilteredCount: number;
  dataCompleteness: 'COMPLETE' | 'PARTIAL' | 'LIMITED';
  topCatalystDrivers: Array<{
    symbol: string;
    category: TypedNewsSentimentCategory;
    weight: number;
    publishedAt: string;
    headline: string;
    source?: string;
    sourceUrl?: string | null;
    publishedAtUtc?: string | null;
    sourceVerification?: 'OFFICIAL_PRIMARY' | 'INDEPENDENT_CORROBORATED' | 'UNVERIFIED';
  }>;
}

export interface SectorRotationSidecarReport {
  version: 'sector-rotation-sidecar-1.0';
  readOnly: true;
  affectsScannerScore: false;
  affectsSlFloor: false;
  asOfDate: string | null;
  sentimentSummary: {
    rawCount: number;
    dedupedCount: number;
    excludedPitCount: number;
    noiseCount: number;
    materialCount: number;
    warningsCount: number;
  };
  summaryCounts: {
    leading: number;
    improving: number;
    weakening: number;
    lagging: number;
  };
  sectors: SectorRotationSidecarEntry[];
  topCatalystDrivers: Array<{
    symbol: string;
    sector: string | null;
    category: TypedNewsSentimentCategory;
    weight: number;
    publishedAt: string;
    headline: string;
    source?: string;
    sourceUrl?: string | null;
    publishedAtUtc?: string | null;
    sourceVerification?: 'OFFICIAL_PRIMARY' | 'INDEPENDENT_CORROBORATED' | 'UNVERIFIED';
  }>;
}

/** Reject malformed persisted sidecar snapshots before shadow-evaluation consumers inspect nested fields. */
export function isValidSectorRotationSidecarReport(value: unknown): value is SectorRotationSidecarReport {
  const record = (v: unknown): v is Record<string, unknown> => Boolean(v && typeof v === 'object' && !Array.isArray(v));
  const finite = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
  const nullableFinite = (v: unknown) => v === null || finite(v);
  const validDriver = (driver: unknown) => record(driver) && typeof driver.symbol === 'string' && typeof driver.category === 'string' && finite(driver.weight) && typeof driver.publishedAt === 'string' && typeof driver.headline === 'string';
  if (!record(value) || value.version !== 'sector-rotation-sidecar-1.0' || value.readOnly !== true || value.affectsScannerScore !== false || value.affectsSlFloor !== false) return false;
  if (!(value.asOfDate === null || (typeof value.asOfDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.asOfDate)))) return false;
  const sentimentSummary = value.sentimentSummary;
  if (!record(sentimentSummary) || !['rawCount', 'dedupedCount', 'excludedPitCount', 'noiseCount', 'materialCount', 'warningsCount'].every((key) => Number.isInteger(sentimentSummary[key]) && (sentimentSummary[key] as number) >= 0)) return false;
  const summaryCounts = value.summaryCounts;
  if (!record(summaryCounts) || !['leading', 'improving', 'weakening', 'lagging'].every((key) => Number.isInteger(summaryCounts[key]) && (summaryCounts[key] as number) >= 0)) return false;
  const sectors = value.sectors;
  if (!Array.isArray(sectors) || !sectors.every((sector) => record(sector) && typeof sector.sector === 'string' && typeof sector.quadrant === 'string' && typeof sector.earlyWarning === 'string' && ['COMPLETE', 'PARTIAL', 'LIMITED'].includes(String(sector.dataCompleteness)) && ['compositeScore', 'momentumDelta', 'rsScorePct', 'primaryChangePct', 'breadthPct', 'avgDeliveryPct', 'deliveryHitsCount', 'sentiment5dMean', 'sentiment20dMean', 'sentimentDelta5dVs20d'].every((key) => nullableFinite(sector[key])) && ['materialCount5d', 'materialCount20d', 'bearishWarningCount20d', 'prNoiseFilteredCount'].every((key) => Number.isInteger(sector[key]) && (sector[key] as number) >= 0) && Array.isArray(sector.topCatalystDrivers) && sector.topCatalystDrivers.every(validDriver))) return false;
  const topCatalystDrivers = value.topCatalystDrivers;
  return Array.isArray(topCatalystDrivers) && topCatalystDrivers.every(validDriver);
}


const PR_NOISE_PATTERNS = [
  /\b(wins?\s+(?:an?\s+)?award|best\s+employer|great\s+place\s+to\s+work|csr\s+(?:initiative|activity)|sustainability\s+award)\b/i,
  /\b(press\s+release|media\s+release|newspaper\s+publication|newspaper\s+advertisement|corrigendum)\b/i,
  /\b(webinar|podcast|fireside\s+chat|panel\s+discussion|summit|keynote|conference\s+call\s+invite|investor\s+meet\s+intimation)\b/i,
  /\b(trading\s+window\s+closure|closure\s+of\s+trading\s+window|loss\s+of\s+share\s+certificate|duplicate\s+share\s+certificate)\b/i,
  /\b(agm\s+notice|egm\s+notice|postal\s+ballot\s+notice|record\s+date\s+intimation|book\s+closure)\b/i,
  /\b(brand\s+campaign|sponsorship|launches?\s+new\s+ad|tv\s+commercial|ambassador|thought\s+leadership)\b/i,
];

const BEARISH_WARNING_PATTERNS = [
  /\b(bearish[_\s]warning|risk[_\s]alert)\b/i,
  /\b(sebi\s+(?:order|notice|penalty|investigation|action|bar|ban))\b/i,
  /\b(penalty|fine\s+of|fined|show\s+cause)\b/i,
  /\b(it\s+raid|ed\s+search|enforcement\s+directorate|summons|cbi|arrested)\b/i,
  /\b(fraud|default(?:ed|s)?|insolvency|nclt|bankruptcy|forensic\s+audit)\b/i,
  /\b(plant\s+shutdown|production\s+halt|fire\s+at|explosion|accident\s+at|strike)\b/i,
  /\b(auditor\s+resign|cfo\s+resign|ceo\s+resign|md\s+resign|whistleblower)\b/i,
  /\b(usfda\s+warning|warning\s+letter|import\s+alert|form\s+483|oai)\b/i,
  /\b(rating\s+downgrade|downgraded)\b/i,
];

const EARNINGS_MISS_PATTERNS = [
  /\b(earnings?\s+miss|misses?\s+(?:estimates?|expectations?)|profit\s+(?:slumps?|drops?|declines?|falls?|plunges?))\b/i,
  /\b(net\s+loss|loss\s+widens?|pat\s+(?:down|falls?|declines?)|margin\s+(?:collapse|contracts?|compression)|revenue\s+declines?)\b/i,
];

const ORDER_WIN_PATTERNS = [
  /\b(order[_\s]win|bags?\s+(?:order|contract|deal|project)|wins?\s+(?:order|contract|tender|mandate))\b/i,
  /\b(secures?\s+(?:order|contract|deal|mandate)|awarded\s+(?:contract|order|epc|tender)|letter\s+of\s+award|loa\s+worth|work\s+order)\b/i,
];

const EARNINGS_BEAT_PATTERNS = [
  /\b(earnings?\s+beat|beats?\s+(?:estimates?|expectations?)|strong\s+q[1-4]|blockbuster\s+q[1-4])\b/i,
  /\b(profit\s+(?:jumps?|surges?|soars?|doubles?|rises?|grows?|up\s+\d+%)|pat\s+(?:jumps?|surges?|up\s+\d+%))\b/i,
  /\b(record\s+(?:revenue|profit|ebitda|quarter)|ebitda\s+margin\s+expands?)\b/i,
];

const UPGRADE_GUIDANCE_PATTERNS = [
  /\b(raises?\s+guidance|guidance\s+hike|upgrade[sd]?\s+to\s+buy|rating\s+upgrade|outperform\s+rating|target\s+raised)\b/i,
];

const BULLISH_CATALYST_PATTERNS = [
  /\b(capex|capacity\s+expansion|new\s+plant|joint\s+venture|strategic\s+acquisition|buyback|bonus\s+issue|stock\s+split|promoter\s+buy|fii\s+buy|usfda\s+approval|zero\s+observations|eip)\b/i,
];

const BEARISH_RISK_PATTERNS = [
  /\b(margin\s+pressure|guidance\s+cut|lowers?\s+guidance|downgrade\s+to\s+sell|pledge\s+increase|stake\s+sale\s+by\s+promoter|litigation|regulatory\s+scrutiny|tariff\s+hit|headwind|delay\s+in\s+project)\b/i,
];

function finiteOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function extractStrictIsoDate(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const m = /^(\d{4}-\d{2}-\d{2})(?:$|T|\s)/.exec(trimmed);
  if (m && isValidIsoCalendarDateFast(m[1])) {
    return m[1];
  }
  const ms = Date.parse(trimmed);
  if (Number.isFinite(ms)) {
    const iso = toIstDateIso(new Date(ms));
    return isValidIsoCalendarDateFast(iso) ? iso : null;
  }
  return null;
}

function subtractDaysIso(asOfIso: string, days: number): string {
  const [y, m, d] = asOfIso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() - days);
  return dt.toISOString().slice(0, 10);
}

function normalizeTitleFingerprint(headline: string): string {
  const norm = headline
    .toUpperCase()
    .replace(/\b(LIMITED|LTD|INDIA|PRIVATE|PVT|NSE|BSE|UPDATE|FILING|REUTERS|BLOOMBERG|CNBC|ET)\b/g, ' ')
    .replace(/[^A-Z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return crypto.createHash('sha256').update(norm).digest('hex').slice(0, 16);
}

function sourceCredibilityRank(source: string): number {
  const s = source.toUpperCase();
  if (s.includes('NSE') || s.includes('BSE') || s.includes('FILING')) return 4;
  if (s.includes('BRIDGE') || s.includes('SIDECAR') || s.includes('BULK')) return 3;
  if (s.includes('NEWS') || s.includes('ECONOMIC') || s.includes('MINT') || s.includes('REUTERS')) return 2;
  return 1;
}

export function classifyTypedNewsSentiment(input: {
  headline: string;
  summary?: string | null;
  category?: string | null;
  sentiment?: string | null;
  isBearishWarning?: boolean;
}): { category: TypedNewsSentimentCategory; weight: number; isNoise: boolean; isBearishWarning: boolean } {
  const rawCat = String(input.category ?? '').trim().toUpperCase();
  const rawSent = String(input.sentiment ?? '').trim().toUpperCase();
  const text = `${input.headline || ''} ${input.summary || ''}`.trim();

  // Highest priority: explicit or pattern-detected bearish warnings
  if (
    input.isBearishWarning === true ||
    rawCat === 'BEARISH_WARNING' ||
    rawCat === 'RISK_ALERT' ||
    BEARISH_WARNING_PATTERNS.some((re) => re.test(text))
  ) {
    return {
      category: 'BEARISH_WARNING',
      weight: TYPED_SENTIMENT_WEIGHTS.BEARISH_WARNING,
      isNoise: false,
      isBearishWarning: true,
    };
  }

  // Material earnings miss / order win / earnings beat take precedence over generic PR fluff words
  if (rawCat === 'EARNINGS_MISS' || EARNINGS_MISS_PATTERNS.some((re) => re.test(text))) {
    return {
      category: 'EARNINGS_MISS',
      weight: TYPED_SENTIMENT_WEIGHTS.EARNINGS_MISS,
      isNoise: false,
      isBearishWarning: false,
    };
  }

  if (rawCat === 'ORDER_WIN' || ORDER_WIN_PATTERNS.some((re) => re.test(text))) {
    return {
      category: 'ORDER_WIN',
      weight: TYPED_SENTIMENT_WEIGHTS.ORDER_WIN,
      isNoise: false,
      isBearishWarning: false,
    };
  }

  if (rawCat === 'EARNINGS_BEAT' || EARNINGS_BEAT_PATTERNS.some((re) => re.test(text))) {
    return {
      category: 'EARNINGS_BEAT',
      weight: TYPED_SENTIMENT_WEIGHTS.EARNINGS_BEAT,
      isNoise: false,
      isBearishWarning: false,
    };
  }

  if (
    rawCat === 'PR_NOISE' ||
    rawCat === 'NOISE' ||
    rawCat === 'ROUTINE_COMPLIANCE' ||
    PR_NOISE_PATTERNS.some((re) => re.test(text))
  ) {
    return {
      category: 'PR_NOISE',
      weight: TYPED_SENTIMENT_WEIGHTS.PR_NOISE,
      isNoise: true,
      isBearishWarning: false,
    };
  }

  if (rawCat === 'UPGRADE_GUIDANCE' || UPGRADE_GUIDANCE_PATTERNS.some((re) => re.test(text))) {
    return {
      category: 'UPGRADE_GUIDANCE',
      weight: TYPED_SENTIMENT_WEIGHTS.UPGRADE_GUIDANCE,
      isNoise: false,
      isBearishWarning: false,
    };
  }

  if (
    rawCat === 'BEARISH_RISK' ||
    rawSent === 'BEARISH' ||
    rawSent === 'NEGATIVE' ||
    BEARISH_RISK_PATTERNS.some((re) => re.test(text))
  ) {
    return {
      category: 'BEARISH_RISK',
      weight: TYPED_SENTIMENT_WEIGHTS.BEARISH_RISK,
      isNoise: false,
      isBearishWarning: false,
    };
  }

  if (
    rawCat === 'BULLISH_CATALYST' ||
    rawCat === 'BULLISH_NEWS' ||
    rawSent === 'BULLISH' ||
    rawSent === 'POSITIVE' ||
    BULLISH_CATALYST_PATTERNS.some((re) => re.test(text))
  ) {
    return {
      category: 'BULLISH_CATALYST',
      weight: TYPED_SENTIMENT_WEIGHTS.BULLISH_CATALYST,
      isNoise: false,
      isBearishWarning: false,
    };
  }

  return {
    category: 'NEUTRAL_MATERIAL',
    weight: TYPED_SENTIMENT_WEIGHTS.NEUTRAL_MATERIAL,
    isNoise: false,
    isBearishWarning: false,
  };
}

export function normalizeTypedNewsSentiment(
  rawItems: ReadonlyArray<RawNewsSentimentInput>,
  options?: {
    asOfDate?: string | null;
    sectorBySymbol?: ReadonlyMap<string, string> | Record<string, string>;
    maxTopDrivers?: number;
  }
): TypedNewsSentimentResult {
  const rawAsOf = typeof options?.asOfDate === 'string' ? options.asOfDate.trim() : '';
  const asOfDate = rawAsOf && isValidIsoCalendarDateFast(rawAsOf) ? rawAsOf : null;
  const maxTopDrivers = options?.maxTopDrivers ?? 6;

  const lookupSector = (symbol: string, explicitSector?: string | null): string | null => {
    const exp = typeof explicitSector === 'string' ? explicitSector.trim() : '';
    if (exp) return exp;
    const map = options?.sectorBySymbol;
    if (!map) return null;
    if (map instanceof Map) return map.get(symbol)?.trim() || null;
    const rec = (map as Record<string, string>)[symbol];
    return typeof rec === 'string' && rec.trim() ? rec.trim() : null;
  };

  let excludedPitCount = 0;
  const dedupeMap = new Map<string, NormalizedTypedNewsItem>();

  for (const raw of rawItems) {
    if (!raw || typeof raw !== 'object') continue;
    const headline = String(raw.headline ?? '').trim();
    if (!headline) continue;

    const publishedAt = extractStrictIsoDate(
      raw.publishedAt ?? raw.publishedAtUtc ?? raw.date ?? raw.publishedIstLabel
    );
    if (!publishedAt || (asOfDate && publishedAt > asOfDate)) {
      excludedPitCount++;
      continue;
    }

    const rawSym = String(raw.symbol ?? raw.ticker ?? raw.companyName ?? '').trim();
    const symbol = resolveReadOnlyTickerAlias(rawSym, headline) ?? 'MARKET';
    const sector = lookupSector(symbol, raw.sector);
    const source = String(raw.source ?? 'Catalyst Feed').trim();
    const srcRank = sourceCredibilityRank(source);
    const classified = classifyTypedNewsSentiment({
      headline,
      summary: raw.summary,
      category: raw.category ?? raw.type,
      sentiment: raw.sentiment,
      isBearishWarning: raw.isBearishWarning,
    });

    const dedupeKey = `${symbol}|${publishedAt}|${normalizeTitleFingerprint(headline)}`;
    const candidate: NormalizedTypedNewsItem = {
      id: dedupeKey,
      symbol,
      sector,
      publishedAt,
      headline,
      category: classified.category,
      weight: classified.weight,
      isNoise: classified.isNoise,
      isBearishWarning: classified.isBearishWarning,
      source,
      sourceRank: srcRank,
      url: (() => {
        try {
          const url = new URL(String(raw.url ?? ''));
          return url.protocol === 'https:' && !url.username && !url.password && url.href.length <= 2048 ? url.toString() : null;
        } catch { return null; }
      })(),
      publishedAtUtc: typeof raw.publishedAtUtc === 'string' && Number.isFinite(Date.parse(raw.publishedAtUtc))
        ? new Date(raw.publishedAtUtc).toISOString() : null,
      sourceVerification: raw.sourceVerification ?? 'UNVERIFIED',
    };

    const existing = dedupeMap.get(dedupeKey);
    if (!existing) {
      dedupeMap.set(dedupeKey, candidate);
    } else {
      const replaceByRank = candidate.sourceRank > existing.sourceRank;
      const replaceBySignal =
        candidate.sourceRank === existing.sourceRank &&
        Math.abs(candidate.weight) > Math.abs(existing.weight);
      if (replaceByRank || replaceBySignal) {
        dedupeMap.set(dedupeKey, {
          ...candidate,
          sector: candidate.sector ?? existing.sector,
          url: candidate.url ?? existing.url,
        });
      } else if (!existing.sector && candidate.sector) {
        dedupeMap.set(dedupeKey, { ...existing, sector: candidate.sector });
      }
    }
  }

  const items = Array.from(dedupeMap.values()).sort((a, b) => {
    if (a.publishedAt !== b.publishedAt) return b.publishedAt.localeCompare(a.publishedAt);
    if (Math.abs(b.weight) !== Math.abs(a.weight)) return Math.abs(b.weight) - Math.abs(a.weight);
    return a.symbol.localeCompare(b.symbol);
  });

  const bySymbol: Record<string, NormalizedTypedNewsItem[]> = {};
  const bySector: Record<string, NormalizedTypedNewsItem[]> = {};
  let noiseCount = 0;
  let materialCount = 0;
  let warningsCount = 0;

  for (const it of items) {
    if (it.isNoise) {
      noiseCount++;
    } else {
      materialCount++;
    }
    if (it.isBearishWarning) warningsCount++;
    if (!bySymbol[it.symbol]) bySymbol[it.symbol] = [];
    bySymbol[it.symbol].push(it);
    if (it.sector) {
      if (!bySector[it.sector]) bySector[it.sector] = [];
      bySector[it.sector].push(it);
    }
  }

  const topDrivers = items
    .filter((it) => !it.isNoise && it.weight !== 0)
    .sort((a, b) => {
      if (a.isBearishWarning !== b.isBearishWarning) return a.isBearishWarning ? -1 : 1;
      if (Math.abs(b.weight) !== Math.abs(a.weight)) return Math.abs(b.weight) - Math.abs(a.weight);
      return b.publishedAt.localeCompare(a.publishedAt);
    })
    .slice(0, maxTopDrivers);

  return {
    readOnly: true,
    affectsScannerScore: false,
    affectsSlFloor: false,
    asOfDate,
    rawCount: rawItems.length,
    dedupedCount: items.length,
    excludedPitCount,
    noiseCount,
    materialCount,
    warningsCount,
    items,
    topDrivers,
    bySymbol,
    bySector,
  };
}

function scoreEmaRegime(regimeRaw: string | null | undefined): number | null {
  const r = String(regimeRaw ?? '').trim().toUpperCase();
  if (!r || r === 'UNAVAILABLE') return null;
  if (/(BULL|UP|STAGE2|STRONG|LEADING|POSITIVE|ACCUM)/.test(r)) return 1;
  if (/(BEAR|DOWN|WEAK|LAGGING|NEGATIVE|DIST)/.test(r)) return -1;
  if (/(SIDE|FLAT|NEUTRAL|CHOP|IMPROV|BASE|CONSOL)/.test(r)) return 0;
  return null;
}

function meanSentiment(items: ReadonlyArray<NormalizedTypedNewsItem>): number | null {
  const material = items.filter((it) => !it.isNoise);
  if (material.length === 0) return null;
  const sum = material.reduce((acc, it) => acc + it.weight, 0);
  return round3(sum / material.length);
}

export function buildSectorRotationSidecar(params: {
  asOfDate: string | null;
  sectors: ReadonlyArray<SectorRotationSidecarInputRow>;
  sentiment: TypedNewsSentimentResult;
}): SectorRotationSidecarReport {
  const rawAsOf = typeof params.asOfDate === 'string' ? params.asOfDate.trim() : '';
  const asOfDate = rawAsOf && isValidIsoCalendarDateFast(rawAsOf) ? rawAsOf : params.sentiment.asOfDate;
  const win5Start = asOfDate ? subtractDaysIso(asOfDate, 4) : null;
  const win20Start = asOfDate ? subtractDaysIso(asOfDate, 19) : null;

  // Case-insensitive lookup for sector news buckets
  const sectorNewsLower = new Map<string, NormalizedTypedNewsItem[]>();
  for (const [secName, list] of Object.entries(params.sentiment.bySector)) {
    const key = secName.trim().toLowerCase();
    const prev = sectorNewsLower.get(key) ?? [];
    sectorNewsLower.set(key, [...prev, ...list]);
  }

  const sectorEntries: SectorRotationSidecarEntry[] = [];
  const counts = { leading: 0, improving: 0, weakening: 0, lagging: 0 };

  for (const row of params.sectors) {
    const sector = String(row.sector ?? '').trim();
    if (!sector) continue;

    const secItems = sectorNewsLower.get(sector.toLowerCase()) ?? [];
    const prNoiseFilteredCount = secItems.filter((it) => it.isNoise).length;
    const materialItems = secItems.filter((it) => !it.isNoise);

    const items5d =
      win5Start && asOfDate
        ? materialItems.filter((it) => it.publishedAt >= win5Start && it.publishedAt <= asOfDate)
        : [];
    const items20d =
      win20Start && asOfDate
        ? materialItems.filter((it) => it.publishedAt >= win20Start && it.publishedAt <= asOfDate)
        : [];

    const sentiment5dMean = meanSentiment(items5d);
    const sentiment20dMean = meanSentiment(items20d);
    const sentimentDelta5dVs20d =
      sentiment5dMean !== null && sentiment20dMean !== null
        ? round3(sentiment5dMean - sentiment20dMean)
        : null;
    const bearishWarningCount20d = items20d.filter((it) => it.isBearishWarning).length;

    const rsScorePct = finiteOrNull(row.rsScorePct);
    const primaryChangePct = finiteOrNull(row.primaryChangePct);
    const breadthPct = finiteOrNull(row.breadthPct);
    const avgDeliveryPct = finiteOrNull(row.avgDeliveryPct);
    const deliveryHitsCount = finiteOrNull(row.deliveryHitsCount);
    const emaRegime = row.emaRegime?.trim() || row.existingQuadrant?.trim() || null;

    // Composite strength score in [-100, 100] built strictly from available non-null signals
    const strengthParts: Array<{ value: number; weight: number }> = [];
    const rsBase = rsScorePct ?? primaryChangePct;
    if (rsBase !== null) {
      strengthParts.push({ value: clamp(rsBase * 18, -100, 100), weight: 0.38 });
    }
    const emaNum = scoreEmaRegime(emaRegime);
    if (emaNum !== null) {
      strengthParts.push({ value: emaNum * 75, weight: 0.22 });
    }
    if (breadthPct !== null) {
      strengthParts.push({ value: clamp((breadthPct - 50) * 2.2, -100, 100), weight: 0.2 });
    }
    if (avgDeliveryPct !== null) {
      strengthParts.push({ value: clamp((avgDeliveryPct - 45) * 3.0, -100, 100), weight: 0.1 });
    } else if (deliveryHitsCount !== null) {
      strengthParts.push({ value: clamp((deliveryHitsCount - 2) * 20, -60, 60), weight: 0.1 });
    }
    if (sentiment20dMean !== null) {
      strengthParts.push({ value: clamp(sentiment20dMean * 60, -100, 100), weight: 0.1 });
    }

    const totalStrengthWeight = strengthParts.reduce((s, p) => s + p.weight, 0);
    const compositeScore =
      totalStrengthWeight > 0
        ? round1(strengthParts.reduce((s, p) => s + p.value * p.weight, 0) / totalStrengthWeight)
        : null;

    // Momentum delta combining 5d vs 20d sentiment shift + short-term RS/change velocity
    const momentumParts: Array<{ value: number; weight: number }> = [];
    if (sentimentDelta5dVs20d !== null) {
      momentumParts.push({ value: clamp(sentimentDelta5dVs20d * 2.0, -1, 1), weight: 0.6 });
    }
    if (primaryChangePct !== null) {
      momentumParts.push({ value: clamp(primaryChangePct / 2.5, -1, 1), weight: 0.4 });
    } else if (rsScorePct !== null) {
      momentumParts.push({ value: clamp(rsScorePct / 5.0, -1, 1), weight: 0.4 });
    }
    const totalMomWeight = momentumParts.reduce((s, p) => s + p.weight, 0);
    const momentumDelta =
      totalMomWeight > 0
        ? round3(momentumParts.reduce((s, p) => s + p.value * p.weight, 0) / totalMomWeight)
        : null;

    const existingQ = String(row.existingQuadrant ?? '').trim().toUpperCase();
    let quadrant: SectorRotationQuadrant;
    if (compositeScore !== null && momentumDelta !== null) {
      if (compositeScore >= 10 && momentumDelta >= 0) {
        quadrant = 'LEADING';
      } else if (compositeScore >= 10 && momentumDelta < 0) {
        quadrant = 'WEAKENING';
      } else if (momentumDelta > 0 || (sentimentDelta5dVs20d !== null && sentimentDelta5dVs20d >= 0.25 && compositeScore >= -15)) {
        quadrant = 'IMPROVING';
      } else {
        quadrant = 'LAGGING';
      }
    } else if (
      existingQ === 'LEADING' ||
      existingQ === 'IMPROVING' ||
      existingQ === 'WEAKENING' ||
      existingQ === 'LAGGING'
    ) {
      quadrant = existingQ;
    } else if (compositeScore !== null) {
      quadrant = compositeScore >= 15 ? 'LEADING' : compositeScore >= 0 ? 'IMPROVING' : 'LAGGING';
    } else {
      quadrant = 'LAGGING';
    }

    counts[quadrant.toLowerCase() as keyof typeof counts]++;

    let earlyWarning: SectorEarlyWarningSignal = 'NONE';
    if (bearishWarningCount20d >= 2 || (bearishWarningCount20d >= 1 && (sentimentDelta5dVs20d ?? 0) <= -0.3)) {
      earlyWarning = 'BEARISH_CATALYST_CLUSTER';
    } else if (quadrant === 'IMPROVING' && (sentimentDelta5dVs20d ?? 0) >= 0.25) {
      earlyWarning = 'BREAKOUT_ROTATION_WATCH';
    } else if (quadrant === 'WEAKENING' && ((sentimentDelta5dVs20d ?? 0) <= -0.25 || (breadthPct !== null && breadthPct < 45))) {
      earlyWarning = 'DISTRIBUTION_DRAG_WATCH';
    }

    const presentSignals =
      (rsBase !== null ? 1 : 0) +
      (emaNum !== null ? 1 : 0) +
      (breadthPct !== null ? 1 : 0) +
      (avgDeliveryPct !== null || deliveryHitsCount !== null ? 1 : 0) +
      (sentimentDelta5dVs20d !== null ? 1 : 0);
    const dataCompleteness: SectorRotationSidecarEntry['dataCompleteness'] =
      presentSignals >= 4 ? 'COMPLETE' : presentSignals >= 2 ? 'PARTIAL' : 'LIMITED';

    const topDrivers = materialItems
      .filter((it) => it.weight !== 0)
      .sort((a, b) => {
        if (a.isBearishWarning !== b.isBearishWarning) return a.isBearishWarning ? -1 : 1;
        if (Math.abs(b.weight) !== Math.abs(a.weight)) return Math.abs(b.weight) - Math.abs(a.weight);
        return b.publishedAt.localeCompare(a.publishedAt);
      })
      .slice(0, 3)
      .map((it) => ({
        symbol: it.symbol,
        category: it.category,
        weight: it.weight,
        publishedAt: it.publishedAt,
        headline: it.headline,
        source: it.source,
        sourceUrl: it.url,
        publishedAtUtc: it.publishedAtUtc ?? null,
        sourceVerification: it.sourceVerification ?? 'UNVERIFIED',
      }));

    sectorEntries.push({
      sector,
      quadrant,
      earlyWarning,
      compositeScore,
      momentumDelta,
      rsScorePct,
      primaryChangePct,
      emaRegime,
      breadthPct,
      avgDeliveryPct,
      deliveryHitsCount,
      sentiment5dMean,
      sentiment20dMean,
      sentimentDelta5dVs20d,
      materialCount5d: items5d.length,
      materialCount20d: items20d.length,
      bearishWarningCount20d,
      prNoiseFilteredCount,
      dataCompleteness,
      topCatalystDrivers: topDrivers,
    });
  }

  sectorEntries.sort((a, b) => {
    if (a.compositeScore === null && b.compositeScore === null) return a.sector.localeCompare(b.sector);
    if (a.compositeScore === null) return 1;
    if (b.compositeScore === null) return -1;
    return b.compositeScore - a.compositeScore;
  });

  return {
    version: 'sector-rotation-sidecar-1.0',
    readOnly: true,
    affectsScannerScore: false,
    affectsSlFloor: false,
    asOfDate,
    sentimentSummary: {
      rawCount: params.sentiment.rawCount,
      dedupedCount: params.sentiment.dedupedCount,
      excludedPitCount: params.sentiment.excludedPitCount,
      noiseCount: params.sentiment.noiseCount,
      materialCount: params.sentiment.materialCount,
      warningsCount: params.sentiment.warningsCount,
    },
    summaryCounts: counts,
    sectors: sectorEntries,
    topCatalystDrivers: params.sentiment.topDrivers.slice(0, 5).map((it) => ({
      symbol: it.symbol,
      sector: it.sector,
      category: it.category,
      weight: it.weight,
      publishedAt: it.publishedAt,
      headline: it.headline,
      source: it.source,
      sourceUrl: it.url,
      publishedAtUtc: it.publishedAtUtc ?? null,
      sourceVerification: it.sourceVerification ?? 'UNVERIFIED',
    })),
  };
}

export function buildSectorRotationSidecarFromSources(params: {
  asOfDate: string | null;
  liveSectorSnapshot?: LiveSectorRotationResponse | null;
  eodSectorSentiment?: ReadonlyArray<SectorSentimentItem> | null;
  announcements?: ReadonlyArray<MarketAnnouncementItem> | null;
  catalystSidecarItems?: ReadonlyArray<RawNewsSentimentInput> | null;
  sectorBySymbol?: ReadonlyMap<string, string> | Record<string, string>;
}): SectorRotationSidecarReport {
  const eodBySector = new Map(
    (params.eodSectorSentiment ?? []).map((s) => [s.sector, s] as const)
  );

  const sectorRows: SectorRotationSidecarInputRow[] = [];
  if (params.liveSectorSnapshot?.available && params.liveSectorSnapshot.items.length > 0) {
    for (const item of params.liveSectorSnapshot.items) {
      const eod = eodBySector.get(item.sector);
      const emaRegime =
        eod?.regime ||
        item.rrgQuadrant ||
        (typeof eod?.aboveEma21Pct === 'number'
          ? eod.aboveEma21Pct >= 60
            ? 'BULLISH'
            : eod.aboveEma21Pct <= 40
              ? 'BEARISH'
              : 'SIDEWAYS'
          : null);
      sectorRows.push({
        sector: item.sector,
        rsScorePct: finiteOrNull(item.relativeToNiftyPct ?? eod?.sectorReturn1mPct ?? item.effectiveBlendedChangePct ?? item.changePct),
        primaryChangePct: finiteOrNull(item.effectiveBlendedChangePct ?? item.changePct),
        emaRegime,
        breadthPct: finiteOrNull(eod?.breadthPct),
        avgDeliveryPct: finiteOrNull(eod?.avgDeliveryPct),
        deliveryHitsCount: finiteOrNull(eod?.delivExpandingUp),
        existingQuadrant: item.rrgQuadrant ?? eod?.rrgQuadrant ?? null,
      });
    }
  } else if (params.eodSectorSentiment && params.eodSectorSentiment.length > 0) {
    for (const sec of params.eodSectorSentiment) {
      sectorRows.push({
        sector: sec.sector,
        rsScorePct: finiteOrNull(sec.sectorReturn1mPct ?? sec.avg5dReturnPct ?? sec.avgChangePct),
        primaryChangePct: finiteOrNull(sec.avgChangePct),
        emaRegime:
          sec.regime ||
          (typeof sec.aboveEma21Pct === 'number'
            ? sec.aboveEma21Pct >= 60
              ? 'BULLISH'
              : sec.aboveEma21Pct <= 40
                ? 'BEARISH'
                : 'SIDEWAYS'
            : null),
        breadthPct: finiteOrNull(sec.breadthPct),
        avgDeliveryPct: finiteOrNull(sec.avgDeliveryPct),
        deliveryHitsCount: finiteOrNull(sec.delivExpandingUp),
        existingQuadrant: sec.rrgQuadrant ?? null,
      });
    }
  }

  const rawNews: RawNewsSentimentInput[] = [];
  for (const it of params.catalystSidecarItems ?? []) {
    rawNews.push(it);
  }
  for (const a of params.announcements ?? []) {
    rawNews.push({
      symbol: a.symbol,
      companyName: a.companyName,
      sector: a.sector,
      headline: a.headline,
      publishedAtUtc: a.publishedAtUtc,
      publishedIstLabel: a.publishedIstLabel,
      category: a.category,
      sentiment: a.sentiment,
      source: a.exchange || a.source || 'FILING',
      url: a.attachmentUrl ?? null,
      sourceVerification: a.verified === true && (a.source === 'NSE_FILING' || a.source === 'BSE_FILING')
        ? 'OFFICIAL_PRIMARY' : 'UNVERIFIED',
    });
  }

  const sentiment = normalizeTypedNewsSentiment(rawNews, {
    asOfDate: params.asOfDate,
    sectorBySymbol: params.sectorBySymbol,
  });

  return buildSectorRotationSidecar({
    asOfDate: params.asOfDate,
    sectors: sectorRows,
    sentiment,
  });
}

export function formatSectorRotationSidecarHinglishBlock(
  report: SectorRotationSidecarReport | null | undefined,
  maxSectors = 4,
  maxDrivers = 3
): string[] {
  if (!report) return [];
  const lines: string[] = [
    `• सेक्टर रोटेशन अर्ली-वॉर्निंग (केवल पठन हेतु | L:${report.summaryCounts.leading} I:${report.summaryCounts.improving} W:${report.summaryCounts.weakening} Lg:${report.summaryCounts.lagging} | शोर फ़िल्टर: ${report.sentimentSummary.noiseCount}):`,
  ];
  for (const sec of report.sectors.slice(0, maxSectors)) {
    const deltaStr =
      sec.sentimentDelta5dVs20d !== null
        ? `${sec.sentimentDelta5dVs20d >= 0 ? '+' : ''}${sec.sentimentDelta5dVs20d.toFixed(2)}`
        : 'N/A';
    const ew = sec.earlyWarning !== 'NONE' ? ` | ${sec.earlyWarning}` : '';
    lines.push(`  - ${sec.sector} [${sec.quadrant}] Sent Δ5v20:${deltaStr}${ew}`);
  }
  if (report.topCatalystDrivers.length > 0) {
    lines.push('  प्रमुख कैटेलिस्ट (केवल संदर्भ, SL अपरिवर्तित):');
    for (const d of report.topCatalystDrivers.slice(0, maxDrivers)) {
      const w = d.weight > 0 ? `+${d.weight.toFixed(1)}` : d.weight.toFixed(1);
      const snip = d.headline.length > 72 ? `${d.headline.slice(0, 69)}...` : d.headline;
      lines.push(`    · ${d.symbol} [${d.category} ${w}]: ${snip}`);
    }
  }
  return lines;
}
