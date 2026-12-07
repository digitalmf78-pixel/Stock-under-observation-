import fs from 'node:fs';
import path from 'node:path';
import { parseCsvRecords } from '../../server/csvParser.ts';
import { NSE_SECURITY_MASTER_SOURCES } from '../../server/nseSecurityMaster.ts';

export function writeNseSecurityMasterTestFixture(rootDir: string): void {
  const deliveryDir = path.join(rootDir, 'data', 'cache', 'delivery');
  const inputsDir = path.join(rootDir, 'data', 'inputs');
  fs.mkdirSync(inputsDir, { recursive: true });
  const overridesPath = path.join(rootDir, 'data', 'research', 'live_fundamental_overrides.json');
  let overrides: Record<string, Record<string, unknown>> = {};
  try {
    overrides = JSON.parse(fs.readFileSync(overridesPath, 'utf-8')) as Record<string, Record<string, unknown>>;
  } catch {
    // Optional test metadata only; absent data does not qualify a symbol.
  }

  const bySymbol = new Map<string, { symbol: string; companyName: string; series: string; isin: string; instrumentType: 'EQUITY' | 'ETF' | 'REIT' | 'INVIT' }>();
  if (fs.existsSync(deliveryDir)) {
    const files = fs.readdirSync(deliveryDir)
      .filter((name) => /^sec_bhavdata_full_\d{8}\.csv$/i.test(name))
      .sort((a, b) => {
        const toIsoKey = (name: string) =>
          name.slice(22, 26) + name.slice(20, 22) + name.slice(18, 20);
        return toIsoKey(a).localeCompare(toIsoKey(b));
      });
    for (const name of files) {
      const rows = parseCsvRecords(fs.readFileSync(path.join(deliveryDir, name), 'utf-8'));
      for (const row of rows) {
        const symbol = String(row.SYMBOL || row.Symbol || '').trim().toUpperCase();
        const series = String(row.SERIES || row.Series || '').trim().toUpperCase();
        if (!symbol || !series) continue;
        const override = overrides[symbol] ?? {};
        const rawType = String(override.instrumentType ?? override.InstrumentType ?? 'EQUITY').trim().toUpperCase();
        if (['SME', 'SME_EQUITY', 'SME_IPO', 'UNKNOWN'].includes(rawType)) continue;
        const instrumentType = rawType === 'ETF' ? 'ETF' : rawType === 'REIT' ? 'REIT' : rawType === 'INVIT' ? 'INVIT' : 'EQUITY';
        bySymbol.set(symbol, {
          symbol,
          companyName: String(override.companyName ?? symbol),
          series,
          isin: '',
          instrumentType,
        });
      }
    }
  }
  const records = Array.from(bySymbol.values());
  for (let i = 0; i < 1000; i++) {
    records.push({
      symbol: 'TESTMASTER' + String(i).padStart(4, '0'),
      companyName: 'Synthetic test-only master row',
      series: 'EQ',
      isin: '',
      instrumentType: 'EQUITY',
    });
  }
  records.push(
    { symbol: 'TEST_FIXTURE_ETF', companyName: 'Synthetic test ETF', series: '', isin: '', instrumentType: 'ETF' },
    { symbol: 'TEST_FIXTURE_REIT', companyName: 'Synthetic test REIT', series: '', isin: '', instrumentType: 'REIT' },
    { symbol: 'TEST_FIXTURE_INVIT', companyName: 'Synthetic test InvIT', series: '', isin: '', instrumentType: 'INVIT' }
  );
  const counts = {
    equity: records.filter((r) => r.instrumentType === 'EQUITY').length,
    etf: records.filter((r) => r.instrumentType === 'ETF').length,
    reit: records.filter((r) => r.instrumentType === 'REIT').length,
    invit: records.filter((r) => r.instrumentType === 'INVIT').length,
  };
  fs.writeFileSync(
    path.join(inputsDir, 'nse_security_master.json'),
    JSON.stringify({
      schemaVersion: 1,
      fetchedAtUtc: new Date().toISOString(),
      sources: NSE_SECURITY_MASTER_SOURCES,
      counts,
      records,
    }, null, 2),
    'utf-8'
  );
}
