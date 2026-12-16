import assert from 'node:assert/strict';
import test from 'node:test';
import { canReuseBseProbe, fetchAndParseNseXbrl } from './indianFundamentals.ts';

test('NSE XBRL parser retains a filing when profit growth is the only usable metric', async () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<xbrli:xbrl xmlns:xbrli="http://www.xbrl.org/2003/instance"
  xmlns:in-capmkt="http://www.nseindia.com/xbrl/capmkt">
  <xbrli:context id="CurrentQuarter">
    <xbrli:period>
      <xbrli:startDate>2026-07-01</xbrli:startDate>
      <xbrli:endDate>2026-09-30</xbrli:endDate>
    </xbrli:period>
  </xbrli:context>
  <xbrli:context id="PriorYearQuarter">
    <xbrli:period>
      <xbrli:startDate>2025-07-01</xbrli:startDate>
      <xbrli:endDate>2025-09-30</xbrli:endDate>
    </xbrli:period>
  </xbrli:context>
  <in-capmkt:RevenueFromOperations contextRef="CurrentQuarter">100</in-capmkt:RevenueFromOperations>
  <in-capmkt:RevenueFromOperations contextRef="PriorYearQuarter">0</in-capmkt:RevenueFromOperations>
  <in-capmkt:ProfitLossForPeriod contextRef="CurrentQuarter">20</in-capmkt:ProfitLossForPeriod>
  <in-capmkt:ProfitLossForPeriod contextRef="PriorYearQuarter">10</in-capmkt:ProfitLossForPeriod>
</xbrli:xbrl>`;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(xml, {
    status: 200,
    headers: { 'content-type': 'application/xml' },
  })) as typeof fetch;

  try {
    const parsed = await fetchAndParseNseXbrl({
      symbol: 'TEST',
      financialPeriodEnd: '2026-09-30',
      publicationDate: '2026-11-01',
      publicationDateStatus: 'VERIFIED',
      filingDescription: 'Consolidated Financial Results',
      officialFilingUrl: 'https://www.nsearchives.nseindia.in/corporate/xbrl/test.xml',
      officialSource: 'NSE Official XBRL',
      retrievedAtUtc: '2026-12-14T00:00:00.000Z',
    });

    assert.ok(parsed, 'parser should retain a filing with valid profit-growth evidence');
    assert.equal(parsed.profitGrowthPct, 100);
    assert.equal(parsed.revenueGrowthPct, null);
    assert.equal(parsed.epsCurr, null);
    assert.equal(parsed.debtToEquity, null);
    assert.equal(parsed.interestCoverage, null);
    assert.equal(parsed.roePct, null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test('NSE XBRL parser includes PAT-only quarterly contexts when revenue and EPS tags are absent', async () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<xbrli:xbrl xmlns:xbrli="http://www.xbrl.org/2003/instance"
  xmlns:in-capmkt="http://www.nseindia.com/xbrl/capmkt">
  <xbrli:context id="CurrentQuarter">
    <xbrli:period>
      <xbrli:startDate>2026-07-01</xbrli:startDate>
      <xbrli:endDate>2026-09-30</xbrli:endDate>
    </xbrli:period>
  </xbrli:context>
  <xbrli:context id="PriorYearQuarter">
    <xbrli:period>
      <xbrli:startDate>2025-07-01</xbrli:startDate>
      <xbrli:endDate>2025-09-30</xbrli:endDate>
    </xbrli:period>
  </xbrli:context>
  <in-capmkt:ProfitLossForPeriod contextRef="CurrentQuarter">30</in-capmkt:ProfitLossForPeriod>
  <in-capmkt:ProfitLossForPeriod contextRef="PriorYearQuarter">20</in-capmkt:ProfitLossForPeriod>
</xbrli:xbrl>`;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(xml, {
    status: 200,
    headers: { 'content-type': 'application/xml' },
  })) as typeof fetch;

  try {
    const parsed = await fetchAndParseNseXbrl({
      symbol: 'PATONLY',
      financialPeriodEnd: '2026-09-30',
      publicationDate: '2026-11-01',
      publicationDateStatus: 'VERIFIED',
      filingDescription: 'Consolidated Financial Results',
      officialFilingUrl: 'https://www.nsearchives.nseindia.in/corporate/xbrl/pat-only.xml',
      officialSource: 'NSE Official XBRL',
      retrievedAtUtc: '2026-12-14T00:00:00.000Z',
    });

    assert.ok(parsed, 'PAT-only quarterly contexts should be recognized');
    assert.equal(parsed.profitGrowthPct, 50);
    assert.equal(parsed.revenueGrowthPct, null);
    assert.equal(parsed.epsCurr, null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('NSE XBRL parser recognizes the in-ind-as metric namespace', async () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<xbrli:xbrl xmlns:xbrli="http://www.xbrl.org/2003/instance"
  xmlns:in-ind-as="urn:fixture:in-ind-as">
  <xbrli:context id="CurrentQuarter">
    <xbrli:period>
      <xbrli:startDate>2026-07-01</xbrli:startDate>
      <xbrli:endDate>2026-09-30</xbrli:endDate>
    </xbrli:period>
  </xbrli:context>
  <xbrli:context id="PriorYearQuarter">
    <xbrli:period>
      <xbrli:startDate>2025-07-01</xbrli:startDate>
      <xbrli:endDate>2025-09-30</xbrli:endDate>
    </xbrli:period>
  </xbrli:context>
  <in-ind-as:ProfitLossForPeriod contextRef="CurrentQuarter">30</in-ind-as:ProfitLossForPeriod>
  <in-ind-as:ProfitLossForPeriod contextRef="PriorYearQuarter">20</in-ind-as:ProfitLossForPeriod>
</xbrli:xbrl>`;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(xml, {
    status: 200,
    headers: { 'content-type': 'application/xml' },
  })) as typeof fetch;

  try {
    const parsed = await fetchAndParseNseXbrl({
      symbol: 'INDAS',
      financialPeriodEnd: '2026-09-30',
      publicationDate: '2026-11-01',
      publicationDateStatus: 'VERIFIED',
      filingDescription: 'Consolidated Financial Results',
      officialFilingUrl: 'https://www.nsearchives.nseindia.in/corporate/xbrl/ind-as-prefix.xml',
      officialSource: 'NSE Official XBRL',
      retrievedAtUtc: '2026-12-14T00:00:00.000Z',
    });

    assert.ok(parsed, 'PAT-only quarterly contexts should be recognized');
    assert.equal(parsed.profitGrowthPct, 50);
    assert.equal(parsed.revenueGrowthPct, null);
    assert.equal(parsed.epsCurr, null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('BSE probe cache requires recent evidence and honors explicit probes', () => {
  const now = Date.parse('2026-12-15T05:00:00Z');
  const record = { bseAttemptedAtUtc: new Date(now).toISOString(), bseProbeStatus: 'FILING' as const };
  assert.equal(canReuseBseProbe(record, false, now), true);
  assert.equal(canReuseBseProbe(record, true, now), false);
  assert.equal(canReuseBseProbe({}, false, now), false);
  assert.equal(canReuseBseProbe({ ...record, bseProbeStatus: 'FAILED' }, false, now), false);
  assert.equal(canReuseBseProbe(record, false, now - 1), false);
  assert.equal(canReuseBseProbe(record, false, now + 365 * 86400000), false);
});

test('exact quarterly PAT and independent balance-sheet evidence for zero leverage', async (t) => {
  const filing = {
    symbol: 'TEST', financialPeriodEnd: '2026-09-30', publicationDate: '2026-10-23',
    publicationDateStatus: 'VERIFIED' as const, filingDescription: 'Consolidated Financial Results',
    officialFilingUrl: 'https://nsearchives.nseindia.in/corporate/xbrl/test.xml',
    officialSource: 'NSE Official XBRL', retrievedAtUtc: '2026-12-11T00:00:00Z',
  };
  let xml = '';
  t.mock.method(globalThis, 'fetch', async () => new Response(xml));
  const parse = async (current: number | null, longTerm: number, ratio = 0) => {
    xml = `<xbrli:xbrl xmlns:xbrli="http://www.xbrl.org/2003/instance" xmlns:in-capmkt="urn:test">
      <xbrli:context id="q"><xbrli:period><xbrli:startDate>2026-07-01</xbrli:startDate><xbrli:endDate>2026-09-30</xbrli:endDate></xbrli:period></xbrli:context>
      <xbrli:context id="i"><xbrli:period><xbrli:instant>2026-09-30</xbrli:instant></xbrli:period></xbrli:context>
      <in-capmkt:ProfitLossForPeriodFromContinuingOperations contextRef="q">5170</in-capmkt:ProfitLossForPeriodFromContinuingOperations>
      <in-capmkt:ProfitLossForPeriod contextRef="q">5132</in-capmkt:ProfitLossForPeriod>
      <in-capmkt:PaidUpValueOfEquityShareCapital contextRef="q">543</in-capmkt:PaidUpValueOfEquityShareCapital>
      <in-capmkt:OtherEquity contextRef="i">75549</in-capmkt:OtherEquity>
      <in-capmkt:DebtEquityRatio contextRef="q">${ratio}</in-capmkt:DebtEquityRatio>
      ${current === null ? '' : `<in-capmkt:BorrowingsCurrent contextRef="i">${current}</in-capmkt:BorrowingsCurrent>`}
      <in-capmkt:BorrowingsNoncurrent contextRef="i">${longTerm}</in-capmkt:BorrowingsNoncurrent>
    </xbrli:xbrl>`;
    const result = await fetchAndParseNseXbrl(filing);
    assert.ok(result);
    return result;
  };
  const conflict = await parse(930, 24);
  assert.equal(conflict.roePct, 26.98);
  assert.equal(conflict.debtToEquity, null);
  assert.equal((await parse(0, 24)).debtToEquity, null);
  assert.equal((await parse(null, 0)).debtToEquity, null);
  assert.equal((await parse(0, 0)).debtToEquity, 0);
  assert.equal((await parse(930, 24, 0.013)).debtToEquity, 0.013);
});

test('paired XBRL comparisons require verified dates, matching basis, symbol and INR', async t => {
  const { withPriorYearQuarter } = await import('./indianFundamentals.ts');
  const current = {
    symbol: 'PAIR', financialPeriodEnd: '2026-09-30', publicationDate: '2026-10-15',
    publicationDateStatus: 'VERIFIED', filingDescription: 'Consolidated Financial Results',
    officialSource: 'NSE', retrievedAtUtc: '2026-11-01T00:00:00Z',
    officialFilingUrl: 'https://nsearchives.nseindia.in/corporate/xbrl/new.xml',
  };
  const prior = { ...current, financialPeriodEnd: '2025-09-30', publicationDate: '2025-10-15',
    officialFilingUrl: 'https://nsearchives.nseindia.in/corporate/xbrl/prior.xml' };
  let currency = 'INR';
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    const old = url === prior.officialFilingUrl;
    const year = old ? 2025 : 2026;
    return new Response(`<xbrli:xbrl xmlns:xbrli="http://www.xbrl.org/2003/instance" xmlns:in-capmkt="urn:test">
      <xbrli:unit id="money"><xbrli:measure>iso4217:${old ? currency : 'INR'}</xbrli:measure></xbrli:unit>
      <xbrli:context id="q"><xbrli:period><xbrli:startDate>${year}-07-01</xbrli:startDate><xbrli:endDate>${year}-09-30</xbrli:endDate></xbrli:period></xbrli:context>
      <in-capmkt:Symbol contextRef="q">PAIR</in-capmkt:Symbol>
      <in-capmkt:NatureOfReportStandaloneConsolidated contextRef="q">Consolidated</in-capmkt:NatureOfReportStandaloneConsolidated>
      <in-capmkt:RevenueFromOperations contextRef="q" unitRef="money">${old ? 100 : 120}</in-capmkt:RevenueFromOperations>
      <in-capmkt:ProfitLossForPeriod contextRef="q" unitRef="money">${old ? 20 : 25}</in-capmkt:ProfitLossForPeriod>
    </xbrli:xbrl>`);
  });
  const parsed = await fetchAndParseNseXbrl(current);
  assert.ok(parsed);
  const compare = (f = prior) => withPriorYearQuarter(parsed, current, [f], '2026-11-01');
  const paired = await compare();
  assert.equal(paired.revenueGrowthPct, 20);
  assert.equal(paired.profitGrowthPct, 25);
  assert.equal(paired.profitComparisonUrl, prior.officialFilingUrl);
  for (const change of [{symbol: 'OTHER'}, {publicationDate: '2026-11-02'},
    {filingDescription: 'Standalone'}, {publicationDateStatus: 'ESTIMATED'},
    {financialPeriodEnd: '2025-06-30'}, {officialFilingUrl: 'https://example.org/old.xml'}]) {
    assert.equal((await compare({...prior, ...change})).profitGrowthPct, null);
  }
  currency = 'USD';
  assert.equal((await compare()).revenueGrowthPct, null);
});

test('annual ROCE fallback uses full-year INR earnings and matching closing balances', async t => {
  const filing = {
    symbol: 'YEAR', financialPeriodEnd: '2026-03-31', publicationDate: '2026-04-25',
    publicationDateStatus: 'VERIFIED', filingDescription: 'Consolidated',
    officialSource: 'NSE', retrievedAtUtc: '2026-04-30T00:00:00Z',
    officialFilingUrl: 'https://nsearchives.nseindia.in/corporate/xbrl/year.xml',
  };
  let start = '2025-04-01', instant = '2026-03-31', liabilities = 100;
  t.mock.method(globalThis, 'fetch', async () => new Response(`<xbrli:xbrl xmlns:xbrli="http://www.xbrl.org/2003/instance" xmlns:in-capmkt="urn:test">
    <xbrli:unit id="money"><xbrli:measure>iso4217:INR</xbrli:measure></xbrli:unit>
    <xbrli:context id="fy"><xbrli:period><xbrli:startDate>${start}</xbrli:startDate><xbrli:endDate>2026-03-31</xbrli:endDate></xbrli:period></xbrli:context>
    <xbrli:context id="close"><xbrli:period><xbrli:instant>${instant}</xbrli:instant></xbrli:period></xbrli:context>
    <in-capmkt:Symbol contextRef="fy">YEAR</in-capmkt:Symbol>
    <in-capmkt:NatureOfReportStandaloneConsolidated contextRef="fy">Consolidated</in-capmkt:NatureOfReportStandaloneConsolidated>
    <in-capmkt:ProfitBeforeTax contextRef="fy" unitRef="money">95</in-capmkt:ProfitBeforeTax>
    <in-capmkt:FinanceCosts contextRef="fy" unitRef="money">5</in-capmkt:FinanceCosts>
    <in-capmkt:Assets contextRef="close" unitRef="money">600</in-capmkt:Assets>
    <in-capmkt:CurrentLiabilities contextRef="close" unitRef="money">${liabilities}</in-capmkt:CurrentLiabilities>
  </xbrli:xbrl>`));
  const parse = async () => (await fetchAndParseNseXbrl(filing))?.annual?.rocePct ?? null;
  assert.equal(await parse(), 20);
  liabilities = 600;
  assert.equal(await parse(), null);
  liabilities = 100;
  instant = '2025-03-31';
  assert.equal(await parse(), null);
  instant = '2026-03-31';
  start = '2026-01-01';
  assert.equal(await parse(), null);
});
