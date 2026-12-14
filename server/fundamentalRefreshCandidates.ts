import type { InstitutionalFootprintRecord } from '../src/types/institutionalFootprint.ts';
import { isDeliveryABCategory } from './funnelClassifier.ts';

/**
 * Select a small, technically qualified refresh queue before official fundamentals
 * are complete. This is a data-refresh queue only; final allocation continues to
 * use selectAndAllocateFinalCandidates and its unchanged fundamental gates.
 */
export function selectFundamentalRefreshCandidates(
  records: readonly InstitutionalFootprintRecord[],
  isEligibleForFundamentalAudit: (symbol: string) => boolean,
  limit = 4
): InstitutionalFootprintRecord[] {
  const maxCandidates = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 4;
  if (maxCandidates === 0) return [];

  const technicalScore = (record: InstitutionalFootprintRecord): number =>
    record.subScores.liquidity +
    record.subScores.priceStructure +
    record.subScores.volumeConfirmation +
    record.subScores.accumulation +
    record.subScores.bigPlayer +
    record.subScores.relativeStrength +
    record.subScores.breakoutConfirmation;

  return records
    .filter((record) => {
      const scoreWithoutFundamentals = technicalScore(record);
      return (
        !record.vetoTriggered &&
        record.actionableBucket !== 'DISTRIBUTION_TRAP' &&
        isDeliveryABCategory(record.deliveryEligibility.category) &&
        record.priceStructure.priceStructureScore.value !== null &&
        record.breakoutConfirmation.confirmationScore.value !== null &&
        record.riskRewardRatio >= 2.0 &&
        record.positionQuantity > 0 &&
        record.estimatedCapitalRequired > 0 &&
        // Final score threshold is 65 and the fundamental component contributes at most 10.
        // 55 is therefore the lowest technical subtotal that can still reach the unchanged gate.
        scoreWithoutFundamentals >= 55 &&
        isEligibleForFundamentalAudit(record.symbol)
      );
    })
    .sort((a, b) =>
      technicalScore(b) - technicalScore(a) ||
      b.total100Score - a.total100Score ||
      a.symbol.localeCompare(b.symbol)
    )
    .slice(0, maxCandidates);
}
