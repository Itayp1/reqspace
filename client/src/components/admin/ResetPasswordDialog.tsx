import { useEffect, useRef, useState } from 'react';
import { Check, Copy, KeyRound, TriangleAlert } from 'lucide-react';
import { ModalOverlay } from '../common/ModalOverlay';
import api from '../../api/axios';
import { apiErrorMessage } from '../../utils/apiError';
import { copyText } from '../../utils/clipboard';
import { useEscape } from '../../hooks/useEscape';

const FAILED = 'Could not reset the password. Try again.';
const NO_ANSWER = 'No answer from the server. The password may already have changed. Try again to get a new temporary password.';
const FOCUS = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus';
const BTN = `px-4 py-2 text-sm rounded-lg font-medium transition-colors max-md:min-h-11 disabled:opacity-60 flex items-center justify-center gap-2 ${FOCUS}`;
const PLAIN = `${BTN} border border-border hover:bg-hover`;
const PRIMARY = `${BTN} bg-primary-strong hover:bg-primary-strong-hover text-white`;

const until = (iso: string) => new Date(iso).toLocaleString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });

function Warning({ testId, role, children }: { testId: string; role?: string; children: React.ReactNode }) {
  return (
    <div role={role} data-testid={testId} className="flex gap-2 text-sm bg-warning-subtle rounded-md px-3 py-2.5 mb-4">
      <TriangleAlert size={16} className="text-warning shrink-0 mt-0.5" aria-hidden="true" /><span>{children}</span>
    </div>
  );
}

/**
 * An admin resets a user's password: it asks, then shows the temporary password in the same dialog. The password
 * lives only in this component's state: closing the dialog forgets it.
 */
export function ResetPasswordDialog({ user, onClose, onReset }: {
  user: { _id: string; name: string; email: string; status?: string };
  onClose: () => void;
  onReset: (expiresAt: string) => void;
}) {
  const [result, setResult] = useState<{ temporaryPassword: string; expiresAt: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false); // synchronous guard: state is stale between rapid clicks
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const [warned, setWarned] = useState(false);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const copyRef = useRef<HTMLButtonElement>(null);
  const doneRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => { cancelRef.current?.focus(); }, []); // the safe choice, so a stray Enter resets nothing
  useEffect(() => { if (error) confirmRef.current?.focus(); }, [error]);
  useEffect(() => { if (result) copyRef.current?.focus(); }, [result]);
  useEffect(() => { if (copied) doneRef.current?.focus(); }, [copied]);

  /** Cancel, Done and Escape. A password that was never copied cannot be shown again: the first try only warns. */
  const close = () => {
    if (busyRef.current) return;
    if (result && !copied && !warned) { setWarned(true); return; }
    onClose();
  };
  useEscape(close);

  const submit = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError('');
    dialogRef.current?.focus(); // the buttons are about to be disabled; keep focus inside
    try {
      const { data } = await api.post(`/admin/users/${user._id}/reset-password`);
      setResult(data);
      onReset(data.expiresAt);
    } catch (e: any) {
      const status = e?.response?.status;
      setError(!e?.response || [502, 503, 504].includes(status) ? NO_ANSWER : apiErrorMessage(e, FAILED));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const markCopied = () => { setCopied(true); setWarned(false); };
  const copy = async () => {
    if (await copyText(result!.temporaryPassword)) markCopied();
    else inputRef.current?.select();
  };

  return (
    // A click outside closes the question, never the password.
    <ModalOverlay role="presentation" onClick={(e) => { if (e.target === e.currentTarget && !result) close(); }}>
      <div
        ref={dialogRef}
        tabIndex={-1}
        role={result ? 'dialog' : 'alertdialog'}
        aria-modal="true"
        aria-labelledby="reset-password-title"
        aria-describedby="reset-password-description"
        aria-busy={busy}
        data-testid="reset-password-dialog"
        className="bg-background text-text border border-border rounded-lg shadow-xl w-full max-w-md max-h-[90vh] overflow-y-auto p-6 outline-none [overflow-wrap:anywhere]"
      >
        <div className="flex items-center gap-3 mb-4">
          <div className={`p-2 rounded-lg shrink-0 ${result ? 'bg-success-subtle text-success' : 'bg-danger-subtle text-danger'}`} aria-hidden="true">
            {result ? <Check size={20} /> : <KeyRound size={20} />}
          </div>
          <h2 id="reset-password-title" className="text-base font-semibold min-w-0">
            {result ? <>Temporary password for <bdi>{user.name}</bdi></> : 'Reset password'}
          </h2>
        </div>

        {!result ? (
          <>
            <div id="reset-password-description" className="text-sm">
              <p className="mb-3">Reset the password of <strong><bdi>{user.name}</bdi></strong> ({user.email})?</p>
              <ul data-testid="reset-password-effects" className="list-disc pl-5 mb-4 space-y-1.5 text-text-muted">
                <li>You get a temporary password to pass on. It works for 3 days.</li>
                <li>They are signed out everywhere, and their current password stops working.</li>
                <li>Their access tokens are revoked, in case someone else has them. Scripts and agents need new ones.</li>
                <li>At the next sign-in they choose their own password. You will not know it.</li>
              </ul>
            </div>
            {user.status === 'suspended' && <Warning testId="reset-password-suspended">This account is suspended. They cannot sign in until you reactivate it.</Warning>}
            {error && <div role="alert" data-testid="reset-password-error" className="bg-danger-subtle text-danger border border-danger/30 rounded-md p-2 mb-4 text-sm">{error}</div>}
            <div className="flex gap-3 justify-end max-md:flex-col-reverse">
              <button ref={cancelRef} type="button" data-testid="reset-password-cancel" onClick={close} disabled={busy} className={PLAIN}>Cancel</button>
              <button ref={confirmRef} type="button" data-testid="reset-password-confirm" onClick={submit} disabled={busy} className={`${BTN} bg-danger-strong hover:bg-danger-strong-hover text-white`}>
                {busy ? 'Resetting…' : 'Reset password'}
              </button>
            </div>
          </>
        ) : (
          <>
            <p id="reset-password-description" className="text-sm mb-3">Pass it on yourself, for example by phone or in a private message. reqSpace does not send it.</p>
            <div className="flex gap-2 mb-3 max-md:flex-col">
              <input ref={inputRef} readOnly value={result.temporaryPassword} aria-label="Temporary password" spellCheck={false} data-testid="temp-password"
                onFocus={(e) => e.currentTarget.select()} onCopy={markCopied}
                className={`flex-1 min-w-0 px-3 py-2 max-md:min-h-11 max-md:text-center font-mono bg-surface border border-border rounded-lg ${FOCUS}`} />
              <button ref={copyRef} type="button" data-testid="temp-password-copy" onClick={copy} className={copied ? PLAIN : PRIMARY}>
                {copied ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}{copied ? 'Copied' : 'Copy'}
              </button>
            </div>
            <p className="text-sm text-text-muted mb-4">Shown only once. Works until {until(result.expiresAt)}.</p>
            {warned && <Warning role="alert" testId="temp-password-warning">You have not copied the password, and it cannot be shown again. If it gets lost, reset the password again.</Warning>}
            <div className="flex justify-end max-md:flex-col">
              <button ref={doneRef} type="button" data-testid="temp-password-done" onClick={close} className={copied ? PRIMARY : PLAIN}>
                {warned ? 'Close without copying' : 'Done'}
              </button>
            </div>
          </>
        )}
      </div>
    </ModalOverlay>
  );
}
