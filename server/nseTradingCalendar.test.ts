import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadNseTradingCalendar, resolveValidatedSessionCloseUtc } from './liveFetcher.ts';

test('validated regular and authoritative special sessions use exact cash-market close; unknown special sessions fail closed', () => {
  const calendar = loadNseTradingCalendar(process.cwd());
  const validated = new Set(['2026-11-08', '2025-10-21', '2026-12-29']);
  assert.equal(resolveValidatedSessionCloseUtc('2026-12-29', validated, calendar), '2026-12-29T10:00:00.000Z');
  assert.equal(resolveValidatedSessionCloseUtc('2026-11-08', validated, calendar), '2026-11-08T10:00:00.000Z');
  assert.equal(resolveValidatedSessionCloseUtc('2025-10-21', validated, calendar), null);
  assert.equal(resolveValidatedSessionCloseUtc('2026-11-08', new Set(), calendar), null);
});

test('invalid special-session close metadata is ignored rather than treated as a close time', () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nse-special-close-'));
  try {
    const dir = path.join(rootDir, 'data', 'inputs');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'nse_trading_calendar.json'), JSON.stringify({
      years: {
        '2026': {
          holidays: [],
          special_sessions: { '2026-11-08': 'Muhurat' },
          special_market_close_ist: { '2026-11-08': '17:00:99' },
        },
      },
    }), 'utf8');
    const calendar = loadNseTradingCalendar(rootDir);
    assert.equal(resolveValidatedSessionCloseUtc('2026-11-08', new Set(['2026-11-08']), calendar), null);
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});
