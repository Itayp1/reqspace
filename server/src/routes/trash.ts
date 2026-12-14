import { atLeast, effectiveRole, emitToCollection, visibleCollections, trackLimitedEnvironments } from '../utils/collectionAccess';
import { Router, Response, NextFunction } from 'express';
import { authenticate, AuthRequest } from '../middleware/auth';
import { requireWorkspaceRole, getUserWorkspaceRole } from '../middleware/rbac';
import { TrashRepository, TrashError } from '../repositories/TrashRepository';
import { CollectionRepository } from '../repositories/CollectionRepository';
import { logAudit } from '../repositories/AuditLogRepository';
import { emitToWorkspace } from '../socketUtils';
import { validate } from '../middleware/validate';
import { emptyBodySchema } from '../schemas/admin.schemas';

const router = Router();
router.use(authenticate);

/** The caller's access on the collection of a recycle-bin entry: the live collection, or a deleted one as it was. */
async function entryRole(req: AuthRequest, workspaceId: string, entry: any, visible: Awaited<ReturnType<typeof visibleCollections>>, bin: any[]) {
  let collectionEntry = entry;
  if (entry.itemType !== 'collection') {
    if (visible.names.has(String(entry.collectionId))) return visible.roles.get(String(entry.collectionId)) ?? null;
    // Its collection is in the bin too: as that collection was.
    collectionEntry = bin.find((e) => e.itemType === 'collection' && String(e.itemId) === String(entry.collectionId));
    if (!collectionEntry) return null;
  }
  const was = await TrashRepository.deletedAccess(String(collectionEntry._id ?? collectionEntry.id));
  if (!was) return null;
  const wsRole = req.user!.isSuperAdmin ? 'owner' : await getUserWorkspaceRole(String(req.user!._id), workspaceId);
  return effectiveRole(String(req.user!._id), wsRole, { ...was, workspaceId });
}

router.get('/workspaces/:workspaceId/trash', requireWorkspaceRole('viewer'), async (req: AuthRequest, res: Response) => {
  // Only what was deleted from collections the caller can open (collection-access-spec).
  const visible = await visibleCollections(req.user!, req.params.workspaceId);
  const bin = await TrashRepository.list(req.params.workspaceId);
  const out = [];
  for (const e of bin) if (await entryRole(req, req.params.workspaceId, e, visible, bin)) out.push(e);
  return res.json(out);
});

/** A restored collection keeps only the attached environments that still exist (one deleted meanwhile left every list). */
async function dropMissingEnvironments(workspaceId: string, collectionId: string) {
  const { SqlCollection, SqlEnvironment } = await import('../db/sql-models');
  const { parseEnvironmentIds } = await import('../repositories/CollectionRepository');
  const row = await SqlCollection.findByPk(collectionId, { attributes: ['environmentIds'], raw: true }) as any;
  const ids = parseEnvironmentIds(row?.environmentIds);
  if (!ids.length) return;
  const alive = new Set((await SqlEnvironment.findAll({ where: { id: ids, workspaceId }, attributes: ['id'], raw: true }) as any[]).map((e) => String(e.id)));
  if (alive.size !== ids.length) await SqlCollection.update({ environmentIds: JSON.stringify(ids.filter((x) => alive.has(x))) }, { where: { id: collectionId } });
}

router.post('/workspaces/:workspaceId/trash/:id/restore', validate(emptyBodySchema), requireWorkspaceRole('editor'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  const { workspaceId, id } = req.params;
  const userId = String(req.user!._id);
  try {
    const entry = await TrashRepository.find(workspaceId, id);
    // Can edit on the collection (collection-access-spec): one the caller cannot open is "not found".
    if (entry && !req.user!.isSuperAdmin) {
      const role = await entryRole(req, workspaceId, { ...entry, _id: id }, await visibleCollections(req.user!, workspaceId), await TrashRepository.list(workspaceId));
      if (!role) return res.status(404).json({ message: 'This item is no longer in the recycle bin' });
      if (!atLeast(role, 'editor')) return res.status(403).json({ message: 'Requires editor role on this collection' });
    }
    const envsAfter = await trackLimitedEnvironments(workspaceId);
    const restored = await TrashRepository.restore(workspaceId, id);
    if (restored.itemType === 'collection') await dropMissingEnvironments(workspaceId, restored.collectionId);
    logAudit(userId, 'trash.restore', { targetType: 'Workspace', targetId: workspaceId, details: { itemType: restored.itemType, itemId: entry?.itemId, name: entry?.name, collectionId: restored.collectionId } });
    // Clients reload the collection list and this collection's tree.
    await emitToCollection(workspaceId, restored.collectionId, 'collection:fork-synced', { collectionId: restored.collectionId });
    void import('./forks').then((m) => m.syncForksOfCollection(restored.collectionId)).catch(() => {});
    // A restored collection brings its environments back to the limited members it is shared with.
    await envsAfter({ reason: 'access', collectionId: restored.collectionId });
    return res.json(restored);
  } catch (e) {
    if (e instanceof TrashError) return res.status(e.status).json({ message: e.message });
    return next(e);
  }
});

const purge = async (req: AuthRequest, res: Response) => {
  const { workspaceId, id } = req.params;
  const removed = await TrashRepository.purge(workspaceId, id);
  if (id && !removed) return res.status(404).json({ message: 'This item is no longer in the recycle bin' });
  logAudit(String(req.user!._id), 'trash.purge', { targetType: 'Workspace', targetId: workspaceId, details: { entries: removed } });
  return res.json({ removed });
};
router.delete('/workspaces/:workspaceId/trash', requireWorkspaceRole('owner'), purge);
router.delete('/workspaces/:workspaceId/trash/:id', requireWorkspaceRole('owner'), purge);

export default router;
