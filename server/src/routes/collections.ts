import { validate } from '../middleware/validate';
import * as schemas from '../schemas/collections.schemas';
import { descriptionTooLong } from '../schemas/collections.schemas';
import { Router, Response, NextFunction } from 'express';
import { authenticate, AuthRequest, originOf } from '../middleware/auth';
import { requireWorkspaceRole, getUserWorkspaceRole, canSave } from '../middleware/rbac';
import { ApiSchemaRepository } from '../repositories/ApiSchemaRepository';
import { SnapshotRepository, MAX_SNAPSHOTS_PER_REQUEST } from '../repositories/SnapshotRepository';
import { planFor, upgradedSchema, findOperation } from '../utils/wsdlSchemas';
import { buildWsdlImport, sanitizeSourceUrl, WsdlImportError } from '../utils/wsdlImport';
import { generatedMark, plannedAsRequest, plannedByKey, diffSchemas, reviewRequests, linkedAdded, keepValuesDetail, keepHeaders, cachePreview, takePreview, dropPreview, type RequestReview } from '../utils/wsdlRefresh';
import { getSequelize } from '../db/sequelize';
import { forUpdate } from '../db/dialect';
import { SqlRequest, SqlRequestSnapshot, SqlCollectionFork, SqlUserProfileVariable } from '../db/sql-models';
import { EnvironmentRepository } from '../repositories/EnvironmentRepository';
import { rateLimit } from '../middleware/rateLimit';
import { sendInviteMail, mailReply } from '../utils/inviteSender';
import { planRequest, runGuarded, compileFind, operationFits, insertedVariables, noDestructive, cacheFindReplace, takeFindReplace, FindReplaceError, MAX_MATCHES, MAX_SCOPE_REQUESTS, type Plan, type PlanContext } from '../utils/findReplace';
import type { PlannedRequest, QName, ValidationSet } from '../utils/wsdlImport';
import { CollectionRepository, SettingsStaleError } from '../repositories/CollectionRepository';
import { FolderRepository } from '../repositories/FolderRepository';
import { RequestRepository, StaleVersionError } from '../repositories/RequestRepository';
import { UserRepository } from '../repositories/UserRepository';
import { logAudit, withDbLock, FOLDER_MOVE_LOCK_ID } from '../repositories/AuditLogRepository';
export type UserRole = 'viewer' | 'editor' | 'owner';
import { emitToWorkspace, emitToUser } from '../socketUtils';
import { SqlFolder } from '../db/sql-models';
import { accessRow, atLeast, collectionRoom, emitCollection, viewOfCollection, movedAwayRoom, visibleCollections, effectiveRole, emitToCollection, forClient, memberAccess, peopleOf, roleOnCollection, trackLimitedEnvironments, readableEnvironmentIds, type AccessCollection, type AccessEntry, type CollectionRole } from '../utils/collectionAccess';
import { WorkspaceRepository } from '../repositories/WorkspaceRepository';
import { workspaceIdCache } from '../utils/cache';
import { TrashRepository } from '../repositories/TrashRepository';
import { recordHandledError } from '../utils/errorReporter';
import { v4 as uuidv4 } from 'uuid';
import { createHash } from 'crypto';
// Lazy import to avoid circular deps: forks.ts → collections.ts
let _syncForks: ((id: string) => Promise<void>) | null = null;
async function loadForksModule() {
  const m = await import('./forks');
  _syncForks = m.syncForksOfCollection;
}
// Fire-and-forget: propagate a source-side change to any forks of this
// collection. Called after every collection/folder/request create, update,
// or delete so forks stay in sync (CR: this was previously defined but never
// called from any route, so auto-sync never actually ran).
function syncForksAsync(collectionId: string) {
  (async () => {
    if (!_syncForks) await loadForksModule();
    await _syncForks!(collectionId);
  })().catch((err) => recordHandledError('fork-sync', err, { route: `fork-sync:${collectionId}` }));
}

import { FileRepository, bodyHashes, withoutHashes } from '../repositories/FileRepository';
const router = Router();
type ItemKind = 'collection' | 'folder' | 'request';
const ROLE_RANK: Record<UserRole, number> = { viewer: 1, editor: 2, owner: 3 };

async function resolveWorkspaceId(kind: ItemKind, id: string): Promise<string | null> {
  const cacheKey = `${kind}:${id}`;
  const cached = workspaceIdCache.get(cacheKey);
  if (cached !== undefined) return cached;

  let workspaceId: string | null = null;
  if (kind === 'collection') {
    const c = await CollectionRepository.findById(id);
    workspaceId = c ? c.workspaceId : null;
  } else if (kind === 'folder') {
    const f = await FolderRepository.findById(id);
    if (f) {
      const c = await CollectionRepository.findById(f.collectionId);
      workspaceId = c ? c.workspaceId : null;
    }
  } else {
    const r = await RequestRepository.findById(id);
    if (r) {
      const c = await CollectionRepository.findById(r.collectionId);
      workspaceId = c ? c.workspaceId : null;
    }
  }
  
  // "Not found" is not remembered: the item may come back from the recycle bin a moment later.
  if (workspaceId) workspaceIdCache.set(cacheKey, workspaceId);
  return workspaceId;
}

/** The collection an item lives in (one primary-key read of only that column). */
async function collectionIdOf(kind: ItemKind, id: string): Promise<string | null> {
  if (kind === 'collection') return id;
  const Model = kind === 'folder' ? SqlFolder : SqlRequest;
  const row = await (Model as any).findByPk(id, { attributes: ['collectionId'], raw: true });
  return row ? String(row.collectionId) : null;
}

/**
 * Requires `minRole` on the collection of the item (collection-access-spec): its "Who can open it" and people list
 * apply to the collection and to every folder, request, schema and saved response in it. A collection the caller
 * cannot open answers 404, as if it did not exist; one they can open with too little access answers 403.
 */
function checkPermission(kind: ItemKind, minRole: UserRole, getId?: (req: AuthRequest) => Promise<string | undefined>) {
  return async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const id = (getId ? await getId(req) : undefined) ?? (getId ? '' : req.params.id || req.params.collectionId);
      const workspaceId = id ? await resolveWorkspaceId(kind, id) : null;
      if (!workspaceId) return res.status(404).json({ message: 'Item not found' });
      req.params.workspaceId = workspaceId;
      (req as any).resolvedWorkspaceId = workspaceId;
      const collection = await accessRow(await collectionIdOf(kind, id!));
      if (!collection) return res.status(404).json({ message: 'Item not found' });
      (req as any).accessCollection = collection;
      if (req.user?.isSuperAdmin) { (req as any).collectionRole = 'owner'; return next(); }

      const wsRole = await getUserWorkspaceRole(String(req.user!._id), workspaceId);
      // A non-member gets the same "not found" as for an id that does not exist (no existence oracle).
      if (!wsRole) return res.status(404).json({ message: 'Item not found' });
      const effective = effectiveRole(String(req.user!._id), wsRole, collection);
      if (!effective) return res.status(404).json({ message: 'Item not found' });
      (req as any).collectionRole = effective;
      if (ROLE_RANK[effective] < ROLE_RANK[minRole]) {
        return res.status(403).json({ message: `Requires ${minRole} role (your role: ${effective})` });
      }
      return next();
    } catch (e) {
      next(e);
    }
  };
}

/** The caller's access on a request's collection, or null when they cannot open it. */
async function readableRole(req: AuthRequest, kind: 'request', id: string): Promise<UserRole | null> {
  return roleOnCollection(req.user, await accessRow(await collectionIdOf(kind, id)));
}

/**
 * The sockets of the people who can open the collection of the request (`req.accessCollection`, set by
 * checkPermission), worked out once per request: every live event about that collection's content goes there.
 */
const roomOf = (req: AuthRequest): ReturnType<typeof collectionRoom> =>
  ((req as any).collectionRoomOnce ??= collectionRoom(String((req as any).resolvedWorkspaceId), (req as any).accessCollection));

router.use(authenticate);

// A move is a write to the destination collection too, so the caller needs
// editor rights there and the destination must be in the same workspace.
async function authorizeMoveTarget(req: AuthRequest, res: Response, targetCollectionId: string): Promise<boolean> {
  const targetWs = await resolveWorkspaceId('collection', targetCollectionId);
  if (!targetWs || targetWs !== String((req as any).resolvedWorkspaceId)) {
    res.status(400).json({ message: 'Target collection must be in the same workspace' });
    return false;
  }
  if (req.user?.isSuperAdmin) return true;
  const role = await roleOnCollection(req.user, await accessRow(targetCollectionId));
  if (!role) {
    res.status(404).json({ message: 'Target collection not found' });
    return false;
  }
  if (!atLeast(role, 'editor')) {
    res.status(403).json({ message: 'Requires editor role on the target collection' });
    return false;
  }
  return true;
}

// ?full=1 returns every collection with complete request records, for clients
// that keep the whole workspace in memory. Without it the response stays the
// capped, summary-only shape.
/**
 * Records a change (never a read or a send) under the workspace, so GET /workspaces/:id/activity and the admin log
 * show it. `details` carries ids, names and the NAMES of changed fields only: never bodies, URLs, scripts or secrets.
 */
function auditChange(req: AuthRequest, workspaceId: string, action: string, details: Record<string, unknown>) {
  logAudit(String(req.user!._id), action, { targetType: 'Workspace', targetId: String(workspaceId), details }).catch(() => {});
}

/** The collections of a workspace the caller can open, as clients get them (with `myRole`, without the people list). */
function openable(req: AuthRequest, list: Awaited<ReturnType<typeof CollectionRepository.findByWorkspace>>) {
  const wsRole = (req as any).workspaceRole as string | undefined;
  const out: Array<ReturnType<typeof forClient<(typeof list)[number]>>> = [];
  for (const c of list) {
    const role = effectiveRole(String(req.user!._id), wsRole, c, !!req.user!.isSuperAdmin);
    if (role) out.push(forClient(viewOfCollection(c, role), role));
  }
  return out;
}

router.get('/workspaces/:workspaceId/tree', requireWorkspaceRole('limited'), async (req: AuthRequest, res: Response) => {
  const full = req.query.full === '1' || req.query.full === 'true';
  // Only the collections the caller can open (collection-access-spec): the rest is never read past this line.
  const found = openable(req, await CollectionRepository.findByWorkspace(req.params.workspaceId, full ? undefined : { limit: 200 }));
  const ids = found.map(c => c._id);
  // hasSchemas: the tree offers "New SOAP request…" without loading each collection's WSDL list first.
  const [withSchemas, forks] = await Promise.all([
    ApiSchemaRepository.collectionsWithSchemas(ids),
    // Lazy import: forks.ts imports from this file's module graph.
    import('./forks').then(m => m.forkStateForTree(req.params.workspaceId, ids.map(String))),
  ]);
  const collections = found.map(c => ({ ...c, ...(withSchemas.has(String(c._id)) ? { hasSchemas: true } : {}), ...forks.get(String(c._id)) }));
  let json: string;
  if (ids.length > 0 && full) {
    // Full mode: the requests' JSON columns go out as stored (no parse, no stringify again).
    const [folders, requests] = await Promise.all([FolderRepository.findByCollections(ids), RequestRepository.findJsonByCollections(ids)]);
    json = '{"collections":' + JSON.stringify(collections) + ',"folders":' + JSON.stringify(folders) + ',"requests":' + requests + '}';
  } else if (ids.length > 0) {
    const [folders, requests] = await Promise.all([FolderRepository.findByCollections(ids), RequestRepository.findByCollections(ids, { summaryOnly: true })]);
    json = JSON.stringify({ collections, folders, requests });
  } else {
    json = JSON.stringify({ collections, folders: [], requests: [] });
  }
  // Strong ETag over the exact JSON sent (after the role check above), so it changes with anything
  // this caller can see. no-cache makes the browser revalidate and send If-None-Match every time.
  const etag = `"${createHash('sha1').update(json).digest('base64')}"`;
  res.setHeader('ETag', etag);
  res.setHeader('Cache-Control', 'private, no-cache');
  if ((req.headers['if-none-match'] || '').split(',').some(t => t.trim() === etag)) return res.status(304).end();
  return res.type('json').send(json);
});

router.get('/workspaces/:workspaceId/collections', requireWorkspaceRole('limited'), async (req: AuthRequest, res: Response) => {
  return res.json(openable(req, await CollectionRepository.findByWorkspace(req.params.workspaceId)));
});

router.post('/workspaces/:workspaceId/collections', validate(schemas.createCollectionSchema), requireWorkspaceRole('editor'), async (req: AuthRequest, res: Response) => {
  const { name, description, variables, preRequestScript, testScript, copyAccessFrom } = req.body;
  if (!name) return res.status(400).json({ message: 'name required' });
  // R4-DUP-ACCESS: a duplicate keeps who can open the original, so its content reaches no one new.
  let copied: { roles?: AccessEntry[]; environmentIds?: string[] } = {};
  if (copyAccessFrom) {
    const from = await accessRow(String(copyAccessFrom));
    if (!from || String(from.workspaceId) !== String(req.params.workspaceId) || !(await roleOnCollection(req.user, from))) {
      return res.status(404).json({ message: 'Collection not found' });
    }
    const me = String(req.user!._id);
    // The person duplicating it fills the copy, so they edit it.
    copied = { roles: peopleOf(from).map((e) => (e.userId === me ? { ...e, role: 'editor' as const } : e)) };
    // The same people open it, so it keeps the same environments (collection-environment-spec: Duplicate keeps the links).
    copied.environmentIds = (await CollectionRepository.findById(String(copyAccessFrom)))?.environmentIds ?? [];
  }
  const order = await CollectionRepository.countByWorkspace(req.params.workspaceId);
  const collection = await CollectionRepository.create({ workspaceId: req.params.workspaceId, name, description, variables, preRequestScript, testScript, order, createdBy: String(req.user!._id), ...copied });
  logAudit(String(req.user!._id), 'collection.create', { targetType: 'Workspace', targetId: String(req.params.workspaceId), details: { collectionId: collection._id, name: collection.name } });
  await emitCollection(req.params.workspaceId, collection, 'collection:created');
  return res.status(201).json(forClient(collection, req.user!.isSuperAdmin ? 'owner' : (req as any).workspaceRole));
});

// Registered before '/collections/:id' — Express matches routes in
// registration order, and ':id' would otherwise swallow this path with
// id='reorder', silently failing schema validation on the wrong shape.
router.put('/collections/reorder', validate(schemas.reorderSchema), async (req: AuthRequest, res: Response) => {
  const { type, items } = req.body as { type: ItemKind; items: Array<{ id: string; order: number }> };
  if (!items?.length) return res.json({ message: 'Reordered' });
  if (items.length > 500) return res.status(400).json({ message: 'Too many items (max 500)' });

  const { SqlCollection, SqlFolder, SqlRequest } = await import('../db/sql-models');
  const modelMap = { collection: SqlCollection, folder: SqlFolder, request: SqlRequest };
  const Model = modelMap[type];
  if (!Model) return res.status(400).json({ message: 'Invalid type' });

  const workspaceIds = new Set<string>();
  const itemIds = items.map(it => it.id);
  let touched: any[] = [];

  if (type === 'collection') {
    touched = await SqlCollection.findAll({ where: { id: itemIds }, attributes: ['id', 'workspaceId', 'access', 'roles'], raw: true });
    touched.forEach((c: any) => workspaceIds.add(c.workspaceId));
  } else {
    const records = await (Model as any).findAll({ where: { id: itemIds }, attributes: ['id', 'collectionId'], raw: true });
    const colIds = [...new Set(records.map((r: any) => r.collectionId))];
    if (colIds.length > 0) {
      touched = await SqlCollection.findAll({ where: { id: colIds }, attributes: ['id', 'workspaceId', 'access', 'roles'], raw: true });
      touched.forEach((c: any) => workspaceIds.add(c.workspaceId));
    }
  }

  if (workspaceIds.size === 0 && items.length > 0) {
    return res.status(400).json({ message: 'Could not resolve workspace for item' });
  }

  if (!req.user!.isSuperAdmin) {
    // Usually only 1 workspace is involved, but if multiple, this is a small loop over unique workspaces.
    for (const workspaceId of workspaceIds) {
      const role = await getUserWorkspaceRole(String(req.user!._id), workspaceId);
      // Collections are arranged at workspace level (workspace editors); folders and requests by Can edit on their collection.
      if (type === 'collection' && !canSave(role)) return res.status(403).json({ message: 'Editor role required in this workspace' });
      for (const c of touched.filter((x: any) => x.workspaceId === workspaceId)) {
        const effective = effectiveRole(String(req.user!._id), role, c);
        if (!effective) return res.status(404).json({ message: 'Item not found' });
        if (type !== 'collection' && !atLeast(effective, 'editor')) return res.status(403).json({ message: 'Editor role required on this collection' });
      }
    }
  }

  // Plain per-row UPDATEs, not bulkCreate+updateOnDuplicate: the latter's
  // upsert path still builds a full INSERT for the conflict row, which fails
  // NOT NULL constraints (e.g. requests.collectionId) since only id/order are
  // supplied here.
  await Promise.all(items.map(it => (Model as any).update({ order: it.order }, { where: { id: it.id } })));

  for (const workspaceId of workspaceIds) emitToWorkspace(workspaceId, 'workspace:reordered', undefined);
  return res.json({ message: 'Reordered' });
});

/** R5-SETTINGS-LOST-UPDATE: another user or client session saved newer settings; the client shows the conflict choice from `current`. */
async function settingsStale(res: Response, e: SettingsStaleError, kind: string) {
  const updater = e.updatedBy ? await UserRepository.findById(e.updatedBy) : null;
  const { roles: _roles, ...current } = e.current;
  return res.status(409).json({ code: 'STALE', message: `A newer version of this ${kind} was saved elsewhere.`, current: { ...current, updatedByName: updater?.name } });
}

router.put('/collections/:id', validate(schemas.updateCollectionSchema), checkPermission('collection', 'editor'), async (req: AuthRequest, res: Response) => {
  const { name, description, variables, auth, preRequestScript, testScript, order, baseVersion } = req.body;
  const patch: any = {};
  for (const [k, v] of Object.entries({ name, description, variables, auth, preRequestScript, testScript, order })) { if (v !== undefined) patch[k] = v; }
  const before = patch.name !== undefined || descriptionTooLong(description) ? await CollectionRepository.findById(req.params.id) : null;
  if (descriptionTooLong(description, before?.description)) return res.status(400).json({ code: 'DESCRIPTION_TOO_LONG', message: schemas.DESCRIPTION_TOO_LONG });
  let collection;
  try {
    collection = await CollectionRepository.update(req.params.id, patch, Object.keys(patch).every((k) => k === 'order') ? undefined : { origin: originOf(req), baseVersion });
  } catch (e) {
    if (e instanceof SettingsStaleError) return settingsStale(res, e, 'collection');
    throw e;
  }
  const wsId = (req as any).resolvedWorkspaceId;
  if (before && collection && before.name !== collection.name) auditChange(req, wsId, 'collection.rename', { collectionId: req.params.id, name: collection.name, from: before.name, to: collection.name });
  const fields = Object.keys(patch).filter(k => k !== 'order' && !(k === 'name' && before && collection && before.name !== collection.name));
  if (fields.length) auditChange(req, wsId, 'collection.update', { collectionId: req.params.id, name: collection?.name, fields });
  if (collection) await emitCollection(wsId, collection, 'collection:updated', { updatedByName: req.user!.name });
  syncForksAsync(req.params.id);
  return res.json(collection && forClient(collection, (req as any).collectionRole));
});

// ── Environments attached to a collection (docs/plans/collection-environment-spec.md) ──
// The whole ordered list (default first) is set at once: attach, detach and Make default all come here. Only a
// workspace owner or editor with Can edit on the collection changes it (owner decision Q4); everyone who can open the
// collection reads it (it travels as `environmentIds` with the collection).
router.put('/collections/:id/environments', validate(schemas.setCollectionEnvironmentsSchema), checkPermission('collection', 'editor'), async (req: AuthRequest, res: Response) => {
  const wsId = String((req as any).resolvedWorkspaceId);
  if (!req.user!.isSuperAdmin && !canSave(await getUserWorkspaceRole(String(req.user!._id), wsId))) {
    return res.status(403).json({ message: 'Only workspace editors who can edit this collection can change this.' });
  }
  const ids = [...new Set(req.body.environmentIds as string[])];
  const { SqlEnvironment } = await import('../db/sql-models');
  const found = ids.length ? await SqlEnvironment.findAll({ where: { id: ids, workspaceId: wsId }, attributes: ['id', 'name'], raw: true }) as any[] : [];
  // Another workspace's environment looks like one that does not exist.
  if (found.length !== ids.length) return res.status(404).json({ message: 'Environment not found' });
  const before = await CollectionRepository.findById(req.params.id);
  if (!before) return res.status(404).json({ message: 'Collection not found' });
  const after = await trackLimitedEnvironments(wsId);
  const collection = (await CollectionRepository.update(req.params.id, { environmentIds: ids }))!;
  const attached = ids.filter((id) => !before.environmentIds.includes(id));
  const detached = before.environmentIds.filter((id) => !ids.includes(id));
  const nameOf = new Map(found.map((e) => [String(e.id), e.name]));
  // R5-ACTIVITY-DETAIL: a detached environment is named too (it is no longer in `found`).
  const goneIds = detached.filter((id) => !nameOf.has(id));
  if (goneIds.length) for (const e of await SqlEnvironment.findAll({ where: { id: goneIds }, attributes: ['id', 'name'], raw: true }) as any[]) nameOf.set(String(e.id), e.name);
  auditChange(req, wsId, 'collection.environments', {
    collectionId: collection._id, name: collection.name,
    ...(attached.length ? { attached: attached.map((id) => nameOf.get(id)) } : {}),
    ...(detached.length ? { detached: detached.map((id) => nameOf.get(id) ?? 'a deleted environment') } : {}),
    ...(!attached.length && !detached.length ? { default: nameOf.get(ids[0]) ?? null } : {}),
  });
  await emitCollection(wsId, collection, 'collection:updated');
  await after({ reason: attached.length ? 'attached' : 'detached', collectionId: collection._id, collectionName: collection.name });
  return res.json(forClient(viewOfCollection(collection, (req as any).collectionRole), (req as any).collectionRole));
});

router.delete('/collections/:id', checkPermission('collection', 'editor'), async (req: AuthRequest, res: Response) => {
  // Who may hear about it is decided before it goes (its access row goes with it).
  const room = await roomOf(req);
  const envsAfter = await trackLimitedEnvironments(String((req as any).resolvedWorkspaceId));
  const gone = await CollectionRepository.findById(req.params.id);
  // Folders, requests, share links and fork bookkeeping go with it.
  const detachedForks = (await TrashRepository.moveToTrash(req.params.id, String(req.user!._id)))?.detached ?? [];
  workspaceIdCache.delete(`collection:${req.params.id}`);
  // Its forks are kept as regular collections (FORK-DETACH); tell their owners.
  if (detachedForks.length) await (await import('./forks')).announceForksDetached(detachedForks, 'source-deleted');
  logAudit(String(req.user!._id), 'collection.delete', { targetType: 'Workspace', targetId: String((req as any).resolvedWorkspaceId), details: { collectionId: req.params.id, name: gone?.name } });
  room.emit('collection:deleted', req.params.id);
  // Limited members who had an environment only through it lose that environment.
  await envsAfter({ reason: 'access' });
  return res.json({ message: 'Collection deleted' });
});

router.get('/collections/:collectionId/folders', checkPermission('collection', 'viewer'), async (req: AuthRequest, res: Response) => {
  const folders = await FolderRepository.findByCollection(req.params.collectionId);
  return res.json(folders);
});

router.post('/collections/:collectionId/folders', validate(schemas.createFolderSchema), checkPermission('collection', 'editor'), async (req: AuthRequest, res: Response) => {
  const { name, parentFolderId, description, preRequestScript, testScript } = req.body;
  if (!name) return res.status(400).json({ message: 'name required' });
  if (parentFolderId) {
    const parent = await FolderRepository.findById(parentFolderId);
    if (!parent || parent.collectionId !== req.params.collectionId) return res.status(400).json({ message: 'Parent folder must be in this collection' });
  }
  const order = await FolderRepository.countInCollection(req.params.collectionId, parentFolderId ?? null);
  const folder = await FolderRepository.create({ collectionId: req.params.collectionId, parentFolderId: parentFolderId ?? null, name, description, preRequestScript, testScript, order });
  logAudit(String(req.user!._id), 'folder.create', { targetType: 'Workspace', targetId: String((req as any).resolvedWorkspaceId), details: { folderId: folder._id, name: folder.name, collectionId: req.params.collectionId } });
  (await roomOf(req)).emit('folder:created', folder);
  syncForksAsync(req.params.collectionId);
  return res.status(201).json(folder);
});

// FOLDER-CYCLE: moves run one at a time (across pods), so the "not into itself" check still holds when it writes.
router.put('/folders/:id', validate(schemas.updateFolderSchema), checkPermission('folder', 'editor'), async (req: AuthRequest, res: Response) => {
  if (req.body.parentFolderId === undefined && req.body.collectionId === undefined) return updateFolder(req, res);
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await withDbLock(FOLDER_MOVE_LOCK_ID, async () => { await updateFolder(req, res); return true; })) return;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  return res.status(409).json({ message: 'Another folder move is still running. Try again.' });
});

async function updateFolder(req: AuthRequest, res: Response) {
  const { name, description, parentFolderId, auth, preRequestScript, testScript, order, collectionId, baseVersion } = req.body;
  const patch: any = {};
  for (const [k, v] of Object.entries({ name, description, parentFolderId, auth, preRequestScript, testScript, order })) { if (v !== undefined) patch[k] = v; }

  const current = await FolderRepository.findById(req.params.id);
  if (!current) return res.status(404).json({ message: 'Folder not found' });
  if (descriptionTooLong(description, current.description)) return res.status(400).json({ code: 'DESCRIPTION_TOO_LONG', message: schemas.DESCRIPTION_TOO_LONG });
  const destCollectionId: string = collectionId ?? current.collectionId;
  const collectionChanged = destCollectionId !== current.collectionId;
  const parentChanged = parentFolderId !== undefined && (parentFolderId ?? null) !== (current.parentFolderId ?? null);
  // Everything nested under the folder moves with it, and a folder can't be
  // dropped into its own subtree.
  const subtreeFolderIds: string[] = [];
  if (collectionChanged || parentChanged) {
    if (collectionChanged && !(await authorizeMoveTarget(req, res, destCollectionId))) return;
    const siblings = await FolderRepository.findByCollection(current.collectionId);
    const queue = [current._id];
    while (queue.length) {
      const id = queue.shift()!;
      subtreeFolderIds.push(id);
      for (const f of siblings) if (f.parentFolderId === id) queue.push(f._id);
    }
    if (parentFolderId) {
      if (subtreeFolderIds.includes(parentFolderId)) return res.status(400).json({ message: 'A folder cannot be moved into itself' });
      const parent = await FolderRepository.findById(parentFolderId);
      if (!parent || parent.collectionId !== destCollectionId) return res.status(400).json({ message: 'Parent folder must be in the target collection' });
    }
    if (collectionChanged) patch.collectionId = destCollectionId;
    if (order === undefined) patch.order = await FolderRepository.countInCollection(destCollectionId, parentFolderId !== undefined ? (parentFolderId ?? null) : (current.parentFolderId ?? null));
  }

  let folder;
  try {
    folder = await FolderRepository.update(req.params.id, patch, Object.keys(patch).every((k) => ['order', 'parentFolderId', 'collectionId'].includes(k)) ? undefined : { origin: originOf(req), baseVersion });
  } catch (e) {
    if (e instanceof SettingsStaleError) return settingsStale(res, e, 'folder');
    throw e;
  }
  if (!folder) return res.status(404).json({ message: 'Folder not found' });
  {
    const wsId = (req as any).resolvedWorkspaceId;
    const base = { folderId: folder._id, name: folder.name, collectionId: folder.collectionId };
    if (patch.name !== undefined && patch.name !== current.name) auditChange(req, wsId, 'folder.rename', { ...base, from: current.name, to: folder.name });
    if (collectionChanged || parentChanged) auditChange(req, wsId, 'folder.move', { ...base, fromCollectionId: current.collectionId, parentFolderId: folder.parentFolderId ?? null });
    const fields = Object.keys(patch).filter(k => !['order', 'name', 'collectionId', 'parentFolderId'].includes(k));
    if (fields.length) auditChange(req, wsId, 'folder.update', { ...base, fields });
  }
  // Moved to another collection: its people get the update; people who could open only the old one see it go.
  const dest = collectionChanged ? await accessRow(destCollectionId) : null;
  const room = collectionChanged ? await collectionRoom(String((req as any).resolvedWorkspaceId), dest) : await roomOf(req);
  const away = collectionChanged ? await movedAwayRoom(String((req as any).resolvedWorkspaceId), (req as any).accessCollection, dest) : null;
  room.emit('folder:updated', { ...folder, updatedByName: req.user!.name });
  away?.emit('folder:deleted', folder._id);
  if (collectionChanged) {
    for (const fid of subtreeFolderIds) {
      if (fid !== folder._id) {
        const child = await FolderRepository.update(fid, { collectionId: destCollectionId });
        if (child) { room.emit('folder:updated', child); away?.emit('folder:deleted', fid); }
      }
      for (const r of await RequestRepository.findByFolder(fid)) {
        const moved = await RequestRepository.update(r._id, { collectionId: destCollectionId }, { silent: true });
        if (moved) { room.emit('request:updated', moved); away?.emit('request:deleted', r._id); }
      }
    }
    syncForksAsync(current.collectionId);
  }
  syncForksAsync(folder.collectionId);
  return res.json(folder);
}

router.delete('/folders/:id', checkPermission('folder', 'editor'), async (req: AuthRequest, res: Response) => {
  const folder = await FolderRepository.findById(req.params.id);
  // The whole subtree: nested folders and the requests inside any of them, deleted for good (BIN-COLLECTIONS-ONLY).
  // Deleting one level used to orphan everything below it.
  const removed = await TrashRepository.deleteForGood('folder', req.params.id);
  for (const id of removed) workspaceIdCache.delete(`folder:${id}`);
  logAudit(String(req.user!._id), 'folder.delete', { targetType: 'Workspace', targetId: String((req as any).resolvedWorkspaceId), details: { folderId: req.params.id, name: folder?.name } });
  (await roomOf(req)).emit('folder:deleted', req.params.id);
  if (folder) syncForksAsync(folder.collectionId);
  return res.json({ message: 'Folder deleted' });
});

/**
 * Attaches an `authorName` to every comment. The stored shape only has a
 * `userId`, so without this the UI had nothing to show but "You" or the
 * literal word "User" for everyone else.
 */
async function withCommentAuthors<T extends { comments: any[] } | null>(request: T): Promise<T> {
  if (!request || !request.comments?.length) return request;
  const userIds = [...new Set(request.comments.map((c: any) => String(c.userId)))];
  const { SqlUser } = await import('../db/sql-models');
  const users = await SqlUser.findAll({ where: { id: userIds }, attributes: ['id', 'name'], raw: true });
  const names = new Map(users.map((u: any) => [String(u.id), u.name]));
  return {
    ...request,
    comments: request.comments.map((c: any) => ({ ...c, authorName: names.get(String(c.userId)) ?? 'Unknown user' })),
  };
}

router.get('/collections/:collectionId/requests', checkPermission('collection', 'viewer'), async (req: AuthRequest, res: Response) => {
  let requests;
  if (req.query.folderId !== undefined) {
    const folderId = req.query.folderId === 'null' ? null : String(req.query.folderId);
    if (folderId !== null) {
      const folder = await FolderRepository.findById(folderId);
      if (!folder || folder.collectionId !== req.params.collectionId) return res.status(404).json({ message: 'Folder not found' });
    }
    requests = folderId === null
      ? (await RequestRepository.findByCollection(req.params.collectionId)).filter(r => r.folderId === null)
      : await RequestRepository.findByFolder(folderId);
  } else {
    requests = await RequestRepository.findByCollection(req.params.collectionId);
  }
  return res.json(requests);
});

router.post('/collections/:collectionId/requests', validate(schemas.createRequestSchema), checkPermission('collection', 'editor'), async (req: AuthRequest, res: Response) => {
  if (req.body.folderId) {
    const folder = await FolderRepository.findById(req.body.folderId);
    if (!folder || folder.collectionId !== req.params.collectionId) return res.status(400).json({ message: 'Folder must be in this collection' });
  }
  const defaultOrder = await RequestRepository.countInCollection(req.params.collectionId, req.body.folderId ?? null);
  const { name, method, url, params, headers, auth, body, settings, preRequestScript, testScript, description, folderId, order, copySnapshotsFrom } = req.body;
  // The saved responses of the source come along only when the caller can read it.
  const snapshotSource = copySnapshotsFrom ? await readableRole(req, 'request', copySnapshotsFrom) : null;
  if (copySnapshotsFrom && !snapshotSource) return res.status(404).json({ message: 'Source request not found' });
  const targetWs = String((req as any).resolvedWorkspaceId);
  let savedBody = body;
  // Copy to workspace: the source request's attached files come along (over quota: the row stays, marked not saved).
  if (copySnapshotsFrom && body) {
    const source = await RequestRepository.findById(copySnapshotsFrom);
    const sourceWs = source ? (await CollectionRepository.findById(source.collectionId))?.workspaceId : null;
    if (sourceWs && String(sourceWs) !== targetWs) {
      // Only files the source request really holds are carried; anything else is refused below.
      const attached = await FileRepository.refHashes('request', copySnapshotsFrom);
      const missing = await FileRepository.carry(String(sourceWs), targetWs, bodyHashes(body).filter((h) => attached.has(h)));
      savedBody = withoutHashes(body, missing);
    }
  }
  const fileError = savedBody && await FileRepository.checkBody(targetWs, savedBody);
  if (fileError) return res.status(400).json({ message: fileError });
  // EXPLORE-R2-AUTH: a new request uses the folder's or collection's auth unless told otherwise (Postman does the same).
  const request = await RequestRepository.create({ name: name || 'New request', method, url, params, headers, auth: auth ?? { type: 'inherit' }, body: savedBody, settings, preRequestScript, testScript, description, folderId: folderId ?? null, collectionId: req.params.collectionId, order: order ?? defaultOrder, createdBy: String(req.user!._id), ...createdByOrigin(req) });
  if (snapshotSource) {
    const wsId = String((req as any).resolvedWorkspaceId);
    // Like a fork: a viewer of the source gets the secrets masked.
    const copies = await SnapshotRepository.copyToRequest(copySnapshotsFrom, { requestId: request._id, collectionId: req.params.collectionId, workspaceId: wsId }, { mask: snapshotSource === 'viewer' });
    for (const s of copies) (await roomOf(req)).emit('snapshot:created', s);
  }
  // targetId is the workspace, not the request: GET /workspaces/:id/activity
  // filters audit rows by targetId, so logging the request id here meant the
  // workspace Activity tab could never show this (or anything else). The
  // request's own id and name stay in `details`.
  // R5-ACTIVITY-DETAIL: where it was created (collection and folder names), so the feed does not say only "created request".
  const homeCollection = await CollectionRepository.findById(req.params.collectionId).catch(() => null);
  const homeFolder = request.folderId ? await FolderRepository.findById(request.folderId).catch(() => null) : null;
  logAudit(String(req.user!._id), 'request.create', {
    targetType: 'Workspace',
    targetId: String((req as any).resolvedWorkspaceId),
    details: { requestId: request._id, requestName: request.name, collectionId: req.params.collectionId, ...(homeCollection ? { collectionName: homeCollection.name } : {}), ...(homeFolder ? { folderName: homeFolder.name } : {}) },
  }).catch(() => {});
  (await roomOf(req)).emit('request:created', request);
  syncForksAsync(req.params.collectionId);
  return res.status(201).json(request);
});

router.get('/requests/:id', checkPermission('request', 'viewer'), async (req: AuthRequest, res: Response) => {
  const request = await RequestRepository.findById(req.params.id);
  if (!request) return res.status(404).json({ message: 'Request not found' });
  // This is the route a page reload reads comments back through, so it needs
  // the same author enrichment the POST/DELETE responses get.
  const updater = request.updatedBy ? await UserRepository.findById(request.updatedBy) : null;
  return res.json(await withCommentAuthors({ ...request, updatedByName: updater?.name }));
});

// Imported WSDL schemas of a collection (no documents), and the prepared validation set the client validates against.
router.get('/collections/:id/schemas', checkPermission('collection', 'viewer'), async (req: AuthRequest, res: Response) => {
  const list = await ApiSchemaRepository.findByCollection(req.params.id);
  return res.json(list.map(({ _id, ...rest }) => rest));
});

const schemaCollection = async (req: AuthRequest) => (await ApiSchemaRepository.findById(req.params.id))?.collectionId;

router.get('/schemas/:id/validation',
  checkPermission('collection', 'viewer', schemaCollection),
  async (req: AuthRequest, res: Response) => {
    const stored = await ApiSchemaRepository.findById(req.params.id);
    if (!stored) return res.status(404).json({ message: 'Schema not found' });
    // A set stored before format 2 (no output/faults) is rebuilt from the stored files once.
    const schema = await upgradedSchema(stored);
    const etag = `"${schema.sha256}"`;
    res.setHeader('ETag', etag);
    res.setHeader('Cache-Control', 'private, no-cache');
    if (req.headers['if-none-match'] === etag) return res.status(304).end();
    res.type('application/json').send(schema.validation);
  });

const qn = (q: QName | null | undefined) => (q ? { ns: q.ns, local: q.local } : null);

// The operations of a stored WSDL, grouped by service and port, for the "New SOAP request" picker.
router.get('/schemas/:id/operations', checkPermission('collection', 'viewer', schemaCollection), async (req: AuthRequest, res: Response) => {
  const stored = await ApiSchemaRepository.findById(req.params.id);
  if (!stored) return res.status(404).json({ message: 'Schema not found' });
  const schema = await upgradedSchema(stored);
  const set = JSON.parse(schema.validation) as ValidationSet;
  const services: { name: string; ports: { name: string; soapVersion: string; address: string; operations: any[] }[] }[] = [];
  for (const [key, op] of Object.entries(set.operations)) {
    const [svcPort, opPart] = key.split('#');
    const svcName = op.service ?? (svcPort.includes('/') ? svcPort.slice(0, svcPort.indexOf('/')) : '');
    const portName = op.port ?? svcPort.slice(svcPort.indexOf('/') + 1);
    let svc = services.find((s) => s.name === svcName);
    if (!svc) services.push(svc = { name: svcName, ports: [] });
    let port = svc.ports.find((p) => p.name === portName);
    if (!port) svc.ports.push(port = { name: portName, soapVersion: op.soapVersion, address: op.address ?? '', operations: [] });
    port.operations.push({
      key, name: op.name ?? opPart.replace(/~\d+$/, ''), soapAction: op.soapAction, style: op.style, use: op.use,
      input: qn(op.inputElement), output: qn(op.outputElement), oneWay: !!op.oneWay, faults: (op.faults ?? []).map((f) => f.name),
    });
  }
  let files = 0;
  try { files = JSON.parse(schema.files || '[]').length; } catch { /* no stored files */ }
  return res.json({ id: schema.id, name: schema.name, services, files });
});

// New requests from WSDL operations: the same URL, headers and sample body the import creates, linked to the schema.
router.post('/schemas/:id/requests', validate(schemas.createSoapRequestsSchema), checkPermission('collection', 'editor', schemaCollection), async (req: AuthRequest, res: Response) => {
  const stored = await ApiSchemaRepository.findById(req.params.id);
  if (!stored) return res.status(404).json({ message: 'Schema not found' });
  const schema = await upgradedSchema(stored);
  const collectionId = schema.collectionId;
  const wsId = (req as any).resolvedWorkspaceId;
  let plan;
  try { plan = await planFor(schema); } catch (e: any) { return res.status(400).json({ message: `The stored WSDL could not be read again: ${e?.message ?? e}` }); }
  const byKey = new Map<string, { svc: string; port: string; r: PlannedRequest }>();
  for (const s of plan.services) for (const p of s.ports) for (const r of p.requests) byKey.set(r.operationKey, { svc: s.name, port: p.name, r });
  const ops: { key: string; svc: string; port: string; r: PlannedRequest }[] = [];
  for (const key of req.body.operations as string[]) {
    const k = byKey.has(key) ? key : [...byKey.keys()].find((x) => x.endsWith(`/${key}`));
    if (!k) return res.status(400).json({ message: `Operation ${key} is not in this WSDL` });
    ops.push({ key: k, ...byKey.get(k)! });
  }
  const target: string | null | undefined = req.body.folderId;
  const folders = await FolderRepository.findByCollection(collectionId);
  if (target && target !== 'auto' && !folders.some((f) => f._id === target)) return res.status(400).json({ message: 'Folder must be in this collection' });
  const newFolders: any[] = [];
  const folderNamed = async (name: string, parent: string | null) => {
    let f = folders.find((x) => (x.parentFolderId ?? null) === parent && x.name === name);
    if (!f) {
      f = await FolderRepository.create({ collectionId, name, parentFolderId: parent, order: await FolderRepository.countInCollection(collectionId, parent) });
      folders.push(f);
      newFolders.push(f);
    }
    return f._id;
  };
  const taken = new Map<string, Set<string>>(); // folder id -> request names in it
  const namesIn = async (folderId: string | null) => {
    const k = folderId ?? '';
    if (!taken.has(k)) {
      const list = folderId ? await RequestRepository.findByFolder(folderId) : (await RequestRepository.findByCollection(collectionId)).filter((r) => !r.folderId);
      taken.set(k, new Set(list.map((r) => r.name)));
    }
    return taken.get(k)!;
  };
  const created: any[] = [];
  for (const op of ops) {
    const folderId = target === null ? null : target && target !== 'auto' ? target : await folderNamed(op.port, await folderNamed(op.svc, null));
    const names = await namesIn(folderId);
    // A second request for an operation is "GetQuote (2)", the next free number.
    let name = ops.length === 1 && req.body.name ? req.body.name : op.r.name;
    if (!(ops.length === 1 && req.body.name) && names.has(name)) {
      let n = 2;
      while (names.has(`${op.r.name} (${n})`)) n++;
      name = `${op.r.name} (${n})`;
    }
    names.add(name);
    const request = await RequestRepository.create({
      name, collectionId, folderId, method: 'POST', url: op.r.url, headers: op.r.headers,
      body: { mode: 'raw', raw: op.r.body, rawLanguage: 'xml' } as any,
      settings: { schema: { id: schema.id, operation: op.key, generated: generatedMark(plannedAsRequest(op.r)) } } as any,
      createdBy: String(req.user!._id), params: [], auth: { type: 'none' } as any, preRequestScript: '', testScript: '',
      order: await RequestRepository.countInCollection(collectionId, folderId), comments: [], description: '', ...createdByOrigin(req),
    });
    created.push(request);
  }
  for (const f of newFolders) {
    auditChange(req, wsId, 'folder.create', { folderId: f._id, name: f.name, collectionId });
    (await roomOf(req)).emit('folder:created', f);
  }
  for (const r of created) {
    auditChange(req, wsId, 'request.create', { requestId: r._id, requestName: r.name, collectionId, source: 'wsdl', operation: r.settings?.schema?.operation });
    (await roomOf(req)).emit('request:created', r);
  }
  syncForksAsync(collectionId);
  return res.status(201).json({ requests: created, folders: newFolders });
});

// A sample response of an operation (output, a declared fault, or a Fault without detail), built from the WSDL; nothing is sent.
router.get('/schemas/:id/sample', checkPermission('collection', 'viewer', schemaCollection), async (req: AuthRequest, res: Response) => {
  const stored = await ApiSchemaRepository.findById(req.params.id);
  if (!stored) return res.status(404).json({ message: 'Schema not found' });
  const schema = await upgradedSchema(stored);
  const set = JSON.parse(schema.validation) as ValidationSet;
  const found = findOperation(set, String(req.query.operation ?? ''));
  if (!found) return res.status(404).json({ message: 'Operation not found in this WSDL' });
  const [key, op] = found;
  const message = String(req.query.message || 'output');
  let plan;
  try { plan = await planFor(schema); } catch (e: any) { return res.status(400).json({ message: `The stored WSDL could not be read again: ${e?.message ?? e}` }); }
  const sample = plan.sample(key, message);
  if (!sample) return res.status(404).json({ message: op.oneWay && message === 'output' ? `${op.name ?? 'This operation'} is one-way: the WSDL defines no response` : 'This operation has no such message' });
  const variants = [
    ...(op.oneWay ? [] : [{ value: 'output', label: `Output · ${op.outputElement?.local ?? 'empty Body'}` }]),
    ...(op.faults ?? []).map((f) => ({ value: `fault:${f.name}`, label: `Fault · ${f.name}` })),
    { value: 'fault', label: 'SOAP Fault (no detail)' },
  ];
  return res.json({
    ...sample, message, operation: key, schemaName: schema.name, variants,
    statusText: sample.status === 200 ? 'OK' : 'Internal Server Error',
    contentType: op.soapVersion === '1.2' ? 'application/soap+xml; charset=utf-8' : 'text/xml; charset=utf-8',
  });
});

// ── Refresh WSDL: an editor's machine fetches the WSDL again (the server never fetches), the server diffs it against
// the stored copy, and an apply changes requests, folders and the stored WSDL in one transaction ──
const displayName = async (id: string) => { const u = await UserRepository.findById(id); return u?.name || u?.email || 'Someone'; };
async function schemaPayload(schemaId: string, collectionId: string) {
  const s = (await ApiSchemaRepository.findByCollection(collectionId)).find((x) => x.id === schemaId);
  if (!s) return null;
  const { _id, ...rest } = s;
  return { ...rest, refreshedByName: s.refreshedBy ? await displayName(s.refreshedBy) : null };
}
const emptySet: ValidationSet = { root: '', files: {}, operations: {} };
const parseSet = (json: string): ValidationSet => { try { return JSON.parse(json); } catch { return emptySet; } };

router.patch('/schemas/:id', validate(schemas.updateApiSchemaSchema), checkPermission('collection', 'editor', schemaCollection), async (req: AuthRequest, res: Response) => {
  const stored = await ApiSchemaRepository.findById(req.params.id);
  if (!stored) return res.status(404).json({ message: 'Schema not found' });
  let sourceUrl: string | null = null;
  if (req.body.sourceUrl) {
    let protocol = '';
    try { protocol = new URL(req.body.sourceUrl).protocol; } catch { /* not a URL */ }
    if (protocol !== 'http:' && protocol !== 'https:') return res.status(400).json({ message: 'The source URL must be an http:// or https:// URL' });
    sourceUrl = sanitizeSourceUrl(req.body.sourceUrl);
  }
  await ApiSchemaRepository.update(stored.id, { sourceUrl, ...(sourceUrl ? { sourceKind: 'url' } : {}) });
  const wsId = (req as any).resolvedWorkspaceId;
  auditChange(req, wsId, 'schema.update', { schemaId: stored.id, name: stored.name, collectionId: stored.collectionId, fields: ['sourceUrl'] });
  const payload = await schemaPayload(stored.id, stored.collectionId);
  (await roomOf(req)).emit('schema:updated', payload);
  return res.json(payload);
});

router.post('/schemas/:id/refresh/preview', validate(schemas.refreshPreviewSchema), checkPermission('collection', 'editor', schemaCollection), async (req: AuthRequest, res: Response) => {
  const found = await ApiSchemaRepository.findById(req.params.id);
  if (!found) return res.status(404).json({ message: 'Schema not found' });
  const stored = await upgradedSchema(found);
  const { wsdl, files, main, sourceUrl, sourceKind } = req.body;
  if (!wsdl && !files?.length) return res.status(400).json({ message: 'A WSDL document is required' });
  let bundle = files?.length ? files : [{ id: 'f0', name: 'service.wsdl', content: wsdl }];
  // A pasted / uploaded copy of a single document takes the stored main file's name, so the same WSDL is "up to date".
  if (bundle.length === 1 && !bundle[0].url) {
    let storedMain: { name?: string } | undefined;
    try { storedMain = JSON.parse(stored.files || '[]')[0]; } catch { /* no stored files */ }
    if (storedMain?.name) bundle = [{ ...bundle[0], name: storedMain.name }];
  }
  let plan;
  try {
    plan = await buildWsdlImport(bundle, main ?? bundle[0].id, { name: stored.name, sourceUrl });
  } catch (error: any) {
    // Nothing is stored or changed: the stored WSDL, Validate and every request stay as they are.
    const message = error instanceof WsdlImportError ? error.message : 'Failed to parse WSDL: ' + error.message;
    return res.status(400).json({ message, ...(error?.missingImports ? { missingImports: error.missingImports } : {}) });
  }
  const userId = String(req.user!._id);
  const wsId = (req as any).resolvedWorkspaceId;
  if (plan.sha256 === stored.sha256) {
    // Already up to date: only "Last refreshed" moves.
    await ApiSchemaRepository.update(stored.id, { refreshedAt: new Date(), refreshedBy: userId });
    auditChange(req, wsId, 'schema.refresh', { schemaId: stored.id, name: stored.name, collectionId: stored.collectionId, same: true, sha256: stored.sha256 });
    const payload = await schemaPayload(stored.id, stored.collectionId);
    (await roomOf(req)).emit('schema:updated', { ...payload, refresh: { same: true, byUserId: userId } });
    return res.json({ same: true, baseSha256: stored.sha256, newSha256: plan.sha256, files: plan.storedFiles.length, schema: payload });
  }
  const oldSet = parseSet(stored.validation);
  const oldPlanned = plannedByKey(await planFor(stored).catch(() => null));
  const newPlanned = plannedByKey(plan);
  const diff = diffSchemas(oldSet, plan.validation, oldPlanned, newPlanned);
  const requests = await RequestRepository.findByCollection(stored.collectionId);
  const byId = new Map(requests.map((r) => [r._id, r]));
  const reviewed = await Promise.all(reviewRequests(requests, stored.id, oldSet, plan.validation, diff, oldPlanned).map(async (r) => {
    if (r.status === 'removed') return { ...r, ...await removalRisk(byId.get(r.id)!, r) };
    const np = r.newKey ? newPlanned.get(r.newKey) : undefined;
    if (!np || !r.edited || r.status !== 'changed') return r;
    // What "Show body diff" compares: the request now, and what Overwrite makes of it (with and without its values).
    const cur = byId.get(r.id)!;
    const currentBody = cur.body?.mode === 'raw' ? String(cur.body.raw ?? '') : '';
    const kept = keepValuesDetail(currentBody, np.body);
    return { ...r, currentBody, generatedBody: np.body, keptBody: kept.xml, valuesLost: kept.lost, valuesDropped: kept.dropped };
  }));
  linkedAdded(diff.operations, reviewed);
  const counts = { changed: 0, added: 0, removed: 0, same: 0 };
  for (const o of diff.operations) counts[o.status]++;
  const entry = cachePreview({ schemaId: stored.id, userId, baseSha256: stored.sha256, plan, sourceUrl: plan.sourceUrl, sourceKind: sourceKind ?? (sourceUrl ? 'url' : 'file') });
  return res.json({
    previewId: entry.id, expiresAt: new Date(entry.expires).toISOString(), same: false,
    baseSha256: stored.sha256, newSha256: plan.sha256, name: stored.name, sourceUrl: entry.sourceUrl, files: plan.storedFiles.length, sizeBytes: plan.sizeBytes,
    counts, ports: diff.ports, operations: diff.operations, requests: reviewed, warnings: plan.warnings,
  });
});

class RefreshConflict extends Error {}
class RequestsChanged extends Error {}

/** A request of a removed operation that holds the user's work (edits, scripts, snapshots) is deleted only when the
 *  review confirms that one request; otherwise it is kept and marked "Not in WSDL". */
async function removalRisk(cur: any, r: RequestReview) {
  const scripts = !!(String(cur.preRequestScript ?? '').trim() || String(cur.testScript ?? '').trim());
  const snapshots = await SnapshotRepository.countByRequest(cur._id);
  return { scripts, snapshots, confirmDelete: r.edited || scripts || snapshots > 0 };
}

router.post('/schemas/:id/refresh/apply', validate(schemas.refreshApplySchema), checkPermission('collection', 'editor', schemaCollection), async (req: AuthRequest, res: Response) => {
  const { previewId, baseSha256 } = req.body;
  const decisions: Record<string, 'overwrite' | 'keep' | 'new' | 'delete'> = req.body.decisions ?? {};
  const skipCreate: string[] = req.body.skipCreate ?? [];
  // Owner decisions: removed operations are kept and marked unless the caller picks Delete (2026-12-14, like the dialog); Overwrite keeps the user's values.
  const opts = { keepValues: true, keepHeaders: true, createNew: true, endpoints: true, removed: 'mark' as 'delete' | 'mark' | 'obsolete', backup: true, ...(req.body.options ?? {}) };
  const preview = takePreview(previewId, req.params.id, String(req.user!._id));
  if (!preview) return res.status(409).json({ code: 'PREVIEW_EXPIRED', message: 'This review expired or was already applied. Check for changes again.' });
  const stored = await ApiSchemaRepository.findById(req.params.id);
  if (!stored) return res.status(404).json({ message: 'Schema not found' });
  const stale = () => res.status(409).json({ code: 'SCHEMA_CHANGED', message: 'The stored WSDL changed since this review (it was refreshed again). Check for changes again.' });
  if (stored.sha256 !== baseSha256 || preview.baseSha256 !== baseSha256) return stale();

  const plan = preview.plan;
  const collectionId = stored.collectionId;
  const userId = String(req.user!._id);
  const origin = originOf(req);
  const wsId = (req as any).resolvedWorkspaceId;
  const oldSet = parseSet(stored.validation);
  const oldPlanned = plannedByKey(await planFor(stored).catch(() => null));
  const newPlanned = plannedByKey(plan);
  const diff = diffSchemas(oldSet, plan.validation, oldPlanned, newPlanned);
  // Read inside the transaction (below), so what is applied is what was reviewed.
  let requests: Awaited<ReturnType<typeof RequestRepository.findByCollection>> = [];
  let reviewed: RequestReview[] = [];
  let byId = new Map<string, (typeof requests)[number]>();
  const folders = await FolderRepository.findByCollection(collectionId);
  const now = new Date();
  const summary = { updated: 0, created: 0, kept: 0, removed: 0, removedMode: opts.removed, endpoints: 0, snapshots: 0, protected: 0, valuesNotKept: 0 };
  const out = { updated: [] as any[], created: [] as any[], deleted: [] as string[], folders: [] as any[], snapshots: [] as any[] };

  const orders = new Map<string, number>();
  const nextOrder = (folderId: string | null) => {
    const k = folderId ?? '';
    if (!orders.has(k)) orders.set(k, requests.filter((r) => (r.folderId ?? null) === folderId).length);
    const n = orders.get(k)!;
    orders.set(k, n + 1);
    return n;
  };
  const names = new Map<string, Set<string>>();
  const uniqueName = (folderId: string | null, base: string) => {
    const k = folderId ?? '';
    if (!names.has(k)) names.set(k, new Set(requests.filter((r) => (r.folderId ?? null) === folderId).map((r) => r.name)));
    const set = names.get(k)!;
    let name = base;
    for (let n = 2; set.has(name); n++) name = `${base} (${n})`;
    set.add(name);
    return name;
  };
  // Only a URL still equal to the old soap:address moves; {{variables}} and hand-typed URLs stay.
  const movedUrl = (r: RequestReview, url: string): string | null => {
    if (!opts.endpoints || !r.oldKey || !r.newKey) return null;
    const o = oldSet.operations[r.oldKey]?.address, n = plan.validation.operations[r.newKey]?.address;
    return o && n && o !== n && String(url ?? '').trim() === o ? n : null;
  };
  const newRequest = (name: string, folderId: string | null, operation: string, np: { url: string; headers: any[]; body: string }) => ({
    name, collectionId, folderId, method: 'POST', url: np.url, headers: np.headers, body: { mode: 'raw', raw: np.body, rawLanguage: 'xml' } as any,
    settings: { schema: { id: stored.id, operation, generated: generatedMark(plannedAsRequest(np as any)) } } as any,
    createdBy: userId, params: [], auth: { type: 'none' } as any, preRequestScript: '', testScript: '', order: nextOrder(folderId), comments: [], description: '',
  });
  const backupName = `Before WSDL refresh · ${now.toISOString().slice(0, 16).replace('T', ' ')} UTC`;

  try {
    await getSequelize().transaction(async (t) => {
      // Locks the schema row (Postgres / MySQL; SQLite serialises writers): a second apply waits, then sees the new hash.
      const fresh = await ApiSchemaRepository.findById(stored.id, t, true);
      if (!fresh || fresh.sha256 !== baseSha256) throw new RefreshConflict();
      requests = await RequestRepository.findByCollection(collectionId, t);
      reviewed = reviewRequests(requests, stored.id, oldSet, plan.validation, diff, oldPlanned);
      byId = new Map(requests.map((r) => [r._id, r]));
      // RF-8: a teammate edited, added or deleted a request of this WSDL since the review.
      if (req.body.requests) {
        const sent = new Map<string, string | null>(req.body.requests.map((r: { id: string; updatedAt: string | null }) => [r.id, r.updatedAt]));
        const version = (id: string) => { const d = byId.get(id)?.updatedAt; return d ? new Date(d).getTime() : null; };
        // CONFLICT-SESSION: a change made by this same user + client session is not drift.
        const own = (id: string) => { const c = byId.get(id); return !!origin.session && c?.updatedBy === origin.userId && c?.updatedBySession === origin.session; };
        const drift = [...sent.keys()].some((id) => !reviewed.some((r) => r.id === id) && !own(id))
          || reviewed.some((r) => !own(r.id) && (!sent.has(r.id) || version(r.id) !== (sent.get(r.id) ? new Date(sent.get(r.id)!).getTime() : null)));
        if (drift) throw new RequestsChanged();
      }
      const folderNamed = async (name: string, parent: string | null) => {
        let f = folders.find((x) => (x.parentFolderId ?? null) === parent && x.name === name);
        if (!f) {
          f = await FolderRepository.create({ collectionId, name, parentFolderId: parent, order: folders.filter((x) => (x.parentFolderId ?? null) === parent).length }, t);
          folders.push(f);
          out.folders.push(f);
        }
        return f._id;
      };
      for (const r of reviewed) {
        const cur = byId.get(r.id)!;
        const link = cur.settings?.schema ?? {};
        if (r.status === 'gone') continue;
        if (r.status === 'removed') {
          summary.removed++;
          if (opts.removed === 'delete') {
            if ((await removalRisk(cur, r)).confirmDelete && decisions[r.id] !== 'delete') { summary.protected++; continue; }
            await RequestRepository.delete(cur._id, t); out.deleted.push(cur._id);
          }
          else if (opts.removed === 'obsolete') {
            const obsolete = await folderNamed('Obsolete', null);
            if (cur.folderId !== obsolete) out.updated.push(await RequestRepository.update(cur._id, { folderId: obsolete, order: nextOrder(obsolete) }, { silent: true, transaction: t }));
          }
          continue; // mark: "Not in WSDL" is computed from the stored set
        }
        const np = r.newKey ? newPlanned.get(r.newKey) : undefined;
        const moved = movedUrl(r, cur.url);
        const url = moved ?? cur.url;
        if (moved) summary.endpoints++;
        const settings = (patch: object) => ({ ...(cur.settings ?? {}), schema: { ...link, id: stored.id, operation: r.newKey ?? link.operation, ...patch } });
        if (r.status === 'changed' && np) {
          const decision = !r.edited ? 'update' : decisions[r.id] ?? 'overwrite';
          if (decision === 'update' || decision === 'overwrite') {
            // The backup is saved even when the request already has 50 snapshots: it is what an overwrite can be undone from.
            if (decision === 'overwrite' && opts.backup) {
              const s = await SnapshotRepository.create({ requestId: cur._id, collectionId, workspaceId: wsId, createdBy: userId }, {
                name: backupName, description: 'Saved before Refresh WSDL overwrote this request',
                request: { method: cur.method, url: cur.url, params: cur.params, headers: cur.headers, auth: cur.auth, body: cur.body },
                response: { status: 0, statusText: 'Not sent', headers: {}, body: '', responseTime: 0, size: 0 },
              }, { transaction: t });
              out.snapshots.push(s);
              summary.snapshots++;
            }
            const raw = cur.body?.mode === 'raw' ? String(cur.body.raw ?? '') : '';
            const kept = decision === 'overwrite' && opts.keepValues ? keepValuesDetail(raw, np.body) : null;
            if (kept?.lost) summary.valuesNotKept++;
            const body = kept ? kept.xml : np.body;
            const headers = decision === 'overwrite' && opts.keepHeaders ? keepHeaders(cur.headers ?? [], np.headers) : np.headers;
            // The mark is what was generated (with this URL): values the user keeps still count as edits next time.
            out.updated.push(await RequestRepository.update(cur._id, {
              method: 'POST', url, headers, body: { ...(cur.body ?? {}), mode: 'raw', raw: body, rawLanguage: 'xml' },
              settings: settings({ generated: generatedMark(plannedAsRequest(np, url)) }),
            }, { transaction: t, origin, baseVersion: cur.version ?? 0 }));
            summary.updated++;
            continue;
          }
          if (decision === 'new') {
            out.created.push(await RequestRepository.create(newRequest(uniqueName(cur.folderId ?? null, `${cur.name} (updated)`), cur.folderId ?? null, r.newKey!, np), t));
            summary.created++;
          } else summary.kept++;
        }
        // Keep mine, Create new (the original), unchanged operations: the content stays; the link follows the new key and
        // the URL the new address (an untouched request stays untouched: its mark moves with the URL).
        const keyMoved = !!r.newKey && r.newKey !== link.operation;
        if (moved || keyMoved) {
          const patch = moved && !r.edited ? { generated: generatedMark({ method: cur.method, url, headers: cur.headers, body: cur.body }) } : {};
          out.updated.push(await RequestRepository.update(cur._id, { url, settings: settings(patch) }, { transaction: t, origin, baseVersion: cur.version ?? 0 }));
        }
      }
      linkedAdded(diff.operations, reviewed);
      if (opts.createNew) {
        for (const op of diff.operations) {
          if (op.status !== 'added' || skipCreate.includes(op.key)) continue;
          const np = newPlanned.get(op.key);
          if (!np) continue;
          const folderId = await folderNamed(op.port, await folderNamed(op.service, null));
          out.created.push(await RequestRepository.create(newRequest(uniqueName(folderId, np.name), folderId, op.key, np), t));
          summary.created++;
        }
      }
      await ApiSchemaRepository.update(stored.id, {
        files: JSON.stringify(plan.storedFiles), validation: plan.validationJson, sha256: plan.sha256, sizeBytes: plan.sizeBytes,
        refreshedAt: now, refreshedBy: userId, sourceKind: preview.sourceKind,
        ...(req.body.saveSourceUrl && preview.sourceUrl ? { sourceUrl: preview.sourceUrl } : {}),
      }, t);
    });
  } catch (e) {
    if (e instanceof RefreshConflict) return stale();
    if (e instanceof RequestsChanged || e instanceof StaleVersionError) return res.status(409).json({ code: 'REQUESTS_CHANGED', message: 'Requests of this WSDL changed since this review (edited, added or deleted by someone). Check for changes again.' });
    throw e;
  }
  dropPreview(previewId);

  const byName = await displayName(userId);
  const tag = { by: byName, byUserId: userId, schemaId: stored.id };
  for (const f of out.folders) (await roomOf(req)).emit('folder:created', f);
  for (const r of out.created) (await roomOf(req)).emit('request:created', r);
  for (const r of out.updated) if (r) (await roomOf(req)).emit('request:updated', { ...r, _wsdlRefresh: tag });
  for (const id of out.deleted) { workspaceIdCache.delete(`request:${id}`); (await roomOf(req)).emit('request:deleted', id); }
  for (const s of out.snapshots) (await roomOf(req)).emit('snapshot:created', snapshotEvent(s));
  const payload = await schemaPayload(stored.id, collectionId);
  (await roomOf(req)).emit('schema:updated', { ...payload, refresh: { ...summary, byUserId: userId, by: byName } });
  auditChange(req, wsId, 'schema.refresh', { schemaId: stored.id, name: stored.name, collectionId, baseSha256, sha256: plan.sha256, ...summary, sourceKind: preview.sourceKind });
  syncForksAsync(collectionId);
  return res.json({ summary, ...(summary.snapshots ? { backupName } : {}), schema: payload, created: out.created.map((r) => r._id), updated: out.updated.filter(Boolean).map((r) => r._id), deleted: out.deleted });
});

// ── Find and replace / bulk edit: requests only (folders and the collection are never written). Preview, then one
// apply in a transaction. Contract: utils/findReplace.ts ──
const findReplaceLimit = rateLimit({ name: 'find-replace-preview', windowMs: 60_000, max: 40, keyBy: (req) => String((req as AuthRequest).user?._id ?? req.ip) });

const sendFindReplaceError = (res: Response, e: unknown) => {
  if (!(e instanceof FindReplaceError)) throw e;
  return res.status(e.status).json({ code: e.code, message: e.message });
};

/** The folder and its ancestors, closest first. */
function folderChain(folders: Awaited<ReturnType<typeof FolderRepository.findByCollection>>) {
  const byId = new Map(folders.map((f) => [f._id, f]));
  return (id: string | null | undefined) => {
    const out: typeof folders = [];
    for (let f = id ? byId.get(id) : undefined; f && !out.includes(f); f = f.parentFolderId ? byId.get(f.parentFolderId) : undefined) out.push(f);
    return out;
  };
}

/** Every {{name}} some scope defines (or a script of these requests sets). */
async function definedVariables(req: AuthRequest, workspaceId: string, userId: string, collectionVars: any[], requests: { preRequestScript: string; testScript: string }[]) {
  const [all, global, profile, readable] = await Promise.all([
    EnvironmentRepository.findByWorkspace(workspaceId), EnvironmentRepository.findGlobal(workspaceId), SqlUserProfileVariable.findOne({ where: { userId } }),
    readableEnvironmentIds(req.user, workspaceId),
  ]);
  // Only the environments the caller reads (a limited member: the attached ones).
  const environments = all.filter((e) => readable === 'all' || !!readable?.has(String(e._id)));
  let personal: any[] = [];
  try { personal = JSON.parse((profile as any)?.variables || '[]'); } catch { /* unreadable: no personal names */ }
  const names = new Set<string>([collectionVars, global?.variables, personal, ...environments.map((e) => e.variables)].flatMap((list) => (list ?? []).map((v: any) => String(v.key))));
  for (const r of requests) for (const m of `${r.preRequestScript}\n${r.testScript}`.matchAll(/\.set\(\s*['"]([^'"]+)['"]/g)) names.add(m[1].trim());
  return names;
}

router.post('/collections/:id/find-replace/preview', validate(schemas.findReplacePreviewSchema), checkPermission('collection', 'editor'), findReplaceLimit, async (req: AuthRequest, res: Response) => {
  const { target, op } = req.body;
  const folderId: string | null = req.body.folderId ?? null;
  const collectionId = req.params.id;
  const userId = String(req.user!._id);
  const collection = await CollectionRepository.findById(collectionId);
  if (!collection) return res.status(404).json({ message: 'Collection not found' });
  if (!operationFits(target, op)) return res.status(400).json({ code: 'BAD_OPERATION', message: 'This operation does not apply to this target' });
  const folders = await FolderRepository.findByCollection(collectionId);
  if (folderId && !folders.some((f) => f._id === folderId)) return res.status(400).json({ code: 'BAD_FOLDER', message: 'The folder is not in this collection' });
  const chain = folderChain(folders);
  const all = await RequestRepository.findByCollection(collectionId);
  const requests = folderId ? all.filter((r) => chain(r.folderId).some((f) => f._id === folderId)) : all;
  if (requests.length > MAX_SCOPE_REQUESTS) return res.status(413).json({ code: 'TOO_LARGE', message: 'Narrow the search to a folder' });

  const run: PlanContext['run'] = { matches: 0, zeroLength: false };
  let plans: Plan[];
  try {
    if (op.kind === 'text') compileFind(op);
    plans = runGuarded(op, () => {
      const out: Plan[] = [];
      for (const r of requests) {
        if (run.matches > MAX_MATCHES) break; // the rest is not scanned
        out.push(planRequest(r, { target, op, run }));
      }
      return out;
    });
  } catch (e) { return sendFindReplaceError(res, e); }

  const inserted = insertedVariables(op);
  const defined = inserted.length ? await definedVariables(req, String((req as any).resolvedWorkspaceId), userId, collection.variables, requests) : new Set<string>();
  const undefinedVariables = inserted.filter((n) => !defined.has(n));
  const dirty = new Set<string>(req.body.dirtyRequestIds ?? []);
  const totals = { matches: 0, requests: 0, unchanged: 0, scope: requests.length };
  const destructive = noDestructive();
  const items: Record<string, unknown>[] = [];
  const versions = new Map<string, number>();
  plans.forEach((plan, i) => {
    const r = requests[i];
    if (!plan.count && op.kind === 'text') return;
    const warnings: string[] = [];
    if (plan.count) {
      totals.requests++;
      totals.matches += plan.count;
      versions.set(r._id, r.version ?? 0);
      for (const k of Object.keys(destructive) as (keyof typeof destructive)[]) destructive[k] += plan.destructive[k];
      if (dirty.has(r._id)) warnings.push('unsavedTab');
      if (plan.invalidJson) warnings.push('invalidJson');
      if (undefinedVariables.length) warnings.push('undefinedVariable');
      if (r.settings?.schema?.generated) warnings.push('soapEdited');
    } else totals.unchanged++;
    let inheritsFrom;
    if (op.kind === 'setAuth' && op.auth.type === 'inherit') {
      const folder = chain(r.folderId).find((f: any) => f.auth && f.auth.type !== 'inherit') as any;
      inheritsFrom = folder ? { type: folder.auth.type, name: folder.name, kind: 'folder' }
        : collection.auth && collection.auth.type !== 'inherit' ? { type: collection.auth.type, name: collection.name, kind: 'collection' } : null;
    }
    items.push({
      id: r._id, name: r.name, path: chain(r.folderId).map((f) => f.name).reverse().join(' / '), method: r.method, folderId: r.folderId ?? null, version: r.version ?? 0,
      matches: plan.matches,
      ...(plan.count ? {} : { unchangedReason: plan.unchangedReason }),
      ...(warnings.length ? { warnings } : {}),
      ...(inheritsFrom !== undefined ? { inheritsFrom } : {}),
    });
  });
  const truncated = totals.matches > MAX_MATCHES;
  const entry = cacheFindReplace({ userId, collectionId, folderId, target, op, versions, truncated });
  return res.json({
    previewId: entry.id, expiresAt: new Date(entry.expires).toISOString(), totals, destructive, items,
    fork: (await SqlCollectionFork.count({ where: { forkedCollectionId: collectionId } })) > 0,
    truncated,
    ...(run.zeroLength && !totals.matches ? { zeroLengthOnly: true } : {}),
    ...(undefinedVariables.length && totals.requests ? { undefinedVariables } : {}),
  });
});

router.post('/collections/:id/find-replace/apply', validate(schemas.findReplaceApplySchema), checkPermission('collection', 'editor'), async (req: AuthRequest, res: Response) => {
  const collectionId = req.params.id;
  const userId = String(req.user!._id);
  const preview = takeFindReplace(req.body.previewId, collectionId, userId);
  if (!preview) return res.status(409).json({ code: 'PREVIEW_EXPIRED', message: 'This search expired or was already applied. Search again.' });
  const include: Record<string, 'all' | string[]> | undefined = req.body.include;
  const exclude = new Set<string>(req.body.exclude ?? []);
  const ids = (include ? Object.keys(include) : [...preview.versions.keys()]).filter((id) => !exclude.has(id));
  if (ids.some((id) => !preview.versions.has(id))) return res.status(400).json({ code: 'BAD_SELECTION', message: 'A selected request is not part of this search' });
  if (preview.truncated && !include) return res.status(413).json({ code: 'TOO_LARGE', message: 'Narrow the search to a folder' });
  const { target, op, folderId } = preview;
  // No client session: these writes never count as "saved by this session", so a tab holding the older version gets
  // the normal 409 STALE when it saves instead of silently undoing the replace.
  const origin = { userId, session: null };
  const wsId = (req as any).resolvedWorkspaceId;
  const collection = await CollectionRepository.findById(collectionId);
  const updated: any[] = [];
  const fields = new Set<string>();
  const run: PlanContext['run'] = { matches: 0, zeroLength: false };
  try {
    await getSequelize().transaction(async (t) => {
      const byId = new Map((await RequestRepository.findByCollection(collectionId, t)).map((r) => [r._id, r]));
      // Moves do not bump a request's version: check that each one is still inside the chosen folder.
      const chain = folderChain(folderId ? await FolderRepository.findByCollection(collectionId, t) : []);
      const planned = runGuarded(op, () => ids.map((id) => {
        const cur = byId.get(id);
        if (!cur || (cur.version ?? 0) !== preview.versions.get(id) || (folderId && !chain(cur.folderId).some((f) => f._id === folderId))) throw new RequestsChanged();
        const only = include && Array.isArray(include[id]) ? new Set(include[id] as string[]) : null;
        const plan = planRequest(cur, { target, op, run, ...(only ? { select: (m: string) => only.has(m) } : {}) });
        if (run.matches > MAX_MATCHES) throw new FindReplaceError(413, 'TOO_LARGE', 'Narrow the search to a folder');
        if (only && plan.count !== only.size) throw new FindReplaceError(400, 'BAD_SELECTION', 'A selected match is not part of this search');
        return { cur, plan };
      }));
      for (const { cur, plan } of planned) {
        if (!plan.patch) continue;
        for (const m of plan.matches) fields.add(m.field);
        updated.push(await RequestRepository.update(cur._id, plan.patch, { transaction: t, origin, baseVersion: cur.version ?? 0 }));
      }
    });
  } catch (e) {
    if (e instanceof RequestsChanged || e instanceof StaleVersionError) return res.status(409).json({ code: 'REQUESTS_CHANGED', message: 'Some requests changed since you searched. Search again.' });
    return sendFindReplaceError(res, e);
  }
  const changed = { requests: updated.length, matches: run.matches };
  if (updated.length) {
    const tag = { by: await displayName(userId), byUserId: userId, batchId: preview.id, collectionId, collectionName: collection?.name ?? '', ...changed };
    for (const r of updated) if (r) (await roomOf(req)).emit('request:updated', { ...r, _bulkReplace: tag });
    // Names and counts only: never the find / replace text, keys, values or snippet.
    auditChange(req, wsId, 'collection.findReplace', {
      collectionId, folderId: preview.folderId, tab: op.kind === 'text' ? 'findReplace' : 'bulkEdit', target, op: op.kind, ...changed, fields: [...fields],
    });
    syncForksAsync(collectionId);
  }
  return res.json({ changed });
});

// ── Snapshots ("Save to request"): viewers read, editors write ──
const snapshotCollection = async (req: AuthRequest) => (await SnapshotRepository.findById(req.params.id))?.collectionId;
const snapshotEvent = (s: any) => { const { request: _r, response: _b, ...summary } = s; return summary; };

router.get('/workspaces/:workspaceId/snapshots', requireWorkspaceRole('limited'), async (req: AuthRequest, res: Response) => {
  // Only the saved responses of collections the caller can open.
  const visible = await visibleCollections(req.user!, req.params.workspaceId);
  return res.json((await SnapshotRepository.listByWorkspace(req.params.workspaceId)).filter((s: any) => visible.can(s.collectionId)));
});

router.get('/snapshots/:id', checkPermission('collection', 'viewer', snapshotCollection), async (req: AuthRequest, res: Response) => {
  const s = await SnapshotRepository.findById(req.params.id);
  if (!s) return res.status(404).json({ message: 'Saved response not found' });
  return res.json(s);
});

// The same guard as PATCH / DELETE: the collection role (a collection can narrow a workspace editor to viewer).
/** A row this user + client session creates counts as its own version (CONFLICT-SESSION). */
function createdByOrigin(req: AuthRequest) { const o = originOf(req); return { updatedBy: o.userId, updatedBySession: o.session }; }

const requestCollection = async (req: AuthRequest) => (await RequestRepository.findById(req.params.id))?.collectionId;
class SnapshotLimit extends Error {}

router.post('/requests/:id/snapshots', validate(schemas.createSnapshotSchema), checkPermission('collection', 'editor', requestCollection), async (req: AuthRequest, res: Response) => {
  const request = await RequestRepository.findById(req.params.id);
  if (!request) return res.status(404).json({ message: 'Request not found' });
  const wsId = (req as any).resolvedWorkspaceId;
  let s;
  try {
    // Count and insert in one transaction with the request row locked (Postgres / MySQL; SQLite serialises writers),
    // so parallel saves cannot pass the cap.
    s = await getSequelize().transaction(async (t) => {
      await SqlRequest.findByPk(request._id, forUpdate(t));
      if (await SqlRequestSnapshot.count({ where: { requestId: request._id }, transaction: t }) >= MAX_SNAPSHOTS_PER_REQUEST) throw new SnapshotLimit();
      return SnapshotRepository.create({ requestId: request._id, collectionId: request.collectionId, workspaceId: wsId, createdBy: String(req.user!._id) }, req.body, { transaction: t });
    });
  } catch (e) {
    if (!(e instanceof SnapshotLimit)) throw e;
    return res.status(409).json({ code: 'SNAPSHOT_LIMIT', limit: MAX_SNAPSHOTS_PER_REQUEST, message: `${request.name} already has ${MAX_SNAPSHOTS_PER_REQUEST} saved responses, the most a request keeps. Delete one to save another.` });
  }
  auditChange(req, wsId, 'snapshot.create', { snapshotId: s._id, name: s.name, requestId: request._id, requestName: request.name, collectionId: request.collectionId, secretsIncluded: s.secretsIncluded, isSample: s.isSample });
  (await roomOf(req)).emit('snapshot:created', snapshotEvent(s));
  return res.status(201).json(s);
});

router.patch('/snapshots/:id', validate(schemas.updateSnapshotSchema), checkPermission('collection', 'editor', snapshotCollection), async (req: AuthRequest, res: Response) => {
  const s = await SnapshotRepository.update(req.params.id, req.body);
  if (!s) return res.status(404).json({ message: 'Saved response not found' });
  const wsId = (req as any).resolvedWorkspaceId;
  auditChange(req, wsId, 'snapshot.update', { snapshotId: s._id, name: s.name, requestId: s.requestId, collectionId: s.collectionId, fields: Object.keys(req.body) });
  (await roomOf(req)).emit('snapshot:updated', snapshotEvent(s));
  return res.json(s);
});

router.delete('/snapshots/:id', checkPermission('collection', 'editor', snapshotCollection), async (req: AuthRequest, res: Response) => {
  const s = await SnapshotRepository.findById(req.params.id);
  if (!s) return res.status(404).json({ message: 'Saved response not found' });
  await SnapshotRepository.delete(s._id);
  const wsId = (req as any).resolvedWorkspaceId;
  auditChange(req, wsId, 'snapshot.delete', { snapshotId: s._id, name: s.name, requestId: s.requestId, collectionId: s.collectionId });
  (await roomOf(req)).emit('snapshot:deleted', { id: s._id, requestId: s.requestId, collectionId: s.collectionId });
  return res.json({ message: 'Saved response deleted' });
});

router.put('/requests/:id', validate(schemas.updateRequestSchema), checkPermission('request', 'editor'), async (req: AuthRequest, res: Response) => {
  const { name, method, url, params, headers, auth, body, settings, preRequestScript, testScript, description, folderId, order, collectionId, baseVersion } = req.body;
  const patch: any = {};
  for (const [k, v] of Object.entries({ name, method, url, params, headers, auth, body, settings, preRequestScript, testScript, description, folderId, order })) { if (v !== undefined) patch[k] = v; }

  const current = await RequestRepository.findById(req.params.id);
  if (!current) return res.status(404).json({ message: 'Request not found' });
  if (descriptionTooLong(description, current.description)) return res.status(400).json({ code: 'DESCRIPTION_TOO_LONG', message: schemas.DESCRIPTION_TOO_LONG });
  const destCollectionId: string = collectionId ?? current.collectionId;
  const collectionChanged = destCollectionId !== current.collectionId;
  const folderChanged = folderId !== undefined && (folderId ?? null) !== (current.folderId ?? null);
  if (collectionChanged || folderChanged) {
    if (collectionChanged && !(await authorizeMoveTarget(req, res, destCollectionId))) return;
    if (folderId) {
      const folder = await FolderRepository.findById(folderId);
      if (!folder || folder.collectionId !== destCollectionId) return res.status(400).json({ message: 'Folder must be in the target collection' });
    }
    // Moving to another collection without naming a folder lands at its root.
    const destFolderId = folderId !== undefined ? (folderId ?? null) : (collectionChanged ? null : current.folderId ?? null);
    if (collectionChanged) { patch.collectionId = destCollectionId; patch.folderId = destFolderId; }
    if (order === undefined) patch.order = await RequestRepository.countInCollection(destCollectionId, destFolderId);
  }

  if (patch.body) {
    const fileError = await FileRepository.checkBody(String((req as any).resolvedWorkspaceId), patch.body);
    if (fileError) return res.status(400).json({ message: fileError });
  }

  const locationOnly = Object.keys(patch).every(k => k === 'collectionId' || k === 'folderId' || k === 'order');
  let request;
  try {
    request = await RequestRepository.update(req.params.id, patch, { silent: locationOnly, origin: originOf(req), baseVersion });
  } catch (e) {
    if (!(e instanceof StaleVersionError)) throw e;
    // Another user or another client session saved a newer version: the client shows the conflict dialog from `current`.
    const updater = e.current.updatedBy ? await UserRepository.findById(e.current.updatedBy) : null;
    return res.status(409).json({ code: 'STALE', message: 'A newer version of this request was saved elsewhere.', current: { ...e.current, updatedByName: updater?.name } });
  }
  if (!request) return res.status(404).json({ message: 'Request not found' });
  {
    const wsId = (req as any).resolvedWorkspaceId;
    const base = { requestId: request._id, requestName: request.name, collectionId: request.collectionId };
    const renamed = patch.name !== undefined && patch.name !== current.name;
    if (renamed) auditChange(req, wsId, 'request.rename', { ...base, from: current.name, to: request.name });
    if (collectionChanged || folderChanged) {
      // R6-ACTIVITY-WORDING: where it went (the folder, else the collection), so the feed can say "moved request “X” to “Y”".
      const dest = request.folderId ? await FolderRepository.findById(request.folderId).catch(() => null) : await CollectionRepository.findById(request.collectionId).catch(() => null);
      auditChange(req, wsId, 'request.move', { ...base, fromCollectionId: current.collectionId, folderId: request.folderId ?? null, ...(dest?.name ? { toName: dest.name } : {}) });
    }
    // Only the fields whose value actually differs from the stored row (names only, never values).
    const sameValue = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
    const fields = Object.keys(patch).filter(k => !['order', 'collectionId', 'folderId', 'updatedBy'].includes(k) && !(k === 'name' && renamed) && !sameValue(patch[k], (current as any)[k]));
    if (fields.length) auditChange(req, wsId, 'request.update', { ...base, fields });
  }
  // updatedByName: a conflicted tab's banner names who saved (CONFLICT-UX).
  if (collectionChanged) {
    // Moved to another collection: its people get the update; people who could open only the old one see it go.
    const wsId = String((req as any).resolvedWorkspaceId);
    const dest = await accessRow(destCollectionId);
    (await collectionRoom(wsId, dest)).emit('request:updated', { ...request, updatedByName: req.user!.name });
    (await movedAwayRoom(wsId, (req as any).accessCollection, dest)).emit('request:deleted', request._id);
  } else (await roomOf(req)).emit('request:updated', { ...request, updatedByName: req.user!.name });
  if (collectionChanged) syncForksAsync(current.collectionId);
  syncForksAsync(request.collectionId);
  return res.json(request);
});

router.delete('/requests/:id', checkPermission('request', 'editor'), async (req: AuthRequest, res: Response) => {
  const request = await RequestRepository.findById(req.params.id);
  await TrashRepository.deleteForGood('request', req.params.id);
  workspaceIdCache.delete(`request:${req.params.id}`);
  auditChange(req, (req as any).resolvedWorkspaceId, 'request.delete', { requestId: req.params.id, requestName: request?.name, collectionId: request?.collectionId });
  (await roomOf(req)).emit('request:deleted', req.params.id);
  if (request) syncForksAsync(request.collectionId);
  return res.json({ message: 'Request deleted' });
});

router.post('/requests/:id/comments', validate(schemas.addCommentSchema), checkPermission('request', 'viewer'), async (req: AuthRequest, res: Response) => {
  const { text } = req.body;
  if (!text) return res.status(400).json({ message: 'Text is required' });
  const request = await RequestRepository.findById(req.params.id);
  if (!request) return res.status(404).json({ message: 'Request not found' });
  const commentId = uuidv4();
  const comments = [...request.comments, { id: commentId, userId: String(req.user!._id), text, createdAt: new Date() }];
  // silent: a comment is not an edit of the request. Bumping updatedAt made the
  // author's own open tab look stale, so their next Save raised a false
  // "newer version on the server" conflict.
  const updated = await RequestRepository.update(req.params.id, { comments }, { silent: true });
  const body = await withCommentAuthors(updated);
  (await roomOf(req)).emit('request:comments', { requestId: req.params.id, comments: body?.comments });
  return res.json(body);
});

router.delete('/requests/:id/comments/:commentId', checkPermission('request', 'viewer'), async (req: AuthRequest, res: Response) => {
  const request = await RequestRepository.findById(req.params.id);
  if (!request) return res.status(404).json({ message: 'Request not found' });
  const comment = request.comments.find((c: any) => String(c.id ?? c._id) === req.params.commentId);
  if (!comment) return res.status(404).json({ message: 'Comment not found' });
  const isAuthor = String(comment.userId) === String(req.user!._id);
  // Can edit on the collection (collection-access-spec), not the workspace role.
  const isEditor = !!req.user!.isSuperAdmin || atLeast((req as any).collectionRole, 'editor');
  if (!isAuthor && !isEditor) return res.status(403).json({ message: 'You can only delete your own comments' });
  const comments = request.comments.filter((c: any) => String(c.id ?? c._id) !== req.params.commentId);
  const updated = await RequestRepository.update(req.params.id, { comments }, { silent: true });
  const body = await withCommentAuthors(updated);
  (await roomOf(req)).emit('request:comments', { requestId: req.params.id, comments: body?.comments });
  return res.json(body);
});

// ── Collection access: the Share dialog's People tab (docs/plans/collection-access-spec.md) ──
// Workspace owners change it; workspace members with Can edit read it.

/** What the People tab shows: "Who can open it", the owners (always), the list, and (for owners) the add-box members. */
async function accessView(req: AuthRequest, collectionId: string) {
  const c = await accessRow(collectionId);
  if (!c) return null;
  const ws = await WorkspaceRepository.findById(c.workspaceId);
  const members = ws?.members ?? [];
  const { SqlUser, SqlSharedLink } = await import('../db/sql-models');
  const ids = [...new Set(members.map((m) => String(m.userId)))];
  const users = ids.length ? await SqlUser.findAll({ where: { id: ids }, attributes: ['id', 'name', 'email'], raw: true }) as any[] : [];
  const byId = new Map(users.map((u) => [String(u.id), u]));
  const roleOf = new Map(members.map((m) => [String(m.userId), m.role]));
  // A limited member has no Members tab (collection-access-spec): they see names here, never emails or pending invites.
  const limited = !req.user!.isSuperAdmin && roleOf.get(String(req.user!._id)) === 'limited';
  const person = (userId: string) => (limited
    ? { userId, name: byId.get(userId)?.name || 'Unknown user', email: '' }
    : { userId, name: byId.get(userId)?.name || byId.get(userId)?.email || 'Unknown user', email: byId.get(userId)?.email ?? '' });
  const canManage = !!req.user!.isSuperAdmin || roleOf.get(String(req.user!._id)) === 'owner';
  const people = peopleOf(c).filter((e) => (e.userId ? roleOf.has(e.userId) && roleOf.get(e.userId) !== 'owner' : !limited)).map((e) => (e.userId
    ? { ...person(e.userId), workspaceRole: roleOf.get(e.userId), role: e.role }
    : { email: e.email!, role: e.role, invited: true }));
  const now = new Date();
  const links = await SqlSharedLink.findAll({ where: { collectionId }, attributes: ['expiresAt'], raw: true }) as any[];
  return {
    collectionId, name: c.name, workspaceId: c.workspaceId, workspaceName: ws?.name ?? '',
    access: 'everyone',
    canManage,
    owners: members.filter((m) => m.role === 'owner').map((m) => person(String(m.userId))),
    people,
    activeLinks: links.filter((l) => !l.expiresAt || new Date(l.expiresAt) >= now).length,
    // The add box suggests members who are not owners; only the people who can add see them.
    ...(canManage ? { members: members.filter((m) => m.role !== 'owner').map((m) => ({ ...person(String(m.userId)), workspaceRole: m.role })) } : {}),
  };
}

router.get('/collections/:id/access', checkPermission('collection', 'editor'), async (req: AuthRequest, res: Response) => {
  return res.json(await accessView(req, req.params.id));
});

const requireCollectionOwner = async (req: AuthRequest, res: Response, next: NextFunction) => {
  if (req.user!.isSuperAdmin) return next();
  const role = await getUserWorkspaceRole(String(req.user!._id), String((req as any).resolvedWorkspaceId));
  if (role !== 'owner') return res.status(403).json({ message: 'Only workspace owners can change who has access.' });
  return next();
};

/**
 * Saves the new access of a collection, then tells each member whose access changed (removed / view / edit / shared),
 * refreshes the collection for the people who can still open it, and writes `collection.access_change` to the log.
 */
async function saveAccess(req: AuthRequest, before: AccessCollection, patch: { roles?: AccessEntry[] }, details: Record<string, unknown>) {
  const id = String(before._id ?? before.id);
  const wsId = before.workspaceId;
  const { SqlCollection } = await import('../db/sql-models');
  const envsAfter = await trackLimitedEnvironments(String(wsId));
  await SqlCollection.update({ ...(patch.roles ? { roles: JSON.stringify(patch.roles) } : {}) }, { where: { id } });
  const after = (await accessRow(id))!;
  const [was, now] = await Promise.all([memberAccess(wsId, before), memberAccess(wsId, after)]);
  const by = req.user!.name || req.user!.email || 'A workspace owner';
  for (const [userId, b] of was) {
    const a = now.get(userId);
    if (!a || a.role === b.role) continue;
    emitToUser(userId, 'collection:access_changed', { workspaceId: wsId, collectionId: id, name: after.name, role: a.role, before: b.role, by });
  }
  const full = await CollectionRepository.findById(id);
  if (full) await emitCollection(wsId, full, 'collection:updated');
  // A limited member given or refused this collection gains or loses the environments attached to it.
  await envsAfter({ reason: 'access', collectionId: id });
  logAudit(String(req.user!._id), 'collection.access_change', {
    targetType: 'Workspace', targetId: String(wsId),
    details: { collectionId: id, name: after.name, ...details },
  }).catch(() => {});  // A fork owned by someone who can no longer open this collection stops syncing from it (like leaving the workspace).
  await (await import('./forks')).detachForksWithoutSourceAccess(String(wsId)).catch(() => {});
}

router.put('/collections/:id/access', validate(schemas.updateCollectionAccessSchema), checkPermission('collection', 'viewer'), requireCollectionOwner, async (req: AuthRequest, res: Response) => {
  // Owner decision 2026-12-14: a collection cannot be hidden; a grant only raises a person's access.
  if (req.body.access !== 'everyone') return res.status(400).json({ message: 'A collection cannot be limited to a list any more. Everyone in the workspace can open it; give people more access instead.' });
  return res.json(await accessView(req, req.params.id));
});

router.put('/collections/:id/access/people', validate(schemas.updateCollectionPersonSchema), checkPermission('collection', 'viewer'), requireCollectionOwner, async (req: AuthRequest, res: Response) => {
  const before = (req as any).accessCollection as AccessCollection;
  const role = req.body.role as 'viewer' | 'editor' | null;
  const ws = await WorkspaceRepository.findById(before.workspaceId);
  if (!ws) return res.status(404).json({ message: 'Workspace not found' });
  let userId: string | undefined = req.body.userId;
  const email: string | undefined = req.body.email;
  // A full email of a member is that member.
  if (!userId && email) {
    const found = await UserRepository.findByEmail(email);
    if (found && ws.members.some((m) => String(m.userId) === String(found._id))) userId = String(found._id);
  }
  const list = peopleOf(before);
  if (userId) {
    const member = ws.members.find((m) => String(m.userId) === userId);
    if (!member) return res.status(404).json({ message: 'Not a member of this workspace' });
    if (member.role === 'owner') return res.status(400).json({ code: 'OWNER', message: 'A workspace owner always has access.' });
    // A grant only raises (owner decision 2026-12-14): an editor already edits, a viewer already views.
    if (role !== null && (member.role === 'editor' || (member.role === 'viewer' && role === 'viewer'))) {
      return res.status(400).json({ code: 'NO_RAISE', message: member.role === 'editor' ? 'Editors can already edit every collection.' : 'Viewers can already view every collection. Give them Can edit to raise their access.' });
    }
    const at = list.findIndex((e) => e.userId === userId);
    const from = at >= 0 ? list[at].role : null;
    if (role === null) { if (at >= 0) list.splice(at, 1); } else if (at >= 0) list[at] = { userId, role }; else list.push({ userId, role });
    await saveAccess(req, before, { roles: list }, { targetUserId: userId, from, to: role });
    return res.json(await accessView(req, req.params.id));
  }
  // Invite by email: they join the workspace as a limited member (an invite already pending keeps its role).
  const e = email!;
  const at = list.findIndex((x) => x.email === e);
  if (role === null) {
    if (at >= 0) list.splice(at, 1);
    await saveAccess(req, before, { roles: list }, { email: e, from: at >= 0 ? 'invited' : null, to: null });
    // A limited invite that no collection lists any more is cancelled.
    const pending = (await WorkspaceRepository.listInvites(ws.id)).find((i) => i.email === e);
    const stillListed = (await CollectionRepository.findByWorkspace(ws.id)).some((c) => peopleOf(c).some((x) => x.email === e));
    if (pending?.role === 'limited' && !stillListed) {
      await WorkspaceRepository.deleteInvite(ws.id, e);
      const invitee = await UserRepository.findByEmail(e);
      if (invitee && await WorkspaceRepository.maySignalInvite(invitee, String(req.user!._id))) emitToUser(String(invitee._id), 'invites:changed', { workspaceId: ws.id });
      emitToWorkspace(ws.id, 'workspace:members_changed', { workspaceId: ws.id });
    }
    return res.json(await accessView(req, req.params.id));
  }
  if (at >= 0) list[at] = { email: e, role }; else list.push({ email: e, role });
  const pending = (await WorkspaceRepository.listInvites(ws.id)).find((i) => i.email === e);
  if (!pending) {
    await WorkspaceRepository.upsertInvite(ws.id, e, 'limited', String(req.user!._id));
    logAudit(String(req.user!._id), 'workspace.member.invite', { targetType: 'Workspace', targetId: ws.id, ip: req.ip, details: { email: e, role: 'limited', collectionId: before._id } }).catch(() => {});
  }
  await saveAccess(req, before, { roles: list }, { email: e, to: role });
  // Signed in now: they see the invite at once (as for workspace invites).
  const existing = await UserRepository.findByEmail(e);
  if (existing && await WorkspaceRepository.maySignalInvite(existing, String(req.user!._id))) emitToUser(String(existing._id), 'invites:changed', { workspaceId: ws.id });
  emitToWorkspace(ws.id, 'workspace:members_changed', { workspaceId: ws.id });
  // A mail only for a new share: changing the access of someone already listed sends none.
  const mailed = at < 0 ? await sendInviteMail({ workspaceId: ws.id, email: e, by: String(req.user!._id), ip: req.ip, collectionId: req.params.id }) : null;
  return res.json({ ...(await accessView(req, req.params.id)), ...(mailed ? mailReply(mailed) : { emailSent: false }) });
});

export default router;
