import { useEnvironmentStore } from '../store/environmentStore';
import { useCollectionStore } from '../store/collectionStore';
import { useRequestStore } from '../store/requestStore';
import { useConsoleStore } from '../store/consoleStore';
import { useToastStore } from '../store/toastStore';
import { resolveDynamicVars, expandVariables, SCOPE_ORDER, type VarScope } from './dynamicVars';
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
  if (skip !== 'profile') add((userProfileVariables || []).map(v => v.key), 'Profile', 1);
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
  return hits.sort((x, y) => SCOPE_ORDER.indexOf(x.scope) - SCOPE_ORDER.indexOf(y.scope));
}

const runCollection = new WeakMap<Map<string, string>, Map<string, string>>();

/** What pm.collectionVariables.set wrote in the run that owns these locals: it has the collection's rank and is never saved. */
export function collectionWrites(localVariables: Map<string, string>): Map<string, string> {
  let writes = runCollection.get(localVariables);
  if (!writes) runCollection.set(localVariables, writes = new Map());
  return writes;
}

/** The stored scopes as `{{var}}` and the scripts see them: enabled variables only, with the same value fallbacks. */
export function storedScopes(collectionId?: string, localVariables?: Map<string, string>): Record<VarScope, Record<string, string>> {
  const { environments, activeEnvironmentId, globalEnvironment, userProfileVariables } = useEnvironmentStore.getState();
  const activeEnv = environments.find(e => e._id === activeEnvironmentId);
  const col = collectionId ? useCollectionStore.getState().collections.find(c => c._id === collectionId) : undefined;
  const pick = (vars: any[] | undefined, value: (v: any) => string): Record<string, string> =>
    Object.fromEntries((vars || []).filter(v => v.enabled && v.key).map(v => [v.key, value(v)]));
  const current = (v: any) => v.currentValue || v.initialValue || '';

  return {
    global: pick(globalEnvironment?.variables, current),
    environment: pick(activeEnv?.variables, current),
    collection: { ...pick(col?.variables, v => v.value || ''), ...Object.fromEntries((localVariables && runCollection.get(localVariables)) || []) },
    profile: pick(userProfileVariables, v => String(v.value !== undefined ? v.value : (v.currentValue || ''))),
  };
}

/** Every variable's winning value: the stored scopes by SCOPE_ORDER, then iteration data, then runtime locals. */
function buildVarMap(collectionId?: string, iterationData?: Record<string, any>, localVariables?: Map<string, string>): Map<string, string> {
  const scopes = storedScopes(collectionId, localVariables);
  const envVars = new Map<string, string>([...SCOPE_ORDER].reverse().flatMap((s) => Object.entries(scopes[s])));

  // Iteration data overrides every stored scope
  if (iterationData) {
    for (const [key, value] of Object.entries(iterationData)) {
      envVars.set(key, String(value));
    }
  }

  // Runtime local variables override everything
  if (localVariables) {
    for (const [key, value] of localVariables.entries()) {
      envVars.set(key, String(value));
    }
  }
  return envVars;
}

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

export interface ResolveOptions {
  /** Names to leave written as {{name}} at any nesting level (secrets in snapshots and previews). */
  keep?: (name: string) => boolean;
  /** Replaces the default warning (browser console + app Console) for cycles and too-deep nesting. */
  onWarn?: (message: string) => void;
  /** The text is a URL: `:name` segments of its path are variables too. */
  url?: boolean;
}

export function resolveAllVariables(text: string, collectionId?: string, iterationData?: Record<string, any>, localVariables?: Map<string, string>, opts: ResolveOptions = {}): string {
  if (!text) return '';
  const envVars = buildVarMap(collectionId, iterationData, localVariables);
  // A variable's value may itself hold {{variables}} (nested, any scope) and dynamic {{$guid}} placeholders.
  const expand = (s: string) => expandVariables(s, (n) => envVars.get(n), { keep: opts.keep, onWarn: opts.onWarn ?? warnVariable });
  let result = expand(text);

  if (!opts.url) return result;

  // ReqSpace-style path variables like /:id, in the path only (not the host:port, query or fragment).
  const [, origin, path, rest] = /^((?:[a-z][a-z0-9+.-]*:\/\/)?[^/?#]*)([^?#]*)([\s\S]*)$/i.exec(result)!;
  return origin + path.replace(/(^|[^a-zA-Z0-9_]):([a-zA-Z0-9_]+)/g, (match, prefix, varName) =>
    envVars.has(varName) ? prefix + expand(envVars.get(varName)!) : match) + rest;
}
