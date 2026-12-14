import { createHash } from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import dns from 'node:dns';
import dnsPromises from 'node:dns/promises';

const blockedNetworkRequests: string[] = [];
const denyNetwork = (kind: string, args: unknown[]): never => {
  const target = args.map((value) => {
    if (typeof value === 'string') return value;
    if (value && typeof value === 'object' && 'url' in value) return String((value as { url: unknown }).url);
    return '[request]';
  }).join(' ');
  blockedNetworkRequests.push(`${kind}: ${target}`);
  throw new Error(`Offline replay blocked outbound network request: ${kind}`);
};

globalThis.fetch = (async (...args: Parameters<typeof fetch>) =>
  denyNetwork('fetch', args as unknown[])) as typeof fetch;

(http as unknown as { request: (...args: unknown[]) => unknown }).request =
  (...args) => denyNetwork('http.request', args);
(https as unknown as { request: (...args: unknown[]) => unknown }).request =
  (...args) => denyNetwork('https.request', args);
(net as unknown as { connect: (...args: unknown[]) => unknown }).connect =
  (...args) => denyNetwork('net.connect', args);
(tls as unknown as { connect: (...args: unknown[]) => unknown }).connect =
  (...args) => denyNetwork('tls.connect', args);

(net.Socket.prototype as unknown as { connect: (...args: unknown[]) => unknown }).connect =
  (...args) => denyNetwork('net.Socket.connect', args);
(dns as unknown as { lookup: (...args: unknown[]) => unknown }).lookup =
  (...args) => denyNetwork('dns.lookup', args);
(dnsPromises as unknown as { lookup: (...args: unknown[]) => unknown }).lookup =
  (...args) => denyNetwork('dns.promises.lookup', args);
for (const method of ['resolve', 'resolve4', 'resolve6', 'resolveCname', 'resolveMx', 'resolveTxt', 'reverse'] as const) {
  (dns as unknown as Record<string, (...args: unknown[]) => unknown>)[method] =
    (...args) => denyNetwork(`dns.${method}`, args);
}

try {
  const mode = process.env.MODULE12_REPLAY_MODE;
  if (mode !== 'selected' && mode !== 'mixed') throw new Error('Invalid replay mode.');
  const referenceIsoDate = process.env.MODULE12_REPLAY_REFERENCE_DATE || '2026-12-11';

  const [{ NsePipelineEngine }, { buildRecommendedCandidatePool }] = await Promise.all([
    import('../../server/nsePipeline.ts'),
    import('../../server/swingBotEngine.ts'),
  ]);

  const engine = new NsePipelineEngine({
    rootDir: process.cwd(),
    referenceIsoDate,
    asOfEodClosed: true,
    replaySeriesMode: mode,
  });
  const allRows = engine.getAllScreenerRows();
  const overview = engine.getOverview();
  const pool = buildRecommendedCandidatePool({ allRows, overview });
  const health = engine.getBhavcopyHealthReport();

  const deterministicOutput = {
    mode,
    referenceIsoDate,
    bundleId: process.env.MODULE12_REPLAY_BUNDLE_ID || '',
    universeCount: allRows.length,
    stageCounts: pool.stageCounts,
    stageSymbols: pool.stageSymbols,
    scoredCandidates: pool.scoredPool.map(({ row, preScore }) => ({
      symbol: row.symbol,
      preScore,
      tier: row.swingTier,
      deliveryCategory: row.deliveryCategory,
      rvol: row.rvol,
      avgDeliv5D: row.avgDeliv5D,
    })),
    health: {
      dataContinuityStatus: health.dataContinuityStatus,
      filenameCount: health.filenameCount,
      validatedFileCount: health.validatedFileCount,
      expectedTradingSessionCount: health.expectedTradingSessionCount,
      missingSessionCount: health.missingSessionCount,
      latestValidatedEodDate: health.latestValidatedEodDate,
      latestExpectedEodDate: health.latestExpectedEodDate,
    },
    networkAttempts: blockedNetworkRequests,
  };
  const digest = createHash('sha256').update(JSON.stringify(deterministicOutput)).digest('hex');
  process.stdout.write(`MODULE12_REPLAY_JSON=${JSON.stringify({ ...deterministicOutput, digest })}\n`);
  if (blockedNetworkRequests.length > 0) process.exitCode = 2;
} catch (error) {
  process.stderr.write(`MODULE12_REPLAY_ERROR=${error instanceof Error ? error.stack || error.message : String(error)}\n`);
  process.exitCode = 1;
}
