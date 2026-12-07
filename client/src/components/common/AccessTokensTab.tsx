import { useCallback, useEffect, useState } from 'react';
import { Copy, Trash2 } from 'lucide-react';
import api from '../../api/axios';
import { useToastStore } from '../../store/toastStore';
import { ConfirmModal } from './ConfirmModal';
import { useAuthStore } from '../../store/authStore';

interface TokenRow { id: string; name: string; createdAt: string; expiresAt: string; lastUsedAt: string | null }
const DAYS = [7, 30, 90] as const;
const fmt = (d: string | null) => (d ? new Date(d).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : 'Never');

/** Agent access tokens. `onReveal(true)` while a new token value is on screen, so the parent can block closing. */
export function AccessTokensTab({ onReveal }: { onReveal: (shown: boolean) => void }) {
  const [tokens, setTokens] = useState<TokenRow[] | null>(null);
  const [loadError, setLoadError] = useState('');
  const [name, setName] = useState('');
  const [days, setDays] = useState<number>(30);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [created, setCreated] = useState<{ name: string; token: string } | null>(null);
  const [toRevoke, setToRevoke] = useState<TokenRow | null>(null);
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
      const res = await api.post('/auth/access-tokens', { name: name.trim(), expiresInDays: days, ...(needsPassword && { currentPassword: password }) });
      setCreated({ name: res.data.name, token: res.data.token });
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

  const revoke = async () => {
    const t = toRevoke!;
    setToRevoke(null);
    try {
      await api.delete(`/auth/access-tokens/${t.id}`);
      await load();
    } catch (err: any) {
      useToastStore.getState().addToast('error', err.response?.data?.message || 'Failed to revoke token');
    }
  };

  return (
    <div className="space-y-6" data-testid="access-tokens-tab">
      <p className="text-xs text-text-muted">
        An access token lets an agent call Reqspace as you, with the permissions you have at the time of each call.
        It is not valid for super admins. Changing your password revokes your active tokens right after the change is saved; signing out does not.
        {' '}The agent sends <code dir="ltr">Authorization: Bearer &lt;token&gt;</code>; every endpoint is described in the{' '}
        <a href="/api/docs/" target="_blank" rel="noreferrer" data-testid="api-docs-link" className="underline text-primary">API docs (Swagger)</a>.
      </p>

      {created && (
        <div role="alert" data-testid="token-reveal" className="bg-surface border border-border rounded p-4 space-y-3">
          <p className="text-sm font-medium">Token “{created.name}” created. Copy it now - it will not be shown again.</p>
          <div className="flex items-center gap-2">
            <input readOnly dir="ltr" autoFocus data-testid="token-value" aria-label="Token value" value={created.token}
              onFocus={(e) => e.currentTarget.select()}
              className="flex-1 min-w-0 p-1.5 border border-border rounded bg-background text-xs font-mono" />
            <button type="button" data-testid="token-copy-btn" onClick={copy} aria-label="Copy token" className="p-2 border border-border rounded hover:bg-hover"><Copy size={16} aria-hidden="true" /></button>
          </div>
          <div className="flex justify-end">
            <button type="button" data-testid="token-saved-btn" onClick={() => setCreated(null)} className="px-3 py-1 text-xs bg-primary-strong hover:bg-primary-strong-hover text-white rounded font-medium">I saved it</button>
          </div>
        </div>
      )}

      <form onSubmit={create} className="bg-surface p-4 rounded border border-border space-y-3" aria-label="New access token">
        <div>
          <label htmlFor="token-name" className="block text-xs font-medium mb-1">Name</label>
          <input id="token-name" data-testid="token-name-input" autoComplete="off" maxLength={100} value={name} onChange={(e) => setName(e.target.value)}
            placeholder="e.g. my agent" className="w-full p-2 border border-border rounded bg-background text-sm" />
        </div>
        <div>
          <label htmlFor="token-days" className="block text-xs font-medium mb-1">Expires after</label>
          <select id="token-days" data-testid="token-days-select" value={days} onChange={(e) => setDays(Number(e.target.value))} className="p-2 border border-border rounded bg-background text-sm">
            {DAYS.map(d => <option key={d} value={d}>{d} days</option>)}
          </select>
        </div>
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
        {error && <p role="alert" data-testid="token-error" className="text-xs text-red-600 dark:text-red-400">{error}</p>}
        <button type="submit" data-testid="token-create-btn" disabled={busy} className="px-3 py-1.5 text-sm bg-primary-strong hover:bg-primary-strong-hover text-white rounded font-medium disabled:opacity-50">Create token</button>
      </form>

      <div>
        <h3 className="font-semibold mb-3">Active tokens</h3>
        {tokens === null && <p className="text-xs text-text-muted" data-testid="tokens-loading">Loading…</p>}
        {loadError && (
          <p role="alert" data-testid="tokens-load-error" className="text-xs text-red-600 dark:text-red-400">
            {loadError} <button type="button" onClick={load} className="underline">Retry</button>
          </p>
        )}
        {tokens && !loadError && tokens.length === 0 && <p className="text-xs text-text-muted italic" data-testid="tokens-empty">No active access tokens.</p>}
        {tokens && tokens.length > 0 && (
          <table className="w-full text-xs" data-testid="tokens-table">
            <thead>
              <tr className="text-left text-text-muted"><th className="py-1 pr-2">Name</th><th className="pr-2">Created</th><th className="pr-2">Expires</th><th className="pr-2">Last used</th><th><span className="sr-only">Actions</span></th></tr>
            </thead>
            <tbody>
              {tokens.map(t => (
                <tr key={t.id} data-testid="token-row" className="border-t border-border">
                  <td className="py-2 pr-2 font-medium" data-testid="token-row-name">{t.name}</td>
                  <td className="pr-2">{fmt(t.createdAt)}</td>
                  <td className="pr-2">{fmt(t.expiresAt)}</td>
                  <td className="pr-2">{fmt(t.lastUsedAt)}</td>
                  <td className="text-right">
                    <button type="button" data-testid="token-revoke-btn" aria-label={`Revoke ${t.name}`} onClick={() => setToRevoke(t)} className="p-1.5 text-red-600 dark:text-red-400 hover:bg-red-500/10 rounded"><Trash2 size={14} aria-hidden="true" /></button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {toRevoke && (
        <ConfirmModal title="Revoke access token" message={`Agents using “${toRevoke.name}” will stop working immediately. This cannot be undone.`}
          confirmLabel="Revoke" onConfirm={revoke} onCancel={() => setToRevoke(null)} />
      )}
    </div>
  );
}
