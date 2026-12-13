import React, { useState } from 'react';
import { useAuthStore } from '../../store/authStore';
import api, { beginSignOut } from '../../api/axios';
import { signOutDestination } from '../../utils/localMove';
import { Shield } from 'lucide-react';
import { ModalOverlay } from '../common/ModalOverlay';

export default function ForcePasswordChangeModal() {
  const { user, setUser } = useAuthStore();
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [errorField, setErrorField] = useState<'new' | 'confirm' | 'both'>('both');
  const [loading, setLoading] = useState(false);

  // If the user doesn't need to change password, don't render anything
  if (!user?.mustChangePassword) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    // Same rule as the server (POST /auth/change-password): at least 8 characters.
    if (password.length < 8) {
      setError('Password must be at least 8 characters long.');
      setErrorField('new');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      setErrorField('confirm');
      return;
    }

    setLoading(true);
    setError('');

    try {
      await api.post('/auth/change-password', { newPassword: password });
      setUser({ ...user, mustChangePassword: false });
      // The server refused /workspaces while the flag was set, so load them now.
      const { data: workspaces } = await api.get('/workspaces');
      const { setWorkspaces, setActiveWorkspace, activeWorkspace } = useAuthStore.getState();
      setWorkspaces(workspaces);
      if (!activeWorkspace || !workspaces.some((w: any) => w._id === activeWorkspace._id)) {
        setActiveWorkspace(workspaces.find((w: any) => w.isPersonal) || workspaces[0] || null);
      }
    } catch (err: any) {
      setError(err.response?.data?.message || 'Failed to change password. Please try again.');
      setErrorField('both');
      setLoading(false);
    }
  };

  // The only way out of a forced change is to leave: same steps as the sidebar's sign-out.
  const signOut = async () => {
    beginSignOut();
    try { await api.post('/auth/logout'); } catch { /* still leave locally */ }
    const to = await signOutDestination();
    setUser(null);
    window.location.href = to;
  };

  // Only the field at fault gets the red border (UX-064).
  const newInvalid = !!error && errorField !== 'confirm';
  const confirmInvalid = !!error && errorField !== 'new';

  return (
    <ModalOverlay className="backdrop-blur-sm">
      <div role="dialog" aria-modal="true" aria-labelledby="force-pw-title" className="bg-surface border border-border rounded-lg shadow-2xl p-6 sm:p-8 max-w-md w-full">
        <div className="flex justify-center mb-6 text-primary-strong dark:text-primary">
          <Shield className="w-12 h-12" aria-hidden="true" />
        </div>
        <h2 id="force-pw-title" className="text-2xl font-bold text-center mb-2">Change your password</h2>
        <p className="text-text-muted text-center text-sm mb-6">
          For security reasons, choose a new password before you continue. It must be at least 8 characters.
        </p>

        <form onSubmit={handleSubmit} noValidate className="space-y-4">
          <div>
            <label htmlFor="force-pw-new" className="block text-sm font-medium mb-1">New password</label>
            <input
              id="force-pw-new"
              name="new-password"
              autoComplete="new-password"
              autoFocus
              data-testid="new-password-input"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full p-2.5 bg-background border border-border rounded focus:border-primary focus-visible:ring-2 focus-visible:ring-primary/40 outline-none aria-invalid:border-danger aria-invalid:focus:border-danger aria-invalid:focus-visible:ring-danger/30 dark:aria-invalid:border-danger dark:aria-invalid:focus:border-danger"
              aria-invalid={newInvalid || undefined}
              aria-describedby={newInvalid ? 'force-pw-error' : undefined}
            />
          </div>
          <div>
            <label htmlFor="force-pw-confirm" className="block text-sm font-medium mb-1">Confirm password</label>
            <input
              id="force-pw-confirm"
              name="confirm-password"
              autoComplete="new-password"
              data-testid="confirm-password-input"
              type="password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              className="w-full p-2.5 bg-background border border-border rounded focus:border-primary focus-visible:ring-2 focus-visible:ring-primary/40 outline-none aria-invalid:border-danger aria-invalid:focus:border-danger aria-invalid:focus-visible:ring-danger/30 dark:aria-invalid:border-danger dark:aria-invalid:focus:border-danger"
              aria-invalid={confirmInvalid || undefined}
              aria-describedby={confirmInvalid ? 'force-pw-error' : undefined}
            />
          </div>
          
          {error && <div id="force-pw-error" role="alert" className="bg-danger-subtle text-danger border border-danger p-2 rounded text-sm text-center">{error}</div>}

          <button
            data-testid="change-password-submit"
            type="submit"
            disabled={loading}
            className="w-full bg-primary-strong text-white p-2.5 rounded font-bold hover:bg-primary-strong-hover transition disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
          >
            {loading ? 'Updating…' : 'Update password'}
          </button>
          <button
            type="button"
            data-testid="force-pw-sign-out"
            onClick={signOut}
            className="w-full pointer-coarse:py-2.5 text-sm text-text-muted hover:underline rounded focus-visible:ring-2 focus-visible:ring-primary/40"
          >
            Sign out
          </button>
        </form>
      </div>
    </ModalOverlay>
  );
}
