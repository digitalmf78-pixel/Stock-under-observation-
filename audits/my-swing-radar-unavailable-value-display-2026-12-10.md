# My Swing Radar — unavailable-value display integrity audit (2026-12-10)

## Scope
Read-only trace of the existing Swing Radar response fields into the UI, followed by display-only corrections. No scoring, stock selection, filters, thresholds, risk sizing, setup classification, or calculation formulas changed.

## Findings and corrections
- A missing daily `changePct` was rendered as `0.00%`, falsely implying a flat session. It now renders `N/A`.
- Missing promoter pledge was rendered as `0%`, falsely asserting zero pledged shares. It now renders `N/A`.
- Missing ROCE and debt/equity values were rendered as bank/finance exemptions. The UI item contract does not carry a verified exemption flag, so null values now render `N/A` instead of claiming an exemption.
- Unavailable Brent and DXY bias values previously fell through to manageable/supportive labels. They now render `N/A`.
- Missing Nifty EMA20 direction previously fell through to “below EMA20”; it now renders `N/A`.
- Missing USD/INR monthly change previously displayed “Stable”; it now renders `N/A`.
- Missing 1M/3M relative-strength values previously received positive (green) styling because null was coerced to zero; unavailable values now use neutral styling.
- Missing India VIX previously received a “Normal” label; it now renders `N/A`. The existing high-risk decision remains strictly >20; the normal/manageable label was aligned to the existing ≤20 branch without changing that decision.

## Source trace
- `server/swingRadarEngine.ts` maps absent fundamentals (including promoter pledge, ROCE, and debt/equity) to null.
- `src/types/trading.ts` defines these fields as nullable and Market Regime bias/direction includes explicit unavailable states.
- `src/components/SwingRadarView.tsx` contained the misleading null fallbacks corrected here.
- `src/utils/swingRadarLocalization.ts` contained a VIX normal label saying <17 although the UI's existing normal branch includes values through 20.

## Validation
- Exact null/unavailable branches and localized VIX labels are covered by this source audit.
- Full repository CI (typecheck, lint, regression tests, production build) must pass on the exact PR head before merge.
- Google AI Studio runtime remains user-verified after the merge and sync.
