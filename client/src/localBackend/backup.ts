import { HISTORY_LIMIT, type LocalStore, type LocalTable } from './handlers';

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
