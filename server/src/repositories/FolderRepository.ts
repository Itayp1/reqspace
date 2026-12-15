import type { Transaction } from 'sequelize';
import { SqlFolder } from '../db/sql-models';
import { getSequelize } from '../db/sequelize';
import { SettingsStaleError } from './CollectionRepository';
import { v4 as uuidv4 } from 'uuid';

export interface IFolderRecord {
  _id: string; id: string;
  collectionId: string;
  parentFolderId: string | null;
  name: string;
  description: string;
  auth: any;
  preRequestScript: string;
  testScript: string;
  order: number;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

function sqlToRecord(f: SqlFolder): IFolderRecord {
  return {
    _id: f.id, id: f.id, collectionId: f.collectionId, parentFolderId: f.parentFolderId,
    name: f.name, description: f.description,
    auth: typeof f.auth === 'string' ? JSON.parse(f.auth || '{"type":"inherit"}') : (f.auth || { type: 'inherit' }),
    preRequestScript: f.preRequestScript, testScript: f.testScript, order: f.order, version: f.version ?? 0,
    createdAt: f.createdAt, updatedAt: f.updatedAt,
  };
}

type NewFolder = { id?: string; collectionId: string; name: string; parentFolderId?: string | null; description?: string; auth?: any; preRequestScript?: string; testScript?: string; order?: number };
const toRow = (data: NewFolder) => ({ id: data.id ?? uuidv4(), collectionId: data.collectionId, name: data.name, parentFolderId: data.parentFolderId ?? null, description: data.description || '', auth: JSON.stringify(data.auth || { type: 'inherit' }), preRequestScript: data.preRequestScript || '', testScript: data.testScript || '', order: data.order ?? 0 });

export const FolderRepository = {
  async findById(id: string): Promise<IFolderRecord | null> {
    const f = await SqlFolder.findByPk(id); return f ? sqlToRecord(f) : null;
  },

  async findByCollection(collectionId: string, transaction?: Transaction): Promise<IFolderRecord[]> {
    return (await SqlFolder.findAll({ where: { collectionId }, order: [['order', 'ASC']], transaction })).map(sqlToRecord);
  },

  async findByCollections(collectionIds: string[]): Promise<IFolderRecord[]> {
    if (!collectionIds.length) return [];
    const { Op } = await import('sequelize');
    return (await SqlFolder.findAll({ where: { collectionId: { [Op.in]: collectionIds } }, order: [['order', 'ASC']] })).map(sqlToRecord);
  },

  async create(data: NewFolder, transaction?: Transaction): Promise<IFolderRecord> {
    return sqlToRecord(await SqlFolder.create(toRow(data), { transaction }));
  },

  /** Collection file import: parents come before their children. */
  async bulkCreate(folders: NewFolder[], transaction: Transaction): Promise<void> {
    for (let i = 0; i < folders.length; i += 500) await SqlFolder.bulkCreate(folders.slice(i, i + 500).map(toRow), { transaction });
  },

  async countInCollection(collectionId: string, parentFolderId: string | null): Promise<number> {
    return SqlFolder.count({ where: { collectionId, parentFolderId: parentFolderId ?? null } });
  },

  async deleteByParent(parentFolderId: string): Promise<void> {
    await SqlFolder.destroy({ where: { parentFolderId } });
  },

  async update(id: string, data: Partial<IFolderRecord>, opts?: { origin: { userId: string; session: string | null }; baseVersion?: number }): Promise<IFolderRecord | null> {
    const patch: any = { ...data };
    delete patch.version;
    const where: any = { id };
    if (opts) {
      // A settings write (see CollectionRepository.update): bump the version, compare-and-set when a base version is named.
      patch.updatedBy = opts.origin.userId;
      patch.updatedBySession = opts.origin.session;
      patch.version = getSequelize().literal('version + 1');
      if (opts.baseVersion !== undefined) {
        // Only the settings dialog sends a version, and it reopens on the newest one: another tab of the same browser is a
        // conflict too (R6-SETTINGS-SAME-SESSION), unlike request saves.
        where.version = opts.baseVersion;
      }
    }
    // `undefined` means "not supplied"; an explicit auth is a real change.
    if (data.auth !== undefined) patch.auth = JSON.stringify(data.auth);
    const [count] = await SqlFolder.update(patch, { where });
    if (!count && opts?.baseVersion !== undefined) {
      const row = await SqlFolder.findByPk(id);
      if (row) throw new SettingsStaleError(sqlToRecord(row), row.updatedBy ?? null);
    }
    return this.findById(id);
  },

  async delete(id: string): Promise<void> {
    await SqlFolder.destroy({ where: { id } });
  },

  async deleteByCollection(collectionId: string): Promise<void> {
    await SqlFolder.destroy({ where: { collectionId } });
  },
};
