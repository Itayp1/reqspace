import { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import api from '../api/axios';
import { useAuthConfig } from '../utils/useAuthConfig';
import { ConfigWait } from '../components/common/ConfigWait';
import { AuthShell, authCard } from '../components/common/AuthShell';
import { apiErrorMessage } from '../utils/apiError';
import OAuthButtons, { enabledOAuthProviders } from '../components/common/OAuthButtons';
import { OAUTH_LABELS } from '../utils/oauth';
import { LocalWorkNote, ContinueWithoutAccount } from '../components/common/LocalMove';

export default function RegisterPage() {
  const [email, setEmail] = useState('');
  const [error, setError] = useState('');
  const { config, failed: configFailed, busy: configBusy, retry: retryConfig } = useAuthConfig();
  const [submitting, setSubmitting] = useState(false);

  const [sentTo, setSentTo] = useState('');
  const [cooldown, setCooldown] = useState(0);
  useEffect(() => {
    if (cooldown <= 0) return;
    const t = setTimeout(() => setCooldown(cooldown - 1), 1000);
    return () => clearTimeout(t);
  }, [cooldown]);

  const requestLink = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (submitting) return;
    if (!email.trim()) { setError('Enter your email.'); return; }
    setError('');
    setSubmitting(true);
    try {
      await api.post('/auth/register/request', { email: email.trim() });
      setSentTo(email.trim());
      setCooldown(30);
    } catch (err: any) {
      setError(apiErrorMessage(err, 'Could not send the email'));
    } finally {
      setSubmitting(false);
    }
  };

  const providers = enabledOAuthProviders(config);
  const names = providers.map((p) => (p === 'custom' && config.customOAuth.name) || OAUTH_LABELS[p]).join(' or ');
  const link = 'text-primary-strong dark:text-primary hover:underline focus-visible:ring-2 focus-visible:ring-focus rounded';
  const primary = 'w-full bg-primary-strong text-white p-2 rounded hover:bg-primary-strong-hover transition disabled:opacity-60 focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2';
  const secondary = 'w-full p-2 rounded border border-border bg-background text-text hover:bg-hover transition disabled:opacity-60 focus-visible:ring-2 focus-visible:ring-focus';
  const foot = (
    <>
      <div className="mt-4 text-center text-sm text-text-muted">
        Already have an account? <Link to="/login" data-testid="register-signin" className={link}>Sign in</Link>
      </div>
      <ContinueWithoutAccount enabled={!!config?.guestMode} />
    </>
  );

  if (config && !config.emailRegistration && !providers.length) {
    const byLink = config.inviteSignUp !== false;
    return (
      <AuthShell title={byLink ? 'You need an invite link' : 'You need an account'}>
        <div data-testid="register-closed" className={authCard}>
          {byLink ? (
            <div className="text-sm text-text-muted mb-4 flex flex-col gap-2">
              <p>New accounts on this server are made with an invite link.</p>
              <p><span className="font-semibold text-text">Have a link?</span> Open it. You create your account on the page it opens.</p>
              <p><span className="font-semibold text-text">No link?</span> Ask the owner of the workspace you want to join.</p>
            </div>
          ) : <p className="text-sm text-text-muted mb-4">New accounts on this server are made by the administrator. Ask them for one.</p>}
          <Link to="/login" data-testid="register-signin" className={`${primary} block text-center`}>Sign in</Link>
          <ContinueWithoutAccount enabled={!!config.guestMode} />
        </div>
      </AuthShell>
    );
  }

  if (config && !config.emailRegistration) {
    return (
      <AuthShell title="Create your account">
        <div data-testid="register-provider" className={authCard}>
          <LocalWorkNote kind="register" />
          <p className="text-sm text-text-muted mb-3">Your account is created the first time you sign in with {names}. You don't need a password.</p>
          {error && <div data-testid="register-error" role="alert" className="bg-danger-subtle text-danger border border-danger p-2 rounded mb-4 text-sm">{error}</div>}
          <OAuthButtons config={config} onError={setError} />
          {foot}
        </div>
      </AuthShell>
    );
  }

  if (config?.emailRegistration) {
    return (
      <AuthShell title={sentTo ? 'Check your email' : 'Create your account'}>
        <form onSubmit={requestLink} noValidate className={authCard}>
          {!sentTo && <LocalWorkNote kind="register" />}
          {sentTo ? (
            <div data-testid="register-sent" role="status">
              <p className="text-sm text-text-muted mb-4">
                If <span className="font-medium text-text break-all">{sentTo}</span> can register, a sign-up link is on its way. It works for one hour.
              </p>
              <button type="button" data-testid="register-resend" disabled={cooldown > 0 || submitting} onClick={() => requestLink()} className="w-full border border-border p-2 rounded hover:bg-surface transition mb-2 disabled:opacity-60 focus-visible:ring-2 focus-visible:ring-focus">
                {cooldown > 0 ? `Send again in ${cooldown}s` : 'Send the link again'}
              </button>
              <button type="button" data-testid="register-change-email" onClick={() => { setSentTo(''); setError(''); }} className="w-full text-sm text-text-muted hover:underline focus-visible:ring-2 focus-visible:ring-focus rounded">
                Use a different email
              </button>
            </div>
          ) : (
            <>
              {error && <div id="register-error" data-testid="register-error" role="alert" className="bg-danger-subtle text-danger border border-danger p-2 rounded mb-4 text-sm">{error}</div>}
              {providers.length > 0 && (
                <>
                  <OAuthButtons config={config} onError={setError} />
                  <div className="flex items-center gap-2 text-xs text-text-muted my-3" aria-hidden="true"><span className="flex-1 h-px bg-border" />or<span className="flex-1 h-px bg-border" /></div>
                </>
              )}
              <div className="mb-6">
                <label htmlFor="register-email" className="block text-sm font-medium mb-1">Email</label>
                <input
                  id="register-email" name="email" type="email" autoComplete="email" autoFocus={!providers.length} spellCheck={false}
                  data-testid="register-email" value={email} onChange={(e) => setEmail(e.target.value)}
                  aria-invalid={!!error || undefined} aria-describedby={error ? 'register-error' : undefined}
                  className="w-full p-2 border border-border rounded bg-background text-text focus:outline-none focus:border-focus focus-visible:ring-2 focus-visible:ring-focus aria-[invalid=true]:border-danger"
                  placeholder="you@example.com" required
                />
                <p className="text-xs text-text-muted mt-1">We email you a link. There you choose your name and password.</p>
              </div>
              <button data-testid="register-submit" type="submit" disabled={submitting} className={providers.length ? secondary : primary}>
                {submitting ? 'Sending…' : 'Email me a sign-up link'}
              </button>
            </>
          )}
          {foot}
        </form>
      </AuthShell>
    );
  }

  return (
    <AuthShell title="Create your account">
      <div className={authCard}><ConfigWait failed={configFailed} busy={configBusy} retry={retryConfig} /></div>
    </AuthShell>
  );
}
