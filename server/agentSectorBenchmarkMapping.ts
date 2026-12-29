export interface AgentSectorClassificationEvidence {
  source: 'EXISTING_NSE_SCANNER_PROVIDER_SECTOR';
  asOfSessionDate: string;
  baselineSessionDate: string;
  sourceUpdatedAtUtc: string;
  eventTimeUtc: string;
}

export interface AgentSectorBenchmarkMapping {
  providerSector: string;
  indexName: string;
  indexSymbol: string;
  mappingVersion: 'NSE_SECTOR_MAP_V1';
  mappingSourceUrl: 'https://www.niftyindices.com/reports/historical-data';
  mappingVerified: true;
  classificationSnapshotVerified: boolean;
  classificationSource: 'EXISTING_NSE_SCANNER_PROVIDER_SECTOR' | 'UNVERIFIED';
  classificationAsOfDate: string | null;
  classificationSourceUpdatedAtUtc: string | null;
}

const MAPPING_SOURCE_URL = 'https://www.niftyindices.com/reports/historical-data' as const;
const MAPPING_VERSION = 'NSE_SECTOR_MAP_V1' as const;

// Exact, reviewed labels only. Deliberately no substring/regex matching:
// broad labels such as "Industrials" or "Basic Materials" are not silently
// assigned to a narrower index proxy.
const EXACT_SECTOR_MAPPINGS: ReadonlyArray<readonly [string, string]> = [
  ['auto', 'NIFTY AUTO'],
  ['banks', 'NIFTY BANK'],
  ['capital goods', 'NIFTY CAPITAL GOODS'],
  ['chemicals', 'NIFTY CHEMICALS'],
  ['commercial & transport services', 'NIFTY COMMERCIAL & TRANSPORT SERVICES'],
  ['construction', 'NIFTY CONSTRUCTION'],
  ['consumer durables', 'NIFTY CONSUMER DURABLES'],
  ['financial services', 'NIFTY FINANCIAL SERVICES'],
  ['fast moving consumer goods', 'NIFTY FMCG'],
  ['fmcg', 'NIFTY FMCG'],
  ['hospitals', 'NIFTY HOSPITALS'],
  ['insurance', 'NIFTY INSURANCE'],
  ['information technology', 'NIFTY IT'],
  ['it services', 'NIFTY IT'],
  ['media & entertainment', 'NIFTY MEDIA'],
  ['media', 'NIFTY MEDIA'],
  ['metals & mining', 'NIFTY METAL'],
  ['nbfc', 'NIFTY NBFC'],
  ['financial services (nbfc)', 'NIFTY NBFC'],
  ['oil & gas', 'NIFTY OIL AND GAS INDEX'],
  ['pharmaceuticals', 'NIFTY PHARMA'],
  ['pharma', 'NIFTY PHARMA'],
  ['power', 'NIFTY POWER'],
  ['private sector bank', 'NIFTY PRIVATE BANK'],
  ['private banks', 'NIFTY PRIVATE BANK'],
  ['public sector bank', 'NIFTY PSU BANK'],
  ['psu banks', 'NIFTY PSU BANK'],
  ['real estate', 'NIFTY REALTY'],
  ['retail', 'NIFTY RETAIL'],
  ['telecommunications', 'NIFTY TELECOMMUNICATIONS'],
  ['energy', 'NIFTY ENERGY'],
];

function normalizeSectorLabel(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLocaleLowerCase('en-IN');
}

function validIsoDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00.000Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function resolveAgentSectorBenchmarkMapping(
  providerSector: string | null | undefined,
  classification?: AgentSectorClassificationEvidence
): AgentSectorBenchmarkMapping | null {
  if (typeof providerSector !== 'string' || !providerSector.trim()) return null;
  const normalized = normalizeSectorLabel(providerSector);
  const match = EXACT_SECTOR_MAPPINGS.find(([label]) => label === normalized);
  if (!match) return null;
  const classificationSnapshotVerified = Boolean(
    classification &&
    classification.source === 'EXISTING_NSE_SCANNER_PROVIDER_SECTOR' &&
    validIsoDate(classification.asOfSessionDate) &&
    validIsoDate(classification.baselineSessionDate) &&
    classification.asOfSessionDate === classification.baselineSessionDate &&
    Number.isFinite(Date.parse(classification.sourceUpdatedAtUtc)) &&
    Number.isFinite(Date.parse(classification.eventTimeUtc)) &&
    Date.parse(classification.sourceUpdatedAtUtc) <= Date.parse(classification.eventTimeUtc)
  );
  return {
    providerSector: providerSector.trim(),
    indexName: match[1],
    indexSymbol: match[1],
    mappingVersion: MAPPING_VERSION,
    mappingSourceUrl: MAPPING_SOURCE_URL,
    mappingVerified: true,
    classificationSnapshotVerified,
    classificationSource: classificationSnapshotVerified ? 'EXISTING_NSE_SCANNER_PROVIDER_SECTOR' : 'UNVERIFIED',
    classificationAsOfDate: classificationSnapshotVerified ? classification!.asOfSessionDate : null,
    classificationSourceUpdatedAtUtc: classificationSnapshotVerified ? classification!.sourceUpdatedAtUtc : null,
  };
}

export function listAgentSectorBenchmarkMappings(): AgentSectorBenchmarkMapping[] {
  return EXACT_SECTOR_MAPPINGS.map(([providerSector, indexName]) => ({
    providerSector,
    indexName,
    indexSymbol: indexName,
    mappingVersion: MAPPING_VERSION,
    mappingSourceUrl: MAPPING_SOURCE_URL,
    mappingVerified: true,
    classificationSnapshotVerified: false,
    classificationSource: 'UNVERIFIED',
    classificationAsOfDate: null,
    classificationSourceUpdatedAtUtc: null,
  }));
}
