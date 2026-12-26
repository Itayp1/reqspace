import { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import api from '../api/axios';
import { useAuthConfig } from '../utils/useAuthConfig';
import { ConfigWait } from '../components/common/ConfigWait';
import { AuthShell, authCard } from '../components/common/AuthShell';
import { apiErrorMessage } from '../utils/apiError';
import OAuthButtons from '../components/common/OAuthButtons';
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

  if (config && !config.emailRegistration) {
    return (
      <AuthShell title="Registration disabled">
        <div className={`${authCard} text-center`}>
          <p className="text-text-muted mb-6">Accounts are created by sign-in with a provider or by an emailed link, and neither is set up here. Please contact the administrator.</p>
          <Link to="/login" className="inline-block py-2 text-primary-strong dark:text-primary hover:underline focus-visible:ring-2 focus-visible:ring-focus rounded">Back to login</Link>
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
              {error && <div data-testid="register-error" role="alert" className="bg-danger-subtle text-danger border border-danger p-2 rounded mb-4 text-sm">{error}</div>}
              <div className="mb-6">
                <label htmlFor="register-email" className="block text-sm font-medium mb-1">Email</label>
                <input
                  id="register-email" name="email" type="email" autoComplete="email" autoFocus spellCheck={false}
                  data-testid="register-email" value={email} onChange={(e) => setEmail(e.target.value)}
                  className="w-full p-2 border border-border rounded bg-background text-text focus:outline-none focus:border-focus focus-visible:ring-2 focus-visible:ring-focus"
                  placeholder="you@example.com" required
                />
                <p className="text-xs text-text-muted mt-1">We email you a link. There you choose your name and password.</p>
              </div>
              <button data-testid="register-submit" type="submit" disabled={submitting} className="w-full bg-primary-strong text-white p-2 rounded hover:bg-primary-strong-hover transition mb-4 disabled:opacity-60 focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2">
                {submitting ? 'Sending…' : 'Email me a sign-up link'}
              </button>
              <OAuthButtons config={config} onError={setError} />
            </>
          )}
          <div className="mt-4 text-center text-sm text-text-muted">
            Already have an account? <Link to="/login" className="text-primary-strong dark:text-primary hover:underline focus-visible:ring-2 focus-visible:ring-focus rounded">Log in</Link>
          </div>
          <ContinueWithoutAccount enabled={!!config?.guestMode} />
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
