import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import type { AddressInfo } from 'node:net';
import type { AuthRequest, requireAuth } from '../../src/middleware/auth.ts';
import { adminAuth, createAdminAuthManager } from '../adminAuth.ts';
import { createAimiStoreRouter } from './aimiStoreRoutes.ts';

async function withServer(
  router: ReturnType<typeof createAimiStoreRouter>,
  run: (request: (path: string, init?: RequestInit) => Promise<Response>) => Promise<void>,
) {
  const app = express();
  app.use(express.json());
  app.use(router);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const address = server.address() as AddressInfo;
  const request = (path: string, init: RequestInit = {}) =>
    fetch(`http://127.0.0.1:${address.port}${path}`, init);
  try {
    await run(request);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
}

const authenticated: typeof requireAuth = async (req, _res, next) => {
  (req as AuthRequest).user = { uid: 'test-user', email: 'test@example.com' } as AuthRequest['user'];
  next();
};

const adminAllowed: typeof adminAuth.requireAdminAuth = (_req, _res, next) => next();

const adminDenied: typeof adminAuth.requireAdminAuth = (_req, res) => {
  res.status(401).json({ error: 'Admin authorization required.' });
};

test('AIMI router requires user authentication before exposing read routes', async () => {
  const router = createAimiStoreRouter({
    requireAuth: (async (_req, res) => { res.status(401).json({ error: 'Unauthorized' }); }) as typeof requireAuth,
    listAimiEvents: async () => [],
  });
  await withServer(router, async (request) => {
    const response = await request('/events');
    assert.equal(response.status, 401);
  });
});

test('AIMI write routes require admin authorization before invoking storage', async () => {
  let userLookups = 0;
  const router = createAimiStoreRouter({
    requireAuth: authenticated,
    requireAdminAuth: adminDenied,
    getOrCreateUser: async () => {
      userLookups += 1;
      return { id: 1 } as never;
    },
  });
  await withServer(router, async (request) => {
    const response = await request('/events', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        eventKey: 'event-1',
        eventType: 'ANNOUNCEMENT',
        source: 'NSE',
        asOfDate: '2026-12-29',
      }),
    });
    assert.equal(response.status, 401);
    assert.equal(userLookups, 0);
  });
});

test('AIMI list routes reject repeated, blank and overlong symbol filters without querying storage', async () => {
  const queried: string[] = [];
  const router = createAimiStoreRouter({
    requireAuth: authenticated,
    listAimiEvents: async () => { queried.push('events'); return []; },
    listCasebookEntries: async () => { queried.push('casebook'); return []; },
    listForecastLedgerEntries: async () => { queried.push('forecasts'); return []; },
  });
  await withServer(router, async (request) => {
    for (const route of ['/events', '/casebook', '/forecasts']) {
      for (const query of ['?symbol=A&symbol=B', '?symbol=%20%20', `?symbol=${'X'.repeat(33)}`]) {
        const response = await request(`${route}${query}`);
        assert.equal(response.status, 400, `${route}${query}`);
      }
    }
    assert.deepEqual(queried, []);
  });
});

test('AIMI list routes normalize a valid symbol filter before storage queries', async () => {
  const received: Array<{ route: string; symbol?: string }> = [];
  const router = createAimiStoreRouter({
    requireAuth: authenticated,
    listAimiEvents: async (params) => { received.push({ route: 'events', symbol: params.symbol }); return []; },
    listCasebookEntries: async (params) => { received.push({ route: 'casebook', symbol: params.symbol }); return []; },
    listForecastLedgerEntries: async (params) => { received.push({ route: 'forecasts', symbol: params.symbol }); return []; },
  });
  await withServer(router, async (request) => {
    for (const route of ['/events', '/casebook', '/forecasts']) {
      const response = await request(`${route}?symbol=%20reliance%20`);
      assert.equal(response.status, 200);
    }
    assert.deepEqual(received, [
      { route: 'events', symbol: 'RELIANCE' },
      { route: 'casebook', symbol: 'RELIANCE' },
      { route: 'forecasts', symbol: 'RELIANCE' },
    ]);
  });
});

test('AIMI event POST rejects malformed optional symbols and normalizes valid symbols', async () => {
  const received: Array<string | null | undefined> = [];
  const router = createAimiStoreRouter({
    requireAuth: authenticated,
    requireAdminAuth: adminAllowed,
    getOrCreateUser: async () => ({ id: 7 } as never),
    appendAimiEvent: async (input) => {
      received.push(input.symbol);
      return { eventKey: input.eventKey } as never;
    },
  });
  await withServer(router, async (request) => {
    for (const symbol of [42, ['RELIANCE'], '   ', 'X'.repeat(33)]) {
      const response = await request('/events', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          eventKey: 'event-invalid-symbol',
          eventType: 'ANNOUNCEMENT',
          source: 'NSE',
          asOfDate: '2026-12-29',
          symbol,
        }),
      });
      assert.equal(response.status, 400);
    }
    assert.deepEqual(received, []);
    const valid = await request('/events', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        eventKey: 'event-valid-symbol',
        eventType: 'ANNOUNCEMENT',
        source: 'NSE',
        asOfDate: '2026-12-29',
        symbol: ' reliance ',
      }),
    });
    assert.equal(valid.status, 201);
    assert.deepEqual(received, ['RELIANCE']);
  });
});

test('AIMI event key conflicts map to HTTP 409 and database errors map to HTTP 500', async () => {
  let shouldConflict = true;
  const router = createAimiStoreRouter({
    requireAuth: authenticated,
    requireAdminAuth: adminAllowed,
    getOrCreateUser: async () => ({ id: 7 } as never),
    appendAimiEvent: async () => {
      if (shouldConflict) throw new Error('AIMI_EVENT_KEY_CONFLICT');
      throw new Error('Database query failed. Please try again later.');
    },
  });
  await withServer(router, async (request) => {
    const init: RequestInit = {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        eventKey: 'event-1',
        eventType: 'ANNOUNCEMENT',
        source: 'NSE',
        asOfDate: '2026-12-29',
      }),
    };
    const conflict = await request('/events', init);
    assert.equal(conflict.status, 409);
    shouldConflict = false;
    const failure = await request('/events', init);
    assert.equal(failure.status, 500);
    const payload = await failure.json() as { error: string };
    assert.equal(payload.error, 'Database query failed. Please try again later.');
  });
});


test('AIMI health route accepts Firebase and Admin credentials in separate headers', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-store-auth-'));
  try {
    const sessionSecret = crypto.randomBytes(32).toString('hex');
    const manager = createAdminAuthManager({
      storePath: path.join(directory, 'admin.json'),
      revocationStorePath: path.join(directory, 'revoked.json'),
      getEnvPasscode: () => 'test-admin-passcode',
      getSessionSecret: () => sessionSecret,
      isProduction: false,
    });
    const login = manager.loginWithPasscode('test-admin-passcode');
    assert.equal(login.ok, true);
    assert.ok(login.token);

    let queryText = '';
    const router = createAimiStoreRouter({
      requireAuth: (async (req, _res, next) => {
        assert.equal(req.headers.authorization, 'Bearer firebase-user-id-token');
        (req as AuthRequest).user = { uid: 'test-user', email: 'test@example.com' } as AuthRequest['user'];
        next();
      }) as typeof requireAuth,
      requireAdminAuth: manager.requireAdminAuth,
      createPool: (() => ({
        query: async (sql: string) => {
          queryText = sql;
          return { rows: [{ '?column?': 1 }] };
        },
      })) as never,
    });

    await withServer(router, async (request) => {
      const response = await request('/health', {
        headers: {
          authorization: 'Bearer firebase-user-id-token',
          'x-admin-token': login.token!,
        },
      });
      assert.equal(response.status, 200);
      assert.equal(queryText, 'SELECT 1');
    });
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('AIMI readiness route is admin-only and performs only the read-only SELECT 1 probe', async () => {
  let queryText = '';
  const router = createAimiStoreRouter({
    requireAuth: authenticated,
    requireAdminAuth: adminAllowed,
    createPool: (() => ({
      query: async (sql: string) => { queryText = sql; return { rows: [{ '?column?': 1 }] }; },
    })) as never,
  });
  await withServer(router, async (request) => {
    const response = await request('/health');
    assert.equal(response.status, 200);
    assert.equal(queryText, 'SELECT 1');
    const payload = await response.json() as { status: string; database: string; latencyMs: number };
    assert.deepEqual(payload, { status: 'READY', database: 'reachable', latencyMs: payload.latencyMs });
  });
});

test('Casebook POST preserves omitted fields as undefined for safe enrichment', async () => {
  let captured: Record<string, unknown> | undefined;
  const router = createAimiStoreRouter({
    requireAuth: authenticated,
    requireAdminAuth: adminAllowed,
    getOrCreateUser: async () => ({ id: 7 } as never),
    upsertCasebookEntry: async (input) => {
      captured = input as unknown as Record<string, unknown>;
      return { caseKey: 'RELIANCE|2026-12-28' } as never;
    },
  });
  await withServer(router, async (request) => {
    const response = await request('/casebook', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ symbol: 'RELIANCE', spikeDate: '2026-12-28', catalystTag: 'Bulk deal' }),
    });
    assert.equal(response.status, 200);
    assert.equal(captured?.catalystTag, 'Bulk deal');
    for (const field of [
      'rvol', 'deliveryPct', 'sectorRank', 'catalystVerified', 'preSpikeEmaStructure',
      'forwardOutcome5dPct', 'maxAdverseExcursionPct', 'forwardOutcomeMaturityDate',
      'sampleFlag', 'lowSample', 'metadataJson',
    ]) assert.equal(captured?.[field], undefined, `${field} should remain omitted`);
  });
});

test('Casebook POST accepts explicit false and null as intentional field updates', async () => {
  let captured: Record<string, unknown> | undefined;
  const router = createAimiStoreRouter({
    requireAuth: authenticated,
    requireAdminAuth: adminAllowed,
    getOrCreateUser: async () => ({ id: 7 } as never),
    upsertCasebookEntry: async (input) => {
      captured = input as unknown as Record<string, unknown>;
      return { caseKey: 'RELIANCE|2026-12-28' } as never;
    },
  });
  await withServer(router, async (request) => {
    const response = await request('/casebook', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        symbol: 'RELIANCE', spikeDate: '2026-12-28',
        catalystVerified: false, rvol: null, metadataJson: { source: 'NSE' },
      }),
    });
    assert.equal(response.status, 200);
    assert.equal(captured?.catalystVerified, false);
    assert.equal(captured?.rvol, null);
    assert.deepEqual(captured?.metadataJson, { source: 'NSE' });
  });
});


test('Checkpoint POST rejects malformed, blank, and overlong string fields before storage', async () => {
  let writes = 0;
  const router = createAimiStoreRouter({
    requireAuth: authenticated,
    requireAdminAuth: adminAllowed,
    upsertWorkerCheckpoint: async () => { writes += 1; return {} as never; },
  });
  await withServer(router, async (request) => {
    const cases = [
      { workerName: '   ', lastStatus: 'OK' },
      { workerName: 'W'.repeat(129), lastStatus: 'OK' },
      { workerName: 'worker', lastStatus: 'OK', lastRunId: 42 },
      { workerName: 'worker', lastStatus: 'OK', lastRunId: 'R'.repeat(129) },
      { workerName: 'worker', lastStatus: 'OK', lastError: false },
      { workerName: 'worker', lastStatus: 'OK', lastError: 'E'.repeat(501) },
    ];
    for (const body of cases) {
      const response = await request('/checkpoints', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      assert.equal(response.status, 400);
    }
    assert.equal(writes, 0);
  });
});

test('Checkpoint POST preserves omitted cursor and run metadata for patch-safe upserts', async () => {
  let captured: Record<string, unknown> | undefined;
  const router = createAimiStoreRouter({
    requireAuth: authenticated,
    requireAdminAuth: adminAllowed,
    upsertWorkerCheckpoint: async (input) => {
      captured = input as unknown as Record<string, unknown>;
      return {} as never;
    },
  });
  await withServer(router, async (request) => {
    const response = await request('/checkpoints', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ workerName: 'feed-poller', lastStatus: 'RUNNING' }),
    });
    assert.equal(response.status, 200);
    assert.equal(captured?.workerName, 'feed-poller');
    assert.equal(captured?.lastStatus, 'RUNNING');
    for (const field of [
      'lastRunId', 'lastSessionDate', 'cursorJson', 'lastError',
      'lastStartedAt', 'lastCompletedAt',
    ]) assert.equal(captured?.[field], undefined, `${field} should remain omitted`);
  });
});

test('Checkpoint POST accepts bounded strings and explicit nullable values without truncation', async () => {
  let captured: Record<string, unknown> | undefined;
  const router = createAimiStoreRouter({
    requireAuth: authenticated,
    requireAdminAuth: adminAllowed,
    upsertWorkerCheckpoint: async (input) => {
      captured = input as unknown as Record<string, unknown>;
      return {} as never;
    },
  });
  await withServer(router, async (request) => {
    const response = await request('/checkpoints', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        workerName: 'feed-poller',
        lastStatus: 'ok',
        lastRunId: null,
        lastError: 'temporary upstream timeout',
      }),
    });
    assert.equal(response.status, 200);
    assert.equal(captured?.workerName, 'feed-poller');
    assert.equal(captured?.lastStatus, 'OK');
    assert.equal(captured?.lastRunId, null);
    assert.equal(captured?.lastError, 'temporary upstream timeout');
  });
});


test('AIMI write routes enforce documented maximum lengths for required identifiers and text', async () => {
  const writes: string[] = [];
  let userLookups = 0;
  const router = createAimiStoreRouter({
    requireAuth: authenticated,
    requireAdminAuth: adminAllowed,
    getOrCreateUser: async () => { userLookups += 1; return { id: 7 } as never; },
    appendAimiEvent: async (input) => { writes.push('event'); return { eventKey: input.eventKey } as never; },
    upsertCasebookEntry: async (input) => { writes.push('casebook'); return { symbol: input.symbol } as never; },
    recordForecastEntry: async (input) => { writes.push('forecast'); return { forecastKey: input.forecastKey } as never; },
  });
  await withServer(router, async (request) => {
    const post = (path: string, body: Record<string, unknown>) => request(path, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    const validEvent = await post('/events', {
      eventKey: 'K'.repeat(256), eventType: 'E'.repeat(64), source: 'S'.repeat(128), asOfDate: '2026-12-29',
    });
    assert.equal(validEvent.status, 201);
    for (const body of [
      { eventKey: 'K'.repeat(257), eventType: 'ANNOUNCEMENT', source: 'NSE', asOfDate: '2026-12-29' },
      { eventKey: 'K', eventType: 'E'.repeat(65), source: 'NSE', asOfDate: '2026-12-29' },
      { eventKey: 'K', eventType: 'ANNOUNCEMENT', source: 'S'.repeat(129), asOfDate: '2026-12-29' },
    ]) assert.equal((await post('/events', body)).status, 400);

    assert.equal((await post('/casebook', { symbol: 'r'.repeat(32), spikeDate: '2026-12-29' })).status, 200);
    assert.equal((await post('/casebook', { symbol: 'R'.repeat(33), spikeDate: '2026-12-29' })).status, 400);
    assert.equal((await post('/casebook', { symbol: '   ', spikeDate: '2026-12-29' })).status, 400);

    const validForecast = await post('/forecasts', {
      forecastKey: 'F'.repeat(256), symbol: 'r'.repeat(32), asOfDate: '2026-12-29',
      modelVersion: 'M'.repeat(64), thesis: 'T'.repeat(2000),
    });
    assert.equal(validForecast.status, 201);
    for (const body of [
      { forecastKey: 'F'.repeat(257), symbol: 'RELIANCE', asOfDate: '2026-12-29', modelVersion: 'v1', thesis: 'thesis' },
      { forecastKey: 'F', symbol: 'R'.repeat(33), asOfDate: '2026-12-29', modelVersion: 'v1', thesis: 'thesis' },
      { forecastKey: 'F', symbol: 'RELIANCE', asOfDate: '2026-12-29', modelVersion: 'M'.repeat(65), thesis: 'thesis' },
      { forecastKey: 'F', symbol: 'RELIANCE', asOfDate: '2026-12-29', modelVersion: 'v1', thesis: 'T'.repeat(2001) },
    ]) assert.equal((await post('/forecasts', body)).status, 400);
  });
  assert.deepEqual(writes, ['event', 'casebook', 'forecast']);
  assert.equal(userLookups, 3);
});


test('Casebook validates delivery percentage and requires a complete matured outcome bundle', async () => {
  const writes: unknown[] = [];
  const router = createAimiStoreRouter({
    requireAuth: authenticated,
    requireAdminAuth: adminAllowed,
    getOrCreateUser: async () => ({ id: 7 } as never),
    upsertCasebookEntry: async (input) => { writes.push(input); return { caseKey: 'RELIANCE|2026-12-28' } as never; },
  });
  await withServer(router, async (request) => {
    const post = (body: Record<string, unknown>) => request('/casebook', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    const base = { symbol: 'RELIANCE', spikeDate: '2026-12-28' };
    for (const deliveryPct of [-0.01, 100.01, '60']) {
      assert.equal((await post({ ...base, deliveryPct })).status, 400);
    }
    for (const deliveryPct of [0, 60, 100]) {
      assert.equal((await post({ ...base, deliveryPct })).status, 200);
    }
    assert.equal((await post({ ...base, forwardOutcome5dPct: 2 })).status, 400);
    assert.equal((await post({ ...base, maxAdverseExcursionPct: -1, forwardOutcomeMaturityDate: '2026-12-30' })).status, 400);
    assert.equal((await post({ ...base, forwardOutcome5dPct: 2, maxAdverseExcursionPct: -1, forwardOutcomeMaturityDate: '2026-12-30' })).status, 200);
    assert.equal((await post({ ...base, forwardOutcomeMaturityDate: '2026-12-30' })).status, 400);
  });
  assert.equal(writes.length, 4);
});
