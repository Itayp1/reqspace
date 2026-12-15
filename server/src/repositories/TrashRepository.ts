import { Op, Transaction, type ModelStatic, type Model } from 'sequelize';
import { v4 as uuidv4 } from 'uuid';
import { getSequelize } from '../db/sequelize';
import {
  SqlCollection, SqlFolder, SqlRequest, SqlRequestSnapshot, SqlApiSchema,
  SqlFileRef, SqlTrashEntry, SqlTrashItem, SqlUser, SqlWorkspaceMember,
} from '../db/sql-models';
import { CascadeRepository, type DetachedFork } from './CascadeRepository';

/** Deletions kept per workspace; the oldest drops off when a newer one arrives. */
export const TRASH_KEEP = 100;
const CHUNK = 200;

type Kind = 'collection' | 'folder' | 'request' | 'snapshot' | 'apiSchema';
type Row = Record<string, any>;

/** In restore (insert) order: parents before children. */
const MODELS: Array<[Kind, ModelStatic<Model>]> = [
  ['collection', SqlCollection], ['apiSchema', SqlApiSchema], ['folder', SqlFolder], ['request', SqlRequest], ['snapshot', SqlRequestSnapshot],
];
const DATES = ['createdAt', 'updatedAt', 'refreshedAt'];

export class TrashError extends Error {
  constructor(message: string, public status: number) { super(message); }
}

// Rows are read and written raw, so sealed secrets stay sealed.
const rows = async (model: ModelStatic<Model>, where: any, transaction: Transaction): Promise<Row[]> =>
  await model.findAll({ where, raw: true, transaction }) as unknown as Row[];

async function drop(entryIds: string[], transaction: Transaction): Promise<void> {
  if (!entryIds.length) return;
  await SqlTrashItem.destroy({ where: { entryId: { [Op.in]: entryIds } }, transaction });
  await SqlFileRef.destroy({ where: { ownerType: 'trash', ownerId: { [Op.in]: entryIds } }, transaction });
  await SqlTrashEntry.destroy({ where: { id: { [Op.in]: entryIds } }, transaction });
}

// IMMEDIATE: SQLite takes the write lock up front instead of failing when a read has to become a write.
const inTransaction = <T>(run: (t: Transaction) => Promise<T>) =>
  getSequelize().transaction({ type: Transaction.TYPES.IMMEDIATE }, run);

export const TrashRepository = {
  /** Copies a deleted collection, with everything in it, into the recycle bin, then removes it. Null when it is already gone. */
  moveToTrash(id: string, userId: string): Promise<{ detached: DetachedFork[] } | null> {
    return inTransaction(async (t) => {
      const [collection] = await rows(SqlCollection, { id }, t);
      if (!collection) return null;
      const collectionId: string = collection.id;

      const found: Partial<Record<Kind, Row[]>> = { collection: [collection] };
      found.apiSchema = await rows(SqlApiSchema, { collectionId }, t);
      found.folder = await rows(SqlFolder, { collectionId }, t);
      found.request = await rows(SqlRequest, { collectionId }, t);
      found.snapshot = await rows(SqlRequestSnapshot, { collectionId }, t);

      const entryId = uuidv4();
      await SqlTrashEntry.create({
        id: entryId, workspaceId: collection.workspaceId, itemType: 'collection', itemId: id, name: collection.name, collectionId,
        location: '', requestCount: found.request!.length, deletedBy: userId, deletedAt: new Date(),
      }, { transaction: t });

      // The bin takes over the file references, so the file cleanup keeps the files.
      const owned = [...found.request!, ...(found.snapshot ?? [])].map((r) => r.id);
      const files = new Map<string, string[]>();
      for (let i = 0; i < owned.length; i += CHUNK) {
        const where = { ownerType: { [Op.in]: ['request', 'snapshot'] }, ownerId: { [Op.in]: owned.slice(i, i + CHUNK) } };
        for (const ref of await rows(SqlFileRef, where, t)) files.set(ref.ownerId, [...(files.get(ref.ownerId) ?? []), ref.sha256]);
        await SqlFileRef.update({ ownerType: 'trash', ownerId: entryId }, { where, transaction: t });
      }

      const items = MODELS.flatMap(([kind]) => (found[kind] ?? []).map((row) => ({ entryId, kind, payload: JSON.stringify({ row, files: files.get(row.id) }) })));
      for (let i = 0; i < items.length; i += CHUNK) await SqlTrashItem.bulkCreate(items.slice(i, i + CHUNK), { transaction: t });

      const detached = await CascadeRepository.deleteCollectionTree(id, t);

      const old = await SqlTrashEntry.findAll({
        where: { workspaceId: collection.workspaceId }, attributes: ['id'], order: [['deletedAt', 'DESC'], ['id', 'DESC']],
        offset: TRASH_KEEP, limit: TRASH_KEEP, raw: true, transaction: t,
      }) as unknown as Array<{ id: string }>;
      await drop(old.map((e) => e.id), t);

      return { detached };
    });
  },

  /** A folder or request is deleted for good: no bin entry, and its attached files are released. Returns the removed folder ids. */
  deleteForGood(type: 'folder' | 'request', id: string): Promise<string[]> {
    return inTransaction(async (t) => {
      const folderIds = type === 'folder' ? await CascadeRepository.folderSubtreeIds(id, t) : [];
      if (type === 'folder' && !folderIds.length) return [];
      // The whole subtree of a folder: nested folders and the requests inside any of them.
      const requestIds = (await rows(SqlRequest, type === 'folder' ? { folderId: { [Op.in]: folderIds } } : { id }, t)).map((r) => r.id);
      const snapshotIds = requestIds.length ? (await rows(SqlRequestSnapshot, { requestId: { [Op.in]: requestIds } }, t)).map((s) => s.id) : [];
      const owners = [...requestIds, ...snapshotIds];
      if (owners.length) await SqlFileRef.destroy({ where: { ownerType: { [Op.in]: ['request', 'snapshot'] }, ownerId: { [Op.in]: owners } }, transaction: t });
      if (requestIds.length) {
        await SqlRequestSnapshot.destroy({ where: { requestId: { [Op.in]: requestIds } }, transaction: t });
        await SqlRequest.destroy({ where: { id: { [Op.in]: requestIds } }, transaction: t });
      }
      if (folderIds.length) await SqlFolder.destroy({ where: { id: { [Op.in]: folderIds } }, transaction: t });
      return folderIds;
    });
  },

  /** The workspace's recycle bin (deleted collections only), newest first. */
  async list(workspaceId: string): Promise<Row[]> {
    const entries = await SqlTrashEntry.findAll({ where: { workspaceId, itemType: 'collection' }, order: [['deletedAt', 'DESC'], ['id', 'DESC']], limit: TRASH_KEEP, raw: true }) as unknown as Row[];
    const users = await SqlUser.findAll({ where: { id: [...new Set(entries.map((e) => e.deletedBy))] }, attributes: ['id', 'name'], raw: true }) as unknown as Row[];
    const names = new Map(users.map((u) => [u.id, u.name]));
    return entries.map(({ id, ...e }) => ({ _id: id, ...e, deletedByName: names.get(e.deletedBy) ?? 'Unknown user' }));
  },

  async find(workspaceId: string, entryId: string): Promise<Row | null> {
    return await SqlTrashEntry.findOne({ where: { id: entryId, workspaceId, itemType: 'collection' }, raw: true }) as unknown as Row | null;
  },

  /** The access columns (collection-access-spec) of a deleted collection, as they were when it was removed. */
  async deletedAccess(entryId: string): Promise<{ workspaceId: string; access: string; roles: unknown } | null> {
    const item = await SqlTrashItem.findOne({ where: { entryId, kind: 'collection' }, raw: true }) as unknown as Row | null;
    if (!item) return null;
    const row = JSON.parse(item.payload).row;
    return { workspaceId: row.workspaceId, access: row.access ?? 'everyone', roles: row.roles ?? '[]' };
  },

  /** The collection roles that applied when a deleted collection was removed. */
  async deletedRoles(entryId: string): Promise<Array<{ userId: string; role: string }>> {
    const item = await SqlTrashItem.findOne({ where: { entryId, kind: 'collection' }, raw: true }) as unknown as Row | null;
    return item ? JSON.parse(JSON.parse(item.payload).row.roles || '[]') : [];
  },

  /** Puts a deleted collection back with its original ids, folders and requests. */
  restore(workspaceId: string, entryId: string): Promise<{ itemType: 'collection'; collectionId: string }> {
    return inTransaction(async (t) => {
      const [entry] = await rows(SqlTrashEntry, { id: entryId, workspaceId, itemType: 'collection' }, t);
      // Deleting the header first claims it: a second restore of the same entry finds nothing.
      if (!entry || !(await SqlTrashEntry.destroy({ where: { id: entryId }, transaction: t }))) throw new TrashError('This item is no longer in the recycle bin', 404);

      const saved: Partial<Record<Kind, Array<{ row: Row; files?: string[] }>>> = {};
      for (const i of await SqlTrashItem.findAll({ where: { entryId }, order: [['id', 'ASC']], raw: true, transaction: t }) as unknown as Row[]) {
        (saved[i.kind as Kind] ??= []).push(JSON.parse(i.payload));
      }

      // A person who left the workspace while the collection was in the bin leaves its list, also when they came back
      // since (joined after it was deleted); pending emails stay.
      for (const { row } of saved.collection ?? []) {
        const deletedAt = new Date(entry.deletedAt).getTime();
        const members = new Set((await rows(SqlWorkspaceMember, { workspaceId: row.workspaceId }, t))
          .filter((m) => !m.joinedAt || new Date(m.joinedAt).getTime() < deletedAt).map((m) => String(m.userId)));
        let list: any = row.roles;
        try { list = typeof list === 'string' ? JSON.parse(list || '[]') : list; } catch { list = []; }
        if (Array.isArray(list)) row.roles = JSON.stringify(list.filter((e: any) => !e?.userId || members.has(String(e.userId))));
      }

      // R5-RESTORE-DUP-NAME: a restored collection next to a same-named one gets "(restored)" (then "(restored 2)").
      const top = saved.collection?.find(({ row }) => row.id === entry.itemId)?.row;
      if (top) {
        const taken = new Set((await rows(SqlCollection, { workspaceId }, t)).map((r) => String(r.name).trim().toLowerCase()));
        if (taken.has(String(top.name).trim().toLowerCase())) {
          const base = top.name;
          let n = 1;
          let next = `${base} (restored)`;
          while (taken.has(next.toLowerCase())) next = `${base} (restored ${++n})`;
          top.name = next;
        }
      }

      for (const [kind, model] of MODELS) {
        const columns = Object.keys(model.getAttributes());
        const list = (saved[kind] ?? []).map(({ row }) => Object.fromEntries(
          columns.filter((c) => c in row).map((c) => [c, DATES.includes(c) && row[c] ? new Date(row[c]) : row[c]]),
        ));
        // bulkInsert skips the model setters, which would seal the secrets a second time.
        for (let i = 0; i < list.length; i += CHUNK) await getSequelize().getQueryInterface().bulkInsert(model.getTableName() as string, list.slice(i, i + CHUNK), { transaction: t });
        if (kind === 'request' || kind === 'snapshot') {
          const refs = (saved[kind] ?? []).flatMap(({ row, files }) => (files ?? []).map((sha256) => ({ workspaceId, sha256, ownerType: kind, ownerId: row.id })));
          if (refs.length) await SqlFileRef.bulkCreate(refs, { transaction: t });
        }
      }

      await drop([entryId], t);
      return { itemType: 'collection', collectionId: entry.collectionId };
    });
  },

  /** Removes one entry, or the whole bin of the workspace, for good. Returns how many entries went. */
  purge(workspaceId: string, entryId?: string): Promise<number> {
    return inTransaction(async (t) => {
      const ids = (await rows(SqlTrashEntry, { workspaceId, ...(entryId ? { id: entryId } : {}) }, t)).map((e) => e.id);
      await drop(ids, t);
      return ids.length;
    });
  },
};
