# AIMI Historical-Analogue Probability Engine v1

## Data availability audit (2026-12-29)

- The validated NSE delivery Bhavcopy archive currently retains **220 dated EQ-market files**, from **2026-02-05 through 2026-12-28** (about 83.5 MB in the repository tree).
- The retention workflow explicitly targets 220 validated sessions. This is a rolling archive, not a multi-year history.
- The repository also contains 242 data/signal_history/sessions JSON files from 2026-01-01 through 2026-12-24. These are not treated as a point-in-time training source: for example, the 2026-01-01 empty snapshot carries updatedAtUtc=2026-12-08, and the 2026-12-24 snapshot carries updatedAtUtc=2026-12-26. Their contents can be generated or refreshed after the represented EOD date.
- The archive reader retains already-valid local CSVs and downloads only absent/invalid files, so the validated file contents are stable once archived. The model still does not carry a per-row first-observed timestamp; it enforces a strict bar-date cutoff, not a separate source-ingestion-time availability audit.
- Therefore v1 trains only on validated historical NSE EQ Bhavcopy price/volume bars. It does not use historical Scanner snapshots, fundamentals, event/news labels, or mutable post-date fields.

## v1 estimator contract

- Model ID/version: AIMI_PRICE_HISTORICAL_ANALOGUE / 1.0.0.
- Target: probability that the close is above the as-of baseline close after exactly 1, 3, 5, 10, or 20 subsequent valid EQ bars. This is not benchmark outperformance, total return, return magnitude, or trade profitability.
- Features, calculated only from the preceding 60 and current EQ bars: 5/20/60-session price returns, distance from 21/44-session EMA, 20-session realized volatility, and recent-5 vs prior-20 volume ratio.
- Training samples are cross-sectional symbol/date observations. Each sample's full N-EQ-bar outcome window must be completed on or before the requested as-of session. Samples are spaced by max(5, requested horizon) EQ sessions per symbol; no future bar beyond the cutoff enters features, labels, scaling, or the training hash.
- Only unique, valid EQ bars are considered. The current feature window and each analogue feature/outcome window are quarantined when the existing corporate-action seam guard detects an unverified price discontinuity.
- Features are robust-scaled by median absolute deviation. The nearest 100 analogues are distance-weighted, capped at three selected samples per symbol, and shrunk toward a 50% prior. A Wilson-style 95% interval and effective sample size are returned.
- A probability is withheld unless at least 30 analogues and 10 distinct symbols remain after quality checks. PROVISIONAL is reserved for at least 100 selected analogues, 25 distinct symbols, and effective sample size at least 50; otherwise a permitted estimate remains LOW_SAMPLE.

## Safety and limitations

- The model is experimental, price-only, and not empirically calibrated. Its interval is a sampling diagnostic, not a guarantee.
- The rolling 220-session archive spans less than one full market cycle and may under-represent regimes, delisted securities, and rare events. It is not sufficient to claim long-run robustness.
- Price-only close outcomes ignore dividends and other cash distributions. No fundamental, corporate-news, geopolitical, sector-exposure, or Scanner eligibility input is inferred.
- Historical windows overlap and outcomes across symbols can share market-wide shocks; samples are not independent. To reduce same-symbol overlap, sample dates are at least five EQ sessions apart. Per-symbol caps reduce concentration but do not eliminate dependence.
- Missing or invalid histories, inadequate analogue breadth, duplicate/invalid EQ rows, and unverified price discontinuities fail closed. The service does not invent fallback probabilities.
- Forecasts are written to the existing append-only ledger with model/version, as-of date, training cutoff/hash, sample counts, effective sample size, 95% confidence interval, feature snapshot, limitations, counter-evidence, and invalidation conditions.
- The endpoint is admin-authenticated and request-driven. This is not a 24/7 forecast scheduler or proof of continuous worker availability.

## Verification scope

Regression coverage is added for deterministic output, future-data exclusion, inadequate cross-sectional breadth, discontinuity quarantine, 60-session feature lookback, and ledger integration. Exact-head CI and post-merge verification are required before this module is treated as complete.

No Scanner eligibility/ranking, T1/T2/T3, Delivery A/B, trading formulas, portfolio limits, existing Deep View behavior, or automated execution is changed.
