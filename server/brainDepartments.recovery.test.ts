import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadRadarLogbookDesk, loadStrategyDiscoveryDesk } from './brainDepartments.ts';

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

test('desk loader rejects malformed nested fields and recovers a validated backup', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-desk-schema-'));
  const filePath = path.join(dir, 'radar_logbook_desk.json');
  const valid = {
    department: 'radarLogbookDesk',
    lastProcessedSessionDate: '2026-12-30',
    lastUpdatedUtc: '2026-12-30T12:00:00.000Z',
    sessionsProcessed: 12,
    windowStartDate: '2026-12-01',
    windowEndDate: '2026-12-30',
    totalObservations21d: 8,
    observingCount: 3,
    triggeredCount: 2,
    newTransitionsTodayCount: 1,
    newTransitionSymbols: ['ABC'],
    t1HitCount: 1,
    t2HitCount: 0,
    slHitCount: 0,
    missedExpiredCount: 1,
    invalidatedCount: 0,
    triggeredWinRatePct: 50,
    avgTriggeredReturnPct: 2.5,
    findings: ['Validated historical snapshot'],
    rollingHistory: [{
      sessionDate: '2026-12-30',
      observingCount: 3,
      triggeredCount: 2,
      newTransitionsTodayCount: 1,
      t1HitCount: 1,
      t2HitCount: 0,
      slHitCount: 0,
      missedExpiredCount: 1,
    }],
  };
  try {
    fs.writeFileSync(filePath, JSON.stringify({ ...valid, rollingHistory: [{ sessionDate: '2026-12-30', triggeredCount: 'not-a-number' }] }), 'utf8');
    fs.writeFileSync(filePath + '.bak', JSON.stringify(valid), 'utf8');
    const recovered = loadRadarLogbookDesk(dir);
    assert.equal(recovered?.lastProcessedSessionDate, '2026-12-30');
    assert.equal(recovered?.rollingHistory[0]?.triggeredCount, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test('strategy desk loader accepts legacy snapshots without optional rulesVersion', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-strategy-legacy-'));
  const filePath = path.join(dir, 'strategy_discovery_desk.json');
  const legacy = {
    department: 'strategyDiscoveryDesk',
    lastProcessedSessionDate: '2026-12-30',
    lastUpdatedUtc: '2026-12-30T12:00:00.000Z',
    sessionsProcessed: 12,
    activated: false,
    activationReasons: [],
    marketRegime: 'NEUTRAL',
    primarySetupSignalCount: 4,
    primaryFailureRatePct: null,
    proposedStrategies: [],
    findings: ['Legacy snapshot without rulesVersion'],
    rollingHistory: [],
  };
  try {
    fs.writeFileSync(filePath, JSON.stringify(legacy), 'utf8');
    const loaded = loadStrategyDiscoveryDesk(dir);
    assert.equal(loaded?.lastProcessedSessionDate, '2026-12-30');
    assert.equal(loaded?.rulesVersion, undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
