import { validate } from '../middleware/validate';
import * as schemas from '../schemas/admin.schemas';
import { Router, Response } from 'express';
import { authenticate, AuthRequest, requireSuperAdmin, createPersonalWorkspace, reauthenticate } from '../middleware/auth';
import { invalidateCache, disconnectUserSockets, closeUserTransports, emitToUser, emitToWorkspace, emitWorkspaceDeleted } from '../socketUtils';
import { rateLimit } from '../middleware/rateLimit';
import { UserRepository } from '../repositories/UserRepository';
import { SystemConfigRepository, getServerSettings } from '../repositories/SystemConfigRepository';
import { WorkspaceRepository } from '../repositories/WorkspaceRepository';
import { logAudit, AuditLogRepository } from '../repositories/AuditLogRepository';
import { SqlUser, SqlWorkspace, SqlCollection, SqlFolder, SqlRequest, SqlEnvironment, SqlGlobalEnvironment, SqlApiSchema, SqlRequestSnapshot } from '../db/sql-models';
import { maskSnapshot } from '../repositories/SnapshotRepository';
import { allowLongUpload } from '../utils/requestDeadline';
import { FpErrorRepository } from '../repositories/FpErrorRepository';
import { CascadeRepository } from '../repositories/CascadeRepository';
import { planUserDeletion, deleteUserAccount, UserDeletionError, UserDeletionResult } from '../repositories/UserDeletionRepository';
import { listErrorsQuerySchema } from '../schemas/errors.schemas';
import { isValidId } from '../utils/ids';
import { openRowSecrets, maskRowSecrets } from '../utils/fieldSecrets';
import { secretsStatus, resealAllSecrets } from '../utils/sealAtRest';
import { getCertKey } from '../utils/secrets';
import { assertExportable, exportRecords, encryptRecords, openBackup, previewImport, applyImport, encryptStream, TransferError } from '../utils/systemTransfer';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { BCRYPT_ROUNDS } from '../utils/bcryptRounds';
import { getSequelize } from '../db/sequelize';
import { textLength } from '../db/dialect';
import { AccessTokenRepository } from '../repositories/AccessTokenRepository';
import { clearLoginFailures } from './auth';
import { recordHandledError } from '../utils/errorReporter';
import os from 'os';
import { join } from 'path';
import { createWriteStream } from 'fs';
import { rm } from 'fs/promises';
import { Readable, Transform } from 'stream';
import { pipeline, finished } from 'stream/promises';
import { systemConfigCache } from '../utils/cache';
import { likeAnyColumn, MAX_SEARCH_LENGTH } from '../utils/escapeLike';
import { isPrivateOrReservedHost, SsrfBlockedError } from '../utils/ssrf';
import { Op, fn, col, literal } from 'sequelize';
import { FileRepository, bodyHashes, ownerHashes } from '../repositories/FileRepository';
import { maskSecretVariables } from './environments';
import { importWorkspaceFile, WORKSPACE_FORMAT, WORKSPACE_VERSION } from '../utils/workspaceImport';
import { OAUTH_PROVIDERS, OAUTH_HOST_FIELD, configKey, missingOAuthFields } from '../utils/oauthProviders';
import { testRedis } from '../utils/redisAdapter';
import { buildServerEnvironment } from '../utils/serverEnvironment';

const router = Router();
router.use(authenticate, requireSuperAdmin);

type PasswordReset = 'ok' | 'sso' | 'admin_login_off';
/** Whether an admin may give this account a temporary password: one rule for the list and the reset itself. */
function passwordResetState(u: { passwordHash?: string | null; isSuperAdmin?: boolean }, config: { auth?: { disableAdminLogin?: boolean } } | null): PasswordReset {
  if (!u.passwordHash) return 'sso'; // a password would open a second way in, around SSO
  return u.isSuperAdmin && config?.auth?.disableAdminLogin ? 'admin_login_off' : 'ok';
}

router.get('/users', async (req: AuthRequest, res: Response) => {
  const { cursor, limit, search } = req.query as Record<string, string>;
  const term = typeof search === 'string' ? search.trim().slice(0, MAX_SEARCH_LENGTH) : '';
  const filter = term ? likeAnyColumn(['email', 'name'], term) : {};
  const result = await UserRepository.list(filter, { limit: Math.min(Number(limit) || 50, 200), cursor });
  const config = await SystemConfigRepository.getConfig();
  return res.json({ users: result.items.map((u) => ({ ...publicUser(u), passwordReset: passwordResetState(u, config) })), nextCursor: result.nextCursor });
});

/**
 * Create a user on someone's behalf. The account is flagged
 * mustChangePassword, so the password the admin typed is single-use and the
 * ForcePasswordChangeModal takes over on first login.
 */
router.post('/users', validate(schemas.createUserSchema), async (req: AuthRequest, res: Response) => {
  const { name, email, password, isSuperAdmin } = req.body as {
    name: string; email: string; password: string; isSuperAdmin?: boolean;
  };

  const existing = await UserRepository.findByEmail(email);
  if (existing) return res.status(409).json({ message: 'Email already registered' });

  const bcrypt = await import('bcryptjs');
  const { BCRYPT_ROUNDS } = await import('../utils/bcryptRounds');
  const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
  const user = await UserRepository.create({
    name,
    email,
    passwordHash,
    authType: 'password',
    isSuperAdmin: !!isSuperAdmin,
    mustChangePassword: true,
  });

  // Same as self-registration: without a personal workspace the new account
  // lands on an app with nowhere to put anything, and forking has no target.
  await createPersonalWorkspace(user);

  await logAudit(String(req.user!._id), 'admin.user.create', {
    targetType: 'User',
    targetId: String(user._id),
    ip: req.ip,
    details: { email: user.email, isSuperAdmin: !!isSuperAdmin },
  });

  // Never echo the hash back.
  const { passwordHash: _omit, ...safe } = user as any;
  return res.status(201).json(safe);
});

// ── User management ─────────────────────────────────────────────────────────
// The Users tab has always shown Make Admin / Revoke Admin / Suspend / Delete
// buttons; none of these routes existed, so every click 404'd.

function publicUser(u: any) {
  if (!u) return u;
  const { passwordHash: _omit, clientCertificates: _certs, tokenVersion: _tv, ...safe } = u;
  // The user's own outbound-proxy password lives in their settings blob; an
  // admin listing has no reason to see it.
  if (safe.settings && typeof safe.settings === 'object') {
    const { proxyPassword: _pp, ...settings } = safe.settings;
    safe.settings = settings;
  }
  return safe;
}

async function loadTargetUser(req: AuthRequest, res: Response) {
  if (!isValidId(req.params.id)) {
    res.status(400).json({ message: 'Invalid user id' });
    return null;
  }
  const target = await UserRepository.findById(req.params.id);
  if (!target) {
    res.status(404).json({ message: 'User not found' });
    return null;
  }
  return target;
}

router.post('/users/:id/promote', validate(schemas.emptyBodySchema), async (req: AuthRequest, res: Response) => {
  const target = await loadTargetUser(req, res);
  if (!target) return;
  const updated = await UserRepository.update(target.id, { isSuperAdmin: true } as any);
  invalidateCache({ cache: 'superAdmin', op: 'delete', key: target.id });
  await logAudit(req.user!.id, 'admin.user.promote', { targetType: 'User', targetId: target.id, ip: req.ip, details: { email: target.email } });
  return res.json(publicUser(updated));
});

// Revoke/delete check "is this the last super admin" and then write. Two
// requests interleaving between that check and the write could each see the
// other admin still present and leave none, so they run one at a time.
let adminGuard: Promise<unknown> = Promise.resolve();
function serializeAdminChange<T>(fn: () => Promise<T>): Promise<T> {
  const run = adminGuard.then(fn, fn);
  adminGuard = run.catch(() => undefined);
  return run;
}

router.post('/users/:id/revoke', validate(schemas.emptyBodySchema), (req: AuthRequest, res: Response) => serializeAdminChange(async () => {
  const target = await loadTargetUser(req, res);
  if (!target) return;
  if (target.id === req.user!.id) return res.status(400).json({ message: 'You cannot revoke your own super admin role' });
  if (target.isSuperAdmin && (await UserRepository.countSuperAdmins()) <= 1) {
    return res.status(400).json({ message: 'At least one super admin must remain' });
  }
  const updated = await UserRepository.update(target.id, { isSuperAdmin: false } as any);
  invalidateCache({ cache: 'superAdmin', op: 'delete', key: target.id });
  await closeUserTransports(target.id); // drop the transport (not a server disconnect, which never reconnects): the tab reconnects and re-joins only the workspaces it may read
  await logAudit(req.user!.id, 'admin.user.revoke', { targetType: 'User', targetId: target.id, ip: req.ip, details: { email: target.email } });
  return res.json(publicUser(updated));
}));

router.post('/users/:id/suspend', validate(schemas.suspendUserSchema), async (req: AuthRequest, res: Response) => {
  const target = await loadTargetUser(req, res);
  if (!target) return;
  const { suspended } = req.body as { suspended: boolean };
  if (suspended && target.id === req.user!.id) return res.status(400).json({ message: 'You cannot suspend your own account' });
  // authenticate() rejects any status other than 'active', so this takes
  // effect on the user's very next request.
  const updated = await UserRepository.update(target.id, { status: suspended ? 'suspended' : 'active' } as any);
  // Close the suspended user's open sockets so they stop receiving live events (A9.3).
  if (suspended) disconnectUserSockets(target.id);
  await logAudit(req.user!.id, suspended ? 'admin.user.suspend' : 'admin.user.unsuspend', { targetType: 'User', targetId: target.id, ip: req.ip, details: { email: target.email } });
  return res.json(publicUser(updated));
});

// 16 characters without look-alikes (0 O 1 l I), in groups of 4 so it can be read out loud.
const TEMP_PASSWORD_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
const TEMP_PASSWORD_DAYS = 3;
const temporaryPassword = () => Array.from({ length: 4 }, () =>
  Array.from({ length: 4 }, () => TEMP_PASSWORD_ALPHABET[crypto.randomInt(TEMP_PASSWORD_ALPHABET.length)]).join('')).join('-');

router.post('/users/:id/reset-password', validate(schemas.emptyBodySchema), async (req: AuthRequest, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  const target = await loadTargetUser(req, res);
  if (!target) return;
  if (target.id === req.user!.id) return res.status(400).json({ message: 'You cannot reset your own password here' });
  const state = passwordResetState(target, await SystemConfigRepository.getConfig());
  if (state === 'sso') return res.status(400).json({ message: 'This user signs in with SSO and has no password' });
  if (state === 'admin_login_off') return res.status(400).json({ message: 'Password sign-in is off for super admins' });

  const password = temporaryPassword();
  const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
  const expiresAt = new Date(Date.now() + TEMP_PASSWORD_DAYS * 24 * 60 * 60 * 1000);
  let accessTokensRevoked = 0;
  try {
    await getSequelize().transaction(async (transaction) => {
      const where = { id: target.id };
      await SqlUser.update({ passwordHash, mustChangePassword: true, tempPasswordExpiresAt: expiresAt }, { where, transaction });
      await SqlUser.increment('tokenVersion', { where, transaction }); // ends every session issued before
      accessTokensRevoked = await AccessTokenRepository.revokeAllForUser(target.id, 'admin_reset', transaction);
    });
  } catch (e) {
    // A database error carries the statement's values, the hash among them: record its name only.
    recordHandledError('password-reset', new Error(`Password reset failed (${(e as Error).name})`));
    return res.status(500).json({ message: 'Could not reset the password. Try again.' });
  }
  await clearLoginFailures(target.email);
  disconnectUserSockets(target.id);
  await logAudit(req.user!.id, 'admin.user.reset_password', {
    targetType: 'User', targetId: target.id, ip: req.ip,
    details: { email: target.email, accessTokensRevoked, expiresAt: expiresAt.toISOString() },
  });
  return res.json({ temporaryPassword: password, expiresAt: expiresAt.toISOString() });
});

/** The refusals shared by the delete and its preview. Answers the request itself and returns null. */
async function loadDeletableUser(req: AuthRequest, res: Response) {
  const target = await loadTargetUser(req, res);
  if (!target) return null;
  if (target.id === req.user!.id) {
    res.status(400).json({ message: 'You cannot delete your own account' });
    return null;
  }
  if (target.isSuperAdmin && (await UserRepository.countSuperAdmins()) <= 1) {
    res.status(400).json({ message: 'At least one super admin must remain' });
    return null;
  }
  return target;
}

/** What deleting this user would do to their workspaces. Changes nothing. */
router.get('/users/:id/deletion-preview', async (req: AuthRequest, res: Response) => {
  const target = await loadDeletableUser(req, res);
  if (!target) return;
  return res.json(await planUserDeletion(target.id));
});

// Keeps the audit row within a TEXT column on every database; the counts stay exact.
const AUDIT_LIST_MAX = 100;
const auditList = <T extends { name: string }>(items: T[]) => items.slice(0, AUDIT_LIST_MAX).map(i => ({ ...i, name: i.name.slice(0, 80) }));

router.delete('/users/:id', validate(schemas.deleteUserSchema), (req: AuthRequest, res: Response) => serializeAdminChange(async () => {
  const target = await loadDeletableUser(req, res);
  if (!target) return;
  let result: UserDeletionResult;
  try {
    result = await deleteUserAccount(target.id, req.user!.id, req.body);
  } catch (e) {
    if (!(e instanceof UserDeletionError)) throw e;
    return res.status(e.status).json({ code: e.code, message: e.message, ...(e.plan ? { plan: e.plan } : {}) });
  }
  afterUserDeleted(target.id, req.user!.id, result);
  const counts = {
    workspacesDeleted: result.deleted.length,
    workspacesTransferred: result.transferred.length,
    workspacesHandedOver: result.handedOver.length,
    membershipsRemoved: result.membershipsRemoved.length,
  };
  await logAudit(req.user!.id, 'admin.user.delete', {
    targetType: 'User', targetId: target.id, ip: req.ip,
    details: {
      email: target.email, ...counts,
      deleted: auditList(result.deleted), transferredToAdmin: auditList(result.transferred), handedOver: auditList(result.handedOver),
    },
  });
  return res.json({ message: 'User deleted', ...counts, deleted: result.deleted, transferred: result.transferred, handedOver: result.handedOver });
}));

/** Drops cached permissions and tells open clients. Runs only once the delete is committed. */
function afterUserDeleted(userId: string, adminId: string, result: UserDeletionResult) {
  invalidateCache({ cache: 'superAdmin', op: 'delete', key: userId });
  invalidateCache({ cache: 'role', op: 'prefix', key: `${userId}:` });
  const kept = [...result.transferred, ...result.handedOver].map(w => w._id).concat(result.membershipsRemoved);
  for (const id of [...result.deleted.map(w => w._id), ...kept]) invalidateCache({ cache: 'role', op: 'suffix', key: `:${id}` });
  // Collection/folder/request -> workspace lookups of the deleted workspaces.
  if (result.deleted.length) invalidateCache({ cache: 'workspaceId', op: 'clear' });
  disconnectUserSockets(userId);
  // Only the deleted user was in them; the admins and, for a public one, everybody else still list them.
  for (const w of result.deleted) emitWorkspaceDeleted({ id: w._id, name: w.name, isPublic: w.isPublic });
  for (const w of result.transferred) emitToUser(adminId, 'workspace:added', { workspaceId: w._id });
  for (const w of result.handedOver) {
    emitToUser(w.newOwnerId, 'workspace:added', { workspaceId: w._id });
    if (w.previousRole !== 'owner') emitToUser(w.newOwnerId, 'workspace:role_changed', { workspaceId: w._id, role: 'owner' });
  }
  for (const id of kept) emitToWorkspace(id, 'workspace:members_changed', { workspaceId: id });
}

router.get('/workspaces', async (req: AuthRequest, res: Response) => {
  const { cursor, limit, scope, q } = req.query as Record<string, string>;
  const query = typeof q === 'string' ? q : '';
  const result = await WorkspaceRepository.list({
    limit: Math.min(Number(limit) || 50, 200), cursor, q: query,
    scope: scope === 'team' || scope === 'personal' ? scope : 'all',
  });
  const counts = await WorkspaceRepository.countScopes(query);

  // Owner and size are what an admin scans this table for; the stored row only
  // has the owner's id and no counts.
  const wsIds = result.items.map(w => w.id);
  // EXPLORE-R3-ADMIN-OWNER: the owners are the members with the owner role now; ownerId is only who created it.
  const ownerIdsOf = (w: typeof result.items[number]) => {
    const current = w.members.filter(m => m.role === 'owner').map(m => String(m.userId));
    return current.length ? [...current].sort((a, b) => Number(b === String(w.ownerId)) - Number(a === String(w.ownerId))) : [String(w.ownerId)];
  };
  const ownerIds = [...new Set(result.items.flatMap(ownerIdsOf))];
  const owners = ownerIds.length ? await SqlUser.findAll({ where: { id: ownerIds }, attributes: ['id', 'name', 'email'], raw: true }) : [];
  const ownerById = new Map(owners.map((u: any) => [String(u.id), u]));
  const collections = wsIds.length ? await SqlCollection.findAll({ where: { workspaceId: wsIds }, attributes: ['id', 'workspaceId'], raw: true }) : [];
  const wsOfCollection = new Map(collections.map((c: any) => [String(c.id), String(c.workspaceId)]));
  // Counts and sizes come from SQL (one row per collection), not from loading every request row.
  const sized = ['name', 'url', 'params', 'headers', 'auth', 'body', 'settings', 'preRequestScript', 'testScript', 'description', 'comments']
    .map(c => `COALESCE(${textLength(SqlRequest.sequelize!, SqlRequest.sequelize!.getQueryInterface().quoteIdentifier(c))}, 0)`).join(' + ');
  const perCollection = collections.length
    ? await SqlRequest.findAll({
        where: { collectionId: collections.map((c: any) => c.id) },
        attributes: ['collectionId', [fn('COUNT', col('id')), 'n'], [literal(`SUM(${sized})`), 'bytes']],
        group: ['collectionId'], raw: true,
      }) as any[]
    : [];
  const storageBytes = new Map<string, number>();
  const requestCounts: any[] = [];
  for (const r of perCollection) {
    requestCounts.push({ collectionId: r.collectionId, n: r.n });
    const wsId = wsOfCollection.get(String(r.collectionId));
    if (wsId) storageBytes.set(wsId, (storageBytes.get(wsId) || 0) + (Number(r.bytes) || 0));
  }
  const collectionCount = new Map<string, number>();
  const requestCount = new Map<string, number>();
  for (const c of collections as any[]) storageBytes.set(String(c.workspaceId), (storageBytes.get(String(c.workspaceId)) || 0) + Buffer.byteLength(JSON.stringify(c)));
  for (const c of collections as any[]) collectionCount.set(String(c.workspaceId), (collectionCount.get(String(c.workspaceId)) || 0) + 1);
  for (const r of requestCounts as any[]) {
    const wsId = wsOfCollection.get(String(r.collectionId));
    if (wsId) requestCount.set(wsId, (requestCount.get(wsId) || 0) + Number(r.n));
  }

  const workspaces = result.items.map(w => {
    const owners = ownerIdsOf(w).map(id => ownerById.get(id)).filter(Boolean).map((o: any) => ({ _id: o.id, name: o.name, email: o.email }));
    return {
      ...w,
      owner: owners[0] ?? null,
      owners,
      collectionCount: collectionCount.get(w.id) || 0,
      requestCount: requestCount.get(w.id) || 0,
      storageBytes: storageBytes.get(w.id) || 0,
    };
  });
  return res.json({ workspaces, nextCursor: result.nextCursor, counts });
});

router.get('/logs', async (req: AuthRequest, res: Response) => {
  // Newest first, filterable by actor/action/date and paged with page+limit.
  const { userId, action, from, to, page, limit } = req.query as Record<string, string>;
  const pageSize = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const pageNo = Math.max(Number(page) || 1, 1);
  const filter: Record<string, any> = {};
  if (userId) filter.userId = String(userId);
  if (action) filter.action = String(action).slice(0, 50);
  const fromDate = from ? new Date(from) : null;
  const toDate = to ? new Date(to) : null;
  if (fromDate && !isNaN(fromDate.getTime())) filter.createdAt = { ...(filter.createdAt || {}), [Op.gte]: fromDate };
  if (toDate && !isNaN(toDate.getTime())) filter.createdAt = { ...(filter.createdAt || {}), [Op.lte]: toDate };
  const [logs, total] = await Promise.all([
    AuditLogRepository.list(filter, pageSize, (pageNo - 1) * pageSize),
    AuditLogRepository.count(filter),
  ]);
  // Same enrichment as the workspace Activity tab: the table only stores the
  // user id, which told the admin nothing.
  const userIds = [...new Set(logs.map(l => String(l.userId)))];
  const users = userIds.length ? await SqlUser.findAll({ where: { id: userIds }, attributes: ['id', 'name', 'email'], raw: true }) : [];
  const byId = new Map(users.map((u: any) => [String(u.id), u]));
  const wsIds = [...new Set(logs.filter(l => l.targetType === 'Workspace' && l.targetId).map(l => String(l.targetId)))];
  const wsRows = wsIds.length ? await SqlWorkspace.findAll({ where: { id: wsIds }, attributes: ['id', 'name'], raw: true }) : [];
  const wsName = new Map(wsRows.map((w: any) => [String(w.id), w.name]));
  const enriched = logs.map(l => {
    const u = byId.get(String(l.userId));
    return { ...l, userId: u ? { _id: u.id, name: u.name, email: u.email } : l.userId, targetName: l.targetType === 'Workspace' ? wsName.get(String(l.targetId)) : undefined };
  });
  // Audit entries carry user-controlled names. Emit `<`, `>` and `&` as JSON
  // unicode escapes so the raw body can never carry markup; JSON.parse on the
  // client still yields the original text, which React renders as plain text.
  const body = JSON.stringify({ logs: enriched, total, page: pageNo, limit: pageSize })
    .replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
  return res.type('application/json').send(body);
});

router.get('/errors', async (req: AuthRequest, res: Response) => {
  const parsed = listErrorsQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    return res.status(400).json({ message: 'Invalid query', issues: parsed.error.issues });
  }
  const groups = await FpErrorRepository.listGroups(parsed.data);
  return res.json({ groups, hasMore: groups.length === parsed.data.limit });
});

router.get('/errors/:fingerprint', async (req: AuthRequest, res: Response) => {
  const items = await FpErrorRepository.findOccurrences(req.params.fingerprint);
  return res.json({ items });
});

// "Fixed": the fault is resolved, so every stored occurrence of it is removed.
router.delete('/errors/:fingerprint', async (req: AuthRequest, res: Response) => {
  const deleted = await FpErrorRepository.deleteFingerprint(req.params.fingerprint);
  // The fingerprint is a 64-char hash, too long for audit_logs.targetId (VARCHAR(36)).
  await logAudit(req.user!.id, 'fperror.resolve', {
    targetType: 'fperror',
    ip: req.ip,
    details: { deleted, fingerprint: req.params.fingerprint },
  });
  return res.json({ deleted });
});

// Stands in for a stored secret on read; a PUT that echoes it back leaves the
// stored value untouched.
const SECRET_MASK = '••••••••';
function maskConfigSecrets(config: any) {
  if (!config) return config;
  const masked = JSON.parse(JSON.stringify(config));
  if (masked.auth?.smtp?.pass) masked.auth.smtp.pass = SECRET_MASK;
  for (const key of ['googleOAuth', 'githubOAuth', 'microsoftOAuth', 'customOAuth']) {
    if (masked.auth?.[key]?.clientSecret) masked.auth[key].clientSecret = SECRET_MASK;
  }
  if (masked.proxy?.password) masked.proxy.password = SECRET_MASK;
  if (masked.server?.redis?.password) masked.server.redis.password = SECRET_MASK;
  return masked;
}

router.get('/config', async (_req: AuthRequest, res: Response) => {
  const config = await SystemConfigRepository.getConfig();
  return res.json(maskConfigSecrets(config));
});

router.get('/environment', async (_req: AuthRequest, res: Response) => {
  res.set('Cache-Control', 'no-store');
  return res.json(await buildServerEnvironment());
});

router.get('/secrets/status', async (_req: AuthRequest, res: Response) => {
  res.set('Cache-Control', 'no-store');
  return res.json(await secretsStatus());
});

// Seals plaintext secrets and re-seals those sealed with a retired key (key rotation). Started by an admin, never at boot.
let resealRunning = false;
router.post('/secrets/reseal', validate(schemas.emptyBodySchema), async (req: AuthRequest, res: Response) => {
  if (!getCertKey()) return res.status(409).json({ message: 'CERT_ENCRYPTION_KEY is not set on the server, so there is nothing to seal with.' });
  if (resealRunning) return res.status(409).json({ message: 'Encryption is already running.' });
  resealRunning = true;
  try {
    const { before, after } = await resealAllSecrets();
    systemConfigCache.delete('global');
    await logAudit(req.user!.id, 'admin.secrets.reseal', { ip: req.ip, details: { sealed: before.plaintext, resealed: before.previousKey, unreadable: after.unreadable, remaining: after.pending } });
    return res.json({ before, after });
  } finally {
    resealRunning = false;
  }
});

router.put('/config', validate(schemas.updateConfigSchema), async (req: AuthRequest, res: Response) => {
  const update = JSON.parse(JSON.stringify(req.body));
  if (update.auth?.smtp?.pass === SECRET_MASK) delete update.auth.smtp.pass;
  for (const key of ['googleOAuth', 'githubOAuth', 'microsoftOAuth', 'customOAuth']) {
    if (update.auth?.[key]?.clientSecret === SECRET_MASK) delete update.auth[key].clientSecret;
  }
  if (update.proxy?.password === SECRET_MASK) delete update.proxy.password;
  if (update.server?.redis?.password === SECRET_MASK) delete update.server.redis.password;
  // An enabled provider needs its OAuth URL hostname, whether sent now or already stored.
  const stored = await SystemConfigRepository.getConfig();
  const noHost = OAUTH_PROVIDERS.filter((id) => {
    const k = configKey(id);
    const merged = { ...stored?.auth?.[k], ...update.auth?.[k] };
    return merged.enabled && missingOAuthFields(id, merged).includes(OAUTH_HOST_FIELD);
  });
  if (noHost.length) return res.status(400).json({ message: `Set the ${OAUTH_HOST_FIELD} for: ${noHost.join(', ')}` });

  // Never lock everyone out: password login may only be disabled while an active SSO super-admin exists.
  if (update.auth?.disableAdminLogin === true) {
    const ssoAdmins = await UserRepository.list({ isSuperAdmin: true, authType: 'sso', status: 'active' }, { limit: 1 });
    if (!ssoAdmins.items.length) {
      return res.status(400).json({ message: 'Cannot disable admin password login: no active super-admin signs in with SSO. Sign in once with SSO and make that user a super-admin first.' });
    }
  }

  // Saving an enabled Redis config requires that it connects.
  if (update.server?.redis) {
    const redis = { ...stored?.server.redis, ...update.server.redis };
    if (redis.enabled) {
      const failure = await testRedis(redis);
      if (failure) return res.status(400).json({ message: `Redis connection failed: ${failure}` });
    }
  }

  const config = await SystemConfigRepository.updateConfig(update);
  await logAudit(req.user!._id as any, 'admin.config.update', {
    ip: req.ip, details: { fields: Object.keys(req.body) },
  });
  return res.json(maskConfigSecrets(config));
});

// "Test Connection" on the Redis settings; a masked password means "use the stored one".
router.post('/test-redis', validate(schemas.testRedisSchema), async (req: AuthRequest, res: Response) => {
  const body = { ...req.body, enabled: true };
  if (body.password === SECRET_MASK) body.password = (await SystemConfigRepository.getConfig())?.server.redis.password ?? '';
  const failure = await testRedis(body);
  if (failure) return res.status(400).json({ message: `Redis connection failed: ${failure}` });
  return res.json({ message: `Connected to ${body.host}:${body.port}` });
});

// "Test Connection" on the SMTP settings. Takes the form's current values, so
// an unsaved config can be checked; a masked password means "use the stored one".
// A bad host or login is the admin's input, not a server fault, so it answers
// 400 with the transport's message rather than a 500.
const smtpTestInFlight = new Set<string>();
router.post('/test-smtp', validate(schemas.testSmtpSchema), async (req: AuthRequest, res: Response) => {
  // Q9.6: one identical SMTP check per admin at a time (double click / retry
  // storm). "Identical" includes the effective private-target policy, so
  // re-running after an admin flips that setting is not a duplicate.
  const body = req.body as { host: string; port?: number; user?: string };
  const allowPrivate = !!(await SystemConfigRepository.getConfig())?.proxy?.allowPrivateTargets;
  const adminId = String((req as any).user?.id ?? (req as any).userId ?? req.ip ?? 'admin');
  const guardKey = [adminId, body.host, body.port ?? '', body.user ?? '', allowPrivate].join('|');
  if (smtpTestInFlight.has(guardKey)) {
    return res.status(429).json({ message: 'An SMTP test is already running - please wait.' });
  }
  smtpTestInFlight.add(guardKey);
  try {
    return await runSmtpTest(req, res);
  } finally {
    // Short cooldown so a double click whose first check failed instantly is still coalesced.
    setTimeout(() => smtpTestInFlight.delete(guardKey), 1000).unref();
  }
});

async function runSmtpTest(req: AuthRequest, res: Response) {
  const body = req.body as { host: string; port?: number; user?: string; pass?: string };
  let pass = body.pass;
  if (pass === SECRET_MASK) pass = (await SystemConfigRepository.getConfig())?.auth.smtp?.pass;
  const port = body.port || 587;
  // Same guard as the WSDL import: without "allow private targets" this
  // endpoint must not be usable to probe the server's own network.
  const cfg = await SystemConfigRepository.getConfig();
  if (!cfg?.proxy?.allowPrivateTargets && (await isPrivateOrReservedHost(body.host.replace(/^\[|\]$/g, '')))) {
    return res.status(400).json({ message: new SsrfBlockedError().message });
  }
  const nodemailer = await import('nodemailer');
  const transporter = nodemailer.createTransport({
    host: body.host,
    port,
    secure: port === 465,
    auth: body.user ? { user: body.user, pass: pass || '' } : undefined,
    connectionTimeout: 8000,
    greetingTimeout: 8000,
    socketTimeout: 8000,
  });
  try {
    await transporter.verify();
    return res.json({ message: `Connected to ${body.host}:${port}` });
  } catch (err: any) {
    return res.status(400).json({ message: `SMTP connection failed: ${err?.message || 'unknown error'}` });
  } finally {
    transporter.close();
  }
}

// ── Whole-system export / import ────────────────────────────────────────────
// The file is encrypted with a password the admin chooses (it carries password hashes, secret variables,
// OAuth/SMTP secrets and client certificates). Secrets sealed with this server's CERT_ENCRYPTION_KEY are
// written in plaintext *inside* the encrypted file and sealed again with the target server's key.
const transferErr = (res: Response, e: unknown) => {
  if (e instanceof TransferError) return res.status(e.status).json({ message: e.message, ...(e.code ? { code: e.code } : {}) });
  throw e;
};
const transferPassword = (req: AuthRequest): string | null => {
  const raw = req.headers['x-transfer-password'];
  const pw = typeof raw === 'string' ? Buffer.from(raw, 'base64').toString('utf8') : '';
  return pw.length >= 8 ? pw : null;
};

// A stolen session must not be able to walk off with every secret on the server, or replace all of it.
const reauthLimiter = rateLimit({ name: 'admin-reauth', windowMs: 15 * 60 * 1000, max: () => getServerSettings().rateLimit.loginMax, message: 'Too many attempts — please try again later.', keyBy: (req) => String((req as AuthRequest).user!._id) });
const REAUTH = { password: 'Enter your account password', signIn: 'Sign out and sign in again, then do this within 10 minutes' };
/** An import that replaces or overwrites what is here; adding only what is missing is not. */
const destructive = (req: AuthRequest) => req.query.mode !== 'merge' || req.query.onConflict === 'overwrite';

router.post('/system/export', validate(schemas.systemExportSchema), reauthLimiter, async (req: AuthRequest, res: Response) => {
  const { password, includeHistory } = req.body ?? {};
  if (typeof password !== 'string' || password.length < 8) return res.status(400).json({ message: 'Choose a password of at least 8 characters.' });
  if (!(await reauthenticate(req, res, req.body.currentPassword, REAUTH))) return;
  try {
    await assertExportable();
  } catch (e) { return transferErr(res, e); }
  await logAudit(req.user!._id as any, 'admin.export.system', { ip: req.ip, details: { includeHistory: includeHistory === true } });
  res.setHeader('Content-Disposition', `attachment; filename="reqspace-system-${new Date().toISOString().slice(0, 10)}.rqsx"`);
  res.setHeader('Content-Type', 'application/octet-stream');
  try {
    await pipeline(Readable.from(encryptRecords(exportRecords({ includeHistory: includeHistory === true }), password)), res);
  } catch (e) {
    // Bytes are already on the way: pipeline cut the connection, so the download fails instead of looking whole.
    console.error('System export failed:', (e as Error).message);
  }
});

// The body is the raw file, written to a temp file as it arrives (after the superadmin check above, so an
// anonymous request never gets its body read, SEC09). The preview keeps it under an id, so the import that
// follows does not send it again.
const UPLOAD_TTL_MS = 30 * 60 * 1000;
const uploads = new Map<string, { path: string; userId: string; timer: NodeJS.Timeout }>();

const DEFAULT_IMPORT_LIMIT = '4gb';
const importLimit = () => {
  const parse = (v: string) => /^\s*([\d.]+)\s*(b|kb|mb|gb)?\s*$/i.exec(v);
  const text = parse(process.env.SYSTEM_IMPORT_MAX_SIZE || '') ? process.env.SYSTEM_IMPORT_MAX_SIZE!.trim() : DEFAULT_IMPORT_LIMIT;
  const m = parse(text)!;
  return { text, bytes: Number(m[1]) * 1024 ** ['b', 'kb', 'mb', 'gb'].indexOf((m[2] || 'b').toLowerCase()) };
};

async function receiveBackup(req: AuthRequest): Promise<string> {
  const { text, bytes: limit } = importLimit();
  const path = join(os.tmpdir(), `reqspace-restore-${crypto.randomUUID()}`);
  let size = 0;
  try {
    // The rest of an oversized body is read and thrown away, so the client gets the 413 instead of a reset.
    await pipeline(req, new Transform({
      transform(c, _enc, cb) { size += c.length; cb(null, size <= limit ? c : undefined); },
    }), createWriteStream(path, { mode: 0o600 }));
    if (size > limit) throw new TransferError(`The file is larger than this server accepts (${text}). Raise SYSTEM_IMPORT_MAX_SIZE to import it.`, 413);
    if (!size) throw new TransferError('A file is required.');
    return path;
  } catch (e) {
    await rm(path, { force: true });
    if ((e as NodeJS.ErrnoException).code === 'ENOSPC') throw new TransferError('The server has no disk space left in its temp folder for this file.', 507);
    throw e;
  }
}

function dropUpload(id: string) {
  const u = uploads.get(id);
  if (!u) return;
  uploads.delete(id);
  clearTimeout(u.timer);
  rm(u.path, { force: true }).catch(() => {});
}

// A large backup takes longer than the usual request limit to arrive. After the router's super admin check only.
const longUpload = (req: AuthRequest, _res: Response, next: () => void) => { allowLongUpload(req); next(); };

router.post('/system/import/preview', longUpload, validate(schemas.systemImportSchema), async (req: AuthRequest, res: Response) => {
  const pw = transferPassword(req);
  if (!pw) return res.status(400).json({ message: 'A file and its password are required.' });
  let path: string | undefined;
  try {
    path = await receiveBackup(req);
    const preview = await previewImport(await openBackup(path, pw), req.query.mode === 'merge' ? 'merge' : 'replace');
    const uploadId = crypto.randomUUID();
    const userId = String(req.user!._id);
    for (const [id, u] of uploads) if (u.userId === userId) dropUpload(id); // one waiting file per admin
    uploads.set(uploadId, { path, userId, timer: setTimeout(() => dropUpload(uploadId), UPLOAD_TTL_MS).unref() });
    path = undefined;
    return res.json({ ...preview, uploadId });
  } catch (e) { return transferErr(res, e); } finally { if (path) await rm(path, { force: true }); }
});

router.post('/system/import', longUpload, validate(schemas.systemImportSchema),
  (req: AuthRequest, res: Response, next: () => void) => (destructive(req) ? reauthLimiter(req, res, next) : next()),
  async (req: AuthRequest, res: Response) => {
  const pw = transferPassword(req);
  if (!pw) return res.status(400).json({ message: 'A file and its password are required.' });
  const mode = req.query.mode === 'merge' ? 'merge' : 'replace';
  const onConflict = req.query.onConflict === 'keep' || req.query.onConflict === 'overwrite' ? req.query.onConflict : undefined;
  const accountPassword = Buffer.from(String(req.headers['x-account-password'] ?? ''), 'base64').toString('utf8');
  if (destructive(req) && !(await reauthenticate(req, res, accountPassword, REAUTH))) return;
  const uploadId = typeof req.query.uploadId === 'string' ? req.query.uploadId : null;
  let path: string | undefined;
  try {
    const kept = uploadId ? uploads.get(uploadId) : undefined;
    // Gone after a restart, after 30 minutes, or the request reached another replica: the client sends the file again.
    if (uploadId && kept?.userId !== String(req.user!._id)) return res.status(410).json({ message: 'The uploaded file is no longer here. Preview it again.' });
    path = kept ? undefined : await receiveBackup(req);
    const result = await applyImport(await openBackup(kept?.path ?? path!, pw), { mode, applyConfig: req.query.applyConfig === 'true', onConflict });
    if (uploadId) dropUpload(uploadId);
    await logAudit(req.user!._id as any, 'admin.import.system', { ip: req.ip, details: { mode, onConflict, ...result } });
    return res.json(result);
  } catch (e) { return transferErr(res, e); } finally { if (path) await rm(path, { force: true }); }
});

const EXPORT_PAGE = 100;

/** A saved response without its secrets; the columns are JSON text. */
function withoutSnapshotSecrets(row: any) {
  const m = maskSnapshot(parseBody(row.request) ?? { method: 'GET', url: '' }, parseBody(row.responseHeaders) ?? {}, row.responseBody ?? null);
  return { ...row, request: JSON.stringify(m.request), responseHeaders: JSON.stringify(m.headers), responseBody: m.body, secretsIncluded: false };
}

// The dump is written a page of rows (and one attached file) at a time, so its size is not held in memory.
async function* workspaceDump(workspaceId: string, includeSecrets: boolean) {
  const hashes = new Set<string>();
  const collectionIds: string[] = [];
  yield `{"workspace":${JSON.stringify(await WorkspaceRepository.findById(workspaceId))}`;

  // The ids first, in the order the database lists them; then the rows themselves, page by page.
  async function* section(name: string, model: any, where: any, each: (row: any) => any, size = EXPORT_PAGE) {
    const ids: string[] = (await model.findAll({ attributes: ['id'], where, raw: true })).map((r: any) => r.id);
    yield `,"${name}":[`;
    let sep = '';
    for (let i = 0; i < ids.length; i += size) {
      const page = ids.slice(i, i + size);
      const rows = new Map((await model.findAll({ where: { id: page }, raw: true })).map((r: any) => [r.id, r]));
      for (const id of page) {
        const row = rows.get(id);
        if (!row) continue; // deleted while exporting
        const opened = openRowSecrets(model.getTableName(), row as any);
        // Without secrets nothing credential-like leaves: a dump is a file that gets copied, mailed and left in Downloads.
        // Saved responses are masked by their own rule (`each`).
        yield sep + JSON.stringify(each(includeSecrets || model === SqlRequestSnapshot ? opened : maskRowSecrets(model.getTableName(), opened)));
        sep = ',';
      }
    }
    yield ']';
  }

  yield* section('collections', SqlCollection, { workspaceId }, (r) => { collectionIds.push(r.id); return r; });
  yield* section('folders', SqlFolder, { collectionId: collectionIds }, (r) => r);
  yield* section('requests', SqlRequest, { collectionId: collectionIds }, (r) => {
    for (const hash of bodyHashes(parseBody(r.body))) hashes.add(hash);
    return r;
  });
  // Imported WSDLs (requests link to them by id) and saved responses; both can be large, so smaller pages.
  yield* section('apiSchemas', SqlApiSchema, { collectionId: collectionIds }, (r) => r, 5);
  yield* section('requestSnapshots', SqlRequestSnapshot, { collectionId: collectionIds }, (r) => {
    for (const hash of bodyHashes(parseBody(r.request)?.body)) hashes.add(hash);
    return includeSecrets ? r : withoutSnapshotSecrets(r);
  }, 20);
  // File variables hold files too (environments and Globals).
  const variableFiles = (owner: 'environment' | 'global') => (r: any) => { for (const hash of ownerHashes(owner, parseBody(r.variables))) hashes.add(hash); return r; };
  yield* section('environments', SqlEnvironment, { workspaceId }, variableFiles('environment'));
  // The Global variables: one row per workspace. An older export has no such section.
  yield* section('globals', SqlGlobalEnvironment, { workspaceId }, variableFiles('global'));

  // Attached files travel once each, by sha256.
  yield ',"files":{';
  let sep = '';
  for (const hash of hashes) {
    const file = await FileRepository.get(workspaceId, hash);
    if (!file) continue;
    yield `${sep}${JSON.stringify(hash)}:${JSON.stringify({ contentType: file.contentType, data: file.data.toString('base64') })}`;
    sep = ',';
  }
  yield '}}';
}

// Without secrets: plain JSON (a GET, so the browser downloads it itself). With secrets: a POST that carries the
// password in its body, never in a URL, and the whole file is encrypted like a system backup.
router.get('/export/:workspaceId', async (req: AuthRequest, res: Response) => {
  const workspaceId = req.params.workspaceId;
  if (req.query.includeSecrets === 'true') return res.status(400).json({ message: 'An export with secrets is encrypted: send a POST with a password.' });
  await logAudit(req.user!._id as any, 'admin.export', { ip: req.ip, targetId: workspaceId as any });
  // Content-Disposition: attachment, or the browser would navigate to the JSON and abandon the SPA.
  res.setHeader('Content-Disposition', `attachment; filename="reqspace-export-${workspaceId}.json"`);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  try {
    await pipeline(Readable.from(workspaceDump(workspaceId, false)), res);
  } catch (e) {
    // The status is already sent: pipeline cut the connection, so the download fails instead of looking whole.
    console.error('Workspace export failed:', (e as Error).message);
  }
});

router.post('/export/:workspaceId', validate(schemas.workspaceExportSchema), async (req: AuthRequest, res: Response) => {
  const workspaceId = req.params.workspaceId;
  const { password } = req.body ?? {};
  if (typeof password !== 'string' || password.length < 8) return res.status(400).json({ message: 'Choose a password of at least 8 characters.' });
  await logAudit(req.user!._id as any, 'admin.export.secrets', { ip: req.ip, targetId: workspaceId as any });
  res.setHeader('Content-Disposition', `attachment; filename="reqspace-export-${encodeURIComponent(workspaceId)}.rqsw"`);
  res.setHeader('Content-Type', 'application/octet-stream');
  try {
    await pipeline(Readable.from(encryptStream(workspaceDump(workspaceId, true), password, WORKSPACE_FORMAT, WORKSPACE_VERSION)), res);
  } catch (e) {
    console.error('Workspace export failed:', (e as Error).message);
  }
});

const parseBody = (body: unknown): any => { try { return typeof body === 'string' ? JSON.parse(body) : body; } catch { return null; } };

// The body is the export file itself: written to disk like a system backup, then read in pieces (see index.ts).
router.post('/import/:workspaceId', longUpload, validate(schemas.systemImportSchema), async (req: AuthRequest, res: Response) => {
  const workspaceId = req.params.workspaceId;

  // Importing into a workspace that already has data needs an explicit choice,
  // otherwise every collection and environment silently doubles.
  const oldCollections = await SqlCollection.findAll({ where: { workspaceId }, attributes: ['id'], raw: true }) as Array<{ id: string }>;
  const oldEnvironments = await SqlEnvironment.findAll({ where: { workspaceId }, attributes: ['id'], raw: true }) as Array<{ id: string }>;
  const mode = req.query.mode;
  if (oldCollections.length + oldEnvironments.length > 0 && mode !== 'append' && mode !== 'overwrite') {
    await finished(req.resume()); // read the file away, so the client gets the answer instead of a reset
    return res.status(409).json({
      code: 'WORKSPACE_NOT_EMPTY',
      message: 'Workspace is not empty. Retry with ?mode=append to add to it or ?mode=overwrite to replace its collections and environments.',
      collections: oldCollections.length,
      environments: oldEnvironments.length,
    });
  }

  let path: string | undefined;
  try {
    path = await receiveBackup(req);
    const globals = await importWorkspaceFile(path, workspaceId, String(req.user!._id), transferPassword(req) ?? undefined, mode === 'overwrite' ? 'overwrite' : 'append');
    // Open editors of Globals follow the import like any other save.
    if (globals) {
      // As the environments route sends it: secret values never travel on the socket.
      emitToWorkspace(workspaceId, 'environment:updated', { ...globals, variables: maskSecretVariables(globals.variables, 'viewer'), isGlobal: true, updatedByName: req.user?.name });
    }
  } catch (e) { return transferErr(res, e); } finally { if (path) await rm(path, { force: true }); }

  // Replace: the dump is already in, so a failed import never loses the old data.
  if (mode === 'overwrite') {
    for (const c of oldCollections) await CascadeRepository.deleteCollectionTree(c.id);
    if (oldEnvironments.length > 0) await SqlEnvironment.destroy({ where: { id: oldEnvironments.map(e => e.id) } });
  }

  await logAudit(req.user!._id as any, 'admin.import', { ip: req.ip, targetId: workspaceId as any });
  return res.json({ message: 'Import successful' });
});

export default router;
