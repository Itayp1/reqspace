import crypto from 'crypto';
import { Op, Transaction, literal, UniqueConstraintError } from 'sequelize';
import { v4 as uuidv4 } from 'uuid';
import { SqlFileBlob, SqlFileBlobData, SqlFileRef, SqlRequest, SqlRequestSnapshot, SqlWorkspace } from '../db/sql-models';
import { getSequelize } from '../db/sequelize';
import { withDbLock, FILE_GC_LOCK_ID } from './AuditLogRepository';

/**
 * Files attached to requests (form-data rows and binary bodies). The bytes are content-addressed by sha256 and
 * stored once per workspace; file_refs says which saved requests and saved responses still use them.
 */
export const MAX_FILES_PER_REQUEST = 5;
export const maxFileBytes = () => (Number(process.env.FILES_MAX_FILE_KB) || 1024) * 1024;
export const workspaceFileQuota = () => (Number(process.env.FILES_MAX_WORKSPACE_MB) || 100) * 1024 * 1024;
export const SHA256_RE = /^[0-9a-f]{64}$/;
const GC_BATCH = 50;

export class FileQuotaError extends Error {
  status = 413;
  code = 'FILES_QUOTA';
  constructor() { super('The workspace file storage is full'); }
}

type Owner = 'request' | 'snapshot';

/** Every file entry of a body: form-data file rows and the binary file. */
function fileEntries(body: any): any[] {
  if (!body || typeof body !== 'object') return [];
  const rows = Array.isArray(body.formData) ? body.formData.filter((i: any) => i?.type === 'file') : [];
  return body.binary ? [...rows, body.binary] : rows;
}

/** The sha256 of every saved file of a body (one per entry, so the same file in two rows counts twice). */
export function bodyHashes(body: any): string[] {
  return fileEntries(body).map((e) => e.sha256).filter((h): h is string => typeof h === 'string' && SHA256_RE.test(h));
}

/** The body with the given hashes removed: the row and its file name stay, shown as not saved. */
export function withoutHashes(body: any, drop: Set<string>): any {
  if (!drop.size || !bodyHashes(body).some((h) => drop.has(h))) return body;
  const strip = (e: any) => { if (!e || !drop.has(e.sha256)) return e; const { sha256: _s, ...rest } = e; return rest; };
  return {
    ...body,
    ...(Array.isArray(body.formData) ? { formData: body.formData.map(strip) } : {}),
    ...(body.binary ? { binary: strip(body.binary) } : {}),
  };
}

/** Charges the workspace counter; false when it would pass the quota. One conditional UPDATE, so two uploads cannot both squeeze in. */
async function charge(workspaceId: string, size: number, t: Transaction): Promise<boolean> {
  const column = (getSequelize().getQueryInterface() as any).quoteIdentifier('filesUsedBytes');
  const [count] = await SqlWorkspace.update(
    { filesUsedBytes: literal(`${column} + ${Math.trunc(size)}`) },
    { where: { id: workspaceId, filesUsedBytes: { [Op.lte]: workspaceFileQuota() - size } }, transaction: t, silent: true },
  );
  return count > 0;
}

async function refund(workspaceId: string, size: number, t: Transaction): Promise<void> {
  const column = (getSequelize().getQueryInterface() as any).quoteIdentifier('filesUsedBytes');
  await SqlWorkspace.update({ filesUsedBytes: literal(`${column} - ${Math.trunc(size)}`) }, { where: { id: workspaceId }, transaction: t, silent: true });
}

export const FileRepository = {
  async existing(workspaceId: string, hashes: string[], transaction?: Transaction): Promise<Set<string>> {
    if (!hashes.length) return new Set();
    const rows = await SqlFileBlob.findAll({ where: { workspaceId, sha256: { [Op.in]: hashes } }, attributes: ['sha256'], raw: true, transaction }) as any[];
    return new Set(rows.map((r) => r.sha256));
  },

  /** Why a request body cannot be saved in this workspace, or null. */
  async checkBody(workspaceId: string, body: unknown): Promise<string | null> {
    const hashes = bodyHashes(body);
    if (hashes.length > MAX_FILES_PER_REQUEST) return `A request saves up to ${MAX_FILES_PER_REQUEST} files`;
    const have = await this.existing(workspaceId, hashes);
    return hashes.every((h) => have.has(h)) ? null : 'An attached file is not stored in this workspace';
  },

  async usedBytes(workspaceId: string): Promise<number> {
    const row = await SqlWorkspace.findByPk(workspaceId, { attributes: ['filesUsedBytes'], raw: true }) as any;
    return Number(row?.filesUsedBytes) || 0;
  },

  /** Stores the bytes (the caller verified the hash). Storing the same content again costs nothing. */
  async put(workspaceId: string, sha256: string, data: Buffer, contentType: string, userId: string): Promise<void> {
    try {
      await getSequelize().transaction(async (t) => {
        // A re-upload restarts the garbage collector's grace period.
        const [seen] = await SqlFileBlob.update({ createdAt: new Date() }, { where: { workspaceId, sha256 }, transaction: t });
        if (seen) return;
        if (!(await charge(workspaceId, data.length, t))) throw new FileQuotaError();
        const id = uuidv4();
        await SqlFileBlob.create({ id, workspaceId, sha256, sizeBytes: data.length, contentType: contentType.slice(0, 255), createdBy: userId }, { transaction: t });
        await SqlFileBlobData.create({ blobId: id, data }, { transaction: t });
      });
    } catch (e) {
      if (!(e instanceof UniqueConstraintError)) throw e; // another upload of the same content won
    }
  },

  async get(workspaceId: string, sha256: string): Promise<{ data: Buffer; contentType: string } | null> {
    const blob = await SqlFileBlob.findOne({ where: { workspaceId, sha256 }, attributes: ['id', 'contentType'], raw: true }) as any;
    const row = blob ? await SqlFileBlobData.findByPk(blob.id, { raw: true }) as any : null;
    return row ? { data: row.data, contentType: blob.contentType } : null;
  },

  /** Replaces what a saved request / saved response references. */
  async setRefs(workspaceId: string, ownerType: Owner, ownerId: string, body: unknown, transaction?: Transaction): Promise<void> {
    await SqlFileRef.destroy({ where: { ownerType, ownerId }, transaction });
    const hashes = [...new Set(bodyHashes(body))];
    if (hashes.length) await SqlFileRef.bulkCreate(hashes.map((sha256) => ({ workspaceId, sha256, ownerType, ownerId })), { transaction });
  },

  async refHashes(ownerType: Owner, ownerId: string): Promise<Set<string>> {
    const rows = await SqlFileRef.findAll({ where: { ownerType, ownerId }, attributes: ['sha256'], raw: true }) as any[];
    return new Set(rows.map((r) => r.sha256));
  },

  /**
   * Copies files to another workspace (copy, duplicate, fork), without the bytes passing through this process.
   * Returns the hashes the target does not have: unknown in the source, or over the target's quota.
   */
  async carry(fromWorkspaceId: string, toWorkspaceId: string, hashes: string[], transaction?: Transaction): Promise<Set<string>> {
    const wanted = [...new Set(hashes)];
    if (!wanted.length || fromWorkspaceId === toWorkspaceId) return new Set();
    const run = async (t: Transaction) => {
      const have = await this.existing(toWorkspaceId, wanted, t);
      const need = wanted.filter((h) => !have.has(h));
      if (!need.length) return new Set<string>();
      const sources = await SqlFileBlob.findAll({ where: { workspaceId: fromWorkspaceId, sha256: { [Op.in]: need } }, raw: true, transaction: t }) as any[];
      const missing = new Set(need);
      const sq = getSequelize();
      const quote = (n: string) => (sq.getQueryInterface() as any).quoteIdentifier(n) as string;
      for (const s of sources) {
        if (!(await charge(toWorkspaceId, Number(s.sizeBytes), t))) continue;
        const id = uuidv4();
        await SqlFileBlob.create({ id, workspaceId: toWorkspaceId, sha256: s.sha256, sizeBytes: s.sizeBytes, contentType: s.contentType, createdBy: s.createdBy }, { transaction: t });
        await sq.query(
          `INSERT INTO file_blob_data (${quote('blobId')}, ${quote('data')}) SELECT :id, ${quote('data')} FROM file_blob_data WHERE ${quote('blobId')} = :from`,
          { replacements: { id, from: s.id }, transaction: t },
        );
        missing.delete(s.sha256);
      }
      return missing;
    };
    return transaction ? run(transaction) : getSequelize().transaction(run);
  },

  /** `body` as it can be saved in another workspace: its files copied there, the ones that cannot be copied marked not saved. */
  async carryBody<T>(fromWorkspaceId: string, toWorkspaceId: string, body: T): Promise<T> {
    return withoutHashes(body, await this.carry(fromWorkspaceId, toWorkspaceId, bodyHashes(body)));
  },

  async deleteByWorkspace(workspaceId: string, transaction?: Transaction): Promise<void> {
    const ids = (await SqlFileBlob.findAll({ where: { workspaceId }, attributes: ['id'], raw: true, transaction }) as any[]).map((r) => r.id);
    for (let i = 0; i < ids.length; i += GC_BATCH) await SqlFileBlobData.destroy({ where: { blobId: ids.slice(i, i + GC_BATCH) }, transaction });
    await SqlFileBlob.destroy({ where: { workspaceId }, transaction });
    await SqlFileRef.destroy({ where: { workspaceId }, transaction });
  },

  /**
   * Nightly: drops references of deleted requests / saved responses (whatever path deleted them), then the files
   * older than `graceMs` that nothing references. Small batches with short transactions. One pod at a time.
   */
  async collectGarbage(graceMs = 24 * 60 * 60 * 1000): Promise<number> {
    return (await withDbLock(FILE_GC_LOCK_ID, async () => {
      for (const [ownerType, model] of [['request', SqlRequest], ['snapshot', SqlRequestSnapshot]] as const) {
        for (let after = 0; ;) {
          const refs = await SqlFileRef.findAll({ where: { ownerType, id: { [Op.gt]: after } }, order: [['id', 'ASC']], limit: GC_BATCH, raw: true }) as any[];
          if (!refs.length) break;
          after = refs[refs.length - 1].id;
          const alive = new Set((await (model as any).findAll({ where: { id: refs.map((r) => r.ownerId) }, attributes: ['id'], raw: true })).map((r: any) => r.id));
          const dead = refs.filter((r) => !alive.has(r.ownerId)).map((r) => r.id);
          if (dead.length) await SqlFileRef.destroy({ where: { id: dead } });
        }
      }

      let removed = 0;
      const cutoff = new Date(Date.now() - graceMs);
      for (let after = ''; ;) {
        const blobs = await SqlFileBlob.findAll({ where: { id: { [Op.gt]: after }, createdAt: { [Op.lte]: cutoff } }, order: [['id', 'ASC']], limit: GC_BATCH, raw: true }) as any[];
        if (!blobs.length) break;
        after = blobs[blobs.length - 1].id;
        await getSequelize().transaction(async (t) => {
          for (const b of blobs) {
            if (await SqlFileRef.count({ where: { workspaceId: b.workspaceId, sha256: b.sha256 }, transaction: t })) continue;
            await SqlFileBlobData.destroy({ where: { blobId: b.id }, transaction: t });
            await SqlFileBlob.destroy({ where: { id: b.id }, transaction: t });
            await refund(b.workspaceId, Number(b.sizeBytes), t);
            removed++;
          }
        });
      }
      if (removed) await this.checkpoint();
      return removed;
    })) ?? 0;
  },

  /** SQLite keeps a large write-ahead log after bulk blob changes: give the space back. */
  async checkpoint(): Promise<void> {
    if (getSequelize().getDialect() === 'sqlite') await getSequelize().query('PRAGMA wal_checkpoint(TRUNCATE)').catch(() => {});
  },
};

export const sha256Of = (data: Buffer) => crypto.createHash('sha256').update(data).digest('hex');
