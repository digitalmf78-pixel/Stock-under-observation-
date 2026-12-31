import type { NewsClassificationLabel } from '../src/types/trading.ts';

export type AgentEventImpactDirection = 'POSITIVE' | 'NEGATIVE' | 'MIXED' | 'UNKNOWN';

export interface AgentEventImpactDirectionResult {
  impactDirection: AgentEventImpactDirection;
  basis: 'EXPLICIT_STOCK_NEWS_CLASSIFICATION' | 'OFFICIAL_EXCHANGE_RULE_CLASSIFICATION' | 'UNAVAILABLE';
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
  sourceVerification?: 'OFFICIAL_PRIMARY' | 'INDEPENDENT_CORROBORATED' | 'UNVERIFIED';
}): AgentEventImpactDirectionResult {
  if (input.sourceVerification !== 'OFFICIAL_PRIMARY' && input.sourceVerification !== 'INDEPENDENT_CORROBORATED') {
    return {
      impactDirection: 'UNKNOWN',
      basis: 'UNAVAILABLE',
      reason: 'Unverified stock-news source cannot establish an authoritative company-impact direction.',
    };
  }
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
      reason: 'Direction is copied from the verified source adapter explicit stock-news classification; it is not inferred from provider sentiment or headline text.',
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


export type AgentAnnouncementImpactDirectionBasis =
  | 'OFFICIAL_EXCHANGE_RULE_CLASSIFICATION'
  | 'UNAVAILABLE';

/**
 * Converts only the local rule-classifier's narrow, company-specific official
 * exchange announcement outcomes into direction. Unverified fallback feeds,
 * bulk/block rows, neutral categories, and ambiguous corporate categories stay UNKNOWN.
 */
export function resolveAgentAnnouncementImpactDirection(input: {
  sourceVerification: 'OFFICIAL_PRIMARY' | 'INDEPENDENT_CORROBORATED' | 'UNVERIFIED';
  classificationBasis?: 'LOCAL_CORPORATE_ANNOUNCEMENT_RULES' | 'UNAVAILABLE';
  category: import('../src/types/trading.ts').AnnouncementMaterialCategory;
  sentiment: 'POSITIVE' | 'NEGATIVE' | 'NEUTRAL';
}): AgentEventImpactDirectionResult {
  if (input.sourceVerification !== 'OFFICIAL_PRIMARY') {
    return {
      impactDirection: 'UNKNOWN',
      basis: 'UNAVAILABLE',
      reason: 'Announcement direction requires independently verified official NSE/BSE filing provenance.',
    };
  }
  if (input.classificationBasis !== 'LOCAL_CORPORATE_ANNOUNCEMENT_RULES') {
    return {
      impactDirection: 'UNKNOWN',
      basis: 'UNAVAILABLE',
      reason: 'Announcement has no recorded local corporate-announcement rule-classifier provenance.',
    };
  }

  if (input.category === 'ORDER_WIN' && input.sentiment === 'POSITIVE') {
    return {
      impactDirection: 'POSITIVE',
      basis: 'OFFICIAL_EXCHANGE_RULE_CLASSIFICATION',
      reason: 'Verified official exchange filing classified as ORDER_WIN with positive local rule-classifier polarity.',
    };
  }
  if (input.category === 'RISK_ALERT' && input.sentiment === 'NEGATIVE') {
    return {
      impactDirection: 'NEGATIVE',
      basis: 'OFFICIAL_EXCHANGE_RULE_CLASSIFICATION',
      reason: 'Verified official exchange filing classified as RISK_ALERT with negative local rule-classifier polarity.',
    };
  }
  if (input.category === 'REGULATORY_FDA' &&
      (input.sentiment === 'POSITIVE' || input.sentiment === 'NEGATIVE')) {
    return {
      impactDirection: input.sentiment,
      basis: 'OFFICIAL_EXCHANGE_RULE_CLASSIFICATION',
      reason: `Verified official exchange filing classified as REGULATORY_FDA with ${input.sentiment.toLowerCase()} local rule-classifier polarity.`,
    };
  }

  return {
    impactDirection: 'UNKNOWN',
    basis: 'UNAVAILABLE',
    reason: 'This announcement category/polarity combination is not covered by the conservative event-specific direction contract.',
  };
}
