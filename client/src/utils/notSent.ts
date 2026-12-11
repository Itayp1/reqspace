import { create } from 'zustand';
import { useToastStore } from '../store/toastStore';

/** When each response arrived (the response object itself is the key). */
export const responseAt = new WeakMap<object, number>();

/** A blocked Send keeps the last response but marks it, so it never looks like this send worked. */
export const useNotSent = create<{ stale: Record<string, object | undefined> }>(() => ({ stale: {} }));

/** Says why nothing was sent and marks the tab's last response (if any) as not being from this Send. */
export function notSent(tabId: string | undefined, message: string, lastResponse?: object | null) {
  useToastStore.getState().addToast('error', message, undefined, 'Not sent');
  if (tabId && lastResponse) useNotSent.setState((s) => ({ stale: { ...s.stale, [tabId]: lastResponse } }));
}
export const staleLabel = (response: object) => {
  const at = responseAt.get(response);
  return `Not sent · showing the last response${at ? ` from ${new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })}` : ''}`;
};
