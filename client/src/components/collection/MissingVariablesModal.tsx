import { useState, useEffect } from 'react';
import { ModalOverlay } from '../common/ModalOverlay';
import { X, ArrowRight } from 'lucide-react';
import { Button } from '../ui/Button';
import { useEscape } from '../../hooks/useEscape';
import api from '../../api/axios';
import { useAuthStore } from '../../store/authStore';
import { useCollectionStore } from '../../store/collectionStore';
import { useEnvironmentStore } from '../../store/environmentStore';
import { missingScopes, defaultMissingScope, missingUsedIn, allValuesTyped, type MissingScope, type MissingVariable } from '../../utils/missingVariables';
import { useToastStore } from '../../store/toastStore';

type Scope = MissingScope;
interface Row { scope: Scope; envId: string; value: string; secret: boolean }

interface WorkspaceProps {
  mode?: 'workspace';
  missing: MissingVariable[];
  /** Every variable the send/run uses: an environment that lacks one the active environment supplies is not offered as a switch. */
  used?: string[];
  collectionId: string;
  /** The request's name (Send) or the collection's name (Run), for the lead line. */
  requestName?: string;
  /** Collection Runner passes "run": the buttons then say run instead of send. */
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
      <input id={`pub-mv-${m.name}`} data-testid={`missing-var-value-${m.name}`} dir="auto" autoFocus={m.name === firstEmpty} type={secretish(m.name) && !show[m.name] ? 'password' : 'text'} autoComplete="off" data-1p-ignore data-lpignore="true" spellCheck={false}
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
          <button type="button" onClick={onCancel} aria-label="Close" className="p-1 pointer-coarse:p-3 hover:bg-hover rounded focus-visible:ring-2 focus-visible:ring-focus"><X className="w-5 h-5" aria-hidden="true" /></button>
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

function WorkspaceMissingVariables({ missing, used = [], collectionId, requestName, action = 'send', onCreated, onRunAnyway, onCancel }: WorkspaceProps) {
  const verb = action === 'run' ? 'run' : 'send';
  const canWrite = ['editor', 'owner'].includes(useAuthStore(s => s.activeWorkspace?.myRole) || '');
  const activeEnvironmentId = useEnvironmentStore(s => s.activeEnvironmentId);
  const environments = useEnvironmentStore(s => s.environments);
  const collection = useCollectionStore(s => s.collections.find(c => c._id === collectionId));
  const attachedIds = collection?.environmentIds ?? [];
  const names = missing.map(m => m.name);
  const single = names.length === 1;
  // A secret whose value this person can't see (viewers, limited members): the server sends it blank.
  const isHidden = (v: any) => (v.type === 'secret' || v.isSecret) && !v.initialValue && !v.currentValue && !v.value;
  const hiddenSecrets = missing.map(m => ({ name: m.name, env: environments.find(e => e.variables?.some((v: any) => v.key === m.name && v.enabled !== false && isHidden(v))) }))
    .filter((x): x is { name: string; env: NonNullable<typeof x.env> } => !!x.env);
  const activeEnvName = environments.find(e => e._id === activeEnvironmentId)?.name;
  const hasEnvironment = !!activeEnvironmentId && !!activeEnvName;
  const scopeOpts = missingScopes({ hasEnvironment, hasCollection: !!collectionId, canWrite });
  const scopeLabel = (s: Scope) => s === 'environment' ? `${activeEnvName} (this environment)`
    : s === 'collection' ? `${collection?.name ?? 'This collection'} (this collection)`
    : s === 'global' ? 'All environments (Global)' : 'Only me (Personal)';

  // Other (inactive) environments ranked by how many of the missing variables they define (ties keep sidebar order).
  const ranked = environments
    .filter(e => e._id !== activeEnvironmentId)
    .map(e => ({ env: e, names: names.filter(n => e.variables?.some((v: any) => v.key === n && v.enabled !== false && !isHidden(v))) })) // a hidden secret would be sent empty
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
    const copyScope: Scope = canWrite && activeEnvironmentId ? 'environment' : 'profile';
    const items: [string, Row][] = missing.filter(m => has(e.variables, m.name)).map(m => {
      const v: any = e.variables.find((x: any) => x.key === m.name && x.enabled !== false);
      return [m.name, { scope: copyScope, envId: activeEnvironmentId || '', value: String(v.currentValue ?? v.initialValue ?? v.value ?? ''), secret: v.type === 'secret' }];
    });
    setBusy(true);
    try { await saveScope(copyScope, items); setBusy(false); onCreated(); }
    catch { setBusy(false); setFormOpen(true); setError(`Couldn't copy the values from ${e.name}. Try again or create them yourself.`); }
  };
  const [formOpen, setFormOpen] = useState(!best);
  // Without a recommendation the form is the only thing to do, so it is never collapsible.
  const Wrap: any = best ? 'details' : 'div';

  // One shared target and secret flag for every missing variable; the default is the first usable option.
  const [scope, setScope] = useState<Scope>(() => defaultMissingScope({ hasEnvironment, hasCollection: !!collectionId, canWrite }));
  const [secret, setSecret] = useState(() => names.some(n => /key|token|secret|password|auth/i.test(n)));
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(names.map(n => [n, ''])));
  const [show, setShow] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const allTyped = allValuesTyped(names, values);

  useEscape(busy ? undefined : onCancel);

  const saveScope = async (target: Scope, items: [string, Row][]) => {
    const env = useEnvironmentStore.getState();
    const envVar = ([k, r]: [string, Row]) => ({ key: k, initialValue: r.value, currentValue: r.value, type: r.secret ? 'secret' : 'default', enabled: true });
    if (target === 'profile') {
      const vars = [...env.userProfileVariables, ...items.map(([k, r]) => ({ key: k, value: r.value, type: r.secret ? 'secret' as const : 'default' as const, enabled: true }))];
      const res = await api.put('/user-profile-variables', { variables: vars });
      env.setUserProfileVariables(res.data.variables || vars);
    } else if (target === 'environment') {
      for (const id of new Set(items.map(([, r]) => r.envId))) {
        const cur = env.environments.find(e => e._id === id)!;
        const res = await api.put(`/environments/${cur._id}`, { name: cur.name, variables: [...cur.variables, ...items.filter(([, r]) => r.envId === id).map(envVar)] });
        env.applyEnvironmentUpserted(res.data);
      }
    } else if (target === 'global') {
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
    if (!allTyped || busy) return;
    setBusy(true);
    setError('');
    try {
      await saveScope(scope, names.map(n => [n, { scope, envId: activeEnvironmentId || '', value: values[n], secret }] as [string, Row]));
      setBusy(false);
      useToastStore.getState().addToast('success', `${names.join(', ')} saved to ${scopeLabel(scope)}.`, undefined, verb === 'run' ? 'Saved and run' : 'Saved and sent');
      onCreated();
    } catch {
      setBusy(false);
      setError(`Could not save there, so the ${verb} did not start. Choose another place.`);
    }
  };

  const sendAsWritten = () => {
    useToastStore.getState().addToast('warning', `Variables that are not set went out as ${names.map(n => `{{${n}}}`).join(', ')}.`, undefined, 'Sent as written');
    onRunAnyway();
  };

  const withoutLabel = `${verb === 'run' ? 'Run' : 'Send'} without ${single ? 'it' : 'them'}`;
  const title = single ? `${names[0]} is not set` : `${names.length} values are not set`;
  const lead = requestName
    ? <>Enter {single ? 'the value' : 'these values'} to {verb} <strong><bdi>{requestName}</bdi></strong>.</>
    : <>Enter {single ? 'the value' : 'these values'} to {verb}.</>;

  return (
    <ModalOverlay>
      <div role="dialog" aria-modal="true" aria-labelledby="missing-vars-title" aria-describedby={single ? 'missing-vars-sub' : undefined} data-testid="missing-vars-dialog"
        className="bg-background rounded-lg shadow-xl w-full max-w-[720px] max-h-full flex flex-col border border-border">
        <div className="flex items-center justify-between p-4 border-b border-border">
          <div>
            <h2 id="missing-vars-title" className="text-lg font-bold">{title}</h2>
            {single && <p id="missing-vars-sub" className="text-sm text-text-muted">used in {missingUsedIn(missing[0].usedIn)}</p>}
          </div>
          <button type="button" onClick={onCancel} disabled={busy} aria-label="Close" data-testid="dialog-close" className="p-1 hover:bg-hover rounded focus-visible:ring-2 focus-visible:ring-focus"><X className="w-5 h-5" aria-hidden="true" /></button>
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
                  <strong><bdi>{best.env.name}</bdi></strong>{collection && attachedIds.includes(best.env._id) && <> is attached to <bdi>{collection.name}</bdi> and</>} defines {best.names.length === names.length ? (single ? <>
                    <span className="font-mono" translate="no">{best.names[0]}</span></> : (names.length === 2 ? 'both variables' : `all ${names.length} variables`)) : <>{best.names.length} of {names.length} variables: {best.names.map((n, i) => <span key={n}>{i > 0 && ', '}<span className="font-mono" translate="no">{n}</span></span>)}</>}
                </div>
                <div className="text-xs text-text-muted">{activeEnvName ? <>Active environment: <bdi>{activeEnvName}</bdi>.</> : 'You have no active environment.'}</div>
                {bestLost.length > 0 && <div className="text-xs text-text-muted" data-testid="missing-var-copy-note">
                  <bdi>{best.env.name}</bdi> has no {bestLost.map((n, i) => <span key={n}>{i > 0 && ', '}<span className="font-mono" translate="no">{n}</span></span>)}, so <bdi>{activeEnvName}</bdi> stays active and the {best.names.length > 1 ? 'values are' : 'value is'} copied into {canWrite ? activeEnvName : 'your Personal variables'}.
                </div>}
              </div>
              <Button variant="primary" data-testid={bestLost.length ? 'missing-var-copy-env' : 'missing-var-activate-env'} autoFocus disabled={busy} onClick={() => activate(best.env._id)}
                className="max-sm:h-11 max-sm:w-full whitespace-normal">{bestLost.length ? `Copy from ${best.env.name} and ${verb}` : `Use ${best.env.name} and ${verb}`} <ArrowRight size={14} aria-hidden="true" /></Button>
            </div>
          )}
          {others.length > 0 && (
            <p className="text-xs text-text-muted">Also possible: {others.map(({ env, names: covered }, i) => (
              <span key={env._id}>{i > 0 && '; '}<button type="button" data-testid="missing-var-activate-alt" disabled={busy} onClick={() => activate(env._id)} className="underline text-text hover:text-primary-strong">{env.name}</button> defines {covered.map((n, j) => <span key={n}>{j > 0 && ', '}<span className="font-mono" translate="no">{n}</span></span>)} only</span>
            ))}.</p>
          )}
          <Wrap {...(best ? { open: formOpen, onToggle: (e: React.SyntheticEvent<HTMLDetailsElement>) => setFormOpen(e.currentTarget.open) } : {})} className="space-y-3">
            {best && <summary className="cursor-pointer text-sm text-text-muted hover:text-text mb-3">Or create these variables yourself</summary>}
            <form id="mv-form" onSubmit={e => { e.preventDefault(); create(); }} className="space-y-3">
              <p data-testid="mv-lead" className="text-sm">{lead}</p>
              {missing.map(m => (
                <div key={m.name} className="flex flex-col gap-1">
                  <label htmlFor={`mv-value-${m.name}`} className="text-sm">
                    <span className="font-mono" translate="no">{`{{${m.name}}}`}</span>
                    {!single && <span className="text-xs text-text-muted"> used in {missingUsedIn(m.usedIn)}</span>}
                  </label>
                  <div className="flex gap-2">
                    <input id={`mv-value-${m.name}`} data-testid={`mv-value-${m.name}`} dir="auto" placeholder="Type the value" type={secret && !show[m.name] ? 'password' : 'text'} autoComplete="off" spellCheck={false}
                      value={values[m.name] ?? ''} disabled={busy} onChange={e => setValues(v => ({ ...v, [m.name]: e.target.value }))}
                      className="w-full p-2 border border-border rounded bg-surface font-mono" />
                    {secret && <button type="button" aria-label={`${show[m.name] ? 'Hide' : 'Show'} value of ${m.name}`} onClick={() => setShow(s => ({ ...s, [m.name]: !s[m.name] }))} className="px-2 text-sm underline">{show[m.name] ? 'Hide' : 'Show'}</button>}
                  </div>
                </div>
              ))}
              <label className="flex flex-col gap-1 text-sm">
                {single ? 'Save it to' : 'Save them to'}
                <select data-testid="mv-scope" value={scope} disabled={busy} onChange={e => setScope(e.target.value as Scope)} className="p-2 border border-border rounded bg-surface text-text">
                  {scopeOpts.map(o => <option key={o.value} value={o.value} disabled={!o.enabled}>{scopeLabel(o.value)}</option>)}
                </select>
                <span className="text-xs text-text-muted">Every request in that scope can use it. You can change it later in Environments.</span>
              </label>
              <label className="flex flex-col gap-1 text-sm">
                <span className="flex items-center gap-2"><input type="checkbox" data-testid="mv-secret" className="accent-primary" checked={secret} disabled={busy} onChange={e => setSecret(e.target.checked)} />{single ? 'Hide the value (secret)' : 'Hide the values (secret)'}</span>
                <span className="text-xs text-text-muted pl-6">Shown as ••••• in the app. It is still sent.</span>
              </label>
              <p data-testid="mv-anyway-note" className="text-xs text-text-muted">{verb === 'run' ? 'Run' : 'Send'} {single ? 'without it' : 'without them'} sends <span className="font-mono" translate="no">{names.map(n => `{{${n}}}`).join(', ')}</span> exactly as written.</p>
              <div aria-live="polite">{error && <div role="alert" className="bg-danger-subtle border border-danger/30 text-danger p-2 rounded text-sm">{error}</div>}</div>
            </form>
          </Wrap>
        </div>
        <div className="flex justify-end gap-2 p-4 border-t border-border max-sm:flex-wrap">
          <Button variant="ghost" data-testid="mv-cancel" onClick={onCancel} disabled={busy}>Cancel</Button>
          <Button variant="secondary" data-testid="mv-send-anyway" onClick={sendAsWritten} disabled={busy} title={`Requests that use these variables will send the text as written, for example {{${names[0]}}}.`}>{withoutLabel}</Button>
          {formOpen && <Button type="submit" form="mv-form" variant="primary" data-testid="mv-save-send" disabled={busy || !allTyped}>
            {busy ? 'Saving…' : `Save and ${verb}`}
          </Button>}
        </div>
      </div>
    </ModalOverlay>
  );
}
