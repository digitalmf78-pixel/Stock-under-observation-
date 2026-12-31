# AI Brain / Silent Brain Coordinator — Consolidated Audit Register

Audit base: `main` at `b71e1e29455baf183ff0219ca332b7b7ba9464e2` (2026-12-31).
Scope: Silent Brain Coordinator, immutable Forecast Context projection, Brain Departments, Advisor Brain Diagnostics, Brain API/cache persistence, and existing Brain Watch orchestration.
Guardrails: read-only research only; no Scanner selection/ranking, T1/T2/T3, Delivery A/B, trading formula, portfolio, Deep View, or auto-order changes.

## Confirmed code findings

| ID | Severity | Location | Root cause / impact | Required remediation | Regression evidence |
|---|---|---|---|---|---|
| AIMI-BRAIN-01 | HIGH | `server/agentBrainForecastContext.ts`, `server/agentForecastLedger.ts` | The bounded 10,000-event scan started at offset 0 while ledger events are chronological, so recent forecasts/lifecycle events could be omitted. | Read one validated snapshot and scan the newest bounded tail; retain PARTIAL when older events are omitted. | Latest-event selection and bounded-snapshot test. |
| AIMI-BRAIN-02 | MEDIUM | `server/agentBrainForecastContext.ts`, `server/brainCoordinator.ts` | The 60-symbol cap silently dropped additional Scanner Logbook symbols; the coordinator's cached fast path also sliced to 60 before the builder could mark PARTIAL. | Pass the complete symbol set through both normal and cached paths; builder marks PARTIAL/truncated and states exact bounded coverage. | 61-symbol builder truncation and coordinator normalization tests. |
| AIMI-BRAIN-03 | HIGH | `server/agentBrainForecastContext.ts` | Evidence with no URL could retain OFFICIAL_PRIMARY; a simple HTTPS prefix check also accepted malformed or credential-bearing URLs. | Parse and require a valid HTTPS URL with hostname, no embedded credentials, <=2048 chars, and non-conflicting canonical verification; otherwise UNVERIFIED/UNKNOWN. | Missing URL, malformed URL, HTTP URL, credential URL, and oversized URL tests. |
| AIMI-BRAIN-04 | MEDIUM | `server/agentBrainForecastContext.ts`, `server/agentForecastLedger.ts` | Each 500-event page called `ledger.list()`, which rereads and reparses the complete ledger; up to 20 page reads plus calibration read per context build. | Use one read-only ledger snapshot for the bounded event projection. | Snapshot-read count test; paged list must not be called. |
| AIMI-BRAIN-05 | HIGH | `.github/workflows/brain-watch.yml`, `server/brainCoordinator.ts` | Scheduled 08:00/16:00 runs do not request a forced report; same-session cache can return the prior brief without refreshing current inputs or Gemini synthesis. | Use explicit report-cycle semantics or force each approved daily cycle. Do not enable GitHub runtime scheduling under the current source-only GitHub policy without user approval. | Schedule integration test remains pending. |
| AIMI-BRAIN-06 | MEDIUM | `server/brainCoordinator.ts`, `scripts/run-brain-watch.mjs` | `--no-telegram` disabled only Telegram; the 6-hour risk refresh still invoked Gemini and was not a lightweight data-watch cycle. | Skip Gemini synthesis during `refreshRiskWatch`; keep deterministic research output. | Gemini mock must receive zero calls during risk refresh. |
| AIMI-BRAIN-07 | HIGH | `server/brainCoordinator.ts` | Any non-empty Gemini `output_text` was persisted without post-generation validation; prompt instructions alone cannot prevent invented numbers. | Reject malformed/oversized prose and numeric claims absent from typed quantitative evidence fields; never mine dates, URLs, symbols, or IDs. Retain deterministic fallback. Semantic/qualitative truth still needs a stronger structured-claim design. | Unsupported numeric claim fallback and numeric-looking date/URL/identifier rejection tests. |
| AIMI-BRAIN-08 | HIGH | `server/brainDiagnostics.ts`, `server/aiAdvisorAgent.ts` | Advisor history can contain non-EQ series, but Brain Diagnostics filtered only date/close and could use BE/BZ/other rows in EMA/structure calculations. | Restrict PIT diagnostic history to validated EQ bars. | Mixed EQ/BE history regression test. |
| AIMI-BRAIN-09 | HIGH | `server.ts`, `server/brainCoordinator.ts` | `GET /api/brain/brief` hydrated SQL only when local session date was null; an older but valid local brief prevented a newer durable SQL brief from being restored. | Compare SQL/local freshness on a bounded per-app cadence regardless of local session presence. | Hydration gate helper test with a non-null local brief. |
| AIMI-BRAIN-10 | MEDIUM | `server.ts` EOD dispatch | Automatic EOD Brain dispatch swallowed failures with `.catch(() => undefined)`, hiding background failure from logs. | Log a bounded error and force refresh on the EOD data-change dispatch. | Static runtime-caller regression assertion. |
| AIMI-BRAIN-11 | MEDIUM | `server/brainDepartments.ts` `runSectorWatchDesk` | The first and last four entries were selected independently, so with fewer than eight sectors the same sector could appear as both leading and lagging, creating contradictory duplicate classification. | Keep the lagging list disjoint from the leading list while retaining a maximum of four items in each. | Three-sector fixture asserts no overlap. |
| AIMI-BRAIN-12 | MEDIUM | `server/brainDepartments.ts` `computeSignedBulkDealValueCr` | Zero/negative quantity or price values were treated as valid arithmetic inputs; zero quantity suppressed a valid supplied `valueCr`, while negative quantity could reverse the deal sign. | Compute from quantity × price only when both are strictly positive; otherwise use only a positive supplied `valueCr`, and reject non-positive final values. | Zero-quantity fallback and negative-quantity rejection tests. |
| AIMI-BRAIN-13 | HIGH | `server/brainCoordinator.ts` / `server/openMacroNewsEngine.ts` | Brain loaded the macro disk cache without applying the dashboard's 10-minute TTL; an arbitrarily old FII/DII status could be presented in the current Brain brief as if fresh. | Reuse the macro cache TTL contract and withhold FII/DII values/timestamp unless fetchedAt is positive, non-future, and younger than TTL. | Fresh/expired/24-hour-old/future/invalid timestamp tests. |
| AIMI-BRAIN-14 | HIGH | `server/brainCoordinator.ts` / `server/services/liveSectorFeedService.ts` | Brain read the in-memory live-sector cache through an unconditional getter; after the service TTL expired it could still label stale sector values as LIVE_DAMPED instead of falling back to EOD/unavailable. | Use a freshness-checked getter with the service's existing market-open/pre-market 90-second and closed-market 15-minute TTLs. | Open/closed session TTL boundary and future-timestamp tests. |
| AIMI-BRAIN-15 | HIGH | `server/brainCoordinator.ts` / `server/services/marketAnnouncementFeed.ts` | Brain loaded the persisted announcement snapshot directly without checking the feed TTL; expired healthy/degraded snapshots could be used in a new Brain brief as current filings/news. | Apply the feed's existing 10-minute open / 20-minute closed TTL for healthy snapshots and 2-minute maximum for degraded snapshots; otherwise mark source unavailable until refreshed. | Healthy open/closed and degraded TTL boundary tests, plus future timestamp rejection. |
| AIMI-BRAIN-16 | HIGH | `server/brainCoordinator.ts` `runSilentBrainCoordinatorUnlocked` risk-refresh persistence | The 6-hour `refreshRiskWatch` path correctly skipped Gemini but still persisted its deterministic fallback as the primary `executiveBrief`, replacing the same-session published Gemini daily report. | Refresh desk/risk data without downgrading an existing same-session Gemini report; preserve its synthesis mode and text until the next full daily cycle. | Regression test runs a Gemini daily cycle followed by same-session risk refresh and asserts report text/mode remain unchanged while Gemini is not called. |

## Operational blockers — not solved by source-only changes

1. **24/7 durability:** Cloud Run scale-to-zero, process restarts, in-process intervals, and process-local file locks do not prove durable scheduling or multi-instance locking. No always-on claim is made.
2. **GitHub runtime conflict:** The existing `brain-watch.yml` executes Brain runtime work and commits generated state JSON to the default branch. This conflicts with the user's current policy that GitHub is for source audit/fixes and Google AI Studio remains the app runtime. No workflow dispatch, schedule enablement, runtime commit, merge, or publish is authorized by this audit.
3. **Daily-cycle scheduling:** The 08:00 and 16:00 cycles require an approved scheduler/report-cycle mechanism. The current workflow schedule is not changed in this remediation branch.
4. **Broader autonomous intelligence:** Global/geopolitical evidence coverage and continuous causal investigation are capability gaps, not defects to silently expand here. Record proposals separately and seek approval before adding sources/features.

## Related pending work

- Casebook backup repair commit `82eceb01f542e25eac686fdbd2b341385b423dd9` remains local-only / remotely pending.
- PR #231 is open, diverged from current main, and its recorded CI run failed; do not merge blindly.
- PR #232 remains an old draft branch behind/diverged from current main; do not merge blindly.
- `AUDIT_PROGRESS.md` remains historically out of date and needs a separate reconciled update.

## Remediation verification

- Source changes are isolated on `audit/ai-brain-consolidated-fixes`; no merge, deploy, AI Studio sync, or publish.
- Exact-head CI and focused regressions must pass before any finding is marked fixed.

### Follow-up hardening during post-CI review

- The first passing CI exposed a weakness in the new Gemini numeric guard: recursively mining arbitrary strings could let dates, URLs, symbols, or IDs accidentally authorize unrelated numeric claims. The guard now accepts only typed numeric values under quantitative field names, and regression tests prove numeric-looking dates/URLs/identifiers cannot ground claims. A new exact-head CI run is required for this follow-up commit.

### Post-CI review findings (2026-12-31)

- The first full exact-head CI passed, then source review found two edge cases in the new remediation: numeric evidence mining included numeric-looking arbitrary strings, and the coordinator cached fast path still truncated Scanner symbols before the Forecast Context builder. Both were corrected on this branch and regression tests added.
- These follow-up changes require a fresh exact-head CI. The prior passing run does not validate the later commits.
- The broader input loader remains intentionally fail-closed: a primary Scanner data-load exception rejects the run rather than manufacturing an empty market view. A structured per-source stale/freshness fallback is not implemented and remains an operational design item, not marked fixed.

- AIMI-BRAIN-16 was confirmed during post-remediation integration review and fixed on this branch: lightweight risk refreshes now retain an existing same-session Gemini daily brief instead of replacing it with deterministic fallback text. A dedicated regression test was added; exact-head CI is pending.