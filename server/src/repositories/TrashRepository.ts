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

export type TrashType = 'collection' | 'folder' | 'request';
type Kind = TrashType | 'snapshot' | 'apiSchema';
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
  /** Copies what the deletion removes into the recycle bin, then removes it. Null when the item is already gone. */
  moveToTrash(type: TrashType, id: string, userId: string): Promise<{ folderIds: string[]; detached: DetachedFork[] } | null> {
    return inTransaction(async (t) => {
      const [item] = await rows(MODELS.find(([k]) => k === type)![1], { id }, t);
      if (!item) return null;
      const collectionId: string = type === 'collection' ? item.id : item.collectionId;
      const [collection] = await rows(SqlCollection, { id: collectionId }, t);
      if (!collection) return null;

      const found: Partial<Record<Kind, Row[]>> = {};
      let folderIds: string[] = [];
      if (type === 'collection') {
        found.collection = [item];
        found.apiSchema = await rows(SqlApiSchema, { collectionId }, t);
        found.folder = await rows(SqlFolder, { collectionId }, t);
        found.request = await rows(SqlRequest, { collectionId }, t);
        found.snapshot = await rows(SqlRequestSnapshot, { collectionId }, t);
        folderIds = found.folder.map((f) => f.id);
      } else {
        if (type === 'folder') {
          folderIds = await CascadeRepository.folderSubtreeIds(id, t);
          found.folder = await rows(SqlFolder, { id: { [Op.in]: folderIds } }, t);
          found.request = await rows(SqlRequest, { folderId: { [Op.in]: folderIds } }, t);
        } else {
          found.request = [item];
        }
        found.snapshot = await rows(SqlRequestSnapshot, { requestId: { [Op.in]: found.request.map((r) => r.id) } }, t);
      }

      // "Collection / Folder / Subfolder": where the item was.
      const path: string[] = [];
      if (type !== 'collection') {
        const folders = new Map((await rows(SqlFolder, { collectionId }, t)).map((f) => [f.id, f]));
        for (let f = folders.get(type === 'folder' ? item.parentFolderId : item.folderId); f && path.length < 50; f = folders.get(f.parentFolderId)) path.unshift(f.name);
        path.unshift(collection.name);
      }

      const entryId = uuidv4();
      await SqlTrashEntry.create({
        id: entryId, workspaceId: collection.workspaceId, itemType: type, itemId: id, name: item.name, collectionId,
        location: path.join(' / '), requestCount: found.request!.length, deletedBy: userId, deletedAt: new Date(),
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

      let detached: DetachedFork[] = [];
      if (type === 'collection') detached = await CascadeRepository.deleteCollectionTree(id, t);
      else if (type === 'folder') await CascadeRepository.deleteFolderTree(id, t);
      else {
        await SqlRequestSnapshot.destroy({ where: { requestId: id }, transaction: t });
        await SqlRequest.destroy({ where: { id }, transaction: t });
      }

      const old = await SqlTrashEntry.findAll({
        where: { workspaceId: collection.workspaceId }, attributes: ['id'], order: [['deletedAt', 'DESC'], ['id', 'DESC']],
        offset: TRASH_KEEP, limit: TRASH_KEEP, raw: true, transaction: t,
      }) as unknown as Array<{ id: string }>;
      await drop(old.map((e) => e.id), t);

      return { folderIds, detached };
    });
  },

  /** The workspace's recycle bin, newest first. */
  async list(workspaceId: string): Promise<Row[]> {
    const entries = await SqlTrashEntry.findAll({ where: { workspaceId }, order: [['deletedAt', 'DESC'], ['id', 'DESC']], limit: TRASH_KEEP, raw: true }) as unknown as Row[];
    const users = await SqlUser.findAll({ where: { id: [...new Set(entries.map((e) => e.deletedBy))] }, attributes: ['id', 'name'], raw: true }) as unknown as Row[];
    const names = new Map(users.map((u) => [u.id, u.name]));
    return entries.map(({ id, ...e }) => ({ _id: id, ...e, deletedByName: names.get(e.deletedBy) ?? 'Unknown user' }));
  },

  async find(workspaceId: string, entryId: string): Promise<Row | null> {
    return await SqlTrashEntry.findOne({ where: { id: entryId, workspaceId }, raw: true }) as unknown as Row | null;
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

  /** Puts an entry back with its original ids. A parent folder that no longer exists means the collection root. */
  restore(workspaceId: string, entryId: string): Promise<{ itemType: TrashType; collectionId: string }> {
    return inTransaction(async (t) => {
      const [entry] = await rows(SqlTrashEntry, { id: entryId, workspaceId }, t);
      // Deleting the header first claims it: a second restore of the same entry finds nothing.
      if (!entry || !(await SqlTrashEntry.destroy({ where: { id: entryId }, transaction: t }))) throw new TrashError('This item is no longer in the recycle bin', 404);

      const [collection] = await rows(SqlCollection, { id: entry.collectionId }, t);
      if (entry.itemType !== 'collection' && collection?.workspaceId !== workspaceId) {
        const name = entry.location.split(' / ')[0];
        throw new TrashError(`Restore the collection "${name}" first`, 409);
      }

      const saved: Partial<Record<Kind, Array<{ row: Row; files?: string[] }>>> = {};
      for (const i of await SqlTrashItem.findAll({ where: { entryId }, order: [['id', 'ASC']], raw: true, transaction: t }) as unknown as Row[]) {
        (saved[i.kind as Kind] ??= []).push(JSON.parse(i.payload));
      }

      const folders = new Set<string>([
        ...(await rows(SqlFolder, { collectionId: entry.collectionId }, t)).map((f) => f.id),
        ...(saved.folder ?? []).map((f) => f.row.id),
      ]);
      for (const { row } of saved.folder ?? []) if (row.parentFolderId && !folders.has(row.parentFolderId)) row.parentFolderId = null;
      for (const { row } of saved.request ?? []) if (row.folderId && !folders.has(row.folderId)) row.folderId = null;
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

      // R5-RESTORE-DUP-NAME: the restored item next to a same-named one gets "(restored)" (then "(restored 2)").
      const top = saved[entry.itemType as Kind]?.find(({ row }) => row.id === entry.itemId)?.row;
      if (top) {
        const siblings = entry.itemType === 'collection'
          ? await rows(SqlCollection, { workspaceId }, t)
          : entry.itemType === 'folder'
            ? await rows(SqlFolder, { collectionId: entry.collectionId, parentFolderId: top.parentFolderId ?? null }, t)
            : await rows(SqlRequest, { collectionId: entry.collectionId, folderId: top.folderId ?? null }, t);
        const taken = new Set(siblings.map((r) => String(r.name).trim().toLowerCase()));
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
      return { itemType: entry.itemType, collectionId: entry.collectionId };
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
