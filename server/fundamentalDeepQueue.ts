import path from 'node:path';
import { atomicWriteJsonSync, readJsonSafe, withFileLock } from './filePersistence.ts';

export type FundamentalDeepAttemptMap = Record<string, string>;

function attemptsPath(rootDir = process.cwd()): string {
  return path.join(rootDir, 'data', 'research', 'fundamental_deep_attempts.json');
}

export function loadFundamentalDeepAttempts(rootDir = process.cwd()): FundamentalDeepAttemptMap {
  return readJsonSafe<FundamentalDeepAttemptMap>(
    attemptsPath(rootDir),
    {},
    { validate: (value): value is FundamentalDeepAttemptMap =>
      Boolean(value) && typeof value === 'object' && !Array.isArray(value) &&
      Object.values(value as Record<string, unknown>).every(v => typeof v === 'string') }
  );
}

/** Select never-attempted symbols first, then the least-recently attempted.
 * Candidate order is retained for ties, so the existing liquidity ranking is stable.
 */
export function selectFundamentalDeepTargets(
  candidates: string[],
  attempts: FundamentalDeepAttemptMap,
  limit: number,
): string[] {
  if (!Number.isFinite(limit) || limit <= 0) return [];
  return [...new Set(candidates.map(s => s.trim().toUpperCase()).filter(Boolean))]
    .map((symbol, index) => ({ symbol, index, lastAttempt: attempts[symbol] || '' }))
    .sort((a, b) => a.lastAttempt.localeCompare(b.lastAttempt) || a.index - b.index)
    .slice(0, Math.floor(limit))
    .map(row => row.symbol);
}

/** Persist each completed chunk so a later run continues with untouched symbols.
 * Failed symbols are also timestamped, preventing them from starving the backlog;
 * once the untouched backlog is covered, oldest failures naturally retry first.
 */
export async function recordFundamentalDeepAttempts(
  symbols: string[],
  attemptedAtUtc = new Date().toISOString(),
  rootDir = process.cwd(),
): Promise<FundamentalDeepAttemptMap> {
  const file = attemptsPath(rootDir);
  return withFileLock(file, () => {
    const next = loadFundamentalDeepAttempts(rootDir);
    for (const raw of symbols) {
      const symbol = raw.trim().toUpperCase();
      if (symbol) next[symbol] = attemptedAtUtc;
    }
    atomicWriteJsonSync(file, next, { pretty: true, preserveBackup: true });
    return next;
  });
}
