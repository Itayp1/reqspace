import { useAuthStore } from '../store/authStore';
import { LOCAL_WORKSPACE } from '../localBackend/handlers';

/** localStorage key: 'guest' while working without an account, 'account' once the user signed in. */
export const MODE_KEY = 'reqspace-mode';
export const GUEST_USER = { id: 'guest', name: 'Guest', email: '', isSuperAdmin: false, isGuest: true } as const;

export const isGuestUser = (): boolean => !!useAuthStore.getState().user?.isGuest;
export const useIsGuest = (): boolean => useAuthStore((s) => !!s.user?.isGuest);

/** The desktop app has its own start screen; guest mode never runs there. */
export const guestModeAllowed = (): boolean => typeof window !== 'undefined' && !(window as any).electron;

export function setMode(mode: 'guest' | 'account') {
  try { localStorage.setItem(MODE_KEY, mode); } catch { /* storage locked down: the mode is only a marker */ }
}

/** Straight into the app as a guest: the synthetic user and the one "Local workspace". */
export function enterGuestMode() {
  const s = useAuthStore.getState();
  s.setUser({ ...GUEST_USER });
  s.setWorkspaces([LOCAL_WORKSPACE]);
  s.setActiveWorkspace(LOCAL_WORKSPACE);
  setMode('guest');
  // The guest's saved settings (favorites, pins, ...) live in the local DB, like an account's live on the server.
  void import('../api/axios').then(({ default: api }) => api.get('/auth/settings'))
    .then(async (res) => { const { useSettingsStore } = await import('../store/settingsStore'); useSettingsStore.getState().setSettings(res.data); })
    .catch(() => { /* nothing saved yet */ });
}
