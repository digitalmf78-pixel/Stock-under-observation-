import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import type { AddressInfo } from 'node:net';
import { createExpressApp } from '../server.ts';
import {
  assertProductionSecurityConfig,
  createAdminAuthManager,
  validateSessionSecret,
} from './adminAuth.ts';
import { AuthRateLimiter, parseTrustProxyHops } from './authRateLimiter.ts';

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
});





describe('trusted proxy hop configuration', () => {
  it('defaults to no proxy trust and accepts only a bounded explicit hop count', () => {
    assert.equal(parseTrustProxyHops(undefined), false);
    assert.equal(parseTrustProxyHops(''), false);
    assert.equal(parseTrustProxyHops('1'), 1);
    assert.equal(parseTrustProxyHops('2'), 2);
    for (const value of ['true', '0', '6', '-1', '1,2', 'loopback']) {
      assert.throws(() => parseTrustProxyHops(value), /TRUST_PROXY_HOPS/);
    }
  });

  it('uses Express-resolved req.ip when a verified proxy chain is configured', () => {
    const limiter = new AuthRateLimiter();
    const req = {
      headers: { 'x-forwarded-for': '198.51.100.99, 203.0.113.55' },
      ip: '192.0.2.44',
      socket: { remoteAddress: '10.0.0.8' },
      app: { get: (key: string) => key === 'trust proxy' ? 1 : undefined },
    } as unknown as Request;
    assert.equal(limiter.getClientIp(req), '192.0.2.44');
  });
});


describe('logout request throttling', () => {
  it('bounds repeated logout requests per client without sharing the login failure budget', () => {
    const limiter = new AuthRateLimiter({ logoutWindowMs: 60_000, logoutMaxRequests: 2, loginMaxAttempts: 5 });
    const req = {
      headers: {},
      socket: { remoteAddress: '203.0.113.20' },
      app: { get: () => false },
    } as unknown as Request;
    const makeResponse = () => {
      const state = { statusCode: 200, headers: {} as Record<string, string>, body: null as unknown };
      const res = {
        setHeader(name: string, value: string) { state.headers[name] = value; },
        status(code: number) { state.statusCode = code; return this; },
        json(body: unknown) { state.body = body; return this; },
      } as unknown as Response;
      return { res, state };
    };
    let nextCalls = 0;
    const first = makeResponse();
    limiter.logoutRateLimiter(req, first.res, () => { nextCalls += 1; });
    const second = makeResponse();
    limiter.logoutRateLimiter(req, second.res, () => { nextCalls += 1; });
    const third = makeResponse();
    limiter.logoutRateLimiter(req, third.res, () => { nextCalls += 1; });
    assert.equal(nextCalls, 2);
    assert.equal(third.state.statusCode, 429);
    assert.equal(third.state.headers['Retry-After'] !== undefined, true);
    assert.equal(limiter.checkLoginRateLimit('203.0.113.20').allowed, true);
  });
});


describe('admin token revocation persistence', () => {
  it('recovers a valid revocation backup and fails closed when both copies are corrupt', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-revocation-backup-'));
    const revocationStorePath = path.join(tmpDir, '.revoked_tokens.json');
    const secret = 'K8z!4pQv#2026_R3vocationStore_9Lx';
    try {
      const initial = createAdminAuthManager({
        storePath: path.join(tmpDir, '.admin_auth.json'),
        revocationStorePath,
        getEnvPasscode: () => 'Passcode!123456',
        getSessionSecret: () => secret,
        isProduction: true,
      });
      const login = initial.loginWithPasscode('Passcode!123456');
      assert.ok(login.token);
      const backup = {
        [login.token!]: { exp: Date.now() + 60_000, revokedAt: new Date().toISOString() },
      };
      fs.writeFileSync(revocationStorePath + '.bak', JSON.stringify(backup), 'utf8');
      fs.writeFileSync(revocationStorePath, '{corrupt primary', 'utf8');
      const recovered = createAdminAuthManager({
        storePath: path.join(tmpDir, '.admin_auth.json'),
        revocationStorePath,
        getEnvPasscode: () => 'Passcode!123456',
        getSessionSecret: () => secret,
        isProduction: true,
      });
      assert.equal(recovered.verifyToken(login.token), false);
      fs.writeFileSync(revocationStorePath, '{bad primary', 'utf8');
      fs.writeFileSync(revocationStorePath + '.bak', '{bad backup', 'utf8');
      assert.throws(() => createAdminAuthManager({
        storePath: path.join(tmpDir, '.admin_auth.json'),
        revocationStorePath,
        getEnvPasscode: () => 'Passcode!123456',
        getSessionSecret: () => secret,
        isProduction: true,
      }), /corrupt|invalid/i);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('does not report successful logout when revocation persistence fails', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-revocation-write-fail-'));
    const parentFile = path.join(tmpDir, 'not-a-directory');
    fs.writeFileSync(parentFile, 'block directory creation');
    const auth = createAdminAuthManager({
      storePath: path.join(tmpDir, '.admin_auth.json'),
      revocationStorePath: path.join(parentFile, '.revoked_tokens.json'),
      getEnvPasscode: () => 'Passcode!123456',
      getSessionSecret: () => 'R4v0k3!Persist-Key_2026_XyZ#81-Extended',
      isProduction: true,
    });
    const login = auth.loginWithPasscode('Passcode!123456');
    try {
      assert.ok(login.token);
      assert.throws(() => auth.revokeToken(login.token!), /ADMIN_REVOCATION_PERSISTENCE_FAILED/);
      assert.equal(auth.verifyToken(login.token), false, 'token stays revoked in this process while caller receives failure');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});


describe('Brain Sync request throttling', () => {
  it('limits repeated authenticated full Brain runs within a bounded window', () => {
    const limiter = new AuthRateLimiter({ brainRunWindowMs: 60_000, brainRunMaxRequests: 1 });
    let nextCalls = 0;
    const responseState = { statusCode: 200, body: null as unknown, headers: {} as Record<string, string> };
    const response = {
      setHeader(name: string, value: string) { responseState.headers[name] = value; return this; },
      status(code: number) { responseState.statusCode = code; return this; },
      json(body: unknown) { responseState.body = body; return this; },
    } as unknown as Response;
    const next = () => { nextCalls += 1; };
    limiter.brainRunRateLimiter({} as Request, response, next);
    limiter.brainRunRateLimiter({} as Request, response, next);
    assert.equal(nextCalls, 1);
    assert.equal(responseState.statusCode, 429);
    assert.equal(responseState.headers['Retry-After'], '60');
  });
});
