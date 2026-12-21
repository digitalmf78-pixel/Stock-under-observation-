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


## NSE XBRL fallback parser audit (read-only continuation)

Inspected the current `main` implementation of `server/indianFundamentals.ts` and existing `server/indianFundamentalsXbrl.test.ts` fixtures/tests.

Verified code behavior:
- `ParsedXbrlMetrics.quarter` is explicitly limited to `{ revenue, profit }`; the parser returns this pair for growth calculations, not a `QuarterlyFinancialPoint[]` history.
- The quarterly fact maps currently read EPS, `RevenueFromOperations`, and `ProfitLossForPeriod`. Although `ProfitBeforeTax` and `FinanceCosts` are also read, they are used in interest-coverage fallback, not to populate quarterly Operating Profit or OPM.
- There is no quarterly history extraction for the five required fields (Sales, Operating Profit, OPM, Net Profit/PAT, EPS), nor a per-quarter/per-metric provenance merge into the five-field quarter rows.
- The quarter parser selects contexts by duration and fact presence, then uses the filing's period end and basis. This is not yet a four-quarter history builder.
- Existing XBRL tests exercise growth/PAT-only/namespace behavior and parser/cache edge cases; the inspected tests do not demonstrate a complete five-metric, three-to-four-quarter official history.

Important boundary:
- Do not treat `ProfitBeforeTax + FinanceCosts` as a verified Operating Profit formula. The current use is interest coverage; accounting line-item composition and finance/other income treatment must be separately validated before deriving operating profit.
- Do not treat a current EPS or growth result as evidence that all five quarterly metrics are official.

Disposition: NSE XBRL is a potential official fallback source, but the present parser does not meet the five-metric quarterly-history requirement. No source code, cache data, scanner rules or fixtures changed. No tests run in this read-only audit continuation.


## NSE XBRL unit/context and test-coverage audit (read-only)

### Existing test coverage verified
- `server/indianFundamentalsXbrl.test.ts` covers Revenue/PAT growth, PAT-only filings, the `in-ind-as` namespace, reporting-basis and prior-year pairing guards, annual ROCE, XBRL numeric `scale`/`sign`, `xsi:nil`, and Screener quarterly table parsing.
- The Screener fixture has Sales, Operating Profit, Net Profit and EPS rows, but it is explicitly a Screener HTML fixture; it does not test official NSE XBRL five-metric quarterly history.
- The current XBRL scale/sign test includes INR units on the Revenue/PAT facts and checks growth, but it does not test wrong/missing unit rejection for those growth facts or the EPS fact map.

### Additional parser risk to close before extending it
- `parseXbrlFactValue()` validates numeric text, nil, sign and scale attributes; it does not validate `unitRef` itself.
- The shared `readTagByCtx()` maps EPS, Revenue and PAT values by context without checking the corresponding unit. The separate `quarterValue()` helper later requires exact `iso4217:INR` for the current quarter's Revenue/PAT snapshot, but Revenue/PAT growth and EPS selection are computed from the earlier unit-agnostic maps.
- Consequently, the existing parser tests do not establish fail-closed behavior when a revenue/PAT growth fact has a non-INR or missing unit, or when an EPS fact has an unexpected unit. This is a validation gap/risk, not proof that current NSE filings contain such malformed units.
- Context parsing excludes segment/scenario contexts and filters quarter duration, but it does not yet build a per-period five-metric row set. New quarterly history logic must bind each fact to its context, unit, period, reporting basis, symbol and filing URL before accepting it.

### Required tests before NSE fallback implementation
1. Revenue/PAT facts with missing, non-INR, duplicate-conflicting and valid INR units.
2. EPS facts with verified share/monetary unit vocabulary from actual NSE filing samples; reject unknown units.
3. Quarterly duration contexts versus half-year/year-to-date and instant contexts; avoid mixing cumulative facts with discrete quarter values.
4. Multiple contexts for the same end date, dimensional contexts, standalone/consolidated mismatch, symbol mismatch, nil and duplicate facts.
5. All five metrics with explicit source, period, basis, unit and filing URL provenance; incomplete official facts remain null and secondary data never overwrites verified official metrics.

Disposition: audit/test gap documented only. No production source, tests, cache data or scanner behavior changed. No tests run in this documentation-only step.

## Status
BLOCKED ON LIVE RESPONSE CAPTURE. No tests run because no implementation change was made. No scanner rules changed.


## Official NSE filing-index metadata validation (2026-12-21)

Reviewed NSE's public Corporate Integrated Filing — Financials page and XBRL filing-information page:
- The financial filing index exposes company/symbol, quarter ending, type of submission, audited/unaudited status, consolidated/standalone basis, XBRL link, broadcast date/time, revised date/time and revision remarks.
- NSE's XBRL information page states that companies can download XBRL files for filings and that the Financial Results — Ind AS Integrated Filing taxonomy and other-than-banks taxonomy are published separately. The filing page therefore provides a viable official discovery/index route for candidate filing URLs and metadata, subject to verifying the actual link response.
- The public index metadata is not itself the five-metric P&L payload. It can support filing discovery, period/basis/revision selection and provenance, but the downloaded XBRL instance still needs fact/context/unit validation and line-item mapping.
- Implementation requirement refined: retain the exact filing-index metadata and XBRL URL with every parsed quarter; do not mix standalone/consolidated or original/revised submissions; use the revised filing only when its identity, timestamp and period are verified. Verify whether quarter filing values are discrete-quarter or year-to-date before treating them as quarterly observations.
- Official references reviewed: https://www.nseindia.in/companies-listing/corporate-integrated-filing and https://www.nseindia.in/static/companies-listing/xbrl-information.

Disposition: discovery/index metadata is better specified by NSE's public page, but no actual filing XML was captured in this step. No parser implementation or fixture was added; the five-metric ingestion blocker remains open.


## NSE official taxonomy segmentation and parser-scope audit (2026-12-21)

Reviewed the NSE XBRL Information page and its Financial Results taxonomy archive index.

Verified from NSE's own page:
- XBRL instance facts carry taxonomy-defined tags plus unit of measurement, reporting period and reporting scale; the instance and its matching taxonomy are both required to interpret facts reliably.
- Financial Results taxonomy archives are split into distinct filing families: Ind AS, Other-than-Banks, Banking, NBFC, General Insurance, Life Insurance, and REIT/InvIT. These are not one universal financial-results schema.
- NSE's archive lists downloadable XBRL examples and matching taxonomy files separately. The browser retrieval route could not open the taxonomy ZIP itself, so its detailed tag definitions were not extracted in this step.

Repository implication from the inspected parser:
- fetchAndParseNseXbrl() currently matches a narrow fixed set of namespaces (in-capmkt, in-bse-fin, in-ind-as) and a common set of tags such as RevenueFromOperations, ProfitLossForPeriod, ProfitBeforeTax, FinanceCosts, and EPS tags.
- It does not yet establish taxonomy-family identity or route to separate bank/NBFC/insurance mappings. Applying a non-bank revenue/operating-profit mapping to banks or insurers could produce misleading or structurally incomplete values.
- The user's equity scanner may include financial-sector companies, so ingestion should classify each filing/taxonomy family first. For banks/NBFC/insurance, use dedicated mappings only after validating the matching official taxonomy; otherwise retain unavailable/null metrics rather than forcing industrial-company definitions.
- The current readTagByCtx() still selects facts by context without unit validation; only the later quarter snapshot and annual metric helpers apply explicit units. This is a separate existing parser-risk already recorded above.

Implementation gates updated:
1. Obtain a real NSE filing XML and its exact matching taxonomy version (Ind AS / other-than-banks / bank / NBFC / insurer as appropriate).
2. Bind taxonomy family, entity/symbol, filing identity, reporting basis, context period and unit to every metric.
3. Add separate mapping profiles for non-financial, banking, NBFC and insurance only where the taxonomy supports them; never substitute Sales/Operating Profit/OPM definitions across sectors.
4. Keep unverified sector-specific metrics null and visibly unavailable; do not infer EBITDA as Operating Profit.
5. Add sanitized fixtures from actual filing formats before implementation and test duplicate/revised facts, wrong units, context durations, basis and taxonomy-family mismatch.

Official source: https://www.nseindia.in/static/companies-listing/xbrl-information (NSE XBRL Information / Taxonomy Archives; page indicates update 25-Nov-2026).

Disposition: taxonomy segmentation is now verified at the official index level, but detailed taxonomy schemas and actual filing XML remain uninspected. No production code, tests, fixtures or cache data changed in this step.


## Third-party NSE Integrated Filing parser lead review (2026-12-21)

Reviewed PyPI metadata and project documentation for `jugaad-xbrl` 0.6.0 (released 2026-11-11) as a possible reference implementation, not as an authoritative data source.

What the project claims:
- It parses NSE Integrated Filing - Financials XML and recognizes six filing families: Ind AS, NBFC (Ind AS), Banking, Life Insurance, General Insurance and Other-than-Bank.
- It retains raw facts with context and unit metadata, exposes quarter/YTD periods, and offers canonical cross-format fields. It explicitly says standalone and consolidated are separate filings and should be parsed separately.
- It reports absolute-rupee monetary values and EPS in rupees/share.

Important limitations disclosed by the project itself:
- The `other_than_bank` canonical mapping is unverified because the maintainer had no sample filing for it.
- The project notes live filings use a 2026-01-31 taxonomy while NSE publishes 2025-01-31 taxonomy ZIPs, so some concepts may be unlabelled.
- The published package declares a non-standard "YOLO LICENSE"; do not copy/vendor/depend on it without a separate license compatibility review.
- This is an independent third-party implementation, not an NSE/SEBI-endorsed parser. Its mapping claims require validation against actual official filing XML and matching taxonomy.

Audit disposition:
- This is a stronger research lead than the earlier narrow `nse-xbrl` project because it explicitly models multiple sector filing formats and quarter vs YTD. It may guide a test matrix or mapping comparison only.
- Do not import its canonical values, unit conversion assumptions, or formulas into production until inspected against real official filings for each sector and tested for context duration, units, basis, revisions, and taxonomy version.
- No production code, tests, fixtures, cache, scanner rules or dependencies changed in this review. Module 27 remains blocked on obtaining actual BSE response and NSE filing XML + matching taxonomy; no CI/PR/merge claimed.

Reference reviewed: https://pypi.org/project/jugaad-xbrl/ (version 0.6.0; project documentation and declared limitations).
