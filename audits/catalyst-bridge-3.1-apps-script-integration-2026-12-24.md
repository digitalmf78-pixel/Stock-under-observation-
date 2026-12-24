# Catalyst Sidecar (`catalyst-bridge-3.1`) — Apps Script EOD Digest Integration Note

**Date:** 2026-12-24  
**Scope:** External Google Apps Script (`Code.gs`) EOD digest patch + AI Studio app documentation alignment  
**Patch File:** `scripts/apps-script/catalystDigestPatch.gs`

## Guardrails (Enforced)
- `readOnly: true`
- `affectsScannerScore: false`
- `affectsSlFloor: false`
- Untouched: scanner ranking, VCP/EMA44/EMA200 score formulas, SL floors, Telegram alert triggers (`server/telegramAlerts.ts`), fundamentals sync (remains paused/deferred), and the 4 protected ledgers / SHA-256 baseline.

## External `Code.gs` Status
`Code.gs` is not stored inside this repository. The exact helper functions are committed verbatim in `scripts/apps-script/catalystDigestPatch.gs`:
- `buildCatalystDigestSection_(catalystPayload, maxItems)`
- `appendReadOnlyCatalystToDigest_(baseMessage, catalystFetcherFn)`

## Endpoint & Field Alignment (`GET /api/catalyst-sidecar`)
- **Read-only cache fetch:** `GET /api/catalyst-sidecar` returns `{ version: 'catalyst-bridge-3.1', readOnly: true, affectsScannerScore: false, affectsSlFloor: false, freshness, fetchedAtUtc, feedErrors, itemsCount, warningsCount, bySymbol, items }`.
- **Admin-guarded refresh:** `GET /api/catalyst-sidecar?refresh=1` is protected by `adminAuth.requireAdminOnRefresh` (`HTTP 401/403` without admin auth). Do not call `?refresh=1` unauthenticated from Apps Script.
- **Item field note:** `server/catalystSidecar.ts` emits `category`, `sentiment`, and `isBearishWarning` on each item (not `tag`). When fetching from `GET /api/catalyst-sidecar` instead of a bridge payload that already includes `tag`, normalize in `catalystFetcherFn` before passing to `buildCatalystDigestSection_` so `BEARISH_WARNING` counts stay exact:
  ```javascript
  items: (d.items || []).map(function (it) {
    return Object.assign({}, it, {
      tag: it.isBearishWarning ? 'BEARISH_WARNING' : (it.tag || it.category || 'NONE')
    });
  })
  ```
- **Fallback behavior:** If `catalystFetcherFn` throws, `appendReadOnlyCatalystToDigest_` leaves `baseMessage` intact and appends the read-only `CACHED_STALE` fallback block with `BEARISH_WARNING count: 0 (fallback, SL untouched)`.

## Protected Ledgers Baseline (Unchanged)
- `data/pattern_memory_shadow.json` (`9d2ccd65f7b2bac9c497b9e3331cf4dd63f4b4e3e9d1d4de68d2994519e02c1d`)
- `data/research/stock_behavior_ledger.json` (`8ccd4e74d10bc4052e864d0c14e3bc9d87244eebf41fdf37b676055039eaa5ae`)
- `data/research/spike_casebook.json` (`8907b832f5e7a15ad6bcb86c62ab1bbaa9c04e1160993c1ae67e9774e6942f27`)
- `data/research/strategy_shadow_evaluations.json` (`7776bde71d551ad8d153a17c19657fff351f3962a1973f3ae851fa8eb8ee1931`)
