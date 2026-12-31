import {
  agentForecastLedger,
  type AgentForecastCalibrationSummary,
  type AgentForecastEvidenceRef,
  type AgentForecastHorizon,
  type AgentForecastIssue,
  type AgentForecastLedgerEvent,
  type AgentForecastLifecycle,
} from './agentForecastLedger.ts';

export const AGENT_BRAIN_FORECAST_CONTEXT_MAX_SYMBOLS = 60;
export const AGENT_BRAIN_FORECAST_CONTEXT_MAX_LEDGER_EVENTS = 10_000;

export type AgentBrainEvidenceVerification =
  | 'OFFICIAL_PRIMARY'
  | 'INDEPENDENT_CORROBORATED'
  | 'UNVERIFIED';

export type AgentBrainEvidenceImpactDirection =
  | 'POSITIVE'
  | 'NEGATIVE'
  | 'MIXED'
  | 'UNKNOWN';

export interface AgentBrainForecastEvidenceRef extends AgentForecastEvidenceRef {
  sourceVerification?: AgentBrainEvidenceVerification;
  impactDirection?: AgentBrainEvidenceImpactDirection;
}

export interface AgentBrainEvidenceIntegrityGuard {
  readOnly: true;
  affectsScannerScore: false;
  affectsSlFloor: false;
  autoPromoteBlocked: true;
  confidenceCapPct: number;
}

export const AGENT_BRAIN_EVIDENCE_GUARD: AgentBrainEvidenceIntegrityGuard = {
  readOnly: true,
  affectsScannerScore: false,
  affectsSlFloor: false,
  autoPromoteBlocked: true,
  confidenceCapPct: 50,
};

export interface AgentBrainForecastItem {
  forecastId: string;
  symbol: string;
  horizon: AgentForecastHorizon;
  target: 'CLOSE_ABOVE_BASELINE';
  probabilityPct: number;
  confidenceInterval95Pct: { lowerPct: number; upperPct: number } | null;
  effectiveSampleSize: number | null;
  sampleCount: number;
  distinctSymbolCount: number;
  sampleQuality: 'LOW_SAMPLE' | 'PROVISIONAL';
  modelId: string;
  modelVersion: string;
  issuedAtUtc: string;
  asOfSessionDate: string;
  trainingDataCutoffDate: string;
  trainingDatasetHash: string;
  lifecycle: AgentForecastLifecycle;
  resolvedOutcome: 0 | 1 | null;
  resolvedAtUtc: string | null;
  exitSessionDate: string | null;
  evidenceRefs: AgentBrainForecastEvidenceRef[];
  limitations: string[];
  counterEvidence: string[];
  invalidationConditions: string[];
}

export interface AgentBrainForecastContext {
  schemaVersion: 1;
  status: 'AVAILABLE' | 'PARTIAL' | 'UNAVAILABLE';
  generatedAtUtc: string;
  asOfCutoffUtc: string;
  requestedSymbols: string[];
  forecasts: AgentBrainForecastItem[];
  calibration: AgentForecastCalibrationSummary[];
  truncated: boolean;
  limitations: string[];
  evidenceGuard?: AgentBrainEvidenceIntegrityGuard;
}

export interface AgentBrainForecastContextDependencies {
  ledger?: {
    list(options?: { limit?: number; offset?: number }): AgentForecastLedgerEvent[];
    read?: () => { events: AgentForecastLedgerEvent[] };
    calibrationSummaries(options?: { asOfCutoffUtc?: string }): AgentForecastCalibrationSummary[];
  };
  now?: () => Date;
  maxLedgerEvents?: number;
}

function isValidSymbol(value: string): boolean {
  return /^[A-Z0-9&.-]{1,30}$/.test(value);
}

/**
 * Normalizes evidence verification & impact direction fail-closed:
 * - Unverified / NOT_APPLICABLE / missing sources always map to sourceVerification='UNVERIFIED' and impactDirection='UNKNOWN'.
 * - Verified sources without an explicit verified polarity also fail closed to impactDirection='UNKNOWN' (never fabricated).
 */
export function resolveBrainEvidenceProvenance(
  ref: AgentForecastEvidenceRef & { sourceVerification?: unknown; impactDirection?: unknown },
): AgentBrainForecastEvidenceRef {
  let sourceUrl: string | null = null;
  if (typeof ref.sourceUrl === 'string' && ref.sourceUrl.trim().length <= 2048) {
    try {
      const parsed = new URL(ref.sourceUrl.trim());
      if (parsed.protocol === 'https:' && parsed.hostname && !parsed.username && !parsed.password) {
        sourceUrl = ref.sourceUrl.trim();
      }
    } catch {
      sourceUrl = null;
    }
  }
  const rawVerification =
    typeof ref.sourceVerification === 'string' && ref.sourceVerification.trim()
      ? ref.sourceVerification.trim()
      : ref.verification;
  const sourceVerification: AgentBrainEvidenceVerification =
    sourceUrl && rawVerification === ref.verification &&
    (rawVerification === 'OFFICIAL_PRIMARY' || rawVerification === 'INDEPENDENT_CORROBORATED')
      ? rawVerification
      : 'UNVERIFIED';
  const rawDirection =
    typeof ref.impactDirection === 'string' ? ref.impactDirection.trim() : undefined;
  const impactDirection: AgentBrainEvidenceImpactDirection =
    sourceVerification !== 'UNVERIFIED' &&
    (rawDirection === 'POSITIVE' || rawDirection === 'NEGATIVE' || rawDirection === 'MIXED')
      ? rawDirection
      : 'UNKNOWN';

  return {
    ...ref,
    sourceUrl,
    sourceVerification,
    impactDirection,
  };
}

function toItem(
  issue: AgentForecastIssue,
  lifecycleEvent: AgentForecastLedgerEvent | undefined,
): AgentBrainForecastItem {
  const resolution = lifecycleEvent?.eventType === 'RESOLVED' ? lifecycleEvent.resolution : undefined;
  return {
    forecastId: issue.forecastId,
    symbol: issue.symbol,
    horizon: issue.horizon,
    target: issue.target,
    probabilityPct: issue.pPositivePct,
    confidenceInterval95Pct: issue.confidenceInterval95Pct ?? null,
    effectiveSampleSize: issue.effectiveSampleSize ?? null,
    sampleCount: issue.sampleCount,
    distinctSymbolCount: issue.distinctSymbolCount,
    sampleQuality: issue.sampleQuality,
    modelId: issue.modelId,
    modelVersion: issue.modelVersion,
    issuedAtUtc: issue.issuedAtUtc,
    asOfSessionDate: issue.asOfSessionDate,
    trainingDataCutoffDate: issue.trainingDataCutoffDate,
    trainingDatasetHash: issue.trainingDatasetHash,
    lifecycle: lifecycleEvent?.eventType ?? 'ISSUED',
    resolvedOutcome: resolution?.outcome ?? null,
    resolvedAtUtc: resolution?.resolvedAtUtc ?? null,
    exitSessionDate: resolution?.exitSessionDate ?? null,
    evidenceRefs: issue.evidenceRefs.map((ref) => resolveBrainEvidenceProvenance(ref)),
    limitations: [...issue.limitations],
    counterEvidence: [...issue.counterEvidence],
    invalidationConditions: [...issue.invalidationConditions],
  };
}

/**
 * Builds a bounded, read-only Brain projection from immutable forecast issues.
 * It never creates or changes probabilities and never treats event linkage as causality.
 */
export function createAgentBrainForecastContextBuilder(
  deps: AgentBrainForecastContextDependencies = {},
) {
  const ledger = deps.ledger ?? agentForecastLedger;
  const now = deps.now ?? (() => new Date());
  const maxLedgerEvents = Math.min(
    AGENT_BRAIN_FORECAST_CONTEXT_MAX_LEDGER_EVENTS,
    Math.max(500, Math.floor(deps.maxLedgerEvents ?? AGENT_BRAIN_FORECAST_CONTEXT_MAX_LEDGER_EVENTS)),
  );

  return function buildAgentBrainForecastContext(
    symbolInputs: ReadonlyArray<string>,
    options: { asOfCutoffUtc?: string } = {},
  ): AgentBrainForecastContext {
    const generatedAtUtc = now().toISOString();
    const cutoff = options.asOfCutoffUtc ?? generatedAtUtc;
    const normalizedSymbols = Array.from(new Set(
      symbolInputs.map((value) => value.trim().toUpperCase()).filter(isValidSymbol),
    ));
    const symbolsTruncated = normalizedSymbols.length > AGENT_BRAIN_FORECAST_CONTEXT_MAX_SYMBOLS;
    const requestedSymbols = normalizedSymbols.slice(0, AGENT_BRAIN_FORECAST_CONTEXT_MAX_SYMBOLS);

    if (!Number.isFinite(Date.parse(cutoff)) || !cutoff.endsWith('Z')) {
      return {
        schemaVersion: 1, status: 'UNAVAILABLE', generatedAtUtc,
        asOfCutoffUtc: generatedAtUtc, requestedSymbols, forecasts: [],
        calibration: [], truncated: false,
        limitations: ['Invalid point-in-time cutoff; forecast context withheld.'],
        evidenceGuard: { ...AGENT_BRAIN_EVIDENCE_GUARD },
      };
    }
    if (requestedSymbols.length === 0) {
      return {
        schemaVersion: 1, status: 'UNAVAILABLE', generatedAtUtc,
        asOfCutoffUtc: cutoff, requestedSymbols, forecasts: [],
        calibration: [], truncated: false,
        limitations: ['No valid Scanner symbols were supplied to the forecast context builder.'],
        evidenceGuard: { ...AGENT_BRAIN_EVIDENCE_GUARD },
      };
    }

    try {
      const wanted = new Set(requestedSymbols);
      const events: AgentForecastLedgerEvent[] = [];
      let ledgerTruncated = false;
      const ledgerSnapshot = ledger.read?.();
      if (ledgerSnapshot && Array.isArray(ledgerSnapshot.events)) {
        ledgerTruncated = ledgerSnapshot.events.length > maxLedgerEvents;
        const start = Math.max(0, ledgerSnapshot.events.length - maxLedgerEvents);
        events.push(...ledgerSnapshot.events.slice(start));
      } else {
        // Compatibility fallback for injected adapters without a snapshot-read method.
        let offset = 0;
        while (offset < maxLedgerEvents) {
          const page = ledger.list({ limit: Math.min(500, maxLedgerEvents - offset), offset });
          events.push(...page);
          offset += page.length;
          if (page.length < Math.min(500, maxLedgerEvents - (offset - page.length))) break;
        }
        ledgerTruncated = offset >= maxLedgerEvents && ledger.list({ limit: 1, offset: maxLedgerEvents }).length > 0;
      }
      const truncated = ledgerTruncated || symbolsTruncated;
      const issues = new Map<string, AgentForecastIssue>();
      const latestLifecycle = new Map<string, AgentForecastLedgerEvent>();
      for (const event of events) {
        if (event.eventType === 'ISSUED' && event.issue &&
            wanted.has(event.issue.symbol) && event.issue.issuedAtUtc <= cutoff && event.recordedAtUtc <= cutoff) {
          issues.set(event.forecastId, event.issue);
        } else if (event.eventType !== 'ISSUED' && event.recordedAtUtc <= cutoff && latestLifecycle.has(event.forecastId)) {
          const prior = latestLifecycle.get(event.forecastId)!;
          if (event.recordedAtUtc >= prior.recordedAtUtc) latestLifecycle.set(event.forecastId, event);
        } else if (event.eventType !== 'ISSUED' && event.recordedAtUtc <= cutoff) {
          latestLifecycle.set(event.forecastId, event);
        }
      }

      const latestBySymbolHorizon = new Map<string, AgentBrainForecastItem>();
      for (const issue of issues.values()) {
        const candidateLifecycle = latestLifecycle.get(issue.forecastId);
        const lifecycle = candidateLifecycle && candidateLifecycle.recordedAtUtc >= issue.issuedAtUtc
          ? candidateLifecycle
          : undefined;
        const item = toItem(issue, lifecycle);
        const key = issue.symbol + '|' + issue.horizon;
        const prior = latestBySymbolHorizon.get(key);
        if (!prior || item.issuedAtUtc > prior.issuedAtUtc) latestBySymbolHorizon.set(key, item);
      }
      const forecasts = [...latestBySymbolHorizon.values()]
        .sort((a, b) => a.symbol.localeCompare(b.symbol) || a.horizon - b.horizon);

      // Calibration diagnostics are included only through the ledger's strict issue/resolution/recorded-at cutoff.
      const calibration = ledger.calibrationSummaries({ asOfCutoffUtc: cutoff });
      const limitations = [
        'Forecast target is P(CLOSE_ABOVE_BASELINE) after the stated number of validated EQ sessions; it is not trade profitability or benchmark outperformance.',
        'Calibration diagnostics are strictly point-in-time descriptive metrics; they do not prove empirical calibration or remove cross-symbol/common-shock dependence.',
        'Linked event evidence is point-in-time association only; it does not establish causation or issuer exposure beyond the exact-symbol linkage.',
      ];
      if (ledgerTruncated) limitations.push(`Forecast ledger scan is limited to the latest ${maxLedgerEvents.toLocaleString('en-IN')} events; older records may be absent.`);
      if (symbolsTruncated) limitations.push(`Scanner supplied ${normalizedSymbols.length} valid symbols; Brain context includes only the first ${AGENT_BRAIN_FORECAST_CONTEXT_MAX_SYMBOLS} and is PARTIAL.`);
      if (forecasts.some((item) => item.sampleQuality === 'LOW_SAMPLE')) {
        limitations.push('At least one displayed forecast is LOW_SAMPLE; its probability should be treated as provisional research evidence.');
      }
      return {
        schemaVersion: 1,
        status: truncated ? 'PARTIAL' : forecasts.length > 0 ? 'AVAILABLE' : 'PARTIAL',
        generatedAtUtc,
        asOfCutoffUtc: cutoff,
        requestedSymbols,
        forecasts,
        calibration,
        truncated,
        limitations,
        evidenceGuard: { ...AGENT_BRAIN_EVIDENCE_GUARD },
      };
    } catch {
      return {
        schemaVersion: 1, status: 'UNAVAILABLE', generatedAtUtc,
        asOfCutoffUtc: cutoff, requestedSymbols, forecasts: [],
        calibration: [], truncated: false,
        limitations: ['Forecast ledger or calibration diagnostics could not be read; no forecast context was supplied to Brain.'],
        evidenceGuard: { ...AGENT_BRAIN_EVIDENCE_GUARD },
      };
    }
  };
}

export const buildAgentBrainForecastContext = createAgentBrainForecastContextBuilder();
