import { useEffect, useState } from 'react';
import { useAuthStore } from '../store/authStore';
import { enabledOAuthProviders } from '../components/common/OAuthButtons';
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

/** Can a guest make an account here? Only by an emailed link or by a sign-in provider (R5-SHARE-SAVE-ACCOUNT). */
export const registrationOpen = (config: any): boolean => !!config?.emailRegistration || enabledOAuthProviders(config).length > 0;

/** The public sign-in settings, asked once per page load; null while the server cannot be asked. */
let configAnswer: Promise<any> | null = null;
const publicConfig = () => (configAnswer ??= fetch('/api/auth/config', { credentials: 'omit' }).then(r => (r.ok ? r.json() : null)).catch(() => null));

export const NEED_INVITE = 'Need an account? Open your invite link, or ask a workspace owner for one.';
/** What to tell someone who cannot make an account on their own. */
export function useNeedInvite(): string {
  const [off, setOff] = useState(false);
  useEffect(() => {
    let live = true;
    void publicConfig().then(c => { if (live) setOff(c?.inviteSignUp === false); });
    return () => { live = false; };
  }, []);
  return off ? 'Need an account? Ask your server administrator.' : NEED_INVITE;
}

/** True until the server says registration is off, so "Save to account" is not a dead end. Asked once per page load. */
export function useRegistrationOpen(): boolean {
  const [open, setOpen] = useState(true);
  useEffect(() => {
    let live = true;
    void publicConfig().then(c => { if (live) setOpen(c ? registrationOpen(c) : true); });
    return () => { live = false; };
  }, []);
  return open;
}
