import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import api from '../api/axios';
import { useAuthStore } from '../store/authStore';
import { OAUTH_LABELS, type OAuthProvider } from '../utils/oauth';
import { markSignedIn } from '../utils/localMove';
import { takeReturnTo } from '../utils/returnTo';
import { sessionCookieStored, SESSION_COOKIE_BLOCKED_MESSAGE } from '../utils/sessionCookie';

export default function OAuthCallbackPage() {
  const [searchParams] = useSearchParams();
  const { provider } = useParams<{ provider: string }>();
  const label = OAUTH_LABELS[provider as OAuthProvider];
  const navigate = useNavigate();
  const setUser = useAuthStore(state => state.setUser);
  const [error, setError] = useState('');
  // An authorization code is single-use: React StrictMode runs effects twice in dev, and a second
  // exchange would be rejected by the provider (or race the first one into creating the user twice).
  const exchanged = useRef(false);

  useEffect(() => {
    const code = searchParams.get('code');
    const state = searchParams.get('state');
    if (!label) {
      setError('Unknown sign-in provider.');
      return;
    }
    // The provider reports user-denied / failed consent as ?error=…
    if (searchParams.get('error')) {
      setError(searchParams.get('error_description') || searchParams.get('error') || 'Authentication failed');
      return;
    }
    if (!code || !state) {
      setError('Missing authorization code or state.');
      return;
    }

    if (exchanged.current) return;
    exchanged.current = true;

    const redirectUri = window.location.origin + window.location.pathname; // /auth/<provider>/callback

    api.post(`/auth/${provider}`, { code, redirectUri, state })
      .then(async res => {
        if (!(await sessionCookieStored())) {
          setError(SESSION_COOKIE_BLOCKED_MESSAGE);
          return;
        }
        markSignedIn('signin');
        setUser(res.data.user);
        navigate(takeReturnTo()); // back to the invite link that sent them to sign in
        window.location.reload(); // To fetch workspaces (same as password login)
      })
      .catch(err => {
        // A refused sign-in (4xx) is shown below and the API layer records 5xx; only log what has no response.
        if (!err?.response) console.error(err);
        setError(err.response?.data?.message || 'Authentication failed');
      });
  }, [searchParams, navigate, setUser, provider, label]);

  if (error) {
    return (
      <div className="flex h-screen items-center justify-center bg-surface">
        <div className="bg-background p-8 rounded-lg shadow-md w-96 max-w-[calc(100vw-2rem)] border border-border text-center">
          <div className="flex flex-col items-center mb-4">
            <img src="/reqspace-logo.jpg" alt="reqSpace Logo" className="h-16 w-16 rounded-xl object-cover border border-border shadow-sm mb-3" />
            <h1 className="text-2xl font-bold text-balance">OAuth Error</h1>
          </div>
          <p role="alert" className="text-text-muted mb-6 break-words">{error}</p>
          <Link to="/login" className="inline-block py-2 text-primary-strong dark:text-primary hover:underline focus-visible:ring-2 focus-visible:ring-primary/40 rounded">Back to login</Link>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-screen items-center justify-center bg-surface">
      <div className="flex flex-col items-center gap-4 text-text-muted">
        <div className="animate-spin rounded-full h-10 w-10 border-t-2 border-b-2 border-primary"></div>
        <span>Authenticating with {label}…</span>
      </div>
    </div>
  );
}
