import { validate } from '../middleware/validate';
import * as schemas from '../schemas/collections.schemas';
import { Router, Response, NextFunction } from 'express';
import { authenticate, AuthRequest } from '../middleware/auth';
import { requireWorkspaceRole, getUserWorkspaceRole } from '../middleware/rbac';
import { ApiSchemaRepository } from '../repositories/ApiSchemaRepository';
import { SnapshotRepository, MAX_SNAPSHOTS_PER_REQUEST } from '../repositories/SnapshotRepository';
import { planFor, upgradedSchema, findOperation } from '../utils/wsdlSchemas';
import type { PlannedRequest, QName, ValidationSet } from '../utils/wsdlImport';
import { CollectionRepository } from '../repositories/CollectionRepository';
import { FolderRepository } from '../repositories/FolderRepository';
import { RequestRepository } from '../repositories/RequestRepository';
import { UserRepository } from '../repositories/UserRepository';
import { logAudit } from '../repositories/AuditLogRepository';
export type UserRole = 'viewer' | 'editor' | 'owner';
import { emitToWorkspace } from '../socketUtils';
import { workspaceIdCache } from '../utils/cache';
import { CascadeRepository } from '../repositories/CascadeRepository';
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
  
  workspaceIdCache.set(cacheKey, workspaceId);
  return workspaceId;
}

function checkPermission(kind: ItemKind, minRole: UserRole, getId?: (req: AuthRequest) => Promise<string | undefined>) {
  return async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const id = (getId ? await getId(req) : undefined) ?? (getId ? '' : req.params.id || req.params.collectionId);
      const workspaceId = id ? await resolveWorkspaceId(kind, id) : null;
      if (!workspaceId) return res.status(404).json({ message: 'Item not found' });
      req.params.workspaceId = workspaceId;
      (req as any).resolvedWorkspaceId = workspaceId;
      if (req.user?.isSuperAdmin) return next();

      const wsRole = await getUserWorkspaceRole(String(req.user!._id), workspaceId);
      if (!wsRole) return res.status(403).json({ message: 'Access denied: not a workspace member' });

      let effectiveRole: UserRole = wsRole as UserRole;
      if (kind === 'collection') {
        const collectionId = id;
        const collection = await CollectionRepository.findById(collectionId);
        if (collection && Array.isArray(collection.roles) && collection.roles.length > 0) {
          const colEntry = collection.roles.find((r: any) => String(r.userId) === String(req.user!._id));
          if (colEntry && ROLE_RANK[colEntry.role as UserRole] < ROLE_RANK[effectiveRole]) {
            effectiveRole = colEntry.role as UserRole;
          }
        }
      }

      if (ROLE_RANK[effectiveRole] < ROLE_RANK[minRole]) {
        return res.status(403).json({ message: `Requires ${minRole} role (your role: ${effectiveRole})` });
      }
      return next();
    } catch (e) {
      next(e);
    }
  };
}

/** The caller's role on a request (its workspace role, lowered by a collection role), or null when they cannot read it. */
async function readableRole(req: AuthRequest, kind: 'request', id: string): Promise<UserRole | null> {
  const workspaceId = await resolveWorkspaceId(kind, id);
  if (!workspaceId) return null;
  if (req.user?.isSuperAdmin) return 'owner';
  let role = await getUserWorkspaceRole(String(req.user!._id), workspaceId) as UserRole | null;
  if (!role) return null;
  const r = await RequestRepository.findById(id);
  const collection = r ? await CollectionRepository.findById(r.collectionId) : null;
  const entry = Array.isArray(collection?.roles) ? collection!.roles.find((x: any) => String(x.userId) === String(req.user!._id)) : undefined;
  if (entry && ROLE_RANK[entry.role as UserRole] < ROLE_RANK[role]) role = entry.role as UserRole;
  return role;
}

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
  const wsRole = await getUserWorkspaceRole(String(req.user!._id), targetWs);
  let effectiveRole = (wsRole || 'viewer') as UserRole;
  const target = await CollectionRepository.findById(targetCollectionId);
  const entry = Array.isArray(target?.roles) ? target!.roles.find((r: any) => String(r.userId) === String(req.user!._id)) : undefined;
  if (entry && ROLE_RANK[entry.role as UserRole] < ROLE_RANK[effectiveRole]) effectiveRole = entry.role as UserRole;
  if (!wsRole || ROLE_RANK[effectiveRole] < ROLE_RANK.editor) {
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

router.get('/workspaces/:workspaceId/tree', requireWorkspaceRole('viewer'), async (req: AuthRequest, res: Response) => {
  const full = req.query.full === '1' || req.query.full === 'true';
  const found = await CollectionRepository.findByWorkspace(req.params.workspaceId, full ? undefined : { limit: 200 });
  const ids = found.map(c => c._id);
  // hasSchemas: the tree offers "New SOAP request…" without loading each collection's WSDL list first.
  const withSchemas = await ApiSchemaRepository.collectionsWithSchemas(ids);
  const collections = found.map(c => (withSchemas.has(String(c._id)) ? { ...c, hasSchemas: true } : c));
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

router.get('/workspaces/:workspaceId/collections', requireWorkspaceRole('viewer'), async (req: AuthRequest, res: Response) => {
  const collections = await CollectionRepository.findByWorkspace(req.params.workspaceId);
  return res.json(collections);
});

router.post('/workspaces/:workspaceId/collections', validate(schemas.createCollectionSchema), requireWorkspaceRole('editor'), async (req: AuthRequest, res: Response) => {
  const { name, description, variables, preRequestScript, testScript } = req.body;
  if (!name) return res.status(400).json({ message: 'name required' });
  const order = await CollectionRepository.countByWorkspace(req.params.workspaceId);
  const collection = await CollectionRepository.create({ workspaceId: req.params.workspaceId, name, description, variables, preRequestScript, testScript, order, createdBy: String(req.user!._id) });
  logAudit(String(req.user!._id), 'collection.create', { targetType: 'Workspace', targetId: String(req.params.workspaceId), details: { collectionId: collection._id, name: collection.name } });
  emitToWorkspace(req.params.workspaceId, 'collection:created', collection);
  return res.status(201).json(collection);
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

  if (type === 'collection') {
    const collections = await SqlCollection.findAll({ where: { id: itemIds }, attributes: ['id', 'workspaceId'], raw: true });
    collections.forEach((c: any) => workspaceIds.add(c.workspaceId));
  } else {
    const records = await (Model as any).findAll({ where: { id: itemIds }, attributes: ['id', 'collectionId'], raw: true });
    const colIds = [...new Set(records.map((r: any) => r.collectionId))];
    if (colIds.length > 0) {
      const collections = await SqlCollection.findAll({ where: { id: colIds }, attributes: ['id', 'workspaceId'], raw: true });
      collections.forEach((c: any) => workspaceIds.add(c.workspaceId));
    }
  }

  if (workspaceIds.size === 0 && items.length > 0) {
    return res.status(400).json({ message: 'Could not resolve workspace for item' });
  }

  if (!req.user!.isSuperAdmin) {
    // Usually only 1 workspace is involved, but if multiple, this is a small loop over unique workspaces.
    for (const workspaceId of workspaceIds) {
      const role = await getUserWorkspaceRole(String(req.user!._id), workspaceId);
      if (!role || role === 'viewer') return res.status(403).json({ message: 'Editor role required in this workspace' });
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

router.put('/collections/:id', validate(schemas.updateCollectionSchema), checkPermission('collection', 'editor'), async (req: AuthRequest, res: Response) => {
  const { name, description, variables, auth, preRequestScript, testScript, order } = req.body;
  const patch: any = {};
  for (const [k, v] of Object.entries({ name, description, variables, auth, preRequestScript, testScript, order })) { if (v !== undefined) patch[k] = v; }
  const before = patch.name !== undefined ? await CollectionRepository.findById(req.params.id) : null;
  const collection = await CollectionRepository.update(req.params.id, patch);
  const wsId = (req as any).resolvedWorkspaceId;
  if (before && collection && before.name !== collection.name) auditChange(req, wsId, 'collection.rename', { collectionId: req.params.id, name: collection.name, from: before.name, to: collection.name });
  const fields = Object.keys(patch).filter(k => k !== 'order' && !(k === 'name' && before && collection && before.name !== collection.name));
  if (fields.length) auditChange(req, wsId, 'collection.update', { collectionId: req.params.id, name: collection?.name, fields });
  emitToWorkspace((req as any).resolvedWorkspaceId, 'collection:updated', collection);
  syncForksAsync(req.params.id);
  return res.json(collection);
});

router.delete('/collections/:id', checkPermission('collection', 'editor'), async (req: AuthRequest, res: Response) => {
  // Folders, requests, share links and fork bookkeeping go with it.
  const detachedForks = await CascadeRepository.deleteCollectionTree(req.params.id);
  workspaceIdCache.delete(`collection:${req.params.id}`);
  // Its forks are kept as regular collections (FORK-DETACH); tell their owners.
  if (detachedForks.length) await (await import('./forks')).announceForksDetached(detachedForks, 'source-deleted');
  logAudit(String(req.user!._id), 'collection.delete', { targetType: 'Workspace', targetId: String((req as any).resolvedWorkspaceId), details: { collectionId: req.params.id } });
  emitToWorkspace((req as any).resolvedWorkspaceId, 'collection:deleted', req.params.id);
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
  emitToWorkspace((req as any).resolvedWorkspaceId, 'folder:created', folder);
  syncForksAsync(req.params.collectionId);
  return res.status(201).json(folder);
});

router.put('/folders/:id', validate(schemas.updateFolderSchema), checkPermission('folder', 'editor'), async (req: AuthRequest, res: Response) => {
  const { name, description, parentFolderId, auth, preRequestScript, testScript, order, collectionId } = req.body;
  const patch: any = {};
  for (const [k, v] of Object.entries({ name, description, parentFolderId, auth, preRequestScript, testScript, order })) { if (v !== undefined) patch[k] = v; }

  const current = await FolderRepository.findById(req.params.id);
  if (!current) return res.status(404).json({ message: 'Folder not found' });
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

  const folder = await FolderRepository.update(req.params.id, patch);
  if (!folder) return res.status(404).json({ message: 'Folder not found' });
  {
    const wsId = (req as any).resolvedWorkspaceId;
    const base = { folderId: folder._id, name: folder.name, collectionId: folder.collectionId };
    if (patch.name !== undefined && patch.name !== current.name) auditChange(req, wsId, 'folder.rename', { ...base, from: current.name, to: folder.name });
    if (collectionChanged || parentChanged) auditChange(req, wsId, 'folder.move', { ...base, fromCollectionId: current.collectionId, parentFolderId: folder.parentFolderId ?? null });
    const fields = Object.keys(patch).filter(k => !['order', 'name', 'collectionId', 'parentFolderId'].includes(k));
    if (fields.length) auditChange(req, wsId, 'folder.update', { ...base, fields });
  }
  emitToWorkspace((req as any).resolvedWorkspaceId, 'folder:updated', folder);
  if (collectionChanged) {
    for (const fid of subtreeFolderIds) {
      if (fid !== folder._id) {
        const child = await FolderRepository.update(fid, { collectionId: destCollectionId });
        if (child) emitToWorkspace((req as any).resolvedWorkspaceId, 'folder:updated', child);
      }
      for (const r of await RequestRepository.findByFolder(fid)) {
        const moved = await RequestRepository.update(r._id, { collectionId: destCollectionId }, { silent: true });
        if (moved) emitToWorkspace((req as any).resolvedWorkspaceId, 'request:updated', moved);
      }
    }
    syncForksAsync(current.collectionId);
  }
  syncForksAsync(folder.collectionId);
  return res.json(folder);
});

router.delete('/folders/:id', checkPermission('folder', 'editor'), async (req: AuthRequest, res: Response) => {
  const folder = await FolderRepository.findById(req.params.id);
  // The whole subtree: nested folders and the requests inside any of them.
  // Deleting one level used to orphan everything below it.
  const removed = await CascadeRepository.deleteFolderTree(req.params.id);
  for (const id of removed) workspaceIdCache.delete(`folder:${id}`);
  logAudit(String(req.user!._id), 'folder.delete', { targetType: 'Workspace', targetId: String((req as any).resolvedWorkspaceId), details: { folderId: req.params.id, name: folder?.name } });
  emitToWorkspace((req as any).resolvedWorkspaceId, 'folder:deleted', req.params.id);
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
  const request = await RequestRepository.create({ name: name || 'New Request', method, url, params, headers, auth, body, settings, preRequestScript, testScript, description, folderId: folderId ?? null, collectionId: req.params.collectionId, order: order ?? defaultOrder, createdBy: String(req.user!._id) });
  if (snapshotSource) {
    const wsId = String((req as any).resolvedWorkspaceId);
    // Like a fork: a viewer of the source gets the secrets masked.
    const copies = await SnapshotRepository.copyToRequest(copySnapshotsFrom, { requestId: request._id, collectionId: req.params.collectionId, workspaceId: wsId }, { mask: snapshotSource === 'viewer' });
    for (const s of copies) emitToWorkspace(wsId, 'snapshot:created', s);
  }
  // targetId is the workspace, not the request: GET /workspaces/:id/activity
  // filters audit rows by targetId, so logging the request id here meant the
  // workspace Activity tab could never show this (or anything else). The
  // request's own id and name stay in `details`.
  logAudit(String(req.user!._id), 'request.create', {
    targetType: 'Workspace',
    targetId: String((req as any).resolvedWorkspaceId),
    details: { requestId: request._id, requestName: request.name, collectionId: req.params.collectionId },
  }).catch(() => {});
  emitToWorkspace((req as any).resolvedWorkspaceId, 'request:created', request);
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
  return res.json({ id: schema.id, name: schema.name, services });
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
      settings: { schema: { id: schema.id, operation: op.key } } as any,
      createdBy: String(req.user!._id), params: [], auth: { type: 'none' } as any, preRequestScript: '', testScript: '',
      order: await RequestRepository.countInCollection(collectionId, folderId), comments: [], description: '',
    });
    created.push(request);
  }
  for (const f of newFolders) {
    auditChange(req, wsId, 'folder.create', { folderId: f._id, name: f.name, collectionId });
    emitToWorkspace(wsId, 'folder:created', f);
  }
  for (const r of created) {
    auditChange(req, wsId, 'request.create', { requestId: r._id, requestName: r.name, collectionId, source: 'wsdl', operation: r.settings?.schema?.operation });
    emitToWorkspace(wsId, 'request:created', r);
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

// ── Snapshots ("Save to request"): viewers read, editors write ──
const snapshotCollection = async (req: AuthRequest) => (await SnapshotRepository.findById(req.params.id))?.collectionId;
const snapshotEvent = (s: any) => { const { request: _r, response: _b, ...summary } = s; return summary; };

router.get('/workspaces/:workspaceId/snapshots', requireWorkspaceRole('viewer'), async (req: AuthRequest, res: Response) => {
  return res.json(await SnapshotRepository.listByWorkspace(req.params.workspaceId));
});

router.get('/snapshots/:id', checkPermission('collection', 'viewer', snapshotCollection), async (req: AuthRequest, res: Response) => {
  const s = await SnapshotRepository.findById(req.params.id);
  if (!s) return res.status(404).json({ message: 'Snapshot not found' });
  return res.json(s);
});

router.post('/requests/:id/snapshots', validate(schemas.createSnapshotSchema), checkPermission('request', 'editor'), async (req: AuthRequest, res: Response) => {
  const request = await RequestRepository.findById(req.params.id);
  if (!request) return res.status(404).json({ message: 'Request not found' });
  if (await SnapshotRepository.countByRequest(request._id) >= MAX_SNAPSHOTS_PER_REQUEST) {
    return res.status(409).json({ code: 'SNAPSHOT_LIMIT', limit: MAX_SNAPSHOTS_PER_REQUEST, message: `${request.name} already has ${MAX_SNAPSHOTS_PER_REQUEST} snapshots, the most a request keeps. Delete one to save another.` });
  }
  const wsId = (req as any).resolvedWorkspaceId;
  const s = await SnapshotRepository.create({ requestId: request._id, collectionId: request.collectionId, workspaceId: wsId, createdBy: String(req.user!._id) }, req.body);
  auditChange(req, wsId, 'snapshot.create', { snapshotId: s._id, name: s.name, requestId: request._id, requestName: request.name, collectionId: request.collectionId, secretsIncluded: s.secretsIncluded, isSample: s.isSample });
  emitToWorkspace(wsId, 'snapshot:created', snapshotEvent(s));
  return res.status(201).json(s);
});

router.patch('/snapshots/:id', validate(schemas.updateSnapshotSchema), checkPermission('collection', 'editor', snapshotCollection), async (req: AuthRequest, res: Response) => {
  const s = await SnapshotRepository.update(req.params.id, req.body);
  if (!s) return res.status(404).json({ message: 'Snapshot not found' });
  const wsId = (req as any).resolvedWorkspaceId;
  auditChange(req, wsId, 'snapshot.update', { snapshotId: s._id, name: s.name, requestId: s.requestId, collectionId: s.collectionId, fields: Object.keys(req.body) });
  emitToWorkspace(wsId, 'snapshot:updated', snapshotEvent(s));
  return res.json(s);
});

router.delete('/snapshots/:id', checkPermission('collection', 'editor', snapshotCollection), async (req: AuthRequest, res: Response) => {
  const s = await SnapshotRepository.findById(req.params.id);
  if (!s) return res.status(404).json({ message: 'Snapshot not found' });
  await SnapshotRepository.delete(s._id);
  const wsId = (req as any).resolvedWorkspaceId;
  auditChange(req, wsId, 'snapshot.delete', { snapshotId: s._id, name: s.name, requestId: s.requestId, collectionId: s.collectionId });
  emitToWorkspace(wsId, 'snapshot:deleted', { id: s._id, requestId: s.requestId, collectionId: s.collectionId });
  return res.json({ message: 'Snapshot deleted' });
});

router.put('/requests/:id', validate(schemas.updateRequestSchema), checkPermission('request', 'editor'), async (req: AuthRequest, res: Response) => {
  const { name, method, url, params, headers, auth, body, settings, preRequestScript, testScript, description, folderId, order, collectionId } = req.body;
  const patch: any = {};
  for (const [k, v] of Object.entries({ name, method, url, params, headers, auth, body, settings, preRequestScript, testScript, description, folderId, order })) { if (v !== undefined) patch[k] = v; }

  const current = await RequestRepository.findById(req.params.id);
  if (!current) return res.status(404).json({ message: 'Request not found' });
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

  const locationOnly = Object.keys(patch).every(k => k === 'collectionId' || k === 'folderId' || k === 'order');
  if (!locationOnly) patch.updatedBy = String(req.user!._id);
  const request = await RequestRepository.update(req.params.id, patch, { silent: locationOnly });
  if (!request) return res.status(404).json({ message: 'Request not found' });
  {
    const wsId = (req as any).resolvedWorkspaceId;
    const base = { requestId: request._id, requestName: request.name, collectionId: request.collectionId };
    const renamed = patch.name !== undefined && patch.name !== current.name;
    if (renamed) auditChange(req, wsId, 'request.rename', { ...base, from: current.name, to: request.name });
    if (collectionChanged || folderChanged) auditChange(req, wsId, 'request.move', { ...base, fromCollectionId: current.collectionId, folderId: request.folderId ?? null });
    // Only the fields whose value actually differs from the stored row (names only, never values).
    const sameValue = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
    const fields = Object.keys(patch).filter(k => !['order', 'collectionId', 'folderId', 'updatedBy'].includes(k) && !(k === 'name' && renamed) && !sameValue(patch[k], (current as any)[k]));
    if (fields.length) auditChange(req, wsId, 'request.update', { ...base, fields });
  }
  emitToWorkspace((req as any).resolvedWorkspaceId, 'request:updated', request);
  if (collectionChanged) syncForksAsync(current.collectionId);
  syncForksAsync(request.collectionId);
  return res.json(request);
});

router.delete('/requests/:id', checkPermission('request', 'editor'), async (req: AuthRequest, res: Response) => {
  const request = await RequestRepository.findById(req.params.id);
  await RequestRepository.delete(req.params.id);
  workspaceIdCache.delete(`request:${req.params.id}`);
  auditChange(req, (req as any).resolvedWorkspaceId, 'request.delete', { requestId: req.params.id, requestName: request?.name, collectionId: request?.collectionId });
  emitToWorkspace((req as any).resolvedWorkspaceId, 'request:deleted', req.params.id);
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
  emitToWorkspace((req as any).resolvedWorkspaceId, 'request:comments', { requestId: req.params.id, comments: body?.comments });
  return res.json(body);
});

router.delete('/requests/:id/comments/:commentId', checkPermission('request', 'viewer'), async (req: AuthRequest, res: Response) => {
  const request = await RequestRepository.findById(req.params.id);
  if (!request) return res.status(404).json({ message: 'Request not found' });
  const comment = request.comments.find((c: any) => String(c.id ?? c._id) === req.params.commentId);
  if (!comment) return res.status(404).json({ message: 'Comment not found' });
  const isAuthor = String(comment.userId) === String(req.user!._id);
  let isEditor = !!req.user!.isSuperAdmin;
  if (!isEditor) {
    const role = await getUserWorkspaceRole(String(req.user!._id), (req as any).resolvedWorkspaceId);
    isEditor = role === 'editor' || role === 'owner';
  }
  if (!isAuthor && !isEditor) return res.status(403).json({ message: 'You can only delete your own comments' });
  const comments = request.comments.filter((c: any) => String(c.id ?? c._id) !== req.params.commentId);
  const updated = await RequestRepository.update(req.params.id, { comments }, { silent: true });
  const body = await withCommentAuthors(updated);
  emitToWorkspace((req as any).resolvedWorkspaceId, 'request:comments', { requestId: req.params.id, comments: body?.comments });
  return res.json(body);
});

export default router;
