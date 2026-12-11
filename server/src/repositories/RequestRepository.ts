import type { Transaction } from 'sequelize';
import { SqlRequest, SqlRequestSnapshot, SqlCollection, SqlFileRef } from '../db/sql-models';
import { FileRepository, bodyHashes } from './FileRepository';
import { getSequelize } from '../db/sequelize';
import { v4 as uuidv4 } from 'uuid';
import { openRowSecrets } from '../utils/fieldSecrets';
import { escapeLike, MAX_SEARCH_LENGTH } from '../utils/escapeLike';

export interface IRequestRecord {
  _id: string; id: string;
  collectionId: string;
  folderId: string | null;
  name: string;
  method: string;
  url: string;
  params: any[];
  headers: any[];
  auth: any;
  body: any;
  settings: any;
  preRequestScript: string;
  testScript: string;
  description: string;
  order: number;
  comments: any[];
  createdBy: string;
  updatedBy?: string | null;
  updatedBySession?: string | null;
  updatedByName?: string;
  version?: number;
  createdAt: Date;
  updatedAt: Date;
}

function sqlToRecord(r: SqlRequest): IRequestRecord {
  return {
    _id: r.id, id: r.id,
    collectionId: r.collectionId,
    folderId: r.folderId,
    name: r.name, method: r.method, url: r.url,
    params: typeof r.params === 'string' ? JSON.parse(r.params) : (r.params || []),
    headers: typeof r.headers === 'string' ? JSON.parse(r.headers) : (r.headers || []),
    auth: typeof r.auth === 'string' ? JSON.parse(r.auth) : (r.auth || { type: 'none' }),
    body: typeof r.body === 'string' ? JSON.parse(r.body) : (r.body || { mode: 'none' }),
    settings: typeof r.settings === 'string' ? (JSON.parse(r.settings || '{}') || {}) : (r.settings || {}),
    preRequestScript: r.preRequestScript,
    testScript: r.testScript,
    description: r.description,
    order: r.order,
    comments: typeof r.comments === 'string' ? JSON.parse(r.comments) : (r.comments || []),
    createdBy: r.createdBy,
    updatedBy: r.updatedBy ?? null,
    updatedBySession: r.updatedBySession ?? null,
    version: r.version ?? 0,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

/** Who wrote a version: the authenticated user and the client session (browser profile / Electron app); null = system. */
export type Origin = { userId: string; session: string | null };
type UpdateOpts = { transaction?: Transaction } & ({ silent: true } | { silent?: boolean; origin: Origin | null; baseVersion?: number });
/** A save named a base version, the stored one is newer and was not written by the same user + session. */
export class StaleVersionError extends Error {
  constructor(public current: IRequestRecord) { super('STALE'); }
}

/** Remembers which attached files a saved request uses (deleted requests are pruned by the file garbage collector). */
async function trackFiles(requestId: string, body: unknown, transaction?: Transaction): Promise<void> {
  if (!bodyHashes(body).length) return void (await SqlFileRef.destroy({ where: { ownerType: 'request', ownerId: requestId }, transaction }));
  const request = await SqlRequest.findByPk(requestId, { attributes: ['collectionId'], raw: true, transaction }) as any;
  const collection = request ? await SqlCollection.findByPk(request.collectionId, { attributes: ['workspaceId'], raw: true, transaction }) as any : null;
  if (collection) await FileRepository.setRefs(collection.workspaceId, 'request', requestId, body, transaction);
}

type NewRequest = Partial<IRequestRecord> & { name: string; collectionId: string; createdBy: string };
function toRow(data: NewRequest) {
  return {
    id: uuidv4(), ...data,
    folderId: data.folderId ?? null,
    params: JSON.stringify(data.params || []),
    headers: JSON.stringify(data.headers || []),
    auth: JSON.stringify(data.auth || { type: 'none' }),
    body: JSON.stringify(data.body || { mode: 'none' }),
    settings: JSON.stringify(data.settings || {}),
    comments: JSON.stringify(data.comments || []),
    preRequestScript: data.preRequestScript || '',
    testScript: data.testScript || '',
    description: data.description || '',
    order: data.order ?? 0,
  };
}

export const RequestRepository = {
  async findById(id: string, transaction?: Transaction): Promise<IRequestRecord | null> {
    const r = await SqlRequest.findByPk(id, { transaction }); return r ? sqlToRecord(r) : null;
  },

  async findByCollection(collectionId: string, transaction?: Transaction): Promise<IRequestRecord[]> {
    return (await SqlRequest.findAll({ where: { collectionId }, order: [['order', 'ASC']], transaction })).map(sqlToRecord);
  },

  async findByFolder(folderId: string): Promise<IRequestRecord[]> {
    return (await SqlRequest.findAll({ where: { folderId }, order: [['order', 'ASC']] })).map(sqlToRecord);
  },

  /** PERF-6: summaryOnly=true returns minimal fields to reduce wire payload */
  async findByCollections(collectionIds: string[], opts?: { summaryOnly?: boolean }): Promise<IRequestRecord[]> {
    if (!collectionIds.length) return [];
    const { Op } = await import('sequelize');
    const attrs = opts?.summaryOnly
      ? ['id', 'collectionId', 'folderId', 'name', 'method', 'url', 'order', 'updatedAt']
      : undefined;
    const rows = await SqlRequest.findAll({
      where: { collectionId: { [Op.in]: collectionIds } },
      order: [['order', 'ASC']],
      attributes: attrs as any,
    });
    return rows.map(r => opts?.summaryOnly ? ({
      _id: r.id, id: r.id,
      collectionId: r.collectionId,
      folderId: r.folderId,
      name: r.name,
      method: r.method || 'GET',
      url: (r as any).url || '',
      order: r.order,
      updatedAt: r.updatedAt,
      // Stub out fields not fetched
      params: [], headers: [], auth: { type: 'none' }, body: { mode: 'none' }, settings: {},
      preRequestScript: '', testScript: '', description: '', comments: [],
      createdBy: '', createdAt: new Date(),
    }) as IRequestRecord : sqlToRecord(r));
  },

  /**
   * Full-mode requests of the collections as the JSON array text findByCollections would produce (same keys, order and
   * values), built from raw rows: the stored JSON column text is passed through instead of parsed and stringified again.
   * Only auth and settings are touched, and only when they hold a sealed secret (those are opened first).
   */
  async findJsonByCollections(collectionIds: string[]): Promise<string> {
    if (!collectionIds.length) return '[]';
    const { Op } = await import('sequelize');
    const rows = await SqlRequest.findAll({ where: { collectionId: { [Op.in]: collectionIds } }, order: [['order', 'ASC']], raw: true }) as any[];
    const str = JSON.stringify;
    const json = (v: unknown, d: unknown) => (typeof v === 'string' && v !== '' ? v : str(v ?? d));
    const iso = (v: unknown) => str(v instanceof Date ? v : new Date(v as any));
    const parts = rows.map((r) => {
      if ((typeof r.auth === 'string' && r.auth.includes('v1.gcm.')) || (typeof r.settings === 'string' && r.settings.includes('v1.gcm.'))) openRowSecrets('requests', r);
      return '{"_id":' + str(r.id) + ',"id":' + str(r.id) + ',"collectionId":' + str(r.collectionId) + ',"folderId":' + str(r.folderId)
        + ',"name":' + str(r.name) + ',"method":' + str(r.method) + ',"url":' + str(r.url)
        + ',"params":' + json(r.params, []) + ',"headers":' + json(r.headers, []) + ',"auth":' + json(r.auth, { type: 'none' }) + ',"body":' + json(r.body, { mode: 'none' }) + ',"settings":' + json(r.settings, {})
        + ',"preRequestScript":' + str(r.preRequestScript) + ',"testScript":' + str(r.testScript) + ',"description":' + str(r.description) + ',"order":' + str(r.order)
        + ',"comments":' + json(r.comments, []) + ',"createdBy":' + str(r.createdBy) + ',"updatedBy":' + str(r.updatedBy ?? null)
        + ',"updatedBySession":' + str(r.updatedBySession ?? null) + ',"version":' + str(r.version ?? 0)
        + ',"createdAt":' + iso(r.createdAt) + ',"updatedAt":' + iso(r.updatedAt) + '}';
    });
    return '[' + parts.join(',') + ']';
  },

  /** Collection file import. A collection file carries no attached files, so there are no file refs to track. */
  async bulkCreate(requests: NewRequest[], transaction: Transaction): Promise<void> {
    for (let i = 0; i < requests.length; i += 500) await SqlRequest.bulkCreate(requests.slice(i, i + 500).map(toRow), { transaction });
  },

  async create(data: NewRequest, transaction?: Transaction): Promise<IRequestRecord> {
    const created = sqlToRecord(await SqlRequest.create(toRow(data), { transaction }));
    if (bodyHashes(data.body).length) await trackFiles(created._id, data.body, transaction);
    return created;
  },

  // `silent` leaves updatedAt alone: a pure move isn't a content change, and bumping it
  // makes the owner's own open tab look conflicted with the server.
  async update(id: string, data: Partial<IRequestRecord>, opts: UpdateOpts): Promise<IRequestRecord | null> {
    const transaction = opts?.transaction;
    const patch: any = { ...data };
    if (data.params !== undefined) patch.params = JSON.stringify(data.params);
    if (data.headers !== undefined) patch.headers = JSON.stringify(data.headers);
    if (data.auth !== undefined) patch.auth = JSON.stringify(data.auth);
    if (data.body !== undefined) patch.body = JSON.stringify(data.body);
    if (data.settings !== undefined) patch.settings = JSON.stringify(data.settings);
    if (data.comments !== undefined) patch.comments = JSON.stringify(data.comments);
    delete patch.version; delete patch.updatedBy; delete patch.updatedBySession;
    const where: any = { id };
    if (!opts?.silent && opts && 'origin' in opts) {
      // A content write: stamp who wrote it and bump the version, in the same UPDATE.
      const origin = opts.origin;
      patch.updatedBy = origin?.userId ?? null;
      patch.updatedBySession = origin?.session ?? null;
      patch.version = getSequelize().literal('version + 1');
      if (opts.baseVersion !== undefined) {
        // Compare-and-set: the version the client edited, or a newer one written by this same user + session.
        // A NULL session (old client, system write) never matches, so it stays foreign.
        const { Op } = await import('sequelize');
        where[Op.or] = [{ version: opts.baseVersion }, ...(origin?.session ? [{ updatedBy: origin.userId, updatedBySession: origin.session }] : [])];
      }
    }
    const [count] = await SqlRequest.update(patch, { where, silent: opts?.silent, transaction });
    if (!count) {
      const current = await this.findById(id, transaction);
      if (current && opts && !opts.silent && 'baseVersion' in opts && opts.baseVersion !== undefined) throw new StaleVersionError(current);
      return current;
    }
    // Snapshots follow their request to another collection.
    if (data.collectionId !== undefined) await SqlRequestSnapshot.update({ collectionId: data.collectionId }, { where: { requestId: id }, transaction });
    if (data.body !== undefined) await trackFiles(id, data.body, transaction);
    return this.findById(id, transaction);
  },

  async delete(id: string, transaction?: Transaction): Promise<void> {
    await SqlRequestSnapshot.destroy({ where: { requestId: id }, transaction });
    await SqlRequest.destroy({ where: { id }, transaction });
  },

  async deleteByCollection(collectionId: string): Promise<void> {
    await SqlRequestSnapshot.destroy({ where: { collectionId } });
    await SqlRequest.destroy({ where: { collectionId } });
  },

  async deleteByFolder(folderId: string): Promise<void> {
    const ids = (await SqlRequest.findAll({ where: { folderId }, attributes: ['id'], raw: true }) as Array<{ id: string }>).map(r => r.id);
    if (ids.length) await SqlRequestSnapshot.destroy({ where: { requestId: ids } });
    await SqlRequest.destroy({ where: { folderId } });
  },

  async countInCollection(collectionId: string, folderId: string | null): Promise<number> {
    return SqlRequest.count({ where: { collectionId, folderId: folderId ?? null } });
  },

  async searchInWorkspace(term: string, collectionIds: string[]): Promise<IRequestRecord[]> {
    if (!term || !collectionIds.length) return [];
    const { Op } = await import('sequelize');
    term = escapeLike(term.substring(0, MAX_SEARCH_LENGTH));
    return (await SqlRequest.findAll({
      where: {
        collectionId: { [Op.in]: collectionIds },
        [Op.or]: [{ name: { [Op.like]: `%${term}%` } }, { url: { [Op.like]: `%${term}%` } }],
      },
      limit: 200,
    })).map(sqlToRecord);
  },
};
