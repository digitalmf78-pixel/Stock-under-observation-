import { assessAgentEventCause, type AgentCauseAttributionAssessment, type AgentCauseEventEvidence } from './agentEventCauseAttribution.ts';
import { agentEventCasebook, type AgentEventCaseRecord } from './agentEventCasebook.ts';
import { agentScannerAdapter, type AgentScannerSnapshot } from './agentScannerAdapter.ts';
import { buildAgentBenchmarkContext, type AgentBenchmarkContext, type AgentBenchmarkSeries } from './agentBenchmarkContext.ts';
import { resolveAgentSectorBenchmarkMapping, type AgentSectorBenchmarkMapping } from './agentSectorBenchmarkMapping.ts';
import { agentSectorBenchmarkStore } from './agentSectorBenchmarkStore.ts';
import { loadNiftyBenchmarkCache } from './openMacroNewsEngine.ts';
import type { NiftyBenchmarkSeriesCache } from './niftyRelativeStrength.ts';

export interface AgentCauseAssessmentCasebookPort {
  listCases(limit?: number, offset?: number, order?: 'newest' | 'oldest'): Promise<AgentEventCaseRecord[]>;
}

export interface AgentSectorBenchmarkStorePort {
  getSeries(
    mapping: AgentSectorBenchmarkMapping,
    dates: ReadonlyArray<string>,
    requestOptions?: { maxFetchDates?: number }
  ): Promise<AgentBenchmarkSeries>;
}

export interface AgentCauseAssessmentWithBenchmarks extends AgentCauseAttributionAssessment {
  benchmarkContexts: AgentBenchmarkContext[];
}

export interface AgentCauseAssessmentServiceOptions {
  casebook?: AgentCauseAssessmentCasebookPort;
  loadMarketBenchmarkCache?: () => NiftyBenchmarkSeriesCache | null;
  sectorBenchmarkStore?: AgentSectorBenchmarkStorePort;
  loadScannerSnapshot?: () => Promise<AgentScannerSnapshot | null>;
}

function isEvidenceStale(item: AgentEventCaseRecord['evidence'][number]): boolean {
  if (item.stale === true) return true;
  if (item.isFresh === false) return true;
  if (typeof item.ageDays === 'number' && Number.isFinite(item.ageDays) && (item.ageDays < 0 || item.ageDays > 7)) {
    return true;
  }
  if (item.macroFreshnessStatus !== undefined && item.macroFreshnessStatus !== 'FRESH') {
    return true;
  }
  if (item.source === 'STOCK_NEWS') {
    const eventMs = Date.parse(item.eventTimeUtc);
    const observedMs = Date.parse(item.observedAtUtc);
    if (Number.isFinite(eventMs) && Number.isFinite(observedMs)) {
      const ageMs = observedMs - eventMs;
      if (ageMs < 0 || ageMs > 7 * 24 * 60 * 60 * 1000) return true;
    }
  }
  return false;
}

function toEvidence(item: AgentEventCaseRecord['evidence'][number]): AgentCauseEventEvidence {
  // Source-specific verification and impact direction are deliberately not inferred
  // from headlines or provider labels. Until verified metadata is supplied, fail closed.
  return {
    eventId: item.eventId,
    eventTimeUtc: item.eventTimeUtc,
    eventType: item.eventType,
    source: item.source,
    headline: item.headline,
    sourceVerification: item.sourceVerification ?? 'UNVERIFIED',
    impactDirection: item.impactDirection ?? 'UNKNOWN',
  };
}

function normalizeSectorLabel(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLocaleLowerCase('en-IN');
}

function isIsoDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00.000Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function isIsoUtc(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value) && Number.isFinite(Date.parse(value));
}

function unverifiedSectorSeries(
  sectors: ReadonlyArray<string>,
  eventDate: string,
  mapping?: AgentSectorBenchmarkMapping
): AgentBenchmarkSeries {
  return {
    benchmarkKind: 'SECTOR_MOVE',
    benchmarkName: (mapping?.indexName ?? sectors.join(', ').slice(0, 160)) || 'UNAVAILABLE',
    symbol: mapping?.indexSymbol ?? 'UNVERIFIED_SECTOR',
    source: 'NSE_INDICES_BHAVCOPY',
    fetchedAtUtc: '',
    asOfDate: eventDate,
    bars: [],
    mappingVerified: mapping?.mappingVerified ?? false,
    mappingVersion: mapping?.mappingVersion,
    mappingSourceUrl: mapping?.mappingSourceUrl,
    classificationSnapshotVerified: false,
    classificationSource: mapping?.classificationSource ?? 'UNVERIFIED',
    classificationAsOfDate: mapping?.classificationAsOfDate ?? null,
    classificationSourceUpdatedAtUtc: mapping?.classificationSourceUpdatedAtUtc ?? null,
  };
}

export function createAgentCauseAssessmentService(options: AgentCauseAssessmentServiceOptions = {}) {
  const casebook = options.casebook ?? agentEventCasebook;
  const loadMarketBenchmarkCache = options.loadMarketBenchmarkCache ?? (() => loadNiftyBenchmarkCache());
  const sectorBenchmarkStore = options.sectorBenchmarkStore ?? agentSectorBenchmarkStore;
  // Production must use the existing read-only Scanner adapter; a missing or stale snapshot
  // is represented as UNAVAILABLE by the adapter and therefore keeps sector attribution gated.
  const loadScannerSnapshot = options.loadScannerSnapshot ?? (() => agentScannerAdapter.readSnapshot());

  return {
    async listAssessments(limit = 100, offset = 0): Promise<AgentCauseAssessmentWithBenchmarks[]> {
      const cases = await casebook.listCases(limit, offset, 'newest');
      const assessments: AgentCauseAssessmentWithBenchmarks[] = [];
      // Read one immutable market cache and one Scanner snapshot per request.
      const marketCache = loadMarketBenchmarkCache();
      let scannerSnapshot: AgentScannerSnapshot | null = null;
      try {
        scannerSnapshot = await loadScannerSnapshot();
      } catch {
        scannerSnapshot = null;
      }
      const sectorArchiveDatesRequested = new Set<string>();
      let sectorArchiveFetchBudget = 4;

      // Deduplicate by (scopeType, scopeKey, eventId), preferring the event's canonical anchor case
      // so overlapping ±7-day Casebook links do not emit duplicate cause assessments.
      const selectedByScopeEvent = new Map<string, { item: AgentEventCaseRecord; evidence: AgentEventCaseRecord['evidence'][number]; isAnchor: boolean }>();
      for (const item of cases) {
        if (item.scopeType !== 'SYMBOL') continue;
        for (const evidence of item.evidence) {
          if (!evidence.priceContext) continue;
          const key = `${item.scopeType}:${item.scopeKey}:${evidence.eventId}`;
          const isAnchor = item.anchorEventId === evidence.eventId;
          const existing = selectedByScopeEvent.get(key);
          if (!existing || (!existing.isAnchor && isAnchor)) {
            selectedByScopeEvent.set(key, { item, evidence, isAnchor });
          }
        }
      }

      for (const { item, evidence } of selectedByScopeEvent.values()) {
        if (!evidence.priceContext) continue;
        const relatedItems = item.evidence.filter((candidate) => candidate.eventId !== evidence.eventId);
        const relatedEvidence = relatedItems.map(toEvidence);
        const benchmarkContexts: AgentBenchmarkContext[] = [];
          if (marketCache) {
            benchmarkContexts.push(buildAgentBenchmarkContext(evidence.priceContext, {
              benchmarkKind: 'MARKET_MOVE',
              benchmarkName: 'NIFTY 50',
              symbol: marketCache.symbol,
              source: marketCache.source,
              fetchedAtUtc: marketCache.fetchedAtUtc,
              asOfDate: marketCache.latestDate,
              bars: marketCache.bars,
            }));
          }
          const marketContext = benchmarkContexts.find((context) => context.benchmarkKind === 'MARKET_MOVE');

          const eventDate = isIsoDate(evidence.priceContext.eventSessionDate) ? evidence.priceContext.eventSessionDate : '';
          const baselineDate = isIsoDate(evidence.priceContext.baselineSessionDate) ? evidence.priceContext.baselineSessionDate : '';
          const matchingScannerRows = scannerSnapshot?.status === 'READY' &&
            scannerSnapshot.latestSessionDate === baselineDate
            ? scannerSnapshot.rows.filter((row) =>
                row.symbol.trim().toUpperCase() === item.scopeKey.trim().toUpperCase() &&
                row.asOfSessionDate === baselineDate
              )
            : [];
          const scannerRow = matchingScannerRows.length === 1 ? matchingScannerRows[0] : undefined;
          const sectorLabels = [...new Set(item.sectors.map((sector) => sector.trim()).filter(Boolean))];
          const scannerSector = scannerRow && scannerRow.sector.trim() && scannerRow.sector !== 'UNAVAILABLE'
            ? scannerRow.sector.trim()
            : null;
          const sourceSectorMatchesScanner = sectorLabels.length === 0 ||
            (sectorLabels.length === 1 && scannerSector !== null &&
              normalizeSectorLabel(sectorLabels[0]!) === normalizeSectorLabel(scannerSector));
          const candidateSector = sourceSectorMatchesScanner
            ? (scannerSector ?? (sectorLabels.length === 1 ? sectorLabels[0]! : null))
            : null;
          const scannerSourceUpdatedAtUtc = scannerRow?.sourceUpdatedAtUtc;
          const classificationEvidence = scannerRow && scannerSector && sourceSectorMatchesScanner &&
            scannerSnapshot?.status === 'READY' &&
            isIsoUtc(scannerSourceUpdatedAtUtc) && isIsoUtc(evidence.eventTimeUtc) &&
            isIsoUtc(evidence.priceContext.sourceEventTimeUtc) &&
            evidence.priceContext.sourceEventTimeUtc === evidence.eventTimeUtc &&
            Date.parse(scannerSourceUpdatedAtUtc) <= Date.parse(evidence.eventTimeUtc)
            ? {
                source: 'EXISTING_NSE_SCANNER_PROVIDER_SECTOR' as const,
                asOfSessionDate: scannerSnapshot.latestSessionDate,
                baselineSessionDate: baselineDate,
                sourceUpdatedAtUtc: scannerSourceUpdatedAtUtc,
                eventTimeUtc: evidence.eventTimeUtc,
              }
            : undefined;
          const mapping = candidateSector
            ? resolveAgentSectorBenchmarkMapping(candidateSector, classificationEvidence)
            : null;

          let sectorContext: AgentBenchmarkContext | undefined;
          if (mapping?.classificationSnapshotVerified && baselineDate && eventDate) {
            try {
              const sectorDates = [
                baselineDate,
                eventDate,
              ];
              const newDates = [...new Set(sectorDates)].filter((date) => !sectorArchiveDatesRequested.has(date));
              for (const date of newDates) sectorArchiveDatesRequested.add(date);
              const fetchLimit = Math.min(sectorArchiveFetchBudget, newDates.length);
              sectorArchiveFetchBudget -= fetchLimit;
              const series = await sectorBenchmarkStore.getSeries(mapping, sectorDates, {
                maxFetchDates: fetchLimit,
              });
              sectorContext = buildAgentBenchmarkContext(evidence.priceContext, series);
            } catch {
              sectorContext = buildAgentBenchmarkContext(
                evidence.priceContext,
                unverifiedSectorSeries(candidateSector ? [candidateSector] : sectorLabels, eventDate, mapping)
              );
            }
          } else if (candidateSector || sectorLabels.length > 0 || scannerRow) {
            sectorContext = buildAgentBenchmarkContext(
              evidence.priceContext,
              unverifiedSectorSeries(candidateSector ? [candidateSector] : sectorLabels, eventDate, mapping ?? undefined)
            );
          }
          if (sectorContext) benchmarkContexts.push(sectorContext);

          const primaryControls = isEvidenceStale(evidence) || evidence.unsafeOrMissingSourceUrl || !evidence.sourceUrl || evidence.priceContext.quarantinedAtDate
            ? [{
                kind: 'DATA_QUALITY' as const,
                description: evidence.priceContext.quarantinedAtDate
                  ? 'Primary event price window intersects a quarantined price discontinuity.'
                  : 'Primary event evidence is stale or lacks a safe source URL; provenance is insufficient for elevation.',
                sourceEventIds: [evidence.eventId],
              }]
            : [];
          const controls = [
            ...primaryControls,
            ...(marketContext?.status === 'READY' ? [] : [{
              kind: 'MARKET_MOVE' as const,
              description: marketContext
                ? `Time-aligned NIFTY 50 benchmark is unavailable (${marketContext.status}); keep this assessment at correlation.`
                : 'Time-aligned NIFTY 50 benchmark cache is unavailable; keep this assessment at correlation.',
              sourceEventIds: [],
            }]),
            ...(sectorContext?.status === 'READY' ? [] : [{
              kind: 'SECTOR_MOVE' as const,
              description: sectorContext
                ? `Time-aligned sector benchmark is unavailable (${sectorContext.status}); keep this assessment at correlation.`
                : 'Point-in-time sector classification is unavailable or was not captured for this event session; no sector benchmark is selected.',
              sourceEventIds: [],
            }]),
            ...relatedItems.flatMap((candidate) => {
              const sourceEventIds = [candidate.eventId];
              const category = (candidate.eventCategory ?? '').trim().toUpperCase();
              const controlKinds: Array<'CORPORATE_ACTION' | 'DATA_QUALITY' | 'COMPETING_NEWS'> = [];
              if (category === 'CORPORATE_ACTION' || category === 'DIVIDEND_BUYBACK' || category === 'RIGHTS_ISSUE' || category === 'SPLIT' || category === 'BONUS') {
                controlKinds.push('CORPORATE_ACTION');
              }
              if (isEvidenceStale(candidate) || candidate.unsafeOrMissingSourceUrl || !candidate.sourceUrl) {
                controlKinds.push('DATA_QUALITY');
              }
              if (controlKinds.length === 0 && evidence.eventCategory && candidate.eventCategory &&
                  evidence.eventCategory.trim().toUpperCase() !== candidate.eventCategory.trim().toUpperCase()) {
                controlKinds.push('COMPETING_NEWS');
              }
              return controlKinds.map((kind) => ({
                kind,
                description: kind === 'CORPORATE_ACTION'
                  ? 'Related corporate-action evidence may independently explain the price discontinuity.'
                  : kind === 'DATA_QUALITY'
                    ? 'Related evidence is stale or lacks a safe source URL; treat its timing/provenance cautiously.'
                    : 'Another event in the same symbol case may also contribute to the observed price reaction.',
                sourceEventIds,
              }));
            }),
          ];
          const assessment = assessAgentEventCause({
            caseId: item.caseId,
            scopeType: item.scopeType,
            symbol: item.scopeKey,
            primaryEvent: toEvidence(evidence),
            relatedEvidence,
            priceContext: evidence.priceContext,
            controls,
          });
          assessments.push({ ...assessment, benchmarkContexts });
      }

      return assessments.slice(0, 500);
    },
  };
}

export const agentCauseAssessmentService = createAgentCauseAssessmentService();
