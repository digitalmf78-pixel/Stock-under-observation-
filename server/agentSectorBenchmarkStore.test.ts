import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  resolveAgentSectorBenchmarkMapping,
} from './agentSectorBenchmarkMapping.ts';
import {
  createAgentSectorBenchmarkStore,
  parseNseIndicesBhavcopyCsv,
} from './agentSectorBenchmarkStore.ts';

function dateForCsv(iso: string): string {
  const [year, month, day] = iso.split('-').map(Number);
  return `${String(day).padStart(2, '0')}-${String(month).padStart(2, '0')}-${year}`;
}

function csvFor(date: string, rows = ['Nifty IT,25000', 'Nifty Bank,51000']): string {
  const dateLabel = dateForCsv(date);
  return [
    'Index Name,Index Date,Open Index Value,High Index Value,Low Index Value,Closing Index Value,Points Change,Change(%),Volume,Turnover (Rs. Cr.),P/E,P/B,Div Yield',
    ...rows.map((row) => {
      const [name, close] = row.split(',');
      return `${name},${dateLabel},1,1,1,${close},0,0,0,0,0,0,0`;
    }),
  ].join('\n');
}

function tempCachePath(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-sector-benchmark-test-'));
  return path.join(dir, 'cache.json');
}

test('sector benchmark mapping uses exact labels and corrected NSE index names', () => {
  assert.equal(resolveAgentSectorBenchmarkMapping('Telecommunications')?.indexName, 'NIFTY TELECOMMUNICATIONS');
  assert.equal(resolveAgentSectorBenchmarkMapping('Capital Goods')?.indexName, 'NIFTY CAPITAL GOODS');
  assert.equal(resolveAgentSectorBenchmarkMapping('Private Sector Bank')?.indexName, 'NIFTY PRIVATE BANK');
  assert.equal(resolveAgentSectorBenchmarkMapping('Public Sector Bank')?.indexName, 'NIFTY PSU BANK');
  assert.equal(resolveAgentSectorBenchmarkMapping('IT Services')?.indexName, 'NIFTY IT');
  assert.equal(resolveAgentSectorBenchmarkMapping('  it   services  ')?.indexName, 'NIFTY IT');
  assert.equal(resolveAgentSectorBenchmarkMapping('Industrials'), null);
  assert.equal(resolveAgentSectorBenchmarkMapping('Basic Materials'), null);
  assert.equal(resolveAgentSectorBenchmarkMapping('Consumer Cyclical'), null);
  assert.equal(resolveAgentSectorBenchmarkMapping('Telecom & Infrastructure'), null);
  const baselineSession = resolveAgentSectorBenchmarkMapping('IT Services', {
    source: 'EXISTING_NSE_SCANNER_PROVIDER_SECTOR',
    asOfSessionDate: '2026-11-30',
    baselineSessionDate: '2026-11-30',
    sourceUpdatedAtUtc: '2026-11-30T12:00:00.000Z',
    eventTimeUtc: '2026-12-01T03:00:00.000Z',
  });
  assert.equal(baselineSession?.classificationSnapshotVerified, true);
  const laterSnapshot = resolveAgentSectorBenchmarkMapping('IT Services', {
    source: 'EXISTING_NSE_SCANNER_PROVIDER_SECTOR',
    asOfSessionDate: '2026-12-08',
    baselineSessionDate: '2026-11-30',
    sourceUpdatedAtUtc: '2026-12-08T12:00:00.000Z',
    eventTimeUtc: '2026-12-01T03:00:00.000Z',
  });
  assert.equal(laterSnapshot?.classificationSnapshotVerified, false);
  const postEventSourceUpdate = resolveAgentSectorBenchmarkMapping('IT Services', {
    source: 'EXISTING_NSE_SCANNER_PROVIDER_SECTOR',
    asOfSessionDate: '2026-11-30',
    baselineSessionDate: '2026-11-30',
    sourceUpdatedAtUtc: '2026-12-01T04:00:00.000Z',
    eventTimeUtc: '2026-12-01T03:00:00.000Z',
  });
  assert.equal(postEventSourceUpdate?.classificationSnapshotVerified, false);
});

test('NSE index archive parser accepts exact requested session and preserves duplicate rows for ambiguity detection', () => {
  const parsed = parseNseIndicesBhavcopyCsv(
    csvFor('2026-12-28', ['Nifty IT,25000', 'Nifty IT,25001', 'Nifty Bank,51000']),
    '2026-12-28'
  );
  assert.deepEqual(parsed.filter((bar) => bar.indexName === 'NIFTY IT').map((bar) => bar.close), [25000, 25001]);
  assert.equal(parsed.find((bar) => bar.indexName === 'NIFTY BANK')?.close, 51000);
});

test('NSE index archive parser rejects HTML, unsupported headers, and wrong-date payloads', () => {
  assert.throws(() => parseNseIndicesBhavcopyCsv('<html>blocked</html>', '2026-12-28'));
  assert.throws(() => parseNseIndicesBhavcopyCsv('foo,bar\na,b', '2026-12-28'));
  assert.throws(() => parseNseIndicesBhavcopyCsv(csvFor('2026-12-27'), '2026-12-28'));
});

test('sector benchmark store fetches unique dates once and persists exact daily index bars', async () => {
  const cachePath = tempCachePath();
  const requested: string[] = [];
  const mapping = resolveAgentSectorBenchmarkMapping('IT Services')!;
  const store = createAgentSectorBenchmarkStore({
    cachePath,
    now: () => new Date('2026-12-28T13:00:00.000Z'),
    fetchArchiveText: async (date) => {
      requested.push(date);
      return csvFor(date, ['Nifty IT,25000', 'Nifty Bank,51000']);
    },
  });

  const series = await store.getSeries(mapping, ['2026-11-30', '2026-12-01', '2026-11-30']);
  assert.deepEqual(requested, ['2026-11-30', '2026-12-01']);
  assert.deepEqual(series.bars, [
    { date: '2026-11-30', close: 25000 },
    { date: '2026-12-01', close: 25000 },
  ]);
  assert.equal(series.benchmarkKind, 'SECTOR_MOVE');
  assert.equal(series.benchmarkName, 'NIFTY IT');
  assert.equal(series.mappingVerified, true);
  assert.equal(series.source, 'NSE_INDICES_BHAVCOPY');

  const reloaded = createAgentSectorBenchmarkStore({
    cachePath,
    fetchArchiveText: async () => { throw new Error('cache should prevent a refetch'); },
  });
  const cachedSeries = await reloaded.getSeries(mapping, ['2026-11-30', '2026-12-01']);
  assert.deepEqual(cachedSeries.bars, series.bars);
});

test('sector benchmark store bounds archive fetches and never fabricates bars for missing sessions', async () => {
  const cachePath = tempCachePath();
  const requested: string[] = [];
  const mapping = resolveAgentSectorBenchmarkMapping('IT Services')!;
  const store = createAgentSectorBenchmarkStore({
    cachePath,
    maxFetchDatesPerRequest: 1,
    fetchArchiveText: async (date) => {
      requested.push(date);
      return csvFor(date, ['Nifty IT,25000']);
    },
  });

  const series = await store.getSeries(mapping, ['2026-11-30', '2026-12-01']);
  assert.equal(requested.length, 1);
  assert.equal(series.bars.length, 1);
  assert.equal(series.bars[0]?.date, '2026-11-30');
  assert.equal(series.fetchedAtUtc.length > 0, true);
});

test('sector benchmark store does not persist malformed or date-mismatched archive responses', async () => {
  const cachePath = tempCachePath();
  const mapping = resolveAgentSectorBenchmarkMapping('IT Services')!;
  const store = createAgentSectorBenchmarkStore({
    cachePath,
    fetchArchiveText: async () => csvFor('2026-12-27'),
  });
  const series = await store.getSeries(mapping, ['2026-12-28']);
  assert.equal(series.bars.length, 0);
  assert.equal(fs.existsSync(cachePath), false);
});
