import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import api from '../api/axios';
import { AuthShell, authCard } from '../components/common/AuthShell';
import { apiErrorMessage } from '../utils/apiError';

const inputClass = 'w-full p-2 border border-border rounded bg-background text-text focus:outline-none focus:border-focus focus-visible:ring-2 focus-visible:ring-focus aria-[invalid=true]:border-danger dark:aria-[invalid=true]:border-danger';

// The page the reset email links to (spec 3.1): check the link, ask for the new password twice, say it worked.
export default function ResetPasswordPage() {
  const [params] = useSearchParams();
  const token = params.get('token') || '';
  const navigate = useNavigate();
  const [state, setState] = useState<'checking' | 'ready' | 'bad' | 'linkdown' | 'done'>('checking');
  const [attempt, setAttempt] = useState(0);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [invalid, setInvalid] = useState<Array<'password' | 'confirm'>>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.get('/auth/password/verify', { params: { token } })
      .then((res) => { setEmail(res.data.email); setState('ready'); })
      // Only a 400 says something about the link; anything else is the connection or the server.
      .catch((err) => setState(err?.response?.status === 400 ? 'bad' : 'linkdown'));
  }, [token, attempt]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const fail = (message: string, fields: Array<'password' | 'confirm'>, focus: string) => {
      setError(message); setInvalid(fields);
      document.getElementById(focus)?.focus();
    };
    if (!password || !confirm) return fail('Enter a new password and confirm it.', [...(!password ? ['password' as const] : []), ...(!confirm ? ['confirm' as const] : [])], !password ? 'reset-new' : 'reset-confirm');
    if (password.length < 8) return fail('Password must be at least 8 characters long.', ['password'], 'reset-new');
    if (password !== confirm) { setConfirm(''); return fail('Passwords do not match.', ['confirm'], 'reset-confirm'); }
    setError(''); setInvalid([]); setBusy(true);
    try {
      const res = await api.post('/auth/password/reset', { token, password });
      setEmail(res.data?.email || email);
      setState('done');
    } catch (err: any) {
      if (err?.response?.status === 400 && /link/i.test(err.response?.data?.message || '')) setState('bad');
      else setError(apiErrorMessage(err, 'Could not change the password. Try again.'));
    }
    setBusy(false);
  };

  const primary = 'w-full bg-primary-strong text-white p-2 rounded hover:bg-primary-strong-hover transition disabled:opacity-60 focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2';
  const backBtn = <button type="button" data-testid="reset-back" onClick={() => navigate('/login')} className="w-full mt-2 p-2 text-sm text-text-muted hover:underline focus-visible:ring-2 focus-visible:ring-focus rounded">Back to sign in</button>;
  const shell = (testid: string, title: string, children: React.ReactNode) => (
    <AuthShell title={title}>
      <div className={authCard} data-testid={testid}>
        {children}
      </div>
    </AuthShell>
  );

  if (state === 'checking') return shell('reset-checking', 'Checking your link…', null);
  if (state === 'linkdown') {
    return shell('reset-check-down', 'Reset your password', <>
      <p role="alert" data-testid="reset-check-error" className="bg-danger-subtle text-danger border border-danger p-2 rounded mb-4 text-sm">Couldn't check your link. Check your connection and try again.</p>
      <button type="button" data-testid="reset-check-retry" onClick={() => { setState('checking'); setAttempt((n) => n + 1); }} className={primary}>Try again</button>
      {backBtn}
    </>);
  }
  if (state === 'bad') {
    return shell('reset-bad', 'This link does not work', <>
      <p role="alert" data-testid="reset-bad-text" className="text-text-muted mb-4">This link is invalid or has expired. A reset link works for one hour, and only once.</p>
      <button type="button" data-testid="reset-new-link" onClick={() => navigate('/forgot-password')} className={primary}>Get a new link</button>
      {backBtn}
    </>);
  }
  if (state === 'done') {
    return shell('reset-done', 'Password changed', <>
      <p role="status" data-testid="reset-done-text" className="mb-2">You can now sign in with your new password.</p>
      <p className="text-sm text-text-muted mb-4">For your safety, you were signed out on your other devices.</p>
      <button type="button" data-testid="reset-signin" onClick={() => navigate(`/login?email=${encodeURIComponent(email)}`)} className={primary}>Sign in</button>
    </>);
  }
  return shell('reset-form', 'Choose a new password', (
    <form onSubmit={submit} noValidate>
      <p className="text-sm text-text-muted mb-3">For <b data-testid="reset-for" dir="auto">{email}</b>. At least 8 characters.</p>
      {error && <div id="reset-error" data-testid="reset-error" role="alert" className="bg-danger-subtle text-danger border border-danger p-2 rounded mb-4 text-sm">{error}</div>}
      <div className="mb-4">
        <label htmlFor="reset-new" className="block text-sm font-medium mb-1">New password</label>
        <input id="reset-new" data-testid="reset-new" type="password" autoComplete="new-password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)}
          aria-invalid={invalid.includes('password') || undefined} aria-describedby={error ? 'reset-error' : undefined} className={inputClass} />
      </div>
      <div className="mb-6">
        <label htmlFor="reset-confirm" className="block text-sm font-medium mb-1">Confirm new password</label>
        <input id="reset-confirm" data-testid="reset-confirm" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)}
          aria-invalid={invalid.includes('confirm') || undefined} aria-describedby={error ? 'reset-error' : undefined} className={inputClass} />
      </div>
      <button data-testid="reset-save" type="submit" disabled={busy} className={primary}>{busy ? 'Saving…' : 'Save new password'}</button>
    </form>
  ));
}
