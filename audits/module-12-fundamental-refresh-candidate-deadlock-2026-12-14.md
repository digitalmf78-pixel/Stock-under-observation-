# Module 12 — Fundamental refresh candidate deadlock audit (2026-12-14)

## Finding
The existing `POST /api/institutional-footprint/refresh-fundamentals` route selected its refresh queue from `before.selectedFinalCandidates`. The final allocator requires all of the following before a symbol can enter that list:
- `fundamentalCoverage === COMPLETE`
- `riskFundamentalsScore >= 8`
- `total100Score >= 65`
- Existing actionable-bucket, A/B delivery, no-veto, R:R, and position-allocation checks.

The refresh route then attempted to fetch official fundamentals only for those already-qualified final candidates. When official evidence was missing, the very condition that needed refresh prevented the refresh request from starting. This is a circular dependency in the data-refresh orchestration, not a reason to weaken the final stock-selection gate.

## Remediation
- Added `server/fundamentalRefreshCandidates.ts` as a separate, pure pre-refresh queue selector.
- The queue is sourced from the existing footprint records and limited to at most four current T1/T2 candidates.
- It preserves non-fundamental safety/technical prerequisites: A/B delivery eligibility, no veto, not a distribution trap, complete price-structure and breakout evidence, R:R >= 1:2, valid position quantity/capital, and T1/T2 eligibility.
- It uses the seven non-fundamental sub-scores as the technical subtotal. A subtotal of at least 55 is the lowest possible queue threshold because the existing final score gate is 65 and the fundamental component can contribute at most 10 points.
- The refresh endpoint still fetches official fundamentals only for this small queue, then rebuilds the footprint scan.
- Final allocation still calls the unchanged `selectAndAllocateFinalCandidates`; all original fundamental coverage, risk score, total score, actionable bucket, A/B, veto, R:R, and capital-allocation gates remain in force. No incomplete candidate is promoted to an entry.

## Tests added
- An incomplete-fundamentals candidate with sufficient technical subtotal is queued for refresh.
- Candidates below the 55-point technical reachability floor are excluded.
- Veto, non-A/B delivery, insufficient R:R, invalid sizing, missing price/breakout evidence, distribution trap, and non-T1/T2 candidates are excluded.
- Queue is ranked by technical subtotal and capped at four.
- A zero limit returns an empty queue.

## Changed files
- `server/fundamentalRefreshCandidates.ts`
- `server/fundamentalRefreshCandidates.test.ts`
- `server.ts`

## Scope and disposition
- This changes only which already-technically-qualified T1/T2 symbols are refreshed; it does not change scanner selection, scoring, thresholds, final eligibility, A/B rules, T1/T2/T3 classification, risk controls, or trade behavior.
- CI and tests must pass on the exact PR head before merge.
- A live official NSE XBRL fetch/parse and resulting per-metric evidence still need runtime verification. Frozen replay does not execute live network requests.
- Reload-button-to-GitHub-workflow correlation and deployed Google AI Studio runtime/configuration readiness remain OPEN.
- Module 12 remains IN PROGRESS until the live data path and deployed runtime evidence are verified.


## Post-merge main verification (2026-12-14)
- PR #90 merged to `main` as commit `44607318ad73c7187bcee29a44a1b7bca33b2221`.
- Exact-main CI run #1343 (`49226680978`) completed SUCCESS. Both jobs passed: `verify` and `module12-frozen-replay`.
- The verify job reports 639 tests: 638 passed, 0 failed, 1 skipped; Typecheck, Lint, production build, and production server-runner check completed successfully. Vite emitted a non-blocking large-chunk warning.
- The frozen replay artifact is attached to run #1343 (artifact `16723656528`; ZIP SHA-256 `7ab2b0a919d2632b6fa00c42a02aa615fc2b9387e608bf42728fb008d35ee27`). Evidence JSON SHA-256: `92b5bc11e18eaf392f0fdc8128f48d00977ec742ff3313e82e878d8be81a4638`.
- Replay source commit matches the merged main commit. Scope remains deterministic pre-analysis candidate pool only; V3/live quote-news enrichment was NOT RUN.
- Reference EOD: `2026-12-11`; universe 2,423; liquidity pass 1,171; fundamental pass 0; freshness pass 0; delivery A/B pass 0; pre-score pool 0; top 20 = 0.
- Selected and mixed first/repeat digests are identical; zero network attempts were recorded. Data continuity is COMPLETE: 220/220 validated sessions, no missing sessions, latest validated EOD 2026-12-11.
- These offline results prove deterministic replay and archive continuity only. They do NOT prove a live NSE XBRL request, successful filing parse, populated official metric evidence, refresh-button execution, or Google AI Studio deployment readiness.
- Open PR count checked after merge: zero.

## Remaining Module 12 gates
1. Exercise the deployed refresh endpoint with a current T1/T2 candidate that has a newly discovered official NSE XBRL filing; record the actual request outcome, HTTP result, filing URL, reporting basis/period, attempted-filing marker, per-metric provenance, and before/after cache evidence.
2. Verify the UI refresh action invokes the expected endpoint and displays the returned status without presenting missing/unverified metrics as verified.
3. Verify the same behavior in the user's Google AI Studio runtime after syncing the merged `main` commit.

Module 12 remains IN PROGRESS until these live-runtime gates are evidenced. No scanner rules or final selection gates are changed by this audit update.
