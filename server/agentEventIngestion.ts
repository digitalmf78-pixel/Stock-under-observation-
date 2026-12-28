import { createHash } from 'node:crypto';
import type {
  MarketAnnouncementsResponse,
  MacroNewsDashboardResponse,
  StockLiveNewsResponse,
} from '../src/types/trading.ts';
import { agentEventStore, type AgentEventInput, type AgentEventStoreOptions } from './agentEventStore.ts';

export interface AgentEventBatchResult {
  received: number;
  accepted: number;
  duplicates: number;
  skippedMissingTimestamp: number;
  rejected: number;
  errors: string[];
}

export interface AgentEventIngestionOptions {
  store?: Pick<ReturnType<typeof agentEventStoreFactory>, 'ingest'>;
}

function agentEventStoreFactory(options?: AgentEventStoreOptions) {
  // Kept as a tiny factory reference so the injected store type stays aligned with the real store API.
  return options ? import('./agentEventStore.ts').then((m) => m.createAgentEventStore(options)) : agentEventStore;
}

type EventStorePort = Pick<typeof agentEventStore, 'ingest'>;

function normalizeTimestamp(value: unknown): string | null {
  if (typeof value !== 'string' || !/^\\d{4}-\\d{2}-\\d{2}T.*(?:Z|[+-]\\d{2}:\\d{2})$/.test(value)) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

function safeHttpUrl(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : null;
  } catch {
    return null;
  }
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

export async function ingestStockNewsResponse(
  response: StockLiveNewsResponse,
  store: EventStorePort = agentEventStore
): Promise<AgentEventBatchResult> {
  const observedAtUtc = normalizeTimestamp(response.fetchedAtUtc);
  const inputs = response.items.map((item): AgentEventInput | null => {
    const eventTimeUtc = normalizeTimestamp(item.publishedAt);
    if (!eventTimeUtc || !observedAtUtc) return null;
    const url = safeHttpUrl(item.url);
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
        kind: item.kind,
        announcementTag: item.announcementTag ?? null,
        isRiskAlert: item.isRiskAlert,
        classification: item.classification ?? null,
        verificationStatus: item.verificationStatus ?? 'UNVERIFIED',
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
  store: EventStorePort = agentEventStore
): Promise<AgentEventBatchResult> {
  const inputs = response.newsItems.map((item): AgentEventInput | null => {
    const eventTimeUtc = normalizeTimestamp(item.publishedAtUtc);
    if (!eventTimeUtc) return null;
    const url = safeHttpUrl(item.url);
    return {
      eventType: item.category === 'GEOPOLITICAL' ? 'GEOPOLITICAL_EVENT' : 'MACRO_EVENT',
      source: 'MACRO_NEWS',
      sourceEventId: stableHash(`${item.source}| ${item.url}| ${eventTimeUtc}`),
      eventTimeUtc,
      observedAtUtc: eventTimeUtc,
      sectors: [...new Set([...item.positiveSectors, ...item.negativeSectors])],
      sourceUrl: url,
      payload: {
        title: item.title,
        provider: item.source,
        category: item.category,
        horizon: item.horizon,
        matchedRule: item.matchedRule,
        positiveSectors: item.positiveSectors,
        negativeSectors: item.negativeSectors,
        sentiment: item.sentiment,
        unsafeOrMissingSourceUrl: url === null,
      },
    };
  });
  return ingestBatch(inputs, store);
}
