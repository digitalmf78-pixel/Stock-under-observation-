# Durable NSE Bhavcopy Archive Setup

The app runs an in-process NSE Bhavcopy sync for immediate refresh. Google AI Studio / Cloud Run filesystems may be recreated between deployments or instances, so the app also triggers a GitHub Actions workflow that commits validated daily CSV files to this repository.

## One-time Google AI Studio setup

1. Open the Google AI Studio app's **Secrets** panel.
2. Create a fine-grained GitHub personal access token restricted to this repository only.
3. Grant the token **Actions: Read and write** permission. The token is used only by the server to dispatch the archive workflow; it is never sent to browser code.
4. Add the token as the secret named `BHAVCOPY_GITHUB_TOKEN`.
5. Keep these optional settings at their defaults unless the repository/workflow is intentionally renamed:
   - `BHAVCOPY_GITHUB_REPOSITORY=digitalmf78-pixel/Stock-under-observation-`
   - `BHAVCOPY_ARCHIVE_WORKFLOW=bhavcopy-archive.yml`
   - `BHAVCOPY_ARCHIVE_REF=main`
6. Redeploy/restart the app so the server receives the new secret.

## App behavior

- **Reload Scanner** performs the app's normal local NSE catch-up and pipeline reload, then asks GitHub Actions to persist the archive.
- The app reports whether the permanent archive workflow was queued. If the token is missing or GitHub rejects the request, the UI warns that the local refresh is not yet durably archived.
- The scheduled GitHub Actions workflow also runs after market close on weekdays/Saturdays and can be started manually from the repository's Actions tab.
- The workflow validates recent trading-session continuity before committing only `data/cache/delivery/`. Once the latest 220 consecutive trading sessions validate, the job removes older dated Bhavcopies and verifies that exactly 220 sessions remain. An unchanged run creates no commit.
- The workflow's own `GITHUB_TOKEN` needs repository Contents write permission (configured by the workflow's `permissions: contents: write`).

## Important distinction

A successful **workflow dispatch** means the permanent archive job was queued, not that it has finished. Confirm completion in GitHub Actions. A successful archive commit is the durable record; the app's local filesystem cache alone is not a permanent backup.
