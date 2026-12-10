# Module 10 — Stock Action Plan risk-input integrity follow-up (2026-12-10)

## Scope
Targeted follow-up to the completed Module 10 Entry / SL / Target / R:R audit. This is not a re-audit of the baseline module. Reviewed Stock Action Plan derivation, Stock Detail UI actions, Delivery A/B category consumers, and regression coverage. No stock-selection thresholds, tier rules, ranking formulas, delivery thresholds, or strategy rules were changed.

## Findings and corrections
1. Synthetic entry/chase bands without EMA21: Buy Zone and Max Chase previously used anchor/close-price percentages when EMA21 was absent. These levels could appear to be sourced technical values. They now remain unavailable (null) unless EMA21 is supplied.
2. Synthetic stop-loss fallback: the action plan previously generated a stop from EMA21 or close-price percentages when neither a supplied suggested stop nor a valid recorded U-Turn stop existed. The fallback was removed; missing sourced stop evidence remains unavailable.
3. Risk-plan gate: BUY_IN_ZONE now requires a valid long plan (positive entry/stop/target, stop below entry, target above entry). Stop-loss invalidation applies to the reference price for EOD as well as live price, rather than live-only.
4. Delivery category consistency: Stock Action Plan no longer treats legacy B_ONLY as current strong delivery. Current accepted categories align with screener/setup intelligence: A_AND_B and A_ONLY. The five-session rule itself was not changed.
5. Risk Calculator UI fallback: Stock Detail's Size Position action previously substituted closePrice × 0.93 when stop-loss was missing. It now disables the action unless the displayed action plan has a valid entry, stop-loss, and target, and sends only those actual plan values.

## Files changed
- src/utils/stockActionPlan.ts
- src/components/StockDetailView.tsx
- tests/stockActionPlanAndChartData.test.ts

## Regression coverage added
- Missing EMA21 does not fabricate Buy Zone / Max Chase levels.
- Missing sourced stop levels do not fabricate a stop-loss.
- EOD reference price at/below stop-loss blocks the action plan.
- Legacy B_ONLY is not accepted as current strong delivery for BUY IN ZONE.

## Verification and merge
- PR #55 — Fail closed on missing Stock Action Plan risk inputs:
  https://github.com/digitalmf78-pixel/Stock-under-observation-/pull/55
- Exact tested head: 3aff128300a8a6f6125c5823b98096bf1e9c38f0
- Main CI run 48557798537: SUCCESS — NSE Security Master validation, Typecheck, Lint, unit/regression tests, and application Build.
- Focused EMA21 / RSI14 workflow run 48557798508: SUCCESS — independent build and focused indicator/provenance tests.
- Squash merge commit on main: 363ff098fb560e34b93cefe652e9e56300dccbf7 (2026-12-10).
- PR #55 is CLOSED / MERGED.

## Boundary / next action
No new feature was added and no stock-selection or strategy thresholds changed. This follow-up is complete; do not repeat it unless these files/dependencies change, a regression appears, or the user explicitly requests a re-audit. Google AI Studio sync/runtime verification has not been performed; it remains a separate user-side step.
