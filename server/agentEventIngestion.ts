import { createHash } from 'node:crypto';
import type {
  MarketAnnouncementsResponse,
  MacroNewsDashboardResponse,
  StockLiveNewsResponse,
} from '../src/types/trading.ts';
import { agentEventStore, type AgentEventIngestResult, type AgentEventInput } from './agentEventStore.ts';
import { resolveAgentAnnouncementImpactDirection, resolveAgentEventImpactDirection } from './agentEventImpactDirection.ts';

export interface AgentEventBatchResult {
  received: number;
  accepted: number;
  duplicates: number;
  skippedMissingTimestamp: number;
  rejected: number;
  errors: string[];
}

type EventStorePort = {
  ingest(input: AgentEventInput): Promise<AgentEventIngestResult>;
};

function normalizeTimestamp(value: unknown): string | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return null;
  const datePart = value.slice(0, 10);
  const date = new Date(`${datePart}T00:00:00.000Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== datePart) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

function safeHttpUrl(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const url = new URL(value);
    return (url.protocol === 'http:' || url.protocol === 'https:') &&
      !url.username && !url.password && value.length <= 2_048 ? url.toString() : null;
  } catch {
    return null;
  }
}

type AgentSourceVerification = 'OFFICIAL_PRIMARY' | 'INDEPENDENT_CORROBORATED' | 'UNVERIFIED';

function officialExchangeUrl(value: string | null, exchange?: 'NSE' | 'BSE'): boolean {
  if (!value) return false;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.port !== '') return false;
    const host = url.hostname.toLowerCase();
    const isNse = host === 'nseindia.com' || host.endsWith('.nseindia.com');
    const isBse = host === 'bseindia.com' || host.endsWith('.bseindia.com');
    return exchange === 'NSE' ? isNse : exchange === 'BSE' ? isBse : isNse || isBse;
  } catch {
    return false;
  }
}

function stockNewsVerification(item: StockLiveNewsResponse['items'][number], url: string | null): {
  sourceVerification: AgentSourceVerification;
  verificationReason: string;
} {
  if (item.verificationStatus === 'OFFICIAL_FILING' && officialExchangeUrl(url)) {
    return { sourceVerification: 'OFFICIAL_PRIMARY', verificationReason: 'Explicit OFFICIAL_FILING metadata and HTTPS NSE/BSE source URL matched.' };
  }
  return { sourceVerification: 'UNVERIFIED', verificationReason: 'No explicit official-filing status with a matching HTTPS NSE/BSE source URL.' };
}

function announcementVerification(item: MarketAnnouncementsResponse['items'][number], url: string | null): {
  sourceVerification: AgentSourceVerification;
  verificationReason: string;
} {
  const exchange = item.source === 'NSE_FILING' ? 'NSE' : item.source === 'BSE_FILING' ? 'BSE' : undefined;
  if (exchange && item.verified === true && officialExchangeUrl(url, exchange)) {
    return { sourceVerification: 'OFFICIAL_PRIMARY', verificationReason: `Explicit verified ${exchange} filing with matching HTTPS exchange-domain URL.` };
  }
  return { sourceVerification: 'UNVERIFIED', verificationReason: 'Source is not an explicitly verified NSE/BSE filing with a matching HTTPS exchange-domain URL.' };
}

function stableHash(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

async function ingestBatch(
  inputs: Array<AgentEventInput | null>,
  store: EventStorePort
): Promise<AgentEventBatchResult> {
  const result: AgentEventBatchResult = {
    received: inputs.length,
    accepted: 0,
    duplicates: 0,
    skippedMissingTimestamp: 0,
    rejected: 0,
    errors: [],
  };
  for (const input of inputs) {
    if (!input) {
      result.skippedMissingTimestamp += 1;
      continue;
    }
    try {
      const saved = await store.ingest(input);
      if (saved.duplicate) result.duplicates += 1;
      else result.accepted += 1;
    } catch (error) {
      result.rejected += 1;
      if (result.errors.length < 20) result.errors.push(error instanceof Error ? error.message : String(error));
    }
  }
  return result;
}

const STOCK_NEWS_FRESHNESS_WINDOW_DAYS = 7;
const STOCK_NEWS_FRESHNESS_WINDOW_MS = STOCK_NEWS_FRESHNESS_WINDOW_DAYS * 24 * 60 * 60 * 1000;

function resolveStockNewsFreshness(
  item: StockLiveNewsResponse['items'][number],
  eventTimeUtc: string,
  observedAtUtc: string
): { isFresh: boolean; ageDays: number | null; stale: boolean; freshnessStatus: 'FRESH' | 'STALE' | 'FUTURE' } {
  const rawAge = typeof item.ageDays === 'number' && Number.isFinite(item.ageDays) ? item.ageDays : null;
  const computedAgeMs = Date.parse(observedAtUtc) - Date.parse(eventTimeUtc);
  const computedAgeDays = Number.isFinite(computedAgeMs)
    ? Math.round(computedAgeMs / 86_400_000)
    : null;
  const futureDated = Number.isFinite(computedAgeMs) && computedAgeMs < 0;
  // Provider freshness flags/ages never override event-time chronology.
  const ageDays = futureDated ? computedAgeDays : (rawAge ?? computedAgeDays);

  let isFresh: boolean;
  if (futureDated) {
    isFresh = false;
  } else if (typeof item.isFresh === 'boolean') {
    isFresh = item.isFresh;
  } else if (rawAge !== null) {
    isFresh = rawAge >= 0 && rawAge <= STOCK_NEWS_FRESHNESS_WINDOW_DAYS;
  } else {
    isFresh = Number.isFinite(computedAgeMs) && computedAgeMs >= 0 && computedAgeMs <= STOCK_NEWS_FRESHNESS_WINDOW_MS;
  }

  const dateInvalid = item.dateStatus === 'UNDATED' || item.dateStatus === 'UNVERIFIED';
  const stale = !isFresh || dateInvalid;
  return {
    isFresh: stale ? false : isFresh,
    ageDays,
    stale,
    freshnessStatus: futureDated ? 'FUTURE' : (stale ? 'STALE' : 'FRESH'),
  };
}

export async function ingestStockNewsResponse(
  response: StockLiveNewsResponse,
  store: EventStorePort = agentEventStore
): Promise<AgentEventBatchResult> {
  const observedAtUtc = normalizeTimestamp(response.fetchedAtUtc);
  const inputs = response.items.map((item): AgentEventInput | null => {
    const eventTimeUtc = normalizeTimestamp(item.publishedAt);
    if (!eventTimeUtc || !observedAtUtc) return null;
    const url = safeHttpUrl(item.url);
    const verification = stockNewsVerification(item, url);
    const freshness = resolveStockNewsFreshness(item, eventTimeUtc, observedAtUtc);
    const impact = resolveAgentEventImpactDirection({
      classification: item.classification,
      negatedRiskCleared: item.negatedRiskCleared,
      sourceVerification: verification.sourceVerification,
    });
    return {
      eventType: item.kind === 'ANNOUNCEMENT' ? 'CORPORATE_ANNOUNCEMENT' : 'NEWS_ITEM',
      source: 'STOCK_NEWS',
      sourceEventId: `${response.symbol.trim().toUpperCase()}:${item.id}`,
      eventTimeUtc,
      observedAtUtc,
      symbols: [response.symbol.trim().toUpperCase()],
      sourceUrl: url,
      payload: {
        headline: item.headline,
        provider: item.source,
        companyName: response.companyName,
        publishedAt: item.publishedAt,
        dateStatus: item.dateStatus ?? 'UNVERIFIED',
        isFresh: freshness.isFresh,
        ageDays: freshness.ageDays,
        stale: freshness.stale,
        freshnessStatus: freshness.freshnessStatus,
        kind: item.kind,
        announcementTag: item.announcementTag ?? null,
        isRiskAlert: item.isRiskAlert,
        classification: item.classification ?? null,
        verificationStatus: item.verificationStatus ?? 'UNVERIFIED',
        sourceVerification: verification.sourceVerification,
        verificationReason: verification.verificationReason,
        impactDirection: impact.impactDirection,
        impactDirectionBasis: impact.basis,
        impactDirectionReason: impact.reason,
        negatedRiskCleared: item.negatedRiskCleared ?? false,
        deduplicatedSources: item.deduplicatedSources ?? [],
        unsafeOrMissingSourceUrl: url === null,
      },
    };
  });
  return ingestBatch(inputs, store);
}

export async function ingestMarketAnnouncementsResponse(
  response: MarketAnnouncementsResponse,
  store: EventStorePort = agentEventStore
): Promise<AgentEventBatchResult> {
  const observedAtUtc = normalizeTimestamp(response.fetchedAtUtc);
  const inputs = response.items.map((item): AgentEventInput | null => {
    const eventTimeUtc = normalizeTimestamp(item.publishedAtUtc);
    if (!eventTimeUtc || !observedAtUtc) return null;
    const source = item.source;
    const eventType = source === 'BULK_BLOCK_CACHE' ? 'BULK_BLOCK_DEAL'
      : source === 'RSS_NEWS' ? 'NEWS_ITEM' : 'CORPORATE_ANNOUNCEMENT';
    const url = safeHttpUrl(item.attachmentUrl);
    const verification = announcementVerification(item, url);
    const impact = resolveAgentAnnouncementImpactDirection({
      sourceVerification: verification.sourceVerification,
      classificationBasis: item.impactClassificationBasis,
      category: item.category,
      sentiment: item.sentiment,
    });
    return {
      eventType,
      source,
      sourceEventId: item.id,
      eventTimeUtc,
      observedAtUtc,
      symbols: item.symbol ? [item.symbol.trim().toUpperCase()] : [],
      sectors: item.sector ? [item.sector] : [],
      sourceUrl: url,
      payload: {
        headline: item.headline,
        detail: item.detail,
        companyName: item.companyName,
        exchange: item.exchange,
        category: item.category,
        sentiment: item.sentiment,
        verified: item.verified ?? false,
        sourceVerification: verification.sourceVerification,
        verificationReason: verification.verificationReason,
        impactDirection: impact.impactDirection,
        impactDirectionBasis: impact.basis,
        impactDirectionReason: impact.reason,
        impactClassificationBasis: item.impactClassificationBasis ?? 'UNAVAILABLE',
        isRoutineCompliance: item.isRoutineCompliance,
        isWeekendOrOffMarket: item.isWeekendOrOffMarket,
        materialScore: item.materialScore,
        eventDecayWeight: item.eventDecayWeight,
        pricedInStatus: item.pricedInStatus,
        stale: item.stale ?? false,
        preservedFromUtc: item.preservedFromUtc ?? null,
        unsafeOrMissingSourceUrl: url === null,
      },
    };
  });
  return ingestBatch(inputs, store);
}

export async function ingestMacroNewsResponse(
  response: MacroNewsDashboardResponse,
  observedAtUtcInput: string,
  store: EventStorePort = agentEventStore
): Promise<AgentEventBatchResult> {
  const observedAtUtc = normalizeTimestamp(observedAtUtcInput);
  const inputs = response.newsItems.map((item): AgentEventInput | null => {
    const eventTimeUtc = normalizeTimestamp(item.publishedAtUtc);
    if (!eventTimeUtc || !observedAtUtc) return null;
    const url = safeHttpUrl(item.url);
    const identity = url ?? (item.title.trim().toLocaleLowerCase().replace(/\s+/g, ' '));
    return {
      eventType: item.category === 'GEOPOLITICAL' ? 'GEOPOLITICAL_EVENT' : 'MACRO_EVENT',
      source: 'MACRO_NEWS',
      sourceEventId: stableHash(`${item.source}| ${identity} | ${eventTimeUtc}`),
      eventTimeUtc,
      observedAtUtc,
      sectors: [...new Set([...item.positiveSectors, ...item.negativeSectors])],
      sourceUrl: url,
      payload: {
        title: item.title,
        provider: item.source,
        category: item.category,
        horizon: item.horizon,
        matchedRule: item.matchedRule,
        classificationProvenance: item.classificationProvenance ?? null,
        freshnessStatus: item.freshnessStatus ?? 'UNAVAILABLE',
        exposureMappingStatus: item.classificationProvenance?.exposureMappingStatus ?? 'UNMAPPED',
        positiveSectors: item.positiveSectors,
        negativeSectors: item.negativeSectors,
        sentiment: item.sentiment,
        unsafeOrMissingSourceUrl: url === null,
        sourceVerification: 'UNVERIFIED',
        verificationReason: 'Macro RSS source has no authoritative exchange-filing verification.',
        impactDirection: 'UNKNOWN',
      },
    };
  });
  return ingestBatch(inputs, store);
}
