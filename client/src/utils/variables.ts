import { useEnvironmentStore } from '../store/environmentStore';
import { useCollectionStore } from '../store/collectionStore';
import { useRequestStore } from '../store/requestStore';
import { useConsoleStore } from '../store/consoleStore';
import { useToastStore } from '../store/toastStore';
import { useFileStore } from '../store/fileStore';
import { resolveDynamicVars, expandVariables, SCOPE_ORDER, type VarScope } from './dynamicVars';
import { collectionWrites, resolveText, scopeValues, varMap, type ResolveOptions, type ScopeLists } from './varScopes';
export { resolveDynamicVars, expandVariables, type VarScope };

export const DYNAMIC_VARS = ['$guid', '$randomUUID', '$timestamp', '$isoTimestamp', '$randomInt', '$randomBoolean', '$randomFirstName', '$randomLastName', '$randomEmail', '$randomColor', '$randomWord'];

/** Names offered by `{{` completion and "Insert": enabled global, active-environment and profile variables, then the dynamic ones. */
export function listVariableNames(): { env: string[]; dynamic: string[] } {
  const { environments, activeEnvironmentId, globalEnvironment, userProfileVariables } = useEnvironmentStore.getState();
  const vars = [
    ...(globalEnvironment?.variables || []),
    ...(environments.find(e => e._id === activeEnvironmentId)?.variables || []),
    ...(userProfileVariables || []),
  ].filter(v => v.enabled && v.key);
  return { env: Array.from(new Set(vars.map(v => v.key))), dynamic: DYNAMIC_VARS };
}

export interface NameSuggestion { name: string; tag: string; group: 0 | 1 | 2 }

/**
 * Variable names to offer while typing a variable NAME: the ones already in the list being edited
 * (`current`), then other scopes (global, profile, other environments, collections), then the dynamic ones.
 * `skip` = the scope being edited ('global', 'profile' or an environment id) so it is not suggested twice.
 */
export function suggestVariableNames(query: string, current: string[], currentLabel: string, skip?: string): NameSuggestion[] {
  const { environments, globalEnvironment, userProfileVariables } = useEnvironmentStore.getState();
  const collections = useCollectionStore.getState().collections;
  const seen = new Set<string>();
  const out: NameSuggestion[] = [];
  const add = (names: (string | undefined)[], tag: string, group: 0 | 1 | 2) => {
    for (const name of names) {
      if (!name || seen.has(name)) continue;
      seen.add(name);
      out.push({ name, tag, group });
    }
  };
  add(current, currentLabel, 0);
  if (skip !== 'global') add((globalEnvironment?.variables || []).map(v => v.key), 'Global', 1);
  if (skip !== 'profile') add((userProfileVariables || []).map(v => v.key), 'Personal', 1);
  for (const e of environments) if (e._id !== skip) add((e.variables || []).map(v => v.key), e.name, 1);
  for (const c of collections) add(((c as any).variables || []).map((v: any) => v.key), 'Collection', 1);
  add(DYNAMIC_VARS, 'Dynamic', 2);
  const q = query.trim().toLowerCase();
  const match = out.filter(s => s.name.toLowerCase().includes(q) && s.name.toLowerCase() !== q);
  const rank = (s: NameSuggestion) => s.group * 2 + (s.name.toLowerCase().startsWith(q) ? 0 : 1);
  return match.sort((a, b) => rank(a) - rank(b)).slice(0, 40); // Array.sort is stable
}

export interface VarHit { scope: VarScope; value: string; secret: boolean }

/**
 * Every scope that defines `name`, highest precedence first (SCOPE_ORDER, as on Send).
 * The first hit wins. The collection is the active request's unless one is given.
 */
export function resolveWithSource(name: string, collectionId: string | undefined = useRequestStore.getState().activeRequest?.collectionId): VarHit[] {
  const { environments, activeEnvironmentId, globalEnvironment, userProfileVariables } = useEnvironmentStore.getState();
  const activeEnv = environments.find(e => e._id === activeEnvironmentId);
  const last = (vars?: any[]) => vars?.filter(v => v.enabled && v.key === name).pop();
  const hits: VarHit[] = [];
  const add = (scope: VarScope, v: any, value: string) => v && hits.push({ scope, value, secret: v.type === 'secret' || !!v.isSecret });
  const p = last(userProfileVariables);
  add('profile', p, String(p?.value !== undefined ? p.value : (p?.currentValue || '')));
  const c = collectionId ? last((useCollectionStore.getState().collections.find(x => x._id === collectionId) as any)?.variables) : undefined;
  add('collection', c, c?.value || '');
  const e = last(activeEnv?.variables);
  add('environment', e, e?.currentValue || e?.initialValue || '');
  const g = last(globalEnvironment?.variables);
  add('global', g, g?.currentValue || g?.initialValue || '');
  // An empty Personal value gives way to every other scope (as in varScopes winners()).
  const rank = (h: VarHit) => (h.scope === 'profile' && h.value === '' ? SCOPE_ORDER.length : SCOPE_ORDER.indexOf(h.scope));
  return hits.sort((x, y) => rank(x) - rank(y));
}

export { collectionWrites, type ResolveOptions };

/** What scripts set with pm.collectionVariables, per collection, for this session: never saved, like a script-set environment value. */
const sessionCollection = new Map<string, Map<string, string>>();
let sessionVersion = 0;
const sessionListeners = new Set<() => void>();
// Told after the write: the listeners read the map.
const sessionChanged = () => { sessionVersion++; queueMicrotask(() => sessionListeners.forEach((fn) => fn())); };
/** For useSyncExternalStore: tells when a script wrote a collection variable. */
export const subscribeSessionCollection = (fn: () => void) => { sessionListeners.add(fn); return () => { sessionListeners.delete(fn); }; };
export const sessionCollectionVersion = () => sessionVersion;
export function writeSessionCollection(collectionId: string | undefined, action: string, key: string, value?: string) {
  if (!collectionId) return;
  sessionChanged();
  let m = sessionCollection.get(collectionId);
  if (!m) sessionCollection.set(collectionId, m = new Map());
  if (action === 'set') m.set(key, value ?? '');
  else if (action === 'unset') m.delete(key);
  else if (action === 'clear') m.clear();
}

/** The collection variables whose value in force a script wrote. */
export const sessionCollectionKeys = (collectionId?: string) => new Set(collectionId ? sessionCollection.get(collectionId)?.keys() : undefined);

/** pm.collectionVariables writes as they are now; calling the result puts them back. */
export function snapshotSessionCollection(collectionId?: string): () => void {
  if (!collectionId) return () => {};
  const before = new Map(sessionCollection.get(collectionId));
  return () => { sessionCollection.set(collectionId, before); sessionChanged(); };
}

/** The stored variable lists the app has for this collection. */
export function scopeLists(collectionId?: string): ScopeLists {
  const { environments, activeEnvironmentId, globalEnvironment, userProfileVariables } = useEnvironmentStore.getState();
  return {
    global: globalEnvironment?.variables,
    environment: environments.find(e => e._id === activeEnvironmentId)?.variables,
    collection: withSessionValues(collectionId, collectionId ? useCollectionStore.getState().collections.find(c => c._id === collectionId)?.variables : undefined),
    profile: userProfileVariables,
  };
}

function withSessionValues(collectionId: string | undefined, list: any[] | undefined): any[] | undefined {
  const session = collectionId ? sessionCollection.get(collectionId) : undefined;
  if (!session?.size) return list;
  const stored = list || [];
  return [
    ...stored.map(v => (session.has(v.key) ? { ...v, value: session.get(v.key) } : v)),
    ...[...session].filter(([key]) => !stored.some(v => v.key === key)).map(([key, value]) => ({ key, value, enabled: true })),
  ];
}

export const storedScopes = (collectionId?: string, localVariables?: Map<string, string>) => scopeValues(scopeLists(collectionId), localVariables);

const buildVarMap = (collectionId?: string, iterationData?: Record<string, any>, localVariables?: Map<string, string>) =>
  varMap(storedScopes(collectionId, localVariables), iterationData, localVariables, useFileStore.getState().temp);

/** The file variables in force for a send: names whose winning row is a file variable. */
export const fileVariables = (collectionId?: string, iterationData?: Record<string, any>, localVariables?: Map<string, string>) =>
  buildVarMap(collectionId, iterationData, localVariables).files;

/** The winning value of a variable name (same precedence as sending), or undefined when no scope defines it. */
export function variableLookup(collectionId?: string): (name: string) => string | undefined {
  const vars = buildVarMap(collectionId);
  return (name) => vars.get(name);
}

/**
 * A cycle or a too-deep chain of nested variables is the user's data, not an app fault: it goes to the app's
 * Console and a warning toast (identical toasts are merged), never console.warn (that is reported as an app error).
 */
function warnVariable(message: string) {
  useConsoleStore.getState().addLog({ type: 'warn', message });
  useToastStore.getState().addToast('warning', message);
}

export function resolveAllVariables(text: string, collectionId?: string, iterationData?: Record<string, any>, localVariables?: Map<string, string>, opts: ResolveOptions = {}): string {
  if (!text) return '';
  return resolveText(text, buildVarMap(collectionId, iterationData, localVariables), { ...opts, onWarn: opts.onWarn ?? warnVariable });
}
