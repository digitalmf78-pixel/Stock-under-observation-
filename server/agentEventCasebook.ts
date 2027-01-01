import crypto from 'node:crypto';
import path from 'node:path';
import { atomicWriteJsonSync, readJsonSafe, withFileLock } from './filePersistence.ts';
import { AGENT_EVENT_TYPES, type AgentEventRecord, type AgentEventType } from './agentEventStore.ts';
import { isAgentEventPriceContext, type AgentEventPriceContext } from './agentPriceContext.ts';
import { nsePipeline } from './nsePipeline.ts';
import { isSqlDatabaseConfigured } from '../src/db/index.ts';
import { listAgentCaseRecords, upsertAgentCaseRecords } from '../src/db/aimiStore.ts';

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
  isFresh?: boolean;
  ageDays?: number;
  unsafeOrMissingSourceUrl?: boolean;
  macroClassificationProvenance?: AgentMacroClassificationProvenance;
  macroFreshnessStatus?: 'FRESH' | 'STALE' | 'UNDATED' | 'FUTURE' | 'UNAVAILABLE';
  companyExposureMappingStatus?: 'UNMAPPED';
  priceContext?: AgentEventPriceContext;
}

export interface AgentSymbolEvidenceQueryResult {
  items: AgentCaseEvidenceRef[];
  totalEligible: number;
  truncated: boolean;
  sourceRetentionTruncated: boolean;
}

export interface AgentEventCasebookStats {
  revision: number;
  totalCases: number;
  evidenceLinks: number;
  scopes: number;
  uniqueScopeEventPairs?: number;
  uniqueEventIds?: number;
  symbolCases?: number;
  symbolEvidenceLinks?: number;
  uniqueSymbolEventPairs?: number;
  staleEvidenceLinks?: number;
  freshEvidenceLinks?: number;
  unverifiedEvidenceLinks?: number;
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
  /** True when SQL/local reconciliation exceeded the evidence retention bound. */
  evidenceTruncated?: boolean;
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

export interface AgentCasebookSqlPort {
  listCases(): Promise<AgentEventCaseRecord[]>;
  upsertCases(records: ReadonlyArray<AgentEventCaseRecord>): Promise<number>;
}

export interface AgentEventCasebookHydrationResult {
  status: 'SQL_HYDRATED' | 'LOCAL_BACKFILLED' | 'IN_SYNC' | 'FALLBACK_LOCAL';
  totalCases: number;
  sqlWritten: number;
  localUpdated: boolean;
  error?: string;
}

export interface AgentEventCasebookOptions {
  casebookPath?: string;
  now?: () => Date;
  maxCases?: number;
  sqlStore?: AgentCasebookSqlPort | null;
}

function safeSqlErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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
    (value.isFresh === undefined || typeof value.isFresh === 'boolean') &&
    (value.ageDays === undefined || (typeof value.ageDays === 'number' && Number.isFinite(value.ageDays))) &&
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
    typeof value.anchorEventId === 'string' &&
    Array.isArray(value.evidence) && value.evidence.length > 0 &&
    value.evidence.length <= AGENT_EVENT_CASE_MAX_EVIDENCE && value.evidence.every(isEvidenceRef) &&
    (value.evidenceTruncated === undefined || typeof value.evidenceTruncated === 'boolean') &&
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
    value.cases.every(isCaseRecord);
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

function resolveEvidenceStale(event: AgentEventRecord): boolean {
  if (typeof event.payload.stale === 'boolean') return event.payload.stale;
  if (typeof event.payload.isFresh === 'boolean') return !event.payload.isFresh;
  if (typeof event.payload.ageDays === 'number' && Number.isFinite(event.payload.ageDays)) {
    return event.payload.ageDays < 0 || event.payload.ageDays > 7;
  }
  if (event.source === 'STOCK_NEWS') {
    const ageMs = Date.parse(event.observedAtUtc) - Date.parse(event.eventTimeUtc);
    return !Number.isFinite(ageMs) || ageMs < 0 || ageMs > AGENT_EVENT_CORRELATION_WINDOW_MS;
  }
  return false;
}

function toEvidence(event: AgentEventRecord, casebookLinkedAtUtc: string): AgentCaseEvidenceRef {
  const isFresh = typeof event.payload.isFresh === 'boolean' ? event.payload.isFresh : undefined;
  const ageDays = typeof event.payload.ageDays === 'number' && Number.isFinite(event.payload.ageDays)
    ? event.payload.ageDays
    : undefined;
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
    stale: resolveEvidenceStale(event),
    ...(isFresh !== undefined ? { isFresh } : {}),
    ...(ageDays !== undefined ? { ageDays } : {}),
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

function resolveDefaultSqlPort(
  casebookPath: string,
  provided?: AgentCasebookSqlPort | null,
): AgentCasebookSqlPort | null {
  if (provided !== undefined) return provided;
  if (path.resolve(casebookPath) !== path.resolve(AGENT_EVENT_CASEBOOK_PATH)) return null;
  if (!isSqlDatabaseConfigured()) return null;
  return {
    listCases: () => listAgentCaseRecords(),
    upsertCases: (records) => upsertAgentCaseRecords(records),
  };
}

function mergeCaseRecords(localCase: AgentEventCaseRecord, sqlCase: AgentEventCaseRecord): AgentEventCaseRecord {
  const evidenceById = new Map<string, AgentCaseEvidenceRef>();
  for (const ref of sqlCase.evidence) {
    evidenceById.set(ref.eventId, structuredClone(ref));
  }
  for (const ref of localCase.evidence) {
    const existing = evidenceById.get(ref.eventId);
    if (!existing) {
      evidenceById.set(ref.eventId, structuredClone(ref));
      continue;
    }
    const mergedRef = structuredClone(
      ref.observedAtUtc > existing.observedAtUtc ? ref : existing,
    );
    const earliestLink =
      ref.casebookLinkedAtUtc && existing.casebookLinkedAtUtc
        ? (ref.casebookLinkedAtUtc <= existing.casebookLinkedAtUtc ? ref.casebookLinkedAtUtc : existing.casebookLinkedAtUtc)
        : (existing.casebookLinkedAtUtc ?? ref.casebookLinkedAtUtc);
    if (earliestLink) mergedRef.casebookLinkedAtUtc = earliestLink;
    const preservedIngest = existing.ingestedAtUtc ?? ref.ingestedAtUtc;
    if (preservedIngest) mergedRef.ingestedAtUtc = preservedIngest;

    const localPc = ref.priceContext;
    const sqlPc = existing.priceContext;
    if (localPc && sqlPc) {
      const localDate = localPc.asOfSessionDate ?? '';
      const sqlDate = sqlPc.asOfSessionDate ?? '';
      mergedRef.priceContext = structuredClone(localDate >= sqlDate ? localPc : sqlPc);
    } else if (localPc || sqlPc) {
      mergedRef.priceContext = structuredClone(localPc ?? sqlPc);
    }
    evidenceById.set(ref.eventId, mergedRef);
  }
  const allEvidence = Array.from(evidenceById.values());
  // Retain the newest bounded evidence, then restore chronological presentation order.
  const mergedEvidence = allEvidence
    .sort((a, b) => b.eventTimeUtc.localeCompare(a.eventTimeUtc) || b.eventId.localeCompare(a.eventId))
    .slice(0, AGENT_EVENT_CASE_MAX_EVIDENCE)
    .sort((a, b) => a.eventTimeUtc.localeCompare(b.eventTimeUtc) || a.eventId.localeCompare(b.eventId));
  const times = mergedEvidence.map((ref) => Date.parse(ref.eventTimeUtc));
  const anchorSource = localCase.firstEventTimeUtc <= sqlCase.firstEventTimeUtc ? localCase : sqlCase;
  const mergedSymbols = Array.from(new Set([...sqlCase.symbols, ...localCase.symbols]));
  const mergedSectors = Array.from(new Set([...sqlCase.sectors, ...localCase.sectors]));
  return {
    ...structuredClone(localCase.updatedAtUtc >= sqlCase.updatedAtUtc ? localCase : sqlCase),
    anchorEventId: anchorSource.anchorEventId,
    symbols: mergedSymbols,
    sectors: mergedSectors,
    evidence: mergedEvidence,
    evidenceTruncated: Boolean(localCase.evidenceTruncated || sqlCase.evidenceTruncated || allEvidence.length > AGENT_EVENT_CASE_MAX_EVIDENCE),
    firstEventTimeUtc: new Date(Math.min(Date.parse(localCase.firstEventTimeUtc), Date.parse(sqlCase.firstEventTimeUtc))).toISOString(),
    lastEventTimeUtc: new Date(Math.max(Date.parse(localCase.lastEventTimeUtc), Date.parse(sqlCase.lastEventTimeUtc))).toISOString(),
    lastObservedAtUtc: mergedEvidence.reduce(
      (latest, ref) => (ref.observedAtUtc > latest ? ref.observedAtUtc : latest),
      mergedEvidence[0]?.observedAtUtc ?? localCase.lastObservedAtUtc,
    ),
    updatedAtUtc:
      localCase.updatedAtUtc >= sqlCase.updatedAtUtc
        ? localCase.updatedAtUtc
        : sqlCase.updatedAtUtc,
  };
}

export function createAgentEventCasebook(options: AgentEventCasebookOptions = {}) {
  const casebookPath = options.casebookPath ?? AGENT_EVENT_CASEBOOK_PATH;
  const now = options.now ?? (() => new Date());
  const maxCases = options.maxCases ?? AGENT_EVENT_CASEBOOK_MAX_CASES;
  const sqlStore = resolveDefaultSqlPort(casebookPath, options.sqlStore);
  if (!Number.isInteger(maxCases) || maxCases < 1 || maxCases > AGENT_EVENT_CASEBOOK_MAX_CASES) {
    throw new Error('Invalid agent event casebook capacity');
  }

  let hydratedOnce = sqlStore === null;

  function readDocument(): AgentEventCasebookDocument {
    return readJsonSafe(casebookPath, createEmptyDocument(now().toISOString()), {
      validate: isCasebookDocument,
      throwOnCorruptWithoutBackup: true,
      onBackupRecovered: (primaryPath) => {
        console.warn(
          `[agentEventCasebook] Recovered validated Casebook from backup for ${path.basename(primaryPath)}.`
        );
      },
    });
  }

  async function tryWriteSql(cases: ReadonlyArray<AgentEventCaseRecord>): Promise<void> {
    if (!sqlStore || cases.length === 0) return;
    try {
      await sqlStore.upsertCases(cases);
    } catch (error) {
      console.warn(`[agentEventCasebook] SQL upsert unavailable; using local JSON fallback: ${safeSqlErrorMessage(error)}`);
    }
  }

  async function hydrateLocked(): Promise<AgentEventCasebookHydrationResult> {
    let localDoc: AgentEventCasebookDocument | null = null;
    let localReadErr: unknown = null;
    try {
      localDoc = readDocument();
    } catch (error) {
      localReadErr = error;
    }

    if (!sqlStore) {
      if (localReadErr) throw localReadErr;
      hydratedOnce = true;
      return {
        status: 'FALLBACK_LOCAL',
        totalCases: localDoc?.cases.length ?? 0,
        sqlWritten: 0,
        localUpdated: false,
      };
    }

    let sqlCases: AgentEventCaseRecord[] = [];
    let corruptSqlCount = 0;
    try {
      const rawSqlCases = await sqlStore.listCases();
      sqlCases = rawSqlCases.filter(isCaseRecord);
      corruptSqlCount = rawSqlCases.length - sqlCases.length;
    } catch (error) {
      hydratedOnce = false;
      if (localReadErr) throw localReadErr;
      return {
        status: 'FALLBACK_LOCAL',
        totalCases: localDoc?.cases.length ?? 0,
        sqlWritten: 0,
        localUpdated: false,
        error: safeSqlErrorMessage(error),
      };
    }

    if (corruptSqlCount > 0 && sqlCases.length === 0) {
      hydratedOnce = false;
      if (localReadErr) throw localReadErr;
      return {
        status: 'FALLBACK_LOCAL',
        totalCases: localDoc?.cases.length ?? 0,
        sqlWritten: 0,
        localUpdated: false,
        error: `CORRUPT_SQL_CASES:${corruptSqlCount}`,
      };
    }

    if (localReadErr && sqlCases.length === 0) {
      throw localReadErr;
    }

    const baseLocal = localDoc ?? createEmptyDocument(now().toISOString());
    const localMap = new Map<string, AgentEventCaseRecord>();
    for (const item of baseLocal.cases) localMap.set(item.caseId, item);
    const sqlMap = new Map<string, AgentEventCaseRecord>();
    for (const item of sqlCases) sqlMap.set(item.caseId, item);

    const mergedCases: AgentEventCaseRecord[] = [];
    const sqlUpserts: AgentEventCaseRecord[] = [];
    let localUpdated = Boolean(localReadErr);

    for (const [caseId, localCase] of localMap) {
      const sqlCase = sqlMap.get(caseId);
      if (!sqlCase) {
        mergedCases.push(localCase);
        sqlUpserts.push(localCase);
      } else if (JSON.stringify(localCase) === JSON.stringify(sqlCase)) {
        mergedCases.push(localCase);
      } else {
        const merged = mergeCaseRecords(localCase, sqlCase);
        mergedCases.push(merged);
        if (JSON.stringify(merged) !== JSON.stringify(localCase)) localUpdated = true;
        if (JSON.stringify(merged) !== JSON.stringify(sqlCase)) sqlUpserts.push(merged);
      }
    }
    for (const [caseId, sqlCase] of sqlMap) {
      if (!localMap.has(caseId)) {
        mergedCases.push(sqlCase);
        localUpdated = true;
      }
    }

    const boundedCases = mergedCases
      .sort((a, b) => a.firstEventTimeUtc.localeCompare(b.firstEventTimeUtc) || a.caseId.localeCompare(b.caseId))
      .slice(-maxCases);

    let sqlWritten = 0;
    let backfillError: string | undefined;
    if (sqlUpserts.length > 0) {
      try {
        sqlWritten = await sqlStore.upsertCases(sqlUpserts);
        if (sqlWritten < sqlUpserts.length) {
          backfillError = `PARTIAL_SQL_BACKFILL:${sqlWritten}/${sqlUpserts.length}`;
        }
      } catch (error) {
        backfillError = safeSqlErrorMessage(error);
        console.warn(`[agentEventCasebook] SQL backfill failed; retaining local state: ${backfillError}`);
      }
    }

    if (localUpdated && boundedCases.length > 0) {
      const nextDoc: AgentEventCasebookDocument = {
        schemaVersion: 1,
        revision: Math.max(baseLocal.revision, boundedCases.length),
        updatedAtUtc: now().toISOString(),
        cases: boundedCases,
      };
      atomicWriteJsonSync(casebookPath, nextDoc, {
        pretty: true,
        preserveBackup: true,
        validate: isCasebookDocument,
      });
    }

    const verifiedComplete = !backfillError && corruptSqlCount === 0;
    hydratedOnce = verifiedComplete;

    if (!verifiedComplete) {
      return {
        status: 'FALLBACK_LOCAL',
        totalCases: boundedCases.length,
        sqlWritten,
        localUpdated,
        error: backfillError ?? `CORRUPT_SQL_CASES:${corruptSqlCount}`,
      };
    }

    const status: AgentEventCasebookHydrationResult['status'] =
      localUpdated && sqlWritten === 0
        ? 'SQL_HYDRATED'
        : sqlWritten > 0 && !localUpdated
          ? 'LOCAL_BACKFILLED'
          : (localUpdated || sqlWritten > 0)
            ? 'SQL_HYDRATED'
            : 'IN_SYNC';

    return {
      status,
      totalCases: boundedCases.length,
      sqlWritten,
      localUpdated,
    };
  }

  async function ensureHydratedLocked(): Promise<void> {
    if (hydratedOnce || !sqlStore) return;
    await hydrateLocked();
  }

  return {
    async hydrateFromSql(): Promise<AgentEventCasebookHydrationResult> {
      return withFileLock(casebookPath, () => hydrateLocked());
    },

    async upsertEvent(event: AgentEventRecord): Promise<{ createdCases: number; linkedCases: number; revision: number }> {
      if (!event || typeof event.eventId !== 'string' || event.eventId.length !== 64) {
        throw new Error('Invalid event supplied to casebook');
      }
      const observedNowUtc = now().toISOString();
      return withFileLock(casebookPath, async () => {
        await ensureHydratedLocked();
        const document = readDocument();
        const priorCasebookLinkTime = document.cases
          .flatMap((item) => item.evidence)
          .find((ref) => ref.eventId === event.eventId)?.casebookLinkedAtUtc;
        const casebookLinkedAtUtc = priorCasebookLinkTime ?? observedNowUtc;
        const evidence = toEvidence(event, casebookLinkedAtUtc);
        let createdCases = 0;
        let linkedCases = 0;
        let changed = false;
        const modifiedCases = new Map<string, AgentEventCaseRecord>();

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
            modifiedCases.set(current.caseId, current);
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
            const nextEvidence = relatedRefs.map((ref) => ({ ...ref }));
            const times = nextEvidence.map((ref) => Date.parse(ref.eventTimeUtc));
            const nextFirstEventTimeUtc = new Date(Math.min(...times)).toISOString();
            const nextLastEventTimeUtc = new Date(Math.max(...times)).toISOString();
            const nextLastObservedAtUtc = nextEvidence.reduce(
              (latest, ref) => ref.observedAtUtc > latest ? ref.observedAtUtc : latest,
              nextEvidence[0]?.observedAtUtc ?? event.observedAtUtc
            );
            const evidenceChanged = prior !== JSON.stringify(nextEvidence) ||
              item.firstEventTimeUtc !== nextFirstEventTimeUtc ||
              item.lastEventTimeUtc !== nextLastEventTimeUtc ||
              item.lastObservedAtUtc !== nextLastObservedAtUtc;
            if (evidenceChanged) {
              item.evidence = nextEvidence;
              item.firstEventTimeUtc = nextFirstEventTimeUtc;
              item.lastEventTimeUtc = nextLastEventTimeUtc;
              item.lastObservedAtUtc = nextLastObservedAtUtc;
              item.updatedAtUtc = observedNowUtc;
              changed = true;
              modifiedCases.set(item.caseId, item);
              if (item.caseId !== current.caseId) linkedCases += 1;
            }
          }
        }

        if (changed) {
          document.revision += 1;
          document.updatedAtUtc = observedNowUtc;
          await tryWriteSql(Array.from(modifiedCases.values()).map((c) => structuredClone(c)));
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
      return withFileLock(casebookPath, async () => {
        await ensureHydratedLocked();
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

    async listSymbolEvidenceWithCoverage(
      symbolInput: string,
      options: { eventCutoffUtc: string; observedCutoffUtc: string; sinceEventUtc: string; limit?: number }
    ): Promise<AgentSymbolEvidenceQueryResult> {
      const symbol = symbolInput.trim().toUpperCase();
      const { eventCutoffUtc, observedCutoffUtc, sinceEventUtc } = options;
      const limit = options.limit ?? 50;
      if (!/^[A-Z0-9&.-]{1,30}$/.test(symbol) ||
          !isIsoUtc(eventCutoffUtc) || !isIsoUtc(observedCutoffUtc) || !isIsoUtc(sinceEventUtc) ||
          Date.parse(sinceEventUtc) > Date.parse(eventCutoffUtc) ||
          !Number.isInteger(limit) || limit < 1 || limit > 50) {
        throw new Error('Invalid point-in-time symbol evidence query');
      }
      return withFileLock(casebookPath, async () => {
        await ensureHydratedLocked();
        const document = readDocument();
        const unique = new Map<string, AgentCaseEvidenceRef>();
        let sourceRetentionTruncated = false;
        for (const item of document.cases) {
          if (item.scopeType !== 'SYMBOL' || item.scopeKey !== symbol) continue;
          if (item.evidenceTruncated === true) sourceRetentionTruncated = true;
          for (const evidence of item.evidence) {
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
        const all = [...unique.values()]
          .sort((a, b) => b.eventTimeUtc.localeCompare(a.eventTimeUtc) || a.eventId.localeCompare(b.eventId));
        return { items: all.slice(0, limit), totalEligible: all.length, truncated: all.length > limit, sourceRetentionTruncated };
      });
    },

    async getStats(): Promise<AgentEventCasebookStats> {
      return withFileLock(casebookPath, async () => {
        await ensureHydratedLocked();
        const document = readDocument();
        const scopes = new Set<string>();
        const uniqueScopeEventPairs = new Set<string>();
        const uniqueEventIds = new Set<string>();
        const uniqueSymbolEventPairs = new Set<string>();
        let symbolCases = 0;
        let symbolEvidenceLinks = 0;
        let evidenceLinks = 0;
        let staleEvidenceLinks = 0;
        let freshEvidenceLinks = 0;
        let unverifiedEvidenceLinks = 0;

        for (const item of document.cases) {
          const scopeId = item.scopeType + ':' + item.scopeKey;
          scopes.add(scopeId);
          if (item.scopeType === 'SYMBOL') {
            symbolCases += 1;
            symbolEvidenceLinks += item.evidence.length;
          }
          for (const ref of item.evidence) {
            evidenceLinks += 1;
            uniqueScopeEventPairs.add(scopeId + ':' + ref.eventId);
            uniqueEventIds.add(ref.eventId);
            if (item.scopeType === 'SYMBOL') {
              uniqueSymbolEventPairs.add(item.scopeKey + ':' + ref.eventId);
            }
            const eventMs = Date.parse(ref.eventTimeUtc);
            const observedMs = Date.parse(ref.observedAtUtc);
            const legacyStockNewsStale = ref.source === 'STOCK_NEWS' &&
              Number.isFinite(eventMs) && Number.isFinite(observedMs) &&
              (observedMs - eventMs < 0 || observedMs - eventMs > AGENT_EVENT_CORRELATION_WINDOW_MS);
            const refStale = ref.stale === true ||
              ref.isFresh === false ||
              (typeof ref.ageDays === 'number' && Number.isFinite(ref.ageDays) && (ref.ageDays < 0 || ref.ageDays > 7)) ||
              (ref.macroFreshnessStatus !== undefined && ref.macroFreshnessStatus !== 'FRESH') ||
              legacyStockNewsStale;
            if (refStale) staleEvidenceLinks += 1;
            else freshEvidenceLinks += 1;
            if ((ref.sourceVerification ?? 'UNVERIFIED') === 'UNVERIFIED') unverifiedEvidenceLinks += 1;
          }
        }
        return {
          revision: document.revision,
          totalCases: document.cases.length,
          evidenceLinks,
          scopes: scopes.size,
          uniqueScopeEventPairs: uniqueScopeEventPairs.size,
          uniqueEventIds: uniqueEventIds.size,
          symbolCases,
          symbolEvidenceLinks,
          uniqueSymbolEventPairs: uniqueSymbolEventPairs.size,
          staleEvidenceLinks,
          freshEvidenceLinks,
          unverifiedEvidenceLinks,
        };
      });
    },

    async attachPriceContext(
      caseId: string,
      eventId: string,
      context: AgentEventPriceContext
    ): Promise<boolean> {
      if (!caseId || !eventId || !isAgentEventPriceContext(context) || context.eventId !== eventId) {
        throw new Error('Invalid price context attachment');
      }
      return withFileLock(casebookPath, async () => {
        await ensureHydratedLocked();
        const document = readDocument();
        const target = document.cases.find((item) => item.caseId === caseId);
        if (!target || target.scopeType !== 'SYMBOL' || target.scopeKey !== context.symbol) return false;
        const evidence = target.evidence.find((item) => item.eventId === eventId);
        if (!evidence) return false;
        const previous = evidence.priceContext;
        if (previous?.asOfSessionDate && !context.asOfSessionDate) return false;
        if (previous?.asOfSessionDate && context.asOfSessionDate && context.asOfSessionDate < previous.asOfSessionDate) {
          const latestValid = nsePipeline.getLatestSessionRefIso();
          if (previous.asOfSessionDate <= latestValid) return false;
        }
        if (context.sourceEventTimeUtc !== evidence.eventTimeUtc) return false;
        if (previous && JSON.stringify(previous) === JSON.stringify(context)) return false;
        evidence.priceContext = structuredClone(context);
        target.updatedAtUtc = now().toISOString();
        document.revision += 1;
        document.updatedAtUtc = target.updatedAtUtc;
        await tryWriteSql([structuredClone(target)]);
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
      return withFileLock(casebookPath, async () => {
        await ensureHydratedLocked();
        const cases = readDocument().cases;
        const ordered = order === 'oldest' ? cases : [...cases].reverse();
        return ordered.slice(offset, offset + limit).map((item) => structuredClone(item));
      });
    },
  };
}

export const agentEventCasebook = createAgentEventCasebook();
