/**
 * Fork Collection Routes
 *
 * POST /collections/:id/fork
 *   Creates a smart fork of a collection into a target workspace.
 *   Copies all folders and requests, computes MD5 base-hashes for
 *   each item so that auto-sync can detect which items the fork owner
 *   has modified vs which are still at the original state.
 *
 * POST /collections/:id/sync-upstream (internal — called async after upstream saves)
 *   For each item in the source:
 *     - If fork owner has NOT modified it (currentHash == baseHash) → update it
 *     - If fork owner HAS modified it (currentHash != baseHash)     → skip it
 *   New items added upstream → added to fork.
 *   Items deleted upstream:
 *     - Fork owner unmodified → delete from fork
 *     - Fork owner modified  → keep in fork
 *
 * Fork-of-fork sync is intentionally one-hop, not transitive. Forking a fork
 * works fine (it creates its own independent collection_forks row, pointing at
 * the fork as its own source), but doSyncForksOfCollection only walks direct
 * children (`where: { sourceCollectionId }`) — an edit to the original source
 * of a A→B→C chain updates B but never reaches C on its own. This is a
 * deliberate product decision, not a gap: a fork is a one-time-ish detachment
 * point, and re-forking is the intended way to pull in further upstream
 * changes. Don't add recursive/cascading sync without revisiting that
 * decision first.
 */
import { Router, Response } from 'express';
import { z } from 'zod';
import { authenticate, AuthRequest } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { requireWorkspaceRole, getUserWorkspaceRole, canSave } from '../middleware/rbac';
import { accessRow, atLeast, canReadEnvironment, emitCollection, emitEnvironment, emitToCollection, forClient, roleOnCollection, viewOfCollection, viewOfRequest, type CollectionRole } from '../utils/collectionAccess';
import { CollectionRepository } from '../repositories/CollectionRepository';
import { FolderRepository } from '../repositories/FolderRepository';
import { RequestRepository, StaleVersionError } from '../repositories/RequestRepository';
import { WorkspaceRepository } from '../repositories/WorkspaceRepository';
import { UserRepository } from '../repositories/UserRepository';
import { EnvironmentRepository } from '../repositories/EnvironmentRepository';
import { maskSecretVariables } from './environments';
import { SqlCollectionFork, SqlForkItemHash, SqlCollection } from '../db/sql-models';
import { SnapshotRepository } from '../repositories/SnapshotRepository';
import { emitToWorkspace, emitToUser } from '../socketUtils';
import { CascadeRepository, type DetachedFork } from '../repositories/CascadeRepository';
import { logAudit } from '../repositories/AuditLogRepository';
import { createHash } from 'crypto';
import { v4 as uuidv4 } from 'uuid';
import { Op } from 'sequelize';
import { noteRouteError, recordHandledError } from '../utils/errorReporter';
import { FileRepository } from '../repositories/FileRepository';
import { pickEnvSettings } from '../utils/envSettings';
import { remapWait } from '../utils/waitConnection';

const router = Router();
router.use(authenticate);

// ── Hashing helpers ─────────────────────────────────────────────────────────

/** Compute a stable MD5 hash for the "logical content" of a request.
 *  We hash only fields that represent the API call — not metadata like
 *  name, order, or comments, since the user might legitimately rename
 *  without wanting to "own" the request for sync purposes.
 */
// `order` is intentionally excluded from every hash* function below (and never
// synced either) — it's workspace-local UI arrangement, not content owned by
// either side of a fork. Don't add it back in.
function hashRequest(r: any): string {
  const data = JSON.stringify({
    method: r.method ?? '',
    url: r.url ?? '',
    params: r.params ?? [],
    headers: r.headers ?? [],
    auth: r.auth ?? {},
    body: r.body ?? {},
    preRequestScript: r.preRequestScript ?? '',
    testScript: r.testScript ?? '',
    description: r.description ?? '',
  });
  return createHash('md5').update(data).digest('hex');
}

function hashFolder(f: any): string {
  // `description` is hashed (unlike `name`): it reads as documentation the
  // fork owner would want to keep in their own words once they've written it,
  // and un-hashing it turned out to make an upstream description-only change
  // silently never sync (the gate below never trips if nothing hashed
  // changed) — see the description-sync test in fork.test.ts.
  const data = JSON.stringify({
    name: f.name ?? '',
    description: f.description ?? '',
    preRequestScript: f.preRequestScript ?? '',
    testScript: f.testScript ?? '',
  });
  return createHash('md5').update(data).digest('hex');
}

/** A fork's wait for a Kafka message points at the fork's copy of the connection. `copied`: source request -> fork's.
 *  Settings are not otherwise copied or synced, so only the wait is written. */
async function copyWaits(added: Array<{ id: string; settings: any }>, copied: Map<string, string>): Promise<void> {
  for (const r of added) {
    const wait = r.settings?.waitForMessage;
    if (wait) await RequestRepository.update(r.id, { settings: { waitForMessage: remapWait(r.settings, copied).waitForMessage } as any }, { origin: null });
  }
}

/** Orders folders so every parent appears before its children, at any depth
 *  (a plain "root vs non-root" split only handles 2 levels — a grandchild
 *  processed before its parent would resolve to a missing parent mapping and
 *  silently get reparented to root). Used both when copying a whole tree at
 *  fork time and when reparenting newly-added folders during sync. */
function sortFoldersByDepth<T extends { _id: string; parentFolderId: string | null }>(folders: T[]): T[] {
  const byId = new Map(folders.map(f => [f._id, f] as const));
  const visited = new Set<string>();
  const result: T[] = [];
  function visit(f: T) {
    if (visited.has(f._id)) return;
    visited.add(f._id);
    if (f.parentFolderId) {
      const parent = byId.get(f.parentFolderId);
      if (parent) visit(parent);
    }
    result.push(f);
  }
  for (const f of folders) visit(f);
  return result;
}

function hashCollection(c: any): string {
  // NOTE: `name` is intentionally excluded — the fork is always created with a
  // different name (e.g. "X (Fork)"), so including it would make baseHash never
  // match and permanently disable sync of variables/scripts. Same reasoning as
  // hashRequest excluding `name`.
  // `description` IS hashed, same as hashFolder/hashRequest — see hashFolder's
  // comment for why un-hashing it doesn't actually work.
  const data = JSON.stringify({
    description: c.description ?? '',
    variables: c.variables ?? [],
    preRequestScript: c.preRequestScript ?? '',
    testScript: c.testScript ?? '',
  });
  return createHash('md5').update(data).digest('hex');
}

// ── POST /collections/:id/fork ───────────────────────────────────────────────

const forkSchema = z.object({
  targetWorkspaceId: z.string(),
  name: z.string().optional(),
  copyEnvironmentId: z.string().optional(),
  // The attached environments to copy (collection-environment-spec): the copies are attached to the fork, in this order.
  copyEnvironmentIds: z.array(z.string().max(36)).max(10).optional(),
  copyVariables: z.boolean().optional(),
});

router.post('/collections/:id/fork', validate(forkSchema), async (req: AuthRequest, res: Response) => {
  try {
    const sourceId = req.params.id;
    const userId = String(req.user!._id);
    const { targetWorkspaceId, name, copyEnvironmentId, copyEnvironmentIds, copyVariables } = req.body;
    const shouldCopyVariables = copyVariables !== false;

    if (!targetWorkspaceId) return res.status(400).json({ message: 'targetWorkspaceId is required' });

    // Verify access to source collection
    const sourceCol = await CollectionRepository.findById(sourceId);
    if (!sourceCol) return res.status(404).json({ message: 'Source collection not found' });

    // The caller's access on the source collection (collection-access-spec): one they cannot open is "not found".
    const sourceRole = req.user!.isSuperAdmin ? 'owner' : await roleOnCollection(req.user, sourceCol);
    if (!sourceRole) return res.status(404).json({ message: 'Source collection not found' });

    // Forking is restricted to "shared workspace → the fork owner's own
    // personal workspace". Anywhere else quickly becomes untrackable — there'd
    // be no single, predictable place a user's forks live, and no way to tell
    // a fork's source workspace is meant to be "the shared original" vs. just
    // another arbitrary copy. This is a product rule, not an access-control
    // check, so it applies even to superadmins.
    const sourceWorkspace = await WorkspaceRepository.findById(sourceCol.workspaceId);
    if (sourceWorkspace?.isPersonal) {
      return res.status(400).json({ message: 'A collection in a personal workspace cannot be saved as a synced copy' });
    }
    const targetWorkspace = await WorkspaceRepository.findById(targetWorkspaceId);
    if (!targetWorkspace || !targetWorkspace.isPersonal || targetWorkspace.ownerId !== userId) {
      return res.status(400).json({ message: 'A synced copy can only be saved into your own personal workspace' });
    }

    // Verify access to target workspace
    const targetRole = await getUserWorkspaceRole(userId, targetWorkspaceId);
    if (!targetRole && !req.user!.isSuperAdmin) {
      return res.status(403).json({ message: 'No access to target workspace' });
    }
    if (!canSave(targetRole) && !req.user!.isSuperAdmin) {
      return res.status(403).json({ message: 'Editor role required in target workspace' });
    }

    const forkId = uuidv4();
    const now = new Date();

    // 1. Create forked collection
    const colOrder = await CollectionRepository.countByWorkspace(targetWorkspaceId);
    // baseHash must reflect what we actually wrote below, not sourceCol — when
    // copyVariables is false the two diverge (empty vs source's variables),
    // and hashing the wrong one would make every subsequent variable sync
    // think the fork owner had "modified" variables they never even copied.
    const forkedColData = {
      workspaceId: targetWorkspaceId,
      name: name || `${sourceCol.name} (copy)`,
      description: sourceCol.description || '',
      // Can view forks what their export gives: secret values blank (R4-FORK-SECRETS).
      variables: shouldCopyVariables ? (viewOfCollection(sourceCol, sourceRole).variables || []) : [],
      preRequestScript: sourceCol.preRequestScript || '',
      testScript: sourceCol.testScript || '',
      order: colOrder,
      createdBy: userId,
    };
    const forkedCol = await CollectionRepository.create(forkedColData);

    const hashEntries: any[] = [];

    // Hash for collection itself
    hashEntries.push({
      id: uuidv4(),
      forkId,
      itemType: 'collection',
      itemId: forkedCol._id,
      sourceItemId: sourceId,
      baseHash: hashCollection(forkedColData),
    });

    // 2. Copy folders
    const sourceFolders = await FolderRepository.findByCollection(sourceId);
    // Map: sourceId → forkedId (for reparenting)
    const folderIdMap = new Map<string, string>();

    // Sort so parents are created before children, at any depth
    const sorted = sortFoldersByDepth(sourceFolders);

    for (const sf of sorted) {
      const forkedParentId = sf.parentFolderId ? (folderIdMap.get(sf.parentFolderId) ?? null) : null;
      const forkedFolder = await FolderRepository.create({
        collectionId: forkedCol._id,
        parentFolderId: forkedParentId,
        name: sf.name,
        description: sf.description || '',
        preRequestScript: sf.preRequestScript || '',
        testScript: sf.testScript || '',
        order: sf.order || 0,
      });
      folderIdMap.set(sf._id, forkedFolder._id);

      hashEntries.push({
        id: uuidv4(),
        forkId,
        itemType: 'folder',
        itemId: forkedFolder._id,
        sourceItemId: sf._id,
        baseHash: hashFolder(sf),
      });
    }

    // 3. Copy requests
    const sourceRequests = await RequestRepository.findByCollection(sourceId);
    const requestCopy = new Map<string, string>();
    const waiting: Array<{ id: string; settings: any }> = [];
    for (const source of sourceRequests) {
      // Hashed as written, so the sync below compares like with like.
      const sr = viewOfRequest(source, sourceRole);
      const forkedFolderId = sr.folderId ? (folderIdMap.get(sr.folderId) ?? null) : null;
      const forkedReq = await RequestRepository.create({
        collectionId: forkedCol._id,
        folderId: forkedFolderId,
        name: sr.name,
        method: sr.method,
        url: sr.url,
        params: sr.params || [],
        headers: sr.headers || [],
        auth: sr.auth || { type: 'none' },
        body: await FileRepository.carryBody(sourceCol.workspaceId, targetWorkspaceId, sr.body || { mode: 'none' }),
        preRequestScript: sr.preRequestScript || '',
        testScript: sr.testScript || '',
        description: sr.description || '',
        order: sr.order || 0,
        createdBy: userId,
      });
      requestCopy.set(sr._id, forkedReq._id);
      waiting.push({ id: forkedReq._id, settings: sr.settings });

      hashEntries.push({
        id: uuidv4(),
        forkId,
        itemType: 'request',
        itemId: forkedReq._id,
        sourceItemId: sr._id,
        baseHash: hashRequest(sr),
      });
      // Saved responses come along; a viewer of the source gets their secrets masked (as with environments below).
      await SnapshotRepository.copyToRequest(sr._id, { requestId: forkedReq._id, collectionId: forkedCol._id, workspaceId: targetWorkspaceId }, { mask: sourceRole === 'viewer' && !req.user!.isSuperAdmin });
    }

    await copyWaits(waiting, requestCopy);

    // 4. Save fork record
    await SqlCollectionFork.create({
      id: forkId,
      sourceCollectionId: sourceId,
      forkedCollectionId: forkedCol._id,
      forkedByUserId: userId,
      forkedAt: now,
      lastSyncAt: now,
    });

    // 5. Save all hash entries in bulk
    await SqlForkItemHash.bulkCreate(hashEntries);

    // 6. Copy the environments asked for. Only ones the caller can read: of the source workspace, and (a limited member)
    // attached to a collection they can open. Secret values are copied only if they can see them.
    const wanted = [...new Set([...(copyEnvironmentIds ?? []), ...(copyEnvironmentId ? [copyEnvironmentId] : [])])];
    if (wanted.length) {
      const wsRole = req.user!.isSuperAdmin ? 'owner' : (await getUserWorkspaceRole(userId, sourceCol.workspaceId)) ?? undefined;
      const copies: string[] = [];
      for (const id of wanted) {
        // EnvironmentRepository parses the JSON `variables` column into an array.
        const sourceEnv = await EnvironmentRepository.findById(id);
        // IDOR guard: another workspace's environment, or one the caller cannot read, is skipped.
        if (!sourceEnv || sourceEnv.workspaceId !== sourceCol.workspaceId || !(await canReadEnvironment(req.user, sourceEnv))) continue;
        // Its file variables come along (a viewer may download them anyway).
        const made = await EnvironmentRepository.create({
          workspaceId: targetWorkspaceId,
          name: `${sourceEnv.name} (copy)`,
          // Same masking as GET /environments: a viewer or a limited member of the source workspace gets secret values blanked.
          variables: maskSecretVariables(sourceEnv.variables, wsRole),
          ...pickEnvSettings(sourceEnv),
          createdBy: userId,
        }, { from: sourceCol.workspaceId });
        await emitEnvironment(targetWorkspaceId, made._id, 'environment:created', { ...made, variables: maskSecretVariables(made.variables, 'viewer') });
        // Only the attached ones the fork carries are attached to it (the old single select attaches nothing).
        if ((copyEnvironmentIds ?? []).includes(id)) copies.push(made._id);
      }
      if (copies.length) Object.assign(forkedCol, await CollectionRepository.update(forkedCol._id, { environmentIds: copies }));
    }

    logAudit(userId, 'collection.fork', { targetType: 'Workspace', targetId: String(targetWorkspaceId), details: { collectionId: forkedCol._id, name: forkedCol.name, sourceCollectionId: sourceId } }).catch(() => {});
    await emitCollection(targetWorkspaceId, forkedCol, 'collection:created', { isFork: true });
    return res.status(201).json({ fork: { id: forkId, collection: forClient(forkedCol) } });
  } catch (err) {
    console.error('[fork] error:', err);
    noteRouteError(res, err);
    return res.status(500).json({ message: 'Could not save the copy' });
  }
});

// ── POST /collections/:id/sync-upstream ─────────────────────────────────────
// Called internally (async, no await) whenever source items are updated.
// Also callable explicitly if needed.

// Guards against concurrent syncs of the same source collection. Without this,
// two rapid upstream saves both read the same hash rows, both see an item as
// "missing in fork", and both create it — duplicating folders/requests in
// every fork. This serializes runs per sourceCollectionId within this process
// and coalesces any syncs requested while one is already running into a single
// extra pass afterwards, so a burst of saves settles on one consistent result.
// (This is an in-process lock only — it does not cover multiple app instances;
// see fork_item_hashes' unique(forkId, sourceItemId) constraint for a DB-level
// backstop against the same race across processes.)
const syncInFlight = new Map<string, Promise<void>>();
const syncQueued = new Set<string>();

export function syncForksOfCollection(sourceCollectionId: string): Promise<void> {
  const existing = syncInFlight.get(sourceCollectionId);
  if (existing) {
    syncQueued.add(sourceCollectionId);
    return existing;
  }
  const run = (async () => {
    do {
      syncQueued.delete(sourceCollectionId);
      await doSyncForksOfCollection(sourceCollectionId);
    } while (syncQueued.has(sourceCollectionId));
  })().finally(() => {
    syncInFlight.delete(sourceCollectionId);
  });
  syncInFlight.set(sourceCollectionId, run);
  return run;
}

// Whether the owner of the fork's workspace can still open the source
// collection (or is a superadmin). Checked on every sync, not only at fork time.
async function forkOwnerCanReadSource(forkedWorkspaceId: string, sourceCollectionId: string): Promise<boolean> {
  return !!(await forkOwnerRoleOnSource(forkedWorkspaceId, sourceCollectionId));
}

/** The fork owner's access on the source now (a Can view owner's fork gets the source masked like their export). */
async function forkOwnerRoleOnSource(forkedWorkspaceId: string, sourceCollectionId: string): Promise<CollectionRole | null> {
  const forkWs = await WorkspaceRepository.findById(forkedWorkspaceId);
  if (!forkWs) return null;
  const owner = await UserRepository.findById(String(forkWs.ownerId));
  if (!owner) return null;
  if (owner.isSuperAdmin) return 'owner';
  return roleOnCollection(owner, await accessRow(sourceCollectionId));
}

// ── Detach (FORK-DETACH) ────────────────────────────────────────────────────
// A fork whose source is deleted, or whose owner can no longer read the source,
// is never deleted: its link is removed and it becomes a regular collection.

export type ForkDetachReason = 'source-deleted' | 'access-lost' | 'manual';
type ForkRef = Pick<DetachedFork, 'id' | 'sourceCollectionId' | 'forkedCollectionId' | 'forkedByUserId'>;

/**
 * Audit entry (in the fork's workspace) and a live notice to the fork's owner, for forks whose link
 * is already gone. The automatic cases are recorded under the fork owner, so no one else's identity
 * reaches their activity log; a manual detach is recorded under whoever did it.
 */
export async function announceForksDetached(forks: ForkRef[], reason: ForkDetachReason, actorId?: string): Promise<void> {
  for (const f of forks) {
    try {
      const col = await CollectionRepository.findById(f.forkedCollectionId);
      if (!col) continue;
      const ws = await WorkspaceRepository.findById(col.workspaceId);
      const ownerId = String(ws?.ownerId ?? f.forkedByUserId);
      logAudit(reason === 'manual' && actorId ? actorId : ownerId, 'collection.fork_detach', {
        targetType: 'Workspace', targetId: String(col.workspaceId),
        details: { collectionId: col._id, name: col.name, sourceCollectionId: f.sourceCollectionId, reason },
      }).catch(() => {});
      emitToUser(ownerId, 'collection:fork-detached', { collectionId: col._id, workspaceId: col.workspaceId, name: col.name, reason });
    } catch (err) {
      recordHandledError('fork-detach', err, { route: `fork-detach:${f.id}` });
    }
  }
}

/** Removes the link of each fork and announces the ones this call removed (idempotent: a fork already detached is skipped). */
async function detachForks(forks: ForkRef[], reason: ForkDetachReason, actorId?: string): Promise<void> {
  const done: ForkRef[] = [];
  for (const f of forks) {
    await SqlForkItemHash.destroy({ where: { forkId: f.id } });
    if ((await SqlCollectionFork.destroy({ where: { id: f.id } })) > 0) done.push(f);
  }
  await announceForksDetached(done, reason, actorId);
}

/**
 * Detaches every fork of a collection in this workspace whose owner can no longer read it.
 * Called after a member is removed (or leaves) and after a public workspace is made private.
 */
export async function detachForksWithoutSourceAccess(sourceWorkspaceId: string): Promise<void> {
  try {
    const cols = await SqlCollection.findAll({ where: { workspaceId: sourceWorkspaceId }, attributes: ['id'], raw: true }) as unknown as Array<{ id: string }>;
    if (!cols.length) return;
    const forks = await SqlCollectionFork.findAll({ where: { sourceCollectionId: { [Op.in]: cols.map(c => c.id) } }, raw: true }) as unknown as ForkRef[];
    const lost: ForkRef[] = [];
    for (const f of forks) {
      const forkedCol = await CollectionRepository.findById(f.forkedCollectionId);
      if (forkedCol && !(await forkOwnerCanReadSource(forkedCol.workspaceId, f.sourceCollectionId))) lost.push(f);
    }
    await detachForks(lost, 'access-lost');
  } catch (err) {
    // The sync and fork-status safety nets still detach these later.
    recordHandledError('fork-detach', err, { route: `fork-detach:${sourceWorkspaceId}` });
  }
}

async function doSyncForksOfCollection(sourceCollectionId: string): Promise<void> {
  const forks = await SqlCollectionFork.findAll({ where: { sourceCollectionId } });
  if (forks.length === 0) return;

  // Load source data once. A failure here isn't any one fork's fault, but it
  // still means every fork of this collection just failed to sync — record
  // that on all of them rather than only in server logs.
  let sourceCol, sourceFolders, sourceRequests;
  try {
    sourceCol = await CollectionRepository.findById(sourceCollectionId);
    // Source gone but its fork rows left (the cascade normally removes them): detach.
    if (!sourceCol) { await detachForks(forks, 'source-deleted'); return; }
    sourceFolders = await FolderRepository.findByCollection(sourceCollectionId);
    sourceRequests = await RequestRepository.findByCollection(sourceCollectionId);
  } catch (err) {
    console.error('[fork sync] error loading source data:', err);
    recordHandledError('fork-sync', err, { route: `fork-sync:${sourceCollectionId}` });
    const message = err instanceof Error ? err.message : String(err);
    await SqlCollectionFork.update(
      { lastSyncError: message },
      { where: { id: { [Op.in]: forks.map(f => f.id) } } },
    ).catch(() => {});
    return;
  }

  for (const forkRow of forks) {
    const forkId = forkRow.id;
    const forkedColId = forkRow.forkedCollectionId;
    try {
      // Load all hash entries for this fork
      const hashes = await SqlForkItemHash.findAll({ where: { forkId } });
      const hashBySourceId = new Map<string, typeof hashes[0]>();
      for (const h of hashes) hashBySourceId.set(h.sourceItemId, h);

      // Load forked collection
      const forkedCol = await CollectionRepository.findById(forkedColId);
      if (!forkedCol) continue;
      // The fork owner lost access to the source (e.g. was removed from it):
      // detach, so new source content, secrets included, never reaches them.
      const ownerRole = await forkOwnerRoleOnSource(forkedCol.workspaceId, sourceCollectionId);
      if (!ownerRole) {
        await detachForks([forkRow], 'access-lost');
        continue;
      }
      // What the fork owner may have of the source (R4-FORK-SECRETS): hashed and written in this form.
      const sourceView = viewOfCollection(sourceCol, ownerRole);

      const forkedFolders = await FolderRepository.findByCollection(forkedColId);
      const forkedRequests = await RequestRepository.findByCollection(forkedColId);

      const forkedFolderById = new Map(forkedFolders.map(f => [f._id, f] as const));
      const forkedRequestById = new Map(forkedRequests.map(r => [r._id, r] as const));
      const forkedFolderBySourceId = new Map<string, any>();
      const forkedRequestBySourceId = new Map<string, any>();
      for (const h of hashes) {
        if (h.itemType === 'folder') {
          const ff = forkedFolderById.get(h.itemId);
          if (ff) forkedFolderBySourceId.set(h.sourceItemId, ff);
        }
        if (h.itemType === 'request') {
          const fr = forkedRequestById.get(h.itemId);
          if (fr) forkedRequestBySourceId.set(h.sourceItemId, fr);
        }
      }

      // Maps source folder id → forked folder id, seeded from existing forked
      // folders and extended as new ones are created below, so a new folder
      // added upstream lands under its correct (already-mapped) parent, and a
      // new request added upstream lands in its correct folder — instead of
      // always being flattened to collection root.
      const folderIdBySourceId = new Map<string, string>();
      for (const [sourceId, ff] of forkedFolderBySourceId) folderIdBySourceId.set(sourceId, ff._id);

      const seenSourceFolders = new Set<string>();
      const seenSourceRequests = new Set<string>();

      // Sync collection-level fields
      const colHashEntry = hashes.find(h => h.itemType === 'collection' && h.sourceItemId === sourceCollectionId);
      if (colHashEntry) {
        const currentForkedColHash = hashCollection(forkedCol);
        const newSourceHash = hashCollection(sourceView);
        if (currentForkedColHash === colHashEntry.baseHash && newSourceHash !== colHashEntry.baseHash) {
          // Fork owner hasn't changed collection vars/scripts — update
          await CollectionRepository.update(forkedColId, {
            description: sourceCol.description || '',
            variables: sourceView.variables || [],
            preRequestScript: sourceCol.preRequestScript || '',
            testScript: sourceCol.testScript || '',
          });
          await SqlForkItemHash.update({ baseHash: newSourceHash }, { where: { id: colHashEntry.id } });
        }
      }

      // Sync folders. Sorted by depth so a new folder's parent (if it's also
      // new this sync) is created — and added to folderIdBySourceId — before
      // the child is processed.
      for (const sf of sortFoldersByDepth(sourceFolders)) {
        seenSourceFolders.add(sf._id);
        const hashEntry = hashBySourceId.get(sf._id);
        const forkedFolder = forkedFolderBySourceId.get(sf._id);
        const newSourceHash = hashFolder(sf);

        if (!forkedFolder) {
          // New folder added in source → add to fork, under the mapped parent
          // (or root if the parent isn't tracked, e.g. it predates this fix)
          const mappedParentId = sf.parentFolderId ? (folderIdBySourceId.get(sf.parentFolderId) ?? null) : null;
          const newFolder = await FolderRepository.create({
            collectionId: forkedColId,
            parentFolderId: mappedParentId,
            name: sf.name,
            description: sf.description || '',
            preRequestScript: sf.preRequestScript || '',
            testScript: sf.testScript || '',
            order: sf.order || 0,
          });
          folderIdBySourceId.set(sf._id, newFolder._id);
          await SqlForkItemHash.create({
            id: uuidv4(),
            forkId,
            itemType: 'folder',
            itemId: newFolder._id,
            sourceItemId: sf._id,
            baseHash: newSourceHash,
          });
        } else if (hashEntry) {
          const currentForkedHash = hashFolder(forkedFolder);
          if (currentForkedHash === hashEntry.baseHash && newSourceHash !== hashEntry.baseHash) {
            // Unchanged in fork, changed in source → update
            await FolderRepository.update(forkedFolder._id, {
              name: sf.name,
              description: sf.description || '',
              preRequestScript: sf.preRequestScript || '',
              testScript: sf.testScript || '',
            });
            await SqlForkItemHash.update({ baseHash: newSourceHash }, { where: { id: hashEntry.id } });
          }
          // else: fork owner modified → skip
        }
      }

      // Sync requests
      const requestCopy = new Map<string, string>([...forkedRequestBySourceId].map(([sourceId, r]) => [sourceId, r._id]));
      const added: Array<{ id: string; settings: any }> = [];
      for (const source of sourceRequests) {
        const sr = viewOfRequest(source, ownerRole);
        seenSourceRequests.add(sr._id);
        const hashEntry = hashBySourceId.get(sr._id);
        const forkedReq = forkedRequestBySourceId.get(sr._id);
        const newSourceHash = hashRequest(sr);

        if (!forkedReq) {
          // New request added in source → add to fork, in its mapped folder
          const mappedFolderId = sr.folderId ? (folderIdBySourceId.get(sr.folderId) ?? null) : null;
          const newReq = await RequestRepository.create({
            collectionId: forkedColId,
            folderId: mappedFolderId,
            name: sr.name,
            method: sr.method,
            url: sr.url,
            params: sr.params || [],
            headers: sr.headers || [],
            auth: sr.auth || { type: 'none' },
            body: await FileRepository.carryBody(sourceCol.workspaceId, forkedCol.workspaceId, sr.body || { mode: 'none' }),
            preRequestScript: sr.preRequestScript || '',
            testScript: sr.testScript || '',
            description: sr.description || '',
            order: sr.order || 0,
            createdBy: forkRow.forkedByUserId,
          });
          requestCopy.set(sr._id, newReq._id);
          added.push({ id: newReq._id, settings: sr.settings });
          await SqlForkItemHash.create({
            id: uuidv4(),
            forkId,
            itemType: 'request',
            itemId: newReq._id,
            sourceItemId: sr._id,
            baseHash: newSourceHash,
          });
        } else if (hashEntry) {
          const currentForkedHash = hashRequest(forkedReq);
          if (currentForkedHash === hashEntry.baseHash && newSourceHash !== hashEntry.baseHash) {
            // Unchanged in fork, changed in source → update. A system write (no origin), and only if nobody saved the
            // fork's copy since it was read (CONFLICT-SESSION compare-and-set); otherwise it is skipped like a fork edit.
            const synced = await RequestRepository.update(forkedReq._id, {
              method: sr.method,
              url: sr.url,
              params: sr.params || [],
              headers: sr.headers || [],
              auth: sr.auth || { type: 'none' },
              body: await FileRepository.carryBody(sourceCol.workspaceId, forkedCol.workspaceId, sr.body || { mode: 'none' }),
              preRequestScript: sr.preRequestScript || '',
              testScript: sr.testScript || '',
              description: sr.description || '',
            }, { origin: null, baseVersion: forkedReq.version ?? 0 }).catch((e) => { if (e instanceof StaleVersionError) return null; throw e; });
            if (synced) await SqlForkItemHash.update({ baseHash: newSourceHash }, { where: { id: hashEntry.id } });
          }
          // else: fork owner modified → skip
        }
      }

      await copyWaits(added, requestCopy);

      // Handle deletions: items removed from source
      for (const hashEntry of hashes) {
        if (hashEntry.itemType === 'folder' && !seenSourceFolders.has(hashEntry.sourceItemId)) {
          const forkedFolder = forkedFolderById.get(hashEntry.itemId);
          if (forkedFolder) {
            const currentHash = hashFolder(forkedFolder);
            if (currentHash === hashEntry.baseHash) {
              // Unmodified → delete the whole subtree, as DELETE /folders/:id does (FORK-ORPHAN: one level
              // was not enough).
              const removed = await CascadeRepository.deleteFolderTree(forkedFolder._id);
              const requestIds = forkedRequests.filter(r => r.folderId && removed.includes(r.folderId)).map(r => r._id);
              await SqlForkItemHash.destroy({ where: { itemId: { [Op.in]: [...removed, ...requestIds] } } });
            }
            // Modified → keep
          }
        }
        if (hashEntry.itemType === 'request' && !seenSourceRequests.has(hashEntry.sourceItemId)) {
          const forkedReq = forkedRequestById.get(hashEntry.itemId);
          if (forkedReq) {
            const currentHash = hashRequest(forkedReq);
            if (currentHash === hashEntry.baseHash) {
              // Unmodified → delete from fork
              await RequestRepository.delete(forkedReq._id);
              await SqlForkItemHash.destroy({ where: { id: hashEntry.id } });
            }
            // Modified → keep
          }
        }
      }

      // Update lastSyncAt and clear any previously-recorded failure
      await SqlCollectionFork.update({ lastSyncAt: new Date(), lastSyncError: null }, { where: { id: forkId } });

      // Notify fork workspace
      await emitToCollection(forkedCol.workspaceId, forkedCol, 'collection:fork-synced', { collectionId: forkedColId });
    } catch (err) {
      // Caught per-fork (not around the whole loop) so one broken fork
      // doesn't stop the rest of this source's forks from syncing, and so the
      // failure is visible somewhere other than server logs (GET
      // /collections/:id/fork-status surfaces this field).
      console.error('[fork sync] error syncing fork', forkId, err);
      recordHandledError('fork-sync', err, { route: `fork-sync:${forkId}` });
      const message = err instanceof Error ? err.message : String(err);
      await SqlCollectionFork.update({ lastSyncError: message }, { where: { id: forkId } }).catch(() => {});
    }
  }
}

const syncSchema = z.object({});

// Explicit sync endpoint (admin/debug)
router.post('/collections/:id/sync-upstream', validate(syncSchema), async (req: AuthRequest, res: Response) => {
  const sourceId = req.params.id;
  const sourceCol = await CollectionRepository.findById(sourceId);
  if (!sourceCol) return res.status(404).json({ message: 'Collection not found' });
  // Only source workspace editor or superadmin can trigger manually
  if (!req.user!.isSuperAdmin) {
    const role = await roleOnCollection(req.user, sourceCol);
    if (!role) return res.status(404).json({ message: 'Collection not found' });
    if (!atLeast(role, 'editor')) return res.status(403).json({ message: `You can only view “${sourceCol.name}”, so you can't sync it.` });
  }
  // Fire async — do not block response
  syncForksOfCollection(sourceId).catch(() => {});
  return res.json({ message: 'Sync triggered' });
});

export type TreeForkState = { isFork: true; forkSyncError?: string };

/**
 * The fork markers of the tree, so the client does not ask fork-status once per collection.
 * Same safety net as that route: a fork whose source is gone or unreadable is detached here.
 */
export async function forkStateForTree(workspaceId: string, collectionIds: string[]): Promise<Map<string, TreeForkState>> {
  const state = new Map<string, TreeForkState>();
  const forks = await SqlCollectionFork.findAll({ where: { forkedCollectionId: { [Op.in]: collectionIds } } });
  if (!forks.length) return state;
  const sources = await SqlCollection.findAll({ where: { id: { [Op.in]: forks.map(f => f.sourceCollectionId) } }, attributes: ['id', 'workspaceId'], raw: true }) as unknown as Array<{ id: string; workspaceId: string }>;
  const sourceWorkspace = new Map(sources.map(c => [c.id, c.workspaceId]));
  const readable = new Map<string, boolean>();
  for (const f of forks) {
    const ws = sourceWorkspace.get(f.sourceCollectionId);
    if (ws && !readable.has(f.sourceCollectionId)) readable.set(f.sourceCollectionId, await forkOwnerCanReadSource(workspaceId, f.sourceCollectionId));
    if (!ws || !readable.get(f.sourceCollectionId)) await detachForks([f], ws ? 'access-lost' : 'source-deleted');
    else state.set(f.forkedCollectionId, { isFork: true, ...(f.lastSyncError ? { forkSyncError: f.lastSyncError } : {}) });
  }
  return state;
}

// Tells the UI whether this collection is a fork (and of what), or has forks
// of its own — needed so ForkModal's sync promise isn't just an unverifiable
// claim, and so a deleted/orphaned fork can be surfaced.
router.get('/collections/:id/fork-status', async (req: AuthRequest, res: Response) => {
  const collectionId = req.params.id;
  const col = await CollectionRepository.findById(collectionId);
  if (!col) return res.status(404).json({ message: 'Collection not found' });
  if (!req.user!.isSuperAdmin) {
    if (!(await roleOnCollection(req.user, col))) return res.status(404).json({ message: 'Collection not found' });
  }
  let [asFork, asSource] = await Promise.all([
    SqlCollectionFork.findOne({ where: { forkedCollectionId: collectionId } }),
    SqlCollectionFork.findAll({ where: { sourceCollectionId: collectionId } }),
  ]);
  // Safety net: a source that is gone, or no longer readable by the fork's owner, detaches the fork here.
  if (asFork) {
    const src = await CollectionRepository.findById(asFork.sourceCollectionId);
    if (!src || !(await forkOwnerCanReadSource(col.workspaceId, src._id))) {
      await detachForks([asFork], src ? 'access-lost' : 'source-deleted');
      asFork = null;
    }
  }
  return res.json({
    isFork: !!asFork,
    sourceCollectionId: asFork?.sourceCollectionId ?? null,
    lastSyncAt: asFork?.lastSyncAt ?? null,
    lastSyncError: asFork?.lastSyncError ?? null,
    forkCount: asSource.length,
  });
});

// Detaches this collection from its upstream source without touching the
// collection or its contents — lets a fork owner "graduate" their fork into a
// fully independent collection. Deliberately not called from the
// collection-delete path (cleanupForkRecordsForCollection below already
// handles that case, where the collection itself is going away too).
router.delete('/collections/:id/fork', async (req: AuthRequest, res: Response) => {
  const collectionId = req.params.id;
  const forkRow = await SqlCollectionFork.findOne({ where: { forkedCollectionId: collectionId } });
  if (!forkRow) return res.status(404).json({ message: 'This collection is not a synced copy' });

  if (!req.user!.isSuperAdmin) {
    const col = await CollectionRepository.findById(collectionId);
    if (!col) return res.status(404).json({ message: 'Collection not found' });
    const isForkOwner = forkRow.forkedByUserId === String(req.user!._id);
    if (!isForkOwner) {
      const role = await roleOnCollection(req.user, col);
      if (!role) return res.status(404).json({ message: 'Collection not found' });
      if (!atLeast(role, 'editor')) return res.status(403).json({ message: 'Editor role required' });
    }
  }

  await detachForks([forkRow], 'manual', String(req.user!._id));
  return res.json({ message: 'Synced updates stopped' });
});

// Called when a collection is deleted (either side of a fork relationship) so
// collection_forks / fork_item_hashes don't accumulate rows pointing at
// collections that no longer exist — doSyncForksOfCollection would otherwise
// keep loading them (and skipping, via the forkedCol null-check) forever.
export async function cleanupForkRecordsForCollection(collectionId: string): Promise<void> {
  const asSource = await SqlCollectionFork.findAll({ where: { sourceCollectionId: collectionId } });
  const asForked = await SqlCollectionFork.findOne({ where: { forkedCollectionId: collectionId } });
  const forkIds = [...asSource.map(f => f.id), ...(asForked ? [asForked.id] : [])];
  if (forkIds.length > 0) {
    await SqlForkItemHash.destroy({ where: { forkId: { [Op.in]: forkIds } } });
  }
  await SqlCollectionFork.destroy({
    where: { [Op.or]: [{ sourceCollectionId: collectionId }, { forkedCollectionId: collectionId }] },
  });
}

export default router;
