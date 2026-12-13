import Dexie from 'dexie';
import type { LocalStore, LocalTable } from './handlers';
import { markOutdated } from './storage';

/**
 * Guest mode keeps its data here, in its own IndexedDB database. It is never `ReqSpaceWebDB` (the server cache,
 * which is cleared whenever the user changes), so nothing a sign-in, sign-out or user switch does can touch it.
 */
class ReqSpaceLocalDB extends Dexie {
  constructor() {
    super('ReqSpaceLocalDB');
    // Every table is keyed by `_id`; `kv` holds single rows (global environment, profile variables, settings).
    this.version(1).stores({
      collections: '_id, workspaceId',
      folders: '_id, collectionId',
      requests: '_id, collectionId',
      environments: '_id, workspaceId',
      kv: '_id',
    });
    // v2 adds history and saved responses; the v1 tables are carried over untouched.
    this.version(2).stores({
      history: '_id, workspaceId, createdAt',
      snapshots: '_id, requestId, collectionId',
    });
    // Another tab runs newer code and upgraded the database: this tab lets go of it and asks to be reloaded.
    this.on('versionchange', () => { this.close(); markOutdated(); return false; });
  }
}

let localDb: ReqSpaceLocalDB | null = null;
const open = () => (localDb ??= new ReqSpaceLocalDB());

export const dexieStore: LocalStore = {
  all: (t: LocalTable) => open().table(t).toArray(),
  get: (t, id) => open().table(t).get(id),
  put: async (t, row) => { await open().table(t).put(row); },
  del: async (t, id) => { await open().table(t).delete(id); },
  tx: <T>(fn: () => Promise<T>): Promise<T> => { const d: any = open(); return d.transaction('rw', d.tables, fn); },
};
