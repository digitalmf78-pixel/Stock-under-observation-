import 'dotenv/config';
import path from 'node:path';
import { atomicWriteJsonSync, readJsonSafe } from '../server/filePersistence.ts';
import { needsFundamentalRefresh, selectWeekdayTargets } from '../server/weekdayFundamentals.ts';
import { refreshFundamentalsBatch } from '../server/liveFetcher.ts';
import { loadFundamentalDeepAttempts, recordFundamentalDeepAttempts, selectFundamentalDeepTargets } from '../server/fundamentalDeepQueue.ts';
import { NsePipelineEngine } from '../server/nsePipeline.ts';
import {
  auditAndQuarantineYahooOverrides,
  DEFAULT_LIQUID_MIN_TURNOVER_CR,
  fetchScreenerBulkScreenSeed,
  syncOfficialResultCalendarBatch,
  updateVaultSyncMeta,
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
  await pipeline.ensureLoadedAsync();
  if (args.includes('--weekday-shortlist')) {
    const calendarResult = await syncOfficialResultCalendarBatch({ lookaheadDays });
    const { latestDate, rows, sessionDates } = pipeline.getScreenerSessionMeta();
    if (!latestDate || !rows.length) throw new Error('No EOD screener session available for fundamentals');
    const liquid = pipeline.getLiquidSwingUniverse({ minAvgTurnoverCr: minTurnoverCr });
    const tiers = pipeline.getT1T2SnapshotForDate(latestDate).map(row => row.symbol);
    const eligible = new Set([...tiers, ...liquid.map(row => row.symbol)]);
    // Keep recent shortlisted names at the front of the initial backfill while still eligible.
    const snapshots = readJsonSafe<{ snapshotsByDate?: Record<string, { symbol: string }[]> }>(
      path.join('data', 'research', 't1_t2_daily_snapshots.json'), {});
    for (const date of sessionDates.filter(date => date <= latestDate).slice(-5).reverse()) {
      for (const row of snapshots.snapshotsByDate?.[date] ?? []) {
        if (eligible.has(row.symbol)) tiers.push(row.symbol);
      }
    }
    const attemptPath = path.join('data', 'research', 'weekday_fundamental_attempts.json');
    const attempts = readJsonSafe<Record<string, string>>(attemptPath, {}, { throwOnCorruptWithoutBackup: true });
    const filings = pipeline.getXbrlBySymbolMap();
    const profiles = pipeline.getFundamentalsMap();
    const targets = selectWeekdayTargets(tiers, liquid.map(row => row.symbol),
      sym => needsFundamentalRefresh(profiles.get(sym), filings.get(sym) ?? []),
      attempts, latestDate, Math.floor(deepLimit));
    for (let offset = 0; offset < targets.length; offset += 2) {
      const batch = targets.slice(offset, offset + 2);
      const result = await refreshFundamentalsBatch(batch, filings, false, { isEligible: sym => eligible.has(sym) });
      for (const sym of batch) attempts[sym] = latestDate;
      atomicWriteJsonSync(attemptPath, attempts);
      console.log(JSON.stringify({ latestDate, ...result }));
    }
    if (targets.length) await pipeline.refreshFundamentalsAndCatalystsAsync();
    const updated = pipeline.getFundamentalsMap();
    console.log(JSON.stringify({ latestDate, calendarResult, eligible: eligible.size,
      results: targets.map(symbol => {
        const profile = updated.get(symbol);
        return { symbol, quarterlyPeriods: profile?.quarterlyHistory?.map(q => q.period) ?? [],
          checks: (profile?.checks ?? []).map(c => ({ key: c.key, status: c.status, period: c.period })) };
      }) }, null, 2));
    return;
  }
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
    const candidates = pipeline.getLiquidSwingVaultTargets({
      scope: 'MISSING_OR_DEEP_PENDING',
      minAvgTurnoverCr: minTurnoverCr,
    });
    const attempts = loadFundamentalDeepAttempts();
    const targets = selectFundamentalDeepTargets(candidates, attempts, deepLimit);
    if (targets.length > 0) {
      const succeeded: string[] = [];
      const failed: Array<{ symbol: string; error: string }> = [];
      // Checkpoint every 25 symbols so a cancelled/expired run resumes with untouched names first.
      for (let offset = 0; offset < targets.length; offset += 25) {
        const batch = targets.slice(offset, offset + 25);
        const batchRes = await refreshFundamentalsBatch(
          batch,
          pipeline.getXbrlBySymbolMap(),
          undefined,
          {
            isEligible: (sym) =>
              pipeline.isSymbolEligibleForLiquidVault(sym, minTurnoverCr),
          }
        );
        succeeded.push(...batchRes.succeeded);
        failed.push(...batchRes.failed);
        await recordFundamentalDeepAttempts(batch);
        console.log(JSON.stringify({ deepChunk: offset / 25 + 1, targetsInChunk: batch.length, ...batchRes }));
      }
      deepBatchSummary = { targetsRequested: targets.length, succeeded, failed };
      await pipeline.refreshFundamentalsAndCatalystsAsync();
      await updateVaultSyncMeta({ lastDeepVaultSyncAtUtc: new Date().toISOString() });
    } else {
      deepBatchSummary = { targetsRequested: 0, candidateCount: candidates.length, message: 'No liquid vault targets currently require deep refresh.' };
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
