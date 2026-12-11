/**
 * What `{{var}}` means: the stored scopes, their precedence and the substitution. No stores or DOM, so the app
 * (variables.ts) and the command-line runner resolve with the same code.
 */
import { expandVariables, SCOPE_ORDER, type VarScope } from './dynamicVars';

/** The variable lists of the four stored scopes, as the app and the server keep them. */
export type ScopeLists = Partial<Record<VarScope, any[]>>;

const runCollection = new WeakMap<Map<string, string>, Map<string, string>>();

/** What pm.collectionVariables.set wrote in the run that owns these locals: it has the collection's rank and is never saved. */
export function collectionWrites(localVariables: Map<string, string>): Map<string, string> {
  let writes = runCollection.get(localVariables);
  if (!writes) runCollection.set(localVariables, writes = new Map());
  return writes;
}

/** The stored scopes as `{{var}}` and the scripts see them: enabled variables only, with the same value fallbacks. */
export function scopeValues(lists: ScopeLists, localVariables?: Map<string, string>): Record<VarScope, Record<string, string>> {
  const pick = (vars: any[] | undefined, value: (v: any) => string): Record<string, string> =>
    Object.fromEntries((vars || []).filter(v => v.enabled && v.key).map(v => [v.key, value(v)]));
  const current = (v: any) => v.currentValue || v.initialValue || '';

  return {
    global: pick(lists.global, current),
    environment: pick(lists.environment, current),
    collection: { ...pick(lists.collection, v => v.value || ''), ...Object.fromEntries((localVariables && runCollection.get(localVariables)) || []) },
    profile: pick(lists.profile, v => String(v.value !== undefined ? v.value : (v.currentValue || ''))),
  };
}

/** Every variable's winning value: the stored scopes by SCOPE_ORDER, then iteration data, then runtime locals. */
export function varMap(scopes: Record<VarScope, Record<string, string>>, iterationData?: Record<string, any>, localVariables?: Map<string, string>): Map<string, string> {
  const vars = new Map<string, string>([...SCOPE_ORDER].reverse().flatMap((s) => Object.entries(scopes[s])));

  // Iteration data overrides every stored scope
  if (iterationData) {
    for (const [key, value] of Object.entries(iterationData)) {
      vars.set(key, String(value));
    }
  }

  // Runtime local variables override everything
  if (localVariables) {
    for (const [key, value] of localVariables.entries()) {
      vars.set(key, String(value));
    }
  }
  return vars;
}

export interface ResolveOptions {
  /** Names to leave written as {{name}} at any nesting level (secrets in snapshots and previews). */
  keep?: (name: string) => boolean;
  /** Replaces the default warning (browser console + app Console) for cycles and too-deep nesting. */
  onWarn?: (message: string) => void;
  /** The text is a URL: `:name` segments of its path are variables too. */
  url?: boolean;
}

export function resolveText(text: string, vars: Map<string, string>, opts: ResolveOptions = {}): string {
  if (!text) return '';
  // A variable's value may itself hold {{variables}} (nested, any scope) and dynamic {{$guid}} placeholders.
  const expand = (s: string) => expandVariables(s, (n) => vars.get(n), { keep: opts.keep, onWarn: opts.onWarn });
  const result = expand(text);

  if (!opts.url) return result;

  // ReqSpace-style path variables like /:id, in the path only (not the host:port, query or fragment).
  const [, origin, path, rest] = /^((?:[a-z][a-z0-9+.-]*:\/\/)?[^/?#]*)([^?#]*)([\s\S]*)$/i.exec(result)!;
  return origin + path.replace(/(^|[^a-zA-Z0-9_]):([a-zA-Z0-9_]+)/g, (match, prefix, varName) =>
    vars.has(varName) ? prefix + expand(vars.get(varName)!) : match) + rest;
}
