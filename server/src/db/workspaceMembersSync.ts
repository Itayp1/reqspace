import { Op, Transaction } from 'sequelize';
import { SqlWorkspace, SqlWorkspaceMember } from './sql-models';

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
 * Rebuilds the table from the JSON column, for all workspaces or the given ids. Idempotent: each workspace's
 * rows are deleted and inserted again. Used by migration 026 and by system import.
 */
export async function rebuildWorkspaceMembers(opts: { workspaceIds?: string[]; transaction?: Transaction } = {}): Promise<number> {
  const { transaction } = opts;
  let total = 0;
  const page = 500;
  const restrict = opts.workspaceIds ? new Set(opts.workspaceIds) : null;
  let last = '';
  for (;;) {
    const rows = await SqlWorkspace.findAll({
      attributes: ['id', 'members'], where: { id: { [Op.gt]: last } }, order: [['id', 'ASC']], limit: page, raw: true, transaction,
    }) as unknown as Array<{ id: string; members: string }>;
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
