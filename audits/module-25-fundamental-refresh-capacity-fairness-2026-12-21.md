# Module 25 — Fundamental deep-refresh capacity and resumable fairness (2026-12-21)

## Confirmed findings on main before remediation

- The scheduled weekly workflow invoked the deep refresh with a default limit of 60 (.github/workflows/fundamentals-vault-sync.yml); weekday shortlist defaulted to 12.
- The sync script's own fallback default was 40. The authenticated /api/fundamentals/sync-vault route capped a single deep request at 250.
- fetchScreenerBulkScreenSeed() can collect up to 500 distinct rows, but this is a shallow Screener screen seed. It is not equivalent to a BSE/NSE official quarterly deep refresh and does not establish 3–4 quarter completeness.
- Weekly deep target selection used the first N liquid rows after filtering needsFundamentalRefresh. The liquid list is sorted by turnover/market cap. No durable per-symbol deep-attempt checkpoint was read or written in the weekly script or API route.
- vault_sync_meta.json contained lastDeepVaultSyncAtUtc: empty; the metadata field existed but the deep refresh path did not update it.
- The weekday shortlist had a separate session-attempt map and selected least-recently attempted names, but it marked every attempted symbol for that session regardless of whether the refresh succeeded. Failed weekday names therefore retry on a later session, not within the same session.
- The fundamental batch engine processes sequential chunks at concurrency 2 in the production refresh wrapper (the service hard-caps concurrency at 3 and applies an inter-chunk delay). No fixed 250-symbol ceiling exists in the service batch function itself; 250 was the HTTP route's per-request cap.

## Remediation on this branch

- Added server/fundamentalDeepQueue.ts with durable per-symbol attempt timestamps.
- Selection now prioritizes never-attempted eligible symbols, then the least-recently attempted symbols; stable ties preserve the existing liquidity ordering.
- Weekly script and API route process deep refreshes in 25-symbol chunks and persist the attempt checkpoint after each chunk. Failed names are checkpointed too, so they cannot monopolize every subsequent run while untouched names remain.
- Once the untouched backlog has been attempted, older failed/incomplete names naturally rotate back to the front for retry.
- The deep-refresh completion timestamp is now written to vault_sync_meta.json.
- Added focused tests for untouched-first ordering, stable tie ordering, retry rotation and durable checkpoint reload.

## Verification and limits

- CI must pass on the exact final PR head before merge.
- This change does not raise the weekly 60-symbol scheduled limit, weekday 12-symbol limit, or API 250-symbol request cap. It fixes fairness and resumability within the configured limits. Raising the schedule toward 500 requires a measured runtime/rate-limit trial against BSE/NSE/Screener and should not be inferred from the 500-row shallow seed.
- The 500-row seed remains secondary Screener data; official quarterly completeness continues to be determined by the existing provenance and quarter-integrity rules.
- No scanner selection rules, T1/T2/T3, Delivery A/B, scoring, formulas, risk vetoes, liquidity tiers, position limits, or trading rules changed.