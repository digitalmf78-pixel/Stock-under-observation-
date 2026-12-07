# NSE V8 Audit Progress

This file is the persistent audit ledger. Update it after each isolated module audit/fix so completed work is not needlessly re-audited.

## Rules
- Audit one logical module at a time.
- Do not change thresholds, selection rules, or add features without explicit approval.
- Record exact files, findings, tests, status, and commit SHA.
- Re-audit a completed module only if its source/dependency changes, a regression points to it, or the user explicitly requests it.
- Keep ECMS out of scope until NSE V8 scanner is stable and the user approves moving to ECMS.

## Current scope
- Product: NSE V8 scanner only
- Branch: main
- Starting source revision inspected: `f0c60a97ae42d35e5529b61185b725d60786fcbd`
- Current module: NSE Universe / EQ Mainboard eligibility
- Status: Module 1 AUDITED (logic review); Module 2 IN_PROGRESS. Audit-only; no scanner logic changed.

## Module register

| Order | Module | Status | Notes |
|---:|---|---|---|
| 1 | NSE Universe / EQ Mainboard eligibility | AUDITED (logic review) | Shared EQ eligibility gate verified across screener/signals/snapshot; Mainboard exclusion tests pass in latest CI. No scanner logic changed. Full green CI remains blocked by unrelated WATCH vs SKIP regime test. |
| 2 | Bhavcopy data quality / history | IN_PROGRESS — FINDINGS | Validation/continuity logic is extensive and covered by tests. Two storage safeguards need attention: direct NSE downloader lacks a 50 MB file-size cap; GitHub archive workflow has no 220-session retention/pruning step, so repository archive can grow indefinitely. No code changed. |
| 2 | Bhavcopy data quality / history | NOT_STARTED | |
| 3 | Delivery A/B | NOT_STARTED | |
| 4 | RVOL / Volume | NOT_STARTED | |
| 5 | Liquidity / Turnover | NOT_STARTED | |
| 6 | EMA / Technical Structure | NOT_STARTED | |
| 7 | Market Regime / Sector Strength | NOT_STARTED | |
| 8 | T1 / T2 / T3 classification | NOT_STARTED | |
| 9 | Final Swing Selection / Ranking | NOT_STARTED | |
| 10 | Entry / SL / Target / R:R | NOT_STARTED | |
| 11 | Capital Allocation / Paper Trading | NOT_STARTED | |
| 12 | Dashboard / Data Refresh | NOT_STARTED | |
| — | Fundamentals / Deep Dive | DEFERRED | Review after NSE V8 core scanner stabilizes |
| — | ECMS | OUT_OF_SCOPE | Explicitly deferred by user |

## Module 1 — NSE Universe / EQ Mainboard eligibility

### Initial source review
Inspected:
- `server/nsePipeline.ts`
- `server/deliveryClassifier.ts`
- `server/regimeAndUniverse.test.ts`
- `tests/nsePipeline.test.ts`
- `src/utils/screenerDisplay.ts`
- `src/components/ScreenerView.tsx`

Initial observations (not final findings):
- Final eligible series is explicitly `EQ`; `BE/BZ` are retained in history but excluded from the final EQ selection.
- `SM/ST`, unknown and conflicting series are intended to fail closed.
- `getT2TExclusionWatch()` separately exposes BE/BZ rows as excluded.
- Existing tests cover EQ, BE/BZ, ETF, SME, REIT, InvIT, unknown, conflict, missing series, and some metadata-only cases.
- Main eligibility predicate is `isVerifiedMainboardEquity()`; ETF/non-equity exclusion is handled by `isEtfOrFundSymbol()`.
- Predicate currently accepts several forms of supporting metadata (explicit instrument type, sector/coverage/market-cap, or corporate filing support). These evidence combinations and false-positive/false-negative risks still need full review.
- No scanner source logic has been changed in this audit.
- Reviewed all discovered predicate call sites: `getExpectedSignalUniverseForEodDate`, `getExpectedUniverseCountsByDate`, historical/generated signal merge, screener row builder, and T1/T2 snapshot all invoke the same `isVerifiedMainboardEquity` gate.
- Latest CI run after adding this ledger: run `47847366157` on ledger commit `ac19f37f54bf68660723d4dd477234e2ceafc359`; Typecheck PASS, Lint PASS, unit/regression tests FAIL, build SKIPPED. Result: 305 tests, 302 pass, 1 fail, 2 skipped.
- The remaining failure is `server/regimeAndUniverse.test.ts:346`: expected `WATCH`, actual `SKIP` in the market/sector gating test. The Mainboard universe test in the same suite passes. This is not yet proven to be a universe-filter defect; investigate in the relevant regime/filter module rather than changing universe eligibility speculatively.
- Earlier signal-session count mismatch is not present in this latest run; do not carry it forward as a current failure.

### Pending checks
- Inspect complete series token sets and bhavcopy ingestion/conflict behavior.
- Verify every entry path into screener rows, signal generation, persisted signal merge, and bot selection applies the same eligibility gate.
- Review ETF/fund/REIT/InvIT/SME/rights-entitlement detection for false positives and false negatives.
- Verify the treatment of BSE-only evidence when an NSE EQ row exists.
- Inspect test fixture completeness and run focused + full regression/build checks if execution access is available.
- Confirm latest CI status for the inspected source revision. Latest run details recorded above.
- Finish detailed review of `hasSectorOrCoverage` and corporate-filing support evidence; ensure BSE evidence cannot qualify a symbol without NSE EQ evidence (existing unit test covers BSE-only rejection).
- Add/execute focused cases for ETF false positives/false negatives, suffix-pattern boundaries, stale latest-series handling, and duplicate/conflicting series ingestion.
- Obtain a focused test run and clean full CI/build before marking this module TESTED.

### Completion record
- Status: AUDITED (logic review); no code fix required based on reviewed cases.
- Mainboard-specific tests in CI run `47847366157` passed, including valid EQ acceptance, ETF/SME/REIT/InvIT/RE/unknown rejection, signal and T1/T2 leakage checks, BE/BZ separation, missing/conflicting series handling, and SME series rejection.
- Overall CI is not green: 302 passed, 1 failed, 2 skipped; remaining failure is a separate market/sector regime test expecting WATCH but receiving SKIP.
- No scanner source logic changed.
- Limitation: current classification combines NSE bhavcopy series with fundamental/provider and symbol-pattern evidence; no independent live NSE security-master snapshot was validated in this audit. Revisit only if a false-positive/false-negative is observed or source rules change.
- Last inspected source revision: `ac19f37f54bf68660723d4dd477234e2ceafc359`.


## Module 2 — Bhavcopy data quality / history

### Reviewed
- `server/liveFetcher.ts`: CSV validation, file validation/cache, archive continuity audit, date calendar, direct NSE download/repair, 200/220-session backfill and latest catch-up.
- `server/githubBhavcopyReader.ts`: GitHub archive hydration, max 220 downloaded files, 50 MB read-side file cap, CSV revalidation and atomic local writes.
- `server/githubBhavcopyArchive.ts`: authenticated workflow dispatch.
- `scripts/sync-bhavcopy-archive.ts`: retry loop and 200-session continuity requirement.
- `.github/workflows/bhavcopy-archive.yml`: scheduled/manual archive workflow and commit/push.
- `server/bhavcopyValidation.test.ts`, `server/githubBhavcopyArchive.test.ts`: validation and dispatch coverage.

### Positive findings
- Rejects empty/HTML payloads, missing/duplicate headers, missing required columns, duplicate symbol-series rows, filename/DATE1 mismatch, mixed internal dates, invalid OHLCV/turnover and out-of-range delivery percentage.
- Default validation requires at least 100 rows and valid numeric/delivery rows.
- Archive audit checks canonical filenames, duplicate internal dates, missing NSE sessions, invalid files, and recent continuity.
- Catch-up attempts missing/invalid dates across archive plus recent lookback; backfill target defaults to 220 sessions (minimum 200).
- GitHub reader revalidates downloaded CSVs, uses temporary file + rename, limits archive hydration to latest 220 files and rejects files above 50 MB.
- Scheduled workflow is 13:45 UTC (19:15 IST), Mon–Sat, plus manual dispatch; it checks continuity and retries four times at five-minute intervals.

### Findings requiring a decision/fix
1. **50 MB cap is not applied consistently.** `githubBhavcopyReader.ts` rejects remote/local files above 50 MB, but `downloadAndValidateBhavcopyForDate()` in `liveFetcher.ts` reads the full NSE response into memory, validates it, and writes it without checking byte size. This means the direct NSE download path can create a file exceeding the user's 50 MB per-file limit.
2. **No archive retention/pruning.** `scripts/sync-bhavcopy-archive.ts` syncs and audits; `.github/workflows/bhavcopy-archive.yml` stages every file under `data/cache/delivery/` and commits new/repaired files, but no step deletes sessions older than the retained 220-session window. The reader downloads only 220 latest files, but the GitHub repository itself can continue accumulating older files.
3. **Potential large-response memory use.** Direct downloader uses `response.text()` / buffers before validation. A strict byte limit should be enforced before writing; ideally avoid unbounded response accumulation. This overlaps finding 1 and should be handled with it.

### Pending
- Inspect remaining continuity-audit calculation and calendar edge cases.
- Review tests for missing-session repair, invalid-file repair, 220-session behavior, and retention.
- After approval, implement only the two storage safeguards, add focused tests, then run regression and CI.
- Do not delete existing archive data until a safe 220-session retention policy is approved; retain at least the newest 220 validated trading sessions.

### Current status
- Status: IN_PROGRESS — no code changes.
- Latest inspected source revision: `29738da0c2c06e52091732f04afda5281209492e`.
- Tests: relevant validation/dispatch suites exist; this audit did not execute tests locally. Latest CI run overall was 302 pass, 1 fail, 2 skipped; the failed test is unrelated market/sector WATCH vs SKIP.
