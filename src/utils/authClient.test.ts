import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { buildAdminRefreshRequest } from './authClient.ts';

describe('buildAdminRefreshRequest & StockDetailView manual refresh gating', () => {
  it('never appends ?refresh=1 or requires authFetch when no admin token is present', () => {
    const res = buildAdminRefreshRequest('/api/stock/MSUMI/news', true, false);
    assert.deepEqual(res, {
      url: '/api/stock/MSUMI/news',
      useAdminAuth: false,
    });

    const resNonForce = buildAdminRefreshRequest('/api/stock/MSUMI/catalysts', false, true);
    assert.deepEqual(resNonForce, {
      url: '/api/stock/MSUMI/catalysts',
      useAdminAuth: false,
    });
  });

  it('appends ?refresh=1 (or &refresh=1) and uses authFetch only when forceRefresh && hasAdminToken() are true', () => {
    assert.deepEqual(buildAdminRefreshRequest('/api/stock/MSUMI/news', true, true), {
      url: '/api/stock/MSUMI/news?refresh=1',
      useAdminAuth: true,
    });
    assert.deepEqual(buildAdminRefreshRequest('/api/stock/MSUMI/catalysts?days=30', true, true), {
      url: '/api/stock/MSUMI/catalysts?days=30&refresh=1',
      useAdminAuth: true,
    });
  });

  it('gates loadLiveQuote, loadCatalysts, and loadStockNews via buildAdminRefreshRequest in StockDetailView.tsx', () => {
    const source = fs.readFileSync(
      path.join(process.cwd(), 'src', 'components', 'StockDetailView.tsx'),
      'utf-8'
    );
    const matches = source.match(/buildAdminRefreshRequest\(/g) ?? [];
    assert.equal(matches.length, 3);
    assert.ok(source.includes('/live-quote'));
    assert.ok(source.includes('/catalysts'));
    assert.ok(source.includes('/news'));
    assert.equal(source.includes("forceRefresh ? '?refresh=1' : ''"), false);
    assert.equal(source.includes('forceRefresh ? authFetch : fetch'), false);
  });
});
