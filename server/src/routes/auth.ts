import { validate } from '../middleware/validate';
import * as schemas from '../schemas/auth.schemas';

import { Router, Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import { BCRYPT_ROUNDS } from '../utils/bcryptRounds';
import crypto from 'crypto';
import { UserRepository } from '../repositories/UserRepository';
import { SqlUser } from '../db/sql-models';
import { SystemConfigRepository, getServerSettings, GUEST_MODE_DEFAULT, publicUrlOf } from '../repositories/SystemConfigRepository';
import { authenticate, AuthRequest, signToken, setCookieToken, clearAuthCookie, createPersonalWorkspace, isOfflineMode, cookieSecure, reauthenticate } from '../middleware/auth';
import { AccessTokenRepository, MAX_ACTIVE_TOKENS_PER_USER, neverExpires } from '../repositories/AccessTokenRepository';
import { zipFiles } from '../utils/zipDir';
import { agentSkillTemplate } from '../utils/agentSkill';
import { logAudit } from '../repositories/AuditLogRepository';
import { counters, rateLimit } from '../middleware/rateLimit';
import { noteRouteError } from '../utils/errorReporter';
import { getJwtSecret } from '../utils/secrets';
import { smtpReady, sendMail, signupMail, resetMail, ssoSignInMail, passwordChangedMail } from '../utils/mailer';
import jwt from 'jsonwebtoken';
import { disconnectUserSockets, invalidateCache, revokeWorkspaceAccess, dropNonMemberSockets, emitToWorkspace } from '../socketUtils';
import { detachForksWithoutSourceAccess } from './forks';
import { fetchIdentity, isOAuthProvider, configKey, OAuthProviderId, OAUTH_PROVIDERS, missingOAuthFields, allowedRedirectUris } from '../utils/oauthProviders';

const router = Router();
const OAUTH_PROVIDERS_LABEL: Record<string, string> = { google: 'Google', github: 'GitHub', microsoft: 'Microsoft', custom: 'SSO' };
// A fixed hash (of random bytes nobody kept), because computing one takes about 0.4 s of every start. Tests use fewer rounds.
const DUMMY_HASH = BCRYPT_ROUNDS === 12 ? '$2a$12$HTaYJ78DjAirp61W9ene1OAqE3wGJQlOpuN8UBTrliLZSQoHCiVWm' : bcrypt.hashSync('not-a-real-password', BCRYPT_ROUNDS);

async function needsSetup() {
  return (await UserRepository.list({ isSuperAdmin: true })).items.length === 0;
}

// The admin setting turns super-admin password login off; the `admin` CLI (cli/admin.ts) turns it back on if SSO breaks.
function adminLoginDisabled(config: { auth?: { disableAdminLogin?: boolean } } | null) {
  return !!config?.auth?.disableAdminLogin;
}

// Login/password-guessing and account-creation throttles — this whole file
// was previously reachable with unlimited attempts per IP.
const loginLimiter = rateLimit({ name: 'login', windowMs: 15 * 60 * 1000, max: () => getServerSettings().rateLimit.loginMax, message: 'Too many login attempts — please try again later.' });
export const registerLimiter = rateLimit({ name: 'register', windowMs: 60 * 60 * 1000, max: () => getServerSettings().rateLimit.registerMax, message: 'Too many accounts created from this address — please try again later.' });
// Creating or regenerating a token checks the account password: guesses are counted per user, as for admin re-authentication.
const tokenReauthLimiter = rateLimit({ name: 'token-reauth', windowMs: 15 * 60 * 1000, max: () => getServerSettings().rateLimit.loginMax, message: 'Too many attempts — please try again later.', keyBy: (req) => String((req as AuthRequest).user!._id) });
const resetLimiter = rateLimit({ name: 'reset', windowMs: 60 * 60 * 1000, max: () => getServerSettings().rateLimit.registerMax, message: 'Too many reset requests — please try again later.' });

// R5.5: per-account throttle on FAILED logins, independent of the client IP, so
// rotating source addresses (spoofed X-Forwarded-For, botnets) can't brute-force one account.
const FAILED_LOGIN_MAX = 20;
const FAILED_LOGIN_WINDOW_MS = 15 * 60 * 1000;
function loginKey(email: unknown) { return String(email ?? '').trim().toLowerCase(); }
// SEC16: a device that logged in before gets its own counter, so a stranger's failures
// for the same email can't lock it out. The cookie is an HMAC, so it can't be forged.
const DEVICE_COOKIE = 'rs_device';
const DEVICE_MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;
function deviceToken(key: string): string | null {
  const secret = getJwtSecret();
  return secret ? crypto.createHmac('sha256', secret).update('device:' + key).digest('hex') : null;
}
function isKnownDevice(req: Request, key: string): boolean {
  const given = req.cookies?.[DEVICE_COOKIE];
  const expected = deviceToken(key);
  if (typeof given !== 'string' || !expected) return false;
  const a = Buffer.from(given), b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
// Counted in `counters`: Redis when configured (shared by every instance), else this process.
const failKey = (key: string) => `login-fail:${key}`;
const loginBlocked = async (key: string) => (await counters.get(failKey(key))) >= FAILED_LOGIN_MAX;
const noteLoginFailure = (key: string) => counters.incr(failKey(key), FAILED_LOGIN_WINDOW_MS);
/** Both failed sign-in counters of this address (strangers' devices and known ones): after an admin's password reset. */
export const clearLoginFailures = (email: string) => counters.del(failKey(loginKey(email)), failKey('device:' + loginKey(email)));

// ── Email-first registration ────────────────────────────────────────────────
// 1. POST /register/request   the visitor enters an email; a link is mailed (always answers 202).
// 2. GET  /register/verify    the page checks the link and shows the address.
// 3. POST /register/complete  the visitor picks a name and password; the account is created and signed in.
// The link is a signed, one-hour token holding only the address. It is single use because the account then exists.
const SIGNUP_TOKEN_TTL = '1h';

function signupEmail(token: unknown): string | null {
  const secret = getJwtSecret();
  if (!secret || typeof token !== 'string') return null;
  try {
    const p = jwt.verify(token, secret, { algorithms: ['HS256'] }) as jwt.JwtPayload;
    return p.purpose === 'signup' && typeof p.email === 'string' ? p.email : null;
  } catch {
    return null;
  }
}


router.post('/register/request', validate(schemas.requestRegistrationSchema), registerLimiter, async (req: Request, res: Response) => {
  const config = await SystemConfigRepository.ensure();
  if (!smtpReady(config.auth.smtp)) {
    return res.status(403).json({ message: 'Registration by email is not available' });
  }
  // The link's origin comes from config, never from request headers (a forged Host would hijack the sign-up).
  const origin = publicUrlOf(config);
  if (!origin) return res.status(403).json({ message: 'Registration by email needs the Public URL to be set in Admin > Settings' });
  const email = String(req.body.email).toLowerCase();
  const domains = config.auth.allowedEmailDomains;
  if (domains.length > 0 && !domains.includes('@' + email.split('@')[1])) {
    return res.status(403).json({ message: 'Email domain not allowed' });
  }
  const secret = getJwtSecret();
  if (!secret) return res.status(503).json({ message: 'Registration is not available' });
  // Same answer whether or not the address has an account, so this cannot be used to look people up.
  if (!(await UserRepository.findByEmail(email))) {
    const token = jwt.sign({ purpose: 'signup', email }, secret, { algorithm: 'HS256', expiresIn: SIGNUP_TOKEN_TTL });
    const link = `${origin}/register/complete?token=${token}`;
    sendMail(config.auth.smtp, {
      to: email,
      ...signupMail(link, origin),
    }).catch((e) => console.error('register mail:', e?.message));
  }
  return res.status(202).json({ message: 'If this address can register, a link is on its way.' });
});

router.get('/register/verify', async (req: Request, res: Response) => {
  const email = signupEmail(req.query.token);
  if (!email) return res.status(400).json({ message: 'This link is invalid or has expired' });
  if (await UserRepository.findByEmail(email)) return res.status(409).json({ message: 'This email already has an account' });
  return res.json({ email });
});

router.post('/register/complete', validate(schemas.completeRegistrationSchema), registerLimiter, async (req: Request, res: Response) => {
  const config = await SystemConfigRepository.ensure();
  const email = signupEmail(req.body.token);
  if (!email) return res.status(400).json({ message: 'This link is invalid or has expired' });
  const passwordHash = await bcrypt.hash(req.body.password, BCRYPT_ROUNDS);
  let user;
  try {
    // Not marked selfRegistered: the mailbox was proven, so pending email invites may be accepted.
    user = await UserRepository.create({ name: req.body.name, email, passwordHash, authType: 'password', isSuperAdmin: false });
  } catch (err: any) {
    if (err?.name === 'SequelizeUniqueConstraintError') return res.status(409).json({ message: 'This email already has an account' });
    throw err;
  }
  await createPersonalWorkspace(user);
  await logAudit(user._id as any, 'user.register', { ip: req.ip, details: { email, method: 'email-link' } });
  await UserRepository.update(user._id as any, { lastLoginAt: new Date() } as any); // signed in by this very request
  setCookieToken(res, signToken(String(user._id), config.auth.jwtTtlDays, 0), config.auth.jwtTtlDays);
  return res.status(201).json({
    message: 'Registered successfully',
    firstSignIn: true,
    user: { id: user._id, name: user.name, email: user.email, isSuperAdmin: user.isSuperAdmin },
  });
});

/** What follows UserRepository.claimUnproven: live connections and caches of the account and of the people put out. */
async function afterClaim(
  user: { _id: string; email: string }, claimed: NonNullable<Awaited<ReturnType<typeof UserRepository.claimUnproven>>>,
  action: string, method: string, ip?: string,
) {
  const id = String(user._id);
  await counters.del(failKey(loginKey(user.email)));
  disconnectUserSockets(id);
  for (const { workspaceId, userIds } of claimed.removed) {
    invalidateCache({ cache: 'role', op: 'suffix', key: `:${workspaceId}` });
    for (const other of userIds) revokeWorkspaceAccess(other, workspaceId);
    await dropNonMemberSockets(workspaceId, [id]);
    await detachForksWithoutSourceAccess(workspaceId);
    emitToWorkspace(workspaceId, 'workspace:members_changed', { workspaceId });
  }
  await logAudit(id as any, action, { ip, details: { method, ...claimed.counts } });
}

// ── Password reset by email ─────────────────────────────────────────────────
// 1. POST /password/forgot   an email is entered; a mail goes out after the answer (always 202).
// 2. GET  /password/verify   the page checks the link and shows the address.
// 3. POST /password/reset    a new password is chosen; every other session ends. Does not sign in.
// The link is a signed one-hour token tied to the user's current password hash and tokenVersion: it works once,
// and any password change or sign-out-everywhere voids it. Nothing is stored for it.
const RESET_MAIL_MAX = 3;
/** At most RESET_MAIL_MAX mails per address per hour. */
const resetMailAllowed = async (email: string) => (await counters.incr(`reset-mail:${email}`, 60 * 60 * 1000)) <= RESET_MAIL_MAX;

const passwordFingerprint = (hash: string | null | undefined) => crypto.createHash('sha256').update(hash || '').digest('hex').slice(0, 16);

async function resetUser(token: unknown) {
  const secret = getJwtSecret();
  if (!secret || typeof token !== 'string') return null;
  try {
    const p = jwt.verify(token, secret, { algorithms: ['HS256'] }) as jwt.JwtPayload;
    if (p.purpose !== 'reset' || typeof p.uid !== 'string') return null;
    const user = await UserRepository.findById(p.uid);
    if (!user || user.status !== 'active' || !user.passwordHash) return null;
    if (p.v !== (user.tokenVersion ?? 0) || p.h !== passwordFingerprint(user.passwordHash)) return null;
    return user;
  } catch {
    return null;
  }
}

router.post('/password/forgot', validate(schemas.forgotPasswordSchema), resetLimiter, async (req: Request, res: Response) => {
  const config = await SystemConfigRepository.ensure();
  const origin = publicUrlOf(config);
  if (!smtpReady(config.auth.smtp) || !origin) return res.status(403).json({ message: 'Password reset by email is not available' });
  const secret = getJwtSecret();
  if (!secret) return res.status(503).json({ message: 'Password reset is not available' });
  res.status(202).json({ message: 'If this address has an account, an email is on its way.' });
  // After the answer, so the response time does not tell whether the address has an account.
  try {
    const email = String(req.body.email).toLowerCase();
    const user = await UserRepository.findByEmail(email);
    await logAudit((user?._id ?? '') as any, 'auth.password_reset_requested', { ip: req.ip, details: { email, found: !!user } });
    if (!user || user.status !== 'active' || !(await resetMailAllowed(email))) return;
    let mail;
    if (user.passwordHash) {
      if (user.isSuperAdmin && adminLoginDisabled(config)) return;
      const token = jwt.sign({ purpose: 'reset', uid: String(user._id), v: user.tokenVersion ?? 0, h: passwordFingerprint(user.passwordHash) }, secret, { algorithm: 'HS256', expiresIn: '1h' });
      mail = resetMail(`${origin}/reset-password?token=${token}`, origin, user.email);
    } else {
      const labels = OAUTH_PROVIDERS.filter((id) => config.auth[configKey(id)]?.enabled).map((id) => (id === 'custom' ? config.auth.customOAuth?.name || 'SSO' : OAUTH_PROVIDERS_LABEL[id]));
      mail = ssoSignInMail(origin, labels, user.email);
    }
    await sendMail(config.auth.smtp, { to: user.email, ...mail });
  } catch (e: any) {
    console.error('reset mail:', e?.message);
  }
});

router.get('/password/verify', async (req: Request, res: Response) => {
  const user = await resetUser(req.query.token);
  if (!user) return res.status(400).json({ message: 'This link is invalid or has expired' });
  return res.json({ email: user.email });
});

router.post('/password/reset', validate(schemas.resetPasswordSchema), resetLimiter, async (req: Request, res: Response) => {
  const config = await SystemConfigRepository.ensure();
  const user = await resetUser(req.body.token);
  if (!user) return res.status(400).json({ message: 'This link is invalid or has expired' });
  const id = String(user._id);
  const passwordHash = await bcrypt.hash(req.body.password, BCRYPT_ROUNDS);
  // The reset link came by mail, so the address is proven now (INVITE-SIGNUP).
  // INVITE-MAIL: whoever made an unproven account may not own the address. The mail owner takes it over with the
  // same clean-up as the first SSO sign-in (their password is the only one that stays).
  const claimed = user.selfRegistered ? await UserRepository.claimUnproven(id, passwordHash) : null;
  if (claimed) await afterClaim(user, claimed, 'auth.account_claimed', 'password-reset', req.ip);
  else {
    await UserRepository.update(id, { passwordHash, mustChangePassword: false, tempPasswordExpiresAt: null, tokenVersion: (user.tokenVersion ?? 0) + 1, selfRegistered: false } as any);
    await AccessTokenRepository.revokeAllForUser(id, 'password_reset');
  }
  // The mailbox is proven and the old password gone: a stranger's failed tries no longer keep the owner out.
  await counters.del(failKey(loginKey(user.email)));
  disconnectUserSockets(id);
  await logAudit(id, 'auth.password_reset', { ip: req.ip });
  const origin = publicUrlOf(config);
  if (smtpReady(config.auth.smtp) && origin) {
    sendMail(config.auth.smtp, { to: user.email, ...passwordChangedMail(origin, user.email) }).catch((e) => console.error('password changed mail:', e?.message));
  }
  return res.json({ message: 'Password changed', email: user.email });
});

// ── POST /api/auth/login ────────────────────────────────────────────────────
router.post('/login', validate(schemas.loginSchema), loginLimiter, async (req: Request, res: Response) => {
  const config = await SystemConfigRepository.getConfig();

  const { email, password } = req.body;
  if (!email || !password) {
    return res.status(400).json({ message: 'email and password are required' });
  }

  const lk = loginKey(email);
  const fk = isKnownDevice(req, lk) ? 'device:' + lk : lk;
  if (await loginBlocked(fk)) {
    return res.status(429).json({ message: 'Too many login attempts — please try again later.' });
  }

  const user = await UserRepository.findByEmail(email);
  if (!user || !user.passwordHash) {
    // Same work as a real check, so the response time does not tell whether the account exists.
    await bcrypt.compare(password, DUMMY_HASH);
    await noteLoginFailure(fk);
    return res.status(401).json({ message: 'Invalid credentials' });
  }

  const valid = await bcrypt.compare(password, user.passwordHash);
  if (!valid) {
    await noteLoginFailure(fk);
    await logAudit(user._id as any, 'auth.login_failed', { ip: req.ip, details: { reason: 'bad_password' } });
    return res.status(401).json({ message: 'Invalid credentials' });
  }
  await counters.del(failKey(fk));

  // Only someone who knows the password learns the account is suspended.
  if (user.status !== 'active') {
    await logAudit(user._id as any, 'auth.login_failed', { ip: req.ip, details: { reason: 'suspended' } });
    return res.status(403).json({ message: 'Account suspended' });
  }

  // An admin's temporary password, not replaced in time. Only someone who knows it learns this.
  if (user.mustChangePassword && user.tempPasswordExpiresAt && new Date(user.tempPasswordExpiresAt).getTime() <= Date.now()) {
    await logAudit(user._id as any, 'auth.login_failed', { ip: req.ip, details: { reason: 'temp_password_expired' } });
    return res.status(403).json({ message: 'This temporary password has expired. Ask your administrator for a new one.', code: 'TEMP_PASSWORD_EXPIRED' });
  }

  if (user.isSuperAdmin && adminLoginDisabled(config)) {
    await logAudit(user._id as any, 'auth.login_failed', { ip: req.ip, details: { reason: 'admin_login_disabled' } });
    return res.status(403).json({ message: "Administrator accounts can't sign in with a password here. Use SSO." });
  }

  const firstSignIn = !user.lastLoginAt;
  await UserRepository.update(user._id as any, { lastLoginAt: new Date() } as any);
  await logAudit(user._id as any, 'auth.login', { ip: req.ip });

  const ttlDays = config?.auth.jwtTtlDays ?? 7;
  const token = signToken(String(user._id), ttlDays, user.tokenVersion ?? 0);
  setCookieToken(res, token, ttlDays);
  const device = deviceToken(lk);
  if (device) res.cookie(DEVICE_COOKIE, device, { httpOnly: true, secure: cookieSecure(req), sameSite: 'lax', path: '/api/auth', maxAge: DEVICE_MAX_AGE_MS });

  return res.json({
    firstSignIn,
    user: {
      id: user._id,
      name: user.name,
      email: user.email,
      isSuperAdmin: user.isSuperAdmin,
      mustChangePassword: user.mustChangePassword,
      avatar: user.avatar,
    },
  });
});

// ── POST /api/auth/logout ───────────────────────────────────────────────────
router.post('/logout', validate(require('zod').z.any()), authenticate, async (req: AuthRequest, res: Response) => {
  if (req.authVia === 'token') return res.status(403).json({ message: 'Not available with an access token', code: 'TOKEN_NOT_ALLOWED' });
  const user = req.user!;
  // Bump tokenVersion so any previously issued JWT is rejected on next use
  // (A4.2 — stolen tokens stop working immediately after logout).
  await UserRepository.update(String(user._id), { tokenVersion: (user.tokenVersion ?? 0) + 1 } as any);
  const { disconnectUserSockets } = await import('../socketUtils');
  disconnectUserSockets(String(user._id));
  clearAuthCookie(res);
  return res.json({ message: 'Logged out' });
});

// ── GET /api/auth/me ────────────────────────────────────────────────────────
router.get('/me', authenticate, (req: AuthRequest, res: Response) => {
  const user = req.user!;
  
  const safeCerts = (user.clientCertificates || []).map((c: any) => ({
    _id: c._id,
    hostname: c.hostname,
    createdAt: c.createdAt
  }));
  
  return res.json({
    id: user._id,
    name: user.name,
    email: user.email,
    isSuperAdmin: user.isSuperAdmin,
    mustChangePassword: user.mustChangePassword,
    avatar: user.avatar,
    // an access token never reads the stored proxy password (often a domain password)
    settings: req.authVia === 'token' && user.settings ? { ...user.settings, proxyPassword: undefined } : user.settings,
    clientCertificates: safeCerts,
    authType: user.authType,
    hasPassword: !!user.passwordHash,
  });
});

// ── GET /api/auth/config ─────────────────────────────────────────────────────
// Public endpoint – client needs to know what auth mode to show
router.get('/config', async (_req: Request, res: Response) => {
  const config = await SystemConfigRepository.getConfig();
  const out: Record<string, unknown> = {
    mode: isOfflineMode() ? 'offline' : 'login',
    emailRegistration: smtpReady(config?.auth?.smtp) && !!publicUrlOf(config),
    passwordReset: smtpReady(config?.auth?.smtp) && !!publicUrlOf(config),
    needsSetup: await needsSetup(),
    adminLoginDisabled: adminLoginDisabled(config),
    // Guest mode: visitors work in this browser without an account. An admin setting (Admin > Settings).
    guestMode: config?.auth?.guestMode ?? GUEST_MODE_DEFAULT,
    // Sign-up through an invite link (Admin > Settings), on unless turned off.
    inviteSignUp: config?.auth?.inviteSignUp ?? true,
  };
  // Public: only what the browser needs to start the redirect — never the secret.
  for (const id of OAUTH_PROVIDERS) {
    const c = config?.auth[configKey(id)];
    out[configKey(id)] = {
      enabled: c?.enabled ?? false,
      clientId: c?.clientId ?? '',
      ...(id === 'microsoft' ? { tenantId: c?.tenantId || 'common' } : {}),
      ...(id === 'custom' ? { name: c?.name || 'SSO', authorizeUrl: c?.authorizeUrl || '', scope: c?.scope || 'openid email profile' } : {}),
    };
  }
  return res.json(out);
});

// ── POST /api/auth/setup ─────────────────────────────────────────────
// First-run only: creates the superadmin while none exists. To reset, delete the
// superadmin row from the database and the setup screen is offered again.
router.post('/setup', validate(schemas.setupSchema), registerLimiter, async (req: Request, res: Response) => {
  if (!(await needsSetup())) return res.status(409).json({ message: 'Setup already completed' });
  const { name, email, password } = req.body;
  if (await UserRepository.findByEmail(email)) return res.status(409).json({ message: 'Email already registered' });
  const user = await UserRepository.create({
    name,
    email: email.toLowerCase(),
    passwordHash: await bcrypt.hash(password, BCRYPT_ROUNDS),
    authType: 'password',
    isSuperAdmin: true,
    mustChangePassword: false,
  });
  await createPersonalWorkspace(user);
  await logAudit(user._id as any, 'auth.setup', { ip: req.ip });
  const config = await SystemConfigRepository.getConfig();
  const ttlDays = config?.auth.jwtTtlDays ?? 7;
  setCookieToken(res, signToken(String(user._id), ttlDays, user.tokenVersion ?? 0), ttlDays);
  return res.json({ user: { id: user._id, name: user.name, email: user.email, isSuperAdmin: true, mustChangePassword: false, avatar: user.avatar } });
});

// ── PUT /api/auth/profile ───────────────────────────────────────────────────
// The signed-in user's own name ("My account"). Nothing else can be changed here.
router.put('/profile', validate(schemas.updateProfileSchema), authenticate, async (req: AuthRequest, res: Response) => {
  if (req.authVia === 'token') return res.status(403).json({ message: 'Not available with an access token', code: 'TOKEN_NOT_ALLOWED' });
  const user = req.user!;
  const { name } = req.body;
  if (name !== user.name) {
    await UserRepository.update(String(user._id), { name });
    await logAudit(user._id as any, 'auth.change_name', { ip: req.ip, details: { from: user.name, to: name } });
  }
  return res.json({ name });
});

// ── POST /api/auth/change-password ──────────────────────────────────────────
const PW_CHANGE_WINDOW_MS = 15 * 60 * 1000;
router.post('/change-password', validate(schemas.changePasswordSchema), authenticate, async (req: AuthRequest, res: Response) => {
  if (req.authVia === 'token') return res.status(403).json({ message: 'Not available with an access token', code: 'TOKEN_NOT_ALLOWED' });
  const { newPassword, currentPassword } = req.body;
  if (!newPassword || typeof newPassword !== 'string' || newPassword.length < 8) {
    return res.status(400).json({ message: 'Password must be at least 8 characters' });
  }
  const user = req.user!;

  // A normal password change must prove knowledge of the current password
  // (CR#15b). The forced first-login change (mustChangePassword) is exempt —
  // the user just authenticated with the current password to get here.
  if (!user.mustChangePassword) {
    // Wrong guesses are limited per user (same settings and store as the access-token limiter). Counted before the
    // check, so parallel guesses cannot all pass, and taken back when the password is right.
    const limit = getServerSettings().rateLimit;
    const key = `pwchange-fail:${user._id}`;
    if (limit.enabled && (await counters.incr(key, PW_CHANGE_WINDOW_MS)) > limit.loginMax) {
      const minutes = Math.max(1, Math.ceil((await counters.ttl(key)) / 60_000));
      return res.status(429).json({ message: `Too many wrong passwords. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.` });
    }
    if (!currentPassword || !user.passwordHash || !(await bcrypt.compare(currentPassword, user.passwordHash))) {
      return res.status(400).json({ message: 'Current password is incorrect' });
    }
    if (limit.enabled) await counters.decr(key);
  }

  // The new password must differ from the current one (A5.2).
  if (user.passwordHash && (await bcrypt.compare(newPassword, user.passwordHash))) {
    return res.status(400).json({ message: 'New password must be different from the current password' });
  }

  const passwordHash = await bcrypt.hash(newPassword, BCRYPT_ROUNDS);
  const newTokenVersion = (user.tokenVersion ?? 0) + 1;
  // Only if the account is still as this session saw it: a reset or an SSO claim (INVITE-SIGNUP) made while the new
  // password was being hashed ended this session, and must not be undone.
  const [changed] = await SqlUser.update({
    passwordHash,
    mustChangePassword: false,
    tempPasswordExpiresAt: null,
    // Bump tokenVersion to invalidate all sessions issued before this change
    // (A5.8 — password change revokes other active sessions).
    tokenVersion: newTokenVersion,
  }, { where: { id: String(user._id), tokenVersion: user.tokenVersion ?? 0 } });
  if (!changed) return res.status(401).json({ message: 'Session invalidated' });
  // Access tokens are revoked explicitly: tokenVersion is bumped by logout too, which must not touch them.
  await AccessTokenRepository.revokeAllForUser(String(user._id), 'password_changed');
  // Keep the session that made the change alive with a token for the new version.
  const cfg = await SystemConfigRepository.getConfig();
  const ttlDays = cfg?.auth.jwtTtlDays ?? 7;
  setCookieToken(res, signToken(String(user._id), ttlDays, newTokenVersion), ttlDays);
  const { closeUserTransports } = await import('../socketUtils');
  res.on('finish', () => { closeUserTransports(String(user._id)).catch(() => {}); });
  await logAudit(user._id as any, 'auth.change_password', { details: { forced: !!user.mustChangePassword } });
  return res.json({ message: 'Password changed successfully' });
});

// ── Access tokens (agents): managed only from a cookie session ────────────────
function cookieSessionOnly(req: AuthRequest, res: Response, next: () => void) {
  if (req.authVia === 'token') return res.status(403).json({ message: 'Access tokens are managed from a signed-in session', code: 'TOKEN_NOT_ALLOWED' });
  next();
}
const tokenCreateQueue = new Map<string, Promise<void>>();
// expiresAt null = never expires (stored as a far-future date)
const tokenView = (t: any) => ({ id: t.id, name: t.name, createdAt: t.createdAt, expiresAt: neverExpires(t.expiresAt) ? null : t.expiresAt, lastUsedAt: t.lastUsedAt });

/**
 * A token outlives the session, so creating (or regenerating) one needs proof it is really the user: the current
 * password, or for an account without one (SSO) a sign-in in the last REAUTH_WINDOW_SEC. Answers and returns false when not.
 */
async function tokenReauth(req: AuthRequest, res: Response, pwMessage = 'Enter your current password to create a token'): Promise<boolean> {
  const user = req.user!;
  if (user.isSuperAdmin) { res.status(403).json({ message: 'Access tokens cannot be used by super admins', code: 'TOKEN_SUPERADMIN_FORBIDDEN' }); return false; }
  return reauthenticate(req, res, req.body.currentPassword, { password: pwMessage, signIn: 'Sign out and sign in again, then create the token within 10 minutes' });
}

/**
 * This server's base URL for agents: the Public URL setting when set, else the Host the request came to (never a URL from the
 * query: a crafted link must not aim the agent elsewhere). SKILL.md and the client-made reqspace.env both use it.
 */
async function serverBaseUrl(req: Request): Promise<string> {
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol).split(',')[0].trim() === 'https' ? 'https' : 'http';
  return publicUrlOf(await SystemConfigRepository.getConfig()) || `${proto}://${req.get('host')}`;
}

router.post('/access-tokens', validate(schemas.createAccessTokenSchema), authenticate, cookieSessionOnly, tokenReauthLimiter, async (req: AuthRequest, res: Response) => {
  const user = req.user!;
  if (!(await tokenReauth(req, res))) return;
  // count and create one at a time per user, so parallel requests cannot pass the limit together
  const userId = String(user._id);
  const prev = tokenCreateQueue.get(userId) ?? Promise.resolve();
  const step = prev.then(async () => (await AccessTokenRepository.countActive(userId) >= MAX_ACTIVE_TOKENS_PER_USER
    ? 'full' as const : AccessTokenRepository.createForSession(userId, user.tokenVersion ?? 0, req.body.name, req.body.expiresInDays)));
  const settled = step.then(() => {}, () => {});
  tokenCreateQueue.set(userId, settled);
  settled.then(() => { if (tokenCreateQueue.get(userId) === settled) tokenCreateQueue.delete(userId); });
  const created = await step;
  if (!created) return res.status(401).json({ message: 'Session invalidated' });
  if (created === 'full') return res.status(409).json({ message: `At most ${MAX_ACTIVE_TOKENS_PER_USER} active access tokens`, code: 'TOKEN_LIMIT' });
  const { token, row } = created;
  await logAudit(user._id as any, 'auth.access_token.create', { ip: req.ip, details: { id: row.id, expiresInDays: req.body.expiresInDays } });
  // The only time the value is shown.
  return res.status(201).json({ ...tokenView(row), token, baseUrl: await serverBaseUrl(req) });
});

router.get('/access-tokens', authenticate, cookieSessionOnly, async (req: AuthRequest, res: Response) => {
  const rows = await AccessTokenRepository.listActive(String(req.user!._id));
  return res.json({ tokens: rows.map(tokenView) });
});

// Regenerate: a new token with the same name; the old one is revoked in the same transaction. The new value is shown once.
router.post('/access-tokens/:id/rotate', validate(schemas.rotateAccessTokenSchema), authenticate, cookieSessionOnly, tokenReauthLimiter, async (req: AuthRequest, res: Response) => {
  const user = req.user!;
  if (!(await tokenReauth(req, res, 'Enter your current password'))) return;
  const rotated = await AccessTokenRepository.rotate(String(user._id), req.params.id, req.body.expiresInDays, user.tokenVersion ?? 0);
  if (!rotated) return res.status(404).json({ message: 'Access token not found' });
  const { token, row } = rotated;
  await logAudit(user._id as any, 'auth.access_token.rotate', { ip: req.ip, details: { oldId: req.params.id, id: row.id, expiresInDays: req.body.expiresInDays } });
  return res.status(201).json({ ...tokenView(row), token, baseUrl: await serverBaseUrl(req) });
});

// The agent skill (reqspace/SKILL.md + .env.example) for this server. No secret inside: the token goes in a .env the user makes.
router.get('/agent-skill.zip', authenticate, async (req: AuthRequest, res: Response) => {
  const origin = await serverBaseUrl(req);
  res.set({ 'Content-Type': 'application/zip', 'Content-Disposition': 'attachment; filename="reqspace-skill.zip"', 'Cache-Control': 'no-store' });
  return res.send(zipFiles([
    { name: 'reqspace/SKILL.md', data: Buffer.from(agentSkillTemplate().split('{{REQSPACE_URL}}').join(origin)) },
    { name: 'reqspace/.env.example', data: Buffer.from(`# Copy to .env (or reqspace.env) in this folder and paste the token from Settings > Access tokens, or save the downloaded reqspace.env here. Keep it out of git.\nREQSPACE_URL=${origin}\nREQSPACE_TOKEN=\n`) },
  ]));
});

router.delete('/access-tokens/:id', authenticate, cookieSessionOnly, async (req: AuthRequest, res: Response) => {
  const ok = await AccessTokenRepository.revoke(String(req.user!._id), req.params.id);
  if (!ok) return res.status(404).json({ message: 'Access token not found' });
  await logAudit(req.user!._id as any, 'auth.access_token.revoke', { ip: req.ip, details: { id: req.params.id } });
  return res.json({ message: 'Revoked' });
});

// ── GET /api/auth/state ────────────────────────────────────────────────────────
router.get('/state', async (req: Request, res: Response) => {
  const crypto = await import('crypto');
  const state = crypto.randomBytes(32).toString('hex');
  // One cookie per attempt (named by the state's prefix) so a second click or tab can't invalidate the first.
  res.set('Cache-Control', 'no-store');
  res.cookie(`oauth_state_${state.slice(0, 16)}`, state, {
    httpOnly: true,
    secure: cookieSecure(req),
    sameSite: 'lax',
    path: '/',
    maxAge: 10 * 60 * 1000,
  });
  return res.json({ state });
});

// ── POST /api/auth/:provider (google | github | microsoft) ──────────────────
const oauthLogin = (provider: OAuthProviderId) => async (req: Request, res: Response) => {
  const label = provider === 'custom' ? 'SSO' : provider[0].toUpperCase() + provider.slice(1);
  const { code, redirectUri, state } = req.body;
  if (!code) return res.status(400).json({ message: 'Code is required' });

  const crypto = await import('crypto');
  const cookieName = typeof state === 'string' && /^[0-9a-f]{64}$/.test(state) ? `oauth_state_${state.slice(0, 16)}` : '';
  const cookieState = cookieName ? req.cookies?.[cookieName] : undefined;
  if (cookieName) res.clearCookie(cookieName, { path: '/' }); // clear immediately

  const ok = typeof state === 'string' && typeof cookieState === 'string' &&
    state.length === 64 && cookieState.length === 64 &&
    crypto.timingSafeEqual(Buffer.from(state, 'hex'), Buffer.from(cookieState, 'hex'));
    
  if (!ok) {
    // A stale or reused callback link (back button, second tab) is an expected outcome, not a fault worth a record.
    res.locals.expectedAuthFailure = true;
    return res.status(403).json({ message: 'Invalid or expired OAuth state', code: 'OAUTH_STATE_INVALID' });
  }

  const config = await SystemConfigRepository.getConfig();
  const oauthConfig = config?.auth[configKey(provider)];
  if (!oauthConfig?.enabled) return res.status(403).json({ message: `${label} sign-in is disabled` });
  const missing = missingOAuthFields(provider, oauthConfig);
  if (missing.length) {
    console.error(`${label} OAuth: not configured, missing ${missing.join(', ')}`);
    return res.status(400).json({ message: `${label} sign-in is not configured correctly (an administrator must set: ${missing.join(', ')} in Admin > Settings).` });
  }

  // Hard-allowlist redirect URIs server-side — a client-supplied redirect_uri
  // is a code-interception vector (CR#4). Configured per provider in Admin > Settings.
  const allowedRedirects = allowedRedirectUris(provider, oauthConfig.redirectHost);
  const chosenRedirect = redirectUri || allowedRedirects[0];
  if (!allowedRedirects.includes(chosenRedirect)) {
    console.error(`${label} OAuth: redirect_uri ${chosenRedirect} is not in the allowed redirect URIs`);
    return res.status(400).json({ message: `redirect_uri not allowed. An administrator must add ${chosenRedirect} as the provider's OAuth URL hostname in Admin > Settings.` });
  }

  try {
    let identity;
    try {
      identity = await fetchIdentity(provider, oauthConfig, code, chosenRedirect);
    } catch (e: any) {
      // Never echo provider responses back to the client (CR#4).
      console.error(`${label} OAuth:`, e?.message);
      return res.status(400).json({ message: `Failed to sign in with ${label}` });
    }
    const userData = { email: identity.email, name: identity.name, picture: identity.avatar };

    // 3. Find or create user
    let user = await UserRepository.findByEmail(userData.email);
    if (!user) {
      // A provider the admin enabled vouches for its users, so it may create them even when open (password) registration is off.
      const domains = config?.auth?.allowedEmailDomains || [];
      if (domains.length && !domains.includes('@' + (userData.email.split('@')[1] || '').toLowerCase())) {
        return res.status(403).json({ message: 'Email domain not allowed' });
      }
      let created = false;
      try {
        user = await UserRepository.create({
          name: userData.name || userData.email.split('@')[0],
          email: userData.email.toLowerCase(),
          passwordHash: '',
          authType: 'sso',
          avatar: userData.picture,
          status: 'active',
        } as any);
        created = true;
      } catch (err: any) {
        // Two sign-ins for a brand-new email can race; the loser just uses the account the winner created.
        if (err?.name !== 'SequelizeUniqueConstraintError') throw err;
        user = await UserRepository.findByEmail(userData.email);
        if (!user) throw err;
      }
      if (created) {
        await createPersonalWorkspace(user);
        await logAudit(user._id as any, 'auth.register', { ip: req.ip, details: { method: provider } });
      }
    }

    if (user.status !== 'active') {
      return res.status(403).json({ message: 'Account suspended' });
    }

    // INVITE-SIGNUP: the provider proves the address. An account someone made through an invite link with it loses the
    // password, sessions and tokens before this sign-in gets its own session, and others lose their way into its
    // personal workspace.
    if (user.selfRegistered) {
      const claimed = await UserRepository.claimUnproven(String(user._id));
      if (claimed) await afterClaim(user, claimed, 'auth.sso_claimed', provider, req.ip);
      user = (await UserRepository.findById(String(user._id)))!; // the new tokenVersion
    }

    const firstSignIn = !user.lastLoginAt;
    await UserRepository.update(user._id as any, { lastLoginAt: new Date() } as any);
    await logAudit(user._id as any, 'auth.login', { ip: req.ip, details: { method: provider } });

    const ttlDays = config?.auth.jwtTtlDays ?? 7;
    const token = signToken(String(user._id), ttlDays, user.tokenVersion ?? 0);
    setCookieToken(res, token, ttlDays);

    return res.json({
      firstSignIn,
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
        isSuperAdmin: user.isSuperAdmin,
        mustChangePassword: user.mustChangePassword,
        avatar: user.avatar,
      },
    });
  } catch (error: any) {
    console.error(`${label} OAuth Error:`, error);
    noteRouteError(res, error);
    return res.status(500).json({ message: `Internal server error during ${label} login` });
  }
};

for (const provider of OAUTH_PROVIDERS) {
  router.post(`/${provider}`, validate(schemas.oauthCodeSchema), loginLimiter, oauthLogin(provider));
}

// ── PUT /api/auth/settings ───────────────────────────────────────────
const ALLOWED_SETTINGS_KEYS = [
  'followRedirects', 'verifySsl', 'sendNoCacheHeader', 'encodeUrl', 'timeout',
  'proxyEnabled', 'proxyMode', 'proxyUrl', 'proxyScope', 'proxyDomains', 'noProxy', 'proxyAuthEnabled', 'proxyUsername', 'proxyPassword',
  'saveHistory', 'sendCookies', 'shortcuts', 'collectionSort', 'pinnedCollections', 'favoriteRequests', 'validateResponses',
  'maxOpenTabs', 'quoteTextVariables', 'watchedVariables',
];

router.put('/settings', validate(schemas.updateSettingsSchema), authenticate, cookieSessionOnly, async (req: AuthRequest, res: Response) => {
  const user = req.user!;
  try {
    // Allowlist writable settings keys — don't merge arbitrary req.body (CR#7).
    const patch: Record<string, unknown> = {};
    for (const key of ALLOWED_SETTINGS_KEYS) {
      if (Object.prototype.hasOwnProperty.call(req.body, key)) patch[key] = req.body[key];
    }
    const updatedUser = await UserRepository.update(user._id || (user as any).id, { settings: { ...user.settings, ...patch } } as any);
    return res.json(updatedUser!.settings);
  } catch (err: any) {
    // Don't echo internal error details back to the client.
    noteRouteError(res, err);
    return res.status(500).json({ message: 'Failed to update settings' });
  }
});

// ── GET /api/auth/certificates/material ──────────────────────────────
// The opened certificates, for the desktop app's main process, which does the TLS itself. A browser lets no
// page set a Sec- header, so a script running in the app cannot read the private keys back (SEC-8).
router.get('/certificates/material', authenticate, cookieSessionOnly, async (req: AuthRequest, res: Response) => {
  if (req.get('Sec-Reqspace-Desktop') !== '1') return res.status(403).json({ message: 'Only the desktop app reads certificate keys' });
  try {
    const { open } = await import('../utils/cryptoBox');
    res.set('Cache-Control', 'no-store');
    return res.json((req.user!.clientCertificates || []).map((c: any) => ({
      hostname: c.hostname,
      cert: c.cert,
      key: open(c.key),
      passphrase: c.passphrase ? open(c.passphrase) : undefined,
    })));
  } catch (err: any) {
    noteRouteError(res, err);
    return res.status(500).json({ message: 'Could not read certificates' });
  }
});

// ── POST /api/auth/certificates ──────────────────────────────────────
router.post('/certificates', validate(schemas.addCertificateSchema), authenticate, cookieSessionOnly, async (req: AuthRequest, res: Response) => {
  const user = req.user!;
  const { hostname, cert, key, passphrase } = req.body;
  if (!hostname || !cert || !key) return res.status(400).json({ message: 'hostname, cert, and key are required' });
  
  // P4.4: reject anything that is not a parseable certificate / private key pair.
  try {
    const x509 = new crypto.X509Certificate(cert);
    let keyObj: crypto.KeyObject;
    try {
      keyObj = crypto.createPrivateKey({ key, passphrase: passphrase || undefined });
    } catch (e: any) {
      const encrypted = /ENCRYPTED/.test(key);
      if (encrypted && !passphrase) return res.status(400).json({ message: 'The private key is encrypted - a passphrase is required' });
      if (encrypted) return res.status(400).json({ message: 'Wrong passphrase for the private key' });
      return res.status(400).json({ message: 'Invalid private key (expected a PEM private key)' });
    }
    if (!x509.checkPrivateKey(keyObj)) return res.status(400).json({ message: 'The private key does not match the certificate' });
  } catch {
    return res.status(400).json({ message: 'Invalid certificate (expected a PEM-encoded X.509 certificate)' });
  }

  try {
    const cryptoBox = await import('../utils/cryptoBox');
    const newCert = {
      _id: require('uuid').v4(),
      hostname,
      cert, // Spec doesn't mention sealing cert, just key and passphrase
      key: cryptoBox.seal(key),
      passphrase: passphrase ? cryptoBox.seal(passphrase) : undefined,
      createdAt: new Date()
    };
    // P4.8: one certificate per hostname - a new one replaces the existing entry.
    const sameHost = (c: any) => String(c.hostname).toLowerCase() === String(hostname).toLowerCase();
    const updatedCerts = [...(user.clientCertificates || []).filter((c: any) => !sameHost(c)), newCert];
    const updatedUser = await UserRepository.update(user._id || (user as any).id, { clientCertificates: updatedCerts } as any);
    
    // Return metadata only
    const safeCerts = (updatedUser!.clientCertificates || []).map((c: any) => ({
      _id: c._id,
      hostname: c.hostname,
      createdAt: c.createdAt
    }));
    return res.status(201).json(safeCerts);
  } catch (err: any) {
    noteRouteError(res, err);
    return res.status(500).json({ message: 'Could not update certificates' });
  }
});

// ── DELETE /api/auth/certificates/:id ────────────────────────────────
router.delete('/certificates/:id', authenticate, cookieSessionOnly, async (req: AuthRequest, res: Response) => {
  const user = req.user!;
  try {
    const updatedCerts = (user.clientCertificates || []).filter((c: any) => String(c._id) !== req.params.id);
    const updatedUser = await UserRepository.update(user._id || (user as any).id, { clientCertificates: updatedCerts } as any);

    // Return metadata only — never cert/key/passphrase (see POST /certificates above)
    const safeCerts = (updatedUser!.clientCertificates || []).map((c: any) => ({
      _id: c._id,
      hostname: c.hostname,
      createdAt: c.createdAt
    }));
    return res.json(safeCerts);
  } catch (err: any) {
    noteRouteError(res, err);
    return res.status(500).json({ message: 'Could not update certificates' });
  }
});

export default router;
