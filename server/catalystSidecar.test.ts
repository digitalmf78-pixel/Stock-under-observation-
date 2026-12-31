import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearCatalystSidecarCacheForTests,
  fetchCatalystSidecar,
  getCachedCatalystSidecar,
  getTopCatalystSidecarForSymbol,
  resolveReadOnlyTickerAlias,
} from './catalystSidecar.ts';
import {
  evaluateShortlistDebateCandidate,
  formatShortlistDebateHinglishBlock,
  buildShortlistDebatePass,
} from './shortlistDebatePass.ts';

test('fetchCatalystSidecar enforces read-only guardrails, ?refresh=1, PIT date guard, and LIVE freshness', async () => {
  clearCatalystSidecarCacheForTests();
  const seenUrls: string[] = [];
  const nowMs = Date.parse('2026-12-24T08:00:00Z');

  const mockFetch: typeof fetch = async (url) => {
    seenUrls.push(String(url));
    return new Response(
      JSON.stringify({
        items: [
          {
            symbol: 'RELIANCE',
            publishedAt: '2026-12-23',
            headline: 'SEBI show cause notice issued on subsidiary',
            category: 'BEARISH_WARNING',
            sentiment: 'BEARISH',
            source: 'Bridge Wire',
            url: 'https://www.bseindia.com/notice.pdf',
          },
          {
            symbol: 'LT',
            publishedAt: '2026-12-23',
            headline: 'Bags Rs 2,500 Cr EPC order win',
            category: 'ORDER_WIN',
            sentiment: 'BULLISH',
            source: 'Bridge Wire',
          },
          {
            // Future date -> fail-closed excluded
            symbol: 'FUTURECO',
            publishedAt: '2026-12-28',
            headline: 'Should be rejected by PIT guard',
            sentiment: 'BULLISH',
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };

  const snap = await fetchCatalystSidecar({
    forceRefresh: true,
    bridgeUrl: 'https://script.google.com/macros/s/demo/exec',
    fetchFn: mockFetch,
    nowMs,
  });

  assert.equal(snap.version, 'catalyst-bridge-3.1');
  assert.equal(snap.readOnly, true);
  assert.equal(snap.affectsScannerScore, false);
  assert.equal(snap.affectsSlFloor, false);
  assert.equal(snap.freshness, 'LIVE');
  assert.equal(snap.itemsCount, 2);
  assert.equal(snap.warningsCount, 1);
  assert.equal(snap.feedErrors.length, 0);
  assert.ok(seenUrls[0].includes('refresh=1'));
  assert.equal(getTopCatalystSidecarForSymbol('RELIANCE')?.isBearishWarning, true);
  assert.equal(getTopCatalystSidecarForSymbol('FUTURECO'), null);
  assert.equal(getCachedCatalystSidecar(nowMs + 4 * 60_000).freshness, 'LIVE');
  const expiredCache = getCachedCatalystSidecar(nowMs + 5 * 60_000);
  assert.equal(expiredCache.freshness, 'CACHED_STALE');
  assert.equal(expiredCache.items[0]?.freshness, 'CACHED_STALE');
  assert.equal(expiredCache.bySymbol.RELIANCE?.[0]?.freshness, 'CACHED_STALE');
  assert.equal(getCachedCatalystSidecar(nowMs - 1).freshness, 'CACHED_STALE', 'future-dated cache timestamps fail closed');

  // When subsequent refresh fails with 502, fall back to CACHED_STALE with feedErrors
  const failFetch: typeof fetch = async () => new Response('Bad Gateway', { status: 502 });
  const staleSnap = await fetchCatalystSidecar({
    forceRefresh: true,
    bridgeUrl: 'https://script.google.com/macros/s/demo/exec',
    fetchFn: failFetch,
    nowMs: nowMs + 60_000,
  });
  assert.equal(staleSnap.freshness, 'CACHED_STALE');
  assert.equal(staleSnap.itemsCount, 2);
  assert.ok(staleSnap.feedErrors.some((e) => e.includes('502')));
  assert.equal(getCachedCatalystSidecar().itemsCount, 2);
});

test('fetchCatalystSidecar returns ERROR with feedErrors when unconfigured and no stale cache exists', async () => {
  clearCatalystSidecarCacheForTests();
  const snap = await fetchCatalystSidecar({ bridgeUrl: '' });
  assert.equal(snap.freshness, 'ERROR');
  assert.equal(snap.readOnly, true);
  assert.equal(snap.affectsScannerScore, false);
  assert.equal(snap.affectsSlFloor, false);
  assert.equal(snap.itemsCount, 0);
  assert.ok(snap.feedErrors.length > 0);
});

test('Shortlist Debate Pass flags BEARISH_WARNING from catalystSidecar as context only without modifying SL floor or verdict', () => {
  const baseInput = {
    symbol: 'RELIANCE',
    asOfDate: '2026-12-23',
    closePrice: 2800,
    changePct: 1.5,
    rvol: 1.6,
    delivPer: 56,
    avwapState: 'HOLDING_ABOVE',
    avwapDistancePct: 1.1,
    stopLoss: 2680,
    invalidationFloor: 2690,
    filingDataStatus: 'NONE' as const,
  };

  const withoutSidecar = evaluateShortlistDebateCandidate({
    ...baseInput,
    catalystSidecarItems: [],
  });
  const withWarning = evaluateShortlistDebateCandidate({
    ...baseInput,
    catalystSidecarItems: [
      {
        id: 'RELIANCE|2026-12-23|abc',
        symbol: 'RELIANCE',
        publishedAt: '2026-12-23',
        headline: 'SEBI show cause notice risk alert',
        category: 'BEARISH_WARNING',
        sentiment: 'BEARISH',
        isBearishWarning: true,
        source: 'Bridge',
        url: null,
        freshness: 'CACHED_STALE',
      },
    ],
  });

  assert.equal(withWarning.verdict, withoutSidecar.verdict);
  assert.equal(withWarning.invalidatingPriceFloor, withoutSidecar.invalidatingPriceFloor);
  assert.deepEqual(withWarning.shadowGuard, withoutSidecar.shadowGuard);
  assert.ok(withWarning.bearCase.includes('BEARISH_WARNING'));
  assert.ok(withWarning.bearCase.includes('SL untouched'));
  assert.equal(withWarning.catalystSidecar?.freshness, 'CACHED_STALE');
  assert.equal(withWarning.catalystSidecar?.hasBearishWarning, true);

  const block = formatShortlistDebateHinglishBlock(
    buildShortlistDebatePass([{ ...baseInput, catalystSidecarItems: withWarning.catalystSidecar?.items }], {
      asOfDate: '2026-12-23',
    })
  ).join('\n');
  assert.ok(block.includes('Catalyst Sidecar 3.1 [CACHED_STALE]'));
  assert.ok(block.includes('[BEARISH_WARNING]'));
});

test('resolveReadOnlyTickerAlias maps SYMBIOTEC, BLUESTONE, and MOTHERSON aliases cleanly without false positives', async () => {
  // Exact field aliases (legacy ticker, company name, ISIN, BSE scrip, .NS/.BO)
  assert.equal(resolveReadOnlyTickerAlias('MOTHERSUMI'), 'MOTHERSON');
  assert.equal(resolveReadOnlyTickerAlias('MOTHERSUMI.NS'), 'MOTHERSON');
  assert.equal(resolveReadOnlyTickerAlias('SMIL'), 'MOTHERSON');
  assert.equal(resolveReadOnlyTickerAlias('517334'), 'MOTHERSON');
  assert.equal(resolveReadOnlyTickerAlias('INE775A01035'), 'MOTHERSON');
  assert.equal(resolveReadOnlyTickerAlias('Samvardhana Motherson International Limited'), 'MOTHERSON');

  assert.equal(resolveReadOnlyTickerAlias('Symbiotec Pharmalab Ltd.'), 'SYMBIOTEC');
  assert.equal(resolveReadOnlyTickerAlias('544889'), 'SYMBIOTEC');
  assert.equal(resolveReadOnlyTickerAlias('INE899I01028'), 'SYMBIOTEC');

  assert.equal(resolveReadOnlyTickerAlias('BlueStone Jewellery and Lifestyle Limited'), 'BLUESTONE');
  assert.equal(resolveReadOnlyTickerAlias('Blue Stone'), 'BLUESTONE');
  assert.equal(resolveReadOnlyTickerAlias('INE304W01038'), 'BLUESTONE');

  assert.equal(resolveReadOnlyTickerAlias('TATAPOWER.NS'), 'TATAPOWER');
  assert.equal(resolveReadOnlyTickerAlias('TATAPOWER.BO'), 'TATAPOWER');
  assert.equal(resolveReadOnlyTickerAlias('500400'), 'TATAPOWER');
  assert.equal(resolveReadOnlyTickerAlias('INE245A01021'), 'TATAPOWER');
  assert.equal(resolveReadOnlyTickerAlias('Tata Power Company Limited'), 'TATAPOWER');

  // Preserve punctuation on non-aliased NSE symbols
  assert.equal(resolveReadOnlyTickerAlias('M&M.NS'), 'M&M');
  assert.equal(resolveReadOnlyTickerAlias('BAJAJ-AUTO.BO'), 'BAJAJ-AUTO');

  // MARKET / blank fallback via headline phrase
  assert.equal(resolveReadOnlyTickerAlias('MARKET', 'Samvardhana Motherson expands European plant'), 'MOTHERSON');
  assert.equal(resolveReadOnlyTickerAlias('', 'Symbiotec Pharmalab files USFDA update'), 'SYMBIOTEC');
  assert.equal(resolveReadOnlyTickerAlias('MARKET', 'BlueStone Jewellery opens 12 new stores'), 'BLUESTONE');
  assert.equal(resolveReadOnlyTickerAlias('MARKET', 'Tata Power commissions 400 MW solar capacity'), 'TATAPOWER');

  // Non-false-positive check ("SMILE" must never map to MOTHERSON)
  assert.equal(resolveReadOnlyTickerAlias('MARKET', 'Broad market rally puts a smile on bulls'), null);

  // Sidecar ingestion resolves aliases & preserves read-only guardrails
  clearCatalystSidecarCacheForTests();
  const nowMs = Date.parse('2026-12-24T08:00:00Z');
  const mockFetch: typeof fetch = async () =>
    new Response(
      JSON.stringify({
        items: [
          {
            symbol: 'MARKET',
            publishedAt: '2026-12-23',
            headline: 'Samvardhana Motherson wins global EV wiring order',
            category: 'ORDER_WIN',
            sentiment: 'BULLISH',
          },
          {
            symbol: '544889',
            publishedAt: '2026-12-23',
            headline: 'Symbiotec Pharmalab capacity expansion update',
            category: 'ANNOUNCEMENT',
            sentiment: 'NEUTRAL',
          },
          {
            symbol: 'BlueStone Jewellery',
            publishedAt: '2026-12-23',
            headline: 'BlueStone Jewellery reports festive retail growth',
            category: 'EARNINGS',
            sentiment: 'BULLISH',
          },
          {
            symbol: '500400.BO',
            publishedAt: '2026-12-23',
            headline: 'Tata Power commissions hybrid renewable project',
            category: 'ORDER_WIN',
            sentiment: 'BULLISH',
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );

  const snap = await fetchCatalystSidecar({
    forceRefresh: true,
    bridgeUrl: 'https://script.google.com/macros/s/demo/exec',
    fetchFn: mockFetch,
    nowMs,
  });

  assert.equal(snap.readOnly, true);
  assert.equal(snap.affectsScannerScore, false);
  assert.equal(snap.affectsSlFloor, false);
  assert.equal(snap.itemsCount, 4);
  assert.equal(getTopCatalystSidecarForSymbol('MOTHERSON')?.symbol, 'MOTHERSON');
  assert.equal(getTopCatalystSidecarForSymbol('MOTHERSUMI')?.symbol, 'MOTHERSON');
  assert.equal(getTopCatalystSidecarForSymbol('SYMBIOTEC')?.symbol, 'SYMBIOTEC');
  assert.equal(getTopCatalystSidecarForSymbol('BLUESTONE')?.symbol, 'BLUESTONE');
  assert.equal(getTopCatalystSidecarForSymbol('TATAPOWER')?.symbol, 'TATAPOWER');
  assert.equal(getTopCatalystSidecarForSymbol('500400')?.symbol, 'TATAPOWER');
  assert.equal(snap.bySymbol['MARKET'], undefined);
});
