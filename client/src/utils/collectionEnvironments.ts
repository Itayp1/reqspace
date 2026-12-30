import api from '../api/axios';
import { useAuthStore } from '../store/authStore';
import { useCollectionStore, type Collection } from '../store/collectionStore';
import { useEnvironmentStore, type Environment } from '../store/environmentStore';
import { useToastStore } from '../store/toastStore';
import { useRequestStore } from '../store/requestStore';
import { usedVariableNames } from './missingVariables';

// Environments attached to a collection (docs/plans/collection-environment-spec.md). A collection carries
// `environmentIds` (default first); the environments themselves stay workspace-level. The server decides who reads
// what (a limited member gets only the environments attached to collections they can open): this module only arranges
// what the environment store already holds.

export const MAX_COLLECTION_ENVIRONMENTS = 10;

export const collectionById = (id?: string | null): Collection | undefined =>
  id ? useCollectionStore.getState().collections.find((c) => c._id === id) : undefined;

/** The environments attached to a collection, in order (default first), that this user can read. */
export function attachedEnvironments(collection: Pick<Collection, 'environmentIds'> | undefined | null, environments: Environment[]): Environment[] {
  const out: Environment[] = [];
  for (const id of collection?.environmentIds ?? []) {
    const e = environments.find((x) => x._id === id);
    if (e) out.push(e);
  }
  return out;
}

/** The collections (this user can open) an environment is attached to, each with whether it is that collection's default. */
export function collectionsOfEnvironment(envId: string, collections: Collection[]): Array<{ collection: Collection; isDefault: boolean }> {
  return collections.filter((c) => c.environmentIds?.includes(envId)).map((c) => ({ collection: c, isDefault: c.environmentIds![0] === envId }));
}

/** "dev", "dev or staging", "dev, staging or qa". */
export function namesOr(names: string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}`;
}

/** The Postman file name of an environment: `<env>.postman_environment.json`, with characters a file system refuses replaced. */
export function environmentFileName(name: string): string {
  const safe = name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').replace(/^\.+/, '').trim() || 'environment';
  return `${safe}.postman_environment.json`;
}

/** Whether a workspace role may attach or detach (a workspace owner or editor; plus Can edit on the collection). */
export function canAttachEnvironments(collectionId: string | null | undefined): boolean {
  const auth = useAuthStore.getState();
  if (auth.user?.isSuperAdmin) return true;
  const ws = auth.activeWorkspace;
  if (!ws) return true; // local (guest) workspace
  if (ws.myRole !== 'editor' && ws.myRole !== 'owner') return false;
  const role = collectionById(collectionId)?.myRole ?? ws.myRole;
  return role === 'editor' || role === 'owner';
}

/** The collections an environment is not attached to and this user may not attach it to (Can view on them). */
export function collectionsWithoutAttachRight(envId: string, collections: Collection[]): Collection[] {
  return collections.filter((c) => !c.environmentIds?.includes(envId) && !canAttachEnvironments(c._id));
}

export const isLimitedMember = () => useAuthStore.getState().activeWorkspace?.myRole === 'limited';

// ── Who chose an environment this session (the default is picked only for someone who has not) ──
const chosenKey = (workspaceId: string) => `reqspace-env-chosen:${workspaceId}`;
export function hasChosenEnvironment(workspaceId: string | undefined): boolean {
  if (!workspaceId) return false;
  try { return sessionStorage.getItem(chosenKey(workspaceId)) === '1'; } catch { return false; }
}
/** The picker, the mismatch hint's Switch and Missing variables' Use: a choice of the person (No environment included). */
export function chooseEnvironment(id: string | null) {
  const ws = useAuthStore.getState().activeWorkspace?._id;
  if (ws) { try { sessionStorage.setItem(chosenKey(ws), '1'); } catch { /* not remembered */ } }
  useEnvironmentStore.getState().setActiveEnvironmentId(id);
}

/** Saves the ordered list of a collection's environments (attach, detach, Make default) and updates the tree. */
export async function saveCollectionEnvironments(collectionId: string, environmentIds: string[]): Promise<Collection | null> {
  try {
    const res = await api.put(`/collections/${collectionId}/environments`, { environmentIds });
    const ids: string[] = Array.isArray(res.data?.environmentIds) ? res.data.environmentIds : environmentIds;
    useCollectionStore.getState().applyCollectionUpserted({ ...(collectionById(collectionId) as Collection), environmentIds: ids });
    return collectionById(collectionId) ?? null;
  } catch (e: any) {
    useToastStore.getState().addToast('error', e?.response?.data?.message || 'Could not change the environments of this collection');
    return null;
  }
}

/** Attaches one environment (at the end) with the spec's toast. */
export async function attachEnvironment(collectionId: string, env: Pick<Environment, '_id' | 'name'>): Promise<boolean> {
  const c = collectionById(collectionId);
  if (!c) return false;
  const list = c.environmentIds ?? [];
  if (list.includes(env._id)) return true;
  if (list.length >= MAX_COLLECTION_ENVIRONMENTS) {
    useToastStore.getState().addToast('info', `Up to ${MAX_COLLECTION_ENVIRONMENTS} environments per collection`);
    return false;
  }
  if (!(await saveCollectionEnvironments(collectionId, [...list, env._id]))) return false;
  useToastStore.getState().addToast('success', `Everyone who can open ${c.name} can now pick it.`, undefined, `${env.name} attached to ${c.name}`);
  return true;
}

export async function detachEnvironment(collectionId: string, env: Pick<Environment, '_id' | 'name'>): Promise<boolean> {
  const c = collectionById(collectionId);
  if (!c) return false;
  if (!(await saveCollectionEnvironments(collectionId, (c.environmentIds ?? []).filter((x) => x !== env._id)))) return false;
  useToastStore.getState().addToast('success', 'The environment is not deleted. Limited members who saw it only here no longer see it.', undefined, `${env.name} detached from ${c.name}`);
  return true;
}

export async function makeDefaultEnvironment(collectionId: string, env: Pick<Environment, '_id' | 'name'>): Promise<boolean> {
  const c = collectionById(collectionId);
  if (!c) return false;
  if (!(await saveCollectionEnvironments(collectionId, [env._id, ...(c.environmentIds ?? []).filter((x) => x !== env._id)]))) return false;
  useToastStore.getState().addToast('success', `${env.name} is now the default for ${c.name}`);
  return true;
}

// Edit settings lives in the Collections panel: asked for from elsewhere, the panel opens and takes the request on mount.
let pendingGroupEdit: Record<string, unknown> | null = null;
export function takePendingGroupEdit() { const p = pendingGroupEdit; pendingGroupEdit = null; return p; }

/** Opens a collection's Edit settings on its Environments tab (switching the sidebar to Collections if needed). */
export function openCollectionEnvironments(collectionId: string) {
  const c = collectionById(collectionId);
  const detail = { type: 'collection', id: collectionId, name: c?.name ?? '', tab: 'environments' };
  pendingGroupEdit = detail;
  window.dispatchEvent(new Event('reqspace:open-collections'));
  window.dispatchEvent(new CustomEvent('edit-group', { detail }));
}

/** Every `{{name}}` the requests of a collection use (URL, params, headers, body, auth), sorted. */
export async function usedNamesOfCollection(collectionId: string): Promise<string[]> {
  try {
    const { data } = await api.get(`/collections/${collectionId}/requests`);
    const names = new Set<string>();
    const scripts = [collectionById(collectionId)?.preRequestScript, collectionById(collectionId)?.testScript];
    for (const r of Array.isArray(data) ? data : []) {
      scripts.push(r?.preRequestScript, r?.testScript);
      for (const n of usedVariableNames(r)) names.add(n);
      for (const m of JSON.stringify(r?.auth ?? '').matchAll(/\{\{([^{}"]+)\}\}/g)) { const n = m[1].trim(); if (n && !n.startsWith('$')) names.add(n); }
    }
    // Names a script sets are made at run time: no environment has to define them (same as the runner's Missing variables).
    for (const n of scriptSetNames(scripts)) names.delete(n);
    return [...names].sort();
  } catch { return []; }
}

/** The names scripts set: pm.environment.set('x', ...), pm.variables.set('x', ...). */
export function scriptSetNames(scripts: Array<string | null | undefined>): string[] {
  return scripts.flatMap((t) => (typeof t === 'string' ? [...t.matchAll(/\.set\(\s*['"]([^'"]+)['"]/g)].map((m) => m[1].trim()) : []));
}

/** Names the collection and the user's profile define for every environment (the runner counts them too). */
export function definedOutsideEnvironments(collection: Pick<Collection, 'variables'> | undefined | null): string[] {
  return [...(collection?.variables ?? []), ...useEnvironmentStore.getState().userProfileVariables].filter((v) => v.enabled !== false).map((v) => v.key);
}

/** The used names an environment does not define (Globals, and `alsoDefined` such as collection and profile variables, count as defined). */
export function missingIn(env: Pick<Environment, 'variables'>, used: string[], globals: Environment | null, alsoDefined: string[] = []): string[] {
  const has = new Set([...(env.variables ?? []), ...(globals?.variables ?? [])].filter((v) => v.enabled !== false).map((v) => v.key).concat(alsoDefined));
  return used.filter((n) => !has.has(n));
}

/** Downloads each environment as `<env>.postman_environment.json`, secret values left empty (collection Export). */
export async function exportEnvironmentFiles(envs: Environment[]) {
  const { exportEnvironment } = await import('./exportFiles');
  for (const env of envs) {
    const variables = env.variables.map((v) => (v.isSecret ? { ...v, value: '', initialValue: '', currentValue: '' } : v));
    exportEnvironment(env.name, variables, false, true, undefined, environmentFileName(env.name));
  }
}

/**
 * A collection file names its attached environments. Environments imported in the same go may have been renamed
 * (a name taken in this workspace): the collection points at those, not at an older one with the original name.
 */
export function renameAttached(doc: any, renames: Map<string, string>): any {
  const names = doc?._reqspace?.environments;
  if (!renames.size || !Array.isArray(names)) return doc;
  return { ...doc, _reqspace: { ...doc._reqspace, environments: names.map((n: unknown) => (typeof n === 'string' && renames.get(n)) || n) } };
}

/** Closes the open tabs of environments that left the list (a role change to Limited), with the detach toast. */
export function closeTabsOfGoneEnvironments(before: Environment[]) {
  const now = useEnvironmentStore.getState().environments;
  const gone = before.filter((b) => !now.some((n) => n._id === b._id));
  // R6-DEMOTE-TOASTS: only environments whose tab was open are mentioned, in one toast.
  const open = new Set(useRequestStore.getState().tabs.filter((t) => t.tabType === 'environment').map((t) => t.environmentId));
  const shown = gone.filter((e) => open.has(e._id));
  for (const e of gone) useRequestStore.getState().closeEnvironmentTab(e._id);
  if (shown.length === 1) useToastStore.getState().addToast('info', 'It is not attached to a collection shared with you.', undefined, `${shown[0].name} is no longer available to you`);
  else if (shown.length > 1) {
    const names = shown.map((e) => e.name);
    useToastStore.getState().addToast('info', 'They are not attached to a collection shared with you.', undefined, `${shown.length} environment tabs were closed: ${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);
  }
}
