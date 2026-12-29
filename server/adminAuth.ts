import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { NextFunction, Request, Response } from 'express';
import { atomicWriteJsonSync } from './filePersistence.ts';

interface ClaimedAdminStore {
  salt: string;
  hash: string;
  claimedAtUtc: string;
}

export interface AdminAuthStatus {
  authRequired: boolean;
  configuredSource: 'env' | 'claimed' | 'unclaimed';
  needsSetup: boolean;
  authenticated: boolean;
}

export interface AdminAuthManagerOptions {
  storePath?: string;
  revocationStorePath?: string;
  getEnvPasscode?: () => string | undefined;
  getEnvSetupToken?: () => string | undefined;
  getSessionSecret?: () => string | undefined;
  isProduction?: boolean;
}

const TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
const DEV_FALLBACK_SIGNING_KEY = crypto.randomBytes(32);
const activeClaimLocks = new Set<string>();

const WEAK_PLACEHOLDER_SECRETS = new Set([
  'secret',
  'default',
  'changeme',
  'change-me',
  'change_me',
  'development',
  'sessionsecret',
  'session_secret',
  '12345678901234567890123456789012',
  'abcdefghijklmnopqrstuvwxyz123456',
]);

const RUNTIME_FALLBACK_SIGNING_KEY = crypto.randomBytes(32);
const resolvedFallbackKeys = new Map<string, Buffer>();
let warnedInvalidProductionSecret = false;

export function defaultClaimStorePath(): string {
  return path.join(process.cwd(), 'data', 'research', '.admin_auth.json');
}

export function defaultRevocationStorePath(): string {
  return path.join(process.cwd(), 'data', 'research', '.revoked_tokens.json');
}

export function defaultSessionSecretPath(): string {
  return path.join(process.cwd(), 'data', 'research', '.session_secret');
}

function getOrCreateFallbackSigningKey(secretFilePath: string): Buffer {
  const cached = resolvedFallbackKeys.get(secretFilePath);
  if (cached) return cached;

  try {
    if (fs.existsSync(secretFilePath)) {
      const stored = fs.readFileSync(secretFilePath, 'utf8').trim();
      if (/^[a-f0-9]{64}$/i.test(stored)) {
        const keyBuf = Buffer.from(stored, 'hex');
        resolvedFallbackKeys.set(secretFilePath, keyBuf);
        return keyBuf;
      }
    }
  } catch {
    // ignore read error and generate runtime key
  }

  const generated = crypto.randomBytes(32);
  try {
    const dir = path.dirname(secretFilePath);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(secretFilePath, `${generated.toString('hex')}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    try {
      fs.chmodSync(secretFilePath, 0o600);
    } catch {
      // ignore chmod errors on unsupported filesystems
    }
  } catch {
    // read-only or ephemeral filesystem: retain strong in-memory CSPRNG key for this process
  }

  resolvedFallbackKeys.set(secretFilePath, generated);
  return generated;
}

export function validateSessionSecret(
  secret: string | undefined,
  isProduction = process.env.NODE_ENV === 'production'
): { valid: boolean; error?: string } {
  const s = secret?.trim();
  if (!s) {
    if (isProduction) {
      return {
        valid: false,
        error:
          'SESSION_SECRET environment variable is missing in production. A strong secret of at least 32 characters is required.',
      };
    }
    return { valid: true };
  }

  if (s.length < 32) {
    return {
      valid: false,
      error: `SESSION_SECRET must be at least 32 characters long (received ${s.length} characters).`,
    };
  }

  const normalized = s.toLowerCase().replace(/[^a-z0-9]/g, '');
  for (const placeholder of WEAK_PLACEHOLDER_SECRETS) {
    if (normalized === placeholder || normalized.includes(placeholder)) {
      return {
        valid: false,
        error: 'SESSION_SECRET must not use insecure default or placeholder values.',
      };
    }
  }

  return { valid: true };
}

export function assertProductionSecurityConfig(
  env: NodeJS.ProcessEnv = process.env,
  secretFilePath: string = defaultSessionSecretPath()
): void {
  const isProduction = env.NODE_ENV === 'production';
  if (!isProduction) return;

  const check = validateSessionSecret(env.SESSION_SECRET, true);
  if (!check.valid) {
    if (env === process.env) {
      if (!warnedInvalidProductionSecret) {
        console.warn(
          `[Security Warning] ${check.error}. Auto-provisioning secure persistent session secret at ${secretFilePath}.`
        );
        warnedInvalidProductionSecret = true;
      }
      getOrCreateFallbackSigningKey(secretFilePath);
      return;
    }
    throw new Error(
      `[Security Fatal] Production security configuration error: ${check.error}. SESSION_SECRET environment variable is missing, too short, or uses a weak placeholder.`
    );
  }
}

function sha256Buffer(value: string): Buffer {
  return crypto.createHash('sha256').update(value, 'utf8').digest();
}

function hashPasscodeScrypt(passcode: string, saltHex?: string): { salt: string; hash: string } {
  const salt = saltHex || crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(passcode, salt, 64).toString('hex');
  return { salt, hash: derived };
}

function verifyPasscodeScrypt(passcode: string, store: ClaimedAdminStore): boolean {
  if (!store.salt || !store.hash) return false;
  const derivedBuf = crypto.scryptSync(passcode, store.salt, 64);
  const storedBuf = Buffer.from(store.hash, 'hex');
  if (derivedBuf.length !== storedBuf.length) return false;
  return crypto.timingSafeEqual(derivedBuf, storedBuf);
}

function readClaimedStore(storePath: string): ClaimedAdminStore | null {
  if (!fs.existsSync(storePath)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(storePath, 'utf-8')) as Partial<ClaimedAdminStore>;
    if (
      raw &&
      typeof raw.salt === 'string' &&
      raw.salt.length >= 16 &&
      typeof raw.hash === 'string' &&
      raw.hash.length >= 64
    ) {
      return {
        salt: raw.salt,
        hash: raw.hash,
        claimedAtUtc: typeof raw.claimedAtUtc === 'string' ? raw.claimedAtUtc : '',
      };
    }
  } catch {
    // ignore malformed store
  }
  return null;
}

export function createAdminAuthManager(options?: AdminAuthManagerOptions) {
  const storePath = options?.storePath ?? defaultClaimStorePath();
  const revocationStorePath =
    options?.revocationStorePath ?? defaultRevocationStorePath();
  const sessionSecretPath = path.join(path.dirname(storePath), '.session_secret');
  const getEnvPasscode =
    options?.getEnvPasscode ?? (() => process.env.ADMIN_PASSCODE);
  const getEnvSetupToken =
    options?.getEnvSetupToken ??
    (() => process.env.ADMIN_SETUP_TOKEN ?? process.env.SETUP_KEY);
  const getSessionSecret =
    options?.getSessionSecret ?? (() => process.env.SESSION_SECRET);
  const isProduction =
    options?.isProduction ?? (process.env.NODE_ENV === 'production');

  const revokedTokens = new Map<string, { exp: number; revokedAt: string }>();

  function loadRevocationStore(): void {
    if (!fs.existsSync(revocationStorePath)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(revocationStorePath, 'utf-8')) as Record<
        string,
        { exp?: number; revokedAt?: string }
      >;
      const now = Date.now();
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        for (const [key, val] of Object.entries(raw)) {
          if (val && typeof val.exp === 'number' && val.exp > now) {
            revokedTokens.set(key, {
              exp: val.exp,
              revokedAt: val.revokedAt || new Date().toISOString(),
            });
          }
        }
      }
    } catch {
      // ignore malformed revocation store
    }
  }

  // Load existing persistent revocation state on startup
  loadRevocationStore();

  function saveRevocationStore(): void {
    const now = Date.now();
    const cleanStore: Record<string, { exp: number; revokedAt: string }> = {};
    for (const [key, val] of revokedTokens.entries()) {
      if (val.exp > now) {
        cleanStore[key] = val;
      } else {
        revokedTokens.delete(key);
      }
    }
    try {
      atomicWriteJsonSync(revocationStorePath, cleanStore, {
        pretty: false,
        preserveBackup: false,
      });
      try {
        fs.chmodSync(revocationStorePath, 0o600);
      } catch {
        // ignore chmod errors if unsupported by filesystem
      }
    } catch {
      // ignore persistence errors if path is unwritable in test fixtures
    }
  }

  function getSigningKey(): Buffer {
    const raw = (getSessionSecret() ?? '').trim();
    if (isProduction) {
      const check = validateSessionSecret(raw, true);
      if (!check.valid) {
        if (!options?.getSessionSecret) {
          if (!warnedInvalidProductionSecret) {
            console.warn(
              `[Security Warning] ${check.error}. Falling back to secure local persistent session key.`
            );
            warnedInvalidProductionSecret = true;
          }
          return getOrCreateFallbackSigningKey(sessionSecretPath);
        }
        throw new Error(
          `[Security Fatal] Production security configuration error: ${check.error}. SESSION_SECRET environment variable is missing or invalid.`
        );
      }
      return crypto.createHash('sha256').update(raw).digest();
    }
    if (raw.length >= 32 && validateSessionSecret(raw, false).valid) {
      return crypto.createHash('sha256').update(raw).digest();
    }
    return DEV_FALLBACK_SIGNING_KEY || RUNTIME_FALLBACK_SIGNING_KEY;
  }

  function getConfiguredSource(): 'env' | 'claimed' | 'unclaimed' {
    const envPass = (getEnvPasscode() ?? '').trim();
    if (envPass.length > 0) return 'env';
    if (readClaimedStore(storePath)) return 'claimed';
    return 'unclaimed';
  }

  function signToken(): string {
    const now = Date.now();
    const payloadObj = {
      role: 'admin',
      jti: crypto.randomBytes(16).toString('hex'),
      iat: now,
      exp: now + TOKEN_TTL_MS,
    };
    const payloadB64 = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
    const sigB64 = crypto
      .createHmac('sha256', getSigningKey())
      .update(payloadB64)
      .digest('base64url');
    return `${payloadB64}.${sigB64}`;
  }

  function verifyToken(token: string | null | undefined): boolean {
    if (!token || typeof token !== 'string') return false;
    const dot = token.indexOf('.');
    if (dot <= 0) return false;
    const payloadB64 = token.slice(0, dot);
    const sigB64 = token.slice(dot + 1);
    if (!payloadB64 || !sigB64) return false;

    let signingKey: Buffer;
    try {
      signingKey = getSigningKey();
    } catch {
      return false;
    }

    const expectedSigB64 = crypto
      .createHmac('sha256', signingKey)
      .update(payloadB64)
      .digest('base64url');

    const sigBuf = Buffer.from(sigB64, 'utf8');
    const expectedBuf = Buffer.from(expectedSigB64, 'utf8');
    if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
      return false;
    }

    try {
      const parsed = JSON.parse(
        Buffer.from(payloadB64, 'base64url').toString('utf8')
      ) as { role?: string; jti?: string; exp?: number; iat?: number };

      if (parsed.role !== 'admin') return false;
      if (typeof parsed.exp !== 'number' || typeof parsed.iat !== 'number') return false;
      const now = Date.now();
      if (now > parsed.exp || now < parsed.iat - 60_000) return false;

      // Check token revocation by token string or jti
      if (revokedTokens.has(token)) return false;
      if (typeof parsed.jti === 'string' && revokedTokens.has(parsed.jti)) return false;

      return true;
    } catch {
      return false;
    }
  }

  function extractBearerToken(req: Pick<Request, 'headers'>): string | null {
    // Firebase ID tokens occupy Authorization: Bearer for user-scoped routes.
    // Admin HMAC sessions use a separate header so both identities can coexist.
    const adminHeader = req.headers['x-admin-token'];
    if (typeof adminHeader === 'string' && adminHeader.trim()) {
      return adminHeader.trim();
    }
    const raw = req.headers.authorization;
    if (!raw || typeof raw !== 'string') return null;
    const m = raw.match(/^Bearer\s+(.+)$/i);
    return m ? m[1].trim() : null;
  }

  function getStatus(req?: Pick<Request, 'headers'>): AdminAuthStatus {
    const source = getConfiguredSource();
    const token = req ? extractBearerToken(req) : null;
    return {
      authRequired: true,
      configuredSource: source,
      needsSetup: source === 'unclaimed',
      authenticated: verifyToken(token),
    };
  }

  function claimFirstPasscode(
    passcode: string,
    optionsOrToken?: string | { setupToken?: string }
  ): {
    ok: boolean;
    statusCode: number;
    token?: string;
    error?: string;
  } {
    // Prevent concurrent claims across threads/requests targeting the same store
    if (activeClaimLocks.has(storePath)) {
      return {
        ok: false,
        statusCode: 409,
        error: 'Admin setup is already in progress.',
      };
    }

    activeClaimLocks.add(storePath);
    try {
      const source = getConfiguredSource();
      if (source !== 'unclaimed') {
        return {
          ok: false,
          statusCode: 409,
          error: 'Admin passcode is already configured. Please sign in instead.',
        };
      }

      const configuredSetupToken = (getEnvSetupToken() ?? '').trim();
      const providedToken = (
        typeof optionsOrToken === 'string' ? optionsOrToken : optionsOrToken?.setupToken ?? ''
      ).trim();

      // In production: enforce that setup is explicitly authorized via ADMIN_SETUP_TOKEN
      if (isProduction) {
        if (!configuredSetupToken) {
          return {
            ok: false,
            statusCode: 403,
            error:
              'First-run admin setup is locked in production. Configure ADMIN_PASSCODE or ADMIN_SETUP_TOKEN in the deployment environment.',
          };
        }
        if (!providedToken) {
          return {
            ok: false,
            statusCode: 403,
            error: 'Admin setup token is required to authorize initial setup in production.',
          };
        }
        const provBuf = Buffer.from(providedToken, 'utf8');
        const confBuf = Buffer.from(configuredSetupToken, 'utf8');
        if (provBuf.length !== confBuf.length || !crypto.timingSafeEqual(provBuf, confBuf)) {
          return {
            ok: false,
            statusCode: 403,
            error: 'Invalid admin setup token.',
          };
        }
      } else if (configuredSetupToken) {
        // In development/test with configured setup token: enforce authorization
        const provBuf = Buffer.from(providedToken, 'utf8');
        const confBuf = Buffer.from(configuredSetupToken, 'utf8');
        if (provBuf.length !== confBuf.length || !crypto.timingSafeEqual(provBuf, confBuf)) {
          return {
            ok: false,
            statusCode: 403,
            error: 'Invalid admin setup token.',
          };
        }
      }

      const trimmed = typeof passcode === 'string' ? passcode.trim() : '';
      if (trimmed.length < 6 || trimmed.length > 128) {
        return {
          ok: false,
          statusCode: 400,
          error: 'Choose an admin passcode between 6 and 128 characters.',
        };
      }

      const { salt, hash } = hashPasscodeScrypt(trimmed);
      const payload: ClaimedAdminStore = {
        salt,
        hash,
        claimedAtUtc: new Date().toISOString(),
      };

      atomicWriteJsonSync(storePath, payload, { pretty: true, preserveBackup: false });
      try {
        fs.chmodSync(storePath, 0o600);
      } catch {
        // ignore chmod errors on unsupported filesystems
      }

      return {
        ok: true,
        statusCode: 201,
        token: signToken(),
      };
    } finally {
      activeClaimLocks.delete(storePath);
    }
  }

  function loginWithPasscode(passcode: string): {
    ok: boolean;
    statusCode: number;
    token?: string;
    error?: string;
  } {
    const source = getConfiguredSource();
    if (source === 'unclaimed') {
      return {
        ok: false,
        statusCode: 428,
        error: 'Admin passcode is not configured yet. Complete one-time setup first.',
      };
    }

    const candidate = typeof passcode === 'string' ? passcode.trim() : '';
    if (!candidate) {
      return {
        ok: false,
        statusCode: 401,
        error: 'Admin passcode is required.',
      };
    }

    if (source === 'env') {
      const envPass = (getEnvPasscode() ?? '').trim();
      const valid = crypto.timingSafeEqual(sha256Buffer(candidate), sha256Buffer(envPass));
      if (!valid) {
        return { ok: false, statusCode: 401, error: 'Invalid admin passcode.' };
      }
      return { ok: true, statusCode: 200, token: signToken() };
    }

    const store = readClaimedStore(storePath);
    if (!store || !verifyPasscodeScrypt(candidate, store)) {
      return { ok: false, statusCode: 401, error: 'Invalid admin passcode.' };
    }
    return { ok: true, statusCode: 200, token: signToken() };
  }

  function revokeToken(reqOrToken: string | Pick<Request, 'headers'>): void {
    const token =
      typeof reqOrToken === 'string'
        ? reqOrToken
        : extractBearerToken(reqOrToken);

    if (!token) return;

    const dot = token.indexOf('.');
    let exp = Date.now() + TOKEN_TTL_MS;
    let jti: string | undefined;

    if (dot > 0) {
      try {
        const parsed = JSON.parse(
          Buffer.from(token.slice(0, dot), 'base64url').toString('utf8')
        ) as { jti?: string; exp?: number };
        if (typeof parsed.exp === 'number') exp = parsed.exp;
        if (typeof parsed.jti === 'string') jti = parsed.jti;
      } catch {
        // keep default exp
      }
    }

    const entry = { exp, revokedAt: new Date().toISOString() };
    revokedTokens.set(token, entry);
    if (jti) {
      revokedTokens.set(jti, entry);
    }

    saveRevocationStore();
  }

  function requireAdminAuth(req: Request, res: Response, next: NextFunction): void {
    const token = extractBearerToken(req);
    if (verifyToken(token)) {
      next();
      return;
    }
    const source = getConfiguredSource();
    res.status(401).json({
      error:
        source === 'unclaimed'
          ? 'Admin setup required before modifying workspace state.'
          : 'Authentication required. Sign in with your admin passcode.',
      code: source === 'unclaimed' ? 'ADMIN_SETUP_REQUIRED' : 'AUTH_REQUIRED',
      needsSetup: source === 'unclaimed',
    });
  }

  function requireAdminOnRefresh(req: Request, res: Response, next: NextFunction): void {
    if (isTruthyRefreshFlag(req.query?.refresh) || isTruthyRefreshFlag(req.body?.refresh)) {
      requireAdminAuth(req, res, next);
      return;
    }
    next();
  }

  return {
    getStatus,
    claimFirstPasscode,
    loginWithPasscode,
    revokeToken,
    verifyToken,
    requireAdminAuth,
    requireAdminOnRefresh,
    getSigningKey,
  };
}

export function isTruthyRefreshFlag(val: unknown): boolean {
  return val === '1' || val === 'true' || val === true;
}

export const adminAuth = createAdminAuthManager();

