# AIMI Cloud SQL migrations

This directory contains the versioned SQL shadow-schema migration history used by the Drizzle configuration in `src/db/drizzle.config.ts`.

## Safety rules

- The JSON Event Store, Casebook, and Forecast Ledger remain authoritative.
- Migration `0000_aimi_shadow_contract` only adds a nullable legacy-event content hash and creates separate shadow tables. It does not copy, delete, rewrite, or backfill JSON data.
- Do not run this migration against the live Cloud SQL database until the user explicitly approves a migration window and the Cloud SQL connection path, backup/restore procedure, and schema parity have been verified.
- Never use the legacy mutable `forecast_ledger` table as a substitute for `forecast_ledger_events`.
- New shadow tables must remain unused by runtime workers until non-blocking dual-write, replay parity, and DB-unavailable isolation tests pass.

## Planned apply command (do not run without explicit approval)

`bunx drizzle-kit migrate --config=src/db/drizzle.config.ts`

## Rollback

No automatic rollback is provided. Before a future approved migration, take and verify a database backup. Since the migration is additive and shadow-only, rollback should be a separately reviewed operation after confirming the new tables contain no required data. Do not drop tables or columns automatically.
