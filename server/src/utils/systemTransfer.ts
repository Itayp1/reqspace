import crypto from 'crypto';
import fs from 'fs';
import { constants } from 'buffer';
import zlib from 'zlib';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { promisify } from 'util';
import { Model, ModelStatic, Op, Transaction, fn, col, literal } from 'sequelize';
import { v4 as uuidv4 } from 'uuid';
import {
  SqlUser, SqlWorkspace, SqlWorkspaceMember, SqlCollection, SqlFolder, SqlRequest, SqlEnvironment, SqlGlobalEnvironment,
  SqlLocalVariable, SqlUserProfileVariable, SqlSharedLink, SqlCollectionFork, SqlForkItemHash, SqlHistory, SqlAccessToken,
  SqlFileBlob, SqlFileBlobData, SqlFileRef, SqlRequestSnapshot, SqlApiSchema, SqlTrashEntry, SqlTrashItem,
} from '../db/sql-models';
import { FileRepository, sha256Of, bodyHashes } from '../repositories/FileRepository';
import { getSequelize } from '../db/sequelize';
import { readWorkspaceMembers, writeManyWorkspaceMembers } from '../db/workspaceMembersSync';
import { SystemConfigRepository, sealSecret } from '../repositories/SystemConfigRepository';
import { open } from './cryptoBox';
import { openRowSecrets } from './fieldSecrets';
import { invalidateCache, closeUserTransports } from '../socketUtils';
import { AccessTokenRepository } from '../repositories/AccessTokenRepository';

const scrypt = promisify(crypto.scrypt) as (pw: string, salt: Buffer, len: number, opts: crypto.ScryptOptions) => Promise<Buffer>;
const gunzip = promisify(zlib.gunzip);

export const FORMAT = 'reqspace-system-export';
/** 1: one JSON envelope holding everything (still readable). 2: a JSON header line, gzipped NDJSON under AES-GCM, the tag last. */
export const VERSION = 2;
const KDF = { N: 1 << 15, r: 8, p: 1, maxmem: 128 * 1024 * 1024 };

/** Insert order: parents before children. Deleting runs in reverse. */
const TABLES: Array<[string, ModelStatic<Model>]> = [
  ['users', SqlUser], ['workspaces', SqlWorkspace], ['collections', SqlCollection], ['apiSchemas', SqlApiSchema], ['folders', SqlFolder],
  ['requests', SqlRequest], ['requestSnapshots', SqlRequestSnapshot], ['environments', SqlEnvironment], ['globalEnvironments', SqlGlobalEnvironment],
  ['localVariables', SqlLocalVariable], ['userProfileVariables', SqlUserProfileVariable], ['sharedLinks', SqlSharedLink],
  ['collectionForks', SqlCollectionFork], ['forkItemHashes', SqlForkItemHash], ['history', SqlHistory],
];

/** Columns that hold a user id, per table, so a merge can point them at an existing account. */
const USER_REFS: Record<string, string[]> = {
  workspaces: ['ownerId'], collections: ['createdBy'], apiSchemas: ['createdBy', 'refreshedBy'], requests: ['createdBy', 'updatedBy'], requestSnapshots: ['createdBy'], environments: ['createdBy', 'updatedBy'], globalEnvironments: ['updatedBy'],
  localVariables: ['userId'], userProfileVariables: ['userId'], sharedLinks: ['createdBy'], collectionForks: ['forkedByUserId'], history: ['userId'],
};

export interface SystemDump {
  meta: { createdAt: string; counts: Record<string, number>; includesHistory: boolean; includesSnapshots?: boolean; includesApiSchemas?: boolean };
  tables: Record<string, any[]>;
  config?: any;
  /** Attached files, `data` as base64. */
  blobs?: any[];
}

/** One line of a backup. Tables come in TABLES order, each table's rows together. */
export type TransferRecord = { meta: any } | { config: any } | { t: string; r: any } | { blob: any };
export type TransferSource = SystemDump | (() => AsyncIterable<TransferRecord>);

const NOT_A_BACKUP = 'This is not a Reqspace system export file.';
const damaged = () => new TransferError('Wrong password, or the file is damaged.', 422); // not 401: the client treats that as a lost session

export class TransferError extends Error {
  constructor(message: string, public status = 400, public code?: string) { super(message); }
}

// ── Encryption ───────────────────────────────────────────────────────────────
async function* ndjson(records: AsyncIterable<TransferRecord>) {
  for await (const r of records) yield Buffer.from(JSON.stringify(r) + '\n', 'utf8');
}

/** The encrypted file: a JSON header line, then the gzipped content under AES-GCM, the tag last. */
export async function* encryptStream(chunks: AsyncIterable<Buffer | string>, password: string, format: string, version: number): AsyncGenerator<Buffer> {
  const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', await scrypt(password, salt, 32, KDF), iv);
  yield Buffer.from(JSON.stringify({ format, version, kdf: 'scrypt', salt: salt.toString('base64'), iv: iv.toString('base64') }) + '\n');
  const done = pipeline(Readable.from(chunks), zlib.createGzip(), cipher);
  done.catch(() => {}); // awaited below; the loop throws first
  for await (const chunk of cipher) yield chunk as Buffer;
  await done;
  yield cipher.getAuthTag();
}

/** The backup file as a stream of chunks: nothing bigger than one row is held. */
export const encryptRecords = (records: AsyncIterable<TransferRecord>, password: string) => encryptStream(ndjson(records), password, FORMAT, VERSION);

/** The header line of an encrypted file; `env` is null when the file has none. */
export async function readHeader(path: string): Promise<{ env: any; start: number; size: number }> {
  const handle = await fs.promises.open(path, 'r');
  let head: Buffer, size: number;
  try {
    size = (await handle.stat()).size;
    head = Buffer.alloc(Math.min(size, 1024));
    await handle.read(head, 0, head.length, 0);
  } finally { await handle.close(); }
  const nl = head.indexOf(10);
  let env: any = null;
  if (nl >= 0) try { env = JSON.parse(head.subarray(0, nl).toString('utf8')); } catch { /* not an encrypted file */ }
  return { env, start: nl + 1, size };
}

/**
 * The content of an encrypted file, a chunk at a time. It can be read more than once; reading it to the end
 * checks the GCM tag and throws if the password is wrong or the file was changed.
 */
export async function openEncrypted(path: string, password: string, { env, start, size }: { env: any; start: number; size: number }): Promise<() => AsyncGenerator<Buffer>> {
  if (size < start + 16) throw damaged();
  const tag = Buffer.alloc(16);
  const handle = await fs.promises.open(path, 'r');
  try { await handle.read(tag, 0, 16, size - 16); } finally { await handle.close(); }
  const key = await scrypt(password, Buffer.from(String(env.salt), 'base64'), 32, KDF);

  return async function* content() {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(String(env.iv), 'base64'), { authTagLength: 16 });
    decipher.setAuthTag(tag);
    const gz = zlib.createGunzip();
    const done = pipeline(fs.createReadStream(path, { start, end: size - 17 }), decipher, gz);
    done.catch(() => {});
    const input = gz[Symbol.asyncIterator]();
    try {
      for (;;) {
        // Only reading is "wrong password / damaged"; an error of the consumer passes through as it is.
        let next: IteratorResult<any>;
        try { next = await input.next(); if (next.done) await done; } catch { throw damaged(); }
        if (next.done) return;
        yield next.value as Buffer;
      }
    } finally { gz.destroy(); }
  };
}

/** Version 1: the whole file in memory, as it was written. */
export async function decryptDump(file: Buffer, password: string): Promise<SystemDump> {
  let env: any;
  try { env = JSON.parse(file.toString('utf8')); } catch { throw new TransferError(NOT_A_BACKUP); }
  if (env?.format !== FORMAT) throw new TransferError(NOT_A_BACKUP);
  if (env.version !== 1) throw new TransferError(`Unsupported export version ${env.version} (this server reads versions 1 and ${VERSION}).`);
  try {
    const key = await scrypt(password, Buffer.from(env.salt, 'base64'), 32, KDF);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(env.iv, 'base64'), { authTagLength: 16 });
    decipher.setAuthTag(Buffer.from(env.tag, 'base64'));
    const gz = Buffer.concat([decipher.update(Buffer.from(env.data, 'base64')), decipher.final()]);
    return JSON.parse((await gunzip(gz, { maxOutputLength: 2 * 1024 ** 3 })).toString('utf8'));
  } catch {
    throw damaged();
  }
}

const MAX_LINE = 128 * 1024 * 1024;

/**
 * Opens a backup file on disk. The source can be read more than once; reading it to the end checks the
 * GCM tag and throws if the file was changed, so an import commits only after its loop has finished.
 */
export async function openBackup(path: string, password: string): Promise<TransferSource> {
  const header = await readHeader(path);
  const { env, size } = header;
  if (env?.format !== FORMAT) {
    // A version 1 file is one JSON string, so it can never be longer than the longest string.
    if (size > constants.MAX_STRING_LENGTH) throw new TransferError(NOT_A_BACKUP);
    return decryptDump(await fs.promises.readFile(path), password);
  }
  if (env.version !== VERSION) throw new TransferError(`Unsupported export version ${env.version} (this server reads versions 1 and ${VERSION}).`);
  const content = await openEncrypted(path, password, header);

  return async function* records() {
    let parts: Buffer[] = [], length = 0;
    for await (let chunk of content()) {
      for (let at = chunk.indexOf(10); at >= 0; at = chunk.indexOf(10)) {
        parts.push(chunk.subarray(0, at));
        const line = Buffer.concat(parts).toString('utf8');
        parts = []; length = 0;
        chunk = chunk.subarray(at + 1);
        let record: TransferRecord;
        try { record = JSON.parse(line); } catch { throw damaged(); }
        yield record;
      }
      parts.push(chunk);
      if ((length += chunk.length) > MAX_LINE) throw damaged();
    }
    if (length) throw damaged();
  };
}

// ── Secrets sealed with this server's CERT_ENCRYPTION_KEY ────────────────────
// They travel in plaintext inside the (encrypted) file and are sealed again with the target's key.
function mapCertSecrets(json: string | null, fn: (v: string) => string): string | null {
  if (!json) return json;
  let certs: any;
  try { certs = JSON.parse(json); } catch { return json; }
  if (!Array.isArray(certs)) return json;
  for (const c of certs) for (const f of ['key', 'passphrase']) if (c && typeof c[f] === 'string' && c[f]) c[f] = fn(c[f]);
  return JSON.stringify(certs);
}

// ── Export ────────────────────────────────────────────────────────────────────
const PAGE = 200;

/** Keyset paging: every row, a page at a time. */
async function* pages(model: ModelStatic<Model>, limit = PAGE): AsyncGenerator<any[]> {
  for (let after = ''; ;) {
    const rows = await model.findAll({ where: { id: { [Op.gt]: after } }, order: [['id', 'ASC']], limit, raw: true }) as any[];
    if (rows.length) yield rows;
    if (rows.length < limit) return;
    after = rows[rows.length - 1].id;
  }
}

const CERT_ERROR = 'A stored client certificate could not be decrypted - CERT_ENCRYPTION_KEY does not match the data.';
function openCerts(user: any) {
  try { return mapCertSecrets(user.clientCertificates, open); } catch { throw new TransferError(CERT_ERROR, 409); }
}

/** Fails before the download starts: once bytes are sent there is no status code left to send. */
export async function assertExportable(): Promise<void> {
  for await (const users of pages(SqlUser)) users.forEach(openCerts);
}

export async function* exportRecords(opts: { includeHistory: boolean }): AsyncGenerator<TransferRecord> {
  yield { meta: { createdAt: new Date().toISOString(), includesHistory: opts.includeHistory, includesSnapshots: true, includesApiSchemas: true } };
  const config = await SystemConfigRepository.getConfig();
  if (config) yield { config };
  for (const [name, model] of TABLES) {
    if (name === 'history' && !opts.includeHistory) continue;
    // A saved response holds up to 512 KB of body and a WSDL set is megabytes: smaller pages.
    for await (const rows of pages(model, name === 'requestSnapshots' ? 20 : name === 'apiSchemas' ? 5 : PAGE)) {
      // The backup format keeps each workspace's members array; it is built from workspace_members.
      const members = name === 'workspaces' ? await readWorkspaceMembers(rows.map(w => w.id)) : null;
      for (const row of rows) {
        // Secrets travel in plaintext inside the (encrypted) file and are sealed again with the target's key on import.
        const r: any = openRowSecrets(model.getTableName() as string, row);
        if (members) r.members = (members.get(r.id) ?? []).map(m => ({ ...m, joinedAt: new Date(m.joinedAt).toISOString() }));
        if (name === 'users') r.clientCertificates = openCerts(r);
        yield { t: name, r };
      }
    }
  }
  // Attached files, one row at a time.
  for await (const blobs of pages(SqlFileBlob, 50)) {
    for (const { id, ...blob } of blobs) {
      const row = await SqlFileBlobData.findByPk(id, { raw: true }) as any;
      if (row) yield { blob: { ...blob, data: Buffer.from(row.data).toString('base64') } };
    }
  }
}

/** The whole backup as one object (tests; a real export streams `exportRecords`). */
export async function buildDump(opts: { includeHistory: boolean }): Promise<SystemDump> {
  const dump: SystemDump = { meta: { createdAt: '', counts: {}, includesHistory: opts.includeHistory, includesSnapshots: true, includesApiSchemas: true }, tables: Object.fromEntries(TABLES.map(([n]) => [n, [] as any[]])), blobs: [] };
  for await (const rec of exportRecords(opts)) {
    if ('t' in rec) dump.tables[rec.t].push(rec.r);
    else if ('blob' in rec) dump.blobs!.push(rec.blob);
    else if ('config' in rec) dump.config = rec.config;
    else dump.meta.createdAt = rec.meta.createdAt;
  }
  dump.meta.counts = Object.fromEntries(Object.entries(dump.tables).map(([k, v]) => [k, v.length]));
  return dump;
}

// ── Import ────────────────────────────────────────────────────────────────────
const NO_ADMIN = 'The file contains no active admin account, so nobody could sign in after importing it.';

async function* dumpRecords(dump: SystemDump): AsyncGenerator<TransferRecord> {
  if (!dump?.tables || typeof dump.tables !== 'object') throw new TransferError('The export file has no data.');
  yield { meta: dump.meta ?? {} };
  if (dump.config) yield { config: dump.config };
  for (const [name] of TABLES) {
    const rows = dump.tables[name];
    if (rows !== undefined && !Array.isArray(rows)) throw new TransferError(`The export file is damaged (${name}).`);
    for (const r of rows ?? []) yield { t: name, r };
  }
  for (const blob of dump.blobs ?? []) yield { blob };
}

type Batch = { name: string; rows: any[] };
const TABLE_NAMES = new Set(TABLES.map(([n]) => n));
/** These need all their rows at once (account matching, parents first); the others go in batches. */
const WHOLE_TABLES = new Set(['users', 'workspaces', 'folders']);
const BATCH_ROWS = 500, BATCH_CHARS = 8 * 1024 * 1024;

/** Groups the records into table batches, checking every row; the users batch is always first and has an active admin. */
async function* batches(source: TransferSource): AsyncGenerator<Batch | { meta: any } | { config: any } | { blob: any }> {
  let batch: Batch = { name: '', rows: [] }, chars = 0, admin = false;
  function* flush() {
    if (batch.rows.length) {
      if (batch.name === 'users') admin = batch.rows.some(u => u.isSuperAdmin && u.status === 'active');
      if (!admin) throw new TransferError(NO_ADMIN);
      yield batch;
    }
    batch = { name: batch.name, rows: [] }; chars = 0;
  }
  for await (const rec of typeof source === 'function' ? source() : dumpRecords(source)) {
    if (!('t' in rec)) { yield* flush(); yield rec; continue; }
    if (!TABLE_NAMES.has(rec.t)) continue;
    if (!rec.r || typeof rec.r.id !== 'string') throw new TransferError(`The export file is damaged (a ${rec.t} row has no id).`);
    if (rec.t !== batch.name) { yield* flush(); batch.name = rec.t; }
    batch.rows.push(rec.r);
    if (!WHOLE_TABLES.has(batch.name)) {
      for (const v of Object.values(rec.r)) if (typeof v === 'string') chars += v.length;
      if (batch.rows.length >= BATCH_ROWS || chars >= BATCH_CHARS) yield* flush();
    }
  }
  yield* flush();
  if (!admin) throw new TransferError(NO_ADMIN);
}

/** Orders folders so a parent is always inserted before its children. */
export function foldersParentsFirst(rows: any[]): any[] {
  const byId = new Map(rows.map(r => [r.id, r]));
  const out: any[] = [], seen = new Set<string>();
  const visit = (r: any) => {
    if (seen.has(r.id)) return;
    seen.add(r.id);
    const parent = r.parentFolderId && byId.get(r.parentFolderId);
    if (parent) visit(parent);
    out.push(r);
  };
  rows.forEach(visit);
  return out;
}

function pick(model: ModelStatic<Model>, row: any) {
  const cols = Object.keys(model.getAttributes());
  return Object.fromEntries(cols.filter(c => c in row).map(c => [c, row[c]]));
}

const chunk = <T,>(a: T[], n = 500) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, (i + 1) * n));

export interface ImportResult { inserted: Record<string, number>; skipped: Record<string, number>; overwritten: Record<string, number>; configApplied: boolean }

export type OnConflict = 'keep' | 'overwrite';
const CONFLICT_LIST_MAX = 50;

/** Reads the whole file: counts, and for a merge the accounts (by email) and rows (by id) that already exist here. */
export async function previewImport(source: TransferSource, mode: 'merge' | 'replace') {
  const counts: Record<string, number> = Object.fromEntries(TABLES.map(([n]) => [n, 0]));
  const models = new Map(TABLES);
  const accounts: Array<{ email: string; existingIsSuperAdmin: boolean; backupIsSuperAdmin: boolean }> = [];
  const itemConflicts: Record<string, number> = {};
  let meta: any = {}, hasConfig = false;
  for await (const b of batches(source)) {
    if ('meta' in b) meta = b.meta;
    else if ('config' in b) hasConfig = true;
    else if ('name' in b) {
      counts[b.name] += b.rows.length;
      if (mode !== 'merge') continue;
      if (b.name === 'users') {
        const existing = await SqlUser.findAll({ attributes: ['email', 'isSuperAdmin'], raw: true }) as Array<{ email: string; isSuperAdmin: boolean }>;
        const mine = new Map(existing.map(u => [u.email.toLowerCase(), !!u.isSuperAdmin]));
        for (const u of b.rows) {
          const email = String(u.email), have = mine.get(email.toLowerCase());
          if (have !== undefined) accounts.push({ email, existingIsSuperAdmin: have, backupIsSuperAdmin: !!u.isSuperAdmin });
        }
      } else {
        for (const part of chunk(b.rows.map(r => r.id))) {
          const n = await models.get(b.name)!.count({ where: { id: part } });
          if (n > 0) itemConflicts[b.name] = (itemConflicts[b.name] ?? 0) + n;
        }
      }
    }
  }
  return {
    createdAt: meta.createdAt, counts, includesHistory: !!meta.includesHistory, hasConfig,
    emailConflicts: accounts.length, accountConflicts: accounts.slice(0, CONFLICT_LIST_MAX), accountConflictsTotal: accounts.length, itemConflicts,
  };
}

const parseJson = (v: unknown): any => { try { return typeof v === 'string' ? JSON.parse(v) : v; } catch { return null; } };

/** One attached file of the backup. The same content in the same workspace is already stored: leave it. */
async function importBlob(blob: any, t: Transaction): Promise<void> {
  const data = Buffer.from(String(blob?.data ?? ''), 'base64');
  const { workspaceId, sha256 } = blob ?? {};
  if (typeof workspaceId !== 'string' || sha256 !== sha256Of(data)) throw new TransferError('The export file is damaged (an attached file).');
  if (!(await SqlWorkspace.count({ where: { id: workspaceId }, transaction: t }))) return;
  if (await SqlFileBlob.count({ where: { workspaceId, sha256 }, transaction: t })) return;
  const id = uuidv4();
  await SqlFileBlob.create({ ...pick(SqlFileBlob, blob), id, sizeBytes: data.length } as any, { transaction: t });
  await SqlFileBlobData.create({ blobId: id, data }, { transaction: t });
}

/**
 * Replacing from a file without saved responses: the ones whose request was restored stay (their file references
 * were cleared with the rest, so they are written again), the others go.
 */
async function keepSnapshots(t: Transaction): Promise<void> {
  await SqlRequestSnapshot.destroy({ where: { requestId: { [Op.notIn]: literal('(SELECT id FROM requests)') } }, transaction: t });
  for (let after = ''; ;) {
    const rows = await SqlRequestSnapshot.findAll({ attributes: ['id', 'workspaceId', 'request'], where: { id: { [Op.gt]: after } }, order: [['id', 'ASC']], limit: 20, raw: true, transaction: t }) as any[];
    if (!rows.length) return;
    after = rows[rows.length - 1].id;
    for (const r of rows) {
      const body = parseJson(r.request)?.body;
      if (bodyHashes(body).length) await FileRepository.setRefs(r.workspaceId, 'snapshot', r.id, body, t);
    }
  }
}

export async function applyImport(source: TransferSource, opts: { mode: 'merge' | 'replace'; applyConfig: boolean; onConflict?: OnConflict }): Promise<ImportResult> {
  if (opts.mode === 'merge' && !opts.onConflict) {
    const c = await previewImport(source, 'merge');
    if (c.accountConflictsTotal > 0 || Object.keys(c.itemConflicts).length > 0) {
      throw new TransferError('The file conflicts with what is here: choose onConflict "keep" or "overwrite".');
    }
  }
  const overwrite = opts.mode === 'merge' && opts.onConflict === 'overwrite';
  const keep = opts.mode === 'merge' && !overwrite;
  const inserted: Record<string, number> = {}, skipped: Record<string, number> = {}, overwritten: Record<string, number> = {};
  for (const [name] of TABLES) { inserted[name] = 0; if (keep) skipped[name] = 0; }
  const models = new Map(TABLES);
  const restartedUsers: string[] = [];
  let config: any;
  let hasSnapshots = false, hasSchemas = false; // files written before saved responses / WSDL schemas travelled do not say so
  const OPTIONAL = new Set(['requestSnapshots', 'apiSchemas']);
  const sq = getSequelize();
  try {
   // One transaction around the whole read: a damaged or changed file (GCM tag) is only known at its end.
   await sq.transaction(async (t: Transaction) => {
    let keptWs = new Set<string>(); // workspaces that already exist here and stay as they are (keep)
    const remap = new Map<string, string>(); // merge: id of an account in the file -> the account here with the same email
    const workspaceOfCollection = new Map<string, string>();

    if (opts.mode === 'replace') {
      for (const model of [SqlFileRef, SqlFileBlobData, SqlFileBlob]) await model.destroy({ where: {}, transaction: t });
      for (const [name, model] of [...TABLES].reverse()) if (!OPTIONAL.has(name)) await model.destroy({ where: {}, transaction: t });
      await SqlWorkspaceMember.destroy({ where: {}, transaction: t });
      // tokens are not in the dump: a restore must not leave tokens minted after the backup alive
      await SqlAccessToken.destroy({ where: {}, transaction: t });
    }

    for await (const b of batches(source)) {
      if ('config' in b) { config = b.config; continue; }
      if ('blob' in b) { await importBlob(b.blob, t); continue; }
      if (!('name' in b)) {
        hasSnapshots = !!b.meta.includesSnapshots;
        hasSchemas = !!b.meta.includesApiSchemas;
        if (opts.mode === 'replace' && hasSnapshots) await SqlRequestSnapshot.destroy({ where: {}, transaction: t });
        if (opts.mode === 'replace' && hasSchemas) await SqlApiSchema.destroy({ where: {}, transaction: t });
        // The recycle bin is not part of a backup, and its entries mean nothing in the replaced data.
        if (opts.mode === 'replace') { await SqlTrashItem.destroy({ where: {}, transaction: t }); await SqlTrashEntry.destroy({ where: {}, transaction: t }); }
        continue;
      }
      const { name } = b;
      const model = models.get(name)!;
      let rows = b.rows;
      if (remap.size > 0) for (const r of rows) for (const c of USER_REFS[name] ?? []) if (remap.has(r[c])) r[c] = remap.get(r[c]);

      if (name === 'users') {
        // Certificates: plaintext in the file -> sealed with this server's key.
        for (const u of rows) u.clientCertificates = mapCertSecrets(u.clientCertificates, sealSecret);
      }
      if (name === 'users' && opts.mode === 'merge') {
        // Merge: accounts that already exist (same email) keep their id; everything that pointed at the
        // imported copy is pointed at the existing one.
        const existing = await SqlUser.findAll({ attributes: ['id', 'email'], raw: true, transaction: t }) as Array<{ id: string; email: string }>;
        const byEmail = new Map(existing.map(u => [u.email.toLowerCase(), u.id]));
        for (const u of rows) { const id = byEmail.get(String(u.email).toLowerCase()); if (id) remap.set(u.id, id); }
        const matched = rows.filter(u => remap.has(u.id));
        rows = rows.filter(u => !remap.has(u.id));
        skipped.users = remap.size;
        if (overwrite) {
          skipped.users = 0;
          overwritten.users = 0;
          for (const u of matched) {
            const row = await SqlUser.findByPk(remap.get(u.id)!, { transaction: t });
            if (!row) continue;
            const securityChanged = row.passwordHash !== u.passwordHash || row.authType !== u.authType || !!row.isSuperAdmin !== !!u.isSuperAdmin || row.status !== u.status;
            row.set({ passwordHash: u.passwordHash, authType: u.authType, isSuperAdmin: !!u.isSuperAdmin, status: u.status, name: u.name } as any);
            if (u.settings !== undefined) row.set('settings', u.settings); // the setter seals it again
            // Same as a password change: older sessions and tokens stop working.
            if (securityChanged) { row.tokenVersion = (row.tokenVersion ?? 0) + 1; restartedUsers.push(row.id); }
            await row.save({ transaction: t });
            if (securityChanged) await AccessTokenRepository.revokeAllForUser(row.id, 'password_changed', t);
            overwritten.users++;
          }
          if ((await SqlUser.count({ where: { isSuperAdmin: true, status: 'active' }, transaction: t })) === 0) {
            throw new TransferError('Overwriting would leave no active admin account, so nothing was changed.', 409);
          }
        }
      }
      if (name === 'workspaces' && opts.mode === 'merge') {
        const existingWs = new Set((await SqlWorkspace.findAll({ attributes: ['id'], where: { id: rows.map(w => w.id) }, raw: true, transaction: t }) as any[]).map(w => w.id));
        if (!overwrite) keptWs = existingWs;
        if (remap.size > 0) {
          // The same person's personal workspace already exists here; keep the imported one as a normal workspace.
          // (ownerId already points at the account here, so "was remapped" is asked of the targets.)
          const reused = new Set(remap.values());
          for (const w of rows) if (reused.has(w.ownerId) && w.isPersonal && !existingWs.has(w.id)) { w.isPersonal = false; w.name = `${w.name} (imported)`; }
          for (const w of rows) {
            const list = typeof w.members === 'string' ? (() => { try { return JSON.parse(w.members); } catch { return []; } })() : w.members;
            if (Array.isArray(list)) for (const m of list) if (m && remap.has(m.userId)) m.userId = remap.get(m.userId);
            w.members = list;
          }
        }
      }
      if (name === 'folders') rows = foldersParentsFirst(rows);
      // keep: a request that is already here keeps its own body, so its file references stay as they are.
      const here = keep && (name === 'requests' || name === 'requestSnapshots')
        ? new Set((await (model as any).findAll({ attributes: ['id'], where: { id: rows.map(r => r.id) }, raw: true, transaction: t }) as any[]).map(r => r.id))
        : new Set<string>();

      let n = 0;
      for (const part of chunk(rows)) {
        if (overwrite) {
          // Upsert: rows with the same id are updated from the file.
          const have = await model.count({ where: { id: part.map(r => r.id) }, transaction: t });
          const picked = part.map(r => pick(model, r));
          const update = Object.keys(picked[0] ?? {}).filter(c => c !== 'id' && c !== 'createdAt');
          await model.bulkCreate(picked as any, { transaction: t, updateOnDuplicate: update });
          overwritten[name] = (overwritten[name] ?? 0) + have;
          n += part.length - have;
        } else {
          const res = await model.bulkCreate(part.map(r => pick(model, r)) as any, { transaction: t, ignoreDuplicates: opts.mode === 'merge' });
          n += res.length;
        }
      }
      inserted[name] += n;
      if (keep) skipped[name] = (skipped[name] ?? 0) + Math.max(0, rows.length - n);

      // Members travel as an array on each workspace (a JSON string in files from older versions); they go into workspace_members.
      if (name === 'workspaces') await writeManyWorkspaceMembers(new Map(rows.filter(w => !keptWs.has(w.id)).map(w => [w.id, w.members])), t);
      if (name === 'collections') for (const r of rows) workspaceOfCollection.set(r.id, r.workspaceId);
      if (name === 'requests') {
        for (const r of rows) {
          const workspaceId = workspaceOfCollection.get(r.collectionId);
          const body = parseJson(r.body);
          if (workspaceId && !here.has(r.id) && (overwrite || bodyHashes(body).length)) await FileRepository.setRefs(workspaceId, 'request', r.id, body, t);
        }
      }
      if (name === 'requestSnapshots') {
        for (const r of rows) {
          const body = parseJson(r.request)?.body;
          if (!here.has(r.id) && (overwrite || bodyHashes(body).length)) await FileRepository.setRefs(r.workspaceId, 'snapshot', r.id, body, t);
        }
      }
    }
    if (opts.mode === 'replace' && !hasSnapshots) await keepSnapshots(t);
    // Like saved responses: the WSDL schemas of restored collections stay, the others go.
    if (opts.mode === 'replace' && !hasSchemas) await SqlApiSchema.destroy({ where: { collectionId: { [Op.notIn]: literal('(SELECT id FROM collections)') } }, transaction: t });
   });
  } catch (err) {
    if (err instanceof TransferError) throw err;
    throw new TransferError(`Import failed and nothing was changed: ${(err as Error).message}`, 400);
  }

  let configApplied = false;
  if (opts.applyConfig && config) {
    const { id: _id, ...cfg } = config;
    await SystemConfigRepository.updateConfig(cfg);
    configApplied = true;
  }
  // The counters came from the file (or the history was not included): make them match what is stored.
  const used = await SqlHistory.findAll({ attributes: ['userId', [fn('SUM', col('responseSizeBytes')), 'bytes']], group: ['userId'], raw: true }) as any[];
  const usedBy = new Map(used.map(r => [r.userId, Number(r.bytes) || 0]));
  for (const u of await SqlUser.findAll({ attributes: ['id', 'historyUsedBytes'], raw: true }) as any[]) {
    const bytes = usedBy.get(u.id) ?? 0;
    if (Number(u.historyUsedBytes) !== bytes) await SqlUser.update({ historyUsedBytes: bytes }, { where: { id: u.id } });
  }
  const files = await SqlFileBlob.findAll({ attributes: ['workspaceId', [fn('SUM', col('sizeBytes')), 'bytes']], group: ['workspaceId'], raw: true }) as any[];
  const filesBy = new Map(files.map(r => [r.workspaceId, Number(r.bytes) || 0]));
  for (const w of await SqlWorkspace.findAll({ attributes: ['id', 'filesUsedBytes'], raw: true }) as any[]) {
    const bytes = filesBy.get(w.id) ?? 0;
    if (Number(w.filesUsedBytes) !== bytes) await SqlWorkspace.update({ filesUsedBytes: bytes }, { where: { id: w.id }, silent: true });
  }
  await FileRepository.checkpoint();
  invalidateCache({ cache: 'superAdmin', op: 'clear' });
  invalidateCache({ cache: 'role', op: 'clear' });
  for (const id of restartedUsers) closeUserTransports(id).catch(() => {});
  return { inserted, skipped, overwritten, configApplied };
}
