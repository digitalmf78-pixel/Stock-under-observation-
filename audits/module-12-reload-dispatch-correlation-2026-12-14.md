# Module 12 — Reload-to-GitHub archive dispatch evidence recheck (2026-12-14)

## Scope
Read-only verification of the existing Dashboard / Data Refresh path. No production source, tests, formulas, thresholds, scanner selection rules, or deployment settings were changed.

## Source-path inspection
- `server.ts` imports `dispatchBhavcopyArchiveWorkflow` from `server/githubBhavcopyArchive.ts`.
- The authenticated `POST /api/scanner/reload-all` route performs archive continuity audit, conditional 220-session backfill, 30-day catch-up, pipeline reload, T1/T2 snapshot sync, bulk/block-deal sync, then returns `archivePersistence: await dispatchBhavcopyArchiveWorkflow()`.
- `server/githubBhavcopyArchive.ts` posts to GitHub Actions workflow dispatch endpoint using server-side `BHAVCOPY_GITHUB_TOKEN`; defaults repository/workflow/ref to `digitalmf78-pixel/Stock-under-observation-`, `bhavcopy-archive.yml`, and `main`. HTTP 204 is represented as `TRIGGERED`, not persisted success.
- `server/scannerReloadRoute.test.ts` verifies reload ordering, response payload, archive dispatch invocation, and that pipeline failure prevents dispatch.
- `server/githubBhavcopyArchive.test.ts` verifies missing-secret handling, workflow dispatch request, token not returned to client, URL normalization, unsupported host rejection, and 403 handling.
- `src/utils/scannerReloadNotice.ts` explicitly warns that HTTP 204 only confirms GitHub accepted the dispatch; it does not prove archive persistence.

## GitHub Actions evidence
The workflow run list contains successful `workflow_dispatch` events:
- Run `48927825647`, created 2026-12-12 03:55:26Z, conclusion SUCCESS, head commit `dfcabc09b96bb3f77e04c75d53d6117d32007334`. All `sync-and-persist` steps passed.
- A matching archive data commit `9e29439c4b5eb79a70db7fb12216a85514a492fe`, message `Persist NSE Bhavcopy archive`, was created 2026-12-12 03:56:13Z — 47 seconds after the workflow run was created.
- Run `48777581042`, created 2026-12-11 11:55:39Z, conclusion SUCCESS, event `workflow_dispatch`; all workflow steps passed.
- Run `48451351755`, created 2026-12-10 01:48:05Z, conclusion SUCCESS, event `workflow_dispatch`; all workflow steps passed.
- Run `48224490942`, created 2026-12-09 03:55:09Z, conclusion SUCCESS, event `workflow_dispatch`; all workflow steps passed.

Run 48927825647 plus commit 9e29439 prove that a workflow_dispatch execution successfully validated and persisted Bhavcopy archive changes. The 47-second timing is consistent with a dispatch followed by persistence.

## Remaining evidence boundary
GitHub workflow metadata does not identify the initiating client or carry a request/correlation ID from the deployed Google AI Studio `/api/scanner/reload-all` response. The workflow_dispatch event can also be initiated manually from GitHub Actions. Therefore the run and commit cannot be attributed conclusively to the app's Reload button from GitHub evidence alone.

The repository source path and automated route/unit tests are verified; the live deployed Google AI Studio response-to-run correlation and deployed runtime revision remain unverified. The prior ledger's wording that there were no successful workflow_dispatch runs is stale; the corrected fact is that successful manual-dispatch events exist, but none is proven app-correlated.

## Disposition
- Static Reload → dispatch code path: VERIFIED BY SOURCE AND TEST CONTRACT.
- Successful workflow_dispatch + archive persistence: VERIFIED (run 48927825647; commit 9e29439...).
- App Reload response correlated to that run: OPEN.
- Google AI Studio deployed runtime/configuration readiness: OPEN.
- Module 12 remains IN_PROGRESS; do not mark complete and do not request another user reload based solely on this evidence.
- No production code or scanner behavior changed.
