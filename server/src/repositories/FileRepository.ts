import crypto from 'crypto';
import { Op, Transaction, literal, UniqueConstraintError } from 'sequelize';
import { v4 as uuidv4 } from 'uuid';
import {
  SqlFileBlob, SqlFileBlobData, SqlFileRef, SqlRequest, SqlRequestSnapshot, SqlWorkspace,
  SqlEnvironment, SqlGlobalEnvironment, SqlTrashEntry, SqlTrashItem,
} from '../db/sql-models';
import { getSequelize } from '../db/sequelize';
import { withDbLock, FILE_GC_LOCK_ID } from './AuditLogRepository';

/**
 * Stored files: attached to requests (form-data rows and binary bodies) or held by file variables. The bytes are
 * content-addressed by sha256 and stored once per workspace. The rows that use a file are the truth; file_refs is
 * a cache of them (see OWNERS), which the garbage collector rebuilds before it deletes anything.
 * Only this repository reads or writes file_blob_data.
 */
export const MAX_FILES_PER_REQUEST = 5;
export const workspaceFileQuota = () => (Number(process.env.FILES_MAX_WORKSPACE_MB) || 200) * 1024 * 1024;

// MySQL / MariaDB: one statement carries the bytes as hex and must fit max_allowed_packet (set at boot).
let packetCap = Infinity;
/** The largest stored file, by use: saved with a request, or held by a file variable. */
export const fileLimit = (use: 'request' | 'variable') =>
  Math.min(packetCap, (use === 'request' ? Number(process.env.FILES_MAX_FILE_KB) || 1024 : Number(process.env.FILES_MAX_VARIABLE_KB) || 6144) * 1024);

/** At boot: lowers the file limits to what one MySQL statement can carry. */
export async function capFileLimitToPacket(): Promise<void> {
  if (!['mysql', 'mariadb'].includes(getSequelize().getDialect())) return;
  const [rows] = await getSequelize().query('SELECT @@max_allowed_packet AS packet') as [any[], unknown];
  const packet = Number(rows[0]?.packet);
  if (!packet) return;
  const wanted = fileLimit('variable');
  packetCap = Math.max(0, Math.floor((packet - 64 * 1024) / 2));
  if (packetCap < wanted) console.warn(`[files] max_allowed_packet is ${packet} bytes: file variables are limited to ${packetCap} bytes instead of ${wanted}. Set max_allowed_packet to 64 MB or more.`);
}
export const SHA256_RE = /^[0-9a-f]{64}$/;
const GC_BATCH = 50;

export class FileQuotaError extends Error {
  status = 413;
  code = 'FILES_QUOTA';
  constructor() { super('The workspace file storage is full'); }
}

export type Owner = 'request' | 'snapshot' | 'environment' | 'global' | 'trash';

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

/** An entry that takes its file from a file variable, by name. A request holds no file for it. */
const usesVariable = (e: any) => typeof e?.var === 'string' && !!e.var;
/** The saved files of a request body: the entries that use a variable are left out. */
const ownHashes = (body: any): string[] => bodyHashes(body && typeof body === 'object'
  ? { formData: fileEntries({ formData: body.formData }).filter((e) => !usesVariable(e)), binary: usesVariable(body.binary) ? undefined : body.binary } : body);

const isSha = (h: unknown): h is string => typeof h === 'string' && SHA256_RE.test(h);
const parseJson = (v: unknown): any => { try { return typeof v === 'string' ? JSON.parse(v) : v; } catch { return null; } };

/**
 * The one place that knows which files an owner holds. `content` is what the owner keeps: the body of a request
 * or of a saved response's request, the variables of an environment or of Globals, the file list of a recycle
 * bin item.
 */
export function ownerHashes(ownerType: Owner, content: unknown): string[] {
  if (ownerType === 'request') return ownHashes(content);
  if (ownerType === 'snapshot') return bodyHashes(content); // a saved response keeps the exact file of a variable row too
  if (!Array.isArray(content)) return [];
  if (ownerType === 'trash') return content.filter(isSha);
  return content.filter((v: any) => v?.type === 'file').map((v: any) => v.file?.sha256).filter(isSha);
}

/** Every owner type: its rows in a workspace, the owner a row stands for, and what the row holds (for `ownerHashes`). */
const inWorkspace = (table: string, workspaceId: string) => {
  const sq = getSequelize();
  return { [Op.in]: literal(`(SELECT id FROM ${table} WHERE ${(sq.getQueryInterface() as any).quoteIdentifier('workspaceId')} = ${sq.escape(workspaceId)})`) };
};
export const OWNERS: Record<Owner, { rows: any; alive: any; column: string; where: (workspaceId: string) => any; ownerId: (row: any) => string; content: (row: any) => unknown }> = {
  request: { rows: SqlRequest, alive: SqlRequest, column: 'body', where: (w) => ({ collectionId: inWorkspace('collections', w) }), ownerId: (r) => r.id, content: (r) => parseJson(r.body) },
  snapshot: { rows: SqlRequestSnapshot, alive: SqlRequestSnapshot, column: 'request', where: (w) => ({ workspaceId: w }), ownerId: (r) => r.id, content: (r) => parseJson(r.request)?.body },
  environment: { rows: SqlEnvironment, alive: SqlEnvironment, column: 'variables', where: (w) => ({ workspaceId: w }), ownerId: (r) => r.id, content: (r) => parseJson(r.variables) },
  global: { rows: SqlGlobalEnvironment, alive: SqlGlobalEnvironment, column: 'variables', where: (w) => ({ workspaceId: w }), ownerId: (r) => r.id, content: (r) => parseJson(r.variables) },
  // The recycle bin: one owner per entry, the files listed on its items.
  trash: { rows: SqlTrashItem, alive: SqlTrashEntry, column: 'payload', where: (w) => ({ entryId: inWorkspace('trash_entries', w) }), ownerId: (r) => r.entryId, content: (r) => parseJson(r.payload)?.files },
};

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

/** The variables with the given hashes removed from their file rows: the row stays, as "not set". */
export function withoutVariableHashes(variables: any, drop: Set<string>): any {
  if (!drop.size || !Array.isArray(variables)) return variables;
  return variables.map((v: any) => {
    if (v?.type !== 'file' || !drop.has(v.file?.sha256)) return v;
    const { sha256: _s, ...file } = v.file;
    return { ...v, file };
  });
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

  /** The stored size of each of the hashes the workspace holds. */
  async sizes(workspaceId: string, hashes: string[], transaction?: Transaction): Promise<Map<string, number>> {
    if (!hashes.length) return new Map();
    const rows = await SqlFileBlob.findAll({ where: { workspaceId, sha256: { [Op.in]: hashes } }, attributes: ['sha256', 'sizeBytes'], raw: true, transaction }) as any[];
    return new Map(rows.map((r) => [r.sha256, Number(r.sizeBytes)]));
  },

  /** Why a request body cannot be saved in this workspace, or null. */
  async checkBody(workspaceId: string, body: unknown): Promise<string | null> {
    const hashes = ownHashes(body);
    // Files from variables count too; a temporary one (`temp.<name>`) does not: it is where the sixth file goes.
    const fromVariables = fileEntries(body).filter((e) => usesVariable(e) && !e.var.startsWith('temp.')).length;
    if (hashes.length + fromVariables > MAX_FILES_PER_REQUEST) return `A request saves up to ${MAX_FILES_PER_REQUEST} files`;
    const sizes = await this.sizes(workspaceId, hashes);
    if (!hashes.every((h) => sizes.has(h))) return 'An attached file is not stored in this workspace';
    // The upload route also takes the bigger files of file variables.
    return hashes.every((h) => sizes.get(h)! <= fileLimit('request')) ? null : 'An attached file is too big to be saved with a request';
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

  /** One file's bytes by blob id (system backup). */
  async bytes(blobId: string): Promise<Buffer | null> {
    const row = await SqlFileBlobData.findByPk(blobId, { raw: true }) as any;
    return row ? Buffer.from(row.data) : null;
  },

  /** A file of a system backup, as it was: no quota charge (the restore recounts the workspaces). */
  async restore(blob: Record<string, unknown>, data: Buffer, transaction: Transaction): Promise<void> {
    const id = uuidv4();
    await SqlFileBlob.create({ ...blob, id, sizeBytes: data.length }, { transaction });
    await SqlFileBlobData.create({ blobId: id, data }, { transaction });
  },

  /** Every file and reference of the system (a system restore that replaces everything). */
  async deleteAll(transaction: Transaction): Promise<void> {
    for (const model of [SqlFileRef, SqlFileBlobData, SqlFileBlob]) await model.destroy({ where: {}, transaction });
  },

  /** Replaces what one owner references (`content` as `ownerHashes` takes it). Called by a repository on its own save. */
  async setRefs(workspaceId: string, ownerType: Owner, ownerId: string, content: unknown, transaction?: Transaction): Promise<void> {
    await SqlFileRef.destroy({ where: { ownerType, ownerId }, transaction });
    const hashes = [...new Set(ownerHashes(ownerType, content))];
    if (hashes.length) await SqlFileRef.bulkCreate(hashes.map((sha256) => ({ workspaceId, sha256, ownerType, ownerId })), { transaction });
  },

  /**
   * Writes the workspace's references again from its rows, which are the truth. For the bulk paths (restore,
   * import) and for the garbage collector before it deletes; never on a normal save: it reads every request body.
   */
  async rebuildWorkspaceRefs(workspaceId: string, transaction?: Transaction): Promise<void> {
    const run = async (t: Transaction) => {
      await SqlFileRef.destroy({ where: { workspaceId }, transaction: t });
      for (const [ownerType, o] of Object.entries(OWNERS) as Array<[Owner, typeof OWNERS[Owner]]>) {
        for (let after: unknown = null; ;) {
          const where = { ...o.where(workspaceId), ...(after === null ? {} : { id: { [Op.gt]: after } }) };
          const rows = await o.rows.findAll({ where, attributes: [...new Set(['id', o.column, ...(ownerType === 'trash' ? ['entryId'] : [])])], order: [['id', 'ASC']], limit: GC_BATCH, raw: true, transaction: t }) as any[];
          if (!rows.length) break;
          after = rows[rows.length - 1].id;
          const refs = rows.flatMap((r) => [...new Set(ownerHashes(ownerType, o.content(r)))].map((sha256) => ({ workspaceId, sha256, ownerType, ownerId: o.ownerId(r) })));
          if (refs.length) await SqlFileRef.bulkCreate(refs, { transaction: t });
        }
      }
    };
    return transaction ? run(transaction) : getSequelize().transaction(run);
  },

  async refHashes(ownerType: Owner, ownerId: string, transaction?: Transaction): Promise<Set<string>> {
    const rows = await SqlFileRef.findAll({ where: { ownerType, ownerId }, attributes: ['sha256'], raw: true, transaction }) as any[];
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
   * Nightly: drops references of deleted owners (whatever path deleted them), then the files older than `graceMs`
   * that nothing references. Before a workspace loses a file its references are written again from its rows, so a
   * writer that forgot them costs a late cleanup, never a file. Small batches, short transactions. One pod at a time.
   */
  async collectGarbage(graceMs = 24 * 60 * 60 * 1000): Promise<number> {
    return (await withDbLock(FILE_GC_LOCK_ID, async () => {
      for (const [ownerType, o] of Object.entries(OWNERS)) {
        for (let after = 0; ;) {
          const refs = await SqlFileRef.findAll({ where: { ownerType, id: { [Op.gt]: after } }, order: [['id', 'ASC']], limit: GC_BATCH, raw: true }) as any[];
          if (!refs.length) break;
          after = refs[refs.length - 1].id;
          const alive = new Set((await o.alive.findAll({ where: { id: refs.map((r) => r.ownerId) }, attributes: ['id'], raw: true })).map((r: any) => r.id));
          const dead = refs.filter((r) => !alive.has(r.ownerId)).map((r) => r.id);
          if (dead.length) await SqlFileRef.destroy({ where: { id: dead } });
        }
      }

      let removed = 0;
      const cutoff = new Date(Date.now() - graceMs);
      const sq = getSequelize();
      const quote = (n: string) => (sq.getQueryInterface() as any).quoteIdentifier(n) as string;
      const blob = quote(SqlFileBlob.name);
      // Only the files nothing references come back, so the pass does not count references file by file.
      const unreferenced = literal(`NOT EXISTS (SELECT 1 FROM file_refs r WHERE r.${quote('workspaceId')} = ${blob}.${quote('workspaceId')} AND r.sha256 = ${blob}.sha256)`);
      const rebuilt = new Set<string>();
      for (let after = ''; ;) {
        const blobs = await SqlFileBlob.findAll({ where: { [Op.and]: [{ id: { [Op.gt]: after }, createdAt: { [Op.lte]: cutoff } }, unreferenced] }, order: [['id', 'ASC']], limit: GC_BATCH, raw: true }) as any[];
        if (!blobs.length) break;
        after = blobs[blobs.length - 1].id;
        for (const b of blobs) {
          if (rebuilt.has(b.workspaceId)) continue;
          rebuilt.add(b.workspaceId);
          await this.rebuildWorkspaceRefs(b.workspaceId);
        }
        await sq.transaction(async (t) => {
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
