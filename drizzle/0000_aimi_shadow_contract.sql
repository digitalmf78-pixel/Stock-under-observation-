-- AIMI Shadow Contract — Additive, Idempotent PostgreSQL Migration (INFRA-SQL-01)
-- Aligns version-controlled SQL migration artifact with src/db/schema.ts and
-- read-only public schema contract across all 6 tables:
--   users, aimi_events, casebook_entries, forecast_ledger, worker_checkpoints, brain_briefs
--
-- Safety guarantees:
--   - Additive and idempotent: safe on empty schemas and older partial tables.
--   - Zero destructive operations (no DROP, TRUNCATE, DELETE, or type-narrowing ALTERs).
--   - Exact column names, types, nullability, defaults, PKs, UNIQUE, FKs, and indexes
--     matching src/db/schema.ts and Drizzle PostgreSQL dialect conventions.

CREATE TABLE IF NOT EXISTS "public"."users" (
  "id" serial PRIMARY KEY NOT NULL,
  "uid" text NOT NULL,
  "email" text NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL,
  CONSTRAINT "users_uid_unique" UNIQUE ("uid")
);
--> statement-breakpoint
ALTER TABLE "public"."users" ADD COLUMN IF NOT EXISTS "uid" text NOT NULL;
--> statement-breakpoint
ALTER TABLE "public"."users" ADD COLUMN IF NOT EXISTS "email" text NOT NULL;
--> statement-breakpoint
ALTER TABLE "public"."users" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "public"."users" ADD COLUMN IF NOT EXISTS "updated_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'users_uid_unique'
      AND conrelid = 'public.users'::regclass
  ) THEN
    ALTER TABLE "public"."users"
      ADD CONSTRAINT "users_uid_unique" UNIQUE ("uid");
  END IF;
END $$;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "public"."aimi_events" (
  "id" serial PRIMARY KEY NOT NULL,
  "event_key" text NOT NULL,
  "event_id" text,
  "event_type" text NOT NULL,
  "symbol" text,
  "as_of_date" text NOT NULL,
  "source" text NOT NULL,
  "source_event_id" text,
  "event_time_utc" text,
  "observed_at_utc" text,
  "ingested_at_utc" text,
  "symbols_json" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "sectors_json" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "source_url" text,
  "severity" text DEFAULT 'INFO'::text NOT NULL,
  "status" text DEFAULT 'PENDING'::text NOT NULL,
  "attempt_count" integer DEFAULT 0 NOT NULL,
  "last_error" text,
  "processed_at_utc" text,
  "lease_owner" text,
  "lease_expires_at_utc" text,
  "next_attempt_at_utc" text,
  "payload_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "record_json" jsonb,
  "created_by_user_id" integer,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "public"."aimi_events" ADD COLUMN IF NOT EXISTS "event_key" text NOT NULL;
--> statement-breakpoint
ALTER TABLE "public"."aimi_events" ADD COLUMN IF NOT EXISTS "event_id" text;
--> statement-breakpoint
ALTER TABLE "public"."aimi_events" ADD COLUMN IF NOT EXISTS "event_type" text NOT NULL;
--> statement-breakpoint
ALTER TABLE "public"."aimi_events" ADD COLUMN IF NOT EXISTS "symbol" text;
--> statement-breakpoint
ALTER TABLE "public"."aimi_events" ADD COLUMN IF NOT EXISTS "as_of_date" text NOT NULL;
--> statement-breakpoint
ALTER TABLE "public"."aimi_events" ADD COLUMN IF NOT EXISTS "source" text NOT NULL;
--> statement-breakpoint
ALTER TABLE "public"."aimi_events" ADD COLUMN IF NOT EXISTS "source_event_id" text;
--> statement-breakpoint
ALTER TABLE "public"."aimi_events" ADD COLUMN IF NOT EXISTS "event_time_utc" text;
--> statement-breakpoint
ALTER TABLE "public"."aimi_events" ADD COLUMN IF NOT EXISTS "observed_at_utc" text;
--> statement-breakpoint
ALTER TABLE "public"."aimi_events" ADD COLUMN IF NOT EXISTS "ingested_at_utc" text;
--> statement-breakpoint
ALTER TABLE "public"."aimi_events" ADD COLUMN IF NOT EXISTS "symbols_json" jsonb DEFAULT '[]'::jsonb NOT NULL;
--> statement-breakpoint
ALTER TABLE "public"."aimi_events" ADD COLUMN IF NOT EXISTS "sectors_json" jsonb DEFAULT '[]'::jsonb NOT NULL;
--> statement-breakpoint
ALTER TABLE "public"."aimi_events" ADD COLUMN IF NOT EXISTS "source_url" text;
--> statement-breakpoint
ALTER TABLE "public"."aimi_events" ADD COLUMN IF NOT EXISTS "severity" text DEFAULT 'INFO'::text NOT NULL;
--> statement-breakpoint
ALTER TABLE "public"."aimi_events" ADD COLUMN IF NOT EXISTS "status" text DEFAULT 'PENDING'::text NOT NULL;
--> statement-breakpoint
ALTER TABLE "public"."aimi_events" ADD COLUMN IF NOT EXISTS "attempt_count" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "public"."aimi_events" ADD COLUMN IF NOT EXISTS "last_error" text;
--> statement-breakpoint
ALTER TABLE "public"."aimi_events" ADD COLUMN IF NOT EXISTS "processed_at_utc" text;
--> statement-breakpoint
ALTER TABLE "public"."aimi_events" ADD COLUMN IF NOT EXISTS "lease_owner" text;
--> statement-breakpoint
ALTER TABLE "public"."aimi_events" ADD COLUMN IF NOT EXISTS "lease_expires_at_utc" text;
--> statement-breakpoint
ALTER TABLE "public"."aimi_events" ADD COLUMN IF NOT EXISTS "next_attempt_at_utc" text;
--> statement-breakpoint
ALTER TABLE "public"."aimi_events" ADD COLUMN IF NOT EXISTS "payload_json" jsonb DEFAULT '{}'::jsonb NOT NULL;
--> statement-breakpoint
ALTER TABLE "public"."aimi_events" ADD COLUMN IF NOT EXISTS "record_json" jsonb;
--> statement-breakpoint
ALTER TABLE "public"."aimi_events" ADD COLUMN IF NOT EXISTS "created_by_user_id" integer;
--> statement-breakpoint
ALTER TABLE "public"."aimi_events" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "public"."aimi_events" ADD COLUMN IF NOT EXISTS "updated_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'aimi_events_created_by_user_id_users_id_fk'
      AND conrelid = 'public.aimi_events'::regclass
  ) THEN
    ALTER TABLE "public"."aimi_events"
      ADD CONSTRAINT "aimi_events_created_by_user_id_users_id_fk"
      FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id")
      ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "aimi_events_event_key_uidx" ON "public"."aimi_events" USING btree ("event_key");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "aimi_events_event_id_idx" ON "public"."aimi_events" USING btree ("event_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "aimi_events_symbol_date_idx" ON "public"."aimi_events" USING btree ("symbol", "as_of_date");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "aimi_events_type_date_idx" ON "public"."aimi_events" USING btree ("event_type", "as_of_date");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "aimi_events_status_next_idx" ON "public"."aimi_events" USING btree ("status", "next_attempt_at_utc");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "public"."casebook_entries" (
  "id" serial PRIMARY KEY NOT NULL,
  "case_key" text NOT NULL,
  "case_id" text,
  "scope_type" text,
  "scope_key" text,
  "anchor_event_id" text,
  "symbol" text NOT NULL,
  "spike_date" text NOT NULL,
  "rvol" double precision,
  "delivery_pct" double precision,
  "sector_rank" text,
  "catalyst_tag" text,
  "catalyst_verified" boolean DEFAULT false NOT NULL,
  "pre_spike_ema_structure" text,
  "forward_outcome_5d_pct" double precision,
  "max_adverse_excursion_pct" double precision,
  "forward_outcome_maturity_date" text,
  "sample_flag" text DEFAULT 'LOW_SAMPLE'::text NOT NULL,
  "low_sample" boolean DEFAULT true NOT NULL,
  "evidence_count" integer DEFAULT 0 NOT NULL,
  "first_event_time_utc" text,
  "last_event_time_utc" text,
  "last_observed_at_utc" text,
  "source_updated_at_utc" text,
  "metadata_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "record_json" jsonb,
  "created_by_user_id" integer,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "public"."casebook_entries" ADD COLUMN IF NOT EXISTS "case_key" text NOT NULL;
--> statement-breakpoint
ALTER TABLE "public"."casebook_entries" ADD COLUMN IF NOT EXISTS "case_id" text;
--> statement-breakpoint
ALTER TABLE "public"."casebook_entries" ADD COLUMN IF NOT EXISTS "scope_type" text;
--> statement-breakpoint
ALTER TABLE "public"."casebook_entries" ADD COLUMN IF NOT EXISTS "scope_key" text;
--> statement-breakpoint
ALTER TABLE "public"."casebook_entries" ADD COLUMN IF NOT EXISTS "anchor_event_id" text;
--> statement-breakpoint
ALTER TABLE "public"."casebook_entries" ADD COLUMN IF NOT EXISTS "symbol" text NOT NULL;
--> statement-breakpoint
ALTER TABLE "public"."casebook_entries" ADD COLUMN IF NOT EXISTS "spike_date" text NOT NULL;
--> statement-breakpoint
ALTER TABLE "public"."casebook_entries" ADD COLUMN IF NOT EXISTS "rvol" double precision;
--> statement-breakpoint
ALTER TABLE "public"."casebook_entries" ADD COLUMN IF NOT EXISTS "delivery_pct" double precision;
--> statement-breakpoint
ALTER TABLE "public"."casebook_entries" ADD COLUMN IF NOT EXISTS "sector_rank" text;
--> statement-breakpoint
ALTER TABLE "public"."casebook_entries" ADD COLUMN IF NOT EXISTS "catalyst_tag" text;
--> statement-breakpoint
ALTER TABLE "public"."casebook_entries" ADD COLUMN IF NOT EXISTS "catalyst_verified" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "public"."casebook_entries" ADD COLUMN IF NOT EXISTS "pre_spike_ema_structure" text;
--> statement-breakpoint
ALTER TABLE "public"."casebook_entries" ADD COLUMN IF NOT EXISTS "forward_outcome_5d_pct" double precision;
--> statement-breakpoint
ALTER TABLE "public"."casebook_entries" ADD COLUMN IF NOT EXISTS "max_adverse_excursion_pct" double precision;
--> statement-breakpoint
ALTER TABLE "public"."casebook_entries" ADD COLUMN IF NOT EXISTS "forward_outcome_maturity_date" text;
--> statement-breakpoint
ALTER TABLE "public"."casebook_entries" ADD COLUMN IF NOT EXISTS "sample_flag" text DEFAULT 'LOW_SAMPLE'::text NOT NULL;
--> statement-breakpoint
ALTER TABLE "public"."casebook_entries" ADD COLUMN IF NOT EXISTS "low_sample" boolean DEFAULT true NOT NULL;
--> statement-breakpoint
ALTER TABLE "public"."casebook_entries" ADD COLUMN IF NOT EXISTS "evidence_count" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "public"."casebook_entries" ADD COLUMN IF NOT EXISTS "first_event_time_utc" text;
--> statement-breakpoint
ALTER TABLE "public"."casebook_entries" ADD COLUMN IF NOT EXISTS "last_event_time_utc" text;
--> statement-breakpoint
ALTER TABLE "public"."casebook_entries" ADD COLUMN IF NOT EXISTS "last_observed_at_utc" text;
--> statement-breakpoint
ALTER TABLE "public"."casebook_entries" ADD COLUMN IF NOT EXISTS "source_updated_at_utc" text;
--> statement-breakpoint
ALTER TABLE "public"."casebook_entries" ADD COLUMN IF NOT EXISTS "metadata_json" jsonb DEFAULT '{}'::jsonb NOT NULL;
--> statement-breakpoint
ALTER TABLE "public"."casebook_entries" ADD COLUMN IF NOT EXISTS "record_json" jsonb;
--> statement-breakpoint
ALTER TABLE "public"."casebook_entries" ADD COLUMN IF NOT EXISTS "created_by_user_id" integer;
--> statement-breakpoint
ALTER TABLE "public"."casebook_entries" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "public"."casebook_entries" ADD COLUMN IF NOT EXISTS "updated_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'casebook_entries_created_by_user_id_users_id_fk'
      AND conrelid = 'public.casebook_entries'::regclass
  ) THEN
    ALTER TABLE "public"."casebook_entries"
      ADD CONSTRAINT "casebook_entries_created_by_user_id_users_id_fk"
      FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id")
      ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "casebook_entries_case_key_uidx" ON "public"."casebook_entries" USING btree ("case_key");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "casebook_entries_case_id_idx" ON "public"."casebook_entries" USING btree ("case_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "casebook_entries_scope_idx" ON "public"."casebook_entries" USING btree ("scope_type", "scope_key");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "casebook_entries_symbol_date_idx" ON "public"."casebook_entries" USING btree ("symbol", "spike_date");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "casebook_entries_catalyst_idx" ON "public"."casebook_entries" USING btree ("catalyst_tag");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "public"."forecast_ledger" (
  "id" serial PRIMARY KEY NOT NULL,
  "forecast_key" text NOT NULL,
  "forecast_id" text,
  "symbol" text NOT NULL,
  "as_of_date" text NOT NULL,
  "horizon_days" integer DEFAULT 5 NOT NULL,
  "model_id" text,
  "model_version" text NOT NULL,
  "thesis" text NOT NULL,
  "confidence_pct" double precision,
  "status" text DEFAULT 'OPEN'::text NOT NULL,
  "outcome_pct" double precision,
  "mae_pct" double precision,
  "maturity_date" text,
  "evaluated_at" timestamp,
  "issued_at_utc" text,
  "baseline_close" double precision,
  "sample_quality" text,
  "issue_record_id" text,
  "terminal_record_id" text,
  "terminal_recorded_at_utc" text,
  "payload_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "events_json" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "created_by_user_id" integer,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "public"."forecast_ledger" ADD COLUMN IF NOT EXISTS "forecast_key" text NOT NULL;
--> statement-breakpoint
ALTER TABLE "public"."forecast_ledger" ADD COLUMN IF NOT EXISTS "forecast_id" text;
--> statement-breakpoint
ALTER TABLE "public"."forecast_ledger" ADD COLUMN IF NOT EXISTS "symbol" text NOT NULL;
--> statement-breakpoint
ALTER TABLE "public"."forecast_ledger" ADD COLUMN IF NOT EXISTS "as_of_date" text NOT NULL;
--> statement-breakpoint
ALTER TABLE "public"."forecast_ledger" ADD COLUMN IF NOT EXISTS "horizon_days" integer DEFAULT 5 NOT NULL;
--> statement-breakpoint
ALTER TABLE "public"."forecast_ledger" ADD COLUMN IF NOT EXISTS "model_id" text;
--> statement-breakpoint
ALTER TABLE "public"."forecast_ledger" ADD COLUMN IF NOT EXISTS "model_version" text NOT NULL;
--> statement-breakpoint
ALTER TABLE "public"."forecast_ledger" ADD COLUMN IF NOT EXISTS "thesis" text NOT NULL;
--> statement-breakpoint
ALTER TABLE "public"."forecast_ledger" ADD COLUMN IF NOT EXISTS "confidence_pct" double precision;
--> statement-breakpoint
ALTER TABLE "public"."forecast_ledger" ADD COLUMN IF NOT EXISTS "status" text DEFAULT 'OPEN'::text NOT NULL;
--> statement-breakpoint
ALTER TABLE "public"."forecast_ledger" ADD COLUMN IF NOT EXISTS "outcome_pct" double precision;
--> statement-breakpoint
ALTER TABLE "public"."forecast_ledger" ADD COLUMN IF NOT EXISTS "mae_pct" double precision;
--> statement-breakpoint
ALTER TABLE "public"."forecast_ledger" ADD COLUMN IF NOT EXISTS "maturity_date" text;
--> statement-breakpoint
ALTER TABLE "public"."forecast_ledger" ADD COLUMN IF NOT EXISTS "evaluated_at" timestamp;
--> statement-breakpoint
ALTER TABLE "public"."forecast_ledger" ADD COLUMN IF NOT EXISTS "issued_at_utc" text;
--> statement-breakpoint
ALTER TABLE "public"."forecast_ledger" ADD COLUMN IF NOT EXISTS "baseline_close" double precision;
--> statement-breakpoint
ALTER TABLE "public"."forecast_ledger" ADD COLUMN IF NOT EXISTS "sample_quality" text;
--> statement-breakpoint
ALTER TABLE "public"."forecast_ledger" ADD COLUMN IF NOT EXISTS "issue_record_id" text;
--> statement-breakpoint
ALTER TABLE "public"."forecast_ledger" ADD COLUMN IF NOT EXISTS "terminal_record_id" text;
--> statement-breakpoint
ALTER TABLE "public"."forecast_ledger" ADD COLUMN IF NOT EXISTS "terminal_recorded_at_utc" text;
--> statement-breakpoint
ALTER TABLE "public"."forecast_ledger" ADD COLUMN IF NOT EXISTS "payload_json" jsonb DEFAULT '{}'::jsonb NOT NULL;
--> statement-breakpoint
ALTER TABLE "public"."forecast_ledger" ADD COLUMN IF NOT EXISTS "events_json" jsonb DEFAULT '[]'::jsonb NOT NULL;
--> statement-breakpoint
ALTER TABLE "public"."forecast_ledger" ADD COLUMN IF NOT EXISTS "created_by_user_id" integer;
--> statement-breakpoint
ALTER TABLE "public"."forecast_ledger" ADD COLUMN IF NOT EXISTS "created_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "public"."forecast_ledger" ADD COLUMN IF NOT EXISTS "updated_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'forecast_ledger_created_by_user_id_users_id_fk'
      AND conrelid = 'public.forecast_ledger'::regclass
  ) THEN
    ALTER TABLE "public"."forecast_ledger"
      ADD CONSTRAINT "forecast_ledger_created_by_user_id_users_id_fk"
      FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id")
      ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "forecast_ledger_forecast_key_uidx" ON "public"."forecast_ledger" USING btree ("forecast_key");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "forecast_ledger_forecast_id_idx" ON "public"."forecast_ledger" USING btree ("forecast_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "forecast_ledger_symbol_date_idx" ON "public"."forecast_ledger" USING btree ("symbol", "as_of_date");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "forecast_ledger_status_idx" ON "public"."forecast_ledger" USING btree ("status");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "public"."worker_checkpoints" (
  "worker_name" text PRIMARY KEY NOT NULL,
  "state_version" integer DEFAULT 1 NOT NULL,
  "last_run_id" text,
  "last_session_date" text,
  "last_status" text DEFAULT 'IDLE'::text NOT NULL,
  "cursor_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "last_error" text,
  "last_started_at" timestamp,
  "last_completed_at" timestamp,
  "updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "public"."worker_checkpoints" ADD COLUMN IF NOT EXISTS "state_version" integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE "public"."worker_checkpoints" ADD COLUMN IF NOT EXISTS "last_run_id" text;
--> statement-breakpoint
ALTER TABLE "public"."worker_checkpoints" ADD COLUMN IF NOT EXISTS "last_session_date" text;
--> statement-breakpoint
ALTER TABLE "public"."worker_checkpoints" ADD COLUMN IF NOT EXISTS "last_status" text DEFAULT 'IDLE'::text NOT NULL;
--> statement-breakpoint
ALTER TABLE "public"."worker_checkpoints" ADD COLUMN IF NOT EXISTS "cursor_json" jsonb DEFAULT '{}'::jsonb NOT NULL;
--> statement-breakpoint
ALTER TABLE "public"."worker_checkpoints" ADD COLUMN IF NOT EXISTS "last_error" text;
--> statement-breakpoint
ALTER TABLE "public"."worker_checkpoints" ADD COLUMN IF NOT EXISTS "last_started_at" timestamp;
--> statement-breakpoint
ALTER TABLE "public"."worker_checkpoints" ADD COLUMN IF NOT EXISTS "last_completed_at" timestamp;
--> statement-breakpoint
ALTER TABLE "public"."worker_checkpoints" ADD COLUMN IF NOT EXISTS "updated_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "public"."brain_briefs" (
  "brief_key" text PRIMARY KEY NOT NULL,
  "schema_version" integer DEFAULT 1 NOT NULL,
  "last_processed_session_date" text,
  "last_updated_utc" text NOT NULL,
  "market_regime" text DEFAULT 'UNAVAILABLE'::text NOT NULL,
  "synthesis_mode" text DEFAULT 'DETERMINISTIC_FALLBACK'::text NOT NULL,
  "payload_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "public"."brain_briefs" ADD COLUMN IF NOT EXISTS "schema_version" integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE "public"."brain_briefs" ADD COLUMN IF NOT EXISTS "last_processed_session_date" text;
--> statement-breakpoint
ALTER TABLE "public"."brain_briefs" ADD COLUMN IF NOT EXISTS "last_updated_utc" text NOT NULL;
--> statement-breakpoint
ALTER TABLE "public"."brain_briefs" ADD COLUMN IF NOT EXISTS "market_regime" text DEFAULT 'UNAVAILABLE'::text NOT NULL;
--> statement-breakpoint
ALTER TABLE "public"."brain_briefs" ADD COLUMN IF NOT EXISTS "synthesis_mode" text DEFAULT 'DETERMINISTIC_FALLBACK'::text NOT NULL;
--> statement-breakpoint
ALTER TABLE "public"."brain_briefs" ADD COLUMN IF NOT EXISTS "payload_json" jsonb DEFAULT '{}'::jsonb NOT NULL;
--> statement-breakpoint
ALTER TABLE "public"."brain_briefs" ADD COLUMN IF NOT EXISTS "updated_at" timestamp DEFAULT now() NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "brain_briefs_session_idx" ON "public"."brain_briefs" USING btree ("last_processed_session_date");
