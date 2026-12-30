import {
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

/** Firebase-authenticated user mapping table. */
export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

/** AIMI Event Store: append-only/idempotent audit & event stream. */
export const aimiEvents = pgTable(
  'aimi_events',
  {
    id: serial('id').primaryKey(),
    eventKey: text('event_key').notNull(),
    eventId: text('event_id'),
    eventType: text('event_type').notNull(),
    symbol: text('symbol'),
    asOfDate: text('as_of_date').notNull(), // YYYY-MM-DD (IST)
    source: text('source').notNull(),
    sourceEventId: text('source_event_id'),
    eventTimeUtc: text('event_time_utc'),
    observedAtUtc: text('observed_at_utc'),
    ingestedAtUtc: text('ingested_at_utc'),
    symbolsJson: jsonb('symbols_json').$type<string[]>().notNull().default([]),
    sectorsJson: jsonb('sectors_json').$type<string[]>().notNull().default([]),
    sourceUrl: text('source_url'),
    severity: text('severity').notNull().default('INFO'),
    status: text('status').notNull().default('PENDING'), // PENDING | PROCESSING | PROCESSED | FAILED
    attemptCount: integer('attempt_count').notNull().default(0),
    lastError: text('last_error'),
    processedAtUtc: text('processed_at_utc'),
    leaseOwner: text('lease_owner'),
    leaseExpiresAtUtc: text('lease_expires_at_utc'),
    nextAttemptAtUtc: text('next_attempt_at_utc'),
    payloadJson: jsonb('payload_json').$type<Record<string, unknown>>().notNull().default({}),
    recordJson: jsonb('record_json').$type<Record<string, unknown>>(),
    createdByUserId: integer('created_by_user_id').references(() => users.id),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('aimi_events_event_key_uidx').on(table.eventKey),
    index('aimi_events_event_id_idx').on(table.eventId),
    index('aimi_events_symbol_date_idx').on(table.symbol, table.asOfDate),
    index('aimi_events_type_date_idx').on(table.eventType, table.asOfDate),
    index('aimi_events_status_next_idx').on(table.status, table.nextAttemptAtUtc),
  ],
);

/** Casebook: PIT-safe analog cases mirroring SpikeCaseEntry and AgentEventCaseRecord. */
export const casebookEntries = pgTable(
  'casebook_entries',
  {
    id: serial('id').primaryKey(),
    caseKey: text('case_key').notNull(), // e.g. SYMBOL|YYYY-MM-DD or AgentEventCaseRecord.caseId
    caseId: text('case_id'),
    scopeType: text('scope_type'), // SYMBOL | SECTOR | GLOBAL
    scopeKey: text('scope_key'),
    anchorEventId: text('anchor_event_id'),
    symbol: text('symbol').notNull(),
    spikeDate: text('spike_date').notNull(), // YYYY-MM-DD
    rvol: doublePrecision('rvol'),
    deliveryPct: doublePrecision('delivery_pct'),
    sectorRank: text('sector_rank'),
    catalystTag: text('catalyst_tag'),
    catalystVerified: boolean('catalyst_verified').notNull().default(false),
    preSpikeEmaStructure: text('pre_spike_ema_structure'),
    forwardOutcome5dPct: doublePrecision('forward_outcome_5d_pct'),
    maxAdverseExcursionPct: doublePrecision('max_adverse_excursion_pct'),
    forwardOutcomeMaturityDate: text('forward_outcome_maturity_date'), // YYYY-MM-DD
    sampleFlag: text('sample_flag').notNull().default('LOW_SAMPLE'),
    lowSample: boolean('low_sample').notNull().default(true),
    evidenceCount: integer('evidence_count').notNull().default(0),
    firstEventTimeUtc: text('first_event_time_utc'),
    lastEventTimeUtc: text('last_event_time_utc'),
    lastObservedAtUtc: text('last_observed_at_utc'),
    sourceUpdatedAtUtc: text('source_updated_at_utc'),
    metadataJson: jsonb('metadata_json').$type<Record<string, unknown>>().notNull().default({}),
    recordJson: jsonb('record_json').$type<Record<string, unknown>>(),
    createdByUserId: integer('created_by_user_id').references(() => users.id),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('casebook_entries_case_key_uidx').on(table.caseKey),
    index('casebook_entries_case_id_idx').on(table.caseId),
    index('casebook_entries_scope_idx').on(table.scopeType, table.scopeKey),
    index('casebook_entries_symbol_date_idx').on(table.symbol, table.spikeDate),
    index('casebook_entries_catalyst_idx').on(table.catalystTag),
  ],
);

/** Forecast Ledger: point-in-time forecasts and matured outcome evaluations. */
export const forecastLedger = pgTable(
  'forecast_ledger',
  {
    id: serial('id').primaryKey(),
    forecastKey: text('forecast_key').notNull(),
    forecastId: text('forecast_id'),
    symbol: text('symbol').notNull(),
    asOfDate: text('as_of_date').notNull(), // YYYY-MM-DD
    horizonDays: integer('horizon_days').notNull().default(5),
    modelId: text('model_id'),
    modelVersion: text('model_version').notNull(),
    thesis: text('thesis').notNull(),
    confidencePct: doublePrecision('confidence_pct'),
    status: text('status').notNull().default('OPEN'), // OPEN | EVALUATED | VOID | ISSUED | RESOLVED | INVALIDATED | SUPERSEDED
    outcomePct: doublePrecision('outcome_pct'),
    maePct: doublePrecision('mae_pct'),
    maturityDate: text('maturity_date'), // YYYY-MM-DD
    evaluatedAt: timestamp('evaluated_at'),
    issuedAtUtc: text('issued_at_utc'),
    baselineClose: doublePrecision('baseline_close'),
    sampleQuality: text('sample_quality'),
    issueRecordId: text('issue_record_id'),
    terminalRecordId: text('terminal_record_id'),
    terminalRecordedAtUtc: text('terminal_recorded_at_utc'),
    payloadJson: jsonb('payload_json').$type<Record<string, unknown>>().notNull().default({}),
    eventsJson: jsonb('events_json').$type<Record<string, unknown>[]>().notNull().default([]),
    createdByUserId: integer('created_by_user_id').references(() => users.id),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('forecast_ledger_forecast_key_uidx').on(table.forecastKey),
    index('forecast_ledger_forecast_id_idx').on(table.forecastId),
    index('forecast_ledger_symbol_date_idx').on(table.symbol, table.asOfDate),
    index('forecast_ledger_status_idx').on(table.status),
  ],
);

/** Worker Checkpoints: idempotent state tracking for scheduled jobs & workers. */
export const workerCheckpoints = pgTable('worker_checkpoints', {
  workerName: text('worker_name').primaryKey(),
  stateVersion: integer('state_version').notNull().default(1),
  lastRunId: text('last_run_id'),
  lastSessionDate: text('last_session_date'), // YYYY-MM-DD
  lastStatus: text('last_status').notNull().default('IDLE'), // IDLE | RUNNING | OK | FAILED
  cursorJson: jsonb('cursor_json').$type<Record<string, unknown>>().notNull().default({}),
  lastError: text('last_error'),
  lastStartedAt: timestamp('last_started_at'),
  lastCompletedAt: timestamp('last_completed_at'),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

/** Silent Brain Brief & Department Snapshots: durable cross-restart snapshots. */
export const brainBriefs = pgTable(
  'brain_briefs',
  {
    briefKey: text('brief_key').primaryKey(),
    schemaVersion: integer('schema_version').notNull().default(1),
    lastProcessedSessionDate: text('last_processed_session_date'),
    lastUpdatedUtc: text('last_updated_utc').notNull(),
    marketRegime: text('market_regime').notNull().default('UNAVAILABLE'),
    synthesisMode: text('synthesis_mode').notNull().default('DETERMINISTIC_FALLBACK'),
    payloadJson: jsonb('payload_json').$type<Record<string, unknown>>().notNull().default({}),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [index('brain_briefs_session_idx').on(table.lastProcessedSessionDate)],
);
