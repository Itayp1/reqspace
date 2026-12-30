import { Transaction, Op } from 'sequelize';
import { SqlEnvironment, SqlGlobalEnvironment, SqlCollection } from '../db/sql-models';
import { parseEnvironmentIds } from './CollectionRepository';
import { v4 as uuidv4 } from 'uuid';
import { getSequelize } from '../db/sequelize';
import { FileRepository, fileLimit, ownerHashes, withoutVariableHashes } from './FileRepository';
import { fileVariableSchema } from '../schemas/environments.schemas';
import type { EnvSettings } from '../utils/envSettings';

export interface IEnvVariable { key: string; value: string; type?: string; enabled: boolean; }

export interface IEnvironmentRecord {
  _id: string; id: string;
  workspaceId: string;
  name: string;
  variables: IEnvVariable[];
  color?: EnvSettings['color'];
  askBeforeSend?: EnvSettings['askBeforeSend'];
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

/** A save that cannot be done as asked (400 a bad file row, 404, 409); the message is for the user. */
export class EnvSaveError extends Error {
  constructor(message: string, public status: number) { super(message); }
}

/** `transaction`: write inside the caller's. `from`: the workspace the variables come from, whose files are copied along. */
export type EnvWriteOn = { transaction?: Transaction; from?: string };

// IMMEDIATE: SQLite takes the write lock up front instead of failing when a read has to become a write.
const inTransaction = <T>(run: (t: Transaction) => Promise<T>, outer?: Transaction): Promise<T> =>
  outer ? run(outer) : getSequelize().transaction({ type: Transaction.TYPES.IMMEDIATE }, run);

/**
 * The file rows as they are stored: shape by the schema, existence and size from the workspace's stored files
 * (never from the client). The other rows pass as they are; a list without file rows costs no query.
 */
async function checkVariables(workspaceId: string, variables: any, t: Transaction): Promise<any> {
  if (!Array.isArray(variables) || !variables.some((v) => v?.type === 'file')) return variables;
  const rows = variables.map((v) => {
    if (v?.type !== 'file') return v;
    const parsed = fileVariableSchema.safeParse(v);
    if (!parsed.success) throw new EnvSaveError(`File variable "${String(v.key ?? '')}": ${parsed.error.issues[0]?.message ?? 'invalid'}`, 400);
    return { ...parsed.data, type: 'file' };
  });
  const sizes = await FileRepository.sizes(workspaceId, ownerHashes('environment', rows), t);
  for (const { file } of rows.filter((v) => v?.type === 'file' && v.file.sha256)) {
    const size = sizes.get(file.sha256);
    if (size === undefined) throw new EnvSaveError('An attached file is not stored in this workspace', 400);
    if (size > fileLimit('variable')) throw new EnvSaveError('An attached file is too big for a file variable', 400);
    file.size = size;
  }
  return rows;
}

/** Variables copied from another workspace: their files come along; one that cannot (unknown, quota) is left "not set". */
const carryVariables = async (from: string, to: string, variables: any, t: Transaction): Promise<any> =>
  withoutVariableHashes(variables, await FileRepository.carry(from, to, ownerHashes('environment', variables), t));

const origin = (r: { version?: number; updatedBy?: string | null; updatedBySession?: string | null }) =>
  ({ version: r.version ?? 0, updatedBy: r.updatedBy ?? null, updatedBySession: r.updatedBySession ?? null });

/**
 * CONFLICT-SESSION: stamp the writer and bump version in the same UPDATE; with a base version it is a compare-and-set
 * that passes for the edited version or a newer one by the same user + session (NULL session never matches).
 */
async function casUpdate(model: typeof SqlEnvironment | typeof SqlGlobalEnvironment, where: Record<string, unknown>, patch: any, opts: EnvSaveOpts, transaction: Transaction): Promise<boolean> {
  const { Op } = await import('sequelize');
  const o = opts.origin;
  const full: any = { ...patch, updatedBy: o?.userId ?? null, updatedBySession: o?.session ?? null, version: getSequelize().literal('version + 1') };
  const w: any = { ...where };
  if (opts.baseVersion !== undefined) w[Op.or] = [{ version: opts.baseVersion }, ...(o?.session ? [{ updatedBy: o.userId, updatedBySession: o.session }] : [])];
  const [count] = await (model as any).update(full, { where: w, transaction });
  return count > 0;
}

function envSql(e: SqlEnvironment): IEnvironmentRecord {
  return { _id: e.id, id: e.id, workspaceId: e.workspaceId, name: e.name, variables: typeof e.variables === 'string' ? JSON.parse(e.variables) : e.variables, createdBy: e.createdBy, createdAt: e.createdAt, updatedAt: e.updatedAt, color: (e.color ?? null) as EnvSettings['color'], askBeforeSend: (e.askBeforeSend ?? null) as EnvSettings['askBeforeSend'], ...origin(e) };
}
function globalSql(g: SqlGlobalEnvironment): IGlobalEnvRecord {
  return { _id: g.id, id: g.id, workspaceId: g.workspaceId, variables: typeof g.variables === 'string' ? JSON.parse(g.variables) : g.variables, updatedAt: g.updatedAt, ...origin(g) };
}

export const EnvironmentRepository = {
  async findById(id: string, transaction?: Transaction): Promise<IEnvironmentRecord | null> {
    const e = await SqlEnvironment.findByPk(id, { transaction }); return e ? envSql(e) : null;
  },

  async findByWorkspace(workspaceId: string): Promise<IEnvironmentRecord[]> {
    return (await SqlEnvironment.findAll({ where: { workspaceId } })).map(envSql);
  },

  // Every write of an environment or Globals row goes through this repository: check -> write -> file references,
  // in one transaction.
  async create(data: { id?: string; workspaceId: string; name: string; variables?: IEnvVariable[]; createdBy: string } & EnvSettings, on: EnvWriteOn = {}): Promise<IEnvironmentRecord> {
    return inTransaction(async (t) => {
      const carried = on.from ? await carryVariables(on.from, data.workspaceId, data.variables || [], t) : data.variables || [];
      const variables = await checkVariables(data.workspaceId, carried, t);
      const made = envSql(await SqlEnvironment.create({ ...data, id: data.id ?? uuidv4(), variables: JSON.stringify(variables) }, { transaction: t }));
      if (ownerHashes('environment', variables).length) await FileRepository.setRefs(data.workspaceId, 'environment', made.id, variables, t);
      return made;
    }, on.transaction);
  },

  async update(id: string, data: Partial<IEnvironmentRecord>, opts: EnvSaveOpts): Promise<IEnvironmentRecord | null> {
    return inTransaction(async (t) => {
      const patch: any = {};
      if (data.color !== undefined) patch.color = data.color;
      if (data.askBeforeSend !== undefined) patch.askBeforeSend = data.askBeforeSend;
      // The settings alone are not an edit of the name or the variables: the version and its writer stay, so nobody's
      // unsaved variables are marked behind, and a save made on an older version still cannot pass for one of its own.
      if (data.name === undefined && !data.variables) {
        if (Object.keys(patch).length) await SqlEnvironment.update(patch, { where: { id }, transaction: t });
        return this.findById(id, t);
      }
      if (data.name !== undefined) patch.name = data.name;
      let variables: any;
      if (data.variables) {
        const row = await SqlEnvironment.findByPk(id, { attributes: ['workspaceId'], raw: true, transaction: t }) as any;
        if (!row) return null;
        variables = await checkVariables(row.workspaceId, data.variables, t);
        patch.variables = JSON.stringify(variables);
      }
      const ok = await casUpdate(SqlEnvironment, { id }, patch, opts, t);
      const current = await this.findById(id, t);
      if (!ok && current && opts.baseVersion !== undefined) throw new EnvStaleVersionError(current);
      if (ok && current && variables) await FileRepository.setRefs(current.workspaceId, 'environment', id, variables, t);
      return current;
    });
  },

  /** Deletes an environment and takes it off every collection it is attached to, in one transaction. Returns those collections' ids. */
  async delete(id: string): Promise<string[]> {
    return inTransaction(async (t) => {
      const env = await SqlEnvironment.findByPk(id, { attributes: ['workspaceId'], raw: true, transaction: t }) as any;
      const detached: string[] = [];
      if (env) {
        const rows = await SqlCollection.findAll({ where: { workspaceId: env.workspaceId, environmentIds: { [Op.like]: `%${id}%` } }, attributes: ['id', 'environmentIds'], raw: true, transaction: t }) as any[];
        for (const r of rows) {
          const list = parseEnvironmentIds(r.environmentIds);
          if (!list.includes(id)) continue;
          await SqlCollection.update({ environmentIds: JSON.stringify(list.filter((x) => x !== id)) }, { where: { id: r.id }, transaction: t });
          detached.push(String(r.id));
        }
      }
      await SqlEnvironment.destroy({ where: { id }, transaction: t });
      await FileRepository.setRefs('', 'environment', id, [], t);
      return detached;
    });
  },

  async findGlobal(workspaceId: string, transaction?: Transaction): Promise<IGlobalEnvRecord | null> {
    const g = await SqlGlobalEnvironment.findOne({ where: { workspaceId }, transaction }); return g ? globalSql(g) : null;
  },

  /** Without opts: the create-on-first-read / new-workspace path (no version bump, no origin). */
  async upsertGlobal(workspaceId: string, variables: IEnvVariable[], opts?: EnvSaveOpts, on: EnvWriteOn = {}): Promise<IGlobalEnvRecord> {
    // Race-safe: concurrent callers may both miss on find and one create hits the
    // unique(workspaceId) constraint - catch that and re-read.
    if (!(await SqlGlobalEnvironment.count({ where: { workspaceId }, transaction: on.transaction }))) {
      try {
        await SqlGlobalEnvironment.create({ id: uuidv4(), workspaceId, variables: '[]', updatedAt: new Date() } as any, { transaction: on.transaction });
      } catch (e: any) {
        if (e?.name !== 'SequelizeUniqueConstraintError') throw e;
      }
    }
    return inTransaction(async (t) => {
      const carried = on.from ? await carryVariables(on.from, workspaceId, variables, t) : variables;
      const checked = await checkVariables(workspaceId, carried, t);
      const patch = { variables: JSON.stringify(checked), updatedAt: new Date() };
      const ok = opts
        ? await casUpdate(SqlGlobalEnvironment, { workspaceId }, patch, opts, t)
        : (await SqlGlobalEnvironment.update(patch, { where: { workspaceId }, transaction: t }))[0] > 0;
      const current = (await this.findGlobal(workspaceId, t))!;
      if (!ok && opts?.baseVersion !== undefined) throw new EnvStaleVersionError(current);
      if (ok) await FileRepository.setRefs(workspaceId, 'global', current.id, checked, t);
      return current;
    }, on.transaction);
  },

  /**
   * Saves one file variable of an environment (`{ id }`) or of Globals (`{ workspaceId }`), on the server's own
   * current list: the caller's other unsaved edits never travel. `set.key` other than `key` renames.
   * CONFLICT-SESSION: always stamps a NULL session, so this save can never make somebody else's look like the
   * author's own. Null when the scope does not exist.
   */
  async patchVariable(scope: { id: string } | { workspaceId: string }, key: string, change: { set?: any; remove?: boolean }, userId: string):
    Promise<{ record: IEnvironmentRecord | IGlobalEnvRecord; variable: any | null } | null> {
    const isEnv = 'id' in scope;
    const model = isEnv ? SqlEnvironment : SqlGlobalEnvironment;
    // No row lock (portable): someone saving in between costs a retry on the version.
    for (let attempt = 0; attempt < 3; attempt++) {
      const done = await inTransaction(async (t) => {
        const current = isEnv ? await this.findById(scope.id, t) : await this.findGlobal(scope.workspaceId, t);
        if (!current) return null;
        const variables = [...(Array.isArray(current.variables) ? current.variables : [])] as any[];
        let at = variables.findIndex((v) => v?.key === key && v.type === 'file');
        if (at < 0) at = variables.findIndex((v) => v?.key === key);
        let variable: any = null;
        if (change.remove) {
          if (variables[at]?.type !== 'file') throw new EnvSaveError('This file variable no longer exists', 404);
          variables.splice(at, 1);
        } else {
          if (change.set.key !== key && variables.some((v) => v?.key === change.set.key)) throw new EnvSaveError(`A variable named "${change.set.key}" already exists`, 409);
          [variable] = await checkVariables(current.workspaceId, [{ ...change.set, type: 'file' }], t);
          if (at < 0) variables.push(variable); else variables[at] = variable;
        }
        const patch = { variables: JSON.stringify(variables), ...(isEnv ? {} : { updatedAt: new Date() }) };
        if (!(await casUpdate(model, { id: current.id }, patch, { origin: { userId, session: null }, baseVersion: current.version ?? 0 }, t))) return 'retry' as const;
        await FileRepository.setRefs(current.workspaceId, isEnv ? 'environment' : 'global', current.id, variables, t);
        return { record: (isEnv ? await this.findById(current.id, t) : await this.findGlobal(current.workspaceId, t))!, variable };
      });
      if (done !== 'retry') return done;
    }
    throw new EnvSaveError('Someone else is saving these variables. Try again.', 409);
  },
};
