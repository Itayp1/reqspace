import { copyText } from '../../utils/clipboard';
import { useEffect, useState } from 'react';
import { Copy, Lock } from 'lucide-react';
import api from '../../api/axios';
import { apiErrorMessage } from '../../utils/apiError';
import { useToastStore } from '../../store/toastStore';
import { ConfirmModal } from '../common/ConfirmModal';

export interface ShareLinkInfo {
  shortId: string;
  url: string;
  expiresAt: string | null;
  createdAt?: string | null;
  label: string | null;
  envMode: string;
  environmentName?: string | null;
  variableKeys: string[];
  variablesSet: number;
  variablesAsked: number;
  accessCount: number;
  lastAccessedAt: string | null;
  hasCode: boolean;
  locked: boolean;
  /** Wrong access codes tried on this link, by all visitors (each visitor waits after 3; the link never locks). */
  failedAttempts?: number;
  inactive?: boolean;
  canRevoke: boolean;
  mine?: boolean;
  createdByName?: string | null;
  collectionName?: string | null;
  workspaceName?: string | null;
}

const btn = 'whitespace-nowrap text-sm text-text-muted hover:text-text px-2 py-1 pointer-coarse:min-h-11 pointer-coarse:px-3 rounded focus-visible:ring-2 focus-visible:ring-focus';

/** Revoke (confirmed), Copy, and for a locked link Unlock / New code. A 404 on revoke means it is already gone, so it counts as done. */
function LinkActions({ l, prefix, onChanged, collectionName }: { l: ShareLinkInfo; prefix: string; onChanged: () => void; collectionName?: string }) {
  const toast = useToastStore.getState().addToast;
  const [confirming, setConfirming] = useState(false);
  const [newCode, setNewCode] = useState<string | null>(null);
  const [unlocked, setUnlocked] = useState(false);
  const name = l.label || l.url;

  const copy = async () => {
    try { await navigator.clipboard.writeText(window.location.origin + l.url); toast('success', 'Link copied'); }
    catch { toast('error', 'Could not copy. Select the link and copy it manually.'); }
  };
  const reset = async (action: 'unlock' | 'new-code') => {
    try {
      const { data } = await api.post(`/share/${l.shortId}/reset`, { action });
      if (action === 'new-code') { setNewCode(data.accessCode); setUnlocked(false); }
      else { setUnlocked(true); setNewCode(null); toast('success', 'Link unlocked'); }
      onChanged();
    } catch (err: any) { toast('error', apiErrorMessage(err, 'Could not update the link')); }
  };
  const revoke = async () => {
    setConfirming(false);
    try { await api.delete('/share/' + l.shortId); }
    catch (err: any) { if (err?.response?.status !== 404) { toast('error', apiErrorMessage(err, 'Failed to revoke link')); return; } }
    toast('success', 'Link revoked');
    onChanged();
  };

  return (
    <div className="flex flex-wrap items-center gap-x-1 gap-y-0.5">
      <button type="button" data-testid={`${prefix}-copy`} aria-label={`Copy link ${name}`} onClick={copy} className={btn}><Copy size={14} aria-hidden="true" className="inline mr-1" />Copy</button>
      {l.locked && l.canRevoke && <>
        <button type="button" data-testid={`${prefix}-unlock`} aria-label={`Unlock link ${name}`} onClick={() => reset('unlock')} className={btn}>Unlock</button>
        <button type="button" data-testid={`${prefix}-new-code`} aria-label={`New code for link ${name}`} onClick={() => reset('new-code')} className={btn}>New code</button>
      </>}
      {!l.locked && l.hasCode && l.canRevoke && <button type="button" data-testid={`${prefix}-new-code`} aria-label={`New code for link ${name}`} onClick={() => reset('new-code')} className={btn}>New code</button>}
      {l.canRevoke && <button type="button" data-testid={`${prefix}-revoke`} aria-label={`Revoke link ${name}`} onClick={() => setConfirming(true)} className={btn + ' hover:text-delete'}>Revoke</button>}
      {newCode && <span role="status" data-testid={`${prefix}-new-code-value`} className="basis-full w-0 min-w-full whitespace-normal text-xs">New code: <span className="font-mono font-semibold">{newCode}</span> (shown once). The old code no longer works. <button type="button" data-testid={`${prefix}-copy-code`} onClick={async () => { if (await copyText(newCode)) toast('success', 'Code copied'); }} className="underline rounded pointer-coarse:min-h-11 focus-visible:ring-2 focus-visible:ring-focus">Copy code</button></span>}
      {unlocked && <span role="status" data-testid={`${prefix}-unlocked-note`} className="basis-full w-0 min-w-full whitespace-normal text-xs">Unlocked. The current code works again; 3 tries.</span>}
      {confirming && (
        <ConfirmModal title={`Revoke “${l.label || l.collectionName || collectionName || 'this link'}”?`} message={<>{l.label ? <>The link “<bdi className="font-semibold text-text">{l.label}</bdi>” for </> : 'The link for '}“<bdi className="font-semibold text-text">{l.collectionName || collectionName || 'this collection'}</bdi>” (expires {when(l.expiresAt)}, ending …{l.shortId.slice(-6)}) stops working at once for everyone who has it. Values stored with it are deleted. Copies people already saved are not affected. This can't be undone.</>} confirmLabel="Revoke link" onConfirm={revoke} onCancel={() => setConfirming(false)} />
      )}
    </div>
  );
}

function Status({ l }: { l: ShareLinkInfo }) {
  const days = l.expiresAt ? Math.ceil((new Date(l.expiresAt).getTime() - Date.now()) / 86_400_000) : null;
  return (
    <>
      {!l.locked && !l.inactive && (days !== null && days <= 3
        ? <span data-testid="share-link-status" className="text-xs text-warning font-medium whitespace-nowrap">Expires in {Math.max(days, 0)} day{days === 1 ? '' : 's'}</span>
        : <span data-testid="share-link-status" className="text-xs text-text-muted">Active</span>)}
      {l.locked && <span data-testid="share-link-locked" className="inline-flex items-center gap-1 text-xs text-delete font-medium"><Lock size={12} aria-hidden="true" />Locked</span>}
      {l.inactive && <span data-testid="share-link-inactive" className="text-xs text-text-muted" title="The person who made this link can no longer edit the workspace, so it does not open.">Inactive</span>}
    </>
  );
}

function vars(l: ShareLinkInfo) {
  if (!l.variableKeys.length) return 'No values';
  return `${l.variablesSet} shared · ${l.variablesAsked} to fill in`;
}

function when(iso: string | null) { return iso ? new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' }) : 'Never'; }

/** "3 min ago", "yesterday", "never". Per-minute precision is all the server records. */
function ago(iso: string | null) {
  if (!iso) return 'Never';
  const sec = Math.round((new Date(iso).getTime() - Date.now()) / 1000);
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
  for (const [unit, size] of [['day', 86400], ['hour', 3600], ['minute', 60]] as const) if (Math.abs(sec) >= size) return rtf.format(Math.round(sec / size), unit);
  return 'just now';
}

/** The link table (cards on a narrow screen), shared by the dialog's "Active links" tab and the settings tab "My shared links". */
export function ShareLinksTable({ links, prefix, onChanged, showCollection, collectionName }: { links: ShareLinkInfo[]; prefix: string; onChanged: () => void; showCollection?: boolean; collectionName?: string }) {
  // The note names a link; without one the collection does. Where it lives goes underneath.
  const title = (l: ShareLinkInfo) => l.label || (showCollection ? l.collectionName ?? 'Deleted collection' : collectionName ?? l.url);
  const sub = (l: ShareLinkInfo) => [l.label && showCollection ? l.collectionName ?? 'Deleted collection' : '', showCollection ? l.workspaceName : '', l.createdByName ? `by ${l.createdByName}` : ''].filter(Boolean).join(' · ');
  // A list, not a table: the dialogs are narrow, and a row with six columns overlapped its headers and stacked its buttons.
  return (
    <ul data-testid={`${prefix}-cards`} className="border border-border rounded divide-y divide-border">
      {links.map(l => (
        <li key={l.shortId} data-testid={`${prefix}-row`} className="p-3 space-y-1">
          <div className="flex items-center justify-between gap-2 min-w-0">
            <span className="flex items-center gap-1.5 min-w-0">
              <span className="text-sm font-medium truncate" title={[title(l), sub(l)].filter(Boolean).join(' · ')}>{title(l)}</span>
              {/* R4-LINK-ROWS: several links of one collection read alike; the end of the link and its code tell them apart. */}
              <span data-testid="share-link-id" className="shrink-0 font-mono text-xs text-text-muted" title={l.url}>…{l.shortId.slice(-6)}</span>
              {l.hasCode && <span data-testid="share-link-code-badge" className="shrink-0 inline-flex items-center gap-1 px-1.5 rounded bg-surface border border-border text-2xs text-text-muted"><Lock size={10} aria-hidden="true" />Access code</span>}
            </span>
            <span className="shrink-0"><Status l={l} /></span>
          </div>
          {sub(l) && <div className="text-xs text-text-muted truncate" dir="auto">{sub(l)}</div>}
          <div className="text-xs text-text-muted">{l.createdAt ? <span data-testid="share-link-created">Created {when(l.createdAt)} · </span> : null}Expires {when(l.expiresAt)}{l.environmentName ? <span data-testid="share-link-env"> · {l.environmentName}</span> : null} · {vars(l)} · last opened <span title={l.lastAccessedAt ? new Date(l.lastAccessedAt).toLocaleString() : undefined}>{ago(l.lastAccessedAt)}</span>
            {!!l.failedAttempts && <span data-testid="share-link-wrong-codes" title="Each visitor who enters 3 wrong codes waits before trying again; the link keeps working for everyone else."> · {l.failedAttempts} wrong code{l.failedAttempts === 1 ? '' : 's'} tried</span>}</div>
          <LinkActions l={l} prefix={prefix} onChanged={onChanged} collectionName={collectionName} />
        </li>
      ))}
    </ul>
  );
}

/** Settings tab: every public link the signed-in user made, across workspaces. */
export function MySharedLinksTab() {
  const [links, setLinks] = useState<ShareLinkInfo[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const load = () => api.get('/share/mine').then(r => { setLinks(r.data); setLoadError(false); }).catch(() => setLoadError(true));
  useEffect(() => { load(); }, []);
  return (
    <div>
      <p className="text-sm text-text-muted mb-3">Public links you created, in all workspaces. Values stored with a link are never shown here.</p>
      {loadError && <p role="alert" className="text-xs text-delete mb-2">Could not load your public links.<button type="button" data-testid="my-share-links-retry" onClick={() => void load()} className="underline ml-2 pointer-coarse:min-h-11 rounded text-text focus-visible:ring-2 focus-visible:ring-focus">Try again</button></p>}
      {!links && !loadError && <p className="text-sm text-text-muted text-center py-6">Loading…</p>}
      {links && links.length === 0 && !loadError && <p data-testid="my-share-links-empty" className="text-sm text-text-muted text-center py-6">You have no active public links.</p>}
      {links && links.length > 0 && <ShareLinksTable links={[...links].sort((a, b) => Number(!!b.locked) - Number(!!a.locked))} prefix="my-share-link" onChanged={load} showCollection />}
    </div>
  );
}
