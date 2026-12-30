import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { Request, Response } from 'express';
import { assertProductionSecurityConfig, createAdminAuthManager, validateSessionSecret } from './adminAuth.ts';

test('Admin auth accepts X-Admin-Token alongside a Firebase Authorization bearer token', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-admin-auth-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));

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

  let nextCalled = false;
  let statusCode = 0;
  let responseBody: unknown;
  const response = {
    status(code: number) { statusCode = code; return this; },
    json(body: unknown) { responseBody = body; return this; },
  } as unknown as Response;

  manager.requireAdminAuth({
    headers: {
      authorization: 'Bearer firebase-user-id-token',
      'x-admin-token': login.token,
    },
  } as unknown as Request, response, () => { nextCalled = true; });

  assert.equal(nextCalled, true);
  assert.equal(statusCode, 0);
  assert.equal(responseBody, undefined);
  assert.equal(manager.getStatus({
    headers: {
      authorization: 'Bearer firebase-user-id-token',
      'x-admin-token': login.token,
    },
  }).authenticated, true);
});

test('Admin auth does not mistake a Firebase bearer token for an Admin session', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-admin-auth-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));

  const sessionSecret = crypto.randomBytes(32).toString('hex');
  const manager = createAdminAuthManager({
    storePath: path.join(directory, 'admin.json'),
    revocationStorePath: path.join(directory, 'revoked.json'),
    getEnvPasscode: () => 'test-admin-passcode',
    getSessionSecret: () => sessionSecret,
    isProduction: false,
  });

  let nextCalled = false;
  let statusCode = 0;
  const response = {
    status(code: number) { statusCode = code; return this; },
    json() { return this; },
  } as unknown as Response;

  manager.requireAdminAuth({
    headers: { authorization: 'Bearer firebase-user-id-token' },
  } as unknown as Request, response, () => { nextCalled = true; });

  assert.equal(nextCalled, false);
  assert.equal(statusCode, 401);
});

test('Admin auth retains Authorization bearer compatibility for existing Admin clients', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-admin-auth-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));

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

  let nextCalled = false;
  const response = {
    status() { return this; },
    json() { return this; },
  } as unknown as Response;

  manager.requireAdminAuth({
    headers: { authorization: `Bearer ${login.token}` },
  } as unknown as Request, response, () => { nextCalled = true; });

  assert.equal(nextCalled, true);
});


test('production startup rejects missing or weak SESSION_SECRET without local fallback', () => {
  assert.equal(validateSessionSecret(undefined, true).valid, false);
  assert.equal(validateSessionSecret('short-secret', true).valid, false);
  assert.throws(
    () => assertProductionSecurityConfig({ NODE_ENV: 'production' } as NodeJS.ProcessEnv),
    /SESSION_SECRET.*missing in production/
  );
  assert.throws(
    () => assertProductionSecurityConfig({
      NODE_ENV: 'production',
      SESSION_SECRET: 'sixchar',
    } as NodeJS.ProcessEnv),
    /SESSION_SECRET must be at least 32 characters/
  );
});

test('production startup accepts a configured strong SESSION_SECRET', () => {
  assert.doesNotThrow(() => assertProductionSecurityConfig({
    NODE_ENV: 'production',
    SESSION_SECRET: crypto.randomBytes(48).toString('base64url'),
  } as NodeJS.ProcessEnv));
});

test('non-production startup does not require SESSION_SECRET', () => {
  assert.doesNotThrow(() => assertProductionSecurityConfig({
    NODE_ENV: 'development',
  } as NodeJS.ProcessEnv));
});


test('Admin logout rejects invalid tokens without mutating revocation storage and persists valid revocation', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-admin-revoke-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const revocationStorePath = path.join(directory, 'revoked.json');
  const manager = createAdminAuthManager({
    storePath: path.join(directory, 'admin.json'),
    revocationStorePath,
    getEnvPasscode: () => 'test-admin-passcode',
    getSessionSecret: () => crypto.randomBytes(32).toString('hex'),
    isProduction: false,
  });
  assert.equal(manager.revokeToken('attacker-controlled.invalid.token'), false);
  assert.equal(fs.existsSync(revocationStorePath), false);
  const login = manager.loginWithPasscode('test-admin-passcode');
  assert.equal(login.ok, true);
  assert.ok(login.token);
  assert.equal(manager.revokeToken(login.token!), true);
  assert.equal(manager.verifyToken(login.token!), false);
  assert.equal(fs.existsSync(revocationStorePath), true);
});
