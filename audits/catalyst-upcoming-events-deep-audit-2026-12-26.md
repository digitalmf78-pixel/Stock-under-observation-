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
