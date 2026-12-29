export type ParseResult<T> = { valid: true; value: T } | { valid: false };

export function parseLimit(value: unknown, max: number): number | undefined | null {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= max ? parsed : null;
}

export function parseOptionalFiniteNumber(value: unknown): ParseResult<number | null> {
  if (value === undefined || value === null) return { valid: true, value: null };
  return typeof value === 'number' && Number.isFinite(value)
    ? { valid: true, value }
    : { valid: false };
}

export function parseOptionalPercentage(value: unknown): ParseResult<number | null> {
  const parsed = parseOptionalFiniteNumber(value);
  if (!parsed.valid) return parsed;
  if (parsed.value === null || (parsed.value >= 0 && parsed.value <= 100)) return parsed;
  return { valid: false };
}

export function parseOptionalBoolean(value: unknown): ParseResult<boolean | undefined> {
  if (value === undefined) return { valid: true, value: undefined };
  return typeof value === 'boolean' ? { valid: true, value } : { valid: false };
}

export function isIsoCalendarDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value + 'T00:00:00.000Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function parseOptionalIsoDate(value: unknown): ParseResult<string | null> {
  if (value === undefined || value === null) return { valid: true, value: null };
  return isIsoCalendarDate(value) ? { valid: true, value } : { valid: false };
}

export function parseOptionalRecord(value: unknown): ParseResult<Record<string, unknown>> {
  if (value === undefined || value === null) return { valid: true, value: {} };
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { valid: false };
  try {
    const serialized = JSON.stringify(value);
    if (typeof serialized !== 'string' || Buffer.byteLength(serialized, 'utf8') > 64 * 1024) {
      return { valid: false };
    }
    return { valid: true, value: value as Record<string, unknown> };
  } catch {
    return { valid: false };
  }
}

export function parseOptionalIsoUtcTimestamp(value: unknown): ParseResult<Date | null> {
  if (value === undefined || value === null) return { valid: true, value: null };
  if (typeof value !== 'string') return { valid: false };
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value
    ? { valid: true, value: new Date(parsed) }
    : { valid: false };
}


export function parseRequiredBoundedString(
  value: unknown,
  maxLength: number,
  options: { uppercase?: boolean } = {},
): ParseResult<string> {
  if (typeof value !== 'string') return { valid: false };
  const normalized = value.trim();
  if (!normalized || normalized.length > maxLength) return { valid: false };
  return { valid: true, value: options.uppercase ? normalized.toUpperCase() : normalized };
}

export function parseOptionalBoundedString(
  value: unknown,
  maxLength: number,
  options: { uppercase?: boolean } = {},
): ParseResult<string | undefined> {
  if (value === undefined) return { valid: true, value: undefined };
  if (typeof value !== 'string') return { valid: false };
  const normalized = value.trim();
  if (!normalized || normalized.length > maxLength) return { valid: false };
  return { valid: true, value: options.uppercase ? normalized.toUpperCase() : normalized };
}

export function parseOptionalEnum<const T extends readonly string[]>(
  value: unknown,
  allowed: T,
): ParseResult<T[number] | undefined> {
  if (value === undefined) return { valid: true, value: undefined };
  return typeof value === 'string' && (allowed as readonly string[]).includes(value)
    ? { valid: true, value: value as T[number] }
    : { valid: false };
}
