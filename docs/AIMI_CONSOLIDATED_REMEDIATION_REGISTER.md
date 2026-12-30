# AIMI Consolidated Remediation Register

**Baseline Workspace State:** AI Studio workspace (`/app/applet`) — no `.git` repository directory is present in this runtime container (`fatal: not a git repository`).
**Updated:** 2026-12-30

---

## Scope & Protected Invariants

All remediation waves listed below adhered to strict isolation rules:
- Zero modifications to Scanner eligibility/scoring/ranking (`T1/T2/T3`, `Delivery A/B`), trading formulas (`Entry/SL/Target/R:R`), Deep View, Paper Trading, or Fundamentals/Quarterly P&L.
- Zero mutations to the four protected historical ledgers:
  - `data/pattern_memory_shadow.json` (`9d2ccd65f7b2bac9c497b9e3331cf4dd63f4b4e3e9d1d4de68d2994519e02c1d`)
  - `data/research/stock_behavior_ledger.json` (`8ccd4e74d10bc4052e864d0c14e3bc9d87244eebf41fdf37b676055039eaa5ae`)
  - `data/research/spike_casebook.json` (`8907b832f5e7a15ad6bcb86c62ab1bbaa9c04e1160993c1ae67e9774e6942f27`)
  - `data/research/strategy_shadow_evaluations.json` (`7776bde71d551ad8d153a17c19657fff351f3962a1973f3ae851fa8eb8ee1931`)
- All unit and API tests execute in isolated temporary directories (`os.tmpdir()`).

---

## Consolidated Defect Register

### 1. `AIMI-24-CYC-08` — Operating Cycles & Scheduler Recovery (Wave 3)
- **Status:** `FIXED` (within single-instance container boundary; cross-instance durability documented as open deployment limitation)
- **Priority:** High
- **Affected Files:**
  - `server/agentForecastLifecycleWorker.ts`
  - `server/agentForecastGenerationWorker.ts`
  - `server.ts` (`CreateExpressAppOptions`, `GET /api/agent/forecast-lifecycle-status`)
  - `server/agentForecastLifecycleWorker.test.ts`
  - `server/agentForecastGenerationWorker.test.ts`
  - `server/securityAuth.test.ts`
- **Root Cause:**
  1. Lifecycle worker held `lastProcessedForecastId` only in memory (`let lastProcessedForecastId`) and searched against `allPending`; a restart reset the cursor to `null` (starving pending forecasts past index 100), and resolving the boundary forecast (`lastProcessedForecastId`) caused `allPending.findIndex` to return `-1`, silently resetting rotation to index 0.
  2. Generation worker silently returned on `SCANNER_UNAVAILABLE` without persisting `lastStatus`, `lastError`, `lastAttemptAt`, or `retryable`.
  3. Lifecycle status endpoint needed explicit `503 UNAVAILABLE` propagation when state storage is corrupt without valid backup, rather than falling back to empty defaults.
- **Impact:** Restarted worker instances or resolved boundary forecasts repeatedly starved tail forecasts beyond batch 100; unavailable Scanner states produced zero durable failure telemetry; corrupt state could be masked if fallback defaults were allowed.
- **Fix Implemented:**
  - Persisted complete lifecycle worker state (`lastProcessedForecastId`, `totalCycles`, `totalResolved`, `lastCycleAt`, `lastError`, `lastResult`) atomically via `atomicWriteJsonSync(..., { preserveBackup: true, validate: isLifecycleState })` and `withFileLock`, loading via `readJsonSafe(..., { validate: isLifecycleState, throwOnCorruptWithoutBackup: true })`.
  - Changed round-robin cursor computation in `agentForecastLifecycleWorker.ts` to rotate around append-only `allIssued` entries BEFORE filtering out terminal forecast IDs, preventing index-0 resets when the boundary item resolves.
  - Added durable `lastStatus`, `lastError`, `lastAttemptAt`, and `retryable` telemetry with backward-compatible normalization for legacy generation state files (`readState()`), clearing stale errors upon subsequent recovery.
  - Protected `GET /api/agent/forecast-lifecycle-status` with `adminAuth.requireAdminAuth`, returning HTTP `200` with persisted validated state or HTTP `503` `{ status: 'UNAVAILABLE', error }` on unrecoverable corruption.
- **Regression Tests:**
  - `server/agentForecastLifecycleWorker.test.ts`: restart cursor persistence & >100 rotation, terminal-boundary cursor rotation, `.bak` recovery, and corrupt-without-backup fail-closed rejection.
  - `server/agentForecastGenerationWorker.test.ts`: `UNAVAILABLE` telemetry persistence, empty EQ universe `UNAVAILABLE` gating, legacy state compatibility, and error clearing on recovery.
  - `server/securityAuth.test.ts`: `GET /api/agent/forecast-lifecycle-status` returning `401` (unauthenticated), `200` (persisted state), and `503` (corrupt primary + missing `.bak`).
- **Verification Evidence:**
  - Focused tests (`agentForecastLifecycleWorker.test.ts`, `agentForecastGenerationWorker.test.ts`, `securityAuth.test.ts`) PASS.
  - Full test suite (`npm test` -> `1255/1255` across `115` suites), `npm run typecheck`, `npm run lint`, and `npm run build` PASS.
- **Remaining Limitations:**
  - Workers run inside the single Node.js server process and use local filesystem locks (`withFileLock`). Cross-instance durability, distributed locking, and 24/7 uninterrupted execution across Cloud Run restarts or scale-to-zero are NOT guaranteed.

---

### 2. `AIMI-24-89` — Forecast Generation Retry Exhaustion Incorrectly Allowing Session Completion (Consolidated Remediation)
- **Status:** `FIXED`
- **Priority:** High
- **Affected Files:**
  - `server/agentForecastGenerationWorker.ts`
  - `server/agentForecastGenerationWorker.test.ts`
- **Root Cause:**
  1. `agentForecastGenerationWorker.ts` lacked a durable `retryQueue`, bounded exponential backoff (`nextRetryAtUtc`), and `unresolvedSymbols` tracking.
  2. When a symbol threw during `generator.generateForSymbol`, the worker aborted via `break` without tracking retry count or advancing past exhausted failures; worse, at the end of a Scanner universe or upon `ledger.read()` errors, cursor reset (`lastSymbol: null`) or completion logic risked same-session hot loops or premature session completion.
- **Impact:** Permanent or recurring per-symbol generation failures or end-of-universe ledger read failures could cause infinite same-session retry loops or fail to distinguish genuinely completed sessions from incomplete sessions carrying unresolved errors.
- **Fix Implemented:**
  - Added schema-validated, backward-compatible `retryQueue` (`symbol`, `attempts`, `lastAttemptAtUtc`, `nextRetryAtUtc`, `lastError`) and `unresolvedSymbols` (`symbol`, `attempts`, `exhaustedAtUtc`, `lastError`, `reason: 'RETRY_EXHAUSTED'`) to `AgentForecastGenerationState`.
  - Enforced configurable `maxRetries` (default `3`, range `1..10`) and bounded exponential backoff (`retryBaseDelayMs`, capped at 15 minutes). Deferred retries do not block fresh symbols in the same session.
  - Once `attempts >= maxRetries`, the symbol moves out of `retryQueue` into `unresolvedSymbols` and `lastSymbol` advances monotonically past that symbol so repeated cycles in the same session make `0` generator calls (no hot loop).
  - Enforced strict `SESSION_COMPLETE` / `completedSessionDate` gating: session completion is allowed ONLY when `ledgerReadFailed === false`, `remainingFreshCount === 0`, `nextRetryQueue.length === 0`, `nextUnresolved.length === 0`, and `errors.length === 0`.
  - Preserved `lastSymbol` on incomplete or exhausted session ends (no silent reset to `null`), while still resetting state cleanly for later trading sessions (`sessionDate !== state.sessionDate`) or changed Scanner universe hashes.
  - Left `DATA_QUALITY_BLOCKED` and `INSUFFICIENT_HISTORY` outcomes untouched (they do not enter `retryQueue` or block session completion).
- **Regression Tests:**
  - `server/agentForecastGenerationWorker.test.ts`:
    - `AIMI-24-89: retry exhaustion keeps completedSessionDate null, tracks unresolvedSymbols, avoids hot loop, preserves cursor, and allows later sessions`
    - `AIMI-24-89: ledger read failure at the end of Scanner universe never marks the session complete`
    - `bounded exponential retry backoff defers failing symbol without blocking fresh symbols and clears errors on recovery`
- **Verification Evidence:**
  - Focused `server/agentForecastGenerationWorker.test.ts`, full `npm test` (`1255/1255`), `npm run typecheck`, `npm run lint`, and `npm run build` PASS.
- **Remaining Limitations:**
  - Exhausted symbols remain unresolved for the rest of that trading session (unless universe hash changes or a later session starts) rather than auto-retrying endlessly; manual inspection of persisted `unresolvedSymbols` is required to diagnose persistent per-symbol model errors.

---

### 3. Earlier Phase 2 Waves Included in Consolidated Baseline

| Defect ID | Wave | Affected Modules | Summary of Fix | Verification Status |
| :--- | :--- | :--- | :--- | :--- |
| `AIMI-24-PCX-05` | Wave 1 | `server/agentPriceContext.ts`, `server/agentPriceContextRefresh.ts` | Fixed off-by-one `returnAfter1SessionPct`/`3`/`5` horizons so post-event `T+1/T+3/T+5` exclude event-session close return, and anchored session reference dates to latest validated EOD Bhavcopy date instead of future calendar dates. | Covered & passing in `npm test` (`1255/1255`) |
| `AIMI-24-PRS-09` | Wave 2 | `server/filePersistence.ts`, `server/agentForecastLedger.ts`, `server/brainCoordinator.ts`, `server.ts` | Enforced `.bak` backup preservation on atomic JSON writes, replaced raw `JSON.parse` in forecast ledger with `readJsonSafe` backup recovery, added `withFileLock` around `GET /api/brain/brief`, and failed closed (`503`) on unrecoverable corrupt Brain briefs instead of returning empty `200`. | Covered & passing in `npm test` (`1255/1255`) |
| `AIMI-24-LIN-07` | Wave 4 | `server/agentBrainForecastContext.ts`, `server/brainCoordinator.ts` | Preserved bounded multi-item `counterEvidence`, `invalidationConditions`, and `shortlistDebate` triggers in compact Gemini prompt payloads (`compactSummary`); enforced fail-closed `UNKNOWN` / `UNVERIFIED` provenance labeling without fabricating polarity or causal claims. | Covered & passing in `npm test` (`1255/1255`) |
