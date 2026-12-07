import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  rankStockSuggestions,
  toStockSuggestionItem,
  type StockSuggestionInputRow,
} from '../src/utils/stockSuggestions.ts';

const SAMPLE_ROWS: StockSuggestionInputRow[] = [
  {
    symbol: 'TCS',
    companyName: 'Tata Consultancy Services Ltd',
    providerSector: 'IT Services',
    closePrice: 3890.5,
    changePct: 1.25,
    delivPer: 64.2,
    swingTier: 'TIER_1_READY',
    isIpo: false,
    avgTurnover20DCr: 950,
  },
  {
    symbol: 'INFY',
    companyName: 'Infosys Ltd',
    providerSector: 'IT Services',
    closePrice: 1620.1,
    changePct: -0.45,
    delivPer: 58.1,
    swingTier: 'TIER_2_ACCUMULATION',
    isIpo: false,
    avgTurnover20DCr: 1120,
  },
  {
    symbol: 'TATAPOWER',
    companyName: 'Tata Power Company Ltd',
    providerSector: 'Power',
    closePrice: 412.75,
    changePct: 2.4,
    delivPer: 51.0,
    swingTier: 'NONE',
    isIpo: false,
    avgTurnover20DCr: 480,
  },
  {
    symbol: 'TATAMOTORS',
    companyName: 'Tata Motors Ltd',
    providerSector: 'Automobiles',
    closePrice: 910.0,
    changePct: 0.85,
    delivPer: 44.3,
    swingTier: 'TIER_1_READY',
    isIpo: false,
    avgTurnover20DCr: 1450,
  },
  {
    symbol: 'TCSP',
    companyName: 'TCS Placeholder Small Cap Ltd',
    providerSector: 'Financial Services',
    closePrice: 45.2,
    changePct: 0.1,
    delivPer: 35.0,
    swingTier: 'NONE',
    isIpo: false,
    avgTurnover20DCr: 3.5,
  },
  {
    symbol: 'NONAME',
    companyName: '',
    providerSector: 'Capital Goods',
    closePrice: 225.0,
    changePct: null,
    delivPer: null,
    swingTier: 'NONE',
    isIpo: false,
    avgTurnover20DCr: 22,
  },
];

describe('stockSuggestions ranking & zero-fabrication', () => {
  it('prioritizes exact symbol match over prefix and company matches', () => {
    const results = rankStockSuggestions(SAMPLE_ROWS, 'tcs');
    assert.equal(results[0]?.symbol, 'TCS');
    assert.equal(results[0]?.companyName, 'Tata Consultancy Services Ltd');
    assert.ok(results.some((r) => r.symbol === 'TCSP'));
  });

  it('sorts same-rank symbol prefix matches by avgTurnover20DCr descending', () => {
    const results = rankStockSuggestions(SAMPLE_ROWS, 'tata');
    assert.equal(results[0]?.symbol, 'TATAMOTORS');
    assert.equal(results[1]?.symbol, 'TATAPOWER');
  });

  it('matches stocks by company name single-word and multi-word queries', () => {
    const infyMatches = rankStockSuggestions(SAMPLE_ROWS, 'Infosys');
    assert.equal(infyMatches.length, 1);
    assert.equal(infyMatches[0]?.symbol, 'INFY');
    assert.equal(infyMatches[0]?.companyName, 'Infosys Ltd');

    const powerMatches = rankStockSuggestions(SAMPLE_ROWS, 'tata power');
    assert.equal(powerMatches[0]?.symbol, 'TATAPOWER');

    const consultancyMatches = rankStockSuggestions(SAMPLE_ROWS, 'consultancy');
    assert.equal(consultancyMatches[0]?.symbol, 'TCS');
  });

  it('matches sector fallback cleanly', () => {
    const itMatches = rankStockSuggestions(SAMPLE_ROWS, 'IT Services');
    assert.equal(itMatches.length, 2);
    assert.equal(itMatches[0]?.symbol, 'INFY');
    assert.equal(itMatches[1]?.symbol, 'TCS');
  });

  it('never fabricates missing companyName values', () => {
    const item = toStockSuggestionItem({ symbol: 'nocompany' });
    assert.equal(item.symbol, 'NOCOMPANY');
    assert.equal(item.companyName, '');
    assert.equal(item.providerSector, '');

    const noNameResults = rankStockSuggestions(SAMPLE_ROWS, 'noname');
    assert.equal(noNameResults.length, 1);
    assert.equal(noNameResults[0]?.symbol, 'NONAME');
    assert.equal(noNameResults[0]?.companyName, '');
  });

  it('deduplicates symbols, respects excludeSymbols, and handles empty query options', () => {
    const dupRows: StockSuggestionInputRow[] = [
      { symbol: 'INFY', companyName: '', avgTurnover20DCr: 100 },
      { symbol: 'infy', companyName: 'Infosys Ltd', avgTurnover20DCr: 1120 },
      ...SAMPLE_ROWS,
    ];
    const infyOnly = rankStockSuggestions(dupRows, 'INFY');
    assert.equal(infyOnly.length, 1);
    assert.equal(infyOnly[0]?.companyName, 'Infosys Ltd');

    const emptyDefault = rankStockSuggestions(SAMPLE_ROWS, '   ');
    assert.deepEqual(emptyDefault, []);

    const emptyAllowed = rankStockSuggestions(SAMPLE_ROWS, '', {
      allowEmpty: true,
      excludeSymbols: ['TATAMOTORS'],
      limit: 2,
    });
    assert.equal(emptyAllowed.length, 2);
    assert.equal(emptyAllowed[0]?.symbol, 'INFY');
    assert.equal(emptyAllowed[1]?.symbol, 'TCS');
  });
});
