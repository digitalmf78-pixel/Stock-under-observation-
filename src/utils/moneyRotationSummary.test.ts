import assert from 'node:assert/strict';
import test from 'node:test';
import { buildMoneyRotationSummary } from './moneyRotationSummary.ts';
import type { SectorSentimentItem } from '../types/trading.ts';

function makeSector(overrides: Partial<SectorSentimentItem>): SectorSentimentItem {
  return {
    sector: 'IT',
    stockCount: 10,
    liquidCount: 8,
    advancers: 6,
    decliners: 4,
    breadthPct: 60,
    avgChangePct: 1.1,
    avg5dReturnPct: 2.5,
    prior5dReturnPct: 0.8,
    weeklyMomentumShiftPct: 1.7,
    avgDeliveryPct: 54,
    deliveryShiftPp: 1.5,
    avgRvol: 1.4,
    delivExpandingUp: 4,
    delivExpandingDown: 1,
    aboveEma21Pct: 65,
    tier1Count: 2,
    tier2Count: 2,
    rotationScore: 68,
    regime: 'LEADING',
    bulkNetCr30D: 45,
    bulkDealsCount30D: 2,
    fiiDiiRisingStocksCount: 3,
    topInflowStocks: [
      {
        symbol: 'INFY',
        companyName: 'Infosys Ltd',
        closePrice: 1620,
        changePct: 1.8,
        ret5dPct: 4.2,
        delivPer: 64,
        rvol: 1.7,
        swingTier: 'TIER_1_READY',
        deliveryCategory: 'A_AND_B',
        bulkNetCr30D: 45,
        fiiDiiRising: true,
      },
    ],
    topOutflowStocks: [],
    ...overrides,
  };
}

test('buildMoneyRotationSummary identifies leader, fresh cash rotation sector, outflow sector, stocks, and FII/DII verdict', () => {
  const sectors: SectorSentimentItem[] = [
    makeSector({
      sector: 'IT Services',
      rotationScore: 72,
      regime: 'LEADING',
      avg5dReturnPct: 4.5,
      deliveryShiftPp: 1.2,
    }),
    makeSector({
      sector: 'Capital Goods',
      rotationScore: 58,
      regime: 'IMPROVING',
      avg5dReturnPct: 3.1,
      weeklyMomentumShiftPct: 3.8,
      deliveryShiftPp: 3.4,
      topInflowStocks: [
        {
          symbol: 'SIEMENS',
          companyName: 'Siemens Ltd',
          closePrice: 7100,
          changePct: 2.1,
          ret5dPct: 5.4,
          delivPer: 66,
          rvol: 1.9,
          swingTier: 'TIER_1_READY',
          deliveryCategory: 'A_AND_B',
          bulkNetCr30D: 120,
          fiiDiiRising: true,
        },
      ],
    }),
    makeSector({
      sector: 'Media & Entertainment',
      rotationScore: 31,
      regime: 'LAGGING',
      avg5dReturnPct: -4.2,
      weeklyMomentumShiftPct: -3.1,
      deliveryShiftPp: -2.8,
      bulkNetCr30D: -35,
      fiiDiiRisingStocksCount: 0,
      topInflowStocks: [],
      topOutflowStocks: [
        {
          symbol: 'ZEEL',
          companyName: 'Zee Entertainment',
          closePrice: 120,
          changePct: -2.4,
          ret5dPct: -6.5,
          delivPer: 38,
          rvol: 1.5,
          swingTier: 'NONE',
          deliveryCategory: 'NONE',
          bulkNetCr30D: -35,
          fiiDiiRising: false,
        },
      ],
    }),
  ];

  const summary = buildMoneyRotationSummary({
    sectors,
    fiiDiiDaily: {
      available: true,
      fiiNetCr: -950,
      diiNetCr: 1420,
      status: 'OK',
      source: 'NSE fiidiiTradeReact',
      note: 'FII Net -950 · DII Net +1420',
    },
    fiiLongShortRatio: {
      available: true,
      value: 1.25,
      status: 'OK',
      source: 'NSE FAO',
      note: 'Long 55.6% (1.25x)',
    },
  });

  assert.equal(summary.weeklyLeader?.sector, 'IT Services');
  assert.equal(summary.freshCashSector?.sector, 'Capital Goods');
  assert.equal(summary.outflowSectors[0]?.sector, 'Media & Entertainment');
  assert.equal(summary.outflowSectors[0]?.stocks[0]?.symbol, 'ZEEL');
  assert.equal(summary.fiiDii.verdict, 'DII_ABSORBING');
  assert.match(summary.weeklyCaptionHeadline, /IT Services/);
  assert.match(summary.weeklyCaptionHeadline, /Capital Goods/);
  assert.match(summary.weeklyCaptionDetail, /SIEMENS/);
  assert.match(summary.weeklyCaptionDetail, /Media & Entertainment/);
});
