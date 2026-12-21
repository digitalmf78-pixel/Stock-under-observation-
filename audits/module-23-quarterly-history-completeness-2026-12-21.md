# Module 23 — Quarterly Fundamental History Completeness Audit (2026-12-21)

## Scope
Audit only the completeness predicate used by the weekday Fundamental Vault refresh queue. Preserve the existing stock scanner, T1/T2/T3 selection, scoring, delivery A/B, risk vetoes, position limits, and all trading rules. This PR is documentation-only; no application code or data is changed.

## Files inspected on `main` at `35d6d14b4110a5c64de81e491d5324c2e75bae12`
- `server/weekdayFundamentals.ts`
- `server/weekdayFundamentals.test.ts`
- `src/types/trading.ts`
- `scripts/sync-fundamental-vault.ts`
- `server/fundamentalAudit.ts`

## Finding 23.1 — Refresh predicate can call a quarter history complete while three requested metrics are absent

`QuarterlyFinancialPoint` defines five distinct quarterly values:
- `salesCr`
- `operatingProfitCr`
- `opmPct`
- `netProfitCr`
- `eps`

However, `needsFundamentalRefresh()` only validates finite `eps` and `netProfitCr` for each of the latest four quarter rows, along with basis consistency and adjacent quarter dates. It does not require `salesCr`, `operatingProfitCr`, or `opmPct`.

The current test fixture in `server/weekdayFundamentals.test.ts` proves the gap: its `complete()` profile creates four quarter rows containing only `period`, `eps`, `netProfitCr`, and `basis` (the other three metrics are absent), then asserts `needsFundamentalRefresh(f, []) === false`.

The weekday sync path calls this predicate when selecting targets in `scripts/sync-fundamental-vault.ts`. Therefore, a profile with four adjacent quarters but missing Sales, Operating Profit, and OPM can be omitted from the weekday refresh queue as already complete. This is a real mismatch with the requested quarterly data coverage, not a reason to relax any stock-selection rule.

**Impact:** the app may show a four-quarter history while the three missing quarterly metrics remain unavailable; the scheduler may not retry those stocks solely because those fields are absent.

## Finding 23.2 — Four quarters are hard-required even when only three can be obtained

The same predicate returns refresh-required when fewer than four quarter rows exist. The accepted product requirement is four quarters preferred, but three latest quarters are acceptable when a fourth quarter cannot be obtained from the supported sources. The current predicate does not encode this fallback policy or distinguish "three complete quarters and no fourth filing available" from "incomplete quarter data".

**Impact:** a stock with three fully evidenced latest quarters can remain perpetually refresh-eligible even when no fourth quarter is available. This can consume limited refresh capacity repeatedly. This is a scheduler-policy mismatch; it must not be addressed by inventing a fourth quarter or weakening source verification.

## Required remediation criteria (not implemented in this PR)
1. Validate each of the five requested metrics independently for each accepted quarter: Sales, Operating Profit, OPM, Net Profit, and EPS.
2. A missing metric must keep that symbol refresh-eligible; a non-null value alone is not proof of official verification. Preserve per-metric source, filing, period, unit, basis, and calculation evidence rules already established by earlier audits.
3. OPM may be calculated only from same-quarter, same-basis Sales and Operating Profit with a documented calculation basis; otherwise keep it missing.
4. Accept the latest four consecutive quarters when available. If a fourth quarter is genuinely unavailable after the configured source/fallback attempts, allow three consecutive complete quarters to satisfy the history-depth requirement. Do not fabricate periods or values.
5. Add tests for: four rows with only EPS/Net Profit (must refresh); each of the other three metrics missing individually (must refresh); all five present for four adjacent quarters (no refresh absent a newer filing); three fully complete adjacent quarters with no newer filing (accepted per policy); three quarters with a missing metric (must refresh); basis mismatch/gap/new filing (must refresh).
6. Ensure target selection and persisted attempt/backoff behavior do not starve other eligible symbols or retry unavailable fourth-quarter data endlessly.
7. Do not change scanner eligibility, fundamental thresholds, scoring, ranking, T1/T2/T3, delivery A/B, risk vetoes, or trade rules.

## Disposition
**AUDIT FAIL — refresh completeness does not match the five-metric / 3-or-4-quarter requirement.**

This is a code-level audit finding backed by the current predicate and its existing test fixture. It does not prove which live symbols currently have missing fields; a runtime coverage report is still required. This PR intentionally records the finding only. No code fix, live provider request, or Google AI Studio deployment verification is performed here.
