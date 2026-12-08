import { Op, Transaction, WhereOptions } from 'sequelize';
import {
  SqlUser,
  SqlWorkspace,
  SqlWorkspaceMember,
  SqlCollection,
  SqlFolder,
  SqlRequest,
  SqlEnvironment,
  SqlGlobalEnvironment,
  SqlHistory,
  SqlLocalVariable,
  SqlUserProfileVariable,
  SqlSharedLink,
  SqlWorkspaceInvite,
  SqlWorkspaceInviteLink,
  SqlCollectionFork,
  SqlAccessToken,
} from '../db/sql-models';
import { getSequelize } from '../db/sequelize';
import { CascadeRepository } from './CascadeRepository';
import { writeWorkspaceMembers, readWorkspaceMembers } from '../db/workspaceMembersSync';

/**
 * Deleting a user account. `planUserDeletion` decides what happens to every
 * workspace the user touches; the preview endpoint shows that plan, and the
 * delete recomputes it inside its own transaction, so the client's choices are
 * only ever checked against what is true at the moment of deletion.
 */

interface Member { userId: string; role: string; joinedAt?: string; invitedBy?: string }

interface WorkspaceSummary { _id: string; name: string; isPersonal: boolean; isPublic: boolean }

export interface ContentCounts {
  collections: number;
  folders: number;
  requests: number;
  environments: number;
  globalVariables: number;
}

/** Sole-member workspace with content: the admin chooses to take it over or lose it. */
export interface SoloWorkspace extends WorkspaceSummary {
  counts: ContentCounts;
  collectionNames: string[];
  environmentNames: string[];
}

/** Workspace with other members: ownership passes to one of them. */
export interface HandoverWorkspace extends WorkspaceSummary {
  otherMemberCount: number;
  newOwner: { _id: string; name: string; email: string; currentRole: string; status: string };
}

export interface UserDeletionPlan {
  decide: SoloWorkspace[];
  handover: HandoverWorkspace[];
  empty: WorkspaceSummary[];
  /** Workspaces the user belongs to without owning them: only the membership goes. */
  memberships: WorkspaceSummary[];
}

export interface UserDeletionChoices {
  transferWorkspaceIds?: string[];
  deleteWorkspaceIds?: string[];
}

export interface UserDeletionResult {
  deleted: Array<{ _id: string; name: string; reason: 'chosen' | 'empty' }>;
  transferred: Array<{ _id: string; name: string }>;
  handedOver: Array<{ _id: string; name: string; newOwnerId: string; newOwnerEmail: string; previousRole: string }>;
  membershipsRemoved: string[];
}

export class UserDeletionError extends Error {
  constructor(public status: 400 | 409, public code: string, message: string, public plan?: UserDeletionPlan) {
    super(message);
  }
}

const NAME_SAMPLE = 5;
const ROLE_PRIORITY: Record<string, number> = { owner: 3, editor: 2, viewer: 1 };

function parseJsonArray(raw: unknown): any[] {
  try {
    const value = typeof raw === 'string' ? JSON.parse(raw || '[]') : raw;
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

const joinTime = (m: Member) => {
  const t = m.joinedAt ? new Date(m.joinedAt).getTime() : NaN;
  return Number.isNaN(t) ? Number.MAX_SAFE_INTEGER : t;
};

/** Owners before editors before viewers; the longest-standing member wins a tie. */
function pickNewOwner(candidates: Member[]): Member {
  return [...candidates].sort((a, b) =>
    (ROLE_PRIORITY[b.role] ?? 0) - (ROLE_PRIORITY[a.role] ?? 0) || joinTime(a) - joinTime(b))[0];
}

/** Blank rows left by the variable editor are not content; anything unreadable is, to be safe. */
function countVariables(raw: string | undefined): number {
  if (!raw) return 0;
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return 1; }
  if (!Array.isArray(value)) return 1;
  return value.filter((v: any) => v && [v.key, v.value, v.initialValue, v.currentValue].some(x => x !== undefined && x !== null && String(x) !== '')).length;
}

async function describeContent(workspaceId: string, transaction?: Transaction) {
  const collections = await SqlCollection.findAll({ where: { workspaceId }, attributes: ['id', 'name'], order: [['order', 'ASC']], raw: true, transaction }) as unknown as Array<{ id: string; name: string }>;
  const environments = await SqlEnvironment.findAll({ where: { workspaceId }, attributes: ['id', 'name'], order: [['createdAt', 'ASC']], raw: true, transaction }) as unknown as Array<{ id: string; name: string }>;
  const global = await SqlGlobalEnvironment.findOne({ where: { workspaceId }, attributes: ['variables'], raw: true, transaction }) as unknown as { variables: string } | null;
  const inCollections = { collectionId: { [Op.in]: collections.map(c => c.id) } };
  const counts: ContentCounts = {
    collections: collections.length,
    folders: collections.length ? await SqlFolder.count({ where: inCollections, transaction }) : 0,
    requests: collections.length ? await SqlRequest.count({ where: inCollections, transaction }) : 0,
    environments: environments.length,
    globalVariables: countVariables(global?.variables),
  };
  return {
    counts,
    collectionNames: collections.slice(0, NAME_SAMPLE).map(c => c.name),
    environmentNames: environments.slice(0, NAME_SAMPLE).map(e => e.name),
  };
}

export async function planUserDeletion(userId: string, transaction?: Transaction): Promise<UserDeletionPlan> {
  const mine = await SqlWorkspaceMember.findAll({ where: { userId }, attributes: ['workspaceId'], raw: true, transaction });
  const rows = await SqlWorkspace.findAll({
    where: { [Op.or]: [{ ownerId: userId }, ...(mine.length ? [{ id: mine.map(m => m.workspaceId) }] : [])] },
    order: [['isPersonal', 'DESC'], ['name', 'ASC'], ['id', 'ASC']],
    transaction,
  });
  const memberMap = await readWorkspaceMembers(rows.map(w => w.id), transaction);
  const workspaces = rows.map(w => ({ w, members: memberMap.get(w.id)!.map(m => ({ ...m, joinedAt: new Date(m.joinedAt).toISOString() })) as Member[] }));

  // A member entry whose account no longer exists cannot inherit anything.
  const memberIds = [...new Set(workspaces.flatMap(x => x.members.map(m => String(m.userId))))].filter(id => id !== userId);
  const users = memberIds.length
    ? await SqlUser.findAll({ where: { id: { [Op.in]: memberIds } }, attributes: ['id', 'name', 'email', 'status'], raw: true, transaction }) as unknown as Array<{ id: string; name: string; email: string; status: string }>
    : [];
  const userById = new Map(users.map(u => [String(u.id), u]));

  const plan: UserDeletionPlan = { decide: [], handover: [], empty: [], memberships: [] };
  for (const { w, members } of workspaces) {
    const self = members.find(m => String(m.userId) === userId);
    const others = members.filter(m => String(m.userId) !== userId && userById.has(String(m.userId)));
    // The only member holding the owner role owns the workspace too, whatever ownerId
    // says: dropping just their membership would leave nobody able to manage it.
    const owns = w.ownerId === userId || (self?.role === 'owner' && !others.some(m => m.role === 'owner'));
    const summary: WorkspaceSummary = { _id: w.id, name: w.name, isPersonal: !!w.isPersonal, isPublic: !!w.isPublic };
    if (!owns) {
      if (self) plan.memberships.push(summary);
    } else if (others.length) {
      const next = pickNewOwner(others);
      const u = userById.get(String(next.userId))!;
      plan.handover.push({
        ...summary,
        otherMemberCount: new Set(others.map(m => String(m.userId))).size,
        newOwner: { _id: String(u.id), name: u.name, email: u.email, currentRole: next.role, status: u.status },
      });
    } else {
      const content = await describeContent(w.id, transaction);
      if (Object.values(content.counts).some(n => n > 0)) plan.decide.push({ ...summary, ...content });
      else plan.empty.push(summary);
    }
  }
  return plan;
}

/**
 * Every workspace in `plan.decide` must be named in exactly one of the two lists.
 * Naming the deletions too means a workspace that gained content (or lost its
 * last other member) after the admin looked is never deleted unseen.
 */
function checkChoices(plan: UserDeletionPlan, choices: UserDeletionChoices): Set<string> {
  const transfer = new Set(choices.transferWorkspaceIds ?? []);
  const remove = new Set(choices.deleteWorkspaceIds ?? []);
  if ([...transfer].some(id => remove.has(id))) {
    throw new UserDeletionError(400, 'INVALID_WORKSPACE_CHOICE', 'A workspace cannot be both transferred and deleted');
  }
  const decidable = new Set(plan.decide.map(w => w._id));
  const owned = new Set([...plan.handover, ...plan.empty].map(w => w._id));
  const named = [...transfer, ...remove];
  if (named.some(id => !decidable.has(id) && !owned.has(id))) {
    throw new UserDeletionError(400, 'INVALID_WORKSPACE_CHOICE', 'A selected workspace is not owned by this user');
  }
  if (named.some(id => owned.has(id)) || plan.decide.some(w => !transfer.has(w._id) && !remove.has(w._id))) {
    throw new UserDeletionError(409, 'WORKSPACE_DECISION_REQUIRED',
      'Choose what happens to each workspace only this user is in. Review the list and confirm again.', plan);
  }
  return transfer;
}

/** Makes `newOwnerId` the owner of a workspace the deleted user owned. */
async function reassignWorkspace(workspaceId: string, userId: string, newOwnerId: string, transaction: Transaction) {
  const w = (await SqlWorkspace.findByPk(workspaceId, { transaction }))!;
  const members = ((await readWorkspaceMembers([workspaceId], transaction)).get(workspaceId) ?? [])
    .map(m => ({ ...m, joinedAt: new Date(m.joinedAt).toISOString() }) as Member).filter(m => String(m.userId) !== userId);
  const next = members.some(m => String(m.userId) === newOwnerId)
    ? members.map(m => (String(m.userId) === newOwnerId ? { ...m, role: 'owner' } : m))
    : [...members, { userId: newOwnerId, role: 'owner', joinedAt: new Date().toISOString(), invitedBy: newOwnerId }];
  await w.update({
    ownerId: newOwnerId,
    members: JSON.stringify(next),
    // The new owner has a personal workspace of their own; this one becomes an ordinary one.
    isPersonal: false,
    ...(w.isPersonal && w.description === 'Personal workspace' ? { description: '' } : {}),
  }, { transaction });
  await writeWorkspaceMembers(workspaceId, next, transaction);
}

/** Removes the per-collection and per-folder role entries of `userIds` inside a workspace. */
async function dropItemRoles(workspaceId: string, userIds: string[], transaction: Transaction) {
  const drop = async (model: typeof SqlCollection, where: WhereOptions) => {
    const rows = await model.findAll({ where, attributes: ['id', 'roles'], raw: true, transaction }) as unknown as Array<{ id: string; roles: string }>;
    for (const row of rows) {
      const roles = parseJsonArray(row.roles);
      const kept = roles.filter((r: any) => !userIds.includes(String(r?.userId)));
      if (kept.length !== roles.length) {
        await model.update({ roles: JSON.stringify(kept) }, { where: { id: row.id }, transaction, silent: true });
      }
    }
  };
  await drop(SqlCollection, { workspaceId });
  const collections = await SqlCollection.findAll({ where: { workspaceId }, attributes: ['id'], raw: true, transaction }) as unknown as Array<{ id: string }>;
  if (collections.length) await drop(SqlFolder as unknown as typeof SqlCollection, { collectionId: { [Op.in]: collections.map(c => c.id) } });
}

/** A taken-over workspace keeps its history and local variables, which are stored per user. */
async function moveUserData(workspaceIds: string[], fromId: string, toId: string, transaction: Transaction) {
  if (!workspaceIds.length) return;
  const where = { userId: fromId, workspaceId: { [Op.in]: workspaceIds } };
  const bytes = Number(await SqlHistory.sum('responseSizeBytes', { where, transaction })) || 0;
  await SqlHistory.update({ userId: toId }, { where, transaction });
  if (bytes) await SqlUser.increment('historyUsedBytes', { by: bytes, where: { id: toId }, transaction });
  for (const workspaceId of workspaceIds) {
    // Unique per (workspace, user): the new owner's own row, if any, wins.
    if (await SqlLocalVariable.count({ where: { workspaceId, userId: toId }, transaction })) continue;
    await SqlLocalVariable.update({ userId: toId }, { where: { workspaceId, userId: fromId }, transaction });
  }
}

/** Share links and forks name a user who may manage them; hand those to the owner of the workspace they are in. */
async function reassignCreatedItems(userId: string, transaction: Transaction) {
  const ownerOf = async (workspaceId: string) =>
    (await SqlWorkspace.findByPk(workspaceId, { attributes: ['ownerId'], transaction }))?.ownerId;

  const links = await SqlSharedLink.findAll({ where: { createdBy: userId }, attributes: ['id', 'workspaceId'], transaction });
  for (const link of links) {
    const ownerId = await ownerOf(link.workspaceId);
    if (ownerId) await SqlSharedLink.update({ createdBy: ownerId }, { where: { id: link.id }, transaction });
  }
  const forks = await SqlCollectionFork.findAll({ where: { forkedByUserId: userId }, attributes: ['id', 'forkedCollectionId'], transaction });
  for (const fork of forks) {
    const collection = await SqlCollection.findByPk(fork.forkedCollectionId, { attributes: ['workspaceId'], transaction });
    const ownerId = collection ? await ownerOf(collection.workspaceId) : undefined;
    if (ownerId) await SqlCollectionFork.update({ forkedByUserId: ownerId }, { where: { id: fork.id }, transaction });
  }
}

/**
 * Deletes a user account in one transaction. `adminId` receives the solely
 * owned workspaces listed in `choices.transferWorkspaceIds`.
 */
export async function deleteUserAccount(userId: string, adminId: string, choices: UserDeletionChoices): Promise<UserDeletionResult> {
  // IMMEDIATE (SQLite only; ignored elsewhere): take the write lock before planning,
  // so nothing can change between the check of the choices and the deletes.
  return getSequelize().transaction({ type: Transaction.TYPES.IMMEDIATE }, async (transaction) => {
    const user = await SqlUser.findByPk(userId, { attributes: ['id', 'email'], transaction });
    const plan = await planUserDeletion(userId, transaction);
    const transfer = checkChoices(plan, choices);
    const result: UserDeletionResult = { deleted: [], transferred: [], handedOver: [], membershipsRemoved: [] };

    for (const w of plan.decide) {
      if (transfer.has(w._id)) {
        await reassignWorkspace(w._id, userId, adminId, transaction);
        await dropItemRoles(w._id, [userId, adminId], transaction);
        result.transferred.push({ _id: w._id, name: w.name });
      } else {
        await CascadeRepository.deleteWorkspaceTree(w._id, transaction);
        result.deleted.push({ _id: w._id, name: w.name, reason: 'chosen' });
      }
    }
    for (const w of plan.empty) {
      await CascadeRepository.deleteWorkspaceTree(w._id, transaction);
      result.deleted.push({ _id: w._id, name: w.name, reason: 'empty' });
    }

    for (const w of plan.handover) {
      await reassignWorkspace(w._id, userId, w.newOwner._id, transaction);
      // A collection-level restriction would otherwise keep the new owner locked out of parts of their workspace.
      await dropItemRoles(w._id, [userId, w.newOwner._id], transaction);
      result.handedOver.push({ _id: w._id, name: w.name, newOwnerId: w.newOwner._id, newOwnerEmail: w.newOwner.email, previousRole: w.newOwner.currentRole });
    }

    for (const w of plan.memberships) {
      const row = (await SqlWorkspace.findByPk(w._id, { transaction }))!;
      const members = ((await readWorkspaceMembers([w._id], transaction)).get(w._id) ?? [])
        .map(m => ({ ...m, joinedAt: new Date(m.joinedAt).toISOString() }) as Member).filter(m => String(m.userId) !== userId);
      await row.update({ members: JSON.stringify(members) }, { transaction });
      await writeWorkspaceMembers(w._id, members, transaction);
      await dropItemRoles(w._id, [userId], transaction);
      result.membershipsRemoved.push(w._id);
    }

    await moveUserData(result.transferred.map(w => w._id), userId, adminId, transaction);
    await reassignCreatedItems(userId, transaction);
    // The deleted person saw the tokens of the invite links they made; those must stop working.
    await SqlWorkspaceInviteLink.update({ revokedAt: new Date() }, { where: { createdBy: userId, revokedAt: null }, transaction });
    // Pending invites to this address would otherwise be redeemed by whoever registers it next.
    if (user) await SqlWorkspaceInvite.destroy({ where: { email: user.email.toLowerCase() }, transaction });

    await SqlAccessToken.destroy({ where: { userId }, transaction });
    await SqlHistory.destroy({ where: { userId }, transaction });
    await SqlLocalVariable.destroy({ where: { userId }, transaction });
    await SqlUserProfileVariable.destroy({ where: { userId }, transaction });
    await SqlUser.destroy({ where: { id: userId }, transaction });
    return result;
  });
}
