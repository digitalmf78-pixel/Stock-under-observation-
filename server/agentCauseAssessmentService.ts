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
    sourceVerification: 'UNVERIFIED',
    impactDirection: 'UNKNOWN',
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
          const relatedEvidence = item.evidence
            .filter((candidate) => candidate.eventId !== evidence.eventId)
            .map(toEvidence);
          assessments.push(assessAgentEventCause({
            caseId: item.caseId,
            scopeType: item.scopeType,
            symbol: item.scopeKey,
            primaryEvent: toEvidence(evidence),
            relatedEvidence,
            priceContext: evidence.priceContext,
          }));
        }
      }

      return assessments.slice(0, 500);
    },
  };
}

export const agentCauseAssessmentService = createAgentCauseAssessmentService();
