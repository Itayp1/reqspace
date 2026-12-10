import { useEffect } from 'react';
import { create } from 'zustand';
import { useRequestStore } from '../store/requestStore';

/** The tab whose own editor should save it and then close it ("Save and close" in the tab bar). */
export const useSaveCloseStore = create<{ tabId: string | null }>(() => ({ tabId: null }));

/** Closes a tab once its save went through; edits made while it was saving keep it open. */
export function closeIfSaved(tabId: string) {
  const { tabs, closeTab } = useRequestStore.getState();
  const tab = tabs.find((t) => t.tabId === tabId);
  if (tab && !tab.isDirty) closeTab(tabId);
}

/** Used by an editor of the shown tab. `save` resolves true only when the server has the changes. */
export function useSaveAndClose(tabId: string | undefined, save: () => Promise<boolean>) {
  const pending = useSaveCloseStore((s) => s.tabId);
  useEffect(() => {
    // Read the store, not `pending`: a re-run of this effect must not save twice.
    if (!tabId || useSaveCloseStore.getState().tabId !== tabId) return;
    useSaveCloseStore.setState({ tabId: null });
    void save().then((ok) => { if (ok) closeIfSaved(tabId); });
  }, [pending, tabId]);
}
