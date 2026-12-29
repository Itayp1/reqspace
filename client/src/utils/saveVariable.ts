/**
 * Saving a file as a file variable: the names, and the one-variable PATCH every entry point uses (the Globals /
 * environment editor, the file dialog, "Save as variable"). A file variable is never a draft.
 */
import api from '../api/axios';
import { useAuthStore } from '../store/authStore';
import { useEnvironmentStore, type EnvironmentVariable } from '../store/environmentStore';
import { ownEnvPatches } from '../store/conflictStore';
import { useFileStore, uploadVariableFile } from '../store/fileStore';
import { useCollectionStore } from '../store/collectionStore';
import { useToastStore } from '../store/toastStore';
import { writeSessionCollection, type VarScope } from './variables';

const MB = 1024 * 1024;
export const limitLabel = (n: number) => (n >= MB ? `${+(n / MB).toFixed(1)} MB` : `${Math.round(n / 1024)} KB`);
export const sizeLabel = (n: number) => (n >= 1024 * MB ? `${(n / 1024 / MB).toFixed(1)} GB` : n >= MB ? `${(n / MB).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`);
export const base64Size = (n: number) => Math.ceil(n / 3) * 4;
/** Text a body can take "as is". */
export const isTextType = (type?: string) => /^(text\/|application\/(xml|json|soap\+xml|javascript|x-www-form-urlencoded))/.test(type || '');

/** `contract-prod.xml` -> `contractProd`. */
export const camelName = (fileName: string) => {
  const stem = fileName.replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9]+(.)?/g, (_, c) => (c ? c.toUpperCase() : ''));
  return stem.replace(/^[A-Z]/, (c) => c.toLowerCase()) || 'file';
};

export const nameError = (name: string) => (!name ? 'Enter a name.'
  : !/^[A-Za-z0-9_.-]+$/.test(name) ? 'Use letters, digits, and _ - . only.'
  : /^temp\./.test(name) ? 'Names starting with temp. are for temporary files. Choose another name.' : '');

/** A saved file variable of some scope ('global' or an environment id). */
export interface ScopeFile { key: string; scopeId: string; scope: string; file: NonNullable<EnvironmentVariable['file']> }

/** The name the other environments use for the file this one looks like (`contract-prod.xml` -> `contract`). */
export function stemMatch(fileName: string, candidates: ScopeFile[]): string | undefined {
  const stem = camelName(fileName).toLowerCase();
  return candidates
    .filter((c) => stem.startsWith(c.key.toLowerCase()) || stem.startsWith(camelName(c.file.name).toLowerCase()))
    .sort((a, b) => b.key.length - a.key.length)[0]?.key;
}

/** Every saved file variable of the loaded scopes (Globals first). */
export function scopeFiles(): ScopeFile[] {
  const { environments, globalEnvironment } = useEnvironmentStore.getState();
  return [
    ...(globalEnvironment?.variables || []).map((v) => ({ v, scopeId: 'global', scope: 'Global' })),
    ...environments.flatMap((e) => (e.variables || []).map((v) => ({ v, scopeId: e._id, scope: e.name }))),
  ].filter((x) => x.v.type === 'file' && x.v.file?.sha256 && x.v.key).map((x) => ({ key: x.v.key, scopeId: x.scopeId, scope: x.scope, file: x.v.file! }));
}
export const scopeName = (scopeId: string) => (scopeId === 'global' ? 'Global' : useEnvironmentStore.getState().environments.find((e) => e._id === scopeId)?.name ?? '');
export const scopeVariables = (scopeId: string): EnvironmentVariable[] => {
  const st = useEnvironmentStore.getState();
  return (scopeId === 'global' ? st.globalEnvironment : st.environments.find((e) => e._id === scopeId))?.variables || [];
};

/**
 * Where a new file variable goes by default, and under which name: Global; but when an environment already has
 * a file variable whose name matches the file, that name, in the active environment (or, when the active one
 * already has it, the first environment that does not).
 */
export function whereDefault(fileName: string): { scopeId: string; name: string } {
  const { environments, activeEnvironmentId } = useEnvironmentStore.getState();
  const match = stemMatch(fileName, scopeFiles().filter((x) => x.scopeId !== 'global'));
  const unique = (scopeId: string, base: string) => { const keys = new Set(scopeVariables(scopeId).map((v) => v.key)); let k = base; for (let n = 2; keys.has(k); n++) k = `${base}${n}`; return k; };
  if (!match) return { scopeId: 'global', name: unique('global', camelName(fileName)) };
  const has = (id: string) => scopeVariables(id).some((v) => v.key === match);
  const scopeId = activeEnvironmentId && !has(activeEnvironmentId) ? activeEnvironmentId : (environments.find((e) => !has(e._id))?._id ?? activeEnvironmentId ?? 'global');
  return { scopeId, name: match };
}

// The patches of one scope go one after another, so they do not race each other's version.
const queues = new Map<string, Promise<unknown>>();

/** One change of one variable row of a scope. The store takes the saved row; resolves with it and the new version. */
export function patchScopeVariable(scopeId: string, key: string, change: { set: Omit<EnvironmentVariable, 'type'> } | { remove: true }): Promise<{ variable?: EnvironmentVariable; version: number }> {
  const ws = useAuthStore.getState().activeWorkspace?._id;
  const url = scopeId === 'global' ? `/workspaces/${ws}/global-environment/variables` : `/environments/${scopeId}/variables`;
  const run = (queues.get(scopeId) ?? Promise.resolve()).catch(() => {}).then(async () => {
    ownEnvPatches.add(scopeId); // its socket echo is not somebody else's save (SocketSync)
    try {
      const { variable, version, usedBytes } = (await api.patch(url, { key, ...change })).data;
      ownEnvPatches.add(`${scopeId}:${version}`);
      const store = useEnvironmentStore.getState();
      const cur = scopeId === 'global' ? store.globalEnvironment : store.environments.find((e) => e._id === scopeId);
      if (cur && (cur.version ?? 0) < version) { // else the socket event already brought it
        const rows = cur.variables || [];
        const variables = 'remove' in change ? rows.filter((r) => r.key !== key)
          : rows.some((r) => r.key === key) ? rows.map((r) => (r.key === key ? variable : r)) : [...rows, variable];
        store.applyEnvironmentUpserted({ ...cur, variables, version });
      }
      if (typeof usedBytes === 'number') useFileStore.setState((st) => ({ limits: { ...st.limits, usedBytes } }));
      return { variable: variable as EnvironmentVariable | undefined, version: version as number };
    } finally {
      ownEnvPatches.delete(scopeId);
    }
  });
  queues.set(scopeId, run);
  return run;
}

/** Why the server refused a file, in the user's words. */
export function refusal(e: any, size: number): string {
  const { limits } = useFileStore.getState();
  if (e?.response?.data?.code === 'FILES_QUOTA') {
    useFileStore.setState({ quotaRefused: true });
    return `Not saved: the workspace file storage is full (${sizeLabel(limits.usedBytes)} of ${limitLabel(limits.quotaBytes)}). Delete files you no longer use, or ask an admin to raise the limit.`;
  }
  if (e?.response?.status === 413) return `Not saved: a file variable can be up to ${limitLabel(limits.maxVariableBytes)}. This file is ${sizeLabel(size)}.`;
  return `Not saved: ${e?.response?.data?.message || 'the upload failed.'}`;
}

/** Uploads the bytes (unless a loaded scope already holds them) and saves the variable `key` of `scopeId` with them. */
export async function saveFileVariable(opts: {
  scopeId: string; key: string; file: Blob; fileName: string; mode: 'base64' | 'asis';
  /** The row being replaced or renamed, when its name differs from `key`. */
  oldKey?: string; enabled?: boolean; onProgress?: (percent: number) => void;
}): Promise<{ variable?: EnvironmentVariable; version: number }> {
  const sha256 = await uploadVariableFile(opts.file, (sha) => scopeFiles().some((x) => x.file.sha256 === sha), opts.onProgress ?? (() => {}));
  const file = { sha256, name: opts.fileName, size: opts.file.size, contentType: opts.file.type || 'application/octet-stream', mode: opts.mode };
  return patchScopeVariable(opts.scopeId, opts.oldKey ?? opts.key, { set: { key: opts.key, enabled: opts.enabled ?? true, file } });
}

// One save at a time, each built from the list the one before it left, so two quick edits never drop one another.
let saves: Promise<unknown> = Promise.resolve();

/**
 * Sets `name` to `value` in one scope (an existing variable keeps its Initial value), creating it there if it is not
 * defined in it yet, and turning it on if it was off. `collectionId` is for the collection scope.
 */
export function saveVariable(scope: VarScope, name: string, value: string, collectionId?: string): Promise<void> {
  const environmentId = useEnvironmentStore.getState().activeEnvironmentId; // the one on screen now, not when its turn comes
  const run = saves.catch(() => {}).then(() => writeVariable(scope, name, value, environmentId, collectionId));
  saves = run;
  return run;
}

// What scripts wrote on Personal and the server does not have yet, by name.
const personalWrites = new Map<string, EnvironmentVariable>();
const withPersonalWrites = (rows: EnvironmentVariable[]) =>
  rows.map((v) => { const w = v.enabled ? personalWrites.get(v.key) : undefined; return w ? { ...v, value: w.value, setByScript: w.setByScript } : v; });

/**
 * A script changed the Personal list: in force at once, saved in the background. Only the changed values are saved, on
 * top of the list the server has then, so a window opened earlier never drops what another one added.
 */
export function savePersonalFromScript(next: EnvironmentVariable[]): void {
  const { userProfileVariables: now, setUserProfileVariables } = useEnvironmentStore.getState();
  const changed = next.filter((v) => !now.includes(v));
  if (!changed.length) return;
  const queued = personalWrites.size > 0;
  for (const v of changed) personalWrites.set(v.key, v);
  setUserProfileVariables(next);
  if (queued) return; // the save that waits its turn takes these too
  const user = useAuthStore.getState().user?.id;
  saves = saves.catch(() => {}).then(async () => {
    if (useAuthStore.getState().user?.id !== user) { personalWrites.clear(); return; } // signed out meanwhile
    let taken = false; // later writes wait for the next save
    try {
      const stored: EnvironmentVariable[] = (await api.get('/user-profile-variables')).data.variables || [];
      const variables = withPersonalWrites(stored);
      personalWrites.clear();
      taken = true;
      const res = await api.put('/user-profile-variables', { variables });
      useEnvironmentStore.getState().setUserProfileVariables(withPersonalWrites(res.data.variables || variables));
    } catch {
      if (!taken) personalWrites.clear();
      useToastStore.getState().addToast('error', 'A script changed your Personal variables, but they were not saved. The new values last until you reload.');
    }
  });
}

async function writeVariable(scope: VarScope, name: string, value: string, environmentId: string | null, collectionId?: string): Promise<void> {
  const env = useEnvironmentStore.getState();
  const upsert = (vars: any[], patch: object, created: object) => {
    const on = vars.some(v => v.key === name && v.enabled) ? {} : { enabled: true };
    return vars.some(v => v.key === name) ? vars.map(v => (v.key === name ? { ...v, ...patch, ...on } : v)) : [...vars, { key: name, enabled: true, type: 'default', ...created }];
  };
  const both = { initialValue: value, currentValue: value };

  if (scope === 'profile') {
    const vars = upsert(env.userProfileVariables, { value, setByScript: undefined }, { value });
    const res = await api.put('/user-profile-variables', { variables: vars });
    env.setUserProfileVariables(withPersonalWrites(res.data.variables || vars));
  } else if (scope === 'environment') {
    const cur = env.environments.find(e => e._id === environmentId)!;
    const res = await api.put(`/environments/${cur._id}`, { name: cur.name, variables: upsert(cur.variables, { currentValue: value }, both) });
    env.applyEnvironmentUpserted(res.data);
  } else if (scope === 'collection') {
    const put = (c: { variables?: any[]; version?: number }) =>
      api.put(`/collections/${collectionId}`, { variables: upsert(c.variables || [], { value }, { value }), baseVersion: c.version });
    const res = await put(useCollectionStore.getState().collections.find(c => c._id === collectionId)!).catch((e) => {
      // Somebody saved the collection meanwhile: the same one change, on top of theirs.
      const newer = e?.response?.status === 409 && e.response.data?.code === 'STALE' && e.response.data.current;
      if (!newer) throw e;
      return put(newer);
    });
    writeSessionCollection(collectionId, 'unset', name); // what a script set for this session gives way to the user's value
    useCollectionStore.setState(s => ({ collections: s.collections.map(c => (c._id === collectionId ? { ...c, variables: res.data.variables, version: res.data.version } : c)) }));
  } else {
    const workspaceId = useAuthStore.getState().activeWorkspace!._id;
    const res = await api.put(`/workspaces/${workspaceId}/global-environment`, { variables: upsert(env.globalEnvironment?.variables || [], { currentValue: value }, both) });
    env.setGlobalEnvironment({ ...res.data, isGlobal: true });
  }
}
