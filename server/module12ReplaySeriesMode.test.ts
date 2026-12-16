import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NsePipelineEngine } from './nsePipeline.ts';

function makeTradedBar(date: string, series: string) {
  return {
    date,
    symbol: 'SERIESREPLAY',
    series,
    prevClose: 99,
    open: 100,
    high: 101,
    low: 99,
    close: 100,
    avgPrice: 100,
    volume: 1000,
    turnoverLacs: 10,
    trades: 10,
    delivQty: 600,
    delivPct: 60,
  };
}

test('Module 12 replay mode changes only the selected-series row boundary', () => {
  const history = [
    makeTradedBar('2026-12-10', 'EQ'),
    makeTradedBar('2026-12-11', 'BE'),
  ];
  const invoke = (engine: NsePipelineEngine) =>
    (engine as unknown as {
      getTechnicalTradedHistory: (
        rows: typeof history,
        asOfDate: string,
        expectedSeries: string,
        unavailableDates?: string[]
      ) => typeof history;
    }).getTechnicalTradedHistory(history, '2026-12-11', 'EQ', []);

  const defaultMode = new NsePipelineEngine();
  const selectedMode = new NsePipelineEngine({ replaySeriesMode: 'selected' });
  const mixedMode = new NsePipelineEngine({ replaySeriesMode: 'mixed' });

  assert.deepEqual(invoke(defaultMode).map((row) => row.series), ['EQ']);
  assert.deepEqual(invoke(selectedMode).map((row) => row.series), ['EQ']);
  assert.deepEqual(invoke(mixedMode).map((row) => row.series), ['EQ', 'BE']);
});

test('both archive loaders exclude post-cutoff filenames only for replay', async t => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const os = await import('node:os');
  const {auditBhavcopyArchiveContinuity, auditBhavcopyArchiveContinuityAsync} = await import('./liveFetcher.ts');
  const deliveryDir = fs.mkdtempSync(path.join(os.tmpdir(), 'archive-cutoff-'));
  t.after(() => fs.rmSync(deliveryDir, {recursive: true, force: true}));
  for (const date of ['11122026', '14122026']) {
    fs.writeFileSync(path.join(deliveryDir, `sec_bhavdata_full_${date}.csv`), 'bad data');
  }
  const options = {deliveryDir, referenceIsoDate: '2026-12-11', asOfEodClosed: true, useValidationCache: false};
  for (const audit of [auditBhavcopyArchiveContinuity, auditBhavcopyArchiveContinuityAsync]) {
    assert.equal((await audit(options)).filenameCount, 2);
    const result = await audit({...options, replayCutoff: options.referenceIsoDate});
    assert.equal(result.filenameCount, 1);
    assert.equal(result.invalidFiles[0].filename, 'sec_bhavdata_full_11122026.csv');
  }
});
