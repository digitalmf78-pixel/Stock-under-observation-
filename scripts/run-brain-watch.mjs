import 'dotenv/config';
import { pathToFileURL } from 'node:url';
import { nsePipeline } from '../server/nsePipeline.ts';
import { runSilentBrainCoordinator } from '../server/brainCoordinator.ts';
import { isBrainWatchSuccessful } from '../server/brainWatchStatus.ts';

export async function runBrainWatchCli(args = process.argv.slice(2)) {
  const force = args.includes('--force') || process.env.BRAIN_WATCH_FORCE === 'true';
  const refreshRiskWatch = args.includes('--refresh-risk-watch');
  const cycleArg = args.find((arg) => arg.startsWith('--cycle='))?.slice('--cycle='.length)?.toUpperCase();
  const cycleType = refreshRiskWatch ? 'RISK_REFRESH' : cycleArg === 'MORNING' ? 'MORNING' : 'EOD';
  const sendTelegram = !refreshRiskWatch && !args.includes('--no-telegram');
  const hasGeminiKey = Boolean(process.env.GEMINI_API_KEY?.trim());
  const hasTelegramConfig = Boolean(
    process.env.TELEGRAM_BOT_TOKEN?.trim() && process.env.TELEGRAM_CHAT_ID?.trim()
  );

  try {
    await nsePipeline.ensureLoadedAsync();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const summary = {
      status: 'SKIPPED_PIPELINE_UNAVAILABLE',
      message: `Pipeline warm-up skipped safely: ${message}`,
      hasGeminiKey,
      hasTelegramConfig,
    };
    console.log(JSON.stringify(summary, null, 2));
    return summary;
  }

  const overview = nsePipeline.getOverview();
  if (!overview.latestSessionDate || overview.sessionsLoaded === 0) {
    const summary = {
      status: 'SKIPPED_NO_MARKET_DATA',
      message: 'No cached Bhavcopy sessions loaded; Silent Brain watch no-op.',
      hasGeminiKey,
      hasTelegramConfig,
    };
    console.log(JSON.stringify(summary, null, 2));
    return summary;
  }

  const brief = await runSilentBrainCoordinator({
    force,
    sendTelegram,
    refreshRiskWatch,
    cycleType,
  });

  const summary = {
    status: 'OK',
    sessionDate: brief.lastProcessedSessionDate,
    cycleType: brief.cycleType,
    reportWindowStartUtc: brief.reportWindowStartUtc,
    reportWindowEndUtc: brief.reportWindowEndUtc,
    marketRegime: brief.marketRegime,
    synthesisMode: brief.synthesisMode,
    hasGeminiKey,
    hasTelegramConfig,
    telegramDigestSent: brief.telegramDigestSent,
    lastTelegramDigestSessionDate: brief.lastTelegramDigestSessionDate,
    anomaliesCount: brief.anomalies.length,
    strategyDiscoveryActivated: brief.departments.strategyDiscoveryDesk?.activated ?? false,
    proposedStrategies: (brief.departments.strategyDiscoveryDesk?.proposedStrategies ?? []).map(
      (s) => ({
        id: s.id,
        status: s.status,
        sampleSize: s.sampleSize,
        winRatePct: s.winRatePct,
      })
    ),
  };

  console.log(JSON.stringify(summary, null, 2));
  return summary;
}

const isDirectExecution =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectExecution) {
  runBrainWatchCli()
    .then((summary) => {
      if (!isBrainWatchSuccessful(summary)) {
        console.error(`Brain Watch did not complete: ${summary.status}`);
        process.exitCode = 1;
      }
    })
    .catch((err) => {
      console.error('Brain watch execution failed:', err);
      process.exitCode = 1;
    });
}
