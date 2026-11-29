import crypto from 'node:crypto';
import type express from 'express';
import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import firebaseConfig from '../../firebase-applet-config.json' with { type: 'json' };

export const PRIMARY_ADMIN_EMAIL = 'vansim123321@gmail.com';

function getAdminEmailAllowlist(): Set<string> {
  const allowlist = new Set<string>([PRIMARY_ADMIN_EMAIL]);
  const extra = process.env.ADMIN_EMAIL || '';
  for (const part of extra.split(',')) {
    const cleaned = part.trim().toLowerCase();
    if (cleaned) {
      allowlist.add(cleaned);
    }
  }
  return allowlist;
}

const MEDIA_SIGNING_SECRET =
  process.env.MEDIA_SIGNING_SECRET && process.env.MEDIA_SIGNING_SECRET.trim().length >= 16
    ? process.env.MEDIA_SIGNING_SECRET.trim()
    : crypto.randomBytes(32).toString('hex');

export interface AuthenticatedUser {
  uid: string;
  email: string;
  emailVerified: boolean;
  displayName: string;
  isAdmin: boolean;
}

export interface AuthenticatedRequest extends express.Request {
  authUser?: AuthenticatedUser;
}

function getFirebaseAdminAuth() {
  if (!firebaseConfig?.projectId || firebaseConfig.projectId === 'remixed-project-id') {
    return null;
  }
  const app = getApps().length
    ? getApp()
    : initializeApp({ projectId: firebaseConfig.projectId });
  return getAuth(app);
}

export function isAdminEmail(email: string | undefined, emailVerified: boolean): boolean {
  if (!email || !emailVerified) return false;
  return getAdminEmailAllowlist().has(email.trim().toLowerCase());
}

export function extractRequestAuthToken(req: express.Request): string | null {
  const customHeader = req.headers['x-firebase-auth'];
  const rawCustom = Array.isArray(customHeader) ? customHeader[0] : customHeader;
  if (typeof rawCustom === 'string' && rawCustom.trim()) {
    const cleaned = rawCustom.trim();
    return cleaned.startsWith('Bearer ') ? cleaned.slice('Bearer '.length).trim() || null : cleaned;
  }

  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return null;
  }
  const token = header.slice('Bearer '.length).trim();
  return token || null;
}

export async function verifyRequestAuthToken(
  req: express.Request,
): Promise<AuthenticatedUser | null> {
  const token = extractRequestAuthToken(req);
  if (!token) return null;

  // Support Supabase JWT verification when SUPABASE_URL + SUPABASE_ANON_KEY are configured
  const providerHint = req.headers['x-auth-provider'];
  if (
    providerHint === 'supabase' &&
    process.env.SUPABASE_URL &&
    (process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY)
  ) {
    try {
      const apiKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY || '';
      const resp = await fetch(`${process.env.SUPABASE_URL.replace(/\/$/, '')}/auth/v1/user`, {
        headers: {
          Authorization: `Bearer ${token}`,
          apikey: apiKey,
        },
      });
      if (resp.ok) {
        const user = (await resp.json()) as {
          id?: string;
          email?: string;
          email_confirmed_at?: string | null;
          user_metadata?: { full_name?: string };
        };
        if (user.id && user.email) {
          const verified = Boolean(user.email_confirmed_at);
          return {
            uid: user.id,
            email: user.email,
            emailVerified: verified,
            displayName: user.user_metadata?.full_name || user.email.split('@')[0],
            isAdmin: isAdminEmail(user.email, verified),
          };
        }
      }
    } catch {
      return null;
    }
    return null;
  }

  // Standard Firebase ID token verification (requires zero IAM permissions)
  const adminAuth = getFirebaseAdminAuth();
  if (!adminAuth) return null;
  try {
    const decoded = await adminAuth.verifyIdToken(token);
    const email = typeof decoded.email === 'string' ? decoded.email : '';
    const emailVerified =
      Boolean(decoded.email_verified) ||
      decoded.firebase?.sign_in_provider === 'google.com';
    return {
      uid: decoded.uid,
      email,
      emailVerified,
      displayName:
        typeof decoded.name === 'string' && decoded.name.trim()
          ? decoded.name.trim()
          : email.split('@')[0] || 'Creator',
      isAdmin: isAdminEmail(email, emailVerified),
    };
  } catch {
    return null;
  }
}

export async function requireAuth(
  req: AuthenticatedRequest,
  res: express.Response,
  next: express.NextFunction,
): Promise<void> {
  const user = await verifyRequestAuthToken(req);
  if (!user) {
    res.status(401).json({ error: 'Authentication required. Please sign in to continue.' });
    return;
  }
  req.authUser = user;
  next();
}

export async function requireAdmin(
  req: AuthenticatedRequest,
  res: express.Response,
  next: express.NextFunction,
): Promise<void> {
  const user = await verifyRequestAuthToken(req);
  if (!user) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  if (!user.isAdmin) {
    res.status(403).json({ error: 'Administrator permission required.' });
    return;
  }
  req.authUser = user;
  next();
}

export function canAccessJob(
  jobOwnerUid: string | undefined,
  actor: AuthenticatedUser,
): boolean {
  if (actor.isAdmin) return true;
  if (!jobOwnerUid) return false;
  return jobOwnerUid === actor.uid;
}

export function signMediaToken(
  jobId: string,
  ownerUid: string,
  kind: string,
  ttlSeconds = 7200,
): { token: string; expires: number } {
  const expires = Math.floor(Date.now() / 1000) + ttlSeconds;
  const payload = `${jobId}:${ownerUid}:${kind}:${expires}`;
  const sig = crypto
    .createHmac('sha256', MEDIA_SIGNING_SECRET)
    .update(payload)
    .digest('base64url');
  return { token: sig, expires };
}

export function verifyMediaToken(
  token: string,
  expires: number,
  jobId: string,
  ownerUid: string,
  kind: string,
): boolean {
  if (!token || !Number.isFinite(expires)) return false;
  if (Math.floor(Date.now() / 1000) > expires) return false;
  const payload = `${jobId}:${ownerUid}:${kind}:${expires}`;
  const expected = crypto
    .createHmac('sha256', MEDIA_SIGNING_SECRET)
    .update(payload)
    .digest('base64url');
  const a = Buffer.from(token);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function createRateLimiter(options: {
  windowMs: number;
  maxRequests: number;
  keyPrefix?: string;
}): express.RequestHandler {
  const hits = new Map<string, number[]>();

  return (req, res, next) => {
    const now = Date.now();
    const cutoff = now - options.windowMs;
    const authReq = req as AuthenticatedRequest;
    const subject = authReq.authUser?.uid || req.ip || 'anon';
    const key = `${options.keyPrefix || 'rl'}:${subject}`;

    const timestamps = (hits.get(key) || []).filter((ts) => ts > cutoff);
    if (timestamps.length >= options.maxRequests) {
      res.status(429).json({
        error: 'Too many requests in a short time. Please wait a moment and try again.',
      });
      return;
    }
    timestamps.push(now);
    hits.set(key, timestamps);

    if (hits.size > 5000) {
      for (const [k, list] of hits.entries()) {
        if (list.every((ts) => ts <= cutoff)) {
          hits.delete(k);
        }
      }
    }
    next();
  };
}
