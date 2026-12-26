import { create } from 'zustand';
import api from '../api/axios';
import { dexieStore } from '../localBackend/db';
import { buildImportPayload, countLocal, deleteLocalData, type LocalCounts } from '../localBackend/backup';
import { forgetDismissals } from '../localBackend/storage';
import { guestModeAllowed, isGuestUser } from './guestMode';
import { db } from '../db';
import { useCookieStore } from '../store/cookieStore';
import { forgetShareAccess } from './shareDrafts';
import { notifyHistoryUpdated } from './historySync';
import { useAuthStore } from '../store/authStore';
import { useCollectionStore } from '../store/collectionStore';
import { useEnvironmentStore } from '../store/environmentStore';
import { useSnapshotStore } from '../store/snapshotStore';
import { useSettingsStore } from '../store/settingsStore';
import { useToastStore } from '../store/toastStore';

/**
 * Moving what a guest made in this browser into an account (spec 4.3). The page reloads right after every sign-in,
 * so the pages leave a marker in sessionStorage and the app reads it once it has loaded the session (LocalMoveHost).
 */
const MARK = 'reqspace-signed-in';
const KEPT_DISMISSED = 'reqspace-kept-dismissed';
const MIGRATION = 'reqspace-migration';
export const FLASH = 'reqspace-local-flash';

export type MoveOrigin = 'signup' | 'signin' | 'later';
export type MoveStep = 'choice' | 'progress' | 'failed' | 'done' | 'delete';

interface MoveState {
  step: MoveStep | null;
  origin: MoveOrigin;
  wsId: string;
  /** What the browser holds now (null until read). */
  counts: LocalCounts | null;
  /** At least one saved request: the rule for the dialog and the reminder. */
  hasWork: boolean;
  /** Anything at all (environments, history...): Settings > Local data stays for a signed-in user. */
  hasData: boolean;
  note: string;
  detail: string;
  skipped: string[];
  keptDismissed: boolean;
}

export const useLocalMove = create<MoveState>(() => ({
  step: null, origin: 'signin', wsId: '', counts: null, hasWork: false, hasData: false, note: '', detail: '', skipped: [], keptDismissed: false,
}));
const set = useLocalMove.setState;

// The migration id outlives the tab: if the move reached the server but the answer was lost and the tab closed,
// the next try must send the same id, or the account would get the work twice.
const durable = {
  get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* falls back to a new id */ } },
  del: (k: string) => { try { localStorage.removeItem(k); } catch { /* nothing to remove */ } },
};
const session = {
  get: (k: string) => { try { return sessionStorage.getItem(k); } catch { return null; } },
  set: (k: string, v: string) => { try { sessionStorage.setItem(k, v); } catch { /* a courtesy only */ } },
  del: (k: string) => { try { sessionStorage.removeItem(k); } catch { /* a courtesy only */ } },
};

/** Called by the sign-in and sign-up pages just before the page reloads. */
export function markSignedIn(kind: 'signup' | 'signin') { session.set(MARK, kind); session.del(KEPT_DISMISSED); }

export async function refreshLocalState() {
  try {
    const counts = await countLocal(dexieStore);
    set({ counts, hasWork: counts.requests > 0, hasData: counts.collections + counts.requests + counts.environments + counts.history > 0, keptDismissed: !!session.get(KEPT_DISMISSED) });
  } catch { /* the browser refuses local storage: nothing to move */ }
}

/** Once, after the session loaded: the dialog for work made before this sign-in or sign-up. */
export async function offerMoveAfterSignIn() {
  await refreshLocalState();
  const kind = session.get(MARK) as 'signup' | 'signin' | null;
  if (!kind) return;
  session.del(MARK);
  if (useLocalMove.getState().hasWork) openMove(kind);
}

export function openMove(origin: MoveOrigin) {
  const list = useAuthStore.getState().workspaces;
  const personal = list.find((w) => w.isPersonal) ?? list[0];
  set({ step: 'choice', origin, wsId: personal?._id ?? '', detail: '', skipped: [] });
}
export const closeMove = () => set({ step: null });
export function keepLocal() {
  set({ step: null });
  useToastStore.getState().addToast('info', 'You can move it later from Settings > Local data.', undefined, 'Kept in this browser');
}
export function dismissKeptBar() { session.set(KEPT_DISMISSED, '1'); set({ keptDismissed: true }); }

/** A retry reuses the id (the server then answers the first result); another workspace is another move. */
function migrationId(wsId: string): string {
  try { const m = JSON.parse(durable.get(MIGRATION) ?? ''); if (m.ws === wsId) return m.id; } catch { /* none yet */ }
  const id = crypto.randomUUID();
  durable.set(MIGRATION, JSON.stringify({ ws: wsId, id }));
  return id;
}

const fmtSize = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/** What the account shows after the move: the target workspace is opened and read again. */
async function showWorkspace(wsId: string) {
  const auth = useAuthStore.getState();
  const ws = auth.workspaces.find((w) => w._id === wsId);
  if (ws && auth.activeWorkspace?._id !== wsId) auth.setActiveWorkspace(ws);
  else {
    void useCollectionStore.getState().loadWorkspace(wsId);
    void useEnvironmentStore.getState().fetchEnvironments(wsId);
    void useSnapshotStore.getState().load(wsId);
  }
  void useEnvironmentStore.getState().fetchUserProfileVariables();
  void api.get('/auth/settings').then((res) => useSettingsStore.getState().setSettings(res.data)).catch(() => {});
  notifyHistoryUpdated();
}

/** Sends the local work to a workspace. The local copy is deleted only after the server answered 2xx. */
export async function moveLocalWork(wsId: string) {
  set({ step: 'progress', wsId, note: 'Getting ready…', detail: '' });
  try {
    const payload = JSON.stringify(await buildImportPayload(dexieStore, migrationId(wsId)));
    set({ note: `Sending ${fmtSize(payload.length)}…` });
    const res = await api.post(`/workspaces/${wsId}/import-local`, payload, { headers: { 'Content-Type': 'application/json' } });
    set({ note: 'Checking that everything arrived…' });
    await deleteLocalData(dexieStore);
    forgetDismissals();
    durable.del(MIGRATION);
    await refreshLocalState();
    await showWorkspace(wsId);
    set({ step: 'done', skipped: res.data?.skippedGlobalKeys ?? [] });
  } catch (err: any) {
    // Nothing was deleted: the work is still here, and "Try again" sends the same migration id.
    set({ step: 'failed', detail: err?.response ? (err.response.data?.message ?? `The server answered ${err.response.status}.`) : 'The connection dropped before the move finished.' });
  }
}

export async function deleteLocalWork() {
  await deleteLocalData(dexieStore);
  forgetDismissals();
  durable.del(MIGRATION);
  await refreshLocalState();
  set({ step: null });
  useToastStore.getState().addToast('success', 'This browser no longer has any reqSpace work.', undefined, 'Local data deleted');
}

/** Sign-out leaves no secrets on a shared computer. Drafts and open tabs stay under the user's own key; a guest's work is all theirs. */
export async function forgetSecretsOnSignOut() {
  if (isGuestUser()) return;
  useCookieStore.getState().deleteAllCookies();
  forgetShareAccess();
  await db.environments.clear().catch(() => {});
}

/**
 * Where a sign-out goes: back to the local workspace when the server has guest mode on (the page then opens as a guest),
 * else the sign-in page as before. The toast on arrival is left in sessionStorage (shown by showLocalFlash).
 */
export async function signOutDestination(): Promise<string> {
  await forgetSecretsOnSignOut();
  try {
    const { data } = await api.get('/auth/config');
    if (data?.guestMode && data?.mode === 'login' && guestModeAllowed()) { session.set(FLASH, 'signed-out'); return '/'; }
  } catch { /* the sign-in page answers for itself */ }
  return '/login';
}
