import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import express, { type Request, type Response } from 'express';
import type { AddressInfo } from 'node:net';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { createExpressApp } from '../server.ts';
import { createAimiStoreRouter } from './routes/aimiStoreRoutes.ts';
import { createAuthMiddleware } from '../src/middleware/auth.ts';
import {
  assertProductionSecurityConfig,
  createAdminAuthManager,
  validateSessionSecret,
} from './adminAuth.ts';
import { AuthRateLimiter } from './authRateLimiter.ts';
import { createAgentForecastLifecycleWorker } from './agentForecastLifecycleWorker.ts';

function createMockRes() {
  const resState = {
    statusCode: 200,
    body: null as unknown,
  };
  const res = {
    status(code: number) {
      resState.statusCode = code;
      return this;
    },
    json(payload: unknown) {
      resState.body = payload;
      return this;
    },
  } as unknown as Response;
  return { res, resState };
}

describe('Admin Auth, Cookie Containment & API Security Controls', () => {
  it('supports one-time scrypt setup claim, rejects duplicate setup (409), and validates logins', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-auth-test-'));
    const storePath = path.join(tmpDir, '.admin_auth.json');

    try {
      const auth = createAdminAuthManager({
        storePath,
        getEnvPasscode: () => '',
      });

      assert.equal(auth.getStatus().needsSetup, true);
      assert.equal(auth.getStatus().configuredSource, 'unclaimed');

      const shortAttempt = auth.claimFirstPasscode('123');
      assert.equal(shortAttempt.ok, false);
      assert.equal(shortAttempt.statusCode, 400);

      const claimed = auth.claimFirstPasscode('MySecretPass#2026');
      assert.equal(claimed.ok, true);
      assert.equal(claimed.statusCode, 201);
      assert.ok(claimed.token);

      // Claimed store file must only contain salted scrypt hash (never plaintext passcode)
      const persisted = fs.readFileSync(storePath, 'utf-8');
      assert.equal(persisted.includes('MySecretPass#2026'), false);

      // Re-claiming must fail with 409 Conflict
      const duplicateClaim = auth.claimFirstPasscode('AnotherPass#2026');
      assert.equal(duplicateClaim.ok, false);
      assert.equal(duplicateClaim.statusCode, 409);

      const wrongLogin = auth.loginWithPasscode('WrongPass');
      assert.equal(wrongLogin.ok, false);
      assert.equal(wrongLogin.statusCode, 401);

      const validLogin = auth.loginWithPasscode('MySecretPass#2026');
      assert.equal(validLogin.ok, true);
      assert.ok(validLogin.token);
      assert.equal(auth.verifyToken(validLogin.token), true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('honors ADMIN_PASSCODE env override, enforces requireAdminAuth middleware, and revokes tokens on logout', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-auth-env-'));
    const storePath = path.join(tmpDir, '.admin_auth.json');

    try {
      const auth = createAdminAuthManager({
        storePath,
        getEnvPasscode: () => 'EnvOverrideSecret!99',
      });

      assert.equal(auth.getStatus().configuredSource, 'env');
      assert.equal(auth.getStatus().needsSetup, false);
      assert.equal(auth.loginWithPasscode('bad').statusCode, 401);

      const login = auth.loginWithPasscode('EnvOverrideSecret!99');
      assert.equal(login.ok, true);
      assert.ok(login.token);

      // Unauthenticated request blocked with 401
      let nextCalled = false;
      const unauth = createMockRes();
      auth.requireAdminAuth({ headers: {} } as Request, unauth.res, () => {
        nextCalled = true;
      });
      assert.equal(nextCalled, false);
      assert.equal(unauth.resState.statusCode, 401);

      // Valid Bearer token allowed
      const authedReq = { headers: { authorization: `Bearer ${login.token}` } } as Request;
      const okRes = createMockRes();
      auth.requireAdminAuth(authedReq, okRes.res, () => {
        nextCalled = true;
      });
      assert.equal(nextCalled, true);

      // Revoked token rejected immediately
      auth.revokeToken(authedReq);
      nextCalled = false;
      const afterLogout = createMockRes();
      auth.requireAdminAuth(authedReq, afterLogout.res, () => {
        nextCalled = true;
      });
      assert.equal(nextCalled, false);
      assert.equal(afterLogout.resState.statusCode, 401);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('ensures no NSE runtime cookie file exists under data/ and catalystFetcher keeps cookies out of workspace data/', () => {
    const dataDir = path.join(process.cwd(), 'data');
    if (fs.existsSync(dataDir)) {
      const cookieFiles = fs
        .readdirSync(dataDir)
        .filter((f) => /cookies.*\.json$/i.test(f));
      assert.deepEqual(
        cookieFiles,
        [],
        `Found exposed cookie file(s) inside workspace data/: ${cookieFiles.join(', ')}`
      );
    }

    const catalystFetcherSrc = fs.readFileSync(
      path.join(process.cwd(), 'server', 'catalystFetcher.ts'),
      'utf-8'
    );
    assert.equal(catalystFetcherSrc.includes("os.tmpdir(), 'nse-bse-api-cache'"), true);
    assert.equal(catalystFetcherSrc.includes("cookieDir: path.join(process.cwd(), 'data')"), false);
  });

  it('enforces requireAdminOnRefresh only when refresh is requested and protects Gemini research in server.ts', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-refresh-test-'));
    const storePath = path.join(tmpDir, '.admin_auth.json');

    try {
      const auth = createAdminAuthManager({
        storePath,
        getEnvPasscode: () => 'RefreshSecret!2026',
      });
      const login = auth.loginWithPasscode('RefreshSecret!2026');
      assert.equal(login.ok, true);
      assert.ok(login.token);

      // Unauthenticated cached read (no refresh) must pass
      let nextCalled = false;
      const cachedRes = createMockRes();
      auth.requireAdminOnRefresh(
        { headers: {}, query: {}, body: {} } as unknown as Request,
        cachedRes.res,
        () => {
          nextCalled = true;
        }
      );
      assert.equal(nextCalled, true);

      // Unauthenticated ?refresh=1, ?refresh=true, and body.refresh=true must be blocked with 401
      for (const reqShape of [
        { headers: {}, query: { refresh: '1' }, body: {} },
        { headers: {}, query: { refresh: 'true' }, body: {} },
        { headers: {}, query: {}, body: { refresh: true } },
      ]) {
        nextCalled = false;
        const blocked = createMockRes();
        auth.requireAdminOnRefresh(reqShape as unknown as Request, blocked.res, () => {
          nextCalled = true;
        });
        assert.equal(nextCalled, false);
        assert.equal(blocked.resState.statusCode, 401);
      }

      // Authenticated ?refresh=1 passes cleanly
      nextCalled = false;
      const allowed = createMockRes();
      auth.requireAdminOnRefresh(
        {
          headers: { authorization: `Bearer ${login.token}` },
          query: { refresh: '1' },
          body: {},
        } as unknown as Request,
        allowed.res,
        () => {
          nextCalled = true;
        }
      );
      assert.equal(nextCalled, true);

      // Verify server.ts routes wire auth middleware cleanly
      const serverSrc = fs.readFileSync(path.join(process.cwd(), 'server.ts'), 'utf-8');
      assert.equal(
        serverSrc.includes("app.post('/api/ecms/gemini-research', adminAuth.requireAdminAuth"),
        true
      );
      assert.equal(
        serverSrc.includes("app.get('/api/stock/:symbol/live-quote', adminAuth.requireAdminOnRefresh"),
        true
      );
      assert.equal(
        serverSrc.includes("app.post('/api/stocks/live-quotes', adminAuth.requireAdminOnRefresh"),
        true
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('ignores spoofable X-Forwarded-For headers when trustProxy is disabled in AuthRateLimiter', () => {
    const directLimiter = new AuthRateLimiter({
      loginMaxAttempts: 2,
      loginWindowMs: 60_000,
    });

    const spoofedReq1 = {
      headers: { 'x-forwarded-for': '198.51.100.1' },
      socket: { remoteAddress: '::ffff:203.0.113.9' },
      app: { get: () => false },
    } as unknown as Request;
    const spoofedReq2 = {
      headers: { 'x-forwarded-for': '198.51.100.2' },
      socket: { remoteAddress: '::ffff:203.0.113.9' },
      app: { get: () => false },
    } as unknown as Request;

    assert.equal(directLimiter.getClientIp(spoofedReq1), '203.0.113.9');
    assert.equal(directLimiter.getClientIp(spoofedReq2), '203.0.113.9');

    // Rotating X-Forwarded-For cannot bypass brute-force throttling on the real client IP
    directLimiter.recordFailedLogin(directLimiter.getClientIp(spoofedReq1), 1000);
    directLimiter.recordFailedLogin(directLimiter.getClientIp(spoofedReq2), 1100);
    const blocked = directLimiter.checkLoginRateLimit(directLimiter.getClientIp(spoofedReq2), 1200);
    assert.equal(blocked.allowed, false);

    // When trustProxy is enabled, use Express-resolved req.ip or rightmost proxy hop
    const proxiedLimiter = new AuthRateLimiter({ trustProxy: true });
    const proxiedReq = {
      headers: { 'x-forwarded-for': '1.2.3.4, 198.51.100.77' },
      socket: { remoteAddress: '10.0.0.1' },
    } as unknown as Request;
    assert.equal(proxiedLimiter.getClientIp(proxiedReq), '198.51.100.77');
  });

  it('throws an explicit error (fails closed) in production when SESSION_SECRET is missing or short', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-auth-secret-'));
    const secretFilePath = path.join(tmpDir, '.session_secret');

    try {
      assert.equal(validateSessionSecret('secret', true).valid, false);
      assert.equal(validateSessionSecret(undefined, true).valid, false);

      // Must throw fatal startup error when SESSION_SECRET is short/placeholder
      assert.throws(() => {
        assertProductionSecurityConfig(
          { NODE_ENV: 'production', SESSION_SECRET: 'secret' } as NodeJS.ProcessEnv,
          secretFilePath
        );
      }, /Production security configuration error/);

      assert.equal(fs.existsSync(secretFilePath), false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('requires admin auth on custom footprint thresholds, footprint fundamental refreshes, and advisor chat while allowing default cached scan', async () => {
    const prevPasscode = process.env.ADMIN_PASSCODE;
    process.env.ADMIN_PASSCODE = 'FootprintAdvisorSecret!2026';

    const app = await createExpressApp({
      skipPipelineWarmup: true,
      serveFrontend: false,
    });
    const server = app.listen(0);
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const address = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${address.port}`;

    try {
      // Unauthenticated default cached scan (min20=10&min60=5) is permitted
      const defaultScanRes = await fetch(`${baseUrl}/api/institutional-footprint/scan?min20=10&min60=5`);
      assert.equal(defaultScanRes.status, 200);

      // Unauthenticated custom threshold scan is blocked with 401
      const customScanBlocked = await fetch(`${baseUrl}/api/institutional-footprint/scan?min20=12&min60=6`);
      assert.equal(customScanBlocked.status, 401);

      // Unauthenticated refresh-fundamentals & advisor chat are blocked with 401
      const refreshBlocked = await fetch(`${baseUrl}/api/institutional-footprint/refresh-fundamentals`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ min20: 10, min60: 5 }),
      });
      assert.equal(refreshBlocked.status, 401);

      const chatBlocked = await fetch(`${baseUrl}/api/advisor/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: 'Top setups?' }),
      });
      assert.equal(chatBlocked.status, 401);

      const memoryBlocked = await fetch(`${baseUrl}/api/advisor/memory`);
      assert.equal(memoryBlocked.status, 401);

      const forecastLedgerBlocked = await fetch(`${baseUrl}/api/agent/forecast-ledger`);
      assert.equal(forecastLedgerBlocked.status, 401);
      const forecastCalibrationBlocked = await fetch(`${baseUrl}/api/agent/forecast-calibration`);
      assert.equal(forecastCalibrationBlocked.status, 401);

      const annRefreshBlocked = await fetch(`${baseUrl}/api/market-announcements?refresh=1`);
      assert.equal(annRefreshBlocked.status, 401);

      const digestBlocked = await fetch(`${baseUrl}/api/telegram/send-eod-digest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dryRun: true }),
      });
      assert.equal(digestBlocked.status, 401);

      // Obtain admin token and confirm custom scan passes auth gate
      const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: 'FootprintAdvisorSecret!2026' }),
      });
      assert.equal(loginRes.status, 200);
      const loginJson = (await loginRes.json()) as { token?: string };
      assert.ok(loginJson.token);

      const memoryAuthed = await fetch(`${baseUrl}/api/advisor/memory`, {
        headers: { Authorization: `Bearer ${loginJson.token}` },
      });
      assert.equal(memoryAuthed.status, 200);

      const forecastLedgerAuthed = await fetch(`${baseUrl}/api/agent/forecast-ledger`, {
        headers: { Authorization: `Bearer ${loginJson.token}` },
      });
      assert.equal(forecastLedgerAuthed.status, 200);
      const forecastCalibrationAuthed = await fetch(`${baseUrl}/api/agent/forecast-calibration`, {
        headers: { Authorization: `Bearer ${loginJson.token}` },
      });
      assert.equal(forecastCalibrationAuthed.status, 200);

      const invalidThresholds = await fetch(`${baseUrl}/api/institutional-footprint/scan?min20=2&min60=1`, {
        headers: { Authorization: `Bearer ${loginJson.token}` },
      });
      assert.equal(invalidThresholds.status, 400);
      const customScanAuthed = await fetch(`${baseUrl}/api/institutional-footprint/scan?min20=12&min60=6`, {
        headers: { Authorization: `Bearer ${loginJson.token}` },
      });
      assert.equal(customScanAuthed.status, 200);
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
      if (prevPasscode === undefined) {
        delete process.env.ADMIN_PASSCODE;
      } else {
        process.env.ADMIN_PASSCODE = prevPasscode;
      }
    }
  });

  it('protects GET /api/agent/forecast-lifecycle-status with admin auth and returns HTTP 503 when state is corrupt without valid backup', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lifecycle-status-api-'));
    const statePath = path.join(tmpDir, 'agent_forecast_lifecycle_state.json');
    const prevPasscode = process.env.ADMIN_PASSCODE;
    process.env.ADMIN_PASSCODE = 'LifecycleStatusSecret!2026';

    const worker = createAgentForecastLifecycleWorker({
      statePath,
      ledger: {
        read: () => ({
          schemaVersion: 1,
          revision: 1,
          updatedAtUtc: '2026-12-29T01:00:00.000Z',
          events: [
            {
              schemaVersion: 1 as const,
              recordId: 'r-1',
              forecastId: 'f'.repeat(64),
              eventType: 'ISSUED' as const,
              recordedAtUtc: '2026-12-29T01:00:00.000Z',
              issue: { symbol: 'AAA' },
            },
          ],
        } as never),
        async resolveFromBars() {
          return { status: 'RESOLVED', event: {} as never };
        },
      },
      priceSource: {
        getLatestSessionRefIso: () => '2026-12-29',
        getHistoryForSymbol: () => [],
      },
      now: () => new Date('2026-12-29T04:00:00.000Z'),
    });

    await worker.runCycle();

    const app = await createExpressApp({
      skipPipelineWarmup: true,
      serveFrontend: false,
      getForecastLifecycleStatus: () => ({
        ...worker.getStatus(),
        scheduler: { enabled: false, running: false, intervalMs: null },
      }),
    });
    const server = app.listen(0);
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const address = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${address.port}`;

    try {
      const unauth = await fetch(`${baseUrl}/api/agent/forecast-lifecycle-status`);
      assert.equal(unauth.status, 401);

      const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: 'LifecycleStatusSecret!2026' }),
      });
      assert.equal(loginRes.status, 200);
      const { token } = (await loginRes.json()) as { token: string };

      const okRes = await fetch(`${baseUrl}/api/agent/forecast-lifecycle-status`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(okRes.status, 200);
      const okBody = (await okRes.json()) as Record<string, unknown>;
      assert.equal(okBody.lastProcessedForecastId, 'f'.repeat(64));
      assert.equal(okBody.totalCycles, 1);
      assert.equal(okBody.totalResolved, 1);
      assert.equal(okBody.lastCycleAt, '2026-12-29T04:00:00.000Z');
      assert.equal(okBody.lastError, null);
      assert.ok(okBody.lastResult);

      // Corrupt primary state JSON and delete .bak so recovery cannot silently fall back to empty default
      fs.writeFileSync(statePath, '{CORRUPT_STATE', 'utf8');
      if (fs.existsSync(`${statePath}.bak`)) {
        fs.unlinkSync(`${statePath}.bak`);
      }

      const failRes = await fetch(`${baseUrl}/api/agent/forecast-lifecycle-status`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(failRes.status, 503);
      const failBody = (await failRes.json()) as { status?: string; error?: string };
      assert.equal(failBody.status, 'UNAVAILABLE');
      assert.ok(failBody.error);
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
      fs.rmSync(tmpDir, { recursive: true, force: true });
      if (prevPasscode === undefined) {
        delete process.env.ADMIN_PASSCODE;
      } else {
        process.env.ADMIN_PASSCODE = prevPasscode;
      }
    }
  });

  it('enforces 401 unauthenticated and 403 non-admin on /api/aimi-store/* routes while allowing verified admins', async () => {
    const prevPasscode = process.env.ADMIN_PASSCODE;
    process.env.ADMIN_PASSCODE = 'AimiStoreAdminSecret!2026';

    const liveApp = await createExpressApp({
      skipPipelineWarmup: true,
      serveFrontend: false,
    });
    const liveServer = liveApp.listen(0);
    await new Promise<void>((resolve) => liveServer.once('listening', resolve));
    const liveAddress = liveServer.address() as AddressInfo;
    const liveBaseUrl = `http://127.0.0.1:${liveAddress.port}`;

    try {
      const endpoints: Array<{ method: 'GET' | 'POST'; path: string; body?: Record<string, unknown> }> = [
        { method: 'GET', path: '/api/aimi-store/events' },
        {
          method: 'POST',
          path: '/api/aimi-store/events',
          body: { eventKey: 'evt-1', eventType: 'TEST', source: 'TEST', asOfDate: '2026-12-29' },
        },
        { method: 'GET', path: '/api/aimi-store/casebook' },
        {
          method: 'POST',
          path: '/api/aimi-store/casebook',
          body: { symbol: 'INFY', spikeDate: '2026-12-29' },
        },
        { method: 'GET', path: '/api/aimi-store/forecasts' },
        {
          method: 'POST',
          path: '/api/aimi-store/forecasts',
          body: {
            forecastKey: 'fc-1',
            symbol: 'INFY',
            modelVersion: 'v1',
            thesis: 'Test thesis',
            asOfDate: '2026-12-29',
          },
        },
        { method: 'GET', path: '/api/aimi-store/checkpoints' },
        {
          method: 'POST',
          path: '/api/aimi-store/checkpoints',
          body: { workerName: 'lifecycle', lastStatus: 'OK' },
        },
      ];

      for (const ep of endpoints) {
        const res = await fetch(`${liveBaseUrl}${ep.path}`, {
          method: ep.method,
          headers: ep.body ? { 'Content-Type': 'application/json' } : undefined,
          body: ep.body ? JSON.stringify(ep.body) : undefined,
        });
        assert.equal(res.status, 401, `Expected 401 unauthenticated for ${ep.method} ${ep.path}`);
      }
    } finally {
      await new Promise<void>((resolve, reject) => {
        liveServer.close((err) => (err ? reject(err) : resolve()));
      });
      if (prevPasscode === undefined) {
        delete process.env.ADMIN_PASSCODE;
      } else {
        process.env.ADMIN_PASSCODE = prevPasscode;
      }
    }

    let storeCallCount = 0;
    const mockStore = {
      async getOrCreateUser(uid: string, email: string) {
        storeCallCount++;
        return { id: 'user-db-id', firebaseUid: uid, email, createdAt: new Date() };
      },
      async appendAimiEvent() {
        storeCallCount++;
        return { id: 1 };
      },
      async listAimiEvents() {
        storeCallCount++;
        return [];
      },
      async upsertCasebookEntry() {
        storeCallCount++;
        return { id: 1 };
      },
      async listCasebookEntries() {
        storeCallCount++;
        return [];
      },
      async recordForecastEntry() {
        storeCallCount++;
        return { id: 1 };
      },
      async listForecastLedgerEntries() {
        storeCallCount++;
        return [];
      },
      async upsertWorkerCheckpoint() {
        storeCallCount++;
        return { workerName: 'lifecycle' };
      },
      async listWorkerCheckpoints() {
        storeCallCount++;
        return [];
      },
    };

    const { requireAuth, requireAdminRole } = createAuthMiddleware({
      verifyAdminSessionToken: (token) => token === 'valid-admin-passcode-token',
      verifyIdToken: async (token) => {
        if (token === 'fb.non.admin') {
          return {
            uid: 'user-regular',
            email: 'user@example.com',
            email_verified: true,
          } as unknown as DecodedIdToken;
        }
        if (token === 'fb.unverified.email') {
          return {
            uid: 'user-unverified',
            email: 'ops-admin@example.com',
            email_verified: false,
          } as unknown as DecodedIdToken;
        }
        if (token === 'fb.claim.admin') {
          return {
            uid: 'user-claim-admin',
            email: 'claim-admin@example.com',
            email_verified: true,
            admin: true,
          } as unknown as DecodedIdToken;
        }
        if (token === 'fb.uid.admin') {
          return {
            uid: 'allowlisted-uid',
            email: 'uid-admin@example.com',
            email_verified: true,
          } as unknown as DecodedIdToken;
        }
        if (token === 'fb.email.admin') {
          return {
            uid: 'user-email-admin',
            email: 'Ops-Admin@Example.com',
            email_verified: true,
          } as unknown as DecodedIdToken;
        }
        throw new Error('Invalid Firebase ID token');
      },
      getAdminUids: () => ['allowlisted-uid'],
      getAdminEmails: () => ['ops-admin@example.com'],
    });

    const isolatedApp = express();
    isolatedApp.use(express.json());
    isolatedApp.use(
      '/api/aimi-store',
      createAimiStoreRouter({
        requireAuthMiddleware: requireAuth,
        requireAdminMiddleware: requireAdminRole,
        store: mockStore as never,
      }),
    );

    const isolatedServer = isolatedApp.listen(0);
    await new Promise<void>((resolve) => isolatedServer.once('listening', resolve));
    const isolatedAddr = isolatedServer.address() as AddressInfo;
    const isolatedBaseUrl = `http://127.0.0.1:${isolatedAddr.port}`;

    try {
      // Malformed / invalid token -> 401 and store untouched
      const badTokenRes = await fetch(`${isolatedBaseUrl}/api/aimi-store/events`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer not-a-jwt',
        },
        body: JSON.stringify({ eventKey: 'k1', eventType: 'T', source: 'S', asOfDate: '2026-12-29' }),
      });
      assert.equal(badTokenRes.status, 401);
      assert.equal(storeCallCount, 0);

      // Authenticated non-admin Firebase user -> 403 across reads & mutations, store untouched
      for (const reqSpec of [
        { method: 'GET', path: '/api/aimi-store/events' },
        {
          method: 'POST',
          path: '/api/aimi-store/events',
          body: { eventKey: 'k1', eventType: 'T', source: 'S', asOfDate: '2026-12-29' },
        },
        {
          method: 'POST',
          path: '/api/aimi-store/casebook',
          body: { symbol: 'TCS', spikeDate: '2026-12-29' },
        },
        {
          method: 'POST',
          path: '/api/aimi-store/forecasts',
          body: { forecastKey: 'f1', symbol: 'TCS', modelVersion: 'v1', thesis: 'x', asOfDate: '2026-12-29' },
        },
        {
          method: 'POST',
          path: '/api/aimi-store/checkpoints',
          body: { workerName: 'lifecycle', lastStatus: 'OK' },
        },
      ]) {
        const forbiddenRes = await fetch(`${isolatedBaseUrl}${reqSpec.path}`, {
          method: reqSpec.method,
          headers: {
            Authorization: 'Bearer fb.non.admin',
            ...(reqSpec.body ? { 'Content-Type': 'application/json' } : {}),
          },
          body: reqSpec.body ? JSON.stringify(reqSpec.body) : undefined,
        });
        assert.equal(forbiddenRes.status, 403, `Expected 403 for non-admin ${reqSpec.method} ${reqSpec.path}`);
      }
      assert.equal(storeCallCount, 0);

      // Unverified email matching AIMI_ADMIN_EMAILS must fail closed -> 403
      const unverifiedRes = await fetch(`${isolatedBaseUrl}/api/aimi-store/checkpoints`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer fb.unverified.email',
        },
        body: JSON.stringify({ workerName: 'lifecycle', lastStatus: 'OK' }),
      });
      assert.equal(unverifiedRes.status, 403);
      assert.equal(storeCallCount, 0);

      // Verified admins succeed (claim admin, UID allowlist, verified email allowlist, passcode session)
      const claimAdminRes = await fetch(`${isolatedBaseUrl}/api/aimi-store/events`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer fb.claim.admin',
        },
        body: JSON.stringify({ eventKey: 'k2', eventType: 'T', source: 'S', asOfDate: '2026-12-29' }),
      });
      assert.equal(claimAdminRes.status, 201);

      const uidAdminRes = await fetch(`${isolatedBaseUrl}/api/aimi-store/checkpoints`, {
        headers: { Authorization: 'Bearer fb.uid.admin' },
      });
      assert.equal(uidAdminRes.status, 200);

      const emailAdminRes = await fetch(`${isolatedBaseUrl}/api/aimi-store/casebook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer fb.email.admin',
        },
        body: JSON.stringify({ symbol: 'TCS', spikeDate: '2026-12-29' }),
      });
      assert.equal(emailAdminRes.status, 200);

      const passcodeAdminRes = await fetch(`${isolatedBaseUrl}/api/aimi-store/forecasts`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer valid-admin-passcode-token',
        },
        body: JSON.stringify({
          forecastKey: 'f2',
          symbol: 'TCS',
          modelVersion: 'v1',
          thesis: 'Verified admin thesis',
          asOfDate: '2026-12-29',
        }),
      });
      assert.equal(passcodeAdminRes.status, 201);
      assert.ok(storeCallCount >= 4);
    } finally {
      await new Promise<void>((resolve, reject) => {
        isolatedServer.close((err) => (err ? reject(err) : resolve()));
      });
    }
  });

  it('falls back to SQL_USER and SQL_PASSWORD in drizzle.config.ts when SQL_ADMIN_* are unset without leaking secrets', async () => {
    const keys = ['SQL_HOST', 'SQL_DB_NAME', 'SQL_USER', 'SQL_PASSWORD', 'SQL_ADMIN_USER', 'SQL_ADMIN_PASSWORD'] as const;
    const saved: Partial<Record<(typeof keys)[number], string | undefined>> = {};
    for (const k of keys) {
      saved[k] = process.env[k];
    }

    try {
      process.env.SQL_HOST = '127.0.0.1';
      process.env.SQL_DB_NAME = 'aimi_test_db';
      process.env.SQL_USER = 'runtime_user';
      process.env.SQL_PASSWORD = 'runtime_test_password';
      delete process.env.SQL_ADMIN_USER;
      delete process.env.SQL_ADMIN_PASSWORD;

      const mod = (await import('../src/db/drizzle.config.ts')) as {
        resolveDrizzleDbCredentials: (env?: NodeJS.ProcessEnv) => {
          host: string;
          user: string;
          password: string;
          database: string;
          ssl: false;
        };
      };

      const fallbackCreds = mod.resolveDrizzleDbCredentials({
        SQL_HOST: '10.0.0.5',
        SQL_DB_NAME: 'aimi_db',
        SQL_USER: 'aimi_user',
        SQL_PASSWORD: 'test-runtime-password',
      } as unknown as NodeJS.ProcessEnv);
      assert.equal(fallbackCreds.host, '10.0.0.5');
      assert.equal(fallbackCreds.database, 'aimi_db');
      assert.equal(fallbackCreds.user, 'aimi_user');
      assert.equal(fallbackCreds.password, 'test-runtime-password');

      const adminOverrideCreds = mod.resolveDrizzleDbCredentials({
        SQL_HOST: '10.0.0.5',
        SQL_DB_NAME: 'aimi_db',
        SQL_USER: 'aimi_user',
        SQL_PASSWORD: 'test-runtime-password',
        SQL_ADMIN_USER: 'aimi_admin',
        SQL_ADMIN_PASSWORD: 'test-admin-password',
      } as unknown as NodeJS.ProcessEnv);
      assert.equal(adminOverrideCreds.user, 'aimi_admin');
      assert.equal(adminOverrideCreds.password, 'test-admin-password');

      assert.throws(
        () =>
          mod.resolveDrizzleDbCredentials({
            SQL_HOST: '10.0.0.5',
            SQL_DB_NAME: 'aimi_db',
          } as unknown as NodeJS.ProcessEnv),
        /SQL_ADMIN_USER or SQL_USER/,
      );

      assert.throws(
        () =>
          mod.resolveDrizzleDbCredentials({
            SQL_HOST: '10.0.0.5',
            SQL_DB_NAME: 'aimi_db',
            SQL_USER: 'aimi_user',
          } as unknown as NodeJS.ProcessEnv),
        /SQL_ADMIN_PASSWORD or SQL_PASSWORD/,
      );
    } finally {
      for (const k of keys) {
        if (saved[k] === undefined) {
          delete process.env[k];
        } else {
          process.env[k] = saved[k];
        }
      }
    }
  });
});



