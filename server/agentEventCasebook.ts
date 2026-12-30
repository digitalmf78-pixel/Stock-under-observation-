import crypto from 'node:crypto';
import path from 'node:path';
import { atomicWriteJsonSync, readJsonSafe, withFileLock } from './filePersistence.ts';
import { AGENT_EVENT_TYPES, type AgentEventRecord, type AgentEventType } from './agentEventStore.ts';
import { isAgentEventPriceContext, type AgentEventPriceContext } from './agentPriceContext.ts';

export const AGENT_EVENT_CASEBOOK_PATH = path.join(
  process.cwd(), 'data', 'research', 'agent_event_casebook.json'
);
export const AGENT_EVENT_CASEBOOK_MAX_CASES = 20_000;
export const AGENT_EVENT_CASE_MAX_EVIDENCE = 250;
export const AGENT_EVENT_CORRELATION_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export type AgentEventCaseScopeType = 'SYMBOL' | 'SECTOR' | 'GLOBAL';

export interface AgentMacroClassificationProvenance {
  schemaVersion: 1;
  ruleId: string | null;
  ruleVersion: string;
  basis: 'EXPLICIT_EVENT_STATE_RULE' | 'KEYWORD_FALLBACK' | 'UNAVAILABLE';
  rationale: string;
  impactDirection: 'UNKNOWN';
  exposureMappingStatus: 'UNMAPPED';
}

export interface AgentCaseEvidenceRef {
  eventId: string;
  eventType: AgentEventType;
  source: string;
  eventTimeUtc: string;
  observedAtUtc: string;
  ingestedAtUtc?: string;
  casebookLinkedAtUtc?: string;
  sourceUrl: string | null;
  headline: string | null;
  sourceVerification?: 'OFFICIAL_PRIMARY' | 'INDEPENDENT_CORROBORATED' | 'UNVERIFIED';
  impactDirection?: 'POSITIVE' | 'NEGATIVE' | 'MIXED' | 'UNKNOWN';
  impactDirectionBasis?: 'EXPLICIT_STOCK_NEWS_CLASSIFICATION' | 'OFFICIAL_EXCHANGE_RULE_CLASSIFICATION' | 'UNAVAILABLE';
  impactDirectionReason?: string;
  verificationReason?: string;
  eventCategory?: string | null;
  stale?: boolean;
  unsafeOrMissingSourceUrl?: boolean;
  macroClassificationProvenance?: AgentMacroClassificationProvenance;
  macroFreshnessStatus?: 'FRESH' | 'STALE' | 'UNDATED' | 'FUTURE' | 'UNAVAILABLE';
  companyExposureMappingStatus?: 'UNMAPPED';
  priceContext?: AgentEventPriceContext;
}

export interface AgentEventCaseRecord {
  schemaVersion: 1;
  caseId: string;
  scopeType: AgentEventCaseScopeType;
  scopeKey: string;
  symbols: string[];
  sectors: string[];
  anchorEventId: string;
  evidence: AgentCaseEvidenceRef[];
  firstEventTimeUtc: string;
  lastEventTimeUtc: string;
  lastObservedAtUtc: string;
  updatedAtUtc: string;
  assessmentStatus: 'EVIDENCE_LINKED';
  causalStatus: 'NOT_ESTABLISHED';
}

interface AgentEventCasebookDocument {
  schemaVersion: 1;
  revision: number;
  updatedAtUtc: string;
  cases: AgentEventCaseRecord[];
}

export interface AgentEventCasebookOptions {
  casebookPath?: string;
  now?: () => Date;
  maxCases?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isIsoUtc(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)) return false;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return false;
  const canonical = new Date(parsed).toISOString();
  const normalized = value.replace(/\.(\d{1,3})Z$/, (_m, f: string) => '.' + f.padEnd(3, '0') + 'Z');
  return canonical === normalized || (!normalized.includes('.') && canonical === normalized.replace(/Z$/, '.000Z'));
}

function isMacroClassificationProvenance(value: unknown): value is AgentMacroClassificationProvenance {
  if (!isRecord(value)) return false;
  return value.schemaVersion === 1 &&
    (value.ruleId === null || (typeof value.ruleId === 'string' && value.ruleId.length <= 100)) &&
    typeof value.ruleVersion === 'string' && value.ruleVersion.length > 0 && value.ruleVersion.length <= 20 &&
    ['EXPLICIT_EVENT_STATE_RULE', 'KEYWORD_FALLBACK', 'UNAVAILABLE'].includes(String(value.basis)) &&
    typeof value.rationale === 'string' && value.rationale.length <= 500 &&
    value.impactDirection === 'UNKNOWN' && value.exposureMappingStatus === 'UNMAPPED';
}

function isEvidenceRef(value: unknown): value is AgentCaseEvidenceRef {
  if (!isRecord(value)) return false;
  return typeof value.eventId === 'string' && value.eventId.length === 64 &&
    typeof value.eventType === 'string' && (AGENT_EVENT_TYPES as readonly string[]).includes(value.eventType) &&
    typeof value.source === 'string' &&
    isIsoUtc(value.eventTimeUtc) && isIsoUtc(value.observedAtUtc) &&
    (value.ingestedAtUtc === undefined || isIsoUtc(value.ingestedAtUtc)) &&
    (value.casebookLinkedAtUtc === undefined || isIsoUtc(value.casebookLinkedAtUtc)) &&
    (value.sourceUrl === null || typeof value.sourceUrl === 'string') &&
    (value.headline === null || typeof value.headline === 'string') &&
    (value.sourceVerification === undefined || ['OFFICIAL_PRIMARY', 'INDEPENDENT_CORROBORATED', 'UNVERIFIED'].includes(String(value.sourceVerification))) &&
    (value.impactDirection === undefined || ['POSITIVE', 'NEGATIVE', 'MIXED', 'UNKNOWN'].includes(String(value.impactDirection))) &&
    (value.impactDirectionBasis === undefined || ['EXPLICIT_STOCK_NEWS_CLASSIFICATION', 'OFFICIAL_EXCHANGE_RULE_CLASSIFICATION', 'UNAVAILABLE'].includes(String(value.impactDirectionBasis))) &&
    (value.impactDirectionReason === undefined || (typeof value.impactDirectionReason === 'string' && value.impactDirectionReason.length <= 500)) &&
    (value.verificationReason === undefined || (typeof value.verificationReason === 'string' && value.verificationReason.length <= 500)) &&
    (value.eventCategory === undefined || value.eventCategory === null || (typeof value.eventCategory === 'string' && value.eventCategory.length <= 100)) &&
    (value.stale === undefined || typeof value.stale === 'boolean') &&
    (value.unsafeOrMissingSourceUrl === undefined || typeof value.unsafeOrMissingSourceUrl === 'boolean') &&
    (value.macroClassificationProvenance === undefined || isMacroClassificationProvenance(value.macroClassificationProvenance)) &&
    (value.macroFreshnessStatus === undefined || ['FRESH', 'STALE', 'UNDATED', 'FUTURE', 'UNAVAILABLE'].includes(String(value.macroFreshnessStatus))) &&
    (value.companyExposureMappingStatus === undefined || value.companyExposureMappingStatus === 'UNMAPPED') &&
    (value.priceContext === undefined || isAgentEventPriceContext(value.priceContext));
}

function isCaseRecord(value: unknown): value is AgentEventCaseRecord {
  if (!isRecord(value)) return false;
  return value.schemaVersion === 1 &&
    typeof value.caseId === 'string' && value.caseId.length === 64 &&
    ['SYMBOL', 'SECTOR', 'GLOBAL'].includes(String(value.scopeType)) &&
    typeof value.scopeKey === 'string' && value.scopeKey.length > 0 &&
    Array.isArray(value.symbols) && value.symbols.every((s) => typeof s === 'string') &&
    Array.isArray(value.sectors) && value.sectors.every((s) => typeof s === 'string') &&
    typeof value.anchorEventId === 'string' && value.anchorEventId.length === 64 &&
    Array.isArray(value.evidence) && value.evidence.length > 0 &&
    value.evidence.length <= AGENT_EVENT_CASE_MAX_EVIDENCE && value.evidence.every(isEvidenceRef) &&
    value.caseId === caseIdFor(
      value.scopeType as AgentEventCaseScopeType,
      value.scopeKey as string,
      value.anchorEventId as string
    ) &&
    value.evidence.filter((ref) => ref.eventId === value.anchorEventId).length === 1 &&
    new Set(value.evidence.map((ref) => ref.eventId)).size === value.evidence.length &&
    (value.scopeType === 'SYMBOL'
      ? /^[A-Z0-9&.-]{1,30}$/.test(value.scopeKey as string) && value.symbols.includes(value.scopeKey as string)
      : value.scopeType === 'SECTOR'
        ? value.scopeKey === (value.scopeKey as string).trim().toUpperCase() && value.sectors.includes(value.scopeKey as string)
        : value.scopeKey === 'GLOBAL' && value.symbols.length === 0 && value.sectors.length === 0) &&
    isIsoUtc(value.firstEventTimeUtc) && isIsoUtc(value.lastEventTimeUtc) &&
    isIsoUtc(value.lastObservedAtUtc) && isIsoUtc(value.updatedAtUtc) &&
    value.assessmentStatus === 'EVIDENCE_LINKED' &&
    value.causalStatus === 'NOT_ESTABLISHED';
}

function isCasebookDocument(value: unknown): value is AgentEventCasebookDocument {
  if (!isRecord(value)) return false;
  return value.schemaVersion === 1 &&
    Number.isInteger(value.revision) && Number(value.revision) >= 0 &&
    isIsoUtc(value.updatedAtUtc) &&
    Array.isArray(value.cases) && value.cases.length <= AGENT_EVENT_CASEBOOK_MAX_CASES &&
    value.cases.every(isCaseRecord) &&
    new Set(value.cases.map((item) => item.caseId)).size === value.cases.length;
}

function headlineOf(event: AgentEventRecord): string | null {
  const raw = event.payload.headline;
  if (typeof raw !== 'string') return null;
  const normalized = raw.replace(/\s+/g, ' ').trim();
  return normalized ? normalized.slice(0, 300) : null;
}

function scopeKeys(event: AgentEventRecord): Array<{ type: AgentEventCaseScopeType; key: string }> {
  const scopes: Array<{ type: AgentEventCaseScopeType; key: string }> = [];
  for (const symbol of event.symbols) scopes.push({ type: 'SYMBOL', key: symbol.toUpperCase() });
  for (const sector of event.sectors) scopes.push({ type: 'SECTOR', key: sector.trim().toUpperCase() });
  if (scopes.length === 0) scopes.push({ type: 'GLOBAL', key: 'GLOBAL' });
  return scopes;
}

function caseIdFor(scopeType: AgentEventCaseScopeType, scopeKey: string, eventId: string): string {
  return crypto.createHash('sha256').update(scopeType + ':' + scopeKey + ':' + eventId).digest('hex');
}

function toEvidence(event: AgentEventRecord, casebookLinkedAtUtc: string): AgentCaseEvidenceRef {
  return {
    eventId: event.eventId,
    eventType: event.eventType,
    source: event.source,
    eventTimeUtc: event.eventTimeUtc,
    observedAtUtc: event.observedAtUtc,
    ingestedAtUtc: event.ingestedAtUtc,
    casebookLinkedAtUtc,
    sourceUrl: event.sourceUrl,
    headline: headlineOf(event),
    sourceVerification: ['OFFICIAL_PRIMARY', 'INDEPENDENT_CORROBORATED', 'UNVERIFIED'].includes(String(event.payload.sourceVerification))
      ? event.payload.sourceVerification as AgentCaseEvidenceRef['sourceVerification'] : 'UNVERIFIED',
    impactDirection: ['POSITIVE', 'NEGATIVE', 'MIXED', 'UNKNOWN'].includes(String(event.payload.impactDirection))
      ? event.payload.impactDirection as AgentCaseEvidenceRef['impactDirection'] : 'UNKNOWN',
    impactDirectionBasis: ['EXPLICIT_STOCK_NEWS_CLASSIFICATION', 'OFFICIAL_EXCHANGE_RULE_CLASSIFICATION', 'UNAVAILABLE'].includes(String(event.payload.impactDirectionBasis))
      ? event.payload.impactDirectionBasis as AgentCaseEvidenceRef['impactDirectionBasis'] : 'UNAVAILABLE',
    impactDirectionReason: typeof event.payload.impactDirectionReason === 'string'
      ? event.payload.impactDirectionReason.slice(0, 500) : 'Legacy event has no impact-direction classification rationale.',
    verificationReason: typeof event.payload.verificationReason === 'string' ? event.payload.verificationReason.slice(0, 500) : 'Legacy event has no source-verification rationale.',
    eventCategory: typeof event.payload.category === 'string' ? event.payload.category
      : typeof event.payload.announcementTag === 'string' ? event.payload.announcementTag
        : typeof event.payload.kind === 'string' ? event.payload.kind : null,
    stale: event.payload.stale === true,
    unsafeOrMissingSourceUrl: event.payload.unsafeOrMissingSourceUrl === true,
    ...(isMacroClassificationProvenance(event.payload.classificationProvenance)
      ? { macroClassificationProvenance: event.payload.classificationProvenance } : {}),
    ...(typeof event.payload.freshnessStatus === 'string' && ['FRESH', 'STALE', 'UNDATED', 'FUTURE', 'UNAVAILABLE'].includes(event.payload.freshnessStatus)
      ? { macroFreshnessStatus: event.payload.freshnessStatus as AgentCaseEvidenceRef['macroFreshnessStatus'] } : {}),
    ...(event.source === 'MACRO_NEWS' ? { companyExposureMappingStatus: 'UNMAPPED' as const } : {}),
  };
}

function createEmptyDocument(nowUtc: string): AgentEventCasebookDocument {
  return { schemaVersion: 1, revision: 0, updatedAtUtc: nowUtc, cases: [] };
}

export function createAgentEventCasebook(options: AgentEventCasebookOptions = {}) {
  const casebookPath = options.casebookPath ?? AGENT_EVENT_CASEBOOK_PATH;
  const now = options.now ?? (() => new Date());
  const maxCases = options.maxCases ?? AGENT_EVENT_CASEBOOK_MAX_CASES;
  if (!Number.isInteger(maxCases) || maxCases < 1 || maxCases > AGENT_EVENT_CASEBOOK_MAX_CASES) {
    throw new Error('Invalid agent event casebook capacity');
  }

  function readDocument(): AgentEventCasebookDocument {
    return readJsonSafe(casebookPath, createEmptyDocument(now().toISOString()), {
      validate: isCasebookDocument,
      throwOnCorruptWithoutBackup: true,
    });
  }

  return {
    async upsertEvent(event: AgentEventRecord): Promise<{ createdCases: number; linkedCases: number; revision: number }> {
      if (!event || typeof event.eventId !== 'string' || event.eventId.length !== 64) {
        throw new Error('Invalid event supplied to casebook');
      }
      const observedNowUtc = now().toISOString();
      return withFileLock(casebookPath, () => {
        const document = readDocument();
        const priorCasebookLinkTime = document.cases
          .flatMap((item) => item.evidence)
          .find((ref) => ref.eventId === event.eventId)?.casebookLinkedAtUtc;
        const casebookLinkedAtUtc = priorCasebookLinkTime ?? observedNowUtc;
        const evidence = toEvidence(event, casebookLinkedAtUtc);
        let createdCases = 0;
        let linkedCases = 0;
        let changed = false;

        for (const scope of scopeKeys(event)) {
          const eventTimeMs = Date.parse(event.eventTimeUtc);
          const nearby = document.cases.filter((item) =>
            item.scopeType === scope.type && item.scopeKey === scope.key &&
            item.evidence.some((ref) =>
              ref.eventId === item.anchorEventId &&
              Math.abs(Date.parse(ref.eventTimeUtc) - eventTimeMs) <= AGENT_EVENT_CORRELATION_WINDOW_MS
            )
          );

          const newCaseId = caseIdFor(scope.type, scope.key, event.eventId);
          let current = document.cases.find((item) => item.caseId === newCaseId);
          if (!current) {
            if (document.cases.length >= maxCases) {
              throw new Error('Agent event casebook is full; refusing to discard evidence links');
            }
            current = {
              schemaVersion: 1,
              caseId: newCaseId,
              scopeType: scope.type,
              scopeKey: scope.key,
              symbols: scope.type === 'SYMBOL' ? [scope.key] : [...event.symbols],
              sectors: scope.type === 'SECTOR' ? [scope.key] : [...event.sectors],
              anchorEventId: event.eventId,
              evidence: [],
              firstEventTimeUtc: event.eventTimeUtc,
              lastEventTimeUtc: event.eventTimeUtc,
              lastObservedAtUtc: event.observedAtUtc,
              updatedAtUtc: observedNowUtc,
              assessmentStatus: 'EVIDENCE_LINKED',
              causalStatus: 'NOT_ESTABLISHED',
            };
            document.cases.push(current);
            createdCases += 1;
            changed = true;
          }

          const affected = [...nearby, current].filter((item, index, all) =>
            all.findIndex((candidate) => candidate.caseId === item.caseId) === index
          );
          for (const item of affected) {
            const prior = JSON.stringify(item.evidence);
            const anchorRef = item.evidence.find((ref) => ref.eventId === item.anchorEventId);
            const anchorTimeMs = Date.parse(anchorRef?.eventTimeUtc ?? event.eventTimeUtc);
            const nearbyAnchors = item.caseId === current.caseId
              ? nearby.map((candidate) => candidate.evidence.find((ref) => ref.eventId === candidate.anchorEventId))
                .filter((ref): ref is AgentCaseEvidenceRef => Boolean(ref))
              : [];
            const relatedRefs = [...item.evidence, ...nearbyAnchors, evidence]
              .filter((ref) => Math.abs(Date.parse(ref.eventTimeUtc) - anchorTimeMs) <= AGENT_EVENT_CORRELATION_WINDOW_MS)
              .filter((ref, index, all) => all.findIndex((candidate) => candidate.eventId === ref.eventId) === index)
              .sort((a, b) => a.eventTimeUtc.localeCompare(b.eventTimeUtc) || a.eventId.localeCompare(b.eventId));
            if (relatedRefs.length > AGENT_EVENT_CASE_MAX_EVIDENCE) {
              throw new Error('Correlated evidence exceeds the per-case evidence limit');
            }
            item.evidence = relatedRefs.map((ref) => ({ ...ref }));
            const times = item.evidence.map((ref) => Date.parse(ref.eventTimeUtc));
            item.firstEventTimeUtc = new Date(Math.min(...times)).toISOString();
            item.lastEventTimeUtc = new Date(Math.max(...times)).toISOString();
            item.lastObservedAtUtc = item.evidence.reduce(
              (latest, ref) => ref.observedAtUtc > latest ? ref.observedAtUtc : latest,
              item.evidence[0]?.observedAtUtc ?? event.observedAtUtc
            );
            item.updatedAtUtc = observedNowUtc;
            const evidenceChanged = prior !== JSON.stringify(item.evidence);
            if (evidenceChanged) {
              changed = true;
              if (item.caseId !== current.caseId) linkedCases += 1;
            }
          }
        }

        if (changed) {
          document.revision += 1;
          document.updatedAtUtc = observedNowUtc;
          atomicWriteJsonSync(casebookPath, document, {
            pretty: true,
            preserveBackup: true,
            validate: isCasebookDocument,
          });
        }
        return { createdCases, linkedCases, revision: document.revision };
      });
    },

    async listSymbolEvidence(
      symbolInput: string,
      options: { eventCutoffUtc: string; observedCutoffUtc: string; sinceEventUtc: string; limit?: number }
    ): Promise<AgentCaseEvidenceRef[]> {
      const symbol = symbolInput.trim().toUpperCase();
      const { eventCutoffUtc, observedCutoffUtc, sinceEventUtc } = options;
      const limit = options.limit ?? 50;
      if (!/^[A-Z0-9&.-]{1,30}$/.test(symbol) ||
          !isIsoUtc(eventCutoffUtc) || !isIsoUtc(observedCutoffUtc) || !isIsoUtc(sinceEventUtc) ||
          Date.parse(sinceEventUtc) > Date.parse(eventCutoffUtc) ||
          !Number.isInteger(limit) || limit < 1 || limit > 50) {
        throw new Error('Invalid point-in-time symbol evidence query');
      }
      return withFileLock(casebookPath, () => {
        const document = readDocument();
        const unique = new Map<string, AgentCaseEvidenceRef>();
        for (const item of document.cases) {
          if (item.scopeType !== 'SYMBOL' || item.scopeKey !== symbol) continue;
          for (const evidence of item.evidence) {
            // Only records with an actual local ingestion timestamp can prove the system knew about them by the forecast issue time.
            // Legacy casebook entries without this field are intentionally excluded from PIT forecast evidence.
            if (!evidence.ingestedAtUtc || !evidence.casebookLinkedAtUtc ||
                Date.parse(evidence.eventTimeUtc) > Date.parse(eventCutoffUtc) ||
                Date.parse(evidence.eventTimeUtc) < Date.parse(sinceEventUtc) ||
                Date.parse(evidence.observedAtUtc) > Date.parse(observedCutoffUtc) ||
                Date.parse(evidence.ingestedAtUtc) > Date.parse(observedCutoffUtc) ||
                Date.parse(evidence.casebookLinkedAtUtc) > Date.parse(observedCutoffUtc)) continue;
            const prior = unique.get(evidence.eventId);
            if (!prior || evidence.observedAtUtc > prior.observedAtUtc) unique.set(evidence.eventId, structuredClone(evidence));
          }
        }
        return [...unique.values()]
          .sort((a, b) => b.eventTimeUtc.localeCompare(a.eventTimeUtc) || a.eventId.localeCompare(b.eventId))
          .slice(0, limit);
      });
    },

    async getStats(): Promise<{ revision: number; totalCases: number; evidenceLinks: number; scopes: number }> {
      return withFileLock(casebookPath, () => {
        const document = readDocument();
        const scopes = new Set(document.cases.map((item) => item.scopeType + ':' + item.scopeKey));
        return {
          revision: document.revision,
          totalCases: document.cases.length,
          evidenceLinks: document.cases.reduce((sum, item) => sum + item.evidence.length, 0),
          scopes: scopes.size,
        };
      });
    },

    async attachPriceContext(
      caseId: string,
      eventId: string,
      context: AgentEventPriceContext,
      correction?: { validatedEodDate: string; reason: 'FUTURE_AS_OF_DATE_CORRECTION' }
    ): Promise<boolean> {
      if (!caseId || !eventId || !isAgentEventPriceContext(context) || context.eventId !== eventId) {
        throw new Error('Invalid price context attachment');
      }
      return withFileLock(casebookPath, () => {
        const document = readDocument();
        const target = document.cases.find((item) => item.caseId === caseId);
        if (!target || target.scopeType !== 'SYMBOL' || target.scopeKey !== context.symbol) return false;
        const evidence = target.evidence.find((item) => item.eventId === eventId);
        if (!evidence) return false;
        const previous = evidence.priceContext;
        if (previous?.asOfSessionDate &&
            (!context.asOfSessionDate || context.asOfSessionDate < previous.asOfSessionDate)) {
          const provenFutureDateCorrection = Boolean(
            correction?.reason === 'FUTURE_AS_OF_DATE_CORRECTION' &&
            correction.validatedEodDate === context.asOfSessionDate &&
            /^\d{4}-\d{2}-\d{2}$/.test(correction.validatedEodDate) &&
            correction.validatedEodDate < previous.asOfSessionDate
          );
          if (!provenFutureDateCorrection) return false;
        }
        if (context.sourceEventTimeUtc !== evidence.eventTimeUtc) return false;
        if (previous && JSON.stringify(previous) === JSON.stringify(context)) return false;
        evidence.priceContext = structuredClone(context);
        target.updatedAtUtc = now().toISOString();
        document.revision += 1;
        document.updatedAtUtc = target.updatedAtUtc;
        atomicWriteJsonSync(casebookPath, document, {
          pretty: true,
          preserveBackup: true,
          validate: isCasebookDocument,
        });
        return true;
      });
    },

    async listCases(
      limit = 100,
      offset = 0,
      order: 'newest' | 'oldest' = 'newest'
    ): Promise<AgentEventCaseRecord[]> {
      if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new Error('Case list limit must be between 1 and 1000');
      if (!Number.isInteger(offset) || offset < 0 || offset > AGENT_EVENT_CASEBOOK_MAX_CASES) throw new Error('Case list offset is invalid');
      if (order !== 'newest' && order !== 'oldest') throw new Error('Case list order is invalid');
      return withFileLock(casebookPath, () => {
        const cases = readDocument().cases;
        const ordered = order === 'oldest' ? cases : [...cases].reverse();
        return ordered.slice(offset, offset + limit).map((item) => structuredClone(item));
      });
    },
  };
}

export const agentEventCasebook = createAgentEventCasebook();
