# Module 12 — EOD boundary CI verification and runtime gate

Date: 2026-12-08

## Exact tested revision
- Test commit: `10288d5f85a34bef270af0da5106b4ae6313a429`
- Source change: `7d2542cd490f8e3eeb815c6ab7dcb719d974b2ae`
- Audit branch: `audit/ema21-rsi14-detail-regression`
- PR: #43 (Draft/Open/Unmerged)

## CI evidence on the exact test commit
All observed PR-event workflows completed successfully:
- Full CI #793, run `48059459640`: SUCCESS. Official NSE security-master validation, Typecheck, Lint, unit/regression tests, and production build all completed successfully.
- Dashboard refresh integrity focused audit #58, run `48059459622`: SUCCESS.
- EMA21/RSI14 focused audit #278, run `48059459762`: SUCCESS.
- Paper Trading integrity focused audit #81, run `48059459676`: SUCCESS.

## EOD boundary behavior covered
- 17:59 IST: today's trading session is not treated as missing unless its validated Bhavcopy is already cached.
- 18:00 IST: today's trading session enters the expected continuity set.
- Explicit `asOfEodClosed: true/false` continues to override the clock-derived default.
- Deterministic tests inject the clock; production defaults to the real clock.

## Runtime gate — still OPEN
The connected AI Studio page was read-only inspected after CI:
- Latest EOD: `2026-12-08`
- Bhavcopy continuity: `COMPLETE`
- Chart history: 230 sessions
- UI still displayed: `Bhavcopy archive repository configuration is invalid.`

This observation does not prove that the audit branch build is deployed. The connected browser integration can read the page but cannot click Reload Scanner or inspect its network response. The actual Google AI Studio secret value and GitHub token permissions are not visible and have not been inspected.

Required before Module 12 closure:
1. Deploy/sync the audited branch through the user's normal Google AI Studio workflow.
2. User manually invokes Reload Scanner.
3. Confirm archive persistence dispatch is `TRIGGERED`, or capture the explicit GitHub permission/workflow failure (without exposing any token).
4. Re-read the dashboard and record the post-reload EOD/continuity result.

## Safety and scope
- No stock-selection rules, thresholds, scoring, ranking, eligibility, or signal behavior changed.
- No changes to `main`; PR #43 remains Draft/Open/Unmerged.
- Module 12 remains IN_PROGRESS until runtime verification and a final closure footprint are complete.
- Do not begin another module or merge PR #43 before closure.


## Additional static UI/reload-path review (2026-12-08)
- Re-read the /api/scanner/reload-all route: it is guarded by adminAuth.requireAdminAuth; it performs a fresh pre-audit, conditional backfill to 220 target sessions when the 200-session/minimum-integrity gate is not met, 30-day catch-up, awaited pipeline reload, T1/T2 snapshot sync, forced bulk/block-deal sync, and returns the refreshed overview health plus archive dispatch result.
- Re-read the client handler in src/App.tsx: it uses authFetch, strict JSON response parsing, refreshes overview and increments scanner/stock refresh sequences after a response; on partial HTTP/network failure it still attempts a visible-state refresh and surfaces an error rather than claiming success.
- buildScannerReloadNotice() remains fail-closed: green requires reloaded === true, complete continuity, no historical unavailable sessions, no unmet 200-session backfill, and archive dispatch status TRIGGERED. Missing/failed archive evidence remains warning.
- Reconfirmed dependent refresh wiring for Screener, Signals, Stock Detail, Bot, No-Chase, T2T, IPO, Catalysts, Institutional Footprint, Recommended Picks, and Paper Trading through external reload sequence props/effects.
- This is a source-level static review only; it does not prove the deployed AI Studio build or a real browser-triggered POST. Runtime gate remains open.


## Follow-up — previously performed Reload Scanner and archive evidence check (2026-12-08)
- The user confirmed that Reload Scanner had already been performed. No repeat action was requested.
- A fresh read-only view of the connected AI Studio dashboard still shows Latest EOD `2026-12-08`, Bhavcopy continuity `COMPLETE`, 230-session history, and the warning `Bhavcopy archive repository configuration is invalid.` Admin session is shown as unlocked.
- The current PR head source includes HTTPS/SSH repository normalization and regression tests, but the deployed AI Studio source revision is not identifiable from the read-only page. Therefore this warning cannot yet be attributed conclusively to the audited code versus an older deployed build or an invalid non-secret repository setting.
- Queried workflow runs associated with current `main` head `0b2da0e127155e0847365d9929173e7d4f90b831` for the `workflow_dispatch` event: none were returned. This is not evidence of a successful archive dispatch; no HTTP 204 dispatch response or successful archive workflow run is recorded.
- Keep the user's completed Reload Scanner action as done; do not ask them to repeat it. Do not expose or request the GitHub token. The only configuration value that may be checked is the non-secret repository setting, expected to be `digitalmf78-pixel/Stock-under-observation-`.
- Module 12 remains IN_PROGRESS — code CI green, runtime archive persistence gate open. PR #43 remains Draft/Open/Unmerged; `main` unchanged. Do not merge or start another module until the runtime gate and closure footprint are complete.


## Main-head follow-up — dashboard chart integration and current-base CI comparison (2026-12-08)
- Reviewed main commit `f6cea27a4af4729441a01239fab8ed54d1dff369` chart-related changes: candlestick dataset EMA20/EMA50 support, mapped entry/SL/targets for NSE V8 / Institutional Footprint / Pre-Result contexts, autoscale extension, chart display metadata, App symbol navigation override, and new tests. No alteration to stock selection filters/scoring/eligibility was identified in the reviewed chart feature code. This is a code-review conclusion, not a full deployment runtime sign-off.
- The commit's chart-focused test cases (new `buildBhavcopyCandlestickDataset`, trade-level mapping/autoscale, and component-output assertions) are passing in the logged CI test output. The overall main-head CI run `48076586670` is FAIL because 10 existing top-level suites fail with 18 assertion cases around delivery baseline/calendar integrity, tier/funnel eligibility, and zero-volume RVOL parsing. Crucially, the prior main base commit `0b2da0e127155e0847365d9929173e7d4f90b831` CI run `47984170822` reports the exact same failing top-level suite set and 354 pass / 10 fail. Thus this new chart commit did not introduce that baseline CI failure set; audit branch fixes these issues and its prior exact-head CI had been green.
- Repository tree at main commit contains 229 delivery Bhavcopy CSVs (9 beyond the 220-session archive target), while audit branch tree currently contains exactly 220. No individual CSV in the inspected main tree exceeded 50 MB. Keep data-pruning responsibility pending until branch-base integration and final data audit; don't delete backup data speculatively.
- GitHub PR #43 now has audit branch head `145841763aa1a0662eb1dbf22af667d6fcefdf25`, main head `f6cea27a4af4729441a01239fab8ed54d1dff369`; compare indicates diverged (branch ahead 299, behind 1) and PR API currently reports `mergeable=false`. Merge is blocked; no merge attempt made. Existing one-time-at-final merge rule remains.
- Module 12 still IN_PROGRESS. Code audit progress updated; runtime archive dispatch evidence and branch/base synchronization/mergeability are open gates. Main remains unmodified by this audit.


## Fresh recheck — branch/main sync and audit footprint persistence (2026-12-08)
- Re-fetched PR #43 and compare refs after user asked to continue quickly: PR is still Draft/Open/Unmerged; head `4de8223c5e9a03f531aa3c9505cc7a851985f8f1`, base recorded as prior merge base `0b2da0e127155e0847365d9929173e7d4f90b831`; current main is `f6cea27a4af4729441a01239fab8ed54d1dff369`. Compare status is DIVERGED, audit branch 301 ahead / 1 behind; mergeable=false. No merge action taken.
- Inspected main's intervening commit `f6cea27` file list. In addition to UI/chart and indicator additions, it includes live-data updates to delivery CSVs, research caches, snapshots, signal-history sessions and backups. These overlapping data/cache changes require deliberate reconciliation rather than blind branch fast-forward or squash merge, to avoid losing fresh main data or silently replacing audit-side retention state.
- Current audit ledger `AUDIT_PROGRESS.md` and this follow-up document exist on the audit branch and are preserved. Runtime archive configuration/dispatch evidence remains the only previously recorded external deployment gate; branch integration and fresh CI are also required. No other module started; stock-selection criteria untouched.


### Module 12 — precise Bhavcopy retention reconciliation inventory (2026-12-08)
- Re-enumerated the recursive Git trees at audit head `73836e8c4e82bb6e13f0cffde4790c89eb63fd8f` and main head `f6cea27a4af4729441a01239fab8ed54d1dff369`; both trees were complete (not truncated).
- Main contains 229 dated Bhavcopy CSV sessions plus the delivery state CSV (230 CSV files total). Audit branch contains 220 dated Bhavcopy sessions plus the same state CSV (221 total). The branch's dated session set is exactly a subset of main; all 220 overlapping session files have identical blob SHAs.
- The 9 additional main-only dated files are the older January 2026 sessions dated 01, 02, 05, 06, 07, 08, 09, 12, and 13 January. No later main-only sessions or differing overlapping data blobs were found. Thus branch retention reflects the newest 220 sessions through 30 November 2026, and the 9 extra main files are older than that target window.
- Across both trees, the largest delivery CSV is 407,825 bytes (about 0.39 MiB); none exceeds the user's 50 MB per-file ceiling. The checked data files are safely below that limit.
- This tree comparison materially resolves the earlier concern that a merge might discard newer main-side Bhavcopy sessions: for the delivery CSV set, it would only remove the nine older January sessions. Keep final repository-wide data/cache reconciliation pending, since main's intervening commit also changed non-delivery caches, snapshots, and backups.
- PR #43 latest head at this audit checkpoint: `73836e8c4e82bb6e13f0cffde4790c89eb63fd8f`; compare against main remains diverged (303 ahead, 1 behind), and PR API reports mergeable=false. No merge performed. Current exact-head workflow run list and combined status returned no checks; earlier application-code CI PASS at `a8bfb360adbe84dc412701d642f4f48b0232f64f` remains the last verified full CI checkpoint. Runtime archive-dispatch evidence remains open; do not ask the user to repeat Reload Scanner.
- Audit footprint: this entry and the progress-ledger update are committed on the audit branch. Main remains untouched; no other module started; selection criteria unchanged.


## Read-only AI Studio dashboard snapshot recheck (2026-12-08)
- Re-read the connected AI Studio tab using the read-only browser context. Page title: `NSE V8 & ECMS Research — Swing Trading & Catalyst Workstation`; active overview UI labels `Latest EOD: 2026-12-08` and `Cached 230 NSE sessions (2026-01-01 to 2026-12-08)`.
- The page contains the `Reload Scanner` button and the `Unlock admin write controls` control. This browser mode cannot click controls or inspect network responses. The current extracted page text does not expose the Reload outcome banner, continuity detail, or archive-dispatch status.
- This is a fresh read-only page-state observation, not proof of the deployed branch revision or a successful archive workflow dispatch. The user already reported completing Reload Scanner earlier; do not request or trigger it again.
- Runtime gate remains OPEN. PR #43 stays Draft/Open/Unmerged; main untouched; no stock-selection logic changed.



## Main-only chart and persisted research-state integration (2026-12-08)
- Continued from the latest mobile audit head eccffdd8 and preserved its main CI #800/cache-retention audit records.
- Main-only chart improvements are being integrated into the audit branch with targeted correctness safeguards and regression tests. No stock-selection rules are changed.
- Main-only current research values are retained: Bulk/Block 2,610 records; Nifty benchmark 129 bars; T1/T2 24 dates; fundamentals 732 entries; overrides 3,022; BSE map 430; bot screener 558; current catalysts and signal-session status updated 2026-12-08.
- Delivery history remains 220 dated sessions on the audit branch; the 9 extra main files are older January 2026 sessions. The read-only dashboard snapshot reports EOD 2026-12-08 and 230 cached sessions, so permanent GitHub archive freshness is not yet verified.
- Full-tree size check found no file over 50 MB. .bak recovery copies and historical signal sessions are preserved; they are not disposable cache.
- Main CI #800 failed 10 existing regression subtests on its older base; audit branch #799 is the last verified green code checkpoint. Fresh CI on the integrated head is required. Module 12 remains IN_PROGRESS; archive runtime gate remains open. User already performed Reload Scanner; no repeat requested.



## Exact-head CI correction (2026-12-08)
- Integrated Full CI run 48087001679 failed at typecheck on four new test declarations using test() where the file imports describe/it from node:test. Corrected them to it() and added an explicit invalid-RR Pre-Result regression case.
- This is a test-harness naming correction; no production logic or selection rules changed. Fresh exact-head CI and focused audits are required before PASS.
- Runtime archive gate remains open; user already performed Reload Scanner, so no repeat requested.


## Module 12 — fresh dashboard/runtime and archive-dispatch recheck (2026-12-08)
- Read-only connected AI Studio snapshot again reports Latest EOD `2026-12-08` and `230` cached NSE sessions (`2026-01-01` to `2026-12-08`). The extracted page text in this check did not contain the earlier `Bhavcopy archive repository configuration is invalid` warning. This is a changed UI observation only; the snapshot does not expose the reload POST response, archivePersistence status, deployment source SHA, or a GitHub dispatch run ID. It is not proof of archive persistence.
- Queried GitHub Actions runs for the current PR base/main head `f6cea27a4af4729441a01239fab8ed54d1dff369` with events `workflow_dispatch` and `schedule`; neither query returned a run associated with that exact head. No successful archive dispatch or archive commit is evidenced by this query.
- Static configuration review: `.github/workflows/bhavcopy-archive.yml` exists, accepts `workflow_dispatch`, checks out `main`, has `contents: write`, and commits validated `data/cache/delivery/` CSV changes. `server/githubBhavcopyArchive.ts` defaults repository/workflow/ref to `digitalmf78-pixel/Stock-under-observation-`, `bhavcopy-archive.yml`, and `main`; it reads the token only from server-side `BHAVCOPY_GITHUB_TOKEN`. Unit tests cover canonical owner/repo, HTTPS clone URL, SSH clone URL, unsupported host rejection, missing token, and GitHub 403 handling. The previously observed invalid-repository warning therefore cannot be attributed to a code normalization defect from these reviewed paths; deployed secret values remain inaccessible and must not be requested or exposed.
- PR #43 recheck: Open, Draft, Unmerged; GitHub currently reports `mergeable=true`. This removes the prior mergeability=false flag but does not satisfy the user's process gate: Module 12 runtime persistence is still unproven, the PR remains Draft, and no merge is authorized before the full audit closure. No main-branch write or merge was performed.
- Module 12 remains IN_PROGRESS. Keep stock-selection rules, thresholds, scoring, ranking, eligibility, tiers, and signals unchanged. Do not begin another module until this one is fully closed. User has already performed Reload Scanner; do not ask for another reload.
