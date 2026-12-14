import { useCallback, useEffect, useMemo, useState } from 'react';
import { Lock, Users } from 'lucide-react';
import api from '../../api/axios';
import { useToastStore } from '../../store/toastStore';
import { useAuthStore } from '../../store/authStore';
import { ConfirmModal } from '../common/ConfirmModal';
import { useCollectionStore } from '../../store/collectionStore';
import { useEnvironmentStore } from '../../store/environmentStore';
import { attachedEnvironments, openCollectionEnvironments, usedNamesOfCollection } from '../../utils/collectionEnvironments';

// Share > People (docs/plans/collection-access-spec.md): who in the workspace can open this collection.

type Access = 'viewer' | 'editor';
interface Person { userId?: string; name?: string; email: string; workspaceRole?: string; role: Access; invited?: boolean }
interface Member { userId: string; name: string; email: string; workspaceRole: string }
interface View {
  name: string; workspaceName: string; access: 'everyone' | 'listed'; canManage: boolean; activeLinks: number;
  owners: Array<{ userId: string; name: string; email: string }>; people: Person[]; members?: Member[];
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const WS_LABEL: Record<string, string> = { editor: 'Workspace editor', viewer: 'Workspace viewer', limited: 'Limited member', owner: 'Workspace owner' };
const field = 'p-2 pointer-coarse:min-h-11 border border-border rounded bg-background text-text text-sm outline-none focus-visible:ring-2 focus-visible:ring-primary/40';
const keyOf = (p: { userId?: string; email: string }) => p.userId ?? p.email;
const verb = (r: Access) => (r === 'editor' ? 'edit' : 'view');

export function CollectionPeopleTab({ collectionId, onLeave }: { collectionId: string; onLeave?: () => void }) {
  const me = useAuthStore((s) => s.user?.id);
  // What a limited member gets here: only the environments attached to this collection (collection-environment-spec).
  const attachedEnvs = attachedEnvironments(useCollectionStore((s) => s.collections.find((c) => c._id === collectionId)), useEnvironmentStore((s) => s.environments));
  const [usedNames, setUsedNames] = useState<string[]>([]);
  useEffect(() => { void usedNamesOfCollection(collectionId).then(setUsedNames); }, [collectionId]);
  const manageEnvs = () => { onLeave?.(); openCollectionEnvironments(collectionId); };
  const [view, setView] = useState<View | null>(null);
  const [loadError, setLoadError] = useState('');
  const [text, setText] = useState('');
  const [addRole, setAddRole] = useState<Access>('viewer');
  const [addError, setAddError] = useState('');
  const [busy, setBusy] = useState(false);
  const [restrict, setRestrict] = useState<{ losing: Array<Member & { role: Access }>; keep: Set<string> } | null>(null);
  // R4-REMOVE-ROW: "Remove access" for someone who then cannot open it asks first, like Restrict.
  const [removing, setRemoving] = useState<Person | null>(null);

  const load = useCallback(async () => {
    try { setView((await api.get(`/collections/${collectionId}/access`)).data); setLoadError(''); }
    catch { setLoadError('Could not load who has access. Close and reopen Share to try again.'); }
  }, [collectionId]);
  useEffect(() => { void load(); }, [load]);

  const toast = useToastStore.getState().addToast;
  const failed = () => toast('error', 'Check your connection and try again. Nothing was changed.', undefined, "Couldn't update access");

  const listed = useMemo(() => new Set((view?.people ?? []).map(keyOf)), [view]);
  const q = text.trim().toLowerCase();
  // R4-ADD-VIEWER-EDIT: a picked suggestion fills the box (with their email), so the access chosen beside Add applies.
  const picked = (view?.members ?? []).some((m) => m.email && m.email.toLowerCase() === q);
  const suggestions = useMemo(() => (view?.members ?? [])
    .filter((m) => !picked && !listed.has(m.userId) && q && (m.name.toLowerCase().includes(q) || m.email.toLowerCase().includes(q))), [view, listed, q, picked]);
  const isNewEmail = EMAIL_RE.test(text.trim()) && !(view?.members ?? []).some((m) => m.email.toLowerCase() === q)
    && !(view?.owners ?? []).some((o) => o.email.toLowerCase() === q) && !listed.has(text.trim());

  if (loadError) return <p role="alert" className="text-sm text-danger py-4">{loadError}</p>;
  if (!view) return <p className="text-sm text-text-muted py-4">Loading…</p>;
  const { workspaceName: ws, name: col } = view;

  const put = async (body: { userId?: string; email?: string; role: Access | null }) => {
    setBusy(true);
    try { setView((await api.put(`/collections/${collectionId}/access/people`, body)).data); return true; }
    catch { failed(); return false; }
    finally { setBusy(false); }
  };

  const add = async (pick?: Member) => {
    setAddError('');
    const t = text.trim();
    if (!pick) {
      if (!t) return setAddError('Type a name or an email address.');
      const owner = view.owners.find((o) => o.email.toLowerCase() === t.toLowerCase() || o.name.toLowerCase() === t.toLowerCase());
      if (owner) return setAddError(`${owner.name} is a workspace owner and always has access.`);
      const already = view.people.find((p) => p.email.toLowerCase() === t.toLowerCase() || p.name?.toLowerCase() === t.toLowerCase());
      if (already) return setAddError(`${already.name ?? already.email} is already in the list. Change their access there.`);
      const exact = (view.members ?? []).find((m) => m.email.toLowerCase() === t.toLowerCase());
      if (exact) pick = exact;
      else if (suggestions.length === 1) pick = suggestions[0];
      else if (suggestions.length > 1) return setAddError(`Several people match “${t}”. Pick one from the list.`);
      else if (!EMAIL_RE.test(t)) return setAddError(`No one in ${ws} matches “${t}”. To invite someone new, type their full email, like name@company.com.`);
    }
    if (pick) {
      if (listed.has(pick.userId)) return setAddError(`${pick.name} is already in the list. Change their access there.`);
      if (await put({ userId: pick.userId, role: addRole })) {
        toast('success', `${pick.name} can now ${verb(addRole)} “${col}”.`, undefined, 'Access updated');
        setText('');
        setAddError('');
      }
      return;
    }
    if (await put({ email: t.toLowerCase(), role: addRole })) {
      toast('success', `${t.toLowerCase()} will see only “${col}” after they sign in.`, undefined, 'Invitation sent');
      setText('');
      setAddError('');
    }
  };

  const change = async (p: Person, value: string, confirmed = false) => {
    const who = p.name ?? p.email;
    // Out of the list they lose it unless everyone opens it and they are a full member (then "Back to workspace role").
    if (value === 'remove' && !confirmed && !p.invited && (view.access === 'listed' || p.workspaceRole === 'limited')) { setRemoving(p); return; }
    if (value === 'remove' || value === 'back') {
      if (!(await put({ ...(p.userId ? { userId: p.userId } : { email: p.email }), role: null }))) return;
      if (value === 'back') toast('success', `${who} now has their workspace role on “${col}”.`, undefined, 'Access updated');
      else toast('success', `${who} can no longer open “${col}”.`, undefined, 'Access removed');
      return;
    }
    if (await put({ ...(p.userId ? { userId: p.userId } : { email: p.email }), role: value as Access })) {
      toast('success', `${who} can now ${verb(value as Access)} “${col}”.`, undefined, 'Access updated');
    }
  };

  const setGeneral = async (access: 'everyone' | 'listed', keep: Array<{ userId: string; role: Access }> = []) => {
    setBusy(true);
    try {
      setView((await api.put(`/collections/${collectionId}/access`, { access, ...(keep.length ? { keep } : {}) })).data);
      toast('success', access === 'listed' ? `Only people in the list can open “${col}” now.` : `Everyone in ${ws} can open “${col}” now.`, undefined, 'Access updated');
    } catch { failed(); }
    finally { setBusy(false); }
  };

  const askRestrict = () => {
    // Full members not in the list lose access; limited members never had it.
    const losing = (view.members ?? []).filter((m) => m.workspaceRole !== 'limited' && !listed.has(m.userId))
      .map((m) => ({ ...m, role: (m.workspaceRole === 'editor' ? 'editor' : 'viewer') as Access }));
    if (!losing.length) { void setGeneral('listed'); return; }
    setRestrict({ losing, keep: new Set() });
  };

  const manage = view.canManage;
  const count = view.owners.length + view.people.length;

  return (
    <div className="space-y-4" data-testid="share-people-panel">
      {!manage && <p data-testid="share-readonly-note" role="note" className="text-xs text-text-muted bg-info-subtle border border-info/30 rounded p-2">Only workspace owners can change who has access.</p>}

      {manage && (
        <div>
          <div className="flex flex-wrap gap-2">
            <div className="relative flex-1 min-w-[12rem]">
              <input data-testid="share-add-input" aria-label="Add people by name or email" placeholder="Add people by name or email" value={text} autoComplete="off"
                onChange={(e) => { setText(e.target.value); setAddError(''); }}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void add(); } }}
                aria-invalid={!!addError} aria-describedby={addError ? 'share-add-error' : undefined} className={field + ' w-full'} />
              {(suggestions.length > 0 || isNewEmail) && (
                <ul data-testid="share-suggestions" role="listbox" aria-label="Suggestions" className="absolute z-10 left-0 right-0 mt-1 border border-border rounded bg-background shadow-lg max-h-56 overflow-y-auto">
                  {suggestions.map((m) => (
                    <li key={m.userId} role="option" aria-selected="false">
                      <button type="button" data-testid={`share-sugg-${m.userId}`} onClick={() => { if (m.email) { setText(m.email); setAddError(''); } else void add(m); }} className="w-full text-left px-3 py-2 hover:bg-surface focus-visible:bg-surface">
                        <span className="block text-sm" dir="auto">{m.name}</span>
                        <span className="block text-xs text-text-muted">{m.email} · {WS_LABEL[m.workspaceRole] ?? m.workspaceRole}</span>
                      </button>
                    </li>
                  ))}
                  {isNewEmail && (
                    <li role="option" aria-selected="false">
                      <button type="button" data-testid="share-sugg-invite" onClick={() => void add()} className="w-full text-left px-3 py-2 hover:bg-surface focus-visible:bg-surface">
                        <span className="block text-sm">Invite {text.trim()}</span>
                        <span className="block text-xs text-text-muted">They join {ws} as a limited member and see only this collection.</span>
                      </button>
                    </li>
                  )}
                </ul>
              )}
            </div>
            <select data-testid="share-add-role" aria-label="Access for the people you add" value={addRole} onChange={(e) => { setAddRole(e.target.value as Access); setAddError(''); }} className={field}>
              <option value="viewer">Can view</option>
              <option value="editor">Can edit</option>
            </select>
            <button type="button" data-testid="share-add-btn" disabled={busy} onClick={() => void add()} className="px-4 py-2 pointer-coarse:min-h-11 rounded bg-primary-strong text-white text-sm font-medium disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-primary/40">Add</button>
          </div>
          {addError && <p id="share-add-error" data-testid="share-add-error" role="alert" className="text-xs text-danger mt-1">{addError}</p>}
        </div>
      )}

      <fieldset data-testid="share-general" disabled={!manage || busy}>
        <legend className="block text-sm font-medium mb-1">Who can open it</legend>
        <div className="grid gap-2 sm:grid-cols-2" role="radiogroup">
          {([['everyone', `Everyone in ${ws}`, 'Each member gets their workspace role: editors can edit, viewers can view.', Users],
            ['listed', 'Only people in the list', "Other members don't see it. Workspace owners always can.", Lock]] as const).map(([v, title, hint, Icon]) => (
            <label key={v} className="flex items-start gap-2 text-sm border border-border rounded p-2 pointer-coarse:min-h-11 cursor-pointer has-[:checked]:border-primary has-[:checked]:bg-primary/5 has-[:disabled]:cursor-default">
              <input type="radio" name="share-general" data-testid={`share-general-${v}`} checked={view.access === v} className="accent-primary mt-1"
                onChange={() => (v === 'listed' ? askRestrict() : void setGeneral('everyone'))} />
              <span><span className="flex items-center gap-1.5"><Icon size={13} aria-hidden="true" />{title}</span><span className="block text-xs text-text-muted">{hint}</span></span>
            </label>
          ))}
        </div>
      </fieldset>

      <section aria-labelledby="share-list-title">
        <h3 id="share-list-title" className="text-sm font-medium mb-1">People in the list <span data-testid="share-count" className="text-text-muted font-normal">({count})</span></h3>
        <ul data-testid="share-list" className="border border-border rounded divide-y divide-border">
          {view.owners.map((o) => (
            <li key={o.userId} data-testid={`share-person-${o.userId}`} className="flex items-center gap-2 p-2">
              <span className="w-7 h-7 rounded-full bg-primary-strong text-white text-xs font-bold flex items-center justify-center shrink-0" aria-hidden="true">{(o.name || '?')[0].toUpperCase()}</span>
              <span className="min-w-0 flex-1"><span className="block text-sm truncate" dir="auto">{o.name}{o.userId === me ? ' (you)' : ''}</span><span className="block text-xs text-text-muted truncate">{o.email}</span></span>
              <span className="text-xs text-text-muted shrink-0">Owner · always has access</span>
            </li>
          ))}
          {view.people.map((p) => {
            const k = keyOf(p);
            const label = p.invited ? `${p.email} · Invited, joins when they sign in` : `${p.email ? `${p.email} · ` : ''}${WS_LABEL[p.workspaceRole ?? ''] ?? p.workspaceRole}`;
            const back = view.access === 'everyone' && !p.invited && p.workspaceRole && p.workspaceRole !== 'limited';
            return (
              <li key={k} data-testid={`share-person-${k}`} className="flex items-center gap-2 p-2">
                <span className="w-7 h-7 rounded-full bg-surface border border-border text-xs font-bold flex items-center justify-center shrink-0" aria-hidden="true">{(p.name || p.email || '?')[0].toUpperCase()}</span>
                <span className="min-w-0 flex-1"><span className="block text-sm truncate" dir="auto">{p.name ?? p.email}{p.userId === me ? ' (you)' : ''}</span><span className="block text-xs text-text-muted truncate">{label}</span></span>
                {manage ? (
                  <select data-testid={`share-person-role-${k}`} aria-label={`Access for ${p.name ?? p.email}`} value={p.role} disabled={busy} onChange={(e) => void change(p, e.target.value)} className={field + ' shrink-0'}>
                    <option value="editor">Can edit</option>
                    <option value="viewer">Can view</option>
                    {back
                      ? <option value="back">Back to workspace role ({p.workspaceRole === 'editor' ? 'Editor' : 'Viewer'})</option>
                      : <option value="remove">Remove access</option>}
                  </select>
                ) : <span data-testid={`share-person-role-${k}`} className="text-xs text-text-muted shrink-0">{p.role === 'editor' ? 'Can edit' : 'Can view'}</span>}
              </li>
            );
          })}
        </ul>
        <p data-testid="share-else-line" className="text-xs text-text-muted mt-2">{view.access === 'listed'
          ? 'No one else can open it.'
          : `Everyone else in ${ws} gets their workspace role. Limited members see it only if they are in the list.`}</p>
        {attachedEnvs.length ? (
          <p data-testid="share-env-note" className="text-xs text-text-muted mt-2">
            Limited members see only the environments attached to this collection: <bdi>{attachedEnvs.map((e) => e.name).join(', ')}</bdi>.{' '}
            <button type="button" data-testid="share-env-manage" onClick={manageEnvs} className="underline hover:text-text">Manage environments</button>
          </p>
        ) : (
          <p data-testid="share-env-note" className="text-xs text-warning mt-2">
            Limited members have no environment for this collection.{usedNames.length ? <> Requests use <span className="font-mono" translate="no">{usedNames.map((n) => `{{${n}}}`).join(', ')}</span>, so they will have to type the values.</> : ''}{' '}
            <button type="button" data-testid="share-env-manage" onClick={manageEnvs} className="underline hover:text-text">Attach an environment</button>
          </p>
        )}
      </section>

      {removing && (
        <ConfirmModal
          testId="remove-person-dialog"
          title={`Remove ${removing.name ?? removing.email}?`}
          confirmLabel="Remove access"
          message={`${removing.name ?? removing.email} will lose access to “${col}” right away.`}
          onCancel={() => setRemoving(null)}
          onConfirm={() => { const p = removing; setRemoving(null); void change(p, 'remove', true); }}
        >
          <p className="text-xs text-text-muted mb-3">Their open tabs of this collection close. Unsaved changes stay in the tab until they close it.</p>
        </ConfirmModal>
      )}

      {restrict && (
        <ConfirmModal
          testId="restrict-dialog"
          tone="primary"
          title={`Restrict “${col}”?`}
          confirmLabel="Restrict access"
          message={`${restrict.losing.length} ${restrict.losing.length === 1 ? 'person' : 'people'} in ${ws} can open it now. Tick who should keep access; everyone else loses it right away:`}
          onCancel={() => setRestrict(null)}
          onConfirm={() => {
            const keep = restrict.losing.filter((m) => restrict.keep.has(m.userId)).map((m) => ({ userId: m.userId, role: m.role }));
            setRestrict(null);
            void setGeneral('listed', keep);
          }}
        >
          <ul data-testid="restrict-keep-list" className="space-y-1 mb-3 max-h-48 overflow-y-auto">
            {restrict.losing.map((m) => (
              <li key={m.userId}>
                <label className="flex items-center gap-2 text-sm pointer-coarse:min-h-11">
                  <input type="checkbox" data-testid={`restrict-keep-${m.userId}`} className="accent-primary" checked={restrict.keep.has(m.userId)}
                    onChange={(e) => setRestrict((r) => {
                      if (!r) return r;
                      const keep = new Set(r.keep);
                      if (e.target.checked) keep.add(m.userId); else keep.delete(m.userId);
                      return { ...r, keep };
                    })} />
                  <span dir="auto">{m.name} · keeps {m.role === 'editor' ? 'Can edit' : 'Can view'}</span>
                </label>
              </li>
            ))}
          </ul>
          <p data-testid="restrict-owners-note" className="text-xs text-text-muted mb-1">Workspace owners always keep access. You can add more people after this.</p>
          <p className="text-xs text-text-muted mb-1">Their open tabs of this collection close. Unsaved changes stay in the tab until they close it.</p>
          {view.activeLinks > 0 && <p data-testid="restrict-link-note" className="text-xs text-text-muted mb-3">Its public link keeps working. You can turn it off under Public link.</p>}
        </ConfirmModal>
      )}
    </div>
  );
}
