# Module 12 — candidate-universe replay evidence checkpoint (2026-12-10)

## Scope
Read-only evidence inventory following the user's acceptance of the two selected-series T3 removals. This is not a production-code change and does not alter any scanner threshold, stock-selection rule, score, ranking, or filter.

## Accepted core-tier impact
The exact-head same-archive diagnostic already recorded in this ledger compared 2,616 symbols in the core `classifySwingTier` replay. It found exactly two `TIER_3_RVOL_WATCH -> NONE` transitions:
- PROZONER — latest series BE; old mixed-series RVOL 2.2678x, selected-series RVOL unavailable; old turnover ₹1.7379 Cr, selected-series turnover ₹0.5991 Cr.
- ENNATURE — latest series EQ; old mixed-series RVOL 3.9206x, selected-series RVOL unavailable; old turnover ₹3.8359 Cr, selected-series turnover ₹3.2963 Cr.

**User decision (2026-12-10): ACCEPTED.** These two T3 removals are accepted as source-provenance outcomes. They do not authorize any threshold or selection-rule change.

## Checked-in snapshot inventory
Inspected current `main` data files:
- `data/signal_history/sessions/2026-12-08.json`: 347 saved signal records.
- Its `.bak` file: also 347 records and the same symbol set, but 56 symbol rows differ from the current file. The backup is therefore not a clean, paired pre-change baseline; treating it as the old mixed-series snapshot would be invalid.
- `data/research/t1_t2_daily_snapshots.json`: 17 rows for 2026-12-08.
- Its `.bak` file: the same 17 rows for 2026-12-08. It is a current T1/T2 subset, not a full candidate-universe old/new pair.
- The 2026-12-09 and 2026-12-10 signal-session files and backups likewise do not provide a verified paired pre-change full-pipeline snapshot.

## Finding
The repository contains useful persisted signal and T1/T2 snapshots, but the checked-in artifacts do **not** contain a validated before/after pair for every Mainboard security across all required stages. The 347 saved signal rows are not the complete 2,644-symbol Mainboard universe. The existing same-archive diagnostic is intentionally limited to RVOL/turnover and the core tier classifier; it does not reconstruct Delivery A/B route, complete screener rows, fundamental hard gates, sector/ranking stages, or the final T1/T2 shortlist.

Consequently, no defensible full-universe add/remove counts or stage-by-stage transition totals can be reported from these files. The full candidate-universe impact gate remains OPEN. Do not substitute the `.bak` files as historical baseline snapshots or infer missing stages from the saved signal subset.

## Next valid path
A full replay requires a reproducible same-head run that computes both old mixed-series and selected-series variants from the same complete raw inputs, toggling only the series-row selection boundary, then records per-stage counts and symbol-level deltas for:
1. verified EQ Mainboard universe and screener-row availability;
2. Delivery A/B and delivery-quantity ratio;
3. RVOL and liquidity;
4. EMA21/RSI14 and tier;
5. fundamental hard gate;
6. sector/ranking;
7. final T1/T2 shortlist.

If exact same-input replay cannot be run in the available environment, the gate must remain OPEN; do not manufacture numbers.

## Integrity
- No source code, archived market data, thresholds, scoring, ranking, selection logic, or runtime settings changed.
- No workflow was dispatched.
- Google AI Studio was not synced.
- Do not repeat the already-completed Dashboard Reload checks or the exact-head core-tier replay unless relevant inputs/source change or a regression appears.

**Status: TWO CORE T3 REMOVALS ACCEPTED; FULL CANDIDATE-UNIVERSE NUMERICAL REPLAY STILL OPEN.**


## Additional read-only code comparison — Delivery Quantity Ratio series isolation (2026-12-10)

Compared `server/deliveryClassifier.ts` at baseline `4981c7fb5dcf4cd1c853d0d39132567d19768158` with current `main`. The delivery quantity classifier and ratio evaluator are materially unchanged across these refs; the series-isolation behavior predates this replay checkpoint.

Verified current production path:
- `parseBhavcopyFileIntoHistory()` creates each `DailyBhavRow` with its parsed `series` field and passes that history into `computeDeliveryQuantityRatio()`.
- Same-symbol/same-date ingestion keeps the EQ row over a non-EQ row; duplicate EQ rows are compared, and materially conflicting EQ duplicates invalidate the daily record. The per-symbol history therefore carries the selected daily series rather than a raw mixed list of same-day board rows.
- `classifyDeliveryQuantityRow()` accepts only EQ as a valid delivery-quantity observation. BE/BZ/SM/unknown rows become `UNKNOWN`; explicit series conflict becomes `CORRUPT`. Such rows do not enter the baseline sample.
- The evaluator uses the prior NSE session calendar, requires minimum active observations and 75% row presence, and returns a null ratio for insufficient/corrupt evidence rather than filling missing or non-EQ sessions with zero.

Regression coverage in `server/deliveryClassifier.test.ts` includes:
- Non-EQ BE rows excluded from the EQ baseline while valid EQ observations still produce the expected ratio.
- Same-date EQ/BE duplicate evidence rejected as `CORRUPT_DATA`.
- Missing total traded volume and insufficient EQ coverage fail closed.

**Finding:** No Delivery Quantity Ratio series-contamination defect was established in the inspected production path. The absence of an explicit pre-filter at the call site is intentional/covered by the downstream classifier and ingestion's one-row-per-symbol/session handling. No production change is indicated by this check.

Related existing coverage: `server/technicalIndicators.test.ts` independently verifies selected-series RVOL isolation and EQ turnover isolation from interleaved BE/BZ rows. The current full CI #996 previously passed on the audit-ledger head; this read-only inspection did not modify code and does not itself constitute a new test run.

**Boundary:** This closes only the Delivery Quantity Ratio code-level provenance subcheck. It does not supply the missing full-universe paired raw-data replay, does not close the full candidate-universe impact gate, and does not close Google AI Studio runtime Reload/archive correlation.
