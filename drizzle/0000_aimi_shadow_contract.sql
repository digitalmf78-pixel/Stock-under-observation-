ALTER TABLE "aimi_events" ADD COLUMN IF NOT EXISTS "content_hash" text;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "agent_event_records" (
  "id" serial PRIMARY KEY NOT NULL,
  "schema_version" integer NOT NULL,
  "event_id" text NOT NULL,
  "dedupe_key" text NOT NULL,
  "event_type" text NOT NULL,
  "source" text NOT NULL,
  "source_event_id" text NOT NULL,
  "event_time_utc" text NOT NULL,
  "observed_at_utc" text NOT NULL,
  "ingested_at_utc" text NOT NULL,
  "symbols" text[] DEFAULT ARRAY[]::text[] NOT NULL,
  "sectors" text[] DEFAULT ARRAY[]::text[] NOT NULL,
  "source_url" text,
  "payload_json" jsonb NOT NULL,
  "status" text NOT NULL,
  "attempt_count" integer DEFAULT 0 NOT NULL,
  "last_error" text,
  "processed_at_utc" text,
  "lease_owner" text,
  "lease_expires_at_utc" text,
  "next_attempt_at_utc" text,
  "created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "agent_event_records_event_id_uidx" ON "agent_event_records" USING btree ("event_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "agent_event_records_dedupe_key_uidx" ON "agent_event_records" USING btree ("dedupe_key");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_event_records_status_retry_idx" ON "agent_event_records" USING btree ("status", "next_attempt_at_utc");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_event_records_event_time_idx" ON "agent_event_records" USING btree ("event_time_utc");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "agent_event_case_records" (
  "id" serial PRIMARY KEY NOT NULL,
  "schema_version" integer NOT NULL,
  "case_id" text NOT NULL,
  "scope_type" text NOT NULL,
  "scope_key" text NOT NULL,
  "symbols" text[] DEFAULT ARRAY[]::text[] NOT NULL,
  "sectors" text[] DEFAULT ARRAY[]::text[] NOT NULL,
  "anchor_event_id" text NOT NULL,
  "evidence_json" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "first_event_time_utc" text NOT NULL,
  "last_event_time_utc" text NOT NULL,
  "last_observed_at_utc" text NOT NULL,
  "updated_at_utc" text NOT NULL,
  "assessment_status" text NOT NULL,
  "causal_status" text NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "agent_event_case_records_case_id_uidx" ON "agent_event_case_records" USING btree ("case_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_event_case_records_scope_time_idx" ON "agent_event_case_records" USING btree ("scope_type", "scope_key", "last_event_time_utc");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_event_case_records_anchor_idx" ON "agent_event_case_records" USING btree ("anchor_event_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "forecast_ledger_events" (
  "id" serial PRIMARY KEY NOT NULL,
  "record_id" text NOT NULL,
  "forecast_id" text NOT NULL,
  "event_type" text NOT NULL,
  "recorded_at_utc" text NOT NULL,
  "schema_version" integer NOT NULL,
  "event_json" jsonb NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "forecast_ledger_events_record_id_uidx" ON "forecast_ledger_events" USING btree ("record_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "forecast_ledger_events_forecast_id_idx" ON "forecast_ledger_events" USING btree ("forecast_id", "recorded_at_utc");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "forecast_ledger_events_type_recorded_idx" ON "forecast_ledger_events" USING btree ("event_type", "recorded_at_utc");
