import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadRadarLogbookDesk } from './brainDepartments.ts';

test('desk snapshot loader treats a missing snapshot as a normal first-run state', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-desk-missing-'));
  try {
    assert.equal(loadRadarLogbookDesk(dir), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('desk snapshot loader fails closed when primary and backup are both corrupt', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-desk-corrupt-'));
  const filePath = path.join(dir, 'radar_logbook_desk.json');
  try {
    fs.writeFileSync(filePath, '{primary-corrupt', 'utf8');
    fs.writeFileSync(filePath + '.bak', '{backup-corrupt', 'utf8');
    assert.throws(
      () => loadRadarLogbookDesk(dir),
      /RECOVERY_REQUIRED: Both radar_logbook_desk\.json and radar_logbook_desk\.json\.bak are invalid or corrupt/
    );
    assert.equal(fs.readFileSync(filePath, 'utf8'), '{primary-corrupt');
    assert.equal(fs.readFileSync(filePath + '.bak', 'utf8'), '{backup-corrupt');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
