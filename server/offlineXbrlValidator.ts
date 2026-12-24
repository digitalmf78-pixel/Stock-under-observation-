import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { nsePipeline } from './nsePipeline.ts';

export interface OfflineXbrlRow {
  symbol: string;
  quarterEndDate: string;
  consolidated?: boolean;
  source: string;
  sourceUrl: string;
  publishedAt: string;
  financingFormat?: boolean;
  salesCr: number | null;
  operatingProfitCr: number | null;
  opmPct: number | null;
  netProfitCr: number | null;
  eps: number | null;
  debtToEquity?: number | null;
}

export interface OfflineXbrlImportFile {
  schemaVersion: string | number;
  asOfDate: string;
  sha256?: string;
  rows: OfflineXbrlRow[];
}

export function isSafeExternalXbrlUrl(urlStr: string): boolean {
  try {
    const u = new URL(urlStr);
    if (u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase();
    const trustedDomains = ['nseindia.com', 'nsearchives.nseindia.com', 'bseindia.com', 'screener.in'];
    return trustedDomains.some((d) => host === d || host.endsWith('.' + d));
  } catch {
    return false;
  }
}

export function validateOfflineXbrlImport(filePath: string = path.join(process.cwd(), 'data', 'staging', 'offline_xbrl_import.json')) {
  const emptyResponse = {
    status: 'MISSING_OR_INVALID',
    schemaVersion: null as string | number | null,
    sha256Valid: false,
    totalRows: 0,
    acceptedOfficial: 0,
    rejectedPit: 0,
    rejectedMissingFields: 0,
    rejectedUnsafeSource: 0,
    duplicateCount: 0,
    screenerOverrideDelta: {} as any,
    sampleAccepted: [] as any[],
    sampleRejected: [] as any[],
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

  const asOfDate = typeof parsed.asOfDate === 'string' ? parsed.asOfDate.trim() : '2026-12-22';
  const latestValidatedEodDate = nsePipeline.getRadarLogbookContext().latestDate || '2026-12-22';

  const rows: OfflineXbrlRow[] = parsed.rows;
  const totalRows = rows.length;

  let rejectedPit = 0;
  let rejectedMissingFields = 0;
  let rejectedUnsafeSource = 0;

  const sampleAccepted: any[] = [];
  const sampleRejected: any[] = [];

  const validRowsMap = new Map<string, OfflineXbrlRow & { publishedAt: string }>();
  let duplicateCount = 0;

  for (const row of rows) {
    const symbol = typeof row.symbol === 'string' ? row.symbol.trim().toUpperCase() : '';
    const quarterEndDate = typeof row.quarterEndDate === 'string' ? row.quarterEndDate.trim() : '';
    const consolidated = Boolean(row.consolidated);
    const source = typeof row.source === 'string' ? row.source.trim() : '';
    const sourceUrl = typeof row.sourceUrl === 'string' ? row.sourceUrl.trim() : '';
    const publishedAt = typeof row.publishedAt === 'string' ? row.publishedAt.trim() : '';

    if (source !== 'NSE_XBRL_OFFICIAL' && source !== 'BSE_OFFICIAL_FILING') {
      rejectedUnsafeSource++;
      if (sampleRejected.length < 5) {
        sampleRejected.push({ row, reason: 'REJECTED_UNSAFE_SOURCE: Invalid source allowlist' });
      }
      continue;
    }
    if (!isSafeExternalXbrlUrl(sourceUrl)) {
      rejectedUnsafeSource++;
      if (sampleRejected.length < 5) {
        sampleRejected.push({ row, reason: 'REJECTED_UNSAFE_SOURCE: Unsafe or invalid sourceUrl' });
      }
      continue;
    }

    const metrics = [row.salesCr, row.operatingProfitCr, row.opmPct, row.netProfitCr, row.eps];
    const hasNullOrMissing = metrics.some((m) => m === null || m === undefined || typeof m !== 'number' || Number.isNaN(m));
    if (hasNullOrMissing) {
      rejectedMissingFields++;
      if (sampleRejected.length < 5) {
        sampleRejected.push({ row, reason: 'INSUFFICIENT_FIELDS: Missing or null quarterly metrics' });
      }
      continue;
    }

    if (!publishedAt || !asOfDate || publishedAt > asOfDate || asOfDate > latestValidatedEodDate) {
      rejectedPit++;
      if (sampleRejected.length < 5) {
        sampleRejected.push({ row, reason: 'PIT_REJECTED: publishedAt / asOfDate violates point-in-time guard' });
      }
      continue;
    }

    const dedupKey = `${symbol}_${quarterEndDate}_${consolidated}`;
    if (validRowsMap.has(dedupKey)) {
      duplicateCount++;
      const existing = validRowsMap.get(dedupKey)!;
      if (publishedAt > existing.publishedAt) {
        validRowsMap.set(dedupKey, {
          ...row,
          symbol,
          quarterEndDate,
          consolidated,
          source,
          sourceUrl,
          publishedAt,
          salesCr: row.salesCr!,
          operatingProfitCr: row.operatingProfitCr!,
          opmPct: row.opmPct!,
          netProfitCr: row.netProfitCr!,
          eps: row.eps!,
        });
      }
    } else {
      validRowsMap.set(dedupKey, {
        ...row,
        symbol,
        quarterEndDate,
        consolidated,
        source,
        sourceUrl,
        publishedAt,
        salesCr: row.salesCr!,
        operatingProfitCr: row.operatingProfitCr!,
        opmPct: row.opmPct!,
        netProfitCr: row.netProfitCr!,
        eps: row.eps!,
      });
    }
  }

  const acceptedRows = Array.from(validRowsMap.values());
  const acceptedOfficial = acceptedRows.length;

  for (const acc of acceptedRows) {
    if (sampleAccepted.length < 5) {
      sampleAccepted.push(acc);
    }
  }

  const screenerRows = nsePipeline.getAllScreenerRows();
  const screenerMap = new Map(screenerRows.map((s: any) => [String(s.symbol || '').toUpperCase(), s]));

  let matchedSymbolsCount = 0;
  let totalMetricDeltas = 0;
  const sampleDeltas: any[] = [];

  for (const acc of acceptedRows) {
    const screenerItem = screenerMap.get(acc.symbol) as any;
    if (screenerItem) {
      matchedSymbolsCount++;
      const currentSales = typeof screenerItem.salesCr === 'number' ? screenerItem.salesCr : null;
      const currentNetProfit = typeof screenerItem.netProfitCr === 'number' ? screenerItem.netProfitCr : null;
      const currentEps = typeof screenerItem.eps === 'number' ? screenerItem.eps : null;

      const deltaSales = currentSales !== null && acc.salesCr !== null ? acc.salesCr - currentSales : null;
      const deltaNet = currentNetProfit !== null && acc.netProfitCr !== null ? acc.netProfitCr - currentNetProfit : null;
      const deltaEps = currentEps !== null && acc.eps !== null ? acc.eps - currentEps : null;

      if (deltaSales !== null || deltaNet !== null || deltaEps !== null) {
        totalMetricDeltas++;
      }

      if (sampleDeltas.length < 5) {
        sampleDeltas.push({
          symbol: acc.symbol,
          quarterEndDate: acc.quarterEndDate,
          metricsDelta: {
            salesCr: { staging: acc.salesCr, current: currentSales, diff: deltaSales },
            netProfitCr: { staging: acc.netProfitCr, current: currentNetProfit, diff: deltaNet },
            eps: { staging: acc.eps, current: currentEps, diff: deltaEps },
          },
        });
      }
    }
  }

  const screenerOverrideDelta = {
    totalScreenerRows: screenerRows.length,
    matchedSymbols: matchedSymbolsCount,
    totalMetricDeltas,
    sampleDeltas,
  };

  return {
    status: 'VALID',
    schemaVersion,
    sha256Valid: true,
    totalRows,
    acceptedOfficial,
    rejectedPit,
    rejectedMissingFields,
    rejectedUnsafeSource,
    duplicateCount,
    screenerOverrideDelta,
    sampleAccepted,
    sampleRejected,
  };
}
