import { takeReturnTo } from '../utils/returnTo';
import { useState, useEffect, useRef } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import api from '../api/axios';
import { apiErrorMessage } from '../utils/apiError';
import { useAuthStore } from '../store/authStore';
import OAuthButtons, { enabledOAuthProviders } from '../components/common/OAuthButtons';
import SecretsSetup from '../components/common/SecretsSetup';
import { markSignedIn } from '../utils/localMove';
import { LocalWorkNote, ContinueWithoutAccount } from '../components/common/LocalMove';
import { sessionCookieStored, SESSION_COOKIE_BLOCKED_MESSAGE } from '../utils/sessionCookie';

export default function LoginPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [config, setConfig] = useState<any>(null);
  const [submitting, setSubmitting] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  // Fields the last error points at: marked aria-invalid, the first one gets the focus (UX-018).
  const [invalid, setInvalid] = useState<Array<'name' | 'email' | 'password'>>([]);
  const nameRef = useRef<HTMLInputElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const flagInvalid = (fields: Array<'name' | 'email' | 'password'>) => {
    setInvalid(fields);
    const first = { name: nameRef, email: emailRef, password: passwordRef }[fields[0]]?.current;
    first?.focus();
    first?.select();
  };
  const navigate = useNavigate();
  const setUser = useAuthStore((state) => state.setUser);

  useEffect(() => {
    api.get('/auth/config').then(res => setConfig(res.data)).catch(console.error);
  }, []);

  // autoFocus ran before /auth/config answered: on the setup screen move focus to Name (UX-215).
  useEffect(() => { if (config?.needsSetup) nameRef.current?.focus(); }, [config?.needsSetup]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return; // ignore double-clicks while a login is in flight (A1.10)
    // noValidate on the form: browser bubbles use the browser language (QA-54)
    if (!email.trim() || !password || (config?.needsSetup && !name.trim())) {
      setError(config?.needsSetup ? 'Enter a name, an email and a password.' : 'Enter your username or email and your password.');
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
      setUser(res.data.user);
      navigate(takeReturnTo());
      window.location.reload(); // To fetch workspaces
    } catch (err: any) {
      setError(apiErrorMessage(err, 'Login failed'));
      setSubmitting(false);
      // Wrong credentials: the server does not say which field, so both are marked and the password is retyped.
      if (!config?.needsSetup && err?.response?.status === 401) flagInvalid(['password', 'email']);
    }
  };

  const oauthOnly = !!config?.adminLoginDisabled && !config.needsSetup && enabledOAuthProviders(config).length > 0;
  const hideForm = oauthOnly && !showPassword;

  return (
    <div className="flex h-screen items-center justify-center bg-surface">
      <form onSubmit={handleSubmit} noValidate className="bg-background p-8 rounded-lg shadow-md w-96 max-w-[calc(100vw-2rem)] border border-border">
        <SecretsSetup />
        <div className="flex flex-col items-center mb-6">
          <img src="/reqspace-logo.jpg" alt="reqSpace Logo" className="h-16 w-16 rounded-xl object-cover border border-border shadow-sm mb-3" />
          <h1 className="text-2xl font-bold text-center text-balance">{config?.needsSetup ? 'Create the admin account' : 'Sign in to reqSpace'}</h1>
        </div>
        
        <LocalWorkNote kind="login" />
        {error && <div id="login-error" data-testid="login-error" role="alert" className="bg-danger-subtle text-danger border border-danger p-2 rounded mb-4 text-sm">{error}</div>}

        {config?.adminLoginDisabled && !config.needsSetup && (
          <p role="status" className="text-xs text-text-muted text-center mb-4">
            {oauthOnly ? 'Password sign-in is turned off for administrators.' : 'Administrator sign-in is disabled. Use a non-admin account.'}
          </p>
        )}

        {hideForm ? <OAuthButtons config={config} onError={setError} /> : <>
        {config?.needsSetup && (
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
              className="w-full p-2 border border-border rounded bg-background text-text focus:outline-none focus:border-primary focus-visible:ring-2 focus-visible:ring-primary/40 aria-[invalid=true]:border-danger dark:aria-[invalid=true]:border-danger"
              required
            />
          </div>
        )}

        <div className="mb-4">
          <label htmlFor="login-email" className="block text-sm font-medium mb-1">{config?.needsSetup ? 'Email' : 'Username or Email'}</label>
          <input
            id="login-email"
            name="username"
            autoComplete="username"
            spellCheck={false}
            autoFocus={!config?.needsSetup}
            data-testid="login-email"
            ref={emailRef}
            aria-invalid={invalid.includes('email') || undefined}
            aria-describedby={error ? 'login-error' : undefined}
            type="text"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="w-full p-2 border border-border rounded bg-background text-text focus:outline-none focus:border-primary focus-visible:ring-2 focus-visible:ring-primary/40 aria-[invalid=true]:border-danger dark:aria-[invalid=true]:border-danger"
            placeholder="you@example.com"
            required
          />
        </div>

        <div className="mb-6">
          <label htmlFor="login-password" className="block text-sm font-medium mb-1">Password</label>
          <input
            id="login-password"
            name="password"
            autoComplete={config?.needsSetup ? 'new-password' : 'current-password'}
            data-testid="login-password"
            ref={passwordRef}
            aria-invalid={invalid.includes('password') || undefined}
            aria-describedby={error ? 'login-error' : undefined}
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="w-full p-2 border border-border rounded bg-background text-text focus:outline-none focus:border-primary focus-visible:ring-2 focus-visible:ring-primary/40 aria-[invalid=true]:border-danger dark:aria-[invalid=true]:border-danger"
            required
          />
        </div>

        <button data-testid="login-submit" type="submit" disabled={submitting} className="w-full bg-primary-strong text-white p-2 rounded hover:bg-primary-strong-hover transition disabled:opacity-60 focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-2">
          {submitting ? (config?.needsSetup ? 'Creating…' : 'Signing in…') : config?.needsSetup ? 'Create admin' : 'Sign in'}
        </button>

        {enabledOAuthProviders(config).length > 0 && <div className="mt-4"><OAuthButtons config={config} onError={setError} /></div>}
        </>}

        {oauthOnly && (
          <button type="button" data-testid="login-show-password" onClick={() => setShowPassword(!showPassword)} className="w-full mt-2 text-sm text-text-muted hover:underline focus-visible:ring-2 focus-visible:ring-primary/40 rounded">
            {showPassword ? 'Back to other sign-in options' : 'Sign in with a password'}
          </button>
        )}

        <ContinueWithoutAccount enabled={!!config?.guestMode && !config?.needsSetup} />

        {(window as any).electron?.workOffline && (
          <>
            <p data-testid="login-server" className="mt-4 text-center text-xs text-text-muted">
              Connected to <span className="font-mono">{window.location.host}</span> ·{' '}
              <button type="button" data-testid="login-change-server" onClick={() => (window as any).electron.changeConnection()} className="text-primary-strong dark:text-primary hover:underline focus-visible:ring-2 focus-visible:ring-primary/40 rounded">Change</button>
            </p>
            <button type="button" data-testid="login-work-offline" onClick={() => (window as any).electron.workOffline()} className="w-full mt-2 text-sm text-text-muted hover:underline focus-visible:ring-2 focus-visible:ring-primary/40 rounded">
              Continue offline instead
            </button>
          </>
        )}

        {!config?.needsSetup && config?.emailRegistration && (
          <div className="mt-4 text-center text-sm text-text-muted">
            Don't have an account? <Link to="/register" className="text-primary-strong dark:text-primary hover:underline focus-visible:ring-2 focus-visible:ring-primary/40 rounded">Register</Link>
          </div>
        )}
        {config && !config.needsSetup && !config.emailRegistration && (
          <div data-testid="login-no-signup-hint" className="mt-4 text-center text-sm text-text-muted">
            Need an account? Ask your workspace admin for an invite link.
          </div>
        )}
      </form>
    </div>
  );
}
