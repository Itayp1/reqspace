// My email invites (security plan L13): an invite makes the person a member only after they accept it here.
import { Router, Response } from 'express';
import { authenticate, AuthRequest } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { z } from 'zod';
import { WorkspaceRepository, WaitingInvite } from '../repositories/WorkspaceRepository';
import { CollectionRepository } from '../repositories/CollectionRepository';
import { UserRepository } from '../repositories/UserRepository';
import { logAudit } from '../repositories/AuditLogRepository';
import { invalidateCache, emitToUser, emitToWorkspace } from '../socketUtils';
import { noteRouteError } from '../utils/errorReporter';

const router = Router();
router.use(authenticate);

// Cancelled, already answered, someone else's, or from an owner who may no longer invite: all the same answer.
const gone = (res: Response) => res.status(404).json({ message: 'This invite was cancelled', code: 'INVITE_GONE' });

const answerable = async (req: AuthRequest): Promise<WaitingInvite | undefined> =>
  (await WorkspaceRepository.invitesFor(String(req.user!._id))).find((i) => i.id === req.params.id);

router.get('/', async (req: AuthRequest, res: Response) => {
  try {
    const invites = await WorkspaceRepository.invitesFor(String(req.user!._id));
    return res.json(await Promise.all(invites.map(async ({ invitedBy, ...i }) => {
      const by = await UserRepository.findById(invitedBy);
      return { ...i, invitedByName: by?.name ?? 'A workspace owner', invitedByEmail: by?.email ?? '' };
    })));
  } catch (err) {
    noteRouteError(res, err);
    return res.status(500).json({ message: 'Error loading invites' });
  }
});

router.post('/:id/accept', validate(z.any()), async (req: AuthRequest, res: Response) => {
  try {
    const userId = String(req.user!._id);
    const inv = await answerable(req);
    if (!inv || !(await WorkspaceRepository.takeInvite(inv))) return gone(res);
    await WorkspaceRepository.addMember(inv.workspaceId, userId, inv.role, inv.invitedBy);
    // Collections shared with this email (Share > People > Invite) now list the person.
    await CollectionRepository.claimEmailEntries(inv.workspaceId, req.user!.email.toLowerCase(), userId);
    invalidateCache({ cache: 'role', op: 'delete', key: `${userId}:${inv.workspaceId}` });
    logAudit(userId, 'workspace.invite.accept', { targetType: 'Workspace', targetId: inv.workspaceId, ip: req.ip, details: { role: inv.role } });
    emitToUser(userId, 'workspace:added', { workspaceId: inv.workspaceId });
    emitToUser(userId, 'invites:changed', { workspaceId: inv.workspaceId });
    emitToWorkspace(inv.workspaceId, 'workspace:members_changed', { workspaceId: inv.workspaceId });
    return res.json({ workspaceId: inv.workspaceId, workspaceName: inv.workspaceName, role: inv.role });
  } catch (err) {
    noteRouteError(res, err);
    return res.status(500).json({ message: 'Error accepting invite' });
  }
});

router.post('/:id/decline', validate(z.any()), async (req: AuthRequest, res: Response) => {
  try {
    const userId = String(req.user!._id);
    const inv = await answerable(req);
    if (!inv || !(await WorkspaceRepository.takeInvite(inv))) return gone(res);
    await CollectionRepository.dropFromLists(inv.workspaceId, { email: req.user!.email.toLowerCase() });
    logAudit(userId, 'workspace.invite.decline', { targetType: 'Workspace', targetId: inv.workspaceId, ip: req.ip, details: { role: inv.role } });
    emitToUser(userId, 'invites:changed', { workspaceId: inv.workspaceId });
    emitToWorkspace(inv.workspaceId, 'workspace:members_changed', { workspaceId: inv.workspaceId });
    return res.json({ message: 'Invite declined' });
  } catch (err) {
    noteRouteError(res, err);
    return res.status(500).json({ message: 'Error declining invite' });
  }
});

export default router;
