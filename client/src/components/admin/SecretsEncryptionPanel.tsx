import { useEffect, useState } from 'react';
import { CheckCircle2, AlertTriangle, ShieldCheck } from 'lucide-react';
import api from '../../api/axios';
import { apiErrorMessage } from '../../utils/apiError';
import { useToastStore } from '../../store/toastStore';

// GET /api/admin/secrets/status and POST /api/admin/secrets/reseal. Counts only, never values.
interface Status { keyConfigured: boolean; current: number; plaintext: number; previousKey: number; unreadable: number; pending: number }

const FOCUS = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary';

function Row({ id, label, hint, count, warn }: { id: string; label: string; hint: string; count: number; warn?: boolean }) {
  return (
    <li className="flex items-baseline gap-3 py-1.5 text-sm">
      <span data-testid={`secrets-count-${id}`} className={`w-12 text-right font-mono tabular-nums ${warn && count > 0 ? 'text-amber-700 dark:text-amber-400 font-semibold' : ''}`}>{count}</span>
      <span className="font-medium">{label}</span>
      <span className="text-text-muted">{hint}</span>
    </li>
  );
}

export function SecretsEncryptionPanel() {
  const addToast = useToastStore((s) => s.addToast);
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState('');
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState('');

  const load = async () => {
    setError('');
    try {
      setStatus((await api.get('/admin/secrets/status')).data);
    } catch (e) {
      setError(apiErrorMessage(e, 'Could not load the encryption status'));
    }
  };
  useEffect(() => { load(); }, []);

  const run = async () => {
    setRunning(true);
    setResult('');
    try {
      const { before, after } = (await api.post('/admin/secrets/reseal', {})).data as { before: Status; after: Status };
      const done = before.plaintext + before.previousKey - after.plaintext - after.previousKey;
      const msg = after.pending > 0
        ? `Encrypted ${done} value${done === 1 ? '' : 's'}. ${after.pending} could not be updated yet: run it again.`
        : `Done. ${done} value${done === 1 ? '' : 's'} encrypted with the current key.`;
      setResult(msg);
      setStatus(after);
      addToast(after.pending > 0 ? 'info' : 'success', msg);
    } catch (e) {
      const msg = apiErrorMessage(e, 'Encryption failed');
      setResult(msg);
      addToast('error', msg);
    } finally {
      setRunning(false);
    }
  };

  if (error) {
    return (
      <div role="alert" data-testid="secrets-error" className="p-4 border border-border rounded-lg text-sm">
        {error} <button data-testid="secrets-retry" onClick={load} className={`ml-2 underline ${FOCUS}`}>Retry</button>
      </div>
    );
  }
  if (!status) return null;

  const nothingToDo = status.pending === 0;
  return (
    <section data-testid="secrets-panel" aria-labelledby="secrets-title" className="p-4 border border-border rounded-lg bg-surface space-y-3">
      <div className="flex items-center gap-2">
        <ShieldCheck size={18} aria-hidden="true" />
        <h3 id="secrets-title" className="font-bold">Stored secrets</h3>
      </div>
      <p className="text-sm text-text-muted">
        Secret variables, auth credentials, proxy passwords and certificates are stored encrypted with <code>CERT_ENCRYPTION_KEY</code>.
        Run this after setting the key for the first time, or after replacing it (keep the old key in <code>CERT_ENCRYPTION_KEY_PREVIOUS</code> until it finishes).
      </p>
      {!status.keyConfigured && (
        <p role="alert" data-testid="secrets-no-key" className="flex items-start gap-2 text-sm text-amber-700 dark:text-amber-400">
          <AlertTriangle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
          CERT_ENCRYPTION_KEY is not set on the server. Set it and restart before encrypting.
        </p>
      )}
      <ul className="divide-y divide-border">
        <Row id="current" label="Encrypted with the current key" hint="nothing to do" count={status.current} />
        <Row id="plaintext" label="Not encrypted" hint="saved by an older version or before a key existed" count={status.plaintext} warn />
        <Row id="previous" label="Encrypted with a previous key" hint="re-encrypted with the current key" count={status.previousKey} warn />
        <Row id="unreadable" label="Cannot be opened" hint="no listed key opens them; they stay untouched" count={status.unreadable} warn />
      </ul>
      <div className="flex flex-wrap items-center gap-3">
        <button
          data-testid="secrets-run"
          onClick={run}
          disabled={running || !status.keyConfigured || nothingToDo}
          className={`border border-border rounded px-3 py-1.5 hover:bg-surface disabled:opacity-50 ${FOCUS}`}
        >
          {running ? 'Encrypting…' : 'Encrypt stored secrets now'}
        </button>
        {nothingToDo && status.keyConfigured && !result && (
          <span data-testid="secrets-up-to-date" className="flex items-center gap-1.5 text-sm text-green-700 dark:text-green-400">
            <CheckCircle2 size={14} aria-hidden="true" />All secrets use the current key
          </span>
        )}
        <span role="status" data-testid="secrets-result" className="text-sm">{result}</span>
      </div>
    </section>
  );
}
