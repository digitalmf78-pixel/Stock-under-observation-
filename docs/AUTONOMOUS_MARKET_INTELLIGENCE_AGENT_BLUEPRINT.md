# Autonomous Market Intelligence Agent — Product & Technical Blueprint

**Status:** Requirements consolidation / design baseline only  
**Branch:** `docs/autonomous-market-intelligence-blueprint`  
**Date:** 2026-12-28  
**Scope:** Stock-under-observation NSE/BSE swing-research assistant  
**Implementation status:** Not implemented by this document. No production source, scanner rule, trading formula, or runtime behavior is changed.

## 1. Product purpose

Build a persistent, proactive, agent-like Market Intelligence system that watches the market and relevant global events, reasons across the existing Scanner's data and external verified information, investigates unusual stock behaviour, estimates scenario probabilities, and guides the user with evidence.

This is **not** merely a news summarizer, chatbot, static dashboard, or once-a-day AI Brain Brief.

The AI is a **research and decision-support agent**. The user alone decides whether to act. The system must not place orders, execute trades, or silently change the Scanner's decisions.

## 2. Non-negotiable boundaries

1. Reuse the existing NSE/BSE Scanner and its validated data as the primary Indian-equity data foundation. Do not create a parallel stock-selection scanner.
2. Do not change or override Scanner eligibility, stock selection, T1/T2/T3, Delivery A/B, existing technical/footprint thresholds, Entry/SL/Target/R:R formulas, capital/position/risk limits, or existing Deep View behavior.
3. AI research outputs are a separate, read-only intelligence layer. Never write AI scores back into Scanner scores or use them to silently promote/demote a stock.
4. Preserve the existing Upcoming Results list and workflow. Do not create a separate Results Engine. Research opportunities within the existing list only.
5. Use only evidence available as of the stated timestamp. Preserve source, publication time, retrieval time, effective market session, verification status, and data freshness.
6. Rumours, unverified social posts, stale caches, unknown sources, and missing evidence must never be presented as verified facts or treated as confirmed catalysts.
7. Show uncertainty honestly. A probability is not a guarantee or a price target.
8. Do not implement the deferred Fundamental / Quarterly P&L Module 26 as part of this work. Existing validated Scanner fundamentals may be consumed when available; missing data must remain unavailable.
9. No publishing or production deployment until the agreed audit, test, CI, and user-controlled Google AI Studio/runtime verification gates are complete.

## 3. Required agent capabilities

### AIMI-R01 — 24/7 market and event watch

The agent must operate independently of whether the user has the app open.

- During NSE market hours: monitor available live/near-live price, volume, breadth, sector and relevant scanner updates at a cadence supported by the licensed data source.
- Pre-market: review overnight global developments, geopolitical events, commodities, currencies, global indices, company disclosures and scheduled events.
- After market: reconcile official EOD/Bhavcopy data, update event outcomes, review the day's unusual moves and prepare the next session's watch.
- Weekends/holidays: continue monitoring material global, geopolitical, regulatory and corporate events; mark Indian cash-market data as closed rather than pretending it is live.
- Detect feed outages, stale data, delayed jobs and missed runs. Surface health/freshness status; never label a skipped run as a successful watch.
- A persistent cloud worker/scheduler and durable queue/state are required. An app tab, browser session, or infrequent GitHub cron alone is not a 24/7 runtime.

### AIMI-R02 — Existing Scanner data integration

Use the existing Scanner's validated data, without recalculating or changing its selection logic:

- NSE/BSE universe, symbol/security-master mapping and exchange series eligibility as already defined by Scanner.
- EOD Bhavcopy and historical OHLCV, latest validated session, price returns and gaps.
- Relative volume, volume bursts, traded value/liquidity, delivery percentage and multi-session delivery behaviour.
- Existing T1/T2/T3 and Delivery A/B classifications as contextual evidence only.
- Existing Swing Radar / observation list, EMA21/EMA44, breakout/retest and relative-strength fields.
- Existing Institutional Footprint signals, bulk/block deals, FII/DII data and sector rotation when available.
- Existing announcements, catalyst feeds, news sorting/trending, Upcoming Results and Deep View data.
- Existing logbook, trade/observation outcomes, Pattern Memory, Spike Casebook and agent episodic memory.

For every field, carry its as-of session, source, freshness, PIT validity and unavailable reason. Do not silently fill gaps with estimates.

### AIMI-R03 — Unusual price/volume movement investigation

When a stock shows an unusual price, gap, volume, delivery, turnover or volatility change:

1. Detect the anomaly against a valid historical baseline; require sufficient history and disclose the baseline window.
2. Check exchange announcements, results, order wins/losses, corporate actions, bulk/block deals, institutional disclosures, sector/global moves and credible news.
3. Identify whether the move is market-wide, sector-wide, company-specific, event-driven, technical, liquidity-driven, or unexplained.
4. Compare the event with prior verified events and historical price/volume analogues.
5. Separate confirmed cause, plausible contributor, correlation, and unknown cause.
6. Report the evidence and counter-evidence, the first known publication time, the stock's first reaction, and whether the news preceded or followed the move.
7. If no credible explanation is found, say **“cause not established”**; do not invent a narrative.

### AIMI-R04 — News and corporate-event intelligence

- Ingest and normalize relevant NSE/BSE filings, company disclosures, credible news, order wins, capacity expansions, contracts, earnings, management changes, corporate actions, regulatory actions and sector developments.
- Group duplicate/syndicated stories for activity counts while preserving every legitimate original item and its source link.
- Map an event to the correct issuer/security using validated symbol/ISIN mapping; unresolved mapping stays unresolved.
- Classify event direction as potentially positive, negative, mixed or unknown, with a reason and evidence quality.
- Preserve original publication and update timestamps; late-arriving and corrected disclosures must be visible.
- Keep ordinary-news recency and company-announcement date-window rules as already agreed for Catalyst Desk; do not silently broaden those windows.

### AIMI-R05 — Geopolitical and macro-to-stock impact reasoning

Continuously monitor material developments such as war/conflict, sanctions, trade restrictions, tariffs, shipping-route disruptions, supply-chain interruptions, energy/commodity shocks, central-bank decisions, currency moves and major policy changes.

For each material event:
- Explain the event in plain language and cite its primary/credible sources.
- Map direct and indirect exposures across Indian sectors and companies (import dependence, export markets, input costs, energy intensity, shipping/logistics, customers, suppliers, financing/currency exposure).
- Identify potential beneficiaries, adversely exposed companies and second-order effects.
- Distinguish short-lived sentiment impact from possible earnings/cash-flow impact.
- Build bull/base/bear scenarios, transmission channels, time horizon, assumptions, evidence and invalidation triggers.
- Avoid blanket claims such as “war benefits defence stocks” without checking valuation, order execution, input costs, exposure and price reaction.

### AIMI-R06 — Company and sector opportunity/risk discovery

The agent should identify:
- Companies with multiple fresh, relevant, independent catalysts.
- Sector leadership/weakness and rotation supported by price/volume/relative-strength evidence.
- Potential early accumulation, confirmed swing, distribution and trap-risk patterns.
- Stocks showing a mismatch between news/catalyst and market reaction.
- Risks where a positive headline is already priced in, or where negative evidence contradicts a bullish narrative.

This is a research overlay, not a replacement for existing Scanner filters or its maximum-position/capital rules.

### AIMI-R07 — Historical analogues and event study

- Compare current price/volume/sector/catalyst conditions with prior comparable cases.
- Use only point-in-time valid data and event timestamps; exclude look-ahead leakage, unverified rumours and unresolved/missing forward windows from matured performance statistics.
- When available, calculate forward returns at T+1/T+3/T+5/T+10/T+20 sessions, benchmark/sector excess returns, and MFE/MAE.
- Label immature samples as pending; disclose sample size and coverage.
- Historical Event Study work from closed-unmerged PR #30 must be compared against current main before reuse; do not assume it is integrated.

### AIMI-R08 — Probability and scenario forecasting

Provide calibrated, evidence-based probability estimates, not certainty.

For each stock/event/sector outlook, show:
- Bullish / bearish / sideways scenario probabilities (sum to 100% only when the model is genuinely estimating a complete mutually exclusive set).
- Horizon (for example 1, 3, 5, 10 and 20 trading sessions, where sufficient data exists).
- Expected direction/range or outcome distribution only when statistically supportable.
- Confidence/sample quality, source freshness, model version and last update.
- Key supporting evidence, opposing evidence and missing evidence.
- Conditions that would strengthen, weaken or invalidate the view.
- Explicit distinction between statistical probability, model confidence and data quality.

Use deterministic/statistical models for calculations and calibration; use the language model to investigate, synthesize and explain evidence. Do not let an LLM invent numerical probabilities. Low-sample or out-of-distribution cases must be labelled LOW_SAMPLE / UNAVAILABLE, not assigned false precision.

### AIMI-R09 — Pattern and strategy research lab

Explore patterns from the existing Scanner evidence, including:
- Early Accumulation and Confirmed Swing.
- Distribution / Trap Risk and trapped-supply hypotheses.
- Institutional-footprint proxies, delivery/absorption and volume-profile behaviour.
- Bulk/block-deal and F&O open-interest context.
- Breakout/retest, EMA21/EMA44 behaviour and relative strength.
- Catalyst + technical confirmation combinations.
- Pre-result accumulation and post-result gap/volume/breakout-retest behaviour, within the existing Upcoming Results list.

Historical notes discussed a separate 100-point research framework and Early Accumulation / Confirmed Swing / Distribution-Trap sections. Treat this as a **shadow research score only**, not a replacement for any existing Scanner score or threshold. Do not claim actual institutional identity or “trapped money” as fact; describe observable proxies and uncertainty.

New hypotheses remain SHADOW / RESEARCH until they have point-in-time historical tests, sufficient samples, positive expectancy after costs, stability across regimes and forward paper validation. Do not silently activate a new strategy.

### AIMI-R10 — Morning Intelligence Report

Before the Indian cash-market session, provide:
- Overnight global-market, geopolitical, commodity, currency and policy changes.
- Important company/sector announcements and upcoming scheduled events.
- Scanner-derived watchlist context, existing observation candidates and risk flags.
- Stocks with unusual fresh catalysts or unexplained moves.
- Sector winners/losers and likely transmission effects.
- Scenario probabilities and invalidation conditions.
- Data gaps, stale feeds and items requiring human verification.

The report should prioritize material changes since the prior report, not repeat unchanged news.

### AIMI-R11 — Proactive alerts and agent conversation

The agent must initiate an alert when a material trigger occurs, without waiting for the user to ask.

Examples:
- Unusual price/volume/delivery spike with investigation.
- New verified company filing or material order/earnings event.
- Geopolitical event with a credible company/sector exposure path.
- Forecast probability changes materially, or its thesis is invalidated.
- Risk/trap evidence emerges against a previously highlighted opportunity.
- A feed/job fails or critical data becomes stale.

Every alert must include why it fired, source links, timestamp, evidence quality, affected stock/sector, what changed, probability/horizon if available, and what would invalidate it. Support follow-up questions using the same event/stock evidence and preserve a traceable case history.

### AIMI-R12 — Memory, learning and forecast accountability

- Store each forecast as an immutable, timestamped record with data snapshot/version, source provenance, scenario probabilities, horizon, rationale and invalidation conditions.
- Resolve forecasts only when the required future market sessions have matured.
- Compare forecast distributions with actual outcomes; track calibration/Brier score or another appropriate proper scoring rule, directional accuracy, coverage, false alarms and performance by horizon, sector, event type and market regime.
- Keep failed forecasts and counter-evidence; do not rewrite history or selectively retain winners.
- Update model/calibration only through versioned, tested changes with out-of-sample validation.
- Preserve episodic memory of setup performance and recurring failure patterns without treating small samples as proven rules.

### AIMI-R13 — Human decision-support interface

The user should be able to open one AI Intelligence Desk and quickly understand:
- What changed?
- Why did it happen?
- Which stocks/sectors may be affected and how?
- What is the probability and over what horizon?
- What evidence supports and opposes the view?
- What would invalidate the thesis?
- What should be watched next?

The agent may guide, compare and warn. The user retains all decisions. No auto-order, auto-entry, auto-exit or automatic portfolio changes.

## 4. Current repository baseline and gaps (source inspection, not runtime certification)

Inspected current `main` source and workflow on 2026-12-28:

| Existing component | What it currently provides | Gap against the target agent |
|---|---|---|
| `server/aiAdvisorAgent.ts` | On-demand chat; gathers Scanner context, Radar picks, sector rotation, logbook, footprint, spike casebook, announcements, bulk/block deals and episodic memory; can use Gemini/web grounding | Primarily request-driven; not an autonomous continuous investigation loop |
| `server/brainCoordinator.ts` | Multi-department EOD Brain Brief, cached snapshots, risk refresh option and Telegram digest | Session/idempotency-oriented orchestration, not a persistent event-driven reasoning worker |
| `server/agentMemoryStore.ts` | Episodic setup/outcome summaries, lessons and red-flag patterns | Not a full forecast ledger with immutable probability records and calibration |
| `server/spikeCasebook.ts` | PIT-safe spike detection and historical analog casebook | Supports spike context; not yet an end-to-end live investigation and cause-attribution agent |
| `server/patternMemoryShadow.ts` | Shadow pattern clusters for T+5/T+10/T+21 with sample flags and confidence cap | Pattern memory is not equivalent to a calibrated forward probability engine |
| `.github/workflows/brain-watch.yml` | Scheduled 08:50 IST pre-market, 16:00 IST EOD weekdays, and a six-hour risk-watch workflow | Despite its name, this is scheduled batch execution, not continuous 24/7 monitoring; GitHub Actions should not be treated as an always-on market-data worker |
| `server.ts` | Runs the Brain after EOD catch-up and exposes manual Advisor/Brain endpoints | No verified always-on, event-triggered autonomous loop was found in the inspected call sites |

Repository source refs at inspection:
- `server.ts`: `cee97b7c2c95b0c3d6f25675aa87987ed96d5684`
- `server/aiAdvisorAgent.ts`: `f0eabc6417af427c16136853ba3580bb656a69e9`
- `server/brainCoordinator.ts`: `72c73473de4f8d90d5270dd9ca4e1a0e46afe5be`
- `server/agentMemoryStore.ts`: `12c8b52cac0c3e56722d4813ac290739abfcb3a6`
- `server/spikeCasebook.ts`: `679d604bea37a0661e4a9d84a5e206eb41788dbe`
- `server/patternMemoryShadow.ts`: `929699b9ec9a8b3078c57338a1c8036e9fb210b8`
- `.github/workflows/brain-watch.yml`: `e377149e1b838a3fd64cd5f66567b8a69d49e618`

This is a targeted source inspection only. It does not certify all providers, runtime uptime, data entitlements, or every repository call path.

## 5. Proposed architecture

1. **Existing Scanner Data Adapter:** read validated Scanner snapshots/events through stable typed interfaces; never mutate Scanner state.
2. **External Event Connectors:** licensed/approved market feeds, NSE/BSE disclosures, credible news, global markets, commodities, FX and geopolitical sources. Each connector must expose source identity, timestamps, verification, rate limits and failure state.
3. **Ingestion & Event Bus:** deduplicate transport events, preserve originals, normalize symbol/ISIN/sector/entity links, persist raw and normalized event records, retry safely and make processing idempotent.
4. **Persistent Agent Orchestrator:** long-running worker plus durable scheduler/queue; trigger on new market bars, unusual moves, disclosures, geopolitical events, forecast invalidations and scheduled reports.
5. **Deterministic Research Services:** anomaly detection, event-window calculations, exposure mapping, historical analogues, risk and forecast probability/calibration.
6. **Reasoning Layer:** LLM tools call the deterministic services, gather cited evidence, compare hypotheses and produce explanations. LLM output cannot bypass evidence gates.
7. **Forecast Ledger & Outcome Evaluator:** immutable forecasts, maturity tracking, actual outcomes, calibration and versioned model evaluation.
8. **AI Intelligence Desk & Alerts:** reports, event/stock case files, push/Telegram alerts and conversational follow-up.
9. **Operations & Governance:** health checks, source freshness, job heartbeats, retries, dead-letter queue, audit logs, cost/rate limits, secrets, access controls and kill switch.

## 6. Delivery phases and acceptance gates

### Phase 0 — Audit and integration inventory
- Reconcile the complete AI Brain audit register and all active/partially addressed findings against current main and the user's Android/AI Studio observations.
- Trace every Scanner data field and source required by AIMI-R02.
- Inspect provider contracts, refresh limits, credentials, persistence, runtime hosting and alert channels.
- Compare PR #30 Historical Event Study against current main before reusing any code.
- Produce a requirement-to-file/test matrix and a complete defect/proposal register.
- **Gate:** no unresolved critical data-integrity, provenance, cache, security or runtime blockers.

### Phase 1 — Reliable agent foundation
- Typed read-only Scanner adapter, external event ingestion, durable event store, persistent worker/scheduler, idempotent processing, health/freshness and observability.
- **Gate:** demonstrable independent operation with app closed; recover after restart/outage; no duplicate event processing; no Scanner writes.

### Phase 2 — Event investigation and impact mapping
- Spike investigation, source-backed news/corporate event cases, geopolitical-to-sector/company exposure mapping, counter-evidence and alerts.
- **Gate:** replayable case studies with correct timestamps, source provenance and explicit unknown outcomes.

### Phase 3 — Probability and historical validation
- Event study, historical analogues, scenario probabilities, forecast ledger, maturity evaluator and calibration dashboard.
- **Gate:** no look-ahead leakage; sample-size controls; out-of-sample evaluation; probability calibration reported; weak samples marked unavailable.

### Phase 4 — Proactive intelligence experience
- Morning Intelligence Report, live event alerts, risk changes, stock/sector case files and follow-up agent chat.
- **Gate:** alert usefulness, freshness, duplicate suppression, delivery observability and user-facing runtime verification.

### Phase 5 — Strategy research and controlled learning
- Shadow discovery, Early Accumulation / Confirmed Swing / Distribution-Trap research, Upcoming Results research and paper validation.
- **Gate:** historical and forward validation, costs, regime stability, adequate sample sizes, versioned approval. No automatic strategy activation.

## 7. Cross-reference to the audit ledger

The existing AI Brain audit register in `AUDIT_PROGRESS.md` contains many implementation-quality findings (PIT alignment, data provenance, cache validation, freshness, scheduler false-success, forecast/report evidence, concurrency and UI contracts). Those findings remain governed by their original IDs and statuses; this blueprint does not mark them fixed or closed.

Specific relevant recorded findings include:
- AB-030 / AB-166: successful scheduled Brain Watch execution must be evidenced; skipped prerequisite runs must not appear green.
- AB-045 / AB-157: risk-watch source freshness and same-session refresh behavior.
- AB-022 / AB-158: freshness and notification-delivery truthfulness.
- AB-026: coordinator concurrency/single-flight behavior.
- AB-003 / AB-005 / AB-006 / AB-014 / AB-016 / AB-028: PIT membership, actual AVWAP evidence, complete liquidity/OHLC windows, trigger-date alignment and missing-evidence gates.
- AB-002 / AB-008 / AB-010 / AB-011 / AB-012 / AB-013 / AB-033: verified deal/filing/news provenance and freshness.
- AB-120 / AB-130: validated session date and separate observation/as-of date persistence.
- AB-144 through AB-156: persisted Brain/cache/sidecar/Pattern Memory schema validation.
- AB-162 through AB-168: API response contracts, Pattern Memory source dates and forward-window integrity, Brain Watch false-success, SL post-mortem evidence and event ordering.

Before implementation, re-read the live register and reconcile every status against current main; the historical notes contain earlier branch-state checkpoints that must not be mistaken for current main status.

## 8. Definition of done

The product is not considered the intended Autonomous Market Intelligence Agent until all of the following are demonstrated:

- It runs independently of the app being open and reports its heartbeat/last successful source refresh.
- It uses existing Scanner data as its primary Indian-stock evidence and does not modify Scanner rules or outputs.
- It detects and investigates unusual moves with traceable evidence and can honestly return “cause not established”.
- It maps material news/geopolitical events to potentially affected companies/sectors with explicit exposure logic and counter-evidence.
- It issues calibrated, horizon-specific scenario probabilities only when sample/data quality supports them.
- It stores every forecast, scores matured outcomes and exposes calibration/false-alarm performance.
- It produces pre-market intelligence and proactive, deduplicated material alerts.
- It retains failed hypotheses and makes no claim of learning without measured out-of-sample improvement.
- It never executes trades; the user makes every decision.
- Full audit, regression tests, exact-head CI, runtime uptime/data-source verification and user-controlled AI Studio/Android acceptance are complete.

## 9. Explicitly not claimed

- This document does not claim that the live agent already exists.
- A workflow named “24x7” is not proof of continuous uptime.
- A scheduled Brain Brief or on-demand Advisor is not equivalent to autonomous market surveillance.
- Historical pattern clusters are not automatically calibrated probabilities.
- A news headline or geopolitical event alone is not proof of stock impact.
- No code implementation, deployment, publication or production change is performed by this blueprint.
