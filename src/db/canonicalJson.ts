import crypto from 'node:crypto';

const NON_SERIALIZABLE_ERROR = 'FORECAST_LEDGER_VALUE_NOT_SERIALIZABLE';

function isPlainObject(value: object): value is Record<string, unknown> {
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Recursively produces a key-order-independent JSON representation matching
 * PostgreSQL jsonb equivalence while preserving array order and JSON value types.
 * Throws on unsupported values (non-finite numbers, bigint, functions, symbols,
 * non-plain objects) and circular references.
 */
export function canonicalizeJsonValue(
  value: unknown,
  seen: WeakSet<object> = new WeakSet(),
): unknown {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error(NON_SERIALIZABLE_ERROR);
    }
    return Object.is(value, -0) ? 0 : value;
  }
  if (typeof value === 'undefined' || typeof value === 'bigint' || typeof value === 'function' || typeof value === 'symbol') {
    throw new Error(NON_SERIALIZABLE_ERROR);
  }
  if (seen.has(value)) {
    throw new Error(NON_SERIALIZABLE_ERROR);
  }

  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((item) => {
        if (item === undefined) {
          throw new Error(NON_SERIALIZABLE_ERROR);
        }
        return canonicalizeJsonValue(item, seen);
      });
    }
    if (!isPlainObject(value)) {
      throw new Error(NON_SERIALIZABLE_ERROR);
    }
    const sorted: Record<string, unknown> = {};
    const keys = Object.keys(value).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    for (const key of keys) {
      const entry = value[key];
      if (entry === undefined) continue;
      sorted[key] = canonicalizeJsonValue(entry, seen);
    }
    return sorted;
  } finally {
    seen.delete(value);
  }
}

export function canonicalJsonStringify(value: unknown): string {
  const serialized = JSON.stringify(canonicalizeJsonValue(value));
  if (serialized === undefined) {
    throw new Error(NON_SERIALIZABLE_ERROR);
  }
  return serialized;
}

export function canonicalJsonHash(value: unknown): string {
  return crypto.createHash('sha256').update(canonicalJsonStringify(value)).digest('hex');
}
