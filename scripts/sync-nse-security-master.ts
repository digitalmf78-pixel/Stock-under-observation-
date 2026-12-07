import fs from 'node:fs';
import path from 'node:path';
import {
  buildNseSecurityMasterSnapshot,
  NSE_SECURITY_MASTER_SOURCES,
} from '../server/nseSecurityMaster.ts';

const MAX_SOURCE_BYTES = 5 * 1024 * 1024;
const MIN_ROWS = { equity: 1000, etf: 1, reit: 1, invit: 1 } as const;

async function download(url: string): Promise<string> {
  const response = await fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 NSE-V8-Research-Security-Master/1.0',
      Accept: 'text/csv,text/plain,*/*',
      Referer: 'https://www.nseindia.com/static/market-data/securities-available-for-trading',
    },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error('NSE source returned HTTP ' + response.status + ': ' + url);
  const declaredLength = Number(response.headers.get('content-length') || 0);
  if (declaredLength > MAX_SOURCE_BYTES) throw new Error('NSE source exceeds 5 MiB limit: ' + url);
  if (!response.body) throw new Error('NSE source response has no body: ' + url);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    totalBytes += part.value.byteLength;
    if (totalBytes > MAX_SOURCE_BYTES) {
      await reader.cancel();
      throw new Error('NSE source exceeds 5 MiB streaming limit: ' + url);
    }
    chunks.push(part.value);
  }
  if (totalBytes === 0) throw new Error('NSE source is empty: ' + url);
  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  if (/<!doctype html|<html[\s>]/i.test(content.slice(0, 1000))) {
    throw new Error('NSE source returned HTML instead of CSV: ' + url);
  }
  return content;
}

async function main(): Promise<void> {
  const entries = await Promise.all(
    Object.entries(NSE_SECURITY_MASTER_SOURCES).map(async ([key, url]) => [
      key,
      await download(url),
    ] as const)
  );
  const csv = Object.fromEntries(entries) as {
    equity: string;
    etf: string;
    reit: string;
    invit: string;
  };
  const snapshot = buildNseSecurityMasterSnapshot(csv, new Date().toISOString());
  for (const key of Object.keys(MIN_ROWS) as Array<keyof typeof MIN_ROWS>) {
    if (snapshot.counts[key] < MIN_ROWS[key]) {
      throw new Error('NSE ' + key + ' master row count below safe minimum: ' + snapshot.counts[key]);
    }
  }
  const target = path.join(process.cwd(), 'data', 'inputs', 'nse_security_master.json');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temporary = target + '.tmp';
  fs.writeFileSync(temporary, JSON.stringify(snapshot, null, 2) + '\n', 'utf-8');
  fs.renameSync(temporary, target);
  console.log(JSON.stringify({
    fetchedAtUtc: snapshot.fetchedAtUtc,
    counts: snapshot.counts,
    file: 'data/inputs/nse_security_master.json',
  }, null, 2));
}

main().catch((error: unknown) => {
  console.error('NSE security master sync failed:', error);
  process.exitCode = 1;
});
