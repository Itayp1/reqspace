import { invitePending, pendingInvitePath, takeReturnTo } from '../utils/returnTo';
import { useState, useEffect, useRef } from 'react';
import { useNavigate, useSearchParams, Link, useLocation } from 'react-router-dom';
import api from '../api/axios';
import { useAuthConfig } from '../utils/useAuthConfig';
import { ConfigWait } from '../components/common/ConfigWait';
import { AuthShell, authCard } from '../components/common/AuthShell';
import { apiErrorMessage } from '../utils/apiError';
import { useAuthStore } from '../store/authStore';
import OAuthButtons, { enabledOAuthProviders } from '../components/common/OAuthButtons';
import { OAUTH_LABELS } from '../utils/oauth';
import SecretsSetup from '../components/common/SecretsSetup';
import { markSignedIn } from '../utils/localMove';
import { markFirstSignIn } from '../store/inviteStore';
import { LocalWorkNote, useReturningGuest } from '../components/common/LocalMove';
import { enterGuestMode, guestModeAllowed, NEED_INVITE } from '../utils/guestMode';
import { sessionCookieStored, SESSION_COOKIE_BLOCKED_MESSAGE } from '../utils/sessionCookie';

export default function LoginPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const { config, failed: configFailed, busy: configBusy, retry: retryConfig } = useAuthConfig();
  const [submitting, setSubmitting] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  // Fields the last error points at: marked aria-invalid, the first one gets the focus (UX-018).
  const [invalid, setInvalid] = useState<Array<'name' | 'email' | 'password'>>([]);
  const nameRef = useRef<HTMLInputElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  // Desktop: focus goes where the next step is, and back to where it came from (UX-B9).
  const offlineBtnRef = useRef<HTMLButtonElement>(null);
  const changeBtnRef = useRef<HTMLButtonElement>(null);
  const flagInvalid = (fields: Array<'name' | 'email' | 'password'>) => {
    setInvalid(fields);
    const first = { name: nameRef, email: emailRef, password: passwordRef }[fields[0]]?.current;
    first?.focus();
    first?.select();
  };
  const navigate = useNavigate();
  const [params] = useSearchParams();
  // `invited`: the link came by mail and the address already has an account, so there is nothing to create.
  const { email: stateEmail, invited } = (useLocation().state as { email?: string; invited?: boolean } | null) ?? {};
  const emailParam = params.get('email') || stateEmail || '';
  const [showEmail, setShowEmail] = useState(!!emailParam);
  const [forgotHint, setForgotHint] = useState(false);
  // Desktop app only: blocks 2 (offline, with a folder confirm) and 3 (self-hosted server).
  const setup = (window as any).reqspaceSetup;
  const desktop = !!(setup && (window as any).electron?.workOffline);
  const returning = useReturningGuest();
  const [offlineOpen, setOfflineOpen] = useState(false);
  const [folder, setFolder] = useState('');
  const [selfUrl, setSelfUrl] = useState('');
  const [selfError, setSelfError] = useState('');
  const [selfBusy, setSelfBusy] = useState(false);
  const [selfEditing, setSelfEditing] = useState(false);
  const [hostedHost, setHostedHost] = useState('');
  const setUser = useAuthStore((state) => state.setUser);

  // /login?email=<email> (after a password reset): fill Email, the form is open, focus goes to Password.
  useEffect(() => { if (emailParam) { setEmail(emailParam); setShowEmail(true); } }, [emailParam]);
  useEffect(() => {
    if (!desktop) return;
    setup.hostedUrl?.().then((u: string) => setHostedHost(new URL(u).host)).catch(() => {});
    setup.defaultDbDir?.().then((d: string) => setFolder(d || '')).catch(() => {});
  }, [desktop]); // eslint-disable-line react-hooks/exhaustive-deps
  const selfHost = desktop && hostedHost && window.location.host !== hostedHost ? window.location.host : '';

  // autoFocus ran before /auth/config answered: on the setup screen move focus to Name (UX-215).
  useEffect(() => { if (config?.needsSetup) nameRef.current?.focus(); }, [config?.needsSetup]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return; // ignore double-clicks while a login is in flight (A1.10)
    // noValidate on the form: browser bubbles use the browser language (QA-54)
    if (!email.trim() || !password || (config?.needsSetup && !name.trim())) {
      setError(config?.needsSetup ? 'Enter a name, an email and a password.' : 'Enter your email and your password.');
      flagInvalid([...(config?.needsSetup && !name.trim() ? ['name' as const] : []), ...(!email.trim() ? ['email' as const] : []), ...(!password ? ['password' as const] : [])]);
      return;
    }
    setError('');
    setInvalid([]);
    setSubmitting(true);
    try {
      const res = config?.needsSetup
        ? await api.post('/auth/setup', { name, email, password })
        : await api.post('/auth/login', { email, password });
      if (!(await sessionCookieStored())) {
        setError(SESSION_COOKIE_BLOCKED_MESSAGE);
        setSubmitting(false);
        return;
      }
      markSignedIn('signin');
      markFirstSignIn(res.data);
      setUser(res.data.user);
      navigate(takeReturnTo());
      window.location.reload(); // To fetch workspaces
    } catch (err: any) {
      const wrong = !config?.needsSetup && err?.response?.status === 401;
      // The server keeps "Invalid credentials" on the wire; the page says it in plain words.
      setError(wrong ? 'The email or password is wrong.' : apiErrorMessage(err, 'Sign in failed'));
      setSubmitting(false);
      // Wrong credentials: the server does not say which field, so both are marked and the password is retyped.
      if (wrong) { setPassword(''); flagInvalid(['password', 'email']); }
    }
  };

  const invite = invitePending();
  const providers = enabledOAuthProviders(config);
  const setupMode = !!config?.needsSetup;
  const oauthOnly = !!config?.adminLoginDisabled && !setupMode && providers.length > 0;
  // With no OAuth provider (or on the first-run screen) the email form is open from the start.
  // Not before /auth/config answered: a form drawn then would vanish when a provider turns out to be enabled.
  const formOpen = !!config && (setupMode || providers.length === 0 || (showEmail && !oauthOnly) || (oauthOnly && showPassword));
  const showBlocks = !!config && !setupMode;
  const offlineBlock = showBlocks && (desktop || (!!config.guestMode && guestModeAllowed()));

  // The form just opened from /login?email=: Password gets the focus.
  useEffect(() => { if (emailParam && formOpen) passwordRef.current?.focus(); }, [emailParam, formOpen]);

  const openEmail = () => { setError(''); setInvalid([]); oauthOnly ? setShowPassword(true) : setShowEmail(true); setTimeout(() => emailRef.current?.focus(), 0); };
  const closeEmail = () => { setError(''); setInvalid([]); setShowEmail(false); setShowPassword(false); setForgotHint(false); };
  const forgot = () => {
    if (config?.passwordReset) navigate('/forgot-password', { state: { email: email.trim() } });
    else setForgotHint(true);
  };

  const connectSelf = async () => {
    if (selfBusy) return;
    setSelfError('');
    setSelfBusy(true);
    try {
      const res = await setup.checkServer('self', selfUrl);
      if (res?.url) { setup.choose({ mode: 'remote', url: res.url }); return; } // the window reloads on that server's /login
      setSelfError(res?.error || "Can't reach that server.");
    } catch { setSelfError("Can't reach that server."); }
    setSelfBusy(false);
  };
  const useOnline = async () => setup.choose({ mode: 'remote', url: await setup.hostedUrl() });
  const pickFolder = async () => { const d = await setup.pickDbFolder?.(); if (d) setFolder(d); };
  const startGuest = () => { if (!useAuthStore.getState().user?.isGuest) enterGuestMode(); navigate('/'); };

  const input = 'w-full p-2 border border-border rounded bg-background text-text focus:outline-none focus:border-focus focus-visible:ring-2 focus-visible:ring-focus aria-[invalid=true]:border-danger dark:aria-[invalid=true]:border-danger';
  const link = 'text-primary-strong dark:text-primary hover:underline focus-visible:ring-2 focus-visible:ring-focus rounded';
  const outlineBtn = 'w-full p-2 rounded border border-border bg-background text-text hover:bg-hover transition focus-visible:ring-2 focus-visible:ring-focus';
  const blockTitle = 'font-semibold text-sm';
  const blockLine = 'text-sm text-text-muted mt-1 mb-3';

  if (!config) {
    return (
      <AuthShell testid="login-page" top={<SecretsSetup />} titleTestId="login-title" title={selfHost ? `Sign in to ${selfHost}` : 'Welcome to reqSpace'}>
        <div className={authCard}><ConfigWait failed={configFailed} busy={configBusy} retry={retryConfig} /></div>
      </AuthShell>
    );
  }

  return (
    <AuthShell testid="login-page" top={<SecretsSetup />} titleTestId="login-title" title={setupMode ? 'Create the admin account' : selfHost ? `Sign in to ${selfHost}` : 'Welcome to reqSpace'}>
        <section aria-labelledby="blk-signin" data-testid="block-signin" className={authCard}>
          {setupMode && <p data-testid="setup-intro" className={blockLine}>This is the first account on this server. It manages the server and its users.</p>}
          {!setupMode && <h2 id="blk-signin" className={blockTitle}>Sign in to your account</h2>}
          {!setupMode && (invite
            ? <p role="status" data-testid="login-invite-note" className="text-sm mt-1 mb-3">Sign in to accept your invite. You'll go back to it right after.</p>
            : <p className={blockLine}>{selfHost ? `Use your account on this server. Your work is stored on ${selfHost}.` : 'Your work is saved in your account, on all your devices, and you can share it with your team.'}</p>)}
          <LocalWorkNote kind="login" />
          {config?.adminLoginDisabled && !setupMode && (
            <p role="status" className="text-xs text-text-muted text-center mb-4">
              {oauthOnly ? `Administrators sign in with ${providers.map((p) => (p === 'custom' && config.customOAuth.name) || OAUTH_LABELS[p]).join(' or ')}. Everyone else can also use a password.` : 'Administrator sign-in is disabled. Use a non-admin account.'}
            </p>
          )}
          {error && <div id="login-error" data-testid="login-error" role="alert" className="bg-danger-subtle text-danger border border-danger p-2 rounded mb-4 text-sm">{error}</div>}

          {!setupMode && providers.length > 0 && <OAuthButtons config={config} onError={setError} />}
          {!setupMode && providers.length > 0 && !formOpen && (
            <>
              <div className="flex items-center gap-2 text-xs text-text-muted my-3" aria-hidden="true"><span className="flex-1 h-px bg-border" />or<span className="flex-1 h-px bg-border" /></div>
              <button type="button" data-testid={oauthOnly ? 'login-show-password' : 'login-with-email'} onClick={openEmail} className={outlineBtn}>
                {oauthOnly ? 'Sign in with a password' : 'Sign in with email'}
              </button>
            </>
          )}
          {!setupMode && providers.length > 0 && formOpen && <div className="flex items-center gap-2 text-xs text-text-muted my-3" aria-hidden="true"><span className="flex-1 h-px bg-border" />or<span className="flex-1 h-px bg-border" /></div>}

          {formOpen && (
            <form onSubmit={handleSubmit} noValidate data-testid="login-form">
              {setupMode && (
                <div className="mb-4">
                  <label htmlFor="login-name" className="block text-sm font-medium mb-1">Name</label>
                  <input
                    id="login-name"
                    name="name"
                    autoComplete="name"
                    data-testid="setup-name"
                    ref={nameRef}
                    aria-invalid={invalid.includes('name') || undefined}
                    aria-describedby={error ? 'login-error' : undefined}
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    className={input}
                    required
                  />
                </div>
              )}

              <div className="mb-4">
                <label htmlFor="login-email" className="block text-sm font-medium mb-1">Email</label>
                <input
                  id="login-email"
                  name="username"
                  autoComplete="email"
                  spellCheck={false}
                  autoFocus={!setupMode && !emailParam && providers.length === 0}
                  data-testid="login-email"
                  ref={emailRef}
                  aria-invalid={invalid.includes('email') || undefined}
                  aria-describedby={error ? 'login-error' : undefined}
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className={input}
                  placeholder="you@example.com"
                  required
                />
              </div>

              <div className="mb-6">
                <div className="flex items-baseline justify-between mb-1">
                  <label htmlFor="login-password" className="block text-sm font-medium">Password</label>
                  {!setupMode && <button type="button" data-testid="login-forgot" onClick={forgot} className={`text-sm ${link}`}>Forgot password?</button>}
                </div>
                <input
                  id="login-password"
                  name="password"
                  autoComplete={setupMode ? 'new-password' : 'current-password'}
                  data-testid="login-password"
                  ref={passwordRef}
                  aria-invalid={invalid.includes('password') || undefined}
                  aria-describedby={[setupMode && 'setup-password-hint', error && 'login-error'].filter(Boolean).join(' ') || undefined}
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className={input}
                  required
                />
                {setupMode && <p id="setup-password-hint" data-testid="setup-password-hint" className="text-xs text-text-muted mt-1">At least 8 characters.</p>}
                {forgotHint && !config?.passwordReset && <p role="status" data-testid="login-forgot-hint" className="text-sm text-text-muted mt-2">This server can't send email. Ask your server administrator to reset your password.</p>}
              </div>

              <button data-testid="login-submit" type="submit" disabled={submitting} className="w-full bg-primary-strong text-white p-2 rounded hover:bg-primary-strong-hover transition disabled:opacity-60 focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2">
                {submitting ? (setupMode ? 'Creating…' : 'Signing in…') : setupMode ? 'Create admin' : 'Sign in'}
              </button>
              {!setupMode && providers.length > 0 && (
                <button type="button" data-testid="login-email-back" onClick={closeEmail} className="w-full mt-2 text-sm text-text-muted hover:underline focus-visible:ring-2 focus-visible:ring-focus rounded">Back to other sign-in options</button>
              )}
            </form>
          )}

          {!setupMode && !invite && config?.emailRegistration && (
            <div className="mt-4 text-center text-sm text-text-muted">
              Don't have an account? <Link to="/register" data-testid="login-register" className={link}>Create account</Link>
            </div>
          )}
          {!setupMode && invite && invited && config.passwordReset && (
            <div data-testid="login-invite-forgot" className="mt-4 text-center text-sm text-text-muted">
              Don't know the password? Use “Forgot password?” to choose a new one.
            </div>
          )}
          {!setupMode && invite && !invited && config.inviteSignUp !== false && (
            <div className="mt-4 text-center text-sm text-text-muted">
              Don't have an account? <Link to={pendingInvitePath()!} data-testid="login-create-join" className={link}>Create account and join</Link>
            </div>
          )}
          {!setupMode && !invite && !config.emailRegistration && (
            <div data-testid="login-no-signup-hint" className="mt-4 text-center text-sm text-text-muted">
              {config.inviteSignUp === false ? 'Need an account? Ask your server administrator.' : NEED_INVITE}
            </div>
          )}
        </section>

        {showBlocks && (offlineBlock || desktop) && <h2 data-testid="login-other-heading" className="mt-7 mb-3 text-xs font-semibold uppercase tracking-wide text-text-muted">Other ways to use reqSpace</h2>}

        {offlineBlock && (
          <section aria-labelledby="blk-off" data-testid="block-offline" className="p-5 rounded-lg border border-border">
            <h3 id="blk-off" className={blockTitle}>{desktop ? 'Work offline' : 'Use without an account'}</h3>
            <p className={blockLine}>{desktop ? 'No account and no internet needed. Your work stays on this computer.' : returning ? 'Your work is saved in this browser.' : 'No account needed. Your work stays in this browser.'}</p>
            {desktop && offlineOpen ? (
              <div data-testid="offline-confirm" className="bg-surface border border-border rounded p-3 text-sm">
                Your work will be saved in
                <div className="flex items-center gap-2 my-2">
                  <code data-testid="offline-folder" title={folder} className="flex-1 min-w-0 truncate font-mono text-xs bg-background border border-border rounded px-2 py-1" dir="rtl" style={{ textAlign: 'left' }}><bdi dir="ltr">{folder}</bdi></code>
                  <button type="button" data-testid="offline-change-folder" onClick={pickFolder} className="text-xs px-2 py-1 rounded border border-border hover:bg-hover whitespace-nowrap">Change folder…</button>
                </div>
                <span className="text-text-muted">You can switch to an account later in Settings, under About.</span>
                <div className="flex justify-end gap-2 mt-3">
                  <button type="button" data-testid="offline-cancel" onClick={() => { setOfflineOpen(false); setTimeout(() => offlineBtnRef.current?.focus()); }} className="px-3 py-1.5 rounded border border-border hover:bg-hover">Cancel</button>
                  <button type="button" data-testid="offline-start" autoFocus onClick={() => setup.choose({ mode: 'local', dbDir: folder || undefined, offline: true })} className="px-3 py-1.5 rounded bg-primary-strong text-white hover:bg-primary-strong-hover">Start offline</button>
                </div>
              </div>
            ) : (
              <button type="button" data-testid="login-work-offline" ref={offlineBtnRef} onClick={desktop ? () => setOfflineOpen(true) : startGuest} className={outlineBtn}>{desktop ? 'Continue offline' : returning ? 'Back to my work in this browser' : 'Continue without an account'}</button>
            )}
          </section>
        )}

        {showBlocks && desktop && (
          <section aria-labelledby="blk-self" data-testid="block-self" className="mt-3 p-5 rounded-lg border border-border">
            <h3 id="blk-self" className={blockTitle}>Self-hosted server</h3>
            <p className={blockLine}>Connect to a reqSpace server that you or your company runs.</p>
            {selfHost && !selfEditing ? (
              <>
                <p data-testid="self-connected" className="text-sm text-success mb-2">Connected to <span className="font-mono">{selfHost}</span></p>
                <div className="flex flex-wrap gap-2">
                  <button type="button" data-testid="self-change" ref={changeBtnRef} onClick={() => setSelfEditing(true)} className="px-3 py-1.5 text-sm rounded border border-border hover:bg-hover">Change</button>
                  <button type="button" data-testid="self-online" onClick={useOnline} className="px-3 py-1.5 text-sm rounded hover:bg-hover">Disconnect, use reqSpace online</button>
                </div>
              </>
            ) : (
              <>
                {selfError && <div id="self-error" data-testid="self-error" role="alert" className="bg-danger-subtle text-danger border border-danger p-2 rounded mb-3 text-sm">{selfError}</div>}
                <label htmlFor="self-url" className="block text-sm font-medium mb-1">Server address</label>
                <div className="flex gap-2">
                  <input id="self-url" data-testid="self-url" autoFocus={selfEditing} type="url" spellCheck={false} autoComplete="url" placeholder="https://reqspace.example.com" value={selfUrl} disabled={selfBusy}
                    aria-invalid={selfError ? true : undefined} aria-describedby={selfError ? 'self-error' : undefined}
                    onChange={(e) => setSelfUrl(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void connectSelf(); } }}
                    className={`${input} flex-1 min-w-0`} />
                  <button type="button" data-testid="self-connect" onClick={connectSelf} disabled={selfBusy} className="px-3 rounded border border-border hover:bg-hover disabled:opacity-60">{selfBusy ? 'Connecting…' : 'Connect'}</button>
                </div>
                <p className="text-xs text-text-muted mt-1.5">You can leave out https://. You sign in on the next step.</p>
                {selfHost && <button type="button" data-testid="self-cancel" onClick={() => { setSelfEditing(false); setSelfError(''); setTimeout(() => changeBtnRef.current?.focus()); }} className="mt-2 px-3 py-1.5 text-sm rounded border border-border hover:bg-hover">Cancel</button>}
              </>
            )}
          </section>
        )}
    </AuthShell>
  );
}
