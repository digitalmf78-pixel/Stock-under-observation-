# Module 12 — Fundamental cache / NSE XBRL enrichment audit (2026-12-14)

## Scope
Investigate why the frozen candidate replay reported `fundamentalPass = 0` after liquidity filtering. Preserve all scanner rules, thresholds, metric requirements, scores, ranking, A/B delivery rules, T1/T2/T3 logic, and trading behavior.

## Frozen replay evidence
- Original frozen replay artifact source commit: `65ee18bc2a4980eba817089ecfb1445ef0a7e0c0`.
- Frozen bundle ID: `96e4c702eb33d6c2fb9a971a734ccc0949aa326cdcb7dde6cde54dc8e4b98800`.
- Original input manifest: 721 files; includes `outputs/v8_official_financial_results_filings.csv`, `data/research/indian_fundamentals_cache.json`, and `data/research/live_fundamental_overrides.json`.
- Candidate replay reference date: 2026-12-11; 2,423-symbol universe; 1,171 passed liquidity; fundamental pass, freshness pass, delivery A/B pass, pre-score pool, and top-20 all remained zero.
- Selected-series and mixed-series each ran twice with deterministic identical outputs and zero outbound network attempts. This replay is a frozen pre-analysis candidate-pool replay, not full V3/quote/news enrichment.

## Post-merge exact-main verification (2026-12-14)
- Main commit: `bbf77e143b7505c4e100306f1cde037358dc55a0` (PR #89 merge).
- Exact-main CI run `49224040791`: SUCCESS. Both jobs completed successfully: `verify` (including typecheck, lint, unit/regression tests, application build, production server runner check) and `module12-frozen-replay`.
- Artifact `module12-frozen-replay-evidence`, artifact ID `16722601800`, was downloaded and inspected. JSON SHA-256: `19ce70b52187c412f45b1e57007b07864e0bf3b00efac0e5045d188582ce6e21`.
- Artifact source commit is `bbf77e143b7505c4e100306f1cde037358dc55a0`; bundle ID matches the frozen bundle above; input manifest contains 721 files.
- The post-merge replay again reports reference date `2026-12-11`, universe 2,423, liquidity pass 1,171, fundamental pass 0, freshness pass 0, delivery A/B pass 0, pre-score pool 0, and top-20 0.
- Selected first/repeat outputs are identical (digest `1caff4e1b7b1ede0506ee9ac105dce17d5bbc3c1625874370e89222d3a0dadf4`). Mixed first/repeat outputs are identical (digest `d79d99e86e7f72f8c10706b2b81c56bd7c3485e9b729a885e3a0787f24c756ff`). Both replay modes report zero outbound network attempts.
- Data continuity in the replay is COMPLETE: 220 expected sessions, 220 validated files, zero missing sessions, latest validated EOD `2026-12-11`.
- Interpretation: CI and deterministic frozen replay are PASS, but this replay explicitly does not execute the live NSE XBRL refresh or V3/quote/news enrichment. It cannot prove that the new cache bypass reaches NSE, that XML parsing yields valid official per-metric evidence, or that the fundamental gate should pass. The zero fundamental count remains an OPEN data-path diagnostic, not evidence to weaken the strict official-evidence gate.

## Filing inventory
- Main-branch `outputs/v8_official_financial_results_filings.csv` blob `b6c97e55e6b388d508fcb1e7a990046db45a0868`: 31,107 rows, 2,446 unique symbols, 31,107 rows marked VERIFIED, zero blank official filing URLs, 4,509 rows with publication dates on/after 2026-09-01.
- The replay manifest included the filing CSV (8,521,834 bytes; SHA-256 `9a0d78ec9350c96760de1eeeb3f4c989120efcf8208023384cb7af63f97dc966`). The manifest also froze the fundamental caches; therefore the zero result is not explained by the filing CSV being absent.
- `NsePipeline.loadXbrlFilings()` loads filing metadata into `xbrlBySymbol` for audit/detail lookups. It does not itself parse every XML filing into seven-metric evidence.
- `fetchAndParseNseXbrl()` is called by `fetchTrustedIndianFundamentals()` only when an XBRL filing list is supplied to the fundamental refresh path. Its parsed metric interface currently covers revenue growth, profit growth, ROE, debt/equity, interest coverage, and EPS; it does not independently populate ROCE or operating cash flow.

## Root cause confirmed
- `auditSevenMetricProfile()` intentionally blocks Screener.in secondary metrics from official PASS/FAIL. Each metric needs its own official filing evidence, including source identity, official URL, filing reference, period, period type, reporting basis, units, and calculation basis. No relaxation was made or is proposed.
- Both cache layers could prevent a new official filing from ever reaching the parser:
  1. `getVerifiedFundamentals()` returned a fresh LRU/disk cache record whenever it had any trusted source, including Screener secondary, without checking whether the caller supplied a newer/unattempted official NSE filing.
  2. `fetchTrustedIndianFundamentals()` had a second fresh-cache early return for Screener-sourced records, also without checking the supplied filing list.
- Thus a fresh Screener-only cache could short-circuit XBRL enrichment before the official filing was attempted. This is a data-refresh/cache invalidation bug, not a scanner eligibility or threshold issue.
- A second merge-path defect was confirmed in `getVerifiedFundamentals()`: after the legacy XBRL parser returned, its values/evidence were copied into the primary Screener payload only when the primary numeric value was null. A non-null secondary value therefore masked a valid, newer, basis-compatible official XBRL value and kept its evidence secondary-only. The strict audit then correctly blocked it.
- The frozen cache evidence showed only a very small amount of per-metric official evidence compared with the available filing inventory; it did not justify treating secondary values as official.

## Remediation on PR #89
- Added `server/fundamentalXbrlCache.ts` to select the latest valid official NSE XBRL filing and detect whether its URL has not yet been attempted for a cache record.
- Both fresh-cache shortcuts now bypass a cache hit only when the latest official filing URL differs from the record's persisted `xbrlAttemptedFilingUrl`.
- `fetchTrustedIndianFundamentals()` persists that URL with the record after the attempt, including the existing-cache fallback when providers return no data. This prevents repeated requests for the same unavailable/unsupported filing while allowing a newer filing URL to trigger a new attempt.
- The service merge carries the attempt marker through the primary Screener payload into the saved cache.
- The service merge now promotes only per-metric XBRL values whose corresponding `verifyFundamentalIntegrity()` check is PASS or FAIL (both mean official, complete evidence); those official values replace secondary values for the same metric. BLOCKED/MISSING/secondary metrics remain untouched. Basis-mismatched data remains excluded.
- Added focused tests for official PASS/FAIL promotion, secondary BLOCKED rejection, and missing value/evidence rejection.
- Added focused tests for no filing list, first attempt, repeat attempt, newest filing selection, invalid/non-NSE URLs, and a newer filing.
- No source-trust rules, metric requirements, thresholds, selection logic, scores, ranking, delivery rules, or trading rules changed. No synthetic or fabricated values were introduced.

## Verification and remaining gates
- PR #89: `https://github.com/digitalmf78-pixel/Stock-under-observation-/pull/89`; merged to main as commit `bbf77e143b7505c4e100306f1cde037358dc55a0`.
- Exact-main CI run `49224040791`: SUCCESS, including full tests/build and frozen replay job.
- Frozen replay artifact inspected; deterministic repeat checks and 220-session data continuity pass, but `fundamentalPass = 0` remains. No live outbound XBRL requests were made by the replay.
- Full V3/quote/news replay remains NOT RUN until its inputs and dependencies are frozen.
- Reload-button-to-workflow correlation and deployed Google AI Studio runtime/configuration readiness remain OPEN.
- Live official XBRL refresh/parse/metric-evidence verification remains OPEN. Do not call Module 12 PASS based only on CI or frozen replay; do not change scanner rules or loosen source-trust requirements to force candidates through.
