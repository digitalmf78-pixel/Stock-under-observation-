import crypto from 'node:crypto';
import type { AgentEventCaseScopeType } from './agentEventCasebook.ts';
import { isAgentEventPriceContext, type AgentEventPriceContext } from './agentPriceContext.ts';
import { AGENT_EVENT_TYPES, type AgentEventType } from './agentEventStore.ts';

export type AgentCauseImpactDirection = 'POSITIVE' | 'NEGATIVE' | 'MIXED' | 'UNKNOWN';
export type AgentCauseSourceVerification = 'OFFICIAL_PRIMARY' | 'INDEPENDENT_CORROBORATED' | 'UNVERIFIED';
export type AgentCauseControlKind =
  | 'MARKET_MOVE'
  | 'SECTOR_MOVE'
  | 'CORPORATE_ACTION'
  | 'COMPETING_NEWS'
  | 'DATA_QUALITY';

export interface AgentCauseEventEvidence {
  eventId: string;
  eventTimeUtc: string;
  eventType: AgentEventType;
  source: string;
  headline: string | null;
  sourceVerification: AgentCauseSourceVerification;
  impactDirection: AgentCauseImpactDirection;
}

export interface AgentCauseControlEvidence {
  kind: AgentCauseControlKind;
  description: string;
  sourceEventIds: string[];
}

export interface AgentCauseAttributionInput {
  caseId: string;
  scopeType: AgentEventCaseScopeType;
  symbol: string;
  primaryEvent: AgentCauseEventEvidence;
  relatedEvidence: AgentCauseEventEvidence[];
  priceContext: AgentEventPriceContext;
  controls?: AgentCauseControlEvidence[];
}

export type AgentCauseAssessmentStatus =
  | 'PLAUSIBLE_CONTRIBUTOR'
  | 'CORRELATED_ONLY'
  | 'UNKNOWN_CAUSE';

export interface AgentCauseAttributionAssessment {
  schemaVersion: 1;
  assessmentId: string;
  caseId: string;
  symbol: string;
  primaryEventId: string;
  priceAsOfSessionDate: string | null;
  eventSessionDate: string | null;
  observedReturnPct: number | null;
  assessmentStatus: AgentCauseAssessmentStatus;
  causalStatus: 'NOT_ESTABLISHED';
  timingStatus: 'PRE_SESSION' | 'INTRADAY_UNRESOLVED' | 'AFTER_CLOSE' | 'UNKNOWN';
  directionStatus: 'ALIGNED' | 'CONTRADICTED' | 'NOT_ASSESSABLE';
  supportingEvidence: string[];
  counterEvidence: string[];
  confounders: string[];
  reasons: string[];
  limitations: string[];
}

const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const SYMBOL = /^[A-Z0-9&.-]{1,30}$/;
const EVENT_ID = /^[a-f0-9]{64}$/;
const CONTROL_KINDS: readonly string[] = [
  'MARKET_MOVE', 'SECTOR_MOVE', 'CORPORATE_ACTION', 'COMPETING_NEWS', 'DATA_QUALITY',
];

function isIsoUtc(value: unknown): value is string {
  if (typeof value !== 'string' || !ISO_UTC.test(value)) return false;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return false;
  const canonical = new Date(ms).toISOString();
  const normalized = value.replace(/\.(\d{1,3})Z$/, (_m, f: string) => '.' + f.padEnd(3, '0') + 'Z');
  return canonical === normalized || (!normalized.includes('.') && canonical === normalized.replace(/Z$/, '.000Z'));
}

function isEventEvidence(value: unknown): value is AgentCauseEventEvidence {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  return typeof v.eventId === 'string' && EVENT_ID.test(v.eventId) &&
    isIsoUtc(v.eventTimeUtc) &&
    typeof v.eventType === 'string' && (AGENT_EVENT_TYPES as readonly string[]).includes(v.eventType) &&
    typeof v.source === 'string' && /^[A-Z0-9][A-Z0-9._-]{1,63}$/.test(v.source) &&
    (v.headline === null || typeof v.headline === 'string') &&
    ['OFFICIAL_PRIMARY', 'INDEPENDENT_CORROBORATED', 'UNVERIFIED'].includes(String(v.sourceVerification)) &&
    ['POSITIVE', 'NEGATIVE', 'MIXED', 'UNKNOWN'].includes(String(v.impactDirection));
}

function validInput(input: AgentCauseAttributionInput): boolean {
  if (!input || typeof input !== 'object') return false;
  if (!EVENT_ID.test(input.caseId) || input.scopeType !== 'SYMBOL' ||
      typeof input.symbol !== 'string' || !SYMBOL.test(input.symbol) ||
      !isEventEvidence(input.primaryEvent) || !Array.isArray(input.relatedEvidence) ||
      input.relatedEvidence.length > 250 || !input.relatedEvidence.every(isEventEvidence)) return false;
  if (!input.priceContext || input.priceContext.symbol !== input.symbol ||
      input.priceContext.eventId !== input.primaryEvent.eventId ||
      input.priceContext.sourceEventTimeUtc !== input.primaryEvent.eventTimeUtc ||
      input.priceContext.causalStatus !== 'NOT_ESTABLISHED' || !isAgentEventPriceContext(input.priceContext)) return false;
  const local = new Date(Date.parse(input.primaryEvent.eventTimeUtc) + 330 * 60_000);
  const expectedDate = local.toISOString().slice(0, 10);
  const expectedTime = String(local.getUTCHours()).padStart(2, '0') + ':' + String(local.getUTCMinutes()).padStart(2, '0');
  if (input.priceContext.eventLocalDate !== expectedDate || input.priceContext.eventLocalTime !== expectedTime) return false;
  const controls = input.controls ?? [];
  return Array.isArray(controls) && controls.length <= 100 &&
    controls.every((item) => Boolean(item) && CONTROL_KINDS.includes(item.kind) &&
      typeof item.description === 'string' && item.description.trim().length > 0 &&
      item.description.length <= 500 && Array.isArray(item.sourceEventIds) &&
      item.sourceEventIds.length <= 100 && item.sourceEventIds.every((id) => typeof id === 'string' && EVENT_ID.test(id)));
}

function uniqueSorted(values: string[]): string[] {
  return [...new Set(values)].sort();
}

/**
 * Conservative deterministic attribution assessment.
 * Daily EOD bars cannot establish intraday ordering or prove causation. This
 * evaluator therefore never emits a confirmed-cause status.
 */
export function assessAgentEventCause(input: AgentCauseAttributionInput): AgentCauseAttributionAssessment {
  const price = input?.priceContext;
  const primary = input?.primaryEvent;
  const fallbackSymbol = typeof input?.symbol === 'string' ? input.symbol : '';
  const assessmentId = crypto.createHash('sha256')
    .update(String(input?.caseId ?? '') + ':' + String(primary?.eventId ?? '') + ':' + String(price?.asOfSessionDate ?? ''))
    .digest('hex');
  const base: AgentCauseAttributionAssessment = {
    schemaVersion: 1,
    assessmentId,
    caseId: typeof input?.caseId === 'string' ? input.caseId : '',
    symbol: fallbackSymbol,
    primaryEventId: typeof primary?.eventId === 'string' ? primary.eventId : '',
    priceAsOfSessionDate: price?.asOfSessionDate ?? null,
    eventSessionDate: price?.eventSessionDate ?? null,
    observedReturnPct: price?.eventSessionReturnPct ?? null,
    assessmentStatus: 'UNKNOWN_CAUSE',
    causalStatus: 'NOT_ESTABLISHED',
    timingStatus: 'UNKNOWN',
    directionStatus: 'NOT_ASSESSABLE',
    supportingEvidence: [],
    counterEvidence: [],
    confounders: [],
    reasons: [],
    limitations: [
      'Daily EOD bars do not reveal intraday event-versus-price ordering.',
      'Temporal association is not proof that the event caused the price move.',
      'No confirmed-cause conclusion is available from this assessment.',
    ],
  };

  if (!validInput(input)) {
    return { ...base, reasons: ['Input failed schema or event-to-price provenance validation.'] };
  }

  const { primaryEvent, priceContext } = input;
  const controls = input.controls ?? [];
  const related = input.relatedEvidence.filter((item) => item.eventId !== primaryEvent.eventId &&
    Math.abs(Date.parse(item.eventTimeUtc) - Date.parse(primaryEvent.eventTimeUtc)) <= 7 * 24 * 60 * 60 * 1000);
  const eventMs = Date.parse(primaryEvent.eventTimeUtc);
  const localMs = eventMs + 330 * 60_000;
  const local = new Date(localMs);
  const localDate = local.toISOString().slice(0, 10);
  const localMinutes = local.getUTCHours() * 60 + local.getUTCMinutes();
  const sameSession = priceContext.alignment === 'SAME_DATE';
  const preSession = sameSession && localDate === priceContext.eventSessionDate && localMinutes <= 9 * 60;
  const afterClose = priceContext.alignment === 'AFTER_CLOSE_NEXT_SESSION';

  const timingStatus: AgentCauseAttributionAssessment['timingStatus'] =
    afterClose ? 'AFTER_CLOSE' : preSession ? 'PRE_SESSION' : sameSession ? 'INTRADAY_UNRESOLVED' : 'UNKNOWN';
  const priceUsable = ['READY', 'PARTIAL'].includes(priceContext.status) &&
    typeof priceContext.eventSessionReturnPct === 'number' &&
    Number.isFinite(priceContext.eventSessionReturnPct);
  const directionFit =
    (primaryEvent.impactDirection === 'POSITIVE' && (priceContext.eventSessionReturnPct ?? 0) > 0) ||
    (primaryEvent.impactDirection === 'NEGATIVE' && (priceContext.eventSessionReturnPct ?? 0) < 0);
  const directionContradicted =
    (primaryEvent.impactDirection === 'POSITIVE' && (priceContext.eventSessionReturnPct ?? 0) < 0) ||
    (primaryEvent.impactDirection === 'NEGATIVE' && (priceContext.eventSessionReturnPct ?? 0) > 0);

  const supportingEvidence = related
    .filter((item) => item.impactDirection === primaryEvent.impactDirection &&
      item.impactDirection !== 'UNKNOWN' && item.source !== primaryEvent.source)
    .map((item) => item.eventId);
  const counterEvidence = related
    .filter((item) => item.impactDirection !== primaryEvent.impactDirection &&
      item.impactDirection !== 'UNKNOWN' && item.impactDirection !== 'MIXED')
    .map((item) => item.eventId);
  const confounders = controls.map((item) => item.description.trim());
  const dataQualityProblems = controls.filter((item) => item.kind === 'DATA_QUALITY');
  const materialConfounders = controls.filter((item) => item.kind !== 'DATA_QUALITY');

  let assessmentStatus: AgentCauseAssessmentStatus = 'CORRELATED_ONLY';
  const reasons: string[] = [];

  if (!priceUsable) {
    assessmentStatus = 'UNKNOWN_CAUSE';
    reasons.push('A usable, validated event-session EOD price reaction is not available.');
  } else if (primaryEvent.impactDirection === 'UNKNOWN' || primaryEvent.impactDirection === 'MIXED') {
    reasons.push('The event impact direction is not sufficiently classified to test directional alignment.');
  } else if (directionContradicted) {
    reasons.push('Observed price reaction moved against the supplied event-impact direction.');
  } else if (!directionFit) {
    reasons.push('Observed price reaction does not establish directional support for the event.');
  } else if (timingStatus === 'INTRADAY_UNRESOLVED' || timingStatus === 'UNKNOWN') {
    reasons.push('The event and same-session price reaction cannot be ordered reliably using daily bars.');
  } else if (primaryEvent.sourceVerification === 'UNVERIFIED') {
    reasons.push('The primary event source is not verified.');
  } else if (counterEvidence.length > 0) {
    reasons.push('Conflicting related evidence prevents elevating this event beyond correlation.');
  } else if (dataQualityProblems.length > 0) {
    assessmentStatus = 'UNKNOWN_CAUSE';
    reasons.push('Data-quality warnings prevent a reliable attribution assessment.');
  } else if (materialConfounders.length > 0) {
    reasons.push('Other market, sector, corporate-action, or competing-news explanations remain present.');
  } else {
    assessmentStatus = 'PLAUSIBLE_CONTRIBUTOR';
    reasons.push('Verified event timing and direction are consistent with the observed EOD reaction; this remains a plausible contribution, not proof of causation.');
  }

  if (counterEvidence.length > 0) reasons.push('Related evidence contains conflicting event-impact assessments.');
  if (supportingEvidence.length > 0) reasons.push('Independent-source related evidence provides corroboration, but not causal proof.');
  if (priceContext.status === 'PARTIAL') reasons.push('The available EOD reaction window is incomplete.');
  if (primaryEvent.sourceVerification === 'INDEPENDENT_CORROBORATED') {
    reasons.push('Primary event is marked as independently corroborated by its source adapter.');
  }

  return {
    ...base,
    assessmentStatus,
    timingStatus,
    directionStatus: !priceUsable || primaryEvent.impactDirection === 'UNKNOWN' || primaryEvent.impactDirection === 'MIXED'
      ? 'NOT_ASSESSABLE'
      : directionFit ? 'ALIGNED' : directionContradicted ? 'CONTRADICTED' : 'NOT_ASSESSABLE',
    supportingEvidence: uniqueSorted(supportingEvidence),
    counterEvidence: uniqueSorted(counterEvidence),
    confounders: uniqueSorted(confounders),
    reasons: uniqueSorted(reasons),
  };
}
