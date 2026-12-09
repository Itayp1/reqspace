import { validate } from '../middleware/validate';
import * as schemas from '../schemas/share.schemas';
import { Router, Request, Response } from 'express';
import { SqlSharedLink, SqlCollection } from '../db/sql-models';
import crypto from 'crypto';
import { z } from 'zod';
import { Op } from 'sequelize';
import { sealValue } from '../utils/fieldSecrets';
import { EnvironmentRepository, type IEnvironmentRecord } from '../repositories/EnvironmentRepository';
import { authenticate, AuthRequest } from '../middleware/auth';
import { getUserWorkspaceRole } from '../middleware/rbac';
import { RequestRepository, type IRequestRecord } from '../repositories/RequestRepository';
import { CollectionRepository } from '../repositories/CollectionRepository';
import { FolderRepository } from '../repositories/FolderRepository';
import { emitToWorkspace } from '../socketUtils';
import { logAudit } from '../repositories/AuditLogRepository';
import { rateLimit } from '../middleware/rateLimit';
import { getServerSettings } from '../repositories/SystemConfigRepository';

const router = Router();
const shareGetLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: () => getServerSettings().rateLimit.shareMax, message: 'Too many requests' });

// Ids are short hex strings; anything else (NUL bytes, quotes, a 1000-char id)
// cannot exist, so answer 404 without ever reaching the database.
// 20 base64url characters = 120 random bits. Older 12-character ids (48 bits) are no longer served.
const SHORT_ID_RE = /^[A-Za-z0-9_-]{20}$/;

// Secrets people paste into URLs: ?access_token=..., ?api_key=..., user:pass@host.
const SENSITIVE_QUERY_RE = /auth|token|key|secret|cookie|pass|signature|credential|session/i;
function sanitizeSharedUrl(url: string): string {
  if (!url) return url;
  const [base, ...rest] = url.split('?');
  const cleanBase = base.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@?#]*@/i, '$1');
  if (rest.length === 0) return cleanBase;
  const [query, ...hash] = rest.join('?').split('#');
  const kept = query.split('&').map(pair => {
    const eq = pair.indexOf('=');
    const key = eq === -1 ? pair : pair.slice(0, eq);
    let decoded = key;
    try { decoded = decodeURIComponent(key); } catch { /* keep raw */ }
    // A {{variable}} placeholder is not a secret; a literal value is.
    const isPlaceholder = eq !== -1 && /^(\{\{[^{}]+\}\}|%7B%7B.*%7D%7D)$/i.test(pair.slice(eq + 1));
    return SENSITIVE_QUERY_RE.test(decoded) && eq !== -1 && !isPlaceholder ? `${key}=` : pair;
  }).join('&');
  return cleanBase + '?' + kept + (hash.length ? '#' + hash.join('#') : '');
}

// What an anonymous viewer (and a fork made from the link) gets of a request.
function toSafeRequest(r: IRequestRecord) {
  return {
    name: r.name,
    method: r.method,
    url: sanitizeSharedUrl(r.url),
    description: r.description,
    headers: r.headers?.filter(h => !h.key?.toLowerCase().match(/auth|token|key|secret|cookie|pass/)),
    auth: { type: r.auth?.type || 'none' }
  };
}

router.get('/:shortId', shareGetLimiter, async (req: Request, res: Response) => {
  if (!SHORT_ID_RE.test(String(req.params.shortId))) {
    return res.status(404).json({ message: 'Link not found or expired' });
  }
  const link = await SqlSharedLink.findOne({ where: { shortId: req.params.shortId } });
  if (!link) {
    return res.status(404).json({ message: 'Link not found or expired' });
  }
  
  if (link.expiresAt && link.expiresAt < new Date()) {
    return res.status(404).json({ message: 'Link expired' });
  }

  const collection = await SqlCollection.findByPk(link.collectionId, { raw: true });
  if (!collection) {
    return res.status(404).json({ message: 'Collection not found' });
  }

  const rawRequests = await RequestRepository.findByCollection(String(collection.id));
  // Folders are exposed by position only (no internal ids, no auth or scripts),
  // so the page can group requests the way the sidebar does (UX-023).
  const rawFolders = await FolderRepository.findByCollection(String(collection.id));
  const folderIndex = new Map(rawFolders.map((f, i) => [f.id, i]));
  const folders = rawFolders.map((f, i) => ({
    key: i,
    name: f.name,
    parent: f.parentFolderId != null ? (folderIndex.get(f.parentFolderId) ?? null) : null,
    order: f.order ?? 0,
  }));
  const safeRequests = rawRequests.map(r => ({
    ...toSafeRequest(r),
    folder: r.folderId != null ? (folderIndex.get(r.folderId) ?? null) : null,
    order: r.order ?? 0,
  }));
  
  return res.json({
    collection: {
      name: collection.name,
      description: collection.description
    },
    folders,
    requests: safeRequests,
    expiresAt: link.expiresAt
  });
});

const MAX_LINKS_PER_COLLECTION = 20;
const MAX_LINKS_PER_USER = 100;
const SECRET_NAME_RE = /key|token|secret|password|passwd|auth/i;

interface IShareVar { key: string; value: string | null; secret: boolean; origin: 'environment' | 'custom' }

/** The stored variable list of a link (values opened by the model getter). */
function linkVariables(link: SqlSharedLink): IShareVar[] {
  if (!link.variables) return [];
  try {
    const v = JSON.parse(link.variables);
    return Array.isArray(v) ? v : [];
  } catch { return []; }
}

/** What the list endpoints say about a link's variables: names and counts, never values. */
function variableSummary(vars: IShareVar[]) {
  const set = vars.filter(v => v.value).length;
  return { variableKeys: vars.map(v => v.key), variablesSet: set, variablesAsked: vars.length - set };
}

router.post('/collection/:id', authenticate, validate(schemas.createShareSchema), async (req: AuthRequest, res: Response) => {
  const { expiresInDays, label, variables } = req.body as z.infer<typeof schemas.createShareSchema>;

  const collection = await SqlCollection.findByPk(req.params.id);
  if (!collection) {
    return res.status(404).json({ message: 'Collection not found' });
  }

  if (!req.user!.isSuperAdmin) {
    const role = await getUserWorkspaceRole(String(req.user!._id), String(collection.workspaceId));
    if (!role || role === 'viewer') {
      return res.status(403).json({ message: 'Editor role required in this workspace to share a collection' });
    }
  }

  const userId = String(req.user!._id);
  const now = new Date();
  const active = { [Op.or]: [{ expiresAt: null }, { expiresAt: { [Op.gt]: now } }] };
  const inCollection = await SqlSharedLink.count({ where: { collectionId: collection.id, ...active } });
  if (inCollection >= MAX_LINKS_PER_COLLECTION) {
    return res.status(409).json({ code: 'LINK_LIMIT', count: inCollection, limit: MAX_LINKS_PER_COLLECTION, message: `This collection already has ${inCollection} active public links (the limit is ${MAX_LINKS_PER_COLLECTION}). Revoke one first.` });
  }
  const byUser = await SqlSharedLink.count({ where: { createdBy: userId, ...active } });
  if (byUser >= MAX_LINKS_PER_USER) {
    return res.status(409).json({ code: 'LINK_LIMIT', count: byUser, limit: MAX_LINKS_PER_USER, message: `You already have ${byUser} active public links (the limit is ${MAX_LINKS_PER_USER}). Revoke one first.` });
  }

  // Resolve the variable list. In environment mode the server reads the values itself: the client only names keys.
  const mode = variables?.mode ?? 'none';
  let env: IEnvironmentRecord | null = null;
  if (mode === 'environment') {
    if (!variables?.environmentId) return res.status(400).json({ message: 'environmentId is required in environment mode' });
    env = await EnvironmentRepository.findById(variables.environmentId);
    // Another workspace's environment must look like it does not exist.
    if (!env || String(env.workspaceId) !== String(collection.workspaceId)) return res.status(404).json({ message: 'Environment not found' });
  }
  const envByKey = new Map((env?.variables ?? []).filter(v => v.enabled !== false).map(v => [v.key, v]));
  const allowSecret = new Set(variables?.allowSecretKeys ?? []);
  const stored: IShareVar[] = [];
  const secretKeysWithValue: string[] = [];
  const seen = new Set<string>();
  for (const item of mode === 'none' ? [] : variables?.items ?? []) {
    if (item.include === false || seen.has(item.key)) continue;
    seen.add(item.key);
    const src = envByKey.get(item.key);
    const fromEnv = !!src;
    const secret = fromEnv ? (src!.type === 'secret' || (src as any).isSecret === true) : item.secret === true;
    // An explicit value (also '') wins; otherwise the environment's own value. `prompt` always means "recipient fills in".
    let value: string | null = item.prompt ? null : item.value !== undefined ? item.value : (fromEnv ? (src!.value ?? '') : null);
    if (value === '') value = null;
    // A secret value leaves only when the creator confirmed that exact key.
    if (value && secret && !allowSecret.has(item.key)) value = null;
    if (value && secret) secretKeysWithValue.push(item.key);
    stored.push({ key: item.key, value, secret: secret || (!!value && SECRET_NAME_RE.test(item.key)), origin: fromEnv ? 'environment' : 'custom' });
  }
  if (stored.some(v => v.value) && process.env.NODE_ENV === 'production') {
    try { sealValue('probe'); } catch {
      return res.status(409).json({ code: 'NO_ENCRYPTION_KEY', message: 'Values cannot be stored in a link until an encryption key (CERT_ENCRYPTION_KEY) is configured on the server.' });
    }
  }

  const shortId = crypto.randomBytes(15).toString('base64url');
  const expiresAt = new Date(now.getTime() + expiresInDays * 86_400_000);

  const link = await SqlSharedLink.create({
    shortId,
    token: crypto.randomBytes(32).toString('hex'), // legacy NOT NULL column; never returned
    collectionId: collection.id,
    workspaceId: collection.workspaceId,
    createdBy: userId,
    expiresAt,
    label: label || null,
    envMode: mode,
    sourceEnvironmentId: env?.id ?? null,
    sourceEnvironmentName: env?.name ?? null,
    variables: stored.length ? JSON.stringify(stored) : null,
  });

  // Names only, never values.
  logAudit(userId, 'share.create', {
    targetType: 'Workspace', targetId: String(collection.workspaceId), ip: req.ip,
    details: {
      linkId: link.id, collectionId: String(collection.id), expiresAt, label: label || null, envMode: mode,
      environmentName: env?.name ?? null, keys: stored.map(v => v.key),
      keysWithValue: stored.filter(v => v.value).map(v => v.key), secretKeysWithValue,
    },
  }).catch(() => {});

  return res.json({
    id: link.id,
    shortId: link.shortId,
    url: '/share/' + link.shortId,
    expiresAt: link.expiresAt,
    label: link.label,
    envMode: mode,
    ...variableSummary(stored),
  });
});

// Active links of a collection, so they can still be seen and revoked after
// the dialog that created them was closed.
router.get('/collection/:id/links', authenticate, async (req: AuthRequest, res: Response) => {
  const collection = await SqlCollection.findByPk(req.params.id);
  if (!collection) {
    return res.status(404).json({ message: 'Collection not found' });
  }
  let workspaceRole: string | null | undefined;
  if (!req.user!.isSuperAdmin) {
    workspaceRole = await getUserWorkspaceRole(String(req.user!._id), String(collection.workspaceId));
    if (!workspaceRole || workspaceRole === 'viewer') {
      return res.status(403).json({ message: 'Editor role required in this workspace to manage share links' });
    }
  }
  const links = await SqlSharedLink.findAll({ where: { collectionId: collection.id }, order: [['createdAt', 'DESC']] });
  const now = new Date();
  return res.json(links
    .filter(l => !l.expiresAt || l.expiresAt >= now)
    .map(l => ({
      shortId: l.shortId,
      url: '/share/' + l.shortId,
      expiresAt: l.expiresAt,
      createdAt: l.createdAt,
      canRevoke: req.user!.isSuperAdmin || String(l.createdBy) === String(req.user!._id) || workspaceRole === 'owner',
    })));
});

// A signed-in user copies a shared collection into one of their workspaces.
// Only the public view is copied (no auth values, no secret-looking headers).
router.post('/:shortId/fork', validate(schemas.forkShareSchema), authenticate, async (req: AuthRequest, res: Response) => {
  if (!SHORT_ID_RE.test(String(req.params.shortId))) {
    return res.status(404).json({ message: 'Link not found or expired' });
  }
  const link = await SqlSharedLink.findOne({ where: { shortId: req.params.shortId } });
  if (!link || (link.expiresAt && link.expiresAt < new Date())) {
    return res.status(404).json({ message: 'Link not found or expired' });
  }
  const source = await SqlCollection.findByPk(link.collectionId, { raw: true });
  if (!source) return res.status(404).json({ message: 'Collection not found' });

  const { workspaceId } = req.body;
  if (!req.user!.isSuperAdmin) {
    const role = await getUserWorkspaceRole(String(req.user!._id), String(workspaceId));
    if (!role || role === 'viewer') {
      return res.status(403).json({ message: 'Editor role required in the target workspace' });
    }
  }

  const userId = String(req.user!._id);
  const collection = await CollectionRepository.create({
    name: source.name,
    description: source.description,
    workspaceId,
    createdBy: userId,
    order: await CollectionRepository.countByWorkspace(workspaceId),
  });
  const requests = await RequestRepository.findByCollection(String(source.id));
  let order = 0;
  for (const r of requests.map(toSafeRequest)) {
    await RequestRepository.create({
      collectionId: collection._id,
      folderId: null,
      name: r.name, method: r.method, url: r.url, description: r.description,
      headers: r.headers || [], params: [], auth: { type: 'none' },
      body: { mode: 'none' }, preRequestScript: '', testScript: '',
      comments: [], createdBy: userId, order: order++,
    });
  }
  logAudit(userId, 'collection.fork', { targetType: 'Workspace', targetId: String(workspaceId), details: { collectionId: collection._id, name: collection.name, requests: requests.length, via: 'share-link' } }).catch(() => {});
  emitToWorkspace(workspaceId, 'collection:created', collection);
  return res.json({ collectionId: collection._id, requests: requests.length });
});

router.delete('/:shortId', authenticate, async (req: AuthRequest, res: Response) => {
  if (!SHORT_ID_RE.test(String(req.params.shortId))) {
    return res.status(404).json({ message: 'Link not found' });
  }
  const link = await SqlSharedLink.findOne({ where: { shortId: req.params.shortId } });
  if (!link) {
    return res.status(404).json({ message: 'Link not found' });
  }
  if (!req.user!.isSuperAdmin && String(link.createdBy) !== String(req.user!._id)) {
    const col = await SqlCollection.findByPk(link.collectionId);
    const role = col ? await getUserWorkspaceRole(String(req.user!._id), String(col.workspaceId)) : null;
    if (role !== 'owner') return res.status(403).json({ message: 'Only the creator or a workspace owner can revoke this link' });
  }
  await link.destroy();
  return res.status(200).json({ message: 'Link revoked' });
});

export default router;
