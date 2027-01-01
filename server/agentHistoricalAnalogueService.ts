import {
  agentForecastLedger,
  createAgentForecastId,
  type AgentForecastHorizon,
  type AgentForecastIssue,
} from './agentForecastLedger.ts';
import { nsePipeline } from './nsePipeline.ts';
import { agentEventCasebook, type AgentCaseEvidenceRef } from './agentEventCasebook.ts';
import {
  buildHistoricalAnalogueForecast,
  type HistoricalPriceHistory,
  type HistoricalAnalogueForecast,
} from './agentHistoricalAnalogueModel.ts';

type PriceHistorySource = {
  getLatestSessionRefIso(): string;
  getAllHistoricalPriceHistories(): HistoricalPriceHistory[];
};

type ForecastLedgerPort = {
  issue(input: AgentForecastIssue): Promise<{ duplicate: boolean; event: { forecastId: string; eventType: string } }>;
};

export interface AgentForecastEvidenceSource {
  listSymbolEvidenceWithCoverage?(
    symbol: string,
    options: { eventCutoffUtc: string; observedCutoffUtc: string; sinceEventUtc: string; limit?: number }
  ): Promise<{ items: AgentCaseEvidenceRef[]; totalEligible: number; truncated: boolean; sourceRetentionTruncated: boolean }>;
  listSymbolEvidence(
    symbol: string,
    options: { eventCutoffUtc: string; observedCutoffUtc: string; sinceEventUtc: string; limit?: number }
  ): Promise<AgentCaseEvidenceRef[]>;
}

export interface AgentHistoricalAnalogueServiceDependencies {
  priceSource?: PriceHistorySource;
  ledger?: ForecastLedgerPort;
  casebook?: AgentForecastEvidenceSource;
  now?: () => Date;
}

function safeEvidenceSourceUrl(value: string | null, unsafe: boolean | undefined): string | null {
  if (unsafe || typeof value !== 'string' || value.length > 2048) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.toString() : null;
  } catch {
    return null;
  }
}

export interface AgentHistoricalAnalogueGenerationResult {
  status: 'RECORDED' | 'DATA_QUALITY_BLOCKED' | 'INSUFFICIENT_HISTORY' | 'INSUFFICIENT_ANALOGUES';
  forecast: HistoricalAnalogueForecast;
  ledgerEvent: { forecastId: string; eventType: string } | null;
  duplicate: boolean;
}

export function createAgentHistoricalAnalogueService(
  deps: AgentHistoricalAnalogueServiceDependencies = {},
) {
  const priceSource = deps.priceSource ?? nsePipeline;
  const ledger = deps.ledger ?? agentForecastLedger;
  const casebook = deps.casebook ?? agentEventCasebook;
  const now = deps.now ?? (() => new Date());

  async function generateForSymbol(
    symbolInput: string,
    horizons: ReadonlyArray<AgentForecastHorizon>,
  ): Promise<AgentHistoricalAnalogueGenerationResult[]> {
    const symbol = symbolInput.trim().toUpperCase();
    if (!/^[A-Z0-9&.-]{1,30}$/.test(symbol)) throw new Error('INVALID_FORECAST_SYMBOL');
    const uniqueHorizons = Array.from(new Set(horizons));
    if (uniqueHorizons.length === 0 || uniqueHorizons.some(h => ![1, 3, 5, 10, 20].includes(h))) {
      throw new Error('INVALID_FORECAST_HORIZON');
    }

    // One immutable history snapshot is shared across all horizons for this symbol.
    const asOfSessionDate = priceSource.getLatestSessionRefIso();
    const histories = priceSource.getAllHistoricalPriceHistories();
    const targetMatches = histories.filter(item => item.symbol.trim().toUpperCase() === symbol);
    const targetHistory = targetMatches.length === 1 ? targetMatches[0] : null;
    const baselineRows = targetHistory?.bars.filter(bar =>
      bar && bar.date === asOfSessionDate &&
      typeof bar.series === 'string' && bar.series.trim().toUpperCase() === 'EQ'
    ) ?? [];

    const results: AgentHistoricalAnalogueGenerationResult[] = [];
    for (const horizon of uniqueHorizons) {
      const forecast = buildHistoricalAnalogueForecast({
        symbol, horizon, asOfSessionDate, histories,
      });
      if (forecast.status !== 'READY') {
        results.push({ status: forecast.status, forecast, ledgerEvent: null, duplicate: false });
        continue;
      }
      if (forecast.probabilityAboveBaselinePct === null || !forecast.trainingDatasetHash) {
        const blocked = { ...forecast, status: 'DATA_QUALITY_BLOCKED' as const, probabilityAboveBaselinePct: null };
        results.push({ status: 'DATA_QUALITY_BLOCKED', forecast: blocked, ledgerEvent: null, duplicate: false });
        continue;
      }
      if (baselineRows.length !== 1 || typeof baselineRows[0]!.close !== 'number' ||
          !Number.isFinite(baselineRows[0]!.close) || baselineRows[0]!.close <= 0) {
        const blocked = { ...forecast, status: 'DATA_QUALITY_BLOCKED' as const, probabilityAboveBaselinePct: null };
        results.push({ status: 'DATA_QUALITY_BLOCKED', forecast: blocked, ledgerEvent: null, duplicate: false });
        continue;
      }

      const issuedAtUtc = now().toISOString();
      const sessionCloseCutoffUtc = new Date(Date.parse(asOfSessionDate + 'T10:00:00.000Z')).toISOString();
      const pointInTimeEventCutoffUtc = new Date(Math.min(
        Date.parse(sessionCloseCutoffUtc),
        Date.parse(issuedAtUtc),
      )).toISOString();
      const evidenceSinceUtc = new Date(Date.parse(pointInTimeEventCutoffUtc) - 7 * 24 * 60 * 60 * 1000).toISOString();
      let evidenceRefs: AgentForecastIssue['evidenceRefs'] = [];
      let evidenceCaptureWarning: string | null = null;
      let evidenceCoverageWarning: string | null = null;
      try {
        const query = {
          eventCutoffUtc: pointInTimeEventCutoffUtc,
          observedCutoffUtc: issuedAtUtc,
          sinceEventUtc: evidenceSinceUtc,
          limit: 50,
        };
        const coverage = casebook.listSymbolEvidenceWithCoverage
          ? await casebook.listSymbolEvidenceWithCoverage(symbol, query)
          : { items: await casebook.listSymbolEvidence(symbol, query), totalEligible: 0, truncated: false, sourceRetentionTruncated: false };
        if (coverage.truncated || coverage.sourceRetentionTruncated) evidenceCoverageWarning = coverage.sourceRetentionTruncated
          ? `Point-in-time event evidence is PARTIAL: the Casebook retention cap has already discarded older eligible evidence; ${coverage.items.length} of ${coverage.totalEligible} currently retained references were attached${coverage.truncated ? ' (query cap also applied)' : ''}.`
          : `Point-in-time event evidence is PARTIAL: retained ${coverage.items.length} of ${coverage.totalEligible} eligible references due to the query cap.`;
        evidenceRefs = coverage.items.map((item) => ({
          refType: 'AGENT_EVENT' as const,
          refId: item.eventId,
          source: item.source,
          sourceEventTimeUtc: item.eventTimeUtc,
          observedAtUtc: item.observedAtUtc,
          ingestedAtUtc: item.ingestedAtUtc,
          casebookLinkedAtUtc: item.casebookLinkedAtUtc,
          sourceUrl: safeEvidenceSourceUrl(item.sourceUrl, item.unsafeOrMissingSourceUrl),
          contentHash: null,
          verification: item.sourceVerification ?? 'UNVERIFIED',
          freshness: item.stale === true || ['STALE', 'UNDATED', 'FUTURE', 'UNAVAILABLE'].includes(String(item.macroFreshnessStatus))
            ? 'STALE' as const : 'FRESH' as const,
        }));
      } catch (error) {
        evidenceCaptureWarning = error instanceof Error ? error.message.slice(0, 200) : String(error).slice(0, 200);
      }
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
        trainingWindowDefinition: 'Rolling validated NSE EQ Bhavcopy archive (max 220 sessions); labels fully matured by cutoff; samples spaced by max(5, horizon) EQ sessions.',
        featureSnapshot: forecast.featureSnapshot,
        evidenceRefs,
        sampleCount: forecast.sampleCount,
        distinctSymbolCount: forecast.distinctSymbolCount,
        sampleQuality: forecast.sampleQuality,
        limitations: [
          ...forecast.limitations,
          ...(evidenceCaptureWarning ? ['Point-in-time event evidence could not be read at issue time; no event links were attached.'] : []),
          ...(evidenceCoverageWarning ? [evidenceCoverageWarning] : []),
          ...(!evidenceCaptureWarning && evidenceRefs.length === 0 ? ['No qualifying same-symbol event evidence was available within the seven-day pre-close window.'] : []),
        ],
        counterEvidence: forecast.counterEvidence,
        invalidationConditions: forecast.invalidationConditions,
      };
      const recorded = await ledger.issue(issue);
      results.push({
        status: 'RECORDED',
        forecast,
        ledgerEvent: recorded.event,
        duplicate: recorded.duplicate,
      });
    }
    return results;
  }

  async function generateAndRecord(symbolInput: string, horizon: AgentForecastHorizon) {
    const results = await generateForSymbol(symbolInput, [horizon]);
    return results[0]!;
  }

  return { generateAndRecord, generateForSymbol };
}

export const agentHistoricalAnalogueService = createAgentHistoricalAnalogueService();
