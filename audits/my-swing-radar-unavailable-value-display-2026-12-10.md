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

## 30 December 2026 — live shortlist quotes and projected RVOL

The shortlist accepted any available price, including cached or expired quotes, and estimated the volume baseline by dividing 20-session turnover by the latest price. With volume but no baseline, the utility displayed “Normal Pace”.

- The Radar cards and local price alerts now validate the symbol, exchange observation time, provider freshness flag and current session. The open page rechecks stored observations every 30 seconds and on visibility changes. Only current pre-open indications are eligible for the pre-open display. An expired quote falls back to the displayed EOD price.
- The projected RVOL uses observed share volume and the time of the quote. The denominator is the mean of all 20 completed NSE sessions through the immediately preceding EOD for the same series. A missing session, conflicting volume or stale archive makes the baseline unavailable. A genuine zero volume remains a measured value.
- Focused tests cover expiry, the pre-open boundary, missing volume, zero volume, missing baseline, duplicate-date conflicts and series isolation. Scope is the My Swing Radar shortlist. Published UI verification after Studio sync remains open.

## 31 December 2026 — Live EMA Candle Tracker volume confirmation

The Live EMA tracker and its panel had independent EOD fallbacks. Missing quote volume could be replaced by the previous Bhavcopy volume, and a missing projection could be replaced by the previous EOD RVOL in both scoring and display. The denominator could also be inferred from rounded RVOL or rupee turnover.

The tracker now uses measured share volume for the same series over the 20 market sessions immediately before the quote date. A session already archived for the quote date is excluded. Open-session pacing uses the observation time. A closing snapshot needs a timestamp at or after the regular close for full-session volume confirmation. Missing evidence leaves the volume check at WAIT_VOLUME. A reported zero remains measurable.

Regression coverage includes missing, invalid and zero volume, missing baseline, an expired tick, an incomplete closing snapshot, and the prior-session window. The local dependency set lacked drizzle-orm, so the exact-head GitHub CI is the verification source. Published Studio behaviour remains unverified.

## 2 January 2027 — partial live quote responses

One missing symbol in a quote response previously discarded its entire batch and stopped requests for the remaining Radar rows. The view now retains each matching symbol, marks missing or mismatched quotes as unavailable, and continues to later batches after a request failure. Each affected row shows its EOD fallback. The last-check time identifies the request time. Changing filters or refreshing the Radar cancels outstanding quote work.

The regression fixture requested 101 symbols across three batches, injected a partial response and a failed middle request, and retained both valid quotes, including the last symbol. A second fixture cancelled the first request and verified that no obsolete rows or later requests were published.
