# AIMI Forecast Ledger v1 — Design and Audit Contract

Status: implementation design; no forecast probabilities are enabled by this document.

## Purpose

Create an auditable, append-only lifecycle for deterministic probability forecasts at 1, 3, 5, 10, and 20 validated NSE EQ trading sessions. This is separate from Pattern Memory, Spike Casebook, Event Casebook, and Episodic Memory. Those systems may supply evidence or historical observations, but none is itself a forecast ledger.

## Forecast target (v1)

The initial binary target is:

`P(CLOSE_ABOVE_BASELINE)`: probability that the symbol's close after exactly N subsequent validated EQ sessions is strictly above the baseline close at the forecast's as-of session.

- One forecast record per symbol, horizon, and forecast run.
- `pPositivePct` is deterministic output in [0, 100]; `pNonPositivePct = 100 - pPositivePct`.
- Outcome is 1 only when the exact N-session exit close is greater than the baseline close; otherwise 0.
- This is a directional research target, not a price target, return estimate, causal claim, or trading instruction.
- Any later neutral-band, benchmark-relative, or return-threshold target must be a new target/model version, not silently substituted into this series.

## Immutable issue snapshot

Every issued forecast must retain:
- globally unique forecast ID and schema version;
- symbol, horizon, target ID, probability, model/rule ID and immutable model version;
- exact issued timestamp, as-of NSE session date, baseline EQ close/date;
- point-in-time input feature snapshot and feature schema version;
- evidence references with source IDs, source timestamps, observed timestamps, source verification/freshness, and content hashes where available;
- sample count, distinct-symbol count, analogue-window definition, and quality flags;
- explicit limitations / counter-evidence / invalidation conditions.

No later refresh may rewrite the issue snapshot. An LLM may explain a forecast but may not set, modify, or round its probability.

## Append-only lifecycle

Use separate immutable lifecycle records linked by forecast ID:
- `ISSUED`: forecast and evidence snapshot.
- `RESOLVED`: outcome only after exactly N subsequent valid EQ bars are available.
- `INVALIDATED`: data-integrity or corporate-action reason prevents a valid resolution.
- `SUPERSEDED`: optional linkage to a newer forecast; the original remains in history.

A correction must eventually be represented by another append-only record with a reason, source provenance, and superseded record reference. The current implementation slice does not yet expose a correction event; it never edits or deletes an issued forecast or prior resolution in place.

## Point-in-time and resolution rules

- The probability engine may use only inputs observable by `issuedAtUtc` / `asOfSessionDate`.
- Historical training observations must have fully matured before the forecast's as-of date.
- Resolve only against exactly N subsequent unique, validated EQ sessions after the baseline session.
- Reject duplicate symbol/session rows, missing/invalid OHLC, zero-volume/non-traded rows, future rows, and unadjusted corporate-action discontinuities.
- Do not count calendar days, BE series, partial horizons, or nearest-session substitutions.
- Keep unresolved forecasts unresolved; do not backfill with current data.

## Calibration

For binary outcomes use Brier score on probability fraction:
`mean((pPositivePct / 100 - outcome)^2)`.

Reliability bins must be deterministic and expose forecast count, distinct-symbol count, mean predicted probability, observed positive rate, and sample-quality warning. Report by horizon and model version. Never pool horizons or model versions. Small samples must be labelled LOW_SAMPLE; even larger samples remain PROVISIONAL while overlapping forecast windows may be correlated. No “calibrated” claim without sufficient resolved data and stability evidence. Calibration metrics are research diagnostics, not a reason to auto-change a probability model.

## Persistence and API safety

- Separate schema-versioned ledger from current mutable summaries.
- Append under file lock and atomic write, with duplicate-ID/idempotency protection, a 50,000-event cap, a 128 MiB file cap, 16 KiB feature-snapshot cap, and bounded page reads.
- Validate every persisted nested field; corruption must fail closed and be surfaced, not silently overwritten.
- Admin-auth protect all issue, resolution, and read endpoints; do not expose private forecast/evidence history publicly.
- Filesystem locks are process-local in this repository. This ledger is not a multi-host transactional store and does not prove 24/7 durability. A durable cross-process database/queue remains separate infrastructure work.

## Existing source inventory

- `server/agentPriceContext.ts` is an event-reaction context, not a forecast generator. It currently contains 1/3/5-session event returns and five-session excursions only; it does not supply 10/20-session forecast probabilities.
- `server/patternMemoryShadow.ts` stores retrospective T+5/T+10/T+21 pattern outcomes for a limited historical Scanner snapshot cohort. It is shadow-only and does not store issued probabilities.
- `server/spikeCasebook.ts` stores retrospective five-session spike outcomes and analogue summaries, not probability forecasts.
- `server/agentEventCasebook.ts` stores linked event evidence and price context, not forecast lifecycle or calibration.
- `server/agentMemoryStore.ts` stores aggregate episodic lessons, not immutable forecast-level records.
- Main-branch checked-in research inventory at audit time: Pattern Memory 3,333 records / 384 symbols; T1/T2 snapshots 37 sessions / 1,337 rows; NIFTY cache 141 bars; spike casebook 344 cases; delivery Bhavcopy files 220. These are repository snapshot counts, not a guarantee of runtime availability or full-universe coverage.

## Required implementation stages

1. Schema, strict validators, append-only storage, idempotent issue and lifecycle append.
2. EQ-only horizon resolver for 1/3/5/10/20 with PIT/corporate-action/duplicate safeguards.
3. Deterministic probability engine using only matured historical observations; model version and feature provenance.
4. Brier/reliability aggregation with horizon/model isolation and conservative sample gates.
5. Admin-auth API, read-only research UI, and end-to-end PIT regression suite.
6. Runtime durability/24x7 proof is a separate deployment requirement; do not claim it from this filesystem ledger.

## Audit boundary

No changes to Scanner eligibility/ranking, T1/T2/T3, Delivery A/B, trading formulas, portfolio limits, Deep View, or automatic execution. No LLM-generated probabilities, no fabricated company exposure, and no calibrated-probability claims before measured evidence.


## Implementation slice in progress

- Added the versioned append-only ledger core, strict persisted-schema validation, issue idempotency, resolution/invalidation/supersession lifecycle, exact EQ-session resolution cutoff, and Brier/reliability summaries.
- Calibration output explicitly warns that overlapping windows may be correlated and uses only LOW_SAMPLE / PROVISIONAL labels.
- Added admin-authenticated read-only endpoints for ledger and calibration summaries. Forecast generation is deliberately NOT_ENABLED in this slice.
- Explicit follow-up: add a source-provenance-backed CORRECTED resolution event before any production data-correction workflow is enabled; until then, corrections cannot silently overwrite or replace existing outcomes.
- Regression coverage includes duplicate issue, exact horizon resolution, BE exclusion, duplicate EQ blocking, unresolved maturity, future-data cutoff, Brier score, horizon isolation, corrupt-store fail-closed, and future-observed evidence rejection.
- Exact-head CI and code review are pending.
