import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '../api/axios';
import { authCard } from '../components/common/AuthShell';
import OAuthButtons, { enabledOAuthProviders } from '../components/common/OAuthButtons';
import { useAuthConfig } from '../utils/useAuthConfig';
import { markSignedIn } from '../utils/localMove';
import { rememberJoined, rememberReturnTo, takeReturnTo } from '../utils/returnTo';
import { sessionCookieStored, SESSION_COOKIE_BLOCKED_MESSAGE } from '../utils/sessionCookie';
import { inviteExpiry, inviteTitle, joinedNotice, toError, type InviteError } from '../utils/inviteText';

// `email` and `hasAccount` come only with a mailed link: the address is fixed, and an account signs in instead.
interface Invite { workspaceName: string; role: string; invitedByName: string; expiresAt: string; signUp: boolean; collectionName?: string; email?: string; hasAccount?: boolean }
type Field = 'name' | 'email' | 'password';

const btnPrimary = 'w-full bg-primary-strong text-white px-4 py-2 rounded hover:bg-primary-strong-hover disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2';
const btnSecondary = 'w-full border border-border px-4 py-2 rounded hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus';
const input = 'w-full p-2 border border-border rounded bg-background text-text focus:outline-none focus:border-focus focus-visible:ring-2 focus-visible:ring-focus aria-[invalid=true]:border-danger dark:aria-[invalid=true]:border-danger';

const problem = (name: string, email: string, password: string): [Field, string] | null =>
  !name.trim() ? ['name', 'Enter your name.']
    : /[<>]/.test(name) ? ['name', 'Name cannot contain < or > characters.']
      : !/^\S+@\S+\.\S+$/.test(email.trim()) ? ['email', 'Enter a valid email, like you@example.com.']
        : password.length < 8 ? ['password', 'Password must be at least 8 characters long.'] : null;

/** /invite/:token for someone who is not signed in (a guest too): create an account and join, or sign in and come back. */
export default function InviteSignUp({ token }: { token: string }) {
  const navigate = useNavigate();
  const url = `/invite-links/${encodeURIComponent(token)}/signup`;
  const { config } = useAuthConfig();
  const [invite, setInvite] = useState<Invite | null>(null);
  const [error, setError] = useState<InviteError | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [form, setForm] = useState({ name: '', email: '', password: '' });
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const [bad, setBad] = useState<Field | null>(null);
  const [taken, setTaken] = useState('');
  const refs = { name: useRef<HTMLInputElement>(null), email: useRef<HTMLInputElement>(null), password: useRef<HTMLInputElement>(null) };

  // A link that can never be joined is not something to come back to after signing in; a used one may be (a member).
  const dead = (e: any) => {
    const err = toError(e);
    if (!err.retry && !err.used) takeReturnTo();
    setError(err);
  };

  useEffect(() => {
    setInvite(null);
    setError(null);
    rememberReturnTo(`/invite/${token}`); // "I already have an account" and SSO come back here
    api.get(url).then(({ data }: { data: Invite }) => {
      // The invited address has an account: sign in first, then back here.
      if (data.hasAccount) return navigate('/login', { state: { email: data.email, invited: true }, replace: true });
      if (data.email) setForm(f => ({ ...f, email: data.email! }));
      setInvite(data);
    }).catch(dead);
  }, [token, attempt]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (invite?.signUp) refs.name.current?.focus(); }, [invite]); // eslint-disable-line react-hooks/exhaustive-deps

  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm(f => ({ ...f, [k]: e.target.value }));
  const flag = (field: Field | null) => {
    setBad(field);
    if (field) refs[field].current?.focus();
  };

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || !invite) return;
    const wrong = problem(form.name, form.email, form.password);
    setTaken('');
    setFailure(wrong?.[1] ?? '');
    flag(wrong?.[0] ?? null);
    if (wrong) return;
    setBusy(true);
    try {
      const { data } = await api.post(url, { name: form.name.trim(), email: form.email.trim(), password: form.password });
      if (!(await sessionCookieStored())) {
        setFailure(SESSION_COOKIE_BLOCKED_MESSAGE);
        setBusy(false);
        return;
      }
      takeReturnTo();
      markSignedIn('signup'); // a guest's work in this browser is offered to the new account
      rememberJoined({ workspaceId: data.workspaceId, ...joinedNotice(data, true) });
      window.location.assign('/'); // a fresh load, as after every sign-in
    } catch (err: any) {
      const status = err?.response?.status;
      const body = err?.response?.data;
      setBusy(false);
      if (status === 410 || status === 404) return dead(err);
      if (body?.code === 'INVITE_SIGNUP_OFF') return setInvite({ ...invite, signUp: false });
      if (body?.code === 'EMAIL_TAKEN') { setTaken(form.email.trim()); setBad('email'); return; }
      setFailure(!err?.response ? 'No answer from the server. Check your connection and try again.'
        : status === 403 || status === 429 ? body?.message
          : body?.issues?.[0]?.message ?? 'Could not create your account. Try again.');
    }
  };

  // The address goes in router state, never in the URL (history, server logs).
  const signIn = (email = '') => navigate('/login', { state: { email } });
  const invalid = (k: Field) => bad === k ? { 'aria-invalid': true, 'aria-describedby': 'join-problem' } : {};
  const providers = enabledOAuthProviders(config);
  const state = error ? 'error' : !invite ? 'loading' : invite.signUp ? 'signup' : 'signin';

  return (
    <div data-testid="invite-page" data-state={state} className={authCard}>
      {state === 'loading' && (
        <div role="status" className="flex flex-col items-center gap-3 text-text-muted">
          <div className="animate-spin motion-reduce:animate-none rounded-full h-8 w-8 border-t-2 border-b-2 border-primary" />
          <span>Loading invite…</span>
        </div>
      )}
      {error && (
        <div role="alert" data-testid="invite-error" className="flex flex-col gap-3 text-center">
          <h1 className="text-xl font-bold text-text">{error.title}</h1>
          <p className="text-sm text-text-muted">{error.body}</p>
          {error.retry && <button data-testid="invite-retry-btn" onClick={() => setAttempt(a => a + 1)} className={btnPrimary}>Try again</button>}
          <button data-testid="invite-signin-btn" onClick={() => signIn()} className={error.retry ? btnSecondary : btnPrimary}>Sign in</button>
        </div>
      )}
      {!error && invite && (
        <form onSubmit={create} noValidate className="flex flex-col gap-3">
          <h1 data-testid="invite-title" className="text-xl font-bold text-center text-balance break-words">{inviteTitle(invite)}</h1>
          <p className="text-sm text-text-muted text-center">
            {invite.signUp ? <>Create an account to {invite.collectionName ? 'open it' : 'join'}.<br /></> : <>Sign in to join.<br /></>}
            This invite expires {inviteExpiry(invite.expiresAt)}.
          </p>
          {!invite.signUp && <button type="button" data-testid="invite-signin-btn" autoFocus onClick={() => signIn()} className={btnPrimary}>Sign in</button>}
          {invite.signUp && <>
            {taken && (
              <div id="join-problem" role="alert" data-testid="join-email-taken" className="bg-info-subtle border border-info/30 rounded-md p-3 text-sm">
                <p className="font-semibold">You may already have an account</p>
                <p>We can't create a new account with <bdi className="break-all">{taken}</bdi>. If this is your email, sign in. Your invite waits for you.</p>
                <button type="button" data-testid="join-signin-instead" autoFocus onClick={() => signIn(taken)} className="mt-2 border border-border rounded px-3 py-1 bg-background hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus">Sign in and join</button>
              </div>
            )}
            {failure && <div id="join-problem" role="alert" data-testid="join-error" className="bg-danger-subtle text-danger border border-danger p-2 rounded text-sm">{failure}</div>}
            {providers.length > 0 && <>
              <div><OAuthButtons config={config} onError={setFailure} /></div>
              <div className="flex items-center gap-2 text-xs text-text-muted" aria-hidden="true"><span className="flex-1 h-px bg-border" />or<span className="flex-1 h-px bg-border" /></div>
            </>}
            <label className="block text-sm font-medium">Name
              <input ref={refs.name} data-testid="join-name" name="name" autoComplete="name" dir="auto" maxLength={100} value={form.name} onChange={set('name')} className={`${input} mt-1 font-normal`} {...invalid('name')} />
            </label>
            <div>
              <label htmlFor="join-email" className="block text-sm font-medium mb-1">Email</label>
              <input ref={refs.email} id="join-email" data-testid="join-email" type="email" name="email" autoComplete="email" spellCheck={false} placeholder="you@example.com" value={form.email} onChange={set('email')} readOnly={!!invite.email} className={input} {...invalid('email')} />
              <p className="text-xs text-text-muted mt-1">{invite.email ? 'The invite was sent to this email. You sign in with it.' : 'You sign in with this email, so check that it is right.'}</p>
            </div>
            <div>
              <label htmlFor="join-password" className="block text-sm font-medium mb-1">Password</label>
              <div className="flex gap-2">
                <input ref={refs.password} id="join-password" data-testid="join-password" type={show ? 'text' : 'password'} name="new-password" autoComplete="new-password" value={form.password} onChange={set('password')} className={input} {...invalid('password')} />
                <button type="button" data-testid="join-show-password" aria-pressed={show} aria-label="Show password" onClick={() => setShow(s => !s)} className="shrink-0 border border-border rounded px-3 text-sm hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus">{show ? 'Hide' : 'Show'}</button>
              </div>
              <p className="text-xs text-text-muted mt-1">At least 8 characters.</p>
            </div>
            <button data-testid="join-create-btn" type="submit" disabled={busy} className={btnPrimary}>{busy ? 'Creating your account…' : 'Create account and join'}</button>
            {!invite.email && <>
              <div className="flex items-center gap-2 text-xs text-text-muted" aria-hidden="true"><span className="flex-1 h-px bg-border" />or<span className="flex-1 h-px bg-border" /></div>
              <button type="button" data-testid="join-have-account" onClick={() => signIn()} className={btnSecondary}>I already have an account</button>
            </>}
          </>}
        </form>
      )}
    </div>
  );
}
