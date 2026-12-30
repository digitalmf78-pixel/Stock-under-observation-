import { isSqlDatabaseConfigured } from '../src/db/index.ts';
import { agentEventCasebook, type AgentEventCasebookHydrationResult } from './agentEventCasebook.ts';
import { agentEventStore, type AgentEventHydrationResult } from './agentEventStore.ts';
import { hydrateDefaultAgentFeedPollerFromSql } from './agentFeedPoller.ts';
import { hydrateDefaultAgentForecastGenerationFromSql } from './agentForecastGenerationWorker.ts';
import { agentForecastLedger, type AgentForecastLedgerHydrationResult } from './agentForecastLedger.ts';
import { hydrateDefaultAgentForecastLifecycleFromSql } from './agentForecastLifecycleWorker.ts';
import { hydrateDefaultAgentPriceContextRefreshFromSql } from './agentPriceContextRefresh.ts';
import {
  hydrateBrainBriefFromSql,
  type BrainBriefHydrationResult,
} from './brainCoordinator.ts';
import type { WorkerHydrationResult } from './workerCheckpointSql.ts';

export interface AimiSqlHydrationSummary {
  sqlConfigured: boolean;
  completedAtUtc: string;
  eventStore?: AgentEventHydrationResult | { status: 'ERROR'; error: string };
  casebook?: AgentEventCasebookHydrationResult | { status: 'ERROR'; error: string };
  forecastLedger?: AgentForecastLedgerHydrationResult | { status: 'ERROR'; error: string };
  brainBrief?: BrainBriefHydrationResult | { status: 'ERROR'; error: string };
  forecastGenerationWorker?: WorkerHydrationResult | { status: 'ERROR'; error: string };
  forecastLifecycleWorker?: WorkerHydrationResult | { status: 'ERROR'; error: string };
  feedPoller?: WorkerHydrationResult | { status: 'ERROR'; error: string };
  priceContextRefresh?: WorkerHydrationResult | { status: 'ERROR'; error: string };
}

export interface AimiSqlHydrationDeps {
  isSqlConfigured?: () => boolean;
  hydrateEventStore?: () => Promise<AgentEventHydrationResult>;
  hydrateCasebook?: () => Promise<AgentEventCasebookHydrationResult>;
  hydrateForecastLedger?: () => Promise<AgentForecastLedgerHydrationResult>;
  hydrateBrainBrief?: () => Promise<BrainBriefHydrationResult>;
  hydrateForecastGeneration?: () => Promise<WorkerHydrationResult>;
  hydrateForecastLifecycle?: () => Promise<WorkerHydrationResult>;
  hydrateFeedPoller?: () => Promise<WorkerHydrationResult>;
  hydratePriceContextRefresh?: () => Promise<WorkerHydrationResult>;
}

function safeErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function runStep<T>(fn: () => Promise<T>): Promise<T | { status: 'ERROR'; error: string }> {
  try {
    return await fn();
  } catch (error) {
    return { status: 'ERROR', error: safeErrorMessage(error) };
  }
}

export async function hydrateAllAimiStoresFromSql(
  deps: AimiSqlHydrationDeps = {},
): Promise<AimiSqlHydrationSummary> {
  const configured = (deps.isSqlConfigured ?? (() => isSqlDatabaseConfigured()))();
  if (!configured) {
    return {
      sqlConfigured: false,
      completedAtUtc: new Date().toISOString(),
    };
  }

  const eventStore = await runStep(deps.hydrateEventStore ?? (() => agentEventStore.hydrateFromSql()));
  const casebook = await runStep(deps.hydrateCasebook ?? (() => agentEventCasebook.hydrateFromSql()));
  const forecastLedger = await runStep(
    deps.hydrateForecastLedger ?? (() => agentForecastLedger.hydrateFromSql()),
  );
  const brainBrief = await runStep(deps.hydrateBrainBrief ?? (() => hydrateBrainBriefFromSql()));
  const forecastGenerationWorker = await runStep(
    deps.hydrateForecastGeneration ?? (() => hydrateDefaultAgentForecastGenerationFromSql()),
  );
  const forecastLifecycleWorker = await runStep(
    deps.hydrateForecastLifecycle ?? (() => hydrateDefaultAgentForecastLifecycleFromSql()),
  );
  const feedPoller = await runStep(deps.hydrateFeedPoller ?? (() => hydrateDefaultAgentFeedPollerFromSql()));
  const priceContextRefresh = await runStep(
    deps.hydratePriceContextRefresh ?? (() => hydrateDefaultAgentPriceContextRefreshFromSql()),
  );

  return {
    sqlConfigured: true,
    completedAtUtc: new Date().toISOString(),
    eventStore,
    casebook,
    forecastLedger,
    brainBrief,
    forecastGenerationWorker,
    forecastLifecycleWorker,
    feedPoller,
    priceContextRefresh,
  };
}
