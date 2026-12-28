export type AgentImpactDirection = 'POSITIVE' | 'NEGATIVE' | 'MIXED' | 'UNKNOWN';
export type AgentImpactSourceVerification = 'OFFICIAL_PRIMARY' | 'INDEPENDENT_CORROBORATED' | 'UNVERIFIED';

export type AgentImpactFactType =
  | 'ORDER_WON'
  | 'ORDER_CANCELLED'
  | 'PROFIT_GUIDANCE_RAISED'
  | 'PROFIT_GUIDANCE_CUT'
  | 'REGULATORY_APPROVAL_GRANTED'
  | 'REGULATORY_RESTRICTION_IMPOSED'
  | 'DEBT_DEFAULT_CONFIRMED'
  | 'FRAUD_OR_MISCONDUCT_CONFIRMED'
  | 'DIVIDEND_INCREASE_CONFIRMED'
  | 'DIVIDEND_CUT_CONFIRMED'
  | 'PRODUCTION_HALTED'
  | 'PRODUCTION_RESUMED';

export interface AgentImpactFact {
  factId: string;
  eventId: string;
  factType: AgentImpactFactType;
  sourceUrl: string;
  sourceVerification: AgentImpactSourceVerification;
  eventTimeUtc: string;
  observedAtUtc: string;
  statement: string;
}

export interface AgentImpactDirectionInput {
  eventId: string;
  eventTimeUtc: string;
  observedAtUtc: string;
  asOfUtc: string;
  sourceUrl: string | null;
  sourceVerification: AgentImpactSourceVerification;
  facts: ReadonlyArray<AgentImpactFact>;
}

export interface AgentImpactDirectionResult {
  schemaVersion: 1;
  direction: AgentImpactDirection;
  status: 'CLASSIFIED' | 'UNKNOWN';
  basis: 'VERIFIED_STRUCTURED_FACTS' | 'NONE';
  factCount: number;
  rejectedFactCount: number;
  evidenceFactIds: string[];
  sourceDomains: string[];
  reasons: string[];
  limitations: string[];
}

const FACT_POLARITY: Readonly<Record<AgentImpactFactType, 'POSITIVE' | 'NEGATIVE'>> = {
  ORDER_WON: 'POSITIVE',
  ORDER_CANCELLED: 'NEGATIVE',
  PROFIT_GUIDANCE_RAISED: 'POSITIVE',
  PROFIT_GUIDANCE_CUT: 'NEGATIVE',
  REGULATORY_APPROVAL_GRANTED: 'POSITIVE',
  REGULATORY_RESTRICTION_IMPOSED: 'NEGATIVE',
  DEBT_DEFAULT_CONFIRMED: 'NEGATIVE',
  FRAUD_OR_MISCONDUCT_CONFIRMED: 'NEGATIVE',
  DIVIDEND_INCREASE_CONFIRMED: 'POSITIVE',
  DIVIDEND_CUT_CONFIRMED: 'NEGATIVE',
  PRODUCTION_HALTED: 'NEGATIVE',
  PRODUCTION_RESUMED: 'POSITIVE',
};

const FACT_TYPES = new Set(Object.keys(FACT_POLARITY));
const SOURCE_VERIFICATIONS = new Set<AgentImpactSourceVerification>([
  'OFFICIAL_PRIMARY', 'INDEPENDENT_CORROBORATED', 'UNVERIFIED',
]);
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

function validUtc(value: unknown): value is string {
  if (typeof value !== 'string' || !ISO_UTC.test(value)) return false;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return false;
  const canonical = new Date(ms).toISOString();
  const normalized = value.replace(/\.(\d{1,3})Z$/, (_m, f: string) => '.' + f.padEnd(3, '0') + 'Z');
  return canonical === normalized || (!normalized.includes('.') && canonical === normalized.replace(/Z$/, '.000Z'));
}

function safeHttpsUrl(value: unknown): URL | null {
  if (typeof value !== 'string' || value.length > 2_048) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
    return url;
  } catch {
    return null;
  }
}

function unknownResult(rejectedFactCount: number, reasons: string[] = []): AgentImpactDirectionResult {
  return {
    schemaVersion: 1,
    direction: 'UNKNOWN',
    status: 'UNKNOWN',
    basis: 'NONE',
    factCount: 0,
    rejectedFactCount,
    evidenceFactIds: [],
    sourceDomains: [],
    reasons: reasons.length ? reasons : ['No admissible structured impact facts were supplied.'],
    limitations: [
      'Headlines, sentiment labels, keyword matches, and sector-level macro sentiment are not impact facts.',
      'This direction describes the documented event fact, not the stock-price reaction or a causal conclusion.',
    ],
  };
}

/**
 * Derives a conservative event direction only from typed, timestamp-aligned facts.
 * It deliberately does not read headlines, sentiment, model-generated confidence,
 * price returns, or sector sentiment.
 */
export function resolveAgentImpactDirection(
  input: AgentImpactDirectionInput
): AgentImpactDirectionResult {
  if (!input || typeof input !== 'object' ||
      typeof input.eventId !== 'string' || !/^[a-f0-9]{64}$/.test(input.eventId) ||
      !validUtc(input.eventTimeUtc) || !validUtc(input.observedAtUtc) ||
      !validUtc(input.asOfUtc) || Date.parse(input.eventTimeUtc) > Date.parse(input.asOfUtc) ||
      Date.parse(input.observedAtUtc) < Date.parse(input.eventTimeUtc) ||
      Date.parse(input.observedAtUtc) > Date.parse(input.asOfUtc) ||
      !SOURCE_VERIFICATIONS.has(input.sourceVerification) ||
      !Array.isArray(input.facts) || input.facts.length > 20) {
    return unknownResult(Array.isArray(input?.facts) ? input.facts.length : 0, [
      'Impact-direction input failed schema, timestamp, or capacity validation.',
    ]);
  }

  if (input.sourceVerification === 'UNVERIFIED') {
    return unknownResult(input.facts.length, [
      'The event source is unverified; source text cannot establish an event-impact direction.',
    ]);
  }

  const primaryUrl = safeHttpsUrl(input.sourceUrl);
  const accepted: AgentImpactFact[] = [];
  const domains = new Set<string>();
  const seenIds = new Set<string>();
  let rejected = 0;

  for (const fact of input.facts) {
    if (!fact || typeof fact !== 'object' ||
        typeof fact.factId !== 'string' || !/^[A-Za-z0-9._:-]{1,120}$/.test(fact.factId) ||
        seenIds.has(fact.factId) ||
        fact.eventId !== input.eventId ||
        !FACT_TYPES.has(fact.factType) ||
        !validUtc(fact.eventTimeUtc) || fact.eventTimeUtc !== input.eventTimeUtc ||
        !validUtc(fact.observedAtUtc) || Date.parse(fact.observedAtUtc) < Date.parse(fact.eventTimeUtc) ||
        Date.parse(fact.observedAtUtc) > Date.parse(input.asOfUtc) ||
        typeof fact.statement !== 'string' || fact.statement.trim().length < 8 || fact.statement.length > 500 ||
        !SOURCE_VERIFICATIONS.has(fact.sourceVerification)) {
      rejected += 1;
      continue;
    }
    const factUrl = safeHttpsUrl(fact.sourceUrl);
    if (!factUrl) {
      rejected += 1;
      continue;
    }
    if (input.sourceVerification === 'OFFICIAL_PRIMARY') {
      if (fact.sourceVerification !== 'OFFICIAL_PRIMARY' || !primaryUrl ||
          factUrl.toString() !== primaryUrl.toString()) {
        rejected += 1;
        continue;
      }
    } else if (fact.sourceVerification !== 'INDEPENDENT_CORROBORATED') {
      rejected += 1;
      continue;
    }
    seenIds.add(fact.factId);
    accepted.push(fact);
    domains.add(factUrl.hostname.toLowerCase());
  }

  if (input.sourceVerification === 'INDEPENDENT_CORROBORATED' && domains.size < 2) {
    return unknownResult(rejected + accepted.length, [
      'Independent corroboration requires admissible fact evidence from at least two distinct HTTPS source domains.',
    ]);
  }
  if (accepted.length === 0) {
    return unknownResult(rejected, [
      'No structured fact passed event identity, timestamp, source-verification, and URL checks.',
    ]);
  }

  const polarities = new Set(accepted.map((fact) => FACT_POLARITY[fact.factType]));
  const direction: AgentImpactDirection = polarities.size > 1
    ? 'MIXED'
    : polarities.has('POSITIVE') ? 'POSITIVE' : 'NEGATIVE';

  return {
    schemaVersion: 1,
    direction,
    status: 'CLASSIFIED',
    basis: 'VERIFIED_STRUCTURED_FACTS',
    factCount: accepted.length,
    rejectedFactCount: rejected,
    evidenceFactIds: accepted.map((fact) => fact.factId),
    sourceDomains: [...domains].sort(),
    reasons: [
      direction === 'MIXED'
        ? 'Admissible source-backed facts contain both positive and negative event effects.'
        : direction === 'POSITIVE'
          ? 'All admissible source-backed facts have positive event-effect semantics.'
          : 'All admissible source-backed facts have negative event-effect semantics.',
    ],
    limitations: [
      'Direction is derived from documented event facts, not from headline wording, sentiment, price movement, or a model probability.',
      'A positive/negative event fact does not establish net valuation impact, materiality, whether the event is priced in, or causation.',
      'The classification must remain UNKNOWN when source verification or event-time alignment is incomplete.',
    ],
  };
}
