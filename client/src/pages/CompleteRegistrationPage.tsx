import { takeReturnTo } from '../utils/returnTo';
import { useState, useEffect } from 'react';
import { useNavigate, useSearchParams, Link } from 'react-router-dom';
import api from '../api/axios';
import { AuthShell, authCard } from '../components/common/AuthShell';
import { apiErrorMessage } from '../utils/apiError';
import { useAuthStore } from '../store/authStore';
import { markSignedIn } from '../utils/localMove';
import { markFirstSignIn } from '../store/inviteStore';

// The page the sign-up email links to: the address is already proven, so only a name and a password are asked.
export default function CompleteRegistrationPage() {
  const [params] = useSearchParams();
  const token = params.get('token') || '';
  const [email, setEmail] = useState('');
  const [state, setState] = useState<'checking' | 'ready' | 'bad' | 'linkdown'>('checking');
  const [attempt, setAttempt] = useState(0);
  const [badReason, setBadReason] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  // A new link only helps when email sign-up is on; otherwise /register is a dead end (UX-020).
  const [registrationOpen, setRegistrationOpen] = useState<boolean | null>(null);
  const navigate = useNavigate();
  const setUser = useAuthStore((s) => s.setUser);

  useEffect(() => {
    api.get('/auth/register/verify', { params: { token } })
      .then((res) => { setEmail(res.data.email); setState('ready'); })
      .catch((err) => {
        // Only the server's own answer says something about the link (400 invalid, 409 already used).
        if (err?.response?.status !== 400 && err?.response?.status !== 409) { setState('linkdown'); return; }
        setBadReason(apiErrorMessage(err, 'This link is invalid or has expired')); setState('bad');
      });
  }, [token, attempt]);

  useEffect(() => {
    if (state !== 'bad' || registrationOpen !== null) return;
    api.get('/auth/config').then((res) => setRegistrationOpen(!!res.data?.emailRegistration)).catch(() => setRegistrationOpen(false));
  }, [state, registrationOpen]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    if (!name.trim() || !password) { setError('Enter a name and a password.'); return; }
    setError('');
    setSubmitting(true);
    try {
      const res = await api.post('/auth/register/complete', { token, name, password });
      markSignedIn('signup');
      markFirstSignIn(res.data);
      setUser(res.data.user);
      navigate(takeReturnTo());
      window.location.reload();
    } catch (err: any) {
      setError(apiErrorMessage(err, 'Registration failed'));
      setSubmitting(false);
    }
  };

  if (state === 'linkdown') {
    return (
      <AuthShell title="Create your account">
        <div className={authCard} data-testid="register-complete-status">
          <p role="alert" data-testid="register-check-error" className="bg-danger-subtle text-danger border border-danger p-2 rounded mb-4 text-sm">Couldn't check your link. Check your connection and try again.</p>
          <button type="button" data-testid="register-check-retry" onClick={() => { setState('checking'); setAttempt((n) => n + 1); }} className="w-full bg-primary-strong text-white p-2 rounded hover:bg-primary-strong-hover focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2">Try again</button>
        </div>
      </AuthShell>
    );
  }

  if (state !== 'ready') {
    return (
      <AuthShell title={state === 'checking' ? 'Checking your link…' : 'This link does not work'}>
        <div className={`${authCard} text-center`} data-testid="register-complete-status">
          {state === 'bad' && (
            <>
              <p role="alert" className="text-text-muted mb-6">{badReason}</p>
              {registrationOpen
                ? <Link to="/register" data-testid="register-new-link" className="text-primary-strong dark:text-primary hover:underline focus-visible:ring-2 focus-visible:ring-focus rounded">Get a new link</Link>
                : registrationOpen === false && (
                  <>
                    <p data-testid="register-new-link" className="text-sm text-text-muted mb-4">Ask your administrator for a new link.</p>
                    <Link to="/login" className="inline-block py-2 text-primary-strong dark:text-primary hover:underline focus-visible:ring-2 focus-visible:ring-focus rounded">Back to sign in</Link>
                  </>
                )}
            </>
          )}
        </div>
      </AuthShell>
    );
  }

  return (
    <AuthShell title="Choose your name and password">
      <form onSubmit={submit} noValidate className={authCard}>
        {error && <div id="complete-error" data-testid="register-error" role="alert" className="bg-danger-subtle text-danger border border-danger p-2 rounded mb-4 text-sm">{error}</div>}
        <div className="mb-4">
          <label htmlFor="complete-email" className="block text-sm font-medium mb-1">Email</label>
          <input id="complete-email" data-testid="complete-email" type="email" value={email} readOnly className="w-full p-2 border border-border rounded bg-surface text-text-muted" />
        </div>
        <div className="mb-4">
          <label htmlFor="complete-name" className="block text-sm font-medium mb-1">Name</label>
          <input id="complete-name" data-testid="complete-name" name="name" autoComplete="name" autoFocus type="text" value={name} onChange={(e) => setName(e.target.value)}
            aria-invalid={(!!error && !name.trim()) || undefined} aria-describedby={error ? 'complete-error' : undefined}
            className="w-full p-2 border border-border rounded bg-background text-text focus:outline-none focus:border-focus focus-visible:ring-2 focus-visible:ring-focus aria-[invalid=true]:border-danger" />
        </div>
        <div className="mb-6">
          <div className="flex items-center justify-between mb-1">
            <label htmlFor="complete-password" className="block text-sm font-medium">Password</label>
            <span id="complete-password-hint" className="text-xs text-text-muted">At least 8 characters.</span>
          </div>
          <input id="complete-password" data-testid="complete-password" name="password" autoComplete="new-password" aria-invalid={(!!error && !password) || undefined} aria-describedby={error ? 'complete-password-hint complete-error' : 'complete-password-hint'} type="password" value={password} onChange={(e) => setPassword(e.target.value)}
            className="w-full p-2 border border-border rounded bg-background text-text focus:outline-none focus:border-focus focus-visible:ring-2 focus-visible:ring-focus aria-[invalid=true]:border-danger" />
        </div>
        <button data-testid="complete-submit" type="submit" disabled={submitting} className="w-full bg-primary-strong text-white p-2 rounded hover:bg-primary-strong-hover transition mb-4 disabled:opacity-60 focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2">
          {submitting ? 'Creating account…' : 'Create account'}
        </button>
        <p className="text-xs text-text-muted text-center">Later you can sign in with this email and password, or with single sign-on if your admin enabled it.</p>
      </form>
    </AuthShell>
  );
}
