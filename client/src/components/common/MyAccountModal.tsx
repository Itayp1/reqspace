import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import api from '../../api/axios';
import { useAuthStore } from '../../store/authStore';
import { useToastStore } from '../../store/toastStore';
import { useEscape } from '../../hooks/useEscape';
import { apiErrorMessage } from '../../utils/apiError';
import { ModalOverlay } from './ModalOverlay';
import { Button, IconButton } from '../ui/Button';

const INPUT = 'w-full h-10 px-2.5 bg-background border border-border rounded focus:border-focus focus-visible:ring-2 focus-visible:ring-focus outline-none aria-invalid:border-danger pointer-coarse:h-11';

type Field = 'current' | 'new' | 'confirm';

/** "My account": the signed-in user's own name and password (the email is read only). Opened from the sidebar. */
export default function MyAccountModal({ onClose }: { onClose: () => void }) {
  const user = useAuthStore((s) => s.user)!;
  const [name, setName] = useState(user.name);
  const [nameError, setNameError] = useState('');
  const [savingName, setSavingName] = useState(false);
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState(false);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<{ text: string; field?: Field } | null>(null);
  const [busy, setBusy] = useState(false);
  // A new object each time, so asking for the same element twice focuses it twice.
  const [focus, setFocus] = useState<{ id: string } | null>(null);
  useEffect(() => { if (focus) document.getElementById(focus.id)?.focus(); }, [focus]);

  // Some sign-in answers (SSO) do not say whether the account has a password: ask.
  const unknown = user.hasPassword === undefined;
  useEffect(() => {
    if (!unknown) return;
    api.get('/auth/me').then(({ data }) => {
      const now = useAuthStore.getState().user;
      if (now) useAuthStore.getState().setUser({ ...now, hasPassword: data.hasPassword });
    }).catch(() => { /* the server still refuses a change it cannot make */ });
  }, [unknown]);

  const close = () => { if (!busy) onClose(); };
  useEscape(close);

  const saveName = async (e: React.FormEvent) => {
    e.preventDefault();
    const value = name.trim();
    if (savingName || value === user.name) return;
    const problem = !value ? 'Enter your name.' : /[<>]/.test(value) ? 'Name cannot contain < or > characters.' : '';
    setNameError(problem);
    if (problem) { setFocus({ id: 'account-name' }); return; }
    setSavingName(true);
    try {
      const { data } = await api.put('/auth/profile', { name: value });
      useAuthStore.getState().setUser({ ...useAuthStore.getState().user!, name: data.name });
      setName(data.name);
      useToastStore.getState().addToast('success', 'Name saved');
    } catch (err) {
      setNameError(apiErrorMessage(err, 'Could not save your name. Try again.'));
    } finally {
      setSavingName(false);
      setFocus({ id: 'account-name' });
    }
  };

  const fail = (text: string, field?: Field) => {
    setError({ text, field });
    setFocus({ id: `account-${field ?? 'current'}` });
  };

  const clearPasswords = () => { setCurrent(''); setNext(''); setConfirm(''); setError(null); };

  const changePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    // The same rules as the server, checked before asking it.
    if (!current) return fail('Enter your current password.', 'current');
    if (next.length < 8) return fail('Password must be at least 8 characters long.', 'new');
    if (next !== confirm) return fail('Passwords do not match.', 'confirm');
    setBusy(true);
    setError(null);
    try {
      await api.post('/auth/change-password', { currentPassword: current, newPassword: next });
      clearPasswords();
      setOpen(false);
      setDone(true);
      setFocus({ id: 'account-change-password' });
    } catch (err: any) {
      const message = apiErrorMessage(err, 'Could not change your password. Try again.').replace(/([^.!?])$/, '$1.');
      const wrong = /current password is incorrect/i.test(message);
      if (wrong) setCurrent('');
      fail(message, wrong || err.response?.status === 429 ? 'current' : /must be different/i.test(message) ? 'new' : undefined);
    } finally {
      setBusy(false);
    }
  };

  const invalid = (field: Field) => (error?.field === field ? { 'aria-invalid': true, 'aria-describedby': 'account-password-error' } : {});
  const passwordField = (field: Field, label: string, value: string, set: (v: string) => void, autoComplete: string, testId: string, hint?: string) => (
    <div>
      <label htmlFor={`account-${field}`} className="block font-medium mb-1">{label}</label>
      <input id={`account-${field}`} data-testid={testId} type="password" autoComplete={autoComplete} value={value} onChange={(e) => set(e.target.value)} className={INPUT} {...invalid(field)} />
      {hint && <p className="text-xs text-text-muted mt-1">{hint}</p>}
    </div>
  );

  return (
    <ModalOverlay onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div role="dialog" aria-modal="true" aria-labelledby="my-account-title" data-testid="my-account" className="bg-surface border border-border rounded-lg shadow-xl w-full max-w-[440px] max-h-full flex flex-col text-sm text-text">
        <div className="flex items-center justify-between gap-2 px-5 py-3 border-b border-border">
          <h2 id="my-account-title" className="text-base font-semibold">My account</h2>
          <IconButton data-testid="account-close" data-autofocus aria-label="Close" title="Close" disabled={busy} onClick={close}><X className="w-4 h-4" aria-hidden="true" /></IconButton>
        </div>
        <div className="overflow-y-auto p-5 space-y-4">
          <form onSubmit={saveName} noValidate>
            <label htmlFor="account-name" className="block font-medium mb-1">Name</label>
            <div className="flex gap-2">
              <input id="account-name" data-testid="account-name" autoComplete="name" dir="auto" maxLength={100} value={name} onChange={(e) => { setName(e.target.value); setNameError(''); }}
                className={`${INPUT} min-w-0`} aria-invalid={nameError ? true : undefined} aria-describedby={nameError ? 'account-name-error' : undefined} />
              <Button type="submit" variant="secondary" size="lg" className="h-10!" data-testid="account-name-save" disabled={savingName || name.trim() === user.name}>Save</Button>
            </div>
            {nameError
              ? <p id="account-name-error" data-testid="account-name-error" role="alert" className="text-xs text-danger mt-1">{nameError}</p>
              : <p className="text-xs text-text-muted mt-1">Other people in your workspaces see this name.</p>}
          </form>
          <div>
            <div className="font-medium">Email</div>
            <div data-testid="account-email" className="mt-1 break-all">{user.email}</div>
            <p className="text-xs text-text-muted mt-1">You sign in with this email. It can't be changed.</p>
          </div>
          <div className="border-t border-border pt-4">
            <div className="flex items-center justify-between gap-3">
              <h3 className="font-medium">{open ? 'Change password' : 'Password'}</h3>
              {!open && user.hasPassword !== false && <Button id="account-change-password" data-testid="account-change-password" variant="secondary" onClick={() => { setOpen(true); setDone(false); setFocus({ id: 'account-current' }); }}>Change password</Button>}
            </div>
            {user.hasPassword === false && <p data-testid="account-sso-note" className="text-text-muted mt-1">You sign in with SSO, so this account has no password in reqSpace. To change the password you sign in with, go to your SSO provider.</p>}
            {done && !open && (
              <div role="status" data-testid="account-password-saved" className="mt-3 bg-success-subtle border border-success rounded px-2.5 py-2">
                <b className="block">Password changed</b>You are still signed in here. Everywhere else you were signed out, and your access tokens stopped working.
              </div>
            )}
            {open && (
              <form onSubmit={changePassword} noValidate className="mt-4 space-y-4">
                {error && <div id="account-password-error" data-testid="account-password-error" role="alert" className="bg-danger-subtle text-danger border border-danger rounded px-2.5 py-2">{error.text}</div>}
                {/* For password managers: which account these passwords belong to. */}
                <input type="email" autoComplete="username" value={user.email} readOnly hidden />
                {passwordField('current', 'Current password', current, setCurrent, 'current-password', 'account-current-password')}
                {passwordField('new', 'New password', next, setNext, 'new-password', 'account-new-password', 'At least 8 characters.')}
                {passwordField('confirm', 'Confirm new password', confirm, setConfirm, 'new-password', 'account-confirm-password')}
                <ul data-testid="account-password-effects" className="list-disc pl-5 text-xs text-text-muted space-y-1">
                  <li>You stay signed in here, and are signed out everywhere else.</li>
                  <li>Your access tokens stop working. Scripts and agents that use them need new ones.</li>
                </ul>
                <div className="flex justify-end gap-2">
                  <Button variant="secondary" size="lg" data-testid="account-password-cancel" disabled={busy} onClick={() => { clearPasswords(); setOpen(false); setFocus({ id: 'account-change-password' }); }}>Cancel</Button>
                  <Button type="submit" size="lg" data-testid="account-password-submit" disabled={busy}>{busy ? 'Changing…' : 'Change password'}</Button>
                </div>
              </form>
            )}
          </div>
        </div>
      </div>
    </ModalOverlay>
  );
}
