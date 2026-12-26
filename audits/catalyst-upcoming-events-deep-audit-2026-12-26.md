# Catalyst Desk — Upcoming Announcements Deep Audit

Date: 2026-12-26
Repository: digitalmf78-pixel/Stock-under-observation-
Base audited: main 6fd0f15dd1525e17830f6f9becd2fa27483f9e63

## User-approved behavior

- Company News: today plus previous six IST calendar dates.
- Past Announcements: previous seven IST calendar dates.
- Upcoming Announcements: next seven calendar dates (tomorrow through day +7).
- Bulk/Block Deals remain a separate 30-day window.
- Upcoming items must have an explicit, verifiable event date from an official NSE/BSE filing or an authenticated company website source.
- Show company, event date/type, source, publication date when supplied, and a safe source link.
- Deduplicate the same company/event/date reported by multiple exchanges.
- Do not invent or estimate event dates; do not hide ordinary news based on sentiment/score.
- The same event-calendar service should be reusable by News Desk and Stock Deep View.
- Scanner selection/scoring/risk rules remain unchanged.

## Existing implementation reused

1. server/catalystFetcher.ts
   - reconcileUpcomingResultDate() already reconciles official NSE/BSE/cached result dates and estimates.
   - loadCatalystCache() exposes cached official result-date evidence.
   - loadBseScripMap() uses the exact-symbol BSE map (bse_scrip_map_exact_v2.json).
   - fetchNseBoardMeetingDate() and fetchBseCorporateAnnouncements() already classify per-symbol exchange announcements.
2. server/services/marketAnnouncementFeed.ts
   - fetchNseMarketAnnouncements(fromDate, toDate) is the existing global NSE announcement adapter.
   - fetchBseMarketAnnouncements(fromDate, toDate) is the existing BSE official RSS/JSON adapter with circuit-breaker behavior.
   - parseFlexibleDate() is the existing publication-date parser.
3. src/utils/safeExternalUrl.ts
   - safeOfficialExchangeUrl() and buildSafeBseAttachmentUrl() are reused for source links.
4. server/fundamentalVault.ts
   - syncOfficialResultCalendarBatch() is an existing bulk NSE/BSE result-calendar sync, but it persists Fundamental Vault overrides. The new event-calendar request does NOT invoke it.
   - Only the existing pure parseOfficialCalendarDateIso() helper is reused for explicit date tokens.
5. Existing Deep View
   - UpcomingEventsNewsPanel already receives the Catalyst Profile.
   - The new UpcomingAnnouncementsPanel is mounted there as a shared component.
6. Existing News Desk
   - CatalystsDeskView already uses the 7D News / 30D Deals policy and grouping panel.
   - The same UpcomingAnnouncementsPanel is mounted in the global News Desk.

## Confirmed gaps

- The old per-symbol NSE announcement fetch examines only the preceding 35 days and at most 15 rows.
- The old per-symbol BSE fetch examines the preceding 45 days and paginates, but its event-date extraction is result-focused.
- The existing Upcoming Result card is a single next-result display, not a general calendar for AGM/EGM/dividend/record date/bonus/split/buyback/board meetings.
- The NSE security master record has symbol, company name, series, ISIN and instrument type; it has no official company website URL.
- The repository has no verified company-domain registry. A company website cannot safely be treated as official merely because a search result or a URL resembles its name.

## New shared module design

- server/officialEventCalendar.ts is the read-only calendar service.
- It reads only OFFICIAL reconciled result dates from the existing Catalyst cache/fundamental map; ESTIMATED/Yahoo-only dates are excluded.
- It calls the existing global NSE and BSE announcement adapters for recent official filings and extracts a future date only when it appears explicitly in the announcement text near a supported event keyword.
- Publication window: last seven IST calendar dates.
- Event window: tomorrow through the seventh following calendar date.
- Event types: Results, Board Meeting, AGM, EGM, Dividend, Record Date, Bonus, Stock Split and Buyback.
- BSE symbol resolution uses the exact BSE scrip map; ambiguous company-name fallback is rejected.
- Event rows are deduplicated by company/symbol + event date + event type, with exchange provenance merged.
- URL links are restricted to official HTTPS NSE/BSE hosts.
- A durable cache retains prior source rows as stale when an exchange feed fails; response status distinguishes OK, PARTIAL, STALE and DATA NOT AVAILABLE.
- GET /api/catalysts/upcoming-events serves both global News Desk and symbol-filtered Deep View requests.
- The same React UpcomingAnnouncementsPanel component is used in both surfaces.

## Explicit limitation

Company official website event sources are not enabled in this implementation because the audited repository has no verified company-domain mapping. The API exposes companyWebsiteSourceAvailable: false and the UI says so. Do not scrape guessed domains or present unverified websites as official. This remains an open source-coverage item until an authoritative domain mapping is available.

## Safety boundaries

- No changes to T1/T2/T3, Delivery A/B, scanner score, selection, entry/exit, risk/SL, liquidity, portfolio limits, paper trading, or Fundamental metrics.
- No change to News provider coverage or existing deduplication semantics.
- Existing result-date reconciliation is consumed read-only; no Fundamental Vault sync is triggered by the new calendar endpoint.
- The PR #193 date-window work is being extended in the same News Desk PR to avoid split/repeated audits.

## Verification status

- PR #193's prior exact-head CI run 51972906502 passed verify and module12-frozen-replay; focused run 51972906510 passed.
- The new shared calendar implementation is pending exact-head CI and post-merge verification.


## Official company website source — verified discovery audit (2026-12-26)

### Confirmed source path
- NSE's Integrated Filing - Governance page is publicly visible and exposes company/symbol filtering in its UI. The NSE website API route used by that page is `GET /api/integrated-filing-results` with `index=equities`, `symbol=<NSE symbol>`, and `type=Integrated Filing- Governance`; pagination is supported.
- The filing records expose an iXBRL HTML document (`ixbrl`). A real NSE archive filing was inspected: `INTEGRATED_FILING_GOVERNANCE_150111_08042026112138_iXBRL_WEB.html` for NETWEB. It identifies the NSE symbol, ISIN, company name, and `Reporting Quarter = Yearly`.
- Its Annexure II contains a structured `Web address` disclosure. Row `1.1 Details of business` gives the company's own website URL. Row `15.1` identifies the disclosed page for analyst/institutional investor meeting schedules; row `15.2` identifies audio/video/transcript disclosures. This is materially stronger than guessing domains from company names.
- Example: the inspected NETWEB filing discloses `https://www.netwebindia.com/about.php` for the business website and `https://www.netwebindia.com/investors/` for investor meeting schedule and post-results material. The exchange-hosted iXBRL itself is the provenance record.

### Important implementation constraints
- This is an NSE website JSON endpoint, not a documented/guaranteed developer API. It may require a browser-like session/cookies and can change. Treat 401/403/429/5xx, malformed JSON, missing `ixbrl`, and missing filing rows as source-unavailable; never block NSE/BSE events.
- Resolve only the latest applicable annual Governance filing (prefer `Reporting Quarter = Yearly`; use latest revision for that year). Verify symbol and company name in the fetched iXBRL against the requested NSE security master row before accepting any website URL.
- Extract only explicit disclosure rows: `1.1 Details of business`, `12 Financial results`, `15.1 Schedule of analyst or institutional investor meet`, and `15.2 audio/video/transcripts`. Do not treat every PDF URL in Annexure II as a website root.
- Accept HTTPS URLs only via `safeExternalHttpsUrl`; reject credentials, ports, IP literals, localhost/private/local hosts, and unsafe schemes. Website URLs are accepted because they are disclosed in the exchange-hosted filing, not because the hostname resembles the company name.
- Crawl only the disclosed page(s) and a small bounded set of same-origin investor/announcement/calendar links. Enforce same-origin redirects, response size and timeout limits, HTML content type, per-host rate limits, and no arbitrary external link traversal (SSRF protection).
- Parse only explicit future dates adjacent to supported event anchors. Do not infer dates from financial period ends, meeting history tables, publication timestamps, or text that is not an upcoming announcement. Preserve the exact website page as source URL; use publication date only if the page explicitly provides it.
- Cache the per-symbol verified website mapping and event results. A symbol-specific Deep View request may resolve that symbol on demand. The global News Desk must use a bounded, rate-limited batch over the active under-observation/scanner shortlist and cached results; do not make hundreds of synchronous NSE requests on every page load. A source failure is independent from NSE/BSE status.

### Status
- Discovery/source audit: CONFIRMED.
- Website URL extraction and website event crawling: NOT YET IMPLEMENTED.
- Reason: implementation must first add isolated session-aware NSE fetch, exact filing/iXBRL parsing, safe same-origin page fetch, bounded caching/batching, and regression tests together. Do not mark `companyWebsiteSourceAvailable=true` until that complete path is implemented and verified.
- Public references inspected: NSE Integrated Filing - Governance page; NSE archive iXBRL filing for NETWEB (symbol and Annexure II website disclosure); NSE circular confirming Integrated Filing - Governance single filing. No company-domain guessing is permitted.


### NSE Integrated Filing Website-source runtime feasibility check (2026-12-26)
- Rechecked the live NSE Integrated Filing - Governance page. The public page is reachable and visibly lists Governance filings, including symbol/company search and downloadable CSV controls.
- The listing data is dynamically populated; the accessible page text does not expose a stable server-rendered filing dataset or a documented developer API contract.
- Current independent implementation evidence describes the underlying `/api/integrated-filing-results` route as undocumented and cookie/session dependent (Akamai/browser-issued cookies). Cookie lifetime and bot-protection behavior are outside the app's control and may cause intermittent 401/403/429 failures.
- Therefore, do not ship a server-side crawler that assumes anonymous API access, and do not store or ask the user to paste browser cookies into the app. That would be fragile and create a credential/security burden.
- Website source remains NOT IMPLEMENTED / NOT VERIFIED. Existing NSE/BSE exchange calendar remains operational and independent. Do not set `companyWebsiteSourceAvailable=true`.
- Next safe path: investigate an officially supported/publicly accessible company-website disclosure source or a browser-assisted/manual verified URL onboarding path that stores only the disclosed HTTPS domain/page (never cookies). If no reliable source exists, keep the limitation explicit rather than scraping guessed domains.
- No production code, scanner rule, news-provider coverage, deduplication behavior, or event-window policy changed in this feasibility check.


### Official filing source coverage — NSE/BSE cross-exchange check (2026-12-26)
- SEBI's official Corporate Filings directory links Corporate Governance filings to both NSE's Integrated Filing - Governance page and BSE's Corporate Governance filings page. This confirms both exchanges are authoritative discovery surfaces; it does not document a public machine API for either page.
- Inspected a real NSE archive iXBRL Governance filing for BSE Limited. It identifies the issuer as BSE LIMITED, NSE Symbol BSE, ISIN INE118H01025, Reporting Quarter Yearly, and Annexure II contains explicit company website, financial-results, and investor-meeting/announcement page URLs. This is direct evidence that the NSE archive iXBRL format is usable for issuer website disclosure extraction, including the BSE issuer itself.
- BSE's official circular confirms Integrated Filing - Governance XBRL submissions are required from quarter ended March 2025 and that BSE has a dedicated Corporate Governance filing page. However, direct page extraction/API behavior for BSE's page was not verified in this environment.
- Scope decision for this app: the stock-under-observation scanner is NSE-equity-symbol based. Therefore the first implementation target should be the NSE Integrated Filing source for NSE-listed symbols; a separate BSE-only issuer crawler is not required for current scanner coverage. BSE remains a cross-check/fallback only where its public filing link is verifiably accessible. Do not expand to BSE-only securities without explicit scope approval.
- This improves source-path confidence but does not resolve the NSE listing endpoint's runtime/session dependency. No production website resolver/crawler is implemented yet; source availability must remain false until listing discovery, exact issuer/ISIN validation, iXBRL parsing, and bounded same-origin event extraction pass end-to-end tests.
- References: SEBI Corporate Filings directory; NSE archive iXBRL Governance filing for BSE Limited; BSE circular on Integrated Filing - Governance requirements. No production code or scanner behavior changed.


### BSE Governance source — public automation feasibility check (2026-12-26)
- SEBI's official Corporate Filings directory explicitly links Corporate Governance filings to BSE's `Corpgovernane.aspx` page as well as NSE's Integrated Filing - Governance page. This confirms BSE as an authoritative human-facing filing surface, not a machine API contract.
- BSE's official Self Data Feed portal advertises Corporate Data (financials, disclosures, corporate announcements and actions) as an API product. Access flow requires registration/KYC, data-plan selection, pricing/agreements and payment; the portal advertises only selected limited free trials. This is a licensed/contracted feed path, not evidence of a free anonymous Governance endpoint.
- BSE's official 13-Jan-2025 notice confirms Integrated Filing - Governance is submitted in XBRL through the BSE Listing Centre; from the quarter ended March 2025, only the Integrated Filing - Governance XBRL submission is required within 30 days. This establishes the filing format/process but does not expose a public discovery API.
- The official BSE Governance page could not be directly inspected through the current research runtime. Independent community endpoint notes exist for other BSE filing categories, but no verified Governance-listing endpoint/response contract was found. Do not repurpose a financial-results or announcement endpoint as a Governance endpoint.
- Decision: BSE does not currently resolve the unattended Website-source discovery problem without a verified public Governance listing contract or a licensed BSE data-feed agreement. Do not implement guessed BSE endpoints, scrape undocumented page internals, or silently add a paid-feed dependency. Keep BSE as a possible future licensed fallback; keep Website source unavailable until an authorized, stable discovery route is verified end-to-end.
- No production code, event windows, news coverage/deduplication, scanner rules, or Fundamental Module 26 behavior changed. No cookies or credentials are requested or stored.
- References inspected: SEBI Corporate Filings directory; BSE Self Data Feed portal; BSE Integrated Filing - Governance notice 20250113-56.


### NSE Governance CSV control — public-page verification (2026-12-26)
- Re-opened the official NSE Integrated Filing - Governance page with the Governance view selected. The rendered public page exposes Company/Symbol search, Quarter Ending filter, date presets, pagination, Refresh, and a visible CSV Download control. The page's search-indexed rendering currently shows 5,882 filing records across 295 pages, including recent 2026 filing/revision examples; this is useful evidence that the official UI has a broad listing and CSV export affordance.
- The browser-readable page source exposes the CSV control only as an image/icon link. Following that link in the research runtime resolves to the static `/assets/images/icon-xls.svg` asset, not the CSV payload. The actual CSV request URL, query parameters, response format, authentication requirements, and runtime stability therefore remain unverified.
- Important distinction: search-engine indexed rows and the visible CSV button do NOT establish that the CSV endpoint can be called safely and reliably from the app server. Do not hardcode an assumed download route or infer API parameters from the icon link.
- Safe next verification path: use a real browser session against the official page and inspect the CSV button's network request (without copying/storing browser cookies); if the resulting request is a stable public download with a documented or repeatably verified contract, test it independently with symbol filtering, pagination, revisions, and issuer identity before implementation. If it depends on session/Akamai tokens, reject unattended server-side use and keep Website source unavailable.
- No production code changed. Website source remains NOT IMPLEMENTED / NOT VERIFIED. Existing News Desk windows, exchange calendar, provider coverage/deduplication, scanner rules, and Fundamental Module 26 remain unchanged.
- Official references: NSE Integrated Filing - Governance page; NSE FAQs confirming the single-filing dissemination process. The official page is human-facing and does not publish an API contract in its accessible page text.
