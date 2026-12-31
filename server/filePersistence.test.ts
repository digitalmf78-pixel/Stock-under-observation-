import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { atomicWriteFileSync, atomicWriteJsonSync, readJsonSafe } from './filePersistence.ts';
import { createAgentEventCasebook } from './agentEventCasebook.ts';

interface SimpleDoc {
  schemaVersion: 1;
  revision: number;
  items: string[];
}

function isSimpleDoc(value: unknown): value is SimpleDoc {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  return v.schemaVersion === 1 &&
    Number.isInteger(v.revision) &&
    Number(v.revision) >= 0 &&
    Array.isArray(v.items) &&
    v.items.every((item) => typeof item === 'string');
}

function withTempDir(fn: (dir: string) => void | Promise<void>): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimi-file-persistence-'));
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => {
      fs.rmSync(dir, { recursive: true, force: true });
    });
}

test('valid backup generation promotes previous validated primary to .bak atomically (CB-DATA-08)', async () => {
  await withTempDir((dir) => {
    const target = path.join(dir, 'store.json');
    const bak = `${target}.bak`;
    atomicWriteJsonSync(target, { schemaVersion: 1, revision: 1, items: ['historical-1'] }, { pretty: true, preserveBackup: true, validate: isSimpleDoc });
    assert.equal(fs.existsSync(bak), false);

    atomicWriteJsonSync(target, { schemaVersion: 1, revision: 2, items: ['historical-1', 'new-2'] }, { pretty: true, preserveBackup: true, validate: isSimpleDoc });
    assert.equal(fs.existsSync(bak), true);
    const primaryParsed = JSON.parse(fs.readFileSync(target, 'utf-8')) as SimpleDoc;
    const bakParsed = JSON.parse(fs.readFileSync(bak, 'utf-8')) as SimpleDoc;
    assert.equal(primaryParsed.revision, 2);
    assert.deepEqual(bakParsed, { schemaVersion: 1, revision: 1, items: ['historical-1'] });
    const leftoverTmp = fs.readdirSync(dir).filter((name) => name.includes('.tmp.'));
    assert.deepEqual(leftoverTmp, []);
  });
});

test('invalid JSON generation is rejected before touching primary or existing backup (CB-DATA-08)', async () => {
  await withTempDir((dir) => {
    const target = path.join(dir, 'store.json');
    const bak = `${target}.bak`;
    atomicWriteJsonSync(target, { schemaVersion: 1, revision: 1, items: ['v1'] }, { pretty: true, preserveBackup: true, validate: isSimpleDoc });
    atomicWriteJsonSync(target, { schemaVersion: 1, revision: 2, items: ['v1', 'v2'] }, { pretty: true, preserveBackup: true, validate: isSimpleDoc });
    const bakBefore = fs.readFileSync(bak, 'utf-8');
    const primaryBefore = fs.readFileSync(target, 'utf-8');

    assert.throws(
      () => atomicWriteFileSync(target, '{"schemaVersion":1,"revision":3,"items":[', { preserveBackup: true }),
      /Refusing to write invalid content/
    );
    assert.throws(
      () => atomicWriteJsonSync(target, { schemaVersion: 2, revision: 3, items: [] }, { pretty: true, preserveBackup: true, validate: isSimpleDoc }),
      /Refusing to write invalid content/
    );

    assert.equal(fs.readFileSync(target, 'utf-8'), primaryBefore);
    assert.equal(fs.readFileSync(bak, 'utf-8'), bakBefore);
  });
});

test('existing valid backup is preserved when primary is corrupt and a new write runs (CB-DATA-08)', async () => {
  await withTempDir((dir) => {
    const target = path.join(dir, 'store.json');
    const bak = `${target}.bak`;
    atomicWriteJsonSync(target, { schemaVersion: 1, revision: 1, items: ['safe-v1'] }, { pretty: true, preserveBackup: true, validate: isSimpleDoc });
    atomicWriteJsonSync(target, { schemaVersion: 1, revision: 2, items: ['safe-v1', 'safe-v2'] }, { pretty: true, preserveBackup: true, validate: isSimpleDoc });
    const goodBak = fs.readFileSync(bak, 'utf-8');

    // Simulate corrupt primary with trailing garbage like c8455ad
    fs.writeFileSync(target, fs.readFileSync(target, 'utf-8') + 'TRAILING_GARBAGE', 'utf-8');

    // Writing a new valid document must NOT overwrite the valid .bak with the corrupt primary
    atomicWriteJsonSync(target, { schemaVersion: 1, revision: 3, items: ['safe-v1', 'safe-v2', 'v3'] }, { pretty: true, preserveBackup: true, validate: isSimpleDoc });
    assert.equal(fs.readFileSync(bak, 'utf-8'), goodBak);
    assert.equal((JSON.parse(fs.readFileSync(target, 'utf-8')) as SimpleDoc).revision, 3);
  });
});

test('interrupted/partial temp write is caught before rename and leaves primary and .bak untouched (CB-DATA-08)', async () => {
  await withTempDir((dir) => {
    const target = path.join(dir, 'store.json');
    const bak = `${target}.bak`;
    atomicWriteJsonSync(target, { schemaVersion: 1, revision: 1, items: ['v1'] }, { pretty: true, preserveBackup: true, validate: isSimpleDoc });
    atomicWriteJsonSync(target, { schemaVersion: 1, revision: 2, items: ['v1', 'v2'] }, { pretty: true, preserveBackup: true, validate: isSimpleDoc });
    const primaryBefore = fs.readFileSync(target, 'utf-8');
    const bakBefore = fs.readFileSync(bak, 'utf-8');

    const originalWriteSync = fs.writeSync;
    let simulatedFailure = false;
    fs.writeSync = ((fd: number, buffer: NodeJS.ArrayBufferView, offset?: number | null, length?: number | null, position?: number | null) => {
      if (!simulatedFailure) {
        simulatedFailure = true;
        // Simulate partial write returning 0 bytes written on next call
        const chunkLen = Math.min(10, length ?? buffer.byteLength);
        return originalWriteSync(fd, buffer, offset ?? 0, chunkLen, position);
      }
      return 0;
    }) as typeof fs.writeSync;

    try {
      assert.throws(
        () => atomicWriteJsonSync(target, { schemaVersion: 1, revision: 3, items: ['v1', 'v2', 'v3'] }, { pretty: true, preserveBackup: true, validate: isSimpleDoc }),
        /Short write|content verification/
      );
    } finally {
      fs.writeSync = originalWriteSync;
    }

    assert.equal(fs.readFileSync(target, 'utf-8'), primaryBefore);
    assert.equal(fs.readFileSync(bak, 'utf-8'), bakBefore);
    const leftoverTmp = fs.readdirSync(dir).filter((name) => name.includes('.tmp.'));
    assert.deepEqual(leftoverTmp, []);
  });
});

test('corrupt primary recovers from valid backup without losing historical records (CB-DATA-08)', async () => {
  await withTempDir(async (dir) => {
    const casebookPath = path.join(dir, 'agent_event_casebook.json');
    const casebook = createAgentEventCasebook({
      casebookPath,
      now: () => new Date('2026-12-30T10:00:00.000Z'),
    });
    await casebook.upsertEvent({
      schemaVersion: 1,
      eventId: 'a'.repeat(64),
      dedupeKey: 'GNEWS:one',
      eventType: 'NEWS_ITEM',
      source: 'GNEWS',
      sourceEventId: 'one',
      eventTimeUtc: '2026-12-28T09:00:00.000Z',
      observedAtUtc: '2026-12-28T09:01:00.000Z',
      ingestedAtUtc: '2026-12-28T09:01:01.000Z',
      symbols: ['ABC'],
      sectors: [],
      sourceUrl: 'https://example.com/1',
      payload: { headline: 'Historical record 1' },
      status: 'PROCESSING',
      attemptCount: 1,
      lastError: null,
      processedAtUtc: null,
      leaseOwner: 'test',
      leaseExpiresAtUtc: '2026-12-28T09:02:00.000Z',
      nextAttemptAtUtc: null,
    });
    await casebook.upsertEvent({
      schemaVersion: 1,
      eventId: 'b'.repeat(64),
      dedupeKey: 'GNEWS:two',
      eventType: 'NEWS_ITEM',
      source: 'GNEWS',
      sourceEventId: 'two',
      eventTimeUtc: '2026-12-29T09:00:00.000Z',
      observedAtUtc: '2026-12-29T09:01:00.000Z',
      ingestedAtUtc: '2026-12-29T09:01:01.000Z',
      symbols: ['XYZ'],
      sectors: [],
      sourceUrl: 'https://example.com/2',
      payload: { headline: 'Historical record 2' },
      status: 'PROCESSING',
      attemptCount: 1,
      lastError: null,
      processedAtUtc: null,
      leaseOwner: 'test',
      leaseExpiresAtUtc: '2026-12-29T09:02:00.000Z',
      nextAttemptAtUtc: null,
    });

    const goodBak = fs.readFileSync(`${casebookPath}.bak`, 'utf-8');
    // Corrupt primary with truncation
    fs.writeFileSync(casebookPath, '{"schemaVersion":1,"revision":99,"cases":[', 'utf-8');

    const recovered = await casebook.listCases(20);
    assert.equal(recovered.length, 1);
    assert.equal(recovered[0]?.anchorEventId, 'a'.repeat(64));
    // Valid .bak remains preserved untouched during recovery read
    assert.equal(fs.readFileSync(`${casebookPath}.bak`, 'utf-8'), goodBak);
  });
});

test('corrupt primary and corrupt backup fail closed with RECOVERY_REQUIRED error (CB-DATA-08)', async () => {
  await withTempDir(async (dir) => {
    const target = path.join(dir, 'agent_event_casebook.json');
    const bak = `${target}.bak`;
    // Reproduce c8455ad-style trailing garbage in .bak alongside corrupt primary
    fs.writeFileSync(target, '{"schemaVersion":1,"broken":', 'utf-8');
    fs.writeFileSync(bak, '{"schemaVersion":1,"revision":1,"updatedAtUtc":"2026-12-30T10:00:00.000Z","cases":[]}TRAILING_GARBAGE', 'utf-8');

    assert.throws(
      () => readJsonSafe(target, { schemaVersion: 1, revision: 0, updatedAtUtc: '2026-12-30T10:00:00.000Z', cases: [] }, {
        throwOnCorruptWithoutBackup: true,
      }),
      /RECOVERY_REQUIRED.*Both .* and .*\.bak are invalid or corrupt/
    );

    const casebook = createAgentEventCasebook({
      casebookPath: target,
      now: () => new Date('2026-12-30T10:00:00.000Z'),
    });
    await assert.rejects(() => casebook.listCases(), /RECOVERY_REQUIRED/);
  });
});

test('primary valid and backup corrupt allows safe backup regeneration from valid primary without losing historical cases or evidence (CB-DATA-08)', async () => {
  await withTempDir(async (dir) => {
    const casebookPath = path.join(dir, 'agent_event_casebook.json');
    const bakPath = `${casebookPath}.bak`;
    const casebook = createAgentEventCasebook({
      casebookPath,
      now: () => new Date('2026-12-30T10:00:00.000Z'),
    });
    await casebook.upsertEvent({
      schemaVersion: 1,
      eventId: '1'.repeat(64),
      dedupeKey: 'GNEWS:hist-1',
      eventType: 'NEWS_ITEM',
      source: 'GNEWS',
      sourceEventId: 'hist-1',
      eventTimeUtc: '2026-12-28T09:00:00.000Z',
      observedAtUtc: '2026-12-28T09:01:00.000Z',
      ingestedAtUtc: '2026-12-28T09:01:01.000Z',
      symbols: ['TCS'],
      sectors: [],
      sourceUrl: 'https://example.com/tcs',
      payload: { headline: 'TCS quarterly performance solid' },
      status: 'PROCESSING',
      attemptCount: 1,
      lastError: null,
      processedAtUtc: null,
      leaseOwner: 'test',
      leaseExpiresAtUtc: '2026-12-28T09:02:00.000Z',
      nextAttemptAtUtc: null,
    });

    const initialCases = await casebook.listCases();
    assert.equal(initialCases.length, 1);
    assert.equal(initialCases[0]?.anchorEventId, '1'.repeat(64));

    // Simulate corrupt backup with trailing garbage (like c8455ad) while primary is valid
    const primaryRaw = fs.readFileSync(casebookPath, 'utf-8');
    fs.writeFileSync(bakPath, primaryRaw + 'TRAILING_CORRUPT_BYTES_XYZ', 'utf-8');
    assert.throws(() => JSON.parse(fs.readFileSync(bakPath, 'utf-8')));

    // Safe read succeeds from valid primary
    const casesBeforeRegen = await casebook.listCases();
    assert.equal(casesBeforeRegen.length, 1);

    // Regenerate backup atomically from valid primary using atomicWriteFileSync
    atomicWriteFileSync(bakPath, primaryRaw, {
      preserveBackup: false,
      validateContent: (raw) => {
        if (raw.trim().length === 0) return false;
        try {
          const p = JSON.parse(raw);
          return p.schemaVersion === 1 && Array.isArray(p.cases) && p.cases.length === 1;
        } catch {
          return false;
        }
      },
    });

    // Verify generated backup is valid JSON and byte-for-byte identical to primary
    const bakRawAfter = fs.readFileSync(bakPath, 'utf-8');
    const bakParsed = JSON.parse(bakRawAfter);
    assert.equal(bakRawAfter, primaryRaw);
    assert.equal(bakParsed.cases.length, 1);
    assert.equal(bakParsed.cases[0]?.anchorEventId, '1'.repeat(64));
    assert.equal(bakParsed.cases[0]?.evidence?.length, 1);
  });
});

