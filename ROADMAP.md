# Stock-Under-Observation (NSE V8 Swing & Institutional Research) — Master Roadmap

**Last Updated:** 2026-12-08
**Goal:** Build one calm, high-conviction **Techno-Fundamental Swing Trading System** (Large Cap, Mid Cap & Liquid Small Cap) for non-daily swing entries (`2–6 weeks`), using **100% Free Data**, **Zero Paid APIs**, **Zero Fabrication (`N/A` / `WAIT_FOR_DATA` when missing)**, and **Zero Auto-Trading**.

> **Strict Separation Rule:** Keep **ECMS** (`server/geminiResearch.ts` -> `runEcmsGeminiResearch`, `POST /api/ecms/gemini-research`, and ECMS UI flows) completely isolated and untouched across all phases.

---

## Current Baseline Snapshot (Verified 2026-12-08)

- **Bhavcopy Archive (`data/cache/delivery/`):** 229 continuous NSE sessions (`2026-01-01` -> `2026-12-07`), `dataContinuityStatus: "COMPLETE"`.
- **Security Master (`data/inputs/nse_security_master.json`):** 3,029 records (`2,651` EQ/Mainboard, `368` ETF, `4` REIT, `6` InvIT).
- **Bulk/Block Cache (`data/research/bulk_block_deals_30d.json`):** 2,609 deals (`2,598` NSE `VERIFIED`, `12` BSE `UNVERIFIED`).
- **Fundamentals Cache (`data/research/`):** `indian_fundamentals_cache.json` has 729 symbols; `live_fundamental_overrides.json` has 3,022 keys (`1,890` `nextEarningsDate` — all `ESTIMATED`, `0` `OFFICIAL`).
- **Build Health:** `npm run typecheck`, `npm run lint`, `npm run build` PASS.
- **Test Health (`npm test`):** `360 passed, 10 failed, 1 skipped` (371 total across 71 suites).

---

## Phase 1: Foundation & Audit Bug Fixes (100% Green Baseline)

Fix all existing logic/test regressions before building new features:

1. **Off-Calendar Date Order-of-Checks Bug (2 tests)**
   - `server/deliveryClassifier.ts` (`evaluateDeliveryQuantityRatio`, lines ~782–783)
   - `server/technicalIndicators.ts` (`calculateMarketAlignedLatestRvol`, lines ~517–518)
   - **Fix:** Validate `sessionSet.has(row.date)` **before** `if (row.date > asOfDate) continue;` so future off-calendar dates fail closed (`CORRUPT_DATA` / `null`).
2. **Delivery Baseline Coverage Rule Alignment (3 tests)**
   - `server/deliveryClassifier.ts` (`evaluateDeliveryQuantityRatio`, line ~943) vs `deliveryClassifier.test.ts:391`, `volumeTurnoverDelivery.test.ts:204, 598`.
   - **Fix:** Align the active-session minimum vs 75% coverage gate consistently across code and tests.
3. **`funnelClassifier.ts` vs `funnelClassifier.test.ts` Alignment (5 tests)**
   - `server/funnelClassifier.ts` & `server/funnelClassifier.test.ts` (lines 137, 285–307, 446, 461–484, 518):
   - Align optional-symbol handling, `B_ONLY` / `NaN` fallback behavior (`NONE` vs `TIER_3_RVOL_WATCH`), and `BE`/`BZ` inclusion in `step2Flow`.
4. **Eliminate Cross-Module `B_ONLY` Drift**
   - Unify `isDeliveryAB` (`server/deliveryClassifier.ts:32`) and callers (`server/institutionalFootprintStore.ts`, `server.ts:365,434,512`, `server/accumulationClassifier.ts`, `server/swingBotEngine.ts`, `server/backtester.ts`, `server/catalystFetcher.ts`) with `isDeliveryABCategory` (`A_AND_B` | `A_ONLY` only).
5. **Institutional Footprint & Pipeline Consistency**
   - Remove the 500-deal cap (`getAllBulkBlockDeals30D` in `server/catalystFetcher.ts:1150` / `server/institutionalFootprintStore.ts:194`) so all ~2,600+ verified 30D NSE deals match accurately.
   - Align `/api/institutional-footprint/scan` & `/refresh-fundamentals` selection gates (`server.ts` vs `institutionalFootprintStore.ts`).
   - Pass `marketSessionDates` & `untrustedArchiveSessionDates` into `evaluateVolumeProfile` (`server/institutionalFootprintEngine.ts:620, 1359`) and `unavailableSessionDates` into `computeDeliveryQuantityRatio` (`server/nsePipeline.ts:3058`).
   - Fix `server/dataStoragePersistence.test.ts:260` singleton/cwd isolation so the 200-EMA test doesn't skip when 229 sessions are cached.

**Phase 1 Exit Gate:** `npm test` (0 failures), `npm run typecheck`, `npm run lint`, `npm run build` all pass.

---

## Phase 2: Free Bulk "Strong Fundamental Vault" (~500 Liquid Stocks)

Solve incomplete fundamentals without paid APIs or Screener.in rate-limit bans:

1. **Liquidity Pre-Filter (Cut 2,650 -> ~500 Real Swing Stocks):**
   - Filter NSE `EQ` symbols with `20D Average/Median Turnover >= ₹3 Cr` (excludes illiquid micro-caps and T2T).
2. **Fast Bulk Sourcing Strategy (100% Free):**
   - **Source A — Bulk Screener Query Seed (`Screener.in` public paginated screen tables):** Fetch multi-stock fundamental tables (~25–50 stocks per page, ~15–20 requests total instead of 2,650 individual scrapes) to quickly identify the **Strong Fundamental Pool** (`ROE`, `ROCE`, `D/E`, `Profit/Sales Growth`, `Mcap`).
   - **Source B — Deep Verification (`screener-india` + `NSE XBRL` + `BSE Official`):** Fetch full 4Q quarterly history, Operating Cash Flow, Interest Coverage, Promoter Pledge %, and FII/DII/MF shareholding (`MF` kept distinct as a subset of `DII`) ONLY for the ~450–600 liquid swing stocks using polite rate-limited batches + weekly/nightly GitHub Actions sync (`.github/workflows/fundamentals-sync.yml` committing to `data/research/indian_fundamentals_cache.json`).
   - **Source C — Official Result Dates (`nse-bse-api` Event Calendar):** Pull bulk upcoming Board Meeting / Result Dates from NSE/BSE event calendar in 1–2 calls so `nextEarningsDate` gets verified `OFFICIAL` dates instead of relying purely on Yahoo `ESTIMATED`.
3. **Sector-Aware Strong Fundamental Gate:**
   - **Non-Financial Companies:** `ROE >= 12%`, `ROCE >= 15%`, `Debt/Equity <= 0.7–1.0`, `Interest Coverage >= 3`, `Positive Operating Cash Flow`, `4Q Sales/Profit Positive or Accelerating`, `Promoter Pledge <= 10%`.
   - **Banks / NBFCs:** Exempt from industrial `Debt/Equity` & `ROCE` penalties; evaluate `ROE >= 12%`, `PAT/Revenue Growth > 0%`, `Valuation sanity`.
   - Quarantine stale/unverified Yahoo-only overrides (`isYahooFundamentalSourceLabel`) from pretending to be verified Indian filings.

---

## Phase 3: Unified "My Swing Radar" Engine (1 Screen, Zero Daily Noise)

Consolidate existing V8, U-Turn Bottom, Pullback, Institutional Footprint, and Upcoming Results into **one calm Swing Radar** view (keeping all legacy tabs intact):

1. **Layer 1 — Live Market Regime Banner (Top of Radar):**
   - Connect `server/openMacroNewsEngine.ts` (`India VIX`, `Brent Crude`, `USD/INR`, `DXY`, `NIFTY 50 Trend`, `EMA21/200 Breadth`, `FII/DII Net`) directly to the top of the Swing Radar.
   - Clear Verdict: **`DEPLOY`** vs **`CAUTION (50% Size)`** vs **`HARD STOP / STAY IN CASH`**.
   - **Geopolitical News Impact Rules:** Map `GEOPOLITICAL` (`war|tension|missile|sanction|tariff|middle east`) + commodity spikes directly to NSE sectors (**Headwind:** Aviation, Paints, Tyres, OMC, Chemicals; **Tailwind/Defensive:** Defence, Oil Exploration, IT/Pharma on INR fall).
2. **Layer 2 — Quality + Liquidity Gate:**
   - Only Liquid `EQ` stocks passing Strong Fundamental rules enter the active radar (weak/loss-making stocks filtered out automatically).
   - Cap filter included: **`ALL` | `LARGE_CAP` (>=20k Cr) | `MID_CAP` (5k–20k Cr) | `SMALL_CAP` (<5k Cr)**.
3. **Layer 3 — 3 Actionable Swing Entry Setups (Not Every Day — 0 to 10 Stocks):**
   - **Setup A — `U-TURN BOTTOM`:** `evaluateUTurnConfirmation` (`CONFIRMED_SUPPORT` / `ACTIVE_TRIGGER`) + Bullish Reclaim Candle + `Delivery >= 55–60%` or `RVOL >= 1.3x` (ONLY on Strong Fundamental stocks; block falling-knife/bad-news stocks).
   - **Setup B — `PULLBACK IN UPTREND`:** `Close > EMA44`, `EMA21 > EMA44`, NOT `OVEREXTENDED_CHASE`, quiet volume pullback into `EMA21/44` support + `Delivery A/B` (`A_ONLY` / `A_AND_B`) + `DelivQtyRatio >= 1.2x`.
   - **Setup C — `TIGHT BASE BREAKOUT`:** Low-volatility consolidation / volume dry-up breaking above 25D/35D resistance with **Burst Volume (`RVOL >= 1.5x`) + High Delivery (`A_ONLY`/`A_AND_B` or `>=55%`) + Strong Candle Close (`CLV >= 0.65`)**.
4. **Layer 4 — Upcoming Result, Announcement & News Guardrails:**
   - **Upcoming Result `1–5 days`:** Flag ⚠️ `RESULT RISK WAIT` (prevents pre-earnings gap-down trap).
   - **Upcoming Result `10–45 days` + Positive 4Q:** Flag 🔥 `PRE-RESULT TAILWIND`.
   - **BSE Announcements & RSS News:** `Order Win / Capex / Expansion` -> Positive Catalyst badge; `SEBI Notice / Auditor Resignation / Fraud / Pledge` -> Auto Red-Flag Block/Warning.
5. **Layer 5 — Exact Trade Plan:**
   - `Entry Zone`, `Stop Loss` (Swing Low / `1.5× ATR`), `Target 1 (1:2)`, `Target 2 (1:3)`, and `1% Portfolio Risk` suggested quantity.

---

## Phase 4: Shortlist-Only Live Quotes, Chart Upgrades & Seasonality

1. **Shortlist-Only Live Polling (Zero Universe Rate-Limit):**
   - Keep the **2,650-stock Screener purely EOD Bhavcopy** (zero daytime noise/polling).
   - Poll **Live Quotes (`nse-bse-api` via `/api/stocks/live-quotes`) ONLY for the 5–20 Shortlisted Swing Stocks** during `09:15–15:30 IST`:
     - Show **Live LTP**, **Live Zone Status** (`BUY IN ZONE` / `WAIT PULLBACK` / `DO NOT CHASE`), **Time-Adjusted Volume Pace** (projected full-day RVOL vs 20D avg), and **Today News / Geopolitical Impact** (`Triggering with Hold` vs `Gap-Up Fade`).
     - Confirm final **EOD Delivery %** once Bhavcopy arrives (~18:00 IST).
2. **`BhavcopyCandlestickChart.tsx` Visual Upgrades:**
   - Add **Synced Sub-Panes** below candlesticks: **Delivery % bars (`>=60%` highlighted)** + **RVOL / Volume Burst** synchronized on the same crosshair.
   - Plot **25D/35D Resistance Line**, **Volume Profile POC**, **U-Turn / Higher-Low Support Pivots**, **EMA21×44 Cross**, and **RSI Divergence pins** alongside Entry/SL/T1/T2.
   - Add **Daily / Weekly toggle** and **Monthly Seasonality Heatmap** (Win % & Avg Return Jan–Dec, shown **strictly when `>= 3–5 years`** of verified history exists; otherwise `Insufficient Multi-Year History`).

---

## Phase 5: Free AI Sanity Auditor (Final Top 5–10 Picks Only)

Use existing `GEMINI_API_KEY` + Google Search Grounding strictly **after** deterministic filtering (max 5–10 shortlisted stocks, 24h disk cache):

1. **1-Click "AI Red-Flag & Manipulation Auditor":**
   - Searches for hidden SEBI/ED/IT notices, auditor exits, promoter governance issues, ASM/GSM surveillance, or operator risk in `Hinglish` | `हिंदी` | `English`.
2. **BSE Announcement / Order-Win Extractor:**
   - Extracts real ₹ Cr order value, % of Market Cap, execution timeline, and margin impact from official BSE announcement text.

---

## Execution Order Checklist
- [x] **Phase 1:** Fix 10 failing tests, `B_ONLY` drift, 500-deal truncation, and Footprint alignments (`371/371` tests, `typecheck`, `lint`, `build` green).
- [x] **Phase 2:** Build Liquidity-first (~500 stocks) Bulk Screener + XBRL/BSE Fundamental Collector + Official NSE/BSE Result Calendar sync + Bank/NBFC rules (`378/378` tests green).
- [x] **Phase 3:** Build Unified `My Swing Radar` API + UI integrating Fundamentals, `U-Turn`, `Pullback`, `Base Breakout`, `Upcoming Results`, `News/Geopolitical Regime`, and `Trade Plans` (`384/384` tests, `compile_applet`, `lint_applet` green).
- [x] **Phase 4:** Wire Shortlist-only Live Quotes + Time-Normalized Volume Pace + Chart Delivery/Resistance/Seasonality overlays (`typecheck`, `compile_applet`, `lint_applet` green).
- [x] **Phase 5:** Add Top-10 Cached AI Red-Flag & Announcement Summarizer (`typecheck`, `compile_applet`, `lint_applet` green).
