import { assessAgentEventCause, type AgentCauseAttributionAssessment, type AgentCauseEventEvidence } from './agentEventCauseAttribution.ts';
import { agentEventCasebook, type AgentEventCaseRecord } from './agentEventCasebook.ts';

export interface AgentCauseAssessmentCasebookPort {
  listCases(limit?: number, offset?: number, order?: 'newest' | 'oldest'): Promise<AgentEventCaseRecord[]>;
}

export interface AgentCauseAssessmentServiceOptions {
  casebook?: AgentCauseAssessmentCasebookPort;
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

export function createAgentCauseAssessmentService(options: AgentCauseAssessmentServiceOptions = {}) {
  const casebook = options.casebook ?? agentEventCasebook;

  return {
    async listAssessments(limit = 100, offset = 0): Promise<AgentCauseAttributionAssessment[]> {
      const cases = await casebook.listCases(limit, offset, 'newest');
      const assessments: AgentCauseAttributionAssessment[] = [];

      for (const item of cases) {
        if (item.scopeType !== 'SYMBOL') continue;
        for (const evidence of item.evidence) {
          if (!evidence.priceContext) continue;
          const relatedItems = item.evidence.filter((candidate) => candidate.eventId !== evidence.eventId);
          const relatedEvidence = relatedItems.map(toEvidence);
          const primaryControls = evidence.stale || evidence.unsafeOrMissingSourceUrl || !evidence.sourceUrl || evidence.priceContext.quarantinedAtDate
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
            {
              kind: 'MARKET_MOVE' as const,
              description: 'Time-aligned broad-market benchmark reaction is not yet available; keep this assessment at correlation.',
              sourceEventIds: [],
            },
            {
              kind: 'SECTOR_MOVE' as const,
              description: 'Time-aligned sector benchmark reaction is not yet available; keep this assessment at correlation.',
              sourceEventIds: [],
            },
            ...relatedItems.flatMap((candidate) => {
            const sourceEventIds = [candidate.eventId];
            const category = (candidate.eventCategory ?? '').trim().toUpperCase();
            const controlKinds: Array<'CORPORATE_ACTION' | 'DATA_QUALITY' | 'COMPETING_NEWS'> = [];
            if (category === 'CORPORATE_ACTION' || category === 'DIVIDEND_BUYBACK' || category === 'RIGHTS_ISSUE' || category === 'SPLIT' || category === 'BONUS') {
              controlKinds.push('CORPORATE_ACTION');
            }
            if (candidate.stale || candidate.unsafeOrMissingSourceUrl || !candidate.sourceUrl) {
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
          })];
          assessments.push(assessAgentEventCause({
            caseId: item.caseId,
            scopeType: item.scopeType,
            symbol: item.scopeKey,
            primaryEvent: toEvidence(evidence),
            relatedEvidence,
            priceContext: evidence.priceContext,
            controls,
          }));
        }
      }

      return assessments.slice(0, 500);
    },
  };
}

export const agentCauseAssessmentService = createAgentCauseAssessmentService();
