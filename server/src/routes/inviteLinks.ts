import { Router, Response, RequestHandler } from 'express';
import bcrypt from 'bcryptjs';
import { BCRYPT_ROUNDS } from '../utils/bcryptRounds';
import { getSequelize } from '../db/sequelize';
import { SqlCollection, SqlUser, SqlWorkspaceInvite } from '../db/sql-models';
import { CollectionRepository } from '../repositories/CollectionRepository';
import { InviteMailRepository } from '../repositories/InviteMailRepository';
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

/**
 * Resolves the token in :token, or answers 404 / 410 itself and returns null. A token is an invite link's, or one
 * mailed for a waiting email invite (`mail`, INVITE-MAIL: it belongs to one address).
 */
async function resolve(req: AuthRequest, res: Response) {
  const token = TOKEN_RE.test(req.params.token) ? req.params.token : null;
  const link = token ? await WorkspaceRepository.findInviteLinkByToken(token) : null;
  const mail = token && !link ? await InviteMailRepository.findByToken(token) : null;
  const workspaceId = link?.workspaceId ?? mail?.workspaceId;
  const ws = workspaceId ? await WorkspaceRepository.findById(workspaceId) : null;
  if ((!link && !mail) || !ws) { res.status(404).json({ message: 'Invite not found' }); return null; }
  // Signed in with another address than the mail went to: nothing of the invite is for this person.
  const otherAccount = !!mail && !!req.user && req.user.email.toLowerCase() !== mail.email;
  // INVITE-MEMBER: a member has nothing to redeem, so a used, revoked or expired link does not matter to them.
  const member = req.user && !otherAccount ? ws.members.find(m => String(m.userId) === String(req.user!._id)) : undefined;
  const collectionId = link?.collectionId ?? mail?.collectionId ?? null;
  const collection = collectionId
    ? await SqlCollection.findOne({ where: { id: collectionId, workspaceId: ws.id }, attributes: ['name'] })
    : null;
  const invite = mail && !member ? await InviteMailRepository.inviteOf(mail) : null;
  const invitedBy = link?.createdBy ?? invite?.invitedBy ?? '';
  if (!member) {
    const problem = link ? WorkspaceRepository.inviteLinkProblem(link) : InviteMailRepository.problem(mail!);
    if (problem) { res.status(410).json({ message: GONE[problem] }); return null; }
    // A collection link whose collection is gone would let someone in to see nothing.
    if ((mail && !invite) || (link?.collectionId && !collection) || !(await WorkspaceRepository.inviterCanGrant(ws, invitedBy))) {
      res.status(410).json({ message: GONE.inviterRemoved }); return null;
    }
  }
  return {
    link, mail, ws, member, otherAccount, invitedBy, collectionName: collection?.name,
    role: (link?.role ?? mail!.role) as string, expiresAt: (link?.expiresAt ?? mail!.expiresAt) as Date,
  };
}
type Resolved = NonNullable<Awaited<ReturnType<typeof resolve>>>;
const collectionPart = (r: Resolved) => (r.collectionName ? { collectionName: r.collectionName } : {});

/** What a signed-in person gets on joining, whichever token brought them. */
function announceJoin(req: AuthRequest, r: Resolved, userId: string, action: string, details: Record<string, unknown>) {
  invalidateCache({ cache: 'role', op: 'delete', key: `${userId}:${r.ws.id}` });
  logAudit(userId, action, { targetType: 'Workspace', targetId: r.ws.id, ip: req.ip, details });
  emitToUser(userId, 'workspace:added', { workspaceId: r.ws.id });
  if (r.mail) emitToUser(userId, 'invites:changed', { workspaceId: r.ws.id }); // the waiting invite is answered
  emitToWorkspace(r.ws.id, 'workspace:members_changed', { workspaceId: r.ws.id });
}

router.get('/:token', limiter, async (req: AuthRequest, res: Response) => {
  try {
    const r = await resolve(req, res);
    if (!r) return;
    if (r.otherAccount) return res.json({ otherAccount: true, sentTo: r.mail!.email });
    return res.json({
      workspaceId: r.ws.id, workspaceName: r.ws.name, role: r.member?.role ?? r.role,
      invitedByName: await inviterName(r.invitedBy), expiresAt: r.expiresAt, alreadyMember: !!r.member, ...collectionPart(r),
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
    if (r.otherAccount) return res.status(403).json({ message: 'This invite is for another email', code: 'OTHER_EMAIL' });
    if (r.member) return res.json({ workspaceId: r.ws.id, role: r.member.role, alreadyMember: true });

    if (r.mail) {
      const { mail } = r;
      try {
        await getSequelize().transaction(async (transaction) => {
          if (!(await InviteMailRepository.consume(mail.id, transaction))) throw new LinkGone();
          if (!(await SqlWorkspaceInvite.destroy({ where: { id: mail.inviteId, role: mail.role }, transaction }))) throw new LinkGone(GONE.inviterRemoved);
          await WorkspaceRepository.addMember(r.ws.id, userId, r.role, r.invitedBy, transaction);
          // Opening the mailed link proves the address, so every collection shared with it is theirs.
          await SqlUser.update({ selfRegistered: false }, { where: { id: userId }, transaction });
          await CollectionRepository.claimEmailEntries(r.ws.id, mail.email, userId, transaction);
        });
      } catch (err) {
        if (err instanceof LinkGone) return res.status(410).json({ message: err.message || GONE.used });
        throw err;
      }
      announceJoin(req, r, userId, 'workspace.invite.accept', { role: r.role, via: 'email' });
      return res.json({ workspaceId: r.ws.id, role: r.role, alreadyMember: false });
    }

    const link = r.link!;
    if (!(await WorkspaceRepository.consumeInviteLink(link.id))) {
      // Lost the race (or it expired / was revoked meanwhile).
      return res.status(410).json({ message: await goneNow(req.params.token) });
    }
    await WorkspaceRepository.addMember(r.ws.id, userId, link.role, link.createdBy);
    await WorkspaceRepository.claimForNewMember(r.ws.id, userId);
    if (link.collectionId) await CollectionRepository.grant(r.ws.id, link.collectionId, userId, link.access!);
    announceJoin(req, r, userId, 'workspace.invite_link.accept', { linkId: link.id, role: link.role });
    return res.json({ workspaceId: r.ws.id, role: link.role, alreadyMember: false });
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
    // Nothing else about the workspace or its people: the visitor has proven nothing but having the link. A mailed
    // token proves the address, so its holder may know the address and whether to sign in instead.
    const mailed = r.mail ? { email: r.mail.email, hasAccount: !!(await UserRepository.findByEmail(r.mail.email)) } : {};
    return res.json({
      workspaceName: r.ws.name, role: r.role, invitedByName: await inviterName(r.invitedBy), expiresAt: r.expiresAt,
      signUp: signUpOn(await SystemConfigRepository.getConfig()), ...collectionPart(r), ...mailed,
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
    const { link, mail, ws, role, invitedBy } = r;
    const config = await SystemConfigRepository.ensure();
    const refuse = (message: string, code?: string) => {
      res.locals.expectedAuthFailure = true;
      return res.status(403).json({ message, code });
    };
    if (!signUpOn(config)) return refuse('Signing up through an invite link is turned off on this server', 'INVITE_SIGNUP_OFF');
    const email = String(req.body.email).toLowerCase();
    // The mailed link is for one address; a new account from it is proven by it.
    if (mail && email !== mail.email) return refuse('This invite was sent to another email');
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
        if (!(link ? await WorkspaceRepository.consumeInviteLink(link.id, transaction) : await InviteMailRepository.consume(mail!.id, transaction))) throw new LinkGone();
        if (!(await WorkspaceRepository.inviterCanGrant(ws, invitedBy, transaction))) throw new LinkGone(GONE.inviterRemoved);
        if (mail && !(await InviteMailRepository.inviteOf(mail, transaction))) throw new LinkGone(GONE.inviterRemoved);
        // selfRegistered: nothing proved the address, so it claims no invite or share that was waiting for it.
        const created = await UserRepository.create({
          name: req.body.name, email, passwordHash, authType: 'password', isSuperAdmin: false, selfRegistered: !mail, lastLoginAt: new Date(),
        }, transaction);
        await createPersonalWorkspace(created, transaction);
        await WorkspaceRepository.addMember(ws.id, created.id, role, invitedBy, transaction);
        // An email invite to this address here is answered by joining. Its collection shares stay unclaimed, unless
        // the mailed link proved the address.
        await SqlWorkspaceInvite.destroy({ where: { workspaceId: ws.id, email }, transaction });
        if (mail) await CollectionRepository.claimEmailEntries(ws.id, email, created.id, transaction);
        else if (link!.collectionId) await CollectionRepository.grant(ws.id, link!.collectionId, created.id, link!.access!, transaction);
        return created;
      });
    } catch (err: any) {
      if (err instanceof LinkGone) return res.status(410).json({ message: err.message || await goneNow(req.params.token as string) });
      if (err?.name === 'SequelizeUniqueConstraintError' && await UserRepository.findByEmail(email)) return taken();
      throw err;
    }

    await logAudit(user.id, 'user.register', { ip: req.ip, details: { email, method: mail ? 'invite-email' : 'invite-link' } });
    await logAudit(user.id, mail ? 'workspace.invite.accept' : 'workspace.invite_link.accept', {
      targetType: 'Workspace', targetId: ws.id, ip: req.ip, details: mail ? { role, via: 'email' } : { linkId: link!.id, role },
    });
    emitToWorkspace(ws.id, 'workspace:members_changed', { workspaceId: ws.id });
    setCookieToken(res, signToken(user.id, config.auth.jwtTtlDays, 0), config.auth.jwtTtlDays);
    return res.status(201).json({
      firstSignIn: true, workspaceId: ws.id, workspaceName: ws.name, role, ...collectionPart(r),
      user: { id: user.id, name: user.name, email: user.email, isSuperAdmin: false },
    });
  } catch (err) {
    noteRouteError(res, err);
    return res.status(500).json({ message: 'Could not create your account' });
  }
});

export default router;
