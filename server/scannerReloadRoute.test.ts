import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { createExpressApp, type CreateExpressAppOptions } from '../server.ts';

type ReloadDeps = NonNullable<CreateExpressAppOptions['reloadDependencies']>;

function createDependencies(events: string[], overrides: Record<string, unknown> = {}): ReloadDeps {
  const base = {
    syncGitHubBhavcopyArchiveToLocal: async () => { events.push('archive-read'); return { downloadedFiles: 1 }; },
    auditBhavcopyArchiveContinuity: (args: unknown) => {
      events.push('audit');
      return { validatedFileCount: 220, missingSessionCount: 0, invalidFileCount: 0 };
    },
    backfillNseBhavcopiesToMinSessions: async (args: unknown) => {
      events.push('backfill');
      return { downloadedDates: [], repairedDates: [], unavailableDates: [], meetsMinSessions: true };
    },
    syncLatestBhavcopiesCatchup: async (days: number) => {
      events.push('catchup');
      assert.equal(days, 30);
      return {
        downloadedDates: ['2026-12-10'],
        repairedDates: [],
        unavailableDates: [],
        latestCachedDate: '2026-12-10',
        todayIstIso: '2026-12-11T12:00:00+05:30',
        todayPublishedYet: false,
        message: 'Catch-up complete.',
      };
    },
    pipeline: {
      reloadAsync: async () => { events.push('reload'); },
      getLatestSessionRefIso: () => { events.push('latest-ref'); return '2026-12-10T00:00:00.000Z'; },
      getOverview: () => {
        events.push('overview');
        return {
          latestSessionDate: '2026-12-10',
          sessionsLoaded: 220,
          funnel: { universeMainboard: 747 },
          bhavcopyHealth: { dataContinuityStatus: 'COMPLETE' },
        };
      },
    },
    syncT1T2DailySnapshots: () => { events.push('snapshots'); },
    syncNseBulkBlockDeals: async (refIso: string, options: { force: boolean }) => {
      events.push('bulk-block');
      assert.equal(refIso, '2026-12-10T00:00:00.000Z');
      assert.equal(options.force, true);
      return { deals: [{ symbol: 'AAA' }, { symbol: 'BBB' }] };
    },
    dispatchBhavcopyArchiveWorkflow: async () => {
      events.push('archive-dispatch');
      return { status: 'TRIGGERED', message: 'Workflow queued.' };
    },
  };
  return { ...base, ...overrides } as unknown as ReloadDeps;
}

async function withReloadApp(
  dependencies: ReloadDeps,
  auth: NonNullable<CreateExpressAppOptions['reloadAdminAuth']>,
  run: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const app = await createExpressApp({
    skipPipelineWarmup: true,
    serveFrontend: false,
    reloadAdminAuth: auth,
    reloadDependencies: dependencies,
  });
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address() as AddressInfo;
  try {
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
}

const allowAdmin: NonNullable<CreateExpressAppOptions['reloadAdminAuth']> = (_req, _res, next) => next();
const denyAdmin: NonNullable<CreateExpressAppOptions['reloadAdminAuth']> = (_req, res) => {
  res.status(401).json({ error: 'Unauthorized' });
};

test('scanner reload rejects unauthenticated requests before touching dependencies', async () => {
  const events: string[] = [];
  await withReloadApp(createDependencies(events), denyAdmin, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/scanner/reload-all`, { method: 'POST' });
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { error: 'Unauthorized' });
    assert.deepEqual(events, []);
  });
});

test('scanner reload preserves healthy-archive dependency order and reports dispatch as queued', async () => {
  const events: string[] = [];
  await withReloadApp(createDependencies(events), allowAdmin, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/scanner/reload-all`, { method: 'POST' });
    assert.equal(response.status, 200);
    const body = await response.json() as Record<string, unknown>;
    assert.equal(body.reloaded, true);
    assert.equal(body.latestSessionDate, '2026-12-10');
    assert.equal(body.sessionsLoaded, 220);
    assert.equal(body.totalStocks, 747);
    assert.deepEqual(body.downloadedDates, ['2026-12-10']);
    assert.equal(body.bulkDeals30D, 2);
    assert.deepEqual(body.archivePersistence, { status: 'TRIGGERED', message: 'Workflow queued.' });
    assert.deepEqual(events, ['archive-read', 'audit', 'catchup', 'reload', 'snapshots', 'latest-ref', 'bulk-block', 'overview', 'archive-dispatch']);
  });
});

test('scanner reload requests the 220-session backfill when archive continuity is unhealthy', async () => {
  const events: string[] = [];
  const dependencies = createDependencies(events, {
    auditBhavcopyArchiveContinuity: () => {
      events.push('audit');
      return { validatedFileCount: 198, missingSessionCount: 2, invalidFileCount: 0 };
    },
    backfillNseBhavcopiesToMinSessions: async (args: { minSessions: number; targetSessions: number }) => {
      events.push('backfill');
      assert.deepEqual(args, { minSessions: 200, targetSessions: 220 });
      return { downloadedDates: ['2026-01-01'], repairedDates: [], unavailableDates: [], meetsMinSessions: true };
    },
  });
  await withReloadApp(dependencies, allowAdmin, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/scanner/reload-all`, { method: 'POST' });
    assert.equal(response.status, 200);
    const body = await response.json() as Record<string, unknown>;
    assert.deepEqual(body.downloadedDates, ['2026-01-01', '2026-12-10']);
    assert.equal(body.backfillMeetsMinSessions, true);
    assert.deepEqual(events.slice(0, 3), ['archive-read', 'audit', 'backfill']);
  });
});

test('scanner reload returns 500 and does not dispatch archive when pipeline reload fails', async () => {
  const events: string[] = [];
  const dependencies = createDependencies(events, {
    pipeline: {
      reloadAsync: async () => { events.push('reload'); throw new Error('pipeline failed'); },
      getLatestSessionRefIso: () => { events.push('latest-ref'); return '2026-12-10T00:00:00.000Z'; },
      getOverview: () => { events.push('overview'); return {}; },
    },
  });
  await withReloadApp(dependencies, allowAdmin, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/scanner/reload-all`, { method: 'POST' });
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), { error: 'pipeline failed' });
    assert.equal(events.includes('archive-dispatch'), false);
  });
});


test('scanner reload merges date outcomes without duplicates and returns catch-up health fields unchanged', async () => {
  const events: string[] = [];
  const dependencies = createDependencies(events, {
    auditBhavcopyArchiveContinuity: () => {
      events.push('audit');
      return { validatedFileCount: 198, missingSessionCount: 2, invalidFileCount: 0 };
    },
    backfillNseBhavcopiesToMinSessions: async () => ({
      downloadedDates: ['2026-01-01', '2026-01-02'],
      repairedDates: ['2026-01-03'],
      unavailableDates: ['2026-01-04'],
      meetsMinSessions: false,
    }),
    syncLatestBhavcopiesCatchup: async () => ({
      downloadedDates: ['2026-01-02', '2026-12-10'],
      repairedDates: ['2026-01-03', '2026-12-09'],
      unavailableDates: ['2026-01-04', '2026-12-08'],
      latestCachedDate: '2026-12-10',
      todayIstIso: '2026-12-11T12:00:00+05:30',
      todayPublishedYet: false,
      message: 'Catch-up complete.',
    }),
    pipeline: {
      reloadAsync: async () => { events.push('reload'); },
      getLatestSessionRefIso: () => '2026-12-10T00:00:00.000Z',
      getOverview: () => ({
        latestSessionDate: '2026-12-10',
        sessionsLoaded: 198,
        funnel: { universeMainboard: 747 },
        bhavcopyHealth: { dataContinuityStatus: 'INCOMPLETE', missingSessionCount: 2 },
      }),
    },
  });

  await withReloadApp(dependencies, allowAdmin, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/scanner/reload-all`, { method: 'POST' });
    assert.equal(response.status, 200);
    const body = await response.json() as Record<string, unknown>;
    assert.deepEqual(body.downloadedDates, ['2026-01-01', '2026-01-02', '2026-12-10']);
    assert.deepEqual(body.repairedDates, ['2026-01-03', '2026-12-09']);
    assert.deepEqual(body.unavailableDates, ['2026-01-04', '2026-12-08']);
    assert.equal(body.backfillMeetsMinSessions, false);
    assert.equal(body.latestCachedDate, '2026-12-10');
    assert.equal(body.todayIstIso, '2026-12-11T12:00:00+05:30');
    assert.equal(body.todayPublishedYet, false);
    assert.deepEqual(body.bhavcopyHealth, { dataContinuityStatus: 'INCOMPLETE', missingSessionCount: 2 });
    assert.equal(body.message, 'Catch-up complete. Historical backfill updated 1 date(s).');
  });
});

test('a large local cache is stale if the expected EOD file is missing', async t => {
  const { hasSufficientLocalBhavcopyCache } = await import('../server.ts');
  const fs = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const root = await fs.mkdtemp(join(tmpdir(), 'scanner-archive-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-23T15:00:00Z') });
  const dir = join(root, 'data/cache/delivery');
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(join(dir, 'sec_bhavdata_full_22122026.csv'), '');
  assert.equal(hasSufficientLocalBhavcopyCache(root, 1), false);
  await fs.writeFile(join(dir, 'sec_bhavdata_full_23122026.csv'), '');
  assert.equal(hasSufficientLocalBhavcopyCache(root, 1), true);
});

test('incomplete archive returns WAIT_FOR_DATA before computing a Radar verdict', async t => {
  const { nsePipeline } = await import('./nsePipeline.ts');
  t.mock.method(nsePipeline, 'getCachedBhavcopyAudit', () => ({
    recentHistoryComplete: false, recentMissingSessionDates: ['2026-12-23'],
  }));
  await withReloadApp(createDependencies([]), denyAdmin, async base => {
    const response = await fetch(base + '/api/swing-radar');
    assert.equal(response.status, 409);
    const result = await response.json();
    assert.equal(result.status, 'WAIT_FOR_DATA');
    assert.match(result.error, /2026-12-23/);
    assert.equal(result.items, undefined);
  });
});
