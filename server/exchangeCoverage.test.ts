import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { auditSevenMetricProfile } from './fundamentalAudit.ts';
import {
  fetchTrustedIndianFundamentals, fetchAndParseNseXbrl, fetchBseOfficialData,
  loadIndianFundamentalsCache, saveIndianFundamentalsEntry,
  type IndianFundamentalsPayload,
} from './indianFundamentals.ts';

const filing = {
  symbol: 'FIXTURE', financialPeriodEnd: '2026-03-31', publicationDate: '2026-05-12',
  publicationDateStatus: 'KNOWN', filingDescription: 'Consolidated Original',
  officialFilingUrl: 'https://nsearchives.nseindia.com/fixture.xml',
  officialSource: 'NSE XBRL', retrievedAtUtc: '2026-05-12T12:00:00Z',
};
const context = (id: string, start: string, end: string) =>
  `<xbrli:context id="${id}"><xbrli:period><xbrli:startDate>${start}</xbrli:startDate><xbrli:endDate>${end}</xbrli:endDate></xbrli:period></xbrli:context>`;
const fact = (name: string, ctx: string, value: number, unit = 'rs') =>
  `<in-ind-as:${name} contextRef="${ctx}" unitRef="${unit}">${value}</in-ind-as:${name}>`;
const xml = [
  '<xbrli:xbrl><xbrli:unit id="rs"><xbrli:measure>iso4217:INR</xbrli:measure></xbrli:unit>',
  '<xbrli:unit id="pct"><xbrli:measure>utr:percent</xbrli:measure></xbrli:unit>',
  context('q','2026-01-01','2026-03-31'), context('prior','2025-01-01','2025-03-31'),
  context('fy','2025-04-01','2026-03-31'),
  fact('RevenueFromOperations','q',120), fact('RevenueFromOperations','prior',100),
  fact('ProfitLossForPeriod','q',12), fact('ProfitLossForPeriod','prior',10),
  fact('PaidUpValueOfEquityShareCapital','q',100), fact('OtherEquity','q',140),
  fact('DebtEquityRatio','q',0.15), fact('InterestServiceCoverageRatio','q',6),
  fact('ReturnOnCapitalEmployed','fy',18,'pct'),
  fact('CashFlowsFromUsedInOperatingActivities','fy',50000000), '</xbrli:xbrl>',
].join('');

test('exchange-first coverage, strict annual units and cache regression', async () => {
  const cwd = process.cwd();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'exchange-audit-'));
  const original = globalThis.fetch;
  const calls: string[] = [];
  let body = xml;
  try {
    process.chdir(dir);
    fs.mkdirSync('data/research',{recursive:true});
    fs.writeFileSync('data/research/bse_scrip_map.json', '{"FIXTURE":"123456"}');
    globalThis.fetch = async input => {
      const url = String(input);
      if (url.includes('bseindia.com')) {
        calls.push('BSE');
        return new Response('{}');
      }
      assert.equal(url, filing.officialFilingUrl);
      calls.push('NSE');
      return new Response(body);
    };
    const snapshot = await fetchTrustedIndianFundamentals('FIXTURE',[filing],{
      forceRefresh: true,
      loadSecondary: async () => {
        calls.push('secondary');
        return { symbol: 'FIXTURE', reportingBasis:'CONSOLIDATED', financialPeriodEnd:filing.financialPeriodEnd,
          roePct:99, debtToEquity:99, interestCoverage:99 } as IndianFundamentalsPayload;
      },
    });
    assert.deepEqual([...new Set(calls)],['BSE','NSE','secondary']);
    assert.equal(snapshot.roePct,20);
    assert.equal(snapshot.debtToEquity,0.15);
    assert.equal(snapshot.interestCoverage,6);
    assert.equal(snapshot.rocePct,18);
    assert.equal(snapshot.operatingCashFlowInr,50000000);
    const audit = auditSevenMetricProfile(snapshot);
    assert.deepEqual(audit.missingCoreFields,[]);
    assert.equal(audit.availabilityStatus,'COMPLETE');
    await saveIndianFundamentalsEntry({...snapshot, metricEvidence:{}, roePct:99});
    assert.equal(loadIndianFundamentalsCache(dir).FIXTURE.roePct,20);
    await saveIndianFundamentalsEntry({...snapshot, financialPeriodEnd:'2025-12-31'});
    assert.equal(loadIndianFundamentalsCache(dir).FIXTURE.financialPeriodEnd,filing.financialPeriodEnd);
    const quarter = { salesCr: 10, operatingProfitCr: 2, opmPct: 20, netProfitCr: 1, eps: 1 };
    await saveIndianFundamentalsEntry({...snapshot, nextEarningsDate:'2099-01-01', resultDateStatus:'OFFICIAL',
      quarterlyHistory: [{...quarter, period:'2025-12-31'}]});
    await saveIndianFundamentalsEntry({...snapshot, quarterlyHistory: [
      {...quarter, period:'2026-03-31'}, {...quarter, period:'2026-03-31', eps: 2},
    ]});
    const merged = loadIndianFundamentalsCache(dir).FIXTURE;
    assert.deepEqual(merged.quarterlyHistory?.map(q => q.eps),[1,2]);
    assert.equal(merged.nextEarningsDate,'2099-01-01');
    body = xml.replace('iso4217:INR','iso4217:USD').replace('utr:percent','xbrli:pure');
    assert.deepEqual((await fetchAndParseNseXbrl(filing))?.annual,{rocePct:null,operatingCashFlowInr:null});
    body = xml.replace('2025-04-01','2025-10-01');
    assert.equal((await fetchAndParseNseXbrl(filing))?.annual?.operatingCashFlowInr,null);
    body = xml.replace('</xbrli:xbrl>',fact('ReturnOnCapitalEmployed','fy',23,'pct')+'</xbrli:xbrl>');
    assert.equal((await fetchAndParseNseXbrl(filing))?.annual?.rocePct,null);
  } finally {
    globalThis.fetch = original;
    process.chdir(cwd);
    fs.rmSync(dir,{recursive:true,force:true});
  }
});

test('BSE distinguishes dated EPS, malformed responses and quote-only records', async () => {
  const statuses: string[] = [];
  const query = (data: unknown, status = 200) => fetchBseOfficialData('FIXTURE', undefined, {
    scripCode: '123456',
    onResult: s => statuses.push(s),
    fetchImpl: async input => {
      const url = String(input);
      if (url.includes('TabResults_New')) return Response.json(data, { status });
      return Response.json(url.includes('StockTrading') ? { MktCapFull: 45 } : []);
    },
  });
  const record = { col2: 'Sep 2026', col3: 'Jun-26', Consolidate: 'Consolidated',
    resultinCr: [{ title: 'EPS (Rs.)', v1: 0, v2: '(2.50)' }] };
  const valid = await query([record]);
  assert.equal(valid?.epsCurr, 0);
  assert.equal(valid?.epsPrev, -2.5);
  assert.equal(valid?.epsCurrPeriod, '2026-09-30');
  assert.equal(valid?.hasFilingEvidence, true);
  assert.equal((await query({ ...record, resultinCr: {} }))?.hasFilingEvidence, false);
  assert.equal((await query({ ...record, col2: '2026-02-31' }))?.hasFilingEvidence, false);
  assert.equal((await query({ ...record, resultinCr: [...record.resultinCr, ...record.resultinCr] }))?.hasFilingEvidence, false);
  assert.equal((await query({}, 503))?.hasQuoteEvidence, true);
  assert.deepEqual(statuses, ['DATED_EPS','NO_DATED_EPS','NO_DATED_EPS','NO_DATED_EPS','REQUEST_FAILED']);
});

test('interim statements use matching March annual evidence without changing quarterly dates', async () => {
  const cwd = process.cwd();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'annual-coverage-'));
  const original = globalThis.fetch;
  const annual = { ...filing, symbol: 'INTERIM' };
  const interim = { ...annual, financialPeriodEnd: '2026-09-30', publicationDate:'2026-11-10',
    officialFilingUrl:'https://nsearchives.nseindia.com/interim.xml' };
  const interimXml = xml.replaceAll('01-01','07-01').replaceAll('03-31','09-30');
  const received: string[] = [];
  let interimBody = interimXml;
  try {
    process.chdir(dir);
    fs.mkdirSync('data/research',{recursive:true});
    fs.writeFileSync('data/research/bse_scrip_map.json','{"INTERIM":"123456"}');
    globalThis.fetch = async input => {
      const url = String(input);
      if (url.includes('bseindia.com')) return Response.json({});
      received.push(url);
      return new Response(url === interim.officialFilingUrl ? interimBody : xml);
    };
    const record = await fetchTrustedIndianFundamentals('INTERIM', [
      interim, {...annual, filingDescription:'Standalone', officialFilingUrl:'https://nsearchives.nseindia.com/stand.xml'}, annual
    ], { forceRefresh:true, loadSecondary:async()=>({
      symbol:'INTERIM', reportingBasis:'CONSOLIDATED', financialPeriodEnd:interim.financialPeriodEnd,
    } as IndianFundamentalsPayload) });
    assert.deepEqual(received,[interim.officialFilingUrl,annual.officialFilingUrl]);
    assert.equal(record.financialPeriodEnd,interim.financialPeriodEnd);
    assert.equal(record.metricEvidence?.revenueGrowthPct?.sourceUrl,interim.officialFilingUrl);
    assert.equal(record.metricEvidence?.operatingCashFlowInr?.period,annual.financialPeriodEnd);
    assert.equal(record.metricEvidence?.rocePct?.sourceUrl,annual.officialFilingUrl);
    assert.equal(record.bseResultStatus,'NO_DATED_EPS');
    assert.equal(auditSevenMetricProfile(record).availabilityStatus,'COMPLETE');

    // A full-year context ending at the interim date may contain only one metric.
    // Keep that metric (including zero) and its own evidence while filling the other.
    const fullYearInterim = interimXml.replace('2025-04-01', '2025-10-01');
    const cases = [
      {
        body: fullYearInterim.replace(fact('CashFlowsFromUsedInOperatingActivities','fy',50000000), '')
          .replace(fact('ReturnOnCapitalEmployed','fy',18,'pct'), fact('ReturnOnCapitalEmployed','fy',0,'pct')),
        roce: 0, cash: 50000000, roceFiling: interim, cashFiling: annual, fetchAnnual: true,
      },
      {
        body: fullYearInterim.replace(fact('ReturnOnCapitalEmployed','fy',18,'pct'), '')
          .replace(fact('CashFlowsFromUsedInOperatingActivities','fy',50000000), fact('CashFlowsFromUsedInOperatingActivities','fy',-100)),
        roce: 18, cash: -100, roceFiling: annual, cashFiling: interim, fetchAnnual: true,
      },
      {
        body: fullYearInterim,
        roce: 18, cash: 50000000, roceFiling: interim, cashFiling: interim, fetchAnnual: false,
      },
    ];
    for (const scenario of cases) {
      received.length = 0;
      interimBody = scenario.body;
      const partial = await fetchTrustedIndianFundamentals('INTERIM', [interim, annual], {
        forceRefresh:true, loadSecondary:async()=>({
          symbol:'INTERIM', reportingBasis:'CONSOLIDATED', financialPeriodEnd:interim.financialPeriodEnd,
        } as IndianFundamentalsPayload),
      });
      assert.deepEqual(received, scenario.fetchAnnual
        ? [interim.officialFilingUrl, annual.officialFilingUrl] : [interim.officialFilingUrl]);
      assert.equal(partial.rocePct, scenario.roce);
      assert.equal(partial.operatingCashFlowInr, scenario.cash);
      assert.equal(partial.financialPeriodEnd, interim.financialPeriodEnd);
      assert.equal(partial.metricEvidence?.rocePct?.period, scenario.roceFiling.financialPeriodEnd);
      assert.equal(partial.metricEvidence?.rocePct?.sourceUrl, scenario.roceFiling.officialFilingUrl);
      assert.equal(partial.metricEvidence?.operatingCashFlowInr?.period, scenario.cashFiling.financialPeriodEnd);
      assert.equal(partial.metricEvidence?.operatingCashFlowInr?.sourceUrl, scenario.cashFiling.officialFilingUrl);
    }
  } finally {
    globalThis.fetch = original;
    process.chdir(cwd);
    fs.rmSync(dir,{recursive:true,force:true});
  }
});
