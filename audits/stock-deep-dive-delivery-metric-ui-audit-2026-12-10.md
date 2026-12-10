# Stock Deep-Dive — Delivery Metric UI Audit (2026-12-10)

## Scope
UI display-integrity correction in the Stock Deep-Dive technical and delivery summary. No delivery classifier, A/B pass condition, scanner threshold, or stock-selection behavior changed.

## Findings
- The UI omitted `avgDeliv5D`, although the server computes it from the latest five valid EQ sessions and the A rule is based on that average being at least 60%.
- The UI label `Day>=60%` was ambiguous. The backing `dailyGt60Count` is counted across the 30-session diagnostic window, not only the latest trading day.
- The existing `rolling5dGt60Count` is the number of qualifying (>=60%) daily values in the latest five consecutive trading sessions; B passes only at 5/5.
- `valid30dSessions` provides the valid EQ-session coverage count for the 30-session diagnostic window.

## Fix
The Delivery Summary now displays:
- 5D average delivery percentage and the A >=60% threshold.
- Number of latest-five sessions at >=60%, with the B=5/5 rule made explicit.
- Number of >=60% days across the 30-session diagnostic window.
- Valid EQ sessions in the 30-session window.

## Validation
- Source mapping checked against `computeAverageDelivery5D` and `computeDeliveryCategoryAtSlice` in `server/deliveryClassifier.ts`.
- Existing A/B classification and all server-side calculations remain unchanged.
- Exact-head CI and focused audit checks must pass before merge.
- Google AI Studio is not connected; sync remains user-side after merge.
