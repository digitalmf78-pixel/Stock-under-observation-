import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { auditSevenMetricProfile } from './fundamentalAudit.ts';
import {
  fetchTrustedIndianFundamentals, fetchAndParseNseXbrl,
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
