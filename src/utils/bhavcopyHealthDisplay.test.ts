import assert from 'node:assert/strict';
import test from 'node:test';
import type { BhavcopyHealthReport } from '../types/trading.ts';
import { formatBhavcopyHealthDisplay } from './bhavcopyHealthDisplay.ts';

function makeHealth(overrides: Partial<BhavcopyHealthReport> = {}): BhavcopyHealthReport {
  return {
    filenameCount: 220,
    validatedFileCount: 220,
    expectedTradingSessionCount: 220,
    missingSessionCount: 0,
    invalidFileCount: 0,
    duplicateFileCount: 0,
    latestValidatedEodDate: '2026-12-07',
    latestExpectedEodDate: '2026-12-07',
    dataContinuityStatus: 'COMPLETE',
    recentHistoryComplete: true,
    missingSessionDates: [],
    recentMissingSessionDates: [],
    invalidFiles: [],
    duplicateFiles: [],
    ...overrides,
  };
}

test('complete Bhavcopy health displays valid session counts and green status', () => {
  const display = formatBhavcopyHealthDisplay(makeHealth());
  assert.equal(display.tone, 'ok');
  assert.match(display.label, /Archive COMPLETE · 220\/220 valid · 0 missing · 0 invalid/);
});

test('incomplete history and invalid files are surfaced with warning/error tone', () => {
  const incomplete = formatBhavcopyHealthDisplay(makeHealth({
    dataContinuityStatus: 'MISSING_HISTORICAL_SESSIONS',
    missingSessionCount: 3,
    missingSessionDates: ['2026-11-30', '2026-12-01', '2026-12-02'],
  }));
  assert.equal(incomplete.tone, 'warn');
  assert.match(incomplete.label, /3 missing/);

  const invalid = formatBhavcopyHealthDisplay(makeHealth({
    dataContinuityStatus: 'INVALID_FILES_DETECTED',
    invalidFileCount: 2,
  }));
  assert.equal(invalid.tone, 'err');
  assert.match(invalid.label, /2 invalid/);
});

test('missing health evidence is not displayed as a complete archive', () => {
  const display = formatBhavcopyHealthDisplay(undefined);
  assert.equal(display.tone, 'warn');
  assert.equal(display.label, 'Archive health unavailable');
});
