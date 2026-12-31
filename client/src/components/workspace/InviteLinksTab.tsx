import { useEffect, useRef, useState } from 'react';
import { Listbox, ROLE_OPTIONS, VIEWER_SECRETS_NOTE } from '../ui/Listbox';
import { Button } from '../ui/Button';
import api from '../../api/axios';
import { apiErrorMessage } from '../../utils/apiError';
import { roleLabel } from '../../utils/collectionAccess';
import { useToastStore } from '../../store/toastStore';
import { useAuthConfig } from '../../utils/useAuthConfig';
import { TriangleAlert } from 'lucide-react';

interface Link { id: string; role: string; singleUse: boolean; expiresAt: string; useCount: number; collectionName?: string }

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const USE_OPTIONS = [{ value: 'single', label: 'One-time' }, { value: 'multi', label: 'Multi-use' }];
const EXPIRY_OPTIONS = [{ value: '1h', label: '1 hour' }, { value: '1d', label: '1 day' }];
const secondaryBtn = 'border border-border px-4 py-2 rounded hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus';

function expiresIn(iso: string): string {
  const mins = Math.max(1, Math.round((new Date(iso).getTime() - Date.now()) / 60000));
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'always', style: 'short' });
  return mins < 60 ? rtf.format(mins, 'minute') : rtf.format(Math.round(mins / 60), 'hour');
}

export function InviteLinksTab({ workspaceId, confirm }: {
  workspaceId: string;
  confirm: (c: { title: string; message: string; confirmLabel: string; onConfirm: () => void }) => void;
}) {
  const [role, setRole] = useState('viewer');
  const { config } = useAuthConfig();
  const [use, setUse] = useState('single');
  const [expiry, setExpiry] = useState('1h');
  const [links, setLinks] = useState<Link[]>([]);
  const [loadError, setLoadError] = useState(false);
  const [creating, setCreating] = useState(false);
  const [url, setUrl] = useState<string | null>(null); // the token exists only here, once
  const [copied, setCopied] = useState(false);
  const copyRef = useRef<HTMLButtonElement>(null);
  const roleRef = useRef<HTMLButtonElement | null>(null);
  const toast = useToastStore.getState().addToast;
  const [narrow, setNarrow] = useState(() => !!window.matchMedia?.('(max-width: 639px)').matches);
  useEffect(() => {
    const mq = window.matchMedia?.('(max-width: 639px)');
    if (!mq) return;
    const f = () => setNarrow(mq.matches);
    mq.addEventListener('change', f);
    return () => mq.removeEventListener('change', f);
  }, []);

  const load = () => api.get(`/workspaces/${workspaceId}/invite-links`)
    .then(r => { setLinks(r.data); setLoadError(false); })
    .catch(() => setLoadError(true));
  useEffect(() => { load(); }, [workspaceId]);
  useEffect(() => { if (url) copyRef.current?.focus(); }, [url]);

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    if (creating) return;
    setCreating(true);
    try {
      const { data } = await api.post(`/workspaces/${workspaceId}/invite-links`, { role, singleUse: use === 'single', expiresIn: expiry });
      setUrl(`${window.location.origin}/invite/${data.token}`);
      setCopied(false);
      await load();
    } catch (err: any) {
      toast('error', apiErrorMessage(err, 'Failed to create invite link'));
    } finally {
      setCreating(false);
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url!);
      setCopied(true);
      toast('success', 'Invite link copied');
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast('error', 'Could not copy. Select the link and copy it manually.');
    }
  };

  const revoke = (l: Link) => confirm({
    title: 'Revoke invite link',
    message: `Revoke the ${roleLabel(l.role)} invite link that expires ${new Intl.RelativeTimeFormat('en', { numeric: 'always' }).format(Math.max(1, Math.round((new Date(l.expiresAt).getTime() - Date.now()) / 60000)), 'minute')}? People who have not joined yet can no longer use it.`,
    confirmLabel: 'Revoke',
    onConfirm: async () => {
      try {
        await api.delete(`/workspaces/${workspaceId}/invite-links/${l.id}`);
        toast('success', 'Invite link revoked');
        await load();
        roleRef.current?.focus();
      } catch (err: any) {
        toast('error', apiErrorMessage(err, 'Failed to revoke invite link'));
      }
    },
  });

  return (
    <div>
      <form onSubmit={create} className="flex flex-wrap items-end gap-2">
        <div className="text-sm font-medium flex flex-col gap-1">
          <span id="invite-link-role-label">Role</span>
          <Listbox buttonRef={roleRef} data-testid="invite-link-role" aria-label="Role" aria-labelledby="invite-link-role-label" value={role} onChange={setRole} options={ROLE_OPTIONS} className="h-10" />
        </div>
        <div className="text-sm font-medium flex flex-col gap-1">
          <span id="invite-link-use-label">Uses</span>
          <Listbox data-testid="invite-link-use" aria-label="Uses" aria-labelledby="invite-link-use-label" value={use} onChange={setUse} options={USE_OPTIONS} className="h-10" />
        </div>
        <div className="text-sm font-medium flex flex-col gap-1">
          <span id="invite-link-expiry-label">Valid for</span>
          <Listbox data-testid="invite-link-expiry" aria-label="Valid for" aria-labelledby="invite-link-expiry-label" value={expiry} onChange={setExpiry} options={EXPIRY_OPTIONS} className="h-10" />
        </div>
        <Button data-testid="invite-link-create-btn" type="submit" disabled={creating} className="h-10 px-4 text-sm">
          {creating ? 'Creating…' : 'Create link'}
        </Button>
      </form>
      {config && (
        <div data-testid="invite-link-who-note" className="flex gap-2 text-sm bg-warning/10 border border-warning/40 rounded-md p-2 mt-3">
          <TriangleAlert size={16} aria-hidden="true" className="shrink-0 mt-0.5 text-warning" />
          <p>
            <span className="font-semibold">{config.inviteSignUp === false
              ? `Anyone who has this link and has an account can join as ${cap(role)}.`
              : `Anyone who has this link can create an account and join as ${cap(role)}.`}</span>{' '}
            You are not asked to approve them. {use === 'single' ? 'It works for the first person who uses it.' : 'It works for everyone who gets it, until it expires.'} Send it only to people you trust.
          </p>
        </div>
      )}
      <p data-testid="invite-link-viewer-note" className="text-xs text-text-muted mt-2">{VIEWER_SECRETS_NOTE}</p>

      {url && (
        <div data-testid="invite-link-result" role="status" className="mt-4 p-3 rounded border border-primary/40 bg-primary/5">
          <p className="font-medium text-sm mb-2">Link created. Copy it now.</p>
          <div className="flex gap-2">
            <input data-testid="invite-link-url" readOnly value={url} aria-label="Invite link" onFocus={e => e.currentTarget.select()}
              className="w-full p-2 border border-border rounded bg-surface text-text font-mono text-xs focus:border-focus focus-visible:ring-2 focus-visible:ring-focus outline-none" />
            <button ref={copyRef} data-testid="invite-link-copy-btn" type="button" onClick={copy} className={secondaryBtn}>{copied ? 'Copied' : 'Copy'}</button>
          </div>
          <p className="text-xs text-text-muted mt-2">This link is shown only once. If you lose it, revoke it and create a new one.</p>
          <Button data-testid="invite-link-dismiss-btn" variant="secondary" size="sm" onClick={() => setUrl(null)} className="mt-2">Done</Button>
        </div>
      )}

      <h3 className="text-sm font-semibold mt-6 mb-2">Active links</h3>
      {loadError && <p role="alert" className="text-xs text-delete mb-2">Could not load the invite links.<button type="button" data-testid="invite-links-retry" onClick={() => void load()} className="underline ml-2 pointer-coarse:min-h-11 rounded text-text focus-visible:ring-2 focus-visible:ring-focus">Try again</button></p>}
      {links.length === 0 && !loadError ? (
        <p data-testid="invite-links-empty" className="text-sm text-text-muted text-center py-6">No active links. Create one above to invite people without knowing their email.</p>
      ) : links.length > 0 && narrow ? (
        <ul data-testid="invite-links-cards" className="border border-border rounded divide-y divide-border">
          {links.map(l => (
            <li key={l.id} data-testid="invite-link-row" className="flex items-center justify-between gap-2 p-2">
              <div className="min-w-0 text-sm">
                <div className="break-words">{cap(l.role)} · {l.singleUse ? 'One-time' : 'Multi-use'}{l.collectionName && <> · only <bdi>{l.collectionName}</bdi></>}</div>
                <div className="text-xs text-text-muted" title={new Date(l.expiresAt).toLocaleString()}>Expires {expiresIn(l.expiresAt)} · {l.singleUse ? `${l.useCount}/1` : l.useCount} used</div>
              </div>
              <button data-testid="invite-link-revoke-btn" aria-label={`Revoke ${l.role} link expiring ${expiresIn(l.expiresAt)}`} onClick={() => revoke(l)}
                className="shrink-0 text-sm text-text-muted hover:text-delete px-3 py-1 min-h-11 rounded focus-visible:ring-2 focus-visible:ring-focus">Revoke</button>
            </li>
          ))}
        </ul>
      ) : links.length > 0 && (
        <div className="border border-border rounded overflow-hidden">
          <table data-testid="invite-links-table" className="w-full text-sm text-left">
            <thead className="bg-surface border-b border-border">
              <tr><th className="p-2">Role</th><th className="p-2">Type</th><th className="p-2">Expires</th><th className="p-2">Uses</th><th className="p-2 w-24"><span className="sr-only">Actions</span></th></tr>
            </thead>
            <tbody>
              {links.map(l => (
                <tr key={l.id} data-testid="invite-link-row" className="border-b border-border last:border-0 hover:bg-surface">
                  <td className="p-2">{cap(l.role)}</td>
                  <td className="p-2">{l.singleUse ? 'One-time' : 'Multi-use'}</td>
                  <td className="p-2" title={new Date(l.expiresAt).toLocaleString()}>{expiresIn(l.expiresAt)}</td>
                  <td className="p-2 tabular-nums">{l.singleUse ? `${l.useCount} / 1` : l.useCount}</td>
                  <td className="p-2">
                    <button data-testid="invite-link-revoke-btn" aria-label={`Revoke ${l.role} link expiring ${expiresIn(l.expiresAt)}`} onClick={() => revoke(l)}
                      className="text-sm text-text-muted hover:text-delete px-2 py-1 rounded focus-visible:ring-2 focus-visible:ring-focus">Revoke</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
