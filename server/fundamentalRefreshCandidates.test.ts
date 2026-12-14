import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { InstitutionalFootprintRecord } from '../src/types/institutionalFootprint.ts';
import { selectFundamentalRefreshCandidates } from './fundamentalRefreshCandidates.ts';

function record(
  symbol: string,
  overrides: Record<string, unknown> = {}
): InstitutionalFootprintRecord {
  return {
    symbol,
    deliveryEligibility: { category: 'A_ONLY' },
    actionableBucket: 'WAIT_FOR_DATA',
    priceStructure: { priceStructureScore: { value: 1 } },
    breakoutConfirmation: { confirmationScore: { value: 1 } },
    riskRewardRatio: 2,
    positionQuantity: 1,
    estimatedCapitalRequired: 1000,
    vetoTriggered: false,
    total100Score: 55,
    subScores: {
      liquidity: 10,
      priceStructure: 10,
      volumeConfirmation: 10,
      accumulation: 10,
      bigPlayer: 5,
      relativeStrength: 5,
      breakoutConfirmation: 5,
      riskFundamentals: 0,
    },
    riskFundamentals: {
      fundamentalCoverage: { value: 'WAIT_FOR_DATA' },
      riskFundamentalsScore: { value: 0 },
    },
    ...overrides,
  } as unknown as InstitutionalFootprintRecord;
}

describe('fundamental refresh candidate queue', () => {
  it('queues a technically qualified candidate before fundamentals are complete', () => {
    const candidate = record('TEST');
    const selected = selectFundamentalRefreshCandidates([candidate], () => true);
    assert.deepEqual(selected.map((item) => item.symbol), ['TEST']);
    assert.equal(candidate.riskFundamentals.fundamentalCoverage.value, 'WAIT_FOR_DATA');
    assert.equal(candidate.riskFundamentals.riskFundamentalsScore.value, 0);
  });

  it('does not queue candidates that cannot reach the unchanged 65-point gate', () => {
    const belowReachableFloor = record('LOW', {
      subScores: {
        liquidity: 10,
        priceStructure: 10,
        volumeConfirmation: 10,
        accumulation: 10,
        bigPlayer: 5,
        relativeStrength: 5,
        breakoutConfirmation: 4,
        riskFundamentals: 0,
      },
    });
    assert.deepEqual(selectFundamentalRefreshCandidates([belowReachableFloor], () => true), []);
  });

  it('retains the existing delivery, veto, risk/reward, technical-evidence, and tier gates', () => {
    const rejected = [
      record('VETO', { vetoTriggered: true }),
      record('NO_AB', { deliveryEligibility: { category: 'NONE' } }),
      record('BAD_RR', { riskRewardRatio: 1.9 }),
      record('NO_QTY', { positionQuantity: 0 }),
      record('NO_CAPITAL', { estimatedCapitalRequired: 0 }),
      record('NO_PRICE', { priceStructure: { priceStructureScore: { value: null } } }),
      record('NO_BREAKOUT', { breakoutConfirmation: { confirmationScore: { value: null } } }),
      record('NOT_TIERED', {}),
      record('TRAP', { actionableBucket: 'DISTRIBUTION_TRAP' }),
    ];
    assert.deepEqual(
      selectFundamentalRefreshCandidates(rejected, (symbol) => symbol !== 'NOT_TIERED'),
      []
    );
  });

  it('uses technical subtotal ranking and caps the refresh queue at four', () => {
    const candidates = [55, 58, 61, 64, 67].map((score, index) => {
      const base = record(`SYM${index}`);
      const technical = {
        liquidity: score,
        priceStructure: 0,
        volumeConfirmation: 0,
        accumulation: 0,
        bigPlayer: 0,
        relativeStrength: 0,
        breakoutConfirmation: 0,
        riskFundamentals: 0,
      };
      return { ...base, subScores: technical, total100Score: score } as InstitutionalFootprintRecord;
    });
    const selected = selectFundamentalRefreshCandidates(candidates, () => true, 4);
    assert.deepEqual(selected.map((item) => item.symbol), ['SYM4', 'SYM3', 'SYM2', 'SYM1']);
  });

  it('returns no candidates for a zero limit', () => {
    assert.deepEqual(selectFundamentalRefreshCandidates([record('TEST')], () => true, 0), []);
  });
});
