# Module 12 — NSE XBRL revision-sort stability audit (2026-12-14)

## Finding
The revision-precedence comparator returned equality for different reporting periods or bases while returning a non-zero ordering for Original/Revision pairs within one group. This creates non-transitive comparator equivalence across interleaved groups; stable sort cannot guarantee consistent revision priority in every interleaving.

## Fix
- Keep newest-publication-date ordering as a separate stable sort.
- Apply Revision-before-Original only to explicitly labelled entries sharing the same effective publication date, financial period end, and reporting basis.
- Reorder only labelled entries within their existing slots; unrelated periods/bases and unlabelled filing positions remain unchanged.
- Add regressions for interleaved different-period and unlabelled filings.

## Explicitly unchanged
No scanner selection rules, scoring, tiers, thresholds, delivery gates, liquidity limits, or trading behavior changed.

## Validation
Pending focused tests, TypeScript, lint, production build, exact PR-head Full CI, and frozen replay. This deterministic sorting correction does not establish live NSE XML parsing or Google AI Studio runtime validation.
