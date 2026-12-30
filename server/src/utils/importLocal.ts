import { z } from 'zod';
import { remapWait } from './waitConnection';
import { Transaction } from 'sequelize';
import { v4 as uuidv4 } from 'uuid';
import { getSequelize } from '../db/sequelize';
import { SqlCollection, SqlFolder, SqlRequest, SqlRequestSnapshot, SqlEnvironment, SqlHistory, SqlUser, SqlUserProfileVariable, SqlLocalImport } from '../db/sql-models';
import { CollectionRepository } from '../repositories/CollectionRepository';
import { FolderRepository } from '../repositories/FolderRepository';
import { RequestRepository } from '../repositories/RequestRepository';
import { SnapshotRepository, type SnapshotInput } from '../repositories/SnapshotRepository';
import { EnvironmentRepository } from '../repositories/EnvironmentRepository';
import { SystemConfigRepository } from '../repositories/SystemConfigRepository';
import { bodyHashes } from '../repositories/FileRepository';
import { createCollectionSchema, createFolderSchema, createRequestSchema, createSnapshotSchema, requestAuthSchema } from '../schemas/collections.schemas';
import { updateSettingsSchema } from '../schemas/auth.schemas';
import { isValidId } from './ids';
import { ENV_COLORS, ASK_MODES, pickEnvSettings } from './envSettings';
import { sanitizeRequestSnapshot } from './historySnapshot';
import { maskHistorySnapshot } from './secretMasks';

/**
 * A move of what a guest made in the browser (no account) into a workspace of the account.
 * Every field is untrusted: the rows pass the schemas of the normal create routes, and the repositories seal the secrets.
 */

export const MAX_LOCAL_IMPORT_BYTES = 20 * 1024 * 1024;
/** Most history entries a move brings (the guest keeps 500; the newest ones come). */
export const MAX_LOCAL_HISTORY = 100;

const id = z.string().min(1).max(64);
const when = z.string().max(40).optional();
// `variables` rows are free-form like in the normal routes, but a list of objects with a key.
const variables = z.array(z.object({ key: z.string().max(1000) }).loose()).max(5000);

export const importLocalSchema = z.object({
  /** One id per move: a retry with the same id returns the first answer and writes nothing twice. */
  migrationId: z.string().uuid(),
  collections: z.array(createCollectionSchema.extend({ id, auth: requestAuthSchema.optional(), order: z.number().optional() })).max(1000).default([]),
  folders: z.array(createFolderSchema.extend({ id, collectionId: id, auth: requestAuthSchema.optional(), order: z.number().optional() })).max(10000).default([]),
  requests: z.array(createRequestSchema.omit({ copySnapshotsFrom: true }).extend({ id, collectionId: id })).max(20000).default([]),
  snapshots: z.array(createSnapshotSchema.extend({
    id, requestId: id, createdAt: when,
    response: createSnapshotSchema.shape.response.extend({ bodyTruncated: z.boolean().optional() }),
  })).max(20000).default([]),
  environments: z.array(z.object({ id, name: z.string().trim().min(1).max(255), variables, color: z.enum(ENV_COLORS).optional(), askBeforeSend: z.enum(ASK_MODES).optional() })).max(1000).default([]),
  globalVariables: variables.default([]),
  profileVariables: variables.default([]),
  history: z.array(z.object({
    id, method: z.string().max(10).optional(), url: z.string().max(16384).optional(), createdAt: when,
    statusCode: z.number().int().nullable().optional(), duration: z.number().nullable().optional(),
    requestSnapshot: z.record(z.string(), z.any()),
    responseSnapshot: z.object({ body: z.string().max(2 * 1024 * 1024) }).loose(),
  })).max(5000).default([]),
  /** Settings: the account's own win; only favorites and pins are added. */
  settings: z.object(updateSettingsSchema.shape).default({}),
}).strict();
export type ImportLocalBody = z.infer<typeof importLocalSchema>;

type IdMap = Record<string, string>;
export interface ImportLocalResult {
  migrationId: string;
  counts: { collections: number; folders: number; requests: number; snapshots: number; environments: number; history: number };
  /** Rows whose id the server did not keep (the id was taken, or not a UUID): old id -> new id. */
  idMap: { collections: IdMap; folders: IdMap; requests: IdMap; snapshots: IdMap; environments: IdMap; history: IdMap };
  /** Global (and profile) variables whose name the workspace (account) already had: its value stays. */
  skippedGlobalKeys: string[];
  skippedProfileKeys: string[];
  /** Folders, requests and saved responses of a collection or request that is not in the move. */
  skippedOrphans: number;
}

export class ImportLocalError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

/** The first answer of a move, or null; another user's or workspace's migration id is a 409. */
export async function findLocalImport(migrationId: string, userId: string, workspaceId: string): Promise<ImportLocalResult | null> {
  const row = await SqlLocalImport.findByPk(migrationId, { raw: true }) as any;
  if (!row) return null;
  if (row.userId !== userId || row.workspaceId !== workspaceId) throw new ImportLocalError(409, 'This migration id was already used.');
  return JSON.parse(row.result);
}

export async function importLocal(userId: string, workspaceId: string, body: ImportLocalBody): Promise<ImportLocalResult> {
  const dup = (rows: { id: string }[], what: string) => {
    if (new Set(rows.map((r) => r.id)).size !== rows.length) throw new ImportLocalError(400, `Two ${what} share an id.`);
  };
  dup(body.collections, 'collections'); dup(body.folders, 'folders'); dup(body.requests, 'requests');
  dup(body.snapshots, 'saved responses'); dup(body.environments, 'environments'); dup(body.history, 'history entries');
  for (const r of body.requests) if (bodyHashes(r.body).length) throw new ImportLocalError(400, 'Attached files need an account upload: a moved request cannot carry them.');

  const config = await SystemConfigRepository.getConfig();
  const maxBodyBytes = (config?.history.maxRequestBodyKB ?? 10) * 1024;

  const user = await SqlUser.findByPk(userId);
  const account = (typeof user?.settings === 'string' ? JSON.parse(user.settings as any) : user?.settings) ?? {};

  return getSequelize().transaction({ type: Transaction.TYPES.IMMEDIATE }, async (transaction) => {
    // An id the server keeps is a UUID nobody holds yet; any other gets a new one (never an overwrite).
    const taken = async (model: any, ids: string[]) => {
      const out = new Set<string>();
      for (let i = 0; i < ids.length; i += 500) {
        for (const r of await model.findAll({ where: { id: ids.slice(i, i + 500) }, attributes: ['id'], raw: true, transaction })) out.add(r.id);
      }
      return out;
    };
    const idMap = { collections: {}, folders: {}, requests: {}, snapshots: {}, environments: {}, history: {} } as ImportLocalResult['idMap'];
    const assign = async (kind: keyof ImportLocalResult['idMap'], model: any, rows: { id: string }[]) => {
      const used = await taken(model, rows.map((r) => r.id).filter(isValidId));
      const to = new Map<string, string>();
      for (const r of rows) {
        const next = isValidId(r.id) && !used.has(r.id) ? r.id : uuidv4();
        to.set(r.id, next);
        if (next !== r.id) idMap[kind][r.id] = next;
      }
      return to;
    };
    const collIds = await assign('collections', SqlCollection, body.collections);
    const folderIds = await assign('folders', SqlFolder, body.folders);
    const requestIds = await assign('requests', SqlRequest, body.requests);
    const snapIds = await assign('snapshots', SqlRequestSnapshot, body.snapshots);
    const envIds = await assign('environments', SqlEnvironment, body.environments);
    const historyRows = [...body.history].sort((a, b) => String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? ''))).slice(0, MAX_LOCAL_HISTORY);
    const historyIds = await assign('history', SqlHistory, historyRows);

    // The new collections go after the ones the workspace has, keeping the guest's order.
    const first = await SqlCollection.count({ where: { workspaceId }, transaction });
    const collections = [...body.collections].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    for (const [n, c] of collections.entries()) {
      await CollectionRepository.create({ id: collIds.get(c.id), workspaceId, name: c.name, description: c.description, variables: c.variables, auth: c.auth, preRequestScript: c.preRequestScript, testScript: c.testScript, order: first + n, createdBy: userId }, transaction);
    }

    let skippedOrphans = 0;
    const folders = body.folders.filter((f) => collIds.has(f.collectionId) && (!f.parentFolderId || folderIds.has(f.parentFolderId)) || !++skippedOrphans);
    await FolderRepository.bulkCreate(folders.map((f) => ({
      id: folderIds.get(f.id), collectionId: collIds.get(f.collectionId)!, parentFolderId: f.parentFolderId ? folderIds.get(f.parentFolderId)! : null,
      name: f.name, description: f.description, auth: f.auth, preRequestScript: f.preRequestScript, testScript: f.testScript, order: f.order,
    })), transaction);

    const requests = body.requests.filter((r) => collIds.has(r.collectionId) && (!r.folderId || folderIds.has(r.folderId)) || !++skippedOrphans);
    await RequestRepository.bulkCreate(requests.map((r) => {
      // A WSDL link points at a stored document of the guest's, which the account does not have.
      const { schema: _schema, ...settings } = r.settings ?? {};
      return {
        id: requestIds.get(r.id), collectionId: collIds.get(r.collectionId)!, folderId: r.folderId ? folderIds.get(r.folderId)! : null,
        name: r.name, method: r.method, url: r.url, params: r.params, headers: r.headers, auth: r.auth, body: r.body, settings: remapWait(settings, requestIds),
        preRequestScript: r.preRequestScript, testScript: r.testScript, description: r.description, order: r.order, createdBy: userId,
      };
    }), transaction);

    const requestCollection = new Map(requests.map((r) => [r.id, r.collectionId]));
    const snapshots = body.snapshots.filter((s) => requestCollection.has(s.requestId) || !++skippedOrphans)
      .sort((a, b) => String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')));
    await SnapshotRepository.bulkCreate(snapshots.map(({ id: old, requestId, createdAt: _at, ...input }) => ({
      where: { id: snapIds.get(old), requestId: requestIds.get(requestId)!, collectionId: collIds.get(requestCollection.get(requestId)!)!, workspaceId, createdBy: userId },
      input: input as SnapshotInput,
    })), transaction);

    for (const e of body.environments) await EnvironmentRepository.create({ id: envIds.get(e.id), workspaceId, name: e.name, variables: e.variables as any, ...pickEnvSettings(e), createdBy: userId } as any, { transaction });

    // Variables are added by name; a name the workspace (account) already has keeps its value.
    const merge = (have: any[], incoming: any[]) => {
      const names = new Set(have.map((v) => v.key));
      const skipped = incoming.filter((v) => names.has(v.key)).map((v) => v.key as string);
      return { merged: [...have, ...incoming.filter((v) => !names.has(v.key))], skipped };
    };
    const global = await EnvironmentRepository.findGlobal(workspaceId, transaction);
    const globals = merge(global?.variables ?? [], body.globalVariables);
    if (body.globalVariables.length) await EnvironmentRepository.upsertGlobal(workspaceId, globals.merged, { origin: { userId, session: null } }, { transaction });
    const profile = await SqlUserProfileVariable.findOne({ where: { userId }, transaction });
    const profileVars = merge(profile ? JSON.parse((profile as any).variables || '[]') : [], body.profileVariables);
    if (body.profileVariables.length) {
      if (profile) { (profile as any).variables = JSON.stringify(profileVars.merged); await profile.save({ transaction }); }
      else await SqlUserProfileVariable.create({ id: uuidv4(), userId, variables: JSON.stringify(profileVars.merged) } as any, { transaction });
    }

    // History: the account's own switch wins; entries are sanitized like a saved one and counted in the user's usage.
    let history = 0;
    if (account.saveHistory !== false && historyRows.length) {
      let bytes = 0;
      const rows = historyRows.map((h) => {
        const snapshot = maskHistorySnapshot(h.requestSnapshot);
        const requestData = JSON.stringify(sanitizeRequestSnapshot(snapshot, maxBodyBytes));
        let { body: text, ...response } = h.responseSnapshot as any;
        const cut = Buffer.byteLength(text, 'utf8') > maxBodyBytes;
        if (cut) text = text.substring(0, maxBodyBytes) + '... [truncated]';
        const responseData = JSON.stringify({ ...response, body: text, bodyTruncated: cut || !!response.bodyTruncated });
        const size = Buffer.byteLength(requestData, 'utf8') + Buffer.byteLength(responseData, 'utf8');
        bytes += size;
        return { id: historyIds.get(h.id), userId, workspaceId, method: String(h.method || h.requestSnapshot.method || 'GET').slice(0, 10), url: String(snapshot.url ?? ''), statusCode: h.statusCode ?? null, duration: h.duration != null ? Math.round(h.duration) : null, requestData, responseData, responseSizeBytes: size, createdAt: h.createdAt ? new Date(h.createdAt) : new Date() };
      });
      await SqlHistory.bulkCreate(rows, { transaction });
      await SqlUser.increment('historyUsedBytes', { by: bytes, where: { id: userId }, transaction });
      history = rows.length;
    }

    // Favorites and pins of the "local" workspace come over to this one, added to the account's own.
    if (user) {
      const ids = (map: Map<string, string>, old: unknown) => (Array.isArray(old) ? old : []).map((x) => map.get(x)).filter((x): x is string => !!x);
      const add = (key: 'favoriteRequests' | 'pinnedCollections', map: Map<string, string>) => {
        const incoming = (body.settings as any)[key]?.local;
        if (!incoming?.length) return {};
        const have = account[key] ?? {};
        return { [key]: { ...have, [workspaceId]: [...new Set([...(have[workspaceId] ?? []), ...ids(map, incoming)])] } };
      };
      const patch = { ...add('favoriteRequests', requestIds), ...add('pinnedCollections', collIds) };
      if (Object.keys(patch).length) { user.set('settings', JSON.stringify({ ...account, ...patch })); await user.save({ transaction }); }
    }

    const result: ImportLocalResult = {
      migrationId: body.migrationId,
      counts: { collections: collections.length, folders: folders.length, requests: requests.length, snapshots: snapshots.length, environments: body.environments.length, history },
      idMap, skippedGlobalKeys: globals.skipped, skippedProfileKeys: profileVars.skipped, skippedOrphans,
    };
    await SqlLocalImport.create({ id: body.migrationId, userId, workspaceId, result: JSON.stringify(result) } as any, { transaction });
    return result;
  });
}
