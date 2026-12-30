import { toIstDateIso } from './liveFetcher.ts';
import {
  isPublishedOnOrBeforeAsOfDate,
  parseCatalystDate,
} from './shortlistCatalystNormalizer.ts';

export type BrokerCallRating = 'BUY' | 'SELL' | 'HOLD' | 'NEUTRAL';

export interface BrokerCallShadowNote {
  symbol: string;
  brokerHouse: string;
  brokerRating: BrokerCallRating;
  brokerTarget12m: number | null;
  reportDate: string; // YYYY-MM-DD (IST)
  headline: string;
  source: string;
  sourceUrl?: string | null;
  publishedAtUtc?: string | null;
  sourceVerification?: 'UNVERIFIED';
  verified: false;
  horizon: '12M_INSTITUTIONAL_SHADOW';
  observationStatus: 'SHADOW_UNVERIFIED';
  shadowConfidenceCap: 50;
}

export interface BrokerCallCandidateInput {
  symbol?: string | null;
  companyName?: string | null;
  headline?: string | null;
  title?: string | null;
  source?: string | null;
  exchange?: string | null;
  kind?: string | null;
  publishedAtUtc?: string | null;
  publishedAt?: string | null;
  dateIso?: string | null;
  publishedIstLabel?: string | null;
  url?: string | null;
}

const CLICKBAIT_OR_LISTICLE_REGEX =
  /(?:\bbuy\s*,?\s*sell\s*(?:,|or)\s*hold\b|\bbuy\s+or\s+sell\s*\?|\bshould\s+you\s+(?:buy|sell|hold)\b|\bown\s+any\s*\?|\btop\s+\d+\s+(?:top\s+)?stocks?\b|\b\d+\s+(?:top\s+)?stock\s+picks\b|\bstocks?\s+to\s+(?:buy|sell|watch)\b|\bwith\s+up\s+to\s+\d+(?:\.\d+)?%\s+upside\b|\bshare\s+price\s+target\s+20\d{2}\b|\bforecast\s+(?:20\d{2}|bull\s+and\s+bear)\b|\bmodel\s+portfolio\s+rejig\b)/i;

const BULK_OR_FILING_SOURCE_REGEX =
  /(?:BULK_BLOCK|BULK\s*\/\s*BLOCK|NSE_FILING|BSE_FILING|NSE\s+ANNOUNCEMENT|BSE\s+CORPORATE)/i;

const BULK_OR_DEAL_HEADLINE_REGEX =
  /(?:^\s*(?:BULK|BLOCK)\s+(?:BUY|SELL)\b|\b(?:BULK|BLOCK)\s+DEAL\b)/i;

const LOW_QUALITY_SEO_SOURCE_REGEX =
  /\b(?:univest|tipranks|walletinvestor|gov\.capital)\b/i;

const BROKER_HOUSE_PATTERNS: Array<{ canonical: string; regex: RegExp }> = [
  { canonical: 'Motilal Oswal', regex: /\b(?:motilal\s+oswal|motilal)\b/i },
  { canonical: 'Jefferies', regex: /\bjefferies\b/i },
  { canonical: 'ICICI Securities', regex: /\bicici\s+securities\b/i },
  { canonical: 'ICICI Direct', regex: /\bicici\s+direct\b/i },
  { canonical: 'HDFC Securities', regex: /\bhdfc\s+(?:securities|sec)\b/i },
  { canonical: 'Kotak Neo', regex: /\bkotak\s+neo\b/i },
  { canonical: 'Kotak Securities', regex: /\bkotak\s+(?:securities|institutional|sec)\b/i },
  { canonical: 'Emkay Global', regex: /\bemkay(?:\s+global)?\b/i },
  { canonical: 'JM Financial', regex: /\bjm\s+financial\b/i },
  { canonical: 'Axis Securities', regex: /\baxis\s+(?:securities|sec|direct)\b/i },
  { canonical: 'Axis Capital', regex: /\baxis\s+capital\b/i },
  { canonical: 'Prabhudas Lilladher', regex: /\b(?:prabhudas\s+lilladher|pl\s+capital)\b/i },
  { canonical: 'Nirmal Bang', regex: /\bnirmal\s+bang\b/i },
  { canonical: 'Anand Rathi', regex: /\banand\s+rathi\b/i },
  { canonical: 'Sharekhan', regex: /\b(?:sharekhan|mirae\s+asset\s+sharekhan)\b/i },
  { canonical: 'Nuvama', regex: /\bnuvama(?:\s+wealth|\s+institutional)?\b/i },
  { canonical: 'Elara Capital', regex: /\belara(?:\s+capital)?\b/i },
  { canonical: 'Nomura', regex: /\bnomura\b/i },
  { canonical: 'Goldman Sachs', regex: /\bgoldman\s+sachs\b/i },
  { canonical: 'Morgan Stanley', regex: /\bmorgan\s+stanley\b/i },
  { canonical: 'CLSA', regex: /\bclsa\b/i },
  { canonical: 'Citi', regex: /\b(?:citi|citigroup)\b/i },
  { canonical: 'HSBC', regex: /\bhsbc\b/i },
  { canonical: 'UBS', regex: /\bubs\b/i },
  { canonical: 'Macquarie', regex: /\bmacquarie\b/i },
  { canonical: 'Bernstein', regex: /\bbernstein\b/i },
  { canonical: 'JP Morgan', regex: /\b(?:jp\s*morgan|jpmorgan)\b/i },
  { canonical: 'BofA', regex: /\b(?:bofa(?:\s+securities)?|bank\s+of\s+america)\b/i },
  { canonical: 'Investec', regex: /\binvestec\b/i },
  { canonical: 'DAM Capital', regex: /\bdam\s+capital\b/i },
  { canonical: 'Antique', regex: /\bantique(?:\s+stock)?\b/i },
  { canonical: 'IIFL', regex: /\biifl(?:\s+securities|\s+capital)?\b/i },
  { canonical: 'Dolat Capital', regex: /\bdolat(?:\s+capital)?\b/i },
  { canonical: 'Systematix', regex: /\bsystematix\b/i },
  { canonical: 'SBI Securities', regex: /\bsbi\s+(?:securities|cap|capsec)\b/i },
  { canonical: 'Geojit', regex: /\bgeojit\b/i },
  { canonical: 'Choice Broking', regex: /\bchoice\s+(?:broking|institutional)\b/i },
  { canonical: 'Centrum', regex: /\bcentrum(?:\s+broking)?\b/i },
];

const GENERIC_COMPANY_STOPWORDS = new Set([
  'INDIA', 'LIMITED', 'LTD', 'INDUSTRIES', 'INDUSTRIAL', 'CORPORATION', 'CORP',
  'ENTERPRISES', 'HOLDINGS', 'FINANCE', 'FINANCIAL', 'SERVICES', 'SOLUTIONS',
  'SYSTEMS', 'TECHNOLOGIES', 'TECHNOLOGY', 'PRIVATE', 'PUBLIC', 'THE', 'AND',
  'COMPANY', 'GROUP', 'GLOBAL', 'INTERNATIONAL', 'NATIONAL', 'INDIAN',
]);

function resolveRawCandidateDate(candidate: BrokerCallCandidateInput): string | null {
  const direct =
    (typeof candidate.publishedAtUtc === 'string' && candidate.publishedAtUtc.trim()) ||
    (typeof candidate.publishedAt === 'string' && candidate.publishedAt.trim()) ||
    (typeof candidate.dateIso === 'string' && candidate.dateIso.trim()) ||
    '';
  if (direct) return direct;

  if (typeof candidate.publishedIstLabel === 'string' && candidate.publishedIstLabel.trim()) {
    const cleaned = candidate.publishedIstLabel.trim().replace(/\s+IST$/i, '');
    if (/^\d{4}-\d{2}-\d{2}(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?$/.test(cleaned)) {
      return cleaned.includes(':') ? `${cleaned.replace(' ', 'T')}+05:30` : cleaned;
    }
    return cleaned;
  }
  return null;
}

function buildClauseTargetRegexes(symbol: string, companyName?: string | null): RegExp[] {
  const regexes: RegExp[] = [];
  const sym = symbol.trim().toUpperCase();
  if (sym) {
    regexes.push(new RegExp(`\\b${sym.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i'));
  }
  const cleanCompany = String(companyName || '')
    .toUpperCase()
    .replace(/\b(LIMITED|LTD|INDIA|PRIVATE|PVT|INDUSTRIES|CORP|CORPORATION)\b/g, ' ')
    .replace(/[^A-Z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const tokens = cleanCompany
    .split(/\s+/)
    .filter((t) => t.length >= 4 && !GENERIC_COMPANY_STOPWORDS.has(t));
  if (tokens.length >= 2) {
    regexes.push(
      new RegExp(`\\b${tokens[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s+${tokens[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i')
    );
  }
  if (tokens.length >= 1 && tokens[0].length >= 5) {
    regexes.push(new RegExp(`\\b${tokens[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i'));
  }
  return regexes;
}

function selectRelevantClauses(
  headline: string,
  symbol: string,
  companyName?: string | null
): string[] {
  const clauses = headline
    .split(/\s*[;|]\s*/)
    .map((c) => c.trim())
    .filter(Boolean);
  if (clauses.length <= 1) return clauses;

  const targetRegexes = buildClauseTargetRegexes(symbol, companyName);
  if (targetRegexes.length === 0) return [headline];

  const matched = clauses.filter((c) => targetRegexes.some((rx) => rx.test(c)));
  if (matched.length > 0) {
    if (matched.some((c) => detectBrokerHouse(c) !== null)) {
      return matched;
    }
    const continuation = clauses.filter(
      (c) =>
        !matched.includes(c) &&
        detectBrokerHouse(c) !== null &&
        !/\b(?:on|for)\s+[A-Z][a-zA-Z]{2,}\b/.test(c)
    );
    return continuation.length > 0 ? continuation : matched;
  }

  // If no individual clause explicitly carries the ticker/company name (e.g. generic prefix),
  // avoid leaking a multi-stock second clause onto this symbol.
  return [clauses[0]];
}

export function detectBrokerHouse(text: string): string | null {
  for (const entry of BROKER_HOUSE_PATTERNS) {
    if (entry.regex.test(text)) {
      return entry.canonical;
    }
  }
  return null;
}

export function detectBrokerRating(text: string): BrokerCallRating | null {
  const hasBuy =
    /\b(?:buy|accumulate|add|outperform|overweight)\b/i.test(text) ||
    /\bupgrades?\s+(?:stock|rating|call|shares?)?\s*(?:to\s+)?['"]?(?:buy|outperform|overweight|accumulate|add)['"]?\b/i.test(text);
  const hasSell =
    /\b(?:sell|reduce|underperform|underweight)\b/i.test(text) ||
    /\bdowngrades?\s+(?:stock|rating|call|shares?)?\s*(?:to\s+)?['"]?(?:sell|reduce|underperform|underweight)['"]?\b/i.test(text);
  const hasHold =
    /\b(?:maintains?|retains?|reaffirms?|keeps?|assigns?|with|on|rating\s*:?)\s+['"]?hold['"]?\b/i.test(text) ||
    /['":]\s*hold\b|\bhold\s*['":;]/i.test(text) ||
    /\bhold\s+(?:rating|call|tag|stance)\b/i.test(text);
  const hasNeutral = /\b(?:neutral|equal[- ]?weight|market\s+perform)\b/i.test(text);

  const hits = [hasBuy, hasSell, hasHold, hasNeutral].filter(Boolean).length;
  if (hits !== 1) {
    // Reject mixed/ambiguous "Buy or Sell" / conflicting clause combinations
    return null;
  }
  if (hasBuy) return 'BUY';
  if (hasSell) return 'SELL';
  if (hasHold) return 'HOLD';
  if (hasNeutral) return 'NEUTRAL';
  return null;
}

export function extractTargetPrice12m(text: string): number | null {
  const patterns = [
    /(?:target(?:\s+price)?|tp)\s*(?:of|at|set\s+at|raised\s+to|hiked\s+to|cut\s+to|kept\s+at|maintained\s+at|revised\s+to|to|:|=)?\s*(?:rs\.?|inr|₹)\s*([0-9][0-9,]*(?:\.[0-9]+)?)/i,
    /(?:rs\.?|inr|₹)\s*([0-9][0-9,]*(?:\.[0-9]+)?)\s*(?:target(?:\s+price)?|tp)/i,
  ];
  for (const rx of patterns) {
    const m = text.match(rx);
    if (!m?.[1]) continue;
    const rawNum = m[1].replace(/,/g, '');
    const parsed = Number(rawNum);
    if (Number.isFinite(parsed) && parsed > 1 && parsed < 500_000) {
      return Number(parsed.toFixed(2));
    }
  }
  return null;
}

function getBrokerSourcePriority(source: string): number {
  const s = (source || '').toUpperCase();
  if (s.includes('BUSINESS STANDARD')) return 30;
  if (s.includes('ECONOMIC TIMES')) return 25;
  if (s.includes('LIVEMINT')) return 20;
  if (s.includes('GOOGLE NEWS')) return 15;
  return 10;
}

/**
 * Extracts a strictly PIT-safe, horizon-separated 12M institutional BrokerCallShadowNote
 * inline from an existing normalized RSS/news candidate.
 * Returns null for undated, future-dated (> asOfDate), listicle/clickbait, or bulk-deal items.
 */
export function extractBrokerCallShadowNote(
  candidate: BrokerCallCandidateInput,
  asOfDate: string,
  expectedSymbol?: string,
  companyName?: string | null
): BrokerCallShadowNote | null {
  const cutoff = (asOfDate || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(cutoff)) return null;

  const sym = (expectedSymbol || candidate.symbol || '').trim().toUpperCase();
  if (!sym) return null;

  const kind = String(candidate.kind || '').trim().toUpperCase();
  if (kind === 'ANNOUNCEMENT') return null;

  const source = String(candidate.source || candidate.exchange || '').trim();
  if (BULK_OR_FILING_SOURCE_REGEX.test(source) || LOW_QUALITY_SEO_SOURCE_REGEX.test(source)) {
    return null;
  }

  const rawHeadline = String(candidate.headline || candidate.title || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!rawHeadline) return null;

  if (
    BULK_OR_DEAL_HEADLINE_REGEX.test(rawHeadline) ||
    CLICKBAIT_OR_LISTICLE_REGEX.test(rawHeadline)
  ) {
    return null;
  }

  const rawDate = resolveRawCandidateDate(candidate);
  if (!rawDate) return null;
  if (!isPublishedOnOrBeforeAsOfDate(rawDate, cutoff)) return null;

  const parsedDate = parseCatalystDate(rawDate);
  if (!parsedDate) return null;
  const reportDate = toIstDateIso(parsedDate);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(reportDate) || reportDate > cutoff) {
    return null;
  }

  const clauses = selectRelevantClauses(rawHeadline, sym, companyName);
  for (const clause of clauses) {
    const brokerHouse = detectBrokerHouse(clause);
    if (!brokerHouse) continue;
    const brokerRating = detectBrokerRating(clause);
    if (!brokerRating) continue;
    const brokerTarget12m = extractTargetPrice12m(clause);

    return {
      symbol: sym,
      brokerHouse,
      brokerRating,
      brokerTarget12m,
      reportDate,
      headline: rawHeadline,
      source: source || 'RSS News',
      sourceUrl: (() => {
        try {
          const url = new URL(String(candidate.url ?? ''));
          return url.protocol === 'https:' && !url.username && !url.password && url.href.length <= 2048 ? url.toString() : null;
        } catch { return null; }
      })(),
      publishedAtUtc: typeof candidate.publishedAtUtc === 'string' && Number.isFinite(Date.parse(candidate.publishedAtUtc))
        ? new Date(candidate.publishedAtUtc).toISOString() : null,
      sourceVerification: 'UNVERIFIED',
      verified: false,
      horizon: '12M_INSTITUTIONAL_SHADOW',
      observationStatus: 'SHADOW_UNVERIFIED',
      shadowConfidenceCap: 50,
    };
  }

  return null;
}

/**
 * Selects the single highest-priority PIT-valid BrokerCallShadowNote for a symbol as of `asOfDate`.
 * Hard-capped to 1 note per symbol per asOfDate.
 */
export function selectTopBrokerCallShadowNoteForSymbol(params: {
  symbol: string;
  companyName?: string | null;
  asOfDate: string;
  candidates: ReadonlyArray<BrokerCallCandidateInput>;
}): BrokerCallShadowNote | null {
  const sym = (params.symbol || '').trim().toUpperCase();
  if (!sym) return null;

  let best: BrokerCallShadowNote | null = null;
  for (const cand of params.candidates) {
    const candSym = (cand.symbol || sym).trim().toUpperCase();
    if (candSym !== sym) continue;
    const note = extractBrokerCallShadowNote(cand, params.asOfDate, sym, params.companyName);
    if (!note) continue;
    if (!best) {
      best = note;
      continue;
    }
    const noteHasTarget = note.brokerTarget12m !== null ? 1 : 0;
    const bestHasTarget = best.brokerTarget12m !== null ? 1 : 0;
    if (noteHasTarget !== bestHasTarget) {
      if (noteHasTarget > bestHasTarget) best = note;
      continue;
    }
    if (note.reportDate !== best.reportDate) {
      if (note.reportDate > best.reportDate) best = note;
      continue;
    }
    if (getBrokerSourcePriority(note.source) > getBrokerSourcePriority(best.source)) {
      best = note;
    }
  }
  return best;
}

export function formatBrokerCallShadowNoteHinglish(note: BrokerCallShadowNote): string {
  const targetStr =
    typeof note.brokerTarget12m === 'number' && Number.isFinite(note.brokerTarget12m)
      ? ` ₹${note.brokerTarget12m.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`
      : '';
  return `Broker View (12M Shadow): ${note.brokerHouse} — ${note.brokerRating}${targetStr} (${note.reportDate}, Swing T1/T2 se alag)`;
}
