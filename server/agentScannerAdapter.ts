import { nsePipeline } from './nsePipeline.ts';
import type { ScreenerRow } from '../src/types/trading.ts';

export type AgentScannerRow = Readonly<{
  symbol: string;
  companyName: string;
  sector: string;
  series: string;
  asOfSessionDate: string;
  closePrice: number | null;
  changePct: number | null;
  volume: number | null;
  turnoverCr: number | null;
  avgTurnover20DCr: number | null;
  deliveryPct: number | null;
  avgDelivery5D: number | null;
  rvol: number | null;
  ema21: number | null;
  ema44: number | null;
  rsi14: number | null;
  atrPct: number | null;
  swingTier: string;
  deliveryCategory: string;
  liquidityPass: boolean;
  latestSignalSetup: string | null;
  latestV8Score: number | null;
  sourceUpdatedAtUtc: string | null;
}>;

export type AgentScannerSnapshot =
  | Readonly<{
      schemaVersion: 1;
      status: 'READY';
      source: 'EXISTING_NSE_SCANNER';
      readOnly: true;
      latestSessionDate: string;
      capturedAtUtc: string;
      freshnessStatus: 'NOT_EVALUATED';
      rowCount: number;
      rows: ReadonlyArray<AgentScannerRow>;
    }>
  | Readonly<{
      schemaVersion: 1;
      status: 'UNAVAILABLE';
      source: 'EXISTING_NSE_SCANNER';
      readOnly: true;
      latestSessionDate: null;
      capturedAtUtc: string;
      freshnessStatus: 'NOT_EVALUATED';
      rowCount: 0;
      rows: ReadonlyArray<AgentScannerRow>;
      unavailableReason: 'SCANNER_NOT_LOADED' | 'NO_VALIDATED_SESSION' | 'NO_SCANNER_ROWS' | 'SCANNER_LOAD_FAILED';
    }>;

export interface AgentScannerSource {
  getLoadedScreenerSnapshot(): { latestSessionDate: string; rows: ReadonlyArray<ScreenerRow> } | null;
}

function validIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function toAgentRow(row: ScreenerRow): AgentScannerRow {
  return Object.freeze({
    symbol: row.symbol,
    companyName: row.companyName || row.symbol,
    sector: row.providerSector || 'UNAVAILABLE',
    series: row.series,
    asOfSessionDate: row.latestDate,
    closePrice: Number.isFinite(row.closePrice) && row.closePrice > 0 ? row.closePrice : null,
    changePct: Number.isFinite(row.changePct) ? row.changePct : null,
    volume: Number.isFinite(row.volume) && row.volume !== null && row.volume >= 0 ? row.volume : null,
    turnoverCr: Number.isFinite(row.turnoverCr) && row.turnoverCr !== null && row.turnoverCr >= 0 ? row.turnoverCr : null,
    avgTurnover20DCr: Number.isFinite(row.avgTurnover20DCr) && row.avgTurnover20DCr !== null && row.avgTurnover20DCr >= 0 ? row.avgTurnover20DCr : null,
    deliveryPct: Number.isFinite(row.delivPer) && row.delivPer !== null && row.delivPer >= 0 && row.delivPer <= 100 ? row.delivPer : null,
    avgDelivery5D: Number.isFinite(row.avgDeliv5D) && row.avgDeliv5D !== null && row.avgDeliv5D >= 0 && row.avgDeliv5D <= 100 ? row.avgDeliv5D : null,
    rvol: Number.isFinite(row.rvol) && row.rvol !== null && row.rvol >= 0 ? row.rvol : null,
    ema21: Number.isFinite(row.ema21) && row.ema21 !== null && row.ema21 > 0 ? row.ema21 : null,
    ema44: Number.isFinite(row.ema44) && row.ema44 !== null && row.ema44 > 0 ? row.ema44 : null,
    rsi14: Number.isFinite(row.rsi14) && row.rsi14 !== null && row.rsi14 >= 0 && row.rsi14 <= 100 ? row.rsi14 : null,
    atrPct: Number.isFinite(row.atrPct) && row.atrPct !== null && row.atrPct >= 0 ? row.atrPct : null,
    swingTier: row.swingTier,
    deliveryCategory: row.deliveryCategory,
    liquidityPass: row.liquidityPass === true,
    latestSignalSetup: row.latestSignalSetup || null,
    latestV8Score: Number.isFinite(row.latestV8Score) ? row.latestV8Score : null,
    sourceUpdatedAtUtc: row.lastUpdatedUtc || null,
  });
}

/**
 * Creates a point-in-time, defensive, read-only view of the existing Scanner.
 * It deliberately does not calculate eligibility, rank stocks, or write to Scanner state.
 */
export function createAgentScannerAdapter(
  source: AgentScannerSource = nsePipeline,
  now: () => Date = () => new Date()
): { readSnapshot(): Promise<AgentScannerSnapshot> } {
  return {
    async readSnapshot(): Promise<AgentScannerSnapshot> {
      const capturedAtUtc = now().toISOString();
      try {
        const loadedSnapshot = source.getLoadedScreenerSnapshot();
        if (!loadedSnapshot) {
          return Object.freeze({
            schemaVersion: 1,
            status: 'UNAVAILABLE',
            source: 'EXISTING_NSE_SCANNER',
            readOnly: true,
            latestSessionDate: null,
            capturedAtUtc,
            freshnessStatus: 'NOT_EVALUATED',
            rowCount: 0,
            rows: Object.freeze([]),
            unavailableReason: 'SCANNER_NOT_LOADED',
          });
        }
        const latestSessionDate = loadedSnapshot.latestSessionDate;
        if (!validIsoDate(latestSessionDate)) {
          return Object.freeze({
            schemaVersion: 1,
            status: 'UNAVAILABLE',
            source: 'EXISTING_NSE_SCANNER',
            readOnly: true,
            latestSessionDate: null,
            capturedAtUtc,
            freshnessStatus: 'NOT_EVALUATED',
            rowCount: 0,
            rows: Object.freeze([]),
            unavailableReason: 'NO_VALIDATED_SESSION',
          });
        }

        const rows = loadedSnapshot.rows
          .filter((row) => row.latestDate === latestSessionDate && row.symbol.trim().length > 0)
          .map(toAgentRow);
        if (rows.length === 0) {
          return Object.freeze({
            schemaVersion: 1,
            status: 'UNAVAILABLE',
            source: 'EXISTING_NSE_SCANNER',
            readOnly: true,
            latestSessionDate: null,
            capturedAtUtc,
            freshnessStatus: 'NOT_EVALUATED',
            rowCount: 0,
            rows: Object.freeze([]),
            unavailableReason: 'NO_SCANNER_ROWS',
          });
        }

        return Object.freeze({
          schemaVersion: 1,
          status: 'READY',
          source: 'EXISTING_NSE_SCANNER',
          readOnly: true,
          latestSessionDate,
          capturedAtUtc,
          freshnessStatus: 'NOT_EVALUATED',
          rowCount: rows.length,
          rows: Object.freeze(rows),
        });
      } catch {
        return Object.freeze({
          schemaVersion: 1,
          status: 'UNAVAILABLE',
          source: 'EXISTING_NSE_SCANNER',
          readOnly: true,
          latestSessionDate: null,
          capturedAtUtc,
          freshnessStatus: 'NOT_EVALUATED',
          rowCount: 0,
          rows: Object.freeze([]),
          unavailableReason: 'SCANNER_LOAD_FAILED',
        });
      }
    },
  };
}

export const agentScannerAdapter = createAgentScannerAdapter();
