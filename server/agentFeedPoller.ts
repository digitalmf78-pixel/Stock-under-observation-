import path from 'node:path';
import { aimiWorkerCheckpointMirror } from './agentWorkerCheckpointMirror.ts';
import { nsePipeline } from './nsePipeline.ts';
import { getOpenMacroAndNewsDashboard } from './openMacroNewsEngine.ts';
import { getMarketAnnouncementsDashboard } from './services/marketAnnouncementFeed.ts';
import { fetchStockNews } from './stockNewsFetcher.ts';
import { agentScannerAdapter } from './agentScannerAdapter.ts';
import {
  ingestMacroNewsResponse,
  ingestMarketAnnouncementsResponse,
  ingestStockNewsResponse,
  type AgentEventBatchResult,
} from './agentEventIngestion.ts';
import { agentEventStore } from './agentEventStore.ts';
import { atomicWriteJsonSync, readJsonSafe, withFileLock } from './filePersistence.ts';

const DEFAULT_STATE_PATH = path.join(process.cwd(), 'data', 'research', 'agent_feed_poll_state.json');
const DEFAULT_BATCH_SIZE = 10;
const DEFAULT_CONCURRENCY = 2;
const DEFAULT_INTERVAL_MS = 10 * 60 * 1000;

interface AgentFeedPollState {
  schemaVersion: 1;
  nextSymbolIndex: number;
  lastCycleStartedAtUtc: string | null;
  lastCycleCompletedAtUtc: string | null;
  lastCycleStatus: 'NEVER_RUN' | 'RUNNING' | 'SUCCESS' | 'PARTIAL' | 'UNAVAILABLE';
  totalCycles: number;
}

export type AgentFeedPollerStatus = AgentFeedPollState;

export interface AgentFeedPollCycleResult {
  status: 'SUCCESS' | 'PARTIAL' | 'UNAVAILABLE';
  scannerSymbols: number;
  stockSymbolsAttempted: number;
  marketAnnouncements: AgentEventBatchResult | null;
  macroNews: AgentEventBatchResult | null;
  stockNews: AgentEventBatchResult;
  errors: string[];
  completedAtUtc: string;
}

type PollerSymbol = { symbol: string; companyName: string };
type EventStorePort = {
  ingest(input: Parameters<typeof agentEventStore.ingest>[0]): ReturnType<typeof agentEventStore.ingest>;
};

export interface AgentFeedPollerDependencies {
  loadScannerSymbols(): Promise<PollerSymbol[]>;
  fetchAnnouncements(): ReturnType<typeof getMarketAnnouncementsDashboard>;
  fetchMacroNews(): ReturnType<typeof getOpenMacroAndNewsDashboard>;
  fetchStockNews(symbol: string, companyName: string, forceRefresh: boolean): ReturnType<typeof fetchStockNews>;
  eventStore?: EventStorePort;
  statePath?: string;
  now?: () => Date;
  batchSize?: number;
  concurrency?: number;
}

function isIsoUtc(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)) return false;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return false;
  const canonical = new Date(ms).toISOString();
  const normalized = value.replace(/\.(\d{1,3})Z$/, (_m, f: string) => '.' + f.padEnd(3, '0') + 'Z');
  return canonical === normalized || (!normalized.includes('.') && canonical === normalized.replace(/Z$/, '.000Z'));
}

function isPollState(value: unknown): value is AgentFeedPollState {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  return v.schemaVersion === 1 &&
    Number.isInteger(v.nextSymbolIndex) && Number(v.nextSymbolIndex) >= 0 &&
    (v.lastCycleStartedAtUtc === null || isIsoUtc(v.lastCycleStartedAtUtc)) &&
    (v.lastCycleCompletedAtUtc === null || isIsoUtc(v.lastCycleCompletedAtUtc)) &&
    ['NEVER_RUN', 'RUNNING', 'SUCCESS', 'PARTIAL', 'UNAVAILABLE'].includes(String(v.lastCycleStatus)) &&
    Number.isInteger(v.totalCycles) && Number(v.totalCycles) >= 0;
}

function emptyState(): AgentFeedPollState {
  return {
    schemaVersion: 1,
    nextSymbolIndex: 0,
    lastCycleStartedAtUtc: null,
    lastCycleCompletedAtUtc: null,
    lastCycleStatus: 'NEVER_RUN',
    totalCycles: 0,
  };
}

function addBatch(target: AgentEventBatchResult, source: AgentEventBatchResult): void {
  target.received += source.received;
  target.accepted += source.accepted;
  target.duplicates += source.duplicates;
  target.skippedMissingTimestamp += source.skippedMissingTimestamp;
  target.rejected += source.rejected;
  for (const error of source.errors) {
    if (target.errors.length >= 20) break;
    target.errors.push(error);
  }
}

function emptyBatch(): AgentEventBatchResult {
  return { received: 0, accepted: 0, duplicates: 0, skippedMissingTimestamp: 0, rejected: 0, errors: [] };
}

async function mapLimit<T, R>(
  items: T[],
  concurrency: number,
  run: (item: T) => Promise<R>
): Promise<Array<PromiseSettledResult<R>>> {
  const results: Array<PromiseSettledResult<R>> = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (true) {
      const index = cursor++;
      if (index >= items.length) return;
      try {
        results[index] = { status: 'fulfilled', value: await run(items[index]) };
      } catch (reason) {
        results[index] = { status: 'rejected', reason };
      }
    }
  });
  await Promise.all(workers);
  return results;
}

export function createAgentFeedPoller(deps: AgentFeedPollerDependencies) {
  const statePath = deps.statePath ?? DEFAULT_STATE_PATH;
  const now = deps.now ?? (() => new Date());
  const batchSize = deps.batchSize ?? DEFAULT_BATCH_SIZE;
  const concurrency = deps.concurrency ?? DEFAULT_CONCURRENCY;
  const store = deps.eventStore ?? agentEventStore;
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 50) {
    throw new Error('Agent stock-news batch size must be between 1 and 50');
  }
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 5) {
    throw new Error('Agent feed concurrency must be between 1 and 5');
  }

  let inFlight: Promise<AgentFeedPollCycleResult> | null = null;

  function readState(): AgentFeedPollState {
    return readJsonSafe(statePath, emptyState(), {
      validate: isPollState,
      throwOnCorruptWithoutBackup: true,
    });
  }

  function writeState(state: AgentFeedPollState): void {
    atomicWriteJsonSync(statePath, state, { pretty: true, preserveBackup: true, validate: isPollState });
  }

  async function getStatus(): Promise<AgentFeedPollerStatus> {
    return withFileLock(statePath, () => readState());
  }

  async function runCycle(): Promise<AgentFeedPollCycleResult> {
    if (inFlight) return inFlight;
    // Serialize full cycles across separate worker instances sharing this state file (single process only).
    inFlight = withFileLock(statePath + '.cycle', async () => {
      const startedAtUtc = now().toISOString();
      let state = await withFileLock(statePath, () => {
        const current = readState();
        const next = { ...current, lastCycleStartedAtUtc: startedAtUtc, lastCycleStatus: 'RUNNING' as const };
        writeState(next);
        return next;
      });
      const errors: string[] = [];
      const stockNews = emptyBatch();
      let marketAnnouncements: AgentEventBatchResult | null = null;
      let macroNews: AgentEventBatchResult | null = null;
      let scannerSymbols = 0;
      let stockSymbolsAttempted = 0;

      let uniqueSymbols: PollerSymbol[] = [];
      try {
        const symbols = await deps.loadScannerSymbols();
        const uniqueBySymbol = new Map<string, PollerSymbol>();
        for (const item of symbols) {
          const symbol = item.symbol.trim().toUpperCase();
          if (!/^[A-Z0-9&.-]{1,30}$/.test(symbol)) continue;
          uniqueBySymbol.set(symbol, { symbol, companyName: item.companyName.trim() });
        }
        uniqueSymbols = Array.from(uniqueBySymbol.values());
        scannerSymbols = uniqueSymbols.length;
      } catch (error) {
        errors.push('Scanner symbols unavailable: ' + (error instanceof Error ? error.message : String(error)));
      }

      try {
        const [announcementsResult, macroResult] = await Promise.allSettled([
          deps.fetchAnnouncements(),
          deps.fetchMacroNews(),
        ]);
        if (announcementsResult.status === 'fulfilled') {
          try {
            marketAnnouncements = await ingestMarketAnnouncementsResponse(announcementsResult.value, store);
          } catch (error) {
            errors.push('Market announcements ingestion: ' + (error instanceof Error ? error.message : String(error)));
          }
        } else {
          errors.push('Market announcements: ' + (announcementsResult.reason instanceof Error ? announcementsResult.reason.message : String(announcementsResult.reason)));
        }
        if (macroResult.status === 'fulfilled') {
          try {
            macroNews = await ingestMacroNewsResponse(macroResult.value, now().toISOString(), store);
          } catch (error) {
            errors.push('Macro news ingestion: ' + (error instanceof Error ? error.message : String(error)));
          }
        } else {
          errors.push('Macro news: ' + (macroResult.reason instanceof Error ? macroResult.reason.message : String(macroResult.reason)));
        }

        if (uniqueSymbols.length > 0) {
          const startIndex = state.nextSymbolIndex % uniqueSymbols.length;
          const selected: PollerSymbol[] = [];
          for (let i = 0; i < Math.min(batchSize, uniqueSymbols.length); i += 1) {
            const candidate = uniqueSymbols[(startIndex + i) % uniqueSymbols.length];
            if (candidate) selected.push(candidate);
          }
          stockSymbolsAttempted = selected.length;
          const stockResults = await mapLimit(selected, concurrency, async (item) => {
            const response = await deps.fetchStockNews(item.symbol, item.companyName, true);
            return ingestStockNewsResponse(response, store);
          });
          for (const result of stockResults) {
            if (!result) continue;
            if (result.status === 'fulfilled') addBatch(stockNews, result.value);
            else errors.push('Stock news: ' + (result.reason instanceof Error ? result.reason.message : String(result.reason)));
          }
          state = { ...state, nextSymbolIndex: (startIndex + selected.length) % uniqueSymbols.length };
        } else {
          errors.push('Scanner returned no current-session symbols; stock-news polling skipped.');
        }
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
      }

      const completedAtUtc = now().toISOString();
      const hasAnyFailure = errors.length > 0 ||
        Boolean(marketAnnouncements?.rejected || marketAnnouncements?.skippedMissingTimestamp) ||
        Boolean(macroNews?.rejected || macroNews?.skippedMissingTimestamp) ||
        stockNews.rejected > 0 || stockNews.skippedMissingTimestamp > 0;
      const anyNonScannerFeedSucceeded = marketAnnouncements !== null || macroNews !== null;
      const status: AgentFeedPollCycleResult['status'] = scannerSymbols === 0
        ? anyNonScannerFeedSucceeded ? 'PARTIAL' : 'UNAVAILABLE'
        : hasAnyFailure ? 'PARTIAL' : 'SUCCESS';
      await withFileLock(statePath, () => {
        const current = readState();
        writeState({
          ...current,
          nextSymbolIndex: state.nextSymbolIndex,
          lastCycleCompletedAtUtc: completedAtUtc,
          lastCycleStatus: status,
          totalCycles: current.totalCycles + 1,
        });
      });

      return {
        status,
        scannerSymbols,
        stockSymbolsAttempted,
        marketAnnouncements,
        macroNews,
        stockNews,
        errors: errors.slice(0, 20),
        completedAtUtc,
      };
    }).finally(() => {
      inFlight = null;
    });
    return inFlight;
  }

  return { runCycle, getStatus };
}

export function createDefaultAgentFeedPoller() {
  return createAgentFeedPoller({
    async loadScannerSymbols() {
      const snapshot = await agentScannerAdapter.readSnapshot();
      if (snapshot.status !== 'READY') return [];
      return snapshot.rows.map((row) => ({ symbol: row.symbol, companyName: row.companyName }));
    },
    fetchAnnouncements() {
      return getMarketAnnouncementsDashboard({
        screenerRows: nsePipeline.getAllScreenerRows(),
        asOfDate: nsePipeline.getLatestSessionRefIso() || undefined,
      });
    },
    fetchMacroNews() {
      const overview = nsePipeline.getOverview();
      return getOpenMacroAndNewsDashboard({
        allRows: nsePipeline.getAllScreenerRows(),
        marketSentimentScore: overview.marketSentiment.score,
        ema21BreadthPct: overview.marketSentiment.aboveEma21Pct,
      });
    },
    fetchStockNews(symbol, companyName, forceRefresh) {
      return fetchStockNews(symbol, companyName, forceRefresh);
    },
  });
}

const defaultAgentFeedPoller = createDefaultAgentFeedPoller();

export async function getDefaultAgentFeedPollerStatus(): Promise<AgentFeedPollerStatus> {
  return defaultAgentFeedPoller.getStatus();
}

export interface AgentFeedScheduler {
  stop(): Promise<void>;
  runNow(): Promise<AgentFeedPollCycleResult | null>;
}

export function startAgentFeedScheduler(options: {
  poller?: ReturnType<typeof createDefaultAgentFeedPoller>;
  intervalMs?: number;
  onCycle?: (result: AgentFeedPollCycleResult) => void;
  onError?: (error: unknown) => void;
} = {}): AgentFeedScheduler {
  const poller = options.poller ?? defaultAgentFeedPoller;
  const intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
  if (!Number.isInteger(intervalMs) || intervalMs < 60_000 || intervalMs > 60 * 60 * 1000) {
    throw new Error('Agent feed scheduler interval must be between 1 minute and 1 hour');
  }
  let stopped = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  let tickInFlight: Promise<AgentFeedPollCycleResult> | null = null;

  const tick = async (): Promise<AgentFeedPollCycleResult | null> => {
    if (stopped || tickInFlight) return tickInFlight ?? null;
    tickInFlight = poller.runCycle();
    try {
      const result = await tickInFlight;
      void aimiWorkerCheckpointMirror.record({
        workerName: 'aimi-feed-poller',
        resultStatus: result.status,
        completedAtUtc: result.completedAtUtc,
        metadata: {
          scannerSymbols: result.scannerSymbols,
          stockSymbolsAttempted: result.stockSymbolsAttempted,
          announcementsAccepted: result.marketAnnouncements?.accepted ?? 0,
          macroNewsAccepted: result.macroNews?.accepted ?? 0,
          stockNewsAccepted: result.stockNews.accepted,
          stockNewsRejected: result.stockNews.rejected,
        },
        errors: result.errors,
      });
      options.onCycle?.(result);
      return result;
    } catch (error) {
      void aimiWorkerCheckpointMirror.record({
        workerName: 'aimi-feed-poller',
        resultStatus: 'FAILED',
        completedAtUtc: new Date().toISOString(),
        errors: [error instanceof Error ? error.message : String(error)],
      });
      options.onError?.(error);
      return null;
    } finally {
      tickInFlight = null;
    }
  };

  void tick();
  timer = setInterval(() => { void tick(); }, intervalMs);
  timer.unref?.();

  return {
    async stop(): Promise<void> {
      stopped = true;
      if (timer) clearInterval(timer);
      timer = null;
      if (tickInFlight) await tickInFlight.then(() => undefined, () => undefined);
    },
    runNow: tick,
  };
}
