export interface SafeJsonParseResult<T> {
  ok: boolean;
  data: T | null;
  status: number;
  isHtml: boolean;
  contentType: string;
  error: string | null;
}

export function looksLikeHtmlPayload(raw: string, contentType?: string | null): boolean {
  const ct = (contentType || '').toLowerCase();
  if (ct.includes('text/html') || ct.includes('application/xhtml+xml')) {
    return true;
  }
  const trimmed = raw.trimStart().toLowerCase();
  if (!trimmed) return false;
  return (
    trimmed.startsWith('<!doctype') ||
    trimmed.startsWith('<html') ||
    trimmed.startsWith('<head') ||
    trimmed.startsWith('<body') ||
    trimmed.startsWith('<')
  );
}

export function normalizeUpstreamJsonError(err: unknown, sourceLabel = 'Upstream API'): string {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  if (!raw) return `${sourceLabel} request failed`;
  if (
    /unexpected token\s*['"]?<?['"]?/i.test(raw) ||
    /<!doctype/i.test(raw) ||
    /<html/i.test(raw) ||
    /is not valid json/i.test(raw)
  ) {
    return `${sourceLabel} returned HTML/non-JSON instead of JSON`;
  }
  return raw;
}

export async function parseJsonResponseSafe<T>(
  res: Response,
  sourceLabel = 'Upstream API'
): Promise<SafeJsonParseResult<T>> {
  const contentType = res.headers.get('content-type') || '';
  let raw = '';
  try {
    raw = await res.text();
  } catch (err) {
    return {
      ok: false,
      data: null,
      status: res.status,
      isHtml: false,
      contentType,
      error: `${sourceLabel} response read failed: ${normalizeUpstreamJsonError(err, sourceLabel)}`,
    };
  }

  const trimmed = raw.trim();
  const isHtml = looksLikeHtmlPayload(raw, contentType);

  if (!trimmed) {
    return {
      ok: false,
      data: null,
      status: res.status,
      isHtml,
      contentType,
      error: `${sourceLabel} returned empty response (HTTP ${res.status})`,
    };
  }

  if (isHtml) {
    return {
      ok: false,
      data: null,
      status: res.status,
      isHtml: true,
      contentType,
      error: `${sourceLabel} returned HTML instead of JSON (HTTP ${res.status})`,
    };
  }

  try {
    const parsed = JSON.parse(trimmed) as T;
    if (!res.ok) {
      const errObj =
        parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
      const errMsg =
        typeof errObj?.error === 'string'
          ? errObj.error
          : typeof errObj?.message === 'string'
            ? errObj.message
            : `${sourceLabel} HTTP ${res.status}`;
      return {
        ok: false,
        data: parsed,
        status: res.status,
        isHtml: false,
        contentType,
        error: errMsg,
      };
    }
    return {
      ok: true,
      data: parsed,
      status: res.status,
      isHtml: false,
      contentType,
      error: null,
    };
  } catch {
    return {
      ok: false,
      data: null,
      status: res.status,
      isHtml: false,
      contentType,
      error: `${sourceLabel} returned invalid JSON (HTTP ${res.status})`,
    };
  }
}
