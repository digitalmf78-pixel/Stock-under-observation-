import type { NewsClassificationLabel } from '../src/types/trading.ts';

export type AgentEventImpactDirection = 'POSITIVE' | 'NEGATIVE' | 'MIXED' | 'UNKNOWN';

export interface AgentEventImpactDirectionResult {
  impactDirection: AgentEventImpactDirection;
  basis: 'EXPLICIT_STOCK_NEWS_CLASSIFICATION' | 'UNAVAILABLE';
  reason: string;
}

/**
 * Converts only an explicit stock-news classification into event-impact direction.
 * Provider sentiment, macro sentiment, headlines, and sector polarity are deliberately
 * not accepted here because they do not establish impact on one named company.
 */
export function resolveAgentEventImpactDirection(input: {
  classification?: NewsClassificationLabel | null;
  negatedRiskCleared?: boolean;
}): AgentEventImpactDirectionResult {
  const classification = input.classification;
  if (classification === 'POSITIVE' || classification === 'NEGATIVE' || classification === 'MIXED') {
    if (classification === 'NEGATIVE' && input.negatedRiskCleared === true) {
      return {
        impactDirection: 'UNKNOWN',
        basis: 'UNAVAILABLE',
        reason: 'Negative classification was explicitly marked as a negated/cleared risk; direction is not assigned.',
      };
    }
    return {
      impactDirection: classification,
      basis: 'EXPLICIT_STOCK_NEWS_CLASSIFICATION',
      reason: 'Direction is copied from the source adapter explicit stock-news classification; it is not inferred from provider sentiment or headline text.',
    };
  }
  return {
    impactDirection: 'UNKNOWN',
    basis: 'UNAVAILABLE',
    reason: classification === 'NEUTRAL'
      ? 'Neutral classification does not establish a positive or negative company-impact direction.'
      : 'No supported explicit stock-news impact classification is available.',
  };
}
