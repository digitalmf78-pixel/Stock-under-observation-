# Google AI Studio API Runtime Entrypoint Audit — 2026-12-10

## Reported symptom
My Swing Radar's same-origin request to `/api/swing-radar` received HTTP 200 with `text/html` instead of JSON from the deployed AI Studio Cloud Run URL.

## Repository trace
- Frontend request: `src/components/SwingRadarView.tsx` uses `fetch('/api/swing-radar?...')`.
- Backend route: `server.ts` registers `GET /api/swing-radar` and serializes its result with `res.json(...)`; route errors are returned as JSON.
- API fallback: `server.ts` registers an unmatched `/api/*` JSON 404 handler and API error handler before production static files and the SPA catch-all.
- Therefore, an HTML 200 response is not the expected behavior of the checked-in Express server when this entrypoint handles the request. It indicates the deployed request is being served outside the expected API route/fallback chain, or by a different runtime/startup configuration.
- Production entrypoint: `package.json` starts the backend with `tsx server.ts`, but `tsx` was only in `devDependencies`. Production-only installs can omit it, leaving the backend entrypoint without its runtime executable.

## Fix in this audit
- Move `tsx` from `devDependencies` to `dependencies`.
- Update `bun.lock` workspace dependency classification.
- Add a CI step that performs a production-only Bun install and asserts that `node_modules/.bin/tsx` exists and runs.
- Keep the Express API route and response contract unchanged.

## Scope guard
No new app feature. No stock-selection, scoring, indicator, delivery, liquidity, risk, position-sizing, threshold, ranking, or strategy formula changes. This is production runtime packaging and deployment reliability only.

## Verification required
- Exact-head CI must pass, including the new production-only install check.
- After merge, the user must sync and republish/restart the app in Google AI Studio.
- First runtime smoke test: open the deployed same-origin `/api/health` URL; it must return JSON, not the app's HTML document.
- Then load My Swing Radar and verify `/api/swing-radar` returns JSON. Repository CI cannot certify the live AI Studio service's routing or startup configuration.
