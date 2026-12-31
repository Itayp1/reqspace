import { useAuthStore } from '../store/authStore';
import { clearSessionFlag } from './sessionFlag';

export interface SessionLocation {
  pathname: string;
  assign: (url: string) => void;
}

/**
 * Production reads `window.location`. Tests replace `get` because jsdom's
 * `Location.assign` is non-configurable and does not navigate.
 */
export const sessionLocation = {
  get(): SessionLocation {
    return window.location;
  },
};

export function isAuthPath(pathname: string): boolean {
  return pathname.startsWith('/login')
    || pathname.startsWith('/register')
    || pathname.startsWith('/auth/')
    // Share links are public: their anonymous /auth/me 401 must not bounce recipients to login.
    || pathname.startsWith('/share/')
    // So are invite links: a session that ran out shows the signed-out invite page.
    || pathname.startsWith('/invite/');
}

/**
 * Drop the signed-in user and leave for /login.
 * The path is captured before the store update so a render caused by clearing
 * the user cannot make an in-app 401 look like it already happened on /login.
 * Login, register, and OAuth callback pages are left in place so a 401 there
 * does not reload them in a loop.
 */
export function handleUnauthorizedSession(): void {
  // A guest has no session to lose (a wrong password on the sign-in page also answers 401).
  if (useAuthStore.getState().user?.isGuest) return;
  const loc = sessionLocation.get(); // keep `loc` whole: a detached `assign` throws "Illegal invocation"
  clearSessionFlag();
  try {
    useAuthStore.getState().setUser(null);
  } finally {
    if (!isAuthPath(loc.pathname)) loc.assign('/login');
  }
}

export function installUnauthorizedSessionListener(): void {
  if (typeof window === 'undefined') return;
  window.addEventListener('unauthorized', handleUnauthorizedSession);
}
