import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import api from '../api/axios';
import { apiErrorMessage } from '../utils/apiError';
import { enabledOAuthProviders } from '../components/common/OAuthButtons';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Step 1 of "Forgot password?": ask for the email, then the same "Check your inbox" page for every address (spec 3.1).
export default function ForgotPasswordPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const [email, setEmail] = useState<string>((location.state as any)?.email || '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [resent, setResent] = useState(false);
  const [googleHint, setGoogleHint] = useState(false);

  useEffect(() => {
    api.get('/auth/config').then((res) => setGoogleHint(enabledOAuthProviders(res.data).length > 0)).catch(() => {});
  }, []);

  const send = async (again = false) => {
    if (busy) return;
    const value = email.trim();
    if (!value) { setError('Enter your email.'); return; }
    if (!EMAIL_RE.test(value)) { setError('Enter a valid email address.'); return; }
    setError('');
    setBusy(true);
    try {
      await api.post('/auth/password/forgot', { email: value });
      setSent(true);
      setResent(again);
    } catch (err: any) {
      setError(apiErrorMessage(err, 'Could not send the link. Try again.'));
    }
    setBusy(false);
  };

  const back = <button type="button" data-testid="reset-back" onClick={() => navigate('/login')} className="w-full mt-2 p-2 text-sm text-text-muted hover:underline focus-visible:ring-2 focus-visible:ring-primary/40 rounded">Back to sign in</button>;
  const logo = <img src="/reqspace-logo.jpg" alt="reqSpace Logo" className="h-16 w-16 rounded-xl object-cover border border-border shadow-sm mb-3" />;

  if (sent) {
    return (
      <div className="flex h-screen items-center justify-center bg-surface">
        <div data-testid="reset-sent" className="bg-background p-8 rounded-lg shadow-md w-96 max-w-[calc(100vw-2rem)] border border-border">
          <div className="flex flex-col items-center mb-4">{logo}<h1 className="text-2xl font-bold text-center text-balance">Check your inbox</h1></div>
          <p data-testid="reset-sent-text" className="mb-3">If <b dir="auto">{email.trim()}</b> has a reqSpace account with a password, a link to reset it is on its way. It works for one hour.</p>
          <p className="text-sm text-text-muted mb-3">Didn't get it? Check your spam folder, or send it again.</p>
          {resent
            ? <p role="status" data-testid="reset-resent" className="text-sm text-text-muted">Sent again. Wait a few minutes before asking for another.</p>
            : <button type="button" data-testid="reset-resend" disabled={busy} onClick={() => send(true)} className="w-full p-2 rounded border border-border hover:bg-hover disabled:opacity-60 focus-visible:ring-2 focus-visible:ring-primary/40">{busy ? 'Sending…' : 'Send it again'}</button>}
          {error && <div data-testid="reset-error" role="alert" className="bg-danger-subtle text-danger border border-danger p-2 rounded mt-3 text-sm">{error}</div>}
          {back}
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-screen items-center justify-center bg-surface">
      <form data-testid="reset-request" noValidate onSubmit={(e) => { e.preventDefault(); void send(); }} className="bg-background p-8 rounded-lg shadow-md w-96 max-w-[calc(100vw-2rem)] border border-border">
        <div className="flex flex-col items-center mb-4">{logo}<h1 className="text-2xl font-bold text-center text-balance">Reset your password</h1></div>
        <p className="text-sm text-text-muted mb-3">Enter the email you sign in with. We'll send you a link to choose a new password.</p>
        {googleHint && <p data-testid="reset-google-hint" className="text-sm text-text-muted mb-3">Signed up with Google? You have no password: go back and choose Continue with Google.</p>}
        {error && <div id="reset-error" data-testid="reset-error" role="alert" className="bg-danger-subtle text-danger border border-danger p-2 rounded mb-4 text-sm">{error}</div>}
        <div className="mb-4">
          <label htmlFor="reset-email" className="block text-sm font-medium mb-1">Email</label>
          <input id="reset-email" data-testid="reset-email" name="email" type="email" autoComplete="email" spellCheck={false} autoFocus placeholder="you@example.com" value={email}
            aria-invalid={error ? true : undefined} aria-describedby={error ? 'reset-error' : undefined} onChange={(e) => setEmail(e.target.value)}
            className="w-full p-2 border border-border rounded bg-background text-text focus:outline-none focus:border-primary focus-visible:ring-2 focus-visible:ring-primary/40 aria-[invalid=true]:border-danger dark:aria-[invalid=true]:border-danger" />
        </div>
        <button data-testid="reset-send" type="submit" disabled={busy} className="w-full bg-primary-strong text-white p-2 rounded hover:bg-primary-strong-hover transition disabled:opacity-60 focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-2">
          {busy ? 'Sending…' : 'Send reset link'}
        </button>
        {back}
      </form>
    </div>
  );
}
