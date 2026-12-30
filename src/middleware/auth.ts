import type { Request, Response, NextFunction } from 'express';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { adminAuth as firebaseAdminAuth } from '../lib/firebase-admin.ts';
import { adminAuth as passcodeAdminAuth } from '../../server/adminAuth.ts';

export interface AuthRequest extends Request {
  user?: DecodedIdToken;
  authMethod?: 'firebase' | 'admin_passcode';
}

export interface AuthMiddlewareOptions {
  verifyIdToken?: (token: string) => Promise<DecodedIdToken>;
  verifyAdminSessionToken?: (token: string | null) => boolean;
  getAdminUids?: () => string[];
  getAdminEmails?: () => string[];
}

function parseCsvEnv(raw: string | undefined, lowercase = false): string[] {
  return (raw ?? '')
    .split(',')
    .map((entry) => (lowercase ? entry.trim().toLowerCase() : entry.trim()))
    .filter(Boolean);
}

export function isAdminUser(
  user: DecodedIdToken | undefined,
  authMethod: AuthRequest['authMethod'],
  allowlist: { adminUids: string[]; adminEmails: string[] } = {
    adminUids: parseCsvEnv(process.env.AIMI_ADMIN_UIDS),
    adminEmails: parseCsvEnv(process.env.AIMI_ADMIN_EMAILS, true),
  },
): boolean {
  if (!user) return false;
  if (authMethod === 'admin_passcode') return true;
  const claims = user as DecodedIdToken & { admin?: unknown; role?: unknown };
  if (claims.admin === true || claims.role === 'admin') return true;
  if (typeof user.uid === 'string' && allowlist.adminUids.includes(user.uid)) return true;
  if (
    user.email_verified === true &&
    typeof user.email === 'string' &&
    allowlist.adminEmails.includes(user.email.trim().toLowerCase())
  ) {
    return true;
  }
  return false;
}

export function createAuthMiddleware(options: AuthMiddlewareOptions = {}) {
  const verifyIdToken = options.verifyIdToken ?? ((token: string) => firebaseAdminAuth.verifyIdToken(token));
  const verifyAdminSessionToken =
    options.verifyAdminSessionToken ?? ((token: string | null) => passcodeAdminAuth.verifyToken(token));
  const getAdminUids = options.getAdminUids ?? (() => parseCsvEnv(process.env.AIMI_ADMIN_UIDS));
  const getAdminEmails = options.getAdminEmails ?? (() => parseCsvEnv(process.env.AIMI_ADMIN_EMAILS, true));

  const requireAuth = async (
    req: AuthRequest,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Unauthorized: Missing token' });
      return;
    }

    const token = authHeader.slice('Bearer '.length).trim();
    if (!token) {
      res.status(401).json({ error: 'Unauthorized: Empty token' });
      return;
    }

    if (verifyAdminSessionToken(token)) {
      req.authMethod = 'admin_passcode';
      req.user = {
        uid: 'admin-session',
        email: '',
        email_verified: true,
        admin: true,
      } as unknown as DecodedIdToken;
      next();
      return;
    }

    if (token.split('.').length !== 3) {
      res.status(401).json({ error: 'Unauthorized: Invalid token' });
      return;
    }

    try {
      req.user = await verifyIdToken(token);
      req.authMethod = 'firebase';
      next();
      return;
    } catch (_error) {
      res.status(401).json({ error: 'Unauthorized: Invalid token' });
      return;
    }
  };

  const requireAdminRole = (
    req: AuthRequest,
    res: Response,
    next: NextFunction,
  ): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Unauthorized: Authentication required' });
      return;
    }
    const adminUids = getAdminUids();
    const adminEmails = getAdminEmails();
    if (!isAdminUser(req.user, req.authMethod, { adminUids, adminEmails })) {
      res.status(403).json({ error: 'Forbidden: Admin privileges required' });
      return;
    }
    next();
  };

  return { requireAuth, requireAdminRole };
}

const defaultAuthMiddleware = createAuthMiddleware();
export const requireAuth = defaultAuthMiddleware.requireAuth;
export const requireAdminRole = defaultAuthMiddleware.requireAdminRole;

