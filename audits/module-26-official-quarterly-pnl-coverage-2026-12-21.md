# Module 26 — Official quarterly P&L coverage audit (2026-12-21)

## Scope

Verify whether the Fundamental Vault's requested five quarterly metrics — Sales, Operating Profit, OPM, Net Profit/PAT and EPS — are actually ingested from official BSE/NSE filings for at least the latest 3–4 quarters, rather than merely having an official source label somewhere on the overall profile.

## Main-branch cache snapshot

Inspected `data/research/indian_fundamentals_cache.json` on main `1b43259a27750690183adc336719d383893a2d8a` (897 symbol records; file approximately 4.9 MB):

- 897 total cached symbol records.
- 314 records contain at least 3 complete quarterlyHistory rows with all five required metrics.
- 309 records contain at least 4 complete quarterlyHistory rows with all five required metrics.
- 5 records have only 3 complete rows; 583 records have no quarterlyHistory.
- Every one of the 314 records with quarterlyHistory has its quarter-row `source` labelled `Screener.in (Secondary)`; none of those quarterlyHistory rows is labelled BSE Official Filing or NSE XBRL.

The separate institutional desk summary reports 175 official fundamentals, 902 secondary Screener fundamentals and 1,562 unverified/blocked. These are profile/source classification counts and must not be interpreted as 175 records with five official quarterly P&L metrics.

## Code-path findings

- `fetchBseOfficialData()` calls BSE `TabResults_New`, `StockTrading` and `Corpforthresults`. In `TabResults_New`, the parser currently extracts only the EPS row from `resultinCr`; the other quarterly P&L rows are not mapped into `QuarterlyFinancialPoint`.
- `ParsedXbrlMetrics.quarter` currently contains only `revenue` and `profit`. NSE XBRL parser output does not provide a four-quarter history of Sales, Operating Profit, OPM, Net Profit and EPS.
- `fetchTrustedIndianFundamentals()` explicitly comments that BSE currently lacks the full quarterly statement and supplements missing fields from NSE XBRL.
- The final cache payload assigns `quarterlyHistory` from `scr?.quarterlyHistory`, or preserves prior history when reporting basis matches. Official BSE/NSE quarter facts are not assembled into the five-metric quarterlyHistory rows.
- Consequently, an overall record may carry BSE/NSE official EPS, growth, leverage or annual evidence while its five-column quarterly history is still secondary Screener data.

## Severity / user impact

Critical for the user's requirement: the application can display a profile as having official evidence while the five-quarter P&L table remains sourced from Screener. The present 3–4 quarter completeness guard validates data presence and basis/period continuity, but it cannot turn secondary quarter rows into official filings.

## Required remediation design (not implemented in this audit-only module)

1. Extend BSE result parsing to capture dated quarterly P&L facts with explicit units, reporting basis and filing identity. Do not assume every BSE response row has the same label or shape; support only verified row-label mappings and preserve unknown rows for diagnostics.
2. Extend NSE XBRL parsing to extract quarter-specific revenue, operating profit or a documented operating-profit derivation, OPM, PAT and EPS from verified contexts/units/basis. Build history from actual dated filings, not from growth percentages or annual values.
3. Merge per quarter and per metric with provenance. Official BSE takes precedence for the same period/basis; NSE XBRL is fallback; Screener is secondary fallback only when official values are unavailable. Never overwrite a verified official metric with secondary data.
4. Require consistent standalone/consolidated basis and adjacent quarter periods. Missing values remain null; do not infer or fabricate operating profit/OPM from unrelated concepts.
5. Add fixtures based on real anonymized BSE and NSE filing payloads plus regression tests for units, context duration/instant, period end, basis, duplicate filings, missing facts and official-vs-secondary merge.
6. Expose per-quarter, per-metric provenance and count coverage separately: Official complete quarters, Mixed-source complete quarters, Secondary-only complete quarters, and missing/incomplete quarters.

## Scope protection

No code, source precedence, scanner rules, stock-selection thresholds, T1/T2/T3, Delivery A/B, scoring, liquidity filters or trading formulas were changed in this audit-only module. The next implementation must not label a mixed/secondary quarter as official.
## Additional BSE endpoint discovery (candidate; not yet integrated)

- The current app's `TabResults_New` call is not the only BSE results endpoint. BSE's `Corp_detailedResult_Transpose_ng` accepts a BSE scrip code and quarter ID and returns a `table1` containing period metadata (`Date Begin`, `Date End`, `Type`) plus detailed P&L rows.
- A public third-party wrapper documents probing quarter IDs and extracting Sales, expense components, PBT, PAT and EPS from this endpoint; its recorded fixtures demonstrate the response shape. This is independent corroboration of a candidate endpoint, not an official BSE API contract or a guarantee of current availability.
- Next implementation should call this endpoint with controlled rate limits, probe a bounded set of recent quarter IDs, validate actual response rows/units/basis against current BSE filings, and add locally authored sanitized fixtures before using it in production.
- Do not label derived operating profit or OPM as directly reported. Only derive them when the full required expense components and accounting format are verified; financial companies and unsupported formats must retain nulls or use a separate mapping.