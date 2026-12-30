import { HISTORY_LIMIT, type LocalStore, type LocalTable } from './handlers';
import { remapWait } from '../../../server/src/utils/waitConnection';
import { pickEnvSettings } from '../../../server/src/utils/envSettings';

/**
 * "Export everything" / "Import a backup": one file with all the guest's local data, as the stored rows.
 * Restoring only adds: every row gets a new id, nothing already here is replaced or merged away.
 */
export const BACKUP_FORMAT = 'reqspace-backup';
const ROW_TABLES = ['collections', 'folders', 'requests', 'snapshots', 'environments', 'history'] as const;

export interface LocalCounts { collections: number; requests: number; environments: number; history: number }

export async function createBackup(store: LocalStore, now = new Date().toISOString()) {
  const kv = async (id: string) => (await store.get('kv', id)) ?? null;
  const rows = Object.fromEntries(await Promise.all(ROW_TABLES.map(async (t) => [t, await store.all(t)])));
  return { format: BACKUP_FORMAT, version: 1, exportedAt: now, ...rows, globalEnvironment: await kv('globalEnvironment'), profileVariables: await kv('profileVariables'), settings: await kv('settings') } as Record<string, any>;
}

export async function countLocal(store: LocalStore): Promise<LocalCounts> {
  const n = async (t: LocalTable) => (await store.all(t)).length;
  return { collections: await n('collections'), requests: await n('requests'), environments: await n('environments'), history: await n('history') };
}

/** "2 collections, 5 requests and 1 environment"; null when there is nothing to list. */
export function describeCounts(c: LocalCounts): string | null {
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const parts = [c.collections && plural(c.collections, 'collection'), c.requests && plural(c.requests, 'request'), c.environments && plural(c.environments, 'environment'), c.history && `${c.history} history ${c.history === 1 ? 'entry' : 'entries'}`].filter(Boolean) as string[];
  if (!parts.length) return null;
  return parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

const pick = (o: any, keys: string[]) => Object.fromEntries(keys.filter((k) => o?.[k] !== undefined && o[k] !== null).map((k) => [k, o[k]]));
const vars = (v: any) => (Array.isArray(v) ? v.filter((x) => x && typeof x.key === 'string') : []);

/** The body of POST /workspaces/:id/import-local: the local rows, cut to the fields the server's schemas accept. */
export async function buildImportPayload(store: LocalStore, migrationId: string) {
  const all = (t: LocalTable) => store.all(t);
  const { _id: _s, id: _i, ...settings } = (await store.get('kv', 'settings')) ?? ({} as any);
  const history = (await all('history')).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).slice(0, 100);
  return {
    migrationId,
    collections: (await all('collections')).map((c) => ({ id: c._id, ...pick(c, ['name', 'description', 'variables', 'auth', 'preRequestScript', 'testScript', 'order']) })),
    folders: (await all('folders')).map((f) => ({ id: f._id, parentFolderId: f.parentFolderId ?? null, ...pick(f, ['collectionId', 'name', 'description', 'auth', 'preRequestScript', 'testScript', 'order']) })),
    requests: (await all('requests')).map((r) => ({ id: r._id, folderId: r.folderId ?? null, ...pick(r, ['collectionId', 'name', 'method', 'url', 'params', 'headers', 'auth', 'body', 'settings', 'preRequestScript', 'testScript', 'description', 'order']) })),
    snapshots: (await all('snapshots')).map((s) => ({
      id: s._id, requestId: s.requestId, includeSecrets: !!s.secretsIncluded, ...pick(s, ['name', 'description', 'isSample', 'createdAt']),
      request: pick(s.request, ['method', 'url', 'resolvedUrl', 'params', 'headers', 'auth', 'body']),
      response: { ...pick(s.response, ['status', 'statusText', 'headers', 'responseTime', 'size', 'bodyTruncated']), body: s.response?.body ?? '', ...(s.response?.binary ? { isBase64: true } : {}) },
    })),
    environments: (await all('environments')).map((e) => ({ id: e._id, name: e.name, variables: vars(e.variables), ...pickEnvSettings(e) })),
    globalVariables: vars((await store.get('kv', 'globalEnvironment'))?.variables),
    profileVariables: vars((await store.get('kv', 'profileVariables'))?.variables),
    history: history.map((h) => ({ id: h._id, ...pick(h, ['method', 'url', 'createdAt', 'statusCode', 'duration', 'requestSnapshot']), responseSnapshot: { ...h.responseSnapshot, body: h.responseSnapshot?.body ?? '' } })),
    settings,
  };
}

export class BackupError extends Error {}

export async function restoreBackup(store: LocalStore, backup: any, newId: () => string = () => crypto.randomUUID()): Promise<LocalCounts> {
  if (!backup || backup.format !== BACKUP_FORMAT) throw new BackupError('This is not a reqSpace backup file.');
  if (typeof backup.version !== 'number' || backup.version > 1) throw new BackupError('This backup was made by a newer version of reqSpace.');
  const list = (t: string): any[] => (Array.isArray(backup[t]) ? backup[t] : []);
  return store.tx(async () => {
    const ids = new Map<string, string>();
    const fresh = (old: string) => { const id = newId(); ids.set(old, id); return id; };
    const added: LocalCounts = { collections: 0, requests: 0, environments: 0, history: 0 };

    // New collections go after the ones already here, and keep a free name.
    const existing = await store.all('collections');
    const taken = new Set(existing.map((c) => c.name));
    for (const c of list('collections')) {
      let name = c.name;
      for (let n = 2; taken.has(name); n++) name = `${c.name} (${n})`;
      taken.add(name);
      const _id = fresh(c._id);
      await store.put('collections', { ...c, _id, id: _id, name, order: existing.length + added.collections++ });
    }
    for (const f of list('folders')) fresh(f._id);
    for (const f of list('folders')) {
      if (!ids.has(f.collectionId)) continue;
      const _id = ids.get(f._id)!;
      await store.put('folders', { ...f, _id, id: _id, collectionId: ids.get(f.collectionId), parentFolderId: f.parentFolderId ? ids.get(f.parentFolderId) ?? null : null });
    }
    for (const r of list('requests')) {
      if (!ids.has(r.collectionId)) continue;
      const _id = fresh(r._id);
      await store.put('requests', { ...r, _id, id: _id, collectionId: ids.get(r.collectionId), folderId: r.folderId ? ids.get(r.folderId) ?? null : null });
      added.requests++;
    }
    // A wait for a Kafka message points at the restored copy of its connection (ids are all known only now).
    for (const r of list('requests')) {
      const row = ids.has(r._id) && r.settings?.waitForMessage ? await store.get('requests', ids.get(r._id)!) : null;
      if (row) await store.put('requests', { ...row, settings: remapWait(row.settings, ids) });
    }
    for (const s of list('snapshots')) {
      if (!ids.has(s.requestId) || !ids.has(s.collectionId)) continue;
      const _id = newId();
      await store.put('snapshots', { ...s, _id, id: _id, requestId: ids.get(s.requestId), collectionId: ids.get(s.collectionId) });
    }
    for (const e of list('environments')) {
      const _id = newId();
      await store.put('environments', { ...e, _id, id: _id });
      added.environments++;
    }
    for (const h of list('history')) {
      const _id = newId();
      await store.put('history', { ...h, _id, id: _id });
      added.history++;
    }
    // History stays within its cap: the newest entries win.
    const all = (await store.all('history')).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    for (const old of all.slice(HISTORY_LIMIT)) await store.del('history', old._id);

    // Variables are added by name; a name that is already here keeps its value. Same for settings.
    const addVars = async (id: string, incoming: any) => {
      const inc = Array.isArray(incoming?.variables) ? incoming.variables : [];
      if (!inc.length) return;
      const cur = (await store.get('kv', id)) ?? incoming;
      const have = new Set((cur.variables ?? []).map((v: any) => v.key));
      const variables = [...(cur.variables ?? []), ...inc.filter((v: any) => !have.has(v.key))];
      await store.put('kv', { ...cur, _id: id, variables });
    };
    await addVars('globalEnvironment', backup.globalEnvironment);
    await addVars('profileVariables', backup.profileVariables);
    if (backup.settings && typeof backup.settings === 'object') {
      const cur = (await store.get('kv', 'settings')) ?? { _id: 'settings' };
      // Favorites and pins point at ids this restore has just replaced: map them, and add them to the ones already here.
      const remap = (key: string) => {
        const incoming = backup.settings[key];
        if (!incoming || typeof incoming !== 'object') return {};
        const have = cur[key] && typeof cur[key] === 'object' ? cur[key] : {};
        const out: Record<string, string[]> = { ...have };
        for (const [ws, old] of Object.entries<any>(incoming)) {
          const mapped = (Array.isArray(old) ? old : []).map((id) => ids.get(id)).filter((id): id is string => !!id);
          out[ws] = [...new Set([...(out[ws] ?? []), ...mapped])];
        }
        return { [key]: out };
      };
      await store.put('kv', { ...backup.settings, ...cur, ...remap('favoriteRequests'), ...remap('pinnedCollections'), _id: 'settings' });
    }
    return added;
  });
}

/** Everything local goes: all rows, the single kv rows too. */
export async function deleteLocalData(store: LocalStore): Promise<void> {
  await store.tx(async () => {
    for (const t of [...ROW_TABLES, 'kv'] as const) for (const r of await store.all(t)) await store.del(t, r._id);
  });
}
