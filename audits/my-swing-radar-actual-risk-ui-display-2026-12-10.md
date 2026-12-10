# My Swing Radar — Actual Risk UI Display Audit (2026-12-10)

## Scope
UI-only display integrity follow-up for the existing Swing Radar trade-plan card. No strategy, stock-selection, score, threshold, stop/target formula, or sizing rule changed.

## Finding
The engine calculates `maxRiskInr` as the actual position risk (suggested quantity × risk per share). In the Swing Radar card, when the regime sizing multiplier was below 1, the explanatory line showed only the base-to-scaled quantity transition and hid the calculated actual ₹ risk. With a zero multiplier, it showed only the cash-protection note.

## Fix
The quantity card now displays `Actual Risk ₹...` whenever `maxRiskInr` is available, and separately appends the existing cash-protection or regime-scaling annotation. The risk-budget percentage, quantity, multiplier, and all engine formulas are unchanged.

## Validation
- Source comparison: engine's `maxRiskInr` field is wired to the UI actual-risk label.
- Existing engine test suite and repository CI are required to pass on the exact PR head before merge.
- Google AI Studio is not connected; user must sync GitHub after merge and verify the UI there.
