import assert from 'node:assert/strict';
import test from 'node:test';
import type { Request, Response } from 'express';
import { adminAuth } from '../lib/firebase-admin.ts';
import { requireAuth } from './auth.ts';

function mockResponse() {
  const state: { statusCode: number; body: unknown } = { statusCode: 200, body: null };
  const response = {
    status(code: number) { state.statusCode = code; return this; },
    json(body: unknown) { state.body = body; return this; },
  } as unknown as Response;
  return { response, state };
}

test('Firebase middleware verifies signature and revocation status', async () => {
  const auth = adminAuth as unknown as { verifyIdToken: (token: string, checkRevoked?: boolean) => Promise<Record<string, unknown>> };
  const original = auth.verifyIdToken;
  let checkRevoked: boolean | undefined;
  auth.verifyIdToken = async (_token, revoked) => {
    checkRevoked = revoked;
    return { uid: 'test-user' };
  };
  try {
    const { response, state } = mockResponse();
    let nextCalled = false;
    const req = { headers: { authorization: 'Bearer valid.firebase.token' } } as Request;
    await requireAuth(req as never, response, () => { nextCalled = true; });
    assert.equal(nextCalled, true);
    assert.equal(checkRevoked, true);
    assert.equal((req as Request & { user?: { uid?: string } }).user?.uid, 'test-user');
    assert.equal(state.statusCode, 200);
  } finally {
    auth.verifyIdToken = original;
  }
});

test('Firebase revoked/invalid token errors return 401 while infrastructure failures return 503', async () => {
  const auth = adminAuth as unknown as { verifyIdToken: (token: string, checkRevoked?: boolean) => Promise<Record<string, unknown>> };
  const original = auth.verifyIdToken;
  try {
    for (const code of ['auth/id-token-revoked', 'auth/invalid-id-token']) {
      auth.verifyIdToken = async () => { throw Object.assign(new Error('rejected'), { code }); };
      const { response, state } = mockResponse();
      await requireAuth({ headers: { authorization: 'Bearer invalid.firebase.token' } } as Request, response, () => {
        assert.fail('next must not run for invalid tokens');
      });
      assert.equal(state.statusCode, 401);
    }
    auth.verifyIdToken = async () => { throw Object.assign(new Error('network unavailable'), { code: 'app/network-error' }); };
    const { response, state } = mockResponse();
    await requireAuth({ headers: { authorization: 'Bearer valid.firebase.token' } } as Request, response, () => {
      assert.fail('next must not run when Firebase verification is unavailable');
    });
    assert.equal(state.statusCode, 503);
  } finally {
    auth.verifyIdToken = original;
  }
});
