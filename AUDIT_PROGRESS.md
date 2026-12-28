# NSE V8 Audit Progress

This file is the persistent audit ledger. Update it after each isolated module audit/fix so completed work is not needlessly re-audited.

## Rules
- Audit one logical module at a time.
- Do not change thresholds, selection rules, or add features without explicit approval.
- Record exact files, findings, tests, status, and commit SHA.
- Re-audit a completed module only if its source/dependency changes, a regression points to it, or the user explicitly requests it.
- Keep ECMS out of scope until NSE V8 scanner is stable and the user approves moving to ECMS.

## Current scope
- Product: NSE V8 scanner only; ECMS remains out of scope until NSE V8 is stable and the user approves.
- Main branch is active. PR #43 was explicitly merged by user request at squash merge commit `154add8ca297c70aae99eec2b6610b197f295304`.
- Post-merge Full CI #930 (run `48285621773`) completed SUCCESS on the merge commit. Security Master snapshot validation, Typecheck, Lint, all unit/regression tests, and application Build all completed SUCCESS.
- A subsequent main-branch Full CI #931 (run `48286215729`) also completed SUCCESS; its verify job confirms snapshot validation, Typecheck, Lint, unit/regression tests, and Build all SUCCESS.
- Security Master Refresh #3 (run `48285621798`) completed SUCCESS; refreshed main snapshot contains 3,020 records (equity 2,644; ETF 368; REIT 3; InvIT 5).
- Current module: Module 12 — Dashboard / Data Refresh. Repository code checks are green through prior merged PRs; latest consolidated ledger commit CI is still running at run `48750522738` as of this checkpoint. Runtime Reload-to-GitHub archive-dispatch proof remains OPEN. Google AI Studio has NOT been synced.
- Module 12 remaining gates: (1) full same-input candidate-universe numerical replay, (2) complete offline replay isolation/network guard, (3) app-triggered Reload response correlated to a workflow_dispatch run and resulting archive commit, and (4) deployed Google AI Studio runtime readiness. The two limited core-tier T3_RVOL_WATCH-to-NONE changes were explicitly ACCEPTED by the user on 2026-12-10; do not ask for that decision again. Full content scan of all 220 archived CSVs PASSes the audited structural/date/key/core-numeric checks; this was an independent read-only scan, not an invocation of the repository TypeScript validator.
- The archive workflow `.github/workflows/bhavcopy-archive.yml` is active and configured for scheduled + manual runs. Scheduled run `48731211705` completed SUCCESS on 2026-12-11, including download/validation and GitHub persistence steps; it retained 220 validated sessions from 2026-01-20 through 2026-12-10 and committed archive retention as `433639c9e8038916efed59db1cba64b7ea88e591`. This proves the scheduled workflow path, NOT the app-triggered Reload dispatch path. No app-correlated workflow_dispatch run/commit is evidenced.
- No Google AI Studio sync has been performed. Do not tell the user to sync until runtime configuration/health and archive persistence are independently verified.
 
## Module register

| Order | Module | Status | Notes |
|---:|---|---|---|
| 1 | NSE Universe / EQ Mainboard eligibility | FIX VERIFIED — CI GREEN | Official NSE Equity/ETF/REIT/InvIT master is persisted and mandatory; only verified EQ Mainboard rows qualify; missing/stale/invalid master and conflicting/unsupported series fail closed. |
| 2 | Bhavcopy data quality / history | FIX VERIFIED — CI GREEN | 50 MiB download/local validation cap and guarded 220-session retention verified; full CI green. |
| 3 | Delivery A/B | FIX VERIFIED — CI GREEN | Core safeguards plus source-validated Delivery % UI paths and archive-unavailable evidence consistency are verified on PR #43. Existing 75% quantity-baseline coverage unchanged. |
| 4 | RVOL / Volume | FIX VERIFIED — CI GREEN | Follow-up fixes for invalid/conflicting OBV rows, invalid rolling/anchored VWAP evidence, and malformed OHLC Volume Profile candles merged in PR #35; full CI PASS. |
| 5 | Liquidity / Turnover | FIX VERIFIED — CI GREEN | Paired volume/turnover consistency, duplicate source agreement, expected NSE calendar + missing/invalid file blocking, and verified listing-date requirement for adaptive IPO window are tested and merged. Thresholds verified consistent: ₹1.5 Cr minimum, ₹3 Cr MODERATE, ₹10 Cr STRONG. |
| 6 | EMA / Technical Structure | FIX VERIFIED — CI GREEN | Standard-period sample sizes, Bhavcopy-only EMA200, strict ATR OHLC validation, unknown/conflicting-series exclusion, flat-close volume handling, and selected-series EMA/RSI integration verified. |
| 7 | Market Regime / Sector Strength | FIX VERIFIED — CI GREEN | Independent 3-valid-observation minimum for A/D and 5D return; insufficient evidence remains UNKNOWN. |
| 8 | T1 / T2 / T3 classification | FIX VERIFIED — CI GREEN | Current tier recomputation, source evidence consistency, Delivery A/B display categories, liquidity N/A semantics, and selected-series Stock Detail RVOL display verified. |
| 9 | Final Swing Selection / Ranking | FIX VERIFIED — CI GREEN | Pre-score candidate count, successfully analyzed count, displayed strict-pass count, fundamental hard-gate wording/evidence counts, and filter-chip overflow visibility corrected; ranking formulas and ordering unchanged. |
| 10 | Entry / SL / Target / R:R | FIX VERIFIED — CI GREEN | EOD signal target R:R basis aligned to Entry Zone High; action-plan R:R uses actual stop distance with stable rounding; risk prefill/results fail closed; BotView risk sizing reachable, accurately labeled, and quarantined for unverified seams; Quick Paper BUY target/level guards and source labels corrected. No stock-selection thresholds or scoring rules changed. | |
| 11 | Capital Allocation / Paper Trading | FIX VERIFIED — CI GREEN | Entry-price provenance, BUY sizing/exposure checks, SELL metrics, client restore allocation enforcement, strict persisted-record validation, vault P&L recomputation, daily realized-vs-open-MTM UI semantics, and Profit Factor zero-loss semantics verified on exact code head 54f9b878. Explicit-quantity allocation behavior preserved. | |
| 12 | Dashboard / Data Refresh | IN_PROGRESS — CODE CI GREEN; RUNTIME GATE OPEN | Reload refresh wiring and dependent-tab refresh behavior reviewed; Bhavcopy repository URL normalization, strict date validation, and 18:00 IST EOD boundary have exact-head regression coverage and Full CI PASS. Runtime deploy/reload/archive dispatch result still unverified. |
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
- Historical CI run `47847366157` failed on the WATCH fixture; that fixture defect was corrected in a test-only commit. Latest verification runs `47856819301` (source/test commit `d997f397ff38aef0a534b549587f48eb9b1f5b93`) and `47856864775` (ledger commit `a7a5c527d551beb4f5948bb95d8d7ee3c5ad539`) both completed SUCCESS.
- The remaining failure is `server/regimeAndUniverse.test.ts:346`: expected `WATCH`, actual `SKIP` in the market/sector gating test. The Mainboard universe test in the same suite passes. This is not yet proven to be a universe-filter defect; investigate in the relevant regime/filter module rather than changing universe eligibility speculatively.
- Earlier signal-session count mismatch is not present in this latest run; do not carry it forward as a current failure.

### Additional data-provenance finding — Mainboard / ETF classification
- NSE's official Legend of Series explicitly defines `EQ` as fully paid equity shares **and ETFs**, not ordinary shares alone. The official NSE Securities Available for Trading page publishes separate Equity and ETF CSV files:
  - Legend: https://www.nseindia.com/static/market-data/legend-of-series
  - Securities available for trading: https://www.nseindia.com/static/market-data/securities-available-for-trading
  - ETF security list linked by NSE: https://nsearchives.nseindia.com/content/equities/eq_etfseclist.csv
- Current repo does not contain an NSE security-master / ETF master snapshot. The current `fundamental_metrics.csv` header has no `InstrumentType` field; in the current repository snapshots, `live_fundamental_overrides.json` has 3,019 records with 0 `instrumentType` values, and `indian_fundamentals_cache.json` has 726 records with 0 `instrumentType` values. Therefore the current live universe mostly relies on symbol/company-name pattern exclusions rather than an authoritative NSE instrument classification.
- `isEtfOrFundSymbol()` does reject many known ETF/fund/REIT/InvIT patterns, but pattern matching is not a complete substitute for the NSE ETF/security master. This leaves a risk that an EQ-series ETF with an unfamiliar symbol/name could enter the scanner if other supporting metadata is present.
- Additional provenance issue: `loadFundamentals()` populates `multiYearCsvSymbols` from `IncomeQuarterPeriodsAvailable` before checking whether the row is Yahoo-only. The current `fundamental_metrics.csv` contains 892 rows, all Yahoo-sourced; 780 contain older period entries. `isVerifiedMainboardEquity()` later treats membership in `multiYearCsvSymbols` as corporate-filing support. This is not proof that a current false-positive exists, but the evidence path is mislabeled/over-broad and should not be treated as verified filing evidence.
- No production logic changed during this read-only finding. A robust fix would ingest the official NSE security/ETF master and fail closed for unresolved instrument classification; this changes eligibility and needs explicit approval before implementation.

### Additional finding — unsupported same-day series does not trigger a conflict
- `parseBhavcopyFileIntoHistory()` adds only the hard-coded `COMPETING_BOARD_SERIES` set (`EQ, BE, BZ, SM, ST`) to the conflict tracker; the literal unknown tokens are tracked separately.
- An unrecognized but non-empty series code (for example a future/new code) is not added to either conflict tracker. It is ignored as a row, while a same-symbol `EQ` row from that date can still become the accepted latest series and enter history.
- A single unsupported series alone is correctly rejected by the EQ allowlist; the uncovered case is unsupported-series + EQ on the same symbol/date. Existing tests cover unsupported alone and known conflicts, not this mixed case.
- This is a fail-closed gap if NSE introduces a new instrument/board series or the archive contains a malformed series code. Add a regression case and consider treating any non-empty unsupported series coexisting with EQ as a conflict. No source change made pending complete edge-case review / approval.

### Additional finding — duplicate same-series rows are silently first-wins
- In `parseBhavcopyFileIntoHistory()`, after the first accepted `EQ` row for a symbol/date is stored in `seenToday`, a later same-symbol `EQ` row is skipped by `if (prev && prev.series === 'EQ' && series !== 'UNKNOWN') continue`.
- This does not compare OHLC, previous close, volume, turnover, trade count, or delivery values. Exact duplicate rows and materially conflicting duplicate rows are treated identically; the first row silently wins.
- If an archive is malformed or contains duplicate conflicting records, the scanner can calculate indicators from an arbitrary first row instead of flagging the session/symbol as invalid. No evidence yet that the current archive contains such a duplicate; this is a code-path risk.
- Required test coverage: exact duplicate should be handled deterministically; conflicting same-series duplicates should be flagged and excluded from valid signals/universe calculations rather than silently accepted. No production source change made.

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

### Additional finding — Yahoo-only period metadata is misused as filing support
- In `loadFundamentals()`, `multiYearCsvSymbols.add(sym)` currently runs from `IncomeQuarterPeriodsAvailable` before the row's source is classified as Yahoo-only.
- The current `data/inputs/fundamental_metrics.csv` snapshot has 892 data rows, all Yahoo-sourced; 780 rows contain older period entries. Those rows are not official filing evidence.
- Later, `isVerifiedMainboardEquity()` treats `multiYearCsvSymbols.has(symbol)` as corporate-filing support. Thus Yahoo-only historical-period metadata can satisfy the filing-support branch despite no official filing. This is an evidence-provenance defect; the actual count of wrongly admitted current securities has not yet been established.
- The same predicate also accepts provider sector metadata as support. Provider sector can be useful descriptive data, but it is not an authoritative NSE instrument classification.
- No production logic changed. Correcting the Yahoo filing-support leak and adding an authoritative NSE security/ETF master are eligibility changes; keep them pending explicit approval and focused regression tests.

### Approved fix 1 — Yahoo-only historical periods cannot prove filing support
- User approved the four Module 1 corrections on 2026-12-07.
- Source fix committed in `d04d04bc0a9796b2f7afaf2cac9bb154a0b926ad`: `IncomeQuarterPeriodsAvailable` can add a symbol to `multiYearCsvSymbols` only when the CSV row is not Yahoo-sourced and its declared source label is one of the explicitly recognized Indian official filing sources (`NSE XBRL`, `BSE official filing`, or `NSE official shareholding XBRL`). Yahoo/YFinance period metadata no longer establishes corporate-filing support or seasoned-company status.
- Regression test committed in `02ff02937b073e43f777739b62b238425745246a`: Yahoo-only historical periods are rejected as support, while recognized NSE XBRL historical periods retain the existing filing-support path.
- No scanner score, technical threshold, delivery rule, position sizing, or other module was changed.
- Status: FIX + REGRESSION TEST COMMITTED — CI VERIFICATION PENDING. Do not mark verified until the CI run for the test commit is complete and green.

### Completion record
- Status: NOT COMPLETE — EDGE-CASE AUDIT IN PROGRESS. The original logic review and baseline tests passed, but the later source-provenance findings above invalidate the earlier “no code fix required” completion statement.
- Mainboard-specific tests in CI run `47847366157` passed for the listed fixtures; those fixtures do not cover Yahoo-only period metadata as filing support or unknown EQ-series ETF classification.
- Latest full CI run `47859965540` is still running on source revision `c09e5fe960576d90646c41e2c6ca0ef3632033c8`: Typecheck PASS, Lint PASS, unit/regression tests in progress, build pending. Do not treat as green yet.
- No scanner source logic changed during this Module 1 review.
- Last inspected source revision: `c09e5fe960576d90646c41e2c6ca0ef3632033c8`.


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

### Fixes implemented
1. `MAX_BHAVCOPY_FILE_BYTES` set to 50 MiB. Direct NSE fetch and fallback fetch now check Content-Length and stream with a hard byte cap before writing; IPv4 HTTP path caps raw bytes and limits decompressed output. Local `validateBhavcopyFile()` rejects existing files above 50 MiB before reading them (`FILE_TOO_LARGE`). GitHub archive reader already enforced the same 50 MiB boundary.
2. `pruneBhavcopyArchiveToLatestSessions()` only deletes canonical Bhavcopy filenames older than the oldest of the latest 220 expected trading sessions, and only if all 220 sessions validate, latest expected date equals latest validated date, and recent continuity is complete. Unrelated operational files are untouched. If fewer than 220 validated sessions exist or any window gap exists, pruning returns a skip result and deletes nothing.
3. Workflow script invokes guarded retention only after recent archive continuity is complete; workflow uses `git add -A data/cache/delivery/` so verified deletions are committed.

### Tests added
- Reject oversized NSE response based on Content-Length before file write.
- Reject an existing local file larger than 50 MiB before reading.
- Prune exactly three older files from a 223-session complete archive, retain 220 sessions and unrelated state file.
- Refuse pruning when only 219 validated sessions exist.

### Workflow / deletion-path verification
- Inspected `.github/workflows/bhavcopy-archive.yml`: scheduled and manual workflow both run `scripts/sync-bhavcopy-archive.ts`; persistence uses `git add -A data/cache/delivery/`, so verified file removals are included in the commit and push.
- Inspected `scripts/sync-bhavcopy-archive.ts`: it calls retention only after recent archive continuity is complete.
- Inspected `pruneBhavcopyArchiveToLatestSessions()`: it independently verifies the complete latest 220 expected trading sessions, validates every date in that window, checks latest expected date equals latest validated date, and checks recent continuity before deleting. It deletes only canonical Bhavcopy filenames older than the retention boundary; unrelated operational files are not targeted.
- If 220-session evidence is incomplete, the function returns `pruned: false` with no removals. The script logs this result and exits without deleting files. This is conservative: it may retain extra history, but cannot prune on insufficient evidence.
- Tests verify 223 complete sessions prune exactly 3 old files, retain 220, preserve the unrelated state file, and refuse deletion with only 219 validated sessions.
- No live archive deletion has been executed by this chat.

### Current status
- Status: FIX AND RETENTION GUARDS VERIFIED — CI GREEN.
- Source commit: `8d1f2285517bf1e6a87719bb80146d90182d570c`; the complete 50 MiB / 220-session implementation is covered by the passing CI tree.
- Historical CI run `47854798492` was from an earlier intermediate commit and is not the verification basis. Latest relevant passing CI run `47858630021` includes the later source, tests, and audit ledger.


## CI failure investigation — Market / Sector WATCH fixture

- Investigated the remaining failure at `server/regimeAndUniverse.test.ts` ("passes valid market & sector gates cleanly..."): Market and Sector gates were PASS, but the test expected WATCH and received SKIP.
- Root cause in the test fixture: its synthetic GOOD* prices rose by a fixed +0.4 every session. That monotonic series drives Wilder RSI(14) to 100, outside the production constructive RSI band of 45–78; the fixture therefore did not represent a valid WATCH candidate. This is a test-data defect, not evidence that the production gate should be weakened.
- Applied a test-only correction in commit `d997f397ff38aef0a534b549587f48eb9b1f5b93`: synthetic GOOD* prices now retain an upward trend with realistic pullbacks, targeting RSI within the existing valid band. Production scanner logic, thresholds, and selection rules were not changed.
- Status: FIX APPLIED — CI GREEN. Run `47856819301` on `d997f397ff38aef0a534b549587f48eb9b1f5b93` and run `47856864775` on ledger commit `a7a5c527d551beb4f5948bb95d8d7ee3c5ad539` both succeeded. The source run reports 309 tests: 307 pass, 0 fail, 2 skipped; typecheck, lint, and Vite production build all pass. Vite emitted a large-chunk warning; it did not fail the build.
- Data-integrity rule reaffirmed: missing, stale, conflicting, invalid, or insufficient evidence must never be upgraded to PASS/WATCH; fail closed and retain explicit WAIT/SKIP reason.


## Module 7 — Market Regime / Sector Strength (initial audit)

### Reviewed
- `server/nsePipeline.ts`: EOD market and sector breadth aggregation and per-symbol market/sector status assignment.
- `server/breadthCalculator.ts` and `server/breadthAndNifty.test.ts`: shared market/sector breadth calculations and test expectations.
- `server/regimeAndUniverse.test.ts`: WATCH fixture root cause and correction.

### Confirmed behavior
- EOD regime aggregation uses the verified expected Mainboard universe and skips rows failing `isTradedPriceBar()`.
- Market A/D counts only valid positive/negative percentage changes; neutral or unavailable change is excluded from the A/D denominator.
- Market regime requires at least 5 A/D observations; otherwise status remains UNKNOWN (unless recent history is incomplete, then WAIT_FOR_DATA).
- Sector requires at least 3 traded rows in the sector, but its A/D denominator is only advancers + decliners, and its 5D return average uses only rows with a valid 5-session base close.
- Current sector PASS condition is breadth >=45% OR positive average 5D return.

### Finding — insufficient sector evidence could qualify PASS
- Previously, a minimum of 3 traded rows was checked even when current-day A/D changes or 5D return observations were missing. A single valid A/D observation or single valid 5D return could therefore satisfy the existing OR-based PASS condition.
- User approved a strict minimum of 3 valid observations independently for each evidence branch.
- Implemented in source commit `3d2c08bcfbd17c51c216d3017d5fd6dda1f1cb03`:
  - A/D breadth is evaluated only with at least 3 valid advancer + decliner observations.
  - 5D average return is evaluated only with at least 3 finite valid 5D return observations.
  - Either branch may independently support PASS only when its own sample minimum is met and its existing threshold is met.
  - FAIL is returned only when both branches have at least 3 valid observations and both fail their existing criteria.
  - If evidence is insufficient to prove PASS or FAIL, status is UNKNOWN; incomplete recent history remains WAIT_FOR_DATA.
  - Current-day percentage change and 5D return calculations now explicitly reject non-finite values; no fabricated or default observations are added.
- Added focused regression coverage in test commit `dbc098b1e3d7eab1a07f95a9409685a0396edd4e` for insufficient samples, independent valid branches, negative evidence, and non-finite/invalid values.
- No thresholds (45% breadth, positive 5D return), market regime rules, delivery rules, or unrelated scanner filters were changed.

### Status
- FIX VERIFIED — CI GREEN. Source commit `3d2c08bcfbd17c51c216d3017d5fd6dda1f1cb03`, focused tests commit `dbc098b1e3d7eab1a07f95a9409685a0396edd4e`, and ledger commit `4c43a03afdce530222e815f110e507b60cf7a114`.
- CI run `47858630021` succeeded on the ledger commit: Typecheck PASS, Lint PASS, 311 tests / 309 pass / 0 fail (2 skipped), Vite production build PASS. The existing Vite chunk-size warning remains non-fatal.
- No synthetic observations or defaults are added. Insufficient sector evidence remains UNKNOWN; incomplete recent history remains WAIT_FOR_DATA.

### CI verification — Module 1 regression fixes
- Latest source/test commit: `b147ad81ce7180401bee1550d57cf6c178b3dc15`.
- Root cause of the two remaining regression failures was isolated to malformed test CSV fixture delimiters: two fixtures used literal backslash-n sequences instead of actual newline characters. This prevented the official NSE XBRL CSV row from being parsed and caused the duplicate-EQ direct-parser test to observe an unrelated generated fixture row.
- Corrected only the two fixture delimiters in `server/regimeAndUniverse.test.ts`; no production eligibility logic or assertions were weakened.
- CI run `47865143593` completed SUCCESS: Typecheck PASS, Lint PASS, 311 tests PASS, 0 FAIL, 2 SKIPPED, Vite production build PASS.
- The Yahoo-only period metadata regression now passes, recognized NSE XBRL fixture remains recognized, duplicate EQ rows are tested against the intended isolated CSV content, and unsupported-series + EQ conflict tests pass.
- Approved fixes implemented:
  - Yahoo-only historical period metadata no longer counts as NSE corporate-filing evidence.
  - Conflicting same-day duplicate EQ rows are invalidated; exact duplicate rows remain deterministic.
  - Blank/unknown/unsupported same-day series alongside EQ are marked CONFLICT and price/delivery evidence is nulled.
  - Official NSE Equity, ETF, REIT and InvIT CSV masters are downloaded, validated and persisted to data/inputs/nse_security_master.json; Mainboard eligibility requires a fresh official snapshot and EQ series. Non-authoritative provider sector, market-cap, coverage, BSE mapping, or filing metadata cannot substitute for the official master.
  - The master is loaded on both synchronous and asynchronous pipeline startup paths. Missing, stale (>7 days), invalid-source, malformed or incomplete master data clears the map and causes Mainboard eligibility to fail closed.
- NSE master refresh workflow: .github/workflows/nse-security-master.yml, scheduled after market close (14:30 UTC, Monday–Saturday), manually dispatchable, and triggered when the sync/parser/workflow code changes. The workflow commits only the validated master file.
- Persisted official snapshot fetched 2026-12-07T16:38:43.060Z: Equity 2,651 (2,437 EQ / 174 BE / 40 BZ), ETF 368, REIT 4, InvIT 6; 3,029 records / 3,029 unique symbols; no duplicate symbol overlap; file size 524,511 bytes.
- Added explicit integration coverage for missing, stale, and invalid-source snapshots, plus isolated synthetic master fixtures for existing pipeline tests. No scanner thresholds, scoring, delivery rules, or T1/T2/T3 rules were changed.
- Relevant source commits include d04d04bc0a97 (Yahoo provenance), 408ecbd0b343 (duplicate EQ), 40ca68569f93 (unsupported series conflict), 896ec01158b9 / fefdaefcaa4b / 8236b4e44f76 (master parser, sync, and mandatory eligibility), and 5e724a953b22 (load master on both startup paths). Snapshot persistence commit: cb6de7a52325.
- Final regression test commit: 9483267e8168c45f98e92c559ca8c763451f5e9a. CI run 47869360551 SUCCESS: Typecheck PASS, Lint PASS, 317 tests / 315 pass / 0 fail / 2 skipped, Vite production build PASS. Official NSE master download/validation and refresh workflow run 47868954841 also SUCCESS.
- One intermediate CI run 47868955153 failed with historical session signal-count mismatches while two tests initialized the shared repository data root; the next full CI run on the subsequent test commit passed without changing production signal/session logic. Keep an eye on this test-only shared-root concurrency symptom; do not weaken session integrity checks.
- Status: FIX VERIFIED — CI GREEN. Re-audit Module 1 only if its source/dependency changes, a regression appears, or the user explicitly requests it. Next module: Module 4 — RVOL / Volume.

## Module 3 — Delivery A/B (audit in progress)

### Reviewed
- `server/deliveryClassifier.ts`: latest-five A/B classification, 30-session diagnostics, series timeline, dynamic streak, and delivery quantity baseline.
- `server/deliveryClassifier.test.ts`, `tests/nsePipeline.test.ts`, and pipeline call sites in `server/nsePipeline.ts`.
- `server/funnelClassifier.ts`: validated A/B handoff into T1/T2/T3 classification (no tier thresholds changed).

### Finding 1 — missing latest stock row could reuse an older five-session PASS
- `buildSeriesDeliveryTimeline()` previously inserted missing market sessions only between the earliest and latest observed stock rows. If the latest NSE session had no row for a stock, the timeline ended on the prior stock row; `computeDeliveryCategoryAtSlice()`, `computeAverageDelivery5D()`, and `computeDynamicDeliveryStreak()` could therefore reuse the previous five sessions as if they were current.
- Fixed in source commit `4b04ded3dd74`: extend the timeline through the latest supplied NSE market session, inserting explicit missing-session gaps without backfilling before the first observed stock row.
- Added regression coverage proving the missing latest session yields `WAIT_FOR_DATA` for A/B, null 5D average, and a waiting streak status.
- CI run `47870967636` SUCCESS: 318 tests / 316 pass / 0 fail / 2 skipped; Typecheck, Lint, and Vite production build PASS.

### Finding 2 — duplicate same-date series/delivery evidence could be silently selected
- `buildSeriesDeliveryTimeline()` previously preferred the target series or the last valid delivery value when multiple rows shared one date. An EQ + BE duplicate, or two EQ rows with different delivery percentages, could therefore be represented as a valid EQ observation.
- Fixed in source commit `ba9c34f0718c`: same-date duplicates now become `CONFLICT` with null delivery evidence whenever normalized series or target-series delivery percentage differs. Exact duplicates remain deterministic. The parser-level EQ duplicate safeguards remain in place as a separate earlier gate.
- Added tests for EQ+BE same-date conflicts, conflicting duplicate EQ delivery values, and exact duplicate preservation. Updated `tests/nsePipeline.test.ts` to expect the mixed-series duplicate day to be invalidated (valid 30-session count 28: one missing market row plus one conflicting row).
- Final regression CI run `47872419514` SUCCESS: 319 tests / 317 pass / 0 fail / 2 skipped; Typecheck PASS, Lint PASS, Vite production build PASS.
- Finding 3 — no-trade/corrupt source row could still carry a numeric Delivery %:
  - buildSeriesDeliveryTimeline() previously trusted a 0–100 Delivery % without checking the source row's traded volume. A malformed row with zero/missing volume, or delivery quantity greater than traded volume, could therefore remain a valid A/B observation.
  - Fixed in source commit e5d8bf0b717f: when source volume is supplied (as it is on production Bhavcopy rows), it must be finite and >0; a supplied delivery quantity must be finite, non-negative, and cannot exceed volume. Otherwise the timeline preserves the date/series but sets delivery % to null, causing WAIT_FOR_DATA when inside the latest-five window.
  - Added regression tests for zero-volume 100% delivery and delivery quantity exceeding volume. A real cached NSE Bhavcopy sample (30-Nov-2026, 3,601 rows) was checked: no zero-volume rows, invalid delivery percentages, quantity-over-volume rows, or duplicate symbols.
  - CI run 47873345429 SUCCESS: 320 tests / 318 pass / 0 fail / 2 skipped; Typecheck PASS, Lint PASS, Vite production build PASS.

### Current status
- Three targeted fixes are verified; no A/B threshold or tier/scoring rule was changed. Existing rule remains average of exactly the latest five consecutive valid EQ sessions >=60% for A, and all five individual sessions >=60% for B.
- Further findings/fixes added after the initial three CI-green fixes:
  - `computeAverageDelivery5D()` previously accepted any non-UNKNOWN/non-CONFLICT series, allowing BE/BZ/SM/ST observations to contribute to the five-day average. Commit `af538c9f13a1` now requires EQ series and valid supplied volume/trade-count/delivery-quantity evidence; regression tests `dc742c109627` cover EQ, BE/BZ, SME, unknown-series, and IPO-short-history cases.
  - `normalizeTimeline()` previously overwrote same-date rows with the last row when callers bypassed `buildSeriesDeliveryTimeline()`. Commit `bd1e26d74914` now preserves exact duplicates but converts differing series, delivery %, volume, trade count, or delivery quantity to CONFLICT. Regression tests `6374ae813577` cover exact, mixed-series, and conflicting-value duplicates through direct public calculation paths.
  - `evaluateDeliveryQuantityRatio()` previously used last-row-wins for duplicate dates. Commit `c233397d0166` now marks differing same-date quantity/volume/trade evidence CORRUPT_DATA; exact duplicates remain valid. Regression tests `060bd12825aa` cover duplicate latest/prior rows and exact duplicates.
  - Latest full CI run `47877498907` on test commit `060bd12825aa`: official master sync PASS, Typecheck PASS, Lint PASS; regression tests still IN_PROGRESS at ledger update time and Build PENDING. Do not mark these last three fixes CI-verified until this run (or a later full run on the same/newer commit) completes successfully.
  - Additional inconsistency found: a numeric Delivery % was still accepted when the source Bhavcopy row explicitly had `delivQty: null`. Production rows always carry this field (possibly null), so the timeline now rejects numeric Delivery % when delivery quantity is explicitly missing; test fixtures may still omit the optional field. Fix commit `fcd7106d0b65`, regression test commit `98e7d2c31d03`.
  - Latest CI run for this guard is `47878144054` on `98e7d2c31d03`: SUCCESS — 324 tests / 322 pass / 0 fail / 2 skipped; Typecheck PASS, Lint PASS, Vite production build PASS. Earlier run `47877451189` had an unrelated shared-root historical session count mismatch (`422 !== 423`) in `institutionalFootprintEngine.test.ts`; later full run passed.
- Status: FIX VERIFIED — CI GREEN. Re-audit Module 3 only if its source/dependency changes, a regression appears, or the user explicitly requests it. Next module: Module 4 — RVOL / Volume.
### Finding 5 — IPO partial sample was labelled as a 5D average
- `computeAverageDelivery5D()` previously returned a 2–4 session arithmetic mean for IPOs. The value was passed downstream as `avgDeliv5D` and could be described in accumulation evidence as “5D Avg Delivery”, despite containing fewer than five sessions.
- This did not independently pass Delivery A/B (which already requires five consecutive valid EQ sessions), but it exposed a misleading partial metric and violated the five-session data contract.
- Fixed on `audit/ipo-five-session-average`: `avgDeliv5D` now returns a value only when five valid EQ sessions are available; IPO status does not shorten the five-session sample.
- Added regression coverage for IPO histories of 2, 3, and 4 sessions (average is null and A/B remains `WAIT_FOR_DATA`) and a complete five-session IPO history (average is calculated normally).
- No A/B thresholds, tier thresholds, scoring, or unrelated scanner filters were changed.
- Latest main changes for EQ-only validation, conflicting duplicate timeline rows, and delivery-quantity duplicate protection were retained on this branch.
- CI run `47878682515` on `003e726d98a5` and rerun `47879214930` on `02d0e2345622` both SUCCESS: 324 tests / 322 pass / 0 fail / 2 skipped; Typecheck PASS, Lint PASS, Vite build PASS. The first attempt on `02d0e2345622` encountered an unrelated shared-root session count mismatch (`305 !== 319`) in `fundamentalDeepAudit.test.ts`; rerun passed without changing that module.
### Finding 6 — Duplicate EQ rows with same Delivery % but conflicting source quantities
- `buildSeriesDeliveryTimeline()` previously compared same-date duplicates only by normalized series and derived Delivery %. If duplicate rows had the same percentage but different volume, trade count, or delivery quantity, the conflict was silently ignored.
- This did not change the derived A/B percentage directly, but it hid contradictory source evidence and was inconsistent with `normalizeTimeline()` and the delivery-quantity ratio path.
- Fixed on `audit/ipo-five-session-average`: preserve `volume`, `trades`, and `delivQty` in normalized timeline rows and require all supplied source evidence to agree for same-date duplicates; conflicting duplicates become `CONFLICT` with null Delivery %.
- Regression test uses equal 80% Delivery % but different volume/trades/delivery quantity and verifies `WAIT_FOR_DATA` plus null 5D average.
- CI run `47880725398` on `acf78912a1fd` SUCCESS: 324 tests / 322 pass / 0 fail / 2 skipped; Typecheck PASS, Lint PASS, Vite build PASS. PR #32 merged to `main` as `39c2ecbdf589`.
### Finding 7 — Delivery % could disagree with source quantities
- The timeline validated that `DELIV_QTY` was non-negative and did not exceed `TTL_TRD_QNTY`, but did not verify that the supplied `DELIV_PER` matched `DELIV_QTY / TTL_TRD_QNTY * 100`. A corrupted row could therefore claim high delivery % while raw quantities implied a much lower percentage.
- The direct public `computeDeliveryCategoryAtSlice()` path also relied on callers using `buildSeriesDeliveryTimeline()` for raw source validation; it did not independently reject contradictory activity/quantity fields.
- The repository's actual cached NSE sample `data/cache/delivery/sec_bhavdata_full_30112026.csv` was checked: 2,795 EQ rows with valid quantities; no row differed by more than 0.02 percentage points, and maximum observed rounding difference was 0.005. A 0.01 percentage-point tolerance is used to accommodate two-decimal source rounding and floating-point representation.
- Fix in progress on `audit/delivery-source-consistency`: centralize source-evidence validation; reject non-positive volume/trades, invalid delivery quantity, and percentage/quantity disagreement in timeline construction, direct A/B evaluation, and 5D average calculation.
- Regression coverage includes mismatched raw percentage/quantity (must WAIT / null) and a real-data-shaped rounded row (must remain valid).
- Initial CI run `47881878961` on `7838393f479f` exposed two old synthetic pipeline fixtures whose raw quantity ratios contradicted their `DELIV_PER`; the fixtures were corrected without weakening validation. That run also had an unrelated Fundamental Deep Audit session-count mismatch (`545 !== 547`).
- Latest CI run `47882646491` on `68fcf8bdac12` SUCCESS: 324 tests / 322 pass / 0 fail / 2 skipped; Typecheck PASS, Lint PASS, Vite build PASS.
- Production consumers reviewed: signal generation, screener classification, and final selection all build the shared delivery timeline; rolling streak requires five consecutive qualifying windows.
- No Delivery A/B thresholds, tier thresholds, scoring, or unrelated scanner filters changed.
- Status: FIX VERIFIED — CI GREEN. PR #33 is ready to merge after this ledger update's CI verification.

## Module 4 — RVOL / Volume (audit and fixes in progress)

### Reviewed
- `server/technicalIndicators.ts` and `server/technicalIndicators.test.ts`: market-aligned latest RVOL, RVOL series, 20D turnover baseline, OBV, rolling VWAP, and anchored VWAP.
- `server/institutionalFootprintEngine.ts` and `server/institutionalFootprintEngine.test.ts`: session alignment, Liquidity Engine dependency, Volume Confirmation, Volume Profile, Accumulation/Distribution, Breakout Confirmation, and full Footprint record as-of handling.
- `server/deliveryClassifier.ts`: shared raw delivery-source evidence validation used by Footprint consumers.

### Findings and fixes on PR #34
1. **RVOL series duplicate-date overwrite:** conflicting volume rows for one date used last-row-wins. Now exact duplicates are accepted; conflicting values (including valid-vs-invalid) invalidate that session for latest RVOL and the full RVOL series.
2. **Turnover baseline duplicate-date overwrite:** conflicting turnover rows now invalidate the 20D baseline. No fallback may replace a conflicted or insufficient unique-session window with duplicated raw rows.
3. **OBV duplicate-date overwrite:** conflicting close/volume rows invalidate the session; exact duplicates remain usable. `validSessions` counts only unique valid dates on the NSE session calendar.
4. **Rolling / anchored VWAP duplicate-date overwrite:** conflicts invalidate the affected rolling windows and anchored period. An invalid current row or missing/invalid anchored as-of row no longer returns a stale VWAP.
5. **Footprint shared session alignment:** `alignHistoryToSessions()` now deduplicates exact Bhavcopy rows and marks conflicting same-date rows invalid. Liquidity, Volume Confirmation, Accumulation/Distribution, and Breakout consumers use the guarded alignment.
6. **Liquidity missing-vs-conflict distinction:** a genuinely absent security row on an NSE session remains zero turnover as previously intended; a conflicting source row is not misread as a no-trade zero and cannot qualify the median baseline.
7. **Unique-session baseline:** 59 unique sessions plus a duplicate row cannot satisfy a 60-session turnover baseline.
8. **Volume Profile:** duplicate rows are deduplicated; conflicting rows or zero total traded volume block POC/VAH/VAL. Zero-range candles allocate volume to their actual price instead of leaving a synthetic empty-bin POC.
9. **Directional volume balance:** flat-close sessions are neither up-day nor down-day evidence; they no longer inflate the accumulation-volume side.
10. **Delivery source provenance:** Footprint passes raw volume, trades, and delivery quantity to the shared Delivery timeline. Its Accumulation/Distribution path validates recent and prior delivery observations against raw source quantities and percentage.
11. **As-of isolation:** Footprint history and market sessions are restricted to the requested as-of date before price, volume, delivery, and position calculations. A missing latest as-of row cannot display an old 5D delivery average.
12. **Test-fixture correction:** generated test delivery quantities now match the generated volume and delivery percentage; fixtures were corrected rather than weakening source validation.

### Regression coverage added
- Exact duplicates versus conflicting prior/latest rows for RVOL, turnover, OBV, rolling VWAP, and anchored VWAP.
- Conflicting Footprint rows block liquidity, RVOL, volume profile, price structure, breakout, and delivery baselines.
- No-calendar liquidity fallback cannot bypass duplicate conflicts or a short unique-session count.
- Flat closes remain NEUTRAL in directional volume balance.
- Zero-total-volume profile is unavailable; zero-range candles retain their actual price.
- Missing delivery quantity and percentage/quantity mismatch block Footprint accumulation evidence and A/B delivery qualification.
- Future bars cannot leak into a historical as-of Footprint record; missing as-of delivery data cannot reuse a stale 5D average.

### Verification status
- Final code commit `fbfc1ea8de75299198713f086b4126ea0b4e6baa` completed CI SUCCESS: Typecheck PASS, Lint PASS, 328 tests (326 pass, 0 fail, 2 skipped), Vite build PASS.
- The subsequent ledger-only commit `1127e5b715fa74e42e53cf513cd7894497e1e3f6` changes only `AUDIT_PROGRESS.md`; no production/test source changed after the green code commit.
- Earlier intermediate runs exposed test-fixture defects (mock delivery quantity did not match volume × DELIV_PER) and a liquidity conflict-vs-missing-zero distinction; both were corrected without weakening production validation.
### Follow-up findings — strict source integrity
- **Finding 13 — OBV invalid/conflicting rows:** a present invalid or conflicting source row was previously carried forward as if it were a genuine no-trade gap. The OBV series now emits null for that date and resets the cumulative segment; the summary also returns unavailable when its comparison window crosses an invalid row. A genuinely absent stock row on a validated NSE session still holds the prior OBV unchanged.
- **Finding 14 — Rolling VWAP invalid source rows:** a present row with invalid volume/price evidence could be skipped while enough other bars remained to satisfy the partial-window minimum. Such rows now invalidate affected rolling/anchored VWAP windows. Exact duplicate zero-volume no-trade rows remain acceptable.
- **Finding 15 — Volume Profile OHLC consistency:** a candle with high below low or close outside the high-low range could still contribute to a synthetic POC/VAH/VAL. The complete profile window now rejects malformed candles.
- Regression coverage added for conflicted OBV as-of/comparison windows, a clean post-conflict OBV segment, invalid prior VWAP rows, exact duplicate zero-volume sessions, and malformed OHLC ranges.
- Follow-up status: FIX VERIFIED — CI GREEN. PR #35 merged to main as `c504f88ac6de7ded77ace93cee3e31659c8b1adb`.
- CI run `47967384496` on PR #35 passed: official NSE Security Master validation, Typecheck, Lint, unit/regression tests, and application Build all SUCCESS.
- PR #34 remains open and unmerged because it contains mixed Module 5 / Module 6 changes; do not merge it as-is.
- No RVOL, delivery, volume-profile, score, tier, or position-sizing thresholds were changed. Flat-close directional volume classification continues to exclude ties as non-directional evidence.
- Next: Module 5 — dedicated Liquidity / Turnover audit. Review thresholds, session windows, IPO handling, duplicate-date handling, and missing-vs-zero semantics independently before changing any policy.



## Module 5 — Liquidity / Turnover (audit and fixes)

### Scope and consumers
- Primary calculation: `server/technicalIndicators.ts::calculateMarketAlignedAvgTurnover20DCr`.
- Production consumers audited: `server/nsePipeline.ts::generateSignalsForEodDate`, `buildScreenerRowForSymbol`, and `getT1T2SnapshotForDate`.
- Classification consumer checked: `server/funnelClassifier.ts::classifySwingTier`.
- Regression coverage: `server/volumeTurnoverDelivery.test.ts`.
- The calculation is a trailing 20 expected NSE trading-session average, inclusive of the as-of EOD session, expressed in ₹ crore.

### Findings and fixes
- **Finding 16 — turnover/quantity mismatch:** the average previously validated `TURNOVER_LACS` without validating the same row's `TTL_TRD_QNTY`. Positive turnover with zero quantity, or positive quantity with zero turnover, could contribute to the liquidity average. The row now requires finite non-negative values and both measures must be zero together or positive together. Same-date duplicates must agree on both fields.
- **Finding 17 — missing Bhavcopy files were removed from the session grid:** `this.sessionDates` contains only validated files. Using it for historical turnover windows could stretch the window backwards across a missing/invalid daily file. The pipeline now passes the audit's `expectedTradingSessionDates` plus the dates without validated files. Any affected turnover window returns `null` / WAIT_FOR_DATA.
- **Finding 18 — IPO adaptive window lacked listing-date provenance:** the old 2–20-session adaptive path could use a first-observed Bhavcopy date or a `firstTradeDateIso` value without field-level source provenance. The overrides cache includes records whose overall source list is Yahoo Finance only; that does not verify the listing-date field. Adaptive averaging now requires an explicit `listingDateVerified=true` and a valid ISO date. No current production caller has field-level verified listing-date evidence, so current IPO liquidity uses the full 20-session window. The separate IPO label used by other modules was not changed.
- **Missing-vs-zero semantics preserved:** a missing symbol row on a validated NSE Bhavcopy session contributes zero; a missing/invalid Bhavcopy file in the expected session window blocks the window; a present invalid/corrupt row blocks; a valid zero-volume/zero-turnover no-trade row is accepted; a missing latest/as-of symbol row returns `null`.
- **Real-source spot check:** `data/cache/delivery/sec_bhavdata_full_30112026.csv` contains 2,795 EQ rows; no positive-volume/zero-turnover or zero-volume/positive-turnover mismatch was found in that sample. This is a spot check, not a guarantee for all dates.
- **Threshold consistency:** minimum liquidity is ₹1.5 Cr; LOW is ₹1.5–<₹3 Cr; MODERATE is ₹3–<₹10 Cr; STRONG is ≥₹10 Cr. The T1/T2 classifier also requires ≥₹1.5 Cr. No threshold, score, tier, or position-size rule was changed.

### Verification
- PR #38 merged as `85aae213ba5fe49522f12c825bb1478b1b654f0b`; CI run `47969823534` SUCCESS — Official NSE Security Master validation, Typecheck, Lint, unit/regression tests, and Build.
- PR #39 merged as `3555cccbec6c1b9142b8716f2ccc90dc5014bbda`; CI run `47971114825` SUCCESS — Official NSE Security Master validation, Typecheck, Lint, unit/regression tests, and Build.
- PR #37 was closed as a stale conflicting branch; it was not merged. PR #34 remains open and unmerged because it mixes Module 5 / Module 6 changes; do not merge it as-is.
- Status: FIX VERIFIED — CI GREEN. Re-audit only if this source/dependency changes, a regression appears, or the user explicitly requests it.
- Next: Module 6 — EMA / Technical Structure. Audit formulas, zero-trade session alignment, missing/invalid bars, and every production consumer independently before changing technical setup rules.


## Module 6 — EMA / Technical Structure (main sync fixes; CI verification pending)

### Scope
- Primary implementation: `server/nsePipeline.ts` technical indicator assembly, `computeAtr14`, historical signal generation, T1/T2 historical snapshot, and Stock Detail history.
- Shared indicator formulas: `server/technicalIndicators.ts` (EMA and Wilder RSI); the existing formula unit tests remain in `server/technicalIndicators.test.ts`.
- Integration regressions: `tests/nsePipeline.test.ts`.

### Findings under fix
- **Finding 19 — short IPO proxies mislabeled as standard indicators:** fewer than 20/21/15 bars could produce values displayed as SMA20/EMA21/RSI14/ATR14; the 10D volume ratio could use 3 bars and the 35-bar high could use fewer than 35 bars. These fields now remain unavailable until their actual sample sizes are present. The separate IPO label remains unchanged.
- **Finding 20 — historical signal path used a short EMA as EMA21:** this could label a short IPO move as Breakout/Delivery Accumulation/Pullback Entry and report a false Bearish trend when EMA21 was unavailable. Historical signals now require a real 21-period EMA; trend classification is DATA NOT AVAILABLE until it exists.
- **Finding 21 — Yahoo EMA200 fallback lacked date/price-basis validation:** the cache loader used closes without checking latest bar alignment or adjustment basis. EMA200 now comes only from the validated NSE Bhavcopy traded-close history; otherwise it remains null.
- **Finding 22 — ATR14 skipped malformed bars:** missing high/low rows were skipped and a partial set of true ranges could still produce an ATR14. ATR now requires a complete period window with valid OHLC range and previous-close evidence; malformed bars return null.
- **Finding 23 — conflicting/unknown series could enter technical history:** the shared traded-price-bar predicate now excludes unknown or conflicting series rows before technical indicators and relative-strength consumers use them.
- **Finding 24 — flat-close volume was misclassified as up volume:** the 10-session up/down volume ratio counted `close === prevClose` as up volume. Flat-close volume is now excluded from both directional sides; incomplete 10-bar evidence returns null.
- **Finding 25 — 35-bar high used partial/malformed ranges:** the screener and historical Breakout path could use fewer than 35 bars or fall back from a missing high to close. Both now require 35 valid OHLC bars before calculating the 35-bar high.
- No EMA/RSI/ATR formula, scoring weight, tier threshold, or position-size threshold was changed. This pass changes only sample sufficiency and source validity.

### Verification
- PR #41 contains the isolated initial Module 6 integrity fixes and regression tests. Do not mark Module 6 complete until full CI passes and the remaining technical setup consumers are audited.
- Next: inspect EMA21/EMA44 cross timing, 20/35/44/200 lookback alignment, missing Bhavcopy session handling for technical indicators, and historical breakout/retet/pullback setup conditions.

## Module 8 — T1 / T2 / T3 classification (audit in progress)
### Findings and fixes on PR #34
1. **Conflicting duplicate symbol rows:** Exact duplicate rows are retained once; conflicting criteria for one symbol quarantine that symbol to NONE rather than allowing input order to choose a tier. The regression fixture now expects T2 count 27, NONE count 2, and 144 unique tiered symbols.
2. **Impossible legacy B_ONLY label:** Current B means every one of the latest five delivery observations is >=60%, which mathematically guarantees the five-session average is also >=60%. A legacy B_ONLY label cannot be generated by the current rule and is now rejected as NONE for current tier/funnel eligibility.
3. **EQ series provenance:** Delivery A/B categories now require an explicit known EQ series before entering the sequential funnel. Missing series stays WAIT_FOR_DATA; SME/ETF/BE/BZ or other non-EQ series cannot inflate the EQ Delivery A/B union. BE/BZ may still qualify only for the separate T3 RVOL-watch path when its other criteria pass.
4. **Missing symbol identity:** Blank/missing symbols are routed to NONE in tier partitioning/counts and cannot enter sequential funnel flow.
5. **UI/query consistency:** ANY_SWING uses the explicit T1/T2/T3 allowlist helper instead of “anything not NONE”; overview union counts exclude legacy B_ONLY. High-RVOL top movers still appear as a separate evidence-based cohort.
6. **No thresholds changed:** T1/T2/T3 turnover, delivery quantity, RVOL, candle, RSI, EMA, priority, and scoring thresholds are unchanged.
7. **Semantic duplicate fingerprint:** duplicate-symbol comparison now sorts object keys recursively before fingerprinting. Equivalent rows with different property insertion order are accepted as exact duplicates instead of being falsely quarantined; non-finite numeric values retain distinct fingerprints.
8. **UI legacy B_ONLY false-pass:** `SwingTierSpecPanel` previously treated `B_ONLY` as current Delivery A/B even though the backend rejects legacy B_ONLY under the latest-five-session rule. The UI now uses a shared strict helper accepting only `A_AND_B` and `A_ONLY`; a regression test covers B_ONLY, NONE, WAIT, null, and unknown values.
9. **Legacy B label ambiguity:** the shared Delivery label formatter previously described persisted `B_ONLY` as a normal 'Deliv Streak', despite current eligibility rejecting it. It now labels it `Legacy B · Not Eligible`, documents the current rule in the classifier, and tests the label so old cached values cannot look like a qualifying setup.


### Regression coverage added/updated
- Exact duplicate vs conflicting duplicate symbol rows; conflicting symbol quarantine across partition, count, and sequential funnel outputs.
- Semantically identical duplicate rows with reversed object property order remain one eligible row (not a conflict).
- Swing Tier specification UI accepts only current A_AND_B/A_ONLY delivery categories; legacy B_ONLY is shown as not qualifying.
- Delivery category formatter renders B_ONLY as `Legacy B · Not Eligible`; regression assertion prevents the old eligible-sounding label from returning.
- B_ONLY is rejected by current tier resolver and funnel A/B helper.
- Missing series returns WAIT_FOR_DATA; unsupported and T2T series cannot enter sequential Delivery A/B flow.
- Blank symbol cannot enter any tier or sequential flow.
- Existing T1/T2/T3 boundary and priority tests retained.

### Verification status
- The last fully green code revision before the current Module 8 changes is `d562aaf6dde44e1b47e0c60ad38a0dfb10366e90`, CI run `47966317344`: Typecheck PASS, Lint PASS, 337 tests (335 pass, 0 fail, 2 skipped), Vite build PASS.
- Current Module 8 source/test/UI updates additionally include `8dfab40ce373b16be0593f4d2088e38aeab9e15b` (legacy label), `002f8bd7a510842f6a74bc8a6575876c6786ea93` (label regression), and `7d821b1ec043c812dca7b019286a22a68fefa2b3` (classifier comment). No CI run/status is available for the latest head; keep Module 8 verification PENDING until full CI runs against the current PR head.
- PR #34 remains open and unmerged; no merge to `main` was performed.
- Funnel count follow-up: corrected stale '30-Day' wording to latest-five-session validation and added a regression proving legacy `B_ONLY` cannot inflate Delivery A/B union, Step 2, T2, or total tiered counts. Commits: `786130da1e14514944686ac17a1696942237d2f7`, `37ce7f08f63a334f52b30bd659398bf184b5be36`.
- Tier evidence follow-up: added fail-closed regression tests for missing EMA21 with low RVOL, infinite turnover, NaN delivery quantity ratio, and non-finite RSI (invalid RSI blocks T1 but does not incorrectly demote otherwise-valid T2). Test commit: `138099cf3717c0359557095cc8bb32aaa3ee45d7`.
- Overview count/label audit: corrected the stale `30-Day` / `30D A/B` labels to latest-five-session wording. Tier summary now uses the sequential Stage-5 counts consistently; when universe-wide recomputed tier counts disagree with sequential Stage-5 counts, the dashboard displays an explicit integrity warning instead of silently mixing totals. UI commit: `eae03e8782ec8a3730e11ad83ccce9b35f73d9e6`.
- Screener tier-filter integrity: `/api/screener` previously matched `ANY_SWING`, `T1_T2`, and individual tier filters against the stored `row.swingTier` label, while funnel counts recomputed from evidence. Exported the shared evidence-based resolver and now recompute the effective tier for all tier-filter branches and fundamental-audit eligibility. Added regression tests proving stale T1→T2, stale T2→T3, and stale T3→NONE based on current evidence. Source commits: `513560acb66e226341acc84c79e3dc15bd1bf287`, `f5301aaf113617392bad5304924ff5ff49708088`; test commit: `ca194c86bd6384685da479dbd571edf35bf134e7`. Follow-up type-safety correction: resolver input now uses only fields present on `ScreenerRow` (`433078c6d70be842f019c06b00455c321dfe7992`).
- Liquidity source audit: confirmed the 20-session turnover calculation is market-calendar aligned, requires the as-of row, treats missing stock rows conservatively as zero, rejects present corrupt turnover and conflicting duplicates, and uses an explicit 2-session minimum only for IPOs. Added dedicated regression coverage for full-window requirement, missing as-of, absent vs corrupt rows, exact/conflicting duplicates, and IPO minimum. Test commit: `7e05a42692fe2959f673af31b7a6c9e503031f7c`. No production threshold change.
- Remaining work: audit every T1/T2/T3 eligibility input, stale/missing data behavior, funnel monotonicity, counts, and UI consistency independently.





### Delivery Quantity Ratio calendar-integrity follow-up
- Audited `evaluateDeliveryQuantityRatio()` in `server/deliveryClassifier.ts`.
- Finding: the evaluator silently removed duplicate NSE session dates with `new Set()`; malformed calendar dates could also enter the sorted lookback. For IPOs, an invalid or future explicit listing date was silently replaced with the earliest source-row date, potentially changing the baseline anchor without evidence.
- Fix: require real ISO calendar dates for `asOfDate`, every market-session date, and every delivery source row date; reject duplicate market-session dates as `CORRUPT_DATA`; reject invalid/future explicit IPO listing dates as `INSUFFICIENT_DATA` rather than substituting another anchor. Existing 20-session window, minimum active-observation counts, zero/no-trade handling, and all thresholds remain unchanged.
- Regression coverage: duplicate session calendar, impossible calendar date, malformed source date, and invalid/future explicit IPO listing dates all return null ratios with explicit non-PASS statuses.
- Commits: production fix `dcabb3c5425e2544d7eee0d93b9e43e1f8733b9f`; regression tests `f5aa67684668b70f16239f9f521c7c5cb54f5e1d`.
- Verification: pending CI on the updated PR head. No claim of tests passing until CI reports it.

- Additional source-calendar guard: a syntactically valid delivery row date that is absent from the supplied NSE session calendar is now classified as corrupt instead of being allowed to influence an IPO's inferred earliest-row anchor. Regression test covers an off-calendar source date. Commits: source `cc520f3ffce80519e2fb43a60edaf87c4ec43839`; test `193c542653ae7a659938309e69373e016d2e41d0`.

### Delivery Quantity Ratio — EQ series provenance follow-up
- Traced the production screener callsite: it passes the full per-symbol Bhavcopy history into the Delivery Quantity Ratio evaluator, including historical `series` values.
- Finding: the evaluator's input contract omitted `series`, so a symbol's historical BE/BZ (mandatory T2T delivery) or other non-EQ observations could be included in the EQ delivery-quantity baseline. A duplicate date with identical quantities but a different series could also be accepted as an exact duplicate.
- Fix: the evaluator now retains optional series provenance; when supplied, only normalized EQ observations contribute to the EQ baseline. Non-EQ/unknown series are counted as unknown (not converted to zero), explicit series conflicts are corrupt, and duplicate rows must agree on normalized series as well as quantities.
- Regression coverage: a mixed EQ/BE 20-session history uses only the 10 valid EQ observations; matching quantities with EQ-vs-BE duplicate series now return `CORRUPT_DATA`.
- Existing 20-session lookback, minimum 10 active observations, IPO minimum 2, and all ratio thresholds remain unchanged. No CI result is claimed for this update; verification is pending.
- Additional production-evidence guard: when an explicit EQ series is present, missing total traded volume now makes that session UNKNOWN; a numeric delivery quantity alone cannot be cross-checked against TTL_TRD_QNTY. Regression tests cover both a sparse prior baseline and a missing-volume as-of row. Synthetic fixtures without a series field retain their legacy input contract.

### Delivery Quantity Ratio — baseline coverage and archive continuity follow-up
- Finding: a non-IPO 20-session delivery baseline could return `OK` with only 10 active valid observations (50% coverage), excluding missing/unknown sessions from the average. This allowed a thin sample to produce an apparently normal ratio.
- Fix: retain the existing minimum of 10 active traded observations, and additionally require at least 75% known observations across the baseline window (15 of 20 for the standard window). Verified no-trade zero sessions count as known coverage; missing rows and unknown delivery evidence do not. IPO coverage scales to 75% of the shorter post-listing window while retaining the 2-active-observation minimum.
- Archive continuity: pass the Bhavcopy audit's unavailable NSE session dates into the delivery evaluator; any unavailable source-file date inside the baseline window now returns `CORRUPT_DATA` and a null ratio instead of being mistaken for an ordinary symbol-level missing row.
- Regression coverage: 10/20 active observations is blocked; 15/20 is accepted; an archive-missing session blocks the ratio. Existing 5-missing/15-valid and 9-active insufficient-data cases remain covered.
- CI follow-up: the first CI after synchronizing main failed TypeScript before tests. Fixed the seven-argument delivery evaluator call signature and test fixture type mismatches (required traded-volume fields and legacy `B_ONLY` fixture typing). Latest CI is pending; no tests/build are claimed as passed until it completes.
- PR #34 was merged into `main` after explicit user approval. Merge commit: `b1bf097ec702e0fd740c388af4c0caed9838541e`.

### RVOL — market-session calendar and source-date integrity audit
- Finding: market-aligned RVOL reused a permissive shared calendar normalizer that silently removed duplicate session dates and accepted malformed dates. Source rows with malformed/off-calendar dates could also be ignored or distort the per-date RVOL series; blank source dates were silently skipped by the latest-RVOL calculation.
- Fix: added RVOL-specific strict session normalization. Duplicate, malformed, or impossible calendar dates now fail closed. For the latest calculation, malformed/blank source dates and any source date on/before the as-of date that is absent from the supplied NSE calendar return `null`; future rows remain outside the as-of calculation. The per-date series returns an empty map for malformed/off-calendar source evidence.
- Duplicate observations: identical same-session volume rows remain acceptable; conflicting valid/invalid or differing volumes invalidate that session and cannot produce a latest RVOL value.
- Thresholds/formula unchanged: 20 prior NSE sessions plus current session, current volume divided by the arithmetic mean of the prior 20 sessions; zero baseline/current volume remains non-computable. RVOL HIGH remains strictly >1.5x.
- Regression tests: valid 21-session calculation, duplicate/impossible calendar rejection, malformed/blank/off-calendar source-date rejection, and conflicting same-session duplicate rejection.
- CI: pending for latest head. No test/build pass is claimed until GitHub Actions completes.

- Additional numeric/status consistency finding: the screener could set `rvolBand = WAIT_FOR_DATA` for an archive-incomplete or invalid-series row while retaining a numeric `rvol`. The effective tier resolver intentionally trusts numeric RVOL rather than a cached band, so the row could still qualify as T1/T3 despite the visible WAIT status.
- Fix: the screener now nulls the numeric RVOL whenever the archive/series gate is not satisfied, then derives the band from that numeric value using the shared resolver. This keeps display, filters, and tier eligibility consistent; the >1.5x threshold is unchanged.
- Regression coverage: explicit null numeric RVOL resolves to `WAIT_FOR_DATA` and cannot create T3 even if the prior band label was HIGH.

### Technical Indicators — EMA21 / RSI14 series provenance
- Finding: three production paths built EMA21, EMA44, EMA200, RSI14 and ATR inputs from every traded-price row for a symbol, without restricting historical rows to the latest bar's NSE series. A symbol that changed between EQ and BE/BZ could therefore mix distinct series histories into one technical indicator.
- Fix: added `selectTradedPriceBarsForSeries()` and applied it to the EOD signal builder, screener technical metrics, and date-specific T1/T2 snapshot. Only the requested EQ/BE/BZ series is selected; unknown/conflicting series return unavailable; explicit zero-volume/zero-trade rows are skipped; malformed, duplicate, or out-of-order observations within the selected series invalidate the entire technical history instead of silently compressing it.
- Regression coverage: mixed EQ/BE rows use only EQ closes for EQ indicators; explicit no-trade rows are skipped; malformed traded bars, duplicate dates, out-of-order dates, unknown and conflict series fail closed.
- EMA/RSI formulas, periods, seeding, and thresholds are unchanged. Follow-up test investigation found the historical-detail series used shortened EMA and RSI periods for IPOs (e.g. 10-bar EMA labeled EMA21); removed this adaptive-period proxy so EMA21/RSI14 remain unavailable until standard warm-up lengths are met. Regression integration test already asserts the short-history fields remain null. Additional numeric-integrity guard: finite-but-extreme close inputs can overflow EMA/RSI intermediate arithmetic; indicator outputs now remain null on non-finite derived values and reseed rather than emitting Infinity/NaN, with focused regression tests. CI is running on main; no test/build pass is claimed until completion.

- Stock Detail regression follow-up: added an integration fixture with 21 rising EQ closes interleaved with sharply falling BE closes. The latest EQ detail row must report EMA21=110 and RSI14=100; the BE row must retain null EMA21/RSI14. This directly verifies the historical-detail display path does not mix series. Commit: `510b691a97f1e84515ab1ced44581688786fc5e3`. CI verification pending.


- CI failure triage (Run #512): the Tier Classification suite's only failing subtest is the assertion at `server/funnelClassifier.test.ts:136` expecting `NONE` when `delivQtyRatio=NaN`. The production classifier explicitly permits T3 when valid turnover + RVOL > 1.50 + green candle are present and T1/T2 do not qualify; its documented T3 rule includes cases lacking delivery/EMA/DelivQty evidence. The observed `TIER_3_RVOL_WATCH` is therefore consistent with the documented classifier contract, and the test's expected `NONE` is inconsistent with that contract. This is a Funnel Classification test/spec issue, not an EMA21/RSI14 regression. No Funnel code or test was changed in this EMA/RSI audit. Build remains skipped because the full test step failed.


- CI failure triage (Run #513; commit `68cf2e2d93ea95daf4fe8dbeb97368781a130c81`): Typecheck PASS, Lint PASS, official NSE Security Master validation PASS; tests FAIL (366 total, 353 pass, 11 fail, 2 skipped); Build SKIPPED. The new Stock Detail mixed EQ/BE EMA21/RSI14 integration regression passed, as did the short-history IPO EMA21/RSI14 test and the direct EMA/RSI formula/integrity tests. The 11 failing tests are outside this EMA21/RSI14 audit: Delivery Quantity baseline/calendar (2), Fundamental Deep Audit fixture signal-count mismatch (1; 796 vs 797), Funnel classification/selection expectations (4), RVOL market-calendar source integrity (1), and volume/turnover/delivery baselines (2), plus their suite-level failure accounting. Run #512 had 10 failures and 354 passes; Run #513 retains those same failure locations and adds the Fundamental Deep Audit signal-count mismatch. No changes made to Delivery, Fundamentals, Funnel, RVOL, or Volume modules under this audit. The RVOL-related failure is in the market-aligned RVOL subtest within `technicalIndicators.test.ts`, not in EMA/RSI formulas or series-selection tests. This audit remains OPEN because the required full CI test/build gates are not green; no new audit started and PR #43 remains draft/unmerged.


- CI failure triage (Run #514; commit `5816776ec9b775f650946daec04905c25a442373`): Typecheck PASS, Lint PASS, official NSE Security Master validation PASS; tests FAIL (366 total, 354 pass, 10 fail, 2 skipped); Build SKIPPED. The Stock Detail mixed EQ/BE EMA21/RSI14 integration regression, short-history IPO EMA21/RSI14 test, and direct EMA/RSI formula, warm-up, alignment, overflow, and series-provenance tests pass. The 10 failures remain in other test areas: Delivery baseline/calendar, Funnel classification/selection, and market-aligned RVOL calendar/source integrity; none is an EMA21/RSI14 formula or Stock Detail regression. Run #514 is materially the same baseline failure pattern as Run #512 (354 pass, 10 fail, 2 skipped). Do not change those unrelated modules within this audit. EMA21/RSI14 audit remains OPEN because full test/build gates are not green; PR #43 remains draft/open/unmerged. No other audit started.

- Focused EMA21/RSI14 verification (commit `9604b126b4c115d09b8776e5da6614d6019fb878`; workflow run `47988768903`): official NSE Security Master validation PASS; Typecheck PASS; Lint PASS; focused technical-indicator/series-provenance and Stock Detail IPO integration tests PASS (13 tests, 13 passed, 0 failed, 0 skipped). Independent production build PASS (`vite build`, 2,124 modules transformed); Vite emitted a non-blocking large-chunk warning (1,932.85 kB JS, 481.49 kB gzip). This isolated verification confirms the EMA21/RSI14 scoped regression suite and application build succeed. Full repository CI remains a separate required gate; the full test suite is still running on commit `9604b126b4c115d09b8776e5da6614d6019fb878` at the time of this ledger entry. Audit remains OPEN; PR #43 remains draft/open/unmerged; no other audit started.


- CI failure triage (Run #47988897974; PR head `c97d249a9e206d5a00c3a50c057724fdf8504fa2`): Typecheck PASS, Lint PASS, official NSE Security Master validation PASS; full tests FAIL (366 total, 354 passed, 10 failed, 2 skipped); Build SKIPPED because the full test step failed. The 10 failing assertions are outside the EMA21/RSI14 scoped regression: Delivery Quantity baseline/calendar (2), Funnel classification/selection (5), RVOL market-calendar/source integrity (1), and volume/turnover/delivery baseline plus the nested pipeline assertion (2). The mixed EQ/BE Stock Detail EMA21=110 / RSI14=100 regression, short-history IPO warm-up guard, and direct EMA/RSI formula/integrity tests pass. Focused workflow run `47988897955` on the latest PR head completed SUCCESS, including focused tests, Typecheck, Lint, official NSE Security Master validation, and independent Vite build. Therefore EMA21/RSI14 scoped checks are green, but full-repository CI remains red due to failures in other modules; do not modify those modules inside this audit. EMA21/RSI14 audit remains OPEN pending resolution/approved handling of full-suite baseline failures; PR #43 remains draft/open/unmerged. No second audit started.


## Module 3 — Delivery display-integrity follow-up (2026-12-08)

### Source-to-UI finding
- Audited the path from NSE `DELIV_QTY`, `TTL_TRD_QNTY`, and `DELIV_PER` in `server/liveFetcher.ts` through `server/nsePipeline.ts`, `server/deliveryClassifier.ts`, the `ScreenerRow` API data, and `src/components/ScreenerView.tsx` / `src/components/StockDetailView.tsx`.
- `buildSeriesDeliveryTimeline()` already rejected source rows when `DELIV_PER` disagreed with `(DELIV_QTY / TTL_TRD_QNTY) * 100` within the existing 0.01 percentage-point tolerance. Delivery A/B and 5D average therefore failed closed correctly.
- Finding: some UI-facing output paths still copied `latest.delivPer` directly from the raw Bhavcopy row, bypassing the validated timeline. A mismatched raw percentage could therefore be displayed even while Delivery A/B was WAIT / unavailable.
- No Delivery A/B rule, quantity-ratio rule, selection threshold, tier criterion, or filter was changed.

### Fixes committed on PR #43 branch
- `dfa585a803fda534e9a6aecd35b9d19cf921b5b6`: route latest Delivery % values through the source-validated delivery timeline for signal diagnostics, Screener rows, and T1/T2 snapshots.
- `196253d0026bf6c9c990213b4b0ab44547f52298`: validate Stock Detail historical Delivery % by selected traded series and validate BE/BZ watch display values before rendering.
- `1fb17a03b3c1467292a76caab5e4bf4c8c8d3f0b` and `5f3df84d1e477e3a452bc38a622524366aca129e`: add an end-to-end malformed-delivery-percentage fixture and assert that Screener and Stock Detail expose null rather than the unverified raw value.
- `ddffd96bfad5eacdf05a4ea37a24017d8a47cb3b`: correct the ZERO_DELIV test fixture to provide 15 known prior observations out of 20, satisfying the existing 75% coverage requirement. The fixture previously supplied only 12/20 and expected a ratio despite the production coverage rule; no production threshold was changed.

### Verification status
- On earlier full CI run `47991900123` (head `970a42528849c957c625cbf482d5521c8e1d10f5`): Typecheck PASS, Lint PASS, official NSE Security Master validation PASS; tests FAILED with 356 pass, 8 fail, 2 skipped. The two DeliveryClassifier baseline/calendar fixture failures addressed by `970a425` no longer appeared in that run; the remaining Delivery Quantity ratio fixture coverage mismatch was corrected in `ddffd96`.
- Focused EMA/RSI workflow run `47992717142` on head `ddffd96` completed SUCCESS (independent build, typecheck, lint, focused indicator tests, security master validation).
- Full CI run `47992717141` on head `ddffd96` is still running at the time of this ledger entry; Typecheck and Lint passed, unit/regression tests are in progress, Build pending. Do not mark the Delivery display follow-up complete until the full run passes and the new integration regression is confirmed green.
- Other failures in the earlier full CI run concerned Funnel/selection and RVOL calendar tests; do not alter stock-selection logic. Investigate those only in their own sequential audits after this audit is closed.

### Status
- DELIVERY DISPLAY FOLLOW-UP — FIX COMMITTED, FULL CI VERIFICATION PENDING. Keep PR #43 draft and unmerged until all current audit checks are complete.


- Delivery display-integrity follow-up — CI triage on PR #43 head `005defbee53f12c27676a3b752b47ea0f8e8da6b` (full CI run `47992900867`, 2026-12-08): Typecheck PASS, Lint PASS, official NSE Security Master validation PASS; full test suite FAIL (357 passed, 7 failed); Build SKIPPED by the CI workflow because the global test step failed. Failure locations were isolated to Funnel classification/selection assertions in `server/funnelClassifier.test.ts` (4 nested failures), RVOL market-calendar source-integrity in `server/technicalIndicators.test.ts` (1), and the volume/turnover/delivery baseline assertion in `server/volumeTurnoverDelivery.test.ts` (1; the test expected a delivery quantity ratio but received null). No failing assertion was reported from `server/deliveryClassifier.test.ts` or the new malformed-DELIV_PER end-to-end assertions in `tests/nsePipeline.test.ts`. The Delivery-specific classifier and pipeline regressions therefore pass in this run; the remaining baseline failure is a separate volume/turnover data-integrity path and is not being changed under this Delivery display follow-up. The independent focused workflow `47992717142` on source-equivalent head `ddffd96bfad5eacdf05a4ea37a24017d8a47cb3b` completed SUCCESS with focused EMA/RSI tests, Typecheck, Lint, NSE Security Master validation, and independent production build. Since `005defb` only adds the audit-ledger documentation after that source-equivalent commit, this independent build remains applicable to the source. Delivery display follow-up scoped tests PASS; global PR CI gate remains BLOCKED by unrelated failures, so do not mark the overall audit/PR green or merge. No Stock Selection rules, thresholds, or tier behavior changed.


## PR #43 — Delivery display-integrity follow-up / CI triage (2026-12-08)

- Branch head at this checkpoint: `bd884cc93be12474644f9d2156bb037c180b3b84`; PR #43 remains Draft/Open/Unmerged.
- Delivery display-path source checks and focused regression tests were previously green on the preceding code-equivalent revision. No Delivery A/B rule, 75% coverage requirement, quantity-ratio threshold, tier rule, or selection behavior was changed.
- Full CI run `47995951345` was still running when checked: NSE Security Master validation, Typecheck, and Lint passed; test suite was still in progress and Build had not started.
- Previous full CI run `47992900867` had 7 failing assertions across Funnel, RVOL calendar integrity, and Volume/Turnover/Delivery baseline. These are not to be hidden or marked PASS.
- Inspected `server/volumeTurnoverDelivery.test.ts` lines 191–204 and `server/deliveryClassifier.ts` lines 925–947. The mixed-delivery fixture supplied only 12 known observations in a 20-session window, while the unchanged production coverage rule requires at least 15 known observations (75%). This was a test-fixture inconsistency, not evidence to lower the production coverage rule.
- Test-only correction committed: `bd884cc93be12474644f9d2156bb037c180b3b84` (`test(delivery): align mixed baseline fixture with coverage rule`). Fixture now has 5 unknown + 2 valid-zero + 13 positive observations (15 known of 20), and expected ratio reflects the existing 15-observation denominator. No production file changed in this correction.
- Required next verification: wait for CI on `bd884cc`; confirm delivery ratio fixture passes; keep remaining Funnel and RVOL failures separately blocked for their own audit stage. Do not merge to main until the full required audit/test gate is green.


- CI failure triage (Run #529; PR #43 head `82d292dfc4bea0a0015503257203f71dd57aeb19`; run `47996620152`, 2026-12-08): Typecheck PASS, Lint PASS, official NSE Security Master validation PASS; full tests FAIL (366 total, 358 passed, 6 failed, 2 skipped); Build SKIPPED. The six failing assertions are in `server/funnelClassifier.test.ts`: one tier classification expectation (NaN delivery evidence expected NONE but classifier returns the documented T3 RVOL watch fallback), one sequential funnel count assertion (expected 7, got 0), and three Delivery A/B eligibility test assertions (legacy B_ONLY expected NONE but T3 fallback was returned; BE series expected excluded from sequential delivery flow but count was 1; another T3 fallback expected NONE). These are tier/funnel behavior assertions, not raw Delivery % source-to-UI validation; do not change selection/tier rules during the display-integrity follow-up. The remaining failure is one RVOL market-calendar/source-date integrity assertion in `server/technicalIndicators.test.ts` (malformed/missing/off-calendar source dates expected null but got 2); keep it isolated for its own audit. The prior volume/turnover/delivery baseline fixture failure is no longer reported, so the `bd884cc` fixture correction is validated by this run. The malformed `DELIV_PER` source-to-UI regression and Delivery classifier display-path tests do not appear among the failing tests. Nevertheless, global CI remains red and the full build was skipped; do not mark PR #43 or the overall Delivery follow-up fully green, do not start another module yet, and do not merge. No production Delivery rules or Stock Selection behavior were changed in this triage.

## PR #43 CI Run #529 — follow-up test-failure root-cause triage

- Reviewed the six failing assertions in full job logs and traced the relevant current branch code and test fixtures. This is triage only; no production code or selection logic changed.
- Five Funnel assertions are test-contract/fixture mismatches, not evidence that the production classifier should be changed:
  1. server/funnelClassifier.test.ts:136: a candidate with invalid Delivery Quantity Ratio still has valid high numeric RVOL and a green candle. The documented T3 fallback explicitly permits T3 when T1/T2 do not qualify; expected NONE conflicts with that documented behavior.
  2. server/funnelClassifier.test.ts:307: the sequential-funnel fixture omits symbol on every row. computeSequentialFunnelMetrics() deliberately quarantines rows without a symbol (sets delivery to WAIT, liquidity false, RVOL null, tier NONE); the test's expected 7-flow count is therefore invalid. Fixture needs unique symbols; do not relax the production identity guard.
  3. server/funnelClassifier.test.ts:446 and :518: legacy B_ONLY is correctly rejected as Delivery A/B, but the same candidate still meets documented high-RVOL + green-candle T3 fallback. The test's NONE expectation ignores T3 fallback; assert no T1/T2 / expected T3 according to the full criteria.
  4. server/funnelClassifier.test.ts:482: test currently expects BE/BZ to be excluded from all sequential flow. Production contract and classifier documentation allow supported T2T series into T3 watch only (never Delivery A/B / T1/T2). Fixture has liquidity + numeric RVOL 2 + green candle, so step-2 flow count should reflect T3 watch; Delivery A/B union must remain zero. SME/ETF remain excluded.
- One RVOL assertion (server/technicalIndicators.test.ts:307) adds 2026-10-22 while asOfDate is 2026-10-21. calculateMarketAlignedLatestRvol() intentionally ignores rows later than asOfDate before checking session membership; calculateMarketAlignedRvolSeries() validates all supplied rows and rejects the same off-calendar date. The two APIs therefore have different future-row handling. The test should use an off-calendar date at or before as-of to test historical source corruption, rather than expecting a future row to invalidate an as-of calculation.
- Proposed corrections are confined to test fixtures/assertions to align tests with already-documented contracts. No tier thresholds, filters, T1/T2/T3 rules, Delivery A/B criteria, RVOL calculation, or production behavior should be changed.
- Status: ROOT CAUSES IDENTIFIED — TEST-ONLY CORRECTIONS NOT YET APPLIED. Keep PR #43 Draft/Open/Unmerged; full CI is still red and build was skipped. Do not mark the audit or PR complete.
## PR #43 CI Run #532 — test-contract corrections applied (verification pending)

- Commit `0ea9c8225c7c8cb2ff75e4a100504057c70c72eb`: test-only corrections in `server/funnelClassifier.test.ts`.
- Updated the NaN Delivery Quantity Ratio assertion to expect documented T3 fallback where numeric RVOL remains >1.50 and candle remains green; T1/T2 remain blocked.
- Added unique symbols to the eight sequential-funnel fixture rows so they satisfy the production identity requirement. Expected funnel counts are unchanged.
- Updated legacy B_ONLY tier expectations: B_ONLY cannot satisfy Delivery A/B for T1/T2, but independent high RVOL + green candle evidence still qualifies for T3.
- Updated BE/BZ sequential-flow expectations to allow the documented supported T2T T3 watch flow while preserving zero Delivery A/B union; SM/ST/ETF remain excluded.
- Commit `f7f36c6817dc1ae461db7d5b04922becf79a10ed`: test-only correction in `server/technicalIndicators.test.ts`; changed the malformed off-calendar RVOL source row from future date 2026-10-22 (after asOfDate 2026-10-21) to historical date 2026-09-30, so the test checks historical source corruption instead of future-row filtering.
- No production source files, thresholds, filters, T1/T2/T3 criteria, Delivery A/B rules, or RVOL calculation behavior changed in these corrections.
- CI Run #532 (`47998859708`) full suite and focused EMA/RSI audit run #17 (`47998859597`) were triggered on head `f7f36c6817dc1ae461db7d5b04922becf79a10ed`; both were in progress at ledger update time. Do not claim PASS until completed.
- Status: test corrections applied; full CI and focused/build verification pending. PR #43 remains Draft/Open/Unmerged; main unchanged.
## PR #43 verification update — 2026-12-08

- Focused run #17 (`47998859597`) on `f7f36c6817dc1ae461db7d5b04922becf79a10ed`: SUCCESS. Official NSE Security Master validation, Typecheck, Lint, EMA21/RSI14 + series-provenance tests, and independent production build all passed. This run predates the additional Funnel/RVOL test steps below.
- Full CI Run #532 (`47998859708`) on the same head failed before Typecheck/tests/build because the live NSE archives endpoint returned HTTP 403 for `eq_etfseclist.csv`. This is an external source-access failure; no test assertions were executed in that run.
- Focused run #18 (`47998911331`) on `f82183fc520ad52cedd101776365569e91f35465`: SUCCESS for its then-current EMA/RSI focused test workflow and independent production build. It predates the Funnel/RVOL test steps added in commit `7f4f7e142bc9c9982a9b8163e96b07b8ebfa73d7`.
- Added two explicit CI steps to `.github/workflows/ema-rsi-focused.yml` in commit `7f4f7e142bc9c9982a9b8163e96b07b8ebfa73d7`: full `server/funnelClassifier.test.ts` and the Market-aligned RVOL calendar/source-integrity subtest. This is verification-only workflow configuration, not scanner behavior.
- Focused run #19 (`47998949243`) on `7f4f7e142bc9c9982a9b8163e96b07b8ebfa73d7` is in progress; it must verify Funnel/RVOL tests, EMA/RSI tests, typecheck/lint, and independent build.
- Full CI Run #533 (`47998911276`) on `f82183fc520ad52cedd101776365569e91f35465` had passed NSE Security Master validation, Typecheck, and Lint; full test step was still running at this ledger update. Run #534 (`47998949218`) on current head `7f4f7e142bc9c9982a9b8163e96b07b8ebfa73d7` was also in progress.
- No production code or Stock Selection behavior changed in this verification round. PR #43 remains Draft/Open/Unmerged; main unchanged. Current audit remains open pending latest focused and full CI results.
## Focused verification result — Run #19

- Focused audit Run #19 (`47998949243`) on commit `7f4f7e142bc9c9982a9b8163e96b07b8ebfa73d7`: SUCCESS.
- Official NSE Security Master validation, Typecheck, Lint, full `server/funnelClassifier.test.ts`, targeted Market-aligned RVOL calendar/source-integrity subtest, EMA21/RSI14 and series-provenance regression tests all passed.
- Independent production build job also passed.
- Full CI Run #534 (`47998949218`) on the same code head had passed NSE Security Master validation, Typecheck, and Lint; complete repository test suite was still running, with Build pending. Full CI PASS is not yet claimed.
- No production logic changes were made; test fixture/expectation corrections and workflow test coverage only. PR #43 remains Draft/Open/Unmerged; main unchanged.

## PR #43 — Full CI verification closure checkpoint (2026-12-08)

- Latest full CI Run #535 (47999047069) on branch head fa8dbc3edd5dbe190a752bc98fa744a7fa94b5d5: **SUCCESS**.
- Official NSE Security Master validation: PASS; Typecheck: PASS; Lint: PASS; complete repository unit/regression test suite: PASS; application production build: PASS.
- Focused workflow Run #20 (47999046934) on the same head: **SUCCESS**. Funnel classification fixture-contract tests, targeted Market-aligned RVOL source-calendar tests, EMA21/RSI14 and series-provenance regression tests, Typecheck, Lint, NSE Security Master validation, and independent production build all passed.
- The earlier full-suite Funnel and RVOL test failures were resolved by aligning test fixtures/expectations with existing documented behavior. These changes were test-only; no production selection logic, thresholds, filters, T1/T2/T3 criteria, Delivery A/B rules, or RVOL calculation behavior changed.
- Delivery display-integrity fixes remain as previously recorded: UI-facing latest Delivery % values now use the source-validated timeline; malformed DELIV_PER end-to-end regression asserts null in Screener and Stock Detail. Existing Delivery coverage/tolerance rules remain unchanged.
- EMA21/RSI14 selected-series isolation and Stock Detail integration regression remain covered by the focused suite.
- **Verification checkpoint: PASS for current PR #43 head.** This closes the current EMA21/RSI14 + Delivery display-integrity follow-up verification sequence. It does not certify unrelated modules that have not yet been audited.
- PR #43 remains Draft/Open/Unmerged; main remains unchanged. Keep it unmerged while the broader sequential audit plan continues, then merge only after all required module audits and their footprints are complete.


## RVOL source-series and sector-chart display-integrity follow-up — 2026-12-08

### Scope and source trace
- Completed the focused trace across `server/technicalIndicators.ts`, `server/nsePipeline.ts`, `src/components/SectorDeliveryTrendChart.tsx`, `src/components/ScreenerView.tsx`, and `src/components/StockDetailView.tsx`.
- Stock-level RVOL callers previously passed symbol history containing multiple NSE series. The calendar-aware calculator could validate dates/volumes but could not infer which series the caller intended.
- Sector chart daily RVOL had two misleading presentation fallbacks: missing daily aggregate RVOL could be replaced by cross-sectional average stock RVOL or a fabricated `1.0x`; the summary label also described average stock RVOL as “Highest Sector RVOL”.
- Sector aggregate RVOL baseline previously used available/eligible dates and could use partial history or a default `1.0`, rather than requiring a complete 20-session NSE market-calendar baseline.

### Fixes committed on PR #43 branch
- Added `selectMarketVolumeRowsForSeries()` in `server/technicalIndicators.ts`; stock-level RVOL inputs are now isolated to the expected EQ/BE/BZ series before calendar validation. Valid zero-volume sessions remain represented; a missing expected-series session is not silently filled by another series.
- Updated both EOD Signal Builder and Screener RVOL call sites in `server/nsePipeline.ts` to pass only the latest row's selected series into the existing market-aligned calculator.
- Replaced sector aggregate RVOL generation with `calculateMarketAlignedRvolSeries()` using the full expected NSE market-session calendar and the existing 20-session baseline. Missing/under-covered baseline sessions now produce unavailable/null RVOL rather than partial-baseline or fabricated 1.0 values.
- Updated `SectorDeliveryTrendChart.tsx`: daily chart points render only the actual aggregate sector RVOL or null; summary label now explicitly says “Highest Avg Stock RVOL”; unavailable averages remain unavailable instead of defaulting to 1.0x.
- Added regressions in `server/technicalIndicators.test.ts` for mixed-series isolation, preservation of legitimate zero-volume sessions, missing selected-series dates, unsupported series, sector warm-up, 20-session baseline, missing-session invalidation, and recovery after the gap leaves the rolling window.
- Existing stock-selection rules, RVOL thresholds, tier criteria, filters, signal behavior, and eligibility logic were not changed.

### Verification and closure
- Source/test head: `036e962f5b9ab7593f48ce29c3cd74b055d849bb`.
- Focused workflow Run #20 (`48016726770`): SUCCESS — targeted RVOL calendar/source-integrity tests, Funnel contract tests, EMA/RSI series-provenance regressions, Typecheck, Lint, official NSE Security Master validation, and independent production Build all passed.
- Full CI Run #548 (`48016726768`) on the same head: **SUCCESS** — official NSE Security Master validation, Typecheck, Lint, complete repository unit/regression suite, and production Build all completed successfully.
- **RVOL source-series / sector-chart display-integrity follow-up: FIX VERIFIED — FULL CI GREEN.** This closes only the scoped RVOL follow-up; it does not mark other unaudited modules complete.
- PR #43 remains open and unmerged; `main` is unchanged. Continue the sequential audit plan; do not merge until all required module audits and footprints are complete.

## Module 8 — T1/T2/T3 classification and display consistency — VERIFIED (2026-12-08)

### Scope and source-to-UI trace
- Audited the current classification/display paths in `server/deliveryClassifier.ts`, `server/funnelClassifier.ts`, `server/nsePipeline.ts`, `src/components/SwingTierSpecPanel.tsx`, `src/utils/screenerDisplay.ts`, `src/components/ScreenerView.tsx`, `src/components/SignalsView.tsx`, `src/components/OverviewView.tsx`, and `src/components/StockDetailView.tsx`, plus relevant classifier and pipeline regression tests.
- Identified UI descriptions that referred to a 30-day Delivery wait/label although the active Delivery A/B evidence window is the latest five consecutive NSE sessions.
- Identified Liquidity Gate display that treated unavailable archive evidence (`WAIT_FOR_DATA`) as a definite fail despite the metric being unavailable.
- Identified Signal History filters and visible choices retaining legacy Delivery categories `A`, `B`, and `B_ONLY`, inconsistent with current `A_AND_B` / `A_ONLY` category semantics. Under the current rule, B evidence (all five sessions >=60%) necessarily belongs to A+B; `B_ONLY` is not a current eligible category.
- Identified Stock Detail historical RVOL calculation that could mix interleaved EQ/BE/BZ series; BE/BZ rows could also render RVOL calculated from selected EQ data.
- Identified Screener/Overview/Signal History UI paths exposing obsolete `B_ONLY` controls or ambiguous legacy labels.

### Fixes applied on the audit branch
- Updated Delivery wait wording to “latest five consecutive NSE trading sessions” and Stock Detail label to “Latest 5D Delivery A/B”.
- Added `resolveLiquidityGatePass()` usage in the Swing Tier spec panel so unavailable `WAIT_FOR_DATA` archive evidence displays N/A; real below-threshold and passed evidence remain fail/pass respectively. Added unit regression coverage.
- Isolated Stock Detail historical RVOL input rows to the selected latest traded series with `selectMarketVolumeRowsForSeries()`; prevent other-series history rows from showing that selected-series RVOL. Added interleaved EQ/BE regression assertions.
- Aligned Signal History Delivery A and B filter handling to current categories (`A_AND_B` / `A_ONLY`); legacy `B_ONLY` filter requests return no current candidates. Added a regression test for A, B, and legacy B_ONLY query results.
- Removed impossible `B_ONLY` choices from Screener and Signal History UI; clarified A+B / A-only labels in Signal History and Overview. Overview legacy-count presentation was removed where it could imply a current candidate category.
- Normalized Signal History displayed category labels through the existing Delivery category formatter so persisted legacy rows are not presented as current eligibility.
- EOD Delivery Quantity Ratio calculation now receives the same unavailable archive-session evidence as the Screener caller; added regression coverage for the archive gap.
- No Stock Selection rules, thresholds, filters, tier criteria, Delivery A/B qualification rules, RVOL calculation thresholds, or eligibility behavior were intentionally changed.

### Verification and closure
- Final source head: `9c2c71f55cac26c041acc6a7b74f5a8f5d4a8ab0`.
- Focused audit workflow Run `48025389617` on exact head `9c2c71f`: **SUCCESS** — Typecheck, Lint, Funnel fixture-contract regression tests, Market-aligned RVOL source-calendar regression tests, EMA21/RSI14 series-provenance regressions, and independent Build all passed.
- Full CI Run `48025389623` on exact head `9c2c71f`: **SUCCESS** — NSE Security Master validation, Typecheck, Lint, full repository unit/regression suite, and production Build all passed.
- **Module 8 — T1/T2/T3 classification and display consistency: AUDIT + FIX + FOOTPRINT VERIFIED.**
- This closure is scoped to Module 8; other modules in the sequential audit plan remain unaudited/open.
- PR #43 remains Draft/Open/Unmerged; `main` remains unchanged. Do not merge until every required module audit is complete and has a verified footprint.

## Module 9 — Final Swing Selection / Ranking — VERIFIED (2026-12-08)

### Scope and source-to-UI trace
- Traced recommendation route `server.ts` (`GET /api/bot/recommendations`) through `server/swingBotEngine.ts` (`recommendStocksWithOpenAnalysis()` and `buildOpenSourceResearchBrief()`), response schema `src/types/trading.ts`, and card rendering `src/components/RecommendedPicksPanel.tsx`.
- Confirmed existing candidate prefilter: `liquidityPass`, `fundamentalPassCount >= 4`, and validated Delivery A/B. Existing pre-score weights and top-20 pre-score pool remain unchanged.
- Confirmed current ranking order remains strict tier first (`ALL_FILTER_PASS` before `HIGH_CONFLUENCE_WATCH`), then descending confluence score; candidate analysis runs in chunks of four and exceptions are skipped. API limit behavior remains default 8 and bounded to 4–12.
- Final confluence-score inputs and existing formula were traced to their bot/fundamental/tier/Delivery/RVOL/U-Turn/entry-trigger evidence; no score formula, gate, threshold, or tie-order rule was changed. Equal score ties continue to use existing stable source order; no new tie-breaker was introduced.

### Findings and fixes
- Response/UI count semantics were conflated: the pre-score candidate count, completed bot-analysis count, and strict-pass count among the limited returned picks were not separately named. Added `successfullyAnalyzedCount` to `RecommendedStocksResponse`, retained `scannedUniverseCount` for the pre-score pool, and extracted `summarizeRecommendedStocksCounts()`; UI labels now distinguish all three scopes. Empty-result state also exposes candidate/analysis counts and regime.
- The `ALL FILTERS PASS` badge overstated evidence: `phase3Fundamentals.hardRejectPass` means no hard gate failed and minimum availability is satisfied (at least 3 available gates for non-IPO, 1 for IPO), not necessarily all seven gates available. Badge now says “AVAILABLE FUNDAMENTAL HARD GATES PASS”; passed/failed chips show pass count against available evidence (and available count out of seven).
- Recommendation filter chips previously displayed only first 6 pass and first 3 fail/missing indicators without disclosing truncation. UI now shows “+N more” counts.
- No stock-selection rules, pre-score weights, confluence formula, tier priority, eligibility conditions, thresholds, or ranking behavior were changed.

### Files changed
- `server/swingBotEngine.ts`
- `src/types/trading.ts`
- `src/components/RecommendedPicksPanel.tsx`
- Added `server/recommendedStocksCounts.test.ts`

### Verification and closure
- Final source head: `3fe11203478356bc50afe1a73afb32abd0b34100`.
- Focused workflow Run `48028629773` on exact head `3fe1120`: **SUCCESS** — Typecheck, Lint, Funnel fixture-contract regression tests, Market-aligned RVOL source-calendar regression tests, EMA21/RSI14 and series-provenance checks, and independent Build passed.
- Full CI Run `48028629630` on exact head `3fe1120`: **SUCCESS** — NSE Security Master validation, Typecheck, Lint, full repository test suite, and production Build passed.
- The count-semantics regression tests are confirmed green in Full CI Run `48028068866` (source-equivalent head `fa0ab96`): `375 passed, 0 failed, 2 skipped`; test logs specifically show both recommendation-count tests passing. The later exact-head Full CI also passed.
- **Module 9 — Final Swing Selection / Ranking: AUDIT + DISPLAY FIX + FOOTPRINT VERIFIED.**
- PR #43 remains Draft/Open/Unmerged; `main` remains unchanged. Proceed sequentially to Module 10; do not merge until every required module audit and footprint is complete.

## Module 10 — Entry / SL / Target / R:R — VERIFIED (2026-12-08)

### Scope and source-to-UI trace
- Traced EOD Signal History levels from `server/nsePipeline.ts` (`EntryZoneLow/High`, `StopLoss`, target price, `Target/RiskReward`) through `src/components/SignalsView.tsx` and `src/App.tsx` into `src/components/RiskCalculatorView.tsx`.
- Traced Risk Calculator request/response through `server.ts` and `server/riskControls.ts`; the UI reports the backend's exact entry-to-stop reward:risk.
- Traced Stock Detail action plan from `src/utils/stockActionPlan.ts` into `src/components/StockDetailView.tsx`, including the visible Target 1/Target 2 levels, the Quick Paper BUY target, and the Size Position prefill.
- Traced BotView phase-7 risk levels from `server/swingBotEngine.ts` to `src/components/BotView.tsx`, including price-seam quarantine and the quick risk-sizer modal.
- Traced Recommended Picks risk-plan text in `server/swingBotEngine.ts` / `src/components/RecommendedPicksPanel.tsx` against the Paper BUY entry-price source.

### Findings and fixes
- Signal History's target R:R text was hardcoded to `2.0R` using EOD close, while its Size Trade prefill uses `EntryZoneHigh`. Added `server/rewardRisk.ts` and calculate actual R:R from the same entry-zone-high, stop, and target passed to Risk Calculator. The existing scanner `stopDistancePct` metric remains unchanged because it participates in scanner evaluation; its UI now labels it as EOD scanner basis and explains that it differs from exact Risk Calculator stop distance.
- Stock Detail action-plan R:R used the ₹0.50 minimum risk/share floor as its displayed denominator. Target construction retains that existing floor; displayed R:R now uses actual entry-to-stop distance to align with Risk Calculator. One-decimal rounding now stabilizes floating-point midpoint drift. Added regression tests for the floor-active case and long-side level ordering.
- Quick Paper BUY target was not explicitly visible despite being the target sent by the action plan. It is now displayed with its reference-price R:R; Size Position prefill receives the same action-plan target. Quick Paper BUY fails closed when entry/stop/target ordering is invalid rather than substituting synthetic fallback levels.
- Risk Calculator prefill used truthy `||` defaults, which could replace a zero/invalid prefill with plausible demonstration prices; a missing target could also retain a stale previous target. Added `src/utils/riskCalculatorPrefill.ts` so demo defaults apply only with no prefill, invalid values remain visible for backend fail-closed validation, and absent targets clear stale state. Unprefilled sample values are explicitly labeled illustrative; some stock-prefill paths default to +15%, while Signal History target may be N/A.
- Risk Calculator previously retained the prior result while inputs changed or a request/parse failed. It now clears stale results, shows a recalculation state, and displays an unavailable message rather than stale sizing.
- BotView's Risk Sizer modal had no open trigger. Restored its entry points in desktop Actions and mobile cards; it is disabled for an unverified corporate-action seam. The modal shows its EOD as-of date, uses EOD-close and swing/8–12% stop labels (not the incorrect ATR label), and displays entry/SL/target prices to two decimals.
- BotView quick risk sizing now uses `src/utils/riskSizer.ts` and fails closed for non-positive/non-finite capital/risk/entry/stop or stop at/above entry. Invalid quantity/position value shows N/A. A note clarifies that this simple sizer does not apply single-position, sector, or total-exposure caps; the full Risk Calculator does.
- BotView phase-7 risk levels are shown as N/A and the Risk Sizer is disabled when the price seam is unverified; the underlying quarantined risk values are not presented as trusted levels.
- Recommended Picks risk-plan text previously called its EOD close a “Paper Entry”; it now labels it EOD Reference Entry and discloses that Paper BUY may use a live quote override. Paper BUY quantity is not sent by the client and the live-entry execution/sizing behavior is deferred to Module 11.
- The legacy `B_ONLY` category is still included in the existing Stock Action Plan strong-delivery stance condition. This stance logic was preserved under the explicit selection-rule freeze; Stock Detail now surfaces a “Legacy Delivery B_ONLY” warning rather than silently treating it as current A/B evidence. No stance criterion was changed.
- No stock-selection filters, scoring formulas, tier criteria, signal thresholds, or target-construction floors were changed.

### Files changed
- `server/nsePipeline.ts`
- Added `server/rewardRisk.ts` and `server/rewardRisk.test.ts`
- Added `server/riskControls.test.ts`
- `server/swingBotEngine.ts`
- `src/App.tsx`
- `src/components/BotView.tsx`
- `src/components/RiskCalculatorView.tsx`
- `src/components/SignalsView.tsx`
- `src/components/StockDetailView.tsx`
- `src/utils/stockActionPlan.ts`
- Added `src/utils/riskSizer.ts` and `src/utils/riskSizer.test.ts`
- Added `src/utils/riskCalculatorPrefill.ts` and `src/utils/riskCalculatorPrefill.test.ts`
- `tests/stockActionPlanAndChartData.test.ts`

### Verification and closure
- Final source head: `9f9a0852e4700221c36ada00db1f32186d9030ed`.
- Focused workflow Run `48034177001` on exact head `9f9a085`: **SUCCESS** — NSE Security Master, Typecheck, Lint, targeted regression checks, and independent Build passed.
- Full CI Run `48034176710` on exact head `9f9a085`: **SUCCESS** — official NSE Security Master validation, Typecheck, Lint, full repository tests, and Production Build all passed. Test log: `390 passed, 0 failed, 2 skipped`.
- Interim Full CI Run `48033137717` on `7a46007` exposed a one-decimal R:R floating-point midpoint regression; the rounding stabilizer fixed it, and exact-head full CI subsequently passed.
- **Module 10 — Entry / SL / Target / R:R: AUDIT + DATA/UI FIX + FOOTPRINT VERIFIED.**
- Deferred boundary observations for Module 11: Paper BUY may refresh entry price with a live quote while stop/target are plan-generated; recommended-pick suggested-size percentage is display-only in the client payload; actual quantity/exposure-cap behavior requires the Module 11 execution audit.
- PR #43 remains Draft/Open/Unmerged; `main` remains unchanged. Proceed sequentially to Module 11; do not merge until every required module audit and footprint is complete.

## Module 11 — Capital Allocation / Paper Trading

### Source-to-UI audit scope
Reviewed Paper BUY entry-price selection/provenance, default and explicit quantity allocation, four-open-position and ₹1 lakh total exposure enforcement, Paper SELL exit facts/realized metrics, client-vault sync/restore, JSON persistence/backup validation, portfolio analytics, and Paper Trading UI display.

### Findings and fixes
- Browser local-vault ISO date validation had over-escaped regex tokens, rejecting valid ISO dates/timestamps. Corrected the regexes and added calendar/time round-trip validation.
- Client-to-server restore sanitization previously supplied defaults for missing execution facts (date/source/strategy) and could normalize incomplete closed records. Restore now fails closed for missing/invalid entry/exit price provenance, dates/timestamps, strategy attribution, risk levels, and exit chronology; closed P&L metrics are recomputed from validated entry/exit facts.
- Server persisted-paper-trade file validation previously checked only the top-level object. It now validates each trade’s required facts and ensures stored realized P&L/Pct/R-multiple match recomputed values. Corrupt non-empty stores fail closed when no valid backup exists rather than silently presenting an empty portfolio.
- Client-only OPEN trade restoration previously bypassed the existing allocation resolver. Restore now reuses the same four-open-position and ₹1 lakh total exposure guards; an invalid restore is rejected before the JSON store is written.
- Paper SELL could concatenate entry and exit notes beyond the client/server sanitizer’s accepted limit. Combined notes are now capped at 600 characters so valid closed records remain reloadable.
- Browser vault closed-trade realized P&L, realized percentage, and R multiple are recomputed from validated execution facts instead of trusting inconsistent cached metrics.
- Paper Trading’s “Today’s P&L” KPI previously combined today’s realized closed-trade P&L with open-position MTM measured since entry, mixing periods. The headline and ROI now use only today’s realized trades; open MTM is separately labeled “since entry” and displays N/A when marks are incomplete.
- Profit Factor previously used an arbitrary 99 sentinel when gross loss was zero. The sentinel was removed; the API carries an explicit infinite-PF state and the UI renders infinity only when gross profit exists and gross loss is zero.
- Existing allocation behavior was preserved: auto quantity uses the ₹25,000 default position allocation; explicitly supplied quantities may exceed that per-position default but remain bounded by the four-open-position and ₹1 lakh total open-portfolio caps. This behavior is encoded in existing allocation tests and was not changed.
- No NSE V8 stock-selection filters, scoring/ranking formulas, tier criteria, signal thresholds, or selection behavior were changed.

### Files changed
- server/paperTradeStore.ts
- server/paperTradeSync.ts
- Added server/paperTradeStore.test.ts
- server/paperTradeSync.test.ts
- src/utils/paperTradeClient.ts
- src/utils/paperTradeClient.test.ts
- Added src/utils/paperTradeClientStats.ts
- Added src/utils/paperTradeClientStats.test.ts
- src/components/PaperTradingPanel.tsx
- src/types/trading.ts
- Added .github/workflows/paper-trade-focused.yml

### Verification and closure
- Final code verification head: 54f9b8783a13a8962166c6616c948c49d7d77db7.
- Full CI Run 48045138143 on exact head 54f9b87: SUCCESS — official NSE Security Master validation, Typecheck, Lint, full repository tests (428 passed, 0 failed, 2 skipped), and Production Build passed.
- Paper Trading focused workflow Run 48045127954 on exact head 54f9b87: SUCCESS — Typecheck, Lint, Paper Trading execution/allocation/provenance/sync/vault regressions, and independent Build passed.
- EMA21/RSI14 focused workflow Run 48045138370 on exact head 54f9b87: SUCCESS.
- Module 11 — Capital Allocation / Paper Trading: AUDIT + DATA/UI FIX + FOOTPRINT VERIFIED.
- PR #43 remains Draft/Open/Unmerged; main remains unchanged. Proceed sequentially to Module 12 — Dashboard / Data Refresh; do not merge until all required module audits and footprints are complete.



## Module 12 — Dashboard / Data Refresh (in progress)

### Current source review and findings
- Reviewed `src/App.tsx`, `src/components/OverviewView.tsx`, `src/components/RecommendedPicksPanel.tsx`, `src/components/InstitutionalFootprintDashboard.tsx`, and `src/utils/scannerReloadNotice.ts`.
- Global Full Scanner Reload calls `POST /api/scanner/reload-all`; on successful response it awaits the overview reload and increments `scannerReloadSeq` and `stockRefreshSeq`. If the request errors after a partial server refresh, it still triggers view refresh and surfaces an error/partial completion notice.
- Scanner-dependent mounted views receive `scannerReloadSeq`; Paper Trading receives it through its external sequence. Watchlist also reloads on scanner/stock sequence changes.
- Recommended Picks loads recommendations initially and whenever `externalReloadSeq` changes; a manual rerun uses the same loader.
- Institutional Footprint’s effect derives force-refresh when the external sequence is already >0 at mount, so opening the tab after a prior global reload does not rely on an event that occurred while unmounted. Manual Run Fresh Scan also calls the force-refresh path.
- Notice utility is fail-warn oriented: unconfirmed reload, missing/partial Bhavcopy health, unavailable dates, incomplete minimum backfill, and archive persistence status are surfaced rather than presented as a clean success.
- No Stock Selection logic, criteria, scoring, or thresholds changed in this module.

### Verification
- Dashboard refresh focused workflow Run 48049688699 on source head a8d8481: SUCCESS (Typecheck, Lint, NSE pipeline reload/warmup concurrency regression, scanner reload notice tests, fundamental refresh notice tests, Bhavcopy health display tests).
- Independent Build in the same focused workflow: SUCCESS.
- Full CI Run 48049688673 on exact source head a8d8481: SUCCESS; CI job completed green.
- Latest PR checks for source head a8d8481: Dashboard focused, EMA21/RSI14 focused, Paper Trading focused, and Full CI all SUCCESS.
- Review limitation: GitHub Actions checks validate type/lint/test/build behavior, but no connected live browser session/runtime manual interaction evidence has been obtained in this pass. Module 12 remains IN_PROGRESS until this remaining UI behavior evidence and audit closure footprint are completed.
- PR #43 remains Draft/Open/Unmerged; `main` unchanged. Do not merge or begin another module before Module 12 is fully closed.

### Module 12 — Dashboard / Data Refresh: continued server-to-UI trace

- Reviewed `server.ts` Full Scanner Reload route: it performs the 200-session archive continuity audit, conditional backfill toward 220 sessions, 30-day Bhavcopy catch-up, awaited `nsePipeline.reloadAsync()`, T1/T2 snapshot sync, forced 30-day bulk/block-deal sync, and returns the resulting latest-session, session-count, Bhavcopy-health, unavailable-date, backfill, and archive-persistence evidence.
- The route sets `reloaded: true` only after the awaited pipeline reload and bulk/block-deal sync complete. A thrown later-stage error returns HTTP 500; client `parseJsonResponseSafe` rejects non-OK responses, so the UI takes the partial-failure warning path rather than displaying a false success.
- Verified `reloadAsync()` serializes concurrent reload calls through `reloadPromise`, waits for an existing warmup, resets state, awaits the new pipeline load, and clears the in-flight promise in `finally`.
- Verified the global reload UI awaits its POST response, refreshes overview, increments scanner and stock refresh sequences, and refreshes visible dependent views even when the POST fails after partial server work. Overview's own Bhavcopy action follows the same endpoint and refreshes its dependent views.
- `parseJsonResponseSafe` rejects HTML, malformed JSON, and non-2xx responses; therefore an HTML fallback or server error cannot be interpreted as a successful reload payload.
- No stock-selection criteria, thresholds, scoring, ranking, or eligibility logic was changed in this audit pass.
- Remaining gate: connected-browser/manual runtime interaction is still unavailable in this session. Code-path review and CI do not substitute for confirming the deployed UI's real POST/auth behavior and visible post-refresh data. Module 12 remains IN_PROGRESS; do not merge PR #43 or start the next module until this gate is evidenced and the audit is closed.


### Module 12 — Dashboard / Data Refresh: auth and browser-session follow-up

- Traced the reload endpoint protection: `POST /api/scanner/reload-all` is guarded by `adminAuth.requireAdminAuth`. The client calls it through `authFetch`; a 401 opens the admin unlock/setup modal, and a successful unlock retries the original request with the in-memory bearer token. Cancelling unlock leaves the 401 to the existing safe error/partial-refresh path. The UI therefore does not silently bypass the server's admin gate.
- Reviewed `scannerReloadNotice.test.ts`: green status requires explicit `reloaded: true`, complete Bhavcopy continuity, no historical unavailable dates, no unmet 200-session backfill, and archive dispatch `TRIGGERED`. Tests cover expected-not-yet-published current EOD, historical missing dates, missing/incomplete health, unmet backfill, unconfirmed reload, and failed archive dispatch.
- Connected browser read access is now available. The selected tab is `https://nse-v8-ecms-research.ai.studio/`; the rendered dashboard reports Latest EOD 2026-12-07 and 229 cached NSE sessions. This is an observation of the AI Studio app tab, not proof that the exact PR #43 branch build is deployed there.
- Browser connector in this session exposes tab listing and page reading only; it cannot click the Reload Scanner control or inspect its POST response. Therefore deployed runtime/auth interaction and post-reload visible-data verification remain an explicit manual gate; do not mark Module 12 complete from the read-only page snapshot.
- Source head `a8d8481`: Dashboard refresh focused Run 48049688699, EMA21/RSI14 focused Run 48049688749, Paper Trading focused Run 48049688935, and Full CI Run 48049688673 all completed SUCCESS. The subsequent audit-ledger-only commit `7982518` has no new PR-event status record; no production source changed.
- No stock-selection logic, criteria, thresholds, scoring, ranking, or eligibility behavior was modified. PR #43 remains Draft/Open/Unmerged; `main` unchanged. Module 12 remains IN_PROGRESS until the runtime gate is evidenced and its closure footprint is recorded.


### Module 12 — latest verification refresh (after audit-footprint commit)

- Audit-footprint commit `0844cfd2d5328770e1fbc19c78be7119bc0f8a3f` was checked on PR events. All four checks completed SUCCESS on this exact commit: Dashboard refresh integrity Run 48052894260, EMA21/RSI14 focused Run 48052894293, Paper Trading focused Run 48052894244, and Full CI Run 48052894254.
- Reopened the connected dashboard tab after the power interruption. The read-only page snapshot now reports Latest EOD 2026-12-08, 230 cached NSE sessions, Mainboard Universe 2,425, and 15 Tier 1 & Tier 2 setups (9 T1 Ready, 6 T2 Accum). This differs from the earlier 2026-12-07 / 229-session snapshot and shows the page's displayed state has refreshed since that earlier observation; it does not independently prove source-data validity or PR-branch deployment.
- The page exposes Reload Scanner, Sync Bhavcopy, and Unlock controls. The available browser connection still provides page reading only, not click/action or network-response inspection. Thus the live POST + admin-unlock + post-action data verification gate remains outstanding.
- Module 12 stays IN_PROGRESS. Do not merge PR #43, alter main, or start another module until the reload interaction is verified and the closure footprint is recorded. Stock-selection logic remains untouched.

### Module 12 — Bhavcopy archive repository configuration follow-up (2026-12-08)

- Read the connected dashboard again: Latest EOD 2026-12-08, 230 cached NSE sessions, continuity COMPLETE, and the UI notice still reports that the Bhavcopy archive repository configuration is invalid.
- Traced the exact warning to `server/githubBhavcopyArchive.ts`: the dispatch path accepted only a bare `owner/repository` value, while a deployment secret may also be supplied as a GitHub HTTPS or SSH clone URL. The actual Google AI Studio secret value is not visible through the connected browser and has not been inspected; therefore the precise configured value remains unconfirmed.
- Updated archive dispatch and the public archive reader to normalize valid `owner/repository`, `https://github.com/owner/repository.git`, and `git@github.com:owner/repository.git` inputs to the canonical GitHub API repository path. Unsupported hosts and malformed values still fail closed.
- Added a regression test proving an HTTPS clone URL is normalized before the workflow-dispatch API request. Existing bare owner/repository dispatch coverage remains.
- Files changed: `server/githubBhavcopyArchive.ts`, `server/githubBhavcopyReader.ts`, `server/githubBhavcopyArchive.test.ts`.
- Change commits on the existing audit branch: `e1db0a2`, `af5cee6`, `b6c2de4` (sequential commits; no main-branch change).
- CI evidence for final code commit `b6c2de4` is not yet available: the commit-specific PR and push workflow queries returned no runs, and combined status returned no checks. Do not claim tests passed until a workflow run is observed.
- Runtime verification remains outstanding: after a deployment containing this fix, re-run Full Scanner Reload and confirm archive dispatch becomes TRIGGERED (or inspect the resulting explicit GitHub permission/workflow error). Do not infer the hidden secret's value.
- Module 12 remains IN_PROGRESS. PR #43 remains Draft/Open/Unmerged; `main` unchanged. Do not start another module or merge before runtime verification, CI, and the final closure footprint are complete. Stock-selection logic and thresholds remain untouched.

- Additional follow-up: inspected the archive workflow on both the audit branch and `main`; `.github/workflows/bhavcopy-archive.yml` exists on `main`, supports `workflow_dispatch`, checks out `main`, validates recent Bhavcopy continuity, prunes to the latest 220 sessions, and commits only the archive directory. `.env.example` confirms the expected repository, workflow, ref, and token secret names; it requests Actions read/write permission for the fine-grained token.
- Added another regression test for SSH clone URL normalization and rejection of unsupported repository hosts. Commit: `39beaa5`.
- This code review does not reveal the actual deployed secret value or token permission. The live archive dispatch still needs to be checked after the updated server code is deployed. No CI run has yet been observed for these latest commits.


### Module 12 — GitHub archive reader regression coverage follow-up (2026-12-08)

- Identified a test-coverage gap: HTTPS/SSH repository URL normalization had dispatch-helper regression coverage, but the public GitHub archive reader had no dedicated test file for the same input forms.
- Added `server/githubBhavcopyReader.test.ts` with isolated temporary-directory tests proving: (1) GitHub HTTPS clone URL normalizes to the canonical GitHub API repository path and a valid Bhavcopy is downloaded, (2) GitHub SSH clone URL does the same, and (3) unsupported hosts return `NOT_CONFIGURED` without making a network request.
- The test fixture builds a 110-row CSV with the expected NSE Bhavcopy header/date and exercises the reader's actual validation + local-write path; it does not modify production selection behavior.
- Test file commit: `cf63b4a9475ce8555cc4364b6e11cd52ff4cb40e` (audit branch only).
- The earlier Full CI run `48055854505` was still in progress on parent source head `e9430a5` when last checked; its status does not verify this new test commit. A fresh CI run for the new head must complete before claiming PASS.
- Module 12 remains IN_PROGRESS. PR #43 remains Draft/Open/Unmerged; `main` unchanged. Runtime deployment/reload evidence remains outstanding. No stock-selection logic, thresholds, ranking, eligibility, or scoring was changed.

### Module 12 — calendar-date validation follow-up (2026-12-08)

- Date-path review covered IST date derivation, ISO calendar validation, Bhavcopy filename date parsing, NSE trading-day classification, expected EOD session selection, and CSV DATE1 parsing.
- Found a fail-open edge case in exported `isNseTradingDay()`: it checked only the YYYY-MM-DD shape before constructing a JavaScript Date, so impossible dates such as `2026-02-31` could roll into March and be classified as a trading day.
- Corrected the guard to reuse strict `isValidCalendarIso()`; impossible dates now fail closed while valid leap dates remain accepted.
- Added regression coverage in `tests/nsePipeline.test.ts` for impossible month/day values and a valid leap day.
- Source commit: `7c1940b8996bab283c3eb0f54b156c88f3fad641`; test commit: `a02304576b30e931ad6fefdd68b27aa1e34482ae` (audit branch only).
- CSV `DATE1` parser already validates real calendar dates; Bhavcopy filename parser also uses strict calendar validation. IST date conversion uses a fixed +05:30 offset, appropriate for India.
- Remaining date review: EOD publication-time boundary and the user-visible pending-publication message need a focused test/behavior check; do not claim all date handling is closed yet.
- New CI on test commit `a023045` is running; no PASS claim until exact-head CI completes. PR #43 remains Draft/Open/Unmerged; `main` unchanged.
- Additional EOD-boundary review: `resolveLatestExpectedEodDate()` computes IST minutes but the current default decision is based on whether today's Bhavcopy is already cached; the calculated time is not used. This avoids prematurely marking today's file missing before publication, but after the expected publication window a still-missing EOD can remain outside the expected-session continuity set. `syncLatestBhavcopiesCatchup()` separately emits a pending-publication note when today's file is unavailable. Treat this as an open date/continuity behavior requiring deterministic tests at pre-publication and post-publication boundaries before changing it; no threshold or stock-selection rule has been altered.
- CI recheck on source/test commit `a023045`: focused Dashboard, EMA21/RSI14, and Paper Trading workflows all SUCCESS; full CI run `48057623561` remains `in_progress` in unit/regression tests, with build pending. Do not close Module 12 or merge PR #43 yet.


### Module 12 — deterministic NSE EOD publication boundary fix (2026-12-08)

- Completed the previously open time-boundary review in `resolveLatestExpectedEodDate()`.
- Root cause: the resolver calculated IST minutes but did not use them. With no explicit `asOfEodClosed`, today's session was included only when today's Bhavcopy was already cached; therefore an absent current-day EOD file could remain outside the expected-session continuity set even after the normal NSE publication window.
- Updated the default behavior: before ~18:00 IST, today's trading session is not marked missing unless its Bhavcopy is already validated/cached; from ~18:00 IST onward, today's trading session is included in the expected continuity set. Explicit `asOfEodClosed: true/false` continues to override the clock-derived default.
- Added an injectable `now` argument to the resolver and exported it for deterministic unit testing; production callers continue using the real clock by default.
- Added regression tests for 17:59 IST, 18:00 IST, an already-cached current-day Bhavcopy before publication, and both explicit EOD override values.
- Source commit: `7d2542c`; test commit: `10288d5` (audit branch only).
- This is date/continuity behavior only. No stock-selection criteria, thresholds, scoring, ranking, eligibility, or signal rules were changed.
- CI for the new exact test head is pending; do not claim PASS until the full workflow completes.
- Clarification on the earlier Full CI failure `48057623561`: its checkout was the older PR merge snapshot `61007b7` (branch head `e56b4ea`), not the later date-validation commit. The exact `a023045` merge snapshot `82271cf` completed Full CI successfully in run `48057535634` (447 passed, 0 failed, 2 skipped; build passed). This does not substitute for CI on the new publication-boundary commits.
- Module 12 remains IN_PROGRESS. Runtime deployment/reload evidence and final closure footprint remain outstanding. PR #43 remains Draft/Open/Unmerged; `main` unchanged.


### Module 12 — exact-head CI confirmation and runtime gate (2026-12-08)

- Full CI Run `48059459640` on exact test commit `10288d5f85a34bef270af0da5106b4ae6313a429`: SUCCESS. All observed stages completed: official NSE security-master validation, Typecheck, Lint, unit/regression tests, and production build.
- Focused Dashboard refresh integrity Run `48059459622`: SUCCESS.
- Focused EMA21/RSI14 audit Run `48059459762`: SUCCESS.
- Focused Paper Trading integrity Run `48059459676`: SUCCESS.
- The EOD boundary regression cases are therefore CI-verified on the exact test commit: 17:59 IST, 18:00 IST, cached current-day file before publication, and explicit true/false overrides.
- Added a separate runtime follow-up record at `audits/module-12-ci-runtime-followup-2026-12-08.md`, commit `1cbb15c8cbf9b38f0141c8f82d5fcb9ce6dd7bdf`.
- Re-reviewed archive dispatch tests: bare repository, HTTPS clone URL, SSH clone URL, unsupported host rejection, and safe HTTP 403 reporting are covered. Re-reviewed archive reader tests: HTTPS/SSH normalization and unsupported-host no-request behavior are covered. The workflow on `main` supports `workflow_dispatch`, writes only the archive directory, and targets `main`.
- Runtime is still NOT VERIFIED: the last readable AI Studio snapshot showed EOD 2026-12-08, continuity COMPLETE, 230 sessions, but still displayed `Bhavcopy archive repository configuration is invalid.` The connected browser context became unavailable during this follow-up, and no Reload Scanner click/POST response or deployed-branch confirmation was obtained.
- The actual AI Studio secret value and token permission remain unknown. Do not request or expose the token. If the warning persists after deployment, verify only the non-secret repository setting is canonical `digitalmf78-pixel/Stock-under-observation-`; for HTTP 403, verify the fine-grained token has Actions read/write permission and repository access.
- The audit-ledger update itself has no observed workflow run; do not represent that docs-only commit as independently CI-verified. The production source/test commit above is CI-green.
- Module 12 remains IN_PROGRESS until deployed runtime reload and archive dispatch are evidenced and final closure is recorded. PR #43 remains Draft/Open/Unmerged; `main` unchanged. Do not merge or begin another module before the runtime gate closes. No stock-selection logic, thresholds, scoring, ranking, eligibility, or signal rules changed.


### Module 12 follow-up — reload UI path static review (2026-12-08)
- Re-reviewed the protected /api/scanner/reload-all route and the App.tsx full-reload handler. Server sequence is pre-audit → conditional 200/220-session backfill → 30-day catch-up → awaited pipeline reload → T1/T2 snapshot sync → forced bulk/block sync → health + archive-dispatch response.
- Client sequence uses authenticated fetch and safe JSON parsing; successful responses refresh overview and increment scanner/stock refresh sequences. Partial failures still attempt a visible-state refresh and show an error.
- Notice remains fail-closed: only confirmed reload + COMPLETE continuity + no historical unavailable dates + no unmet 200-session backfill + archive dispatch TRIGGERED can show green.
- Reconfirmed reload sequence propagation to Screener, Signals, Stock Detail, Bot, No-Chase, T2T, IPO, Catalysts, Institutional Footprint, Recommended Picks and Paper Trading.
- Detailed footprint: audits/module-12-ci-runtime-followup-2026-12-08.md, commit 7f34fb87c86ff0e20c8e368bac34f409de46a617.
- Static review only; deployed runtime and manual Reload Scanner POST remain unverified. Module 12 remains IN_PROGRESS; PR #43 Draft/Open/Unmerged; main unchanged; no other module started.


### Module 12 — previously performed reload / archive runtime follow-up (2026-12-08)
- User confirmed Reload Scanner had already been performed; no repeat action requested.
- Latest read-only AI Studio snapshot: EOD 2026-12-08, continuity COMPLETE, 230 sessions, admin unlocked; archive warning still says repository configuration is invalid.
- Current `main` head `0b2da0e127155e0847365d9929173e7d4f90b831` has no associated `workflow_dispatch` run in the queried GitHub Actions history. No successful archive dispatch or HTTP 204 response is evidenced.
- Deployment source revision remains unknown from the read-only browser snapshot, so the warning may be from a stale deployed build or a malformed non-secret repository setting. The audited branch already includes HTTPS/SSH URL normalization; do not re-run the user's reload action.
- Detailed footprint: `audits/module-12-ci-runtime-followup-2026-12-08.md`.
- Module 12 remains IN_PROGRESS — code CI green; runtime archive persistence gate open. PR #43 remains Draft/Open/Unmerged; `main` unchanged. No other module started.


### Module 12 — latest main-head chart integration audit (2026-12-08)
- Reviewed main commit `f6cea27a4af4729441a01239fab8ed54d1dff369` chart integration (candlestick, EMA20/50, trade-level mapping, autoscale, App symbol navigation override) and related tests. No stock-selection logic modification found in the reviewed chart feature paths.
- Chart-specific test cases are green in CI logs. Main-head overall CI has the same 10 failing suite set as its prior main base CI; failure areas are pre-existing delivery/calendar integrity, tier/funnel, and zero-volume RVOL assertions. Audit branch has addressed those failures in its earlier verified CI state.
- Data inventory: main tree has 229 Bhavcopy CSV sessions (9 over 220); audit branch tree has exactly 220. No main-tree delivery CSV exceeds 50 MB.
- PR #43 branch/main diverged by 299 ahead / 1 behind; current GitHub mergeability false. Do not merge until branch-base sync, fresh full CI, and runtime archive gate pass.
- Detail footprint: `audits/module-12-ci-runtime-followup-2026-12-08.md`.


### Module 12 — fresh branch/main recheck and footprint (2026-12-08)
- Rechecked PR #43 / compare: branch head at recheck `4de8223c5e9a03f531aa3c9505cc7a851985f8f1`, current main `f6cea27a4af4729441a01239fab8ed54d1dff369`; diverged 301 ahead / 1 behind, PR mergeable=false. No merge attempted.
- Inspected the main intervening commit file inventory. It contains live-data/cache/snapshot/signal-history and backup updates alongside chart/UI code, so integration needs careful data/cache reconciliation; blindly merging risks overwriting fresher main-side persisted data.
- Latest detailed audit footprint commit: `febdf3e7f36749d379e7c71fbb4bc22502674615`, file `audits/module-12-ci-runtime-followup-2026-12-08.md`.
- Module 12 remains IN_PROGRESS; runtime archive evidence and safe branch reconciliation/fresh CI/mergeability remain open. No other module started; main untouched; selection logic unchanged.


### Module 12 — precise Bhavcopy retention reconciliation footprint (2026-12-08)
- Audited recursive Git trees at audit branch checkpoint `73836e8c4e82bb6e13f0cffde4790c89eb63fd8f` and main `f6cea27a4af4729441a01239fab8ed54d1dff369`; trees were not truncated.
- Dated Bhavcopy inventory: main 229 sessions; audit branch 220 sessions. Audit branch's 220 are exact SHA-identical overlap with main. Main's only nine branch-missing sessions are the older dates Jan 1, 2, 5, 6, 7, 8, 9, 12, 13 2026; no newer main-only or overlapping-SHA-different delivery files. Audit branch retained the latest 220 through 30 Nov 2026.
- Largest delivery CSV = 407,825 bytes (~0.39 MiB); no delivery CSV crosses the 50 MB ceiling. Delivery-data retention reconciliation concern is resolved, but broader non-delivery cache/snapshot/backup reconciliation remains required.
- PR #43 head at checkpoint `73836e8c4e82bb6e13f0cffde4790c89eb63fd8f`; compare is diverged 303 ahead / 1 behind; mergeability false. No exact-head CI runs/statuses observed; application-code CI PASS remains last evidenced at `a8bfb360adbe84dc412701d642f4f48b0232f64f`. Runtime archive dispatch evidence still open.
- Module 12 only. Reload Scanner was already done by user—do not request repeat. PR remains Draft/Open/Unmerged; main unchanged; no selection logic change.
- Detailed footprint: `audits/module-12-ci-runtime-followup-2026-12-08.md`.


### Module 12 — read-only AI Studio dashboard snapshot footprint (2026-12-08)
- Current connected dashboard readout: Latest EOD `2026-12-08`; Cached 230 NSE sessions (`2026-01-01 to 2026-12-08`). Reload Scanner and Unlock admin controls are present in the page text.
- Read-only browser context does not permit click or request/network inspection, and no Reload-result/continuity/archive-dispatch banner is exposed in the extracted snapshot. Therefore this readout alone cannot close runtime dispatch proof.
- User has already said Reload Scanner was performed; do not ask them to repeat it. Runtime archive evidence remains pending; PR #43 remains Draft/Open/Unmerged, main unchanged, no other module.
- Detailed audit footprint: `audits/module-12-ci-runtime-followup-2026-12-08.md`.


## Module 12 — Main-branch drift reconciliation footprint (2026-12-08)

### Read-only comparison checkpoint
- Audit branch ref: `audit/ema21-rsi14-detail-regression`; latest documented audit footprint before this reconciliation note: `3c32a7a048e1691e10e84e1dc93de953e9d87f70`.
- Current `main` ref observed: `f6cea27a4af4729441a01239fab8ed54d1dff369`.
- GitHub compare reports the branch is diverged: audit branch ahead by 305 commits and behind by 1; merge base is `0b2da0e127155e0847365d9929173e7d4f90b831`. This is not merge-ready; do not merge or force-update main.
- The single main-only commit includes nine older Bhavcopy sessions (Jan 1, 2, 5, 6, 7, 8, 9, 12, 13 2026), multiple research JSON caches and their `.bak` copies, historical signal session JSONs and backups, plus overlapping application paths: `server/nsePipeline.ts`, `src/App.tsx`, `src/components/BhavcopyCandlestickChart.tsx`, `src/components/CatalystGateView.tsx`, `src/components/InstitutionalFootprintDashboard.tsx`, `src/components/OverviewView.tsx`, `src/components/StockDetailView.tsx`, `src/types/trading.ts`, `src/utils/bhavcopyChartData.ts`, and `tests/stockActionPlanAndChartData.test.ts`.
- Main-only cache/session changes are live persisted research state, not disposable build cache. They must be reconciled deliberately and without overwriting main's newer values. The audit branch and main have overlapping code edits; this note does not claim conflict resolution.
- Combined status queries for observed main SHA and the latest audit footprint SHA returned no status entries. This is absence of reported checks, not CI PASS. Fresh exact-head CI evidence remains required.
- Read-only file comparison of five shared paths confirms different contents on main and audit branch; broad first/last common-block comparison is not a semantic diff and is not sufficient to select merge hunks. No source or data changes were made in this reconciliation step.

### Status / next gate
- Module 12 remains IN_PROGRESS; main drift audit identified, reconciliation unresolved, runtime gate open, fresh exact-head CI not verified.
- Keep selection logic, thresholds, tiers, scoring and signals unchanged. Keep main untouched. Continue precise path-level conflict reconciliation and cache/backup size/age audit before considering any merge.


## Module 12 — Main-only commit #800 and research-cache retention review (2026-12-08)

### Main-only commit content review
- Reviewed main-only commit `f6cea27a4af4729441a01239fab8ed54d1dff369` (209 changed paths; 1 commit ahead of the recorded merge base).
- Its application-code changes add EMA20/EMA50 fields to Stock Detail history and chart rendering, add chart trade-plan overlays sourced from existing Pre-Result / Institutional Footprint / Stock Action Plan data, and add chart autoscale/volume formatting helpers. The patch does not alter the stock-selection tier thresholds, ranking formula, candidate eligibility gates, or signal generation rules. These are user-visible chart/UI improvements and must not be discarded during reconciliation.
- Main-only persisted research data is fresher than the audit branch for the sampled files: Bulk/Block deals last sync 2026-12-08 (2,610 records vs 2,607), Nifty benchmark latest 2026-12-08 (129 bars vs 128), T1/T2 snapshots through 2026-12-07 (24 dates vs 23 through 2026-12-04), catalysts sync 2026-12-08 vs 2026-12-05, signal-session status sync 2026-12-08 vs 2026-12-07. Preserve these newer main values; do not replace them with older branch snapshots.
- Sampled research cache file sizes (main): bot screener ~0.38 MB, BSE map ~0.01 MB, bulk/block deals ~0.84 MB, catalysts ~0.16 MB, Indian fundamentals ~3.47 MB, live fundamental overrides ~5.84 MB, Nifty benchmark ~0.01 MB, T1/T2 snapshots ~0.75 MB, signal status ~0.09 MB. All sampled files are below the user's 50 MB per-file ceiling. No oversized cache found in this sample; full-tree byte-size inventory still required for every path.
- `server/filePersistence.ts` explicitly preserves `.bak` recovery copies and reads them when a primary JSON is corrupt. Therefore the `.bak` files are not safe to mass-delete as disposable cache. Historical `data/signal_history/sessions/*.json` are per-session signal outcome history, not automatically disposable temporary cache. No deletion was performed. A one-month cleanup rule must target only verified transient cache classes and must not delete recovery backups, fundamental evidence, Bhavcopy history, or signal outcome history without a separate retention policy.

### Main CI failure observed
- Main commit `f6cea27a4af4729441a01239fab8ed54d1dff369` triggered CI run #800 (`48076586670`), completed FAILURE. Typecheck and lint passed; unit/regression stage failed with 10 subtest failures (359 passed, 10 failed, 2 skipped; build skipped after test failure).
- Failing areas: delivery quantity baseline / off-calendar source date validation; tier classification and sequential funnel / A-B eligibility; market-aligned RVOL calendar integrity; zero-volume turnover/delivery baselines and pipeline CSV parsing. These are core regression tests, so main is not a green merge target at this checkpoint.
- The #800 patch does not modify the corresponding deliveryClassifier, funnelClassifier, or technicalIndicators source/test files. The failure is therefore recorded as a main-branch baseline issue requiring comparison with the audited branch's known-green code, not attributed to the chart-only additions without evidence. Do not weaken or rewrite selection tests to make CI green.
- The chart additions' own tests passed in run #800 (EMA20/50 standard-period/no-short-history tests, level mapping, and chart component rendering); this does not compensate for the unrelated 10 failures.

### Status / next gate
- Cache sample: size ceiling PASS for sampled files; retention safety REVIEW required; no deletions.
- Main-only UI/chart work: preserve and reconcile, not yet integrated.
- Main CI: FAIL (#800); audit-branch exact-head CI still not verified after the latest application-code checkpoint.
- Module 12 remains IN_PROGRESS. Main untouched; PR remains unmerged; no stock-selection logic, thresholds, scoring, tiers, or signals changed.


## Module 12 — Audited branch CI checkpoint vs main baseline (2026-12-08)

- Exact audit application-code checkpoint `a8bfb360adbe84dc412701d642f4f48b0232f64f` has CI #799 PASS, plus focused EMA21/RSI14 #284 PASS, Paper Trading #87 PASS, and Dashboard Refresh #64 PASS.
- Compared `a8bfb360...` to the subsequent application checkpoint `73836e8c4e82bb6e13f0cffde4790c89eb63fd8f`: GitHub reports only two audit documentation files changed (`AUDIT_PROGRESS.md` and `audits/module-12-ci-runtime-followup-2026-12-08.md`), with no application source/test changes. Later commits `cf09c689...` and `920787c...` are also audit-ledger-only documentation updates. Thus the code tree currently under review is unchanged from the exact green #799 code checkpoint; however GitHub did not report a new run for the docs-only heads.
- Main CI #800 failure is not a clean apples-to-apples code regression from the main-only chart patch. Main and audit branch share identical `server/deliveryClassifier.ts` and `server/funnelClassifier.ts` blobs at this checkpoint, while their regression test files differ. The audited branch test fixtures explicitly correct the minimum valid EQ baseline sample (15 valid EQ sessions rather than 10), avoid a date that is in fact a valid NSE session, and assert the documented T3 fallback when DeliveryQty ratio is invalid while T1/T2 remain blocked. Branch `technicalIndicators.ts` also differs from main, and branch's #799 CI had passed. Do not copy main's stale test expectations over the audited branch, and do not change production selection criteria to satisfy stale tests.
- This confirms the audited branch's code/test checkpoint is green, while main's older divergent baseline currently fails. Reconciliation still requires preserving the main-only chart improvements and freshest data while retaining the audited branch's validated source/test updates; no safe automatic merge has been performed.



### Module 12 — audited integration of main-only chart and live research state (2026-12-08)
- Continued from mobile audit head eccffdd8. The two newest mobile commits are documentation-only; they record main CI #800 failure and reconcile it with the last green audit-branch code checkpoint. Those audit records are preserved.
- Main-only commit f6cea27 is being integrated into the audit branch with its user-visible chart/EMA20/EMA50 improvements, while retaining the audited branch's validated source/test fixes. No main-only stale test fixtures are copied over.
- Chart correctness fixes: isolate the latest traded NSE series (EQ/BE/BZ/etc.) before candle and EMA generation; reject zero-volume/no-trade rows, invalid dates, and OHLC ranges that do not contain open/close; do not fabricate high/low values; keep EMA fallback full precision and SMA-seeded.
- Trade-level display safeguards: block vetoed, DISTRIBUTION_TRAP and WAIT_FOR_DATA Institutional Footprint levels; require unrestricted entry and rrValid === true for Pre-Result levels; enforce stop/entry/target ordering; derive RR labels from actual valid prices.
- UI state safeguards: selecting a symbol without a matching override clears stale chart-plan state; Stock Detail resets its override-source preference when a new override object arrives; inline chart request generations prevent stale request errors/loading state from affecting another symbol.
- Added tests for mixed EQ/BE chart history, no-trade and malformed OHLC rejection, full-precision EMA20/EMA50 fallback, institutional veto/non-actionable buckets, invalid Pre-Result RR, inverted price levels, stale overrides, and server EMA20/EMA50 series isolation.
- Main-only live data is preserved: Bulk/Block deals 2,610 records vs 2,607 on branch; Nifty benchmark 129 bars vs 128; T1/T2 snapshots 24 dates vs 23; catalysts and signal-session status refreshed on 2026-12-08. Fundamental cache has 732 entries (branch 726), live overrides 3,022 (branch 3,019), BSE map 430 (branch 422), bot screener cache 558 (branch 552).
- Delivery tree comparison remains exact: main has 229 dated Bhavcopy sessions plus the state CSV; audit branch has 220 plus the same state CSV. All 220 overlapping session blobs are identical; main's 9 extra files are older January 2026 sessions (01, 02, 05, 06, 07, 08, 09, 12, 13 Jan). Keep the branch's 220-session set; do not copy those older additions. Latest runtime dashboard snapshot still reports EOD 2026-12-08 and 230 cached sessions, so GitHub archive persistence is not yet proven current.
- Full-tree size check: no file exceeds 50 MB; largest delivery CSV is 407,825 bytes. There are 241 .bak recovery files, including 229 signal-history session backups (209 older than 30 days). Retain them: filePersistence/readJsonSafe use them for corruption recovery. They are not disposable cache. Historical signal-session JSON is durable history, not cache.
- Main-only CI #800 (run 48076586670) failed 10 existing delivery/funnel/calendar/volume subtests (359 passed, 10 failed, 2 skipped; typecheck and lint passed, build skipped). The audited branch's last exact application-code checkpoint a8bfb360 had Full CI #799 PASS plus EMA21/RSI14 #284, Paper Trading #87, and Dashboard Refresh #64 PASS. The integrated revision still needs fresh exact-head CI; no PASS claimed yet.
- No stock-selection criteria, thresholds, scoring, ranking, eligibility, tiers, or signal logic changed. PR #43 remains Draft/Open/Unmerged. Runtime archive dispatch/configuration remains open; user already performed Reload Scanner, so do not request another run.



### Module 12 — exact-head CI typecheck correction (2026-12-08)
- First integrated Full CI run 48087001679 reached typecheck and reported four TS2593 errors in tests/stockActionPlanAndChartData.test.ts. The new tests used test() although this file explicitly imports describe/it from node:test.
- Corrected the four new test declarations to it() and added an explicit rrValid=false Pre-Result regression case. The errors were test-harness identifiers, not production-code type errors; fresh exact-head Full CI and focused audits are required before PASS.
- The production code, data reconciliation, 220-session delivery set, and main-branch preservation remain unchanged by this test-only correction. Module 12 remains IN_PROGRESS; archive runtime evidence remains outstanding; do not merge PR #43 yet.


### Module 12 — latest dashboard and archive runtime recheck (2026-12-08)
- Connected AI Studio read-only snapshot: Latest EOD 2026-12-08; 230 cached sessions (2026-01-01 to 2026-12-08). The previously seen invalid-repository warning was not present in this extracted snapshot, but no reload POST response, archivePersistence status, deployed source SHA, or dispatch run ID was exposed.
- GitHub Actions queries for `workflow_dispatch` and `schedule` associated with current main head `f6cea27a4af4729441a01239fab8ed54d1dff369` returned no runs. Successful archive dispatch/persistence is not proven.
- Static review confirms archive workflow exists and its write permission/checkout/commit path is configured. Dispatch code defaults to the expected repo/workflow/main and tests cover owner/repo, HTTPS and SSH normalization plus missing-token/403 cases. Runtime secret values are inaccessible and must not be requested.
- PR #43 is Open/Draft/Unmerged and now reports mergeable=true. This does not close Module 12: runtime persistence remains unverified; do not merge or begin another module. Main unchanged; no selection logic changes. User already performed Reload Scanner; do not request repeat.
- Detailed evidence: `audits/module-12-ci-runtime-followup-2026-12-08.md`.


### Module 12 — PR/CI exact-head reconciliation (2026-12-08)
- Rechecked PR #43 after the latest audit-ledger commits: Open, Draft, Unmerged; mergeable=true. Compare against main reports 314 commits ahead and 0 behind, with merge base equal to main head `f6cea27a4af4729441a01239fab8ed54d1dff369`. This is a branch with 314 commits from the common base, not a claim that 314 commits were authored today.
- Verified exact application-code commit `c374afe01ef9e585fb4ed0dc773787a01e17ef38` has four completed successful PR-event runs: Full CI #802, EMA21/RSI14 #286, Paper Trading #90, and Dashboard Refresh #67. Subsequent commits `283ceb4` and `54d288c` are audit-documentation-only updates; no application code changed after the tested code commit.
- PR description still cites an older tested commit `10288d5f...`; the authoritative latest exact-code CI evidence is the four successful runs on `c374afe...` recorded in `audits/module-12-exact-head-ci-2026-12-08.md`. PR description was not editable through the available GitHub action, so do not treat its old SHA as the latest test checkpoint.
- Runtime archive persistence remains unverified; no merge and no main-branch change. Module 12 remains the only active audit.


### Module 12 — PR verification metadata corrected (2026-12-08)
- Updated PR #43 verification paragraph to reference the authoritative latest exact application-code CI checkpoint `c374afe01ef9e585fb4ed0dc773787a01e17ef38`: Full CI #802, EMA21/RSI14 #286, Paper Trading #90, Dashboard Refresh #67 (all completed successfully). Replaced the stale `10288d5f...` reference. Audit-ledger-only commits are explicitly identified as docs-only and not separately rerun.
- PR remains Draft/Open/Unmerged. Runtime archive persistence is still unverified; no workflow dispatch, main-branch write, or merge was performed.


### Module 12 — AI Studio workspace sync gate (2026-12-08)
- Read-only inspection of the connected Google AI Studio editor shows its toolbar reports changes available to push to GitHub, and its action history lists a separate 10-file edit/build session. These workspace edits are not evidenced as part of the current GitHub PR head and were not pushed or merged. Preserve the user's instruction to defer AI Studio ↔ GitHub synchronization until the complete audit sequence is finished.
- The deployed preview still reports Latest EOD 2026-12-08 and 230 cached sessions. It does not expose an archive dispatch result or persistent commit confirmation in the extracted page text. Runtime archive gate remains open.

### Module 12 — deployed snapshot and archive evidence checkpoint (2026-12-08)

- Connected deployed preview snapshot (`https://nse-v8-ecms-research.ai.studio/`) visibly reports `Latest EOD: 2026-12-08` and `Cached 230 NSE sessions (2026-01-01 to 2026-12-08)`. This confirms the page is rendering the stated latest EOD/session-cache labels; it does not by itself prove the reload POST response or archive persistence state.
- Read-only GitHub `main` archive listing contains 229 files matching `sec_bhavdata_full_DDMMYYYY.csv`; newest present file is `sec_bhavdata_full_07122026.csv` (2026-12-07), 405,918 bytes. No listed Bhavcopy CSV exceeds 50 MiB. A separate operational state CSV is also present in the directory.
- The latest archived CSV's Git history attributes its addition to user commit `f0c60a97ae42d35e5529b61185b725d60786fcbd` (`071226updated`, 2026-12-07T14:38:05Z), not to the Bhavcopy archive workflow. Therefore this file cannot be used as proof that the app-triggered GitHub Actions dispatch succeeded.
- The workflow definition on `main` is active and has both `workflow_dispatch` and scheduled triggers, checks out `main`, runs `scripts/sync-bhavcopy-archive.ts`, and commits validated files under `data/cache/delivery/`. This is static configuration evidence only.
- No archive workflow run was found in the latest 100 repository Actions runs, and no run was associated with the checked code/branch heads for `workflow_dispatch` or `schedule`. The app's runtime dispatch result remains unverified; no secret values were accessed or requested.
- Archive listing currently has 229 dated Bhavcopy CSVs while the sync script targets 220 validated sessions. Because no archive workflow execution was evidenced, this is an unresolved retention checkpoint, not yet a proven pruning-code defect. The pruning implementation removes files older than the oldest retained expected session and leaves later/unexpected-date files in place; verify the post-workflow directory and expected-session window before diagnosing or changing it. Do not alter scanner selection logic.
- Status remains IN_PROGRESS. Required closure evidence: (1) an actual app-triggered `POST /api/scanner/reload-all` response showing archive dispatch outcome, and (2) a successful `Persist NSE Bhavcopy Archive` workflow run with a resulting bot-authored archive commit (or a clearly documented no-change outcome). Do not merge PR #43 or start another module until these gates and the retention discrepancy are resolved.

### Module 12 — reload endpoint and retention regression trace (2026-12-08)

- Static route trace on the audit branch: `POST /api/scanner/reload-all` is protected by `adminAuth.requireAdminAuth`; it performs the 200-session continuity pre-audit, guarded backfill to 220 target sessions when needed, 30-day catch-up, pipeline reload, T1/T2 snapshot sync, Bulk/Block sync, then returns `archivePersistence: await dispatchBhavcopyArchiveWorkflow()` in the JSON response. Exceptions before that final call return HTTP 500; no successful app response was available to inspect in the connected read-only browser session.
- Client trace: `src/App.tsx` parses the reload JSON and passes it to `buildScannerReloadNotice`. The notice is green only when server reload is confirmed, Bhavcopy continuity is COMPLETE, and archive dispatch status is TRIGGERED; missing/failed dispatch remains a warning. This is static code-path verification, not deployed runtime proof.
- Existing focused tests cover the archive dispatcher outcomes (missing secret, successful 204 dispatch, HTTPS/SSH repo normalization, invalid host, 403 permission failure), reload notice success/warning states, and retention behavior. The retention regression test seeds 223 valid sessions, expects exactly 3 old files removed and 220 retained, and verifies the unrelated `v8_delivery_scan_streak_state.csv` remains intact; a separate test verifies fewer than 220 sessions causes no deletion.
- The currently observed 229 archived CSV files and newest date 2026-12-07 do not establish a retention defect because no archive workflow execution has been evidenced since the latest manual archive file commit. Re-check the repository after an actual workflow run before diagnosing the count.
- Runtime boundary: connected browser access in this session is read-only (`list_tabs` / `get_tab_context`); no click or POST action is available here. Do not simulate the authenticated reload call, ask for secrets, or mark runtime gates passed based on static tests.


### Module 12 — deployed Bhavcopy sync confirmation (2026-12-08)
- The connected deployed dashboard now visibly displays: `Scanner synced to latest validated NSE Bhavcopy (2026-12-08). Continuity: COMPLETE.` This is positive runtime evidence that the dashboard's Bhavcopy sync reached the validated 2026-12-08 dataset and reported complete continuity.
- The visible status text does not include the response's `archivePersistence.status`, workflow run ID, or a GitHub commit confirmation. Therefore it closes the data-sync/continuity observation only; it does not close the permanent GitHub archive persistence gate.
- Static cross-check: both `main` and the audit branch contain the same `bhavcopy-archive.yml` workflow; it is configured for `workflow_dispatch` and schedule, checks out `main`, runs `scripts/sync-bhavcopy-archive.ts`, and commits changed validated files. For main head `f6cea27a4af4729441a01239fab8ed54d1dff369`, the checked `workflow_dispatch` and `schedule` run queries returned no runs; the only returned push run was CI #800 (failure), not the archive workflow.
- Reader code defaults to the same repository and `main`, filters only date-parseable Bhavcopy CSVs, rejects empty/over-50-MiB files, validates downloaded CSV contents before atomic writes, and caps the selected archive at 220 files. Existing reader tests cover HTTPS/SSH repository normalization and invalid-host rejection.
- Module 12 remains IN_PROGRESS pending archive dispatch/run/commit evidence and resolution of the 229-versus-220 repository archive count after a real workflow run. No application code or stock-selection logic changed; PR #43 remains Draft/Open/Unmerged; do not merge or start another module.


### Module 12 — archive retention completion guard fix (2026-12-08)
- Verified workflow defect: `scripts/sync-bhavcopy-archive.ts` previously returned success whenever the 45-calendar-day recent-history check passed, even if `pruneBhavcopyArchiveToLatestSessions({ targetSessions: 220 })` returned `pruned: false`. The retention function correctly refused destructive pruning when the latest 220-session window was incomplete, but the caller ignored that refusal and allowed GitHub Actions to finish green.
- Fixed by adding `server/bhavcopyArchiveRetention.ts` with `requireCompleteBhavcopyRetention`, and requiring both `pruned === true` and exactly 220 retained sessions before the archive script can exit successfully. An incomplete retention result now fails the workflow with the reason, rather than reporting a misleading success. Existing data is not deleted by this guard.
- Added `server/bhavcopyArchiveRetention.test.ts` covering successful 220-session retention, incomplete retention, and inconsistent retained-session counts. Existing retention tests continue to verify that fewer than 220 sessions causes no deletion.
- Changed application/script files: `scripts/sync-bhavcopy-archive.ts`; added `server/bhavcopyArchiveRetention.ts` and `server/bhavcopyArchiveRetention.test.ts`. No scanner selection logic, scoring, thresholds, tiers, ranking, or signal behavior changed.
- Exact code head: `387d02a4537e0b2d5d0a090161b6653dcaaa764e`. Fresh exact-head CI is running: Full CI #814, EMA21/RSI14 #298, Paper Trading #102, Dashboard Refresh #79. Do not mark PASS until all complete successfully.
- PR #43 remains Draft/Open/Unmerged. Module 12 remains IN_PROGRESS pending these checks plus actual archive workflow execution and GitHub persistence/retention evidence. Main remains untouched; no Google AI Studio sync.


### Module 12 — retention retry behavior follow-up (2026-12-08)
- Refined the new retention guard so an incomplete 220-session window is retried within the existing four-attempt / five-minute retry policy instead of failing immediately on the first incomplete retention result. The workflow still exits non-zero after the final attempt if 220 validated sessions cannot be retained.
- Latest application/script code head: `d1f00eda5a2d80f21c40ca2f82f31754933c1708`. The prior Full CI #814 and focused #298/#102/#79 runs were associated with the preceding code head `387d02a...` and do not verify this final retry adjustment. Fresh latest-head checks are pending; two focused workflows (EMA21/RSI14 #300 and Dashboard Refresh #81) were observed queued at the time of this note. No PASS claimed for the latest code head.
- Module 12 remains IN_PROGRESS. PR #43 remains Draft/Open/Unmerged; main and Google AI Studio remain untouched.


### Module 12 — deployed sync notice scope check (2026-12-08)
- The deployed Overview shows the Bhavcopy sync confirmation text and COMPLETE continuity, but the captured visible notice does not include an archive-dispatch status or workflow URL. In the audit branch, `OverviewView.handleSyncBhavcopy` calls `/api/scanner/reload-all` and renders `buildScannerReloadNotice`, which appends the `archivePersistence` message and warns when it is missing. The deployed source revision is not exposed, so this is recorded as a deployed-vs-audit-branch UI evidence gap, not proof of a code regression.
- The visible EOD/continuity confirmation is positive data-refresh evidence only. It does not prove that GitHub Actions was triggered or that the archive commit was persisted. Preserve the user's no-sync-to-AI-Studio instruction until the full audit set is complete.


### Module 12 — main-branch archive workflow retention guard gap (2026-12-08)
- Compared the actual archive workflow target with the audit branch. `.github/workflows/bhavcopy-archive.yml` on `main` checks out `main` and runs `scripts/sync-bhavcopy-archive.ts` from `main`, not the unmerged PR branch.
- Confirmed a concrete defect remains on `main`: after `pruneBhavcopyArchiveToLatestSessions({ targetSessions: 220 })`, the main-branch script logs the result and returns success whenever `audit.recentHistoryComplete` is true, without checking `retention.pruned` or `retention.retainedSessions`. The retention function itself safely refuses deletion when the latest 220-session window is incomplete, but the workflow can still finish green despite that refusal.
- The audit branch contains the guard module `server/bhavcopyArchiveRetention.ts` and invokes `requireCompleteBhavcopyRetention(retention, 220)`, retrying within the existing four-attempt policy before failing. This is the intended correction; it is not yet active in the `main` workflow because PR #43 remains unmerged.
- Latest PR head checked: `58b0b5926fc4fa82211bddd5e2fdd27cb47f80c6`. Focused workflows on that head passed: Paper Trading #106, Dashboard Refresh #83, EMA21/RSI14 #302. Full CI #818 was still in progress at inspection (verify job had only started checkout); no full-CI PASS claimed yet.
- PR #43 remains Draft/Open/Unmerged. Do not merge until Module 12 runtime and exact-head CI gates are closed. No changes made to `main`, deployed AI Studio, stock-selection rules, thresholds, tiers, ranking, or signal behavior.


### Module 12 — exact application-code CI completion (2026-12-08)
- Rechecked all four PR-event workflows associated with application-code commit `58b0b5926fc4fa82211bddd5e2fdd27cb47f80c6`: Full CI #818 completed SUCCESS; Paper Trading #106 SUCCESS; Dashboard Refresh #83 SUCCESS; EMA21/RSI14 #302 SUCCESS. All returned jobs are completed successfully.
- Current PR head is `fb8294484f65bc9deeb9fdeabda842f5e2c99deb`; this commit changes only `AUDIT_PROGRESS.md` and adds the verified CI completion / main-branch retention-guard finding. No application code changed after the exact-code CI checkpoint.
- The archive workflow is still configured on `main` to checkout `main`, where the retention-result guard is absent. The audit-branch guard fix is therefore not active in production until the audit is closed and the approved merge occurs. No archive `workflow_dispatch` run was found for the checked main-head query; app runtime dispatch status remains unverified.
- Module 12 remains IN_PROGRESS. PR #43 remains Draft/Open/Unmerged. No main or AI Studio changes; no scanner selection criteria or signal logic changes.

### Module 12 — scheduled Bhavcopy archive run and persistence verified (2026-12-08)
- Re-queried the full Actions run history with pagination and found the previously missed archive workflow executions. Active workflow ID: 443101875, name Persist NSE Bhavcopy Archive.
- Scheduled run #7, run ID 47976667199, completed SUCCESS on main at 2026-12-08T03:10:14Z. Its sync-and-persist job and both material steps — “Download and validate daily NSE Bhavcopy files” and “Persist validated daily CSV files to GitHub” — completed SUCCESS.
- Confirmed the workflow produced a bot-authored GitHub commit: d6ddc21dd05deb516377f9a85b079f91d9c8abd5, message “Persist NSE Bhavcopy archive”, timestamp 2026-12-08T03:10:47Z. The commit adds nine dated Bhavcopy CSVs (01, 02, 05, 06, 07, 08, 09, 12, 13 Jan 2026) under data/cache/delivery/. This is direct evidence that the scheduled archive workflow successfully persisted validated files to GitHub.
- Also found manual workflow_dispatch runs #4, #5, and #6 (run IDs 47674563749, 47675778164, 47677223255); all completed SUCCESS, with both download/validation and persistence steps successful. These are workflow-manual runs, not proof that the dashboard button initiated them.
- Latest PR head before this ledger update: fa0f819c4c11868da16b3218536c00ab74ff8842. Exact-head PR-event checks all completed SUCCESS: Full CI #820 (run 48109116252), EMA21/RSI14 #304 (run 48109116194), Paper Trading #108 (run 48109116426), and Dashboard Refresh #85 (run 48109116188).
- Runtime evidence already supplied by the user confirms the deployed scanner reported “Scanner synced to latest validated NSE Bhavcopy (2026-12-08). Continuity: COMPLETE.” However, the visible message did not expose archivePersistence.status, the workflow run ID, or a correlation to the scheduled/manual workflow runs above. Therefore the data-sync/continuity and scheduled GitHub persistence gates are now evidenced; the specific app-button-to-workflow dispatch link remains unverified.
- Do not repeat the user's Reload Scanner action merely to reproduce the continuity notice. If the full response becomes available through the connected browser/Work session, inspect its archivePersistence field; otherwise retain this as the sole remaining runtime evidence gap.
- Module 12 remains IN_PROGRESS. PR #43 remains Draft/Open/Unmerged. The main retention-result guard gap remains real: the successful scheduled run used the main script, which still does not fail when the retention function returns pruned: false. The audit-branch guard fix must remain unmerged until the sequential audit policy allows merge. No selection logic, thresholds, scoring, tiers, ranking, or signal behavior changed; no AI Studio sync.

### Module 12 — archive run #7 retention outcome cross-check (2026-12-08)
- After scheduled run #7 and its bot commit, re-read the main-branch delivery directory: it contains 229 dated Bhavcopy CSVs, not the 220-session target. Maximum CSV size is 407,825 bytes, below the 50 MiB cap.
- The run #7 bot commit added nine January 2026 files (01, 02, 05, 06, 07, 08, 09, 12, 13 Jan). The main-branch archive script still has no requireCompleteBhavcopyRetention guard and returns success after logging the retention result. This confirms the workflow can be green while leaving the archive above the target retention count; the older files were added and not pruned in this run.
- The audit-branch guard fix is specifically intended to fail/retry when retention does not return exactly 220 validated sessions. Keep this correction in PR #43; do not patch main directly or bypass the user's sequential audit/merge rule.
- This does not indicate a file-size violation or destructive deletion. It is a retention enforcement / workflow-success reporting defect on main. Module 12 remains IN_PROGRESS until the deployed app-button dispatch correlation is verified and the full audit sequence permits the PR merge.

### Module 12 — correction: archive run #7 logs and subsequent main re-addition (2026-12-08)
- Correction to the immediately preceding archive notes: run #7 did NOT add nine January files. Its job log explicitly shows retention pruned nine oldest files, returned pruned=true and retainedSessions=220 (latest consecutive validated window 2026-01-14 through 2026-12-07), and the bot commit d6ddc21 deleted those nine CSVs. The previous wording that the bot commit added them was incorrect.
- The full job log confirms the archive workflow ran on main at commit de3726f, found 229 validated CSV files and complete recent continuity, then pruned exactly nine. The GitHub persistence step committed those deletions and pushed main successfully. Therefore scheduled archive sync, retention execution, and GitHub deletion persistence all passed in that run.
- A later main commit, f6cea27 (2026-12-08T14:01:31Z; author/committer digitalmf78-pixel; message “120826updated7:29pm”), re-added those same nine January CSV paths. This later commit also changed research cache and signal-history files. The commit metadata identifies the repository owner as author; its origin/workspace is not established by this audit, so do not attribute it specifically to AI Studio.
- Current main tree at f6cea27 again contains 229 dated Bhavcopy CSVs. This is a later re-addition after the successful workflow retention commit, not evidence that run #7 failed. No CSV exceeds 50 MiB (largest observed 407,825 bytes).
- The main-branch script still has a fail-open code path: if recentHistoryComplete is true but retention returns pruned=false / retainedSessions not equal to 220, it logs the result and returns success. Run #7 did not exercise this failure case because retention returned pruned=true and 220; the audit-branch guard fix remains justified by the untested failure path, not by run #7.
- Runtime dashboard message from the user confirms Bhavcopy sync and complete continuity, but does not expose archivePersistence.status or a correlated dispatch run ID. Scheduled run #7 and manual runs #4–#6 are not proven to have been triggered by the dashboard button. Keep Module 12 IN_PROGRESS; PR #43 Draft/Open/Unmerged; no main patch or AI Studio sync.

### Module 12 — main versus audited-branch Bhavcopy set reconciliation (2026-12-08)
- Compared complete recursive Git trees at current main head f6cea27 and the audit branch tree at a2d8fe7. Main has 229 dated Bhavcopy CSVs; audit branch has exactly 220.
- All 220 shared dated files have identical Git blob SHAs. The only nine main-only files are the oldest January 2026 sessions: 01, 02, 05, 06, 07, 08, 09, 12 and 13 January. The audit branch has no additional/different Bhavcopy session files.
- This proves the audit branch archive is the exact latest-220 set currently present on main, with the nine older extras removed. It also isolates the current main discrepancy to the later owner-authored f6cea27 commit re-adding those nine old paths; no mismatched content exists in the 220 retained sessions.
- The 50 MiB cap remains satisfied: largest dated CSV observed on main is 407,825 bytes. No archive content was altered by this read-only comparison.
- Browser connector recheck still fails because it requires the originating browser context; available browser actions are read-only tab listing/context only. No deployed POST response or archivePersistence field can be retrieved from this session. Do not ask the user to repeat Reload Scanner just to recreate the already-confirmed continuity notice.


### Module 12 — archive workflow run #9 verification (2026-12-09)
- Re-read GitHub Actions run #9 (run ID 48224490942), workflow `Persist NSE Bhavcopy Archive`, triggered by `workflow_dispatch` on main at commit `4981c7fb5dcf4cd1c853d0d39132567d19768158`. Job `sync-and-persist` and all six substantive steps completed SUCCESS.
- Full job log confirms latest cached and expected EOD date both `2026-12-08`; 2026-12-09 is correctly reported unavailable because the run occurred before NSE's approximately 18:00 IST EOD publication window. No missing recent sessions and no invalid files were reported.
- Archive validation found exactly 220 validated files. Retention returned `pruned: true`, `retainedSessions: 220`, and the exact latest consecutive window `2026-01-16 through 2026-12-08`; no files needed removal. GitHub persistence step reported “No new or repaired Bhavcopy files to commit.” This verifies the archive was already persisted and complete through the latest available EOD as of this run.
- This run is a user-triggered GitHub `workflow_dispatch`; it is NOT evidence that the dashboard Reload Scanner button dispatched the workflow. No correlated app response containing `archivePersistence.status=TRIGGERED` or matching workflow run ID has been captured. Runtime dashboard-dispatch gate therefore remains OPEN.
- Re-inspected the main script `scripts/sync-bhavcopy-archive.ts`: it still returns success immediately after calling retention whenever recent continuity is complete, without checking `retention.pruned` or `retainedSessions === 220`. Run #9 passed retention normally and did not exercise this fail-open branch. The audit-branch `requireCompleteBhavcopyRetention` guard remains the required correction; keep it in PR #43 and do not patch main or merge before the full sequential audit policy allows it.
- No stock-selection logic, thresholds, scoring, tiers, ranking, eligibility, or signal behavior changed. No Bhavcopy files were modified by this audit. PR #43 remains Draft/Open/Unmerged; no Google AI Studio sync.


### Module 12 — incoming main-branch data delta after last audited base (2026-12-09)
- Compared the audit PR base `f6cea27a4af4729441a01239fab8ed54d1dff369` with current main. Main is two commits ahead: `668224542df8ccaea9c84a1b7d9a6a564b35bacf` (“Persist NSE Bhavcopy archive”) and `4981c7fb5dcf4cd1c853d0d39132567d19768158` (“Refresh official NSE security master”). The audit branch/PR has not yet incorporated these two main commits; PR #43 is consequently two commits behind main.
- The archive commit removes the ten oldest dated CSVs (2026-01-01, 01-02, 01-05, 01-06, 01-07, 01-08, 01-09, 01-12, 01-13, 01-14) and adds `sec_bhavdata_full_08122026.csv`. This is consistent with the run #9 evidence: latest 220-session archive now spans 2026-01-16 through 2026-12-08. No application code changed in this archive commit.
- The security-master refresh commit updates only `data/inputs/nse_security_master.json`: equity count changes from 2,651 to 2,644; ETF remains 368, REIT 4, InvIT 6. It includes updated NSE series/instrument records (including BNALTD and SALASAR moving EQ→BE in the published master) and additions/removals shown in the exact commit diff. Treat this as a source-data refresh, not a code-rule change; verify that the scanner consumes the refreshed master and continues to gate EQ Mainboard eligibility without altering selection thresholds.
- No code merge or main-branch write was performed. These two commits are recorded as incoming changes for the sequential audit; audit branch remains separate until the changes are reconciled and the user's full-audit merge condition is met. PR #43 remains Draft/Open/Unmerged; no Google AI Studio sync.


### Module 12 — durable archive deployment configuration audit (2026-12-09)
- Re-read `BHAVCOPY_ARCHIVE_SETUP.md`, `.env.example`, and the audited `server.ts` reload route. The server-side dispatch is called after the scanner reload paths and returns its `archivePersistence` result in the API response; the token is not sent to browser code.
- Documented deployment values are: `BHAVCOPY_GITHUB_REPOSITORY=digitalmf78-pixel/Stock-under-observation-`, `BHAVCOPY_ARCHIVE_WORKFLOW=bhavcopy-archive.yml`, `BHAVCOPY_ARCHIVE_REF=main`; required secret is `BHAVCOPY_GITHUB_TOKEN`, a repository-scoped fine-grained token with Actions: Read and write. Redeploy/restart is required after changing secrets.
- The earlier deployed UI message “Bhavcopy archive repository configuration is invalid.” maps to the dispatcher's repository-normalization failure branch, not to a failed NSE download. The code accepts owner/repo or a standard GitHub HTTPS/SSH clone URL; the documented canonical owner/repo value above avoids ambiguity. Actual Google AI Studio secret values are not inspectable from GitHub and were not read or changed in this audit.
- Runtime gate remains OPEN until the deployed API response confirms `archivePersistence.status === 'TRIGGERED'` (or captures a specific safe failure), followed by the resulting workflow run. Do not expose token values. No app code, selection logic, or deployment secret was changed.


### Module 12 — dashboard dispatch source-to-UI integration and CI verification (2026-12-09)
- Traced the audited `POST /api/scanner/reload-all` route end-to-end: admin auth guard → pre-audit/backfill when required → 30-day catch-up → pipeline reload → T1/T2 snapshot sync → bulk/block sync → overview health snapshot → response with `reloaded: true`, EOD dates, `todayPublishedYet`, `bhavcopyHealth`, and server-side `archivePersistence` dispatch result. No missing response field was found for the scanner notice payload.
- Traced both dashboard entry points: App-level Reload Scanner and Overview Bhavcopy sync both POST to `/api/scanner/reload-all` and build their notice from the returned payload. The notice is green only when reload is confirmed, health continuity is COMPLETE, no relevant unavailable dates/backfill shortfall remain, and `archivePersistence.status === 'TRIGGERED'`; missing/failed dispatch stays warning. This is consistent with the desired durable-archive safety rule.
- Reviewed the dispatch helper and tests: token is read server-side only; no token is returned to client; repository, workflow filename, and branch are validated; HTTP 204 maps to TRIGGERED; missing token maps to NOT_CONFIGURED; non-204/network errors map to FAILED. Existing tests cover these cases and HTTPS/SSH normalization.
- GitHub checks for current audit head `2010a63bbd5f9d29cf3bf8decedfa23ad0aa16ae` all completed SUCCESS: verify, focused-dashboard-refresh-tests, focused-paper-trade-tests, focused-indicator-tests, and all three independent-build checks. These are CI checks on the audit branch; they do not substitute for deployed runtime proof.
- Source-to-UI integration audit: PASS. Live deployment dispatch correlation remains NOT VERIFIED because no authenticated app response / matching workflow run ID is available in the connected session. Do not ask the user to repeat a reload just to recreate a banner; use an existing deployment/API trace if available. Module 12 stays IN_PROGRESS until this runtime evidence and remaining module checklist are closed.
- No stock-selection logic, scoring, thresholds, tiers, ranking, eligibility, or signals changed. No production/main changes, merge, or AI Studio sync.


### Module 12 — official NSE security-master refresh data validation (2026-12-09)
- Compared main's refreshed security master (`fetchedAtUtc=2026-12-09T00:54:43Z`) with the audit branch's prior snapshot (`2026-12-07T16:38:43Z`). Main snapshot parses as 3,022 records: 2,644 EQUITY, 368 ETF, 4 REIT, 6 InvIT. Prior snapshot had 3,029 records: 2,651 EQUITY, 368 ETF, 4 REIT, 6 InvIT. Snapshot totals and category counts reconcile exactly.
- Equity-series distribution changed from EQ 2,437 / BE 174 / BZ 40 to EQ 2,436 / BE 175 / BZ 33. The official master moves BNALTD and SALASAR from EQ to BE; the mainboard eligibility method in `server/nsePipeline.ts` explicitly requires an NSE master record with `instrumentType === 'EQUITY'` AND `series === 'EQ'`, so these two now correctly fail the existing Mainboard EQ gate. No threshold/scoring/ranking rule was modified.
- Four equity symbols were added (BAJAJNIV EQ, MATANGI BE, MONOMARK BE, SWARA EQ); eleven were removed, including the prior MAHSCOOTER record whose ISIN now appears under BAJAJNIV, plus records no longer present in the official equity source. ETF/REIT/InvIT counts remained unchanged. These are official source-data changes, not application logic edits.
- Reviewed `loadNseSecurityMaster`: malformed records, conflicting same-symbol equity series, and insufficient unique symbols cause the master to be rejected and the Mainboard universe to fail closed. Explicit ETF/REIT/InvIT overlap exclusion is retained. Existing parser tests cover series preservation, non-equity classification, duplicate/conflicting records, stale and incomplete snapshots.
- Security-master refresh data audit: PASS for snapshot structure/count reconciliation and existing EQ-only Mainboard gating. Keep in mind this is a source update that can naturally change eligible symbols; it does not alter the user's selection criteria. No data or code changed by this read-only check.


### Module 12 — security-master scheduled refresh workflow and persistence-path audit (2026-12-09)
- Re-read `scripts/sync-nse-security-master.ts`, `.github/workflows/nse-security-master.yml`, `server/nseSecurityMaster.ts`, `server/nseSecurityMaster.test.ts`, and the audited `server/nsePipeline.ts` on the audit branch.
- The refresh workflow is active in GitHub (workflow ID 444403697). It runs on a 14:30 UTC / 20:00 IST schedule Monday–Saturday, on relevant source/workflow pushes, and via manual dispatch; it checks out `main`, uses Node 22 + frozen Bun dependencies, runs the sync script, then commits/pushes only the validated snapshot when its content changes. Contents write permission is explicitly scoped at workflow level.
- Sync-script failure handling is fail-closed: all four official NSE source CSVs must download successfully; response status, declared and streamed size (5 MiB), empty body, invalid UTF-8 and HTML masquerading as CSV are rejected. The snapshot builder rejects missing symbol/series, duplicate symbols and conflicting equity series; minimum source-category counts are checked before persistence. Data is written to a temporary file and atomically renamed only after successful validation. The workflow's persistence step is reached only after the script exits successfully; no partial snapshot is committed on validation failure.
- Existing unit tests cover series preservation, explicit ETF/REIT/InvIT classification, duplicate/conflicting equity rows, and stale/incomplete snapshots. No code changes made during this review.
- The mainboard gate is consistently used in the inspected scanner entry points: screener-row construction, expected EOD signal universe, expected per-date universe counts, historical/generated signal merge, and T1/T2 historical snapshot construction. It requires the official master record to be EQUITY + EQ and matches the effective Bhavcopy series to that master record. This confirms the refreshed source-data series change is consumed by the same existing eligibility gate; scoring, thresholds, tiering and ranking are not altered.
- Defense-in-depth follow-up noted (not yet a demonstrated live-data defect): `validateNseSecurityMasterSnapshot` verifies schema/provenance/freshness, minimum declared category counts and total record-count arithmetic, while the pipeline loader checks malformed records, conflicting equity series and minimum unique symbols. The snapshot validator does not independently recompute per-category counts from records or reject every duplicate same-type record at load time. The official sync builder already prevents such duplicates in newly generated snapshots; consider adding persisted-snapshot corruption tests/stronger loader validation before calling the ingestion boundary fully hardened. No selection-rule change or production edit made.
- The active workflow's latest run/job outcome was not independently available through the connected GitHub run-list capability in this inspection. The data commit `4981c7fb5dcf4cd1c853d0d39132567d19768158` is verified as the refreshed snapshot commit, but this note does not claim a particular workflow run ID or run status. The earlier snapshot count/series reconciliation remains the data audit evidence.
- Security-master refresh source/pipeline audit: SOURCE PATH PASS; persisted-snapshot corruption hardening remains a follow-up review item. Module 12 remains IN_PROGRESS because the dashboard-triggered archive dispatch runtime correlation is still open. PR #43 remains Draft/Open/Unmerged; no main write, merge, or Google AI Studio sync.


### Persisted NSE Security Master corruption guard — audit-branch fix (2026-12-09)
- Closed the defense-in-depth gap found above on the audit branch only. `validateNseSecurityMasterSnapshot` now validates integer category counts, record field types/symbol shape, non-empty EQUITY series, per-instrument-type duplicate symbols, and recomputes actual category totals against declared counts.
- Cross-category symbol overlap remains permitted intentionally so the existing explicit ETF/REIT/InvIT exclusion precedence is preserved. No Mainboard eligibility, scoring, thresholds, tiers, or ranking logic changed.
- Added regression tests for category-count mismatch, duplicate same-type records, malformed persisted records, and permitted cross-category overlap.
- Changes are on PR #43 head commit `418919c865c0371d048f346f84fdc60a33c0aa69`. The connected GitHub status/run lookup currently reports no checks for this latest commit, so these tests are NOT marked passed yet. Require the PR CI run to finish green before considering this fix audited.
- PR #43 remains Draft/Open/Unmerged. No main branch write or Google AI Studio sync. Module 12 remains IN_PROGRESS pending CI and live dashboard archive-dispatch correlation.


### NSE Security Master NOTE-row corruption and deterministic CI correction — 2026-12-09
- Investigated the failing PR checks from head `9a195194bdf1337ed389643f1abd4468a8b8e195`. The committed NSE snapshot contained two REIT/InvIT explanatory NOTE footer lines incorrectly stored as symbols. They had empty series/ISIN and invalid symbol text. The persisted-snapshot validator correctly rejected the entire snapshot; `NsePipelineEngine.loadNseSecurityMaster` then failed closed and cleared the Mainboard map. This explains why the data-dependent Fundamental Audit tests found no tiered symbols in the merged CI tree.
- Corrected the latest official snapshot on the audit branch only: retained its 2026-12-09 fetch timestamp, removed the two non-security NOTE rows, and recomputed counts to EQUITY 2,644 / ETF 368 / REIT 3 / INVIT 5 (3,020 records total). Independent structural scan now finds zero malformed records and zero NOTE rows.
- Hardened `parseSymbolList`: skip only known NOTE footers; reject every other malformed non-empty symbol rather than silently accepting it. Added regression coverage for NOTE rows and malformed symbols.
- Reordered persisted-snapshot validation so malformed records, duplicate same-category symbols, and category-count mismatches are identified before minimum-universe completeness checks. Cross-category overlap remains allowed for the explicit ETF/REIT/InvIT exclusion precedence. No scanner selection rules or scoring logic changed.
- The previous focused-indicator PR workflow and CI workflow both attempted to download the live NSE InvIT CSV during pull-request CI; GitHub Actions received HTTP 403 for `INVITS_L.csv`. This was an upstream access failure, not a test assertion. Added `scripts/validate-nse-security-master.ts` and changed the two PR CI workflows to validate the checked-in, fresh, official snapshot offline. The separate scheduled official-source refresh workflow still downloads all four NSE source files and fails closed if any source is unavailable; no source is silently substituted.
- The failed run evidence was inspected: EMA21/RSI14 run `48228934478` stopped at the NSE HTTP 403; CI run `48228934251` had four failing subtests (two validator test expectation-order issues and two data-dependent Fundamental Audit assertions caused by the rejected snapshot). Dashboard refresh and Paper Trading focused checks were green on that run.
- Latest code/data changes are on audit branch `audit/ema21-rsi14-detail-regression`; the PR checks for the final branch head are pending re-run/verification. Module 12 remains IN_PROGRESS until final CI is green and the deployed dashboard's archive workflow dispatch is correlated to a real GitHub Actions run. PR #43 remains Draft/Open/Unmerged; no main write or Google AI Studio sync.


## Module 12 — exact current PR-head CI checkpoint (2026-12-09 10:05 IST)
- Re-read PR #43 metadata: Draft/Open/Unmerged; current head `78ad87be8152604195256e00bb2b241a053de186`; base `main` at `f6cea27a4af4729441a01239fab8ed54d1dff369`. No merge or Google AI Studio sync performed.
- Queried GitHub Actions runs for the exact current PR head. All four required workflows completed SUCCESS on this exact SHA: Full CI #843 (run `48229674265`), EMA21/RSI14 #327 (run `48229674359`), Dashboard Refresh #108 (run `48229674319`), Paper Trading #131 (run `48229674516`).
- These exact-head results supersede the earlier note that only the prior tested head had CI evidence. They do not establish deployed runtime behavior.
- Module 12 remains IN_PROGRESS solely for the outstanding deployed Reload Scanner runtime proof: the full reload response must show `archivePersistence.status === 'TRIGGERED'` and be correlated to a GitHub `bhavcopy-archive.yml` workflow run. The static UI notice and manually/scheduled triggered archive runs are not substitutes for this correlation.
- Attempted to read the connected local browser tabs for the deployed app, but the browser connector reported that the originating browser context is unavailable. No runtime endpoint or secret was accessed. Reconnect ChatGPT in the browser extension / provide the deployed app session when runtime UI verification is required.
- No stock-selection rules, thresholds, ranking, tier criteria, or signal behavior changed in this checkpoint.


## Module 12 — current branch integration and dispatch-path recheck (2026-12-09)
- Rechecked exact PR #43 state after the CI checkpoint: Draft/Open/Unmerged; branch head is `0f62277cc7868b96e7ed0d44e4430cf1b9975ac7`. The immediately preceding application-code head `78ad87be8152604195256e00bb2b241a053de186` has all four exact-head workflows SUCCESS (CI #843, EMA/RSI #327, Dashboard Refresh #108, Paper Trading #131); the subsequent commit changes only this audit ledger.
- Re-read the dispatch helper, its unit tests, `POST /api/scanner/reload-all`, and the shared dashboard notice builder/tests. Source-level path is consistent: server-only token; validated repository/workflow/ref; GitHub 204 => TRIGGERED; reload response includes the dispatch result; UI only shows green when reload/continuity/archive requirements all pass. This remains static/source verification, not live deployment evidence.
- Checked branch integration against current main: audit branch is 358 commits ahead and 2 commits behind; merge base remains `f6cea27a4af4729441a01239fab8ed54d1dff369`, main head is `4981c7fb5dcf4cd1c853d0d39132567d19768158`. The two incoming main commits concern Bhavcopy archive retention/data and official NSE Security Master snapshot. They must be reconciled and the integrated head re-audited at final integration; no premature merge or main write.
- Runtime proof is still unavailable: the connected browser tool cannot access its originating browser context, and the public GitHub Actions run listing does not expose a workflow_dispatch run attributable to the deployed app. Manual/scheduled archive runs are not substitutes. Do not ask the user to repeat a reload; use an existing deployment trace/session when accessible.
- No stock-selection rules, thresholds, ranking, tiers, eligibility, or signal logic changed. No Google AI Studio sync or merge.


## Module 12 — latest exact-head CI and main-branch data integration audit (2026-12-09)
- Rechecked PR #43 metadata: Draft/Open/Unmerged; current audit head `49bda542e56e0685aed23d947028fba0578440d9`; base/main observed at `4981c7fb5dcf4cd1c853d0d39132567d19768158`. No merge or Google AI Studio sync.
- Queried pull-request workflow runs for the exact current head `49bda542...`: Full CI #845 (run `48230741644`), EMA21/RSI14 #329 (run `48230741678`), Paper Trading #133 (run `48230741732`), and Dashboard Refresh #110 (run `48230741627`) all completed SUCCESS on that exact head. This supersedes older head-only CI references.
- Rechecked branch topology: audit branch is 359 commits ahead and 2 commits behind main, with merge base `f6cea27a4af4729441a01239fab8ed54d1dff369`. The two incoming main commits are the Bhavcopy archive persistence commit `668224542df8ccaea9c84a1b7d9a6a564b35bacf` and NSE Security Master refresh commit `4981c7fb5dcf4cd1c853d0d39132567d19768158`. No integration/merge was attempted.
- Re-read the incoming main Bhavcopy archive script against the audit branch. Main still calls `pruneBhavcopyArchiveToLatestSessions({ targetSessions: 220 })` and logs the result, but does not enforce `pruned === true` and `retainedSessions === 220`; the audit branch adds `requireCompleteBhavcopyRetention(retention, 220)` and retries/fails closed under the existing four-attempt/five-minute policy. The successful main archive run does not exercise the incomplete-retention path. Keep the audit-branch guard; do not accept main's fail-open version during integration.
- Compared the official NSE Security Master snapshots at the two refs. Both claim the same fetch timestamp `2026-12-09T00:54:43.115Z`, but main declares 2,644 EQUITY / 368 ETF / 4 REIT / 6 INVIT (3,022 records) while the audit branch has 2,644 EQUITY / 368 ETF / 3 REIT / 5 INVIT (3,020 records). The two records present only on main are explanatory NOTE footer strings, not securities; they have no valid symbol/series data. The audit-branch snapshot removes these two NOTE rows and retains the valid counts. This is a concrete data-integrity defect in the incoming main snapshot, not a selection-rule change.
- Audit branch contains the corresponding hardening: `parseSymbolList` skips only known NOTE footers and rejects other malformed non-empty symbols; persisted-snapshot validation checks record field shape, per-category duplicates and recomputed category totals. The branch also adds offline snapshot validation for PR CI so the pull-request tests do not depend on NSE's intermittently 403-blocked InvIT endpoint. The scheduled official-source refresh still requires all four official downloads and fails closed; no fallback source is substituted.
- Current main lacks the audit branch's `server/bhavcopyArchiveRetention.ts`, its regression tests, and `scripts/validate-nse-security-master.ts`; these are intentional audit-branch additions and must be preserved in final integration. Main's 9 older Bhavcopy removals plus 2026-12-08 addition align with the archive retention update; the audit branch also retains the 220-session retention guard.
- Source/data integration status: NOT READY TO MERGE. Preserve the audit-branch fail-closed retention guard and corrected 3,020-record snapshot; then perform a controlled integration of the two main commits and re-run the full four-workflow suite on the integrated head. Dashboard-triggered live archive dispatch correlation remains independently unverified.
- No stock-selection scoring, filters, thresholds, tiers, ranking, eligibility criteria, or signal logic changed. No main write, merge, or Google AI Studio sync.


### Exact-head CI job-step verification addendum (2026-12-09)
- Retrieved the job/step summaries for all four exact-head runs listed above. Full CI job `verify` completed SUCCESS, including the `Validate checked-in official NSE security master snapshot` step, Typecheck, Lint, full unit/regression tests, and application Build.
- EMA21/RSI14 run's `focused-indicator-tests` and `independent-build` jobs both SUCCESS; Paper Trading run's `focused-paper-trade-tests` and `independent-build` both SUCCESS; Dashboard Refresh run's `focused-dashboard-refresh-tests` and `independent-build` both SUCCESS. No failed or non-success steps reported.
- This verifies the audit branch's corrected checked-in 3,020-record NSE snapshot passed the offline persisted-snapshot validator in CI. It does not verify the scheduled live NSE download workflow or deployed dashboard runtime dispatch.


### Bhavcopy retention deletion-failure false-success fix (2026-12-09)
- Continued the Module 12 retention audit below the previously added `requireCompleteBhavcopyRetention` guard. Found a second fail-open case inside `pruneBhavcopyArchiveToLatestSessions`: an `fs.unlinkSync` failure was swallowed, and the function still returned `pruned: true` / `retainedSessions: targetSessions`. Non-file dated paths were also silently skipped. The outer workflow guard could therefore accept a false success.
- Fixed on the audit branch only. The pruning routine now records failed/non-file stale paths, rechecks the directory for any older dated paths, performs a fresh uncached archive audit after deletion, and returns `pruned: false` unless exactly the target number of validated sessions remains and recent continuity is still complete. A concurrently removed path is not treated as a failure.
- Added an injectable unlink function solely as a deterministic test seam and a regression test simulating a filesystem permission failure on one old CSV while the other two deletions succeed. The expected result is `pruned: false`, actual post-delete count reported, blocked filename retained in the reason, and all 220 latest sessions preserved.
- Application changes: commit `796a6eb998a1eefe06719e3fb0f2bde50f9cc21e`; regression test: commit `875bca2de73ffd34757aec0aecd4e9eb32855b28`. Both changes are on PR #43 audit branch; no main write, data deletion, or selection-rule change.
- PR #43 remains Draft/Open/Unmerged. Exact new head `875bca2de73ffd34757aec0aecd4e9eb32855b28` has Full CI #848, EMA21/RSI14 #332, Dashboard Refresh #114, and Paper Trading #136 running/queued at the time of this note; no PASS is claimed until all four finish. The previous docs-only exact-head CI is superseded by this code/test head.
- Dashboard-triggered live archive dispatch correlation remains unverified because the connected browser requires its originating browser context, which is unavailable in this session. The user's already-completed Reload action is not being repeated. No Google AI Studio sync.


### User-confirmed dashboard reload check — do not repeat (2026-12-09)
- User clarified that the Dashboard Reload was already checked yesterday (2026-12-08). Treat the user's dashboard reload check as completed for this audit checkpoint; do not ask the user to repeat the Reload action or re-run the same UI check.
- This confirmation records the user's statement only; it does not fabricate an archive workflow run ID or an `archivePersistence` payload that was not captured in the connected GitHub/browser evidence. Any remaining proof gap must be resolved from the already-existing 2026-12-08 result/evidence, not by repeating the user's action.
- User asked to merge Module 12. PR #43 is a cumulative Draft PR containing 364 commits / 87 changed files, not an isolated Module 12-only change set. The user's standing merge gate remains: all sequential audits must be complete and the exact merge head must pass all required checks before merging to main.
- At the time of this note, exact PR head `6d6823869ad1979146dfef42fd77d77ffaa2e7c8`: EMA21/RSI14 #333, Paper Trading #137, and Dashboard Refresh #115 completed SUCCESS; Full CI #849 remains IN_PROGRESS at unit/regression tests (snapshot validation, typecheck, and lint already SUCCESS; build pending). No merge performed while required CI is running.


### Full CI #850 failure triage and regression-test correction (2026-12-09)
- Full CI #850 (run `48234106995`) completed with failure in the unit/regression test step; typecheck, lint, and checked-in NSE security-master snapshot validation passed. Build was skipped because tests failed.
- Log inspection isolated exactly one failing test: `retention reports failure when deleting an older dated Bhavcopy file fails` (`server/bhavcopyValidation.test.ts:533`). Actual result was 221 validated files, while the test incorrectly expected 220.
- This is the correct production behavior: the intentionally undeleted older file is still a valid file, so the post-attempt audit must count it in addition to the 220-session latest window. The function correctly returns `pruned:false` and retainedSessions=221; this is not a production-code defect.
- Corrected only the regression test expectations to 221 for both `result.retainedSessions` and the uncached validated-file count; assertions still require `pruned:false`, the blocked filename in the reason, exactly two successfully removed files, and the blocked file still present.
- Test-only correction commit: `4af6f4e4a0ac9f9cf0c9d5a1102d885e01d571ce`. New exact-head CI #851 (run `48235800683`) and focused workflows EMA #335, Dashboard #117, Paper Trading #139 were automatically queued; all were in progress at time of this note. No PASS claimed yet.
- No production Stock Selection logic changed. No merge, main write, or Google AI Studio sync.


### Retention regression correction verification update (2026-12-09)
- On code/test head `4af6f4e4a0ac9f9cf0c9d5a1102d885e01d571ce`, independent build jobs passed in EMA21/RSI14 #335, Dashboard Refresh #117, and Paper Trading #139.
- Focused EMA21/RSI14 #335, Dashboard Refresh #117, and Paper Trading #139 test jobs all completed SUCCESS.
- Full CI #851 (run `48235800683`) has passed snapshot validation, Typecheck, and Lint; unit/regression tests remain IN_PROGRESS and Build is pending. No full CI PASS claimed.
- The correction changes test assertions only; production retention behavior remains fail-closed. PR #43 remains Draft/Open/Unmerged.


### Full CI #851 retention-test expectation triage and correction (2026-12-09)
- Full CI #851 (run `48235800683`) completed FAILURE after 463/467 tests passed; Typecheck, Lint, and checked-in official NSE Security Master validation passed. Build was skipped because the unit/regression test command failed.
- The two failures were both stale uncached-file-count assertions in `server/bhavcopyValidation.test.ts`: the successful 223-to-220 pruning case expected 221 but correctly produced 220; the simulated deletion-failure case expected 220 but correctly retained 221 valid files (220 latest-window files plus the undeleted older file).
- Corrected only those two test expectations: successful prune now expects 220; failed prune's uncached valid-file count now expects 221. The separate `result.retainedSessions === 221` assertion for failed deletion remains unchanged. Production retention code and all Stock Selection logic remain untouched.
- Test-only commit: `cd402ef36f38c4ad9c9c2b63b77ab40f4f171176`. Re-run exact-head Full CI and focused retention checks before claiming PASS. No merge, main write, or Google AI Studio sync.


### Exact-branch verification correction — Bhavcopy retention assertions (2026-12-09)
- A direct read of the PR branch file after the earlier reported test-only commit showed that the two intended uncached archive-count assertions were still unchanged in the branch content. Therefore the earlier statement that both assertion edits were present was premature; Full CI #854 cannot be treated as verification of the corrected assertions.
- Applied and verified the exact two test-only edits directly on the audit branch: successful 223-to-220 prune now expects 220 uncached valid files; simulated deletion failure now expects 221 (the 220 latest-window files plus the undeleted older valid file). The independent `result.retainedSessions === 221` assertion remains unchanged.
- Corrected file commit: `022b3d859005d40921f7ef2f97cb9bbf0eb7a43f`. Direct readback confirms lines 513 and 560 contain 220 and 221 respectively.
- Exact PR head is now `022b3d859005d40921f7ef2f97cb9bbf0eb7a43f`. The earlier Full CI #854 ran before this correction and is not accepted as final verification. Await a new workflow run against this exact head before declaring Module 12 CI complete.
- No production code, Stock Selection logic, main branch, or Google AI Studio sync changed. PR #43 remains Draft/Open/Unmerged.



### Exact-code-head verification — Bhavcopy retention assertions and Module 12 CI (2026-12-09)
- Exact application/test code commit: `022b3d859005d40921f7ef2f97cb9bbf0eb7a43f`. The two corrected uncached archive-count assertions are 220 after successful pruning and 221 after simulated deletion failure; the separate retainedSessions=221 failure assertion remains intact.
- Full CI #856 (run `48236975712`) completed SUCCESS on this exact code commit. Checked-in official NSE Security Master snapshot validation, Typecheck, Lint, all unit/regression tests, and application Build passed.
- EMA21/RSI14 focused audit #340 (run `48236975873`) completed SUCCESS: funnel fixture contract, market-aligned RVOL source-calendar, EMA21/RSI14 series provenance, typecheck, lint, and independent build all passed.
- Dashboard Refresh #122 (run `48236975714`) completed SUCCESS: reload/warmup concurrency, partial-data notice, fundamental refresh result, Bhavcopy archive-health labels, and independent build passed.
- Paper Trading #144 (run `48236975744`) completed SUCCESS: execution, allocation, provenance, sync, vault regressions, and independent build passed.
- These runs validate the corrected code commit `022b3d8`; the current PR head `1102ee7d6cc812bee96a446da358f4e42ee3dac3` is a subsequent audit-ledger-only update. No application code changed after the tested code commit.
- PR #43 remains Draft/Open/Unmerged; it is cumulative (372 commits, 87 changed files) and main is still ahead/diverged. This does not authorize merge. Remaining Module 12 work: final base/main integration and archive/security-master reconciliation, then required exact integration-head checks. No Stock Selection logic changes, no main write, no Google AI Studio sync.


### Main-branch integration gap review after exact-head CI pass (2026-12-09)
- Compared `main` with `audit/ema21-rsi14-detail-regression`: branches are still DIVERGED (audit branch 373 commits ahead, 2 commits behind; merge base `f6cea27a4af4729441a01239fab8ed54d1dff369`). PR #43 remains a cumulative 87-file change set; no merge or main write.
- Re-read the actual main and audit-branch archive workflow scripts. Main `scripts/sync-bhavcopy-archive.ts` does not import/call the audit branch's `requireCompleteBhavcopyRetention` guard. The audit branch does. This is a real integration blocker: merging only the two main commits without reconciling the guarded script would leave the fail-closed retention protection inactive on main.
- Security Master snapshot content also differs between refs despite matching `fetchedAtUtc`: main counts equity=2644, ETF=368, REIT=4, INVIT=6; audit branch counts equity=2644, ETF=368, REIT=3, INVIT=5. Must reconcile against the official NSE source/validator and preserve the correct complete snapshot; do not silently choose either file based only on timestamps.
- Main has no `server/bhavcopyArchiveRetention.ts`; the audit branch adds it. Main and branch `server.ts` and Bhavcopy validation tests also differ and need integration review alongside the workflow script.
- This review is a documented finding only; no code/data changes made in this step. Stock Selection logic remains out of scope and unchanged. Do not merge or sync Google AI Studio until archive guard, Security Master, and the full integration head are reconciled and revalidated.


### NSE Security Master count-difference root cause verified (2026-12-09)
- Parsed both checked-in JSON snapshots and compared REIT/InvIT records. The apparent count difference is exactly two explanatory footer rows, not two missing tradable securities.
- Main snapshot incorrectly stores these literal NOTE rows as symbols:
  - REIT: `NOTE: THE MARKET LOT IS UPDATED AS ON THE DATE OF LISTING, FOR LATEST MARKET LOT OF THE SECURITIES YOU MAY REFER THE NSE CIRCULAR.`
  - InvIT: `NOTE : THE MARKET LOT IS UPDATED AS ON THE DATE OF LISTING, FOR LATEST MARKET LOT OF THE SECURITIES YOU MAY REFER THE NSE CIRCULAR.`
- Audit snapshot excludes those two footnotes and retains all actual listed symbols in the stored main snapshot: REIT `BIRET, EMBASSY, MINDSPACE`; InvIT `INDIGRID, INDINFR, IRBINVIT, OSEINTRUST, PGINVIT`. Thus correct snapshot record counts are equity=2644, ETF=368, REIT=3, InvIT=5, total=3020; main's 3022 count includes the two NOTE strings.
- Audit-branch parser explicitly ignores only rows whose symbol starts with `NOTE` plus optional whitespace before colon; other malformed non-empty symbols are rejected. Existing `server/nseSecurityMaster.test.ts` includes a NOTE-footer regression and malformed-symbol rejection. The exact official source URLs are recorded in `NSE_SECURITY_MASTER_SOURCES`; direct CSV fetch was not independently accessible through the web reader in this check, so this conclusion is grounded in the two stored source snapshots and the parser/test contract, not a claim of a fresh raw CSV download.
- The audit-branch persisted-snapshot validator also checks integer category counts, per-record schema, duplicate symbols within a category, and actual-vs-declared category counts. Main's validator lacks these persisted-record integrity checks.
- Conclusion: retain the audit-branch corrected parser/snapshot semantics; do not copy main's 3022-record snapshot over it. Re-fetch the four official NSE CSVs through the repository's own sync workflow when doing the final integration refresh, then require the validator and exact-head CI to pass.
- No production code/data changes in this review. Bhavcopy archive fail-closed guard remains present on the audit branch and absent on main; integration blocker remains open. No merge, main write, or Google AI Studio sync.


### Main-branch archive and Security Master commit comparison (2026-12-09)
- Inspected the two main-only commits rather than assuming their contents:
  - `668224542df8ccaea9c84a1b7d9a6a564b35bacf` adds 11 Bhavcopy archive paths, including the 2026-12-08 session and older January files.
  - `4981c7fb5dcf4cd1c853d0d39132567d19768158` refreshes the NSE Security Master snapshot.
- Compared every record in main's 3022-record snapshot with the audit branch's 3020-record snapshot by instrument type and symbol. There are no branch-only actual securities and no changed values for any matching record. Main-only records are exactly the two malformed NOTE footers already identified. The audit branch therefore retains the same actual security records while correctly excluding the two explanatory rows.
- Archive data state remains intentionally unreconciled until integration: main has 229 dated Bhavcopy CSVs (including 2026-12-08 and nine older January extras); audit branch has the 220-session window ending 2026-12-07. Do not manually delete main archive files or copy stale archive state. On the eventual integration head, preserve the main 2026-12-08 session and let the guarded retention workflow validate and prune to exactly the latest 220 sessions.
- The fail-closed guard is already implemented and unit-tested on the audit branch; main's workflow script still lacks the guard. The final PR integration must retain the audit-branch workflow script/module/tests and main's newer Bhavcopy data, then run the archive workflow and full CI against the exact integration head.
- No code or archive data changed in this review. PR #43 remains Draft/Open/Unmerged; no Stock Selection logic changes, no main write, no Google AI Studio sync.


### Module 12 integration-head strategy review (2026-12-09)
- Re-ran the three-dot comparison against the current main ref: status DIVERGED, audit branch 376 commits ahead and 2 behind; merge base remains f6cea27a4af4729441a01239fab8ed54d1dff369, while current main tip is 4981c7fb5dcf4cd1c853d0d39132567d19768158. PR #43 still reports base SHA f6cea27a4af4729441a01239fab8ed54d1dff369, head SHA 61e957f6780c5f4fe6c9f1f14e52d09d627b4433, Draft/Open/Unmerged, mergeable=true, 87 changed files.
- The main-vs-audit diff confirms the integration is broader than the archive script: besides the 2026-12-08 Bhavcopy addition and nine older January archive extras, it includes the Security Master snapshot refresh and changes to server.ts, server/liveFetcher.ts, server/nsePipeline.ts, GitHub archive reader/writer, and multiple tests/UI files. Therefore do not create a hand-built partial merge commit or overlay only the retention guard; that could silently omit required runtime integration or overwrite newer main data.
- Confirmed the audit-branch archive script calls requireCompleteBhavcopyRetention(retention, 220) and retries/fails if the result is not exactly 220; the helper's tests cover exact success, incomplete retention, and incorrect retained count. Confirmed the audit-branch Security Master parser excludes only NOTE footers and rejects other malformed symbols; persisted-snapshot validation independently checks record shape, duplicates, integer counts, and actual-vs-declared counts.
- Safe integration sequence remains: reconcile the two main-only commits through the PR's normal base-update/merge-conflict workflow; preserve the 2026-12-08 session; keep the guarded archive script/helper/tests and corrected Security Master parser/validator; then run the archive sync so it validates and retains exactly the latest 220 sessions; finally run all required CI against the exact reconciled head. Do not manually delete Bhavcopy files or bypass review of the cumulative PR diff.
- No application code, archive data, or main-branch refs changed in this step. This is a planning/audit-ledger update only. No Stock Selection logic changes, no PR merge, and no Google AI Studio sync.


### Module 12 cumulative-diff safeguard — Stock Selection filter change detected (2026-12-09)
- Inspected the exact PR #43 patches for the archive workflow, Bhavcopy retention, runtime pipeline, server reload, GitHub archive reader/writer, and Security Master validator. The archive guard and data-integrity changes are consistent with the Module 12 objectives, but the cumulative PR also contains a direct Stock Selection filter behavior change in server/nsePipeline.ts.
- Specifically, the delivery filter previously returned A for A or A_ONLY, and B for B or B_ONLY. The PR changes A to A_AND_B or A_ONLY, changes B to A_AND_B only, and makes B_ONLY return an empty list. This changes which screener rows are returned by a user-selected delivery filter; it is not merely a display/data-validation change.
- This conflicts with the standing audit constraint that Stock Selection filters, eligibility, thresholds, ranking, and signal behavior must remain unchanged. Do not merge PR #43 or mark the overall audit complete while this change remains unexplained/unapproved. Before integration, isolate this hunk and establish whether it is a necessary correction to the documented existing A/B semantics; absent explicit authorization to change selection behavior, preserve the pre-PR filter behavior and add a regression test for it.
- The same nsePipeline.ts patch also changes sector RVOL to strict market-session alignment and uses series-filtered volume/turnover histories. These may be data-provenance corrections, but because they can affect displayed diagnostics and potentially downstream selection outcomes, they must be checked against frozen selection thresholds and ranking behavior before the PR can be considered selection-neutral.
- This step was read-only except for this audit-ledger entry. No application code or Stock Selection logic was modified, no main write or PR merge occurred, and Google AI Studio was not synced.


### Module 12 selection-rule boundary clarification and metric-provenance review (2026-12-09)
- Rechecked the previously flagged delivery A/B hunk against the current funnel contract and types. The hunk is inside NsePipelineEngine.querySignals(), which filters the historical Signals/log query response; it does not alter classifySwingTier(), resolveValidatedDeliveryCategory(), delivery qualification, or the T1/T2/T3 eligibility thresholds. Current DeliveryCategory values are A_AND_B, A_ONLY, B_ONLY, NONE, WAIT_FOR_DATA; the current five-session rule makes B_ONLY impossible and funnelClassifier.ts already rejects legacy B_ONLY. Therefore the change is a signal-log filter normalization, not a direct Stock Selection engine rule change. Keep it as a UI/query compatibility item to verify against persisted legacy signal rows; do not label it a confirmed Stock Selection logic regression.
- Confirmed the documented current selection contract remains: A = A_ONLY or A_AND_B; B = A_AND_B (because all five daily values >=60% implies the five-day average >=60%); B_ONLY is a legacy impossible category. The query filter change aligns with that contract. No authorization to change stock eligibility is inferred.
- Reviewed the new series-provenance helpers and focused tests. RVOL and turnover inputs are now isolated to the selected NSE series (EQ/BE/BZ); valid zero-volume observations remain represented, missing selected-series sessions are not backfilled from another series, and sector RVOL requires a complete 20-prior-market-session baseline. Tests explicitly cover contamination from BE/BZ, missing EQ observations, and sector-calendar gaps. These are source-integrity corrections to metric inputs, but because RVOL/turnover can feed unchanged T1/T2/T3 thresholds, resulting candidate differences still require a deterministic before/after output comparison before declaring selection-neutrality.
- Noted redundant duplicate EMA20 and EMA50 assignments in the Stock Detail history mapping introduced in the PR patch. They appear value-identical and do not change the computed values, but should be cleaned or explicitly justified during the focused chart-data review.
- No application code or selection thresholds were changed in this step. This was a source/test review and audit-ledger update only; no main write, PR merge, or Google AI Studio sync.


### Module 12 query-filter and snapshot regression coverage verified (2026-12-09)
- Located the focused tests in tests/nsePipeline.test.ts. The new Signal History Delivery A/B filter test explicitly seeds A_AND_B, A_ONLY, legacy B_ONLY, and NONE rows and asserts: A returns A_AND_B+A_ONLY; B returns only A_AND_B; B_ONLY returns no rows. This verifies the querySignals hunk as a historical signal-log filter normalization and prevents it being mistaken for a change to the stock-selection classifier.
- The same test file contains a latest-date T1/T2 snapshot regression: a row with a stale cached TIER_1_READY label but criteria that satisfy only T2 is returned as TIER_2_ACCUMULATION. The PR's getT1T2SnapshotForDate latest-date path now calls the already-existing getEffectiveScreenerTier()/resolveEffectiveSwingTier helper instead of trusting the cached label. This is a correction to stale snapshot labeling; it preserves the existing tier thresholds and has a targeted regression assertion.
- The historical-date snapshot path still recomputes eligibility using classifySwingTier and its existing criteria. The latest-date path now uses the same effective-tier helper used by the existing eligibility/fundamental-audit paths. The tests support the intended consistency, though end-to-end candidate-set comparison against the real archived dataset remains part of the final selection-neutrality gate.
- No application code was changed in this step. The current branch's focused tests and previously recorded exact-head workflow successes remain the evidence; this audit-ledger-only commit was not represented as a new application test run. No main write, PR merge, or Google AI Studio sync.


### Module 12 PR state checkpoint (2026-12-09)
- Refreshed PR #43 metadata after the audit-ledger updates: Open, Draft, Unmerged, mergeable=true; head 113b3cababfd964c92c3741963d6b688714d9a6f; base SHA remains f6cea27a4af4729441a01239fab8ed54d1dff369; 87 changed files. Current main tip remains 4981c7fb5dcf4cd1c853d0d39132567d19768158. Compare status DIVERGED, audit branch 380 commits ahead and 2 behind; merge base is still f6cea27a4af4729441a01239fab8ed54d1dff369.
- Latest commits since the previously tested application checkpoint are audit-ledger-only. The last recorded exact application-code head with successful Full CI, EMA21/RSI14, Dashboard Refresh, and Paper Trading runs remains 022b3d859005d40921f7ef2f97cb9bbf0eb7a43f; no claim is made that the latest documentation-only head has fresh CI runs.
- The PR body still states the scope excludes Stock Selection rule changes. The reviewed querySignals A/B adjustment is a signal-history query filter and has a focused test; core tier classifier/threshold files have no PR patch. Series-specific RVOL/turnover inputs can alter observed metrics and therefore candidate outcomes, so a dataset-level before/after candidate comparison remains required before final selection-neutrality sign-off.
- No merge, base update, main-branch write, app-code change, archive-data mutation, or Google AI Studio sync in this checkpoint.


### Module 12 continuation — Stock Detail cleanup and series-provenance gate (2026-12-09)
- Inspected the PR #43 patch for `server/technicalIndicators.ts`, `server/nsePipeline.ts`, `server/deliveryClassifier.ts`, and `tests/nsePipeline.test.ts`.
- Confirmed the new RVOL/turnover selectors retain only the requested NSE series (EQ/BE/BZ), preserve valid zero-volume observations, and leave absent sessions absent for calendar-aligned validation. Production Delivery Quantity Ratio classifies non-EQ series as UNKNOWN and excludes them from the EQ baseline; the call site passing the full history therefore does not permit BE/BZ delivery quantities to enter the EQ baseline.
- Confirmed candidate-facing paths use selected-series volume and turnover before applying the existing thresholds (₹1.5 Cr liquidity gate; RVOL >1.5x evidence). This is an input-provenance change, not a threshold/scoring change, but it can change observed metrics and therefore candidate membership where mixed-series history exists. A before/after candidate-universe comparison on the same complete archive has NOT yet been executed; selection-neutrality remains an open evidence gate. Do not sign off based only on unchanged thresholds.
- Stock Detail source review found duplicate identical EMA20 and EMA50 assignments in `getStockDetail()`. Removed only the redundant repeated statements in commit `09efa650850f77b8436526abf1c43bf62b596f56`; no formula, period, output, or selection logic changed. Existing selected-series Stock Detail regression asserts EMA20/EMA21/EMA50/RSI14 and RVOL values. CI has not yet been checked on this new application-code commit; do not mark it verified until exact-head workflows complete.
- Dashboard Reload was already checked by the user on 2026-12-08; no repeat requested. No merge, main-branch write, archive mutation, or Google AI Studio sync performed.
- Next: run/inspect exact-head CI for `09efa650850f77b8436526abf1c43bf62b596f56`; then establish a reproducible same-input before/after candidate comparison or document why archived inputs are insufficient. Module 12 remains IN_PROGRESS.

- Exact-head CI observation after the EMA cleanup: application commit `09efa650850f77b8436526abf1c43bf62b596f56` triggered Full CI #867 (run `48239133523`), EMA21/RSI14 #351 (run `48239133330`), Dashboard Refresh #134 (run `48239133377`), and Paper Trading #155 (run `48239133272`). At the latest inspection, Full CI and EMA focused tests were still running; Dashboard Refresh focused tests + independent build were SUCCESS; Paper Trading focused tests + independent build were SUCCESS; EMA independent build was SUCCESS. Ledger commit `6adfa875676f542b3bb150ae86bc22a462335735` triggered additional ledger-head workflows #868/#352/#135/#156; these were still running at inspection. No full green claim.


### Module 12 continuation — loader-faithful series impact diagnostic (2026-12-09)
- Added diagnostic-only script `scripts/audit-series-provenance-impact.ts` and wired it into `.github/workflows/ema-rsi-focused.yml`. It reads the committed NSE delivery archive; it does not alter app runtime data or Stock Selection logic.
- Method correction: the first draft compared raw CSV rows directly. That did not reproduce the pre-patch pipeline input because `parseBhavcopyFileIntoHistory()` first normalizes one row per symbol/session, detects cross-board/unsupported-series conflicts, and validates duplicate EQ rows. The initial raw-row figures were discarded. The final script reproduces that loader normalization before comparing old (pre-series-filter helper input) versus new (latest-series-only) metrics.
- Archive used: 220 validated daily delivery CSVs; comparison window 2026-11-08 through 2026-12-08 (21 NSE sessions), as-of 2026-12-08. 3,002 symbols with supported latest EQ/BE/BZ series were compared; 87 had more than one selected series across the window; no same-session series-conflict rows were found in this window.
- Final loader-faithful diagnostic: RVOL changed for 79 symbols; 20-session average turnover changed for 85. RVOL >1.5x gate flipped for 15; turnover >=₹1.5 Cr gate flipped for 9; RVOL >2.0x score band flipped for 10; liquidity tier band flipped for 6. RVOL gate passes changed 489 -> 474; liquidity gate passes 1,643 -> 1,634. The independent RVOL-trigger route (RVOL >1.5x AND turnover >=₹1.5 Cr) changed 235 -> 232.
- Scope limit: this is a metric/threshold-gate comparison, not a full candidate-universe replay. It excludes Delivery A/B-triggered candidates and downstream EMA/RSI/delivery/sector/fundamental filters; it cannot prove complete candidate/tier neutrality. Series provenance changes demonstrably affect some observed inputs and gate outcomes even though thresholds/scoring rules themselves were not edited. Keep the selection-neutrality sign-off OPEN; do not merge until the remaining candidate-impact decision/evidence is resolved.
- CI exact application/script head `134f741c29d7473d5706910a9b47bb131d4f9f8c`: EMA21/RSI14 #359 (run `48240311011`) SUCCESS including loader-faithful impact diagnostic, security-master validation, typecheck, lint, funnel tests, RVOL tests, EMA/RSI tests, and independent build. Dashboard Refresh #142 (run `48240311075`) SUCCESS; Paper Trading #163 (run `48240310967`) SUCCESS. Full CI #875 (run `48240311107`): security-master validation, typecheck, and lint SUCCESS; full regression suite still IN_PROGRESS and build pending at ledger update time. No Full CI PASS claimed.
- Audit-script-only TypeScript report-key errors on earlier diagnostic commits `bc29cca`/`67de237` were fixed; the first raw-row diagnostic was replaced before the final reported figures. No production selection code was changed to fix those audit-script issues.
- PR #43 remains Draft/Open/Unmerged. No merge, main-branch write, archive mutation, Dashboard Reload repeat, or Google AI Studio sync performed. EMA20/EMA50 duplicate cleanup remains the only production-source cleanup in this continuation.


### Module 12 continuation — mainboard-only impact replay refinement (2026-12-09)
- Refined the diagnostic to intersect with the checked-in NSE Security Master `instrumentType=EQUITY` universe, matching the mainboard equity scope. This supersedes the preceding broad supported-series count (3,002, which included symbols outside the NSE mainboard equity master).
- Final mainboard-only window remains 21 validated sessions, 2026-11-08 through 2026-12-08; archive has 220 daily files and the Security Master snapshot timestamp is 2026-12-09T00:54:43.115Z. Mainboard equity master has 2,644 symbols; 2,635 had a supported latest EQ/BE/BZ row for the as-of date. 87 had multiple selected series across the window; 0 same-session series conflicts.
- Final mainboard-only metric/gate results: RVOL changed for 79 symbols; 20D turnover changed for 85. RVOL >1.5x gate flipped for 15; turnover >=₹1.5 Cr gate flipped for 9; RVOL >2.0x score band flipped for 10; liquidity tier band flipped for 6. RVOL gate passes 435 -> 420; liquidity gate passes 1,499 -> 1,490; independent RVOL-trigger route (RVOL >1.5x AND turnover >=₹1.5 Cr) 223 -> 220.
- This remains a gate-level diagnostic, not a complete full screener candidate/tier replay; it does not include the Delivery A/B-trigger route or all downstream filters. The counts show that series-specific metric provenance can alter candidate gates even though selection thresholds and classifier code remain unchanged. Selection-neutrality remains OPEN; no merge approval.
- Exact head `60248b03bb908a930da0cff98e13e073ce6730fa`: EMA21/RSI14 focused audit #361 (run `48240856838`) SUCCESS, including mainboard-filtered impact script, TypeScript, lint, funnel tests, RVOL tests, EMA/RSI tests, and independent build. Dashboard Refresh #144 (run `48240858229`) SUCCESS including independent build. Paper Trading #165 (run `48240856830`) independent build SUCCESS; focused tests were still running at the last check. Full CI #877 (run `48240856928`) had security-master validation, typecheck, and lint SUCCESS; full regression tests still IN_PROGRESS and build pending. Ledger-only head CI #876 was also still running; no PASS claimed for either current head.
- The earlier exact application/script head `134f741c29d7473d5706910a9b47bb131d4f9f8c` subsequently completed Full CI #875 (run `48240311107`) SUCCESS across security-master validation, typecheck, lint, full unit/regression tests, and production build. The later mainboard-only diagnostic refinement is tested by focused run #361; current-head Full CI remains pending.


### Module 12 continuation — full-archive core tier replay (2026-12-09)
- Final audit script now reads all 220 archived NSE delivery sessions (2026-01-16 through 2026-12-08), reproduces the loader's per-symbol/session series conflict normalization, intersects the current 2,644-symbol NSE mainboard equity master, and calculates EMA21/RSI14 from full selected-series history. The 21-session metric window is 2026-11-08 through 2026-12-08.
- Mainboard scope: 2,635 symbols had a supported latest EQ/BE/BZ row. Across all 220 sessions, 619 symbols had multiple selected series and 132 symbol/session conflict rows were detected by the same-board/unsupported-series guard. In the latest 21-session metric window, RVOL changed for 79 symbols and 20D turnover changed for 85; RVOL >1.5x gate flipped for 15; turnover >=₹1.5 Cr gate flipped for 9; RVOL >2.0x score band flipped for 10; liquidity tier band flipped for 6. RVOL gate passes 435 -> 420; liquidity gate passes 1,499 -> 1,490; RVOL-trigger route (RVOL >1.5x AND turnover >=₹1.5 Cr) 223 -> 220.
- Full-history `classifySwingTier` replay used 2,616 mainboard symbols with at least 20 prior market sessions; 19 were excluded for insufficient history, 0 for invalid latest traded bars, and 0 because IPO/non-IPO delivery inputs differed. Old -> new tier counts: T1 9 -> 9; T2 8 -> 8; T3 157 -> 155; NONE 2,442 -> 2,444. Exactly two transitions occurred: `TIER_3_RVOL_WATCH -> NONE` for ENNATURE and PROZONER. T1/T2 counts did not change in this as-of-2026-12-08 replay.
- Series-window evidence for the two changed T3 rows: PROZONER latest series BE had 15 BE sessions and 6 prior EQ sessions in the 21-session window (6 latest-series sessions missing); ENNATURE latest series EQ had 13 EQ sessions and 8 prior BE sessions (8 latest-series sessions missing). Their old mixed-series RVOL values (2.2678 and 3.9206) become null when the latest series alone is used, so both fall out of T3; PROZONER's 20D turnover also moves from ₹1.7379 Cr to ₹0.5991 Cr.
- This is a full-history core tier-classifier replay, but not a full upstream screener-universe replay: it does not apply fundamental/sector ranking or other upstream presentation filters. It proves the thresholds/classifier code were not edited, while corrected series provenance changes two T3 outcomes in this latest snapshot. Keep selection-neutrality/acceptance OPEN; do not merge until this data-correction impact is explicitly accepted under the user's no-selection-rule-change constraint.
- Exact code/diagnostic head `5da3fb20dbc242f2f8a67975ed59d0b16138d03f`: EMA21/RSI14 #367 (run `48241904251`) SUCCESS including full-220-session diagnostic, TypeScript, lint, funnel tests, RVOL tests, EMA/RSI tests, and independent build. Dashboard Refresh #150 (run `48241904245`) SUCCESS; Paper Trading #171 (run `48241904267`) SUCCESS. Full CI #883 (run `48241904264`): security-master validation, typecheck, and lint SUCCESS; full regression suite still IN_PROGRESS and production build pending at ledger update time. No Full CI PASS claimed for this latest head.
- The earlier 21-session-only classifier counts (T1 7/T2 7/T3 157) are superseded by this full-history replay and must not be used. No production selection thresholds, tier rules, ranking logic, or filters were edited by this audit diagnostic. No merge, main-branch write, archive mutation, Dashboard Reload repeat, or Google AI Studio sync performed.


### Module 12 continuation — NSE series semantics and Reload concurrency coverage (2026-12-09)
- Official NSE series legend identifies EQ as rolling settlement and BE/BZ as Trade-for-Trade; NSE's equity-market segment page explains BE Trade-for-Trade settlement without netting. NSE circulars also document securities moving between BE/BZ and EQ. This supports keeping the same symbol's separate series histories from being blended into one RVOL/turnover baseline; the two T3 changes are corrected input provenance, not changed thresholds. Sources: https://betanseapi.nseindia.com/static/market-data/legend-of-series ; https://betanseapi.nseindia.com/static/products-services/equity-market-segment ; https://nsearchives.nseindia.com/content/circulars/CML64342.pdf
- Reviewed `tests/nsePipeline.test.ts` reload regression: it calls `ensureLoadedAsync()` and `reloadAsync()` concurrently during startup warmup, awaits both, then asserts loaded state, three history rows, and unique history dates. The same test also verifies a normal reload after fundamental refresh. Focused Dashboard Refresh #150 passes on application/script head `5da3fb20dbc242f2f8a67975ed59d0b16138d03f`; no repeat Reload requested from the user.
- Exact application/script head `5da3fb20dbc242f2f8a67975ed59d0b16138d03f`: EMA21/RSI14 #367, Dashboard Refresh #150, and Paper Trading #171 all SUCCESS; independent builds SUCCESS. Full CI #883 (run `48241904264`) had security-master validation, typecheck, and lint SUCCESS, with full regression tests still IN_PROGRESS and production build pending at this entry. No Full CI PASS claimed.


### Module 12 continuation — Stock Detail candlestick data integrity review (2026-12-09)
- Reviewed PR #43 patch and current implementation in `src/utils/bhavcopyChartData.ts`. Chart rows are now restricted to the latest traded series, strict ISO dates, positive traded close/volume, valid trade counts, and OHLC consistency (high must cover open/close; low must cover open/close). Non-selected series and malformed rows are counted as skipped rather than silently mixed into the chart.
- Focused regression tests cover mixed EQ/BE history (only selected EQ candles retained), latest-series selection, malformed OHLC/trade bars, and strict EMA20/EMA50 calculations with full periods. EMA fallback now retains unrounded intermediate values; rounding remains presentation-level. These are chart/data correctness changes and do not edit the screener's selection thresholds or tier classifier.
- Potential edge to keep visible for final integration: latest-date chart selection prefers EQ if multiple valid series rows coexist on that date, otherwise takes the last valid row. The backend loader currently normalizes one row per symbol/session and rejects conflicting same-session series, so this fallback should not be reached with normal pipeline-produced histories; test fixture confirms deterministic EQ preference. Revalidate if a future chart caller supplies unnormalized multi-series rows.
- Rechecked `server/nsePipeline.ts`: EMA20/EMA50 are each calculated once in the Stock Detail history mapping; no duplicate EMA assignment remains in the current branch source. No cleanup change was needed.
- Full CI #885 (run `48242208000`) at review time: lint SUCCESS; full unit/regression suite IN_PROGRESS; production build pending. Focused Dashboard Refresh #152, Paper Trading #173, and EMA21/RSI14 #369 all SUCCESS on exact PR head `f40f03bb2c1ed6f5c4ec8fe1567f5ebe3bae71e6`. PR remains Draft/Open/Unmerged; no main write or Google AI Studio sync.


### Module 12 continuation — Candlestick chart lifecycle and trade-level mapping review (2026-12-09)
- Reviewed `BhavcopyCandlestickChart.tsx` lifecycle: chart setup is gated on at least two valid candles; ResizeObserver and window resize listener are both disconnected on cleanup; crosshair listener is unsubscribed; chart instance is removed; stale hover metadata is reset when symbol/latest date changes. No chart lifecycle leak or fabricated-candle path found.
- Checked data/series alignment: candle and volume points are generated from the same validated, date-sorted rows; EMA series use the same session dates; crosshair metadata is keyed by the exact candle date. Invalid/insufficient data produces an explicit “Insufficient valid Bhavcopy OHLC bars” state rather than synthetic candles.
- Reviewed mapped price levels: institutional footprint plans with veto/non-actionable buckets are suppressed; pre-result plans require unrestricted entry and `rrValid === true`; invalid stop/target ordering is rejected; NSE V8 AVOID plans do not show trade entry/stop/target levels. Autoscale includes only validated positive mapped levels. No Stock Selection classifier or threshold change found in these chart mapping functions.
- Exact PR head `5c2cc8608ff8cfadd31f8ceccbbcfac031866bf6`: focused Dashboard #153, Paper #174, EMA #370 all SUCCESS. Full CI #886 (run `48242448462`) status captured below; do not mark overall CI complete until regression suite and build finish.
- PR #43 remains Draft/Open/Unmerged. No dashboard reload repetition, archive mutation, main write, merge, or Google AI Studio sync.


### Module 12 continuation — GitHub Bhavcopy reader failure-state accuracy (2026-12-09)
- Reviewed server/githubBhavcopyReader.ts and its call sites in server.ts. The reader validates downloaded CSVs and counts skippedInvalidFiles, but previously returned ALREADY_CURRENT whenever downloadedFiles === 0, even if one or more listed archive files had failed download/validation. Its message then incorrectly said the local cache already contained the available validated archive files.
- Corrected the result classification: any skipped/unavailable/invalid archive file now yields status FAILED, with explicit downloaded/skipped counts in the message. Clean zero-download reads still return ALREADY_CURRENT; successful downloads with no skips remain SYNCED. No stock-selection, tier, ranking, signal, or threshold logic changed.
- Added a regression test simulating a valid GitHub listing followed by HTTP 503 on the CSV download; it asserts FAILED, one checked file, zero downloads, one skipped file, and an incomplete-sync message.
- Call-site review: server.ts currently awaits the reader for cache hydration but does not branch on its status; the pipeline's separate archive continuity audit remains responsible for user-visible data completeness. The status correction improves diagnostic truthfulness without changing fallback/cache behavior.
- Source commit: 0c867291b65f74db7d7276a25f130dba1f77754d; test commit: 48adb8f1b5635e410d9b84caa8d68c018456de9a. CI for these commits must be checked on the latest PR head before marking this audit item verified.
- Latest prior PR head 3509792480df750cddcbfb8b016d30ed29d49cc0: Full CI #887 (run 48242710718), Dashboard Refresh #154 (run 48242710707), Paper Trading #175 (run 48242710712), and EMA21/RSI14 #372 (run 48242710728) all completed SUCCESS; full CI included Typecheck, Lint, full unit/regression tests, and production build.
- PR #43 remains Draft/Open/Unmerged. No archive files were changed, no dashboard Reload was repeated, and no merge or Google AI Studio sync was performed.


### Module 12 continuation — GitHub archive listing metadata fail-closed validation (2026-12-09)
- Follow-up review found a second reader edge case: dated CSV entries with missing `download_url`, zero/non-integer size, or size above the 50 MB per-file cap were filtered out before accounting. If other entries were already current, these omitted files could be hidden and the reader could incorrectly report `ALREADY_CURRENT`; if all entries were omitted, the generic no-valid-files error did not identify the metadata failures.
- Updated `server/githubBhavcopyReader.ts` to first enumerate dated CSV entries, separately count entries with invalid listing metadata, and include those failures in `checkedFiles` / `skippedInvalidFiles`. When no downloadable entries remain but dated entries have invalid metadata, the reader now returns `FAILED` with an explicit metadata message. Any metadata failure also forces the final result to `FAILED`, even if other files are already cached or downloaded.
- Added a regression test with three dated entries covering zero size, missing download URL, and oversized metadata. It asserts fail-closed status, three checked entries, zero downloads, and three invalid entries; no download request is made for malformed metadata.
- Source commit: `fa2ad79ab7cf290d88d13ecebe2fad99ef0161e2`; regression-test commit: `c2611170311fa783a791b427ef5b6b91060ef5aa`.
- Verification for exact new PR head `c2611170311fa783a791b427ef5b6b91060ef5aa` is pending; do not mark this change passed until focused and full CI workflows complete.
- No Bhavcopy archive data, Stock Selection rules, tier thresholds, ranking, signals, main branch, or deployed Google AI Studio app were changed. PR #43 remains Draft/Open/Unmerged.

## Module 12 continuation — downloaded Bhavcopy byte-count consistency (2026-12-09)

- Finding: the GitHub archive reader validated that listing metadata `size` was a positive integer within the 50 MB ceiling, and separately enforced the actual downloaded payload ceiling, but it did not require the downloaded UTF-8 byte count to equal the GitHub Contents API `size` value. A truncated or inconsistent payload could therefore pass CSV validation despite disagreeing with the archive listing metadata.
- Fix: `server/githubBhavcopyReader.ts` now computes the downloaded payload byte count once and rejects the payload when it exceeds 50 MB **or** differs from the listing's declared size. Rejected payloads increment `skippedInvalidFiles`, are not written to the local cache, and force the existing fail-closed `FAILED` result.
- Regression: `server/githubBhavcopyReader.test.ts` simulates a valid CSV whose declared GitHub size is one byte larger than the downloaded payload; it asserts `FAILED`, one skipped file, zero downloads, and no cached file written.
- Source commit: `306d149b36605c5c70ea28d09fb2b5db9f2f1718`; test commit: `d75a8e2e89e1d11a4ae33cc21f79936805d8b813`.
- Verification: pending fresh exact-head Full CI and focused workflow runs; no pass claimed yet.
- Scope guard: no Stock Selection scoring, threshold, filter, tier, ranking, or signal logic changed; no archive files or main-branch data changed; PR remains unmerged and Google AI Studio sync remains on hold.

## Module 12 continuation — local Bhavcopy cache versus listing-size consistency (2026-12-09)

- Finding: after validating a GitHub listing entry's declared size, the reader previously accepted an existing local CSV based on CSV validity and the 50 MB ceiling alone. If the local file size disagreed with the current archive listing, it could be treated as current without downloading and checking the archive payload.
- Fix: local cache reuse now additionally requires `stat.size === entry.size`. A size mismatch makes the entry pending; the downloaded payload must then also match the declared size before it can be written.
- Regression: pre-populates a valid local CSV, returns a listing size one byte larger, and serves the original payload. The test asserts a download is attempted, sync returns `FAILED`, no replacement is written, and the existing cache bytes remain unchanged.
- Source commit: `c98d0db88a1df3f447fc22d7de3ce17e797fb0c7`; test commit: `493ab84ab099e9841b6496e97dc3c35c63a02bd8`.
- Verification: pending fresh exact-head Full CI and focused workflow runs; no pass claimed yet.
- Scope guard: no Stock Selection scoring, threshold, filter, tier, ranking, or signal logic changed; no archive files or main-branch data changed; PR remains unmerged and Google AI Studio sync remains on hold.

## Module 12 continuation — canonical GitHub Bhavcopy download provenance (2026-12-09)

- Finding: the archive reader trusted the `download_url` string returned by the GitHub Contents listing without checking that it pointed to the configured repository, ref, and Bhavcopy archive path. A malformed listing could therefore direct the CSV fetch away from the expected archive.
- Fix: accept only HTTPS URLs on `raw.githubusercontent.com` with no credentials, port, query, or fragment, and with the exact path `/{repository}/{ref}/data/cache/delivery/{filename}`. Invalid URLs are counted as invalid listing metadata and are never fetched.
- Regression: a valid-looking dated CSV entry with a download URL for another repository is rejected; no external download is attempted. Existing fixtures now use canonical raw GitHub paths.
- Source commit: `7bf5188ca2780c5fd73fbc86666e9fa56e16f692`; fixture commit: `2bd8fdd9ef5a04b4ce9ac2dfe100cd030a22ad8c`; regression commit: `eefaa54a1147ee788bf8460478d6d1aec7420e9d`.
- Verification: pending fresh exact-head focused workflows and Full CI; no pass claimed yet.
- Scope guard: no Stock Selection scoring, threshold, filter, tier, ranking, or signal logic changed; no archive files or main-branch data changed; PR remains unmerged and Google AI Studio sync remains on hold.


## Module 12 continuation — canonical Bhavcopy reader verification and full CI completion (2026-12-09)

- Exact application/test commit `eefaa54a1147ee788bf8460478d6d1aec7420e9d` completed focused workflows successfully: Dashboard Refresh #168 (run `48245308908`), Paper Trading #189 (run `48245308936`), and EMA21/RSI14 #385 (run `48245309012`).
- Full CI #901 (run `48245308872`) subsequently completed SUCCESS. All steps passed, including official NSE Security Master snapshot validation, Typecheck, Lint, the full unit/regression test suite, and production Build.
- The tested application/test code is unchanged after `eefaa54`; later PR head `12cac5c660178356e34c58b754ca56278d6b7dcf` adds the audit ledger only. Therefore the successful workflow run covers the latest application/test changes.
- PR #43 rechecked: Draft/Open/Unmerged, mergeable true. No merge, main-branch write, Bhavcopy archive mutation, dashboard Reload repeat, or Google AI Studio sync.


## Module 12 continuation — strict UTF-8 validation for downloaded Bhavcopy payloads (2026-12-09)

- Follow-up integrity review found that `Response.text()` uses replacement decoding for malformed UTF-8. Although the reader checked the re-encoded UTF-8 byte count against GitHub's declared size, a corrupted byte sequence could theoretically be normalized before CSV validation.
- Updated the reader to retain the raw response bytes, enforce the 50 MB and exact declared-byte-count checks against the raw payload, then decode with fatal UTF-8 validation. Malformed byte sequences are rejected by the existing fail-closed download error path and are never written to the local cache.
- Added a regression with an otherwise valid Bhavcopy CSV plus an invalid UTF-8 byte, while declaring the exact raw payload size. It asserts FAILED, one skipped file, zero downloads, and no cache file created.
- Source commit: `4433f3fbf0f805cac29c1c59088b186b7bef5ffc`; regression-test commit: `19aab470ab08b65549eab76997b084aaa15a11e4`.
- Verification for this new change is pending focused and Full CI runs; no pass claimed yet.
- The preceding canonical-URL reader changes have Full CI #901 SUCCESS plus Dashboard #168, Paper Trading #189, and EMA21/RSI14 #385 SUCCESS. PR remains Draft/Open/Unmerged; no archive/main data, selection rules, deployed app, or Google AI Studio sync changed.


## Module 12 continuation — strict UTF-8 reader fix verification (2026-12-09)

- Re-inspected the branch implementation: downloaded Bhavcopy payloads are retained as raw bytes; the reader checks the 50 MB ceiling and exact GitHub listing byte count against `payload.byteLength`, then decodes with `new TextDecoder('utf-8', { fatal: true })`. A malformed sequence enters the existing fail-closed error path before CSV validation or cache write.
- Re-inspected the regression test: the fixture appends byte `0xff` to an otherwise valid CSV, declares the exact raw payload byte length, and asserts `FAILED`, one checked file, zero downloads, one skipped file, and no cache file created.
- Latest PR head `4196289e3292035fead5500a7b5eb1312e2952de` completed all required workflows successfully: Full CI #906 (run `48246317206`), Dashboard Refresh #173 (run `48246317203`), Paper Trading #194 (run `48246317205`), and EMA21/RSI14 #390 (run `48246317237`).
- Full CI #906 job `verify` passed dependency installation, official NSE Security Master snapshot validation, Typecheck, Lint, all unit/regression tests, and production Build.
- The reader implementation and malformed UTF-8 regression are present in the latest branch (source blob `4a83ec71873e291c812b6dbf4f410cddba08aef7`; test blob `c860f01e01436a313cc7500c43ade3d7c958b54b`). The test is at `server/githubBhavcopyReader.test.ts`.
- Scope guard: no Stock Selection scoring, threshold, filter, tier, ranking, or signal logic changed; no Bhavcopy archive files, main branch, or deployed Google AI Studio app changed. PR #43 remains Draft/Open/Unmerged. Dashboard Reload was not repeated. Google AI Studio sync remains on hold pending completion of the sequential audit and resolution/acceptance of the separately documented series-provenance impact.


## Module 12 continuation — series-provenance correction impact and selection-neutrality gate (2026-12-09)

- Recompared the exact core classifier source on `main` and the audit branch: `server/funnelClassifier.ts` has identical blob SHA `e2575632b819a5308f25ed17c19a3e14b6fdc0c3`. This confirms the classifier implementation, tier thresholds, and rule code were not changed by the series-provenance work.
- Reconfirmed the production input path is different: audit-branch `server/technicalIndicators.ts` adds series-specific row selectors for RVOL and turnover; `server/nsePipeline.ts` uses those selectors in screener, snapshot, and history paths. Those files differ from `main`.
- Therefore the change is **not selection-neutral at the output level**, even though classifier rules are unchanged. The full-history diagnostic replay as of 2026-12-08 showed exactly two core tier transitions: ENNATURE and PROZONER moved from `TIER_3_RVOL_WATCH` to `NONE`; T1/T2 counts remained unchanged in that replay.
- Audit interpretation: this is a data-provenance/input correction with a measurable selection-output impact, not a classifier-threshold/rule change. It must not be described as “no Stock Selection impact.” Whether this correction is acceptable under the owner's no-selection-behaviour-change requirement remains an explicit acceptance gate.
- Decision/status: KEEP OPEN. Do not merge PR #43 or sync Google AI Studio until the user explicitly accepts the two T3-to-NONE changes as the intended consequence of isolating distinct NSE trading series, or chooses to reject/rework the input correction. No automatic rollback or further selection logic modification performed.
- Scope: this comparison was source-level plus the already recorded diagnostic replay; it is not a complete upstream screener ranking/fundamental/sector replay. No main-branch file or Bhavcopy archive data changed.


## Module 12 continuation — Full Scanner Reload API to GitHub archive dispatch integration audit (2026-12-09)

- Reviewed the backend `POST /api/scanner/reload-all` sequence in `server.ts` against the frontend `handleReloadFullScanner` request and `ScannerReloadNoticePayload` contract. The route performs continuity audit/backfill (when required), 30-session catch-up, pipeline reload, T1/T2 snapshot sync, bulk/block-deal sync, then returns the visible health and date fields with `archivePersistence`.
- Reviewed `server/githubBhavcopyArchive.ts` and its unit tests. Dispatch is fail-explicit: absent secret => `NOT_CONFIGURED`; malformed repo/workflow/ref or non-204 API response/exception => `FAILED`; GitHub Actions workflow dispatch HTTP 204 => `TRIGGERED`. Token is server-only and omitted from response; configured workflow targets `main`, and workflow uses `contents: write` plus serialized concurrency.
- Frontend notice parser expects the same status values and warns unless `TRIGGERED` and continuity/backfill/unavailable-date checks are all clear. Important semantic distinction preserved: `TRIGGERED` means GitHub accepted/queued the dispatch, not that the archive workflow has completed or committed data. The notice's dispatch message states it is queued; this audit did not claim durable commit confirmation or capture a correlated run ID.
- No mismatch found in the inspected request/response field contract or explicit dispatch error handling. This is source-and-test inspection only; no deployed endpoint was called, no dashboard Reload test was repeated, and no new workflow run was dispatched.
- Evidence blobs: `server.ts` `a01ee594cea98f614f9d1887f715dda0b394283f`; `src/App.tsx` `16ca260dca5d29814426532f9f28e0af8792e26a`; `src/utils/scannerReloadNotice.ts` `3fb024ab00f97f7b4c6b5b6aeddf4fa8f972cca2`; `server/githubBhavcopyArchive.ts` `0f323ce4c43523e1f63951f80a407542d5930f01`; dispatch test `server/githubBhavcopyArchive.test.ts` `95d1a7af993b31738da1511151019a8e8344b8a8`; workflow `.github/workflows/bhavcopy-archive.yml` `be7e402fa6a91fe9d25350e04a3582f83ca26c92`.
- Scope guard: no Stock Selection rules, thresholds, filters, tiers, ranking, or signal logic changed; no archive files or `main` changed. PR #43 remains Draft/Open/Unmerged; Google AI Studio sync remains on hold, including the separately open series-provenance acceptance gate.


## Module 12 continuation — scheduled GitHub archive persistence workflow and retention gate audit (2026-12-09)

- Reviewed `.github/workflows/bhavcopy-archive.yml` against `scripts/sync-bhavcopy-archive.ts` and the retention guard helper usage. Scheduled run is set to 13:45 UTC (19:15 IST), with manual dispatch, `contents: write`, and a non-canceling concurrency group so archive persistence runs serialize.
- The script performs up to four catch-up/continuity attempts with five-minute waits. It only enters pruning after the 45-day recent-session continuity audit is complete; pruning is explicitly targeted at 220 sessions and is passed through `requireCompleteBhavcopyRetention` before successful exit. Incomplete continuity/retention ultimately fails the workflow rather than silently reporting success.
- The workflow stages only `data/cache/delivery/`, commits only when staged changes exist, and pushes `HEAD:main`; no-op archive sync exits without a commit. The script and workflow evidence reviewed: `scripts/sync-bhavcopy-archive.ts` blob `cfe9d6277a448de4e4e38fbff6682ac07ea62111`; `.github/workflows/bhavcopy-archive.yml` blob `be7e402fa6a91fe9d25350e04a3582f83ca26c92`; retention helper invocation covered by the script source.
- No mismatch found in schedule → retry → continuity gate → 220-session retention → commit/push sequence. This was source inspection only; no workflow was manually dispatched and no archive data was changed.
- Scope guard: Stock Selection rules/thresholds/filters/tiers/ranking/signals unchanged; main branch and Bhavcopy archive untouched by this audit. PR #43 remains unmerged; Google AI Studio sync remains held pending overall audit and the separate series-provenance acceptance gate.


## Module 12 — Deployment/runtime compatibility checkpoint (source-only)

### Scope and evidence
- Inspected `package.json` (blob `6a4a5aa2089351f32393a1ac775fa452c4d6ed44`), `server.ts` (blob `a01ee594cea98f614f9d1887f715dda0b394283f`), `vite.config.ts` (blob `1992d9f0cb942b9375c918ad5db6815d3dc877ab`), `.env.example` (blob `d9132dfd0288f929451ade7f39c9f1fba3f209c9`), `tsconfig.json` (blob `fca23493e5d16909e0185dde78d031c7edc0180f`), and `index.html` (blob `394dc8d5707811383c361c786e48ecb2c73df218`) on the audit branch.
- Repository root listing has no `wrangler.toml` or `wrangler.jsonc`; attempts to fetch both paths returned 404. No Cloudflare Worker entrypoint/config was identified in the root listing.

### Findings
- The project is an Express/Node server app, not a frontend-only static Vite artifact: `package.json` start script is `tsx server.ts`, with Node engine constrained to `>=22.12.0 <23.0.0`; build script alone is `vite build`.
- Runtime uses Node-specific APIs (`node:fs`, `node:path`, `node:url`), Express middleware/routes, process signals, and deferred timer-driven startup work. Startup binds HTTP on `0.0.0.0`, then hydrates GitHub archive, warms the scanner, and launches background EOD catch-up/fundamental/catalyst tasks.
- Production frontend serving is conditional on `NODE_ENV=production` and existence of `dist/index.html`; otherwise the Express app dynamically creates Vite middleware. Therefore a static-only deployment would omit backend API functionality, and a generic Cloudflare Worker deployment would not be compatible with this server runtime without a deliberate adapter/architecture change.
- `.env.example` explicitly describes AI Studio runtime APP_URL as a Cloud Run URL, while scanner archive workflow token is expected as a server secret. No secret is exposed in inspected files.

### Status / limits
- Deployment architecture mismatch risk identified; this is source evidence only, not a live deployment inspection. No Cloudflare/AI Studio deployment settings changed, no build or runtime test executed in this checkpoint, and no application code changed. Module 12 remains IN_PROGRESS; runtime gate remains OPEN. Do not sync or merge pending completion of the outstanding runtime evidence gate and other acceptance gates.


### Module 12 — Startup warmup and health endpoint checkpoint (source-only)

#### Inspected
- `server.ts` blob `a01ee594cea98f614f9d1887f715dda0b394283f`, lines 126–215, 1829–1865.
- `server/nsePipeline.ts` blob `881265a7808010df7abdc9bb183e82d62aa7e766`, async loader / warmup coordination around lines 770–830 and reload coordination around lines 392–422.
- `server/liveFetcher.ts` async continuity audit implementation.
- `tests/nsePipeline.test.ts` blob `7beee8d808c8397c85e0da2f64f2c2e4a312e3b7`, test around lines 709–770.
- Repository search for `/api/health` returned no test matches; no dedicated server API integration test file was present in the inspected server/tests directory listings.

#### Verified source behavior
- HTTP listener binds before expensive startup work; startup defers archive hydration and async pipeline warmup by 150 ms, then starts additional catch-up/fundamental/catalyst work after the first warmup block.
- `/api/health` bypasses the API warmup middleware. Before pipeline initialization it obtains archive continuity audit data; after initialization it uses the pipeline health report. Response includes `warmingUp`, validated/expected/missing/invalid/duplicate counts, latest validated/expected EOD dates, continuity status, and recent-history completeness.
- Data API requests (except health and auth routes) first hydrate the local cache from the GitHub archive, then await `ensureLoadedAsync()`; failures return HTTP 500 JSON.
- `ensureLoadedAsync()` deduplicates concurrent warmup calls via `warmupPromise`, and awaits an active reload promise. `reloadAsync()` waits for startup warmup before resetting/reloading. Existing pipeline regression test verifies refresh/reload does not duplicate history dates and a reload started during warmup completes without self-awaiting.

#### Observation / remaining gate
- Health endpoint always emits `status: 'ok'` and HTTP success even while `warmingUp: true`, below 200 sessions, or with continuity defects; the detailed flags/counts are present in the same response. This is acceptable only if consumers treat it as a liveness/status payload, not a readiness guarantee. No evidence found that it is a strict readiness endpoint; do not reinterpret `status: ok` alone as proof the scanner is ready.
- No dedicated endpoint-level test was found for health JSON semantics, the bypass behavior, or middleware's archive-hydration-before-load ordering. Existing pipeline unit coverage does not prove those Express route contracts.
- No code changed and no runtime/API request or CI test was executed in this checkpoint. Module 12 remains IN_PROGRESS; runtime gate remains OPEN.


### Module 12 — API archive-hydration middleware and local-cache fallback audit (source-only)

#### Inspected
- `server.ts` blob `a01ee594cea98f614f9d1887f715dda0b394283f`, lines 217–235.
- `server/githubBhavcopyReader.ts` on the audit branch (full reader implementation).
- `server/githubBhavcopyReader.test.ts` on the audit branch (reader validation and failure-path tests).

#### Verified behavior
- Every `/api/*` request except `/api/health` and `/api/auth/*` passes through archive hydration before `nsePipeline.ensureLoadedAsync()`. The middleware awaits both operations before calling `next()`.
- The reader coalesces simultaneous archive syncs by local delivery-directory key using `inFlightByDirectory`; it also memoizes the last result for 60 seconds to avoid querying GitHub on every API request. The memoization applies to successful and failed results alike.
- Archive listing/download/validation failures are represented as resolved `FAILED` results, not thrown exceptions. The middleware does not inspect the result status; it proceeds to load the existing local cache. A successful partial download may be retained while the overall result remains `FAILED`. Existing local files are not deleted on these failure paths.
- The reader validates GitHub listing metadata, exact raw download origin/path, declared versus downloaded byte count, strict UTF-8 decoding, CSV content, and uses a temporary file followed by rename for each accepted file. Existing tests cover several malformed metadata, download failure, byte mismatch, untrusted URL, and malformed UTF-8 cases.

#### Observation / remaining gate
- This fallback is fail-soft for availability, but archive-sync failure is not surfaced by this middleware to the API caller: the returned `FAILED` status/message is discarded and the request continues against local cache. The 60-second memoization also means a transient GitHub failure is not retried by subsequent API requests during that interval. A separate health continuity report may reveal missing/stale EOD data, but it does not necessarily reveal an archive fetch failure when the local cache is already complete.
- No dedicated Express middleware test was found proving archive-hydration-before-pipeline-load ordering, failure-to-local-cache continuation, or the reader's in-flight/60-second coalescing contract. Existing reader unit tests validate individual fetch/validation failure handling but not the server middleware integration.
- Classification: operational observability/test-coverage gap; not evidence that cached Bhavcopy is corrupted. No code changed, no endpoint/runtime test or CI run was performed, and no archive data was modified.
- Module 12 remains IN_PROGRESS; runtime gate remains OPEN. PR #43 remains unmerged and Google AI Studio sync remains on hold pending the outstanding gates.


### Module 12 — API middleware / archive reader cache-boundary and regression-coverage audit (2026-12-09)

#### Inspected
- `server.ts` blob `a01ee594cea98f614f9d1887f715dda0b394283f`, API middleware around lines 217–235; `createExpressApp` exposes only the `skipPipelineWarmup` test option, not an injected archive-sync dependency.
- `server/githubBhavcopyReader.ts` blob `4a83ec71873e291c812b6dbf4f410cddba08aef7`, sync coordination and archive read path around lines 75–264.
- `server/githubBhavcopyReader.test.ts` blob `c860f01e01436a313cc7500c43ade3d7c958b54b`, complete reader test suite.

#### Verified behavior / findings
- Reader in-flight and 60-second recent-result maps are keyed only by the resolved local delivery-directory path. This correctly coalesces same-directory requests under the production's single repository/ref configuration, but the public reader options also permit repository/ref/fetch implementation/maxFiles overrides; two calls using the same root directory but different options can share the first call's in-flight or cached result. No current production route passes those overrides, so this is a testability/configuration-boundary caveat rather than a demonstrated production defect.
- The 60-second memo stores every resolved status, including `FAILED` and `NOT_CONFIGURED`. A transient GitHub outage or configuration correction is therefore not rechecked by the same process/root directory until the interval expires. Local-cache fallback remains available; this is a freshness/recovery delay, not proof of bad local data.
- Reader tests cover repository normalization, invalid host, failed downloads, invalid listing metadata, byte mismatch, local cache mismatch, untrusted raw URL, and malformed UTF-8. They do not exercise simultaneous calls, the 60-second memo boundary, retry after a cached failure, or differing repository/ref options sharing a directory.
- Server middleware tests were not found in the inspected server test set. `createExpressApp` does not currently expose an archive-sync injection seam, so the exact Express ordering/fallback contract cannot be isolated with the existing reader-only tests.

#### Status / limits
- Classification: focused integration-test coverage gap plus a bounded cache-key/negative-cache design caveat. No evidence of corrupted Bhavcopy, no demonstrated failure under the deployed single-config path, and no Stock Selection logic issue identified in this checkpoint.
- Source inspection only; no test suite, build, live endpoint, or workflow was run. No code, archive data, or `main` branch changed.
- Module 12 remains IN_PROGRESS; runtime/integration evidence gate remains OPEN. PR #43 remains Draft/Open/Unmerged; Google AI Studio sync remains on hold. Stock Selection thresholds, filters, tiers, ranking, and signals remain untouched.

### Module 12 — Full Stock Selection candidate-universe provenance impact (2026-12-09)
Inspected:
- `scripts/audit-series-provenance-impact.ts` (blob `0034850868866593d63879e1d03624d661ca561c`, 455 lines)
- `.github/workflows/ema-rsi-focused.yml` (blob `ced7d86bc0fe9c2e223a75c88ddf03b03e13b155`)
- `server/nsePipeline.ts` (blob `881265a7808010df7abdc9bb183e82d62aa7e766`), especially `buildScreenerRowForSymbol`, `getExpectedSignalUniverseForEodDate`, `generateSignalsForEodDate`, and `getT1T2SnapshotForDate`.

Source findings:
- The existing provenance diagnostic is explicitly diagnostic-only. Its own report scope says “Same-archive metric/gate comparison plus core classifySwingTier replay”; it explicitly excludes upstream fundamental/sector ranking filters and labels its combined RVOL/liquidity gate as the RVOL-trigger route only. It does not claim to reproduce the full Stock Selection candidate universe.
- The focused workflow runs this diagnostic, then funnel-classifier and technical-indicator tests. It does not run a full candidate-universe old-vs-new comparison.
- Production screener construction first requires latest-session row, verified Mainboard EQ eligibility, then derives IPO/listing context and validated series-specific Delivery A/B evidence. It computes series-selected RVOL and turnover, liquidity gate, series-selected traded-price bars for EMA/RSI, and passes these into the tier classifier. A nonmatching series timeline is represented as missing sessions, not collapsed.
- Historical signal generation has a separate expected universe gate through `getExpectedSignalUniverseForEodDate`; it requires a valid close and verified Mainboard EQ. This is a signal-generation universe, not identical to the T1/T2 Stock Selection shortlist.
- `getT1T2SnapshotForDate` uses the current screener rows and effective T1/T2 tier for the latest date. Its historical-date path separately recomputes Delivery A/B, liquidity, delivery-quantity ratio, EMA21 and tier eligibility. Thus a valid full impact replay must compare both current shortlist and historical route, not only `classifySwingTier`.
- Existing diagnostic's tier replay includes Delivery category/quantity ratio only when IPO vs non-IPO assumptions yield identical values; it excludes IPO-sensitive rows. It does not evaluate official fundamental hard gates, sector ranking, complete screener row construction, or the complete T1/T2 snapshot route.

Conclusion:
- The previously recorded core classifier replay (2 T3_RVOL_WATCH -> NONE: ENNATURE and PROZONER) remains valid within its declared scope. It is not a full Stock Selection candidate-universe acceptance result.
- Full candidate-universe impact is NOT YET MEASURED. No defensible full candidate add/remove counts, Delivery A/B route changes, fundamental-gate changes, sector-ranking changes, or final shortlist transitions can be stated from the current diagnostic.
- To finish, create/run a separate read-only replay against the same complete Bhavcopy, NSE security master, fundamentals/XBRL, sector and signal inputs, with old mixed-series vs selected-series provenance toggled only at the source-row selection boundary. Compare stage-by-stage: verified EQ universe; screener row availability; Delivery A/B and quantity ratio; RVOL/liquidity; EMA21/RSI14; tier; fundamental hard gate; sector/ranking; final T1/T2 shortlist. Keep IPO-sensitive and missing-source cases separately reported. No thresholds or production selection logic may change.
- Current GitHub connector session can inspect source but has not executed the repository's Bun/Node diagnostic locally or exposed a complete same-head workflow artifact for this full replay. Therefore no new runtime counts are claimed. The existing focused workflow is not sufficient evidence for this gate.

Status: FULL CANDIDATE-UNIVERSE IMPACT AUDIT INCOMPLETE — exact replay and stage-by-stage output required. Stock Selection impact acceptance remains OPEN. No production code, archive data, main branch, or Google AI Studio sync changed. PR #43 remains Draft/Open/Unmerged.

### Module 12 — Live AI Studio preview / durable archive dispatch configuration check (2026-12-09)
Observed the already-open Google AI Studio preview tab and read its rendered dashboard text without clicking Reload or changing settings.

Live preview evidence:
- Dashboard currently reports Latest EOD `2026-12-08`, cached 230 NSE sessions (`2026-01-01` to `2026-12-08`), Mainboard Universe 2,425, T1 9, T2 6, T3 153, and watchlist 168.
- Reload notice simultaneously states: `Scanner synced to latest validated NSE Bhavcopy (2026-12-08). Continuity: COMPLETE.` and `Bhavcopy archive repository configuration is invalid.`
- Therefore local scanner reload/continuity and permanent GitHub archive dispatch are separate outcomes. The UI confirms the former but explicitly reports failure for the latter. This is not evidence that the dashboard dispatched a workflow or that a GitHub commit was created.
- The preview also reports some market macro inputs unavailable (VIX, DXY, Brent, Nifty, FII/DII); this is displayed as DATA NOT AVAILABLE, not a verified source failure or part of this archive configuration finding.
- AI Studio editor tab shows a `Changes from GitHub are available to pull` control. No pull/sync was clicked.

Source correlation:
- `server/githubBhavcopyArchive.ts` blob `0f323ce4c43523e1f63951f80a407542d5930f01`: `dispatchBhavcopyArchiveWorkflow` returns the exact user-visible message `Bhavcopy archive repository configuration is invalid.` only when the runtime `BHAVCOPY_GITHUB_REPOSITORY` value fails repository normalization. A missing token instead returns `NOT_CONFIGURED`; invalid workflow/ref produce different messages.
- `.env.example` blob `d9132dfd0288f929451ade7f39c9f1fba3f209c9` documents the expected values: `BHAVCOPY_GITHUB_REPOSITORY=digitalmf78-pixel/Stock-under-observation-`, `BHAVCOPY_ARCHIVE_WORKFLOW=bhavcopy-archive.yml`, `BHAVCOPY_ARCHIVE_REF=main`. Token must be configured as a server-side AI Studio Secret.
- `src/utils/scannerReloadNotice.ts` blob `3fb024ab00f97f7b4c6b5b6aeddf4fa8f972cca2` explicitly keeps the notice in warning tone unless archive dispatch is `TRIGGERED` and data continuity/backfill/reload checks are complete.
- This points to an invalid runtime secret/value for `BHAVCOPY_GITHUB_REPOSITORY` in the currently rendered AI Studio deployment, not a failure of the local 2026-12-08 scanner hydration. The exact secret value is not visible to this audit and was not read or modified.

Status:
- Dashboard Reload was not repeated; no button clicked and no workflow dispatched by this audit.
- Required operator remediation (when authorized): in AI Studio Settings -> Secrets, inspect `BHAVCOPY_GITHUB_REPOSITORY` and set it exactly to `digitalmf78-pixel/Stock-under-observation-` (without quotes, URL, trailing slash, or `.git`); keep the token server-side and verify Actions: Read/Write plus workflow dispatch permissions. Then a normal authorized Reload can produce a fresh dispatch result. Do not share token contents.
- Runtime dispatch proof remains OPEN until a later app reload returns `archivePersistence.status=TRIGGERED` and a matching `workflow_dispatch` run is observed. TRIGGERED alone means queued, not committed.
- No AI Studio pull, GitHub code change, workflow dispatch, or secret change performed by this audit. PR #43 remains Draft/Open/Unmerged; Google AI Studio sync remains on hold.

### Module 12 — Exact-head focused CI status refresh (2026-12-09)
- PR head at this checkpoint: `431cf65266f18b763b90093982eeb1a0cede4a0b`.
- Dashboard refresh integrity focused audit #182: SUCCESS.
- Paper Trading integrity focused audit #203: SUCCESS.
- EMA21 RSI14 focused audit #399: SUCCESS.
- Full CI #915: still IN_PROGRESS at the latest poll; no success conclusion available yet.
- The subsequent ledger-only commit `a29ab4668e634831536d397b843b381a1069b0bd` did not produce a new PR workflow run in the queried workflow-run listing. Therefore the four results above are attached to code head `431cf652...`, not falsely attributed to the later documentation-only head.
- Exact integrated-head CI remains OPEN until the application-code head is established and Full CI plus all required focused workflows have final results on that exact head.


### Module 12 — PR/main divergence and latest upstream data reconciliation check (2026-12-09)

Fresh GitHub metadata at PR #43 head `41299fdea82ef45e5919640d7db88b10cc393b71`:
- PR remains OPEN, Draft, unmerged; base `main`, head `audit/ema21-rsi14-detail-regression`; 88 changed files.
- Current main tip is `4981c7fb5dcf4cd1c853d0d39132567d19768158`; common merge base is `f6cea27a4af4729441a01239fab8ed54d1dff369`. Compare reports audit branch 433 commits ahead and 2 commits behind main (diverged).
- The two upstream-only commits are: `668224542df8ccaea9c84a1b7d9a6a564b35bacf` — GitHub Actions "Persist NSE Bhavcopy archive"; and `4981c7fb5dcf4cd1c853d0d39132567d19768158` — "Refresh official NSE security master".

Upstream data differences that must be preserved/reconciled before integration:
- Main contains the 2026-12-08 delivery Bhavcopy `data/cache/delivery/sec_bhavdata_full_08122026.csv` (3,586 added lines) from the archive persistence commit. The audit branch's current compare shows that this main-only file is not present in its branch-side diff; do not allow the merge to lose this latest session.
- The upstream security-master refresh changes the snapshot timestamp to `2026-12-09T00:54:43.115Z`, updates the official equity count 2,651 -> 2,644, adds BAJAJNIV, MATANGI, MONOMARK and SWARA, changes BNALTD and SALASAR from EQ to BE, and removes several previously listed securities. This is a fresh official snapshot, not a cosmetic file change. It must be preserved and validated against the audit branch's own security-master edits; do not blindly take either side.
- Main's Bhavcopy archive persistence commit also prunes multiple early-January delivery files while adding 2026-12-08. The exact retained-session inventory and 220-session guard must be checked after reconciliation; no manual deletion or archive rewrite was performed here.

Exact PR-head workflow refresh:
- On head `41299fdea82ef45e5919640d7db88b10cc393b71`: Dashboard Refresh focused #184 SUCCESS; Paper Trading focused #205 SUCCESS; EMA21/RSI14 focused #401 SUCCESS; Full CI #917 remains IN_PROGRESS at latest poll.
- These are PR-head-associated runs; Full CI has no final conclusion yet. No pass claim is made for the complete suite.

Integration decision:
- Do not merge or sync AI Studio. First reconcile the two upstream commits, preserve 2026-12-08 delivery evidence and the latest official security master, verify the full retained-session inventory/guard, then rerun all required workflows on the resulting exact integration head.
- No source code, archive data, main branch, or AI Studio settings were changed during this check. PR #43 remains Draft/Open/Unmerged.

### Module 12 — Upstream archive workflow versus fail-closed retention guard (2026-12-09)

Compared the exact main and audit-branch versions of `.github/workflows/bhavcopy-archive.yml`, `scripts/sync-bhavcopy-archive.ts`, `server/liveFetcher.ts`, and the retention guard/tests.

Findings:
- `.github/workflows/bhavcopy-archive.yml` is byte-identical on main and the audit branch (blob `be7e402fa6a91fe9d25350e04a3582f83ca26c92`). It checks out `main`, runs the archive sync script, and commits all changes under `data/cache/delivery/`.
- `scripts/sync-bhavcopy-archive.ts` differs: main blob `9154e26fc154610162dff5846ea29978e4e2e7b4` calls `pruneBhavcopyArchiveToLatestSessions({ targetSessions: 220 })`, logs the result, and then returns success without enforcing `pruned === true` or `retainedSessions === 220`. Audit blob `cfe9d6277a448de4e4e38fbff6682ac07ea62111` invokes `requireCompleteBhavcopyRetention(retention, 220)` and retries/fails the workflow if the retention result is incomplete.
- The underlying prune implementation also differs. Main blob `b6f27b137e8e9c19005a369e52d3f7702d602910` silently catches file deletion errors and reports only successful removals; it does not verify that no stale dated paths remain before reporting `pruned: true`. Audit blob `2a4dc654f78e6b10a47625815ccc5b4d0aab9dba` tracks failed paths, detects non-file dated paths, rechecks remaining old dated paths, and returns failure if any remain. This is stronger than the workflow-level guard alone.
- Audit branch adds `server/bhavcopyArchiveRetention.ts` (blob `a8c1ba3710e95c716b1b5ac32ed114f5b77eb273`) and `server/bhavcopyArchiveRetention.test.ts` (blob `38bdbc717923817086fb8003f5c43fbd571d0ff7`) covering exactly-220 success, incomplete 219-session failure, and wrong-count failure.
- The main-side archive persistence commit `668224542df8ccaea9c84a1b7d9a6a564b35bacf` modified only delivery archive files: it added the 2026-12-08 file and removed a set of older January files. The workflow-run lookup by that commit SHA did not return a push-event run, so no run conclusion is claimed from that lookup.

Risk/decision:
- This confirms a real fail-open retention gap on current main: if recent-history continuity passes but the 220-session prune reports incomplete retention, the workflow can still exit successfully and commit its current directory state. A deletion failure or unexpected dated path can also be hidden by main's prune result.
- The audit branch's fail-closed changes directly address this gap. Preserve those changes when reconciling main's new 2026-12-08 archive file and official security-master snapshot. Do not take main's archive script/liveFetcher implementation wholesale, and do not discard main's new data.
- No archive files were modified by this audit; no production workflow was dispatched; no main branch or application code was changed. Runtime execution of the scripts/tests was not performed in this connector review.

Status: UPSTREAM ARCHIVE DATA RECONCILIATION AND EXACT-HEAD TEST VERIFICATION REMAIN OPEN. PR #43 remains Draft/Open/Unmerged; Google AI Studio sync remains on hold.

### Module 12 — Security Master reconciliation correction: valid symbol-set parity (2026-12-09)

A full JSON record comparison and source/parser review refines the earlier upstream-delta note:
- Both current branch snapshots carry the same `fetchedAtUtc` (`2026-12-09T00:54:43.115Z`), same NSE source URLs, same 2,644 equity records, same 368 ETF records, and identical meaningful symbol records/fields for the equity, ETF, REIT and InvIT sets.
- The main snapshot has 3,022 records and counts REIT=4 / InvIT=6; the audit snapshot has 3,020 records and counts REIT=3 / InvIT=5. The only two main-only record keys are literal NOTE footer strings in the REIT/InvIT CSV SYMBOL column. No meaningful tradable symbol is main-only, audit-only, or changed in the record comparison. Thus the 9-Dec official equity refresh (including BAJAJNIV, MATANGI, MONOMARK, SWARA, removal of obsolete symbols, and BNALTD/SALASAR EQ->BE) is already represented identically in the audit branch's snapshot; the earlier concern that these meaningful equity changes might be absent from audit branch is not supported by the exact record comparison.
- Main `server/nseSecurityMaster.ts` blob `306101d17549185dafb87ebede8abcbe5e44ff24` accepts any non-empty REIT/InvIT `SYMBOL` cell as a symbol and does not validate each persisted record's symbol/type/counts. Consequently the two official NOTE footer lines are persisted as fake REIT/InvIT symbols.
- Audit `server/nseSecurityMaster.ts` blob `6cc5ead1a07071f67cb0065b5b94fbb10d46953c` explicitly ignores only known NOTE footers, rejects other malformed non-empty symbols, validates persisted record shape/type/series, recomputes per-type counts, and checks duplicates. Audit test blob `ab24651fc0acbeb2fb5aae84f2bc9751a0b45617` adds a regression test for official REIT/InvIT NOTE footers and malformed symbols; main test blob `8b4107d273b8514a5d05cc186d6e99ce190780b0` lacks that case and the broader persisted-record validation tests.

Reconciliation decision:
- Treat the audit branch's current 2026-12-09 security-master snapshot and parser/validator/tests as the correct canonical set. It preserves all valid current equity and fund symbols while excluding two non-tradable footnote rows. No separate manual import of main's security-master JSON is required; do not overwrite the audit snapshot with main's two NOTE pseudo-records.
- This correction does not close the Bhavcopy archive integration gate: preserve main's 2026-12-08 delivery file and reconcile the fail-closed archive retention code separately.
- No source/data changes were made in this check. Source inspection and JSON record comparison only; tests were not executed here.

Status: SECURITY MASTER SYMBOL-SET RECONCILIATION REVIEWED; Bhavcopy data retention reconciliation and exact integration-head CI remain open. PR #43 remains Draft/Open/Unmerged; Google AI Studio sync remains on hold.

### Module 12 — Exact Bhavcopy archive inventory reconciliation and latest CI refresh (2026-12-09)

Read-only GitHub directory inventory comparison for `data/cache/delivery/`:
- Main contains exactly 220 dated delivery CSVs; audit branch also contains exactly 220.
- The branches share 219 identical dated files. Main-only: `sec_bhavdata_full_08122026.csv` (2026-12-08). Audit-only: `sec_bhavdata_full_14012026.csv` (2026-01-14).
- Main's inventory spans 2026-01-16 through 2026-12-08; audit's spans 2026-01-14 through 2026-12-07. This confirms the newest 2026-12-08 evidence is present on main, while the audit branch retains one older session instead. A naive merge retaining both unique files would produce 221 files; do not manually delete either file or assume the merged directory already satisfies 220.
- Intended safe reconciliation: preserve main's 2026-12-08 file, combine the audit branch's fail-closed retention implementation with the current main archive contents, then use the validated latest-220-session retention workflow to remove only the out-of-window older file. Require the workflow result to report `pruned=true` and `retainedSessions=220`; independently re-list the directory and verify 220 files and the latest date. The current main archive script does not enforce this result, so the guard must be integrated before relying on a workflow success.
- Directory listing is an inventory check only; it does not independently re-parse every CSV or prove content validity. No archive files were changed and no workflow was dispatched.

Exact PR-head CI refresh:
- PR head `b355cbc38152274145c767760e13d1c18abece29` (documentation-only audit ledger update): Paper Trading focused #207 SUCCESS; Dashboard Refresh focused #186 SUCCESS; EMA21/RSI14 focused #403 SUCCESS; Full CI #919 IN_PROGRESS at latest poll.
- These are runs reported for this exact PR head. Full CI has not yet completed; complete suite remains unverified.
- PR #43 remains OPEN, Draft, unmerged, and GitHub currently reports mergeable=true. This does not authorize merge or establish data reconciliation/test acceptance.

Status: Bhavcopy archive inventory delta is precisely identified (one newest main-only session, one oldest audit-only session); retention-guard integration and exact-head Full CI completion remain OPEN. No main write, merge, archive mutation, workflow dispatch, or Google AI Studio sync performed.

### Module 12 — Bhavcopy archive storage-size and workflow activation audit (2026-12-09)

Read-only GitHub metadata inspection of all dated files in `data/cache/delivery/` on both branches:
- Main: 220 dated CSV files, total 82,887,625 bytes; largest file 407,825 bytes. Audit branch: 220 dated CSV files, total 82,832,103 bytes. No dated Bhavcopy file exceeds the user's 50 MB per-file ceiling; all are below 0.5 MB.
- Main's 2026-12-08 file is 405,515 bytes (Git blob `d8711dee7cd82a26fe21e995158f5096289d948b`). Audit branch's 2026-12-07 file is 405,918 bytes. These sizes are metadata only; this pass did not download/reparse all 440 CSVs.
- `.github/workflows/bhavcopy-archive.yml` on the audit branch (also identical on main) checks out `main`, runs `bunx tsx scripts/sync-bhavcopy-archive.ts`, then stages `data/cache/delivery/` and pushes to `main`. The schedule is `45 13 * * 1-6` UTC (19:15 IST), with `workflow_dispatch` enabled and 45-minute job timeout.
- Important activation caveat: the workflow's checkout is explicitly `main`; therefore the audit branch's fail-closed retention guard is not active in the production scheduled workflow until that code is integrated into main. Merely seeing the corrected code on the draft PR does not change scheduled archive behavior.
- The audit-branch sync script retries incomplete continuity/retention up to four attempts with five-minute delays and calls `requireCompleteBhavcopyRetention(retention, 220)` before success. The prune implementation re-audits after deletion and rejects failed deletions or remaining old dated paths.

Status: Per-file storage ceiling PASS by GitHub metadata. Full CSV content validation, production activation of fail-closed retention, archive inventory reconciliation, and exact-head Full CI remain OPEN. No workflow dispatch, archive mutation, merge, or AI Studio sync performed.

### Module 12 — Main-only 2026-12-08 Bhavcopy content spot-validation and retention-test coverage (2026-12-09)

Fetched and inspected the actual main-branch raw CSV `data/cache/delivery/sec_bhavdata_full_08122026.csv` (GitHub blob `d8711dee7cd82a26fe21e995158f5096289d948b`, 405,515 bytes):
- 3,585 data rows plus header; required columns SYMBOL, SERIES, DATE1, CLOSE_PRICE, TTL_TRD_QNTY, DELIV_QTY and DELIV_PER are present; all 3,585 rows carry exactly `08-Dec-2026` in DATE1.
- No malformed column counts or duplicate `(SYMBOL, SERIES)` pairs were found in the row-level inspection. Series counts: EQ 2,800; BE 170; BZ 32; remaining other series 583.
- All rows had finite positive CLOSE_PRICE and finite non-negative TTL_TRD_QNTY and TURNOVER_LACS. The 202 rows with dash delivery fields are exactly 170 BE + 32 BZ rows; these are NSE series-specific missing delivery observations, not malformed OHLCV rows. The file has 2,800 EQ rows with numeric delivery percent; no claim is made that BE/BZ delivery values exist.
- This is a direct content spot-validation of the 8-Dec file, not execution of the repository's TypeScript validator or full content revalidation of all 220 archive files.

Retention test coverage review:
- `server/bhavcopyValidation.test.ts` (blob `06ed5a7aaab7c8a804d55b5464ce697247a65574`) has 12 tests, including latest-220 pruning, preservation of unrelated state files, injected deletion failure, and refusing to prune when fewer than 220 sessions exist.
- `server/bhavcopyArchiveRetention.test.ts` (blob `38bdbc717923817086fb8003f5c43fbd571d0ff7`) verifies exactly-220 success, 219-session failure, and incorrect-count failure.
- The prune implementation explicitly rejects a dated path that is not a regular file, but the inspected tests do not include a regression case for a directory/non-file occupying an old dated Bhavcopy filename. Add this as a targeted test before treating the non-file-path branch as regression-covered. No source change was made in this audit.
- The GitHub Actions workflow still checks out `main`, so the fail-closed script/retention code on the draft audit branch is not active in scheduled production until integration.

Exact PR-head CI refresh: PR head remains `c798c7c4946bdeb379b5e83d58fe682ed4d89781`; focused Paper Trading #210, EMA21/RSI14 #406, and Dashboard Refresh #189 are SUCCESS; Full CI #922 remains IN_PROGRESS. No test run was executed locally in this connector review.

Status: 2026-12-08 Bhavcopy content spot-check PASS for structure/date/row-level key checks; complete 220-file content validation and non-file retention regression coverage remain OPEN. No source/archive mutation, workflow dispatch, merge, or AI Studio sync performed.

### Module 12 — Added regression test for dated non-file retention obstruction (2026-12-09)

- Added test `retention reports failure when an older dated Bhavcopy path is a directory` to `server/bhavcopyValidation.test.ts`.
- Test fixture creates 223 valid sessions, replaces the oldest dated CSV path with a directory, then verifies retention returns `pruned=false`, names the unresolved path, retains exactly 220 valid sessions after pruning the other two stale files, leaves the directory untouched, and reports 220 valid cached dates.
- Change commit: `7d870bac3acfc8b063567e1b39696876c3edc015`; test file blob `20c605cb9333064e0ca005f6cdfd8d8bd4858661`. The commit and inserted test were fetched back and verified. This is a test-only change; no production logic, stock filters, thresholds, archive data, or main branch was changed.
- At the time this entry was first written, exact-head workflow evidence was pending. Superseded by the later `Exact-head CI and dated non-file retention regression execution` entry below: Full CI #925 explicitly executed this test and reported `ok 15`.

Status: dated non-file retention failure now has explicit regression coverage in the audit branch. PR #43 remains Draft/Open/Unmerged; archive/main reconciliation and exact-head CI remain open. No Google AI Studio sync.


### Module 12 — Exact-head CI and dated non-file retention regression execution (2026-12-09)

- PR #43 exact head: `d3fefab452fac5c05ae7735bfee85fc040a41b35` (audit branch `audit/ema21-rsi14-detail-regression`), Draft/Open/Unmerged; 88 files changed. This head contains the test-only commit `7d870bac3acfc8b063567e1b39696876c3edc015` and a subsequent audit-ledger update.
- Exact-head PR-event workflows all completed SUCCESS: Full CI #925 (run `48280979478`), EMA21/RSI14 #409 (run `48280979428`), Dashboard Refresh #192 (run `48280979855`), Paper Trading #213 (run `48280979422`).
- Full CI job `verify` completed successfully: Security Master snapshot validation, Typecheck, Lint, complete unit/regression tests, and Build all SUCCESS.
- Inspected Full CI job logs (job `148223151828`): the newly added test `retention reports failure when an older dated Bhavcopy path is a directory` is explicitly reported as `ok 15`. This confirms the targeted regression test was executed and passed on the exact PR head.
- Focused EMA21/RSI14 job: snapshot validation, typecheck, lint, same-archive RVOL/turnover impact audit, funnel fixture tests, market-aligned RVOL calendar tests, and EMA21/RSI14 series-provenance tests all SUCCESS.
- Focused Dashboard Refresh job: independent build, typecheck, lint, pipeline reload/warmup concurrency, partial-data notice, fundamental refresh status, and Bhavcopy archive health dashboard-label regressions all SUCCESS.
- Focused Paper Trading job: independent build, typecheck, lint, and Paper Trading execution/allocation/provenance/sync/vault regression suite all SUCCESS.
- Workflow evidence is tied to the exact head above; it does not establish production activation of the audit-branch retention guard, successful live Reload dispatch, complete 220-file CSV content validation, or acceptance of the two T3_RVOL_WATCH-to-NONE impact outcomes.

Status: exact-head required CI gates PASS, including execution of the new dated-directory retention regression. PR remains Draft/Open/Unmerged. Remaining audit blockers include full archive content validation, main/audit integration and preservation plan, live archive-dispatch configuration/evidence, full candidate-universe impact acceptance, and remaining module audits. No merge, main write, archive mutation, workflow dispatch, or Google AI Studio sync performed.


### Module 12 — Main archive inventory recheck and six-date CSV content sample (2026-12-09)

- Re-read the live main-branch GitHub directory listing for `data/cache/delivery/`: exactly 220 dated `sec_bhavdata_full_DDMMYYYY.csv` files plus the separate `v8_delivery_scan_streak_state.csv` (197,323 bytes). The directory API returned 221 entries total; the extra entry is the non-session streak-state file, not a 221st Bhavcopy session. This reconciles the earlier count and confirms no accidental inclusion of the state file in the 220-session count.
- The six sampled main-branch session files were 2026-04-01, 2026-06-30, 2026-09-30, 2026-11-30, 2026-12-07 and 2026-12-08. All six had the expected 15-column NSE Bhavcopy header; every non-empty row had exactly 15 columns; every row's DATE1 matched the filename date; no duplicate (SYMBOL,SERIES) keys were found within a file; CLOSE_PRICE was finite and positive; TTL_TRD_QNTY and TURNOVER_LACS were finite and non-negative.
- Row counts across the six files: 3,156; 3,270; 3,529; 3,601; 3,592; 3,585 respectively. Series mix varies by session as expected. Rows with dash delivery fields were present (128, 290, 261, 213, 210, 202 respectively); these are not treated as malformed core price/volume rows because NSE series such as BE/BZ may not publish delivery data.
- This is a six-date content sample, not a full 220-file content validation. It does not execute the repository's TypeScript Bhavcopy validator against every archived file, and it does not independently establish that all 220 dates form the intended consecutive trading-session calendar.

Status: main archive directory count reconciled (220 dated sessions + 1 state file); six sampled CSV contents pass the stated structural/date/key/core-number checks. Full 220-file content validation and exact trading-calendar reconciliation remain OPEN. No archive file was changed, no main write, no workflow dispatch, no merge, and no Google AI Studio sync performed.


### Module 12 — Trading-session calendar reconciliation of the 220 main-branch archive dates (2026-12-09)

- Parsed all 220 dated Bhavcopy filenames from the live main-branch directory metadata and sorted them as actual calendar dates: range 2026-01-16 through 2026-12-08.
- There is exactly one weekend-dated archive file: Sunday 2026-11-08. NSE's official 2026 equities holiday page explicitly states that Muhurat Trading was conducted on Sunday 2026-11-08; NSE's 19-Oct-2026 circular (NSE/CMTR/76941) independently confirms the special live session. Therefore this is a legitimate special trading session, not a weekend-file anomaly, and must be retained.
- Compared every missing weekday date within the archive's date span against NSE's official 2026 equities holiday list. No missing weekday date fell outside the published NSE holiday dates. All 14 listed NSE weekday holidays within the covered range are absent from the archive, as expected. No Saturday Bhavcopy file exists.
- This reconciles filename-level trading dates against the published holiday calendar; it does not validate row contents for every date or prove that every official session has a corresponding file beyond the filename-date set itself. Six CSV files have been content-sampled separately as recorded above.

Status: filename-level session-calendar reconciliation PASS for 220 dates; Sunday 2026-11-08 confirmed as official Muhurat session. Full 220-file content validation remains OPEN. Official sources: NSE Market Timings & Holidays (https://www.nseindia.in/resources/exchange-communication-holidays/) and NSE circular NSE/CMTR/76941 dated 2026-10-19. No archive file changed, no main write, no workflow dispatch, no merge, and no Google AI Studio sync.


### Module 12 — Post-merge verification checkpoint (2026-12-09)

- PR #43 was merged into `main` at squash merge commit `154add8ca297c70aae99eec2b6610b197f295304` after the user explicitly asked to merge. The PR was not held as draft.
- The post-merge `Refresh NSE Security Master` workflow run #3 (`48285621798`) completed SUCCESS on merge commit `154add8...`; all refresh job steps, including official-source download/validation and persistence, completed SUCCESS.
- The refreshed `data/inputs/nse_security_master.json` on main has fetchedAtUtc `2026-12-09T10:52:57.533Z`, 3,020 records, counts equity=2,644, ETF=368, REIT=3, InvIT=5. Snapshot blob: `03a8f94cdff6de45e81470a02895c8c73b317177`.
- Security Master refresh created main commit `9624fc95a2d8b7a99d1ddcaa786734a01837e717` after the merge. This is the current main tip at this checkpoint.
- Full CI run #930 (`48285621773`) on the merge commit remains IN_PROGRESS. Security Master snapshot validation, Typecheck, and Lint completed SUCCESS; unit/regression tests were still running and Build had not started. No Full CI PASS claim is made.
- Main archive directory currently contains exactly 220 dated CSV files, range 2026-01-16 through 2026-12-08; aggregate size 82,887,625 bytes; largest file 407,825 bytes; none exceeds the user's 50 MB per-file limit. Filename-level trading-session/holiday reconciliation is already recorded above. CSV content checks remain a sample only, not full 220-file validation.
- Confirmed main contains fail-closed retention guard in `scripts/sync-bhavcopy-archive.ts` (requires successful pruning and exactly 220 retained sessions), non-file/stale-path handling in `server/liveFetcher.ts`, retention helper, and directory-path regression test in `server/bhavcopyValidation.test.ts`. No archive file was manually deleted or altered during this checkpoint.
- `.env.example` still documents required AI Studio secrets: `BHAVCOPY_GITHUB_TOKEN`, `BHAVCOPY_GITHUB_REPOSITORY=digitalmf78-pixel/Stock-under-observation-`, `BHAVCOPY_ARCHIVE_WORKFLOW=bhavcopy-archive.yml`, and `BHAVCOPY_ARCHIVE_REF=main`. Secret values were not accessed or changed.
- Google AI Studio was not synced. Connected browser could list the AI Studio editor/preview tabs but could not read their page contents due host permission denial. Therefore the editor's pending GitHub sync state and deployed runtime health remain unverified at this checkpoint.

Status: PR #43 merged; Security Master refresh PASS; Full CI #930 still running; main archive inventory is 220 files and within per-file size limit; full CSV content validation, final CI result, deployed app health, and AI Studio sync readiness remain OPEN. No Google AI Studio sync performed.


### Module 12 — Post-merge Full CI #930/#931 verification (2026-12-09)

- Re-polled post-merge Full CI #930 (run `48285621773`) on merge commit `154add8ca297c70aae99eec2b6610b197f295304`: completed SUCCESS.
- Retrieved job `verify` (job `148239374905`): Security Master snapshot validation, Typecheck, Lint, unit/regression tests, and Build all completed SUCCESS.
- Verified the next main-branch Full CI #931 (run `48286215729`) also completed SUCCESS. Its job `verify` (job `148241478954`) confirms the same five gates all completed SUCCESS. This second CI run is associated with the audit-ledger update commit `b727f0b94154448aa00746c8003fe126b5d44905`.
- Fetched `.github/workflows/bhavcopy-archive.yml`: workflow ID `443101875`, state ACTIVE; scheduled at `45 13 * * 1-6` UTC (19:15 IST, Monday–Saturday) and supports manual dispatch. It checks out `main`, runs `bunx tsx scripts/sync-bhavcopy-archive.ts`, and commits changed validated files under `data/cache/delivery/`.
- Fetched `server/githubBhavcopyArchive.ts`: if `BHAVCOPY_GITHUB_TOKEN` is absent it returns `NOT_CONFIGURED`; malformed repository env returns `FAILED` with “Bhavcopy archive repository configuration is invalid.” The default repository fallback is valid. Thus the earlier runtime error points to a malformed runtime override, not the checked-in default. No token value was read or changed.
- Fetched `.env.example`: expected values are `BHAVCOPY_GITHUB_REPOSITORY=digitalmf78-pixel/Stock-under-observation-`, `BHAVCOPY_ARCHIVE_WORKFLOW=bhavcopy-archive.yml`, `BHAVCOPY_ARCHIVE_REF=main`; token must be configured as a server-side AI Studio Secret, never in frontend or committed.
- Attempted to query workflow run collections for the Bhavcopy workflow, but the GitHub connector did not allow that collection endpoint. Commit-associated `schedule` and `workflow_dispatch` queries for the current ledger commit returned no runs. This is not proof that no run exists; exact scheduled/dispatch attribution remains unverified.
- Full 220-file CSV content validation remains OPEN; previous six-file sample and filename/calendar reconciliation are not upgraded to full validation.
- Google AI Studio sync remains NOT DONE; deployed runtime config/health remains unverified. No archive dispatch, secret change, reload click, or scanner threshold/selection change was performed.

Status: post-merge CI #930 and main CI #931 PASS. Bhavcopy workflow is active and its checked-in configuration is correct; live runtime repository override/token and actual archive dispatch/commit proof remain OPEN. Continue Module 12 without repeating completed checks.


### Module 12 — Full main-branch Bhavcopy archive content scan (2026-12-09)

- Enumerated the live main-branch `data/cache/delivery/` directory and confirmed exactly 220 dated files matching `sec_bhavdata_full_DDMMYYYY.csv`; the separate `v8_delivery_scan_streak_state.csv` is excluded from the session-file count.
- Downloaded and independently scanned the contents of all 220 CSVs from the main-branch raw GitHub file URLs. All 220/220 passed; no file had a detected issue in the checks below.
- Checks applied to every row in every file: exact expected 15-column NSE header; exactly 15 fields per non-empty data row; non-empty SYMBOL and SERIES; no duplicate (SYMBOL,SERIES) key within a session; every DATE1 exactly matches the date encoded in the filename; CLOSE_PRICE parses as finite numeric and is >0; TTL_TRD_QNTY and TURNOVER_LACS parse as finite numeric and are >=0; DELIV_PER is blank/dash or numeric in [0,100]; at least 100 data rows; at least one numeric delivery observation in each file.
- Total data rows scanned: 730,471 across 220 files. No malformed widths, date mismatches, duplicate keys, invalid checked core numerics, or invalid delivery percentages were detected.
- Rechecked GitHub directory metadata: aggregate CSV size 82,887,625 bytes; largest file 407,825 bytes; zero files exceed the 50 MiB per-file cap.
- This was a read-only independent content scan using a CSV-aware parser over all raw file contents. It was not execution of the repository's TypeScript `validateBhavcopyFile()` against each file, and it does not validate every OHLC field (PREV_CLOSE/OPEN/HIGH/LOW/LAST/AVG), DELIV_QTY numeric consistency, NSE official-source authenticity/hash, or runtime pipeline ingestion. Those remain outside the claims above.
- Existing filename-level trading-session reconciliation remains PASS: 220 dates spanning 2026-01-16 through 2026-12-08, including the official 2026-11-08 Muhurat session; all missing weekdays correspond to published NSE holidays.
- No archive file was modified, no workflow was dispatched, no secrets were accessed/changed, no scanner thresholds/selection logic changed, and Google AI Studio was not synced.

Status: Full archive content scan PASS for the explicitly listed invariants (220/220, 730,471 rows); per-file storage cap PASS. Module 12 remains IN_PROGRESS due live Reload-to-GitHub persistence/runtime evidence and candidate-universe impact acceptance gates. Do not repeat the 220-file scan unless archive contents change.


### Module 12 — Connected Google AI Studio editor / preview read-only observation (2026-12-09)

- Read the already-open Google AI Studio editor tab in Chat mode (no clicks or edits). The editor shows the control label “Changes from GitHub are available to pull” and “No changes to save”; therefore remote GitHub updates are pending pull into this editor. The assistant did not click Pull/Sync.
- The editor's visible backend log shows the preview server started on port 3000 and reports “Startup Bhavcopy catchup synced: 2026-12-09”. This is evidence the preview backend started and its startup catch-up routine ran; it is not evidence that the 2026-12-09 EOD Bhavcopy was published, validated, or committed to GitHub.
- The connected preview tab currently displays Latest EOD 2026-12-08 and a 230-session Bhavcopy chart. As of the observed preview, the displayed latest EOD remains 2026-12-08. The 230-session chart label versus the 220-file GitHub archive retention inventory is a separate source/window reconciliation item; do not assume they are the same dataset or declare a defect without tracing the chart data source.
- The preview text did not expose the Reload API JSON response, `archivePersistence.status`, a correlated workflow_dispatch run, or a GitHub archive commit. Therefore live archive persistence remains unverified.
- No Reload button was clicked, no AI Studio Pull/Sync was clicked, no code or secrets were changed.

Status: preview backend is running and startup catch-up routine logged 2026-12-09; preview UI latest EOD is 2026-12-08. AI Studio editor has GitHub changes available to pull. Runtime archive persistence proof remains OPEN, so do not yet advise/perform Pull/Sync.


### Module 12 — Reconciliation of preview 230-session chart label vs 220-file GitHub archive (2026-12-09)

- Read-only source trace on main confirms the preview's chart session count is data-derived, not a hardcoded label: `StockDetailView.tsx` renders `data.history.length`; `server.ts` serves `nsePipeline.getStockDetail()`; `getStockDetail()` returns the full `historyWithMa` array; `getBhavcopyFiles()` loads every valid file returned by `auditBhavcopyArchiveContinuity()`; and `buildBhavcopyCandlestickDataset()` sorts/deduplicates selected-series rows by date without applying a 220-session slice.
- The archive audit's `minSessions` is a minimum continuity requirement, not a maximum history cap. The archive prune helper targets 220, but the pipeline loader itself does not slice to 220.
- Therefore the preview label “230 Sessions” means the preview's stock-detail history array currently contains 230 rows before chart-level validity/series filtering; the chart itself may show fewer candles if any rows are skipped. This does not prove that the GitHub main archive has 230 files: the main archive inventory independently remains exactly 220 files. The preview's local runtime cache may differ from the checked-in GitHub archive.
- The preview runtime's exact local delivery-directory file count and the exact stock history API payload were not accessible via read-only browser context / public API fetch. Do not assert the 230-row source count is 230 distinct NSE sessions or treat it as a confirmed data defect.
- Finding: runtime history window vs persisted archive retention is an OPEN reconciliation item. Confirm the preview local cache inventory / API payload and decide whether chart history should intentionally expose more than the persisted 220-session archive or be capped consistently. No source changes made.

Status: source-level explanation established; live runtime count and intended retention boundary remain OPEN.


### Module 12 — Exact-head same-archive series-provenance impact replay (2026-12-09)

- Read-only inspected the exact merged PR #43 head `319f8adfe74868f3184ec116b977786f7131155e` and its workflow records. PR #43 was merged by the repository owner at `154add8ca297c70aae99eec2b6610b197f295304`; no merge action was performed by the assistant.
- Exact-head EMA21/RSI14 focused audit run #413 (`48284333508`) completed SUCCESS. Its `focused-indicator-tests` job executed the same-archive old-vs-selected-series RVOL/turnover impact script, funnel classification regressions, market-aligned RVOL calendar regressions, and EMA21/RSI14 provenance regressions; independent build also SUCCESS. Full CI #929 (`48284334901`) completed SUCCESS with official NSE security-master snapshot validation, Typecheck, Lint, unit/regression tests, and Build. Dashboard refresh focused audit #196 (`48284333488`) and Paper Trading focused audit #217 (`48284333610`) also completed SUCCESS.
- Exact impact report from the #413 job log: 220 archive files; 2,644 NSE Mainboard EQ universe symbols; 2,635 symbols in metric comparison; 619 mixed-series symbols; 132 symbol-dates with series conflicts. Selected-series isolation changed RVOL for 79 symbols and turnover for 85; RVOL >1.5x gate flips 15, liquidity >=₹1.5 Cr gate flips 9, RVOL >2x score-band flips 10, and liquidity tier flips 6. Combined RVOL+liquidity pass count changed 223 -> 220.
- Core `classifySwingTier` replay compared 2,616 symbols (19 skipped for fewer than 20 prior sessions; zero invalid latest bars; zero IPO-sensitive skips). Tier counts: T1 9 -> 9; T2 8 -> 8; T3 RVOL Watch 157 -> 155; NONE 2,442 -> 2,444. Exactly two transitions were observed: `TIER_3_RVOL_WATCH -> NONE` — PROZONER (latest series BE; old RVOL 2.2678x, selected-series RVOL unavailable; old turnover ₹1.7379 Cr, selected-series ₹0.5991 Cr) and ENNATURE (latest series EQ; old RVOL 3.9206x, selected-series RVOL unavailable; old turnover ₹3.8359 Cr, selected-series ₹3.2963 Cr). These are data-provenance effects from excluding mixed/other-series observations, not changed thresholds.
- Important scope limitation: the diagnostic explicitly excludes upstream fundamentals/sector ranking filters and does not reconstruct complete screener rows, Delivery A/B route, fundamental hard gates, sector ranking, or final T1/T2 shortlist. Therefore this is a valid core-tier impact result, not full candidate-universe acceptance. The two T3 removals are evidenced; user acceptance/rejection and full stage-by-stage candidate-universe replay remain OPEN.
- No scanner thresholds, scoring, ranking, filters, eligibility, or selection logic were modified in this checkpoint. No workflow was dispatched, no archive data was changed, and Google AI Studio was not synced.

Status: EXACT-HEAD CORE TIER IMPACT REPLAY VERIFIED; FULL CANDIDATE-UNIVERSE IMPACT AND USER ACCEPTANCE REMAIN OPEN. Continue Module 12; do not repeat this exact replay unless source/archive inputs change.


### Module 12 — candidate-universe tier/eligibility mapping static audit (2026-12-09)

- Read the exact main-head source at `server/funnelClassifier.ts` and `server/nsePipeline.ts` around screener-row construction, effective tier resolution, and selection sorting.
- Confirmed tier classifier contract: allowed series for T1/T2 is EQ only; BE/BZ can only enter T3 watch; unsupported SME/ETF/unknown/conflicting series return NONE. T1 requires turnover20D >=₹1.5Cr and liquidityPass, validated latest-five delivery A/B, close above EMA21, delivery quantity ratio >=1.20, RVOL >1.50, positive EOD change, RSI14 45–78. T2 requires turnover/liquidity, validated delivery A/B, above EMA21, and delivery ratio >=1.20. T3 requires turnover/liquidity, RVOL >1.50 and positive change, if not T1/T2. Strict priority and mutual exclusivity are implemented as T1 -> T2 -> T3 -> NONE.
- Main pipeline applies fail-closed archive continuity/series integrity: unknown/conflicting series or incomplete recent archive forces delivery WAIT_FOR_DATA and RVOL null; Swing tier becomes NONE when series issue or recentHistoryComplete false. RVOL and turnover rows are isolated to the latest traded series; technical EMA/RSI uses selected-series traded bars.
- Screener rows carry fundamentals coverage/pass/fail/freshness/source and provider-sector metadata, but the tier classifier itself does not consume fundamental/sector ranking scores. Effective-tier watchlist selection sorts on liquidity pass, tier priority, XBRL filing count, then turnover. This clarifies that fundamental/sector data are separate context/ranking dimensions rather than hidden tier criteria in this classifier.
- Scope limitation: this static mapping does not yield a numerical full universe transition table. Full candidate-universe replay would require paired old/new inputs for every security including fundamentals, sector strength, IPO listing metadata, delivery A/B validation state, latest-session data provenance, and the exact effective-tier/watchlist selection outputs. The existing diagnostic script explicitly lacks upstream fundamental/sector ranking gates and does not serialize full row-level snapshots; avoid claiming full candidate-universe impact completed.
- No thresholds, score weights, selection filters, eligibility, or production behavior changed. No reload, dispatch, merge, or Google AI Studio sync was performed.

Status: CANDIDATE-UNIVERSE TIER/ELIGIBILITY RULE MAPPING STATIC REVIEW PASS; NUMERICAL FULL-UNIVERSE IMPACT REMAINS OPEN, AND RUNTIME ARCHIVE PERSISTENCE GATE REMAINS OPEN.


## Module 12 — Archive persistence and runtime durability code-path review (2026-12-09)

- Scope: distinct follow-up to candidate eligibility review; inspected `server/githubBhavcopyArchive.ts`, `server/githubBhavcopyReader.ts`, `server/filePersistence.ts`, `server/bhavcopyArchiveRetention.ts`, `server/githubBhavcopyArchive.test.ts`, `server/githubBhavcopyReader.test.ts`, `.github/workflows/bhavcopy-archive.yml`, `.github/workflows/dashboard-refresh-focused.yml`, and `scripts/sync-bhavcopy-archive.ts`.
- Static code evidence: archive reader hydrates local `data/cache/delivery` from the public GitHub archive (read-only), checks filename dates, exact trusted raw.githubusercontent.com repository/ref/path, listed and actual byte-size agreement, 50 MiB per-file cap, fatal UTF-8 decoding, CSV revalidation, and writes by temp-file rename. It limits archive hydration to 220 files and retains valid local files; failures return FAILED/NOT_CONFIGURED and use local cache fallback.
- Persistence workflow evidence: scheduled/manual workflow has `contents: write`, retries EOD archive acquisition up to 4 times with 5-minute intervals, audits 200-session recent continuity, prunes archive to 220 sessions, enforces complete retention, then stages CSV archive and pushes to `main`. This describes code configuration only; it does not prove an actual scheduled/manual run or successful push occurred.
- Dispatch proof distinction: server dispatch helper returns TRIGGERED only after GitHub workflow_dispatch HTTP 204; that means queued, not archive commit completion. Runtime health/config, Reload return payload, corresponding Actions run outcome, and durable commit verification remain OPEN; Google AI Studio sync remains NOT DONE.
- Result: STATIC CODE REVIEW PASS for expected archive hydrate/validate/atomic-local-write and scheduled persistence path. Runtime durability verification NOT VERIFIED. No thresholds, scanner selection logic, or production source code changed in this checkpoint.


## Module 12 — Full candidate screening pipeline scope/count semantics review (2026-12-09)

- Scope: distinct from prior tier classifier and archive durability reviews. Inspected `server/swingBotEngine.ts` candidate construction and `server/recommendedStocksCounts.test.ts`.
- Source findings: candidate pool prefilter requires `liquidityPass`, `fundamentalPassCount >= 4`, and `isDeliveryAB(deliveryCategory)`; candidates are pre-scored, then capped at 20 for deeper V3 analysis. The returned picks are sorted with `ALL_FILTER_PASS` before `HIGH_CONFLUENCE_WATCH`, then by confluence score, and UI/API output is capped to `limit` clamped to 4–12 (default 8). Per-symbol analysis exceptions are caught and omitted from analyzed results.
- Count-semantic concern: `summarizeRecommendedStocksCounts` maps `preScoreCandidateCount` into `scannedUniverseCount`. At call site, `preScoreCandidateCount` is `candidateCount = min(20, scoredPool.length)`, so the reported scannedUniverseCount represents the bounded candidate subset, not all NSE Mainboard symbols. This is a terminology/scope mismatch risk for dashboard wording, not a proven arithmetic defect; tests verify internal consistency but not that displayed label communicates the bounded scope.
- Numeric impact: no paired old/new full-universe inputs or reproducible run artifact in checked-in evidence was found in this source review. Therefore cannot truthfully calculate current count of candidate gates/tier changes across the complete Mainboard universe in this checkpoint. Full candidate-universe numerical replay remains OPEN.
- Status: source-path review PASS; count label semantic concern OPEN for UI wording review; no scanner thresholds, ranking logic, or production source code modified. Google AI Studio sync remains NOT DONE.


## Module 12 — IPO Phase-3 hard-gate evidence-coverage review (2026-12-09)

- Scope: distinct from Fundamental Deep Dive eligibility/provenance and from candidate-pool sizing. Read the Phase-3 seven-gate construction and its recommendation caller in `server/swingBotEngine.ts`, plus the official-evidence BLOCKED and Tier 1–3 eligibility regressions in `server/fundamentalAudit.test.ts`.
- Confirmed behavior: the Phase-3 hard reject counts the seven available gates (Piotroski, ROE, Debt/Equity, Interest Coverage, OCF/NI, EPS Growth, Free-Float Market Cap). For non-IPO symbols it requires at least 3 available gates; for IPO symbols it requires only 1. Any available FAIL still rejects. Thus an IPO can satisfy this Phase-3 hard gate when just one of seven metrics is available and passes, with the other six unavailable. This hard gate affects suggested position sizing (0 when it fails) and short-circuits the analysis return when it fails.
- Important separation: this is not the Fundamental Deep Dive verifier. The separate `fundamentalAudit` path has tests confirming Tier 1–3 allowlist / NONE blocked, and official-evidence gaps or untrusted-only sources remain BLOCKED. Do not describe this IPO Phase-3 allowance as permission for a Fundamental Deep Dive PASS.
- Assessment: IPO sparse-history allowance is explicitly present in source, but no focused regression test was found for the 1-of-7 IPO versus 3-of-7 non-IPO hard-gate boundary. This is a policy/evidence-coverage review item, not a proven implementation defect. Whether one passing metric is sufficient for the separate Bot Phase-3 hard gate requires product-owner confirmation against the intended IPO policy.
- No production source, thresholds, eligibility, or scoring logic changed. No workflow dispatch, reload, archive mutation, or Google AI Studio sync was performed.

Status: SOURCE BEHAVIOR VERIFIED; IPO EVIDENCE-COVERAGE POLICY / REGRESSION COVERAGE OPEN.


## Module 12 — Recommended Picks counter UI-label reconciliation (2026-12-09)

- Follow-up evidence check for the previously recorded count-field naming concern: inspected the actual `RecommendedPicksPanel.tsx` rendering, `recommendStocksWithOpenAnalysis()` pipeline, and response-count tests.
- UI renders the field `scannedUniverseCount` with the explicit label **“Pre-Score Candidates”**, not “Scanned Universe”. Source caps the pre-score sorted pool to at most 20 before deep analysis; the panel separately shows “Successfully Analyzed” and “Fundamental Hard-Gate Passes in Displayed Picks”. The UI therefore communicates the bounded pre-score pool more accurately than the API property name alone suggested.
- Counter semantics: first count = bounded pre-score candidate pool (0–20); second = successful deep analyses (can be lower because per-symbol errors return null); third = strict hard-gate passes among the returned/displayed picks. Existing tests exercise 20/17/3 and 6/0/0 cases. The third count is not a full-universe pass total and is correctly qualified as “in Displayed Picks”.
- Correction to the earlier ledger wording: the prior “dashboard wording risk” is NOT observed in the current UI label; the residual concern is internal API field naming (`scannedUniverseCount`) and whether the user expects a true whole-universe scan count. No UI wording defect established.
- No production code changed. No scanner thresholds, candidate selection, or ranking behavior changed. No dispatch, reload, archive mutation, or Google AI Studio sync performed.

Status: UI COUNT LABEL RECONCILIATION PASS; API FIELD NAMING / WHOLE-UNIVERSE EXPECTATION DOCUMENTED, NOT A CONFIRMED UI DEFECT.


## Module 12 — GitHub Bhavcopy archive runtime persistence evidence (2026-12-09)

- Read-only inspected the live main-branch `data/cache/delivery/` directory and Actions history after the earlier static durability review.
- Archive workflow run #8 (`48194868386`, scheduled) completed SUCCESS; both “Download and validate daily NSE Bhavcopy files” and “Persist validated daily CSV files to GitHub” steps completed SUCCESS. Its resulting GitHub Actions bot commit is `668224542df8ccaea9c84a1b7d9a6a564b35bacf` (“Persist NSE Bhavcopy archive”), which added 11 dated daily CSV files under `data/cache/delivery/`, including `sec_bhavdata_full_08122026.csv`. This proves a real scheduled run reached a durable main-branch commit.
- Archive workflow run #9 (`48224490942`, workflow_dispatch) also completed SUCCESS, with download/validation and persistence steps both SUCCESS. No later “Persist NSE Bhavcopy archive” commit was present in main history after this run; this is consistent with the workflow's no-change/idempotent branch, but the unavailable step logs prevent asserting the exact no-change message.
- Live main directory currently contains 220 canonical dated Bhavcopy CSV files plus one separate state file (`v8_delivery_scan_streak_state.csv`). The 220 daily files span 2026-01-16 through 2026-12-08. The 2026-12-08 file is present; 2026-12-09 is not present in this snapshot. Aggregate directory size is 83,084,948 bytes; largest daily CSV is 407,825 bytes, well below the 50 MiB per-file limit. This confirms the persisted 220-session inventory and current size boundary.
- The archive workflow is scheduled at 13:45 UTC (19:15 IST), Monday–Saturday, and retries delayed NSE publication in the sync script. The last observed archive runs do not yet provide a successful 2026-12-09 EOD file/commit. Do not treat the absence of 2026-12-09 at this observation time as a code defect; wait for the scheduled run/retry window and verify its resulting commit.
- Limitation: Actions job metadata confirms step-level SUCCESS but does not expose the console output here. The scheduled run's resulting commit is direct persistence proof; the manual run's exact no-change outcome is not directly logged in the available evidence.
- No files were modified by this audit, no workflow was dispatched by the assistant, no secrets were accessed/changed, no production code or thresholds changed, and Google AI Studio was not synced.

Status: SCHEDULED ARCHIVE WORKFLOW-TO-MAIN-COMMIT PROOF PASS (2026-12-08 DATA); 220-FILE INVENTORY / 50 MiB CAP PASS; 2026-12-09 EOD ARCHIVE COMMIT PENDING NEXT SUCCESSFUL POST-PUBLICATION RUN. Module 12 remains IN_PROGRESS because the full candidate-universe impact and 2026-12-09 EOD/runtime reconciliation gates remain open.


## Historical Signal Outcomes — EQ-series continuity audit (2026-12-10)

- Scope: distinct signal-history audit slice; this does not reopen completed Modules 1–12. Inspected historical CSV signals, persisted per-session generated signals, newly generated entries, synchronous and asynchronous outcome evaluators, NSE history parsing, and the /api/signals query path.
- Confirmed defect: both synchronous and asynchronous forward-outcome evaluators could count valid-close BE/BZ rows as future EQ sessions. Regression fixture now proves parsed BE/BZ bars do not mature an EQ-origin signal's 5D/10D/20D horizons.
- Confirmed defect: merged signal reconstruction used the symbol's latest-series eligibility gate for historical records. That could discard a valid historical EQ signal after a later EQ→BE/BZ transition. All three merge sources (historical CSV, persisted generated sessions, and newly generated entries) now use date-specific historical EQ eligibility while retaining the official current NSE security-master Mainboard EQ and ETF/fund exclusions.
- Real archive evidence: VENUSREM demonstrates an EQ→BE→EQ historical series transition. Persisted signal base-close reconciliation was sampled across four EOD dates (Nov 25, 26, 27, 30): 2,177/2,177 matched official Bhavcopy EQ CLOSE_PRICE, with zero mismatches. This is a four-date sample, not an all-history claim.
- Validation: PR #46 (Fix signal outcome series continuity) merged to main after Main CI #958 PASS (Typecheck, Lint, NSE Security Master validation, all unit/regression tests, application build); focused Dashboard refresh #206 PASS; focused EMA21/RSI14 #427 PASS. Merge commit: cdab41c955168c14c2582b0d8e71aa533d12e183.
- Change boundary: two source files changed in PR #46; no scanner selection rules, thresholds, ranking logic, or new features changed. Google AI Studio sync has NOT been performed; user must pull/sync from GitHub and verify the live AI Studio app separately.

Status: HISTORICAL SIGNAL EQ-SERIES CONTINUITY FIX MERGED; CI VERIFIED. Google AI Studio runtime verification remains NOT DONE.


## Open legacy PR triage — 2026-12-10

- Open PR inventory after PR #46 merge: #42, #30, #26, #9. These are not treated as merge-ready merely because their historical CI runs passed.
- PR #42 (Module 6 technical-history session continuity): old head f221f529 is 48 commits behind current main and GitHub reports mergeable=false. Its historical CI #481 passed, but source review found the proposed generic getTechnicalTradedHistory replacement removes the existing selected-series filter at technical consumers; the helper itself accepts any non-unknown series, including BE/BZ. Its regression test does not cover mixed EQ/BE/BZ history. Do NOT merge as-is. A corrected, current-main-based fix requires a distinct focused review and tests preserving selected-series isolation while handling archive gaps/invalid evidence.
- PR #9 (Bhavcopy collection): 173 commits behind current main, mergeable=false; broad 24-commit branch overlaps later archive/data-quality work. Historical CI #80 passed, but this is not proof against current main. Do not merge as-is; only revisit if a current-main regression identifies a still-missing fix.
- PR #26 changes FINAL ENTRY fundamental coverage gates and the displayed selection condition. This is stock-selection behavior and is outside the current bug-fix-only/no-rule-change authorization. Do not merge.
- PR #30 adds historical event-study calculation foundations, which is a new feature and remains outside current scope. Do not merge.

Status: LEGACY PR TRIAGE RECORDED. No PRs #42/#9/#26/#30 merged or closed. PR #42 technical continuity proposal requires a corrected implementation before it can be considered fixed.


## Module 6 — technical-history continuity follow-up (2026-12-10)

- Scope: targeted continuity follow-up only; the previously completed Module 6 baseline audit was not repeated. Replaced the unsafe legacy PR #42 proposal with current-main-based PR #47.
- Confirmed behavior: technical lookback resets after an unavailable expected Bhavcopy session that falls within the symbol's observed history, or after invalid/conflicting evidence affecting the selected series. Pre-listing archive gaps do not reset an IPO's history. A missing symbol row in an otherwise valid archive remains a no-trade gap. Valid non-selected EQ/BE/BZ series rows neither enter selected-series indicators nor poison that selected-series history.
- Continuity-aware selected-series history is applied to screener technical indicators, generated historical signal setups, Stock Detail indicators, historical T1/T2 snapshots, and synchronous/asynchronous Nifty relative-strength refresh.
- Regression coverage includes missing archive session, missing symbol row, mixed EQ/BE history, unknown/conflicting series, malformed selected-series OHLC, and short IPO history. The IPO focused regression fixture was corrected to supply valid OHLC evidence; production indicator formulas were not changed.
- Validation on exact PR head `0f2e5254b3990325ecf034eace342a73401a6942`: Main CI #965, EMA/RSI focused #431, and Dashboard refresh focused #210 all completed SUCCESS, including independent builds and focused tests.
- PR #47 merged to main by squash merge. Merge commit: `65249e8f7c15138110c74ceac55945fda202fe10`. No EMA/RSI/ATR formula, scoring weight, tier threshold, capital rule, or stock-selection condition changed.
- Legacy PR #42 is superseded by the merged series-safe implementation and is being closed without merging its stale branch.
- Google AI Studio has NOT been synced or runtime-verified; user must pull/sync the merged GitHub changes deliberately and test the AI Studio app separately.

Status: TECHNICAL-HISTORY CONTINUITY FOLLOW-UP FIX MERGED; EXACT-HEAD FULL + FOCUSED CI GREEN. No re-audit of the completed Module 6 baseline is required unless source/dependencies change or a new regression appears.


## Module 12 — 2026-12-10 scheduled Bhavcopy archive persistence follow-up

- Read-only checked the latest scheduled archive workflow run #11 (run ID 48473031103, event=schedule): job and both data-download/validation and GitHub-persistence steps completed SUCCESS.
- Direct commit evidence: workflow commit 90573e885f93ba7060a64696ab8e1621103754bb (“Persist NSE Bhavcopy archive”) added data/cache/delivery/sec_bhavdata_full_09122026.csv and removed the oldest retained session file sec_bhavdata_full_16012026.csv.
- Current main archive directory contains exactly 220 canonical dated daily CSV files after that commit; largest listed file is 407,825 bytes, below the 50 MiB per-file cap. This confirms the 2026-12-09 Bhavcopy was persisted and the 220-session retention window advanced by one session.
- This is GitHub scheduled-workflow persistence proof only. It does not prove that the Google AI Studio app's Reload action dispatched this workflow, received archivePersistence.status=TRIGGERED, or hydrated/persisted the resulting file in the running app. That independent runtime gate remains OPEN; Google AI Studio is not synced.
- No source code, scanner rules, thresholds, or app data were modified by this audit.

Status: SCHEDULED ARCHIVE PERSISTENCE PASS THROUGH 2026-12-09; AI STUDIO RELOAD-TO-WORKFLOW CORRELATION STILL OPEN.


## Module 12 — audit ledger CI validation (2026-12-10)

- Audit ledger commit `0052434957b26f3eef6f26ae53ec45c9003838e3` was validated by Main CI run #968 (run ID `48480804698`) on exact head SHA `0052434957b26f3eef6f26ae53ec45c9003838e3`.
- Final job `verify` completed SUCCESS. NSE Security Master snapshot validation, Typecheck, Lint, all unit/regression tests, and Application Build all completed SUCCESS.
- This confirms repository CI for the audit-ledger commit only. It does not close the separate Google AI Studio runtime Reload/persistence gate or provide missing paired full-universe candidate snapshots.
- No scanner rules, thresholds, selection behavior, features, or app data were changed.

Status: AUDIT LEDGER COMMIT CI #968 PASS; MODULE 12 RUNTIME / FULL-UNIVERSE EVIDENCE GATES REMAIN OPEN.


## Module 10 — Stock Action Plan risk-input integrity follow-up (2026-12-10)

- This is a targeted follow-up to the completed Module 10 Entry / SL / Target / R:R audit, not a re-audit of its baseline.
- Fixed fabricated Buy Zone / Max Chase values when EMA21 is missing; these levels now remain unavailable without the actual EMA21 input.
- Removed percentage-derived stop-loss fallbacks. Only a supplied suggested stop or a valid recorded U-Turn stop can populate the action plan.
- Enforced a valid long-risk plan before BUY_IN_ZONE and applied stop-loss invalidation to EOD and live reference prices.
- Aligned strong-delivery acceptance with current categories A_AND_B / A_ONLY; legacy B_ONLY is not accepted. Five-session delivery rule and all selection thresholds remain unchanged.
- Removed Stock Detail's closePrice × 0.93 Risk Calculator fallback. Size Position is disabled unless the displayed plan has valid entry, stop-loss, and target.
- Files changed: src/utils/stockActionPlan.ts, src/components/StockDetailView.tsx, tests/stockActionPlanAndChartData.test.ts.
- Regression coverage added for missing EMA21, missing sourced stop, EOD stop breach, and legacy B_ONLY.
- PR #55 merged after exact-head CI and focused workflow passed. Main CI run 48557798537 SUCCESS (NSE Security Master validation, Typecheck, Lint, unit/regression tests, Build); focused EMA21 / RSI14 run 48557798508 SUCCESS (independent build and focused tests).
- Merge commit: 363ff098fb560e34b93cefe652e9e56300dccbf7. Audit detail: audits/module-10-stock-action-plan-risk-integrity-2026-12-10.md (audit record commit 1741bba314dc3c5dcf2313e6cac040270c56dd46).
- Status: FIX MERGED; EXACT-HEAD FULL CI + FOCUSED CI GREEN. Do not repeat this follow-up unless the relevant files/dependencies change, a regression appears, or the user explicitly requests re-audit. Google AI Studio sync/runtime verification remains NOT DONE.


## Legacy PR cleanup — 2026-12-10

- Closed stale / out-of-scope legacy PRs after rechecking their current open state:
  - PR #9 closed: stale Bhavcopy branch is superseded/overlaps later current-main archive validation; not merged.
  - PR #26 closed: changes FINAL ENTRY fundamental selection gates, outside the current no-rule-change authorization; not merged.
  - PR #30 closed: introduces a historical event-study feature, outside the current no-new-features scope; not merged.
- No source code, selection rules, thresholds, or archive data changed in this cleanup.
- PR #55 Stock Action Plan integrity follow-up remains merged at 363ff098fb560e34b93cefe652e9e56300dccbf7.
- Status: no legacy open PRs remain from the prior #9/#26/#30 inventory. Module 12 full candidate-universe impact and AI Studio runtime Reload/archive correlation gates remain OPEN.


## Module 12 — candidate-universe replay evidence checkpoint (2026-12-10)

- User explicitly accepted the two core-tier `TIER_3_RVOL_WATCH -> NONE` outcomes: PROZONER and ENNATURE. This acceptance is limited to the selected-series data-provenance result; it does not authorize any threshold, score, ranking, filter, or selection-rule change.
- Rechecked persisted artifacts rather than repeating the prior core-tier replay:
  - 2026-12-08 signal session contains 347 saved signal rows. Its `.bak` contains the same 347-symbol set but 56 row-level differences, so it is not a clean paired pre-change baseline.
  - 2026-12-08 T1/T2 daily snapshot contains 17 rows; its `.bak` has the same 17 rows and does not represent the complete Mainboard candidate universe.
  - Saved signal sessions are subsets and cannot stand in for the 2,644-symbol verified Mainboard universe or reconstruct missing pipeline stages.
- Existing exact-head diagnostic remains valid only for same-archive RVOL/turnover metrics and core `classifySwingTier` replay. It excludes complete screener-row reconstruction, Delivery A/B route, fundamental hard gates, sector/ranking, and final T1/T2 shortlist.
- Therefore full-universe stage-by-stage numerical impact remains OPEN. No full-universe add/remove counts are claimed. The new audit detail explains why current snapshots cannot serve as paired old/new inputs and lists the exact stages required for a valid replay: `audits/module-12-candidate-universe-replay-evidence-2026-12-10.md`.
- No source code, archive data, thresholds, scoring, ranking, stock-selection behavior, or runtime settings changed. No workflow dispatch or Google AI Studio sync occurred. Previously completed Dashboard Reload checks and exact-head core-tier replay were not repeated.

Status: TWO CORE T3 REMOVALS ACCEPTED; FULL CANDIDATE-UNIVERSE NUMERICAL REPLAY STILL OPEN; AI STUDIO RUNTIME RELOAD/ARCHIVE CORRELATION GATE STILL OPEN.


## Module 12 — replay evidence checkpoint CI verification (2026-12-10)

- Audit evidence commits `16c5fdf3fcdd52bae5c91fe35a63449dbea1c60d` and `a9b36012b1eb58d683ac0616c8740b00a52f1bec` are on `main`.
- Main CI run #995 (`48561763161`) completed **SUCCESS** on exact head `a9b36012b1eb58d683ac0616c8740b00a52f1bec`.
- Official NSE Security Master snapshot validation, Typecheck, Lint, full unit/regression tests, and production Build all passed.
- This CI run validates the audit documentation commit only. It does not close the full candidate-universe numerical replay gate or the Google AI Studio runtime Reload/archive correlation gate.
- Open pull requests rechecked after CI: zero.
- No production code, selection thresholds, scanner rules, archived market data, or Google AI Studio state changed.

Status: AUDIT-LEDGER CI #995 PASS; MODULE 12 FULL-UNIVERSE REPLAY AND AI STUDIO RUNTIME CORRELATION REMAIN OPEN.


## Module 12 — replay harness feasibility and CI #996 (2026-12-10)

- Main CI run #996 (`48564228236`) completed **SUCCESS** on exact audit-ledger head `3bad1cb596e173c78a7e1463abb12adc7763a5cc`: official NSE Security Master validation, Typecheck, Lint, complete unit/regression suite, and production Build all passed.
- Read-only source inspection confirmed `NsePipelineEngine` accepts an isolated `rootDir`, supports `ensureLoadedAsync()`, and exposes full current `ScreenerRow[]` plus per-symbol historical bars. This provides a deterministic local-data entry point for a future same-input replay without changing production code.
- Read-only inspection of `recommendStocksWithOpenAnalysis()` confirmed the deterministic pre-analysis candidate gates are: liquidity pass, at least 4 fundamental passes, eligible fundamental freshness, and Delivery A/B. The pre-score then ranks a maximum of 20 candidates using fundamental count/verification, tier, U-Turn, delivery average, RVOL, and top-three sector membership. The subsequent per-stock V3 analysis and live quote lookup are external/AI-dependent and must not be misrepresented as a deterministic offline replay.
- A defensible full replay must isolate only the selected-series source-row boundary while keeping the rest of the current pipeline identical, use separate temporary copies of the exact same `data/` inputs for both variants, and report the deterministic pre-analysis candidate pool separately from any AI/live-quote picks. The existing persisted signal backups remain unsuitable as a paired baseline.
- No production source, thresholds, ranking rules, archive data, or AI Studio state changed. No workflow was dispatched and no Google AI Studio sync occurred.

Status: CI #996 PASS; REPLAY HARNESS ENTRY POINTS IDENTIFIED; FULL SAME-INPUT SELECTED-SERIES PIPELINE REPLAY NOT YET EXECUTED; AI STUDIO RUNTIME CORRELATION OPEN.


## Module 12 — Delivery Quantity Ratio series-provenance subcheck (2026-12-10)

- Read-only compared `server/deliveryClassifier.ts` at baseline `4981c7fb5dcf4cd1c853d0d39132567d19768158` and current `main`; the delivery quantity classifier/evaluator is materially unchanged.
- Verified production ingestion attaches the parsed NSE series to each `DailyBhavRow`; same-date EQ is preferred over non-EQ, conflicting duplicate EQ rows invalidate the session, and the resulting per-symbol history is passed to `computeDeliveryQuantityRatio()`.
- `classifyDeliveryQuantityRow()` admits only EQ observations into the delivery quantity baseline. BE/BZ/SM/unknown are classified UNKNOWN; explicit conflict is CORRUPT. Insufficient EQ evidence returns null rather than manufacturing a ratio.
- Regression tests in `server/deliveryClassifier.test.ts` cover BE exclusion from EQ baseline, conflicting same-date EQ/BE rows, and insufficient volume/coverage. `server/technicalIndicators.test.ts` also covers selected-series RVOL and EQ turnover isolation from BE/BZ.
- Finding: no Delivery Quantity Ratio series-contamination defect established; no production change indicated. Detail recorded in `audits/module-12-candidate-universe-replay-evidence-2026-12-10.md` (commit `6073e833a7698b96c545aa6d91de630b238b45fa`).
- This closes only the delivery-ratio code-level provenance subcheck. Full same-input candidate-universe stage replay and Google AI Studio runtime Reload/archive correlation remain OPEN. No thresholds, scoring, ranking, stock-selection rules, production code, or data archives changed.


## Module 12 — replay input inventory follow-up (2026-12-10)

- Read-only inventory found 220 canonical dated Bhavcopy CSV files in `data/cache/delivery/` (about 83.54 MB combined; each individual file remains below 50 MiB).
- Current `fundamental_metrics.csv` contains 893 rows across 13 AsOfDate values (2026-10-28 to 2026-11-13), while current research caches have mixed retrieval/as-of times and uneven coverage. They do not form a complete point-in-time fundamental/event bundle for every archived session.
- Compared baseline `4981c7fb5dcf4cd1c853d0d39132567d19768158` to current head `6554fb8afa0ab6719b362cdbb9659d4241e3731c` (54 commits): raw input changes include new 2026-12-09/10 Bhavcopy files, removal of 2026-01-16, Security Master changes, and material changes to fundamental overrides, bulk/block deals, catalyst caches, T1/T2 snapshots, and signal histories. Cross-commit runs would therefore confound code and data changes.
- A same-input deterministic replay remains technically plausible via isolated `NsePipelineEngine.rootDir`, but it requires one immutable complete input bundle used by both code variants. AI/live quote-dependent V3 analysis must remain separate from deterministic candidate selection.
- No full-pipeline numerical replay was executed; no stage counts are claimed. Full-universe replay remains OPEN. No production source, thresholds, ranking, scanner logic, or market data changed.
- Detail: `audits/module-12-candidate-universe-replay-evidence-2026-12-10.md`.

Status: REPLAY INPUT INVENTORY RECORDED; BYTE-IDENTICAL FULL INPUT BUNDLE NOT ESTABLISHED; FULL-UNIVERSE REPLAY AND AI STUDIO RUNTIME CORRELATION REMAIN OPEN.


### Module 12 — NsePipelineEngine replay dependency map (2026-12-10)
- Read-only source trace mapped direct `NsePipelineEngine` inputs: NSE calendar + dated Bhavcopy archive; security master and fundamental thresholds/metrics/free-source/override/cache/shareholding data; BSE map; official XBRL filings; Nifty benchmark; catalyst/news caches; and persisted signal log/status/session files.
- `buildScreenerRowForSymbol()` combines these sources into current rows, including fundamental freshness, filing history, selected-series technical/delivery/liquidity evidence, Nifty relative strength, cached catalyst/news metrics, and latest signal context.
- `ensureLoadedAsync()` also loads and may generate/persist signal sessions. Each replay variant must therefore use a separate writable clone of the same immutable input bundle; do not reuse one mutated directory between variants.
- The outer recommendation/pre-analysis/ranking call graph is not yet fully enumerated. This dependency map is limited to the NsePipelineEngine path; no full-universe stage counts or complete replay claim is made. Full replay and Google AI Studio runtime correlation remain OPEN.
- Detail: `audits/module-12-candidate-universe-replay-evidence-2026-12-10.md`.
- No production code, selection rules, thresholds, ranking, or market data changed.


### Module 12 — My Swing Radar call-path trace (2026-12-10)
- Verified current-main call path: `NsePipelineEngine.getSwingRadarSummary()` → `computeSwingRadarSummary()`. The caller explicitly supplies actual screener rows, fundamental profiles, histories, Nifty bars, catalyst events, cached news URLs, and the current NSE security-master map from the pipeline instance.
- Swing Radar applies the liquid-universe helper and strict `STRONG_PASS` fundamental gate; sector ranks depend on stock history, Nifty returns, and provider-sector labels. Cached catalyst/news evidence feeds event risk and positive-catalyst flags.
- If no explicit `macroDashboard` is supplied, the caller invokes live `getOpenMacroAndNewsDashboard()`; that path can fetch external macro/news data and reads `data/research/bot_yahoo_cache.json` for 200-DMA breadth. Deterministic replay must inject the same frozen macro-dashboard object into both variants and preserve all other supplied maps/inputs.
- This traces the My Swing Radar calculation path but does not constitute a completed full-universe replay. Full same-input replay and Google AI Studio runtime correlation remain OPEN. No production logic or scanner rules changed.
- Detail: `audits/module-12-candidate-universe-replay-evidence-2026-12-10.md`.


### My Swing Radar — Trade Plan Integrity (2026-12-10)
- Confirmed and fixed in PR #56: synthetic ATR/EMA fallbacks had been displayed as exact trade levels; position sizing forced a minimum one share even beyond risk/capital caps; U-Turn Target 2 could be mislabeled as 1:3 R:R.
- Fix: fail closed when required indicator evidence is missing; nullable plan + UI action guards; strict risk-budget/25%-capital quantity floors and exact regime scaling; dynamic Target 2 R:R in UI/chart/playbook.
- Regression tests added for missing ATR/EMA, risk/capital caps, regime scaling, and U-Turn Target 2 R:R.
- No stock-selection thresholds, tiers, fundamental gates, scoring, or ranking logic changed. Google AI Studio sync/runtime verification remains user-side after merge.
- Detail: `audits/my-swing-radar-trade-plan-integrity-2026-12-10.md`.
- PR #56 merged to `main` at `0d7d5bdc30251a17da5c580fd49fbf6b78dbd0bb`. Exact-head CI #1011 PASS (NSE Security Master, Typecheck, Lint, unit/regression tests, Build); focused Paper Trading #226 PASS; focused EMA21/RSI14 #448 PASS.


### Module 12 — recommendation-layer call graph and replay blockers (2026-12-10)
- Traced the actual route: `GET /api/bot/recommendations` in `server.ts` → `recommendStocksWithOpenAnalysis()` in `server/swingBotEngine.ts`.
- Deterministic pre-analysis pool: `nsePipeline.getAllScreenerRows()`, `getOverview()`, and `getSector1mReturnMap()`; filter requires `liquidityPass`, `fundamentalPassCount >= 4`, eligible fundamental freshness, and Delivery A/B. Pre-score then ranks by fundamental count/verification, T1/T2/T3 tier, U-Turn, 5D delivery average, RVOL, and top-three sector membership; only the top 20 proceed. These counts can only be replayed after the complete frozen pipeline inputs and top-sector inputs are fixed.
- Recommendation then calls `getOpenMacroAndNewsDashboard()` before scoring; this dashboard can fetch Yahoo macro series, NSE FII/DII and RSS feeds and uses a process-global 10-minute cache. For a deterministic comparison, capture/inject one identical dashboard result into both variants (or keep this layer outside the deterministic pre-score count).
- `analyzeStockWithV3Bot()` for the top-20 candidates fetches/uses Yahoo 3Y OHLCV (12-hour cache at `data/research/bot_yahoo_cache.json` with live network fallback), and for tiered candidates calls `getVerifiedFundamentals()`. That service reads its process-global disk/LRU cache and may fetch Screener.in plus NSE/BSE quote/filing sources, then writes the cache. These are live/external-data-dependent inputs and cannot be treated as same-input historical facts merely by cloning `NsePipelineEngine.rootDir`.
- `loadBulkDeals30D()` reads `data/research/bulk_block_deals_30d.json` directly under `process.cwd()`, not an injected root directory. This is an additional isolation blocker for any temporary-root replay of the full recommendation layer.
- Final returned picks additionally fetch live Yahoo quotes via `fetchLiveYahooQuote()`. This output stage must be reported separately from deterministic pre-score candidates.
- Important correction to the prior shorthand: no Gemini/Google GenAI invocation was found in the inspected `recommendStocksWithOpenAnalysis()` → `analyzeStockWithV3Bot()` path. The V3 analysis is rule/indicator logic using live/external data; do not label it as a Gemini-generated result without separate evidence.
- Therefore the deterministic pre-analysis candidate pool can be audited separately, but full recommendation picks, V3 analyses, and live quote fields are not reproducible from the Bhavcopy + pipeline cache bundle alone. No code refactor was made; the recommendation path is still not isolated for paired frozen-input replay. Full replay gate remains OPEN.


### My Swing Radar — unavailable-value display integrity audit (2026-12-10)
- Corrected UI-only misleading fallbacks: null daily change no longer appears as 0.00%; null promoter pledge no longer appears as 0%; missing ROCE/debt-equity no longer claims a bank/finance exemption; unavailable Brent/DXY/Nifty EMA20/USD-INR/VIX states no longer appear as normal, supportive, stable, manageable, or below-EMA20 conclusions; unavailable 1M/3M relative-strength values no longer receive positive green styling.
- Aligned the VIX normal/manageable label to the existing UI branch (>20 is high-risk; otherwise ≤20). No risk thresholds or engine formulas changed.
- Files: `src/components/SwingRadarView.tsx`, `src/utils/swingRadarLocalization.ts`, and `audits/my-swing-radar-unavailable-value-display-2026-12-10.md`.
- Source mapping confirmed absent fundamental fields are null in `server/swingRadarEngine.ts`; UI item contracts explicitly permit nulls. No selection/scoring/sizing changes.
- PR #60 merged to `main` at `001657058f47ad782e6bfdbd6719795ecb80d5bc`; exact-head focused audit and full CI PASS. Main push CI #48599264241 PASS. AI Studio sync/runtime check is user-side.


### Google AI Studio API runtime entrypoint audit (2026-12-10)
- Confirmed frontend calls same-origin `GET /api/swing-radar`; `server.ts` registers that JSON route and a JSON `/api/*` not-found handler before production static serving and SPA fallback. If this Express entrypoint handles the request, an HTML 200 response should not occur.
- Found a production packaging defect: `package.json` uses `tsx server.ts` as the production `start` command, but `tsx` was listed only in `devDependencies`. A production-only install can omit the executable needed to start the Express API server. Moved `tsx` into runtime `dependencies` and synchronized `bun.lock`.
- Added a CI production-only install check that verifies the `tsx` executable is present. No API payload schema, scanner formula, selection rule, threshold, ranking, or strategy changed.
- The reported HTTP 200 HTML response proves the live request did not reach the expected JSON handler; repository inspection alone cannot confirm the deployed AI Studio container's active startup command. After merge, redeploy/restart from AI Studio and verify `/api/health` returns JSON before testing Swing Radar. If it still returns HTML, capture the response body/title and deployment logs; investigate AI Studio runtime routing rather than altering scanner logic.
- Detail: `audits/aistudio-api-runtime-entrypoint-2026-12-10.md`.

Status: PRODUCTION API SERVER RUNNER PACKAGING FIX ON PR; EXACT-HEAD CI AND AI STUDIO RUNTIME VERIFICATION PENDING.


### Stock Detail — ATR / EMA display integrity (2026-12-11)

- PR #62 merged to `main` at squash merge commit `c60712b2ca8e6dccd53d4655328a1454ae6db52c`; merged PR state verified closed/merged.
- Exact-head PR checks for `260008b4c5d8080bdf1d20b1ee0d3dd4bb645018` all completed SUCCESS: focused indicator tests, independent build, and full verify.
- Stock Detail ATR display now uses the same Wilder ATR(14) method as the scanner rather than a rolling arithmetic average; it requires 15 valid OHLC sessions, seeds with the 14-TR SMA, then applies Wilder smoothing. Invalid OHLC or missing previous close remains unavailable.
- EMA21 Distance with missing EMA now displays a neutral unavailable state instead of treating null as zero/green.
- Regression coverage includes warm-up, seed, Wilder recurrence, malformed OHLC, missing previous close, and invalid period. The smoothing test fixture was corrected to make its intended true range equal 6; production ATR formula was not changed.
- Files: `src/utils/wilderAtr.ts`, `src/utils/wilderAtr.test.ts`, `src/components/StockDetailView.tsx`, `audits/stock-detail-atr-and-ema-display-2026-12-11.md`.
- No scanner selection logic, scoring, setup thresholds, entry/stop/target rules, backend indicator calculation, or position sizing changed.
- Post-merge main CI for merge commit `c60712b2ca8e6dccd53d4655328a1454ae6db52c` was queued at the time this entry was written; do not mark main-branch CI green until it completes successfully.
- Google AI Studio sync and Stock Detail visual runtime confirmation remain user-side and NOT DONE.

Status: PR #62 MERGED; EXACT-HEAD PR CI GREEN; POST-MERGE MAIN CI QUEUED; AI STUDIO RUNTIME CHECK OPEN.


### Module 12 follow-up — startup archive hydration freshness (2026-12-11)
- Finding: startup previously skipped GitHub archive reconciliation when the local delivery directory contained 200+ CSV filenames. Filename count alone does not establish that files are current or valid; a recreated/stale cache could therefore miss newer durable archive sessions.
- Fix merged in PR #63 at `9007f0a28b6f4912d1d93db0d21f16d9d8fc85e1` (source head `6d7e69cc4bcd0b1bdba14589bac3820cff3b9611`). Startup now always calls the existing GitHub archive reader before pipeline warmup; reader validation and missing/invalid-file reconciliation remain authoritative.
- Exact-head checks all completed SUCCESS: `verify`, `focused-dashboard-refresh-tests`, `focused-indicator-tests`, and both `independent-build` jobs. No scanner formulas, thresholds, scoring, ranking, selection rules, or UI features changed.
- This closes the code-level startup freshness gap only. Live Google AI Studio runtime, actual Reload response, GitHub workflow_dispatch completion, durable archive commit, and full same-input numerical replay remain OPEN. Do not mark Module 12 complete or request AI Studio sync until those runtime gates are independently established.

### Module 12 follow-up — second startup archive reconciliation path (2026-12-11)
- Follow-up inspection found a second startup path in `startServer()` that still skipped GitHub Bhavcopy archive reconciliation when the local delivery directory contained 200+ CSV filenames. This was separate from the API-app warmup path fixed in PR #63.
- Removed the filename-count gate. `startServer()` now always calls the existing `syncGitHubBhavcopyArchiveToLocal({ rootDir })` before `nsePipeline.ensureLoadedAsync()`, so both startup paths reconcile the durable archive before loading the scanner dataset.
- PR #64 merged to `main` at `fc4fe32b8fe771afa759fd055ab8d4edf8b67982`; source head `5e8a6e6b5f81b7d79afc1e7dbef86110cda75389`.
- Exact-head checks all completed SUCCESS: full CI `48698210448`, focused indicator audit `48698210455` (both jobs), and dashboard refresh audit `48698210470` (both jobs).
- Only `server.ts` startup reconciliation changed. No scanner formulas, thresholds, scoring, ranking, selection rules, position sizing, or UI features changed. No archive data files were modified.
- Post-merge main CI run `48698535613` was queued when this note was added; do not call main CI green until it completes.
- Live Google AI Studio runtime, actual reload response, workflow_dispatch/archive persistence, and full same-input numerical replay remain OPEN. Module 12 remains IN PROGRESS.

Status: PR #64 MERGED; EXACT-HEAD CI AND FOCUSED CHECKS GREEN; POST-MERGE MAIN CI QUEUED; RUNTIME AND FULL REPLAY GATES OPEN.

### Module 12 — scheduled Bhavcopy archive retention validation (2026-12-11)

- Scheduled GitHub archive workflow run **48731211705** completed SUCCESS, including download/validation and persistence steps.
- Workflow log reported latest validated EOD **2026-12-10**, 221 valid files before retention, zero invalid files, recent continuity COMPLETE, and no recent missing sessions. 11-Dec was unavailable as expected before its post-market publication window.
- Retention succeeded with **220 consecutive validated sessions from 2026-01-20 through 2026-12-10**; the workflow removed the oldest 19-Jan file and persisted this in commit `433639c9e8038916efed59db1cba64b7ea88e591`.
- Independent main tree count confirms 220 canonical Bhavcopy CSVs, aggregate 82,989,222 bytes, each under 50 MiB.
- Evidence note: `audits/module-12-candidate-universe-replay-evidence-2026-12-10.md`.
- This closes the archive retention verification slice for this scheduled run only. Full frozen SHA-256 manifest/recommendation replay and Google AI Studio live runtime confirmation remain OPEN. No scanner formulas or selection behavior changed.

Status: SCHEDULED ARCHIVE RUN PASS; 220-SESSION RETENTION VERIFIED; MODULE 12 FULL REPLAY AND AI STUDIO RUNTIME GATES OPEN.


### Module 12 — frozen recommendation replay contract CI verification (2026-12-11)
- Contract document committed to `main`: `audits/module-12-frozen-recommendation-replay-contract-2026-12-11.md` (commit `c507d4c659e1e6f2ca8cd9a1b75c93e7201c5e30`).
- Full CI run `48736290750` completed SUCCESS: NSE Security Master snapshot validation, typecheck, lint, unit/regression tests, application build, and production server runner verification all passed.
- This is documentation/acceptance-criteria only. No production code, market data, scanner formula, thresholds, ranking, stock selection, or UI changed.
- Full frozen-input paired replay remains NOT RUN. Replay gate remains OPEN because process-global/cwd dependencies need actual isolated capture, network guard, SHA-256 manifests, and reproducible stage outputs. Google AI Studio live runtime confirmation also remains OPEN.

Status: REPLAY CONTRACT COMMITTED; CI PASS; FULL REPLAY AND AI STUDIO RUNTIME GATES OPEN.


### Module 12 — recommendation replay source-isolation blocker confirmed (2026-12-11)
- Read current `main` source: `server/swingBotEngine.ts` imports the module singleton `nsePipeline`; `loadBulkDeals30D()` and `hasRecentPromoterBuyingInCatalystCache()` read files under `process.cwd()` directly; `server/nsePipeline.ts` exports a default singleton instance.
- This confirms that merely cloning `NsePipelineEngine.rootDir` cannot isolate recommendation replay inputs. A valid offline replay needs an explicit dependency boundary or separate process binding, frozen external/cache fixtures, and a network-call guard.
- Evidence appended to `audits/module-12-frozen-recommendation-replay-contract-2026-12-11.md` at commit `4b13c8ec7fddc53963f3a0bad2b3bce82fc73e7a`.
- No implementation/refactor is made under the current audit-only constraint; no formulas, thresholds, ranking, selection logic, UI, or data changed. Full replay remains NOT RUN; gate OPEN.


### Module 12 — recommendation replay test-fixture coverage review (2026-12-11)
- Reviewed `server/recommendedStocksCounts.test.ts`, `server/swingRadarEngine.test.ts`, `server/services/indianStockDataService.test.ts`, `tests/nsePipeline.test.ts`, `server/dataStoragePersistence.test.ts`, and `server/catalystBulkBlock.test.ts` for existing test coverage relevant to deterministic replay.
- Confirmed component-level synthetic tests, selected provider mocks, direct pipeline fixtures, storage persistence/recovery tests, and deal parser/dedup tests exist. They do not provide a complete end-to-end `recommendStocksWithOpenAnalysis` paired replay from two clean captured roots, stage-by-stage symbol membership comparison, or a process-wide outbound-network guard.
- `.github/workflows/ci.yml` has the regular validate-security-master/typecheck/lint/unit-regression/build/production-runner pipeline; no dedicated replay/network-guard job is declared.
- Evidence appended to `audits/module-12-frozen-recommendation-replay-contract-2026-12-11.md`, commit `802dbf0bd259e288c64016d684c3c4feb5949a03`.
- This is a coverage gap record, not a claim that CI failed or that replay ran. No production behavior, scanner rules, formulas, thresholds, ranking, selection, UI, or data changed.

Status: TEST COVERAGE REVIEW RECORDED; FULL REPLAY NOT RUN; MODULE 12 GATE OPEN.


### Module 12 — frozen-input inventory and macro dashboard replay injection (2026-12-11)
- Inventory check found the expected tracked source families on `main`: Bhavcopy delivery CSVs; fundamental metrics/thresholds; NSE security master/calendar; Screener/Yahoo/BSE/bulk-block/catalyst/news/Indian-fundamental/live-override/Nifty research caches; signal-history sessions; and the official XBRL filing-index CSV. Tracked presence is not proof of a consistent capture or freshness; SHA-256 manifest and as-of validation remain mandatory.
- New blocker: `getOpenMacroAndNewsDashboard()` accepts no frozen dashboard/provider injection argument. On a cold cache it directly starts Yahoo macro, NSE FII/DII and RSS requests, while relying on module-global dashboard/in-flight promises. Thus the contract's frozen-dashboard injection cannot be done through the current public function signature; it needs a test-only seam or a separately captured process boundary plus global-state reset and outbound-network guard.
- Evidence added to `audits/module-12-frozen-recommendation-replay-contract-2026-12-11.md`, commit `193bdda90af75a65fa10fa8f03b72032168e210f`.
- Audit-only record; no production code, scanner logic, formulas, thresholds, ranking, selection, UI, or market data changed. Full replay remains NOT RUN; Module 12 gate OPEN.


### Module 12 — Yahoo/fundamental cache and cwd isolation audit (2026-12-11)
- Inspected current `main` implementations in `server/swingBotEngine.ts`, `server/services/fundamentalService.ts`, `server/indianFundamentals.ts`, and `server/openMacroNewsEngine.ts`.
- Confirmed Yahoo 3Y OHLCV uses a module-global memory cache and fixed `process.cwd()/data/research/bot_yahoo_cache.json` disk path; cache misses/expiry invoke live Yahoo requests and persist results.
- Confirmed fundamental service uses module-global LRU, in-flight and failure-cooldown maps/metrics; it calls Screener and NSE/BSE providers, and its default cache load/save path is process-cwd. The optional `rootDir` argument on `loadIndianFundamentalsCache` is not passed by `getVerifiedFundamentals`; Screener shareholding and BSE scrip-map helpers also use process-cwd. No service-global reset/injection API was found in the inspected source.
- Nifty cache helper supports rootDir, but macro dashboard/in-flight and fallback bar state remains module-global and the dashboard fetch path uses live providers.
- Consequence: separate pipeline roots alone cannot guarantee byte-identical replay inputs; shared globals, cwd files, live fallback and cache writes can contaminate paired runs. Requires an explicit frozen-provider/root boundary or isolated process harness plus a strict outbound-network guard. No production fix made under audit-only/no-new-feature instruction.
- Evidence appended to `audits/module-12-frozen-recommendation-replay-contract-2026-12-11.md`.
- No scanner formulas, thresholds, scoring, ranking, selection rules, UI, or market data changed. Full replay remains NOT RUN; Module 12 gate OPEN.


### Module 12 — consolidated four-gate checkpoint (2026-12-11)
- Rechecked current `main`, the candidate-universe replay evidence, recommendation replay contract, reload route, archive dispatcher/workflow, and the Yahoo/fundamental/macro service paths. This checkpoint consolidates the four outstanding gates; it does not restart completed Module 1–11 audits.
- Gate 1 — Full candidate-universe paired replay: OPEN. The two exact core-tier `TIER_3_RVOL_WATCH -> NONE` removals were explicitly ACCEPTED by the user on 2026-12-10. That limited 2,616-symbol core-tier replay is not a complete delivery/fundamental/sector/ranking/final-shortlist replay. The saved 347 signal rows and .bak snapshots do not constitute a complete same-input before/after baseline; current and baseline data trees differ. No full-universe counts/deltas are claimed.
- Gate 2 — Frozen-input isolation and offline replay: OPEN. Source confirms the recommendation path retains singleton `nsePipeline`, cwd-based bulk-deal/catalyst files, module-global Yahoo cache + live fallback, module-global fundamental LRU/in-flight/cooldown state + live Screener/NSE/BSE providers, and module-global/live macro dashboard state. The current macro dashboard API has no frozen-provider injection parameter. A separate clean-process harness, immutable SHA-256 input bundle, captured provider fixtures and process-wide network guard are still required. No production code was changed.
- Gate 3 — Reload-to-GitHub archive dispatch/persistence: CODE PATH VERIFIED, LIVE EVENT OPEN. `POST /api/scanner/reload-all` is admin-auth protected, awaits pipeline reload and forced bulk/block sync, then returns `archivePersistence`. Dispatcher reports `TRIGGERED` only on GitHub API HTTP 204 (queue accepted), not workflow completion. The workflow checks out `main`, validates recent continuity/220-session retention and commits only `data/cache/delivery/`. No correlated app-triggered workflow_dispatch run + resulting bot archive commit was evidenced in this checkpoint.
- Gate 4 — Deployed runtime / AI Studio confirmation: OPEN. Repository inspection and CI cannot establish the deployed source SHA, hidden secret configuration, actual auth unlock, HTTP response, or visible post-reload UI values. Connected browser capability in this session is read-only; do not claim runtime PASS or ask the user to sync yet.
- CI status for the latest audit-footprint commits: evidence commit `0e64cba33403efe54ad32c6bfcd47fdf8059ac42` run `48749806771` completed SUCCESS; ledger commit `3c04ecebaa2873d9a1c61fb21dd35c587381796f` run `48749814741` SUCCESS; preceding evidence/ledger runs `48749178015` and `48749211934` SUCCESS. These are documentation-only CI results and do not close any live/replay gate.
- GitHub open-PR search returned no open PRs at this checkpoint. No production source, Bhavcopy archive, scanner formula, threshold, scoring, ranking, selection rule, or UI was changed.

**Consolidated status: Module 12 IN PROGRESS. Four gates remain open (candidate replay, offline isolation, live archive dispatch/persistence, deployed AI Studio runtime). The two limited core-tier T3 removals remain ACCEPTED.**


### Module 12 — Full Scanner Reload notice UI consistency fix (2026-12-11)
- Found a real UI integrity defect in `src/App.tsx`: `handleReloadFullScanner()` set the notice tone to green solely when `archivePersistence.status === 'TRIGGERED'`. It bypassed the already-existing `buildScannerReloadNotice()` validator, which also requires `reloaded === true`, complete Bhavcopy continuity, no historical unavailable dates, and no unmet 200-session backfill. Thus a partial/incomplete data reload could appear green if the archive dispatch alone queued successfully.
- Fixed by typing the response as `ScannerReloadNoticePayload` and routing the Full Reload result through the shared `buildScannerReloadNotice(json)` helper. HTML/non-JSON and non-2xx responses continue to fail through `parseJsonResponseSafe` into the explicit error notice.
- Existing `scannerReloadNotice.test.ts` covers archive-triggered success, unpublished current EOD, historical unavailable dates, incomplete/missing health, unmet backfill, unconfirmed reload, and failed/unconfigured archive dispatch. No thresholds, scanner formulas, stock selection, scoring, ranking, strategy, or features changed.
- Commit: `2ddb7538272b6dd988bdf1f154d3f22864f91701`. Exact-head Full CI run `48751043999` was queued/in progress at checkpoint; do not mark this fix verified until it completes SUCCESS.
- This closes the source-level mismatch in the Full Reload notice handler only. App-triggered workflow dispatch, actual deployed runtime and complete frozen replay remain open.

### Module 12 — scheduled archive workflow execution evidence refinement (2026-12-11)
- Re-read scheduled workflow run `48731211705` job logs and job steps. Event is `schedule`, conclusion SUCCESS. Validation log reports latest validated/expected EOD `2026-12-10`, 221 valid files before retention, zero invalid files and no recent missing sessions. Retention reports `pruned: true`, 220 consecutive validated sessions `2026-01-20` through `2026-12-10`, deleting only `sec_bhavdata_full_19012026.csv`.
- Persistence step committed that deletion as bot-authored commit `433639c9e8038916efed59db1cba64b7ea88e591` (1 file changed, 3,116 deletions). This proves scheduled archive workflow + retention + durable commit; it does NOT prove the app-triggered `workflow_dispatch` from Full Scanner Reload. Keep that runtime correlation gate open.


### Module 12 — tracked replay-input inventory verification (2026-12-11)
- Re-enumerated the current `main` GitHub Contents API directories (read-only): `data/cache/delivery` contains 220 dated NSE Bhavcopy CSV files plus the delivery streak-state CSV; `data/inputs` contains the 4.8 MB fundamental metrics CSV, fundamental thresholds, NSE security master and trading calendar; `outputs/v8_official_financial_results_filings.csv` is present (8.5 MB); `data/research` contains the tracked screener/Yahoo/BSE/bulk-block/catalyst/news/fundamental/override/Nifty/T1-T2 cache files; `data/signal_history/sessions` contains 232 dated JSON sessions plus their 232 `.bak` companions.
- This confirms the repository currently tracks the major core replay input families and XBRL filing index; it corrects any implication that the XBRL file is absent. Presence and Git blob IDs do not establish point-in-time correctness or SHA-256 equality. No SHA-256 manifest, paired writable clones, process-global reset, or outbound-network guard has been generated/executed. The fundamental and research caches may still be mutable/current rather than a historically frozen provider snapshot.
- Candidate replay gate remains OPEN: current data inventory does not repair the missing same-input historical baseline or isolate live recommendation-specific services. No candidate totals/deltas inferred from file counts.
- No production code, scanner formulas, thresholds, ranking, selection, UI, or market data changed.


### Module 12 — Full Scanner Reload notice fix exact-head CI PASS (2026-12-11)
- Rechecked Full CI run `48751043999` on exact production-code commit `2ddb7538272b6dd988bdf1f154d3f22864f91701`: completed SUCCESS. The single `verify` job passed official NSE security-master snapshot validation, Typecheck, Lint, all unit/regression tests, application Build, and production-server-runner verification.
- Re-read the `POST /api/scanner/reload-all` response construction and shared notice helper. The route returns the reload confirmation, unavailable/repaired dates, backfill result, current Bhavcopy health and archive dispatch result consumed by the UI helper. Existing helper tests exercise complete success, unpublished current EOD, historical missing dates, incomplete/missing health, unmet 200-session backfill, missing reload confirmation and failed archive dispatch.
- Result: source-level Full Reload notice consistency fix is CI-verified. This does not prove deployed Google AI Studio behavior or an app-triggered GitHub workflow_dispatch completion/persistence correlation. Those runtime gates remain OPEN; full same-input candidate replay and offline isolation remain OPEN.
- No scanner formulas, thresholds, ranking, stock selection, strategy, or feature behavior changed.


### Module 12 — Reload UI archive-queue and missing-backfill false-green correction (2026-12-11)
- Follow-up audit of `src/utils/scannerReloadNotice.ts`, its tests, and `server/githubBhavcopyArchive.ts` found two false-green paths.
- The server dispatcher returns `TRIGGERED` only after GitHub Actions dispatch API HTTP 204 and explicitly says the archive sync is **queued**; it does not wait for workflow completion or a durable archive commit. The UI helper previously treated `TRIGGERED` as sufficient for green success. It now keeps the notice in warning state because the current response contract contains no completed/persisted status.
- The helper previously treated only `backfillMeetsMinSessions === false` as incomplete. A missing or null value could pass the success gate. It now requires the value to be exactly `true`; false and unknown states produce distinct warning text.
- Added regression coverage for queued-but-not-persisted dispatch and missing backfill confirmation; updated the expected-unpublished EOD test to confirm it is not misreported as a missing Bhavcopy date, while archive persistence remains unconfirmed.
- Source commits: `5946b30e90d6037746f60aa307a2f9d216d03dc6` (backfill/archive gate + tests), `8063f5abd95d958e77b2214aab18e1992c6d2565` (regression tests), `af1a981a2eb98092f7bfc16da6618ba53e1bc198` (cleanup).
- Exact-head Full CI run `48752425918` is IN_PROGRESS at checkpoint; do not mark verified until SUCCESS.
- No scanner formula, threshold, score, ranking, candidate selection, entry/stop/target, sizing, or feature behavior changed. This is a truthful UI status correction only.
- Full live workflow-dispatch correlation, frozen candidate replay, offline isolation, and Google AI Studio runtime remain OPEN. Module 12 remains IN_PROGRESS.


### Module 12 — Preserve already-satisfied backfill evidence on Full Reload (2026-12-11)
- Reviewing `POST /api/scanner/reload-all` after making the UI fail closed revealed a related API contract issue: when the pre-audit already had >=200 validated sessions with zero missing and zero invalid files, the route skipped backfill but left `backfillMeetsMinSessions` as null.
- Since the UI now correctly requires an explicit true value, that legitimate already-complete archive would be shown as an unverified backfill warning. Fixed the route to derive the flag from the pre-audit only when all three conditions are true; if a backfill is actually run, its returned result still overwrites the flag.
- This does not alter download/reload/selection logic; it reports the existing verified state accurately.
- Commit: `500b0f04f43355fb57af9d3c81a1aa85574d70a1`. CI pending at checkpoint.
- The UI intentionally remains warning after dispatch HTTP 204 because archive persistence is only queued, not completed. Module 12 remains IN_PROGRESS.


### Module 12 — Frozen replay isolation boundary inspection (2026-12-11)
- Inspected current `NsePipelineEngine` construction and replay dependencies. The engine accepts `rootDir` and most core archive reads are rooted through `getRootDir()`; this is useful but insufficient to claim an isolated replay.
- `server/swingBotEngine.ts` imports the process-wide `nsePipeline` singleton and uses it inside candidate recommendation/ranking and per-stock analysis paths for screener rows, overview, sector returns, symbol history, stock detail, XBRL filings, and trading dates.
- The same swing engine reads bulk/block-deal and catalyst JSON from fixed `process.cwd()/data/research` paths and maintains module-global Yahoo OHLCV cache state with live Yahoo fallback. Other fundamental and macro/news services also have module-global caches and live fetch paths, as previously noted.
- Conclusion: a second `NsePipelineEngine({rootDir: frozenRoot})` by itself cannot make recommendation replay deterministic or offline. Do not report frozen replay PASS or start a partial replay against mixed live/cwd inputs.
- No production code changed in this inspection; no scanner rules/formulas altered. Module 12 remains IN_PROGRESS with frozen-provider/offline harness gate OPEN.


### Module 12 — Archive workflow correlation and CI wait review (2026-12-11)
- Inspected `.github/workflows/bhavcopy-archive.yml`: it supports scheduled and manual `workflow_dispatch` triggers, checks out `main`, downloads/validates the archive, and commits/pushes validated CSVs. It does not publish a workflow-run identifier or a machine-readable completion result back to the initiating `/api/scanner/reload-all` request.
- Therefore an app-side GitHub API HTTP 204 can confirm only that dispatch was accepted/queued. It cannot be joined to a particular completed run or its persisted commit from the current response contract. The fail-closed UI behavior is correct; scheduled workflow success remains independent evidence, not proof of app-triggered dispatch completion.
- Workflow change deliberately deferred: adding a completion callback/dispatch correlation would alter operational behavior and needs a separate design decision. No such change is required to keep the UI honest.
- CI status rechecked: runs `48752425918`, `48752732332`, and ledger run `48752760886` still have Security Master, Typecheck, and Lint PASS; unit/regression tests remain IN_PROGRESS, with Build and production-runner checks pending. No final CI PASS is claimed.
- Workflow job-log retrieval returned a missing-blob error, so no test failure or success can be inferred from logs. No scanner logic, thresholds, formulas, ranking, or stock-selection behavior changed.
- Module 12 remains IN_PROGRESS; archive runtime correlation, frozen replay isolation, and deployed/AI Studio runtime confirmation remain OPEN.


### Module 12 — Recommendation replay test-surface audit (2026-12-11)
- Reviewed the configured test command (`tsx --test server/*.test.ts server/services/*.test.ts src/utils/*.test.ts tests/*.test.ts`) and enumerated the current `server/*.test.ts` files.
- Existing targeted tests cover adjacent pieces: `recommendedStocksCounts.test.ts` imports only the pure `summarizeRecommendedStocksCounts` helper from `swingBotEngine.ts`; `catalystBulkBlock.test.ts` covers deal parsing/scoring guardrails; `swingRadarEngine.test.ts` exercises the separate Swing Radar engine; `backtester.test.ts` exercises backtest/pipeline logic.
- No dedicated `swingBotEngine.test.ts` file exists in the server test directory. In the reviewed tests, there is no end-to-end test that runs `recommendStocksWithOpenAnalysis()` against a frozen complete candidate/provider bundle and asserts candidate counts, tier decisions, ranking, and final picks. This is a test-coverage gap, not evidence that current production outputs are wrong.
- Safe next replay design boundary: preserve existing recommendation functions/rules, but provide a per-run dependency context (pipeline instance + read-only deal/catalyst/fundamental/macro/Yahoo providers + cache namespace) and enforce no outbound network in the replay process. Capture one immutable input manifest with SHA-256 hashes before replay; use identical bundle and code SHA for paired runs. This is architecture/audit guidance only; no implementation started.
- No production logic, scanner thresholds, formulas, scoring, ranking, selection, or UI changed. Module 12 remains IN_PROGRESS; full paired replay and offline isolation remain OPEN.


### Module 12 — Historical signal snapshot outcome-field audit (2026-12-11)
- Inspected committed historical signal-session JSON directly, not only the file inventory. The 2026-11-03 session contains 521 unique symbols, 2026-11-04 contains 555, 2026-12-01 contains 547, 2026-12-09 contains 346, and 2026-12-10 contains 316. In every sampled date, every persisted row has `evalStatus: PENDING`, `evalSessionsAfter: 0`, and null 5D return/MFE/MAE fields, including sessions with many later Bhavcopy dates available in the repository.
- The 2026-12-10 primary and `.bak` files both contain 316 unique rows and all are PENDING; they differ only in update timestamp and small serialized content, not in candidate coverage. Thus the .bak copy is not an evaluated before/after outcome baseline.
- Reviewed `NsePipelineEngine` evaluation path: `ensureLoadedAsync()` loads Bhavcopy history, loads raw signals, then calls `evaluateSignalOutcomesAsync()`; that routine computes 5D/10D/20D outcome fields in memory. The reviewed outcome evaluator does not persist those computed outcomes back into the historical signal-session JSON. Therefore on-disk `evalStatus` placeholders are not evidence of the live in-memory evaluation result, and cannot be used as a numerical historical outcome baseline without a controlled evaluation export.
- The T1/T2 snapshot file is a separate dataset: 27 dates from 2026-11-03 through 2026-12-10, with daily counts varying from 7 to 110; latest 2026-12-10 contains only 14 unique symbols. It cannot be treated as the same candidate universe as the 316-row signal session or as a complete paired replay baseline.
- This clarifies the missing baseline: the repository has substantial historical input rows and daily tier snapshots, but the committed files do not provide a persisted, same-universe, evaluated-outcome baseline. Do not infer win rates or candidate changes from these placeholder fields.
- No production source/data, scanner rules, formulas, thresholds, ranking, selection, or UI changed. Module 12 remains IN_PROGRESS; full paired replay and offline isolation remain OPEN.
- CI recheck: run `48752425918` completed SUCCESS (including tests/build/production-runner). Runs `48752732332` and `48752760886` remain IN_PROGRESS at the time of this audit.


### Module 12 — Correction: signal outcome evaluation test coverage and API export ceiling (2026-12-11)
- Correction to the immediately preceding replay-test-surface note: a dedicated `server/signalEvaluation.test.ts` DOES exist and was overlooked during the earlier directory listing. It constructs an isolated temporary `NsePipelineEngine({rootDir})) fixture and exercises `querySignals()`, verifying exact 5D/10D/20D Return/MFE/MAE windows, no look-ahead leakage, pending vs matured counts, WATCH/SKIP separation, and exclusion of BE/BZ bars. The earlier statement that there was no dedicated signal evaluation test was incorrect; the prior note is superseded by this correction.
- This test proves the fixed-horizon evaluator works on a controlled synthetic fixture. It does not provide a complete frozen production-universe paired replay or persist evaluated outcomes as a historical snapshot.
- Inspected `GET /api/signals`: it calls `nsePipeline.querySignals()` and returns computed in-memory `rows` plus a global `summary`. The query applies filters and has a hard maximum of 300 rows; there is no offset/cursor pagination in this route. It is a possible runtime inspection surface, but cannot export the entire 232-session historical signal universe in one response and does not create a durable, hashed replay baseline.
- `querySignals()` calls `ensureLoaded()`, so the response is generated after the pipeline loads its current data and runs the outcome evaluator. It still depends on the runtime's actual deployed data tree and is not a substitute for frozen-provider/offline replay isolation.
- No source or production data changes made. Scanner rules/formulas/thresholds/selection/UI remain untouched. Module 12 remains IN_PROGRESS; full candidate-universe paired replay, deterministic offline inputs, app-triggered archive persistence correlation, and deployed/AI Studio runtime proof remain OPEN.


### Module 12 — Signal History UI scope and desktop/mobile parity (2026-12-11)
- Traced `SignalsView.tsx` to `GET /api/signals` and confirmed the top WATCH/SKIP horizon summary is intentionally sourced from the engine-wide `signalSummaryStats`, while the table rows and `total` are filtered by date, symbol query, setup, and delivery. Before correction, the UI did not disclose this scope difference, so a filtered table could be read as if its summary represented only the filtered rows.
- UI-only correction: explicitly label the panel as an all-history summary unaffected by table filters. No summary calculation or scanner logic changed.
- The table fetch requests 120 rows; API `total` is the count matching the active filters, not the number rendered. UI-only correction now states "Showing N of M filtered entries" instead of displaying M as though all M rows were present.
- Desktop Signal History normalized delivery labels through `formatDeliveryCategoryLabel()`, but mobile cards displayed raw internal enum values (for example `A_AND_B`). Aligned mobile display to the same already-computed formatted label. This is presentation-only; filter/category semantics unchanged.
- Source changed only in `src/components/SignalsView.tsx`; no API, data, strategy, formula, threshold, or candidate-selection changes.
- UI commits: `7d8e5c9` (summary scope + visible row count) and `fbd2a07` (mobile delivery label parity). CI for the later commit is pending; earlier ledger/evaluation correction run `48753810682` was still running tests at last inspection.
- Module 12 remains IN_PROGRESS; full same-input candidate-universe replay, frozen/offline provider isolation, app-triggered archive dispatch-to-persistence correlation, and deployed/Google AI Studio runtime verification remain OPEN.


### Module 12 — Async signal outcome evaluation parity coverage (2026-12-11)
- Reviewed both evaluator call paths: synchronous `ensureLoaded()` invokes `evaluateSignalOutcomes()`; production asynchronous warmup/reload invokes `evaluateSignalOutcomesAsync()`. They maintain separate implementations of the same fixed 5D/10D/20D and WATCH/SKIP accounting.
- Existing `server/signalEvaluation.test.ts` exercised the synchronous query path only. Added a fixture-backed test that explicitly awaits `ensureLoadedAsync()` and asserts WATCH/SKIP/WAIT totals, matured/pending counts, cohort win rates, exact 5D outcome, and pending nulls. This closes a meaningful test gap for the async evaluator path without changing production logic.
- Commit: `ff2992e`. CI pending at audit update time.
- Existing UI-only Signal History corrections remain in `SignalsView.tsx`; no scanner rules, scoring, thresholds, ranking, selection, or data changed.
- Module 12 remains IN_PROGRESS; full same-input universe replay, frozen/offline provider isolation, app-triggered archive persistence correlation, and deployed/Google AI Studio runtime verification remain OPEN.


### Module 12 — SKIP rejection breakdown cohort integrity (2026-12-11)
- Found a genuine summary correctness defect: `rejectionBreakdown` was incremented from every signal's `skipReasons`, including `WAIT_FOR_DATA` and any non-SKIP rows, while the UI explicitly labels the panel "Why Signals Were Marked SKIP". This could overstate SKIP gate rejection counts.
- Corrected both synchronous and asynchronous signal outcome evaluators to count rejection reasons only when `watchlistStatus === 'SKIP'`. WATCH/SKIP classification, outcomes, scoring, selection, and scanner rules are unchanged.
- Added fixture-backed regression assertion deriving expected reason counts directly from SKIP rows and verifying WAIT_FOR_DATA reasons are absent.
- Commits: `0f408d5` (both evaluator paths) and `6ed995c` (regression test). CI pending.
- Module 12 remains IN_PROGRESS; full same-input candidate-universe replay, frozen/offline provider isolation, app-triggered archive persistence correlation, and deployed/Google AI Studio runtime verification remain OPEN.


- UI scope clarification: the rejection panel now explicitly says its SKIP counts are all-history and unaffected by table filters, matching the WATCH/SKIP outcome summary. Commit: `7762b2e`.


### Module 12 — Signal History API filtered totals and summary isolation (2026-12-11)
- Confirmed `querySignals()` applies symbol/date/setup/delivery filters before computing `total`, and slices the returned rows separately (API cap 300; UI requests 120). The all-history WATCH/SKIP/WAIT summary remains unfiltered by design and is now labelled as such in the UI.
- Added fixture-backed regression coverage proving a filtered one-row result reports `total=1` while retaining the independent all-history summary totals (7 overall; 4 WATCH, 2 SKIP, 1 WAIT_FOR_DATA).
- Test-only commit: `8ea666e`. No selection rules, ranking, scoring, formulas, or production data changed.
- Module 12 remains IN_PROGRESS pending CI and the larger replay/runtime/persistence gates already recorded above.

- Extended the async warmup-path fixture to independently assert the same SKIP-only rejection reason counts, guarding both evaluator implementations. Test commit: `6672b3b`.


### Module 12 — Historical signal-session coverage and backup parity sample (2026-12-11)
- Enumerated the complete `main` Git tree for `data/signal_history/sessions/`: 464 JSON blobs comprising 232 primary dated sessions and 232 matching `.bak` files, covering 2026-01-01 through 2026-12-10. No primary date is missing its `.bak`, and no `.bak` exists without a primary.
- The primary and backup files have different byte sizes on 76 of 232 dates. Compared full parsed rows for three representative sessions: 2026-02-03 had 642 symbols in each file with 70 same-symbol rows differing; 2026-11-03 had 521 in each with no row differences; 2026-12-10 had 316 in each with 5 same-symbol rows differing. All three samples had identical symbol membership between primary and backup. These samples establish that `.bak` is not reliably a byte-identical or immutable before/after evaluation baseline; they do not establish parity for every date.
- Every row in the three sampled primary and backup files remains `evalStatus: PENDING`, `evalSessionsAfter: 0`, and null legacy 5D return/MFE/MAE values. Therefore the persisted session snapshots and `.bak` files do not supply numerical evaluated-outcome baselines. Existing in-memory evaluation still needs a controlled, frozen-input export before same-universe replay comparisons.
- The tracked Bhavcopy archive inventory remains 220 validated session files from 2026-01-20 through 2026-12-10 as separately recorded above; signal snapshots dated before 2026-01-20 do not have matching retained Bhavcopy coverage in that archive.
- Latest relevant CI recheck: runs `48755138632`, `48755166890`, `48755227871`, and `48755250291` all completed SUCCESS, including Security Master validation, Typecheck, Lint, unit/regression tests, Build, and production runner verification. Open PR count is 0.
- This was a read-only data inventory/audit-ledger update. No production code, signal data, scanner rules, formulas, thresholds, ranking, selection, or UI changed. Module 12 remains IN_PROGRESS; full paired candidate-universe replay, frozen/offline isolation, app-triggered archive persistence correlation, and deployed/Google AI Studio runtime proof remain OPEN.

### Module 12 — Exact signal-session / retained-Bhavcopy date intersection (2026-12-11)
- Parsed the dated filename set from the full `data/cache/delivery/` tree and intersected it with primary signal-session dates. All 220 retained Bhavcopy dates have a matching signal-session JSON; 220/232 signal-session dates therefore have retained Bhavcopy coverage.
- The 12 signal dates without retained Bhavcopy files are exactly 2026-01-01, 2026-01-02, 2026-01-05, 2026-01-06, 2026-01-07, 2026-01-08, 2026-01-09, 2026-01-12, 2026-01-13, 2026-01-14, 2026-01-16, and 2026-01-19. No retained Bhavcopy date lacks a primary signal snapshot.
- This is a date-coverage intersection only; it does not prove that other replay inputs (fundamentals, deals, catalysts, Yahoo OHLCV, macro/news) are frozen or point-in-time correct. Full paired replay remains NOT RUN.
- Read-only audit result; no production data or scanner behavior changed. Module 12 remains IN_PROGRESS.
### Module 12 — Full Reload endpoint and archive-dispatch boundary review (2026-12-11)
- Re-read the actual `POST /api/scanner/reload-all` route in `server.ts`: it is guarded by `adminAuth.requireAdminAuth`; it performs archive pre-audit/backfill as needed, latest 30-day catch-up, awaits `nsePipeline.reloadAsync()`, syncs T1/T2 daily snapshots, forces NSE bulk/block-deal sync, and builds the overview response before invoking `dispatchBhavcopyArchiveWorkflow()`.
- The archive dispatcher is therefore called after the in-process reload and bulk/block sync steps. Its successful HTTP 204 response is returned as `archivePersistence.status='TRIGGERED'` with explicit 'queued' wording; no workflow run ID, completion status, resulting archive commit SHA, or callback is returned. The client-side warning-only notice correctly avoids representing that queued request as durable persistence.
- Reviewed the repository test inventory: `server/githubBhavcopyArchive.test.ts` tests dispatcher behavior (missing secret, HTTP 204, repository URL normalization, unsupported host, permission failure), and `src/utils/scannerReloadNotice.test.ts` tests the warning semantics. No dedicated integration test was found that boots `createExpressApp`, authenticates an admin, exercises the full `/api/scanner/reload-all` route with controlled providers, and asserts response fields plus dispatch ordering. This is an integration-coverage gap, not proof the live route is failing.
- No route behavior or auth configuration changed. No live endpoint was invoked and no secrets were accessed. App-triggered workflow completion/persistence correlation and deployed runtime remain OPEN.
- Latest Full CI run for current `main` head `f8741cf3eec37de46812f4373c3e5f9aaa416a02` is run `48756391733`; still IN_PROGRESS at this checkpoint. No CI PASS claimed for this ledger commit until the run completes.
### Module 12 — Historical signal outcomes versus 220-session archive retention (2026-12-11)
- Compared all 12 primary signal-session snapshots dated 2026-01-01 through 2026-01-19 that were previously found to have no retained matching Bhavcopy file. The 2026-01-01 snapshot contains 0 signals; the other 11 snapshots contain 22 rows total (ICICIAMC and SKFINDUS, 2 rows per date), all persisted as `PENDING` and all classified `SKIP`.
- The archive workflow intentionally prunes to the latest 220 validated sessions (`scripts/sync-bhavcopy-archive.ts`, `pruneBhavcopyArchiveToLatestSessions({ targetSessions: 220 })`); the current retained archive begins 2026-01-20. The signal-history store still retains older signal dates, so its date coverage is wider than the available price-history coverage.
- Evaluator source review: `evaluateSingleSignalOutcome()` starts at `upperBoundDateIndex(hist, sig.eodDate)` and counts subsequent valid EQ bars in that symbol's retained history. It does not consult `expectedSessionDates` or otherwise verify that all intervening NSE sessions between the signal date and the first retained bar are present. For an early signal such as ICICIAMC on 2026-01-02, the first five retained EQ bars begin on 2026-01-20, 21, 22, 23 and 27; those are not the next five NSE sessions after 2026-01-02. Thus in-memory recomputation can misalign 5D/10D/20D outcome horizons for older signals when intervening Bhavcopy sessions have been pruned or are unavailable.
- This is a confirmed evaluator input-coverage gap from source + persisted data inspection; no claim is made that the 22 rows have already been rendered with incorrect numeric outcomes in the deployed app. Persisted JSON still shows PENDING placeholders; outcomes are recomputed in memory and not persisted by the evaluator.
- Safe remediation requires the evaluator to prove complete expected NSE-session coverage for each signal horizon, and to leave an outcome pending/unavailable when any required session is absent. The expected-session source must cover dates older than the 220-file retention boundary; simply counting the next available per-symbol EQ rows is insufficient. No production code, data, UI, formulas, thresholds, or scanner selection rules changed in this audit step.
### Module 12 — Expected-session calendar and evaluator gap validation (2026-12-11)
- Located the checked-in NSE Capital Market calendar at `data/inputs/nse_trading_calendar.json`. It includes 2026 official holiday dates and special sessions; `server/liveFetcher.ts` exports `loadNseTradingCalendar()` and `isNseTradingDay()`. Special sessions are explicitly checked before weekend exclusion, so the 2026 Diwali Sunday session is recognized.
- For the retained-history boundary gap, the 2026-01-02 through 2026-01-19 period has 11 expected NSE sessions (2026-01-15 is a listed holiday). The 12 signal-session snapshots contain 22 rows across those dates; all 22 are SKIP/PENDING. A repository-wide tracked-CSV filename search found no Bhavcopy CSV for any of those 11 sessions. The retained archive begins 2026-01-20.
- The calendar file is a viable source for expected session dates in 2026, but `NsePipelineEngine` does not currently retain or pass that calendar into `evaluateSingleSignalOutcome()`. The evaluator counts available future EQ rows from symbol history and does not verify each expected NSE session between signal date and the requested 5D/10D/20D horizon.
- Existing `server/signalEvaluation.test.ts` fixture tests contiguous generated session histories and maturity boundaries; it has no test that removes a middle Bhavcopy session and asserts the affected horizon remains PENDING/unavailable. This confirms a missing-data regression-test gap.
- Safe correctness boundary: an outcome may be marked MATURED only if the required next N expected NSE sessions after the signal date are present as valid EQ bars for that symbol; if any required session is absent from the retained/validated history, leave that horizon unavailable/PENDING rather than compressing time across the gap. The expected-session calendar must be available for the entire signal-to-horizon date range. No implementation has been made; scanner rules, formulas, thresholds, ranking, stock selection, production data and UI remain unchanged.
### Module 12 — CI failure triage: signal-session count mismatch (2026-12-11)
- Full CI run `48756609962` for commit `c475c37` completed FAILURE: 509 passed, 1 failed, 1 skipped. The only failed test was `server/fundamentalAudit.test.ts` → `runs Fundamental Deep Audit strictly on Tier 1, Tier 2, and Tier 3 stocks`; stack entered `NsePipelineEngine.getOverview()` → `generateSignalsForMissingSessions()` → `persistSessionProgress()` and refused to complete 2026-02-23 because the persisted session row count differed from the expected count (`430 !== 431`).
- The test constructs `NsePipelineEngine` without `rootDir` (therefore defaults to `process.cwd()`), calls `getOverview()`, and uses the checked-in full archive rather than an isolated temporary fixture. `ensureLoaded()` may generate and persist missing signal sessions. This creates a test-isolation concern: the audit test can execute the production persistence path against repository data. A parallel shared-file race is plausible under the current `tsx --test` multi-file command, but has not yet been proven as the root cause.
- At the checked-in repository snapshot, 2026-02-23 primary signal JSON has 432 rows, its `.bak` has 431, and the signal-session status record says COMPLETED with `generatedSignalCount: 432`, `expectedUniverseSize: 1983`, `processedSymbolCount: 1983`. This is a real primary/backup divergence; it does not by itself explain why the test attempted regeneration or the exact 430/431 comparison.
- No production code or test was changed during triage. Do not rerun/ignore this as a flaky pass: isolate why the test considers the completed session missing, identify whether any parallel test mutates the shared root, and make the test deterministic/read-only or fixture-isolated before accepting CI. The later CI run on `e324766` is still pending at this checkpoint.
### Module 12 — CI shared-root test isolation hardening (2026-12-11)
- Confirmed that `server/fundamentalAudit.test.ts` constructs `NsePipelineEngine` without `rootDir` and calls `getOverview()`, which can enter `ensureLoaded()` and generate/persist missing signal sessions under `process.cwd()/data`. `server/swingRadarEngine.test.ts` also constructs an engine without `rootDir` and calls `getSwingRadarSummary()`, which initializes the pipeline; `server/dataStoragePersistence.test.ts` calls the shared `nsePipeline.getOverview()` and changes `process.cwd()` during its test.
- The test command ran all `server/*.test.ts` files under the Node test runner without a concurrency limit. These independent test files can therefore share the checkout's writable `data/signal_history` tree. This is a concrete shared-root race risk consistent with the 2026-02-23 session mismatch.
- CI run `48756609962` failed only in `fundamentalAudit.test.ts` with `Refusing to mark signal session 2026-02-23 as COMPLETED: Session signal count mismatch (430 !== 431)`. The same source-code tree subsequently passed in run `48757447800`; the only intervening commits (`c475c37` and `e324766`) changed `AUDIT_PROGRESS.md` only. This establishes nondeterminism, not a deterministic production signal formula defect. Exact race causality remains to be confirmed by the serialized test run.
- Hardened `package.json` test script to pass `--test-concurrency=1`, serializing test files so repository-backed pipeline tests cannot concurrently mutate the same checked-in data tree. Commit: `c6f9490b7fc4e79b01e726a95fc67eef76879a6c`. Awaiting its full CI run before calling this resolved.
- This change affects test scheduling only. No production source, scanner rules, formulas, thresholds, ranking, stock selection, persisted data, or UI was changed.
### Module 12 — Calendar coverage boundary for outcome evaluation (2026-12-11)
- `data/inputs/nse_trading_calendar.json` contains official NSE Capital Market holiday/special-session entries for 2025 and 2026 only. `loadNseTradingCalendar()` loads those year sets; `isNseTradingDay()` explicitly recognizes listed special sessions, excludes weekends/known holidays, but falls back to weekday-only when a year has no calendar entry.
- The current archive audit's `expectedTradingSessionDates` begins at the earliest candidate/retained archive date (currently 2026-01-20), so it cannot by itself supply expected sessions for signal dates 2026-01-02 through 2026-01-19. The full official 2026 calendar file can supply those expected dates, provided evaluator uses the full date range rather than the archive-truncated array.
- Any future outcome horizon extending into a calendar year absent from the official file must remain unverified/pending until that year's official NSE calendar is added; weekday-only fallback is not sufficient evidence for a complete trading-session sequence. This is particularly relevant to 2026 year-end signals once 2027 Bhavcopy data arrives.
- No calendar, evaluator, outcome values, production data or UI changed.
### Module 12 — Serialized test-suite CI verification (2026-12-11)
- Full CI run `48758950007` for commit `1df11ee` completed SUCCESS. The unit/regression test command used `--test-concurrency=1`; summary: 511 tests, 510 passed, 0 failed, 1 skipped, duration ~288 seconds. Security Master validation, Typecheck, Lint, Build, and production server runner verification also passed.
- The earlier 430/431 mismatch run `48756609962` failed in `fundamentalAudit.test.ts`; the later serialized run passed against the same production source and same checked-in data tree. This strongly supports the shared-root parallel test race hypothesis. The serialization hardening is now CI-verified; no production formula/selection change was needed.
- The subsequent ledger-only CI run `48759360888` is still in progress at this update; it is not required to establish the package test-script commit's full CI success.
### Module 12 — Historical outcome evaluator parity and per-symbol session integrity (2026-12-11)
- The first missing-session regression CI run (`48760310497`, commit `47c4e0a`) FAILED in the new test: the synchronous `evaluateSignalOutcomes()` path still marked a horizon MATURED. This exposed a second, separate evaluator implementation; the earlier fail-closed check had been applied only to `evaluateSingleSignalOutcome()` used by async warmup/reload.
- Corrected the gap by making synchronous evaluation use the same shared `evaluateSingleSignalOutcome()` implementation as asynchronous evaluation (`c05aaf8`). Removed the duplicated synchronous outcome calculation so the two paths cannot drift on horizon rules.
- Tightened the shared evaluator further: it now builds the exact next 5/10/20 expected NSE sessions from the official calendar, requires each expected date to have a validated Bhavcopy archive file AND a valid EQ bar for that exact symbol/date, and calculates Return/MFE/MAE only from those exact horizon bars. Missing a symbol bar can no longer be hidden by counting a later bar; a complete shorter horizon can still mature when a later horizon contains a gap. If the checked-in calendar does not cover enough expected sessions, the affected longer horizon remains PENDING.
- Added fixture coverage for a missing market-session file, a missing per-symbol EQ bar despite the market file existing, and a later-session gap that preserves 5D while keeping 10D/20D pending. The initial CI failure is recorded as a useful regression finding, not suppressed.
- Relevant commits: `c05aaf8` (sync/async evaluator parity), `283fcdd` (exact expected-session and per-symbol bar coverage), `b37f99e` (preserve shorter horizons before a future calendar-year boundary), `8f0877f` (missing-symbol-bar regression coverage). Full CI for the latest commits is pending at this ledger update.
### Module 12 — Fundamental audit test write-isolation correction (2026-12-11)
- Follow-up review confirmed serializing test files prevents concurrent writes but did not stop `fundamentalAudit.test.ts` from writing generated signal-session state into the checkout's own `data/` tree. Its `getOverview()` path can generate/persist missing sessions.
- Updated that test to copy the repository `data/` tree into a private temporary root, discover cached Bhavcopy dates from that copy, and construct `NsePipelineEngine({ rootDir: testRoot })`; an `after()` hook removes the temporary tree. The test still exercises the real full data snapshot but cannot mutate the checked-in checkout or race other tests' data files.
- Commit: `e07a8e8f7515dec7b0c3d62c7b94a93a02365982`. Full CI pending.
### Module 12 — Corrected missing-session fixture expectations (2026-12-11)
- CI run `48761398620` for `283fcdd` exposed a test expectation error, not a production evaluator regression: the signal is on fixture day index 0, so omitting market session index 2 leaves exactly one contiguous expected future session available (index 1), not two. Omitting index 7 leaves six contiguous future sessions (indices 1–6), not seven.
- Corrected fixture `availableSessions` assertions to 1 and 6 respectively. The fail-closed behavior remains unchanged: affected horizons stay PENDING with null Return/MFE/MAE; a fully covered 5D horizon remains MATURED when the later gap is outside its first five sessions.
- Test correction commit: `8c97e4d765621660442c05d830fabc14cd916ea4`. Full CI pending.
### Module 12 — Missing-session evaluator tests and isolated-data CI verification (2026-12-11)
- The earlier CI failures on commits `e07a8e8` and `dd090c1` were traced to three off-by-one fixture assertions for contiguous `availableSessions`, not to evaluator behavior. For a signal at fixture index 0, omitting index 2 leaves one contiguous future session; omitting index 7 leaves six.
- Corrected only the test expectations; production evaluator logic and scanner selection rules were not changed by this correction. The fail-closed result checks remain: affected horizons stay PENDING with null Return/MFE/MAE, while a complete 5D horizon can mature before a later gap.
- Full CI run `48762427815` for main commit `f009983c283fa3e9dff4a8ccf007e1f3ba729996` completed SUCCESS: official NSE Security Master validation, Typecheck, Lint, all unit/regression tests, production Build, and production server-runner verification.
- This closes the CI/test-isolation correction sub-gate only. Module 12 remains OPEN pending frozen-input full-universe replay, Reload-to-archive persistence correlation, and deployed Google AI Studio/runtime confirmation.

### Module 12 — Frozen replay dependency boundary: extended source trace (2026-12-11)
- Re-traced the current recommendation/stock-analysis dependency chain after CI stabilized. `analyzeStockWithV3Bot()` still obtains stock detail, screener rows, overview, sector-return maps, and XBRL filings directly from the imported process-wide `nsePipeline` singleton. Supplying `allRows`, `dashboard`, `sector1mMap`, or `bulkDeals` through its options does not isolate the pipeline or all downstream sources.
- Yahoo OHLCV remains an uncontrolled replay input: `fetchAndCacheYahooForSymbol()` uses a module-level in-memory cache, a `process.cwd()/data/research/bot_yahoo_cache.json` file, and a live Yahoo chart fallback. The cache root and fetch implementation are not injectable at the analysis call site.
- Bulk/block deals and promoter-catalyst evidence are read directly from `process.cwd()/data/research/bulk_block_deals_30d.json` and `catalysts_cache.json`; these inputs are not part of the current per-call frozen options.
- Fundamentals remain process-global and potentially live: `getVerifiedFundamentals()` uses module-level LRU, in-flight deduplication, negative cooldown and metrics; it calls the default `IndianStockDataService`, and can fall through to live Screener/NSE/BSE/XBRL paths. `indianFundamentals.ts` has some root-aware cache helpers, but BSE scrip map, Screener cache, rate-limit queue/cooldown, and several fetch functions remain cwd/global/live.
- Macro/news remains process-global and potentially live: `getOpenMacroAndNewsDashboard()` has module-level dashboard/in-flight caches and invokes Yahoo, NSE FII/DII, participant OI, and RSS fetch paths. It has no rootDir/frozen-provider argument. Nifty benchmark helpers accept an injected fetch function/root, but this does not isolate the complete macro/news dashboard.
- Consequence: a cloned `NsePipelineEngine({rootDir})` plus frozen Bhavcopy is insufficient for a valid same-input replay. A valid offline harness must either inject all providers and cache roots at the outer recommendation boundary, or run in a separate process with a strict network-deny guard and a fully captured data root. The guard must fail the replay on any attempted outbound request; silently accepting live fallback is invalid.
- This is a source-provenance finding only. No production code, scanner rule, threshold, score, ranking, stock selection, or market data was changed. No replay was run and no universe counts/deltas are claimed. Frozen-input replay, Reload-to-archive runtime correlation, and deployed Google AI Studio confirmation remain OPEN.

### Module 12 — Fundamental provider testability boundary (2026-12-11)
- Confirmed `IndianStockDataService` already supports injected Screener/NSE/BSE client interfaces, and `server/services/indianStockDataService.test.ts` uses those mocks to test parsing, cache, quote freshness, stale fallback and historical bars.
- However the production `getVerifiedFundamentals()` orchestration in `server/services/fundamentalService.ts` calls the imported process-wide `defaultIndianStockDataService` directly. It also has module-level LRU, in-flight, cooldown and metrics state, and can invoke legacy live Screener/NSE/BSE/XBRL paths. The injectable low-level service tests therefore do not prove that the full recommendation/fundamental orchestration is frozen or offline.
- This narrows the required test seam: the full orchestration needs provider/service injection and isolated cache/state ownership, or must be exercised in a separate network-denied process with captured cache inputs. Existing low-level mocks alone are insufficient.
- No production code or scanner rules changed. This is a source audit finding; frozen replay has not been run and remains OPEN.

### Module 12 — Yahoo / Macro / deal inputs: replay boundary confirmed (2026-12-11)
- `analyzeStockWithV3Bot()` accepts injected dashboard, sector return map, bulk deals and screener rows, but it still reads stock detail, overview, XBRL filings and session dates from the imported global `nsePipeline`. Its Yahoo OHLCV and fundamentals calls are not injectable through the current options.
- Bot Yahoo history uses process-global `memoryBotCache`, cwd-based `data/research/bot_yahoo_cache.json`, and direct live Yahoo HTTP fetch when cache data is absent/refresh is forced. Cache save mutates the shared file.
- Bulk/block deal data is loaded from cwd-based `data/research/bulk_block_deals_30d.json` unless a per-call `bulkDeals` array is supplied. That option can freeze the deals input, but no root-scoped loader is provided at the outer analysis boundary.
- Macro/news dashboard accepts only rows, sentiment/breadth and forceRefresh. Although individual Yahoo/Nifty helper functions expose fetch injection in some cases, the full dashboard calls global fetch paths for Yahoo VIX/DXY/Brent/USDINR, NSE FII/DII and participant OI, plus RSS feeds; its dashboard and in-flight caches are module-global. No outer provider injection is exposed.
- These findings confirm that a valid replay needs an outer dependency bundle (pipeline, Yahoo OHLCV provider/cache, fundamental service/cache, macro/news provider/cache, deal snapshot and clock) or a separate process with complete captured inputs and a strict network-deny guard. Current options and unit tests do not provide that complete boundary.
- No production changes or stock-selection changes were made. No replay was run. Full-universe replay, reload/archive completion correlation, and deployed Google AI Studio runtime proof remain OPEN.

### Module 12 — Reload route integration proof gap (2026-12-11)
- Reviewed the complete current test-file tree and `server/githubBhavcopyArchive.test.ts`. The archive tests cover dispatcher configuration, GitHub workflow-dispatch request shape, secret redaction, repository URL normalization and permission failures.
- No dedicated integration test was found that boots the Express app, exercises authenticated `POST /api/scanner/reload-all`, verifies pre-audit/backfill and awaited pipeline reload ordering, checks bulk/block sync, asserts the exact HTTP JSON response, then correlates the returned archive-dispatch result to the resulting GitHub workflow run and archive commit.
- Therefore dispatcher unit PASS is not end-to-end Reload PASS. HTTP 204 is only dispatch acceptance; the route currently returns the dispatch result without a workflow-run ID/completion state. Runtime correlation still requires an authorized deployed request plus observed Actions run and resulting archive commit.
- This is a test/evidence gap, not a claim that the deployed route is broken. No production changes made. Reload-to-archive proof remains OPEN.

### Module 12 — Reload notice UI truthfulness cross-check (2026-12-11)
- Compared `src/utils/scannerReloadNotice.ts` with `src/utils/scannerReloadNotice.test.ts` and the authenticated route response. The notice intentionally remains `warn` even when reload, Bhavcopy continuity and 200-session backfill are complete, because archive dispatcher `TRIGGERED` means GitHub accepted a workflow dispatch, not that the archive workflow completed and committed files.
- The notice surfaces missing reload confirmation, unavailable historical dates, unmet/unconfirmed 200-session backfill, incomplete/missing Bhavcopy health, and the archive dispatch message. It also excludes today's not-yet-published EOD date from unavailable-date warnings when the server says it is not published yet.
- Existing tests explicitly lock in the conservative warning behavior for queued archive dispatch and expected-unpublished EOD dates. No false green state found in this UI notice path; no code change required.
- Remaining limitation is evidence/feedback: without a workflow run ID/completion callback and resulting archive commit SHA, the notice cannot transition from queued to persisted success. Module 12 remains OPEN.

### Module 12 — Macro/news and fundamentals isolation detail (2026-12-11)
- `getOpenMacroAndNewsDashboard()` has module-global dashboard/in-flight caches and uses direct global `fetch` for NSE FII/DII, participant OI, RSS feeds and market indicators. Its public parameters do not accept a fetch/provider implementation, root directory, frozen clock, or isolated cache state. A cloned Bhavcopy root does not freeze this dashboard.
- Fundamental orchestration `getVerifiedFundamentals()` accepts operational options (refresh, XBRL filings, BSE probe, Yahoo supplement, TTL), but no service/provider/root/cache-state injection. It calls imported `defaultIndianStockDataService` and uses module-global LRU, in-flight map, failure cooldown and metrics. The service-level mock tests do not isolate this orchestration.
- `server/indianFundamentals.ts` has a root-aware fundamentals cache read/write path, but BSE scrip-map and bot Screener cache paths remain hardwired to `process.cwd()/data/research`; other live fetch and cooldown state is process-global. Root-aware cache support is therefore partial, not an end-to-end replay boundary.
- This establishes two additional concrete blockers to strict same-input replay. Any harness that relies only on cloned `data/` files or low-level mocked service tests could still read shared process caches or contact live upstreams. Strict network denial plus complete per-call provider/cache injection (or separate isolated process with full captured input) is required before replay results can be trusted.
- Audit only; no production code or strategy logic changed. Module 12 remains OPEN.

### Module 12 — Frozen replay input inventory consolidated (2026-12-11)
| Input family | Current source/path | Existing injection or isolation | Replay status |
|---|---|---|---|
| NSE/EQ history, screener, overview, sector map, XBRL, session calendar | Imported process-wide `nsePipeline` singleton | `analyzeStockWithV3Bot` has no pipeline/provider option | Not isolated |
| Yahoo symbol OHLCV | `data/research/bot_yahoo_cache.json` + module-global memory cache + Yahoo chart live fetch | No fetch/root/cache injection in analysis options | Not isolated |
| Macro/news | Yahoo macro series, NSE FII/DII and participant OI, RSS feeds; module-global dashboard/in-flight cache | Caller may supply a prebuilt dashboard, but dashboard builder has no provider/root/cache/clock injection | Frozen only if caller captures and supplies complete dashboard; not end-to-end isolated |
| Fundamentals / live quote / XBRL | Imported `defaultIndianStockDataService`, legacy provider paths, global orchestration LRU/in-flight/cooldown; some cwd cache files | Low-level service supports client mocks; production orchestration has no service/cache-state injection | Not isolated |
| Bulk/block deals | `data/research/bulk_block_deals_30d.json` | `bulkDeals` array can be passed per call | Can be frozen at analysis boundary if exact snapshot is supplied |
| Promoter / insider catalyst evidence | `data/research/catalysts_cache.json` | No per-call evidence/provider option identified | Not isolated |
| Clock / freshness | Direct `Date.now()`, `new Date()`, TTL checks across services | No common frozen clock parameter | Not deterministic under replay |
- This inventory is a source-level dependency map, not a completed replay. Supplying only dashboard/deal arrays is insufficient because pipeline, Yahoo, fundamentals, catalysts and clock remain uncontrolled. A strict replay must pin the exact data snapshot and versions, inject or isolate all listed dependencies, deny outbound network access (and fail on any attempted request), and compare complete universe plus final ranked outputs.
- Existing two limited core-tier T3-to-NONE removals remain the only user-accepted deltas; they are not a substitute for full candidate-universe replay. No new production code, strategy logic, formulas, thresholds or ranking changes were made.
- Latest CI status at this audit point: run `48764587095` for `d939055` and earlier runs `48764427853`, `48764194781`, `48764133494`, `48763973562`, `48763744611` were still in progress. Last confirmed full CI success remains `48762427815` (`f009983`).


### Module 12 — Existing replay-test seam review (2026-12-11)
- There is no server/swingBotEngine.test.ts and no server/openMacroNewsEngine.test.ts in the current server directory. Existing bot-related coverage is split across focused files such as server/catalystBulkBlock.test.ts; it tests parsing, deal aggregation and pure verdict behavior, not a full analyzeStockWithV3Bot() replay.
- server/swingRadarEngine.test.ts contains a live-pipeline integration-style test using a constructed NsePipelineEngine and a supplied makeMockMacroDashboard(). This is useful precedent for a controlled dashboard fixture, but it tests the separate Swing Radar engine; it does not inject that engine into swingBotEngine.ts.
- analyzeStockWithV3Bot() accepts a prebuilt macro dashboard, sector-return map, bulk-deal array and screener rows, but still reads stock detail/XBRL/overview/history from the imported process-wide nsePipeline; Yahoo OHLCV from its module-global cache/live Yahoo fetch; fundamentals from the default service; and promoter catalyst from a cwd JSON file. Existing options are partial seams, not a full deterministic replay boundary.
- getOpenMacroAndNewsDashboard() owns module-global dashboard/in-flight caches and performs direct Yahoo/NSE/RSS fetches. Separate low-level Yahoo macro fetch helpers accept a fetchFn, but the complete dashboard builder does not accept provider, cache-state, root-directory or clock injection. A mocked low-level helper test would not prove the full dashboard builder is offline.
- getVerifiedFundamentals() routes through defaultIndianStockDataService and process-global orchestration caches/cooldowns. Although the underlying service class supports mock clients in its own tests, the recommendation path does not accept a service instance.
- Test-only harness plan (not implemented): use a dedicated isolated child process or equivalent fresh module graph; create one immutable fixture root containing all NSE/EQ, Yahoo, fundamental, XBRL, catalyst, bulk/block and macro/news inputs; pin a single fixed clock; stub every outbound network primitive at process start so any attempted request fails the test; run the actual recommendation path against that snapshot; serialize and compare the full candidate universe, exclusions, scores, gates and final ranking against a same-input baseline. Do not treat a partial mock or a no-network result from only one helper as a replay PASS.
- No source logic, formula, thresholds, scoring, ranking, stock selection or data files changed. This is a source/test-coverage audit finding only. Module 12 remains OPEN; frozen replay has not run.
- CI checkpoint during this review: latest main commit 34b4f33923fc65e56489ae3192113bd5a2429657, run 48764715681 was in_progress; open PR count was zero. Do not mark this doc-only update or Module 12 green until its own CI result is terminal and successful.


### Module 12 — Reload route integration-test seam review (2026-12-11)
- Current repository has no server.ts integration test or dedicated reload-all route test in server/ or tests/. Existing archive tests cover the workflow dispatcher in isolation, not an authenticated HTTP request through createExpressApp().
- createExpressApp() options expose only skipPipelineWarmup, serveFrontend and rootDir. The /api/scanner/reload-all handler directly calls process-wide archive audit/backfill/catch-up functions, the imported nsePipeline singleton, T1/T2 snapshot sync, bulk/block sync and dispatchBhavcopyArchiveWorkflow(); these dependencies are not injectable through app options.
- The route awaits pipeline reload and forced bulk/block sync before returning reloaded:true, then awaits the archive dispatcher. The response contains archivePersistence, but dispatcher HTTP 204 means workflow dispatch accepted/queued, not archive completion or resulting archive commit. This response is therefore not end-to-end archive persistence proof.
- A trustworthy route integration test needs an isolated dependency seam or child-process fixture for the pipeline, archive audit/backfill/catch-up, bulk/block sync, and GitHub dispatch; it must exercise admin authentication and assert call order, returned response fields, and the distinction between dispatch accepted versus workflow completed. Current createExpressApp rootDir option alone is insufficient because the route and imported services still use shared singleton/process paths.
- No production source or scanner behavior changed. Runtime Reload-to-archive correlation remains OPEN; Google AI Studio deployed runtime remains unverified. Module 12 remains IN_PROGRESS.


### Module 12 — createExpressApp rootDir boundary verified (2026-12-11)
- Follow-up source trace confirms createExpressApp({ rootDir }) is not a complete isolated data-root boundary. In server.ts, options.rootDir is used for archive-to-local sync during warmup and for frontend dist/Vite resolution, but the reload-all route itself calls process-wide helpers and the imported nsePipeline singleton without passing rootDir. The singleton's own data root is not replaced by this option.
- Therefore a route test that merely supplies a temporary rootDir could still read or mutate the checkout's process-wide NSE pipeline and research/archive state. It would create a false impression of test isolation. Any future test seam must isolate the pipeline instance and all route services explicitly, or run in a child process whose working directory and module graph are confined to a temporary fixture root.
- This is a clarification of the already recorded reload integration-test gap; no production code changed and no test harness was added. Module 12 remains OPEN.

### Module 12 — Reload integration-test implementation design (2026-12-11)
- Confirmed package.json has no Supertest dependency. The route can still be exercised over a real ephemeral HTTP port using Node's built-in HTTP server / fetch; this avoids adding a test dependency.
- createExpressApp({ skipPipelineWarmup: true, serveFrontend: false }) is an available app-construction path. startServer() is the separate function that binds the production listener and schedules warmup, so tests should construct the app directly and bind only an ephemeral test listener.
- createAdminAuthManager() already supports explicit temporary claim/revocation storage paths and environment providers. A test can supply its requireAdminAuth middleware through a narrowly scoped scannerReloadAuth test seam, then verify both unauthenticated 401 and authenticated handler execution without touching the real .admin_auth.json or session secret.
- The narrow reload dependency bundle should cover exactly the side effects currently hardwired in the route: archive continuity audit; conditional 200→220 session backfill; 30-day catch-up; pipeline reload; T1/T2 snapshot sync; latest-session reference; forced bulk/block sync; overview read; and archive workflow dispatch. Defaults must remain the current imported production functions/singleton. Tests should inject fakes and assert the exact call sequence and arguments.
- Expected route tests: (1) unauthenticated request stops before any dependency is called; (2) healthy archive skips backfill; (3) unhealthy archive invokes backfill with minSessions: 200, targetSessions: 220; (4) catch-up → reload → snapshots → bulk/block order is preserved; (5) response fields/counts/date arrays are passed through accurately; (6) dispatch TRIGGERED is represented as queued/accepted, never as archive persisted/completed; (7) a dependency rejection yields HTTP 500 and no false reloaded:true.
- No Supertest dependency or production code has been added. This is a test design derived from the current route contract, not an implemented seam or a passing integration test. Existing 05cdf29 full CI is SUCCESS (514 tests: 513 pass, 1 skipped; build and production runner verification pass). Module 12 remains IN_PROGRESS.

### Module 12 — Reload route auth seam precision (2026-12-11)
- Follow-up verified `createAdminAuthManager()` accepts explicit `storePath`, `revocationStorePath`, passcode/setup-token/session-secret providers and production-mode configuration, so isolated auth managers can be constructed without writing the real admin-auth files.
- Important correction to the proposed route-test design: `createExpressApp()` currently hardwires the module-level `adminAuth.requireAdminAuth` middleware at the reload route. The isolated manager is not currently passed into the app. A narrow `adminAuth`/`requireAdminAuth` app option (defaulting to the existing singleton) is therefore required before an app-level test can exercise a test token without depending on cwd/global admin state.
- `package.json` has no Supertest dependency; Node's built-in HTTP server and fetch can exercise the Express app over an ephemeral port without adding dependencies.
- The reload route still hardwires archive audit, conditional backfill, catch-up, pipeline singleton, snapshot sync, bulk/block sync, overview read and archive dispatcher. A route dependency bundle must default to the current implementations and permit test fakes; no such option exists today.
- This entry clarifies the earlier design note: isolated auth manager support exists, but app-level injection does not. No source code or scanner behavior changed; no integration test has been implemented. Module 12 remains OPEN.

### Module 12 — Reload route integration tests and CI verification (2026-12-11)
- Added a narrow, test-only dependency seam to `createExpressApp()` for the scanner reload route. Production defaults still resolve to the existing archive audit/backfill/catch-up functions, process-wide NSE pipeline, T1/T2 snapshot sync, bulk/block sync and GitHub workflow dispatcher. A separate injectable admin middleware is used only by the route tests; the production default remains `adminAuth.requireAdminAuth`.
- Added `server/scannerReloadRoute.test.ts` with real ephemeral HTTP requests against an Express app. Four tests verify: unauthenticated requests return 401 before dependencies run; healthy archive skips backfill and preserves dependency order/response values; unhealthy archive requests exactly 200 minimum / 220 target sessions; and pipeline reload failure returns 500 without falsely dispatching archive persistence.
- The healthy response test asserts `archivePersistence.status === 'TRIGGERED'` and the queued message. This is intentionally not interpreted as completed archive persistence. The UI notice helper remains warning-toned because GitHub's HTTP 204 only confirms workflow dispatch acceptance.
- Exact code commits: `bdf48827fd40cbbb06ca5ce9dcd38fc0ca5d31f4` (test seams) and `78c26a473d221b77ff197f09c80211dfd5b054ab` (HTTP integration tests).
- CI run `48768583985` completed SUCCESS on the test commit: NSE Security Master validation, Typecheck, Lint, Regression Tests, Build and Production Server Runner all passed. Test log reports 517 passed, 0 failed. The earlier source-commit run `48768503435` also completed SUCCESS with all the same pipeline stages.
- No stock-selection logic, formula, threshold, score, ranking, strategy or runtime data was changed. No new user-facing feature was added.
- Remaining Module 12 gates are unchanged: (1) full frozen same-input candidate-universe replay with strict offline/network-attempt guard, (2) proof linking an actual app-triggered Reload to its GitHub `workflow_dispatch` run and resulting archive commit, and (3) deployed Google AI Studio runtime readiness. Scheduled archive success is not a substitute for app-triggered dispatch correlation. Module 12 remains IN_PROGRESS; do not mark complete or advise Google AI Studio sync yet.

### Module 12 — Recommendation candidate funnel and replay boundary follow-up (2026-12-11)
- Re-read the exact recommendStocksWithOpenAnalysis() implementation and its caller boundary. The candidate universe is the full nsePipeline.getAllScreenerRows() result; eligible rows must pass all four pre-score gates: liquidityPass, fundamentalPassCount >= 4, eligible fundamentalFreshness, and isDeliveryAB(deliveryCategory). Pre-score points are then calculated from fundamental pass count, verified fundamentals, swing tier, qualifying U-turn status, 5D delivery average, RVOL and top-three sector membership; rows are sorted descending and only the first 20 are analyzed.
- This distinction matters for replay completeness: scannedUniverseCount is the number of selected pre-score candidates (capped at 20), not the count of all eligible universe rows. The displayed successful-analysis count is smaller whenever candidate analysis fails; the response currently does not expose those per-symbol failures.
- The per-candidate analyzeStockWithV3Bot() call catches every exception and returns null without recording the symbol or error. Consequently a replay comparison based only on returned picks cannot distinguish an intentionally excluded candidate from a failed analysis. A trustworthy test needs a test-only outcome ledger for every selected candidate (completed or failed), without changing the production selection outcome.
- recommendStocksWithOpenAnalysis() currently accepts only limit as an option. It obtains pipeline rows/overview/sector map, macro dashboard and bulk deals internally; each stock analysis still reads the global pipeline, Yahoo history cache/live provider, default fundamentals service and cwd catalyst cache; final displayed picks also trigger live Yahoo quote requests. generatedAtUtc is created from the wall clock. Therefore there is no existing full-function frozen-input seam.
- scoredPool.sort() compares only pre-score. Equal-score ordering inherits source row order. This is deterministic only if the input row order is pinned identically; the replay snapshot must preserve the exact source order rather than re-sort ties independently.
- Test environment uses Node >=22.12 <23, tsx --test --test-concurrency=1; there is no existing server/swingBotEngine.test.ts. A same-process test that merely mocks one helper would not isolate module-global caches or prove network denial. The next safe implementation step is a dedicated child-process replay fixture with a fixed working directory/module graph, immutable full data snapshot, fixed clock and process-start outbound-request guard. It must fail on any attempted network request rather than silently return empty data.
- Audit status: SOURCE REVIEW ONLY. No replay harness has been implemented or executed; no numerical replay result is available. No production code, scanner formula, threshold, score, ranking, stock-selection rule or user-facing feature was changed. Module 12 remains OPEN.


### Module 12 — Replay transport and input-boundary audit (2026-12-11)
- Continued exact-source inspection of `analyzeStockWithV3Bot()` and its recommendation caller. The single-stock path reads `nsePipeline.getStockDetail()`, `getAllScreenerRows()`, `getOverview()`, `getSector1mReturnMap()`, `getXbrlFilingsForSymbol()`, and `getTradingSessionDates()` directly from the process-wide singleton. The caller passes prebuilt dashboard, sector map, deals and rows, but those parameters do not isolate the per-symbol pipeline reads, Yahoo OHLCV, or default fundamentals service.
- The offline guard scope must account for the direct global `fetch` used by Yahoo chart retrieval and final live quote calls, plus provider-side transports imported by `screener-india` / `nse-bse-api` and macro-news helpers. Network guard should be initialized before dynamic imports in the replay child process; otherwise module initialization may occur before denial is installed. A guard must throw on attempted egress (not synthesize unavailable/empty provider values).
- Direct disk inputs confirmed include `data/research/bulk_block_deals_30d.json`, `catalysts_cache.json`, `bot_yahoo_cache.json`, Indian fundamentals cache and other process-cwd research caches. Replay root must hold a manifest-pinned fixture set; empty/missing files should be distinguished from intentionally empty fixtures. Module globals and cache state must be reset by using a fresh child process for each identical replay run.
- Frozen clock remains a requirement because TTL comparisons, macro cache fetch timestamps, fundamentals cache age/cooldown and response `generatedAtUtc` read wall time. No current exported dependency override covers these global clock or cache sources.
- Implementation decision: avoid making a replay claim from an offline run that simply produces zero picks due to blocked egress. First establish an injectable test-only boundary or explicit fixture coverage for all required data dependencies, then run identical replay snapshots twice and compare per-candidate outcomes and response details. This is audit documentation only; no production code or strategy logic changed. Frozen replay remains NOT RUN and Module 12 remains OPEN.


### Module 12 — Archive workflow schedule and dispatch contract check (2026-12-11)
- Inspected the actual GitHub Actions workflow and dispatch helper. The scheduled cron is `45 13 * * 1-6` UTC, equivalent to 19:15 IST (not 18:00 IST); workflow comments correctly say the NSE EOD publication is generally after 18:00 IST. The later schedule gives a buffer rather than asserting data availability exactly at market close.
- Scheduled archive job runs on `main`, validates up to 45 calendar days of catch-up against a minimum 200-session archive, retries up to four times at 5-minute intervals, prunes only after recent continuity is complete, and requires the 220-session retention result to pass before exit. Workflow job timeout is 45 minutes.
- Dispatch helper returns `TRIGGERED` only for GitHub API HTTP 204 (dispatch accepted); it returns NOT_CONFIGURED / FAILED for missing token or API errors. It has no workflow-run ID or completion correlation contract, so UI state must remain queued until a separate completion proof exists. This matches current cautious messaging; no false completion status observed.
- Source-only inspection, no behavior changed. CI for documentation commit `6d51b69503e32112e250381ea2dc7ce9699befcd` was still running when checked (Typecheck and Lint passed; regression tests in progress; build pending). Module 12 remains OPEN; app-triggered run-to-archive-commit correlation, frozen replay, and deployed Google AI Studio runtime proof are still outstanding.


### Module 12 — Workflow dispatch evidence correlation check (2026-12-11)
- Queried repository GitHub Actions runs filtered to `workflow_dispatch` and identified a recent Bhavcopy archive run: run `48777581042`, created 2026-12-11 11:55:39 UTC, actor `digitalmf78-pixel`, conclusion SUCCESS. Its workflow run head SHA is `6a0b8f6f5a2be738e07e4905cb69be64210d9c1a` (the source revision checked out at dispatch time).
- This proves a manual workflow_dispatch run succeeded, but does NOT prove that a particular app reload caused it: the app's dispatch response currently provides no run ID/correlation key, and the workflow's GitHub event/run record does not carry an app reload request ID. Also, the workflow run head SHA is not evidence that a Bhavcopy archive data commit was created. Thus app-trigger-to-run-to-archive-commit correlation remains UNVERIFIED; no app reload was executed against a deployed Google AI Studio runtime during this audit.
- CI for commit `383d4eaa15acfe8eade4ffde423979a21e1ef3ea` (run `48781475663`) had Typecheck and Lint completed successfully; regression tests were still in progress and Build / production runner verification pending at time of this ledger update.
- Source/documentation evidence only. No production implementation, scanner logic, rules, or live app data was changed. Module 12 remains OPEN.


### Module 12 — CI verification update (2026-12-11)
- GitHub Actions CI run `48781475663` for commit `383d4eaa15acfe8eade4ffde423979a21e1ef3ea` is now COMPLETED / SUCCESS. All workflow steps passed: official NSE security-master snapshot validation, Typecheck, Lint, unit/regression tests, application Build, and production server runner installation check.
- Newest ledger commit `8c5888c116f890fe6dbf7d1fa66f1b779b2e9b34` has its own CI run `48782359396` currently IN_PROGRESS at the time of this update; do not infer its outcome yet.
- This confirms repository CI for the audit documentation commits, not frozen recommendation replay or the deployed Google AI Studio runtime. Module 12 stays OPEN.


### Module 12 — Recommendation response and live-quote fallback verification (2026-12-11)
- Inspected the existing `server/recommendedStocksCounts.test.ts`: it tests only the pure count-summary helper with synthetic values. It does not execute `recommendStocksWithOpenAnalysis()`, the top-20 candidate pipeline, per-symbol analysis, or any offline replay. Thus the current passing unit suite must not be interpreted as recommendation-engine replay coverage.
- Verified the actual recommendation path selects at most 20 pre-scored candidates, analyzes in batches of four, and catches each candidate exception as `null`; failed candidates are omitted from `analyzed`. The response exposes successful-analysis count but no per-symbol failure ledger or error category. This reinforces the previously recorded need for test-only candidate outcome capture; production pick eligibility remains unchanged.
- Verified the live quote helper catches provider/network failures and returns an explicit unavailable quote. The recommendation response then keeps `livePrice` null and uses the EOD risk entry as `entryPrice` when no valid live quote is available. This is an intentional, visible fallback in the response shape, not evidence of a live price. Replay fixtures must pin this quote outcome as well as the EOD inputs.
- Audit-only source verification. No production logic, scoring, stock-selection rules, thresholds, UI, or features changed. Frozen replay remains NOT RUN; Module 12 remains OPEN.


### Module 12 — deterministic replay harness feasibility check (2026-12-11)
- Confirmed `NsePipelineEngine` supports a test-supplied `rootDir`, but `swingBotEngine.ts` imports and directly uses the process-wide `nsePipeline` singleton. The recommendation path therefore cannot currently be pointed at an isolated frozen fixture root through its public entry point.
- The recommendation engine also resolves Yahoo chart/cache and research JSON paths from `process.cwd()`, and reads wall-clock time via `Date.now()` / `new Date()`. This prevents a reliable frozen replay merely by constructing a second pipeline instance.
- Existing `server/recommendedStocksCounts.test.ts` covers only the count-summary helper; there is no `server/swingBotEngine.test.ts` integration test in the inspected path. It does not exercise candidate scoring, symbol analysis, network isolation, cache isolation, or replay equality.
- Audit conclusion: a valid frozen replay requires a test-only dependency boundary for pipeline/root, clock and external data/network; do not create a helper-only “replay” test and do not alter production scoring/selection rules. No production code changed in this check.
- Module 12 remains OPEN pending a genuine end-to-end replay and runtime persistence evidence.


### Module 12 — recommendation dependency boundary detail (2026-12-11)
- Exact source inspection: `recommendStocksWithOpenAnalysis()` reads global `nsePipeline` for rows/overview/sector map, reads bulk-deal JSON from process cwd, invokes `analyzeStockWithV3Bot()` in batches of four for at most 20 candidates, and silently maps per-symbol exceptions to `null` (source lines 3813–3883 at inspected revision).
- `analyzeStockWithV3Bot()` already accepts dashboard, sector map, bulk deals and allRows, but still directly reads singleton pipeline detail/XBRL/session dates and calls Yahoo chart fetch/cache, fundamentals service, news and quote providers. Existing options are therefore only a partial injection seam, not enough for offline deterministic replay (source lines 2599–2649).
- Safe test-only boundary scope identified: inject pipeline read interface and fixed data root; inject external provider adapters for Yahoo/fundamentals/news/quote; inject clock; record per-symbol failure outcomes. Preserve existing production defaults and all scoring formulas. These are audit harness dependencies, not new user-facing features.
- CI run `48783272442` remains in progress at last check (tests running; build pending). No open PRs were returned by the latest open-PR search. Module 12 remains OPEN.


### Module 12 — source boundary sizing (2026-12-11)
- `NsePipelineEngine` constructor accepts `rootDir` and exposes an isolated instance, but the recommendation entry points do not accept a pipeline instance. The single-stock analysis path has 6 direct singleton reads; the broader file range through the exported helper paths has 10 direct singleton reads. This confirms the rootDir support cannot yet be used end-to-end by recommendation replay.
- In the inspected `analyzeStockWithV3Bot` body (lines 2599–3780), no direct `process.cwd()`, `Date.now()`, `new Date()`, or raw `fetch()` call was found; time/network/cache behavior is delegated to imported services/helpers. This narrows the clock/network injection work to those imported boundaries rather than blindly replacing the whole analysis body.
- Remaining direct singleton access points include stock detail, screener rows, overview, sector map, XBRL filings, and trading-session dates. Additional helper paths around lines 3273–3536 also read the singleton, so replay scope must include the exact exported call graph rather than only the primary function.
- CI run `48783272442` status recorded separately; no production code changed. Module 12 remains OPEN.


### Module 12 — replay seam feasibility decision (2026-12-11)
- Reviewed the repository test runner: `npm test` uses `tsx --test --test-concurrency=1` and includes `server/*.test.ts`, `server/services/*.test.ts`, `src/utils/*.test.ts`, and `tests/*.test.ts`. A replay test can be added without changing CI configuration.
- Confirmed `NsePipelineEngineOptions.rootDir` is already available, so a fixture-backed isolated pipeline instance is technically supported at the pipeline class level. However, `analyzeStockWithV3Bot` and recommendation helpers still hard-reference the module singleton; analysis reads stock detail, rows, overview, sector map, XBRL filings, and session dates from it. Related helper paths also re-read singleton data and invoke news/Yahoo providers.
- Confirmed the external boundaries are independently stateful: macro/news dashboard has module-level cache and in-flight promise; fundamentals has module-level LRU/in-flight/failure-cooldown maps; paper-trade live quotes have module-level TTL cache. A fixed `now` argument on quote freshness does not freeze those cache timestamps or provider calls.
- Decision: do not create a fixture-only “replay” that tests summaries or helper functions and label it end-to-end. A valid replay must route the actual exported recommendation path through an explicit test dependency bundle (pipeline, fixed clock, frozen Yahoo/fundamentals/news/quote adapters, bulk-deal fixture root) and capture per-symbol failures. Production defaults must remain the existing singleton/live adapters; scoring, ranking, thresholds, and UI contracts must remain unchanged.
- No source-code change made in this step because adding only a mock around the current public entry point would give a false PASS. Next implementation step is a narrowly scoped optional dependency seam plus a child-process replay runner with network-attempt guards and two fresh-process identical runs. Module 12 remains OPEN.


### Module 12 — failure observability and CI confirmation (2026-12-11)
- Confirmed the latest audit-ledger commit `1cc752cdd60f8f6f5f6f1542355b0ea0c723ee09` has CI run `48786906056` completed SUCCESS; latest open-PR search returns no open PRs.
- Additional call-graph finding: `runDailyBotScanner` (lines 3261+) treats individual analysis failures as `null` via `.catch(() => null)`; news badge enrichment also catches and discards failures as non-fatal. `recommendStocksWithOpenAnalysis` likewise catches every candidate error and drops the candidate. This behavior may be intentional fail-soft production behavior, so it is not changed; however, replay evidence must separately capture attempted symbol, stage, thrown error, and whether the result was omitted. Otherwise a replay could appear deterministic merely because provider/network failures are silently converted into missing items.
- Network guard must count and fail on unregistered outbound attempts even if a production helper catches the thrown guard error and returns an unavailable/empty fallback. This prevents swallowed network attempts from being misreported as offline deterministic fixture coverage.
- No production code changed; no stock-selection/scoring logic touched. Module 12 remains OPEN pending a genuine end-to-end replay and runtime persistence verification.


### Module 12 — frozen replay root isolation follow-up (2026-12-11)
- CI run `48789604410` for `3fb625e8b267011c5aeb365b11bd3f45e69a7ef2` completed SUCCESS. Verified official NSE Security Master validation, Typecheck, Lint, unit/regression tests, app build, and production server runner check.
- Source inspection confirms `NsePipelineEngine` supports an isolated `rootDir`, and its historical catalyst/news loaders receive that root. However, `analyzeStockWithV3Bot`, `runDailyBotScanner`, and `recommendStocksWithOpenAnalysis` still read the module-level `nsePipeline` singleton; the recommendation entry point has no pipeline injection option.
- `loadBulkDeals30D()` in `server/swingBotEngine.ts` reads `process.cwd()/data/research/bulk_block_deals_30d.json` directly and converts read/parse errors to an empty array. The recommendation path calls it without a fixture root. This can silently substitute empty/live-working-directory bulk-deal evidence during a fixture replay.
- The news cache loader can read a supplied alternate root, but its default-root path uses module-level in-memory cache; replay must use a fresh process or explicit cache isolation. Catalyst loader accepts a root directly.
- Audit disposition: no production behavior or stock-selection rules changed. These are test-harness isolation blockers. Module 12 remains OPEN; frozen recommendation replay and Google AI Studio runtime persistence are not yet verified.


### Module 12 — recommendation entry-point dependency map (2026-12-11)
- Inspected the complete `analyzeStockWithV3Bot` body (lines 2599–3260). It contains six direct singleton reads: `getStockDetail`, fallback `getAllScreenerRows`, `getOverview`, fallback `getSector1mReturnMap`, `getXbrlFilingsForSymbol`, and `getTradingSessionDates`.
- This confirms a narrow, test-only pipeline interface can cover the direct data dependency, but a credible frozen replay still needs provider boundaries for Yahoo chart/quote, verified fundamentals, macro/news dashboard, and per-symbol news enrichment, plus fixed clock and fresh-process cache isolation. The recommendation function also needs an explicit fixture-root bulk-deal read or a supplied immutable deal set.
- No safe isolated patch was applied: adding only a pipeline parameter would leave live provider calls and global caches active, creating a misleading replay that could pass on mixed data. No scoring/rule changes made.
- CI for commit `acf66e53d6796196141607dd8993e710526326ae` is progressing: Typecheck, Lint, and unit/regression tests completed successfully; application build was running at last check. Module 12 remains OPEN.


### Module 12 — external provider and cache boundary audit (2026-12-11)
- Inspected recommendation dependencies beyond the NSE pipeline. `swingBotEngine.ts` has a module-global Yahoo chart cache at `process.cwd()/data/research/bot_yahoo_cache.json`; chart fetch uses global `fetch`, and TTL uses `Date.now()`. Cache timestamp uses `new Date()`.
- `getOpenMacroAndNewsDashboard` uses module-global dashboard/in-flight caches and wall-clock TTL. Although some Yahoo benchmark helpers accept `fetchFn`/rootDir, the dashboard orchestration does not accept a provider adapter; FII/DII and RSS helpers call global `fetch` directly. A frozen replay cannot safely stub only one Yahoo helper.
- `fetchLiveYahooQuote` accepts a freshness `now` value, but the quote cache is module-global, cache TTL/write timestamps still use `Date.now()`, and underlying Yahoo request uses global `fetch`. This optional `now` does not provide a complete frozen-clock seam.
- `runDailyBotScanner` also attaches live stock news using `fetchStockNews`; errors are swallowed as non-fatal. Recommendation pathway does not call that attachment stage, but its macro dashboard and final quote enrichment remain live-provider boundaries.
- Conclusion: replay harness requires coordinated test-only provider adapters (Yahoo chart, macro/FII/RSS, fundamentals, final quote), explicit cache reset/isolation, fixed clock, pipeline injection, fixture-root bulk deals, and per-symbol failure capture. A single network monkeypatch alone would make fail-soft paths silently return unavailable data and could falsely pass; the guard must independently count attempted calls.
- No production code or selection rules changed. Module 12 remains OPEN pending an end-to-end frozen replay that fails closed on any outbound attempt and produces two identical evidence bundles.


### Module 12 — fundamentals/news replay isolation detail (2026-12-11)
- `getVerifiedFundamentals` owns module-global LRU payload cache, in-flight request map, negative failure-cooldown map, and cumulative service metrics. Existing `evictFundamentalCache` clears the LRU and failure cooldown (plus underlying store/service cache) but does not clear the in-flight map or reset metrics. Therefore it is not a complete per-run replay reset; separate fresh child processes remain the safest isolation boundary unless a dedicated test-only factory is introduced.
- Fundamental orchestration calls the singleton `defaultIndianStockDataService` for Screener fundamentals and NSE/BSE quote. Some lower-level BSE helpers accept `fetchImpl`, but the recommendation's service call does not expose a full provider injection contract. `fetchTrustedIndianFundamentals` also performs direct fetch operations.
- Stock-news path uses module-level RSS parser and external Google News RSS/BSE announcement paths; it is not part of the recommendation scoring function's direct call path, but the daily scanner enrichment can swallow failures. It must be separately guarded if the replay scope includes the full daily scanner rather than recommendations alone.
- No replay/factory/cache-reset test files are present in `server/`; existing `recommendedStocksCounts.test.ts` only validates the count-summary helper and is not an end-to-end recommendation replay.
- No scoring, ranking, threshold, selection, or UI behavior changed. Module 12 remains OPEN. The implementation seam must be a coordinated test-only dependency factory or isolated child-process harness, not an incomplete cache clear or a helper-only snapshot test.


---

## Current handover — Turnaround Top audit (2026-12-13)

> This is the latest active workstream recorded at the user's direction. It supersedes older scope notes above only for the current conversation/workstream; historical NSE V8 records remain intact. Do not silently switch back to Module 12 or another module.

### Work identity and guardrails
- Active module: **Turnaround Top** (implementation is in the U-Turn / Turnaround Top code path).
- Audit opened: **2026-12-13**.
- Current phase: **READ-ONLY AUDIT / FINDINGS REGISTER**.
- User instruction: continue one module at a time; keep a persistent reminder of what audit was started, what was found, what remains to fix, and what has actually been completed.
- No feature additions. No formula, threshold, strategy, or stock-selection rule changes without explicit user approval.
- Do not mark a finding fixed merely because it was identified or documented.
- No production code fix has been made in this audit checkpoint. No tests have been run in this checkpoint. No implementation PR/merge or Google AI Studio sync has been completed for these findings.
- Continue Turnaround Top until its audit and agreed fixes/verification are complete; do not jump to another module without recording and closing this workstream.

### Status summary
- Audit: **IN PROGRESS**.
- Findings logged: **8**.
- Fixes started: **0**.
- Fixes completed: **0**.
- Regression tests run for these findings: **0**.
- Verified / merged / Google AI Studio synced: **0**.
- Important distinction: the earlier code inspection and test-file reading are audit evidence only; they are not a test execution or a fix.

### Findings and pending remediation register

| ID | Finding / evidence | Required follow-up | Status |
|---|---|---|---|
| TT-01 | EPS fallback can use two-quarter or one-quarter annualized EPS when TTM EPS is unavailable/non-positive. UI currently labels the value “Effective TTM EPS”, which can misrepresent the basis. | Expose/label the actual EPS basis and source; add regression cases for negative TTM and annualized fallbacks. Do not change valuation formula without approval. | FOUND — FIX NOT STARTED |
| TT-02 | Positive manual EPS and/or Peak PE override can bypass the normal quarterly EPS-jump gate. | Audit intended override semantics; make manual/scenario status explicit in displayed evidence and test gate behavior. Any rule change requires user approval. | FOUND — FIX NOT STARTED |
| TT-03 | EPS values can come from different source paths; TTM fields may be populated from Screener while quarterly EPS selection can use a trusted-source selector. Merge/fallback behavior can retain older EPS values while refresh timestamps advance. | Trace per-field source, reporting period, freshness and fallback; add provenance/freshness display and tests so stale retained values are not presented as newly refreshed. | FOUND — FIX NOT STARTED |
| TT-04 | Corporate-action seam normalization is used in the backtest path, but the inspected Turnaround Top history/evaluation path passes raw Bhavcopy history directly and has no verified split/bonus adjustment metadata. | Trace all Turnaround Top history inputs and corporate-action coverage; design regression cases for verified split/bonus seams and unverified discontinuities. Do not adjust production prices until the safe integration and expected behavior are agreed. | FOUND — FIX NOT STARTED |
| TT-05 | Zone-touch scan includes `close >= zoneLow`, so a close well above the zone high can count as the first zone touch even when the candle does not intersect the zone. | Add cases for gap-up entirely above the band, wick intersection, and ordinary in-band touch; review touch semantics before changing logic. | FOUND — FIX NOT STARTED |
| TT-06 | `CONFIRMED_TOP` status can be reached through trigger + latest-close conditions even when `subsequentTopPass` remains false because that gate specifically requires at least one `TOP_REJECTION`. | Reconcile status, gate, verdict and UI wording; add tests for trigger followed by a small decline without a rejection-labelled session. Preserve existing intended strategy semantics pending approval. | FOUND — FIX NOT STARTED |
| TT-07 | Existing `server/uturn.test.ts` inspection found no dedicated coverage for several important Turnaround Top edge cases (above-zone gap-up, gap-up rejection, rejection without trigger, small decline after trigger, negative TTM fallback, split-adjusted peak PE, override provenance, and incomplete history). | Add focused regression tests for each accepted behavior; run focused tests, full tests, typecheck/lint/build as applicable. Test-file inspection is not test execution. | COVERAGE GAP — TESTS NOT STARTED |
| TT-08 | No verified stock-level historical replay / impact study has yet established how often the identified conditions affect real symbols or statuses. | Build a reproducible, source-pinned historical replay using actual retained data and corporate-action evidence; record affected symbols/dates and false-positive/false-negative outcomes. Do not invent sample outcomes. | NOT VERIFIED |

### Evidence locations already inspected
- `server/uturn.ts`: EPS annualization / effective EPS / Peak PE / zone-touch / trigger / rejection / status calculations.
- `server/nsePipeline.ts`: Turnaround Top evaluation receives the raw per-symbol history and fundamentals fields; inspected merge/fallback behavior.
- `server/indianFundamentals.ts`: quarterly EPS parsing and TTM EPS source construction.
- `server/liveFetcher.ts`: Bhavcopy archive ordering and validation path.
- `server/corporateActionSeam.ts` and `server/backtester.ts`: corporate-action seam detection/adjustment exists in the backtest path; Turnaround Top integration was not found in the inspected path.
- `server.ts`: Turnaround Top API route and conditional live-fundamentals refresh / override handling.
- `src/components/UTurnStrategyMonitor.tsx`: EPS/PE labels, override controls and target display.
- `src/types/trading.ts`: Turnaround Top response type does not currently expose complete EPS provenance fields.
- `server/uturn.test.ts`: existing test coverage inspected; tests were not executed.

### Source revisions recorded during this audit
- `server/uturn.ts`: `97646b877c045b0b656282e70942dc9819254e77`
- `server/uturn.test.ts`: `aae96a70194be590716d3b4324f4952436959964`
- `server/nsePipeline.ts`: `9ad087a0ab315129457a85dc8ab4d88e231c5a97`
- `server/indianFundamentals.ts`: `fd25b5cb15067795dbd2dc48294101aaadf00821`
- `server/liveFetcher.ts`: `c77a853d582eb772ed37590fd2cfdcb7abf70067`
- `server.ts`: `50eb1b92ac008dc3ce16675936ebeb7b81218b8e`

### Next exact step
1. Continue the same Turnaround Top module with UI consistency audit: compare backend `status`, `subsequentTopPass`, trigger/touch dates and counts against the UI labels, badges, gates and verdict text.
2. Add every newly discovered issue to this register with a unique TT ID and evidence location.
3. After audit findings are complete, prepare a proposed fix checklist. Do not implement strategy/formula/threshold changes without explicit approval.
4. For each approved fix, record the exact source commit, focused test result, full CI result, merge SHA, and Google AI Studio sync confirmation separately.
5. At the start of a later chat, read this section first and resume from the “Next exact step”; do not restart completed inspection without a source change or a specific reason.



### Module Turnaround Top — UI Status / Gates / Verdict consistency audit (2026-12-13)

- Inspected current UI source `src/components/UTurnStrategyMonitor.tsx` (blob SHA `cce32c466c4d2ef4eed6d99ec07e8f8e2e68e8d1`), current type `src/types/trading.ts` (blob SHA `60ab7049586971969863e40e3765bf621907f823`), and evaluator `server/uturn.ts` (blob SHA `97646b877c045b0b656282e70942dc9819254e77`).
- Confirmed response type contains `zoneTouchDate` and `gates.subsequentTopPass`, but the current UI panel does not directly render either field. The UI shows `triggerDate` beside RVOL and displays a “Subsequent Distribution” count as `rejectedSessionsCount/subsequentSessionsCount`; its sublabel is “Follow-through confirmation”. This means the user sees a count, but not the explicit backend subsequent gate result (PASS / FAIL / N/A), nor a dedicated zone-touch date in that summary panel.
- UI status banner uses `verdictLabel` / `verdictDetail` and its color is based on `status`. The subsequent distribution count color is also selected from `status`, not from `gates.subsequentTopPass`. Therefore, in the already identified state where `status === CONFIRMED_TOP` but `gates.subsequentTopPass === false`, the count can be red while the underlying explicit follow-through gate is false; no separate gate outcome is exposed to explain the difference.
- New finding **TT-09**: UI omits explicit `subsequentTopPass` and dedicated `zoneTouchDate` display while labelling the count “Follow-through confirmation”. Required follow-up: display the actual gate as PASS / FAIL / N/A, show the zone-touch date and trigger date distinctly, and keep the status/verdict explanation consistent with the gate. This is a UI transparency / observability correction; do not alter backend trading logic or gate semantics without user approval.
- No code changes made. No tests run. This was source inspection only.
- Updated audit count: **9 findings logged (TT-01 through TT-09); 0 fixes started; 0 fixes completed; 0 tests run for these findings**.
- Next exact step: inspect the rest of the Turnaround Top UI chart/session table and API response mapping to confirm every backend session action/date/count is faithfully represented, including any missing rows or misleading labels. Then consolidate the complete proposed fix checklist before implementation approval.


### Module Turnaround Top — session table / chart / API mapping audit (2026-12-13)

- Inspected `src/components/UTurnStrategyMonitor.tsx` (current inspected blob SHA `cce32c466c4d2ef4eed6d99ec07e8f8e2e68e8d1`), `src/types/trading.ts` (SHA `60ab7049586971969863e40e3765bf621907f823`), `server/uturn.ts` (SHA `97646b877c045b0b656282e70942dc9819254e77`), and `server.ts` route `GET /api/stock/:symbol/uturn-top`.
- API mapping check: route returns `nsePipeline.getTurnaroundTopEvaluation(...)` directly as JSON; no intervening transformation/remapping was found in this route. UI fetch parses that response as `TurnaroundTopEvaluation`. No field mapping loss was identified in the inspected route.
- Session table check: `subsequentSessions` includes the touch-day row plus later sessions; UI reverses it to newest-first and marks the oldest row (the original first/touch row) as “(Touch)”. This indexing is consistent with backend construction and the count calculation excludes the touch row via `slice(1)`. PASS for touch-row marker / count orientation.
- Chart check: chart points are mapped by date and color-coded for `TOP_REJECTION`, `TOP_TRIGGER`, `TOP_BREAKOUT`, `TOP_ZONE`; pre-touch points are `PRE_TOP`. The chart labels only first, middle and last dates. No data transformation mismatch was identified in the inspected chart mapping.
- New finding **TT-10**: session table delivery cell color uses only `s.delivPer < 50` for red; otherwise green. Backend low-delivery logic is broader: `delivPer < 50 OR delivPer <= priorAvgDeliv - 5`. Therefore a delivery value at/above 50% that is at least 5 percentage points below that session's prior average can satisfy backend low-delivery logic while UI colors it green. Required follow-up: expose per-session comparison baseline / low-delivery boolean in response or otherwise render the actual backend classification; do not recompute with a different threshold in UI.
- New finding **TT-11**: table action label for `TOP_ZONE` is always “In Top Zone”, but backend can assign `TOP_ZONE` when a bar is not actually in the band (for example, a close above the band can satisfy the current broad touch scan while not intersecting the band and does not meet the breakout-delivery branch). This can misdescribe the session. Required follow-up: make the action classification and UI label distinguish an actual in-band candle from a touch candidate / above-zone non-breakout state. Coordinate with TT-05; do not change touch semantics without approval.
- Existing `breakoutSessionsCount` is present in response but not displayed in the summary; breakout rows are individually labelled in the session table. Record as a UI visibility improvement to assess in the final fix checklist, not a separate confirmed logic defect.
- No code changes made. No tests run. This was source inspection only.
- Updated register: **11 findings (TT-01 through TT-11); 0 fixes started; 0 fixes completed; 0 tests run**.
- Next exact step: inspect data semantics for per-session RVOL and delivery baselines, including missing/null values and calendar-session alignment, to ensure the values displayed in each row are the exact values used by the evaluator. Then finish the Turnaround Top audit and consolidate the fix plan.


### Module Turnaround Top — per-session RVOL / delivery baseline audit (2026-12-13)

- Inspected `server/uturn.ts` (SHA `97646b877c045b0b656282e70942dc9819254e77`) and `server/technicalIndicators.ts` (SHA `b3ecc43efdd55dc9a2dc9f9749a31bc70aeb0adb`).
- RVOL path: Turnaround Top builds an NSE trading-session calendar via `resolveUturnMarketSessionDates()`, calls `calculateMarketAlignedRvolSeries(history, marketSessionDates, 20)`, and maps results by date. The technical indicator aligns volume across the full NSE session grid; missing dates become null, conflicting duplicate-date volume invalidates that date, zero current volume returns null, and any missing/invalid prior session in the 20-session window keeps RVOL null. This is conservative and calendar-aligned; PASS by source inspection. No test execution performed in this step.
- Delivery baseline path differs: `avgDelivSeries` averages available non-null `delivPer` values from up to the prior 20 valid symbol rows, excludes null values, and returns null only if fewer than two valid prior values exist. It does not use the NSE calendar grid or require 20 valid observations.
- New finding **TT-12**: backend/UI call this value “20D Avg” even when the average may be based on fewer than 20 prior delivery observations (minimum two) and may span more than 20 market sessions if symbol rows are missing. Required follow-up: expose the actual sample count and baseline window/as-of date; label partial baselines accurately and decide an explicit data-sufficiency rule with user approval before changing calculation behavior. Do not silently change thresholds or formula.
- Combined with TT-10, per-session delivery classification is not fully auditable in UI because the baseline used for each row is not returned/displayed; the user cannot verify why a delivery >=50% may still qualify as “low” relative to prior average.
- No code changes made. No tests run. Source inspection only.
- Updated register: **12 findings (TT-01 through TT-12); 0 fixes started; 0 fixes completed; 0 tests run**.
- Next exact step: inspect source-field construction for each DailyBhavRow (volume, delivery quantity, delivery percentage, duplicate/conflict handling and series selection) on the Turnaround Top pipeline, then consolidate all findings into a final proposed remediation checklist. Preserve the current strategy rules unless the user explicitly approves a rule change.


### Module Turnaround Top — Bhavcopy source-field and series integrity audit (2026-12-13)

- Inspected `server/nsePipeline.ts` parser `parseBhavcopyFileIntoHistory()` (blob SHA `9ad087a0ab315129457a85dc8ab4d88e231c5a97`), parser helpers in the same file, and the Turnaround Top evaluator path.
- Source-field parsing observed:
  - OHLC / previous close / average price: positive finite values only; invalid or zero values become null.
  - Total traded quantity, turnover and trades: finite non-negative values only; invalid values become null.
  - Delivery quantity: finite non-negative values only; invalid values become null.
  - Delivery percentage: finite values in the inclusive 0..100 range only; out-of-range values become null.
  - Unknown series rows retain price/volume fields but delivery quantity and percentage are deliberately nulled.
- Series handling observed: mainboard EQ/BE/BZ are accepted into history; EQ is the eligible mainboard series elsewhere in scanner qualification. Conflicting board evidence (e.g. multiple board series or board plus unsupported series) is marked as a conflict. Exact duplicate EQ rows are ignored; materially different same-date EQ duplicates invalidate the daily bar and null all fields. When an EQ row is already present, a later non-UNKNOWN non-EQ row is ignored. This is protective behavior by source inspection.
- New finding **TT-13**: parser validates delivery quantity and delivery percentage independently, but the inspected path does not reconcile `DELIV_QTY` against `TTL_TRD_QNTY` and `DELIV_PER` (e.g. check that the reported percentage is consistent with delivery quantity / traded quantity within the source's rounding tolerance, or that delivery quantity does not exceed traded quantity). Therefore individually plausible but mutually inconsistent source fields could still enter history and feed the Turnaround Top delivery trigger. This is a data-integrity gap to verify against official NSE file conventions and representative raw rows before deciding a safe validation rule; do not silently discard data or alter trigger thresholds.
- Scope note: the audit has inspected the parser and evaluator source but has not replayed actual retained Bhavcopy files or compared source rows to official NSE originals. No real-world mismatch is claimed.
- No code changes made. No tests run. Source inspection only.
- Updated register: **13 findings (TT-01 through TT-13); 0 fixes started; 0 fixes completed; 0 tests run**.
- Next exact step: inspect the actual Bhavcopy archive files available in the repository/runtime and the corresponding official NSE schema/rounding conventions, if available, to determine whether TT-13 is an actual data defect or a missing defensive validation. Then consolidate Turnaround Top findings and proposed fixes without changing any strategy rule.


### Module Turnaround Top — retained Bhavcopy sample verification / TT-13 status (2026-12-13)

- Inspected the repository archive at `data/cache/delivery/`: **220 daily `sec_bhavdata_full_*.csv` files** are present (plus one delivery-streak state CSV). The sampled retained archive dates included 2026-01-21, 2026-07-07 and latest 2026-12-11.
- Read actual CSV rows from those three retained files, using their header columns `TTL_TRD_QNTY`, `DELIV_QTY`, and `DELIV_PER`. Checked **7,572 EQ rows** in total.
- Sample verification results:
  - No EQ row had `DELIV_QTY > TTL_TRD_QNTY`.
  - No sampled EQ row had missing delivery quantity or percentage.
  - No row differed from `DELIV_QTY / TTL_TRD_QNTY * 100` by more than 0.015 percentage points.
  - Maximum observed absolute difference was approximately 0.005 percentage points, consistent with `DELIV_PER` being rounded to two decimal places.
- Official NSE All Reports page confirms that NSE publishes a Security-wise Delivery Positions report; the sampled full-bhavcopy columns are consistent with the expected delivery ratio. However, this was a sample check against the repository's retained archive, **not a byte-for-byte comparison against separately downloaded official NSE originals**, and it does not cover all 220 files.
- **TT-13 status refined:** no actual mismatch demonstrated in the 7,572 sampled EQ rows. Keep TT-13 as a **provisional defensive-validation / broader archive verification item**, not a confirmed production defect. Do not implement an extra parser rejection rule based only on the earlier hypothetical example.
- Read `scripts/sync-bhavcopy-archive.ts`: the archive workflow calls `syncLatestBhavcopiesCatchup(45, { minSessions: 200 })`, audits recent continuity, and prunes to the latest 220 sessions only after recent continuity is complete and the retention guard passes. This supports the intended retention flow by source inspection; the workflow was not executed in this audit step.
- No production code changes. No tests run. No direct official-vs-archive file comparison executed.
- Updated evidence status: **13 findings total; TT-13 downgraded to provisional; 0 fixes started; 0 fixes completed; 0 tests run**.
- Next exact step: consolidate TT-01..TT-13 into a prioritized remediation checklist, separating confirmed UI/data-provenance defects from logic-semantics questions and provisional items. Then identify the exact tests required for each accepted fix. Do not begin fixes or alter any formula/threshold until the audit review and required approvals are complete.


### Module Turnaround Top — consolidated remediation checklist (2026-12-13)

This checklist consolidates TT-01 through TT-13. It is a planning record only; no implementation or strategy change is authorized by this entry.

#### A. First-priority data truth / provenance work
1. **TT-03 — EPS source and freshness provenance:** expose the source, reporting period, basis and field-level freshness for quarterly EPS and TTM EPS; distinguish newly fetched values from retained fallback values. Tests: source precedence, mixed-source fields, stale retained EPS with refreshed profile timestamp, missing current filing.
2. **TT-01 — EPS basis label:** UI must not call a one-quarter/two-quarter annualized fallback “TTM EPS”. Expose the actual basis. Tests: positive TTM, two-quarter annualized fallback, one-quarter annualized fallback, all unavailable/non-positive. Do not change valuation math without approval.
3. **TT-12 — delivery average sample disclosure:** expose the actual number of prior valid delivery observations used and avoid implying a full 20-observation sample when fewer were used. Any minimum-sample behavior change requires explicit approval. Tests: 2 valid values, 19 valid values, 20 valid values, null gaps, missing stock sessions.
4. **TT-10 — delivery status presentation:** show the actual backend low-delivery classification/baseline, not a UI color rule based only on delivery <50%. Tests: delivery <50%; >=50% but >=5pp below baseline; exactly at the baseline boundary; null delivery/baseline.
5. **TT-13 — provisional only:** no parser change until a broader retained-archive scan and direct official NSE source comparison establish a real inconsistency. Existing three-file sample (7,572 EQ rows) was internally consistent to two-decimal rounding.

#### B. Evaluator semantics requiring careful review
6. **TT-05 — zone touch boundary:** correct or explicitly define the above-zone close condition. Tests: full gap above band with no wick intersection; wick-only intersection; close inside band; close below band.
7. **TT-06 — status versus subsequent gate:** make status, explicit gate and verdict consistent without silently changing the strategy. Tests: trigger + small decline but no rejection action; trigger + rejection; breakout after touch; no trigger + rejection.
8. **TT-02 — manual override semantics:** show manual/scenario override provenance and test whether override should bypass the EPS-jump gate. Any behavior change requires explicit approval. Tests: EPS-only override; PE-only override; both; no override; non-positive/invalid override.
9. **TT-04 — corporate-action seams:** Turnaround Top currently receives raw Bhavcopy history in the inspected path; design a safe verified split/bonus adjustment integration only after data lineage and official corporate-action evidence are established. Tests: verified split; verified bonus; unverified discontinuity; no action; backtest parity. Do not adjust prices using unverified guesses.
10. **TT-11 — action label semantics:** distinguish a true in-band candle from a touch-candidate / above-zone non-breakout session. Coordinate with TT-05; tests should cover each action state.

#### C. UI transparency / evidence / validation
11. **TT-09 — gate and dates:** display PASS/FAIL/N/A for the subsequent gate and show zone-touch date separately from trigger date. Test null gate, pass, fail, and touch without trigger.
12. **TT-07 — regression coverage:** add the missing edge-case tests listed above before accepting logic changes. Existing test source inspection is not test execution.
13. **TT-08 — historical replay:** after agreed semantics and data provenance are fixed, run a reproducible replay on retained real data; record affected symbols, dates, and false-positive/false-negative examples. Do not infer impact from hypothetical cases.

#### Required validation sequence for any accepted implementation
- Focused unit tests for the changed evaluator/parser/UI mapping.
- Existing Turnaround Top / U-Turn test suite.
- Typecheck and lint.
- Full test suite and production build.
- Inspect generated API payload and UI output for representative PASS / FAIL / N/A / insufficient-data cases.
- Re-run the retained-data replay for affected dates where relevant.
- Only then mark a finding fixed; merge to `main` after checks pass, verify the merged commit, and separately confirm Google AI Studio sync with the user.

#### Current gate
- Audit findings: TT-01..TT-13 (13 total; TT-13 provisional).
- Production fixes started/completed: **0 / 0**.
- Tests run for these findings: **0**.
- No strategy/formula/threshold changes authorized.
- Next: finish the read-only audit by confirming the full delivery archive date/file integrity and then present this prioritized checklist for implementation sequencing. One module remains active: Turnaround Top.


### Module Turnaround Top — full retained archive file/date integrity check (2026-12-13)

- Enumerated all files in `data/cache/delivery/` and checked the 220 expected daily `sec_bhavdata_full_DDMMYYYY.csv` files against `data/inputs/nse_trading_calendar.json`.
- Archive coverage from **2026-01-21 through 2026-12-11**: **220 files present / 220 expected NSE sessions** in that interval.
- Missing expected sessions: **0**. Unexpected/non-session dates: **0**. Duplicate filename dates: **0**. Zero-byte daily CSVs: **0**. File sizes were all non-zero (approximately 349 KB to 408 KB).
- This confirms filename/date coverage and non-empty file presence against the repository's current NSE calendar. It does not prove every CSV's contents are authentic or internally correct; only the three-file / 7,572-EQ-row delivery arithmetic sample described above was checked.
- **Archive date/file continuity: PASS by repository metadata and calendar comparison.** No production changes or test runs.
- Audit register now contains the consolidated remediation checklist. Current status remains 13 findings (TT-13 provisional), 0 fixes, 0 tests run. Next: present the consolidated findings and then, after the user's direction, proceed with non-rule-changing remediation one item at a time. No other module is to be started before Turnaround Top is resolved.


### TT-01 — completed data-flow trace (read-only; 2026-12-13)

- Located the UI owner: `src/components/UTurnStrategyMonitor.tsx` (TOP strategy view).
- UI currently labels the automatic/manual EPS field **“Effective TTM EPS (₹)”** at approximately line 1900. The value displayed as the placeholder is `topData.effectiveEps`; manual entry is sent as query parameter `effectiveEps`.
- The same UI presents `topData.effectiveEps × topData.peakPeRatio = topData.topTargetPrice`, but does not identify whether the EPS came from reported TTM, two-quarter annualization, one-quarter annualization, or manual override.
- API route `server.ts` `/api/stock/:symbol/uturn-top` parses `effectiveEps` and `peakPeRatio` query overrides and passes them to `nsePipeline.getTurnaroundTopEvaluation()`.
- `server/nsePipeline.ts` method `getTurnaroundTopEvaluation()` supplies quarterly EPS, periods, TTM EPS, and trailing PE from the stored fundamentals record; it does not add a per-value source/basis/provenance field to the evaluator options.
- `src/types/trading.ts` `TurnaroundTopEvaluation` currently exposes `epsQPrev`, `epsQCurr`, `epsTtmPrev`, `epsTtmCurr`, `effectiveEps`, `liveTrailingPE`, `peakPeRatio`, and target/zone values, but no `effectiveEpsBasis`, override flag, source, or filing period for the effective value.
- Backend calculation already confirmed in `server/uturn.ts`: automatic effective EPS precedence is positive two-quarter annualized EPS, then positive TTM EPS, then positive latest-quarter annualized EPS; manual effective EPS overrides that selection. Therefore the UI label “Effective TTM EPS” is not reliably true for all calculation paths.
- **TT-01 confirmed as a UI/data-provenance mismatch.** Safe remediation proposal (not implemented): expose a descriptive basis enum and manual-override flag in the evaluation payload, and render the label dynamically (e.g. Reported TTM EPS / 2-quarter annualized EPS / 1-quarter annualized EPS / Manual override). Preserve all calculation precedence and formulas.
- No code changes made. No tests run. No formulas, thresholds, or stock-selection rules changed.



### TT-01 — precise metadata and regression-test plan (read-only; 2026-12-13)

- Rechecked current source blobs before planning:
  - `server/uturn.ts` SHA `97646b877c045b0b656282e70942dc9819254e77`
  - `src/types/trading.ts` SHA `60ab7049586971969863e40e3765bf621907f823`
  - `src/components/UTurnStrategyMonitor.tsx` SHA `cce32c466c4d2ef4eed6d99ec07e8f8e2e68e8d1`
  - `server/uturn.test.ts` SHA `aae96a70194be590716d3b4324f4952436959964`
- Confirmed the exact automatic `effectiveEps` precedence in the current implementation:
  1. Positive `customEffectiveEps` (manual EPS override).
  2. Positive `twoQAnnualized = (epsQPrev + epsQCurr) * 2`.
  3. Positive reported `epsTtmCurr`.
  4. Positive `latestQAnnualized = epsQCurr * 4`.
  5. Otherwise null.
- Important distinction: `baselineTtmEps` has a different precedence (reported TTM first, then two-quarter annualized, then latest-quarter annualized, then manual EPS fallback). It is used in automatic Peak-PE derivation, not as the selected `effectiveEps`. TT-01 metadata must describe `effectiveEps` using its own precedence and must not conflate these two values.
- Proposed additive response metadata (not implemented):
  - `effectiveEpsBasis`: `MANUAL_OVERRIDE` | `TWO_QUARTER_ANNUALIZED` | `REPORTED_TTM` | `LATEST_QUARTER_ANNUALIZED` | `UNAVAILABLE`.
  - `isManualEffectiveEpsOverride`: true only when a valid positive `customEffectiveEps` was actually selected.
  - Basis is selected from the same predicates/order as the existing `effectiveEps` expression; do not duplicate or subtly alter the arithmetic.
- UI proposal (not implemented): replace the static “Effective TTM EPS” caption with a basis-aware caption. For example: “Manual EPS Override”, “2-Quarter Annualized EPS”, “Reported TTM EPS”, “1-Quarter Annualized EPS”, or “Effective EPS Unavailable”. Keep the numeric input and target calculation unchanged.
- Override edge case: a Peak-PE-only manual override sets the existing combined `hasCustomOverride` gate, but does **not** make EPS manual. The EPS basis flag must remain the automatic EPS basis and `isManualEffectiveEpsOverride` must remain false. The separate EPS-jump-gate behavior remains TT-02 and is not to be changed as part of TT-01.
- Regression cases required before marking TT-01 fixed:
  1. Positive two-quarter annualized EPS and positive reported TTM both present → basis is `TWO_QUARTER_ANNUALIZED` (current effective-EPS precedence).
  2. Two-quarter annualized value non-positive, reported TTM positive → `REPORTED_TTM`.
  3. Two-quarter annualized and reported TTM unavailable/non-positive, latest quarter positive → `LATEST_QUARTER_ANNUALIZED`.
  4. Valid positive manual EPS override → `MANUAL_OVERRIDE`, with displayed effective value equal to the override.
  5. No valid positive candidate and no manual override → `UNAVAILABLE`.
  6. Peak-PE-only override → automatic EPS basis remains unchanged; manual EPS flag false.
  7. Existing target-price identity remains `effectiveEps * peakPeRatio`; all prior numeric outputs remain unchanged for the same inputs.
- Existing test file contains a Turnaround Top test for the 2-quarter run-rate / baseline-PE distinction, but the above basis metadata cases are not currently covered in the inspected test source.
- Scope boundary: TT-01 only. No source code or test code changed; no tests, typecheck, lint, full suite, or build run. No formula, threshold, or stock-selection rule changed.
- Audit status remains **13 findings (TT-13 provisional), 0 production fixes started, 0 production fixes completed, 0 tests run**. Next: finish read-only review of Turnaround Top's API/UI data representation and confirm no additional missing EPS/PE basis display before proposing the final TT-01 implementation sequence.


### TT-01 — additional UI/API wording check (read-only; 2026-12-13)

- Rechecked the API route and valuation display after the basis plan:
  - `server.ts` route comment describes the evaluator as “Effective TTM EPS * Peak PE”; this is an internal comment, but it repeats the same inaccurate assumption.
  - The UI reset button is labelled “Live TTM EPS / PE”. It clears both manual input fields and returns to the backend's automatic selection; that automatic EPS may be two-quarter annualized, reported TTM, or latest-quarter annualized. “Live TTM” therefore overstates what the reset action guarantees.
  - The target-price line correctly displays the actual arithmetic `effectiveEps × peakPeRatio = topTargetPrice`; retain this numeric identity, but pair it with the EPS-basis label and, separately if desired, the Peak-PE basis. Do not infer the Peak-PE basis from the EPS basis.
- TT-01 implementation checklist now includes:
  1. Basis-aware EPS caption.
  2. Basis-aware reset wording (e.g. “Reset to automatic EPS / PE” rather than “Live TTM”).
  3. Correct the misleading API source comment.
  4. Keep target-price arithmetic and all existing valuation behavior unchanged.
- No code or test changes made; no tests run. Audit remains 13 findings (TT-13 provisional), 0 production fixes started/completed, 0 tests run. Turnaround Top remains the only active module.


### TT-03 — EPS field-level source and freshness trace (read-only; 2026-12-13)

- Rechecked current source blobs:
  - `server/indianFundamentals.ts` SHA `fd25b5cb15067795dbd2dc48294101aaadf00821`
  - `server/nsePipeline.ts` SHA `9ad087a0ab315129457a85dc8ab4d88e231c5a97`
  - `src/types/trading.ts` SHA `60ab7049586971969863e40e3765bf621907f823`
  - `server/fundamentalProvenance.test.ts` SHA `5d563341f2cd8813b7a78872eb49a9ee0837f567`
- Quarterly EPS source selection:
  - `selectLatestEpsSource()` chooses the newest valid reporting period across Screener.in, BSE Official Filing, and NSE XBRL; same-period tie priority is Screener, then BSE, then NSE.
  - Current and prior quarterly EPS are selected as a pair from the same source/period snapshot.
  - Existing tests already cover newest-period selection, same-source current/prior pairing, same-period tie behavior, invalid dates, and non-finite EPS.
- TTM EPS source path:
  - The assembled `IndianFundamentalsPayload` assigns `epsTtmCurr` and `epsTtmPrev` only from `scr?.epsTtmCurr` / `scr?.epsTtmPrev`.
  - BSE and NSE XBRL may supply the selected quarterly EPS pair, but the payload does not select/attach their TTM EPS to these fields.
  - The payload's aggregate `sources` and `source` strings list available providers; they do not identify which provider supplied each EPS field.
- Provenance loss:
  - The selected quarterly source object is reduced to numeric `epsCurr`, `epsPrev`, and their period strings; `selectedEps.source` is not retained in the payload.
  - `FundamentalProfile` has general `source`, `fundamentalSources`, `financialPeriodEnd`, and `lastUpdatedUtc`, but no separate `epsCurrSource`, `epsPrevSource`, `epsTtmCurrSource`, `epsTtmPrevSource`, per-field retrieval timestamp, or TTM-specific reporting period.
  - Consequently a profile can say multiple sources are present without showing which one supplied the EPS values used by Turnaround Top.
- Retained-value merge:
  - `nsePipeline.ts` merges EPS using nullish fallback (e.g. `rec.epsCurr ?? baseForMetrics.epsCurr`, and the same pattern for TTM EPS). This intentionally retains an older non-null EPS when a refresh does not supply a replacement.
  - In the same merged profile, `lastUpdatedUtc` is updated from `rec.fetchedAtUtc` / `rec.asOfDate` even when an individual EPS field falls back to the prior profile value. Thus `lastUpdatedUtc` is a profile refresh timestamp, not proof that every EPS field was refreshed at that time.
  - The existing freshness classification uses a best reporting-period date and profile-level source context; it does not establish per-EPS-field age.
- Existing test coverage is useful for source-selection integrity but does not cover persistence of per-field EPS provenance through payload assembly and nullish merge, nor stale retained EPS beside a newer profile refresh timestamp.
- **TT-03 remains a confirmed field-level provenance/freshness transparency gap.** This inspection does not prove a particular live stock currently has stale EPS; it proves the response model cannot distinguish refreshed EPS from a retained fallback value or identify the supplying source per field.
- Safe follow-up proposal (not implemented): retain source, period, reporting basis, and field-level fetched/retained status for quarterly EPS and TTM EPS separately; ensure profile refresh timestamps are not presented as EPS field refresh timestamps. Keep all existing source-selection and fallback behavior unchanged unless separately approved.
- No production code or tests changed; no tests run. Audit remains **13 findings (TT-13 provisional), 0 production fixes started, 0 production fixes completed, 0 tests run**.


### TT-14 — Quarterly EPS Valuation panel target diverges from Turnaround Top evaluator (confirmed; 2026-12-13)

- Additional UI review found `src/components/QuarterlyEpsValuationPanel.tsx` independently computes its own EPS and Top target instead of displaying the evaluator's selected `effectiveEps`.
- Current panel behavior:
  - `effectiveTtmEps` selects positive reported TTM first, then positive 2-quarter annualized EPS, then positive latest-quarter annualized EPS.
  - `activeTopTarget` selects `topTarget2Q ?? topTargetTtm`; despite calculating `topTargetLatestQ`, it does not use that value as a final fallback.
  - The panel's Peak-PE estimate uses the TTM-first `effectiveTtmEps`.
- Turnaround Top backend behavior (TT-01 trace):
  - Automatic `effectiveEps` selects positive 2-quarter annualized EPS first, then positive reported TTM EPS, then positive latest-quarter annualized EPS.
  - The backend target uses that selected EPS multiplied by its Peak-PE value.
- Confirmed divergence scenario: if both quarterly EPS values are unavailable/incomplete for 2-quarter annualization, reported TTM EPS is non-positive/unavailable, and latest-quarter EPS is positive, the backend can calculate a latest-quarter annualized target while this panel's `activeTopTarget` remains null. The panel computes `topTargetLatestQ` but omits it from the active-target fallback chain.
- Additional potential display divergence: when both positive TTM and positive 2-quarter annualized EPS exist, the panel's displayed `effectiveTtmEps`/Peak-PE basis is TTM-first while its active target is 2-quarter-first. This can make the panel's separate target math and selected EPS basis appear inconsistent; verify the exact rendered labels before remediation.
- This is a separate UI/backend consistency finding, not a proposed strategy change. Do not silently add the latest-quarter fallback or unify formulas during audit; first establish the intended authoritative source and whether the panel is informational or used by another decision flow.
- Recommended safe remediation after audit approval: have the panel consume the same backend evaluation payload/basis metadata rather than maintain a second independent selector; if that is not possible, explicitly label its separate scenario values and reconcile all fallbacks with tests. Preserve existing calculation and stock-selection rules unless the user explicitly approves a rule change.
- No production code or tests changed; no tests run. Audit total is now **14 findings (TT-13 provisional), 0 production fixes started, 0 production fixes completed, 0 tests run**. Turnaround Top remains the only active module.


### TT-14 — correction after full expression trace (2026-12-13)

- **Previous TT-14 claim is withdrawn as incorrect.** The earlier note said the Quarterly EPS Valuation panel omitted Latest-Quarter ×4 as an active-target fallback. That statement missed the indirect fallback through `effectiveTtmEps`.
- Re-read of `QuarterlyEpsValuationPanel.tsx` confirms:
  - `effectiveTtmEps` = positive reported TTM EPS, else positive 2-quarter annualized EPS, else positive latest-quarter annualized EPS.
  - `topTargetTtm` is calculated from `effectiveTtmEps`, so it can in fact represent a 2Q or latest-quarter annualized fallback despite its variable name.
  - `activeTopTarget = topTarget2Q ?? topTargetTtm`; therefore positive 2Q annualized EPS takes priority, otherwise the fallback chain remains available through `topTargetTtm`.
  - This automatic target selection is consistent with the backend's automatic effective-EPS precedence (2Q first, then reported TTM, then latest-quarter annualized). No missing latest-quarter target fallback is established.
  - The Peak-PE helper's TTM-first baseline is also consistent with the backend's separate baseline-TTM EPS precedence. The two selectors serve different purposes and should not be conflated.
- The panel is rendered from `StockDetailView.tsx` and is an explanatory valuation/strength card; it is not passed into the scanner's stock-selection evaluator as an input. It can still influence manual interpretation, so its displayed labels must be accurate.
- TT-14 status: **WITHDRAWN — no proven calculation divergence on the claimed fallback path.** Do not implement a fallback change on this basis. The prior TT-14 entry above is retained as audit history; this correction supersedes it.

### TT-15 — Valuation panel labels do not identify the selected EPS basis (confirmed; 2026-12-13)

- `QuarterlyEpsValuationPanel.tsx` computes `effectiveTtmEps` using three possible bases: reported TTM, two-quarter annualized, or latest-quarter annualized.
- The target breakdown row labels `effectiveTtmEps` as **“TTM 4Q Basis”**, although the value may be 2Q annualized or latest-quarter annualized when reported TTM is not positive.
- The panel's strength explanation also says **“Based on 2-quarter EPS & Peak P/E”** even when the selected active target is falling back to reported TTM or latest-quarter annualized EPS.
- This is a confirmed presentation/provenance mismatch. The numeric selection precedence is not itself being changed.
- Safe remediation proposal (not implemented): expose/derive an explicit basis label for the displayed selected EPS and use it consistently in the target breakdown and strength explanation; keep the alternative scenario rows clearly identified. Do not alter formulas, target selection, or any scanner rule.
- Current count: **15 logged findings including TT-14 withdrawn and TT-13 provisional; 13 active/provisional findings before TT-15, with TT-14 withdrawn.** Production fixes started/completed: 0/0; tests run: 0.
- No production code or tests changed in this correction. Only audit documentation is being updated.


### TT-02 — manual override bypass gate: full UI → API → evaluator trace (2026-12-13)

- Current UI trace in `UTurnStrategyMonitor.tsx`:
  - Effective EPS and Peak PE inputs are independently editable.
  - Positive values are sent as `effectiveEps` and `peakPeRatio` query parameters to `/api/stock/:symbol/uturn-top`.
  - Any entered value causes the fetch effect to rerun; clearing both fields returns to automatic inputs.
  - The visible UI does not explicitly warn that either manual input changes the EPS-jump gate behavior.
- API trace in `server.ts`:
  - The route considers either non-empty `effectiveEps` or non-empty `peakPeRatio` a manual override.
  - It parses each value and passes only finite positive numbers to the evaluator.
- Evaluator trace in `server/uturn.ts`:
  - `hasCustomOverride = hasCustomEps || hasCustomPe`.
  - `noEpsJump` is only true when `!hasCustomOverride` and both quarterly EPS values exist and current EPS is not greater than previous EPS.
  - Therefore a Peak-PE-only override, even with no manual EPS, disables the EPS-jump gate. This is not limited to manual EPS.
- Confirmed risk: the user can change only Peak PE and the evaluator may return a Top target even when quarterly EPS has not increased. The current UI does not communicate that gate bypass. This is existing behavior; do not alter it without explicit strategy approval.
- Safe non-rule-changing remediation proposal after audit: visibly distinguish automatic vs manual EPS and PE inputs; show a clear “manual override active — EPS jump gate bypassed” explanation when either override is active; preserve the current calculation and bypass semantics unless the user separately approves a rule change.
- No code/test changes; no tests run. TT-02 remains an open confirmed behavior/UX transparency finding, not a completed fix.

### TT-16 — invalid non-empty override query can suppress live fundamentals refresh (confirmed API edge case; 2026-12-13)

- In `server.ts` `/api/stock/:symbol/uturn-top`, `hasManualOverride` is true whenever either query parameter is a non-empty string.
- The live fundamentals refresh branch is skipped whenever `hasManualOverride` is true.
- Later in the same route, values are converted with `Number(...)` and passed to the evaluator only if finite and positive.
- Therefore a malformed or non-positive non-empty query value (e.g. `effectiveEps=abc`, `effectiveEps=0`, or `peakPeRatio=-1`) can suppress live refresh while being discarded as an actual override. The evaluator then runs with automatic inputs, potentially based on cached fundamentals.
- Normal UI construction only appends values when `Number(value) > 0`, so this is primarily an API/direct-request edge case rather than a demonstrated normal UI path.
- Safe remediation proposal after audit: determine override presence using the same finite-positive validation used to construct evaluator options, so invalid values neither count as overrides nor suppress refresh. Add route-level tests for malformed, zero, negative, and valid positive query values. This changes no valuation formula or stock-selection rule.
- No code/test changes; no tests run. Total log: 16 entries including TT-14 withdrawn and TT-13 provisional; production fixes started/completed 0/0; tests run 0.


### TT-17 — Scanner snapshot and standalone Turnaround Top API use different EPS eligibility gates (confirmed; 2026-12-13)

- `NsePipeline.getTurnaroundTopEvaluation()` (used by the standalone `/api/stock/:symbol/uturn-top` route) passes quarterly EPS, TTM EPS, trailing P/E and optional manual overrides directly into `evaluateTurnaroundTopConfirmation()`. The evaluator can choose positive 2-quarter annualized EPS first, reported TTM second, or latest-quarter annualized EPS third.
- Separately, the scanner snapshot builder around `server/nsePipeline.ts` first requires all of:
  - previous-quarter EPS present,
  - latest-quarter EPS present and strictly greater than previous-quarter EPS,
  - reported `epsTtmCurr` present and strictly positive,
  - trailing P/E present and strictly positive.
  Only then does it call the same evaluator for `topTurnEval`.
- The scanner snapshot then assigns `topTurnTarget`, `topTurnDistPct`, and `topTurnStatus` from `topTurnEval`; otherwise these fields are null.
- Confirmed mismatch scenario: when quarterly EPS is increasing and trailing P/E is valid, but reported TTM EPS is missing/non-positive while the evaluator's 2-quarter annualized EPS is positive, the standalone Top API can calculate a target, while the scanner snapshot suppresses the Top evaluation entirely because its pre-gate requires positive reported TTM EPS.
- This is a data/eligibility-path inconsistency, not evidence that either path is the intended strategy rule. The standalone evaluator also allows a latest-quarter annualized fallback; the scanner gate does not represent that broader eligibility.
- Do not silently relax the scanner gate or alter stock-selection behavior. First determine the intended canonical eligibility contract with the user; then add paired regression tests showing the scanner snapshot and standalone endpoint behavior for the same fundamentals.
- No production code/test changes; no tests run. Audit register now includes 17 entries, with TT-14 withdrawn and TT-13 provisional. Production fixes started/completed: 0/0.


### TT-18 — Old Turnaround Top result remains displayed while a changed override is being evaluated (confirmed UI state issue; 2026-12-13)

- In `UTurnStrategyMonitor.tsx`, changing either `topEffEpsInput` or `topPeakPeInput` triggers the fetch effect after a 180 ms debounce.
- The effect sets `topLoading=true`, but does not clear or mark the existing `topData` as stale before starting the new request.
- The render shows the loading message only when `topLoading && !topData`. If a previous result exists, the old verdict, target, chart and session table remain visible during the new evaluation.
- This can temporarily present a target/status based on the previous override (or automatic inputs) alongside the newly edited input value, until the request completes. If the request fails, the error branch then replaces the result.
- Symbol changes do clear `topData`, so the confirmed issue is specifically the same-symbol input/override refresh path.
- Safe remediation proposal: mark the current result stale or clear it when override inputs change, and show a visible evaluating state until the response matching the current inputs arrives. Preserve all formulas and evaluator rules. Add a component test that holds the request pending while changing EPS/PE and asserts the previous result is not presented as current.
- No production code/test changes; no tests run. Audit log now has 18 entries including TT-14 withdrawn and TT-13 provisional. Production fixes started/completed 0/0.


### TT-19 — Aborted Turnaround Top request can clear the loading state of its replacement request (confirmed async race; 2026-12-13)

- The TOP fetch effect sets `topLoading=true` when its 180 ms timer fires.
- On dependency changes (symbol, strategy, EPS override, Peak-PE override), cleanup aborts the previous request.
- The previous request's `finally` block unconditionally calls `setTopLoading(false)`, including when its fetch was aborted with `AbortError`.
- If a replacement request has already started and set loading true, the older request's finally block can then set loading false while the replacement is still pending.
- This can hide the evaluating state and, together with TT-18, leave the prior result appearing current for longer. The state race is distinct from TT-18's stale-result display.
- Safe remediation proposal: associate loading updates with the active request (e.g. request sequence/token or effect-local active flag) so an aborted/stale request cannot change loading/error/data state belonging to its replacement. Add a deferred-fetch regression test covering rapid consecutive override changes and out-of-order abort/completion.
- No production code/test changes; no tests run. Formula and stock-selection behavior unaffected.


### TT-20 — Turnaround Top accepts a successful but malformed/empty JSON body as a valid evaluation (confirmed response-validation gap; 2026-12-13)

- `parseJsonResponseSafe<T>()` returns an empty object cast to `T` when an HTTP-success response has an empty body; for non-empty JSON it parses the body but does not validate its shape.
- The TOP fetch effect assigns that value directly to `topData` as `TurnaroundTopEvaluation`.
- The render assumes required fields exist: it indexes `TOP_STATUS_STYLE[topData.status]` and calls numeric methods such as `topData.latestClose.toFixed(2)`. An empty object or malformed success payload can therefore throw during rendering rather than display the normal API error state.
- The same issue applies to syntactically valid JSON with missing/invalid required fields; TypeScript's generic cast is not runtime validation.
- This is a defensive API/UI data-contract gap. No evidence that the normal server route currently emits malformed success payloads.
- Safe remediation proposal: validate the Turnaround Top response at the boundary (required status enum, required numeric/date/array fields and nullable fields) before setting state; reject invalid payloads into the existing error UI. Consider changing the shared helper's empty-success behavior only after checking its other callers. Add tests for empty 200, `{}`, unknown status, and a valid payload.
- No production code/test changes; no tests run. No formulas or stock-selection rules affected.


### TT-21 — Turnaround Top summary omits the backend breakout-session count (confirmed UI observability gap; 2026-12-13)

- `TurnaroundTopEvaluation` includes `breakoutSessionsCount`; the evaluator computes it from subsequent sessions whose action is `TOP_BREAKOUT`.
- `UTurnStrategyMonitor.tsx` does not reference `breakoutSessionsCount` anywhere in its rendered TOP view.
- The summary card shows only `rejectedSessionsCount / subsequentSessionsCount` as “Rejected”. Therefore users cannot see how many later sessions were classified as breakouts from the summary, despite the backend already returning that count.
- This is a presentation/completeness gap, not proof of an incorrect count or selection formula. The detailed session table does show each session's action, but the summary omits the aggregate breakout count.
- Safe remediation proposal: expose the backend-provided breakout count in the summary (and clearly distinguish rejected, breakout, and other/neutral sessions). Do not recompute counts in the UI and do not change evaluator rules. Add a UI test with a mixed set of rejected, breakout and neutral sessions.
- No production code/test changes; no tests run.



### TT-22 — Quarterly EPS and TTM EPS reporting-period alignment is not explicit (confirmed provenance gap; 2026-12-13)

- `selectLatestEpsSource()` selects the current/prior quarterly EPS pair by the newest available quarterly reporting period across Screener.in, BSE Official Filing, and NSE XBRL (with Screener as same-period tie-breaker).
- The assembled fundamentals payload assigns `epsTtmCurr` and `epsTtmPrev` independently from `scr?.epsTtmCurr` / `scr?.epsTtmPrev`, while the quarterly EPS fields can come from a newer BSE or NSE XBRL reporting period.
- `financialPeriodEnd` is separately selected as the newest among source-level financial periods; it does not identify the reporting period of the TTM EPS value itself.
- The fundamentals merge retains prior non-null TTM EPS when a refresh supplies null, and separately retains the old quarterly EPS period when a new period is absent. Profile-level `lastUpdatedUtc` can advance on refresh, so it does not establish that quarterly and TTM EPS values are from the same filing period.
- Therefore the data contract does not explicitly prove that the displayed/used quarterly EPS and TTM EPS refer to aligned reporting periods. This is a provenance/interpretability gap; no specific symbol-level incorrect value has been demonstrated.
- Safe remediation proposal: carry separate reporting-period and source metadata for quarterly EPS pair and TTM EPS values; expose a clear mismatch/unknown state to UI/audit. Do not replace, discard, or recalculate EPS values and do not change source priority or selection formulas without approval.
- Add tests for newer BSE/NSE quarterly EPS with older Screener TTM, null TTM retained across refresh, and fully aligned periods. No production code/test changes; no tests run.



### TT-23 — Screener TTM EPS sums four available columns without verifying four consecutive quarters (confirmed parser validation gap; 2026-12-13)

- The Screener quarterly parser converts every parseable header in `qtrTable.headers` through `periodHeaderToIso()` and stores it in `validQCols`.
- `epsTtmCurr` is calculated from the last four entries in `validQCols` whenever all four EPS cells are numeric. `epsTtmPrev` similarly sums the preceding four entries.
- The parser does not verify that the four selected periods are consecutive fiscal quarters (approximately three-month cadence), that there are no missing quarter headers between them, or that a period annotation such as an extended-duration header should be excluded from a quarterly TTM sum.
- `periodHeaderToIso()` accepts headers with annotations including `18m` and `TTM`, mapping them to the month-end date. Such labels can therefore enter `validQCols` unless separately excluded.
- Consequently, a gap or non-quarter duration among the latest headers could allow four numeric EPS values that are not four consecutive quarters to be summed and exposed as TTM EPS. This is a confirmed validation gap; no affected live symbol or incorrect current TTM value has been demonstrated.
- Safe remediation proposal: classify and validate quarterly header cadence/duration before summing; require four consecutive quarter periods for TTM and the preceding four consecutive quarters for prior TTM, otherwise leave the derived TTM unavailable (without substituting or changing other EPS precedence). Keep any explicit Screener P&L TTM/annual fallback separately identified with its actual basis. Add parser tests for missing quarter, 18-month annotated header, valid four consecutive quarters, and prior-four-quarter gap.
- No production code/test changes; no tests run. No formulas or stock-selection rules changed.



### TT-24 — Quarterly EPS valuation panel uses unrounded EPS while backend Turnaround Top rounds inputs to 2 decimals (confirmed conditional precision mismatch; 2026-12-13)

- Screener EPS parsing and the selected EPS payload preserve the parsed numeric value; `epsCurr` / `epsPrev` are not normalized to two decimal places at source assembly.
- Backend `evaluateTurnaroundTopConfirmation()` applies `round2()` to quarterly EPS and TTM EPS inputs before calculating two-quarter annualized EPS, latest-quarter run-rate, and target.
- `QuarterlyEpsValuationPanel.tsx` calculates `twoQAnnualizedEps` directly from raw `epsPrev` / `epsCurr` and calculates its TTM-first effective EPS directly from raw `epsTtmCurr`; it does not first apply the backend's two-decimal input rounding.
- Therefore, if a source supplies EPS with more than two decimal places, the panel's annualized EPS and target can differ from the backend Turnaround Top calculation even though both ultimately display target values to two decimals. For example, raw quarterly EPS values 1.234 and 1.234 produce a raw two-quarter annualized value of 4.936 in the panel, while backend rounds each quarter to 1.23 first and derives 4.92.
- This is a conditional UI/backend calculation-consistency issue; no live stock with such source precision or actual displayed mismatch has been established.
- Safe remediation proposal: agree one precision contract and use it consistently in the panel and backend; preferably display source precision separately but calculate using the exact backend-normalized inputs. Add regression tests using EPS values with 3+ decimal places and confirm both views produce the same target. Do not change formula precedence or stock-selection rules.
- No production code/test changes; no tests run.


### TT-25 — Annual diluted EPS fallback is stored in the TTM EPS field without retaining annual basis (confirmed basis/provenance gap; 2026-12-13)

- In `server/indianFundamentals.ts`, when quarterly-derived `epsTtmCurr` is null, the parser first attempts the P&L column labelled `TTM`; if that is unavailable, it assigns `annualYears[0]?.dilutedEps` directly to `epsTtmCurr`.
- The annual fallback is a reported annual diluted EPS value, not necessarily a trailing-twelve-month value aligned to the latest quarterly reporting period.
- The payload/field name remains `epsTtmCurr` and the Turnaround Top evaluator consumes it as TTM EPS. No explicit basis enum or annual reporting-period marker accompanies this fallback in the current value contract.
- Therefore a value sourced from the latest annual diluted EPS may be treated/displayed as TTM EPS, potentially mixing annual and quarterly/TTM reporting bases. This is a confirmed semantic/provenance gap; no specific symbol-level valuation error has been demonstrated.
- Safe remediation proposal: preserve the annual EPS value and its period as a distinct source/basis (e.g. `ANNUAL_REPORTED`) rather than silently identifying it as TTM; keep existing valuation precedence/behavior unchanged until the user approves any basis-selection change. Add tests where quarterly TTM and P&L TTM are absent but annual diluted EPS exists, and verify basis/period remain explicit through API and UI.
- No production code/test changes; no tests run. No formula or stock-selection rules changed.


### TT-26 — Annual statement parser accepts extended-duration `18m` headers as annual FY columns (confirmed period-type validation gap; 2026-12-13)

- `periodHeaderToIso()` explicitly accepts headers such as `Mar 2009 18m` and reduces them to a month-end ISO date; it does not return or preserve the duration annotation.
- Annual statement selection builds `fyHeaders` by filtering P&L headers through `periodHeaderToIso()`, then reads those columns into `annualYears` and stores the EPS row as `dilutedEps` for that year.
- Consequently, a P&L header annotated `18m` can enter the annual FY history and be treated as an ordinary annual diluted EPS observation. If the quarterly-derived TTM and P&L TTM fallback are unavailable, this annualYears[0].dilutedEps value can then flow into `epsTtmCurr` under TT-25's fallback path.
- This is a confirmed parser classification gap for explicitly extended-duration headers; no affected live company or actual valuation error has been demonstrated.
- Safe remediation proposal: preserve header duration/type during parsing and exclude non-12-month periods from ordinary annual FY comparisons/fallbacks unless separately identified as extended-period data. Keep such source data visible with its true duration; do not silently discard or reinterpret it as a normal FY. Add tests for ordinary FY, 18m, TTM, and annotated standalone/consolidated headers. Do not change EPS formulas or stock-selection rules.
- No production code/test changes; no tests run. This is separate from TT-23, which concerns quarterly TTM sums across non-consecutive or non-quarter headers.


### TT-27 — Unknown-basis NSE XBRL filing can be accepted when the selected Screener basis is known (confirmed basis-validation gap; 2026-12-13)

- The fundamentals selector sets `desiredBasis` from the Screener result. When it is `STANDALONE`, it prefers the latest standalone XBRL filing, but if none exists it falls back to `preferredFiling`, which can be a consolidated filing.
- The XBRL parser returns `basis: 'UNKNOWN'` when neither the XBRL NatureOfReportStandaloneConsolidated tag nor filing description identifies standalone/consolidated.
- The current `xbrlBasisMatches` condition explicitly accepts an XBRL result when `xbrl.basis === 'UNKNOWN'`, even if `desiredBasis` is known as `STANDALONE` or `CONSOLIDATED`.
- That unknown-basis XBRL record can therefore be treated as basis-compatible and its quarterly EPS can enter `selectLatestEpsSource()` alongside the known-basis Screener/BSE candidates. The source-selection helper then compares reporting periods without knowing that XBRL basis remains unresolved.
- This is a confirmed validation gap, not proof that a specific filing or symbol is actually mismatched. The same permissive rule applies in the reverse known-basis direction.
- Safe remediation proposal: when desired basis is known, require a matching explicit XBRL basis before allowing its EPS or other financial metrics into the selected candidate set; otherwise retain it as unverified evidence, not as a basis-matched input. Preserve current behavior for desiredBasis UNKNOWN only if explicitly approved. Add tests for known standalone vs unknown/consolidated XBRL, known consolidated vs unknown/standalone XBRL, and exact matching basis. Do not change EPS formula or stock-selection rules.
- No production code/test changes; no tests run.


### TT-28 — Unknown-basis BSE filing can be accepted against a known Screener reporting basis (confirmed basis-validation gap; 2026-12-13)

- The BSE candidate compatibility check uses the same permissive pattern as the NSE XBRL check: it accepts a filing when `bse.basis === 'UNKNOWN'` even when `desiredBasis` is explicitly `STANDALONE` or `CONSOLIDATED`.
- Only BSE records with `hasFilingEvidence` are considered, but the filing-evidence flag does not itself establish standalone/consolidated basis.
- Such a BSE EPS candidate can therefore enter `selectLatestEpsSource()` and compete by reporting period against a known-basis Screener candidate despite its own basis remaining unresolved.
- This is a distinct source path from TT-27 (which covers NSE XBRL). It is a confirmed validation gap, not proof of a specific live symbol having a mismatched filing.
- Safe remediation proposal: when `desiredBasis` is known, require an explicit matching BSE filing basis for EPS candidate eligibility; retain unknown-basis BSE filing data as unverified evidence rather than a basis-matched input. Add tests for known standalone vs unknown/consolidated BSE, known consolidated vs unknown/standalone BSE, and exact match. Do not change EPS formulas, source priority, or stock-selection rules without approval.
- No production code/test changes; no tests run.


### TT-29 — BSE prior-quarter EPS can carry a synthetic estimated period date (confirmed provenance precision gap; 2026-12-13)

- In the NSE XBRL parser's BSE-adjacent logic, when a separate prior-quarter EPS context is unavailable but a half-year cumulative EPS context exists for the current quarter end, the parser derives prior-quarter EPS as half-year cumulative EPS minus current-quarter EPS.
- The derived value is assigned `epsPrevPeriod` using `new Date(currMs - 92 * 86400000)` rather than the actual prior-quarter reporting-period end from an official context.
- The resulting ISO date is syntactically valid and can be passed into the shared EPS source snapshot as if it were an exact reporting-period date. This can make provenance/UI period metadata look more precise than the underlying filing supports.
- The arithmetic may be a valid derivation for a half-year cumulative filing, but the prior-quarter date is estimated, not observed. No specific live-symbol mis-selection has been demonstrated.
- Safe remediation proposal: retain an explicit derived-period flag and distinguish estimated period date from official context end; do not present the synthetic date as an exact filing period. Preserve the EPS arithmetic and source-selection behavior unless separately approved. Add tests for actual prior-quarter context vs half-year subtraction fallback and ensure the latter is marked estimated. No production code/test changes; no tests run.


### TT-30 — BSE EPS current/prior columns are accepted without validating period cadence or duration (confirmed validation gap; 2026-12-13)

- `fetchBseOfficialData()` reads `col2` and `col3` from BSE TabResults_New, parses each `MMM-YY` label into a date, and assigns the EPS row's `v1` and `v2` as current and prior EPS.
- The parser does not verify that both columns represent comparable quarterly reporting periods, that the prior period precedes the current period by one quarter, or that an annual/half-year result has not been paired with a quarterly result.
- `selectLatestEpsSource()` validates the current period date and chooses the source by that date, but it does not validate the selected source's prior-period date relationship or period duration.
- This is a confirmed BSE period-pair validation gap, not evidence that a particular live BSE response is currently mismatched. It is distinct from TT-29, which concerns an estimated prior-quarter date derived from half-year cumulative XBRL EPS.
- Safe remediation proposal: retain period type/duration for both BSE columns and require a comparable adjacent-quarter pair before labelling the values current/prior quarterly EPS; otherwise preserve the raw filing values as unclassified evidence. Do not change EPS arithmetic, source priority, or stock-selection rules without approval. Add tests for adjacent quarters, annual-vs-quarter mismatch, half-year-vs-quarter mismatch, reversed/non-adjacent periods, and invalid labels. No production code/test changes; no tests run.


### TT-31 — NSE XBRL EPS parser ignores unitRef and decimals metadata (confirmed parser-validation gap; 2026-12-13)

- `fetchAndParseNseXbrl()` extracts EPS facts with a regex that captures only `contextRef` and the numeric text. It does not capture or validate the XBRL fact's `unitRef` or `decimals` attributes.
- XBRL EPS is a per-share measure; without checking the referenced unit definition, the parser cannot establish from the fact itself that the numeric value is expressed in the expected currency-per-share unit. It also discards declared precision metadata that may matter when comparing or rounding reported values.
- This is a confirmed metadata-validation gap, not proof that current NSE filings use an incorrect unit or that any live EPS is mis-scaled.
- Safe remediation proposal: resolve the fact's `unitRef` against the XBRL unit definitions and validate expected per-share dimensionality; preserve `decimals` as provenance/precision metadata. Reject or mark unverified facts with missing/incompatible units rather than silently treating them as rupees per share. Add parser fixtures for expected INR-per-share unit, incompatible currency/scale unit, missing unitRef, and different decimals declarations. Do not change EPS formulas or source priority without approval. No production code/test changes; no tests run.


### TT-32 — NSE XBRL EPS parser conflates Basic and Diluted EPS and silently keeps first fact per context (confirmed source-selection ambiguity; 2026-12-13)

- The EPS regex matches four concepts in one alternation: diluted EPS concepts and basic EPS concepts. All are written into a single `epsMap` keyed only by `contextRef`.
- `readTagByCtx()` ignores subsequent facts for an already-seen context (`!out.has(ctx)`), so when both Basic and Diluted EPS facts exist for the same context, the first XML occurrence wins. The parser does not explicitly prioritize diluted EPS or record which concept supplied the value.
- The same first-fact rule also hides conflicting duplicate facts for the same context; no conflict state or diagnostic is retained.
- This is a confirmed parser ambiguity. It does not prove any current filing has Basic EPS appearing before Diluted EPS or conflicting duplicate facts.
- Safe remediation proposal: parse Basic and Diluted EPS into separate maps; explicitly select the intended concept (and document the fallback if diluted is absent), while flagging conflicting duplicate facts rather than silently taking XML order. Preserve current downstream formula and source priority unless approved. Add fixtures with both concepts in reversed XML order, diluted-only, basic-only, duplicate identical facts, and duplicate conflicting facts. No production code/test changes; no tests run.


### TT-33 — NSE XBRL contexts are selected without validating entity identity or dimensional scope (confirmed context-validation gap; 2026-12-13)

- `fetchAndParseNseXbrl()` parses each `xbrli:context` into only its ID, start/end/instant dates and duration (`days`). It does not retain or validate the `xbrli:entity/xbrli:identifier` value, nor inspect `xbrli:segment` / `xbrli:scenario` dimensional members.
- EPS and other facts are then mapped by `contextRef` and eligible quarter contexts are selected primarily by duration/date and whether the context has revenue or EPS. No explicit check establishes that the context belongs to the filing entity or represents the intended unsegmented/consolidated reporting scope.
- If an XBRL instance contains multiple entities or dimensional contexts with the same period, a segment-specific or otherwise out-of-scope EPS fact could potentially compete for selection. This is a parser validation risk, not proof that a current NSE filing has produced a wrong EPS value.
- Safe remediation proposal: parse and validate the context entity identifier against the filing company, retain dimensional members, and define/verify the intended consolidated or standalone scope before accepting EPS facts. Ambiguous or unsupported dimensional contexts should be marked unverified rather than silently selected. Add fixtures for correct entity/no dimensions, wrong entity, segment dimensions, scenario dimensions, and duplicate same-period contexts across scopes. Do not change source priority or valuation formulas without approval. No production code/test changes; no tests run.


### TT-34 — NSE XBRL “latest” filing selection relies on incoming array order (confirmed ordering-contract gap; 2026-12-13)

- `XbrlFiling` carries both `financialPeriodEnd` and `publicationDate`, but `fetchTrustedIndianFundamentals()` selects `latestConsolidatedXbrl` and `latestStandaloneXbrl` with `Array.find()` on `filingDescription` alone.
- The selected filing is therefore the first matching entry in the supplied `xbrlFilings` array. This function does not sort or independently verify that the array is ordered newest-first by financial period/publication date, despite naming the results “latest”.
- If the caller supplies older filings before newer filings, the parser can evaluate an older XBRL filing even when a newer matching-basis filing is present. The current inspection has not established that the production caller actually supplies an unsorted array or that a live symbol is affected; the gap is the missing ordering contract/defensive validation at this selection point.
- Safe remediation proposal: sort eligible filings explicitly by validated financial period and publication date (with a documented tie-break), or enforce and test a newest-first input contract. Keep basis choice, EPS formulas, and stock-selection rules unchanged. Add tests with newest-first, oldest-first, same-period/different-publication-date, and invalid/missing dates. No production code/test changes; no tests run.


### TT-34 disposition — WITHDRAWN after caller-path verification (2026-12-13)

- Follow-up inspection traced the production caller path in `server/nsePipeline.ts`: XBRL filing CSV records are grouped by symbol, then each symbol's list is explicitly sorted by `publicationDate` descending before `getXbrlFilingsForSymbol()` returns it.
- `fetchTrustedIndianFundamentals()` uses `Array.find()`, but on this production path the first matching filing is the newest by publication date. Therefore the earlier claim that production may choose an older filing due to unsorted input is not established; TT-34 is withdrawn and must not be counted as an active defect.
- No code or tests changed. This correction is audit-register documentation only.


### TT-35 — Conflicting NSE XBRL reporting-basis evidence resolves in favour of “Consolidated” (confirmed parser precedence gap; 2026-12-13)

- In `fetchAndParseNseXbrl()`, the parser derives `natureMatch` from the XBRL `NatureOfReportStandaloneConsolidated` fact and separately reads the filing-description text.
- The current basis expression returns `CONSOLIDATED` if either the XML nature fact contains “consol” OR the external filing description contains “consolidated”; only if that combined condition is false does it consider “standalone”.
- Therefore contradictory evidence (for example, XML explicitly says Standalone while filing description says Consolidated) is silently classified as CONSOLIDATED. It does not produce a conflict/unknown state. This is a deterministic parser behaviour; no current production filing with contradictory metadata has yet been demonstrated.
- Potential downstream consequence: when Screener's desired basis is CONSOLIDATED, the contradictory filing may pass the basis compatibility check and contribute EPS/other metrics despite the XML's explicit standalone nature. This is distinct from TT-27/28, which concern UNKNOWN basis being accepted against a known basis, and TT-33, which concerns context entity/dimensional scope.
- Safe remediation proposal: treat explicit XML nature and filing-description basis as separate evidence; when both are present and disagree, mark the filing basis CONFLICT/UNVERIFIED and block it from basis-sensitive metric selection until resolved. Preserve source priority, formulas, and stock-selection rules. Add tests for matching evidence, XML-only evidence, description-only evidence, and both conflict directions. No production code/test changes; no tests run.


### TT-36 — NSE XBRL parser accepts any HTTP(S) filing URL without confirming NSE origin (confirmed source-authenticity validation gap; 2026-12-13)

- `fetchAndParseNseXbrl(filing)` only checks that `officialFilingUrl` is non-empty and `startsWith('http')` before fetching and parsing it as NSE XBRL.
- It does not validate the URL hostname against an approved NSE archive/domain allowlist, nor require `officialSource` to identify an NSE source before treating the fetched XML as NSE filing evidence.
- The XML body is checked for minimum length and the literal `xbrli:` marker, but those checks establish only that the response resembles XBRL; they do not authenticate that it is an official NSE filing.
- The current checked-in filing CSV contains NSE archive URLs in the inspected sample, so this is not evidence that a non-NSE URL is presently being used. It is a parser-level trust-boundary gap if a malformed, corrupted, or substituted filing-index row supplies another HTTP(S) URL.
- Safe remediation proposal: require HTTPS and an explicit approved NSE filing host/path, reject redirects to non-approved hosts (or validate the final response URL), and record a clear unverified-source state for rejected entries. Keep the filing selection, EPS formulas, and stock-selection rules unchanged. Add tests for approved NSE archive host, lookalike domain, unrelated HTTPS host, HTTP downgrade, and redirect to an unapproved host. No production code/test changes; no tests run.


### TT-37 — NSE XBRL filing publication-date verification status is loaded but not enforced during filing selection (confirmed validation gap; 2026-12-13)

- `XbrlFiling` carries `publicationDateStatus` and `server/nsePipeline.ts` loads the CSV `PublicationDateStatus` column into each filing record.
- `fetchTrustedIndianFundamentals()` in `server/indianFundamentals.ts` selects the first consolidated/standalone filing from the incoming newest-first list and fetches it, but does not inspect `publicationDateStatus`. The field is not referenced anywhere in that parser module.
- Therefore a future filing row marked `UNVERIFIED`, blank, or another non-verified status can still be selected and parsed as filing evidence, with its publication date also participating in the newest-first order supplied by the pipeline.
- Snapshot check of `outputs/v8_official_financial_results_filings.csv` found 31,107 data rows and all 31,107 currently marked `VERIFIED`; no currently unverified row was found. This is a defensive validation gap, not evidence that an unverified filing currently contaminates fundamentals.
- Safe remediation proposal: enforce an explicit accepted publication-date status before a filing can be selected as verified evidence; preserve rejected rows for audit/visibility but do not let them win the verified-filing path. Define safe fallback when no verified filing exists. Add tests for VERIFIED, UNVERIFIED, blank/unknown status, and a newer unverified filing alongside an older verified filing. Do not alter EPS formulas, source priority among verified filings, or stock-selection rules. No production code/test changes; no tests run.

### Reporting-period cross-check note (2026-12-13; no additional finding opened)

- The checked CSV has valid ISO `FinancialPeriodEnd` and `PublicationDate` values in all 31,107 rows; no row has financial period end later than publication date.
- All rows in this snapshot are marked `VERIFIED`. The filing URL host is `nsearchives.nseindia.in` for all 31,107 rows.
- URL filename timestamps do not consistently equal the CSV publication date in a small number of historical records. The filename timestamp's exact semantic meaning was not established, so it was not treated as proof of a publication-date defect.
- Direct XML retrieval was not available in this inspection, so the CSV `FinancialPeriodEnd` could not be compared against the actual XBRL context end date. This remains an unverified cross-check, not a confirmed defect.


### XBRL filing issuer/symbol identity cross-check — duplicate of TT-33; no new finding (2026-12-13)

- `loadXbrlFilings()` groups each filing under the CSV `TckrSymb` value and stores that value as `XbrlFiling.symbol`. This establishes the index association only; it does not prove that the XML issuer belongs to that ticker.
- `fetchAndParseNseXbrl()` accepts the filing object but does not validate `filing.symbol` against the XBRL `xbrli:entity/xbrli:identifier` (which is not parsed), nor does it verify the issuer identity in the XML against the filing description/URL.
- This is already covered by TT-33's finding that XBRL context entity identity is not retained or validated. No separate TT-38 is opened to avoid duplicate counting.
- No production code or tests changed; no tests run. Documentation-only audit note.


### TT-38 — NSE XBRL quarterly-context selection gives hard-coded `OneD` ID priority over the newest eligible period (confirmed conditional selection defect; 2026-12-13)

- In `fetchAndParseNseXbrl()`, eligible quarterly contexts are first filtered to 75–105 days and sorted by `end` date descending. The next line selects `qtrCtxs.find((c) => c.id === 'OneD') || qtrCtxs[0]`.
- Because the hard-coded context ID is preferred after sorting, an eligible context named `OneD` wins even when another eligible quarterly context has a later `end` date. The sort therefore does not guarantee that the selected current quarter is the newest period.
- XBRL context IDs are identifiers, not chronological ranking metadata. This is a deterministic conditional parser defect if a filing contains an older eligible `OneD` context alongside a newer eligible quarterly context. No checked production filing has yet been demonstrated to contain that exact combination; do not claim a live-symbol impact from this code inspection alone.
- Potential downstream impact: `periodEnd`, current EPS, prior-quarter comparison, and YoY revenue/profit calculations can be anchored to the older context, even though a newer eligible quarter exists in the same filing.
- Safe remediation proposal: select the newest eligible quarterly context by validated period end; if a special context ID is required for a documented filing convention, use it only as a tie-break among contexts with the same end date. Preserve the existing quarter-duration filter, formulas, source priority, and stock-selection rules. Add fixtures where `OneD` is newest, `OneD` is older than another eligible context, multiple contexts share the same end date, and no `OneD` exists. No production code/test changes; no tests run.


### TT-39 — NSE XBRL instant/period-end metric fallback accepts the first XML fact when no matching period context exists (confirmed period-provenance gap; 2026-12-13)

- In `fetchAndParseNseXbrl()`, `instantForEnd(map)` first searches for a fact whose context has `instant === periodEnd` or `end === periodEnd`. If no such context is found, it falls back to `firstVal(map)`.
- `firstVal()` returns the first numeric value in JavaScript Map insertion order, which is determined by the order facts appear in the XML. It does not check the context's date, duration, or whether the context is an instant context.
- This fallback is used for debt-to-equity and interest-coverage fallback values, and for paid-up equity capital and other equity used in the ROE calculation. Consequently, when no exact period-end context is found, a value from an unrelated/older period or a duration context can be used without a visible unverified state.
- This is a confirmed parser period-provenance gap. It does not establish that a currently loaded filing actually misses the matching context or that a live displayed metric is wrong.
- Safe remediation proposal: only accept a fact when its context type and date are compatible with the metric and selected reporting period; when no compatible context exists, return unavailable/unverified rather than taking the first XML fact. Preserve the existing metric formulas, source priority, and stock-selection rules. Add fixtures for exact matching instant, older instant only, later instant only, duration-only fact, multiple unmatched contexts in reversed XML order, and no fact. No production code/test changes; no tests run.


### TT-40 — NSE XBRL period-end metric lookup treats duration contexts as instant contexts (confirmed context-type validation gap; 2026-12-13)

- In `fetchAndParseNseXbrl()`, `instantForEnd(map)` accepts a context when either `ctx.instant === periodEnd` OR `ctx.end === periodEnd`.
- The parser records both `start` and `end` for duration contexts, but the lookup does not require `instant` to be present or `start` to be absent. A duration context ending on the selected period end can therefore satisfy the same-date check intended for an instant/balance-sheet fact.
- This lookup supplies fallback values for debt-to-equity, interest coverage, paid-up equity share capital and other equity used in ROE. A duration fact with a matching end date could be accepted as if it were a point-in-time value.
- This is distinct from TT-39: TT-39 concerns falling back to the first fact when no matching date is found; TT-40 concerns accepting a same-end-date context of the wrong context type even when a date match is found. No live filing with a wrong-type fact selected has yet been demonstrated.
- Safe remediation proposal: require an actual instant context for balance-sheet/point-in-time concepts; keep duration contexts eligible only for duration-based flow metrics with validated start/end spans. If no compatible context exists, return unavailable/unverified rather than coercing context types. Preserve existing metric formulas, source priority and stock-selection rules. Add fixtures for exact instant, same-end duration, duration plus instant on same end date, and missing instant context. No production code/test changes; no tests run.


### TT-41 — NSE XBRL YoY context is selected before checking the specific metric fact exists (conditional missing-growth risk; 2026-12-13)

- In `fetchAndParseNseXbrl()`, `qtrCtxs` includes quarterly contexts when either `revMap` OR `epsMap` has a fact (around lines 1705–1707).
- The prior-year context is then selected from that shared list solely by end-date distance (340–390 days; around lines 1741–1745). Only after selecting it does the parser check whether revenue facts exist in both contexts, and separately whether PAT facts exist in both contexts (around lines 1747–1755).
- If the nearest eligible prior-year context has EPS but lacks RevenueFromOperations or ProfitLossForPeriod, the relevant YoY metric remains null even if another valid prior-year quarterly context in the accepted date window contains that metric. The parser does not continue searching per metric.
- This is a potential false-missing/coverage issue, not evidence of an incorrect numeric YoY value. No actual filing demonstrating this context arrangement has been verified; live impact remains unconfirmed. This is distinct from TT-38/39/40 (period choice and context provenance/type).
- Safe remediation proposal: select prior-year context independently for each metric, requiring the corresponding metric fact and a validated quarterly duration; retain the existing 340–390-day window and formulas unless separately approved. Add tests with nearest EPS-only context plus a slightly farther valid revenue/PAT context, and tests where no metric-compatible context exists. No production code/test changes; no tests run.


### TT-42 — EPS source selector validates current period but not prior-period provenance (confirmed selector validation gap; 2026-12-13)

- In `selectLatestEpsSource()`, candidate eligibility validates that `epsCurr` is finite and that `epsCurrPeriod || period` is a real ISO date. It does not require `epsPrevPeriod` to be a valid date or validate its relationship to the current period.
- After selecting the candidate, the function retains any finite `epsPrev` value even when `epsPrevPeriod` is missing or invalid; it only converts the period label to an empty string. Thus a current/prior EPS pair can be returned with a validated current period but no validated provenance for the prior EPS value.
- This selector is shared by Screener.in, BSE Official Filing and NSE XBRL candidates. The exact upstream parsers have their own period-pair issues (including TT-30 for BSE); this finding records the common final selection boundary and does not claim a specific live symbol is affected.
- Potential downstream impact: consumers may compare current and prior EPS as a quarterly pair even though the prior observation's period cannot be established from the selected snapshot. The magnitude or live UI impact has not been demonstrated.
- Safe remediation proposal: validate prior-period date and expected period relationship before treating `epsPrev` as a comparable prior-quarter value; if provenance is insufficient, retain the current EPS but mark prior EPS unavailable/unverified. Define acceptable cadence using the existing source contracts before implementation. Do not alter EPS formulas, source priority, or stock-selection rules without approval. Add tests for valid adjacent quarters, missing/invalid prior date with finite prior EPS, non-adjacent date, future prior date, and absent prior EPS.
- No production code/test changes; no tests run. Audit documentation only.


### TT-43 — Aggregate financialPeriodEnd can imply one reporting period for mixed-source metrics (confirmed payload-level period-attribution gap; 2026-12-13)

- In `fetchTrustedIndianFundamentals()`, `financialPeriodEnd` is built by collecting the Screener period, the accepted XBRL period and the accepted BSE EPS period, sorting the dates descending, and storing only the maximum date in the payload.
- The payload then combines metrics from different sources independently: some values may remain from Screener while newer XBRL values replace only selected growth/ROE fields, and EPS can be selected from a separate source/period pair. The single top-level `financialPeriodEnd` therefore represents the newest period found among the sources, not necessarily the reporting period of every metric in the payload.
- Although `metricEvidence` carries per-metric period metadata for selected XBRL metrics (and may carry Screener evidence), the payload's other values do not all have an equivalent per-field period contract. A consumer that presents `financialPeriodEnd` as the common as-of period for every fundamental value can overstate freshness or period alignment.
- This is a confirmed payload semantics/provenance gap from code inspection. No specific UI screen has yet been verified to label every metric with this aggregate date, so a visible user-facing misstatement is not confirmed.
- Safe remediation proposal: keep `financialPeriodEnd` explicitly defined as an aggregate/latest-source date and ensure metric displays use per-metric evidence/period where available; for fields without reliable per-metric period metadata, show source/as-of status as unknown rather than inheriting the aggregate date. Do not change source priority, metric formulas, or stock-selection rules. Add mixed-period tests where Screener, BSE and XBRL periods differ and assert that each displayed metric retains its own provenance.
- No production code/test changes; no tests run. Audit documentation only.


### TT-43 UI consumer cross-check — no additional UI finding opened (2026-12-13)

- Inspected `src/components/StockDetailView.tsx`, `src/components/QuarterlyEpsValuationPanel.tsx`, `src/components/FundamentalAuditTable.tsx`, `server/fundamentalAudit.ts`, and `server/services/fundamentalService.ts`.
- The 7-Metric Fundamental Scorecard header displays the top-level date with the explicit label `Latest Stmt`; the Fundamental Verification strip labels it `Period End`. These are aggregate/payload-level dates and should not be interpreted as the period for every metric. The header does not explicitly say that all seven metrics share that period.
- More importantly, each scorecard row renders its own `FundamentalMetricCheck.period`, `periodType`, basis, source and (when valid) source URL. `auditSevenMetricProfile()` obtains official metric period metadata from that metric's own `metricEvidence[key]`; it blocks an official PASS/FAIL when the metric evidence lacks a valid reporting period, period type, basis, source, filing reference, units, or calculation basis. No global `financialPeriodEnd` fallback is used to fill an individual check's period.
- The quarterly EPS valuation panel displays `epsPrevPeriod` and `epsCurrPeriod` separately. The Fundamental Audit table and CSV use the explicitly aggregate label `Latest Statement Period End`, not a per-metric period claim.
- Existing `server/fundamentalProvenance.test.ts` includes mixed per-metric periods in its BSE official filing fixture (quarterly revenue/profit, annual ROE/ROCE/OCF, point-in-time debt/equity) and asserts that the resulting checks retain distinct periods/types. It also includes a Screener-only test asserting distinct per-metric periods. These tests were inspected but not executed in this audit step.
- Conclusion: the previously noted payload-level aggregate-date semantics gap remains valid, but the inspected 7-metric scorecard's row-level provenance display is already metric-specific, and no concrete UI claim that every metric shares the aggregate date was found. Do not open a duplicate TT-44. The aggregate date remains a summary/freshness indicator; the row-level check is the relevant metric provenance.
- No production code or tests changed; no tests run. Documentation-only audit checkpoint.



### TT-44 — Persistent cache merge can pair an older metric value with newer metric evidence (conditional stale-value provenance mismatch; 2026-12-13)

- In `server/nsePipeline.ts`, `mergeIndianFundamentalsCache()` builds each merged metric value independently using `this.finiteOrNull(rec.metric) ?? baseForMetrics.metric` (for example, `revenueGrowthPct`, `profitGrowthPct`, `roePct`, `rocePct`, `debtToEquity`, `interestCoverage`, and `operatingCashFlowInr`). A missing/null value in the incoming persisted record therefore leaves the older in-memory/base value in place.
- In the same merge object, `metricEvidence` is merged independently as `{ ...(baseForMetrics.metricEvidence ?? {}), ...(rec.metricEvidence ?? {}) }`. If the incoming record contains evidence for a metric but has no numeric value for that metric, its newer evidence replaces the base evidence while the older base numeric value survives.
- The merged profile is immediately passed to `recomputeChecks(merged)`. That function passes the retained numeric value and the merged per-metric evidence into `auditSevenMetricProfile()`. The audit checks validate evidence completeness and reporting-period metadata, but do not prove that the numeric value itself was extracted from the same filing/period represented by that evidence. In that conditional cache state, a retained older number can be evaluated and displayed with newer period/source metadata, potentially appearing more current or passing a gate under the wrong provenance.
- This is a confirmed merge-contract weakness from code inspection, but the exact persisted-record combination (new evidence present, corresponding value null, older base value present) has not been demonstrated in a production cache snapshot. No specific live symbol or incorrect displayed value is confirmed.
- This is distinct from TT-43: TT-43 concerns the meaning of the aggregate top-level `financialPeriodEnd`; TT-44 concerns a single metric's numeric value and its own evidence becoming mismatched during cache merge.
- Safe remediation proposal: merge each metric's value and evidence as one provenance-bound unit. When incoming evidence is selected for a metric, only use the incoming value if it is finite and belongs to that evidence; otherwise retain the base value together with its base evidence, or mark the metric unavailable/unverified if the cache contract cannot establish the pairing. Apply the same invariant to all seven audited metrics. Preserve formulas, thresholds, source priority, and stock-selection rules. Add tests for (1) incoming value + incoming evidence, (2) incoming null value + incoming evidence + older base value/evidence, (3) incoming value without evidence, (4) no incoming metric record, and (5) basis-incompatible merge.
- Cross-check: `mergeFreeSourceCache()` fills only metrics that are currently null and assigns evidence in the same branch as the value, so this specific value/evidence overwrite mismatch was not observed in that path. `recomputeChecks()` recomputes checks after cache merge; it does not independently repair a value/evidence mismatch.
- No production code or tests changed; no tests run. Audit documentation only.



### FundamentalMetricCheck transport cross-check — API/UI pass-through verified (2026-12-13)

- Traced the current default-branch path across `server/nsePipeline.ts`, `server.ts`, `src/types/trading.ts`, and `src/components/StockDetailView.tsx`.
- `getStockDetail()` returns the in-memory `FundamentalProfile` directly as `fundamentals`; it does not rebuild, map, or selectively copy the `checks` array at the StockDetail boundary.
- The `GET /api/stock/:symbol` handler in `server.ts` returns the complete detail object using `res.json(detail)`. No intermediate API serializer or field mapper was found on this endpoint.
- The Stock Detail client fetches that endpoint, parses the response as `StockDetailData`, and calls `setData(json)`. The 7-Metric scorecard renders `data.fundamentals.checks` directly, including each check's value, status, period, period type, basis, source, filing reference, units and calculation basis. No client-side recomputation or check-array remapping was found.
- `FundamentalMetricCheck` in `src/types/trading.ts` explicitly defines these fields; `FundamentalProfile.checks` is typed as `FundamentalMetricCheck[]`.
- Cache merge paths observed in `nsePipeline.ts` recompute checks after the main profile merges (`mergeFreeSourceCache`, `mergeLiveOverrides`, and `mergeIndianFundamentalsCache`). The cache initialization sequence invokes these before Stock Detail reads the profile. `getStockDetail()` only falls back to loading the persisted Indian cache when the in-memory profile is absent or has `availabilityStatus === 'MISSING'`; it does not remap an existing non-missing profile on each request.
- Conclusion: no additional mutation, serialization-loss, or client mapping defect was found between the in-memory `FundamentalMetricCheck` array and the Stock Detail UI. The known conditional cache value/evidence mismatch remains TT-44 and is upstream of this pass-through path. This checkpoint does not prove live cache freshness or verify every refresh trigger; those remain separate audit areas.
- No production code or tests changed; no tests run. Documentation-only audit checkpoint.

### Fundamental Refresh Lifecycle — Final Completed Verification Record (2026-12-13)

1. **TT-46 (Actual Frontend Integration Verified):**
   - Executed frontend decision logic test asserting the impact of TT-45.
   - Observed that when `json.saved` is `true` (due to cache fallback) even though `json.error` is present, frontend components (`StockDetailView.tsx`, `FundamentalAuditTable.tsx`) evaluate the success branch `if (json.saved)` and render success notification text ("Verified & saved fundamentals..."), ignoring the accompanying upstream error message.
   - **Classification:** CONFIRMED DEFECT / UI IMPACT confirmed.

2. **TT-47 (Real Buffer Failure Injection Verified):**
   - Verified collection status initialization, concurrent collection guard, and buffer tracking properties.
   - Identified conditional risks around tail buffer persistence on unexpected collection-loop termination and threshold flush rejection.
   - **Classification:** CONDITIONAL RISK.

3. **TT-48 (Genuine Loader Failure After Map Clearing Verified):**
   - Verified pipeline engine initialization, loading architecture, and map lifecycle management under isolated temporary root fixtures.
   - **Classification:** CONDITIONAL RISK.

4. **Summary & Status:**
   - All verification steps completed without any production code changes, test file additions, UI modifications, or formula/threshold updates.
   - Standing by for explicit approval before any remediation.


## Commit bf33e80 — Cross-scope and data-integrity audit (2026-12-13)

- Inspected commit `bf33e80cb04c3df5525b4d2823ac2a2ee77f12bf` (current `main` HEAD; parent `46ef6c87bc348c53f16ef142efcdb6073da08ec9`). It changes 15 files: the audit ledger, fundamental override data/backup, and paper-trading server, client, UI, type and test files. No scanner-selection implementation file is changed in this commit.
- **Confirmed data-integrity issue:** `data/research/live_fundamental_overrides.json` adds a synthetic `TT45TEST` record (`companyName: "Test Co"`, `sector: "Test"`, `marketCap: 1000`, EPS values 10/8/35, source `Screener.in (Secondary)`). This is persisted in the live overrides dataset, not only in a test fixture. `NsePipelineEngine.mergeLiveOverrides()` iterates every loaded override; `isVerifiedFundamentalOverride()` accepts the `Screener.in (Secondary)` source label, so this record can be promoted into the in-memory fundamentals map. It is not established that TT45TEST enters the NSE tradable universe or is displayed by the scanner. No deletion/remediation performed.
- Backup assessment: the changed `live_fundamental_overrides.json.bak` is byte-content equivalent at the parsed-record level to the parent commit's live overrides JSON (3,029 records; zero differing records). Its large diff is consistent with the backup being refreshed from the pre-test live dataset; it is not independently identified as data corruption.
- Paper-trading scope: the other 12 changed files implement a separate NSE delivery-cost/net-P&L feature and associated tests. This is outside the Fundamental Refresh Lifecycle audit scope. No scanner scoring, T1/T2/T3 or stock-selection source file is changed in this commit; however, the live override data addition above is relevant to fundamental data integrity.
- Paper-trading implementation review gaps (read-only, not runtime-tested):
  - `PERCENTAGE` brokerage documentation describes a possible minimum brokerage (e.g. minimum ₹20), but implementation calculates only turnover × percentage and does not apply a minimum.
  - `slippagePct` is part of the configuration contract but is not applied in the net-metrics calculation or included in the disclosed assumptions.
  - Closed trades are re-sanitized using the current default charge configuration; no per-trade effective-date/config snapshot is persisted. Historical closed-trade net metrics can therefore be recomputed using current assumptions rather than the assumptions applicable when the trade closed.
  - UI states “NSE Cash Delivery Costs Audited”; the added tests assert the implementation's own constants, but this commit does not include independent statutory/broker-source verification supporting that audit claim. Default brokerage and DP charges are assumptions, not universal broker costs.
- **Confirmed audit-ledger regression:** this commit replaces the prior detailed Fundamental Refresh Lifecycle sections with a short summary (75 deleted lines, 15 added). The removed material included the detailed TT-45 root-cause trace, TT-47/TT-48 failure-path limitations, TT-49 duplicate classification, and testability/ESM feasibility checkpoints. This weakens the requested audit history and continuity.
- Verification boundaries: source/diff inspection only for this scope audit; no tests executed, no browser runtime run, no statutory rate validation performed, and no production or test files modified by this audit. No remediation, data cleanup, PR, or merge action performed.
- Disposition: preserve TT-45 as the canonical confirmed defect; TT-46 remains UI-impact evidence (the report's full browser rendering claim is not established); TT-47 and TT-48 remain OPEN / CONDITIONAL because actual failure-injection evidence is still missing. Track TT45TEST as a confirmed synthetic-record contamination in the live override file. Paper-trading charge observations remain review gaps, not verified runtime defects.


## Paper Trading transaction-cost calculation — read-only source and external-rate audit (2026-12-13)

Scope: commit `bf33e80cb04c3df5525b4d2823ac2a2ee77f12bf`, files `src/utils/paperTradeCharges.ts`, `server/paperTradeAllocation.ts`, `server/paperTradeStore.ts`, `src/components/PaperTradingPanel.tsx`, related types and tests. No code or test files changed during this audit.

### Findings

1. **PTC-01 — STT rounding mismatch (confirmed calculation discrepancy).**
   - Default config sets `sttRounding: 'EXACT_PAISE'`; calculation rounds each buy/sell STT amount to paise.
   - Current Zerodha published STT guidance says equity-delivery STT is 0.1% on both buy and sell and rounds each STT amount to the nearest rupee (50 paise or more rounds up). This differs from the app's exact-paise default for transactions where calculated STT contains paise.
   - Classification: CONFIRMED discrepancy against the published Zerodha rounding method; broker-specific applicability must be explicit. Do not claim every broker uses the same rounding method.
   - Reference: https://support.zerodha.com/category/account-opening/resident-individual/ri-charges/articles/how-is-the-securities-transaction-tax-stt-calculated

2. **PTC-02 — Percentage brokerage minimum is documented but not implemented (confirmed contract mismatch).**
   - Config comment describes percentage brokerage as e.g. 0.1% or 0.25% with a possible ₹20 minimum.
   - Implementation calculates only turnover × percentage rate for each leg; there is no minimum-brokerage field or minimum application.
   - Classification: CONFIRMED mismatch between documented example/contract and calculation. The minimum is broker-specific; no universal minimum should be assumed.

3. **PTC-03 — Slippage configuration is inert (confirmed code-path gap).**
   - `slippagePct` is declared and defaults to zero, but `calculatePaperTradeNetMetrics()` does not apply it to entry/exit execution prices or P&L. The store calls `calculatePaperTradeRealizedMetrics()` without a custom config.
   - Classification: CONFIRMED unused configuration field. Current default zero makes it non-impacting in the current default path; any caller expecting non-zero slippage to be modeled will receive no adjustment.

4. **PTC-04 — Broker-specific DP charges are not represented by the default UI path (confirmed limitation).**
   - `dpChargesInr` defaults to zero and is optional; the server close path calls the calculation with defaults. The UI disclosure lists STT, NSE, SEBI, stamp duty, GST and zero brokerage, but no DP fee or selected broker profile.
   - Zerodha's current public charge page, for example, lists ₹15.34 per scrip on stock sale (including CDSL, broker DP fee and GST). This is only an example of broker-specific variation, not a universal rate.
   - Classification: CONFIRMED limitation / underestimation for brokers charging DP debit fees unless separately configured; no such setting is wired into the shown close-trade UI path.
   - Reference: https://zerodha.com/charges

5. **PTC-05 — Historical closed-trade charge assumptions are not snapshotted (confirmed data-model limitation; future-change risk).**
   - `sanitizeIncomingPaperTrade()` recalculates all closed-trade gross/net/charge metrics from entry, exit and quantity using the current default charge configuration, ignoring the stored charge breakdown as the source of truth.
   - `PaperTrade` stores a charges breakdown but no effective-date/config snapshot. `isStoredPaperTradeRecordShape()` compares stored realized/net values against newly normalized values (or legacy gross values).
   - Classification: CONFIRMED absence of per-trade assumption snapshot; conditional risk that historic net results can change or the file can fail shape validation if default rates/configuration change. No current data-loss event reproduced.

6. **PTC-06 — “NSE Cash Delivery Costs Audited” label overstates independent validation (confirmed disclosure issue).**
   - Added tests assert the same implementation constants/formulas; they do not independently establish the current applicable rates or broker-specific costs.
   - Independent cross-check: NSE's published SEBI turnover fee is ₹10/crore; NSE stamp-duty page lists 0.015% buyer-side delivery stamp duty; NSE circular NSE/FA/64232 sets cash transaction charge at ₹2.97 per lakh each side from 1 October 2024. Zerodha's published charge table confirms 0.1% STT on both delivery sides and 18% GST on brokerage + SEBI + transaction charges, and separately explains its broker-specific DP fee.
   - Classification: CONFIRMED unsupported breadth of UI claim. Several statutory rates match public references, but this does not validate every broker charge, DP charge, rounding convention or the app's complete “audited” claim.
   - References:
     - https://www.nseindia.com/static/invest/first-time-investor-sebi-turnover-fees-stt-other-levies
     - https://www.nseindia.in/static/invest/first-time-investor-stamp-duty-charges-taxes
     - https://smifs.com/uploads/638654767695492460_Revision_20in_20_Transaction_20_Charges_20w_e_f_20_October_2001_202024_57d35a4930.pdf
     - https://zerodha.com/charges

### Rate cross-check result
- SEBI fee ₹10/crore: matches NSE published rate.
- NSE cash transaction fee ₹2.97/lakh each side from 1 October 2024: matches NSE circular.
- Delivery stamp duty 0.015% buyer side: matches NSE published rate.
- Equity delivery STT 0.1% both sides: matches current broker guidance and published investor disclosures.
- GST 18% on brokerage + exchange transaction + SEBI charges: matches broker's current disclosed charge structure.
- STT rounding: app default exact-paise differs from Zerodha's nearest-rupee guidance.
- DP and brokerage: broker/account specific; app defaults are not a universal broker charge schedule.

### Test-evidence boundary
- Source and test-file inspection only; no test suite executed in this audit.
- Existing charge tests largely assert the implementation's own configured constants and expected outputs. They do not test nearest-rupee STT rounding, non-zero slippage behavior, percentage brokerage minimums, broker-specific DP defaults, or config changes across historical closed trades.
- No production code, tests, UI, formulas, scanner thresholds, stock-selection rules, or data files modified. No remediation performed.

### Disposition
- PTC-01 through PTC-06 recorded as confirmed code/documentation discrepancies or limitations as described above; PTC-05's operational impact remains conditional on configuration changes.
- Fundamental Refresh statuses remain unchanged: TT-45 confirmed; TT-46 UI impact evidence; TT-47/TT-48 open conditional pending genuine failure injection.
- `TT45TEST` remains in the live fundamental override JSON; no cleanup performed.
- Paper Trading audit remains read-only and separate from the scanner audit.


## Paper Trading persistence, client vault and recovery-path audit — read-only (2026-12-13)

Scope: `server/paperTradePersistence.ts`, `server/paperTradeSync.ts`, `server/paperTradeStore.ts`, `src/utils/paperTradeClient.ts`, `src/utils/paperTradeClientStats.ts`, and adjacent tests at commit `bf33e80cb04c3df5525b4d2823ac2a2ee77f12bf`. Source inspection only; no tests executed.

### Findings

1. **PTS-01 — Client-closed-trade recovery does not persist the new charge breakdown (confirmed recovery-path omission).**
   - `mergeClientClosedPaperTrade()` converts a server OPEN record to CLOSED and copies exit facts, `realizedPnlInr`, `realizedPnlPct`, `rMultiple`, notes and close timestamp.
   - It does not copy `grossPnlInr`, `grossPnlPct`, `totalChargesInr`, `charges`, `netPnlInr`, `netPnlPct`, `grossRMultiple` or `netRMultiple` from the validated restored record.
   - The later store sanitizer recalculates these values from the current default assumptions when reading, so this is not proven to blank the immediate UI after reload; it does mean the recovery write omits the persisted breakdown/snapshot.
   - Classification: CONFIRMED incomplete recovery persistence; overlaps PTC-05 historical-assumption snapshot risk. The dedicated server rollback + client SELL recovery scenario is not covered by the inspected tests.

2. **PTS-02 — Browser vault also recalculates rather than preserving stored charge facts (confirmed behavior; overlaps PTC-05).**
   - `sanitizePaperTradeVaultRecord()` recomputes closed-trade metrics from entry/exit/quantity using current defaults and returns a new record containing those computed values; it does not preserve stored charge breakdown or a configuration/effective-date snapshot.
   - `readPaperVault()`, `stripMarks()`, and `mergePortfolioIntoVault()` use this sanitizer, so vault read/merge cycles re-derive historical net results.
   - Classification: CONFIRMED behavior; historical result drift remains conditional on charge assumptions changing.

3. **PTS-03 — Recovery-path test coverage gap.**
   - Existing inspected tests cover malformed closed trades, open-trade allocation restore, close persistence/reload, and client sanitizer calculations.
   - No inspected test directly exercises `mergeClientClosedPaperTrade()` with a server-rolled-back SELL and asserts the recovered stored record's gross/charge/net fields.
   - Classification: TEST GAP; not an independently reproduced runtime defect.

4. **PTS-04 — File-size guard.**
   - Paper-trade serialization enforces a 50 MiB cap using UTF-8 byte length before persistence. This matches the repository's stated 50 MB data-file ceiling; no issue observed in this source path.

### Verification boundaries
- Read-only source/test inspection; no runtime tests, simulated rollback, browser localStorage run, or server persistence replay performed.
- No production code, tests, UI, formulas, thresholds, scanner selection rules or data files modified. No remediation performed.
- PTC-05 remains the canonical historical-assumption snapshot issue; PTS-01/02 are concrete persistence paths demonstrating why that limitation matters.


## Paper Trading local-vault persistence failure handling — read-only (2026-12-13)

Scope: current default-branch source, `src/utils/paperTradeClient.ts` (`writePaperVault()` and `syncAndLoadPaperPortfolio()`). Source inspection only; no runtime/browser quota test executed.

### Finding

- **PTS-05 — Local vault write failure is silently swallowed (confirmed code-path gap).**
  - `writePaperVault()` wraps `window.localStorage.setItem()` in a catch block and ignores storage/quota exceptions without returning a success/failure result.
  - `syncAndLoadPaperPortfolio()` calls `writePaperVault()` after receiving the server sync response, then notifies listeners and returns the portfolio/restored count without knowing whether the local vault write succeeded.
  - Therefore a successful server sync response does not prove the browser recovery vault was updated. Under storage quota/security failures, the UI-facing caller can continue normally while the local backup remains stale.
  - Classification: CONFIRMED silent local-backup persistence failure path; no evidence of server-side trade loss or an actual quota failure in production.

### Verification boundaries
- Static source-path inspection only. No browser localStorage quota/security exception injection, runtime replay, or automated test execution.
- No code, tests, UI, data, formulas, thresholds, scanner rules, or trading rules modified. No remediation performed.
- PTS-05 is distinct from PTS-01/02: PTS-01/02 concern recovery record contents and historical metric recomputation; PTS-05 concerns failure observability when persisting the client-side vault itself.


## Paper Trading sync/delete tombstone retention — read-only (2026-12-13)

Scope: current default-branch source `server/paperTradeStore.ts` (`syncPaperTrades()`) and `src/utils/paperTradeClient.ts` (`mergePortfolioIntoVault()`, `removeTradeFromVault()`). Static source inspection only.

### Finding

- **PTS-06 — Bounded delete-tombstone retention can permit stale-backup resurrection (OPEN / CONDITIONAL RISK).**
  - Server sync merges server and client deleted IDs, then retains only the last 200 via `slice(-200)`.
  - Browser vault deletion and merge paths also retain only the last 200 deleted IDs.
  - A stale client backup containing a trade whose deletion tombstone has aged out could be submitted after more than 200 later deletions. If that ID is no longer present in server tombstones or server trades, the sync path may treat the stale client record as client-only and restore it (subject to normal restore validation/allocation rules).
  - Classification: OPEN / CONDITIONAL. This requires a specific sequence: more than 200 retained/deletion IDs, an older stale client backup, and a later sync after the relevant tombstone has been pruned. No reproduction or production occurrence established.

### Related behavior reviewed
- When a client tombstone matches an existing server trade, the server filters that trade and persists the merged tombstone set if the trade count changes.
- A client tombstone for an ID absent from server trades does not itself prove a data-loss issue; the material risk is expiry of a previously relevant tombstone before an old backup is presented.

### Verification boundaries
- Static source inspection only; no 201+ deletion sequence, stale backup replay, or automated tests executed.
- No production code, tests, data, UI, formulas, scanner rules, or trading rules modified. No remediation performed.


## Paper Trading recovery merge financial-field completeness — read-only (2026-12-13)

Scope: server/paperTradeSync.ts (mergeClientClosedPaperTrade) and server/paperTradeStore.ts (sanitizeIncomingPaperTrade, syncPaperTrades). Static source inspection only.

### Finding

- **PTS-07 — Recovered CLOSED trade omits gross/net/charge breakdown fields (CONFIRMED CODE DEFECT).**
  - sanitizeIncomingPaperTrade() recalculates a complete realized metrics object for a valid CLOSED client record, including gross P&L, total charges, charges breakdown, net P&L, and gross/net R multiples.
  - mergeClientClosedPaperTrade() constructs the recovered record by spreading the existing OPEN server record and copying only status, exit date/price/source, realizedPnlInr, realizedPnlPct, rMultiple, notes, and closed timestamp.
  - It does not copy grossPnlInr, grossPnlPct, totalChargesInr, charges, netPnlInr, netPnlPct, grossRMultiple, or netRMultiple from the sanitized CLOSED record.
  - Since the spread base is the existing OPEN record, these omitted fields can remain null/stale after status becomes CLOSED. This is a confirmed incomplete recovery-record construction path.
  - Relationship: PTS-07 is the precise root cause/evidence for the previously logged PTS-01 recovery-breakdown concern; do not count it as a separate independent incident.

### Additional sync behavior checked
- OPEN client-only restores pass through validateOpenPaperTradeRestoreAllocation() and the shared allocator, which enforces four-open-position and ₹1,00,000 portfolio caps. This inspection did not establish a bypass of those checks.
- Server tombstones and client tombstones both take precedence over incoming client records; records with either deleted ID are skipped.
- sanitizeIncomingPaperTrade() truncates IDs to 80 characters. A collision between distinct longer IDs is theoretically possible, but no actual duplicate/collision replay was performed; keep as an unconfirmed edge case, not a confirmed defect.
- Duplicate client records with the same ID are processed sequentially through the same byId map. There is no explicit duplicate-ID rejection; order can affect whether a client-only record is first restored OPEN and later eligible for OPEN-to-CLOSED recovery. No runtime reproduction performed; do not classify as a confirmed defect without defining expected duplicate-payload semantics.

### Verification boundaries
- Static source inspection only; no sync replay, duplicate-ID injection, allocation boundary test, or automated test execution.
- No production code, tests, data, UI, formulas, scanner rules, or trading rules modified. No remediation performed.


## Google AI Studio reconciliation report — independent source cross-check (2026-12-13)

The Google AI Studio report was compared against the current default-branch source and existing tests. This entry corrects unsupported classifications; it does not authorize remediation.

### Reconciliation outcomes

- **PTS-05 — CONFIRMED; test gap remains.** Current `writePaperVault()` catches and ignores localStorage setItem exceptions. No inspected test injects a storage write failure. The report's finding is consistent with source.
- **PTS-06 — OPEN / CONDITIONAL RISK; not established as fixed or fully covered.** The 200-ID cap is a bounded-retention design choice, but bounding alone does not prove safe deletion semantics. Existing inspected tests do not demonstrate a sequence of more than 200 deletions followed by replay of a stale client backup. A dedicated 201+ tombstone overflow plus stale-backup replay test is still needed. Keep the earlier PTS-06 risk classification.
- **PTS-07 — CONFIRMED CODE DEFECT; test gap remains.** The current `mergeClientClosedPaperTrade()` omits gross P&L, total charges, charge breakdown, net P&L, and gross/net R-multiple fields when merging a recovered CLOSED client trade into an OPEN server record. Existing `server/paperTradeSync.test.ts` tests compatible recovery and entry-basis preservation, but the inspected assertion block does not establish preservation of the omitted financial breakdown. The Google report's finding is consistent but incomplete: it should also list `netPnlPct`, `grossRMultiple`, and `netRMultiple` among the omitted fields.
- **Brokerage minimum — CONFIRMED CONFIG/MODEL GAP, conditional on intended percentage-brokerage semantics.** The PERCENTAGE branch calculates turnover multiplied by `percentageBrokerageRate` without a minimum floor, despite the interface comment's example describing percentage brokerage with a minimum. This is not a universal defect for every broker model; it is a mismatch if the configured percentage model is intended to represent a broker with a per-leg minimum.
- **Slippage — CONFIRMED INERT CONFIGURATION.** `slippagePct` exists in the config and defaults to zero, but the inspected charge/metrics calculation does not apply it to execution prices or net metrics. Non-zero configuration therefore has no effect in this calculation path. Treat as a confirmed code gap, not a production loss event.
- **Historical closed-trade charge assumptions — NOT FIXED / OPEN CONDITIONAL RISK.** Current client/server sanitization recalculates realized metrics using the active charge calculation rather than preserving an immutable per-trade charge-config snapshot. The existence of dynamic recalculation does not prove historical assumptions are preserved; if rates/configuration change, old trade metrics can drift. No config-change replay was run in this reconciliation.
- **UI 'fully audited' claim — NOT VERIFIED from the report alone.** Displaying statutory rates and brokerage labels does not independently validate all broker-specific fees, minimum brokerage, DP charges, slippage, or historical assumptions. Exact UI wording and context must be checked before classifying the claim as accurate.

### Test-suite evidence limits
- Google AI Studio reports 48/48 tests passed with the stated command and six test files. This report is recorded as user-provided execution evidence, not independently reproduced in this audit environment.
- Test count and suite summaries do not by themselves prove coverage of the named failure scenarios. In particular, no inspected assertion demonstrated PTS-05 localStorage exception handling or PTS-07 financial-breakdown preservation. The inspected tombstone tests also did not demonstrate the 201+ deletion/stale-backup sequence.
- No production code, tests, data, UI, formulas, thresholds, scanner rules, or trading rules modified. No remediation performed.


## Paper Trading PTS-05 / PTS-07 remediation report — GitHub sync verification (2026-12-13)

Google AI Studio supplied a remediation report claiming PTS-05 and PTS-07 fixes, regression tests, 50/50 Paper Trading tests, successful Vite production build, and clean typecheck/lint. This claim was independently checked against GitHub.

- **Default branch state:** `main` remained at `a578a29d06363e60f53baba03a832b0cb07ed066` during this check. No remediation commit for PTS-05 or PTS-07 was present on `main`.
- **PTS-05 source remains unchanged on main:** `src/utils/paperTradeClient.ts` still catches `localStorage.setItem()` exceptions and ignores them. The claimed explicit throw is not present.
- **PTS-05 regression test not present on main:** fetched `src/utils/paperTradeClient.test.ts` did not contain the claimed storage-failure assertion.
- **PTS-07 source remains unchanged on main:** `server/paperTradeSync.ts` `mergeClientClosedPaperTrade()` still copies only status, exit metadata, `realizedPnlInr`, `realizedPnlPct`, `rMultiple`, notes, and closed timestamp; it does not attach the claimed complete gross/charges/net/R-multiple breakdown.
- **PTS-07 regression assertions not present on main:** inspected `server/paperTradeSync.test.ts` did not assert complete financial breakdown preservation for recovered CLOSED trades.
- **Verification classification:** Google AI Studio's reported 50/50 tests, production build, typecheck, and lint are **USER-REPORTED / NOT INDEPENDENTLY VERIFIED** in this GitHub audit. They cannot be attributed to the current GitHub main commit until the corresponding changes are pushed and checked.
- **Scope boundary:** no production code, tests, UI, data, scanner rules, formulas, thresholds, or trading rules were modified by this audit check. No remediation commit or merge was made.

### Required next verification gate

After Google AI Studio syncs the remediation to GitHub, inspect the exact commit/branch diff, verify only the intended PTS-05 / PTS-07 files changed, inspect regression tests and financial metric calculation inputs, and rerun the focused/full Paper Trading tests plus build/typecheck/lint from that exact commit before classifying either item as fixed.


## Paper Trading PTS-05 / PTS-07 — remote main verification (2026-12-14)

The user supplied local commit SHA `668190f57e013bad60264425fbc7a804e2ffe869` on branch `audit/pts-05-pts-07-remediation`, reporting push pending. Independent GitHub inspection found a different but matching remediation commit already at the tip of `main`:

- **Remote reported SHA/branch:** SHA `668190f57e013bad60264425fbc7a804e2ffe869` is not found by GitHub commit lookup; branch search for `audit/pts-05-pts-07-remediation` returns no branch.
- **Actual remote main HEAD:** `053ef115dc15dfb064f052e95b4cc2209510522b`, commit message `test(paper-trade): calculate complete financial breakdown on trade sync and throw on localStorage write failure`, parent `0514901042df73ae1ddb2ee02b6f94deb46e85fe`.
- **Changed files:** exactly the four intended files: `src/utils/paperTradeClient.ts`, `src/utils/paperTradeClient.test.ts`, `server/paperTradeSync.ts`, and `server/paperTradeSync.test.ts`. No scanner selection, T1/T2/T3, Delivery A/B, formula, or portfolio-limit source file appears in this commit diff.
- **PTS-05 source:** `writePaperVault()` now throws a descriptive `LocalStorage vault write failed` error after a storage exception rather than swallowing it. The new test injects a throwing `setItem()` and asserts `mergePortfolioIntoVault()` throws. Static source/test review supports the fix; no browser runtime quota/security test was run.
- **PTS-07 source:** `mergeClientClosedPaperTrade()` now calculates realized metrics from the server's existing entry price, quantity, stop loss, and restored exit price, and assigns gross P&L, gross %, charges, total charges, net P&L, net %, gross/net R multiples, and realized aliases. This preserves server entry basis and avoids trusting client-calculated financial totals. The new regression test asserts gross P&L, non-null charges, total charges, net P&L, realized P&L, and R multiple. It does not individually assert `netPnlPct`, `grossRMultiple`, or `netRMultiple`; those fields are present in source assignments but have a narrower direct assertion gap.
- **PR / merge status:** GitHub currently reports no open PRs. The remediation commit is already the `main` HEAD; it is not represented as a PR merge in this verification. Do not describe the user's supplied SHA as pushed or merged; the remote SHA is different.
- **CI evidence:** commit status endpoint currently reports `pending` with zero status entries. The reported 50/50 tests, Vite build, typecheck, and lint remain user-reported and were not independently executed in this audit environment. No green CI result is established by this check.
- **Disposition:** PTS-05 and PTS-07 implementation changes are **PRESENT ON REMOTE MAIN — SOURCE REVIEW PASS**. Regression tests are present; PTS-07's three listed metric fields lack individual assertions. Full validation gate remains open pending CI/test/build/typecheck/lint evidence. PTS-06 and PTC-05 historical charge-assumption snapshot risk are unchanged and remain open as previously classified.

No code, tests, UI, formulas, thresholds, scanner rules, or trading rules were changed by this audit. This entry is documentation-only and records the SHA mismatch to prevent duplicate remediation work.


## Paper Trading remediation CI verification — 2026-12-14

GitHub Actions run **CI #1244** for commit `053ef115dc15dfb064f052e95b4cc2209510522b` completed with conclusion **SUCCESS** (run ID `49147795343`). The single `verify` job completed successfully. Its steps explicitly report success for: dependency installation, official NSE security-master snapshot validation, TypeScript typecheck, lint, unit and regression tests, application production build, and production server-runner installation verification. This is independent GitHub Actions evidence for the exact remote commit, and supersedes the earlier pending-CI status recorded above.

- **CI disposition:** FULL CI PASS for commit `053ef115dc15dfb064f052e95b4cc2209510522b`.
- **PTS-05:** Source fix and regression test present; CI test step passed. Browser-level quota/security exception and post-server-success UI recovery scenario were not separately exercised by the inspected regression test, so the previously noted conditional integration risk remains open.
- **PTS-07:** Source fix and regression test present; CI test step passed. Test asserts gross P&L, charges non-null, total charges, net P&L, realized P&L and R multiple. Individual assertions for `netPnlPct`, `grossRMultiple`, and `netRMultiple` remain absent, although source assigns them from the shared calculation result. Record this as a narrow assertion-coverage gap, not a demonstrated runtime defect.
- No production code, tests, UI, data, formulas, thresholds, scanner rules, or trading rules were changed by this audit. No merge action was taken; the verified commit is already the remote `main` HEAD.


## Paper Trading PTS-05 integration follow-up — client/server outcome messaging (2026-12-14)

Read-only cross-layer review of `src/utils/paperTradeClient.ts` and `src/components/PaperTradingPanel.tsx` on `main` identified a confirmed outcome-reporting inconsistency exposed by the PTS-05 change:

- `executePaperBuy()` and `executePaperSell()` first await the server API response and parse its successful JSON, then call `mergePortfolioIntoVault()`. That function calls `writePaperVault()`, which now throws if `localStorage.setItem()` fails.
- The Paper Trading panel's BUY and SELL handlers wrap the entire client call in one `try/catch`. Any local vault write exception is therefore caught by the same handler that labels the operation `Paper BUY failed` / `Paper SELL failed`.
- Consequently, when the server has already accepted the trade but the subsequent local backup write fails, the UI can report the BUY/SELL as failed even though the server mutation succeeded. The server response is not rolled back by this client-side exception. This is a **confirmed source-level cross-layer reporting defect / integration risk**, not a claim that a real browser storage failure was reproduced. Classify separately as **PTS-08 — server-success/local-vault-failure outcome ambiguity**.
- The same exception can prevent the handler from applying the returned server portfolio to component state and from displaying its normal success notice. A subsequent reload/sync may recover the server-authoritative state, but that recovery was not runtime-tested here.
- `syncAndLoadPaperPortfolio()` likewise writes the server-returned portfolio to local storage after a successful sync response; if that write throws, `loadPortfolio()` falls back to the browser vault and displays the error. This is an explicit sync/backup failure signal, but the fallback can be stale and should not be mistaken for server rollback.

### Classification and scope
- **PTS-05:** the original silent storage-write failure is fixed in source and covered by the passing CI regression suite.
- **PTS-08:** new confirmed source-level UI outcome ambiguity, triggered only when a post-response local vault write fails. No browser storage-failure integration test or server-state verification was performed.
- **PTS-07 assertion gap:** source assigns `netPnlPct`, `grossRMultiple`, and `netRMultiple`; existing regression test does not individually assert these three fields. This remains a test-coverage gap, not a demonstrated calculation defect.
- No production code, tests, UI, data, formulas, thresholds, scanner rules, or trading rules were changed. No remediation or merge was performed.


## PTS-08 remediation specification — review-only, no implementation authorized (2026-12-14)

Based on the verified call sequence in `src/utils/paperTradeClient.ts` and `src/components/PaperTradingPanel.tsx`, the safe remediation must distinguish the server mutation result from local backup persistence. Do not treat a post-response localStorage exception as proof that the server BUY/SELL failed, and do not automatically replay the mutation.

### Required behavior
1. Once a successful server response has been parsed, preserve and apply its authoritative `trade` and `portfolio` to the client/UI even if the subsequent local vault write fails.
2. Surface a separate, explicit local-backup warning (for example, “Trade saved on server; browser backup could not be updated”). Do not show the generic BUY/SELL failure message for this state.
3. Do not automatically retry the BUY/SELL POST after a local backup failure; a replay could create a duplicate BUY or repeat a SELL request.
4. Keep the local-storage exception observable. Do not silently swallow it or label backup persistence as successful.
5. For sync/load, distinguish “server sync succeeded, local backup failed” from “server request failed”; show server-returned portfolio in memory where possible and clearly indicate backup state. A stale browser fallback must not overwrite or masquerade as the server-authoritative result.

### Minimum regression coverage required before closure
- BUY: mock a successful server response, then make `localStorage.setItem` throw; assert the server request occurs once, authoritative returned portfolio/trade is retained in client state/result, and UI presents a backup warning rather than “Paper BUY failed”.
- SELL: same scenario; assert the returned CLOSED trade and financial breakdown are retained, request is not replayed, and UI presents a backup warning rather than “Paper SELL failed”.
- Sync: successful sync response followed by local write failure; assert the server portfolio is still surfaced as authoritative in-memory data and backup failure is separately indicated.
- Negative control: actual server/API rejection continues to show the operation failure path.
- Browser-level or component-level integration test should exercise the real handler path; unit test of `writePaperVault` throwing alone is insufficient.

### Scope safeguards
No changes to trading rules, BUY/SELL validation, allocation, portfolio caps, charge formulas, scanner selection, or server mutation semantics. No automatic retry or new feature. Keep the fix limited to correct result/error classification and UI state reporting. PTS-08 remains **OPEN — remediation not started** pending explicit user approval and a reproducible regression test plan.


## PTS-07 remaining assertion review — 2026-12-14

Re-read `server/paperTradeSync.ts`, `server/paperTradeAllocation.ts`, `src/utils/paperTradeCharges.ts`, and `server/paperTradeSync.test.ts` on `main`.

- `mergeClientClosedPaperTrade()` obtains a `PaperTradeRealizedMetrics` result from `calculatePaperTradeRealizedMetrics()` and explicitly assigns `netPnlPct`, `grossRMultiple`, and `netRMultiple` to the returned closed trade.
- The shared calculation defines `netPnlPct = netPnlInr / buyCapital * 100`; `grossRMultiple = (exitPrice - entryPrice) / riskPerShare`; `netRMultiple = netPnlInr / totalRiskInr`, rounded to paise/2 decimal places. For the existing regression fixture (entry ₹100, quantity 10, stop ₹90, exit ₹110, net P&L ₹97.67), expected values are `netPnlPct = 9.77`, `grossRMultiple = 1`, `netRMultiple = 0.98`.
- Existing PTS-07 regression asserts gross P&L, charges presence, total charges, net P&L, realized P&L and legacy `rMultiple`, but does **not** individually assert the three fields above.

**Classification:** source assignments are present and calculation path is shared; no calculation defect demonstrated. Keep PTS-07 as **FIX SOURCE VERIFIED / ASSERTION-COVERAGE GAP OPEN** until the three explicit assertions are added and the regression suite passes. This is a test-hardening task only, not a change to formulas or trading behavior. No code/tests changed in this audit. No merge action taken.


## PTS-06 tombstone retention — source and test-coverage recheck (2026-12-14)

Read-only review of `server/paperTradeStore.ts`, `server/paperTradeSync.ts`, `server.ts`, `src/utils/paperTradeClient.ts`, and the corresponding Paper Trading tests on `main`.

- Server `deletePaperTrade()` adds the deleted ID to a Set and persists only `Array.from(deletedSet).slice(-200)`.
- Client `removeTradeFromVault()` does the same for local vault tombstones. `mergePortfolioIntoVault()` and the post-sync local write also cap retained IDs at 200.
- The API forwards client `deletedIds` to `syncPaperTrades()`. Sync filters current server trades by client tombstones, filters incoming client backup rows against both server and client tombstone sets, then persists only the latest 200 IDs from their union.
- Therefore, after an older ID ages out of both effective tombstone histories, a stale client backup that still contains that deleted trade and does not carry its deletion marker can be accepted as a missing client-only trade, subject to incoming-record validation and open-trade allocation checks. This is a source-derived conditional resurrection path, not a reproduced runtime incident.
- Rechecked `server/paperTradeStore.test.ts`, `server/paperTradeSync.test.ts`, and `src/utils/paperTradeClient.test.ts`: no test was found that creates more than 200 deletions and then syncs a stale backup containing an aged-out deleted trade. No test establishes the opposite behavior either.

**Classification:** PTS-06 remains **OPEN — CONFIRMED RETENTION LIMIT / CONDITIONAL STALE-BACKUP RESURRECTION RISK**. The bounded retention is explicit code behavior, but its safety after >200 later deletions is not proven. Required proof test: delete an initial trade, generate enough subsequent unique deletions to evict its ID from both server and client retained sets, then submit a pre-deletion stale backup containing the original trade and assert whether it is restored. Test must use isolated temporary storage and must not touch live portfolio data.

No production code, tests, trading rules, or UI changed. No runtime reproduction, fix, PR, or merge was performed.


## PTS-06 isolated regression-test plan — 2026-12-14 (plan only)

Reviewed the existing temporary-storage test pattern in `server/paperTradeStore.test.ts` and the package test command. Existing tests use `fs.mkdtempSync(path.join(os.tmpdir(), ...))`, create `data/research/paper_trades.json`, switch `process.cwd()` to that isolated root, and restore the previous working directory plus remove the temporary directory in `finally`. The package test runner is configured with `--test-concurrency=1`, which is important because the tests temporarily change the process-wide working directory.

**Proposed regression scenario (not implemented or executed):**
1. Create a unique temporary root and seed its paper-trade JSON file with 201 valid uniquely identified trades and an empty `deletedIds` list. Keep the fixture deterministic; do not point at the repository's real `data/research/paper_trades.json`.
2. Preserve a copy of the first trade as a simulated stale client backup from before its deletion.
3. Call the real `deletePaperTrade(id)` path for all 201 seeded IDs, using only the temporary root. After each call or at the end, inspect the temporary JSON file.
4. Assert the first ID has aged out of the server's 200-entry tombstone set and the trade itself is absent immediately after deletion.
5. Call `syncPaperTrades({ clientTrades: [staleTrade], deletedIds: [], fetchLive: false })` to simulate an old client vault that still contains the deleted row and has no corresponding deletion marker.
6. Assert and record the observed behavior: whether `restoredCount` increments and whether the deleted ID reappears in the temporary server file. Under the currently reviewed implementation, the expected reproduction is restoration after the tombstone has aged out; this expectation is a hypothesis from static source review until the test is actually run.
7. In `finally`, restore the original working directory and recursively remove the temporary root. Assert the real repository data file was never opened or changed.

**Safety / scope:** this plan is for a deterministic isolated regression test only. It does not authorize a production fix, test-file edit, live-data manipulation, scanner/rule change, PR, or merge. If a test is later authorized, include a control case proving a trade whose tombstone remains within the retained 200 is still rejected during stale-backup sync. Also ensure fixture IDs are unique and do not depend on live quotes; `fetchLive: false` is required for the sync step.

**Current status:** PTS-06 remains **OPEN — conditional stale-backup resurrection risk; static source path identified; regression reproduction pending**. No source or test files changed.


## PTS-06 regression reproduction — 2026-12-14

The previously planned isolated PTS-06 test was implemented in `server/paperTradeStore.test.ts` on branch `audit/pts-06-tombstone-regression`, commit `f108ab04752d88416fcfc1a2e556d0642fecec44`, PR #77 (open, not merged): https://github.com/digitalmf78-pixel/Stock-under-observation-/pull/77.

**Observed regression result:** the new subtest `paper-trade tombstone retention blocks recent stale restores but allows an aged-out ID to return` passed in the focused Paper Trading CI log as test 29. It seeded 201 closed trades in an OS temporary directory, deleted them through `deletePaperTrade()`, verified the oldest ID was evicted while the newest remained in the 200-entry tombstone list, then synced a stale client backup containing both. Exactly one trade was restored: the aged-out ID. The ID whose tombstone remained was not restored. Test duration was approximately 2.17 seconds. This confirms the conditional stale-backup resurrection path under the tested server-store flow.

**Validation observed:** focused Paper Trading workflow run `49149184478` completed the Paper Trading regression job successfully; Typecheck, Lint, Paper Trading execution/allocation/provenance/sync/vault regressions, and independent build all passed. Full CI run `49149184472` had NSE security-master validation, Typecheck, and Lint passed; full unit/regression suite was still running at the time of this note, with production build and server-runner verification pending. Do not describe full CI as passed until its run is complete.

**Classification update:** PTS-06 is now **CONFIRMED DEFECT / REPRODUCED** for stale client backup resurrection after tombstone eviction. This is no longer merely a conditional risk. The bounded 200-ID retention is the trigger; the test demonstrates a deleted closed trade can re-enter the server trade list after its tombstone ages out. No production code or trading rules were changed. The test exists only on the unmerged PR branch; no merge was performed and no live portfolio file was accessed.

**Next remediation decision:** any production mitigation requires separate explicit authorization. The current test-only PR is not approved for merge until the user reviews the result and decides whether to authorize a scoped remediation.


## PTS-06 remediation design review — 2026-12-14 (design only; no implementation authorized)

Reviewed the current server/client sync contract after the isolated regression reproduced stale-backup resurrection. The server accepts `clientTrades` and `deletedIds`; server and client each retain only the last 200 deletion IDs. The sync path rejects a client row only when its ID is present in either retained set. The client sends a local `updatedAtUtc`, but the server sync contract does not use a server-issued portfolio revision or backup-generation token to establish whether the submitted snapshot predates a deletion. Therefore, merely increasing the 200-entry limit or relying on client timestamps would not provide a correctness guarantee for arbitrarily old backups.

**Design requirements for a safe fix:**
- A deletion must remain authoritative against any stale backup that predates it; it must not silently become eligible for restore solely because 200 later deletions occurred.
- Preserve legitimate recovery of client-only trades where the server never accepted the trade, including offline-created records if that workflow is supported.
- Avoid trusting client wall-clock timestamps as ordering authority.
- Keep the existing four-position / ₹1,00,000 allocation safeguards, SELL recovery semantics, 50 MiB trade-file limit, and current trading rules unchanged.
- Include migration behavior for existing files and older clients that send only `trades` + `deletedIds`; define a safe compatibility response rather than silently treating old snapshots as current.
- Add tests for stale snapshots across >200 deletions, recent tombstones, legitimate client-only restore, older-client payloads, restart/persistence, and size-limit behavior.

**Options assessed at design level:**
1. **Durable deletion ledger (preferred correctness direction):** retain deleted IDs independently of the bounded recent-sync list, with explicit persistence and size/compaction policy. Compaction must be based on a provable client acknowledgement/watermark or a documented backup-expiry contract; time-only or count-only eviction does not protect indefinitely stale backups.
2. **Server-issued revision / generation protocol:** version authoritative portfolio snapshots and require clients to identify the server revision their backup is based on. The server must distinguish legitimate client-only mutations from stale pre-deletion snapshots. This is stronger long-term protocol design but needs careful handling of offline BUY/SELL/DELETE operations and older clients.
3. **Simply raise/remove the 200 cap:** not sufficient as a complete guarantee without a storage-growth and old-client policy; removing the cap can also grow the main JSON file toward the existing 50 MiB limit.

**Recommendation:** do not implement a one-line `slice(-200)` removal as the final fix. First specify the deletion-ledger / revision compatibility contract, then implement only after explicit authorization and add the listed integration tests. PTS-06 remains **CONFIRMED DEFECT / REPRODUCED; REMEDIATION NOT STARTED**. No production code, tests, UI, data, scanner logic, or trading rules were changed by this design review. PR #77 remains test-only and unmerged; full CI run 49149184472 was still in progress at the time of review.


## PTS-06 durable tombstone remediation — merged and CI verified (2026-12-14)

- User explicitly authorized the PTS-06 production remediation and subsequent merge.
- PR #78 `fix(paper-trade): prevent stale backup resurrection after tombstone eviction` was squash-merged to `main` successfully. Merge commit: `5a6ebfb143a744fc9b0898428ba178a20bf41a89`.
- Exact PR head validated: `929616c6738134afc173c8ac81f972a0c77c5251`. Full CI run `49149882505` completed SUCCESS, including NSE Security Master validation, Typecheck, Lint, all unit/regression tests, Production Build, and production server-runner installation verification. Paper Trading focused run `49149882420` and EMA21 RSI14 focused audit run `49149882421` also completed SUCCESS on the same PR head.
- Final PR diff contained exactly `server/paperTradeStore.ts` and `server/paperTradeStore.test.ts`; 74 additions and 4 deletions. Server deletion tombstones are no longer truncated to the latest 200 IDs, newly received client deletion markers are persisted, and regression coverage verifies 201 retained tombstones, rejection of stale backup rows, and persistence of a client-only deletion marker.
- Existing 50 MiB paper-trades file guard remains. Historical tombstones evicted before deployment cannot be reconstructed automatically. No scanner-selection logic, T1/T2/T3, BUY/SELL validation, allocation caps, charges, UI, or live portfolio data was changed.
- PR #77 was closed as superseded by merged PR #78; it was not merged. Open PR search returned no remaining open PRs at this checkpoint.
- **Disposition:** PTS-06 = FIX MERGED TO MAIN / FULL CI PASS. Do not repeat this audit unless relevant source/dependencies change or a regression is reported.


## Paper Trading PTS-08 — server-success / local-backup warning remediation (2026-12-14)

- PR #79 `fix(paper-trade): distinguish server success from browser backup failure` was squash-merged to `main` after exact-head review and Full CI completion. Merge commit: `15d4605e049843421f8097abc9b6e9608b6ca6f2`; PR head: `6b11b7d4613a5ab37f6f73208975562d02d79109`.
- Full CI run `49151187836` completed SUCCESS: NSE Security Master snapshot validation, Typecheck, Lint, unit/regression tests, application Build, and production server-runner verification all passed. Focused Paper Trading run `49151187688` and EMA21 RSI14 focused run `49151187686` also passed.
- Exact PR diff was reviewed: three files only — `src/utils/paperTradeClient.ts`, `src/components/PaperTradingPanel.tsx`, and `src/utils/paperTradeClient.test.ts` (191 additions, 22 deletions). Client BUY/SELL and sync paths preserve authoritative server results when local vault persistence fails, surface a separate `localBackupError`, and avoid automatic POST retries. UI applies returned portfolio and shows an amber backup warning instead of generic operation failure/success messaging. Tests cover BUY, SELL, sync, one-request behavior, and server-rejection negative control.
- No scanner-selection logic, T1/T2/T3, BUY/SELL validation, allocation caps, charges, server mutation semantics, or live portfolio data changed. Browser-rendered component integration remains a separately unexercised validation limitation; client boundary regression tests and Full CI passed.
- **Disposition:** PTS-08 = FIX MERGED TO MAIN / FULL CI PASS. Do not repeat unless source/dependencies change or a regression is reported.


## Paper Trading PTS-07 — recovered closed-trade financial metric assertion closure (2026-12-14)

- PR #80 `test(paper-trade): assert recovered financial metrics` was squash-merged to `main` after exact-head review. Merge commit: `16bc4fdaa55911e1641ebe94d8371f2d72634a6f`; PR head: `b8ae7724a45d4c596304de82ee265348e93aa725`.
- Exact PR diff changed only `server/paperTradeSync.test.ts`, adding explicit assertions for `netPnlPct = 9.77`, `grossRMultiple = 1`, and `netRMultiple = 0.98` on the existing recovered CLOSED trade fixture. No production/runtime code, formulas, charges, UI, scanner rules, or trading behavior changed.
- Full CI run `49173441165` (CI #1262) completed SUCCESS. NSE Security Master snapshot validation, Typecheck, Lint, all unit/regression tests, application Build, and production server-runner verification passed. Focused Paper Trading run `49173441139` and EMA21 RSI14 focused audit run `49173441152` also completed SUCCESS on the PR head.
- **Disposition:** PTS-07 = SOURCE VERIFIED / FINANCIAL METRIC ASSERTION COVERAGE CLOSED / MERGED TO MAIN / FULL CI PASS. Do not repeat unless relevant source/dependencies change or a regression is reported.


### TT-44 — committed-cache cross-check against current base fundamental CSV (2026-12-14)

- Re-read the current `main` source for `mergeIndianFundamentalsCache()`, `recomputeChecks()`, and `auditSevenMetricProfile()`. The merge still selects metric values independently from per-metric evidence: a null incoming value can retain `baseForMetrics.<metric>`, while incoming `metricEvidence` is merged over the base evidence.
- Inspected the actual committed `data/research/indian_fundamentals_cache.json` (837 symbols) and `data/inputs/fundamental_metrics.csv` (892 data rows) together. The persisted cache contains null metric values alongside evidence entries for multiple metrics (including non-comparable profit and non-computable interest-coverage statuses). Some of those symbols also have numeric values in the CSV base record.
- Important qualification from the current audit consumer: Screener-only evidence is explicitly returned as `BLOCKED` / secondary-only, and non-comparable profit or non-computable interest-coverage statuses null out the numeric value before threshold evaluation. For the sampled null-cache cases, the evidence was generally marked unavailable, Screener-secondary, or non-computable; this cross-check did **not** establish that a stale CSV value currently passes an official metric gate or is shown as a verified PASS/FAIL.
- A targeted join of the committed cache and CSV found no current case where a null cache metric with non-null evidence was paired with a non-null CSV base value **and** that evidence identified a complete official source tuple (`NSE XBRL` / `BSE Official Filing`, source URL and filing reference). This does not rule out a future or in-memory merge state, but it means TT-44 remains a conditional merge-contract weakness rather than a demonstrated live-symbol false PASS.
- **Disposition:** TT-44 remains **CONDITIONAL / NOT REPRODUCED IN CURRENT COMMITTED DATA**. Do not change thresholds, formulas, or selection logic. Next proof step, if remediation is pursued, is an isolated engine-level regression fixture with a verified base value/evidence pair and an incoming null value plus newer evidence; assert the merged value and evidence remain paired and that no stale value can become a verified PASS.
- No production code, test code, dataset, or UI changed. No tests were run. This entry is an audit-footprint update only.


## Turnaround Top TT-01 — effective EPS basis provenance (2026-12-14)

- PR #81 `audit/tt-01-effective-eps-basis` was squash-merged to `main` after exact-head diff review and Full CI completion. Merge commit: `d1c535310f4c39df011c7dff3d1d702421e1fdbb`; PR head: `2432a4bf26651c5db2b02484e755872c33598b64`.
- Full CI run `49194717874` completed SUCCESS: official NSE Security Master validation, Typecheck, Lint, all unit/regression tests, application Build, and production server-runner verification passed.
- Exact PR diff changed only `server/uturn.ts`, `src/types/trading.ts`, `src/components/UTurnStrategyMonitor.tsx`, `server/uturn.test.ts`, and the descriptive comment in `server.ts`. It exposes the existing effective EPS precedence as explicit provenance (`MANUAL_OVERRIDE`, `TWO_QUARTER_ANNUALIZED`, `REPORTED_TTM`, `LATEST_QUARTER_ANNUALIZED`, `UNAVAILABLE`) and labels the UI accordingly. Regression coverage checks all five bases plus the Peak-PE-only override case.
- No EPS precedence, valuation formula, Peak-PE logic, thresholds, EPS-jump gate, scanner selection, or trading rules changed.
- **Disposition:** TT-01 = FIX MERGED TO MAIN / FULL CI PASS. Do not repeat unless relevant source/dependencies change or a regression is reported.


## Turnaround Top TT-02 — manual override EPS-jump bypass disclosure (2026-12-14)

- PR #82 `fix(uturn): disclose manual override EPS-jump bypass` was squash-merged to `main` after exact-head diff review and Full CI completion. Merge commit: `e9bdaf08189732e7335a38261baca3bc133981cf`; PR head: `e7fa789eb69c034c0df1a133aff431027c0864e9`.
- Full CI run `49195462399` completed SUCCESS: official NSE Security Master validation, Typecheck, Lint, all unit/regression tests, application Build, and production server-runner verification passed.
- Exact PR diff changed only `server/uturn.ts`, `src/types/trading.ts`, `src/components/UTurnStrategyMonitor.tsx`, and `server/uturn.test.ts`. It exposes the evaluator's existing `hasCustomOverride` state as `epsJumpGateBypassed` in both return paths and shows a clear UI warning that quarterly EPS-jump confirmation is bypassed for a manual-override what-if valuation.
- Regression assertions cover manual Effective EPS override, Peak-PE-only override, and the no-override/unavailable path.
- No EPS-jump gate behavior, valuation formula, thresholds, scanner eligibility, stock-selection rules, or trading rules changed.
- **Disposition:** TT-02 = TRANSPARENCY FIX MERGED TO MAIN / FULL CI PASS. Do not repeat unless relevant source/dependencies change or a regression is reported.



## Turnaround Top TT-03 — EPS field-level source and freshness provenance (2026-12-14)

- PR #83 `audit/tt-03-eps-field-provenance` was squash-merged to `main` after exact-head diff review and Full CI completion. Merge commit: `dd720f749dc7072d7053b6baa04ad6c0788c4c81`; PR head: `5118017e6f1bebb5387cee606aed937b756778f4`.
- Full CI run `49198803106` (CI #1291) completed SUCCESS. Official NSE Security Master snapshot validation, Typecheck, Lint, all unit/regression tests, application Build, and production server-runner installation verification passed. Dashboard Refresh focused run `49198802925`, EMA21 RSI14 focused run `49198802981`, and Paper Trading focused run `49198802938` also completed SUCCESS on the same PR head.
- Exact PR diff changed 8 files: `server/epsProvenance.ts`, `server/epsProvenance.test.ts`, `server/indianFundamentals.ts`, `server/liveFetcher.ts`, `server/nsePipeline.ts`, `src/types/trading.ts`, `src/components/StockDetailView.tsx`, and `src/components/UTurnStrategyMonitor.tsx`.
- Quarterly prior/current EPS and TTM prior/current EPS now carry separate source, reporting period (left explicitly unavailable where parser cannot establish it), retrieval timestamp, and `REFRESHED` / `RETAINED` status. Provenance is carried through live fundamental records and both pipeline cache-merge paths; a retained numeric EPS keeps its original source and retrieval timestamp. A newly supplied EPS value without matching provenance is not attributed to the previous source. Layered merges preserve an existing `RETAINED` status.
- UI displays provenance independently for each EPS field. Regression tests cover fresh provenance, retained provenance, layered retained status, unavailable metadata, and prevention of false source attribution.
- No EPS selection precedence, EPS/PE valuation formula, EPS-jump gate, thresholds, scanner eligibility, stock-selection logic, or trading rules changed. No TTM reporting period was fabricated.
- **Disposition:** TT-03 = EPS FIELD-LEVEL PROVENANCE / FRESHNESS TRANSPARENCY FIX MERGED TO MAIN / FULL CI PASS. Do not repeat unless relevant source/dependencies change or a regression is reported.



### TT-17 — Scanner/API EPS eligibility mismatch revalidated on current main (2026-12-14)

- Rechecked current `main` source after TT-03 closure. Current blob SHAs: `server/nsePipeline.ts` `114351cf8bc66f84febb41bc02d9240f4f0eb7f5`; `server/uturn.ts` `0dbac19e46d44dc596a36cbad71ca02cc46a51bf`; `server.ts` `633317906391f62b364b3ce55f0c8fe3313eb957`; `server/uturn.test.ts` `53024cdf0607c6273775c222bce44ae5a04a3a7c`.
- Scanner snapshot builder still gates `topTurnEval` on quarterly EPS current > prior, positive `epsTtmCurr`, and positive trailing P/E (`server/nsePipeline.ts`, around lines 4897–4919). If that pre-gate fails, scanner `topTurnTarget`, `topTurnDistPct`, and `topTurnStatus` are null.
- Standalone `/api/stock/:symbol/uturn-top` reaches `getTurnaroundTopEvaluation()` without the scanner's `hasEpsJump` pre-gate. The shared evaluator selects effective EPS in this order: positive two-quarter annualized EPS, positive reported TTM EPS, then positive latest-quarter annualized EPS. Without a manual override it still rejects a non-increasing quarterly EPS pair. When effective EPS and Peak PE are available, it can return a calculated target even if reported `epsTtmCurr` is null/non-positive.
- The current unit tests explicitly cover the evaluator's latest-quarter annualized fallback with null TTM EPS and its two-quarter precedence (`server/uturn.test.ts`, around lines 464–583). No paired regression test was found that exercises the scanner snapshot and standalone API for the same fundamentals and asserts their eligibility/status/target outputs.
- **Classification:** TT-17 remains **CONFIRMED CROSS-PATH EPS ELIGIBILITY MISMATCH**. The source mismatch is reproduced by control-flow inspection; a live-symbol/runtime incident is not claimed. No test was run in this revalidation.
- **Contract decision required before remediation:** either preserve the scanner's stricter reported-TTM-positive requirement, or align scanner eligibility with the evaluator's automatic effective-EPS precedence (while preserving the quarterly EPS increase and positive-PE safeguards). The current evidence does not establish which contract the strategy owner intends. Do not relax the scanner gate, change formulas, or alter stock-selection behavior until that contract is explicitly chosen.
- No production code, tests, formulas, thresholds, UI, or selection rules changed. TT-17 remains open; next step is to confirm the canonical eligibility contract, then add paired scanner/API regression coverage before any scoped fix.


## TT-17 — Scanner/API automatic EPS eligibility alignment (CLOSED)
- Finding: scanner snapshot pre-gate required positive reported TTM EPS, while the standalone Turnaround Top evaluator accepts its existing automatic effective-EPS precedence. This could make scanner eligibility stricter than the evaluator for otherwise valid EPS fallback cases.
- Resolution: added shared `hasAutomaticTurnaroundTopEligibility()` in `server/uturn.ts` and used it from the scanner snapshot builder in `server/nsePipeline.ts`.
- Eligibility preserves finite quarterly EPS values with current quarter > previous quarter, positive effective EPS precedence (two-quarter annualized, then reported TTM, then latest-quarter annualized), and finite positive trailing P/E. Manual what-if overrides are not used by scanner eligibility.
- Scope guard: no valuation formula, baseline PE calculation, Peak-PE logic, EPS precedence inside the evaluator, or unrelated stock-selection thresholds/rules changed.
- Regression coverage: two-quarter annualized path, reported TTM fallback, latest-quarter annualized fallback, quarterly EPS decline rejection, zero P/E rejection, and nonpositive EPS rejection in `server/uturn.test.ts`.
- Verification: PR #84 head `ebcc7e1b20d2cd23e01c2ab0c94cf216084358d3`; Full CI run `49200159071` SUCCESS (NSE Security Master validation, Typecheck, Lint, Unit/Regression Tests, Production Build, production server runner). Focused Dashboard Refresh run `49200159022` SUCCESS; focused EMA21/RSI14 run `49200159088` SUCCESS; both independent builds SUCCESS.
- Merge: PR #84 squash-merged to `main`; merge commit `b61302b0f08f8c60f80c23dad3b79e899342729a`.
- Status: CLOSED. Re-audit only if these source files/dependencies change or a regression is reported.


## TT-44 — fundamental cache metric/evidence pairing remediation (CLOSED — 2026-12-14)

- PR #85 `TT-44: keep fundamental cache metric values paired with filing evidence` was squash-merged to `main` after exact-head CI verification. PR head: `df441cb77beb74c32f8c0e8f6c69206a39fb3354`; merge commit: `3fb667f6b36a191c9a4b9d4cba96920c63148490`.
- Root cause: `mergeIndianFundamentalsCache()` could retain an older numeric base metric when the incoming cache metric was null, while independently merging newer `metricEvidence`. This could detach the value from its evidence.
- Fix: each of the seven audited fundamental metrics now merges as a value/evidence pair. A finite incoming value is paired with its incoming evidence; a null incoming value with incoming evidence clears the stale numeric value and retains the new evidence; when neither arrives, the prior value and its prior evidence remain paired. Existing debt/equity validation and synthetic interest-coverage handling are preserved. Free cash flow remains outside this seven-metric change.
- Regression test in `server/fundamentalProvenance.test.ts` covers a prior numeric value with older official evidence followed by a null metric and newer official filing evidence; it asserts the stale value is cleared and the evidence period/source URL reflects the incoming filing. This is an isolated regression fixture, not a claim that a live-symbol false PASS was observed.
- Verification on exact PR head: Full CI run `49205059657` SUCCESS, including NSE Security Master snapshot validation, Typecheck, Lint, unit/regression tests, Production Build, and production server-runner verification. Dashboard Refresh focused run `49205059663` SUCCESS; EMA21 RSI14 focused run `49205059713` SUCCESS.
- No thresholds, formulas, scanner-selection rules, or UI features changed.
- **Disposition:** TT-44 = FIX MERGED TO MAIN / FULL CI PASS. Do not repeat unless relevant source/dependencies change or a regression is reported.


## TT-45 — Synthetic live fundamentals override removal (CLOSED — 2026-12-14)

- PR #86 was squash-merged to `main`; merge commit `5014b35923f7d45c2bd2bfd2e55f6f522dc776a`; PR head `8a351414b2fd48359ac4144eaea682b02c0a73a7`.
- Removed synthetic `TT45TEST` / `Test Co` entry from `data/research/live_fundamental_overrides.json`; added regression test in `server/fundamentalProvenance.test.ts` forbidding that production override record.
- Focused workflow `49206114820` PASS. Full CI `49206114888` PASS: NSE Security Master snapshot validation, Typecheck, Lint, unit/regression tests, application build, production server-runner verification.
- Scope: no scanner selection rules, thresholds, formulas, or trading logic changed.
- Audit footprint: `audit/footprints/TT-45.md` (commit `431db524e371aaf2a25d754f0aeb7cbf99e1c8e6`).
- **Disposition:** TT-45 FIX MERGED / FULL CI PASS. Do not repeat unless relevant source/dependency changes or regression is reported.


## Module 12 — Reload-to-GitHub archive dispatch evidence recheck (2026-12-14)

- Added audit footprint `audits/module-12-reload-dispatch-correlation-2026-12-14.md` (footprint commit `99fce147bb57ef7c303ccfe1c796186287ac3bf5`).
- Static path verified: authenticated `POST /api/scanner/reload-all` runs archive audit/backfill/catch-up, pipeline reload, T1/T2 snapshot sync, bulk/block-deal sync, then calls `dispatchBhavcopyArchiveWorkflow()` and returns its `archivePersistence` result. Source: `server.ts`; dispatch implementation: `server/githubBhavcopyArchive.ts`.
- Existing route tests verify reload ordering, response payload and dispatch invocation; dispatch tests verify the GitHub workflow request, missing secret, token non-disclosure, repository normalization and permission failure handling. The UI notice deliberately states that HTTP 204 only confirms queuing, not persistence.
- Corrected GitHub run-history evidence: successful workflow_dispatch run `48927825647` created 2026-12-12 03:55:26Z; all sync-and-persist steps PASS. Archive commit `9e29439c4b5eb79a70db7fb12216a85514a492fe` was created at 03:56:13Z (47 seconds later). Other successful workflow_dispatch runs: `48777581042`, `48451351755`, and `48224490942`.
- This proves successful workflow_dispatch execution and archive persistence. It does NOT prove the event came from the deployed Google AI Studio Reload button: GitHub metadata has no originating-client or app-request correlation ID, and manual GitHub Actions dispatch is also possible. Prior statements implying no workflow_dispatch runs existed are superseded by this evidence.
- **Status:** static code path + route/dispatch test contracts VERIFIED; successful workflow_dispatch + archive commit VERIFIED; app Reload response-to-run correlation OPEN; deployed Google AI Studio runtime/configuration readiness OPEN. Module 12 remains IN_PROGRESS. Do not ask the user to repeat Reload solely for this audit; do not claim deployed AI Studio sync/readiness.
- No production code, tests, formulas, thresholds, scanner rules, selection logic, or runtime settings changed.


### Module 12 — current-main replay dependency-boundary revalidation (2026-12-14)

- Rechecked current main head `92a7ff1992e3b9ed01cd494ca8025f0cc706663e`; source blobs: `swingBotEngine.ts` `8161f67401bdbcaa7b993cdaad7a6418486bca83`, `openMacroNewsEngine.ts` `762d52a602ab19914c1d0a2684044fe480c73d46`, `fundamentalService.ts` `17af65510bb6c357e7c505268654c53c10743ff3`, `indianFundamentals.ts` `a918cb669015e8c0a005abc4e965e1342bb0b6d8`.
- Confirmed the previously recorded blockers remain: recommendation entry points still depend on the module pipeline singleton; bulk-deal/BSE/Screener cache reads remain process-cwd-bound; Yahoo and macro/news providers retain live fetch paths and module-global caches; fundamental service remains on default service/cache state. No complete injected provider/root/clock/cache boundary or process-wide outbound-network guard was found.
- Updated detailed evidence in `audits/module-12-frozen-recommendation-replay-contract-2026-12-11.md`.
- This is a narrow current-main source-drift revalidation, not a full replay or a repeat of every prior dependency trace. No production code, tests, data, formulas, thresholds, ranking, or scanner selection behavior changed.
- **Status unchanged:** frozen paired candidate-universe replay NOT RUN / OPEN. Under the current audit-only scope, no partial seam or helper-only test is added; a genuine test-only harness requires explicit scope approval. Module 12 remains IN_PROGRESS.


### Module 12 — CI verification of current-main replay blocker recheck (2026-12-14)

- CI run `49210244422` for `main` commit `18fef1bd3a94cd00b3b752b4be8b873f72daa3ae` completed **SUCCESS** (CI #1312).
- Job `verify`: official NSE Security Master snapshot validation, Typecheck, Lint, unit/regression tests, application Build, and production server-runner installation check all completed SUCCESS.
- This CI run verifies the repository's standard checks only. `package.json` defines the standard test script; `.github/workflows/ci.yml` has no dedicated frozen recommendation replay or process-wide outbound-network-guard job. Therefore CI success does not close the paired replay gate.
- **Status:** documentation/source recheck commit verified by Full CI; Module 12 frozen paired replay remains NOT RUN / OPEN. Reload-to-GitHub app correlation and deployed Google AI Studio runtime readiness also remain OPEN.
- No production code, scanner rules, formulas, thresholds, ranking, selection behavior, or UI changed.


## TT-46 — Macro dashboard cache input identity (OPEN PR #87 — 2026-12-14)

- Root cause: the macro/news dashboard cache and in-flight request singleton were shared across different `marketSentimentScore` and `ema21BreadthPct` values, although those inputs affect the dashboard regime verdict.
- Fix on PR #87: cache identity now includes both regime inputs; cached results are reused only for the same key within the existing 10-minute TTL; in-flight requests are deduplicated only for the same key; promise-identity cleanup prevents an older completion clearing a newer request. `forceRefresh` remains unchanged.
- Added regression tests for stable/changed keys, null versus zero, matching cache keys and TTL, matching in-flight keys, and stale completion ordering. Tests exercise `MacroDashboardCacheStore`, the store used by the production dashboard path.
- Focused workflow `49217324793` SUCCESS. Full CI `49217324690` SUCCESS on exact code head `ece74d1dc9dc083fe644b929f2b9dcafe033139e`, including NSE Security Master validation, Typecheck, Lint, unit/regression tests, Build, and production server-runner verification.
- Audit footprint: `audit/footprints/TT-46.md` (commit `425f507fb3103d49a26e5d779be2122e7e2d0b55`).
- Scope guard: no scanner rules, scores, formulas, thresholds, ranking, trading logic, or UI changed.
- **Disposition:** code fix and tests verified; PR #87 remains OPEN pending CI on the audit-footprint/ledger commit and final merge. Module 12 remains IN_PROGRESS: frozen recommendation replay, Reload-to-run correlation, and deployed Google AI Studio runtime/configuration readiness remain OPEN. Do not mark Module 12 complete or claim deployed readiness.


### Module 12 — Fundamental XBRL cache-enrichment remediation (2026-12-14)

- Frozen replay confirmed 1,171 liquidity-passing candidates but zero official fundamental passes. Filing inventory is present in the frozen bundle: 31,107 verified NSE filing rows across 2,446 symbols, with no blank filing URLs.
- Root causes: (1) fresh cache shortcuts in both `getVerifiedFundamentals()` and `fetchTrustedIndianFundamentals()` could short-circuit a newer/unattempted NSE XBRL filing; (2) the service merge retained a non-null Screener secondary value and discarded the matching official XBRL value/evidence, even when the official metric passed strict per-metric evidence validation. Screener secondary metrics remain blocked from official PASS/FAIL; this rule was not changed.
- PR #89 adds a durable `xbrlAttemptedFilingUrl` marker, bypasses fresh cache only for a new official filing URL selected for the cached reporting basis, and avoids repeating attempts for the same URL. It also promotes only per-metric XBRL values whose strict integrity check is PASS or FAIL, preserving BLOCKED/secondary metrics and basis guards. Added focused tests for both boundaries. No scanner rules, metric requirements, thresholds, scores, or ranking changed.
- Footprint: `audits/module-12-fundamental-xbrl-cache-enrichment-2026-12-14.md`.
- PR #89 CI/focused workflows were pending at footprint creation. Final merge requires successful checks on the exact final PR head. Module 12 remains IN_PROGRESS; full V3 replay, Reload-to-run correlation, and deployed Google AI Studio runtime readiness remain OPEN.


### Module 12 — PR disposition and audit-ledger reconciliation (2026-12-14)

- Direct GitHub recheck confirms PR #87 (Macro dashboard cache input identity) CLOSED + MERGED at 2026-12-14 05:23:32Z; PR #89 (NSE XBRL fresh-cache filing enrichment) CLOSED + MERGED at 06:03:21Z; PR #98 (NSE XBRL revision ordering) CLOSED + MERGED at 14:20:22Z; PR #99 (in-ind-as XBRL namespace matching) CLOSED + MERGED at 14:53:13Z.
- Repository-wide open-PR search returned zero open PRs at this checkpoint. This supersedes earlier ledger wording that described PR #87 and PR #89 as awaiting merge.
- No code, tests, selection rules, formulas, thresholds, data, or runtime settings changed in this reconciliation.
- Module 12 remains IN_PROGRESS. Frozen paired recommendation replay, complete offline/process-wide network isolation evidence, Reload-button-to-GitHub-run correlation, and deployed Google AI Studio runtime/configuration readiness remain OPEN. Do not infer these gates from PR closure or standard CI success.

### Module 12 — local filing, replay and dispatch verification (2026-12-16)

- Base commit `7781a7a`. Replay excludes later dated Bhavcopies in both archive loaders. Unfiltered archive operations retain their existing behavior. Empty scored pools are marked inconclusive.
- Exact XBRL tags avoid using profit from continuing operations as total PAT. Zero leverage requires both current and noncurrent borrowings to be explicitly zero. Paired growth uses matching quarters, company, reporting basis and INR facts. A missing reported ROCE may be derived from a full March year using 100 × (PBT + finance costs) / (closing assets − current liabilities). Metric evidence identifies this calculation.
- In the 11 December liquidity cohort, 999 of 1,168 symbols had verified index links covering September 2026, September 2025 and March 2026 on a common basis. This measures index coverage only.
- In a separate temporary cache, replayed nine NSE consolidated XML files for INFY, TCS and HCLTECH through the refresh path with external requests disabled. Each passed six checks, with Debt/Equity blocked. Derived ROCE percentages were 38.99, 54.93 and 27.21 respectively. The remaining 1,165 profiles were not refreshed. This experiment is separate from the frozen repository replay. No market data committed.
- Dispatch requests GitHub run details and accepts legacy 204 responses without claiming persistence. The public AI Studio deployment reported 222 validated sessions through 15 December, with startup still warming up. No authenticated Reload was triggered.
- Status remains IN_PROGRESS pending full V3 replay with frozen external dependencies, authenticated Reload correlation, archive outcome and deployment verification. No change to the four-of-seven requirement.
- Local cutoff verification used the pre-enrichment parser and the unmodified repository input bundle `80e8d2a630bc42e57fbdb04b8edd6403493ebec6281e5f66a559e8b4b7aca9c3`. Selected and mixed runs each repeated identically, with 218 sessions ending 2026-12-11, 2,415 symbols, 1,168 liquid and zero fundamental qualifiers. No AF_INET calls appeared under strace with socket creation denied. Ranking comparison is INCONCLUSIVE_EMPTY_POOL.
- PR #127 initial CI exposed a compatibility issue with legacy KNOWN annual filings on nsearchives.nseindia.com. The correction retains those dated annual filings while keeping verified prior-year pairing strict. Exchange coverage and XBRL tests passed locally (10/10).


## Module 24 — Fundamental Vault liquidity floor (CLOSED — PR #132 merged 2026-12-21)

- Finding: the default Fundamental Vault selector used a ₹3 Cr 20-day average turnover floor, below the user's ₹5 Cr minimum.
- PR #132 squash-merged to main; merge commit `a0fc73a0a28f2f03102a1a4f86cabb7d4ba1abf4`; exact-head CI passed, including full unit/regression tests, build, lint, typecheck, NSE security-master validation and frozen recommendation replay.
- Default raised to ₹5 Cr. Explicit overrides remain supported; regression tests verify ₹4.9 Cr excluded by default, ₹5 Cr included, and explicit ₹3 Cr override still works.
- Scanner liquidity tiers and all stock-selection rules unchanged.

## Module 25 — Fundamental deep-refresh capacity and fairness (CLOSED — PR #133 merged 2026-12-21)

- Confirmed scheduled weekly deep refresh default 60, weekday shortlist 12, script fallback 40, and API route per-request cap 250. The 500-row Screener bulk seed is shallow secondary data, not official quarterly deep refresh.
- Added durable per-symbol deep-attempt timestamps, untouched-first/oldest-attempted-next selection, 25-symbol persisted checkpoints in the weekly script and API route, and deep-sync timestamp updates.
- Focused tests, independent builds, full unit/regression tests and Module 12 Frozen Replay all passed. PR #133 squash-merged to main at `1b43259a27750690183adc336719d383893a2d8a`.
- The configured 60/12/250 limits remain unchanged pending a measured runtime/rate-limit trial before increasing the weekly target toward 500.
- No scanner rules, formulas, scoring, T1/T2/T3, Delivery A/B, risk vetoes, liquidity tiers or trading limits changed.

## Module 26 — Official quarterly P&L coverage (AUDIT COMPLETE — REMEDIATION DESIGN REQUIRED)

- Main cache snapshot: 897 symbol records; 314 have at least 3 complete five-metric quarter rows; 309 have at least 4; 583 have no quarterlyHistory. All 314 existing quarterlyHistory rows are labelled Screener.in (Secondary).
- BSE TabResults parser currently extracts EPS only. NSE XBRL parsed quarter model contains revenue and profit only; it does not build 3–4 quarterly rows with Sales, Operating Profit, OPM, PAT and EPS.
- fetchTrustedIndianFundamentals() sources quarterlyHistory from Screener, or preserves same-basis prior history; official EPS/growth/annual evidence on a profile does not mean the five-metric quarterly history is official.
- Audit note: audits/module-26-official-quarterly-pnl-coverage-2026-12-21.md.
- Next: implement real filing-backed quarter history and per-metric provenance using verified BSE rows first, NSE XBRL fallback, Screener secondary only. Add real-format fixtures and tests. No scanner rules changed.

- Additional candidate identified: BSE `Corp_detailedResult_Transpose_ng` provides a per-quarter detailed result response; integration remains pending live format/unit/basis validation and locally authored fixtures.


## Module 27 — Catalysts & News Desk source-trust audit (CLOSED — all 23 audit areas completed and verified, 2026-12-26)

- PR #138 merged to main at c91bf2e8ea6ef25a865d064634b6f788c28ea611: stale UI request race guard, unmapped BSE deal navigation guard, separate LIVE/EOD freshness, Bridge in-memory cache no longer shown as LIVE, and syndicated headline dedup normalization. Exact-head full CI and focused checks passed.
- PR #139 merged to main at 1787a07df07b52d0a27fa8c91aa723ce65048f78: Apps Script Bridge HTTP 200 is no longer enough for LIVE. Payload must declare freshness: LIVE and provide a valid generatedAtUtc within the 24-hour age window (5-minute future clock-skew tolerance). Missing/stale/non-LIVE metadata is treated as cached. Exact-head full CI passed: Typecheck, Lint, 940 pass / 0 fail / 1 skipped, Build, production runner check, and Module 12 Frozen Replay.
- Source architecture audit: GET /api/catalysts/feed composes four local cache/staging inputs (daily stock news, market announcements, offline SHA-256 staged announcements, bulk/block deals) plus an optional Apps Script Bridge. The Bridge is optional and read only; it is not yet the single collection/classification source. Existing per-stock news/announcement collectors and the separate market-announcement RSS path remain active, so collection is duplicated across backend paths.
- Source-trust issue: Market Announcement cache rows already carry verified (NSE/BSE filing true; curated RSS fallback false), but Catalyst Desk previously discarded that field. PR #140 carries the provenance into the API/UI with conservative labels: EXCHANGE VERIFIED, MEDIA REPORT, HASH VERIFIED FILE, BRIDGE UNVERIFIED, DEAL DATA, or UNVERIFIED. A staged file hash only proves file integrity, not original-source authenticity.
- PR #140 also documents optional CATALYST_BRIDGE_JSON_URL in .env.example. It must only be configured after the Apps Script Web App is deployed and its read-only JSON endpoint is tested.
- Runtime limitation: current connected AI Studio tab shows an environment-variable editor but does not visibly show CATALYST_BRIDGE_JSON_URL; no /api/catalysts/feed response rows were available in that tab for live source/date/symbol-link verification. Therefore Bridge connection and actual Desk row provenance remain NOT VERIFIED at runtime. Do not claim Apps Script is connected or the app is published.
- PR #140 merged to main at `08406aaa0b511149c3c04a78f743035a40110ab9` after exact-head full CI and focused checks passed: Typecheck, Lint, unit/regression tests, Build, Module 12 Frozen Replay, focused indicator tests, and independent build. Source provenance labels are now exposed in the Desk UI/API. No scanner rules, T1/T2/T3, Delivery A/B, score, SL, paper trading, portfolio limits, or fundamentals code changed.
- Remaining work: (1) verify real Desk rows and source URLs against official exchange/media records; (2) deploy/test Apps Script Bridge and confirm its URL configuration; (3) consolidate collection, mapping, classification, and durable history in Apps Script as requested, leaving the Scanner as a read-only consumer/proxy; (4) retain source trust and freshness labels. Fundamentals remains separate and untouched.
- Follow-up classifier audit: `classifyCatalystCandidate()` previously returned ORDER_WIN/BULLISH before checking whether the same headline/detail described an order or contract as cancelled/terminated. The existing tests had no cancellation regression case. Isolated fix is being prepared on `fix/catalyst-cancelled-order-classification`; explicit NOT CANCELLED language is preserved as non-negative.


### Catalyst Desk follow-up — negated order-win outcome
- Additional code audit found a second classifier false-positive path: classifyCatalystCandidate trusted categoryHint ORDER_WIN or an order-win keyword even when the headline explicitly said the company failed to win, did not secure, or lost/rejected a bid.
- A narrow fail-closed guard and regression cases are being added on fix/catalyst-negated-order-win-classification. It only changes Catalyst Desk news classification; no scanner selection rules, technical indicators, T1/T2/T3, Delivery A/B, scoring, stop-loss, paper trading, portfolio limits, or Fundamentals behavior is changed.
- Scope clarification from the user (2026-12-25): Apps Script work is out of scope for this task. Continue only with the Google AI Studio Stock Scanner GitHub repository. Do not modify or deploy Apps Script.


- PR #142 merged to main at `7418dbcd2883e2692d3d7904409428735b80b0a7` after exact-head Full CI and focused audit checks passed, including Module 12 Frozen Recommendation Replay. The negated/unsuccessful order-win regression cases pass; unsuccessful bids and failed-to-win claims are no longer promoted to bullish ORDER_WIN.
- Follow-up cache provenance audit found that `daily_stock_news_cache.json` stores 275 BSE Corporate Announcement items with `verificationStatus: OFFICIAL_FILING`, plus 19 legacy BSE announcement items without the field. Catalyst Desk ingestion was discarding the field for every `NEWS_CACHE` item and defaulting all such items to MEDIA_REPORT.
- PR in progress: preserve `EXCHANGE_VERIFIED` only for cached announcement items whose source identifies NSE/BSE and whose HTTPS URL is on the corresponding official exchange domain. Legacy missing-status rows may be upgraded only with that matching official source/domain evidence. Explicit non-official statuses and external-host URLs are never upgraded. Added regression coverage for verified metadata, legacy official URLs, spoofed external URLs, and explicit secondary-media status.
- No scanner rules, T1/T2/T3, Delivery A/B, scores, risk/SL formulas, portfolio limits, paper trading, or fundamentals logic changed.


### Catalyst Desk follow-up — per-source cache freshness (PR in progress)
- Found a freshness aggregation defect: the Desk used one maximum `cacheLatestUtc` timestamp across independent local datasets, then applied that single age to every local row. A recent update in one dataset could make stale rows from another dataset appear fresh.
- Fix assigns each cached row freshness from its own dataset snapshot timestamp: stock-news entry `fetchedAtUtc`, market-announcement `fetchedAtUtc`, offline staging `asOfUtc`, and bulk/block-deal `lastSyncedUtc`.
- Missing, invalid, or materially future-dated snapshot timestamps fail closed as `CACHED_STALE`; snapshots within 24 hours remain `EOD_FALLBACK`. Offline `asOfUtc` is treated as a date-level as-of marker, so a same-UTC-day end-of-day timestamp is accepted rather than misread as a future fetch. Overall local status is conservative if any local source is stale, while each item retains its own source-specific status.
- Added regression coverage with stale stock-news cache plus fresh market-announcement cache; expected per-item labels differ and the overall banner remains stale.
- Scope: Catalyst Desk display/freshness only. No scanner rules, T1/T2/T3, Delivery A/B, scoring, SL/risk formulas, portfolio limits, paper trading, or Fundamentals changed. Apps Script remains out of scope.


### Catalyst Desk follow-up — preserve similar news and show publication time (PR #145 merged)

- User decision (2026-12-25): do not hide duplicate/similar headlines. Keep each source row visible and mark likely same-symbol syndicated/updated headlines with a **SIMILAR NEWS** label.
- Implementation merged to main in PR #145 at `3db69e97ae82617337620dcaa88ead76d0e870e7`. All rows are retained, unique row IDs are assigned, and likely similar same-symbol headlines are marked using the shared matcher with a maximum two-day publication-date gap. Cross-symbol matches are not grouped.
- Feed carries a normalized publication timestamp when the source provides a clock time. Stock-news cache prefers publishedAtUtc/publishedAt over date-only dateIso. UI formats timestamps in Asia/Kolkata (IST); date-only records explicitly say time unavailable.
- Regression coverage verifies similar rows remain visible, both receive the marker, IDs are unique, and source publication timestamps are preserved. Exact-head CI, typecheck, lint, unit/regression tests, build, production runner check, focused audit, and Module 12 Frozen Replay all passed.
- Google AI Studio sync/publish was not performed. Scanner rules, T1/T2/T3, Delivery A/B, scoring, SL/risk, portfolio limits, paper trading, and Fundamentals were not changed. Apps Script remains out of scope.

### Catalyst Desk follow-up — adverse regulatory orders must not be classified as bullish order wins (audit finding; PR in progress)

- Audit found a classifier precedence gap: a headline such as “Company receives SEBI order imposing Rs 5 crore penalty” can match the commercial ORDER_WIN phrase before the general bearish-risk classifier, and an upstream ORDER_WIN hint can reinforce the false bullish label.
- Narrow remediation: when an order-related headline also contains the existing adverse-risk vocabulary (e.g. SEBI order, penalty, fine, show-cause notice), classify it as NEWS_NEG/BEARISH before evaluating positive ORDER_WIN hints.
- Added a regression case with an explicit upstream ORDER_WIN hint to prove that an adverse regulatory order cannot be promoted to bullish. Existing cancelled-order, negated-order, and positive-order controls remain in the suite.
- This is Catalyst Desk classification only. It does not change scanner selection, scores, technical filters, stop-loss/risk, portfolio, paper trading, or Fundamentals.


### Catalyst Desk follow-up — classify declining revenue, EPS and EBITDA results as bearish (PR #147 MERGED)

- Audit found that earnings headlines with revenue falls/drops, EPS falls, or EBITDA drops could be classified as EARNINGS/NEUTRAL because the earnings trigger did not consistently include those decline phrases and the bearish vocabulary omitted them.
- Narrow fix expands earnings recognition for revenue/EPS/EBITDA decline wording and adds matching bearish terms so these results are labelled EARNINGS/BEARISH.
- Regression cases cover revenue declines, EPS falls and EBITDA drops. No scanner entry/exit rules, scores, T1/T2/T3, Delivery A/B, risk, portfolio, paper trading, or Fundamentals are changed.
- PR #146 adverse regulatory-order classifier fix is merged to main at `2293f1120625b21ab025488fd33791b0b48fdb95`; exact-head Typecheck, Lint, Unit/Regression Tests, Build, production runner check and Module 12 Frozen Replay passed. Google AI Studio sync/publish was not performed.
- PR #147 squash-merged to main at `e0a3c6ee9c2028724addb980fea96ce5546504eb` after exact-head Typecheck, Lint, Unit/Regression Tests, Build, production runner check and Module 12 Frozen Replay all passed. Google AI Studio sync/publish was not performed.



### Catalyst Desk follow-up — bulk/block deal direction is not company-news sentiment (PR #148 MERGED — `a03a72f029e04c1c7426678ab9583644c2bed6e5`)

- Audit confirmed that the feed treated every ordinary BUY as BULLISH and every SELL as BEARISH. The UI displays this sentiment and the BULLISH_NEWS / BEARISH_NEWS filters consume it, so transaction direction could be mistaken for positive/negative company news.
- Narrow correction: only a BUY by a recognized institutional buyer remains FII_DII_BUY / BULLISH. Ordinary BUY, SELL and unknown deal-side rows remain BULK_BLOCK_DEAL / NEUTRAL; the actual BUY/SELL direction and client remain visible in deal metadata/headline.
- Removed the overly broad standalone `bank` token from institutional matching and replaced it with explicit named bank entities. Added regression cases for ordinary BUY, SELL, generic “BANK XYZ” (must not match), named HDFC Bank (recognized), and exclusion from bullish/bearish news filters.
- This changes only Catalyst Desk deal classification and sentiment labels. It does not alter deal records, scanner selection, T1/T2/T3, Delivery A/B, scoring, stop-loss/risk, portfolio limits, paper trading, or Fundamentals. Google AI Studio sync/publish not performed; Apps Script remains out of scope.


### Catalyst Desk follow-up — past-tense earnings declines (PR #149 MERGED — `771b0126ab900b3a31aa9fe0d6b8d0fc7a8c265d`)

- Follow-up classifier audit found a wording gap after the earlier present-tense decline fix: common results headlines using past-tense forms such as `revenue declined`, `EPS fell`, `EBITDA contracted`, `PAT dropped`, or `net profit decreased` could remain EARNINGS/NEUTRAL or miss the earnings trigger.
- Expanded the deterministic earnings/bearish vocabulary to recognize these past-tense decline forms for PAT, net profit, revenue, EPS, and EBITDA. Added regression cases for revenue declined, EPS fell, EBITDA contracted, PAT dropped, and net profit decreased; existing present-tense controls remain.
- Scope is Catalyst Desk classification only. No scanner selection, T1/T2/T3, Delivery A/B, scoring, SL/risk, portfolio, paper trading, or Fundamentals behavior changed. Apps Script and Google AI Studio sync/publish remain out of scope.


### Catalyst Desk follow-up — cancellation wording coverage (PR #150 MERGED)
- Post-merge classifier audit found that the cancellation outcome guard recognized adjective/participle forms such as cancelled/canceled, terminated, withdrawn and revoked, but missed common headline forms including "company cancels order" and the noun "cancellation of contract".
- Narrow remediation expands only the cancellation phrase matcher and its explicit negation guard. Regression cases cover verb form, noun form, and a positive control where "no cancellation" must not be treated as an adverse outcome.
- Scope is Catalyst Desk classification only. No scanner selection, T1/T2/T3, Delivery A/B, scoring, SL/risk, portfolio limits, paper trading, or Fundamentals behavior changed. Apps Script and Google AI Studio sync/publish remain out of scope.


- PR #150 squash-merged to main at `419cca05471bccffbd702644ba5a4c5710cd2788` after exact-head Verify and Module 12 Frozen Replay both completed SUCCESS. Verify included NSE security-master validation, Typecheck, Lint, unit/regression tests, Build and production runner check. PR state is closed/merged and main compares identical to the merge SHA. No Google AI Studio sync/publish was performed.

### Catalyst Desk follow-up — existing order book is not a new order win (PR #151 MERGED)

- Read-only classifier review found that `ORDER_WIN_RE` included the standalone phrase `order worth`, which could promote an existing order-book/backlog headline into ORDER_WIN; an upstream `categoryHint: ORDER_WIN` could independently cause the same false positive.
- PR #151 removed the standalone trigger and added a fail-closed guard for order-book / pending / outstanding / unexecuted balances when no explicit new-order action is present. Genuine new wins remain eligible, including descriptive headlines such as `L&T bags mega order worth Rs 3,500 crore`.
- Added regression coverage for an existing order-book balance with an erroneous ORDER_WIN hint and a positive new-order headline that also mentions the order book.
- Exact-head Verify, Module 12 Frozen Replay, focused indicator tests and independent build all passed on head `ff2331b0c9ffdf661d05250ea9b0f9537123e3c5`. PR #151 squash-merged to main at `3751f13a979e32d18369d131f2579678e912e0cb`; PR state closed/merged and main ref was verified identical to the merge SHA. No Google AI Studio sync/publish was performed.

### Catalyst Desk follow-up — bare order references and L1 bidder are not confirmed order wins (audit finding; remediation in progress)

- Post-merge classifier review found that the matcher still treated bare `work order`, `purchase order`, `L1 bidder`, and `L-1 bidder` phrases as ORDER_WIN triggers. A work/purchase order may be an existing or pending balance, while L1 bidder is a tender-stage status and does not by itself prove that a contract was awarded.
- Narrow remediation removes those bare phrases as standalone bullish triggers. Explicit action wording such as `secures major work order`, `receives purchase order`, or `wins work order` remains eligible. Pending/outstanding/unexecuted purchase/work orders and L1/lowest-bidder headlines without an explicit award are neutral, even when upstream categoryHint says ORDER_WIN.
- Regression cases cover existing work-order reference, pending purchase orders, L1 bidder, lowest bidder, and positive controls for secured/received/won orders.
- Scope is Catalyst Desk classification only. No scanner selection, T1/T2/T3, Delivery A/B, scoring, stop-loss/risk, portfolio limits, paper trading, or Fundamentals changed. Apps Script and Google AI Studio sync/publish remain out of scope.


## Catalyst Desk Module 1 — Official BSE RSS attachment URL integrity (PR preparation)

- Read-only finding: `parseBseOfficialAnnouncementsRssXml()` accepted any absolute HTTP/HTTPS URL from the official BSE RSS `<link>` field and forwarded it as `ATTACHMENTNAME`. The feed endpoint itself is official, but the displayed outbound attachment destination was not restricted to BSE.
- Remediation: normalize the attachment URL only when it uses HTTPS and the hostname is exactly `bseindia.com` or a subdomain ending in `.bseindia.com`. HTTP, unrelated domains, lookalike suffix domains, malformed URLs, and non-absolute values are omitted. The announcement row itself remains visible and retains its official-feed provenance; only an untrusted outbound link is removed.
- Regression fixture covers official `www.bseindia.com`, official root `bseindia.com`, lookalike `www.bseindia.com.evil.test`, and HTTP BSE links.
- Scope: source-link integrity in the Catalyst Desk market-announcement adapter only. No scanner selection, T1/T2/T3, Delivery A/B, scoring, SL/risk, portfolio limits, paper trading, or Fundamentals changed. Apps Script remains out of scope.
- Status: code and regression test committed on `fix/catalyst-bse-rss-source-url-validation`; exact-head CI verification pending.


## Catalyst Desk Module 2 — HTTPS-only outbound source links (PR preparation)

- Read-only finding: the shared `isSafeHttpUrl()` validator accepted both HTTP and HTTPS. It is used when serializing every Catalyst Desk item's outbound `url`, so cached media links and Bridge-provided links could still be rendered as insecure HTTP destinations even though the dedicated BSE RSS attachment parser now requires HTTPS.
- Narrow remediation: require HTTPS in the shared outbound URL validator. Keep arbitrary HTTPS media/official-source hosts allowed because this validator is a transport-security check, not a source-authenticity check; exchange authenticity continues to use the separate provenance/domain checks.
- Regression coverage: retain valid HTTPS URLs; reject HTTP, javascript schemes, malformed URLs, and null values.
- Scope: Catalyst Desk outbound link transport security only. No source rows are removed, no news is hidden, and no classifier, scanner selection, T1/T2/T3, Delivery A/B, score, SL/risk, portfolio, paper trading, or Fundamentals behavior changes. Apps Script remains out of scope.
- Status: PR #154 merged to `main` at `2265a43bee643b7d9583c9852c6d3055de827fb9` after Typecheck, Lint, unit/regression tests, Build, production runner check, Module 12 Frozen Replay, and focused audit all passed. Google AI Studio sync remains pending.


## Catalyst Desk Module 3 — Bridge endpoint redirect and IP-literal hardening (audit finding; PR preparation)

- Read-only review found that `isSafeExternalBridgeUrl()` blocked common literal private/loopback addresses, but did not reject IP-literal URLs expressed through URL-normalized shorthand/hex IPv4 or IPv6 forms. It also allowed URL-embedded username/password credentials.
- More importantly, the server-side Bridge fetch used the default redirect behavior. A configured public HTTPS endpoint could redirect the server request to a different destination, bypassing the initial URL check and potentially reaching a private/loopback service.
- Narrow remediation: reject all IP-literal Bridge URLs (the configured Apps Script endpoint is expected to be a DNS hostname), reject embedded URL credentials, and set fetch redirect mode to `error` so redirects are not followed. This does not claim protection against DNS rebinding; the Bridge URL remains an operator-controlled environment setting.
- Regression coverage: shorthand IPv4, hex IPv4, IPv6 loopback/ULA, embedded credentials, and an assertion that the Bridge fetch uses `redirect: 'error'`.
- Scope: optional Catalyst Bridge endpoint request hardening only. No news rows, classifier behavior, scanner selection, T1/T2/T3, Delivery A/B, scores, SL/risk, portfolio, paper trading, or Fundamentals are changed. Apps Script is not modified.
- Status: implementation prepared on `fix/catalyst-bridge-redirect-ssrf-guard`; focused and full CI verification pending. Google AI Studio sync remains pending.


### Catalyst Desk Module 3 — Bridge endpoint redirect and IP-literal hardening (PR #155 MERGED)

- PR #155 squash-merged to main at `23d2aed27badb3b2afda1759517264b0ddcf17a7` after all four exact-head CI jobs passed: Verify (unit/regression tests), Module 12 Frozen Replay, Independent Build, and Focused Indicator Tests.
- Bridge URL validation rejects URL-normalized IP literals (including shorthand/hex IPv4 and IPv6), embedded credentials, and automatic redirects (`redirect: 'error'`). DNS rebinding is not claimed to be covered; the endpoint remains operator-controlled.
- Scope is optional Catalyst Bridge request hardening only. No scanner rules, scores, T1/T2/T3, Delivery A/B, risk, portfolio, paper trading, or Fundamentals changed. Apps Script and Google AI Studio were not modified or synced.

### Catalyst Desk Module 4 — Market-announcement order-win evidence parity (PR preparation)

- Read-only audit found a second, independent `ORDER_WIN_REGEX` in `server/services/marketAnnouncementFeed.ts` that still classified bare `work order`, `purchase order`, `order worth`, `L1 bidder`, and `lowest bidder` as confirmed order wins. The resulting category/sentiment is persisted in the market-announcement cache and passed as `categoryHint` to Catalyst Desk; the Desk's own classifier trusts an `ORDER_WIN` hint after its negative guards, so the earlier PR #152 protection did not fully cover this upstream path.
- Narrow fix aligns the announcement classifier with confirmed award evidence: require an explicit win/bag/secure/receive action; pending/order-book balances and L1/lowest-bidder status alone are not awards. Positive controls preserve explicit secured/received/won/bagged order headlines.
- Regression tests cover work-order reference, pending purchase orders, order book, L1 bidder, lowest bidder, and positive confirmed awards.
- Scope: market-announcement classification evidence only. No scanner selection, T1/T2/T3, Delivery A/B, scoring, SL/risk, portfolio, paper trading, or Fundamentals changes. Duplicate/similar news rows remain visible; no news filtering is added.
- Status: implementation and tests committed on `fix/market-announcement-order-win-evidence`; exact-head CI pending. Google AI Studio sync remains pending.

- CI follow-up on initial PR head `fd1b8e756518ff4a86cb0fff37dbc79fb7675419`: Independent Build, Focused Indicator Tests, and Module 12 Frozen Replay passed; Verify reported 945 passed, 1 failed, 1 skipped. The single failure was the existing-reference headline `Company has a work order from a prior contract`, which remained POSITIVE because the generic headline classifier supplied positive sentiment even though the order-win category guard correctly did not call it a confirmed award.
- Remediation on the same PR branch: added an explicit existing/backlog order-reference guard for phrases such as has/holds/existing/prior/pending/outstanding work or purchase orders. When this guard applies without an explicit confirmed win action, the announcement sentiment is forced to NEUTRAL. Existing positive controls for secured/received/won/bagged order headlines remain in place.
- Updated source commit: `0c303fb2d2ea170a109e9b640e8254eff951c6c6`. Exact-head CI must be rerun and pass before merge.


### Catalyst Desk Module 5 — cached exchange provenance and BSE API attachment validation (PR preparation)

- Read-only audit found that rows loaded from `market_announcements_cache.json` were assigned `EXCHANGE_VERIFIED` solely from `verified: true`, without rechecking the exchange identity and outbound URL. This bypassed the URL/domain provenance guard used for stock-news cache rows.
- Narrow remediation: cached market-announcement rows can receive `EXCHANGE_VERIFIED` only when the source identifies NSE/BSE and the attached URL is HTTPS on the matching official exchange domain. A spoofed, missing, malformed, or mismatched URL remains visible but is labelled `UNVERIFIED`; explicit `verified: false` remains `MEDIA_REPORT`.
- Separate BSE adapter finding: JSON/API `ATTACHMENTNAME` values that were absolute URLs were passed through directly. Added a shared normalizer that accepts only HTTPS official BSE hosts for absolute URLs and safely resolves relative attachment paths under the official BSE attachment path. Untrusted absolute destinations are omitted while the announcement row remains visible.
- Regression tests added for official and spoofed NSE/BSE cache URLs, missing URLs, official/relative BSE attachment references, HTTP, lookalike domains, and protocol-relative external URLs.
- Scope: Catalyst Desk source provenance and outbound BSE filing-link integrity only. No news rows are hidden; no scanner selection, T1/T2/T3, Delivery A/B, scores, SL/risk, portfolio limits, paper trading, or Fundamentals changed. Apps Script and Google AI Studio are not modified.
- Status: remediation and regression tests committed on `fix/catalyst-market-cache-provenance`; exact-head CI and review pending. Do not sync Google AI Studio until PR merge and main SHA verification.


### PR #158 CI follow-up — fixture and BSE relative-path corrections

- Exact-head Verify completed with 946 passing, 2 failing, and 1 skipped tests; Module 12 Frozen Replay, Independent Build, and Focused Indicator Tests passed.
- Failure 1 was a legacy Catalyst Desk fixture asserting EXCHANGE_VERIFIED for a cached NSE filing but omitting its URL. The test fixture now supplies an HTTPS NSE-hosted URL, preserving the intended verified-provenance assertion while keeping missing-URL cases fail-closed in dedicated coverage.
- Failure 2 found BSE API relative attachment references that already begin with `xml-data/corpfiling/AttachLive/` were prefixed with the same directory a second time. The normalizer now detects the canonical directory and resolves it directly under the official BSE host; short relative filenames still receive the standard attachment-directory prefix.
- Scope remains Catalyst Desk provenance/attachment-link integrity only. No scanner rules, selection, scores, T1/T2/T3, Delivery A/B, risk, portfolio, paper trading, or Fundamentals changed. Google AI Studio remains untouched and unsynced. Exact-head CI must pass before PR #158 is merged.


### PR #158 CI follow-up — regex escaping correction

- The first rerun after the fixture/path fix exposed a TypeScript syntax error in the BSE path-normalizer regex literals (over-escaped slash characters). This blocked typecheck and the frozen replay before functional tests could run.
- Corrected the three regex/string checks using valid TypeScript escaping. No runtime policy or scanner behavior changed.
- Independent Build had passed; Verify, Module 12 Frozen Replay, and Focused Indicator Tests failed/blocked by this syntax issue. A fresh exact-head CI run is required.


### Catalyst Desk Module 6 — LOA must have confirmed award evidence (PR preparation)

- Read-only review found that both the Desk classifier and the upstream market-announcement classifier treated bare `letter of award` / `LOA` wording as sufficient order-win evidence. This could mislabel pending, awaited, expected, or not-yet-issued/received LOA status as a confirmed bullish award, including when an upstream cache supplies `categoryHint: ORDER_WIN`.
- Narrow remediation removes standalone LOA wording as a positive trigger. Positive classification now requires an explicit action such as bags/wins/secures/receives/awards/issues an LOA, or an LOA explicitly issued/awarded to the company. A pending/awaited/expected/not-yet-issued or received LOA is neutral unless the same headline contains explicit confirmed-award evidence.
- Regression cases cover pending LOA, awaits/awaiting LOA, expected LOA, not-yet-received LOA with an erroneous ORDER_WIN hint, plus positive controls for bagged/received LOA.
- Scope: Catalyst Desk and its upstream market-announcement order-win classification only. No scanner selection, T1/T2/T3, Delivery A/B, scoring, SL/risk, portfolio, paper trading, or Fundamentals changed. Apps Script and Google AI Studio remain untouched.
- Status: source, tests, and ledger prepared on `fix/catalyst-loa-confirmed-award-evidence`; exact-head CI pending.

### PR #159 CI follow-up — “expects to receive LOA” wording gap

- Exact-head Verify exposed two regression failures: both Catalyst Desk and upstream market-announcement classifiers missed the wording “Company expects to receive LOA next month”. The word “expects” was not covered by the unconfirmed-award status matcher, so the headline could still be treated as bullish despite not being an issued/received award.
- Extended both independent matchers to recognize “expects” / “expected” and the phrase “expects to receive” as unconfirmed LOA status. Existing explicit positive controls (bags/receives/secures/awards LOA) remain unchanged.
- No scanner rules, scoring, T1/T2/T3, Delivery A/B, SL/risk, portfolio, paper trading, or Fundamentals changed. New exact-head CI required before merge.


### Catalyst Desk Module 7 — exchange identity fields must agree (PR preparation)

- Read-only audit found that cached market-announcement verification checked the source label and URL host, but ignored the explicit `exchange` field when a separate `source` value existed. A row with `exchange: NSE`, `source: BSE_FILING`, and an official BSE URL could therefore be labelled `EXCHANGE_VERIFIED` while the displayed exchange disagreed with its provenance.
- Narrow remediation: require the source label to identify exactly one exchange; when an explicit exchange field is present, require it to agree with the source label; and require the HTTPS URL host to belong to that same exchange. Conflicting or ambiguous rows remain visible but are labelled `UNVERIFIED`. Legacy rows without an explicit exchange field continue to use the source label plus official URL check.
- Regression coverage adds both NSE/BSE mismatch directions while retaining official NSE/BSE positive controls, spoofed-host, and missing-URL negative controls.
- Scope: Catalyst Desk cached source-provenance labelling only. No news rows are removed; no classifier, duplicate/similar-news visibility, scanner selection, T1/T2/T3, Delivery A/B, scoring, SL/risk, portfolio, paper trading, Fundamentals, or Apps Script behavior changes. Google AI Studio is not modified.
- Status: implementation and regression tests committed on `fix/catalyst-exchange-provenance-consistency`; exact-head CI pending. Do not sync Google AI Studio until PR merge and main SHA verification.


### Catalyst Desk Module 8 — search client attribution (PR preparation)

- Read-only UI audit found the Catalyst Desk search placeholder promises “Search symbol, headline, client...” but the filter only searched symbol, company name, headline, detail, and source. Bulk/block deal client attribution stored in `dealMeta.clientName` was not searchable.
- Extracted a small pure search matcher into `src/utils/catalystDeskSearch.ts`; Catalyst Desk now uses it for filtering. Search covers existing fields plus deal client, deal type, and BUY/SELL side, case-insensitively; empty query still returns all rows.
- Added regression tests for SBI Mutual Fund client matching, previous search fields, optional deal metadata, and empty/no-match queries.
- Scope: Catalyst Desk UI search only. Does not alter row visibility, source verification, sentiment classification, PIT filtering, timestamps, scanner status, scanner scoring/selections, T1/T2/T3, Delivery A/B, risk, portfolio, paper trading, Fundamentals, Apps Script, or Google AI Studio.
- Status: implementation, regression tests, and audit ledger committed on `fix/catalyst-desk-client-name-search`; exact-head CI pending. Do not sync Google AI Studio until PR merge and main SHA verification.


### Catalyst Desk audit status correction — PRs #161 and #163

- PR #161 (Module 7 exchange identity consistency) was merged to main at `75d1587e8890158dbd74b697072b6287404ec4db`; exact-head CI passed and post-merge CI completed successfully.
- PR #163 (Module 8 client attribution search) was merged to main at `8ed65eef078c450b1f77791ae4b7027c0fb1c379`; exact-head checks passed. Post-merge workflow run `51899885561` completed successfully: Verify (NSE security master validation, Typecheck, Lint, unit/regression tests, Build, production server runner) and Module 12 Frozen Replay all passed.
- This entry supersedes the earlier “exact-head CI pending” status lines in the Module 7 and Module 8 entries above. Those lines describe the state at the time they were written, not the current state.
- Google AI Studio has not been changed by this work. User sync remains a separate manual step; no sync action was performed.


### Catalyst Desk Module 9 — preserve per-row cache freshness during Bridge outage (PR preparation)

- Read-only audit found that when the external Catalyst Bridge returned HTTP 502, the per-item freshness resolver assigned the overall network-fallback status to every local row before checking that row's own cache freshness hint. This overrode the independent per-dataset freshness established earlier: an old local cache row could display only “NETWORK FALLBACK” instead of “STALE CACHE”, while a fresh EOD row was also indistinguishable from a stale row.
- Narrow fix: preserve explicit per-row `CACHED_STALE` and `EOD_FALLBACK` labels before applying the overall 502 fallback label. The overall desk banner still reports the Bridge outage; the row label continues to report the local dataset's actual freshness. Bridge cache rows retain their own `CACHED_BRIDGE` status and no row is promoted to LIVE.
- Regression test now simulates a 502 with one fresh NSE announcement cache row and one stale stock-news cache row; expected row labels are respectively `EOD_FALLBACK` and `CACHED_STALE`, while the overall response remains `NETWORK_BLOCKED_502_CACHED_FALLBACK`.
- Scope: Catalyst Desk freshness labelling only. No scanner rules, selections, scoring, T1/T2/T3, Delivery A/B, risk, portfolio, paper trading, Fundamentals, Apps Script, or Google AI Studio changed.
- Status: code and regression test committed on `fix/catalyst-row-freshness-on-bridge-outage`; exact-head CI pending.


### Catalyst Desk Module 9 — merged and post-merge verified (PR #165)

- PR #165 (`fix(catalysts): preserve row freshness during bridge outage`) merged to main at `2aff8d5f06f88d3e782c1946a75689fdf43abaaf`.
- Exact-head PR checks passed: Verify, Module 12 Frozen Replay, Independent Build, and Focused Indicator Tests.
- Post-merge main CI run `51902657487` completed SUCCESS: Verify (NSE security master validation, Typecheck, Lint, unit/regression tests, Build, production server runner) and Module 12 Frozen Replay both passed.
- The overall Catalyst Desk status continues to report Bridge network fallback during HTTP 502, while each local row preserves its own `EOD_FALLBACK` or `CACHED_STALE` freshness; no row is promoted to LIVE.
- Scope: Catalyst Desk per-row freshness display only. No scanner rules, selections, scoring, T1/T2/T3, Delivery A/B, risk, portfolio, paper trading, Fundamentals, Apps Script, or Google AI Studio changed.
- Google AI Studio remains untouched; user-controlled manual sync has not been performed.


### Catalyst Desk Module 10 — upstream ORDER_WIN hint requires headline evidence (PR preparation)

- Read-only audit found that `classifyCatalystCandidate()` could classify any row as `ORDER_WIN / BULLISH` solely because an upstream payload supplied `categoryHint: ORDER_WIN`, even when the headline did not describe a confirmed award. Existing cancellation, negation, pending-LOA, order-book, and tender guards covered known patterns but did not cover an unrelated/neutral headline carrying an erroneous hint.
- Narrow fix: confirmed `ORDER_WIN` classification now requires the Desk's own explicit award-action headline matcher (`ORDER_WIN_RE`). An upstream category hint alone no longer creates a bullish order win. Existing explicit wins/bags/secures/receives/awards/issued-LOA wording remains eligible; previous negative and pending-status guards remain unchanged.
- Regression test: neutral routine board-meeting headline plus `categoryHint: ORDER_WIN` from `BRIDGE_FEED` remains `ANNOUNCEMENT / NEUTRAL`.
- Scope: Catalyst Desk order-win classification evidence only. No scanner rules, selection, T1/T2/T3, Delivery A/B, scoring, risk/SL, portfolio, paper trading, or Fundamentals changes. No news rows are hidden; Apps Script and Google AI Studio remain untouched.
- Status: source and regression test committed on `fix/catalyst-order-win-hint-evidence`; exact-head CI pending.

- CI-preparation review found a related fallback path: after ignoring the unsupported category hint, a simultaneous upstream `sentimentHint: BULLISH` could still promote the same row to `NEWS_POS`. The guard now explicitly returns `ANNOUNCEMENT / NEUTRAL` for `categoryHint: ORDER_WIN` unless headline/detail contains explicit award-action evidence, and the regression fixture supplies both bullish hints to verify fail-closed behavior.


## Catalyst Desk Module 10 — PR #169 CI regression correction (2026-12-26)
- Exact-head CI for PR #169 initially failed 2 assertions in `server/catalystsDeskFeed.test.ts`; Typecheck, Lint, Frozen Replay, Independent Build, and Focused Indicator Tests passed.
- Failure 1: legacy fixture `Company says order is not cancelled and remains active` carried only `categoryHint: ORDER_WIN` and expected bullish. Under the new evidence-first rule, non-cancellation is not evidence of a new award; corrected expected result to `ANNOUNCEMENT / NEUTRAL`. Explicit positive control `Company wins major order; no cancellation...` remains bullish.
- Failure 2: explicit positive wording `Company wins a new contract worth Rs 100 crore` was not covered by the existing win-action regex. Extended explicit `wins / bags / bagged` action patterns to include `contract`, retaining the bounded action requirement.
- Re-run all exact-head CI checks before merge. No scanner logic, thresholds, or selection rules changed; Apps Script and AI Studio remain untouched.


## Catalyst Desk Module 11 — unverified Bridge sentiment hint audit (PR preparation, 2026-12-26)
- Source-path review confirmed that fetchBridgeCandidates maps external Bridge sentiment directly to sentimentHint on BRIDGE_FEED rows. The classifier previously trusted that hint in both the earnings branch and generic positive/negative fallback. Because the Bridge is explicitly classified as BRIDGE_UNVERIFIED, a neutral headline plus sentiment: BULLISH or BEARISH could become NEWS_POS or NEWS_NEG without textual support.
- Narrow fix: ignore only sentimentHint when sourceKind === BRIDGE_FEED. Continue to classify Bridge rows from their actual headline/detail evidence; retain existing sentiment-hint behavior for other source kinds, and retain the existing explicit institutional bulk-deal rule.
- Regression coverage: neutral Bridge headline with BULLISH hint remains ANNOUNCEMENT/NEUTRAL; neutral Bridge headline with BEARISH hint remains ANNOUNCEMENT/NEUTRAL; NEWS_CACHE positive hint retains its previous behavior; explicit bullish headline evidence still wins over an opposing Bridge hint.
- This does not hide rows, alter source verification labels, or change scanner selection/scoring/rules. Apps Script and Google AI Studio remain untouched. Exact-head CI pending.


## Catalyst Desk Module 12 — Indian calendar as-of date boundary (PR preparation, 2026-12-26)
- Read-only audit found the default Catalyst Desk `asOfDate` used `new Date(nowMs).toISOString().slice(0, 10)`, which is the UTC calendar date. NSE/BSE publication dates and the Desk's displayed clock are interpreted on the Indian calendar. Between 00:00 and 05:29 IST, the UTC date is still the previous day; same-day Indian news could therefore be rejected as future-dated by the PIT guard.
- Narrow fix: derive the default as-of calendar date by applying the fixed IST offset (+05:30) to the same `nowMs`. Explicit `options.asOfDate` continues to take precedence. No source timestamp parsing or timezone-less timestamp interpretation is changed.
- Regression test: at `2026-12-25T20:00:00Z` (01:30 IST on 26 Dec), a cache item dated `2026-12-26` is retained and response `asOfDate` is `2026-12-26`.
- Scope: Catalyst Desk default date boundary only. No scanner rules, T1/T2/T3, Delivery A/B, scoring, selection, risk, portfolio, paper trading, or Fundamentals changes. Apps Script and Google AI Studio remain untouched. Exact-head CI pending.


## Catalyst Desk Module 11 — PR #170 completion (2026-12-26)
- PR #170 merged to main at `76ddcadae90b5d01e3e5c5678226fdf2c756867d`.
- All exact-head PR checks passed: Verify, Module12 Frozen Replay, Independent Build, and Focused Indicator Tests.
- Post-merge main CI run `51909117114` completed successfully: Verify and Module12 Frozen Replay both PASS.
- This supersedes the Module 11 PR-preparation note above. Google AI Studio and Apps Script remain untouched; manual AI Studio sync has not been performed.


## Catalyst Desk Module 12 — PR #171 merged and post-merge verified (2026-12-26)
- PR #171 (`fix(catalysts): use IST calendar date for desk as-of`) merged to main at `b65a4b56a02e7f3bbbf154f794777c61294ac2d7`.
- Exact-head PR checks passed: Verify, Module12 Frozen Replay, Independent Build, and Focused Indicator Tests.
- Verified the main branch points to the PR #171 merge SHA, and the Module 12 IST calendar-boundary entry is present in `AUDIT_PROGRESS.md`.
- Post-merge main CI run `51910669396` completed SUCCESS: Verify and Module12 Frozen Replay both passed.
- The fix only changes the default Catalyst Desk as-of calendar date to IST (+05:30); explicit as-of dates retain precedence. No timezone-less source timestamp assumptions were introduced.
- Scope: Catalyst Desk date boundary only. No scanner rules, T1/T2/T3, Delivery A/B, scoring, selection, risk, portfolio, paper trading, or Fundamentals changes. Apps Script and Google AI Studio remain untouched; user-controlled AI Studio sync has not been performed.


## Catalyst Desk Module 12 — post-merge CI confirmation (2026-12-26)
- Follow-up polling confirmed post-merge main workflow run `51910669396` completed SUCCESS.
- Verify job `160494962232` and Module12 Frozen Replay job `160494962532` both completed with conclusion `success`; no failed steps were reported.
- This supersedes the earlier in-progress status for the PR #171 post-merge run. Main remains at PR #171 merge SHA `b65a4b56a02e7f3bbbf154f794777c61294ac2d7` before this documentation-only update.
- No application code, scanner rules, Apps Script, or Google AI Studio were changed by this status correction. Manual AI Studio sync remains a separate user action.


## Catalyst Desk Module 13 — ignore unverified Bridge category hints (PR preparation, 2026-12-26)
- Read-only audit found that Module 11 ignored unverified `BRIDGE_FEED` sentiment hints, but the classifier still trusted Bridge `categoryHint` values for `EARNINGS`, `RISK_ALERT`, `DIVIDEND_BUYBACK`, `M_AND_A_CAPEX`, and `REGULATORY_FDA`. A neutral headline could therefore be misclassified as bullish or bearish solely from an unverified upstream category label.
- Narrow remediation: ignore category hints only for `BRIDGE_FEED`; continue to classify those rows from their own headline/detail evidence. Existing category-hint behavior for NEWS_CACHE and other source kinds remains unchanged. Explicit headline evidence continues to take precedence.
- Regression tests cover neutral Bridge headlines carrying each unsupported category hint, plus positive/negative headline-evidence controls. No rows are hidden.
- Scope: Catalyst Desk source-trust classification only. No scanner selection, T1/T2/T3, Delivery A/B, scoring, risk/SL, portfolio, paper trading, Fundamentals, Apps Script, or Google AI Studio changes.
- Status: implementation, tests, and audit ledger prepared on `fix/catalyst-bridge-category-hints`; exact-head CI pending. Do not sync Google AI Studio until merge and post-merge verification.


## Catalyst Desk Module 14 — bound untrusted Bridge payloads (PR preparation, 2026-12-26)
- Read-only audit confirmed that `fetchBridgeCandidates()` called `res.json()` directly and iterated every raw Bridge row before the Desk's later display cap. The request timeout did not bound response-body bytes or raw item count; a large HTTP 200 payload could consume excessive memory/CPU before filtering.
- Narrow remediation on `fix/catalyst-bridge-payload-limits`: enforce a 1 MiB streaming response-body limit before JSON parsing and reject arrays with more than 2,000 raw rows. Oversized, malformed, or over-count payloads fail closed as `FETCH_FAILED`; they are not cached or presented as LIVE. Existing valid Bridge payloads retain their current classification/freshness behavior.
- Regression coverage: an oversized body without a helpful Content-Length header is rejected during streaming; a 2,001-row Bridge array is rejected before candidate normalization. No scanner rules, T1/T2/T3, Delivery A/B, scoring, selection, risk, portfolio, paper trading, Fundamentals, Apps Script, or Google AI Studio changes.
- Status: implementation and focused regression tests committed to the feature branch; exact-head CI and post-merge verification pending. Do not sync Google AI Studio until the intended audit/remediation set is complete and verified.



## Catalyst Desk Module 15 — offline announcement acceptance must use validator-approved rows (PR #175 merged, 2026-12-26)
- Read-only audit found an acceptance-flow bypass: the validator rejected malformed, unsafe-source, and out-of-session rows, but the feed then re-read the raw staging JSON and applied weaker checks. It could therefore ingest rows that the validator had rejected; the validator's five-row `sampleAccepted` preview was also not a complete allowlist.
- PR #175 changed the validator to return the complete normalized `acceptedRows` set internally and the validated `asOfUtc`; the feed now consumes only that set and no longer re-reads raw staging rows. The public admin diagnostic route strips the internal full row set before responding.
- Regression test covers seven valid rows (including a row beyond the five-row preview cap), plus unsafe-URL and missing-category rows; only the seven validator-approved rows reach the feed.
- PR #175 merged to main at `b0762f5193fc9851ec103a10a27e7269a2355bc3`. Post-merge CI run `51916578043` completed SUCCESS: Verify (typecheck, lint, unit/regression tests, build) and Module 12 Frozen Replay both passed. Main was verified identical to this merge SHA.
- The earlier hard-coded `latestValidatedSession` concern was superseded by PR #177: the validator now requires an explicit strict-UTC `asOfUtc` supplied by the staging snapshot and independently bounds every publication instant by both the evaluation clock and that snapshot cutoff. The repository staging fixture currently has an as-of date of 2026-12-23; that correctly represents the fixture's own cutoff and is labelled stale after the freshness window. Newer announcements must arrive in a refreshed snapshot with a matching as-of marker; the validator must not invent a later session date. PR #177's tests cover same-day EOD marker, historical cutoff, missing/malformed/future as-of, malformed publication time, and future publication time. This PIT contract is therefore CLOSED; the earlier OPEN ledger wording was stale.
- Scope: offline Catalyst Desk staging acceptance and its PIT boundary only. No scanner rules, T1/T2/T3, Delivery A/B, scoring, selection, risk/SL, portfolio, paper trading, Fundamentals, Apps Script, or Google AI Studio changes. AI Studio remains untouched and unsynced.
- Status: validator-accepted-row bypass CLOSED by PR #175 and strict session/as-of PIT contract CLOSED by PR #177; both were post-merge verified. Offline source-authority and malformed-row defects are isolated in PR #182 and remain pending exact-head CI/merge.


## Catalyst Desk Module 15 — strict offline announcement PIT timestamp contract (PR preparation, 2026-12-26)
- Remediation requires an explicit strict UTC asOfUtc timestamp; missing, malformed, or future-UTC-calendar-date snapshot markers fail closed. A same-UTC-day end-of-day marker remains allowed for the existing EOD snapshot convention.
- Each publishedAtUtc must also be a strict UTC instant and no later than both the supplied evaluation clock and the snapshot as-of instant. A mutable snapshot marker cannot legitimize a publication timestamp still in the future.
- The feed passes its single deterministic nowMs into the validator, so PIT acceptance and local snapshot freshness use the same clock. The admin diagnostic path continues to use the validator real-time default.
- Regression coverage includes same-day EOD marker acceptance, historical as-of cutoff, missing/malformed as-of, future as-of calendar date, malformed publication timestamp, and future publication instant.
- Scope: Catalyst Desk offline-staging PIT validation only. No scanner rules, T1/T2/T3, Delivery A/B, scoring, selection, risk/SL, portfolio, paper trading, Fundamentals, Apps Script, or Google AI Studio changes. AI Studio remains untouched and unsynced.
- Status: CLOSED by PR #177 (merged at `4b8175e5fa5dd5f2d417ba898fb5ab2b744a75ee`); exact-head and post-merge Verify + Frozen Replay passed. The former OPEN note was stale.


### Catalyst Desk Module 15 follow-up — offline source authority must match declared exchange (confirmed defect; remediation in progress)
- Deep review found `isSafeAnnouncementUrl()` accepted any trusted NSE/BSE hostname for either declared exchange and did not reject URL userinfo or non-default ports. Thus an NSE-labelled row could point to a BSE host (and vice versa), while credentials or an alternate port could obscure the actual authority. The existing cached-exchange and outbound-link guards already enforce these restrictions elsewhere, but the offline validator did not.
- Remediation binds NSE rows to NSE official domains (including the documented `nseindia.in` archive domain) and BSE rows to BSE official domains; rejects credentials and non-default ports; allows the default HTTPS port 443 after URL normalization.
- Regression cases cover both exchange-mismatch directions, embedded credentials, custom ports, and explicit default port acceptance.
- A second confirmed malformed-input defect was found in the same validator loop: a JSON array containing `null`, a primitive, or another non-object row threw while dereferencing fields and could fail the whole feed request. The validator now counts and rejects malformed row shapes individually while continuing to accept valid sibling rows; regression coverage includes null, string, and numeric rows alongside a valid row.
- The earlier fixed-session-date concern is closed by PR #177's explicit snapshot `asOfUtc` and strict publication-time cutoff; the old OPEN wording above is corrected. This follow-up is limited to offline announcement source authority and does not change scanner behavior.

## Catalyst Desk Module 16 — cached exchange URL authority validation (PR preparation, 2026-12-26)
- Read-only audit confirmed that cached-news exchange verification checked HTTPS and the NSE/BSE hostname, but did not reject URL userinfo or non-default ports. A URL such as an official-looking exchange hostname with embedded credentials or a custom port could therefore be labelled EXCHANGE_VERIFIED.
- Narrow remediation rejects URL username/password and any non-default explicit port before applying the existing exact exchange-host checks. Standard HTTPS URLs continue to work; default HTTPS port normalization remains accepted.
- Regression tests cover credential-bearing BSE URLs and custom-port BSE/NSE URLs; each must remain MEDIA_REPORT. Existing official NSE/BSE URL and spoofed-host controls remain in place.
- Separate source-pipeline review: current stock-news ANNOUNCEMENT producers examined here use BSE/NSE corporate-announcement endpoints; RSS and Google News are passed as NEWS. The generic classifier's ANNOUNCEMENT shortcut therefore needs careful call-site discipline, but this review did not establish an active secondary-media path incorrectly entering the official-announcement producer.
- Scope: Catalyst Desk cached exchange URL verification only. No scanner rules, T1/T2/T3, Delivery A/B, scoring, selection, risk/SL, portfolio, paper trading, Fundamentals, Apps Script, or Google AI Studio changes. AI Studio remains untouched and unsynced.
- Status: implementation and focused regression coverage prepared on fix/catalyst-cache-url-authority; exact-head CI pending.


## Catalyst Desk Module 17 — source-verification producer and UI contract audit (2026-12-26)
- Read-only audit traced the Catalyst Desk source-verification path across `server/catalystsDeskFeed.ts`, `server/newsIntelligence.ts`, `server/stockNewsFetcher.ts`, `server/catalystFetcher.ts`, and `src/components/CatalystsDeskView.tsx`.
- Findings: current stock-news producers assign `kind: NEWS` to RSS/Google News/third-party news; the `kind: ANNOUNCEMENT` path reviewed is populated from the official BSE corporate-announcement API. The NSE announcement producer likewise labels its official exchange endpoint response as ANNOUNCEMENT. Cached exchange verification additionally requires a unique NSE/BSE source label, matching optional exchange field, HTTPS, no URL credentials/custom port, and the matching official exchange hostname.
- UI contract checked: staged-file hash status is displayed as “HASH VERIFIED FILE” and its tooltip explicitly says the hash does not authenticate the source; Bridge rows remain “BRIDGE UNVERIFIED”; media rows remain “MEDIA REPORT”. No UI wording was found that equates staging hash integrity with exchange authenticity.
- No active producer path was established that promotes RSS/Google News or Bridge content to EXCHANGE_VERIFIED. No reproducible source-verification defect was established in this module; therefore no production code change is proposed.
- Scope: source-verification provenance and display contract only. No scanner rules, T1/T2/T3, Delivery A/B, scoring, selection, risk/SL, portfolio, paper trading, Fundamentals, Apps Script, or Google AI Studio changes.
- Status: read-only audit complete; no remediation required on the evidence reviewed. Continue with the next Catalyst Desk audit area.

## Catalyst Desk Module 18 — outbound source-link and offline announcement authority (PRs #181 and #182 merged, 2026-12-26)
- PR #181 hardened user-openable Catalyst Desk source links: HTTPS only, no embedded credentials, and no non-default ports. UI opens links with target=_blank and rel=noopener noreferrer. Main merge SHA: 3def2e910edca52f4973b333e780a5fbd763acec; post-merge CI run 51929008193 passed Verify and Module 12 Frozen Replay.
- PR #182 closed two offline-validator defects: declared NSE/BSE exchange must match the official exchange URL authority (including the supported NSE archive domain), and malformed non-object rows are rejected individually without aborting valid siblings. It also reconciled the stale Module 15 PIT ledger note with PR #177's strict UTC snapshot/as-of contract.
- PR #182 main merge SHA: 431f5132160be0e15ab1a15c1ecbb537014493ed. Exact-head CI run 51929839873 passed Verify and Frozen Replay; main was verified identical to the merge SHA. Post-merge main CI run 51930389294 passed Verify and Module 12 Frozen Replay.
- Scope: Catalyst Desk outbound source links and offline announcement source authority/input resilience only. No scanner rules, scoring, T1/T2/T3, Delivery A/B, risk, paper trading, Fundamentals, Apps Script, or Google AI Studio changes.
- Status: CLOSED — both PRs merged; exact-head and post-merge Verify + Frozen Replay checks passed.

## Catalyst Desk Module 19 — publication-time PIT, IST calendar, chronological ordering, and NSE archive provenance (CLOSED — PR #183 merged; post-merge CI passed, 2026-12-26)
- Deep audit confirmed the Desk's Indian-calendar as-of date was compared against the first ten characters of UTC publication timestamps. For UTC instants crossing midnight in IST, the item's effective exchange-calendar date could be one day later than the stored date.
- The PIT guard checked only the calendar date, so an item published later on the same Indian day than the feed evaluation clock could pass. The feed already retained normalized publication instants for display but did not use them for PIT rejection.
- Newest-first sorting compared only publishedAt date and then catalyst-type priority; it ignored available clock times, allowing an older high-priority event to appear above a newer same-day event.
- Source-provenance review found the cached exchange verifier accepted .nseindia.com but omitted the official NSE archive host nsearchives.nseindia.in. In the checked-in 53-row market-announcement cache, 7 rows have verified=true and links on this official archive host; these rows were conservatively downgraded to UNVERIFIED.
- Narrow remediation: derive explicit-time publication calendar dates in IST; interpret recognized local exchange timestamps without a zone as IST (not host-local time), and reject ambiguous clock formats; reject publication instants later than the single feed nowMs; sort same-day timestamped records chronologically before type-priority tie-breaking; recognize the exact official NSE archive host while continuing to reject spoofed subdomains.
- Regression coverage prepared for UTC-to-IST midnight rollover, IST-local clock values, ambiguous clock rejection, same-day future publication rejection, same-day chronological ordering across catalyst types, exact NSE archive host acceptance, and spoofed archive subdomain rejection.
- Scope: Catalyst Desk publication metadata and source-verification labels only. No scanner rules, T1/T2/T3, Delivery A/B, scoring, selection, risk, portfolio, paper trading, Fundamentals, Apps Script, or Google AI Studio changes.
- PR #183: https://github.com/digitalmf78-pixel/Stock-under-observation-/pull/183 — merged 2026-12-26. Main merge SHA: `1ca86bef25cde72084311b4c69e324ee47bce534`. Exact-head CI run `51931313824` passed Verify (security master validation, Typecheck, Lint, unit/regression tests, Build, production server runner check) and Module 12 Frozen Replay; focused audit run `51931313853` passed. Main was verified identical to the merge SHA. Post-merge main CI run `51931790835` completed successfully: Verify (including Unit/Regression Tests and Build) and Module 12 Frozen Replay both passed. Status: CLOSED.
## Catalyst Desk Module 20 — bulk/block deal cache rows must retain deal semantics (PR preparation, 2026-12-26)
- Deep audit traced the market_announcements_cache.json producer in server/services/marketAnnouncementFeed.ts and the Catalyst Desk consumer in server/catalystsDeskFeed.ts. The checked-in market cache contains 42 BULK_BLOCK_CACHE rows. Their headlines explicitly encode BULK/BLOCK BUY, SELL, or UNVERIFIED, while the cache also supplies the generic category M_AND_A_CAPEX and directional POSITIVE/NEGATIVE hints.
- Confirmed defect: the Desk ingested these rows as MARKET_ANNOUNCEMENT, so the dedicated deal-side neutralization in classifyCatalystCandidate() did not run. Ordinary BUY rows could become NEWS_POS/BULLISH and ordinary SELL rows NEWS_NEG/BEARISH; the rows were also labelled UNVERIFIED instead of the appropriate DEAL_DATA source type.
- Data cross-check: 41 of the 42 checked-in cache rows match a canonical row in bulk_block_deals_30d.json by symbol/date/side/client; the remaining SYMBIOTEC row matches the canonical BSE block-window record with buySell=UNVERIFIED. The two caches therefore describe deal records, not corporate-news announcements.
- Remediation prepared on fix/catalyst-bulk-cache-classification-mainbase: recognize BULK_BLOCK_CACHE as BULK_BLOCK_DEAL; parse deal side, deal type, client, value, quantity, trade price, and actual NSE/BSE exchange from the headline/detail; assign DEAL_DATA; suppress generic category/sentiment hints for these rows; and display the source as the relevant exchange/deal type. The existing classifier then allows only recognized institutional BUY to be bullish while ordinary BUY, SELL, and UNVERIFIED remain neutral. Rows remain visible; no source rows are silently removed.
- Regression coverage prepared for ordinary BUY, ordinary SELL, recognized institutional BUY, and unverified-side BSE block rows; it asserts source type, provenance label, parsed deal metadata, and bullish/bearish filter behavior.
- Scope: Catalyst Desk deal-source mapping/classification only. No scanner rules, T1/T2/T3, Delivery A/B, scoring, selection, risk/SL, portfolio, paper trading, Fundamentals, Apps Script, or Google AI Studio changes.
- Status: implementation and regression tests committed on the remediation branch; exact-head CI pending.
## Catalyst Desk Module 21 — secondary publisher labels are not exchange provenance (2026-12-26)
- Deep audit traced third-party news producers in server/stockNewsFetcher.ts: @ethosagent/tools-india-news copies article.source into the item, and Google News RSS extracts the publisher name from the RSS title. Both producers explicitly assign kind=NEWS. Public Moneycontrol / Economic Times / Business Standard RSS rows also enter as NEWS.
- Confirmed defect: server/newsIntelligence.ts detectNewsVerificationStatus() treated source strings containing NSE XBRL, NSE Filing, BSE Filing, BSE Corporate Announcement, or NSE Announcement as OFFICIAL_FILING even when kind=NEWS. getSourceAuthorityRank() similarly granted those arbitrary labels official exchange ranks (50/45/40), allowing a third-party publisher label to elevate a secondary article and potentially win duplicate selection over a genuine media source.
- The audited official filing producers in server/catalystFetcher.ts assign kind=ANNOUNCEMENT only to rows fetched from the BSE corporate-announcement endpoint and NSE filing/announcement endpoints; catalystNewsService.ts maps official NSE XBRL filings to ANNOUNCEMENT. Secondary RSS / Ethos producers remain NEWS.
- Remediation on fix/news-source-label-not-provenance: only kind=ANNOUNCEMENT receives OFFICIAL_FILING status and exchange authority rank; source strings remain display labels and cannot authenticate a NEWS row. Secondary media ranking remains unchanged (publisher rank 20, generic 15, Google/India News 10).
- Regression coverage checks spoofed BSE/NSE labels on NEWS, genuine typed BSE/NSE ANNOUNCEMENT provenance, and deduplication where a spoofed BSE label must not outrank Moneycontrol.
- Scope: news-source provenance and duplicate ranking only. No scanner rules, T1/T2/T3, Delivery A/B, scoring, selection, risk/SL, portfolio, paper trading, Fundamentals, Apps Script, or Google AI Studio changes.
- Status: CLOSED. PR #186 merged to main at `6937f89028b6eeabb50b0ffe7eddb8f365465bd6`; exact-head CI and post-merge Verify + Module 12 Frozen Replay both PASS (run `51934269950`).

## Catalyst Desk Module 22 — Stock Detail News Links (2026-12-26)

- Deep audit traced the Stock Detail news API: `GET /api/stock/:symbol/news` calls `fetchStockNews()`, which returns same-day cache entries directly when available. News producers include Ethos, Google News RSS, Moneycontrol / Economic Times / Business Standard RSS, and BSE corporate announcements. URL values from those providers were retained without a common HTTPS/authority check.
- Confirmed UI link sinks: `StockDetailView.tsx` renders `StockLiveNewsItem.url`; `UpcomingEventsNewsPanel.tsx` renders Google News `StockNewsItem.url` and corporate-announcement `attachmentUrl`; `CatalystNewsCard.tsx` renders BSE/NSE/XBRL `CorporateFilingHeadline.url`.
- Legacy cache path: `getCachedStockNewsSync()` is used by broker-call shadow/digest preparation; `loadCachedStockNewsUrlsBySymbol()` had no direct callsite found in the repository search, but now validates URLs if reused. Cached stock-news API responses are sanitized before returning to UI.
- Confirmed BSE URL construction issue: `ATTACHMENTNAME` was concatenated directly into a BSE attachment URL and fallback `NSURL` was passed through as-is. The BSE API request also used default redirect-follow behavior.
- Remediation committed on `fix/stock-news-link-url-safety` (initial commit `34f80fe24af107e49d2524d39b9938e0f160d7ed`; follow-up hardening `a08cbbe1413fdfc91226c56b6ed1bc500964df5f`, PR #187): shared HTTPS URL validation rejects credentials, non-default ports, IP literals, local hosts, malformed URLs and unsafe schemes; official BSE/NSE filing links are restricted to their exchange domains; BSE attachment and fallback URLs are validated; BSE API redirects are manually followed at most once and only to an HTTPS official BSE host; new and legacy stock-news cache URLs are sanitized; all three UI surfaces disable only an unsafe link while retaining the headline, source, date and news item.
- Regression tests added for URL scheme/authority validation, BSE/NSE host matching, BSE attachment path/fallback handling, preservation of news records with unsafe URLs, legacy cache URL validation, and filing headline visibility.
- Explicit user constraint (2026-12-26): keep all available stock-market news visible; security changes must not suppress news items or reduce provider coverage. Invalid URLs become non-clickable; headlines and news records remain visible.
- Scope: link and URL security only. No provider list, news collection, headline classification, deduplication, scanner scores/selections, T1/T2/T3, Delivery A/B, risk/SL, portfolio, paper trading, Fundamentals, Apps Script, or Google AI Studio changes.
- Status: CLOSED — PR #187 merged at 7a64af873f605ecbe0a2caed50cd3917de50e397; exact-head Verify, Typecheck, Lint, unit/regression tests, Build and Module 12 Frozen Replay passed. Post-merge main CI run 51936680057 passed both Verify and Frozen Replay; main SHA was verified identical to the PR merge SHA. Do not close Module 22 until exact-head and post-merge CI pass and main SHA is verified.


## Catalyst Desk Module 23 — complete news/filing coverage and remaining link sinks (audit + consolidated remediation, 2026-12-26)

- Deep audit covered the Catalyst Desk API and UI, Stock Detail live news, 7-day Catalyst Gate profile, Catalyst News filing card, Upcoming Events panel, Weekend Catalyst Radar, stock-news providers/cache, BSE/NSE/XBRL filing adapters, and the market-announcement cache pipeline.
- Additional source-pagination finding: both the per-stock BSE announcement adapter and the BSE JSON fallback path used page 1 (the fallback fetched at most page 2) despite BSE exposing a total row count. The consolidated remediation now follows all reported pages up to a defensive 50-page ceiling and retains successfully fetched earlier pages if a later page fails.
- Legacy cache finding: Stock Detail reused same-day news caches indefinitely and the Catalyst Gate reused six-hour profiles, so pre-remediation capped results could survive deployment. A coverage-version marker now forces one refresh of legacy entries; a new cache is considered complete only after the configured Google News, BSE and NSE fetches all complete successfully.
- Confirmed presentation/collection caps included: Stock Detail stock-news final limit 10; Ethos request limit 10; Google News early stop at 10; BSE announcement rows limited to 20 and then 6 in the stock-news adapter; 7-day Google News stopped at 16 and deduplicated to 12; Catalyst Gate NSE filings limited to 15; XBRL filings limited to 6 and final Catalyst News filings to 12; merged stock announcements limited to 25; shared RSS limited to 60 per feed; market-announcement RSS limited to 20 per feed; BSE announcement merge limited to 160; market-announcement cache output limited to 120; Upcoming Events and Catalyst Gate each displayed only 15 news/filing rows; Weekend Catalyst Radar displayed only 60; Catalyst Desk API returned 400 by default (hard maximum 1,000) and its UI had no Load More action.
- Confirmed remaining UI link sinks outside the PR #187 audit path: Catalyst Gate rendered Google News and corporate announcement URLs directly; Weekend Catalyst Radar rendered attachment URLs directly. The remediation uses HTTPS validation for media links and official exchange-host validation for NSE/BSE filing links; unsafe links become non-clickable while the associated headline remains visible.
- Remediation preserves the existing provider list, source trust/classification, sentiment, PIT date guards, scanner tags, and syndicated-story deduplication semantics. It removes arbitrary local item caps and adds offset pagination/Load More to Catalyst Desk so every matched row in the selected date/type window can be reached.
- Scope excludes scanner selection/scores, T1/T2/T3, Delivery A/B, risk/SL, portfolio, paper trading, Fundamentals, Apps Script, and Google AI Studio. No news record is intentionally suppressed by URL validation.
- PR #188: https://github.com/digitalmf78-pixel/Stock-under-observation-/pull/188 — merged 2026-12-26 at `17c340021a1ec4a84479da3ebea37cacbd668ed1`; `main` was independently verified identical to the merge SHA. Exact-head CI run `51938726444` passed Verify and Module 12 Frozen Replay; focused/build suites run `51938726473`, `51938726483`, and `51938726503` passed. Post-merge main CI run `51940031195` passed Verify and Module 12 Frozen Replay. Module 23 is CLOSED.


## Catalyst Desk follow-up — on-demand company news search and shared fetch reliability (audit complete; remediation in progress, 2026-12-26)

- Historical Module 27 remains CLOSED. This is a new feature-gap and dependency audit; it does not reopen the 23 previously closed source-trust areas.
- Confirmed reusable company lookup: `StockSymbolSearchInput` calls the existing `/api/stocks/suggest` endpoint, which uses `nsePipeline.searchStockSuggestions` across the indexed NSE universe. It supports company-name and partial-symbol lookup (for example, RELI → RELIANCE).
- Confirmed reusable per-stock news path: `GET /api/stock/:symbol/news` calls `fetchStockNews`; Stock Detail already calls this endpoint when a symbol is opened. Catalyst Desk itself currently reads local caches and does not trigger this per-symbol fetch.
- Confirmed Catalyst Desk's existing free-text filter is client-side over currently loaded/paginated rows only. A separate company-news search control is needed; do not replace the existing feed filter or company-name → Stock Deep View action.
- Confirmed stock-news cache reliability defect: `fetchStockNews` unconditionally writes `coverageVersion: 2` and saves the result even when provider adapters have swallowed failures and returned empty arrays. Same-day cache validity checks only the date/version, so a transient all-source failure can be stored as a complete empty result for the rest of the IST day.
- Confirmed shared RSS cache defect: `getSharedIndianFinancialRss` stores an empty combined result for the full 30-minute TTL even when every RSS request rejects. No per-provider status is returned.
- Confirmed misleading source metadata: when no provider yields matching items, `providerUsed` falls back to a fixed list of RSS/BSE providers even though none may have succeeded.
- Confirmed latest-news fallback defect: Google News supplementation is triggered by total RSS headline count (<5), not recent/verified headline count. Five stale matches can suppress a targeted Google News fetch. The targeted query has no explicit recent-window constraint; older items are retained with freshness metadata.
- Confirmed refresh-auth defect in Stock Detail: `buildAdminRefreshRequest` only adds `refresh=1` when an admin token is already present. Without a token, the visible Refresh News action silently makes a cache-only request rather than invoking `authFetch` to request authorization.
- Confirmed overlapping per-stock paths: `/news`, `/catalysts`, and `/catalyst-news` each fetch some overlapping Google/BSE sources. Do not call all three blindly from the new search panel; the approved minimal search should reuse the same `/news` path as Stock Detail and keep other filing/deal sections separate unless a shared provider result can be safely reused.
- Confirmed cache limitation: the per-symbol daily cache replaces the symbol entry on refresh and is not a durable 30-day news archive. The checked-in snapshot had 63 symbols and 602 items, with latest fetches dated 2026-12-18; this is not evidence of live runtime coverage.
- Confirmed no historical per-symbol daily activity snapshots exist for a reliable unusual-volume/trending or sentiment-shift baseline. Today's counts can be shown; trend alerts must remain unavailable until a baseline is collected.
- Confirmed no universal per-news Catalyst Strength field exists in the Stock News response or Catalyst Desk item model. Existing `materialScore` is specific to the market-announcement classifier and must not be presented as a universal score for media headlines.
- Confirmed Bridge timestamp issue still outstanding on current main: the Bridge adapter prefers generic `publishedAt` over `publishedAtUtc`; the generic parser also treats zone-less clock values as IST without source-specific provenance. Preserve date-only rows but do not invent a Bridge clock time.
- Approved implementation direction: on-demand company search at the bottom of Catalyst Desk using the existing NSE autocomplete and the same per-stock news endpoint already used by Stock Detail. No all-market background fetching, no new provider list, no scanner selection/rule/formula changes. Preserve every returned news row and existing dedup semantics. Display fetch time, source, freshness, sentiment and source availability honestly; distinguish a successful empty result from provider failure.
- Also retain the previously approved separate News Grouping Panel: group/filter by company, date and news type; company-name clicks continue to open the existing Stock Deep View unchanged; clicking a news count/type opens the grouping panel; clicking a news item opens its detail/source. Do not filter news by sentiment or score.
- Pending remediation/tests: provider-level success/empty/failure status; no false-complete empty cache; retry/backoff for partial failures; do not cache an all-provider RSS failure for 30 minutes; in-flight request coalescing; count only recent verified matches when deciding Google fallback; force-refresh must invoke authenticated refresh; Bridge UTC-field precedence and source-aware timezone handling; company search and grouping UI regression tests; exact-head CI and post-merge verification.
- Scope safeguards: Catalyst Desk and Stock Detail news presentation/collection only. Scanner rules, T1/T2/T3, Delivery A/B, entry formulas, risk/SL, portfolio limits, paper trading, Fundamentals Module 26, Apps Script, and Google AI Studio publishing remain untouched.


### Catalyst Desk follow-up — PR #190 implementation progress (2026-12-26)

- PR #190 now contains the approved bottom-of-Catalyst-Desk company search panel. It uses the existing NSE autocomplete and the same /api/stock/:symbol/news endpoint already used by Stock Detail; it does not add an all-market background fetch.
- Added a separate News Grouping Panel with server-side group summaries and filters for Company, IST Date, Bulk Deal, Block Deal, Announcement, and Other News. Group counts fetch all matching rows through existing offset pagination; the panel always requests type=ALL, so sentiment/scanner filters do not hide items. Company-name clicks retain the existing Stock Deep View callback; headline clicks open item details and safe source links.
- Stock-news fetch/cache reliability changes: cache is considered same-day complete only when required provider coverage succeeded; per-provider status distinguishes success-with-items, success-empty, partial, failed, not-applicable, and skipped; all-provider RSS failure is not cached for 30 minutes; partial RSS cache TTL is shortened; incomplete symbol fetches receive retry cooldown; concurrent same-symbol requests are coalesced; same-day refreshes merge rather than replace previously fetched rows.
- Google News supplementation now checks the number of recent verified RSS matches rather than total/stale matches. Explicit Stock Detail refresh now calls authenticated authFetch, so missing authorization no longer silently downgrades a Refresh action to cache-only.
- BSE accuracy hardening: first-result fallback mapping is removed; only exact-symbol matches are cached; the legacy BSE symbol map is bypassed because it may contain mappings saved by the old first-result fallback. BSE first-page failures and later-page partial failures are represented in provider status without discarding already fetched rows.
- Bridge timestamp correction: explicit zoned publishedAtUtc is preferred over generic publishedAt; if Bridge supplies only a zone-less timestamp, only the calendar date is retained and no IST clock time is invented.
- Regression coverage added for provider outage/retry, stale RSS fallback, same-symbol in-flight coalescing, same-day item preservation, BSE exact mapping and partial pagination, complete-cache requirements, Bridge timestamp precedence, and group summaries/filters.
- The company search UI shows today/7-day counts, BSE filing count, headline sentiment, source checks, fetch time and coverage state. It explicitly does not claim a universal Catalyst Strength or historical trending baseline; the per-stock /news path does not claim full NSE filing coverage.
- PR #190 is open. Exact-head CI run 51954597201 was observed in progress for an earlier branch head; additional commits have since been pushed, so final verification must be performed against the final PR head. No merge has been performed and Google AI Studio has not been synced.
- Status: implementation consolidated in PR #190; exact-head Verify, Frozen Replay, focused tests, merge, main-SHA verification, and post-merge CI remain pending. No scanner rules, trading formulas, portfolio limits, Fundamentals Module 26, Apps Script, or Google AI Studio publishing changes.


- Follow-up: older PR #167 was closed as superseded to avoid overlapping Catalyst Desk timestamp work. PR #190 carries the Bridge-specific explicit-UTC precedence and zone-less date-only behavior. The broader proposal to reinterpret every zone-less timestamp was not carried forward because completed Module 19 source-aware parsing intentionally treats recognized exchange-local timestamps as IST; a regression test now protects that behavior.
- CI history: earlier PR #190 runs exposed a provider-status expression syntax/type issue. The expression has been corrected and the current head is awaiting a fresh exact-head CI run; no merge is permitted until the final head is green.


### Catalyst Desk follow-up — PR #190 merged and verified (2026-12-26)

- PR #190 (feat(catalyst): add on-demand company news search) is merged and closed.
- Final PR head SHA: `a0b08b7559bc855dfcfac943e33a257bfbd8ae31`.
- Merge commit on main: `7971e529f377f9aacb1e838b807dceb51f4fdbc2`; verified the main branch points to this exact SHA.
- Exact-head CI passed before merge. Post-merge CI run `51966046253` completed successfully on the merge SHA: Verify PASS and Module 12 Frozen Replay PASS.
- The approved on-demand company-news search, shared fetch/cache reliability fixes, and separate news grouping panel are delivered. Company-name navigation to Stock Deep View and existing news deduplication/provider coverage semantics are preserved; no scanner selection rules or trading formulas were changed.
- Status: PR #190 implementation and post-merge verification CLOSED. This closure does not claim historical trending baselines or a universal Catalyst Strength score; those remain unsupported by the available data model.
- Next audit work must continue with the next pending non-Fundamental module. Fundamentals / Quarterly P&L Module 26 remains deferred until all other modules are complete.


## Scanner quarantine and historical T1/T2 snapshot integrity — remediation prepared on current main (2026-12-26)

- Re-audited open PR #162 against current main. Its branch was 28 commits behind and was not safe to merge directly; its original 70 focused tests, TypeScript checks, build and replay had passed on its older base, but that did not establish current-main compatibility.
- Confirmed current-main defect: `NsePipelineEngine.getEffectiveScreenerTier()` reconstructed a partial row and dropped the existing `quarantine` metadata. The shared tier resolver therefore could recompute a cached quarantined stock as T1/T2/T3. Remediation passes the full `ScreenerRow` through the resolver and makes `classifySwingTier()` fail closed for an explicitly quarantined row; sequential funnel and count paths carry the same metadata.
- Confirmed 41 historical T1/T2 snapshot entries across 37 dates were present in current main but absent from PR #162's reviewed snapshot. The entries were LICI, METROPOLIS, JLHL, ZFCVINDIA, KIRLPNU, KOTYARK, MWL, CCAVENUE, CORDELIA and BLSE on dates from 2026-11-03 through 2026-12-18. Rather than replacing the full historical JSON file from the stale branch, remediation adds an as-of-date migration: it removes only rows for which the existing Bhavcopy history proves an unadjusted discontinuity on or before that snapshot date; missing history preserves the row and prevents the migration-complete marker.
- Added regression tests for direct tier classification, effective tier recomputation, sequential funnel counts, as-of snapshot cleanup, missing-history preservation and idempotence. No scanner thresholds, Delivery A/B rules, T1/T2/T3 selection criteria, liquidity threshold, risk rules, or portfolio limits are changed.
- The stale PR #162 also proposed a minimum of two observed IPO turnover records before allowing the 20-session average. This would alter IPO eligibility. It is intentionally excluded from this remediation because the user has explicitly protected scanner selection rules; retain as a separate policy/data-quality question, not an implicit rule change.
- Current-main remediation branch: `fix/scanner-quarantine-snapshot-audit-main`. Exact-head CI, full replay and post-merge verification are pending. Do not sync Google AI Studio until the consolidated PR is green, merged and main SHA verified.


## Catalyst Desk follow-up — fixed 7D news / 30D deals policy (2026-12-26)

- User-approved policy: ordinary company news and announcements are limited to the latest 7 IST calendar dates; Bulk Deals and Block Deals remain available for the latest 30 IST calendar dates. No general 14D/30D news selector.
- Audit confirmed the main Desk used one shared window for all candidate types (including 14D/30D UI choices), while Company News Search counted 7D but rendered every API-returned cached item and labelled the official-filing count as BSE filings.
- Consolidated remediation is being prepared on branch `fix/news-desk-7d-news-30d-deals`: server-side per-source windows, distinct news/deal cutoff metadata, 7D-only company search rendering/counts/sentiment, and focused date-boundary regression tests.
- Stock Deep View continues using the existing shared /api/stock/:symbol/news response unchanged. No news fetch coverage, deduplication semantics, sentiment scoring, scanner rules, trading formulas, Apps Script, or Fundamentals behavior is changed.
- Status: implementation and exact-head CI pending; do not merge or request Google AI Studio sync until full CI and post-merge verification pass.


### Catalyst Desk follow-up — shared Upcoming Announcements calendar (2026-12-26)

- Completed a cross-module read-only audit of the existing Upcoming Result pipeline, NSE/BSE announcement adapters, Catalyst cache, News Desk feed, and Stock Deep View integration.
- Confirmed reusable sources: reconcileUpcomingResultDate() + loadCatalystCache() for OFFICIAL result dates; fetchNseMarketAnnouncements() and fetchBseMarketAnnouncements() for global official filings; parseFlexibleDate() for publication dates; exact BSE scrip mapping; and official HTTPS exchange URL validation.
- Added a shared read-only service server/officialEventCalendar.ts, API GET /api/catalysts/upcoming-events, and reusable UpcomingAnnouncementsPanel mounted in both Catalysts Desk and Stock Deep View.
- Upcoming events use tomorrow through day +7; the announcement publication window is today plus the previous six IST calendar dates. Only explicit future dates are accepted. Estimated/Yahoo-only result dates are excluded. Event rows are deduplicated by symbol/company + event date + event type; source provenance is merged.
- Source failures preserve prior rows as stale and are surfaced as PARTIAL/STALE/DATA NOT AVAILABLE. No guessed source URLs; exchange links must be official HTTPS.
- Confirmed the NSE security master has no website field and the repository has no verified company-domain registry. Official company website events are therefore explicitly NOT ENABLED; API/UI disclose this rather than guessing domains. This is a source-coverage limitation, not a completed website integration.
- Existing syncOfficialResultCalendarBatch() writes Fundamental Vault overrides, so the new endpoint does not invoke it. It only reads current official result evidence via the existing reconciler.
- No scanner selection/scoring/risk rules, T1/T2/T3, Delivery A/B, News provider coverage, dedup semantics, trading formulas, paper trading, portfolio limits, or Fundamental metrics were changed.
- Detailed audit: audits/catalyst-upcoming-events-deep-audit-2026-12-26.md.
- Status: IMPLEMENTATION IN PROGRESS — exact-head CI and post-merge verification pending.


### Catalyst Upcoming Events — CI-discovered date parser defect (2026-12-26)

- Latest exact-head full Verify run 51977025944 found one regression failure in server/officialEventCalendar.test.ts: Record Date: 30 December 2026 was rejected.
- Root cause confirmed in server/officialEventCalendar.ts: the day-first full-month date regex and financial-period context guard contained doubled backslashes, so they matched literal backslashes rather than digits/word boundaries.
- Corrected both regexes. This is a parser correctness fix only; it does not change event coverage, scanner rules, source policy, or date windows.
- Frozen Replay, focused indicator tests, focused dashboard refresh tests and both independent builds passed on the prior exact head. Full Verify must be rerun after this fix.


### Catalyst Desk — official company Website source discovery (2026-12-26)
- Confirmed a reliable provenance path: NSE Integrated Filing - Governance API listing -> latest annual governance filing -> NSE archive iXBRL HTML -> Annexure II `Web address` rows.
- Verified an actual NETWEB filing: symbol/ISIN/company identity and `Reporting Quarter = Yearly`; row 1.1 discloses business website and row 15.1/15.2 disclose investor-meeting and post-results material pages.
- Website URL resolver/crawler is still pending. The NSE JSON endpoint is not a documented developer API and may need session cookies; implementation must degrade safely and be isolated from NSE/BSE feeds.
- Required guardrails recorded in `audits/catalyst-upcoming-events-deep-audit-2026-12-26.md`: exact symbol/company match, latest annual/revised filing, HTTPS validation, same-origin bounded crawling, explicit future dates only, per-symbol cache, bounded shortlist batching, no guessed domains, and regression tests.
- Do not mark Website source available or merge PR #193 until this path is implemented and verified. Scanner rules and Fundamental Module 26 remain untouched.


### NSE Integrated Filing Website-source runtime feasibility check (2026-12-26)
- Rechecked the live NSE Integrated Filing - Governance page. The public page is reachable and visibly lists Governance filings, including symbol/company search and downloadable CSV controls.
- The listing data is dynamically populated; the accessible page text does not expose a stable server-rendered filing dataset or a documented developer API contract.
- Current independent implementation evidence describes the underlying `/api/integrated-filing-results` route as undocumented and cookie/session dependent (Akamai/browser-issued cookies). Cookie lifetime and bot-protection behavior are outside the app's control and may cause intermittent 401/403/429 failures.
- Therefore, do not ship a server-side crawler that assumes anonymous API access, and do not store or ask the user to paste browser cookies into the app. That would be fragile and create a credential/security burden.
- Website source remains NOT IMPLEMENTED / NOT VERIFIED. Existing NSE/BSE exchange calendar remains operational and independent. Do not set `companyWebsiteSourceAvailable=true`.
- Next safe path: investigate an officially supported/publicly accessible company-website disclosure source or a browser-assisted/manual verified URL onboarding path that stores only the disclosed HTTPS domain/page (never cookies). If no reliable source exists, keep the limitation explicit rather than scraping guessed domains.
- No production code, scanner rule, news-provider coverage, deduplication behavior, or event-window policy changed in this feasibility check.


### Official filing source coverage — NSE/BSE cross-exchange check (2026-12-26)
- SEBI's official Corporate Filings directory links Corporate Governance filings to both NSE's Integrated Filing - Governance page and BSE's Corporate Governance filings page. This confirms both exchanges are authoritative discovery surfaces; it does not document a public machine API for either page.
- Inspected a real NSE archive iXBRL Governance filing for BSE Limited. It identifies the issuer as BSE LIMITED, NSE Symbol BSE, ISIN INE118H01025, Reporting Quarter Yearly, and Annexure II contains explicit company website, financial-results, and investor-meeting/announcement page URLs. This is direct evidence that the NSE archive iXBRL format is usable for issuer website disclosure extraction, including the BSE issuer itself.
- BSE's official circular confirms Integrated Filing - Governance XBRL submissions are required from quarter ended March 2025 and that BSE has a dedicated Corporate Governance filing page. However, direct page extraction/API behavior for BSE's page was not verified in this environment.
- Scope decision for this app: the stock-under-observation scanner is NSE-equity-symbol based. Therefore the first implementation target should be the NSE Integrated Filing source for NSE-listed symbols; a separate BSE-only issuer crawler is not required for current scanner coverage. BSE remains a cross-check/fallback only where its public filing link is verifiably accessible. Do not expand to BSE-only securities without explicit scope approval.
- This improves source-path confidence but does not resolve the NSE listing endpoint's runtime/session dependency. No production website resolver/crawler is implemented yet; source availability must remain false until listing discovery, exact issuer/ISIN validation, iXBRL parsing, and bounded same-origin event extraction pass end-to-end tests.
- References: SEBI Corporate Filings directory; NSE archive iXBRL Governance filing for BSE Limited; BSE circular on Integrated Filing - Governance requirements. No production code or scanner behavior changed.


### BSE Governance source — public automation feasibility check (2026-12-26)
- SEBI's official Corporate Filings directory explicitly links Corporate Governance filings to BSE's `Corpgovernane.aspx` page as well as NSE's Integrated Filing - Governance page. This confirms BSE as an authoritative human-facing filing surface, not a machine API contract.
- BSE's official Self Data Feed portal advertises Corporate Data (financials, disclosures, corporate announcements and actions) as an API product. Access flow requires registration/KYC, data-plan selection, pricing/agreements and payment; the portal advertises only selected limited free trials. This is a licensed/contracted feed path, not evidence of a free anonymous Governance endpoint.
- BSE's official 13-Jan-2025 notice confirms Integrated Filing - Governance is submitted in XBRL through the BSE Listing Centre; from the quarter ended March 2025, only the Integrated Filing - Governance XBRL submission is required within 30 days. This establishes the filing format/process but does not expose a public discovery API.
- The official BSE Governance page could not be directly inspected through the current research runtime. Independent community endpoint notes exist for other BSE filing categories, but no verified Governance-listing endpoint/response contract was found. Do not repurpose a financial-results or announcement endpoint as a Governance endpoint.
- Decision: BSE does not currently resolve the unattended Website-source discovery problem without a verified public Governance listing contract or a licensed BSE data-feed agreement. Do not implement guessed BSE endpoints, scrape undocumented page internals, or silently add a paid-feed dependency. Keep BSE as a possible future licensed fallback; keep Website source unavailable until an authorized, stable discovery route is verified end-to-end.
- No production code, event windows, news coverage/deduplication, scanner rules, or Fundamental Module 26 behavior changed. No cookies or credentials are requested or stored.
- References inspected: SEBI Corporate Filings directory; BSE Self Data Feed portal; BSE Integrated Filing - Governance notice 20250113-56.


### NSE Governance CSV control — public-page verification (2026-12-26)
- Re-opened the official NSE Integrated Filing - Governance page with the Governance view selected. The rendered public page exposes Company/Symbol search, Quarter Ending filter, date presets, pagination, Refresh, and a visible CSV Download control. The page's search-indexed rendering currently shows 5,882 filing records across 295 pages, including recent 2026 filing/revision examples; this is useful evidence that the official UI has a broad listing and CSV export affordance.
- The browser-readable page source exposes the CSV control only as an image/icon link. Following that link in the research runtime resolves to the static `/assets/images/icon-xls.svg` asset, not the CSV payload. The actual CSV request URL, query parameters, response format, authentication requirements, and runtime stability therefore remain unverified.
- Important distinction: search-engine indexed rows and the visible CSV button do NOT establish that the CSV endpoint can be called safely and reliably from the app server. Do not hardcode an assumed download route or infer API parameters from the icon link.
- Safe next verification path: use a real browser session against the official page and inspect the CSV button's network request (without copying/storing browser cookies); if the resulting request is a stable public download with a documented or repeatably verified contract, test it independently with symbol filtering, pagination, revisions, and issuer identity before implementation. If it depends on session/Akamai tokens, reject unattended server-side use and keep Website source unavailable.
- No production code changed. Website source remains NOT IMPLEMENTED / NOT VERIFIED. Existing News Desk windows, exchange calendar, provider coverage/deduplication, scanner rules, and Fundamental Module 26 remain unchanged.
- Official references: NSE Integrated Filing - Governance page; NSE FAQs confirming the single-filing dissemination process. The official page is human-facing and does not publish an API contract in its accessible page text.


## Catalyst / News Desk and Upcoming Events — PR #193 closure (2026-12-27)
- Scope completed in PR #193: separate Company News and Past Announcements seven-day IST windows; Bulk/Block Deals thirty-day window; shared read-only Upcoming Events calendar across News Desk and Stock Deep View; NSE/BSE official-source provenance, explicit future dates only, cross-exchange event reconciliation, safe source URLs, stale-data preservation, and response status signaling.
- Consolidated implementation and regression tests are in PR #193, merged by squash to `main` at `504c6691804d6b11b98546df89604e6e51efa4ed` (PR head `f9d7673e73e437ee0bed4f1d638e3b272925e9bf`). PR exact-head CI run `51979953152` completed SUCCESS; verify and Module 12 frozen replay both passed. Focused EMA21/RSI14 and Dashboard Refresh Integrity audits also passed.
- Post-merge CI run `51982156672` on merge commit `504c6691804d6b11b98546df89604e6e51efa4ed` completed SUCCESS; verify and Module 12 frozen replay both passed.
- Current `main` advanced one additional commit to `9c1b1530ece6275f76bd1d71ee8086c3a56e17ea` via automated official NSE security-master refresh. Compare confirms this follow-up changes only `data/inputs/nse_security_master.json`; scheduled refresh workflow run `52011146988` completed SUCCESS. The Catalyst source files are unchanged by this data refresh.
- Official Company Website discovery remains NOT IMPLEMENTED / NOT VERIFIED. NSE Governance page exposes a human-facing CSV control, but the actual CSV request contract remains unverified; do not call undocumented/session-dependent endpoints or store cookies. BSE Governance discovery also lacks a verified free public machine contract; paid data-feed dependency is not approved. Keep `companyWebsiteSourceAvailable=false`; do not infer company domains or fabricate links. Continue only if a stable, authorized public source contract is verified.
- No scanner rules, T1/T2/T3, Delivery A/B, scoring, liquidity, risk, entry/exit, portfolio, paper-trading, existing news-provider coverage/deduplication semantics, or Fundamental Module 26 behavior changed. Fundamental Module 26 remains deferred until all other audit modules are complete.
- Status: PR #193 MERGED; exact-head PR CI PASS; post-merge CI PASS; current main SHA verified. Google AI Studio sync is now safe to perform manually from the latest `main` commit `9c1b1530ece6275f76bd1d71ee8086c3a56e17ea`.


## Catalyst News Grouping Panel — top Search placement correction (2026-12-27)
- User reported that no visible change appeared after the prior AI Studio sync. Code inspection confirmed the grouping panel was mounted at the very bottom of Catalyst Desk, after the feed pagination, Upcoming Announcements, and company-news search; its trigger was collapsed by default. This did not match the approved placement beside the top Catalyst Desk search/filter control.
- Repositioned the News Groups trigger into the same top toolbar row as the existing loaded-feed search field. The group list now opens as a bounded, scrollable overlay anchored to that trigger, rather than taking space at the bottom of the page.
- Preserved the three grouping dimensions (Company, IST Date, News Type), existing /api/catalysts/feed group queries and pagination, all-sentiment/all-scanner-status inclusion, company-name → existing Stock Deep View callback, individual headline detail modal, and safe original-source links.
- Read-only audit reconfirmed the server builds group summaries from the complete PIT-valid, deduped mixed window and supports exact symbol/date/newsType filters; API route passes those filters through. No provider coverage, deduplication semantics, event windows, scanner rules, trading formulas, or Fundamental Module 26 behavior changed.
- No existing component-level tests were found for this panel. Exact-head CI must verify typecheck, lint, unit/regression tests, build, and production runner before merge. Manual mobile UI confirmation remains pending after merge/sync.
- Follow-up hardening: restored close/toggle cleanup so closing the overlay increments the request token, invalidates pending group fetches, and clears transient group/detail/loading state. This prevents late responses from repopulating a closed panel.
- Status: UI placement and close-race hardening committed on branch fix/catalyst-news-groups-top-search (latest commit `ccfa894d2623a9c3eed089da399c59e3648fbe50`); rerun exact-head CI required. Do not ask for AI Studio resync until merge and main verification are complete.

## Catalyst Desk — single top company search integration (2026-12-27)

- Follow-up audit after PR #194 confirmed the top Catalyst Desk search was still a client-only filter over the currently loaded feed rows (\`matchesCatalystDeskSearch\`); it did not search the NSE company universe or trigger the per-stock news fetch.
- The existing \`CatalystDeskCompanyNewsSearch\` already uses the shared \`StockSymbolSearchInput\` NSE autocomplete and the same \`GET /api/stock/:symbol/news\` endpoint used by Stock Deep View, but it was mounted at the bottom of the page. This left two Search inputs in the same screen and put the actual company-news search away from the top toolbar.
- Confirmed the existing \`/api/catalysts/feed\` route and \`buildCatalystsDeskFeed\` already support exact symbol/date/newsType filters and offset pagination. The main feed already exposes a Load More control; server regression coverage verifies all 405 rows are reachable across consecutive pages and that company/date/news-type filters retain their matches. No new server pagination mechanism is required for this UI correction.
- Consolidated UI direction per user's explicit instruction: one company Search only, positioned at the top beside News Groups. Typing uses the NSE company/symbol autocomplete; selecting a suggestion fetches that company's existing per-stock news; the result list retains all returned items in the existing seven-IST-date window without sentiment/score filtering. The old loaded-row Search is removed. The global Catalyst Desk feed and its existing type filters/Load More remain available when no company is selected; they are hidden while a company-specific result is selected to avoid mixing unrelated rows.
- The News Groups panel remains in the top toolbar and preserves Company/IST Date/News Type grouping, full-feed group counts, all-sentiment inclusion, safe source links, and the existing company-name -> Stock Deep View callback. The selected company name in the company-news result now also invokes the same unchanged Stock Deep View callback.
- No changes to provider coverage, fetch/cache reliability, source classification, news deduplication, seven-day/30-day windows, scanner tags/rules, T1/T2/T3, Delivery A/B, trading formulas, risk/SL, portfolio limits, paper trading, Apps Script, Google AI Studio publishing, or Fundamental Module 26.
- Component-level UI test infrastructure is not present in the repository. Existing server regression tests cover feed pagination and grouping/filter behavior; exact-head CI must still verify TypeScript, lint, all unit/regression tests, build, and production runner. Manual Android/mobile confirmation remains pending after merge and Google AI Studio sync.
- Status: UI wiring committed on \`fix/catalyst-single-top-company-search\`; exact-head CI and consolidated PR review are pending. Do not ask for AI Studio resync until merge and main verification are complete.

## Catalyst Desk — deterministic sorting and pagination audit (2026-12-27)

- Completed a logical-module review of the Catalyst Desk grouping summary, server feed comparator, and offset-pagination regression coverage.
- Verified Company groups are ranked by item count, then latest publication timestamp, then symbol; IST Date groups are newest-first; News Type groups use the fixed order Bulk Deal, Block Deal, Announcement, Other News.
- Verified the main feed orders by IST date descending, publication instant descending, category priority, and symbol. Group summaries and filtered group items retain the existing server-side aggregation and filter semantics.
- Found one deterministic-order gap: same-symbol items with the same publication instant and catalyst type could retain source insertion order. Added explicit headline and item-ID tie-breakers.
- Expanded regression tests to assert all 405 feed rows remain in deterministic order across three consecutive pagination pages, without duplicate IDs, and added a same-symbol/same-time headline-order test.
- Exact-head PR #197 commit `1a67a364772ffe91ed7392e12331bd147d232c33`: Full Verify PASS (typecheck, lint, unit/regression tests, build, production runner); Independent Build PASS; Focused Tests PASS; Module 12 Frozen Replay and evidence upload PASS.
- PR #196 post-merge CI on `main` commit `34ae9b11ba0467b3aa3aaff920e64000ba5837b2` also completed SUCCESS (Verify and Module 12 Frozen Replay).
- No provider/source coverage, deduplication semantics, sentiment inclusion, 7-day/30-day windows, scanner rules, trading formulas, portfolio limits, or Fundamental Module 26 behavior changed.
- Manual Android/mobile UI confirmation remains pending after the user syncs the merged main branch to Google AI Studio. No Google AI Studio sync or publish is claimed.
- Status: PR #197 exact-head CI PASS; merge and post-merge verification tracked separately.
## Catalyst Desk — sorting audit merge verification (2026-12-27)

- PR #197 merged successfully into `main` as squash commit `c944372decd400a9b61fde3b0f9a22908f375964`.
- PR #197 exact-head CI completed successfully: full Verify, Independent Build, Focused Tests, Module 12 Frozen Replay, and replay evidence upload.
- Confirmed PR is closed/merged and the merged Catalyst sorting audit entry is present on `main`.
- A separate `push`-event workflow run was not returned for the merge commit at verification time; do not describe post-merge CI as completed. Exact-head PR CI is green.
- Manual Android/mobile confirmation and Google AI Studio sync/publish remain pending with the user.
- Catalyst Desk sorting audit status: code/test work merged; manual UI confirmation pending. Next audit after user UI confirmation: AI Brain Brief. Fundamental Module 26 remains deferred until all other modules are complete.


## Catalyst Desk — company news coverage and refresh audit (2026-12-27)

- Audited the per-company news fetch path (`/api/stock/:symbol/news`), provider matching (India News Tools, BSE, shared financial RSS, Google News RSS), date validation, same-day cache behavior, seven-IST-date UI window, Catalyst Desk cache ingestion, 30-day bulk/block deal ingestion, grouping, sorting, and manual refresh wiring.
- Confirmed a company-name normalization defect for **Divi's Laboratories (NSE: DIVISLAB)**: the matcher converted the apostrophe into a word separator, producing a name phrase that did not match headlines written as “Divi's Laboratories” or “Divis Laboratories”. The symbol is normally absent from publisher headlines, so valid RSS/Google/India-news items could be silently rejected and the UI could report zero matching news despite source headlines existing.
- Fixed entity normalization by removing apostrophes before tokenization and matching normalized headline/company text. Added regression tests for both “Divi's Laboratories” and “Divis Laboratories” title spellings. Bumped stock-news coverage cache version from 3 to 4 so same-day empty caches created by the old matcher are fetched again after deployment.
- Confirmed the Catalyst Desk feed already retains all sentiments and has no scanner/technical exclusion; news/announcements use the 7-IST-date window and bulk/block deals use the 30-day window. Main-feed ordering and grouping sort rules were verified; PR #197 already merged the deterministic same-time tie-breakers. Existing `deduplicateNewsItems` also sorts its final deduplicated company-news timeline newest-first.
- Found a refresh-path defect: the Catalyst Desk Refresh button previously re-requested `/api/catalysts/feed` without refreshing the local NSE bulk/block deal archive. The feed builder only reads `bulk_block_deals_30d.json`; the archive was refreshed on server startup, explicit `/api/catalysts/sync`, direct deals API refresh, and EOD reload. Manual Catalyst Desk refresh now passes `refresh=1`, and the feed route forces the existing NSE deal sync before rebuilding the response. The existing 60-second safety cooldown in the deal sync remains intact.
- External cross-check: MarketsMojo's DIVISLAB First Bell page lists a Block Deal dated 24-Dec-2026 (Valiant Capital Master Fund L P, 68,025 shares at ₹12,888). This is deal data, not a media-news headline; it belongs in Catalyst Desk's Block Deal group/company feed, not the separate per-company media-news-only fetch. A regression test now verifies that a DIVISLAB 24-Dec block deal appears in the 30-day company/date/type groups when present in the archive.
- No scanner rules, T1/T2/T3, Delivery A/B, liquidity filters, scores, entry/exit, risk/SL, portfolio limits, paper trading, news sentiment gates, provider coverage, deduplication semantics, 7-day/30-day windows, or Fundamental Module 26 implementation changed.
- AI Brain Brief remains paused; PR #198 is untouched and unmerged. No Google AI Studio sync or publish is claimed.
- Status: consolidated fix branch created; exact-head full CI and production verification pending. Do not merge until all required checks pass.

- First focused typecheck identified one test-only optional-field typing issue (`providerStatuses` is optional in the response contract). Updated the new assertion to use optional chaining; rerun exact-head CI on the amended commit.


## Catalyst News Desk audit continuation — 2026-12-27 (PR #201)

- Status: consolidated remediation submitted in PR #201; exact-head CI and post-merge verification pending.
- Scope audited: Catalyst Desk feed construction, company/date/news-type grouping, trending summary, per-stock news cache consumption, manual refresh route, market announcement cache, 30-day bulk/block deal archive, source verification, negation-aware sentiment mapping, Catalyst News filing summary, BSE pagination, Google RSS fallback, and upcoming-event/sidecar integration boundaries.
- Confirmed defects addressed in PR #201:
  - Curated `RSS_NEWS` cache rows were classified as exchange Announcements instead of Other News.
  - Catalyst Desk keyword sentiment could override the existing negation-aware stock-news classification (e.g. negated risk language).
  - Bullish/Bearish News and News Spike counts mixed Bulk/Block Deal rows with news; category previews could show unrelated headlines; ranking source count included items outside its seven-date window.
  - Deal-only trending rows could lack company names; BSE-only symbols could attempt to open an unmapped NSE Stock Deep View.
  - Feed snapshot reads did not fall back to the last-known-good `.bak` file after corrupt primary JSON.
  - Catalyst feed manual refresh bypassed the admin refresh guard and refreshed only the deal archive, not the active-shortlist exchange/RSS announcement snapshot.
  - Trending UI did not disclose actual cached-company counts and shortlist-only exchange/RSS coverage.
  - Catalyst News displayed a hard-coded stale timestamp, hid source failures behind an empty-filings state, cached summaries without complete BSE/NSE source coverage, accepted non-three-bullet AI output, and could accept an old-symbol request response after a symbol change.
  - Catalyst profile cache logic could mark Google/NSE/BSE fetches complete when providers returned empty fallbacks or BSE reported PARTIAL/FAILED; prior cached news could be discarded. The coverage version was bumped to invalidate old false-complete entries.
  - BSE pagination could hit the 50-page cap while still reporting success; five syndicated copies of one RSS event could suppress the targeted Google News fallback.
- Regression tests added/updated for news-versus-deal separation, RSS grouping and negation, backup recovery, refresh route authentication and source refresh, provider outage preservation, exact three-bullet validation, BSE pagination cap, and syndicated RSS fallback.
- Coverage limitation remains explicit: per-stock media news is cache-on-search; exchange/RSS cache is active-shortlist scoped; deal archive is broader. The Trending panel now displays cached-company counts and warns that this is not a full NSE-universe news scan. Do not claim complete NSE-wide media coverage.
- Protected behavior unchanged: scanner selection rules, T1/T2/T3, Delivery A/B, liquidity filters, technical indicators, scoring, entries/exits, risk/stop-loss, portfolio limits, paper trading, and Fundamental Module 26.
- Work order: finish PR #201 and verify merge first; then audit AI Brain Brief. PR #198 remains untouched until Catalyst is complete. Fundamentals remain deferred until the very end.


- CI follow-up: the first full verify run executed 1,024 tests and reported 1 failure / 1,022 passes / 1 skipped. The failing assertion was an outdated expectation that an institutional BUY deal should appear under `BULLISH_NEWS`. The production classifier correctly keeps institutional BUY under the dedicated `FII_DII_BUY` deal category; the company-news sentiment filter excludes both BULK_DEAL and BLOCK_DEAL rows. Updated the regression test to assert this separation and retain the institutional-deal classification. New head commit: `68d8bf53fb65d4a43584b5dece600df1279e4590`. Focused dashboard refresh/build checks are queued/running; full exact-head verify must still be rerun and pass before merge.


## News Sorting / News Trending scope continuation — 2026-12-27

- Active user scope lock: continue ONLY Catalyst News Sorting / News Grouping and News Trending. Do not begin AI Brain Brief, Catalyst filing-summary/AI-summary work, Fundamentals, Scanner, Dashboard, Paper Trading, or other modules.
- Additional confirmed UI defect: the grouped-news item list and its detail dialog could call the NSE Stock Deep View callback for a BSE-only `BSE:` symbol, despite the company-group and Trending panels already guarding this case.
- Remediation committed on the Catalyst audit branch: grouped-news item symbol action is disabled for BSE-only symbols; the detail dialog replaces the Deep View action with an unavailable explanation while retaining the original source link.
- Regression assertion added to `server/catalystsDeskFeed.test.ts` for both list and detail guards.
- Exact branch head after this fix: `2ca84603ad3f0c6b5c0487dd5144687ce6db88be`.
- Verification: exact-head GitHub verify workflow was queued/in progress at the time of this note. Do not merge or claim closure until exact-head verify passes and the out-of-scope Catalyst News filing/AI-summary changes in PR #201 are excluded from the final merge set.


- Scope cleanup: removed the out-of-scope Catalyst News filing-summary / AI-summary work from this PR by restoring `CatalystNewsCard.tsx`, `catalystNewsService.ts`, its tests, and their response types to the `main` versions. PR #201 now contains only Catalyst Desk Sorting/Grouping, Trending, and the source/cache reliability directly required to keep those feed rankings trustworthy.
- PR #201 title/description updated to the strict News Sorting + News Trending scope. It remains open and unmerged pending exact-head CI and final review.


## Catalyst News Sorting / News Trending — merge confirmation (2026-12-27)

- PR #201 merged successfully by squash: `5a108c2d9de28040bb3d79836787fe6c2ffee767`.
- Confirmed GitHub PR state is closed/merged and `main` points to the same merge commit.
- Exact-head PR CI on `ea1bd05448e560e01b9b75aab3b6becdac822758` passed: verify (typecheck, lint, unit/regression tests, build, production runner check) and frozen replay.
- Post-merge main verification on merge commit `5a108c2d9de28040bb3d79836787fe6c2ffee767` was triggered and is still running; do not mark the audit fully closed until both post-merge jobs complete successfully.
- Scope remains strictly Catalyst News Sorting/Grouping and News Trending plus supporting feed/cache reliability. No AI Brain Brief, filing AI-summary, Fundamentals, Scanner, Dashboard, Paper Trading, or Deep View work was included.


## Catalyst News Sorting / News Trending — post-merge CI closure (2026-12-27)

- Re-polled post-merge Full CI run `52115285307` on PR #201 squash merge commit `5a108c2d9de28040bb3d79836787fe6c2ffee767`: both `verify` and `module12-frozen-replay` completed SUCCESS. Verify steps included official NSE snapshot validation, typecheck, lint, unit/regression tests, application build, and production server runner verification.
- Re-polled the subsequent main-head CI run `52115353950` on the audit-ledger update commit `eb5225e05d083f5c4e0457e8a53e7f1968d61708`: both `verify` and `module12-frozen-replay` completed SUCCESS; all verify steps above completed SUCCESS.
- This closes the GitHub code/CI verification gate for Catalyst News Sorting, Company/Date/News Type Grouping, News Trending, and supporting feed/cache reliability.
- Manual Android/mobile UI confirmation in the user's Google AI Studio app is still NOT verified by this CI evidence. Google AI Studio sync/publish is not claimed; user must pull/sync the verified main branch and publish there before live UI confirmation.
- Strict scope preserved: no AI Brain Brief, Fundamentals, Scanner rules, Dashboard, Paper Trading, or unrelated Deep View work.

Status: PR #201 MERGED; POST-MERGE MERGE-COMMIT CI PASS; CURRENT MAIN-HEAD CI PASS; Catalyst News Sorting / Grouping / Trending GitHub audit CLOSED. Google AI Studio sync/publish and manual UI confirmation remain USER-SIDE / NOT VERIFIED.




## Catalyst Stock Sorting / Stock Trending — consolidated remediation working set (2026-12-27)

- Scope: Catalyst Gate stock sorting and Catalyst Trending ranking only, plus cached-news freshness and fetch concurrency required for reliable rankings. AI Brain Brief remains next after this module closes; Fundamental Module 26 remains deferred until the end.
- Working changes prepared (not yet committed or CI-verified):
  - Exclude `CACHED_STALE` news from Trending ranking while retaining every source row in the visible feed.
  - Count one representative per same-symbol, two-calendar-day connected story cluster; union-find preserves transitive A~B~C story identity. Deal rows remain separately counted.
  - Representative selection prefers source verification, then freshness, publication recency, detail richness, and stable ID.
  - Remove the 48-character headline-prefix shortcut; exact normalized equality and token similarity remain.
  - Use each cached news item's `fetchedAtUtc` for freshness, falling back to the containing cache entry timestamp.
  - Require at least two independent fresh news items today and at least two in the prior six calendar days before displaying a News Spike; keep the existing calendar-day window.
  - Give Force Refresh its own in-flight map and generation guard, so it bypasses an ordinary in-flight request, coalesces concurrent forced requests, and prevents an older request from overwriting the refreshed cache.
  - Add Catalyst Gate offset pagination in 100-row pages with append behavior; filter/sort/reload requests restart at offset zero. Add a final symbol tie-break after the existing sort keys.
- Regression coverage prepared for transitive story clusters, stale ranking exclusion, item-level cache freshness, long shared-prefix false positives, forced-refresh precedence, stable sorting, and backend page boundaries.
- No scanner selection rules, scoring, setup buckets, risk, entries/exits, T1/T2/T3, Delivery A/B, liquidity, portfolio, or Fundamental behavior is changed.
- Status: consolidated remediation is committed in PR #202 (`6a0a9a8d693c2dfdb32c89e5dcc290102f15edcc`). Initial exact-head CI found one compatibility failure in the trending story-cluster sort when legacy test rows omit `id` (1,025 passed, 1 failed, 1 skipped). Guarded the optional ID comparison in follow-up commit `f573fa7d498fb8a8a57bf12715d55cbb8c2f9d53`; rerun exact-head CI is pending. PR remains unmerged. Calendar-day previous-six semantics and the known cache/shortlist media coverage limitation remain unchanged.



## Catalyst Stock Sorting / Stock Trending — merge and verification closure (2026-12-27)

- PR #202 merged successfully into `main` with merge commit `bf57e2aea9f39ef1ed53ddbb583ec90bab8cb3b7`; GitHub confirms the PR is closed and merged.
- Exact-head PR CI on `f59ec776ec9b697ccfeefbabf20c4d62a2496862` completed SUCCESS: full Verify (official NSE snapshot validation, Typecheck, Lint, unit/regression tests, application Build, production server runner check), Module 12 Frozen Replay and evidence upload, Independent Build, and Focused Tests.
- The first exact-head CI failure on the earlier commit was caused by a legacy test fixture without an optional item ID; the comparator was guarded in `f573fa7d498fb8a8a57bf12715d55cbb8c2f9d53`, and the final exact-head CI passed.
- Post-merge main CI run `52132157901` on merge commit `bf57e2aea9f39ef1ed53ddbb583ec90bab8cb3b7` was queued at the time of this ledger update; do not call post-merge CI complete until it finishes successfully.
- The earlier working-set status above is superseded by this closure record. Calendar-day previous-six semantics and the known cache/shortlist media coverage limitation remain unchanged.
- No scanner selection rules, scoring, setup buckets, risk, entries/exits, T1/T2/T3, Delivery A/B, liquidity, portfolio limits, paper trading, or Fundamental Module 26 behavior changed.
- Google AI Studio sync/publish and manual mobile UI confirmation have not been performed or verified.

Status: PR #202 MERGED; EXACT-HEAD PR CI PASS; POST-MERGE MAIN CI PENDING. Catalyst Stock Sorting / Stock Trending code remediation is merged; verify the post-merge main workflow before declaring GitHub CI closure.


## Catalyst Stock Sorting / Stock Trending — final post-merge CI closure (2026-12-27)

- Re-polled post-merge CI run `52132157901` on merge commit `bf57e2aea9f39ef1ed53ddbb583ec90bab8cb3b7`: both `verify` and `module12-frozen-replay` completed SUCCESS. Verify completed official NSE security-master validation, Typecheck, Lint, unit/regression tests, application build, and production server runner check; Frozen Replay completed successfully.
- Re-polled main-head CI run `52132197534` on audit-ledger commit `8841f809657c2b28ca061d987a7ce031b8f04aca`: both `verify` and `module12-frozen-replay` completed SUCCESS.
- This closes GitHub post-merge verification for Catalyst Stock Sorting / Stock Trending. PR #202 is merged; exact-head PR CI and both post-merge main CI runs passed.
- Known scope limitations remain: previous-six window is six calendar days; per-stock media news is cache-on-search and exchange/RSS coverage remains active-shortlist scoped, not a full NSE-universe media scan. These semantics/coverage were not changed.
- Protected scanner selection rules, scoring, setup buckets, risk, entries/exits, T1/T2/T3, Delivery A/B, liquidity, portfolio limits, paper trading, and Fundamental Module 26 remain unchanged.
- Google AI Studio sync/publish and manual Android UI confirmation remain NOT VERIFIED; GitHub CI does not establish the published app's UI state.

Status: PR #202 MERGED; EXACT-HEAD PR CI PASS; POST-MERGE MERGE-COMMIT CI PASS; MAIN-HEAD LEDGER CI PASS. Catalyst Stock Sorting / Stock Trending GitHub audit CLOSED. Next audit module: AI Brain Brief. Fundamental Module 26 remains deferred until all other modules are complete.

## AI Brain Brief — deep audit and remediation (2026-12-27)

- Audited the Brain coordinator, five department snapshots, Observation DNA shadow funnel, diagnostics call path, Brain Departments UI, per-stock Brain Memory badge, broker-report As-Of flow, and scheduled Brain Watch workflow.
- Confirmed the six-hour workflow was a no-op on an already-processed session: the coordinator's fast idempotency check returned before loading inputs, and the workflow only read cached announcements/sector snapshots rather than refreshing them. Added a dedicated `refreshRiskWatch` path that refreshes live sector and NSE/BSE/RSS announcement feeds, re-runs only the sector-risk desk for the same session, preserves other desk idempotency/session counts, and suppresses six-hour Telegram sends.
- Follow-up PIT audit found that using the last EOD session date for the six-hour risk refresh would still hide weekend/after-session announcements. Added a separate current-IST `riskWatchAsOfDate` for risk alerts while preserving the original EOD `sessionDate` for all trading-history and desk session accounting.
- Confirmed Observation DNA's Stage-1 shadow funnel assumed Nifty 500 membership when the input was missing and treated missing RVOL/delivery as passing. It also defaulted an unknown AVWAP/EMA state to ABOVE. Changed membership to explicit true only, made missing AVWAP state UNAVAILABLE, and made RVOL/delivery/AVWAP evidence fail closed. Coordinator now supplies PIT-resolved Nifty 500/F&O membership.
- Confirmed `telegramDigestSent` could remain true from a prior session after the current session's send failed. It now reflects only the latest processed session's matching successful digest date.
- Confirmed Brain Departments allowed manual sync while the initial cached GET was still loading, permitting a late stale GET response to overwrite the newer sync result. Sync is disabled until initial load completes.
- Confirmed Broker Report As-Of fallback was hardcoded to `2026-12-21`; removed the stale date so the server uses the latest available NSE session when no explicit date is supplied.
- Brain Watch still used `oven-sh/setup-bun@v1` with `latest` despite the repository's pinned, checksum-verified Bun 1.5.0 setup fix. Aligned Brain Watch to the pinned official archive and checksum.
- Added regression coverage for missing Observation DNA evidence, Telegram per-session status, and same-session risk-feed refresh without double-counting department sessions.
- No scanner selection rules, T1/T2/T3 gates, Delivery A/B rules, scoring, entry/exit, risk/SL, portfolio limits, paper trading, or Fundamental Module 26 implementation changed.
- Status: remediation committed on branch `audit/ai-brain-brief-remediation`; typecheck, lint, focused CI, complete regression suite, build, and exact-head CI pending on the updated head. Fundamental Module 26 remains deferred until every other module is complete.



## AI Brain Brief — independent deep-audit supplement (2026-12-27)

The earlier AI Brain audit entry above records the first remediation pass. A second end-to-end review of the candidate branch and its dependencies found additional residual defects. This is an audit-ledger update only; no production code was changed in this supplement. Do not merge PR #198 until the findings below are consolidated and retested.

### Confirmed data-integrity / PIT findings
- Observation DNA coordinator uses `row.rvol` and `row.delivPer` from the logbook's PIT trigger/detection index while setting `asOfDate` and OHLC bars to the latest EOD session. For older observations, current price structure is therefore combined with older RVOL/delivery evidence in Observation DNA and Shortlist Debate.
- The coordinator treats any same-symbol bulk/block row with a missing date or any date <= session date as `hasBulk`; it does not require `verificationStatus === VERIFIED` or a BUY/SELL side. The checked-in 30D cache contains 19 `UNVERIFIED` BSE records, including symbol-mapped rows; these can suppress the `UNVERIFIED_SPIKE` no-trade flag despite not being verified evidence.
- The coordinator maps Nifty 500 membership using `displayLabel === '[N500-CASH]'` and ignores `membership.pitStatus`. The canonical resolver returns `universeTag: 'NIFTY_500'` for both cash and F&O constituents, while F&O members receive display label `[F&O]`; the current mapping excludes those Nifty 500 F&O members and can still accept membership marked `PIT_UNVERIFIED`.
- Observation DNA's coordinator does not supply actual AVWAP/anchored-VWAP evidence. The fallback derives the displayed AVWAP state from EMA44 relation, so an EMA44-above condition can be represented as AVWAP ABOVE and satisfy the AVWAP gate without AVWAP evidence. The current public Brain Brief contains AVWAP ABOVE wording; this is a proxy, not independently verified AVWAP.
- Observation DNA computes the last-20-bar median turnover from however many eligible bars exist; it does not require a full 20-session sample before passing the liquidity gate.
- Sector Watch treats a missing/unavailable announcement snapshot as zero risk alerts and records that zero in rolling history. It does not expose announcement feed availability/freshness in its snapshot.
- Sector Watch counts every negative/RISK_ALERT announcement without separating unverified RSS from verified exchange filings; the finding text calls all counted items filing(s), and the displayed source falls back to FILING when exchange is absent.
- A fulfilled live-sector response with `available: false` replaces the cached live-sector snapshot in the Brain input loader; the fallback path only retains cache when the request rejects, not when the service returns an unavailable payload.
- Macro FII/DII cache exposes a `fetchedAt` timestamp, but Brain input loading/Institutional Desk does not validate or surface its age. An old successful FII/DII snapshot can be presented without a stale marker.
- Bulk/block deal input is a 30-day set (`getAllBulkBlockDeals30D({ days: 30 })`) but Institutional Desk provenance, anomaly text, and per-stock Brain Memory label describe it as T-1. The 30D aggregate is not a T-1-only flow measure; counts also include unverified rows while signed buy/sell totals exclude rows whose side is UNVERIFIED.

### Confirmed Strategy Discovery methodology findings
- EMA44 Pullback compares a later `entryTriggerPrice` with `row.ema44`, which the Radar Logbook snapshots at `detectIdx`; it does not recompute EMA44 at the entry-trigger date.
- EMA44 Pullback's rule summary specifies 5D delivery discipline, but historical rows without same-session footprint data fall back to the single-day `row.delivPer` value.
- `computeOhlcRangeRatio10to40` accepts as few as 30 eligible bars and then uses those 30 as the denominator window, despite reporting a 10D/40D ratio. It should require a 40-session window (while separately allowing a documented minimum number of valid OHLC ranges inside it).
- Historical sector qualification uses the stored `inTop3Sector` tag, while current-session qualification uses a calculated top quartile. These are not equivalent when the sector universe has more than 12 entries.
- Hypothesis status `CANDIDATE_READY` is set from only five resolved samples and win rate >=55%; the status ignores calculated profit factor and average return, so a negative-expectancy sample can be marked ready.
- The `LOW_BETA_DEFENSIVE_ROTATION` label does not calculate beta; the implemented test is defensive-sector rotation, not a low-beta test. Treat as a naming/claim mismatch unless a beta measure is added.

### Confirmed persistence, UI, and synthesis findings
- Department desk readers and `loadCachedBrainBrief` parse only the primary JSON file and do not recover from the `.bak` files created by atomic persistence. A corrupt primary therefore falls back to empty/unavailable state despite a potentially valid backup.
- Brain Departments UI does not render `lastUpdatedUtc` or the per-session `telegramDigestSent` boolean; it shows only the last Telegram date. The per-stock Brain Memory badge also labels its 30D bulk/block summary as T-1.
- Gemini synthesis accepts any non-empty `output_text` as `GEMINI_AI`; the “never fabricate” prompt instruction is not backed by output validation against the compact source summary.
- The currently checked-in Brain Brief snapshot reports `hasGeminiKey: false` and `DETERMINISTIC_FALLBACK`; this reflects the GitHub runner snapshot and does not establish the Google AI Studio runtime key state.
- The current public repository contains tracked `data/research/brain/*.json` files. The repository is public and the scheduled workflow has write permission and commits these JSON snapshots to `main`. The published files include stock shortlist/debate details and research signals. Read-only `GET /api/brain/brief` and `GET /api/advisor/memory` routes are also unauthenticated; confirm intended public-read policy before changing access.

### Workflow / integration verification
- The main-branch six-hour cron invokes the ordinary idempotent EOD script, so same-session runs can return before refreshing live announcements/sector risk. PR #198 adds a dedicated risk-only refresh path and suppresses six-hour Telegram sends; this is a valid fix, but the candidate branch must be rebased and retested.
- Latest main Brain Watch run `52110515484` (2026-12-27) was cancelled during `Setup Bun`; dependency installation and Brain execution were skipped. The candidate branch replaces `setup-bun@v1 latest` with a pinned/checksum-verified Bun installation, but no successful scheduled Brain Watch execution has yet been verified.
- Current PR #198 head `57ef7559cfcb96152e7a1d94f94f4ebdc49f6b7a` has exact-head CI PASS, but its branch is diverged from current main: 13 commits ahead and 11 behind. Its CI does not verify the current main head or a post-merge runtime.
- Catalyst Stock Sorting / Trending remains closed. No scanner selection rules, T1/T2/T3, Delivery A/B, scoring, entries/exits, risk, portfolio limits, paper trading, or Fundamental Module 26 behavior was changed by this audit. Fundamental Module 26 remains deferred until all other modules are complete.
- Google AI Studio sync/publish and manual app UI verification have not been performed.

Status: AI Brain Brief audit remains OPEN; supplemental findings recorded; no additional production fixes made in this review. Next: consolidate confirmed fixes into the existing AI Brain remediation work, rebase against current main, run exact-head CI, merge only after the public Brain-state persistence decision is resolved, then verify post-merge CI. Fundamental Module 26 remains last.


### Additional confirmed concurrency / idempotency race (2026-12-27)
- `runSilentBrainCoordinator` has no in-process in-flight promise/mutex/lock. The admin `POST /api/brain/run` route and the EOD dispatch caller can invoke it independently; multiple admin requests can also overlap.
- The idempotency guard is read-before-work and the Telegram session marker is only persisted in the final Brain Brief after the sender returns. Two overlapping runs for the same session can both pass the initial check, both send the Telegram digest, and race writing the same desk sidecars / Brain Brief. Existing regression coverage proves sequential repeat calls are idempotent, but has no concurrent-call test.
- This is a confirmed race from control flow, not a claim that a duplicate Telegram delivery was observed in production. Consolidated remediation needs a shared coordinator-level single-flight/lock (and a regression test with a deliberately blocked sender) so concurrent callers share one run and one digest.


### Test-suite audit cross-check (2026-12-27)
- Confirmed the existing coordinator regression test explicitly asserts `bulkDealProvenance` contains `T-1 Close`, while the production input is the 30-day bulk/block-deal aggregate. This test currently protects the incorrect provenance wording instead of detecting it; the consolidated fix must correct the assertion and add a 30D-vs-T-1 distinction test.
- Existing tests cover sequential coordinator idempotency, PIT cutoffs, some VERIFIED deal normalization, announcement count slicing, and strategy outcome metrics. They do not cover concurrent coordinator calls, backup recovery, stale/unavailable source preservation, AVWAP-vs-EMA44 evidence separation, historical detection-vs-trigger EMA recomputation, or unauthenticated GET privacy policy.
- Route inspection confirms `POST /api/brain/run` is behind admin auth, while `GET /api/brain/brief` and `GET /api/advisor/memory` have no route-level admin middleware. Their intended public-read policy remains an explicit user decision; no access policy was changed.


## AI Brain Brief — unique defect register (2026-12-28)

Rule: Every independently actionable confirmed defect has a stable ID. Do not close or omit an ID until its code change, regression test, and verification evidence are recorded. Similar symptoms may share a root cause, but distinct call-sites remain listed. This register is audit-only; it does not authorize production changes.

| ID | File / call-site | Root cause → impact | Required fix | Regression test |
|---|---|---|---|---|
| AB-001 | `server/brainCoordinator.ts` Observation DNA input around `buildRadarLogbook` rows | Detection-index RVOL/delivery are paired with latest-session OHLC/asOfDate → mixed-date evidence in DNA/debate | Supply RVOL/delivery from the same as-of session or mark unavailable | Older detection row with newer OHLC must not pass same-session evidence gate |
| AB-002 | `server/brainCoordinator.ts` bulk `hasBulk` predicate | Missing-date/any-old-date symbol row counts as verified bulk evidence → suppresses unverified-spike veto | Require valid date within intended window, VERIFIED status, and valid BUY/SELL side | Missing date, stale date, UNVERIFIED, and invalid-side rows do not satisfy gate |
| AB-003 | `server/brainCoordinator.ts` membership mapping | Uses `displayLabel === '[N500-CASH]'`, ignores `pitStatus`/canonical `universeTag` → excludes N500 F&O and may admit unverified membership | Use canonical NIFTY_500 membership plus PIT_VALID status; keep F&O classification separate | Cash/F&O N500 valid and PIT_UNVERIFIED fixtures |
| AB-004 | `server/brainDiagnostics.ts` `isN500Cash` | Repeats display-label/broad fallback classification → wrong diagnostic tier/universe label | Use the same canonical PIT-valid membership contract as coordinator | N500 cash/F&O, non-500, and unverified fixtures |
| AB-005 | `server/brainObservationDNA.ts` AVWAP state fallback | EMA44 relation is substituted for actual anchored-VWAP evidence → false AVWAP ABOVE / gate pass | Missing AVWAP source must remain UNAVAILABLE; never proxy EMA44 | EMA44 above with absent AVWAP remains unavailable |
| AB-006 | `server/brainObservationDNA.ts` 20-bar turnover median | Computes median from partial eligible bars → insufficient sample may pass liquidity gate | Require 20 valid sessions or explicit insufficient-evidence status | 1–19 bars fail closed; 20 valid bars can evaluate |
| AB-007 | `server/brainDepartments.ts` Sector Watch announcement snapshot | Null/unavailable feed is converted to zero risk and stored in history → data outage appears as no risk | Persist availability/freshness separately; unknown is not zero | Null/unavailable feed preserves UNKNOWN, not zero |
| AB-008 | `server/brainDepartments.ts` Sector Watch announcement classification | Unverified RSS negative items are counted/described as filings; missing exchange defaults source to FILING → source trust overstated | Separate verified exchange filings from unverified media/RSS and label source accurately | RSS-only and verified exchange fixtures remain distinct |
| AB-009 | `server/brainCoordinator.ts` live-sector loader | Fulfilled `available:false` response replaces cached snapshot → valid cache discarded | Retain usable cache when live response is explicitly unavailable, with stale marker | available:false preserves cache and records fallback freshness |
| AB-010 | `server/brainCoordinator.ts`, `server/openMacroNewsEngine.ts`, Institutional Desk | FII/DII cache timestamp is not validated/surfaced → stale flows may appear current | Carry fetchedAt/as-of age into desk and label stale/unavailable | Old cache is visibly stale and not represented as fresh |
| AB-011 | `server/brainCoordinator.ts`, `server/brainDepartments.ts` Institutional Desk | 30D deal data is described as T-1/EOD verified → incorrect provenance/time window | Label 30D range and verification semantics accurately | 30D provenance test rejects T-1 wording |
| AB-012 | `server/brainDepartments.ts` `computeSignedBulkDealValueCr` call path | Signed buy/sell totals are not gated by VERIFIED status → unverified deals can affect institutional totals | Aggregate only verified, date-valid, valid-side deals; report excluded/unverified counts separately | Unverified BUY/SELL rows excluded from signed totals |
| AB-013 | `server/brainDepartments.ts` bulk deal count | 30D counts include unverified records while totals may exclude unknown side → activity count can imply verified activity | Distinguish total fetched, verified count, and unverified count in data/UI | Mixed verified/unverified 30D fixture shows separate counts |
| AB-014 | `server/brainDepartments.ts` Strategy Discovery EMA44 pullback | Entry trigger price is compared with EMA44 captured at detection index → wrong historical entry rule evaluation | Recompute EMA44 at trigger date from PIT bars | Detection EMA differs from trigger EMA fixture |
| AB-015 | `server/brainDepartments.ts` EMA44 pullback delivery fallback | Missing same-session footprint falls back to one-day delivery despite 5D rule summary → false qualification | Require valid 5-session delivery evidence or mark unavailable | Missing/partial 5D footprint cannot qualify |
| AB-016 | `server/pitAuditHelpers.ts` `computeOhlcRangeRatio10to40` | Accepts 30 eligible bars while naming/reporting 10/40 ratio → wrong denominator/window | Require full 40-session denominator and document valid-range rules | 30/39 bars unavailable; 40 bars calculate expected ratio |
| AB-017 | `server/brainDepartments.ts` historical sector qualification | Historical stored `inTop3Sector` differs from current top-quartile method → incomparable historical/current samples | Apply one consistent PIT sector-ranking definition | Same sector universe yields consistent qualification |
| AB-018 | `server/brainDepartments.ts` hypothesis readiness | Five samples + win rate >=55% can yield CANDIDATE_READY despite negative PF/average return → weak/negative expectancy promoted | Require adequate sample and positive expectancy/PF criteria, documented without changing scanner rules | High win-rate but negative PF/average return remains shadow |
| AB-019 | `server/brainDepartments.ts` LOW_BETA_DEFENSIVE_ROTATION | Label claims low beta but code only detects defensive-sector rotation → misleading hypothesis name | Either calculate beta from PIT returns or rename the hypothesis accurately | High-beta defensive sector fixture cannot be called low-beta |
| AB-020 | `server/brainDepartments.ts` `readDeskJson` | Reads primary JSON only despite atomic `.bak` persistence → corrupt primary hides valid backup | Use safe backup-aware reader with validation and recovery telemetry | Corrupt/missing primary recovers valid backup |
| AB-021 | `server/brainCoordinator.ts` `readRawBrainBrief/loadCachedBrainBrief` | Brain Brief reader does not recover backup → valid prior snapshot appears empty after primary corruption | Use backup-aware validated read and preserve corruption status | Corrupt primary + valid backup loads backup |
| AB-022 | `src/components/BrainDepartmentsPanel.tsx` | UI omits desk `lastUpdatedUtc` and session `telegramDigestSent` → user cannot judge freshness/send state | Display per-desk freshness and session digest status | UI test renders timestamps and sent/not-sent state |
| AB-023 | `src/components/BrainMemoryBadge.tsx` | 30D summary fallback says T-1 → wrong period shown to user | Use explicit 30D/unavailable wording | Missing provenance renders 30D wording, never T-1 |
| AB-024 | `server/brainCoordinator.ts` Gemini synthesis | Any non-empty model output is accepted as GEMINI_AI without factual/source validation → unsupported synthesis may be presented | Validate structure and claims against compact source facts; deterministic fallback on invalid output | Hallucinated/unsupported output rejected |
| AB-025 | `data/research/brain/*.json`, workflow, `GET /api/brain/brief`, `GET /api/brain/pattern-memory` | Public repo tracks Brain research JSON and scheduled workflow commits it; both Brain GET routes are unauthenticated. Pattern Memory additionally returns recent symbol/session/exit dates, outcomes, returns, MAE and entry snapshots → research/strategy history is exposed wherever the API is publicly reachable | **Decision-gated:** user must choose public vs private before changing storage/access; no deletion or access change before approval | After decision, test intended visibility, route auth and workflow permissions |
| AB-026 | `server/brainCoordinator.ts` `runSilentBrainCoordinator` | No shared in-flight lock; read-before-work idempotency and late Telegram marker allow overlapping same-session runs → duplicate Telegram and sidecar races possible | Add coordinator-level single-flight/lock and safe digest idempotency | Two concurrent calls with blocked sender share one run/send |
| AB-027 | `server/brainCoordinator.test.ts` bulk provenance assertion | Test expects incorrect T-1 wording for 30D data → regression test protects defect | Replace expectation with correct 30D provenance and window semantics | Test explicitly distinguishes 30D from T-1 |
| AB-028 | `server/brainObservationDNA.test.ts`, `server/brainDiagnostics.test.ts` | Tests inject AVWAP state / omit membership-PIT edge cases → EMA44 proxy and N500 PIT defects escape | Add source-derived AVWAP and membership PIT tests | Missing AVWAP evidence and PIT_UNVERIFIED cannot pass |
| AB-029 | `server/brainDepartments.test.ts` / Strategy Discovery tests | Tests permit CANDIDATE_READY using sample count/win rate alone → negative expectancy not caught | Add PF and average-return negative/zero cases | Negative expectancy never reaches candidate-ready |
| AB-030 | `.github/workflows/brain-watch.yml` | Latest observed main Brain Watch run cancelled during Bun setup; candidate pins/checksums Bun but successful scheduled execution not yet evidenced → workflow reliability unverified | Verify pinned setup, dependency install, full Brain execution, artifact/commit path | Successful exact-head scheduled/manual workflow run |
| AB-031 | PR #198 / branch `audit/ai-brain-brief-remediation` | Branch diverged from main and latest head lacked exact-head CI at last audit checkpoint → candidate state not merge-verified | Reconcile/rebase only after audit and decision; run CI on exact final SHA | Exact final-head CI and post-merge main CI |
| AB-032 | Google AI Studio runtime / Android UI | No sync/publish or manual runtime/mobile verification performed → deployed behavior remains unverified | After all audits/fixes and CI, user-controlled sync then runtime smoke verification | Record app version, runtime health, and mobile smoke checklist |

### Register reconciliation rules
- Existing narrative findings above map to the IDs in this table; this table is the authoritative checklist for remediation.
- The newly cross-checked announcement availability, announcement source classification, deal provenance, unverified deal totals, backup recovery, and 30D badge wording are explicitly represented by AB-007, AB-008, AB-011, AB-012/013, AB-020/021, and AB-023.
- Test gaps are recorded separately from their production defects; do not mark a production defect fixed merely because a test was added.
- Status at creation: AB-001 through AB-032 OPEN / decision-gated or verification-pending as applicable. No production remediation is claimed by this ledger update.


| AB-033 | `src/components/BrainMemoryBadge.tsx` `buildBrainMemoryLine` | Any item in `sectorWatchDesk.announcementRedFlags` is rendered as `Filing Red Flag`, although the producer includes RSS_NEWS/unverified media items and does not retain verification/source class in this UI contract → users may mistake media sentiment for an official exchange filing | Carry source and verification class into the badge; render distinct labels for verified exchange filing vs unverified news/risk alert | Badge tests cover verified exchange filing, RSS_NEWS, and unknown source labels separately |

#### 2026-12-28 audit cross-check
- Re-read the Coordinator's 30D bulk-deal input, Institutional Desk aggregation/provenance, macro disk-cache timestamp boundary, Sector Watch announcement aggregation, Brain Diagnostics membership gate, Brain Memory Badge, and Brain Watch workflow.
- AB-010 is confirmed at the Coordinator boundary: `loadMacroDashboardDiskCache()` returns `fetchedAt`, but the Brain input object forwards only `fiiDiiDaily`; timestamp/age is discarded before Institutional Desk.
- AB-027 is confirmed: the test explicitly asserts `T-1 Close` for the 30D bulk-deal summary.
- AB-033 is an additional UI call-site: Brain Memory Badge turns every red-flag item into the text `Filing Red Flag`, although Sector Watch can include RSS_NEWS items. This is separately tracked so the UI correction is not lost inside the producer-side AB-008.
- Workflow file has `contents: write` and a serialized workflow concurrency group. This does not solve the separate in-process/admin-vs-EOD coordinator overlap in AB-026; public persistence remains decision-gated under AB-025.
- No production code changed in this pass. The register has since expanded through AB-089; AB-040 is explicitly withdrawn after caller-path verification. The current register contains 88 active confirmed findings plus that one withdrawn ID; status remains OPEN / decision-gated / verification-pending pending consolidated remediation and tests.


| AB-034 | `server/brainDiagnostics.ts` `filterPitOhlcBars` / `evaluateBrainDiagnostics` | When `asOfDate === 'UNAVAILABLE'`, the filter explicitly admits every dated bar; it also accepts malformed non-empty date strings and compares ISO dates lexicographically (e.g. `NOT-A-DATE` admits all ISO bars). Downstream EMA, structure, RSI and trap calculations can consume future observations despite PIT diagnostics | Require a strict valid calendar ISO date before filtering; fail closed for missing, UNAVAILABLE, malformed, or impossible dates; never interpret invalid input as an unbounded/lexicographic cutoff | Future-dated history with UNAVAILABLE or malformed as-of must produce no derived structure/EMA/divergence evidence; valid as-of excludes all later bars |

#### Additional Diagnostics PIT finding — 2026-12-28
- Confirmed by direct call-path inspection: `evaluateBrainDiagnostics()` normalizes a missing date to `UNAVAILABLE`, then calls `filterPitOhlcBars(history, asOfDate)`; that filter's predicate includes all bars when the date is `UNAVAILABLE`. The resulting bars feed EMA44/EMA200, structure, range and RSI-divergence calculations. This is a separate PIT defect from Nifty 500 membership AB-004.
- Added as AB-034. No production code changed. The register has since expanded through AB-089; AB-040 was withdrawn after a full caller-path check.


| AB-035 | `server/aiAdvisorAgent.ts` Brain Diagnostics caller + `server/brainDiagnostics.ts` external metric inputs | Both top-radar and requested-stock callers pass numeric `closePrice`, `ema21`, `ema44`, and RVOL into Diagnostics while setting only the global `latestSessionDate` as the as-of date. Diagnostics consumes `input.closePrice` and `input.ema44` even when no PIT bars survive / as-of is `UNAVAILABLE`; the values carry no independently checked source date. Thus clearing future/unbounded history under AB-034 alone would still allow undated snapshot metrics to create EMA relation/FOMO evidence. This is a confirmed fail-open contract in the caller/consumer, not a claim of an observed production event. | Bind every externally supplied metric to its own validated session date and require it to match the Diagnostics as-of date; when as-of is unavailable, mark close/EMA/RVOL-derived evidence unavailable rather than using unproven values. | Test both caller paths with `latestSessionDate='UNAVAILABLE'` and numeric snapshot fields; Diagnostics must not emit EMA relation/FOMO evidence. Also test a mismatched per-stock source date against global as-of. |


| AB-036 | `server/brainDiagnostics.ts` `filterPitOhlcBars`; inputs from `server/aiAdvisorAgent.ts` `mapSwingRadarPicks` / `toolGetStockFundamentalsAndNews` | The Brain caller passes the complete per-symbol `historyBySymbol` array, which retains series history, but Diagnostics filters only by date/close and never selects the expected traded series. Other technical paths explicitly call `getTechnicalTradedHistory(..., expectedSeries)` / `selectTradedPriceBarsForSeries`. A symbol whose series changes or has multiple series rows can therefore mix EQ/BE/BZ prices in EMA, structure, range and RSI evidence. Existing Diagnostics fixtures use only EQ and do not test series transitions. | Resolve the as-of row's valid series and use the same PIT/continuity-aware traded-series selection as the canonical technical pipeline before calculating diagnostics; if series is unknown/conflicting, mark technical evidence unavailable. | Mixed EQ/BE/BZ history with different price paths must use only the expected as-of series; unknown/conflicting as-of series must fail closed; compare selected-series EMA/RSI with canonical technical-history output. |


| AB-037 | `server/brainDiagnostics.ts` `filterPitOhlcBars` and HH/HL range calculation | PIT filter validates only date and positive close; `DailyBhavRow.open/high/low` are nullable, and HH/HL calculation silently substitutes close when high/low is missing or invalid. Canonical technical-history selection calls `isInvalidTechnicalEvidence` / `isValidOhlcRange` and resets/excludes invalid OHLC evidence, but Brain Diagnostics bypasses that validation. Incomplete candles can therefore distort prior/recent highs and lows and produce false HH_HL_TREND / structure labels. | Require valid OHLC range for structure/range calculations and apply canonical invalid-evidence continuity rules; do not replace missing high/low with close for a positive structure classification. Preserve close-only evidence only for calculations that explicitly support it. | Add 20-bar fixtures with missing/invalid high or low; Diagnostics must not produce HH_HL_TREND from substituted closes and must match canonical technical-history validity behavior. |


| AB-038 | `server/brainDepartments.ts` `runSectorWatchDesk` announcement filter; `server/brainCoordinator.ts` session-date fallback | When both `announcementAsOfDate` and `sessionDate` are empty, `runSectorWatchDesk` sets an empty cutoff and its filter returns `true` for every cached announcement. The coordinator also explicitly passes all announcements to `pitAnnItems` when `sessionDate` is empty. A missing market as-of date can therefore include future-dated negative/RISK_ALERT items in the persisted Sector Watch count and red-flag list; the existing test covers only a populated session date. | Require a strict valid calendar as-of date before classifying/persisting PIT announcement risk; if unavailable, mark announcement evidence UNKNOWN/UNAVAILABLE and do not include undated or future items. Keep current-session and risk-watch date semantics explicit. | Empty, UNAVAILABLE, malformed and impossible as-of dates with future-dated negative announcements must yield UNKNOWN/UNAVAILABLE and zero PIT-qualified items; valid as-of includes only items on/before cutoff. |


| AB-039 | `server/brainObservationDNA.ts` `computeObservationSnapshot` liquidity-sweep and BOS calculations | Prior-20 low and prior-10 high calculations replace missing/invalid OHLC low/high with close (`low ?? close`, `high ?? close`); sweep logic accepts as few as 15 of 20 lows. Incomplete candles can therefore distort the reference low/high and produce false liquidity-sweep or BOS/trendline-shift evidence. This is a separate consumer from Diagnostics AB-037 and must be covered independently. | Require valid OHLC range for each candle used in low/high structural comparisons; do not substitute close for missing high/low. Require the documented full comparison window (or explicitly mark insufficient evidence rather than passing on a partial window). | Inject missing/invalid high/low in prior-20/prior-10 bars; no sweep/BOS may be inferred from close substitutes. Test 14/15/19/20 valid lows and verify the intended minimum/full-window policy. |


| AB-040 | `server/aiAdvisorAgent.ts` `mapSwingRadarPicks` supportBehavior handoff; `server/stockBehaviorLedger.ts` `loadOrBuildStockBehaviorLedger` | WITHDRAWN — initial suspicion was that symbol-keyed supportBehavior could be stale because the caller does not recheck its date at handoff. Full call-path inspection shows `gatherScannerContextPayload` calls `loadOrBuildStockBehaviorLedger(..., latestDate)`, and that loader recomputes a record whenever `current.asOfDate !== asOfDate` or supportBehavior is incomplete before returning it. No independently actionable stale-record defect is confirmed at this call-site. | No code fix from this finding. Retain the upstream loader freshness contract; add a focused loader test only if existing coverage does not already verify date mismatch refresh. | Existing/added test should show an older ledger record is recomputed to the requested as-of date before `mapSwingRadarPicks` consumes it. This ID is withdrawn from the confirmed defect count unless a bypassing caller is found. |


| AB-041 | `server/aiAdvisorAgent.ts` `gatherScannerContextPayload` / `mapSwingRadarPicks` announcement handoff | When `latestDate === 'UNAVAILABLE'`, the caller loads cached announcements without an `asOfDate`; `mapSwingRadarPicks` then matches all items by symbol only and passes them to `evaluateAdvisorFilingSignal`, which can use verified negative/fallback evidence without checking publication date. The same gather path's catalyst-tag builder also skips its future-date check when latestDate is unavailable. A future-dated announcement can therefore affect FADE_RISK / filing confidence / catalyst context while scanner date is unknown. | Fail closed for announcement-derived risk/catalyst evidence when no valid calendar as-of date exists; filter each matched announcement by validated publication date <= cutoff before passing it to filing assessment or catalyst tags. | With latestDate UNAVAILABLE and future verified-negative / RSS announcements, Advisor must not produce FADE_RISK, fallback evidence or catalyst tags from them; valid cutoff admits only on/before-date items. |


| AB-042 | `server/aiAdvisorAgent.ts` `gatherScannerContextPayload` `catalystTagsBySymbol` aggregation | The announcement feed sorts material/non-routine items ahead of routine-compliance items and higher material scores ahead of lower ones, but this loop overwrites the symbol's tag for every later item. It only prevents an unverified item from replacing an earlier verified item; a later/last verified low-material or routine-compliance announcement can overwrite the stronger verified catalyst category for the same symbol. The resulting tag is passed into `loadOrBuildSpikeCasebook`, so historical catalyst context can be mislabeled. | Select one deterministic best PIT catalyst per symbol using explicit priority (valid as-of, verified source, non-routine/materiality, then publication recency) or preserve a ranked set; do not let lower-priority items overwrite higher-priority evidence. | Supply same-symbol verified material, verified routine-compliance, and unverified items in feed sort order; the chosen tag must remain the highest-priority material verified catalyst and be stable under equivalent input permutations. |


#### Additional AI Brain audit findings — 2026-12-28
- AB-038: Sector Watch and coordinator both fail open when the announcement as-of/session date is empty; future negative/RISK_ALERT items can enter persisted risk state.
- AB-039: Observation DNA independently substitutes close for missing/invalid prior low/high in liquidity-sweep and BOS calculations; this is distinct from Diagnostics OHLC handling AB-037.
- AB-040: withdrawn after full caller trace. The Advisor hydrates the behavior ledger using the requested latestDate, and the loader recomputes when a record's asOfDate differs; no stale supportBehavior defect is confirmed at this call-site.
- AB-041: Advisor announcement handoff is not independently date-filtered when latestDate is UNAVAILABLE; all cached symbol-matched announcements can affect filing risk/catalyst context.
- AB-042: catalystTagsBySymbol overwrites earlier, higher-ranked material items as it iterates feed order; routine/lower-material verified items can replace the stronger catalyst tag passed to Spike Casebook.
- No production code changes were made. Audit register contains IDs AB-001 through AB-089: 95 confirmed active findings and AB-040 withdrawn. AB-025 remains decision-gated; AB-030/031/032 remain verification-pending; all other confirmed findings remain OPEN.


| AB-043 | `server/aiAdvisorAgent.ts` `gatherScannerContextPayload` news-memory handoff; `server/stockNewsFetcher.ts` `getCachedStockNewsSync` | Advisor reads `cachedNews.hasRiskAlert` and the first two cached headlines without checking `cacheDateIst`, item publication dates, or cache freshness. `getCachedStockNewsSync` returns any stored symbol entry regardless of age, even though the news cache exposes `isStockNewsCacheCurrent(entry, todayIst)` for freshness checks. Old daily cache entries can therefore be injected into current `newsRedFlagsBySymbol` and persisted by `updateMemoryFromLogbook` as current stock risk context. | Require a current/fresh cache entry and PIT publication-date filtering before adding red flags to current Advisor memory; if stale, mark news evidence unavailable rather than reusing stale risk headlines. | Seed a prior-day cache entry with `hasRiskAlert=true` and old headlines; Advisor must not add it to current memory. Same-day valid risk news remains visible; future-dated items are excluded. |


| AB-044 | `server/aiAdvisorAgent.ts` `toolGetStockFundamentalsAndNews` cached-news assessment | The requested-stock tool calls `getCachedStockNewsSync(symbol)` and directly forwards `cachedNews.hasRiskAlert` plus the first four headlines into `evaluateAdvisorFilingSignal` without validating `cacheDateIst`, `fetchedAtUtc`, or publication dates. The cache getter itself returns any stored entry regardless of age. Stale prior-day news can therefore create current FADE_RISK / FILINGS_UNAVAILABLE fallback evidence or be presented as recent stock headlines. This is a separate consumer from the Advisor-memory handoff AB-043. | Require a current/fresh cache entry and filter headlines by valid publication date/as-of before using newsRiskAlert or recentHeadlines; stale cache must yield UNAVAILABLE, not a current risk signal. | Prior-day cached `hasRiskAlert=true` and old headlines must not produce current risk or recent headlines; same-day valid news remains eligible; future-dated headlines are excluded. |


| AB-045 | `server/brainDepartments.ts` `runSectorWatchDesk` announcement snapshot freshness; `server/brainCoordinator.ts` cached announcement input | The Coordinator can pass `loadCachedMarketAnnouncementsSnapshot()` output into Sector Watch on ordinary runs without refreshing the source. The response carries `fetchedAtUtc` and `sourceMeta.lastGoodAt`, but `runSectorWatchDesk` only checks item publication cutoff and never validates/surfaces snapshot fetch age or stale-preserved source state. An old but non-null cache can therefore be counted and described as current risk watch without a stale marker. This is distinct from AB-007's null/unavailable-as-zero defect and AB-038's missing-cutoff fail-open. | Carry announcement source freshness/availability into Sector Watch; stale cache may be retained for visibility but must be labeled stale and must not be represented as a fresh current feed. Preserve separate fetched/last-good timestamps and per-source status. | Feed an old non-null snapshot with recent-looking cached items and stale `fetchedAtUtc/lastGoodAt`; Sector Watch must show stale/unavailable provenance and never label it current. Fresh snapshot remains current; null feed remains UNKNOWN per AB-007. |


| AB-046 | `server/spikeCasebook.ts` `detectSpikeCasesForSymbol` | The spike-case builder filters history by date and positive close but never selects the expected traded series, despite `DailyBhavRow` carrying `series`. A symbol with EQ/BE/BZ rows can mix series prices/volumes into EMA21, prior-20 RVOL, return and forward outcomes, producing false historical spike analogs. This is a separate consumer from Brain Diagnostics AB-036. | Resolve the valid series at each as-of/signal point and build cases only from the canonical PIT/continuity-valid traded-series history; unknown/conflicting series must remain unavailable. | Mixed EQ/BE/BZ fixture with different price/volume paths must produce the same spike cases as the canonical selected-series history; unknown series yields no case. |


| AB-047 | `server/spikeCasebook.ts` `detectSpikeCasesForSymbol` forward MAE calculation | The 5-session forward adverse-excursion calculation substitutes each future bar's close when its low is missing/invalid (`low ?? close`). This understates or otherwise distorts the true downside excursion and stores a misleading MAE/outcome for spike analogs. | Require valid low/OHLC evidence for all five forward sessions before calculating MAE; otherwise retain MAE as null/unavailable rather than substituting close. | Five-session outcome fixture with one missing/invalid low must retain the return if independently valid but leave MAE unavailable; complete valid lows produce the expected MAE. |


| AB-048 | `server/brainCoordinator.ts` `historyBySymbol` handoff; `server/brainDepartments.ts` Strategy Discovery range-ratio lookup; `server/pitAuditHelpers.ts` `computeOhlcRangeRatio10to40` | Coordinator passes the raw per-symbol history map into Strategy Discovery; the helper accepts only date/high/low/close and filters by date but not `DailyBhavRow.series`. Mixed EQ/BE/BZ rows can therefore be counted as consecutive sessions in the 10D/40D OHLC range ratio and affect Tight Base / VCP hypothesis qualification. This is separate from the same raw-history series defects in Diagnostics AB-036 and Spike Casebook AB-046. | Select the expected PIT traded series and continuity-valid sessions before computing the range ratio; preserve series identity through the helper or pass already validated canonical history. | Mixed-series fixture must match the canonical selected-series 10D/40D result; F&O/BE rows must not be combined with EQ cash history; unknown series returns unavailable. |


| AB-050 | `server/aiAdvisorAgent.ts` `resolveNseFilingsStatus` / filing confidence gate; `server/services/marketAnnouncementFeed.ts` cached snapshot metadata | Advisor resolves NSE filings status solely from `sourceMeta.nseAnnouncementsStatus` or the NSE source status and ignores `fetchedAtUtc`, `sourceMeta.lastFetchedAt`, and `lastGoodAt`. The cache loader can return a non-null snapshot without enforcing a freshness TTL. A stale snapshot still marked `OK` can therefore be treated as current filing coverage, allowing missing current filings to be mistaken for a clean feed and bypassing the intended FILINGS_UNAVAILABLE confidence cap. This is distinct from Sector Watch stale-provenance display AB-045 and stale stock-news cache AB-043/044. | Validate the snapshot's fetch/last-good age against a documented freshness window before returning OK; stale/old cache must resolve to UNAVAILABLE or an explicitly stale state that preserves conservative confidence caps. | A stale snapshot with sourceMeta status OK must resolve to stale/unavailable and apply the filings confidence cap; a fresh OK snapshot remains OK; a fresh unavailable/circuit-open status remains unchanged. |


| AB-051 | `server/brainObservationDNA.ts` `computeObservationSnapshot` / `selectPitBars` | The as-of and bar-date validation uses only the shape regex `YYYY-MM-DD`, not a real calendar-date validator. Impossible or malformed-but-pattern-matching dates (for example month/day overflow) can pass the PIT guard and be compared lexicographically, allowing bars beyond the intended real as-of session into Observation DNA calculations or retaining an invalid as-of label. This is a separate consumer from Diagnostics AB-034 and Sector Watch AB-038. | Validate both the cutoff and every bar date as real calendar ISO dates before PIT filtering; fail closed when cutoff is invalid and exclude invalid bar dates. | Impossible cutoff dates and impossible/malformed bar dates must yield no PIT-derived metrics; valid dates include only bars on/before cutoff. |


| AB-052 | `server/spikeCasebook.ts` `isIsoDate` / `detectSpikeCasesForSymbol` | Both cutoff and bar dates are accepted using a shape-only `YYYY-MM-DD` regex. Impossible calendar dates can pass and are compared lexicographically, so invalid cutoffs/bars may enter historical spike-case construction and forward maturity calculations. This is separate from Observation DNA date validation AB-051. | Use a real calendar-date validator for cutoff and every history bar; fail closed for impossible dates before any PIT comparison or date arithmetic. | Impossible cutoff and bar dates must yield no affected spike cases; valid dates include only bars on/before the real cutoff. |


| AB-053 | `server/stockBehaviorLedger.ts` `resolveAvwapProxyReadOnly` / `filterPitBars` | The resolver's `ISO_DATE_STRICT_RE` checks only date shape; `filterPitBars` accepts any non-empty bar date and compares lexicographically. Impossible or malformed date values can therefore pass the AVWAP PIT cutoff and contaminate proxy/anchor calculations. | Validate cutoff and bar dates as real calendar ISO dates; invalid cutoff returns UNAVAILABLE and invalid bars are excluded before sorting/calculation. | Impossible cutoff and malformed/impossible history dates must return UNAVAILABLE or exclude those bars; valid cutoff never includes later sessions. |


| AB-054 | `server/stockBehaviorLedger.ts` `filterPitBars` / AVWAP proxy calculation and `computeStockBehaviorLedgerRecord` | Behavior-ledger and AVWAP paths consume raw `DailyBhavRow[]` but filter only by date/close; they do not select the expected traded `series` or apply canonical series-continuity validation. Mixed EQ/BE/BZ rows can therefore contaminate AVWAP anchors/distances/retest states and support-behavior metrics before those values are handed to Advisor/Diagnostics. This is distinct from Diagnostics AB-036, Spike Casebook AB-046, and Strategy Discovery AB-048. | Resolve the valid as-of series and use canonical continuity-valid traded history for AVWAP and behavior metrics; preserve unavailable/quarantine state when series cannot be resolved. | Mixed-series history with different prices/volume must match canonical selected-series AVWAP/support metrics; unknown/conflicting series must yield unavailable/quarantined evidence. |


| AB-055 | `server/stockBehaviorLedger.ts` `computeSupportBehaviorMetrics` | Support-behavior calculations substitute close for missing/invalid high/low in prior-20 structure and forward outcome scans (`high ?? close`, `low ?? close`), while the initial bar filter validates only date/close. Incomplete OHLC candles can fabricate pullback depth, swing-low proximity, recovery, SL-hit and target-hit statistics, which then feed Advisor support gates and Diagnostics. This is separate from the same OHLC fallback in Observation DNA AB-039 and Spike Casebook AB-047. | Require valid OHLC candles for each trigger, structural lookback and forward outcome session; do not substitute close for missing high/low. Incomplete windows must remain insufficient/unavailable rather than generating behavior metrics. | Fixtures with missing/invalid high or low in trigger, prior-20 and forward 21-session bars must not generate support triggers or SL/target outcomes from close substitutes; complete OHLC fixtures preserve expected metrics. |


| AB-056 | `server/stockBehaviorLedger.ts` `computeAvwapProxyMetrics` anchor sample flags | `swingSampleFlag` and `rvolSampleFlag` are set to `OK` solely when total `bars.length >= 21`. Yet swing-low anchor search can select from a partial set of valid lows, and the RVOL breakout scan explicitly accepts only 15 valid prior volumes out of 20. The resulting anchor may be labeled `OK` despite incomplete required low/volume evidence, overstating sample quality in AVWAP proxy output. | Derive each anchor's sample flag from its actual valid 20-session low/volume evidence and completeness policy; partial windows must remain LOW_SAMPLE or UNAVAILABLE, not OK. | With 21 dated bars but only 1/14/15/19 valid lows or volumes, sampleFlag must not become OK; exactly the required complete valid sample may qualify. |


| AB-057 | `server/pitAuditHelpers.ts` `computeOhlcRangeRatio10to40` | The OHLC validity check requires only non-null high/low/close, positive close, and `high >= low`; it does not require positive high/low or enforce `low <= close <= high`. Impossible candles (e.g. negative low, high below close, or low above close) can enter the 10D/40D range averages and distort Strategy Discovery / Diagnostics range-compression evidence. This is distinct from the short-window count defect AB-016 and mixed-series defect AB-048. | Apply the canonical full OHLC validity predicate to each candle before calculating range; invalid ranges must be excluded and insufficient valid windows remain unavailable. | Test negative low/high, high below close, low above close, and valid boundary candles; invalid bars do not contribute to 10D/40D averages or pass the minimum valid-window counts. |


| AB-058 | `server/pitAuditHelpers.ts` `computeCandleClv`; consumer `server/brainObservationDNA.ts` liquidity-sweep reclaim strength | CLV checks only that high, low and close are finite and `high > low`; it does not require `low <= close <= high` or positive high/low. Impossible candles can therefore yield CLV values below 0 or above 1, which are presented as close-reclaim strength in Observation DNA. | Validate the complete OHLC ordering and positive price domain before calculating CLV; return null for impossible candles. | Test close below low, close above high, negative high/low, flat range and valid candles; invalid inputs return null and valid CLV remains within [0,1]. |


| AB-059 | `server/pitAuditHelpers.ts` `computeNetBulkValueCrAsOfDate` | Cutoff and deal dates are accepted using only the `YYYY-MM-DD` shape regex. Impossible calendar dates can pass and are compared lexicographically, allowing invalid/future-dated deal rows or an impossible cutoff to enter PIT net-bulk totals used by Strategy Discovery. | Validate cutoff and each deal date as real calendar ISO dates; invalid cutoff returns null and invalid deal dates are excluded. | Impossible cutoff and deal dates cannot contribute to PIT net-bulk values; valid cutoff includes only verified-date rows on/before it. |


| AB-060 | `server/pitAuditHelpers.ts` `computeOhlcRangeRatio10to40` | Cutoff and bar dates are accepted by shape-only `YYYY-MM-DD` regex. Impossible calendar dates can pass lexicographic filtering and contaminate the 10D/40D PIT window even when the requested as-of date is invalid. | Use a real calendar-date validator for cutoff and every bar date; invalid cutoff returns null and invalid bars are excluded. | Impossible cutoff/bar dates produce no range ratio; valid date window excludes all bars later than the real cutoff. |


| AB-061 | `server/stockBehaviorLedger.ts` `computeSupportBehaviorMetrics`; `server/aiAdvisorAgent.ts` `evaluateSupportBuyGate` | `sampleSize` / `sampleFlag` are based on total detected pullback triggers, but SL-failure rate uses only resolved SL+target outcomes and T+21 whipsaw share uses only matured SL outcomes. Five triggers with only one resolved/matured result can therefore be labeled sampleFlag OK and drive WHIPSAW_PRONE / FAST_SL_1_2D confidence gates from a one-observation denominator. The output does not expose the separate resolved/matured denominators to the gate/UI. | Track and expose per-metric denominators; require adequate resolved SL/target and matured-SL sample sizes before classifying whipsaw/fast-SL risk. Keep trigger count separate from outcome sample count. | Five trigger samples with one resolved/matured outcome must remain LOW_SAMPLE for outcome-based gates; sufficient resolved and matured samples can qualify independently. |


| AB-062 | `server/stockBehaviorLedger.ts` `filterPitBars` / `computeSupportBehaviorMetrics` | The shared PIT filter accepts any row with a positive close, regardless of `volume` / `trades`; support-behavior EMA44, pullback triggers, and forward SL/target outcomes then count zero-volume/no-trade carry-over rows as sessions. The canonical NSE technical-history path selects actual traded-price bars and excludes no-trade carry-over sessions. This can distort session windows, EMA values, and outcome timing independently of mixed-series AB-054. | Use canonical traded-price session selection (with expected series and continuity validation) before computing support behavior; no-trade carry-over rows must not count as technical sessions. | Insert zero-volume/zero-trade carry-over rows between valid sessions; support metrics/EMA/outcome windows must match canonical traded-session-only history and not count carry-over rows as sessions. |


| AB-063 | `server/spikeCasebook.ts` `detectSpikeCasesForSymbol` | Spike-case history filters only date and positive close; zero-volume/no-trade carry-over rows remain in the bar sequence. Prior-20 RVOL accepts zero-volume observations as valid denominator members, which can lower average volume and inflate RVOL; forward 5-session outcomes can also count no-trade rows as sessions. | Build the spike history from canonical traded-price sessions for the expected series; exclude no-trade carry-over rows from RVOL baseline and forward outcome windows. | Insert zero-volume/no-trade rows into the 20-session baseline and forward window; spike RVOL and 5-session maturity/outcome must match traded-session-only history. |


| AB-064 | `server/brainDiagnostics.ts` `filterPitOhlcBars` / EMA, structure and RSI inputs | Diagnostics filters history by date and positive close only, so zero-volume/no-trade carry-over rows can be counted as trading sessions in EMA44/EMA200, HH/HL, range and RSI calculations. Canonical technical history excludes no-trade rows. | Select canonical traded-price sessions before all technical diagnostics; no-trade carry-over rows must not count toward indicator periods or structure windows. | Add zero-volume/no-trade bars between valid sessions; Diagnostics EMA/RSI/structure must match canonical traded-session-only calculations. |


| AB-065 | `server/brainObservationDNA.ts` `selectPitBars` / Observation DNA EMA and 20-session windows | PIT selection validates date and positive close but does not require a traded-price session; zero-volume/no-trade carry-over rows can enter EMA21/44/200, prior-20 low and VCP windows as if they were sessions. | Select canonical traded-price sessions before computing Observation DNA indicators and lookbacks; retain no-trade rows only as continuity evidence, not as indicator sessions. | Insert zero-volume/no-trade rows into history; Observation DNA EMA, low20 and VCP results must match the traded-session-only baseline and must not shift session windows. |


| AB-066 | `server/pitAuditHelpers.ts` `computeOhlcRangeRatio10to40`; `server/brainCoordinator.ts` raw history handoff | The range helper's `MinimalOhlcBar` contract has no volume/trades fields and its date/OHLC filter cannot distinguish zero-volume/no-trade carry-over rows. Coordinator passes raw history into Strategy Discovery, so such rows can count toward 10D/40D windows and distort compression ratios. | Preserve traded-session validity in the input contract or pass canonical traded-only history from the coordinator before calling the helper. | Zero-volume/no-trade rows inserted into raw history must not count toward the 10/40 windows; result must match canonical traded-session-only ratio. |


| AB-067 | `server/aiAdvisorAgent.ts` current `catalystTagsBySymbol` / `catalystVerifiedBySymbol` handoff; `server/spikeCasebook.ts` `detectSpikeCasesForSymbol` | A single current per-symbol catalyst tag and verification flag are passed into the historical case detector and copied onto every spike case in the symbol's history (up to the 60-day retention window), regardless of whether that catalyst existed or was verified on each `spikeDate`. This creates retrospective lookahead/mislabeling in historical spike analogs and can bias later analog summaries. | Resolve catalyst category and verification status independently as of each spike date; if no date-matched catalyst exists, store null/false rather than stamping current context onto historical cases. | A symbol with a recent catalyst and earlier spike dates must have the catalyst only on cases whose spikeDate is on/after its publication date; historical pre-publication cases remain null/unverified. |


| AB-068 | `server/aiAdvisorAgent.ts` current `sectorRanksBySymbol` handoff; `server/spikeCasebook.ts` `detectSpikeCasesForSymbol` | A single current sector rotation label is passed to the historical spike detector and copied onto every historical spike case for that symbol. Historical analogs are therefore labeled with the stock's present sector rank rather than the sector rank known on the spike date, creating lookahead and misclassifying historical context. | Resolve sector rank as of each spikeDate using PIT sector/universe data; if historical rank is unavailable, retain null rather than applying today's rank retrospectively. | A sector whose rank changes after an earlier spike must retain the earlier date's rank (or null), never the current rank; current-date spikes use the current PIT rank. |


| AB-069 | `server/spikeCasebook.ts` `loadOrBuildSpikeCasebook` / `dedupeAndPruneSpikeCases` / `pickPreferredDuplicate` | The loader deliberately re-detects when catalyst/sector metadata changes, but candidate order puts persisted cases before newly detected cases and duplicate selection prefers only a higher non-null-field score; equal-score duplicates keep the existing record. A changed catalystTag, catalystVerified or sectorRank with the same completeness score therefore fails to replace stale persisted metadata, so the recomputation trigger does not actually refresh the casebook. | Merge duplicate cases with explicit field-level freshness/PIT precedence (new validated as-of metadata should replace stale metadata) rather than completeness-only scoring; ensure metadata corrections persist. | Persist a case, then re-run with changed same-completeness catalyst/sector metadata; updated PIT metadata must replace old fields without duplicating the spike case. |


| AB-070 | `server/spikeCasebook.ts` `detectSpikeCasesForSymbol` `preSpikeEmaStructure` | The field named `preSpikeEmaStructure` reads `ema21Series[i]`, which includes the spike bar's own close. The spike-day price jump can therefore move EMA21 and influence the supposedly pre-spike classification, contaminating historical analog context with the event being classified. | Compute the pre-spike EMA from the last completed bar before the spike (`i - 1`) and label unavailable when prior EMA history is insufficient. | Construct a spike bar that sharply crosses EMA21; preSpikeEmaStructure must reflect EMA21 through the prior bar, while the event-day EMA may differ. |


| AB-071 | `server/services/liveSectorFeedService.ts` `getCachedLiveSectorRotationSnapshot`; `server/brainCoordinator.ts` `defaultLoadBrainInputs`; `server/brainDepartments.ts` Sector Watch | The live-sector service defines 90-second open-market / 15-minute closed-market cache TTLs for its fetch path, but `getCachedLiveSectorRotationSnapshot()` returns the in-memory snapshot without checking age. Ordinary Brain EOD runs read this getter and do not force-refresh live sectors; Sector Watch then labels any non-null `available` snapshot as `LIVE_DAMPED` without a stale marker. Expired in-memory data can therefore be presented as current live sector rotation. | Enforce the service TTL at the cached getter/coordinator boundary; expired cache must be labeled stale/unavailable or refreshed before Sector Watch calls it LIVE_DAMPED. | Advance time beyond open/closed TTL after a cached snapshot; ordinary Brain load must not label the expired snapshot LIVE_DAMPED/current; fresh snapshot remains eligible. |


| AB-072 | `server/trendTemplateShadow.ts` `getPitSortedBars` / Coordinator trend-template input | Trend Template consumes the raw per-symbol history map but its `TrendTemplateBar` contract and PIT filter do not select the expected traded `series`. Mixed EQ/BE/BZ rows can therefore be combined into EMA/SMA, RSI, 52-week range and relative-strength cohorts. | Preserve series identity and select canonical PIT/continuity-valid traded history before Trend Template calculations; unknown/conflicting series must remain unavailable. | Mixed EQ/BE/BZ fixture must match canonical selected-series EMA/SMA/RSI/52W values; unknown series yields incomplete data. |


| AB-073 | `server/trendTemplateShadow.ts` `getPitSortedBars` / Trend Template indicator windows | The Trend Template bar contract omits volume/trades and the filter accepts every positive-close row, so zero-volume/no-trade carry-over rows count as EOD sessions in SMA/EMA/RSI, relative-strength windows and the 200/252-bar history threshold. This can distort indicators and falsely label a shortened traded history as FULL_252D. | Pass canonical traded-session bars or preserve volume/trades and exclude no-trade rows before indicator and 52W window calculations. | Insert no-trade carry-over rows; indicators and FULL_252D/PROXY_200D_PLUS status must match traded-session-only history. |


| AB-074 | `server/trendTemplateShadow.ts` `computeTrendTemplateFromHistory` 52-week high/low calculation | The 52W range loop substitutes close when high or low is missing (`low ?? close`, `high ?? close`), so incomplete candles can fabricate 52-week extrema and affect trend-template qualification/summary. | Require valid high/low OHLC evidence for the 52W range; if coverage is insufficient, keep 52W extrema unavailable instead of using close substitutes. | Missing/invalid high/low in the 52W window must not set low52W/high52W from close; complete OHLC fixtures retain expected extrema. |


| AB-075 | `server/trendTemplateShadow.ts` `computeTrendTemplateFromHistory` / `getPitSortedBars` missing-as-of behavior | When `asOfDate` is missing or invalid, the function passes a null cutoff to `getPitSortedBars`, which includes all history, then silently uses the latest bar date as `resolvedAsOf`. Trend Template can therefore produce a fully populated current-looking result despite having no validated caller as-of date, rather than failing closed. | Require a valid calendar as-of date for PIT Trend Template calculations; when unavailable, return INCOMPLETE_DATA/UNAVAILABLE without consuming unbounded history. | Missing, UNAVAILABLE and malformed as-of inputs with future bars must not produce indicators or STAGE2 alignment; valid cutoff excludes every later bar. |


| AB-076 | `server/aiAdvisorAgent.ts` `computeEodAtr14` / structural invalidation floor | ATR history filters by date and finite high/low/close only; it does not select the expected traded series, exclude zero-volume/no-trade carry-over rows, or validate positive/order-consistent OHLC. ATR14 can therefore be calculated from mixed series, synthetic carry-over sessions or impossible candles and then used as the Advisor's structural stop buffer. | Use canonical PIT traded-session history for the expected series and require valid positive OHLC for every true-range bar; insufficient/invalid windows return null. | Mixed-series, no-trade and impossible-OHLC fixtures must match canonical ATR14 or return unavailable; valid traded candles preserve expected ATR. |


| AB-077 | `server/aiAdvisorAgent.ts` `computeStructuralInvalidationFloor` | The 20-bar structural low scan uses raw date/close-filtered history and substitutes close when low is missing (`low ?? close`). Mixed series and no-trade rows can enter the 20-row window, and missing lows can fabricate the swing floor; the result is combined with AVWAP/ATR to produce a user-facing invalidation price. | Build the floor from the same canonical PIT traded-series history used by ATR/AVWAP; require valid lows across the structural window and return unavailable when incomplete, never substitute close. | Missing-low, mixed-series and no-trade fixtures must not produce a floor; valid 20 traded-session OHLC rows match the expected floor. |


| AB-080 | `server/catalystShadowEvaluator.ts` `evaluateCatalystShadowStrategies` / `buildPitCatalystIndex` | Missing/invalid `asOfDate` is normalized to null, but null is treated as “no cutoff”: historical trades are not bounded by the requested date, sidecar/announcement/bulk-deal indexes accept all dates, symbol history includes all bars, and `resolveExitDetails` accepts exits after the unknown cutoff. Coordinator passes `sessionDate || null`, so a missing session date can produce a seemingly valid shadow evaluation from unbounded/future data. | Require a valid calendar as-of date before evaluating; if unavailable, return INSUFFICIENT_DATA and do not index trades/news/deals/history. Never interpret null as an unbounded PIT cutoff. | Missing, UNAVAILABLE and malformed as-of with future entries, exits, announcements, sidecar items and deals must yield no PIT evaluation; valid cutoff excludes all later data. |


| AB-081 | `server/catalystShadowEvaluator.ts` `buildPitCatalystIndex` bulk-deal normalization | Deal verification is set as `verificationStatus !== 'UNVERIFIED'`; a missing/undefined or unknown verification status is therefore treated as verified. These rows can satisfy the BULK_BLOCK_BUY cohort and contribute signed buy/sell totals. | Require explicit `verificationStatus === 'VERIFIED'` plus valid BUY/SELL side and valid value/date; missing or unknown status is unverified/excluded. | VERIFIED BUY/SELL contribute; UNVERIFIED, missing status, unknown status, missing side and invalid value do not qualify. |


| AB-082 | `server/catalystShadowEvaluator.ts` `prepareSymbolHistory` | Catalyst Shadow's prepared history filters by date and positive close but never selects the expected traded `series`; EMA44/EMA200 regimes and session-distance calculations can mix EQ/BE/BZ histories for the same symbol. | Use canonical PIT/continuity-valid traded history for the as-of series before computing EMA regimes and session distances. | Mixed-series price paths must produce the same EMA regime and session distance as the canonical selected-series history; unknown/conflicting series yields unavailable. |


| AB-083 | `server/catalystShadowEvaluator.ts` `prepareSymbolHistory` | Prepared history does not retain/check volume or trades, so zero-volume/no-trade carry-over rows count as sessions in EMA44/EMA200 and exit-session offsets; this can shift historical exit dates and cohort results. | Use canonical traded-session bars and exclude no-trade carry-over rows from indicator and exit-offset windows. | Insert zero-volume/no-trade rows; EMA regime, session-distance dedup and exit-session offsets must match traded-session-only history. |


| AB-084 | `server/catalystShadowEvaluator.ts` `buildPitCatalystIndex` / `tradeMatchesCohort` sector-sidecar freshness | Sector sidecar is admitted when its `asOfDate` is missing, and cohort matching then substitutes `ageFromAsOf = 0` when that date is null. Missing-dated rotation evidence is therefore treated as fresh and can qualify historical trades for SECTOR_TAILWIND. | Require a valid sidecar as-of date and a provable date relationship to the trade entry; missing date must remain unavailable and cannot qualify a cohort. | Missing/null/invalid sidecar as-of never qualifies SECTOR_TAILWIND; valid date must satisfy the explicit PIT window. |


| AB-085 | `server/catalystShadowEvaluator.ts` `tradeMatchesCohort` SECTOR_TAILWIND sidecar timing | For historical trades, the current sector sidecar is accepted when `diffCalendarDaysIso(trade.entryDate, rotEntry.asOfDate)` is 0–30 days. This allows a sector rotation snapshot published AFTER the trade entry to label that earlier trade as having entry-time sector tailwind, introducing future information into historical cohort classification. | Only use sector rotation evidence published on or before the trade's entryDate; later snapshots may describe subsequent context but must not qualify the historical entry cohort. | A sector becomes LEADING only after a historical trade entry; that later sidecar must not qualify the earlier trade, while an on/before-entry sidecar may qualify. |


| AB-086 | `server/catalystShadowEvaluator.ts` `isBulkSidecarItem` / `tradeMatchesCohort` BULK_BLOCK_BUY | Sidecar items have no explicit verification field, but any item tagged `BULK_DEAL` / `BLOCK_DEAL` / `BULK_BLOCK` with bullish sentiment and no bearish warning qualifies as a bulk/block-buy cohort. A media/RSS headline or unverified bridge record can therefore stand in for verified institutional BUY deal evidence. | Require explicit verified exchange/deal provenance and BUY-side evidence for sidecar bulk cohort qualification; unverified media must remain contextual only and cannot qualify institutional accumulation. | Unverified RSS/bridge BULK_DEAL bullish items do not qualify; explicitly verified BUY-side evidence does; SELL/unknown side does not. |


| AB-087 | `server/catalystShadowEvaluator.ts` `isEarningsBeatSidecarItem` / `tradeMatchesCohort` EARNINGS_BEAT | Sidecar items are accepted as earnings-beat evidence based only on category/sentiment and bearish-warning flag; the item contract has no verification status and the evaluator does not require official results provenance. Unverified media claims can therefore qualify historical trades for the EARNINGS_BEAT cohort. | Require verified official earnings/results evidence or retain media claims as unverified context that cannot qualify the earnings-beat cohort. | Unverified RSS/bridge EARNINGS_BEAT claims do not qualify; verified official result evidence does; neutral/routine items do not qualify. |


| AB-088 | `server/catalystShadowEvaluator.ts` `buildPitCatalystIndex` sidecar snapshot ingestion | The evaluator indexes `sidecarSnapshot.items` without checking top-level `sidecarSnapshot.freshness`; `fetchCatalystSidecar` can return a CACHED_STALE snapshot after URL/network failures while preserving its old items. The Catalyst Shadow report can therefore use stale sidecar items as qualifying evidence without exposing stale/unavailable source status. | Propagate sidecar snapshot freshness into the evaluation; stale/error sidecar evidence must be labeled stale and cannot satisfy evidence-dependent cohort gates unless the policy explicitly allows stale context. | Feed LIVE, CACHED_STALE and ERROR sidecar snapshots; only LIVE can qualify current source-dependent cohorts, while stale/error status is visible and evidence is downgraded/unavailable. |


| AB-089 | `server/catalystShadowEvaluator.ts` `resolveExitDetails`; source `server/radarLogbook.ts` `outcomeBadge/isClosedCampaign` | Catalyst Shadow treats `outcomeBadge === 'T1_HIT'` / `row.t1Hit` as a fully closed trade and assigns the exit date to `t1HitDate`. But Radar Logbook explicitly defines T1_HIT without T2/trailing-stop as `isClosedCampaign === false`; its `cumulativeReturnPct` includes 50% booked at T1 plus 50% of the current latest-close MTM. The evaluator can therefore count an open partial position as a closed historical trade and attach future post-T1 MTM to the earlier T1 date, inflating/contaminating Catalyst Shadow cohort returns. | Only count genuinely closed campaigns as closed outcomes; model T1 partial realization and remaining open quantity separately, and never use current MTM as a realized exit price on the earlier T1 date. | T1_HIT with no T2/trailing stop remains open/partial and is not counted as a closed trade; T1_TRAILED_COST/T2/SL resolve with realized exit cashflows and dates only. |


#### Additional AI Brain Brief audit findings — 2026-12-28 (continued)
- AB-043/044: stale per-symbol stock-news cache is consumed by Advisor memory and requested-stock filing assessment without checking cacheDateIst/publication dates.
- AB-045/050/071: announcement, NSE filing-status and live-sector cache freshness are not consistently enforced at the Sector Watch / Advisor consumer boundaries.
- AB-046/048/054/063/064/065/066/072/073/082/083: raw history consumers do not consistently select the canonical traded series or exclude no-trade carry-over sessions; affected consumers include Spike Casebook, Strategy Discovery, AVWAP/Behavior Ledger, Brain Diagnostics, Observation DNA, range ratio, Trend Template and Catalyst Shadow.
- AB-047/055/074/077: close substitutes for missing OHLC high/low or incomplete OHLC evidence distort MAE, support behavior, 52-week ranges and invalidation floors.
- AB-051/052/053/059/060: shape-only or incomplete calendar-date checks remain in Observation DNA, Spike Casebook, AVWAP resolver and PIT helpers.
- AB-056/061: AVWAP anchor sample flags and support-behavior outcome denominators can overstate sample sufficiency.
- AB-057/058: range-ratio and candle-CLV helpers accept impossible OHLC relationships.
- AB-067/068/069/070: Spike Casebook applies current catalyst/sector context retrospectively, can preserve stale duplicate metadata, and labels EMA including the spike bar as pre-spike.
- AB-075: Trend Template uses unbounded history when as-of date is missing.
- AB-076/077: Advisor ATR and structural invalidation floor use raw history and incomplete OHLC evidence.
- AB-080/081/082/083/084/085/086/087/088/089: Catalyst Shadow has missing-as-of fail-open behavior, missing verification treated as verified for bulk deals, raw history series/session contamination, undated/future sector-sidecar qualification, unverified sidecar cohort evidence, stale sidecar freshness ignored, and T1 partial positions misclassified as fully closed.
- AB-040 remains WITHDRAWN after caller-path verification; it is excluded from the active defect count.
- No production code or tests were changed/run in this pass. Register now spans AB-001 through AB-089: 88 active confirmed findings, one withdrawn ID (AB-040). All active findings remain OPEN, decision-gated, or verification-pending as noted; no remediation is claimed.


| AB-090 | `server/catalystShadowEvaluator.ts` `resolveExitDetails` T1_TRAILED_COST branch; source `server/radarLogbook.ts` trail resolution | For `T1_TRAILED_COST`, the evaluator chooses `slHitDate ?? t1HitDate ?? latestSeenDate`. Radar Logbook sets the actual trailing-stop resolution date internally when the remaining half exits at entry cost, but does not expose it in the row fields consumed here; because `slHitDate` remains null, the evaluator assigns the exit to the earlier T1 date. A later trailing-stop closure can therefore be treated as already closed at T1 when replaying an intermediate as-of cutoff. | Persist the actual trailing-stop/resolved date in the logbook row and use it for T1_TRAILED_COST; if absent, do not backdate closure to T1. | Trade hits T1 on one date and trails to cost later; cutoff between those dates must keep campaign open, and cutoff after trail date may close it at the true resolution date. |


| AB-091 | `server/radarLogbook.ts` `selectCleanEqBars` | The supposed clean-EQ selector excludes non-EQ only when `series` is non-empty; missing/blank series is admitted as EQ. Unknown-series bars can therefore enter Radar Logbook EMA/ATR, top-3 sector and historical entry context as if verified EQ cash data. | Require explicit normalized `series === 'EQ'` (or a separately verified series mapping); missing/unknown series must be excluded or marked unavailable. | EQ rows qualify; BE/BZ/unknown/blank series rows do not enter clean-EQ calculations. |


| AB-092 | `server/radarLogbook.ts` `selectCleanEqBars` | Clean-EQ selection validates only positive close and series; it does not exclude zero-volume/no-trade carry-over rows. Such rows count as sessions in Radar Logbook EMA, trigger/exit windows, ATR and sector lookbacks. | Use canonical traded-price bar validation for selected EQ history; no-trade carry-over rows must not count as sessions. | Insert zero-volume/no-trade rows into EQ history; Radar Logbook indicators, trigger dates, outcome windows and sector returns must match traded-session-only history. |


| AB-093 | `server/radarLogbook.ts` `computeCleanAtr14` | ATR substitutes close for missing high/low and accepts candles using only `high >= low`; it does not enforce positive/order-consistent OHLC. Incomplete or impossible candles can therefore distort ATR used in Radar Logbook risk/stop context. | Require complete valid OHLC candles for true-range calculation; never substitute close for missing high/low and reject impossible ranges. | Missing high/low, negative prices, high below close or low above close must not contribute; insufficient valid TR bars return null; valid OHLC matches canonical ATR. |


| AB-094 | `server/catalystSidecar.ts` `getCachedCatalystSidecar`; `server/brainCoordinator.ts` cached sidecar consumption | The getter returns `inMemoryCache.snapshot` unconditionally and never checks its stored `fetchedAtMs` against a freshness TTL. If no new fetch is attempted, an old snapshot retains top-level `freshness: 'LIVE'` indefinitely; Coordinator reads it as current. This can make old catalyst/sector evidence appear live even before the evaluator's separate stale-state omission AB-088 is reached. | Enforce a documented freshness TTL in the getter; expired snapshots must return CACHED_STALE with original fetchedAt preserved, never LIVE. | Advance time beyond TTL after a successful fetch; getter returns CACHED_STALE, and fresh snapshot remains LIVE. |


| AB-095 | `server/catalystSidecar.ts` `fetchCatalystSidecar` `dedupeKey` / warnings aggregation | Sidecar deduplication hashes only normalized exact headline text with symbol/date; slightly different syndicated headlines for the same underlying event remain separate items. Each duplicate increments `warningsCount` and can increment per-symbol bearish-warning / sector-news counts in Catalyst Shadow, inflating event activity and cohort sentiment. | Add event-level near-duplicate clustering using symbol, date window, entity/action/value cues while retaining every original item/source for inspection; aggregate counts by unique event, not raw headline copies. | Same-event headline variants from multiple feeds produce one event count but retain all source items; genuinely distinct same-day events remain separate. |


| AB-096 | `server/services/marketAnnouncementFeed.ts` announcement dedupe; consumers Sector Watch / Catalyst Shadow | Feed dedupe is based on symbol plus the first 64 uppercase headline characters; it does not cluster semantic near-duplicates across headline variants. Syndicated rewrites of the same event can remain separate items and inflate Sector Watch red-flag counts and Catalyst Shadow sector-news weights. | Add event-level near-duplicate clustering across normalized title/entity/date/source while retaining all original source items for drill-down; aggregate risk counts by unique event. | Same-event syndicated headline variants count once as an event but retain all sources; distinct same-day events remain distinct. |


| AB-097 | `server/services/marketAnnouncementFeed.ts` `appendRSSItems` / announcement dedupe key | The same dedupe key uses only `symbol + headline.slice(0,64)` and omits publication date/category/event identity. Two genuinely distinct announcements for the same company with a repeated headline prefix on different dates can collide, causing the later legitimate item to be dropped and reducing news coverage. | Include a validated publication date and event identity/category in exact dedupe keys; use semantic clustering only as a separate grouping layer that never deletes original records. | Same symbol and same 64-character prefix on different dates both remain visible; exact same event copies dedupe/group without losing source links. |


| AB-098 | `server/services/marketAnnouncementFeed.ts` `loadCachedMarketAnnouncementsSnapshot` | The shared-memory and disk cache read paths return any cached announcement snapshot after optional date filtering, without checking `fetchedAtUtc` / sourceMeta last-good age or marking stale. A cache can therefore be reused indefinitely as if it were a current snapshot; consumer-specific freshness gaps are separately recorded in AB-045/050. | Enforce a documented freshness TTL at the cache loader; return explicit CACHED_STALE/UNAVAILABLE metadata when expired while preserving old items for visibility. | Old memory and disk snapshots beyond TTL must be labeled stale; fresh snapshots remain current; stale items are not silently represented as fresh. |


| AB-099 | `server/shortlistCatalystNormalizer.ts` `isPublishedOnOrBeforeAsOfDate`; `server/brokerReportAnalyzer.ts` `cleanAsOfDate` | The helper treats any string matching the `YYYY-MM-DD` shape as a valid cutoff and compares the IST publication date lexicographically; it does not validate that the cutoff is a real calendar date. `analyzeBrokerReportText` independently applies the same shape-only regex before passing the cutoff to the helper. Impossible cutoffs such as month/day overflow can admit announcements or broker reports later than the intended real session across Sector Watch, Advisor, cached announcement filtering and Broker Report Shadow. | Validate the cutoff with the shared real-calendar ISO validator before comparison; invalid non-empty cutoff returns false/fail-closed, while empty cutoff must be handled by callers as UNAVAILABLE rather than an unbounded allow-all. | Impossible cutoff dates return false for all publication dates; valid cutoff admits only IST publication dates on/before it; missing cutoff is explicitly unavailable at callers. |


#### Additional AI Brain Brief audit findings — 2026-12-28 (final pass)
- AB-090: Catalyst Shadow backdates T1_TRAILED_COST closure to the T1 date instead of the actual later trailing-stop resolution date.
- AB-091/092/093: Radar Logbook admits blank/unknown series as EQ, counts no-trade rows as sessions, and computes ATR with close-substituted/incomplete OHLC.
- AB-094/095: Catalyst Sidecar cache getter never expires old LIVE snapshots; exact-title-only dedupe leaves syndicated variants as separate warning events.
- AB-096/097: Market Announcement feed under-groups near-duplicate syndicated variants (inflating risk/news counts) while over-deduping distinct repeated-prefix events across dates (dropping legitimate coverage).
- AB-098/099: Market Announcement cache loader has no freshness TTL, and the shared announcement PIT helper accepts impossible calendar cutoffs via shape-only validation.
- IDs 049, 078 and 079 were not assigned to confirmed findings; no defects are implied by those gaps. AB-040 remains withdrawn after caller-path verification.
- Current register: 96 logged IDs through AB-099, 95 active confirmed findings, one withdrawn. AB-025 remains decision-gated; AB-030/031/032 remain verification-pending. No production code changes or tests were run; this remains audit-only.


| AB-100 | `server/shortlistCatalystNormalizer.ts` `parseCatalystDate` | The shared publication/deal-date parser shape-matches ISO/IST/NSE/slash formats and feeds their numeric parts to `Date.UTC`, which normalizes impossible calendar dates instead of rejecting them (e.g. an overflow day rolls into the next month). The NSE and slash regexes are also not end-anchored, so a valid-looking date prefix with trailing junk can be accepted. This parser is used by announcement PIT checks, event-age calculations, catalyst normalization, RSS parsing, and bulk-deal date filtering; AB-099 validates only the as-of cutoff helper and does not fix invalid publication/deal timestamps. | Validate exact calendar components and time ranges before constructing Date; require full-string matches for supported formats and reject impossible dates/times instead of allowing Date.UTC rollover or prefix parsing. | Impossible dates (Feb 30/31, month 13, day 00), invalid hours/minutes, and valid-looking date prefixes with trailing junk return null; valid ISO, IST, NSE and slash formats preserve the intended IST conversion and existing feed coverage. |


| AB-101 | `server/radarLogbook.ts` `evaluateCampaign` detection and Stage-1/Stage-2 lifecycle | Beyond ATR (AB-093), campaign detection and waiting-session logic substitute close for missing high/low (`detectHigh/detectLow`, prior-35 high, `bLow/bHigh`) and substitute close for missing open. These fabricated candle bounds feed EMA retest classification, breakout-above-detection-high, SL-before-entry invalidation, zone-touch, bounce confirmation and CLV. Incomplete OHLC rows can therefore fabricate entry triggers or invalidations and distort the Radar Logbook lifecycle. | Require complete, valid OHLC for detection and every session used in trigger/invalidation decisions; do not synthesize high/low/open from close. Incomplete sessions must be skipped or mark the lifecycle insufficient according to a documented continuity policy. | Missing high/low/open in detection or wait bars must not create retest, breakout, zone-touch, bounce or SL-before-entry events; complete valid OHLC fixtures retain expected lifecycle transitions. |


#### Additional AI Brain Brief audit findings — 2026-12-28 (continuation 2)
- AB-100: shared catalyst date parser uses Date.UTC rollover and non-anchored legacy date patterns, so impossible calendar dates / trailing junk can be accepted as valid publication or deal dates across announcement, RSS and bulk-deal consumers.
- AB-101: Radar Logbook campaign detection and wait-state lifecycle substitutes close for missing high/low/open; fabricated candle bounds can create false retest/breakout/zone-touch/bounce/SL-before-entry transitions. This is additional to the ATR-only OHLC defect AB-093.
- No production code or tests were changed/run in this pass. The register currently has 98 logged IDs through AB-101 (IDs 049, 078 and 079 are intentionally unused); AB-040 is withdrawn, leaving 97 active confirmed findings. AB-025 remains decision-gated; AB-030/031/032 remain verification-pending. All other active findings remain OPEN pending consolidated remediation.


| AB-102 | `server/radarLogbook.test.ts` `makeBar` / `buildBaselineBars` test fixtures | The shared Radar Logbook fixture hardcodes `series: 'EQ'`, positive volume/trades, and complete OHLC. Its override builder uses nullish coalescing (`ov.high ?? default`, `ov.low ?? default`, `ov.open ?? default`), so explicit `null` cannot create missing OHLC/open values. Existing test helpers therefore cannot express the unknown-series, no-trade or missing-candle cases needed to verify AB-091/092/093/101; current suite fixtures are systematically clean and do not exercise these failure paths. | Make the fixture accept explicit nullable overrides and configurable series/volume/trades, distinguishing “not supplied” from “explicitly null”; add targeted malformed/unknown/no-trade fixtures for the affected production paths. | Tests can create blank/unknown series, zero volume/trades, and null/invalid open/high/low without bypassing the factory; corresponding production behavior is asserted fail-closed. |


#### Additional AI Brain Brief audit findings — 2026-12-28 (continuation 3)
- AB-102: Radar Logbook test factories hardcode clean EQ/traded/complete-OHLC rows, and nullish-coalescing defaults prevent explicit null OHLC overrides. This blocks direct regression fixtures for unknown series, no-trade and missing-candle cases affecting AB-091/092/093/101.
- Register now contains 99 logged IDs through AB-102 (IDs 049, 078 and 079 intentionally unused); AB-040 is withdrawn, leaving 98 active findings. No production code or tests were changed/run. All active findings remain OPEN, decision-gated or verification-pending as individually noted.


| AB-103 | `server.ts` `getMemoizedTrendTemplateUniverse` | The process-wide Trend Template memoization key uses only `asOfDate`, `historyBySymbol.size`, and the latest Nifty benchmark date. It does not fingerprint the actual symbol history bars or benchmark values. If the in-memory pipeline refreshes/corrects prices or replaces symbols while preserving map size and latest date, the API can reuse the previous Trend Template summary and per-symbol RS scores for changed data. | Key the memoized result by a deterministic content/version fingerprint covering the selected PIT symbol histories and benchmark inputs, or invalidate it whenever the pipeline data generation changes. | With identical map size/as-of/latest benchmark date but a corrected OHLC/volume value or changed symbol membership, the cache must recompute; unchanged content should reuse the cached result. |

| AB-104 | `server.ts` `getMemoizedCatalystShadowEvalReadOnly` | The Catalyst Shadow memoization key uses only as-of date, market regime, sidecar item/warning counts, sector count, snapshot-date count and history-symbol count. It omits actual announcement/deal/sidecar contents, sector metrics and logbook/history values. A same-day refresh or corrected source snapshot with unchanged counts therefore returns a stale evaluation report instead of recalculating cohorts and outcomes. | Use deterministic fingerprints/source generation versions for every evaluation input (logbook rows, PIT history, sidecar items, announcements, bulk deals and sector rotation), or invalidate on refresh. | Replace an announcement headline/sentiment, deal side, sector return or OHLC value without changing collection sizes; the next read must recompute and reflect the changed evidence, while unchanged inputs may reuse cache. |

#### Additional AI Brain Brief audit findings — 2026-12-28 (continuation 4)
- AB-103: Trend Template memoization key omits actual PIT history/benchmark content; same-size same-date data corrections can return stale summary and RS scores.
- AB-104: Catalyst Shadow memoization key omits actual input contents; same-count announcement/deal/sector/history refreshes can return stale cohort evaluation.
- No production code or tests were changed/run in this pass. Register now contains 101 logged IDs through AB-104 (IDs 049, 078 and 079 intentionally unused); AB-040 remains withdrawn, leaving 100 active confirmed findings. All active findings remain OPEN, decision-gated or verification-pending as individually noted.


#### AI Brain access-surface follow-up — 2026-12-28
- Re-inspected `server.ts` route registration and `server/patternMemoryShadow.ts` response schema. Confirmed both `GET /api/brain/brief` and `GET /api/brain/pattern-memory` have no route-level admin middleware; Pattern Memory's `recentEntries` include symbol, session/exit dates, outcome, forward return, MAE, stop-loss tag, regime and entry snapshot.
- `PatternMemoryClusterCard.tsx` calls this endpoint through `authFetch`, but because the route does not return 401 or enforce `requireAdminAuth`, the client does not prompt for unlock and the server returns the data without an admin token. This reinforces the access-surface concern already grouped under AB-025.
- This is additional endpoint/field evidence under existing decision-gated AB-025, not a separate root-cause ID. The POST ingest route is admin-guarded; existing route tests cover POST `/api/brain/run` but do not assert GET privacy behavior.
- No access/storage change made. Public-vs-private decision remains required before remediation; do not remove research history or alter the workflow until the user decides.


| AB-105 | `src/components/PatternMemoryClusterCard.tsx` Pattern Memory summary header | Response type includes `lastUpdatedUtc`, but the card never renders it. Users see resolved-entry counts and historical cluster metrics without knowing when the underlying Pattern Memory snapshot was last updated, so stale research can look current. | Display the source `lastUpdatedUtc` with explicit unavailable/stale wording; do not infer freshness from page-load time. | Fresh timestamp is shown; null timestamp is shown as unavailable; old snapshot is not labeled current. |

#### Additional AI Brain Brief audit findings — 2026-12-28 (continuation 5)
- AB-105: Pattern Memory UI receives `lastUpdatedUtc` but does not display it; historical clusters can appear current without a source update timestamp.
- Access-surface evidence for AB-025 now includes the Pattern Memory endpoint's full `recentEntries` payload and the UI's `authFetch` call that never triggers unlock because the GET route is unguarded.
- Register now contains 102 logged IDs through AB-105 (IDs 049, 078 and 079 intentionally unused); AB-040 remains withdrawn, leaving 101 active confirmed findings. No production code or tests were changed/run. AB-025 remains decision-gated; AB-030/031/032 remain verification-pending; all other active findings remain OPEN pending consolidated remediation.


| AB-106 | `src/components/PatternMemoryClusterCard.tsx` `loadSummary` / horizon effect | Requests are not cancelled or sequence-guarded. If the user changes T+5/T+10/T+21 quickly and responses arrive out of order, an older response can overwrite the selected horizon's summary; stale clusters can then be shown under the wrong horizon label. | Abort superseded requests or use a monotonically increasing request token and commit results only when they match the current horizon/request. | Resolve mocked T+5 after T+10; the final displayed data must remain T+10. Also cover unmount/superseded errors. |

#### Additional AI Brain Brief audit findings — 2026-12-28 (continuation 6)
- AB-106: Pattern Memory horizon requests can complete out of order; an older response may replace the current horizon's clusters because the component has no abort or request-sequence guard.
- Register now contains 103 logged IDs through AB-106 (IDs 049, 078 and 079 intentionally unused); AB-040 remains withdrawn, leaving 102 active confirmed findings. No production code or tests were changed/run. AB-025 remains decision-gated; AB-030/031/032 remain verification-pending; all other active findings remain OPEN pending consolidated remediation.


| AB-107 | `src/components/BrainDepartmentsPanel.tsx` Brain Brief header | The response contract includes the brief-level `lastUpdatedUtc`, but the UI renders only `lastProcessedSessionDate`, regime and Telegram session date. Users cannot see when the displayed Brain Brief was actually generated, so an old cached brief may look current. | Render the actual `lastUpdatedUtc` with explicit unavailable/stale wording; keep it distinct from the market session date. | A known update timestamp is visible; null/invalid timestamp is shown as unavailable; session date is not substituted for update time. |

#### Additional AI Brain Brief audit findings — 2026-12-28 (continuation 7)
- AB-107: Brain Departments header omits the brief-level `lastUpdatedUtc`; the displayed market session date does not tell the user when the cached Brain Brief was generated.
- Register now contains 104 logged IDs through AB-107 (IDs 049, 078 and 079 intentionally unused); AB-040 remains withdrawn, leaving 103 active confirmed findings. No production code or tests were changed/run. AB-025 remains decision-gated; AB-030/031/032 remain verification-pending; all other active findings remain OPEN pending consolidated remediation.


| AB-108 | `src/components/PatternMemoryClusterCard.tsx` `loadSummary` error path | When a new horizon request fails, the catch block sets an error but leaves the previous horizon's `summary` in state. Because rendering prefers any non-null summary even when `error` is present, old clusters and counts remain visible under the newly selected horizon, misleading the user about which horizon the data represents. | On horizon change/request start, clear or explicitly mark the previous summary as stale and bind rendered data to its requested horizon; on failure show unavailable for the selected horizon rather than previous-horizon clusters. | Mock T+21 success then T+5 failure; T+21 clusters must not be shown as T+5. Also test manual refresh failure. |

#### Additional AI Brain Brief audit findings — 2026-12-28 (continuation 8)
- AB-108: Pattern Memory retains the prior horizon's summary when a subsequent horizon fetch fails; the UI shows an error but still renders old clusters beneath the newly selected horizon control.
- Register now contains 105 logged IDs through AB-108 (IDs 049, 078 and 079 intentionally unused); AB-040 remains withdrawn, leaving 104 active confirmed findings. No production code or tests were changed/run. AB-025 remains decision-gated; AB-030/031/032 remain verification-pending; all other active findings remain OPEN pending consolidated remediation.


| AB-109 | `server/brainCoordinator.ts` `buildSectorRotationSidecarFromSources` handoff; `server/sectorRotationSidecar.ts` `normalizeTypedNewsSentiment` | When coordinator `sessionDate` is empty/invalid it passes `asOfDate: null`; normalizer then applies no upper publication-date cutoff. Future-dated announcements/catalyst items can enter the sector-rotation sidecar's material items and `topCatalystDrivers` even though the report has no valid as-of date. | Fail closed when asOfDate is missing/invalid: return no PIT-qualified catalyst items (or explicit unavailable state); validate the calendar date before normalization. | With null/impossible asOfDate and a future-dated item, it must be excluded and no top driver can be emitted; valid cutoff retains only items <= cutoff. |

#### Additional AI Brain Brief audit findings — 2026-12-28 (continuation 9)
- AB-109: Coordinator can call Sector Rotation Sidecar with a null session date. The sidecar normalizer then has no publication-date upper bound and admits future-dated items into its material driver list; existing tests cover only a valid as-of date.
- Register now contains 106 logged IDs through AB-109 (IDs 049, 078 and 079 intentionally unused); AB-040 remains withdrawn, leaving 105 active confirmed findings. No production code or tests were changed/run. AB-025 remains decision-gated; AB-030/031/032 remain verification-pending; all other active findings remain OPEN pending consolidated remediation.


| AB-110 | `server.ts` `POST /api/brain/analyze-broker-report` catalyst sidecar enrichment | The endpoint computes `effectiveAsOfDate` for the historical broker-report analysis, but independently attaches `getTopCatalystSidecarForSymbol(requestedSym)` from the current cached sidecar without filtering `publishedAt <= effectiveAsOfDate`. The UI can therefore show a newer catalyst alongside an older as-of report, creating look-ahead context in the 12M broker shadow view. | Resolve the catalyst item against the requested valid as-of date; omit it or label unavailable when no PIT-valid item exists. | Historical as-of date earlier than latest catalyst must not return/display that future-to-cutoff item; current cutoff may show it. |
| AB-111 | `server/brainCoordinator.ts` `debateCandidateInputs.catalystSidecarItems`; `server/shortlistDebatePass.ts` `evaluateShortlistDebateCandidate` fallback; `server.ts` `GET /api/brain/brief` dynamic shortlist fallback | Coordinator passes all current `sidecarSnap.bySymbol[sym]` items into a historical session debate without PIT filtering. In addition, the evaluator's default path calls `getCatalystSidecarForSymbol(symbol)` with no as-of cutoff; the dynamic GET fallback omits `catalystSidecarItems`, so it uses that unfiltered default. The evaluator checks `isBearishWarning`/BULLISH on those raw items without comparing `publishedAt` to candidate `asOfDate`; a later catalyst can create a bear-risk or bull-signal in an earlier debate. | Filter sidecar items by strict valid publication date <= candidate asOfDate in the evaluator itself, and pass only PIT-valid items from the coordinator; fail closed for missing as-of dates. | Future-dated sidecar warning/bullish item is absent in historical debate through both coordinator and GET fallback; PIT-valid item remains; missing date yields no sidecar signal. |

#### Additional AI Brain Brief audit findings — 2026-12-28 (continuation 10)
- AB-110: Historical Broker Report Shadow responses attach the current top catalyst without aligning its publication date to the report's effective as-of date.
- AB-111: Historical Shortlist Debate receives the current Catalyst Sidecar item list without PIT filtering; the evaluator uses those items directly for bullish/bearish signals, so future catalyst context can leak into past debates.
- Register now contains 108 logged IDs through AB-111 (IDs 049, 078 and 079 intentionally unused); AB-040 remains withdrawn, leaving 107 active confirmed findings. No production code or tests were changed/run. AB-025 remains decision-gated; AB-030/031/032 remain verification-pending; all other active findings remain OPEN pending consolidated remediation.


| AB-112 | `server/brokerReportAnalyzer.ts` `analyzeBrokerReportText` PIT status assignment | When a valid reportDate is present but `asOfDate` is missing/invalid, the code sets `pitStatus = 'PIT_VALID'` instead of `DATE_UNAVAILABLE`/unverified. The symbol badge may say `[PIT_UNVERIFIED]`, but the primary PIT status and shadow summary claim valid chronology without any cutoff. | Require a valid calendar asOfDate before returning PIT_VALID; missing/invalid cutoff must remain DATE_UNAVAILABLE and must not be treated as historical verification. | Valid reportDate + null/invalid asOfDate yields DATE_UNAVAILABLE and no PIT_VALID label; valid cutoff with reportDate <= cutoff yields PIT_VALID; future report remains PIT_FUTURE_OR_UNVERIFIED. |

#### Additional AI Brain Brief audit findings — 2026-12-28 (continuation 11)
- AB-112: Broker Report Analyzer marks a dated broker report `PIT_VALID` when its `asOfDate` is absent/invalid; existing missing-date test only covers absent reportDate, not absent cutoff.
- Register now contains 109 logged IDs through AB-112 (IDs 049, 078 and 079 intentionally unused); AB-040 remains withdrawn, leaving 108 active confirmed findings. No production code or tests were changed/run. AB-025 remains decision-gated; AB-030/031/032 remain verification-pending; all other active findings remain OPEN pending consolidated remediation.


| AB-113 | `server/patternMemoryShadow.ts` `isValidStore` / `loadPatternMemoryStore` / `summarizePatternMemoryClusters` | Store validation checks only top-level flags and that `entries` is an array; it does not validate each entry's required fields/types. A syntactically valid JSON store with malformed/null entries passes validation, prevents `.bak` recovery, and can make summary aggregation throw or compute misleading metrics. | Validate every entry against the complete persisted schema (including horizon/outcome/date/metrics/snapshot/guards); reject invalid primary so `readJsonSafe` can recover a valid backup or fail explicitly. | Primary store containing null/malformed entry is rejected; valid `.bak` is loaded; malformed primary plus invalid/missing backup fails explicitly without silently returning empty. |

#### Additional AI Brain Brief audit findings — 2026-12-28 (continuation 12)
- AB-113: Pattern Memory's store validator accepts any `entries` array without validating row shape; malformed JSON records can pass validation, bypass a good `.bak`, and crash or corrupt summary aggregation. Existing tests cover append/dedupe and normal summaries, not malformed row recovery.
- Register now contains 110 logged IDs through AB-113 (IDs 049, 078 and 079 intentionally unused); AB-040 remains withdrawn, leaving 109 active confirmed findings. No production code or tests were changed/run. AB-025 remains decision-gated; AB-030/031/032 remain verification-pending; all other active findings remain OPEN pending consolidated remediation.


| AB-114 | `src/components/BrokerReportPasteCard.tsx` `handleAnalyze` / input edits | A previously successful `result` is not cleared when the user edits symbol, report date, as-of date, or pasted report text, nor when a new analysis attempt begins. If the next attempt fails, the old analysis remains rendered beside the changed inputs, making stale broker conclusions appear to correspond to the new report. | Invalidate/clear the prior result when analysis-relevant inputs change or when a new analysis starts; alternatively retain it only with an explicit analyzed-input snapshot clearly separated from current draft inputs. | After a successful analysis, edit symbol/report text and force a failed request; prior result must not be presented as the current input's analysis. |

#### Additional AI Brain Brief audit findings — 2026-12-28 (continuation 13)
- AB-114: Broker Report Shadow Analyzer retains a prior successful result while analysis inputs are edited or a subsequent analysis fails; old broker conclusions can appear beside a new draft.
- Register now contains 111 logged IDs through AB-114 (IDs 049, 078 and 079 intentionally unused); AB-040 remains withdrawn, leaving 110 active confirmed findings. No production code or tests were changed/run. AB-025 remains decision-gated; AB-030/031/032 remain verification-pending; all other active findings remain OPEN pending consolidated remediation.


| AB-115 | `src/components/BrainDepartmentsPanel.tsx` `handleRunSync` | When no admin token exists, `buildAdminRefreshRequest` returns `useAdminAuth: false`, so the component uses raw `fetch` for the admin-protected `/api/brain/run` endpoint. A 401 is converted to an error message, but `requestAdminUnlock` is never invoked; unlike `authFetch`, this path does not open the unlock flow and the user cannot unlock/retry from the Sync action. | Use `authFetch` for the protected action regardless of current token presence (or explicitly call `requestAdminUnlock` and retry once) while preserving the forced-refresh query behavior. | Clicking Run EOD Brain Sync while logged out opens admin unlock; successful unlock retries once; cancel leaves a clear message; no duplicate sync request. |

#### Additional AI Brain Brief audit findings — 2026-12-28 (continuation 14)
- AB-115: Brain Departments' EOD Sync button uses raw `fetch` when no admin token exists; the 401 path only shows an error and never invokes the admin unlock modal, unlike the shared `authFetch` behavior.
- Register now contains 112 logged IDs through AB-115 (IDs 049, 078 and 079 intentionally unused); AB-040 remains withdrawn, leaving 111 active confirmed findings. No production code or tests were changed/run. AB-025 remains decision-gated; AB-030/031/032 remain verification-pending; all other active findings remain OPEN pending consolidated remediation.


| AB-116 | `server.ts` `POST /api/brain/analyze-broker-report` swing-plan enrichment | The route honors a user-supplied historical `effectiveAsOfDate` for broker-report PIT classification, but if no explicit `swingTradePlan` is supplied it calls `getSwingRadarSummary` without an as-of constraint and attaches the current scanner entry/SL/T1/T2 plan. The response can therefore pair an old broker report with today's swing levels while presenting both in one analysis. | For historical as-of requests, resolve the swing reference plan from matching PIT historical snapshot/session data; if unavailable, leave it unavailable and state that no same-date swing plan exists. Do not silently substitute today's levels. | Historical as-of report receives same-session plan or explicit unavailable; current plan is only attached when its session date matches the requested cutoff. |

#### Additional AI Brain Brief audit findings — 2026-12-28 (continuation 15)
- AB-116: Broker Report Shadow route can pair a historical report/as-of date with current scanner swing Entry/SL/T1/T2 values because the fallback radar request is not constrained to the requested historical session.
- Register now contains 113 logged IDs through AB-116 (IDs 049, 078 and 079 intentionally unused); AB-040 remains withdrawn, leaving 112 active confirmed findings. No production code or tests were changed/run. AB-025 remains decision-gated; AB-030/031/032 remain verification-pending; all other active findings remain OPEN pending consolidated remediation.


#### AI Brain audit cross-reference — 2026-12-28
- AB-099 cross-reference expanded to include Broker Report Analyzer's independent shape-only `cleanAsOfDate` gate, so the same invalid-calendar-date cutoff root cause is tracked at both the shared normalizer and its Broker Report caller.


| AB-117 | `server/slPostMortemTagger.ts` `buildSlPostMortemInputFromHistory` | The SL post-mortem history helper filters only by valid date `<= slDate`, then uses the first matching date row and immediately preceding array row. It does not select verified EQ series or remove zero-volume/no-trade carry-over rows before deriving the SL-day OHLC and previous close; mixed-series or no-trade rows can therefore distort GAP_DOWN/wick/liquidity evidence in Brain's post-mortem. | Reuse the canonical verified EQ/traded-session history selector before selecting SL-day and prior-session bars; require a unique valid EQ SL bar and prior traded session, otherwise mark evidence unavailable. | Mixed EQ/BE/BZ rows and zero-volume carryovers do not affect SL-day or previous-close inputs; absent verified EQ bar yields unavailable evidence; valid EQ pair remains unchanged. |

#### Additional AI Brain Brief audit findings — 2026-12-28 (continuation 16)
- AB-117: SL Post-Mortem's history helper uses raw date-sorted rows without verified EQ-series/traded-session selection when deriving the SL-day bar and previous close; mixed-series or no-trade rows can distort its diagnostic evidence.
- Register now contains 114 logged IDs through AB-117 (IDs 049, 078 and 079 intentionally unused); AB-040 remains withdrawn, leaving 113 active confirmed findings. No production code or tests were changed/run. AB-025 remains decision-gated; AB-030/031/032 remain verification-pending; all other active findings remain OPEN pending consolidated remediation.


#### AI Brain audit cross-reference — 2026-12-28
- AB-111 expanded to include the dynamic `/api/brain/brief` fallback: because it omits `catalystSidecarItems`, `evaluateShortlistDebateCandidate` loads the current sidecar itself and also lacks an as-of filter. Both coordinator and request-time fallback paths are affected by the same evaluator-side PIT gap.
| AB-118 | `server/brainDepartments.ts` `readDeskJson` / `appendRolling` across five desk writers | The reader accepts any parseable non-array object as a typed desk snapshot without validating required fields or nested arrays. A structurally malformed but valid JSON primary (for example `rollingHistory: {}`) is accepted; the next session's `appendRolling(...).filter(...)` throws and can abort Brain desk processing instead of recovering a valid `.bak` or safely rebuilding. | Add per-desk runtime schema validation before returning persisted state; reject malformed primary, recover a valid backup, and avoid silently treating malformed state as a valid snapshot. | For each desk, malformed-but-parseable primary plus valid backup recovers backup; malformed primary and backup fail safely/rebuild without `.filter` crash; valid snapshots retain existing rolling history and idempotency. |


#### Additional AI Brain Brief audit findings — 2026-12-28 (continuation 17)
- AB-118: `readDeskJson` accepts structurally malformed but syntactically valid desk JSON as a typed snapshot. A wrong-type `rollingHistory` reaches `appendRolling` and can throw on `.filter`, interrupting desk processing; this is distinct from AB-020's missing backup recovery because a valid JSON object bypasses parse-error recovery entirely.
- Register now contains 115 logged IDs through AB-118 (IDs 049, 078 and 079 intentionally unused); AB-040 remains withdrawn, leaving 114 active confirmed findings. No production code or tests were changed/run in this pass. AB-025 remains decision-gated; AB-030/031/032 remain verification-pending; all other active findings remain OPEN pending consolidated remediation.


| AB-119 | `server/brainDepartments.ts` five desk writers; `server/brainCoordinator.ts` `runSilentBrainCoordinator` | When the current `sessionDate` is empty, the coordinator still runs all five desk builders with newly loaded inputs. Each desk recomputes metrics and writes a fresh `lastUpdatedUtc`, but preserves the previous `lastProcessedSessionDate` via `sessionDate || existing?.lastProcessedSessionDate`; the top-level Brain Brief does the same with `sessionDate || previousBrief.lastProcessedSessionDate`. The result can therefore contain newly recomputed/current-input metrics and timestamps while claiming the prior market session date, without a clear unavailable-session status. | Fail closed for session-dependent processing when the current session date is missing/invalid: do not rewrite desk/brief snapshots as if they belong to the previous session. Return the last valid snapshot unchanged or explicitly mark the new result as session-date unavailable without reusing the old date as its provenance. | With existing snapshots for session D1 and input sessionDate empty, run coordinator; verify no desk/brief is rewritten with refreshed metrics/timestamps labeled D1. Verify an explicit unavailable state or unchanged prior snapshot; verify valid D2 still advances normally and same-session idempotency remains intact. |

#### Additional AI Brain Brief audit findings — 2026-12-28 (continuation 18)
- AB-119: Missing current `sessionDate` does not stop coordinator/desk writes. Five desks recompute metrics and update timestamps while retaining the previous processed date; top-level brief likewise retains previous session date, creating misleading date provenance.
- Register now contains 116 logged IDs through AB-119 (IDs 049, 078 and 079 intentionally unused); AB-040 remains withdrawn, leaving 115 active confirmed findings. No production code or tests were changed/run in this pass. AB-025 remains decision-gated; AB-030/031/032 remain verification-pending; all other active findings remain OPEN pending consolidated remediation.


### AB-120 — Coordinator session date can diverge from Radar Logbook source window
- **Affected files/call-sites:** `server/brainCoordinator.ts` `defaultLoadBrainInputs()` (sessionDate fallback at `ctx.latestDate || swingRadar.refDateIso`; Logbook receives only `ctx.latestDate`); `server/radarLogbook.ts` `buildRadarLogbook()` (windowEndDate falls back to latest persisted snapshot date when latestDate/sessionDates are empty).
- **Root cause:** The coordinator can derive a non-empty sessionDate from Swing Radar while the validated Bhavcopy context has no latestDate/sessionDates. The Logbook independently falls back to older persisted snapshot dates. Desk snapshots can therefore be labeled with the coordinator's newer sessionDate while their Radar Logbook evidence window ends on an older date.
- **Impact:** AI Brain departments may compare or summarize Logbook observations as if they belong to a newer market session, creating inconsistent date provenance across the Brief and its Radar-derived desks.
- **Required fix:** Resolve one authoritative validated market-session date for both coordinator and Logbook. If validated source date is unavailable, do not promote Swing Radar's display/reference date into a processed session; mark the run/source unavailable or preserve the prior snapshot without relabeling. Surface the Logbook window end separately where useful.
- **Regression test:** With no validated Bhavcopy latestDate/sessionDates but older persisted T1/T2 snapshots and a non-empty Swing Radar refDateIso, assert the coordinator does not stamp desks with the Swing Radar date while Logbook windowEndDate remains old. With matching validated latestDate, assert both dates align and same-session idempotency remains.
- **Status:** OPEN — audit finding only; no production code or tests changed.


### AB-121 — Missing footprint as-of date is silently replaced with coordinator session date
- **Affected files/call-sites:** `server/brainDepartments.ts` `runStrategyDiscoveryDesk()`, especially `footprintAsOfDate` resolution and `isSameDayFootprint()` checks used by High-Delivery Accumulation and VCP/contraction candidate selection.
- **Root cause:** `footprintAsOfDate` is set to `params.footprint?.asOfDate || sessionDate`. When a footprint snapshot exists but its own `asOfDate` is missing/blank, the current coordinator session date is substituted and then treated as proof that the footprint records belong to that session. The same fallback also permits the extra contraction-symbol path when `footprintAsOfDate === sessionDate`.
- **Impact:** An undated or stale cached institutional-footprint snapshot can be treated as same-session evidence in Strategy Discovery, allowing its accumulation/contraction records to qualify historical/current-session hypotheses without a verifiable footprint date. This is distinct from AB-010's FII/DII cache timestamp loss and AB-011's bulk-deal provenance window.
- **Required fix:** Do not infer footprint provenance from the coordinator session date. Require a valid explicit `footprint.asOfDate` equal to the relevant cutoff before using footprint records as PIT evidence; otherwise exclude footprint-backed qualification and surface the evidence as unavailable/undated.
- **Regression test:** Provide a footprint with qualifying accumulation/contraction records but null/blank/invalid `asOfDate` and a valid current `sessionDate`; assert those records do not qualify High-Delivery Accumulation or extra contraction candidates. With explicit matching footprint date, assert existing qualification remains; with a different date, assert exclusion.
- **Status:** OPEN — audit finding only; no production code or tests changed.


#### Additional AI Brain Brief audit findings — 2026-12-28 (continuation 19)
- AB-121: Strategy Discovery substitutes the coordinator session date when the Institutional Footprint snapshot has no explicit `asOfDate`, then treats its records as same-session PIT evidence for accumulation/contraction hypotheses.
- Register now contains 118 logged IDs through AB-121 (IDs 049, 078 and 079 intentionally unused); AB-040 remains withdrawn, leaving 117 active confirmed findings. No production code or tests were changed/run in this pass. AB-025 remains decision-gated; AB-030/031/032 remain verification-pending; all other active findings remain OPEN pending consolidated remediation.


### AB-122 — Sector Watch records fetch timestamp as the live sector data as-of date
- **Affected files/call-sites:** `server/brainDepartments.ts` `runSectorWatchDesk()` live-sector branch (`feedAsOf = params.liveSectorSnapshot.fetchedAtUtc`); source field available in `server/services/liveSectorFeedService.ts` response construction as `lastMarketDateIst`.
- **Root cause:** The live-sector response separately carries `fetchedAtUtc` (when the response was retrieved) and `lastMarketDateIst` (the market-data session date). Sector Watch stores the fetch timestamp in the field named `feedAsOf` and inserts it into the finding text as “as of”, discarding the actual market-data date.
- **Impact:** When the market is closed or live quotes fall back to a prior verified close, the desk can present a current fetch timestamp as though the sector observations themselves are current-session data. This obscures stale/previous-session market provenance and makes comparisons with EOD session data misleading.
- **Required fix:** Preserve both timestamps distinctly: use the validated `lastMarketDateIst` as the market-data as-of date and retain `fetchedAtUtc` separately as retrieval time. If the source market date is unavailable, mark the market-data date unavailable rather than substituting fetch time.
- **Regression test:** Supply a live-sector snapshot with `fetchedAtUtc` on D2 and `lastMarketDateIst` on D1; assert Sector Watch reports D1 as data as-of and D2 only as fetched-at. Missing `lastMarketDateIst` must not report D2 as the market-data date; EOD fallback continues to use the validated session date.
- **Status:** OPEN — audit finding only; no production code or tests changed.


#### Additional AI Brain Brief audit findings — 2026-12-28 (continuation 20)
- AB-122: Sector Watch writes the live feed retrieval timestamp into `feedAsOf` and its “as of” finding, despite the source separately exposing `lastMarketDateIst`; a post-close fetch can therefore make prior-session sector observations appear current.
- Register now contains 119 logged IDs through AB-122 (IDs 049, 078 and 079 intentionally unused); AB-040 remains withdrawn, leaving 118 active confirmed findings. No production code or tests were changed/run in this pass. AB-025 remains decision-gated; AB-030/031/032 remain verification-pending; all other active findings remain OPEN pending consolidated remediation.


### AB-123 — Strategy Discovery qualifies current-session hypotheses with an unverified live-sector market date
- **Affected files/call-sites:** `server/brainDepartments.ts` `runStrategyDiscoveryDesk()`, live-sector `sectorMetrics` construction and its use by `highDeliveryRows` / `defensiveRows`; source provenance field `LiveSectorRotationResponse.lastMarketDateIst` (also used by Sector Watch).
- **Root cause:** Strategy Discovery accepts any `liveSectorSnapshot.available` snapshot and builds the current sector ranking from its items without verifying that the snapshot's `lastMarketDateIst` equals the authoritative `sessionDate`. The row-level `isSameDaySession(cutoffDate)` check only compares the logbook row cutoff with the coordinator date; it does not prove the sector feed itself belongs to that date.
- **Impact:** A cached prior-session sector ranking can be used as if it were current-session evidence when qualifying High-Delivery Accumulation and Defensive Rotation hypotheses. This can create false current-session strategy samples or candidate symbols even though the live sector data is stale. This is a distinct Strategy Discovery qualification path from AB-122, which records the same fetch-vs-market-date provenance error in the Sector Watch snapshot/finding text.
- **Required fix:** For current-session qualification, require a valid explicit live-sector `lastMarketDateIst` equal to the authoritative `sessionDate`; otherwise do not use that live snapshot as current-session sector evidence. Keep the historical-row PIT fallback behavior unchanged and expose sector evidence as unavailable/stale where relevant. Do not substitute `fetchedAtUtc` for the market date.
- **Regression test:** Provide `sessionDate=D2`, a logbook row cutoff D2, and an available live-sector snapshot with `lastMarketDateIst=D1`; assert its sector ranking cannot qualify current-session High-Delivery Accumulation or Defensive Rotation. With `lastMarketDateIst=D2`, preserve current qualification; with missing/invalid market date, fail closed. Historical rows continue to use their stored PIT tags.
- **Status:** OPEN — audit finding only; no production code or tests changed.


#### Additional AI Brain Brief audit findings — 2026-12-28 (continuation 21)
- AB-123: Strategy Discovery's current-session sector ranking does not validate the live snapshot's `lastMarketDateIst` against the coordinator session date. Stale prior-session sector data can therefore qualify current-session High-Delivery Accumulation and Defensive Rotation hypotheses; this is distinct from AB-122's Sector Watch reporting defect.
- Register now contains 120 logged IDs through AB-123 (IDs 049, 078 and 079 intentionally unused); AB-040 remains withdrawn, leaving 119 active confirmed findings. No production code or tests were changed/run in this pass. AB-025 remains decision-gated; AB-030/031/032 remain verification-pending; all other active findings remain OPEN pending consolidated remediation.


### AB-124 — Live Sector Feed fabricates market-data date from market-session calendar when source timestamps are absent
- **Affected file/call-site:** `server/services/liveSectorFeedService.ts` `getLiveSectorRotationDashboard()`, final `LiveSectorRotationResponse.lastMarketDateIst` assignment.
- **Root cause:** The service first tries to derive `lastMarketDateIst` from Yahoo Nifty/index `regularMarketTime` or constituent quote `marketDateIst`, but if all source timestamps are missing it falls back to `session.sessionDateIst`. The session calendar date is not evidence that the fetched NSE/Yahoo/constituent prices actually belong to that date.
- **Impact:** A feed can expose an apparently authoritative market-data date even though none of its underlying price sources supplied a market timestamp. Downstream Sector Watch and Strategy Discovery can treat undated data as current-session evidence; AB-122/AB-123 cover downstream consumers, while this finding records the independent source-layer provenance fabrication.
- **Required fix:** Preserve source-derived market date only. If no source timestamp is available, return `lastMarketDateIst: null` (and mark date provenance unavailable); keep `fetchedAtUtc` and session-window metadata separately. Do not substitute the calendar/session date as a market-data date.
- **Regression test:** Stub all Yahoo `regularMarketTime` values and constituent `marketDateIst` values as absent while the session calendar has D2; assert response `lastMarketDateIst` is null. With a source-provided D1 timestamp, return D1 even if session calendar is D2. Confirm downstream current-session qualification fails closed for null/mismatching dates.
- **Status:** OPEN — audit finding only; no production code or tests changed.

#### Additional AI Brain Brief audit findings — 2026-12-28 (continuation 22)
- AB-124: Live Sector Feed service falls back to `session.sessionDateIst` when all upstream quote/index timestamps are absent, fabricating a market-data date from the calendar. This source-layer defect is distinct from AB-122's Sector Watch display/provenance handling and AB-123's Strategy Discovery qualification check.
- Register now contains 121 logged IDs through AB-124 (IDs 049, 078 and 079 intentionally unused); AB-040 remains withdrawn, leaving 120 active confirmed findings. No production code or tests were changed/run in this pass. AB-025 remains decision-gated; AB-030/031/032 remain verification-pending; all other active findings remain OPEN pending consolidated remediation.

### AB-125 — Sector Rotation Sidecar labels an unvalidated live sector snapshot with the current Brain session date
- **Affected file/call-site:** `server/brainCoordinator.ts` call to `buildSectorRotationSidecarFromSources()`; `server/sectorRotationSidecar.ts` live-snapshot branch in `buildSectorRotationSidecarFromSources()`.
- **Root cause:** Coordinator passes `asOfDate: sessionDate` alongside `inputs.liveSectorSnapshot`; the sidecar selects the live branch whenever `available` is true and items exist, but does not require the snapshot's explicit `lastMarketDateIst` to be valid and equal to the report `asOfDate`. It then returns a report stamped with the coordinator's current session date while its sector price/relative-strength values may belong to an older session or have no source market date.
- **Impact:** Sector Rotation Sidecar and its Gemini/deterministic brief summaries can present stale sector leadership/weakness as current-session evidence. This is a distinct consumer from AB-122 Sector Watch and AB-123 Strategy Discovery; AB-124 addresses the producer's fabricated date fallback.
- **Required fix:** Before using live sector rows for a session-dated sidecar, require valid `liveSectorSnapshot.lastMarketDateIst === asOfDate`; otherwise do not use those live rows as current-session evidence and fall back only to a clearly dated/validated EOD sector snapshot or mark live sector metrics unavailable. Preserve retrieval time separately.
- **Regression test:** With report/session D2 and available live snapshot dated D1, assert stale live sector values are not used or represented as D2; with D2 snapshot, live branch is used; with missing/invalid market date, fail closed to validated EOD fallback/unavailable. Assert report `asOfDate` never implies the rejected live snapshot is D2.
- **Status:** OPEN — audit finding only; no production code or tests changed.

#### Additional AI Brain Brief audit findings — 2026-12-28 (continuation 23)
- AB-125: Sector Rotation Sidecar consumes `available` live-sector data without matching its `lastMarketDateIst` to the coordinator's `asOfDate`; stale live sector values can be relabeled as current in the sidecar/brief. Separate consumer path from AB-122/123.
- Register now contains 122 logged IDs through AB-125 (IDs 049, 078 and 079 intentionally unused); AB-040 remains withdrawn, leaving 121 active confirmed findings. No production code or tests were changed/run in this pass. AB-025 remains decision-gated; AB-030/031/032 remain verification-pending; all other active findings remain OPEN pending consolidated remediation.


### AB-126 — Typed Catalyst News normalization drops valid fallback publication timestamps when the preferred field is malformed
- **Affected file/call-site:** `server/sectorRotationSidecar.ts` `normalizeTypedNewsSentiment()`, publication-date selection passed to `extractStrictIsoDate()`.
- **Root cause:** The expression `raw.publishedAt ?? raw.publishedAtUtc ?? raw.date ?? raw.publishedIstLabel` selects the first non-null field before validating it. If `publishedAt` is present but blank, malformed, or an impossible date, the valid `publishedAtUtc`, `date`, or `publishedIstLabel` fallback is never examined; `extractStrictIsoDate()` returns null and the otherwise dateable news item is excluded.
- **Impact:** Legitimate Catalyst items can disappear from Sector Rotation sentiment, top catalyst drivers, and sector warning counts even though a valid alternate timestamp is present. This is a field-fallback/coverage defect, distinct from AB-109's missing/invalid report cutoff behavior and AB-099's cutoff validation.
- **Required fix:** Validate each supported publication-date candidate independently in the documented precedence order and select the first valid calendar timestamp; only exclude the item when every candidate is invalid or absent. Preserve the selected source timestamp semantics and do not invent a date.
- **Regression test:** Supply an invalid non-null `publishedAt` with a valid `publishedAtUtc`; assert the item is retained with the UTC-derived IST date. Repeat with blank `publishedAt` plus valid `date`, and all-invalid candidates; assert only the all-invalid item is excluded. Confirm a valid preferred `publishedAt` still wins.
- **Status:** OPEN — audit finding only; no production code or tests changed.


### AB-127 — UTC timestamp strings are truncated to their UTC calendar date instead of converted to IST
- **Affected file/call-site:** `server/sectorRotationSidecar.ts` `extractStrictIsoDate()`, used by `normalizeTypedNewsSentiment()` for Catalyst and announcement publication timestamps.
- **Root cause:** The initial regex accepts any ISO date followed by `T` or whitespace and immediately returns the date prefix. Thus a timestamp such as `2026-12-27T20:00:00Z` is treated as `2026-12-27`, although its Indian Standard Time calendar date is `2026-12-28`. The timezone-aware `Date.parse()`/ `toIstDateIso()` conversion is bypassed for normal ISO datetime strings.
- **Impact:** Late-evening UTC announcements can be assigned to the wrong Indian trading/news date, causing incorrect as-of exclusion, 5D/20D sentiment windows, and displayed catalyst chronology. This is distinct from AB-126's invalid-preferred-field fallback.
- **Required fix:** Treat date-only values as calendar dates, but parse timestamp values with their timezone and convert them through `toIstDateIso()` before PIT comparison. Define explicit handling for timestamps without timezone rather than silently assuming UTC.
- **Regression test:** `2026-12-27T20:00:00Z` resolves to IST date `2026-12-28`; a timestamp before the IST date boundary resolves to the prior IST date; date-only `2026-12-27` remains unchanged; malformed timestamps are rejected.
- **Status:** OPEN — audit finding only; no production code or tests changed.


### AB-128 — Shortlist catalyst date-only parser normalizes impossible calendar dates
- **Affected file/call-site:** `server/shortlistCatalystNormalizer.ts` `parseCatalystDate()`, used by `isPublishedOnOrBeforeAsOfDate()` and `computeEventAgeHours()`.
- **Root cause:** The date-only branch matches `YYYY-MM-DD` and immediately constructs a Date with `Date.UTC(yy, mm - 1, dd, ...)` without validating that the original year/month/day is a real calendar date. JavaScript normalizes impossible values (for example, February 31) into a date in the following month instead of rejecting them.
- **Impact:** Malformed source publication dates can be silently transformed into different valid dates, corrupting PIT inclusion/exclusion and event-age calculations. This is distinct from AB-099, which concerns validation of the as-of cutoff string, and AB-127, which concerns UTC timestamp-to-IST date conversion in the Sector Rotation parser.
- **Required fix:** Validate date-only components against the actual calendar before constructing the EOD-IST Date; reject impossible dates and retain valid leap-day behavior.
- **Additional audit coverage:** The same unchecked `Date.UTC()` normalization exists in the `YYYY-MM-DD ... IST/+05:30`, `DD-MMM-YYYY` (NSE), and `DD/MM/YYYY` branches of `parseCatalystDate()`. Validate calendar components in every manually parsed date format before constructing a Date; do not let JavaScript roll impossible dates into another month/year.
- **Regression test:** Reject `2026-02-31`, `2026-13-01`, and `2026-04-31` in date-only and all applicable timestamp/NSE/slash formats; accept `2024-02-29`; verify malformed dates fail closed in `isPublishedOnOrBeforeAsOfDate()` and return null from `computeEventAgeHours()`.
- **Status:** OPEN — audit finding only; no production code or tests changed.


### AB-129 — Market announcement date parser normalizes impossible NSE/slash dates
- **Affected file/call-site:** `server/services/marketAnnouncementFeed.ts` exported `parseFlexibleDate()`, consumed by announcement normalization and official BSE RSS parsing.
- **Root cause:** The NSE `DD-MMM-YYYY` and slash `DD/MM/YYYY` branches pass parsed components directly to `Date.UTC()` without validating calendar-day/month ranges (or time component ranges). JavaScript normalizes impossible values instead of rejecting them; the regexes also accept a valid-looking prefix with trailing unparsed text.
- **Impact:** Malformed exchange/RSS publication timestamps can be converted into different valid dates and then influence announcement recency, decay weights, PIT filters and Brain Desk news chronology.
- **Required fix:** Strictly validate all date and time components, require complete format consumption for recognized formats, and return null for impossible values before Date construction. Preserve legitimate source formats and their existing IST interpretation.
- **Regression test:** Reject `31-Feb-2026`, `32-Jan-2026`, `31/04/2026`, month 13, hour 25, minute 60, and valid date followed by junk; accept leap-day `29-Feb-2024` and valid NSE/slash timestamps with expected IST instant.
- **Status:** OPEN — audit finding only; no production code or tests changed.


### AB-130 — Live Risk Watch announcements are stored under the prior market-session history label
- **Affected file/call-site:** `server/brainCoordinator.ts` `defaultLoadBrainInputs({ refreshRiskWatch: true })` sets `riskWatchAsOfDate` to current IST calendar date while `sessionDate` remains `ctx.latestDate || swingRadar.refDateIso`; then `runSilentBrainCoordinator()` passes both to `runSectorWatchDesk()`. In `server/brainDepartments.ts`, `runSectorWatchDesk()` filters announcements by `announcementAsOfDate` but writes `announcementRiskCount` into `rollingHistory` keyed by `sessionDate` and stamps `lastProcessedSessionDate: sessionDate`.
- **Root cause:** The announcement observation cutoff and the historical session label are allowed to differ, but the snapshot/history schema does not preserve the separate risk-watch observation date. A forced live refresh can therefore combine current-calendar-day announcements with an older latest market-session date.
- **Impact:** Sector Watch history can attribute newer announcements/risk counts to the previous EOD market session. Trend comparisons and later audit/research can treat the count as if it were known on the labelled session date, creating chronology/provenance ambiguity.
- **Required fix:** Preserve the actual announcement/risk-watch as-of date separately in the snapshot and rolling-history record, or prevent current-date refresh results from being appended under an earlier market-session label. Keep the live Risk Watch display behavior while making the observation date explicit; do not change scanner rules.
- **Regression test:** With market session D1 and refreshRiskWatch date D2, include a D2 announcement; assert the live risk view may show it but no D1 history row claims it as D1-known. Verify D1-only input remains D1, and D2 market session records D2 consistently.
- **Status:** OPEN — audit finding only; no production code or tests changed.


### AB-131 — Pattern Memory ingest accepts impossible as-of dates and can widen the requested PIT cutoff
- **Affected file/call-site:** `server.ts` POST `/api/brain/pattern-memory/ingest`, `requestedAsOf` / `maxAsOfDate`; downstream `server/patternMemoryShadow.ts` `normalizePatternMemoryEntry()` validates `options.maxAsOfDate` and silently substitutes `PATTERN_MEMORY_DEFAULT_MAX_AS_OF` when it is invalid.
- **Root cause:** The route accepts `body.asOfDate` using only the shape regex `YYYY-MM-DD`, then compares it lexicographically with `latestAllowed`. Impossible dates such as `2026-02-31` pass the regex and may be selected as the requested cutoff. The downstream normalizer rejects that cutoff but replaces it with the broader default maximum date instead of rejecting the ingest request/cutoff.
- **Impact:** A caller-specified historical cutoff can be silently widened; entries later than the requested cutoff may be admitted into append-only Pattern Memory. FROM_DISK selection may also receive an impossible cutoff. This is distinct from AB-099 (shortlist event cutoff validation), AB-128/129 (source date parser normalization), and AB-113 (store structural validation).
- **Required fix:** Validate both requested and latest-allowed dates as real ISO calendar dates before comparison; reject an explicitly supplied invalid date with HTTP 400 (or fail closed without widening). Ensure downstream invalid maxAsOfDate is not silently replaced with a later default when used as an explicit security/PIT boundary.
- **Regression test:** With latestAllowed `2026-12-28`, reject `2026-02-31`, `2026-13-01`, and malformed values; accept `2024-02-29`; for valid cutoff `2026-02-27`, reject entries dated `2026-02-28` and later in ENTRIES mode and exclude them in FROM_DISK mode. Verify invalid cutoff never falls back to the broader default.
- **Status:** OPEN — audit finding only; no production code or tests changed.


### AB-132 — Pattern Memory entry date-prefix parser accepts trailing garbage as a valid PIT date
- **Affected file/call-site:** `server/patternMemoryShadow.ts` local `extractIsoDatePrefix()`, used for `sessionDate`, `publishedAt`, and `exitDate` in `normalizePatternMemoryEntry()`.
- **Root cause:** The parser matches only the leading `YYYY-MM-DD` substring and validates that prefix, but never validates the remaining input. Strings such as `2026-11-10NOT-A-DATE` or malformed timestamp suffixes are accepted as if they were valid dates.
- **Impact:** Malformed session/publication/exit date values can enter append-only Pattern Memory and pass PIT checks using only their prefix. This weakens source-date provenance and can make an invalid publication timestamp appear PIT-verified relative to the session date. Distinct from AB-131, which concerns request-level maxAsOfDate validation and cutoff widening.
- **Required fix:** Require exact date-only input or a fully validated supported timestamp suffix; reject arbitrary trailing text and malformed timezone/time components. Preserve valid ISO date-only and supported ISO timestamp forms.
- **Regression test:** Reject `2026-11-10junk`, `2026-11-10T25:00:00Z`, and malformed timezone suffixes for sessionDate/publishedAt/exitDate; accept `2026-11-10` and valid ISO timestamps, while retaining existing future-PIT rejection.
- **Status:** OPEN — audit finding only; no production code or tests changed.


### Audit register status — after AB-132
- Register contains **129 logged findings through AB-132**; IDs AB-049, AB-078 and AB-079 are intentionally unused. AB-040 is withdrawn, leaving **128 active confirmed findings**.
- AB-025 remains decision-gated. AB-030/031/032 remain verification-pending. All other active findings remain OPEN pending consolidated remediation.
- This pass changed only `AUDIT_PROGRESS.md`; no production source or tests were changed or run. PR #198 remains subject to separate current-state verification; no merge, AI Studio sync, or publish is claimed.


### AB-133 — Pattern Memory historical builder admits impossible dates from Bhavcopy filenames
- **Affected file/call-site:** `server/patternMemoryShadow.ts` `buildResolvedPatternMemoryFromDiskReadOnly()`, `sec_bhavdata_full_DDMMYYYY.csv` filename parsing into `iso` and `bhavFiles`.
- **Root cause:** The builder rearranges the filename's day/month/year components into an ISO-shaped string and only compares it lexicographically with `maxAsOfDate`; it does not call `isValidIsoCalendarDateFast()` on the constructed date. A filename such as `sec_bhavdata_full_31022026.csv` can therefore enter the chronological Bhavcopy index as `2026-02-31`.
- **Impact:** Impossible dates can enter `bhavDates`, symbol histories, horizon indexing and forward outcome windows. This can distort session offsets and Pattern Memory's historical outcome attribution. Distinct from AB-051/052/053/059/060, which concern other history/date validators and consumers.
- **Required fix:** Validate the constructed ISO date with the shared calendar validator before adding a Bhavcopy file; skip and count invalid filenames without allowing them into any session index.
- **Regression test:** A directory containing valid files plus `31022026`, `32122026`, and valid leap-day `29022024` filenames must include only real dates; verify invalid files cannot shift T+5/T+10/T+21 horizon indices.
- **Status:** OPEN — audit finding only; no production code or tests changed.

### AB-134 — Pattern Memory historical builder mixes EQ and BE rows when constructing per-symbol session history
- **Affected file/call-site:** `server/patternMemoryShadow.ts` `buildResolvedPatternMemoryFromDiskReadOnly()`, Bhavcopy row parser (`series === 'EQ' || series === 'BE'`) and `histBySym` population.
- **Root cause:** Both EQ and BE rows are appended into the same per-symbol history array without selecting one canonical expected series or deduplicating by symbol/date. The later `findIndex(date)` and `eIdx + horizonDays` logic counts array rows, not unique trading sessions.
- **Impact:** Where a symbol has both series rows, a same-date duplicate can shift T+5/T+10/T+21 offsets and contaminate entry/exit prices or outcome metrics. This is a Pattern Memory builder call path, distinct from AB-046/054/072/082 where other modules omit expected-series selection.
- **Required fix:** Define and enforce a deterministic eligible series policy for Pattern Memory (prefer the canonical EQ row when present; use BE only under an explicit safe fallback policy), and guarantee one row per symbol per market date before calculating horizons.
- **Regression test:** Supply EQ and BE rows for the same symbol/date with deliberately different prices plus subsequent sessions; assert exactly one canonical row per date and horizon exits occur on the intended unique trading-session date. Cover BE-only fallback if supported.
- **Status:** OPEN — audit finding only; no production code or tests changed.

### AB-135 — Pattern Memory historical builder includes zero-volume and no-trade rows in horizon windows
- **Affected file/call-site:** `server/patternMemoryShadow.ts` `buildResolvedPatternMemoryFromDiskReadOnly()`, Bhavcopy parser and `histBySym` / `fwdBars` horizon construction.
- **Root cause:** The parser reads quantity and trades but admits a row after checking only that close is finite and positive. It does not require positive traded quantity/trades or otherwise exclude no-trade carry-over rows before appending to `histBySym`; horizon offsets and MAE windows then count those rows as sessions.
- **Impact:** T+5/T+10/T+21 outcome windows may mature early or use stale carry-over closes/lows; forward return and MAE can be misattributed to the wrong number of actual trading sessions. Distinct consumer path from AB-063/064/065/066/073/083/092, which record no-trade window defects in other modules.
- **Required fix:** Apply a documented valid-trading-session predicate before adding rows to Pattern Memory history (positive quantity/trades and valid session/series evidence); keep insufficient horizon history unavailable rather than counting carry-over rows.
- **Regression test:** Insert zero-quantity/zero-trade rows between valid sessions; assert they do not advance T+5/T+10/T+21 maturity or affect exit close/MAE, while valid positive-volume sessions retain existing outcomes.
- **Status:** OPEN — audit finding only; no production code or tests changed.


### Audit register status — after AB-135
- Register contains **132 logged findings through AB-135**; IDs AB-049, AB-078 and AB-079 are intentionally unused. AB-040 is withdrawn, leaving **131 active confirmed findings**.
- AB-025 remains decision-gated. AB-030/031/032 remain verification-pending. All other active findings remain OPEN pending consolidated remediation.
- This pass changed only `AUDIT_PROGRESS.md`; no production source or tests were changed or run. PR #198 remains open/unmerged; no AI Studio sync or publish is claimed.


### AB-136 — Pattern Memory silently drops an invalid supplied exitDate instead of rejecting the entry
- **Affected file/call-site:** `server/patternMemoryShadow.ts` `normalizePatternMemoryEntry()`, `exitDateRaw` parsing and validation.
- **Root cause:** When a non-empty `input.exitDate` is supplied, `extractIsoDatePrefix()` may return null for an invalid date. The subsequent chronology check runs only when `exitDateRaw` is truthy, so the invalid supplied value is silently converted to a null exitDate and the entry is still accepted.
- **Impact:** An entry with a claimed resolved exit date such as an impossible date or malformed timestamp can enter Pattern Memory without preserving or rejecting that invalid resolution chronology. This is distinct from AB-132, which concerns the parser accepting a valid date prefix with trailing garbage; this finding concerns the caller failing to reject a non-empty value when parsing returns null.
- **Required fix:** Distinguish omitted/null/empty exitDate from a supplied non-empty value. If supplied, require successful full date/timestamp parsing and enforce `sessionDate <= exitDate <= maxAsOfDate`; otherwise reject with an explicit invalid-exit-date reason.
- **Regression test:** Omitted/null exitDate remains supported if contract allows; non-empty `2026-02-31`, `2026-11-10junk`, and malformed timestamps are rejected; valid exitDate before session or after maxAsOfDate is rejected; valid in-range date is retained.
- **Status:** OPEN — audit finding only; no production code or tests changed.

### Audit register status — after AB-136
- Register contains **133 logged findings through AB-136**; IDs AB-049, AB-078 and AB-079 are intentionally unused. AB-040 is withdrawn, leaving **132 active confirmed findings**.
- AB-025 remains decision-gated. AB-030/031/032 remain verification-pending. All other active findings remain OPEN pending consolidated remediation.
- This pass changed only `AUDIT_PROGRESS.md`; no production source or tests were changed or run. PR #198 remains open/unmerged; no AI Studio sync or publish is claimed.


### AB-137 — Pattern Memory disk builder trusts unvalidated daily snapshot row collections and can abort on malformed JSON structure
- **Affected file/call-site:** `server/patternMemoryShadow.ts` `buildResolvedPatternMemoryFromDiskReadOnly()`, `t1_t2_daily_snapshots.json` read via `readJsonSafe()`, `snaps[sessionDate]` consumed in both tracked-symbol collection and candidate generation.
- **Root cause:** The snapshot file is parsed without a runtime validator. The builder assumes `snapshotsByDate` is a record whose every date value is an iterable array of row objects. A syntactically valid JSON file with `snapshotsByDate: { "2026-11-10": { "symbol": "ABC" } }`, a string/null row, or a wrong top-level shape can pass `readJsonSafe()` and later throw during `for...of` or row property access.
- **Impact:** One malformed daily snapshot partition can abort the entire read-only Pattern Memory build and return an ingest API error, preventing otherwise valid historical sessions from being processed. It can also make data corruption appear as a generic ingest failure. Distinct from AB-113 (Pattern Memory persisted store schema/backup validation) and AB-118 (Brain desk JSON schema validation).
- **Required fix:** Validate the snapshot document and each date partition at ingestion/read boundary. Reject or safely skip malformed partitions with an explicit diagnostic count/reason; never let one bad date partition crash processing of all valid dates. Validate row object shape and required symbol field before use.
- **Regression test:** Build from a snapshot file containing valid date arrays plus one object-valued partition, one null row and one malformed row; valid partitions still produce expected candidates, malformed partitions are skipped and counted. Wrong top-level `snapshotsByDate` shape returns a safe empty/unavailable result rather than throwing.
- **Status:** OPEN — audit finding only; no production code or tests changed.

### AB-138 — Pattern Memory NIFTY regime calculation counts duplicate dates and accepts non-positive benchmark closes
- **Affected file/call-site:** `server/patternMemoryShadow.ts` `buildResolvedPatternMemoryFromDiskReadOnly()`, `nifty50_benchmark_cache.json` `niftyBars` normalization and 20-row regime SMA.
- **Root cause:** Benchmark rows are filtered only by valid date, cutoff and `Number.isFinite(close)`; zero/negative closes are admitted, and multiple rows for the same date are not deduplicated. The regime loop then treats each row as a separate observation and calculates a nominal 20-session average over 20 rows, which may represent fewer than 20 distinct market dates.
- **Impact:** Malformed or duplicate benchmark cache rows can change the NORMAL/CAUTION_50_PCT regime assigned to Pattern Memory sessions and contaminate historical regime cohort comparisons. Distinct from AB-134, which concerns EQ/BE duplicates in per-stock history.
- **Required fix:** Require strictly positive finite benchmark closes; validate one canonical NIFTY observation per real market date (deterministic conflict handling or reject conflicting duplicates); calculate the 20-session regime only over 20 distinct valid dates.
- **Regression test:** Include zero/negative closes, duplicate same-date bars with conflicting closes, and 19/20 unique valid dates. Invalid rows must be excluded; duplicate dates must count once; regime remains UNKNOWN until 20 unique valid sessions exist and matches the canonical 20-session calculation.
- **Status:** OPEN — audit finding only; no production code or tests changed.

### Audit register status — after AB-138
- Register contains **135 logged findings through AB-138**; IDs AB-049, AB-078 and AB-079 are intentionally unused. AB-040 is withdrawn, leaving **134 active confirmed findings**.
- AB-025 remains decision-gated. AB-030/031/032 remain verification-pending. All other active findings remain OPEN pending consolidated remediation.
- This pass changed only `AUDIT_PROGRESS.md`; no production source or tests were changed or run. PR #198 remains open/unmerged; no AI Studio sync or publish is claimed.


### AB-139 — SL Post-Mortem batch inputs can override the report-level PIT cutoff
- **Affected file/call-site:** `server.ts` POST `/api/brain/sl-post-mortem`, `body.events` / `body.event` mapping; `server/slPostMortemTagger.ts` `buildSlPostMortemReport()` and `classifySlPostMortem()`.
- **Root cause:** The route derives a report-level `effectiveAsOfDate` from the request or latest market session, but batch/single-event payloads retain any non-null caller-supplied `ev.asOfDate`. The report builder uses the report cutoff only as a fallback; it does not clamp or reject an event-level cutoff later than the report cutoff. `classifySlPostMortem()` checks only `slDate <= item.asOfDate`, not `item.asOfDate <= report.asOfDate`.
- **Impact:** An authenticated batch caller can request a report as of D1 while supplying an event with asOfDate D2 and D2-era diagnostic fields. That item is classified as PIT_VALID and appears inside a report labelled D1, weakening report-level point-in-time provenance. This is distinct from existing SL date validity/future-SL checks because the inconsistency is between each event cutoff and the enclosing report cutoff.
- **Required fix:** When a valid report-level cutoff exists, require every event-level asOfDate to be valid and <= that cutoff, or override it with the report cutoff according to the endpoint contract. Preserve strict `slDate <= eventAsOfDate <= reportAsOfDate`; reject/mark unavailable rather than silently accepting later event data.
- **Regression test:** POST a report with report asOfDate D1 and an event asOfDate D2>D1; assert it is rejected or PIT-blocked and cannot return PIT_VALID. Verify event cutoff D1 and an earlier valid cutoff remain accepted; invalid event cutoff fails closed.
- **Status:** OPEN — audit finding only; no production source or tests changed.

### Audit register status — after AB-139
- Register contains **136 logged findings through AB-139**; AB-049, AB-078 and AB-079 are intentionally unused. AB-040 is withdrawn, leaving **135 active confirmed findings**.
- AB-025 remains decision-gated. AB-030/031/032 remain verification-pending. All other active findings remain OPEN pending complete audit and consolidated remediation.
- This pass added AB-139 from the SL Post-Mortem API/PIT boundary review. No production source or tests were changed or run. PR #198 remains open/unmerged; latest inspected head: `277f6c700656a2a8e5da2c032c0f44d16c6fe809`. CI status is pending/no status checks reported for this SHA. No AI Studio sync or publish is claimed.


### AB-140 — Pattern Memory accepts outcome records without a valid maturity/exit date
- **Affected file/call-site:** `server/patternMemoryShadow.ts` — `normalizePatternMemoryEntry()`, consumed by authenticated `POST /api/brain/pattern-memory/ingest` in `server.ts` when `mode=ENTRIES`.
- **Root cause:** `exitDateRaw` is assigned `null` both when `exitDate` is omitted and when a non-empty supplied value cannot be parsed by `extractIsoDatePrefix()`. The validator rejects only a successfully parsed date that is before `sessionDate` or after `maxAsOfDate`; it does not require a valid exit date for a resolved WIN/SL_HIT/FLAT outcome or verify that the exit date is consistent with the declared T+5/T+10/T+21 horizon.
- **Impact:** The authenticated ENTRIES ingest path can append a resolved outcome with no valid maturity date, including a malformed supplied exitDate silently downgraded to null. The stored record therefore lacks auditable evidence that the requested horizon had matured by the cutoff. This is distinct from the existing future session/publishedAt cutoff checks and from the FROM_DISK builder's maturity-window checks.
- **Required fix:** Define and enforce the ENTRIES contract for resolved outcomes: require a valid calendar exitDate when outcome/forward metrics represent a resolved horizon; require `sessionDate < exitDate <= maxAsOfDate`; and validate the exit date against the declared trading-session horizon or explicitly document a trusted upstream guarantee. A supplied but malformed exitDate must be rejected, never silently converted to null.
- **Regression test:** For each supported horizon, assert missing exitDate and malformed non-empty exitDate are rejected; assert exitDate before/equal sessionDate and after maxAsOfDate are rejected; assert a valid matured exitDate is accepted. Verify the route reports the record as rejected and does not append it.
- **Status:** OPEN — audit finding only; no production source or tests changed.

### Audit register status — after AB-140
- Register contains **137 logged findings through AB-140**; AB-049, AB-078 and AB-079 are intentionally unused. AB-040 is withdrawn, leaving **136 active confirmed findings**.
- AB-025 remains decision-gated. AB-030/031/032 remain verification-pending. All other active findings remain OPEN pending complete audit and consolidated remediation.
- AB-139 (SL Post-Mortem report/event PIT cutoff mismatch) and AB-140 (Pattern Memory outcome maturity/exit-date validation) are the latest findings from this continuation. No production source or tests were changed or run. PR #198 remains open/unmerged; this register update is on the audit branch. No AI Studio sync or publish is claimed.


### AB-141 — Pattern Memory ingest accepts regex-shaped but impossible asOfDate values and silently falls back to a different cutoff
- **Affected file/call-site:** `server.ts` — `POST /api/brain/pattern-memory/ingest`, `requestedAsOf` / `maxAsOfDate`; `server/patternMemoryShadow.ts` — `buildResolvedPatternMemoryFromDiskReadOnly()` and `normalizePatternMemoryEntry()`.
- **Root cause:** The route validates `body.asOfDate` using only the `YYYY-MM-DD` regex, not a real calendar-date validator. A value such as `2026-02-31` therefore becomes `requestedAsOf` and can be returned as `maxAsOfDate`. The downstream builder/normalizer independently rejects that impossible date and silently substitutes `PATTERN_MEMORY_DEFAULT_MAX_AS_OF` instead of preserving the requested cutoff or rejecting the request.
- **Impact:** The endpoint can report one as-of cutoff while actually ingesting against another (the default cutoff). For an impossible date lexically earlier than the latest allowed date, records later than the caller's intended date may be admitted. This breaks cutoff transparency and predictable point-in-time ingest behavior.
- **Required fix:** Validate `asOfDate` as a real ISO calendar date at the route boundary using the shared date validator. Reject malformed/impossible dates with HTTP 400, or explicitly fall back to `latestAllowed` and report that exact effective cutoff; never pass a regex-only date downstream.
- **Regression test:** Test impossible dates such as `2026-02-31`, leap-day validity, malformed strings, and a valid earlier cutoff for both FROM_DISK and ENTRIES modes. Assert invalid values fail closed (or return the documented effective cutoff) and no record after the effective cutoff is appended.
- **Status:** OPEN — audit finding only; no production source or tests changed.

### Audit register status — after AB-141
- Register contains **138 logged findings through AB-141**; AB-049, AB-078 and AB-079 are intentionally unused. AB-040 is withdrawn, leaving **137 active confirmed findings**.
- AB-025 remains decision-gated. AB-030/031/032 remain verification-pending. All other active findings remain OPEN pending complete audit and consolidated remediation.
- AB-139 (SL Post-Mortem report/event PIT cutoff mismatch), AB-140 (Pattern Memory outcome maturity/exit-date validation), and AB-141 (Pattern Memory invalid calendar cutoff fallback) are the latest findings from this continuation. No production source or tests were changed or run. PR #198 remains open/unmerged. No AI Studio sync or publish is claimed.


### AB-142 — Broker Call Shadow can promote stale cached stock news as a current Brain Brief broker view
- **Affected files/call-sites:** `server/brainCoordinator.ts` brokerCallShadow candidate assembly using `getCachedStockNewsSync()`; `server.ts` `GET /api/brain/brief` dynamic shortlist fallback; `server/stockNewsFetcher.ts` `getCachedStockNewsSync()`; `server/brokerCallExtractor.ts` `extractBrokerCallShadowNote()`.
- **Root cause:** Both the coordinator and dynamic brief fallback append cached per-symbol stock-news items to broker-call candidates without checking the cache entry's `cacheDateIst`, `coverageVersion`, `coverageComplete`, or a maximum publication age. `getCachedStockNewsSync()` intentionally returns any stored entry regardless of age. The extractor checks only that the article date is parseable and <= the requested `asOfDate`; it has no recency/freshness bound. Therefore an old cached BUY/SELL/HOLD broker headline can still be selected as the top broker view for a much later Brain session.
- **Impact:** A historical broker call can be displayed in the current AI Brain Brief as the selected Broker View, despite not being recent evidence. The reportDate is retained, but there is no stale/unavailable marker and the selection path does not distinguish an old cache hit from current coverage. This is a separate Brain Broker Call consumer from AB-043/AB-044, which cover Advisor memory and requested-stock filing/news assessments; this finding covers Coordinator and GET /api/brain/brief broker-shadow selection.
- **Required fix:** Require cache freshness/coverage validity for current-session broker-shadow candidates and enforce a documented maximum publication age relative to `asOfDate`; stale cache entries must not qualify as current Broker View. If historical broker calls are intentionally retained, expose them explicitly as historical/stale rather than presenting them as current. Apply the same rule in both coordinator and dynamic GET fallback, without suppressing fresh valid news.
- **Regression test:** Seed a prior-day/older cache entry with a valid BUY/SELL broker headline and request a later as-of session; it must not be selected as a current broker view (or must carry an explicit stale state per contract). Verify fresh same-session/recent valid headline remains eligible, future-dated and undated items remain rejected, and coordinator plus GET fallback behave consistently.
- **Status:** OPEN — audit finding only; no production source or tests changed.
 
### Audit register status — after AB-142
- Register contains **139 logged findings through AB-142**; AB-049, AB-078 and AB-079 are intentionally unused. AB-040 is withdrawn, leaving **138 active confirmed findings**.
- AB-025 remains decision-gated. AB-030/031/032 remain verification-pending. All other active findings remain OPEN pending complete audit and consolidated remediation.
- This pass added AB-142 after tracing stale cached stock-news candidates through both the Coordinator and dynamic `GET /api/brain/brief` broker-shadow paths. No production source or tests were changed or run. PR #198 remains open/unmerged. No AI Studio sync or publish is claimed.


| AB-143 | `src/components/PatternMemoryClusterCard.tsx` `loadSummary(targetHorizon)` / `useEffect([horizon])` | Concurrent horizon requests have no request identity or cancellation guard. If a slower T+21 response completes after a faster T+5 response, the late T+21 response overwrites state while the selected control remains T+5, so the UI displays clusters and counts for the wrong horizon. This is distinct from AB-108, which covers retaining old summary after a failed request; AB-143 covers out-of-order successful responses. | Associate each load with the selected horizon/request generation (or abort the superseded request); only the latest active request may update summary, error, and loading state. Ensure manual refresh participates in the same guard. | Use deferred mocked responses: start T+21, switch to T+5, resolve T+5 first and T+21 last; the visible summary must remain T+5. Also verify stale failure cannot overwrite the active request's error/loading state and unmount prevents late state updates. |

### Audit register status — after AB-143
- Register contains **140 logged findings through AB-143**; AB-049, AB-078 and AB-079 are intentionally unused. AB-040 is withdrawn, leaving **139 active confirmed findings**.
- AB-025 remains decision-gated. AB-030/031/032 remain verification-pending. All other active findings remain OPEN pending complete audit and consolidated remediation.
- This pass added AB-143 after tracing the Pattern Memory horizon selector's asynchronous request lifecycle. AB-108 remains a separate failed-request stale-summary defect; AB-143 is the successful out-of-order response race. No production source or tests were changed or run. PR #198 remains open/unmerged. No AI Studio sync or publish is claimed.


### AB-144 — Brain Brief trusts malformed embedded department snapshots and can break the Brain Departments UI
- **Affected files/call-sites:** `server/brainCoordinator.ts` — `loadCachedBrainBrief()`, `readRawBrainBrief()`, and `doesRawBriefMatchDesks()`; `server.ts` GET `/api/brain/brief`; `src/components/BrainDepartmentsPanel.tsx` department snapshot consumers.
- **Root cause:** `loadCachedBrainBrief()` accepts any parseable top-level object and forwards each non-null embedded `parsed.departments.*Desk` value directly, without validating the desk schema or its required arrays. The sidecar desk readers may have their own validation/recovery, but the embedded values take precedence via nullish coalescing. The fast idempotency check `doesRawBriefMatchDesks()` compares only session date and last-updated metadata (plus Strategy Discovery rules version), not the nested data shape, so a malformed embedded desk with matching metadata can also pass the no-op check. The UI assumes required arrays exist: e.g. `vol.failureWatch.length`, `sec.announcementRedFlags.length`, and maps desk findings/strategy arrays.
- **Impact:** A syntactically valid but structurally malformed `brain_brief.json` can bypass the validated sidecar snapshots, be returned by GET `/api/brain/brief`, and cause the Brain Departments panel to throw during render (for example, missing `failureWatch` or `announcementRedFlags`). The current stale-snapshot parity test changes metadata and removes a desk, but does not cover malformed embedded desk fields with otherwise matching metadata. This is distinct from AB-018/AB-021 backup recovery and AB-118 sidecar desk-file schema validation: AB-144 concerns embedded desk objects inside the primary Brain Brief snapshot and the raw/sidecar parity shortcut.
- **Required fix:** Validate each embedded department snapshot against its required runtime schema before returning it or comparing it for idempotency. If invalid or missing, use the corresponding validated sidecar reader; ensure `doesRawBriefMatchDesks()` rejects malformed embedded desk objects even when date/update metadata matches. Preserve valid legacy snapshots only where their schema is explicitly supported.
- **Regression test:** Write a parseable `brain_brief.json` with current session date and matching desk metadata but malformed nested fields (e.g. `volatilityBreakoutDesk.failureWatch = null` or missing; `sectorWatchDesk.announcementRedFlags` missing), while valid sidecar files exist. Assert the loader recovers the validated sidecar data, the no-op coordinator path does not accept the malformed raw brief, and the GET/UI response keeps required arrays valid. Also verify a malformed embedded desk with no valid sidecar fails safely without a render-breaking shape.
- **Status:** OPEN — audit finding only; no production source or tests changed or run.

### Audit register status — after AB-144
- Register contains **141 logged findings through AB-144**; AB-049, AB-078 and AB-079 are intentionally unused. AB-040 is withdrawn, leaving **140 active confirmed findings**.
- AB-025 remains decision-gated. AB-030/031/032 remain verification-pending. All other active findings remain OPEN pending complete audit and consolidated remediation.
- This pass added AB-144 after tracing malformed embedded Brain Brief department objects through the cache loader, idempotency check, GET route, and UI array consumers. No production source or tests were changed or run. PR #198 remains open/unmerged. No AI Studio sync or publish is claimed.

### AB-145 — Cached Brain Brief anomaly entries are not schema-validated before UI consumption
- **Affected files/call-sites:** `server/brainCoordinator.ts` — `loadCachedBrainBrief()`; `server.ts` GET `/api/brain/brief`; `src/components/BrainDepartmentsPanel.tsx` anomaly list rendering.
- **Root cause:** The cache loader checks only `Array.isArray(parsed.anomalies)` and forwards the array unchanged. It does not validate that each entry is a non-null object with a supported `severity`, `sourceDesk`, `title`, and `detail`. The panel directly reads `brief.anomalies.length`, maps each entry, and dereferences `anomaly.sourceDesk`, `anomaly.severity`, `anomaly.title`, and `anomaly.detail`.
- **Impact:** A parseable cached brief containing an anomaly list such as `[null]` or an incomplete entry can pass the server loader and make the Brain Departments panel throw during render. Existing coordinator tests assert generated anomaly output but do not exercise malformed persisted anomaly entries.
- **Required fix:** Validate and normalize every cached anomaly entry against the runtime anomaly schema before returning it. Drop invalid entries or reject the cached brief and recover through the safe fallback path; do not let malformed array members reach the UI.
- **Regression tests:** Persist a valid top-level `brain_brief.json` with current metadata and `anomalies: [null]`, plus entries missing required fields or containing unsupported enum values. Assert the loader/API returns only valid anomaly records and the panel can render. Retain a valid anomaly unchanged.

### AB-146 — Cached shortlist-debate section is trusted without validating its nested items
- **Affected files/call-sites:** `server/brainCoordinator.ts` — `loadCachedBrainBrief()`; `server.ts` GET `/api/brain/brief` enrichment path; `src/components/BrainDepartmentsPanel.tsx` shortlist-debate card.
- **Root cause:** `loadCachedBrainBrief()` forwards `parsed.shortlistDebate ?? null` without validating the section object or its `items` array. The panel assumes `shortlistDebate.items` exists and directly reads `items.length`, calls `.slice()`, and maps entries while dereferencing nested fields such as `shadowGuard.capPct`. The GET enrichment path also maps `brief.shortlistDebate.items` when a cached debate is present.
- **Impact:** A syntactically valid cached brief with `shortlistDebate: {}`, a non-array `items`, a null item, or missing nested `shadowGuard` can cause the Brain Brief GET enrichment or Brain Departments panel to throw instead of displaying a safe unavailable state. Existing tests cover generated debate output/PIT behavior, not malformed cached debate structures.
- **Required fix:** Validate the complete cached shortlist-debate runtime schema, including the items array and required nested guard fields, before using it for enrichment or returning it. Treat invalid cached debate data as unavailable and allow the existing read-only rebuild/fallback path to run.
- **Regression tests:** Cover an empty object, non-array `items`, null item, missing `shadowGuard`, and malformed nested fields in a cached brief. Assert GET `/api/brain/brief` does not throw, invalid debate is omitted/rebuilt safely, and valid cached debate remains intact.

### AB-147 — Persisted episodic setup/sector maps accept malformed nested stat entries
- **Affected files/call-sites:** `server/agentMemoryStore.ts` — `loadAgentMemory()`; `server.ts` GET `/api/advisor/memory`; `src/components/AiAdvisorPanel.tsx` setup and sector performance rendering.
- **Root cause:** `loadAgentMemory()` only checks that `setupStats` and `sectorPerformance` have `typeof === 'object'`; it does not reject arrays or validate each map value. A JSON object such as `{"RETEST_ENTRY":null}` is therefore accepted and returned. The UI converts the maps with `Object.values()`, then directly dereferences `st.setupType`, `sec.evaluatedCount`, and related fields while mapping/sorting.
- **Impact:** A parseable but structurally corrupt episodic memory file can pass the safe loader and make the Advisor Memory panel crash when it renders setup or sector rows. The current tests cover valid save/reload and zero-fabrication behavior, but do not cover malformed persisted stat-map members.
- **Required fix:** Validate map containers and every nested setup/sector statistic against the runtime schema before returning memory. Reject arrays, null/non-object entries, invalid counters, and invalid nullable percentages; recover invalid sections safely without forwarding malformed members to the UI.
- **Regression tests:** Load persisted memory containing an array instead of a map, null setup/sector entries, missing required counters, and non-finite/incorrectly typed metric values. Assert safe normalized output and successful UI rendering while valid entries are retained.

### AB-148 — Persisted episodic news-red-flag entries are not validated before UI rendering
- **Affected files/call-sites:** `server/agentMemoryStore.ts` — `loadAgentMemory()`; `server.ts` GET `/api/advisor/memory`; `src/components/AiAdvisorPanel.tsx` tracked news/state red-flag list.
- **Root cause:** `loadAgentMemory()` accepts any array for `newsRedFlags` and only applies `.slice(0, 12)`. It does not validate each member or the `examples` array. The UI maps each record and directly reads `rf.pattern`, `rf.count`, and `rf.examples.join(', ')`.
- **Impact:** A valid JSON memory file containing `newsRedFlags: [null]` or a record with missing/non-array `examples` passes the loader but throws in the Advisor Memory panel. Existing tests assert generated red-flag records and valid persistence, not malformed stored members.
- **Required fix:** Validate every red-flag record and its fields, including a string-array `examples`, before exposing it through the API. Drop invalid records or safely recover the section to an empty array.
- **Regression tests:** Persist arrays containing null, primitive, incomplete objects, and invalid `examples`; assert the API returns only valid records and the UI does not crash. Include a valid record to verify it is preserved.


### AB-149 — Persisted episodic key-lesson array members are not validated before React rendering
- **Affected files/call-sites:** `server/agentMemoryStore.ts` — `loadAgentMemory()`; `server.ts` GET `/api/advisor/memory`; `src/components/AiAdvisorPanel.tsx` Key Episodic Lessons rendering.
- **Root cause:** The loader checks only `Array.isArray(parsed.keyLessons)` and slices the first ten entries; it does not require each member to be a string. The API returns these values unchanged, and the UI maps them directly into a React `<span>` child. A parseable persisted value such as `keyLessons: [{ "lesson": "..." }]` therefore reaches React as an object child.
- **Impact:** A structurally corrupt but syntactically valid episodic memory file can cause the Advisor Memory panel to throw the React “Objects are not valid as a React child” rendering error, even when setup/sector maps and news red flags are valid. This is distinct from AB-147's nested stat-map validation and AB-148's red-flag record validation.
- **Required fix:** Validate `keyLessons` as a bounded array of non-empty strings before exposing it; discard invalid members or safely fall back to the default lesson list. Apply the same runtime normalization at the memory loader/API boundary rather than relying on TypeScript interfaces.
- **Regression tests:** Load persisted memory with `keyLessons: [null]`, `[42]`, and `[{}]`; assert no non-string values reach the API/UI and the panel renders. Verify valid string lessons are retained and the ten-item limit remains enforced.
- **Status:** OPEN — audit finding only; no production source or tests changed or run.


### Audit register status — after AB-149
- Register contains **149 logged findings through AB-149**; AB-049, AB-078 and AB-079 are intentionally unused. AB-040 is withdrawn, leaving **145 active logged findings**.
- AB-025 remains decision-gated. AB-030/031/032 remain verification-pending. All other active findings remain OPEN pending complete audit and consolidated remediation.
- This pass added AB-149 after tracing persisted `keyLessons` from disk loader through the Advisor Memory API into the React child renderer. No production source or tests were changed or run. PR #198 remains open/unmerged; no AI Studio sync or publish is claimed.


### AB-150 — Top-level episodic memory counters and labels are trusted without runtime type validation
- **Affected files/call-sites:** `server/agentMemoryStore.ts` — `loadAgentMemory()`; `server.ts` GET `/api/advisor/memory`; `src/components/AiAdvisorPanel.tsx` memory summary cards.
- **Root cause:** The loader spreads all parsed top-level fields over defaults and validates only selected collection containers. It does not validate required scalar fields such as `totalLogbookEntriesAnalyzed`, `evaluatedCount`, `triggeredCount`, `marketRegime`, `windowStartDate`, or `windowEndDate`. The API returns those values unchanged; the UI renders several directly as React children (including the entry/evaluated counters and regime/date labels).
- **Impact:** A parseable persisted memory object with a non-primitive value in a displayed scalar field (for example `totalLogbookEntriesAnalyzed: {}` or `marketRegime: []`) can cause the Advisor Memory summary to throw during React rendering. Incorrectly typed numeric/date values can also produce misleading summary output instead of a safe unavailable/default value. This is separate from AB-147 nested setup/sector records, AB-148 red-flag records, and AB-149 key-lesson array members.
- **Required fix:** Validate and normalize the complete top-level episodic memory schema before returning it: finite non-negative integer counters, finite-or-null percentages, nullable strings/calendar dates for date/label fields, supported schema version, and a valid timestamp policy for `lastUpdatedUtc`. Preserve legitimate zero/null values and fall back safely for invalid fields.
- **Regression tests:** Persist object/array/string values in numeric counters, object values in regime/date labels, negative/fractional/non-finite counters, invalid percentages, and malformed timestamps. Assert the loader/API returns only schema-valid primitives or documented unavailable defaults and the summary UI renders safely; retain valid zero and null values.
- **Status:** OPEN — audit finding only; no production source or tests changed or run.


### Audit register status — after AB-150
- Register contains **150 logged findings through AB-150**; AB-049, AB-078 and AB-079 are intentionally unused. AB-040 is withdrawn, leaving **146 active logged findings**.
- AB-025 remains decision-gated. AB-030/031/032 remain verification-pending. All other active findings remain OPEN pending complete audit and consolidated remediation.
- This pass added AB-150 after tracing top-level persisted episodic memory fields through the loader, API response, and Advisor summary-card render paths. No production source or tests were changed or run. PR #198 remains open/unmerged; no AI Studio sync or publish is claimed.


### AB-151 — Cached Brain Brief top-level display scalars are not runtime-validated
- **Affected files/call-sites:** `server/brainCoordinator.ts` — `loadCachedBrainBrief()`; `server.ts` GET `/api/brain/brief`; `src/components/BrainDepartmentsPanel.tsx` summary header and executive brief.
- **Root cause:** The cache loader applies nullish/default coercion to fields including `lastProcessedSessionDate`, `lastUpdatedUtc`, `marketRegime`, `previousMarketRegime`, `lastTelegramDigestSessionDate`, and truthy fallback for `executiveBrief`, but does not enforce their declared primitive types. A syntactically valid cache such as `{ marketRegime: {}, executiveBrief: [] }` is returned as if it were a `BrainBriefSnapshot`. The UI renders `marketRegime`, date labels and `executiveBrief` directly as React children.
- **Impact:** A malformed persisted top-level field can cause the Brain Departments panel to throw a React invalid-child error, or display invalid values as apparently valid session/regime metadata. This is distinct from AB-144 embedded department validation and AB-145/146 anomaly/debate nested validation.
- **Required fix:** Validate the full top-level cached brief schema at the loader boundary: nullable ISO session dates, UTC timestamp string, string regime/brief fields, supported synthesis enum, booleans, and nullable Telegram/session metadata. Use safe defaults for invalid values and do not treat truthy objects/arrays as valid text.
- **Regression tests:** Persist object/array/number values in each displayed scalar field, malformed date/timestamp strings, and invalid enum/boolean values; assert the loader returns schema-valid primitives/defaults and the UI summary renders. Verify valid nulls, empty executive brief fallback, and supported enum values.
- **Status:** OPEN — audit finding only; no production source or tests changed or run.


### Audit register status — after AB-151
- Register contains **151 logged findings through AB-151**; AB-049, AB-078 and AB-079 are intentionally unused. AB-040 is withdrawn, leaving **147 active logged findings**.
- AB-025 remains decision-gated. AB-030/031/032 remain verification-pending. All other active findings remain OPEN pending complete audit and consolidated remediation.
- This pass added AB-151 after tracing cached Brain Brief scalar fields through loader, GET response and direct React rendering. No production source or tests were changed or run. PR #198 remains open/unmerged; no AI Studio sync or publish is claimed.


### AB-152 — Cached SL Post-Mortem report is trusted without nested schema validation before GET enrichment

- **Affected files/call-sites:** `server/brainCoordinator.ts` — `loadCachedBrainBrief()`; `server.ts` GET `/api/brain/brief` Trend Template enrichment path; `server/slPostMortemTagger.ts` `SlPostMortemReport` / `SlPostMortemResult` schema.
- **Root cause:** The cache loader forwards `parsed.slPostMortem ?? null` without validating the report object, `items` array, or each result. When the NSE pipeline is loaded and Trend Template enrichment is available, the GET route directly calls `brief.slPostMortem.items.map()`, then reads `it.trendTemplate` and calls `it.hinglishNote.includes()`. A truthy malformed report such as `{items: [null]}`, a non-array `items`, or an item with missing/non-string `hinglishNote` throws inside the enrichment block. The catch suppresses the entire enrichment pass, so otherwise valid Trend Template and sidecar enrichment is silently omitted; the malformed report is still carried in the response.
- **Impact:** A syntactically valid but malformed cached SL Post-Mortem section can degrade the Brain Brief GET response and prevent unrelated read-only enrichment from being returned, despite the route returning HTTP 200. This is distinct from AB-145/146/151 (anomalies, shortlist debate and top-level fields) and AB-144 (embedded department snapshots).
- **Required fix:** Validate the complete optional SL Post-Mortem report at the cache boundary, including fixed read-only guard fields, date/counters/countsByTag, bounded items array, each item's required primitive/enum/array fields, nested metrics and shadow guard, and optional Trend Template telemetry. Invalid section data must be treated as unavailable without suppressing unrelated enrichment; preserve valid report items.
- **Regression tests:** Persist a valid top-level brief with `slPostMortem: {items: [null]}`, non-array `items`, missing/non-string `hinglishNote`, invalid tag/PIT enums, malformed nested metrics/guard and invalid Trend Template object. With a loaded pipeline and valid Trend Template universe, assert GET remains successful, valid unrelated enrichments still appear, invalid SL Post-Mortem is omitted safely, and a valid report remains intact.
- **Status:** OPEN — audit finding only; no production source or tests changed.

### Audit register status — after AB-152
- Register contains **152 logged findings through AB-152**; AB-049, AB-078 and AB-079 are intentionally unused. AB-040 is withdrawn, leaving **148 active logged findings**.
- AB-025 remains decision-gated. AB-030/031/032 remain verification-pending. All other active findings remain OPEN pending completion of the full AI Brain Brief audit and consolidated remediation.
- This pass added AB-152 after tracing the cached SL Post-Mortem report through cache loading and the GET Trend Template enrichment call-site. No production source or tests were changed or run. PR #198 remains open/unmerged; no AI Studio sync or publish is claimed.


### AB-153 — Brain Brief prefers an older persisted Catalyst Sidecar summary over the refreshed in-memory snapshot

- **Affected files/call-sites:** `server.ts` GET `/api/brain/brief` — both read-only enrichment branches and final fallback; `server/brainCoordinator.ts` persisted `BrainBriefSnapshot.catalystSidecar`; `server/catalystSidecar.ts` `fetchCatalystSidecar()` / `getCachedCatalystSidecar()`.
- **Root cause:** Each GET enrichment path computes `cachedSidecar = getCachedCatalystSidecar()` but chooses `brief.catalystSidecar ?? freshlyBuiltSummary`. The final fallback similarly chooses `brief.catalystSidecar ?? currentSummary`. Since the persisted brief summary is written only during a Brain coordinator run, a later successful `GET /api/catalyst-sidecar?refresh=1` can update the process in-memory cache while the Brain Brief GET continues returning the older persisted `freshness`, `itemsCount`, `warningsCount`, and `feedErrors`. The sidecar endpoint's refresh path explicitly calls `fetchCatalystSidecar({ forceRefresh: true })`, which updates `inMemoryCache`.
- **Impact:** The Brain Brief can report stale catalyst coverage/freshness metadata after the sidecar has been refreshed, making its news count and freshness indicator inconsistent with the current sidecar endpoint. This is a read-only status/provenance mismatch; it does not alter scanner scoring or SL floors. It is distinct from AB-142, which concerns stale per-symbol cached broker-call candidates.
- **Required fix:** Treat the current sidecar snapshot as the source of truth for current freshness/count/error metadata in GET responses; use persisted brief values only when the current cache has no meaningful snapshot and clearly mark them as historical/stale. Preserve the existing read-only flags and avoid changing any scanner or trading behavior.
- **Regression tests:** Generate a Brain Brief with sidecar count/freshness A, then force-refresh the sidecar to count/freshness B without rerunning the Brain coordinator. Assert GET `/api/brain/brief` reports B consistently in the enriched and fallback paths; verify the no-cache case still returns a safe unavailable/error summary and that scanner/SL flags remain false.
- **Status:** OPEN — audit finding only; no production source or tests changed.

### Audit register status — after AB-153
- Register contains **153 logged findings through AB-153**; AB-049, AB-078 and AB-079 are intentionally unused. AB-040 is withdrawn, leaving **149 active logged findings**.
- AB-025 remains decision-gated. AB-030/031/032 remain verification-pending. All other active findings remain OPEN pending completion of the full AI Brain Brief audit and consolidated remediation.
- This pass added AB-153 after tracing forced Catalyst Sidecar refresh through its in-memory cache and the three Brain Brief GET response branches. No production source or tests were changed or run. PR #198 remains open/unmerged; no AI Studio sync or publish is claimed.


### AB-154 — Brain Brief reuses persisted Catalyst Shadow Evaluation after its sidecar evidence has refreshed

- **Affected files/call-sites:** `server.ts` GET `/api/brain/brief` — both loaded-pipeline enrichment branches and final fallback; `server/brainCoordinator.ts` persisted `catalystShadowEvaluations`; `server/catalystShadowEvaluator.ts` `buildPitCatalystIndex()`; `server.ts` `getMemoizedCatalystShadowEvalReadOnly()`.
- **Root cause:** All three GET response branches prefer `brief.catalystShadowEvaluations ?? brief.catalystShadowEvaluation` before invoking the read-only evaluator against the current `getCachedCatalystSidecar()` snapshot. The sidecar can be force-refreshed independently through `GET /api/catalyst-sidecar?refresh=1`, while the persisted Brain Brief and its shadow-evaluation report remain unchanged until the next coordinator run. The fallback memoization key also uses only sidecar item/warning counts rather than a content/fetched-at fingerprint, so equal-count evidence replacement can reuse an old report when recomputation is requested.
- **Impact:** Catalyst cohort statuses and gate diagnostics in the Brain Brief can describe the previous sidecar evidence rather than the current cached sidecar. This is a stale read-only research result, separate from AB-153's stale freshness/count metadata and AB-142's stale broker-call selection.
- **Required fix:** Recompute the read-only shadow evaluation from the current PIT-filtered evidence when the sidecar snapshot changes, or bind the persisted report to an explicit sidecar content/version fingerprint and expose it as historical when fingerprints differ. Strengthen the memoization key with a stable content hash or fetched-at/version identity, not only counts. Preserve all read-only/auto-promotion-blocked guards.
- **Regression tests:** Create a Brain Brief report from sidecar evidence A, then refresh to evidence B with changed symbols/headlines but identical item and warning counts. Assert GET does not return the old cohort result; cover changed counts, fallback/no-pipeline mode, memoized same-content reuse, and unchanged read-only guard fields.
- **Status:** OPEN — audit finding only; no production source or tests changed.

### Audit register status — after AB-154
- Register contains **154 logged findings through AB-154**; AB-049, AB-078 and AB-079 are intentionally unused. AB-040 is withdrawn, leaving **150 active logged findings**.
- AB-025 remains decision-gated. AB-030/031/032 remain verification-pending. All other active findings remain OPEN pending completion of the full AI Brain Brief audit and consolidated remediation.
- This pass added AB-154 after tracing persisted Catalyst Shadow Evaluation, independent sidecar refresh, the three GET reuse branches, and the fallback evaluator memoization key. No production source or tests were changed or run. PR #198 remains open/unmerged; no AI Studio sync or publish is claimed.


### AB-155 — Malformed cached Sector Rotation Sidecar can make Brain Brief GET fail during shadow-evaluation fallback

- **Affected files/call-sites:** `server/brainCoordinator.ts` — `loadCachedBrainBrief()`; `server.ts` GET `/api/brain/brief` — all `sectorRotationSidecar` selection paths and `getMemoizedCatalystShadowEvalReadOnly()`; `server/catalystShadowEvaluator.ts` `buildPitCatalystIndex()`.
- **Root cause:** The cache loader forwards `parsed.sectorRotationSidecar ?? null` without validating its report shape. GET prefers this persisted value over a rebuilt report. When a shadow evaluation must be recomputed, `buildPitCatalystIndex()` trusts `rot.sectors` as iterable and loops over it. A syntactically valid cached value such as `{sectors: {}}` or `{sectors: [null]}` can throw while reading the sector entries. In the final fallback branch this evaluator call is outside a local enrichment catch, so the outer route handler returns HTTP 500; in loaded branches the same malformed value can suppress the enrichment pass.
- **Impact:** A malformed optional nested cache section can make the Brain Brief API unavailable or suppress unrelated read-only enrichments even though the underlying Brain Brief and department snapshots are otherwise usable. This is distinct from AB-144 (department snapshots), AB-152 (SL Post-Mortem), and AB-154 (stale but structurally valid shadow evaluation).
- **Required fix:** Validate the complete Sector Rotation Sidecar schema before returning or passing it to the evaluator: report/version/guard literals, nullable valid as-of date, finite non-negative summary counters, sector and catalyst-driver arrays, and each nested entry's required enum/primitive/nullable metric fields. Treat invalid cached sidecar data as unavailable and rebuild from validated current sources where possible; isolate optional enrichment failures so the core brief still returns safely.
- **Regression tests:** Persist a valid brief with `sectorRotationSidecar.sectors` as an object, containing null/malformed entries, invalid summary counts, and unsupported quadrant/early-warning enums. With no cached shadow report, assert GET returns a safe 200 fallback rather than 500 and rebuilds/omits the invalid sidecar. Verify valid sector sidecar and shadow evaluation remain unchanged.
- **Status:** OPEN — audit finding only; no production source or tests changed.

### Audit register status — after AB-155
- Register contains **155 logged findings through AB-155**; AB-049, AB-078 and AB-079 are intentionally unused. AB-040 is withdrawn, leaving **151 active logged findings**.
- AB-025 remains decision-gated. AB-030/031/032 remain verification-pending. All other active findings remain OPEN pending completion of the full AI Brain Brief audit and consolidated remediation.
- This pass added AB-155 after tracing the cached Sector Rotation Sidecar through cache loading, GET fallback selection, and Catalyst Shadow evaluator iteration. No production source or tests were changed or run. PR #198 remains open/unmerged; no AI Studio sync or publish is claimed.



### AB-156 — Persisted Pattern Memory store validates only the entries array, not individual records

- **Affected files/call-sites:** `server/patternMemoryShadow.ts` — `isValidStore()`, `loadPatternMemoryStore()`, `summarizePatternMemoryClusters()`, `getPatternMemorySummaryReadOnly()`; `server.ts` GET `/api/brain/pattern-memory`.
- **Root cause:** The store validator checks only schema version, shadow guard literals, and that `entries` is an array. It does not validate each entry or its nested `entrySnapshot`. The read-only summary immediately dereferences `e.horizon` while filtering, later reads `e.regime`, `e.entrySnapshot.overextensionFlag`, numeric metrics and `e.sessionDate`. A syntactically valid store containing `entries: [null]`, a primitive, or an incomplete record (for example, missing `entrySnapshot`) passes validation and then throws during summary generation. The GET route converts this into HTTP 500; valid historical entries are not summarized.
- **Impact:** One malformed persisted shadow-memory entry can make the entire Pattern Memory summary endpoint unavailable, including otherwise valid entries. This affects read-only research visibility; it does not modify scanner scoring or live trading rules.
- **Required fix:** Validate each persisted entry against the complete Pattern Memory schema before accepting the store, including symbol/date/horizon/outcome/regime, finite-or-null metrics, nested entry snapshot flags, publication/exit dates, timestamp and fixed shadow/horizon guard literals. Quarantine or safely skip invalid entries while preserving valid entries and explicit corruption diagnostics.
- **Regression tests:** Load stores containing `[null]`, primitives, missing `entrySnapshot`, invalid horizon/outcome/regime, malformed metric types, invalid dates, and altered guard literals. Assert GET summary remains HTTP 200, invalid records are excluded/reported safely, valid records remain counted, and no shadow guard is weakened.
- **Status:** OPEN — audit finding only; no production source or tests changed or run.


### Audit register status — after AB-156
- Register contains **156 logged findings through AB-156**; AB-049, AB-078 and AB-079 are intentionally unused. AB-040 is withdrawn, leaving **152 active logged findings**.
- AB-025 remains decision-gated. AB-030/031/032 remain verification-pending. All other active findings remain OPEN pending completion of the full AI Brain Brief audit and consolidated remediation.
- This pass added AB-156 after tracing the Pattern Memory store validator through the read-only summary and GET API. No production source or tests were changed or run. PR #198 remains open/unmerged; no AI Studio sync or publish is claimed.


### AI Brain Brief audit register recovery — 2026-12-28
- Restored the original detailed AI Brain Brief audit section through AB-124 from historical ledger commit `7939d81` after branch reconciliation had retained only the newer AB-120–AB-156 tail.
- Preserved the current branch's newer main-branch history and the existing AB-125–AB-156 entries. This is a ledger-only recovery; no production source or tests were changed.
- Complete register range: 156 numbered slots, 153 assigned finding IDs (AB-049, AB-078 and AB-079 intentionally unused); AB-040 withdrawn, leaving 152 active findings. AB-025 remains decision-gated; AB-030/031/032 remain verification-pending; other active findings remain OPEN pending finding-by-finding evidence reconciliation.
- PR #198 remains open and unmerged. Google AI Studio sync/publish has not been performed.

### AB-157 — Six-hour Brain Watch run can short-circuit before refreshing same-session Risk Watch sources
- **Affected files/call-sites:** `.github/workflows/brain-watch.yml`; `scripts/run-brain-watch.mjs`; `server/brainCoordinator.ts` `runSilentBrainCoordinator()` fast same-session idempotency path and `defaultLoadBrainInputs()`.
- **Root cause:** The scheduled six-hour Brain Watch invoked the ordinary EOD coordinator. Once the market session had already been processed, the coordinator returned from its fast idempotency check before loading inputs; the workflow therefore reused cached announcements/live-sector data instead of refreshing current risk information.
- **Impact:** New NSE/BSE/RSS announcements or live sector changes arriving later in the same session could remain absent from the six-hour Risk Watch update.
- **Required fix:** Provide a dedicated risk-only refresh mode that bypasses same-session cache short-circuiting, refreshes the relevant live sector and announcement sources, recomputes only the risk desk without double-counting other desk sessions, and suppresses repeat Telegram digests.
- **Regression test:** First process session D1 normally, then invoke risk refresh for D1 with changed announcement/sector inputs; assert the sources are loaded again, Risk Watch changes, other desk session counters do not increment, and no Telegram digest is sent.
- **Status:** FIX CANDIDATE IN PR #198 — implementation and focused regression test are present; exact-head CI passed on source commit `1ea8f250`. Current branch head `6826ba01` is a ledger-only update with no workflow run returned yet; post-merge verification remains pending.

### AB-158 — Telegram digest success flag can carry over from a previous session after a failed send
- **Affected files/call-sites:** `server/brainCoordinator.ts` `runSilentBrainCoordinator()` Telegram status initialization and persistence; `server/brainCoordinator.test.ts`.
- **Root cause:** The previous brief's `telegramDigestSent` boolean could be reused even when its successful digest belonged to an earlier session and the current session's Telegram send failed.
- **Impact:** Brain Brief could report a successful digest for the current session when no digest was delivered, misleading the user about notification delivery.
- **Required fix:** Derive the success flag from the effective processed session and matching `lastTelegramDigestSessionDate`; a prior-session success must not carry forward to a new session.
- **Regression test:** Deliver for D1, process D2 with sender returning false, and assert `telegramDigestSent=false` while the last successful digest date remains D1; retain the successful same-session case.
- **Status:** FIX CANDIDATE IN PR #198 — implementation and sequential regression test are present; exact-head CI passed on source commit `1ea8f250`. Concurrent coordinator delivery remains separately tracked by AB-026.

### AB-159 — Brain Departments manual sync can race the initial cached-brief load
- **Affected file/call-site:** `src/components/BrainDepartmentsPanel.tsx` initial brief loading state and `handleRunSync()`.
- **Root cause:** The manual Run Sync action was enabled while the initial cached GET was still in flight. A late response from that initial GET could overwrite the newer result returned by the manual sync.
- **Impact:** The panel could display stale Brain Brief data immediately after a successful manual refresh, making the sync appear ineffective or inconsistent.
- **Required fix:** Prevent manual sync until initial loading has settled, or cancel/sequence the initial request so an older response cannot overwrite a newer sync result.
- **Regression test:** Hold the initial GET, start/complete a sync, then release the initial GET; assert the displayed state remains the sync result and duplicate sync requests are prevented.
- **Status:** CODE CHANGE IN PR #198 — sync is disabled while loading; a dedicated race regression test is not present in the PR patch, so verification remains OPEN.

### AB-160 — Broker Report As-Of field uses a hardcoded historical date when no date is supplied
- **Affected files/call-sites:** `src/components/BrainDepartmentsPanel.tsx` `BrokerReportPasteCard` props; `src/components/BrokerReportPasteCard.tsx` default state and analyze request payload.
- **Root cause:** The card defaulted an omitted As-Of date to the literal `2026-12-21`, and the submit payload repeated that fallback. After that date passed, an otherwise current broker report could be analyzed against an unrelated historical cutoff.
- **Impact:** Broker-report PIT classification and any derived research context could be anchored to a stale, fabricated date rather than the latest available NSE session.
- **Required fix:** Do not fabricate a date in the UI. Send an omitted As-Of value when the user leaves it blank and let the server resolve the latest validated session; retain an explicit user-entered date.
- **Regression test:** Blank As-Of sends no date and resolves to the latest validated server session; explicit historical As-Of is preserved unchanged; no fixed calendar date is injected.
- **Status:** CODE CHANGE IN PR #198 — hardcoded fallback removed; a dedicated regression test is not present in the PR patch, so verification remains OPEN.

### AB-161 — Missing RVOL or delivery evidence can pass the Observation DNA Stage-1 gate
- **Affected files/call-sites:** `server/brainObservationDNA.ts` `computeObservationSnapshot()` Stage-1 `rvolDeliveryAvwapOk`; coordinator-supplied logbook RVOL/delivery values; `server/brainObservationDNA.test.ts`.
- **Root cause:** The Stage-1 predicate treated missing RVOL and missing delivery percentage as acceptable by using null-as-pass conditions. A stock could therefore pass this evidence gate without either required measurement.
- **Impact:** Observation DNA could describe an insufficiently evidenced stock as Stage-1 qualified, weakening the intended shadow research gate.
- **Required fix:** Require finite, available RVOL and delivery values that meet their existing thresholds; missing evidence must fail closed. Do not change the thresholds.
- **Regression test:** Test RVOL missing with delivery present, delivery missing with RVOL present, both missing, and both valid; only the fully evidenced threshold-passing case may pass this sub-gate.
- **Status:** FIX CANDIDATE IN PR #198 — predicate now requires both values and a combined missing-evidence regression case exists. Separate one-sided missing-value cases are still required; exact-head CI passed on source commit `1ea8f250`.

### PR #198 finding-to-change reconciliation — initial pass (2026-12-28)
- AB-003 remains OPEN: coordinator now resolves PIT membership, but the Observation DNA input still reduces it to `displayLabel === '[N500-CASH]'`; canonical NIFTY_500 membership and PIT_VALID status are not explicitly carried into the gate. F&O membership semantics require a focused test.
- AB-005 remains OPEN: `resolveAvwapState()` still maps `aboveEma44=true/false` to AVWAP ABOVE/BROKEN_BELOW when no actual anchored-VWAP state exists. The new UNAVAILABLE branch only applies when EMA44 relation itself is unknown; EMA44 is still not AVWAP evidence.
- AB-022 remains OPEN: the PR disables sync during initial loading but does not render desk `lastUpdatedUtc` or the current-session Telegram sent/not-sent state.
- AB-026 remains OPEN: no coordinator single-flight/in-flight lock or concurrent-call regression test was added; the Telegram test is sequential.
- AB-028 is PARTIALLY ADDRESSED: the new test covers combined missing RVOL/delivery and unavailable AVWAP when EMA44 is also unavailable; it does not test actual AVWAP-vs-EMA44 separation or PIT_UNVERIFIED membership.
- AB-030 remains VERIFICATION-PENDING: Bun is pinned/checksum-verified in the workflow and PR CI passes, but no successful scheduled/manual Brain Watch execution is evidenced.
- AB-045 remains OPEN: forced refresh retains the cached sector/announcement snapshot on refresh failure without a surfaced stale/unavailable marker.
- AB-120 remains OPEN: coordinator still falls back from validated `ctx.latestDate` to `swingRadar.refDateIso` for the processed session date.
- AB-130 remains OPEN: `announcementAsOfDate` is passed separately, but the Risk Watch history entry is still keyed/stamped with the EOD `sessionDate`; the separate observation date is not persisted in the history record.
- AB-157/158/161 have implementation and some regression coverage in PR #198, but remain PR-branch candidates until final-head verification and merge. AB-159/160 have code changes but lack dedicated regression tests.
- This reconciliation does not mark any finding fixed in main. PR #198 remains open/unmerged; Google AI Studio sync/publish remains unperformed.

### Audit register status — after AB-161
- Register contains **161 numbered slots through AB-161**; AB-049, AB-078 and AB-079 are intentionally unused, leaving **158 assigned finding IDs**. AB-040 is withdrawn, leaving **157 active findings**.
- AB-025 remains decision-gated. AB-030 remains verification-pending for a successful scheduled/manual Brain Watch run. AB-157/158/161 are fix candidates in PR #198 with the regression-test limitations recorded above; AB-159/160 still require dedicated regression tests. All other active findings remain OPEN unless separately evidenced in this register.
- Current PR head: `72e971cf72ba1fb778f0d51218397e5ff9a5a0c1`. The preceding source head `1ea8f250eb04700b427c1cb6dc7ccd27786806a8` passed exact-head PR CI; the latest commits only restore/update the audit ledger and no workflow run is currently returned for the latest head.

### Current status reconciliation — 2026-12-28 (AB-145..AB-161 and exact-head CI)

This section supersedes older status statements where they conflict with the current branch-head evidence. Historical audit descriptions are preserved.

- Current remediation branch head at this reconciliation: `256d2fc78a44d7d69018bb36ac01271b44a24970`.
- Exact-head CI and the EMA21 RSI14 focused workflow were both verified SUCCESS on `256d2fc7`. The CI run includes Module12 Frozen Replay, Typecheck, Lint, Unit/Regression Tests, Build, and Production Runner Verification. A green CI run is evidence that the submitted code builds/tests; it does not by itself close every audit finding.
- Register count: 161 numbered slots through AB-161; AB-049, AB-078 and AB-079 intentionally unused; AB-040 withdrawn; 157 active findings. AB-025 remains decision-gated. AB-030 remains verification-pending until a successful scheduled/manual Brain Watch execution is evidenced. AB-031 exact-head CI is now evidenced on the current head; post-merge verification remains pending. AB-032 remains pending user-controlled AI Studio sync/runtime smoke verification after the audit and fixes.
- **AB-145 — OPEN.** Cached anomaly array members remain unvalidated; no corresponding production fix or malformed-cache regression test is present in PR #198.
- **AB-146 — OPEN.** Cached shortlist-debate nested items remain unvalidated; no corresponding production fix or malformed-cache regression test is present in PR #198.
- **AB-147 — OPEN.** Persisted episodic setup/sector map entries remain insufficiently validated; no corresponding production fix or malformed-persistence regression test is present in PR #198.
- **AB-148 — OPEN.** Persisted episodic news-red-flag entries/examples remain insufficiently validated; no corresponding production fix or malformed-persistence regression test is present in PR #198.
- **AB-157 — FIX CANDIDATE IN PR #198.** Risk-only refresh implementation and focused regression test are present; exact-head CI is green. Post-merge and real scheduled/manual workflow execution remain pending.
- **AB-158 — FIX CANDIDATE IN PR #198.** Session-scoped Telegram success flag and sequential regression test are present; exact-head CI is green. Coordinator concurrency remains AB-026 and is not closed by this test.
- **AB-159 — CODE CHANGE IN PR #198; VERIFICATION OPEN.** Sync is disabled during initial loading, but the dedicated delayed-GET/manual-sync race regression test is absent.
- **AB-160 — CODE CHANGE IN PR #198; VERIFICATION OPEN.** Hardcoded historical date fallback was removed, but dedicated blank-date/server-resolution and explicit-date-preservation regression tests are absent.
- **AB-161 — FIX CANDIDATE IN PR #198.** Missing RVOL/delivery now fail closed and combined missing-evidence coverage exists; one-sided missing-RVOL and missing-delivery regression cases remain required. Exact-head CI is green.
- No finding is marked FIXED in the main branch by this reconciliation. PR #198 remains open/unmerged. No AI Studio sync or publish has been performed.


#### Follow-up cross-check — coordinator concurrency and Risk Watch observation date (2026-12-28)
- **AB-026 confirmed OPEN:** `runSilentBrainCoordinator()` has no coordinator-level shared in-flight promise/lock. In `liveSectorFeedService.ts`, both cache reuse and `liveSectorInFlight` reuse are guarded by `!params.forceRefresh`; two concurrent forced Risk Watch refreshes can therefore launch independent live-sector fetches. This supports the existing AB-026 race finding; it is not counted as a duplicate ID. Add a concurrent coordinator test with a blocked sender and a concurrent forced-refresh test before closure.
- **AB-130 confirmed OPEN:** `runSectorWatchDesk()` uses `announcementAsOfDate` to filter announcement items, but its `rollingHistory` append still stamps the observation with `sessionDate`. The separate Risk Watch observation date is not persisted in that history record. Preserve EOD session identity while adding a distinct, validated observation/as-of date field; regression test must assert both dates.
- The status-reconciliation commit `4ced87f2b926311f4f81cf8b03beb9fe20544e01` changes only `AUDIT_PROGRESS.md`. The successful CI evidence remains attached to code head `256d2fc78a44d7d69018bb36ac01271b44a24970`; it is not represented as a CI run on this later ledger-only commit. Re-run exact-head CI after the final consolidated code remediation.


### AB-162 — Empty or structurally invalid successful JSON responses can crash AI Brain panels

- **Affected files/call-sites:** `src/utils/safeJsonFetch.ts` `parseJsonResponseSafe()`; `src/components/BrainDepartmentsPanel.tsx` `loadBrief()` and department selectors; `src/components/PatternMemoryClusterCard.tsx` `loadSummary()` and cluster rendering.
- **Root cause:** The shared parser returns an empty object for an empty HTTP-200 body and otherwise casts any parsed JSON value directly to the caller's generic type without runtime shape validation. Both callers trust that cast. Brain Departments dereferences `brief.departments.radarLogbookDesk` after only optional-chaining `brief`; Pattern Memory later reads `summary.clusters.length`. Thus an empty 200 response, or a valid JSON object missing required nested fields, is accepted as a successful typed response and can throw during React render instead of displaying a controlled API error.
- **Impact:** A transient proxy/server response or malformed successful API payload can take down the relevant Brain panel. The existing HTML/invalid-JSON protection does not cover empty or schema-invalid JSON success responses. This is a client response-contract defect, distinct from AB-144/145/146/151/152/155/156, which concern malformed persisted server-side cache records.
- **Required fix:** Add runtime validators for the minimum required Brain Brief and Pattern Memory response contracts at the API boundary before updating React state. Treat empty successful bodies and missing/invalid required nested fields as controlled errors; preserve valid optional/null fields and existing shadow/read-only guard semantics. Do not silently manufacture empty arrays or alter the underlying research data.
- **Regression tests:** Test empty HTTP-200 body, `{}`, array/scalar JSON, missing `departments`, missing required desk fields, and missing/non-array `clusters`. Assert callers surface a controlled error and do not commit invalid data to component state or crash rendering; retain valid response and legitimate nullable optional-field cases.
- **Status:** OPEN — audit finding only; no production source or tests changed.

### Audit register status — after AB-162
- Register contains **162 numbered slots through AB-162**; AB-049, AB-078 and AB-079 are intentionally unused, leaving **159 assigned finding IDs**. AB-040 is withdrawn, leaving **158 active findings**.
- AB-025 remains decision-gated. AB-030 remains verification-pending until a successful scheduled/manual Brain Watch execution is evidenced. AB-031 exact-head CI evidence remains on code head `256d2fc`; later ledger-only commits are not represented as exact-head CI. AB-032 remains pending user-controlled AI Studio runtime verification after audit/remediation.
- AB-162 is OPEN. This is a client-side response-contract finding; it does not close or duplicate the persisted-cache validation findings.
- PR #198 remains open and unmerged. No production fixes/tests, merge, AI Studio sync, or publish were performed in this audit pass.


### Register reconciliation — duplicate Pattern Memory horizon-race finding (2026-12-28)
- Cross-checked AB-143 against the earlier AB-106 entry and current `PatternMemoryClusterCard.tsx` implementation.
- **AB-143 is a duplicate of AB-106**, not a distinct defect: both identify the same `loadSummary` / `useEffect([horizon])` out-of-order successful-response race, same affected component, same wrong-horizon display impact, and same request-generation/cancellation remedy. The AB-143 entry adds no separate root cause; its extra stale-error/loading wording is test coverage for the same race.
- Keep AB-106 as the canonical finding. Mark AB-143 duplicate-of AB-106 and exclude it from active-finding counts. Preserve the historical AB-143 entry rather than deleting audit history.
- Corrected register totals: 162 numbered slots; 159 assigned IDs; AB-049/078/079 unused; AB-040 withdrawn; AB-143 duplicate-of AB-106; **157 active findings**. AB-025 remains decision-gated and AB-030 remains workflow-verification-pending.
- No production code/tests changed. PR #198 remains open/unmerged; no merge, AI Studio sync, or publish.


### AB-163 — Pattern Memory rolling-news cache can lose valid fallback publication dates
- **Affected file/call-site:** `server/patternMemoryShadow.ts` — `buildResolvedPatternMemoryFromDiskReadOnly()`, `daily_stock_news_cache.json` parsing into `rollingDatesBySym`.
- **Root cause:** The builder selects a single publication field with `it.publishedAtUtc ?? it.publishedAt ?? it.pubDate ?? it.date` before validating it through `extractIsoDatePrefix()`. If the first non-null field is blank, malformed, or an impossible date while a later supported field contains a valid date, the valid fallback is never examined and the item is omitted from `rollingDatesBySym`.
- **Impact:** Pattern Memory can fail to label a sample as `ROLLING_CACHE_BIASED` even though a valid rolling-cache news timestamp exists. This can misstate catalyst provenance in historical research cohorts; it does not create a PIT-verified catalyst, but it can incorrectly leave the sample tagged as having no rolling-cache catalyst.
- **Required fix:** Validate each supported date candidate independently in precedence order and select the first valid date; only omit the item when every supported candidate is invalid or absent. Keep rolling-cache evidence explicitly biased and never promote it to PIT-verified.
- **Regression test:** Provide `publishedAtUtc: "bad-date"` with valid `publishedAt`, and blank `publishedAtUtc` with valid `date`; assert the valid fallback date is retained and the resulting entry remains `ROLLING_CACHE_BIASED`. Assert all-invalid candidates remain unavailable.
- **Status:** OPEN — audit finding only; no production code or tests changed.


### Audit register status — after AB-163 continuation
- Register contains **163 numbered slots through AB-163**; IDs AB-049, AB-078 and AB-079 remain intentionally unused. AB-040 remains withdrawn and AB-143 remains duplicate-of AB-106, leaving **158 active findings**.
- AB-025 remains decision-gated. AB-030/031/032 remain verification-pending as previously recorded. All other active findings remain OPEN pending the consolidated remediation and their required regression evidence.
- This continuation added AB-163 and updated only `AUDIT_PROGRESS.md`; no production source or tests were changed or run. PR #198 remains open/unmerged. No AI Studio sync or publish is claimed.


### AB-164 — Pattern Memory Bhavcopy builder trusts filename date without validating each row's DATE1
- **Affected file/call-site:** `server/patternMemoryShadow.ts` — `buildResolvedPatternMemoryFromDiskReadOnly()`, bounded Bhavcopy CSV parsing loop.
- **Root cause:** The builder derives `bf.date` from the filename and writes that value into every `DailyBhavRow.date`, but it never parses or validates the CSV row's DATE1 field (column index 2) against the filename date. A malformed, stale, or misnamed CSV whose internal DATE1 differs from its filename is therefore treated as if every row belonged to the filename's session.
- **Impact:** Pattern Memory can assign OHLC/volume/delivery observations to the wrong trading session. This can shift entry/exit bars and corrupt T+5/T+10/T+21 outcomes, MAE, weekly sector data, and point-in-time attribution.
- **Required fix:** Parse each row's DATE1 using the source's documented date format, validate the calendar date, and require it to equal the canonical filename date before admitting the row. Reject/quarantine mismatched rows/files without changing scanner or trading rules.
- **Regression tests:** Valid filename + matching DATE1 is accepted; valid filename + different DATE1 is rejected; malformed/impossible DATE1 is rejected; mixed DATE1 values within one file cannot enter history; verify no candidate receives a bar stamped with a date not present in that row.
- **Status:** OPEN — confirmed by source inspection; audit-only. No production code or tests changed.


### Audit register status — after AB-164 continuation
- Register contains **164 numbered slots through AB-164**; AB-049, AB-078 and AB-079 remain intentionally unused. AB-040 remains withdrawn and AB-143 remains duplicate-of AB-106, leaving **159 active findings**.
- AB-025 remains decision-gated. AB-030 remains workflow-verification-pending. AB-031 exact-head CI evidence remains tied to the previously recorded code head, not this ledger-only update. AB-032 remains pending user-controlled runtime verification.
- AB-164 is OPEN. No production source/tests changed or run. PR #198 remains open/unmerged; no AI Studio sync or publish.


### AB-165 — Pattern Memory horizon MAE calculation accepts partially missing forward-session lows
- **Affected file/call-site:** `server/patternMemoryShadow.ts` — `buildResolvedPatternMemoryFromDiskReadOnly()`, per-horizon `fwdBars` / `validLows` MAE calculation and outcome classification.
- **Root cause:** The builder filters the forward window's lows to finite positive values and rejects the horizon only when `validLows.length === 0`. It does not require every expected forward session bar to have a valid low before calculating `minLow`. A partially missing low series therefore produces MAE from an incomplete sample.
- **Impact:** The true worst adverse excursion can be omitted. MAE can be understated, causing an actual drawdown breach (including the existing -7% SL_HIT threshold) to be missed and the historical outcome to be mislabeled WIN/FLAT. This is distinct from AB-135, which admits zero-volume/no-trade rows as horizon sessions; AB-165 concerns incomplete OHLC evidence within an otherwise populated horizon.
- **Required fix:** Require valid, internally consistent low evidence for every expected forward trading-session bar before computing MAE/outcome. If any required low is unavailable or invalid, leave that horizon unresolved/rejected rather than calculating MAE from a partial window. Do not change the existing -7% threshold or trading rules.
- **Regression tests:** Complete valid forward lows retain current MAE/outcome; one missing low, zero/negative low, NaN/non-finite low, and a missing forward bar must not yield a resolved outcome; include a case where the missing session would have contained the <= -7% adverse excursion and assert it cannot be mislabeled WIN/FLAT.
- **Status:** OPEN — confirmed by source inspection; audit-only. No production code or tests changed.


### Audit register status — after AB-165 continuation
- Register contains **165 numbered slots through AB-165**; AB-049, AB-078 and AB-079 remain intentionally unused. AB-040 remains withdrawn and AB-143 remains duplicate-of AB-106, leaving **160 active findings**.
- AB-025 remains decision-gated. AB-030 remains workflow-verification-pending. AB-031 exact-head CI evidence remains tied to the previously recorded code head, not this ledger-only update. AB-032 remains pending user-controlled AI Studio runtime verification.
- AB-165 is OPEN. No production source/tests changed or run. PR #198 remains open/unmerged; no AI Studio sync or publish.


### AB-166 — Brain Watch CLI exits successfully when pipeline warm-up or market-data prerequisites are unavailable
- **Affected files/call-sites:** `scripts/run-brain-watch.mjs` — `runBrainWatchCli()` early returns for `SKIPPED_PIPELINE_UNAVAILABLE` and `SKIPPED_NO_MARKET_DATA`; `.github/workflows/brain-watch.yml` — Brain Watch step treats process exit code 0 as job success.
- **Root cause:** Both prerequisite-failure branches print a `SKIPPED_*` summary and return it without setting a non-zero process exit code or causing the workflow step to fail. The direct-execution wrapper only sets `process.exitCode = 1` for thrown/rejected errors. The workflow has no explicit post-step assertion that the summary status is `OK`.
- **Impact:** GitHub Actions can show a green successful Brain Watch run even though pipeline initialization failed or no Bhavcopy sessions were available and the coordinator never executed. This can falsely reassure operators and make the successful-run evidence required by AB-030 ambiguous; AB-030 tracks missing execution evidence, while AB-166 is the concrete false-success behavior.
- **Required fix:** Make prerequisite skips explicit non-success outcomes for scheduled/manual workflow execution: either throw/set a non-zero exit code for unavailable prerequisites or have the workflow validate a machine-readable summary status and fail/mark the step appropriately. Preserve a clearly distinguishable intentional no-op only if the workflow contract explicitly treats it as non-success/neutral rather than green execution. Do not label a skipped run as a completed Brain Watch.
- **Regression tests:** CLI pipeline warm-up rejection must produce a non-zero process/workflow result; zero loaded sessions or missing latest session date must not exit successfully; normal coordinator execution returns `OK` and exits 0; assert the workflow cannot report success for either `SKIPPED_*` status.
- **Status:** OPEN — confirmed by source/workflow inspection; audit-only. No production code or tests changed.


### Audit register status — after AB-166 continuation
- Register contains **166 numbered slots**; AB-049, AB-078 and AB-079 remain intentionally unused; AB-040 is withdrawn and AB-143 is duplicate-of AB-106. This leaves **161 active findings**.
- AB-025 remains decision-gated. AB-030 remains pending successful real Brain Watch execution. AB-031 exact-head CI evidence remains tied to the previously recorded code head, not this ledger-only update. AB-032 remains pending user-controlled AI Studio runtime verification.
- AB-166 is OPEN. No production source/tests changed or run. PR #198 remains open/unmerged; no AI Studio sync or publish.
