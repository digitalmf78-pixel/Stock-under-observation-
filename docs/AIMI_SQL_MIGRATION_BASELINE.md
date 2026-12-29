# AIMI SQL migration baseline and adoption contract

## Current migration scope

`drizzle/0000_aimi_shadow_contract.sql` is an **incremental shadow-schema migration**, not a fresh-database bootstrap. It expects these pre-existing base tables in the active schema:

- `users`
- `aimi_events`
- `casebook_entries`
- `forecast_ledger`
- `worker_checkpoints`

The migration now performs a read-only catalog preflight before its first `ALTER TABLE`. If any prerequisite is absent, it stops with SQLSTATE `42P01` and names the missing tables. It does not create, alter, or seed the missing base tables.

## Existing database adoption

For an already provisioned database, an operator must independently verify that all five tables and their expected columns, constraints, indexes, ownership, and schema namespace match the application's existing baseline before marking the legacy baseline as adopted and applying the AIMI shadow migration.

The repository currently does not contain a complete authoritative base-schema migration, so this document is not permission to mark an arbitrary database as adopted. Capture and review the exact existing schema first. The currently reported Cloud SQL table names are user-reported context, not a fresh live schema inspection.

## Fresh database

A new/empty database is intentionally blocked by the preflight. Do not run the incremental migration there. A separate, complete baseline migration must be authored and reviewed against the full application schema before fresh-database bootstrap can be supported. It must not be inferred from the five prerequisite table names alone.

## Operational safety

- No live database query, migration, backfill, or write was performed as part of this change.
- Do not execute the migration against the user's Cloud SQL instance without explicit approval.
- JSON remains authoritative; SQL remains shadow-only until separately verified.
- Never mark a migration as applied or create a fake Drizzle journal baseline without a verified schema match.
