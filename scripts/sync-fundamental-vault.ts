import 'dotenv/config';
import { refreshFundamentalsBatch } from '../server/liveFetcher.ts';
import { NsePipelineEngine } from '../server/nsePipeline.ts';
import {
  auditAndQuarantineYahooOverrides,
  DEFAULT_LIQUID_MIN_TURNOVER_CR,
  fetchScreenerBulkScreenSeed,
  syncOfficialResultCalendarBatch,
} from '../server/fundamentalVault.ts';

function parseNumericFlag(args: string[], prefix: string, fallback: number): number {
  const hit = args.find((a) => a.startsWith(prefix));
  if (!hit) return fallback;
  const val = Number(hit.slice(prefix.length));
  return Number.isFinite(val) && val >= 0 ? val : fallback;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const seedOnly = args.includes('--seed-only');
  const calendarOnly = args.includes('--calendar-only');
  const quarantineYahoo = args.includes('--quarantine-yahoo');
  const minTurnoverCr = parseNumericFlag(
    args,
    '--min-turnover=',
    DEFAULT_LIQUID_MIN_TURNOVER_CR
  );
  const maxPages = parseNumericFlag(args, '--max-pages=', 20);
  const lookaheadDays = parseNumericFlag(args, '--lookahead-days=', 60);
  const deepLimit =
    seedOnly || calendarOnly ? 0 : parseNumericFlag(args, '--deep-limit=', 40);

  const quarantine = await auditAndQuarantineYahooOverrides({
    applyQuarantine: quarantineYahoo,
  });

  if (calendarOnly) {
    const calendarResult = await syncOfficialResultCalendarBatch({
      lookaheadDays,
    });
    console.log(
      JSON.stringify(
        {
          mode: 'calendar-only',
          quarantine,
          calendarResult,
        },
        null,
        2
      )
    );
    return;
  }

  const pipeline = new NsePipelineEngine({ asOfEodClosed: true });
  const liquidUniverse = pipeline.getLiquidSwingUniverse({ minAvgTurnoverCr: minTurnoverCr });
  const targetSymbols = new Set(liquidUniverse.map((r) => r.symbol));

  const bulkSeed = await fetchScreenerBulkScreenSeed({
    maxPages,
    targetSymbols,
  });

  const calendarResult = seedOnly
    ? null
    : await syncOfficialResultCalendarBatch({ lookaheadDays });

  await pipeline.refreshFundamentalsAndCatalystsAsync();

  let deepBatchSummary: Record<string, unknown> | null = null;
  if (deepLimit > 0) {
    const targets = pipeline.getLiquidSwingVaultTargets({
      scope: 'MISSING_OR_DEEP_PENDING',
      minAvgTurnoverCr: minTurnoverCr,
      limit: deepLimit,
    });
    if (targets.length > 0) {
      const batchRes = await refreshFundamentalsBatch(
        targets,
        pipeline.getXbrlBySymbolMap(),
        undefined,
        {
          isEligible: (sym) =>
            pipeline.isSymbolEligibleForLiquidVault(sym, minTurnoverCr),
        }
      );
      deepBatchSummary = {
        targetsRequested: targets.length,
        ...batchRes,
      };
      await pipeline.refreshFundamentalsAndCatalystsAsync();
    } else {
      deepBatchSummary = { targetsRequested: 0, message: 'All liquid vault targets already synced.' };
    }
  }

  const vaultSummary = pipeline.getFundamentalVaultSummary({
    minTurnoverCr,
    limit: 10,
  });

  console.log(
    JSON.stringify(
      {
        mode: seedOnly ? 'seed-only' : 'full-vault-sync',
        minTurnoverCr,
        liquidUniverseCount: liquidUniverse.length,
        quarantine,
        bulkSeed: {
          pagesFetched: bulkSeed.pagesFetched,
          totalRowsParsed: bulkSeed.totalRowsParsed,
          matchedTargetCount: bulkSeed.matchedTargetCount,
          cacheEnrichedCount: bulkSeed.cacheEnrichedCount,
          warnings: bulkSeed.warnings,
        },
        calendarResult,
        deepBatch: deepBatchSummary,
        vaultTotals: {
          strongPassCount: vaultSummary.strongPassCount,
          watchPartialCount: vaultSummary.watchPartialCount,
          failWeakCount: vaultSummary.failWeakCount,
          unverifiedBlockedCount: vaultSummary.unverifiedBlockedCount,
          officialResultDatesCount: vaultSummary.officialResultDatesCount,
          estimatedResultDatesCount: vaultSummary.estimatedResultDatesCount,
        },
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error('Fundamental Vault sync failed:', err);
  process.exit(1);
});
