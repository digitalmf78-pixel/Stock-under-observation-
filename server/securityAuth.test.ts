import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import {
  assertProductionSecurityConfig,
  createAdminAuthManager,
  validateSessionSecret,
} from './adminAuth.ts';
import { AuthRateLimiter } from './authRateLimiter.ts';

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

  it('auto-generates a 256-bit CSPRNG signing key in production when SESSION_SECRET is missing or short instead of crashing', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-auth-secret-'));
    const storePath = path.join(tmpDir, '.admin_auth.json');
    const secretFilePath = path.join(tmpDir, '.session_secret');

    try {
      assert.equal(validateSessionSecret('secret', true).valid, false);
      assert.equal(validateSessionSecret(undefined, true).valid, false);

      // Should NOT throw fatal startup error even when SESSION_SECRET is short/placeholder
      assert.doesNotThrow(() => {
        assertProductionSecurityConfig(
          { NODE_ENV: 'production', SESSION_SECRET: 'secret' } as NodeJS.ProcessEnv,
          secretFilePath
        );
      });

      assert.equal(fs.existsSync(secretFilePath), true);
      const generatedHex = fs.readFileSync(secretFilePath, 'utf-8').trim();
      assert.match(generatedHex, /^[a-f0-9]{64}$/);

      // Admin auth manager in production mode with weak env secret signs & verifies tokens with CSPRNG key
      const auth = createAdminAuthManager({
        storePath,
        getEnvPasscode: () => 'ProdSafePass#2026',
        getSessionSecret: () => '123456',
        isProduction: true,
      });

      const login = auth.loginWithPasscode('ProdSafePass#2026');
      assert.equal(login.ok, true);
      assert.ok(login.token);
      assert.equal(auth.verifyToken(login.token), true);

      // Ensure a token forged with the weak '123456' secret is strictly rejected
      const payloadB64 = Buffer.from(
        JSON.stringify({
          role: 'admin',
          jti: 'forged-jti',
          iat: Date.now(),
          exp: Date.now() + 60_000,
        }),
        'utf8'
      ).toString('base64url');
      const forgedSig = crypto
        .createHmac('sha256', crypto.createHash('sha256').update('123456').digest())
        .update(payloadB64)
        .digest('base64url');
      assert.equal(auth.verifyToken(`${payloadB64}.${forgedSig}`), false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});


