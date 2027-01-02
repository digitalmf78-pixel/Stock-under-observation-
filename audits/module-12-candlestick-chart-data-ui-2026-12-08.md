# Module 12 — Chart, persisted data, and main-sync audit

Date: 2026-12-08

## Incoming main commit
- Main commit f6cea27a4af4729441a01239fab8ed54d1dff369 adds Bhavcopy candlesticks, EMA20/EMA50 fields, price-level overlays, and chart entry points in Stock Detail, Overview, Catalyst, and Institutional Footprint.
- The mobile audit head eccffdd8 contains documentation-only reconciliation commits. They are preserved; no earlier source/data integration is discarded.

## Code review findings and fixes
1. Chart history can contain multiple NSE series over time. The candlestick builder now selects the latest traded series used by Stock Detail and filters other series before deduplication/EMA calculation.
2. Zero-volume/no-trade rows, malformed dates, and OHLC rows where high/low do not contain open/close are rejected; the chart no longer expands high/low to fabricate candles.
3. EMA20/EMA50 are computed by the server on the selected traded series. Client fallback uses full-precision SMA-seeded EMA recurrence.
4. Vetoed, DISTRIBUTION_TRAP, and WAIT_FOR_DATA institutional records do not map actionable levels. Pre-Result plans require unrestricted entry and rrValid === true.
5. Stop-loss must be below entry; Target 1 above entry; Target 2 above Target 1. Invalid levels and their RR labels are omitted; institutional RR labels are derived from actual prices.
6. A new symbol without a matching override clears stale chart-plan state. Stock Detail source preference resets on a new override object. Inline chart request generations prevent stale failures from overwriting the active symbol's UI state.

## Regression coverage
- Mixed EQ/BE history, zero-volume and malformed OHLC.
- 55 selected-series sessions for EMA20/EMA50 fallback with full-precision expected values.
- Server EMA20/EMA50 selected-series isolation and standard-period unavailability.
- Vetoed/non-actionable footprint records, invalid Pre-Result RR, inverted stop/target order, and stale chart overrides.

## Persisted data reconciliation
- Main has fresher live research state: Bulk/Block 2,610 records (branch 2,607), Nifty benchmark 129 bars (branch 128), T1/T2 24 dates (branch 23), fundamentals 732 entries (branch 726), overrides 3,022 (branch 3,019), BSE map 430 (branch 422), bot screener cache 558 (branch 552), and Dec-08 catalyst/signal status snapshots.
- Main has 229 dated Bhavcopy sessions plus a state CSV; the audit branch has 220 plus the same state CSV. All 220 overlapping blobs are identical. The 9 additional main files are older January 2026 sessions, not newer data; keep the 220-session branch set and do not import the 9 older files.
- The dashboard read-only snapshot reports Latest EOD 2026-12-08 and 230 cached sessions, while the GitHub tree is still only verified through 2026-11-30. Permanent archive freshness/dispatch remains an open runtime gate.
- Full repository tree has no individual file above 50 MB; largest delivery CSV is 407,825 bytes.
- 241 .bak recovery copies remain (229 signal-history session backups, 209 older than 30 days). They are used by filePersistence/readJsonSafe for corruption recovery; do not mass-delete them as cache. Historical signal-session files are durable history.

## CI
- Main-only CI #800 (48076586670): FAILURE, 359 passed, 10 failed, 2 skipped; typecheck/lint passed and build was skipped after test failure. The failures are in existing delivery/funnel/calendar/volume regression tests on main's older base.
- Audit branch last green application-code checkpoint a8bfb360: Full CI #799 and focused EMA21/RSI14 #284, Paper Trading #87, Dashboard Refresh #64 all SUCCESS. The integrated revision requires new exact-head CI; no PASS is claimed yet.

## Scope and status
- No stock-selection logic, thresholds, scoring, tiers, ranking, eligibility, or signals changed.
- PR #43 remains Draft/Open/Unmerged; merge to main is deferred until Module 12 passes all gates.
- Archive runtime configuration/dispatch remains open. User already performed Reload Scanner; do not request another run.



## First integrated CI finding and correction
- Full CI run 48087001679 failed at TypeScript typecheck on four added tests using test() instead of the imported it(). Corrected the declarations and added a test proving rrValid=false Pre-Result plans stay unmapped.
- This was a test harness identifier issue. No production type errors were reported in that run; rerun exact-head CI before claiming PASS.

## 30 December 2026 — daily change and live moving averages

The chart readout derived daily change from the preceding plotted candle. Its first candle therefore lost a reported change, and a missing or filtered candle could turn a multi-session move into a daily percentage. EOD readouts now use each Bhavcopy row's positive PREV_CLOSE. A row without a valid reference has no daily percentage.

A current live quote could also extend EMA21, EMA44 and other averages from an older EOD bar across a missing NSE session. The provisional candle now uses the quote's previous close when supplied. Only the immediately preceding NSE session can supply a fallback close or seed live moving averages. Fresh quoted OHLC remains visible across a gap.

Two regression cases failed on the original code. After correction the chart, quote-freshness and provisional-candle suites passed all 49 tests, including the Friday-to-Monday case. Published Google AI Studio verification is pending.

## 2 January 2027 — chart range and gesture controls

Changing overlays, expanding the chart or refreshing the candle data recreated the chart and fitted all sessions. The delayed expand handler fitted the chart a second time. A rebuilt chart also hard-coded wheel and pinch on even when the control showed Off. Both Stock Detail and the institutional inline chart use this component.

The component now saves the visible logical range with its symbol and a dated anchor before disposal. The same stock restores its range across a rebuild. A view at the latest candle follows appended data, while a panned view keeps its historical anchor across backfill. A different symbol, a missing anchor or a full-history view fits the available data. New chart instances inherit the current gesture settings.

The viewport, chart data and provisional candle suites passed 44 tests on the branch. The 160-bar fixture exercises a 22-session preset, a new bar, historical backfill, a symbol change and unavailable history. Deployed Google AI Studio interaction remains unverified.
