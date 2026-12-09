import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { syncGitHubBhavcopyArchiveToLocal } from './githubBhavcopyReader.ts';

const CSV_HEADER =
  'SYMBOL, SERIES, DATE1, PREV_CLOSE, OPEN_PRICE, HIGH_PRICE, LOW_PRICE, LAST_PRICE, CLOSE_PRICE, AVG_PRICE, TTL_TRD_QNTY, TURNOVER_LACS, NO_OF_TRADES, DELIV_QTY, DELIV_PER';

function buildValidBhavcopyCsv(): string {
  const rows = [CSV_HEADER];
  for (let i = 0; i < 110; i++) {
    const symbol = `STK${String(i).padStart(4, '0')}`;
    const price = 150 + (i % 50);
    rows.push(
      `${symbol}, EQ, 27-Nov-2026, ${price.toFixed(2)}, ${price.toFixed(2)}, ${(price + 2).toFixed(2)}, ${(price - 1).toFixed(2)}, ${(price + 1).toFixed(2)}, ${(price + 1).toFixed(2)}, ${(price + 0.5).toFixed(2)}, 250000, 380.00, 1800, 110000, 44.00`
    );
  }
  return `${rows.join('\n')}\n`;
}

async function runReaderWithRepository(repository: string): Promise<{
  result: Awaited<ReturnType<typeof syncGitHubBhavcopyArchiveToLocal>>;
  requestUrls: string[];
}> {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'github-bhavcopy-reader-'));
  const requestUrls: string[] = [];
  const csv = buildValidBhavcopyCsv();
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input);
    requestUrls.push(url);
    if (url.startsWith('https://api.github.com/')) {
      return new Response(JSON.stringify([{
        name: 'sec_bhavdata_full_27112026.csv',
        type: 'file',
        size: Buffer.byteLength(csv),
        download_url: 'https://raw.githubusercontent.com/digitalmf78-pixel/Stock-under-observation-/main/data/cache/delivery/sec_bhavdata_full_27112026.csv',
      }]), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === 'https://raw.githubusercontent.com/digitalmf78-pixel/Stock-under-observation-/main/data/cache/delivery/sec_bhavdata_full_27112026.csv') {
      return new Response(csv, { status: 200 });
    }
    return new Response('Unexpected URL', { status: 404 });
  };

  try {
    const result = await syncGitHubBhavcopyArchiveToLocal({
      rootDir,
      repository,
      ref: 'main',
      fetchImpl,
      maxFiles: 1,
    });
    return { result, requestUrls };
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
}

test('GitHub Bhavcopy reader normalizes HTTPS clone URLs before archive listing', async () => {
  const { result, requestUrls } = await runReaderWithRepository(
    'https://github.com/digitalmf78-pixel/Stock-under-observation-.git'
  );
  assert.equal(result.status, 'SYNCED');
  assert.equal(result.downloadedFiles, 1);
  assert.ok(requestUrls[0]?.startsWith(
    'https://api.github.com/repos/digitalmf78-pixel/Stock-under-observation-/contents/'
  ));
});

test('GitHub Bhavcopy reader normalizes SSH clone URLs before archive listing', async () => {
  const { result, requestUrls } = await runReaderWithRepository(
    'git@github.com:digitalmf78-pixel/Stock-under-observation-.git'
  );
  assert.equal(result.status, 'SYNCED');
  assert.equal(result.downloadedFiles, 1);
  assert.ok(requestUrls[0]?.startsWith(
    'https://api.github.com/repos/digitalmf78-pixel/Stock-under-observation-/contents/'
  ));
});

test('GitHub Bhavcopy reader rejects unsupported repository hosts without making a request', async () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'github-bhavcopy-reader-invalid-'));
  let fetchCalled = false;
  try {
    const result = await syncGitHubBhavcopyArchiveToLocal({
      rootDir,
      repository: 'https://example.com/digitalmf78-pixel/Stock-under-observation-.git',
      fetchImpl: (async () => {
        fetchCalled = true;
        throw new Error('fetch must not run for an unsupported host');
      }) as typeof fetch,
    });
    assert.equal(result.status, 'NOT_CONFIGURED');
    assert.equal(fetchCalled, false);
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});


test('GitHub Bhavcopy reader reports FAILED when archive files cannot be downloaded or validated', async () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'github-bhavcopy-reader-partial-'));
  const csv = buildValidBhavcopyCsv();
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input);
    if (url.startsWith('https://api.github.com/')) {
      return new Response(JSON.stringify([{
        name: 'sec_bhavdata_full_27112026.csv',
        type: 'file',
        size: Buffer.byteLength(csv),
        download_url: 'https://raw.githubusercontent.com/digitalmf78-pixel/Stock-under-observation-/main/data/cache/delivery/sec_bhavdata_full_27112026.csv',
      }]), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response('upstream unavailable', { status: 503 });
  };

  try {
    const result = await syncGitHubBhavcopyArchiveToLocal({
      rootDir,
      repository: 'digitalmf78-pixel/Stock-under-observation-',
      ref: 'main',
      fetchImpl,
      maxFiles: 1,
    });
    assert.equal(result.status, 'FAILED');
    assert.equal(result.checkedFiles, 1);
    assert.equal(result.downloadedFiles, 0);
    assert.equal(result.skippedInvalidFiles, 1);
    assert.match(result.message, /sync was incomplete/);
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});


test('GitHub Bhavcopy reader fails closed when dated archive entries have invalid metadata', async () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'github-bhavcopy-reader-metadata-'));
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input);
    if (url.startsWith('https://api.github.com/')) {
      return new Response(JSON.stringify([
        { name: 'sec_bhavdata_full_27112026.csv', type: 'file', size: 0, download_url: 'https://raw.githubusercontent.com/test/empty.csv' },
        { name: 'sec_bhavdata_full_26112026.csv', type: 'file', size: 1200 },
        { name: 'sec_bhavdata_full_25112026.csv', type: 'file', size: 60 * 1024 * 1024, download_url: 'https://raw.githubusercontent.com/test/oversized.csv' },
      ]), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    throw new Error('invalid listing metadata must not trigger downloads');
  };

  try {
    const result = await syncGitHubBhavcopyArchiveToLocal({
      rootDir,
      repository: 'digitalmf78-pixel/Stock-under-observation-',
      ref: 'main',
      fetchImpl,
      maxFiles: 1,
    });
    assert.equal(result.status, 'FAILED');
    assert.equal(result.checkedFiles, 3);
    assert.equal(result.downloadedFiles, 0);
    assert.equal(result.skippedInvalidFiles, 3);
    assert.match(result.message, /invalid metadata/);
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});


test('GitHub Bhavcopy reader fails closed when downloaded bytes disagree with listing size', async () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'github-bhavcopy-reader-size-mismatch-'));
  const csv = buildValidBhavcopyCsv();
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input);
    if (url.startsWith('https://api.github.com/')) {
      return new Response(JSON.stringify([{
        name: 'sec_bhavdata_full_27112026.csv',
        type: 'file',
        size: Buffer.byteLength(csv) + 1,
        download_url: 'https://raw.githubusercontent.com/digitalmf78-pixel/Stock-under-observation-/main/data/cache/delivery/sec_bhavdata_full_27112026.csv',
      }]), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === 'https://raw.githubusercontent.com/digitalmf78-pixel/Stock-under-observation-/main/data/cache/delivery/sec_bhavdata_full_27112026.csv') {
      return new Response(csv, { status: 200 });
    }
    throw new Error('unexpected URL');
  };

  try {
    const result = await syncGitHubBhavcopyArchiveToLocal({
      rootDir,
      repository: 'digitalmf78-pixel/Stock-under-observation-',
      ref: 'main',
      fetchImpl,
      maxFiles: 1,
    });
    assert.equal(result.status, 'FAILED');
    assert.equal(result.checkedFiles, 1);
    assert.equal(result.downloadedFiles, 0);
    assert.equal(result.skippedInvalidFiles, 1);
    assert.match(result.message, /sync was incomplete/);
    assert.equal(
      fs.existsSync(path.join(rootDir, 'data', 'cache', 'delivery', 'sec_bhavdata_full_27112026.csv')),
      false
    );
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});


test('GitHub Bhavcopy reader does not trust a valid local cache file when its size disagrees with archive metadata', async () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'github-bhavcopy-reader-local-size-mismatch-'));
  const csv = buildValidBhavcopyCsv();
  const deliveryDir = path.join(rootDir, 'data', 'cache', 'delivery');
  fs.mkdirSync(deliveryDir, { recursive: true });
  const cachedPath = path.join(deliveryDir, 'sec_bhavdata_full_27112026.csv');
  fs.writeFileSync(cachedPath, csv, 'utf8');
  let downloadRequested = false;
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input);
    if (url.startsWith('https://api.github.com/')) {
      return new Response(JSON.stringify([{
        name: 'sec_bhavdata_full_27112026.csv',
        type: 'file',
        size: Buffer.byteLength(csv) + 1,
        download_url: 'https://raw.githubusercontent.com/digitalmf78-pixel/Stock-under-observation-/main/data/cache/delivery/sec_bhavdata_full_27112026.csv',
      }]), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === 'https://raw.githubusercontent.com/digitalmf78-pixel/Stock-under-observation-/main/data/cache/delivery/sec_bhavdata_full_27112026.csv') {
      downloadRequested = true;
      return new Response(csv, { status: 200 });
    }
    throw new Error('unexpected URL');
  };

  try {
    const result = await syncGitHubBhavcopyArchiveToLocal({
      rootDir,
      repository: 'digitalmf78-pixel/Stock-under-observation-',
      ref: 'main',
      fetchImpl,
      maxFiles: 1,
    });
    assert.equal(downloadRequested, true);
    assert.equal(result.status, 'FAILED');
    assert.equal(result.checkedFiles, 1);
    assert.equal(result.downloadedFiles, 0);
    assert.equal(result.skippedInvalidFiles, 1);
    assert.match(result.message, /sync was incomplete/);
    assert.equal(fs.readFileSync(cachedPath, 'utf8'), csv);
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});


test('GitHub Bhavcopy reader rejects download URLs outside the exact repository archive path', async () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'github-bhavcopy-reader-download-origin-'));
  const csv = buildValidBhavcopyCsv();
  const unexpectedDownloads: string[] = [];
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input);
    if (url.startsWith('https://api.github.com/')) {
      return new Response(JSON.stringify([{
        name: 'sec_bhavdata_full_27112026.csv',
        type: 'file',
        size: Buffer.byteLength(csv),
        download_url: 'https://raw.githubusercontent.com/attacker/other-repo/main/data/cache/delivery/sec_bhavdata_full_27112026.csv',
      }]), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    unexpectedDownloads.push(url);
    throw new Error('untrusted download URL must never be fetched');
  };

  try {
    const result = await syncGitHubBhavcopyArchiveToLocal({
      rootDir,
      repository: 'digitalmf78-pixel/Stock-under-observation-',
      ref: 'main',
      fetchImpl,
      maxFiles: 1,
    });
    assert.equal(result.status, 'FAILED');
    assert.equal(result.checkedFiles, 1);
    assert.equal(result.downloadedFiles, 0);
    assert.equal(result.skippedInvalidFiles, 1);
    assert.match(result.message, /invalid metadata/);
    assert.deepEqual(unexpectedDownloads, []);
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});


test('GitHub Bhavcopy reader rejects malformed UTF-8 bytes even when the declared byte count matches', async () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'github-bhavcopy-reader-utf8-'));
  const csv = buildValidBhavcopyCsv();
  const validBytes = Buffer.from(csv, 'utf8');
  const payload = Buffer.concat([validBytes, Buffer.from([0xff])]);
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input);
    if (url.startsWith('https://api.github.com/')) {
      return new Response(JSON.stringify([{
        name: 'sec_bhavdata_full_27112026.csv',
        type: 'file',
        size: payload.byteLength,
        download_url: 'https://raw.githubusercontent.com/digitalmf78-pixel/Stock-under-observation-/main/data/cache/delivery/sec_bhavdata_full_27112026.csv',
      }]), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === 'https://raw.githubusercontent.com/digitalmf78-pixel/Stock-under-observation-/main/data/cache/delivery/sec_bhavdata_full_27112026.csv') {
      return new Response(payload, { status: 200 });
    }
    throw new Error('unexpected URL');
  };

  try {
    const result = await syncGitHubBhavcopyArchiveToLocal({
      rootDir,
      repository: 'digitalmf78-pixel/Stock-under-observation-',
      ref: 'main',
      fetchImpl,
      maxFiles: 1,
    });
    assert.equal(result.status, 'FAILED');
    assert.equal(result.checkedFiles, 1);
    assert.equal(result.downloadedFiles, 0);
    assert.equal(result.skippedInvalidFiles, 1);
    assert.equal(fs.existsSync(path.join(rootDir, 'data', 'cache', 'delivery', 'sec_bhavdata_full_27112026.csv')), false);
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});
