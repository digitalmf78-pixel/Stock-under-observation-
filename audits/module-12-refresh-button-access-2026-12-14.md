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

## Verification and disposition
- PR #91 exact-head focused dashboard-refresh tests, independent build, focused indicator audit, and full CI/frozen replay all completed SUCCESS on head `b0e885133292a45117daf3ab53712d9c6ae55fb5`.
- PR #91 merged to `main` as `da9ca7eaf89634fe7d81bb255d463dcc64913787`.
- Post-merge exact-main CI run `49232782538` was still IN PROGRESS at the time of this audit update; its `verify` and `module12-frozen-replay` jobs must complete before the merged main commit is marked fully verified.
- A deployed refresh invocation with a current eligible candidate and a newly discovered official NSE XBRL filing remains a separate live-runtime gate. Google AI Studio sync/runtime verification also remains open.
- Module 12 remains IN PROGRESS.
