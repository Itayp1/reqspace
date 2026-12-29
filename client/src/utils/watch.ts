import { resolveWithSource, scopeLists, sessionCollectionKeys, type VarScope } from './variables';
import { isScriptValue } from './scriptVarWrites';
import type { EnvironmentVariable } from '../store/environmentStore';

/** One watched variable: a name and where it comes from. An environment one follows the environment picker. */
export interface WatchItem { scope: VarScope; key: string; collectionId?: string }

export const SCOPE_LABEL: Record<VarScope, string> = { profile: 'Personal', environment: 'Environment', collection: 'Collection', global: 'Global' };
export const watchId = (it: WatchItem) => [it.scope, it.collectionId, it.key].filter(Boolean).join('-');

export interface Watched {
  state: 'on' | 'off' | 'missing';
  value: string;
  secret: boolean;
  file?: EnvironmentVariable['file'];
  /** Set by a script for this session only, not saved. */
  script: boolean;
  /** The Current value is empty, so the Initial value is the one in use. */
  usingInitial: boolean;
  /** The source that wins over this one for the open request. */
  overriddenBy?: VarScope;
}

/** What a watched variable holds right now. `frontCollectionId` is the open request's collection. */
export function readWatched(it: WatchItem, frontCollectionId?: string): Watched {
  const rows: any[] = (scopeLists(it.collectionId)[it.scope] || []).filter((v: any) => v.key === it.key);
  const v = rows.filter((r) => r.enabled).pop() ?? rows[rows.length - 1];
  if (!v) return { state: 'missing', value: '', secret: false, script: false, usingInitial: false };
  const stored = it.scope === 'profile' || it.scope === 'collection';
  const winner = !v.enabled || (it.scope === 'collection' && it.collectionId !== frontCollectionId) ? undefined : resolveWithSource(it.key, frontCollectionId)[0]?.scope;
  return {
    state: v.enabled ? 'on' : 'off',
    value: String(stored ? v.value ?? v.currentValue ?? '' : v.currentValue || v.initialValue || ''),
    secret: v.type === 'secret' || !!v.isSecret,
    file: v.type === 'file' ? v.file : undefined,
    script: it.scope === 'collection' ? sessionCollectionKeys(it.collectionId).has(it.key) : isScriptValue(v),
    usingInitial: !stored && v.type !== 'file' && !v.currentValue && !!v.initialValue,
    overriddenBy: winner && winner !== it.scope ? winner : undefined,
  };
}
