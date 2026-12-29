export interface RateLimitDecision {
  allowed: boolean;
  retryAfterSeconds: number;
}

export function createFixedWindowRateLimiter(options: {
  maxRequests: number;
  windowMs: number;
  now?: () => number;
}) {
  const { maxRequests, windowMs } = options;
  const now = options.now ?? (() => Date.now());
  if (!Number.isInteger(maxRequests) || maxRequests < 1 || maxRequests > 10_000 ||
      !Number.isInteger(windowMs) || windowMs < 1_000 || windowMs > 24 * 60 * 60_000) {
    throw new Error('Invalid fixed-window rate limit configuration');
  }
  const windows = new Map<string, { startedAt: number; count: number }>();

  return (key: string): RateLimitDecision => {
    const timestamp = now();
    if (windows.size > 1_000) {
      for (const [entryKey, window] of windows) {
        if (timestamp - window.startedAt >= windowMs) windows.delete(entryKey);
      }
    }
    const current = windows.get(key);
    if (!current || timestamp - current.startedAt >= windowMs || timestamp < current.startedAt) {
      windows.set(key, { startedAt: timestamp, count: 1 });
      return { allowed: true, retryAfterSeconds: 0 };
    }
    if (current.count >= maxRequests) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((windowMs - (timestamp - current.startedAt)) / 1000)),
      };
    }
    current.count += 1;
    return { allowed: true, retryAfterSeconds: 0 };
  };
}
