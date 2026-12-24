/**
 * catalyst-bridge-3.1 — Read-Only Apps Script EOD Digest Patch
 *
 * External `Code.gs` is managed outside this repository. Paste the two exact
 * functions below into your Google Apps Script project and invoke
 * `appendReadOnlyCatalystToDigest_(baseMessage, catalystFetcherFn)` after
 * building the base EOD digest message.
 *
 * Hard Guardrails:
 * - readOnly: true
 * - affectsScannerScore: false
 * - affectsSlFloor: false
 * - Do NOT alter scanner ranking, VCP/EMA44/EMA200 formulas, SL floors,
 *   Telegram alert triggers, fundamentals sync (paused/deferred), or the
 *   4 protected ledgers / SHA-256 baseline.
 *
 * Note on `GET /api/catalyst-sidecar` payload mapping:
 * - The app endpoint returns items with `{ symbol, headline, category,
 *   sentiment, isBearishWarning, publishedAt, source, url, freshness }`.
 * - If your fetcher calls `GET /api/catalyst-sidecar` (instead of a bridge
 *   JSON that already provides `tag`), map `isBearishWarning` in your fetcher:
 *     items: (d.items || []).map(function(it) {
 *       return Object.assign({}, it, {
 *         tag: it.isBearishWarning ? 'BEARISH_WARNING' : (it.tag || it.category || 'NONE')
 *       });
 *     })
 * - Keep unauthenticated calls strictly read-only (no `?refresh=1`; that
 *   query param requires admin auth and returns HTTP 401/403 without it).
 */

function buildCatalystDigestSection_(catalystPayload, maxItems) {
  const limit = typeof maxItems === 'number' && maxItems > 0 ? maxItems : 5;
  const payload = catalystPayload || {};
  const rawItems = payload.items;

  const list = Array.isArray(rawItems)
    ? rawItems
    : (rawItems && typeof rawItems === 'object' ? Object.values(rawItems) : []);

  let bearishCount = 0;
  const highlights = [];

  for (let i = 0; i < list.length; i++) {
    const it = list[i] || {};
    const rawTag = String(it.tag || it.category || 'NONE').toUpperCase();
    const isBearish =
      it.isBearishWarning === true ||
      rawTag.indexOf('BEARISH') !== -1 ||
      rawTag === 'BEARISH_WARNING';
    const tag = it.isBearishWarning === true ? 'BEARISH_WARNING' : rawTag;
    const sym = String(it.symbol || it.ticker || 'MARKET').toUpperCase();
    const headline = String(it.headline || it.title || '').trim();

    if (isBearish) {
      bearishCount++;
    }

    if (tag !== 'NONE' && tag !== 'NOISE' && highlights.length < limit) {
      const shortLine = headline ? headline.slice(0, 75) : tag;
      highlights.push('- ' + sym + ' [' + tag + ']: ' + shortLine);
    }
  }

  const freshness = String(payload.freshness || 'CACHED_STALE').toUpperCase();
  const errCount = Array.isArray(payload.feedErrors) ? payload.feedErrors.length : 0;

  const lines = [
    'Catalyst Sidecar (v3.1, read-only | ' + freshness + ' | errors: ' + errCount + ')',
    'BEARISH_WARNING count: ' + bearishCount + ' (context only, SL untouched)'
  ];

  if (highlights.length > 0) {
    lines.push.apply(lines, highlights);
  } else {
    lines.push('- No high-signal catalysts in cache');
  }

  return lines.join('\n');
}

function appendReadOnlyCatalystToDigest_(baseMessage, catalystFetcherFn) {
  try {
    const payload = typeof catalystFetcherFn === 'function' ? catalystFetcherFn() : null;
    const section = buildCatalystDigestSection_(payload, 5);
    return String(baseMessage || '') + '\n\n' + section;
  } catch (err) {
    return String(baseMessage || '') + '\n\nCatalyst Sidecar (v3.1, read-only | CACHED_STALE)\nBEARISH_WARNING count: 0 (fallback, SL untouched)';
  }
}
