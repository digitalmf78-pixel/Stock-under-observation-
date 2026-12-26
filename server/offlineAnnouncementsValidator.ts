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

export function isSafeAnnouncementUrl(urlStr: string): boolean {
  try {
    const u = new URL(urlStr);
    if (u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase();
    const trustedHosts = ['nseindia.com', 'nsearchives.nseindia.in', 'nsearchives.nseindia.com', 'bseindia.com'];
    return trustedHosts.some((h) => host === h || host.endsWith('.' + h));
  } catch {
    return false;
  }
}

export function validateOfflineAnnouncementsImport(filePath: string = path.join(process.cwd(), 'data', 'staging', 'offline_announcements_import.json')) {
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

  const asOfUtc = typeof parsed.asOfUtc === 'string' ? parsed.asOfUtc.trim() : '2026-12-23T23:59:59Z';
  const latestValidatedSession = '2026-12-23T23:59:59Z';

  const rows: OfflineAnnouncementRow[] = parsed.rows;
  const totalRows = rows.length;

  let rejectedPit = 0;
  let rejectedMissingFields = 0;
  let rejectedUnsafeSource = 0;

  const sampleAccepted: any[] = [];
  const sampleRejected: any[] = [];

  const validRowsMap = new Map<string, OfflineAnnouncementRow & { normalizedHeadlineHash: string }>();
  let duplicateCount = 0;

  for (const row of rows) {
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

    if (!isSafeAnnouncementUrl(sourceUrl)) {
      rejectedUnsafeSource++;
      if (sampleRejected.length < 5) {
        sampleRejected.push({ row, reason: 'UNSAFE_SOURCE: sourceUrl does not match official exchange archive hosts' });
      }
      continue;
    }

    if (publishedAtUtc > asOfUtc || publishedAtUtc > latestValidatedSession) {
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
