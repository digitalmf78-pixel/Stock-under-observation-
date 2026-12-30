# AIMI Consolidated Remediation Register

Updated: 2026-12-30  
Branch: `audit/aimi-consolidated-remediation`  
Base: `7ac4fe07b4b878b1af0dfd6fe1dd7a157680fa16`  
Latest code-bearing commit: `d545ff3d801ef9d75aa67c56b410ac2c313136d7`; exact-head CI PASS (`52674480893`, 1,335 passed / 0 failed / 1 skipped, Module 12 Frozen Replay PASS). Newer PR head commits are documentation-only.

Status meanings:
- **CODED — SOURCE CI PASS:** source change is included in code-bearing commit `d545ff3d` verified by run `52674480893`; live runtime/database integration may remain open.
- **PARTIAL:** only the stated portion is addressed; additional work remains.
- **OPEN:** no verified remediation yet.
- **CLOSED:** explicitly resolved with evidence/confirmation.

Verification reconciliation (2026-12-30): latest code-bearing commit `d545ff3d801ef9d75aa67c56b410ac2c313136d7` passed exact-head CI run `52674480893`: Typecheck, Lint, Unit/Regression Tests (1,335 passed, 0 failed, 1 skipped), Build, production runner check, and Module 12 Frozen Replay all SUCCESS. The PR head after that code-bearing commit contains documentation-only updates; compare confirms only `docs/AIMI_STORAGE_ARCHIVE_DESIGN.md` and `docs/AIMI_CONSOLIDATED_REMEDIATION_REGISTER.md` changed. These results verify source CI, not live SQL connectivity, runtime deployment, filesystem persistence, or AI Studio activation. PR #232 remains Draft/unmerged.

| ID | Severity | Status | Affected files / call-sites | Root cause and impact | Required remaining fix / regression evidence |
|---|---|---|---|---|---|
| AIMI-24-01 | HIGH | OPEN | `.github/workflows/brain-watch.yml`, `scripts/run-brain-watch.mjs` | Workflow runs Brain work in GitHub Actions and commits research JSON to main, contrary to AI Studio primary runtime. Live evidence during this audit: main commit `57988b7ff77bcff0039a4fd5193480ad0402dca3` (2026-12-29) changed only `data/research/brain/brain_brief.json` with message `Update Silent AI Brain watch snapshot`. | Replace with trigger-only workflow after safe M2M auth and durable cycle endpoint; test no GitHub state commits and no secrets. |
| AIMI-24-02 | HIGH | OPEN | `server/agentFeedPoller.ts`, `server.ts` scheduler startup, `.github/workflows/brain-watch.yml` | The 10-minute feed poller is an in-process `setInterval` started only after the HTTP server listens; it stops when the Cloud Run process sleeps/restarts/scales to zero. The GitHub six-hour workflow runs a separate Brain process in Actions and does not wake or trigger the AI Studio app's feed poller. | Prove a no-cost external trigger that calls the AI Studio runtime, durable feed checkpoints, heartbeat and missed-run recovery; do not claim 24/7 before live uptime/coverage proof. |
| AIMI-24-03 | HIGH | CODED — EXACT-HEAD CI PASS | `server/nsePipeline.ts`, `server/agentScannerAdapter.ts`, adapter tests | Scanner used a current reference date rather than the latest validated EOD date. | Regression proves calendar date 2026-12-29 still reads validated 2026-12-28 EOD rows; exact-head CI `52537311793` PASS. Live AI Studio readiness remains unproven. |
| AIMI-24-04 | HIGH | OPEN | `server.ts` Brain run route, `server/adminAuth.ts` | In-memory Admin passcode token is not headless machine-to-machine authentication. | Implement narrowly scoped OIDC/WIF or signed trigger with replay protection; never put SQL credentials in Actions. |
| AIMI-24-05 | HIGH | OPEN | Brain route, feed poller, event consumer, forecast workers | No single ordered, resumable research cycle orchestrates all stages. | Add idempotent cycle coordinator, durable stage checkpoints, retries and partial-run recovery; test interruption/restart. |
| AIMI-24-06 | HIGH | OPEN | Forecast generation worker/state file | Progress is local JSON and lacks demonstrated cross-host durability. | Retain JSON authority; later add non-blocking shadow persistence and restart/DB-outage tests. |
| AIMI-24-07 / 24-21 | HIGH | CODED — EXACT-HEAD CI PASS | `server/agentScannerAdapter.ts`, adapter tests | Scanner adapter hid load failures without useful safe diagnostics. | Safe error-name diagnostic committed; exact-head CI `52537311793` PASS. Regression keeps exception details out of public diagnostics. |
| AIMI-24-08 | HIGH | CODED — EXACT-HEAD CI PASS; MULTI-HOST RECOVERY OPEN | `server/agentForecastLifecycleWorker.ts`, lifecycle tests | In-memory lifecycle cursor resets after restart. | Cursor persists in atomic JSON; rotation uses append-only ISSUED ordering so terminal cursor rows cannot reset the scan and starve later forecasts. Restart and terminal-cursor fairness regressions plus exact-head CI `52537311793` PASS; still process-local/filesystem only. |
| AIMI-24-09 | HIGH | OPEN | Feed/event/forecast worker schedulers | Independent timers lack ordered orchestration and missed-run recovery. | Covered by cycle coordinator and external trigger; test idempotency and every restart boundary. |
| AIMI-24-10 | HIGH | PARTIAL | `src/db/schema.ts`, `drizzle/0000_aimi_shadow_contract.sql` | Legacy `aimi_events` cannot represent full Event Store queue/provenance/lease contract. | Separate `agent_event_records` shadow table and migration added; no live migration/dual-write or parity test yet. |
| AIMI-24-11 | HIGH | PARTIAL | `src/db/schema.ts`, `drizzle/0000_aimi_shadow_contract.sql` | Legacy `casebook_entries` is not the newer scoped evidence Casebook contract. | Separate `agent_event_case_records` table retains full evidence JSON; migration and parity remain unexecuted. |
| AIMI-24-12 / 24-19 | HIGH | PARTIAL | `src/db/schema.ts`, `drizzle/0000_aimi_shadow_contract.sql` | Mutable SQL forecast row cannot preserve append-only JSON lifecycle history. | Separate `forecast_ledger_events` stores record ID, forecast ID, type, timestamp, schema version and full event JSON; migration and parity remain unexecuted. |
| AIMI-24-13 | HIGH | PARTIAL — LOCAL JSON RESUME CODED; SHARED/DURABLE RECOVERY OPEN | `server/agentWorkerCheckpointMirror.ts`, `server/agentFeedPoller.ts`, `server/agentEventConsumer.ts`, `server/agentForecastLifecycleWorker.ts`, `server/agentForecastGenerationWorker.ts`, `server/agentPriceContextRefresh.ts` | The four cursor/stateful workers read their own JSON state files; the event consumer resumes from durable event status/lease fields in the JSON Event Store. The SQL `worker_checkpoints` mirror is optional, write-only, and not used as a resume source. Local files and `withFileLock` do not establish recovery across Cloud Run instance replacement or multiple hosts. | Keep local JSON cursor recovery for single-filesystem restarts, but do not claim multi-host recovery. Once SQL connectivity and migration are verified, implement a versioned SQL checkpoint read/claim protocol with lease fencing and safe reconciliation; prove restart and two-instance recovery. No SQL read/write until readiness is verified. |
| AIMI-24-14 | HIGH | PARTIAL | `server/routes/aimiStoreRoutes.ts` | Firebase authentication alone allowed ordinary authenticated users to mutate shared checkpoint/event/casebook/forecast state. | Checkpoint and shared POST routes now require Admin passcode; route integration tests and ownership policy still needed. |
| AIMI-24-15 | HIGH | PARTIAL | `server/routes/aimiStoreValidation.ts`, `server/routes/aimiStoreRoutes.ts` | Invalid dates, limits, coercions and malformed values could become valid-looking queries/writes. | Strict limit/date/number/boolean/object/timestamp/status/horizon validation and 64 KiB JSON payload cap committed with parser tests; complete string limits/enums and route integration tests remain. |
| AIMI-24-16 / 24-24 | HIGH | CODED — EXACT-HEAD CI PASS | `server.ts` route mounting | SQL router was mounted after generic Scanner warmup middleware and was unnecessarily blocked by Scanner readiness. | Router now mounts before warmup; route/startup regression and exact-head CI `52537311793` PASS. Live AI Studio route behavior and SQL readiness remain unverified. |
| AIMI-24-17 | MEDIUM | CODED — EXACT-HEAD CI PASS; LIVE MIGRATION NOT RUN | `drizzle/`, `src/db/drizzle.config.ts` | No tracked migration history existed. | Additive versioned SQL migration, Drizzle journal and safety README committed; validate with CI/Drizzle tooling, but do not apply live without explicit approval. |
| AIMI-24-18 | HIGH | OPEN / UNVERIFIED | `src/db/index.ts`, `src/db/drizzle.config.ts`, AI Studio runtime config | Repository source does not prove the actual Cloud SQL connector/SSL path. | Verify runtime connection path and certificate/connector behavior from the actual host; do not infer insecurity from `ssl: false` in Drizzle CLI config alone. |
| AIMI-24-20 | HIGH | PARTIAL | `server/aimiStoreValidation.test.ts`, `server/routes/aimiStoreRoutes.test.ts`, SQL routes/store | Dedicated SQL route integration tests were absent. | HTTP route coverage now includes auth gates, symbol filters, event conflicts, DB error mapping, read-only readiness, Casebook partial updates and checkpoint patch semantics. Ownership policy, real PostgreSQL concurrency/parity, DB-timeout behavior and JSON-primary outage isolation remain unverified. |
| AIMI-24-22 | HIGH | CODED — EXACT-HEAD CI PASS | `server/agentFeedPoller.ts`, poller tests | Aggregate status could report UNAVAILABLE even when non-Scanner feeds succeeded. | PARTIAL aggregate status correction committed with regression test; exact-head CI `52537311793` PASS. |
| AIMI-24-23 | — | CLOSED | User-confirmed AI Studio/GitHub parity | User explicitly confirmed full sync. | No sync action needed or performed. |
| AIMI-24-25 | HIGH | PARTIAL / UNVERIFIED | `server/routes/aimiStoreRoutes.ts`, `src/db/index.ts` | Lazy SQL pool had no demonstrated readiness query. | Admin-only read-only SELECT 1 endpoint added; no live query executed, so DB reachability remains unverified. |
| AIMI-24-27 | MEDIUM | PARTIAL — CODED / EXACT-HEAD CI PASS | `server.ts`, `server/agentForecastLifecycleWorker.ts`, `server/agentPriceContextRefresh.ts`, `server/agentFeedPoller.ts` | AIMI scheduler startup was coupled to the long sequential NSE warmup, delaying independent workers. | Five schedulers now bootstrap at HTTP listen; Scanner/EOD-dependent workers defer until validated data is ready. Worker-level readiness tests exist; full startServer warmup-failure/process integration remains. |
| AIMI-24-28 | MEDIUM | CODED — EXACT-HEAD CI PASS | `server/agentFeedPoller.ts`, poller tests | A thrown Scanner symbol loader prevented independent market announcements and macro feeds from running. | Scanner load errors are isolated; independent feeds continue and result is PARTIAL when they succeed. Regression added. |
| AIMI-24-29 | MEDIUM | PARTIAL — CODED / EXACT-HEAD CI PASS | Five AIMI scheduler modules and `server.ts` | Scheduler stop methods did not await active cycles; shutdown could exit while work was in flight. | All five stop methods now await active ticks; server drains with a 9-second deadline and 10-second hard stop. Five deferred-cycle tests and deadline helper tests added; full OS signal/process and forced-deadline integration remains. |
| AIMI-24-30 | MEDIUM | CODED — EXACT-HEAD CI PASS | `server/agentEventStore.ts`, `server/agentEventConsumer.ts` | Expired event leases bypassed exponential retry backoff and could be reclaimed immediately. | Lease recovery now applies the consumer's capped exponential retry delay; retry-boundary and terminal-attempt regressions added. |
| AIMI-24-31 | MEDIUM | PARTIAL — CODED / EXACT-HEAD CI PASS | `server.ts`, `server/agentServerLifecycle.ts` | Delayed startup could continue through shutdown and reach later startup work. | A shared lifecycle owns/cancels the delayed startup timer and blocks worker bootstrap/post-warmup continuation after shutdown. Helper tests added; already-running warmup operations are not forcibly aborted, and process-level SIGTERM/SIGINT integration remains. |
| AIMI-24-32 | MEDIUM | CODED — EXACT-HEAD CI PASS | `server.ts`, `server/agentServerLifecycle.ts`, lifecycle tests | `process.once` removed a signal listener after the first SIGTERM/SIGINT; a repeated same signal could fall through to Node's default immediate termination during graceful drain. | Persistent signal handlers remain installed until process exit; the shared shutdown guard keeps cleanup idempotent. Repeated-signal regression and exact-head CI `52537311793` PASS. |
| AIMI-24-33 | MEDIUM | CODED — EXACT-HEAD CI PASS | `server.ts`, `server/agentServerShutdownController.ts`, shutdown controller tests | Server shutdown's signal/drain/close/exit sequence was embedded in `startServer()` and lacked real process-level verification of graceful and forced-deadline behavior. | Production shutdown controller is wired into `server.ts`; child-process SIGTERM tests cover clean drain and forced deadline/non-zero exit. Exact-head CI `52537311793` PASS. Full startServer plus real NSE warmup remains open. |
| AIMI-24-34 | MEDIUM | CODED — EXACT-HEAD CI PASS | `server/agentWorkerShutdown.ts`, `server/agentServerShutdownController.ts`, shutdown tests | `Promise.allSettled` treated rejected scheduler stops as a successful drain; synchronous stop/Vite-close throws could also bypass orderly HTTP close. | Drain succeeds only when every stop fulfills; scheduler stops are promise-wrapped to capture synchronous throws, and Vite close is wrapped so HTTP close still runs. Added rejected-stop and synchronous stop/Vite failure regressions. |
| AIMI-24-35 | LOW | CODED — EXACT-HEAD CI PASS | `server/agentServerShutdownController.ts`, `server.ts`, shutdown controller tests | HTTP server close callback errors were ignored, so shutdown could report exit code 0 even when HTTP close failed. | Close callback now accepts the Node error argument, logs close failures, and exits non-zero if either worker drain or HTTP close fails. Added callback-error regression. |
| AIMI-24-36 | LOW | CODED — EXACT-HEAD CI PASS | `server/agentServerShutdownController.ts`, shutdown controller tests | Vite close failures were logged/absorbed without affecting final exit status, so shutdown could report success despite an incomplete Vite shutdown. | Track Vite close failure, continue to HTTP close, and exit non-zero if Vite close fails. Added a Vite-only failure regression asserting HTTP close still runs and exit code is 1. |

| AIMI-24-43 | HIGH | CONFIRMED — OPEN | `server/brainCoordinator.ts` `defaultLoadBrainInputs`, `compactSummary`, Gemini synthesis prompt | The coordinator loads announcements, macro cache, Catalyst Sidecar, and limited per-symbol stock news, but the Gemini prompt receives only aggregated metrics/counts, sector names, and at most two shortlist verdict summaries. Individual event headlines, source URLs, publication times, verification status, and event evidence are omitted from the synthesis input; macro cache contributes FII/DII only. | Build a bounded, point-in-time event-evidence projection for the existing Brain report (headline, source, URL, event/published time, symbol/sector, verification/freshness, counter-evidence); retain strict no-fabrication and causality boundaries. Add tests proving selected source-backed events reach the model input without raw Bhavcopy dumps. |
| AIMI-24-44 | HIGH | CONFIRMED — OPEN | `.github/workflows/brain-watch.yml`, `scripts/run-brain-watch.mjs`, `server/brainCoordinator.ts` | Morning and EOD scheduled triggers are not passed as distinct cycle types or time windows. Both paths call the same coordinator and the Gemini prompt is hard-coded to an “EOD Multi-Department AI Brain brief”; there is no previous-report cutoff or explicit 24-hour review window. | Pass an explicit cycle type and bounded IST/UTC window into the coordinator; implement distinct Morning Intelligence and EOD report framing with deterministic previous-run cutoff. Add workflow/CLI/coordinator tests for each schedule and window. |
| AIMI-24-45 | HIGH | CONFIRMED — OPEN | `scripts/run-brain-watch.mjs`, `server/brainCoordinator.ts` `defaultLoadBrainInputs` | Normal morning/EOD runs do not set `refreshRiskWatch`; the coordinator therefore loads cached market announcements and sector snapshot without forcing a fresh fetch. Only the separate six-hour risk-watch path calls the live refresh functions. The EOD trigger at 16:00 IST can consequently synthesize from an earlier cached snapshot rather than a current EOD refresh. | Refresh required announcement/sector sources at the start of each full report, with bounded timeouts, per-feed partial status and last-success timestamps; do not let one failed source erase other coverage. Add tests that full report cycles refresh and clearly label stale/unavailable feeds. |

| AIMI-24-46 | HIGH | CONFIRMED — OPEN | `server/brainCoordinator.ts` `doesRawBriefMatchDesks`, `runSilentBrainCoordinatorUnlocked` | The fast idempotency path returns the cached Brain Brief when the EOD session date and five desk sidecars match. It does not fingerprint announcement, Catalyst Sidecar, stock-news, macro/event-feed inputs or report-window changes. New catalyst/news evidence can therefore be ignored even when it arrives after the previous brief, provided the five desks are unchanged. | Include all report-relevant feed snapshots and time-window identity in the idempotency fingerprint; only skip when every evidence source is unchanged. Add regression changing announcements/Catalyst inputs while keeping the session date and desk sidecars constant; coordinator must rerun synthesis. |

| AIMI-24-47 | MEDIUM | CONFIRMED — OPEN | `server.ts` `POST /api/brain/run`, `server/brainCoordinator.ts` | The Admin-protected full Brain run endpoint has no request rate limit or per-cycle idempotency key. The `refresh`/body force option bypasses the coordinator's fast cache path, so repeated authorized or compromised-token requests can serialize repeated full runs and consume compute/Gemini quota. | Add a modest per-admin cooldown and stable cycle/run idempotency; deduplicate concurrent/repeated forced requests and expose 429/retry timing. Add route tests for bursts and forced duplicate runs. |
| AIMI-24-48 | LOW | CONFIRMED — OPEN | `server.ts` `POST /api/brain/run` | `Boolean(req.body?.force)` treats non-empty strings such as `"false"` as true, unintentionally forcing a full Brain run when the caller sends a string-typed false value. | Accept only a JSON boolean (`req.body.force === true`) and reject invalid types or treat them as false; add tests for true, false, `"false"`, `"0"`, and object values. |

| AIMI-24-49 | HIGH | PARTIAL — GEMINI SUPPRESSION CODED; DATA-ONLY INGESTION/PERSISTENCE OPEN | `.github/workflows/brain-watch.yml`, `scripts/run-brain-watch.mjs`, `server/brainCoordinator.ts`, `server/brainCoordinator.test.ts` | The six-hour `--refresh-risk-watch` path previously entered Gemini synthesis. It still runs deterministic coordinator/desk refresh work, but now explicitly skips Gemini whenever `refreshRiskWatch` is true. | Separate the remaining deterministic desk refresh from report orchestration and persist feed observations into the AI Studio durable Event Store; retain the regression test that asserts zero Gemini calls during six-hour refresh. |
| AIMI-24-50 | HIGH | CONFIRMED — OPEN | `.github/workflows/brain-watch.yml`, `scripts/run-brain-watch.mjs`, `data/research/` persistence | The six-hour GitHub Actions job runs the coordinator in an ephemeral runner and does not call the AI Studio app's feed poller or durable Event Store. Its persistence step stages only `data/research/brain/*.json`; refreshed announcement/sector/feed observations outside that path are not persisted by the workflow and disappear when the runner ends. | Make the six-hour trigger call the AI Studio runtime's authenticated durable ingestion endpoint, or use an explicitly approved persistent store; retain source event IDs, timestamps and feed checkpoints. Add a two-run test proving the second cycle can see observations from the first without relying on GitHub workspace state. |

| AIMI-24-51 | HIGH | CONFIRMED — OPEN | `server/agentForecastLedger.ts` `AGENT_FORECAST_LEDGER_MAX_EVENTS`, `AGENT_FORECAST_LEDGER_MAX_BYTES`, `appendEvent` | The append-only Forecast Ledger stops accepting events at 50,000 records or 128 MiB and has no archive/segment rotation path. The cap is fail-closed, but once reached new ISSUED and lifecycle events cannot be appended; forecast generation stops and lifecycle resolution cannot be recorded. Each write also preserves a full `.bak` copy. Existing tests do not exercise capacity exhaustion or recovery/rotation. | Add immutable segmented archival/rotation with a stable index and PIT-safe reads; keep history available while bounding the active file. Add tests for event-count and byte thresholds, rollover, restart and lifecycle resolution across segments. Do not delete immutable history. |

| AIMI-24-52 | HIGH | FIX CODED IN PR #232 — SOURCE CI PASS; AI STUDIO SECRET CONFIGURATION REQUIRED BEFORE SYNC | `server/adminAuth.ts`, `server.ts`, `server/adminAuth.test.ts` | Production previously auto-generated or fell back to a local `.session_secret` file/process key when `SESSION_SECRET` was absent or weak. AI Studio debug logs showed a weak 6-character configured value; cross-instance persistence of the fallback was not proven. | Production startup now fails closed unless `SESSION_SECRET` passes the strong-secret validation (minimum 32 characters and no placeholder). Admin signing no longer has a production local-file/process-random fallback. Added missing/weak/valid production startup tests. Before any AI Studio sync, operator must set/rotate a strong shared secret in the deployment secret configuration; never put the value in source or logs. Multi-instance consistency still requires runtime verification. |
| AIMI-24-53 | MEDIUM | FIXED IN PR #232 — DOCS UPDATED; RUNTIME ENV UNVERIFIED | `.env.example`, `src/db/index.ts`, `src/db/drizzle.config.ts`, `docs/AIMI_SQL_MIGRATION_BASELINE.md` | Runtime SQL and Drizzle migration variable names are now documented separately, including least-privilege guidance and the unverified connector/TLS contract. Actual AI Studio environment values remain uninspected. | Keep runtime and migration credentials separate; privately verify actual AI Studio variables and Cloud SQL network/TLS policy before enabling SQL. Never commit or log secret values. |
| AIMI-24-54 | MEDIUM | CONFIRMED — OPEN | `server/authRateLimiter.ts` `AuthRateLimiter.loginStore`, `setupStore`; `server.ts` auth route wiring | Login/setup throttling is held only in process-local `Map` instances. A restart clears all failed-attempt history, and requests distributed across multiple Cloud Run instances receive independent five-attempt/three-setup-attempt budgets. This weakens brute-force protection under scale-out or repeated cold starts. | Use a bounded shared rate-limit mechanism already available in the free-tier app environment, or enforce a clearly documented single-instance/upstream limit; retain IP normalization and avoid trusting spoofable forwarded headers. Add multi-instance/restart tests. Do not add a paid dependency without approval. |

## Additional integrity findings

| ID | Severity | Status | Affected files | Root cause / impact | Remaining fix / test |
|---|---|---|---|---|---|
| S0-01 | HIGH | PARTIAL | SQL routes | Firebase auth was not sufficient authorization for shared writes. | Admin auth added to checkpoint and shared POST routes; verify integration and preserve read access. |
| S0-02 | HIGH | PARTIAL | `src/db/aimiStore.ts` Casebook upsert | Case-key upsert can overwrite a shared case record. | Writes now Admin-only; define immutable/merge semantics and audit actor provenance before dual-write. |
| S0-03 | MEDIUM | CONFIRMED — OPEN | `src/middleware/auth.ts` (`requireAuth`) | Calls Firebase Admin `verifyIdToken(token)` without `checkRevoked=true`; revoked Firebase ID tokens can continue passing this middleware until expiry. The existing security tests cover Admin passcode-token revocation, not Firebase ID-token revocation. | Apply revocation checking to sensitive routes (or an explicitly justified global policy) and add an integration regression proving a revoked Firebase token receives 401. |
| S0-04 | HIGH | PARTIAL — EXACT-HEAD CI PASS | SQL route validators | NaN limits and impossible dates could pass weak validation. | Strict digit-only limits and real calendar date roundtrip added; exact-head CI `52537311793` PASS. Live SQL integration remains unverified. |
| S0-05 | HIGH | PARTIAL | SQL routes | Enum, range and size validation was incomplete. | Status/horizon and several field types now validated; full field limits/enums/body cap remain. |
| S0-06 | HIGH | CODED — EXACT-HEAD CI PASS | SQL routes and validators | Boolean/numeric/date coercion could silently alter values. | Strict parsers and bounded optional checkpoint fields are covered by route/parser regressions; exact-head CI `52537311793` PASS. Cross-field Casebook outcome integrity remains separately open as S0-18. |
| S0-07 | MEDIUM | CODED — EXACT-HEAD CI PASS; DISTRIBUTED LIMIT OPEN | SQL write routes | No modest shared-write rate limit was established. | 30 writes/identity/minute added to privileged POST routes with HTTP 429; pure tests and exact-head CI `52537311793` PASS. Limiter remains per-process, not distributed. |
| S0-08 | HIGH | PARTIAL | `src/db/schema.ts`, `src/db/aimiStore.ts` | Same event key with different payload could silently appear as duplicate. | Canonical SHA-256 hash and HTTP 409 conflict behavior added; DB integration/concurrency test remains. |
| S0-09 | HIGH | OPEN | JSON/SQL dual-write boundary | SQL failure isolation from authoritative JSON writes is not implemented/proven. | Implement async outbox/shadow writes only after approval; prove SQL timeout/outage never blocks or corrupts JSON. |
| S0-10 | HIGH | OPEN | GitHub Actions trigger | No safe M2M trigger authentication exists. | Resolve with OIDC/WIF or signed one-use HMAC, expiry and replay protection. |
| S0-11 | HIGH | PARTIAL | SQL schema and JSON stores | Legacy SQL tables did not match Event Store, Casebook and Forecast Ledger contracts. | Separate lossless shadow schemas and versioned migration committed; migration/parity tests pending. |
| S0-12 | HIGH | CODED — EXACT-HEAD CI PASS | `src/db/aimiStore.ts`, `src/db/aimiStoreSafety.ts` | PIT casebook query could expose outcomes before maturity cutoff. | Forward outcome and MAE are masked unless a valid cutoff AND valid maturity date are present and maturity <= cutoff. Missing-cutoff fail-closed regression and exact-head CI `52537311793` PASS. |
| S0-13 | MEDIUM | CONFIRMED DEPENDENCY ADVISORY — OPEN; EXPLOITABILITY NOT ESTABLISHED | `package.json`, `bun.lock` (`drizzle-kit@0.31.11` → `@esbuild-kit/esm-loader@2.6.5` → `@esbuild-kit/core-utils@3.3.2` → nested `esbuild@0.18.20`) | Nested esbuild 0.18.20 is within GHSA-67mh-4wv8-2f99 affected range (<=0.24.2; fixed 0.25.0). `drizzle-kit` is currently in production dependencies. Advisory describes cross-origin access to the esbuild development server; repository source has no direct `esbuild.serve` use, so actual exploitability through this loader is not established. | Move CLI-only `drizzle-kit` to devDependencies or remove the legacy loader when compatible; verify production dependency tree and preserve Drizzle migration/build tests. Do not apply a broad override without compatibility testing. |
| S0-25 | HIGH | CODED IN PR #232 — SOURCE CI PASS; LIVE FIREBASE VERIFICATION OPEN | `server/adminAuth.ts`, `src/utils/authClient.ts`, `src/lib/firebase.ts`, `server/routes/aimiStoreRoutes.ts`, `server/adminAuth.test.ts`, `server/routes/aimiStoreRoutes.test.ts` | Admin HMAC now reads `X-Admin-Token` separately while Firebase retains `Authorization: Bearer`. The browser Admin client sends the dedicated header and preserves legacy Admin-only Bearer behavior; `firebaseAuthFetch` adds the Admin header when a session exists. | Complete exact-head typecheck, lint, unit/regression and build checks. HTTP integration verifies real Admin-token validation with the Firebase middleware contract stubbed; verify an actual Firebase-authenticated request in the deployed runtime only after an approved AI Studio sync. Reject missing/invalid credentials; never weaken either gate. |
| S0-26 | MEDIUM | CONFIRMED — OPEN | `server/routes/aimiStoreRoutes.ts` `POST /casebook` | `deliveryPct` is parsed with `parseOptionalFiniteNumber`, not `parseOptionalPercentage`; negative or above-100 values are accepted into Casebook evidence. | Use the percentage validator and add route regressions: reject values below 0 and above 100; accept boundary values 0 and 100 and preserve null/omitted patch semantics. |
| S0-27 | MEDIUM | CONFIRMED — OPEN | `server.ts` `POST /api/auth/logout`, `server/adminAuth.ts` `revokeToken` | Logout accepts an arbitrary Bearer string and `revokeToken` parses unverified payload claims before checking token authenticity; no logout rate limiter is attached. Unique invalid tokens can be persisted in the revocation map, and attacker-controlled far-future `exp` values can keep entries for an excessive period, causing repeated full-file writes and unbounded revocation-store growth. | Verify the Admin token signature before storing revocation, reject invalid/oversized tokens, derive expiry only from a verified token, and add a modest logout limiter. Add tests proving invalid tokens do not change the store and a valid token is revoked. |
| S0-28 | MEDIUM | CONFIRMED — OPEN | `server/adminAuth.ts` `saveRevocationStore`, `server.ts` `POST /api/auth/logout` | Revocation-store persistence exceptions are swallowed; logout always returns `{ok:true}`. If the revocation file cannot be written, the token is revoked only in process memory and can become valid again after restart until its 24-hour expiry. | Make persistence failure observable and fail closed (do not report logout success unless durable revocation succeeds; use a safe fallback such as signing-key rotation if appropriate). Add a restart test with a deliberately failing revocation-store path. |
| S0-29 | MEDIUM | CONFIRMED — OPEN | `server/routes/aimiStoreRoutes.ts` `POST /casebook`; `src/db/aimiStore.ts` `upsertCasebookEntry` | Outcome fields are write-once via `coalesce(existing, excluded)`, but the route permits `forwardOutcome5dPct` or `maxAdverseExcursionPct` to be written without a matching maturity date. That premature value is masked on reads but becomes immutable; a later corrected matured outcome cannot replace it. | Validate the outcome bundle atomically (outcome/MAE plus valid maturity date) or defer write-once persistence until maturity metadata is present. Add route and upsert regressions for partial outcome writes followed by corrected matured writes. |
| S0-33 | MEDIUM | CONFIRMED — OPEN | `server/adminAuth.ts` `loadRevocationStore`, `verifyToken`; `server/adminAuth.test.ts` | Startup silently ignores a malformed/unreadable revocation JSON file and continues with an empty in-memory revoked-token map. A previously revoked but otherwise valid, unexpired Admin token can therefore become valid again after restart if the revocation file is corrupted or cannot be parsed. This is distinct from S0-28, which covers failed writes during logout. | Treat revocation-store load failure as an authentication-integrity failure: fail Admin authentication closed (or fail startup with a clear safe diagnostic) until the store is recovered; do not silently reset revocation state. Add restart tests for malformed JSON, wrong top-level shape and read failure proving a revoked token never becomes valid. Preserve the missing-file first-run case as an empty store. |
| S0-30 | HIGH | CONFIRMED — OPEN | `server/agentEventCasebook.ts` `upsertEvent`; `server/agentEventConsumer.ts` | Each event creates a new case per scope and is appended to every nearby same-scope case within seven days. Each case is capped at 250 evidence refs; when a scope receives the 251st event in the correlation window, older cases exceed the cap and `upsertEvent` throws. The consumer retries then can terminal-fail the event after its attempt limit, dropping Casebook coverage for that item. | Replace the overlapping per-event evidence fan-out with bounded rolling/compacted case evidence while retaining source refs, or otherwise ensure overflow does not fail the entire event. Add a 250/251 same-scope boundary test and consumer regression proving later events are retained. |
| S0-31 | HIGH | CONFIRMED — OPEN | `server/agentEventCasebook.ts` `AGENT_EVENT_CASEBOOK_MAX_CASES`, `upsertEvent` | The Casebook creates a new case ID for each event/scope and only appends cases; at 20,000 cases it throws `Agent event casebook is full` and has no retention/archive/compaction path. New events then fail Casebook linking and can become terminal-failed in the consumer. | Add a safe bounded archival/compaction policy or a durable paged store before reaching capacity; preserve PIT evidence and source provenance. Add a near-capacity integration test proving new events continue without dropping required evidence. |
| S0-32 | MEDIUM | CONFIRMED — OPEN | `server/agentEventStore.ts` `validateInput`, `isStoreDocument`, `ingest`; `package.json` runtime scripts | The store caps each payload at 64 KiB and event count at 10,000, but has no aggregate serialized-byte cap. Payloads alone can therefore approach 625 MiB, while every mutation reads and rewrites the complete JSON document and `preserveBackup: true` also reads/writes a full `.bak` copy. The app runtime scripts cap V8 old-space at 680 MiB, before accounting for parsed-object overhead and the rest of the application, so the theoretical store ceiling can exceed safe heap capacity and roughly double on-disk footprint. | Enforce a conservative aggregate store-byte budget and a tested retention/archive strategy; ensure backpressure is explicit and does not discard pending events. Add tests for aggregate-byte rejection/compaction and bounded read/write size. |
| AIMI-24-26 | MEDIUM | CODED — EXACT-HEAD CI PASS | `server/routes/aimiStoreRoutes.ts`, `server/routes/aimiStoreValidation.ts` | Event severity silently defaulted to INFO for wrong-type input; Casebook sampleFlag silently downgraded unknown values to LOW_SAMPLE. | Bounded severity parser and explicit `OK` / `LOW_SAMPLE` enum validation added with pure parser regressions; exact-head CI `52537311793` PASS. |

## Global guardrails

- JSON remains authoritative. No SQL worker reads/writes or dual-write is enabled by this schema work.
- No migration, live DB query, backfill, destructive rollback, merge, AI Studio sync, or publish has been performed.
- Protected ledger files and their hashes have not been intentionally changed.
- No Scanner eligibility/ranking, T1/T2/T3, Delivery A/B, trade formulas, portfolio limits, Deep View, or automated-order behavior changes.
- No paid service or billing enablement.
- Before PR #232 is marked ready: reconcile every row, complete exact-head typecheck/lint/full regression/build/Module12 replay, add the remaining route/DB-failure tests, and verify all changed files at the final head.


## Register follow-up (2026-12-29)

- S0-07 moved to CODED — CI pending after adding the per-identity fixed-window limiter (30 privileged writes/minute) and regression tests. It remains process-local, not distributed.
- AIMI-24-15 remains PARTIAL: a 64 KiB JSON payload cap is now implemented, but full string-field lengths, all enum/range contracts and route integration tests remain.
- Latest supporting commits: `b09ad2a2cedcbcadff1b4f467ab6db35beb94ad1`, `c9e0af3756c8c85c733466a4423d750b1bdb6068`, `88e774e01907ef39e6bdc0bae947af5946a822df`, `0afba0142ca5713eacc5db0cd1f39a5ddaad0dd8`.


## Final-review corrections (2026-12-29)

- AIMI-24-08: found a cursor starvation edge case after a forecast becomes terminal. Cursor rotation now searches the full append-only ISSUED sequence before filtering terminal rows, so a resolved cursor ID remains a stable anchor. Added regression: one resolved forecast followed by later waiting forecasts must process in order across cycles.
- S0-12: found the prior helper returned forward outcomes unchanged when cutoffDate was omitted, contradicting its fail-closed contract. Missing/invalid cutoff now masks forward outcome and MAE and forces LOW_SAMPLE. Added explicit regression.
- Supporting commits: `c04c841614253f1b487bd5d39594dc02b612070b`, `bbaeff5b4c7ace63606a813eec323c559cd586f5`, `b12b14dc53036ee8a3df56dd808ef4c5c530062e`, `37e548f67239766671fbe72d6204c17291b25d56`.
- CI for the updated head is pending. Prior run is not sufficient evidence for these latest changes.


## Strict field validation follow-up (2026-12-29)

- AIMI-24-26: removed silent coercion for explicitly supplied Event severity and Casebook sampleFlag. Severity must now be a non-empty string <=32 characters and is normalized uppercase; omitted severity defaults to INFO. sampleFlag accepts only OK or LOW_SAMPLE; omitted value defaults to LOW_SAMPLE.
- Added pure validator tests for wrong types, blank/overlong strings, and unknown enum values.
- Note: Event and Forecast POST asOfDate were already required to pass real ISO calendar-date validation; they were not part of this new defect batch.
- Latest route wiring commit: `85826032315e43aa368fcda92267fc5e2d1a9dd2`. Exact-head CI must be rerun for the final branch head.


## Forecast key idempotency correction (2026-12-29)

- **S0-14 — HIGH — CODED / SOURCE CI PASS**: `recordForecastEntry` previously used `ON CONFLICT DO NOTHING` and returned `null` for every duplicate forecast key, even when the new request carried a different symbol, date, horizon, model version, thesis, confidence or payload. This could silently treat conflicting forecast content as an idempotent retry.
- Fix: normalize immutable forecast fields, compare canonical content hashes against the existing row on key conflict, and raise `AIMI_FORECAST_KEY_CONFLICT` when content differs. The route returns HTTP 409 for this conflict. Exact duplicate content remains idempotent.
- Regression coverage: canonical forecast hashes are stable for identical content and differ when thesis or confidence changes. Database-level concurrent insert/conflict behavior still requires a route/DB integration test.
- Commits: `ecbd0573cdc59a1aaae88465df6d846bec378982`, `4410a3a62209e15a532e131528c654c771d2c09a`, `2cc7e01f10d2b4bc43deb42f6135c9f0e25b75a0`.
- This is source/test coverage only; no live SQL query, migration, or database write was performed. New exact-head CI is pending.


## Forecast confidence range correction (2026-12-29)

- **S0-15 — MEDIUM — CODED / CI pending**: the SQL Forecast API accepted any finite `confidencePct`, including values below 0 or above 100, although the field is a percentage.
- Fix: `parseOptionalPercentage` accepts only finite numeric values in the inclusive 0–100 range; omitted/null remains null. Forecast POST now uses this parser and returns HTTP 400 for out-of-range values.
- Regression coverage: boundaries 0 and 100 pass; negative, above-100, string, NaN and infinity values fail.
- Exact-head CI is pending. No live SQL query or database write was performed.


## Forecast query filter validation follow-up (2026-12-29)

- **S0-16 — MEDIUM — CODED / CI pending**: GET /forecasts previously treated a malformed or unknown `status` filter as absent, potentially returning forecasts across all statuses instead of rejecting the request.
- Fix: normalize a supplied status to uppercase and accept only OPEN, EVALUATED, or VOID. Wrong types, blank strings, and unknown values return HTTP 400; omitted status remains an unfiltered query.
- Route change committed in `server/routes/aimiStoreRoutes.ts`; exact-head CI and route integration tests remain pending.
- No live SQL query or database write was performed.


## Casebook overwrite audit follow-up (2026-12-29)

- **S0-17 — HIGH — OPEN**: `POST /api/aimi-store/casebook` → `upsertCasebookEntry` in `server/routes/aimiStoreRoutes.ts` and `src/db/aimiStore.ts`.
- Confirmed root cause: the route accepts omitted optional fields, converts absent numeric/date/text fields to `null`, booleans/sample flags to defaults, and the store's `ON CONFLICT DO UPDATE` replaces every stored field with those values. An update/retry containing only a subset can erase previously recorded catalyst evidence, pre-spike structure, mature forward outcome/MAE, maturity date, or metadata for the same `SYMBOL|spikeDate` key.
- Impact: silent destructive overwrite of shared Casebook evidence. Admin-only write authorization reduces the actor set but does not make retries, partial updates, or concurrent writes safe.
- Required resolution before SQL writes are enabled: define whether Casebook rows are immutable snapshots, controlled enrichment, or full replacement; preserve immutable provenance and mature outcomes; reject conflicting writes or implement explicit patch semantics with field-presence tracking and optimistic concurrency. Do not silently convert omitted fields into destructive null/default updates.
- Required regression tests: create a populated row, submit a partial update/retry, and prove omitted evidence is preserved or the request is rejected; prove explicitly supplied fields update only according to the agreed contract; verify concurrent conflicting updates cannot silently win; verify createdByUserId provenance remains stable.
- No code behavior changed in this audit step. No SQL migration, live query, or database write was performed.


## SQL query-filter type validation follow-up (2026-12-29)

- **S0-18 — MEDIUM — OPEN**: `GET /events`, `GET /casebook`, and `GET /forecasts` in `server/routes/aimiStoreRoutes.ts`.
- Confirmed root cause: each route reads `req.query.symbol` only when it is a string; array/object/wrong-type values are silently converted to `undefined`, which removes the symbol filter and executes a broader unfiltered list query rather than rejecting malformed input.
- Impact: malformed or repeated query parameters such as `?symbol=A&symbol=B` can unexpectedly return the general list (within the route's row limit), instead of a clear client error. This is inconsistent with the strict status/date/limit validation already added.
- Required fix: add a strict optional query-string parser; omitted symbol remains unfiltered, a single non-empty bounded symbol is normalized, and supplied wrong-type/blank/overlong values return HTTP 400. Apply consistently to all three list routes and any other optional string filters.
- Required route regressions: omitted symbol remains unfiltered; a valid symbol is passed through normalized; repeated/array, blank, wrong-type and overlong values return 400 without calling the store query.
- No code behavior changed in this audit step. No SQL migration, live query, or database write was performed.


## SQL route integration remediation (2026-12-29)

- **S0-18 — MEDIUM — CODED / CI PENDING**: strict `symbol` query validation now applied consistently to `GET /events`, `GET /casebook`, and `GET /forecasts`. Omitted remains unfiltered; a single non-empty string is trimmed and uppercased (maximum 32 chars); repeated/array, blank, wrong-type and overlong values return HTTP 400 before the store query.
- Added `createAimiStoreRouter` with injectable auth, admin-auth, database readiness and store dependencies. Production export still uses the exact original dependencies by default; this is a testability seam only.
- Added `server/routes/aimiStoreRoutes.test.ts` HTTP integration coverage for user-auth gating, admin-write gating, strict symbol filters, normalized symbol forwarding, event-key conflict mapping, database error mapping, and the read-only `SELECT 1` health probe. The root test script now includes `server/routes/*.test.ts`.
- First focused CI run caught a missing `return aimiStoreRouter` in the factory (TypeScript TS2769 at `server.ts` mount); corrected in commit `3cafb5b09b91d23d5a0ae9a8d944996065968036`. Newest CI must confirm the correction and all route tests.
- **S0-17 — HIGH — CODED / SOURCE CI PASS**: Casebook controlled-enrichment semantics are now implemented: omitted fields are preserved, supplied fields are selectively updated, metadata is merged, mature outcomes/maturity dates are write-once, and creator provenance is retained. PostgreSQL concurrency/JSONB behavior still requires non-production integration coverage.
- No SQL migration, live SQL query, or database write was performed.


## Casebook controlled-enrichment remediation (2026-12-29)

- **S0-17 — HIGH — CODED / exact-head CI pending**: Casebook POST previously converted omitted optional fields to null/default values; the SQL upsert then replaced every existing field, allowing retries/partial updates to erase catalyst evidence, pre-spike structure, mature outcomes, metadata and the original creator attribution.
- Route behavior now preserves omission as `undefined`, validates optional text fields with explicit length limits, and distinguishes omitted values from intentional `null` / `false`.
- Store upsert now updates only supplied fields. Metadata is merged as JSONB rather than replaced. Existing forward outcome, MAE and maturity date are write-once via SQL `coalesce(existing, excluded)`; `createdByUserId` is never overwritten on conflict.
- Added HTTP regressions proving partial requests keep omitted fields absent and explicit false/null/metadata values are passed intentionally. Database concurrency and actual SQL behavior still require a non-production integration test; no live database query or write was performed.


## Checkpoint route string validation follow-up (2026-12-29)

- **S0-06 — MEDIUM — CODED / exact-head CI pending**: `POST /api/aimi-store/checkpoints` previously treated malformed `lastRunId` and `lastError` values as null and silently truncated overlong errors; `workerName` accepted unbounded strings.
- Route now validates `workerName` (1-128 chars), `lastRunId` (nullable, max 128 chars), and `lastError` (nullable, max 500 chars) with strict types. Invalid values return HTTP 400 before storage; valid error text is no longer silently truncated.
- Added HTTP regressions for blank/overlong worker names, wrong-type and overlong run IDs, wrong-type and overlong errors, plus valid normalized status and explicit nullable fields.
- Exact-head CI must verify typecheck, lint, full tests, build, production runner and Module12 frozen replay. No live SQL query or write was performed.


## Event symbol validation follow-up (2026-12-29)

- **S0-19 — MEDIUM — CODED / exact-head CI pending**: `POST /api/aimi-store/events` in `server/routes/aimiStoreRoutes.ts`.
- Root cause: a supplied non-string `symbol` (for example a number or array) was silently converted to `null`; blank and overlong symbols were not rejected. The event could be accepted with its company linkage discarded.
- Fix: omitted/null symbols remain explicitly optional; when supplied, the symbol must be a non-empty string of at most 32 characters and is normalized to uppercase. Invalid values return HTTP 400 before user lookup or storage.
- Regression coverage: HTTP tests reject wrong-type, array, blank and overlong values without invoking storage, and confirm valid symbols are normalized.
- No live SQL query, migration, database write, merge, AI Studio sync or publish was performed.


## Worker checkpoint partial-update integrity follow-up (2026-12-29)

- **S0-20 — HIGH — CODED / exact-head CI pending**: `POST /api/aimi-store/checkpoints` → `upsertWorkerCheckpoint` in `server/routes/aimiStoreRoutes.ts` and `src/db/aimiStore.ts`.
- Root cause: the route converted omitted optional checkpoint fields to `null` / empty objects, and the SQL upsert replaced every stored field on conflict. A status-only update or retry could erase the prior run ID, validated session date, worker cursor, error details and timing metadata.
- Fix: preserve omitted fields as `undefined` at the route boundary; store upsert now updates only supplied fields while always updating required status and updatedAt. Explicit null remains available for nullable scalar fields.
- Regression coverage: HTTP test confirms a status-only update passes all omitted checkpoint fields through as undefined; existing tests cover explicit nullable values and malformed input.
- SQL-level upsert behavior still requires a non-production PostgreSQL integration test. No live SQL query, migration, or database write was performed.


## Dependency advisory verification (2026-12-29)

- **S0-13 — MEDIUM — CONFIRMED / OPEN**: the lockfile still contains `esbuild@0.18.20` through `@esbuild-kit/core-utils`, which is pulled by the `drizzle-kit → @esbuild-kit/esm-loader` development-tool chain. The direct project esbuild is `0.25.12`; tsx also resolves `0.28.2`, so the vulnerable copy is the nested legacy loader dependency, not the direct application build dependency.
- GitHub Advisory `GHSA-67mh-4wv8-2f99` affects esbuild versions <=0.24.2 and identifies 0.25.0 as patched. The reported impact is the development server's permissive CORS behavior; this is a moderate, development-tooling exposure, not evidence of a production runtime exploit.
- Required remediation: replace/override the legacy loader dependency or remove that obsolete loader path, regenerate the Bun lockfile with the supported package manager, then verify `drizzle-kit` migration tooling and the full CI suite. Do not hand-edit lockfile package resolution or force an override without compatibility verification.
- No dependency or lockfile change was made in this audit step.


## Checkpoint omission-path final correction (2026-12-29)

- Follow-up review found the route still converted omitted `lastRunId` and `lastError` values to explicit `null` immediately before calling the store, despite the earlier parser preserving `undefined`.
- Corrected in `server/routes/aimiStoreRoutes.ts`: the route now forwards both values unchanged. This allows the patch-safe store upsert to omit those columns from `ON CONFLICT DO UPDATE`; explicit JSON null remains an intentional clear.
- Existing HTTP regression test `Checkpoint POST preserves omitted cursor and run metadata for patch-safe upserts` asserts all six optional fields, including `lastRunId` and `lastError`, remain undefined for a status-only update.
- The checkpoint partial-update fix (historical S0-20) is CODED / exact-head CI PASS PostgreSQL upsert integration remains a separate verification gate.


## Drizzle migration bootstrap contract gap (2026-12-29)

- **S0-22 — HIGH — CONFIRMED / OPEN**: `drizzle/meta/_journal.json` contains only `0000_aimi_shadow_contract`, and `drizzle/0000_aimi_shadow_contract.sql` begins with `ALTER TABLE "aimi_events" ADD COLUMN ...` before creating the shadow tables. It assumes the pre-existing `users`, `aimi_events`, `casebook_entries`, `forecast_ledger`, and `worker_checkpoints` tables already exist.
- Root cause: the repository's tracked migration history does not include the base-table creation schema. The new file is an incremental migration against the user's existing Cloud SQL schema, not a bootstrap migration for an empty database.
- Impact: a fresh/empty PostgreSQL database cannot apply the current migration chain; the first statement fails because `aimi_events` does not exist. This does not prove the user's currently provisioned Cloud SQL instance is broken; user-reported existing tables satisfy this migration's prerequisite.
- Required resolution: explicitly document and verify the existing-database baseline/adoption procedure, or add a separately reviewed baseline migration for new environments without recreating/altering existing tables. Never run a baseline or migration against the live database without explicit user approval.
- Regression test: migration contract test validates the declared prerequisites and proves fresh-database setup is either supported by a baseline or explicitly blocked with a clear preflight error.
- No migration, SQL query, database write, or live schema inspection was performed.


## AIMI required identifier/text field bounds follow-up (2026-12-29)

- **S0-23 — MEDIUM — CONFIRMED / OPEN**: `POST /events`, `POST /casebook`, and `POST /forecasts` in `server/routes/aimiStoreRoutes.ts`.
- Root cause: required text fields are checked for non-empty trimmed strings but do not have maximum lengths. This includes eventKey/eventType/source, Casebook symbol, and forecastKey/symbol/modelVersion/thesis. The database schema uses unbounded PostgreSQL text columns, so the route currently permits arbitrarily large identifiers and thesis text (within the upstream HTTP body limit) into indexed keys and persistent records. Casebook symbol also bypasses the bounded symbol parser used by the other routes.
- Impact: oversized indexed keys and text can waste storage/index space, increase query and log costs, and create inconsistent symbol identities across routes. This is a data-integrity and resource-abuse risk, not a claim of SQL injection.
- Required fix: define documented per-field maximum lengths consistent with symbol/provider formats and legitimate thesis content; use shared required-string parsers, normalize symbols consistently, and reject overlong input with HTTP 400 before user lookup/storage. Do not truncate values silently.
- Required HTTP regressions: exact maximum accepted, one character over rejected for each field, whitespace rejected, valid symbol normalized, and storage/user lookup not called on invalid input.
- No code behavior changed in this audit step. No SQL migration, live query, or database write was performed.


### S0-23 remediation update (2026-12-29)
- **S0-23 — MEDIUM — CODED / EXACT-HEAD CI PASS**: added `parseRequiredBoundedString` and applied explicit limits: Event `eventKey` 256, `eventType` 64, `source` 128; Casebook `symbol` 32; Forecast `forecastKey` 256, `symbol` 32, `modelVersion` 64, `thesis` 2000 characters. Casebook and Forecast symbols are normalized uppercase consistently. Invalid, blank, wrong-type and overlong required values return HTTP 400 before user lookup/storage; values are never silently truncated.
- Added HTTP boundary tests for exact maximum and one-character-over cases across the affected routes. Exact-head CI `52537311793` PASS.


## Exact-head verification and migration preflight follow-up (2026-12-29)

- **Verified CI for commit `8c23c31ecc30d8ec4d95faa1f4967ed72ab3e518`**: workflow run `52499663011` completed successfully. Typecheck, lint, unit/regression tests, build, production server runner verification, and Module 12 frozen replay all passed. This verifies the code present at that commit, including the S0-06, S0-14, S0-15, S0-17, S0-18, S0-19, S0-20 and S0-23 remediation work. It does not verify later commits.
- **S0-22 — HIGH — PREFLIGHT CODED / EXACT-HEAD CI PASS; FRESH-DB BASELINE OPEN**: the incremental shadow migration now checks all five required legacy base tables in the active schema via `to_regclass` before its first `ALTER TABLE`. Missing prerequisites stop with SQLSTATE `42P01` and a clear message naming the missing tables; no base tables are created or modified by this guard.
- Added `tests/aimiMigrationContract.test.ts` to statically verify that every prerequisite is checked before the first ALTER and that the migration fails clearly when prerequisites are absent.
- Added `docs/AIMI_SQL_MIGRATION_BASELINE.md` documenting existing-database adoption requirements and explicitly stating that a fresh database remains unsupported until a complete separately reviewed baseline exists.
- Migration preflight and its contract test passed exact-head CI `52537311793`. This does not create a fresh-database baseline or authorize a live migration.
- No SQL statement was executed against Cloud SQL; no migration, backfill, production DB write, merge, AI Studio sync, or publish was performed.


## S0-13 upstream dependency compatibility review (2026-12-29)

- Confirmed the current branch still resolves `drizzle-kit@0.31.11` → `@esbuild-kit/esm-loader@2.6.5` → `@esbuild-kit/core-utils@3.3.2` → `esbuild@0.18.20`. The archived `@esbuild-kit/esm-loader` project itself says it has moved into `tsx`.
- Upstream Drizzle PRs #6470 and #5689 both propose removing this unused/dead loader dependency and its stale build shebang. Both were still open and unmerged when checked on 2026-12-29; therefore no released stable package fix was verified.
- Upstream discussion reports the published Drizzle Kit bundle does not reference the loader and that `tsx` already handles TypeScript config loading. This supports the view that the legacy package is likely dead weight, but it does not replace testing the exact installed package and Bun lockfile in this repository.
- A narrow `@esbuild-kit/core-utils` esbuild override is discussed upstream, but changing it would force a different esbuild version outside the dependency's declared `~0.18.20` range. It still requires a regenerated Bun lockfile and successful Drizzle CLI/config/migration tests. No override, lockfile edit, or dependency replacement was made.
- **S0-13 remains MEDIUM / OPEN** pending a reproducible package-manager-generated lockfile change and migration-tool compatibility verification. This is a dev-tooling transitive dependency exposure; no evidence was found that the app launches esbuild's vulnerable development server in production.
- Sources reviewed: upstream Drizzle issues/PRs #5481, #6470, and #5689; archived `esbuild-kit/esm-loader` repository. This is dependency research only, not a code remediation.



## Worker checkpoint status-contract remediation (2026-12-29)

- **S0-24 — MEDIUM — CODED / EXACT-HEAD CI PASS**: `server/agentWorkerCheckpoint.ts`, `server/agentWorkerCheckpointMirror.ts`, their tests, and the four worker scheduler modules.
- The shared typed mapper explicitly maps `SUCCESS` and `SESSION_COMPLETE` to SQL `OK`; `PARTIAL`, `UNAVAILABLE`, and `FAILED` to SQL `FAILED`; and preserves `IDLE` / `RUNNING`. Unknown statuses return no projection and are never sent to SQL.
- The original worker result status and bounded metrics remain in `cursorJson`; errors are capped. The Event Consumer derives `IDLE`, `SUCCESS`, or `PARTIAL` from claimed/retried/terminal-failed/lost-lease/error counters; idle 15-second polls are skipped to avoid needless writes.
- All four schedulers now send completed results and thrown-cycle failures to the mirror. The mirror is opt-in via `AIMI_SQL_CHECKPOINT_MIRROR_ENABLED=true`, defaults OFF, is fire-and-forget from the worker scheduler, and swallows SQL errors. JSON worker files/ledgers remain authoritative. It does not alter worker result semantics.
- Regression tests cover all mapped states, unknown-status rejection, consumer counter classification, metadata retention, opt-in behavior, and SQL outage isolation.
- Exact-head CI has not yet been observed for the current remediation commits; previous CI run `52500954785` covered the earlier code head only. Do not mark this closed until current exact-head typecheck/lint/tests/build/replay pass.
- No live SQL query, migration, backfill, or production database write was performed. The mirror flag remains OFF unless explicitly enabled later.
- This remains separate from the recovery portion of **AIMI-24-13**: checkpoint reads/resume and durable multi-host recovery are not implemented by this write-only shadow mirror.

## Exact-head CI update (2026-12-29)

- Workflow run `52500954785` for PR #232 exact head `103c19affa11a0e1645b53572020c1c21e7e1d68` completed with both jobs successful: `verify` and `module12-frozen-replay`.
- PR #232 remains open, Draft, and unmerged. CI PASS does not authorize merge, live SQL operations, AI Studio sync, or publish.

## AIMI scheduler startup dependency audit (2026-12-29)

- **AIMI-24-27 — MEDIUM — CONFIRMED / OPEN**: `startServer()` in `server.ts` (post-listen background startup sequence).
- **Root cause**: all AIMI schedulers (Feed Poller, Event Consumer, Forecast Lifecycle, Forecast Generation, and Price Context Refresh) are initialized only after the sequential startup warmup/catch-up chain finishes. That chain awaits local dataset loading, GitHub Bhavcopy archive sync, NSE history audit/backfill, benchmark sync, latest Bhavcopy catch-up/reload, announcements warmup, EOD dispatch, bulk/block deal sync, and quote-calendar sync. The scheduler bootstrap is therefore coupled to unrelated market-data warmup completion.
- **Impact**: after a server restart or cold start, AIMI ingestion/consumer/forecast workers cannot begin until the full warmup chain completes. A slow or repeatedly failing upstream dependency can postpone the intelligence workers even though the HTTP server is already listening. This creates an avoidable startup availability dependency; it is not evidence that the workers are continuously running or that the host remains awake.
- **Required fix**: decouple AIMI worker bootstrap from the long sequential market-data warmup. Start the worker schedulers once their minimum dependencies are ready, with explicit readiness gates for Scanner-dependent tasks, bounded startup waits, and independent error handling. Preserve sequential resource limits for the existing NSE catch-up queue; do not change Scanner rules or run heavy work concurrently without a bounded design.
- **Required regression tests**: inject a deferred/stalled market-data warmup and prove independent AIMI schedulers still bootstrap where their dependencies permit; prove Scanner-dependent forecast generation reports a safe unavailable/partial state until Scanner readiness; prove warmup failure does not prevent worker startup; prove shutdown stops every started scheduler.
- **Audit evidence**: `server.ts` starts the worker schedulers after the awaited catch-up sequence in the same async callback. This finding is separate from local-filesystem durability/multi-host recovery and from AIMI-24-13's missing checkpoint read/resume path.
- No code behavior changed for this finding in this audit step. No SQL migration, live query, database write, merge, AI Studio sync, or publish was performed.

## Independent feed isolation audit (2026-12-29)

- **AIMI-24-28 — MEDIUM — CONFIRMED / OPEN**: `createAgentFeedPoller().runCycle()` in `server/agentFeedPoller.ts`; regression coverage in `server/agentFeedPoller.test.ts`.
- **Root cause**: `deps.loadScannerSymbols()` executes first inside the same outer `try` block as market-announcement and macro-news fetching. If Scanner symbol loading throws, control jumps to the outer catch before `fetchAnnouncements()` and `fetchMacroNews()` are reached. Those feeds are independent of the Scanner universe but are unintentionally gated by it.
- **Impact**: a temporary Scanner/cache loading failure suppresses market announcements and macro-news ingestion for the entire poll cycle, creating avoidable Catalyst/macro coverage gaps. The existing regression tests cover an empty Scanner result with successful independent feeds, but do not cover a thrown Scanner loader.
- **Required fix**: isolate Scanner symbol loading and its error reporting from independent market-announcement/macro fetches. Continue both independent feeds with `Promise.allSettled` even when Scanner loading fails; skip only symbol-dependent stock-news polling. Preserve truthful PARTIAL/UNAVAILABLE status classification.
- **Required regression test**: make `loadScannerSymbols()` throw while announcements and macro fetches succeed; assert both independent feeds are ingested, stock-news is not called, the error is retained, and cycle status is PARTIAL. Also retain the existing empty-universe and independent-feed failure tests.
- **Audit evidence**: source control flow places Scanner loading before both independent fetches in the same try/catch; current tests assert the empty-array case but not the thrown-error case.
- No code behavior changed for this finding in this audit step. No SQL migration, live query, database write, merge, AI Studio sync, or publish was performed.

## Graceful AIMI worker shutdown audit (2026-12-29)

- **AIMI-24-29 — MEDIUM — CONFIRMED / OPEN**: scheduler `stop()` contracts in `server/agentFeedPoller.ts`, `server/agentEventConsumer.ts`, `server/agentForecastLifecycleWorker.ts`, `server/agentForecastGenerationWorker.ts`, and `server/agentPriceContextRefresh.ts`; shutdown orchestration in `server.ts`.
- **Root cause**: each scheduler's `stop()` only sets `stopped`, clears its interval, and returns synchronously. It does not await the scheduler's active `tickInFlight` promise. `server.ts` invokes all these stop methods and then schedules `process.exit(0)` after a fixed 1.5-second grace period, without tracking or draining active cycles.
- **Impact**: a slow active cycle can be forcibly terminated while fetching/ingesting feeds, processing a leased event, resolving/generating forecasts, or attaching price context. Atomic JSON writes and idempotency reduce corruption/duplicate risk in some paths but do not guarantee the current cycle completes; event-consumer work may wait for lease expiry/retry, and incomplete cycle progress may be deferred until the next process start.
- **Required fix**: provide an awaitable scheduler shutdown/drain contract that prevents new ticks, awaits each active tick with a bounded global shutdown deadline, reports workers that exceed the deadline, and only then closes the HTTP server/exits. Preserve a finite hard-stop fallback for hung upstream calls. Ensure repeated shutdown signals are idempotent.
- **Required regression tests**: hold each scheduler cycle on a deferred promise, call stop/drain, assert no new tick starts and shutdown remains pending until release; assert bounded timeout reports unfinished workers; assert a second SIGTERM/SIGINT does not duplicate cleanup or race `process.exit`; verify Event Consumer lease recovery remains correct if hard-stop fallback is reached.
- **Audit evidence**: all five scheduler implementations clear intervals but do not await `tickInFlight`; `server.ts` has a fixed 1500ms forced exit after invoking synchronous stop methods.
- No code behavior changed for this finding in this audit step. No SQL migration, live query, database write, merge, AI Studio sync, or publish was performed.

## Event retry recovery audit (2026-12-29)

- **AIMI-24-30 — MEDIUM — CONFIRMED / OPEN**: `claimPending()` in `server/agentEventStore.ts`; retry scheduling in `server/agentEventConsumer.ts`.
- **Root cause**: normal processing failures call `eventStore.fail()` with an exponential retry delay (`retryDelayFor()`), but the expired-lease recovery loop in `claimPending()` changes an expired `PROCESSING` event directly to `PENDING` and sets `nextAttemptAtUtc = null`. The next claim can therefore retry immediately, bypassing the consumer's backoff policy.
- **Impact**: repeated worker crashes, forced shutdowns, or lease expiries can cause the same event to be reclaimed on consecutive 15-second consumer polls, rapidly consuming the five-attempt budget and marking valid work `FAILED` during a transient outage. This is distinct from the general limitation that JSON leases are process-local.
- **Required fix**: apply a bounded retry delay to expired-lease recovery using the persisted attempt count and the same retry policy (or a shared store-level policy); preserve the terminal-failure threshold and ensure expired work cannot be reclaimed before `nextAttemptAtUtc`. Keep the delay deterministic and bounded.
- **Required regression tests**: expire a first lease, assert the event returns to `PENDING` with a future retry timestamp; assert an immediate claim returns no event; advance the injected clock to the retry boundary and assert it becomes claimable; repeat through the max-attempt boundary and verify terminal failure occurs only after the configured attempts. Retain the existing restart/lease-owner tests.
- **Audit evidence**: `claimPending()` explicitly clears `nextAttemptAtUtc` on lease expiry, while `agentEventConsumer.ts` applies exponential delay only through `fail()` after a caught processing exception. No code behavior changed in this audit step. No SQL migration, live query, database write, merge, AI Studio sync, or publish was performed.

## AIMI startup/shutdown race audit (2026-12-29)

- **AIMI-24-31 — MEDIUM — CONFIRMED / OPEN**: background startup orchestration in `startServer()` in `server.ts`, including the delayed startup callback and shutdown signal handler.
- **Root cause**: the HTTP listen callback schedules a 150ms `setTimeout` that launches an async startup warmup/catch-up task. The timer/task is not retained or cancelled, and there is no shared shutdown flag or AbortSignal checked before worker scheduler creation. The SIGTERM/SIGINT handler stops only scheduler instances that already exist, then closes Vite/HTTP and exits. If shutdown arrives while the startup warmup task is still awaiting upstream/data work, that task continues and can later reach the scheduler bootstrap block, creating new AIMI schedulers after shutdown has started (or after the HTTP server has closed).
- **Impact**: orphan background timers/workers can be created during process teardown, potentially keeping the process alive, performing writes/fetches during shutdown, and racing filesystem cleanup or forced exit. The existing fixed hard-exit may mask but does not prevent the race.
- **Required fix**: introduce one idempotent server lifecycle state shared by startup and shutdown; retain/cancel the startup timer; propagate an AbortSignal or explicit cancellation checks through safe startup boundaries; check the lifecycle state immediately before each scheduler creation and stop any scheduler created during a shutdown race. Do not cancel already-started market-data operations unsafely; allow bounded cleanup and preserve sequential NSE resource limits. Ensure scheduler startup cannot occur after shutdown begins.
- **Required regression tests**: (1) defer the startup warmup, invoke shutdown, then release the deferred promise and assert no AIMI scheduler is created; (2) invoke shutdown before the 150ms startup timer fires and assert the timer is cancelled/no warmup starts; (3) race shutdown against each scheduler bootstrap boundary and assert any already-created scheduler is stopped; (4) repeated SIGTERM/SIGINT remains idempotent.
- **Audit evidence**: `startServer()` creates the delayed startup task without retaining its timer/task handle; shutdown only stops currently assigned scheduler references; the warmup task proceeds to scheduler creation without checking whether shutdown has begun. This is distinct from AIMI-24-27 (startup waits on long warmup), AIMI-24-29 (active worker cycles are not drained), and AIMI-24-30 (expired lease retry backoff).
- No code behavior changed in this audit step. No SQL migration, live query, database write, merge, AI Studio sync, or publish was performed.

## Consolidated worker reliability remediation update (2026-12-29)

- **AIMI-24-27 — CODED / exact-head CI pending**: moved the five AIMI scheduler bootstraps to the HTTP listen callback, before the long sequential NSE archive/history/benchmark/announcement/quote warmup queue. Scanner-dependent components continue to use the validated Scanner adapter and fail closed while its snapshot is unavailable; the feed poller now continues market-wide announcements and macro ingestion independently of Scanner readiness. NSE catch-up work remains sequential and unchanged. Regression verification still required for deferred warmup, Scanner-unavailable state, warmup failure, and scheduler startup/shutdown ordering.
- **AIMI-24-28 — CODED / regression added / exact-head CI pending**: Scanner symbol loading is now isolated from the independent announcements/macro feed fetches in server/agentFeedPoller.ts. A thrown Scanner loader records an error, still runs both independent feeds, skips only stock-symbol news, and yields PARTIAL when market-wide feeds succeed. Added the test 'poller continues independent feeds when Scanner symbol loading throws'.
- **AIMI-24-29 — CODED / partial regression coverage / exact-head CI pending**: all five scheduler stop() contracts now return Promise<void>, set the stopped flag, clear their interval, and await their active tick. server.ts makes shutdown idempotent, cancels the delayed startup timer, awaits all scheduler drains with a 9-second deadline, logs unfinished workers, then closes Vite/HTTP; a 10-second hard-stop remains for hung work. Added a deferred-cycle feed scheduler drain test. Equivalent deferred-cycle tests for the other four schedulers, signal-handler integration, and hard-stop/lease recovery coverage remain pending before closure.
- **AIMI-24-30 — CODED / regression added / exact-head CI pending**: claimPending() now accepts the consumer's validated retryBaseMs and applies the same capped exponential delay (min 15 minutes, retryBaseMs × 2^(attemptCount-1)) when recovering an expired lease. Terminal max-attempt behavior is preserved. agentEventConsumer passes its configured retry base into claimPending(). Updated the restart recovery regression to assert immediate reclaim is blocked and the event becomes claimable only at the retry boundary; consumer test asserts the configured retry policy reaches the store.
- **AIMI-24-31 — CODED / dedicated lifecycle regression pending**: server.ts retains and clears the delayed startup timer, shares a shuttingDown lifecycle flag, checks it before listen-callback worker bootstrap and before the post-warmup continuation, and prevents the long warmup task from creating schedulers after shutdown begins. A dedicated deferred-warmup/SIGTERM integration test is still pending.
- **Verification boundary**: all above code changes are on PR #232 branch audit/aimi-consolidated-remediation. Exact-head CI for the latest commit is not yet available/confirmed; previous CI runs do not verify these later changes. Do not close these findings until exact-head Typecheck, Lint, Unit/Regression, Build, production server runner, and Module 12 frozen replay all pass. No merge, live SQL operation, AI Studio sync, or publish was performed.

## Worker readiness and drain regression follow-up (2026-12-29)

- Scanner/EOD-dependent workers now have explicit readiness gates before they mutate lifecycle or price-context state: Forecast Lifecycle defers without reading/resolving ledger rows until the NSE pipeline reports loaded; Price Context Refresh defers without reading cases or attaching a no-bars result until the validated EOD session date is available. Forecast Generation continues to rely on the validated Scanner adapter's READY snapshot; Feed Poller keeps independent announcements/macro ingestion available while stock-news polling is skipped when Scanner symbols are unavailable.
- Added deferred-cycle drain tests for all five scheduler types: Feed Poller, Event Consumer, Forecast Lifecycle, Forecast Generation, and Price Context Refresh. Added readiness deferral tests for Forecast Lifecycle and Price Context Refresh. Added an expired-lease max-attempt regression proving a final expired attempt becomes terminal rather than being reclaimed again.
- **Remaining tests before closure**: server-level startup warmup/shutdown race integration test; explicit server SIGTERM/SIGINT idempotency and bounded hard-stop integration test; warmup failure/startup-order regression. All worker-level code remains subject to exact-head CI.

## Server lifecycle helper integration (2026-12-29)

- Added server/agentServerLifecycle.ts and integrated it into server.ts. One shared lifecycle owns the delayed startup timer and idempotent shutdown flag; shutdown cancels the pending timer, listen callback refuses worker bootstrap after shutdown, and the long warmup continuation checks the same lifecycle state before any post-warmup continuation.
- Added server/agentServerLifecycle.test.ts covering cancellation before the delayed callback fires, idempotent beginShutdown(), and a deferred warmup released after shutdown that must not bootstrap workers.
- Together with the five deferred scheduler drain tests and two readiness deferral tests, worker-level shutdown/readiness coverage is now present. Full startServer SIGTERM/SIGINT process integration and forced-deadline integration remain final test gates.

## Bounded shutdown deadline test follow-up (2026-12-29)

- Extracted `drainAgentWorkersWithinDeadline()` into `server/agentWorkerShutdown.ts` and wired the server shutdown path through this helper. The helper validates a finite 1–60,000 ms deadline, awaits all worker stop promises, returns `true` only when all settle before the deadline, and clears its timer on completion.
- Added `server/agentWorkerShutdown.test.ts` for successful drain, hung-worker timeout, and invalid deadline bounds. This covers the previously missing unit-level bounded-deadline behavior; full OS signal/process integration remains a separate final gate.


## Repeated signal shutdown audit and remediation (2026-12-29)

- **AIMI-24-32 — MEDIUM — CODED / exact-head CI pending**: shutdown signal registration in `server.ts`.
- **Root cause**: `process.once('SIGTERM', shutdown)` and `process.once('SIGINT', shutdown)` remove their respective listener after the first signal. A repeated signal of the same type during the asynchronous drain can therefore fall through to Node's default signal behavior and terminate the process before graceful cleanup completes.
- **Fix**: `registerAgentServerShutdownSignals()` now registers persistent `process.on` handlers. The existing shared `beginShutdown()` guard makes repeated callbacks no-ops after the first shutdown begins; handlers remain active until process exit.
- **Regression**: EventEmitter test sends SIGTERM twice followed by SIGINT and asserts shutdown starts exactly once while both listeners remain registered.
- **Remaining gate**: exact-head TypeScript/lint/test/build/replay CI and a full child-process SIGTERM/SIGINT integration test remain pending. No merge, live SQL operation, AI Studio sync, or publish was performed.


## Server shutdown child-process integration (2026-12-29)

- **AIMI-24-33 — MEDIUM — CODED / exact-head CI pending**: `server.ts` shutdown lifecycle.
- Extracted the production shutdown signal registration, idempotent begin-shutdown gate, worker drain deadline, Vite close, HTTP close, and exit-code selection into `server/agentServerShutdownController.ts`. `server.ts` now calls this same controller, passing its actual lifecycle, five scheduler instances, Vite close, HTTP server close, and process exit.
- Added real child-process integration tests under `server/agentServerShutdownController.test.ts`: send OS SIGTERM to a Node child and assert worker drain + clean exit; send SIGTERM to a child with a hung worker and assert the bounded drain timeout is logged, HTTP close is reached, and exit code is non-zero. These tests are skipped on Windows because POSIX signal delivery semantics differ; CI runs on Ubuntu.
- The helper/controller and tests are included by the existing `server/*.test.ts` test glob.
- Code commits: `fc0490bdcbedb0efad77e2fbfa48c574f955a9b6` (controller source), `76cd68ccad792fe31a6e88a67858d99536151eef` (child-process tests), `2fc53fc50023a63095413c1b2cbdf9c90cc63a40` (server wiring), `559559254412684a48ecca593bb2dc50402914fe` (controller added to remediation branch after branch-ref reconciliation).
- Exact-head checks for `559559254412684a48ecca593bb2dc50402914fe` were created and observed QUEUED. No PASS is claimed; no local test execution is claimed.
- No merge, live SQL operation, AI Studio sync, or publish.


## Worker drain rejection and synchronous shutdown-failure handling (2026-12-29)

- **AIMI-24-34 — MEDIUM — CODED / exact-head CI pending**: `server/agentWorkerShutdown.ts` and `server/agentServerShutdownController.ts`.
- Root cause: `Promise.allSettled(drains).then(() => true)` returned success even if one or more scheduler stop promises rejected. Additionally, a synchronous throw from `scheduler.stop()` occurred while building the drain array, and a synchronous throw from Vite close could skip HTTP close and leave only the hard-stop timer.
- Fix: drain is successful only when every scheduler stop fulfilled. Each stop is invoked inside `Promise.resolve().then(...)` so synchronous throws become rejected drain results. Vite close is likewise invoked through a promise continuation and its failure is isolated, allowing HTTP close to proceed; unsuccessful worker drain exits non-zero.
- Regression tests: rejected scheduler stop returns false; synchronous worker stop plus synchronous Vite close still reaches HTTP close and exits non-zero. Existing real child-process SIGTERM/drain and forced-deadline tests exercise the production controller.
- Latest code-bearing commit is the current branch head at the time of final verification; exact-head CI must be checked after the final code change.
- No merge, live SQL operation, AI Studio sync, or publish.


## HTTP server close callback error handling (2026-12-29)

- **AIMI-24-35 — LOW — CODED / exact-head CI pending**: `server/agentServerShutdownController.ts` and `server.ts`.
- Root cause: Node's `httpServer.close(callback)` may pass an error to its callback, but the shutdown abstraction accepted a zero-argument callback and always selected exit code from worker drain only. A failed HTTP close could therefore be reported as a successful shutdown.
- Fix: close callback now accepts optional `Error`, logs HTTP close failure, clears the hard-stop timer, and exits non-zero if either worker drain or HTTP close fails.
- Regression: controller test injects an HTTP close callback error and asserts exit code 1 plus diagnostic logging.
- Exact-head CI pending; no local test execution claimed. No merge, SQL operation, AI Studio sync, or publish.

## Vite shutdown failure exit-status correction (2026-12-29)

- **AIMI-24-36 — LOW — CODED / exact-head CI pending**: `server/agentServerShutdownController.ts`.
- Root cause: Vite close was awaited through a catch that intentionally continued to HTTP close, but the caught failure was discarded. If all workers drained and HTTP close succeeded, the process exited 0 even though Vite failed to close.
- Fix: retain a `viteCloseFailed` flag, log the Vite close error, continue HTTP close, and select exit code 1 when Vite close failed.
- Regression: a Vite-only synchronous failure asserts HTTP close still runs, the final exit code is 1, and the Vite diagnostic is recorded.
- Exact-head CI pending; no local test execution claimed. No merge, live SQL operation, AI Studio sync, or publish.


## Worker restart, cursor and concurrency review — exact-head CI verified (2026-12-29)

- Exact PR #232 head `adfb296ce84dd50e78e89c4436d1a55319bd7664` completed all six jobs successfully: main `verify`, Module 12 frozen replay, Dashboard independent build and focused refresh tests, EMA21/RSI14 focused tests and independent build. No job remains queued; no failure reported.
- Reviewed the five AIMI scheduler paths, Event Store claim/lease/ack/failure lifecycle, Forecast Lifecycle cursor, Forecast Generation cursor, Price Context Refresh page/evidence cursor, worker checkpoint projection/mirror, and `withFileLock` implementation.
- Confirmed JSON restart cursors are persisted for feed polling, forecast generation, forecast lifecycle, and price-context refresh. Event Consumer recovers expired PROCESSING leases with bounded exponential retry; acknowledgement/failure require the current lease owner and an unexpired lease. Consumer writes the idempotent Casebook before acknowledgement, making a lost-lease replay safe.
- Forecast Lifecycle advances its cursor after the bounded batch; a crash before cursor commit replays the batch. The ledger's append-only lifecycle checks make repeated terminal resolution idempotent. Forecast Generation persists the symbol cursor after each completed symbol and leaves the cursor before a failed symbol for retry.
- No additional confirmed source defect was found in this review batch; no speculative defect was added.
- **Still-open architectural boundary:** `withFileLock` is a process-local in-memory promise queue, not an OS/distributed lock. Multi-process or multi-host writers can race; current code and documentation do not establish distributed queue, ledger, casebook, or cursor safety. Do not claim multi-host safety. Durable SQL checkpoint mirroring remains opt-in/write-only and is not a recovery reader (AIMI-24-13 remains PARTIAL). The actual SQL connection, live PostgreSQL concurrency/parity, and persistent host filesystem remain unverified.
- No SQL migration/query/backfill/write, PR merge, AI Studio sync, or publish was performed.


## M2M trigger and scheduled Brain workflow audit (2026-12-29)

- Reviewed `.github/workflows/brain-watch.yml`, `scripts/run-brain-watch.mjs`, `server.ts` Brain route, `server/adminAuth.ts`, and `server/brainCoordinator.ts`.
- **AIMI-24-04 / S0-10 remain OPEN**: `POST /api/brain/run` accepts the broad Admin bearer token. That token is a 24-hour HMAC-signed browser/admin session; it is not a narrowly scoped machine identity. No OIDC JWT verification, trusted-issuer/audience/subject validation, or one-use HMAC nonce/expiry/replay store was found. No GitHub Actions OIDC verification library/configuration was found in the reviewed repository search. Do not expose the Admin passcode/token to Actions and do not repurpose the broad Admin route as an automation credential.
- **AIMI-24-01 remains OPEN**: the existing workflow executes `run-brain-watch.mjs` inside GitHub Actions and commits `data/research/brain/*.json` back to the default branch. This still violates the agreed trigger-only GitHub Actions / AI Studio-primary runtime boundary.
- **AIMI-24-38 — MEDIUM — CONFIRMED / OPEN**: `.github/workflows/brain-watch.yml` schedules the weekday morning full Brain run at `20 3 * * 1-5` UTC, which is 08:50 IST, not the agreed 08:00 IST Morning Intelligence Report. The EOD run at `30 10 * * 1-5` UTC correctly maps to 16:00 IST. Required fix: after trigger-only architecture and M2M auth are safely implemented, align the morning trigger to 02:30 UTC (08:00 IST) and test the cron-to-IST conversion; do not change the workflow while it still runs Brain directly in Actions.
- The additional six-hour schedule currently invokes only the `--refresh-risk-watch --no-telegram` path; it is not a substitute for either of the two agreed full reports. No claim is made that it provides continuous monitoring.
- **No code, workflow, secrets, runtime configuration, or database were changed in this audit pass.** No trigger request was sent and no AI Studio sync/publish occurred.


## Free-tier scheduling and trigger architecture audit (2026-12-29)

### Verified platform constraints
- The user's currently open AI Studio app tab identifies the existing `NSE V8 & ECMS Research` app and reports GitHub/AI Studio as in sync. Its visible backend log shows the five AIMI schedulers starting, followed by a backend server restart and scheduler startup again. This is direct evidence that the current app runtime can restart; it does not prove that timers survive restarts or run while the service is scaled down.
- Google's Starter Tier documentation says AI Studio deploys a Cloud Run service, scales it to zero when idle, and only provides a curated service bundle; services outside the bundle cannot simply be enabled. Cloud Scheduler is not established as an available Starter Tier service in the reviewed evidence. Do not assume it can be added without changing the user's no-billing/Starter-Tier constraint.
- Cloud Scheduler's published free allowance is three jobs per billing account, but this is not a no-billing-account solution; Starter Tier can operate without a billing account. No Cloud Scheduler resource was created.
- GitHub documents that standard hosted Actions runners are free for public repositories. GitHub scheduled events can be delayed or dropped during high load, run only from the default branch, and are automatically disabled for public repositories after 60 days without repository activity. Therefore Actions is a feasible no-new-cloud-service trigger candidate, but not a guaranteed clock by itself.

### Candidate architecture — design only, not implemented
1. Keep AI Studio / its existing Cloud Run service as the only application and Brain execution runtime. Do not move Brain execution to Actions.
2. Use a minimal GitHub Actions workflow only to request a GitHub OIDC token (`id-token: write`, `contents: read`) and POST a small trigger envelope to the existing app. No Gemini, Telegram, SQL or Admin passcode secrets in Actions; no checkout, app code execution, JSON artifact commits, or Git pushes.
3. Verify GitHub's OIDC JWT server-side using GitHub's published signing keys and strict checks for issuer, a fixed audience, repository identity, default-branch ref, exact workflow identity, allowed event type, expiry/not-before, and signature. This is distinct from Firebase ID tokens and from the current broad Admin bearer token. GitHub documents short-lived job-specific OIDC JWTs and claim-based trust; direct app verification avoids assuming Google Workload Identity Federation/IAM controls are available in Starter Tier.
4. Enforce one-time use of the OIDC `jti` (and stable `run_id/run_attempt` idempotency) in durable shared storage with a database UNIQUE constraint. A process-local Map or local container file is insufficient for replay protection across restarts/instances. Existing SQL runtime connectivity and a suitable durable receipt table are not yet verified; no migration or write is authorized in this audit.
5. The endpoint should enqueue/record a due cycle and return quickly; an idempotent coordinator claims due work, persists stage checkpoints, and resumes after interruption. Each report window has a deterministic cycle key, so duplicate triggers do not duplicate Gemini work or Telegram sends. Maintain last-success/heartbeat and next-due timestamps; on every trigger, catch up any overdue morning/EOD cycle once, then process current due work. Do not rely on a single exact-minute cron.
6. A low-frequency catch-up trigger (e.g. hourly at a non-top-of-hour minute) can recover a delayed/missed 08:00 or 16:00 trigger at the next invocation. This reduces but cannot eliminate GitHub schedule downtime; public-repo schedule auto-disable after 60 days without activity requires a visible heartbeat/alert and periodic repository activity or manual re-enable.
7. If GitHub OIDC JWT replay receipts cannot be stored durably with verified DB availability, do not activate the endpoint. Keep the automation blocked rather than weakening replay protection.

### New confirmed operational finding
- **AIMI-24-39 — HIGH — CONFIRMED / OPEN**: `.github/workflows/brain-watch.yml` relies on GitHub scheduled events as if they were a reliable exact-time scheduler. GitHub documents that schedule events may be delayed or dropped under load and public-repository schedules are disabled after 60 days without repository activity. This can miss the agreed two daily reports unless the application has idempotent due-cycle catch-up plus heartbeat/alerting. Required fix: replace direct execution with an OIDC-authenticated trigger-only workflow, add durable cycle planner/catch-up and missed-trigger visibility, and test delayed, dropped, duplicate, and disabled schedule scenarios. No change to workflow in this audit.

### Decision
- **No-cost candidate:** GitHub Actions public-repository scheduled trigger + GitHub OIDC JWT verified directly by the AI Studio app + durable one-use receipt and cycle checkpoints in verified shared storage.
- **BLOCKED for implementation/activation:** durable OIDC replay receipt storage and Cloud SQL runtime availability have not been tested; AI Studio Starter Tier service/IAM constraints must be respected. Do not enable billing, create another app, create Cloud Scheduler, change secrets, run live SQL operations, migrate/backfill, merge, sync or publish without explicit authorization.


## Scanner snapshot session-date contract audit (2026-12-29)

- **AIMI-24-40 — HIGH — CONFIRMED / CODED IN PR #232; NOT ACTIVE IN AI STUDIO MAIN**: `server/agentScannerAdapter.ts`, `server/nsePipeline.ts`, Forecast Generation and Feed Poller Scanner snapshot consumers.
- **Root cause**: the adapter previously used `getLatestSessionRefIso()` as its validated EOD session date. That method intentionally returns the current IST calendar date for audit/freshness reference when the latest archive session is older. The adapter then filtered every Scanner row by `row.latestDate === latestSessionDate`. With the latest validated Bhavcopy at 2026-12-28 and the current IST date at 2026-12-29, the valid 2026-12-28 Scanner rows were all discarded and the AIMI snapshot became `NO_SCANNER_ROWS`; Forecast Generation consequently reported `UNAVAILABLE` with zero symbols, and stock-news polling had no Scanner universe.
- **Impact**: AIMI cannot consume the existing Scanner even when its validated EOD rows are present. This blocks automatic forecast generation and symbol-scoped stock-news polling; it does not indicate a failure in Scanner selection or eligibility logic.
- **Required fix / branch implementation**: expose `NsePipelineEngine.getLatestValidatedSessionDate()`, returning `latestSessionDate` only when it is present in `validatedBhavcopySessionDates`; update the read-only adapter to use that method rather than the audit-reference date. Keep the existing exact-session row filter and fail-closed behavior. No Scanner rule or row-selection change.
- **Regression**: `server/agentScannerAdapter.test.ts` now explicitly sets audit reference date to 2026-12-29 while the latest validated session and Scanner row date are 2026-12-28, and asserts READY with the 2026-12-28 row. Existing no-session, no-rows, and load-failure tests remain.
- **Verification**: current PR #232 head `ff9d65f6e7d01327b9f09da2995135c8292e37a6`; exact-head CI run `52515039939` (verify + Module 12 frozen replay) SUCCESS; Dashboard focused run `52515039893` (focused tests + independent build) SUCCESS; EMA21/RSI14 focused run `52515039930` (focused tests + independent build) SUCCESS.
- **Deployment boundary**: the open PR remains Draft and unmerged. The AI Studio tab is synced with main, not this PR branch; therefore this correction is not active in the currently running AI Studio app. No merge, sync, publish, or deploy was performed.


## Archive continuity evidence check (2026-12-29; read-only)

- GitHub main tree at `b0e894ce87a12ae71d66c62897de0d6c5d778e40` contains 220 canonical `sec_bhavdata_full_DDMMYYYY.csv` archive filenames, spanning 2026-02-05 through 2026-12-28.
- Compared the 220 filename dates against the repository NSE trading calendar: 220 expected weekday/special sessions, zero missing dates, zero non-canonical filenames. The 2026-11-08 special session is correctly present despite Sunday/holiday classification because the calendar marks it as a special session.
- Raw CSV content checks were performed on selected files, including 2026-12-28 (3,600 rows; required columns present; 2,834 EQ rows), 2026-11-30, 2026-07-31 and 2026-08-31 (required columns present; single matching DATE1; no malformed rows or duplicate SYMBOL|SERIES pairs in these samples).
- **Limit**: this is repository archive evidence, not a live AI Studio filesystem/validator result. All 220 CSV payloads have not been independently revalidated in this check; no `BhavcopyAudit status=COMPLETE` or live `getAllScreenerRows().length` evidence was exposed by the current AI Studio logs. Runtime archive readiness therefore remains **BLOCKED / NOT PROVEN**.
- No additional code defect is declared from this evidence alone. The immediate confirmed cause remains AIMI-24-40 (calendar reference date used instead of validated EOD session date). The live app remains on main and does not contain the PR #232 adapter correction.


## Scanner adapter real-pipeline integration regression — 2026-12-29

- Added an integration regression in `server/agentScannerAdapter.test.ts` that constructs a real `NsePipelineEngine` over a temporary archive containing 100 security-master-matched EQ rows dated 2026-12-28, while the audit reference date is 2026-12-29 and EOD is not yet closed.
- The test calls the real read-only adapter and asserts READY, validated session date 2026-12-28, all 100 expected symbols, matching row as-of dates, and `readOnly=true`. Temporary test data is removed in a finally block.
- This supplements the adapter mock regression for AIMI-24-40; it verifies the adapter-to-pipeline integration contract but does not prove the live AI Studio archive/runtime is ready.
- Code commit: `d986b4e1b457be48cf51843e80bbb96f35d7f66c`.
- Exact commit CI run `52518319438`: verify job PASS (including typecheck, lint, unit/regression suite, build, production runner check); Module 12 frozen replay PASS. Focused Dashboard run `52518319430` and EMA21/RSI14 run `52518319864` also SUCCESS.
- PR #232 remains Draft/unmerged. No AI Studio sync, publish, deployment, SQL migration, or live DB operation. AIMI-24-40 remains not active in the live app until the user explicitly approves the required merge/sync sequence.


## AIMI-24-41 — Forecast workers use audit reference date instead of validated EOD session

- **Status:** CONFIRMED IN SOURCE; FIX CODED IN DRAFT PR; CI NOT YET VERIFIED; NOT LIVE.
- **Affected files:** `server/agentHistoricalAnalogueService.ts`, `server/agentForecastLifecycleWorker.ts`; regression coverage in their corresponding `.test.ts` files.
- **Root cause:** Both workers used `getLatestSessionRefIso()`, which is the audit/reference calendar date and can be later than the latest validated Bhavcopy session. The analogue service then filters the target symbol's baseline EQ bar by that later date; the lifecycle worker passes that date as the resolution cutoff.
- **Impact:** After Scanner Adapter is corrected to READY for the latest validated EOD session, forecast generation can still fail baseline validation / become DATA_QUALITY_BLOCKED, and lifecycle maturity resolution can use a date for which no validated EOD bars exist.
- **Required fix implemented on branch:** Both workers now require `getLatestValidatedSessionDate()`, validate its ISO calendar-date shape, and fail closed when unavailable. No Scanner logic, stock selection, forecast model, or probability formula changed.
- **Regression tests added:** Historical analogue service asserts the issued forecast and training cutoff use the validated session even when the next calendar date is later; lifecycle worker asserts the resolution cutoff uses the validated session. Existing test doubles updated to the explicit validated-session contract.
- **Code commits:** `1ca50c62`, `d32f6800`, `fc00beab`, `57b3fb34`, with guard correction commits `73faf615` and `3aa2c00e`.
- **Verification:** CI/status lookup for the latest code commit has not returned a run/status yet. Do not mark tests PASS until exact-head CI is available.
- **Activation:** PR #232 remains Draft/unmerged; this fix is not active in AI Studio main. No merge, sync, publish, or live DB operation.


## AIMI-24-42 — Price Context uses audit reference date instead of validated EOD session

- **Status:** CONFIRMED IN SOURCE; FIX CODED IN DRAFT PR; CI NOT VERIFIED; NOT LIVE.
- **Affected files:** `server/agentPriceContext.ts`, `server/agentPriceContext.test.ts`.
- **Root cause:** The price-context provider used `getLatestSessionRefIso()` as its as-of date. That is an audit/calendar reference and can be later than the latest validated Bhavcopy EOD session.
- **Impact:** Event price context could label an as-of date for which no validated Bhavcopy exists. Although individual bars are bounded by the date and may still end at the prior session, the context's declared as-of session is inaccurate and can mislead downstream PIT analysis and case/forecast explanations.
- **Fix implemented on branch:** Provider readiness and evaluation now require `getLatestValidatedSessionDate()`; unavailable/invalid session remains fail-closed. No price formulas, Scanner rules, event alignment policy, or forecast probabilities changed.
- **Regression:** Replaced the old calendar-reference fixture with a newer-calendar-date / validated-2026-12-28 fixture. Test asserts provider readiness and that `asOfSessionDate`, event session and last observed session do not advance beyond the validated EOD session even when a 2026-12-29 history row exists.
- **Code commits:** `065b98fd`, `d7595307`.
- **Verification:** Exact-head CI is not yet visible/verified; do not mark tests PASS until the workflow executes against the final code head.
- **Activation:** PR #232 remains Draft/unmerged; fix is not active in AI Studio main. No merge, sync, publish, or live DB operation.


## AIMI-24-42 — Price Context uses audit reference date instead of validated EOD session

- **Status:** CONFIRMED; FIX CODED IN DRAFT PR; typecheck/lint/build and focused checks passing; full CI pending.
- **Affected files:** `server/agentPriceContext.ts`, `server/agentPriceContext.test.ts`.
- **Root cause:** Provider readiness/evaluation used `getLatestSessionRefIso()`, which can be a later audit/calendar reference rather than the latest validated NSE EOD Bhavcopy session.
- **Impact:** Event Price Context could advertise an as-of session for which no validated Bhavcopy exists, weakening point-in-time accuracy of Casebook context.
- **Fix:** Require `getLatestValidatedSessionDate()` for readiness and evaluation; fail closed if unavailable/invalid. No price formulas, Scanner selection, or trading rules changed.
- **Regression:** Validated session 2026-12-28 while a later 2026-12-29 row exists; asserts as-of, event and last-observed session remain bounded to 2026-12-28.
- **Commits:** `065b98fd`, `d7595307`; lifecycle typing follow-up `c4c23bce`.
- **Verification:** Full CI run `52537311793` still running; focused EMA21/RSI14 run `52537311817` PASS; Dashboard run `52537311878` PASS. The full CI typecheck and lint have passed; full unit/regression suite and production build are pending.
- **Activation:** PR #232 remains Draft/unmerged; not active in AI Studio main.


### AIMI-24-13 follow-up — Price Context checkpoint coverage
- `server/agentPriceContextRefresh.ts` now submits a bounded diagnostic projection to the existing optional SQL checkpoint mirror after each completed scheduler cycle; includes cases scanned, evidence evaluated/attached, non-symbol skips and errors.
- Mirror remains disabled by default, fire-and-forget, and non-authoritative. JSON cursor/state remains the sole resume source; no SQL readiness, shared-storage durability, lease fencing, or multi-instance recovery is implied.
- Regression `server/agentPriceContextRefresh.test.ts` verifies worker identity, PARTIAL status and metrics reach the injected mirror without blocking the cycle.
- Exact-head CI is required before marking this code change verified. No live SQL operation, migration, merge, AI Studio sync or publish.

- Additional local concurrency hardening: Price Context Refresh serializes complete cycles across separately-created refresher instances sharing the same state path, using a dedicated process-local cycle lock. Regression runs two instances concurrently and proves each evidence item is evaluated/attached once. This is process-local only; it is not a cross-host lease or multi-instance Cloud Run guarantee.

- Concurrent cursor-cycle follow-up: Forecast Generation and Feed Poller now serialize full cycles across separately-created worker instances sharing the same state path, using dedicated process-local cycle locks. Added two-instance concurrent regression tests proving forecast symbols advance without duplicate processing and feed polling rotates to the next symbol. This prevents same-process duplicate cycles only; it is not a distributed lock, durable lease, or multi-host Cloud Run recovery mechanism.

- **AIMI-24-55 — MEDIUM — CONFIRMED / CODED IN DRAFT PR:** `server/agentForecastGenerationWorker.ts`. Separate worker instances in one Node process could read the same persisted `lastSymbol` before either completed a batch, causing duplicate symbol generation and cursor clobbering. Added a dedicated process-local cycle lock around the full generation cycle and a concurrent two-worker test proving the cursor advances AAA then BBB without duplicate generation. Does not protect separate hosts.
- **AIMI-24-56 — MEDIUM — CONFIRMED / CODED IN DRAFT PR:** `server/agentFeedPoller.ts`. Separate poller instances sharing a state path could read the same `nextSymbolIndex` and poll the same stock batch concurrently. Added a dedicated process-local cycle lock around the full poll cycle and a concurrent two-poller test proving the next symbol batch advances. Does not provide distributed locking or durable multi-host coordination.

- **AIMI-24-57 — HIGH — CONFIRMED / CODED IN DRAFT PR:** `server/agentEventConsumer.ts` / `server/agentEventStore.ts`. The consumer previously claimed a whole batch (default 20) with the same 60-second lease, then processed sequentially. Later events' leases could expire while waiting behind slow earlier casebook writes, allowing another consumer to reclaim them and causing duplicate processing/lost acknowledgements. Consumer now claims one event just before processing it, up to the existing batch-size ceiling. Added a real-store regression test with two 40-second simulated casebook writes; both events must complete under 60-second leases. This reduces queue-wait lease expiry but does not heartbeat a single operation that itself exceeds its lease, and does not establish distributed SQL locking.

- **AIMI-24-58 — MEDIUM — CONFIRMED / CODED IN DRAFT PR:** `server/agentPriceContextRefresh.ts`. Refresh progress used only numeric `nextEvidenceIndex` inside a case page, while casebook evidence is sorted by event time. A newly ingested older event can be inserted before the numeric cursor and cause an existing later evidence item to be skipped until cursor wrap, with no stable resume identity. Added backward-compatible stable `lastProcessedCaseId` + `lastProcessedEventId` cursor fields; legacy numeric cursor is honored until the first stable pair is saved. Added regression coverage inserting older evidence before the cursor and proving every evidence item is eventually evaluated. Cursor remains JSON/process-local; cross-host durability is still open.

- **AIMI-24-59 — HIGH — CONFIRMED / CODED IN DRAFT PR:** `server/agentEventConsumer.ts` / `server/agentEventStore.ts`. Just-in-time claims still used a fixed lease with no renewal during a single slow `casebook.upsertEvent`; if one write exceeded the lease, another worker could recover and process the event while the first worker was still writing. Added owner- and expiry-fenced `renewLease` to the event store and a consumer heartbeat at roughly one-third of the lease duration. Heartbeat failure marks lease lost; the consumer will not acknowledge or fail an event after losing ownership. Added store ownership/expiry tests and a real-store consumer regression with a 1.5-second write under a 1-second lease. This is filesystem-lock based and remains single-shared-filesystem coordination, not distributed SQL leasing.

- **AIMI-24-60 — HIGH — CONFIRMED / OPEN ARCHITECTURE BLOCKER:** `server/filePersistence.ts` `withFileLock()` stores lock tails in a module-local JavaScript `Map`; it serializes only callers inside one Node.js process. Atomic rename protects individual file replacement but does not make read-modify-write transactions mutually exclusive across processes/Cloud Run instances. Event Store claim/renew/ack/fail and Casebook upsert therefore are not distributed-atomic when multiple app instances share storage. Current runtime is not proven to use shared filesystem, and SQL checkpoint mirror is write-only/optional; do not claim multi-host recovery. Required: after SQL runtime and migrations are verified, move claims/leases to a transactional shared store with unique per-claim fencing token, atomic conditional renew/ack/fail, and two-instance race/restart tests. No risky filesystem-lock workaround added.
- **AIMI-24-61 — HIGH — CONFIRMED / OPEN RETENTION & DEDUPE GAP:** `server/agentEventStore.ts` caps active event records at 10,000 and, when full, evicts the first PROCESSED or FAILED record to admit a new event. Its `source:eventId` dedupe key is stored only in that evictable record. After eviction, replay of an old upstream source event can be accepted again and reprocessed; raw event status/history is also no longer in Event Store (casebook may retain linked evidence but is not a complete event archive). Required: immutable segmented event archive plus durable dedupe index/tombstone retention and replay tests across segment rollover/restart. Do not silently raise the cap or discard more history.


## AIMI-24-62 — HIGH — CONFIRMED / CODED IN DRAFT PR — Forecast Ledger terminal-transition race

- **Affected files:** `server/agentForecastLedger.ts` (`resolveFromBars`, `invalidate`, `supersede`, `appendEvent`); `server/agentForecastLedger.test.ts`.
- **Root cause:** Each public lifecycle operation reads the current ledger and checks that the forecast is still non-terminal before entering `appendEvent`. `appendEvent` serializes the write with `withFileLock`, but inside that lock it only checks duplicate `recordId`, issue-session dedupe and capacity. It does not re-read/re-check the forecast's latest lifecycle state, nor validate the complete next document with `isLedgerDocument` before writing.
- **Impact:** Concurrent operations for one forecast (for example RESOLVED and INVALIDATED, or INVALIDATED and SUPERSEDED) can both pass their earlier checks and append incompatible terminal events sequentially. The resulting ledger violates its own lifecycle invariant; subsequent `loadDocument` / `isLedgerDocument` reads can reject the entire ledger, blocking forecast generation, lifecycle and calibration reads.
- **Required fix:** Move lifecycle precondition checks into the locked append transaction against the latest document. Enforce exactly one terminal transition per forecast, preserve idempotent same-event retries, validate the complete next document before atomic write, and return a deterministic already-terminal/conflict result without corrupting the ledger.
- **Regression tests required:** Concurrent resolve-vs-invalidate; invalidate-vs-supersede; duplicate same-terminal retries remain idempotent; after every race, reopen/read the ledger and verify all lifecycle invariants. Include two separately-created ledger instances sharing one file path in the same process.
- **Status:** Source fix and concurrent race/idempotency tests coded in Draft PR #232. Locked append now checks terminal state and validates the next document before write. Exact-head CI is still pending; not verified. No Scanner/trading rule changes.


## AIMI-24-63 — HIGH — CONFIRMED / CODED IN DRAFT PR — Event Store dedupe key accepts conflicting content

- **Affected files:** `server/agentEventStore.ts` (`ingest`); `server/agentEventStore.test.ts` (source-event dedupe regression).
- **Root cause:** Under the store lock, `ingest` builds the dedupe key from normalized `source` + `sourceEventId`. If a prior event has that key, it immediately returns the prior record as `duplicate: true` without comparing immutable event content (event type/time, symbols/sectors, URL, payload, or a canonical content hash).
- **Direct evidence:** Existing test `event store deduplicates source event IDs without incrementing revision` submits the same source event ID with a changed headline (`Company announces expansion` -> `Changed syndicated headline`) and explicitly expects silent duplicate acceptance. Thus changed upstream content is discarded with no conflict/diagnostic.
- **Impact:** A source reusing an ID with materially changed event content, a corrected filing/news item, or an upstream ID collision can silently preserve stale/wrong evidence. Downstream Casebook and forecasts then consume the first payload while later observations are lost, and operators cannot distinguish exact replay from conflicting content.
- **Required fix:** Compute and persist a canonical immutable content hash at ingestion; exact same-key/same-hash replay remains idempotent; same-key/different-hash returns a deterministic conflict/diagnostic and must not overwrite the original event. Define explicitly which volatile observation fields are excluded from the canonical hash. Preserve source provenance and do not silently discard corrections.
- **Regression tests required:** exact replay is idempotent; same source ID with changed headline/payload, symbols, event time, or source URL is a conflict; concurrent exact replays accept once; concurrent conflicting payloads yield one accepted record and one conflict; restart preserves conflict behavior.
- **Status:** Source fix and changed-content replay tests coded in Draft PR #232. A canonical immutable-content hash is computed from the persisted record and incoming event; exact replay remains idempotent and changed content conflicts. `observedAtUtc` is excluded. Exact-head CI pending; not verified. Distinct from AIMI-24-61.


## AIMI-24-64 — MEDIUM — CONFIRMED / CODED IN DRAFT PR — Casebook validator omits referential-integrity invariants

- **Affected files:** `server/agentEventCasebook.ts` (`isCaseRecord`, `isCasebookDocument`, `readDocument`, `upsertEvent`, `attachPriceContext`, `listCases`).
- **Root cause:** The persisted-document validator checks field types and basic lengths, but does not enforce uniqueness of `caseId` values, verify that `anchorEventId` exists exactly once in that case's evidence, or verify that the `caseId` matches the deterministic `scopeType + scopeKey + anchorEventId` identity used by `caseIdFor`.
- **Direct evidence:** `isCaseRecord` only checks that `caseId` is a 64-character string and `anchorEventId` is a string; `isCasebookDocument` only applies `isCaseRecord` to each array element. The current Casebook tests cover normal linking, idempotency, pagination and PIT filtering, but do not inject malformed-but-type-valid documents to test these cross-field invariants.
- **Impact:** A parseable persisted Casebook containing duplicate or mismatched case identities, or an anchor absent from evidence, can pass validation and be treated as authoritative. Reads can expose ambiguous duplicate cases; later correlation/upsert logic may fail to find the expected anchor and create fragmented or inconsistent evidence groups.
- **Required fix:** Validate unique case IDs document-wide; recompute and verify each deterministic case ID; require exactly one matching anchor evidence reference; validate scope identity consistency. Reject invalid persisted documents fail-closed without overwriting them.
- **Regression tests required:** malformed case ID; duplicate case IDs; missing/duplicate anchor reference; scope-key mismatch; valid legacy fixtures remain readable; corrupt-but-parseable file is not rewritten.
- **Status:** Source validator and malformed-anchor test coded in Draft PR #232. It checks deterministic identity, exactly one anchor, unique evidence IDs, scope identity and document-wide case ID uniqueness. Exact-head CI pending; not verified. Distinct from S0-30 and S0-31.


## AIMI-24-65 — MEDIUM — CONFIRMED / CODED IN DRAFT PR — Event Store validator omits identity and lifecycle cross-field invariants

- **Affected files:** `server/agentEventStore.ts` (`isAgentEventRecord`, `isStoreDocument`, `readStore`, `ingest`, `claimPending`, `acknowledge`, `fail`).
- **Root cause:** The persisted-record validator checks basic field types and status/lease ownership, but does not verify that `dedupeKey === source + ':' + sourceEventId`, that `eventId` equals SHA-256 of the canonical dedupe key, or that `eventId` and `dedupeKey` are unique across the document. It also does not fully enforce status-dependent fields such as processed timestamp and retry timestamp consistency.
- **Direct evidence:** `isAgentEventRecord` accepts any string `eventId` and `dedupeKey` and only checks that source/sourceEventId are strings. `isStoreDocument` only checks that every record passes this validator; it does not enforce cross-record uniqueness. Normal `ingest` constructs deterministic IDs and keys, but persisted JSON with inconsistent identity fields can still pass `readStore` validation.
- **Impact:** A parseable but inconsistent Event Store can admit duplicate dedupe identities, make replay detection ambiguous, and cause claim/ack/fail operations that locate records by eventId to act on an unintended first matching record. Invalid lifecycle metadata can also be treated as authoritative after restart.
- **Required fix:** Validate source/sourceEventId canonical form, recompute dedupeKey and eventId, enforce document-wide uniqueness, and enforce status-specific processed/retry/lease invariants. Reject invalid persisted documents fail-closed without rewriting them.
- **Regression tests required:** mismatched source/key; mismatched event hash; duplicate eventId; duplicate dedupeKey; invalid PROCESSED/PENDING retry metadata; valid existing records remain readable; malformed persisted document is not overwritten.
- **Status:** Source validator and malformed-record regression coded in Draft PR #232. It recomputes source/dedupe/event identity, enforces document-wide uniqueness and status-specific timestamps/lease invariants. Exact-head CI pending; not verified. Distinct from AIMI-24-63 and AIMI-24-61.


## Register reconciliation — additional worker/store findings (2026-12-30)

The following findings were previously recorded in the development log or appended narrative but were missing from the register's primary ID/status index. They are now indexed here so the consolidated remediation cannot omit them.

| ID | Severity | Status | Affected files / call-sites | Root cause and impact | Required fix / regression evidence |
|---|---|---|---|---|---|
| AIMI-24-55 | MEDIUM | CODED IN DRAFT PR; exact latest-head CI must be rechecked | `server/agentForecastGenerationWorker.ts` | Separate worker instances in one Node process could read the same persisted `lastSymbol`, duplicate symbol generation and clobber cursor progress. | Process-local full-cycle serialization added. Verify concurrent two-worker cursor progression and no duplicate generation. Cross-host locking remains open under AIMI-24-60. |
| AIMI-24-56 | MEDIUM | CODED IN DRAFT PR; exact latest-head CI must be rechecked | `server/agentFeedPoller.ts` | Separate poller instances in one process could read the same `nextSymbolIndex` and poll the same batch concurrently. | Process-local full-cycle serialization added. Verify concurrent two-poller advancement and no duplicate batch. Cross-host locking remains open under AIMI-24-60. |
| AIMI-24-57 | HIGH | CODED IN DRAFT PR; exact latest-head CI must be rechecked | `server/agentEventConsumer.ts`, `server/agentEventStore.ts` | Whole batches were leased before sequential processing; later events could expire while waiting behind slow earlier writes and be reclaimed. | Just-in-time one-at-a-time claims plus slow-batch regression. Single-operation lease expiry is handled separately by AIMI-24-59; distributed lease remains open under AIMI-24-60. |
| AIMI-24-58 | MEDIUM | CODED IN DRAFT PR; exact latest-head CI must be rechecked | `server/agentPriceContextRefresh.ts` | Numeric evidence index could point to a different item after older evidence was inserted into time-sorted evidence. | Stable case/evidence identity cursor added with legacy cursor compatibility; test insertion before cursor. Cross-host cursor durability remains open under AIMI-24-13/60. |
| AIMI-24-59 | HIGH | CODED IN DRAFT PR; exact latest-head CI must be rechecked | `server/agentEventConsumer.ts`, `server/agentEventStore.ts` | A single slow Casebook upsert could outlive a fixed event lease and permit concurrent reclaim. | Owner/expiry-fenced lease renewal heartbeat added; lost ownership prevents ack/fail. Regression covers a write exceeding the original lease. Filesystem coordination is not distributed; AIMI-24-60 remains open. |
| AIMI-24-60 | HIGH | OPEN — ARCHITECTURE BLOCKER | `server/filePersistence.ts`, Event Store claim/renew/ack/fail, Casebook upsert | `withFileLock` uses a module-local Map and is not atomic across processes/hosts. | Move shared claims and mutations to a verified transactional shared store with fencing tokens and conditional renew/ack/fail; two-instance and restart race tests. Blocked on verified SQL runtime and migration. |
| AIMI-24-61 | HIGH | OPEN — RETENTION / DEDUPE | `server/agentEventStore.ts` | At 10,000 records, processed/failed records can be evicted, taking their source-event dedupe keys and replay history with them. | Immutable segmented event archive plus durable dedupe index/tombstones; rollover/restart/replay tests. Do not raise caps blindly or delete history. |
| AIMI-24-62 | HIGH | CODED — SOURCE CI PASS; LIVE INTEGRATION OPEN | `server/agentForecastLedger.ts`, `server/agentForecastLedger.test.ts` | Terminal-state checks occur before the append lock; concurrent resolve/invalidate/supersede calls can append incompatible terminal events and invalidate the ledger. | Re-read and validate lifecycle inside the locked append transaction; exactly one terminal transition, same-event retry idempotency and deterministic conflict. Race tests must reopen/read ledger after each race. |
| AIMI-24-63 | HIGH | CODED — CI PENDING | `server/agentEventStore.ts`, `server/agentEventStore.test.ts` | A repeated source/sourceEventId is treated as duplicate without comparing immutable content; corrected or conflicting evidence is silently discarded. | Compute a canonical immutable content hash from stored evidence; exact replay remains idempotent, changed content returns deterministic conflict without overwriting original. Test changed fields, concurrent replay and restart. |
| AIMI-24-64 | MEDIUM | CODED — CI PENDING | `server/agentEventCasebook.ts`, `server/agentEventCasebook.test.ts` | Persisted Casebook validation omits document-wide case ID uniqueness, deterministic identity and exact anchor-evidence consistency. | Validate unique IDs, recompute case identity, require exactly one anchor reference and consistent scope; malformed parseable documents fail closed and remain untouched. |
| AIMI-24-65 | MEDIUM | CODED — CI PENDING | `server/agentEventStore.ts`, `server/agentEventStore.test.ts` | Persisted Event Store validation does not recompute dedupeKey/eventId, enforce document-wide uniqueness or fully validate status-dependent timestamps. | Recompute canonical identities, enforce uniqueness and lifecycle cross-field invariants; malformed persistence fails closed without rewrite. |

**Dependency order / gates:** (1) Resolve AIMI-24-62/63/64/65 integrity defects on the current JSON authority, with concurrency and malformed-persistence tests. (2) Design retention/segmentation for AIMI-24-51, AIMI-24-61, S0-30/31/32 without history loss or unbounded memory. (3) Keep AIMI-24-13/60 blocked until SQL runtime connectivity, schema adoption/migration and transactional semantics are verified; no SQL write or migration is authorized by this register update. (4) Keep external orchestration/M2M/auth and schedule items AIMI-24-01/02/04/05/09/38/39/50 blocked until a durable, authenticated AI Studio trigger/cycle endpoint and replay storage are proven. (5) Keep S0-13 dependency remediation separate until a compatible lockfile update is demonstrated.

**Historical verification note (superseded 2026-12-30):** At the time of this entry, source-head CI was not yet observed. Subsequent exact-head run `52674480893` verified code-bearing commit `d545ff3d` with 1,335 passed, 0 failed, 1 skipped, and Module 12 Frozen Replay PASS. PR #232 remains Draft/unmerged; live SQL/runtime verification and AI Studio activation are not implied.


### 2026-12-30 — JSON authority integrity remediation (AIMI-24-62 through AIMI-24-65)

- AIMI-24-62: `appendEvent` now re-reads the current forecast lifecycle while holding the ledger lock, refuses a second incompatible terminal transition, checks the supersession target against the locked document, validates the complete next ledger document before write, and preserves exact record-ID retry idempotency. Added concurrent invalidate-vs-supersede and identical retry tests.
- AIMI-24-63: Event Store now compares canonical immutable source content for duplicate source IDs. `observedAtUtc` is excluded as a volatile observation field; event type/time, normalized symbols/sectors, URL and payload are compared. Changed content fails with `AGENT_EVENT_SOURCE_ID_CONFLICT` and never replaces the original. Added exact replay and changed-field tests.
- AIMI-24-64: Casebook validation now recomputes deterministic case identity, requires exactly one anchor evidence reference, rejects duplicate evidence IDs and duplicate document case IDs, and checks scope-key consistency. Added malformed anchor persistence test.
- AIMI-24-65: Event Store validation now recomputes `dedupeKey` and SHA-256 `eventId`, checks normalized source identity, enforces document-wide ID/key uniqueness and status-specific timestamp/lease invariants.
- Code commits: `ace324dc6f6473621d33c561cfd48e7879a4ee6a` (AIMI-24-62 source), `e031dc663ab216ff8a1c3dc3100d8c8e8866711e` (forecast race tests), `5c2f65360a6795e32fbebd5ae0bd46fbf43d451e` (AIMI-24-63/65 source), `263c6678420b9a564a82107b338630aac1fe2545` (Event Store tests), `83fced4dddb864fa9cb65178f32cc6286da6d270` (AIMI-24-64 source), `3debba539dc3d18d2ef1c4293eb6a57744cb4c8d` (Casebook test), `eafed4afe3ed9c92a1a964189c6ecf029db7f2c5` (Casebook type correction).
- Historical note superseded: these source changes are included in `d545ff3d`, verified by exact-head run `52674480893` (1,335 passed, 0 failed, 1 skipped; Frozen Replay PASS). They are source-CI-verified but remain unmerged and inactive in AI Studio.

### 2026-12-30 — Verification boundary refresh

- Historical note superseded on 2026-12-30: latest source-bearing head was subsequently advanced to `d545ff3d` and verified by exact-head run `52674480893`. AIMI-24-62/63/64/65 are source-CI-verified in the Draft PR, not merged or active in AI Studio.
- PR #232 remains Draft and unmerged. No AI Studio sync/publish or live SQL operation.


### 2026-12-30 — Storage archive design consolidation

- Added `docs/AIMI_STORAGE_ARCHIVE_DESIGN.md` in commit `30125d5006d220e6182d93b884baac01d6ceba6a`.
- The design separates the three storage contracts rather than applying one generic archive:
  1. Forecast Ledger: immutable sequenced segments, forecast/lifecycle indexes, archive-aware generation/lifecycle/Brain/Calibration reads and point-in-time parity.
  2. Event Store: immutable event history + durable source-event dedupe index, separated from bounded mutable queue/lease state with owner/fencing-token checks.
  3. Casebook: immutable evidence additions + versioned price-context overlays, with archive-aware correlation, symbol evidence, pagination, stats and point-in-time filtering.
- Common design includes checksummed segment manifests, atomic commit/recovery protocol, rebuildable indexes, bounded memory/I/O, explicit capacity backpressure, no deletion of immutable history, and restart/interrupted-rollover/two-process regression requirements.
- **AIMI-24-51, AIMI-24-61, S0-30, S0-31 and S0-32 remain OPEN**. This is a design artifact, not an implementation or fix.
- **AIMI-24-60 remains an architecture blocker** until AI Studio filesystem persistence, atomic rename/flush semantics and instance topology are verified. If local storage is ephemeral or instances do not share a durable filesystem, segmented JSON cannot provide the required shared durability; a verified transactional shared store with fencing is required.
- No live SQL query, migration, dual-write, billing change, secret change, merge, AI Studio sync or publish.

### 2026-12-30 — Latest PR / CI verification boundary

- PR #232 latest head is `30125d5006d220e6182d93b884baac01d6ceba6a`; PR remains open, Draft and unmerged.
- At the time of the earlier check, run `52674480893` was still in progress. It subsequently completed SUCCESS against source-bearing commit `d545ff3d` (1,335 passed, 0 failed, 1 skipped; Frozen Replay PASS). It does not constitute a separate CI run for documentation-only commits.
- This entry supersedes the earlier stale verification note naming `2cafa64dc5b359c2823d2701b1e222bba0481394` as the latest head.
- No AI Studio sync, publish, deployment, live SQL operation or migration.


### 2026-12-30 — CI completion for source-bearing head d545ff3d

- Workflow run `52674480893` completed successfully against source-bearing commit `d545ff3d801ef9d75aa67c56b410ac2c313136d7`.
- Verify job: SUCCESS. Typecheck, lint, unit/regression tests, build and production server runner verification all completed successfully.
- Unit/regression test summary from job log: **1,335 passed, 0 failed, 1 skipped**.
- Module 12 Frozen Replay job: SUCCESS.
- The run was initially observed in progress; this entry records its final completed result.
- Two subsequent commits `30125d5006d220e6182d93b884baac01d6ceba6a` and `d2e2d673cad3ce1ab8d449bf57c39c190240c243` contain documentation only: the archive design document and this register update. Compare against `d545ff3d` confirms only `docs/AIMI_STORAGE_ARCHIVE_DESIGN.md` and `docs/AIMI_CONSOLIDATED_REMEDIATION_REGISTER.md` changed.
- Therefore the source changes at `d545ff3d` are CI-verified; the newest PR head is docs-only and has no separate workflow run. Do not describe the newest documentation head as independently CI-tested.
- AIMI-24-62/63/64/65 source changes are included in the verified source-bearing head, but remain coded in Draft PR and not active in AI Studio main.
- PR #232 remains Draft/unmerged. No AI Studio sync/publish, live SQL operation or migration.


### 2026-12-30 — Register status normalization

- Reconciled stale “CI pending” labels against completed exact-head run `52674480893` on code-bearing commit `d545ff3d801ef9d75aa67c56b410ac2c313136d7`.
- Source changes already present in that commit are now labeled source-CI-verified, not live-runtime verified. This includes AIMI-24-52, S0-25, AIMI-24-62/63/64/65 and earlier source remediation rows covered by the same full test/build workflow.
- The current PR head `7ec249c05045c08ebb7c095f4a67f10262600dbf` differs from `d545ff3d` only by documentation files. It has no separate CI run; source verification remains anchored to `d545ff3d`.
- This normalization does not close any defect whose required live PostgreSQL, Firebase, AI Studio, multi-instance, migration, secret configuration or runtime evidence is still missing.


## Security audit continuation — Admin setup concurrency (2026-12-30)

| ID | Severity | Status | Affected files / call-sites | Root cause and impact | Required fix / regression evidence |
|---|---|---|---|---|---|
| S0-34 | HIGH | CONFIRMED — SOURCE-LEVEL; OPEN | `server/adminAuth.ts` `createAdminAuthManager().claimFirstPasscode()`; `activeClaimLocks` | First-admin setup uses a module-local `Set<string>` keyed by `storePath` to prevent concurrent claims. This serializes only calls handled by the same Node process. Separate runtime instances/processes can both observe the store as unclaimed, both pass the in-process lock, and race atomic writes to the same claimed-admin file; last writer may replace the first passcode and return a token that no longer matches the persisted credential. Multi-instance/shared-storage behavior is not proven in AI Studio, so exploitability in the deployed topology remains NOT VERIFIED. | Replace the process-local claim guard with an atomic cross-process first-claim primitive on a verified shared durable store (exclusive create/transaction/unique claim row with fencing); preserve first-run behavior. Add two-independent-process race test proving exactly one claim succeeds, loser gets 409, persisted passcode matches winning token, and restart preserves the winner. If runtime is strictly single-instance, document and enforce that constraint rather than implying cross-instance protection. |

**Evidence boundary:** Source inspection confirms the lock is a module-level in-memory Set and readClaimedStore / atomicWriteJsonSync do not provide a cross-process compare-and-set around the unclaimed check. This finding is distinct from AIMI-24-60 (general JSON file lock limitations) because it is the security-sensitive first-admin credential claim path. No concurrent production test was run; runtime topology and shared filesystem semantics remain unverified. No source fix, database write, merge, AI Studio sync or publish was performed for S0-34.


## AI Studio independent runtime audit reconciliation (2026-12-30)

Runtime evidence supplied by the user from the AI Studio runtime audit dated 2026-12-30 10:15 IST is recorded below. This is runtime evidence for the inspected instance/time only; it does not prove all future Cloud Run instances or production deployments have identical configuration.

| ID | Severity | Status | Runtime evidence / scope | Root cause and impact | Required action / regression evidence |
|---|---|---|---|---|---|
| AUDIT-RT-SQL-001 | HIGH | CONFIRMED — RUNTIME | AI Studio Node pg.Pool `SELECT 1` succeeded; five SQL tables exist but each has 0 rows. Reported worker call paths use JSON stores; SQL adapter functions are only wired to REST routes, not core workers. | SQL connectivity/schema readiness exists, but SQL is not the authoritative or shadow-persisted worker store. JSON remains the only observed worker persistence; data can be lost on instance recycle because Cloud Run instance disk is ephemeral. Related to AIMI-24-13 (optional/write-only checkpoint mirror) but broader: event/casebook/forecast worker records are not being dual-written. | Design a safe, non-blocking, idempotent shadow-write/adaptation only after choosing the durable authority and failure policy. Never silently acknowledge SQL failure as durable. Add per-worker JSON+SQL consistency, replay/idempotency, outage/backpressure and restart tests. Do not activate dual-write until an explicit rollout plan and backup/recovery validation exist. |
| AUDIT-RT-STR-002 | HIGH | CONFIRMED — RUNTIME TOPOLOGY / DATA DURABILITY | Runtime audit reports Cloud Run filesystem is per-instance and unshared; one instance (PID observation) was active at audit time. `withFileLock` is an in-memory Map and only serializes calls inside one process. | The material runtime risk is not concurrent writes to a shared volume (the report says volumes are unshared); it is per-instance JSON divergence and loss on instance recycle, plus no cross-instance shared state. A single observed instance does not prove future single-instance operation. Related to AIMI-24-60 but runtime evidence refines the topology. | Do not rely on local JSON as multi-instance durable state. Use a verified shared transactional store with fencing/unique constraints for shared claims and mutations. Add two-instance divergence/restart tests and verify actual instance topology. |
| AUDIT-RT-SCH-003 | MEDIUM | CONFIRMED — RUNTIME PLATFORM BEHAVIOUR | AI Studio runtime audit reports Cloud Run can scale to zero; Node `setInterval` workers run only while an instance is active. | In-process schedulers stop when the instance is stopped/recycled; timers alone cannot guarantee continuous polling. | Use an external trigger and durable due-cycle/checkpoint recovery; verify cold-start catch-up, idempotency, heartbeat and missed-run alerting. Do not describe this as continuous 24x7 until independently verified. Related to AIMI-24-39. |
| AUDIT-RT-SCH-004 | MEDIUM | CONFIRMED — SOURCE/RUNTIME SCHEDULE GAP | Runtime audit reports no 08:00/16:00 IST wall-clock cron in `server.ts`; workflow schedules are 08:50 IST (`20 3 * * 1-5` UTC) and 16:00 IST (`30 10 * * 1-5` UTC). | Morning report is 50 minutes later than the agreed 08:00 IST target. Schedule depends on GitHub Actions, whose delayed/dropped/disabled risks are already tracked under AIMI-24-38/39. | After trigger-only architecture and authenticated AI Studio endpoint are proven, change morning trigger to `30 2 * * 1-5` UTC (08:00 IST) and test both schedules plus missed-run recovery. No workflow change made in this audit. |
| AUDIT-RT-SEC-005 | LOW | CONFIRMED — RUNTIME CONFIG GAP; MITIGATED IN OBSERVED INSTANCE | Runtime report says `SESSION_SECRET` environment variable is missing but a 64-byte random file key exists at `data/research/.session_secret` with mode 0600. | File fallback keeps the inspected instance running but key continuity depends on persistence of that instance-local file; recycle/new instance can invalidate sessions or produce inconsistent signing keys. This runtime observation differs from Draft PR #232, whose source now rejects missing production `SESSION_SECRET`; the Draft change is not active in AI Studio. | Configure one strong stable secret through the approved AI Studio secret mechanism before syncing the Draft source; verify all instances use the same secret without printing it. Regression: missing/weak production secret fails closed; configured secret survives restart and is consistent across instances. No secret was changed. |
| AUDIT-RT-SEC-006 | — | NOT CONFIRMED — FALSE POSITIVE AGAINST CURRENT DRAFT SOURCE | User-provided runtime report claims POST routes only use Firebase `requireAuth`. Inspection of current Draft PR #232 `server/routes/aimiStoreRoutes.ts` shows POST `/events`, `/casebook`, `/forecasts`, `/checkpoints` each additionally applies `dependencies.requireAdminAuth`; `/health` and `/checkpoints` GET are also admin-gated. | The report appears to describe a different/older runtime revision or missed route-level middleware. Current Draft source does not support the claimed blanket lack of RBAC. Actual AI Studio deployed revision was not matched to this commit, so runtime authorization remains to be verified with non-admin/admin test identities. | Do not implement duplicate RBAC blindly. First identify deployed commit/runtime source and run safe route authorization tests: non-admin Firebase user receives 403 on every mutating endpoint; admin succeeds; unauthenticated receives 401. |

**Important interpretation:** AUDIT-RT-STR-002 should not be described as two processes racing over a shared Cloud Run volume: the supplied runtime audit explicitly says each instance filesystem is isolated/unshared. The proven concern is instance-local state divergence/ephemeral persistence. `withFileLock` remains process-local as a source fact and is insufficient for any genuinely shared multi-process path, but shared-volume topology was not observed.

**Runtime/source version boundary:** Runtime audit says missing `SESSION_SECRET` is tolerated by a file fallback. Current Draft PR #232 source inspected at this audit has `validateSessionSecret` / `assertProductionSecurityConfig` requiring a configured strong secret in production. Because PR #232 is unmerged and not synced, this is expected source/runtime divergence, not evidence that the Draft code is running.

No worker dual-write, migration, workflow schedule change, secret change, billing change, merge, AI Studio sync or publish was performed as part of this reconciliation.


## Security audit continuation — trusted proxy identity for authentication throttling (2026-12-30)

| ID | Severity | Status | Affected files / call-sites | Root cause and impact | Required fix / regression evidence |
|---|---|---|---|---|---|
| S0-35 | MEDIUM | CONFIRMED — SOURCE CONFIGURATION GAP; RUNTIME CLIENT-IP EFFECT NOT YET VERIFIED | `server/authRateLimiter.ts` `AuthRateLimiter.getClientIp()`; `server.ts` Express app configuration and `/api/auth/login`, `/api/auth/setup` | The limiter reads `req.ip` / `X-Forwarded-For` only when `trustProxy` or Express `trust proxy` is enabled. The production Express app does not configure `trust proxy`, and the singleton `authRateLimiter` is created with default options, so it falls back to `req.socket.remoteAddress`. In addition, even if the limiter's own `trustProxy` option were set true, real Express requests always expose `req.ip`; unless Express itself is configured to trust the exact proxy hop(s), that `req.ip` still resolves to the socket peer and the raw XFF fallback is never reached. The current unit test misses this because its synthetic proxied request omits `req.ip`, unlike a real Express request. The AI Studio runtime is reported to run behind Cloud Run / an application proxy, where the socket peer can be the proxy rather than the end user. If so, unrelated users share one rate-limit identity and a few failed attempts can lock out login/setup for everyone behind that proxy. Do not assume a specific hop count or trust arbitrary client-supplied X-Forwarded-For values without runtime verification. | First verify the actual AI Studio → Cloud Run proxy chain and observed sanitized socket/XFF values. Then configure Express to trust only the exact verified proxy hop(s), or use a narrowly scoped trusted-proxy resolver. Never set blanket `trust proxy=true` or blindly use the leftmost XFF value. Add tests proving distinct real clients receive distinct buckets, spoofed XFF cannot choose another client's bucket, and the configured proxy chain is handled correctly. Preserve the existing distributed/restart limitation tracked by AIMI-24-54 as a separate concern. |

**Evidence boundary:** Source inspection confirms the application never sets Express `trust proxy`; `AuthRateLimiter.getClientIp()` consequently takes the direct socket peer by default. Google Cloud documents that Cloud Run terminates TLS and proxies HTTP to the container; runtime audit also reports an AI Studio/Cloud Run proxy path. However, this exact runtime's socket address and forwarded-header chain have not yet been observed in a safe request, so shared-IP lockout is a runtime risk, not a claimed reproduced incident. No proxy trust setting or rate-limit behavior was changed.


## SQL migration compatibility audit — legacy Event Key hash backfill (2026-12-30)

| ID | Severity | Status | Affected files / call-sites | Root cause and impact | Required fix / regression evidence |
|---|---|---|---|---|---|
| S0-36 | MEDIUM | CONFIRMED — SOURCE-LEVEL; MIGRATION NOT APPLIED | `drizzle/0000_aimi_shadow_contract.sql` `ALTER TABLE aimi_events ADD COLUMN content_hash`; `src/db/aimiStore.ts` `appendAimiEvent()` | The migration adds nullable `content_hash` to an existing legacy `aimi_events` table but does not backfill existing rows. On a duplicate `eventKey`, `appendAimiEvent()` selects only `contentHash` and treats a missing/null hash as a content conflict, without comparing the legacy row's event fields. Therefore, after migration, an exact replay of any pre-existing legacy event key returns HTTP 409 instead of idempotently recognizing the same event. The current AI Studio audit observed zero rows, so this is a forward migration-compatibility defect, not a currently observed runtime failure. | Backfill a canonical hash for every existing row in the migration using exactly the same normalization/hash contract as application code, or add a safe legacy comparison path that computes the hash from the existing row fields before deciding conflict. Keep changed-content reuse as 409. Add migration test with pre-existing rows (including null/empty payload and nullable symbol), exact replay success, changed immutable content conflict, and verify no row is rewritten except the new hash column. |

**Evidence boundary:** The current migration only adds the nullable column and creates shadow tables; no `UPDATE aimi_events` backfill was found. The application duplicate-key path rejects null hashes. The AI Studio runtime report found zero rows in `aimi_events`; migration has not been run. No database writes or migration were performed.


## SQL user-profile upsert audit — empty Firebase email overwrite (2026-12-30)

| ID | Severity | Status | Affected files / call-sites | Root cause and impact | Required fix / regression evidence |
|---|---|---|---|---|---|
| S0-37 | LOW | CONFIRMED — SOURCE-LEVEL | `server/routes/aimiStoreRoutes.ts` POST `/events` and `/casebook`; `src/db/aimiStore.ts` `getOrCreateUser()` | Both write routes call `getOrCreateUser(req.user.uid, req.user.email ?? '')`. Firebase ID tokens can have no email claim (e.g. phone/anonymous or other non-email provider). On an existing UID, `getOrCreateUser()` uses `ON CONFLICT DO UPDATE SET email = excluded.email`; the fallback empty string therefore overwrites a previously stored non-empty email. This is profile-data loss, not an authentication bypass; the current AI Studio report observed the SQL users table empty, so no existing runtime row impact is claimed. | Preserve the existing email when the incoming claim is absent/blank (or model email as nullable and update only when a valid non-empty claim is supplied). Add SQL integration tests: existing non-empty email + missing/blank token email remains unchanged; valid new email updates; first insert without email follows an explicit schema policy. |

**Evidence boundary:** Firebase middleware stores the decoded ID token on `req.user`; route code substitutes `''` when `email` is absent; SQL upsert overwrites email on UID conflict. Runtime audit reported zero users rows. No SQL write or source fix was performed.
