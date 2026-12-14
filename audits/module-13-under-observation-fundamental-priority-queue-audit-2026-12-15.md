# Module 13 — under-observation fundamental priority queue audit (2026-12-15)

## Scope

Inspect the existing scanner-to-fundamental collection handoff and determine whether scanner-passed / under-observation symbols are explicitly prioritized ahead of broad liquid-universe backfill. No application code, scanner selection rules, scoring, thresholds, liquidity gates, or trade behavior are changed.

## Source paths inspected

- `server/nsePipeline.ts`: `isTieredSwingStock()`, `isSymbolEligibleForFundamentalAudit()`, `getEligibleAuditSymbolSet()`, `getAuditCollectionTargets()`, `getMissingFundamentalCandidates()`, and `getLiquidSwingVaultTargets()`.
- `server/fundamentalRefreshCandidates.ts`: `selectFundamentalRefreshCandidates()`.
- `server/fundamentalVault.ts`: `buildFundamentalVaultSummary()` deep-quarter counters and `hasDeep4Q` logic.

## Findings

1. **The audit collection queue is tier-derived, not an explicit under-observation membership queue.** `getAuditCollectionTargets()` starts with `screenerRows.filter(isTieredSwingStock)`; `isTieredSwingStock()` accepts only TIER_1_READY, TIER_2_ACCUMULATION and TIER_3_RVOL_WATCH. Every scope, including `ALL`, remains restricted to those tiers. This may align with the current scanner tiers, but there is no independent reconciliation proving that every symbol the UI calls “under observation” is present in this tier set. Any watchlist/observation symbol outside those tiers is omitted.

2. **Queue ordering does not prioritize actual quarterly coverage gaps.** The current sort uses liquidityPass, tier order, whether `xbrlFilingCount > 0`, then average turnover. `xbrlFilingCount` is a filing-index count, not a count of successfully parsed, distinct, basis-consistent quarters. A symbol with one filing-index hit can rank ahead of a symbol with zero hits even if it has no usable quarterly history; neither 0/1/2/3 verified-quarter count nor missing metrics drive priority.

3. **The convenience missing-candidate queue is small by default.** `getMissingFundamentalCandidates()` delegates to the LIQUID tier-only queue and defaults to 25 symbols. This is not a complete under-observation coverage sweep and does not implement the user's accepted batch size of up to 500.

4. **A separate liquid-vault queue exists, but it is not an under-observation-first queue.** `getLiquidSwingVaultTargets()` selects from the supplied liquid screener rows and can include stocks beyond T1–T3. Its `MISSING_OR_DEEP_PENDING` condition treats `quarterlyHistory.length >= 4` as deep. It does not check unique quarter ends, same reporting basis, official filing provenance, exact quarterly duration, revision choice or required metric completeness. It is therefore unsuitable as the verified-quarter queue until those checks exist.

5. **Refresh-candidate helper is deliberately capped and technical-first.** `selectFundamentalRefreshCandidates()` filters technically qualified, non-vetoed records and defaults to four candidates. This helper is suitable for a small opportunistic refresh, not for a durable queue that drains every scanner-passed / under-observation symbol.

6. **Vault summary can overstate deep coverage.** `buildFundamentalVaultSummary()` sets `hasDeep4Q` from array length >= 4 and increments `deepVerifiedCount` when a broadly valid source exists plus that row-count check. Duplicate periods, mixed basis, secondary-only rows, incomplete metric rows or missing filing references are not rejected by this count. A valid source with fewer than four rows is also not necessarily included in `missingVerifiedCount`, so the coverage buckets do not form a reliable 0/1/2/3/4+ reconciliation.

7. **The current queue does not prove the requested 500-symbol batch behavior.** The inspected candidate helper defaults to four, the convenience queue defaults to 25, and the liquid-vault target method returns a list but does not itself provide a 500-item durable batch state machine. The existing full collection path's request counters and checkpoints were audited separately; those counters are not quarter-coverage outcomes.

## Severity

- **BLOCKER — no explicit under-observation membership reconciliation:** the app cannot prove every UI observation symbol enters the first-priority collection queue.
- **BLOCKER — priority is not based on verified quarter gaps:** filing-index hit count is used as a proxy, not 0/1/2/3/4+ verified-quarter coverage.
- **BLOCKER — four-row heuristic can skip incomplete symbols:** the liquid-vault pending queue and deep count can mistake duplicates/mixed-basis/unverified rows for completed coverage.
- **BLOCKER — current default queue sizes are not the requested complete 500-capacity batch:** helper defaults of 4 and 25 do not implement the agreed collection sweep.
- **WARNING — tier-only queue may be correct for some scanner views, but the exact “under observation” UI membership source has not been reconciled to it.

## Required implementation contract (when proceeding to code)

1. Build the target set from the exact scanner/UI under-observation membership source, then reconcile it against T1/T2/T3 and report any differences. Do not widen or alter scanner selection rules.
2. Put every under-observation symbol ahead of broad ₹5Cr+ backfill. Within that set, prioritize failed/incomplete coverage (0, 1, 2, 3 verified quarters), then retryable failures, while preserving deterministic symbol ordering.
3. Determine coverage from distinct canonical quarter ends with matching basis, accepted duration, latest valid revision, per-quarter official filing provenance and the required applicable metrics—not from `xbrlFilingCount` or array length.
4. Support a configurable batch size up to 500, with bounded concurrency, per-symbol status, retry classification and durable resume cursor. A batch request count is not a success count.
5. Keep per-symbol outcomes separate: 4 quarters verified; 3 quarters available; 1–2 incomplete; filing unavailable; unsupported; identity unresolved; fetch failed/retry pending; parse failed. Report counts that reconcile exactly to the target set.
6. Only expose a completed coverage state to Fundamental Vault / U-turn / Top Quality ranking after the per-quarter verification contract passes. Missing/unsupported values must not act as positive evidence.
7. Preserve existing scanner tiers, scoring, thresholds, delivery/liquidity rules and trade behavior.

## Validation status

- Source inspection: PASS for the queue and vault summary paths listed above.
- UI “under observation” membership reconciliation: NOT VERIFIED.
- Verified-quarter-aware queue ordering: NOT IMPLEMENTED.
- Durable 500-capacity batch / per-symbol resume state: NOT IMPLEMENTED / NOT VERIFIED.
- Regression tests: NOT RUN.
- Application code/UI/scanner rules: UNCHANGED.
- CI/build: NOT RUN.
- PR/merge/main/Google AI Studio sync: NOT PERFORMED.

## Decision

This module identifies the next implementation blocker. Do not claim that scanner-passed stocks are fully covered or that a 500-stock batch is implemented. The next code step should first reconcile the exact under-observation UI symbol set with the queue source, then implement the per-symbol verified-quarter queue contract without changing stock-selection logic.


## UI membership reconciliation follow-up (2026-12-15)

The actual frontend labels and data handoff were inspected after the initial source pass:

- `src/components/ScreenerView.tsx` defines the **Any Swing** preset explicitly as “Tier 1 + Tier 2 + Tier 3 combined”. Its individual setup labels are T1 Breakout, T2 Accum and T3 Vol Watch. Thus, for the Screener's scanner-passed swing-tier set, the visible membership is T1/T2/T3.
- `server/nsePipeline.ts`'s `isTieredSwingStock()` calls `getEffectiveScreenerTier()` and accepts exactly TIER_1_READY, TIER_2_ACCUMULATION and TIER_3_RVOL_WATCH. `getEligibleAuditSymbolSet()` and `getAuditCollectionTargets()` both use this predicate.
- This establishes that the audit queue's *tier eligibility rule* matches the Screener's Any Swing tier definition. The earlier warning that the tier set had not been reconciled is therefore narrowed: the tier definitions match; a live row-by-row count/reconciliation still cannot be asserted from source inspection alone because the repository inspection does not run the deployed scanner data.
- The app's separate **Starred Watchlist & U-Turn Alerts** is not the same membership set. `server/watchlistStore.ts` persists manually starred symbols in `data/research/watchlist.json`; `buildWatchlistResponse()` joins those symbols to available Screener rows and derives U-Turn alerts. `src/App.tsx` passes this starred set to Screener and Swing Radar only for star toggles/indicators. The Fundamental audit queue does not load or union these manual stars.
- Therefore do not silently describe manual starred symbols as scanner-passed. For this delivery, keep the primary required collection set as the scanner's T1/T2/T3 Any Swing set. A manually starred symbol outside T1/T2/T3 should not be auto-promoted into the scanner-passed queue unless the product requirement is explicitly expanded.

### Corrected disposition

- **PASS — source-level tier membership definition matches:** Screener Any Swing = T1 + T2 + T3; fundamental audit eligibility uses the same three effective tiers.
- **BLOCKER — no live membership count reconciliation:** cannot state how many current scanner-passed symbols are missing from the queue without a deployed data snapshot/runtime run.
- **BLOCKER — verified-quarter gap prioritization remains absent:** current queue order still uses liquidity, tier, filing-index count and turnover, not verified 0/1/2/3/4+ quarter coverage.
- **BLOCKER — four-row heuristic and durable 500-capacity batch remain unresolved.**
- **OUT OF SCOPE unless user explicitly asks:** manually starred Watchlist-only symbols that are not scanner-passed T1/T2/T3.

No code, UI, scanner rules, tests, CI, PR, merge, or Google AI Studio sync changed in this follow-up.
