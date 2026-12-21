# Module 27 — BSE quarterly P&L endpoint validation (2026-12-21)

## Scope
Read-only validation of the candidate BSE `Corp_detailedResult_Transpose_ng` endpoint before any production parser or cache changes. Scanner rules, scoring, thresholds, liquidity tiers, T1/T2/T3, Delivery A/B and trading formulas remain out of scope.

## Repository facts verified on main / Module 27 branch
- `server/indianFundamentals.ts` has identical blob SHA on main and Module 27 branch at inspection time: `a76dea5ac6d87190d0da744a7d1e87766008087d`.
- `fetchBseOfficialData()` currently calls `TabResults_New`, `StockTrading` and `Corpforthresults`; the `TabResults_New` parser extracts EPS from `resultinCr`, not a five-metric quarterly P&L.
- The current BSE request headers use a Chrome 131 user-agent, plus BSE Referer and Origin. A third-party BSE client published a note that BSE may reject older user-agent values with HTTP 403 and used a newer Chrome user-agent. This is an external implementation observation, not a verified BSE contract; do not change the production user-agent solely on this basis.
- `ParsedXbrlMetrics.quarter` currently contains only `revenue` and `profit`.
- `QuarterlyFinancialPoint` has `salesCr`, `operatingProfitCr`, `opmPct`, `netProfitCr`, `eps`, with optional row-level `source` and `basis`.
- `fetchTrustedIndianFundamentals()` explicitly documents that BSE currently lacks the full quarterly statement; current quarterly history is sourced from Screener secondary or retained same-basis prior history. This matches Module 26's cache coverage audit.

## Live endpoint validation result
- Tried to open the candidate endpoint for BSE scrip 500180 and quarter 130.00 through the available web retrieval route, with correctly separated query parameters.
- The retrieval route returned an inaccessible/internal-error response; it did not return a BSE JSON payload.
- Therefore the live response schema, exact `table1` shape, `fld_desc` / `Value` field names, date metadata, `Type` vocabulary, amount units, and standalone/consolidated semantics remain **unverified** in this audit.
- Public third-party documentation/indexes list this endpoint and a third-party wrapper describes raw JSON retrieval, but that is not a substitute for a captured BSE response or official BSE API documentation.

## Decision
No production code/parser/cache changes in this module step. Do not manufacture fixtures from an unverified schema. Do not infer units (including Rs, lakh, million or crore) or derive Operating Profit / OPM until source rows and accounting definitions are validated. Keep unavailable metrics null.

## Required evidence before implementation
1. Capture actual BSE JSON for at least one non-financial company and one financial company, with the request parameters and response timestamp.
2. Verify period start/end and quarter ID against BSE's own results listing.
3. Verify standalone/consolidated basis using actual response values and keep bases separate.
4. Verify units by reconciling the same period's revenue against an independently displayed BSE result figure; if reconciliation is inconclusive, leave normalized amounts unavailable.
5. Validate line-item labels and sign conventions. Do not treat EBITDA as Operating Profit unless the source definition supports that equivalence. Banks/financial companies need separate mapping or nulls.
6. Create sanitized fixtures from captured responses, then test parsing, missing facts, duplicate/revised filings, period selection, basis separation, unit normalization, and per-metric provenance.
7. Only then integrate BSE-first quarter history, NSE XBRL fallback, Screener secondary fallback, preserving official values over secondary values per period and metric.

## External research leads (not authoritative API contracts)
- https://glama.ai/mcp/servers/goransh-gattani/bse-mcp
- https://bennythadikaran.github.io/BseIndiaApi/usage.html
- https://github.com/goransh-gattani/bse-mcp

## Status
BLOCKED ON LIVE RESPONSE CAPTURE. No tests run because no implementation change was made. No scanner rules changed.
