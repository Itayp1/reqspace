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

router.get('/workspaces/:workspaceId/trash', requireWorkspaceRole('viewer'), async (req: AuthRequest, res: Response) => {
  return res.json(await TrashRepository.list(req.params.workspaceId));
});

router.post('/workspaces/:workspaceId/trash/:id/restore', validate(emptyBodySchema), requireWorkspaceRole('editor'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  const { workspaceId, id } = req.params;
  const userId = String(req.user!._id);
  try {
    const entry = await TrashRepository.find(workspaceId, id);
    // A collection role can only lower the workspace role: someone limited to viewing it cannot bring things back.
    if (entry && !req.user!.isSuperAdmin && (await getUserWorkspaceRole(userId, workspaceId)) !== 'owner') {
      const roles = entry.itemType === 'collection' ? await TrashRepository.deletedRoles(id) : (await CollectionRepository.findById(entry.collectionId))?.roles;
      if (roles?.some((r: any) => String(r.userId) === userId && r.role === 'viewer')) return res.status(403).json({ message: 'Requires editor role on this collection' });
    }
    const restored = await TrashRepository.restore(workspaceId, id);
    logAudit(userId, 'trash.restore', { targetType: 'Workspace', targetId: workspaceId, details: { itemType: restored.itemType, itemId: entry?.itemId, name: entry?.name } });
    // Clients reload the collection list and this collection's tree.
    emitToWorkspace(workspaceId, 'collection:fork-synced', { collectionId: restored.collectionId });
    void import('./forks').then((m) => m.syncForksOfCollection(restored.collectionId)).catch(() => {});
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
