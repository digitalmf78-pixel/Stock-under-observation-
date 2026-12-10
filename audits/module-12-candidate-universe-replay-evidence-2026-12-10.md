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
