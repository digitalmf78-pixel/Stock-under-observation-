# T1/T2 EOD shortlist and history recovery

On 1 January 2027, a repository replay at commit `0bfa1b8` used 31 December 2026 as the closed EOD reference. The archive validated all 221 expected sessions from 9 February to 31 December. There were no missing, invalid or duplicate reports. The signal session completed for 2,468 of 2,468 symbols.

| Screener filter | Distinct symbols |
| --- | ---: |
| T1 Ready | 5 |
| T2 Accumulation | 4 |
| T3 RVOL Watch | 79 |
| T1 or T2 | 9 |
| Any Swing | 88 |

The overview funnel totals matched the screener query totals and returned rows. The union of all three tiers contained 88 distinct symbols, all with liquidity pass. For T1/T2 the computed historical snapshot and checked-in snapshot matched on every symbol and tier.

* T1 contained ABBOTINDIA, KIMS, KLBRENG-B, NPST and TORNTPOWER.
* T2 contained DODLA, HCG, MILKYMIST and ZOTA.
* Four of the nine also appeared on 30 December. Five entered and seven prior-session symbols dropped out.

## Recovery regression

In an isolated fixture, a parseable but invalid primary history file containing only `{}` hid a valid backup. The next sync omitted the earlier saved session. The fix checks the date map and the minimum fields of each row before reading, writing or promoting a primary to backup. Sync restores the valid backup even when incomplete recent market history prevents recalculation. When a nonempty damaged store has no valid backup, sync reports recovery required and preserves the damaged file. Valid empty session arrays and older records without optional metrics remain supported.

The checked-in primary and backup each had 41 saved session dates and 1,365 stored rows when inspected. Recovery was tested on temporary files. The deployed Google AI Studio display was not part of this replay.

## Daily report comparison and streaks (1 January 2027)

In a regression fixture for 29 December, the report treated 24 December as the prior session when the 28 December snapshot was missing. The daily report now uses the preceding NSE trading session, including the calendar's special sessions. Missing snapshots produce WAIT_FOR_DATA for comparisons in the report and CSV. A saved empty list still means zero qualifiers. Consecutive appearances stop at missing sessions, and history totals exclude dates after the report date.

A replay of the checked-in snapshots through the report builder gave 11 symbols on 30 December and nine on 31 December. Four repeated, five entered and seven dropped. ZOTA had four confirmed consecutive trading sessions. DODLA, KIMS and TORNTPOWER had two each. The regression test also covers the Christmas closure and weekend, a missing or empty snapshot on either side, and a future-dated appearance.
