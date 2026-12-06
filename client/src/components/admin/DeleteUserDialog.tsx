import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle } from 'lucide-react';
import api from '../../api/axios';
import { apiErrorMessage } from '../../utils/apiError';
import { useEscape } from '../../hooks/useEscape';
import { useToastStore } from '../../store/toastStore';

interface WorkspaceSummary { _id: string; name: string; isPersonal: boolean; isPublic: boolean }
interface SoloWorkspace extends WorkspaceSummary {
  counts: { collections: number; folders: number; requests: number; environments: number; globalVariables: number };
  collectionNames: string[];
  environmentNames: string[];
}
interface HandoverWorkspace extends WorkspaceSummary {
  otherMemberCount: number;
  newOwner: { _id: string; name: string; email: string; currentRole: string; status: string };
}
interface DeletionPlan { decide: SoloWorkspace[]; handover: HandoverWorkspace[]; empty: WorkspaceSummary[]; memberships: WorkspaceSummary[] }

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const FOCUS = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary';
const WRAP = '[overflow-wrap:anywhere]';
const DANGER_TEXT = 'text-red-600 dark:text-red-400';

function contents({ counts }: SoloWorkspace) {
  const parts = ([
    [counts.collections, 'collection'], [counts.folders, 'folder'], [counts.requests, 'request'],
    [counts.environments, 'environment'], [counts.globalVariables, 'global variable'],
  ] as const).filter(([n]) => n > 0).map(([n, word]) => plural(n, word));
  return parts.join(' · ');
}

const sample = (label: string, names: string[], total: number) =>
  names.length ? `${label}: ${names.join(', ')}${total > names.length ? ` and ${total - names.length} more` : ''}` : '';

function Badges({ w }: { w: WorkspaceSummary }) {
  const cls = 'text-xs px-1.5 py-0.5 rounded border border-border text-text-muted font-normal';
  return (
    <>
      {w.isPersonal && <span className={cls}>Personal</span>}
      {w.isPublic && <span className={cls}>Public</span>}
    </>
  );
}

/**
 * Confirms the deletion of a user. The server says what would happen to their
 * workspaces; when there is nothing to decide or hand over this stays a plain
 * confirmation.
 */
export function DeleteUserDialog({ user, onClose, onDeleted }: {
  user: { _id: string; name: string; email: string };
  onClose: () => void;
  /** The user is gone (deleted now, or already by someone else). */
  onDeleted: () => void;
}) {
  const [plan, setPlan] = useState<DeletionPlan | null>(null);
  const [transfer, setTransfer] = useState<Set<string>>(new Set());
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false); // synchronous guard: state is stale between rapid clicks
  const alive = useRef(true);
  const dialogRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEscape(() => { if (!busyRef.current) onClose(); });

  const load = useCallback(async () => {
    setError('');
    try {
      const { data } = await api.get(`/admin/users/${user._id}/deletion-preview`);
      if (alive.current) setPlan(data);
    } catch (e) {
      if (alive.current) setError(apiErrorMessage(e, 'Could not check what this user owns.'));
    }
  }, [user._id]);

  useEffect(() => {
    alive.current = true;
    const opener = document.activeElement as HTMLElement | null;
    cancelRef.current?.focus(); // the safe choice, so a stray Enter deletes nothing
    load();
    return () => { alive.current = false; opener?.focus?.(); };
  }, [load]);

  const doomed = plan ? plan.decide.filter(w => !transfer.has(w._id)) : [];
  const simple = !!plan && !plan.decide.length && !plan.handover.length;
  const allSelected = !!plan?.decide.length && !doomed.length;

  const submit = async () => {
    if (!plan || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError('');
    dialogRef.current?.focus(); // the buttons are about to be disabled; keep focus inside
    try {
      const { data } = await api.delete(`/admin/users/${user._id}`, {
        data: {
          transferWorkspaceIds: plan.decide.filter(w => transfer.has(w._id)).map(w => w._id),
          deleteWorkspaceIds: doomed.map(w => w._id),
        },
      });
      const notes = [
        data.workspacesTransferred ? `${plural(data.workspacesTransferred, 'workspace')} transferred to you` : '',
        data.workspacesHandedOver ? `${plural(data.workspacesHandedOver, 'workspace')} handed to a member` : '',
        data.workspacesDeleted ? `${plural(data.workspacesDeleted, 'workspace')} deleted` : '',
      ].filter(Boolean).join(', ');
      useToastStore.getState().addToast('success', notes ? `User deleted: ${notes}` : 'User deleted');
      onDeleted();
    } catch (e: any) {
      const message = apiErrorMessage(e, 'Failed to delete user');
      if (e?.response?.status === 404 || !alive.current) {
        useToastStore.getState().addToast('error', message);
        if (alive.current) onDeleted();
        return;
      }
      // The workspaces changed since they were listed: show the new list. Earlier ticks are kept.
      if (e?.response?.data?.plan) setPlan(e.response.data.plan);
      setError(message);
    } finally {
      busyRef.current = false;
      if (alive.current) setBusy(false);
    }
  };

  const trapTab = (e: React.KeyboardEvent) => {
    if (e.key !== 'Tab') return;
    const items = [...dialogRef.current!.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), [tabindex="0"]')];
    if (!items.length) { e.preventDefault(); return; }
    const first = items[0], last = items[items.length - 1];
    const at = document.activeElement;
    if (e.shiftKey && (at === first || at === dialogRef.current)) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && at === last) { e.preventDefault(); first.focus(); }
  };

  const toggle = (id: string, on: boolean) => setTransfer(prev => {
    const next = new Set(prev);
    if (on) next.add(id); else next.delete(id);
    return next;
  });

  const confirmLabel = doomed.length ? `Delete user and ${plural(doomed.length, 'workspace')}` : 'Delete user';

  return createPortal(
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 p-4" role="presentation">
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="delete-user-title"
        aria-describedby="delete-user-description"
        aria-busy={busy || (!plan && !error)}
        data-testid="delete-user-dialog"
        onKeyDown={trapTab}
        className={`bg-background text-text border border-border rounded-lg shadow-xl w-full flex flex-col max-h-[90vh] ${plan && !simple ? 'max-w-2xl' : 'max-w-md'}`}
      >
        <div className="p-6 pb-4 flex items-start gap-3">
          <div className="bg-red-500/10 p-2 rounded-lg shrink-0" aria-hidden="true"><AlertTriangle size={20} className="text-red-500" /></div>
          <div className="min-w-0">
            <h2 id="delete-user-title" className="text-base font-semibold">Delete user</h2>
            <p id="delete-user-description" className={`text-sm text-text-muted mt-1 ${WRAP}`}>
              Delete <strong className="text-text">{user.name}</strong> ({user.email})? This cannot be undone.
            </p>
          </div>
        </div>

        <div className="px-6 overflow-y-auto min-h-0 space-y-5 text-sm">
          {!plan && !error && (
            <div role="status" className="flex items-center gap-2 text-text-muted pb-2">
              <div className="w-4 h-4 rounded-full border-2 border-primary border-t-transparent animate-spin" aria-hidden="true" />
              Checking this user’s workspaces…
            </div>
          )}

          {plan && plan.decide.length > 0 && (
            <section aria-labelledby="delete-user-decide-title">
              <div className="flex items-end justify-between gap-3">
                <h3 id="delete-user-decide-title" className="font-semibold">Workspaces only this user is in ({plan.decide.length})</h3>
                {plan.decide.length > 1 && (
                  <button type="button" data-testid="delete-user-select-all" disabled={busy}
                    onClick={() => setTransfer(allSelected ? new Set() : new Set(plan.decide.map(w => w._id)))}
                    className={`shrink-0 text-xs font-semibold text-text-muted hover:text-text underline rounded ${FOCUS}`}>
                    {allSelected ? 'Clear all' : 'Transfer all to me'}
                  </button>
                )}
              </div>
              <p className="text-text-muted mt-1">Tick a workspace to transfer it to yourself with all its data. <strong className={DANGER_TEXT}>Unticked workspaces are permanently deleted.</strong></p>
              <ul className="mt-2 space-y-2">
                {plan.decide.map(w => {
                  const keep = transfer.has(w._id);
                  const details = [sample('Collections', w.collectionNames, w.counts.collections), sample('Environments', w.environmentNames, w.counts.environments)].filter(Boolean);
                  return (
                    <li key={w._id} data-testid={`delete-user-ws-${w.name}`} data-fate={keep ? 'transfer' : 'delete'}
                      className={`rounded-md border p-3 ${keep ? 'border-border bg-surface' : 'border-red-500/50 bg-red-500/5'}`}>
                      <div className="flex flex-wrap items-center gap-2 font-semibold">
                        <span className={`min-w-0 ${WRAP}`}>{w.name}</span>
                        <Badges w={w} />
                      </div>
                      <div className="text-text-muted mt-1">{contents(w)}</div>
                      {details.map(d => <div key={d} className={`text-xs text-text-muted mt-0.5 ${WRAP}`}>{d}</div>)}
                      <div className="flex flex-wrap items-center justify-between gap-2 mt-2">
                        <label className="flex items-center gap-2 cursor-pointer">
                          <input type="checkbox" data-testid={`delete-user-transfer-${w.name}`} checked={keep} disabled={busy}
                            aria-label={`Transfer to me: ${w.name}`}
                            onChange={e => toggle(w._id, e.target.checked)} />
                          <span>Transfer to me</span>
                        </label>
                        <span className={`text-xs font-semibold ${keep ? 'text-green-700 dark:text-green-400' : DANGER_TEXT}`}>
                          {keep ? 'Will be transferred to you' : 'Will be permanently deleted'}
                        </span>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

          {plan && plan.handover.length > 0 && (
            <section aria-labelledby="delete-user-handover-title">
              <h3 id="delete-user-handover-title" className="font-semibold">Shared workspaces that get a new owner ({plan.handover.length})</h3>
              <p className="text-text-muted mt-1">These have other members, so they are kept.</p>
              <ul className="mt-2 rounded-md border border-border divide-y divide-border">
                {plan.handover.map(w => (
                  <li key={w._id} data-testid={`delete-user-handover-${w.name}`} className="p-3">
                    <div className="flex flex-wrap items-center gap-2 font-semibold">
                      <span className={`min-w-0 ${WRAP}`}>{w.name}</span>
                      <Badges w={w} />
                    </div>
                    <div className={`text-text-muted mt-1 ${WRAP}`}>
                      New owner: <strong className="text-text">{w.newOwner.name}</strong> ({w.newOwner.email})
                      {w.newOwner.currentRole === 'owner' ? ', already an owner' : `, currently ${w.newOwner.currentRole}`}
                      {w.newOwner.status !== 'active' && <span className={DANGER_TEXT}> · this account is {w.newOwner.status}</span>}
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {plan && plan.empty.length > 0 && (
            <p data-testid="delete-user-empty" className={`text-text-muted ${WRAP}`}>
              {plural(plan.empty.length, 'empty workspace')} will be deleted with the user: {plan.empty.slice(0, 10).map(w => w.name).join(', ')}
              {plan.empty.length > 10 ? ` and ${plan.empty.length - 10} more` : ''}.
            </p>
          )}
          {plan && plan.memberships.length > 0 && (
            <p className="text-text-muted">The user is also removed from {plural(plan.memberships.length, 'workspace')} owned by others.</p>
          )}
        </div>

        <div className="p-6 pt-4 space-y-3">
          {error && <div role="alert" data-testid="delete-user-error" className={`bg-red-500/10 border border-red-500/30 p-2 rounded text-sm ${DANGER_TEXT}`}>{error}</div>}
          {plan && plan.decide.length > 0 && (
            <div role="status" data-testid="delete-user-summary" tabIndex={0}
              className={`text-sm rounded border p-2 max-h-24 overflow-y-auto ${WRAP} ${FOCUS} ${doomed.length ? `border-red-500/50 bg-red-500/10 ${DANGER_TEXT}` : 'border-border text-text-muted'}`}>
              {doomed.length
                ? <><strong>{plural(doomed.length, 'workspace')} will be permanently deleted with all data:</strong> {doomed.map(w => w.name).join(', ')}</>
                : 'No workspace with content will be deleted.'}
            </div>
          )}
          <div className="flex flex-wrap gap-3 justify-end">
            <button ref={cancelRef} type="button" data-testid="confirm-cancel-btn" onClick={onClose} disabled={busy}
              className={`px-4 py-2 text-sm rounded-lg hover:bg-border border border-border transition-colors disabled:opacity-60 ${FOCUS}`}>
              Cancel
            </button>
            {!plan && error ? (
              <button type="button" data-testid="delete-user-retry" onClick={load} className={`px-4 py-2 text-sm rounded-lg bg-primary-strong hover:bg-primary-strong-hover text-white font-medium ${FOCUS}`}>
                Try again
              </button>
            ) : (
              <button type="button" data-testid="confirm-btn" onClick={submit} disabled={!plan || busy}
                className={`px-4 py-2 text-sm rounded-lg bg-red-600 hover:bg-red-700 text-white font-medium transition-colors disabled:opacity-60 flex items-center gap-2 ${FOCUS}`}>
                {busy && <span className="w-4 h-4 rounded-full border-2 border-white border-t-transparent animate-spin" aria-hidden="true" />}
                {busy ? 'Deleting…' : confirmLabel}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
