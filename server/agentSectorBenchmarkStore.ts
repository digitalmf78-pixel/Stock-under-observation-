import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NSEClient } from 'nse-bse-api';
import { atomicWriteJsonSync, readJsonSafe, withFileLock } from './filePersistence.ts';
import { parseCsvRecords, toNum } from './csvParser.ts';
import type { AgentBenchmarkSeries } from './agentBenchmarkContext.ts';
import type { AgentSectorBenchmarkMapping } from './agentSectorBenchmarkMapping.ts';

export interface AgentSectorIndexBar {
  indexName: string;
  close: number;
}

interface AgentSectorIndexDay {
  fetchedAtUtc: string;
  bars: AgentSectorIndexBar[];
}

interface AgentSectorIndexCache {
  schemaVersion: 1;
  source: 'NSE_INDICES_BHAVCOPY';
  days: Record<string, AgentSectorIndexDay>;
}

export interface AgentSectorBenchmarkStoreOptions {
  cachePath?: string;
  fetchArchiveText?: (date: string) => Promise<string>;
  now?: () => Date;
  maxFetchDatesPerRequest?: number;
}

const DEFAULT_CACHE_PATH = path.join(process.cwd(), 'data', 'research', 'agent_sector_index_benchmark_cache.json');
const MAX_CACHED_DAYS = 500;
const MAX_INDEX_ARCHIVE_BYTES = 5 * 1024 * 1024;
const MAX_FETCH_DATES_PER_REQUEST = 4;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

function validIsoDate(value: unknown): boolean {
  if (typeof value !== 'string' || !ISO_DATE.test(value)) return false;
  const date = new Date(value + 'T00:00:00.000Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function validIsoUtc(value: unknown): value is string {
  return typeof value === 'string' && ISO_UTC.test(value) && Number.isFinite(Date.parse(value));
}

function normalizeIndexName(value: string): string {
  const normalized = value.trim().replace(/\s+/g, ' ').replace(/&/g, 'AND').toLocaleUpperCase('en-IN');
  if (normalized === 'NIFTY OIL AND GAS') return 'NIFTY OIL AND GAS INDEX';
  if (normalized === 'NIFTY FIN SERVICE') return 'NIFTY FINANCIAL SERVICES';
  return normalized;
}

function parseIndexDate(value: string): string {
  const raw = value.trim();
  if (validIsoDate(raw)) return raw;
  const numeric = raw.match(/^(\d{1,2})-(\d{1,2})-(\d{4})$/);
  if (numeric) {
    const day = Number(numeric[1]);
    const month = Number(numeric[2]);
    const year = Number(numeric[3]);
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day) {
      return date.toISOString().slice(0, 10);
    }
    return '';
  }
  const named = raw.match(/^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/);
  if (named) {
    const month = ({ jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 } as Record<string, number>)[named[2].toLowerCase()];
    if (!month) return '';
    const day = Number(named[1]);
    const year = Number(named[3]);
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day) {
      return date.toISOString().slice(0, 10);
    }
  }
  return '';
}

function isValidDay(value: unknown): value is AgentSectorIndexDay {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const day = value as Partial<AgentSectorIndexDay>;
  return validIsoUtc(day.fetchedAtUtc) &&
    Array.isArray(day.bars) &&
    day.bars.every((bar) => Boolean(bar) && typeof bar.indexName === 'string' &&
      bar.indexName.trim().length > 0 && typeof bar.close === 'number' &&
      Number.isFinite(bar.close) && bar.close > 0);
}

function isValidCache(value: unknown): value is AgentSectorIndexCache {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const cache = value as Partial<AgentSectorIndexCache>;
  if (cache.schemaVersion !== 1 || cache.source !== 'NSE_INDICES_BHAVCOPY' ||
      !cache.days || typeof cache.days !== 'object' || Array.isArray(cache.days)) return false;
  const entries = Object.entries(cache.days);
  return entries.length <= MAX_CACHED_DAYS &&
    entries.every(([date, day]) => validIsoDate(date) && isValidDay(day));
}

/** Parses the NSE all-indices daily CSV. Wrong-date/HTML/invalid files fail closed. */
export function parseNseIndicesBhavcopyCsv(csv: string, requestedDate: string): AgentSectorIndexBar[] {
  if (!validIsoDate(requestedDate) || typeof csv !== 'string' || !csv.trim() || csv.length > MAX_INDEX_ARCHIVE_BYTES || /^\s*</.test(csv)) {
    throw new Error('Invalid NSE index archive payload');
  }
  const records = parseCsvRecords(csv);
  if (records.length === 0) throw new Error('NSE index archive contains no rows');

  const first = records[0]!;
  const keys = Object.keys(first);
  const findHeader = (candidates: string[]): string | null => {
    const wanted = new Set(candidates.map((key) => key.toLocaleLowerCase('en-IN')));
    return keys.find((key) => wanted.has(key.trim().toLocaleLowerCase('en-IN'))) ?? null;
  };
  const nameKey = findHeader(['Index Name', 'IndexName']);
  const dateKey = findHeader(['Index Date', 'Date']);
  const closeKey = findHeader(['Closing', 'Close', 'Close Index Value', 'Closing Index Value']);
  if (!nameKey || !dateKey || !closeKey) {
    throw new Error('NSE index archive header is unsupported');
  }

  const bars: AgentSectorIndexBar[] = [];
  for (const row of records) {
    const rawName = String(row[nameKey] ?? '').trim();
    if (!rawName) continue;
    const rowDate = parseIndexDate(String(row[dateKey] ?? ''));
    if (!rowDate || rowDate !== requestedDate) {
      throw new Error('NSE index archive date mismatch or invalid date');
    }
    const closeRaw = String(row[closeKey] ?? '').replace(/,/g, '');
    const close = toNum(closeRaw);
    if (close === null || close <= 0) continue;
    bars.push({ indexName: normalizeIndexName(rawName), close });
  }
  if (bars.length === 0) throw new Error('NSE index archive contains no valid close values');
  return bars;
}

function readCache(cachePath: string): AgentSectorIndexCache {
  return readJsonSafe<AgentSectorIndexCache>(cachePath, {
    schemaVersion: 1,
    source: 'NSE_INDICES_BHAVCOPY',
    days: {},
  }, { validate: isValidCache });
}

function defaultFetchArchiveText(): (date: string) => Promise<string> {
  const cookieDir = path.join(os.tmpdir(), 'aimi-nse-index-client');
  const downloadDir = path.join(os.tmpdir(), 'aimi-sector-index-archives');
  let client: NSEClient | null = null;
  fs.mkdirSync(downloadDir, { recursive: true });
  const getClient = () => {
    if (!client) client = new NSEClient(cookieDir, { server: true, timeout: 7000 });
    return client;
  };
  return async (date: string): Promise<string> => {
    if (!validIsoDate(date)) throw new Error('Invalid NSE index archive date');
    const [year, month, day] = date.split('-').map(Number);
    // Local midday keeps the requested calendar date stable when the library formats with local Date getters.
    const dateValue = new Date(year, month - 1, day, 12, 0, 0);
    const filePath = await getClient().indicesBhavcopy(dateValue, downloadDir);
    try {
      const stat = fs.statSync(filePath);
      if (stat.size > MAX_INDEX_ARCHIVE_BYTES) throw new Error('NSE index archive exceeds size limit');
      return fs.readFileSync(filePath, 'utf8');
    } finally {
      try { fs.rmSync(filePath, { force: true }); } catch { /* best-effort temp cleanup */ }
    }
  };
}

export function createAgentSectorBenchmarkStore(options: AgentSectorBenchmarkStoreOptions = {}) {
  const cachePath = options.cachePath ?? DEFAULT_CACHE_PATH;
  const fetchArchiveText = options.fetchArchiveText ?? defaultFetchArchiveText();
  const now = options.now ?? (() => new Date());
  const maxFetchDates = Math.max(0, Math.min(12,
    Number.isInteger(options.maxFetchDatesPerRequest) ? Number(options.maxFetchDatesPerRequest) : MAX_FETCH_DATES_PER_REQUEST));
  const inFlightByDate = new Map<string, Promise<boolean>>();
  let archiveFetchTail: Promise<void> = Promise.resolve();

  async function fetchArchiveSerialized(date: string): Promise<string> {
    let release: () => void = () => undefined;
    const previous = archiveFetchTail;
    archiveFetchTail = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    try {
      return await fetchArchiveText(date);
    } finally {
      release();
    }
  }

  async function ensureDate(date: string): Promise<boolean> {
    if (!validIsoDate(date)) return false;
    const cached = await withFileLock(cachePath, () => readCache(cachePath).days[date] !== undefined);
    if (cached) return true;
    const existingFlight = inFlightByDate.get(date);
    if (existingFlight) return existingFlight;
    const flight = (async () => {
      try {
        const text = await fetchArchiveSerialized(date);
        const bars = parseNseIndicesBhavcopyCsv(text, date);
        const day: AgentSectorIndexDay = { fetchedAtUtc: now().toISOString(), bars };
        if (!validIsoUtc(day.fetchedAtUtc)) throw new Error('Invalid fetch timestamp');
        await withFileLock(cachePath, () => {
          const cache = readCache(cachePath);
          cache.days[date] = day;
          const dates = Object.keys(cache.days).sort();
          for (const staleDate of dates.slice(0, Math.max(0, dates.length - MAX_CACHED_DAYS))) {
            delete cache.days[staleDate];
          }
          atomicWriteJsonSync(cachePath, cache, {
            pretty: true,
            preserveBackup: true,
            validate: isValidCache,
          });
        });
        return true;
      } catch {
        return false;
      } finally {
        inFlightByDate.delete(date);
      }
    })();
    inFlightByDate.set(date, flight);
    return flight;
  }

  return {
    async getSeries(
      mapping: AgentSectorBenchmarkMapping,
      dates: ReadonlyArray<string>,
      requestOptions?: { maxFetchDates?: number }
    ): Promise<AgentBenchmarkSeries> {
      const uniqueDates = [...new Set(dates.filter(validIsoDate))].sort();
      const fetchLimit = Number.isInteger(requestOptions?.maxFetchDates)
        ? Math.max(0, Math.min(maxFetchDates, Number(requestOptions?.maxFetchDates)))
        : maxFetchDates;
      const missing = await withFileLock(cachePath, () => {
        const cache = readCache(cachePath);
        return uniqueDates.filter((date) => !cache.days[date]);
      });
      for (const date of missing.slice(0, fetchLimit)) {
        await ensureDate(date);
      }
      const cache = await withFileLock(cachePath, () => readCache(cachePath));
      const bars = uniqueDates.flatMap((date) =>
        (cache.days[date]?.bars ?? [])
          .filter((bar) => bar.indexName === normalizeIndexName(mapping.indexName))
          .map((bar) => ({ date, close: bar.close }))
      );
      const fetchedAtValues = uniqueDates
        .map((date) => cache.days[date]?.fetchedAtUtc ?? '')
        .filter(validIsoUtc)
        .sort();
      const fetchedAtUtc = fetchedAtValues[fetchedAtValues.length - 1] ?? '';
      const asOfDate = uniqueDates[uniqueDates.length - 1] ?? '';
      return {
        benchmarkKind: 'SECTOR_MOVE',
        benchmarkName: mapping.indexName,
        symbol: mapping.indexSymbol,
        source: 'NSE_INDICES_BHAVCOPY',
        fetchedAtUtc,
        asOfDate,
        bars,
        mappingVerified: mapping.mappingVerified,
        mappingVersion: mapping.mappingVersion,
        mappingSourceUrl: mapping.mappingSourceUrl,
        classificationSnapshotVerified: mapping.classificationSnapshotVerified,
        classificationSource: mapping.classificationSource,
        classificationAsOfDate: mapping.classificationAsOfDate,
        classificationSourceUpdatedAtUtc: mapping.classificationSourceUpdatedAtUtc,
      };
    },
  };
}

export const agentSectorBenchmarkStore = createAgentSectorBenchmarkStore();
