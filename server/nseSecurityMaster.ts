import { parseCsvRecords } from './csvParser.ts';

export const NSE_SECURITY_MASTER_SOURCES = {
  equity: 'https://nsearchives.nseindia.com/content/equities/EQUITY_L.csv',
  etf: 'https://nsearchives.nseindia.com/content/equities/eq_etfseclist.csv',
  reit: 'https://nsearchives.nseindia.com/content/equities/REITS_L.csv',
  invit: 'https://nsearchives.nseindia.com/content/equities/INVITS_L.csv',
} as const;

export interface NseSecurityMasterRecord {
  symbol: string;
  companyName: string;
  series: string;
  isin: string;
  instrumentType: 'EQUITY' | 'ETF' | 'REIT' | 'INVIT';
}

export interface NseSecurityMasterSnapshot {
  schemaVersion: 1;
  fetchedAtUtc: string;
  sources: typeof NSE_SECURITY_MASTER_SOURCES;
  counts: { equity: number; etf: number; reit: number; invit: number };
  records: NseSecurityMasterRecord[];
}

function field(row: Record<string, string>, aliases: string[]): string {
  const normalized = new Map(
    Object.entries(row).map(([key, value]) => [
      key.toUpperCase().replace(/[^A-Z0-9]/g, ''),
      value,
    ])
  );
  for (const alias of aliases) {
    const value = normalized.get(alias.toUpperCase().replace(/[^A-Z0-9]/g, ''));
    if (value && value.trim()) return value.trim();
  }
  return '';
}

function parseSymbolList(csv: string, instrumentType: 'ETF' | 'REIT' | 'INVIT'): NseSecurityMasterRecord[] {
  const rows = parseCsvRecords(csv);
  if (rows.length === 0) throw new Error('NSE ' + instrumentType + ' master has no data rows.');
  const records: NseSecurityMasterRecord[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const symbol = field(row, ['SYMBOL', 'TCKRSYMB', 'TRADINGSYMBOL']).toUpperCase();
    // NSE unit lists may include trailing control/footnote rows without a tradable symbol.
    // Ignore those rows, but still require at least one actual symbol below.
    if (!symbol) continue;
    // NSE's REIT/InvIT CSVs append explanatory NOTE rows under the SYMBOL column.
    // Ignore only those known footnotes; reject every other malformed non-empty symbol.
    if (!/^[A-Z0-9&._-]+$/.test(symbol)) {
      if (/^NOTE\\s*:/i.test(symbol)) continue;
      throw new Error('NSE ' + instrumentType + ' master contains malformed symbol: ' + symbol);
    }
    if (seen.has(symbol)) throw new Error('NSE ' + instrumentType + ' master contains duplicate symbol: ' + symbol);
    seen.add(symbol);
    records.push({
      symbol,
      companyName: field(row, ['NAMEOFCOMPANY', 'NAME', 'COMPANYNAME', 'NAMEOFETF']),
      series: '',
      isin: field(row, ['ISINNUMBER', 'ISIN']),
      instrumentType,
    });
  }
  if (records.length === 0) {
    throw new Error('NSE ' + instrumentType + ' master contains no recognizable symbol rows.');
  }
  return records;
}

export function buildNseSecurityMasterSnapshot(
  csv: { equity: string; etf: string; reit: string; invit: string },
  fetchedAtUtc: string
): NseSecurityMasterSnapshot {
  if (!Number.isFinite(Date.parse(fetchedAtUtc))) throw new Error('Invalid NSE master fetch timestamp.');
  const equityRows = parseCsvRecords(csv.equity);
  if (equityRows.length === 0) throw new Error('NSE mainboard equity master has no data rows.');
  const equityRecords: NseSecurityMasterRecord[] = [];
  const seenEquity = new Map<string, string>();
  for (const row of equityRows) {
    const symbol = field(row, ['SYMBOL', 'TCKRSYMB', 'TRADINGSYMBOL']).toUpperCase();
    const series = field(row, ['SERIES', 'SCTYSRS']).toUpperCase();
    if (!symbol || !series) throw new Error('NSE mainboard equity master contains a row without symbol or series.');
    const isin = field(row, ['ISINNUMBER', 'ISIN']);
    const previous = seenEquity.get(symbol);
    if (previous !== undefined) {
      if (previous !== series) throw new Error('NSE mainboard equity master has conflicting series for ' + symbol);
      throw new Error('NSE mainboard equity master has duplicate symbol: ' + symbol);
    }
    seenEquity.set(symbol, series);
    equityRecords.push({
      symbol,
      companyName: field(row, ['NAMEOFCOMPANY', 'COMPANYNAME', 'NAME']),
      series,
      isin,
      instrumentType: 'EQUITY',
    });
  }
  const etfRecords = parseSymbolList(csv.etf, 'ETF');
  const reitRecords = parseSymbolList(csv.reit, 'REIT');
  const invitRecords = parseSymbolList(csv.invit, 'INVIT');
  const records = [...equityRecords, ...etfRecords, ...reitRecords, ...invitRecords]
    .sort((a, b) => a.symbol.localeCompare(b.symbol) || a.instrumentType.localeCompare(b.instrumentType));
  return {
    schemaVersion: 1,
    fetchedAtUtc,
    sources: NSE_SECURITY_MASTER_SOURCES,
    counts: {
      equity: equityRecords.length,
      etf: etfRecords.length,
      reit: reitRecords.length,
      invit: invitRecords.length,
    },
    records,
  };
}

export function validateNseSecurityMasterSnapshot(
  snapshot: NseSecurityMasterSnapshot,
  nowUtc = new Date().toISOString(),
  maxAgeDays = 7
): { valid: boolean; reason: string } {
  if (snapshot.schemaVersion !== 1 || !Array.isArray(snapshot.records)) {
    return { valid: false, reason: 'INVALID_SCHEMA' };
  }
  if (
    !snapshot.sources ||
    Object.entries(NSE_SECURITY_MASTER_SOURCES).some(([key, url]) =>
      snapshot.sources[key as keyof typeof NSE_SECURITY_MASTER_SOURCES] !== url
    )
  ) {
    return { valid: false, reason: 'INVALID_SOURCE_PROVENANCE' };
  }
  const fetchedAt = Date.parse(snapshot.fetchedAtUtc);
  const now = Date.parse(nowUtc);
  if (!Number.isFinite(fetchedAt) || !Number.isFinite(now) || fetchedAt > now + 5 * 60 * 1000) {
    return { valid: false, reason: 'INVALID_FETCH_TIMESTAMP' };
  }
  const ageMs = now - fetchedAt;
  if (ageMs > maxAgeDays * 24 * 60 * 60 * 1000) {
    return { valid: false, reason: 'STALE_SECURITY_MASTER' };
  }
  if (
    !snapshot.counts ||
    !Number.isInteger(snapshot.counts.equity) ||
    !Number.isInteger(snapshot.counts.etf) ||
    !Number.isInteger(snapshot.counts.reit) ||
    !Number.isInteger(snapshot.counts.invit) ||
    snapshot.records.length !==
      snapshot.counts.equity + snapshot.counts.etf + snapshot.counts.reit + snapshot.counts.invit
  ) {
    return { valid: false, reason: 'INCOMPLETE_SECURITY_MASTER' };
  }

  // Validate persisted snapshots independently of the sync builder. This protects
  // the runtime loader from hand-edited, truncated, or otherwise corrupted JSON.
  const actualCounts = { equity: 0, etf: 0, reit: 0, invit: 0 };
  const seenByType = new Map<string, Set<string>>();
  for (const record of snapshot.records) {
    if (
      !record ||
      typeof record.symbol !== 'string' ||
      !/^[A-Z0-9&._-]+$/.test(record.symbol) ||
      typeof record.companyName !== 'string' ||
      typeof record.series !== 'string' ||
      typeof record.isin !== 'string' ||
      !['EQUITY', 'ETF', 'REIT', 'INVIT'].includes(record.instrumentType)
    ) {
      return { valid: false, reason: 'INVALID_SECURITY_MASTER_RECORD' };
    }
    if (record.instrumentType === 'EQUITY' && !record.series.trim()) {
      return { valid: false, reason: 'INVALID_SECURITY_MASTER_RECORD' };
    }
    const type = record.instrumentType.toLowerCase() as keyof typeof actualCounts;
    actualCounts[type]++;
    const seen = seenByType.get(record.instrumentType) ?? new Set<string>();
    if (seen.has(record.symbol)) {
      return { valid: false, reason: 'DUPLICATE_SECURITY_MASTER_RECORD' };
    }
    seen.add(record.symbol);
    seenByType.set(record.instrumentType, seen);
  }
  if (
    actualCounts.equity !== snapshot.counts.equity ||
    actualCounts.etf !== snapshot.counts.etf ||
    actualCounts.reit !== snapshot.counts.reit ||
    actualCounts.invit !== snapshot.counts.invit
  ) {
    return { valid: false, reason: 'SECURITY_MASTER_COUNT_MISMATCH' };
  }
  if (
    snapshot.counts.equity < 1000 ||
    snapshot.counts.etf < 1 ||
    snapshot.counts.reit < 1 ||
    snapshot.counts.invit < 1
  ) {
    return { valid: false, reason: 'INCOMPLETE_SECURITY_MASTER' };
  }
  return { valid: true, reason: 'OK' };
}
