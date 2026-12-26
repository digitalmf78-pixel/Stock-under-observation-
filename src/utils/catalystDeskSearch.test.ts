import test from 'node:test';
import assert from 'node:assert/strict';
import { matchesCatalystDeskSearch } from './catalystDeskSearch.ts';

const dealItem = {
  symbol: 'ABC',
  companyName: 'ABC Limited',
  headline: 'Bulk deal reported in ABC Limited',
  detail: 'Institutional transaction',
  source: 'NSE Bulk Deal',
  dealMeta: {
    dealType: 'BULK',
    buySell: 'BUY',
    clientName: 'SBI Mutual Fund',
    valueCr: 12.5,
    quantity: 100000,
    tradePrice: 125,
  },
};

test('Catalyst Desk search finds bulk/block deal client names', () => {
  assert.equal(matchesCatalystDeskSearch(dealItem, 'SBI Mutual Fund'), true);
  assert.equal(matchesCatalystDeskSearch(dealItem, 'sbi mutual'), true);
});

test('Catalyst Desk search retains existing symbol, company, headline, detail and source matching', () => {
  assert.equal(matchesCatalystDeskSearch(dealItem, 'ABC'), true);
  assert.equal(matchesCatalystDeskSearch(dealItem, 'ABC Limited'), true);
  assert.equal(matchesCatalystDeskSearch(dealItem, 'bulk deal reported'), true);
  assert.equal(matchesCatalystDeskSearch(dealItem, 'institutional transaction'), true);
  assert.equal(matchesCatalystDeskSearch(dealItem, 'NSE Bulk'), true);
});

test('Catalyst Desk search handles optional deal metadata and empty queries safely', () => {
  const newsItem = { ...dealItem, dealMeta: null };
  assert.equal(matchesCatalystDeskSearch(newsItem, 'SBI Mutual Fund'), false);
  assert.equal(matchesCatalystDeskSearch(newsItem, '   '), true);
  assert.equal(matchesCatalystDeskSearch(newsItem, 'not present'), false);
});
