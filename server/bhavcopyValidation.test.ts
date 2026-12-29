import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  auditBhavcopyArchiveContinuity,
  backfillNseBhavcopiesToMinSessions,
  downloadAndValidateBhavcopyForDate,
  pruneBhavcopyArchiveToLatestSessions,
  getCachedBhavcopyDates,
  isNseTradingDay,
  loadNseTradingCalendar,
  syncLatestBhavcopiesCatchup,
  validateBhavcopyCsvText,
  validateBhavcopyFile,
} from './liveFetcher.ts';
import { NsePipelineEngine } from './nsePipeline.ts';
import { writeNseSecurityMasterTestFixture } from '../tests/helpers/nseSecurityMasterFixture.ts';
import { parseBhavDateToIso } from './csvParser.ts';

const CSV_HEADER =
  'SYMBOL, SERIES, DATE1, PREV_CLOSE, OPEN_PRICE, HIGH_PRICE, LOW_PRICE, LAST_PRICE, CLOSE_PRICE, AVG_PRICE, TTL_TRD_QNTY, TURNOVER_LACS, NO_OF_TRADES, DELIV_QTY, DELIV_PER';

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function isoToBhavDate(iso: string): string {
  const [y, m, d] = iso.split('-');
  return `${d}-${MONTHS_SHORT[Number(m) - 1]}-${y}`;
}

function isoToFilename(iso: string): string {
  const [y, m, d] = iso.split('-');
  return `sec_bhavdata_full_${d}${m}${y}.csv`;
}

function buildValidBhavcopyCsv(
  iso: string,
  rowCount = 110,
  dateOverride?: string,
  includeAlpha = true
): string {
  const dateStr = dateOverride ?? isoToBhavDate(iso);
  const lines = [CSV_HEADER];

  // Stock 0: Strong Cycle A+B, RVOL-capable, liquid stock (for pipeline classification test)
  if (includeAlpha) {
    lines.push(
      `ALPHA, EQ, ${dateStr}, 100.00, 101.00, 105.00, 99.50, 104.00, 104.00, 102.50, 500000, 512.50, 4200, 380000, 76.00`
    );
  }

  for (let i = 1; i < rowCount; i++) {
    const sym = `STK${String(i).padStart(4, '0')}`;
    const px = 150 + (i % 50);
    lines.push(
      `${sym}, EQ, ${dateStr}, ${px.toFixed(2)}, ${px.toFixed(2)}, ${(px + 2).toFixed(2)}, ${(px - 1).toFixed(2)}, ${(px + 1).toFixed(2)}, ${(px + 1).toFixed(2)}, ${(px + 0.5).toFixed(2)}, 250000, 380.00, 1800, 110000, 44.00`
    );
  }
  return `${lines.join('\n')}\n`;
}

function copyCalendarIntoTempRoot(tmpRoot: string): string {
  const srcCal = path.join(process.cwd(), 'data', 'inputs', 'nse_trading_calendar.json');
  const destDir = path.join(tmpRoot, 'data', 'inputs');
  fs.mkdirSync(destDir, { recursive: true });
  fs.copyFileSync(srcCal, path.join(destDir, 'nse_trading_calendar.json'));

  const metaLines = [
    'TckrSymb,CompanyName,InstrumentType,ProviderSector,AsOfDate,Source',
    'ALPHA,Alpha Synthetic Industries Ltd,EQUITY,Industrials,2026-11-27,TestFixture',
  ];
  for (let i = 1; i < 110; i++) {
    const sym = `STK${String(i).padStart(4, '0')}`;
    metaLines.push(`${sym},${sym} Synthetic Manufacturing Ltd,EQUITY,Industrials,2026-11-27,TestFixture`);
  }
  fs.writeFileSync(path.join(destDir, 'fundamental_metrics.csv'), `${metaLines.join('\n')}\n`, 'utf-8');

  const deliveryDir = path.join(tmpRoot, 'data', 'cache', 'delivery');
  fs.mkdirSync(deliveryDir, { recursive: true });
  return deliveryDir;
}

function listTradingDaysInRange(rootDir: string, startIso: string, endIso: string): string[] {
  const cal = loadNseTradingCalendar(rootDir);
  const out: string[] = [];
  for (let ms = Date.parse(`${startIso}T00:00:00Z`); ms <= Date.parse(`${endIso}T00:00:00Z`); ms += 86_400_000) {
    const iso = new Date(ms).toISOString().slice(0, 10);
    if (isNseTradingDay(iso, cal)) out.push(iso);
  }
  return out;
}

test('allows five valid symbol delivery observations when recent market archive continuity is complete', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nse-five-symbol-observations-'));
  try {
    const deliveryDir = copyCalendarIntoTempRoot(tmpRoot);
    const tradingDays = listTradingDaysInRange(tmpRoot, '2026-10-01', '2026-11-27');
    assert.ok(tradingDays.length >= 20);

    const alphaObservationDates = new Set(tradingDays.slice(-5));
    for (const iso of tradingDays) {
      fs.writeFileSync(
        path.join(deliveryDir, isoToFilename(iso)),
        buildValidBhavcopyCsv(iso, 110, undefined, alphaObservationDates.has(iso)),
        'utf-8'
      );
    }

    writeNseSecurityMasterTestFixture(tmpRoot);

    const engine = new NsePipelineEngine({
      rootDir: tmpRoot,
      referenceIsoDate: '2026-11-27',
      asOfEodClosed: true,
    });
    engine.ensureLoaded();

    const health = engine.getBhavcopyHealthReport();
    assert.equal(health.recentHistoryComplete, true);

    const alpha = engine.queryScreener({ limit: 500 }).rows.find((row) => row.symbol === 'ALPHA');
    assert.ok(alpha, 'Expected ALPHA row to exist');
    assert.equal(alpha.valid30dSessions, 5);
    assert.equal(alpha.dailyGt60Count, 5);
    assert.equal(alpha.deliveryCategory, 'A_AND_B');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('validateBhavcopyCsvText rejects empty, HTML, missing columns, wrong DATE1, duplicate headers/rows, and corrupt >1000B payloads', () => {
  const validIso = '2026-11-27';
  const validCsv = buildValidBhavcopyCsv(validIso, 110);
  const okRes = validateBhavcopyCsvText(validCsv, validIso);
  assert.equal(okRes.valid, true);
  assert.equal(okRes.rowsCount, 110);
  assert.deepEqual(okRes.parsedIsoDates, [validIso]);

  // Empty
  assert.equal(validateBhavcopyCsvText('   \n  ', validIso).errorCode, 'EMPTY');

  // HTML saved as CSV (>1000 bytes)
  const htmlPayload = `<!DOCTYPE html><html><head><title>403 Forbidden</title></head><body>${'Access Denied '.repeat(120)}</body></html>`;
  assert.ok(htmlPayload.length > 1000);
  assert.equal(validateBhavcopyCsvText(htmlPayload, validIso).errorCode, 'HTML_RESPONSE');

  // Missing required columns (>1000 bytes)
  const withoutDelivPer = validCsv
    .split('\n')
    .map((line) => {
      if (!line.trim()) return '';
      const cols = line.split(',');
      cols.pop();
      return cols.join(',');
    })
    .join('\n');
  assert.ok(withoutDelivPer.length > 1000);
  assert.equal(validateBhavcopyCsvText(withoutDelivPer, validIso).errorCode, 'MISSING_COLUMNS');

  // Wrong internal DATE1 (>1000 bytes)
  const wrongDateCsv = buildValidBhavcopyCsv(validIso, 110, '26-Nov-2026');
  assert.ok(wrongDateCsv.length > 1000);
  assert.equal(validateBhavcopyCsvText(wrongDateCsv, validIso).errorCode, 'DATE_MISMATCH');

  // Corrupted numeric/garbage CSV (>1000 bytes)
  const corruptedLines = [CSV_HEADER];
  for (let i = 0; i < 110; i++) {
    corruptedLines.push(`STK${i}, EQ, 27-Nov-2026, BAD, BAD, BAD, BAD, BAD, CORRUPT, NaN, NaN, NaN, 0, 0, ???`);
  }
  const corruptedCsv = `${corruptedLines.join('\n')}\n`;
  assert.ok(corruptedCsv.length > 1000);
  assert.equal(validateBhavcopyCsvText(corruptedCsv, validIso).errorCode, 'MALFORMED_ROWS');

  // Duplicate (SYMBOL, SERIES) rows inside CSV
  const lines = validCsv.trim().split('\n');
  lines.push(lines[1]);
  assert.equal(validateBhavcopyCsvText(`${lines.join('\n')}\n`, validIso).errorCode, 'DUPLICATE_ROWS');

  // Duplicate header inside CSV body
  const dupHeaderLines = [...validCsv.trim().split('\n'), CSV_HEADER];
  assert.equal(validateBhavcopyCsvText(`${dupHeaderLines.join('\n')}\n`, validIso).errorCode, 'DUPLICATE_HEADER');
});

test('validateBhavcopyFile rejects an existing local file larger than 50 MB without reading it', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nse-bhav-local-oversize-'));
  try {
    const oversizedPath = path.join(tmpRoot, 'sec_bhavdata_full_27112026.csv');
    fs.writeFileSync(oversizedPath, 'x');
    fs.truncateSync(oversizedPath, 50 * 1024 * 1024 + 1);
    const result = validateBhavcopyFile(oversizedPath, '2026-11-27', { useCache: false });
    assert.equal(result.valid, false);
    assert.equal(result.errorCode, 'FILE_TOO_LARGE');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('downloadAndValidateBhavcopyForDate rejects responses declaring more than 50 MB before writing', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nse-bhav-oversize-'));
  try {
    const deliveryDir = path.join(tmpRoot, 'delivery');
    const iso = '2026-11-27';
    const result = await downloadAndValidateBhavcopyForDate(iso, deliveryDir, {
      fetchImpl: async () => new Response(buildValidBhavcopyCsv(iso), {
        status: 200,
        headers: { 'content-length': String(50 * 1024 * 1024 + 1) },
      }),
    });
    assert.equal(result.status, 'UNAVAILABLE');
    assert.match(result.error || '', /exceeds .* byte limit/i);
    assert.equal(fs.existsSync(path.join(deliveryDir, isoToFilename(iso))), false);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

for (const gapAvailable of [true, false]) {
  test(`backfill counts repaired gaps toward the target (gap available: ${gapAvailable})`, async (t) => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nse-backfill-target-'));
    t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
    const deliveryDir = copyCalendarIntoTempRoot(rootDir);
    const dates = listTradingDaysInRange(rootDir, '2026-11-01', '2026-11-27').slice(-5);
    const [oldest, extra, first, gap, latest] = dates;
    for (const iso of [first, latest]) {
      fs.writeFileSync(path.join(deliveryDir, isoToFilename(iso)), buildValidBhavcopyCsv(iso));
    }
    const requested = new Set<string>();
    const result = await backfillNseBhavcopiesToMinSessions({
      rootDir, deliveryDir, referenceIsoDate: latest, asOfEodClosed: true, minSessions: 3, targetSessions: 4,
      fetchImpl: async (input) => {
        const iso = dates.find(date => String(input).endsWith(isoToFilename(date)));
        if (!iso) return new Response(null, { status: 404 });
        requested.add(iso);
        if (iso === gap && !gapAvailable) return new Response(null, { status: 404 });
        return new Response(buildValidBhavcopyCsv(iso));
      },
    });
    assert.deepEqual([...requested].sort(), (gapAvailable ? [extra, gap] : [oldest, extra, gap]).sort());
    assert.equal(result.finalCachedCount, 4);
    assert.deepEqual(result.audit.recentMissingSessionDates, gapAvailable ? [] : [gap]);
  });
}

test('Detects internal date gap even when cached files > 220 and repairs only missing sessions without deleting valid history', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nse-bhav-gap220-'));
  try {
    const deliveryDir = copyCalendarIntoTempRoot(tmpRoot);
    const tradingDays = listTradingDaysInRange(tmpRoot, '2026-01-01', '2026-11-27');
    assert.ok(tradingDays.length === 223, `Expected 223 trading days, got ${tradingDays.length}`);

    // Remove 1 historical date (2026-06-15) and 1 recent 30D date (2026-11-12) -> 221 files (>220!)
    const missingGapDates = ['2026-06-15', '2026-11-12'];
    for (const iso of tradingDays) {
      if (missingGapDates.includes(iso)) continue;
      fs.writeFileSync(path.join(deliveryDir, isoToFilename(iso)), buildValidBhavcopyCsv(iso), 'utf-8');
    }
    // Unrelated state file that must never be touched
    const stateFile = path.join(deliveryDir, 'v8_delivery_scan_streak_state.csv');
    fs.writeFileSync(stateFile, 'SYMBOL,STREAK\nRELIANCE,5\n', 'utf-8');

    const preAudit = auditBhavcopyArchiveContinuity({
      deliveryDir,
      rootDir: tmpRoot,
      referenceIsoDate: '2026-11-27',
      asOfEodClosed: true,
      useValidationCache: false,
    });

    assert.equal(preAudit.filenameCount, 221);
    assert.equal(preAudit.validatedFileCount, 221);
    assert.equal(preAudit.expectedTradingSessionCount, 223);
    assert.equal(preAudit.missingSessionCount, 2);
    assert.deepEqual(preAudit.missingSessionDates, missingGapDates);
    assert.deepEqual(preAudit.recentMissingSessionDates, ['2026-11-12']);
    assert.equal(preAudit.recentHistoryComplete, false);
    assert.equal(preAudit.dataContinuityStatus, 'INCOMPLETE_RECENT_HISTORY');

    // Backfill must NOT short-circuit despite 221 (>220) cached files, and must request ONLY missing dates
    const fetchedUrls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      fetchedUrls.push(url);
      const m = url.match(/sec_bhavdata_full_(\d{2})(\d{2})(\d{4})\.csv$/);
      if (!m) return new Response('Not Found', { status: 404 });
      const iso = `${m[3]}-${m[2]}-${m[1]}`;
      return new Response(buildValidBhavcopyCsv(iso), { status: 200 });
    };

    const existingSamplePath = path.join(deliveryDir, isoToFilename('2026-01-01'));
    const beforeSampleMtime = fs.statSync(existingSamplePath).mtimeMs;

    const res = await backfillNseBhavcopiesToMinSessions({
      minSessions: 200,
      targetSessions: 220,
      referenceIsoDate: '2026-11-27',
      asOfEodClosed: true,
      deliveryDir,
      rootDir: tmpRoot,
      fetchImpl: mockFetch,
    });

    assert.deepEqual(res.downloadedDates, missingGapDates);
    assert.equal(fetchedUrls.length, 2);
    assert.equal(res.finalCachedCount, 223);
    assert.equal(res.audit.missingSessionCount, 0);
    assert.equal(res.audit.dataContinuityStatus, 'COMPLETE');
    assert.equal(fs.statSync(existingSamplePath).mtimeMs, beforeSampleMtime);
    assert.equal(fs.readFileSync(stateFile, 'utf-8'), 'SYMBOL,STREAK\nRELIANCE,5\n');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('Detects and repairs corrupted >1000B CSV, wrong DATE1, missing columns, HTML saved as CSV, and duplicate files safely', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nse-bhav-invalid-repair-'));
  try {
    const deliveryDir = copyCalendarIntoTempRoot(tmpRoot);
    const tradingDays = listTradingDaysInRange(tmpRoot, '2026-10-01', '2026-11-27');

    for (const iso of tradingDays) {
      fs.writeFileSync(path.join(deliveryDir, isoToFilename(iso)), buildValidBhavcopyCsv(iso), 'utf-8');
    }

    // Inject 4 distinct invalid files (>1000 bytes each!)
    const corruptIso = '2026-11-18';
    const wrongDateIso = '2026-11-19';
    const missingColsIso = '2026-11-20';
    const htmlIso = '2026-11-27'; // latest expected EOD!

    fs.writeFileSync(
      path.join(deliveryDir, isoToFilename(corruptIso)),
      `${CSV_HEADER}\n${'BAD,EQ,18-Nov-2026,x,x,x,x,x,bad,nan,nan,nan,0,0,oops\n'.repeat(110)}`,
      'utf-8'
    );
    fs.writeFileSync(
      path.join(deliveryDir, isoToFilename(wrongDateIso)),
      buildValidBhavcopyCsv(wrongDateIso, 110, '18-Nov-2026'),
      'utf-8'
    );
    fs.writeFileSync(
      path.join(deliveryDir, isoToFilename(missingColsIso)),
      buildValidBhavcopyCsv(missingColsIso)
        .split('\n')
        .map((l) => (l.trim() ? l.split(',').slice(0, -1).join(',') : ''))
        .join('\n'),
      'utf-8'
    );
    fs.writeFileSync(
      path.join(deliveryDir, isoToFilename(htmlIso)),
      `<!DOCTYPE html><html><body><h1>NSE Rate Limit</h1>${'<p>Retry later</p>'.repeat(100)}</body></html>`,
      'utf-8'
    );

    // Non-canonical duplicate filename on disk
    const dupFilename = 'sec_bhavdata_full_17112026 (1).csv';
    fs.writeFileSync(path.join(deliveryDir, dupFilename), buildValidBhavcopyCsv('2026-11-17'), 'utf-8');

    // Verify validateBhavcopyFile & getCachedBhavcopyDates reject all 4 invalid files
    assert.equal(validateBhavcopyFile(path.join(deliveryDir, isoToFilename(corruptIso)), corruptIso).valid, false);
    assert.equal(validateBhavcopyFile(path.join(deliveryDir, isoToFilename(wrongDateIso)), wrongDateIso).valid, false);
    assert.equal(validateBhavcopyFile(path.join(deliveryDir, isoToFilename(missingColsIso)), missingColsIso).valid, false);
    assert.equal(validateBhavcopyFile(path.join(deliveryDir, isoToFilename(htmlIso)), htmlIso).valid, false);

    const preAudit = auditBhavcopyArchiveContinuity({
      deliveryDir,
      rootDir: tmpRoot,
      referenceIsoDate: '2026-11-27',
      asOfEodClosed: true,
      minSessions: tradingDays.length,
      useValidationCache: false,
    });

    assert.equal(preAudit.filenameCount, tradingDays.length + 1);
    assert.equal(preAudit.validatedFileCount, tradingDays.length - 4);
    assert.equal(preAudit.invalidFileCount, 5); // 4 corrupt canonical + 1 duplicate copy
    assert.equal(preAudit.duplicateFileCount, 1);
    assert.equal(preAudit.missingSessionCount, 4);
    assert.equal(preAudit.latestValidatedEodDate, '2026-11-26');
    assert.equal(preAudit.latestExpectedEodDate, '2026-11-27');
    assert.equal(preAudit.recentHistoryComplete, false);
    assert.equal(preAudit.dataContinuityStatus, 'INCOMPLETE_RECENT_HISTORY');

    const cachedValidDates = getCachedBhavcopyDates(deliveryDir, { useValidationCache: false });
    assert.equal(cachedValidDates.includes(htmlIso), false);
    assert.equal(cachedValidDates[cachedValidDates.length - 1], '2026-11-26');

    // Verify valid sibling file is untouched while invalid files are safely repaired
    const validSiblingPath = path.join(deliveryDir, isoToFilename('2026-11-17'));
    const validSiblingMtime = fs.statSync(validSiblingPath).mtimeMs;
    const validSiblingContent = fs.readFileSync(validSiblingPath, 'utf-8');

    const requestedDates: string[] = [];
    const repairFetch: typeof fetch = async (input) => {
      const url = String(input);
      const m = url.match(/sec_bhavdata_full_(\d{2})(\d{2})(\d{4})\.csv$/);
      if (!m) return new Response('Not found', { status: 404 });
      const iso = `${m[3]}-${m[2]}-${m[1]}`;
      requestedDates.push(iso);
      return new Response(buildValidBhavcopyCsv(iso), { status: 200 });
    };

    const catchup = await syncLatestBhavcopiesCatchup(30, {
      deliveryDir,
      rootDir: tmpRoot,
      referenceIsoDate: '2026-11-27',
      asOfEodClosed: true,
      fetchImpl: repairFetch,
    });

    assert.deepEqual(catchup.repairedDates, [corruptIso, wrongDateIso, missingColsIso, htmlIso]);
    assert.deepEqual(requestedDates.sort(), [corruptIso, wrongDateIso, missingColsIso, htmlIso]);
    assert.equal(catchup.latestCachedDate, '2026-11-27');
    assert.equal(catchup.audit.missingSessionCount, 0);
    assert.equal(catchup.audit.recentHistoryComplete, true);

    // Valid historical sibling untouched
    assert.equal(fs.statSync(validSiblingPath).mtimeMs, validSiblingMtime);
    assert.equal(fs.readFileSync(validSiblingPath, 'utf-8'), validSiblingContent);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('Handles unavailable latest NSE session safely without deleting valid history and withholds silent stock classification until complete', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nse-bhav-unavail-latest-'));
  try {
    const deliveryDir = copyCalendarIntoTempRoot(tmpRoot);
    // 2026-10-01 .. 2026-11-27 has > 35 trading sessions; leave out latest 2026-11-27
    const tradingDays = listTradingDaysInRange(tmpRoot, '2026-10-01', '2026-11-27');
    const latestIso = '2026-11-27';

    for (const iso of tradingDays) {
      if (iso === latestIso) continue;
      fs.writeFileSync(path.join(deliveryDir, isoToFilename(iso)), buildValidBhavcopyCsv(iso), 'utf-8');
    }

    // Attempt download when NSE returns 404 for latest session (and even test HTML rejection on download!)
    const failFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('27112026')) {
        return new Response('Not Found', { status: 404 });
      }
      return new Response('Not Found', { status: 404 });
    };

    const syncRes = await syncLatestBhavcopiesCatchup(30, {
      deliveryDir,
      rootDir: tmpRoot,
      referenceIsoDate: latestIso,
      asOfEodClosed: true,
      fetchImpl: failFetch,
    });

    assert.deepEqual(syncRes.downloadedDates, []);
    assert.deepEqual(syncRes.unavailableDates, [latestIso]);
    assert.equal(syncRes.latestCachedDate, '2026-11-26');
    assert.equal(syncRes.latestExpectedEodDate, latestIso);
    assert.equal(syncRes.audit.missingSessionCount, 1);
    assert.deepEqual(syncRes.audit.missingSessionDates, [latestIso]);
    assert.equal(syncRes.audit.recentHistoryComplete, false);
    assert.equal(syncRes.audit.dataContinuityStatus, 'INCOMPLETE_RECENT_HISTORY');

    // Valid older history must still be 100% present on disk
    assert.equal(fs.existsSync(path.join(deliveryDir, isoToFilename('2026-10-01'))), true);
    assert.equal(fs.existsSync(path.join(deliveryDir, isoToFilename('2026-11-26'))), true);

    // Pipeline MUST NOT silently classify ALPHA when recent history (latest session 2026-11-27) is incomplete!
    writeNseSecurityMasterTestFixture(tmpRoot);

    const incompleteEngine = new NsePipelineEngine({
      rootDir: tmpRoot,
      referenceIsoDate: latestIso,
      asOfEodClosed: true,
      minSessions: tradingDays.length,
    });
    incompleteEngine.ensureLoaded();
    const health = incompleteEngine.getBhavcopyHealthReport();
    assert.equal(health.recentHistoryComplete, false);
    assert.equal(health.missingSessionCount, 1);
    assert.equal(health.latestValidatedEodDate, '2026-11-26');

    const screenerIncomplete = incompleteEngine.queryScreener({ limit: 500 });
    const alphaIncomplete = screenerIncomplete.rows.find((r) => r.symbol === 'ALPHA');
    assert.ok(alphaIncomplete, 'Expected ALPHA row to exist');
    assert.equal(alphaIncomplete.deliveryCategory, 'WAIT_FOR_DATA');
    assert.equal(alphaIncomplete.swingTier, 'NONE');
    assert.equal(alphaIncomplete.rvolBand, 'WAIT_FOR_DATA');
    assert.equal(alphaIncomplete.liquidityTier, 'WAIT_FOR_DATA');
    assert.equal(
      screenerIncomplete.rows.filter((r) => r.swingTier !== 'NONE').length,
      0,
      'No stock may be silently classified into Tier 1-3 when required recent history is incomplete'
    );

    // Now download valid 2026-11-27 and ensure pipeline classifies cleanly
    const dlRes = await downloadAndValidateBhavcopyForDate(latestIso, deliveryDir, {
      fetchImpl: async () => new Response(buildValidBhavcopyCsv(latestIso), { status: 200 }),
    });
    assert.equal(dlRes.status, 'DOWNLOADED');

    const completeEngine = new NsePipelineEngine({
      rootDir: tmpRoot,
      referenceIsoDate: latestIso,
      asOfEodClosed: true,
      minSessions: tradingDays.length,
    });
    completeEngine.ensureLoaded();
    assert.equal(completeEngine.getBhavcopyHealthReport().dataContinuityStatus, 'COMPLETE');
    const alphaComplete = completeEngine.queryScreener({ q: 'ALPHA' }).rows.find((r) => r.symbol === 'ALPHA');
    assert.ok(alphaComplete);
    assert.equal(alphaComplete.deliveryCategory, 'A_AND_B');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('prunes only files older than the latest 220 complete sessions and preserves unrelated state', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nse-bhav-retention-'));
  try {
    const deliveryDir = copyCalendarIntoTempRoot(tmpRoot);
    const tradingDays = listTradingDaysInRange(tmpRoot, '2026-01-01', '2026-11-27');
    assert.equal(tradingDays.length, 223);
    for (const iso of tradingDays) {
      fs.writeFileSync(path.join(deliveryDir, isoToFilename(iso)), buildValidBhavcopyCsv(iso), 'utf8');
    }
    const stateFile = path.join(deliveryDir, 'v8_delivery_scan_streak_state.csv');
    fs.writeFileSync(stateFile, 'SYMBOL,STREAK\nRELIANCE,5\n', 'utf8');

    const result = pruneBhavcopyArchiveToLatestSessions({
      deliveryDir,
      rootDir: tmpRoot,
      referenceIsoDate: '2026-11-27',
      asOfEodClosed: true,
      targetSessions: 220,
    });

    assert.equal(result.pruned, true);
    assert.equal(result.removedFiles.length, 3);
    assert.equal(getCachedBhavcopyDates(deliveryDir, { useValidationCache: false }).length, 220);
    assert.equal(fs.existsSync(path.join(deliveryDir, isoToFilename(tradingDays[0]!))), false);
    assert.equal(fs.existsSync(path.join(deliveryDir, isoToFilename(tradingDays[2]!))), false);
    assert.equal(fs.existsSync(path.join(deliveryDir, isoToFilename(tradingDays[3]!))), true);
    assert.equal(fs.readFileSync(stateFile, 'utf8'), 'SYMBOL,STREAK\nRELIANCE,5\n');
    const postAudit = auditBhavcopyArchiveContinuity({
      deliveryDir,
      rootDir: tmpRoot,
      referenceIsoDate: '2026-11-27',
      asOfEodClosed: true,
      minSessions: 200,
      useValidationCache: false,
    });
    assert.equal(postAudit.dataContinuityStatus, 'COMPLETE');
    assert.equal(postAudit.missingSessionCount, 0);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('retention reports failure when deleting an older dated Bhavcopy file fails', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nse-bhav-retention-delete-failure-'));
  try {
    const deliveryDir = copyCalendarIntoTempRoot(tmpRoot);
    const tradingDays = listTradingDaysInRange(tmpRoot, '2026-01-01', '2026-11-27');
    assert.equal(tradingDays.length, 223);
    for (const iso of tradingDays) {
      fs.writeFileSync(path.join(deliveryDir, isoToFilename(iso)), buildValidBhavcopyCsv(iso), 'utf8');
    }
    const blockedFilename = isoToFilename(tradingDays[0]!);
    const result = pruneBhavcopyArchiveToLatestSessions({
      deliveryDir,
      rootDir: tmpRoot,
      referenceIsoDate: '2026-11-27',
      asOfEodClosed: true,
      targetSessions: 220,
      unlinkFile: (filePath) => {
        if (path.basename(filePath) === blockedFilename) throw new Error('simulated permission failure');
        fs.unlinkSync(filePath);
      },
    });

    assert.equal(result.pruned, false);
    assert.match(result.reason, new RegExp(blockedFilename));
    assert.equal(result.retainedSessions, 221); // The undeleted older file remains valid and must be counted.
    assert.equal(result.removedFiles.length, 2);
    assert.equal(fs.existsSync(path.join(deliveryDir, blockedFilename)), true);
    assert.equal(getCachedBhavcopyDates(deliveryDir, { useValidationCache: false }).length, 221);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('retention reports failure when an older dated Bhavcopy path is a directory', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nse-bhav-retention-non-file-'));
  try {
    const deliveryDir = copyCalendarIntoTempRoot(tmpRoot);
    const tradingDays = listTradingDaysInRange(tmpRoot, '2026-01-01', '2026-11-27');
    assert.equal(tradingDays.length, 223);
    for (const iso of tradingDays) {
      fs.writeFileSync(path.join(deliveryDir, isoToFilename(iso)), buildValidBhavcopyCsv(iso), 'utf8');
    }

    const blockedFilename = isoToFilename(tradingDays[0]!);
    const blockedPath = path.join(deliveryDir, blockedFilename);
    fs.unlinkSync(blockedPath);
    fs.mkdirSync(blockedPath);

    const result = pruneBhavcopyArchiveToLatestSessions({
      deliveryDir,
      rootDir: tmpRoot,
      referenceIsoDate: '2026-11-27',
      asOfEodClosed: true,
      targetSessions: 220,
    });

    assert.equal(result.pruned, false);
    assert.match(result.reason, new RegExp(blockedFilename));
    assert.equal(result.retainedSessions, 220);
    assert.equal(result.removedFiles.length, 2);
    assert.equal(fs.statSync(blockedPath).isDirectory(), true);
    assert.equal(getCachedBhavcopyDates(deliveryDir, { useValidationCache: false }).length, 220);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('retention refuses to delete history when fewer than 220 validated sessions exist', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nse-bhav-retention-guard-'));
  try {
    const deliveryDir = copyCalendarIntoTempRoot(tmpRoot);
    const tradingDays = listTradingDaysInRange(tmpRoot, '2026-01-01', '2026-11-27');
    for (const iso of tradingDays.slice(-219)) {
      fs.writeFileSync(path.join(deliveryDir, isoToFilename(iso)), buildValidBhavcopyCsv(iso), 'utf8');
    }
    const before = fs.readdirSync(deliveryDir).sort();
    const result = pruneBhavcopyArchiveToLatestSessions({
      deliveryDir,
      rootDir: tmpRoot,
      referenceIsoDate: '2026-11-27',
      asOfEodClosed: true,
      targetSessions: 220,
    });
    assert.equal(result.pruned, false);
    assert.deepEqual(fs.readdirSync(deliveryDir).sort(), before);
    assert.equal(result.removedFiles.length, 0);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('parseBhavDateToIso rejects unknown month names and impossible calendar dates without falling back to Jan', () => {
  assert.equal(parseBhavDateToIso('13-Nov-2026'), '2026-11-13');
  assert.equal(parseBhavDateToIso('2026-11-13'), '2026-11-13');
  assert.equal(parseBhavDateToIso('31-Foo-2026'), '');
  assert.equal(parseBhavDateToIso('31-Feb-2026'), '');
  assert.equal(parseBhavDateToIso('2026-02-30'), '');
  assert.equal(parseBhavDateToIso('not-a-date'), '');
  assert.equal(parseBhavDateToIso(''), '');
});

test('NsePipelineEngine uses quoted CSV parsing in parseBhavcopyFileIntoHistory and rejects/skips invalid DATE1', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nse-bhav-csvquote-'));
  try {
    const deliveryDir = copyCalendarIntoTempRoot(tmpRoot);
    const iso = '2026-11-27';
    const bhavDate = isoToBhavDate(iso);

    // Header includes an extra quoted descriptive column containing commas before DELIV_PER
    const header =
      'SYMBOL, "META,NOTE", SERIES, DATE1, PREV_CLOSE, OPEN_PRICE, HIGH_PRICE, LOW_PRICE, CLOSE_PRICE, AVG_PRICE, TTL_TRD_QNTY, TURNOVER_LACS, NO_OF_TRADES, DELIV_QTY, DELIV_PER';
    const lines = [header];
    lines.push(
      `ALPHA, "Manufacturing, India", EQ, ${bhavDate}, 100.00, 101.00, 105.00, 99.50, 104.00, 102.50, 500000, 512.50, 4200, 380000, 76.00`
    );
    for (let i = 1; i < 110; i++) {
      const sym = `STK${String(i).padStart(4, '0')}`;
      lines.push(
        `${sym}, "Sector, India", EQ, ${bhavDate}, 150.00, 150.00, 152.00, 149.00, 151.00, 150.50, 250000, 380.00, 1800, 110000, 44.00`
      );
    }
    fs.writeFileSync(path.join(deliveryDir, isoToFilename(iso)), `${lines.join('\n')}\n`, 'utf-8');

    writeNseSecurityMasterTestFixture(tmpRoot);

    const engine = new NsePipelineEngine({
      rootDir: tmpRoot,
      referenceIsoDate: iso,
      asOfEodClosed: true,
      minSessions: 1,
    });
    engine.ensureLoaded();

    const alpha = engine.queryScreener({ q: 'ALPHA' }).rows.find((r) => r.symbol === 'ALPHA');
    assert.ok(alpha, 'Expected ALPHA row parsed accurately across quoted CSV column with comma');
    assert.equal(alpha.delivPer, 76);
    assert.equal(alpha.closePrice, 104);

    // Unknown month '15-Foo-2026' must be caught by validator (never treated as 2026-01-15)
    const corruptLines = [...lines];
    corruptLines[1] = `BETA, "Manufacturing, India", EQ, 15-Foo-2026, 100.00, 101.00, 105.00, 99.50, 104.00, 102.50, 500000, 512.50, 4200, 380000, 76.00`;
    const badRes = validateBhavcopyCsvText(`${corruptLines.join('\n')}\n`, iso);
    assert.equal(badRes.valid, false);
    assert.equal(badRes.errorCode, 'DATE_MISMATCH');

    // parseBhavcopyFileIntoHistory skips individual invalid-DATE1 rows even if invoked directly
    const directFile = 'sec_bhavdata_full_badrow.csv';
    fs.writeFileSync(
      path.join(deliveryDir, directFile),
      [
        header,
        `GAMMA, "Quoted, Note", EQ, 15-Foo-2026, 150.00, 150.00, 152.00, 149.00, 151.00, 150.50, 250000, 380.00, 1800, 110000, 44.00`,
      ].join('\n'),
      'utf-8'
    );
    (
      engine as unknown as {
        parseBhavcopyFileIntoHistory: (
          dir: string,
          f: string,
          isoDate: string,
          allowed: Set<string>
        ) => void;
      }
    ).parseBhavcopyFileIntoHistory(deliveryDir, directFile, iso, new Set(['EQ', 'BE', 'BZ']));
    const gammaHistory = (
      engine as unknown as { historyBySymbol: Map<string, unknown[]> }
    ).historyBySymbol.get('GAMMA');
    assert.equal(gammaHistory, undefined);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});


test('11 Dec: retry official mirror after 503, validate date, and reuse the validated cache', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'delivery-mirror-'));
  try {
    const hosts: string[] = [];
    const fetchImpl: typeof fetch = async input => {
      hosts.push(new URL(String(input)).hostname);
      return hosts.length === 1 ? new Response(null, {status: 503})
        : new Response(buildValidBhavcopyCsv('2026-12-11'));
    };
    const get = (date: string) => downloadAndValidateBhavcopyForDate(date, dir, {fetchImpl});
    assert.equal((await get('2026-12-11')).status, 'DOWNLOADED');
    assert.equal((await get('2026-12-11')).status, 'ALREADY_CACHED');
    assert.deepEqual(hosts, ['nsearchives.nseindia.com', 'archives.nseindia.com']);
    const wrong = await get('2026-12-10');
    assert.equal(wrong.status, 'UNAVAILABLE');
    assert.equal(fs.existsSync(wrong.filePath), false);
  } finally {
    fs.rmSync(dir, {recursive:true, force:true});
  }
});
