/**
 * Safe URL helpers for user-openable stock-market news and filing links.
 * Invalid links are disabled without removing their associated news records.
 * Exchange filing URLs use stricter host checks; BSE redirects are validated before following.
 */
export function safeExternalHttpsUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  if (!raw || raw.length > 4096 || /[\u0000-\u001f\u007f]/.test(raw)) return null;

  try {
    const parsed = new URL(raw);
    const hostname = parsed.hostname.toLowerCase().replace(/\.$/, '');
    const isIpv4Literal = /^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname);
    const isLocalHostname =
      hostname === 'localhost' ||
      hostname.endsWith('.localhost') ||
      hostname.endsWith('.local') ||
      hostname.endsWith('.internal');

    if (
      parsed.protocol !== 'https:' ||
      parsed.username ||
      parsed.password ||
      parsed.port ||
      !hostname.includes('.') ||
      hostname.startsWith('[') ||
      isIpv4Literal ||
      isLocalHostname
    ) return null;

    return parsed.toString();
  } catch {
    return null;
  }
}

export type OfficialExchange = 'BSE' | 'NSE';

export function safeOfficialExchangeUrl(value: unknown, exchange: OfficialExchange): string | null {
  const safeUrl = safeExternalHttpsUrl(value);
  if (!safeUrl) return null;
  const hostname = new URL(safeUrl).hostname.toLowerCase();
  const isBse = hostname === 'bseindia.com' || hostname.endsWith('.bseindia.com');
  const isNse =
    hostname === 'nseindia.com' ||
    hostname.endsWith('.nseindia.com') ||
    hostname === 'nsearchives.nseindia.in' ||
    hostname.endsWith('.nseindia.in');
  return (exchange === 'BSE' ? isBse : isNse) ? safeUrl : null;
}

export function resolveSafeBseRedirectUrl(location: unknown, currentUrl: string): string | null {
  if (typeof location !== 'string' || !location.trim()) return null;
  try {
    return safeOfficialExchangeUrl(new URL(location, currentUrl).toString(), 'BSE');
  } catch {
    return null;
  }
}

export function buildSafeBseAttachmentUrl(attachmentName: unknown, fallbackUrl?: unknown): string | null {
  const baseUrl = 'https://www.bseindia.com/xml-data/corpfiling/AttachLive/';
  const attachment = typeof attachmentName === 'string' ? attachmentName.trim() : '';
  if (attachment) {
    try {
      const isAbsoluteUrl = /^https:\/\//i.test(attachment);
      const hasNonHttpsScheme = /^[a-z][a-z0-9+.-]*:/i.test(attachment) && !isAbsoluteUrl;
      if (hasNonHttpsScheme || (!isAbsoluteUrl && (/[\\/?#]/.test(attachment) || /%(?:2f|5c)/i.test(attachment)))) {
        return safeOfficialExchangeUrl(fallbackUrl, 'BSE');
      }
      const candidate = isAbsoluteUrl
        ? new URL(attachment)
        : new URL(encodeURIComponent(attachment), baseUrl);
      const safeUrl = safeOfficialExchangeUrl(candidate.toString(), 'BSE');
      if (safeUrl && new URL(safeUrl).pathname.startsWith('/xml-data/corpfiling/AttachLive/')) {
        return safeUrl;
      }
    } catch {
      // Fall through to the official BSE URL field, if present.
    }
  }
  return safeOfficialExchangeUrl(fallbackUrl, 'BSE');
}
