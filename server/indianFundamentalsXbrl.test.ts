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
