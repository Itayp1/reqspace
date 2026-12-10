import { SqlApiSchema } from '../db/sql-models';
import { v4 as uuidv4 } from 'uuid';

export interface IApiSchemaSummary {
  _id: string; id: string;
  collectionId: string;
  kind: string;
  name: string;
  sourceUrl: string | null;
  sha256: string;
  sizeBytes: number;
  createdBy: string;
  createdAt: Date;
}

export interface IApiSchemaRecord extends IApiSchemaSummary {
  files: string;
  validation: string;
}

const SUMMARY_FIELDS = ['id', 'collectionId', 'kind', 'name', 'sourceUrl', 'sha256', 'sizeBytes', 'createdBy', 'createdAt'];

function summary(s: any): IApiSchemaSummary {
  return { _id: s.id, id: s.id, collectionId: s.collectionId, kind: s.kind, name: s.name, sourceUrl: s.sourceUrl ?? null, sha256: s.sha256, sizeBytes: s.sizeBytes, createdBy: s.createdBy, createdAt: s.createdAt };
}

export const ApiSchemaRepository = {
  async create(data: { collectionId: string; kind: string; name: string; sourceUrl?: string | null; files: string; validation: string; sha256: string; sizeBytes: number; createdBy: string }): Promise<IApiSchemaRecord> {
    const row = await SqlApiSchema.create({ id: uuidv4(), ...data, sourceUrl: data.sourceUrl ?? null });
    return { ...summary(row), files: row.files, validation: row.validation };
  },

  async findById(id: string): Promise<IApiSchemaRecord | null> {
    const row = await SqlApiSchema.findByPk(id);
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

  async delete(id: string): Promise<void> {
    await SqlApiSchema.destroy({ where: { id } });
  },
};
