import crypto from 'node:crypto';
import { isValidIsoCalendarDateFast } from './isoDateUtil.ts';
import { toIstDateIso } from './liveFetcher.ts';

export type CatalystSidecarFreshness = 'LIVE' | 'CACHED_STALE' | 'ERROR';
export type CatalystSidecarSentiment = 'BULLISH' | 'BEARISH' | 'NEUTRAL';

export interface CatalystSidecarItem {
  id: string;
  symbol: string;
  publishedAt: string; // YYYY-MM-DD
  headline: string;
  category: string;
  sentiment: CatalystSidecarSentiment;
  isBearishWarning: boolean;
  source: string;
  url: string | null;
  freshness: CatalystSidecarFreshness;
}

export interface CatalystSidecarSummary {
  freshness: CatalystSidecarFreshness;
  badge: string;
  headline: string;
  sentiment: CatalystSidecarSentiment;
  isBearishWarning: boolean;
}

export interface CatalystSidecarSnapshot {
  version: 'catalyst-bridge-3.1';
  readOnly: true;
  affectsScannerScore: false;
  affectsSlFloor: false;
  freshness: CatalystSidecarFreshness;
  fetchedAtUtc: string | null;
  feedErrors: string[];
  itemsCount: number;
  warningsCount: number;
  bySymbol: Record<string, CatalystSidecarItem[]>;
  items: CatalystSidecarItem[];
}

export interface FetchCatalystSidecarOptions {
  forceRefresh?: boolean;
  bridgeUrl?: string | null;
  fetchFn?: typeof fetch;
  nowMs?: number;
  timeoutMs?: number;
}

const DEFAULT_CACHE_TTL_MS = 5 * 60_000;
const DEFAULT_TIMEOUT_MS = 3_500;

let inMemoryCache: {
  snapshot: CatalystSidecarSnapshot;
  fetchedAtMs: number;
  bridgeUrl: string;
} | null = null;

const BEARISH_WARNING_PATTERNS = [
  /\b(bearish[_\s]warning|risk[_\s]alert)\b/i,
  /\b(sebi\s+(?:order|notice|penalty|investigation|action))\b/i,
  /\b(penalty|fine\s+of|fined|show\s+cause)\b/i,
  /\b(it\s+raid|ed\s+search|enforcement\s+directorate|summons|cbi)\b/i,
  /\b(fraud|default(?:ed|s)?|insolvency|nclt|litigation)\b/i,
  /\b(plant\s+shutdown|production\s+halt|fire\s+at|accident\s+at|strike)\b/i,
  /\b(auditor\s+resign|cfo\s+resign|ceo\s+resign|md\s+resign)\b/i,
  /\b(usfda\s+warning|warning\s+letter|import\s+alert|form\s+483)\b/i,
  /\b(rating\s+downgrade|downgraded|loss\s+widens|net\s+loss)\b/i,
  /\b(profit\s+slumps?|profit\s+drops?|profit\s+declines?|margin\s+collapse)\b/i,
];

function isSafeHttpsUrl(urlStr: string | null | undefined): boolean {
  if (typeof urlStr !== 'string') return false;
  const trimmed = urlStr.trim();
  if (!trimmed) return false;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    const host = u.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '[::1]' ||
      host === '0.0.0.0' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      host === 'metadata.google.internal' ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^169\.254\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function extractDateIso(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const match = /^(\d{4}-\d{2}-\d{2})(?:$|T|\s)/.exec(trimmed);
  if (match && isValidIsoCalendarDateFast(match[1])) {
    return match[1];
  }
  const parsedMs = Date.parse(trimmed);
  if (Number.isFinite(parsedMs)) {
    const iso = new Date(parsedMs).toISOString().slice(0, 10);
    return isValidIsoCalendarDateFast(iso) ? iso : null;
  }
  return null;
}

function computeTitleHash(text: string): string {
  const norm = String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  return crypto.createHash('sha256').update(norm).digest('hex').slice(0, 16);
}

function detectBearishWarning(category: string, sentiment: string, headline: string): boolean {
  const cat = category.toUpperCase();
  const sent = sentiment.toUpperCase();
  if (cat === 'BEARISH_WARNING' || cat === 'RISK_ALERT') return true;
  if (sent === 'BEARISH' || sent === 'NEGATIVE') return true;
  return BEARISH_WARNING_PATTERNS.some((p) => p.test(headline));
}

function createEmptySnapshot(
  freshness: CatalystSidecarFreshness,
  feedErrors: string[] = []
): CatalystSidecarSnapshot {
  return {
    version: 'catalyst-bridge-3.1',
    readOnly: true,
    affectsScannerScore: false,
    affectsSlFloor: false,
    freshness,
    fetchedAtUtc: null,
    feedErrors,
    itemsCount: 0,
    warningsCount: 0,
    bySymbol: {},
    items: [],
  };
}

export function clearCatalystSidecarCacheForTests(): void {
  inMemoryCache = null;
}

export function getCachedCatalystSidecar(nowMs = Date.now()): CatalystSidecarSnapshot {
  if (inMemoryCache) {
    const ageMs = nowMs - inMemoryCache.fetchedAtMs;
    if (
      Number.isFinite(nowMs) &&
      Number.isFinite(ageMs) &&
      ageMs >= 0 &&
      ageMs < DEFAULT_CACHE_TTL_MS &&
      inMemoryCache.snapshot.freshness === 'LIVE'
    ) {
      return inMemoryCache.snapshot;
    }
    const staleItems = inMemoryCache.snapshot.items.map((item) => ({ ...item, freshness: 'CACHED_STALE' as const }));
    const staleBySymbol = Object.fromEntries(
      Object.entries(inMemoryCache.snapshot.bySymbol).map(([symbol, items]) => [
        symbol,
        items.map((item) => ({ ...item, freshness: 'CACHED_STALE' as const })),
      ]),
    );
    const expiryNote = 'Cached catalyst sidecar is expired or has an invalid/future fetch timestamp';
    return {
      ...inMemoryCache.snapshot,
      freshness: 'CACHED_STALE',
      feedErrors: inMemoryCache.snapshot.feedErrors.includes(expiryNote)
        ? inMemoryCache.snapshot.feedErrors
        : [...inMemoryCache.snapshot.feedErrors, expiryNote],
      items: staleItems,
      bySymbol: staleBySymbol,
    };
  }
  const hasConfig = Boolean(
    (process.env.CATALYST_BRIDGE_URL || process.env.CATALYST_BRIDGE_JSON_URL)?.trim()
  );
  return createEmptySnapshot(
    hasConfig ? 'CACHED_STALE' : 'ERROR',
    hasConfig ? [] : ['CATALYST_BRIDGE_URL not configured']
  );
}

export interface ReadOnlyTickerAliasEntry {
  canonical: string;
  exactAliases: ReadonlyArray<string>;
  headlinePhrases: ReadonlyArray<string>;
}

/**
 * Strictly read-only ticker alias map (verified against nse_security_master.json & bse_scrip_map.json).
 * Resolves company names, legacy tickers, ISINs, and BSE scrip codes to canonical NSE symbols
 * so fewer catalyst/announcement rows fall back to "MARKET".
 */
export const READ_ONLY_TICKER_ALIASES: ReadonlyArray<ReadOnlyTickerAliasEntry> = [
  {
    canonical: 'SYMBIOTEC',
    exactAliases: [
      'SYMBIOTEC',
      'SYMBIOTEC PHARMALAB',
      'SYMBIOTEC PHARMALAB LIMITED',
      'SYMBIOTEC PHARMALAB LTD',
      'SYMBIOTEC PHARMA',
      '544889',
      'INE899I01028',
    ],
    headlinePhrases: ['SYMBIOTEC PHARMALAB', 'SYMBIOTEC PHARMA', 'SYMBIOTEC'],
  },
  {
    canonical: 'BLUESTONE',
    exactAliases: [
      'BLUESTONE',
      'BLUE STONE',
      'BLUESTONE JEWELLERY',
      'BLUESTONE JEWELLERY AND LIFESTYLE',
      'BLUESTONE JEWELLERY AND LIFESTYLE LIMITED',
      'BLUESTONE JEWELLERY AND LIFESTYLE LTD',
      'BLUESTONE JEWELLERY LIFESTYLE',
      'INE304W01038',
    ],
    headlinePhrases: [
      'BLUESTONE JEWELLERY AND LIFESTYLE',
      'BLUESTONE JEWELLERY',
      'BLUE STONE JEWELLERY',
      'BLUESTONE',
    ],
  },
  {
    canonical: 'MOTHERSON',
    exactAliases: [
      'MOTHERSON',
      'MOTHERSUMI',
      'SAMVARDHANA MOTHERSON',
      'SAMVARDHANA MOTHERSON INTERNATIONAL',
      'SAMVARDHANA MOTHERSON INTERNATIONAL LIMITED',
      'SAMVARDHANA MOTHERSON INTERNATIONAL LTD',
      'MOTHERSON SUMI',
      'MOTHERSON SUMI SYSTEMS',
      'SMIL',
      '517334',
      'INE775A01035',
    ],
    headlinePhrases: [
      'SAMVARDHANA MOTHERSON INTERNATIONAL',
      'SAMVARDHANA MOTHERSON',
      'MOTHERSON SUMI SYSTEMS',
      'MOTHERSON SUMI',
      'MOTHERSUMI',
      'MOTHERSON',
    ],
  },
  {
    canonical: 'TATAPOWER',
    exactAliases: [
      'TATAPOWER',
      'TATA POWER',
      'TATA POWER COMPANY',
      'TATA POWER COMPANY LIMITED',
      'TATA POWER COMPANY LTD',
      'TATA POWER CO',
      'TATA POWER CO LTD',
      '500400',
      'INE245A01021',
    ],
    headlinePhrases: [
      'TATA POWER COMPANY',
      'TATA POWER',
      'TATAPOWER',
    ],
  },
  // Verified active 2026 mainboard IPO read-only aliases (nse_security_master.json / bse_scrip_map.json)
  {
    canonical: 'HEGRAPHITE',
    exactAliases: ['HEGRAPHITE', 'HEG LIMITED', 'HEG LTD', 'INE0Y9J01020'],
    headlinePhrases: ['HEGRAPHITE', 'HEG LIMITED'],
  },
  {
    canonical: 'MAHACOAL',
    exactAliases: ['MAHACOAL', 'MAHANADI COALFIELDS', 'MAHANADI COALFIELDS LIMITED', 'MAHANADI COALFIELDS LTD', 'INE03K401026'],
    headlinePhrases: ['MAHANADI COALFIELDS', 'MAHACOAL'],
  },
  {
    canonical: 'TMCINDIA',
    exactAliases: ['TMCINDIA', 'TMC TRANSFORMERS', 'TMC TRANSFORMERS INDIA', 'TMC TRANSFORMERS INDIA LIMITED', 'INE1EKW01013'],
    headlinePhrases: ['TMC TRANSFORMERS', 'TMCINDIA'],
  },
  {
    canonical: 'INCRDFIN',
    exactAliases: ['INCRDFIN', 'INCRED HOLDINGS', 'INCRED HOLDINGS LIMITED', 'INCRED HOLDINGS LTD', 'INE732W01014'],
    headlinePhrases: ['INCRED HOLDINGS', 'INCRDFIN'],
  },
  {
    canonical: 'ATOMBERG',
    exactAliases: ['ATOMBERG', 'ATOMBERG TECHNOLOGIES', 'ATOMBERG TECHNOLOGIES LIMITED', 'ATOMBERG TECHNOLOGIES LTD', 'INE0PF101013'],
    headlinePhrases: ['ATOMBERG TECHNOLOGIES', 'ATOMBERG'],
  },
  {
    canonical: 'PRISMOYO',
    exactAliases: ['PRISMOYO', 'ORAVEL STAYS', 'ORAVEL STAYS LIMITED', 'ORAVEL STAYS LTD', 'INE561T01021'],
    headlinePhrases: ['ORAVEL STAYS', 'PRISMOYO'],
  },
  {
    canonical: 'RUNWALENTR',
    exactAliases: ['RUNWALENTR', 'RUNWAL ENTERPRISES', 'RUNWAL ENTERPRISES LIMITED', 'RUNWAL ENTERPRISES LTD', '544959', 'INE804W01029'],
    headlinePhrases: ['RUNWAL ENTERPRISES', 'RUNWALENTR'],
  },
  {
    canonical: 'VEEFIN',
    exactAliases: ['VEEFIN', 'VEEFIN SOLUTIONS', 'VEEFIN SOLUTIONS LIMITED', 'VEEFIN SOLUTIONS LTD', 'INE0Q0M01015'],
    headlinePhrases: ['VEEFIN SOLUTIONS', 'VEEFIN'],
  },
  {
    canonical: 'SHUKRAMED',
    exactAliases: ['SHUKRAMED', 'SHUKRA MEDTECH', 'SHUKRA MEDTECH LIMITED', 'SHUKRA MEDTECH LTD', 'INE551C01044'],
    headlinePhrases: ['SHUKRA MEDTECH', 'SHUKRAMED'],
  },
  {
    canonical: 'ARMEE',
    exactAliases: ['ARMEE', 'ARMEE INFOTECH', 'ARMEE INFOTECH LIMITED', 'ARMEE INFOTECH LTD', 'INE0TWE01016'],
    headlinePhrases: ['ARMEE INFOTECH', 'ARMEE'],
  },
  {
    canonical: 'PARASHLTH',
    exactAliases: ['PARASHLTH', 'PARAS HEALTHCARE', 'PARAS HEALTHCARE LIMITED', 'PARAS HEALTHCARE LTD', 'INE661T01029'],
    headlinePhrases: ['PARAS HEALTHCARE', 'PARASHLTH'],
  },
  {
    canonical: 'AEROPLANE',
    exactAliases: ['AEROPLANE', 'AMIR CHAND JAGDISH KUMAR', 'AMIR CHAND JAGDISH KUMAR EXPORTS', 'AMIR CHAND JAGDISH KUMAR EXPORTS LIMITED', '544743', 'INE05TO01019'],
    headlinePhrases: ['AMIR CHAND JAGDISH KUMAR', 'AEROPLANE'],
  },
  {
    canonical: 'RENTOMOJO',
    exactAliases: ['RENTOMOJO', 'RENTOMOJO LIMITED', 'RENTOMOJO LTD', 'INE08T701025'],
    headlinePhrases: ['RENTOMOJO'],
  },
  {
    canonical: 'MANIPALHOS',
    exactAliases: ['MANIPALHOS', 'MANIPAL HEALTH ENTERPRISES', 'MANIPAL HEALTH ENTERPRISES LIMITED', 'MANIPAL HEALTH ENTERPRISES LTD', '544847', 'INE459N01021'],
    headlinePhrases: ['MANIPAL HEALTH ENTERPRISES', 'MANIPALHOS'],
  },
];

const EXACT_ALIAS_LOOKUP: ReadonlyMap<string, string> = (() => {
  const map = new Map<string, string>();
  for (const entry of READ_ONLY_TICKER_ALIASES) {
    for (const alias of entry.exactAliases) {
      map.set(alias, entry.canonical);
    }
  }
  return map;
})();

const HEADLINE_ALIAS_MATCHERS: ReadonlyArray<{ canonical: string; regex: RegExp }> = (() => {
  const pairs: Array<{ canonical: string; phrase: string }> = [];
  for (const entry of READ_ONLY_TICKER_ALIASES) {
    for (const phrase of entry.headlinePhrases) {
      pairs.push({ canonical: entry.canonical, phrase });
    }
  }
  pairs.sort((a, b) => b.phrase.length - a.phrase.length);
  return pairs.map(({ canonical, phrase }) => ({
    canonical,
    regex: new RegExp(`\\b${phrase.replace(/\s+/g, '\\s+')}\\b`, 'i'),
  }));
})();

export function resolveReadOnlyTickerAlias(
  rawSymbol: string | null | undefined,
  headlineText?: string | null
): string | null {
  const cleanedRaw = String(rawSymbol ?? '')
    .trim()
    .toUpperCase()
    .replace(/\.(NS|BO)$/i, '')
    .trim();

  if (cleanedRaw && cleanedRaw !== 'MARKET') {
    const lookupKey = cleanedRaw
      .replace(/[^A-Z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (lookupKey) {
      const exact = EXACT_ALIAS_LOOKUP.get(lookupKey);
      if (exact) return exact;
      const withoutLtd = lookupKey
        .replace(/\b(LIMITED|LTD|PVT|PRIVATE|INC|CORP)\b/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (withoutLtd) {
        const normalizedHit = EXACT_ALIAS_LOOKUP.get(withoutLtd);
        if (normalizedHit) return normalizedHit;
      }
    }
    return cleanedRaw;
  }

  const text = String(headlineText ?? '').trim();
  if (text) {
    for (const matcher of HEADLINE_ALIAS_MATCHERS) {
      if (matcher.regex.test(text)) {
        return matcher.canonical;
      }
    }
  }
  return null;
}

export function getCatalystSidecarForSymbol(symbol: string): CatalystSidecarItem[] {
  const snap = getCachedCatalystSidecar();
  const cleanSym = resolveReadOnlyTickerAlias(symbol) ?? String(symbol || '').trim().toUpperCase();
  if (!cleanSym || !snap.bySymbol) return [];
  return snap.bySymbol[cleanSym] ?? [];
}

export function getTopCatalystSidecarForSymbol(symbol: string): CatalystSidecarItem | null {
  const items = getCatalystSidecarForSymbol(symbol);
  return items.length > 0 ? items[0] : null;
}

export async function fetchCatalystSidecar(
  options: FetchCatalystSidecarOptions = {}
): Promise<CatalystSidecarSnapshot> {
  const nowMs = options.nowMs ?? Date.now();
  const rawUrl = (
    options.bridgeUrl ??
    process.env.CATALYST_BRIDGE_URL ??
    process.env.CATALYST_BRIDGE_JSON_URL ??
    ''
  ).trim();

  if (!rawUrl) {
    if (inMemoryCache) {
      return {
        ...inMemoryCache.snapshot,
        freshness: 'CACHED_STALE',
        feedErrors: [...inMemoryCache.snapshot.feedErrors, 'CATALYST_BRIDGE_URL is unset; serving stale cache'],
      };
    }
    return createEmptySnapshot('ERROR', ['CATALYST_BRIDGE_URL is unset; no bridge endpoint configured']);
  }

  if (!isSafeHttpsUrl(rawUrl)) {
    if (inMemoryCache) {
      return {
        ...inMemoryCache.snapshot,
        freshness: 'CACHED_STALE',
        feedErrors: ['Invalid or unsafe CATALYST_BRIDGE_URL protocol/target; serving stale cache'],
      };
    }
    return createEmptySnapshot('ERROR', ['Invalid or unsafe CATALYST_BRIDGE_URL protocol/target']);
  }

  const isCacheFresh =
    inMemoryCache &&
    inMemoryCache.bridgeUrl === rawUrl &&
    nowMs >= inMemoryCache.fetchedAtMs &&
    nowMs - inMemoryCache.fetchedAtMs < DEFAULT_CACHE_TTL_MS &&
    inMemoryCache.snapshot.freshness === 'LIVE';

  if (!options.forceRefresh && isCacheFresh && inMemoryCache) {
    return inMemoryCache.snapshot;
  }

  const fetchUrl = new URL(rawUrl);
  if (options.forceRefresh) {
    fetchUrl.searchParams.set('refresh', '1');
  }

  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const controller = new AbortController();
  const timeoutTimer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetchFn(fetchUrl.toString(), {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });

    if (!res.ok) {
      const errText = `HTTP ${res.status} from catalyst bridge`;
      if (inMemoryCache) {
        return {
          ...inMemoryCache.snapshot,
          freshness: 'CACHED_STALE',
          feedErrors: [errText],
        };
      }
      return createEmptySnapshot('ERROR', [errText]);
    }

    const payload = (await res.json()) as unknown;
    const rawList: unknown[] = Array.isArray(payload)
      ? payload
      : payload && typeof payload === 'object' && Array.isArray((payload as { items?: unknown }).items)
        ? (payload as { items: unknown[] }).items
        : payload && typeof payload === 'object' && Array.isArray((payload as { rows?: unknown }).rows)
          ? (payload as { rows: unknown[] }).rows
          : payload && typeof payload === 'object' && Array.isArray((payload as { catalysts?: unknown }).catalysts)
            ? (payload as { catalysts: unknown[] }).catalysts
            : [];

    const items: CatalystSidecarItem[] = [];
    const bySymbol: Record<string, CatalystSidecarItem[]> = {};
    const seenDedupe = new Set<string>();
    let warningsCount = 0;

    const todayIso = toIstDateIso(new Date(nowMs));

    for (const entry of rawList) {
      if (!entry || typeof entry !== 'object') continue;
      const rec = entry as Record<string, unknown>;
      const headline = String(rec.headline || rec.title || rec.summary || '').trim();
      const rawSym = String(rec.symbol || rec.ticker || rec.companyName || '').trim();
      const symbol = resolveReadOnlyTickerAlias(rawSym, headline) ?? '';
      if (!symbol || !headline) continue;

      const dateRaw = rec.publishedAt || rec.publishedAtUtc || rec.date || rec.dateIso;
      const publishedAt = extractDateIso(dateRaw);
      if (!publishedAt || publishedAt > todayIso) {
        // Fail-closed PIT check: ignore undated or future-dated records
        continue;
      }

      const dedupeKey = `${symbol}|${publishedAt}|${computeTitleHash(headline)}`;
      if (seenDedupe.has(dedupeKey)) continue;
      seenDedupe.add(dedupeKey);

      const category = String(rec.category || rec.type || 'ANNOUNCEMENT').trim().toUpperCase();
      const rawSent = String(rec.sentiment || '').trim().toUpperCase();
      const sentiment: CatalystSidecarSentiment =
        rawSent === 'BULLISH' || rawSent === 'POSITIVE'
          ? 'BULLISH'
          : rawSent === 'BEARISH' || rawSent === 'NEGATIVE'
            ? 'BEARISH'
            : 'NEUTRAL';

      const isBearishWarning = detectBearishWarning(category, sentiment, headline);
      if (isBearishWarning) warningsCount++;

      const item: CatalystSidecarItem = {
        id: dedupeKey,
        symbol,
        publishedAt,
        headline,
        category,
        sentiment,
        isBearishWarning,
        source: String(rec.source || 'Catalyst Bridge 3.1').trim(),
        url: typeof rec.url === 'string' && isSafeHttpsUrl(rec.url) ? rec.url : null,
        freshness: 'LIVE',
      };

      items.push(item);
      if (!bySymbol[symbol]) {
        bySymbol[symbol] = [];
      }
      bySymbol[symbol].push(item);
    }

    // Sort newest-first, then warnings first
    items.sort((a, b) => {
      if (a.publishedAt !== b.publishedAt) return b.publishedAt.localeCompare(a.publishedAt);
      if (a.isBearishWarning !== b.isBearishWarning) return a.isBearishWarning ? -1 : 1;
      return a.symbol.localeCompare(b.symbol);
    });

    const snapshot: CatalystSidecarSnapshot = {
      version: 'catalyst-bridge-3.1',
      readOnly: true,
      affectsScannerScore: false,
      affectsSlFloor: false,
      freshness: 'LIVE',
      fetchedAtUtc: new Date(nowMs).toISOString(),
      feedErrors: [],
      itemsCount: items.length,
      warningsCount,
      bySymbol,
      items,
    };

    inMemoryCache = {
      snapshot,
      fetchedAtMs: nowMs,
      bridgeUrl: rawUrl,
    };

    return snapshot;
  } catch (err) {
    const errorMsg = (err as Error)?.message || 'Bridge fetch failed';
    if (inMemoryCache) {
      return {
        ...inMemoryCache.snapshot,
        freshness: 'CACHED_STALE',
        feedErrors: [errorMsg],
      };
    }
    return createEmptySnapshot('ERROR', [errorMsg]);
  } finally {
    clearTimeout(timeoutTimer);
  }
}
