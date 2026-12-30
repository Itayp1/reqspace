import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import api, { beginSignOut } from '../api/axios';
import { AuthShell, authCard } from '../components/common/AuthShell';
import { useAuthStore } from '../store/authStore';
import { useToastStore } from '../store/toastStore';
import { joinedHere, useInviteStore } from '../store/inviteStore';
import { inviteExpiry, inviteTitle, joinedNotice, toError, type InviteError } from '../utils/inviteText';
import InviteSignUp from './InviteSignUp';

interface Invite { workspaceId: string; workspaceName: string; role: string; invitedByName: string; expiresAt: string; alreadyMember: boolean; collectionName?: string; otherAccount?: boolean; sentTo?: string }
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

const btnPrimary = 'w-full bg-primary-strong text-white px-4 py-2 rounded hover:bg-primary-strong-hover disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2';
const btnSecondary = 'w-full border border-border px-4 py-2 rounded hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus';

export default function InvitePage() {
  const { token = '' } = useParams();
  // A guest has no account: the same page as a signed-out visitor.
  const signedOut = useAuthStore(s => !s.user || !!s.user.isGuest);
  return <AuthShell>{signedOut ? <InviteSignUp token={token} /> : <JoinInvite token={token} />}</AuthShell>;
}

function JoinInvite({ token }: { token: string }) {
  const navigate = useNavigate();
  const [invite, setInvite] = useState<Invite | null>(null);
  const [error, setError] = useState<InviteError | null>(null);
  const [joining, setJoining] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // Until a forced password change is done the server refuses every data call, this one included.
  const locked = useAuthStore(s => !!s.user?.mustChangePassword);
  const me = useAuthStore(s => s.user?.email);

  // A mailed link for another address: sign out and open it again, signed out.
  const switchAccount = async () => {
    beginSignOut();
    try { await api.post('/auth/logout'); } catch { /* unreachable: the page load below shows it */ }
    window.location.assign(`/invite/${encodeURIComponent(token)}`);
  };

  useEffect(() => {
    setInvite(null);
    setError(null);
    if (locked) return;
    api.get(`/invite-links/${encodeURIComponent(token)}`)
      .then(r => setInvite(r.data))
      .catch(e => setError(toError(e)));
  }, [token, attempt, locked]);

  // Refresh the workspace list, make the joined workspace active, go to the app.
  const open = async (inv: Invite, toast: boolean) => {
    const { data } = await api.get('/workspaces');
    const auth = useAuthStore.getState();
    auth.setWorkspaces(data);
    void useInviteStore.getState().load(); // joining by link used up an email invite to the same workspace
    auth.setActiveWorkspace(data.find((w: any) => w._id === inv.workspaceId) || auth.activeWorkspace);
    if (toast) {
      const { title, text } = joinedNotice(inv, false);
      useToastStore.getState().addToast('success', text || title, undefined, text ? title : undefined);
    }
    navigate('/');
  };

  const join = async () => {
    if (joining || !invite) return;
    setJoining(true);
    try {
      joinedHere.add(invite.workspaceId);
      await api.post(`/invite-links/${encodeURIComponent(token)}/accept`);
      await open(invite, true);
    } catch (e) {
      joinedHere.delete(invite.workspaceId);
      setError(toError(e));
      setJoining(false);
    }
  };

  const state = error ? 'error' : !invite ? 'loading' : invite.otherAccount ? 'other' : invite.alreadyMember ? 'member' : 'ready';

  return (
      <div data-testid="invite-page" data-state={state} className={authCard}>
        {state === 'loading' && (
          <div role="status" className="flex flex-col items-center gap-3 text-text-muted">
            <div className="animate-spin motion-reduce:animate-none rounded-full h-8 w-8 border-t-2 border-b-2 border-primary" />
            <span>Loading invite…</span>
          </div>
        )}
        {state === 'error' && error && (
          <div role="alert" data-testid="invite-error" className="flex flex-col gap-3 text-center">
            <h1 className="text-xl font-bold text-text">{error.title}</h1>
            <p className="text-sm text-text-muted">{error.body}</p>
            {error.retry && <button data-testid="invite-retry-btn" onClick={() => setAttempt(a => a + 1)} className={btnPrimary}>Try again</button>}
            <button data-testid="invite-home-btn" onClick={() => navigate('/')} className={error.retry ? btnSecondary : btnPrimary}>Go to reqSpace</button>
          </div>
        )}
        {state === 'other' && invite && (
          <div data-testid="invite-other-account" className="flex flex-col gap-3 text-center">
            <h1 className="text-xl font-bold text-text">This invite is for another email</h1>
            <p className="text-sm text-text-muted">It was sent to <b className="[overflow-wrap:anywhere]"><bdi>{invite.sentTo}</bdi></b>. You are signed in as <b className="[overflow-wrap:anywhere]"><bdi>{me}</bdi></b>.</p>
            <button data-testid="invite-switch-account" onClick={() => void switchAccount()} className={btnPrimary}>Sign out and continue</button>
            <button data-testid="invite-home-btn" onClick={() => navigate('/')} className={btnSecondary}>Go to reqSpace</button>
          </div>
        )}
        {state === 'member' && invite && (
          <div className="flex flex-col gap-3 text-center">
            <h1 data-testid="invite-title" className="text-xl font-bold text-balance break-words">You are already a member of <bdi>{invite.workspaceName}</bdi></h1>
            <p className="text-sm text-text-muted">Your role stays {cap(invite.role)}.</p>
            <button data-testid="invite-open-btn" autoFocus onClick={() => open(invite, false).catch(e => setError(toError(e)))} className={btnPrimary}>Open workspace</button>
          </div>
        )}
        {state === 'ready' && invite && (
          <form onSubmit={e => { e.preventDefault(); join(); }} className="flex flex-col gap-3">
            <h1 data-testid="invite-title" className="text-xl font-bold text-center text-balance break-words">
              {inviteTitle(invite)}
            </h1>
            <p className="text-sm text-text-muted text-center">
              This invite expires {inviteExpiry(invite.expiresAt)}.
            </p>
            <button data-testid="invite-join-btn" type="submit" autoFocus disabled={joining} className={btnPrimary}>{joining ? 'Joining…' : invite.collectionName ? 'Open collection' : 'Join workspace'}</button>
            <button data-testid="invite-decline-btn" type="button" onClick={() => navigate('/')} className={btnSecondary}>Not now</button>
          </form>
        )}
      </div>
  );
}
