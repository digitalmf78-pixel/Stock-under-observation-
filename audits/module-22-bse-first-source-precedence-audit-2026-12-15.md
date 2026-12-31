# Module 22 — BSE-First Fundamental Source Precedence Audit

**Date:** 2026-12-15  
**Base:** `847860220318c00b9c0e05f5bdd8f0b303d99c1e`  
**Scope:** Verify whether the live fundamental refresh path follows the agreed BSE official-first, NSE XBRL fallback, Screener secondary order and whether cache short-circuiting can bypass the preferred source probe.  
**Disposition:** Audit only. No application code, data, scanner rules, thresholds, liquidity/delivery criteria, tiers, or trading rules changed. No live exchange requests were made.

## Executive finding

The inspected `fetchTrustedIndianFundamentals()` path does not implement a strict BSE-first retrieval/selection sequence. It fetches Screener first, then NSE XBRL, then BSE; chooses the desired reporting basis from Screener; and uses Screener data as the basis for some downstream precedence decisions. A cache early-return can also return an existing Screener-backed record without probing BSE when the NSE filing-attempt condition is already satisfied.

## Verified implementation findings

1. In `fetchTrustedIndianFundamentals()`, `fetchScreenerFullData(sym)` is awaited before NSE XBRL parsing and before `fetchBseOfficialData()`.
2. The preferred NSE filing is selected and parsed before the BSE request is made.
3. `desiredBasis` is initialized from `scr?.reportingBasis || 'UNKNOWN'`. Therefore the preferred filing and basis-match checks are influenced by the secondary Screener result rather than an independently verified official issuer/reporting-basis choice.
4. BSE is conditionally probed only after the Screener and NSE steps. Its probe condition is `forceBseProbe !== false || !scr || scr.epsCurr === null || scr.marketCapInr === null`; an explicit `forceBseProbe: false` can skip BSE when Screener has EPS and market cap.
5. The cache short-circuit checks cache age, presence of a Screener source label, and whether an unattempted NSE filing exists. It does not independently require a recent BSE official filing probe before returning the cached record.
6. When building the merged payload, `primaryBasis` prefers Screener's basis first, then NSE XBRL, then BSE filing basis. This is inconsistent with a BSE-first official-source policy.
7. The inspected BSE API parser currently extracts EPS/period and quote/result-date context; it does not provide the full quarterly P&L series. This limitation was already documented in Module 18 and is not re-counted as a new finding here.

## User-impact / trust risk

A stock can retain a Screener-derived basis and secondary-source values while the official BSE probe is skipped or delayed. The source list may include BSE when available, but the refresh orchestration and basis precedence do not enforce the agreed BSE-first policy. This does not prove every cached profile is wrong; it means the source-order requirement is not guaranteed by this code path.

## Required remediation contract (not implemented)

1. Make BSE official filing retrieval the first official source attempt for each eligible symbol, using validated issuer mapping.
2. If BSE has no usable official filing data, fall back to NSE XBRL; use Screener only as explicitly labelled secondary fallback.
3. Determine reporting basis from official filing metadata where available; do not let a secondary provider silently dictate official-source selection.
4. Ensure cache freshness/short-circuit rules do not suppress a required BSE probe. Persist last BSE attempt time, outcome, and filing period/source identity so retries are controlled and observable.
5. Keep quote/market-cap data distinct from official financial-statement evidence; BSE quote success must not count as a successful filing refresh.
6. Add deterministic offline tests for BSE-first call order, BSE unavailable → NSE fallback, both official sources unavailable → secondary-only label, explicit probe-disable behaviour, and cache-hit re-probe requirements.
7. Preserve missing values as missing; do not fabricate quarterly metrics. Full P&L extraction remains a separate known gap from Module 18.

## Acceptance criteria

- BSE official filing is attempted first for every eligible refresh, unless an explicit, visible policy exception is recorded.
- NSE XBRL is used only as fallback when BSE filing data is unavailable or unusable.
- Screener values remain secondary and cannot determine official-source verification or silently override official reporting-basis metadata.
- Cache status exposes when BSE was last attempted and whether the result was a filing, quote-only, unavailable, or failed.
- Tests prove call order, fallback and cache behaviour without live network access.

## Audit result

**FAIL — agreed BSE-first source policy is not enforced by the current refresh orchestration.** The code fetches Screener and NSE XBRL before BSE, derives desired basis from Screener, and allows cache/option paths to bypass the BSE probe. This is an audit finding only; no fix has been applied.
