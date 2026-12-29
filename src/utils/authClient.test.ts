import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, mock } from 'node:test';
import { buildAdminRefreshRequest, getAuthHeaders, loginAdminPasscode, logoutAdmin } from './authClient.ts';

describe('buildAdminRefreshRequest & StockDetailView manual refresh gating', () => {
  it('keeps Firebase Authorization and adds the Admin session in X-Admin-Token', async () => {
    const fetchMock = mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/auth/login')) {
        return new Response(JSON.stringify({ token: 'test-admin-session-token' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ authenticated: false }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    try {
      await loginAdminPasscode('test-passcode');
      const headers = getAuthHeaders({ Authorization: 'Bearer firebase-id-token' });
      assert.equal(headers.get('Authorization'), 'Bearer firebase-id-token');
      assert.equal(headers.get('X-Admin-Token'), 'test-admin-session-token');
      const legacyHeaders = getAuthHeaders();
      assert.equal(legacyHeaders.get('Authorization'), 'Bearer test-admin-session-token');
      assert.equal(legacyHeaders.get('X-Admin-Token'), 'test-admin-session-token');
      await logoutAdmin();
    } finally {
      fetchMock.mock.restore();
    }
  });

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

  it('gates manual refresh calls via buildAdminRefreshRequest across StockDetailView and all listed UI components', () => {
    const componentsDir = path.join(process.cwd(), 'src', 'components');
    const gatedFiles = [
      'StockDetailView.tsx',
      'PullbackLifecycleTrackerPanel.tsx',
      'LiveSectorRotationPanel.tsx',
      'OverviewView.tsx',
      'ScreenerView.tsx',
      'BotView.tsx',
      'CatalystGateView.tsx',
      'IpoSentimentView.tsx',
      'DividendHistoryChartCard.tsx',
      'CatalystNewsCard.tsx',
      'CatalystsDeskView.tsx',
      'BotStockAuditCard.tsx',
      'T1T2DailyReportModal.tsx',
      'ResultsView.tsx',
    ];
    for (const fileName of gatedFiles) {
      const source = fs.readFileSync(path.join(componentsDir, fileName), 'utf-8');
      assert.ok(
        source.includes('buildAdminRefreshRequest('),
        `${fileName} must call buildAdminRefreshRequest()`
      );
      assert.equal(
        source.includes('forceRefresh ? authFetch : fetch'),
        false,
        `${fileName} must not use un-gated forceRefresh ? authFetch : fetch`
      );
      assert.equal(
        source.includes('refresh ? authFetch : fetch'),
        false,
        `${fileName} must not use un-gated refresh ? authFetch : fetch`
      );
      assert.equal(
        source.includes("forceRefresh ? '?refresh=1' : ''"),
        false,
        `${fileName} must not manually append ?refresh=1`
      );
    }
  });
});
