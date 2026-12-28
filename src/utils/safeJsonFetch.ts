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
  const requiredDeskKeys = [
    'radarLogbookDesk',
    'institutionalDesk',
    'volatilityBreakoutDesk',
    'sectorWatchDesk',
  ];
  const requiredDesksValid = requiredDeskKeys.every((key) =>
    Object.prototype.hasOwnProperty.call(departments, key) &&
    (departments[key] === null || isPlainRecord(departments[key]))
  );
  const optionalStrategyValid = !Object.prototype.hasOwnProperty.call(departments, 'strategyDiscoveryDesk') ||
    departments.strategyDiscoveryDesk === null || isPlainRecord(departments.strategyDiscoveryDesk);
  return requiredDesksValid && optionalStrategyValid;
}

/** Validate the arrays and records rendered by Pattern Memory before committing UI state. */
export function isValidPatternMemorySummaryResponse(value: unknown): boolean {
  if (!isPlainRecord(value)) return false;
  const clusters = value.clusters;
  const byHorizon = value.byHorizon;
  if (!Array.isArray(clusters) || !isPlainRecord(byHorizon)) return false;
  if (!['T+5', 'T+10', 'T+21'].every((key) => isPlainRecord(byHorizon[key]))) return false;
  return clusters.every((cluster) =>
    isPlainRecord(cluster) && typeof cluster.clusterKey === 'string' &&
    typeof cluster.n === 'number' && Number.isFinite(cluster.n)
  );
}
