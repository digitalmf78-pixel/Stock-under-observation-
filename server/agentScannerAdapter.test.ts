import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScannerAdapter, type AgentScannerSource } from './agentScannerAdapter.ts';
import type { ScreenerRow } from '../src/types/trading.ts';

function scannerRow(overrides: Partial<ScreenerRow> = {}): ScreenerRow {
  const base = {
    symbol: 'ABC',
    companyName: 'ABC Limited',
    providerSector: 'Industrials',
    series: 'EQ',
    latestDate: '2026-12-28',
    closePrice: 125,
    prevClose: 120,
    changePct: 4.16,
    volume: 100000,
    turnoverCr: 1.25,
    avgTurnover20DCr: 2.5,
    delivPer: 62,
    avgDeliv5D: 61,
    rvol: 1.8,
    ema21: 121,
    ema44: 118,
    rsi14: 58,
    atrPct: 2.1,
    swingTier: 'TIER_2_ACCUMULATION',
    deliveryCategory: 'A_ONLY',
    liquidityPass: true,
    latestSignalSetup: 'BREAKOUT_RETEST',
    latestV8Score: 72,
    lastUpdatedUtc: '2026-12-28T10:00:00.000Z',
  } as ScreenerRow;
  return { ...base, ...overrides };
}

function source(
  rows: ScreenerRow[],
  session = '2026-12-28',
  validatedSession: string | null = session
): AgentScannerSource {
  return {
    async ensureLoadedAsync() {},
    getLatestSessionRefIso: () => session,
    getLatestValidatedSessionDate: () => validatedSession,
    getAllScreenerRows: () => rows,
  };
}

test('adapter emits only current-session rows and preserves source classifications', async () => {
  const adapter = createAgentScannerAdapter(source([
    scannerRow(),
    scannerRow({ symbol: 'OLD', latestDate: '2026-12-27' }),
  ]), () => new Date('2026-12-28T11:00:00.000Z'));

  const snapshot = await adapter.readSnapshot();
  assert.equal(snapshot.status, 'READY');
  if (snapshot.status !== 'READY') return;
  assert.equal(snapshot.latestSessionDate, '2026-12-28');
  assert.equal(snapshot.rowCount, 1);
  assert.equal(snapshot.rows[0]?.symbol, 'ABC');
  assert.equal(snapshot.rows[0]?.swingTier, 'TIER_2_ACCUMULATION');
  assert.equal(snapshot.rows[0]?.deliveryCategory, 'A_ONLY');
  assert.equal(snapshot.readOnly, true);
  assert.equal(snapshot.freshnessStatus, 'NOT_EVALUATED');
});

test('adapter uses the latest validated EOD session instead of the current calendar reference date', async () => {
  const adapter = createAgentScannerAdapter(source([
    scannerRow(),
    scannerRow({ symbol: 'OLD', latestDate: '2026-12-27' }),
  ], '2026-12-29', '2026-12-28'));
  const snapshot = await adapter.readSnapshot();
  assert.equal(snapshot.status, 'READY');
  if (snapshot.status !== 'READY') return;
  assert.equal(snapshot.latestSessionDate, '2026-12-28');
  assert.deepEqual(snapshot.rows.map((row) => row.symbol), ['ABC']);
});

test('adapter defensively copies rows and normalizes invalid numeric evidence to null', async () => {
  const input = scannerRow({ closePrice: Number.NaN, delivPer: 140 });
  const adapter = createAgentScannerAdapter(source([input]));
  const snapshot = await adapter.readSnapshot();
  assert.equal(snapshot.status, 'READY');
  if (snapshot.status !== 'READY') return;
  assert.equal(snapshot.rows[0]?.closePrice, null);
  assert.equal(snapshot.rows[0]?.deliveryPct, null);
  input.closePrice = 999;
  assert.equal(snapshot.rows[0]?.closePrice, null);
  assert.equal(Object.isFrozen(snapshot), true);
  assert.equal(Object.isFrozen(snapshot.rows), true);
  assert.equal(Object.isFrozen(snapshot.rows[0]), true);
});

test('adapter fails closed when the Scanner has no validated session', async () => {
  const snapshot = await createAgentScannerAdapter(source([scannerRow()], 'not-a-date')).readSnapshot();
  assert.equal(snapshot.status, 'UNAVAILABLE');
  if (snapshot.status !== 'UNAVAILABLE') return;
  assert.equal(snapshot.unavailableReason, 'NO_VALIDATED_SESSION');
  assert.equal(snapshot.rowCount, 0);
});

test('adapter fails closed when the latest session has no rows', async () => {
  const snapshot = await createAgentScannerAdapter(source([scannerRow({ latestDate: '2026-12-27' })])).readSnapshot();
  assert.equal(snapshot.status, 'UNAVAILABLE');
  if (snapshot.status !== 'UNAVAILABLE') return;
  assert.equal(snapshot.unavailableReason, 'NO_SCANNER_ROWS');
});

test('adapter reports Scanner load failures without fabricating data', async () => {
  const failing: AgentScannerSource = {
    async ensureLoadedAsync() { throw new Error('upstream failure'); },
    getLatestSessionRefIso: () => '2026-12-28',
    getLatestValidatedSessionDate: () => '2026-12-28',
    getAllScreenerRows: () => [scannerRow()],
  };
  const snapshot = await createAgentScannerAdapter(failing).readSnapshot();
  assert.equal(snapshot.status, 'UNAVAILABLE');
  if (snapshot.status !== 'UNAVAILABLE') return;
  assert.equal(snapshot.unavailableReason, 'SCANNER_LOAD_FAILED');
  assert.equal(snapshot.unavailableDiagnostic, 'Error');
  assert.deepEqual(snapshot.rows, []);
});
