# Module 12 — NSE XBRL PAT-only quarter-context retention

Date: 2026-12-14  
Status: remediation prepared; CI pending

## Finding
The NSE XBRL parser built its quarterly-context candidate list only from contexts containing RevenueFromOperations or EPS tags. It parsed ProfitLossForPeriod later, but a filing with valid quarterly PAT contexts and no revenue/EPS tag in those contexts could never reach the YoY profit-growth calculation. This is a parser data-retention defect, not a stock-selection rule.

## Evidence and remediation
- Existing parser context filter omitted `patMap.has(c.id)`.
- Narrow fix adds PAT as a valid quarterly-context anchor while retaining the same 75–105 day period bounds and all existing metric calculations.
- Added a deterministic mocked-XBRL regression test with current PAT 30 and prior-year PAT 20, with no revenue or EPS tags; expected comparable profit growth is 50%.
- Existing profit-only result-retention regression remains in place.
- No thresholds, scores, candidate gates, classifications, allocations, or trade rules changed.

## Scope limitation
This mocked regression establishes the parser behavior for the explicit fixture only. It does not establish live NSE XML schema compatibility, real filing URL retrieval, publication-date provenance, or Google AI Studio runtime behavior. The official NSE public iXBRL filing page exposes financial result fields including revenue and net profit, but the page view is not itself a raw XML schema fixture: https://nsearchives.nseindia.com/corporate/ixbrl/INTEGRATED_FILING_INDAS_213611_13112026175046_iXBRL_WEB.html

## Verification
- Regression test: pending exact-head CI.
- Typecheck/lint/build/full tests/frozen replay: pending exact-head CI.
- Live NSE and Google AI Studio validation: still open.
