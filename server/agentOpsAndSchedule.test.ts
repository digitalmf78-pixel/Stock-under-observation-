import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { createExpressApp } from '../server.ts';
import { checkSqlHealth } from '../src/db/index.ts';
import { createAuthMiddleware } from '../src/middleware/auth.ts';
import {
  createAgentOpsAlertEmitter,
  sanitizeOpsAlertText,
  type AgentOpsAlertSenderInput,
} from './agentOpsAlert.ts';
import {
  createAgentScheduleCatchup,
  getIstDateParts,
  type AgentScheduleCatchupState,
} from './agentScheduleCatchup.ts';
import {
  safeSqlErrorMessage,
  writeWorkerStateSqlFirst,
  type WorkerCheckpointSqlPort,
} from './workerCheckpointSql.ts';

function makeMemoryCheckpointPort<T extends object>() {
  let stored: T | null = null;
  const writes: T[] = [];
  const port: WorkerCheckpointSqlPort<T> = {
    async read() {
      return stored ? structuredClone(stored) : null;
    },
    async write(state) {
      stored = structuredClone(state);
      writes.push(structuredClone(state));
    },
  };
  return { port, writes, getStored: () => stored };
}

describe('Step 3: Operational Health, Missed-Run Catch-Up & Throttled Ops Alerts', () => {
  it('returns non-sensitive SQL health status without leaking credentials, hosts, or raw DB errors', async () => {
    const unconfigured = await checkSqlHealth({
      isConfigured: () => false,
    });
    assert.deepEqual(unconfigured, { configured: false, ok: false, status: 'UNCONFIGURED' });

    const healthy = await checkSqlHealth({
      isConfigured: () => true,
      executePing: async () => ({ rows: [{ '?column?': 1 }] }),
    });
    assert.deepEqual(healthy, { configured: true, ok: true, status: 'OK' });

    const failing = await checkSqlHealth({
      isConfigured: () => true,
      executePing: async () => {
        throw new Error('connect ECONNREFUSED /cloudsql/proj:reg:inst password=super-secret-value');
      },
    });
    assert.deepEqual(failing, { configured: true, ok: false, status: 'UNAVAILABLE' });
    const serialized = JSON.stringify(failing);
    assert.equal(serialized.includes('cloudsql'), false);
    assert.equal(serialized.includes('super-secret'), false);
    assert.equal(serialized.includes('ECONNREFUSED'), false);

    const timedOut = await checkSqlHealth({
      isConfigured: () => true,
      timeoutMs: 25,
      executePing: () => new Promise(() => undefined),
    });
    assert.deepEqual(timedOut, { configured: true, ok: false, status: 'UNAVAILABLE' });
  });

  it('extends GET /api/health with non-sensitive sql and aimiWorkers readiness summary', async () => {
    const nowIso = new Date().toISOString();
    const staleIso = new Date(Date.now() - 4 * 60 * 60_000).toISOString();

    const app = await createExpressApp({
      skipPipelineWarmup: true,
      serveFrontend: false,
      checkSqlHealth: async () => ({ configured: true, ok: true, status: 'OK' }),
      getFeedPollerStatus: async () => ({
        lastCycleStatus: 'SUCCESS',
        lastCycleCompletedAtUtc: nowIso,
      }),
      getPriceContextStatus: async () => ({
        lastCycleStatus: 'PARTIAL',
        lastCycleCompletedAtUtc: staleIso,
      }),
      getForecastLifecycleStatus: () => ({
        running: false,
        totalCycles: 4,
        lastCycleAt: nowIso,
        lastError: null,
        lastResult: {
          status: 'SUCCESS',
          scanned: 10,
          resolved: 0,
          waitingForMaturity: 10,
          dataQualityBlocked: 0,
          alreadyTerminal: 0,
          errors: [],
          asOfSessionDate: '2026-12-30',
          completedAtUtc: nowIso,
        },
        lastProcessedForecastId: null,
        totalResolved: 0,
        maxPerCycle: 100,
        persistedState: {
          schemaVersion: 1,
          lastProcessedForecastId: null,
          totalCycles: 4,
          totalResolved: 0,
          lastCycleAt: nowIso,
          lastError: null,
          lastResult: {
            status: 'SUCCESS',
            scanned: 10,
            resolved: 0,
            waitingForMaturity: 10,
            dataQualityBlocked: 0,
            alreadyTerminal: 0,
            errors: [],
            asOfSessionDate: '2026-12-30',
            completedAtUtc: nowIso,
          },
        },
        limitations: [],
        scheduler: { enabled: true, running: true, intervalMs: 60_000 },
      }),
      getForecastGenerationStatus: async () => {
        throw new Error('postgresql://user:TopSecretPass@10.0.0.9/db failed');
      },
      getBrainBriefMeta: () => ({
        lastUpdatedUtc: nowIso,
        lastProcessedSessionDate: '2026-12-30',
        synthesisMode: 'GEMINI',
      }),
    });

    const server = app.listen(0);
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const addr = server.address() as AddressInfo;

    try {
      const res = await fetch(`http://127.0.0.1:${addr.port}/api/health`);
      assert.equal(res.status, 200);
      const rawText = await res.text();
      const body = JSON.parse(rawText) as {
        status: string;
        sql: { configured: boolean; ok: boolean; status: string };
        aimiWorkers: Record<string, { status: string; lastCycleAt: string | null; stale: boolean }>;
      };

      assert.equal(body.status, 'ok');
      assert.deepEqual(body.sql, { configured: true, ok: true, status: 'OK' });
      assert.equal(body.aimiWorkers.feedPoller.status, 'SUCCESS');
      assert.equal(body.aimiWorkers.feedPoller.stale, false);
      assert.equal(body.aimiWorkers.priceContextRefresh.stale, true);
      assert.equal(body.aimiWorkers.forecastLifecycle.status, 'SUCCESS');
      assert.equal(body.aimiWorkers.forecastLifecycle.stale, false);
      assert.equal(body.aimiWorkers.forecastGeneration.status, 'UNAVAILABLE');
      assert.equal(body.aimiWorkers.forecastGeneration.lastCycleAt, null);
      assert.equal(body.aimiWorkers.forecastGeneration.stale, true);
      assert.equal(body.aimiWorkers.brainBrief.status, 'GEMINI');
      assert.equal(body.aimiWorkers.brainBrief.stale, false);

      assert.equal(rawText.includes('TopSecretPass'), false);
      assert.equal(rawText.includes('10.0.0.9'), false);
      assert.equal(rawText.includes('postgresql://'), false);
      assert.equal(rawText.includes('SQL_PASSWORD'), false);
      assert.equal(rawText.includes('SQL_HOST'), false);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    }
  });

  it('enforces 401/403 admin authorization and input validation on POST /api/agent/run-morning-eod', async () => {
    const prevPasscode = process.env.ADMIN_PASSCODE;
    process.env.ADMIN_PASSCODE = 'MorningEodAdmin!2026';

    const { requireAuth, requireAdminRole } = createAuthMiddleware({
      verifyAdminSessionToken: (token) => token === 'valid-passcode-token',
      verifyIdToken: async (token) => {
        if (token === 'fb.non.admin') {
          return {
            uid: 'regular-user',
            email: 'user@example.com',
            email_verified: true,
          } as unknown as DecodedIdToken;
        }
        if (token === 'fb.admin.token') {
          return {
            uid: 'admin-user',
            email: 'admin@example.com',
            email_verified: true,
            admin: true,
          } as unknown as DecodedIdToken;
        }
        throw new Error('bad token');
      },
    });

    const invocations: Array<{ window?: string; force?: boolean; trigger?: string }> = [];
    const app = await createExpressApp({
      skipPipelineWarmup: true,
      serveFrontend: false,
      runMorningEodAuth: [requireAuth, requireAdminRole],
      runScheduleCatchup: async (opts) => {
        invocations.push({ window: opts?.window, force: opts?.force, trigger: opts?.trigger });
        return {
          sessionDateIst: '2026-12-30',
          isWeekday: true,
          trigger: 'ADMIN',
          force: Boolean(opts?.force),
          outcomes: [{ window: 'MORNING', sessionDateIst: '2026-12-30', status: 'RAN' }],
          state: {
            schemaVersion: 1,
            lastMorningSessionDate: '2026-12-30',
            lastEodSessionDate: null,
            lastRunAtUtc: '2026-12-30T02:35:00.000Z',
            lastStatus: 'SUCCESS',
            lastError: null,
            runs: [],
          },
        };
      },
    });

    const server = app.listen(0);
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const addr = server.address() as AddressInfo;
    const url = `http://127.0.0.1:${addr.port}/api/agent/run-morning-eod`;

    try {
      const unauth = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      assert.equal(unauth.status, 401);

      const nonAdmin = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer fb.non.admin' },
        body: '{}',
      });
      assert.equal(nonAdmin.status, 403);
      assert.equal(invocations.length, 0);

      const invalidWindow = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid-passcode-token' },
        body: JSON.stringify({ window: 'MIDNIGHT' }),
      });
      assert.equal(invalidWindow.status, 400);

      const invalidForce = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer valid-passcode-token' },
        body: JSON.stringify({ force: 'yes' }),
      });
      assert.equal(invalidForce.status, 400);
      assert.equal(invocations.length, 0);

      const adminOk = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer fb.admin.token' },
        body: JSON.stringify({ window: 'MORNING', force: true }),
      });
      assert.equal(adminOk.status, 200);
      const okJson = (await adminOk.json()) as { status: string; outcomes: Array<{ status: string }> };
      assert.equal(okJson.status, 'OK');
      assert.equal(okJson.outcomes[0]?.status, 'RAN');
      assert.deepEqual(invocations, [{ window: 'MORNING', force: true, trigger: 'ADMIN' }]);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
      if (prevPasscode === undefined) {
        delete process.env.ADMIN_PASSCODE;
      } else {
        process.env.ADMIN_PASSCODE = prevPasscode;
      }
    }
  });

  it('performs idempotent IST 08:00/16:00 missed-run catch-up with SQL-first recovery across disk wipes', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-catchup-'));
    const statePath = path.join(tmpDir, 'agent_schedule_catchup_state.json');
    const mem = makeMemoryCheckpointPort<AgentScheduleCatchupState>();
    const executed: string[] = [];
    const alerts: string[] = [];
    let currentTime = new Date('2026-12-30T02:00:00.000Z'); // Wednesday 07:30 IST

    const catchup = createAgentScheduleCatchup({
      statePath,
      sqlStore: mem.port,
      now: () => currentTime,
      runWindow: async ({ window, sessionDateIst }) => {
        executed.push(`${window}:${sessionDateIst}`);
      },
      alertEmitter: {
        async emitAlert(payload) {
          alerts.push(`${payload.worker}:${payload.reasonCode}`);
          return { sent: true, throttled: false };
        },
      },
    });

    try {
      // 07:30 IST weekday -> neither window due
      const earlyParts = getIstDateParts(currentTime);
      assert.equal(earlyParts.dateIso, '2026-12-30');
      assert.equal(earlyParts.hour, 7);
      assert.equal(earlyParts.isWeekday, true);

      const earlyRes = await catchup.runCatchup({ trigger: 'STARTUP' });
      assert.deepEqual(
        earlyRes.outcomes.map((o) => o.status),
        ['NOT_DUE', 'NOT_DUE'],
      );
      assert.equal(executed.length, 0);

      // 08:05 IST weekday -> MORNING runs, EOD not due
      currentTime = new Date('2026-12-30T02:35:00.000Z');
      const morningRes = await catchup.runCatchup({ trigger: 'STARTUP' });
      assert.deepEqual(
        morningRes.outcomes.map((o) => `${o.window}:${o.status}`),
        ['MORNING:RAN', 'EOD:NOT_DUE'],
      );
      assert.deepEqual(executed, ['MORNING:2026-12-30']);

      // Wipe local JSON + backup to simulate ephemeral filesystem restart
      fs.rmSync(statePath, { force: true });
      fs.rmSync(`${statePath}.bak`, { force: true });

      // Second run same IST date after restart recovers checkpoint from SQL and skips MORNING
      const dupRes = await catchup.runCatchup({ trigger: 'WAKE' });
      assert.deepEqual(
        dupRes.outcomes.map((o) => `${o.window}:${o.status}`),
        ['MORNING:ALREADY_RAN', 'EOD:NOT_DUE'],
      );
      assert.deepEqual(executed, ['MORNING:2026-12-30']);

      // 16:05 IST weekday -> MORNING already ran, EOD runs
      currentTime = new Date('2026-12-30T10:35:00.000Z');
      const eodRes = await catchup.runCatchup({ trigger: 'AUTO' });
      assert.deepEqual(
        eodRes.outcomes.map((o) => `${o.window}:${o.status}`),
        ['MORNING:ALREADY_RAN', 'EOD:RAN'],
      );
      assert.deepEqual(executed, ['MORNING:2026-12-30', 'EOD:2026-12-30']);

      // Admin force overrides duplicate protection
      const forcedRes = await catchup.runCatchup({ window: 'EOD', force: true, trigger: 'ADMIN' });
      assert.deepEqual(
        forcedRes.outcomes.map((o) => `${o.window}:${o.status}`),
        ['EOD:RAN'],
      );
      assert.equal(executed.length, 3);

      // Weekend check (Saturday 2026-12-26 17:00 IST) -> NOT_DUE
      currentTime = new Date('2026-12-26T11:30:00.000Z');
      const weekendRes = await catchup.runCatchup({ trigger: 'STARTUP' });
      assert.equal(weekendRes.isWeekday, false);
      assert.deepEqual(
        weekendRes.outcomes.map((o) => o.status),
        ['NOT_DUE', 'NOT_DUE'],
      );

      // Failure records ERROR + emits ops alert without falsely marking session date complete
      const failCatchup = createAgentScheduleCatchup({
        statePath: path.join(tmpDir, 'fail_state.json'),
        sqlStore: makeMemoryCheckpointPort<AgentScheduleCatchupState>().port,
        now: () => new Date('2026-12-31T02:35:00.000Z'), // Thursday 08:05 IST
        runWindow: async () => {
          throw new Error('upstream boom');
        },
        alertEmitter: {
          async emitAlert(payload) {
            alerts.push(`${payload.worker}:${payload.reasonCode}`);
            return { sent: true, throttled: false };
          },
        },
      });
      const failRes = await failCatchup.runCatchup({ window: 'MORNING', trigger: 'STARTUP' });
      assert.equal(failRes.outcomes[0]?.status, 'ERROR');
      assert.equal(failRes.state.lastMorningSessionDate, null);
      assert.deepEqual(alerts, ['agent_schedule_catchup:MORNING_FAILED']);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('throttles Telegram ops alerts per worker/reason, tracks repeated UNAVAILABLE, fails silently when unconfigured, and redacts secrets', async () => {
    let clockMs = 1_000_000;
    const sent: AgentOpsAlertSenderInput[] = [];
    const logs: string[] = [];
    const logger = { warn: (msg: string) => { logs.push(msg); } };

    const emitter = createAgentOpsAlertEmitter({
      throttleMs: 60 * 60_000,
      unavailableThreshold: 2,
      now: () => clockMs,
      getEnv: () => ({ token: '123456:FAKE_TOKEN', chatId: '99999' }),
      sender: async (input) => {
        sent.push(input);
        return true;
      },
      logger,
    });

    // First UNAVAILABLE does not alert yet; SUCCESS resets count
    assert.equal(await emitter.recordWorkerOutcome({ worker: 'feedPoller', status: 'UNAVAILABLE' }), null);
    assert.equal(emitter.getConsecutiveUnavailableCount('feedPoller'), 1);
    await emitter.recordWorkerOutcome({ worker: 'feedPoller', status: 'SUCCESS' });
    assert.equal(emitter.getConsecutiveUnavailableCount('feedPoller'), 0);

    // Two consecutive UNAVAILABLE trigger one alert; third inside 60 min is throttled
    assert.equal(await emitter.recordWorkerOutcome({ worker: 'feedPoller', status: 'UNAVAILABLE' }), null);
    const second = await emitter.recordWorkerOutcome({
      worker: 'feedPoller',
      status: 'UNAVAILABLE',
      reasonCode: 'CYCLE_UNAVAILABLE',
      summary: 'Error bot123456:SECRET_ABC password=my_pw /cloudsql/p:r:i',
    });
    assert.equal(second?.sent, true);
    assert.equal(sent.length, 1);
    assert.equal(sent[0]?.text.includes('SECRET_ABC'), false);
    assert.equal(sent[0]?.text.includes('my_pw'), false);
    assert.equal(sent[0]?.text.includes('/cloudsql/'), false);

    const third = await emitter.recordWorkerOutcome({
      worker: 'feedPoller',
      status: 'UNAVAILABLE',
      reasonCode: 'CYCLE_UNAVAILABLE',
    });
    assert.equal(third?.throttled, true);
    assert.equal(sent.length, 1);

    // Separate worker/reason is allowed independently
    const other = await emitter.emitAlert({
      worker: 'cloud_sql',
      kind: 'SQL_WRITE_FAILURE',
      reasonCode: 'CHECKPOINT_WRITE',
      summary: 'write failed',
    });
    assert.equal(other.sent, true);
    assert.equal(sent.length, 2);

    // After 60 min window elapses, same key sends again
    clockMs += 60 * 60_000 + 1;
    const afterWindow = await emitter.recordWorkerOutcome({
      worker: 'feedPoller',
      status: 'UNAVAILABLE',
      reasonCode: 'CYCLE_UNAVAILABLE',
    });
    assert.equal(afterWindow?.sent, true);
    assert.equal(sent.length, 3);

    // Unconfigured Telegram env fails silently with sanitized log
    const silentLogs: string[] = [];
    const silentEmitter = createAgentOpsAlertEmitter({
      getEnv: () => ({ token: '', chatId: '' }),
      logger: { warn: (m: string) => { silentLogs.push(m); } },
    });
    const skipped = await silentEmitter.emitAlert({
      worker: 'feedPoller',
      kind: 'MISSED_CYCLE_STALL',
      reasonCode: 'STALE',
      summary: 'stale with Bearer abc.def.ghi',
    });
    assert.deepEqual(skipped, { sent: false, throttled: false, skippedReason: 'UNCONFIGURED' });
    assert.equal(silentLogs.length, 1);
    assert.equal(silentLogs[0]?.includes('abc.def.ghi'), false);

    assert.equal(sanitizeOpsAlertText('postgresql://u:p@host/db').includes('p@host'), false);
  });

  it('schedules morning brain-watch workflow cron at 08:00 IST (02:30 UTC)', () => {
    const workflow = fs.readFileSync(
      path.join(process.cwd(), '.github', 'workflows', 'brain-watch.yml'),
      'utf8',
    );
    assert.equal(workflow.includes("cron: '30 2 * * 1-5'"), true);
    assert.equal(workflow.includes("cron: '20 3 * * 1-5'"), false);
    assert.equal(workflow.includes('08:00 IST = 02:30 UTC'), true);
  });

  it('unwraps SQL error causes and alerts only after consecutive checkpoint write failures', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-checkpoint-alert-'));
    try {
      const drizzleWrappedErr = new Error('Database query failed. Please try again later.', {
        cause: new Error(
          'Failed query: insert into "worker_checkpoints" ("worker_name") values ($1)',
          {
            cause: new Error('Connection terminated due to connection timeout'),
          },
        ),
      });
      assert.equal(
        safeSqlErrorMessage(drizzleWrappedErr),
        'Connection terminated due to connection timeout',
      );
      const wrappedErr = drizzleWrappedErr;

      const emitted: Array<{ worker: string; reasonCode: string; summary: string }> = [];
      const alertEmitter = {
        async emitAlert(payload: { worker: string; reasonCode: string; summary: string }) {
          emitted.push(payload);
          return { sent: true, throttled: false };
        },
      };

      let shouldFail = true;
      const sqlStore: WorkerCheckpointSqlPort<{ ok: boolean }> = {
        async read() { return null; },
        async write() {
          if (shouldFail) throw wrappedErr;
        },
      };
      const baseParams = {
        workerLabel: 'checkpointAlertTestWorker',
        statePath: path.join(tmpDir, 'state.json'),
        state: { ok: true },
        meta: {
          lastSessionDate: '2027-01-01',
          lastStatus: 'SUCCESS',
          lastError: null,
          lastStartedAt: null,
          lastCompletedAt: new Date('2027-01-01T10:00:00.000Z'),
        },
        validate: (v: unknown): v is { ok: boolean } => Boolean(v && typeof v === 'object'),
        sqlStore,
        alertEmitter,
      };

      // Single transient failure falls back to JSON without alerting
      await writeWorkerStateSqlFirst(baseParams);
      assert.equal(emitted.length, 0);

      // Success resets consecutive failure count
      shouldFail = false;
      await writeWorkerStateSqlFirst(baseParams);
      assert.equal(emitted.length, 0);

      // Two consecutive failures trigger one alert with the unwrapped cause
      shouldFail = true;
      await writeWorkerStateSqlFirst(baseParams);
      assert.equal(emitted.length, 0);
      await writeWorkerStateSqlFirst(baseParams);
      assert.equal(emitted.length, 1);
      assert.equal(emitted[0]?.worker, 'checkpointAlertTestWorker');
      assert.equal(emitted[0]?.reasonCode, 'CHECKPOINT_WRITE');
      assert.match(emitted[0]?.summary ?? '', /Connection terminated due to connection timeout/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
