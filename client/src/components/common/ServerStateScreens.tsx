import { useEffect, useState } from 'react';
import api from '../../api/axios';
import { AuthShell, authCard } from './AuthShell';

const primary = 'w-full bg-primary-strong text-white p-2 rounded hover:bg-primary-strong-hover transition disabled:opacity-60 focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2';

/** The server is up but not ready yet: asks again until it is, then opens the page by itself. */
export function ServerStartingScreen() {
  useEffect(() => {
    const timer = setInterval(() => {
      api.get('/health')
        .then(() => window.location.reload())
        .catch((e) => { if (e.response?.data?.status === 'error') window.location.reload(); });
    }, 2000);
    return () => clearInterval(timer);
  }, []);
  return (
    <AuthShell>
      <div role="status" data-testid="server-starting" className="flex flex-col items-center gap-3 text-center">
        <span className="animate-spin motion-reduce:animate-none rounded-full h-8 w-8 border-t-2 border-b-2 border-primary" aria-hidden="true" />
        <p className="font-semibold">Starting…</p>
        <p className="text-sm text-text-muted">The server is starting. This page opens by itself when it is ready.</p>
      </div>
    </AuthShell>
  );
}

/** The server can't reach its database. Plain words first; what the server said is under Details. */
export function DbErrorScreen({ dbType, dbError }: { dbType: string; dbError: string }) {
  const [busy, setBusy] = useState(false);
  const [still, setStill] = useState(false);
  const [details, setDetails] = useState(false);

  const retry = async () => {
    setBusy(true);
    setStill(false);
    try {
      await api.get('/health');
      window.location.reload();
    } catch (e: any) {
      if (e.response?.data?.status === 'starting') { window.location.reload(); return; }
      setStill(true);
      setBusy(false);
    }
  };

  return (
    <AuthShell testid="db-error" title="reqSpace can't reach its database">
      <div className={authCard}>
        <p className="text-sm text-text-muted mb-4">You can't sign in or open your work until this is fixed. Try again in a minute. If it keeps happening, tell the person who runs this server.</p>
        {still && <p role="status" data-testid="db-still" className="text-sm mb-3">Still not working. Checked just now.</p>}
        <button type="button" data-testid="db-retry" disabled={busy} onClick={retry} className={primary}>{busy ? 'Trying…' : 'Try again'}</button>
        <button type="button" data-testid="details-toggle" aria-expanded={details} onClick={() => setDetails((v) => !v)} className="mt-3 text-sm text-text-muted hover:underline focus-visible:ring-2 focus-visible:ring-focus rounded">
          Details
        </button>
        {details && (
          <div className="mt-2 text-xs">
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 bg-surface border border-border rounded p-3">
              <dt className="text-text-muted">Database</dt><dd className="font-mono break-all">{dbType}</dd>
              <dt className="text-text-muted">Error</dt><dd className="font-mono break-all whitespace-pre-wrap" data-testid="db-error-text">{dbError}</dd>
            </dl>
            <p className="mt-2 text-text-muted">For the person who runs this server: check that the database is running, and that its address, name and password in the server's environment variables are right. For SQLite, check that the folder exists and can be written to.</p>
          </div>
        )}
      </div>
    </AuthShell>
  );
}
