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
- Working branch: `audit/rvol-duplicate-volume-guard` (PR #34; not merged)
- Starting source revision inspected: `f0c60a97ae42d35e5529b61185b725d60786fcbd`
- Current module: Module 8 — T1 / T2 / T3 classification (audit in progress; Modules 1–7 have verified fixes and green CI)
- Status: Modules 1 NSE Universe / EQ Mainboard eligibility, 2 Bhavcopy safeguards, 3 Delivery A/B, and 7 Market Regime / Sector Strength are verified with green CI. No ECMS work.

## Module register

| Order | Module | Status | Notes |
|---:|---|---|---|
| 1 | NSE Universe / EQ Mainboard eligibility | FIX VERIFIED — CI GREEN | Official NSE Equity/ETF/REIT/InvIT master is persisted and mandatory; only verified EQ Mainboard rows qualify; missing/stale/invalid master and conflicting/unsupported series fail closed. |
| 2 | Bhavcopy data quality / history | FIX VERIFIED — CI GREEN | 50 MiB download/local validation cap and guarded 220-session retention verified; full CI green. |
| 3 | Delivery A/B | FIX VERIFIED — CI GREEN | Ten targeted integrity safeguards verified: latest-session gaps; conflicting series/percentage/source duplicates; no-trade/corrupt/missing-quantity rows; EQ-only 5D averages; duplicate quantity baselines; strict five-session IPO average; and DELIV_PER vs raw quantity consistency. Three production consumers use the shared fail-closed timeline. No thresholds changed. |
| 4 | RVOL / Volume | FIX VERIFIED — CI GREEN | Duplicate-date RVOL/OBV/VWAP/turnover guards; Footprint volume confirmation and profile reject zero-volume observations; see Module 4 audit below. |
| 5 | Liquidity / Turnover | FIX VERIFIED — CI GREEN | Exact 20D/60D medians, configurable threshold validation, missing/invalid archive-session fail-closed windows, and fixed-score-band rationale verified on PR #34. No thresholds changed. |
| 6 | EMA / Technical Structure | FIX VERIFIED — CI GREEN | SMA-seeded EMA20/50, exact-session price structure, confirmed pivots, 26-session breakout plus 31-session retest, positive-volume breakout RVOL, and strict EMA21 gate verified on PR #34. Original thresholds/score weights preserved. |
| 7 | Market Regime / Sector Strength | FIX VERIFIED — CI GREEN | Independent sample minimums plus exact 20-NSE-session stock/NIFTY relative strength; missing/conflicting closes and duplicate benchmark dates fail closed. Expected calendar is kept separate from valid archive files. |
| 8 | T1 / T2 / T3 classification | IN_PROGRESS | Conflicting duplicate symbols with different criteria are quarantined to NONE; regression fixture corrected, no production thresholds changed. | |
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
13. **Zero-volume Footprint evidence:** Volume Confirmation now requires positive traded volume for all 21 aligned sessions; Volume Profile requires positive volume for every row in its requested window. A zero-volume current or baseline session returns unavailable evidence and earns no confirmation points.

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
- Module 4 status: FIX VERIFIED — CI GREEN. Re-audit only if source/dependency changes, a regression appears, or the user explicitly requests it.
- PR #34 remains open and unmerged. No merge to `main` was performed.
- No RVOL, delivery, volume-profile, score, tier, or position-sizing thresholds were changed. Flat-close directional volume classification now excludes ties as non-directional evidence.
- Next: Module 5 — Liquidity / Turnover. Audit its thresholds, session windows, IPO handling, and missing-vs-zero semantics independently before changing any policy.

## Module 5 — Liquidity / Turnover

### Reviewed
- `server/institutionalFootprintEngine.ts`: 20-session and 60-session median turnover, threshold pass logic, liquidity score, session alignment, and volume-stability field.
- `server/institutionalFootprintStore.ts`: production scan inputs and archive-audit propagation.
- `server/nsePipeline.ts` / `server/liveFetcher.ts`: validated Bhavcopy session list and archive continuity audit, including missing and invalid dates.
- `src/components/InstitutionalFootprintDashboard.tsx` and `src/types/institutionalFootprint.ts`: configurable threshold controls and displayed field contract.

### Findings and fixes on PR #34
1. **Rounded median could incorrectly pass a threshold:** the previous shared median helper rounded to two decimals. Liquidity now uses a separate exact-precision median so a true 9.995 Cr median cannot round up to 10 Cr and pass the default threshold. The legacy rounded helper remains unchanged for the existing delivery-surge calculation.
2. **Missing archive sessions compressed the 60D/20D window:** pipeline session dates contain validated files; an older missing Bhavcopy date could otherwise disappear from the session sequence and cause a 60-valid-file window to span more than 60 NSE sessions. The store now passes missing archive dates to the Liquidity Engine. Any untrusted archive date in the relevant 20D or 60D window makes that median unavailable.
3. **Duplicate/invalid Bhavcopy file for an otherwise valid date:** invalid file dates that overlap a valid archive session are also passed as untrusted dates. A duplicate/invalid archive file therefore blocks the affected liquidity window rather than trusting one copy silently.
4. **Threshold input validation:** engine rejects non-finite or non-positive thresholds; API GET and POST inputs are bounded to the same ranges as the UI controls (20D: ₹1–50 Cr; 60D: ₹1–30 Cr). Exact threshold equality is inclusive.
5. **Score rationale mismatch:** configurable pass thresholds are separate from the fixed liquidity-score bands. The rationale now states the actual fixed 20D/60D scoring bands and separately describes the configurable pass filter.
6. **Undefined volume stability score:** mean/median proximity alone is not a defensible volatility/stability statistic. `volumeStabilityScore` is explicitly NOT AVAILABLE until an approved statistical method is defined; no invented score is emitted.
7. **Missing security row versus missing archive file:** a missing symbol row on a validated NSE Bhavcopy session remains zero turnover (no traded turnover); a missing/invalid Bhavcopy archive session is separately treated as untrusted and blocks the affected baseline.

### Regression coverage added
- Exact median boundary below ₹10 Cr does not round up to a PASS.
- Custom threshold equality passes; a threshold above the exact median fails.
- 59 unique sessions plus a duplicate cannot satisfy a 60-session baseline.
- Missing archive session in the 60D window blocks only the 60D median while a complete 20D window remains available.
- Missing archive session in the 20D window blocks the 20D median.
- Duplicate/invalid Bhavcopy file date blocks the affected 60D baseline even if another file for that date is present.
- Non-finite/negative thresholds are rejected.
- Undefined volume-stability methodology remains NOT AVAILABLE.
- Score rationale explicitly distinguishes fixed score bands from configurable pass thresholds.

### Verification status
- Latest code commit `324d02d1d2abd39027820f10b802480e3426d37e` completed CI run `47950065413` SUCCESS: Typecheck PASS, Lint PASS, 328 tests (326 pass, 0 fail, 2 skipped), Vite build PASS.
- Module 5 status: FIX VERIFIED — CI GREEN. Re-audit only if source/dependency changes, a regression appears, or the user explicitly requests it.
- No default or configurable liquidity thresholds, scoring bands, tier thresholds, or position-sizing rules were changed. The score explanation was corrected; the undefined stability metric is unavailable.
- PR #34 remains open and unmerged. No merge to `main` was performed.
- Next: Module 6 — EMA / Technical Structure. Audit EMA calculations, as-of/session alignment, missing-data behavior, and all technical setup conditions independently.

## Module 6 — EMA / Technical Structure

### Reviewed
- `server/technicalIndicators.ts`: SMA-seeded EMA series and shared EMA calculation.
- `server/institutionalFootprintEngine.ts`: price structure, EMA20/EMA50 relation, EMA50 slope, pivot-low evidence, resistance, breakout/retest, and breakout RVOL.
- `server/nsePipeline.ts`: Screener EMA values and the technical-signal EMA21 gate.
- `src/types/institutionalFootprint.ts`: explicit unavailable states for price-structure and breakout evidence.
- `server/institutionalFootprintEngine.test.ts` and `server/technicalIndicators.test.ts`: formula, session-alignment, and regression coverage.

### Findings and fixes on PR #34
1. **EMA seed and date alignment:** Price Structure now uses the shared SMA-seeded EMA implementation. The 50-session EMA seed remains the original minimum; the 10-session EMA50 slope is `NOT_AVAILABLE` until 60 aligned sessions exist. The existing ±1% slope band is unchanged.
2. **False higher-low / HHHL claim:** The former first-vs-last 10-session low comparison was not a confirmed swing-low pattern. Higher-low evidence now requires two confirmed local pivot lows (two bars on each side); the existing 2% tolerance is retained. `higherHighHigherLow` remains `NOT AVAILABLE` because a separate higher-high pivot detector is not implemented. No HHHL claim is fabricated.
3. **Price Structure session integrity:** The sample is aligned to the latest 50–60 validated NSE sessions. Conflicting duplicate-date rows, missing security rows, invalid OHLC, an untrusted archive session inside the active sample, or a requested as-of date without a matching EOD row produce unavailable evidence. Missing archive dates outside the active 60-session sample do not unnecessarily block the calculation.
4. **Resistance and breakout:** The original 26-session minimum is preserved (25 prior sessions plus the current session). Resistance is calculated from the 25 preceding validated sessions. Conflicts, missing rows, invalid OHLC, or untrusted archive dates inside this core sample make breakout evidence unavailable.
5. **Retest is separate evidence:** A confirmed retest needs five additional prior sessions (31 sessions total). If that extra lookback is unavailable or untrusted, retest is `NOT AVAILABLE`; the valid 26-session resistance/breakout evidence is retained. The unchanged ±1.5% retest band and score weights are preserved. A missing retest cannot qualify `CONFIRMED_SWING`.
6. **Breakout RVOL:** RVOL requires 20 prior plus one current aligned session, with positive finite volume for every observation. Zero-volume rows do not become valid volume evidence; RVOL remains null.
7. **Stale EMA / short-history signal gate:** The technical-signal path no longer substitutes a shortened EMA for EMA21 when fewer than 21 traded sessions exist. `aboveEma21` stays null and trend classification is `NOT AVAILABLE`, rather than falsely labeling the stock bearish or allowing the proxy to qualify a setup.
8. **Breakout retest window:** The retest detector requires 31 aligned sessions (25 prior resistance sessions + current session + five additional retest-lookback sessions). The core 26-session breakout evidence remains separately available when only the retest extension is missing.
9. **No score/threshold changes:** Price Structure remains 15 points (4/4/3/4); breakout remains 10 points (4/2/1/3). Existing EMA50 slope band, 2% pivot tolerance, 26-session resistance minimum, and 50-session EMA50 minimum are preserved. The changes improve evidence quality and availability handling only.

### Regression coverage added/updated
- EMA50 slope compares the latest EMA with the value exactly 10 NSE sessions earlier when 60 sessions exist; at 50–59 sessions, slope is unavailable while the 50-session EMA seed remains usable.
- Higher-low points require two confirmed pivot lows; HHHL remains null.
- Missing/invalid/duplicate price sessions and stale as-of dates block Price Structure.
- Resistance uses the prior 25 validated sessions.
- 26-session breakout evidence remains available; retest is null without the additional five-session window.
- Missing archive data inside the core resistance window blocks breakout; an archive gap only in the extra retest window blocks retest alone.
- Conflicting duplicate breakout rows, invalid OHLC, and stale as-of dates block core breakout evidence.
- Zero-volume observations cannot produce breakout RVOL.
- Existing retest, no-retest, short-history EMA, and zero-volume isolation tests remain green.

### Verification status
- Latest code commit `e32df24db30cedb240f84c86140f5c810b5ce8c9`; CI run `47958133918` SUCCESS.
- Typecheck PASS, Lint PASS, 329 tests (327 pass, 0 fail, 2 skipped), Vite build PASS.
- Module 6 status: FIX VERIFIED — CI GREEN. Re-audit only if source/dependency changes, a regression appears, or the user explicitly requests it.
- PR #34 remains open and unmerged. No merge to `main` was performed.
## Module 7 — Market Regime / Sector Strength (re-audit: relative-strength data integrity)

### Findings and fixes on PR #34
1. **Filtered-close lookback stretched across missing sessions:** stock and sector returns previously filtered invalid closes and then selected 21 available values. A missing NSE session could therefore extend the actual lookback beyond 20 sessions. Added `calculateMarketAlignedReturnPct()`, which requires 21 closes on the exact expected NSE session sequence and rejects missing, invalid, or conflicting observations.
2. **Shortened 15-session proxy mislabeled as 20-session RS:** `computeNiftyRelativeStrength()` now requires a full uninterrupted 21-close sample; fewer observations return NOT AVAILABLE.
3. **NIFTY duplicate-date overwrite:** normalization previously used last-row-wins. Exact duplicate closes are accepted; conflicting or invalid duplicate-date observations quarantine the date.
4. **NIFTY benchmark session alignment:** `getNiftyReturn1mPctForDate()` accepts the expected NSE session calendar. The pipeline and Footprint store pass that calendar so missing benchmark sessions invalidate the return.
5. **Expected calendar vs valid archive files:** `NsePipelineEngine` now stores valid Bhavcopy dates separately from the complete expected NSE session calendar. Indicator windows, relative strength, delivery timelines, and backtest market-session metadata use expected dates; operational file-processing loops and loaded-file counters continue to use valid files. Missing sessions can no longer disappear and compress an indicator window. Pipeline reset clears both calendars.
6. **Funnel regression fixture:** conflicting duplicate symbol rows are intentionally quarantined to NONE; the test now expects 27 eligible T2 rows and 144 unique tiered rows rather than incorrectly counting the conflicting duplicate as eligible.

### Regression coverage added
- Exact 20-session stock return, exact duplicate acceptance, missing-session rejection, conflicting-close rejection, and stale as-of rejection.
- NIFTY exact duplicate acceptance, conflicting duplicate quarantine, and missing benchmark-session rejection.
- A 20-close sample cannot be presented as a 20-session return.
- Pipeline expected-session calendar retains a date whose Bhavcopy file is missing.
- Duplicate symbol with different criteria is quarantined to NONE across tier buckets and funnel count outputs.

### Verification status
- Latest code commit `d562aaf6dde44e1b47e0c60ad38a0dfb10366e90`; CI run `47966317344` SUCCESS.
- Typecheck PASS, Lint PASS, 337 tests (335 pass, 0 fail, 2 skipped), Vite build PASS.
- Module 7 status: FIX VERIFIED — CI GREEN. Re-audit only if source/dependency changes, a regression appears, or the user explicitly requests it.
- PR #34 remains open and unmerged; no merge to `main` was performed.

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
