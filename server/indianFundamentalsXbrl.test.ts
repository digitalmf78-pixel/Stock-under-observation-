import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchAndParseNseXbrl } from './indianFundamentals.ts';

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


test('NSE XBRL parser resolves namespace aliases by URI, not fixed prefixes', async () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<inst:xbrl xmlns:inst="http://www.xbrl.org/2003/instance"
  xmlns:nse="http://www.nseindia.com/xbrl/capmkt">
  <inst:context id="CurrentQuarter">
    <inst:period>
      <inst:startDate>2026-07-01</inst:startDate>
      <inst:endDate>2026-09-30</inst:endDate>
    </inst:period>
  </inst:context>
  <inst:context id="PriorYearQuarter">
    <inst:period>
      <inst:startDate>2025-07-01</inst:startDate>
      <inst:endDate>2025-09-30</inst:endDate>
    </inst:period>
  </inst:context>
  <nse:ProfitLossForPeriod contextRef="CurrentQuarter">30</nse:ProfitLossForPeriod>
  <nse:ProfitLossForPeriod contextRef="PriorYearQuarter">20</nse:ProfitLossForPeriod>
</inst:xbrl>`;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(xml, {
    status: 200,
    headers: { 'content-type': 'application/xml' },
  })) as typeof fetch;

  try {
    const parsed = await fetchAndParseNseXbrl({
      symbol: 'PREFIXALIAS',
      financialPeriodEnd: '2026-09-30',
      publicationDate: '2026-11-01',
      publicationDateStatus: 'VERIFIED',
      filingDescription: 'Consolidated Financial Results',
      officialFilingUrl: 'https://www.nsearchives.nseindia.in/corporate/xbrl/prefix-alias.xml',
      officialSource: 'NSE Official XBRL',
      retrievedAtUtc: '2026-12-14T00:00:00.000Z',
    });

    assert.ok(parsed, 'valid namespace aliases should be parsed');
    assert.equal(parsed.profitGrowthPct, 50);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
