# Module 12 — NSE XBRL revision filing precedence audit (2026-12-14)

## Finding
The tracked NSE Integrated Filing CSV contains 930 same-symbol, same-period, same-basis Original/Revision pairs sharing a publication date. In 65 pairs, Original occurs before Revision. Stable publication-date-only sorting could therefore select Original despite a same-date Revision being available.

## Fix
- Shared deterministic sorter keeps publication dates newest-first.
- Only for identical publication date, financial period end, and reporting basis, an explicitly labelled Revision ranks before Original.
- All other ties retain their input order.
- Applied consistently to pipeline ingestion, cache filing selection, and direct fundamentals refresh selection.
- Regression tests cover same-period revision priority and cross-period/cross-basis guardrails.

## Explicitly unchanged
No scanner selection rules, tiers, scoring thresholds, delivery gates, liquidity limits, or trading behavior changed.

## Validation
Pending exact PR-head focused tests, TypeScript/lint, production build, Full CI, and frozen replay. This source audit does not prove live NSE XML parsing or Google AI Studio runtime behavior.
