# Module 18 — Official Quarterly P&L Ingestion and Metric-Level Provenance Audit

**Date:** 2026-12-15  
**Base:** `345f1d8a39d2c39750cf4a131a2fd88754015e78`  
**Scope:** Inspect the current BSE official results integration, NSE XBRL parser contract, Screener quarterly-history parser, and shared quarterly data type for the requested Sales, Operating Profit, OPM, Net Profit/PAT and EPS history. This is a focused follow-up to Module 14's broad quarterly coverage audit; it does not repeat the NSE/BSE identity audits in Modules 15–17.  
**Disposition:** Audit only. No application code, data, scanner rules, scores, thresholds, liquidity/delivery criteria, tiers, or trade rules changed. No live exchange requests were made.

## Executive finding

The current implementation does not yet provide a verified, multi-quarter official-source P&L history for the five requested metrics. The displayed quarterly history is built from Screener.in's HTML quarterly table (up to eight available columns) and then labels every point with the same provider and reporting basis. The BSE official integration reads a results endpoint but extracts only two EPS values and period labels, plus market-cap/quote and forthcoming-results information. It does not extract Sales, Operating Profit, OPM or Net Profit/PAT history. The current NSE XBRL parser's declared output is a compact derived-metric object (growth ratios, selected ratios and EPS), not a set of raw quarterly P&L line items that can populate the requested history.

This means the app may show useful secondary-provider quarterly data, but it must not present that history as BSE/NSE-verified official quarterly P&L. A single BSE EPS/period observation is not evidence that all five metrics or multiple quarters have been fetched and validated.

## Verified implementation findings

1. **Screener is the quarterly-history producer.** In `server/indianFundamentals.ts`, the quarterly table parser locates rows for Sales/Revenue, Operating Profit (or Financing Profit), OPM (or Financing Margin), Net Profit and EPS; it parses up to the last eight valid period columns (around lines 821–865). OPM is calculated as Operating Profit / Sales when the source OPM cell is missing and both inputs are available (around lines 840–845).
2. **Quarterly history is assigned one shared provider/basis label.** Parsed points are mapped with `source: 'Screener.in (Secondary)'` and the payload-level `reportingBasis` (around lines 1376–1383). The `QuarterlyFinancialPoint` type contains period, label, the five metric values, source and basis only (`src/types/trading.ts:1475–1485`). It has no per-metric source/evidence, filing reference, publication/retrieval timestamp, revision marker, duration, unit, or validation status.
3. **BSE results extraction is EPS-only for P&L.** `fetchBseOfficialData()` requests `TabResults_New`, `StockTrading` and `Corpforthresults` (around lines 1528–1547). From `TabResults_New`, it reads result basis, two period headers and the row whose title is exactly EPS (around lines 1555–1572). It does not parse BSE Sales, Operating Profit, OPM or Net Profit rows, nor build a multi-quarter P&L series.
4. **BSE filing evidence is too weak to certify a complete quarterly filing.** `hasFilingEvidence` is true when either EPS value is non-null or the current period label exists (around line 1608). This boolean does not establish issuer identity, official filing URL/document reference, a complete results statement, or coverage of the five required metrics. The returned `filingReference` is a constructed endpoint/scrip/period label, not a source filing URL or document identifier (around lines 1617–1624).
5. **NSE XBRL parser output is not raw quarterly P&L history.** The declared `ParsedXbrlMetrics` interface contains period end, basis, revenue/profit growth percentages, ROE, debt/equity, interest coverage and EPS values/periods. It does not expose raw Sales, Operating Profit, Net Profit/PAT, or OPM values needed to construct the requested quarter rows. The parser entry point fetches one `XbrlFiling` URL per invocation (around lines 1635–1648); multi-filing coverage and raw metric aggregation are not represented by this return contract.
6. **No per-metric provenance exists in the quarterly row contract.** Because all metrics share one row-level `source` and `basis`, a future merge that fills EPS from BSE/NSE but leaves Sales/PAT from Screener could mislabel all values unless provenance is tracked independently for each metric.
7. **Derived OPM is not distinguished from provider-reported OPM in the row type.** Both occupy `opmPct`; there is no calculation status or formula provenance at the quarterly-point level. This should be visible as derived, not silently represented as a directly reported provider value.
8. **The implementation does not establish official multi-quarter coverage.** Eight Screener columns do not equal eight verified official filings. The current type and parser do not prove distinct quarter ends, complete metric sets, filing publication dates, restatements/revisions, duration/unit consistency, or per-quarter official source evidence.

## User-facing data-integrity risk

- A row may contain some values and missing others, but its single source label can imply that all metrics came from the same source.
- The BSE `hasFilingEvidence` flag can be true when only an EPS period label is present; consumers must not interpret it as full quarterly P&L verification.
- The five requested metrics may be available from Screener, but they are secondary-provider values unless linked to and checked against the corresponding official exchange filing.
- Derived OPM should be labelled as calculated from Operating Profit / Sales and should remain unavailable when either input is missing or invalid.
- A missing metric must remain missing/unknown; do not fill it with zero, carry-forward, or an unverified substitute.

## Required remediation contract (not implemented)

1. Add a normalized quarterly P&L record that retains exact quarter end, period duration, units, standalone/consolidated basis, source provider, official filing URL/document reference, publication date, retrieval time, revision/restatement identity and validation status.
2. Track provenance independently for Sales, Operating Profit, OPM, Net Profit/PAT and EPS. A metric should be marked official/verified only when its own value is mapped to the exact issuer, filing and period; do not inherit a row-level source label.
3. Extend BSE ingestion to parse the complete quarterly results statement for all five metrics across multiple periods, if the official endpoint/document actually supplies those fields. If the source does not supply a field, preserve it as unavailable rather than infer it.
4. Extend NSE XBRL ingestion to expose raw P&L facts for the five metrics, including context/period duration, unit, reporting basis and filing reference. Derived growth ratios must not substitute for raw quarterly values.
5. Keep Screener as explicitly secondary fallback. Define per-metric source precedence and preserve which provider supplied each value when official and secondary values coexist.
6. Validate distinct quarter ends, duplicate periods, comparable duration, units, reporting basis, restatements and completeness before counting a symbol as having 3–4 verified quarters.
7. Distinguish provider-reported OPM from calculated OPM with a calculation status and formula evidence.
8. Add deterministic offline fixtures for complete, partial, mixed-source, revised, duplicate-period, standalone/consolidated and missing-metric cases. No live NSE/BSE dependency in unit tests.

## Acceptance criteria

- The quarterly UI can show at least the latest three distinct quarters (target four) without implying official verification where only Screener data exists.
- Each of the five metrics has its own source, basis, period, units and evidence/status.
- BSE/NSE official verification is only granted when the exact issuer, filing, period and metric mapping are established.
- Missing/blocked/unparseable metrics remain visibly unavailable and are never converted into positive or zero values.
- Secondary-provider values remain clearly identified as secondary.
- No scanner selection logic, score, threshold, liquidity/delivery rule, tier, or trade rule changes.

## Audit result

**PARTIAL PASS — secondary quarterly data is parsed for up to eight periods, but the BSE integration does not ingest complete quarterly P&L and the NSE XBRL output contract does not expose the five raw quarterly metrics with per-metric filing provenance.** Treat current quarterly history as secondary-provider data unless separately verified. The next implementation should be a separately reviewed data-contract and ingestion change; this audit makes no code changes.
