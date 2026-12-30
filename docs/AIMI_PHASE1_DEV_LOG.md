# AIMI Phase 1 Development Log — PR #203

Date: 2026-12-28
Branch: feat/aimi-phase1-scanner-adapter
PR: https://github.com/digitalmf78-pixel/Stock-under-observation-/pull/203

## Scope delivered in this slice
- Typed, versioned, read-only projection of validated existing NSE Scanner rows.
- Schema-validated event persistence with source-event deduplication and source timestamp provenance.
- Queue lifecycle primitives: worker leases, owner-only acknowledgement/failure, retry backoff, expired-lease recovery.
- Normalization adapters for stock news, exchange announcements, and macro/geopolitical news.
- No Scanner eligibility, ranking, thresholds, trading formulas, or portfolio behavior changed.

## Confirmed CI defect and correction
Prior exact tested head: 5dbe89bbc9d86fa68ba5a7b08f39f3ecefa8e426.
- Typecheck: PASS
- Lint: PASS
- Module 12 frozen replay: PASS
- EMA21/RSI14 focused audit: PASS
- Unit/regression: FAIL — 1,057 passed, 18 failed, 1 skipped.

Root cause: three new production files contained double-escaped digit patterns in regular-expression literals, so valid ISO dates/timestamps were rejected. This cascaded into event-store, ingestion, and Scanner adapter tests. Corrected the regex literals in:
- server/agentEventStore.ts
- server/agentEventIngestion.ts
- server/agentScannerAdapter.ts

Correction commits:
- 69d5dce6e5b971c8193a8792ddd0e357aecba6c9
- b74ba065c25765e820a4c502dca2e8a3e77eb6b8
- 1947a730a750ae54619f615a093dae41b8c03840

New exact-head CI run 1879 (head 1947a730a750ae54619f615a093dae41b8c03840) was queued at the time of this log. Do not merge until its required checks complete successfully and touched-code review is complete.

## Remaining boundaries
- Feed adapters are not yet connected to a scheduler/poller.
- Filesystem queue/lease primitives are not a distributed shared queue; host filesystem persistence and cross-process/host guarantees are not yet proven.
- Worker orchestration, heartbeat, restart/missed-run recovery proof, and always-on hosting remain open.
- No 24/7 monitoring claim, AI Studio sync, or publish.

## Targeted code-review finding
- AIMI-DEV-005: macro event identity originally hashed only provider, URL, and publication timestamp. When a feed item had no usable URL, two distinct headlines from the same provider at the same timestamp collided and one event was suppressed by store deduplication. Identity now falls back to a normalized headline when URL is unavailable; a regression test verifies two distinct same-time, URL-less stories are both retained.

## Phase 1 — feed polling scheduler (development in progress)
- Added `server/agentFeedPoller.ts` with bounded stock-news polling, round-robin Scanner symbol coverage, persistent cursor/heartbeat state, and independent market-announcement, macro/geopolitical, and stock-news ingestion.
- Default poll cycle interval: 10 minutes; stock-news batch: 10 symbols; per-cycle stock-news concurrency: 2. Bounds are configurable and validated. This does not change Scanner eligibility or ranking.
- Uses existing feed fetchers and their existing caches; no new provider or paid API was introduced.
- Added an admin-protected `GET /api/agent/feed-status` operational status endpoint.
- Server lifecycle starts the scheduler after startup catch-up and stops its timer on SIGTERM/SIGINT. Set `AIMI_FEED_SCHEDULER_ENABLED=false` to disable; `AIMI_FEED_POLL_INTERVAL_MS` can override the interval within 1 minute–1 hour.
- Cursor/heartbeat persisted in `data/research/agent_feed_poll_state.json`; event records continue in `data/research/agent_event_store.json`.
- Regression coverage added for round-robin coverage, restart cursor persistence, partial feed failures, corrupt cursor refusal, and continuing other feeds after one ingestion failure.

### Operational boundaries — do not overstate
- This scheduler runs inside the Node server process. It only polls while that process is alive and the host keeps it running; it is not proof of 24/7 uptime or an always-on cloud worker.
- The filesystem queue and poll cursor are durable only when the deployment host provides persistent storage. Existing `withFileLock` is process-local, not a distributed lease.
- This slice ingests events into the queue; it does not yet perform full event correlation, causal investigation, forecast generation, alert delivery, or queue-consumer AI reasoning. Those remain separate implementation work.
- Post-merge CI for PR #203: Full `verify` PASS; Module 12 Frozen Replay was still running at the time of this log update.

- AIMI-DEV-006 (poller review): the existing stock-news fetcher treats a complete same-day cache as current, so scheduled calls without `forceRefresh` would repeatedly ingest the same snapshot and miss intraday updates. The scheduler now explicitly requests a refresh for its bounded rotating batch; provider concurrency remains capped at 2 and batch size at 10 per cycle. Regression test asserts the force-refresh flag.

- AIMI-DEV-007 (poller status review): an empty/unavailable validated Scanner snapshot was being persisted as PARTIAL. The state schema now preserves UNAVAILABLE distinctly, with regression coverage.

- AIMI-DEV-008 (CI fixture correction): first CI typecheck caught a test fixture using unsupported `CLOSED` for `MarketSessionWindow`; corrected it to the existing `POST_MARKET` enum. No production behavior change.

- AIMI-DEV-009 (status telemetry review): the poller status endpoint initially exposed a fixed 10-minute interval even when the runtime scheduler interval was overridden by configuration. Removed the inferred interval field; status now reports only persisted facts rather than an assumed setting.

- Added scheduler lifecycle regression tests: immediate first cycle, duplicate-tick guard behavior through `runNow`, clean stop, and interval-bound validation.


## Phase 1 — durable event consumer and evidence casebook (merged in PR #206)

Branch: `feat/aimi-phase1-event-consumer`

- Added `server/agentEventCasebook.ts`: schema-validated, atomically persisted evidence cases in `data/research/agent_event_casebook.json`.
- Each incoming event creates deterministic symbol/sector/global evidence-case records. Events sharing the same scope are linked only when their event timestamps are within a direct seven-day window. Each case retains its own anchor event, preventing transitive correlation chains from silently widening the time window.
- Evidence references retain event ID, type, source, publication time, observation time, source URL, and a bounded headline. The complete original payload remains in the Event Store.
- Case assessment is explicitly `EVIDENCE_LINKED`; causal status remains `NOT_ESTABLISHED`. This stage does not claim that a news item caused a price move and does not manufacture confidence or forecasts.
- Added `server/agentEventConsumer.ts`: claims bounded queue batches, persists evidence links before acknowledgement, and uses idempotent case upserts so lease-expiry replay is safe. Failed writes use bounded exponential retry; final attempts transition through the existing queue failure lifecycle.
- Added an in-process consumer scheduler (default 15-second tick, bounded 1-second–5-minute configuration) and admin-protected `GET /api/agent/consumer-status`. Server shutdown stops both feed and consumer timers.
- Environment controls: `AIMI_EVENT_CONSUMER_ENABLED=false` disables the consumer; `AIMI_EVENT_CONSUMER_INTERVAL_MS` overrides its tick interval.
- No Scanner rules, trading formulas, portfolio state, or existing Deep View behavior are changed.

### Targeted implementation review corrections
- Case correlation initially risked transitive links through an already-linked case. Corrected it to compare each case's anchor event directly with the incoming event and retain a case-local seven-day evidence window. Added a three-event bridge regression test.
- Casebook persisted-evidence validation now checks event types against the existing event-type enum.
- AIMI-DEV-010: targeted source review caught double-escaped digit/dot/whitespace regexes in the new casebook validator and headline normalizer. Corrected them before merge; exact-head CI must confirm the regression tests.
- Consumer writes the durable casebook before acknowledging the queue item. If acknowledgement loses an expired lease, the event remains recoverable and replay is idempotent.

### Operational boundaries
- This consumer is still in the same Node process as the feed scheduler. It does not prove 24/7 uptime or cross-host queue safety.
- Filesystem casebook/event persistence still depends on the deployment host retaining its filesystem. Existing locks are process-local.
- The current casebook correlates source evidence by symbol/sector/time; it is not yet a price/news causal attribution engine. Confirmed cause, plausible contributor, counter-evidence, and unknown-cause investigation require subsequent price-context and evidence-analysis work.
- Do not sync to AI Studio or publish until the user validates the completed development and runtime hosting design.


### PR #206 merge verification
- PR #206 merged into `main` as squash commit `6ccde231e0be3b2c132cf1eabce8fb6baf406bf8`.
- Exact-head Full CI, Module 12 Frozen Replay, focused EMA21/RSI14, and focused Dashboard Refresh checks all passed before merge.
- The `main` branch ref was verified to point to the merge commit.
- No AI Studio sync or publish was performed.
- Operational limitations remain: the feed poller and event consumer run inside the Node server process; 24/7 uptime and persistent-host storage are not proven.

## Phase 1 — event-aligned EOD price reaction context (development in progress)
Branch: `feat/aimi-phase1-price-reaction-context`

- Added `server/agentPriceContext.ts`, a deterministic read-only evaluator over existing NSE Pipeline `getHistoryForSymbol()` and `getLatestSessionRefIso()` data. It does not modify Scanner rows, ranking, eligibility, formulas, or portfolio state.
- Converts the source event UTC timestamp to IST and aligns it to the same-date EQ Bhavcopy bar, next available bar for a non-matching date, or next available bar when the event was published at/after 15:30 IST.
- Computes event-session close return, 1/3/5 available-EQ-bar close returns, and five-bar maximum favorable/adverse excursions only when the required bars exist.
- Applies a strict as-of session cutoff and records the exact price source/cutoff; excludes future bars, non-EQ bars, zero-volume bars, invalid OHLC bars, and non-traded rows. Duplicate EQ rows for a date fail closed as ambiguous rather than selecting one arbitrarily. Reuses the existing unverified corporate-action discontinuity quarantine over the baseline/reaction window so a split-sized gap is not misreported as an event reaction.
- Explicit statuses distinguish ready, partial, awaiting session, insufficient baseline, no valid EQ bars, ambiguous bars, invalid event time, and unavailable price source.
- All outputs explicitly state `causalStatus: NOT_ESTABLISHED` and `DAILY_CLOSE_ONLY_INTRADAY_CAUSALITY_UNRESOLVED`. This is price-reaction context, not cause attribution, forecast, or trade signal.
- Added `server/agentPriceContext.test.ts` for pre-open/in-session alignment, after-close alignment, non-trading calendar dates, PIT cutoff provenance, incomplete horizons, invalid/duplicate bars, unverified split-sized discontinuities, insufficient baseline, and provider read-only integration.
- Next verification gate: exact-head typecheck, lint, unit/regression tests, production build, Module 12 Frozen Replay, and focused indicator/dashboard workflows. Do not merge until all exact-head checks pass and any review findings are resolved.
- This initial slice provides the reusable calculation/provider layer. Durable periodic refresh of pending 1/3/5-session windows and attachment to evidence-case UI are not claimed complete yet.
- No AI Studio sync or publish.


## Phase 1 — price-context refresh and Event Casebook attachment (PR #208, checks pending)

Branch: `feat/aimi-phase1-price-context-refresh`
PR: https://github.com/digitalmf78-pixel/Stock-under-observation-/pull/208

- PR #207 was merged to `main` as `f42b34e68499e3074b2772962591643645afdf45`. Its exact-head Full CI and Module 12 Frozen Replay both passed before merge. The main branch ref was verified at the merge commit. A post-merge push CI run was queued separately and must be checked before treating post-merge verification as complete.
- PR #208 attaches validated price context to the matching SYMBOL case evidence item. Sector/global cases are deliberately excluded because they do not identify one stock price series.
- Casebook evidence validation accepts only structurally valid price-context records. Attachments must match the case symbol, evidence event ID, and original event timestamp; an older or missing as-of date cannot overwrite a newer stored context.
- Casebook pagination preserves the existing newest-first default. The refresher explicitly requests oldest-first pages so it can walk the append-only casebook without losing older records when new cases arrive.
- The refresher processes a bounded batch (default 20 evidence items), checkpoints its page/evidence cursor after each item, and replays safely because attachment is idempotent. State is persisted in `data/research/agent_price_context_refresh_state.json`.
- Server lifecycle starts/stops the refresher with the existing feed poller and event consumer. Admin-protected status endpoint: `GET /api/agent/price-context-status`.
- Default interval: 5 minutes; controls: `AIMI_PRICE_CONTEXT_REFRESH_ENABLED=false`, `AIMI_PRICE_CONTEXT_REFRESH_INTERVAL_MS`.
- Added tests for casebook attachment/idempotency, pagination, and bounded cursor recovery across refresher recreation.
- Targeted source review caught and corrected double-escaped regex literals in the new price-context schema validator and refresh-state validator. Checkpoint telemetry was also corrected to keep an in-progress cycle marked RUNNING until its final checkpoint.
- A further review correction preserves legacy casebook list ordering and rejects context whose source timestamp does not match the evidence timestamp.

### PR #208 verification gate
- PR #208 is open. Do not merge until exact-head Typecheck, Lint, Unit/Regression, Production Build, Module 12 Frozen Replay, focused EMA21/RSI14, and Dashboard Refresh checks pass; resolve all review findings first.
- CI was queued for earlier intermediate heads while subsequent source-review corrections were committed. The final exact head is `43ebff4b45b6c33f753efdd80dd0bacd06171b52`; only checks for this exact SHA count toward the merge gate.
- No AI Studio sync or publish.

### Operational boundaries
- The refresher is bounded and cursor-resumable across process restarts only if the deployment filesystem persists. It remains an in-process scheduler and is not evidence of 24/7 uptime or a cross-host distributed worker.
- Price context remains daily-close temporal association. `causalStatus: NOT_ESTABLISHED` is retained; cause attribution, counter-evidence, confounder analysis, and unknown-cause assessment are subsequent work.


## Phase 1 — conservative Event Cause Attribution evaluator (development in progress)

Branch: `feat/aimi-phase1-event-cause-attribution`

- Added `server/agentEventCauseAttribution.ts` as a deterministic, fail-closed evaluator over a symbol-scoped primary event, related source evidence, validated existing EOD price context, and explicitly supplied confounder observations.
- Assessment states are `PLAUSIBLE_CONTRIBUTOR`, `CORRELATED_ONLY`, and `UNKNOWN_CAUSE`. The evaluator never emits a confirmed-cause result; every result preserves `causalStatus: NOT_ESTABLISHED`.
- Plausible contribution requires a validated event-to-price provenance match, usable EOD reaction, directionally aligned explicit event-impact classification, a verified primary source, pre-session/after-close temporal alignment, and no supplied material confounder or data-quality warning.
- Same-session events after the pre-open cutoff remain `CORRELATED_ONLY` because daily EOD bars cannot order intraday event and price movement. A `NEXT_AVAILABLE_SESSION` mapping is not assumed to mean a market holiday or pre-session event when the missing-date cause is unknown. Conflicting related evidence is retained as counter-evidence and blocks a plausible-contributor label. Market, sector, corporate-action, and competing-news observations remain explicit confounders.
- Input validation checks event type/source/timestamps, the complete price-context schema, exact event ID/symbol/timestamp linkage, and event-local date/time consistency. Related evidence is restricted to the seven-day event window.
- Added `server/agentEventCauseAttribution.test.ts` for pre-session alignment, intraday ambiguity, after-close alignment, unverified source, counter-directional move, unknown/mixed impact, confounders, independent corroboration, conflicting evidence, unavailable price data, provenance mismatch, non-symbol scopes, and data-quality warnings.
- This is the deterministic evaluator foundation only. It does not yet populate event-impact direction or verification metadata from providers, gather benchmark/sector/corporate-action controls automatically, persist assessments into Casebook, or expose the assessment in the app UI. Those integration tasks remain open and must not be represented as complete.
- It does not change Scanner rules, trading formulas, portfolio state, or existing Deep View behavior. No AI Studio sync or publish.
- Verification gate: exact-head typecheck, lint, unit/regression tests, production build, Module 12 Frozen Replay, and focused workflows. Do not merge before all required checks pass and touched-code review is clean.


## Phase 1 — evidence provenance and first-pass confounder wiring (development in progress)

Branch: `feat/aimi-phase1-evidence-provenance-controls`

- Stock-news evidence is promoted to `OFFICIAL_PRIMARY` only when its explicit `OFFICIAL_FILING` status is present and its safe URL resolves over HTTPS to an NSE or BSE exchange domain. A spoofed lookalike host, secondary-media story, missing URL, or non-HTTPS link remains `UNVERIFIED`.
- Market-announcement evidence is promoted to `OFFICIAL_PRIMARY` only when the source is explicitly `NSE_FILING` or `BSE_FILING`, the source's `verified` flag is true, and the attachment host matches that exchange over HTTPS. RSS and bulk/block cache items remain unverified.
- Existing classifier sentiment is not treated as verified event-impact direction. Current ingestion writes `impactDirection: UNKNOWN` until a source-backed direction contract exists; this avoids manufacturing positive/negative evidence from headlines or rule-based sentiment.
- Casebook evidence now carries optional, schema-validated provenance, verification rationale, event category, stale flag, and unsafe/missing-URL flag. Existing v1 records remain readable; absent legacy metadata defaults to `UNVERIFIED` / `UNKNOWN`.
- Cause-assessment service now consumes the persisted source-verification field and supplies related corporate-action, stale/missing-source data-quality, and competing-news controls to the deterministic evaluator.
- Added regression coverage for official exchange-domain matching, spoofed lookalike URLs, secondary-media fail-closed behavior, macro sentiment not becoming impact direction, casebook provenance persistence, and related corporate-action confounders.
- Explicit remaining gap: benchmark/market and sector-index reaction controls are not yet available from this service and are not claimed integrated. The current slice also does not infer a positive/negative direction. The service now injects explicit MARKET_MOVE and SECTOR_MOVE unavailable controls, which hold every assessment at CORRELATED_ONLY until time-aligned benchmark evidence is integrated. Next work must add time-aligned Nifty/sector benchmark evidence and an explicit, auditable direction-classification contract before any event can be considered for `PLAUSIBLE_CONTRIBUTOR`.
- No Scanner eligibility/ranking, trading formulas, portfolio state, or existing Deep View behavior changed. No AI Studio sync or publish.


## Phase 1 — point-in-time event benchmark alignment foundation (in progress)

Branch: `feat/aimi-phase1-event-benchmark-context`

- Added `server/agentBenchmarkContext.ts`, a pure read-only alignment layer that compares an event-linked stock EOD return with a benchmark return over the exact same baseline and event sessions.
- Supports broad-market and sector benchmark series through one typed contract. Sector evidence requires an explicit verified mapping flag; an unmapped/uncertain sector returns `UNVERIFIED_SECTOR_MAPPING`.
- Fails closed for missing baseline/event bars, duplicate session rows (even identical duplicates), invalid closes/dates, non-ready stock price context, and future bars beyond the stock price-context as-of cutoff. It never substitutes a nearest session, live quote, or zero return.
- Reports benchmark return and stock excess return as descriptive control context only; interpretation is fixed to `BENCHMARK_CONTROL_ONLY_NOT_CAUSAL`.
- Added `server/agentBenchmarkContext.test.ts` covering exact-session alignment, missing sessions, duplicate bars, future-data exclusion, unverified sector mapping, verified sector mapping, invalid dates/status, and invalid closes.
- **Not yet integrated into `agentCauseAssessmentService` or a production historical-sector feed.** Existing NIFTY cache has persisted daily bars, but the existing sector feed currently fetches only live index snapshots (5-minute/1-day quote endpoint), not historical daily bars. Do not remove the unavailable benchmark controls or claim market/sector controls are production-wired until durable historical sector series ingestion and service integration are implemented and tested.
- No Scanner eligibility/ranking, trading formulas, portfolio state, or existing Deep View behavior changed. No AI Studio sync or publish.
- Verification gate: exact-head typecheck, lint, unit/regression tests, production build, Module 12 Frozen Replay, and focused workflows. Do not merge before all required checks pass and touched-code review is clean.


## Phase 1 — NIFTY 50 event benchmark wired into Cause Assessment (development in progress)

Branch: `feat/aimi-phase1-nifty-cause-context`

- Cause Assessment now reads one validated snapshot of the existing persisted NIFTY 50 daily benchmark cache per API request and aligns its bars to each stock event's exact baseline/event sessions using `buildAgentBenchmarkContext`.
- The read-only benchmark context is included with each assessment, including source, fetch timestamp, exact session closes, market return, stock excess return, and explicit status. It is descriptive context only; it does not infer event direction or causal impact.
- Missing cache or missing/ambiguous exact-session data remains an explicit MARKET_MOVE control and keeps the assessment at `CORRELATED_ONLY`. A READY NIFTY context removes only the unavailable-market control; the historical sector benchmark control remains unavailable and continues to block elevation.
- Added service tests for exact-session NIFTY integration, excess-return calculation, missing event bars, and continued sector-control gating.
- No historical sector feed is claimed complete. Existing sector live snapshots are not substituted for historical daily bars.
- No Scanner/trading rules, formulas, portfolio state, or Deep View behavior changed. No AI Studio sync or publish.


## Phase 1 — historical NSE sector benchmark integration (development in progress)

Branch: `feat/aimi-phase1-historical-sector-benchmarks`

- Added an exact-label AIMI sector-to-index registry (`NSE_SECTOR_MAP_V1`). It does not reuse the existing regex-based dashboard proxy mapping. Unmapped, broad, compound, or ambiguous labels fail closed instead of being assigned to a narrower index.
- The registry points only to named indices present in the official NSE Indices historical-data catalogue, including NIFTY IT, BANK, PRIVATE BANK, PSU BANK, CAPITAL GOODS, TELECOMMUNICATIONS, PHARMA, REALTY, and other explicit sector indices. Mapping version and official catalogue URL are carried into the benchmark assessment.
- Added `server/agentSectorBenchmarkStore.ts`. It uses the repository's existing `nse-bse-api` `NSEClient.indicesBhavcopy(date)` method to obtain the NSE daily all-indices archive. The archive is parsed as a daily source; 5-minute live quotes are never substituted.
- Parser requires index name/date/close columns, validates every row's date against the requested session, rejects HTML/unsupported/wrong-date payloads, normalizes known index-name aliases, and preserves duplicate index rows so exact-session alignment marks them ambiguous rather than selecting one.
- The persistent cache is `data/research/agent_sector_index_benchmark_cache.json`, atomically written with schema validation and bounded to 500 sessions. Archive requests are serialized and limited to four missing dates per assessment request; failed fetches do not create fake bars or cached zero values.
- Cause Assessment selects a sector benchmark only when the existing read-only Scanner has exactly one row for the same symbol on the stock price-context baseline session (the last session before the event reaction), the provider-sector label maps through the exact registry, any source-linked sector label agrees with that Scanner row, and the row's sourceUpdatedAtUtc is no later than the event timestamp. A later Scanner snapshot is never backdated. The service aligns only the stock price-context baseline/event sessions and carries mapping plus classification-snapshot provenance into the returned context.
- Missing source-sector metadata, ambiguous labels, missing exact index sessions, invalid provenance, and duplicate index rows retain an explicit SECTOR_MOVE control. A READY sector benchmark removes only that unavailable-sector control; it does not establish causality by itself.
- Added tests for exact sector mappings, rejection of broad/unmapped labels, CSV date/header/HTML validation, duplicate index rows, persistent cache replay, bounded fetches, exact-session sector return/excess-return, provenance, and missing event bars.
- `AIMI-DEV-011`: the legacy dashboard `mapSectorToNseIndex` uses broad pattern proxies (for example, telecom and some financial sub-sectors can resolve to a different broad index). AIMI attribution must not treat those proxies as verified exact sector mappings. This branch uses a separate explicit allowlist and does not alter existing dashboard behavior.
- Remaining coverage limitation: the Scanner adapter currently exposes only the latest validated session, not historical provider-sector snapshots. Therefore older events (even when their casebook has a sector label) cannot use a later Scanner classification; they retain the sector control. Stock-news-only records may also lack sector labels. This implementation deliberately does not infer a sector from a headline or backdate a later classification.
- Operational limitation: historical index cache persistence depends on the deployment host retaining its filesystem. The bounded on-demand archive fetch is not a 24/7 background worker and does not prove always-on uptime.
- No Scanner eligibility/ranking, trading formulas, portfolio state, or existing Deep View behavior changed. No AI Studio sync or publish.
- Verification gate: exact-head typecheck, lint, unit/regression tests, production build, Module 12 Frozen Replay, and focused workflows. Do not merge before all required checks pass and touched-code review is clean.


## Phase 1 — conservative event impact direction contract (PR preparation)

Branch: `feat/aimi-phase1-impact-direction-contract-v2`

- Added `server/agentEventImpactDirection.ts` as a deterministic, fail-closed contract.
- Only the existing explicit stock-news `classification` values POSITIVE, NEGATIVE, and MIXED are eligible to populate event-impact direction. NEUTRAL, UNVERIFIED, and missing classifications remain UNKNOWN.
- A NEGATIVE classification with `negatedRiskCleared=true` remains UNKNOWN rather than preserving a negated risk as adverse impact.
- Provider `sentiment`, macro RSS sentiment, sector positive/negative tags, and headline text are not converted into single-company event-impact direction.
- Stock-news Event Store payloads now retain the direction, basis, and rationale. Event Casebook evidence persists and validates the same direction provenance; legacy records remain readable with a conservative UNAVAILABLE basis and explanatory fallback.
- Added focused resolver tests, ingestion tests, and casebook persistence tests.
- Existing market-announcement and macro ingestion remain UNKNOWN until a separate event-specific, auditable classification contract exists for those sources.
- Source verification remains an independent gate. This direction contract does not promote an unverified story to official-primary evidence and does not itself permit causal attribution.
- No Scanner eligibility/ranking, trading formulas, portfolio state, or existing Deep View behavior changed. No AI Studio sync or publish.


## Phase 1 — official exchange announcement impact direction (PR preparation)

Branch: `feat/aimi-phase1-official-announcement-impact-direction`

### Targeted module audit findings
- AIMI-ANN-001: official NSE/BSE market-announcement ingestion hard-coded every event's impact direction to UNKNOWN even though the existing announcement producer already emits a local category/polarity classification. This left official order-win, adverse-risk, and regulatory outcome evidence unusable for the cause-assessment direction field.
- AIMI-ANN-002: `MarketAnnouncementItem` did not retain whether its category/polarity came from the local corporate-announcement rules or an unverified fallback/provider classification. Without that provenance, the ingestion layer could not safely distinguish official local classification from fallback sentiment.
- AIMI-ANN-003: Event Casebook accepted only the stock-news direction basis and would discard a separate official-exchange classification basis. Legacy records must remain readable while new basis values are schema-validated.
- AIMI-ANN-004: broad announcement categories (earnings, M&A/capex, dividends/buybacks, policy, bulk/block, general) can be mixed or context-dependent; assigning their sentiment directly as company impact would overstate certainty. They must remain UNKNOWN until category-specific evidence rules are added.

### Remediation in this slice
- Added an explicit classification-basis marker to MarketAnnouncementItem. It is set only for verified NSE/BSE announcement items classified by the local corporate-announcement rules; RSS, stock-news fallback, bulk/block, and unverified items remain UNAVAILABLE.
- Added a fail-closed resolver that requires OFFICIAL_PRIMARY source verification plus the local classifier basis. It currently maps only ORDER_WIN + POSITIVE, RISK_ALERT + NEGATIVE, and REGULATORY_FDA with POSITIVE/NEGATIVE polarity. Unsupported categories, neutral outcomes, cleared-risk polarity, missing basis, and unverified sources remain UNKNOWN.
- Market-announcement ingestion now persists direction, basis, and rationale. Event Casebook validates and persists the new basis while retaining compatibility with old records.
- Added resolver, ingestion, and casebook regression tests.
- This is evidence classification only: it does not establish causality, infer a trading signal, change Scanner rules, or alter trading/portfolio/Deep View behavior.
- No AI Studio sync or publish.


## Phase 1 — Macro / geopolitical event-to-company impact contract (targeted audit)

Branch: `feat/aimi-phase1-macro-geopolitical-exposure`
Base: `5b62f73083c1506459251c07a9433a2f284aecb4`

### Targeted audit findings (confirmed; remediation not yet applied)
- **AIMI-MACRO-001 — Keyword-only macro rules assign directional sector impacts without event-state validation.** File: `server/openMacroNewsEngine.ts`, `NEWS_IMPACT_RULES`, `classifyMacroHeadline`, and the `sectorAgg` projection. Broad patterns such as the Middle East rule match a place/country mention (for example Iran or Israel) and immediately attach fixed positive/negative sector arrays and a fixed sentiment. The rule does not require evidence that the event actually escalated or that the direction is current; the dashboard then aggregates those tags into BOOST/AVOID. Impact: neutral, background, changing, or differently directed events can produce misleading sector-impact labels. Required fix: separate event/topic detection from event-state and impact-direction assessment; keep direction and sector impact UNKNOWN unless a narrow, explicit rule supports it. Regression tests: country/place mention without an event; escalation vs ceasefire/de-escalation; contradictory and negated wording; ambiguous event remains UNKNOWN and produces no BOOST/AVOID.
- **AIMI-MACRO-002 — Macro classifier output has no typed, versioned rule provenance.** Files: `src/types/trading.ts` (`MacroNewsItem`) and `server/openMacroNewsEngine.ts`. The item carries a free-form `matchedRule` string plus sector arrays and sentiment, but no stable rule ID/version, classification basis, or rationale/evidence fields. Impact: persisted/replayed AIMI records cannot reliably distinguish a rule-derived hypothesis from fallback keyword sentiment or explain which rule version produced a sector label. Required fix: introduce a backward-compatible typed provenance contract; preserve legacy rows as UNAVAILABLE/UNKNOWN. Regression tests: valid rule provenance round-trip; missing/unknown version and malformed basis fail closed; legacy cache compatibility.
- **AIMI-MACRO-003 — Macro events are not mapped to individual companies.** File: `server/agentEventIngestion.ts`, `ingestMacroNewsResponse`; `server/agentEventCasebook.ts`, `scopeKeys`. Macro ingestion creates no symbols and only copies broad heuristic sector labels. Casebook therefore creates SECTOR or GLOBAL scopes, never a SYMBOL scope from a macro event. Impact: the approved geopolitical-to-company impact requirement is not implemented; sector mentions cannot prove a listed company's actual exposure or beneficiary/risk status. Required fix: add a separately auditable, versioned company-exposure mapping based on explicit company evidence (not name/sector guessing); retain UNMAPPED/UNKNOWN when no validated exposure exists. Regression tests: exact verified exposure maps to the correct company; unrelated companies and broad sector-only matches do not; stale/missing/ambiguous mapping stays UNMAPPED.
- **AIMI-MACRO-004 — Macro event classification provenance is not preserved in Casebook evidence.** Files: `server/agentEventIngestion.ts`, `server/agentEventCasebook.ts`, and `server/agentCauseAssessmentService.ts`. Macro payload contains category, horizon, matchedRule, sector arrays and sentiment, but Casebook evidence projects only the generic event category, source verification and single-company impact direction; the sector arrays/rule rationale are not represented as a validated macro-impact assessment. Impact: downstream case review cannot reconstruct the macro-to-sector reasoning or distinguish a raw keyword hypothesis from verified exposure evidence. Required fix: persist a typed, bounded macro classification/provenance object through Casebook and cause-assessment output without promoting it to company impact or causality. Regression tests: persistence/reload, malformed nested values rejected, legacy records remain readable with UNKNOWN.
- **AIMI-MACRO-005 — Macro classification and ingestion have no focused regression coverage.** File: `server/openMacroNewsEngine.test.ts`. Existing tests exercise cache keys, TTL, and in-flight request behavior only; they do not test `classifyMacroHeadline`, rule precedence/negation, sector aggregation, RSS timestamp handling, or `ingestMacroNewsResponse` safety/provenance. Impact: the central macro classification and ingestion contracts can regress while the current macro test suite remains green. Required fix: add deterministic table-driven classifier, aggregation, timestamp, and ingestion tests covering the above findings and existing UNKNOWN/source-verification gates.

### Safety constraints for remediation
- Macro RSS remains UNVERIFIED; sentiment is not company impact direction and does not establish causality.
- No company or sector beneficiary/risk label may be inferred from headline keywords alone. Exposure requires an explicit, versioned, auditable company-exposure record; otherwise retain UNKNOWN/UNMAPPED.
- Preserve macro news visibility and source provenance; do not silently drop otherwise valid feed items as a substitute for safer classification.
- No Scanner eligibility/ranking, trading formulas, portfolio state, or existing Deep View behavior changes. No AI Studio sync or publish.
- Consolidate remediation for all AIMI-MACRO findings in one PR after implementation and regression coverage are complete.

- **AIMI-MACRO-006 — Sector impact aggregation includes stale and undated RSS items.** File: `server/openMacroNewsEngine.ts`, `fetchRssFeed` and the `sectorAgg` loop. Missing/invalid `pubDate` is converted to an empty timestamp but the item is still appended; the sector aggregation then iterates every item in `allNews` without a freshness cutoff, timestamp validity gate, or stale marker. Impact: an old/undated feed item can continue contributing to current BOOST/AVOID counts and geopolitical alerts. Required fix: preserve the item in news visibility with explicit timestamp/freshness status, but exclude undated/stale items from directional aggregation and label freshness. Regression tests: missing/invalid date remains visible but cannot affect sector counts; stale item excluded; fresh valid item counted.
- **AIMI-MACRO-007 — In-memory stale-while-revalidate path returns a cache entry for the wrong scanner-input key and without a TTL check.** File: `server/openMacroNewsEngine.ts`, `MacroDashboardCacheStore.getLatest` and `getOpenMacroAndNewsDashboard`. The caller checks `getLatest()` without verifying the cached `cacheKey` or age, starts a refresh, then immediately returns that entry even when current marketSentimentScore/EMA21 breadth differs or the cached result has expired. Impact: the dashboard can display a stale regime/news snapshot as if it belongs to the current scanner inputs; existing cache tests cover `getCached` but not this production fallback path. Required fix: permit stale-while-revalidate only when explicitly marked stale and never reuse a regime calculation across a different input key; otherwise return the correct cold/degraded response while refresh runs. Regression tests: changed input key cannot receive prior regime; expired cache is explicitly stale or not reused; matching fresh cache remains reusable.


## Phase 1 — Macro / geopolitical remediation progress (not yet verified)

Branch: `feat/aimi-phase1-macro-geopolitical-exposure`

- Narrowed the India-Pakistan and Middle-East sector-impact rules so a place/country/border mention alone no longer matches the directional rule; an explicit conflict action/state trigger is required.
- Added a typed, backward-compatible macro classification provenance contract (`schemaVersion`, stable rule ID, rule version, basis, rationale, and explicit `impactDirection: UNKNOWN` / `exposureMappingStatus: UNMAPPED`). Keyword fallback remains descriptive and cannot create company direction.
- Added explicit RSS freshness status. News items with missing, invalid, stale, or future timestamps remain in the visible news list, but only valid items within the seven-day freshness window contribute to sector impact aggregation and geopolitical alerts.
- Fixed in-memory and disk stale-cache fallback: dashboard data is reused only for the same Scanner-input cache key and within TTL; future-dated cache timestamps are also rejected. Otherwise the caller receives the cold/degraded response while refresh runs.
- Macro ingestion now carries the typed classification provenance, freshness status, and explicit UNMAPPED company-exposure status. Event Casebook validates and persists the bounded provenance object while preserving macro source verification as UNVERIFIED and impact direction as UNKNOWN.
- Added regression tests for country-only mentions, India-Pakistan non-event mentions, explicit escalation triggers, ceasefire/de-escalation, timestamp freshness, fresh-only sector aggregation/geopolitical alerts, wrong-key/expired/future-dated in-memory cache, ingestion provenance, and Casebook persistence.
- **AIMI-MACRO-003 remains partially open:** no verified, versioned company-exposure evidence registry or trustworthy issuer-to-event exposure dataset is present in the repository. No company symbols or beneficiary/risk labels are fabricated; all macro events remain UNMAPPED until such evidence is explicitly supplied and validated.
- **Merge verified:** PR #218 merged to `main` as `00d8794ca25acc55af7621d1f6127a042fdadd20`. Exact PR-head CI (`c601145df7b574da7c70b3ade1b3288a4b6d5c50`) passed Full Unit/Regression, Typecheck, Lint, Production Build, Module 12 Frozen Replay, and focused workflows. No separate post-merge `push` workflow run was returned when checked. No AI Studio sync or publish.


## Phase 1 — Forecast & Learning Accountability integrity audit (targeted audit)

Branch: `feat/aimi-forecast-accountability-integrity`
Base: `00d8794ca25acc55af7621d1f6127a042fdadd20`

### Scope inspected
- `server/patternMemoryShadow.ts` and `server/patternMemoryShadow.test.ts`
- `server/agentMemoryStore.ts` and its memory tests in `server/aiAdvisorAgent.test.ts`
- `server/brainDepartments.ts` strategy discovery and `server/brainCoordinator.ts` daily synthesis
- `server/aiAdvisorAgent.ts` spike analog summaries and advisor context
- `server.ts` memory and Pattern Memory routes
- `server/securityAuth.test.ts`
- `src/components/AiAdvisorPanel.tsx` and `src/components/PatternMemoryClusterCard.tsx`

### Confirmed findings — remediation pending
- **AIMI-LEARN-001 — No immutable probabilistic forecast ledger or calibration lifecycle.** Files: `server/patternMemoryShadow.ts`, `server/agentMemoryStore.ts`, `server/brainDepartments.ts`, `server/brainCoordinator.ts`. Existing Pattern Memory stores retrospective forward outcomes; Episodic Memory stores aggregated logbook win rates; Strategy Discovery evaluates historical logbook rows. None records a forecast as issued (probability, exact as-of time, horizon, model/rule version, point-in-time evidence references, and later linked outcome). There is no forecast-level Brier score/reliability calibration or resolved/expired/invalidated lifecycle. Impact: a future numeric probability cannot be audited or calibrated against what the system actually knew when it made the forecast. Required fix: introduce a separate append-only forecast ledger and deterministic resolution/calibration service for approved 1/3/5/10/20-session horizons; never derive probability from LLM prose or backfill future evidence. Tests: immutable issue snapshot, PIT cutoff, each horizon maturity, missing/ambiguous bars, corrections/supersession, Brier/reliability calculations, and no future-data leakage.
- **AIMI-LEARN-002 — Pattern Memory clusters mix different forward horizons when the default filter is ALL.** File: `server/patternMemoryShadow.ts`, `summarizePatternMemoryClusters`. The cluster key includes regime and pattern flags but omits `horizon`; with `horizon='ALL'` (the API default), T+5, T+10, and T+21 outcomes enter the same cluster and denominator. Impact: a displayed cluster can combine materially different outcome windows and appear statistically stronger/weaker for no valid common horizon. Required fix: include horizon in cluster identity and return it explicitly; retain per-horizon isolation. Tests: same signature across all three horizons yields three distinct clusters and no cross-horizon aggregation.
- **AIMI-LEARN-003 — Pattern Memory forward bars admit BE series and do not enforce one EQ row per symbol/session.** File: `server/patternMemoryShadow.ts`, `buildResolvedPatternMemoryFromDiskReadOnly` (bhavcopy row ingestion and `fullHist[eIdx + days]`). The builder accepts both `EQ` and `BE` into one per-symbol history, then calculates T+5/T+10/T+21 by array index and finds the entry row by date only. It does not reject duplicate symbol/date rows. Impact: a BE row or duplicate same-date row can shift the selected exit bar and MAE window, so the recorded horizon may not represent the intended EQ sessions. Required fix: use only canonical EQ bars for this research horizon and fail closed on duplicate/ambiguous symbol-date rows. Tests: BE-only rows excluded, duplicate EQ dates quarantined, and T+N uses exact unique EQ sessions.
- **AIMI-LEARN-004 — Manual resolved-outcome ingestion accepts incomplete and internally inconsistent outcomes.** File: `server/patternMemoryShadow.ts`, `normalizePatternMemoryEntry`; `server.ts`, `POST /api/brain/pattern-memory/ingest` mode `ENTRIES`. The normalizer accepts WIN/SL_HIT/FLAT with a missing exit date and null forward return/MAE; it also does not reconcile the outcome against the supplied metrics or ensure the exit date represents a matured horizon. The summary counts the outcome label in win-rate denominators regardless of missing metrics. Impact: incomplete/manual rows can inflate or distort historical performance statistics. Required fix: require a valid matured exit date and finite forward return/MAE for resolved entries, validate outcome/metric consistency, and reject unresolved rows rather than count them. Tests: null metrics, missing exit date, mismatched outcome, and premature exit rejected; valid matured records accepted.
- **AIMI-LEARN-005 — Pattern Memory sample-quality flags count correlated rows as independent samples.** File: `server/patternMemoryShadow.ts`, `classifySampleFlag` and `summarizePatternMemoryClusters`. The n=20/30 readiness thresholds use raw entry count; the key `symbol|sessionDate|horizon` permits the same symbol to contribute many overlapping windows to one cluster. Impact: one repeatedly observed stock can make a cluster appear READY_FOR_HUMAN_REVIEW without 30 independent names/episodes. Required fix: expose raw observations separately from a conservative independent-sample count (at minimum unique symbols, with overlapping-window controls) and base review readiness on the independent count. Tests: repeated same-symbol windows do not satisfy the 30-sample threshold; 30 distinct symbols do.
- **AIMI-LEARN-006 — Fixed 7% MAE threshold is labelled SL_HIT without using an actual strategy stop.** File: `server/patternMemoryShadow.ts`, `buildResolvedPatternMemoryFromDiskReadOnly`. Any forward-window MAE at or below -7% is recorded as `SL_HIT`, regardless of the original setup's actual stop price or stop methodology. Impact: a research drawdown threshold breach can be mistaken for an actual trade stop-out and contaminate outcome interpretation. Required fix: preserve the current shadow-only safety boundary but label this as a fixed MAE-threshold event (or persist an explicit outcome basis); only use SL_HIT when a real, point-in-time stop level and execution convention were evaluated. Tests: a -7% excursion without a matching strategy stop is not reported as an actual SL execution.
- **AIMI-LEARN-007 — Advisor episodic memory endpoint is unauthenticated and client uses plain fetch.** Files: `server.ts`, `GET /api/advisor/memory`; `src/components/AiAdvisorPanel.tsx`. The route has no `adminAuth.requireAdminAuth` middleware and returns episodic strategy/performance context plus whether a Gemini key is configured; the client uses `fetch` rather than `authFetch`. `server/securityAuth.test.ts` checks advisor chat but not this memory route. Impact: private research/performance context and key-presence metadata are exposed without authentication. Required fix: protect the route and use `authFetch`; test 401 without a token and success with a valid admin token.
- **AIMI-LEARN-008 — Agent Memory loader shallow-merges unvalidated nested/scalar data.** File: `server/agentMemoryStore.ts`, `loadAgentMemory`. Parsed JSON is spread over defaults; nested setup/sector/regime containers are checked only as generic objects (arrays also pass), and nested records and scalar fields are not validated. Impact: malformed persisted values can enter aggregation and API/UI output or cause runtime errors; corrupted-but-parseable memory is not reliably rejected. Required fix: strict schema validation of every top-level field, nested map record, and array item; fail closed to a safe default while surfacing a persistence/validation warning. Tests: malformed scalar, array-as-map, invalid nested counts/dates, and valid legacy memory.
- **AIMI-LEARN-009 — Memory persistence failures are silently swallowed.** File: `server/agentMemoryStore.ts`, `updateMemoryFromLogbook`. The save failure is caught and ignored while the computed memory is still returned as if the update completed. Impact: callers cannot distinguish persisted memory from transient in-memory calculations, weakening the learning/accountability trail. Required fix: return an explicit persistence status or propagate a typed non-fatal failure that callers surface; never report durable learning when the write failed. Tests: forced write failure returns a visible non-persisted status and successful write reports persisted.
- **AIMI-LEARN-010 — Pattern Memory ingestion falls back to a stale fixed as-of date when Scanner is not loaded.** File: `server.ts`, `POST /api/brain/pattern-memory/ingest`. When `nsePipeline.isLoaded()` is false, `latestAllowed` becomes `PATTERN_MEMORY_DEFAULT_MAX_AS_OF` (`2026-12-22`) and the route silently caps ingestion there rather than establishing the current validated session or reporting unavailable state. Impact: recent matured records can be silently omitted during cold/unavailable Scanner state. Required fix: resolve a validated current session before ingest or fail explicitly with a retryable unavailable response; do not silently substitute the stale constant. Tests: cold pipeline does not silently ingest at the old cutoff; loaded valid session works.
- **AIMI-LEARN-011 — Episodic Memory can announce a “Top observed setup” from a single resolved sample.** File: `server/agentMemoryStore.ts`, `buildCompactLessons`. Ranked setups require only `evaluatedCount > 0`; unlike the Pattern Memory review gate, no minimum sample or LOW_SAMPLE warning is applied before emitting a top-setup lesson. Impact: one observation may be phrased as the strongest setup and overstate evidence quality. Required fix: apply an explicit minimum sample gate and label low-sample observations as provisional; do not hide the raw counts. Tests: n=1 never emits an unqualified top-setup lesson; threshold-qualified sample does.
 
### Remediation boundaries
- This audit is about research memory and forecast accountability only. No Scanner eligibility/ranking, T1/T2/T3, Delivery A/B, trading formulas, portfolio limits, or existing Deep View behavior may change.
- Pattern Memory remains shadow-only; no auto-boost, auto-promotion, trade signal, or order execution.
- The approved forecast ledger must record only deterministic probabilities with point-in-time provenance. LLM prose may explain evidence but must not invent or set probability values.
- No AI Studio sync or publish.


### Forecast & Learning Accountability remediation progress (branch work; CI not yet verified)

- **AIMI-LEARN-002:** cluster identity now includes the forward horizon, so the default ALL view produces horizon-isolated clusters.
- **AIMI-LEARN-003:** retrospective Pattern Memory builder now admits only EQ rows and marks duplicate EQ symbol/session dates ambiguous; any entry or forward window touching an ambiguous date is skipped.
- **AIMI-LEARN-004:** new manual/resolved entries now require a later exit date, finite forward return and MAE, outcome/metric consistency, and an explicit `forwardSessionCount` equal to the selected T+N horizon. Disk-derived entries populate that count from the exact EQ bars. Manual ENTRIES still rely on the authenticated operator's count attestation rather than independently recomputing it from the archive, so this finding remains PARTIAL.
- **AIMI-LEARN-005:** Pattern Memory now exposes raw observation count separately from distinct-symbol count and bases LOW_SAMPLE / review readiness on distinct symbols, not repeated rows. Horizon-specific symbol counts are also included in by-horizon summaries.
- **AIMI-LEARN-006:** new records persist `outcomeBasis=FIXED_MAE_7PCT_RESEARCH_THRESHOLD`; the UI now labels the rate as a 7% MAE threshold rather than an actual stop-loss execution. Legacy records remain readable with no invented basis.
- **AIMI-LEARN-007:** advisor memory endpoint is now admin-auth protected, the client uses `authFetch`, and security regression coverage checks unauthenticated 401 plus authenticated access.
- **AIMI-LEARN-008:** Agent Memory now validates top-level fields, nested maps/records, counts, dates, metrics, and array items before accepting persisted JSON; malformed parseable data falls back to safe defaults.
- **AIMI-LEARN-009:** `updateMemoryFromLogbook` now returns explicit PERSISTED / NOT_PERSISTED status and a bounded error string rather than silently implying a durable write.
- **AIMI-LEARN-010:** Pattern Memory ingestion now attempts to load the validated Scanner session and returns a retryable 503 when the session remains unavailable; invalid as-of dates return 400. The stale fixed-date fallback is removed.
- **AIMI-LEARN-011:** episodic “Top observed setup” and top-sector lessons now require at least five resolved observations; smaller samples are described as low-sample only.
- **AIMI-LEARN-001 remains OPEN:** no immutable probability forecast ledger or calibration lifecycle has been implemented in this remediation slice. This is the next dedicated development layer after the integrity changes; no numeric forecast probability may be claimed calibrated until that ledger and deterministic resolver exist.

Verification pending: exact-head typecheck, lint, unit/regression tests, production build, Module 12 Frozen Replay, and relevant focused workflows. No AI Studio sync or publish.


### AIMI-LEARN-001 — Forecast Ledger v1 design / source audit

- Dedicated design contract: `docs/AIMI_FORECAST_LEDGER_DESIGN.md`.
- Confirmed there is no existing issued-forecast probability store, forecast-level lifecycle, Brier score, or reliability-calibration service in main.
- Existing `agentPriceContext` is retrospective event-reaction context only and currently measures 1/3/5 subsequent EQ sessions; it is not a 1/3/5/10/20 probability model.
- Existing Pattern Memory contains retrospective T+5/T+10/T+21 outcomes and a limited historical Scanner snapshot cohort; it cannot be treated as issued forecasts or as a full-universe probability sample.
- Existing Spike Casebook stores five-session spike outcomes/analogue summaries; Event Casebook stores evidence links; Episodic Memory stores aggregate lessons. None can replace the immutable forecast ledger.
- Repository snapshot inventory at audit time: Pattern Memory 3,333 entries / 384 symbols; T1/T2 snapshots 37 sessions / 1,337 rows; NIFTY cache 141 bars; Spike Casebook 344 cases; 220 daily delivery Bhavcopy files. These counts describe checked-in files only, not guaranteed runtime coverage.
- v1 target is explicitly defined as probability of close above baseline after exactly N subsequent validated EQ sessions (N=1/3/5/10/20). This binary directional target is distinct from benchmark outperformance, return magnitude, and actual trade profitability.
- Ledger contract requires immutable issue snapshots, PIT evidence hashes/provenance, append-only RESOLVED/INVALIDATED/SUPERSEDED records, exact-session resolution, strict EQ-only/corporate-action/duplicate guards, and horizon/model-isolated Brier/reliability reports.
- Implementation has not yet begun; design doc is the audit output. No numeric probabilities or calibration claims are exposed.
- Open infrastructure limitation: repository file lock is process-local; local atomic JSON persistence alone cannot prove cross-process or 24/7 durability. This must remain a separate deployment gate.


### AIMI-LEARN-001 implementation slice (forecast ledger foundation)

- Added `server/agentForecastLedger.ts`: versioned append-only issue and lifecycle records; strict JSON/schema validation; fail-closed corrupt-store handling; stable forecast IDs; idempotent appends under the existing file lock; exact EQ-session resolution with PIT cutoff; invalidation/supersession; horizon/model-version-isolated Brier and reliability summaries.
- Resolution requires exactly N subsequent unique EQ sessions and validates baseline close, OHLC, volume, duplicate dates, and unadjusted discontinuities. BE rows are excluded. Partial maturity remains unresolved.
- Calibration summaries report distinct symbols, LOW_SAMPLE/PROVISIONAL quality, and an explicit overlapping-window correlation warning. No research-grade/calibrated claim is emitted.
- Added admin-authenticated read-only `GET /api/agent/forecast-ledger` and `GET /api/agent/forecast-calibration`. Forecast generation remains NOT_ENABLED; no probability values are currently generated by the app.
- Added regression tests for issue idempotency, 1/3/5/10/20 schema support, EQ-only horizon resolution, duplicate rows, immature horizon, future-data cutoff, Brier score, horizon separation, corrupt persistence, and PIT evidence timestamps.
- Filesystem locking remains process-local; no claim of multi-host transactional safety or 24/7 durability.
- Verification pending: typecheck, lint, unit/regression, production build, Module 12 Frozen Replay, focused workflows, and review.

## Historical-Analogue Probability Engine v1 (2026-12-29)
- Added deterministic price-only historical analogue estimator for 1/3/5/10/20 subsequent valid EQ-bar close-above-baseline outcomes.
- Data audit: retained validated NSE Bhavcopy archive contains 220 dated files from 2026-02-05 to 2026-12-28. Historical signal snapshots were excluded as a PIT training source because stored updatedAtUtc values can be substantially later than their represented EOD date.
- Added read-only NsePipeline enumeration of all symbols represented in retained validated Bhavcopy history, including historical symbols outside today's Scanner universe. No Scanner filters/ranks/eligibility are changed.
- Features use only a 60-EQ-session lookback: 5/20/60 returns, EMA21/EMA44 gaps, 20-session realized volatility, and recent-vs-prior volume ratio. Historical labels are included only when the complete horizon has matured by the requested as-of date.
- Analogue samples are horizon-spaced per symbol, robust-scaled by median absolute deviation, spaced at max(5, horizon) sessions and capped at three selected analogues per symbol, and distance-weighted with a 50% shrinkage prior. Returns a Wilson-style interval, effective sample size, sample quality, counter-evidence, and deterministic dataset hash.
- Fails closed for insufficient breadth, invalid/duplicate target-window bars, or unverified corporate-action discontinuities. Does not generate a probability below 30 samples / 10 distinct symbols.
- Added admin-authenticated POST /api/agent/forecast-generate, writing only to the existing immutable Forecast Ledger. It is request-driven, not a scheduler.
- Extended the existing v1 issue schema compatibly with optional 95% confidence interval and effective sample size; new analogue forecasts persist both diagnostics. The ledger read endpoint now reports ENABLED_ON_DEMAND instead of the obsolete NOT_ENABLED status.
- Limitations: 220-session rolling history only; price-only, no dividends/total-return, no Scanner/fundamental/news/geopolitical features; overlapping samples and common market shocks remain correlated; model is experimental and not empirically calibrated; no 24/7 worker claim.
- Regression tests cover deterministic hash/output, as-of future-bar exclusion, insufficient cross-sectional breadth, discontinuity quarantine, feature lookback, duplicate baseline-date rows in forward horizons, ambiguous duplicate-symbol histories, and ledger integration.
- Exact-head CI exposed a missed guard: the analogue pool quarantined discontinuities, but the current target feature window did not. The target could therefore emit READY despite an unverified >=45% seam. Added a fail-closed quarantine check on the complete target feature window and retained the regression asserting DATA_QUALITY_BLOCKED.
- Targeted code review found two data-integrity edge cases before merge: a duplicated baseline-date row could be mistaken for the first future horizon bar, and duplicate history objects for a symbol could silently choose the first copy. Both now fail closed for the affected sample/symbol.
- Status: implementation branch opened; exact-head CI/review pending. No AI Studio sync or publish.


## Forecast lifecycle automation v1 (2026-12-29)
- Added a bounded background lifecycle worker that scans the immutable forecast ledger, identifies issued forecasts without a terminal lifecycle event, and attempts exact-horizon resolution using the existing validated NSE EQ Bhavcopy history.
- Resolved outcomes are appended through the existing ledger resolver; immature forecasts remain pending; duplicate/invalid/ambiguous price data remains fail-closed as DATA_QUALITY_BLOCKED. The worker does not issue or alter forecasts and does not change Scanner or trading rules.
- Added an admin-authenticated lifecycle status endpoint and a server-process scheduler with configurable interval and disable switch (`AIMI_FORECAST_LIFECYCLE_ENABLED`, `AIMI_FORECAST_LIFECYCLE_INTERVAL_MS`). The scheduler is stopped during graceful shutdown.
- Added regression coverage for bounded processing, terminal-event skipping, waiting-for-maturity behavior, and overlapping cycle suppression.
- Runtime remains dependent on the Node process staying alive; this does not prove 24/7 hosting, cross-process locking, or multi-host durability. Forecast generation itself remains on-demand.
- Targeted review correction: lifecycle status initially reported the worker as enabled even when the server-process scheduler had not started (for example, when disabled by environment configuration). Status now separately reports actual default scheduler enabled/running state and configured interval; added regression coverage for the pre-start disabled state and scheduler interval bounds.
- Exact-head CI before this correction passed; the corrected head is undergoing a fresh full CI and focused regression run.
- No AI Studio sync or publish.

- CI follow-up: the full suite exposed two pre-existing pullback lifecycle tests that depended on the wall-clock time and failed during the 09:15–09:45 IST opening-noise window. Made those test fixtures deterministic with a fixed post-window timestamp; production pullback behavior and Scanner rules are unchanged. Re-run full exact-head CI before merge.


## Automatic forecast generation v1 (2026-12-29)
- Added a bounded, resumable generation worker over the existing read-only Scanner adapter. It consumes current-session EQ symbols only; it does not change Scanner membership, ranking, eligibility, or any trading rule.
- The worker processes at most 10 symbols per cycle by default, and generates the supported 1/3/5/10/20-session deterministic analogue forecasts for each symbol from one shared historical-price snapshot.
- Generation state is persisted with schema validation and atomic writes. The symbol cursor resumes after process restart; a new validated EOD session or a changed deterministic Scanner-universe hash resets the cursor so newly added/removed symbols cannot silently inherit an old completion marker.
- Existing ISSUED ledger entries are checked by symbol + horizon + as-of session so repeated scheduler cycles do not issue duplicate forecasts for the same session. A failed symbol is not advanced past and can retry next cycle; insufficient-history/data-quality outcomes are counted and do not create numeric forecasts. The ledger now enforces this key atomically under its file lock, so simultaneous scheduled/on-demand requests cannot create two same-model forecasts for the same symbol, horizon, and EOD session.
- Added an admin-authenticated /api/agent/forecast-generation-status endpoint and a configurable server-process scheduler (AIMI_FORECAST_GENERATION_ENABLED, default true; AIMI_FORECAST_GENERATION_INTERVAL_MS, default 15 minutes). Graceful shutdown stops the scheduler.
- Refactored the analogue service to share one immutable historical-history read across the horizons generated for a symbol; the existing on-demand endpoint remains compatible.
- Added regression coverage for bounded batches, durable cursor restart, once-per-session completion, session reset, existing-forecast deduplication, failure retry without cursor advance, and unavailable Scanner behavior.
- Limitations: only the existing Scanner universe is auto-generated; historical symbols outside the current Scanner universe are not automatically forecast. The scheduler runs inside the Node server process and does not establish 24/7 uptime, cross-host queue durability, or calibrated model quality. The estimator remains experimental and price-only; calibration diagnostics are not proof of empirical calibration.
- Forecast evidence references remain empty until a separate verified event-to-forecast evidence attachment contract is implemented. No LLM-generated probabilities, trade signals, automatic order/portfolio actions, Scanner-rule changes, or AI Studio sync/publish.
- Verification: pending exact-head typecheck, lint, full unit/regression tests, production build, Module 12 Frozen Replay, and focused workflows.


## Forecast-to-event evidence linkage v1 (2026-12-29)
- Forecast issuance now snapshots up to 50 same-symbol event evidence references from the existing Event Casebook into the immutable forecast issue record.
- The lookup is point-in-time constrained: event time must fall within the seven calendar days before the earlier of baseline session close (15:30 IST / 10:00 UTC) and forecast issue time, and observation time must be no later than forecast issue timestamp. Eligibility additionally requires both actual Event Store `ingestedAtUtc` and first Casebook `casebookLinkedAtUtc` timestamps to be no later than forecast issuance. This prevents delayed queue/consumer processing from retroactively adding evidence to a forecast even when the source item entered the Event Store earlier. Legacy casebook evidence without these availability timestamps is excluded because its system-availability time cannot be proven. Evidence first observed after forecast issuance, event timestamps later than forecast issuance, and events after the baseline close are excluded.
- Evidence references preserve event ID, source, source-event timestamp, source-observed timestamp, actual Event Store ingestion and first Casebook availability timestamps, safe stored source URL, source verification tier, and stale/fresh status. Raw article content hashes are not claimed; contentHash remains null.
- Macro/global/sector records are not promoted into single-company exposure evidence. Only an existing SYMBOL-scoped Casebook record for the exact symbol is eligible. This is evidence association, not proof of event impact or causality; event impact direction and cause assessments remain independent/fail-closed.
- If the Casebook cannot be read, forecast generation remains price-model based and records an explicit limitation instead of silently claiming that event evidence was checked. If no qualifying records exist, the issue records that no same-symbol event evidence was available.
- Added regression coverage for symbol scoping, event-time close cutoff, observation-time cutoff, lookback window, and issue-time evidence provenance. Additional tests cover forecasts issued before the session close (the evidence event-time cutoff is capped at issue time), delayed Event Store ingestion and delayed Casebook processing after forecast issuance (both excluded even when source-observed time is earlier), availability timestamp persistence, and Casebook read failures (price-only forecast can still be recorded with an explicit limitation).
- No changes to Scanner selection/ranking, T1/T2/T3, Delivery A/B, trading formulas, portfolio limits, Deep View, or automated trading. No AI Studio sync/publish.
- Verification: pending exact-head typecheck, lint, unit/regression suite, production build, Module 12 Frozen Replay, and focused workflows.


## Forecast calibration diagnostics v2 (2026-12-29)
- Extended each horizon/model-version calibration summary with expected calibration error (ECE), independent resolved sample count, and overlapping forecast count.
- Resolved forecasts remain included in aggregate Brier/ECE/reliability scoring, but same-symbol forecasts whose exact forward EQ outcome windows overlap are not double-counted in the conservative independent-sample diagnostic. Selection is deterministic: chronological per symbol, retaining the earliest window and then only windows whose baseline is after the prior selected exit session.
- Provisional sample quality now requires at least 30 non-overlapping resolved windows and at least 10 distinct symbols; a large raw forecast count alone cannot qualify when repeated overlapping forecasts dominate.
- Reliability bins now include Wilson 95% binomial intervals for observed positive rate. These are descriptive intervals only; they do not adjust for cross-symbol dependence or common market shocks.
- The admin calibration endpoint documents these limits. No probability is recalibrated or altered; no forecast is generated or invalidated by this diagnostics-only change.
- Regression tests cover Brier/ECE, Wilson interval bounds, horizon/model isolation, and same-symbol overlapping-window undercount prevention.
- This does not establish empirical calibration or validate the underlying experimental analogue estimator.
- No AI Studio sync/publish.


## AIMI Brain Forecast Context — implementation (2026-12-29)

- Added `server/agentBrainForecastContext.ts`, a bounded, read-only projection from the immutable forecast ledger into Brain-ready context.
- Projects the latest eligible forecast per exact symbol and horizon (1/3/5/10/20), preserving deterministic probability, confidence interval, effective sample size, sample quality, lifecycle state, resolved outcome, issue cutoff, evidence references, counter-evidence and invalidation conditions.
- The context builder enforces both forecast issue time and actual ledger-recorded availability time, plus lifecycle-recorded time; it rejects invalid cutoffs, caps the ledger scan at 10,000 events, and reports PARTIAL if older rows remain beyond the cap.
- Future lifecycle outcomes are not exposed before their recorded timestamp. Ledger read failures fail closed to UNAVAILABLE.
- Calibration summaries now use the Forecast Ledger's strict as-of cutoff (issue timestamp, ledger-recorded timestamp, and resolution timestamp) added in the merged calibration diagnostics work; all-time aggregates are never used in a point-in-time Brain answer.
- Wired the context into the AI Advisor deterministic fallback and a separately labelled `[AIMI FORECAST CONTEXT]` Gemini input block. Gemini is instructed to copy probabilities and evidence exactly and not infer causality.
- The deterministic fallback shows probability, horizon, target, confidence interval, sample quality, lifecycle, sample counts, source verification/freshness and counter-evidence.
- Added tests for latest-per-horizon selection, evidence preservation, cutoff exclusion, future lifecycle exclusion, bounded scan status, fail-closed behavior and Advisor grounding.
- No Scanner eligibility/ranking, T1/T2/T3, Delivery A/B, trading formulas, portfolio limits, Deep View or automated order behavior changed. No AI Studio sync/publish.


## Silent Brain Coordinator Forecast Integration (2026-12-29) — implementation branch
- Wired the existing AgentBrainForecastContext projection into Silent Brain Coordinator using exact symbols from the existing Scanner-derived Radar Logbook rows; no Scanner membership or ranking logic is changed.
- Coordinator builds the context with a current UTC cutoff so forecasts issued after the EOD close can still appear in the current report, while issue/ledger-recorded timestamps and lifecycle-recorded timestamps remain constrained by the context builder.
- Deterministic brief now displays the exact stored probability, horizon, confidence interval, sample quality/counts, lifecycle and limitations for a bounded set of forecasts. The target is explicitly described as P(CLOSE_ABOVE_BASELINE) after N validated EQ sessions, not trade profitability or a trade signal.
- Gemini receives a separately labelled compact aimiforecast evidence object. Its instruction explicitly forbids creating, interpolating, inferring or modifying forecast probabilities; event references remain association only, not causality. The immutable forecast context is also persisted separately in brain_brief.json, so it is not lost if Gemini omits it from prose.
- Targeted cache defect identified and addressed: same-session fast-cache return previously ignored Forecast Ledger changes. The fast path now re-reads forecast context for the previously recorded exact symbol set; if forecast rows, point-in-time calibration, status or truncation changes, it bypasses the stale brief and rebuilds the coordinator output. Legacy cached briefs without forecast context do not take this shortcut.
- After the overlap-aware calibration diagnostics and strict cutoff support merged, the Brain context now requests calibration with the exact same as-of cutoff. It never uses all-time aggregates. Brier/ECE, independent sample count, overlap count and sample quality are labelled descriptive only, not proof of model skill.
- Added a separate AIMI Forecast & Calibration panel to BrainDepartmentsPanel so immutable probability estimates and point-in-time calibration remain visible independently of Gemini prose. The Brain response validator checks the nested forecast payload and rejects malformed probabilities/diagnostics.
- Cached-context validation now checks the nested forecast, interval, sample, lifecycle, event-provenance and calibration-bin contracts before serving persisted data. Before reusing a same-session brief, the fast path rebuilds the current Radar Logbook symbol set from the same Scanner summary/logbook inputs (or uses an injected exact-symbol provider in tests); a changed symbol set bypasses the stale brief. It then compares forecast rows, calibration, limitations and truncation; when content is unchanged it still persists the newly refreshed cutoff/generated timestamp, and when any data changes it rebuilds the coordinator brief.
- Added a separate Forecast & Calibration panel in BrainDepartmentsPanel, including exact probabilities, confidence intervals, sample quality, lifecycle, counter-evidence, invalidation conditions, evidence verification/freshness, Brier/ECE and overlap-aware independent counts. The panel is independent of Gemini prose.
- Regression tests cover exact symbol sourcing, deterministic probability display, persisted context/cutoff, Gemini payload grounding, calibration-only and forecast-only same-session cache refresh, and strict UI response validation.
- The UI keeps the full bounded Scanner-derived forecast set in a scrollable panel rather than silently truncating the displayed symbols; evidence rows retain source, verification tier and freshness.
- Gemini receives a strictly bounded compact projection (up to 10 forecast rows, two evidence references per row, five calibration summaries, and bounded counter-evidence/limitations) while the UI and persisted snapshot retain the full context; total forecast/calibration counts remain explicit.
- Both server cache validation and the browser response validator reject malformed confidence intervals, invalid probability/sample values, invalid lifecycle/evidence provenance, invalid date fields, and out-of-range calibration bins.
- No changes to Scanner selection/ranking, T1/T2/T3, Delivery A/B, trading formulas, portfolio limits, Deep View or automated orders. No AI Studio sync/publish.
- Status: implementation committed on feat/aimi-brain-coordinator-forecast-v1; exact-head CI and review pending. This branch is based on PR #228's head and is dependent on PR #228 merging first.


## PR #230 cache regression follow-up — 2026-12-29
- Full CI run 52454837347 exposed three Silent Brain same-session cache regression tests. Two failures showed changed point-in-time calibration and forecast lifecycle/probability could be detected by the lightweight forecast probe, but the later duplicate-desk fast return still returned the previous brief and discarded the refreshed forecast context.
- Updated `server/brainCoordinator.ts` so the duplicate-desk early return is permitted only when forecast status, requested symbols, forecasts, calibration, limitations, and truncation state also match the newly built context. Changed forecast evidence now proceeds through the coordinator rebuild rather than returning stale cached forecast data.
- Corrected the Radar Logbook symbol-change regression fixture: its single probe now returns the changed four-symbol set (the previous fixture returned the unchanged three-symbol set on the only probe, contradicting the test's intended scenario).
- Regression validation is pending on the new exact PR head; no merge or AI Studio sync/publish has occurred.



## AIMI consolidated architecture audit — final reconciliation checkpoint (2026-12-29)

Audit scope: Scanner adapter, feed polling, event consumer, forecast generation/lifecycle, scheduler/orchestration, Cloud SQL schema/store/routes, Firebase authorization, GitHub Actions trigger model, migration and runtime readiness. This is an audit record only; no runtime code or database schema was changed in this checkpoint.

### Reconciled defect register

- AIMI-24-01 — HIGH: `.github/workflows/brain-watch.yml` runs Brain work inside GitHub Actions and commits Brain JSON state to `main`, contrary to the agreed AI Studio primary-runtime / GitHub-trigger-only architecture. Replace with a narrowly authenticated trigger only after M2M authentication and durable orchestration are proven.
- AIMI-24-02 — HIGH: feed polling is driven by an in-process Node timer and local JSON state; process sleep/restart stops polling. Use a reliable external trigger/runtime and persistent checkpointing; do not claim 24/7 until runtime uptime is demonstrated.
- AIMI-24-03 — HIGH: Scanner adapter's current-session lookup uses the audit reference date while Scanner rows are keyed to the latest completed EOD session. On non-EOD/pre-close dates this can produce zero symbols despite valid prior EOD rows. Add a dedicated validated-EOD-session accessor without changing `getLatestSessionRefIso()` semantics.
- AIMI-24-04 — HIGH: existing Brain trigger authentication is an in-memory/admin flow, not a suitable headless GitHub Actions machine-to-machine credential. Design OIDC/WIF or narrowly scoped signed trigger authentication before enabling automation; do not put SQL credentials in GitHub.
- AIMI-24-05 — HIGH: Brain trigger does not orchestrate feed poll, event consumer, forecast generation, lifecycle and Brain report as one ordered, resumable cycle.
- AIMI-24-06 — HIGH: forecast-generation progress remains local JSON state; durable cross-instance/restart guarantees are not established. Shadow persistence must remain non-blocking and JSON-authoritative.
- AIMI-24-07 / 24-21 — HIGH, consolidated duplicate: Scanner adapter swallows load exceptions in a bare catch and returns only a generic unavailable reason. Preserve safe diagnostics and distinguish load failure from invalid session and empty rows; no sensitive data in logs.
- AIMI-24-08 — HIGH: forecast lifecycle processing cursor is in-memory only; restart can rescan the ledger from the beginning and delay progress. Persist a bounded, restart-safe cursor/checkpoint.
- AIMI-24-09 — HIGH: feed poller, event consumer, forecast generation and lifecycle use independent schedulers with no durable stage dependency, missed-run recovery or single cycle checkpoint.
- AIMI-24-10 — HIGH: SQL `aimi_events` does not represent the complete Event Store contract (event/observed/ingested times, symbols/sectors, source URL, queue status, attempts, leases, retry schedule, content hash).
- AIMI-24-11 — HIGH: SQL `casebook_entries` represents the legacy spike-case shape, not the newer AIMI Casebook scope/evidence/causal-status contract; direct backfill would be lossy.
- AIMI-24-12 / 24-19 — HIGH, related but distinct migration requirements: SQL forecast row is mutable while JSON Forecast Ledger is append-only lifecycle events. SQL must preserve every `ISSUED`, `RESOLVED`, `INVALIDATED`, and `SUPERSEDED` record, including record ID, forecast ID, recorded timestamp and payload; do not switch reads/writes to a lossy projection.
- AIMI-24-13 — HIGH: worker checkpoint table/API exists but current workers do not consistently use durable SQL checkpoints for cursor and recovery.
- AIMI-24-14 — HIGH: Firebase authentication alone is not worker/admin authorization; authenticated users can reach shared checkpoint operations. Keep public/free app access where safe, but restrict privileged worker mutations separately.
- AIMI-24-15 — HIGH: API validation permits invalid calendar dates, coercion/defaulting of malformed values and incomplete range/enum validation. Reject invalid supplied values with 400 responses.
- AIMI-24-16 / 24-24 — HIGH, duplicate consolidated: `/api/aimi-store` is mounted behind Scanner warmup middleware, coupling the independent SQL API to Scanner initialization. Mount it outside that dependency and test startup behavior.
- AIMI-24-17 — MEDIUM: repository has no tracked Drizzle migration history at the inspected migration paths; introduce versioned, auditable migration and rollback procedures before schema evolution.
- AIMI-24-18 — HIGH / UNVERIFIED: source does not establish the actual Cloud SQL connector/SSL path. Runtime platform injection may exist; verify the real connection path before classifying it insecure.
- AIMI-24-20 — HIGH: dedicated SQL route/store regression tests were not found at the inspected expected paths. Add tests for public vs privileged access, validation, ownership, DB errors, timeout and write isolation.
- AIMI-24-22 — HIGH: Feed Poller aggregate status can report UNAVAILABLE when Scanner symbols are zero even though another feed (e.g. market announcements) succeeded. Report per-feed state and PARTIAL aggregate coverage accurately; do not attempt stock-news fetch without symbols.
- AIMI-24-23 — CLOSED: source-parity concern closed based on user's explicit confirmation that Google AI Studio and GitHub are fully synced. No sync action performed by assistant.
- AIMI-24-25 — HIGH / UNVERIFIED: lazy PostgreSQL pool has no demonstrated live readiness probe or successful SQL query in available runtime logs. Add bounded read-only readiness verification and clearly distinguish DB unavailable, timeout and healthy states.

### Additional Cloud SQL integrity findings

- Duplicate event keys must compare canonical content hashes: same key/same hash is idempotent; same key/different hash must return a conflict rather than silently appearing as a duplicate.
- Shared casebook upsert can overwrite an existing global entry; define immutable/merge semantics and actor provenance before dual-write.
- Query limit parsing can pass NaN; calendar-date regex alone accepts impossible dates; invalid optional cutoff fields may be silently ignored.
- Silent boolean/numeric/date coercion can turn malformed caller input into valid-looking stored data. Validate supplied values strictly and default only omitted fields.
- Request payload and string-field size limits, enum/range checks and modest shared-write rate limits are required to protect the free public service and shared database without imposing sign-in on ordinary safe reads.
- Runtime SQL environment variable names differ from Drizzle configuration names; document and verify the deployment mapping.
- No live DB connectivity, SQL dual-write, concurrency, restart-recovery or backfill parity test has been executed in this audit. These remain unverified, not assumed failures.

### Consolidated remediation order

1. Scanner EOD session correctness, safe diagnostics and per-feed status.
2. Durable worker cursors, leases/checkpoints, ordered orchestration and missed-run recovery.
3. Cloud SQL read-only readiness probe, verified connector path and versioned migrations.
4. Lossless event/casebook/append-only forecast schema contract; canonical hashes and PIT-safe backfill.
5. Strict API validation, public/privileged route separation, write limits and JSON-primary shadow-write isolation.
6. Trigger-only GitHub Actions design with independently verified M2M authentication; schedule two research/report cycles at 08:00 and 16:00 IST.
7. Exact-head typecheck, lint, full regression, build, restart/concurrency/DB-failure tests and post-merge verification.

### Guardrails and status

- JSON remains authoritative throughout shadow migration; SQL failures must never block or corrupt JSON writes.
- Preserve the four user-protected ledger files and their previously verified hashes; do not rewrite, delete or backfill-overwrite the originals.
- No Scanner selection/ranking, T1/T2/T3, Delivery A/B, Entry/SL/Target/R:R, portfolio limit, Deep View or automated-order changes.
- No paid services, billing enablement, new app, AI Studio sync or publish.
- Branch `audit/aimi-consolidated-remediation` created from main commit `7ac4fe07b4b878b1af0dfd6fe1dd7a157680fa16`.
- This checkpoint records audit findings only. Runtime code changes, tests, PR creation, merge and live Cloud SQL verification are still pending; no defect is marked FIXED.


## AIMI consolidated remediation — SQL history and Casebook PIT slice (2026-12-29)

Branch: `audit/aimi-consolidated-remediation`

### Implemented on this branch
- Added `forecast_ledger_events` to `src/db/schema.ts` as a separate append-only-intent shadow table with unique `record_id`, `forecast_id`, lifecycle event type, original UTC recorded timestamp, schema version, and the complete source event in `event_json`. The existing mutable `forecast_ledger` table remains untouched and is not treated as a lossless replacement.
- JSON Forecast Ledger remains authoritative. This schema addition does not activate SQL writes, change runtime reads, run a migration, or touch any live database.
- Added `src/db/aimiStoreSafety.ts` and wired `listCasebookEntries` to hide `forwardOutcome5dPct` and `maxAdverseExcursionPct` until `forwardOutcomeMaturityDate` is a valid ISO calendar date no later than the requested PIT cutoff. Missing/invalid maturity or cutoff dates fail closed; the case row and non-forward metadata remain available. Hidden outcomes are marked `LOW_SAMPLE`.
- Added `server/aimiStoreSafety.test.ts` covering future maturity, maturity-date inclusion, missing/invalid maturity, and the no-cutoff compatibility path.

### Exact commits
- `8b936d41a181f4d5c5f7c8387454457d79cbad32` — append-only forecast event shadow schema.
- `729d7443bde9894e253838f6599f085676819202` — Casebook PIT outcome masking helper.
- `ea0d4502b8f27c3b7d6fb96e6af16dc714446ae2` — PIT regression tests.
- `64eccc575fa3fd8476eae8e81e67195851e8538a` — wire PIT guard into SQL Casebook reads.
- `49e8cc51876776e54d65380c4a95279b93118487` — validate actual calendar dates in PIT guard.

### Verification and boundaries
- Source files were re-fetched from the branch after commits; the table, read guard, and tests are present at the branch head.
- No CI run or status is present for this branch head. The repository CI workflow is configured for pushes to `main/master` and pull requests targeting `main/master`; feature-branch pushes alone do not trigger it. Exact-head CI must run after the single consolidated PR is opened.
- The added test file matches the existing `server/*.test.ts` test glob, but no local test execution is claimed.
- The new SQL table is schema-only at this stage. There is still no tracked migration history; do not apply schema changes to the live Cloud SQL database until the versioned migration plan and review are complete.
- No SQL dual-write, live readiness query, production DB migration/backfill, JSON ledger mutation, AI Studio sync, publish, merge, or PR creation has occurred.
- Existing lifecycle worker restart cursor, durable orchestration, SQL schema parity for Event Store/Casebook, route test coverage, and other reconciled AIMI-24 findings remain open.


## Forecast lifecycle restart cursor remediation (2026-12-29)

- Updated `server/agentForecastLifecycleWorker.ts` to persist the last processed forecast ID in `data/research/agent_forecast_lifecycle_cursor.json`, using the existing schema-validated safe JSON read, atomic write, backup, and process-local file-lock primitives.
- The worker reloads its cursor on every cycle, so a process restart no longer resets a bounded batch to the first still-pending forecasts. Cursor state is committed only after the cycle finishes; if a process crashes before that write, replay is safe because the Forecast Ledger resolver already treats terminal lifecycle records idempotently.
- Added an injectable cursor path for isolated tests. A single process-local file lock serializes workers sharing that cursor path; this does not establish cross-host/distributed locking or guarantee host filesystem persistence.
- Added `server/agentForecastLifecycleWorker.test.ts` regression coverage that constructs a fresh worker for each cycle and verifies the second/third workers resume after the prior forecast rather than repeating the first pending batch.
- Commit: `700d8dda5f616ca21cadcbb4557ad4908d47920b` (worker) and `1c60e764a6455eef36a31db581f6ac486f480643` (restart regression test).
- Verification remains pending exact-head CI; no local test execution is claimed. No SQL checkpoint usage, live database write, AI Studio sync, publish, PR, or merge.


## AIMI SQL API isolation and strict validation remediation (2026-12-29)

- Confirmed the existing CI workflow only runs on pushes to `main/master` and pull requests targeting those branches; feature-branch pushes alone do not produce CI runs. Consolidated PR remains deferred until the remediation batch is ready.
- Moved `app.use('/api/aimi-store', aimiStoreRouter)` ahead of the generic `/api` Scanner warmup middleware in `server.ts`. SQL store requests no longer wait for NSE Scanner warmup; router-level Firebase/admin authentication remains intact.
- Fixed the SQL limit parser's incorrectly escaped digit regex by extracting strict parsers into `server/routes/aimiStoreValidation.ts`. Numeric limits now accept digit-only values and reject malformed, unsafe, zero, and over-limit values.
- Added strict parsers for optional finite numeric values, booleans, ISO calendar dates, canonical UTC timestamps, and JSON objects. Casebook writes now reject malformed numeric/boolean/maturity-date/metadata fields instead of silently coercing them. Forecast writes reject malformed confidence, horizon, and payload fields. Event payloads must be JSON objects. Checkpoint writes validate status enum, session date, cursor object, and canonical UTC timestamps.
- Added `server/aimiStoreValidation.test.ts` covering the parser edge cases. These tests are included by the existing `server/*.test.ts` glob.
- Exact commits:
  - `7a11da664fcdf0f49dfb3df24b6f33475106929b` — strict parser module.
  - `27fb9832bc4c932eb826779dcd0b9cde61b5dc17` — parser regression tests.
  - `2c21cce7a1b605a6073ed4229aa545d777b03125` — strict Casebook/Forecast/Event route input validation.
  - `6d28bc5a9ca8ade3d1e81273bad3ca4c9705ba1d` — mount SQL router before Scanner warmup.
  - `a5cdac47edcb56262381dc396c07c7ed8e63940d` — explicit TypeScript narrowing for Casebook parser results.
  - `4d63d56919eab919794f5dda33ecfd2eddde23fc` — strict UTC timestamp parser.
  - `0daffa7bce9984fefd2830f1b4dddd820ad6baba` — strict checkpoint route validation.
  - `62e3c8aa1b32a7236573fc8840aab3db8e2bf0bf` — checkpoint timestamp tests.
  - `bc1ad8589e86fba71b1a11c7cf82f6c7bbd12c68` — explicit numeric type guard for forecast horizon.
- Verification pending exact-head CI and route integration tests. No local test execution is claimed. Public/shared write authorization, ownership/merge semantics, payload size bounds, rate limits, and canonical duplicate-key hash conflict handling remain open. No live SQL write or migration, PR, merge, AI Studio sync, or publish.


## AIMI SQL shared-write integrity hardening (2026-12-29)

- Added nullable `content_hash` to the SQL Event Store schema. New event rows store a SHA-256 hash over canonicalized event identity/content fields.
- `appendAimiEvent` now treats an identical event-key/content replay as idempotent, but rejects the same event key with different content (or a legacy row with no verifiable hash) as `AIMI_EVENT_KEY_CONFLICT`. The route returns HTTP 409 for this conflict instead of silently reporting an ordinary duplicate.
- Canonical JSON hashing sorts object keys recursively, so property insertion order does not create false conflicts. Added regression tests proving key-order stability and content-change detection.
- Added the existing Admin passcode authorization middleware to SQL Event, Casebook, and Forecast POST routes. Authenticated ordinary app reads remain available under the router's existing Firebase auth; privileged shared writes now require admin authorization, matching the checkpoint-write protection. This reduces shared-store overwrite risk without requiring admin auth for ordinary reads.
- Commits:
  - `9853465df34db3d7fe2877b89e55155f48cfff7c` — canonical content hash helper.
  - `89d236ee8d82c3fd07ced9a60916f711368646cd` — SQL Event Store content-hash column.
  - `923baec8bd8e7de7b55cbd2f111accc85ae4867d` — idempotent replay vs content-conflict behavior.
  - `beb5c1f347d6a5b1f85493f80a4344c172f9bf24` — admin-protected shared write routes and HTTP 409 conflict response.
  - `2183fd91f1006afbe5f18afbfafdd51edd3f1c24` — canonical-hash regression test.
- Verification pending exact-head CI and SQL integration tests. No live SQL writes/migrations, no production data touched, and JSON remains authoritative. Casebook upsert merge semantics, route integration coverage, payload-size bounds, modest rate limits, and full Event Store/Casebook SQL contract parity remain open.


## AIMI Event Store and Casebook SQL contract parity — schema-only slice (2026-12-29)

- Added a separate `agent_event_records` shadow table for the current JSON Event Store contract. It retains schema version, event ID, dedupe key, event type, provider/source identity, event/observed/ingested timestamps, symbols/sectors arrays, source URL, full payload, queue status, attempt count, error, processed time, lease owner/expiry, retry time, and created timestamp. Unique indexes protect event ID and dedupe key; bounded queue/status and event-time indexes support worker reads.
- Added a separate `agent_event_case_records` shadow table for the current AIMI Casebook contract. It retains schema version, case ID, scope type/key, symbols/sectors, anchor event, complete nested evidence JSON, first/last event times, last observed time, update time, assessment status and causal status. Legacy `casebook_entries` remains unchanged and is not used as a lossy substitute.
- These are schema definitions only. No migrations, table creation in Cloud SQL, backfill, SQL reads/writes, or JSON source-of-truth switch occurred.
- Commits:
  - `677cddb702a599203a55b399bb20e33cbc838258` — lossless Event Store and Casebook shadow tables.
  - `4126500cfba7fb6528125db3b4ebcfc3cf0f533a` — explicit schema-version columns.
- Exact-head CI and migration review remain pending. Versioned migration history and rollback design must be established before applying these tables to the live database.


## AIMI shadow schema migration history (2026-12-29)

- Added `drizzle/0000_aimi_shadow_contract.sql`, `drizzle/meta/_journal.json`, and `drizzle/README.md`, using the existing Drizzle output path configured by `src/db/drizzle.config.ts`.
- The versioned migration is additive only: nullable `aimi_events.content_hash`, plus separate AIMI Event Store, Event Casebook, and append-only Forecast Ledger shadow tables and indexes. Existing legacy tables are not dropped or rewritten; no JSON backfill is included.
- Documented the future Drizzle migrate command, explicit-approval gate, backup requirement, JSON-authoritative rule, and prohibition on automatic destructive rollback.
- Commits: `d92afcbe2f75b22ade4b81cdbf1633af3aa1ff57` (SQL migration), `ab6f13bb977276d8ff3364b903ac80220068a23f` (Drizzle journal), `19fee7f85837a08cc27f8dd3337c64abae436d3f` (migration safety documentation).
- Migration has not been executed. No connection to Cloud SQL, schema creation, live row write, backfill, or rollback was performed. Exact-head CI plus migration/schema parity review remains pending.


## AIMI shared SQL write rate and payload bounds (2026-12-29)

- Added a bounded fixed-window limiter for privileged SQL writes: 30 writes per identity per 60 seconds, with HTTP 429 and Retry-After. It applies to Event, Casebook, Forecast and Checkpoint POST routes after Admin authorization. Ordinary reads are unaffected.
- Added a 64 KiB JSON-object limit to optional SQL payload/cursor metadata parsing; arrays, primitives, cyclic/non-serializable values and oversized objects fail validation.
- Added regression tests for rate-limit budgets, independent identities, expiry, clock rollback, invalid configuration, and payload-size rejection.
- Commits: `ee2c3960c79de0f8f10e693146c10bec30ba4073` (limiter), `f0a06917606f7332ec144c287f02389586bc4b46` (limiter tests), `b09ad2a2cedcbcadff1b4f467ab6db35beb94ad1` (route wiring), `c9e0af3756c8c85c733466a4423d750b1bdb6068` (payload cap), `88e774e01907ef39e6bdc0bae947af5946a822df` (payload test).
- Limitation: limiter is per-process memory, not distributed across multiple hosts/restarts. It is a practical free-tier abuse guard, not a distributed quota. Exact-head CI and route integration tests remain pending.


## Forecast SQL append-only enforcement (2026-12-29)

- Extended the unexecuted shadow migration with a PostgreSQL trigger that rejects UPDATE and DELETE on `forecast_ledger_events`. The unique `record_id` index remains the event idempotency key; future append writers must compare the stored full `event_json` on duplicate keys and reject conflicting payloads.
- This trigger applies only to the new shadow lifecycle-event table; the legacy mutable `forecast_ledger` projection remains unchanged.
- Commit: `1e9eb1788ff7439269650086811695556223f7f1`.
- Migration remains unexecuted and requires exact-head CI, SQL syntax review, and explicit user approval before any live DB operation.


## Final review: PIT cutoff fail-closed and lifecycle cursor fairness (2026-12-29)

- Corrected `maskImmatureCasebookOutcomes`: absent cutoff now masks forward outcome and MAE, sets `LOW_SAMPLE`, and marks `lowSample=true`. This closes a fail-open path when the Casebook API is queried without `cutoffDate`.
- Corrected Forecast Lifecycle cursor rotation: the saved cursor is now located in the complete append-only ISSUED forecast sequence before terminal forecasts are filtered. A forecast that resolves and disappears from the pending set therefore remains a valid rotation anchor; later pending forecasts are not starved by a reset to the first row.
- Added regression tests for missing PIT cutoff and for a terminal forecast followed by later waiting forecasts across bounded cycles.
- Commits: `c04c841614253f1b487bd5d39594dc02b612070b`, `bbaeff5b4c7ace63606a813eec323c559cd586f5`, `b12b14dc53036ee8a3df56dd808ef4c5c530062e`, `37e548f67239766671fbe72d6204c17291b25d56`, `1067519a84e54a5e822ef6e3d2095e1d4c532d480`.
- All checks for this newer head remain pending. No merge, migration, DB operation, AI Studio sync or publish.


## AIMI worker reliability and repeated-signal shutdown remediation (2026-12-29)

- Decoupled the five AIMI scheduler bootstraps from the long sequential NSE startup catch-up queue. Scanner/EOD-dependent Forecast Lifecycle and Price Context Refresh now defer state mutation until their validated dependencies are ready; Forecast Generation continues to require a READY validated Scanner adapter. Independent announcements and macro feeds continue when Scanner symbol loading fails.
- Isolated Scanner symbol-loader exceptions in the Feed Poller so they no longer suppress independent market-wide announcement and macro fetches. Added a regression for thrown Scanner loading with successful independent feeds.
- Changed all five worker scheduler `stop()` methods to return awaitable promises, prevent new ticks, clear intervals, and await in-flight work. Server shutdown is idempotent, drains workers with a 9-second deadline, retains a 10-second hard-stop fallback, then closes Vite/HTTP.
- Added deferred-cycle drain regressions for Feed Poller, Event Consumer, Forecast Lifecycle, Forecast Generation, and Price Context Refresh; added readiness-gate tests and isolated bounded-deadline tests.
- Expired Event Consumer leases now use the same capped exponential retry policy as normal failures; immediate reclaim is blocked until the retry boundary, and max-attempt terminal behavior is covered.
- Added a shared server lifecycle helper to retain/cancel the delayed startup timer and prevent worker bootstrap/post-warmup continuation after shutdown begins. This does not forcibly abort already-running upstream warmup operations.
- Final review found that `process.once('SIGTERM'/'SIGINT')` removed handlers after the first signal. Replaced them with persistent signal registration plus the existing idempotent shutdown guard. Added an EventEmitter regression that emits SIGTERM twice followed by SIGINT and proves shutdown starts once while both listeners remain installed.
- Audit IDs are unique: worker findings are AIMI-24-27 through AIMI-24-32. The older AIMI-24-14/15/16 identifiers remain reserved for SQL route authorization/validation/mount findings.
- Code commits: `c7d6d3eb146329fc3417b09b05b88841fde15dfa` (signal registration helper), `e04c8a8b9d7d6e93d4b61a7d6c5c40dc9af5b60d` (repeated-signal regression), `6071e86c93ac5998a1b6999eb6b7dc5535b0f3d5` (server integration).
- Latest observed code-head workflows: main CI `52509102856`, focused Dashboard `52509102834`, and focused EMA21/RSI14 `52509102818`; all jobs were still QUEUED at the latest poll. No PASS or local test execution is claimed. The later register/dev-log commits are documentation-only.
- Remaining gates: full child-process SIGTERM/SIGINT and forced-deadline integration, exact-head CI completion, PostgreSQL upsert/parity/outage tests, runtime Cloud SQL connection verification, and durable external orchestration/M2M trigger architecture.
- No SQL migration, live DB query/backfill/write, merge, AI Studio sync, or publish was performed. Scanner selection rules, trading formulas, portfolio limits, Deep View, and automated-order behavior remain unchanged.


## Server shutdown child-process integration (2026-12-29)

- Extracted the production shutdown sequence into `server/agentServerShutdownController.ts`, preserving the shared lifecycle's idempotent shutdown gate, the five worker stop promises, the 9-second worker drain deadline, 10-second hard-stop fallback, Vite close, HTTP close, and final exit status.
- `server.ts` now wires the real server lifecycle, scheduler instances, Vite close, HTTP close, process exit, and logging into this controller; the same controller is exercised by child-process tests.
- Added `server/agentServerShutdownController.test.ts`:
  - Launches a real Node child with the TypeScript loader, sends OS SIGTERM, waits for a delayed worker drain, and asserts clean exit code 0.
  - Launches a child with a never-settling worker stop, sends OS SIGTERM, and asserts bounded drain timeout, HTTP close, and exit code 1.
  - Skips these POSIX-signal integration cases on Windows; CI runner is Ubuntu.
- Tests are included by the existing `server/*.test.ts` glob. No local test run is claimed.
- Branch commits: `76cd68ccad792fe31a6e88a67858d99536151eef` (child-process integration tests), `2fc53fc50023a63095413c1b2cbdf9c90cc63a40` (server wiring), `559559254412684a48ecca593bb2dc50402914fe` (controller source added to the remediation branch).
- Exact-head CI for `559559254412684a48ecca593bb2dc50402914fe`: main `verify` and `module12-frozen-replay`, Dashboard focused tests/build, and EMA21/RSI14 focused tests/build were QUEUED at the last check. No PASS claimed.
- No merge, SQL migration/query/backfill/write, AI Studio sync, or publish.


## Worker drain rejection and synchronous shutdown failure hardening (2026-12-29)

- Final review of the extracted shutdown controller found that `Promise.allSettled(...).then(() => true)` considered rejected worker-stop promises a successful drain. This could produce exit code 0 even when a scheduler failed to stop.
- Updated `drainAgentWorkersWithinDeadline` to return true only when every stop promise fulfills; added a regression for rejected stop promises.
- Wrapped scheduler `stop()` calls in promise continuations so synchronous throws are represented as failed drain results rather than escaping before the HTTP close path.
- Wrapped Vite close invocation in a promise continuation so synchronous close errors are isolated and HTTP close still proceeds. Failed worker drain returns non-zero exit.
- Added a controller regression with a synchronously throwing scheduler stop and synchronously throwing Vite close; asserts HTTP close still runs and exit code is 1.
- Latest code changes are in `server/agentWorkerShutdown.ts`, `server/agentWorkerShutdown.test.ts`, `server/agentServerShutdownController.ts`, and `server/agentServerShutdownController.test.ts`. Audit finding AIMI-24-34 added to the consolidated register.
- Exact-head CI after this code change is pending; no local test execution is claimed.
- No SQL operation, merge, AI Studio sync, or publish.


## HTTP server close error propagation (2026-12-29)

- Node's HTTP server close callback can receive an error. The shutdown controller previously typed it as a no-argument callback and selected exit status only from worker drain, which could report success after an HTTP close failure.
- Updated `AgentServerShutdownOptions.closeHttpServer` to accept an optional `Error`; controller logs the failure and exits non-zero if worker drain failed or HTTP close reports an error. `server.ts` passes Node's callback through.
- Added a controller regression injecting an HTTP close callback error and asserting exit code 1 plus diagnostic logging.
- Audit finding AIMI-24-35 added to the consolidated register. Exact-head CI pending; no local test execution claimed.


- Exact code commits for the final shutdown hardening batch: `a6558b45cd4655831311a135b6f4c2e8faa4a07c` (rejected drain handling), `b9c2ad2cbbd2fae9757efcc9a58904bee6602f51` (rejected-stop regression), `f3c89fc5a591dc0f974dbad966a75d6ff148971d` (synchronous stop/Vite failure isolation), `1b0479adbc3fdf9fbb0d2d1ab520692df40d2f28` (failure-path regression), `36771eb1383d23299301639a37624a0a973f1724` (HTTP close error handling), and `b71d043fa658cb96abccc1e6e445238e9c142268` (HTTP close error regression).

## 2026-12-29 — Vite shutdown failure path

- Added **AIMI-24-36 (LOW)** to the consolidated remediation register.
- Corrected shutdown status handling so a Vite close rejection is logged, HTTP close still proceeds, and the process exits non-zero even when worker drain and HTTP close succeed.
- Added a Vite-only failure regression asserting HTTP close is attempted and exit code is 1.
- Code commit: `3a28c18dbd8c6089d70f8782307f2ff0315641b2`; regression test commit: `c4c23bce4d8bbcd4626144e9bb6e97ecd6c62384`; register commit: `0bdbc3e48c9bfb612cb057ada1cfc900f02c51af`.
- Exact-head CI for the updated branch must pass before this item is considered verified. No merge, live SQL operation, AI Studio sync, or publish.


## 2026-12-29 — worker restart, cursor and concurrency review

- Exact PR #232 head `adfb296ce84dd50e78e89c4436d1a55319bd7664` passed all six exact-head CI jobs: main verification, Module 12 frozen replay, Dashboard focused refresh tests and independent build, EMA21/RSI14 focused tests and independent build.
- Reviewed Event Store lease recovery and retry backoff, consumer acknowledgement ordering, Forecast Lifecycle persisted cursor, Forecast Generation per-symbol cursor, Feed Poller round-robin cursor, Price Context Refresh page/evidence cursor, SQL checkpoint mirror, and filesystem lock semantics.
- Restart review: Feed Poller, Forecast Generation, Forecast Lifecycle and Price Context Refresh persist JSON progress. Event Consumer reclaims expired leases after capped exponential backoff; the consumer persists Casebook evidence before acknowledgement, and replay uses idempotent case upserts. Forecast Lifecycle cursor advances after a bounded batch; a crash before cursor write replays that batch through the idempotent Forecast Ledger lifecycle resolver. Forecast Generation persists after each completed symbol and retries a failed symbol without advancing past it.
- No additional confirmed defect was identified; no speculative finding or code change was introduced.
- Multi-process/multi-host locking is not established: `withFileLock` serializes only within one Node process. SQL checkpoint mirror is opt-in, non-blocking and write-only; it is not currently read for restart recovery. AIMI-24-13 therefore remains partial. Live PostgreSQL connectivity/concurrency/parity and persistent-host filesystem behavior remain unverified.
- No live SQL operation, migration, merge, AI Studio sync, or publish.


### M2M trigger and scheduled Brain workflow audit — 2026-12-29

- Reviewed the GitHub Actions Brain workflow/CLI, `POST /api/brain/run`, Admin token signing/verification, and coordinator serialization.
- AIMI-24-01 and AIMI-24-04 / S0-10 remain OPEN: Actions still performs Brain work and commits JSON state; the Brain endpoint is protected by a broad 24-hour Admin bearer session, not machine-to-machine authentication. No OIDC issuer/audience/subject validation or one-use signed-trigger replay protection exists in the reviewed code. No secret or runtime credential was exposed or changed.
- New confirmed schedule finding AIMI-24-38: morning cron `20 3 * * 1-5` UTC runs at 08:50 IST, 50 minutes later than the agreed 08:00 IST report. EOD `30 10 * * 1-5` UTC correctly maps to 16:00 IST. Fix only after trigger-only architecture is safe; target morning cron 02:30 UTC.
- Six-hour risk-watch invocation is a separate lightweight refresh path, not a full report and not evidence of continuous monitoring.
- Audit-only: no code/workflow/secret/database change, no trigger call, no AI Studio sync or publish.


### Free-tier scheduling / trigger feasibility audit — 2026-12-29

- Reviewed the actual open AI Studio app tab/runtime log and official Google/GitHub platform documentation. The app tab reports the existing app and GitHub sync; visible backend logs show AIMI schedulers starting and the backend restarting. This confirms restart exposure, not continuous background uptime.
- Google Starter Tier documentation: AI Studio publishes a Cloud Run service; it scales to zero when idle and Starter Tier exposes a curated service bundle, not arbitrary Cloud products. Cloud Scheduler availability in this tier is not established. Its three-job free allowance is per billing account, so it is not a viable assumed solution under the no-billing constraint.
- GitHub public-repository Actions standard runners are free, but scheduled events can be delayed/dropped, run only from the default branch, and are disabled after 60 days without repository activity. New confirmed finding AIMI-24-39 added to register.
- Candidate design only: keep execution in AI Studio; make GitHub Actions a trigger-only public-repo workflow requesting a short-lived GitHub OIDC JWT; verify signature/JWKS plus issuer, fixed audience, repository, ref, exact workflow, event, exp/nbf server-side. This does not assume Firebase tokens or Google WIF are available. Require durable unique-JTI replay receipts and stable run-id idempotency in verified shared storage, then an idempotent due-cycle planner with catch-up, checkpoints, heartbeat and alerts. If durable receipt storage cannot be proven, do not activate.
- No code/workflow/secret/runtime/DB change, no new app, no billing, no SQL operation, no migration/backfill, no trigger call, no merge, no AI Studio sync or publish.


## 2026-12-29 — Scanner snapshot validated-session date correction

- Confirmed from the live AI Studio logs that Forecast Generation receives `sessionDate: null` and `scannerSymbols: 0`; Feed Poller likewise receives zero Scanner symbols despite independent announcement ingestion.
- Source audit identified a date-contract mismatch: `getLatestSessionRefIso()` is an audit/calendar reference date (today in IST when no newer session exists), not the latest validated Bhavcopy session. The old adapter compared Scanner `row.latestDate` against that calendar date and discarded rows from the most recent completed EOD session.
- PR #232 now exposes `getLatestValidatedSessionDate()` from the validated Bhavcopy session set and the read-only AIMI adapter uses that value. Added a regression with audit reference 2026-12-29 and validated EOD session 2026-12-28.
- Recorded as AIMI-24-40 in the consolidated remediation register. Exact PR head `ff9d65f6e7d01327b9f09da2995135c8292e37a6`: main CI run 52515039939, Dashboard focused run 52515039893, and EMA21/RSI14 focused run 52515039930 all SUCCESS.
- The PR remains Draft/unmerged and AI Studio remains synced to main. This code correction is therefore not yet active in the live AI Studio runtime. No merge, AI Studio sync, publish, or deploy.


## 2026-12-29 — Read-only Bhavcopy archive continuity evidence

- Inspected GitHub main tree at `b0e894ce87a12ae71d66c62897de0d6c5d778e40`: 220 canonical Bhavcopy archive filenames, 2026-02-05 through 2026-12-28; filename dates align with 220 expected NSE weekday/special sessions using the repository calendar, with no missing dates or non-canonical filenames.
- Selected CSV payload checks (including 2026-12-28) passed required-header, single DATE1, row-shape, duplicate SYMBOL|SERIES, and delivery-row spot checks.
- This does not prove the AI Studio runtime filesystem or all 220 CSV payloads passed `auditBhavcopyArchiveContinuityAsync`. Current logs still lack an explicit BhavcopyAudit COMPLETE line and a live Scanner row count. Runtime archive readiness remains unproven; no code/data was changed and no refresh, migration, sync, or publish was performed.


## Scanner adapter real-pipeline integration regression — 2026-12-29

- Added a real `NsePipelineEngine` integration test to `server/agentScannerAdapter.test.ts`. It creates a temporary archive with 100 EQ rows matching the checked-in security master, with Bhavcopy session 2026-12-28 and audit reference 2026-12-29 (`asOfEodClosed=false`).
- Invokes `createAgentScannerAdapter(pipeline).readSnapshot()` and asserts READY, validated EOD session 2026-12-28, rowCount 100, exact expected symbol set, each row's `asOfSessionDate`, and read-only status. Temporary files are cleaned in finally.
- Commit: `d986b4e1b457be48cf51843e80bbb96f35d7f66c`.
- Exact commit verification: CI run `52518319438` SUCCESS; both `verify` and `module12-frozen-replay` jobs completed successfully. Dashboard focused run `52518319430` and EMA21/RSI14 focused run `52518319864` also SUCCESS.
- This proves the tested source integration path only. It does not prove live AI Studio Scanner snapshot readiness or activate the fix there; PR #232 remains Draft/unmerged. No merge, sync, publish, SQL migration, or live DB operation.


## AIMI-24-41 — Forecast session-date contract alignment — 2026-12-29

- Source audit found two additional consumers of the calendar audit reference date: historical analogue forecast issuance and forecast lifecycle resolution.
- Changed both to consume the explicit validated EOD session date from `NsePipelineEngine.getLatestValidatedSessionDate()`. Both fail closed when no valid date is available.
- Added regression tests for the calendar-reference-date-is-newer-than-validated-session scenario; updated dependency mocks to the new read-only validated-session contract.
- Commits: `1ca50c62`, `d32f6800`, `fc00beab`, `57b3fb34`, `73faf615`, `3aa2c00e`.
- Exact-head CI is not yet visible/verified. Test outcome remains PENDING.
- PR #232 remains Draft/unmerged; no AI Studio sync or publish.


## AIMI-24-42 — Price Context validated-session alignment — 2026-12-29

- Found the event price-context provider still used the calendar audit reference date for its as-of session.
- Changed readiness/evaluation to use the explicit validated NSE EOD session date.
- Added regression coverage with validated session 2026-12-28 and a later 2026-12-29 row; asserts no as-of or observed-session leakage beyond validated EOD.
- Commits: `065b98fd`, `d7595307`.
- Exact-head CI pending/not visible; test outcome remains unverified.
- PR #232 remains Draft/unmerged; no AI Studio sync/publish.


## AIMI-24-42 — Price Context validated-session alignment — 2026-12-29

- Corrected Event Price Context readiness/evaluation to use the validated NSE EOD session instead of the audit/calendar reference.
- Added regression coverage with validated session 2026-12-28 and a later 2026-12-29 row; Context cannot advance beyond validated EOD.
- Lifecycle typecheck issue surfaced by first CI run and corrected: explicitly typed the locked cycle result and returned a tracked non-null promise while preserving in-flight deduplication.
- Code commits: `065b98fd`, `d7595307`, `c4c23bce`.
- Verification: focused Dashboard and EMA21/RSI14 checks PASS; Full CI typecheck/lint PASS; full unit/regression suite and production build still running.
- PR #232 remains Draft/unmerged; no AI Studio sync/publish.


## 2026-12-29 — Exact-head CI reconciliation and additional SQL/auth audit

- Verified latest code-bearing commit `c4c23bce4d8bbcd4626144e9bb6e97ecd6c62384`: Main CI run `52537311793` passed Typecheck, Lint, Unit/Regression Tests, Build, production server runner verification, and Module 12 Frozen Replay. Dashboard focused run `52537311878` and EMA21/RSI14 focused run `52537311817` also completed successfully. PR head `0d8ba8b0b8dea156ff02e00e17512818597b94fe` is documentation-only after the code-bearing commit.
- Confirmed **S0-25**: the AIMI SQL router composes Firebase `requireAuth` and Admin `requireAdminAuth` on the same `Authorization` header. These middleware validate different token formats, so protected SQL endpoints cannot pass both checks. Existing router tests mock both middlewares independently and do not cover the real chain.
- Confirmed **S0-26**: Casebook `deliveryPct` accepts any finite number, including values outside the valid percentage range, because it does not use the existing percentage parser.
- Confirmed existing **S0-03** source gap: Firebase `requireAuth` calls `verifyIdToken(token)` without revoked-token checking; current security tests only verify revocation for the separate Admin HMAC token.
- No code fix was made in this audit pass. No live SQL query, migration, backfill, or write; no merge, AI Studio sync, or publish.


### 2026-12-29 — Admin logout and Casebook outcome integrity review

- Confirmed **S0-27**: unauthenticated `POST /api/auth/logout` passes any Bearer string to `revokeToken`; the function trusts unverified payload `exp` / `jti` values for revocation-map retention and performs persistent writes. No logout rate limiter is wired. This creates a revocation-store growth/write-amplification path.
- Confirmed **S0-28**: `saveRevocationStore` swallows persistence errors and the logout route still returns success. If persistence fails, an in-memory revocation is lost after restart.
- Confirmed **S0-29**: Casebook outcome values can be written without a maturity date, then become write-once via SQL `COALESCE`; a later corrected outcome is ignored even though the premature value was masked while immature.
- These are audit findings only; no code was changed. No live DB operation, migration, merge, AI Studio sync, or publish.


### 2026-12-29 — Event Casebook capacity and Event Store size review

- Confirmed **S0-30**: `AgentEventCasebook.upsertEvent` creates one case per event/scope and appends each new event to every nearby same-scope case in a seven-day window. The 250-evidence cap is therefore reached for the oldest case at the 251st same-scope event in-window; the upsert throws, and Event Consumer retries then can terminal-fail the event. Existing Casebook tests do not cover the 250/251 boundary.
- Confirmed **S0-31**: Casebook adds new event/scope case records up to 20,000, then throws; no archival or compaction path exists in the reviewed module. This becomes a hard stop for new Casebook linking once capacity is reached.
- Confirmed **S0-32**: Event Store allows up to 10,000 records with payloads up to 64 KiB each, but has no aggregate document byte cap. Payload bytes alone can approach 625 MiB; each mutation rewrites the full JSON document. This is a bounded-count but excessive aggregate-size risk for the lightweight runtime.
- Audit-only: no code change, no live DB operation, migration, merge, AI Studio sync, or publish.


### 2026-12-29 — Brain report evidence, cycle identity and freshness audit

- Confirmed **AIMI-24-43**: Gemini synthesis prompt receives an aggregated compact summary (counts, sector names, limited shortlist verdicts), not the source-backed individual announcement/news/macro event records that the coordinator loaded. Macro cache contributes FII/DII data only. This is a capability gap against the agreed evidence-led market/geopolitical/corporate event research requirement.
- Confirmed **AIMI-24-44**: morning and EOD schedules pass no distinct cycle type or previous-report window; both invoke the same coordinator and the prompt is hard-coded to an EOD brief. No explicit intervening-24-hour review window is constructed.
- Confirmed **AIMI-24-45**: full morning/EOD runs do not request a fresh announcement/sector snapshot; only the separate six-hour risk-watch path forces those fetches. Full reports may therefore use stale cached source data.
- These are audit findings within the already requested AIMI capability; no new capability was implemented. No code change, live DB operation, merge, AI Studio sync, or publish.


### 2026-12-29 — Dependency advisory applicability check

- Confirmed the lockfile resolves nested `esbuild@0.18.20` through `drizzle-kit@0.31.11` and the legacy `@esbuild-kit/esm-loader` chain; `drizzle-kit` is in production dependencies while the app's direct esbuild dependency is `^0.25.0`.
- GitHub Advisory GHSA-67mh-4wv8-2f99 marks esbuild versions through 0.24.2 affected and 0.25.0 patched. The advisory specifically describes cross-origin access to the esbuild development server. No direct `esbuild.serve` call was found in repository source, so dependency presence is confirmed but runtime exploitability is not.
- S0-13 remains open for dependency-surface cleanup and compatibility verification; no lockfile or dependency changes made.


### 2026-12-29 — Brain coordinator idempotency audit

- Confirmed **AIMI-24-46**: the fast return path in `runSilentBrainCoordinatorUnlocked` checks the EOD session date and five desk sidecars, then refreshes only forecast context. It does not fingerprint announcements, Catalyst Sidecar, stock-news, macro/event-feed snapshots, or a report-cycle window. A newly arrived catalyst can therefore be skipped when the five desk sidecars remain unchanged.
- Required regression: hold session date and all five desk sidecars constant, mutate only a report-relevant news/Catalyst snapshot, and assert the coordinator does not take the fast cached return.
- No code change; no live DB operation, merge, AI Studio sync, or publish.


### 2026-12-29 — Brain run endpoint abuse and force-flag review

- Confirmed **AIMI-24-47**: `POST /api/brain/run` is Admin-protected but has no rate limit/cycle idempotency. A caller with a valid Admin token can repeatedly force full coordinator runs; the coordinator file lock serializes runs but does not deduplicate distinct forced requests, allowing compute/Gemini quota amplification.
- Confirmed **AIMI-24-48**: `Boolean(req.body?.force)` treats strings such as `"false"` as true, unintentionally bypassing the cached idempotency path.
- No code change; no merge, live DB operation, AI Studio sync, or publish.


### 2026-12-29 — Exact code-head reference correction

- Corrected the earlier register note: `e0087a9` was not the latest code-bearing commit. The latest code-bearing commit is `c4c23bce4d8bbcd4626144e9bb6e97ecd6c62384`.
- Verified Full CI run `52537311793` SUCCESS, Dashboard focused run `52537311878` SUCCESS, and EMA21/RSI14 focused run `52537311817` SUCCESS on that code head.
- Compared `c4c23bce` with current PR head `5522d33f866375eaecfcd9f6400a2a6285c60292`: only `docs/AIMI_CONSOLIDATED_REMEDIATION_REGISTER.md` and `docs/AIMI_PHASE1_DEV_LOG.md` changed after the code head. PR remains Draft/unmerged.


### 2026-12-29 — Six-hour risk-watch execution and persistence audit

- Confirmed **AIMI-24-49**: the workflow's six-hour command `--refresh-risk-watch --no-telegram` still calls `runSilentBrainCoordinator`. The flag bypasses the fast cache return and forces Sector Watch; the coordinator proceeds to the Gemini synthesis block when the configured API key is present. `--no-telegram` only suppresses Telegram. This is not a data-only refresh and can add four Gemini synthesis runs/day beyond the two agreed reports.
- Confirmed **AIMI-24-50**: the six-hour run executes in an ephemeral GitHub Actions workspace, does not call the AI Studio app's feed poller/Event Store endpoint, and the workflow's only persistence target is `data/research/brain/*.json`. Refreshed feed observations outside that path are not made durable across workflow runs.
- Required architecture remains trigger-only GitHub Actions plus authenticated AI Studio ingestion and durable event/checkpoint storage. No code change, no live DB write, no merge, AI Studio sync, or publish.


### 2026-12-29 — Forecast Ledger capacity and archive audit

- Confirmed **AIMI-24-51**: `agentForecastLedger.ts` caps the append-only ledger at 50,000 events and 128 MiB; append throws at either limit. The reviewed module has no archive/segment rollover path. Once the cap is reached, new forecast issue and lifecycle events cannot be appended. Each atomic write also preserves a full `.bak` copy. Existing Forecast Ledger tests do not cover capacity rollover/recovery.
- Lifecycle worker catches append errors and reports PARTIAL, but the underlying capacity condition remains permanent until an archive/rotation path exists; forecast resolutions cannot be persisted while at cap.
- No code change; no live DB write, migration, merge, AI Studio sync, or publish.


### 2026-12-29 — Production Admin signing-key durability audit

- Confirmed **AIMI-24-52** source-level risk: `assertProductionSecurityConfig()` in production warns and auto-provisions `data/research/.session_secret` when `SESSION_SECRET` is missing/weak; if filesystem persistence is unavailable, it keeps an in-memory random key. `getSigningKey()` also falls back to the same file/runtime key. On an ephemeral or per-instance filesystem, Admin HMAC tokens may fail verification after cold starts or when requests land on another instance.
- Actual AI Studio `SESSION_SECRET` configuration and whether any shared persistent mount exists were not observable from repository source; runtime impact is therefore not claimed as proven. Required gate: confirm a valid strong deployment secret exists without exposing its value, then make missing/invalid production configuration fail closed.
- No secret value was read or changed; no code change, live DB operation, merge, AI Studio sync, or publish.


### 2026-12-29 — Live AI Studio Admin secret warning verification

- Read-only inspection of the already-open AI Studio app's backend debug log showed the running production-mode server warning that `SESSION_SECRET` is only 6 characters and that it is auto-provisioning a fallback at `/app/applet/data/research/.session_secret`.
- This confirms the weak runtime environment value and that the fallback path is active. The secret itself was not read, copied, changed, or exposed. The persistence/sharing behavior of that file across cold starts and multiple instances remains unverified, so cross-instance token breakage is a conditional risk rather than a confirmed runtime failure.
- No settings or files were changed in AI Studio; no publish, pull/sync, merge, SQL query, or migration was performed.


### 2026-12-29 — SQL environment contract documentation audit

- Confirmed **AIMI-24-53**: runtime pool requires `SQL_HOST`, `SQL_USER`, `SQL_PASSWORD`, `SQL_DB_NAME`; Drizzle CLI requires `SQL_HOST`, `SQL_ADMIN_USER`, `SQL_ADMIN_PASSWORD`, `SQL_DB_NAME`. The checked-in `.env.example` documents none of these SQL variables. The SQL migration baseline doc explains schema adoption but not runtime-vs-admin credentials, connector/SSL setup, or a safe readiness checklist.
- This is a documentation/config-contract gap; actual AI Studio SQL env values were not inspected, and no conclusion is made that they are missing. No secret values read or changed; no DB query or migration performed.


### 2026-12-29 — Admin auth throttling durability audit

- Confirmed **AIMI-24-54**: `AuthRateLimiter` keeps login and setup attempts in process-local `Map` stores. Restart clears them; separate Cloud Run instances do not share counts. Existing tests prove per-process IP normalization and attempt thresholds, not cross-instance or restart behavior.
- Required remediation must remain no-cost/compatible with the AI Studio Starter Tier; do not add a paid service. No code change or runtime configuration change performed.


### 2026-12-29 — Consolidated remediation work started (Draft PR only)

- **S0-25:** Added dedicated `X-Admin-Token` support to Admin token extraction. Firebase `Authorization: Bearer` remains untouched. Updated the browser Admin helper to use the dedicated header while retaining Authorization fallback for legacy Admin-only calls; Firebase-authenticated fetches add the Admin header only when a valid in-memory Admin session exists. Added Admin verifier unit tests and HTTP route integration coverage. Live Firebase token verification remains unperformed.
- **AIMI-24-49:** The deterministic six-hour risk-watch refresh now skips Gemini synthesis even when `GEMINI_API_KEY` is configured. Added a regression assertion that the Gemini client is never invoked and synthesis remains deterministic. The six-hour workflow still runs the deterministic Brain coordinator and does not yet persist feed observations through the AI Studio Event Store; therefore this finding is only partially remediated.
- **AIMI-24-53:** Added runtime SQL and migration-admin variable documentation to `.env.example` and `AIMI_SQL_MIGRATION_BASELINE.md`, including least-privilege separation and the unverified Cloud SQL connector/TLS contract. Runtime env values and DB reachability remain unverified.
- **AIMI-24-13:** Clarified that local JSON state/cursors are read by the stateful workers for same-filesystem resume; the optional SQL mirror is write-only. Cross-instance/host recovery remains open and requires a verified shared durable store.
- Exact-head CI for the latest code is running; no merge, AI Studio sync/publish, live SQL query, migration, or secret change performed.


### 2026-12-29 — Production signing-key fail-closed remediation

- **AIMI-24-52:** Removed production auto-provision/local-file/process-random signing-key fallback. `assertProductionSecurityConfig()` now fails server startup when `SESSION_SECRET` is absent, shorter than 32 characters, or a known placeholder. Admin token signing independently fails closed as defense in depth. Added tests for missing, weak, valid production secrets and development behavior.
- **Operational consequence:** The current AI Studio runtime debug log previously showed a 6-character `SESSION_SECRET`. If this PR is later synced without first configuring a strong shared deployment secret, production startup will intentionally fail. Set/rotate the secret in AI Studio's deployment secret configuration before sync; do not disclose it in chat, commit it, or log it.
- This code is Draft PR only; no AI Studio secret was read/changed, no sync/publish, no live SQL operations.


## PR #232 — Price Context checkpoint diagnostics
- Added the existing opt-in, non-blocking SQL checkpoint mirror to the Price Context Refresh scheduler, with worker metrics and PARTIAL/SUCCESS status.
- Added an injected-mirror regression proving the scheduler records its identity/status/metrics.
- JSON cursor state remains authoritative; SQL mirror remains OFF by default. This is diagnostic coverage only, not durable or multi-host recovery.
- No SQL readiness probe, migration, live DB write, merge, AI Studio sync or publish.

- Follow-up: Price Context Refresh now serializes complete cycles across separate refresher instances within one Node process. Added a concurrent two-instance regression test to prevent duplicate cursor evaluation. This does not provide distributed locking or multi-host recovery.

- Follow-up: Forecast Generation and Feed Poller now serialize full cycles across separate worker instances in one Node process when sharing a state path. Added concurrent two-instance regression coverage for cursor advancement and duplicate avoidance. Multi-host coordination/recovery remains unresolved.

- Registered AIMI-24-55 (Forecast Generation concurrent cursor race) and AIMI-24-56 (Feed Poller concurrent cursor race). Both are coded with same-process cycle serialization and two-instance regression tests; distributed host locking remains open.

- Worker Recovery audit follow-up: added concurrent separate-instance regression tests for Forecast Lifecycle cursor serialization and Event Consumer queue claiming. These verify the existing same-process file-lock/lease behavior; they do not prove cross-host safety. No new defect is claimed from these two paths at this stage.

- Registered AIMI-24-57 and fixed consumer batch lease starvation by claiming events just-in-time, one at a time, while preserving the configured maximum work per cycle. Added slow-batch real-store regression coverage. Single-operation lease heartbeat and cross-host coordination remain open.

- Registered AIMI-24-58 and replaced the Price Context Refresh numeric-only resume position with a backward-compatible stable case/evidence identity cursor. Added insertion-order regression test; older newly inserted evidence is deferred to the next cursor wrap rather than permanently skipped.

- Registered AIMI-24-59. Event Consumer now renews an owned, unexpired lease during slow casebook writes; added owner/expiry fencing and a real-store slow-write heartbeat regression test. Lost lease prevents acknowledgement/failure mutation. Cross-host distributed lease remains open.

- Registered AIMI-24-59. Event Consumer now renews an owned, unexpired lease during slow casebook writes; added owner/expiry fencing and a real-store slow-write heartbeat regression test. Initial CI TypeScript diagnostics also exposed closure-narrowing issues in heartbeat/test assertions; both were corrected using explicit mutable state holders. Latest code awaits a fresh exact-head CI run.

- Worker Recovery audit added AIMI-24-60 (process-local file lock is not distributed atomicity) and AIMI-24-61 (10,000-event store evicts processed/failed records including dedupe keys). Both remain open pending verified transactional shared-store/immutable archive design; no unsafe workaround or history deletion added. PR CI at the then-current code head was still running.


- **AIMI-24-62 — HIGH — CONFIRMED / OPEN:** Forecast Ledger lifecycle append race. `resolveFromBars`, `invalidate` and `supersede` check the latest lifecycle state before acquiring the append lock. Inside the lock, `appendEvent` checks duplicate record IDs and capacity but does not re-check terminal state against the latest document or validate the complete next document. Concurrent incompatible terminal transitions can therefore append an invalid lifecycle sequence and make subsequent ledger reads fail schema validation. Registered in `docs/AIMI_CONSOLIDATED_REMEDIATION_REGISTER.md`; fix and race regressions are pending. No source change, merge, AI Studio sync, publish or live DB operation.


- **AIMI-24-63 — HIGH — CONFIRMED / OPEN:** Event Store dedupe silently treats a repeated `source + sourceEventId` as an exact duplicate without comparing event content. The existing regression deliberately replays the same source ID with a changed headline and expects the first payload to be returned as a duplicate. This can silently discard corrected or conflicting source evidence. Required: canonical immutable content hash; exact replay idempotent, conflicting replay returns deterministic conflict/diagnostic; tests for changed payload/time/symbols/URL, concurrent replay and restart. This is distinct from AIMI-24-61's dedupe-key loss after eviction. Audit finding only; no source fix, merge, AI Studio sync, publish or live DB operation.


- **AIMI-24-64 — MEDIUM — CONFIRMED / OPEN:** Casebook persisted-document validation omits referential-integrity invariants. `isCaseRecord` does not verify deterministic case identity, unique document-wide case IDs, or exactly one anchor evidence reference; `isCasebookDocument` only applies these weak per-record checks. Parseable but semantically inconsistent Casebook data can pass validation, causing ambiguous duplicate cases or broken evidence correlation. Registered in `docs/AIMI_CONSOLIDATED_REMEDIATION_REGISTER.md`. Required fix and malformed-document regression tests are pending. Audit finding only; no source fix, merge, AI Studio sync, publish or live DB operation.


- **AIMI-24-65 — MEDIUM — CONFIRMED / OPEN:** Event Store persisted-record validation omits identity and lifecycle cross-field invariants. `isAgentEventRecord` does not recompute `dedupeKey` / `eventId`, and `isStoreDocument` does not enforce document-wide uniqueness. Parseable inconsistent records can pass startup/read validation, making replay detection and eventId-based claim/ack/fail ambiguous. Registered in the consolidated register; source fix and malformed-persistence regression tests are pending. Audit-only; no source fix, merge, AI Studio sync, publish or live DB operation.


### 2026-12-30 — Consolidated register reconciliation (AIMI-24-55 through AIMI-24-65)

- Re-fetched Draft PR #232 metadata and the current register from the branch. PR remains open, Draft and unmerged; current head before this documentation commit was `6636f419c4a655a9a80dbdfe95e830eeab7aa6d`.
- Found a documentation-control gap: AIMI-24-55 through AIMI-24-65 had been described in the development log / appended register narrative, but were absent from the register's primary ID/status index. Added a structured index for all eleven findings with severity, status, affected call-sites, root cause/impact and required fix/regression evidence.
- Reconciled dependency gates: JSON-authority integrity fixes (AIMI-24-62/63/64/65) can be handled without live SQL; immutable archive/retention design (AIMI-24-51, AIMI-24-61, S0-30/31/32) must precede any capacity change; shared multi-host leases/checkpoints (AIMI-24-13/60) remain blocked on verified SQL runtime/schema/transactional behavior; external scheduler and M2M work remains blocked on durable authenticated AI Studio trigger/cycle infrastructure.
- Register update commit: `8ac99e34d635cc5656acd4023b6cfb5bd6390ce5`.
- CI boundary: this is a documentation-only commit. The last reported successful workflow runs were for an earlier code-bearing head; no exact-head CI is claimed for this documentation update. PR remains Draft/unmerged. No merge, AI Studio sync/publish, live SQL query, migration, or secret change.


### 2026-12-30 — AIMI-24-62 through AIMI-24-65 source remediation coded

- Re-read all three JSON-authority stores and their existing tests before changing code.
- AIMI-24-62: Added terminal-state recheck inside Forecast Ledger's append lock, supersession-target validation against the locked document, full next-document validation before write, and race/idempotency regression tests.
- AIMI-24-63: Added canonical immutable event-content comparison on source-ID replay. Exact replay remains duplicate; changed immutable content now throws `AGENT_EVENT_SOURCE_ID_CONFLICT`. Observation timestamp is excluded because it can legitimately vary between fetches.
- AIMI-24-64: Strengthened Casebook validation with deterministic case ID recomputation, exactly-one-anchor requirement, unique evidence IDs, scope consistency and document-wide case ID uniqueness; added malformed anchor persistence regression.
- AIMI-24-65: Strengthened Event Store validation with source/dedupe/event hash recomputation, document-wide uniqueness, and status-specific processed/lease/retry timestamp constraints. Added exact replay and conflicting replay coverage.
- Commits: `ace324dc6f6473621d33c561cfd48e7879a4ee6a`, `e031dc663ab216ff8a1c3dc3100d8c8e8866711e`, `5c2f65360a6795e32fbebd5ae0bd46fbf43d451e`, `263c6678420b9a564a82107b338630aac1fe2545`, `83fced4dddb864fa9cb65178f32cc6286da6d270`, `3debba539dc3d18d2ef1c4293eb6a57744cb4c8d`, `eafed4afe3ed9c92a1a964189c6ecf029db7f2c5`.
- Latest PR head before this log entry: `b73d3e657c8264157c3ef57549f00e0edda5242d`.
- CI: no exact-head workflow result has been verified for the latest code. Status remains CODED — CI PENDING. Do not mark any of these findings FIXED/VERIFIED until typecheck, lint, focused tests, full tests, build and exact-head CI pass.
- PR #232 remains Draft/unmerged. No AI Studio sync/publish, live SQL operation, migration, or secret change.


### 2026-12-30 — Latest exact-head verification check

- Latest source-bearing head: `2cafa64dc5b359c2823d2701b1e222bba0481394`. PR metadata confirms Draft/open/unmerged.
- The GitHub Actions run lookup and combined commit-status lookup returned no runs/statuses for this exact head. Historical CI on prior heads is not valid evidence for the new source changes.
- AIMI-24-63 implementation computes canonical immutable content hash from persisted event fields at replay time (not a separate persisted hash field); exact replay is idempotent, changed content conflicts. `observedAtUtc` is excluded as volatile.
- AIMI-24-62/63/64/65 remain CODED — CI PENDING. A GitHub connector commit did not expose a way to dispatch the existing workflows manually; no CI success is claimed.
- PR #232 remains Draft/unmerged. No AI Studio sync/publish, SQL operation, migration or secret change.

### 2026-12-30 — Retention and capacity cross-store audit continuation

- Re-inspected `agentForecastLedger`, `agentEventStore`, `agentEventCasebook`, `filePersistence` and the Event Consumer failure path.
- Confirmed the existing distinct capacity blockers remain open: AIMI-24-51 (Forecast Ledger 50,000 events / 128 MiB with no rollover), AIMI-24-61 (Event Store evicts terminal records and their dedupe history at 10,000), S0-30 (250 evidence refs per case; overflow throws and consumer retries/fails), S0-31 (20,000 Casebook cases; overflow throws), S0-32 (64 KiB per payload and 10,000 events but no aggregate serialized-byte budget; whole-file read/write plus `.bak` can exceed safe heap/disk budget).
- No cap was raised and no history was deleted. A safe solution needs immutable archive/segment storage, durable dedupe lookup, PIT-compatible reads, atomic rollover/restart recovery and backpressure that does not terminal-fail otherwise valid events. A simple truncation or larger cap is not acceptable.
- No additional independent retention defect was confirmed beyond these registered findings during this pass.
- These capacity items remain OPEN / DESIGN REQUIRED; no code change made for them. JSON remains authoritative; SQL/multi-host work remains blocked pending runtime and migration verification.


### 2026-12-30 — Retention and capacity cross-store audit continuation

- Re-inspected the Forecast Ledger, Event Store, Casebook, atomic JSON persistence and Event Consumer failure path.
- Confirmed distinct registered capacity blockers remain open: AIMI-24-51 (Forecast Ledger 50,000 events / 128 MiB with no rollover), AIMI-24-61 (Event Store evicts terminal records and their dedupe history at 10,000), S0-30 (250 evidence refs per case; overflow throws and the consumer retries/fails), S0-31 (20,000 Casebook cases; overflow throws), S0-32 (64 KiB per payload and 10,000 events but no aggregate serialized-byte budget; whole-file read/write plus .bak can exceed safe heap/disk budget).
- No cap was raised and no history was deleted. Safe remediation requires immutable archive/segment storage, durable dedupe lookup, point-in-time-compatible reads, atomic rollover/restart recovery and backpressure that does not terminal-fail otherwise valid events. A simple truncation or larger cap is not acceptable.
- No additional independent retention defect was confirmed in this pass. These capacity items remain OPEN / DESIGN REQUIRED; no code change made for them.
- JSON remains authoritative. SQL/multi-host recovery remains blocked pending runtime and migration verification.


### 2026-12-30 — Archive design and CI verification update

- Added `docs/AIMI_STORAGE_ARCHIVE_DESIGN.md` (commit `30125d5006d220e6182d93b884baac01d6ceba6a`) and recorded the design/dependencies in `docs/AIMI_CONSOLIDATED_REMEDIATION_REGISTER.md`.
- The design separately specifies immutable Forecast Ledger segments, immutable Event Store evidence plus durable dedupe and mutable queue state, and Casebook evidence segments plus versioned enrichment overlays.
- The design preserves PIT semantics, all source history, dedupe across rollover, lifecycle invariants, archive-aware consumer reads, bounded memory/I/O, explicit backpressure and interrupted-rollover recovery.
- AIMI-24-51, AIMI-24-61, S0-30, S0-31 and S0-32 remain OPEN; no archive code, migration or production write has been implemented.
- AIMI-24-60 remains a blocker pending proof of AI Studio filesystem persistence, atomic rename/flush guarantees and supported instance topology. Existing process-local file locks do not provide cross-host coordination.
- Source-bearing commit `d545ff3d801ef9d75aa67c56b410ac2c313136d7` passed exact-head CI run `52674480893`: Verify SUCCESS (1,335 passed, 0 failed, 1 skipped; typecheck, lint, build and production runner checks passed) and Module 12 Frozen Replay SUCCESS.
- Current PR head is documentation-only after `d545ff3d`; no separate CI run is available for that docs-only head. PR #232 remains Draft/unmerged.
- No AI Studio sync/publish, live SQL operation, migration, billing change or secret change.


### 2026-12-30 — Additional auth persistence audit finding (S0-33)

- Re-inspected `server/adminAuth.ts` revocation-store load/save and the current Admin auth regression suite.
- Confirmed a separate fail-open startup path: `loadRevocationStore()` catches malformed/unreadable JSON and silently continues with an empty `revokedTokens` Map. After restart, an otherwise valid unexpired Admin token previously revoked by logout may pass `verifyToken()` if the revocation file cannot be parsed.
- This is distinct from S0-28 (write failure during logout) and S0-27 (unverified token accepted into revocation persistence).
- Added S0-33 to `docs/AIMI_CONSOLIDATED_REMEDIATION_REGISTER.md`: fail Admin authentication closed when an existing revocation store cannot be loaded; preserve missing-file first-run behavior; add malformed JSON, wrong-shape and read-failure restart regressions.
- No source code changed for S0-33. It remains CONFIRMED / OPEN.
- The source-bearing code commit `d545ff3d` remains the CI verification anchor; this finding is audit-only and the PR remains Draft/unmerged.


### 2026-12-30 — Source CI status reconciliation

- Reconciled stale “CI pending” descriptions in the consolidated defect register against completed source-bearing commit `d545ff3d801ef9d75aa67c56b410ac2c313136d7` and successful workflow run `52674480893`.
- Current source verification: 1,335 unit/regression tests passed, 0 failed, 1 skipped; Typecheck, Lint, Build, production runner and Module 12 Frozen Replay all passed.
- Current PR head `b6d5723053accac6820fb3d52a2928c8937c0c73` is documentation-only after the verified source commit. It has no separate CI run.
- “Source CI PASS” does not mean merged, active in AI Studio, live SQL-ready, multi-instance durable or deployment-verified. PR #232 remains Draft/unmerged.


## Security audit continuation — S0-34 Admin first-claim concurrency (2026-12-30)

- Inspected the current Draft PR branch implementation of `server/adminAuth.ts` and its setup route in `server.ts`.
- Confirmed `activeClaimLocks` is a module-level in-memory `Set` keyed by `storePath`. It protects concurrent requests only inside one Node process; it does not provide cross-process compare-and-set around `getConfiguredSource()` / `readClaimedStore()` followed by `atomicWriteJsonSync()`.
- If two runtime processes/instances can access the same claim store, both can observe `unclaimed` and both can proceed. Their writes can race; one caller may receive a token for a passcode that is not the final persisted passcode. This is a confirmed source-level concurrency gap; actual AI Studio instance topology and shared-storage behavior remain unverified.
- Recorded as **S0-34 — HIGH — OPEN** in `docs/AIMI_CONSOLIDATED_REMEDIATION_REGISTER.md`. Required fix: atomic first-claim operation on a verified shared durable store, with a two-process race regression proving exactly one winner and restart consistency.
- Distinct from AIMI-24-60: S0-34 specifically affects the security-sensitive first-admin credential claim operation; AIMI-24-60 describes general process-local JSON lock limitations across Event Store / Casebook operations.
- No source-code fix, test execution, database write, migration, merge, AI Studio sync, publish, billing or secret change was performed.


## AI Studio independent runtime audit reconciliation (2026-12-30)

- Received user-provided strict read-only AI Studio runtime audit dated 2026-12-30 10:15 IST.
- Runtime report evidence: Node `pg.Pool` `SELECT 1` succeeds; required five SQL tables exist but contain zero rows. Core AIMI worker paths still use local JSON stores; SQL functions are exposed through `/api/aimi-store/*` routes but are not integrated into the background worker write paths. Recorded as AUDIT-RT-SQL-001; related to but broader than AIMI-24-13.
- Runtime report states Cloud Run filesystems are per-instance and unshared, with one observed instance at audit time. `withFileLock` is process-local. Refined interpretation: primary runtime concern is ephemeral per-instance state and divergent local stores, not a demonstrated race on a shared volume. Recorded as AUDIT-RT-STR-002; related to AIMI-24-60.
- Runtime report confirms in-process `setInterval` workers stop when Cloud Run scales to zero; external trigger and durable catch-up are needed. Recorded AUDIT-RT-SCH-003; related to AIMI-24-39.
- Runtime report confirms no server-side 08:00/16:00 wall-clock cron; workflow morning schedule is 08:50 IST and EOD is 16:00 IST. Morning schedule remains 50 minutes later than agreed target. Recorded AUDIT-RT-SCH-004; related to AIMI-24-38/39. No workflow change made.
- Runtime report says SESSION_SECRET env is missing and a per-instance file fallback is active. Current Draft PR #232 source inspection shows production validation rejects missing SESSION_SECRET; Draft is not merged/synced, so this is a runtime/source version difference. Recorded AUDIT-RT-SEC-005. No secret was read or changed.
- Runtime report finding AUDIT-RT-SEC-006 claiming POST routes lack admin RBAC is not confirmed against current Draft PR #232: `/events`, `/casebook`, `/forecasts`, and `/checkpoints` POST handlers explicitly apply `dependencies.requireAdminAuth`; health and checkpoint reads are also admin-gated. Marked NOT CONFIRMED / likely older runtime source or incomplete audit. Actual deployed revision still needs matching and non-admin 403 tests.
- No SQL dual-write, migration, schedule modification, secret change, billing change, source-code change, merge, AI Studio sync or publish was performed.


## Security audit continuation — authentication rate-limit client identity (2026-12-30)

- Reviewed `server/authRateLimiter.ts` and the complete `server.ts` Express app configuration.
- `AuthRateLimiter.getClientIp()` consults `req.ip` / `X-Forwarded-For` only when its explicit `trustProxy` option or Express `trust proxy` setting is enabled. The production app does not set that Express option and the singleton limiter uses default options, so it falls back to `req.socket.remoteAddress`. Also, setting only the limiter option would not be sufficient for real Express requests: `req.ip` is always present and resolves to the socket peer until Express itself trusts the verified proxy hop(s), so the raw XFF fallback is skipped. The existing unit test's synthetic proxied request omits `req.ip`, so it does not reproduce the real Express request shape.
- The runtime audit describes an AI Studio / Cloud Run proxy path. Behind a reverse proxy, the socket peer may identify the proxy rather than the end user; if that is the active path, unrelated users can share a login/setup rate-limit bucket and one user's failed attempts can lock out others.
- Recorded as **S0-35 — MEDIUM — source configuration gap; runtime client-IP effect not yet verified** in `docs/AIMI_CONSOLIDATED_REMEDIATION_REGISTER.md`.
- Required next verification: inspect only sanitized request metadata for socket peer, XFF hop count/addresses, and Express `req.ip` in the active AI Studio runtime. Then configure only the exact verified proxy hop(s); never trust arbitrary XFF or use blanket trust-proxy mode. Add spoof-resistance and multi-client isolation tests.
- This is distinct from AIMI-24-54: S0-35 concerns which client identity is selected; AIMI-24-54 concerns the limiter's process-local storage and reset/scale-out behavior.
- No source behavior, proxy setting, rate-limit behavior, database, secret, migration, deployment, AI Studio sync, or publish was changed.


## SQL migration compatibility audit — Event Store legacy hash backfill (2026-12-30)

- Reconciled the migration and SQL event writer: `drizzle/0000_aimi_shadow_contract.sql` adds nullable `aimi_events.content_hash` but does not backfill legacy rows.
- `src/db/aimiStore.ts` `appendAimiEvent()` handles a duplicate `eventKey` by selecting only `contentHash`; if it is null/missing, it returns `AIMI_EVENT_KEY_CONFLICT` without comparing the existing row's canonical fields.
- Thus an exact retry of a pre-migration event after schema adoption would incorrectly return HTTP 409. Runtime audit observed zero `aimi_events` rows and migration remains unapplied, so no current live impact is claimed.
- Recorded as **S0-36 — MEDIUM — confirmed source-level migration compatibility defect; migration not applied** in the consolidated remediation register.
- Required fix: deterministic migration backfill using the exact application canonical hash contract, or a safe legacy-row hash computation on conflict. Add migration/replay tests for exact legacy retry and changed-content conflict.
- No SQL write, migration, source-code fix, merge, AI Studio sync or publish was performed.


## SQL user-profile upsert audit — missing email claim (2026-12-30)

- Reviewed Firebase `requireAuth`, AIMI write routes and `getOrCreateUser()`.
- `/events` and `/casebook` pass `req.user.email ?? ''`; the SQL upsert replaces the existing email on UID conflict, so a token without an email claim can erase a previously stored email.
- Recorded **S0-37 — LOW — confirmed source-level profile-data overwrite** in the consolidated register. This is not an auth bypass. Runtime audit reported the users table empty, so no live row loss is claimed.
- Required fix: only update email when a valid non-empty claim is supplied, with SQL tests for missing, blank and changed email cases.
- No SQL writes, source changes, migration, merge, AI Studio sync or publish were performed.


## AI Studio deployed-revision authorization audit reconciliation (2026-12-30 10:40 IST)

- Reconciled the user's strict read-only AI Studio runtime audit against Draft PR #232 source.
- Runtime identity: exact Git SHA could not be established (`.git` absent and commit env vars null). Runtime source fingerprints were supplied for the AIMI router, auth middleware, SQL store and schema. The deployed `server/routes/aimiStoreRoutes.ts` fingerprint is `92aaba4ba2b03268f89290f60125640805c52de4277a12d2750bb1f402e22488`.
- Confirmed deployed router uses only router-level Firebase `requireAuth`; route-level Admin RBAC is absent on POST `/events`, `/casebook`, `/forecasts`, `/checkpoints` and GET `/checkpoints`. Missing/invalid Bearer token tests returned 401. Non-admin mutating POST was deliberately not executed; source inspection establishes there is no 403 guard, but no unauthorized write is claimed.
- Draft PR #232 source does contain `requireAdminAuth` on the mutating endpoints and checkpoint GET. The previous apparent contradiction is resolved: the Draft source patch is not merged or synced into the deployed AI Studio runtime.
- Recorded **AUDIT-RT-SEC-007 — HIGH — CONFIRMED deployed runtime RBAC gap; intended source fix exists only in unmerged Draft PR #232** in the consolidated remediation register.
- Runtime `GET /api/aimi-store/health` is absent and authenticated calls receive 404. Draft PR #232 adds an Admin-protected read-only `SELECT 1` endpoint. Because this endpoint is introduced by the Draft and no pre-existing monitoring contract was established, recorded it as a runtime parity observation, not a separately confirmed defect.
- Deliberate Draft/runtime divergence is not itself a defect and does not authorize merge/sync. PR #232 remains Draft/unmerged; no AI Studio sync, deployment, source behavior change, SQL mutation, migration, secret change or publish was performed.
- Runtime report confirms zero rows in the five SQL tables and no worker dual-write; this corroborates AUDIT-RT-SQL-001 / AIMI-24-13 and is not duplicated as a new finding.



## 2026-12-30 — Scheduler and report-cycle audit continuation

- Re-reviewed the scheduled workflow, CLI runner, Brain coordinator idempotency, five in-process worker bootstrap, feed poller, checkpoint mirror, and related coordinator tests.
- Confirmed existing open items rather than creating duplicate IDs: AIMI-24-01 / 24-50 (GitHub Actions still executes Brain in an ephemeral runner instead of trigger-only AI Studio invocation), AIMI-24-38 / AUDIT-RT-SCH-004 (morning schedule 08:50 IST rather than 08:00; EOD 16:00 IST correct), and AIMI-24-39 / AUDIT-RT-SCH-003 (no durable due-cycle catch-up, heartbeat, or missed-run recovery).
- Confirmed six-hour risk refresh intentionally avoids Gemini synthesis; it does not replace either full daily report and its ephemeral runner does not persist feed observations into the AI Studio Event Store.
- Additional evidence under AIMI-24-39: session-date/desk-based idempotency can reuse a same-session cached brief if an EOD trigger arrives before the current validated EOD Bhavcopy/snapshots are available. No morning/EOD cycle identity or late-data catch-up ledger exists in the reviewed path.
- No new unique defect ID added; no source changes or tests run in this audit-only continuation. No workflow change, secret change, SQL write/migration, merge, AI Studio sync, or publish.


## 2026-12-30 — AI Studio runtime findings reconciliation

- Reconciled the user's full strict read-only report for AUDIT-RT-REC-009 and AUDIT-RT-WRK-011..013 / AUDIT-RT-SEC-014..018 against the consolidated register and current Draft PR #232 source.
- Deduplicated WRK-011 against AIMI-24-40/41/42; SEC-014 against S0-03; STR-010 against AUDIT-RT-SQL-001 / STR-002 / AIMI-24-13; SEC-017 against S0-35; SEC-016 against AIMI-24-52 / S0-28 / S0-33 / S0-34; SEC-018 partially against S0-27 / S0-07; and the write-RBAC portion of SEC-015 against AUDIT-RT-SEC-007.
- Verified current Draft branch already has validated-EOD session date fixes for Scanner Adapter, Historical Analogue and Lifecycle, plus a persisted fair lifecycle cursor with restart tests, Admin RBAC on privileged SQL writes/checkpoint reads, and a 30/minute limiter on privileged AIMI POST routes. These are not active in deployed AI Studio until an explicitly approved sync/deployment.
- Retained two distinct runtime/source gaps for future consolidated remediation: REC-009 (AI Studio-local Firebase auth diagnostic regression; Draft middleware differs and logs verification errors) and WRK-013 (Forecast Ledger primary JSON corruption does not recover from a valid .bak). The Forecast Ledger and Casebook capacity portions of WRK-013 duplicate AIMI-24-51 and S0-30/S0-31.
- SEC-015's GET tenant-scope requirement and SEC-018's GET throttling remain policy-dependent; SEC-017's actual shared-proxy-IP effect remains unverified pending safe socket/XFF chain evidence. No assumptions were promoted to confirmed runtime incidents.
- Updated the consolidated remediation register with the reconciliation and evidence boundaries. No application source, tests, configuration, SQL data, migration, runtime state, secrets, GitHub merge, AI Studio sync or publish changed.


## 2026-12-30 — AI Brain report quality / partial-failure source audit

- Re-read the current main `server/brainCoordinator.ts` and `server/brainCoordinator.test.ts` paths and reconciled the findings against the Draft PR #232 register.
- AIMI-24-43 reconfirmed: the Gemini compact payload omits individual event headlines, source URLs, publication timestamps and verification details. This is already registered; no duplicate finding was added.
- Added AIMI-24-66 (HIGH, confirmed source audit): `defaultLoadBrainInputs()` loads core inputs without per-source failure isolation, and `runSilentBrainCoordinatorUnlocked()` awaits the loader outside a partial-result boundary. A source exception aborts desk processing and prevents deterministic/partial brief persistence. This is distinct from AIMI-24-45 freshness/refresh and AIMI-24-15 Feed Poller isolation.
- Added AIMI-24-67 (HIGH, confirmed source audit): any non-empty Gemini `output_text` is directly published as `executiveBrief` with `GEMINI_AI` status. No post-generation claim/evidence validation is applied. Existing tests cover positive stub outputs and compact payload construction, not adversarial unsupported claims. This is distinct from AIMI-24-43's missing-input-evidence defect.
- Evidence anchors: `server/brainCoordinator.ts` lines 628–727, 818–820 and 1374–1400; `server/brainCoordinator.test.ts` positive Gemini stub tests around lines 889–920, 1676–1727 and 2146–2244.
- These are source-level findings only; no live runtime reproduction is claimed. No code or tests were changed or executed. No SQL operation, migration, secret/config change, merge, AI Studio sync, deployment or publish occurred. PR #232 remains Draft/unmerged.


## 2026-12-30 — AI Brain announcement coverage status audit

- Added AIMI-24-68 (MEDIUM, confirmed source audit): runSectorWatchDesk() converts announcementsSnapshot === null into an empty list, reports announcementRiskCount = 0 and writes “0 item(s) tracked.” The Gemini compact summary carries the numeric zero without an availability state. A missing feed is therefore indistinguishable from a successful empty feed.
- Evidence: server/brainDepartments.ts lines 896–905; server/brainCoordinator.test.ts null-snapshot fixtures around lines 251–252, 295–307, 1368–1373 and 1996.
- This is related to AIMI-24-45's feed freshness/partial status but records the distinct false-zero projection. Required fix: separate available-empty from unavailable/stale and carry source status into deterministic and Gemini report data, with explicit regressions.
- No code or tests changed or executed. No runtime write, SQL operation, migration, merge, AI Studio sync, deployment or publish.


## 2026-12-30 — Reconcile user-supplied AI Studio Brain Runtime Audit

- Reviewed the strict read-only runtime report for Cloud Run revision `ais-dev-26pwc3yzi2dskt6b5sdku4-00008-xv8`. The report did not expose a Git SHA; deployed source identity remains unverified. Runtime observations are attributed to the supplied report, not claimed as independently reproduced.
- Reconciled all eight report IDs AUDIT-RT-BRN-019..026:
  - BRN-019 folds into AIMI-24-43 (missing macro/news/Event Casebook evidence in Brain/Gemini) and existing forecast/runtime persistence findings.
  - BRN-020 is partly covered by AIMI-24-43 for Gemini input evidence; downstream DTO/UI traceability is separately registered as AIMI-24-69.
  - BRN-021 added as AIMI-24-70: stale/partial empty filing cache can emit “koi negative filing nahi”.
  - BRN-022 added as AIMI-24-71 for absent feed-health anomalies and missing persisted Gemini fallback telemetry. Trend Template 220/221 bar sufficiency is separately AIMI-24-74.
  - BRN-023 added as AIMI-24-72: coordinator SL input mapping omits openPrice and sector metrics supported by the tagger.
  - BRN-024 is covered by AIMI-24-45 and AIMI-24-46 (refresh and evidence fingerprint/cache invalidation).
  - BRN-025 is covered by AIMI-24-44 (Morning/EOD cycle separation).
  - BRN-026 added as AIMI-24-73: official nsearchives.nseindia.in archive host is absent from NSE verification allowlist.
- Existing AIMI-24-43, 24-44, 24-45, 24-46 and 24-66..68 were updated conceptually with runtime evidence; no duplicate IDs were created for their same root causes.
- New IDs AIMI-24-69..74 are recorded with affected files, root cause, impact, required fix and regression tests in the consolidated register.
- Runtime reported tests: 65/65 pass, but these use mocked inputs and do not prove the affected live integrations. Live Gemini output was not verified. No POST /api/brain/run was issued.
- No application source, tests, runtime, database, files, secrets, migration, merge, AI Studio sync, deployment or publish was changed. PR #232 remains Draft/unmerged.


## 2026-12-30 — Telegram digest dedup persistence audit

- Inspected `server/telegramAlerts.ts` send/dedup flow and `server/telegramAlerts.test.ts`.
- Added AIMI-24-75 (MEDIUM): successful Telegram send can be reported even when local dedup state persistence fails, allowing duplicate digest/chunk delivery after process restart. `persistState()` catches and logs atomic-write errors without propagating a persistence result; current tests cover successful persistence/restart but not write failure after accepted send.
- This is a delivery receipt durability defect, distinct from Brain cache idempotency (AIMI-24-46), report cycle identity (AIMI-24-44), and Cloud Run per-instance JSON persistence (AUDIT-RT-STR-002). The latter increases runtime exposure but is not used as the sole root cause.
- Required remediation and failure-injection regression test are in the consolidated register. No source/tests/runtime/database/secrets were changed; no Telegram message was sent; no sync/deploy/publish/merge.


## 2026-12-30 — Evidence lineage runtime audit reconciliation

- Reviewed the user-supplied strict read-only Cloud Run lineage report for revision `ais-dev-26pwc3yzi2dskt6b5sdku4-00008-xv8`. Runtime Git SHA is unavailable; runtime cache counts/records remain operator-reported evidence, not independently reproduced here.
- Reconciled the proposed LIN-027..030 candidates against source and existing AIMI-24-69..74 findings. Existing evidence omissions, output URL loss, NSE hostname verification and 220/221 history gap remain mapped to existing IDs; no duplicate IDs created.
- Added AIMI-24-76: live Event Store/Casebook contamination by a synthetic `Test Wire` event at `https://example.com/geo`; explicit test-fixture/placeholder rejection and isolated test storage required. Exact insertion path remains unverified; do not delete the live record during audit.
- Added AIMI-24-77: repeated bulk/block normalization can append prior rendered `verificationNote` text again, causing diagnostic-note bloat. Recompute/deduplicate structured reasons; test idempotent repeated merges.
- Added AIMI-24-78: Market Announcements shared memory/disk cache does not key by shortlist/screener scope; poller and other callers can reuse/overwrite different projections. Add scope fingerprint/namespaces and caller-order integration tests.
- Did not create separate IDs for the report's 18 bulk-deal duplicate tuples, six legacy stock-news ID collisions, or ENGINERSIN/Ameya symbol misattribution: exact causes/consumer impact were not established. Keep them as targeted reproduction items; do not invent per-deal URLs or exact UTC timestamps.
- No application source/tests/runtime/database/secrets/migration were changed. No sync, deploy, publish, merge or live data repair was performed. PR #232 remains Draft/unmerged.


## 2026-12-30 — Forecast / Casebook PIT and Brain report recovery source audit

- Reviewed current Draft-branch source for `agentForecastLedger.ts`, `agentBrainForecastContext.ts`, `agentEventCasebook.ts`, `agentForecastLifecycleWorker.ts`, `agentForecastGenerationWorker.ts`, `brainCoordinator.ts`, `filePersistence.ts`, and their focused tests.
- Forecast issue validation rejects evidence observed, ingested, or Casebook-linked after issue time. Brain forecast projection filters issue time and ledger-recorded time against the requested UTC cutoff, and suppresses lifecycle outcomes recorded after cutoff. Calibration summary applies issue, resolution and ledger-recorded cutoffs. Focused tests cover future issue, late-ingested issue, post-cutoff lifecycle, resolution cutoff, and PIT calibration.
- Casebook exposes a same-symbol evidence query with event-time and observed-time cutoffs, with tests for after-cutoff evidence. However, the Brain Coordinator still does not consume the Event Casebook as a report evidence source; this remains existing AIMI-24-43 scope, not a new defect ID.
- Brain Brief persistence uses atomic write with backup preservation. Both raw/cached brief readers use `readJsonSafe` with backup recovery and explicit warning. Existing coordinator tests verify valid backup recovery for Brain Brief and desk snapshots.
- Forecast Ledger `loadDocument()` still parses only the primary file and throws on corrupt JSON; it does not attempt the valid `.bak`. The focused test currently verifies fail-closed behavior for corrupt primary but does not cover valid-backup recovery. This reconfirms existing `AUDIT-RT-WRK-013` and is not a new defect. Its separate capacity limits remain AIMI-24-51.
- No new unique defect ID was established in this source slice. Runtime existence/status of the Forecast Ledger, actual casebook content, and deployed revision parity remain unverified without a fresh read-only AI Studio runtime report.
- No source code/tests/runtime/database/secrets/migration changed. No sync, deployment, publish, merge or data repair performed.


## 2026-12-30 — Brain partial-failure and synthesis evidence boundary review

- Re-read `brainCoordinator.ts` default input loader, desk invocation, deterministic brief, Gemini compact payload, and focused tests after the Forecast/Casebook PIT pass.
- Confirmed existing AIMI-24-66: core `defaultLoadBrainInputs()` still has unisolated sequential source reads; only optional sector/announcement refresh uses `Promise.allSettled`. A core source exception can abort the cycle before a partial deterministic report is persisted. No duplicate ID created.
- Confirmed existing AIMI-24-67: Gemini receives compact aggregated desk metrics and only shortlist verdict summaries; non-empty `output_text` is accepted directly as `GEMINI_AI` without a post-generation claim/evidence validator. No duplicate ID created; AIMI-24-43 separately tracks missing source evidence in the model input.
- Confirmed existing AIMI-24-68: null announcements snapshot is collapsed to an empty list / zero announcement risk count in Sector Watch, making unavailable coverage indistinguishable from a valid empty response. No duplicate ID created; AIMI-24-71 tracks broader feed-health/fallback telemetry.
- Bull/Bear/Neutral event evidence is still not wired from the Event Casebook into Brain Coordinator. Casebook itself has same-symbol event-time and observed-time cutoff query support and focused tests; the missing coordinator integration is already AIMI-24-43. Forecast context carries counter-evidence/invalidation fields in its typed projection, but the compact Gemini payload does not forward the full counter-evidence/invalidation details; this is part of the already-recorded evidence-input gap, not a new independent defect.
- The Brain Brief primary cache is atomically written with backup preservation; its readers recover valid backups. Forecast Ledger primary-file recovery remains the separately tracked AUDIT-RT-WRK-013. No new unique defect ID established in this pass.
- No application source/tests/runtime/database/secrets/migration changed. No sync, deployment, publish, merge or live data repair performed.


## 2026-12-30 — Forecast / Casebook PIT & Brain recovery runtime audit reconciliation

- Reviewed the user-supplied strict read-only audit for Cloud Run revision ais-dev-26pwc3yzi2dskt6b5sdku4-00008-xv8 (reported latest validated EOD 2026-12-29; runtime Git SHA unavailable).
- Re-fetched the Draft branch source and regression tests for Scanner adapter, Price Context, Casebook, Forecast Generation, Forecast Lifecycle, Forecast Ledger, Brain Brief, Brain Departments and persistence.
- Reconciled AUDIT-RT-PIT-031: runtime still exhibits the old calendar-date bug, but Draft PR #232 already uses the validated EOD date in the Scanner adapter, Historical Analogue and Lifecycle source (AIMI-24-40/41/42). Runtime remains unsynced; no new duplicate finding.
- Reconciled AUDIT-RT-PIT-032: runtime Lifecycle cursor is absent, but Draft source already persists a fair rotating cursor with restart coverage (AIMI-24-08). AIMI-24-13 remains the separate SQL/durable multi-host checkpoint gap.
- Reconciled AUDIT-RT-PIT-033 to existing AUDIT-RT-WRK-013: Forecast Ledger primary-only read still cannot recover a valid .bak. This remains open.
- Added AIMI-24-79 (HIGH): Forecast Generation advances past DATA_QUALITY_BLOCKED / INSUFFICIENT_HISTORY symbols and can mark the session complete, preventing same-session retry after data recovers. Persisted unavailable reason is also missing.
- Added AIMI-24-80 (MEDIUM): Casebook returnAfter1/3/5 values include the event-session bar; T+1/T+3/T+5 values are one session short versus their names and the Forecast Ledger forward-bar horizon semantics.
- Added AIMI-24-81 (HIGH): loadCachedBrainBrief catches corrupt-primary/no-backup errors and returns a normal empty snapshot; GET /api/brain/brief can return HTTP 200 and falsely represent corruption as never-run.
- Added AIMI-24-82 (HIGH): runtime future-dated Price Context values cannot be corrected downward because Casebook attachPriceContext rejects any lower asOfSessionDate. Draft provider uses validated EOD date, but the old bad values can remain latched until a narrowly scoped correction rule exists.
- Added AIMI-24-83 (MEDIUM): Historical Analogue evidence cutoff hard-codes 10:00Z/15:30 IST for all sessions; special-session close times require validated session-calendar metadata.
- PIT-036 duplicate anchored cases were not accepted as a defect: the case identity is deliberately event-anchor-specific and nearby evidence is linked into related cases. Need a clear product contract and downstream double-count reproduction before changing the data model.
- PIT-037 was not accepted as a defect: current Scanner sector evidence is rejected fail-closed when it cannot prove historical membership. A PIT sector history source is needed; do not weaken the timestamp gate.
- PIT-038 folds into AIMI-24-43 (full counter-evidence, invalidation conditions and bull/bear conflict must survive the Gemini evidence projection); AIMI-24-67 separately covers output validation.
- PIT-039 folds into AIMI-24-71 (worker/feed health, unknown/unverified Casebook quality and full expandable counter-evidence/invalidation visibility).
- PIT-040 added as AIMI-24-81. PIT-041 is only partially established: desks are separately written, but the Brain Brief embeds all five desk snapshots and the normal GET path uses valid embedded snapshots; no proof that all five are mixed on the normal path. Keep generation-ID/concurrency testing as an open consistency gate, not a new confirmed ID.
- PIT-042 duplicates AIMI-24-45/46 (stale refresh/cache fingerprint) and AIMI-24-71 (Gemini fallback telemetry).
- Source inspection confirms Forecast Ledger horizon outcomes use bars strictly after the baseline (futureRows.slice(0, horizon)); Price Context T+ labels must be aligned without changing the independent eventSessionReturnPct field.
- No source code, tests, runtime, SQL rows, files, secrets, migration, workflow, merge, AI Studio sync, deployment, publish or billing change was performed. Draft PR #232 remains open, Draft and unmerged.


## 2026-12-30 — AI Studio runtime verification reconciliation (AIMI-24-79..84)

- Reviewed the user's strict read-only report for Cloud Run revision `ais-dev-26pwc3yzi2dskt6b5sdku4-00008-xv8`. Runtime Git SHA remains unavailable; exact source parity cannot be claimed.
- AIMI-24-79: runtime generation had 11 UNAVAILABLE cycles, zero forecasts and no ledger because Scanner adapter did not provide rows. Source defect remains confirmed: blocked/insufficient non-throwing results advance the cursor and can allow same-session completion. No worker trigger was run.
- AIMI-24-80: 344/344 non-null persisted Price Context records had T+1 equal to T0/event-session return; raw NSE Bhavcopy examples proved the actual first post-event session differed. Existing historical contexts require an explicit versioned/corrected recomputation plan; no live data rewrite.
- AIMI-24-81: runtime had zero Brain Brief/desk .bak files. Corrupt-primary/no-backup path is caught and returned as a normal empty brief; GET can return HTTP 200. No file corruption test was attempted.
- AIMI-24-82: runtime had 353/353 contexts with asOfSessionDate 2026-12-30 while validated EOD was 2026-12-29. The monotonic guard prevents a lower validated date from replacing the future value. This is a confirmed live data-correction blocker; no repair was performed.
- AIMI-24-83: runtime cutoff hard-codes 10:00Z/15:30 IST for every session; calendar includes Muhurat session metadata with EOD 17:00. Resolve from validated session metadata.
- PIT-041: all five sidecars and embedded brief matched the same generation at inspection time; no actual five-desk torn response was observed. However, lock-free reads and desk-first publication permit a torn fallback after interruption. Runtime also demonstrated a persisted 2026-12-29 brief enriched with later live Gemini-key/Catalyst/Sector Rotation/shortlist values. Recorded as distinct AIMI-24-84: hybrid-generation response without a shared generation/as-of identity.
- Draft PR #232 contains the older validated-EOD accessor fixes for AIMI-24-40/41/42, but no fixes for AIMI-24-79..84 yet. Runtime SHA unavailable, so deployed parity remains unverified.
- No application source/tests, runtime state, SQL data, secrets, migrations, workflows, deployment, AI Studio sync, publish, merge, or live data repair changed. Only this audit documentation and the consolidated remediation register were updated on the Draft PR branch.


## 2026-12-30 — AIMI-24-83 official-session-timing reconciliation

- Rechecked the runtime claim that the 2026 Muhurat session closed at 17:00 IST. The runtime calendar field is `special_scan_times.eod = 17:00`, which is the EOD scan/snapshot time, not the cash-equity exchange close.
- Official NSE Capital Market circular CMTR/76941 dated 19-Oct-2026 specifies the 08-Nov-2026 Muhurat session: cash-equity normal market for CAS securities closes at 15:15 IST, and the closing-auction session concludes at 15:30 IST. The official NSE market-timings page also distinguishes normal cash-market hours from post-market operations.
- Therefore the universal 15:30 IST / 10:00Z cash-equity cutoff is not contradicted by the 17:00 EOD scan timestamp. AIMI-24-83 is reclassified as NOT CONFIRMED for the asserted special-session bug. Do not change the cutoff to 17:00.
- A potential CAS-security-specific 15:15 cutoff is not implemented because no validated per-symbol CAS participation history is currently established. Keep that as a future evidence requirement, not a confirmed defect.
- Source references: NSE Circular CMTR/76941, https://archives.nseindia.com/content/circulars/CMTR76941.pdf ; NSE market timings, https://www.nseindia.in/static/market-data/market-timings .


## 2026-12-30 — Consolidated remediation source checkpoint

- Staged fixes for AIMI-24-43 through 24-84 as detailed in the consolidated remediation register. The main changes include PIT-bounded Event Casebook and macro-news evidence in Brain Brief, full source refresh and cache-scope isolation, distinct MORNING/EOD/RISK_REFRESH cycle windows, explicit feed coverage/fallback status, source URL/time provenance, complete-filing-coverage gates, forecast retry queue, strict post-event T+ horizons, Brain Brief corruption recovery, future-dated Casebook correction gate, and single-generation report responses.
- Added deterministic Gemini numeric/source-citation validation. This is intentionally described as PARTIAL: it does not constitute full semantic entailment validation; invalid output falls back to the deterministic brief.
- SL Post-Mortem now reads full validated Bhavcopy history for the PIT helper. Sector-index historical metrics remain unavailable until a validated PIT sector-index history source is added; current values are not substituted.
- AIMI-24-83 was reclassified after checking the actual NSE calendar schema: `special_scan_times.eod=17:00` is a scanner EOD time, not the exchange's cash-market close. Regular-session cutoff remains 15:30 IST; special sessions without authoritative close metadata now fail closed.
- Forecast Ledger backup recovery and SQL legacy replay/email-preservation fixes were staged. Telegram dedup persistence failures are surfaced, but durable cross-instance dedup remains open.
- Exact-head CI is NOT VERIFIED. The last available run (52701232187) was against older source head `41b923d2504f6ad8e77c625e37a3c342f7c5fad1` and failed Typecheck. The reported type errors were corrected in later commits, but GitHub did not create a new workflow run for the latest app-authored branch commits. No PASS claim is made.
- Open blockers remain: SQL-authoritative worker integration/checkpoint recovery, external scheduler + catch-up/heartbeat, trigger-only AI Studio architecture and durable feed ingestion, Forecast Ledger segmentation, shared auth/rate-limit/revocation/claim state, 221-session history sufficiency, user-configured stable SESSION_SECRET, deployed RBAC parity pending authorized sync, and the 08:50-to-08:00 morning schedule adjustment.
- No merge, deployment, AI Studio sync, publish, live data repair, SQL mutation, migration, secret change or billing change was performed. PR #232 remains Draft/unmerged.


## 2026-12-30 — AIMI-24-61 Event Store dedupe retention

- Added a compact immutable dedupe tombstone index before terminal Event Store record eviction. Exact replays remain duplicates after the full event payload has been evicted; changed immutable content conflicts.
- Tombstones are not pruned. A bounded index cap causes fail-closed ingestion/eviction instead of losing dedupe history. Existing v1 documents without tombstones remain backward-compatible.
- Added tests for replay after eviction, content conflict, and full-index behavior. Exact-head CI is still unavailable for the current app-authored branch head.

## 2026-12-30 — AIMI-24-85 Event Store cross-index validation

- During consolidated source review, found that active Event Store records and dedupe tombstones were checked for uniqueness separately, allowing a corrupted persisted document to contain the same event identity in both arrays.
- Updated `isStoreDocument()` to validate event IDs and dedupe keys across the combined document, preserving fail-closed behavior.
- Added a regression test that creates a tombstone through the Store API, injects a duplicate active record, and verifies the persisted document is rejected.
- Recorded AIMI-24-85 in the consolidated remediation register. Source and regression changes are committed on the Draft PR #232 branch; exact-head CI has not yet been observed for the newest head. No runtime data, SQL, migration, AI Studio deployment, sync, publish, or merge was performed.


## 2026-12-30 — Exact-head CI failure analysis and consolidated test remediation

- Exact-head CI run `52715967227` on commit `6903c0236f5af446f4306014aea036fa48207610` completed: Module 12 Frozen Replay PASS; Verify FAILED with 1,374 passed, 9 failed (including one parent suite count), and 1 skipped out of 1,384 tests. Typecheck, lint and NSE security-master validation passed; Build was skipped because tests failed.
- Reviewed every failing assertion and separated stale test fixtures/contracts from a real prompt-bound issue. Fixed the admin revocation test's unstable/undersized test secrets; separated a malicious lookalike exchange URL from an explicit reserved-placeholder URL; removed the valid backup in the Event Store corruption test so it tests cross-index validation; updated the Gemini validator's expected result shape; and aligned scanner reload fixtures with the already-required 221 validated sessions.
- Added bounded Gemini forecast projection: per-forecast counter-evidence, invalidation conditions and limitations are capped at two entries, context limitations at five, while total counts and truncation flags remain visible. Full persisted forecast records are not changed.
- Recorded the prompt projection issue as AIMI-24-86. All seven source/test files are in commit `43750b4ad8b3e5bc4e58178788f7fb7b8046d73a`; exact-head CI for this commit is not yet observed.
- PR #232 remains Draft/unmerged. No SQL/runtime data, migration, AI Studio sync, deployment, publish, secret, billing, or production state was changed.

- CI rerun trigger: the consolidated remediation files are now at commit `a9d274fe75af0d4608ac07aab5eb1768bf862f36`; a subsequent documentation commit will request exact-head validation. No runtime or deployment action is implied.


## 2026-12-30 — AIMI-24-87 checkpoint metadata bound

- Source review found that worker checkpoint projection capped the top-level error string but copied worker metadata without a serialized-size bound. Price Context passes its error list both inside metadata and as the top-level errors field.
- Added a 12 KiB serialized metadata ceiling. Normal metadata remains unchanged; oversized or non-serializable metadata is replaced with a bounded truncation summary (byte count when available, key count and up to 20 key names). The worker's own JSON state and cycle are not changed.
- Added regression tests for a large diagnostic/error array and circular metadata.
- Recorded as AIMI-24-87 in the consolidated remediation register. Exact-head CI has not yet run; no PASS is claimed. No runtime SQL write, migration, sync, deployment or publish was performed.


## 2026-12-30 — AIMI-24-88 complete checkpoint envelope bound

- Boundary review of AIMI-24-87 found that metadata could be below 12 KiB while the persisted JSON envelope exceeded 12 KiB after schema/status/count fields were appended.
- Updated the projection to measure the complete serialized envelope and fall back to the bounded metadata summary when the envelope crosses 12 KiB.
- Added a regression test using metadata just below the standalone limit. Exact-head CI pending; no live SQL write, migration, sync, deployment or publish was performed.


## 2026-12-30 — AIMI-24-89 Forecast retry exhaustion completion gate

- Source review found that retry exhaustion removes the blocked symbol from the retry queue and records an error, but the final completion marker is calculated without checking the error list. If the fresh cursor is already at the end, a PARTIAL cycle can still persist `completedSessionDate`.
- The same finalization predicate can mark completion after a ledger read error prevents processing when the fresh range is already exhausted.
- Registered AIMI-24-89 as HIGH. Required remediation: completion requires no unresolved errors, and exhausted symbols must remain durably unresolved without a hot loop. Regression cases must cover retry exhaustion after end-of-universe and ledger-read failure at end-of-universe.
- This commit records the finding only. No source fix, tests, runtime data, SQL, migration, AI Studio sync, deployment, publish, merge, secret, or billing change was performed.
