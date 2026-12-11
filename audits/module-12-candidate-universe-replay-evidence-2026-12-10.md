# Module 12 — candidate-universe replay evidence checkpoint (2026-12-10)

## Scope
Read-only evidence inventory following the user's acceptance of the two selected-series T3 removals. This is not a production-code change and does not alter any scanner threshold, stock-selection rule, score, ranking, or filter.

## Accepted core-tier impact
The exact-head same-archive diagnostic already recorded in this ledger compared 2,616 symbols in the core `classifySwingTier` replay. It found exactly two `TIER_3_RVOL_WATCH -> NONE` transitions:
- PROZONER — latest series BE; old mixed-series RVOL 2.2678x, selected-series RVOL unavailable; old turnover ₹1.7379 Cr, selected-series turnover ₹0.5991 Cr.
- ENNATURE — latest series EQ; old mixed-series RVOL 3.9206x, selected-series RVOL unavailable; old turnover ₹3.8359 Cr, selected-series turnover ₹3.2963 Cr.

**User decision (2026-12-10): ACCEPTED.** These two T3 removals are accepted as source-provenance outcomes. They do not authorize any threshold or selection-rule change.

## Checked-in snapshot inventory
Inspected current `main` data files:
- `data/signal_history/sessions/2026-12-08.json`: 347 saved signal records.
- Its `.bak` file: also 347 records and the same symbol set, but 56 symbol rows differ from the current file. The backup is therefore not a clean, paired pre-change baseline; treating it as the old mixed-series snapshot would be invalid.
- `data/research/t1_t2_daily_snapshots.json`: 17 rows for 2026-12-08.
- Its `.bak` file: the same 17 rows for 2026-12-08. It is a current T1/T2 subset, not a full candidate-universe old/new pair.
- The 2026-12-09 and 2026-12-10 signal-session files and backups likewise do not provide a verified paired pre-change full-pipeline snapshot.

## Finding
The repository contains useful persisted signal and T1/T2 snapshots, but the checked-in artifacts do **not** contain a validated before/after pair for every Mainboard security across all required stages. The 347 saved signal rows are not the complete 2,644-symbol Mainboard universe. The existing same-archive diagnostic is intentionally limited to RVOL/turnover and the core tier classifier; it does not reconstruct Delivery A/B route, complete screener rows, fundamental hard gates, sector/ranking stages, or the final T1/T2 shortlist.

Consequently, no defensible full-universe add/remove counts or stage-by-stage transition totals can be reported from these files. The full candidate-universe impact gate remains OPEN. Do not substitute the `.bak` files as historical baseline snapshots or infer missing stages from the saved signal subset.

## Next valid path
A full replay requires a reproducible same-head run that computes both old mixed-series and selected-series variants from the same complete raw inputs, toggling only the series-row selection boundary, then records per-stage counts and symbol-level deltas for:
1. verified EQ Mainboard universe and screener-row availability;
2. Delivery A/B and delivery-quantity ratio;
3. RVOL and liquidity;
4. EMA21/RSI14 and tier;
5. fundamental hard gate;
6. sector/ranking;
7. final T1/T2 shortlist.

If exact same-input replay cannot be run in the available environment, the gate must remain OPEN; do not manufacture numbers.

## Integrity
- No source code, archived market data, thresholds, scoring, ranking, selection logic, or runtime settings changed.
- No workflow was dispatched.
- Google AI Studio was not synced.
- Do not repeat the already-completed Dashboard Reload checks or the exact-head core-tier replay unless relevant inputs/source change or a regression appears.

**Status: TWO CORE T3 REMOVALS ACCEPTED; FULL CANDIDATE-UNIVERSE NUMERICAL REPLAY STILL OPEN.**


## Additional read-only code comparison — Delivery Quantity Ratio series isolation (2026-12-10)

Compared `server/deliveryClassifier.ts` at baseline `4981c7fb5dcf4cd1c853d0d39132567d19768158` with current `main`. The delivery quantity classifier and ratio evaluator are materially unchanged across these refs; the series-isolation behavior predates this replay checkpoint.

Verified current production path:
- `parseBhavcopyFileIntoHistory()` creates each `DailyBhavRow` with its parsed `series` field and passes that history into `computeDeliveryQuantityRatio()`.
- Same-symbol/same-date ingestion keeps the EQ row over a non-EQ row; duplicate EQ rows are compared, and materially conflicting EQ duplicates invalidate the daily record. The per-symbol history therefore carries the selected daily series rather than a raw mixed list of same-day board rows.
- `classifyDeliveryQuantityRow()` accepts only EQ as a valid delivery-quantity observation. BE/BZ/SM/unknown rows become `UNKNOWN`; explicit series conflict becomes `CORRUPT`. Such rows do not enter the baseline sample.
- The evaluator uses the prior NSE session calendar, requires minimum active observations and 75% row presence, and returns a null ratio for insufficient/corrupt evidence rather than filling missing or non-EQ sessions with zero.

Regression coverage in `server/deliveryClassifier.test.ts` includes:
- Non-EQ BE rows excluded from the EQ baseline while valid EQ observations still produce the expected ratio.
- Same-date EQ/BE duplicate evidence rejected as `CORRUPT_DATA`.
- Missing total traded volume and insufficient EQ coverage fail closed.

**Finding:** No Delivery Quantity Ratio series-contamination defect was established in the inspected production path. The absence of an explicit pre-filter at the call site is intentional/covered by the downstream classifier and ingestion's one-row-per-symbol/session handling. No production change is indicated by this check.

Related existing coverage: `server/technicalIndicators.test.ts` independently verifies selected-series RVOL isolation and EQ turnover isolation from interleaved BE/BZ rows. The current full CI #996 previously passed on the audit-ledger head; this read-only inspection did not modify code and does not itself constitute a new test run.

**Boundary:** This closes only the Delivery Quantity Ratio code-level provenance subcheck. It does not supply the missing full-universe paired raw-data replay, does not close the full candidate-universe impact gate, and does not close Google AI Studio runtime Reload/archive correlation.


## Additional replay-input inventory and baseline comparison (2026-12-10)

A second read-only inventory checked whether the current checked-in data can serve as a reproducible full-universe replay input:
- `data/cache/delivery/` contains 220 canonical dated daily Bhavcopy CSV files (about 83.54 MB combined; each file is below the repository's 50 MiB per-file limit). This is enough to reconstruct a substantial current market-history window, but it is not by itself a historical paired before/after run.
- Current static inputs include `fundamental_thresholds.json`, `nse_security_master.json`, `nse_trading_calendar.json`, and `fundamental_metrics.csv`. The latter contains 893 rows across 13 AsOfDate values from 2026-10-28 through 2026-11-13; it is not a complete daily point-in-time fundamental snapshot for every archived session.
- Research caches include current `indian_fundamentals_cache.json`, `live_fundamental_overrides.json`, free-source fundamental rows, bulk/block deals, catalyst/news caches, Yahoo bars, and Nifty benchmark data. These are useful current cached inputs, but their retrieval/as-of times and coverage differ; they do not establish a complete synchronized point-in-time snapshot for every historical session.
- Compared baseline commit `4981c7fb5dcf4cd1c853d0d39132567d19768158` with current audit head `6554fb8afa0ab6719b362cdbb9659d4241e3731c`: 54 commits apart. The diff includes 2026-12-09/10 Bhavcopy additions and removal of 2026-01-16, NSE Security Master changes, and material changes to live fundamental overrides, bulk/block deals, catalyst caches, T1/T2 snapshots, and signal-history files. Therefore using each commit's checked-in data as if it were the same frozen dataset would confound code changes with input-data changes.

**Finding:** A current-head deterministic screener replay may be technically possible using an isolated `NsePipelineEngine.rootDir`, but a valid old-vs-new full-universe impact comparison requires two runs over byte-identical frozen inputs, toggling only the selected-series boundary. The baseline commit's data tree is not byte-identical to current `main`, and the present cache inventory is not a complete point-in-time fundamental/event snapshot for all archived dates. No full-pipeline numerical replay was executed in this read-only pass. Do not publish stage counts from cross-commit live data or treat current caches as historical ground truth.

**Next valid path:** preserve one immutable input bundle (all Bhavcopy sessions, security master, trading calendar, thresholds, fundamentals, XBRL/free-source caches, overrides, sector mappings, and any ranking dependencies); run both code variants against that exact bundle; capture counts and symbol-level deltas at each deterministic stage. Keep AI/live quote-dependent V3 analysis separate from deterministic candidate selection. If a complete frozen bundle cannot be produced, retain the full-universe replay gate as OPEN.

No production source, scanner rule, threshold, ranking, archived market data, or runtime setting was changed by this inspection.


## Read-only replay dependency map — NsePipelineEngine (2026-12-10)

Inspected the current-main implementation of `NsePipelineEngine.ensureLoadedAsync()`, `loadPipelineAsync()`, `loadBhavcopiesAndBuildScreenerAsync()`, and `buildScreenerRowForSymbol()`. The engine's `rootDir` is passed through its core input readers. The following files/directories are direct dependencies of the engine's screener-row build and/or persisted-signal lifecycle:

- Market sessions / prices: `data/inputs/nse_trading_calendar.json`; all validated dated files in `data/cache/delivery/sec_bhavdata_full_*.csv`.
- Universe / fundamentals: `data/inputs/nse_security_master.json`, `data/inputs/fundamental_thresholds.json`, `data/inputs/fundamental_metrics.csv`, `data/research/fundamental_free_source_cache.csv`, `data/research/live_fundamental_overrides.json`, `data/research/indian_fundamentals_cache.json`, `data/research/bot_screener_cache.json`, and `data/research/bse_scrip_map.json`.
- Filing / benchmark / event evidence: `outputs/v8_official_financial_results_filings.csv`, `data/research/nifty50_benchmark_cache.json`, `data/research/catalysts_cache.json`, and `data/research/daily_stock_news_cache.json`.
- Persisted signal state read by initialization: `data/signal_history/signal_log.csv`, `data/signal_history/signal_session_status.json`, and the dated files under `data/signal_history/sessions/`.

The screener-row builder consumes selected-series Bhavcopy history, archive continuity/session calendar, fundamental profiles and freshness, XBRL filing history, BSE mapping evidence, cached catalyst/news events, Nifty benchmark history, and latest persisted/generated signal context. Thus a reproducible pipeline snapshot must include these inputs, not only the 220 Bhavcopy CSVs.

Isolation observation: the engine's direct readers shown above accept/use its `rootDir`; the Indian-fundamentals and stock-news cache loaders explicitly read the supplied root when it differs from `process.cwd()`. However, initialization also reads and may write signal-session state (including generating missing sessions). Each replay variant therefore needs its own writable clone of the same immutable input bundle, with output/state changes captured separately. Do not run both variants sequentially against one mutable directory.

Scope limit: this is a verified dependency map for the `NsePipelineEngine` screener-row and signal initialization path, not proof that every dependency of the outer recommendation/pre-analysis/ranking function has been enumerated. The full call graph for the recommendation layer, its sector/ranking inputs, and any AI/live-quote-dependent analysis still needs separate verification. No full-universe replay or stage counts are claimed. Replay gate remains OPEN until that call graph and a byte-identical complete bundle are established.

No production source, scanner rules, thresholds, scoring, ranking, archive data, or runtime settings were changed.


## My Swing Radar call-path dependency trace (2026-12-10)

The current-main call path is `NsePipelineEngine.getSwingRadarSummary()` → `computeSwingRadarSummary()` in `server/swingRadarEngine.ts`. The caller passes the engine's actual `screenerRows`, `fundamentalsBySymbol`, `historyBySymbol`, `niftyBenchmarkBars`, `catalystEventsBySymbol`, cached news URL map, and `nseSecurityMasterBySymbol`. This confirms the feature is not an independent raw-data source: its stock/technical/fundamental inputs originate from the NsePipelineEngine bundle already mapped above.

The Swing Radar calculation then applies the existing liquid-universe helper and strict `STRONG_PASS` fundamental gate, calculates 1M/3M returns and sector leadership from supplied history/Nifty data, and uses supplied cached catalyst/news events for risk and positive-catalyst flags. No selection rule was changed during this trace.

Important replay control: `getSwingRadarSummary()` accepts an explicit `macroDashboard`. If omitted, it calls `getOpenMacroAndNewsDashboard()`, which can refresh live macro/news sources and reads the Yahoo cache used for 200-DMA breadth (`data/research/bot_yahoo_cache.json`). A deterministic same-input replay must inject one frozen `macroDashboard` snapshot into both variants; otherwise macro/network/cache drift would confound the comparison. The engine also receives the frozen Nifty bars, security-master map, histories, and catalyst/news maps from the isolated pipeline instance.

Therefore the complete replay bundle must additionally preserve `data/research/bot_yahoo_cache.json` for provenance (even if the macro response is injected), and the replay harness must explicitly supply the same captured `macroDashboard` to both code variants. The outer AI/live-quote V3 analysis remains separate and must not be counted as deterministic Swing Radar candidate selection.

No full-universe replay has yet been executed and no stage counts are claimed. Full replay remains OPEN pending creation/verification of the complete byte-identical bundle and separate clones for both variants. No production code, thresholds, scanner rules, ranking logic, or runtime settings changed.


## Recommendation-layer call graph and deterministic boundary (2026-12-10)

The recommendation endpoint is `GET /api/bot/recommendations` in `server.ts`, which calls `recommendStocksWithOpenAnalysis()` in `server/swingBotEngine.ts`.

### Deterministic pre-analysis candidate pool

The function obtains the current pipeline's complete `ScreenerRow[]`, overview, and sector 1M return map. Its prefilter requires all four conditions: `liquidityPass`, at least four fundamental passes, eligible fundamental freshness, and Delivery A/B. It then applies a deterministic pre-score using fundamental pass count, verified-fundamental status, T1/T2/T3 tier, eligible U-Turn status, five-day delivery average, RVOL, and top-three sector membership. It sorts by this score and sends at most 20 symbols to V3 analysis. The exact candidate count and symbol list are reproducible only if the complete pipeline input bundle and top-sector data are byte-identical.

### Inputs beyond the pipeline bundle

- The recommendation function obtains `getOpenMacroAndNewsDashboard()` before scoring. That helper can fetch Yahoo macro series, NSE FII/DII data, and ET/Business Standard/LiveMint RSS, and holds a process-global 10-minute dashboard cache. Capture/inject one identical dashboard object for both variants, or exclude this live dashboard from the deterministic pre-score comparison.
- `analyzeStockWithV3Bot()` fetches/uses Yahoo 3-year OHLCV through `fetchAndCacheYahooForSymbol()` (12-hour cache at `data/research/bot_yahoo_cache.json`, live network fallback). For T1/T2/T3 candidates it calls `getVerifiedFundamentals()`, which reads a process-global LRU/disk cache via `loadIndianFundamentalsCache()` and can make live Screener.in and NSE/BSE quote/filing requests; successful responses are persisted back to the current working directory.
- `loadBulkDeals30D()` reads `data/research/bulk_block_deals_30d.json` via `process.cwd()`, rather than an injected `rootDir`. Thus an isolated temporary `NsePipelineEngine.rootDir` alone does not isolate the full recommendation layer.
- Final picks then call `fetchLiveYahooQuote()`; these live quote fields are a separate output stage and must not be included in deterministic candidate-pool counts.

### Scope correction

No Gemini/Google GenAI call was found in the inspected `recommendStocksWithOpenAnalysis()` → `analyzeStockWithV3Bot()` call path. The V3 analysis is rule/indicator logic with live/external data dependencies; do not describe it as Gemini-generated without separate evidence.

**Conclusion:** the deterministic pre-analysis pool can be measured independently after freezing the full pipeline inputs and top-sector inputs. The V3 analysis and returned quote-bearing picks cannot be reproduced from Bhavcopy and the `NsePipelineEngine.rootDir` bundle alone. A paired full recommendation replay would require explicit dependency injection/isolation for macro dashboard, bulk-deal store, Yahoo cache, fundamental service cache/upstream calls, and final quote stage. No code changes or refactor were made. Full replay remains OPEN; no candidate or stage counts are claimed.

## Additional exact call-path isolation check — recommendation/V3 layer (2026-12-11)

A further read-only trace followed the recommendation functions and their filesystem/cache access on current `main`. This confirms the full candidate-universe replay must not be conflated with the deterministic core-tier replay already recorded above.

Verified call path and input boundaries:
- `recommendStocksWithOpenAnalysis()` in `server/swingBotEngine.ts` obtains pipeline rows and sector map from the shared `nsePipeline`, but also loads the 30-day bulk/block-deal store through `loadBulkDeals30D()`.
- `loadBulkDeals30D()` reads `data/research/bulk_block_deals_30d.json` directly from `process.cwd()`; it has no replay-root parameter. This prevents a temporary `NsePipelineEngine.rootDir` clone from fully isolating the recommendation layer's deal inputs.
- `analyzeStockWithV3Bot()` obtains 3-year Yahoo OHLCV through `fetchAndCacheYahooForSymbol()`. Its cache is module-global in memory and persisted at `data/research/bot_yahoo_cache.json` under `process.cwd()`; expired/missing entries can trigger live Yahoo requests and cache writes. For tiered candidates it also calls `getVerifiedFundamentals()`, which uses the fundamental service's process-level cache/rate-limit state and can access external Screener/BSE/NSE sources.
- Recommendation analysis receives a macro/news dashboard. The dashboard implementation has module-global TTL/in-flight caches and may refresh external macro/news feeds. Its 200-DMA breadth helper reads `bot_yahoo_cache.json` from `process.cwd()`. The Swing Radar summary has an explicit `macroDashboard` input, so one captured dashboard can be injected into both deterministic comparisons; the recommendation V3 path still requires explicit capture/replay of its external inputs.
- The final recommendation output separately fetches live Yahoo quotes. Stock-news badges can separately fetch live stock news. These are output/enrichment fields and must be reported separately from the deterministic pre-analysis candidate set.
- Watchlist-scoped analysis reads `data/research/watchlist.json` via `process.cwd()`; this is a separate user-selected scope and must be frozen only when replaying that scope, not silently mixed into the all-universe comparison.

**Conclusion:** The isolated pipeline-root mechanism is sufficient for many core NSE pipeline readers, but not for a byte-identical end-to-end recommendation replay. A valid full replay still needs a frozen snapshot of the recommendation-specific stores, controlled module-cache reset or explicit injected snapshots, and network-disabled execution (or captured response fixtures) for Yahoo, fundamental, macro/news, and quote enrichments. No such replay was run in this inspection. No code, data, thresholds, formulas, rankings, selection rules, or UI were changed; no numerical impact counts are claimed.

**Next valid step:** Build the replay evidence bundle from one immutable main-head snapshot, record SHA-256 for every included input file, and execute old/new variants in separate clean processes against separate writable copies. If the required inputs or offline stubs are unavailable, keep the full-universe impact gate OPEN rather than presenting partial tier results as full replay.


## Additional exact recommendation replay isolation check — singleton pipeline reads (2026-12-11)

A further read-only trace of the recommendation call path identified an additional isolation boundary beyond the previously recorded process-working-directory caches:

- `recommendStocksWithOpenAnalysis()` reads the module singleton `nsePipeline` for the complete screener rows, overview, sector return map, and then passes those rows into `analyzeStockWithV3Bot()`.
- `analyzeStockWithV3Bot()` independently resolves stock detail, overview, XBRL filings, trading-session dates, and cached Nifty return through the same module singleton `nsePipeline`. Its options allow frozen dashboard, sector map, bulk deals, and allRows, but do not allow an isolated pipeline instance or root directory.
- `computeUniverseRsRank()`, used by Phase 4 movement analysis, iterates the supplied `allRows` but obtains each symbol's price history from the module singleton `nsePipeline.getHistoryForSymbol()`. Thus the universe percentile rank is not guaranteed to use the same pipeline instance/history snapshot as the candidate rows in a hypothetical isolated replay.
- Yahoo 3Y OHLCV cache remains module-global and is persisted under `process.cwd()/data/research/bot_yahoo_cache.json`; stale/missing entries can invoke live Yahoo fetches.
- Bulk/block deals and BSE scrip map use process-working-directory paths. Promoter-buying catalyst detection also reads `process.cwd()/data/research/catalysts_cache.json`.
- Fundamental service maintains module-level LRU, in-flight, cooldown, and rate-limit state and may call external providers. Macro/news dashboard maintains module-level caches and live-fetch paths.
- Final picks fetch live Yahoo quotes; stock-news enrichment separately fetches/caches news. These output enrichments must be frozen or excluded from deterministic core comparisons and reported separately.

**Finding:** A separate `NsePipelineEngine.rootDir` clone alone cannot produce an end-to-end isolated replay of the recommendation/V3 layer. The singleton pipeline reads are a separate, code-level dependency from the previously documented CWD file reads and live service caches. A valid deterministic replay needs explicit dependency injection for the pipeline/history context (or a dedicated isolated process with all singleton imports bound to the frozen snapshot), plus frozen external/cache inputs and network-disabled fixtures. No such replay was executed in this check.

**Next valid path:** keep the full candidate-universe/recommendation replay gate OPEN. Do not report full-universe candidate counts, ranking deltas, or V3 outcome comparisons from a replay that only isolates the pipeline files while retaining the singleton `nsePipeline`. No production code, formulas, scoring, thresholds, ranking, selection rules, UI, or market data were changed by this read-only inspection.


## Additional replay-test infrastructure check — current unit-test boundary (2026-12-11)

A read-only inspection of `tests/nsePipeline.test.ts` and `server/nsePipeline.ts` checked whether the existing tests already provide an isolated recommendation replay harness:

- The test file imports and constructs `NsePipelineEngine` directly (7 constructor occurrences), which supports isolated tests of the pipeline engine itself.
- The inspected test file contains no module-mocking setup (`vi.mock`, `vi.doMock`, `mock.module`, or `jest.mock`) and no explicit replay/offline/frozen-input harness.
- `NsePipelineEngine` accepts `rootDir` through its constructor, but `server/swingBotEngine.ts` imports and calls the exported singleton `nsePipeline`. The existing engine tests therefore do not demonstrate that recommendation/V3 analysis can be rebound to a separate engine instance.
- This check is limited to the inspected test file and the identified call path; it is not a claim that no other test anywhere in the repository has mocks or replay helpers.

**Finding:** Current test evidence validates individual pipeline behavior but does not establish deterministic, offline, end-to-end replay of the recommendation/V3 path. A future replay harness must explicitly bind the recommendation engine to a supplied pipeline context, freeze file-backed and service-cache inputs, stub or capture network responses, and assert that no live network request occurs during replay. Keep this as an evidence gap; do not change production behavior or scanner formulas merely to make a replay report look complete.

No production code, market data, UI, scoring, thresholds, ranking, or selection rules were changed in this check.



## Test framework clarification and verification result (2026-12-11)

The previous replay-test infrastructure note should be read with the repository's actual test runner in mind. Current `package.json` defines the test command as `tsx --test server/*.test.ts server/services/*.test.ts src/utils/*.test.ts tests/*.test.ts`, and the inspected `tests/nsePipeline.test.ts` imports `describe` and `it` from Node's built-in `node:test`. It is not a Vitest test file. Therefore, the earlier mention of `vi.mock` was only one searched pattern and is not an appropriate framework-specific criterion; absence of that pattern does not itself prove that repository-wide mocking is unavailable. The scoped observation remains: the inspected test file shows no explicit module-mocking or offline replay setup, and the recommendation path remains bound to the module singleton described above.

The CI workflow for documentation commit `718e22dce6b55da57e6f8ab1455bd4abf4beaf45` subsequently completed successfully (run `48708069362`). All job steps passed, including NSE Security Master validation, typecheck, lint, unit/regression tests, application build, and production server-runner verification.

**Conclusion:** this CI result validates the repository checks for that documentation-only commit; it does not close the deterministic full recommendation replay evidence gap. No production code, market data, UI, formulas, thresholds, ranking, or selection rules were changed by this clarification.

## Additional recommendation-test coverage boundary (2026-12-11)

A repository-wide test-file inventory and targeted test inspection refined the earlier replay-test infrastructure finding:

- The project has dedicated service tests for `IndianStockDataService`. These tests inject mock Screener, NSE, and BSE client interfaces, so the repository does contain useful dependency-injection patterns at the fundamental-service boundary.
- Those service tests do not establish isolation of the outer `recommendStocksWithOpenAnalysis()` → `analyzeStockWithV3Bot()` flow. The recommendation code imports `getVerifiedFundamentals()` as a module function, imports the shared `nsePipeline` singleton, calls Yahoo through module-level fetch/cache helpers, and reads several research files from `process.cwd()`.
- `server/recommendedStocksCounts.test.ts` tests only the pure `summarizeRecommendedStocksCounts()` helper. It does not invoke the recommendation candidate filter, pre-score, V3 analysis, or final-pick enrichment.
- `server/phase5BulkAndNiftyRs.test.ts` tests bulk/block-deal summary helpers and Nifty relative-strength calculations, not the complete recommendation call path.
- No existing test found in this targeted inspection demonstrates a frozen-input, network-disabled end-to-end recommendation replay with a separately bound pipeline/history context. This is a scoped finding, not a claim that no useful mocks exist elsewhere.

**Updated conclusion:** existing tests provide reusable lower-level service-client injection patterns and unit coverage for selected recommendation helpers, but they do not close the full recommendation replay gap. The next valid implementation-free audit step is to specify the minimum replay contract: explicit pipeline/history context; frozen macro, bulk-deal, Yahoo, fundamental, catalyst and watchlist inputs as applicable; captured final quote/news enrichment or strict exclusion from deterministic comparisons; and a network-call guard that fails if replay attempts live access. Do not refactor production code or alter scanner rules merely to create the evidence. Full-universe replay remains OPEN; no candidate counts or ranking deltas are claimed.

No production source, market data, UI, formulas, thresholds, ranking, selection rules, or runtime settings were changed by this test-coverage inspection.

## Archive snapshot integrity boundary and latest audit CI (2026-12-11)

- The documentation-only commit `46313c6c4f08c89d8799e9e23ee649d523ad9500` completed workflow run `48708947302` with conclusion **SUCCESS**. The verify job passed the official NSE security-master validation, typecheck, lint, unit/regression tests, build, and production server-runner verification.
- Current `main` tree inspection found 221 dated Bhavcopy CSVs (including the extra manually added 10-Dec file noted above), 232 primary signal-session JSONs, 4 `data/inputs` files, 11 primary `data/research` files plus 10 backup files, and the official financial-results CSV. No dated Bhavcopy CSV exceeded 50 MiB in the inspected tree.
- The Bhavcopy archive reader does not use a separate per-file SHA-256 manifest. It validates GitHub listing metadata (expected repository URL, dated filename, positive declared size, <=50 MiB), compares local/downloaded byte count to the listing size, validates UTF-8, and runs `validateBhavcopyCsvText()` for date/schema/row integrity before accepting a download. This is meaningful structural validation, but it is not a cryptographic content-identity manifest for a frozen multi-input replay bundle.
- Existing archive tests cover malformed/HTML payloads, wrong dates, missing columns, duplicate headers/rows, malformed rows, oversized files, metadata and byte-size mismatch, invalid download origin, malformed UTF-8, and local-cache reconciliation. Retention tests require exactly 220 validated sessions and fail if the requested window is incomplete.
- The scheduled archive workflow runs after the expected EOD publication window and persists validated CSVs to `main`; it has both scheduled and manual-dispatch triggers. This audit did not dispatch it manually and does not claim a new archive run.
- Replay bundle conclusion remains unchanged: GitHub tree blob IDs and file sizes identify repository objects but are not a SHA-256 manifest of a captured runtime snapshot. Full deterministic recommendation replay still requires an immutable manifest/snapshot for every relevant data input and explicit isolation of shared singleton, process-working-directory caches, and live external providers.

No production source, Bhavcopy data, UI, formulas, thresholds, ranking, selection rules, or runtime settings were changed by this audit note.

## Scheduled NSE archive workflow run and retained-window verification (2026-12-11)

- GitHub Actions scheduled archive run **48731211705** completed **SUCCESS** (job `sync-and-persist` all steps green): [run](https://github.com/digitalmf78-pixel/Stock-under-observation-/actions/runs/48731211705).
- Run log's validation summary at that point: latest cached and latest expected EOD both `2026-12-10`; 221 validated files before retention; invalid files 0; recent history complete true; recent missing sessions empty. `2026-12-11` was listed unavailable because that day's EOD Bhavcopy is expected after market close, not as a data-integrity failure.
- Archive retention then succeeded with exactly **220 consecutive validated NSE sessions**, from **2026-01-20 through 2026-12-10**. The workflow pruned the oldest `sec_bhavdata_full_19012026.csv` and persisted the removal to `main` in commit `433639c9e8038916efed59db1cba64b7ea88e591`.
- Independent current-main tree inspection after that commit: 220 canonical dated Bhavcopy CSV files, aggregate 82,989,222 bytes (~82.99 MB); latest date 2026-12-10, earliest date 2026-01-20; no file exceeds 50 MiB. The archive therefore now matches the configured 220-session retention window, not the previous 221-file inventory.
- This establishes the scheduled archive job's validation/retention result for this run and durable pruning commit. It does not establish a complete frozen multi-input SHA-256 replay manifest or close recommendation-layer deterministic replay.

No scanner formulas, thresholds, score, ranking, selection rules, UI, or production code changed; the scheduled job only validated/persisted Bhavcopy archive retention.
