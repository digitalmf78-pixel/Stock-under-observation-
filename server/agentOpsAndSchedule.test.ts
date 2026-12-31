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
  reconcileWorkerCheckpointSqlFirst,
  safeSqlErrorMessage,
  writeWorkerStateSqlFirst,
  type WorkerCheckpointSqlPort,
} from './workerCheckpointSql.ts';
import { EventEmitter } from 'node:events';
import { createGracefulShutdown, stopAllSchedulers } from './shutdownLifecycle.ts';

it('SQL checkpoint error messages redact connection credentials before logs and status surfaces', () => {
  const raw = 'postgresql://user:TopSecretPass@10.0.0.9/db password=hunter2 token=abc123';
  const safe = safeSqlErrorMessage(new Error(raw));
  assert.equal(safe.includes('TopSecretPass'), false);
  assert.equal(safe.includes('10.0.0.9'), false);
  assert.equal(safe.includes('hunter2'), false);
  assert.equal(safe.includes('abc123'), false);
  assert.match(safe, /SQL_URI_REDACTED/);
});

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

  it('routes the default MORNING catch-up through a persisted MORNING Brain cycle, not risk-refresh-only mode', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-morning-default-'));
    const calls: Array<{ cycleType?: string; refreshRiskWatch?: boolean }> = [];
    const catchup = createAgentScheduleCatchup({
      statePath: path.join(tmpDir, 'state.json'),
      now: () => new Date('2026-12-30T02:35:00.000Z'),
      runCoordinator: async (options) => {
        calls.push(options ?? {});
        return {} as Awaited<ReturnType<typeof import('./brainCoordinator.ts').runSilentBrainCoordinator>>;
      },
    });
    try {
      const result = await catchup.runCatchup({ window: 'MORNING', trigger: 'STARTUP' });
      assert.equal(result.outcomes[0]?.status, 'RAN');
      assert.equal(calls.length, 1);
      assert.equal(calls[0]?.cycleType, 'MORNING');
      assert.equal(calls[0]?.refreshRiskWatch, false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('serializes overlapping MORNING and EOD requests without dropping either window', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-catchup-queue-'));
    const executed: string[] = [];
    let releaseMorning!: () => void;
    let morningStarted!: () => void;
    const started = new Promise<void>((resolve) => { morningStarted = resolve; });
    const gate = new Promise<void>((resolve) => { releaseMorning = resolve; });
    const catchup = createAgentScheduleCatchup({
      statePath: path.join(tmpDir, 'state.json'),
      now: () => new Date('2026-12-30T10:35:00.000Z'),
      runWindow: async ({ window }) => {
        executed.push(window);
        if (window === 'MORNING') {
          morningStarted();
          await gate;
        }
      },
    });
    try {
      const morning = catchup.runCatchup({ window: 'MORNING', force: true });
      await started;
      const eod = catchup.runCatchup({ window: 'EOD', force: true });
      releaseMorning();
      const [morningResult, eodResult] = await Promise.all([morning, eod]);
      assert.equal(morningResult.outcomes[0]?.window, 'MORNING');
      assert.equal(eodResult.outcomes[0]?.window, 'EOD');
      assert.deepEqual(executed, ['MORNING', 'EOD']);

      const reverseExecuted: string[] = [];
      let releaseEod!: () => void;
      let eodStarted!: () => void;
      const reverseStarted = new Promise<void>((resolve) => { eodStarted = resolve; });
      const reverseGate = new Promise<void>((resolve) => { releaseEod = resolve; });
      const reverse = createAgentScheduleCatchup({
        statePath: path.join(tmpDir, 'reverse-state.json'),
        now: () => new Date('2026-12-30T10:35:00.000Z'),
        runWindow: async ({ window }) => {
          reverseExecuted.push(window);
          if (window === 'EOD') {
            eodStarted();
            await reverseGate;
          }
        },
      });
      const eodFirst = reverse.runCatchup({ window: 'EOD', force: true });
      await reverseStarted;
      const morningSecond = reverse.runCatchup({ window: 'MORNING', force: true });
      releaseEod();
      const [eodFirstResult, morningSecondResult] = await Promise.all([eodFirst, morningSecond]);
      assert.equal(eodFirstResult.outcomes[0]?.window, 'EOD');
      assert.equal(morningSecondResult.outcomes[0]?.window, 'MORNING');
      assert.deepEqual(reverseExecuted, ['EOD', 'MORNING']);
    } finally {
      releaseMorning();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('surfaces dual checkpoint failure and blocks an unsafe same-process replay', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-checkpoint-fail-'));
    const blocker = path.join(tmpDir, 'not-a-directory');
    fs.writeFileSync(blocker, 'block');
    const statePath = path.join(blocker, 'state.json');
    let executions = 0;
    const alerts: string[] = [];
    const sqlStore: WorkerCheckpointSqlPort<AgentScheduleCatchupState> = {
      async read() { return null; },
      async write() { throw new Error('SQL checkpoint unavailable'); },
    };
    const catchup = createAgentScheduleCatchup({
      statePath,
      sqlStore,
      now: () => new Date('2026-12-30T02:35:00.000Z'),
      runWindow: async () => { executions += 1; },
      alertEmitter: {
        async emitAlert(payload) {
          alerts.push(payload.reasonCode);
          return { sent: false, throttled: false };
        },
      },
    });
    try {
      await assert.rejects(catchup.runCatchup({ window: 'MORNING' }), /checkpoint persistence failed after execution/i);
      assert.equal(executions, 1);
      const retry = await catchup.runCatchup({ window: 'MORNING' });
      assert.equal(retry.outcomes[0]?.status, 'ERROR');
      assert.equal(executions, 1);
      assert.deepEqual(alerts, ['MORNING_CHECKPOINT_FAILED']);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('restores SQL checkpoint state on restart after SQL succeeds but local JSON persistence fails', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-sql-hydrate-'));
    const blocker = path.join(tmpDir, 'not-a-directory');
    fs.writeFileSync(blocker, 'block');
    const state = { value: 7 };
    let sqlState: typeof state | null = null;
    const sqlStore: WorkerCheckpointSqlPort<typeof state> = {
      async read() { return sqlState ? structuredClone(sqlState) : null; },
      async write(next) { sqlState = structuredClone(next); },
    };
    const valid = (value: unknown): value is typeof state =>
      Boolean(value && typeof value === 'object' && Number.isInteger((value as { value?: unknown }).value));
    try {
      await assert.rejects(writeWorkerStateSqlFirst({
        workerLabel: 'test_worker',
        statePath: path.join(blocker, 'state.json'),
        state,
        meta: { lastSessionDate: null, lastStatus: 'SUCCESS', lastError: null, lastStartedAt: null, lastCompletedAt: null },
        validate: valid,
        sqlStore,
      }));
      assert.deepEqual(sqlState, state);
      const restoredPath = path.join(tmpDir, 'restored.json');
      const hydrated = await reconcileWorkerCheckpointSqlFirst({
        workerLabel: 'test_worker',
        statePath: restoredPath,
        emptyState: () => ({ value: 0 }),
        validate: valid,
        sqlStore,
        extractMeta: () => ({ lastSessionDate: null, lastStatus: 'SUCCESS', lastError: null, lastStartedAt: null, lastCompletedAt: null }),
        compareFreshness: (a, b) => a.value - b.value,
        hasData: (value) => value.value > 0,
      });
      assert.equal(hydrated.hydration.status, 'SQL_HYDRATED');
      assert.deepEqual(JSON.parse(fs.readFileSync(restoredPath, 'utf8')), state);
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
});

 
describe('Graceful server shutdown lifecycle', () => {
  it('attempts every scheduler stop even when an earlier scheduler throws', () => {
    const calls: string[] = [];
    const errors = stopAllSchedulers([
      () => { calls.push('feed'); throw new Error('feed stop failed'); },
      () => { calls.push('event'); },
      () => { calls.push('forecast'); throw new Error('forecast stop failed'); },
      () => { calls.push('price'); },
    ]);
    assert.deepEqual(calls, ['feed', 'event', 'forecast', 'price']);
    assert.deepEqual(errors.map((error) => (error as Error).message), ['feed stop failed', 'forecast stop failed']);
  });

  it('handles SIGTERM and SIGINT idempotently, drains startup, stops schedulers, and closes resources', async () => {
    const signals = new EventEmitter();
    const calls: string[] = [];
    let exitCode: number | null = null;
    const controller = createGracefulShutdown({
      signalSource: signals,
      cancelPendingStartup: () => { calls.push('cancel-startup'); },
      stopSchedulers: () => { calls.push('stop-schedulers'); },
      getStartupQueue: () => Promise.resolve(),
      closeVite: async () => { calls.push('close-vite'); },
      closeHttpServer: async () => { calls.push('close-http'); },
      exit: (code) => { calls.push('exit'); exitCode = code; },
      startupDrainTimeoutMs: 25,
      hardTimeoutMs: 250,
    });
    controller.install();
    controller.install();
    signals.emit('SIGTERM');
    signals.emit('SIGINT');
    await controller.shutdown();
    assert.equal(exitCode, 0);
    assert.deepEqual(calls, ['cancel-startup', 'stop-schedulers', 'close-vite', 'close-http', 'exit']);
  });

  it('continues bounded shutdown when startup queue never settles', async () => {
    const signals = new EventEmitter();
    const calls: string[] = [];
    let exitCode: number | null = null;
    const controller = createGracefulShutdown({
      signalSource: signals,
      cancelPendingStartup: () => { calls.push('cancel'); },
      stopSchedulers: () => { calls.push('stop'); },
      getStartupQueue: () => new Promise<void>(() => undefined),
      closeVite: async () => { calls.push('vite'); },
      closeHttpServer: async () => { calls.push('http'); },
      exit: (code) => { calls.push('exit'); exitCode = code; },
      startupDrainTimeoutMs: 5,
      hardTimeoutMs: 250,
    });
    controller.install();
    signals.emit('SIGTERM');
    await controller.shutdown();
    assert.equal(exitCode, 0);
    assert.deepEqual(calls, ['cancel', 'stop', 'vite', 'http', 'exit']);
  });

  it('reports cleanup failures but still attempts every shutdown stage', async () => {
    const signals = new EventEmitter();
    const calls: string[] = [];
    const errors: string[] = [];
    let exitCode: number | null = null;
    const controller = createGracefulShutdown({
      signalSource: signals,
      cancelPendingStartup: () => { calls.push('cancel'); },
      stopSchedulers: () => { calls.push('stop'); throw new Error('scheduler stop failed'); },
      getStartupQueue: () => null,
      closeVite: async () => { calls.push('vite'); throw new Error('vite close failed'); },
      closeHttpServer: async () => { calls.push('http'); throw new Error('http close failed'); },
      onError: (error) => errors.push((error as Error).message),
      exit: (code) => { calls.push('exit'); exitCode = code; },
      hardTimeoutMs: 250,
    });
    controller.install();
    signals.emit('SIGTERM');
    await controller.shutdown();
    assert.equal(exitCode, 1);
    assert.deepEqual(calls, ['cancel', 'stop', 'vite', 'http', 'exit']);
    assert.deepEqual(errors, ['scheduler stop failed', 'vite close failed', 'http close failed']);
  });

  it('uses a non-zero hard deadline if HTTP close never settles', async () => {
    const signals = new EventEmitter();
    let exitCode: number | null = null;
    const controller = createGracefulShutdown({
      signalSource: signals,
      cancelPendingStartup: () => undefined,
      stopSchedulers: () => undefined,
      getStartupQueue: () => null,
      closeVite: async () => undefined,
      closeHttpServer: () => new Promise<void>(() => undefined),
      exit: (code) => { exitCode = code; },
      hardTimeoutMs: 5,
    });
    controller.install();
    signals.emit('SIGTERM');
    await new Promise((resolve) => setTimeout(resolve, 15));
    assert.equal(exitCode, 1);
  });
});
