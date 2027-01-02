# Stock Detail ATR and EMA unavailable-value display audit — 2026-12-11

## Scope
Source trace followed by two presentation-integrity fixes in Stock Detail. No scanner selection, scoring, setup, entry, stop, target, or risk rules were changed.

## Findings and fixes
1. Stock Detail's 30-day volatility chart previously calculated a short rolling arithmetic mean of up to 14 true ranges, including partial histories as short as two bars. The scanner's computeAtr14 requires 15 valid OHLC bars, uses the current bar's validated prevClose, seeds ATR with the arithmetic mean of 14 true ranges, and applies Wilder smoothing thereafter. Added src/utils/wilderAtr.ts and wired the chart to the same warm-up, input validation, and Wilder smoothing semantics. ATR-derived values remain unavailable until 15 valid bars exist; malformed history fails closed.
2. EMA21 Distance displayed N/A when null but selected the positive/green color by coalescing null to zero. Changed the unavailable state to neutral slate; positive and negative values retain their prior colors.

## Regression coverage
src/utils/wilderAtr.test.ts covers the 15-bar warm-up, 14-TR seed, Wilder recurrence, malformed OHLC, missing previous-close evidence, and invalid periods.

## Constraints preserved
No stock-selection rules, scanner formulas, BUY criteria, thresholds, score weights, position sizing, or backend indicator calculations changed. This is a Stock Detail UI consistency fix only.

## Verification
Pending exact-head CI on PR. Google AI Studio runtime verification is pending user sync and visual confirmation.

## 2 January 2027 — stock changes while detail and quote requests are pending

Stock Detail kept the previous summary while loading a new symbol. The quote could complete before the detail, so price presentation, action-plan inputs and the price-alert effect could pair the new price with the previous symbol. The view now matches each response to the selected symbol before combining them. A late callback associated with an earlier visit cannot start a detail reload for that visit. A response with the wrong detail symbol produces an error.

Bot and Gemini reports also validate the response symbol and ignore superseded completions. Stock Detail treats an external refresh as a change in the refresh counter for the current stock. Opening the next stock after a past reload no longer launches both the normal and forced quartet of detail, quote, news and catalyst requests.

A BEL-to-KIMS fixture exercises both response orders. A KIMS quote arriving before KIMS detail produces no price for BEL. KIMS detail arriving first uses its EOD close until its own quote arrives. The quote presentation, latest request and manual refresh suites passed 12 tests. The fixture uses synthetic prices. Deployed Studio navigation remains unverified.
