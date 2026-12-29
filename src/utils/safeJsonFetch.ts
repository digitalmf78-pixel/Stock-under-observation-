export function isHtmlPayloadText(raw: string, contentType?: string | null): boolean {
  const ct = (contentType || '').toLowerCase();
  if (ct.includes('text/html') || ct.includes('application/xhtml+xml')) {
    return true;
  }
  const trimmed = raw.trimStart().toLowerCase();
  return (
    trimmed.startsWith('<!doctype') ||
    trimmed.startsWith('<html') ||
    trimmed.startsWith('<head') ||
    trimmed.startsWith('<body') ||
    trimmed.startsWith('<')
  );
}

/**
 * Safely parse a Fetch API JSON response on the client.
 * Prevents raw `Unexpected token '<', "<!doctype "... is not valid JSON` crashes
 * when an API endpoint or proxy returns HTML instead of JSON.
 */
export async function parseJsonResponseSafe<T = Record<string, unknown>>(
  res: Response
): Promise<T> {
  const contentType = res.headers.get('content-type') || '';
  const raw = await res.text();
  const trimmed = raw.trim();

  if (isHtmlPayloadText(raw, contentType)) {
    throw new Error(
      `API returned an HTML page instead of JSON (HTTP ${res.status}, content-type: ${contentType || 'unknown'}, URL: ${res.url || 'unavailable'}). Ensure the API server is running and the route exists.`
    );
  }

  if (!trimmed) {
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return {} as T;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new Error(`Invalid JSON response from server (HTTP ${res.status}).`);
  }

  if (!res.ok) {
    const errObj =
      parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
    const msg =
      (typeof errObj?.error === 'string' && errObj.error) ||
      (typeof errObj?.message === 'string' && errObj.message) ||
      `HTTP ${res.status}`;
    throw new Error(msg);
  }

  return parsed as T;
}

/**
 * Non-throwing JSON reader for optional background polls.
 * Returns null whenever status is not OK or body is HTML/invalid JSON.
 */
export async function parseOptionalJsonSafe<T>(res: Response): Promise<T | null> {
  if (!res.ok) return null;
  try {
    return await parseJsonResponseSafe<T>(res);
  } catch {
    return null;
  }
}

/** Back off on a throttled overview or health response, including proxy HTML responses. */
export function overviewRateLimitDelay(res: Response, attempt: number, now = Date.now()): number | null {
  if (res.status !== 429) return null;
  const hint = res.headers.get('Retry-After')?.trim() || '';
  const fromHeader = /^\d+$/.test(hint) ? Number(hint) * 1000 : Date.parse(hint) - now;
  const fallback = Math.min(120_000, 15_000 * 2 ** Math.min(attempt, 3));
  return Math.max(fallback, Number.isNaN(fromHeader) ? 0 : fromHeader);
}

/** Only idempotent scanner reads may be replayed during pipeline startup. */
export async function fetchScannerRead(url: string, signal?: AbortSignal, retryHtmlShell = false): Promise<Response> {
  const delays = [2000, 5000, 10000, 20000, 30000];
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(url, { signal, cache: 'no-store' });
    const warming = response.status === 503 &&
      (await response.clone().json().catch(() => null))?.warmingUp === true;
    const htmlShell = retryHtmlShell && response.ok && response.headers.get('content-type')?.includes('text/html');
    if (!warming && !htmlShell) return response;
    const delay = delays[attempt];
    if (delay === undefined) {
      if (warming) throw new Error('Scanner is still starting. Retry the report in a moment.');
      return response;
    }
    signal?.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      const abort = () => {
        clearTimeout(timer);
        reject(signal?.reason);
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', abort);
        resolve();
      }, delay);
      signal?.addEventListener('abort', abort, { once: true });
    });
  }
}


function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

/** Validate nested contracts before Brain panels dereference response properties. */
export function isValidBrainBriefResponse(value: unknown): boolean {
  if (!isPlainRecord(value)) return false;
  const departments = value.departments;
  if (!isPlainRecord(departments)) return false;
  const requiredDeskKeys = ['radarLogbookDesk', 'institutionalDesk', 'volatilityBreakoutDesk', 'sectorWatchDesk'];
  const requiredDesksValid = requiredDeskKeys.every((key) =>
    Object.prototype.hasOwnProperty.call(departments, key) &&
    (departments[key] === null || isPlainRecord(departments[key]))
  );
  const optionalStrategyValid = !Object.prototype.hasOwnProperty.call(departments, 'strategyDiscoveryDesk') ||
    departments.strategyDiscoveryDesk === null || isPlainRecord(departments.strategyDiscoveryDesk);
  const validDateOrNull = (v: unknown) => {
    if (v === null) return true;
    if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
    const parsed = new Date(v);
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === v;
  };
  const anomalies = value.anomalies;
  const validAnomalies = Array.isArray(anomalies) && anomalies.every((a) => isPlainRecord(a) && ['HIGH', 'MEDIUM', 'INFO'].includes(String(a.severity)) && ['radarLogbookDesk', 'institutionalDesk', 'volatilityBreakoutDesk', 'sectorWatchDesk', 'strategyDiscoveryDesk', 'coordinator'].includes(String(a.sourceDesk)) && typeof a.title === 'string' && typeof a.detail === 'string');
  return requiredDesksValid && optionalStrategyValid &&
    validDateOrNull(value.lastProcessedSessionDate) && typeof value.lastUpdatedUtc === 'string' &&
    typeof value.marketRegime === 'string' && typeof value.executiveBrief === 'string' &&
    ['GEMINI_AI', 'DETERMINISTIC_FALLBACK'].includes(String(value.synthesisMode)) &&
    typeof value.telegramDigestSent === 'boolean' && validDateOrNull(value.lastTelegramDigestSessionDate) && validAnomalies;
}

/** Validate the arrays and records rendered by Pattern Memory before committing UI state. */
export function isValidPatternMemorySummaryResponse(value: unknown): boolean {
  if (!isPlainRecord(value) || value.readOnly !== true || value.shadowOnly !== true || value.autoBoostBlocked !== true || value.neverAutoPromote !== true || value.capPct !== 50) return false;
  if (!['ALL', 'T+5', 'T+10', 'T+21'].includes(String(value.horizonFilter)) || !Number.isInteger(value.totalEntries) || (value.totalEntries as number) < 0 || !Number.isInteger(value.filteredEntries) || (value.filteredEntries as number) < 0) return false;
  if (!(value.lastUpdatedUtc === null || typeof value.lastUpdatedUtc === 'string') || !Array.isArray(value.recentEntries)) return false;
  const clusters = value.clusters;
  const byHorizon = value.byHorizon;
  if (!Array.isArray(clusters) || !isPlainRecord(byHorizon)) return false;
  const horizonsValid = ['T+5', 'T+10', 'T+21'].every((key) => {
    const row = byHorizon[key];
    return isPlainRecord(row) && Number.isInteger(row.n) && (row.n as number) >= 0 &&
      Number.isInteger(row.uniqueSymbolCount) && (row.uniqueSymbolCount as number) >= 0 &&
      (row.winRatePct === null || (typeof row.winRatePct === 'number' && Number.isFinite(row.winRatePct))) &&
      (row.slHitRatePct === null || (typeof row.slHitRatePct === 'number' && Number.isFinite(row.slHitRatePct))) &&
      (row.avgReturnPct === null || (typeof row.avgReturnPct === 'number' && Number.isFinite(row.avgReturnPct))) &&
      ['LOW_SAMPLE', 'INSUFFICIENT_FOR_REVIEW', 'READY_FOR_HUMAN_REVIEW'].includes(String(row.sampleFlag));
  });
  if (!horizonsValid) return false;
  return clusters.every((cluster) => isPlainRecord(cluster) && typeof cluster.clusterKey === 'string' &&
    ['T+5', 'T+10', 'T+21'].includes(String(cluster.horizon)) &&
    ['NORMAL', 'CAUTION_50_PCT', 'UNKNOWN'].includes(String(cluster.regime)) &&
    typeof cluster.quietAccumulation === 'boolean' && typeof cluster.climaxRvolFlag === 'boolean' &&
    ['OVEREXTENDED_NO_CHASE', 'OK', 'UNAVAILABLE'].includes(String(cluster.overextensionFlag)) &&
    ['ROLLING_CACHE_BIASED', 'PIT_VERIFIED', 'UNAVAILABLE'].includes(String(cluster.catalystCacheBiasFlag)) &&
    Number.isInteger(cluster.n) && (cluster.n as number) >= 0 &&
    Number.isInteger(cluster.uniqueSymbolCount) && (cluster.uniqueSymbolCount as number) >= 0 &&
    ['winCount', 'slHitCount', 'flatCount'].every((k) => Number.isInteger(cluster[k]) && (cluster[k] as number) >= 0) &&
    ['winRatePct', 'slHitRatePct', 'avgReturnPct', 'medianReturnPct', 'avgMaePct'].every((k) => cluster[k] === null || (typeof cluster[k] === 'number' && Number.isFinite(cluster[k]))) &&
    ['LOW_SAMPLE', 'INSUFFICIENT_FOR_REVIEW', 'READY_FOR_HUMAN_REVIEW'].includes(String(cluster.sampleFlag)) &&
    (cluster.biasWarning === null || typeof cluster.biasWarning === 'string') && cluster.autoPromoteBlocked === true && cluster.shadowCapPct === 50
  );
}
