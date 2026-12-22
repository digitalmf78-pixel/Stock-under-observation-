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
