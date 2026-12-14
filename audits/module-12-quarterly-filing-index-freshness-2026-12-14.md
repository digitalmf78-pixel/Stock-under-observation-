# Module 12 — quarterly filing index freshness and ingestion audit (2026-12-14)

## Scope
Audit only the existing quarterly-fundamentals data path. No scanner selection rules, scoring, thresholds, liquidity gates, or trade behavior are changed.

## Findings

1. `outputs/v8_official_financial_results_filings.csv` is a static input to `NsePipelineEngine.loadXbrlFilings()`. The loader reads the local CSV and groups rows by symbol. The pipeline's normal load and `refreshFundamentalsAndCatalystsAsync()` paths reload this file; they do not retrieve a fresh exchange filing index.
2. The checked-in index contains 31,107 rows across 2,446 symbols, covering publication dates from 2025-04-08 through 2026-11-13. At the 2026-12-14 audit date, the newest publication date in this file is 31 days old. It cannot by itself guarantee latest quarterly coverage.
3. `fetchTrustedIndianFundamentals()` accepts XBRL filings as an input but currently fetches Screener first, parses only one selected NSE XBRL filing, and probes the BSE TabResults endpoint mainly for EPS / market-cap evidence. It does not aggregate three or four quarter filings into `quarterlyHistory`.
4. `fetchAndParseNseXbrl()` currently returns growth/ratio/EPS fields, not the required complete quarterly row of Sales, Operating Profit, OPM, Net Profit and EPS.
5. The NSE XBRL parser's context filter already distinguishes 75–105 day quarter contexts from half-year/YTD contexts. This is a useful base, but the full metric mapping and units still require filing-level fixtures.
6. The existing `quarterlyHistory` builder in `fundamentalService.ts` is sourced from Screener quarterly rows. Existing cache fallback can preserve an older history, but it does not establish that the values came from official exchange XBRL.

## Verified filing-format observations

- NSE's Integrated Filing–Financials listing exposes quarter end, submission type (Original/Revision), audited status, standalone/consolidated basis, XBRL link, publication/revision timestamps and revision remarks.
- An official NSE iXBRL filing inspected during this audit explicitly reports currency INR, rounding unit Lakhs, reporting quarter, basis, audit status, and separate three-month and year-to-date columns. The three-month figures must be selected by their duration context; cumulative/YTD figures must not be mistaken for quarter-only figures.
- BSE circulars confirm the Integrated Filing–Financial XBRL utility is available through BSE Listing Centre. NSE/BSE notices describe a single-filing API integration for Integrated Filing–Financials effective 2026-01-03, and state that an Integrated Filing XBRL downloaded from either exchange can be used for filing on the other. This does not by itself prove that a public BSE query endpoint exposes downloadable historic XBRL for every symbol.

## Required implementation sequence

1. Build/validate a live official filing-index discovery path. Probe BSE's public official filing surface first; where no public XBRL link is exposed, use the official NSE Integrated Filing index as fallback (including shared filings). Do not treat BSE quote/TabResults data as a full financial statement.
2. Preserve symbol, quarter-end, filing publication date/time, Original/Revision status, revision remarks, audited flag, reporting basis, official source and exact XBRL URL per filing.
3. Fetch at least the latest three distinct quarter-end filings for one consistent reporting basis; four where available. Select the latest valid revision for each quarter. Do not mix standalone and consolidated.
4. Parse filing-specific three-month contexts only. Validate unit scaling (including Lakhs to Crores) and taxonomy/tag mappings using real official XML fixtures for relevant company formats.
5. Populate Sales, Operating Profit, OPM, Net Profit and EPS only when their tags or documented calculations are supported. Missing or ambiguous fields remain null. OPM may be derived only from verified operating profit and sales.
6. Persist per-quarter source URL, filing date, basis, revision, units and parse status. Mark history INCOMPLETE when fewer than three distinct verified quarters are available. Screener may remain a labelled last-resort secondary source, never silently overwrite an official value.

## Operating Profit definition remains an implementation gate

Do not map a generic PBT or EBITDA figure directly to Operating Profit. The project must explicitly settle on an accounting definition compatible with its existing Screener field, then implement a documented formula using verified XBRL components (for example, PBT before exceptional items + finance costs − other income for EBIT, only where those components and signs are present). If the components are absent or taxonomy differs, keep Operating Profit and OPM null rather than guessing.

## Validation status

- Source inspection: PASS for identifying the static index ingestion and current single-filing parser path.
- Live index refresh: NOT IMPLEMENTED / NOT VERIFIED.
- Multi-quarter official XBRL aggregation: NOT IMPLEMENTED.
- Five-metric mapping and unit conversion: NOT IMPLEMENTED.
- Full CI / build / Google AI Studio runtime: NOT RUN for this audit note.

## Explicitly unchanged

No scanner selection rules, tiers, scoring, thresholds, delivery gates, liquidity limits, or trading behavior were changed.

## Live discovery follow-up (2026-12-14)

- The official NSE Integrated Filing–Financials public page is currently discoverable and renders a paginated filing table. The page reports 31,173 records (1,559 pages at 20 rows/page) and exposes quarter end, Original/Revision, audited status, Standalone/Consolidated, XBRL attachment, broadcast timestamp, revision timestamp and remarks. This is a stronger live-index candidate than the checked-in CSV snapshot.
- The official SEBI corporate-filings directory points to BSE's Financial Results page and NSE's Integrated Filing page. BSE's official circular confirms the XBRL utility is available to issuers through BSE Listing Centre. However, this audit has not verified a public BSE historical results endpoint that returns downloadable XBRL instance links for the required universe. Do not assume BSE TabResults or announcement-PDF endpoints are equivalent to an XBRL filing index.
- NSE's public page proves that the filing index is visible to users, but the underlying data/API request contract has not yet been verified from the repository runtime. The previously identified /api/integrated-filing-results route is undocumented; it must not be treated as a stable supported API until a clean unauthenticated session test confirms response shape, pagination, rate behavior and XBRL URL reachability.
- Decision: keep BSE-first as the intended source priority, but do not implement an unverified BSE XBRL discovery call. Next technical gate is a reproducible unauthenticated fetch test of the official NSE page's underlying index request (or its downloadable CSV) from the app's Node runtime, with no copied browser cookies, credentials, paid service or user-provided secrets. If this fails or is blocked, report the source as unavailable rather than silently falling back to stale CSV.

## Live endpoint feasibility check (follow-up)

- The official NSE Integrated Filing page exposes a public UI, pagination controls and a CSV download control. A page render alone does not prove that its underlying JSON index can be consumed by the app. The CSV control resolved in the inspection tool to an icon asset rather than a data file, so the actual download URL was not verified.
- A public third-party implementation documents the likely NSE route `/api/integrated-filing-results` and query fields (`index`, `symbol`, `issuer`, `period_ended`, `type`, `page`, `size`) plus an XBRL attachment field. Its own client explicitly warns that NSE Akamai protection commonly requires browser-issued cookies and that these cookies expire. This is not official API documentation and is not a production-safe contract.
- No browser cookies, copied session headers, paid data feed or credentials will be introduced. No app code was changed in this step. The current GitHub-connected inspection path cannot execute the app's Node runtime, so it cannot certify a clean unauthenticated fetch from the deployed Google AI Studio environment.
- BSE's official circular confirms that Integrated Filing–Financial XBRL is submitted through the BSE Listing Centre XBRL section. The official BSE material inspected does not expose a public, unauthenticated historical XBRL-index download contract. BSE remains preferred where a verifiable public XBRL filing URL exists; otherwise the source is not assumed available.
- Result: live discovery is NOT YET VERIFIED for unattended app use. Keep the static CSV labelled as a stale snapshot; do not silently present it as a live index. Before implementation, a clean runtime probe must demonstrate a no-cookie request, stable JSON/CSV schema, pagination, and at least one real XBRL URL fetch. If the probe is blocked, retain explicit stale/incomplete status and evaluate a manual official CSV import path rather than relying on fragile cookies.


## Official NSE page cross-domain check (2026-12-14)

- A second official NSE-hosted page variant at `https://www.nseindia.in/companies-listing/corporate-integrated-filing` is indexed with a populated Integrated Filing–Financials table, unlike the earlier `www.nseindia.com` render inspected in this audit. The indexed page reports 31,173 records (1,559 pages at 20 records/page); a sample visible row includes quarter end, submission type, audit status, standalone/consolidated basis, XBRL attachment size, broadcast timestamp and revision fields.
- The same page exposes a CSV download control, but the inspected link resolves only to the `icon-xls.svg` asset. Therefore the actual CSV data URL and file schema remain unverified.
- This confirms that a populated official NSE-hosted filing index is publicly visible in the page-render/search surface. It does **not** yet confirm that the app's Node runtime can fetch the index without cookies, nor that its XBRL attachment URLs are anonymously retrievable. The documented unofficial route remains excluded from implementation until that test passes.
- Follow-up decision unchanged: test the page's underlying data request or real CSV URL from a clean no-cookie runtime; verify pagination and fetch at least one real filing attachment. Do not replace the current static CSV or claim live refresh until all checks pass.


## Symbol-filtered official index verification (2026-12-14)

- The official NSE Integrated Filing–Financials page was opened with the query parameters `integratedType=integratedfilingfinancials&symbol=GAIL&tabIndex=equity`. The rendered result reports 19 filings for GAIL and shows separate standalone and consolidated records, quarter-end dates, submission type, audit status, XBRL attachment size, broadcast timestamp and revision fields.
- This verifies that the official web page supports a symbol-filtered view through URL parameters and that the page can expose a company's filing history in its rendered output. It does not reveal the underlying data-request contract or the actual attachment hrefs to the app runtime.
- The CSV link remains represented in the page extraction as an image/control, not a verified downloadable CSV URL. No stable pagination API, no-cookie Node fetch, or direct XBRL attachment retrieval has yet been demonstrated.
- Next gate: identify the actual href/action behind one GAIL XBRL row and the CSV control, then test public retrieval without cookies. The symbol URL is a useful official manual lookup fallback, but is not yet a programmatic ingestion contract.


## GAIL row-level XBRL link and revision behavior check (2026-12-14)

- The current official NSE symbol-filtered page lists GAIL filing rows with visible XBRL attachment sizes. For the 30-Sep-2026 original filings it lists separate standalone (1.22 MB) and consolidated (106.63 KB) XBRL attachments; for 31-Mar-2026 audited originals it lists separate standalone (1.24 MB) and consolidated (108.21 KB) attachments. This reinforces that the ingestion key must include quarter-end and reporting basis, not symbol alone.
- The page also lists multiple 30-Jun-2026 revisions. Some rows show the XBRL cell as “Technical error” while the original filing row shows an attachment size. Therefore revision metadata alone cannot be treated as proof that a usable revised XBRL payload is available. The ingestion path must record attachment-fetch/parse status per filing and retain the latest successfully verified revision according to a documented policy; it must not silently discard or replace values.
- The web extraction does not expose the row's actual XBRL hyperlink target. A separate third-party data product shows an example NSE archive URL under `nsearchives.nseindia.in/corporate/xbrl/...`, but this is not a verified GAIL row URL and is not used as a production URL template.
- Result: exact official row-level attachment URL and anonymous attachment retrieval remain NOT VERIFIED. No code change.


## Official NSE taxonomy and page-link inspection (2026-12-14)

- NSE's official XBRL information page explains that XBRL instance documents carry tagged facts plus unit of measurement, period and scale; it also publishes a taxonomy archive and separate Regulation 33 Integrated Filing–Financial taxonomy packages for Ind AS, non-bank, banking, insurance and other entity categories. This is useful for a taxonomy-aware parser and confirms that one universal tag map is unsafe across all issuer types.
- The official Integrated Filing–Financials page exposes the CSV control and XBRL column in its rendered table, but its extracted link map does not expose a data-file URL for the CSV control or row-level XBRL href. The “Convert XBRL into Excel” link points to a separate NSE-hosted conversion service; it is not a filing-index API or a raw XBRL attachment URL.
- The page extraction currently returns the table headings and control labels but does not expose the underlying row action targets. Thus this inspection does not close the no-cookie API/attachment test. No guessed URL or third-party route is promoted to production.
- Implementation implication: retain issuer-category-aware taxonomy fixtures (e.g. banking vs non-banking vs insurance) and validate unit/period/scale from each instance; do not parse every issuer using one fixed taxonomy/tag map.
- Status remains: official index visible; CSV raw URL, row-level XBRL href, and anonymous app-runtime retrieval NOT VERIFIED. No application code changed.


## Official NSE iXBRL metric-level fixture inspection (2026-12-14)

- Opened an actual NSE-hosted Integrated Filing — IndAS iXBRL filing for Viyash Scientific Limited (NSE symbol VIYASH; quarter ended 30-Sep-2026). The filing explicitly states INR presentation currency, rounding in Lakhs, quarterly reporting, Standalone basis and Unaudited status.
- Its financial-results table separately provides the three-month column and the year-to-date column. For the three months ended 30-Sep-2026, Revenue from operations is 39,065 Lakhs, Net Profit/Loss for the period from continuing operations is 2,336 Lakhs, and Basic EPS from continuing operations is ₹0.53. The same page separately gives YTD revenue of 74,434 Lakhs and YTD net profit of 4,428 Lakhs. The parser must select the duration-matched quarter fact, not accidentally use the cumulative/YTD value.
- Normalization example only: 39,065 Lakhs = ₹390.65 Crore; 2,336 Lakhs = ₹23.36 Crore. EPS remains ₹0.53 per share and must not be scaled as a monetary total. This is a filing fixture, not a general market value.
- The inspected results table does not disclose a direct line item named Operating Profit or OPM. It does disclose revenue, expense components (including finance costs and depreciation), total profit before exceptional items and tax, exceptional items, tax and net profit. Operating Profit/OPM therefore remain null for this fixture unless the project formally adopts and validates a specific calculation definition and all required components/sign conventions are available.
- A second official NSE iXBRL filing for Ajanta Pharma (quarter ended 30-Jun-2026, Consolidated, Unaudited) confirms the same broad structure: Revenue from operations, expenses, PBT, Net Profit and Basic/Diluted EPS are separately presented; the segment-reporting section separately describes segment result as profit before tax and interest. Segment result is not interchangeable with company-level Operating Profit.
- Implementation implication: preserve exact reporting period, duration/context, basis, audit status, currency and scale for every fact; normalize Lakhs to Crores only for rupee totals; retain EPS per share; never synthesize Operating Profit from PBT, EBITDA or segment result without an explicitly approved, documented formula.
- This is a source/schema fixture inspection only. It does not prove a no-cookie automated fetch from the app runtime, does not implement multi-quarter aggregation, and does not change app code or scanner rules.


## Cross-industry taxonomy coverage check (2026-12-14)

- The official NSE XBRL information page publishes distinct Regulation 33 Integrated Filing–Financial taxonomy packages for Ind AS, Other than Banks, General Insurance, Life Insurance, Banking and NBFC. It also provides taxonomy archive downloads and describes instance facts as carrying unit, period and scale metadata. This confirms the parser must detect the filing's declared taxonomy/family rather than assume a single company-wide mapping.
- The official Integrated Filing–Financial listing remains a paginated public UI with Company and Quarter Ending filters, CSV download control and XBRL column. The page's visible UI still does not establish the no-cookie JSON/CSV ingestion contract or the row-level attachment URL.
- BSE's 14-Oct-2026 notice (NoticeBlue reproduces the notice and links the BSE attachment) states that life, general and health insurers and reinsurers must use the revised Integrated Filing Financials—Insurance Ind AS format. This is evidence that insurance taxonomy/format versions can change over time; a parser must store taxonomy namespace/version and fixture date, not merely industry name.
- No actual bank, NBFC, general-insurance or life-insurance filing XML has yet been downloaded and parsed in this audit. Therefore cross-industry metric-tag mappings remain NOT VERIFIED. Do not claim that the Ind AS corporate fixture validates financial-sector filings.
- Next validation gate: obtain one official instance XML fixture per taxonomy family (Banking, NBFC, General Insurance, Life Insurance, Other-than-Banks/Ind AS), record taxonomy namespace/version, and compare quarter-only contexts, basis, units and five required metrics. Keep Operating Profit/OPM null where the filing taxonomy does not provide an unambiguous value or approved formula.
- Status: taxonomy family availability confirmed from official NSE page; current versioned insurance format change identified from BSE notice; representative cross-industry instance parsing NOT DONE; no app code or scanner rules changed.


## Official taxonomy archive link-level verification (2026-12-14)

- Opened the official NSE XBRL Filing Information page and inspected its actual hyperlink targets for the Regulation 33 Integrated Filing–Financial taxonomy archives.
- The page exposes separate official ZIP links for Banking taxonomy (Financial%20Results_Banking%20Taxonomy.zip), NBFC taxonomy (Financial%20Results_NBFCTaxonomy.zip), and General Insurance taxonomy (Financial%20Results_General_Insurance_Taxonomy.zip). The page also lists separate Ind AS, Other-than-Banks, Life Insurance, REIT/InvIT and corresponding XBRL utility packages. The page states that XBRL instance facts carry unit, period and scale metadata.
- The Banking, NBFC and General Insurance ZIP URLs resolve to NSE archive hostnames, but the inspection/download environment returned an access error for these ZIP payloads. Therefore archive link existence is confirmed; archive bytes, taxonomy namespace/version contents and schema definitions are not yet inspected. No parser mapping is inferred from filenames.
- NSE's official circular dated 14-Oct-2026 confirms the revised Integrated Filing Financials–Insurance IND AS format is available on NEAPS for insurers/reinsurers. This is a versioned format transition; historical and revised insurance filings must not be parsed using one assumed static mapping.
- Validation status update: official taxonomy archive links confirmed; archive payload extraction NOT VERIFIED; real Banking/NBFC/Insurance instance parsing NOT DONE; no application code or scanner rules changed.
- Next gate: obtain the ZIP payloads from an accessible official NSE source and inspect the schema entry points (taxonomy namespaces, concepts, labels, presentation/calculation relationships). Then acquire actual issuer instance XMLs for each taxonomy family and test quarter duration, units, basis and metric concepts before implementing mapping.


## Direct official taxonomy archive target check (2026-12-14)

- Inspected the official NSE XBRL Filing Information page link target for the consolidated Taxonomy Archives download. The exact target exposed by the official page is `https://nsearchives.nseindia.com/web/mediaattachment/2026-07/Taxonomy_Archives_20260731164437.zip`.
- The web inspection service could not open this ZIP target, and a direct file-download attempt in the available runtime also failed. Thus the exact official archive URL is now known, but the archive bytes are still unavailable in this audit environment; taxonomy namespaces, schema concepts and version contents have not been independently inspected.
- The official NSE page also lists individual XBRL format and taxonomy downloads by family (Ind AS, Other-than-Banks, General Insurance, Life Insurance, Banking and NBFC), which may provide alternate direct targets if the consolidated archive remains inaccessible.
- A third-party XBRL parser package (xbrlkit) independently documents using a locally cached NSE taxonomy archive and reports that NSE-hosted filing downloads may refuse non-browser programmatic requests. This is corroborative third-party evidence only, not an NSE service guarantee or a production API contract. No implementation dependency is selected from this observation.
- Result: official archive link target confirmed; ZIP payload retrieval NOT VERIFIED; no schema/tag mapping can yet be claimed. No app code, fundamental values, or scanner rules changed.
- Next step: try the official individual taxonomy ZIP links and/or an accessible official mirror/issuer filing route, then inspect archive contents and a real issuer XML fixture. If official files remain inaccessible to unattended fetch, preserve the explicit source limitation and do not rely on browser cookies or guessed endpoints.


## Official Life Insurance filing fixture — statement structure and metric comparability (2026-12-14)

- Opened an official NSE-hosted Integrated Filing — LI instance for Canara HSBC Life Insurance Company Limited (CANHLIFE), quarter ended 30-Sep-2026. Filing metadata states INR, rounding in Lakhs, Quarterly, Standalone and Unaudited. It explicitly separates Current Quarter (01-Jul-2026 to 30-Sep-2026) from Year-to-Date (01-Apr-2026 to 30-Sep-2026).
- The filing has distinct Policyholders' Account and Shareholders' Account statements. For the current quarter, Policyholders' Account reports Total Income ₹251,100 Lakhs, Total Expenses ₹252,249 Lakhs and Net Surplus/(Deficit) ₹(1,149) Lakhs. Shareholders' Account reports Profit Before Tax ₹4,821 Lakhs, Profit After Tax ₹4,305 Lakhs and Basic/Diluted EPS ₹0.45. The YTD values are separate and must not be mistaken for quarterly values.
- This proves an important mapping boundary: a life insurer's Policyholders' Account net surplus is not the same metric as Shareholders' Account PAT. A generic 'Net Profit' field must not accidentally ingest the policyholders' deficit or combine both accounts. For this insurer format, shareholder PAT and EPS are identifiable in the Shareholders' Account; the ordinary industrial-company 'Sales / Operating Profit / OPM' trio is not directly represented as comparable standard fields.
- The filing includes insurer-specific operating expense, premium, investment income, policyholder benefits, actuarial liability, solvency and expense ratios. These are industry-specific measures and should be preserved separately if/when the app supports insurer fundamentals; they must not be relabelled as industrial Sales, Operating Profit or OPM.
- Official source inspected: NSE-hosted iXBRL page for CANHLIFE filing `INTEGRATED_FILING_LI_200249_09102026164812_iXBRL_WEB.html`. This is a real public rendered filing fixture; this inspection does not establish a no-cookie app-runtime download contract or multi-quarter coverage.
- Validation status: Life Insurance filing structure and quarter/YTD separation verified from one official instance; taxonomy ZIP bytes/schema not yet inspected; Banking, NBFC and General Insurance instance parsing still NOT DONE; no app code or scanner rules changed.
- Implementation gate: classify insurer reporting family and account section before mapping PAT/EPS. For the current generic fundamentals schema, leave non-comparable Sales/Operating Profit/OPM null for insurance issuers rather than fabricate comparability. Consider dedicated insurer-specific fields only in a separately approved future scope; do not expand current implementation scope silently.


## Official Banking and NBFC instance fixtures (2026-12-14)

- Opened an official NSE Integrated Filing — Banking iXBRL instance for Utkarsh Small Finance Bank (UTKARSHBNK), quarter ended 30-Sep-2026, Standalone, Unaudited, INR Lakhs. The financial-results table explicitly separates the three-month column (01-Jul-2026 to 30-Sep-2026) from YTD (01-Apr-2026 to 30-Sep-2026).
- In the quarter-only column, the filing reports Total Interest Earned ₹90,925.62 Lakhs, Other Income ₹9,302.44 Lakhs, Total Income ₹1,00,228.06 Lakhs, Operating Expenses ₹44,308.68 Lakhs, Operating Profit before provision and contingencies ₹8,524.39 Lakhs, provisions other than tax and contingencies ₹16,588.85 Lakhs, Net Profit for the period ₹(6,985.22) Lakhs, Basic EPS ₹(0.39), Gross NPA ₹1,18,924.68 Lakhs and Gross NPA ratio 5.96%. This proves the banking template has a specifically named operating-profit measure, but it is explicitly before provisions and contingencies; it is not automatically comparable with a non-financial company's operating profit/OPM.
- The same bank filing provides separate YTD amounts. The parser must use the 3-month column for quarterly history and must not mistake the six-month cumulative column for a quarter.
- Opened an official NSE Integrated Filing — NBFC iXBRL instance for Cholamandalam Financial Holdings (CHOLAHLDNG), quarter ended 30-Sep-2026, Standalone, Unaudited, INR Lakhs. The filing reports Total Revenue from Operations ₹3,100 Lakhs, Total Income ₹3,100 Lakhs, Total Expenses ₹82 Lakhs, Profit Before Tax ₹3,018 Lakhs, Net Profit ₹2,789 Lakhs and Basic EPS ₹1.49 in the quarter-only column; YTD is separately shown. Its revenue is broken into interest, dividend, fees/commission, fair-value gains and service income, so the revenue components should be preserved rather than mapped using a generic industrial sales assumption.
- In this NBFC example, the statement does not provide a directly named Operating Profit line. The listed expense components do not justify assuming that PBT or EBITDA equals Operating Profit. Keep generic Operating Profit and OPM null unless a separately approved and accounting-consistent definition is supported by all necessary components.
- Banking fixture shows that Gross/Net NPA amounts and ratios are separate explicit metrics; these must not be mixed with profit or revenue fields. The bank's operating-profit-before-provisions line should be retained as a banking-specific measure if supported by the app schema, not silently relabelled as generic industrial Operating Profit.
- Official fixtures inspected: NSE-hosted `INTEGRATED_FILING_BANKING_209090_03112026204751_iXBRL_WEB.html` (UTKARSHBNK) and `INTEGRATED_FILING_NBFC_INDAS_211145_06112026152621_iXBRL_WEB.html` (CHOLAHLDNG). This verifies the rendered filing structures and reported values only; it does not establish no-cookie automated app-runtime retrieval or three/four-quarter aggregation.
- Validation status: one official Banking fixture and one official NBFC fixture inspected; General Insurance instance parsing remains NOT DONE; taxonomy ZIP schema extraction remains NOT VERIFIED; no app code, fundamentals cache, or scanner rules changed.


## Official General Insurance instance fixture (2026-12-14)

- Opened official NSE-hosted Integrated Filing — General Insurance iXBRL fixtures for quarter ended 30-Sep-2026. One standalone audited filing exposes separate Current Quarter (01-Jul-2026 to 30-Sep-2026) and Year-to-Date columns; a second consolidated unaudited filing for the same quarter exposes the same broad filing family. The official GICRE symbol-filtered filing index lists 14 records and distinguishes original, audit status, consolidated basis, details attachment and XBRL attachment.
- The General Insurance filing is not an ordinary industrial P&L. It provides segment-wise premium, investment income and other income, plus segment technical liabilities (including unexpired-risk reserves and unexpired-claims reserves such as IBNR/IIBNER), premium deficiency and underwriting profit/loss. Values are presented in Lakhs and the quarter-only and YTD columns are explicitly separate.
- Example from the official standalone audited fixture: Fire segment net premium ₹13,754 Lakhs, investment income ₹5,928 Lakhs and other income ₹106 Lakhs; Marine segment net premium ₹19,198 Lakhs, investment income ₹2,000 Lakhs and other income ₹64 Lakhs. These are segment figures and must not be summed or relabelled as company-wide Sales without checking the full segment set and the filing's total/statement reconciliation.
- The consolidated unaudited fixture shows a separate reporting basis and audit status, reinforcing that basis and audit state must be stored as filing metadata and not mixed when building a quarterly series.
- Official filing format is explicitly titled “Format for financial results by general insurance companies filed with stock exchanges”; it is a dedicated insurance format, not the generic Ind AS company P&L. A generic industrial Operating Profit/OPM cannot be assumed from segment underwriting profit/loss or premium/investment income.
- NSE circular dated 14-Oct-2026 says the revised Integrated Filing Financials–Insurance IND AS utility is available on NEAPS for listed insurers/reinsurers; entities granted FY 2026-27 Ind AS forbearance may continue the older formats. Thus the parser must inspect the actual format/taxonomy version and cannot route every insurer through one fixed template.
- Validation status: one official General Insurance standalone audited fixture and one consolidated unaudited fixture inspected at rendered-page level; filing-index symbol filter and basis distinction confirmed. Raw XML schema/tag extraction and no-cookie automated retrieval remain NOT VERIFIED. No app code or scanner rules changed.
- Implementation boundary: retain insurer-specific premium, investment income, underwriting result and technical-liability metrics separately. For the current generic five-metric stock schema, do not invent Sales/Operating Profit/OPM for insurers; populate only fields with an explicitly comparable, filing-supported definition. Keep source, quarter, basis, audit status, taxonomy/format version, units and parse status attached.


## Cross-industry quarterly fundamentals mapping matrix — audit proposal (2026-12-14)

### Common filing controls (mandatory for every issuer)

- Primary series key: ISIN + quarter-end + reporting basis (Standalone or Consolidated) + taxonomy/format family. Store symbol as a dated alias, not the only identity key.
- Keep one record per distinct quarter-end. For each quarter and basis, select the latest successfully fetched and parsed valid revision; preserve earlier revisions and their source metadata for audit. A newer row marked Technical error or with an unavailable/broken attachment must not overwrite the last verified payload.
- Accept only the exact three-month duration context for a quarterly point. Store YTD/half-year contexts separately; never substitute a cumulative number for a quarter. For March quarter, distinguish a true three-month March quarter from twelve-month annual context.
- Preserve source exchange, filing URL, attachment URL, publication timestamp, quarter-end, revision status/remarks, audited/unaudited status, basis, taxonomy namespace/version, currency, unit/scale, context start/end, parse status and retrieval timestamp.
- Convert INR Lakhs to Crores by dividing rupee totals by 100; do not scale per-share EPS, ratios or percentages. Preserve original reported value and unit alongside normalized value.
- A stock's generic quarterly history is COMPLETE only with at least three distinct quarter-ends successfully parsed on the same basis and with required core fields. Four quarters are preferred where available. Missing/ambiguous fields remain null and history is INCOMPLETE; no interpolation, fabricated values or silent fallback.

### Proposed metric policy by issuer family

| Issuer family | Revenue-like metric | Operating Profit | Net Profit | EPS | OPM |
|---|---|---|---|---|---|
| Non-financial Ind AS / Other-than-Banks | Revenue from operations (exclude other income from the revenue field) | Only if directly disclosed or derived by an explicitly approved, consistently supported formula; otherwise null | Statement PAT attributable to the reporting entity, with continuing/discontinued and minority attribution handled explicitly | Basic EPS, same continuing/total basis as PAT | Only when both compatible revenue and approved operating profit exist |
| Banking | Interest earned and other income stored separately; Total Income may be a separate bank metric, not silently renamed Sales | Preserve bank-specific Operating Profit before provisions/contingencies as a bank metric; do not map to industrial Operating Profit by default | Bank statement PAT, same basis and period | Basic EPS | Generic industrial OPM not applicable; keep null |
| NBFC | Revenue from operations; retain interest, fees, dividend, fair-value and other components where available | Direct line or approved NBFC-specific calculation only; never use PBT/EBITDA/segment result as a proxy | Statement PAT | Basic EPS | Only if a comparable approved operating-profit definition exists; otherwise null |
| Life Insurance | Premium and investment income are separate insurer metrics; no generic Sales mapping | Not comparable to industrial operating profit without an approved insurer definition | Shareholders' Account PAT, never Policyholders' Account surplus/deficit | Shareholders' Account EPS | Not applicable to generic OPM |
| General Insurance | Net premium, investment income and other income stored separately; do not infer one generic Sales total from selected segments | Underwriting result is insurer-specific, not generic operating profit | Statement-level PAT, only after confirming correct statement/account and basis | Basic EPS if disclosed | Not applicable to generic OPM |
| REIT / InvIT (if present in liquidity universe) | Preserve property/infrastructure operating revenue and distribution metrics separately | Do not assume industrial Operating Profit is comparable | Entity-level PAT plus sector metrics such as NDCF separately | EPS only where applicable and disclosed | Do not calculate generic OPM without an approved sector definition |

### Proposed minimum data contract for the existing generic five fields

- `salesCr`: populated only from a verified, comparable Revenue from Operations / approved sector-specific revenue definition. For banks and insurers, retain their native revenue/interest/premium fields separately; do not force them into industrial Sales.
- `operatingProfitCr`: populated only from a direct, semantically equivalent reported fact or a documented approved formula. No automatic PBT, EBITDA, segment result, underwriting profit or bank pre-provision operating profit substitution.
- `opmPct`: calculated only as `operatingProfitCr / salesCr * 100` when both are verified and comparable. Otherwise null.
- `netProfitCr`: exact statement-level PAT for the selected reporting entity/basis, with sector-specific account attribution checks (especially insurance). If not comparable/ambiguous, null.
- `eps`: basic EPS with the same entity, basis, period and profit attribution as the PAT row. Diluted EPS remains a separate fact if available; do not substitute it silently.

### Source and fallback policy

- Try official BSE filing record and XBRL attachment first where an accessible, verifiable public filing URL exists; otherwise use official NSE Integrated Filing index/attachment. Do not assume BSE TabResults is a full quarterly financial statement or XBRL source.
- Screener is a labelled secondary source only. It must not silently overwrite official exchange values. Keep source-specific rows and show provenance.
- If an official exchange endpoint is blocked, stale or unavailable, mark refresh/source status accordingly. Do not report stale checked-in CSV data as live. No copied browser cookies, undocumented API dependency, paid feed or invented URL.

### Audit decision and unresolved gates

- The official NSE XBRL information page currently lists distinct format/taxonomy packages for Ind AS, Other-than-Banks, General Insurance, Life Insurance, Banking, NBFC and REIT/InvIT. This supports taxonomy-family routing, but taxonomy ZIP contents and raw XML concept mappings have not yet been extracted/validated.
- Official filing fixtures inspected to date demonstrate different statement structures across Ind AS, Banking, NBFC, Life Insurance and General Insurance. They are rendered filing fixtures, not a complete parser test suite. At least one official General Insurance fixture was inspected; Banking/NBFC/Life/General Insurance metric semantics must remain family-specific.
- Live no-cookie automated filing-index retrieval, direct XBRL attachment retrieval, official BSE-first public endpoint and multi-quarter 3/4-quarter aggregation remain NOT VERIFIED / NOT IMPLEMENTED.
- This matrix is an audit proposal, not an approved implementation change. User confirmation is required before changing the data model or code. No application code, scanner logic, liquidity filters, scoring or selection rules changed in this step.


## Existing quarterly-history schema and source-path audit (2026-12-14)

### Files inspected

- `src/types/trading.ts` — `QuarterlyFinancialPoint` and `FundamentalProfile.quarterlyHistory`.
- `server/services/fundamentalService.ts` — quarterly history construction and official metric merge.
- `server/indianFundamentals.ts` — Screener quarterly table parsing, BSE lookup, and NSE XBRL filing selection.

### Confirmed implementation facts

1. `QuarterlyFinancialPoint` currently contains only `period`, optional `label`, `salesCr`, `operatingProfitCr`, `opmPct`, `netProfitCr`, `eps`, optional `source`, and optional `basis`. It has no per-quarter source URL, filing ID, publication date, revision status, audited flag, currency/unit/scale, duration context, taxonomy version, or parse status. A profile-level `sourceUrl` cannot prove the provenance of every historical quarter.
2. Both quarterly-history construction paths inspected build history from Screener quarter tables (`datedQuarters` in `fundamentalService.ts`, and `qtrTable` in `indianFundamentals.ts`). The resulting point labels the source as Screener and carries the selected reporting basis. The inspected code does not construct a multi-quarter quarterly history from the official NSE XBRL filing list.
3. The `fetchTrustedIndianFundamentals` path calls `fetchScreenerFullData` before choosing an NSE XBRL filing. It selects a latest filing for a preferred basis and parses that filing; the code inspected selects one consolidated and one standalone candidate, not a four-quarter filing set. The BSE call in this path is `fetchBseOfficialData`, whose inspected endpoints are `TabResults_New`, `StockTrading`, and `Corpforthresults`; this is not an official BSE quarterly XBRL history collector.
4. The service merges selected official metric overrides into the broader fundamental payload, but the inspected merge block does not replace `quarterlyHistory` with a verified official multi-quarter series. Therefore a UI quarterly history may remain Screener-derived even when the profile also lists BSE/NSE as a source for other fields.
5. Both quarterly parsers derive OPM from `operatingProfitCr / salesCr` when a provider OPM is missing. That calculation is only as semantically reliable as the upstream labels. Current generic type does not record whether the operating-profit figure is EBITDA, EBIT, financing profit, or another sector-specific measure.
6. The quarterly parsers filter out completely empty rows but do not themselves enforce a minimum of three verified quarter-ends. The current shape has no explicit quarter-history completeness status. `FundamentalCoverage` is a broader profile status and must not be treated as proof that quarterly history has three or four verified periods.

### Data-integrity gap classification

- **BLOCKER — provenance granularity:** per-quarter source and filing metadata are absent; cannot prove every row's official/secondary origin or revision.
- **BLOCKER — official multi-quarter coverage:** inspected flow parses one selected NSE filing and does not aggregate 3–4 official quarter filings into `quarterlyHistory`.
- **BLOCKER — metric semantics:** generic Operating Profit/OPM fields cannot distinguish EBITDA/EBIT/financing profit or insurer/bank native metrics.
- **BLOCKER — completeness:** no explicit count/status that guarantees at least three distinct, valid, same-basis quarter-ends.
- **WARNING — source priority mismatch:** Screener is fetched first and determines desired basis; official NSE/BSE data is supplementary in the inspected flow. This differs from the agreed BSE → NSE → labelled Screener fallback priority.
- **WARNING — source URL scope:** profile-level URL/source fields are insufficient to trace each quarter independently.

### Safe next-step boundary

This is a read-only audit finding. Do not modify `QuarterlyFinancialPoint`, parser code, UI, source order, scanner rules, or selection logic until the user approves the data contract and a separate implementation task is opened. The immediate next audit should trace every consumer of `quarterlyHistory` (especially pre-result trend calculations and UI renderers) to determine whether missing/null/sector-N/A values are handled safely and whether any consumer assumes industrial Sales/OPM for all issuer types.

### External source verification

The official NSE Integrated Filing page exposes quarter-end, original/revision, audited status, standalone/consolidated basis, broadcast/revision timestamps and XBRL attachment links. Official NSE taxonomy resources are split by issuer family. This confirms the index metadata needed for a future per-quarter provenance contract, but does not prove the app currently stores it. See official NSE pages: https://www.nseindia.in/companies-listing/corporate-integrated-filing and https://www.nseindia.in/static/companies-listing/xbrl-information.


## Quarterly-history consumer audit — Fundamental Vault (2026-12-14)

### Confirmed consumer behavior

- `server/fundamentalVault.ts` creates `qHistory` using `input.quarterlyHistory.slice(-4)` and sets `quartersEvaluated = qHistory.length`.
- Its four-quarter profitable count checks only whether each selected row has a finite `netProfitCr > 0`.
- The vault's `hasDeep4Q` counter is currently `fund?.quarterlyHistory && fund.quarterlyHistory.length >= 4`; it does not independently check four distinct quarter-end dates, same reporting basis, valid source per quarter, original/revision selection, or non-empty required metrics.
- Therefore four array elements can be counted as four quarters even if dates are duplicated, basis is mixed/unknown, rows are stale/secondary/unverified, or the required quarter metrics are missing. The field name `deepVerifiedCount` can consequently overstate verified quarterly coverage because it combines a source gate with a simple array-length check.
- `server/preResultOpportunity.test.ts` contains eight-quarter synthetic fixtures with fully populated industrial-style Sales/Operating Profit/OPM/PAT/EPS. These tests verify trend arithmetic against fixtures; they do not establish that live inputs have the same semantic definitions or official provenance.
- `QuarterlyEpsValuationPanel.tsx` did not contain a direct `quarterlyHistory` reference in the inspected source; its displayed EPS/valuation behavior should be audited separately rather than assumed to be the quarterly-history renderer.

### Severity

- **BLOCKER — false four-quarter coverage indicator:** `hasDeep4Q` counts array length only.
- **BLOCKER — unvalidated quarter identity:** no distinct-period or consistent-basis validation in the observed vault slice/count path.
- **WARNING — synthetic tests only:** trend fixtures do not exercise missing/duplicate periods, mixed bases, stale source rows, sector N/A metrics, or quarter-vs-YTD confusion.

### Safe conclusion

The current Fundamental Vault's four-quarter count is a structural count, not a proof of four verified official quarters. Do not label it official/verified coverage until it validates four distinct period ends, consistent reporting basis, source provenance, quarter duration and metric applicability. This is an audit finding only; no code or scanner rule changed.


## Downstream UI and profitability-gate audit (2026-12-14)

### Quarterly EPS valuation panel

- `src/components/QuarterlyEpsValuationPanel.tsx` does not consume the multi-quarter `quarterlyHistory` array. It consumes profile-level `epsPrev`, `epsCurr`, their period labels, `epsTtmCurr`, and profile-level trailing P/E.
- Its `allVerified` condition is currently true when the profile has any `fundamentalSources`, coverage is not `MISSING`, freshness is `LATEST` or `OLD_3M`, two EPS values are non-null, and trailing P/E is positive. This is not a per-quarter verification: it does not require the two EPS values to carry independently verified official filing provenance, matching basis, or exact quarter context.
- It calculates two-quarter annualized EPS and latest-quarter EPS × 4 as valuation fallbacks when positive TTM EPS is unavailable. These are estimates/annualizations, not reported TTM EPS. The UI must keep these concepts clearly labelled and must not imply they are reported EPS.

### Fundamental profitability gate

- `server/fundamentalVault.ts` evaluates the last four array rows and counts rows with finite `netProfitCr > 0`. When four rows exist, it passes `4Q Consistent Profitability` if at least three are positive; otherwise it fails the rule.
- The calculation does not validate distinct quarter dates, same basis, quarter-only contexts, revision validity, per-row provenance or sector-specific PAT attribution before counting. It can therefore evaluate non-comparable or unverified rows as profitability quarters.
- The `FINANCIAL` sector branch also uses this same generic `netProfitCr` quarterly count. That requires a validated, consistent entity-level PAT mapping for banks/NBFCs/insurers before it can be treated as a comparable profitability test. In particular, insurance account attribution must be settled before a row enters this count.

### UI scope / what was not found

- `StockDetailView.tsx` mounts `QuarterlyEpsValuationPanel` and `FundamentalAuditTable`. The latter is an exchange-mapping/timestamp/freshness audit table, not a renderer of `quarterlyHistory` values.
- Direct `quarterlyHistory` references were not found in the inspected `ScreenerView.tsx`, `NoChaseWaveRadarView.tsx`, `SwingRadarView.tsx`, `FundamentalAuditTable.tsx` or `StockDetailView.tsx`. Swing Radar receives the Fundamental Vault gate result and displays current/TTM EPS plus ROE/ROCE period labels, rather than rendering the full quarterly array.
- `server/swingRadarEngine.ts` passes `fund?.quarterlyHistory` into the Fundamental Vault gate, so the Vault's four-row counting weakness can affect Swing Radar eligibility indirectly. No evidence in this pass that Swing Radar independently calculates quarterly Sales/OPM trends.

### Severity and audit status

- **BLOCKER — false UI verification label:** Quarterly EPS panel's `allVerified` is based on profile-level source/freshness and non-null values, not filing-level EPS provenance.
- **BLOCKER — profitability gate can count non-comparable rows:** last-four positive PAT test lacks quarter identity, basis, provenance and sector attribution validation.
- **WARNING — valuation annualization:** 2Q annualized / latest-quarter ×4 values are derived estimates and must not be confused with reported TTM EPS.
- **WARNING — limited direct quarterly rendering:** the inspected UI mostly displays profile EPS and provenance rather than the full five-metric quarter table; confirm any other renderers before designing the future UI.

No application code, UI, scoring, thresholds, scanner rules or selection logic changed. This section records read-only audit findings only.


## EPS provenance and calculation data-flow audit (2026-12-14)

### EPS provenance contract versus actual data flow

- `src/types/trading.ts` declares optional `epsPrevProvenance`, `epsCurrProvenance`, `epsTtmPrevProvenance` and `epsTtmCurrProvenance`. The `EpsFieldProvenance` contract contains only source, reporting period, fetch timestamp and REFRESHED/RETAINED status; it does not carry filing URL/ID, publication date, revision, reporting basis, units or reported-versus-derived calculation basis.
- In the inspected constructors, these optional EPS provenance properties are not populated. `server/services/fundamentalService.ts` assigns EPS values and period strings from parsed Screener quarterly records; `server/indianFundamentals.ts` assigns them from the Screener quarterly-results table. The declared provenance interface therefore does not establish that the values are filing-verified.
- `QuarterlyEpsValuationPanel.tsx` does not read the EPS provenance properties when setting `allVerified`; it checks only profile-level source list, coverage, freshness, non-null EPS values and positive trailing P/E. The false-positive verification finding remains confirmed.

### EPS extraction and period alignment

- In `server/services/fundamentalService.ts`, quarterly records are sorted by parsed period-end date and aggregate/TTM labels are filtered. The latest EPS comes from the latest row; previous EPS is selected by searching backward for a same standalone/consolidated label with a period gap of 60–125 days. This is a useful adjacency heuristic, but it does not prove unique quarter-end records, exact three-month duration, filing provenance, revision selection or consistent source for both values.
- The same service calculates TTM EPS by summing the last four EPS values after filtering only on the standalone/consolidated label. It checks that all four values are non-null, but does not validate four distinct period ends or regular quarterly spacing in this TTM calculation.
- In `server/indianFundamentals.ts`, latest and previous EPS are taken from the final two parseable quarter-table columns. TTM EPS is the sum of the final four columns (and prior TTM from the preceding four) when all values are parseable. In the inspected logic, these EPS calculations do not apply the service's same-basis filter or a distinct-quarter/spacing validation.
- Both paths use Screener quarterly data for these EPS fields in the inspected constructors. The existence of an official filing elsewhere on the profile does not prove that the EPS fields themselves were sourced from that filing.

### Valuation calculation semantics

- The panel prefers positive `epsTtmCurr`; otherwise it falls back to two-quarter annualized EPS (sum of two quarters × 2), then latest-quarter EPS × 4. These are estimates/annualizations, not an issuer-reported trailing-twelve-month EPS value.
- A separate source-level issue remains: a positive trailing P/E is accepted as a verification prerequisite, but the inspected panel does not establish that the P/E denominator and the displayed EPS use the same basis, date or calculation method.

### Severity

- **BLOCKER — EPS provenance fields are optional and not populated in the inspected data constructors:** profile-level filing/source metadata cannot certify each EPS number.
- **BLOCKER — UI verification ignores EPS provenance:** `allVerified` can show a verified state without quarter-level evidence.
- **WARNING — TTM quarter identity not fully validated:** last-four non-null values can be summed without four distinct quarter-end checks and spacing validation.
- **WARNING — parser-path inconsistency:** the service path filters TTM quarters by reporting basis, while the `indianFundamentals` path uses the final parseable columns without equivalent checks in the inspected block.
- **WARNING — derived valuation fallback:** annualized values must remain explicitly marked as estimates, never reported TTM EPS.

### Audit boundary

This was a read-only source inspection. No application code, UI, data, scanner selection logic, thresholds, tests, CI, PR, merge or Google AI Studio sync was changed or run. Next audit should trace cache/merge retention of EPS fields and inspect the panel's exact labels for reported versus annualized values before proposing any fix.


## EPS merge, cache-retention and valuation-label follow-up (2026-12-14)

### Official override / merge boundary

- `server/fundamentalMetricMerge.ts` accepts only the seven defined metric keys (growth, ROE/ROCE, leverage, interest coverage and operating cash flow). EPS is not part of this override contract.
- In the inspected `fundamentalService.ts` merge block, official metric overrides are applied to `metricEvidence` and the supported seven-metric values; the quarterly history is retained from the primary payload when present, otherwise filled from the legacy payload when basis-compatible. The merge block does not replace `epsPrev`, `epsCurr`, `epsTtmCurr` or their period labels with official XBRL EPS.
- Consequently, an official filing URL or an official source appearing in the merged profile must not be interpreted as proof that the displayed EPS values were refreshed from that filing. The inspected EPS data path remains the primary Screener quarterly parser.

### Cache and retained-value caveat

- The service has a profile-level LRU cache and returns cached payloads when the cache entry is within TTL and has a recognized source. The inspected cache decision is based on profile fetch time/source and XBRL-attempt state, not on independent EPS filing provenance. This does not prove that each EPS field is current or filing-verified.
- The optional `EpsFieldProvenance.status` supports REFRESHED/RETAINED in the type contract, but the inspected constructors and merge path do not populate or use it for the EPS values. The UI also does not distinguish a retained EPS number from a newly refreshed one.

### Panel labels and target selection

- The panel visibly labels the quarterly run-rate as `2Q Annualized EPS` and the fallback as `TTM EPS (4Q) / Q2×4`; this combines two different concepts in one display heading. The sub-label separately shows Q2×4 run-rate, which is helpful, but the main heading can still imply that the displayed figure is an actual TTM when it is actually the 4-quarter sum or unavailable.
- More importantly, the calculation of `effectiveTtmEps` falls back from reported/parsed TTM EPS to two-quarter annualized EPS and then latest-quarter ×4. The valuation panel's primary top target, however, selects `topTarget2Q` first whenever it is available, and only then falls back to `topTargetTtm`. Thus the primary displayed valuation target is normally based on a two-quarter annualized run-rate, even when a four-quarter EPS value exists. This is a valuation-method behavior, not evidence of reported TTM EPS.
- The source code contains a distinct `topTargetLatestQ` calculation, but the primary target selection does not choose it. Keep all such target bases explicit; do not relabel a run-rate as reported TTM.

### Severity and status

- **BLOCKER — official XBRL EPS does not override Screener EPS in the inspected merge contract:** official filing metadata and EPS source are separate facts.
- **BLOCKER — cache freshness is profile-level:** it cannot certify EPS field-level refresh/retention or filing freshness.
- **WARNING — mixed TTM/Q2×4 heading:** a displayed heading can conflate reported trailing EPS and annualized run-rate.
- **WARNING — primary valuation target prefers 2Q run-rate:** users may interpret the valuation target as TTM-based unless the basis is shown next to the target.

Read-only audit only. No code, UI, scanner rules, thresholds, tests, CI, PR, merge or Google AI Studio sync was changed or run.


## EPS parser regression-test coverage audit (2026-12-14)

### Existing tests found

- `server/fundamentalProvenance.test.ts` has an `EPS source period consistency` suite for the standalone helper `selectLatestEpsSource`. It tests choosing the newest period, keeping current/prior EPS from one source pair, same-period tie preference, and rejecting invalid dates/non-finite EPS.
- The helper's tests do not establish that the production EPS constructors call this helper. In the inspected production paths, EPS is built directly from Screener quarter-table parsing; repository search did not surface a production call site for `selectLatestEpsSource`. Treat these tests as helper-unit coverage, not end-to-end EPS source selection coverage.
- `server/indianFundamentalsXbrl.test.ts` contains three parser fixtures: profit-growth-only, PAT-only quarterly contexts, and alternate Ind AS namespace recognition. They assert EPS remains null when the fixture has no EPS tag.
- `server/fundamentalMetricMerge.test.ts` covers the seven official metric override allowlist and secondary-source blocking; EPS is not among the seven keys under test.

### Missing EPS-specific regression cases in inspected tests

No test was found in the inspected files for:
- four distinct quarter-end dates required before TTM EPS is accepted;
- duplicate quarter dates, duplicate filing revisions, or choosing the latest valid revision;
- exact three-month duration versus YTD/half-year contexts;
- mixed standalone/consolidated basis within a TTM sum;
- missing quarter in the four-quarter set and safe null/incomplete behavior;
- source consistency and official filing provenance for every EPS quarter;
- EPS unit/scale normalization and reported-versus-derived TTM distinction;
- cache REFRESHED versus RETAINED EPS provenance;
- sector-specific EPS/PAT attribution for banks, NBFCs and insurers.

### Severity

- **BLOCKER — helper-only tests can create false confidence:** source-selection helper tests do not prove production data flow uses the helper.
- **BLOCKER — no TTM EPS integrity tests:** the inspected test suite does not protect against duplicate/missing/mixed-basis/YTD quarters being summed as a four-quarter EPS value.
- **WARNING — XBRL tests are metric-availability fixtures, not a quarterly EPS history suite:** they prove selected tags are handled or absent, not multi-filing EPS aggregation.

### Audit conclusion

The current tests cover a few EPS source-helper cases and basic XBRL metric parsing, but they do not validate the production quarterly EPS/TTM pipeline against the exact integrity failures identified in the code audit. This is a test-coverage gap, not a test execution result: tests were inspected, not run. No code, tests, UI, scanner rules, thresholds, PR, merge or Google AI Studio sync changed.


## Quarterly history ↔ selected EPS cross-source consistency audit (2026-12-14)

### Correction to earlier provenance finding

A deeper trace of `fetchTrustedIndianFundamentals` shows that the previous blanket statement that EPS provenance fields are not populated was too broad. In the refresh path, the service selects an EPS snapshot from Screener, BSE Official Filing or NSE XBRL and creates `epsCurrProvenance` / `epsPrevProvenance` with source, period, fetch timestamp and REFRESHED status. The UI verification issue remains: `QuarterlyEpsValuationPanel` still does not require or inspect these fields. The TTM provenance is weaker: it is always labelled `Screener.in` with an empty reporting period, while the TTM values are copied from Screener.

### Cross-source mismatch between profile EPS and quarterly history

- The profile-level `epsCurr` / `epsPrev` values are selected independently by `selectLatestEpsSource` from available Screener, BSE and NSE filing snapshots, using the newest EPS current-period date.
- In contrast, `quarterlyHistory` is retained from the Screener quarterly table. Its EPS column remains the Screener row value and is not replaced with the selected official BSE/NSE EPS.
- Therefore, for the same quarter-end, profile-level current EPS and the EPS shown in the matching `quarterlyHistory` row can legitimately differ by source. The data model does not currently make this distinction obvious to consumers; a UI or downstream calculation can display one EPS while the quarterly row displays another without an explicit reconciliation marker.
- The same source split applies to TTM: `epsTtmCurr` / `epsTtmPrev` are copied from the Screener payload and do not become official XBRL/BSE TTM values. Their provenance period is blank.

### Source-priority conflict

- `selectLatestEpsSource` sorts primarily by the newest current EPS period. For equal periods its priority is explicitly Screener.in first, BSE Official Filing second, NSE XBRL third.
- This conflicts with the agreed official-first preference (BSE first, NSE fallback, Screener secondary) for same-period EPS selection. The existing test explicitly expects Screener to win a same-period tie against BSE.
- The function also accepts a candidate when current EPS and current period are valid, then normalizes invalid previous EPS to null; this is safer than accepting NaN, but it can still select a source whose current quarter is valid while previous-quarter EPS is unavailable. The UI's two-quarter verification then correctly should remain incomplete, but the source selection itself is not a complete two-quarter-pair validation.

### Quarter-history construction and TTM risks

- In `indianFundamentals.ts`, quarterly-history rows and EPS/TTM values originate from the same Screener quarterly table, but `validQCols` are not deduplicated by quarter-end. The last four column entries can therefore include repeated quarter dates if the upstream table contains duplicate/revised period columns.
- In `fundamentalService.ts`, quarterly-history rows and TTM EPS are built from the same parsed Screener quarterly records and basis filter. The date sort retains duplicate dates (stable tie by original row index); the TTM calculation sums the last four non-null EPS entries without distinct quarter-end or spacing validation.
- The `indianFundamentals.ts` quarterly history path includes the last eight valid date columns without a separate standalone/consolidated label check in that block; the source table's selected basis is relied on. In the service path, the latest row's standalone/consolidated label is explicitly used to filter quarterly history and TTM EPS.
- Consequently, row-level EPS and profile EPS may diverge because they are sourced independently; and even the Screener-only TTM may over-count duplicate period entries. Exact-quarter duration/YTD exclusion is also not represented in the Screener column model inspected here.

### Severity

- **BLOCKER — selected EPS and quarterlyHistory EPS can disagree for the same period without reconciliation metadata.**
- **BLOCKER — same-period source tie-breaker contradicts official-first policy:** Screener currently wins over BSE and NSE.
- **BLOCKER — TTM EPS can sum duplicate period entries:** distinct quarter-end validation is absent in both inspected paths.
- **WARNING — TTM provenance is incomplete:** source label is Screener.in but reporting period is empty and no per-quarter provenance is attached.
- **WARNING — earlier audit correction:** EPS current/previous provenance is populated in the refresh constructor; the real gap is that provenance is too shallow and ignored by the UI verification gate, not universally absent.

Read-only audit. No code, UI, tests, scanner rules, thresholds, CI, PR, merge or Google AI Studio sync changed or run. Existing tests were inspected but not executed.


## BSE/NSE EPS revision, basis and Basic-vs-Diluted audit (2026-12-14)

### NSE filing revision ordering

- `XbrlFiling` carries publication date/status, financial period end, filing description, URL and retrieval timestamp. Revision status is inferred from text in `filingDescription`; there is no dedicated normalized revision ID/status or supersedes link in this model.
- `sortNseXbrlFilings` sorts first by effective publication date (falling back to period end), then only reorders explicitly labelled Original/Revision entries inside an identical effective-date + period-end + basis group. For an exact tie, Revision wins.
- Existing tests cover same-date/same-period/same-basis Revision over Original, and that a revision for an older period cannot outrank a newer period. They do not cover differing publication dates where a later-published Original and earlier-published Revision refer to the same quarter, unlabelled amendments, multiple revisions, or revision parsing variants.
- The fetch path chooses one latest filing for the desired basis and parses it. It does not iterate backward to the last valid filing when the newest selected revision fails parsing; the refresh path can retain the previous cached record when all new sources fail, but it does not expose a field-level reason that the newer revision was rejected.

### NSE EPS taxonomy ambiguity

- The EPS regex accepts four tag families in one combined expression: diluted/basic and continuing/continuing-plus-discontinued earnings per share.
- `readTagByCtx` keeps the first matching numeric fact for each context ID (`!out.has(ctx)`). The parser does not maintain separate Basic EPS and Diluted EPS maps, does not declare a deterministic preference, and does not expose which EPS taxonomy tag supplied the value.
- Therefore, if both Basic and Diluted EPS facts exist for the same context, the selected value depends on XML fact order. This is not a reliable accounting selection rule and can silently change with filing serialization order.
- The parser also does not inspect the XBRL unitRef/share unit metadata for EPS in this code path, nor does the returned EPS carry tag name, context ID, unit, decimals, or calculation basis.

### Reporting-basis and context integrity

- Filing basis is inferred from the filing description and/or a `NatureOfReportStandaloneConsolidated` fact. The selected filing basis is checked against the Screener desired basis before its EPS is eligible for profile-level selection.
- However, the XBRL context parser records only context ID, start/end/instant and duration days. It does not parse entity identifier or explicit dimensional members from the context. EPS fact matching is by context ID only.
- Thus the code does not independently prove that the chosen EPS context is the intended entity/dimensional scope within the filing; the filing-level description alone is not a substitute for context-level dimensional validation.
- The quarter selection takes the first suitable 75–105 day context, preferring context ID `OneD` if present. If several valid quarter contexts exist, there is no explicit rule to bind the current-quarter EPS to the filing period end plus the exact required dimensions.

### BSE evidence limitations

- The inspected BSE path reads `TabResults_New` and looks for a row titled exactly `EPS`, using `v1` and `v2`; it records the two displayed period headings and a textual filing reference.
- It does not collect a per-filing official URL, filing ID, publication timestamp, revision status, audit status, or Basic/Diluted tag definition in the returned `BseOfficialData` structure.
- BSE filing evidence is currently considered present if either EPS current/previous is non-null or an EPS current-period date exists. This is narrow EPS evidence, not proof that a full multi-quarter official filing history was collected.
- The inspected BSE path therefore cannot establish revision lineage or independently prove whether its EPS row is basic or diluted.

### Severity

- **BLOCKER — Basic/Diluted EPS selection is XML-order dependent:** no separate maps or deterministic selection policy.
- **BLOCKER — no per-fact EPS taxonomy/unit/context provenance:** a numeric EPS cannot be audited back to its exact XBRL fact and accounting meaning.
- **BLOCKER — XBRL dimensional context is not validated:** entity/dimension scope is not parsed before accepting EPS.
- **WARNING — BSE revision lineage is not auditable:** BSE TabResults EPS response currently yields a period pair and generated reference, not a per-filing revision/provenance record.
- **WARNING — revision tests are narrow:** current tests protect the exact same-date tie case but not the broader revision scenarios above.

Read-only audit. No code, UI, tests, scanner rules, thresholds, CI, PR, merge or Google AI Studio sync changed or run. Tests were inspected, not executed.


## Sales / Net Profit / EPS common-period and common-basis reconciliation audit (2026-12-14)

### No unified filing-level financial fact record

- `QuarterlyFinancialPoint` rows are constructed from Screener quarterly table data and tagged with a profile-level Screener source URL and reporting basis.
- The selected profile EPS is independently chosen from Screener, BSE TabResults or NSE XBRL based on EPS period date and the current source tie-break order. It is not reconciled back to the EPS value in the matching quarterly-history row.
- BSE path supplies EPS only; the inspected response does not provide a corresponding BSE quarterly Sales/Revenue and PAT fact set for the same filing/period.
- NSE XBRL parser computes revenue growth and PAT growth from current-quarter and prior-year-quarter facts in selected contexts, but returns only growth percentages and EPS snapshots. It does not return the underlying Revenue/PAT values, fact tags, context IDs, unit, decimals, or filing-level fact evidence for later cross-metric reconciliation.
- The final profile can therefore combine Screener quarterly Sales/PAT history, independently selected official-or-secondary EPS, and XBRL-derived growth percentages. There is no explicit invariant requiring all these values to share the same quarter end, reporting basis, filing revision, and accounting scope.

### Basis matching is permissive when basis is unknown

- `xbrlBasisMatches` and `bseBasisMatches` accept a source when its basis is UNKNOWN, even when Screener has a known desired basis. This avoids discarding otherwise useful values, but it also allows an unknown-basis EPS/growth value to enter a profile whose displayed `reportingBasis` is known from Screener.
- `primaryBasis` prefers Screener basis before official source basis. The profile-level basis can therefore describe the Screener dataset while some profile metrics originate from an official filing whose basis is UNKNOWN.
- Period selection is performed separately from metric selection: profile `financialPeriodEnd` is the newest eligible period across sources, while EPS carries its own selected period and quarterly history carries its own Screener row periods. No shared reconciliation status flags a mixed-period profile.

### XBRL current-quarter and growth context observations

- Revenue and PAT growth are calculated only when the current quarter context and a prior-year context are both present for the respective fact map. This is better than mixing unrelated contexts for the percentage calculation.
- However, the context parser does not validate XBRL entity identifier or dimensional members, and fact parsing does not preserve unit/decimals/scale metadata. The growth output therefore cannot be independently reconciled against raw filing facts after parsing.
- The XBRL EPS fact may come from a different context-selection route and currently merges Basic/Diluted tags in one map. Thus Revenue growth, PAT growth and EPS can be extracted from different accounting fact definitions even when the period-end matches.

### Severity

- **BLOCKER — no cross-metric reconciliation contract:** Sales, PAT, growth and EPS can originate from different sources/filings without a per-metric period+basis+revision reconciliation result.
- **BLOCKER — UNKNOWN basis accepted as matching:** official EPS/growth can be admitted into a known-basis profile without proof of same basis.
- **BLOCKER — BSE cannot reconcile EPS to Revenue/PAT from the same filing:** current BSE path is an EPS snapshot, not a complete quarterly fact set.
- **WARNING — NSE growth facts lose raw fact provenance:** only derived percentages survive; underlying fact tags, units, context IDs and raw values are not returned.
- **WARNING — profile period is not a common metric period:** profile-level latest period does not guarantee every displayed financial metric refers to that period.

### Audit conclusion

For the required ₹5Cr+ liquidity universe and latest 3–4 quarters, the current pipeline cannot yet certify that each stock's Sales, PAT and EPS are all from the same official filing, exact quarter duration, revision and standalone/consolidated basis. Until that reconciliation is explicit, these fields must not be represented as a single fully verified official quarterly series. Missing or ambiguous fields should remain incomplete/N/A rather than be silently combined.

Read-only audit. No code, UI, scanner rules, thresholds, tests, CI, PR, merge or Google AI Studio sync changed or run. Tests were inspected, not executed.


## ₹5Cr+ universe quarterly coverage and missing-quarter handling audit (2026-12-15)

### Universe collection coverage boundary

- `selectLiquidSwingUniverse` is parameterized by average 20-day turnover, minimum close price, EQ series and exclusions. Defaults observed in this module are ₹3Cr turnover and ₹20 close; this audit did not change the selection threshold or universe rules.
- Screener bulk seeder loops configured screen URLs and pages, but caps its pagination at a configured `maxPages` (default 20, max 40). It also breaks out once collected rows reach 500. This is a bulk-screen seed boundary, not evidence that quarterly filing history has been fetched for all stocks in the ₹5Cr+ liquidity universe.
- Seeder's `targetSymbols` can restrict rows to a supplied set; without that set, the seed route only works over symbols actually returned by the screens/pages.
- Bulk seeder writes/updates the Screener seed store, and attempts cache enrichment only when an existing cache entry does not meet a shallow `hasDeepRecord` check (quarterly history OR annual years present, plus ROE or ROCE non-null). It skips entries meeting that check; this does not test 3–4 distinct verified quarter ends, filing-level official provenance, basis consistency or data freshness.
- The deep-coverage summary's `deepVerifiedCount` increments when `quarterlyHistory.length >= 4` and gate has valid source. It does not check four unique quarter-end dates, completeness of Sales/PAT/EPS, exact duration, per-quarter source, or basis/revision consistency. Thus this is a row-count signal, not certified 4Q coverage.

### Missing and duplicate quarter handling

- Fundamental Vault gate takes `quarterlyHistory.slice(-4)`; `quartersEvaluated` is simply that array length, and profitability counts finite positive `netProfitCr` values.
- If history has at least four rows, the 3-of-4 profitability check can run even if some rows have duplicate quarter ends, mixed provenance/basis, or null values in fields other than PAT. No distinct-period validation was found in this gate.
- If fewer than four rows exist, the 4Q profitability rule is skipped (not explicitly marked as a verified coverage failure by that branch). The quarterly data parsers filter rows based on any one of Sales/Operating Profit/PAT/EPS being non-null; they do not require a complete row or minimum three distinct verified periods.
- This does not prove quarterly fetching is attempted for every eligible symbol; the bulk screen source and 500-row boundary may limit the seed population, and the inspected enrichment is cache-fill-only rather than a coverage-driven refresh loop.

### Severity and conclusion

- **BLOCKER — coverage count is not verified quarter coverage:** `deepVerifiedCount` can count four array entries without four distinct, filing-backed, same-basis quarters.
- **BLOCKER — bulk seed has finite discovery boundary:** default pagination plus 500-row break means it cannot be assumed to represent all ₹5Cr+ liquidity universe members.
- **BLOCKER — cache enrichment skips shallow “deep” records:** existing history may remain incomplete/stale and avoid refetch despite not meeting the user's 3–4 verified-quarter requirement.
- **WARNING — missing quarters are not explicitly labelled as incomplete in the inspected 4Q gate:** rule is skipped when fewer than four rows, while array row count is used elsewhere.
- **WARNING — row-wise PAT check can evaluate incomplete financial rows:** positive PAT can count as a profitable quarter even when Sales/EPS are missing or basis/source not certified.

Audit-only documentation update. No scanner thresholds, stock-selection logic, code, UI, tests, CI, PR, merge or Google AI Studio sync were changed/run. Test files were not executed.


## Quarterly refresh orchestration and cache freshness audit (2026-12-15)

### Refresh paths and scope

- Scanner POST path calls `selectFundamentalRefreshCandidates(..., 4)`: a technical-first queue capped at four candidates, gated by delivery A/B, technical evidence, R:R >= 2, non-veto, capital/quantity, T1/T2 tier and audit eligibility. This is a focused scan refresh, not a quarterly-history sweep across the entire ₹5Cr+ liquid universe.
- For those selected symbols, scanner calls `getVerifiedFundamentals` with `forceRefresh: false` and `allowYahooSupplement: false`. Cache may therefore be returned instead of a new fetch when service freshness conditions are met. This path reports `fromCache` in its refresh result.
- Admin `/api/fundamentals/collect-all` operates on audit targets, scopes selected among MISSING_OR_OLD / NOT_AVAILABLE / LIQUID / ALL, and supports a limit up to 3000; actual target count depends on `getAuditCollectionTargets` and Tier 1–3 eligibility. This is a separate manual/administrative collection path, not automatically proven to sweep every ₹5Cr+ equity.
- `/api/fundamentals/sync-vault` has `runDeepBatch` default false. If enabled, it requests `MISSING_OR_DEEP_PENDING` liquid-vault targets with default deepLimit 25 and a maximum of 250 per call. Therefore quarterly deep collection is opt-in and bounded per request; the endpoint does not establish complete-universe coverage in one pass.
- Startup background collection requests `MISSING_OR_OLD` audit targets with a limit of 40 when no collection job is running. This is throttled/batch-oriented collection and is not a guarantee that every liquidity-universe symbol is refreshed each startup.
- The cache service's TTL short-circuit returns an existing record when it is within cache TTL, has Screener source label, and no unattempted NSE XBRL filing is detected. A TTL-valid record can be reused without retrieving fresh Screener quarterly rows, unless forceRefresh is requested.

### Freshness and completion observability

- The scanner-focused refresh result exposes status, reporting period, fromCache and error per candidate, useful for that small batch.
- Vault sync response reports counts from bulk seed and deep batch, but these counts are request-scoped; no inspected contract establishes a persistent per-symbol 3/4 verified-quarter coverage ledger or a “all ₹5Cr+ stocks completed” terminal state.
- `lastDeepVaultSyncAtUtc` is present in vault metadata schema; in inspected seeder path, metadata update only advances `lastBulkSeedAtUtc` and `lastSeededCount`. This field alone cannot be treated as evidence of a completed deep quarterly refresh.
- Refresh candidate tests cover queue selection and its cap of four, but they do not test live fetch freshness, cache short-circuit behavior, full ₹5Cr+ universe coverage, bounded deep-batch continuation, or a durable per-symbol quarterly completeness report. Tests inspected, not executed.

### Severity

- **BLOCKER — scan refresh is capped at four and is not a universe quarterly refresh.** It only refreshes technically qualified T1/T2 records selected by its queue.
- **BLOCKER — deep vault batch is opt-in and bounded (default 25, max 250).** Without repeated continuation and completeness tracking, this cannot certify all eligible symbols have latest 3–4 verified quarters.
- **BLOCKER — refresh can serve cache instead of retrieving latest filings.** Scanner path explicitly sets `forceRefresh: false`; cache freshness/filing-index conditions decide.
- **WARNING — startup collection is limited to 40 missing/old targets per trigger.** It may make gradual progress but has no inspected explicit all-universe completion proof.
- **WARNING — sync timestamps/counts are not per-stock quarterly coverage evidence.**

Audit-only update. No code, UI, scanner rules/thresholds, tests, CI, PR, merge or Google AI Studio sync changed or run.


## Upstream retry, failure isolation, and partial-cache audit (2026-12-15)

### Retry and timeout behavior

- Screener's direct `rateLimitedScreenerFetch` uses an 8-second default timeout and one retry by default for thrown/network failures and HTTP 5xx (linear waits 350ms / 400ms per retry path). HTTP 403/429 is not retried immediately: it sets a cooldown based on Retry-After (bounded 15–120 seconds; default 45 seconds) and returns null.
- The `IndianStockDataService` Screener client is configured with timeout 20 seconds and maxRetries 2. Its service-level fundamentals path additionally tries the standalone Screener view if the consolidated view is absent/empty.
- In `getVerifiedFundamentals`, Screener fundamentals and NSE/BSE live quote run concurrently. Quote failure is warning-only; price may use Screener price. This quote success is not a proof of filing data freshness.
- NSE XBRL parse/fetch and BSE official data probes in `fetchTrustedIndianFundamentals` are wrapped with catch-to-null; no independent explicit retry was observed in the inspected function. If Screener fails, the function still attempts the XBRL/BSE alternatives.
- Batch collection uses per-symbol `Promise.allSettled` in chunks of two. One symbol rejection increments failure and records lastError; other symbol results in the chunk and later chunks continue. The regular batch API also processes chunks sequentially and records each symbol failed/succeeded rather than aborting on one payload-null result.

### Partial data and cache fallback

- A Screener response is accepted as meaningful when at least one of P/E, ROE, ROCE, quarterly rows, or balance-sheet rows is present. It does not require complete core metrics or 3–4 quarterly rows at this acceptance boundary. Therefore partial table results can be returned as successful payloads; downstream verification may mark them PARTIAL/SECONDARY_ONLY/BLOCKED, but the cache entry itself is saved.
- When Screener fails, official XBRL/BSE may still yield a payload. When all three sources fail, `fetchTrustedIndianFundamentals` returns the existing record if available (and can record attempted XBRL filing URL); otherwise it throws.
- Fundamental service has stale-while-error fallback: if live payload is null after upstream failure and a cached record exists, it returns the stale payload, flags `staleFallback: true`, and warns. A negative failure cooldown (10 minutes) can also short-circuit calls and return cached data if present.
- `saveSymbolFundamentalsToCache` catches failure and returns the prior saved override record with an error. `ensureLiveFundamentalsForSymbol` likewise returns cached record on fetch failure, but silently (no error field in its return type).
- Override persistence merges new non-null metrics with previous values; null/missing values may retain older values. Quarterly history is replaced only when incoming history is non-empty, otherwise prior history is retained. This helps avoid destructive loss during transient failures, but the displayed aggregate record can combine fresh and old field values; per-field freshness is not comprehensively surfaced.
- The primary Indian fundamentals cache entry, by contrast, is stored as the new payload record rather than field-by-field merged. Thus the service cache and overrides can represent different fallback/retention semantics.
- Partial-source warnings exist in the service result, but saved payload/override schema does not consistently persist source-specific failure state, per-field fetched-at timestamps, or a durable partial/incomplete reason. An empty/unavailable source and “not applicable/no fact” can become null without a durable distinction in the saved metric.

### Severity

- **BLOCKER — cached override may combine data vintages:** null/missing fields and empty quarterly history retain old values while record-level fetched timestamp/source can advance with the new record. Without field-level provenance/freshness, consumers may treat retained values as newly refreshed.
- **BLOCKER — successful partial scrape is cacheable:** meaningful-data acceptance does not require complete quarter rows or verified 3–4 quarter coverage; saved cache freshness can consequently mask incomplete quarterly fundamentals.
- **WARNING — 403/429 cooldown skips immediate retry:** deliberate rate-limit protection; users should not interpret this as a successful refreshed filing.
- **WARNING — alternative-source failure reason not durably captured:** XBRL/BSE catches collapse failures to null; persisted status cannot reliably distinguish no filing, fetch blocked, parse failure, or source outage.
- **POSITIVE — per-symbol batch isolation:** `allSettled` and result arrays allow collection to continue after an individual symbol failure; stale fallback preserves usable older cache during transient upstream errors.

Audit-only documentation update. No application code, UI, scanner thresholds/selection logic, tests, CI, PR, merge or Google AI Studio sync changed or run.


## Cache-retention and collection checkpoint behavior (continued audit, 2026-12-15)

### Confirmed implementation details

- `saveSymbolFundamentalsToCache` fetches a new verified record and upserts it. If fetch throws, it returns the existing override record (if any) plus an error string; it does not report the old record as newly refreshed.
- `ensureLiveFundamentalsForSymbol` returns an existing record early when trusted-source labels and selected EPS fields are present. This “complete enough” shortcut does not itself establish quarterly-history coverage. If the fetch attempt fails, it returns cached record or null without exposing the caught error to its caller.
- `refreshFundamentalsBatch` calls the verified batch with forceRefresh true, concurrency 2 and 350ms batch delay; records are persisted for successful payloads, and failures are returned per symbol.
- Full collection processes two symbols at a time with `Promise.allSettled`; one symbol rejection does not abort its partner. Successful records are buffered and persisted at a threshold of 10 records, plus a final flush; checkpoint reload is called after each flush and at the end.
- **Checkpoint persistence risk:** the outer full-collection try/catch surrounds chunk processing and writes. If an upsert/flush or checkpoint callback throws, the outer loop exits and remaining symbols are not processed; status records a lastError and finally marks the job finished. There is no resume cursor/remaining-symbol checkpoint shown in this routine.
- Collection status tracks aggregate processed/succeeded/failed and source-hit counts, but does not distinguish “fresh complete quarterly filing payload” from a fulfilled record that may contain secondary/stale/retained metrics. The aggregate succeeded count is therefore not equivalent to audited quarter completeness.
- Ineligible symbols are filtered from full collection's target list before status total is set, so the displayed total represents eligible selected targets rather than the entire originally supplied universe.

### Audit severity

- **BLOCKER — success counters are not equivalent to verified quarterly coverage:** fulfilled records and source-hit counters can count payloads without proving 3–4 unique verified quarters.
- **WARNING — silent stale return in ensure path:** cached data can be returned after failed fetch without a caller-visible failure reason.
- **WARNING — collection flush/callback error can terminate remaining batch:** symbol-level allSettled isolation does not cover errors in persistence/checkpoint stage; no resume cursor was found in this routine.
- **POSITIVE — chunked save checkpoints:** successful records are periodically persisted, limiting loss of all progress if the collection is interrupted after earlier checkpoints.

This remains a source-code audit note only. Test files for these exact error/fallback scenarios were not confirmed in the inspected excerpts; no tests were run. No app code, UI, selection logic, CI, PR, merge or Google AI Studio sync changed or run.


## Fundamental override cache overwrite and backup integrity audit (continued, 2026-12-15)

### Persistence safeguards verified

- Fundamental overrides are stored at `data/research/live_fundamental_overrides.json`. The save path uses `atomicWriteJsonSync(..., preserveBackup: true)`; the persistence helper writes a same-directory uniquely named temporary file, fsyncs the file, then atomically renames it over the target. Directory fsync is attempted but explicitly best-effort on unsupported filesystems.
- Before replacing the primary JSON, `atomicWriteFileSync` copies the current primary to `.bak` atomically only if the existing primary passes JSON/content validation. This prevents an invalid primary from replacing an existing backup. The backup is one prior generation and is overwritten on each successful save; no multi-generation history is provided by this helper.
- `readJsonSafe` parses and validates the primary, then tries the `.bak` if the primary is invalid. For the override store, the validator checks only that the top-level JSON value is a non-array object; it does not validate each symbol record's field schema, symbol-key consistency, numeric ranges, or quarterly history shape.
- `upsertAndSaveFundamentalOverrides` wraps read-modify-write in `withFileLock`, normalizes symbols to uppercase, merges records, and writes atomically. If primary is corrupt and no valid backup exists, this write path uses `throwOnCorruptWithoutBackup: true`, so it refuses to silently replace the store with an empty object.
- The lock implementation is an in-memory Promise queue keyed by canonical path. It serializes writers within this Node process, but the code does not establish a cross-process/file-system lock if multiple app processes or independent runtimes write the same data path.
- The load helper itself uses `readJsonSafe(..., fallback: {}, validate: isPlainRecord)` without the strict corruption option. If both primary and backup are corrupt/unreadable, a plain load can fall back to an empty object; the upsert route is stricter and throws. This difference may affect readers versus writers during recovery.
- The inspected repository search did not surface a dedicated fundamental-override backup/restore or import/export endpoint. This is a bounded search observation, not proof that no backup/export functionality exists elsewhere in the whole app.

### Integrity and overwrite risks

- **WARNING — schema-level validation is shallow:** a syntactically valid JSON object containing malformed individual records may pass the top-level validator and be consumed by readers.
- **WARNING — backup is single-generation:** repeated successful saves replace the prior `.bak`; it is a crash/corruption recovery copy, not a historical restore catalog.
- **WARNING — process-local lock only:** concurrent writers from separate Node processes are not proven serialized by this helper.
- **WARNING — reader fallback can conceal dual corruption:** the normal load path can return an empty map when neither primary nor backup validates, while the strict upsert path fails closed. Reader-facing recovery status/alert is not surfaced by this function.
- **BLOCKER for trustworthy data freshness — merge retains prior non-null fields/history:** as already documented in the upstream partial-cache audit, the merge behavior can retain older values when the latest payload is null/missing or quarterly history is empty. Atomic writes protect file integrity, but do not guarantee that a merged record is a single coherent filing vintage or that retained fields are labelled with their own provenance.
- **NOT VERIFIED — user-accessible restore workflow:** no tested operator-facing way to select a backup, inspect its age/content, restore it, or validate restored quarter coverage was identified in the examined paths.

### Validation status

Source inspection only. No deliberate corruption/recovery test, concurrent multi-process test, backup restore test, app code change, test execution, CI, PR, merge, or Google AI Studio sync was performed. This audit records existing behavior and gaps; scanner selection rules and thresholds remain untouched.


## Fundamental cache corruption and restore test-coverage audit (continued, 2026-12-15)

### Test inventory inspected

- The recursive repository tree contains `server/fundamentalVault.test.ts`, `server/fundamentalXbrlCache.test.ts`, and `server/indianFundamentalsXbrl.test.ts`; no `filePersistence.test.ts` or dedicated live-override restore test file was present in the inspected tree.
- `server/fundamentalVault.test.ts` exercises normal cache seeding/preservation and fundamental override upserts (including official result-date upgrade behavior). The inspected test file does not contain assertions for corrupt primary JSON, valid/invalid `.bak` fallback, both files corrupt, malformed per-symbol records, failed backup copy, interrupted temp writes, or cross-process writer races.
- The package test script includes `server/*.test.ts`, `server/services/*.test.ts`, `src/utils/*.test.ts`, and `tests/*.test.ts`. The tree inventory found no test specifically targeting `filePersistence.ts` recovery semantics. This is a repository-tree/test-inventory observation, not a claim that every possible test mechanism is absent.

### Recovery behavior implications

- Because `loadLiveFundamentalOverrides` opts into a top-level object validator only and does not request `throwOnCorruptWithoutBackup`, callers cannot distinguish “store absent/empty” from “primary and backup both unreadable” from this function's return value alone.
- `upsertAndSaveFundamentalOverrides` is stricter during read-modify-write: it requests `throwOnCorruptWithoutBackup: true`, so a non-empty corrupt primary without a valid backup stops the write instead of overwriting with an empty map.
- A valid backup can be read as fallback, but the inspected helper does not itself repair/rewrite the primary from that backup. Subsequent writes may create a new backup from the still-corrupt primary only if validation passes; invalid primary is deliberately not copied. Thus automatic read fallback is not the same as a completed restore operation.
- A syntactically valid object with invalid record values can pass the current shallow validator and therefore is not necessarily caught by JSON parse/backup recovery.

### Severity and verification status

- **WARNING — no focused persistence recovery regression suite found:** critical primary/backup corruption paths are not directly covered by a dedicated test file in the inspected tree.
- **WARNING — recovery state is not observable to ordinary readers:** the load helper returns a map/fallback without exposing whether the primary or backup supplied it, or whether both failed.
- **WARNING — fallback read does not constitute primary restoration:** the inspected helper returns backup content but does not repair the primary file or report a restore event.
- **WARNING — malformed records can survive parse validation:** top-level object validation is insufficient to guarantee usable symbol records or valid quarter arrays.
- **NOT RUN:** no tests were executed in this audit step; no runtime fault injection or filesystem corruption was performed.

Audit-only documentation update. No application code, UI, scanner thresholds/selection logic, tests, CI, PR, merge, or Google AI Studio sync changed or run.

## Fundamental cache backup payload and GitHub restore-path audit (continued, 2026-12-15)

### Correction to prior test-coverage note

- A repository-wide tree inspection identified `server/dataStoragePersistence.test.ts`, which directly tests `filePersistence.ts` atomic writes, JSON backup recovery, corrupt-write refusal, no-backup refusal, temp-file cleanup, in-process concurrent locking, schema-invalid recovery using a custom validator, and canonical-path locking through a symlink.
- Therefore the earlier statement that no focused persistence recovery regression suite was found was too broad. The test suite does cover generic persistence helper recovery paths. It does not, in the inspected tests, instantiate the actual live fundamental override store with a malformed per-symbol record or assert restoration/quarter-history integrity for a specific stock.
- The same test file checks actual trading-session cache depth and historical T1/T2 snapshot retention, but those assertions do not validate fundamental quarterly-history backup/restore.

### What the scheduled vault sync persists

- `.github/workflows/fundamentals-vault-sync.yml` runs the vault sync script and then stages the repository's `data/research/` path for commit/push to `main` when there are changes. The workflow therefore persists the tracked research cache files under that directory, not a separately generated, versioned restore bundle with a manifest.
- The tracked research files visible in the branch tree include `indian_fundamentals_cache.json` and its `.bak`, `live_fundamental_overrides.json` and its `.bak`, and `vault_sync_meta.json` and its `.bak`, plus other research data. The sync script itself refreshes the liquid universe, Screener seed, result calendar, and a bounded deep batch (default 40 unless flags override); it does not construct an explicit all-symbol, 4-quarter verified backup package.
- Git history can provide repository revisions for tracked research files, but the workflow does not create a per-symbol quarterly coverage manifest, export timestamp/row-count checksum report, or restore-validation result. A successful git push is therefore evidence that tracked files were committed, not proof that every ₹5Cr+ universe stock has 3–4 valid quarters.
- The sync workflow stages `data/research/`; the inspected configuration does not stage every possible input or external runtime file. Any fundamental cache outside that tracked path is not proven included by this workflow.

### Restore and coverage conclusions

- Generic `.bak` fallback tests are present and meaningful, correcting the prior audit's test inventory conclusion.
- No dedicated test was found that restores the actual `live_fundamental_overrides.json` or `indian_fundamentals_cache.json` from their repository backups and then validates per-symbol unique quarter dates, exact durations, standalone/consolidated basis, source filing references, and 3–4 quarter completeness.
- No dedicated backup manifest/checksum or post-restore fundamental coverage audit was identified in the inspected workflow/script.
- **WARNING — backup payload lacks a demonstrated coverage manifest:** versioned cache files may be present in Git, but completeness by symbol and quarter cannot be inferred from file existence or a successful push.
- **WARNING — restore validation is generic, not financial-domain aware:** the persistence tests validate generic JSON/schema examples; they do not prove that restored fundamental records are semantically complete or consistent across metrics.
- **BLOCKER for claimed full-universe coverage:** the scheduled sync's bounded deep batch and summary counts do not establish verified 3–4 quarter coverage for every stock in the target liquidity universe.

### Validation status

Source and test inspection only. No test execution, GitHub workflow run, restore of live cache files, application code/UI change, selection-rule change, PR, merge, or Google AI Studio sync was performed.

Audit-only documentation update. Scanner thresholds and selection logic remain untouched.

## Fundamental Vault per-symbol quarterly coverage and missing-quarter reporting audit (2026-12-15)

### Coverage calculation actually used

- `evaluateStrongFundamentalGate()` takes `input.quarterlyHistory.slice(-4)`. `quartersEvaluated` is the resulting array length, not a count of distinct quarter-end dates. It does not validate unique periods, exact three-month duration, matching reporting basis, filing references, source quality per quarter, revision selection, or completeness of Sales / Operating Profit / OPM / PAT / EPS before using the rows.
- Both financial and non-financial gate branches apply their “4Q consistent profitability” check only when this array length is at least four. The check counts rows with finite positive `netProfitCr`; four duplicate dates or mixed-basis rows can therefore satisfy the row-count precondition. Fewer than four rows do not create a missing-quarter rule in this gate; the profitability check is simply skipped.
- In the Vault report builder, `hasDeep4Q` is only `quarterlyHistory.length >= 4`. `deepVerifiedCount` increments when the profile has a broadly trusted source label and that length condition. It does not require official filing evidence for each quarter, distinct quarter dates, or complete quarter metrics.
- `missingVerifiedCount` increments only when `gate.hasValidSource` is false. A symbol with a trusted source label but zero, one, two, or three quarterly rows is not included in this “missing verified” counter. Consequently `deepVerifiedCount + missingVerifiedCount` does not reconcile to the liquid universe, and the remainder is not explicitly named as partial-quarter coverage.
- The returned `FundamentalVaultEntry` exposes only the boolean `hasDeep4Q`, not actual quarter count, quarter-end dates, missing periods, source/basis per quarter, or a reason for an incomplete history. `FundamentalVaultSummary` has aggregate counters but no coverage buckets for 0/1/2/3/4 unique verified quarters and no per-symbol missing-quarter list.

### UI/report visibility

- The inspected `FundamentalAuditTable.tsx` is a separate metric-evidence/freshness audit view. Its CSV columns include reporting basis, filing counts, latest filing date, freshness, data availability and metric audit status, but no quarterly-history count, distinct quarter dates, or missing-quarter fields.
- The Vault summary contract and row type likewise provide no fields from which a UI can reliably render exact missing quarters. A generic “4Q” boolean cannot tell the operator whether the missing quarter is the oldest/newest quarter, whether dates are duplicated, or whether all rows use one reporting basis.
- The current report can therefore display a symbol as having “deep 4Q” from array length alone while the report cannot explain which four quarters were checked. It also cannot reliably distinguish “no filing found” from “source trusted but quarterly series incomplete” at the per-symbol summary level.

### Test coverage inspected

- `fundamentalVault.test.ts` has a synthetic four-row quarterly history used to exercise the profitability gate and a one-row history in a separate seeded-cache scenario. The inspected tests do not assert that duplicate quarter dates are rejected, that mixed standalone/consolidated histories are rejected, that missing exact quarter ends are enumerated, or that trusted-source records with fewer than four rows appear in a partial/missing coverage bucket.
- `fundamentalRefreshCandidates.ts` selects a small technical-first refresh queue (default four candidates) before official fundamentals are complete. That queue is not an all-liquid-universe quarterly coverage collector and does not supply missing-quarter reporting; final allocation gates remain separate and were not changed.

### Severity

- **BLOCKER — false 4Q coverage can be counted:** row-array length is treated as four-quarter coverage without distinct period or per-quarter filing validation.
- **BLOCKER — trusted-but-incomplete symbols disappear from the missing counter:** the aggregate missing count is based on source-label trust, not quarterly completeness.
- **BLOCKER — no exact missing-quarter report:** neither the Vault row contract nor the summary contract exposes the dates and provenance needed to identify which quarters are missing or invalid.
- **WARNING — profitability check silently skips under-four-row histories:** no explicit missing-quarter status is added by this gate when fewer than four rows exist.
- **WARNING — current tests do not protect these coverage semantics:** duplicate-date, mixed-basis, missing-quarter and trusted-source/incomplete-history cases were not found in the inspected Vault tests.

### Recommended audit disposition (no implementation in this phase)

Before any “3–4 quarters covered” claim is trusted, the eventual implementation should calculate coverage from distinct quarter-end dates after choosing one consistent reporting basis and the correct latest filing/revision for each exact quarter. Each quarter should retain its own source filing reference, publication/revision metadata, duration and metric completeness status. The report should expose per-symbol valid-quarter count plus exact missing/invalid quarter dates, and aggregate 0/1/2/3/4+ buckets whose totals reconcile to the selected universe. Do not treat this recommendation as a code change or permission to alter scanner selection logic.

Source inspection only. No tests were run. No application code, UI, scanner rules, thresholds, CI, PR, merge, or Google AI Studio sync changed.


## Fundamental Audit API/UI mapping audit (2026-12-15)

### API row contract and mapping

- `FundamentalAuditEntry` contains a single `reportingBasis`, one `financialPeriodEnd`, one `nseXbrlCount`, one latest filing date, source tier, aggregate freshness and seven-metric audit status. It has no quarterly-history array, distinct-quarter count, per-quarter basis, per-quarter filing ID/URL, or missing-quarter details.
- `NsePipeline.buildAuditEntryForRow()` sets `nseXbrlCount` to the number of cached XBRL filing-index rows for that symbol. This is filing count, not verified quarterly statement count. Multiple filings for the same period (original + revision, or different filing categories/bases) can increase it without adding a distinct quarter.
- `financialPeriodEnd` is selected as the later of `epsCurrPeriod` and `financialPeriodEnd`; this is a single latest date and does not summarize the historical quarter series.
- `verifiedAgeDays` is based on the scanner row's last-updated timestamp, while `periodAgeDays` is based on that one selected statement period. The UI freshness selector therefore classifies cache/update age or latest-period age, not whether three or four quarters are present.
- `queryFundamentalAudit()` operates over tiered swing stocks (`isTieredSwingStock`) rather than the complete ₹5Cr+ liquid universe. The response counts freshness buckets and BSE mapping, not quarterly coverage buckets. Thus the endpoint cannot certify the broader requested liquid universe's quarterly completeness.

### UI interpretation

- The NSE column renders `nseXbrlCount` with the literal suffix “XBRL”. This is a filing-index row count, not a count of distinct verified quarterly results. The label can be read as evidence of quarterly depth even though it is not.
- The BSE column can display “BSE Filing Verified”; that flag is filing-evidence presence, not proof that BSE quarterly values have been parsed and reconciled for four quarters.
- The timestamp column displays only “Latest Stmt <date>” and generic `coverage`. No exact quarter list, count of unique quarter ends, missing periods, source basis per period, or quarter-level validation reason is shown.
- CSV export mirrors this limitation: it exports XBRL filing count, latest filing date, latest statement period, global reporting basis and generic data availability, but not quarter-level history. Export therefore cannot independently audit 3–4 quarter completeness.
- The “Verify” action calls the existing save-to-cache endpoint for one symbol; the returned notice is based on filing-count/latest-date/BSE/source fields. It does not report whether 3–4 unique quarters are present.

### Related ingestion mapping

- `fundamentalService.ts` constructs `quarterlyHistory` from Screener's dated quarterly rows, filtered to match the latest quarter's standalone/consolidated label and then truncated to the last eight rows. It maps available Sales, Operating Profit, OPM, Net Profit and EPS, but filters out rows where all four primary numeric fields are null. The history entries carry source label and basis, but the Audit API does not surface these rows.
- Consequently, the displayed `reportingBasis` is profile-level, while the quarterly series is independently filtered at ingestion time. The Audit UI cannot reveal if a cached series contains too few dates or whether its actual per-quarter basis/source agrees with the profile-level label.

### Severity

- **BLOCKER — XBRL count is not quarter count:** filing rows are presented as an XBRL count without distinct-period/revision normalization.
- **BLOCKER — API/UI cannot verify 3–4 quarter depth:** quarter-level history and missing-quarter data are absent from the audit contract, table and CSV.
- **BLOCKER — freshness can be mistaken for coverage:** update age and latest statement age are shown, but neither proves multi-quarter completeness.
- **WARNING — “BSE Filing Verified” is easy to over-interpret:** the boolean signals filing evidence presence, not successful quarterly data extraction/reconciliation.
- **WARNING — audit universe scope differs from liquidity universe:** this endpoint is tiered-swing-stock scoped, so it cannot be used as proof that all ₹5Cr+ stocks have complete fundamentals.

### Recommended disposition (audit only)

Keep the current Audit UI's filing/freshness fields clearly distinct from quarterly coverage. When implementation is authorized, expose a separate quarterly-coverage contract derived from validated unique quarter ends and per-quarter provenance, including valid count, exact dates, missing/invalid dates and consistent basis. Rename the XBRL count label to “Filing index rows” or otherwise explicitly state that it is not quarter count. Coverage summary should be computed for the full configured ₹5Cr+ liquid universe, not inferred from the tiered swing audit list. No code/UI or stock-selection changes were made in this audit.

Source inspection only. No tests were run. No application code, UI, scanner rules, thresholds, CI, PR, merge, or Google AI Studio sync changed.


## Quarterly History ingestion, period normalization and merge audit (2026-12-15)

### Screener quarter-header normalization

- `periodHeaderToIso()` in `server/indianFundamentals.ts` converts a month/year header to that month's final calendar day. It accepts a broad month set, not only fiscal-quarter ends, and does not return a period type or duration.
- Its documented accepted pattern includes annotated headers such as `Mar 2009 18m`; the parser strips/ignores the duration annotation and returns `2009-03-31`. Therefore a multi-period/18-month column can enter the quarterly-history path as if it were a quarter. Similar accepted month/year labels are not checked for exact three-month duration.
- The parser also accepts any calendar month. It does not validate that the header represents a recognized quarter end, nor distinguish a true quarter from a half-year, nine-month, annual or other cumulative statement period where the header happens to be month/year.
- The parser does not normalize duplicate headers to a single unique quarter. In the quarterly parser, each valid header column is retained independently; sorting by ISO date does not deduplicate repeated period ends.

### Quarterly table extraction and basis assignment

- `fetchScreenerFullData()` prefers the consolidated URL and falls back to standalone when it cannot find usable P&L/quarter data. This chooses a page-level basis, not a validated basis for every individual quarter column.
- The quarter parser builds `validQCols` from every header for which `periodHeaderToIso()` returns a date, then takes the last eight columns before mapping. It does not filter each header by its own `(S)` / `(C)` marker or verify exact quarter duration.
- The resulting quarterly rows are assigned one profile-level `reportingBasis`. That value is inferred from the resolved page URL plus whether any standalone-tagged header exists in the quarterly/P&L tables. A table containing mixed per-column basis annotations can therefore be represented under one global basis while its columns are not individually filtered to that basis.
- Rows are dropped only when Sales, Operating Profit, Net Profit and EPS are all null. OPM alone does not preserve a row. This means the output is a partial-metric series, not proof that each quarter contains all required financial metrics.
- Quarter-level source is set to the generic `Screener.in (Secondary)` label and basis is copied from the profile. The row contract does not retain the original header, source URL, retrieval time, filing identifier, publication date, revision, audit status, units/scale or duration as structured per-quarter provenance (the display label is retained, but is not a filing reference).

### Fundamental-service mapping

- `mapScreenerToIndianPayload()` maps records with a parseable date, excludes labels matching TTM/12M/9M/6M/3M/FY prefixes, sorts by date and original input index, then filters to the latest record's standalone/consolidated marker before taking up to eight rows.
- This is a useful basis-marker filter for that mapper, but it does not validate unique quarter ends or exact three-month duration. A label such as `Mar 2009 18m` is not caught by the aggregate-prefix exclusion and can still be treated as a dated quarterly record.
- Same-date duplicate records remain in the sorted array. They can occupy multiple of the last-eight slots and can contribute multiple times to the last-four EPS sum. The 60–125 day prior-quarter lookup reduces some bad matches but does not establish a complete, unique four-quarter sequence.
- The quarterly history mapping drops rows only when Sales, Operating Profit, Net Profit and EPS are all null; it retains rows with any one of these values. OPM can be derived from Operating Profit / Sales, but missing metrics are not explicitly marked as incomplete.
- `findYoYPrevQuarter()` and prior-quarter matching compare dates within day windows; neither checks a canonical quarter sequence or a filing's actual duration.

### Merge and persistence behavior

- In `server/services/fundamentalService.ts`, when a fresh payload has no quarterly history, the existing history is retained only when the profile-level basis is compatible. When fresh history exists, it replaces the prior array; it is not merged by quarter end, revision or source quality. A shorter fresh series can therefore discard older valid quarters, while an empty/failed extraction can preserve an older series without a per-quarter stale marker.
- In `server/nsePipeline.ts`, the in-memory/cache merge likewise chooses a non-empty incoming `quarterlyHistory` array wholesale, otherwise it keeps the prior array. This is array replacement/fallback, not quarter-keyed reconciliation. The profile-level basis compatibility check can also accept UNKNOWN basis, as recorded in the earlier audit.
- Consequently, a payload timestamp or profile refresh can coexist with retained older quarterly rows, and the model cannot tell the UI which individual rows were refreshed versus carried forward. A non-empty but incomplete new series may replace a more complete old series.

### Tests inspected

- `server/fundamentalProvenance.test.ts` exercises `mapScreenerToIndianPayload()` with synthetic Screener fixtures and checks source/basis/period evidence for selected metrics. The inspected tests do not cover `periodHeaderToIso()` rejecting 18-month, 9M, 6M, arbitrary-month or malformed quarter labels; duplicate quarter-end headers; mixed per-column S/C basis; or incomplete quarter metric rows.
- The inspected test inventory did not identify a dedicated `indianFundamentals.test.ts` or `fundamentalService.test.ts` file. The provenance test does not assert the complete eight-row quarterly-history output under duplicate, mixed-basis or multi-duration fixtures.
- No test was run during this source-inspection audit.

### Severity

- **BLOCKER — period type/duration is not validated:** a month/year header with an 18-month annotation can be normalized to a month-end date and admitted as a quarterly row.
- **BLOCKER — duplicate period ends can inflate depth and EPS sums:** the ingestion path does not deduplicate by quarter-end before slicing or TTM EPS aggregation.
- **BLOCKER — per-column reporting basis is not enforced in the Indian fundamentals parser:** page-level/global basis assignment can mislabel or combine mixed S/C columns.
- **WARNING — metric completeness is not represented:** rows with only one primary metric survive, and OPM-only rows are discarded; neither outcome exposes an explicit per-quarter completeness status.
- **WARNING — source refresh is not quarter-keyed:** fresh non-empty history replaces the old array; empty history preserves old rows. There is no per-quarter revision selection or refreshed/stale provenance.
- **WARNING — tests do not protect the critical edge cases:** period duration, duplicates, mixed basis and exact-quarter completeness are not covered by the inspected tests.

### Recommended disposition (audit only)

When implementation is authorized, normalize each source header into a typed period record (quarter-end, exact duration, fiscal-quarter identity, standalone/consolidated basis, original label). Admit only exact three-month quarters into quarterly coverage; explicitly reject or separately classify 6M/9M/12M/18M and unknown-duration records. Deduplicate by fiscal period and basis after selecting the latest valid filing/revision. Merge histories by canonical quarter key with per-quarter source, filing reference, publication/retrieval dates and completeness status. Keep missing metrics explicit and do not count a row as a verified quarter solely because one numeric field exists. Add regression fixtures for duplicate dates, mixed basis, 18M/9M/6M labels, gaps, partial metrics and shorter/empty refresh behavior.

Source inspection only. No tests were run. No application code, UI, scanner rules, thresholds, CI, PR, merge, or Google AI Studio sync changed.


## Regression-test coverage and NSE XBRL period mapping follow-up (2026-12-15)

### Test coverage actually present

- `server/fundamentalProvenance.test.ts` includes synthetic Screener mapping and source/basis/period assertions, EPS source selection tests, and override-dataset integrity checks. The EPS source tests cover newest-period selection, same-source current/prior EPS pairing, invalid ISO dates and non-finite EPS.
- The inspected test file does not include regression fixtures for the quarter-header parser's annotated 18M/9M/6M/TTM cases, duplicate period ends, mixed standalone/consolidated columns, incomplete quarterly rows, or history replacement/fallback behavior.
- The repository paths `server/indianFundamentals.test.ts` and `server/services/fundamentalService.test.ts` were not found on the audited branch. The existing provenance tests therefore do not demonstrate those parser and merge edge cases are protected.
- No tests were executed in this source-only pass; findings describe inspected test source, not a test-run result.

### NSE XBRL period handling

- The NSE XBRL parser in `server/indianFundamentals.ts` extracts XBRL contexts with startDate/endDate/instant and computes inclusive duration days.
- It selects contexts with start and end dates and duration 75–105 days, and requires Revenue, PAT or EPS facts for the context. This is a meaningful single-quarter duration filter and is stricter than the Screener month-header parser.
- However, it only parses the filing passed to the function and returns a single current-quarter EPS plus a prior-quarter EPS where available; it does not build or persist a verified multi-quarter XBRL history. The presence of multiple contexts inside one filing is not evidence of a durable 3–4 quarter filing series.
- The quarter context selection prefers context ID `OneD` if present, otherwise the first sorted qualifying context. The inspected logic does not validate the context's entity identifier or dimensional members before choosing it. It also does not retain a per-quarter context/fact provenance object in the returned quarterly history contract.
- The EPS fact regex combines Basic and Diluted concepts, and continuing-only with continuing-and-discontinued concepts into one map. `readTagByCtx()` keeps only the first matching value for a context. If a filing contains multiple EPS concepts for the same context, the selected EPS depends on XML fact order rather than an explicit Basic/Diluted and continuing/discontinued policy.
- The parser reads only the prefixed `xbrli:context`, `xbrli:startDate`, `xbrli:endDate` and listed taxonomy prefixes. Namespace-prefix variations or facts outside those exact patterns may not be recognized; no corresponding parser regression fixtures were found in the inspected test file.
- The NSE XBRL path's quarter-duration filter does not resolve the separate issue in the Screener path: Screener month/year labels still do not carry reliable start dates or exact duration into the quarter history contract.

### BSE/NSE evidence boundary

- In the inspected quarter-history model, official NSE XBRL is used as a single-filing metric probe / evidence source, not as an aggregated quarter-by-quarter history collector.
- The BSE integration reviewed in the earlier audit likewise verifies/probes filing evidence and EPS/metric overrides; no evidence was found in the inspected mapping path of a BSE multi-quarter history collector that returns four independently period-validated quarterly rows with filing references.
- Therefore neither the NSE filing-index row count nor a single BSE/NSE filing verification should be interpreted as verified 3–4 quarter history coverage.

### Additional severity

- **BLOCKER — NSE XBRL EPS concept ambiguity:** Basic/Diluted and continuing/discontinued EPS facts share one map; first XML fact wins for a context.
- **BLOCKER — NSE XBRL is not a 3–4 quarter history source in the inspected path:** one filing probe and one current/prior EPS result do not establish a multi-quarter evidence set.
- **WARNING — XBRL context identity is under-validated:** the parser selects by date/duration and fact presence without checking entity/dimensional context in the inspected code.
- **WARNING — parser regressions are not covered by the inspected tests:** no tests found for XBRL context duration, multiple EPS concepts, namespace variation, or cross-filing quarter history.
- **QUALIFICATION — NSE duration filtering does exist:** do not characterize all official XBRL period handling as absent. The 75–105 day context filter is present; the gap is concept/context correctness and multi-quarter history/provenance.

### Recommended disposition (audit only)

When implementation is authorized, add parser-level fixtures for XBRL contexts (exact quarter, half-year, annual, duplicate contexts, entity/dimension mismatch, multiple EPS concepts, namespace-prefix variants). Keep Basic vs Diluted and continuing vs discontinued facts distinct; choose a documented concept policy and reject ambiguous context matches. Treat NSE/BSE filing probes as per-filing evidence until a multi-quarter collector can prove unique period ends, exact duration, same basis, revision selection and per-quarter filing provenance. Add Screener header tests and merge tests described in the preceding section.

Source inspection only. No tests were run. No application code, UI, scanner rules, thresholds, CI, PR, merge, or Google AI Studio sync changed.



## BSE/NSE official filing retrieval and source-priority audit (2026-12-15)

### BSE endpoint capability and evidence boundary

- `fetchBseOfficialData()` resolves a BSE scrip code, then requests three endpoints in parallel: `TabResults_New`, `StockTrading`, and `Corpforthresults`.
- The inspected `TabResults_New` mapping reads result type / reporting nature, two short period labels (`col2`, `col3`) and the EPS row (`v1`, `v2`) from `resultinCr`. It does not map Sales, operating profit, PAT, balance-sheet lines or a quarterly statement table into `quarterlyHistory`.
- `StockTrading` is used for full and free-float market capitalization. `Corpforthresults` is used to extract a future meeting/result date. Neither endpoint is mapped as a quarterly financial-statement history source in this function.
- The returned `filingReference` is a synthesized label containing endpoint name, scrip code and EPS period. The returned BSE structure has no actual filing document URL, filing ID, publication timestamp, revision identity or per-metric source reference.
- `hasFilingEvidence` becomes true if current EPS, prior EPS or current EPS period exists. This is evidence that the BSE results endpoint returned an EPS/period signal; it is not proof that a downloadable filing was parsed or that a complete financial result was reconciled.
- `hasQuoteEvidence` is separately set from market-cap or future-meeting-date data. The caller correctly distinguishes BSE Official Filing from BSE Live Quote labels, but the “official filing” label still overstates the granularity of the evidence available in this payload.
- BSE code inspected here is therefore an official EPS/result probe plus quote/meeting metadata, not an official multi-quarter financial-statement collector. No four-quarter BSE history is produced by this path.

### NSE XBRL retrieval and filing-index relationship

- `NsePipeline` loads the NSE XBRL filing-index records into per-symbol arrays. Each mapped record carries financial period end, publication date/status, filing description, official filing URL/source and retrieval timestamp; lists are sorted with `sortNseXbrlFilings()`.
- `fetchTrustedIndianFundamentals()` selects one preferred filing (latest consolidated when available, otherwise the first sorted filing) and calls `fetchAndParseNseXbrl()` for that single filing. The parser fetches the official XML URL and extracts selected facts from its contexts.
- The parser does inspect 75–105 day duration contexts and can calculate current-quarter YoY revenue/PAT growth when a comparable prior-year context exists in that same XML. It can also return a current EPS and a prior EPS where available. This is real official-document parsing, but it is still one filing probe, not an accumulated 3–4 filing quarterly history.
- The parser's EPS concept map still combines Basic/Diluted and continuing/discontinued EPS concepts; first fact per context wins. Context entity/dimensional validation is not performed in the inspected path. These earlier blockers remain.
- `sortNseXbrlFilings()` orders primarily by publication date (falling back to period end) and promotes explicitly labelled Revision over Original only within a matching effective-date / period-end / basis group. It does not itself construct a unique-quarter history or prove that every filing is a valid statement.
- `hasUnattemptedNseXbrlFiling()` checks the selected filing URL against a cached attempted-URL marker. This is a probe-suppression mechanism, not a quarterly-coverage ledger.

### Source-priority and merge behavior

- `selectLatestEpsSource()` first chooses the newest valid EPS reporting period, then applies same-period priority: Screener.in = 0, BSE Official Filing = 1, NSE XBRL = 2. Thus a newer BSE or NSE period can win over an older Screener period, but for the same period Screener wins over both official sources.
- The existing regression tests explicitly assert both behaviors: newer BSE EPS beats older Screener EPS; same-period Screener EPS beats BSE EPS. The tests protect the current behavior, which conflicts with the requested source policy BSE first, NSE second, Screener secondary when periods are equivalent and comparable.
- In the aggregator, Screener is fetched first and determines `desiredBasis` when present. NSE filing selection then attempts to match that basis, and BSE is probed unless explicitly disabled or the cache early-return bypasses the refresh. A source with UNKNOWN basis is accepted as basis-compatible for XBRL/BSE overrides; this remains a cross-basis risk already identified in earlier audits.
- For EPS, the selected current and prior values are kept as one source/period pair, which avoids mixing current EPS from one provider with prior EPS from another. However, the same-period source ordering is not the intended official-source preference.
- Other metrics do not follow a uniform BSE→NSE→Screener hierarchy: Screener supplies most profile/quarterly data; NSE XBRL supplements selected metrics (often only when Screener is missing, or when the XBRL period is newer/equal); BSE supplies EPS and market-cap/meeting metadata in this inspected mapping. BSE is not currently a comprehensive primary fundamental source in the application code.
- A recent cached record with Screener source can be returned before BSE/NSE retrieval when no unattempted NSE filing is detected. Therefore the mere presence of an official source endpoint does not guarantee every symbol is freshly probed from both exchanges on each refresh.

### Tests inspected

- `server/fundamentalProvenance.test.ts` includes an EPS-source test where newer BSE period wins over older Screener period, a same-period tie test where Screener wins, and invalid date/non-finite EPS rejection.
- The inspected tests do not exercise the BSE endpoint response contract (EPS-only result mapping vs quote/meeting endpoints), missing/changed BSE fields, actual filing URL/ID provenance, or a BSE multi-quarter statement response.
- No end-to-end fixture was found proving that a sequence of NSE filing-index rows is downloaded, parsed, deduplicated by quarter/revision/basis, and persisted as 3–4 official quarterly records.
- No tests were run in this source-inspection pass.

### Severity and disposition

- **BLOCKER — BSE is not a quarterly statement-history source in this implementation:** its official endpoint mapping supplies EPS/period plus separate quote/meeting metadata, not Sales/PAT/Operating Profit quarterly rows or filing-document provenance.
- **BLOCKER — requested official-source priority is not implemented for same-period EPS:** current tie-breaker deliberately prefers Screener over BSE and NSE.
- **BLOCKER — NSE official XBRL is a single-filing metric probe, not a 3–4 quarter history collector:** filing-index row count must not be presented as quarterly coverage.
- **WARNING — BSE “Filing Verified” is a coarse EPS/period evidence flag:** it has no document URL/ID, revision or per-field filing provenance in the returned BSE payload.
- **WARNING — basis UNKNOWN is accepted during source compatibility:** official-source overrides can be considered compatible without a confirmed common basis.
- **WARNING — source freshness/cache can bypass an official probe:** cached Screener-backed records can return early when there is no unattempted NSE filing marker.

### Recommended disposition (audit only)

When implementation is authorized, define the source order as BSE official statement facts → NSE official XBRL facts → Screener secondary, but compare only equivalent period, reporting basis, metric definition and unit. Retain Screener as a fallback, never as a silent same-period winner over validated official facts. Extend BSE only if its official result response exposes actual statement rows and stable filing identity; otherwise label its contribution accurately as EPS/result evidence. Build NSE history only from independently validated filing documents, one canonical quarter per basis and selected revision, with filing URL/ID, publication date, period duration and metric provenance retained per quarter. Do not count filing-index rows or the BSE EPS evidence flag as quarterly coverage.

Source inspection only. No tests were run. No application code, UI, scanner rules, thresholds, CI, PR, merge, or Google AI Studio sync changed.



## BSE endpoint mapping, scrip identity and evidence-flag audit (2026-12-15)

### Endpoint parsing and field-level limitations

- `fetchBseOfficialData()` issues three independent requests using `Promise.allSettled`, each with a 5.5-second timeout. `readBseJson()` returns null for non-2xx responses or JSON parse failures. There is no retry/backoff or per-endpoint error/status field in the returned object.
- `TabResults_New` is cast to a narrow response shape (`col2`, `col3`, `Consolidate`, `resultType`, `resultinCr[].title/v1/v2`). Only the row whose title is exactly EPS after trim/uppercase is read. Sales, operating profit, PAT, cash flow, balance sheet, units, and full row-level statement evidence are not mapped into the BSE payload.
- The response is assumed to represent two adjacent period columns; period parsing accepts only `MMM-YY` and converts the two-digit year by prefixing `20`. No explicit validation checks whether the result is quarterly, annual, revised, or whether the displayed periods are unique/canonical quarter ends.
- Reporting basis is inferred from `Consolidate || resultType`. A non-empty but generic `Consolidate` value can mask a more informative `resultType`; values not containing STAND/CONSOL remain UNKNOWN.
- The `StockTrading` endpoint contributes market-cap values only; `Corpforthresults` contributes a future meeting/result date. Neither is financial-statement evidence. The aggregate return object does not preserve each endpoint's fetch timestamp or response status.

### Scrip-code identity risk

- `resolveBseScripCode()` accepts a six-digit hint immediately and persists it, or uses a cached symbol→code mapping. Otherwise it queries `PeerSmartSearch` and scans result snippets for an exact symbol match.
- If no exact symbol match is found but the response contains any `liclick('six-digit-code')`, the function falls back to the first code in the response and persists it for the requested symbol. This can bind the wrong BSE scrip to a symbol when search results contain multiple candidates or aliases.
- The BSE endpoint calls then trust this code; the response path does not cross-check returned company name/ISIN/symbol against the requested NSE symbol before attributing EPS or market-cap data.
- This is a BLOCKER for trustworthy cross-exchange mapping: a plausible numeric scrip code is not sufficient identity proof. Require exact symbol + ISIN mapping (or a verified mapping record with provenance) and reject ambiguous first-result fallback.

### Filing-evidence flag semantics

- `hasFilingEvidence` is currently true when any of `epsCurr`, `epsPrev`, or `epsCurrPeriod` is present. Therefore a period label by itself can produce a “filing evidence” flag even when no EPS value was parsed.
- The flag does not require both EPS values, a recognized basis, an actual filing/document URL, a filing ID, publication date, a valid quarter duration, or matching symbol identity.
- The generated `filingReference` is a descriptive string based on endpoint name, scrip code and period; it is not a retrievable filing reference.
- `hasQuoteEvidence` is correctly separated, but the combined fetch function returns a BSE object when either filing evidence or quote evidence exists. Callers must not infer statement verification from the existence of a non-null BSE object.
- A more accurate evidence model should separate: (1) BSE quote mapping, (2) BSE result-period metadata, (3) parsed EPS fact, and (4) verified official filing document. Only the fourth should support a “filing verified” claim.

### Test coverage inspected

- `server/fundamentalProvenance.test.ts` contains static BSE metric-evidence examples, but the inspected file has no direct tests for `fetchBseOfficialData()`, `resolveBseScripCode()`, the three endpoint response contracts, period parsing, partial endpoint failure, or the period-only `hasFilingEvidence` case.
- No fixture was found that proves the BSE symbol→scrip mapping against ISIN or a known exact company identity.
- The existing static metric-evidence examples do not prove that the live BSE fetch function can produce those Sales/PAT/ROE metrics; they are fixture data, not endpoint integration coverage.

### Severity and disposition

- **BLOCKER — wrong-scrip fallback:** first PeerSmartSearch result may be persisted without exact symbol match; no identity cross-check after endpoint fetch.
- **BLOCKER — evidence flag overstates verification:** a period label alone can set `hasFilingEvidence`; the generated filing reference is not an official document identifier or URL.
- **BLOCKER — no direct BSE adapter regression tests:** response shape changes, empty/partial payloads, ambiguous mapping and period parsing are unprotected.
- **WARNING — no retry or endpoint-specific diagnostics:** independent endpoint failures collapse to null and cannot be distinguished downstream from “no data”.
- **WARNING — two-digit year and period-type ambiguity:** `MMM-YY` is normalized to a 20xx date without a statement-duration/type check.
- **WARNING — basis inference uses a single coalesced field:** generic `Consolidate` text can prevent fallback to `resultType`.

### Recommended disposition (audit only)

Do not use BSE “Filing Verified” as a verified-document status until the adapter retains a real official filing URL/ID, publication date, exact symbol/ISIN identity, basis, period type and parsed fact provenance. Remove the first-result scrip fallback; ambiguous search must return unresolved. Add mocked fetch tests for exact and ambiguous symbol matches, wrong-company response, EPS missing but period present, partial endpoint failures, malformed JSON, unsupported period labels, two-digit year boundaries, and standalone/consolidated basis. Keep the current scanner selection rules unchanged.

Source inspection only. No tests were run. No application code, UI, scanner rules, thresholds, CI, PR, merge, or Google AI Studio sync changed.



## NSE Security Master ISIN linkage and ₹5Cr+ Fundamental Vault coverage audit (2026-12-15)

### NSE Security Master integrity

- `server/nseSecurityMaster.ts` ingests official NSE equity, ETF, REIT and InvIT CSV files. Equity records retain symbol, company name, series and ISIN; the snapshot stores source URLs, fetch timestamp and category counts.
- Builder rejects missing equity symbol/series, duplicate equity symbols and conflicting series. The persisted-snapshot validator checks schema, source URLs, timestamp freshness (default seven days), category counts, symbol syntax, instrument type, equity series, duplicates by symbol/type, and minimum category counts.
- **ISIN is not required or validated.** An empty ISIN or malformed ISIN string can pass both builder and persisted-snapshot validation. Duplicate ISINs across different equity symbols are not detected. Company name is only checked to be a string, not required to be non-empty.
- The runtime `NsePipeline.loadNseSecurityMaster()` does call `validateNseSecurityMasterSnapshot()` before accepting the snapshot and rejects the full master on validation failure. This is a useful fail-closed guard for the validations that exist, but it does not compensate for missing ISIN validation.
- `loadNseSecurityMasterMap()` in `fundamentalVault.ts` reads the JSON directly without calling the validator. Its current use should be checked before relying on it as a trusted master loader; the pipeline's own loader is stricter.
- Existing `server/nseSecurityMaster.test.ts` covers source provenance, freshness, category counts, malformed symbols, duplicate symbols, conflicting series and known REIT/InvIT footnotes. Its fixture includes ISIN strings, but tests do not assert ISIN preservation/format, missing ISIN rejection, or duplicate ISIN rejection.

### BSE ↔ NSE identity linkage

- NSE Security Master provides an ISIN field, but inspected BSE mapping is maintained separately as a symbol→six-digit BSE scrip-code JSON map.
- `resolveBseScripCode()` accepts a numeric hint, cached mapping or PeerSmartSearch result. No inspected path joins the BSE scrip to the NSE master by ISIN, and the BSE response is not cross-checked against the NSE company name/ISIN before applying its EPS/market-cap values.
- Therefore the presence of an NSE ISIN does not currently establish a verified BSE↔NSE identity link. This is an identity-integrity blocker for using BSE facts as authoritative per-symbol fundamentals.
- A correct future mapping contract should retain NSE symbol + NSE ISIN + BSE scrip code + BSE company identity + source/proof timestamp, and reject ambiguous or conflicting mappings rather than guessing. Do not rely on company-name fuzzy matching alone.

### ₹5Cr+ universe and Fundamental Vault coverage

- `server/fundamentalVault.ts` defines `DEFAULT_LIQUID_MIN_TURNOVER_CR = 3.0`. `selectLiquidSwingUniverse()` uses that default unless callers explicitly supply a different minimum. The selector uses 20-day average turnover (not market capitalization), close price floor ₹20, EQ series, and excludes T2T and specified instrument types.
- `buildFundamentalVaultSummary()` accepts `minAvgTurnoverCr`, but defaults to ₹3Cr. Pipeline wrappers pass the option through as optional; if omitted, the summary and `getLiquidSwingVaultTargets()` use ₹3Cr. Thus a ₹5Cr+ coverage claim is valid only when the caller explicitly passes 5 and the UI/API displays the same threshold.
- The selector operates on the supplied `screenerRows` array. It does not independently enumerate every NSE security-master symbol and prove that every ₹5Cr+ stock has a corresponding row. Missing screener/Bhavcopy rows are outside its denominator.
- Vault `liquidUniverseCount` is the number of selected rows, not proof of complete NSE market coverage. `seededCount` is a bulk-seed presence count, not verified quarterly coverage.
- `deepVerifiedCount` increments when a profile has a broadly valid source and `quarterlyHistory.length >= 4`. It does not verify four distinct canonical quarter ends, per-quarter ISIN/symbol identity, official filing references, matching basis, exact duration, completeness or revision selection. This repeats the earlier four-row-vs-four-verified-quarter blocker.
- `missingVerifiedCount` increments only when `gate.hasValidSource` is false. A symbol with a valid source but only 0–3 quarterly rows is not necessarily counted as missing. As a result, deepVerifiedCount + missingVerifiedCount need not reconcile to liquidUniverseCount.
- `getLiquidSwingVaultTargets({scope:'MISSING_OR_DEEP_PENDING'})` treats history length >=4 as deep and selects only rows below that length. It does not use filing-verified quarter coverage; a four-row duplicate/mixed-basis history can be excluded from the pending queue.
- Existing `fundamentalVault.test.ts` explicitly tests the ₹3Cr default selector path and a manually supplied security-master map. It does not assert a ₹5Cr+ default/mandatory coverage denominator, absent NSE-master symbol handling, missing/duplicate ISIN rejection, or a full liquid-universe coverage reconciliation.

### Severity and disposition

- **BLOCKER — ISIN integrity is not enforced:** missing/malformed/duplicate ISIN values can pass the NSE master validator.
- **BLOCKER — BSE mapping is not ISIN-linked:** NSE ISIN is not used to verify BSE scrip identity; the prior first-result fallback risk remains.
- **BLOCKER — ₹5Cr+ coverage is not the default:** Vault defaults to ₹3Cr unless the caller supplies 5 explicitly.
- **BLOCKER — coverage denominator is not complete-market proof:** counts only the supplied screenerRows, without reconciling all NSE EQ master symbols against Bhavcopy/liquidity observations.
- **BLOCKER — deep coverage remains row-count based:** four rows are treated as deep even without distinct-quarter and per-quarter filing proof.
- **WARNING — alternate master loader skips snapshot validation:** `loadNseSecurityMasterMap()` should not be treated as authoritative without validation.
- **WARNING — current tests cover symbol/series integrity but not ISIN semantics or ₹5Cr coverage reconciliation.

### Recommended disposition (audit only)

When implementation is authorized, validate ISIN format and uniqueness for equity records, and require an explicit verified ISIN join before associating BSE scrip codes. Make the Fundamental Vault's intended ₹5Cr+ threshold explicit at the API/UI boundary, show the actual applied threshold, and build the denominator from a reconciled NSE EQ master + complete validated daily liquidity universe. Report separate counts for eligible universe, missing symbol rows, missing fundamentals, 0/1/2/3/4+ distinct verified quarters, and official-vs-secondary evidence. Only count a stock as 4Q verified after canonical quarter, basis, duration, revision and filing-provenance checks pass.

Source inspection only. No tests were run. No application code, UI, scanner rules, thresholds, CI, PR, merge, or Google AI Studio sync changed.



## ₹5Cr+ Fundamental collection queue, batch execution and coverage reconciliation audit (2026-12-15)

### Candidate selection and queue scope

- `NsePipeline.getAuditCollectionTargets()` builds its candidates from `this.screenerRows.filter(isTieredSwingStock)`. Even `scope='ALL'` remains Tier 1/2/3-only; it is not the full NSE EQ universe or the full ₹5Cr+ liquid universe. The method's sort prioritizes liquidityPass, tier, XBRL filing count and turnover, then applies the optional limit.
- `getMissingFundamentalCandidates()` is just the LIQUID Tier 1–3 subset, default limit 25.
- `getLiquidSwingVaultTargets()` is a separate queue built from `selectLiquidSwingUniverse()`, and can cover the supplied liquid rows beyond T1–T3. But its default liquidity floor is still ₹3Cr, and `MISSING_OR_DEEP_PENDING` classifies pending solely by `quarterlyHistory.length < 4`; it does not check unique quarter ends or verified filing evidence.
- The two queues therefore have materially different universes and meanings. A completed T1–T3 audit job cannot be represented as completed ₹5Cr+ liquid-universe fundamental coverage.

### Batch collection execution and checkpoints

- `refreshFundamentalsBatch()` uses `getVerifiedFundamentalsBatch()` with forceRefresh=true, concurrency 2, 350ms inter-batch delay, and persists successful payloads together. This is a bounded refresh helper, not a durable multi-quarter collection ledger.
- `startFullFundamentalCollection()` accepts the caller's complete symbol array, processes two symbols at a time with `Promise.allSettled`, and buffers successful records. It flushes after the buffer reaches 10, then calls `onCheckpointReload()`; it flushes the remaining buffer at the end and calls the callback once more.
- The collection job's counters represent processed/succeeded/failed requests and source-label hits. A fulfilled request increments succeeded even if the returned profile lacks three or four distinct verified quarters. Source hits (NSE XBRL, Screener-labelled source, BSE Official Filing) are not proof of multi-quarter coverage.
- The loop has no persisted resume cursor or per-symbol terminal state in the inspected function. If persistence or `onCheckpointReload()` throws, the outer catch records `lastError` and exits the remaining loop; the job's final status does not identify the first unattempted symbol or a resumable offset.
- The buffer is cleared before awaiting persistence. If the flush fails, the in-memory pending buffer is no longer available for a retry in this job. The already persisted prior chunks remain, but the failed chunk and remaining symbols need an external rerun.
- The collector calls `fetchTrustedFundamentalsForSymbol(..., forceRefresh=false)` despite its full-collection label. Fresh cache may be returned when TTL and filing-attempt checks allow it; a successful collection request is therefore not necessarily a fresh upstream filing retrieval.

### Bulk seed and denominator limits

- `fetchScreenerBulkScreenSeed()` defaults to at most 20 pages and hard-caps `maxPages` at 40. It consumes configured Screener screens, not a canonical NSE EQ security-master list joined to a complete 20-day turnover table.
- Pagination and parsed-row counts describe the pages/screens actually fetched. They do not prove that all NSE symbols were discovered, that every page beyond the cap was considered, or that the result is complete for the requested liquidity threshold.
- The seed's BSE-code reverse map is built from the existing symbol→BSE-code map, taking the first NSE symbol for a duplicate BSE code; it is not an ISIN-verified identity reconciliation.
- No inspected job output reconciles: full NSE EQ master count → valid Bhavcopy symbol/series rows → 20-day turnover-computable rows → ₹5Cr+ eligible rows → mapped BSE identities → filing retrieval outcomes → 0/1/2/3/4+ verified quarters.
- Consequently, `pagesFetched`, `totalRowsParsed`, `matchedTargetCount`, `cacheEnrichedCount`, job `succeeded`, and `deepVerifiedCount` must not be presented as equivalent measures of universe coverage or 4Q verified fundamentals.

### Existing tests and gaps

- `fundamentalVault.test.ts` tests the selector with a manually supplied security-master map and a ₹3Cr threshold; it does not verify the full liquid universe or a ₹5Cr+ denominator.
- The audited tests do not cover a full queue containing non-T1–T3 liquid symbols, queue completeness after the 20/40-page Screener cap, exact per-symbol resume after mid-run persistence/callback failure, stale-cache fulfilled requests, or successful-but-incomplete fundamental payloads.
- No test was run in this source-inspection pass.

### Severity and disposition

- **BLOCKER — audit collection queue is T1–T3 restricted:** it cannot establish broad ₹5Cr+ universe coverage.
- **BLOCKER — deep-pending queue uses four-row count:** duplicate/mixed-basis/unprovenance rows can be treated as complete and omitted from re-collection.
- **BLOCKER — no end-to-end coverage reconciliation:** current counts cannot account for every NSE EQ symbol and every ₹5Cr+ eligible stock.
- **BLOCKER — job success is request success, not quarter coverage:** source-hit and success counters can overstate verified fundamentals.
- **WARNING — bounded Screener page cap:** 20 default / 40 maximum can leave the discovered seed incomplete without an explicit completeness proof.
- **WARNING — collection not resumable at exact symbol boundary:** flush/callback failure can stop the job without a durable cursor, and the pending buffer is cleared before flush success.
- **WARNING — cache may satisfy collection request:** forceRefresh=false means fulfilled does not guarantee a newly retrieved filing.

### Recommended disposition (audit only)

When implementation is authorized, define one explicit ₹5Cr+ collection universe independent of T1–T3, with ₹5Cr passed and surfaced consistently. Reconcile NSE EQ security master, validated daily Bhavcopy history and computed 20-day turnover before starting collection. Persist a per-symbol state machine (not started, attempted, source unavailable, identity unresolved, 0/1/2/3 verified quarters, 4+ verified quarters, retryable failure, terminal failure), exact cursor, last attempt and per-quarter evidence. A job is complete only when every eligible symbol has a terminal, auditable state; request success or source hits alone must not count as 4Q coverage. Preserve existing scanner selection rules and do not change them as part of this audit.

Source inspection only. No tests were run. No application code, UI, scanner rules, thresholds, CI, PR, merge, or Google AI Studio sync changed.


## Source-level audit — per-symbol official filing to quarterly history (2026-12-15)

### End-to-end retrieval path inspected

- `fetchTrustedIndianFundamentals(symbol, xbrlFilings)` sorts the supplied NSE filing list, selects one preferred filing (latest consolidated when present, otherwise first sorted), and calls `fetchAndParseNseXbrl()` once. It does not iterate the filing list to build a 3–4-quarter official history.
- The NSE parser returns a single `ParsedXbrlMetrics` record for the selected filing. It selects one current 75–105-day context and may use another context in the same XML for prior-quarter EPS or YoY comparisons; this is not a persisted sequence of four separately filed quarter records.
- The resulting payload's `quarterlyHistory` is built by `mapScreenerToIndianPayload()` from Screener quarterly records. Each row is labelled with the secondary Screener source and profile-level reporting basis. NSE XBRL data does not become a four-row official `quarterlyHistory`.
- The `QuarterlyFinancialPoint` type contains period, sales, operating profit, OPM, net profit, EPS, source and basis only. It has no official filing URL/ID, filing publication date, revision lineage, retrieval timestamp, units/scale, exact duration, taxonomy concept, parse status or per-metric provenance.

### Missing-quarter and revision handling

- `XbrlFiling` carries symbol, period end, publication date/status, filing description, URL, source and retrieval timestamp, but the reviewed retrieval path uses the chosen filing URL as a one-time attempt marker. There is no per-symbol ledger of all expected quarter ends and no explicit missing-quarter classification.
- `hasUnattemptedNseXbrlFiling()` compares only the selected preferred filing URL against `xbrlAttemptedFilingUrl`. A previously attempted latest URL can make the cache early-return even though older filings have never been fetched and the symbol has fewer than four quarters.
- `sortNseXbrlFilings()` gives Revision precedence only within groups sharing the same effective date, financial period end and basis. It does not establish a durable final-revision choice for each quarter across different publication dates, nor record superseded/replaced filing lineage.
- The parser's 75–105-day context filter is a useful duration guard for quarter contexts. However, the XML context is not checked for entity identifier or dimensional members in the inspected parser, and the context ID preference for `OneD` can override the otherwise newest qualifying context.
- The parser's EPS expression combines Basic and Diluted concepts and continuing-only with continuing-and-discontinued concepts into one map; first fact per context wins. Thus even a successfully fetched filing does not provide a reliably designated EPS series.
- The BSE adapter still supplies only two EPS periods from `TabResults_New`; it does not contribute a 3–4-quarter statement history or per-quarter official filing references.

### Verification and tests

- The existing `fundamentalProvenance.test.ts` exercises synthetic Screener mapping, source priority and selected integrity scenarios. The inspected coverage does not establish a four-filing NSE XBRL aggregation, missing-quarter detection, revision supersession across publication dates, or per-quarter official evidence persistence.
- The audit API/UI schema remains aggregate: one reporting basis, one financial period end, latest filing date and XBRL filing-index count. It cannot expose which distinct quarters were successfully parsed or which quarter is missing.
- Source inspection only. No tests were run.

### Severity and disposition

- **BLOCKER — official NSE filings are not aggregated into 3–4 quarter history:** current official parser call is one preferred filing per refresh.
- **BLOCKER — attempt marker is not coverage state:** latest filing URL attempted can suppress retries while older quarters remain uncollected.
- **BLOCKER — quarterly history rows are secondary-source rows without per-quarter official evidence:** UI cannot substantiate a claim that each of four quarters is official/verified.
- **BLOCKER — revision lineage is not resolved per quarter:** a revised filing published later may not reliably supersede the original in a durable quarter-keyed history.
- **BLOCKER — EPS concept ambiguity persists:** Basic/Diluted and continuing/discontinued concepts are conflated; first matching fact wins.
- **WARNING — parser uses 75–105-day context duration:** retain this valid protection, but add entity/dimension checks and explicit context selection rules.
- **WARNING — no explicit missing-quarter state:** absence, not-yet-filed, failed retrieval, unsupported taxonomy and parse failure cannot be distinguished.

Recommended implementation sequence when code changes are authorized: build a per-symbol, per-basis quarter ledger keyed by exact quarter-end; fetch/parse each eligible official filing; select latest valid revision for each quarter while retaining superseded lineage; store filing and fact provenance per quarter; distinguish missing, not-yet-published, retrieval failure, unsupported/invalid filing and verified quarter. Require four distinct, comparable, complete quarter records before calling a symbol 4Q verified. Keep Screener clearly secondary and do not change scanner selection rules as part of this audit.


## User priority clarification — scanner-passed and under-observation fundamental coverage (2026-12-15)

The required delivery priority is now explicit:

1. Fundamental collection must first cover every stock that the scanner has already passed / placed under observation. A full-market ₹5Cr+ universe crawl is not a prerequisite for this minimum useful result.
2. Every under-observation stock should have a dependable fundamental record, with the latest available minimum three quarters and a preferred four-quarter history. A stock must not be silently treated as fully verified when its quarter history is incomplete.
3. The record should expose, for each quarter, Sales/Revenue, Operating Profit, OPM, PAT and EPS where those metrics are applicable and reported. Missing/not-applicable/unsupported/failed-to-fetch/derived values must be distinguishable; no fabricated values or silent substitutions.
4. The fundamental data should be sufficiently consistent and period-aligned to support the scanner's U-turn / top-quality ranking. A ranking must not treat absent fundamentals as positive evidence or count a partially populated record as fully covered.
5. A batch capacity of around 500 stocks at a time is acceptable to the user. This is a throughput allowance, not permission to mark all 500 as complete: every symbol needs an explicit outcome and coverage state. Under-observation stocks must receive priority over broad-universe backfill.
6. Broader ₹5Cr+ universe enrichment can run after the scanner-passed / under-observation queue is reliably covered. Existing technical selection rules and thresholds are not to be altered as part of the fundamental data repair.

### Source confirmation and engineering implication

- NSE's official Integrated Filing - Financials page exposes symbol, company name, quarter end, original/revision submission type, audited/unaudited status, standalone/consolidated basis, XBRL link, broadcast time and revised time/remarks. This is a more appropriate filing-index basis for quarter-by-quarter collection than relying on a single latest filing probe.
- The existing application path inspected in this audit still selects/parses one preferred NSE filing and derives `quarterlyHistory` mainly from Screener rows. The requested queue-priority and per-symbol coverage contract are not yet implemented by this documentation change.
- Required completion evidence should include: queue size and target symbols; per-symbol attempted/mapped/filing-found/parsed outcomes; 0/1/2/3/4+ distinct quarter counts; latest quarter end; basis; missing metrics; source and filing links; retryable failure reason; and final under-observation coverage percentage.
- This entry records the user's delivery requirement and confirms official filing-index metadata exists. It does not claim code implementation, a completed 500-stock batch, successful live fetches, or verified scanner ranking.

Official reference: NSE Integrated Filing - Financials, https://www.nseindia.in/companies-listing/corporate-integrated-filing
