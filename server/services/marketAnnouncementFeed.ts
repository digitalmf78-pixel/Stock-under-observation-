import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BSE, NSEClient } from 'nse-bse-api';
import type {
  AnnouncementMaterialCategory,
  MarketAnnouncementItem,
  MarketAnnouncementsResponse,
  MarketSessionWindow,
  PricedInStatus,
  ScreenerRow,
  SectorSympathyPeer,
  SectorWeekendCatalystSummary,
} from '../../src/types/trading.ts';
import { atomicWriteJsonSync, readJsonSafe } from '../filePersistence.ts';
import { classifyNewsHeadline } from '../newsIntelligence.ts';
import { getIndianMarketSessionInfo } from '../../src/utils/swingRadarLivePace.ts';

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const CACHE_TTL_OPEN_MS = 10 * 60 * 1000;
const CACHE_TTL_CLOSED_MS = 20 * 60 * 1000;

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
  /\b(order\s+win|wins?\s+(?:an?\s+)?order|bags?\s+(?:an?\s+)?order|bagged|awarded|letter\s+of\s+award|\bloa\b|work\s+order|contract\s+win|purchase\s+order|supply\s+agreement|export\s+order|received\s+(?:an?\s+)?order|order\s+worth|l1\s+bidder|lowest\s+bidder)\b/i;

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
  const hasOrderWin = ORDER_WIN_REGEX.test(combined);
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

function parseFlexibleDate(raw: unknown): Date | null {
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

let memoryCache: { fetchedAtMs: number; data: MarketAnnouncementsResponse } | null = null;
let inFlightPromise: Promise<MarketAnnouncementsResponse> | null = null;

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

export function loadCachedMarketAnnouncementsSnapshot(
  rootDir = process.cwd()
): MarketAnnouncementsResponse | null {
  if (memoryCache?.data) return memoryCache.data;
  const file = getCacheFilePath(rootDir);
  if (!fs.existsSync(file)) return null;
  const parsed = readJsonSafe<MarketAnnouncementsResponse | null>(file, null);
  if (parsed && Array.isArray(parsed.items)) {
    const seen = new Set<string>();
    parsed.items = parsed.items.map((item, idx) => {
      if (!item.id || seen.has(item.id)) {
        const uniq = `${buildUniqueAnnouncementId(item.exchange || 'FILING', `${item.symbol || item.companyName}|${item.headline}`, item.publishedAtUtc || String(idx))}_${idx}`;
        seen.add(uniq);
        return { ...item, id: uniq };
      }
      seen.add(item.id);
      return item;
    });
    const fetchedMs = Date.parse(parsed.fetchedAtUtc) || 0;
    memoryCache = { fetchedAtMs: fetchedMs, data: parsed };
    return parsed;
  }
  return null;
}

async function fetchNseMarketAnnouncements(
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

async function fetchBseMarketAnnouncements(
  fromDate: Date,
  toDate: Date
): Promise<{ status: 'OK' | 'UNAVAILABLE'; rawItems: Record<string, unknown>[] }> {
  try {
    const bse = getBseClient();
    const p1 = await Promise.race([
      bse.announcements({ pageNo: 1, fromDate, toDate, segment: 'equity' }),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 6500)),
    ]);
    if (!p1 || !Array.isArray(p1.announcements)) {
      return { status: 'UNAVAILABLE', rawItems: [] };
    }
    const items = [...(p1.announcements as Record<string, unknown>[])];
    if ((p1.totalCount ?? 0) > items.length && items.length > 0) {
      const p2 = await Promise.race([
        bse.announcements({ pageNo: 2, fromDate, toDate, segment: 'equity' }),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 4500)),
      ]);
      if (p2 && Array.isArray(p2.announcements)) {
        items.push(...(p2.announcements as Record<string, unknown>[]));
      }
    }
    return { status: 'OK', rawItems: items };
  } catch {
    return { status: 'UNAVAILABLE', rawItems: [] };
  }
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
      for (const b of blocks.slice(0, 20)) {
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

export async function getMarketAnnouncementsDashboard(params: {
  screenerRows: ReadonlyArray<ScreenerRow>;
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

  if (!params.forceRefresh && memoryCache && Date.now() - memoryCache.fetchedAtMs < ttlMs) {
    return memoryCache.data;
  }

  if (!params.forceRefresh) {
    const diskCached = loadCachedMarketAnnouncementsSnapshot(params.rootDir);
    if (diskCached) {
      const age = Date.now() - (Date.parse(diskCached.fetchedAtUtc) || 0);
      if (age < ttlMs) {
        return diskCached;
      }
    }
  }

  if (!params.forceRefresh && inFlightPromise) {
    return inFlightPromise;
  }

  const run = async (): Promise<MarketAnnouncementsResponse> => {
    const window = computeWeekendLookbackWindow(now);
    const lookup = buildScreenerLookup(params.screenerRows);

    const [nseRes, bseRes, rssRes] = await Promise.all([
      fetchNseMarketAnnouncements(window.fromDate, window.toDate),
      fetchBseMarketAnnouncements(window.fromDate, window.toDate),
      fetchBusinessNewsRssItems(),
    ]);

    const normalized: MarketAnnouncementItem[] = [];
    const dedupeKeys = new Set<string>();
    let filteredNoiseCount = 0;

    const pushAnnouncement = (raw: {
      source: MarketAnnouncementItem['source'];
      exchange: MarketAnnouncementItem['exchange'];
      symbol: string | null;
      companyName: string;
      headline: string;
      detail: string;
      subjectHint?: string;
      publishedAt: Date;
      attachmentUrl?: string | null;
    }) => {
      if (!raw.headline || raw.headline.length < 8) return;
      if (raw.publishedAt.getTime() < window.fromDate.getTime() - 60_000) return;

      const sym = raw.symbol ? raw.symbol.trim().toUpperCase() : null;
      const row =
        (sym ? lookup.bySymbol.get(sym) : undefined) ??
        matchCompanyInHeadline(`${raw.companyName} ${raw.headline}`, lookup);

      const resolvedSymbol = row?.symbol ?? sym;
      const dedupeKey = `${resolvedSymbol || raw.companyName.toUpperCase().slice(0, 18)}|${raw.headline.toUpperCase().slice(0, 64)}`;
      if (dedupeKeys.has(dedupeKey)) return;
      dedupeKeys.add(dedupeKey);

      const cls = classifyCorporateAnnouncement(raw.headline, raw.detail, raw.subjectHint);
      if (cls.isRoutineCompliance) {
        filteredNoiseCount += 1;
      }

      const isWeekendOrOffMarket = isTimestampWeekendOrOffMarketIst(raw.publishedAt);
      const decay = computeDecayWeight(raw.publishedAt, now, isWeekendOrOffMarket);
      const pricedIn = evaluatePricedInStatus({
        row,
        isWeekendOrOffMarket,
        sentiment: cls.sentiment,
      });

      const distFromEma21Pct =
        row?.ema21 && row.ema21 > 0
          ? Number((((row.closePrice - row.ema21) / row.ema21) * 100).toFixed(2))
          : null;

      const publishedIso = raw.publishedAt.toISOString();
      let candidateId = buildUniqueAnnouncementId(raw.exchange, dedupeKey, publishedIso);
      if (normalized.some((existing) => existing.id === candidateId)) {
        candidateId = `${candidateId}_${normalized.length}`;
      }

      normalized.push({
        id: candidateId,
        source: raw.source,
        exchange: raw.exchange,
        symbol: resolvedSymbol,
        companyName: row?.companyName || raw.companyName || resolvedSymbol || 'Corporate Filing',
        sector: row?.providerSector || null,
        headline: raw.headline.slice(0, 220),
        detail: raw.detail.slice(0, 360),
        category: cls.category,
        sentiment: cls.sentiment,
        isRoutineCompliance: cls.isRoutineCompliance,
        isWeekendOrOffMarket,
        publishedAtUtc: raw.publishedAt.toISOString(),
        publishedIstLabel: formatIstLabel(raw.publishedAt),
        eventDecayWeight: decay,
        materialScore: cls.materialScore,
        pricedInStatus: pricedIn.status,
        pricedInNote: pricedIn.note,
        fridayClosePrice: row?.closePrice ?? null,
        fridayChangePct: row?.changePct ?? null,
        distFromEma21Pct,
        fridayRvol: row?.rvol ?? null,
        fridayDelivPer: row?.delivPer ?? null,
        swingTier: row?.swingTier ?? null,
        liquidityPass: Boolean(row?.liquidityPass),
        attachmentUrl: raw.attachmentUrl ?? null,
      });
    };

    // Parse NSE filings
    for (const item of nseRes.rawItems.slice(0, 160)) {
      const symbol = String(item.symbol || '').trim().toUpperCase() || null;
      const companyName = String(item.sm_name || item.smIndustry || symbol || '').trim();
      const desc = String(item.desc || item.subject || '').trim();
      const detail = String(item.attchmntText || item.sm_isin || desc).trim();
      const headline = desc || detail;
      const pubDate =
        parseFlexibleDate(item.an_dt) ||
        parseFlexibleDate(item.exchdisstime) ||
        parseFlexibleDate(item.dt) ||
        now;
      const attch = item.attchmntFile ? String(item.attchmntFile) : null;

      pushAnnouncement({
        source: 'NSE_FILING',
        exchange: 'NSE',
        symbol,
        companyName,
        headline,
        detail,
        subjectHint: desc,
        publishedAt: pubDate,
        attachmentUrl: attch,
      });
    }

    // Parse BSE filings
    for (const item of bseRes.rawItems.slice(0, 160)) {
      const companyName = String(item.SLONGNAME || item.COMPANYNAME || '').trim();
      const headline = String(item.HEADLINE || item.NEWSSUB || '').trim();
      const detail = String(item.NEWSSUB || item.MORE || headline).trim();
      const subcat = String(item.SUBCATNAME || item.CATEGORYNAME || '').trim();
      const pubDate =
        parseFlexibleDate(item.DT_TM) ||
        parseFlexibleDate(item.NEWS_DT) ||
        parseFlexibleDate(item.DissemDT) ||
        now;
      const attachPath = item.ATTACHMENTNAME ? String(item.ATTACHMENTNAME) : '';
      const attachmentUrl = attachPath
        ? attachPath.startsWith('http')
          ? attachPath
          : `https://www.bseindia.com/xml-data/corpfiling/AttachLive/${attachPath}`
        : null;

      pushAnnouncement({
        source: 'BSE_FILING',
        exchange: 'BSE',
        symbol: null,
        companyName,
        headline,
        detail,
        subjectHint: subcat,
        publishedAt: pubDate,
        attachmentUrl,
      });
    }

    // Parse RSS headlines matched against Indian listed universe
    for (const rssItem of rssRes.items) {
      const matched = matchCompanyInHeadline(rssItem.title, lookup);
      if (!matched) continue;
      pushAnnouncement({
        source: 'RSS_NEWS',
        exchange: 'NEWS',
        symbol: matched.symbol,
        companyName: matched.companyName || matched.symbol,
        headline: rssItem.title,
        detail: `${rssItem.source} market update`,
        publishedAt: rssItem.pubDate ?? now,
        attachmentUrl: rssItem.url || null,
      });
    }

    // Sort: material catalysts first, then off-market/weekend priority, then most recent timestamp
    normalized.sort((a, b) => {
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

    const sourceStatuses: MarketAnnouncementsResponse['sources'] = [
      {
        name: 'NSE Corporate Filings',
        status: nseRes.status,
        count: normalized.filter((x) => x.source === 'NSE_FILING').length,
      },
      {
        name: 'BSE Corporate Filings',
        status: bseRes.status,
        count: normalized.filter((x) => x.source === 'BSE_FILING').length,
      },
      {
        name: 'Financial News RSS',
        status: rssRes.status,
        count: normalized.filter((x) => x.source === 'RSS_NEWS').length,
      },
    ];

    const anySourceOk = sourceStatuses.some((s) => s.status === 'OK');
    const allSourcesOk = sourceStatuses.every((s) => s.status === 'OK');
    const status: MarketAnnouncementsResponse['status'] = !anySourceOk
      ? 'DATA NOT AVAILABLE'
      : allSourcesOk
        ? 'OK'
        : 'PARTIAL';

    const payload: MarketAnnouncementsResponse = {
      available: anySourceOk,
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
      items: normalized.slice(0, 120),
      sectorCatalysts,
      note: !anySourceOk
        ? 'DATA NOT AVAILABLE (NSE/BSE announcement endpoints and RSS feeds unreachable)'
        : `${materialItems.length} material catalyst(s) captured (${weekendCount} weekend/off-market); ${filteredNoiseCount} routine compliance filing(s) filtered.`,
    };

    try {
      atomicWriteJsonSync(getCacheFilePath(params.rootDir), payload);
    } catch {
      // Cache persistence error is non-fatal
    }

    memoryCache = { fetchedAtMs: Date.now(), data: payload };
    return payload;
  };

  inFlightPromise = run().finally(() => {
    inFlightPromise = null;
  });

  return inFlightPromise;
}
