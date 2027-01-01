import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isTransientDbError, withTransientDbRetry } from '../src/db/index.ts';

describe('DB transient error detection and retry', () => {
  it('classifies transient connection/timeout/SQLSTATE errors including wrapped causes', () => {
    assert.equal(isTransientDbError(new Error('Connection terminated due to connection timeout')), true);
    assert.equal(isTransientDbError(new Error('timeout exceeded when trying to connect')), true);
    assert.equal(isTransientDbError(new Error('Connection terminated unexpectedly')), true);
    assert.equal(isTransientDbError(Object.assign(new Error('reset'), { code: 'ECONNRESET' })), true);
    assert.equal(isTransientDbError(Object.assign(new Error('shutdown'), { code: '57P01' })), true);
    assert.equal(isTransientDbError(Object.assign(new Error('conn fail'), { code: '08006' })), true);
    assert.equal(
      isTransientDbError(
        new Error('Database query failed', {
          cause: new Error('Connection terminated unexpectedly'),
        }),
      ),
      true,
    );
  });

  it('does not classify permanent, syntax, pool-closed, or domain conflict errors as transient', () => {
    assert.equal(isTransientDbError(new Error('syntax error at or near "FROM"')), false);
    assert.equal(isTransientDbError(new Error('Cannot use a pool after calling end on the pool')), false);
    assert.equal(isTransientDbError(new Error('FORECAST_LEDGER_EVENT_CONFLICT')), false);
    assert.equal(isTransientDbError(new Error('FORECAST_ALREADY_TERMINAL')), false);
    assert.equal(isTransientDbError(Object.assign(new Error('unique violation'), { code: '23505' })), false);
    assert.equal(isTransientDbError(null), false);
    assert.equal(isTransientDbError('plain string error'), false);
  });

  it('retries transient errors with bounded backoff and returns on recovery', async () => {
    let attempts = 0;
    const delays: number[] = [];

    const result = await withTransientDbRetry(
      async () => {
        attempts += 1;
        if (attempts < 3) {
          throw new Error('Connection terminated due to connection timeout');
        }
        return 'ok';
      },
      {
        maxRetries: 2,
        baseDelayMs: 50,
        sleep: async (ms) => {
          delays.push(ms);
        },
      },
    );

    assert.equal(result, 'ok');
    assert.equal(attempts, 3);
    assert.equal(delays.length, 2);
    assert.equal(delays[0]! >= 50, true);
    assert.equal(delays[1]! >= 100, true);
  });

  it('fails fast on permanent errors and stops after maxRetries on persistent transient errors', async () => {
    let permanentAttempts = 0;
    await assert.rejects(
      () =>
        withTransientDbRetry(
          async () => {
            permanentAttempts += 1;
            throw new Error('FORECAST_LEDGER_EVENT_CONFLICT');
          },
          { maxRetries: 2, baseDelayMs: 10, sleep: async () => {} },
        ),
      /FORECAST_LEDGER_EVENT_CONFLICT/,
    );
    assert.equal(permanentAttempts, 1);

    let transientAttempts = 0;
    await assert.rejects(
      () =>
        withTransientDbRetry(
          async () => {
            transientAttempts += 1;
            throw new Error('timeout exceeded when trying to connect');
          },
          { maxRetries: 2, baseDelayMs: 10, sleep: async () => {} },
        ),
      /timeout exceeded when trying to connect/,
    );
    assert.equal(transientAttempts, 3);
  });
});
