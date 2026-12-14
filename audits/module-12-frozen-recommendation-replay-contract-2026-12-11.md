# Module 12 — frozen recommendation replay contract (2026-12-11)

## Status and scope
This is an implementation-free audit contract defining the minimum evidence required before a full candidate-universe/recommendation replay can be considered valid. It does not claim a replay was run, provide candidate counts, or change production behavior.

**Gate: OPEN.** The existing source trace establishes that cloning only `NsePipelineEngine.rootDir` is insufficient to isolate the recommendation path. Do not report stage totals, candidate deltas, V3 outcomes, or final-pick comparisons until the controls below are met.

## Frozen input dependency matrix

| Dependency group | Required captured inputs / boundaries | Comparison treatment |
|---|---|---|
| NSE pipeline core | All retained validated Bhavcopy sessions; NSE trading calendar; security master; fundamental thresholds and metrics; free-source fundamental cache; live overrides; Indian fundamentals cache; bot screener cache; BSE scrip map; official XBRL filings; Nifty benchmark bars; catalysts and daily news caches; signal log/status/session history | Freeze byte-identically for both variants; use separate writable clones because pipeline initialization can generate/update signal state. |
| Pipeline-derived context | Full screener rows, symbol histories, overview, sector 1M return map, top-sector membership, trading-session dates, filings/XBRL and Nifty inputs consumed by the analysis | Capture and compare at each deterministic boundary; same source snapshot and same code except the explicitly selected series-row boundary. |
| Bulk/block deals | `data/research/bulk_block_deals_30d.json` read via `process.cwd()` | Freeze exact bytes and bind replay process to snapshot; temporary pipeline root alone does not isolate it. |
| Yahoo OHLCV / Nifty | Three-year per-symbol Yahoo bars; `bot_yahoo_cache.json`; Nifty cached history; module-global cache/in-flight state | Freeze cache contents and explicit bars. Disable network fallback and cache writes during replay. |
| Fundamental service | Disk cache plus module-level LRU, in-flight, cooldown, and rate-limit state; Screener/NSE/BSE fetched payloads used by the analysis | Capture provider responses and service state as replay fixtures. Network guard must reject outbound requests. No live provider calls during paired run. |
| Macro/news dashboard | One captured dashboard response including Yahoo macro series, NSE FII/DII and RSS-derived content as applicable; dashboard global TTL/in-flight cache | Inject same frozen dashboard object into both variants; no refresh/network access. |
| Catalyst / promoter inputs | Catalyst cache, promoter-buying evidence, news caches, BSE mapping and bulk/block-deal stores read from process working directory | Freeze exact files and make process working directory point at the snapshot. Include only evidence actually read by the path. |
| Watchlist scope | `watchlist.json` and selected scope, only if the replay is explicitly watchlist-scoped | Freeze selected scope; keep distinct from all-universe replay and label output accordingly. |
| Final output enrichment | Live Yahoo quote fields and stock-news badges | Either capture/freeze them as fixtures or exclude them from deterministic core comparison and report them separately. Never use them to define deterministic candidate counts. |

## Required replay procedure and evidence
1. Produce one immutable input bundle ID. Record Git commit, archive/session window, capture timestamp/as-of for each external dataset, file path, byte length, and **SHA-256** for every file. Git blob IDs alone are not SHA-256.
2. Materialize two independent writable roots from the exact same bundle. Verify the file manifests match before each run. Any generated signal/cache/output writes must stay inside that run's root.
3. Run a network-call guard that fails the replay immediately on any outbound request. Freeze or reset module-global caches between runs; do not let first-run cache mutations affect the second.
4. Toggle only the selected-series source-row boundary under audit. Keep all other code, parameters, filters, formulas, thresholds, score weights, rank behavior, and input bytes identical.
5. Capture per-stage counts and symbol-level membership/reason outputs at minimum: validated universe/security-master rows; screener-row availability; Delivery A/B and delivery quantity ratio; liquidity/RVOL; EMA21/RSI14 and tier; fundamental hard gate/freshness; pre-score and sector/ranking; deterministic pre-analysis candidate pool (including the top-20 cap); V3 stage only if all required inputs are frozen; final quote/news enrichments separately.
6. Store machine-readable stage output and deltas, plus run logs, bundle manifest, network-guard report, and test/CI evidence. Counts must reconcile from stage to stage; unavailable or incomplete stages are marked NOT RUN, never filled with inferred numbers.
7. Validate reproducibility: repeat each variant from fresh clones of the same bundle and confirm identical deterministic outputs/manifests. Any discrepancy blocks the gate and must be explained.

## Acceptance criteria
- [ ] Complete dependency call graph and required files are captured; no unbound process-cwd or module-global state remains.
- [ ] Byte-identical SHA-256 input manifests for both variants; separate writable roots.
- [ ] Network guard proves zero outbound calls and zero external cache refreshes.
- [ ] Same-head paired run changes only the selected-series boundary.
- [ ] Stage-level counts and symbol-level deltas are complete, reconciled, and reproducible.
- [ ] Live quote/news fields are either frozen or clearly excluded from deterministic comparison.
- [ ] CI/test evidence is recorded and the audit ledger is updated.
- [ ] Google AI Studio runtime behavior is separately correlated by user sync/runtime observation; repository CI does not establish deployed UI correctness.

## Known blockers from the current source trace
The recommendation flow reads shared `nsePipeline` singleton histories, uses process-cwd bulk/block-deal and catalyst/BSE-map inputs, has module-global Yahoo/fundamental/macro-news caches and live provider fallback, and separately enriches picks with live Yahoo quotes/news. An isolated `NsePipelineEngine.rootDir` alone cannot satisfy the contract. No full replay is claimed here.

No production code, market data, scanner formulas, selection rules, scoring, thresholds, ranking, or UI changed.


## Additional source-level isolation check (2026-12-11)

Checked the current `main` source locations against the proposed replay boundary:
- `server/swingBotEngine.ts` imports `nsePipeline` as a module singleton (top-level import), so recommendation execution is coupled to the default pipeline instance rather than a passed replay instance.
- `loadBulkDeals30D()` reads `data/research/bulk_block_deals_30d.json` using `process.cwd()` directly; missing or parse-failed file returns an empty deals array. A replay root passed only to `NsePipelineEngine` will not redirect this read.
- `hasRecentPromoterBuyingInCatalystCache()` likewise reads `data/research/catalysts_cache.json` from `process.cwd()` directly, returning false when absent or invalid.
- `server/nsePipeline.ts` exports `nsePipeline = new NsePipelineEngine()` as a singleton.

**Result:** source-level check confirms the isolation blockers described above remain present on `main`; no claim that a replay was executed. A valid offline paired replay currently requires an explicit dependency-boundary implementation (or a rigorously bound separate process), plus frozen provider/cache fixtures and a network-call guard. Since current user mandate is audit-only/no new features and no scanner rule changes, this is recorded as a replay blocker rather than implemented as a refactor. Production code and selection behavior remain unchanged.


## Test-fixture coverage review (2026-12-11)

Reviewed the current test suite entries relevant to replay isolation and recommendation flow: `server/recommendedStocksCounts.test.ts`, `server/swingRadarEngine.test.ts`, `server/services/indianStockDataService.test.ts`, `tests/nsePipeline.test.ts`, `server/dataStoragePersistence.test.ts`, and `server/catalystBulkBlock.test.ts`.

- Coverage present: count summarization unit cases; swing-radar computation with synthetic Screener/fundamental/macro/catalyst objects; selected Indian-data-service provider mock cases; direct `NsePipelineEngine` fixture/state tests; durable JSON store atomic-write/schema-recovery/locking tests; and bulk/block CSV parsing/dedup/window behavior.
- Coverage limitation: these tests exercise component functions and pipeline/persistence in isolation. They do not assemble the complete `recommendStocksWithOpenAnalysis` path with all required captured sources in two clean roots, compare same-head stage membership outputs, or demonstrate a process-wide outbound-network guard. CI workflow `.github/workflows/ci.yml` runs the standard test suite, typecheck, lint, build, and production runner check; no dedicated replay/network-guard job is defined there.
- Therefore, component tests/CI passing would not substantiate an end-to-end deterministic recommendation replay. This adds evidence for the existing replay gate; it does not duplicate the source-isolation finding or claim the replay was executed.

No production behavior changed. Full replay remains NOT RUN; gate OPEN.


## Frozen-input inventory and macro-dashboard injection check (2026-12-11)

### Tracked fixture inventory
The current `main` tree contains the principal replay data families: retained `data/cache/delivery` Bhavcopy CSVs; `data/inputs/fundamental_metrics.csv`, `fundamental_thresholds.json`, `nse_security_master.json`, and `nse_trading_calendar.json`; research caches for Screener, Yahoo OHLCV, BSE scrip map, bulk/block deals, catalysts, daily stock news, Indian fundamentals, live overrides, and Nifty benchmark; signal-history sessions/log/status; and `outputs/v8_official_financial_results_filings.csv` (the XBRL filing index). Presence in Git does not by itself prove the data is complete, current, or captured at a consistent as-of time; per-file byte/SHA-256 manifest and freshness validation remain required.

### Newly confirmed replay blocker
`getOpenMacroAndNewsDashboard()` currently accepts only `allRows`, `marketSentimentScore`, `ema21BreadthPct`, and optional `forceRefresh`. On a cold module cache it directly starts Yahoo macro requests, NSE FII/DII requests, and RSS feed requests; it has no parameter for a frozen dashboard response or injected provider functions. It also relies on module-level `cachedDashboard` and `inFlightDashboardPromise`. Therefore the earlier replay-contract requirement to "inject the same frozen dashboard object" is not currently achievable through this public function signature alone. A valid replay needs a test-only dependency seam or a separately captured/replayed process boundary, plus reset/guarding of the module globals; no such seam or full process harness was found in the reviewed tests.

This is an audit finding, not an implementation request under the current no-new-feature/no-rule-change instruction. No production code or market data changed. Full replay remains NOT RUN; gate OPEN.


## Fundamental/Yahoo cache and working-directory isolation check (2026-12-11)

### Newly confirmed source-level blockers
- `server/swingBotEngine.ts`: Yahoo 3Y OHLCV cache is a module-global `memoryBotCache`; both disk reads and writes target `process.cwd()/data/research/bot_yahoo_cache.json`. A fresh replay root is not accepted by `fetchAndCacheYahooForSymbol()`; on cache miss/expiry it makes live Yahoo requests, and successful bars are persisted.
- `server/services/fundamentalService.ts`: fundamental lookup uses module-global LRU (max 500, 12h TTL), in-flight request map, failure-cooldown map, and service metrics. `getVerifiedFundamentals()` loads its disk cache via `loadIndianFundamentalsCache()` without a root argument, performs live Screener and NSE/BSE quote calls, may invoke further BSE/NSE filing probes, and saves through the default process-cwd path. No reset/injection API for these service globals was found in the inspected module.
- `server/indianFundamentals.ts`: although `loadIndianFundamentalsCache(rootDir)` can read an explicitly supplied root, the fundamental service does not pass one. Additional Screener shareholding cache and BSE scrip-map helpers always use `process.cwd()`; rate-limit/circuit-breaker counters and wait queue are module-global. The isolated-root option on one cache helper therefore does not isolate the complete fundamental lookup path.
- `server/openMacroNewsEngine.ts`: Nifty benchmark helpers accept `rootDir`, but dashboard cache/in-flight promise and fallback Nifty bars are module globals. Dashboard fetch path remains live-network based, as separately documented above.

### Replay impact
Two replay variants in the same process can share warmed cache state or cooldown state; a cold/expired cache can issue live outbound requests and write to the real working-directory cache. A cloned pipeline root alone does not isolate Yahoo or fundamental inputs. The current replay contract therefore still lacks a demonstrated way to bind all data reads/writes, reset all relevant globals, and fail closed on outbound networking.

No production code or tests changed. This is audit evidence only; no scanner formula, threshold, score, ranking, stock-selection behavior, UI, or market data changed. Full replay remains NOT RUN; gate OPEN.



## Current-main dependency-boundary revalidation (2026-12-14)

Rechecked the four principal recommendation/replay dependency files on current `main` (head `92a7ff1992e3b9ed01cd494ca8025f0cc706663e`):
- `server/swingBotEngine.ts` blob `8161f67401bdbcaa7b993cdaad7a6418486bca83`: `recommendStocksWithOpenAnalysis(options?: { limit?: number })` still reads the module pipeline singleton and invokes the macro dashboard and process-cwd bulk-deal loader. `analyzeStockWithV3Bot` still exposes only partial dashboard/sector/deals/rows options and directly reads singleton pipeline detail/context; Yahoo chart fetch/cache remains internal.
- `server/openMacroNewsEngine.ts` blob `762d52a602ab19914c1d0a2684044fe480c73d46`: dashboard builder still has no frozen dashboard/provider/clock/cache injection; module-global dashboard/in-flight state remains and cold path performs Yahoo/NSE/RSS fetches.
- `server/services/fundamentalService.ts` blob `17af65510bb6c357e7c505268654c53c10743ff3`: recommendation fundamental path still calls the default service flow and loads the process-default cache; no end-to-end replay service/root/cache injection was identified in this recheck.
- `server/indianFundamentals.ts` blob `a918cb669015e8c0a005abc4e965e1342bb0b6d8`: BSE scrip-map and Screener cache paths remain tied to `process.cwd()`; outbound fetch and module-global cooldown/slot state remain.

**Revalidation result:** the previously documented isolation blockers remain present on current `main`; no new dependency seam or replay/network-guard implementation was found. This is a targeted source-drift confirmation, not a new full call-graph audit and not a replay execution. No production code, tests, data, formulas, thresholds, ranking, or selection rules changed.

**Disposition unchanged:** full deterministic paired candidate-universe replay remains NOT RUN / OPEN. Under the current audit-only scope, do not add a partial seam or helper-only test and do not label the replay gate PASS. A future implementation would require explicit authorization for a test-only dependency harness, with production defaults and all scanner behavior unchanged.
