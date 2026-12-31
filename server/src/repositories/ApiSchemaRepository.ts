import type { Transaction } from 'sequelize';
import { forUpdate } from '../db/dialect';
import { SqlApiSchema } from '../db/sql-models';
import { v4 as uuidv4 } from 'uuid';

export interface IApiSchemaSummary {
  _id: string; id: string;
  collectionId: string;
  kind: string;
  name: string;
  sourceUrl: string | null;
  /** Where the stored copy came from: url | file | paste (null: imported before 1.10.25). */
  sourceKind: string | null;
  sha256: string;
  sizeBytes: number;
  createdBy: string;
  createdAt: Date;
  refreshedAt: Date | null;
  refreshedBy: string | null;
}

export interface IApiSchemaRecord extends IApiSchemaSummary {
  files: string;
  validation: string;
}

const SUMMARY_FIELDS = ['id', 'collectionId', 'kind', 'name', 'sourceUrl', 'sourceKind', 'sha256', 'sizeBytes', 'createdBy', 'createdAt', 'refreshedAt', 'refreshedBy'];

function summary(s: any): IApiSchemaSummary {
  return {
    _id: s.id, id: s.id, collectionId: s.collectionId, kind: s.kind, name: s.name, sourceUrl: s.sourceUrl ?? null, sourceKind: s.sourceKind ?? null,
    sha256: s.sha256, sizeBytes: s.sizeBytes, createdBy: s.createdBy, createdAt: s.createdAt, refreshedAt: s.refreshedAt ?? null, refreshedBy: s.refreshedBy ?? null,
  };
}

export type ApiSchemaPatch = Partial<Pick<IApiSchemaRecord, 'files' | 'validation' | 'sha256' | 'sizeBytes' | 'sourceUrl' | 'sourceKind' | 'refreshedAt' | 'refreshedBy'>>;

export const ApiSchemaRepository = {
  /** The documents a collection export carries: only this collection's, without the (large) validation set. */
  async findForExport(collectionId: string, ids: string[]): Promise<Pick<IApiSchemaRecord, 'id' | 'kind' | 'name' | 'sourceUrl' | 'sourceKind' | 'files'>[]> {
    if (!ids.length) return [];
    const rows = await SqlApiSchema.findAll({ where: { collectionId, id: ids }, attributes: ['id', 'kind', 'name', 'sourceUrl', 'sourceKind', 'files'], order: [['createdAt', 'ASC']] });
    return rows.map((r) => r.get({ plain: true }) as any);
  },

  /** Collection file import: ids are the caller's. Small batches, each row can be megabytes. */
  async bulkCreate(rows: (Omit<IApiSchemaRecord, '_id' | 'createdAt' | 'refreshedAt' | 'refreshedBy'>)[], transaction: Transaction): Promise<void> {
    for (let i = 0; i < rows.length; i += 5) await SqlApiSchema.bulkCreate(rows.slice(i, i + 5), { transaction });
  },

  async create(data: { collectionId: string; kind: string; name: string; sourceUrl?: string | null; sourceKind?: string | null; files: string; validation: string; sha256: string; sizeBytes: number; createdBy: string; refreshedAt?: Date | null; refreshedBy?: string | null }): Promise<IApiSchemaRecord> {
    const row = await SqlApiSchema.create({ id: uuidv4(), ...data, sourceUrl: data.sourceUrl ?? null, sourceKind: data.sourceKind ?? null });
    return { ...summary(row), files: row.files, validation: row.validation };
  },

  /** `lock`: SELECT ... FOR UPDATE inside the transaction (ignored by SQLite, which serialises writers). */
  async findById(id: string, transaction?: Transaction, lock = false): Promise<IApiSchemaRecord | null> {
    const row = await SqlApiSchema.findByPk(id, lock && transaction ? forUpdate(transaction) : { transaction });
    return row ? { ...summary(row), files: row.files, validation: row.validation } : null;
  },

  /** Rows without the (large) documents. */
  async findByCollection(collectionId: string): Promise<IApiSchemaSummary[]> {
    const rows = await SqlApiSchema.findAll({ where: { collectionId }, attributes: SUMMARY_FIELDS, order: [['createdAt', 'ASC']] });
    return rows.map(summary);
  },

  /** Which of these collections have at least one stored schema (one cheap query for the whole tree). */
  async collectionsWithSchemas(collectionIds: string[]): Promise<Set<string>> {
    if (!collectionIds.length) return new Set();
    const rows = await SqlApiSchema.findAll({ where: { collectionId: collectionIds }, attributes: ['collectionId'], group: ['collectionId'], raw: true }) as any[];
    return new Set(rows.map((r) => String(r.collectionId)));
  },

  /** Replaces the prepared validation set (an upgrade to a newer format, rebuilt from the stored files). */
  async updateValidation(id: string, validation: string, sha256: string): Promise<void> {
    await SqlApiSchema.update({ validation, sha256 }, { where: { id } });
  },

  /** A refresh (new documents, set and hash, refreshedAt/By) or a new source URL. */
  async update(id: string, patch: ApiSchemaPatch, transaction?: Transaction): Promise<void> {
    await SqlApiSchema.update(patch, { where: { id }, transaction });
  },

  async delete(id: string): Promise<void> {
    await SqlApiSchema.destroy({ where: { id } });
  },
};
