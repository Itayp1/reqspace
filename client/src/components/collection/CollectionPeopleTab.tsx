import { useCallback, useEffect, useMemo, useState } from 'react';
import api from '../../api/axios';
import { useToastStore } from '../../store/toastStore';
import { useAuthStore } from '../../store/authStore';
import { ConfirmModal } from '../common/ConfirmModal';
import { VIEWER_SECRETS_NOTE } from '../ui/Listbox';
import { useCollectionStore } from '../../store/collectionStore';
import { useEnvironmentStore } from '../../store/environmentStore';
import { attachedEnvironments, openCollectionEnvironments, usedNamesOfCollection } from '../../utils/collectionEnvironments';

// Share > People (docs/plans/collection-access-spec.md): who in the workspace can open this collection.
// ACCESS-ONLY-RAISE (owner decision 2026-12-14): a person's access is the highest of their workspace role and what is
// given here. A grant only raises: viewers can be given Can edit, limited members Can view or Can edit; editors and
// owners already edit every collection. Collections cannot be hidden, so there is no "Who can open it" choice.

type Access = 'viewer' | 'editor';
interface Person { userId?: string; name?: string; email: string; workspaceRole?: string; role: Access; invited?: boolean }
interface Member { userId: string; name: string; email: string; workspaceRole: string }
interface View {
  name: string; workspaceName: string; access: 'everyone'; canManage: boolean; activeLinks: number;
  owners: Array<{ userId: string; name: string; email: string }>; people: Person[]; members?: Member[];
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const WS_LABEL: Record<string, string> = { editor: 'Workspace editor', viewer: 'Workspace viewer', limited: 'Limited member', owner: 'Workspace owner' };
const field = 'p-2 pointer-coarse:min-h-11 border border-border rounded bg-background text-text text-sm outline-none focus-visible:ring-2 focus-visible:ring-focus';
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
  // The suggestion list from the keyboard: the highlighted row, and closed with Escape until the text changes.
  const [active, setActive] = useState(-1);
  const [closed, setClosed] = useState(false);
  // R4-REMOVE-ROW: "Remove access" for someone who then cannot open it asks first.
  const [removing, setRemoving] = useState<Person | null>(null);

  const load = useCallback(async () => {
    try { setView((await api.get(`/collections/${collectionId}/access`)).data); setLoadError(''); }
    catch { setLoadError('Could not load who has access.'); }
  }, [collectionId]);
  useEffect(() => { void load(); }, [load]);

  const toast = useToastStore.getState().addToast;
  const failed = () => toast('error', 'Check your connection and try again. Nothing was changed.', undefined, "Couldn't update access");

  const listed = useMemo(() => new Set((view?.people ?? []).map(keyOf)), [view]);
  const q = text.trim().toLowerCase();
  // R4-ADD-VIEWER-EDIT: a picked suggestion fills the box (with their email), so the access chosen beside Add applies.
  const picked = (view?.members ?? []).some((m) => m.email && m.email.toLowerCase() === q);
  // Editors already edit every collection: nothing to give them.
  const suggestions = useMemo(() => (view?.members ?? [])
    .filter((m) => m.workspaceRole !== 'editor' && !picked && !listed.has(m.userId) && q && (m.name.toLowerCase().includes(q) || m.email.toLowerCase().includes(q))), [view, listed, q, picked]);
  const isNewEmail = EMAIL_RE.test(text.trim()) && !(view?.members ?? []).some((m) => m.email.toLowerCase() === q)
    && !(view?.owners ?? []).some((o) => o.email.toLowerCase() === q) && !listed.has(text.trim());

  if (loadError) return (
    <div className="py-4 text-sm">
      <p role="alert" className="text-danger mb-2">{loadError}</p>
      <button type="button" data-testid="share-people-retry" onClick={() => { setLoadError(''); void load(); }} className="underline pointer-coarse:min-h-11 rounded focus-visible:ring-2 focus-visible:ring-focus">Try again</button>
    </div>
  );
  if (!view) return <p className="text-sm text-text-muted py-4">Loading…</p>;
  const { workspaceName: ws, name: col } = view;

  const put = async (body: { userId?: string; email?: string; role: Access | null }) => {
    setBusy(true);
    try { const { data } = await api.put(`/collections/${collectionId}/access/people`, body); setView(data); return data; }
    catch { failed(); return null; }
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
      const editor = (view.members ?? []).find((m) => m.workspaceRole === 'editor' && (m.email.toLowerCase() === t.toLowerCase() || m.name.toLowerCase() === t.toLowerCase()));
      if (editor) return setAddError(`${editor.name} is an editor and can already edit every collection.`);
      const exact = (view.members ?? []).find((m) => m.email.toLowerCase() === t.toLowerCase());
      if (exact) pick = exact;
      else if (suggestions.length === 1) pick = suggestions[0];
      else if (suggestions.length > 1) return setAddError(`Several people match “${t}”. Pick one from the list.`);
      else if (!EMAIL_RE.test(t)) return setAddError(`No one in ${ws} matches “${t}”. To invite someone new, type their full email, like name@company.com.`);
    }
    if (pick) {
      if (listed.has(pick.userId)) return setAddError(`${pick.name} is already in the list. Change their access there.`);
      if (pick.workspaceRole === 'editor') return setAddError(`${pick.name} is an editor and can already edit every collection.`);
      if (pick.workspaceRole === 'viewer' && addRole === 'viewer') return setAddError(`${pick.name} is a viewer and can already view every collection. Choose Can edit to give more.`);
      if (await put({ userId: pick.userId, role: addRole })) {
        toast('success', `${pick.name} can now ${verb(addRole)} “${col}”.`, undefined, 'Access updated');
        setText('');
        setAddError('');
      }
      return;
    }
    const saved = await put({ email: t.toLowerCase(), role: addRole });
    if (saved) {
      if (saved.emailSent) toast('success', `${t.toLowerCase()} will see only “${col}” after they accept.`, undefined, 'Invitation sent');
      // No workspace invite link here: it would open the whole workspace.
      else toast('success', `No email was sent. Tell ${t.toLowerCase()} to sign in to reqSpace: the invite waits for them there.`, undefined, 'Invite saved');
      setText('');
      setAddError('');
    }
  };

  // The rows the arrows reach: the matching people, then the invitation.
  const optionCount = suggestions.length + (isNewEmail ? 1 : 0);
  const listOpen = !closed && optionCount > 0;
  const pickRow = (n: number) => {
    const m = suggestions[n];
    setActive(-1);
    if (!m) return void add();
    if (m.email) { setText(m.email); setAddError(''); } else void add(m);
  };
  const onAddKey = (e: React.KeyboardEvent) => {
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && optionCount) {
      e.preventDefault();
      setClosed(false);
      setActive((a) => (e.key === 'ArrowDown' ? (a + 1) % optionCount : (a <= 0 ? optionCount : a) - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (listOpen && active >= 0 && active < optionCount) pickRow(active); else void add();
    } else if (e.key === 'Escape' && listOpen) {
      e.nativeEvent.stopImmediatePropagation(); // closes the list, not the dialog around it
      setClosed(true);
    }
  };

  const change = async (p: Person, value: string, confirmed = false) => {
    const who = p.name ?? p.email;
    // A limited member loses the collection when removed (a full member just goes back to their workspace role).
    if (value === 'remove' && !confirmed && !p.invited && p.workspaceRole === 'limited') { setRemoving(p); return; }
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
                role="combobox" aria-expanded={listOpen} aria-controls="share-suggestions" aria-autocomplete="list"
                aria-activedescendant={listOpen && active >= 0 ? `share-opt-${active}` : undefined}
                onChange={(e) => { setText(e.target.value); setAddError(''); setActive(-1); setClosed(false); }}
                onKeyDown={onAddKey}
                aria-invalid={!!addError} aria-describedby={addError ? 'share-add-error' : undefined} className={field + ' w-full'} />
              {listOpen && (
                <ul id="share-suggestions" data-testid="share-suggestions" role="listbox" aria-label="Suggestions" className="absolute z-10 left-0 right-0 mt-1 border border-border rounded bg-background shadow-lg max-h-56 overflow-y-auto">
                  {suggestions.map((m, n) => (
                    <li key={m.userId} id={`share-opt-${n}`} role="option" aria-selected={active === n}>
                      <button type="button" tabIndex={-1} data-testid={`share-sugg-${m.userId}`} onClick={() => pickRow(n)} className={'w-full text-left px-3 py-2 hover:bg-surface' + (active === n ? ' bg-surface' : '')}>
                        <span className="block text-sm" dir="auto">{m.name}</span>
                        <span className="block text-xs text-text-muted">{m.email} · {WS_LABEL[m.workspaceRole] ?? m.workspaceRole}</span>
                      </button>
                    </li>
                  ))}
                  {isNewEmail && (
                    <li id={`share-opt-${suggestions.length}`} role="option" aria-selected={active === suggestions.length}>
                      <button type="button" tabIndex={-1} data-testid="share-sugg-invite" onClick={() => void add()} className={'w-full text-left px-3 py-2 hover:bg-surface' + (active === suggestions.length ? ' bg-surface' : '')}>
                        <span className="block text-sm">Invite {text.trim()}</span>
                        <span className="block text-xs text-text-muted">After they accept, they join {ws} as a limited member and see only this collection.</span>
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
            <button type="button" data-testid="share-add-btn" disabled={busy} onClick={() => void add()} className="px-4 py-2 pointer-coarse:min-h-11 rounded bg-primary-strong text-white text-sm font-medium disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-focus">Add</button>
          </div>
          <p data-testid="share-viewer-note" className="text-xs text-text-muted mt-1">{VIEWER_SECRETS_NOTE}</p>
          {addError && <p id="share-add-error" data-testid="share-add-error" role="alert" className="text-xs text-danger mt-1">{addError}</p>}
        </div>
      )}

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
            const label = p.invited ? `${p.email} · Invited, waiting for an answer` : `${p.email ? `${p.email} · ` : ''}${WS_LABEL[p.workspaceRole ?? ''] ?? p.workspaceRole}`;
            const back = !p.invited && p.workspaceRole === 'viewer';
            // A stored grant that cannot raise (an editor's) has no effect: shown, not editable.
            const noEffect = p.workspaceRole === 'editor';
            return (
              <li key={k} data-testid={`share-person-${k}`} className="flex items-center gap-2 p-2">
                <span className="w-7 h-7 rounded-full bg-surface border border-border text-xs font-bold flex items-center justify-center shrink-0" aria-hidden="true">{(p.name || p.email || '?')[0].toUpperCase()}</span>
                <span className="min-w-0 flex-1"><span className="block text-sm truncate" dir="auto">{p.name ?? p.email}{p.userId === me ? ' (you)' : ''}</span><span className="block text-xs text-text-muted truncate">{label}</span></span>
                {noEffect ? <span data-testid={`share-person-role-${k}`} className="text-xs text-text-muted shrink-0">Edits through their workspace role</span>
                : manage ? (
                  <select data-testid={`share-person-role-${k}`} aria-label={`Access for ${p.name ?? p.email}`} value={back && p.role === 'viewer' ? 'back' : p.role} disabled={busy} onChange={(e) => void change(p, e.target.value)} className={field + ' shrink-0'}>
                    <option value="editor">Can edit</option>
                    {!back && <option value="viewer">Can view</option>}
                    {back
                      ? <option value="back">Back to workspace role (Viewer)</option>
                      : <option value="remove">Remove access</option>}
                  </select>
                ) : <span data-testid={`share-person-role-${k}`} className="text-xs text-text-muted shrink-0">{p.role === 'editor' ? 'Can edit' : 'Can view'}</span>}
              </li>
            );
          })}
        </ul>
        <p data-testid="share-else-line" className="text-xs text-text-muted mt-2">Everyone else in {ws} has their workspace role, or more. Limited members see it only if they are in the list.</p>
        {attachedEnvs.length ? (
          <p data-testid="share-env-note" className="text-xs text-text-muted mt-2">
            Limited members see only the environments attached to this collection: <bdi>{attachedEnvs.map((e) => e.name).join(', ')}</bdi>.{' '}
            <button type="button" data-testid="share-env-manage" onClick={manageEnvs} className="underline hover:text-text">Open environments (closes this dialog)</button>
          </p>
        ) : (
          <p data-testid="share-env-note" className="text-xs text-warning mt-2">
            Limited members have no environment for this collection.{usedNames.length ? <> Requests use <span className="font-mono" translate="no">{usedNames.map((n) => `{{${n}}}`).join(', ')}</span>, so they will have to type the values.</> : ''}{' '}
            <button type="button" data-testid="share-env-manage" onClick={manageEnvs} className="underline hover:text-text">Open environments (closes this dialog)</button>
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
    </div>
  );
}
