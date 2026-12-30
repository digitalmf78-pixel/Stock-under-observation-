import type { NextFunction, Request, Response } from 'express';

interface RateLimitEntry {
  attempts: number[];
  blockedUntil?: number;
}

export interface RateLimiterOptions {
  loginWindowMs?: number;
  loginMaxAttempts?: number;
  setupWindowMs?: number;
  setupMaxAttempts?: number;
  logoutWindowMs?: number;
  logoutMaxRequests?: number;
  brainRunWindowMs?: number;
  brainRunMaxRequests?: number;
  trustProxy?: boolean;
}

export function parseTrustProxyHops(value: string | undefined): number | false {
  const raw = value?.trim() ?? '';
  if (!raw) return false;
  if (!/^[1-5]$/.test(raw)) {
    throw new Error('TRUST_PROXY_HOPS must be an integer from 1 to 5 after the deployment proxy chain has been verified.');
  }
  return Number(raw);
}

function normalizeClientIp(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  return trimmed.startsWith('::ffff:') ? trimmed.slice(7) : trimmed;
}

export class AuthRateLimiter {
  private readonly loginStore = new Map<string, RateLimitEntry>();
  private readonly setupStore = new Map<string, RateLimitEntry>();
  private readonly logoutStore = new Map<string, RateLimitEntry>();
  private readonly logoutWindowMs: number;
  private readonly logoutMaxRequests: number;
  private readonly brainRunStore = new Map<string, RateLimitEntry>();
  private readonly brainRunWindowMs: number;
  private readonly brainRunMaxRequests: number;
  private readonly loginWindowMs: number;
  private readonly loginMaxAttempts: number;
  private readonly setupWindowMs: number;
  private readonly setupMaxAttempts: number;
  private readonly trustProxy?: boolean;

  constructor(options?: RateLimiterOptions) {
    this.loginWindowMs = options?.loginWindowMs ?? 15 * 60 * 1000; // 15 minutes
    this.loginMaxAttempts = options?.loginMaxAttempts ?? 5; // 5 failed attempts
    this.setupWindowMs = options?.setupWindowMs ?? 15 * 60 * 1000; // 15 minutes
    this.setupMaxAttempts = options?.setupMaxAttempts ?? 3; // 3 setup attempts
    this.logoutWindowMs = options?.logoutWindowMs ?? 60_000;
    this.logoutMaxRequests = options?.logoutMaxRequests ?? 30;
    this.brainRunWindowMs = options?.brainRunWindowMs ?? 60_000;
    this.brainRunMaxRequests = options?.brainRunMaxRequests ?? 1;
    this.trustProxy = options?.trustProxy;
  }

  public getClientIp(req: Request): string {
    const appTrustProxy =
      typeof req.app?.get === 'function' ? Boolean(req.app.get('trust proxy')) : false;
    const proxyTrusted = this.trustProxy ?? appTrustProxy;

    if (proxyTrusted) {
      if (typeof req.ip === 'string' && req.ip.trim()) {
        return normalizeClientIp(req.ip);
      }
      const xff = req.headers['x-forwarded-for'];
      const rawXff = Array.isArray(xff) ? xff[xff.length - 1] : xff;
      if (typeof rawXff === 'string' && rawXff.trim()) {
        const hops = rawXff
          .split(',')
          .map((h) => normalizeClientIp(h))
          .filter(Boolean);
        if (hops.length > 0) {
          return hops[hops.length - 1];
        }
      }
    }

    const directIp =
      (typeof req.socket?.remoteAddress === 'string' && req.socket.remoteAddress.trim()) ||
      (typeof req.ip === 'string' && req.ip.trim()) ||
      '127.0.0.1';
    return normalizeClientIp(directIp) || '127.0.0.1';
  }

  private pruneStore(store: Map<string, RateLimitEntry>, windowMs: number, now: number): void {
    for (const [key, entry] of store.entries()) {
      entry.attempts = entry.attempts.filter((ts) => now - ts < windowMs);
      if (entry.blockedUntil && entry.blockedUntil <= now) {
        entry.blockedUntil = undefined;
      }
      if (entry.attempts.length === 0 && !entry.blockedUntil) {
        store.delete(key);
      }
    }
  }

  public checkLoginRateLimit(
    ip: string,
    now = Date.now()
  ): { allowed: boolean; retryAfterSeconds?: number } {
    this.pruneStore(this.loginStore, this.loginWindowMs, now);
    const entry = this.loginStore.get(ip);
    if (!entry) return { allowed: true };

    if (entry.blockedUntil && entry.blockedUntil > now) {
      const retryAfterSeconds = Math.max(1, Math.ceil((entry.blockedUntil - now) / 1000));
      return { allowed: false, retryAfterSeconds };
    }

    if (entry.attempts.length >= this.loginMaxAttempts) {
      const oldest = entry.attempts[0];
      const expiry = oldest + this.loginWindowMs;
      const retryAfterSeconds = Math.max(1, Math.ceil((expiry - now) / 1000));
      entry.blockedUntil = expiry;
      return { allowed: false, retryAfterSeconds };
    }

    return { allowed: true };
  }

  public recordFailedLogin(ip: string, now = Date.now()): void {
    let entry = this.loginStore.get(ip);
    if (!entry) {
      entry = { attempts: [] };
      this.loginStore.set(ip, entry);
    }
    entry.attempts.push(now);
    if (entry.attempts.length >= this.loginMaxAttempts) {
      entry.blockedUntil = now + this.loginWindowMs;
    }
  }

  public recordSuccessfulLogin(ip: string): void {
    this.loginStore.delete(ip);
  }

  public checkSetupRateLimit(
    ip: string,
    now = Date.now()
  ): { allowed: boolean; retryAfterSeconds?: number } {
    this.pruneStore(this.setupStore, this.setupWindowMs, now);
    const entry = this.setupStore.get(ip);
    if (!entry) return { allowed: true };

    if (entry.blockedUntil && entry.blockedUntil > now) {
      const retryAfterSeconds = Math.max(1, Math.ceil((entry.blockedUntil - now) / 1000));
      return { allowed: false, retryAfterSeconds };
    }

    if (entry.attempts.length >= this.setupMaxAttempts) {
      const oldest = entry.attempts[0];
      const expiry = oldest + this.setupWindowMs;
      const retryAfterSeconds = Math.max(1, Math.ceil((expiry - now) / 1000));
      entry.blockedUntil = expiry;
      return { allowed: false, retryAfterSeconds };
    }

    return { allowed: true };
  }

  public recordSetupAttempt(ip: string, now = Date.now()): void {
    let entry = this.setupStore.get(ip);
    if (!entry) {
      entry = { attempts: [] };
      this.setupStore.set(ip, entry);
    }
    entry.attempts.push(now);
    if (entry.attempts.length >= this.setupMaxAttempts) {
      entry.blockedUntil = now + this.setupWindowMs;
    }
  }

  public reset(): void {
    this.loginStore.clear();
    this.setupStore.clear();
    this.logoutStore.clear();
    this.brainRunStore.clear();
  }

  public resetForIp(ip: string): void {
    this.loginStore.delete(ip);
    this.setupStore.delete(ip);
    this.logoutStore.delete(ip);
    this.brainRunStore.delete(ip);
  }

  public loginRateLimiter = (req: Request, res: Response, next: NextFunction): void => {
    const ip = this.getClientIp(req);
    const check = this.checkLoginRateLimit(ip);
    if (!check.allowed) {
      const retryAfter = check.retryAfterSeconds ?? 900;
      res.setHeader('Retry-After', String(retryAfter));
      res.status(429).json({
        error: 'Too many failed login attempts. Please try again later.',
        code: 'RATE_LIMIT_EXCEEDED',
        retryAfterSeconds: retryAfter,
      });
      return;
    }
    next();
  };

  public logoutRateLimiter = (req: Request, res: Response, next: NextFunction): void => {
    const ip = this.getClientIp(req);
    const now = Date.now();
    this.pruneStore(this.logoutStore, this.logoutWindowMs, now);
    let entry = this.logoutStore.get(ip);
    if (!entry) {
      entry = { attempts: [] };
      this.logoutStore.set(ip, entry);
    }
    if (entry.attempts.length >= this.logoutMaxRequests) {
      const retryAfter = Math.max(1, Math.ceil((entry.attempts[0]! + this.logoutWindowMs - now) / 1000));
      res.setHeader('Retry-After', String(retryAfter));
      res.status(429).json({
        error: 'Too many logout requests. Please try again later.',
        code: 'RATE_LIMIT_EXCEEDED',
        retryAfterSeconds: retryAfter,
      });
      return;
    }
    entry.attempts.push(now);
    next();
  };


  /** Call only after requireAdminAuth; all valid Admin sessions share one workspace identity. */
  public brainRunRateLimiter = (_req: Request, res: Response, next: NextFunction): void => {
    const identity = 'authenticated-admin-workspace';
    const now = Date.now();
    this.pruneStore(this.brainRunStore, this.brainRunWindowMs, now);
    let entry = this.brainRunStore.get(identity);
    if (!entry) {
      entry = { attempts: [] };
      this.brainRunStore.set(identity, entry);
    }
    if (entry.attempts.length >= this.brainRunMaxRequests) {
      const retryAfter = Math.max(1, Math.ceil((entry.attempts[0]! + this.brainRunWindowMs - now) / 1000));
      res.setHeader('Retry-After', String(retryAfter));
      res.status(429).json({
        error: 'Brain Sync was requested too recently. Please wait before starting another full cycle.',
        code: 'BRAIN_RUN_RATE_LIMITED',
        retryAfterSeconds: retryAfter,
      });
      return;
    }
    entry.attempts.push(now);
    next();
  };

  public setupRateLimiter = (req: Request, res: Response, next: NextFunction): void => {
    const ip = this.getClientIp(req);
    const check = this.checkSetupRateLimit(ip);
    if (!check.allowed) {
      const retryAfter = check.retryAfterSeconds ?? 900;
      res.setHeader('Retry-After', String(retryAfter));
      res.status(429).json({
        error: 'Too many setup attempts from this IP. Please try again later.',
        code: 'RATE_LIMIT_EXCEEDED',
        retryAfterSeconds: retryAfter,
      });
      return;
    }
    this.recordSetupAttempt(ip);
    next();
  };
}

export const authRateLimiter = new AuthRateLimiter();
