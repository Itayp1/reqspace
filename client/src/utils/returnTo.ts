// Where to send the user after signing in: only invite links need it (they open while signed out).
const KEY = 'returnTo';
export const rememberReturnTo = (path: string) => { if (/^\/invite\/[\w-]+$/.test(path)) sessionStorage.setItem(KEY, path); };
/** An invite link is waiting for this sign-in. */
export const invitePending = () => !!sessionStorage.getItem(KEY);
export const pendingInvitePath = () => sessionStorage.getItem(KEY);
export function takeReturnTo(): string {
  const path = sessionStorage.getItem(KEY) || '/';
  sessionStorage.removeItem(KEY);
  return path;
}

// Sign-up through an invite link reloads the app: the workspace to open and the notice to show come with it.
export interface Joined { workspaceId: string; title: string; text: string }
const JOINED = 'reqspace-joined';
export const rememberJoined = (j: Joined) => sessionStorage.setItem(JOINED, JSON.stringify(j));
export function takeJoined(): Joined | null {
  const raw = sessionStorage.getItem(JOINED);
  sessionStorage.removeItem(JOINED);
  return raw ? JSON.parse(raw) : null;
}
