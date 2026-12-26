import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { useNavigate } from 'react-router-dom';
import { Info, RefreshCw } from 'lucide-react';
import api from '../../api/axios';
import { useRequestStore } from '../../store/requestStore';
import { useCollectionStore, type Collection } from '../../store/collectionStore';
import { useToastStore } from '../../store/toastStore';
import { changeCounts, shareAccessToken, type ShareChange, type ShareOrigin } from '../../utils/shareDrafts';

/**
 * The bar on a copy of a shared link (public-link-clarity §3). A guest's Local-workspace copy follows the link
 * (option B: the app checks it when the copy is opened or the window gets focus, and Get updates applies it); a
 * signed-in fork is a snapshot (option A), remembered in this browser only, so only the user who forked it sees where
 * it came from.
 */
type CopyCollection = Collection & { shareOrigin?: ShareOrigin };
export interface ForkOrigin { shortId: string; sharedBy: string | null; at: string }

const forkKey = (collectionId: string) => `reqspace.forkOrigin.${collectionId}`;
export function rememberFork(collectionId: string, origin: ForkOrigin) {
  try { localStorage.setItem(forkKey(collectionId), JSON.stringify(origin)); } catch { /* private mode */ }
}
function readFork(collectionId: string): ForkOrigin | null {
  try { const v = JSON.parse(localStorage.getItem(forkKey(collectionId)) || 'null'); return v?.shortId ? v : null; } catch { return null; }
}

type CopyState =
  | { status: 'ok' | 'off' | 'code' }
  | { status: 'pending'; view: any; changes: ShareChange[]; kept: string[]; conflicts: string[]; snoozed: boolean };
export const useCopyStore = create<{ byId: Record<string, CopyState> }>(() => ({ byId: {} }));
const put = (id: string, s: CopyState) => useCopyStore.setState(st => ({ byId: { ...st.byId, [id]: s } }));

const lastCheck = new Map<string, number>();
// A link that answered 404 is gone for good: remember it, so a copy stops asking on every load (R5-SHARE-REVOKED-POLL).
const goneKey = (shortId: string) => `reqspace.shareGone.${shortId}`;
export const linkIsGone = (shortId: string) => { try { return localStorage.getItem(goneKey(shortId)) === '1'; } catch { return false; } };
const markGone = (shortId: string) => { try { localStorage.setItem(goneKey(shortId), '1'); } catch { /* private mode */ } };
// The access code's token from the share page: this tab's, else the one this browser remembers.
const shareToken = shareAccessToken;

/** Has the link changed since the copy last took it? fetch, not the api client: a failed check is not an app fault. */
export async function checkCopy(col: CopyCollection) {
  const o = col.shareOrigin;
  if (!o?.shortId || Date.now() - (lastCheck.get(col._id) ?? 0) < 5_000) return;
  if (linkIsGone(o.shortId)) return put(col._id, { status: 'off' });
  lastCheck.set(col._id, Date.now());
  const token = shareToken(o.shortId);
  const opts: RequestInit = { headers: token ? { 'x-share-token': token } : {}, cache: 'no-store', credentials: 'omit' };
  const gone = (status: number) => (status === 404 ? (markGone(o.shortId), put(col._id, { status: 'off' })) : status === 403 ? put(col._id, { status: 'code' }) : undefined);
  try {
    const r = await fetch(`/api/share/${encodeURIComponent(o.shortId)}/version`, opts);
    if (r.status === 404 || r.status === 403) return gone(r.status);
    if (!r.ok) return;
    const { v } = await r.json();
    if (v === o.v) return put(col._id, { status: 'ok' });
    const res = await fetch(`/api/share/${encodeURIComponent(o.shortId)}`, opts);
    if (res.status === 404 || res.status === 403) return gone(res.status);
    if (!res.ok) return;
    const view = await res.json();
    if (view?.requiresCode) return put(col._id, { status: 'code' });
    const { data } = await api.post(`/collections/${col._id}/share-update`, { view, dryRun: true });
    if (!data.changes.length) { await applyCopy(col, view, true); return; } // nothing the copy shows changed
    const prev = useCopyStore.getState().byId[col._id];
    const snoozed = prev?.status === 'pending' && prev.snoozed && prev.view?.version === view.version;
    put(col._id, { status: 'pending', view, changes: data.changes, kept: data.kept, conflicts: data.conflicts ?? [], snoozed });
  } catch { /* offline: the next check tries again */ }
}

/** Get updates: the copy takes the link's view; open tabs of requests it changed or removed follow (if clean). */
async function applyCopy(col: CopyCollection, view: any, quiet = false) {
  const { data } = await api.post(`/collections/${col._id}/share-update`, { view });
  const store = useCollectionStore.getState();
  store.applyCollectionUpserted(data.collection);
  put(col._id, { status: 'ok' });
  if (quiet) return;
  await store.loadWorkspace(col.workspaceId || 'local');
  const rows: any[] = (await api.get(`/collections/${col._id}/requests`)).data ?? [];
  const rs = useRequestStore.getState();
  for (const t of rs.tabs.filter(t => t.collectionId === col._id && t._id && t.tabId && !t.isDirty)) {
    const row = rows.find(r => r._id === t._id);
    if (!row) rs.closeTab(t.tabId!);
    else if (row.version !== t.version) rs.takeServerVersion(t.tabId!, row);
  }
  const clashes: string[] = data.conflicts ?? [];
  useToastStore.getState().addToast('success', clashes.length
    ? `${col.name} got the shared link's updates. ${clashes.join(', ')}: you and the sharer changed the same part, so the shared version was taken.`
    : `${col.name} now matches the shared link.`, undefined, 'Updated');
}

const ago = (iso?: string) => {
  const m = Math.round((Date.now() - new Date(iso ?? Date.now()).getTime()) / 60_000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} minute${m === 1 ? '' : 's'} ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} hour${h === 1 ? '' : 's'} ago`;
  return 'on ' + new Date(iso!).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
};
const BAR = 'flex flex-wrap items-center gap-2 px-3 py-2 text-sm border-b border-border';
const BTN = 'px-3 py-1 pointer-coarse:min-h-11 border border-border rounded bg-background text-text hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus';

/** The tree's mark on a copy that follows a shared link; a dot while updates wait, and a click brings the bar back. */
export function CopyFollowIcon({ collection }: { collection: CopyCollection }) {
  const state = useCopyStore(s => s.byId[collection._id]);
  useEffect(() => { void checkCopy(collection); }, [collection._id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!collection.shareOrigin) return null;
  const waiting = state?.status === 'pending' && state.snoozed;
  const label = `Synced copy of ${collection.shareOrigin.sharedBy ? `${collection.shareOrigin.sharedBy}’s` : 'a shared'} link`;
  const show = (e: React.SyntheticEvent) => { e.stopPropagation(); if (state?.status === 'pending') put(collection._id, { ...state, snoozed: false }); };
  return (
    <span
      data-testid="copy-follow-icon"
      title={waiting ? `${label}. Updates waiting. Click to see them.` : label}
      aria-label={label}
      {...(waiting ? { role: 'button', tabIndex: 0, onClick: show, onKeyDown: (e: React.KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') show(e); } } : {})}
      className="relative shrink-0 mx-1 inline-flex text-text-muted"
    >
      <RefreshCw size={12} aria-hidden="true" />
      {state?.status === 'pending' && <i data-testid="copy-follow-dot" className="absolute -top-0.5 -right-0.5 w-1.5 h-1.5 rounded-full bg-primary-strong" />}
    </span>
  );
}

/** Above the work area while a request of a copied collection is the active tab. */
export function ShareCopyBar() {
  const navigate = useNavigate();
  const collectionId = useRequestStore(s => s.activeRequest?.collectionId);
  const col = useCollectionStore(s => (collectionId ? s.collections.find(c => c._id === collectionId) : undefined)) as CopyCollection | undefined;
  const state = useCopyStore(s => (collectionId ? s.byId[collectionId] : undefined));
  const origin = col?.shareOrigin;
  const [getting, setGetting] = useState(false);
  useEffect(() => {
    if (!col?.shareOrigin) return;
    void checkCopy(col);
    const onFocus = () => { void checkCopy(col); };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [col?._id, origin?.v]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!col) return null;

  if (!origin) {
    const fork = readFork(col._id);
    if (!fork) return null;
    const on = new Date(fork.at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    return (
      <div data-testid="copy-info" className={BAR + ' bg-surface text-text-muted'}>
        <Info size={14} className="shrink-0" aria-hidden="true" />
        <span className="flex-1 min-w-48">Copy of {fork.sharedBy ? `${fork.sharedBy}’s` : 'a shared'} link, saved on {on}. It doesn’t get later updates.</span>
        <button type="button" data-testid="copy-open-link" onClick={() => navigate(`/share/${fork.shortId}`)} className="hit underline text-text hover:text-primary-strong">Open the link</button>
      </div>
    );
  }

  const whose = origin.sharedBy ? `${origin.sharedBy}’s` : 'a shared';
  if (state?.status === 'off') {
    return (
      <div data-testid="copy-link-off" role="status" className={BAR + ' bg-warning-subtle text-warning'}>
        <Info size={14} className="shrink-0" aria-hidden="true" />
        <span>{origin.sharedBy ? `${origin.sharedBy} turned off the shared link.` : 'The shared link was turned off.'} This copy stays as it is and won’t get updates.</span>
      </div>
    );
  }
  if (state?.status === 'code') {
    return (
      <div data-testid="copy-link-code" className={BAR + ' bg-surface text-text-muted'}>
        <Info size={14} className="shrink-0" aria-hidden="true" />
        <span className="flex-1 min-w-48">The shared link asks for its access code. Open the link, enter the code, then come back here to get its updates.</span>
        <button type="button" data-testid="copy-open-link" onClick={() => navigate(`/share/${origin.shortId}`)} className="hit underline text-text hover:text-primary-strong">Open the link</button>
      </div>
    );
  }
  if (state?.status === 'pending' && !state.snoozed) {
    return (
      <div data-testid="copy-update-bar" role="status" className={BAR + ' bg-info-subtle text-text'}>
        <RefreshCw size={14} className="shrink-0 text-info" aria-hidden="true" />
        <span className="flex-1 min-w-48" dir="auto">
          {origin.sharedBy ? `${origin.sharedBy} updated the shared ${col.name}` : `The shared ${col.name} was updated`}: {changeCounts(state.changes)}
          {state.kept.length > 0 && ` You changed ${state.kept.join(', ')} too: Get updates keeps your changes and adds the sharer's.`}
          {state.conflicts.length > 0 && ` You and the sharer both changed the same part of ${state.conflicts.join(', ')}: Get updates takes the shared version there.`}
        </span>
        <div className="ml-auto flex gap-2">
          <button type="button" data-testid="copy-get-updates" disabled={getting} aria-busy={getting} onClick={() => { setGetting(true); void applyCopy(col, state.view).catch(() => useToastStore.getState().addToast('error', 'The updates could not be saved in this browser.')).finally(() => setGetting(false)); }} className={BTN + ' bg-primary-strong text-white border-transparent hover:bg-primary-strong-hover disabled:opacity-60'}>{getting ? 'Getting updates…' : 'Get updates'}</button>
          <button type="button" data-testid="copy-later" onClick={() => put(col._id, { ...state, snoozed: true })} className={BTN}>Later</button>
        </div>
      </div>
    );
  }
  return (
    <div data-testid="copy-info" className={BAR + ' bg-surface text-text-muted'}>
      <Info size={14} className="shrink-0" aria-hidden="true" />
      <span>Synced copy of {whose} link. Updated {ago(origin.updatedAt ?? origin.savedAt)}.</span>
    </div>
  );
}
