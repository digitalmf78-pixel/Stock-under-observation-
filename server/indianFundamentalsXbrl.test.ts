import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canReuseBseProbe,
  fetchAndParseNseXbrl,
  fetchScreenerFullData,
  parseXbrlFactValue,
  screenerEpsWindow,
} from './indianFundamentals.ts';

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

test('NSE XBRL parser supports numeric scale/sign attributes and fails closed on xsi:nil="true"', async t => {
  assert.equal(parseXbrlFactValue('scale="6" sign="-"', '42.5'), -42500000);
  assert.equal(parseXbrlFactValue('xsi:nil="true"', ''), null);
  assert.equal(parseXbrlFactValue('xsi:nil="true" scale="6"', '100'), null);
  assert.equal(parseXbrlFactValue('scale="bad"', '100'), null);

  const filing = {
    symbol: 'SCALETEST',
    financialPeriodEnd: '2026-03-31',
    publicationDate: '2026-05-10',
    publicationDateStatus: 'VERIFIED' as const,
    filingDescription: 'Consolidated Annual Financial Results',
    officialSource: 'NSE Official XBRL',
    retrievedAtUtc: '2026-05-11T00:00:00Z',
    officialFilingUrl: 'https://nsearchives.nseindia.in/corporate/xbrl/scaletest.xml',
  };

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
  <xbrli:xbrl xmlns:xbrli="http://www.xbrl.org/2003/instance"
    xmlns:in-capmkt="urn:test"
    xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
    <xbrli:unit id="inr"><xbrli:measure>iso4217:INR</xbrli:measure></xbrli:unit>
    <xbrli:unit id="pct"><xbrli:measure>xbrli:percent</xbrli:measure></xbrli:unit>
    <xbrli:context id="fy"><xbrli:period><xbrli:startDate>2025-04-01</xbrli:startDate><xbrli:endDate>2026-03-31</xbrli:endDate></xbrli:period></xbrli:context>
    <xbrli:context id="q"><xbrli:period><xbrli:startDate>2026-01-01</xbrli:startDate><xbrli:endDate>2026-03-31</xbrli:endDate></xbrli:period></xbrli:context>
    <xbrli:context id="qyoy"><xbrli:period><xbrli:startDate>2025-01-01</xbrli:startDate><xbrli:endDate>2025-03-31</xbrli:endDate></xbrli:period></xbrli:context>
    <in-capmkt:Symbol contextRef="fy">SCALETEST</in-capmkt:Symbol>
    <in-capmkt:NatureOfReportStandaloneConsolidated contextRef="fy">Consolidated</in-capmkt:NatureOfReportStandaloneConsolidated>
    <in-capmkt:ReturnOnCapitalEmployed contextRef="fy" unitRef="pct" scale="0">18.4</in-capmkt:ReturnOnCapitalEmployed>
    <in-capmkt:CashFlowsFromUsedInOperatingActivities contextRef="fy" unitRef="inr" scale="7">125</in-capmkt:CashFlowsFromUsedInOperatingActivities>
    <in-capmkt:RevenueFromOperations contextRef="q" unitRef="inr" scale="6">150</in-capmkt:RevenueFromOperations>
    <in-capmkt:RevenueFromOperations contextRef="qyoy" unitRef="inr" scale="6">120</in-capmkt:RevenueFromOperations>
    <in-capmkt:ProfitLossForPeriod contextRef="q" unitRef="inr" scale="6" sign="-">10</in-capmkt:ProfitLossForPeriod>
    <in-capmkt:ProfitLossForPeriod contextRef="qyoy" unitRef="inr" xsi:nil="true">99</in-capmkt:ProfitLossForPeriod>
  </xbrli:xbrl>`;

  t.mock.method(globalThis, 'fetch', async () => new Response(xml, { status: 200 }));
  const parsed = await fetchAndParseNseXbrl(filing);
  assert.ok(parsed);
  assert.equal(parsed.annual?.rocePct, 18.4);
  assert.equal(parsed.annual?.operatingCashFlowInr, 1_250_000_000);
  assert.equal(parsed.revenueGrowthPct, 25);
  // Prior-year profit had xsi:nil="true", so profitGrowthPct must remain null (fail closed)
  assert.equal(parsed.profitGrowthPct, null);
});

test('Screener parser preserves null for missing Promoter holding and missing Debt/Cash in EV', async t => {
  const screenerHtml = `<!DOCTYPE html><html><body>
    <h1>Zero Coercion Corp</h1>
    <ul id="top-ratios">
      <li class="flex flex-space-between"><span class="name">Market Cap</span><span class="nowrap value">1,000</span></li>
      <li class="flex flex-space-between"><span class="name">Current Price</span><span class="nowrap value">200</span></li>
      <li class="flex flex-space-between"><span class="name">Book Value</span><span class="nowrap value">100</span></li>
    </ul>
    <section id="quarters">
      <table>
        <thead><tr><th></th><th>Jun 2026</th><th>Sep 2026</th></tr></thead>
        <tbody>
          <tr><td>Sales</td><td>100</td><td>120</td></tr>
          <tr><td>Operating Profit</td><td>20</td><td>24</td></tr>
          <tr><td>Net Profit</td><td>12</td><td>15</td></tr>
          <tr><td>EPS in Rs</td><td>2.4</td><td>3.0</td></tr>
        </tbody>
      </table>
    </section>
    <section id="profit-loss">
      <table>
        <thead><tr><th></th><th>Mar 2025</th><th>Mar 2026</th></tr></thead>
        <tbody>
          <tr><td>Sales</td><td>400</td><td>480</td></tr>
          <tr><td>Operating Profit</td><td>80</td><td>96</td></tr>
          <tr><td>Net Profit</td><td>50</td><td>60</td></tr>
        </tbody>
      </table>
    </section>
    <section id="shareholding">
      <table>
        <thead><tr><th></th><th>Jun 2026</th><th>Sep 2026</th></tr></thead>
        <tbody>
          <tr><td>FIIs</td><td>14.5%</td><td>15.2%</td></tr>
          <tr><td>DIIs</td><td>22.1%</td><td>23.0%</td></tr>
          <tr><td>Public</td><td>63.4%</td><td>61.8%</td></tr>
        </tbody>
      </table>
    </section>
  </body></html>`;

  t.mock.method(globalThis, 'fetch', async () =>
    new Response(screenerHtml, {
      status: 200,
      headers: { 'content-type': 'text/html' },
    })
  );

  const parsed = await fetchScreenerFullData('ZEROCOERCION');
  assert.ok(parsed);
  assert.equal(parsed.promoterHoldingPct, null, 'Absent Promoter row must stay null instead of 0');
  assert.equal(
    parsed.enterpriseValueInr,
    null,
    'Missing Balance Sheet Debt/Cash must keep enterpriseValueInr null instead of coercing to 0'
  );
  assert.equal(parsed.bookValuePerShare, 100);
});


test('NSE balance sheet debt ratio requires same-issuer INR borrowings, both lease notes and total equity', async t => {
  const entity = '<xbrli:entity><xbrli:identifier scheme="sebi">123</xbrli:identifier></xbrli:entity>';
  const instant = '<xbrli:period><xbrli:instant>2024-09-30</xbrli:instant></xbrli:period>';
  const ctx = (id: string, content: string) => `<xbrli:context id="${id}">${entity}${content}</xbrli:context>`;
  const fact = (tag: string, id: string, val: string, unit = '') =>
    `<in-capmkt:${tag} contextRef="${id}"${unit ? ` unitRef="${unit}"` : ''}>${val}</in-capmkt:${tag}>`;
  const note = (id: string, axis: string, val: string) => ctx(id, instant +
    `<xbrli:scenario><xbrldi:typedMember dimension="in-capmkt:${axis}Axis"><in-capmkt:${axis}Domain>1</in-capmkt:${axis}Domain></xbrldi:typedMember></xbrli:scenario>`) +
    fact('DescriptionOf' + axis, id, 'Lease liabilities') + fact(axis, id, val, 'INR');
  const currentNote = note('CL', 'OtherCurrentLiabilities', '25');
  const noncurrentNote = note('NL', 'OtherNoncurrentFinancialLiabilities', '75');
  const xml = '<xbrli:xbrl>' + ctx('Q', '<xbrli:period><xbrli:startDate>2024-07-01</xbrli:startDate><xbrli:endDate>2024-09-30</xbrli:endDate></xbrli:period>') +
    ctx('I', instant) + '<xbrli:unit id="INR"><xbrli:measure>iso4217:INR</xbrli:measure></xbrli:unit>' +
    fact('Symbol', 'Q', 'TEST') + fact('NatureOfReportStandaloneConsolidated', 'Q', 'Consolidated') +
    fact('RevenueFromOperations', 'Q', '700', 'INR') +
    fact('BorrowingsCurrent', 'I', '0', 'INR') + fact('BorrowingsNoncurrent', 'I', '0', 'INR') +
    fact('Equity', 'I', '200', 'INR') + currentNote + noncurrentNote + '</xbrli:xbrl>';
  const filing = {
    symbol: 'TEST', financialPeriodEnd: '2024-09-30', publicationDate: '2024-11-01',
    publicationDateStatus: 'VERIFIED' as const, filingDescription: 'Consolidated financial results',
    officialFilingUrl: 'https://nsearchives.nseindia.in/corporate/xbrl/test.xml',
    officialSource: 'NSE', retrievedAtUtc: '2024-11-02T00:00:00Z',
  };
  let body = xml;
  t.mock.method(globalThis, 'fetch', async () => new Response(body));
  const parsed = await fetchAndParseNseXbrl(filing);
  assert.equal(parsed?.debtToEquity, 0.5);
  assert.equal(parsed?.derivedDebtToEquity, true);
  body = xml.replace('</xbrli:xbrl>', fact('DebtEquityRatio', 'Q', '0.42') + '</xbrli:xbrl>');
  assert.equal((await fetchAndParseNseXbrl(filing))?.debtToEquity, 0.42);
  body = xml.replace('</xbrli:xbrl>', fact('DebtEquityRatio', 'Q', '0') + '</xbrli:xbrl>');
  assert.equal((await fetchAndParseNseXbrl(filing))?.debtToEquity, 0.5);
  for (body of [
    xml.replace(currentNote, ''),
    xml.replace(currentNote, currentNote.replace('>123<', '>456<')),
    xml.replace(noncurrentNote, noncurrentNote.replace('2024-09-30', '2024-03-31')),
    xml.replace(currentNote, currentNote.replace('unitRef="INR"', 'unitRef="USD"')),
    xml.replace(fact('Equity', 'I', '200', 'INR'), fact('Equity', 'I', '0', 'INR')),
    xml.replace('</xbrli:xbrl>', fact('BorrowingsCurrent', 'I', '10', 'INR') + '</xbrli:xbrl>'),
    xml.replace('</xbrli:xbrl>', note('CL2', 'OtherCurrentFinancialLiabilities', '25') + '</xbrli:xbrl>'),
    xml.replace('</xbrli:xbrl>', '<in-capmkt:BorrowingsCurrent contextRef="I" unitRef="INR" xsi:nil="true"/></xbrli:xbrl>'),
  ]) {
    assert.equal((await fetchAndParseNseXbrl(filing))?.debtToEquity, null);
  }
});

test('Screener EPS fallback requires exact consecutive quarters and a consistent statement basis', () => {
  const dates = ['Dec 2024', 'Mar 2025', 'Jun 2025', 'Sep 2025', 'Dec 2025', 'Mar 2026', 'Jun 2026', 'Sep 2026'];
  const values = [-1, 2, 3, 0, -5, 6, 7, 8];
  const page = '<section id="quarters"><h2>Quarterly Results</h2><p>Consolidated Figures in Rs. Crores</p>' +
    '<table><thead><tr><th></th>' + dates.map(d => `<th>${d}</th>`).join('') + '</tr></thead>' +
    '<tbody><tr><td>EPS in Rs</td>' + values.map(v => `<td>${v}</td>`).join('') + '</tr></tbody></table></section>';
  const read = (html: string) => screenerEpsWindow(html, 'CONSOLIDATED', '2026-09-30');
  const stockPe = '<ul id="top-ratios"><li class="flex flex-space-between"><span class="name">Stock P/E</span>' +
    '<span class="nowrap value"><span class="number">33.4</span></span></li></ul>';
  assert.equal(read(stockPe + page)?.trailingPE, 33.4);
  assert.equal(read(stockPe.replace('33.4', '—') + page)?.trailingPE, null);
  assert.equal(read(stockPe.replace('Stock P/E', 'Industry P/E') + page)?.trailingPE, null);
  assert.equal(read(stockPe + page.replace('Consolidated Figures', 'Standalone Figures')), null);
  const window = read(page);
  assert.equal(window?.current, 16);
  assert.equal(window?.prior, 4);
  assert.equal(window?.priorEnd, '2025-09-30');
  assert.equal(window?.history.at(-1)?.basis, 'CONSOLIDATED');
  assert.equal(read(page.replace('Mar 2025', 'Mar 2025 (S)'))?.prior, null);
  for (const input of [page.replace('Mar 2026', 'Mar 2026 (S)'), page.replace('Jun 2026', 'Jun 2025'),
    page.replace('<td>7</td>', '<td>—</td>'), page.replace('Consolidated Figures', 'Standalone Figures')]) {
    assert.equal(read(input), null);
  }
});

test('requested standalone statement uses its own consecutive EPS, never a redirected consolidated page', async t => {
  const url = 'https://www.screener.in/company/MIXED/';
  const dates = ['Sep 2025', 'Dec 2025', 'Mar 2026', 'Jun 2026', 'Sep 2026'];
  const page = '<section id="quarters"><h2>Quarterly Results</h2><p>Standalone Figures in Rs. Crores</p>' +
    '<table><thead><tr><th></th>' + dates.map(d => `<th>${d}</th>`).join('') + '</tr></thead>' +
    '<tbody><tr><td>Net Profit</td>' + dates.map(() => '<td>10</td>').join('') + '</tr>' +
    '<tr><td>EPS in Rs</td><td>-2.62</td><td>4.65</td><td>7.11</td><td>5.65</td><td>0.52</td></tr></tbody></table></section>';
  let body = page;
  let resolved = url;
  t.mock.method(globalThis, 'fetch', async (input: string) => {
    assert.equal(input, url);
    const response = new Response(body);
    Object.defineProperty(response, 'url', { value: resolved });
    return response;
  });
  const read = () => fetchScreenerFullData('MIXED', true);
  const result = await read();
  assert.equal(result?.reportingBasis, 'STANDALONE');
  assert.equal(result?.sourceUrl, url);
  assert.equal(result?.epsTtmCurr, 17.93);
  body = page.replace('Dec 2025', 'Jun 2025');
  assert.equal((await read())?.epsTtmCurr, null);
  body = page.replace('Standalone Figures', 'Consolidated Figures');
  assert.equal(await read(), null);
  body = page;
  resolved = url + 'consolidated/';
  assert.equal(await read(), null);
});

test('quarterly ROE fallback needs reconciled same-context INR equity and quarterly PAT', async t => {
  const f = (name: string, amount: number, ctx = 'Q', unit = 'INR') =>
    `<in-capmkt:${name} contextRef="${ctx}" unitRef="${unit}">${amount}</in-capmkt:${name}>`;
  const ctx = (id: string, start: string) => `<xbrli:context id="${id}"><xbrli:period><xbrli:startDate>${start}</xbrli:startDate><xbrli:endDate>2024-09-30</xbrli:endDate></xbrli:period></xbrli:context>`;
  const equity = f('EquityFinancialResults', 200);
  const xml = '<xbrli:xbrl>' + ctx('Q', '2024-07-01') + ctx('H', '2024-04-01') +
    '<xbrli:unit id="INR"><xbrli:measure>iso4217:INR</xbrli:measure></xbrli:unit>' +
    '<in-capmkt:Symbol contextRef="Q">TEST</in-capmkt:Symbol>' +
    '<in-capmkt:NatureOfReportStandaloneConsolidated contextRef="Q">Standalone</in-capmkt:NatureOfReportStandaloneConsolidated>' +
    f('ProfitLossForPeriod', 5) + f('EquityShareCapitalFinancialResults', 20) + f('OtherEquityFinancialResults', 180) + equity + '</xbrli:xbrl>';
  let body = xml;
  t.mock.method(globalThis, 'fetch', async () => new Response(body));
  const read = () => fetchAndParseNseXbrl({ symbol: 'TEST', financialPeriodEnd: '2024-09-30',
    publicationDate: '2024-11-01', publicationDateStatus: 'VERIFIED', filingDescription: 'Standalone results',
    officialFilingUrl: 'https://nsearchives.nseindia.in/corporate/xbrl/test.xml', officialSource: 'NSE', retrievedAtUtc: '2024-11-02T00:00:00Z' });
  assert.equal((await read())?.roePct, 10);
  for (body of [xml.replace(equity, ''), xml.replace(equity, f('EquityFinancialResults', 190)),
    xml.replace(equity, f('EquityFinancialResults', 200, 'H')), xml.replace(equity, f('EquityFinancialResults', 200, 'Q', 'USD')),
    xml.replace(equity, equity + f('EquityFinancialResults', 190)),
    xml.replace(equity, equity + '<in-capmkt:EquityFinancialResults contextRef="Q" unitRef="INR" xsi:nil="true"/>')]) {
    assert.equal((await read())?.roePct, null);
  }
});

test('consolidated banking quarters reconcile interest income and identify group PAT', async t => {
  const f = (tag: string, value: number, ctx = 'Q') =>
    `<in-capmkt:${tag} contextRef="${ctx}" unitRef="INR">${value}</in-capmkt:${tag}>`;
  const context = '<xbrli:context id="Q"><xbrli:period><xbrli:startDate>2024-07-01</xbrli:startDate><xbrli:endDate>2024-09-30</xbrli:endDate></xbrli:period></xbrli:context>';
  const total = f('Income', 140);
  const groupProfit = f('ProfitLossAfterTaxesMinorityInterestAndShareOfProfitLossOfAssociates', 15);
  const xml = '<xbrli:xbrl>' + context + '<xbrli:unit id="INR"><xbrli:measure>iso4217:INR</xbrli:measure></xbrli:unit>' +
    '<in-capmkt:Symbol contextRef="Q">TEST</in-capmkt:Symbol><in-capmkt:NatureOfReportStandaloneConsolidated contextRef="Q">Consolidated</in-capmkt:NatureOfReportStandaloneConsolidated>' +
    f('InterestEarned', 100) + f('OtherIncome', 40) + total + f('ProfitLossForThePeriod', 14) + groupProfit + '</xbrli:xbrl>';
  let body = xml;
  t.mock.method(globalThis, 'fetch', async () => new Response(body));
  const read = async () => (await fetchAndParseNseXbrl({ symbol: 'TEST', financialPeriodEnd: '2024-09-30', publicationDate: '2024-10-25',
    publicationDateStatus: 'VERIFIED', filingDescription: 'Consolidated', officialFilingUrl: 'https://nsearchives.nseindia.in/corporate/xbrl/INTEGRATED_FILING_BANKING_1.xml',
    officialSource: 'NSE', retrievedAtUtc: '2024-10-26T00:00:00Z' }))?.quarter;
  assert.deepEqual(await read(), { banking: true, revenue: 100, profit: 15 });
  body = xml.replace(total, f('Income', 141));
  assert.equal((await read())?.revenue, null);
  body = xml.replace(groupProfit, groupProfit.replace('unitRef="INR"', 'unitRef="USD"'));
  assert.equal((await read())?.profit, null);
  body = xml.replace(context, context.replace('2024-07-01', '2024-04-01'));
  assert.equal(await read(), undefined);
});
