import type {
  CorporateAnnouncementItem,
  StockCatalystProfile,
  StockLiveNewsItem,
  StockLiveNewsResponse,
  StockNewsItem,
} from '../types/trading.ts';
import type { StockActionPlan } from './stockActionPlan.ts';

export type CachedCatalystBadgeKind =
  | 'BULLISH_CATALYST'
  | 'BEARISH_CAUTION'
  | 'NEUTRAL_FILING'
  | 'NO_RECENT_CATALYST';

export interface CachedNewsCatalystSummary {
  badgeKind: CachedCatalystBadgeKind;
  badgeLabel:
    | 'Bullish News/Catalyst'
    | 'Bearish / Caution'
    | 'Neutral Filing'
    | 'No Recent Catalyst';
  reasonLine: string;
  evidenceCount: number;
  positiveCount: number;
  negativeCount: number;
  neutralCount: number;
  sourceLabel: string | null;
  topHeadline: string | null;
  hasRiskAlert: boolean;
}

interface NormalizedCachedItem {
  headline: string;
  source: string;
  dateIso: string;
  polarity: 'POSITIVE' | 'NEGATIVE' | 'NEUTRAL';
  isRiskAlert: boolean;
  priorityWeight: number;
}

const NEGATED_RISK_REGEX =
  /\b(?:no\s+(?:fraud|scam|embezzlement|default|irregularit(?:y|ies)|wrongdoing|penalty|penalties|fine|fines|downgrade)|not\s+(?:guilty|downgraded|penalized|penalised|fined|liable)|den(?:y|ies|ied)\s+(?:all\s+|any\s+)?(?:allegations?|claims?|fraud|default|raid)|clear(?:s|ed)?\s+(?:of|in)\s+(?:fraud|allegations?|charges?|investigation|probe)|exonerate[ds]?|clean\s+chit|(?:fraud|penalty|fine|notice|investigation|probe)\b[^.;|]{0,40}\b(?:dismissed|quashed|set\s+aside|stayed|withdrawn|dropped|waived|revoked|closed))\b/i;

const NEGATED_POSITIVE_REGEX =
  /\b(?:no\s+(?:order|growth|dividend|profit|approval|expansion|buyback)|fails?\s+to\s+(?:win|secure|bag|meet)|(?:order|contract|deal|loa|tender|expansion)\b[^.;|]{0,30}\b(?:cancelled|canceled|terminated|scrapped|rejected|revoked|withdrawn))\b/i;

const RISK_OR_BEARISH_REGEX =
  /\b(fraud|embezzlement|scam|default|insolvency|nclt|bankruptcy|sebi\s+notice|show[- ]?cause|ed\s+raid|it\s+raid|delisting|suspended|penalty|penalties|fined|downgrade[ds]?|net\s+loss|reports?\s+loss|profit\s+(?:falls?|drops?|declines?|slumps?|plunges?|down)|revenue\s+(?:falls?|drops?|declines?)|misses?\s+estimates?|resign(?:s|ed|ation)?|terminated|cancelled|canceled|investigation|tax\s+demand)\b/i;

const BULLISH_CATALYST_REGEX =
  /\b(order\s+win|wins?\s+(?:an?\s+)?order|bags?\s+(?:an?\s+)?order|bagged|awarded|letter\s+of\s+award|loa\b|work\s+order|purchase\s+order|supply\s+agreement|profit\s+(?:rises?|jumps?|surges?|soars?|doubles?|up)|pat\s+(?:up|rises?|jumps?)|revenue\s+(?:rises?|jumps?|surges?|up)|beat(?:s)?\s+estimates?|expansion|capex|new\s+plant|joint\s+venture|strategic\s+partnership|acquisition|acquires|buyback|bonus\s+issue|dividend|upgrade[ds]?|outperform|approval|clean\s+chit)\b/i;

function normalizeHeadlineKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function truncateHeadline(text: string, maxLen = 130): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
}

function resolveItemPolarity(params: {
  text: string;
  classification?: string;
  sentiment?: string;
  isRiskAlert?: boolean;
  negatedRiskCleared?: boolean;
  categoryHint?: string;
}): { polarity: 'POSITIVE' | 'NEGATIVE' | 'NEUTRAL'; isRiskAlert: boolean } {
  const { text, classification, sentiment, isRiskAlert, negatedRiskCleared, categoryHint } =
    params;

  if (isRiskAlert && !negatedRiskCleared) {
    return { polarity: 'NEGATIVE', isRiskAlert: true };
  }
  if (classification === 'NEGATIVE' || sentiment === 'NEGATIVE') {
    return { polarity: 'NEGATIVE', isRiskAlert: Boolean(isRiskAlert && !negatedRiskCleared) };
  }
  if (classification === 'POSITIVE' || sentiment === 'POSITIVE') {
    return { polarity: 'POSITIVE', isRiskAlert: false };
  }
  if (categoryHint === 'ORDER_WIN' && !NEGATED_POSITIVE_REGEX.test(text)) {
    return { polarity: 'POSITIVE', isRiskAlert: false };
  }

  const hasRiskHit = RISK_OR_BEARISH_REGEX.test(text) && !NEGATED_RISK_REGEX.test(text);
  const hasPosHit = BULLISH_CATALYST_REGEX.test(text) && !NEGATED_POSITIVE_REGEX.test(text);

  if (hasRiskHit && !hasPosHit) {
    return { polarity: 'NEGATIVE', isRiskAlert: Boolean(isRiskAlert && !negatedRiskCleared) };
  }
  if (hasPosHit && !hasRiskHit) {
    return { polarity: 'POSITIVE', isRiskAlert: false };
  }
  if (hasRiskHit && hasPosHit) {
    // Mixed clause headline defaults bearish/caution if active risk keyword is present
    return { polarity: 'NEGATIVE', isRiskAlert: Boolean(isRiskAlert && !negatedRiskCleared) };
  }
  return { polarity: 'NEUTRAL', isRiskAlert: false };
}

function mapStockLiveNewsItem(item: StockLiveNewsItem): NormalizedCachedItem | null {
  const headline = (item.headline || '').replace(/\s+/g, ' ').trim();
  if (!headline) return null;
  const resolved = resolveItemPolarity({
    text: headline,
    classification: item.classification,
    isRiskAlert: item.isRiskAlert,
    negatedRiskCleared: item.negatedRiskCleared,
    categoryHint: item.announcementTag,
  });
  return {
    headline,
    source: item.source || (item.kind === 'ANNOUNCEMENT' ? 'BSE Announcement' : 'Cached News'),
    dateIso: item.dateIso || '',
    polarity: resolved.polarity,
    isRiskAlert: resolved.isRiskAlert,
    priorityWeight: item.kind === 'ANNOUNCEMENT' ? 2 : 1,
  };
}

function mapAnnouncementItem(item: CorporateAnnouncementItem): NormalizedCachedItem | null {
  const subject = (item.subject || '').replace(/\s+/g, ' ').trim();
  const details = (item.details || '').replace(/\s+/g, ' ').trim();
  const headline = subject || details;
  if (!headline) return null;
  const combined = details && details !== subject ? `${subject}. ${details}` : subject;
  const resolved = resolveItemPolarity({
    text: combined,
    classification: item.classification,
    sentiment: item.sentiment,
    isRiskAlert: item.isRiskAlert,
    negatedRiskCleared: item.negatedRiskCleared,
    categoryHint: item.category,
  });
  return {
    headline,
    source: 'BSE Announcement',
    dateIso: (item.date || '').slice(0, 10),
    polarity: resolved.polarity,
    isRiskAlert: resolved.isRiskAlert,
    priorityWeight: 2,
  };
}

function mapCatalystNews7DItem(item: StockNewsItem): NormalizedCachedItem | null {
  const headline = (item.title || '').replace(/\s+/g, ' ').trim();
  if (!headline) return null;
  const resolved = resolveItemPolarity({
    text: headline,
    classification: item.classification,
    sentiment: item.sentiment,
    negatedRiskCleared: item.negatedRiskCleared,
  });
  return {
    headline,
    source: item.source || 'Cached News',
    dateIso: (item.publishedAtUtc || '').slice(0, 10),
    polarity: resolved.polarity,
    isRiskAlert: resolved.isRiskAlert,
    priorityWeight: 1,
  };
}

export function classifyCachedNewsAndCatalysts(params: {
  stockNews?: StockLiveNewsResponse | null;
  catalystData?: StockCatalystProfile | null;
}): CachedNewsCatalystSummary {
  const { stockNews, catalystData } = params;

  const rawItems: NormalizedCachedItem[] = [];
  for (const ann of catalystData?.announcements ?? []) {
    const mapped = mapAnnouncementItem(ann);
    if (mapped) rawItems.push(mapped);
  }
  for (const item of stockNews?.items ?? []) {
    const mapped = mapStockLiveNewsItem(item);
    if (mapped) rawItems.push(mapped);
  }
  for (const news of catalystData?.news7D ?? []) {
    const mapped = mapCatalystNews7DItem(news);
    if (mapped) rawItems.push(mapped);
  }

  // Deduplicate normalized headlines cleanly, keeping higher priority/dated item
  const dedupMap = new Map<string, NormalizedCachedItem>();
  for (const item of rawItems) {
    const key = normalizeHeadlineKey(item.headline);
    if (!key) continue;
    const existing = dedupMap.get(key);
    if (!existing) {
      dedupMap.set(key, item);
    } else if (
      item.priorityWeight > existing.priorityWeight ||
      (item.isRiskAlert && !existing.isRiskAlert) ||
      (!existing.dateIso && item.dateIso)
    ) {
      dedupMap.set(key, item);
    }
  }

  const uniqueItems = Array.from(dedupMap.values()).sort((a, b) => {
    if (b.dateIso !== a.dateIso) return b.dateIso.localeCompare(a.dateIso);
    return b.priorityWeight - a.priorityWeight;
  });

  if (uniqueItems.length === 0) {
    return {
      badgeKind: 'NO_RECENT_CATALYST',
      badgeLabel: 'No Recent Catalyst',
      reasonLine:
        'No verified cached news or corporate announcements found for this symbol.',
      evidenceCount: 0,
      positiveCount: 0,
      negativeCount: 0,
      neutralCount: 0,
      sourceLabel: null,
      topHeadline: null,
      hasRiskAlert: false,
    };
  }

  const positives = uniqueItems.filter((i) => i.polarity === 'POSITIVE');
  const negatives = uniqueItems.filter((i) => i.polarity === 'NEGATIVE');
  const neutrals = uniqueItems.filter((i) => i.polarity === 'NEUTRAL');
  const hasRiskAlert = Boolean(
    stockNews?.hasRiskAlert || negatives.some((n) => n.isRiskAlert)
  );

  if (negatives.length > 0 && (hasRiskAlert || negatives.length >= positives.length)) {
    const lead = negatives.find((n) => n.isRiskAlert) ?? negatives[0];
    const sourceLabel = lead.dateIso ? `${lead.source} · ${lead.dateIso}` : lead.source;
    return {
      badgeKind: 'BEARISH_CAUTION',
      badgeLabel: 'Bearish / Caution',
      reasonLine: `Caution: "${truncateHeadline(lead.headline)}"`,
      evidenceCount: uniqueItems.length,
      positiveCount: positives.length,
      negativeCount: negatives.length,
      neutralCount: neutrals.length,
      sourceLabel,
      topHeadline: lead.headline,
      hasRiskAlert,
    };
  }

  if (positives.length > 0) {
    const lead = positives[0];
    const sourceLabel = lead.dateIso ? `${lead.source} · ${lead.dateIso}` : lead.source;
    const caveat =
      negatives.length > 0 ? ` (${negatives.length} caution item also present)` : '';
    return {
      badgeKind: 'BULLISH_CATALYST',
      badgeLabel: 'Bullish News/Catalyst',
      reasonLine: `"${truncateHeadline(lead.headline)}"${caveat}`,
      evidenceCount: uniqueItems.length,
      positiveCount: positives.length,
      negativeCount: negatives.length,
      neutralCount: neutrals.length,
      sourceLabel,
      topHeadline: lead.headline,
      hasRiskAlert,
    };
  }

  const lead = uniqueItems[0];
  const sourceLabel = lead.dateIso ? `${lead.source} · ${lead.dateIso}` : lead.source;
  return {
    badgeKind: 'NEUTRAL_FILING',
    badgeLabel: 'Neutral Filing',
    reasonLine: `Cached filing: "${truncateHeadline(lead.headline)}"`,
    evidenceCount: uniqueItems.length,
    positiveCount: 0,
    negativeCount: 0,
    neutralCount: neutrals.length,
    sourceLabel,
    topHeadline: lead.headline,
    hasRiskAlert: false,
  };
}

// =============================================================================
// Saved Broker / Research Note per Symbol (localStorage, zero fabrication)
// =============================================================================

export type BrokerNoteStance = 'BULLISH' | 'BEARISH' | 'NEUTRAL';

export interface BrokerResearchNote {
  symbol: string;
  brokerName: string;
  stance: BrokerNoteStance;
  targetPrice: number | null;
  reason: string;
  updatedAtIso: string;
}

export type BrokerV8Alignment = 'ALIGNS_WITH_V8' | 'CONFLICTS_WITH_V8' | 'MIXED_WATCH';

export interface BrokerNoteComparison {
  alignment: BrokerV8Alignment;
  alignmentLabel: 'Aligns with V8' | 'Conflicts with V8' | 'Mixed / Watch';
  summary: string;
  upsidePct: number | null;
}

export const BROKER_NOTES_STORAGE_KEY = 'nse_v8_broker_research_notes_v1';

function safeReadNotesMap(): Record<string, BrokerResearchNote> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(BROKER_NOTES_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, BrokerResearchNote> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (!v || typeof v !== 'object') continue;
      const rec = v as Partial<BrokerResearchNote>;
      const cleanSym = (rec.symbol || k).trim().toUpperCase();
      if (!cleanSym) continue;
      const stance: BrokerNoteStance =
        rec.stance === 'BULLISH' || rec.stance === 'BEARISH' || rec.stance === 'NEUTRAL'
          ? rec.stance
          : 'NEUTRAL';
      const targetPrice =
        typeof rec.targetPrice === 'number' &&
        Number.isFinite(rec.targetPrice) &&
        rec.targetPrice > 0
          ? Number(rec.targetPrice.toFixed(2))
          : null;
      out[cleanSym] = {
        symbol: cleanSym,
        brokerName: typeof rec.brokerName === 'string' ? rec.brokerName.trim().slice(0, 60) : '',
        stance,
        targetPrice,
        reason: typeof rec.reason === 'string' ? rec.reason.trim().slice(0, 240) : '',
        updatedAtIso:
          typeof rec.updatedAtIso === 'string' && rec.updatedAtIso.trim()
            ? rec.updatedAtIso
            : new Date().toISOString(),
      };
    }
    return out;
  } catch {
    return {};
  }
}

function safeWriteNotesMap(map: Record<string, BrokerResearchNote>): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(BROKER_NOTES_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
}

export function loadBrokerNoteForSymbol(symbol: string): BrokerResearchNote | null {
  const cleanSym = symbol.trim().toUpperCase();
  if (!cleanSym) return null;
  const map = safeReadNotesMap();
  return map[cleanSym] ?? null;
}

export function saveBrokerNoteForSymbol(input: {
  symbol: string;
  brokerName: string;
  stance: BrokerNoteStance;
  targetPrice: number | null;
  reason: string;
}): BrokerResearchNote | null {
  const cleanSym = input.symbol.trim().toUpperCase();
  const brokerName = input.brokerName.trim().slice(0, 60);
  const reason = input.reason.trim().slice(0, 240);
  const targetPrice =
    typeof input.targetPrice === 'number' &&
    Number.isFinite(input.targetPrice) &&
    input.targetPrice > 0
      ? Number(input.targetPrice.toFixed(2))
      : null;

  if (!cleanSym) return null;
  if (!brokerName && !reason && targetPrice === null) return null;

  const note: BrokerResearchNote = {
    symbol: cleanSym,
    brokerName: brokerName || 'Saved Note',
    stance: input.stance,
    targetPrice,
    reason,
    updatedAtIso: new Date().toISOString(),
  };
  const map = safeReadNotesMap();
  map[cleanSym] = note;
  safeWriteNotesMap(map);
  return note;
}

export function deleteBrokerNoteForSymbol(symbol: string): void {
  const cleanSym = symbol.trim().toUpperCase();
  if (!cleanSym) return;
  const map = safeReadNotesMap();
  if (cleanSym in map) {
    delete map[cleanSym];
    safeWriteNotesMap(map);
  }
}

export function evaluateBrokerNoteVsV8(
  note: BrokerResearchNote,
  plan: StockActionPlan | null
): BrokerNoteComparison {
  const refPrice = plan?.refPrice ?? null;
  const upsidePct =
    note.targetPrice !== null && refPrice !== null && refPrice > 0
      ? Number((((note.targetPrice - refPrice) / refPrice) * 100).toFixed(1))
      : null;

  if (!plan) {
    return {
      alignment: 'MIXED_WATCH',
      alignmentLabel: 'Mixed / Watch',
      summary: 'Waiting for V8 levels to compare against this saved note.',
      upsidePct,
    };
  }

  const zoneText =
    plan.buyZoneLow !== null && plan.buyZoneHigh !== null
      ? `Buy Zone ₹${plan.buyZoneLow.toFixed(0)}–₹${plan.buyZoneHigh.toFixed(0)}`
      : 'Buy Zone N/A';
  const capText =
    plan.maxChaseCap !== null ? `Chase Cap ₹${plan.maxChaseCap.toFixed(0)}` : 'Cap N/A';
  const slText = plan.stopLoss !== null ? `SL ₹${plan.stopLoss.toFixed(0)}` : 'SL N/A';

  if (note.stance === 'BULLISH') {
    if (
      note.targetPrice !== null &&
      refPrice !== null &&
      note.targetPrice <= refPrice
    ) {
      return {
        alignment: 'CONFLICTS_WITH_V8',
        alignmentLabel: 'Conflicts with V8',
        summary: `Bullish note target ₹${note.targetPrice.toFixed(0)} is at or below current price ₹${refPrice.toFixed(0)} (${zoneText}, ${slText}).`,
        upsidePct,
      };
    }
    if (plan.stance === 'BUY_IN_ZONE') {
      return {
        alignment: 'ALIGNS_WITH_V8',
        alignmentLabel: 'Aligns with V8',
        summary: `Bullish view matches V8 BUY IN ZONE (${zoneText}, ${capText}, ${slText}).`,
        upsidePct,
      };
    }
    if (plan.stance === 'WAIT_PULLBACK') {
      return {
        alignment: 'MIXED_WATCH',
        alignmentLabel: 'Mixed / Watch',
        summary: `Bullish note, but V8 suggests WAIT PULLBACK toward ${zoneText} (${capText}, ${slText}).`,
        upsidePct,
      };
    }
    return {
      alignment: 'CONFLICTS_WITH_V8',
      alignmentLabel: 'Conflicts with V8',
      summary: `Bullish note conflicts with V8 ${plan.stanceLabel} (${zoneText}, ${capText}, ${slText}).`,
      upsidePct,
    };
  }

  if (note.stance === 'BEARISH') {
    if (plan.stance === 'AVOID' || plan.stance === 'DO_NOT_CHASE') {
      return {
        alignment: 'ALIGNS_WITH_V8',
        alignmentLabel: 'Aligns with V8',
        summary: `Bearish caution aligns with V8 ${plan.stanceLabel} (${capText}, ${slText}).`,
        upsidePct,
      };
    }
    return {
      alignment: 'CONFLICTS_WITH_V8',
      alignmentLabel: 'Conflicts with V8',
      summary: `Bearish note conflicts with V8 ${plan.stanceLabel} (${zoneText}, ${slText}) — verify thesis before acting.`,
      upsidePct,
    };
  }

  // NEUTRAL
  return {
    alignment: 'MIXED_WATCH',
    alignmentLabel: 'Mixed / Watch',
    summary: `Neutral note alongside V8 ${plan.stanceLabel} (${zoneText}, ${capText}, ${slText}).`,
    upsidePct,
  };
}
