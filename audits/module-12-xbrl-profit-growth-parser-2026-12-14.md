# Module 12 — NSE XBRL profit-growth parser retention audit (2026-12-14)

## Finding
`fetchAndParseNseXbrl()` computed quarterly YoY `profitGrowthPct` but its final empty-result guard did not include that field. A valid filing could therefore be discarded as `null` when profit growth was the only usable parsed metric (for example, when the prior-year revenue denominator is zero/non-comparable and EPS, ROE, debt/equity, and interest coverage are absent).

This is a parser result-retention defect. It does not justify relaxing the strict per-metric evidence audit or changing any stock-selection rule.

## Regression test
- Added `server/indianFundamentalsXbrl.test.ts` with a deterministic mocked NSE XBRL XML response.
- Fixture contains current/prior comparable quarterly PAT values, but prior revenue is zero so revenue growth is correctly non-comparable; EPS, ROE, debt/equity, and interest coverage are absent.
- Expected behavior: parser returns the filing with profit growth = 100% and leaves unavailable metrics null. No synthetic values are introduced.

## Remediation
- Added `profitGrowthPct === null` to the parser's all-metrics-empty guard.
- No metric formulas, thresholds, evidence requirements, source trust, scoring, selection, A/B delivery, T1/T2/T3 classification, final allocation, risk controls, or trade behavior changed.

## Verification status
- Regression test and exact-head CI: PASS. PR #92 merged to `main` as `b41f2bbcd42ae386231bd934158d4396d98e092a`.
- Post-merge exact-main CI run #1349 (`49234312998`): SUCCESS. Typecheck, lint, unit/regression tests, production build, production server-runner verification, and Module 12 frozen replay all passed.
- Frozen replay artifact `module12-frozen-replay-evidence` (artifact ID `16726710959`) is tied to the exact source commit above. Reference EOD: 2026-12-11; universe 2,423; liquidity pass 1,171; fundamental pass 0; freshness pass 0; delivery A/B pass 0; pre-score pool 0; top20 0. Selected and mixed replay stage counts match exactly (all deltas zero). This is deterministic offline replay evidence only; V3/live quote-news enrichment was NOT RUN.
- This fixture and CI validate parser result retention and repository build/test integrity only. They do NOT prove live NSE network access, an actual current filing's XML schema compatibility, HTTP response success, cache persistence, or Google AI Studio runtime behavior.
- Module 12 remains IN PROGRESS; live NSE filing and Google AI Studio validation remain open.
