import type {
  NewsClassificationLabel,
  NewsVerificationStatus,
} from '../src/types/trading.ts';

export interface NewsClassificationResult {
  classification: NewsClassificationLabel;
  sentiment: 'POSITIVE' | 'NEGATIVE' | 'NEUTRAL';
  isRiskAlert: boolean;
  negatedRiskCleared: boolean;
  verificationStatus: NewsVerificationStatus;
  positiveHits: string[];
  negativeHits: string[];
  riskHits: string[];
  negatedRiskHits: string[];
}

const CLAUSE_SPLIT_REGEX = /(?:[;|.!?]+|\s+[—–-]\s+|\b(?:but|however|although|though|while|whereas|despite)\b)/i;

const NEGATED_RISK_REGEX =
  /\b(?:no\s+(?:fraud|scam|embezzlement|default|irregularity|irregularities|wrongdoing|penalty|penalties|fine|fines|downgrade|adverse\s+(?:order|finding|impact))|not\s+(?:guilty|involved\s+in\s+(?:any\s+)?fraud|downgraded|penalized|penalised|fined|liable)|den(?:y|ies|ied)\s+(?:all\s+|any\s+)?(?:allegations?|claims?|fraud|irregularit(?:y|ies)|wrongdoing|default|raid|rumou?rs?|report)|refut(?:e|es|ed)\s+(?:all\s+|any\s+)?(?:allegations?|claims?|fraud|report)|reject(?:s|ed)?\s+(?:fraud|allegations?|claims?)|clear(?:s|ed)?\s+(?:of|in)\s+(?:fraud|allegations?|charges?|investigation|probe)|exonerate[ds]?|clean\s+chit|absolve[ds]?|(?:fraud|penalty|penalties|fine|notice|show[- ]?cause|investigation|probe|proceedings?|case|litigation|order|demand)\b[^.;|]{0,40}\b(?:dismissed|quashed|set\s+aside|stayed|withdrawn|dropped|waived|revoked|closed|overturned|vacated)|(?:dismissed|quashed|set\s+aside|stayed|withdrawn|dropped|waived|revoked|overturned|vacated)\b[^.;|]{0,40}\b(?:fraud|penalty|penalties|fine|notice|show[- ]?cause|investigation|probe|proceedings?|case|litigation|order|demand)|avoid(?:s|ed)?\s+(?:default|downgrade|penalty)|without\s+(?:any\s+)?(?:penalty|fine|liability)|baseless\s+allegations?|relief\s+(?:from|on|in)\s+(?:penalty|fine|tax\s+demand|notice))\b/i;

const RISK_ALERT_KEYWORDS: Array<{ label: string; regex: RegExp }> = [
  { label: 'fraud', regex: /\b(fraud|fraudulent|embezzlement|misappropriation|scam|siphoning|irregularit(?:y|ies)|wrongdoing)\b/i },
  { label: 'penalty', regex: /\b(penalty|penalties|penalized|penalised|fine|fined)\b/i },
  { label: 'downgrade', regex: /\b(downgrade|downgraded|downgrades)\b/i },
  { label: 'default', regex: /\b(default|defaulted|insolvency|nclt|bankruptcy)\b/i },
  { label: 'regulatory', regex: /\b(sebi\s+notice|show[- ]?cause\s+notice|enforcement\s+directorate|ed\s+raid|it\s+raid|search\s+and\s+seizure|suspended|delisting)\b/i },
];

const NEGATED_POSITIVE_REGEX =
  /\b(?:no\s+(?:order|growth|dividend|profit|approval|expansion|buyback)|fails?\s+to\s+(?:win|secure|bag|meet|get\s+approval)|failed\s+to\s+(?:win|secure|bag)|(?:order|contract|deal|loa|tender|expansion|buyback|dividend)\b[^.;|]{0,30}\b(?:cancelled|canceled|terminated|scrapped|rejected|revoked|deferred|withdrawn|skipped|missed)|(?:cancelled|canceled|terminated|scrapped)\b[^.;|]{0,30}\b(?:order|contract|deal|loa|tender))\b/i;

const POSITIVE_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: 'order win', regex: /\b(order\s+win|wins?\s+(?:an?\s+)?order|bags?\s+(?:an?\s+)?order|bagged|awarded|letter\s+of\s+award|loa\b|contract\s+win|work\s+order|purchase\s+order|supply\s+agreement)\b/i },
  { label: 'earnings growth', regex: /\b(profit\s+(?:rises?|jumps?|surges?|soars?|doubles?|up)|net\s+profit\s+(?:up|rises?|jumps?)|pat\s+(?:up|rises?|jumps?)|revenue\s+(?:rises?|jumps?|surges?|up)|margin\s+expan(?:ds?|sion)|beat(?:s)?\s+estimates?)\b/i },
  { label: 'corporate catalyst', regex: /\b(expansion|capex|new\s+plant|launch(?:es|ed)?|export\s+growth|joint\s+venture|strategic\s+partnership|acquisition|acquires|dividend|buyback|bonus\s+issue|upgrade[ds]?|outperform|approval|clean\s+chit|cleared\s+of|(?:penalty|show[- ]?cause|tax\s+demand|order|notice)\s+(?:notice\s+|order\s+)?(?:quashed|dismissed|set\s+aside|vacated|overturned|withdrawn))\b/i },
];

const NEGATIVE_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: 'earnings weakness', regex: /\b(net\s+loss|reports?\s+loss|widens?\s+loss|profit\s+(?:falls?|drops?|declines?|slumps?|plunges?|dips?)|net\s+profit\s+down|pat\s+down|weak\s+results?|revenue\s+(?:falls?|drops?|declines?)|misses?\s+estimates?)\b/i },
  { label: 'adverse event', regex: /\b(slump|plunge|selloff|resign(?:s|ed|ation)?|termination|terminates|cancel(?:s|led|ed|lation)?|raid|investigation|litigation|tax\s+demand|debt\s+restructuring)\b/i },
];

const UNVERIFIED_RUMOR_REGEX =
  /\b(sources?\s+say|according\s+to\s+sources?|reportedly|rumou?r(?:ed|s)?|unconfirmed|market\s+buzz|speculat(?:ion|ed)|likely\s+to|may\s+(?:consider|acquire|raise|bid)|talks\s+to)\b/i;

function hasLocalNegationBefore(clause: string, matchIndex: number): boolean {
  const windowStart = Math.max(0, matchIndex - 36);
  const prefix = clause.slice(windowStart, matchIndex);
  return /\b(?:no|not|never|without|den(?:y|ies|ied)|refut(?:e|es|ed)|reject(?:s|ed)?|clear(?:s|ed)?|exonerate[ds]?|avoid(?:s|ed)?|free\s+of|baseless|allegedly\s+no)\s+(?:\w+\s+){0,3}$/i.test(
    prefix
  );
}

export function detectNewsVerificationStatus(
  _source: string,
  text: string,
  kind?: 'NEWS' | 'ANNOUNCEMENT'
): NewsVerificationStatus {
  // Source labels supplied by RSS / third-party providers are descriptive metadata,
  // not proof of exchange provenance. Only the audited official-announcement producer
  // assigns kind=ANNOUNCEMENT; NEWS rows remain secondary even if their label says NSE/BSE.
  if (kind === 'ANNOUNCEMENT') {
    return 'OFFICIAL_FILING';
  }
  if (UNVERIFIED_RUMOR_REGEX.test(text)) {
    return 'UNVERIFIED';
  }
  return 'SECONDARY_MEDIA';
}

export function classifyNewsHeadline(
  text: string,
  options?: {
    source?: string;
    kind?: 'NEWS' | 'ANNOUNCEMENT';
    categoryHint?: string;
  }
): NewsClassificationResult {
  const cleanText = String(text || '').replace(/\s+/g, ' ').trim();
  const verificationStatus = detectNewsVerificationStatus(
    options?.source || '',
    cleanText,
    options?.kind
  );

  const positiveHits: string[] = [];
  const negativeHits: string[] = [];
  const riskHits: string[] = [];
  const negatedRiskHits: string[] = [];

  if (options?.categoryHint === 'ORDER_WIN' && !NEGATED_POSITIVE_REGEX.test(cleanText)) {
    positiveHits.push('order win (official category)');
  }

  const clauses = cleanText
    .split(CLAUSE_SPLIT_REGEX)
    .map((c) => c.trim())
    .filter(Boolean);

  for (const clause of clauses) {
    const clauseHasNegatedRisk = NEGATED_RISK_REGEX.test(clause);
    const clauseHasNegatedPos = NEGATED_POSITIVE_REGEX.test(clause);
    if (clauseHasNegatedRisk && !negatedRiskHits.includes('negated risk')) {
      negatedRiskHits.push('negated risk');
    }

    // Check active risk phrases in this clause
    for (const rk of RISK_ALERT_KEYWORDS) {
      const m = rk.regex.exec(clause);
      if (!m) continue;
      if (clauseHasNegatedRisk || hasLocalNegationBefore(clause, m.index)) {
        if (!negatedRiskHits.includes(rk.label)) negatedRiskHits.push(rk.label);
      } else {
        if (!riskHits.includes(rk.label)) riskHits.push(rk.label);
        if (!negativeHits.includes(rk.label)) negativeHits.push(rk.label);
      }
    }

    // Check non-risk negative patterns in this clause
    for (const np of NEGATIVE_PATTERNS) {
      const m = np.regex.exec(clause);
      if (!m) continue;
      if (clauseHasNegatedRisk || hasLocalNegationBefore(clause, m.index)) {
        if (!negatedRiskHits.includes(np.label)) negatedRiskHits.push(np.label);
      } else if (!negativeHits.includes(np.label)) {
        negativeHits.push(np.label);
      }
    }

    // If a positive phrase was explicitly negated ("order cancelled", "no growth"), count as negative
    if (clauseHasNegatedPos && !negativeHits.includes('cancelled/negated catalyst')) {
      negativeHits.push('cancelled/negated catalyst');
    }

    // Check positive catalysts in this clause
    for (const pp of POSITIVE_PATTERNS) {
      const m = pp.regex.exec(clause);
      if (!m) continue;
      if (clauseHasNegatedPos || hasLocalNegationBefore(clause, m.index)) continue;
      if (!positiveHits.includes(pp.label)) positiveHits.push(pp.label);
    }
  }

  const hasPos = positiveHits.length > 0;
  const hasNeg = negativeHits.length > 0;
  const negatedRiskCleared = negatedRiskHits.length > 0 && riskHits.length === 0;

  let classification: NewsClassificationLabel = 'NEUTRAL';
  if (hasPos && hasNeg) {
    classification = 'MIXED';
  } else if (hasNeg) {
    classification = 'NEGATIVE';
  } else if (hasPos) {
    classification =
      verificationStatus === 'UNVERIFIED' ? 'UNVERIFIED' : 'POSITIVE';
  } else if (verificationStatus === 'UNVERIFIED') {
    classification = 'UNVERIFIED';
  }

  let sentiment: 'POSITIVE' | 'NEGATIVE' | 'NEUTRAL' = 'NEUTRAL';
  if (classification === 'POSITIVE') sentiment = 'POSITIVE';
  else if (classification === 'NEGATIVE') sentiment = 'NEGATIVE';
  else if (classification === 'MIXED') {
    sentiment =
      riskHits.length > 0 && positiveHits.length <= negativeHits.length
        ? 'NEGATIVE'
        : 'NEUTRAL';
  }

  return {
    classification,
    sentiment,
    isRiskAlert: riskHits.length > 0,
    negatedRiskCleared,
    verificationStatus,
    positiveHits,
    negativeHits,
    riskHits,
    negatedRiskHits,
  };
}

const DEDUP_STOP_WORDS = new Set([
  'the',
  'a',
  'an',
  'and',
  'or',
  'of',
  'to',
  'in',
  'on',
  'for',
  'with',
  'by',
  'at',
  'from',
  'as',
  'is',
  'are',
  'its',
  'says',
  'said',
  'ltd',
  'limited',
  'india',
  'company',
  'corp',
  'update',
  'breaking',
  'exclusive',
  'report',
  'reports',
  'reported',
  'exchange',
  'filing',
  'discloses',
  'disclosed',
  'intimation',
  'reg',
  'regulation',
  'sebi',
  'lodr',
  'press',
  'release',
]);

export function normalizeHeadlineForDedup(headline: string): string {
  let s = String(headline || '').trim();
  // Strip wire prefixes like "PTI:", "Reuters:", "Update:", "Breaking:"
  s = s.replace(
    /^(?:pti|ani|ians|reuters|bloomberg|cnbc|et\s*now|update|breaking|exclusive|just\s*in)\s*[:\-–|]\s*/i,
    ''
  );
  // Strip trailing publisher / outlet suffix "- Economic Times", "| Business Standard"
  s = s.replace(
    /\s+(?:[-|–])\s+(?:economic\s+times|business\s+standard|moneycontrol|livemint|mint|cnbc|ndtv|reuters|pti|financial\s+express|hindu\s+business\s+line|google\s+news).*$/i,
    ''
  );
  // Strip bracketed wire/update annotations
  s = s.replace(/\[(?:updated|watch|video|live|exclusive)\]/gi, ' ');
  // Normalize currency & percent notation
  s = s
    .replace(/₹/g, ' rs ')
    .replace(/\b(?:rs\.?|inr)\b/gi, ' rs ')
    .replace(/\b(?:crores?|crs?\.?)\b/gi, ' cr ')
    .replace(/%/g, ' pct ');

  return s
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenizeHeadline(normalized: string): string[] {
  if (!normalized) return [];
  return normalized
    .split(/\s+/)
    .filter((tok) => tok.length >= 2 && !DEDUP_STOP_WORDS.has(tok));
}

export function areHeadlinesDuplicate(
  headlineA: string,
  headlineB: string,
  dateIsoA?: string,
  dateIsoB?: string,
  maxDateGapDays = 2
): boolean {
  if (dateIsoA && dateIsoB) {
    const msA = Date.parse(`${dateIsoA.slice(0, 10)}T00:00:00Z`);
    const msB = Date.parse(`${dateIsoB.slice(0, 10)}T00:00:00Z`);
    if (Number.isFinite(msA) && Number.isFinite(msB)) {
      const gapDays = Math.abs(msA - msB) / 86_400_000;
      if (gapDays > maxDateGapDays) return false;
    }
  }

  const normA = normalizeHeadlineForDedup(headlineA);
  const normB = normalizeHeadlineForDedup(headlineB);
  if (!normA || !normB) return false;

  const compactA = normA.replace(/\s+/g, '');
  const compactB = normB.replace(/\s+/g, '');
  if (compactA === compactB) return true;
  if (compactA.length >= 32 && compactB.length >= 32) {
    if (compactA.slice(0, 48) === compactB.slice(0, 48)) return true;
  }

  const tokensA = tokenizeHeadline(normA);
  const tokensB = tokenizeHeadline(normB);
  if (tokensA.length < 3 || tokensB.length < 3) return false;

  const setA = new Set(tokensA);
  const setB = new Set(tokensB);
  let overlap = 0;
  for (const tok of setA) {
    if (setB.has(tok)) overlap++;
  }

  const minSize = Math.min(setA.size, setB.size);
  const unionSize = setA.size + setB.size - overlap;
  const jaccard = unionSize > 0 ? overlap / unionSize : 0;
  const containment = minSize > 0 ? overlap / minSize : 0;

  if (jaccard >= 0.68) return true;
  if (minSize >= 4 && containment >= 0.85) return true;
  return false;
}

export function getSourceAuthorityRank(
  source: string,
  kind?: 'NEWS' | 'ANNOUNCEMENT'
): number {
  const s = (source || '').toUpperCase();
  // Exchange authority is carried by the audited producer's typed provenance,
  // never by a publisher/source label that a secondary feed can freely supply.
  if (kind === 'ANNOUNCEMENT') {
    if (s.includes('NSE XBRL')) return 50;
    if (s.includes('NSE FILING') || s.includes('NSE ANNOUNCEMENT')) return 45;
    return 40;
  }
  if (
    s.includes('ECONOMIC TIMES') ||
    s.includes('BUSINESS STANDARD') ||
    s.includes('MONEYCONTROL') ||
    s.includes('LIVEMINT')
  ) {
    return 20;
  }
  if (s.includes('GOOGLE NEWS') || s.includes('INDIA NEWS')) return 10;
  return 15;
}

export interface DeduplicatableNewsLike {
  headline: string;
  source: string;
  dateIso: string;
  publishedAt?: string | null;
  kind?: 'NEWS' | 'ANNOUNCEMENT';
  details?: string;
  url?: string;
  deduplicatedSources?: string[];
}

export function deduplicateNewsItems<T extends DeduplicatableNewsLike>(
  items: ReadonlyArray<T>,
  options?: { limit?: number; maxDateGapDays?: number }
): T[] {
  const maxDateGapDays = options?.maxDateGapDays ?? 2;
  const limit = options?.limit ?? items.length;

  // Sort by:
  // 1) Higher source authority first (so official NSE/BSE filings ALWAYS beat secondary media for the same event)
  // 2) Richer details / valid URL
  // 3) Newer dateIso / publishedAt
  const prioritized = [...items]
    .filter((i) => i && i.headline && i.headline.trim().length > 0)
    .sort((a, b) => {
      const rankDiff =
        getSourceAuthorityRank(b.source, b.kind) -
        getSourceAuthorityRank(a.source, a.kind);
      if (rankDiff !== 0) return rankDiff;
      const detailDiff = (b.details?.length ?? 0) - (a.details?.length ?? 0);
      if (detailDiff !== 0) return detailDiff;
      const dateDiff = (b.dateIso || '').localeCompare(a.dateIso || '');
      if (dateDiff !== 0) return dateDiff;
      return (b.publishedAt || '').localeCompare(a.publishedAt || '');
    });

  const accepted: T[] = [];
  for (const candidate of prioritized) {
    const match = accepted.find((existing) =>
      areHeadlinesDuplicate(
        existing.headline,
        candidate.headline,
        existing.dateIso,
        candidate.dateIso,
        maxDateGapDays
      )
    );
    if (match) {
      const mergedSources = Array.from(
        new Set([
          ...(match.deduplicatedSources ?? [match.source]),
          candidate.source,
        ])
      ).filter(Boolean);
      match.deduplicatedSources = mergedSources;
      continue;
    }
    accepted.push({
      ...candidate,
      deduplicatedSources: candidate.deduplicatedSources ?? [candidate.source],
    });
  }

  // Present final deduplicated timeline newest-first, breaking same-day ties by authority
  accepted.sort((a, b) => {
    const dateDiff = (b.dateIso || '').localeCompare(a.dateIso || '');
    if (dateDiff !== 0) return dateDiff;
    const rankDiff =
      getSourceAuthorityRank(b.source, b.kind) -
      getSourceAuthorityRank(a.source, a.kind);
    if (rankDiff !== 0) return rankDiff;
    return (b.publishedAt || '').localeCompare(a.publishedAt || '');
  });

  return accepted.slice(0, limit);
}

export type NewsDateStatus = 'VERIFIED' | 'UNDATED' | 'UNVERIFIED';

export interface NewsDateValidationResult {
  dateStatus: NewsDateStatus;
  publishedAt: string | null;
  dateIso: string;
  ageDays: number | null;
  isFresh: boolean;
  validationNote?: string;
}

export function validateAndNormalizeNewsDate(
  rawDate?: string | null,
  refDateIso?: string
): NewsDateValidationResult {
  const refIso =
    refDateIso && /^\d{4}-\d{2}-\d{2}$/.test(refDateIso)
      ? refDateIso
      : new Date(Date.now() + 19_800_000).toISOString().slice(0, 10);

  const clean = String(rawDate || '').trim();
  if (!clean || clean.toUpperCase() === 'NA' || clean === '-' || clean === 'N/A') {
    return {
      dateStatus: 'UNDATED',
      publishedAt: null,
      dateIso: '',
      ageDays: null,
      isFresh: false,
      validationNote: 'Missing publication date in source disclosure.',
    };
  }

  // Exchange numeric dates are day-first. Validate their calendar components
  // before Date.parse can silently roll over e.g. 31 February or read 04/12 as April.
  const ymd = clean.match(/^(\d{4})-(\d{2})-(\d{2})(?=$|[T\s])/);
  const dmy = clean.match(/^(\d{2})[-/](\d{2})[-/](\d{4})(?=$|\s)/);
  const numeric = ymd ?? dmy;
  let resolvedIso = '';
  if (numeric) {
    const iso = ymd
      ? `${numeric[1]}-${numeric[2]}-${numeric[3]}`
      : `${numeric[3]}-${numeric[2]}-${numeric[1]}`;
    const calendarMs = Date.parse(iso + 'T00:00:00Z');
    if (Number.isFinite(calendarMs) && new Date(calendarMs).toISOString().slice(0, 10) === iso) {
      const tail = clean.slice(numeric[0].length).trim();
      if (!tail) {
        resolvedIso = iso;
      } else {
        // A local exchange timestamp without a zone is IST, not the host timezone.
        const clock = tail.replace(/^T/, '').replace(/\s+IST$/i, '+05:30');
        const withZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(clock) ? clock : clock + '+05:30';
        const timestampMs = Date.parse(iso + 'T' + withZone);
        if (Number.isFinite(timestampMs) && !/^24:/.test(clock)) {
          resolvedIso = new Date(timestampMs + 19_800_000).toISOString().slice(0, 10);
        }
      }
    }
  } else if (!/^\d{1,4}[-/]\d{1,2}[-/]\d{1,4}/.test(clean)) {
    // RFC-style RSS timestamps carry their own timezone.
    const parsedMs = Date.parse(clean);
    if (Number.isFinite(parsedMs)) {
      resolvedIso = new Date(parsedMs + 19_800_000).toISOString().slice(0, 10);
    }
  }

  if (!resolvedIso || !/^\d{4}-\d{2}-\d{2}$/.test(resolvedIso)) {
    return {
      dateStatus: 'UNVERIFIED',
      publishedAt: clean,
      dateIso: '',
      ageDays: null,
      isFresh: false,
      validationNote: `Unparseable or doubtful publication date: "${clean}"`,
    };
  }

  const refMs = Date.parse(`${refIso}T00:00:00Z`);
  const itemMs = Date.parse(`${resolvedIso}T00:00:00Z`);
  if (!Number.isFinite(refMs) || !Number.isFinite(itemMs) ||
      new Date(refMs).toISOString().slice(0, 10) !== refIso ||
      new Date(itemMs).toISOString().slice(0, 10) !== resolvedIso) {
    return {
      dateStatus: 'UNVERIFIED',
      publishedAt: clean,
      dateIso: '',
      ageDays: null,
      isFresh: false,
      validationNote: 'Invalid calendar date calculation.',
    };
  }

  const diffMs = refMs - itemMs;
  const ageDays = Math.round(diffMs / 86_400_000);

  if (ageDays < 0 || ageDays > 3650) {
    return {
      dateStatus: 'UNVERIFIED',
      publishedAt: clean,
      dateIso: resolvedIso,
      ageDays,
      isFresh: false,
      validationNote: `Doubtful publication date range (age: ${ageDays} days relative to ${refIso}).`,
    };
  }

  const isFresh = ageDays >= 0 && ageDays <= 7;
  return {
    dateStatus: 'VERIFIED',
    publishedAt: clean,
    dateIso: resolvedIso,
    ageDays,
    isFresh,
  };
}

