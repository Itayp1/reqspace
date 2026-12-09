import { useEscape } from '../../hooks/useEscape';
import { useState, useEffect, useCallback, useRef } from 'react';
import { ModalOverlay } from '../common/ModalOverlay';
import { ConfirmModal } from '../common/ConfirmModal';
import { Switch } from '../ui/Switch';
import { Tabs } from '../ui/Tabs';
import { X, Copy, Check, Plus } from 'lucide-react';
import api from '../../api/axios';
import { useToastStore } from '../../store/toastStore';
import { useAuthStore } from '../../store/authStore';
import { apiErrorMessage } from '../../utils/apiError';
import { ShareLinksTable, type ShareLinkInfo } from '../workspace/MySharedLinksTab';

interface Props {
  collectionId: string;
  collectionName: string;
  onClose: () => void;
}

type Mode = 'none' | 'environment' | 'custom';
interface Row { key: string; value: string; include: boolean; edited: boolean; secret: boolean; origin: 'env' | 'own' }

const EXPIRY = [{ days: 1, label: '1 day' }, { days: 7, label: '1 week' }, { days: 30, label: '1 month' }];
const SECRET_NAME_RE = /key|token|secret|password|passwd|auth/i;
const PROD_RE = /prod|live/i;
const field = 'w-full p-2 pointer-coarse:min-h-11 border border-border rounded bg-background text-text text-sm outline-none focus-visible:ring-2 focus-visible:ring-primary/40';

function endDate(days: number) { return new Date(Date.now() + days * 86_400_000).toLocaleDateString(undefined, { dateStyle: 'medium' }); }

export function ShareLinkModal({ collectionId, collectionName, onClose }: Props) {
  useEscape(onClose);
  const workspaceId = useAuthStore(s => s.activeWorkspace?._id);
  const [tab, setTab] = useState<'create' | 'active'>('create');
  const [expiresInDays, setExpiresInDays] = useState(7);
  const [label, setLabel] = useState('');
  const [anyone, setAnyone] = useState(false); // "Anyone with the link": no access code. Off by default, so a code is made.
  const [ownCode, setOwnCode] = useState('');
  const [mode, setMode] = useState<Mode>('none');
  const [envs, setEnvs] = useState<any[]>([]);
  const [envId, setEnvId] = useState('');
  const [rows, setRows] = useState<Row[]>([]);
  const [newKey, setNewKey] = useState('');
  const [secretAsk, setSecretAsk] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [sharedLink, setSharedLink] = useState('');
  const [accessCode, setAccessCode] = useState<string | null>(null);
  const [shortId, setShortId] = useState('');
  const [copied, setCopied] = useState('');
  const [links, setLinks] = useState<ShareLinkInfo[]>([]);
  const resultRef = useRef<HTMLInputElement>(null);

  const loadLinks = useCallback(async () => {
    try {
      const res = await api.get('/share/collection/' + collectionId + '/links');
      setLinks(res.data);
    } catch {
      setLinks([]);
    }
  }, [collectionId]);
  useEffect(() => { loadLinks(); }, [loadLinks]);
  useEffect(() => { if (sharedLink) resultRef.current?.focus(); }, [sharedLink]);

  // Only the environments of the workspace the collection is in can be picked.
  useEffect(() => {
    if (mode !== 'environment' || envs.length || !workspaceId) return;
    api.get(`/workspaces/${workspaceId}/environments`).then(r => setEnvs(r.data || [])).catch(() => setEnvs([]));
  }, [mode, envs.length, workspaceId]);

  const env = envs.find(e => (e._id || e.id) === envId);
  useEffect(() => {
    if (mode === 'none') { setRows([]); return; }
    if (mode === 'custom') { setRows(r => r.filter(x => x.origin === 'own')); return; }
    const vars: any[] = (env?.variables || []).filter((v: any) => v.enabled !== false && v.key);
    setRows(vars.map(v => {
      const secret = v.type === 'secret' || !!v.isSecret || SECRET_NAME_RE.test(v.key);
      const value = String(v.currentValue ?? v.value ?? v.initialValue ?? '');
      return { key: v.key, value, include: !secret, edited: false, secret, origin: 'env' as const };
    }));
  }, [mode, envId, env]);

  const patch = (i: number, p: Partial<Row>) => setRows(r => r.map((x, j) => (j === i ? { ...x, ...p, edited: p.value !== undefined ? true : x.edited } : x)));
  const toggle = (i: number, on: boolean) => {
    const r = rows[i];
    if (on && r.secret && r.value) { setSecretAsk(i); return; } // a secret value is shared only after a yes
    patch(i, { include: on });
  };
  const addRow = () => {
    const k = newKey.trim();
    if (!k || rows.some(r => r.key === k)) return;
    setRows(r => [...r, { key: k, value: '', include: true, edited: true, secret: SECRET_NAME_RE.test(k), origin: 'own' }]);
    setNewKey('');
  };

  const included = rows.filter(r => r.include);
  const withValue = included.filter(r => r.value).length;
  const summary = mode === 'none' ? 'No variable values are shared.'
    : `${withValue} value${withValue === 1 ? '' : 's'} · asks for ${included.length - withValue} · ${rows.length - included.length} not shared`;
  const prod = mode === 'environment' && env && PROD_RE.test(env.name || '');

  const handleShare = async () => {
    try {
      setLoading(true);
      setError('');
      const secretKeys = rows.filter(r => r.include && r.secret && r.value).map(r => r.key);
      const body: any = { expiresInDays, accessCode: anyone ? { enabled: false } : (ownCode ? { code: ownCode } : { enabled: true }) };
      if (label.trim()) body.label = label.trim();
      if (mode !== 'none') {
        body.variables = {
          mode,
          ...(mode === 'environment' ? { environmentId: envId } : {}),
          allowSecretKeys: secretKeys,
          items: rows.map(r => ({
            key: r.key, include: r.include,
            ...(mode === 'custom' ? { secret: r.secret } : {}),
            ...((mode === 'custom' || r.edited) ? { value: r.value } : {}),
          })),
        };
      }
      const res = await api.post('/share/collection/' + collectionId, body);
      setSharedLink(window.location.origin + res.data.url);
      setAccessCode(res.data.accessCode ?? null);
      setShortId(res.data.shortId);
      setLoading(false);
      loadLinks();
    } catch (err: any) {
      const message = apiErrorMessage(err, 'Failed to generate link');
      // Local state for inline feedback while the modal is still open, plus a
      // toast so the error isn't silently lost if the user already closed it
      // before this async call settled (UI-2).
      setError(message);
      useToastStore.getState().addToast('error', message);
      setLoading(false);
    }
  };

  const copy = (what: 'link' | 'code', text: string) => {
    navigator.clipboard.writeText(text);
    setCopied(what);
    setTimeout(() => setCopied(''), 2000);
  };

  const valid = (mode !== 'environment' || !!envId) && (!ownCode || (ownCode.length >= 4 && ownCode.length <= 12));

  return (
    <ModalOverlay data-testid="share-link-modal" className="max-sm:!p-0 max-sm:!items-stretch">
      <div role="dialog" aria-modal="true" aria-label={`Share ${collectionName}`} className="bg-background text-text border border-border rounded-lg shadow-2xl p-4 sm:p-6 w-[560px] max-w-[95vw] max-h-[92dvh] overflow-y-auto max-sm:w-full max-sm:max-w-none max-sm:h-dvh max-sm:max-h-none max-sm:rounded-none">
        <div className="flex items-center justify-between gap-3 mb-3">
          <h2 className="text-base font-semibold truncate min-w-0" title={collectionName}>Public view link for “{collectionName}”</h2>
          <button aria-label="Close" onClick={onClose} className="p-1 pointer-coarse:p-3 hover:bg-surface rounded text-text-muted hover:text-text outline-none focus-visible:ring-2 focus-visible:ring-primary/40">
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        {!sharedLink && (
          <Tabs ariaLabel="Share link sections" value={tab} onChange={(id) => setTab(id as 'create' | 'active')} className="mb-4"
            items={[
              { id: 'create', label: 'New link', testId: 'share-tab-create', domId: 'share-tab-create', controls: 'share-panel' },
              { id: 'active', label: 'Active links', badge: links.length || undefined, testId: 'share-tab-active', domId: 'share-tab-active', controls: 'share-panel' },
            ]} />
        )}

        {!sharedLink && tab === 'create' && (
          <div role="tabpanel" id="share-panel" aria-labelledby="share-tab-create" className="space-y-4">
            <p className="text-sm text-text-muted">
              Anyone with this link{anyone ? '' : ' and its access code'} can view (not edit) this collection without signing in. To give a teammate access, use <span className="font-medium">Share with people</span>. The link expires automatically and you can revoke it at any time. The collection stays live; variable values are frozen when you create the link.
            </p>
            <p data-testid="share-link-exposure" className="text-xs text-text-muted">
              Shared: request names, methods, URLs, descriptions, bodies, params and headers (a header or auth value is kept only when it is a {'{{variable}}'}). Not shared: auth credentials, secret-looking values, scripts, or environment values you do not choose below.
            </p>

            <fieldset>
              <legend className="block text-sm font-medium mb-1">Expires in</legend>
              <div className="flex flex-wrap gap-2" role="radiogroup">
                {EXPIRY.map(o => (
                  <label key={o.days} className="flex items-center gap-2 text-sm border border-border rounded px-3 py-2 pointer-coarse:min-h-11 cursor-pointer has-[:checked]:border-primary has-[:checked]:bg-primary/5">
                    <input type="radio" name="share-expiry" data-testid={`share-expiry-${o.days}`} checked={expiresInDays === o.days} onChange={() => setExpiresInDays(o.days)} className="accent-primary" />
                    {o.label}
                  </label>
                ))}
              </div>
              <p className="text-xs text-text-muted mt-1" aria-live="polite">Ends on {endDate(expiresInDays)}.</p>
            </fieldset>

            <div>
              <label htmlFor="share-label" className="block text-sm font-medium mb-1">Label <span className="text-text-muted font-normal">(optional, only you see it)</span></label>
              <input id="share-label" data-testid="share-label" value={label} maxLength={120} onChange={e => setLabel(e.target.value)} className={field} placeholder="For Acme QA" />
            </div>

            <fieldset className="border border-border rounded p-3 space-y-2">
              <legend className="text-sm font-medium px-1">Access code</legend>
              <div className="flex items-center justify-between gap-3">
                <label htmlFor="share-anyone" className="text-sm">Anyone with the link <span className="block text-xs text-text-muted">Off: a 6-digit code is required to open it. 3 wrong codes lock the link.</span></label>
                <Switch id="share-anyone" data-testid="share-link-anyone" checked={anyone} onChange={e => setAnyone(e.target.checked)} />
              </div>
              {!anyone && (
                <div>
                  <label htmlFor="share-own-code" className="block text-xs text-text-muted mb-1">Your own code (4 to 12 characters), or leave empty for a random one</label>
                  <input id="share-own-code" data-testid="share-link-code-input" value={ownCode} maxLength={12} autoComplete="off" onChange={e => setOwnCode(e.target.value)} className={field + ' font-mono'} aria-invalid={!!ownCode && ownCode.length < 4} />
                </div>
              )}
            </fieldset>

            <fieldset>
              <legend className="block text-sm font-medium mb-1">Variable values</legend>
              <div className="flex flex-wrap gap-2" role="radiogroup">
                {([['none', 'None'], ['environment', 'From environment'], ['custom', 'Start empty']] as [Mode, string][]).map(([m, t]) => (
                  <label key={m} className="flex items-center gap-2 text-sm border border-border rounded px-3 py-2 pointer-coarse:min-h-11 cursor-pointer has-[:checked]:border-primary has-[:checked]:bg-primary/5">
                    <input type="radio" name="share-var-mode" data-testid={`share-vars-${m}`} checked={mode === m} onChange={() => setMode(m)} className="accent-primary" />
                    {t}
                  </label>
                ))}
              </div>
              {mode === 'environment' && (
                <div className="mt-2">
                  <label htmlFor="share-env" className="block text-xs text-text-muted mb-1">Environment</label>
                  <select id="share-env" data-testid="share-env-select" value={envId} onChange={e => setEnvId(e.target.value)} className={field}>
                    <option value="">Choose an environment…</option>
                    {envs.map(e => <option key={e._id || e.id} value={e._id || e.id}>{e.name}</option>)}
                  </select>
                  {prod && <p role="note" data-testid="share-prod-warning" className="text-xs text-delete mt-1">“{env.name}” looks like a production environment. Check each value before you share it.</p>}
                </div>
              )}
              {mode !== 'none' && (
                <div className="mt-3 space-y-2" data-testid="share-vars-table">
                  {rows.map((r, i) => (
                    <div key={r.key} className="border border-border rounded p-2 flex flex-wrap items-center gap-2" data-testid="share-var-row">
                      <label className="flex items-center gap-2 text-sm font-mono min-w-0 pointer-coarse:min-h-11" translate="no">
                        <input type="checkbox" className="accent-primary" data-testid={`share-var-include-${r.key}`} checked={r.include} onChange={e => toggle(i, e.target.checked)} />
                        <span className="truncate" title={r.key}>{r.key}</span>
                        {r.secret && <span className="text-xs text-delete font-sans">secret</span>}
                      </label>
                      <input aria-label={`Value for ${r.key}`} data-testid={`share-var-value-${r.key}`} type={r.secret ? 'password' : 'text'} autoComplete="off" spellCheck={false}
                        value={r.value} disabled={!r.include} onChange={e => patch(i, { value: e.target.value })}
                        placeholder={r.include ? 'recipient fills in' : 'not shared'} className={field + ' font-mono flex-1 min-w-[10rem]'} />
                    </div>
                  ))}
                  {mode === 'environment' && envId && rows.length === 0 && <p className="text-xs text-text-muted">This environment has no variables.</p>}
                  <div className="flex gap-2">
                    <input aria-label="Add a variable the recipient fills in" data-testid="share-var-new" value={newKey} onChange={e => setNewKey(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addRow(); } }} placeholder="Add a variable name" className={field + ' font-mono'} />
                    <button type="button" onClick={addRow} aria-label="Add variable" className="px-3 border border-border rounded hover:bg-surface pointer-coarse:min-h-11 pointer-coarse:min-w-11 focus-visible:ring-2 focus-visible:ring-primary/40"><Plus size={16} aria-hidden="true" /></button>
                  </div>
                </div>
              )}
              <p data-testid="share-vars-summary" role="status" aria-live="polite" className="text-xs text-text-muted mt-2">{summary}</p>
            </fieldset>

            {error && <div role="alert" className="text-danger text-sm">{error}</div>}

            <div className="pt-2 flex justify-end gap-2">
              <button onClick={onClose} className="px-4 py-2 pointer-coarse:min-h-11 hover:bg-surface rounded text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-primary/40">Cancel</button>
              <button
                data-testid="share-link-generate-btn"
                onClick={handleShare}
                disabled={loading || !valid}
                className="bg-primary-strong text-white px-4 py-2 pointer-coarse:min-h-11 rounded text-sm font-medium hover:bg-primary/90 disabled:opacity-50 outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-2 focus-visible:ring-offset-background"
              >
                {loading ? 'Generating…' : 'Generate link'}
              </button>
            </div>
          </div>
        )}

        {!sharedLink && tab === 'active' && (
          <div role="tabpanel" id="share-panel" aria-labelledby="share-tab-active" data-testid="share-link-existing">
            {links.length === 0
              ? <p className="text-sm text-text-muted text-center py-6">No active links for this collection.</p>
              : <ShareLinksTable links={links} prefix="share-link-existing" onChanged={loadLinks} />}
            <div className="pt-4 flex justify-end">
              <button onClick={onClose} className="px-4 py-2 pointer-coarse:min-h-11 hover:bg-surface rounded text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-primary/40">Close</button>
            </div>
          </div>
        )}

        {sharedLink && (
          <div className="space-y-4">
            <p role="status" className="text-sm text-success">Link generated. Copy it to share.</p>
            <div className="flex gap-2">
              <input
                ref={resultRef}
                data-testid="share-link-result"
                type="text"
                readOnly
                aria-label="Share link"
                onFocus={e => e.currentTarget.select()}
                value={sharedLink}
                className="flex-1 min-w-0 p-2 border border-border rounded bg-surface text-text font-mono text-xs outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
              />
              <button
                onClick={() => copy('link', sharedLink)}
                aria-label={copied === 'link' ? 'Link copied' : 'Copy link'}
                title={copied === 'link' ? 'Copied' : 'Copy link'}
                className="bg-background border border-border hover:bg-surface text-text p-2 pointer-coarse:min-h-11 pointer-coarse:min-w-11 rounded flex items-center justify-center outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
              >
                {copied === 'link' ? <Check size={18} className="text-success" aria-hidden="true" /> : <Copy size={18} aria-hidden="true" />}
              </button>
            </div>
            {accessCode ? (
              <div className="border border-primary/40 bg-primary/5 rounded p-3">
                <div className="text-sm font-medium mb-1">Access code</div>
                <div className="flex items-center gap-2">
                  <span data-testid="share-link-code" className="font-mono text-lg tracking-widest select-all">{accessCode}</span>
                  <button onClick={() => copy('code', accessCode)} aria-label={copied === 'code' ? 'Code copied' : 'Copy code'} className="p-2 pointer-coarse:min-h-11 pointer-coarse:min-w-11 border border-border rounded hover:bg-surface focus-visible:ring-2 focus-visible:ring-primary/40">
                    {copied === 'code' ? <Check size={16} className="text-success" aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
                  </button>
                </div>
                <p className="text-xs text-text-muted mt-2">Shown once. Send it through a different channel than the link. If you lose it, use “New code” in Active links.</p>
              </div>
            ) : <p className="text-xs text-text-muted">No access code: anyone with the link can open it.</p>}
            <div className="pt-2 flex justify-between">
              <button
                data-testid="share-link-revoke-btn"
                onClick={async () => {
                  try {
                    await api.delete('/share/' + shortId);
                  } catch (e: any) {
                    // Already gone (404) is the state the user asked for.
                    if (e?.response?.status !== 404) {
                      useToastStore.getState().addToast('error', e.response?.data?.message || 'Failed to revoke link');
                      console.error('Failed to revoke:', e);
                      return;
                    }
                  }
                  setSharedLink('');
                  setAccessCode(null);
                  loadLinks();
                }}
                className="px-4 py-2 pointer-coarse:min-h-11 hover:bg-surface text-danger rounded text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
              >
                Revoke Link
              </button>
              <button onClick={onClose} className="bg-primary-strong text-white px-4 py-2 pointer-coarse:min-h-11 rounded text-sm font-medium hover:bg-primary/90 outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-2 focus-visible:ring-offset-background">
                Done
              </button>
            </div>
          </div>
        )}
      </div>
      {secretAsk !== null && (
        <ConfirmModal
          title="Share a secret value?"
          message={`“${rows[secretAsk]?.key}” looks like a secret. Anyone who opens this link will see its value, until the link is revoked or expires. It is stored encrypted and deleted with the link.`}
          confirmLabel="Share this value"
          onConfirm={() => { patch(secretAsk, { include: true }); setSecretAsk(null); }}
          onCancel={() => setSecretAsk(null)}
        />
      )}
    </ModalOverlay>
  );
}
