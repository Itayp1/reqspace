import bcrypt from 'bcryptjs';
import { Request, Response, NextFunction } from 'express';
import type { Transaction } from 'sequelize';
import { timingSafeEqual } from 'crypto';
import jwt from 'jsonwebtoken';
import { UserRepository, IUserRecord } from '../repositories/UserRepository';
import { SystemConfigRepository, getServerSettings } from '../repositories/SystemConfigRepository';
import { WorkspaceRepository } from '../repositories/WorkspaceRepository';
import { getJwtSecret } from '../utils/secrets';
import { AccessTokenRepository } from '../repositories/AccessTokenRepository';

export type AuthUser = IUserRecord;

export interface AuthRequest extends Request {
  user?: AuthUser;
  /** Set to 'token' when the request was authenticated by an access token (Bearer) rather than the session cookie. */
  authVia?: 'token';
  /** Cookie sessions: when the user signed in (seconds); 0 for a session from before this was recorded. */
  authTime?: number;
  // Route params are always single strings for our routes. The installed
  // express types widen these to `string | string[]`; narrow them here so the
  // (strictly-typed) repositories can be called with `req.params.x` directly.
  params: Record<string, string>;
}

/**
 * CONFLICT-SESSION: who wrote a version. The user comes from the auth middleware, never from the client; the client
 * session (one id per browser profile / Electron app, header X-Client-Session) is only trusted together with it, so a
 * forged id can at most hide the caller's own conflicts. Anything not 22-64 base64url characters counts as no session.
 */
export function originOf(req: AuthRequest): { userId: string; session: string | null } {
  const raw = req.get('x-client-session');
  return { userId: String(req.user!._id), session: raw && /^[A-Za-z0-9_-]{22,64}$/.test(raw) ? raw : null };
}

/** authTime (seconds) is when the user really signed in; a refresh passes the old one on (access tokens need a recent sign-in). */
export function signToken(userId: string, ttlDays: number, tokenVersion = 0, authTime = Math.floor(Date.now() / 1000)): string {
  const secret = getJwtSecret();
  if (!secret) throw new Error('JWT_SECRET is not configured');
  return jwt.sign({ sub: userId, tokenVersion, auth_time: authTime }, secret, {
    expiresIn: `${ttlDays}d`,
  });
}

// Defaults to secure cookies in production (session token never sent over
// plain HTTP — required once this is a public, multi-tenant SaaS). Explicit
// "Never" opts back out for self-hosted deployments that are
// intentionally HTTP-only on a trusted network (e.g. behind Tailscale). The
// choice ('auto' | 'on' | 'off') lives in Admin > Settings > Server.
// "auto" follows the request: Secure only when it came over HTTPS (directly, or X-Forwarded-Proto from a TLS proxy),
// because a browser refuses to store a Secure cookie from a plain-HTTP, non-localhost origin (login would fail).
export function cookieSecure(req?: Request): boolean {
  const mode = getServerSettings().cookieSecure;
  if (mode !== 'auto') return mode === 'on';
  if (process.env.NODE_ENV !== 'production') return false;
  if (!req) return true;
  return req.secure || String(req.headers?.['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
}

// The attributes that identify the auth cookie. `clearCookie` only removes a
// cookie when these match what was used to set it — a mismatch on secure /
// sameSite / path leaves the session cookie in place (CR#16), so both helpers
// derive their options from here.
function authCookieOptions(res: Response) {
  return {
    httpOnly: true,
    secure: cookieSecure(res.req),
    sameSite: 'lax' as const,
    path: '/',
  };
}

// Readable-by-script companion to the httpOnly `token` cookie. It carries no
// identity or secret — only "a session was issued" — so the client can skip
// calling the API at all when it is absent. It is a hint, never an authority:
// every request is still authorized by the httpOnly token.
export const SESSION_FLAG_COOKIE = 'logged_in';

function sessionFlagCookieOptions(res: Response) {
  return { ...authCookieOptions(res), httpOnly: false };
}

export function setCookieToken(res: Response, token: string, ttlDays: number) {
  const maxAge = ttlDays * 24 * 60 * 60 * 1000;
  res.cookie('token', token, { ...authCookieOptions(res), maxAge });
  res.cookie(SESSION_FLAG_COOKIE, '1', { ...sessionFlagCookieOptions(res), maxAge });
}

/** Clears the auth cookies using the exact attributes they were set with. */
export function clearAuthCookie(res: Response) {
  res.clearCookie('token', authCookieOptions(res));
  res.clearCookie(SESSION_FLAG_COOKIE, sessionFlagCookieOptions(res));
}

/**
 * Offline / single-user mode (the `--offline` command-line flag, passed only by the desktop app's
 * "skip sign-in" option): no login and no internet needed. Only honoured for
 * connections from this machine — the real socket peer, not X-Forwarded-For.
 */
export function isOfflineMode(): boolean {
  // A flag, not an env var: a server's .env or environment can never switch sign-in off.
  return process.argv.includes('--offline');
}

function isLoopbackPeer(req: Request): boolean {
  const ip = (req.socket?.remoteAddress || '').replace(/^::ffff:/, '');
  return ip === '127.0.0.1' || ip === '::1';
}

/** The Host header must name this machine; a rebound DNS name (evil.com -> 127.0.0.1) fails it. */
function isLocalHost(req: Request): boolean {
  const host = String(req.headers?.host || '').replace(/:\d+$/, '').toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
}

/**
 * Loopback alone is not enough: any script or process on this machine is on loopback. The desktop app makes a
 * random secret per launch, hands it to this server in the environment and adds it to its own window's requests.
 * No secret configured = nobody gets in.
 */
function hasOfflineSecret(req: Request): boolean {
  const expected = Buffer.from(process.env.REQSPACE_OFFLINE_SECRET || '');
  const given = Buffer.from(String(req.headers?.['x-reqspace-offline'] || ''));
  return expected.length > 0 && given.length === expected.length && timingSafeEqual(given, expected);
}

const OFFLINE_EMAIL = 'local@reqspace.local';

async function getOrCreateOfflineUser() {
  let user = await UserRepository.findByEmail(OFFLINE_EMAIL);
  if (!user) {
    user = await UserRepository.create({
      name: 'Local User',
      email: OFFLINE_EMAIL,
      passwordHash: null,
      authType: 'local',
      isSuperAdmin: true,
    });
    await createPersonalWorkspace(user);
  }
  return user;
}

/** Creates personal workspace for a new user */
export async function createPersonalWorkspace(user: any, transaction?: Transaction) {
  const workspace = await WorkspaceRepository.create({
    name: `${user.name}'s Workspace`,
    description: 'Personal workspace',
    ownerId: user.id || user._id,
    isPersonal: true,
  }, transaction);
  const { EnvironmentRepository } = await import('../repositories/EnvironmentRepository');
  await EnvironmentRepository.upsertGlobal(workspace.id || (workspace as any)._id, [], undefined, { transaction });
}

// While a forced password change is pending, only the endpoints the change
// flow itself needs are usable; everything else is blocked server-side so the
// client modal cannot be bypassed with direct API calls (A5.6).
const MUST_CHANGE_PASSWORD_ALLOWED = ['/api/auth/me', '/api/auth/change-password', '/api/auth/logout', '/api/auth/config'];
function isAllowedWhileMustChangePassword(req: Request): boolean {
  const path = (req.originalUrl || req.url || '').split('?')[0].replace(/\/+$/, '');
  return MUST_CHANGE_PASSWORD_ALLOWED.includes(path);
}

/** Main auth middleware – validates the JWT session cookie (or auto-signs-in the local user in offline mode) */
export async function authenticate(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    // Several routers mounted under /api each start with `router.use(authenticate)`, so one request can
    // pass through this middleware repeatedly. Once it has been authenticated, don't hit the DB again.
    if (req.user) return next();

    const config = await SystemConfigRepository.getConfig();
    const ttlDays = config?.auth.jwtTtlDays ?? 7;
    const refreshHours = config?.auth.jwtRefreshHoursBeforeExpiry ?? 24;

    // ── Offline mode: sign in the local user automatically ─────────────────
    if (isOfflineMode()) {
      if (!isLoopbackPeer(req) || !isLocalHost(req) || !hasOfflineSecret(req)) {
        return res.status(403).json({ message: 'Offline mode is only available from the desktop app on this machine' });
      }
      const user = await getOrCreateOfflineUser();
      if (user.status !== 'active') return res.status(403).json({ message: 'Account suspended' });
      setCookieToken(res, signToken(String(user._id), ttlDays, user.tokenVersion ?? 0), ttlDays);
      req.user = user;
      return next();
    }

    // ── Access token (Authorization: Bearer) ────────────────────────────────
    // Same live permissions as the creator's session (no scopes). No cookie is issued or refreshed.
    const authz = req.headers?.authorization;
    if (typeof authz === 'string' && /^Bearer\s/i.test(authz)) {
      const bad = (status: number, code: string, message: string) => res.status(status).json({ message, code });
      const row = await AccessTokenRepository.findByToken(authz.replace(/^Bearer\s+/i, '').trim());
      if (!row) return bad(401, 'TOKEN_INVALID', 'Invalid access token');
      if (row.revokedAt) return bad(401, 'TOKEN_REVOKED', 'Access token was revoked');
      if (new Date(row.expiresAt).getTime() <= Date.now()) return bad(401, 'TOKEN_EXPIRED', 'Access token expired');
      const tokenUser = await UserRepository.findById(String(row.userId));
      if (!tokenUser || tokenUser.status !== 'active') return bad(401, 'TOKEN_INVALID', 'User not found or suspended');
      if (tokenUser.isSuperAdmin) return bad(403, 'TOKEN_SUPERADMIN_FORBIDDEN', 'Access tokens cannot be used by super admins');
      if (tokenUser.mustChangePassword) return bad(403, 'PASSWORD_CHANGE_REQUIRED', 'Password change required');
      await AccessTokenRepository.touch(row).catch(() => {});
      req.user = tokenUser;
      req.authVia = 'token';
      return next();
    }

    // ── JWT Cookie validation ───────────────────────────────────────────────
    const token = req.cookies?.token;
    if (!token) {
      return res.status(401).json({ message: 'Not authenticated' });
    }

    const secret = getJwtSecret();
    if (!secret) return res.status(503).json({ message: 'JWT_SECRET is not configured', code: 'SECRET_MISSING' });
    let payload: jwt.JwtPayload;
    try {
      payload = jwt.verify(token, secret) as jwt.JwtPayload;
    } catch {
      clearAuthCookie(res);
      return res.status(401).json({ message: 'Session expired' });
    }

    const user = await UserRepository.findById(String(payload.sub));
    if (!user || user.status !== 'active') {
      clearAuthCookie(res);
      return res.status(401).json({ message: 'User not found or suspended' });
    }

    // Token-version check: logout and password-change bump the DB counter,
    // so tokens minted before that event are immediately rejected (A4.2/A5.8).
    if ((payload.tokenVersion ?? 0) !== (user.tokenVersion ?? 0)) {
      clearAuthCookie(res);
      return res.status(401).json({ message: 'Session invalidated' });
    }

    // Auto-refresh: if token expires within refreshHours, issue new token
    const exp = payload.exp!;
    const now = Math.floor(Date.now() / 1000);
    const refreshThreshold = refreshHours * 3600;
    if (exp - now < refreshThreshold) {
      const newToken = signToken(String(user._id), ttlDays, user.tokenVersion, payload.auth_time ?? 0);
      setCookieToken(res, newToken, ttlDays);
    }

    if (user.mustChangePassword && !isAllowedWhileMustChangePassword(req)) {
      return res.status(403).json({ message: 'Password change required', code: 'PASSWORD_CHANGE_REQUIRED' });
    }

    req.user = user;
    req.authTime = typeof payload.auth_time === 'number' ? payload.auth_time : 0;
    next();
  } catch (err) {
    next(err);
  }
}

/** Require SuperAdmin */
export function requireSuperAdmin(req: AuthRequest, res: Response, next: NextFunction) {
  if (!req.user?.isSuperAdmin) {
    return res.status(403).json({ message: 'Super admin access required' });
  }
  next();
}

const REAUTH_WINDOW_SEC = 10 * 60;

/**
 * Proof that it is really the signed-in user, asked before actions a stolen session must not reach: the account password,
 * or for an account without one (SSO) a sign-in in the last REAUTH_WINDOW_SEC. Answers 403 REAUTH_REQUIRED and returns
 * false when not. The desktop app's offline mode signs its one local user in on every request: nothing to prove there.
 */
export async function reauthenticate(req: AuthRequest, res: Response, password: unknown, messages: { password: string; signIn: string }): Promise<boolean> {
  if (isOfflineMode()) return true;
  const user = req.user!;
  const ok = user.passwordHash
    ? typeof password === 'string' && !!password && await bcrypt.compare(password, user.passwordHash)
    : Math.floor(Date.now() / 1000) - (req.authTime ?? 0) <= REAUTH_WINDOW_SEC;
  if (!ok) res.status(403).json({ message: user.passwordHash ? messages.password : messages.signIn, code: 'REAUTH_REQUIRED' });
  return ok;
}
