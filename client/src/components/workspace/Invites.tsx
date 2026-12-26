import { useEffect, useState, type ReactNode } from 'react';
import { User, X } from 'lucide-react';
import { useInviteStore, firstSignInPending, firstSignInDone, type Invite } from '../../store/inviteStore';
import { useAuthStore } from '../../store/authStore';
import { useEscape } from '../../hooks/useEscape';
import { AuthShell, authCard } from '../common/AuthShell';
import { ModalOverlay } from '../common/ModalOverlay';
import { DialogPanel } from '../ui/Dialog';
import { Button, IconButton } from '../ui/Button';

const WHAT: Record<string, string> = {
  viewer: 'You can view and send requests, not change them.',
  limited: 'You see only the collections shared with you.',
  editor: 'You can change requests, collections and environments.',
  owner: 'You can change everything and manage members.',
};
const WHY = 'Accept only from people you know. Scripts saved in a workspace run when you send its requests.';
const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
export function ago(when: string) {
  const days = Math.round((Date.parse(when) - Date.now()) / 86_400_000) || 0;
  return days > -7 ? rtf.format(days, 'day') : days > -31 ? rtf.format(Math.round(days / 7), 'week') : rtf.format(Math.round(days / 30), 'month');
}
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const Ws = ({ inv }: { inv: Invite }) => <bdi>{inv.workspaceName}</bdi>;
const By = ({ inv }: { inv: Invite }) => <bdi>{inv.invitedByName}</bdi>;

function InviteCard({ inv }: { inv: Invite }) {
  const { busy, accept, decline } = useInviteStore();
  return (
    <div data-testid={`invite-item-${inv.id}`} className="border border-border rounded-lg p-3 text-sm flex flex-col gap-2 text-left">
      <div className="break-words">
        <b><Ws inv={inv} /></b>
        <span className="block text-xs text-text-muted"><By inv={inv} /> ({inv.invitedByEmail}) invited you {ago(inv.invitedAt)} as {cap(inv.role)}. {WHAT[inv.role]}</span>
      </div>
      <div className="flex gap-2">
        <Button size="sm" data-testid={`invite-accept-${inv.id}`} aria-label={`Accept the invite to ${inv.workspaceName}`} disabled={!!busy} onClick={() => void accept(inv)}>{busy === inv.id ? 'Accepting…' : 'Accept'}</Button>
        <Button size="sm" variant="secondary" data-testid={`invite-decline-${inv.id}`} aria-label={`Decline the invite to ${inv.workspaceName}`} disabled={!!busy} onClick={() => void decline(inv)}>Decline</Button>
      </div>
    </div>
  );
}

/** Under the top bar, where the guest notice is. It takes no focus; X hides it until the next visit. */
export function InviteBar() {
  const { invites, hidden, busy, accept, decline, hideBar, setDialog } = useInviteStore();
  if (!invites.some((i) => !hidden.includes(i.id))) return null;
  const one = invites.length === 1 ? invites[0] : null;
  return (
    <div role="status" data-testid="invite-bar" className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-1.5 pl-4 pr-2 text-[13px] bg-info-subtle border-b border-border">
      <User className="w-4 h-4 shrink-0 text-info" aria-hidden="true" />
      <span className="flex-1 min-w-[12rem] break-words" data-testid="invite-bar-text">
        {one ? <><b><By inv={one} /></b> ({one.invitedByEmail}) invited you to “<b><Ws inv={one} /></b>” as {cap(one.role)}.</> : <>You have <b>{invites.length} workspace invites</b>.</>}
      </span>
      <span className="flex gap-1.5">
        {one ? <>
          <Button size="sm" data-testid="invite-accept" disabled={!!busy} onClick={() => void accept(one)}>{busy === one.id ? 'Accepting…' : 'Accept'}</Button>
          <Button size="sm" variant="secondary" data-testid="invite-decline" disabled={!!busy} onClick={() => void decline(one)}>Decline</Button>
        </> : <Button size="sm" data-testid="invite-review" onClick={() => setDialog(true)}>See invites</Button>}
      </span>
      <IconButton size="sm" data-testid="invite-bar-hide" aria-label="Hide for now" title="Hide for now. The invite stays under the workspace name." onClick={hideBar}><X className="w-4 h-4" aria-hidden="true" /></IconButton>
    </div>
  );
}

export function InvitesDialog() {
  const { invites, dialogOpen, setDialog } = useInviteStore();
  const open = dialogOpen && invites.length > 0;
  useEscape(() => setDialog(false), open);
  if (!open) return null;
  return (
    <ModalOverlay outsideAlways onClick={(e) => { if (e.target === e.currentTarget) setDialog(false); }}>
      <DialogPanel role="dialog" aria-modal="true" aria-labelledby="invites-title" data-testid="invites-dialog" className="max-w-md max-h-full p-5 gap-3">
        <h2 id="invites-title" className="text-lg font-semibold">Workspace invites</h2>
        <div className="flex flex-col gap-2.5 overflow-y-auto min-h-0">{invites.map((i) => <InviteCard key={i.id} inv={i} />)}</div>
        <p className="text-xs text-text-muted">{WHY}</p>
        <div className="flex justify-end"><Button variant="secondary" data-testid="invites-close" onClick={() => setDialog(false)}>Close</Button></div>
      </DialogPanel>
    </ModalOverlay>
  );
}

// The heading, not a button: a second Enter from the sign-in form must not answer an invite.
const focusHeading = (el: HTMLHeadingElement | null) => el?.focus();

function InvitesPage({ onLater }: { onLater: () => void }) {
  const { invites, busy, accept, decline } = useInviteStore();
  const one = invites.length === 1 ? invites[0] : null;
  // The last invite answered with Accept: the app opens on the workspace just joined.
  const take = async (inv: Invite) => {
    if (!(await accept(inv)) || useInviteStore.getState().invites.length) return;
    const auth = useAuthStore.getState();
    auth.setActiveWorkspace(auth.workspaces.find((w) => w._id === inv.workspaceId) || auth.activeWorkspace);
  };
  return (
    <AuthShell>
      <div data-testid="invite-page" className={`${authCard} flex flex-col gap-3 text-center`}>
        {one ? <>
          <h1 data-testid="invite-title" tabIndex={-1} ref={focusHeading} className="text-xl font-bold text-balance break-words outline-none"><By inv={one} /> invited you to join <Ws inv={one} /> as {cap(one.role)}</h1>
          <p className="text-sm text-text-muted break-all">{one.invitedByEmail}</p>
          <p className="text-sm text-text-muted">{WHAT[one.role]}</p>
          <p className="text-xs text-text-muted">{WHY}</p>
          <Button size="lg" data-testid="invite-accept" disabled={!!busy} onClick={() => void take(one)}>{busy ? 'Accepting…' : 'Accept'}</Button>
          <Button size="lg" variant="secondary" data-testid="invite-decline" disabled={!!busy} onClick={() => void decline(one)}>Decline</Button>
        </> : <>
          <h1 data-testid="invite-title" tabIndex={-1} ref={focusHeading} className="text-xl font-bold outline-none">You have {invites.length} workspace invites</h1>
          {invites.map((i) => <InviteCard key={i.id} inv={i} />)}
          <p className="text-xs text-text-muted">{WHY}</p>
        </>}
        <Button size="lg" variant="ghost" data-testid="invite-later" onClick={onLater}>Decide later</Button>
      </div>
    </AuthShell>
  );
}

/** Around the app: loads the invites, and on the first sign in shows them on their own page before anything else. */
export function InvitesGate({ children }: { children: ReactNode }) {
  const userId = useAuthStore((s) => s.user?.id);
  const skip = useAuthStore((s) => !!s.user?.isGuest || !!s.user?.mustChangePassword);
  const { invites, loaded, load } = useInviteStore();
  const [first, setFirst] = useState(firstSignInPending);
  const done = () => { firstSignInDone(); setFirst(false); };

  useEffect(() => { if (userId && !skip) void load(); }, [userId, skip, load]);
  useEffect(() => { if (first && loaded && !invites.length) done(); }, [first, loaded, invites.length]); // eslint-disable-line react-hooks/exhaustive-deps

  if (first && !skip) {
    if (!loaded) return <div role="status" className="p-8 text-text-muted">Loading...</div>;
    if (invites.length) return <InvitesPage onLater={done} />;
  }
  return <>{children}<InvitesDialog /></>;
}
