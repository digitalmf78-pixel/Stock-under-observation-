import {
  agentForecastLedger,
  createAgentForecastId,
  type AgentForecastHorizon,
  type AgentForecastIssue,
} from './agentForecastLedger.ts';
import { nsePipeline } from './nsePipeline.ts';
import {
  buildHistoricalAnalogueForecast,
  type HistoricalPriceHistory,
} from './agentHistoricalAnalogueModel.ts';

type PriceHistorySource = {
  getLatestSessionRefIso(): string;
  getAllHistoricalPriceHistories(): HistoricalPriceHistory[];
};

type ForecastLedgerPort = {
  issue(input: AgentForecastIssue): Promise<{ duplicate: boolean; event: { forecastId: string; eventType: string } }>;
};

export interface AgentHistoricalAnalogueServiceDependencies {
  priceSource?: PriceHistorySource;
  ledger?: ForecastLedgerPort;
  now?: () => Date;
}

export function createAgentHistoricalAnalogueService(
  deps: AgentHistoricalAnalogueServiceDependencies = {},
) {
  const priceSource = deps.priceSource ?? nsePipeline;
  const ledger = deps.ledger ?? agentForecastLedger;
  const now = deps.now ?? (() => new Date());

  async function generateAndRecord(symbolInput: string, horizon: AgentForecastHorizon) {
    const symbol = symbolInput.trim().toUpperCase();
    const asOfSessionDate = priceSource.getLatestSessionRefIso();
    const histories = priceSource.getAllHistoricalPriceHistories();
    const forecast = buildHistoricalAnalogueForecast({
      symbol, horizon, asOfSessionDate, histories,
    });
    if (forecast.status !== 'READY' || forecast.probabilityAboveBaselinePct === null ||
        !forecast.trainingDatasetHash) {
      return { status: forecast.status, forecast, ledgerEvent: null, duplicate: false };
    }

    const targetHistory = histories.find(item => item.symbol.trim().toUpperCase() === symbol);
    const baselineRows = targetHistory?.bars.filter(bar =>
      bar && bar.date === asOfSessionDate && typeof bar.series === 'string' && bar.series.trim().toUpperCase() === 'EQ'
    ) ?? [];
    if (baselineRows.length !== 1 || typeof baselineRows[0]!.close !== 'number' ||
        !Number.isFinite(baselineRows[0]!.close) || baselineRows[0]!.close <= 0) {
      return {
        status: 'DATA_QUALITY_BLOCKED',
        forecast: { ...forecast, status: 'DATA_QUALITY_BLOCKED', probabilityAboveBaselinePct: null },
        ledgerEvent: null,
        duplicate: false,
      };
    }

    const issuedAtUtc = now().toISOString();
    const issue: AgentForecastIssue = {
      forecastId: createAgentForecastId({
        symbol, horizon, target: 'CLOSE_ABOVE_BASELINE',
        modelId: forecast.modelId, modelVersion: forecast.modelVersion,
        issuedAtUtc, asOfSessionDate,
      }),
      symbol,
      horizon,
      target: 'CLOSE_ABOVE_BASELINE',
      pPositivePct: forecast.probabilityAboveBaselinePct,
      confidenceInterval95Pct: forecast.confidenceInterval95Pct
        ? { lowerPct: forecast.confidenceInterval95Pct.lower, upperPct: forecast.confidenceInterval95Pct.upper }
        : undefined,
      effectiveSampleSize: forecast.effectiveSampleSize,
      modelId: forecast.modelId,
      modelVersion: forecast.modelVersion,
      probabilityBasis: 'DETERMINISTIC_MODEL',
      issuedAtUtc,
      asOfSessionDate,
      baselineClose: baselineRows[0]!.close,
      featureSchemaVersion: 'AIMI_PRICE_ANALOGUE_FEATURES_V1',
      trainingDataCutoffDate: forecast.trainingDataCutoffDate,
      trainingDatasetHash: forecast.trainingDatasetHash,
      trainingWindowDefinition: `Rolling validated NSE EQ Bhavcopy archive (max 220 sessions); labels fully matured by cutoff; samples spaced by max(5, horizon) EQ sessions.`,
      featureSnapshot: forecast.featureSnapshot,
      evidenceRefs: [],
      sampleCount: forecast.sampleCount,
      distinctSymbolCount: forecast.distinctSymbolCount,
      sampleQuality: forecast.sampleQuality,
      limitations: forecast.limitations,
      counterEvidence: forecast.counterEvidence,
      invalidationConditions: forecast.invalidationConditions,
    };
    const recorded = await ledger.issue(issue);
    return {
      status: 'RECORDED',
      forecast,
      ledgerEvent: recorded.event,
      duplicate: recorded.duplicate,
    };
  }

  return { generateAndRecord };
}

export const agentHistoricalAnalogueService = createAgentHistoricalAnalogueService();
