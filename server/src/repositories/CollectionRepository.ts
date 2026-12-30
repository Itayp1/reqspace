import type { Transaction } from 'sequelize';
import { SqlCollection } from '../db/sql-models';
import { getSequelize } from '../db/sequelize';
import { v4 as uuidv4 } from 'uuid';

export interface ICollectionRecord {
  _id: string;
  id: string;
  workspaceId: string;
  name: string;
  description: string;
  variables: any[];
  auth: any;
  preRequestScript: string;
  testScript: string;
  roles: any[];
  access: 'everyone';
  /** Attached environments, default first (collection-environment-spec). */
  environmentIds: string[];
  order: number;
  createdBy: string;
  /** Settings version: bumped by every settings save (R5-SETTINGS-LOST-UPDATE). */
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

/** A settings save named a base version, the stored one is newer and was not written by the same user + session. */
export class SettingsStaleError extends Error {
  constructor(public current: any, public updatedBy: string | null) { super('STALE'); }
}

/** The attached environment ids of a collection row (JSON text, an array, or NULL on rows from before migration 042). */
export function parseEnvironmentIds(v: unknown): string[] {
  let list: unknown = v;
  if (typeof list === 'string') { try { list = JSON.parse(list || '[]'); } catch { list = []; } }
  if (!Array.isArray(list)) return [];
  return [...new Set(list.filter((x): x is string => typeof x === 'string' && !!x))];
}

function sqlToRecord(c: SqlCollection): ICollectionRecord {
  return {
    _id: c.id, id: c.id,
    workspaceId: c.workspaceId,
    name: c.name,
    description: c.description,
    variables: typeof c.variables === 'string' ? JSON.parse(c.variables) : c.variables,
    auth: typeof c.auth === 'string' ? JSON.parse(c.auth || '{"type":"none"}') : (c.auth || { type: 'none' }),
    preRequestScript: c.preRequestScript,
    testScript: c.testScript,
    roles: typeof c.roles === 'string' ? JSON.parse(c.roles) : (c.roles || []),
    access: 'everyone',
    environmentIds: parseEnvironmentIds(c.environmentIds),
    order: c.order,
    createdBy: c.createdBy,
    version: c.version ?? 0,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
  };
}

export const CollectionRepository = {
  async findById(id: string): Promise<ICollectionRecord | null> {
    const c = await SqlCollection.findByPk(id);
    return c ? sqlToRecord(c) : null;
  },

  async findByWorkspace(workspaceId: string, opts?: { limit?: number }): Promise<ICollectionRecord[]> {
    const findOpts: any = { where: { workspaceId }, order: [['order', 'ASC']] };
    if (opts?.limit) findOpts.limit = opts.limit;
    return (await SqlCollection.findAll(findOpts)).map(sqlToRecord);
  },

  async create(data: {
    id?: string;
    workspaceId: string;
    name: string;
    description?: string;
    createdBy: string;
    variables?: any[];
    auth?: any;
    preRequestScript?: string;
    testScript?: string;
    order?: number;
    access?: 'everyone';
    roles?: unknown[];
    environmentIds?: string[];
  }, transaction?: Transaction): Promise<ICollectionRecord> {
    return sqlToRecord(await SqlCollection.create({
      id: data.id ?? uuidv4(),
      workspaceId: data.workspaceId,
      name: data.name,
      description: data.description || '',
      variables: JSON.stringify(data.variables || []),
      auth: JSON.stringify(data.auth || { type: 'none' }),
      preRequestScript: data.preRequestScript || '',
      testScript: data.testScript || '',
      roles: JSON.stringify(data.roles ?? []),
      ...(data.access ? { access: data.access } : {}),
      environmentIds: JSON.stringify(data.environmentIds ?? []),
      order: data.order ?? 0,
      createdBy: data.createdBy,
    }, { transaction }));
  },

  async countByWorkspace(workspaceId: string): Promise<number> {
    return SqlCollection.count({ where: { workspaceId } });
  },

  async update(id: string, data: Partial<ICollectionRecord>, opts?: { origin: { userId: string; session: string | null }; baseVersion?: number }): Promise<ICollectionRecord | null> {
    const patch: any = { ...data };
    delete patch.version;
    const where: any = { id };
    if (opts) {
      // A settings write: stamp who wrote it and bump the version in the same UPDATE; with a base version it is compare-and-set
      // (only the version the client edited).
      patch.updatedBy = opts.origin.userId;
      patch.updatedBySession = opts.origin.session;
      patch.version = getSequelize().literal('version + 1');
      if (opts.baseVersion !== undefined) {
        // Only the settings dialog sends a version, and it reopens on the newest one: another tab of the same browser is a
        // conflict too (R6-SETTINGS-SAME-SESSION), unlike request saves.
        where.version = opts.baseVersion;
      }
    }
    if (data.variables) patch.variables = JSON.stringify(data.variables);
    // `undefined` means "not supplied"; an explicit auth of any shape, {}
    // included, is a real change and has to be stored.
    if (data.auth !== undefined) patch.auth = JSON.stringify(data.auth);
    if (data.roles !== undefined) patch.roles = JSON.stringify(data.roles);
    if (data.environmentIds !== undefined) patch.environmentIds = JSON.stringify(data.environmentIds);
    const [count] = await SqlCollection.update(patch, { where });
    if (!count && opts?.baseVersion !== undefined) {
      const row = await SqlCollection.findByPk(id);
      if (row) throw new SettingsStaleError(sqlToRecord(row), row.updatedBy ?? null);
    }
    return this.findById(id);
  },

  /**
   * Rewrites the people lists of a workspace's collections (collection access): `fn` gets each list and returns the new
   * one, or null for no change. Returns the ids of the collections changed.
   */
  async rewriteLists(workspaceId: string, fn: (list: any[]) => any[] | null, transaction?: Transaction): Promise<string[]> {
    const rows = await SqlCollection.findAll({ where: { workspaceId }, attributes: ['id', 'roles'], raw: true, transaction }) as any[];
    const changed: string[] = [];
    for (const r of rows) {
      let list: any[] = [];
      try { list = JSON.parse(r.roles || '[]'); } catch { /* unreadable: treated as empty */ }
      if (!Array.isArray(list) || !list.length) continue;
      const next = fn(list);
      if (!next) continue;
      await SqlCollection.update({ roles: JSON.stringify(next) }, { where: { id: r.id }, transaction });
      changed.push(String(r.id));
    }
    return changed;
  },

  /** An invited email signed in as `userId`: the collections that listed the email now list the user. */
  async claimEmailEntries(workspaceId: string, email: string, userId: string, transaction?: Transaction): Promise<string[]> {
    const e = email.toLowerCase();
    return this.rewriteLists(workspaceId, (list) => {
      if (!list.some((x) => typeof x?.email === 'string' && x.email.toLowerCase() === e)) return null;
      const out = list.filter((x) => String(x?.userId ?? '') !== userId);
      return out.map((x) => (typeof x?.email === 'string' && x.email.toLowerCase() === e ? { userId, role: x.role } : x));
    }, transaction);
  },

  /** Lists the person in one collection with at least `role` (an invite link that carries a collection). */
  async grant(workspaceId: string, collectionId: string, userId: string, role: string, transaction?: Transaction): Promise<void> {
    const row = await SqlCollection.findOne({ where: { id: collectionId, workspaceId }, attributes: ['roles'], raw: true, transaction }) as any;
    if (!row) return;
    let list: any[] = [];
    try { list = JSON.parse(row.roles || '[]'); } catch { /* unreadable: treated as empty */ }
    if (!Array.isArray(list)) list = [];
    const has = list.find((x) => String(x?.userId ?? '') === userId);
    if (has?.role === 'editor') return;
    await SqlCollection.update({ roles: JSON.stringify([...list.filter((x) => x !== has), { userId, role }]) }, { where: { id: collectionId }, transaction });
  },

  /** A person leaves every list of a workspace (removed from it, or their invite was cancelled). */
  async dropFromLists(workspaceId: string, who: { userId?: string; email?: string }): Promise<string[]> {
    const e = who.email?.toLowerCase();
    const match = (x: any) => (who.userId && String(x?.userId ?? '') === who.userId) || (!!e && typeof x?.email === 'string' && x.email.toLowerCase() === e);
    return this.rewriteLists(workspaceId, (list) => (list.some(match) ? list.filter((x) => !match(x)) : null));
  },

  async delete(id: string): Promise<void> {
    await SqlCollection.destroy({ where: { id } });
  },

  async deleteByWorkspace(workspaceId: string): Promise<void> {
    await SqlCollection.destroy({ where: { workspaceId } });
  },
};
