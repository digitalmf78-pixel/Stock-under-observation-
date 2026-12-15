# Module 14 — Fundamental quarterly coverage implementation audit (2026-12-15)

## Scope and constraints
Audit the current `main` implementation for reliable fundamentals for scanner-selected stocks, prioritizing T1/T2/T3, with a target of the latest four quarterly periods and at least three when genuinely available. Inspect source orchestration, quarterly history shape, official-source parsing, coverage counters, and collection execution.

No application code, UI, scanner selection, score, threshold, liquidity, delivery, tier, or trade rule was changed in this audit. This document records source-level findings only; no live provider request or deployed Google AI Studio runtime was exercised.

## Findings

### 1. Quarterly history is currently Screener-derived, not a verified BSE/NSE quarterly series
- `server/services/fundamentalService.ts` builds `quarterlyHistory` from `datedQuarters` in the Screener response, takes the last eight rows, and maps Sales, Operating Profit, OPM, Net Profit, EPS, source label, and basis.
- That builder does not attach a filing URL/reference, publication date, retrieval timestamp, revision identifier, per-quarter verification status, units, duration, or per-metric evidence to each quarter.
- The shared `QuarterlyFinancialPoint` in `src/types/trading.ts` contains only period, label, Sales, Operating Profit, OPM, Net Profit, EPS, source, and basis.
- Consequently, the current quarter-history array cannot independently prove that three or four distinct quarters came from official filings or that every metric belongs to the same filing/basis.

**Disposition: BLOCKER** for the requested official, auditable 3–4-quarter coverage. Screener quarterly rows may remain visible as secondary information, but must not be represented as official filing-verified quarterly data.

### 2. NSE XBRL refresh parses one selected filing per symbol, not a four-quarter filing series
- `server/indianFundamentals.ts` sorts the supplied NSE filing list, chooses one filing according to the Screener reporting basis (or consolidated fallback), and calls `fetchAndParseNseXbrl(chosenFiling)` once.
- The parser extracts facts from that one XML filing and the refresh payload chooses a latest financial period. It does not iterate through up to four distinct quarter-end filings and assemble a validated per-quarter Sales/Operating Profit/OPM/PAT/EPS history.
- The current cache enrichment can promote officially evidenced individual metrics, but that does not turn the single-filing result into a complete multi-quarter series.

**Disposition: BLOCKER** for four-quarter official NSE XBRL history. Existing single-filing enrichment is useful but is not equivalent to quarterly-series ingestion.

### 3. BSE official path is not yet a quarterly P&L history provider
- `fetchBseOfficialData()` probes BSE `TabResults_New`, `StockTrading`, and forthcoming-results endpoints.
- The results parser reads the current/previous period labels and the EPS row from `resultinCr`; it also reads market-cap/quote fields and a forthcoming result date.
- Its `hasFilingEvidence` flag is derived from EPS/current-period evidence. The returned object does not contain quarterly Sales, Operating Profit, OPM, and PAT history.
- Therefore BSE currently supplies limited EPS/filing metadata and quote/calendar evidence, not the requested full quarterly fundamentals series.

**Disposition: BLOCKER** for the desired BSE-first quarterly P&L coverage. Do not count BSE EPS evidence as proof that all quarterly metrics were fetched.

### 4. The provider execution order does not implement BSE → NSE XBRL → Screener
- `fetchTrustedIndianFundamentals()` first calls `fetchScreenerFullData()` to establish the desired reporting basis.
- It then selects and fetches one NSE XBRL filing.
- BSE is probed afterward, and in some cases only when `forceBseProbe` is enabled or Screener data/EPS/market cap is missing.
- This is not a BSE-first source strategy. The payload can also contain mixed provider presence; each metric needs its own source and basis before it can be considered authoritative.

**Disposition: BLOCKER** against the requested provider priority. Any future change must preserve secondary fallback behavior while recording metric-level source precedence and basis compatibility.

### 5. “Four quarters” coverage is a row-count heuristic, not verified distinct-quarter coverage
- `server/fundamentalVault.ts` sets `hasDeep4Q` when `quarterlyHistory.length >= 4`.
- `getLiquidSwingVaultTargets({ scope: 'MISSING_OR_DEEP_PENDING' })` uses the same row-count test to decide whether a symbol needs deep collection.
- Neither check validates four unique quarter-end dates, chronological continuity, duplicate periods, period duration, one consistent reporting basis, or completeness of the required metrics.
- The fundamental gate also slices the last four array entries for profitability evaluation; it does not first normalize and deduplicate by period/basis.

**Disposition: BLOCKER** for accurate coverage counts and collection target selection. Four rows are not necessarily four valid, distinct quarters.

### 6. Collection is not a durable, resumable 500-symbol job
- The scanner-selected `POST /api/refresh/fundamentals` endpoint clamps its per-request limit to 1–50 and defaults to 25.
- `getMissingFundamentalCandidates()` defaults to 25 and selects the LIQUID subset of the T1/T2/T3 audit universe.
- `POST /api/fundamentals/collect-all` accepts a requested limit up to 3,000, but `startFullFundamentalCollection()` maintains job progress in a module-level in-memory object. It processes chunks of two, flushes cache updates in batches, and exposes current progress through that process-local status object.
- No durable per-symbol job ledger, restart recovery, persisted cursor, or idempotent resume checkpoint was identified in this path. A process restart can therefore lose the in-memory job's progress/status even if already-flushed symbol cache records remain saved.
- A 500-symbol request can be expressed through the broader collect-all endpoint, but the implementation does not establish durable 500-symbol batch/resume semantics.

**Disposition: BLOCKER** for the requested reliable 500-stock batch operation. The existing cache persistence is not the same as a durable job ledger.

### 7. Existing strict evidence controls should be preserved
- `auditSevenMetricProfile()` evaluates required metrics independently using `metricEvidence[key]`; Screener-labelled metrics remain secondary-only for official PASS/FAIL.
- The current strict evidence gate is a positive integrity control. Do not loosen it to increase the displayed pass count.
- `QuarterlyFinancialPoint` needs richer quarter-level evidence before official quarter coverage can be asserted.

**Disposition: KEEP** the strict per-metric evidence gate; extend the data model and ingestion path rather than weakening verification.

## Priority remediation sequence (not implemented in this audit)
1. Define a quarter-level evidence contract: unique period end, quarter duration/type, standalone/consolidated basis, source, official filing URL/reference, publication and retrieval timestamps, revision, units, parse/verification status, and per-metric evidence.
2. Implement BSE official results ingestion and validated symbol/ISIN/scrip mapping for quarter-level Sales, Operating Profit, OPM, PAT, EPS where reported. Treat unavailable metrics explicitly; do not infer them from unrelated values.
3. Implement NSE XBRL multi-filing ingestion for up to four distinct eligible quarter ends, selecting revisions deterministically and preserving basis. Validate duration/context and taxonomy per industry.
4. Apply source precedence per metric and per period: BSE official filing first, NSE XBRL second, Screener secondary only. Do not let one source's basis silently contaminate another.
5. Normalize/deduplicate quarter history and count only unique, basis-compatible, evidence-complete periods. Show 4Q, 3Q, partial, unavailable, and fetch/parse failure separately.
6. Add a durable collection ledger with symbol-level queued/running/succeeded/partial/failed states, attempts, next retry, checkpoint cursor, and restart-safe resume. Keep bounded concurrency and request pacing; allow batches of 500 without changing scanner eligibility.
7. Add deterministic fixtures for banks, NBFCs, insurers, industrials, standalone/consolidated, revised filings, 6M/9M/18M contexts, missing metrics, duplicate quarters, and provider outages.

## Final disposition
- Scanner T1/T2/T3 eligibility definition: unchanged.
- Existing source-level quarterly history: secondary Screener rows, not official verified multi-quarter coverage.
- BSE official quarterly P&L series: not implemented in the audited path.
- NSE official quarterly series: one selected filing parsed per refresh, not a 3–4-quarter series.
- Accurate distinct-quarter coverage: not implemented; current counter is row-count based.
- Durable 500-symbol batch/resume: not implemented.
- No application changes made. This module is an audit report only and remains subject to exact-head CI before merge.
