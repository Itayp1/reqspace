import api from '../api/axios';
import { useAuthStore } from '../store/authStore';
import { useToastStore } from '../store/toastStore';
import { getClientSession } from './clientSession';
import { isGuestUser } from './guestMode';

/**
 * History entries deleted on screen, waiting for the "Deleted · Undo" toast to go before the server is told. They must
 * not survive the page: closing the tab, signing out, or changing workspace or user sends them at once.
 */
export const pendingDeletes = new Set<string>();
/** Already sent by a flush: they stay hidden until the list is fetched without them. */
export const sentDeletes = new Set<string>();

export function flushHistoryDeletes() {
  if (!pendingDeletes.size) return;
  for (const id of pendingDeletes) {
    sentDeletes.add(id);
    // A guest's history lives in this browser. Otherwise keepalive, so the request outlives the page.
    if (isGuestUser()) void api.delete(`/history/${id}`).catch(() => {});
    else void fetch(`/api/history/${encodeURIComponent(id)}`, { method: 'DELETE', credentials: 'include', keepalive: true, headers: { 'X-Client-Session': getClientSession() } }).catch(() => {});
  }
  pendingDeletes.clear();
  // Undo would be a lie from here on.
  const { toasts, removeToast } = useToastStore.getState();
  toasts.filter((t) => t.action?.testId === 'history-undo').forEach((t) => removeToast(t.id));
}

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', flushHistoryDeletes);
  window.addEventListener('reqspace:signing-out', flushHistoryDeletes);
}
useAuthStore.subscribe((now, before) => {
  if (now.activeWorkspace?._id !== before.activeWorkspace?._id || now.user?.id !== before.user?.id) flushHistoryDeletes();
});
