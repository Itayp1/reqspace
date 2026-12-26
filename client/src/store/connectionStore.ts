import { create } from 'zustand';

/** What the status bar says about saving: the browser's network and the live link to the server. */
export const useConnectionStore = create<{ offline: boolean; socketDown: boolean }>(() => ({
  offline: typeof navigator !== 'undefined' && navigator.onLine === false,
  socketDown: false,
}));

if (typeof window !== 'undefined') {
  window.addEventListener('offline', () => useConnectionStore.setState({ offline: true }));
  window.addEventListener('online', () => useConnectionStore.setState({ offline: false }));
}

export function connectionLabel({ guest, offline, socketDown }: { guest: boolean; offline: boolean; socketDown: boolean }): string {
  if (guest) return 'Saved in this browser'; // nothing goes to a server, so the network does not matter
  if (offline) return 'Offline: changes are not saved';
  return socketDown ? 'Reconnecting…' : 'Online';
}
