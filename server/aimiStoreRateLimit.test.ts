import assert from 'node:assert/strict';
import test from 'node:test';
import { createFixedWindowRateLimiter } from './routes/aimiStoreRateLimit.ts';

test('fixed-window limiter permits the configured write budget and rejects the next write', () => {
  let now = 1_000;
  const allow = createFixedWindowRateLimiter({ maxRequests: 2, windowMs: 60_000, now: () => now });
  assert.equal(allow('user-a').allowed, true);
  assert.equal(allow('user-a').allowed, true);
  const blocked = allow('user-a');
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.retryAfterSeconds, 60);
  assert.equal(allow('user-b').allowed, true);
  now += 60_000;
  assert.equal(allow('user-a').allowed, true);
});

test('fixed-window limiter validates configuration and handles clock rollback safely', () => {
  assert.throws(() => createFixedWindowRateLimiter({ maxRequests: 0, windowMs: 60_000 }));
  let now = 10_000;
  const allow = createFixedWindowRateLimiter({ maxRequests: 1, windowMs: 60_000, now: () => now });
  assert.equal(allow('user-a').allowed, true);
  now = 5_000;
  assert.equal(allow('user-a').allowed, true);
});
