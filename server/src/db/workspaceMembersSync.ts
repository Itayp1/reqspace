import { QueryTypes, Transaction } from 'sequelize';
import { SqlWorkspace, SqlWorkspaceMember } from './sql-models';
import { selectFirst } from './dialect';

export interface MemberRow { workspaceId: string; userId: string; role: string; joinedAt: Date; invitedBy: string | null }

const ID_MAX = 36;
const ROLE_MAX = 20;

/** Turns the JSON members value into table rows: de-duplicated by user (first wins), invalid entries skipped. */
export function memberRows(workspaceId: string, raw: unknown): MemberRow[] {
  let list: any = raw;
  if (typeof raw === 'string') { try { list = JSON.parse(raw || '[]'); } catch { return []; } }
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const rows: MemberRow[] = [];
  for (const m of list) {
    const userId = m && m.userId != null ? String(typeof m.userId === 'object' ? (m.userId._id ?? m.userId.id ?? '') : m.userId) : '';
    const role = m && typeof m.role === 'string' ? m.role : '';
    if (!userId || userId.length > ID_MAX || !role || role.length > ROLE_MAX || seen.has(userId)) continue;
    seen.add(userId);
    const joined = new Date(m.joinedAt);
    rows.push({
      workspaceId, userId, role,
      joinedAt: Number.isNaN(joined.getTime()) ? new Date() : joined,
      invitedBy: m.invitedBy ? String(m.invitedBy).slice(0, ID_MAX) : null,
    });
  }
  return rows;
}

/** Replaces the table rows of one workspace with the given members (same shape as the JSON column). */
export async function writeWorkspaceMembers(workspaceId: string, members: unknown, transaction?: Transaction): Promise<void> {
  await SqlWorkspaceMember.destroy({ where: { workspaceId }, transaction });
  const rows = memberRows(workspaceId, members);
  if (rows.length) await SqlWorkspaceMember.bulkCreate(rows as any[], { transaction });
}

/**
 * Makes the rows of one workspace match the given members by touching only the rows that differ (insert new users,
 * update changed roles, delete missing users). Same input shape as writeWorkspaceMembers.
 */
export async function syncWorkspaceMembers(workspaceId: string, members: unknown, transaction?: Transaction): Promise<void> {
  const want = new Map(memberRows(workspaceId, members).map(r => [r.userId, r]));
  const have = new Map((await SqlWorkspaceMember.findAll({ where: { workspaceId }, raw: true, transaction }) as unknown as MemberRow[]).map(r => [r.userId, r]));
  const gone = [...have.keys()].filter(id => !want.has(id));
  if (gone.length) await SqlWorkspaceMember.destroy({ where: { workspaceId, userId: gone }, transaction });
  for (const r of want.values()) {
    const cur = have.get(r.userId);
    if (!cur) await SqlWorkspaceMember.create(r as any, { transaction });
    else if (cur.role !== r.role) await SqlWorkspaceMember.update({ role: r.role }, { where: { workspaceId, userId: r.userId }, transaction });
  }
}

/** Replaces the rows of many workspaces at once (system import). `byWorkspace`: id -> members array. */
export async function writeManyWorkspaceMembers(byWorkspace: Map<string, unknown>, transaction?: Transaction): Promise<void> {
  const ids = [...byWorkspace.keys()];
  for (let i = 0; i < ids.length; i += 500) await SqlWorkspaceMember.destroy({ where: { workspaceId: ids.slice(i, i + 500) }, transaction });
  const rows = ids.flatMap(id => memberRows(id, byWorkspace.get(id)));
  for (let i = 0; i < rows.length; i += 500) await SqlWorkspaceMember.bulkCreate(rows.slice(i, i + 500) as any[], { transaction });
}

/** True while the workspaces table still has the old `members` JSON column (databases written by an older version). */
export async function hasLegacyMembersColumn(): Promise<boolean> {
  try { return 'members' in (await SqlWorkspace.sequelize!.getQueryInterface().describeTable('workspaces')); } catch { return false; }
}

/**
 * Rebuilds the table from the old `members` JSON column, for all workspaces or the given ids. Idempotent: each
 * workspace's rows are deleted and inserted again. Does nothing once the column is gone. Used by migrations 026 and 029.
 * The column is not in the model any more, so it is read with raw SQL.
 */
export async function rebuildWorkspaceMembers(opts: { workspaceIds?: string[]; transaction?: Transaction } = {}): Promise<number> {
  if (!(await hasLegacyMembersColumn())) return 0;
  const { transaction } = opts;
  const sq = SqlWorkspace.sequelize!;
  const q = (n: string) => sq.getQueryInterface().quoteIdentifier(n);
  let total = 0;
  const page = 500;
  const restrict = opts.workspaceIds ? new Set(opts.workspaceIds) : null;
  let last = '';
  for (;;) {
    const rows = await sq.query(
      selectFirst(sq, page, `${q('id')} AS id, ${q('members')} AS members FROM ${q('workspaces')} WHERE ${q('id')} > :last ORDER BY ${q('id')} ASC`),
      { replacements: { last }, type: QueryTypes.SELECT, transaction },
    ) as Array<{ id: string; members: string }>;
    if (!rows.length) break;
    last = rows[rows.length - 1].id;
    const picked = rows.filter(r => !restrict || restrict.has(r.id));
    if (!picked.length) continue;
    await SqlWorkspaceMember.destroy({ where: { workspaceId: picked.map(r => r.id) }, transaction });
    const out: MemberRow[] = [];
    for (const r of picked) {
      try { JSON.parse(r.members || '[]'); } catch { console.warn(`  ! workspace ${r.id}: members JSON unparsable, skipped`); continue; }
      out.push(...memberRows(r.id, r.members));
    }
    for (let i = 0; i < out.length; i += 500) await SqlWorkspaceMember.bulkCreate(out.slice(i, i + 500) as any[], { transaction });
    total += out.length;
  }
  return total;
}

export interface MemberRecord { userId: string; role: string; joinedAt: Date; invitedBy?: string }

/** Members of the given workspaces from the table, oldest first (ties by user id). */
export async function readWorkspaceMembers(workspaceIds: string[], transaction?: Transaction): Promise<Map<string, MemberRecord[]>> {
  const out = new Map<string, MemberRecord[]>(workspaceIds.map(id => [id, []]));
  for (let i = 0; i < workspaceIds.length; i += 500) {
    const rows = await SqlWorkspaceMember.findAll({
      where: { workspaceId: workspaceIds.slice(i, i + 500) },
      order: [['joinedAt', 'ASC'], ['userId', 'ASC']], raw: true, transaction,
    }) as unknown as MemberRow[];
    for (const r of rows) {
      out.get(r.workspaceId)!.push({ userId: r.userId, role: r.role, joinedAt: r.joinedAt, ...(r.invitedBy ? { invitedBy: r.invitedBy } : {}) });
    }
  }
  return out;
}
