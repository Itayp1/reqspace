import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CircleCheck, Download, Info, Monitor, RefreshCw, TriangleAlert, X } from 'lucide-react';
import { Button } from '../ui/Button';
import { DialogPanel } from '../ui/Dialog';
import { ModalOverlay } from './ModalOverlay';
import { useAuthStore } from '../../store/authStore';
import { describeCounts } from '../../localBackend/backup';
import { enterGuestMode, guestModeAllowed, useIsGuest } from '../../utils/guestMode';
import { exportEverything, showLocalFlash } from '../../utils/localBackup';
import { closeMove, deleteLocalWork, dismissKeptBar, keepLocal, moveLocalWork, offerMoveAfterSignIn, openMove, refreshLocalState, useLocalMove } from '../../utils/localMove';

/** The dialogs of the move (spec 4.3) and the read-again of the local work after a sign-in. Copy: docs/plans/guest-mode-prototype.html. */
export function LocalMoveHost() {
  const userId = useAuthStore((s) => (s.user && !s.user.isGuest ? s.user.id : null));
  const workspaces = useAuthStore((s) => s.workspaces);
  const { step, origin, wsId, counts, note, detail, skipped } = useLocalMove();
  const [choice, setChoice] = useState<'move' | 'keep'>('move');
  const [picked, setPicked] = useState('');
  const count = describeCounts(counts ?? { collections: 0, requests: 0, environments: 0, history: 0 }) ?? 'nothing';
  const them = counts && counts.collections + counts.environments === 1 ? 'it' : 'them';
  const signup = origin === 'signup';
  const target = workspaces.find((w) => w._id === (picked || wsId));

  // The page reloads after every sign-in: the marker the pages left tells this load it follows one.
  useEffect(() => {
    if (!userId || !workspaces.length) return;
    showLocalFlash();
    void offerMoveAfterSignIn();
  }, [userId, workspaces.length]);
  useEffect(() => { if (step === 'choice') { setChoice('move'); setPicked(''); } }, [step]);

  if (!step) return null;
  const shell = (testid: string, title: React.ReactNode, body: React.ReactNode, foot: React.ReactNode, locked = false) => (
    <ModalOverlay z="z-[300]" onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); if (!locked) (step === 'choice' ? keepLocal : closeMove)(); } }}>
      <DialogPanel role="dialog" aria-modal="true" aria-labelledby="move-title" data-testid={testid} className="max-w-md p-5">
        <h2 id="move-title" className="flex items-center gap-2 text-lg font-semibold">{title}</h2>
        <div className="mt-3 space-y-3 text-sm">{body}</div>
        <div className="mt-5 flex flex-wrap items-center justify-end gap-2">{foot}</div>
      </DialogPanel>
    </ModalOverlay>
  );

  if (step === 'delete') {
    return shell('delete-local-confirm', <><TriangleAlert className="w-4 h-4 text-warning" aria-hidden="true" /> Delete local data?</>,
      <>
        <p>This deletes from this browser: {count}, your global variables and your settings.</p>
        <p className="font-semibold">It isn't in any account, so it can't be brought back.</p>
      </>,
      <>
        <Button variant="ghost" autoFocus data-testid="delete-local-cancel" onClick={() => openMove(origin)}>Cancel</Button>
        <Button variant="secondary" data-testid="delete-local-export" onClick={exportEverything}><Download className="w-3.5 h-3.5" aria-hidden="true" /> Export first</Button>
        <Button variant="danger" data-testid="delete-local-yes" onClick={() => void deleteLocalWork()}>Delete local data</Button>
      </>);
  }

  if (step === 'progress') {
    return shell('move-progress-dialog', 'Moving your work to your account',
      <>
        <p>Moving {count} to <b dir="auto">{target?.name}</b>.</p>
        <div role="progressbar" aria-label="Moving" className="h-1.5 rounded bg-hover overflow-hidden" data-testid="move-progress"><i className="block h-full w-1/2 bg-primary animate-pulse" /></div>
        <span className="block text-xs text-text-muted" data-testid="move-step">{note}</span>
        <span className="block text-xs text-text-muted">Keep this tab open until it's done.</span>
      </>, null, true);
  }

  if (step === 'failed') {
    return shell('move-failed', <><TriangleAlert className="w-4 h-4 text-warning" aria-hidden="true" /> Your work wasn't moved</>,
      <>
        {signup && <p>Your account is ready.</p>}
        <p>{detail} Nothing was lost: your work is still in this browser.</p>
      </>,
      <>
        <Button variant="ghost" data-testid="move-later" onClick={closeMove}>Later</Button>
        <Button autoFocus data-testid="move-retry" onClick={() => void moveLocalWork(wsId)}><RefreshCw className="w-3.5 h-3.5" aria-hidden="true" /> Try again</Button>
      </>);
  }

  if (step === 'done') {
    return shell('move-done', <><CircleCheck className="w-4 h-4 text-success" aria-hidden="true" /> Your work is in your account</>,
      <>
        <p>Everything from this browser is now in <b dir="auto">{target?.name}</b>. You'll find it on every device where you sign in.</p>
        {skipped.length > 0 && (
          <div data-testid="move-skipped" className="flex items-start gap-2 rounded border border-warning/40 bg-warning-subtle p-2">
            <TriangleAlert className="w-4 h-4 shrink-0 text-warning" aria-hidden="true" />
            <span>Not moved: the global variable{skipped.length > 1 ? 's' : ''} {skipped.map((k, i) => <span key={k}>{i ? ', ' : ''}<span className="font-mono">{k}</span></span>)}, because this workspace already has {skipped.length > 1 ? 'them' : 'one with that name'}. The workspace's value was kept.</span>
          </div>
        )}
      </>,
      <Button autoFocus data-testid="move-done-ok" onClick={closeMove}>Done</Button>);
  }

  const title = signup ? 'Move your work to your account?' : origin === 'signin' ? 'You have work saved in this browser' : 'Move your work from this browser';
  const lead = signup ? `Your account is ready. You also have work saved in this browser: ${count}.`
    : origin === 'signin' ? `${count} were made before you signed in.` : `${count} are saved only in this browser.`;
  const choiceClass = (on: boolean) => `flex items-start gap-2 rounded-lg border p-3 cursor-pointer ${on ? 'border-primary bg-hover' : 'border-border'}`;
  return shell('move-choice', <><Monitor className="w-4 h-4" aria-hidden="true" /> {title}</>,
    <>
      <p data-testid="move-counts">{lead} What should happen to {them}?</p>
      <label className={choiceClass(choice === 'move')} data-testid="move-opt-move">
        <input type="radio" name="mv" checked={choice === 'move'} onChange={() => setChoice('move')} className="mt-1" />
        <div className="flex-1 min-w-0 space-y-1">
          <b>{signup ? 'Move to my account' : 'Move to a workspace'}</b>
          {!signup && (
            <select data-testid="move-ws" aria-label="Workspace" dir="auto" value={target?._id ?? ''} onChange={(e) => { setPicked(e.target.value); setChoice('move'); }}
              className="block w-full p-1.5 border border-border rounded bg-background text-sm">
              {workspaces.map((w) => <option key={w._id} value={w._id} dir="auto" disabled={w.myRole === 'viewer' || w.myRole === 'limited'}>{w.name}{w.isPersonal ? ' (personal)' : w.myRole === 'viewer' ? ' (view only)' : ''}</option>)}
            </select>
          )}
          <span className="block text-xs text-text-muted" data-testid="move-leaves">{signup ? 'It goes to your personal workspace. It leaves this browser and lives in your account, on every device where you sign in.' : "It leaves this browser and lives in your account. It's added next to what's already there; nothing is replaced."}</span>
        </div>
      </label>
      <label className={choiceClass(choice === 'keep')} data-testid="move-opt-keep">
        <input type="radio" name="mv" checked={choice === 'keep'} onChange={() => setChoice('keep')} className="mt-1" />
        <div><b>Keep it on this device for now</b><span className="block text-xs text-text-muted">It stays in this browser only. You can move it later from Settings.</span></div>
      </label>
    </>,
    <>
      <Button variant="ghost" className="text-danger mr-auto" data-testid="move-delete" onClick={() => useLocalMove.setState({ step: 'delete' })}>Delete it…</Button>
      <Button autoFocus data-testid="move-continue" disabled={choice === 'move' && (!target || target.myRole === 'viewer' || target.myRole === 'limited')}
        onClick={() => (choice === 'keep' ? keepLocal() : void moveLocalWork(target!._id))}>{signup ? 'Move to my account' : 'Move'}</Button>
    </>);
}

/** What the signed-in user still has in this browser (only saved requests count for the reminder). */
export function useLocalWork() {
  const isGuest = useIsGuest();
  const hasWork = useLocalMove((s) => s.hasWork);
  return !isGuest && hasWork;
}

/** The bar under the header while work kept in this browser waits: "Move to a workspace…". It comes back at the next sign-in. */
export function LocalWorkBar() {
  const waiting = useLocalWork();
  const counts = useLocalMove((s) => s.counts);
  const dismissed = useLocalMove((s) => s.keptDismissed);
  if (!waiting || dismissed) return null;
  return (
    <div role="status" data-testid="notice-kept" className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1.5 text-xs border-b border-border bg-info-subtle">
      <Monitor className="w-4 h-4 shrink-0 text-info" aria-hidden="true" />
      <span className="flex-1 min-w-[12rem]">Work you made without an account ({describeCounts(counts!)}) is still saved only in this browser.</span>
      <Button size="sm" variant="secondary" data-testid="notice-kept-openMoveDialog" onClick={() => openMove('later')}>Move to a workspace…</Button>
      <button type="button" data-testid="notice-dismiss" aria-label="Dismiss" title="Dismiss" className="p-1 rounded hover:bg-hover" onClick={dismissKeptBar}><X className="w-4 h-4" aria-hidden="true" /></button>
    </div>
  );
}

/** Sign-in and register pages: a visitor with saved requests is told what happens to them. */
export function LocalWorkNote({ kind }: { kind: 'login' | 'register' }) {
  const isGuest = useIsGuest();
  const counts = useLocalMove((s) => s.counts);
  const hasWork = useLocalMove((s) => s.hasWork);
  useEffect(() => { if (isGuest) void refreshLocalState(); }, [isGuest]);
  if (!isGuest || !hasWork) return null;
  return (
    <div data-testid={`${kind}-local-info`} className="flex items-start gap-2 rounded border border-info/40 bg-info-subtle p-2 mb-4 text-sm">
      <Info className="w-4 h-4 mt-0.5 shrink-0 text-info" aria-hidden="true" />
      <span>{kind === 'register'
        ? `You have work saved in this browser (${describeCounts(counts!)}). After you create your account, you choose whether to move it there.`
        : 'You have work saved in this browser. After you sign in, you choose where it goes.'}</span>
    </div>
  );
}

/** A guest who has work in this browser and came to the sign-in or sign-up page. */
export function useReturningGuest() {
  const isGuest = useIsGuest();
  const hasWork = useLocalMove((s) => s.hasWork);
  useEffect(() => { if (isGuest) void refreshLocalState(); }, [isGuest]);
  return isGuest && hasWork;
}

/** "Continue without an account": back to the app as a guest (only while the server has guest mode on). */
export function ContinueWithoutAccount({ enabled }: { enabled: boolean }) {
  const navigate = useNavigate();
  const returning = useReturningGuest();
  if (!enabled || !guestModeAllowed()) return null;
  return (
    <button type="button" data-testid="auth-continue-guest" onClick={() => { if (!useAuthStore.getState().user?.isGuest) enterGuestMode(); navigate('/'); }}
      className="w-full mt-3 text-sm text-text-muted hover:underline focus-visible:ring-2 focus-visible:ring-focus rounded">
      {returning ? 'Back to my work in this browser' : 'Continue without an account'}
    </button>
  );
}
