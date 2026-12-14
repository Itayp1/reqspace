import { useState, useRef, useEffect } from 'react';
import { ModalOverlay } from '../common/ModalOverlay';
import { X, ArrowRight } from 'lucide-react';
import { Button } from '../ui/Button';
import { useEscape } from '../../hooks/useEscape';
import api from '../../api/axios';
import { useAuthStore } from '../../store/authStore';
import { useCollectionStore } from '../../store/collectionStore';
import { useEnvironmentStore } from '../../store/environmentStore';
import { valuesToCreate, type MissingVariable } from '../../utils/missingVariables';

type Scope = 'profile' | 'environment' | 'global' | 'collection';
interface Row { scope: Scope; envId: string; value: string; secret: boolean }

const SCOPE_LABEL: Record<Scope, string> = { profile: 'Personal', environment: 'Environment', global: 'Global', collection: 'Collection' };
const SCOPES: Scope[] = ['profile', 'environment', 'collection', 'global'];

interface WorkspaceProps {
  mode?: 'workspace';
  missing: MissingVariable[];
  /** Every variable the send/run uses: an environment that lacks one the active environment supplies is not offered as a switch. */
  used?: string[];
  collectionId: string;
  /** What the dialog leads to: a Send (default) or a Run in the runner. */
  action?: 'send' | 'run';
  onCreated: () => void;
  onRunAnyway: () => void;
  onCancel: () => void;
}
interface PublicProps {
  mode: 'public';
  missing: MissingVariable[];
  /** Name of the request being sent, for the title. */
  requestName?: string;
  /** The typed values. The page keeps them in sessionStorage for this tab; nothing is sent to the server. */
  onSave: (values: Record<string, string>) => void;
  onRunAnyway: () => void;
  onCancel: () => void;
}


/** `mode="public"` is the share page: no scopes, environments or server writes, just values for this tab. */
export function MissingVariablesModal(props: WorkspaceProps | PublicProps) {
  return props.mode === 'public' ? <PublicMissingVariables {...props} /> : <WorkspaceMissingVariables {...props} />;
}

function PublicMissingVariables({ missing, requestName, onSave, onRunAnyway, onCancel }: PublicProps) {
  // The list is fixed for the life of the dialog: every variable the request uses, empty ones first.
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(missing.map(m => [m.name, m.value ?? ''])));
  const [show, setShow] = useState<Record<string, boolean>>({});
  useEscape(onCancel);
  const secretish = (n: string) => /key|token|secret|password|auth/i.test(n);
  const empty = missing.filter(m => !m.value);
  const firstEmpty = empty[0]?.name;
  // The overlay takes focus on mount; move it to the first empty field right after.
  useEffect(() => { if (firstEmpty) { const t = setTimeout(() => document.getElementById(`pub-mv-${firstEmpty}`)?.focus(), 0); return () => clearTimeout(t); } }, [firstEmpty]);
  // Only what the user changed is kept for this tab; the link's own values stay the link's.
  const changed = Object.fromEntries(missing.filter(m => values[m.name] !== '' && values[m.name] !== (m.value ?? '')).map(m => [m.name, values[m.name]]));
  const filled = missing.filter(m => !!m.value);
  const renderRow = (m: MissingVariable) => (
    <div key={m.name} data-testid={`missing-var-${m.name}`}>
    <label htmlFor={`pub-mv-${m.name}`} className="block text-sm font-mono mb-1" translate="no">{m.name}{m.value ? <span className="font-sans text-xs text-text-muted"> · {m.from === 'you' ? 'your value' : 'from the link'}</span> : null}</label>
    <div className="flex gap-2">
      <input id={`pub-mv-${m.name}`} data-testid={`missing-var-value-${m.name}`} autoFocus={m.name === firstEmpty} type={secretish(m.name) && !show[m.name] ? 'password' : 'text'} autoComplete="off" data-1p-ignore data-lpignore="true" spellCheck={false}
        value={values[m.name] ?? ''} onChange={e => setValues(v => ({ ...v, [m.name]: e.target.value }))}
        className="w-full p-2 pointer-coarse:min-h-11 border border-border rounded bg-surface font-mono" />
      {secretish(m.name) && <button type="button" aria-label={`${show[m.name] ? 'Hide' : 'Show'} value of ${m.name}`} onClick={() => setShow(s => ({ ...s, [m.name]: !s[m.name] }))} className="px-2 text-sm underline pointer-coarse:min-h-11">{show[m.name] ? 'Hide' : 'Show'}</button>}
    </div>
    <p className="text-xs text-text-muted mt-1">Used in {m.usedIn.join(', ')}</p>
            </div>
  );
  const title = `Fill in ${empty.length} value${empty.length === 1 ? '' : 's'}${requestName ? ` to send “${requestName}”` : ''}`;
  return (
    <ModalOverlay className="max-sm:!p-0 max-sm:!items-stretch">
      <div role="dialog" aria-modal="true" aria-labelledby="missing-vars-title" aria-describedby="missing-vars-sub" data-testid="missing-variables-modal" data-mode="public"
        className="bg-background rounded-lg shadow-xl w-full max-w-[560px] max-h-full flex flex-col border border-border max-sm:h-dvh max-sm:max-w-none max-sm:rounded-none">
        <div className="flex items-center justify-between p-4 border-b border-border">
          <div>
            <h2 id="missing-vars-title" className="text-lg font-bold">{title}</h2>
            <p id="missing-vars-sub" className="text-sm text-text-muted">Values are kept in this browser tab only and never sent to reqSpace.</p>
          </div>
          <button type="button" onClick={onCancel} aria-label="Close" className="p-1 pointer-coarse:p-3 hover:bg-hover rounded focus-visible:ring-2 focus-visible:ring-primary"><X className="w-5 h-5" aria-hidden="true" /></button>
        </div>
        <form className="p-4 overflow-y-auto space-y-3" onSubmit={e => { e.preventDefault(); onSave(changed); }}>
          {empty.map(renderRow)}
          {filled.length > 0 && (
            <details data-testid="missing-vars-filled" className="border border-border rounded">
              <summary className="cursor-pointer p-2 text-sm text-text-muted">{filled.every(m => m.from !== 'you') ? 'Values from the link' : 'Values already set'} ({filled.length}) — change</summary>
              <div className="p-2 space-y-3">{filled.map(renderRow)}</div>
            </details>
          )}
          <div className="flex justify-end gap-2 pt-2 max-sm:flex-wrap">
            <Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button>
            <Button type="button" variant="secondary" data-testid="missing-variables-skip" onClick={onRunAnyway} title="Requests that use these values will send them empty.">Send with blanks</Button>
            <Button type="submit" variant="primary" data-testid="missing-variables-save">Send</Button>
          </div>
        </form>
      </div>
    </ModalOverlay>
  );
}

function WorkspaceMissingVariables({ missing, used = [], collectionId, action = 'send', onCreated, onRunAnyway, onCancel }: WorkspaceProps) {
  const canWrite = ['editor', 'owner'].includes(useAuthStore(s => s.activeWorkspace?.myRole) || '');
  const activeEnvironmentId = useEnvironmentStore(s => s.activeEnvironmentId);
  const environments = useEnvironmentStore(s => s.environments);
  const defaultEnvId = activeEnvironmentId || environments[0]?._id || '';
  const collection = useCollectionStore(s => s.collections.find(c => c._id === collectionId));
  const attachedIds = collection?.environmentIds ?? [];
  // A secret whose value this person can't see (viewers, limited members): the server sends it blank.
  const hiddenSecrets = missing.map(m => ({ name: m.name, env: environments.find(e => e.variables?.some((v: any) => v.key === m.name && v.type === 'secret' && v.enabled !== false && !v.initialValue && !v.currentValue && !v.value)) }))
    .filter((x): x is { name: string; env: NonNullable<typeof x.env> } => !!x.env);
  // Personal is per-user, so it is the only scope a viewer may change.
  const disabledReason = (s: Scope): string | null => {
    if (s === 'profile') return null;
    if (!canWrite) return 'view-only access';
    if (s === 'collection' && !collectionId) return 'request is not in a collection';
    if (s === 'environment' && !environments.length) return 'no environments';
    return null;
  };

  // Other (inactive) environments ranked by how many of the missing variables they define (ties keep sidebar order).
  const ranked = environments
    .filter(e => e._id !== activeEnvironmentId)
    .map(e => ({ env: e, names: missing.map(m => m.name).filter(n => e.variables?.some((v: any) => v.key === n && v.enabled !== false)) }))
    .filter(x => x.names.length > 0)
    // Environments attached to the collection come first among those that cover as many (collection-environment-spec).
    .sort((x, y) => y.names.length - x.names.length || Number(attachedIds.includes(y.env._id)) - Number(attachedIds.includes(x.env._id)));
  // Names the active environment supplies that nothing else would after a switch (globals, the collection and
  // Personal stay in effect). An environment that lacks one is not switched to: its values are copied instead.
  const has = (vars: any[] | undefined, n: string) => !!vars?.some((v: any) => v.key === n && v.enabled !== false);
  const st = useEnvironmentStore.getState();
  const colVars = useCollectionStore.getState().collections.find(c => c._id === collectionId)?.variables;
  const activeVars = environments.find(e => e._id === activeEnvironmentId)?.variables;
  const lostBy = (e: any) => used.filter(n => has(activeVars, n) && !has(e.variables, n)
    && !has(st.globalEnvironment?.variables, n) && !has(colVars, n) && !has(st.userProfileVariables, n));
  const best = ranked[0];
  const others = ranked.slice(1);
  const bestLost = best ? lostBy(best.env) : [];
  const activate = async (envId: string) => {
    const e = environments.find(x => x._id === envId)!;
    if (!lostBy(e).length) { useEnvironmentStore.getState().setActiveEnvironmentId(envId); onCreated(); return; }
    // Copy the values it defines into the active environment (Personal for a viewer), keeping the active one.
    const scope: Scope = canWrite && activeEnvironmentId ? 'environment' : 'profile';
    const items: [string, Row][] = missing.filter(m => has(e.variables, m.name)).map(m => {
      const v: any = e.variables.find((x: any) => x.key === m.name && x.enabled !== false);
      return [m.name, { scope, envId: activeEnvironmentId || '', value: String(v.currentValue ?? v.initialValue ?? v.value ?? ''), secret: v.type === 'secret' }];
    });
    setBusy(true);
    try { await saveScope(scope, items); setBusy(false); onCreated(); }
    catch { setBusy(false); setFormOpen(true); setError(`Couldn't copy the values from ${e.name}. Try again or create them yourself.`); }
  };
  const activeEnvName = environments.find(e => e._id === activeEnvironmentId)?.name;
  const [formOpen, setFormOpen] = useState(!best);
  // Without a recommendation the form is the only thing to do, so it is never collapsible.
  const Wrap: any = best ? 'details' : 'div';

  const [rows, setRows] = useState<Record<string, Row>>(() => Object.fromEntries(missing.map(m => [
    m.name, { scope: 'profile' as Scope, envId: defaultEnvId, value: '', secret: /key|token|secret|password|auth/i.test(m.name) },
  ])));
  const [show, setShow] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [failed, setFailed] = useState<Set<string>>(new Set());
  const done = useRef(new Set<string>()); // saved on an earlier attempt; a retry must not add them twice

  useEscape(busy ? undefined : onCancel);

  const patch = (name: string, p: Partial<Row>) => setRows(r => ({ ...r, [name]: { ...r[name], ...p } }));

  const saveScope = async (scope: Scope, items: [string, Row][]) => {
    const env = useEnvironmentStore.getState();
    const envVar = ([k, r]: [string, Row]) => ({ key: k, initialValue: r.value, currentValue: r.value, type: r.secret ? 'secret' : 'default', enabled: true });
    if (scope === 'profile') {
      const vars = [...env.userProfileVariables, ...items.map(([k, r]) => ({ key: k, value: r.value, type: r.secret ? 'secret' as const : 'default' as const, enabled: true }))];
      const res = await api.put('/user-profile-variables', { variables: vars });
      env.setUserProfileVariables(res.data.variables || vars);
    } else if (scope === 'environment') {
      for (const id of new Set(items.map(([, r]) => r.envId))) {
        const cur = env.environments.find(e => e._id === id)!;
        const res = await api.put(`/environments/${cur._id}`, { name: cur.name, variables: [...cur.variables, ...items.filter(([, r]) => r.envId === id).map(envVar)] });
        env.applyEnvironmentUpserted(res.data);
      }
    } else if (scope === 'global') {
      const workspaceId = useAuthStore.getState().activeWorkspace!._id;
      const res = await api.put(`/workspaces/${workspaceId}/global-environment`, { variables: [...(env.globalEnvironment?.variables || []), ...items.map(envVar)] });
      env.setGlobalEnvironment({ ...res.data, isGlobal: true });
    } else {
      const { collections, setCollections } = useCollectionStore.getState();
      const cur = collections.find(c => c._id === collectionId)!;
      const res = await api.put(`/collections/${collectionId}`, { variables: [...(cur.variables || []), ...items.map(([k, r]) => ({ key: k, value: r.value, enabled: true }))] });
      setCollections(collections.map(c => (c._id === collectionId ? { ...c, variables: res.data.variables } : c)));
    }
  };

  const create = async () => {
    setBusy(true);
    setError('');
    const bad = new Set<string>();
    for (const scope of SCOPES) {
      const items = valuesToCreate(rows).filter(([k, r]) => r.scope === scope && !done.current.has(k));
      if (!items.length) continue;
      try { await saveScope(scope, items); items.forEach(([k]) => done.current.add(k)); }
      catch { items.forEach(([k]) => bad.add(k)); }
    }
    setBusy(false);
    if (!bad.size) { onCreated(); return; }
    setFailed(bad);
    setError(`Couldn't create ${bad.size} variable${bad.size > 1 ? 's' : ''}. They weren't saved and the run didn't start. Try again or choose another scope.`);
  };

  const setAll = (scope: Scope) => setRows(r => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, { ...v, scope, envId: v.envId || defaultEnvId }])));

  return (
    <ModalOverlay>
      <div role="dialog" aria-modal="true" aria-labelledby="missing-vars-title" aria-describedby="missing-vars-sub" data-testid="missing-variables-modal"
        className="bg-background rounded-lg shadow-xl w-full max-w-[720px] max-h-full flex flex-col border border-border">
        <div className="flex items-center justify-between p-4 border-b border-border">
          <div>
            <h2 id="missing-vars-title" className="text-lg font-bold">Missing variables</h2>
            <p id="missing-vars-sub" className="text-sm text-text-muted">{missing.length} variable{missing.length > 1 ? 's' : ''} used in this run {missing.length > 1 ? "aren't" : "isn't"} defined in any scope.</p>
          </div>
          <button type="button" onClick={onCancel} disabled={busy} aria-label="Close" className="p-1 hover:bg-hover rounded focus-visible:ring-2 focus-visible:ring-primary"><X className="w-5 h-5" aria-hidden="true" /></button>
        </div>
        <div className="p-4 overflow-y-auto space-y-3">
          {hiddenSecrets.map(({ name, env }) => (
            <p key={name} data-testid="missing-var-secret-note" className="text-sm text-text-muted">
              <span className="font-mono" translate="no">{`{{${name}}}`}</span> is a secret in <bdi>{env.name}</bdi>, so its value is hidden from you. Type your own value; it is saved for you only.
            </p>
          ))}
          {!canWrite && <p className="text-sm text-text-muted">You have view-only access, so these are saved to your Personal variables only (visible only to you, in all workspaces).</p>}
          {best && (
            <div data-testid="missing-var-best" className="bg-surface border border-border rounded-lg p-3 flex items-center gap-3 max-sm:flex-col max-sm:items-stretch">
              <div className="min-w-0 flex-1 text-sm">
                <div>
                  <strong>{best.env.name}</strong>{collection && attachedIds.includes(best.env._id) && <> is attached to <bdi>{collection.name}</bdi> and</>} defines {best.names.length === missing.length ? (missing.length === 1 ? <>
                    <span className="font-mono" translate="no">{best.names[0]}</span></> : (missing.length === 2 ? 'both variables' : `all ${missing.length} variables`)) : <>{best.names.length} of {missing.length} variables: {best.names.map((n, i) => <span key={n}>{i > 0 && ', '}<span className="font-mono" translate="no">{n}</span></span>)}</>}
                </div>
                <div className="text-xs text-text-muted">{activeEnvName ? `Active environment: ${activeEnvName}.` : 'You have no active environment.'}</div>
                {bestLost.length > 0 && <div className="text-xs text-text-muted" data-testid="missing-var-copy-note">
                  {best.env.name} has no {bestLost.map((n, i) => <span key={n}>{i > 0 && ', '}<span className="font-mono" translate="no">{n}</span></span>)}, so {activeEnvName} stays active and the {best.names.length > 1 ? 'values are' : 'value is'} copied into {canWrite ? activeEnvName : 'your Personal variables'}.
                </div>}
              </div>
              <Button variant="primary" data-testid={bestLost.length ? 'missing-var-copy-env' : 'missing-var-activate-env'} autoFocus disabled={busy} onClick={() => activate(best.env._id)}
                className="max-sm:h-11 max-sm:w-full whitespace-normal">{bestLost.length ? `Copy from ${best.env.name} and ${action}` : `Use ${best.env.name} and ${action}`} <ArrowRight size={14} aria-hidden="true" /></Button>
            </div>
          )}
          {others.length > 0 && (
            <p className="text-xs text-text-muted">Also possible: {others.map(({ env, names }, i) => (
              <span key={env._id}>{i > 0 && '; '}<button type="button" data-testid="missing-var-activate-alt" disabled={busy} onClick={() => activate(env._id)} className="underline text-text hover:text-primary-strong">{env.name}</button> defines {names.map((n, j) => <span key={n}>{j > 0 && ', '}<span className="font-mono" translate="no">{n}</span></span>)} only</span>
            ))}.</p>
          )}
          <Wrap {...(best ? { open: formOpen, onToggle: (e: React.SyntheticEvent<HTMLDetailsElement>) => setFormOpen(e.currentTarget.open) } : {})} className="space-y-3">
            {best && <summary className="cursor-pointer text-sm text-text-muted hover:text-text mb-3">Or create these variables yourself</summary>}
          <div className="flex items-center gap-2 text-sm">
            <label htmlFor="mv-all">Set scope for all</label>
            <select id="mv-all" defaultValue="" onChange={e => e.target.value && setAll(e.target.value as Scope)} disabled={busy} className="p-1 border border-border rounded bg-surface text-text">
              <option value="" disabled>Choose…</option>
              {SCOPES.map(s => <option key={s} value={s} disabled={!!disabledReason(s)}>{SCOPE_LABEL[s]}{disabledReason(s) ? ` (${disabledReason(s)})` : ''}</option>)}
            </select>
          </div>
          <table className="w-full text-sm">
            <thead><tr className="text-left text-text-muted"><th className="py-1 pr-2">Variable</th><th className="pr-2">Used in</th><th className="pr-2">Scope</th><th>Value</th></tr></thead>
            <tbody>
              {missing.map(m => {
                const r = rows[m.name];
                return (
                  <tr key={m.name} className="border-t border-border align-top" data-testid={`missing-var-${m.name}`}>
                    <td className="py-2 pr-2 font-mono" translate="no">{m.name}</td>
                    <td className="py-2 pr-2 text-text-muted" title={m.usedIn.join('\n')}>{m.usedIn[0]}{m.usedIn.length > 1 && ` +${m.usedIn.length - 1} more`}</td>
                    <td className="py-2 pr-2">
                      <select aria-label={`Scope for ${m.name}`} value={r.scope} disabled={busy} onChange={e => patch(m.name, { scope: e.target.value as Scope })} className="p-1 border border-border rounded bg-surface text-text">
                        {SCOPES.map(s => <option key={s} value={s} disabled={!!disabledReason(s)}>{SCOPE_LABEL[s]}{disabledReason(s) ? ` (${disabledReason(s)})` : ''}</option>)}
                      </select>
                      {r.scope === 'environment' && (
                        <select aria-label={`Environment for ${m.name}`} value={r.envId} disabled={busy} onChange={e => patch(m.name, { envId: e.target.value })} className="mt-1 p-1 border border-border rounded bg-surface text-text block">
                          {environments.map(e => <option key={e._id} value={e._id}>{e.name}</option>)}
                        </select>
                      )}
                    </td>
                    <td className="py-2">
                      <input aria-label={`Value for ${m.name}`} data-testid={`missing-var-value-${m.name}`} type={r.secret && !show[m.name] ? 'password' : 'text'} autoComplete="off" spellCheck={false}
                        value={r.value} disabled={busy} onChange={e => patch(m.name, { value: e.target.value })}
                        className="w-full p-1 border border-border rounded bg-surface font-mono" />
                      <div className="flex gap-3 mt-1 text-xs text-text-muted">
                        <label className="flex items-center gap-1"><input type="checkbox" className="accent-primary" aria-label={`Mark ${m.name} as secret`} checked={r.secret} disabled={busy} onChange={e => patch(m.name, { secret: e.target.checked })} />Secret</label>
                        {r.secret && <button type="button" aria-label={`${show[m.name] ? 'Hide' : 'Show'} value of ${m.name}`} onClick={() => setShow(s => ({ ...s, [m.name]: !s[m.name] }))} className="underline">{show[m.name] ? 'Hide' : 'Show'}</button>}
                        {failed.has(m.name) && <span role="alert" className="text-danger">Couldn't save</span>}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <p className="text-xs text-text-muted">A variable left empty is not created: it is sent as written and asked for again next time.</p>
          <div aria-live="polite">{error && <div role="alert" className="bg-danger-subtle border border-danger/30 text-danger p-2 rounded text-sm">{error}</div>}</div>
          </Wrap>
        </div>
        <div className="flex justify-end gap-2 p-4 border-t border-border max-sm:flex-wrap">
          <Button variant="ghost" onClick={onCancel} disabled={busy}>Cancel</Button>
          <Button variant="secondary" onClick={onRunAnyway} disabled={busy} title="Requests that use these variables will send the text as written, for example {{apiKey}}.">Run Anyway</Button>
          {formOpen && <Button variant="primary" data-testid="missing-variables-create" onClick={create} disabled={busy}>
            {busy ? 'Creating…' : `Create & Run (${valuesToCreate(rows).length})`}
          </Button>}
        </div>
      </div>
    </ModalOverlay>
  );
}
