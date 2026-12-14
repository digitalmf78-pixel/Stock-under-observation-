import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildRecommendedCandidatePool } from './swingBotEngine.ts';
import type { ScreenerRow } from '../src/types/trading.ts';

function makeRow(symbol: string, overrides: Record<string, unknown> = {}): ScreenerRow {
  return {
    symbol,
    providerSector: 'Banking',
    liquidityPass: true,
    fundamentalPassCount: 4,
    fundamentalFreshness: 'LATEST',
    deliveryCategory: 'A_ONLY',
    fundamentalVerified: true,
    swingTier: 'TIER_1_READY',
    uTurnStatus: 'ACTIVE_TRIGGER',
    isT2tSeries: false,
    uTurnBasis: 'EPS_PE',
    avgDeliv5D: 60,
    rvol: 1.5,
    ...overrides,
  } as unknown as ScreenerRow;
}

test('recommended candidate replay helper preserves cumulative gate membership and pre-score ordering', () => {
  const rows = [
    makeRow('PASS_TOP'),
    makeRow('PASS_SECOND', { fundamentalVerified: false, swingTier: 'TIER_2_ACCUMULATION', avgDeliv5D: 50, rvol: 1 }),
    makeRow('FAIL_LIQUIDITY', { liquidityPass: false }),
    makeRow('FAIL_FUNDAMENTAL', { fundamentalPassCount: 3 }),
    makeRow('FAIL_FRESHNESS', { fundamentalFreshness: 'STALE' }),
    makeRow('FAIL_DELIVERY', { deliveryCategory: 'B_ONLY' }),
  ];
  const overview = { sectorSentiment: [{ sector: 'Banking' }, { sector: 'IT' }, { sector: 'Pharma' }] } as ReturnType<
    Parameters<typeof buildRecommendedCandidatePool>[0]['overview'] extends never ? never : () => never
  >;

  const result = buildRecommendedCandidatePool({ allRows: rows, overview });

  assert.deepEqual(result.stageCounts, {
    universe: 6,
    liquidityPass: 5,
    fundamentalPass: 4,
    freshnessPass: 3,
    deliveryABPass: 2,
    preScorePool: 2,
    top20: 2,
  });
  assert.deepEqual(result.stageSymbols.top20, ['PASS_TOP', 'PASS_SECOND']);
  assert.equal(result.scoredPool[0].preScore, 130);
  assert.equal(result.scoredPool[1].preScore, 60);
});
