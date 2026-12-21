# Module 24 — Fundamental Vault ₹5 Cr liquidity floor

Date: 2026-12-21
Base: `0039f2be1b76e575a6543813795f87638ef12365`

## Finding
- `server/fundamentalVault.ts` defined `DEFAULT_LIQUID_MIN_TURNOVER_CR = 3.0`.
- `selectLiquidSwingUniverse()` applies that default whenever callers omit `minAvgTurnoverCr`.
- The Fundamental Vault summary, liquid-vault target selection, eligibility checks, and `/api/fundamentals/vault` / `/api/fundamentals/sync-vault` paths ultimately use this selector. With no explicit request override, the fundamental universe therefore admitted 20-day average turnover from ₹3 Cr, below the user's stated ₹5 Cr minimum.
- The existing test explicitly supplied ₹3 Cr and therefore did not protect the default behavior.

## Fix
- Raise only the Fundamental Vault selector's default turnover floor from ₹3 Cr to ₹5 Cr.
- Keep explicit `minAvgTurnoverCr` overrides supported.
- Do not modify the separate scanner liquidity tiers / thresholds (₹1.5 Cr, ₹3 Cr MODERATE, ₹10 Cr STRONG), stock-selection scoring, T1/T2/T3, Delivery A/B, or trading rules.

## Regression coverage
- Added a default-path test: ₹4.9 Cr is excluded and ₹5 Cr is included.
- Retained explicit ₹3 Cr override coverage to prove caller-supplied settings still work.

## Verification
- Code change is isolated to Fundamental Vault universe selection and its tests.
- Await exact-head CI before merge.
