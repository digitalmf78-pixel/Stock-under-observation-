# AIMI Storage Archive and Retention Design

**Status:** Design proposal for audit/remediation planning only. No storage format, runtime behavior, SQL migration, or AI Studio deployment is changed by this document.

## 1. Problem statement

The current JSON stores are bounded by record-count or per-record limits but do not have a safe history-preserving rollover path. Increasing limits or deleting old records is not an acceptable remedy. The consumers also have different access patterns, so one generic archive file cannot safely replace all three stores.

Confirmed risks:
- AIMI-24-51 — Forecast Ledger: 50,000 events / 128 MiB ceiling; no archive rollover.
- AIMI-24-61 — Event Store: terminal records may be evicted at 10,000 records, removing source-event dedupe history and allowing replay.
- S0-30 — Casebook evidence: 250 evidence references per case; overflow fails an upsert and can eventually fail the queue event.
- S0-31 — Casebook cases: 20,000-case ceiling; no archive/compaction path.
- S0-32 — Event Store aggregate size: 64 KiB per payload and 10,000 records, but no aggregate byte budget; whole-document reads/writes plus backup copies can exceed practical heap/disk limits.
- AIMI-24-60 — Cross-process coordination: current file lock is process-local. Segmentation does not solve multi-process or multi-instance atomicity.

## 2. Non-negotiable invariants

1. No immutable source event, forecast issue/lifecycle event, or Casebook evidence is silently deleted.
2. Exact source replay remains idempotent after any number of segment rollovers and restarts.
3. Same source ID with changed immutable content remains a deterministic conflict; it never overwrites the accepted original.
4. Forecast issue and lifecycle history remains append-only. At most one incompatible terminal transition may be accepted.
5. Every query is point-in-time safe: event time, observed time, recorded/ingested time and requested cutoff retain their existing meanings.
6. Archive reads preserve existing ordering, pagination, symbol filtering, lifecycle selection, calibration and correlation behavior.
7. Storage exhaustion produces explicit backpressure/PARTIAL status. It must not evict pending work or turn valid events into terminal failures merely because history reached a cap.
8. Rebuildable indexes are never the sole source of truth. They can be regenerated from verified immutable segments.
9. A failed/incomplete segment write or manifest update is recoverable without losing the last committed state.
10. No claim of multi-host durability or recovery is made until actual AI Studio storage/runtime semantics and cross-process coordination are verified.

## 3. Common archive contract

Use a small shared archive layer with store-specific codecs and query semantics, not one generic database abstraction.

### Segment and manifest
- Each committed segment has store name, schema version, monotonically increasing segment sequence, first/last logical sequence, record count, byte count, creation time and cryptographic content checksum.
- Segment content is immutable after commit. A correction is represented as a new event or overlay, never an in-place edit.
- A manifest identifies the committed segment set and active writable segment. Manifest updates use write-temp, flush where supported, atomic rename and backup/recovery validation.
- Startup validates manifest and segment checksums. Incomplete unreferenced temporary segments are ignored/quarantined; committed segments with checksum/schema failure fail closed and are reported.
- Segment rotation is triggered by both record and byte thresholds, with conservative headroom for serialization, indexes and backup overhead.
- Indexes include segment/offset and stable logical identity. They are versioned, bounded, rebuildable and never authoritative over segment content.
- Prefer stable opaque continuation cursors over offset pagination. Existing offset/limit interfaces may be preserved by a compatibility adapter with deterministic snapshot ordering and bounded work.

### Commit/recovery sequence
1. Validate and canonicalize the incoming record.
2. Check stable identity/dedupe and store-specific invariants.
3. Append to active segment or create a new temporary segment.
4. Flush and validate checksum/record boundaries.
5. Atomically publish segment and then manifest/index generation.
6. Only after durable commit is confirmed, report success/acknowledge upstream work.
7. On restart, reconcile temporary files, manifest generation and rebuildable indexes. Never infer success from an unreferenced temporary file.

The exact durability primitives available on the AI Studio runtime must be verified before implementation. If atomic rename/flush guarantees are unavailable, this local-file design is insufficient.

## 4. Store-specific design

### 4.1 Forecast Ledger
- Preserve the current logical append-only event stream: ISSUED and lifecycle events remain immutable records with a globally monotonic sequence.
- Rotate by record count and bytes; retain all segments.
- Maintain rebuildable indexes for forecastId to issue/lifecycle event locations, issue key (symbol/horizon/model/session), and ordered sequence/time.
- Replace whole-history production reads with archive-aware iteration/query APIs. Keep a bounded compatibility snapshot only for tests/small callers.
- Forecast Generation must query existing issues across all segments before issuing a duplicate.
- Forecast Lifecycle must enumerate every ISSUED forecast and latest valid lifecycle across segments, with fair cursor progress and no starvation.
- Brain Context must scan all relevant records through the requested cutoff, not silently cap at the newest 10,000; if a resource budget prevents a complete scan, return PARTIAL with an explicit incomplete-history limitation.
- Calibration must combine all eligible issue/resolution events across segments while preserving strict as-of cutoff, model/horizon separation, overlap-aware independent counts and current sample-quality rules.
- Terminal transition validation remains serialized against the latest committed lifecycle state. Segment rollover and terminal transition must share the same commit boundary.

### 4.2 Event Store
Separate immutable evidence history from mutable queue execution state.
- Immutable event archive stores accepted event payload, canonical immutable-content hash, source/sourceEventId, deterministic eventId/dedupeKey, source URL, event times, normalized symbols/sectors and provenance.
- Durable dedupe index maps source + sourceEventId to eventId, immutable hash and archive location. It survives terminal queue-state compaction and every segment rollover.
- Queue state (PENDING/PROCESSING/PROCESSED/FAILED, attempts, retry time, lease owner/expiry, processed time) is a separate bounded operational projection keyed by eventId. It may be compacted only after terminal state is safely committed and replay history remains in immutable archive/dedupe index.
- Claims, renewals, acknowledgements and failures use owner + fencing token + expiry checks in one atomic transaction. A lease lost to another worker cannot be acknowledged by the old owner.
- Event archive commit and queue-state creation must be atomic from the consumer perspective: do not acknowledge upstream ingestion until both are recoverably committed.
- Event consumer writes Casebook evidence idempotently before acknowledging terminal processing. Retryable capacity/storage errors remain retryable with backoff; permanent schema/content conflicts are surfaced distinctly.
- getStats reports queue-state counts separately from immutable archived-history counts and storage pressure.

### 4.3 Casebook
Casebook is not a simple append-only event list: cases correlate events, receive later evidence, and receive price-context enrichment.
- Preserve stable case identity and anchor evidence. Keep an index from caseId and normalized scope/symbol to case segment locations.
- Store evidence additions as immutable append records keyed by caseId + eventId. Enforce unique evidence identity across active and archived segments.
- Store mutable enrichment such as price-context attachment as versioned overlay records keyed by caseId + eventId; do not rewrite archived evidence in place.
- Correlation queries include eligible active and archived cases, preserve existing scope rules and +/-7-day matching window, and use exact event/observed/ingested/linked timestamps.
- listSymbolEvidence merges active and archived evidence, deduplicates by eventId, applies the same PIT cutoff rules, then applies existing recency/limit behavior.
- listCases(limit, offset, order) preserves deterministic ordering across all segments. A cursor API is preferred for scalable access.
- getStats includes archived and active cases/evidence without loading all payloads into memory.
- Evidence count limits are replaced by safe segmented evidence storage, not by discarding evidence or simply raising the 250-reference cap.
- Case count limits are replaced by archive-aware indexes/pagination, not by dropping older cases.
- Existing case correlation and attachPriceContext semantics require regression tests across the active/archive boundary.

## 5. Backpressure and resource budgets
- Define per-store active-segment byte/record budgets, total archive byte budget, maximum single record size, and bounded in-memory index/page sizes.
- Reserve headroom for atomic commit, manifest/index generation and recovery. A write that cannot safely complete is rejected before mutating committed state.
- Expose explicit STORAGE_PRESSURE / PARTIAL / RETRYABLE_CAPACITY statuses rather than converting capacity exhaustion into data corruption or permanent event failure.
- Pending events remain pending when storage is temporarily unavailable. Retry policy distinguishes transient capacity from malformed input and permanent conflicts.
- Add metrics for active bytes, archived bytes, segment count, oldest/newest sequence, index generation, pending queue age, failed commits and recovery actions.
- No automatic deletion/TTL of immutable source, forecast or case evidence.

## 6. Coordination and runtime gate

The current withFileLock() uses a module-local Map. It only serializes callers in one process and cannot guarantee atomic read-modify-write across Cloud Run instances.

Before production archive implementation is activated, verify:
1. Whether AI Studio runtime filesystem is persistent across idle scale-to-zero, container restart and replacement instance.
2. Whether all workers in the supported deployment share the same durable filesystem.
3. Whether atomic rename and required flush semantics hold on that filesystem.
4. Whether more than one instance can concurrently process the same state.
5. Whether SQL runtime connectivity, migration baseline and transaction/unique-constraint behavior are actually available.

If runtime is multi-instance or local disk is ephemeral, a local segmented JSON archive is not a durable shared store. The safe target then requires a verified transactional shared store with unique constraints and fencing. Existing SQL checkpoint mirrors are optional diagnostics only; they are not a recovery source. Do not run live migration, enable billing, add paid services, or change secrets as part of this design.

## 7. Migration and rollout sequence
1. Freeze and document current JSON schemas and canonical identity rules.
2. Build read-only archive validators and an offline inventory tool. Report counts, bytes, hashes, duplicate identities and malformed records without changing source files.
3. Implement segment reader + manifest validator and rebuildable indexes; test on synthetic fixtures.
4. Implement a shadow archive writer in tests only; compare every record/query against current JSON behavior.
5. Implement dual-read comparison in non-production tests; do not enable production dual-write until storage durability and atomicity gates pass.
6. Migrate historical JSON by deterministic sequence, verify counts/hashes and PIT query equivalence, and retain original source until reconciliation passes.
7. Enable one store at a time behind an explicit runtime gate, with restart and interrupted-rollover recovery tests.
8. Remove legacy whole-file reads only after every consumer has moved to archive-aware APIs and parity tests pass.

No production migration or activation is included in this proposal.

## 8. Required regression / acceptance suite
- Segment rotation at record and byte thresholds; exact boundary and oversized record.
- Crash before segment publish, after segment publish but before manifest update, and during index rebuild.
- Restart recovery with missing/corrupt manifest, orphan temp segment, checksum mismatch and valid backup.
- Duplicate source replay before/after rollover and after restart; changed-content replay remains conflict.
- Concurrent same-key and conflicting-key ingestion; exactly one accepted immutable event.
- Lease claim/renew/ack/fail with owner fencing, expired lease, heartbeat loss and two independent processes.
- Forecast issue dedupe across segments; concurrent incompatible terminal transitions; lifecycle cursor fairness across old/new segments.
- Calibration and Brain Context parity against pre-archive snapshots at multiple historical cutoffs, including resource-budget PARTIAL behavior.
- Case correlation across active/archive boundary; duplicate evidence; PIT filtering; price-context overlay after archival; pagination/order/statistics parity.
- Casebook evidence and case counts beyond former 250/20,000 limits without loss.
- Event Store aggregate bytes beyond former practical bound with explicit backpressure and no pending-event loss.
- Full process restart during every store rollover and a two-instance race test where supported.
- Performance/heap tests proving bounded memory and I/O for large histories.

## 9. Current decision

**Design only. Implementation is blocked** until AI Studio filesystem persistence/atomicity and supported instance topology are verified, and the complete acceptance suite is planned. AIMI-24-60 remains an architecture blocker. Do not claim this design fixes AIMI-24-51, AIMI-24-61, S0-30, S0-31 or S0-32 until code, migration parity, restart recovery and exact-head CI evidence exist.

PR #232 remains Draft/unmerged. No AI Studio sync, publish, live SQL query, migration, billing change or secret change is authorized by this document.