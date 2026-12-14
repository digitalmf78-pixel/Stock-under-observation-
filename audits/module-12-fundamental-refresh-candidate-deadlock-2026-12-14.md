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
