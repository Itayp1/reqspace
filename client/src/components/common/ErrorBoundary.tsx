import { Component, type ErrorInfo, type ReactNode } from 'react';
import { reportClientError } from '../../utils/errorReporter';
import { useAuthStore } from '../../store/authStore';

interface Props {
  children: ReactNode;
}

interface State {
  failed: boolean;
}

/** The same steps as the sidebar's sign-out, loaded when used so the crash screen depends on as little as possible. */
async function signOut() {
  const [{ default: api, beginSignOut }, { signOutDestination }] = await Promise.all([import('../../api/axios'), import('../../utils/localMove')]);
  beginSignOut();
  try { await api.post('/auth/logout'); } catch { /* still leave locally */ }
  const to = await signOutDestination();
  useAuthStore.getState().setUser(null);
  window.location.href = to;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { failed: false };

  static getDerivedStateFromError(): State {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    reportClientError({
      kind: 'react-boundary',
      message: error.message || 'Render error',
      stack: error.stack,
      componentStack: info.componentStack ?? undefined,
    });
  }

  render() {
    if (!this.state.failed) return this.props.children;
    // If saved state caused the crash, Reload alone would loop: give a way out that does not lose work.
    const user = useAuthStore.getState().user;
    const second = 'rounded border border-border px-4 py-2 hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus';

    return (
      <div role="alert" className="flex h-screen flex-col items-center justify-center gap-4 p-4 text-center bg-background text-text">
        <h1 ref={(h) => h?.focus()} tabIndex={-1} className="outline-none text-xl font-semibold">reqSpace hit a problem</h1>
        <p className="text-text-muted">Reload to continue. Your saved work is not affected.</p>
        <div className="flex flex-wrap justify-center gap-2">
          <button
            className="rounded bg-primary-strong px-4 py-2 text-white focus-visible:ring-2 focus-visible:ring-focus"
            onClick={() => window.location.reload()}
          >
            Reload
          </button>
          {user?.isGuest ? <button className={second} onClick={() => void import('../../utils/localBackup').then((m) => m.exportEverything())}>Export my work</button>
            : user && <button className={second} onClick={() => void signOut()}>Sign out</button>}
        </div>
      </div>
    );
  }
}
