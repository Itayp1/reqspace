import express from 'express';
import { z } from 'zod';
import { sendInviteMail, mailReply } from '../utils/inviteSender';
import { remapWait } from '../utils/waitConnection';
import { validate, hasNul } from '../middleware/validate';
import { importLocal, importLocalSchema, findLocalImport, ImportLocalError, MAX_LOCAL_IMPORT_BYTES } from '../utils/importLocal';
import * as schemas from '../schemas/workspaces.schemas';
import { Router, Response } from 'express';
import { authenticate, AuthRequest } from '../middleware/auth';
import { requireWorkspaceRole } from '../middleware/rbac';
export type UserRole = 'limited' | 'viewer' | 'editor' | 'owner';
import { WorkspaceRepository, IWorkspaceMemberRecord } from '../repositories/WorkspaceRepository';
import { UserRepository } from '../repositories/UserRepository';
import { EnvironmentRepository } from '../repositories/EnvironmentRepository';
import { v4 as uuidv4 } from 'uuid';
import { writeWorkspaceMembers } from '../db/workspaceMembersSync';
import { SqlWorkspace, SqlUser, SqlCollection, SqlFolder, SqlRequest, SqlWorkspaceScriptHost } from '../db/sql-models';
import { normalizeScriptHost } from '../utils/scriptHosts';
import { CollectionRepository } from '../repositories/CollectionRepository';
import { FolderRepository } from '../repositories/FolderRepository';
import { RequestRepository } from '../repositories/RequestRepository';
import { CascadeRepository } from '../repositories/CascadeRepository';
import { announceForksDetached, detachForksWithoutSourceAccess } from './forks';
import { AuditLogRepository, logAudit } from '../repositories/AuditLogRepository';
import { isValidId } from '../utils/ids';
import { noteRouteError } from '../utils/errorReporter';
import { effectiveRole, visibleCollections } from '../utils/collectionAccess';
import { invalidateCache, emitToWorkspace, emitToUser, revokeWorkspaceAccess, dropNonMemberSockets, emitWorkspaceDeleted } from '../socketUtils';

import { FileRepository, bodyHashes, withoutHashes } from '../repositories/FileRepository';
import { TrashRepository } from '../repositories/TrashRepository';
import { pickEnvSettings } from '../utils/envSettings';

const router = Router();
router.use(authenticate);

const VALID_ROLES: UserRole[] = ['limited', 'viewer', 'editor', 'owner'];
const ROLE_RANK: Record<UserRole, number> = {
  limited: 0, viewer: 1, editor: 2, owner: 3,
};

/** Attach public profile fields to each member for the UI member list. */
async function enrichMembers(members: IWorkspaceMemberRecord[]) {
  // One query per 500 members, and only the public profile columns.
  const ids = [...new Set(members.map(m => String(m.userId)))];
  const byId = new Map<string, { id: string; name: string; email: string; avatar: string | null }>();
  for (let i = 0; i < ids.length; i += 500) {
    const rows = await SqlUser.findAll({ where: { id: ids.slice(i, i + 500) }, attributes: ['id', 'name', 'email', 'avatar'], raw: true }) as any[];
    for (const u of rows) byId.set(String(u.id), u);
  }
  return members.map((m) => {
    const u = byId.get(String(m.userId));
    return { ...m, userId: u ? { _id: u.id, id: u.id, name: u.name, email: u.email, avatar: u.avatar } : m.userId };
  });
}

// ── GET /api/workspaces ─────────────────────────────────────────────────────
router.get('/', async (req: AuthRequest, res: Response) => {
  const userId = String(req.user!._id);
  const workspaces = await WorkspaceRepository.findForUser(userId);
  const result = workspaces.map((ws) => {
    const member = ws.members.find((m) => String(m.userId) === userId);
    return { ...ws, myRole: member?.role ?? (req.user!.isSuperAdmin ? 'owner' : ws.isPublic ? 'viewer' : undefined) };
  });
  return res.json(result);
});

// ── POST /api/workspaces ────────────────────────────────────────────────────
router.post('/', validate(schemas.createWorkspaceSchema), async (req: AuthRequest, res: Response) => {
  const { name, description, isPublic } = req.body;
  if (!name) return res.status(400).json({ message: 'name is required' });

  const user = req.user!;
  const workspace = await WorkspaceRepository.create({
    name,
    description,
    isPublic: isPublic || false,
    ownerId: String(user._id),
  });

  await EnvironmentRepository.upsertGlobal(String(workspace._id), []);

  return res.status(201).json(workspace);
});

// ── GET /api/workspaces/:id ─────────────────────────────────────────────────
/**
 * Members tab (collection-access-spec): what each member sees, for owners only (the names of restricted collections are
 * not for the people who cannot open them). Limited: `seesOnly`; a full member sees every collection, so only `ifLimited`.
 */
async function memberSees(workspaceId: string, members: IWorkspaceMemberRecord[]) {
  const collections = await SqlCollection.findAll({ where: { workspaceId }, attributes: ['id', 'workspaceId', 'name', 'access', 'roles'], order: [['order', 'ASC']], raw: true }) as any[];
  const out = new Map<string, { seesOnly?: string[]; ifLimited?: string[] }>();
  for (const m of members) {
    if (m.role === 'owner') continue;
    const sees = collections.filter((c) => effectiveRole(String(m.userId), m.role, c)).map((c) => c.name);
    if (m.role === 'limited') { out.set(String(m.userId), { seesOnly: sees }); continue; }
    // What "Make limited" would take away (the confirmation lists it).
    const ifLimited = collections.filter((c) => effectiveRole(String(m.userId), m.role, c) && !effectiveRole(String(m.userId), 'limited', c)).map((c) => c.name);
    out.set(String(m.userId), { ifLimited });
  }
  return out;
}

router.get('/:id', requireWorkspaceRole('limited'), async (req: AuthRequest, res: Response) => {
  const workspace = await WorkspaceRepository.findById(req.params.id);
  if (!workspace) return res.status(404).json({ message: 'Workspace not found' });
  // Pending invite emails were typed by an owner; only owners see them.
  const isOwner = req.user!.isSuperAdmin || (req as AuthRequest & { workspaceRole?: UserRole }).workspaceRole === 'owner';
  const invites = isOwner ? await Promise.all((await WorkspaceRepository.listInvites(req.params.id)).map(async ({ invitedBy, ...i }) =>
    ({ ...i, invitedByName: (await UserRepository.findById(invitedBy))?.name ?? 'A workspace owner' }))) : [];
  // Member emails are for members only: a public workspace is readable by everyone, but not its roster's contact details.
  const isMember = req.user!.isSuperAdmin || workspace.members.some(m => String(m.userId) === String(req.user!._id));
  let members: any[] = await enrichMembers(workspace.members);
  if (!isMember) for (const m of members) if (m.userId && typeof m.userId === 'object') delete (m.userId as { email?: string }).email;
  // A limited member has no Members tab (collection-access-spec): the roster is not theirs to read, only their own row.
  if (!req.user!.isSuperAdmin && (req as AuthRequest & { workspaceRole?: UserRole }).workspaceRole === 'limited') {
    members = members.filter((m) => String(typeof m.userId === 'object' ? m.userId?._id : m.userId) === String(req.user!._id));
  }
  if (isOwner) {
    const sees = await memberSees(req.params.id, workspace.members);
    // INVITE-SIGNUP: who joined by a link passed on by hand, so nobody checked that the address is theirs.
    const unproven = new Set((await SqlUser.findAll({
      where: { id: workspace.members.map((m) => String(m.userId)), selfRegistered: true }, attributes: ['id'], raw: true,
    }) as any[]).map((u) => String(u.id)));
    members = members.map((m) => {
      const id = String(typeof m.userId === 'object' ? m.userId._id : m.userId);
      return { ...m, ...sees.get(id), ...(unproven.has(id) ? { emailNotVerified: true } : {}) };
    });
  }
  return res.json({ ...workspace, members, invites });
});

router.get('/:id/activity', requireWorkspaceRole('viewer'), async (req: AuthRequest, res: Response) => {
  try {
    const limit = Math.min(Math.max(parseInt(String(req.query.limit), 10) || 50, 1), 200);
    const skip = Math.max(parseInt(String(req.query.skip), 10) || 0, 0);
    // Entries about a collection the caller cannot open are left out (collection-access-spec).
    // A collection that is gone (in the bin, or purged) shows only when it can be proven the caller could open it:
    // owners see everything; others by the collection's access as it was when it went to the bin.
    const visible = await visibleCollections(req.user!, req.params.id);
    const wsRole = (req as AuthRequest & { workspaceRole?: UserRole }).workspaceRole;
    const all = !!req.user!.isSuperAdmin || wsRole === 'owner';
    const gone = new Map<string, boolean>();
    let bin: any[] | null = null;
    // R4-ACTIVITY-COPY: an entry's collection; an older trash.restore of a collection names it only as its item.
    // ACTIVITY-OLD-RESTORE: an older trash.restore of a request or folder names only the item; its collection is
    // looked up (live, or in the bin). One that cannot be placed stays hidden from non-owners (fail closed).
    const itemCollection = new Map<string, string | null>();
    const oldRestore = (l: any) => {
      const d = l.details && typeof l.details === 'object' ? l.details : null;
      return !!d && l.action === 'trash.restore' && !d.collectionId && (d.itemType === 'request' || d.itemType === 'folder') ? d : null;
    };
    const collectionOf = (l: any): string | null => {
      const d = l.details && typeof l.details === 'object' ? l.details : null;
      if (d?.collectionId) return String(d.collectionId);
      if (oldRestore(l)) return itemCollection.get(String(d.itemId)) ?? null;
      return d && d.itemType === 'collection' && d.itemId ? String(d.itemId) : null;
    };
    const unplaced = (l: any) => !!oldRestore(l) && !collectionOf(l);
    const canSee = (c: string) => visible.names.has(c) ? visible.can(c) : !!gone.get(c);
    // The entries of one batch of rows the caller may see.
    const seenIn = async (raw: any[]) => {
      if (!all) {
        for (const l of raw) {
          const d = oldRestore(l);
          if (!d || !d.itemId || itemCollection.has(String(d.itemId))) continue;
          const id = String(d.itemId);
          const live: any = isValidId(id) ? await (d.itemType === 'request' ? SqlRequest.findByPk(id, { attributes: ['collectionId'], raw: true }) : SqlFolder.findByPk(id, { attributes: ['collectionId'], raw: true })) : null;
          if (live?.collectionId) { itemCollection.set(id, String(live.collectionId)); continue; }
          bin ??= await TrashRepository.list(req.params.id);
          const e = bin.find((x) => x.itemType === d.itemType && String(x.itemId) === id);
          itemCollection.set(id, e?.collectionId ? String(e.collectionId) : null);
        }
      }
      for (const l of raw) {
        const c = collectionOf(l);
        if (all || !c || visible.names.has(c) || gone.has(c)) continue;
        bin ??= await TrashRepository.list(req.params.id);
        const entry = bin.find((e) => e.itemType === 'collection' && String(e.itemId) === c);
        const was = entry ? await TrashRepository.deletedAccess(String(entry._id)) : null;
        gone.set(c, !!was && !!effectiveRole(String(req.user!._id), wsRole, { ...was, workspaceId: req.params.id }));
      }
      return raw.filter((l: any) => {
        const c = collectionOf(l);
        if (all) return true;
        if (!c) return !unplaced(l);
        return canSee(c);
      });
    };
    // R5-ACTIVITY-PAGING: hidden entries are dropped before the page is cut, so a page is full while more exist
    // and `skip` counts the entries the caller sees. Owners see every row: the database does the paging.
    let logs: any[] = [];
    if (all) logs = await AuditLogRepository.list({ targetId: req.params.id }, limit, skip);
    else {
      const batch = Math.max(limit, 100);
      for (let offset = 0, round = 0; logs.length < skip + limit && round < 50; round++) {
        const raw = await AuditLogRepository.list({ targetId: req.params.id }, batch, offset);
        logs.push(...await seenIn(raw as any[]));
        offset += raw.length;
        if (raw.length < batch) break;
      }
      logs = logs.slice(skip, skip + limit);
    }
    // R5-ACTIVITY-DETACHED-LEAK: the collections an environment was taken off are named only if the caller can open them.
    if (!all) {
      logs = logs.map((l: any) => {
        const from = l.details && typeof l.details === 'object' ? l.details.detachedFrom : null;
        return Array.isArray(from) ? { ...l, details: { ...l.details, detachedFrom: from.filter((c: any) => canSee(String(c))) } } : l;
      });
    }
    // EXPLORE-R3-REMOVE-NAME: entries about another member (removed, role changed) name that member too.
    const targetOf = (l: any) => (l.details && typeof l.details === 'object' && l.details.targetUserId && String(l.details.targetUserId) !== String(l.userId) ? String(l.details.targetUserId) : null);
    const userIds = [...new Set([...logs.map(l => String(l.userId)), ...logs.map(targetOf).filter((id): id is string => !!id)])];
    const { SqlUser } = await import('../db/sql-models');
    const users = await SqlUser.findAll({ where: { id: userIds }, attributes: ['id', 'name', 'email'], raw: true });
    const userMap = new Map(users.map((u: any) => [u.id, u]));
    // Emails are for owners and super admins only; everyone else sees names.
    const seeEmails = !!req.user?.isSuperAdmin || (req as AuthRequest & { workspaceRole?: UserRole }).workspaceRole === 'owner';

    const enriched = logs.map(l => {
      const u = userMap.get(String(l.userId));
      const entry: any = { ...l, userId: u ? { _id: u.id, name: u.name, email: seeEmails ? u.email : undefined } : l.userId };
      const targetId = targetOf(l);
      const target: any = targetId ? userMap.get(targetId) : undefined;
      if (target) entry.details = { ...entry.details, memberName: target.name };
      if (!seeEmails) delete entry.ip; // viewers (and everyone on a public workspace) never see members' IP addresses
      if (!seeEmails && entry.details && typeof entry.details === 'object') {
        const { email: _email, ...details } = entry.details;
        entry.details = details;
      }
      return entry;
    });
    res.json(enriched);
  } catch (err) {
    noteRouteError(res, err);
    res.status(500).json({ message: 'Error fetching activity' });
  }
});

// ── PUT /api/workspaces/:id ─────────────────────────────────────────────────
router.put('/:id', validate(schemas.updateWorkspaceSchema), requireWorkspaceRole('owner'), async (req: AuthRequest, res: Response) => {
  const { name, description, isPublic } = req.body;
  // Allowlist writable fields — never spread req.body into the update (CR#7).
  const patch: { name?: string; description?: string; isPublic?: boolean } = {};
  if (name !== undefined) patch.name = name;
  if (description !== undefined) patch.description = description;
  if (isPublic !== undefined) patch.isPublic = isPublic;
  const workspace = await WorkspaceRepository.update(req.params.id, patch);
  if (!workspace) return res.status(404).json({ message: 'Workspace not found' });
  // Public visibility changes who may access the workspace — drop cached roles.
  if (patch.isPublic !== undefined) invalidateCache({ cache: 'role', op: 'suffix', key: `:${req.params.id}` });
  if (patch.isPublic === false) {
    await dropNonMemberSockets(req.params.id, workspace.members.map(m => String(m.userId)));
    await detachForksWithoutSourceAccess(req.params.id);
  }
  logAudit(String(req.user!._id), 'workspace.update', {
    targetType: 'Workspace', targetId: req.params.id, ip: req.ip, details: patch,
  });
  emitToWorkspace(req.params.id, 'workspace:updated', {
    _id: workspace._id, name: workspace.name, description: workspace.description, isPublic: workspace.isPublic,
  });
  return res.json(workspace);
});

// ── POST /api/workspaces/:id/duplicate ──────────────────────────────────────
// Everything is included unless the caller opts out. Members and per-collection
// roles are copied together: roles reference members, so they follow that flag.
// Moves what a guest made in the browser into this workspace (one transaction; the same migration id again returns the first answer).
// Its own body limit, read only after authentication and the editor check.
const localImportBody = express.json({ limit: MAX_LOCAL_IMPORT_BYTES });
router.post('/:id/import-local', requireWorkspaceRole('editor'), localImportBody, (req, res, next) => (hasNul(req.body) ? res.status(400).json({ message: 'Invalid characters in request body' }) : next()), validate(importLocalSchema), async (req: AuthRequest, res: Response) => {
  const userId = String(req.user!._id || req.user!.id);
  const workspaceId = req.params.id;
  try {
    const first = await findLocalImport(req.body.migrationId, userId, workspaceId);
    if (first) return res.json(first);
    const result = await importLocal(userId, workspaceId, req.body);
    logAudit(userId, 'workspace.import-local', { targetType: 'Workspace', targetId: workspaceId, details: result.counts }).catch(() => {});
    return res.status(201).json(result);
  } catch (err) {
    if (err instanceof ImportLocalError) return res.status(err.status).json({ message: err.message });
    // Two requests with one migration id at once: the one that lost reads the winner's answer.
    const again = await findLocalImport(req.body.migrationId, userId, workspaceId).catch(() => null);
    if (again) return res.json(again);
    noteRouteError(res, err);
    return res.status(500).json({ message: 'Moving the local work failed' });
  }
});

router.post('/:id/duplicate', validate(schemas.duplicateWorkspaceSchema), requireWorkspaceRole('owner'), async (req: AuthRequest, res: Response) => {
  try {
    const { name, includeCollections = true, includeEnvironments = true, includeSecretValues = true, includeMembers = true } = req.body;
    const src = await WorkspaceRepository.findById(req.params.id);
    if (!src) return res.status(404).json({ message: 'Workspace not found' });
    const userId = String(req.user!._id);

    const copyId = uuidv4();
    const members: IWorkspaceMemberRecord[] = includeMembers && !src.isPersonal
      ? [
          { userId, role: 'owner', joinedAt: new Date() },
          ...src.members.filter((m) => String(m.userId) !== userId).map((m) => ({ userId: String(m.userId), role: m.role, joinedAt: new Date(), invitedBy: userId })),
        ]
      : [{ userId, role: 'owner', joinedAt: new Date() }];
    const memberIds = new Set(members.map((m) => String(m.userId)));
    const scrub = (vars: any[]) => (includeSecretValues ? vars : (vars || []).map((v) => (v.type === 'secret' ? { ...v, value: '' } : v)));

    // Rows are built first (ids are ours) and written in one transaction: all or nothing.
    const globals = includeEnvironments ? await EnvironmentRepository.findGlobal(req.params.id) : null;
    const envRows = includeEnvironments
      ? (await EnvironmentRepository.findByWorkspace(req.params.id)).map((e) => ({ id: uuidv4(), from: String(e._id), workspaceId: copyId, name: e.name, variables: scrub(e.variables), ...pickEnvSettings(e), createdBy: userId }))
      : [];
    // The copies of the environments stay attached to the copies of the collections.
    const envCopy = new Map(envRows.map((e) => [e.from, e.id]));
    const colRows: any[] = [], folderRows: any[] = [], reqRows: any[] = [];
    const requestCopy = new Map<string, string>(); // source request -> its copy
    if (includeCollections) {
      for (const c of await CollectionRepository.findByWorkspace(req.params.id)) {
        const colId = uuidv4();
        colRows.push({
          id: colId, workspaceId: copyId, name: c.name, description: c.description || '', variables: JSON.stringify(scrub(c.variables)),
          auth: JSON.stringify(c.auth || { type: 'none' }), preRequestScript: c.preRequestScript || '', testScript: c.testScript || '',
          roles: JSON.stringify(includeMembers ? (c.roles || []).filter((r: any) => memberIds.has(String(r.userId))) : []),
          environmentIds: JSON.stringify((c.environmentIds ?? []).map((id) => envCopy.get(id)).filter(Boolean)),
          order: c.order ?? 0, createdBy: userId,
        });
        const folderIds = new Map<string, string>();
        // Parents before children, at any depth.
        for (let pending = await FolderRepository.findByCollection(c._id); pending.length;) {
          const ready = pending.filter((f) => !f.parentFolderId || folderIds.has(f.parentFolderId));
          if (!ready.length) break; // orphaned parent reference: skip the rest rather than loop forever
          for (const f of ready) {
            const id = uuidv4();
            folderIds.set(f._id, id);
            folderRows.push({
              id, collectionId: colId, parentFolderId: f.parentFolderId ? folderIds.get(f.parentFolderId)! : null, name: f.name,
              description: f.description || '', auth: JSON.stringify(f.auth || { type: 'inherit' }),
              preRequestScript: f.preRequestScript || '', testScript: f.testScript || '', order: f.order ?? 0,
            });
          }
          pending = pending.filter((f) => !ready.includes(f));
        }
        for (const r of await RequestRepository.findByCollection(c._id)) {
          const id = uuidv4();
          requestCopy.set(String(r._id), id);
          reqRows.push({
            id, collectionId: colId, folderId: r.folderId ? (folderIds.get(r.folderId) ?? null) : null,
            name: r.name, method: r.method, url: r.url, params: JSON.stringify(r.params || []), headers: JSON.stringify(r.headers || []),
            auth: JSON.stringify(r.auth || { type: 'none' }), body: JSON.stringify(r.body || { mode: 'none' }), settings: JSON.stringify(r.settings || {}),
            comments: '[]', preRequestScript: r.preRequestScript || '', testScript: r.testScript || '', description: r.description || '',
            order: r.order ?? 0, createdBy: userId,
          });
        }
      }
    }

    // A wait for a Kafka message points at the copy of its connection.
    for (const r of reqRows) r.settings = JSON.stringify(remapWait(JSON.parse(r.settings), requestCopy));

    await SqlWorkspace.sequelize!.transaction(async (t) => {
      await SqlWorkspace.create({
        id: copyId, name, description: src.description || '', ownerId: userId,
        isPublic: includeMembers && src.isPublic, isPersonal: false,
      } as any, { transaction: t });
      await writeWorkspaceMembers(copyId, members, t);
      // Through the repository, which copies the files of file variables along.
      await EnvironmentRepository.upsertGlobal(copyId, globals ? scrub(globals.variables) : [], undefined, { transaction: t, from: req.params.id });
      for (const { from: _from, ...e } of envRows) await EnvironmentRepository.create(e, { transaction: t, from: req.params.id });
      await SqlCollection.bulkCreate(colRows, { transaction: t });
      await SqlFolder.bulkCreate(folderRows, { transaction: t });
      // Attached files come along; what does not fit the quota stays as a row marked not saved.
      const bodies = reqRows.map((r) => JSON.parse(r.body));
      const missing = await FileRepository.carry(req.params.id, copyId, bodies.flatMap(bodyHashes), t);
      reqRows.forEach((r, i) => { r.body = JSON.stringify(withoutHashes(bodies[i], missing)); });
      await SqlRequest.bulkCreate(reqRows, { transaction: t });
      for (const r of reqRows) {
        const body = JSON.parse(r.body);
        if (bodyHashes(body).length) await FileRepository.setRefs(copyId, 'request', r.id, body, t);
      }
    });
    const copy = await WorkspaceRepository.findById(copyId);

    logAudit(userId, 'workspace.duplicate', { targetType: 'Workspace', targetId: copyId, ip: req.ip, details: { sourceId: req.params.id, name } });
    // Live-update every added member's workspace list (including the creator's other tabs).
    for (const m of members) emitToUser(String(m.userId), 'workspace:added', { workspaceId: copyId });
    return res.status(201).json({ ...copy, members });
  } catch (err) {
    noteRouteError(res, err);
    return res.status(500).json({ message: 'Error duplicating workspace' });
  }
});

// ── DELETE /api/workspaces/:id ──────────────────────────────────────────────
router.delete('/:id', requireWorkspaceRole('owner'), async (req: AuthRequest, res: Response) => {
  const workspace = await WorkspaceRepository.findById(req.params.id);
  if (!workspace) return res.status(404).json({ message: 'Workspace not found' });
  if (workspace.isPersonal) return res.status(409).json({ message: 'A personal workspace cannot be deleted' });
  // Everything inside goes too: collections, folders, requests, environments,
  // globals, local variables, history, share links. Only the collections used
  // to be removed, which orphaned the rest.
  const memberIdsBefore = workspace.members.map(m => String(m.userId));
  // Forks of its collections in other workspaces are kept and detached (FORK-DETACH).
  const detachedForks = await CascadeRepository.deleteWorkspaceTree(req.params.id);
  invalidateCache({ cache: 'role', op: 'suffix', key: `:${req.params.id}` });
  await announceForksDetached(detachedForks, 'source-deleted');
  logAudit(String(req.user!._id), 'workspace.delete', {
    targetType: 'Workspace', targetId: req.params.id, ip: req.ip, details: { name: workspace.name },
  });
  emitWorkspaceDeleted({ id: req.params.id, name: workspace.name, isPublic: workspace.isPublic, memberIds: memberIdsBefore });
  return res.json({ message: 'Workspace deleted' });
});

// ── POST /api/workspaces/:id/members – Invite ───────────────────────────────
router.post(
    '/:id/members',
    validate(schemas.addWorkspaceMemberSchema),
  requireWorkspaceRole('owner'),
  async (req: AuthRequest, res: Response) => {
    const { email, role } = req.body;
    if (!email || !role || !VALID_ROLES.includes(role)) {
      return res.status(400).json({ message: 'User identifier and valid role required' });
    }

    const workspace = await WorkspaceRepository.findById(req.params.id);
    if (!workspace) return res.status(404).json({ message: 'Workspace not found' });

    // Inviting admin cannot assign role >= own role (unless owner / superadmin)
    const inviterMember = workspace.members.find(
      (m) => String(m.userId) === String(req.user!._id)
    );
    const inviterRole = (inviterMember?.role ?? 'viewer') as UserRole;
    if (!req.user?.isSuperAdmin && ROLE_RANK[role as UserRole] >= ROLE_RANK[inviterRole] && inviterRole !== 'owner') {
      return res.status(403).json({ message: 'Cannot assign role equal or higher than your own' });
    }

    // Every invite waits for the person to accept (routes/invites.ts), whoever sends it, and the reply is the same
    // whether or not the email has an account.
    const normalized = String(email);
    const existing = await UserRepository.findByEmail(normalized);
    if (existing && workspace.members.some((m) => String(m.userId) === String(existing._id))) {
      return res.status(409).json({ message: 'User already a member' });
    }

    await WorkspaceRepository.upsertInvite(req.params.id, normalized, role, String(req.user!._id));
    logAudit(String(req.user!._id), 'workspace.member.invite', {
      targetType: 'Workspace', targetId: req.params.id, ip: req.ip,
      details: { email: normalized, role },
    });
    // Someone signed in now sees the invite at once.
    if (existing && await WorkspaceRepository.maySignalInvite(existing, String(req.user!._id))) emitToUser(String(existing._id), 'invites:changed', { workspaceId: req.params.id });
    emitToWorkspace(req.params.id, 'workspace:members_changed', { workspaceId: req.params.id });

    const mailed = await sendInviteMail({ workspaceId: req.params.id, email: normalized, by: String(req.user!._id), ip: req.ip });
    return res.status(201).json({ message: 'Invite saved', invite: { email: normalized, role }, ...mailReply(mailed) });
  }
);

// ── DELETE /api/workspaces/:id/invites/:email – Cancel a pending invite ─────
router.delete('/:id/invites/:email', requireWorkspaceRole('owner'), async (req: AuthRequest, res: Response) => {
  const email = String(req.params.email).toLowerCase();
  if (!(await WorkspaceRepository.deleteInvite(req.params.id, email))) {
    return res.status(404).json({ message: 'Invite not found' });
  }
  // The collections shared with that email stop listing it (collection access).
  await CollectionRepository.dropFromLists(req.params.id, { email });
  const invitee = await UserRepository.findByEmail(email);
  if (invitee && await WorkspaceRepository.maySignalInvite(invitee, String(req.user!._id))) emitToUser(String(invitee._id), 'invites:changed', { workspaceId: req.params.id });
  emitToWorkspace(req.params.id, 'workspace:members_changed', { workspaceId: req.params.id });
  logAudit(String(req.user!._id), 'workspace.invite.cancel', {
    targetType: 'Workspace', targetId: req.params.id, ip: req.ip, details: { email },
  });
  return res.json({ message: 'Invite cancelled' });
});

// ── Send again: a new invite email for a waiting invite (the old link stops working) ──
router.post('/:id/invites/:email/resend', validate(z.any()), requireWorkspaceRole('owner'), async (req: AuthRequest, res: Response) => {
  const workspaceId = req.params.id;
  const email = String(req.params.email).toLowerCase();
  const by = String(req.user!._id);
  const invite = (await WorkspaceRepository.listInvites(workspaceId)).find((i) => i.email === email);
  if (!invite) return res.status(404).json({ message: 'Invite not found' });
  // A re-sent invite counts as new, and as sent by whoever re-sends it (SEC15).
  await WorkspaceRepository.upsertInvite(workspaceId, email, invite.role, by);
  const invitee = await UserRepository.findByEmail(email);
  if (invitee && await WorkspaceRepository.maySignalInvite(invitee, by)) emitToUser(String(invitee._id), 'invites:changed', { workspaceId });
  emitToWorkspace(workspaceId, 'workspace:members_changed', { workspaceId });
  return res.json(mailReply(await sendInviteMail({ workspaceId, email, by, ip: req.ip })));
});

// ── Invite links (owner only) ───────────────────────────────────────────────
router.post('/:id/invite-links', validate(schemas.createInviteLinkSchema), requireWorkspaceRole('owner'), async (req: AuthRequest, res: Response) => {
  const workspace = await WorkspaceRepository.findById(req.params.id);
  if (!workspace) return res.status(404).json({ message: 'Workspace not found' });
  const { collectionId } = req.body;
  if (collectionId && !(await SqlCollection.findOne({ where: { id: collectionId, workspaceId: req.params.id }, attributes: ['id'] }))) {
    return res.status(404).json({ message: 'Collection not found' });
  }
  const { token, link } = await WorkspaceRepository.createInviteLink(req.params.id, String(req.user!._id), req.body);
  logAudit(String(req.user!._id), 'workspace.invite_link.create', {
    targetType: 'Workspace', targetId: req.params.id, ip: req.ip,
    details: { linkId: link.id, role: link.role, singleUse: link.singleUse, expiresAt: link.expiresAt },
  });
  return res.status(201).json({ link: { id: link.id, role: link.role, singleUse: link.singleUse, expiresAt: link.expiresAt, useCount: 0 }, token });
});

router.get('/:id/invite-links', requireWorkspaceRole('owner'), async (req: AuthRequest, res: Response) => {
  const links = await WorkspaceRepository.listActiveInviteLinks(req.params.id);
  const ids = links.map((l) => l.collectionId).filter(Boolean) as string[];
  const names = new Map((ids.length ? await SqlCollection.findAll({ where: { id: ids }, attributes: ['id', 'name'], raw: true }) as any[] : []).map((c) => [String(c.id), c.name]));
  return res.json(links.map(l => ({
    id: l.id, role: l.role, singleUse: l.singleUse, expiresAt: l.expiresAt, useCount: l.useCount,
    ...(l.collectionId ? { collectionName: names.get(l.collectionId) ?? 'a deleted collection' } : {}),
  })));
});

router.delete('/:id/invite-links/:linkId', requireWorkspaceRole('owner'), async (req: AuthRequest, res: Response) => {
  if (!isValidId(req.params.linkId) || !(await WorkspaceRepository.revokeInviteLink(req.params.id, req.params.linkId))) {
    return res.status(404).json({ message: 'Invite link not found' });
  }
  logAudit(String(req.user!._id), 'workspace.invite_link.revoke', {
    targetType: 'Workspace', targetId: req.params.id, ip: req.ip, details: { linkId: req.params.linkId },
  });
  return res.json({ message: 'Invite link revoked' });
});

// ── Script allowed hosts (docs/plans/script-allowed-hosts-spec.md) ───────────
const MAX_SCRIPT_HOSTS = 500;

async function scriptHostRows(workspaceId: string) {
  const rows = await SqlWorkspaceScriptHost.findAll({ where: { workspaceId }, order: [['createdAt', 'ASC']], raw: true }) as any[];
  const ids = [...new Set(rows.map((r) => r.addedBy).filter(Boolean))] as string[];
  const users = ids.length ? await SqlUser.findAll({ where: { id: ids }, attributes: ['id', 'name'], raw: true }) as any[] : [];
  const byId = new Map(users.map((u) => [String(u.id), u.name]));
  return rows.map((r) => ({ id: r.id, host: r.host, source: r.source, addedBy: r.addedBy ? { id: r.addedBy, name: byId.get(String(r.addedBy)) ?? null } : null, addedAt: r.createdAt }));
}

router.get('/:id/script-hosts', requireWorkspaceRole('limited'), async (req: AuthRequest, res: Response) => {
  return res.json(await scriptHostRows(req.params.id));
});

// Owners only: the list says where other members' scripts may send without asking, and editors write those scripts.
router.post('/:id/script-hosts', validate(schemas.addScriptHostSchema), requireWorkspaceRole('owner'), async (req: AuthRequest, res: Response) => {
  const parsed = normalizeScriptHost(req.body.host);
  if ('error' in parsed) return res.status(400).json({ message: parsed.error });
  const workspaceId = req.params.id;
  if (await SqlWorkspaceScriptHost.count({ where: { workspaceId } }) >= MAX_SCRIPT_HOSTS) {
    return res.status(400).json({ message: `A workspace can allow up to ${MAX_SCRIPT_HOSTS} script hosts` });
  }
  const existing = await SqlWorkspaceScriptHost.findOne({ where: { workspaceId, host: parsed.host } });
  if (existing) return res.status(409).json({ message: `${parsed.host} is already in the list` });
  const row = await SqlWorkspaceScriptHost.create({ workspaceId, host: parsed.host, addedBy: String(req.user!._id), source: req.body.source ?? 'manual' });
  logAudit(String(req.user!._id), 'workspace.script-host.add', { targetType: 'Workspace', targetId: workspaceId, ip: req.ip, details: { host: parsed.host, source: row.source } });
  emitToWorkspace(workspaceId, 'workspace:script-hosts', { workspaceId });
  const added = (await scriptHostRows(workspaceId)).find((r) => r.id === row.id);
  return res.status(201).json(added);
});

router.delete('/:id/script-hosts/:hostId', requireWorkspaceRole('editor'), async (req: AuthRequest, res: Response) => {
  const workspaceId = req.params.id;
  const row = isValidId(req.params.hostId) ? await SqlWorkspaceScriptHost.findOne({ where: { id: req.params.hostId, workspaceId } }) : null;
  if (!row) return res.status(404).json({ message: 'Host not found' });
  await row.destroy();
  logAudit(String(req.user!._id), 'workspace.script-host.remove', { targetType: 'Workspace', targetId: workspaceId, ip: req.ip, details: { host: row.host } });
  emitToWorkspace(workspaceId, 'workspace:script-hosts', { workspaceId });
  return res.json({ message: 'Host removed' });
});

// ── PUT /api/workspaces/:id/members/:userId – Change role ───────────────────
router.put(
    '/:id/members/:userId',
    validate(schemas.updateWorkspaceMemberSchema),
  requireWorkspaceRole('owner'),
  async (req: AuthRequest, res: Response) => {
    const { role } = req.body;
    if (!role || !VALID_ROLES.includes(role)) {
      return res.status(400).json({ message: 'Valid role required' });
    }

    const workspace = await WorkspaceRepository.findById(req.params.id);
    if (!workspace) return res.status(404).json({ message: 'Workspace not found' });

    const member = workspace.members.find((m) => String(m.userId) === req.params.userId);
    if (!member) return res.status(404).json({ message: 'Member not found' });

    const editorMember = workspace.members.find(
      (m) => String(m.userId) === String(req.user!._id)
    );
    const editorRole = (editorMember?.role ?? 'viewer') as UserRole;
    if (member.role === 'owner' && editorRole !== 'owner' && !req.user?.isSuperAdmin) {
      return res.status(403).json({ message: 'Cannot change owner role' });
    }

    // B5.3 — prevent demoting the last owner, which would leave the workspace
    // without any active owner.
    if (member.role === 'owner' && role !== 'owner') {
      const ownerCount = workspace.members.filter((m) => m.role === 'owner').length;
      if (ownerCount <= 1) {
        return res.status(409).json({ message: 'Cannot demote the last owner' });
      }
    }

    await WorkspaceRepository.setMemberRole(req.params.id, req.params.userId, role);
    invalidateCache({ cache: 'role', op: 'delete', key: `${req.params.userId}:${req.params.id}` });
    logAudit(String(req.user!._id), 'workspace.member.role_change', {
      targetType: 'Workspace', targetId: req.params.id, ip: req.ip,
      details: { targetUserId: req.params.userId, oldRole: member.role, newRole: role },
    });

    // The member's open tabs switch to the new permissions without a reload.
    emitToUser(req.params.userId, 'workspace:role_changed', { workspaceId: req.params.id, role });
    // EXPLORE-R3-MEMBERS-LIVE: other members' open Members lists show the new role.
    emitToWorkspace(req.params.id, 'workspace:members_changed', { workspaceId: req.params.id });

    return res.json({ message: 'Role updated', userId: req.params.userId, role });
  }
);

// ── DELETE /api/workspaces/:id/members/:userId – Remove ─────────────────────
router.delete(
  '/:id/members/:userId',
  // Owners may remove anyone; any member (incl. editor/viewer/limited) may remove
  // themselves ("Leave workspace") — enforced in the handler.
  requireWorkspaceRole('limited'),
  async (req: AuthRequest, res: Response) => {
    const isSelf = String(req.user!._id) === req.params.userId;
    if (!isSelf && (req as AuthRequest & { workspaceRole?: UserRole }).workspaceRole !== 'owner' && !req.user?.isSuperAdmin) {
      return res.status(403).json({ message: 'Requires owner role' });
    }
    const workspace = await WorkspaceRepository.findById(req.params.id);
    if (!workspace) return res.status(404).json({ message: 'Workspace not found' });

    const member = workspace.members.find((m) => String(m.userId) === req.params.userId);
    if (!member) return res.status(404).json({ message: 'Member not found' });
    if (member.role === 'owner') {
      // Removing an owner is only allowed if there's another owner remaining.
      const ownerCount = workspace.members.filter((m) => m.role === 'owner').length;
      if (ownerCount <= 1) {
        return res.status(409).json({ message: 'Cannot remove the last owner' });
      }
    }

    await WorkspaceRepository.removeMember(req.params.id, req.params.userId);
    // Out of every collection's people list too: coming back later starts from the role they are given then.
    await CollectionRepository.dropFromLists(req.params.id, { userId: req.params.userId });
    invalidateCache({ cache: 'role', op: 'delete', key: `${req.params.userId}:${req.params.id}` });
    logAudit(String(req.user!._id), isSelf ? 'workspace.member.leave' : 'workspace.member.remove', {
      targetType: 'Workspace', targetId: req.params.id, ip: req.ip,
      details: { targetUserId: req.params.userId, role: member.role },
    });
    revokeWorkspaceAccess(req.params.userId, req.params.id);
    // Their forks of this workspace's collections stay, detached, unless they can still read it (public).
    await detachForksWithoutSourceAccess(req.params.id);
    // EXPLORE-R2-RELINK: a link is not tied to one person, so a removed member could come back through any open one.
    const linksRevoked = isSelf ? 0 : await WorkspaceRepository.revokeAllInviteLinks(req.params.id);
    // EXPLORE-R3-MEMBERS-LIVE: every removal and leave reaches the open Members lists (also the revoked links).
    emitToWorkspace(req.params.id, 'workspace:members_changed', { workspaceId: req.params.id });

    return res.json({ message: 'Member removed', linksRevoked });
  }
);

export default router;
