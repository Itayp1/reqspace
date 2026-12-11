import { useCollectionStore } from '../store/collectionStore';
import { useRequestStore } from '../store/requestStore';
import { usedVariableNames, renameVariable } from './missingVariables';

export interface UsingRequest { id: string; name: string }

// The scan of the loaded (saved) requests, redone only when the tree changes.
let memo: { src: unknown; map: Map<string, UsingRequest[]> } | null = null;
function savedUses(): Map<string, UsingRequest[]> {
  const src = useCollectionStore.getState().requestsByFolder;
  if (memo?.src === src) return memo.map;
  const map = new Map<string, UsingRequest[]>();
  for (const list of Object.values(src)) {
    if (!Array.isArray(list)) continue;
    for (const r of list as any[]) for (const n of usedVariableNames(r)) (map.get(n) ?? map.set(n, []).get(n)!).push({ id: r._id, name: r.name });
  }
  memo = { src, map };
  return map;
}

/** The requests that use the variable `name`: the loaded ones as saved, and the open tabs as they are now. */
export function usedBy(name: string): UsingRequest[] {
  const tabs = useRequestStore.getState().tabs;
  const open = new Set(tabs.map((t) => t._id).filter(Boolean));
  return [
    ...(savedUses().get(name) ?? []).filter((r) => !open.has(r.id)),
    ...tabs.filter((t) => usedVariableNames(t as any).has(name)).map((t) => ({ id: t._id || t.tabId || '', name: t.name || 'Untitled request' })),
  ];
}

/** Renames the variable in every open request tab of this window (text and file rows). The tabs become unsaved. */
export function renameInOpenTabs(from: string, to: string): number {
  const st = useRequestStore.getState();
  let n = 0;
  for (const t of st.tabs) {
    const change = renameVariable(t as any, from, to);
    if (!change || !t.tabId) continue;
    if (t.tabId === st.activeTabId) st.updateActiveRequest(change as any); else st.updateTab(t.tabId, { ...(change as any), isDirty: true });
    n++;
  }
  return n;
}
