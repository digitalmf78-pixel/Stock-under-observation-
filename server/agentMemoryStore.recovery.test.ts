import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadAgentMemory } from './agentMemoryStore.ts';

const validMemory = {
  schemaVersion: 1,
  lastUpdatedUtc: '2026-12-28T10:00:00.000Z',
  windowStartDate: null,
  windowEndDate: null,
  marketRegime: null,
  totalLogbookEntriesAnalyzed: 7,
  triggeredCount: 2,
  evaluatedCount: 1,
  overallWinRatePct: 100,
  overallAvgReturnPct: 2.5,
  setupStats: {},
  sectorPerformance: {},
  regimeHistory: {},
  newsRedFlags: [],
  keyLessons: ['preserve historical lesson'],
  recentFailurePatterns: [],
};

test('episodic memory loads validated backup when primary is corrupt', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-memory-backup-'));
  const file = path.join(dir, 'agent_memory.json');
  try {
    fs.writeFileSync(file, '{broken-primary', 'utf8');
    fs.writeFileSync(file + '.bak', JSON.stringify(validMemory), 'utf8');
    const loaded = loadAgentMemory(file);
    assert.equal(loaded.totalLogbookEntriesAnalyzed, 7);
    assert.deepEqual(loaded.keyLessons, ['preserve historical lesson']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('episodic memory fails closed when primary and backup are corrupt', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-memory-corrupt-'));
  const file = path.join(dir, 'agent_memory.json');
  try {
    fs.writeFileSync(file, '{broken-primary', 'utf8');
    fs.writeFileSync(file + '.bak', '{broken-backup', 'utf8');
    assert.throws(() => loadAgentMemory(file), /RECOVERY_REQUIRED/);
    assert.equal(fs.readFileSync(file, 'utf8'), '{broken-primary');
    assert.equal(fs.readFileSync(file + '.bak', 'utf8'), '{broken-backup');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('episodic memory returns defaults when no persisted file exists', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-memory-empty-'));
  try {
    assert.equal(loadAgentMemory(path.join(dir, 'missing.json')).totalLogbookEntriesAnalyzed, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
