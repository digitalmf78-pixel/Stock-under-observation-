import fs from 'node:fs';
import path from 'node:path';
import {
  parseBhavcopyFilenameDate,
  validateBhavcopyCsvText,
} from './liveFetcher.ts';

const DEFAULT_REPOSITORY = 'digitalmf78-pixel/Stock-under-observation-';
const DEFAULT_REF = 'main';
const MAX_ARCHIVE_FILES = 220;
const MAX_FILE_BYTES = 50 * 1024 * 1024;

export interface GitHubBhavcopyReadResult {
  status: 'SYNCED' | 'ALREADY_CURRENT' | 'NOT_CONFIGURED' | 'FAILED';
  repository: string;
  checkedFiles: number;
  downloadedFiles: number;
  skippedInvalidFiles: number;
  latestArchiveDate: string | null;
  message: string;
}

export interface GitHubBhavcopyReaderOptions {
  rootDir?: string;
  repository?: string;
  ref?: string;
  fetchImpl?: typeof fetch;
  maxFiles?: number;
}

const inFlightByDirectory = new Map<string, Promise<GitHubBhavcopyReadResult>>();
const recentResultByDirectory = new Map<string, { checkedAt: number; result: GitHubBhavcopyReadResult }>();
const MINIMUM_RECHECK_INTERVAL_MS = 60_000;

/**
 * Hydrate the local Bhavcopy cache from the public GitHub archive.
 * This is read-only: no token is needed and the archive is never modified.
 * Valid local CSVs are retained; absent or invalid files are downloaded and
 * revalidated before an atomic write.
 */
function normalizeGitHubRepository(value: string): string | null {
  // Accept owner/repo or a standard GitHub HTTPS/SSH clone URL from deployment secrets.
  const normalized = value.trim()
    .replace(/^https?:\/\/github\.com\//i, '')
    .replace(/^git@github\.com:/i, '')
    .replace(/\.git$/i, '')
    .replace(/\/+$/, '');
  return /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(normalized) ? normalized : null;
}



function isExpectedGitHubRawDownloadUrl(
  value: string,
  repository: string,
  ref: string,
  filename: string
): boolean {
  try {
    const url = new URL(value);
    const expectedPath = `/${repository}/${ref}/data/cache/delivery/${filename}`;
    return url.protocol === 'https:' &&
      url.hostname === 'raw.githubusercontent.com' &&
      url.port === '' &&
      url.username === '' &&
      url.password === '' &&
      url.search === '' &&
      url.hash === '' &&
      url.pathname === expectedPath;
  } catch {
    return false;
  }
}

export async function syncGitHubBhavcopyArchiveToLocal(
  options: GitHubBhavcopyReaderOptions = {}
): Promise<GitHubBhavcopyReadResult> {
  const rootDir = options.rootDir ?? process.cwd();
  const deliveryDir = path.join(rootDir, 'data', 'cache', 'delivery');
  const existing = inFlightByDirectory.get(deliveryDir);
  if (existing) return existing;

  // Avoid querying GitHub on every API request while still checking often
  // enough to pick up the evening EOD archive without restarting the app.
  const recent = recentResultByDirectory.get(deliveryDir);
  if (recent && Date.now() - recent.checkedAt < MINIMUM_RECHECK_INTERVAL_MS) {
    return recent.result;
  }

  const task = syncArchive({ ...options, rootDir, deliveryDir }).then((result) => {
    recentResultByDirectory.set(deliveryDir, { checkedAt: Date.now(), result });
    return result;
  }).finally(() => {
    inFlightByDirectory.delete(deliveryDir);
  });
  inFlightByDirectory.set(deliveryDir, task);
  return task;
}

async function syncArchive(
  options: GitHubBhavcopyReaderOptions & { rootDir: string; deliveryDir: string }
): Promise<GitHubBhavcopyReadResult> {
  const configuredRepository = options.repository ?? process.env.BHAVCOPY_GITHUB_REPOSITORY ?? DEFAULT_REPOSITORY;
  const repository = normalizeGitHubRepository(configuredRepository) ?? configuredRepository.trim();
  const ref = (options.ref ?? process.env.BHAVCOPY_ARCHIVE_REF ?? DEFAULT_REF).trim();
  const baseResult = {
    repository,
    checkedFiles: 0,
    downloadedFiles: 0,
    skippedInvalidFiles: 0,
    latestArchiveDate: null as string | null,
  };

  if (!normalizeGitHubRepository(repository) || !/^[A-Za-z0-9_./-]+$/.test(ref)) {
    return { ...baseResult, status: 'NOT_CONFIGURED', message: 'GitHub Bhavcopy archive settings are invalid; local cache will be used.' };
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  try {
    const listingUrl = `https://api.github.com/repos/${repository}/contents/data/cache/delivery?ref=${encodeURIComponent(ref)}`;
    const listingResponse = await fetchImpl(listingUrl, {
      headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
      signal: AbortSignal.timeout(15_000),
    });
    if (!listingResponse.ok) {
      return { ...baseResult, status: 'FAILED', message: `GitHub archive listing unavailable (HTTP ${listingResponse.status}); local cache will be used.` };
    }

    const listing = (await listingResponse.json()) as Array<{
      name?: string;
      type?: string;
      size?: number;
      download_url?: string | null;
    }>;
    if (!Array.isArray(listing)) {
      return { ...baseResult, status: 'FAILED', message: 'GitHub archive listing had an unexpected format; local cache will be used.' };
    }

    const datedCsvEntries = listing.filter((entry) =>
      entry.type === 'file' &&
      typeof entry.name === 'string' &&
      parseBhavcopyFilenameDate(entry.name) !== null
    );
    const invalidListingEntries = datedCsvEntries.filter((entry) =>
      typeof entry.name !== 'string' ||
      typeof entry.download_url !== 'string' ||
      !isExpectedGitHubRawDownloadUrl(entry.download_url, repository, ref, entry.name) ||
      !Number.isInteger(entry.size) ||
      (entry.size ?? 0) <= 0 ||
      (entry.size ?? 0) > MAX_FILE_BYTES
    );
    const files = datedCsvEntries
      .filter((entry) =>
        typeof entry.name === 'string' &&
        typeof entry.download_url === 'string' &&
        isExpectedGitHubRawDownloadUrl(entry.download_url, repository, ref, entry.name) &&
        Number.isInteger(entry.size) &&
        (entry.size ?? 0) > 0 &&
        (entry.size ?? 0) <= MAX_FILE_BYTES
      )
      .sort((a, b) =>
        (parseBhavcopyFilenameDate(b.name!) ?? '').localeCompare(parseBhavcopyFilenameDate(a.name!) ?? '')
      )
      .slice(0, Math.max(1, Math.min(options.maxFiles ?? MAX_ARCHIVE_FILES, MAX_ARCHIVE_FILES)));

    

    if (files.length === 0) {
      const invalidCount = invalidListingEntries.length;
      return {
        ...baseResult,
        status: 'FAILED',
        checkedFiles: datedCsvEntries.length,
        skippedInvalidFiles: invalidCount,
        message: invalidCount > 0
          ? `GitHub archive listing contained ${invalidCount} dated Bhavcopy file(s) with invalid metadata; local cache will be used.`
          : 'No valid Bhavcopy CSV files were found in the GitHub archive; local cache will be used.',
      };
    }

    fs.mkdirSync(options.deliveryDir, { recursive: true });
    const pending: typeof files = [];
    let checkedLocal = 0;
    for (const entry of files) {
      const filename = entry.name!;
      const iso = parseBhavcopyFilenameDate(filename)!;
      const localPath = path.join(options.deliveryDir, filename);
      let localValid = false;
      if (fs.existsSync(localPath)) {
        try {
          const stat = fs.statSync(localPath);
          if (stat.isFile() && stat.size === entry.size && stat.size > 0 && stat.size <= MAX_FILE_BYTES) {
            localValid = validateBhavcopyCsvText(fs.readFileSync(localPath, 'utf8'), iso).valid;
          }
        } catch {
          localValid = false;
        }
      }
      if (!localValid) pending.push(entry);
      checkedLocal++;
      if (checkedLocal % 8 === 0) {
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
    }

    let downloadedFiles = 0;
    let skippedInvalidFiles = invalidListingEntries.length;
    let nextIndex = 0;
    const worker = async () => {
      while (nextIndex < pending.length) {
        const entry = pending[nextIndex++];
        if (!entry) continue;
        try {
          const response = await fetchImpl(entry.download_url!, {
            headers: { Accept: 'text/plain' },
            signal: AbortSignal.timeout(20_000),
          });
          if (!response.ok) {
            skippedInvalidFiles++;
            continue;
          }
          const payload = new Uint8Array(await response.arrayBuffer());
          const actualBytes = payload.byteLength;
          if (actualBytes > MAX_FILE_BYTES || actualBytes !== entry.size) {
            skippedInvalidFiles++;
            continue;
          }
          // Reject malformed UTF-8 rather than silently replacing invalid bytes with U+FFFD.
          const csv = new TextDecoder('utf-8', { fatal: true }).decode(payload);
          const iso = parseBhavcopyFilenameDate(entry.name!)!;
          if (!validateBhavcopyCsvText(csv, iso).valid) {
            skippedInvalidFiles++;
            continue;
          }
          const destination = path.join(options.deliveryDir, entry.name!);
          const temporary = `${destination}.github-sync.tmp`;
          fs.writeFileSync(temporary, csv, 'utf8');
          fs.renameSync(temporary, destination);
          downloadedFiles++;
        } catch {
          skippedInvalidFiles++;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(6, pending.length) }, () => worker()));

    const latestArchiveDate = parseBhavcopyFilenameDate(files[0]!.name!);
    const hasSkippedInvalidFiles = skippedInvalidFiles > 0;
    return {
      ...baseResult,
      status: hasSkippedInvalidFiles ? 'FAILED' : downloadedFiles > 0 ? 'SYNCED' : 'ALREADY_CURRENT',
      checkedFiles: files.length + invalidListingEntries.length,
      downloadedFiles,
      skippedInvalidFiles,
      latestArchiveDate,
      message: hasSkippedInvalidFiles
        ? `GitHub archive sync was incomplete: loaded ${downloadedFiles} validated file(s), but ${skippedInvalidFiles} file(s) could not be downloaded or validated.`
        : downloadedFiles > 0
          ? `Loaded ${downloadedFiles} validated Bhavcopy file(s) from GitHub archive.`
          : 'Local Bhavcopy cache already contains the available validated GitHub archive files.',
    };
  } catch (error) {
    return {
      ...baseResult,
      status: 'FAILED',
      message: `GitHub archive read failed; local cache will be used (${error instanceof Error ? error.message : 'network error'}).`,
    };
  }
}
