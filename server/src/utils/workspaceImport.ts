import fs from 'fs';
import { remapWait } from './waitConnection';
import { v4 as uuidv4 } from 'uuid';
import { SqlCollection, SqlFolder, SqlRequest, SqlApiSchema, SqlRequestSnapshot } from '../db/sql-models';
import { FileRepository, FileQuotaError, bodyHashes, ownerHashes, withoutHashes, withoutVariableHashes, fileLimit, sha256Of } from '../repositories/FileRepository';
import { EnvironmentRepository, type IGlobalEnvRecord } from '../repositories/EnvironmentRepository';
import { parseEnvironmentIds } from '../repositories/CollectionRepository';
import { TransferError, foldersParentsFirst, readHeader, openEncrypted } from './systemTransfer';
import { pickEnvSettings } from './envSettings';

/** A workspace export with secrets is encrypted like a system backup, under its own format name. */
export const WORKSPACE_FORMAT = 'reqspace-workspace-export';
export const WORKSPACE_VERSION = 1;
type Read = () => AsyncIterable<Buffer>;

/** The JSON of an export file. An encrypted one is read to its end first, so nothing is stored before its tag is checked. */
async function openExport(path: string, password?: string): Promise<Read> {
  const header = await readHeader(path);
  if (header.env?.format !== WORKSPACE_FORMAT) return () => fs.createReadStream(path, { highWaterMark: 1 << 20 });
  if (header.env.version !== WORKSPACE_VERSION) throw new TransferError(`Unsupported export version ${header.env.version}.`);
  if (!password) throw new TransferError('This export is encrypted. Enter its password.', 400, 'PASSWORD_REQUIRED');
  const content = await openEncrypted(path, password, header);
  for await (const _ of content()) { /* verify */ }
  return content;
}

/** One element of a top-level array, or one member of a top-level object, of a workspace export. */
type Entry = { section: string; key?: string; value: any };

const MAX_ENTRY = 128 * 1024 * 1024;
const QUOTE = 34, BACKSLASH = 92, COMMA = 44, OPEN_OBJ = 123, CLOSE_OBJ = 125, OPEN_ARR = 91, CLOSE_ARR = 93;
const isSpace = (c: number) => c === 32 || c === 10 || c === 13 || c === 9;
const damaged = () => new TransferError('This is not a Reqspace workspace export, or the file is damaged.');

/**
 * Reads the export from disk one entry at a time: an export can be bigger than the longest string V8 allows, so
 * the file is never parsed whole. Only brackets and strings are followed here; each entry goes to JSON.parse.
 */
async function* entries(read: Read): AsyncGenerator<Entry> {
  let depth = 0, inString = false, escaped = false, started = false, ended = false;
  let section = '', array = false;
  let parts: Buffer[] = [], length = 0; // the entry (depth 2 and below), or the last top-level key
  let key = '';

  const take = () => { const text = Buffer.concat(parts).toString('utf8').trim(); parts = []; length = 0; return text; };
  const keep = (piece: Buffer) => { parts.push(piece); if ((length += piece.length) > MAX_ENTRY) throw damaged(); };
  const entry = (): Entry | null => {
    const text = take();
    if (!text) return null;
    try {
      if (array) return { section, value: JSON.parse(text) };
      const [[k, value]] = Object.entries(JSON.parse(`{${text}}`));
      return { section, key: k, value };
    } catch { throw damaged(); }
  };

  for await (const chunk of read()) {
    let from = 0; // start of the bytes of this chunk that still have to be kept
    for (let i = 0; i < chunk.length; i++) {
      if (inString) {
        if (escaped) { escaped = false; continue; }
        // Jump to the next quote (strings are most of the file) and see whether it is escaped.
        const quote = chunk.indexOf(QUOTE, i), end = quote < 0 ? chunk.length : quote;
        let slashes = 0;
        while (end - 1 - slashes >= i && chunk[end - 1 - slashes] === BACKSLASH) slashes++;
        if (quote < 0) escaped = slashes % 2 === 1;
        else if (slashes % 2 === 0) {
          inString = false;
          if (depth === 1) { keep(chunk.subarray(from, quote + 1)); from = quote + 1; key = take(); }
        }
        i = end;
        continue;
      }
      const c = chunk[i];
      if (isSpace(c)) continue;
      if (ended) throw damaged();
      if (!started) {
        if (c === 0xef || c === 0xbb || c === 0xbf) continue; // byte order mark
        if (c !== OPEN_OBJ) throw damaged();
        started = true; depth = 1;
      } else if (c === QUOTE) {
        inString = true;
        if (depth === 1) from = i;
      } else if (c === OPEN_OBJ || c === OPEN_ARR) {
        if (++depth === 2) {
          try { section = JSON.parse(key); } catch { throw damaged(); }
          array = c === OPEN_ARR;
          from = i + 1;
        }
      } else if (c === CLOSE_OBJ || c === CLOSE_ARR) {
        if (depth === 2) {
          keep(chunk.subarray(from, i));
          const last = entry();
          if (last) yield last;
        }
        if (--depth === 0) ended = true;
      } else if (c === COMMA && depth === 2) {
        keep(chunk.subarray(from, i));
        from = i + 1;
        const next = entry();
        if (next) yield next;
      }
    }
    if (depth >= 2 || (depth === 1 && inString)) keep(chunk.subarray(from));
  }
  if (!ended) throw damaged();
}

const parseJson = (v: unknown): any => { try { return typeof v === 'string' ? JSON.parse(v) : v; } catch { return null; } };

const BATCH_ROWS = 500, BATCH_CHARS = 8 * 1024 * 1024;
// Environments are written by their repository (null: no bulk insert).
const MODELS: Record<string, any> = { collections: SqlCollection, folders: SqlFolder, requests: SqlRequest, apiSchemas: SqlApiSchema, requestSnapshots: SqlRequestSnapshot, environments: null, globals: null };

/**
 * Adds the content of a workspace export file to a workspace. Every row gets a new id.
 * The Global variables of the file (`globals`; an older export has none and leaves Globals alone): `overwrite`
 * replaces the workspace's list, `append` adds the variables whose names it does not have yet.
 * Resolves with the Globals as saved, when the file changed them.
 */
export async function importWorkspaceFile(path: string, workspaceId: string, userId: string, password?: string, globalsMode: 'append' | 'overwrite' = 'append'): Promise<IGlobalEnvRecord | null> {
  let globals: IGlobalEnvRecord | null = null;
  const read = await openExport(path, password);
  // First pass: reads the file to its end (a damaged one stops here), stores the attached files and gives the
  // collections, folders, requests and WSDL schemas their new ids. Files first, each in its own short transaction: what cannot be stored
  // (too big, over quota, damaged) leaves its row marked not saved, and the garbage collector removes anything a
  // failed import leaves behind.
  const collectionIds = new Map<string, string>(), folderIds = new Map<string, string>();
  const requestIds = new Map<string, string>(), schemaIds = new Map<string, string>(), environmentIds = new Map<string, string>();
  const wanted = new Set<string>(), ofVariables = new Set<string>();
  for await (const { section, key, value } of entries(read)) {
    if (section === 'files') {
      const data = Buffer.from(String(value?.data ?? ''), 'base64');
      // The size limit is by use; the files come last in the file, so every row that uses them was already read.
      if (data.length > fileLimit(ofVariables.has(String(key)) ? 'variable' : 'request') || sha256Of(data) !== key) continue;
      await FileRepository.put(workspaceId, key, data, String(value.contentType || 'application/octet-stream'), userId)
        .catch((e) => { if (!(e instanceof FileQuotaError)) throw e; });
    } else if (section in MODELS) {
      if (!value || typeof value !== 'object') throw damaged();
      if (section === 'collections') collectionIds.set(value.id, uuidv4());
      if (section === 'folders') folderIds.set(value.id, uuidv4());
      if (section === 'apiSchemas') schemaIds.set(value.id, uuidv4());
      if (section === 'requests') {
        requestIds.set(value.id, uuidv4());
        for (const h of bodyHashes(parseJson(value.body))) wanted.add(h);
      }
      if (section === 'requestSnapshots') for (const h of bodyHashes(parseJson(value.request)?.body)) wanted.add(h);
      if (section === 'environments' && value.id) environmentIds.set(String(value.id), uuidv4());
      if (section === 'environments' || section === 'globals') for (const h of ownerHashes('environment', parseJson(value.variables))) { wanted.add(h); ofVariables.add(h); }
    }
  }
  const stored = await FileRepository.existing(workspaceId, [...wanted]);
  const unsaved = new Set([...wanted].filter((h) => !stored.has(h)));

  try {
    await SqlCollection.sequelize!.transaction(async (t) => {
      let current = '', rows: any[] = [], chars = 0;
      const flush = async () => {
        // Folders are held until their section ends: a parent goes in before its children.
        if (rows.length) await MODELS[current].bulkCreate(current === 'folders' ? foldersParentsFirst(rows) : rows, { transaction: t });
        rows = []; chars = 0;
      };
      for await (const { section, value: row } of entries(read)) {
        if (!(section in MODELS)) continue;
        if (section !== current) { await flush(); current = section; }

        const collectionId = collectionIds.get(row.collectionId) || row.collectionId;
        if (section === 'collections') {
          // Attached environments point at the imported copies (collection-environment-spec); others are dropped.
          rows.push({ ...row, workspaceId, id: collectionIds.get(row.id), environmentIds: JSON.stringify(parseEnvironmentIds(row.environmentIds).map((e) => environmentIds.get(e)).filter(Boolean)) });
        } else if (section === 'folders') {
          if (row.parentFolderId && !folderIds.has(row.parentFolderId)) throw new Error('Dangling parentFolderId');
          rows.push({ ...row, id: folderIds.get(row.id), collectionId, parentFolderId: row.parentFolderId ? folderIds.get(row.parentFolderId) : null });
        } else if (section === 'requests') {
          const made = { ...row, id: requestIds.get(row.id), collectionId, folderId: row.folderId ? (folderIds.get(row.folderId) || row.folderId) : null };
          // The WSDL link points at the imported copy of the schema.
          const settings = parseJson(made.settings);
          if (schemaIds.has(settings?.schema?.id)) made.settings = JSON.stringify({ ...settings, schema: { ...settings.schema, id: schemaIds.get(settings.schema.id) } });
          // And a wait for a Kafka message at the imported copy of its connection.
          if (requestIds.has(settings?.waitForMessage?.connectionId)) made.settings = JSON.stringify(remapWait(parseJson(made.settings), requestIds));
          const body = parseJson(made.body);
          if (bodyHashes(body).length) made.body = JSON.stringify(withoutHashes(body, unsaved));
          rows.push(made);
        } else if (section === 'apiSchemas') {
          if (!collectionIds.has(row.collectionId)) continue;
          rows.push({ ...row, id: schemaIds.get(row.id), collectionId });
        } else if (section === 'requestSnapshots') {
          if (!requestIds.has(row.requestId) || !collectionIds.has(row.collectionId)) continue;
          const made = { ...row, id: uuidv4(), requestId: requestIds.get(row.requestId), collectionId, workspaceId };
          const request = parseJson(made.request);
          if (bodyHashes(request?.body).length) made.request = JSON.stringify({ ...request, body: withoutHashes(request.body, unsaved) });
          rows.push(made);
        } else if (section === 'globals') {
          const incoming: any[] = withoutVariableHashes(parseJson(row.variables) || [], unsaved);
          const mine: any[] = globalsMode === 'overwrite' ? [] : ((await EnvironmentRepository.findGlobal(workspaceId, t))?.variables as any[] ?? []);
          const have = new Set(mine.map((v) => v?.key));
          globals = await EnvironmentRepository.upsertGlobal(workspaceId, [...mine, ...incoming.filter((v) => !have.has(v?.key))], undefined, { transaction: t });
        } else {
          // Environments, through their repository; a file variable whose file was not stored is left "not set".
          const variables = withoutVariableHashes(parseJson(row.variables) || [], unsaved);
          await EnvironmentRepository.create({ id: environmentIds.get(String(row.id)), workspaceId, name: row.name, variables, ...pickEnvSettings(row), createdBy: row.createdBy }, { transaction: t });
        }
        for (const v of Object.values(row)) if (typeof v === 'string') chars += v.length;
        if (section !== 'folders' && (rows.length >= BATCH_ROWS || chars >= BATCH_CHARS)) await flush();
      }
      await flush();
      // The file references of everything the workspace now holds, from its rows.
      await FileRepository.rebuildWorkspaceRefs(workspaceId, t);
    });
  } catch (err) {
    if (err instanceof TransferError) throw err;
    throw new TransferError(`Import failed due to constraints: ${(err as Error).message}`);
  }
  return globals;
}
