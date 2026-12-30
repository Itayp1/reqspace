import { Router, Response, RequestHandler } from 'express';
import bcrypt from 'bcryptjs';
import { BCRYPT_ROUNDS } from '../utils/bcryptRounds';
import { getSequelize } from '../db/sequelize';
import { SqlWorkspaceInvite } from '../db/sql-models';
import { SystemConfigRepository, ISystemConfigRecord } from '../repositories/SystemConfigRepository';
import { registerLimiter } from './auth';
import * as schemas from '../schemas/auth.schemas';
import { authenticate, AuthRequest, createPersonalWorkspace, isOfflineMode, setCookieToken, signToken } from '../middleware/auth';
import { rateLimit } from '../middleware/rateLimit';
import { validate } from '../middleware/validate';
import { z } from 'zod';
import { WorkspaceRepository } from '../repositories/WorkspaceRepository';
import { UserRepository } from '../repositories/UserRepository';
import { logAudit } from '../repositories/AuditLogRepository';
import { invalidateCache, emitToUser, emitToWorkspace } from '../socketUtils';
import { noteRouteError } from '../utils/errorReporter';

const router = Router();
router.use(authenticate);

/**
 * INVITE-SIGNUP: what a signed-out visitor can do with a link: read it, and make an account that joins through it.
 * Mounted before `router`, so only these two paths are public.
 */
export const inviteSignupRouter = Router();

// Tokens are 32 random bytes; throttling keeps guessing hopeless.
const limiter = rateLimit({ name: 'invite-link', windowMs: 15 * 60 * 1000, max: 60, message: 'Too many requests' });
const TOKEN_RE = /^[A-Za-z0-9_-]{20,100}$/;
const GONE = {
  revoked: 'This invite was revoked', expired: 'This invite has expired', used: 'This invite was already used',
  inviterRemoved: 'This invite is no longer valid',
};

/** Resolves the link in :token, or answers 404 / 410 itself and returns null. */
async function resolve(req: AuthRequest, res: Response) {
  const link = TOKEN_RE.test(req.params.token) ? await WorkspaceRepository.findInviteLinkByToken(req.params.token) : null;
  const ws = link ? await WorkspaceRepository.findById(link.workspaceId) : null;
  if (!link || !ws) { res.status(404).json({ message: 'Invite not found' }); return null; }
  // INVITE-MEMBER: a member has nothing to redeem, so a used, revoked or expired link does not matter to them.
  const member = req.user ? ws.members.find(m => String(m.userId) === String(req.user!._id)) : undefined;
  if (!member) {
    const problem = WorkspaceRepository.inviteLinkProblem(link);
    if (problem) { res.status(410).json({ message: GONE[problem] }); return null; }
    if (!(await WorkspaceRepository.inviterCanGrant(ws, link.createdBy))) { res.status(410).json({ message: GONE.inviterRemoved }); return null; }
  }
  return { link, ws, member };
}

router.get('/:token', limiter, async (req: AuthRequest, res: Response) => {
  try {
    const r = await resolve(req, res);
    if (!r) return;
    const inviter = await UserRepository.findById(r.link.createdBy).catch(() => null);
    return res.json({
      workspaceId: r.ws.id, workspaceName: r.ws.name, role: r.member?.role ?? r.link.role,
      invitedByName: inviter?.name ?? 'A workspace owner', expiresAt: r.link.expiresAt, alreadyMember: !!r.member,
    });
  } catch (err) {
    noteRouteError(res, err);
    return res.status(500).json({ message: 'Error loading invite' });
  }
});

router.post('/:token/accept', validate(z.any()), limiter, async (req: AuthRequest, res: Response) => {
  try {
    const r = await resolve(req, res);
    if (!r) return;
    const userId = String(req.user!._id);
    if (r.member) return res.json({ workspaceId: r.ws.id, role: r.member.role, alreadyMember: true });
    if (!(await WorkspaceRepository.consumeInviteLink(r.link.id))) {
      // Lost the race (or it expired / was revoked meanwhile).
      return res.status(410).json({ message: await goneNow(req.params.token) });
    }
    await WorkspaceRepository.addMember(r.ws.id, userId, r.link.role, r.link.createdBy);
    await WorkspaceRepository.claimForNewMember(r.ws.id, userId);
    invalidateCache({ cache: 'role', op: 'delete', key: `${userId}:${r.ws.id}` });
    logAudit(userId, 'workspace.invite_link.accept', {
      targetType: 'Workspace', targetId: r.ws.id, ip: req.ip, details: { linkId: r.link.id, role: r.link.role },
    });
    emitToUser(userId, 'workspace:added', { workspaceId: r.ws.id });
    emitToWorkspace(r.ws.id, 'workspace:members_changed', { workspaceId: r.ws.id });
    return res.json({ workspaceId: r.ws.id, role: r.link.role, alreadyMember: false });
  } catch (err) {
    noteRouteError(res, err);
    return res.status(500).json({ message: 'Error accepting invite' });
  }
});

const publicLimiter = rateLimit({ name: 'invite-link-public', windowMs: 15 * 60 * 1000, max: 60, message: 'Too many requests' });
const signUpOn = (config: ISystemConfigRecord | null) => config?.auth?.inviteSignUp ?? true;
const inviterName = async (id: string) => (await UserRepository.findById(id).catch(() => null))?.name ?? 'A workspace owner';
// The desktop app's offline mode has one local user: it makes no accounts.
const notOffline: RequestHandler = (_req, res, next) => (isOfflineMode() ? void res.status(404).json({ message: 'Invite not found' }) : next());
class LinkGone extends Error {}
/** Why a link that could be used a moment ago cannot be now. */
const goneNow = async (token: string) => {
  const fresh = await WorkspaceRepository.findInviteLinkByToken(token);
  return GONE[(fresh && WorkspaceRepository.inviteLinkProblem(fresh)) || 'used'];
};

inviteSignupRouter.get('/:token/signup', notOffline, publicLimiter, async (req, res) => {
  try {
    const r = await resolve(req as unknown as AuthRequest, res);
    if (!r) return;
    // Nothing else about the workspace or its people: the visitor has proven nothing but having the link.
    return res.json({
      workspaceName: r.ws.name, role: r.link.role, invitedByName: await inviterName(r.link.createdBy), expiresAt: r.link.expiresAt,
      signUp: signUpOn(await SystemConfigRepository.getConfig()),
    });
  } catch (err) {
    noteRouteError(res, err);
    return res.status(500).json({ message: 'Error loading invite' });
  }
});

// The body is name, email and password, nothing else (the schema is strict): the role and the workspace are the link's.
inviteSignupRouter.post('/:token/signup', notOffline, validate(schemas.registerSchema), registerLimiter, async (req, res) => {
  try {
    const r = await resolve(req as unknown as AuthRequest, res);
    if (!r) return;
    const { link, ws } = r;
    const config = await SystemConfigRepository.ensure();
    const refuse = (message: string, code?: string) => {
      res.locals.expectedAuthFailure = true;
      return res.status(403).json({ message, code });
    };
    if (!signUpOn(config)) return refuse('Signing up through an invite link is turned off on this server', 'INVITE_SIGNUP_OFF');
    const email = String(req.body.email).toLowerCase();
    const domains = config.auth.allowedEmailDomains || [];
    if (domains.length && !domains.includes('@' + email.split('@')[1])) return refuse('Email domain not allowed');
    // An answer the spec accepts (rate limited). The link is not used.
    const taken = () => res.status(409).json({ message: 'This email already has an account', code: 'EMAIL_TAKEN' });
    if (await UserRepository.findByEmail(email)) return taken();
    const passwordHash = await bcrypt.hash(req.body.password, BCRYPT_ROUNDS); // before the transaction: it is slow

    let user;
    try {
      // All or nothing: a failure anywhere leaves no account and the link unused.
      user = await getSequelize().transaction(async (transaction) => {
        // First, and a write: it takes the lock, so of two sign-ups racing for a one-time link only one gets past it.
        if (!(await WorkspaceRepository.consumeInviteLink(link.id, transaction))) throw new LinkGone();
        if (!(await WorkspaceRepository.inviterCanGrant(ws, link.createdBy, transaction))) throw new LinkGone(GONE.inviterRemoved);
        // selfRegistered: nothing proved the address, so it claims no invite or share that was waiting for it.
        const created = await UserRepository.create({
          name: req.body.name, email, passwordHash, authType: 'password', isSuperAdmin: false, selfRegistered: true, lastLoginAt: new Date(),
        }, transaction);
        await createPersonalWorkspace(created, transaction);
        await WorkspaceRepository.addMember(ws.id, created.id, link.role, link.createdBy, transaction);
        // An email invite to this address here is answered by joining; its collection shares stay unclaimed.
        await SqlWorkspaceInvite.destroy({ where: { workspaceId: ws.id, email }, transaction });
        return created;
      });
    } catch (err: any) {
      if (err instanceof LinkGone) return res.status(410).json({ message: err.message || await goneNow(req.params.token as string) });
      if (err?.name === 'SequelizeUniqueConstraintError' && await UserRepository.findByEmail(email)) return taken();
      throw err;
    }

    await logAudit(user.id, 'user.register', { ip: req.ip, details: { email, method: 'invite-link' } });
    await logAudit(user.id, 'workspace.invite_link.accept', { targetType: 'Workspace', targetId: ws.id, ip: req.ip, details: { linkId: link.id, role: link.role } });
    emitToWorkspace(ws.id, 'workspace:members_changed', { workspaceId: ws.id });
    setCookieToken(res, signToken(user.id, config.auth.jwtTtlDays, 0), config.auth.jwtTtlDays);
    return res.status(201).json({
      firstSignIn: true, workspaceId: ws.id, workspaceName: ws.name, role: link.role,
      user: { id: user.id, name: user.name, email: user.email, isSuperAdmin: false },
    });
  } catch (err) {
    noteRouteError(res, err);
    return res.status(500).json({ message: 'Could not create your account' });
  }
});

export default router;
