# Module 12 — Refresh button access audit (2026-12-14)

## Finding
After PR #90 moved the backend refresh queue to pre-allocation T1/T2 candidates, the Dashboard still disabled the Refresh Fundamentals button whenever `selectedFinalCandidates` was empty. This prevented the user from invoking the newly corrected refresh route precisely when missing fundamentals meant no final allocation existed.

The UI also displayed the stale empty-state message "No final allocations were available to refresh", which no longer described the endpoint's candidate source.

## Remediation
- The refresh button is now disabled only while the scan is loading or another fundamentals refresh is in progress.
- It no longer depends on `selectedFinalCandidates.length`; the endpoint can be invoked with zero final allocations.
- The button tooltip now describes the pre-allocation T1/T2 refresh scope.
- The empty-state message now reports that no technically qualified T1/T2 candidates were available, rather than claiming there were no final allocations.
- Added focused tests for refresh-button availability with zero final allocations and its loading/in-progress guards.

## Scope
No stock selection, scoring, thresholds, A/B delivery, T1/T2/T3 classification, final allocation, risk control, or trading behavior changed. This is a UI reachability correction only.

## Verification required
Exact PR-head focused tests and full CI must pass before merge. A deployed refresh invocation with a current eligible candidate and a newly discovered official NSE XBRL filing remains a separate live-runtime gate. Google AI Studio sync/runtime verification also remains open.
