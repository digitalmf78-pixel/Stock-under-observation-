import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getBulkBlock30DSummaryForSymbol,
  mergeAndDeduplicateBulkBlockDeals,
  parseNseDealsCsv,
} from './catalystFetcher.ts';
import { computeNiftyRelativeStrength } from './niftyRelativeStrength.ts';
import { evaluateBulkBlockConfirmationSection } from './swingBotEngine.ts';
import type { BulkBlockDealItem, DailyBhavRow } from '../src/types/trading.ts';

function makeBhavBar(date: string, close: number, delivPer = 45): Pick<DailyBhavRow, 'date' | 'high' | 'low' | 'close' | 'delivPer'> {
  return {
    date,
    high: close * 1.01,
    low: close * 0.99,
    close,
    delivPer,
  };
}

test('Phase 5: Block/Bulk Deal Validation & NIFTY Relative Strength', async (t) => {
  await t.test('1. never confirms a single block or bulk deal without multi-session repeat or subsequent follow-through', () => {
    const singleLargeBlockDeal: BulkBlockDealItem[] = [
      {
        date: '2026-11-28',
        dealType: 'BLOCK',
        symbol: 'SINGLECO',
        clientName: 'GLOBAL ALPHA FUND',
        buySell: 'BUY',
        quantity: 250000,
        tradePrice: 1000,
        valueCr: 25.0,
        exchange: 'NSE',
        verificationStatus: 'VERIFIED',
      },
    ];

    const evalRes = evaluateBulkBlockConfirmationSection({
      symbol: 'SINGLECO',
      summary: {
        closePrice: 1005,
        avgTurnover20DCr: 30,
        aboveEma21: true,
        deliveryCategory: 'NONE',
        delivQtyRatio: 0.95,
        isT2tSeries: false,
      },
      bhavHistory: [makeBhavBar('2026-11-28', 1005, 35)],
      bulkDeals: singleLargeBlockDeal,
    });

    assert.equal(evalRes.bulkBlockConfirmation.confirmationStatus, 'ACTIVE_WATCH');
    assert.ok(evalRes.bulkBlockConfirmation.confirmationReason.includes('Single-session deal unconfirmed'));
    assert.equal(evalRes.bulkDealRepeatedPrints, 1);

    const summary = getBulkBlock30DSummaryForSymbol(
      'SINGLECO',
      { lastSyncedUtc: '2026-11-28T12:00:00Z', deals: singleLargeBlockDeal },
      '2026-11-28'
    );
    assert.equal(summary.sentimentLabel, 'Single-Session Institutional Print (Unconfirmed)');
    assert.ok(summary.sentimentReason?.includes('requires multi-session repeat or delivery/price follow-through'));
  });

  await t.test('2. same-day multiple tranches do not count as multi-session repeat; multi-session repeat confirms', () => {
    const sameDayTranches: BulkBlockDealItem[] = [
      {
        date: '2026-11-28',
        dealType: 'BLOCK',
        symbol: 'TRANCHECO',
        clientName: 'NOMURA FUND',
        buySell: 'BUY',
        quantity: 100000,
        tradePrice: 1000,
        valueCr: 10.0,
        exchange: 'NSE',
        verificationStatus: 'VERIFIED',
        trancheSeq: 1,
      },
      {
        date: '2026-11-28',
        dealType: 'BLOCK',
        symbol: 'TRANCHECO',
        clientName: 'NOMURA FUND',
        buySell: 'BUY',
        quantity: 120000,
        tradePrice: 1000,
        valueCr: 12.0,
        exchange: 'NSE',
        verificationStatus: 'VERIFIED',
        trancheSeq: 2,
      },
    ];

    const sameDayEval = evaluateBulkBlockConfirmationSection({
      symbol: 'TRANCHECO',
      summary: {
        closePrice: 1010,
        avgTurnover20DCr: 20,
        aboveEma21: true,
        deliveryCategory: 'NONE',
        delivQtyRatio: 0.9,
        isT2tSeries: false,
      },
      bhavHistory: [makeBhavBar('2026-11-28', 1010, 35)],
      bulkDeals: sameDayTranches,
    });
    assert.equal(sameDayEval.bulkDealRepeatedPrints, 1);
    assert.equal(sameDayEval.bulkBlockConfirmation.confirmationStatus, 'ACTIVE_WATCH');

    // Add a second session buy print by the same institutional buyer
    const multiSessionDeals: BulkBlockDealItem[] = [
      ...sameDayTranches,
      {
        date: '2026-11-29',
        dealType: 'BULK',
        symbol: 'TRANCHECO',
        clientName: 'NOMURA FUND',
        buySell: 'BUY',
        quantity: 110000,
        tradePrice: 1020,
        valueCr: 11.22,
        exchange: 'NSE',
        verificationStatus: 'VERIFIED',
      },
    ];

    const multiDayEval = evaluateBulkBlockConfirmationSection({
      symbol: 'TRANCHECO',
      summary: {
        closePrice: 1030,
        avgTurnover20DCr: 20,
        aboveEma21: true,
        deliveryCategory: 'A_AND_B',
        delivQtyRatio: 1.4,
        isT2tSeries: false,
      },
      bhavHistory: [makeBhavBar('2026-11-28', 1010, 40), makeBhavBar('2026-11-29', 1030, 62)],
      bulkDeals: multiSessionDeals,
    });
    assert.equal(multiDayEval.bulkDealRepeatedPrints, 2);
    assert.equal(multiDayEval.bulkBlockConfirmation.confirmationStatus, 'CONFIRMED');
  });

  await t.test('3. single buy deal confirms only when subsequent delivery and price follow-through exist', () => {
    const singleBuy: BulkBlockDealItem[] = [
      {
        date: '2026-11-25',
        dealType: 'BLOCK',
        symbol: 'FOLLOWCO',
        clientName: 'FIDELITY FUND',
        buySell: 'BUY',
        quantity: 200000,
        tradePrice: 500,
        valueCr: 10.0,
        exchange: 'NSE',
        verificationStatus: 'VERIFIED',
      },
    ];

    const evalWithFollowThrough = evaluateBulkBlockConfirmationSection({
      symbol: 'FOLLOWCO',
      summary: {
        closePrice: 525,
        avgTurnover20DCr: 15,
        aboveEma21: true,
        deliveryCategory: 'A_AND_B',
        delivQtyRatio: 1.5,
        isT2tSeries: false,
      },
      bhavHistory: [
        makeBhavBar('2026-11-25', 502, 48),
        makeBhavBar('2026-11-26', 515, 62),
        makeBhavBar('2026-11-27', 525, 65),
      ],
      bulkDeals: singleBuy,
    });

    assert.equal(evalWithFollowThrough.bulkBlockConfirmation.confirmationStatus, 'CONFIRMED');
    assert.ok(
      evalWithFollowThrough.bulkBlockConfirmation.confirmationReason.includes('Post-deal delivery & price follow-through verified')
    );
  });

  await t.test('4. marks missing participant or deal fields as UNKNOWN / UNVERIFIED and prevents duplicate double-counting', () => {
    const csvWithMissingFields = [
      '"Date","Symbol","Security Name","Client Name","Buy / Sell","Quantity Traded","Trade Price / Wght. Avg. Price","Remarks"',
      '"28-NOV-2026","MISSINGCO","Missing Corp","","BUY","50,000","200.00","-"',
      '"28-NOV-2026","MISSINGCO","Missing Corp","NA","BUY","50,000","200.00","-"',
      '"28-NOV-2026","MISSINGCO","Missing Corp","GENUINE FUND","","50,000","200.00","-"',
      '"28-NOV-2026","MISSINGCO","Missing Corp","GENUINE FUND","BUY","50,000","0","-"',
      '"28-NOV-2026","MISSINGCO","Missing Corp","VALID BUYER","BUY","100,000","200.00","DEAL123"',
    ].join('\n');

    const parsed = parseNseDealsCsv(csvWithMissingFields, 'BULK');
    assert.equal(parsed.length, 5);

    assert.equal(parsed[0].clientName, 'UNKNOWN');
    assert.equal(parsed[0].verificationStatus, 'UNVERIFIED');
    assert.equal(parsed[1].clientName, 'UNKNOWN');
    assert.equal(parsed[1].verificationStatus, 'UNVERIFIED');
    assert.equal(parsed[2].buySell, 'UNVERIFIED');
    assert.equal(parsed[2].verificationStatus, 'UNVERIFIED');
    assert.equal(parsed[3].verificationStatus, 'UNVERIFIED');
    assert.equal(parsed[4].verificationStatus, 'VERIFIED');

    // Cross-listed BLOCK duplicate with same dealId or exact print attributes must not double-count
    const duplicateBlock: BulkBlockDealItem = {
      date: '2026-11-28',
      dealType: 'BLOCK',
      symbol: 'MISSINGCO',
      clientName: 'VALID BUYER',
      buySell: 'BUY',
      quantity: 100000,
      tradePrice: 200,
      valueCr: 2.0,
      exchange: 'NSE',
      verificationStatus: 'VERIFIED',
      dealId: 'DEAL123',
    };

    const merged = mergeAndDeduplicateBulkBlockDeals(parsed, [duplicateBlock], '2026-11-29');
    const verifiedValid = merged.filter((d) => d.clientName === 'VALID BUYER');
    assert.equal(verifiedValid.length, 1);
    assert.equal(verifiedValid[0].dealType, 'BLOCK');

    const summary = getBulkBlock30DSummaryForSymbol(
      'MISSINGCO',
      { lastSyncedUtc: '2026-11-29T00:00:00Z', deals: merged },
      '2026-11-29'
    );
    assert.equal(summary.buyCount, 1);
    assert.equal(summary.buyValueCr, 2.0);
    assert.equal(summary.unverifiedCount, 4);
  });

  await t.test('5. calculates NIFTY relative strength only with verified data and returns NOT AVAILABLE when missing', () => {
    const stockCloses = Array.from({ length: 21 }, (_, idx) => 100 + idx * 0.5); // 100 -> 110 (+10%)

    // Verified NIFTY +2.5% -> RS = +7.50% (OUTPERFORMING)
    const outperform = computeNiftyRelativeStrength({
      stockCloses,
      niftyReturn1mPct: 2.5,
    });
    assert.equal(outperform.available, true);
    assert.equal(outperform.stockReturn1mPct, 10);
    assert.equal(outperform.niftyReturn1mPct, 2.5);
    assert.equal(outperform.relativeStrength, 7.5);
    assert.equal(outperform.statusLabel, 'OUTPERFORMING');

    // Verified NIFTY +14.0% -> RS = -4.00% (UNDERPERFORMING)
    const underperform = computeNiftyRelativeStrength({
      stockCloses,
      niftyReturn1mPct: 14.0,
    });
    assert.equal(underperform.available, true);
    assert.equal(underperform.relativeStrength, -4);
    assert.equal(underperform.statusLabel, 'UNDERPERFORMING');

    // Missing NIFTY benchmark data -> explicitly NOT AVAILABLE, never fabricated 0
    const missingNifty = computeNiftyRelativeStrength({
      stockCloses,
      niftyReturn1mPct: null,
    });
    assert.equal(missingNifty.available, false);
    assert.equal(missingNifty.relativeStrength, null);
    assert.equal(missingNifty.statusLabel, 'NOT AVAILABLE');
    assert.ok(missingNifty.detail.includes('NOT AVAILABLE'));

    // Insufficient stock closes -> explicitly NOT AVAILABLE
    const shortHistory = computeNiftyRelativeStrength({
      stockCloses: [100, 102, 105],
      niftyReturn1mPct: 2.0,
    });
    assert.equal(shortHistory.available, false);
    assert.equal(shortHistory.relativeStrength, null);
    assert.equal(shortHistory.statusLabel, 'NOT AVAILABLE');
  });
});
