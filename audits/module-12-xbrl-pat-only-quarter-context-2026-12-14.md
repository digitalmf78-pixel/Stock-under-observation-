# Module 12 — NSE XBRL PAT-only quarter-context retention

Date: 2026-12-14  
Status: PR-head CI and frozen replay PASS; merge pending

## Finding
The NSE XBRL parser built its quarterly-context candidate list only from contexts containing RevenueFromOperations or EPS tags. It parsed ProfitLossForPeriod later, but a filing with valid quarterly PAT contexts and no revenue/EPS tag in those contexts could never reach the YoY profit-growth calculation. This is a parser data-retention defect, not a stock-selection rule.

## Evidence and remediation
- Existing parser context filter omitted `patMap.has(c.id)`.
- Narrow fix adds PAT as a valid quarterly-context anchor while retaining the same 75–105 day period bounds and all existing metric calculations.
- Added a deterministic mocked-XBRL regression test with current PAT 30 and prior-year PAT 20, with no revenue or EPS tags; expected comparable profit growth is 50%.
- Existing profit-only result-retention regression remains in place.
- No thresholds, scores, candidate gates, classifications, allocations, or trade rules changed.

## Verification
- PR #94 exact-head full CI run #1352 (`49239634296`): PASS — security master validation, typecheck, lint, unit/regression tests, production build, production server-runner check, and frozen replay all succeeded.
- Focused audit run #541 (`49239634286`): PASS — focused indicator/regression checks and independent build succeeded.
- Frozen replay artifact: `16729350803`; SHA-256 `313b552cfbaa254d61d6e2822b5fb85027a2426973a42daa92277ccf56edb7d8`.
- Replay is deterministic offline evidence only. Reference EOD 2026-12-11; universe 2,423; liquidity pass 1,171; fundamental pass 0; freshness pass 0; delivery A/B pass 0; pre-score pool 0; top20 0; zero outbound network attempts; continuity 220/220 COMPLETE. V3/live quote-news enrichment was not run.
- These checks do not establish live NSE XML schema compatibility, real filing URL retrieval/publication-date provenance, or Google AI Studio runtime behavior.

## Remaining validation gates
- Capture a real eligible candidate's live official NSE XBRL request, HTTP status, filing URL, reporting period/basis, attempted-filing marker, metric provenance, and before/after cache evidence.
- Verify the UI refresh action and returned status against the live endpoint.
- Verify the same flow in Google AI Studio after syncing the merged main branch.
