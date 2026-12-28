# Autonomous Market Intelligence — Requirement Traceability Audit

**Status:** Phase 0 audit — source-mapping pass 1; NOT audit-complete  
**Inspected branch:** `main`  
**Audit date:** 2026-12-28  
**Design baseline:** `docs/AUTONOMOUS_MARKET_INTELLIGENCE_AGENT_BLUEPRINT.md`  
**Rule:** This document records only source-backed findings from the inspected files. A partial inspection is not a deployment or runtime certification.

## 1. Requirement-to-current-code matrix

| Requirement | Existing code / evidence inspected | Baseline status | Remaining audit / implementation gate |
|---|---|---|---|
| AIMI-R01 24/7 watch | `.github/workflows/brain-watch.yml`; `scripts/run-brain-watch.mjs`; `server.ts` EOD dispatch | PARTIAL — scheduled pre-market/EOD weekday runs plus six-hour risk refresh; not continuous | Inspect hosting/runtime constraints, data-provider cadence/licensing, durable queue, heartbeat, restart/retry, missed-run detection and weekend event coverage. |
| AIMI-R02 Scanner integration | `server/nsePipeline.ts` (called by Advisor and routes); `server/aiAdvisorAgent.ts`; `server/brainCoordinator.ts`; sector, announcement, catalyst and behavior services | PARTIAL — multiple existing read paths expose Scanner evidence | Trace each required Scanner field to exact producer, as-of/session semantics, provenance, PIT guard, freshness, null/unavailable reason and consumer. Design one typed read-only adapter without changing Scanner rules. |
| AIMI-R03 spike investigation | `server/spikeCasebook.ts`; `server/stockBehaviorLedger.ts`; `server/brainDiagnostics.ts`; Advisor context builder | PARTIAL — spike detection, casebook and analog lookup exist | Audit anomaly thresholds/baselines and all call sites; connect time-aligned filings/news/deals/sector/global evidence; implement cause categories, counter-evidence, event timeline and explicit unknown cause. |
| AIMI-R04 news/corporate events | `server/stockNewsFetcher.ts`; `server/services/marketAnnouncementFeed.ts`; `server/catalystFetcher.ts`; `server/catalystsDeskFeed.ts`; `server/officialEventCalendar.ts` | PARTIAL — multiple sources, verification, recency, dedupe and Catalyst Desk aggregation exist | Verify full source coverage, symbol/ISIN mapping, corrections/late arrivals, duplicate clusters vs original-item retention, date windows, feed failure and cache freshness. |
| AIMI-R05 geopolitical/macro impact | `server/openMacroNewsEngine.ts`; `server/geminiResearch.ts`; market/sector feed services | NOT EVIDENCED as an end-to-end exposure-mapping service in inspected files | Repo-wide search for any existing exposure mapping; inspect provider/source coverage; define auditable issuer/sector exposure graph and direct/indirect transmission evidence. Do not infer beneficiary/loser from headline alone. |
| AIMI-R06 opportunity/risk discovery | `server/brainDepartments.ts`; `server/brainDiagnostics.ts`; `server/strategyAblation.ts`; `server/catalystShadowEvaluator.ts`; Scanner/Radar services | PARTIAL — multiple shadow research and risk signals exist | Trace outputs and ensure agent layer remains read-only; audit independent catalysts, priced-in checks, sector-relative evidence, counter-signals and false-positive controls. |
| AIMI-R07 historical analogues/event study | `server/spikeCasebook.ts`; `server/patternMemoryShadow.ts`; `server/strategyAblation.ts` | PARTIAL — analog lookup and PIT shadow walk-forward calculations exist | Verify horizons, benchmarks/excess returns, MFE/MAE, matured-window rules, missing-session handling, sample bias and exact current-main status of closed-unmerged PR #30 before reuse. |
| AIMI-R08 probability/scenario forecasts | `server/patternMemoryShadow.ts`; `server/brainDepartments.ts`; `server/aiAdvisorAgent.ts` | GAP — no immutable calibrated forecast ledger or probability calibration service evidenced | Design deterministic forecast engine, mutually exclusive scenario semantics, sample/OOD gates, calibration, versioning, proper scoring, horizon maturity and invalidation. LLM must not invent numbers. |
| AIMI-R09 pattern/strategy research | `server/brainDepartments.ts`; `server/strategyAblation.ts`; `server/catalystShadowEvaluator.ts`; `server/patternMemoryShadow.ts` | PARTIAL — shadow strategies and historical evaluation exist | Audit PIT safety, costs, sample quality, regime stability, forward paper validation and strict no-auto-promotion/no-Scanner-write isolation. |
| AIMI-R10 Morning Intelligence Report | `.github/workflows/brain-watch.yml`; `scripts/run-brain-watch.mjs`; Brain coordinator and Telegram digest | PARTIAL — pre-market scheduled invocation exists; report contents/freshness not certified | Inspect actual generated report, all inputs, overnight global/geopolitical coverage, material-change diffing, stale-feed warnings, delivery status and missed-run semantics. |
| AIMI-R11 proactive alerts/conversation | `server.ts` Advisor/Brain routes and EOD dispatch; Radar logbook alert dispatch; Telegram digest | PARTIAL — user-requested chat and some scheduled alerts exist | Build event-triggered alert lifecycle, dedupe/cooldown, thesis-change/invalidation alerts, source-backed payload, delivery receipt/retry and follow-up case continuity. |
| AIMI-R12 memory/learning/accountability | `server/agentMemoryStore.ts`; `server/patternMemoryShadow.ts`; persisted Brain snapshots | PARTIAL — episodic memory and append-only shadow pattern outcomes exist | Add immutable forecast records/snapshots, matured outcome evaluator, calibration metrics, false-alarm tracking, model versioning and no-history-rewrite controls. |
| AIMI-R13 human decision-support | `server/aiAdvisorAgent.ts`; `server.ts` Advisor/Brain endpoints; existing Brain/Advisor UI surfaces | PARTIAL — chat and department brief are available | Trace frontend user journey and all endpoint contracts; design unified AI Intelligence Desk while retaining human-only decisions and no order/portfolio mutation. |

## 2. Confirmed architecture findings

| Finding ID | Severity | Evidence / affected files | Root cause and impact | Required fix / regression proof |
|---|---|---|---|---|
| AIMI-F001 | BLOCKER | `.github/workflows/brain-watch.yml`; `scripts/run-brain-watch.mjs` | The so-called 24x7 workflow runs at scheduled intervals (pre-market, EOD and every six hours), not as an always-on market/event worker. Between runs it cannot guarantee timely trigger detection. | Deploy a persistent worker + durable scheduler/queue on a verified runtime; test app-closed operation, restart recovery, missed-run detection, heartbeats and weekend operation. |
| AIMI-F002 | BLOCKER | `server/brainCoordinator.ts`; `server.ts` EOD dispatch and `/api/brain/*` routes | Brain execution is coordinator/request/EOD driven; a per-store file lock prevents in-process duplicate runs but is not a durable cross-process event queue or worker lease. | Add durable event ingestion, idempotency keys, leases, retry/backoff, dead-letter handling and cross-process coordination; test crash/replay/concurrent workers. |
| AIMI-F003 | HIGH | `server/aiAdvisorAgent.ts`; `server/brainCoordinator.ts`; `server/nsePipeline.ts` call sites | Scanner evidence is gathered through several feature-specific loaders; a single typed, versioned, read-only agent data contract with per-field provenance/freshness is not evidenced. | Build a typed adapter over existing validated data; contract tests for session/as-of, source, PIT, freshness, unavailable reason and proof that no Scanner mutation occurs. |
| AIMI-F004 | HIGH | `server/spikeCasebook.ts`; `server/stockBehaviorLedger.ts`; `server/aiAdvisorAgent.ts` | Spike cases and analogues exist, but inspected call paths do not establish a complete event-correlation/cause-attribution workflow with time ordering, counter-evidence and an explicit unknown outcome. | Add replayable investigation pipeline and fixtures for confirmed cause, plausible contributor, correlation-only and cause-not-established cases. |
| AIMI-F005 | HIGH | `server/openMacroNewsEngine.ts`; `server/geminiResearch.ts`; sector feeds | Macro/news context exists, but a deterministic, source-backed geopolitical-to-company exposure/transmission graph was not evidenced in inspected files. | Complete repo-wide search; if absent, add verified exposure entities/links and direct/indirect impact tests, including mixed/negative effects and valuation/priced-in counter-evidence. |
| AIMI-F006 | BLOCKER | `server/patternMemoryShadow.ts`; `server/agentMemoryStore.ts` | Current memory reports cohort outcomes and win/return summaries; it does not persist each forecast's original probability distribution and evaluate its calibration. | Add immutable forecast ledger and maturity/evaluation pipeline; test probability integrity, Brier/proper scoring, missing horizons, corrections and immutable history. |
| AIMI-F007 | HIGH | `server/agentMemoryStore.ts`; `server/patternMemoryShadow.ts`; Brain snapshots | Episodic memory, shadow pattern memory and Brain snapshots are separate stores, with no unified traceable case/forecast lifecycle evidenced. | Define linked case IDs, forecast IDs and evidence snapshot versions; test traceability from trigger to alert to forecast to matured outcome. |
| AIMI-F008 | HIGH | `server.ts` Advisor/Brain routes; EOD dispatch; `server/telegramAlerts.ts` call sites | Current chat is request-driven and existing digest/alerts are scheduled or workflow-specific; material event triggers are not shown to initiate a complete investigation/alert lifecycle. | Event-triggered alert rules with dedupe, delivery receipts/retries, invalidation alerts and audit logs; test no alert loss or duplicate spam. |
| AIMI-F009 | HIGH / OPEN | External provider calls in `server/openMacroNewsEngine.ts`, `server/services/marketAnnouncementFeed.ts`, `server/stockNewsFetcher.ts`, `server/catalystFetcher.ts`, `server/services/liveSectorFeedService.ts` | Existing public endpoints/RSS/Yahoo/NSE/BSE fetches do not by themselves prove continuous availability, redistribution rights, intraday latency or production service-level guarantees. | Audit provider terms, quotas, rate limits, fallback and credentials; obtain user-approved runtime/data-provider choices before implementation. |
| AIMI-F010 | MEDIUM / OPEN | Blueprint references closed-unmerged PR #30; current inspected main files | Historical Event Study functions from PR #30 were not established in the inspected current-main components. Reuse cannot be assumed. | Compare PR #30 diff with current main; selectively port only audited, compatible functions and add PIT/benchmark/forward-window regression tests. |
| AIMI-F011 | HIGH | `scripts/run-brain-watch.mjs`; Brain coordinator; Telegram paths | A scheduled pre-market invocation is present, but the inspected source does not certify that the produced output contains all overnight/global/geopolitical sections or that successful delivery is independently acknowledged. | Snapshot tests for the full morning report, material-change logic, freshness warnings, skipped-run truthfulness and delivery receipt. |

## 3. Existing boundaries preserved

- No Scanner eligibility, selection, T1/T2/T3, Delivery A/B, scoring, Entry/SL/Target/R:R or portfolio rule changes.
- No separate Results Engine; reuse the existing Upcoming Results list.
- No auto-order, auto-entry, auto-exit or portfolio mutation.
- Fundamental / Quarterly P&L Module 26 remains deferred.
- AI research remains read-only and shadow-only until separately validated and approved.
- No deployment/publish approval is implied by this audit document.

## 4. Audit completion checklist — still open

- [ ] Complete repository-wide route, frontend, data-provider, persistence and call-site inventory for all 13 requirements.
- [ ] Reconcile all prior AI Brain audit IDs against current `main`, including AB-002/003/005/006/008/010/011/012/013/014/016/022/026/028/030/033/045/120/130/144–168 and any later additions.
- [ ] Inspect exact tests and CI evidence for every reused module; distinguish merged/verified fixes from pending candidates.
- [ ] Compare closed-unmerged PR #30 with current main.
- [ ] Verify hosting/runtime, provider entitlements, alert delivery, secrets and operational ownership.
- [ ] Produce final requirement-to-file/test matrix and consolidated defect register; no implementation begins until Phase 0 gate is reviewed.


## 5. Legacy AI Brain finding reconciliation — current-main pass 2 (2026-12-28)

This section supersedes older interim labels such as "FIX CANDIDATE" only where current-main code and test evidence below were inspected. Historical entries in `AUDIT_PROGRESS.md` are retained as history; they are not all current statuses.

| Legacy ID | Current-main observation | Reconciled status |
|---|---|---|
| AB-002 | `server/brainCoordinator.ts` still uses `(!d.date || d.date <= sessionDate)` in the `hasBulk` predicate at the Observation DNA input boundary. Missing-date rows can still suppress the unverified-spike veto. | OPEN — confirmed current-main defect |
| AB-003 | Same call-site passes `isNifty500: membership.displayLabel === '[N500-CASH]'`; canonical `universeTag` and PIT-valid membership are not passed to Observation DNA. | OPEN — confirmed current-main defect |
| AB-005 | `server/brainObservationDNA.ts` `resolveAvwapState()` still maps missing raw AVWAP state from `aboveEma44` to ABOVE/BROKEN_BELOW. | OPEN — confirmed current-main defect |
| AB-006 | `computeMedianTurnoverCrFromRecent20Bars()` requires 20 bars and rejects missing turnover/volume/close; source implementation is now fail-closed. | IMPLEMENTED IN MAIN; retain as closed only with exact-head test evidence from the merged remediation baseline |
| AB-008 | Sector Watch separates verified NSE/BSE filing count from unverified RSS/news risk count; provenance count is computed over full PIT-filtered set before UI cap. | IMPLEMENTED IN MAIN; post-merge Full CI passed |
| AB-010 | Coordinator forwards validated macro cache timestamp as `fiiDiiFetchedAtUtc`; Institutional Desk validates and persists it. | IMPLEMENTED IN MAIN; post-merge Full CI passed |
| AB-011/012/013 | Institutional Desk signed deal value requires VERIFIED status, NSE/BSE exchange and valid date; current tests cover undated/unverified/unknown exchange. | IMPLEMENTED IN MAIN; post-merge Full CI passed |
| AB-014 | Ledger records a trigger-date EMA44 calculation fix and dedicated PIT fixture. Exact current-main helper/call-site and regression test still require a focused re-read before final closure. | VERIFICATION OPEN |
| AB-016 | Ledger records full 40-session denominator enforcement. Exact current-main helper and regression fixture still require a focused re-read before final closure. | VERIFICATION OPEN |
| AB-022 | PR #198 changed Brain UI and data presentation; the exact current-main render path for lastUpdatedUtc and Telegram sent/not-sent state has not yet been fully re-audited. | VERIFICATION OPEN |
| AB-026 | Current `runSilentBrainCoordinator()` wraps the unlocked coordinator in `withFileLock()`; `brainCoordinator.test.ts` has a concurrent same-session request test asserting one load and one Telegram send. This is an in-process same-store lock only. | FIXED for same-process/same-store concurrency; cross-process coordination remains a separate architecture requirement |
| AB-028 | Related Observation DNA evidence tests were not fully re-audited for AVWAP-vs-EMA44 separation and PIT-unverified membership. | VERIFICATION OPEN; AB-003/005 still OPEN |
| AB-030 | Workflow source has a direct CLI and a false-success guard (`isBrainWatchSuccessful`); source alone does not prove a successful real scheduled/manual execution or continuous uptime. | RUNTIME VERIFICATION OPEN; not a continuous-agent proof |
| AB-033 | Brain Memory Badge now labels verified exchange filing, RSS news risk, and unknown/unverified announcement risk distinctly; current tests cover the three cases. | IMPLEMENTED IN MAIN; post-merge Full CI passed |
| AB-045 | On refresh rejection, Coordinator retains cached sector/announcement snapshots and only writes console warnings; the downstream Sector Watch snapshot has feedSource/feedAsOf but no explicit refresh-failed/stale flag. | OPEN — stale-cache state is not explicit |
| AB-120 | `defaultLoadBrainInputs()` still derives `sessionDate = ctx.latestDate || swingRadar.refDateIso || ''`; fallback can conceal missing validated pipeline latestDate. | OPEN — confirmed current-main fallback |
| AB-130 | Sector Watch stores `announcementAsOfDate` only for PIT filtering; `rollingHistory` entries are keyed/stamped with EOD `sessionDate`, without separately persisting the announcement observation date. | OPEN — confirmed current-main history provenance gap |
| AB-144/145/146/151/152/154/155 | PR #198 changed Brain Brief cache and nested desk/report validators. Post-merge Full CI passed on merge commit; still retain runtime malformed-cache tests as the regression baseline. | IMPLEMENTED IN MAIN; post-merge Full CI passed, subject to real runtime data verification |
| AB-147/148/149/150 | `server/agentMemoryStore.ts` still spreads parsed JSON over defaults and only validates collection containers. Nested setup/sector/regime/news items and top-level scalar fields are not fully schema-validated. | OPEN — confirmed current-main persisted episodic-memory defect family |
| AB-157/158 | PR #198 introduced risk-only refresh and session-scoped Telegram sent state; tests exist. Cross-process schedule-vs-app locking is not solved by AB-026's file lock guarantee. | IMPLEMENTED IN MAIN for intended scope; runtime/provider verification remains open |
| AB-159/160/161 | PR #198 includes loading/manual-sync guards, explicit date normalization and one-sided RVOL/delivery missing-evidence coverage. | IMPLEMENTED IN MAIN; post-merge Full CI passed |
| AB-162/165/166/167/168 | PR #198 includes response validation, complete forward-session MAE requirements, CLI false-success prevention, no assumed stop-loss execution fill, and date-validated recent SL-event selection. | IMPLEMENTED IN MAIN; post-merge Full CI passed |

### Additional confirmed finding from this reconciliation

| Finding ID | Severity | Affected files/call-sites | Root cause and impact | Required fix / regression proof |
|---|---|---|---|---|
| AIMI-F012 | HIGH | `server/agentMemoryStore.ts` `loadAgentMemory()`, consumed by `server/aiAdvisorAgent.ts` Advisor context builder | Parsed persisted episodic memory is spread over defaults and only top-level container shapes are partially checked. Malformed nested records or non-primitive scalar values can enter Advisor context, distort lessons/statistics, or break downstream rendering/formatting. | Validate schemaVersion, timestamps, date fields, finite counters/percentages, setupStats, sectorPerformance, regimeHistory, newsRedFlags, keyLessons and recentFailurePatterns member-by-member; fail safely to validated defaults/quarantine malformed sections. Regression tests must cover object/array in scalar fields, malformed nested records, invalid dates/numbers, valid zero/null values and safe Advisor response. |

### Historical Event Study PR #30 reconciliation

- PR #30 ("Add historical event study calculation foundation") is closed and unmerged.
- Its changed files were `server/effectiveEventSession.ts`, `server/effectiveEventSession.test.ts`, `server/historicalEventStudy.ts`, and `server/historicalEventStudy.test.ts`.
- All four files return NOT_FOUND on current `main`; the implementation must not be assumed present or reused without review.
- Porting the event-study foundation is a future implementation candidate only after a complete PR diff review, PIT/session-mapping audit, benchmark/sector excess-return validation, pending-window rules, source provenance and duplicate-event tests.

### Reconciled verification boundary

- PR #198 is merged to `main` at `c92f694f72dba186616b4c68ea8e045e182eca62`; post-merge Full CI run 1857 passed: Typecheck, Lint, Unit/Regression (1,052 passed, 0 failed, 1 skipped), Production Build, Server Runner and Module 12 Frozen Replay.
- This CI result does not close current-main defects AB-002, AB-003, AB-005, AB-045, AB-120, AB-130 or AIMI-F012.
- It also does not certify scheduled Brain Watch runtime, cross-process coordination, 24/7 hosting, data-provider entitlements, Telegram delivery, Google AI Studio sync or mobile runtime.


### Pass 3 — focused verification updates

- **AB-014:** Current `server/brainDepartments.ts` calculates EMA44 from PIT history ending at the trigger session (`entryTriggerDate` or the documented detect-close fallback), and `brainCoordinator.test.ts` contains a fixture proving trigger-date EMA44 is used instead of stale row/latest EMA44. Status: IMPLEMENTED IN MAIN; post-merge Full CI passed.
- **AB-016:** Current `server/pitAuditHelpers.ts` requires at least 40 eligible PIT bars before computing the 10D/40D ratio. `brainCoordinator.test.ts` includes 30-session rejection, full-window calculation, strict cutoff and future-spike exclusion coverage. Status: IMPLEMENTED IN MAIN; post-merge Full CI passed.
- **AB-022:** Current `src/components/BrainDepartmentsPanel.tsx` displays Brain/department `lastUpdatedUtc` and current-session Telegram SENT/NOT SENT plus the sent session date. Status: IMPLEMENTED IN MAIN; post-merge Full CI passed.
- **AB-028:** Existing Observation DNA tests cover explicitly unavailable AVWAP and unavailable NIFTY 500 flag, but do not prove that EMA44 cannot be used as AVWAP or that PIT-unverified NIFTY 500 membership is rejected at the coordinator boundary. Status: VERIFICATION OPEN; linked AB-003/AB-005 remain OPEN.
- **AB-144/145/146/151/152/154/155:** Strict validators are present in current `server/brainCoordinator.ts` for cached anomaly/shortlist/desk/report/sector sidecar shapes; PR #198 included malformed-cache regression coverage and post-merge Full CI passed. Status: IMPLEMENTED IN MAIN; keep runtime corruption/backup tests in the permanent suite.
- **AB-147/148/149/150:** Still OPEN: current `server/agentMemoryStore.ts` does not apply equivalent complete schema validation to nested persisted episodic-memory objects or scalar fields. This is separate from Pattern Memory's stricter validator.


### Pass 4 — frontend/API security and operating-boundary audit (2026-12-28)

#### Confirmed finding

| Finding ID | Severity | Affected files/call-sites | Root cause and impact | Required fix / regression proof |
|---|---|---|---|---|
| AIMI-F013 | HIGH | `server.ts` `GET /api/advisor/memory`; `src/components/AiAdvisorPanel.tsx` `fetchMemory()` | The episodic-memory endpoint returns the full persisted Advisor memory (setup/sector performance, news red flags, key lessons and failure patterns) plus Gemini-key availability without applying `adminAuth.requireAdminAuth`. The neighboring `POST /api/advisor/chat` is protected, and the client already uses `authFetch` for chat but plain `fetch` for memory. No global API authentication middleware protects this GET route. This exposes private strategy/performance context to unauthenticated callers and creates an inconsistent auth boundary. | Apply the same admin-auth guard to `GET /api/advisor/memory`; switch client memory fetch to `authFetch`; add unauthenticated 401/403 and authenticated success tests, plus UI memory-load test for expired/login-required auth. Do not expose secret values; keep only the intended configured/not-configured indicator behind auth. |

#### Confirmed frontend/API contract observations

- Advisor chat is a request/response endpoint, not an autonomous monitor: the UI submits one prompt, at most the latest eight chat turns, optional web grounding and selected symbol; it then renders one answer. This supports interactive research but does not implement continuous event discovery or background case lifecycle.
- The Advisor memory panel fetches episodic memory once on mount and refreshes after a chat response. There is no live subscription/push channel or independent memory-refresh cadence evidenced in this panel.
- Brain Brief has cached-read and explicit admin-authenticated `POST /api/brain/run` paths. This confirms user-triggered execution plus scheduled workflow; it does not establish a persistent worker.
- The scheduled workflow persists JSON state by committing files to the repository's default branch. This is durable versioned snapshot persistence, but not a transactional queue/lease/acknowledgement store or cross-process job coordinator.
- The existing Telegram alert state uses a local JSON file and in-process maps/sets. Atomic file writes protect file replacement, but the in-flight dedupe sets are process-local; they do not by themselves guarantee distributed exactly-once delivery across separate app and Actions processes.

#### Audit boundary / not yet certified

- Provider entitlement/licensing, rate limits, service-level availability, real-world feed latency, Telegram delivery receipts, Google AI Studio runtime persistence, and always-on worker hosting cannot be proven from source code alone. These remain operational verification gates, not assumed capabilities.
- This pass is source inspection only. No production code, tests, scanner rules, trading formulas, or runtime configuration changed.


### Pass 5 — provider/data freshness and persistence boundary inventory (2026-12-28)

#### Confirmed architecture evidence

- Stock news fetcher aggregates several independent sources with `Promise.allSettled`, per-source status and a coverage-complete/retry-after cache contract. An all-provider outage is deliberately not cached as a long empty success; partial success receives a shorter cache. This is a useful resilience control and must be preserved during future fixes.
- Market Announcement Feed records NSE/BSE/RSS source status, uses short degraded-cache TTL, retries selected BSE HTTP statuses, applies PIT publication-date filtering, and preserves previously verified exchange filings when an upstream source is down. Its existing source provenance and preservation behavior are acceptance constraints, not defects to remove.
- Macro/sector services use bounded upstream timeouts and cached snapshots; quote/history services expose fetched timestamps and stale reasons. These establish partial freshness observability, but do not alone establish end-to-end maximum-age enforcement for every AI-consumed field.
- Some NSE/BSE API client download/cookie directories are rooted in the OS temporary directory (`os.tmpdir()/nse-bse-api-cache`). These are runtime scratch artifacts, not durable user data. Durable research snapshots are separately written under repository `data/research` using atomic file replacement and backup support.
- `filePersistence.ts` implements same-directory temporary writes and rename-based atomic replacement; tests cover backup recovery and concurrent same-process writes. This does not provide a multi-host transactional store, distributed lease, or cross-process queue semantics.
- Provider source URLs are visible in code, but repository source does not establish contractual licensing/redistribution rights, quotas, SLA, or production entitlement. These must remain explicit operational due-diligence gates; do not infer permission from public accessibility.

#### Audit conclusions / no additional defect promoted in this pass

- Existing provider resilience controls are material. Consolidated implementation must retain partial-source coverage, explicit failed-source metadata, retry cooldowns, PIT guards, stale-source labeling, and preserved verified filings. No fix may silence legitimate news or shrink source coverage as a shortcut.
- No new independently confirmed defect was promoted solely from this inventory. Remaining issues are verification/architecture gaps already tracked (AIMI-F001/F002/F009/F011 and AB-045), not artificially split into extra IDs.
- Required Phase 0 operational evidence before any 24/7 capability claim: documented provider terms and quotas; measured per-provider latency/error/coverage over representative sessions; maximum-age policy for each consumed field; proof of durable shared state and worker lease/recovery; actual alert receipt evidence; and restart/missed-run recovery tests.

#### Next audit closure checks

1. Inspect complete test coverage and route-level testability for AIMI-F013 (Advisor memory auth) and reconcile its regression test location.
2. Reconcile every open finding with exact current-main line/call-site and acceptance test before drafting one consolidated implementation plan.
3. Keep runtime/provider claims marked NOT VERIFIED until external evidence is supplied; repository code inspection cannot certify them.

This pass changed documentation only. No application source, tests, Scanner rules, trading formulas, runtime configuration, or deployment state changed.
