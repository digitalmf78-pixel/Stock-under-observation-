import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  classifyOfficialEventType,
  extractExplicitEventDate,
  getOfficialUpcomingEventCalendar,
} from './officialEventCalendar.ts';
import type { ScreenerRow } from '../src/types/trading.ts';

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'official-event-calendar-'));
}

function makeRow(symbol: string, companyName: string): ScreenerRow {
  return {
    symbol,
    companyName,
    nextEarningsDate: '',
  } as ScreenerRow;
}

test('official event classifier distinguishes board meetings from the subject being considered', () => {
  assert.equal(
    classifyOfficialEventType('Board Meeting to consider declaration of dividend'),
    'BOARD_MEETING'
  );
  assert.equal(classifyOfficialEventType('Record Date for interim dividend'), 'RECORD_DATE');
  assert.equal(classifyOfficialEventType('Annual General Meeting'), 'AGM');
  assert.equal(classifyOfficialEventType('Unaudited quarterly financial results'), 'RESULTS');
});

test('event date extraction prefers the meeting date, not the financial period end date', () => {
  const headline =
    'Board Meeting to be held on 29 Dec 2026 to consider unaudited financial results for quarter ended 30 Sep 2026';
  assert.equal(extractExplicitEventDate(headline), '2026-12-29');
  assert.equal(extractExplicitEventDate('Record Date: 30 December 2026 for dividend'), '2026-12-30');
  assert.equal(extractExplicitEventDate('Financial performance for quarter ended 30 Sep 2026'), '');
});

test('calendar combines NSE and BSE official filings, maps BSE scrips exactly and reports publication dates', async () => {
  const rootDir = makeTempDir();
  try {
    const response = await getOfficialUpcomingEventCalendar({
      rows: [
        makeRow('INFY', 'Infosys Limited'),
        makeRow('TCS', 'Tata Consultancy Services Limited'),
      ],
      fundamentalsBySymbol: new Map(),
      rootDir,
      forceRefresh: true,
      deps: {
        now: () => new Date('2026-12-26T06:30:00.000Z'),
        bseSymbolByScripCode: new Map([['500209', 'TCS']]),
        fetchNse: async () => ({
          status: 'OK',
          rawItems: [{
            symbol: 'INFY',
            sm_name: 'Infosys Limited',
            desc: 'Board Meeting to be held on 29 Dec 2026 to consider unaudited financial results for quarter ended 30 Sep 2026',
            attchmntText: '',
            an_dt: '26-Dec-2026 10:00:00',
            attchmntFile: 'https://nsearchives.nseindia.com/corporate/infy-board.pdf',
          }],
        }),
        fetchBse: async () => ({
          status: 'OK',
          rawItems: [{
            SLONGNAME: 'Tata Consultancy Services Limited',
            SCRIP_CD: '500209',
            HEADLINE: 'Record Date for dividend: 30-Dec-2026',
            NEWSSUB: 'Record Date for dividend: 30-Dec-2026',
            DT_TM: '2026-12-25T20:00:00.000Z',
            ATTACHMENTNAME: 'tcs-record-date.pdf',
          }],
        }),
      },
    });

    assert.equal(response.status, 'OK');
    assert.equal(response.total, 2);
    assert.deepEqual(response.items.map((item) => item.symbol).sort(), ['INFY', 'TCS']);
    assert.equal(response.items.find((item) => item.symbol === 'INFY')?.eventDate, '2026-12-29');
    assert.equal(response.items.find((item) => item.symbol === 'INFY')?.publishedDate, '2026-12-26');
    assert.equal(response.items.find((item) => item.symbol === 'TCS')?.eventDate, '2026-12-30');
    assert.equal(response.items.find((item) => item.symbol === 'TCS')?.publishedDate, '2026-12-26');
    assert.ok(response.items.every((item) => item.sourceUrl?.startsWith('https://')));
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test('calendar uses only OFFICIAL reconciled result dates and never promotes estimated dates', async () => {
  const rootDir = makeTempDir();
  try {
    const researchDir = path.join(rootDir, 'data', 'research');
    fs.mkdirSync(researchDir, { recursive: true });
    fs.writeFileSync(
      path.join(researchDir, 'catalysts_cache.json'),
      JSON.stringify({
        bySymbol: {
          INFY: {
            symbol: 'INFY',
            companyName: 'Infosys Limited',
            nextResultDate: '2026-12-29',
            isResultEstimate: false,
            resultDateStatus: 'OFFICIAL',
            resultSource: 'NSE Board Meeting Calendar',
            resultDateUpdatedUtc: '2026-12-25T08:00:00.000Z',
            announcements: [],
          },
          TCS: {
            symbol: 'TCS',
            companyName: 'Tata Consultancy Services Limited',
            nextResultDate: '2026-12-30',
            isResultEstimate: true,
            resultDateStatus: 'ESTIMATED',
            resultSource: 'Yahoo Finance Calendar',
            resultDateUpdatedUtc: '2026-12-25T08:00:00.000Z',
            announcements: [],
          },
        },
      })
    );

    const response = await getOfficialUpcomingEventCalendar({
      rows: [makeRow('INFY', 'Infosys Limited'), makeRow('TCS', 'Tata Consultancy Services Limited')],
      fundamentalsBySymbol: new Map(),
      rootDir,
      forceRefresh: true,
      deps: {
        now: () => new Date('2026-12-26T06:30:00.000Z'),
        fetchNse: async () => ({ status: 'UNAVAILABLE', rawItems: [] }),
        fetchBse: async () => ({ status: 'UNAVAILABLE', rawItems: [] }),
      },
    });

    assert.equal(response.status, 'STALE');
    assert.equal(response.total, 1);
    assert.equal(response.items[0].symbol, 'INFY');
    assert.equal(response.items[0].eventDate, '2026-12-29');
    assert.equal(response.items[0].publishedDate, null);
    assert.equal(response.items[0].verifiedAtUtc, '2026-12-25T08:00:00.000Z');
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});


test('a merged NSE/BSE event is retained as stale when either contributing source is unavailable', async () => {
  const rootDir = makeTempDir();
  try {
    const researchDir = path.join(rootDir, 'data', 'research');
    fs.mkdirSync(researchDir, { recursive: true });
    fs.writeFileSync(
      path.join(researchDir, 'official_event_calendar_cache.json'),
      JSON.stringify({
        schemaVersion: 1,
        asOfDate: '2026-12-26',
        fetchedAtUtc: '2026-12-26T06:00:00.000Z',
        status: 'OK',
        sources: [
          { name: 'NSE', status: 'OK', itemCount: 1 },
          { name: 'BSE', status: 'OK', itemCount: 1 },
          { name: 'RESULT_DATE_CACHE', status: 'CACHE', itemCount: 0 },
        ],
        items: [{
          id: 'evt-shared',
          symbol: 'INFY',
          companyName: 'Infosys Limited',
          eventDate: '2026-12-29',
          eventType: 'RESULTS',
          headline: 'Board meeting for financial results',
          detail: null,
          source: 'NSE Official Filing + BSE Official Filing',
          sources: ['NSE Official Filing', 'BSE Official Filing'],
          sourceUrl: 'https://www.bseindia.com/xml-data/corpfiling/AttachLive/infy.pdf',
          publishedDate: '2026-12-26',
          verifiedAtUtc: null,
          stale: false,
        }],
      })
    );

    const response = await getOfficialUpcomingEventCalendar({
      rows: [makeRow('INFY', 'Infosys Limited')],
      fundamentalsBySymbol: new Map(),
      rootDir,
      forceRefresh: true,
      deps: {
        now: () => new Date('2026-12-26T06:30:00.000Z'),
        fetchNse: async () => ({ status: 'OK', rawItems: [] }),
        fetchBse: async () => ({ status: 'UNAVAILABLE', rawItems: [] }),
      },
    });

    assert.equal(response.status, 'PARTIAL');
    assert.equal(response.total, 1);
    assert.equal(response.items[0].stale, true);
    assert.deepEqual(response.items[0].sources, ['NSE Official Filing', 'BSE Official Filing']);
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});


test('cached filing links are revalidated against official HTTPS exchange hosts before returning to the UI', async () => {
  const rootDir = makeTempDir();
  try {
    const researchDir = path.join(rootDir, 'data', 'research');
    fs.mkdirSync(researchDir, { recursive: true });
    fs.writeFileSync(
      path.join(researchDir, 'official_event_calendar_cache.json'),
      JSON.stringify({
        schemaVersion: 1,
        asOfDate: '2026-12-26',
        fetchedAtUtc: '2026-12-26T06:29:00.000Z',
        status: 'OK',
        sources: [
          { name: 'NSE', status: 'OK', itemCount: 1 },
          { name: 'BSE', status: 'OK', itemCount: 0 },
          { name: 'RESULT_DATE_CACHE', status: 'CACHE', itemCount: 0 },
        ],
        items: [{
          id: 'evt-unsafe-link',
          symbol: 'INFY',
          companyName: 'Infosys Limited',
          eventDate: '2026-12-29',
          eventType: 'RESULTS',
          headline: 'Official results date',
          detail: null,
          source: 'NSE Official Filing',
          sources: ['NSE Official Filing'],
          sourceUrl: 'javascript:alert(1)',
          publishedDate: '2026-12-26',
          verifiedAtUtc: null,
          stale: false,
        }],
      })
    );

    const response = await getOfficialUpcomingEventCalendar({
      rows: [makeRow('INFY', 'Infosys Limited')],
      fundamentalsBySymbol: new Map(),
      rootDir,
      deps: { now: () => new Date('2026-12-26T06:30:00.000Z') },
    });
    assert.equal(response.total, 1);
    assert.equal(response.items[0].sourceUrl, null);
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});
