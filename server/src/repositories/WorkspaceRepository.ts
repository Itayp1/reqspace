import { decodeCursor, encodeCursor, getCursorWhere } from '../utils/pagination';
import { Op, fn, col, where as sqlWhere, Transaction } from 'sequelize';
import crypto from 'crypto';
import { SqlUser, SqlWorkspace, SqlWorkspaceInvite, SqlWorkspaceInviteLink, SqlWorkspaceMember, SqlCollection, SqlSharedLink, SqlWorkspaceScriptHost } from '../db/sql-models';
import { writeWorkspaceMembers, syncWorkspaceMembers, readWorkspaceMembers } from '../db/workspaceMembersSync';
import { UserRepository } from './UserRepository';
import { InviteMailRepository } from './InviteMailRepository';
import { v4 as uuidv4 } from 'uuid';

export interface IWorkspaceMemberRecord {
  userId: string;
  role: string;
  joinedAt: Date;
  invitedBy?: string;
}

/** An email invite the person may still answer. */
export interface WaitingInvite {
  id: string;
  workspaceId: string;
  workspaceName: string;
  role: string;
  invitedBy: string;
  invitedAt: Date;
}

export interface IWorkspaceRecord {
  _id: string;
  id: string;
  name: string;
  description: string;
  ownerId: string;
  members: IWorkspaceMemberRecord[];
  isPublic: boolean;
  isPersonal: boolean;
  createdAt: Date;
  updatedAt: Date;
  myRole?: string;
}

function sqlToRecord(w: SqlWorkspace, members: IWorkspaceMemberRecord[]): IWorkspaceRecord {
  return {
    _id: w.id,
    id: w.id,
    name: w.name,
    description: w.description,
    ownerId: w.ownerId,
    members,
    isPublic: w.isPublic,
    isPersonal: !!w.isPersonal,
    createdAt: w.createdAt,
    updatedAt: w.updatedAt,
  };
}

/** Builds records for the rows, with members read from workspace_members. */
async function toRecords(rows: SqlWorkspace[]): Promise<IWorkspaceRecord[]> {
  const byWs = await readWorkspaceMembers(rows.map(w => w.id));
  return rows.map(w => sqlToRecord(w, byWs.get(w.id) ?? []));
}

const hashToken = (t: string) => crypto.createHash('sha256').update(t).digest('hex');

export const WorkspaceRepository = {
  async findById(id: string): Promise<IWorkspaceRecord | null> {
    const w = await SqlWorkspace.findByPk(id);
    return w ? (await toRecords([w]))[0] : null;
  },

  /** Role of the user in the workspace, without loading the member list. exists=false: no such workspace. */
  async roleOf(workspaceId: string, userId: string): Promise<{ exists: boolean; isPublic: boolean; role: string | null }> {
    const w = await SqlWorkspace.findByPk(workspaceId, { attributes: ['id', 'isPublic'], raw: true }) as { isPublic: boolean } | null;
    if (!w) return { exists: false, isPublic: false, role: null };
    const m = await SqlWorkspaceMember.findOne({ where: { workspaceId, userId }, attributes: ['role'], raw: true });
    return { exists: true, isPublic: !!w.isPublic, role: m ? m.role : null };
  },

  /** Workspaces the user is a member of, owns, or that are public. A super admin gets the same: all of them are in Admin > Workspaces. */
  async findForUser(userId: string): Promise<IWorkspaceRecord[]> {
    const mine = await SqlWorkspaceMember.findAll({ where: { userId }, attributes: ['workspaceId'], raw: true });
    const rows = await SqlWorkspace.findAll({
      where: { [Op.or]: [...(mine.length ? [{ id: mine.map(m => m.workspaceId) }] : []), { isPublic: true }, { ownerId: userId }] },
    });
    return toRecords(rows);
  },

  async findPublic(): Promise<IWorkspaceRecord[]> {
    return toRecords(await SqlWorkspace.findAll({ where: { isPublic: true } }));
  },

  /** `outer`: the caller's transaction (sign-up through an invite link). */
  async create(data: { name: string; description?: string; ownerId: string; isPublic?: boolean; isPersonal?: boolean }, outer?: Transaction): Promise<IWorkspaceRecord> {
    const id = uuidv4();
    const members: IWorkspaceMemberRecord[] = [{ userId: data.ownerId, role: 'owner', joinedAt: new Date() }];
    const insert = async (transaction: Transaction) => {
      const row = await SqlWorkspace.create({
        id,
        name: data.name,
        description: data.description || '',
        ownerId: data.ownerId,
        isPublic: data.isPublic ?? false,
        isPersonal: data.isPersonal ?? false,
      }, { transaction });
      await writeWorkspaceMembers(id, members, transaction);
      return row;
    };
    // Inside a caller's transaction the member rows are not committed yet, so they are not read back.
    if (outer) return sqlToRecord(await insert(outer), members);
    const w = await SqlWorkspace.sequelize!.transaction(insert);
    return (await toRecords([w]))[0];
  },

  /** The workspace createPersonalWorkspace made for this user at signup. At
   *  most one should exist, but this returns the earliest if more than one
   *  somehow does, rather than throwing. */
  async findPersonalForUser(userId: string): Promise<IWorkspaceRecord | null> {
    const w = await SqlWorkspace.findOne({ where: { ownerId: userId, isPersonal: true }, order: [['createdAt', 'ASC']] });
    return w ? (await toRecords([w]))[0] : null;
  },

  async update(id: string, data: Partial<{ name: string; description: string; isPublic: boolean; members: IWorkspaceMemberRecord[] }>): Promise<IWorkspaceRecord | null> {
    const { members, ...patch } = data;
    if (!members) await SqlWorkspace.update(patch, { where: { id } });
    else await SqlWorkspace.sequelize!.transaction(async (transaction) => {
      await SqlWorkspace.update(patch, { where: { id }, transaction });
      await syncWorkspaceMembers(id, members, transaction);
    });
    return this.findById(id);
  },

  /** Saves a pending invite, or changes its role if one is already pending for that email. */
  async upsertInvite(workspaceId: string, email: string, role: string, invitedBy: string): Promise<void> {
    // Replace, not update: a re-sent invite must count as new (SEC15).
    // The id stays, so a change of role doesn't turn the invite the person is looking at into a cancelled one.
    const old = await SqlWorkspaceInvite.findOne({ where: { workspaceId, email }, attributes: ['id', 'role'], raw: true });
    // A mailed link must not come back to life if the role later changes back.
    if (old && old.role !== role) await InviteMailRepository.drop(old.id);
    await SqlWorkspaceInvite.destroy({ where: { workspaceId, email } });
    await SqlWorkspaceInvite.create({ ...(old ? { id: old.id } : {}), workspaceId, email, role, invitedBy });
  },

  async listInvites(workspaceId: string): Promise<Array<{ email: string; role: string; invitedAt: Date; invitedBy: string }>> {
    const invites = await SqlWorkspaceInvite.findAll({ where: { workspaceId }, order: [['createdAt', 'ASC']] });
    return invites.map(i => ({ email: i.email, role: i.role, invitedAt: i.createdAt, invitedBy: i.invitedBy }));
  },

  async deleteInvite(workspaceId: string, email: string): Promise<boolean> {
    return (await SqlWorkspaceInvite.destroy({ where: { workspaceId, email } })) > 0;
  },

  /** An invite only grants access while its creator is still an owner of the workspace (or a superadmin). */
  async inviterCanGrant(ws: IWorkspaceRecord, inviterId: string, transaction?: Transaction): Promise<boolean> {
    // With a transaction the role is read again inside it, not taken from `ws`.
    const owner = transaction
      ? !!(await SqlWorkspaceMember.findOne({ where: { workspaceId: ws.id, userId: String(inviterId), role: 'owner' }, attributes: ['userId'], transaction }))
      : ws.members.some(m => String(m.userId) === String(inviterId) && m.role === 'owner');
    if (owner) return true;
    const inviter = await UserRepository.findById(String(inviterId), transaction);
    return !!inviter?.isSuperAdmin;
  },

  /** Which of `others` share a workspace with the user (`except`: not counting that one). Two queries. */
  async sharingWorkspaceWith(userId: string, others: string[], except?: string): Promise<Set<string>> {
    const mine = (await SqlWorkspaceMember.findAll({ where: { userId }, attributes: ['workspaceId'], raw: true })).map(m => m.workspaceId).filter(id => id !== except);
    if (!mine.length || !others.length) return new Set();
    const rows = await SqlWorkspaceMember.findAll({ where: { workspaceId: mine, userId: others }, attributes: ['userId'], raw: true });
    return new Set(rows.map(m => String(m.userId)));
  },

  /**
   * Whether a change to an email invite may be signalled to the account of that address. An unproven account
   * (INVITE-SIGNUP) hears only about people it already shares a workspace with.
   */
  async maySignalInvite(invitee: { _id: string; selfRegistered?: boolean }, byUserId: string): Promise<boolean> {
    return !invitee.selfRegistered || (await this.sharingWorkspaceWith(String(invitee._id), [byUserId])).has(byUserId);
  },

  /** The invites waiting for this person's answer (their email, an inviter who may still grant, a workspace they are not in). */
  async invitesFor(userId: string): Promise<WaitingInvite[]> {
    const user = await UserRepository.findById(userId);
    if (!user?.email) return [];
    const invites = await SqlWorkspaceInvite.findAll({ where: { email: user.email.toLowerCase() }, order: [['createdAt', 'ASC']] });
    const out: WaitingInvite[] = [];
    // SEC15, INVITE-SIGNUP: a self-registered account has not proven the email. It gets only invites sent after it
    // existed, by someone it already shares a workspace with.
    const known = user.selfRegistered ? await this.sharingWorkspaceWith(userId, invites.map(i => i.invitedBy)) : null;
    for (const inv of invites) {
      if (known && (inv.createdAt <= user.createdAt || !known.has(String(inv.invitedBy)))) continue;
      const ws = await this.findById(inv.workspaceId);
      if (!ws || ws.members.some(m => String(m.userId) === userId) || !(await this.inviterCanGrant(ws, inv.invitedBy))) continue;
      out.push({ id: inv.id, workspaceId: ws.id, workspaceName: ws.name, role: inv.role, invitedBy: inv.invitedBy, invitedAt: inv.createdAt });
    }
    return out;
  },

  /** Uses the invite up; false when it was cancelled, answered or changed meanwhile (only one caller gets true). */
  async takeInvite(inv: WaitingInvite): Promise<boolean> {
    return (await SqlWorkspaceInvite.destroy({ where: { id: inv.id, role: inv.role } })) > 0;
  },

  /**
   * A person who joined another way (invite link, added by a super admin) takes the collection entries shared with their
   * email (Share > People > Invite), and their pending invite there is used up. SEC15: a self-registered account has not
   * proven its email, so it claims only when an invite for it was sent after the account existed, by someone it already
   * shared a workspace with before this one. `trusted`: an admin chose this account by its email.
   */
  async claimForNewMember(workspaceId: string, userId: string, trusted = false): Promise<void> {
    const user = await UserRepository.findById(userId);
    if (!user?.email) return;
    const email = user.email.toLowerCase();
    const invite = await SqlWorkspaceInvite.findOne({ where: { workspaceId, email } });
    if (!trusted && user.selfRegistered
      && !(invite && invite.createdAt > user.createdAt && (await this.sharingWorkspaceWith(userId, [invite.invitedBy], workspaceId)).has(String(invite.invitedBy)))) return;
    if (invite) await SqlWorkspaceInvite.destroy({ where: { id: invite.id } });
    const { CollectionRepository } = await import('./CollectionRepository');
    await CollectionRepository.claimEmailEntries(workspaceId, email, userId);
  },

  // Invite links: the token is never stored, only its sha256.
  async createInviteLink(workspaceId: string, createdBy: string, o: { role: string; singleUse: boolean; expiresIn: '1h' | '1d'; collectionId?: string; access?: string }) {
    const token = crypto.randomBytes(32).toString('base64url');
    const link = await SqlWorkspaceInviteLink.create({
      workspaceId, createdBy, role: o.role, singleUse: o.singleUse, useCount: 0, tokenHash: hashToken(token),
      collectionId: o.collectionId ?? null, access: o.access ?? null,
      expiresAt: new Date(Date.now() + (o.expiresIn === '1h' ? 3600_000 : 86_400_000)),
    });
    return { token, link };
  },

  /** Links that can still be used. */
  async listActiveInviteLinks(workspaceId: string) {
    const links = await SqlWorkspaceInviteLink.findAll({
      where: { workspaceId, revokedAt: null, expiresAt: { [Op.gt]: new Date() } }, order: [['createdAt', 'ASC']],
    });
    return links.filter(l => !(l.singleUse && l.useCount >= 1));
  },

  async revokeInviteLink(workspaceId: string, linkId: string): Promise<boolean> {
    const [n] = await SqlWorkspaceInviteLink.update({ revokedAt: new Date() }, { where: { id: linkId, workspaceId, revokedAt: null } });
    return n > 0;
  },

  /** Turns off every link of the workspace that can still be used; returns how many. */
  async revokeAllInviteLinks(workspaceId: string, transaction?: Transaction): Promise<number> {
    const [n] = await SqlWorkspaceInviteLink.update({ revokedAt: new Date() }, { where: { workspaceId, revokedAt: null, expiresAt: { [Op.gt]: new Date() } }, transaction });
    return n;
  },

  /**
   * INVITE-SIGNUP: closes every other way into the user's personal workspace: other members and their collection
   * access, pending invites, invite links and public share links.
   */
  async closePersonalWorkspaces(ownerId: string, transaction: Transaction) {
    const counts = { removedMembers: 0, cancelledInvites: 0, revokedInviteLinks: 0, deletedShareLinks: 0 };
    const removed: Array<{ workspaceId: string; userIds: string[] }> = [];
    const { CollectionRepository } = await import('./CollectionRepository');
    const mine = await SqlWorkspace.findAll({ where: { ownerId, isPersonal: true }, attributes: ['id'], raw: true, transaction });
    for (const { id: workspaceId } of mine) {
      const others = { workspaceId, userId: { [Op.ne]: ownerId } };
      const userIds = (await SqlWorkspaceMember.findAll({ where: others, attributes: ['userId'], raw: true, transaction })).map(m => String(m.userId));
      counts.removedMembers += await SqlWorkspaceMember.destroy({ where: others, transaction });
      // The owner is an owner again, whatever a co-owner did to them.
      const [own] = await SqlWorkspaceMember.update({ role: 'owner' }, { where: { workspaceId, userId: ownerId }, transaction });
      if (!own) await this.addMember(workspaceId, ownerId, 'owner', '', transaction);
      await SqlWorkspace.update({ isPublic: false }, { where: { id: workspaceId }, transaction });
      await CollectionRepository.rewriteLists(workspaceId, (list) => (list.every((x) => String(x?.userId ?? '') === ownerId) ? null : list.filter((x) => String(x?.userId ?? '') === ownerId)), transaction);
      counts.cancelledInvites += await SqlWorkspaceInvite.destroy({ where: { workspaceId }, transaction });
      counts.revokedInviteLinks += await this.revokeAllInviteLinks(workspaceId, transaction);
      await SqlWorkspaceScriptHost.destroy({ where: { workspaceId }, transaction });
      const collectionIds = (await SqlCollection.findAll({ where: { workspaceId }, attributes: ['id'], raw: true, transaction })).map(c => c.id);
      counts.deletedShareLinks += await SqlSharedLink.destroy({ where: { [Op.or]: [{ workspaceId }, { collectionId: collectionIds }] }, transaction });
      removed.push({ workspaceId, userIds });
    }
    return { counts, removed };
  },

  findInviteLinkByToken(token: string) {
    return SqlWorkspaceInviteLink.findOne({ where: { tokenHash: hashToken(token) } });
  },

  /** Why a link cannot be used, or null if it can. */
  inviteLinkProblem(l: SqlWorkspaceInviteLink): 'revoked' | 'expired' | 'used' | null {
    if (l.revokedAt) return 'revoked';
    if (new Date(l.expiresAt).getTime() <= Date.now()) return 'expired';
    if (l.singleUse && l.useCount >= 1) return 'used';
    return null;
  },

  /** Takes one use. A single conditional UPDATE, so two parallel accepts of a single-use link cannot both win. */
  async consumeInviteLink(id: string, transaction?: Transaction): Promise<boolean> {
    const sq = SqlWorkspaceInviteLink.sequelize!;
    const col = sq.getQueryInterface().quoteIdentifier('useCount');
    const [n] = await SqlWorkspaceInviteLink.update(
      { useCount: sq.literal(`${col} + 1`) as any },
      { where: { id, revokedAt: null, expiresAt: { [Op.gt]: new Date() }, [Op.or]: [{ singleUse: false }, { useCount: 0 }] }, transaction },
    );
    return n > 0;
  },

  async addMember(workspaceId: string, userId: string, role: string, invitedBy: string, transaction?: Transaction): Promise<void> {
    if (!(await SqlWorkspace.findByPk(workspaceId, { attributes: ['id'], raw: true, transaction }))) return;
    // One row; an existing member keeps their role (the primary key makes the second of two parallel adds a no-op).
    await SqlWorkspaceMember.bulkCreate([{ workspaceId, userId, role, joinedAt: new Date(), invitedBy: invitedBy || null }] as any[], { ignoreDuplicates: true, transaction });
  },

  /** Changes one member's role (one row). */
  async setMemberRole(workspaceId: string, userId: string, role: string): Promise<void> {
    await SqlWorkspaceMember.update({ role }, { where: { workspaceId, userId } });
  },

  /** Removes one member (one row). */
  async removeMember(workspaceId: string, userId: string): Promise<void> {
    await SqlWorkspaceMember.destroy({ where: { workspaceId, userId } });
  },

  async delete(id: string): Promise<void> {
    await SqlWorkspace.sequelize!.transaction(async (transaction) => {
      await SqlWorkspaceMember.destroy({ where: { workspaceId: id }, transaction });
      await SqlWorkspace.destroy({ where: { id }, transaction });
    });
  },

  /** Admin search filter: workspace name or owner name/email contains q (case-insensitive). */
  async searchWhere(q?: string): Promise<any[]> {
    const term = String(q ?? '').trim().toLowerCase().replace(/[%\\]/g, '').slice(0, 100);
    if (!term) return [];
    const like = `%${term}%`;
    const owners = await SqlUser.findAll({
      where: { [Op.or]: [sqlWhere(fn('LOWER', col('name')), Op.like, like), sqlWhere(fn('LOWER', col('email')), Op.like, like)] },
      attributes: ['id'], raw: true,
    }) as any[];
    return [{ [Op.or]: [sqlWhere(fn('LOWER', col('name')), Op.like, like), ...(owners.length ? [{ ownerId: owners.map(o => o.id) }] : [])] }];
  },

  /** How many team / personal workspaces match q (scope is ignored: both tabs show their count). */
  async countScopes(q?: string): Promise<{ team: number; personal: number }> {
    const base = await this.searchWhere(q);
    const personal = await SqlWorkspace.count({ where: { [Op.and]: [...base, { isPersonal: true }] } });
    const all = await SqlWorkspace.count({ where: { [Op.and]: base } });
    return { team: all - personal, personal };
  },

  async list(options?: { limit?: number, cursor?: string, scope?: 'team' | 'personal' | 'all', q?: string }): Promise<{ items: IWorkspaceRecord[], nextCursor: string | null }> {
    const limit = (options && options.limit && options.limit <= 200) ? options.limit : 200;
    const cursorObj = decodeCursor(options?.cursor);
    const filters: any[] = [getCursorWhere(cursorObj, 'createdAt', true), ...(await this.searchWhere(options?.q))];
    if (options?.scope === 'team') filters.push({ isPersonal: false });
    if (options?.scope === 'personal') filters.push({ isPersonal: true });
    const cursorWhere = { [Op.and]: filters };

    const workspaces = await SqlWorkspace.findAll({ 
      where: cursorWhere,
      order: [['createdAt', 'DESC'], ['id', 'DESC']],
      limit: limit + 1
    });

    let nextCursor = null;
    if (workspaces.length > limit) {
      workspaces.pop();
      const lastItem = workspaces[workspaces.length - 1];
      nextCursor = encodeCursor(lastItem.createdAt, lastItem.id);
    }

    return { items: await toRecords(workspaces), nextCursor };
  },
};
