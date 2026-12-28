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
