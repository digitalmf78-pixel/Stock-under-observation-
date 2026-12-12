import { requireCompleteBhavcopyRetention } from '../server/bhavcopyArchiveRetention.ts';
import {
  auditBhavcopyArchiveContinuity,
  pruneBhavcopyArchiveToLatestSessions,
  syncLatestBhavcopiesCatchup,
} from '../server/liveFetcher.ts';

const MAX_ATTEMPTS = 4;
const RETRY_DELAY_MS = 5 * 60 * 1000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main(): Promise<void> {
  let lastResult: Awaited<ReturnType<typeof syncLatestBhavcopiesCatchup>> | null = null;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    lastResult = await syncLatestBhavcopiesCatchup(45, { minSessions: 200 });
    const audit = auditBhavcopyArchiveContinuity({
      minSessions: 200,
      recentLookbackCalendarDays: 45,
      useValidationCache: false,
    });

    console.log(
      JSON.stringify(
        {
          attempt,
          latestCachedDate: lastResult.latestCachedDate,
          latestExpectedEodDate: lastResult.latestExpectedEodDate,
          downloadedDates: lastResult.downloadedDates,
          repairedDates: lastResult.repairedDates,
          unavailableDates: lastResult.unavailableDates,
          downloadErrors: lastResult.downloadErrors,
          validatedFileCount: audit.validatedFileCount,
          recentHistoryComplete: audit.recentHistoryComplete,
          recentMissingSessionDates: audit.recentMissingSessionDates,
          invalidFiles: audit.invalidFiles.map((file) => file.filename),
        },
        null,
        2
      )
    );

    if (audit.recentHistoryComplete) {
      const retention = pruneBhavcopyArchiveToLatestSessions({ targetSessions: 220 });
      console.log(JSON.stringify({ retention }, null, 2));
      try {
        requireCompleteBhavcopyRetention(retention, 220);
        console.log(lastResult.message);
        return;
      } catch (error) {
        if (attempt === MAX_ATTEMPTS) throw error;
        console.warn(
          `Bhavcopy archive retention is not complete yet; retrying in ${RETRY_DELAY_MS / 60000} minutes. ${error instanceof Error ? error.message : 'Retention incomplete.'}`
        );
        await sleep(RETRY_DELAY_MS);
        continue;
      }
    }

    if (attempt < MAX_ATTEMPTS) {
      console.warn(
        `NSE archive is not complete yet; retrying in ${RETRY_DELAY_MS / 60000} minutes.`
      );
      await sleep(RETRY_DELAY_MS);
    }
  }

  throw new Error(
    `Bhavcopy archive did not reach complete recent-session continuity after ${MAX_ATTEMPTS} attempts. Latest cached: ${lastResult?.latestCachedDate || 'none'}; expected: ${lastResult?.latestExpectedEodDate || 'unknown'}.`
  );
}

main().catch((error: unknown) => {
  console.error('Bhavcopy archive sync failed:', error);
  process.exitCode = 1;
});
