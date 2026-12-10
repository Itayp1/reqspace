import { SqlEnvironment, SqlGlobalEnvironment } from '../db/sql-models';
import { v4 as uuidv4 } from 'uuid';
import { getSequelize } from '../db/sequelize';

export interface IEnvVariable { key: string; value: string; type?: string; enabled: boolean; }

export interface IEnvironmentRecord {
  _id: string; id: string;
  workspaceId: string;
  name: string;
  variables: IEnvVariable[];
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
  version?: number;
  updatedBy?: string | null;
  updatedBySession?: string | null;
}

export interface IGlobalEnvRecord {
  _id: string; id: string;
  workspaceId: string;
  variables: IEnvVariable[];
  updatedAt: Date;
  version?: number;
  updatedBy?: string | null;
  updatedBySession?: string | null;
}

export type EnvSaveOpts = { origin: { userId: string; session: string | null } | null; baseVersion?: number };
export class EnvStaleVersionError extends Error {
  constructor(public current: IEnvironmentRecord | IGlobalEnvRecord) { super('STALE'); }
}

const origin = (r: { version?: number; updatedBy?: string | null; updatedBySession?: string | null }) =>
  ({ version: r.version ?? 0, updatedBy: r.updatedBy ?? null, updatedBySession: r.updatedBySession ?? null });

/**
 * CONFLICT-SESSION: stamp the writer and bump version in the same UPDATE; with a base version it is a compare-and-set
 * that passes for the edited version or a newer one by the same user + session (NULL session never matches).
 */
async function casUpdate(model: typeof SqlEnvironment | typeof SqlGlobalEnvironment, where: Record<string, unknown>, patch: any, opts: EnvSaveOpts): Promise<boolean> {
  const { Op } = await import('sequelize');
  const o = opts.origin;
  const full: any = { ...patch, updatedBy: o?.userId ?? null, updatedBySession: o?.session ?? null, version: getSequelize().literal('version + 1') };
  const w: any = { ...where };
  if (opts.baseVersion !== undefined) w[Op.or] = [{ version: opts.baseVersion }, ...(o?.session ? [{ updatedBy: o.userId, updatedBySession: o.session }] : [])];
  const [count] = await (model as any).update(full, { where: w });
  return count > 0;
}

function envSql(e: SqlEnvironment): IEnvironmentRecord {
  return { _id: e.id, id: e.id, workspaceId: e.workspaceId, name: e.name, variables: typeof e.variables === 'string' ? JSON.parse(e.variables) : e.variables, createdBy: e.createdBy, createdAt: e.createdAt, updatedAt: e.updatedAt, ...origin(e) };
}
function globalSql(g: SqlGlobalEnvironment): IGlobalEnvRecord {
  return { _id: g.id, id: g.id, workspaceId: g.workspaceId, variables: typeof g.variables === 'string' ? JSON.parse(g.variables) : g.variables, updatedAt: g.updatedAt, ...origin(g) };
}

export const EnvironmentRepository = {
  async findById(id: string): Promise<IEnvironmentRecord | null> {
    const e = await SqlEnvironment.findByPk(id); return e ? envSql(e) : null;
  },

  async findByWorkspace(workspaceId: string): Promise<IEnvironmentRecord[]> {
    return (await SqlEnvironment.findAll({ where: { workspaceId } })).map(envSql);
  },

  async create(data: { workspaceId: string; name: string; variables?: IEnvVariable[]; createdBy: string }): Promise<IEnvironmentRecord> {
    return envSql(await SqlEnvironment.create({ id: uuidv4(), ...data, variables: JSON.stringify(data.variables || []) }));
  },

  async update(id: string, data: Partial<IEnvironmentRecord>, opts: EnvSaveOpts): Promise<IEnvironmentRecord | null> {
    const patch: any = {};
    if (data.name !== undefined) patch.name = data.name;
    if (data.variables) patch.variables = JSON.stringify(data.variables);
    const ok = await casUpdate(SqlEnvironment, { id }, patch, opts);
    const current = await this.findById(id);
    if (!ok && current && opts.baseVersion !== undefined) throw new EnvStaleVersionError(current);
    return current;
  },

  async delete(id: string): Promise<void> {
    await SqlEnvironment.destroy({ where: { id } });
  },

  async findGlobal(workspaceId: string): Promise<IGlobalEnvRecord | null> {
    const g = await SqlGlobalEnvironment.findOne({ where: { workspaceId } }); return g ? globalSql(g) : null;
  },

  /** Without opts: the create-on-first-read / new-workspace path (no version bump, no origin). */
  async upsertGlobal(workspaceId: string, variables: IEnvVariable[], opts?: EnvSaveOpts): Promise<IGlobalEnvRecord> {
    // Race-safe: concurrent callers may both miss on find and one create hits the
    // unique(workspaceId) constraint - catch that and re-read.
    let existing = await SqlGlobalEnvironment.findOne({ where: { workspaceId } });
    if (!existing) {
      try {
        existing = await SqlGlobalEnvironment.create({ id: uuidv4(), workspaceId, variables: JSON.stringify(variables), updatedAt: new Date() } as any);
      } catch (e: any) {
        if (e?.name !== 'SequelizeUniqueConstraintError') throw e;
        existing = await SqlGlobalEnvironment.findOne({ where: { workspaceId } });
        if (!existing) throw e;
      }
    }
    if (!opts) {
      await existing.update({ variables: JSON.stringify(variables), updatedAt: new Date() });
      return globalSql(existing);
    }
    const ok = await casUpdate(SqlGlobalEnvironment, { workspaceId }, { variables: JSON.stringify(variables), updatedAt: new Date() }, opts);
    const current = globalSql((await SqlGlobalEnvironment.findOne({ where: { workspaceId } }))!);
    if (!ok && opts.baseVersion !== undefined) throw new EnvStaleVersionError(current);
    return current;
  },
};
