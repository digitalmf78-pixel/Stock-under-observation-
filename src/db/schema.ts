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
    eventType: text('event_type').notNull(),
    symbol: text('symbol'),
    asOfDate: text('as_of_date').notNull(), // YYYY-MM-DD (IST)
    source: text('source').notNull(),
    severity: text('severity').notNull().default('INFO'),
    contentHash: text('content_hash'),
    payloadJson: jsonb('payload_json').$type<Record<string, unknown>>().notNull().default({}),
    createdByUserId: integer('created_by_user_id').references(() => users.id),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('aimi_events_event_key_uidx').on(table.eventKey),
    index('aimi_events_symbol_date_idx').on(table.symbol, table.asOfDate),
    index('aimi_events_type_date_idx').on(table.eventType, table.asOfDate),
  ],
);

/** Casebook: PIT-safe analog cases mirroring SpikeCaseEntry without altering existing JSON files. */
export const casebookEntries = pgTable(
  'casebook_entries',
  {
    id: serial('id').primaryKey(),
    caseKey: text('case_key').notNull(), // e.g. SYMBOL|YYYY-MM-DD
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
    metadataJson: jsonb('metadata_json').$type<Record<string, unknown>>().notNull().default({}),
    createdByUserId: integer('created_by_user_id').references(() => users.id),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('casebook_entries_case_key_uidx').on(table.caseKey),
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
    symbol: text('symbol').notNull(),
    asOfDate: text('as_of_date').notNull(), // YYYY-MM-DD
    horizonDays: integer('horizon_days').notNull().default(5),
    modelVersion: text('model_version').notNull(),
    thesis: text('thesis').notNull(),
    confidencePct: doublePrecision('confidence_pct'),
    status: text('status').notNull().default('OPEN'), // OPEN | EVALUATED | VOID
    outcomePct: doublePrecision('outcome_pct'),
    maePct: doublePrecision('mae_pct'),
    maturityDate: text('maturity_date'), // YYYY-MM-DD
    evaluatedAt: timestamp('evaluated_at'),
    payloadJson: jsonb('payload_json').$type<Record<string, unknown>>().notNull().default({}),
    createdByUserId: integer('created_by_user_id').references(() => users.id),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('forecast_ledger_forecast_key_uidx').on(table.forecastKey),
    index('forecast_ledger_symbol_date_idx').on(table.symbol, table.asOfDate),
    index('forecast_ledger_status_idx').on(table.status),
  ],
);


/**
 * Lossless append-only mirror of the JSON Forecast Ledger lifecycle stream.
 * The JSON file remains authoritative; this table is a future shadow-write target.
 * eventJson stores the complete source event so no lifecycle fields are discarded.
 */
export const forecastLedgerEvents = pgTable(
  'forecast_ledger_events',
  {
    id: serial('id').primaryKey(),
    recordId: text('record_id').notNull(),
    forecastId: text('forecast_id').notNull(),
    eventType: text('event_type').notNull(), // ISSUED | RESOLVED | INVALIDATED | SUPERSEDED
    recordedAtUtc: text('recorded_at_utc').notNull(),
    schemaVersion: integer('schema_version').notNull(),
    eventJson: jsonb('event_json').$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('forecast_ledger_events_record_id_uidx').on(table.recordId),
    index('forecast_ledger_events_forecast_id_idx').on(table.forecastId, table.recordedAtUtc),
    index('forecast_ledger_events_type_recorded_idx').on(table.eventType, table.recordedAtUtc),
  ],
);

/** Worker Checkpoints: idempotent state tracking for scheduled jobs / GitHub Actions triggers. */
export const workerCheckpoints = pgTable('worker_checkpoints', {
  workerName: text('worker_name').primaryKey(),
  lastRunId: text('last_run_id'),
  lastSessionDate: text('last_session_date'), // YYYY-MM-DD
  lastStatus: text('last_status').notNull().default('IDLE'), // IDLE | RUNNING | OK | FAILED
  cursorJson: jsonb('cursor_json').$type<Record<string, unknown>>().notNull().default({}),
  lastError: text('last_error'),
  lastStartedAt: timestamp('last_started_at'),
  lastCompletedAt: timestamp('last_completed_at'),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});
