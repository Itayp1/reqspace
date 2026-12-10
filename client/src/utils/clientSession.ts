// CONFLICT-SESSION (docs/plans/conflict-session-spec.md): one id per browser profile or Electron app, shared by its
// tabs and windows and kept across reloads. Every write sends it as X-Client-Session; the server stores it with the
// authenticated user on each version, so a save never conflicts with a version this same session wrote.
const KEY = 'reqspace-client-session';
let memoryId: string | null = null;

const newId = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(18)); // 24 base64url characters
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

export function getClientSession(): string {
  try {
    let id = localStorage.getItem(KEY);
    if (!id || !/^[A-Za-z0-9_-]{22,64}$/.test(id)) { id = newId(); localStorage.setItem(KEY, id); }
    return id;
  } catch {
    // Storage locked down (private mode): one id for this page load.
    return (memoryId ??= newId());
  }
}

/** A version written by this user from this client session: never a conflict for it. */
export function isOwnVersion(v: { updatedBy?: string | null; updatedBySession?: string | null } | null | undefined, userId?: string | null): boolean {
  return !!v && !!userId && v.updatedBy === userId && !!v.updatedBySession && v.updatedBySession === getClientSession();
}
