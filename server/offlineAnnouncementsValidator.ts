import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export interface OfflineAnnouncementRow {
  filingId: string;
  exchange: 'NSE' | 'BSE';
  symbol: string;
  headline: string;
  category: string;
  publishedAtUtc: string;
  sourceUrl: string;
}

export function isSafeAnnouncementUrl(urlStr: string, exchange: 'NSE' | 'BSE'): boolean {
  try {
    const u = new URL(urlStr);
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return false;
    const host = u.hostname.toLowerCase();
    const isBseHost = host === 'bseindia.com' || host.endsWith('.bseindia.com');
    const isNseHost =
      host === 'nseindia.com' ||
      host.endsWith('.nseindia.com') ||
      host === 'nseindia.in' ||
      host.endsWith('.nseindia.in');
    return exchange === 'BSE' ? isBseHost : isNseHost;
  } catch {
    return false;
  }
}

export interface OfflineAnnouncementValidationOptions { nowMs?: number; }

function parseStrictUtcTimestamp(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const timestamp = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(timestamp)) return null;
  const parsed = Date.parse(timestamp);
  if (!Number.isFinite(parsed)) return null;
  if (new Date(parsed).toISOString().slice(0, 19) !== timestamp.slice(0, 19)) return null;
  return parsed;
}

export function validateOfflineAnnouncementsImport(
  filePath: string = path.join(process.cwd(), 'data', 'staging', 'offline_announcements_import.json'),
  options: OfflineAnnouncementValidationOptions = {}
) {
  const emptyResponse = {
    status: 'MISSING_OR_INVALID',
    schemaVersion: null as string | number | null,
    sha256Valid: false,
    totalRows: 0,
    acceptedFilings: 0,
    rejectedPit: 0,
    rejectedMissingFields: 0,
    rejectedUnsafeSource: 0,
    duplicateCount: 0,
    cacheDeltaSummary: {},
    sampleAccepted: [] as any[],
    sampleRejected: [] as any[],
    acceptedRows: [] as OfflineAnnouncementRow[],
    asOfUtc: null as string | null,
  };

  if (!fs.existsSync(filePath)) {
    return emptyResponse;
  }

  let rawContent: string;
  let parsed: any;
  try {
    rawContent = fs.readFileSync(filePath, 'utf8');
    parsed = JSON.parse(rawContent);
  } catch {
    return emptyResponse;
  }

  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.rows)) {
    return emptyResponse;
  }

  const schemaVersion = parsed.schemaVersion ?? null;
  if (!schemaVersion) {
    return { ...emptyResponse, schemaVersion };
  }

  let sha256Valid = false;
  const expectedSha = typeof parsed.sha256 === 'string' ? parsed.sha256.toLowerCase().trim() : '';
  const rowsForHash = JSON.stringify(parsed.rows);
  const computedSha = crypto.createHash('sha256').update(rowsForHash).digest('hex').toLowerCase();

  if (expectedSha) {
    sha256Valid = expectedSha === computedSha;
  } else {
    sha256Valid = false; // Fail closed: require valid non-empty sha256 matching payload
  }

  if (!sha256Valid) {
    return { ...emptyResponse, schemaVersion, sha256Valid: false };
  }

  const asOfUtc = typeof parsed.asOfUtc === 'string' ? parsed.asOfUtc.trim() : '';
  const asOfMs = parseStrictUtcTimestamp(asOfUtc);
  const nowMs = Number.isFinite(options.nowMs) ? Number(options.nowMs) : Date.now();
  const rows: OfflineAnnouncementRow[] = parsed.rows;
  const totalRows = rows.length;

  // Allow a same-day end-of-day snapshot marker, but never a future UTC date.
  // Each publication instant is independently bounded by the evaluation clock.
  const nowUtcDate = new Date(nowMs).toISOString().slice(0, 10);
  const asOfUtcDate = asOfMs === null ? null : new Date(asOfMs).toISOString().slice(0, 10);
  if (asOfMs === null || asOfUtcDate! > nowUtcDate) {
    return {
      ...emptyResponse,
      schemaVersion,
      sha256Valid: true,
      totalRows,
      rejectedPit: totalRows,
      sampleRejected: [{
        row: null,
        reason: asOfMs === null
          ? 'PIT_REJECTED: asOfUtc is missing or is not a strict UTC timestamp'
          : 'PIT_REJECTED: asOfUtc claims a future UTC calendar date',
      }],
    };
  }

  let rejectedPit = 0;
  let rejectedMissingFields = 0;
  let rejectedUnsafeSource = 0;

  const sampleAccepted: any[] = [];
  const sampleRejected: any[] = [];

  const validRowsMap = new Map<string, OfflineAnnouncementRow & { normalizedHeadlineHash: string }>();
  let duplicateCount = 0;

  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      rejectedMissingFields++;
      if (sampleRejected.length < 5) {
        sampleRejected.push({ row, reason: 'MISSING_REQUIRED_FIELDS: Announcement row must be an object' });
      }
      continue;
    }

    const filingId = typeof row.filingId === 'string' ? row.filingId.trim() : '';
    const exchange = typeof row.exchange === 'string' ? row.exchange.trim().toUpperCase() : '';
    const symbol = typeof row.symbol === 'string' ? row.symbol.trim().toUpperCase() : '';
    const headline = typeof row.headline === 'string' ? row.headline.trim() : '';
    const category = typeof row.category === 'string' ? row.category.trim() : '';
    const publishedAtUtc = typeof row.publishedAtUtc === 'string' ? row.publishedAtUtc.trim() : '';
    const sourceUrl = typeof row.sourceUrl === 'string' ? row.sourceUrl.trim() : '';

    if (!filingId || !exchange || !symbol || !headline || !category || !publishedAtUtc || !sourceUrl) {
      rejectedMissingFields++;
      if (sampleRejected.length < 5) {
        sampleRejected.push({ row, reason: 'MISSING_REQUIRED_FIELDS: One or more required announcement fields are blank or null' });
      }
      continue;
    }

    if (exchange !== 'NSE' && exchange !== 'BSE') {
      rejectedMissingFields++;
      if (sampleRejected.length < 5) {
        sampleRejected.push({ row, reason: 'MISSING_REQUIRED_FIELDS: Invalid exchange (must be NSE or BSE)' });
      }
      continue;
    }

    if (!isSafeAnnouncementUrl(sourceUrl, exchange as 'NSE' | 'BSE')) {
      rejectedUnsafeSource++;
      if (sampleRejected.length < 5) {
        sampleRejected.push({ row, reason: 'UNSAFE_SOURCE: sourceUrl does not match official exchange archive hosts' });
      }
      continue;
    }

    const publishedAtMs = parseStrictUtcTimestamp(publishedAtUtc);
    if (publishedAtMs === null || publishedAtMs > nowMs || publishedAtMs > asOfMs) {
      rejectedPit++;
      if (sampleRejected.length < 5) {
        sampleRejected.push({ row, reason: 'PIT_REJECTED: publishedAtUtc is future-dated relative to active session' });
      }
      continue;
    }

    const normalizedHeadlineHash = crypto.createHash('sha256').update(headline.toLowerCase()).digest('hex').slice(0, 16);
    const dedupKey = `${exchange}_${symbol}_${publishedAtUtc}_${normalizedHeadlineHash}`;

    if (validRowsMap.has(dedupKey)) {
      duplicateCount++;
    } else {
      validRowsMap.set(dedupKey, { ...row, exchange: exchange as 'NSE' | 'BSE', symbol, filingId, headline, category, publishedAtUtc, sourceUrl, normalizedHeadlineHash });
    }
  }

  const acceptedRows = Array.from(validRowsMap.values());
  const acceptedFilings = acceptedRows.length;

  for (const acc of acceptedRows) {
    if (sampleAccepted.length < 5) {
      sampleAccepted.push(acc);
    }
  }

  let cachedCount = 0;
  const cachePath = path.join(process.cwd(), 'data', 'research', 'market_announcements_cache.json');
  if (fs.existsSync(cachePath)) {
    try {
      const cacheParsed = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
      if (cacheParsed && Array.isArray(cacheParsed.items)) {
        cachedCount = cacheParsed.items.length;
      }
    } catch {
      // ignore
    }
  }

  const cacheDeltaSummary = {
    currentCacheItems: cachedCount,
    stagedAcceptedItems: acceptedFilings,
    netNewItemsPotential: Math.max(0, acceptedFilings),
    deltaStatus: 'READ_ONLY_STAGED_DIFF',
  };

  return {
    status: 'VALID',
    schemaVersion,
    sha256Valid: true,
    totalRows,
    acceptedFilings,
    rejectedPit,
    rejectedMissingFields,
    rejectedUnsafeSource,
    duplicateCount,
    cacheDeltaSummary,
    sampleAccepted,
    sampleRejected,
    // Full normalized accepted set is internal-only; the HTTP diagnostic route strips it.
    acceptedRows,
    asOfUtc,
  };
}
