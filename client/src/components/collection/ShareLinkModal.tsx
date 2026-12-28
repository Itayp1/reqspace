import { copyText } from '../../utils/clipboard';
import { useEscape } from '../../hooks/useEscape';
import { useState, useEffect, useCallback, useRef } from 'react';
import { ModalOverlay } from '../common/ModalOverlay';
import { ConfirmModal } from '../common/ConfirmModal';
import { Tabs } from '../ui/Tabs';
import { X, Copy, Check, Plus } from 'lucide-react';
import api from '../../api/axios';
import { useToastStore } from '../../store/toastStore';
import { useAuthStore } from '../../store/authStore';
import { apiErrorMessage } from '../../utils/apiError';
import { ShareLinksTable, type ShareLinkInfo } from '../workspace/MySharedLinksTab';
import { useCollectionStore } from '../../store/collectionStore';
import { CollectionPeopleTab } from './CollectionPeopleTab';
import { useCanEditCollection } from '../../utils/collectionAccess';
import { hostVariableOf, serverCoverage, withHostVariable } from '../../utils/missingVariables';

interface Props {
  collectionId: string;
  collectionName: string;
  onClose: () => void;
  /** Which tab opens first: People (who in the workspace can open it), or the public link (e.g. from Documentation). */
  initialSection?: 'people' | 'link';
}

type Mode = 'none' | 'environment' | 'custom';
interface Row { key: string; value: string; include: boolean; edited: boolean; secret: boolean; origin: 'env' | 'own'; /** The owner said yes to sharing this secret value. */ secretOk?: boolean }
/** A server the visitor can choose (public-link-clarity §4): a typed address, or an environment's host variable. */
interface ServerRow { name: string; address: string; envId: string; live: boolean }
const ADDRESS_RE = /^https?:\/\/[^\s/?#]+\S*$/i;

const EXPIRY = [{ days: 1, label: '1 day' }, { days: 7, label: '1 week' }, { days: 30, label: '1 month' }];
export const SECRET_NAME_RE = /key|token|secret|pass|pwd|auth|bearer|cookie|credential/i;
const PROD_RE = /prod|live/i;
const field = 'w-full p-2 pointer-coarse:min-h-11 border border-border rounded bg-background text-text text-sm outline-none focus-visible:ring-2 focus-visible:ring-focus';

function endDate(days: number) { return new Date(Date.now() + days * 86_400_000).toLocaleDateString(undefined, { dateStyle: 'medium' }); }

export function ShareLinkModal({ collectionId, collectionName, onClose, initialSection = 'people' }: Props) {
  useEscape(onClose);
  // Collection access: People (default) | Public link.
  const [section, setSection] = useState<'people' | 'link'>(initialSection);
  const workspaceId = useAuthStore(s => s.activeWorkspace?._id);
  const [tab, setTab] = useState<'create' | 'active'>('create');
  const [expiresInDays, setExpiresInDays] = useState(7);
  const [label, setLabel] = useState(''); // the public Note: recipients see it
  const [showName, setShowName] = useState(true);
  const [requireCode, setRequireCode] = useState(true);
  const [ownCode, setOwnCode] = useState('');
  // The collection's attached environments (default first): the values start from its default (collection-environment-spec).
  const attachedIds = useCollectionStore(s => s.collections.find(c => c._id === collectionId)?.environmentIds) ?? [];
  const [mode, setMode] = useState<Mode>(() => (attachedIds.length ? 'environment' : 'none'));
  const [envs, setEnvs] = useState<any[]>([]);
  const [envId, setEnvId] = useState(() => attachedIds[0] ?? '');
  const [rows, setRows] = useState<Row[]>([]);
  const [newKey, setNewKey] = useState('');
  const [secretAsk, setSecretAsk] = useState<number | null>(null);
  // R4-MANUAL-SECRET: secret values typed under "Choose values myself" get the same question, on Generate.
  const [secretsAsk, setSecretsAsk] = useState<string[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [sharedLink, setSharedLink] = useState('');
  const [accessCode, setAccessCode] = useState<string | null>(null);
  const [copied, setCopied] = useState('');
  const [links, setLinks] = useState<ShareLinkInfo[]>([]);
  const [used, setUsed] = useState<string[]>([]);
  const [servers, setServers] = useState<ServerRow[]>([]);
  const [defIdx, setDefIdx] = useState(0);
  const [colRequests, setColRequests] = useState<{ _id: string; name: string; url: string }[]>([]);
  const [fixing, setFixing] = useState(false);
  const myRole = useAuthStore(s => s.activeWorkspace?.myRole);
  const isSuperAdmin = useAuthStore(s => s.user?.isSuperAdmin);
  const canEditRequests = !myRole || ['editor', 'owner'].includes(myRole) || !!isSuperAdmin;
  const resultRef = useRef<HTMLTextAreaElement>(null);
  // R4-LIMITED-UI: without Can edit the server refuses who-has-access, the links and creating one: nothing is asked.
  const canEdit = useCanEditCollection(collectionId);
  const canLink = canEdit && myRole !== 'limited';

  const loadLinks = useCallback(async () => {
    if (!canLink) { setLinks([]); return; }
    try {
      const res = await api.get('/share/collection/' + collectionId + '/links');
      setLinks(res.data);
    } catch {
      setLinks([]);
    }
  }, [collectionId, canLink]);
  useEffect(() => { loadLinks(); }, [loadLinks]);
  useEffect(() => { if (canLink) (async () => { try { const r = await api.get('/share/collection/' + collectionId + '/used-variables'); setUsed(Array.isArray(r.data) ? r.data : []); } catch { setUsed([]); } })(); }, [collectionId, canLink]);
  useEffect(() => { if (sharedLink) resultRef.current?.focus(); }, [sharedLink]);
  // The requests, for the Servers section: which use the host variable, which are written with an address.
  useEffect(() => { (async () => { try { const r = await api.get('/collections/' + collectionId + '/requests'); setColRequests(Array.isArray(r.data) ? r.data.map((x: any) => ({ _id: x._id || x.id, name: x.name, url: x.url || '' })) : []); } catch { setColRequests([]); } })(); }, [collectionId]);

  // Only the environments of the workspace the collection is in can be picked.
  useEffect(() => {
    if ((mode !== 'environment' && !servers.length) || envs.length || !workspaceId) return;
    api.get(`/workspaces/${workspaceId}/environments`).then(r => setEnvs(r.data || [])).catch(() => setEnvs([]));
  }, [mode, envs.length, workspaceId, servers.length]);

  const env = envs.find(e => (e._id || e.id) === envId);
  const attachedEnvs = attachedIds.map(id => envs.find(e => (e._id || e.id) === id)).filter(Boolean);
  const otherEnvs = envs.filter(e => !attachedIds.includes(e._id || e.id));
  const envOptions = (label: (e: any) => string) => attachedEnvs.length ? <>
    <optgroup label={`Attached to ${collectionName}`}>{attachedEnvs.map(e => <option key={e._id || e.id} value={e._id || e.id}>{label(e)}</option>)}</optgroup>
    {otherEnvs.length > 0 && <optgroup label="Other environments">{otherEnvs.map(e => <option key={e._id || e.id} value={e._id || e.id}>{label(e)}</option>)}</optgroup>}
  </> : envs.map(e => <option key={e._id || e.id} value={e._id || e.id}>{label(e)}</option>);
  useEffect(() => {
    if (mode === 'none') { setRows([]); return; }
    if (mode === 'custom') { setRows(r => r.filter(x => x.origin === 'own')); return; }
    const vars: any[] = (env?.variables || []).filter((v: any) => v.enabled !== false && v.key);
    setRows(vars.map(v => {
      const secret = v.type === 'secret' || !!v.isSecret || SECRET_NAME_RE.test(v.key);
      const value = String(v.currentValue || v.initialValue || v.value || '');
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
  const sharedSecrets = included.filter(r => r.secret && r.value).map(r => r.key);
  // The caption lists exactly what will be shared: the ticked rows of the environment (R5-SHARE-CAPTION).
  const sharedNames = rows.filter(r => r.origin === 'env' && r.include && r.value).map(r => r.key);
  const withValue = included.filter(r => r.value).length;
  // Same rule as the server's variablesAsked: included variables with no value, plus names the requests use that are not included.
  const notShared = used.filter(n => !included.some(r => r.key === n)).length;
  const fillIn = included.length - withValue + notShared;
  const summary = mode === 'none' ? `No values are shared. The recipient fills in ${used.length ? used.length : 'every variable'}${used.length ? ` (${used.length} not shared)` : ''}.`
    : `Shares ${withValue} value${withValue === 1 ? '' : 's'} · Recipient fills in ${fillIn}${notShared ? ` (${notShared} not shared)` : ''}`;
  const lockedCount = links.filter(l => l.locked).length;
  // Every public link you made, in all workspaces, lives in Settings.
  const seeAll = <button type="button" data-testid="share-see-all-links" onClick={() => { onClose(); window.dispatchEvent(new CustomEvent('open-settings', { detail: { tab: 'shared' } })); }} className="underline text-text-muted hover:text-text focus-visible:ring-2 focus-visible:ring-focus rounded">See all your public links</button>;
  const prod = mode === 'environment' && env && PROD_RE.test(env.name || '');

  // ── Servers ──
  const hostVar = hostVariableOf(colRequests.map(r => r.url));
  const envOf = (id: string) => envs.find(e => (e._id || e.id) === id);
  /** An environment's host variable, as the server reads it when the link is created ('' for a secret or a file). */
  const envAddress = (e: any) => {
    const v = (e?.variables || []).find((x: any) => x.enabled !== false && x.key === hostVar);
    return !v || v.type === 'secret' || v.type === 'file' || v.isSecret ? '' : String(v.currentValue || v.initialValue || v.value || '').trim();
  };
  const addressOf = (s: ServerRow) => (s.envId ? envAddress(envOf(s.envId)) : s.address.trim());
  const editServer = (i: number, p: Partial<ServerRow>) => setServers(list => list.map((x, j) => (j === i ? { ...x, ...p } : x)));
  const pickSource = (i: number, envId: string) => {
    const e = envOf(envId);
    editServer(i, e ? { envId, live: PROD_RE.test(e.name || ''), ...(servers[i].name.trim() ? {} : { name: e.name }) } : { envId: '' });
  };
  const removeServer = (i: number) => { setServers(list => list.filter((_, j) => j !== i)); setDefIdx(d => (d === i ? 0 : d > i ? d - 1 : d)); };
  const serverOk = (s: ServerRow) => !!s.name.trim() && s.name.trim().length <= 40 && ADDRESS_RE.test(addressOf(s));
  const namesDiffer = new Set(servers.map(s => s.name.trim().toLowerCase())).size === servers.length;
  const coverage = serverCoverage(colRequests, hostVar, servers.map(s => ({ name: s.name.trim() || 'this server', address: addressOf(s) })));
  const fixable = coverage.hard.filter(h => h.match);
  const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);
  /** "Use {{baseUrl}} in N requests": the saved requests on a server's address get the host variable instead. */
  const fixRequests = async () => {
    setFixing(true);
    const names: string[] = [];
    for (const { req, match } of fixable) {
      try {
        const res = await api.put('/requests/' + req._id, { url: withHostVariable(req.url, match!.address, hostVar) });
        setColRequests(list => list.map(r => (r._id === req._id ? { ...r, url: res.data?.url ?? r.url } : r)));
        if (res.data) useCollectionStore.getState().applyRequestUpserted(res.data);
        names.push(req.name);
      } catch (err) {
        useToastStore.getState().addToast('error', apiErrorMessage(err, `${req.name} could not be changed`));
      }
    }
    if (names.length) useToastStore.getState().addToast('success', 'Saved in the collection.', undefined, `${names.join(', ')} now ${plural(names.length, 'uses', 'use')} {{${hostVar}}}`);
    setFixing(false);
  };

  const handleShare = async (confirmed: string[] = []) => {
    const unconfirmed = rows.filter(r => r.include && r.secret && r.value && !r.secretOk && !confirmed.includes(r.key)).map(r => r.key);
    if (unconfirmed.length) { setSecretsAsk(unconfirmed); return; }
    try {
      setLoading(true);
      setError('');
      const secretKeys = rows.filter(r => r.include && r.secret && r.value).map(r => r.key);
      const body: any = { expiresInDays, accessCode: requireCode ? (ownCode ? { code: ownCode } : { enabled: true }) : { enabled: false } };
      if (label.trim()) body.label = label.trim();
      if (!showName) body.showName = false;
      if (servers.length) {
        body.servers = {
          hostVariable: hostVar,
          items: servers.map((s, i) => ({ name: s.name.trim(), ...(s.envId ? { environmentId: s.envId } : { address: s.address.trim() }), live: s.live, default: i === defIdx })),
        };
      }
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

  const copy = async (what: 'link' | 'code', text: string) => {
    if (!(await copyText(text))) return;
    setCopied(what);
    setTimeout(() => setCopied(''), 2000);
  };

  const valid = (mode !== 'environment' || !!envId) && (!ownCode || (ownCode.length >= 4 && ownCode.length <= 12)) && servers.every(serverOk) && namesDiffer;

  const hint = requireCode
    ? 'People need the link and a code to open it. After 3 wrong codes, that visitor waits before trying again; the link keeps working for everyone else.'
    : 'Anyone who has the link can open it. Use this only for collections with nothing private.';

  return (
    <ModalOverlay data-testid="share-link-modal" className="max-sm:!p-0 max-sm:!items-stretch">
      <div role="dialog" data-testid="share-dialog" aria-modal="true" aria-label={`Share ${collectionName}`} className="bg-background text-text border border-border rounded-lg shadow-2xl w-[560px] max-w-[95vw] max-h-[92dvh] flex flex-col overflow-hidden max-sm:w-full max-sm:max-w-none max-sm:h-dvh max-sm:max-h-none max-sm:rounded-none">
        <div className="flex items-center justify-between gap-3 p-4 sm:px-6 pb-2">
          <h2 className="text-base font-semibold truncate min-w-0" title={collectionName}>Share “<bdi>{collectionName}</bdi>”</h2>
          <button aria-label="Close" onClick={onClose} className="p-1 pointer-coarse:p-3 hover:bg-surface rounded text-text-muted hover:text-text outline-none focus-visible:ring-2 focus-visible:ring-focus">
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-4 sm:px-6 pb-4">
        {!sharedLink && (
          <Tabs ariaLabel="Share sections" value={section} onChange={(id) => setSection(id as 'people' | 'link')} className="mb-3"
            items={[
              { id: 'people', label: 'People', testId: 'share-tab-people', domId: 'share-tab-people', controls: 'share-section' },
              { id: 'link', label: 'Public link', testId: 'share-tab-link', domId: 'share-tab-link', controls: 'share-section' },
            ]} />
        )}

        {!sharedLink && section === 'people' && (
          <div role="tabpanel" id="share-section" aria-labelledby="share-tab-people">{canEdit
            ? <CollectionPeopleTab collectionId={collectionId} onLeave={onClose} />
            : <p data-testid="share-people-viewonly" role="note" className="text-sm text-text-muted py-4">Only people who can edit “<bdi>{collectionName}</bdi>” see who has access.</p>}</div>
        )}

        {!sharedLink && section === 'link' && !canLink && (
          <p data-testid="share-link-viewonly" role="note" className="text-sm text-text-muted py-4">{canEdit
            ? 'Only full workspace members who can edit it can create public links.'
            : `Only people who can edit “${collectionName}” can create public links.`}</p>
        )}

        {!sharedLink && section === 'link' && canLink && (
          <Tabs ariaLabel="Share link sections" value={tab} onChange={(id) => setTab(id as 'create' | 'active')} className="mb-3"
            items={[
              { id: 'create', label: 'New link', testId: 'share-tab-create', domId: 'share-tab-create', controls: 'share-panel' },
              { id: 'active', label: 'Active links', badge: lockedCount ? <span data-testid="share-active-locked" className="text-delete">{lockedCount} locked</span> : (links.length || undefined), testId: 'share-tab-active', domId: 'share-tab-active', controls: 'share-panel' },
            ]} />
        )}

        {!sharedLink && section === 'link' && canLink && tab === 'create' && (
          <div role="tabpanel" id="share-panel" aria-labelledby="share-tab-create" className="space-y-3">
            <p className="text-sm text-text-muted">
              A page where {requireCode ? 'anyone with the link and its code' : 'anyone with the link'} can view and send these requests. They cannot change your collection.
            </p>

            <fieldset>
              <legend className="block text-sm font-medium mb-1">Expires in</legend>
              <div className="flex flex-wrap items-center gap-2" role="radiogroup">
                {EXPIRY.map(o => (
                  <label key={o.days} className="flex items-center gap-2 text-sm border border-border rounded px-3 py-1.5 pointer-coarse:min-h-11 cursor-pointer has-[:checked]:border-primary has-[:checked]:bg-primary/5">
                    <input type="radio" name="share-expiry" data-testid={`share-expiry-${o.days}`} checked={expiresInDays === o.days} onChange={() => setExpiresInDays(o.days)} className="accent-primary" />
                    {o.label}
                  </label>
                ))}
                <span className="text-xs text-text-muted" aria-live="polite">Ends on {endDate(expiresInDays)}</span>
              </div>
            </fieldset>

            <div className="space-y-2">
              <label className="flex items-start gap-2 text-sm pointer-coarse:min-h-11">
                <input type="checkbox" data-testid="share-link-require-code" checked={requireCode} onChange={e => setRequireCode(e.target.checked)} className="accent-primary mt-0.5" />
                <span>Require an access code
                  <span data-testid="share-code-hint" className={'block text-xs ' + (requireCode ? 'text-text-muted' : 'text-delete')}>{hint}</span>
                </span>
              </label>
              {requireCode && (
                <details>
                  <summary className="text-xs text-text-muted cursor-pointer">Choose the code yourself (otherwise a random 6-digit code)</summary>
                  <label htmlFor="share-own-code" className="block text-xs text-text-muted mt-1 mb-1">Your code (4 to 12 characters)</label>
                  <input id="share-own-code" data-testid="share-link-code-input" value={ownCode} maxLength={12} autoComplete="off" onChange={e => setOwnCode(e.target.value)} className={field + ' font-mono'} aria-invalid={!!ownCode && ownCode.length < 4} />
                  {!!ownCode && ownCode.length < 4 && <p role="alert" data-testid="share-code-reason" className="text-xs text-delete mt-1">Use at least 4 characters.</p>}
                </details>
              )}
            </div>

            <fieldset>
              <legend className="block text-sm font-medium mb-1">Variable values</legend>
              <div className="flex flex-wrap gap-2" role="radiogroup">
                {([['none', "Don't share any values", 'The recipient fills in every variable.'], ['environment', 'Copy from an environment', 'Pick one of your environments and choose which values to include.'], ['custom', 'Choose values myself', 'Type the variable names and values to share.']] as [Mode, string, string][]).map(([m, t, hint]) => (
                  <label key={m} className="flex items-start gap-2 text-sm border border-border rounded px-3 py-1.5 pointer-coarse:min-h-11 cursor-pointer has-[:checked]:border-primary has-[:checked]:bg-primary/5">
                    <input type="radio" name="share-var-mode" data-testid={`share-vars-${m}`} checked={mode === m} onChange={() => setMode(m)} className="accent-primary mt-1" />
                    <span><span className="block">{t}</span><span className="block text-xs text-text-muted">{hint}</span></span>
                  </label>
                ))}
              </div>
              {mode === 'environment' && (
                <div className="mt-2" data-testid="share-values-env">
                  <label htmlFor="share-env" className="block text-xs text-text-muted mb-1">Environment</label>
                  <select id="share-env" data-testid="share-env-select" value={envId} onChange={e => setEnvId(e.target.value)} className={field}>
                    <option value="">Choose an environment…</option>
                    {envOptions(e => e.name)}
                  </select>
                  {env && attachedIds.includes(envId) && <p data-testid="share-values-caption" className="text-xs text-text-muted mt-1">
                    <bdi>{env.name}</bdi> is attached to <bdi>{collectionName}</bdi>.{sharedNames.length ? <> Shares <span className="font-mono" translate="no">{sharedNames.join(', ')}</span>.</> : ''} Secret values are left out unless you tick them.
                  </p>}
                  {prod && <p role="note" data-testid="share-prod-warning" className="text-xs text-delete mt-1">“<bdi>{env.name}</bdi>” looks like a production environment. Check each value before you share it.</p>}
                </div>
              )}
              {mode !== 'none' && (
                <div className="mt-2 space-y-1.5" data-testid="share-vars-table">
                  {rows.map((r, i) => (
                    <div key={r.key} className="border border-border rounded p-1.5 flex flex-wrap items-center gap-2" data-testid="share-var-row">
                      <label className="flex items-center gap-2 text-sm font-mono min-w-0 pointer-coarse:min-h-11" translate="no">
                        <input type="checkbox" className="accent-primary" data-testid={`share-var-include-${r.key}`} checked={r.include} onChange={e => toggle(i, e.target.checked)} />
                        <span className="truncate" title={r.key}>{r.key}</span>
                        {r.secret && <span className="text-xs text-delete font-sans">secret</span>}
                      </label>
                      <input aria-label={`Value for ${r.key}`} data-testid={`share-var-value-${r.key}`} type={r.secret ? 'password' : 'text'} autoComplete="off" spellCheck={false}
                        value={r.value} disabled={!r.include} onChange={e => patch(i, { value: e.target.value })}
                        placeholder={r.include ? 'Left blank: recipient fills it in' : 'Left out'} className={field + ' font-mono flex-1 min-w-[10rem]'} />
                    </div>
                  ))}
                  {mode === 'environment' && envId && rows.length === 0 && <p className="text-xs text-text-muted">This environment has no variables.</p>}
                  <div className="flex gap-2">
                    <input aria-label="Add a variable the recipient fills in" data-testid="share-var-new" value={newKey} onChange={e => setNewKey(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addRow(); } }} placeholder="Add a variable name" className={field + ' font-mono'} />
                    <button type="button" onClick={addRow} aria-label="Add variable" className="px-3 border border-border rounded hover:bg-surface pointer-coarse:min-h-11 pointer-coarse:min-w-11 focus-visible:ring-2 focus-visible:ring-focus"><Plus size={16} aria-hidden="true" /></button>
                  </div>
                </div>
              )}
              <p data-testid="share-vars-summary" role="status" aria-live="polite" className="text-xs text-text-muted mt-2">{summary}</p>
            </fieldset>

            <fieldset data-testid="dlg-servers">
              <legend className="block text-sm font-medium mb-1">Servers <span className="text-text-muted font-normal">(optional)</span></legend>
              <p className="text-xs text-text-muted mb-2">{servers.length
                ? 'The visitor chooses one of these on the page.'
                : `Add servers to let the visitor choose where requests go, e.g. Test and Production. Without servers, ${hostVar} is a variable like the others.`}</p>
              <div className="space-y-1.5">
                {servers.map((s, i) => {
                  const e = s.envId ? envOf(s.envId) : null;
                  const address = addressOf(s);
                  // Why "Create link" is off, said at the row that keeps it off.
                  const name = s.name.trim().toLowerCase();
                  const reason = !name ? 'Each server needs a name.'
                    : servers.slice(0, i).some(o => o.name.trim().toLowerCase() === name) ? 'Two servers have the same name.'
                    : !ADDRESS_RE.test(address) ? 'This is not a valid address.' : '';
                  return (
                    <div key={i} data-testid="dlg-server-row" className="border border-border rounded p-1.5 space-y-1.5">
                      <div className="flex flex-wrap gap-2">
                        <input aria-label="Server name" data-testid={`dlg-server-name-${i}`} dir="auto" value={s.name} maxLength={40} placeholder="Name, e.g. Test"
                          onChange={ev => editServer(i, { name: ev.target.value, ...(PROD_RE.test(ev.target.value) ? { live: true } : {}) })}
                          aria-invalid={!s.name.trim() || !namesDiffer} className={field + ' flex-1 min-w-[8rem]'} />
                        <select aria-label="Where the address comes from" data-testid={`dlg-server-src-${i}`} value={s.envId} onChange={ev => pickSource(i, ev.target.value)} className={field + ' flex-1 min-w-[10rem]'}>
                          <option value="">Type an address</option>
                          {envOptions(x => `From environment: ${x.name}`)}
                        </select>
                      </div>
                      <input aria-label="Address" data-testid={`dlg-server-value-${i}`} value={address} readOnly={!!s.envId} placeholder="https://api.example.com" autoComplete="off" spellCheck={false}
                        onChange={ev => editServer(i, { address: ev.target.value })} aria-invalid={!!address && !ADDRESS_RE.test(address)}
                        className={field + ' font-mono' + (s.envId ? ' bg-surface' : '')} />
                      {e && <p className="text-xs text-text-muted">{address ? `${hostVar} of ${e.name}, as it is when you create the link.` : `${e.name} has no ${hostVar} to use as the address. Type the address instead.`}</p>}
                      {reason && <p role="alert" data-testid={`dlg-server-reason-${i}`} className="text-xs text-delete">{reason}</p>}
                      <div className="flex flex-wrap items-center gap-3 text-sm">
                        <label className="flex items-center gap-1.5 pointer-coarse:min-h-11"><input type="radio" name="dlg-server-default" data-testid={`dlg-server-default-${i}`} checked={defIdx === i} onChange={() => setDefIdx(i)} className="accent-primary" /> Default</label>
                        <label className="flex items-center gap-1.5 pointer-coarse:min-h-11" title="Visitors are asked before a request that can change data is sent here."><input type="checkbox" data-testid={`dlg-server-live-${i}`} checked={s.live} onChange={ev => editServer(i, { live: ev.target.checked })} className="accent-primary" /> Live: ask before changing data</label>
                        <button type="button" data-testid={`dlg-server-remove-${i}`} onClick={() => removeServer(i)} aria-label={`Remove ${s.name.trim() || 'server'}`} title="Remove server" className="ml-auto p-1 pointer-coarse:p-3 rounded text-text-muted hover:text-text hover:bg-surface focus-visible:ring-2 focus-visible:ring-focus"><X size={16} aria-hidden="true" /></button>
                      </div>
                    </div>
                  );
                })}
              </div>
              {servers.length < 3
                ? <button type="button" data-testid="dlg-server-add" onClick={() => setServers(list => [...list, { name: '', address: '', envId: '', live: false }])} className="mt-2 inline-flex items-center gap-1 px-3 py-1.5 pointer-coarse:min-h-11 border border-border rounded text-sm hover:bg-surface focus-visible:ring-2 focus-visible:ring-focus"><Plus size={14} aria-hidden="true" /> Add a server</button>
                : <p data-testid="dlg-server-max" className="text-xs text-text-muted mt-2">Up to 3 servers.</p>}
              {servers.length === 1 && <p className="text-xs text-text-muted mt-1">With one server, the page shows its address and no choice.</p>}
              {servers.length > 0 && <p data-testid="dlg-server-coverage" className="text-xs text-text-muted mt-2">Each server sets <span className="font-mono">{`{{${hostVar}}}`}</span>. It changes {coverage.uses} of {coverage.total} requests.</p>}
              {servers.length > 0 && coverage.hard.length > 0 && (
                <div role="note" data-testid="dlg-server-hardcoded" className="mt-2 rounded border border-warning bg-warning-subtle text-warning px-3 py-2 text-xs space-y-1">
                  <p className="font-medium">{coverage.hard.length === 1 ? '1 request doesn’t' : `${coverage.hard.length} requests don’t`} use {`{{${hostVar}}}`}, so the server choice won’t change {plural(coverage.hard.length, 'it', 'them')}:</p>
                  <ul className="space-y-0.5">
                    {coverage.hard.map(({ req, match }) => <li key={req._id}><span dir="auto">{req.name}</span> · <span className="font-mono break-all">{req.url}</span>{match && <span className="text-text-muted"> (same address as {match.name})</span>}</li>)}
                  </ul>
                  {fixable.length > 0 && (canEditRequests
                    ? <p className="flex flex-wrap items-center gap-2"><button type="button" data-testid="dlg-server-fix" disabled={fixing} onClick={fixRequests} className="px-3 py-1.5 pointer-coarse:min-h-11 border border-border rounded bg-background text-text hover:bg-surface disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-focus">Use {`{{${hostVar}}}`} in {fixable.length} {plural(fixable.length, 'request', 'requests')}</button><span className="text-text-muted">Changes the saved {plural(fixable.length, 'request', 'requests')} in this collection.</span></p>
                    : <p data-testid="dlg-server-fix-viewer" className="text-text-muted">Only editors can change requests. Ask one to use {`{{${hostVar}}}`} there.</p>)}
                </div>
              )}
            </fieldset>

            <div>
              <label htmlFor="share-label" className="block text-sm font-medium mb-1">Note for the recipient <span className="text-text-muted font-normal">(optional, visible to recipients on the page and in your list)</span></label>
              <input id="share-label" data-testid="share-label" dir="auto" value={label} maxLength={120} onChange={e => setLabel(e.target.value)} className={field} placeholder="e.g. Signup flow for the Acme QA team. Use your test phone number." />
              <label className="flex items-center gap-2 text-sm mt-2 pointer-coarse:min-h-11">
                <input type="checkbox" data-testid="share-show-name" checked={showName} onChange={e => setShowName(e.target.checked)} className="accent-primary" />
                Show my name on the page (“Shared by …”)
              </label>
            </div>

            <p data-testid="share-snapshots-notice" role="note" className="text-xs text-text-muted">Saved responses of these requests are published too, as they were saved: status, headers and body (credential headers and password / token values are masked).</p>
            <details>
              <summary className="text-xs text-text-muted cursor-pointer">What’s shared?</summary>
              <p data-testid="share-link-exposure" className="text-xs text-text-muted mt-1">
                Shared: request names, methods, URLs, descriptions, bodies, params and headers (a header or auth value is kept only when it is a {'{{variable}}'}). Not shared: auth credentials, scripts, secret-looking values and environment values you do not choose above.{sharedSecrets.length > 0 && <> Secret values you chose to share: <span className="font-mono">{sharedSecrets.join(', ')}</span>.</>} The link expires automatically and you can revoke it at any time. The collection stays live; variable values are frozen when you create the link.
              </p>
            </details>
          </div>
        )}

        {!sharedLink && section === 'link' && canLink && tab === 'active' && (
          <div role="tabpanel" id="share-panel" aria-labelledby="share-tab-active" data-testid="share-link-existing">
            {links.length === 0
              ? <p className="text-sm text-text-muted text-center py-6">No active links for this collection.</p>
              : <ShareLinksTable links={links} prefix="share-link-existing" onChanged={loadLinks} collectionName={collectionName} />}
            <p className="mt-3 text-sm">{seeAll}</p>
          </div>
        )}

        {sharedLink && (
          <div className="space-y-4">
            <p role="status" className="text-sm text-success">Public link created. Copy it to share.</p>
            <div className="flex gap-2">
              {/* A wrapping box, not a one-line input: on a phone the start of a long link was scrolled out of sight. */}
              <textarea
                ref={resultRef}
                data-testid="share-link-result"
                readOnly
                rows={3}
                aria-label="Public link"
                onFocus={e => e.currentTarget.select()}
                value={sharedLink}
                className="flex-1 min-w-0 p-2 border border-border rounded bg-surface text-text font-mono text-xs break-all resize-none outline-none focus-visible:ring-2 focus-visible:ring-focus"
              />
              <button
                onClick={() => copy('link', sharedLink)}
                aria-label={copied === 'link' ? 'Link copied' : 'Copy link'}
                title={copied === 'link' ? 'Copied' : 'Copy link'}
                className="bg-background border border-border hover:bg-surface text-text p-2 pointer-coarse:min-h-11 pointer-coarse:min-w-11 rounded flex items-center justify-center outline-none focus-visible:ring-2 focus-visible:ring-focus"
              >
                {copied === 'link' ? <Check size={18} className="text-success" aria-hidden="true" /> : <Copy size={18} aria-hidden="true" />}
                <span role="status" className="sr-only">{copied ? 'Copied' : ''}</span>
              </button>
            </div>
            {accessCode ? (
              <div className="border border-primary/40 bg-primary/5 rounded p-3">
                <div className="text-sm font-medium mb-1">Access code</div>
                <div className="flex items-center gap-2">
                  <span data-testid="share-link-code" className="font-mono text-lg tracking-widest select-all">{accessCode}</span>
                  <button onClick={() => copy('code', accessCode)} aria-label={copied === 'code' ? 'Code copied' : 'Copy code'} className="p-2 pointer-coarse:min-h-11 pointer-coarse:min-w-11 border border-border rounded hover:bg-surface focus-visible:ring-2 focus-visible:ring-focus">
                    {copied === 'code' ? <Check size={16} className="text-success" aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
                  </button>
                </div>
                <p className="text-xs text-text-muted mt-2">Shown once. Send it through a different channel than the link. If you lose it, use “New code” in Active links.</p>
              </div>
            ) : <p className="text-xs text-text-muted">No access code: anyone with the link can open it.</p>}
            <p className="text-xs text-text-muted">
              Made a mistake?{' '}
              <button type="button" data-testid="share-result-active-links" onClick={() => { setSharedLink(''); setAccessCode(null); setTab('active'); loadLinks(); }} className="underline hover:text-text focus-visible:ring-2 focus-visible:ring-focus rounded">Revoke it in Active links.</button>
            </p>
          </div>
        )}
        </div>

        {!sharedLink && section === 'people' && (
          <div className="border-t border-border p-3 sm:px-6 flex justify-end">
            <button data-testid="share-done" onClick={onClose} className="bg-primary-strong text-white px-4 py-2 pointer-coarse:min-h-11 rounded text-sm font-medium hover:bg-primary/90 outline-none focus-visible:ring-2 focus-visible:ring-focus">{canEdit ? 'Done' : 'Close'}</button>
          </div>
        )}
        {!sharedLink && section === 'link' && canLink && tab === 'create' && (
          <div className="border-t border-border p-3 sm:px-6 flex items-center justify-end gap-2">
            {error ? <div role="alert" className="text-danger text-sm mr-auto">{error}</div> : <span className="mr-auto text-sm">{seeAll}</span>}
            <button onClick={onClose} className="px-4 py-2 pointer-coarse:min-h-11 hover:bg-surface rounded text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-focus">Cancel</button>
            <button
              data-testid="share-link-generate-btn"
              onClick={() => handleShare()}
              disabled={loading || !valid}
              className="bg-primary-strong text-white px-4 py-2 pointer-coarse:min-h-11 rounded text-sm font-medium hover:bg-primary/90 disabled:opacity-50 outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:ring-offset-background"
            >
              {loading ? 'Creating…' : 'Create link'}
            </button>
          </div>
        )}
        {!sharedLink && section === 'link' && canLink && tab === 'active' && (
          <div className="border-t border-border p-3 sm:px-6 flex justify-end">
            <button onClick={onClose} className="px-4 py-2 pointer-coarse:min-h-11 hover:bg-surface rounded text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-focus">Close</button>
          </div>
        )}
        {sharedLink && (
          <div className="border-t border-border p-3 sm:px-6 flex justify-end">
            <button onClick={onClose} className="bg-primary-strong text-white px-4 py-2 pointer-coarse:min-h-11 rounded text-sm font-medium hover:bg-primary/90 outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:ring-offset-background">
              Done
            </button>
          </div>
        )}
      </div>
      {secretAsk !== null && (
        <ConfirmModal
          title="Share a secret value?"
          message={<>“<bdi className="font-semibold text-text">{rows[secretAsk]?.key}</bdi>” looks like a secret. Anyone who has this link can read its value, even where the page shows it as hidden, until the link is revoked or expires. It is stored encrypted and deleted with the link.</>}
          confirmLabel="Share this value"
          onConfirm={() => { patch(secretAsk, { include: true, secretOk: true }); setSecretAsk(null); }}
          onCancel={() => setSecretAsk(null)}
        />
      )}
      {secretsAsk && (
        <ConfirmModal
          title={secretsAsk.length === 1 ? 'Share a secret value?' : `Share ${secretsAsk.length} secret values?`}
          message={<><bdi className="font-semibold text-text">{secretsAsk.join(', ')}</bdi> {secretsAsk.length === 1 ? 'looks like a secret' : 'look like secrets'}. Anyone who has this link can read {secretsAsk.length === 1 ? 'its value' : 'their values'}, even where the page shows {secretsAsk.length === 1 ? 'it' : 'them'} as hidden, until the link is revoked or expires. {secretsAsk.length === 1 ? 'It is' : 'They are'} stored encrypted and deleted with the link.</>}
          confirmLabel={secretsAsk.length === 1 ? 'Share this value' : 'Share these values'}
          onConfirm={() => { const keys = secretsAsk; setSecretsAsk(null); setRows(rs => rs.map(r => (keys.includes(r.key) ? { ...r, secretOk: true } : r))); void handleShare(keys); }}
          onCancel={() => setSecretsAsk(null)}
        />
      )}
    </ModalOverlay>
  );
}
