import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BSE, NSEClient } from 'nse-bse-api';
import type {
  AnnouncementMaterialCategory,
  AnnouncementSourceMeta,
  MarketAnnouncementItem,
  MarketAnnouncementsResponse,
  MarketSessionWindow,
  PricedInStatus,
  RadarLogbookEntry,
  ScreenerRow,
  SectorSympathyPeer,
  SectorWeekendCatalystSummary,
  SwingRadarItem,
} from '../../src/types/trading.ts';
import type { InstitutionalFootprintRecord } from '../../src/types/institutionalFootprint.ts';
import { atomicWriteJsonSync, readJsonSafe } from '../filePersistence.ts';
import { classifyNewsHeadline } from '../newsIntelligence.ts';
import { toIstDateIso } from '../liveFetcher.ts';
import { resolveReadOnlyTickerAlias } from '../catalystSidecar.ts';
import {
  AnnouncementCircuitBreaker,
  collectActiveShortlistSymbols,
  computeEventAgeHours,
  isPublishedOnOrBeforeAsOfDate,
  runShortlistAnnouncementFallbackChain,
  sanitizeFeedError,
  structuredCatalystToMarketAnnouncementItem,
  type StructuredCatalystItem,
} from '../shortlistCatalystNormalizer.ts';
import { getIndianMarketSessionInfo } from '../../src/utils/swingRadarLivePace.ts';

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const CACHE_TTL_OPEN_MS = 10 * 60 * 1000;
const CACHE_TTL_CLOSED_MS = 20 * 60 * 1000;
const DEGRADED_CACHE_TTL_MS = 2 * 60 * 1000;

const RSS_NEWS_FEEDS = [
  {
    name: 'Economic Times Markets',
    url: 'https://economictimes.indiatimes.com/markets/rssfeeds/1977021501.cms',
  },
  {
    name: 'Business Standard Markets',
    url: 'https://www.business-standard.com/rss/markets-106.rss',
  },
  {
    name: 'LiveMint Markets',
    url: 'https://www.livemint.com/rss/markets',
  },
];

let sharedNseClient: NSEClient | null = null;
function getNseClient(): NSEClient {
  if (!sharedNseClient) {
    const cookieDir = path.join(os.tmpdir(), 'nse-bse-api-cache');
    fs.mkdirSync(cookieDir, { recursive: true });
    sharedNseClient = new NSEClient(cookieDir, {
      server: true,
      timeout: 7000,
    });
  }
  return sharedNseClient;
}

let sharedBseClient: BSE | null = null;
function getBseClient(): BSE {
  if (!sharedBseClient) {
    const dlDir = path.join(os.tmpdir(), 'nse-bse-api-cache');
    fs.mkdirSync(dlDir, { recursive: true });
    sharedBseClient = new BSE({
      downloadFolder: dlDir,
      timeout: 7000,
    });
  }
  return sharedBseClient;
}

function getCacheFilePath(rootDir = process.cwd()): string {
  return path.join(rootDir, 'data', 'research', 'market_announcements_cache.json');
}

function toIstDateObj(date: Date): Date {
  return new Date(date.getTime() + IST_OFFSET_MS);
}

function formatIstLabel(date: Date): string {
  const ist = toIstDateObj(date);
  const y = ist.getUTCFullYear();
  const m = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const d = String(ist.getUTCDate()).padStart(2, '0');
  const hh = String(ist.getUTCHours()).padStart(2, '0');
  const mm = String(ist.getUTCMinutes()).padStart(2, '0');
  return `${y}-${m}-${d} ${hh}:${mm} IST`;
}

export function computeWeekendLookbackWindow(now = new Date()): {
  fromDate: Date;
  toDate: Date;
  sessionWindow: MarketSessionWindow;
  windowLabel: string;
} {
  const session = getIndianMarketSessionInfo(now);
  const istNow = toIstDateObj(now);
  const dow = istNow.getUTCDay(); // 0 Sun, 1 Mon, ..., 5 Fri, 6 Sat
  const mins = istNow.getUTCHours() * 60 + istNow.getUTCMinutes();

  // If Saturday, Sunday, or Monday before/during pre-open (<09:15 IST),
  // walk back to Friday 15:00 IST so all post-close weekend announcements are captured cleanly.
  if (dow === 6 || dow === 0 || (dow === 1 && mins < 9 * 60 + 15)) {
    const daysBackToFriday = dow === 6 ? 1 : dow === 0 ? 2 : 3;
    const fridayIst = new Date(istNow.getTime() - daysBackToFriday * 86_400_000);
    // Construct Friday 15:00 IST in UTC (= 09:30 UTC)
    const friday1500UtcMs =
      Date.UTC(
        fridayIst.getUTCFullYear(),
        fridayIst.getUTCMonth(),
        fridayIst.getUTCDate(),
        9,
        30,
        0
      );
    const fromDate = new Date(friday1500UtcMs);
    const windowLabel =
      dow === 1
        ? 'Weekend + Monday Pre-Open Window (Fri 15:00 IST -> Now)'
        : 'Weekend Off-Market Window (Fri 15:00 IST -> Now)';
    return {
      fromDate,
      toDate: now,
      sessionWindow: session.sessionWindow,
      windowLabel,
    };
  }

  // Weekday: 72-hour rolling catalyst window
  const fromDate = new Date(now.getTime() - 72 * 60 * 60 * 1000);
  return {
    fromDate,
    toDate: now,
    sessionWindow: session.sessionWindow,
    windowLabel:
      session.sessionWindow === 'PRE_MARKET'
        ? 'Pre-Market + Last 72h Exchange Filings'
        : session.sessionWindow === 'OPEN'
          ? 'Live Intraday + Last 72h Exchange Filings'
          : 'Post-Market + Last 72h Exchange Filings',
  };
}

export function isTimestampWeekendOrOffMarketIst(date: Date): boolean {
  const ist = toIstDateObj(date);
  const dow = ist.getUTCDay();
  if (dow === 0 || dow === 6) return true;
  const mins = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  // Before 09:15 IST or after/at 15:30 IST is off-market
  return mins < 9 * 60 + 15 || mins >= 15 * 60 + 30;
}

const ROUTINE_COMPLIANCE_REGEX =
  /\b(trading\s+window\s+clos|closure\s+of\s+trading\s+window|postal\s+ballot|e[- ]voting|scrutinizer|loss\s+of\s+share\s+certificate|duplicate\s+share\s+certificate|reg(?:ulation)?\.?\s*74\s*\(\s*5\s*\)|reg(?:ulation)?\.?\s*39\s*\(\s*3\s*\)|investor\s+(?:meet|presentation|conference|call)\s+intimation|schedule\s+of\s+analyst|intimation\s+of\s+board\s+meeting|notice\s+of\s+(?:agm|egm|annual\s+general\s+meeting)|corrigendum\s+to\s+notice|change\s+in\s+rta|newspaper\s+publication|audio\s+recording|transcript\s+of\s+(?:earnings|analyst|investor)|credit\s+rating\s+reaffirm|reaffirm(?:s|ed)\s+rating|compliance\s+certificate)\b/i;

const ORDER_WIN_REGEX =
  /\b(order\s+win|wins?\s+(?:[\w-]+\s+){0,3}(?:order|letter\s+of\s+award|loa)\b(?!\s+book)|bag(?:s|ged)\s+(?:an?\s+)?(?:(?:[\w-]+\s+){0,3})(?:order|letter\s+of\s+award|loa)\b(?!\s+book)|secur(?:e|es|ed)\s+(?:an?\s+)?(?:(?:[\w-]+\s+){0,3})?(?:work\s+order|purchase\s+order|letter\s+of\s+award|loa|order|contract)|receiv(?:ed|es)\s+(?:an?\s+)?(?:order|work\s+order|purchase\s+order|letter\s+of\s+award|loa)|awards?\s+(?:an?\s+)?(?:letter\s+of\s+award|loa)|issues?\s+(?:an?\s+)?(?:letter\s+of\s+award|loa)|(?:letter\s+of\s+award|loa)\s+(?:issued|awarded)\s+to|contract\s+win|awarded\s+contract|tender\s+win)\b/i;

const UNCONFIRMED_AWARD_STATUS_REGEX =
  /\b(?:pending|await(?:s|ing|ed)|expect(?:s|ed)(?:\s+to\s+receive)?|expected|likely\s+to\s+receive|not\s+yet\s+(?:issued|received|awarded)|yet\s+to\s+(?:receive|get|be\s+issued))\b.{0,50}\b(?:letter\s+of\s+award|loa)\b|\b(?:letter\s+of\s+award|loa)\b.{0,50}\b(?:pending|awaited|expected|not\s+yet\s+issued|not\s+yet\s+received)\b/i;

const ORDER_BOOK_STATUS_REGEX =
  /\b(?:order\s+book|(?:pending|outstanding|unexecuted)\s+(?:(?:purchase|work)\s+)?orders?)\b/i;

const UNCONFIRMED_TENDER_STATUS_REGEX =
  /\b(?:l\s*-?\s*1|lowest)\s+bidder\b/i;

const EXISTING_ORDER_REFERENCE_REGEX =
  /\b(?:has|have|holds?|holding|existing|prior|previous|pending|outstanding|unexecuted)\b.{0,60}\b(?:work\s+|purchase\s+)?orders?\b|\b(?:work\s+|purchase\s+)?orders?\b.{0,60}\b(?:prior|previous|existing|earlier|old)\b/i;

const EARNINGS_REGEX =
  /\b(financial\s+results|quarterly\s+results|q[1-4]\s*(?:fy\d+)?\s*(?:results|profit|pat|ebitda|revenue)|unaudited\s+financial|audited\s+financial|net\s+profit|net\s+loss|profit\s+(?:jumps|surges|rises|falls|drops)|pat\s+(?:up|down|rises|jumps)|guidance|earnings\s+beat|earnings\s+miss)\b/i;

const MA_CAPEX_REGEX =
  /\b(acqui(?:re|res|red|sition)|merger|amalgamation|demerger|joint\s+venture|\bjv\b|mou\b|memorandum\s+of\s+understanding|capex|capacity\s+expansion|greenfield|commissioning|commercial\s+production|new\s+plant|stake\s+(?:sale|purchase|acquisition)|fund\s+rais|qip\b|preferential\s+allotment)\b/i;

const REGULATORY_FDA_REGEX =
  /\b(usfda|us\s*fda|eir\b|vAI\b|oai\b|import\s+alert|form\s*483|warning\s+letter|regulatory\s+approval|dcgi|dgca|patent\s+grant|rbi\s+(?:approval|directive|restriction|embargo)|license\s+grant|clearance\s+received)\b/i;

const DIVIDEND_BUYBACK_REGEX =
  /\b(buyback|buy[- ]back|bonus\s+share|bonus\s+issue|stock\s+split|sub[- ]?division\s+of\s+(?:equity\s+)?shares|special\s+dividend|interim\s+dividend|final\s+dividend|dividend\s+of\s+rs\.?|dividend\s+declared)\b/i;

const POLICY_TARIFF_REGEX =
  /\b(gst\s+(?:rate|cut|hike|council)|customs\s+duty|import\s+duty|export\s+duty|anti[- ]?dumping|pli\s+scheme|tariff|subsidy|ministry|cabinet\s+approv|government\s+policy|sebi\s+circular|rbi\s+(?:policy|rate|repo|crr))\b/i;

const RISK_ALERT_REGEX =
  /\b(fraud|auditor\s+resign|resignation\s+of\s+(?:the\s+)?(?:statutory\s+|internal\s+|secretarial\s+|joint\s+)?(?:auditor|md|ceo|cfo|managing\s+director|chief\s+financial\s+officer)|sebi\s+(?:order|notice|penalty)|show[- ]?cause\s+notice|ed\s+raid|cbi|insolvency|nclt|default\s+on\s+loan|credit\s+rating\s+downgrade|downgraded\s+to|pledge\s+invoked|penalty\s+of\s+rs|tax\s+demand|fire\s+incident|plant\s+shutdown)\b/i;

export function classifyCorporateAnnouncement(
  headline: string,
  detail = '',
  subjectHint = ''
): {
  category: AnnouncementMaterialCategory;
  sentiment: 'POSITIVE' | 'NEGATIVE' | 'NEUTRAL';
  isRoutineCompliance: boolean;
  materialScore: number;
} {
  const combined = `${headline} ${detail}`.replace(/\s+/g, ' ').trim();
  const hint = (subjectHint || '').toLowerCase();

  // First check material signals so real filings mentioning "board meeting outcome: buyback" are NOT discarded
  const hasMaterialRisk = RISK_ALERT_REGEX.test(combined);
  // A backlog/pending balance or tender-stage L1 status is not a confirmed award.
  const hasUnconfirmedOrderStatus =
    (ORDER_BOOK_STATUS_REGEX.test(combined) ||
      UNCONFIRMED_TENDER_STATUS_REGEX.test(combined) ||
      EXISTING_ORDER_REFERENCE_REGEX.test(combined) ||
      UNCONFIRMED_AWARD_STATUS_REGEX.test(combined)) &&
    !ORDER_WIN_REGEX.test(combined);
  const hasOrderWin = !hasUnconfirmedOrderStatus && ORDER_WIN_REGEX.test(combined);
  const hasRegulatory = REGULATORY_FDA_REGEX.test(combined);
  const hasMaCapex = MA_CAPEX_REGEX.test(combined);
  const hasDividendBuyback = DIVIDEND_BUYBACK_REGEX.test(combined);
  const hasEarnings = EARNINGS_REGEX.test(combined);
  const hasPolicy = POLICY_TARIFF_REGEX.test(combined);

  const hasActualEarningsOutcome =
    /\b(net\s+profit|net\s+loss|profit\s+(?:jumps|surges|rises|falls|drops)|pat\s+(?:up|down|rises|jumps)|guidance|earnings\s+beat|earnings\s+miss|unaudited\s+financial\s+results\s+(?:approved|for\s+the)|audited\s+financial\s+results\s+(?:approved|for\s+the)|outcome\s+of\s+board\s+meeting)\b/i.test(
      combined
    );

  const hasAnyMaterialKeyword =
    hasMaterialRisk ||
    hasOrderWin ||
    hasRegulatory ||
    hasMaCapex ||
    hasDividendBuyback ||
    hasActualEarningsOutcome ||
    (!ROUTINE_COMPLIANCE_REGEX.test(combined) && hasEarnings) ||
    hasPolicy;

  const isRoutine =
    !hasAnyMaterialKeyword &&
    (ROUTINE_COMPLIANCE_REGEX.test(combined) ||
      /\b(board meeting intimation|trading window|shareholders meeting|loss of share)\b/i.test(hint));

  if (isRoutine) {
    return {
      category: 'ROUTINE_COMPLIANCE',
      sentiment: 'NEUTRAL',
      isRoutineCompliance: true,
      materialScore: 10,
    };
  }

  const newsCls = classifyNewsHeadline(combined, { kind: 'ANNOUNCEMENT' });

  let category: AnnouncementMaterialCategory = 'GENERAL_CORP';
  let baseScore = 45;

  if (hasMaterialRisk || newsCls.isRiskAlert) {
    category = 'RISK_ALERT';
    baseScore = 92;
  } else if (hasOrderWin) {
    category = 'ORDER_WIN';
    baseScore = 90;
  } else if (hasRegulatory) {
    category = 'REGULATORY_FDA';
    baseScore = 85;
  } else if (hasMaCapex) {
    category = 'M_AND_A_CAPEX';
    baseScore = 82;
  } else if (hasDividendBuyback) {
    category = 'DIVIDEND_BUYBACK';
    baseScore = 76;
  } else if (hasEarnings) {
    category = 'EARNINGS_RESULTS';
    baseScore = 78;
  } else if (hasPolicy) {
    category = 'POLICY_TARIFF';
    baseScore = 72;
  }

  // Bonus weight when concrete monetary figure (Rs. X Cr / Crore / Million / USD) appears
  if (/\b(?:rs\.?|inr|\$|usd)\s*[\d,.]+\s*(?:cr|crore|million|billion|mn|bn)\b/i.test(combined)) {
    baseScore = Math.min(98, baseScore + 6);
  }

  let sentiment: 'POSITIVE' | 'NEGATIVE' | 'NEUTRAL' = newsCls.sentiment;
  if (category === 'ORDER_WIN' && sentiment === 'NEUTRAL') {
    sentiment = 'POSITIVE';
  }
  if (hasUnconfirmedOrderStatus && category !== 'ORDER_WIN') {
    // Existing/backlog order references are not evidence of a newly awarded contract.
    sentiment = 'NEUTRAL';
  }
  if (category === 'RISK_ALERT') {
    sentiment = newsCls.negatedRiskCleared ? 'POSITIVE' : 'NEGATIVE';
  }
  if (
    category === 'REGULATORY_FDA' &&
    /\b(import\s+alert|form\s*483|warning\s+letter|oai\b|suspension|rejected)\b/i.test(combined)
  ) {
    sentiment = 'NEGATIVE';
  } else if (
    category === 'REGULATORY_FDA' &&
    /\b(approval|eir\b|clearance|patent\s+grant|vAI\b|final\s+approval)\b/i.test(combined)
  ) {
    sentiment = 'POSITIVE';
  }

  return {
    category,
    sentiment,
    isRoutineCompliance: false,
    materialScore: baseScore,
  };
}

export function resolveMarketAnnouncementClassificationBasis(
  item: Pick<StructuredCatalystItem, 'verified' | 'sourceTier' | 'catalystType'>
): 'LOCAL_CORPORATE_ANNOUNCEMENT_RULES' | 'UNAVAILABLE' {
  return item.verified &&
    (item.sourceTier === 'NSE_ANNOUNCEMENTS' || item.sourceTier === 'BSE_ANNOUNCEMENTS') &&
    item.catalystType !== 'BULK_BLOCK_DEAL'
    ? 'LOCAL_CORPORATE_ANNOUNCEMENT_RULES'
    : 'UNAVAILABLE';
}

export function evaluatePricedInStatus(params: {
  row: ScreenerRow | undefined;
  isWeekendOrOffMarket: boolean;
  sentiment: 'POSITIVE' | 'NEGATIVE' | 'NEUTRAL';
}): { status: PricedInStatus; note: string } {
  const { row, isWeekendOrOffMarket, sentiment } = params;
  if (!row) {
    return {
      status: 'NO_PRICE_DATA',
      note: 'Symbol outside NSE EQ Screener baseline — check live chart',
    };
  }

  const chg = row.changePct;
  const distEma21 =
    row.ema21 && row.ema21 > 0
      ? Number((((row.closePrice - row.ema21) / row.ema21) * 100).toFixed(2))
      : null;

  if (isWeekendOrOffMarket) {
    if (sentiment === 'POSITIVE' && chg !== null && chg >= 4.5 && distEma21 !== null && distEma21 >= 6.0) {
      return {
        status: 'ALREADY_PRICED_IN',
        note: `Pre-news Friday run (+${chg.toFixed(1)}%, +${distEma21}% above EMA21) — watch for gap exhaustion`,
      };
    }
    return {
      status: 'FRESH_CATALYST',
      note:
        chg !== null
          ? `Off-market release (${chg >= 0 ? '+' : ''}${chg.toFixed(1)}% Fri close) — market yet to price in; verify 09:08 IEP`
          : 'Off-market release — market yet to price in; verify 09:08 IEP',
    };
  }

  if (sentiment === 'POSITIVE') {
    if ((chg !== null && chg >= 5.0) || (distEma21 !== null && distEma21 >= 7.0)) {
      return {
        status: 'ALREADY_PRICED_IN',
        note: `Already moved strongly (${chg !== null ? `+${chg.toFixed(1)}%` : ''}${distEma21 !== null ? `, +${distEma21}% vs EMA21` : ''}) — do not chase`,
      };
    }
    return {
      status: 'FRESH_CATALYST',
      note: 'Controlled reaction inside normal band — watch follow-through volume',
    };
  }

  if (sentiment === 'NEGATIVE') {
    if (chg !== null && chg <= -5.0) {
      return {
        status: 'ALREADY_PRICED_IN',
        note: `Already sold off ${chg.toFixed(1)}% in latest session — wait for base stabilization`,
      };
    }
    return {
      status: 'WATCH_CONFIRMATION',
      note: 'Negative filing still fresh — avoid catching falling knife until EOD support holds',
    };
  }

  return {
    status: 'WATCH_CONFIRMATION',
    note: 'Neutral filing — monitor price/volume reaction at open',
  };
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseFlexibleDate(raw: unknown): Date | null {
  if (!raw) return null;
  const s = String(raw).trim();
  if (!s) return null;

  // Format: "13-Dec-2026 17:45:12" or "13-Dec-2026 17:45"
  const nseMatch = s.match(
    /^(\d{1,2})-([A-Za-z]{3})-(\d{4})(?:[\sT]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/
  );
  if (nseMatch) {
    const months: Record<string, number> = {
      jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
      jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
    };
    const mon = months[nseMatch[2].toLowerCase()];
    if (mon !== undefined) {
      const dd = Number(nseMatch[1]);
      const yyyy = Number(nseMatch[3]);
      const hh = Number(nseMatch[4] ?? 12);
      const mm = Number(nseMatch[5] ?? 0);
      const ss = Number(nseMatch[6] ?? 0);
      const utcMs = Date.UTC(yyyy, mon, dd, hh, mm, ss) - IST_OFFSET_MS;
      return new Date(utcMs);
    }
  }

  // Format: "DD/MM/YYYY HH:mm:ss"
  const slashMatch = s.match(
    /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[\sT]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/
  );
  if (slashMatch) {
    const dd = Number(slashMatch[1]);
    const mon = Number(slashMatch[2]) - 1;
    const yyyy = Number(slashMatch[3]);
    const hh = Number(slashMatch[4] ?? 12);
    const mm = Number(slashMatch[5] ?? 0);
    const ss = Number(slashMatch[6] ?? 0);
    const utcMs = Date.UTC(yyyy, mon, dd, hh, mm, ss) - IST_OFFSET_MS;
    return new Date(utcMs);
  }

  const parsed = Date.parse(s);
  if (Number.isFinite(parsed)) {
    return new Date(parsed);
  }
  return null;
}

function computeDecayWeight(publishedAt: Date, now: Date, isWeekendOrOffMarket: boolean): number {
  if (isWeekendOrOffMarket && now.getTime() - publishedAt.getTime() <= 72 * 3600_000) {
    return 1.0;
  }
  const ageHrs = Math.max(0, (now.getTime() - publishedAt.getTime()) / 3600_000);
  if (ageHrs <= 12) return 1.0;
  if (ageHrs <= 36) return 0.85;
  if (ageHrs <= 72) return 0.65;
  return 0.4;
}

interface CompanyLookupEntry {
  symbol: string;
  row: ScreenerRow;
  cleanNameTokens: string;
}

function buildScreenerLookup(rows: ReadonlyArray<ScreenerRow>): {
  bySymbol: Map<string, ScreenerRow>;
  companyMatchers: CompanyLookupEntry[];
} {
  const bySymbol = new Map<string, ScreenerRow>();
  const companyMatchers: CompanyLookupEntry[] = [];

  for (const r of rows) {
    const sym = r.symbol.trim().toUpperCase();
    if (!sym || bySymbol.has(sym)) continue;
    bySymbol.set(sym, r);
    const cleanName = (r.companyName || '')
      .toUpperCase()
      .replace(/\b(LIMITED|LTD|INDIA|PRIVATE|PVT|INDUSTRIES|CORP|CORPORATION)\b/g, ' ')
      .replace(/[^A-Z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (cleanName.length >= 4) {
      companyMatchers.push({ symbol: sym, row: r, cleanNameTokens: cleanName });
    }
  }
  // Prefer longer names first so "TATA MOTORS" matches before "TATA"
  companyMatchers.sort((a, b) => b.cleanNameTokens.length - a.cleanNameTokens.length);
  return { bySymbol, companyMatchers };
}

function matchCompanyInHeadline(
  text: string,
  lookup: ReturnType<typeof buildScreenerLookup>
): ScreenerRow | undefined {
  const upper = text.toUpperCase().replace(/[^A-Z0-9\s]/g, ' ').replace(/\s+/g, ' ');
  for (const c of lookup.companyMatchers) {
    if (c.cleanNameTokens.length >= 6 && upper.includes(c.cleanNameTokens)) {
      return c.row;
    }
  }
  // Exact ticker word boundary match for longer tickers (>=4 chars)
  const tokens = upper.split(' ');
  for (const t of tokens) {
    if (t.length >= 4 && lookup.bySymbol.has(t)) {
      return lookup.bySymbol.get(t);
    }
  }
  const aliasCanonical = resolveReadOnlyTickerAlias(null, text);
  if (aliasCanonical && lookup.bySymbol.has(aliasCanonical)) {
    return lookup.bySymbol.get(aliasCanonical);
  }
  return undefined;
}

export function buildSectorCatalystSummaries(params: {
  items: ReadonlyArray<MarketAnnouncementItem>;
  screenerRows: ReadonlyArray<ScreenerRow>;
}): SectorWeekendCatalystSummary[] {
  const { items, screenerRows } = params;
  const bySector = new Map<
    string,
    {
      items: MarketAnnouncementItem[];
      catalystSymbols: Set<string>;
      negativeSymbols: Set<string>;
    }
  >();

  for (const item of items) {
    if (item.isRoutineCompliance || !item.sector) continue;
    let bucket = bySector.get(item.sector);
    if (!bucket) {
      bucket = { items: [], catalystSymbols: new Set(), negativeSymbols: new Set() };
      bySector.set(item.sector, bucket);
    }
    bucket.items.push(item);
    if (item.symbol) {
      bucket.catalystSymbols.add(item.symbol);
      if (item.sentiment === 'NEGATIVE' || item.category === 'RISK_ALERT') {
        bucket.negativeSymbols.add(item.symbol);
      }
    }
  }

  const sectorStocks = new Map<string, ScreenerRow[]>();
  for (const r of screenerRows) {
    const sec = (r.providerSector || '').trim();
    if (!sec) continue;
    const arr = sectorStocks.get(sec);
    if (arr) arr.push(r);
    else sectorStocks.set(sec, [r]);
  }

  const summaries: SectorWeekendCatalystSummary[] = [];
  for (const [sector, bucket] of bySector.entries()) {
    let positiveCount = 0;
    let negativeCount = 0;
    let riskCount = 0;
    let weekendCount = 0;
    let netWeightedScore = 0;

    for (const it of bucket.items) {
      if (it.isWeekendOrOffMarket) weekendCount += 1;
      if (it.category === 'RISK_ALERT') riskCount += 1;
      const weight = it.eventDecayWeight * (it.materialScore / 50);
      if (it.sentiment === 'POSITIVE') {
        positiveCount += 1;
        netWeightedScore += weight;
      } else if (it.sentiment === 'NEGATIVE') {
        negativeCount += 1;
        netWeightedScore -= weight * 1.15;
      }
    }

    const bias: SectorWeekendCatalystSummary['bias'] =
      netWeightedScore >= 1.0 && positiveCount >= negativeCount
        ? 'BOOST'
        : netWeightedScore <= -1.0 && negativeCount > positiveCount
          ? 'HEADWIND'
          : positiveCount > 0 && negativeCount > 0
            ? 'MIXED'
            : 'NEUTRAL';

    const bellwetherSymbols = Array.from(bucket.catalystSymbols).slice(0, 4);
    const topHeadlines = bucket.items
      .slice()
      .sort((a, b) => b.materialScore - a.materialScore)
      .slice(0, 3)
      .map((x) => `${x.symbol || x.companyName}: ${x.headline}`);

    // Identify Monday Sympathy Peers: liquid sector peers NOT directly negative-flagged,
    // sitting calmly near EMA21 with strong Delivery A/B or Tier 1/2
    const peerPool = (sectorStocks.get(sector) ?? []).filter((r) => {
      if (!r.liquidityPass || r.closePrice < 20) return false;
      if (bucket.catalystSymbols.has(r.symbol)) return false;
      if (r.isT2tSeries) return false;
      const distEma21 =
        r.ema21 && r.ema21 > 0 ? ((r.closePrice - r.ema21) / r.ema21) * 100 : null;
      return distEma21 === null || (distEma21 >= -4.0 && distEma21 <= 4.0);
    });

    const tierScore = (r: ScreenerRow) =>
      r.swingTier === 'TIER_1_READY'
        ? 4
        : r.swingTier === 'TIER_2_ACCUMULATION'
          ? 3
          : r.deliveryCategory === 'A_AND_B'
            ? 2
            : r.deliveryCategory === 'A_ONLY'
              ? 1
              : 0;

    const sympathyPeers: SectorSympathyPeer[] =
      bias === 'BOOST' || positiveCount >= 1
        ? peerPool
            .sort((a, b) => {
              const tDiff = tierScore(b) - tierScore(a);
              if (tDiff !== 0) return tDiff;
              return (b.avgTurnover20DCr ?? 0) - (a.avgTurnover20DCr ?? 0);
            })
            .slice(0, 3)
            .map((r) => {
              const distFromEma21Pct =
                r.ema21 && r.ema21 > 0
                  ? Number((((r.closePrice - r.ema21) / r.ema21) * 100).toFixed(2))
                  : null;
              return {
                symbol: r.symbol,
                companyName: r.companyName || r.symbol,
                closePrice: r.closePrice,
                changePct: r.changePct,
                delivPer: r.delivPer,
                rvol: r.rvol,
                swingTier: r.swingTier,
                distFromEma21Pct,
                reason:
                  bias === 'BOOST'
                    ? `Sector tailwind from ${bellwetherSymbols.slice(0, 2).join(', ')}; calm base near EMA21`
                    : `Sympathy candidate near EMA21 alongside ${bellwetherSymbols[0] || sector} news`,
              };
            })
        : [];

    summaries.push({
      sector,
      totalCount: bucket.items.length,
      weekendCount,
      materialCount: bucket.items.length,
      positiveCount,
      negativeCount,
      riskCount,
      netWeightedScore: Number(netWeightedScore.toFixed(2)),
      bias,
      topHeadlines,
      bellwetherSymbols,
      sympathyPeers,
    });
  }

  return summaries.sort(
    (a, b) => Math.abs(b.netWeightedScore) - Math.abs(a.netWeightedScore) || b.materialCount - a.materialCount
  );
}

let memoryCache: { fetchedAtMs: number; scopeFingerprint: string | null; data: MarketAnnouncementsResponse } | null = null;
const inFlightPromises = new Map<string, Promise<MarketAnnouncementsResponse>>();

/**
 * Non-blocking synchronous read of the last cached market/weekend announcements snapshot.
 * Returns null if no cache exists yet; never makes network calls.
 */
export function buildUniqueAnnouncementId(
  exchange: string,
  dedupeKey: string,
  publishedIso: string
): string {
  const hash = crypto
    .createHash('sha256')
    .update(`${exchange}|${dedupeKey}|${publishedIso}`)
    .digest('hex')
    .slice(0, 20);
  return `${exchange}_${hash}`;
}

function isDefaultRootDir(rootDir?: string): boolean {
  if (!rootDir) return true;
  return path.resolve(rootDir) === path.resolve(process.cwd());
}

export function loadCachedMarketAnnouncementsSnapshot(
  rootDir = process.cwd(),
  options?: { asOfDate?: string; scopeFingerprint?: string }
): MarketAnnouncementsResponse | null {
  const useSharedMem = isDefaultRootDir(rootDir);
  const asOfDate = options?.asOfDate?.trim() || '';
  const scopeFingerprint = options?.scopeFingerprint ?? null;
  const applyPitFilter = (snap: MarketAnnouncementsResponse): MarketAnnouncementsResponse => {
    if (!asOfDate || !/^\d{4}-\d{2}-\d{2}$/.test(asOfDate)) return snap;
    const filtered = snap.items.filter((item) =>
      isPublishedOnOrBeforeAsOfDate(item.publishedAtUtc || item.publishedIstLabel, asOfDate)
    );
    if (filtered.length === snap.items.length) return snap;
    return {
      ...snap,
      items: filtered,
      totalFetched: filtered.length,
    };
  };
  if (useSharedMem && memoryCache?.data &&
      (scopeFingerprint === null || memoryCache.scopeFingerprint === scopeFingerprint)) {
    return applyPitFilter(memoryCache.data);
  }
  const file = getCacheFilePath(rootDir);
  if (!fs.existsSync(file)) return null;
  const parsed = readJsonSafe<MarketAnnouncementsResponse | null>(file, null);
  if (parsed && scopeFingerprint !== null && parsed.sourceMeta?.scopeFingerprint !== scopeFingerprint) return null;
  if (parsed && Array.isArray(parsed.items)) {
    const seen = new Set<string>();
    parsed.items = parsed.items.map((item, idx) => {
      const verified =
        typeof item.verified === 'boolean'
          ? item.verified
          : item.source === 'NSE_FILING' || item.source === 'BSE_FILING';
      const eventAgeHours =
        item.event_age_hours !== undefined
          ? item.event_age_hours
          : computeEventAgeHours(item.publishedAtUtc);

      if (!item.id || seen.has(item.id)) {
        const uniq = `${buildUniqueAnnouncementId(item.exchange || 'FILING', `${item.symbol || item.companyName}|${item.headline}`, item.publishedAtUtc || String(idx))}_${idx}`;
        seen.add(uniq);
        return { ...item, id: uniq, verified, event_age_hours: eventAgeHours };
      }
      seen.add(item.id);
      return { ...item, verified, event_age_hours: eventAgeHours };
    });

    if (!parsed.sourceMeta) {
      const nseSrc = Array.isArray(parsed.sources)
        ? parsed.sources.find((s) => s.name === 'NSE Corporate Filings')
        : undefined;
      parsed.sourceMeta = {
        nseAnnouncementsStatus: nseSrc?.status === 'OK' ? 'OK' : 'UNAVAILABLE',
        lastFetchedAt: parsed.fetchedAtUtc || null,
        scope: 'SHORTLIST_ONLY',
      };
    }

    if (useSharedMem) {
      const fetchedMs = Date.parse(parsed.fetchedAtUtc) || 0;
      memoryCache = { fetchedAtMs: fetchedMs, scopeFingerprint: parsed.sourceMeta?.scopeFingerprint ?? null, data: parsed };
    }
    return applyPitFilter(parsed);
  }
  return null;
}

export async function fetchNseMarketAnnouncements(
  fromDate: Date,
  toDate: Date
): Promise<{ status: 'OK' | 'UNAVAILABLE'; rawItems: Record<string, unknown>[] }> {
  try {
    const nse = getNseClient();
    const res = await Promise.race([
      nse.announcements({ index: 'equities', from_date: fromDate, to_date: toDate }),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 6500)),
    ]);
    if (!Array.isArray(res)) return { status: 'UNAVAILABLE', rawItems: [] };
    return { status: 'OK', rawItems: res as Record<string, unknown>[] };
  } catch {
    return { status: 'UNAVAILABLE', rawItems: [] };
  }
}

let lastBseTransitionStatus: 'OK' | 'UNAVAILABLE' | null = null;
const VERIFIED_FILING_RETENTION_DAYS = 14;
const bseAnnouncementsBreaker = new AnnouncementCircuitBreaker({
  failureThreshold: 2,
  cooldownMs: 15 * 60 * 1000,
});

/**
 * Extracts announcement rows from either the typed nse-bse-api shape
 * ({ announcements, totalCount }) or the raw BSE AnnSubCategoryGetData/w JSON
 * ({ Table, Table1: [{ ROWCNT }] }) that nse-bse-api actually returns on the wire.
 */
export function extractBseAnnouncementsPayload(
  payload: unknown
): { items: Record<string, unknown>[]; totalCount: number; emptyObject: boolean } | null {
  if (Array.isArray(payload)) {
    return { items: payload as Record<string, unknown>[], totalCount: payload.length, emptyObject: false };
  }
  if (!payload || typeof payload !== 'object') {
    return null;
  }
  const obj = payload as Record<string, unknown>;
  if (Array.isArray(obj.announcements)) {
    const items = obj.announcements as Record<string, unknown>[];
    const totalCount =
      typeof obj.totalCount === 'number' && Number.isFinite(obj.totalCount)
        ? obj.totalCount
        : items.length;
    return { items, totalCount, emptyObject: false };
  }
  if (Array.isArray(obj.Table)) {
    const items = obj.Table as Record<string, unknown>[];
    const table1 = Array.isArray(obj.Table1) ? (obj.Table1 as Record<string, unknown>[]) : [];
    const rowCntRaw = Number(table1[0]?.ROWCNT);
    const totalCount = Number.isFinite(rowCntRaw) && rowCntRaw >= 0 ? rowCntRaw : items.length;
    return { items, totalCount, emptyObject: false };
  }
  if (Object.keys(obj).length === 0) {
    return { items: [], totalCount: 0, emptyObject: true };
  }
  return null;
}

function normalizeOfficialBseAttachmentUrl(raw: string): string | null {
  const value = String(raw || '').trim();
  if (!value) return null;
  try {
    const parsed = new URL(value);
    const host = parsed.hostname.toLowerCase();
    const isOfficialBseHost = host === 'bseindia.com' || host.endsWith('.bseindia.com');
    if (parsed.protocol !== 'https:' || !isOfficialBseHost) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function normalizeBseAttachmentReference(raw: string): string | null {
  const value = String(raw || '').trim();
  if (!value) return null;
  if (/^https?:\/\//i.test(value) || /^[a-z][a-z0-9+.-]*:/i.test(value) || value.startsWith('//')) {
    return normalizeOfficialBseAttachmentUrl(value);
  }
  const relativePath = value.replace(/^\/+/, '');
  if (!relativePath || relativePath.includes('\\')) return null;
  // BSE API values may already include the canonical attachment directory.
  // Avoid prefixing that directory twice when resolving a relative reference.
  const attachmentPath = /^xml-data\/corpfiling\/AttachLive\//i.test(relativePath)
    ? relativePath
    : `xml-data/corpfiling/AttachLive/${relativePath}`;
  return normalizeOfficialBseAttachmentUrl(
    `https://www.bseindia.com/${attachmentPath}`
  );
}

const BSE_OFFICIAL_RSS_URL = 'https://www.bseindia.com/data/xml/announcements.xml';
const BSE_RSS_TIMEOUT_MS = 10_000;
const BSE_RSS_RETRYABLE_STATUSES = new Set([403, 429, 502, 503, 504]);
const BSE_JSON_COOLDOWN_MS = 15 * 60 * 1000;
let bseJsonCooldownUntilMs = 0;

/**
 * Parses the official BSE Corporate Announcements RSS XML feed into the row shape
 * consumed by getMarketAnnouncementsDashboard (preserving exact IST pubDate and PDF URL).
 */
export function parseBseOfficialAnnouncementsRssXml(xml: string): Record<string, unknown>[] {
  if (!xml || !/<rss[\s>]|<item[\s>]/i.test(xml)) return [];
  const rows: Record<string, unknown>[] = [];
  const itemMatches = xml.matchAll(/<item>([\s\S]*?)<\/item>/gi);
  for (const m of itemMatches) {
    const block = m[1];
    const titleRaw = block.match(/<title>([\s\S]*?)<\/title>/i)?.[1] ?? '';
    const linkRaw = block.match(/<link>([\s\S]*?)<\/link>/i)?.[1] ?? '';
    const scripRaw = block.match(/<scripcode>([\s\S]*?)<\/scripcode>/i)?.[1] ?? '';
    const descRaw = block.match(/<description>([\s\S]*?)<\/description>/i)?.[1] ?? '';
    const pubRaw = block.match(/<pubDate>([\s\S]*?)<\/pubDate>/i)?.[1] ?? '';

    const fullTitle = decodeXmlEntities(titleRaw);
    const desc = decodeXmlEntities(descRaw);
    const link = decodeXmlEntities(linkRaw);
    const scripCode = decodeXmlEntities(scripRaw);
    const pubText = decodeXmlEntities(pubRaw);

    if (!fullTitle || !desc || desc === '.') continue;
    const companyName = fullTitle.replace(/\s*\(\d+\)\s*$/, '').trim() || fullTitle;
    const parsedPub = parseFlexibleDate(pubText);
    // The RSS endpoint is official, but its outbound attachment link must also
    // stay on HTTPS and an official BSE host before it is exposed in the UI.
    const attachmentUrl = normalizeOfficialBseAttachmentUrl(link) ?? '';

    rows.push({
      SLONGNAME: companyName,
      SCRIP_CD: scripCode || undefined,
      HEADLINE: desc,
      NEWSSUB: desc,
      DT_TM: parsedPub ? parsedPub.toISOString() : pubText || undefined,
      ATTACHMENTNAME: attachmentUrl || undefined,
    });
  }
  return rows;
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchBseOfficialAnnouncementsRss(): Promise<Record<string, unknown>[]> {
  const maxAttempts = 2;
  let lastErr: unknown = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const res = await fetch(BSE_OFFICIAL_RSS_URL, {
        headers: {
          'User-Agent': UA,
          Accept: 'application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
          Referer: 'https://www.bseindia.com/',
          'Cache-Control': 'no-cache',
          Pragma: 'no-cache',
        },
        signal: AbortSignal.timeout(BSE_RSS_TIMEOUT_MS),
      });
      if (res.ok) {
        const xml = await res.text();
        if (!/<rss[\s>]/i.test(xml)) {
          throw new Error('BSE official RSS returned non-RSS payload');
        }
        return parseBseOfficialAnnouncementsRssXml(xml);
      }
      lastErr = new Error(`BSE official RSS HTTP ${res.status}`);
      if (attempt < maxAttempts && BSE_RSS_RETRYABLE_STATUSES.has(res.status)) {
        await sleepMs(250);
        continue;
      }
      throw lastErr;
    } catch (err) {
      lastErr = err;
      if (attempt < maxAttempts) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!/non-RSS payload|HTTP (?!403|429|502|503|504)\d{3}/i.test(msg)) {
          await sleepMs(250);
          continue;
        }
      }
      throw err;
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error('BSE official RSS failed');
}

export async function fetchBseMarketAnnouncements(
  fromDate: Date,
  toDate: Date,
  deps?: {
    fetchRss?: () => Promise<Record<string, unknown>[]>;
    fetchJsonPage?: (pageNo: number) => Promise<unknown>;
    breaker?: AnnouncementCircuitBreaker;
    nowMs?: number;
  }
): Promise<{
  status: 'OK' | 'UNAVAILABLE';
  rawItems: Record<string, unknown>[];
  error: string | null;
}> {
  const breaker = deps?.breaker ?? bseAnnouncementsBreaker;
  const nowMs = deps?.nowMs ?? Date.now();
  if (!breaker.canAttempt(nowMs)) {
    const state = breaker.getState(nowMs);
    return {
      status: 'UNAVAILABLE',
      rawItems: [],
      error: state.lastError ?? 'BSE announcements circuit breaker open',
    };
  }

  // Try official BSE RSS first so we don't burn timeout budget on the datacenter-blocked
  // JSON endpoint that routinely returns HTTP 200 {} before hitting the RSS feed.
  let rssErr: string | null = null;
  try {
    const rssItems = await (deps?.fetchRss ? deps.fetchRss() : fetchBseOfficialAnnouncementsRss());
    breaker.recordSuccess();
    return { status: 'OK', rawItems: rssItems, error: null };
  } catch (err) {
    rssErr = sanitizeFeedError(err) ?? 'Unknown BSE RSS failure';
  }

  let jsonError: string | null = null;
  const attemptNowMs = deps?.nowMs ?? Date.now();
  if (deps?.fetchJsonPage || attemptNowMs >= bseJsonCooldownUntilMs) {
    try {
      const callPage =
        deps?.fetchJsonPage ??
        ((pageNo: number) => getBseClient().announcements({ pageNo, fromDate, toDate, segment: 'equity' }));
      const p1 = await Promise.race([
        callPage(1),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 3500)),
      ]);
      if (!p1) {
        jsonError = 'BSE announcements JSON timed out after 3500ms';
        if (!deps?.fetchJsonPage) bseJsonCooldownUntilMs = Date.now() + BSE_JSON_COOLDOWN_MS;
      } else {
        const parsed1 = extractBseAnnouncementsPayload(p1);
        if (!parsed1) {
          jsonError = 'BSE announcements returned unexpected payload schema';
          if (!deps?.fetchJsonPage) bseJsonCooldownUntilMs = Date.now() + BSE_JSON_COOLDOWN_MS;
        } else if (parsed1.emptyObject) {
          jsonError = 'BSE announcements returned empty payload (HTTP 200 {})';
          if (!deps?.fetchJsonPage) bseJsonCooldownUntilMs = Date.now() + BSE_JSON_COOLDOWN_MS;
        } else {
          const items = [...parsed1.items];
          const pageSize = parsed1.items.length;
          const pageCount = pageSize > 0 && parsed1.totalCount > pageSize
            ? Math.min(50, Math.ceil(parsed1.totalCount / pageSize))
            : 1;
          for (let pageNo = 2; pageNo <= pageCount && items.length < parsed1.totalCount; pageNo += 1) {
            const pagePayload = await Promise.race([
              callPage(pageNo),
              new Promise<null>((resolve) => setTimeout(() => resolve(null), 3500)),
            ]);
            const parsedPage = extractBseAnnouncementsPayload(pagePayload);
            if (!parsedPage || parsedPage.emptyObject || parsedPage.items.length === 0) break;
            items.push(...parsedPage.items);
          }
          breaker.recordSuccess();
          return { status: 'OK', rawItems: items, error: null };
        }
      }
    } catch (err) {
      jsonError = sanitizeFeedError(err) ?? 'Unknown BSE JSON failure';
      if (!deps?.fetchJsonPage) bseJsonCooldownUntilMs = Date.now() + BSE_JSON_COOLDOWN_MS;
    }
  }

  const msg = jsonError ? `BSE RSS failed: ${rssErr}; JSON fallback failed: ${jsonError}` : `BSE RSS failed: ${rssErr}`;
  breaker.recordFailure(msg, attemptNowMs);
  return {
    status: 'UNAVAILABLE',
    rawItems: [],
    error: msg,
  };
}

/**
 * Preserves previously cached verified NSE_FILING / BSE_FILING items during an outage.
 * Enforces strict PIT safety (publishedAtUtc <= asOfDate) and retention window bounds.
 * Marks preserved entries stale with preservedFromUtc and never flips live feed status to OK.
 */
export function preservePriorVerifiedFilings(params: {
  priorSnapshot: MarketAnnouncementsResponse | null;
  currentItems: ReadonlyArray<MarketAnnouncementItem>;
  dedupeKeys?: Set<string>;
  asOfDate: string;
  retentionStartMs: number;
  nseOk: boolean;
  bseOk: boolean;
  now: Date;
}): {
  preservedItems: MarketAnnouncementItem[];
  lastGoodAt: string | null;
} {
  const { priorSnapshot, currentItems, asOfDate, retentionStartMs, nseOk, bseOk, now } = params;
  const existingKeys = new Set<string>(params.dedupeKeys ?? []);
  for (const item of currentItems) {
    existingKeys.add(`${item.symbol || item.companyName.toUpperCase().slice(0, 18)}|${item.headline.toUpperCase().slice(0, 64)}`);
  }

  const preservedItems: MarketAnnouncementItem[] = [];
  const priorLastGood =
    priorSnapshot?.sourceMeta?.lastGoodAt ?? priorSnapshot?.fetchedAtUtc ?? null;

  if (priorSnapshot && Array.isArray(priorSnapshot.items) && (!nseOk || !bseOk)) {
    for (const item of priorSnapshot.items) {
      if (item.verified !== true) continue;
      if (item.source === 'NSE_FILING' && nseOk) continue;
      if (item.source === 'BSE_FILING' && bseOk) continue;
      if (item.source !== 'NSE_FILING' && item.source !== 'BSE_FILING') continue;

      if (!item.publishedAtUtc) continue;
      const pubMs = Date.parse(item.publishedAtUtc);
      if (!Number.isFinite(pubMs) || pubMs < retentionStartMs) continue;
      if (!isPublishedOnOrBeforeAsOfDate(item.publishedAtUtc, asOfDate)) continue;

      const dedupeKey = `${item.symbol || item.companyName.toUpperCase().slice(0, 18)}|${item.headline.toUpperCase().slice(0, 64)}`;
      if (existingKeys.has(dedupeKey)) continue;
      existingKeys.add(dedupeKey);

      preservedItems.push({
        ...item,
        stale: true,
        preservedFromUtc: item.preservedFromUtc ?? priorLastGood,
        event_age_hours: computeEventAgeHours(item.publishedAtUtc, now),
      });
    }
  }

  const lastGoodAt =
    nseOk || bseOk
      ? now.toISOString()
      : priorSnapshot?.sourceMeta?.lastGoodAt ??
        (preservedItems.length > 0 ? priorSnapshot?.fetchedAtUtc ?? null : null);

  return { preservedItems, lastGoodAt };
}

async function fetchBusinessNewsRssItems(): Promise<{
  status: 'OK' | 'UNAVAILABLE';
  items: Array<{ title: string; url: string; source: string; pubDate: Date | null }>;
}> {
  const results = await Promise.allSettled(
    RSS_NEWS_FEEDS.map(async (feed) => {
      const res = await fetch(feed.url, {
        headers: { 'User-Agent': UA, Accept: 'application/rss+xml, application/xml, text/xml' },
        signal: AbortSignal.timeout(4500),
      });
      if (!res.ok) return [];
      const xml = await res.text();
      const blocks = xml.match(/<item>[\s\S]*?<\/item>/gi) || [];
      const out: Array<{ title: string; url: string; source: string; pubDate: Date | null }> = [];
      for (const b of blocks) {
        const t = b.match(/<title>([\s\S]*?)<\/title>/i);
        const l = b.match(/<link>([\s\S]*?)<\/link>/i);
        const p = b.match(/<pubDate>([\s\S]*?)<\/pubDate>/i);
        const title = t ? decodeXmlEntities(t[1]) : '';
        const url = l ? decodeXmlEntities(l[1]) : '';
        const pubDate = p ? parseFlexibleDate(decodeXmlEntities(p[1])) : null;
        if (title.length >= 12) {
          out.push({ title, url, source: feed.name, pubDate });
        }
      }
      return out;
    })
  );

  const collected: Array<{ title: string; url: string; source: string; pubDate: Date | null }> = [];
  for (const r of results) {
    if (r.status === 'fulfilled') collected.push(...r.value);
  }
  return {
    status: collected.length > 0 ? 'OK' : 'UNAVAILABLE',
    items: collected,
  };
}

export function buildMarketAnnouncementScopeFingerprint(params: {
  screenerRows: ReadonlyArray<ScreenerRow>;
  swingRadarItems?: ReadonlyArray<Pick<SwingRadarItem, 'symbol'>>;
  logbookRows?: ReadonlyArray<Pick<RadarLogbookEntry, 'symbol' | 'observationState' | 'inSwingRadar'>>;
  footprintRecords?: ReadonlyArray<Pick<InstitutionalFootprintRecord, 'symbol' | 'actionableBucket' | 'vetoTriggered'>>;
  asOfDate?: string;
}): string {
  const normalized = {
    asOfDate: params.asOfDate?.trim() || null,
    screenerRows: params.screenerRows.map((row) => ({ ...row })).sort((a, b) => a.symbol.localeCompare(b.symbol)),
    swingRadarItems: (params.swingRadarItems ?? []).map((item) => item.symbol.trim().toUpperCase()).sort(),
    logbookRows: (params.logbookRows ?? []).map((item) => ({
      symbol: item.symbol.trim().toUpperCase(),
      observationState: item.observationState,
      inSwingRadar: item.inSwingRadar,
    })).sort((a, b) => a.symbol.localeCompare(b.symbol)),
    footprintRecords: (params.footprintRecords ?? []).map((item) => ({
      symbol: item.symbol.trim().toUpperCase(),
      actionableBucket: item.actionableBucket,
      vetoTriggered: item.vetoTriggered,
    })).sort((a, b) => a.symbol.localeCompare(b.symbol)),
  };
  return crypto.createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
}

export async function getMarketAnnouncementsDashboard(params: {
  screenerRows: ReadonlyArray<ScreenerRow>;
  swingRadarItems?: ReadonlyArray<Pick<SwingRadarItem, 'symbol'>>;
  logbookRows?: ReadonlyArray<Pick<RadarLogbookEntry, 'symbol' | 'observationState' | 'inSwingRadar'>>;
  footprintRecords?: ReadonlyArray<Pick<InstitutionalFootprintRecord, 'symbol' | 'actionableBucket' | 'vetoTriggered'>>;
  asOfDate?: string;
  forceRefresh?: boolean;
  nowOverride?: Date;
  rootDir?: string;
}): Promise<MarketAnnouncementsResponse> {
  const now = params.nowOverride ?? new Date();
  const sessionInfo = getIndianMarketSessionInfo(now);
  const ttlMs =
    sessionInfo.sessionWindow === 'OPEN' || sessionInfo.sessionWindow === 'PRE_MARKET'
      ? CACHE_TTL_OPEN_MS
      : CACHE_TTL_CLOSED_MS;

  const useSharedMem = isDefaultRootDir(params.rootDir);
  const derivedAsOfDate =
    params.asOfDate?.trim() ||
    params.screenerRows.find((r) => /^\d{4}-\d{2}-\d{2}$/.test(r.latestDate))?.latestDate ||
    toIstDateIso(now);
  const scopeFingerprint = buildMarketAnnouncementScopeFingerprint({
    screenerRows: params.screenerRows,
    swingRadarItems: params.swingRadarItems,
    logbookRows: params.logbookRows,
    footprintRecords: params.footprintRecords,
    asOfDate: derivedAsOfDate,
  });

  const isHealthySnapshot = (snap: MarketAnnouncementsResponse): boolean => {
    const bseSrc = Array.isArray(snap.sources)
      ? snap.sources.find((s) => s.name === 'BSE Corporate Filings')
      : undefined;
    return (
      snap.status === 'OK' &&
      snap.sourceMeta?.nseAnnouncementsStatus === 'OK' &&
      bseSrc?.status === 'OK'
    );
  };

  const effectiveTtl = (snap: MarketAnnouncementsResponse): number =>
    isHealthySnapshot(snap) ? ttlMs : Math.min(ttlMs, DEGRADED_CACHE_TTL_MS);

  if (
    useSharedMem &&
    !params.forceRefresh &&
    memoryCache &&
    memoryCache.scopeFingerprint === scopeFingerprint &&
    Date.now() - memoryCache.fetchedAtMs < effectiveTtl(memoryCache.data)
  ) {
    return memoryCache.data;
  }

  const priorSnapshot = loadCachedMarketAnnouncementsSnapshot(params.rootDir, {
    asOfDate: derivedAsOfDate,
    scopeFingerprint,
  });
  if (!params.forceRefresh && priorSnapshot) {
    const age = Date.now() - (Date.parse(priorSnapshot.fetchedAtUtc) || 0);
    if (age < effectiveTtl(priorSnapshot)) {
      return priorSnapshot;
    }
  }

  if (useSharedMem && !params.forceRefresh && inFlightPromises.has(scopeFingerprint)) {
    return inFlightPromises.get(scopeFingerprint)!;
  }

  const run = async (): Promise<MarketAnnouncementsResponse> => {
    const window = computeWeekendLookbackWindow(now);
    const lookup = buildScreenerLookup(params.screenerRows);
    const shortlistSymbols = collectActiveShortlistSymbols({
      screenerRows: params.screenerRows,
      swingRadarItems: params.swingRadarItems,
      logbookRows: params.logbookRows,
      footprintRecords: params.footprintRecords,
    });
    const shortlistSet = new Set(shortlistSymbols);

    const [fallbackRes, bseRes] = await Promise.all([
      runShortlistAnnouncementFallbackChain({
        shortlistSymbols,
        screenerRows: params.screenerRows,
        asOfDate: derivedAsOfDate,
        now,
        lookbackDays: VERIFIED_FILING_RETENTION_DAYS,
        rootDir: params.rootDir,
      }),
      shortlistSet.size > 0
        ? fetchBseMarketAnnouncements(window.fromDate, window.toDate)
        : Promise.resolve({ status: 'UNAVAILABLE' as const, rawItems: [], error: null }),
    ]);

    if (shortlistSet.size > 0 && lastBseTransitionStatus !== bseRes.status) {
      if (bseRes.status === 'UNAVAILABLE') {
        console.info(
          `[market-announcements] BSE transition: ${lastBseTransitionStatus ?? 'INIT'} -> UNAVAILABLE (fallback active) | error=${bseRes.error ?? 'UNAVAILABLE'}`
        );
      } else if (lastBseTransitionStatus === 'UNAVAILABLE') {
        console.info('[market-announcements] BSE transition: UNAVAILABLE -> OK (recovered)');
      }
      lastBseTransitionStatus = bseRes.status;
    }

    const normalized: MarketAnnouncementItem[] = [];
    const dedupeKeys = new Set<string>();
    let filteredNoiseCount = 0;

    // 1) Ingest bounded fallback chain results (NSE -> Bulk/Block -> Curated RSS marked verified:false)
    for (const scItem of fallbackRes.items) {
      const row = lookup.bySymbol.get(scItem.symbol);
      const baseItem = structuredCatalystToMarketAnnouncementItem(scItem, row);
      const cls = classifyCorporateAnnouncement(baseItem.headline, baseItem.detail);
      if (cls.isRoutineCompliance) {
        filteredNoiseCount += 1;
      }
      const pubDate = scItem.publishedAtUtc ? new Date(scItem.publishedAtUtc) : now;
      const isWeekendOrOffMarket = isTimestampWeekendOrOffMarketIst(pubDate);
      const pricedIn = evaluatePricedInStatus({
        row,
        isWeekendOrOffMarket,
        sentiment: cls.sentiment,
      });

      const dedupeKey = `${baseItem.symbol || baseItem.companyName.toUpperCase().slice(0, 18)}|${baseItem.headline.toUpperCase().slice(0, 64)}`;
      if (dedupeKeys.has(dedupeKey)) continue;
      dedupeKeys.add(dedupeKey);

      normalized.push({
        ...baseItem,
        category: scItem.catalystType === 'BULK_BLOCK_DEAL' ? baseItem.category : cls.category,
        sentiment: scItem.catalystType === 'BULK_BLOCK_DEAL' ? scItem.polarity : cls.sentiment,
        impactClassificationBasis: resolveMarketAnnouncementClassificationBasis(scItem),
        isRoutineCompliance: cls.isRoutineCompliance,
        isWeekendOrOffMarket,
        verified: scItem.verified,
        event_age_hours: scItem.event_age_hours,
        eventDecayWeight: computeDecayWeight(pubDate, now, isWeekendOrOffMarket),
        materialScore: scItem.verified ? cls.materialScore : Math.min(cls.materialScore, 70),
        pricedInStatus: pricedIn.status,
        pricedInNote: scItem.verified
          ? pricedIn.note
          : `${pricedIn.note} (unverified RSS fallback)`,
      });
    }

    // 2) Merge optional BSE corporate filings (strictly shortlist-only & PIT <= asOfDate)
    for (const item of bseRes.rawItems) {
      const companyName = String(item.SLONGNAME || item.COMPANYNAME || '').trim();
      const headline = String(item.HEADLINE || item.NEWSSUB || '').trim();
      const detail = String(item.NEWSSUB || item.MORE || headline).trim();
      const subcat = String(item.SUBCATNAME || item.CATEGORYNAME || '').trim();
      const pubDate =
        parseFlexibleDate(item.DT_TM) ||
        parseFlexibleDate(item.NEWS_DT) ||
        parseFlexibleDate(item.DissemDT);
      if (!pubDate || !isPublishedOnOrBeforeAsOfDate(pubDate, derivedAsOfDate)) continue;
      if (pubDate.getTime() < window.fromDate.getTime() - 60_000) continue;

      const row = matchCompanyInHeadline(`${companyName} ${headline}`, lookup);
      if (!row || !shortlistSet.has(row.symbol)) continue;

      const dedupeKey = `${row.symbol}|${headline.toUpperCase().slice(0, 64)}`;
      if (dedupeKeys.has(dedupeKey)) continue;
      dedupeKeys.add(dedupeKey);

      const cls = classifyCorporateAnnouncement(headline, detail, subcat);
      if (cls.isRoutineCompliance) {
        filteredNoiseCount += 1;
      }
      const isWeekendOrOffMarket = isTimestampWeekendOrOffMarketIst(pubDate);
      const decay = computeDecayWeight(pubDate, now, isWeekendOrOffMarket);
      const pricedIn = evaluatePricedInStatus({
        row,
        isWeekendOrOffMarket,
        sentiment: cls.sentiment,
      });
      const distFromEma21Pct =
        row.ema21 && row.ema21 > 0
          ? Number((((row.closePrice - row.ema21) / row.ema21) * 100).toFixed(2))
          : null;
      const attachPath = item.ATTACHMENTNAME ? String(item.ATTACHMENTNAME) : '';
      const attachmentUrl = attachPath ? normalizeBseAttachmentReference(attachPath) : null;
      const publishedIso = pubDate.toISOString();
      let candidateId = buildUniqueAnnouncementId('BSE', dedupeKey, publishedIso);
      if (normalized.some((existing) => existing.id === candidateId)) {
        candidateId = `${candidateId}_${normalized.length}`;
      }

      normalized.push({
        id: candidateId,
        source: 'BSE_FILING',
        exchange: 'BSE',
        symbol: row.symbol,
        companyName: row.companyName || companyName || row.symbol,
        sector: row.providerSector || null,
        headline: headline.slice(0, 220),
        detail: detail.slice(0, 360),
        category: cls.category,
        sentiment: cls.sentiment,
        impactClassificationBasis: 'LOCAL_CORPORATE_ANNOUNCEMENT_RULES',
        isRoutineCompliance: cls.isRoutineCompliance,
        isWeekendOrOffMarket,
        publishedAtUtc: publishedIso,
        publishedIstLabel: formatIstLabel(pubDate),
        verified: true,
        event_age_hours: computeEventAgeHours(pubDate, now),
        eventDecayWeight: decay,
        materialScore: cls.materialScore,
        pricedInStatus: pricedIn.status,
        pricedInNote: pricedIn.note,
        fridayClosePrice: row.closePrice ?? null,
        fridayChangePct: row.changePct ?? null,
        distFromEma21Pct,
        fridayRvol: row.rvol ?? null,
        fridayDelivPer: row.delivPer ?? null,
        swingTier: row.swingTier ?? null,
        liquidityPass: Boolean(row.liquidityPass),
        attachmentUrl,
      });
    }

    // 3) Preserve prior PIT-safe verified NSE/BSE filings on outage (marked stale; live status stays UNAVAILABLE)
    const nseOk = fallbackRes.sourceMeta.nseAnnouncementsStatus === 'OK';
    const bseOk = bseRes.status === 'OK';
    const retentionStartMs = Math.min(
      window.fromDate.getTime(),
      now.getTime() - VERIFIED_FILING_RETENTION_DAYS * 86_400_000
    );
    const { preservedItems, lastGoodAt } = preservePriorVerifiedFilings({
      priorSnapshot,
      currentItems: normalized,
      dedupeKeys,
      asOfDate: derivedAsOfDate,
      retentionStartMs,
      nseOk,
      bseOk,
      now,
    });
    for (const preserved of preservedItems) {
      normalized.push(preserved);
    }

    normalized.sort((a, b) => {
      if (Boolean(a.verified) !== Boolean(b.verified)) {
        return a.verified ? -1 : 1;
      }
      if (Boolean(a.stale) !== Boolean(b.stale)) {
        return a.stale ? 1 : -1;
      }
      if (a.isRoutineCompliance !== b.isRoutineCompliance) {
        return a.isRoutineCompliance ? 1 : -1;
      }
      if (a.materialScore !== b.materialScore) {
        return b.materialScore - a.materialScore;
      }
      return Date.parse(b.publishedAtUtc) - Date.parse(a.publishedAtUtc);
    });

    const materialItems = normalized.filter((i) => !i.isRoutineCompliance);
    const weekendCount = materialItems.filter((i) => i.isWeekendOrOffMarket).length;
    const sectorCatalysts = buildSectorCatalystSummaries({
      items: materialItems,
      screenerRows: params.screenerRows,
    });

    const nseCount = normalized.filter((x) => x.source === 'NSE_FILING').length;
    const bulkCount = normalized.filter((x) => x.source === 'BULK_BLOCK_CACHE').length;
    const bseCount = normalized.filter((x) => x.source === 'BSE_FILING').length;
    const rssCount = normalized.filter((x) => x.source === 'RSS_NEWS').length;
    const preservedVerifiedCount = preservedItems.length;

    const sourceStatuses: MarketAnnouncementsResponse['sources'] = [
      {
        name: 'NSE Corporate Filings',
        status: nseOk ? 'OK' : 'UNAVAILABLE',
        count: nseCount,
      },
      {
        name: 'Bulk/Block Cache (Shortlist)',
        status: bulkCount > 0 ? 'OK' : 'UNAVAILABLE',
        count: bulkCount,
      },
      {
        name: 'BSE Corporate Filings',
        status: bseRes.status,
        count: bseCount,
      },
      {
        name: 'Financial News RSS',
        status: rssCount > 0 ? 'OK' : 'UNAVAILABLE',
        count: rssCount,
      },
    ];

    const anySourceOk = sourceStatuses.some((s) => s.status === 'OK');
    const available = anySourceOk || preservedVerifiedCount > 0;
    const status: MarketAnnouncementsResponse['status'] = !available
      ? 'DATA NOT AVAILABLE'
      : nseOk
        ? 'OK'
        : 'PARTIAL';

    const sourceMeta: AnnouncementSourceMeta = {
      ...fallbackRes.sourceMeta,
      asOfDate: derivedAsOfDate,
      shortlistCount: shortlistSymbols.length,
      nseLastError: nseOk ? null : (fallbackRes.sourceMeta.nseLastError ?? null),
      bseLastError: bseOk ? null : (bseRes.error ?? null),
      consecutiveFailures: fallbackRes.sourceMeta.consecutiveFailures ?? 0,
      lastGoodAt,
      preservedVerifiedCount,
      scopeFingerprint,
    };

    const preservedNote =
      preservedVerifiedCount > 0
        ? ` Preserved ${preservedVerifiedCount} stale verified filing(s) from ${lastGoodAt ?? 'prior cache'}.`
        : '';

    const payload: MarketAnnouncementsResponse = {
      available,
      status,
      sessionWindow: window.sessionWindow,
      windowLabel: window.windowLabel,
      lookbackStartUtc: window.fromDate.toISOString(),
      fetchedAtUtc: now.toISOString(),
      totalFetched: normalized.length,
      weekendCount,
      materialCount: materialItems.length,
      filteredNoiseCount,
      sources: sourceStatuses,
      sourceMeta,
      items: normalized,
      sectorCatalysts,
      note: !available
        ? 'DATA NOT AVAILABLE (NSE/BSE announcement endpoints and fallback caches returned no shortlist matches)'
        : `${materialItems.length} shortlist catalyst(s) captured (${bulkCount} bulk/block, ${rssCount} unverified RSS fallback); NSE filings: ${sourceMeta.nseAnnouncementsStatus}.${preservedNote}`,
    };

    try {
      atomicWriteJsonSync(getCacheFilePath(params.rootDir), payload, {
        pretty: true,
        preserveBackup: false,
      });
    } catch {
      // Cache persistence error is non-fatal
    }

    if (useSharedMem) {
      memoryCache = { fetchedAtMs: Date.now(), scopeFingerprint, data: payload };
    }
    return payload;
  };

  if (!useSharedMem) {
    return run();
  }

  const inFlightPromise = run().finally(() => {
    if (inFlightPromises.get(scopeFingerprint) === inFlightPromise) {
      inFlightPromises.delete(scopeFingerprint);
    }
  });
  if (useSharedMem) inFlightPromises.set(scopeFingerprint, inFlightPromise);
  return inFlightPromise;
}
