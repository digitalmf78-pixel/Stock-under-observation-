import test from 'node:test';
import assert from 'node:assert';
import { analyzeFiiDiiMfOwnership } from '../src/utils/fiiDiiOwnershipAnalysis.ts';

test('1. analyzeFiiDiiMfOwnership handles complete data with QoQ changes and verified institutional deals', () => {
  const result = analyzeFiiDiiMfOwnership({
    fundamentals: {
      fiiHoldingPct: 15.4,
      diiHoldingPct: 12.1,
      mfHoldingPct: 7.5,
      shareholdingQuarters: [
        { period: 'Jun 2026', fiiPct: 14.8, diiPct: 11.8, mfPct: 7.0 },
        { period: 'Sep 2026', fiiPct: 15.4, diiPct: 12.1, mfPct: 7.5 },
      ],
    },
    phase5Accumulation: {
      bulkBlock30D: {
        totalDeals: 2,
        netValueCr: 65.5,
        deals: [
          {
            date: '2026-11-20',
            dealType: 'BLOCK',
            clientName: 'ICICI PRUDENTIAL MUTUAL FUND',
            buySell: 'BUY',
            valueCr: 45.5,
            tradePrice: 1250.0,
          },
          {
            date: '2026-11-22',
            dealType: 'BULK',
            clientName: 'SOCIETE GENERALE',
            buySell: 'BUY',
            valueCr: 20.0,
            tradePrice: 1260.0,
          },
        ],
      },
    },
    language: 'en',
  });

  assert.equal(result.fii.currentPct, 15.4);
  assert.equal(result.fii.previousPct, 14.8);
  assert.equal(result.fii.qoqChangePct, 0.6);
  assert.equal(result.fii.formattedCurrent, '15.4%');
  assert.equal(result.fii.formattedQoq, '+0.60% QoQ');

  assert.equal(result.dii.currentPct, 12.1);
  assert.equal(result.dii.previousPct, 11.8);
  assert.equal(result.dii.qoqChangePct, 0.3);
  assert.equal(result.dii.formattedCurrent, '12.1%');
  assert.equal(result.dii.formattedQoq, '+0.30% QoQ');

  assert.equal(result.mf.currentPct, 7.5);
  assert.equal(result.mf.previousPct, 7.0);
  assert.equal(result.mf.qoqChangePct, 0.5);
  assert.equal(result.mf.formattedCurrent, '7.5%');
  assert.equal(result.mf.formattedQoq, '+0.50% QoQ');

  assert.equal(result.hasRecentTrade, true);
  assert.equal(result.recentDealsCount, 2);
  assert.equal(result.hasQuarterlyStakeIncrease, true);
  assert.ok(result.recentActivitySummary.includes('2 verified bulk/block deal(s)'));
  assert.equal(result.verifiedDeals.length, 2);
  assert.equal(result.verifiedDeals[0].clientName, 'ICICI PRUDENTIAL MUTUAL FUND');
});

test('2. MF-as-DII-subset clarity: confirms MF is a subset of DII and never double-counted', () => {
  const resultEn = analyzeFiiDiiMfOwnership({
    fundamentals: {
      fiiHoldingPct: 20.0,
      diiHoldingPct: 15.0,
      mfHoldingPct: 10.0,
    },
    language: 'en',
  });

  assert.equal(resultEn.mfIsDiiSubset, true);
  assert.ok(resultEn.mfSubsetNote.toLowerCase().includes('subset of dii'));
  assert.ok(resultEn.mfSubsetNote.toLowerCase().includes('double-counting'));
  // Ensure DII is 15.0% and MF is 10.0% (not 25.0% by summing them)
  assert.equal(resultEn.dii.currentPct, 15.0);
  assert.equal(resultEn.mf.currentPct, 10.0);

  const resultHi = analyzeFiiDiiMfOwnership({
    fundamentals: {
      fiiHoldingPct: 20.0,
      diiHoldingPct: 15.0,
      mfHoldingPct: 10.0,
    },
    language: 'hi',
  });
  assert.ok(resultHi.mfSubsetNote.includes('DII प्रकटीकरण का ही एक विशिष्ट हिस्सा'));

  const resultHinglish = analyzeFiiDiiMfOwnership({
    fundamentals: {
      fiiHoldingPct: 20.0,
      diiHoldingPct: 15.0,
      mfHoldingPct: 10.0,
    },
    language: 'hinglish',
  });
  assert.ok(resultHinglish.mfSubsetNote.includes('DII ka hi hissa hai'));
});

test('3. N/A fallbacks: renders missing values explicitly as N/A without fabrication', () => {
  const result = analyzeFiiDiiMfOwnership({
    fundamentals: null,
    phase5Accumulation: null,
    catalystData: null,
  });

  assert.equal(result.fii.currentPct, null);
  assert.equal(result.fii.formattedCurrent, 'N/A');
  assert.equal(result.fii.formattedQoq, 'N/A');

  assert.equal(result.dii.currentPct, null);
  assert.equal(result.dii.formattedCurrent, 'N/A');
  assert.equal(result.dii.formattedQoq, 'N/A');

  assert.equal(result.mf.currentPct, null);
  assert.equal(result.mf.formattedCurrent, 'N/A');
  assert.equal(result.mf.formattedQoq, 'N/A');

  assert.equal(result.fii.periodLabel, null);
  assert.equal(result.dii.periodLabel, null);
  assert.equal(result.mf.periodLabel, null);
});

test('4. No recent verified FII/DII trade in cache: outputs exact canonical text when no deals exist', () => {
  const resultEn = analyzeFiiDiiMfOwnership({
    fundamentals: {
      fiiHoldingPct: 10.0,
      diiHoldingPct: 8.0,
      mfHoldingPct: 5.0,
    },
    phase5Accumulation: {
      bulkBlock30D: {
        totalDeals: 0,
        netValueCr: 0,
        deals: [],
      },
    },
    language: 'en',
  });

  assert.equal(resultEn.hasRecentTrade, false);
  assert.equal(resultEn.recentActivitySummary, 'No recent verified FII/DII trade in cache');

  const resultHi = analyzeFiiDiiMfOwnership({
    fundamentals: {
      fiiHoldingPct: 10.0,
    },
    phase5Accumulation: {
      bulkBlock30D: {
        deals: [],
      },
    },
    language: 'hi',
  });
  assert.equal(resultHi.hasRecentTrade, false);
  assert.equal(resultHi.recentActivitySummary, 'No recent verified FII/DII trade in cache');
});
