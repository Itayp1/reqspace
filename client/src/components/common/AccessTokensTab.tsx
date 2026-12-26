import { useCallback, useEffect, useState } from 'react';
import { Copy, Download, RefreshCw, Trash2 } from 'lucide-react';
import api from '../../api/axios';
import { useToastStore } from '../../store/toastStore';
import { ConfirmModal } from './ConfirmModal';
import { ModalOverlay } from './ModalOverlay';
import { useEscape } from '../../hooks/useEscape';
import { useAuthStore } from '../../store/authStore';

/** expiresAt null = never expires. */
interface TokenRow { id: string; name: string; createdAt: string; expiresAt: string | null; lastUsedAt: string | null }
const EXPIRY = [['never', 'Never'], ['1', '1 day'], ['7', '7 days (a week)'], ['30', '30 days (a month)']] as const;
const toDays = (v: string) => (v === 'never' ? null : Number(v));
/** The old token's duration, when the list offers it (else the 30-day default). */
const durationOf = (t: TokenRow) => {
  if (!t.expiresAt) return 'never';
  const d = String(Math.round((new Date(t.expiresAt).getTime() - new Date(t.createdAt).getTime()) / 86_400_000));
  return EXPIRY.some(([v]) => v === d) ? d : '30';
};
const ENV_FILE = 'reqspace.env';
export const SAVE_TOKEN_FIRST = 'Save the token first, then choose “I saved it”.';
interface Created { name: string; token: string; baseUrl?: string }
const NEVER_WARNING = 'A token that never expires works until you revoke it or change your password. Prefer a short expiry.';

export function saveFile(data: Blob, filename: string) {
  const url = URL.createObjectURL(data);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function ExpirySelect({ id, testId, value, onChange }: { id: string; testId: string; value: string; onChange: (v: string) => void }) {
  return (
    <div>
      <label htmlFor={id} className="block text-xs font-medium mb-1">Expires after</label>
      <select id={id} data-testid={testId} value={value} onChange={(e) => onChange(e.target.value)} className="p-2 border border-border rounded bg-background text-sm">
        {EXPIRY.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
      </select>
      {value === 'never' && <p data-testid="token-never-warning" className="text-xs text-warning mt-1">{NEVER_WARNING}</p>}
    </div>
  );
}
const fmt = (d: string | null, none = 'Never') => (d ? new Date(d).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : none);

/** Agent access tokens. `onReveal(true)` while a new token value is on screen, so the parent can block closing. */
export function AccessTokensTab({ onReveal }: { onReveal: (shown: boolean) => void }) {
  const [tokens, setTokens] = useState<TokenRow[] | null>(null);
  const [loadError, setLoadError] = useState('');
  const [name, setName] = useState('');
  const [days, setDays] = useState('30');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  /** baseUrl: the server's own URL (as in SKILL.md), for reqspace.env. */
  const [created, setCreated] = useState<Created | null>(null);
  const [toRevoke, setToRevoke] = useState<TokenRow | null>(null);
  const [toRotate, setToRotate] = useState<TokenRow | null>(null);
  const [password, setPassword] = useState('');
  // An SSO-only account has no password: the server asks for a recent sign-in instead.
  const needsPassword = useAuthStore(s => s.user?.hasPassword) !== false;

  const load = useCallback(async () => {
    setLoadError('');
    try {
      const res = await api.get('/auth/access-tokens');
      setTokens(res.data.tokens);
    } catch (err: any) {
      setTokens([]);
      setLoadError(err.response?.data?.message || 'Failed to load access tokens');
    }
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { onReveal(!!created); return () => onReveal(false); }, [created, onReveal]);

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) { setError('Name is required'); return; }
    if (needsPassword && !password) { setError('Enter your current password'); return; }
    setBusy(true); setError('');
    try {
      const res = await api.post('/auth/access-tokens', { name: name.trim(), expiresInDays: toDays(days), ...(needsPassword && { currentPassword: password }) });
      setCreated({ name: res.data.name, token: res.data.token, baseUrl: res.data.baseUrl });
      setName('');
      setPassword('');
      await load();
    } catch (err: any) {
      setError(err.response?.data?.message || 'Failed to create token');
    } finally { setBusy(false); }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(created!.token);
      useToastStore.getState().addToast('success', 'Token copied');
    } catch {
      useToastStore.getState().addToast('error', 'Copy failed - select the token and copy it manually');
    }
  };

  const [skill, setSkill] = useState<'idle' | 'busy' | 'done'>('idle');
  const downloadSkill = async () => {
    setSkill('busy');
    try {
      const res = await api.get('/auth/agent-skill.zip', { responseType: 'blob' });
      saveFile(res.data, 'reqspace-skill.zip');
      setSkill('done');
    } catch {
      setSkill('idle');
      useToastStore.getState().addToast('error', 'Could not download the skill');
    }
  };

  // Made in the browser from the value on screen: the server never stores or serves it.
  // Named reqspace.env: browsers rename a download whose name starts with a dot (".env" becomes "env.txt").
  const downloadEnv = () => saveFile(new Blob([`REQSPACE_URL=${created!.baseUrl || window.location.origin}\nREQSPACE_TOKEN=${created!.token}\n`], { type: 'application/octet-stream' }), ENV_FILE);

  const revoke = async () => {
    const t = toRevoke!;
    setToRevoke(null);
    try {
      await api.delete(`/auth/access-tokens/${t.id}`);
      useToastStore.getState().addToast('success', `Token “${t.name}” revoked`);
      await load();
    } catch (err: any) {
      useToastStore.getState().addToast('error', err.response?.data?.message || 'Failed to revoke token');
    }
  };

  return (
    <div className="space-y-6" data-testid="access-tokens-tab">
      <p className="text-xs text-text-muted">
        An access token lets an agent call reqSpace as you, with the permissions you have at the time of each call.
        It is not valid for super admins. Changing your password revokes your active tokens right after the change is saved; signing out does not.
        {' '}The agent sends <code dir="ltr">Authorization: Bearer &lt;token&gt;</code>; every endpoint is described in the{' '}
        <a href="/api/docs/" target="_blank" rel="noreferrer" data-testid="api-docs-link" className="underline text-primary-strong dark:text-primary">API docs (Swagger)</a>.
      </p>

      <div className="flex items-start gap-3 bg-surface p-4 rounded border border-border">
        <p className="flex-1 text-xs text-text-muted" data-testid="token-skill-box">
          Download the skill (no secret inside) and unzip it into your agent's skills folder, e.g. <code dir="ltr">.claude/skills/</code>.{' '}
          When you create a token, download its <code dir="ltr">{ENV_FILE}</code> and put it in that <code dir="ltr">reqspace</code> folder.{' '}
          <code dir="ltr">{ENV_FILE}</code> holds your token: keep it private and out of git.
        </p>
        <button type="button" data-testid="token-skill-download-btn" aria-label={skill === 'busy' ? 'Downloading…' : skill === 'done' ? 'Downloaded' : 'Download skill'} onClick={downloadSkill} disabled={skill === 'busy'} aria-busy={skill === 'busy'} className="disabled:opacity-60 flex items-center gap-1.5 px-3 py-1.5 text-xs border border-border rounded hover:bg-hover shrink-0">
          <Download size={14} aria-hidden="true" /> <span role="status">{skill === 'busy' ? 'Downloading…' : skill === 'done' ? 'Downloaded' : 'Download skill'}</span>
        </button>
      </div>

      {created && (
        <div role="alert" data-testid="token-reveal" className="bg-surface border border-border rounded p-4 space-y-3">
          <p className="text-sm font-medium">Token “<bdi>{created.name}</bdi>” created. Copy it now - it will not be shown again.</p>
          <div className="flex items-center gap-2">
            <input readOnly dir="ltr" autoFocus data-testid="token-value" aria-label="Token value" value={created.token}
              onFocus={(e) => e.currentTarget.select()}
              className="flex-1 min-w-0 p-1.5 border border-border rounded bg-background text-xs font-mono" />
            <button type="button" data-testid="token-copy-btn" onClick={copy} aria-label="Copy token" className="p-2 border border-border rounded hover:bg-hover"><Copy size={16} aria-hidden="true" /></button>
          </div>
          <p data-testid="token-save-first" className="text-xs font-medium">{SAVE_TOKEN_FIRST}</p>
          <p className="text-xs text-text-muted">
            Or download it as <code dir="ltr">{ENV_FILE}</code> and move it into the skill's <code dir="ltr">reqspace</code> folder, next to <code dir="ltr">SKILL.md</code>.
            Keep it out of version control. If it is lost, regenerate the token.
          </p>
          <div className="flex justify-between gap-2">
            <button type="button" data-testid="token-env-download-btn" onClick={downloadEnv} className="flex items-center gap-1.5 px-3 py-1 text-xs border border-border rounded hover:bg-hover">
              <Download size={14} aria-hidden="true" /> Download {ENV_FILE}
            </button>
            <button type="button" data-testid="token-saved-btn" onClick={() => setCreated(null)} className="px-3 py-1 text-xs bg-primary-strong hover:bg-primary-strong-hover text-white rounded font-medium">I saved it</button>
          </div>
        </div>
      )}

      <form onSubmit={create} className="bg-surface p-4 rounded border border-border space-y-3" aria-label="New access token">
        <div>
          <label htmlFor="token-name" className="block text-xs font-medium mb-1">Name</label>
          <input id="token-name" data-testid="token-name-input" dir="auto" autoComplete="off" maxLength={100} value={name} onChange={(e) => setName(e.target.value)}
            placeholder="e.g. my agent" className="w-full p-2 border border-border rounded bg-background text-sm" />
        </div>
        <ExpirySelect id="token-days" testId="token-days-select" value={days} onChange={setDays} />
        {needsPassword ? (
          <div>
            <label htmlFor="token-password" className="block text-xs font-medium mb-1">Current password</label>
            <input id="token-password" type="password" data-testid="token-password-input" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)}
              className="w-full p-2 border border-border rounded bg-background text-sm" />
            <p className="text-xs text-text-muted mt-1">A token outlives your session, so creating one needs your password.</p>
          </div>
        ) : (
          <p className="text-xs text-text-muted" data-testid="token-reauth-note">You signed in with single sign-on: a token can be created within 10 minutes of signing in.</p>
        )}
        {error && <p role="alert" data-testid="token-error" className="text-xs text-danger">{error}</p>}
        <button type="submit" data-testid="token-create-btn" disabled={busy} className="px-3 py-1.5 text-sm bg-primary-strong hover:bg-primary-strong-hover text-white rounded font-medium disabled:opacity-50">Create token</button>
      </form>

      <div>
        <h3 className="font-semibold mb-3">Active tokens</h3>
        {tokens === null && <p className="text-xs text-text-muted" data-testid="tokens-loading">Loading…</p>}
        {loadError && (
          <p role="alert" data-testid="tokens-load-error" className="text-xs text-danger">
            {loadError} <button type="button" onClick={load} className="underline">Retry</button>
          </p>
        )}
        {tokens && !loadError && tokens.length === 0 && <p className="text-xs text-text-muted italic" data-testid="tokens-empty">No active access tokens.</p>}
        {tokens && tokens.length > 0 && (
          <div className="overflow-x-auto"><table className="w-full min-w-[30rem] text-xs" data-testid="tokens-table">
            <thead>
              <tr className="text-left text-text-muted"><th className="py-1 pr-2">Name</th><th className="pr-2">Created</th><th className="pr-2">Expires</th><th className="pr-2">Last used</th><th><span className="sr-only">Actions</span></th></tr>
            </thead>
            <tbody>
              {tokens.map(t => (
                <tr key={t.id} data-testid="token-row" className="border-t border-border">
                  <td dir="auto" className="py-2 pr-2 font-medium text-left" data-testid="token-row-name">{t.name}</td>
                  <td className="pr-2">{fmt(t.createdAt)}</td>
                  <td className="pr-2">{fmt(t.expiresAt)}</td>
                  <td className="pr-2">{fmt(t.lastUsedAt, 'Not used yet')}</td>
                  <td className="text-right whitespace-nowrap">
                    <button type="button" data-testid="token-rotate-btn" aria-label={`Regenerate ${t.name}`} title="Regenerate" onClick={() => setToRotate(t)} className="p-1.5 hover:bg-hover rounded"><RefreshCw size={14} aria-hidden="true" /></button>
                    <button type="button" data-testid="token-revoke-btn" aria-label={`Revoke ${t.name}`} onClick={() => setToRevoke(t)} className="p-1.5 text-danger hover:bg-danger-subtle rounded"><Trash2 size={14} aria-hidden="true" /></button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
      </div>

      {toRotate && (
        <RotateDialog token={toRotate} needsPassword={needsPassword} onCancel={() => setToRotate(null)}
          onDone={async (res) => { setToRotate(null); setCreated(res); await load(); }} />
      )}

      {toRevoke && (
        <ConfirmModal title="Revoke access token" message={<>Agents using “<bdi className="font-semibold text-text">{toRevoke.name}</bdi>” will stop working immediately. This cannot be undone.</>}
          confirmLabel="Revoke" onConfirm={revoke} onCancel={() => setToRevoke(null)} />
      )}
    </div>
  );
}

/** Regenerate: a new token with the same name; the server revokes the old one in the same call. */
function RotateDialog({ token, needsPassword, onCancel, onDone }: {
  token: TokenRow; needsPassword: boolean; onCancel: () => void; onDone: (created: Created) => void;
}) {
  const [days, setDays] = useState(() => durationOf(token));
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEscape(() => { if (!busy) onCancel(); });

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (needsPassword && !password) { setError('Enter your current password'); return; }
    setBusy(true); setError('');
    try {
      const res = await api.post(`/auth/access-tokens/${token.id}/rotate`, { expiresInDays: toDays(days), ...(needsPassword && { currentPassword: password }) });
      onDone({ name: res.data.name, token: res.data.token, baseUrl: res.data.baseUrl });
    } catch (err: any) {
      setError(err.response?.data?.message || 'Failed to regenerate token');
      setBusy(false);
    }
  };

  return (
    <ModalOverlay onClick={() => { if (!busy) onCancel(); }} role="presentation">
      <form role="dialog" aria-modal="true" aria-labelledby="token-rotate-title" data-testid="token-rotate-dialog" onSubmit={submit}
        onClick={(e) => e.stopPropagation()} className="bg-background border border-border rounded-lg shadow-xl w-full max-w-sm p-6 space-y-3">
        <h2 id="token-rotate-title" className="text-base font-semibold">Regenerate “<bdi>{token.name}</bdi>”</h2>
        <p className="text-sm text-text-muted">
          This creates a new token with the same name and revokes the old one immediately. Agents using the old one stop working until they get the new value.
        </p>
        <ExpirySelect id="token-rotate-days" testId="token-rotate-days-select" value={days} onChange={setDays} />
        {needsPassword ? (
          <div>
            <label htmlFor="token-rotate-password" className="block text-xs font-medium mb-1">Current password</label>
            <input id="token-rotate-password" type="password" autoFocus data-testid="token-rotate-password-input" autoComplete="current-password" value={password}
              onChange={(e) => setPassword(e.target.value)} className="w-full p-2 border border-border rounded bg-background text-sm" />
          </div>
        ) : (
          <p className="text-xs text-text-muted">You signed in with single sign-on: a token can be regenerated within 10 minutes of signing in.</p>
        )}
        {error && <p role="alert" data-testid="token-rotate-error" className="text-xs text-danger">{error}</p>}
        <div className="flex gap-3 justify-end">
          <button type="button" onClick={onCancel} disabled={busy} className="px-4 py-2 text-sm rounded-lg hover:bg-hover border border-border">Cancel</button>
          <button type="submit" data-testid="token-rotate-confirm-btn" disabled={busy} className="px-4 py-2 text-sm rounded-lg bg-primary-strong hover:bg-primary-strong-hover text-white font-medium disabled:opacity-50">Regenerate</button>
        </div>
      </form>
    </ModalOverlay>
  );
}
