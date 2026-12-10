# My Swing Radar — Trade Plan Integrity Audit (2026-12-10)

## Scope
Read-only audit of the existing My Swing Radar trade-plan generation, presentation, chart handoff, risk-sizer handoff, and Paper Trade handoff. The fix changes only trade-plan validity/position sizing/display integrity. No stock-universe, setup-selection, fundamental-gate, tier, scoring, threshold, or ranking rule was changed.

## Confirmed findings

1. **Synthetic indicator fallbacks were presented as an exact trade plan.** `buildSwingRadarTradePlan()` substituted `closePrice * 2.5%` when ATR(14) was absent and percentage-derived EMA21/EMA44 proxies for pullback calculations. `SwingRadarTradePlan` was non-nullable, and `SwingRadarView` displayed the generated entry/stop/targets as an exact plan and forwarded them to chart, Risk Sizer, and Paper Trade actions.
2. **Position sizing could exceed the configured caps.** `Math.max(1, floor(...))` forced at least one share even where one share exceeded the 1%-default risk budget or the 25%-of-capital per-position limit. A second forced minimum also prevented a 50% regime multiplier from reducing a one-share base position to zero.
3. **Target 2 reward/risk could be mislabeled.** When a U-Turn target replaced the standard 3R target, the target price could represent a different R multiple while the playbook and chart continued to label it 1:3.

## Fix in PR #56

- Trade-plan generation now fails closed unless close and ATR(14) are finite positive values; Pullback plans additionally require finite positive EMA21 and EMA44.
- `SwingRadarItem.tradePlan` is nullable. The UI shows an explicit unavailable message and disables plan-dependent Copy, Risk Sizer, and Paper Trade actions when the plan is absent. It also disables Paper Trade when suggested quantity is zero.
- Position quantities now use the actual floor of both risk-budget and 25%-capital caps. Regime scaling no longer forces a minimum share.
- Target 2 R:R is calculated from the actual Target 2 price and stop risk, and that value is used in the card, chart override, and exit playbook.
- Regression tests cover missing ATR/EMA evidence, risk/capital caps, 50% regime scaling, and U-Turn Target 2 R:R.

## Files
- `server/swingRadarEngine.ts`
- `server/swingRadarEngine.test.ts`
- `src/types/trading.ts`
- `src/components/SwingRadarView.tsx`
- `src/utils/swingRadarLocalization.ts`

## Validation
PR #56: https://github.com/digitalmf78-pixel/Stock-under-observation-/pull/56

The first CI attempt identified TypeScript narrowing issues after making the plan nullable. Those were corrected. Final exact-head CI #1011 passed: NSE Security Master validation, Typecheck, Lint, unit/regression tests, and application Build. Focused Paper Trading integrity #226 passed, and focused EMA21/RSI14 audit #448 passed. PR #56 was merged to `main` at `0d7d5bdc30251a17da5c580fd49fbf6b78dbd0bb`. Earlier failed runs were on superseded commits.

Google AI Studio was not accessed or synced. After merge, the user must manually sync/pull the GitHub changes into Google AI Studio and verify the My Swing Radar view there.
