import { ScriptHostPrompt } from './components/script/ScriptHostPrompt';
import React, { lazy, Suspense, useEffect, useState } from 'react';
import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import api from './api/axios';
import { useAuthStore } from './store/authStore';
import { useSettingsStore } from './store/settingsStore';
import MainLayout from './components/layout/MainLayout';
import { SocketSync } from './components/common/SocketSync';
import LoginPage from './pages/LoginPage';
import RegisterPage from './pages/RegisterPage';
import CompleteRegistrationPage from './pages/CompleteRegistrationPage';
import ForgotPasswordPage from './pages/ForgotPasswordPage';
import ResetPasswordPage from './pages/ResetPasswordPage';
import OAuthCallbackPage from './pages/OAuthCallbackPage';
import AppScreen from './pages/AppScreen';
import { ContextMenuProvider } from './components/common/ContextMenuProvider';
import ForcePasswordChangeModal from './components/auth/ForcePasswordChangeModal';
import InvitePage from './pages/InvitePage';
import { rememberReturnTo } from './utils/returnTo';
import { ToastContainer } from './components/common/ToastContainer';
import { FileDialogHost } from './components/request/FileDialog';
import { SaveTempsHost } from './components/request/SaveTempsDialog';
import { WindowFileDrop } from './components/request/WindowFileDrop';
import { EnvTransferHost } from './components/environment/EnvTransfer';
import { ExtensionDownloadModal } from './components/common/ExtensionDownloadModal';
import { WsdlRefreshHost } from './components/collection/WsdlRefreshDialog';
import { FindReplaceHost } from './components/collection/FindReplaceDialog';
import { installUnauthorizedSessionListener } from './utils/unauthorizedSession';
import { hasSessionFlag } from './utils/sessionFlag';
import { enterGuestMode, guestModeAllowed, useIsGuest } from './utils/guestMode';
import { LockDialogHost } from './components/common/GuestLock';
import { OutdatedDialogHost } from './components/common/GuestNotice';
import { LocalMoveHost } from './components/common/LocalMove';

// Their own chunks: most sessions never open either.
const AdminPage = lazy(() => import('./pages/AdminPage'));
const SharedCollectionPage = lazy(() => import('./pages/SharedCollectionPage'));
const pageLoading = <div role="status" className="p-8 text-text-muted">Loading...</div>;

// Bind before the first commit. A 401 during the loading shell (or in the
// gap before this component's effect runs) must still reach /login.
installUnauthorizedSessionListener();

// ── DB Error Banner ───────────────────────────────────────────────────────────
function DbErrorScreen({ dbType, dbError }: { dbType: string; dbError: string }) {
  const [showFix, setShowFix] = useState(false);

  return (
    <div className="min-h-screen bg-background flex flex-col items-center justify-center p-8 font-sans text-text">
      <div className="bg-surface border border-danger rounded-2xl p-10 max-w-xl w-full shadow-2xl">
        <div className="text-4xl text-center mb-4">🚨</div>
        <h2 className="text-2xl font-bold text-center mb-2 text-danger">
          Database Connection Error
        </h2>
        <p className="text-center text-text-muted mb-6 text-sm">
          The server could not connect to the database. The application is unavailable until this is fixed.
        </p>

        <div className="bg-background border border-border rounded-lg p-4 mb-6">
          <div className="flex gap-4 mb-2">
            <span className="text-text-muted text-xs font-semibold min-w-[80px]">DB TYPE</span>
            <code className="text-warning text-sm">{dbType || 'unknown'}</code>
          </div>
          <div className="flex gap-4">
            <span className="text-text-muted text-xs font-semibold min-w-[80px]">ERROR</span>
            <code className="text-danger text-xs break-all whitespace-pre-wrap">{dbError}</code>
          </div>
        </div>

        <button
          onClick={() => setShowFix(!showFix)}
          className="w-full p-2.5 bg-primary-strong text-white border-none rounded-lg font-bold text-sm cursor-pointer mb-3"
        >
          {showFix ? '▲ Hide Fix Instructions' : '▼ How to fix this'}
        </button>

        {showFix && (
          <div className="bg-background border border-border rounded-lg p-4 text-xs text-text-muted leading-relaxed">
            <p className="font-bold text-text mb-2">Common fixes:</p>
            <ul className="pl-5 flex flex-col gap-1.5 list-disc">
              <li><strong>SQLite:</strong> Check that the file path is writable and the folder exists</li>
              <li><strong>MySQL/PostgreSQL:</strong> Verify host, port, credentials, and that the DB exists</li>
              <li><strong>SQL Server:</strong> Verify server name, credentials and firewall rules</li>
            </ul>
            <p className="mt-3 text-text-muted">
              Super admins can update the DB config at{' '}
              <code className="text-primary-strong dark:text-primary">/admin → 🗄️ Database</code>
            </p>
          </div>
        )}

        <button
          onClick={() => window.location.reload()}
          className="w-full p-2.5 bg-transparent text-text-muted border border-border rounded-lg font-semibold text-sm cursor-pointer mt-2"
        >
          🔄 Retry Connection
        </button>
      </div>
    </div>
  );
}

// ── Auth Guard ────────────────────────────────────────────────────────────────
// `account`: the page needs a real account (an invite link, the admin page), so a guest is treated as signed out.
function AuthGuard({ children, requireSuperAdmin = false, account = false }: { children: React.ReactNode, requireSuperAdmin?: boolean, account?: boolean }) {
  const { user, isAuthenticated } = useAuthStore();
  const { pathname } = useLocation();

  if (!isAuthenticated || ((account || requireSuperAdmin) && user?.isGuest)) { rememberReturnTo(pathname); return <Navigate to="/login" replace />; }
  if (requireSuperAdmin && !user?.isSuperAdmin) return <Navigate to="/" replace />;

  return children;
}

// Login/register are for signed-out visitors; a signed-in user is sent to the app (A1.11).
function GuestGuard({ children }: { children: React.ReactNode }) {
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const isGuest = useIsGuest(); // a guest can still open the sign-in and register pages
  return isAuthenticated && !isGuest ? <Navigate to="/" replace /> : <>{children}</>;
}

// ── App ───────────────────────────────────────────────────────────────────────
function App() {
  const [loading, setLoading] = useState(true);
  const [dbError, setDbError] = useState<{ dbType: string; dbError: string } | null>(null);
  const setUser = useAuthStore((state) => state.setUser);
  const setWorkspaces = useAuthStore((state) => state.setWorkspaces);
  const setActiveWorkspace = useAuthStore((state) => state.setActiveWorkspace);

  useEffect(() => {
    // Same handler as the module-level bind. Do not remove it on cleanup:
    // StrictMode's setup/cleanup pass would drop a 401 before the effect re-runs.
    installUnauthorizedSessionListener();
  }, []);

  // EXPLORE-R3-EMPTY-503: a workspace load that fails later (database down, server gone) shows the same screen,
  // never an empty workspace.
  useEffect(() => {
    const onDown = (e: Event) => {
      const d = (e as CustomEvent).detail ?? {};
      setDbError({ dbType: d.dbType || 'unknown', dbError: d.dbError || 'The server cannot reach its database — check the server logs.' });
    };
    window.addEventListener('server-unavailable', onDown);
    return () => window.removeEventListener('server-unavailable', onDown);
  }, []);

  useEffect(() => {
    const initApp = async () => {
      try {
        // 1. Check server health + DB status first
        const healthRes = await api.get('/health');
        const health = healthRes.data;

        if (health.status === 'error') {
          setDbError({ dbType: health.dbType || 'unknown', dbError: health.dbError || 'Unknown DB error' });
          setLoading(false);
          return;
        }

        if (health.status === 'starting') {
          // Server still starting — retry after a moment
          setTimeout(() => window.location.reload(), 2000);
          return;
        }

        // 2. DB is OK — load user session. The httpOnly token is invisible to
        // the page, so the server also sets a script-readable `logged_in` flag.
        // Without it there is no session to look up, so skip /auth/me (and the
        // 401 it would return). Header/"both" auth modes sign the user in from
        // a proxy header with no prior cookie, so those still have to ask.
        let mayHaveSession = hasSessionFlag();
        if (!mayHaveSession) {
          try {
            const { data: cfg } = await api.get('/auth/config');
            // Guest mode: no session and the server allows it, so the visitor goes straight into the app.
            if (cfg?.guestMode && cfg?.mode === 'login' && guestModeAllowed()) { enterGuestMode(); return; }
            mayHaveSession = cfg?.mode !== 'login';
          } catch {
            mayHaveSession = true;
          }
        }
        if (!mayHaveSession) return;
        try {
          const { data: user } = await api.get('/auth/me');
          setUser(user);
          if (user.settings) useSettingsStore.getState().setSettings(user.settings);
          // Refused (403) until the forced password change is done; the modal loads them then.
          if (user.mustChangePassword) return;
          const { data: workspaces } = await api.get('/workspaces');
          setWorkspaces(workspaces);
          if (workspaces.length > 0) {
            // The persisted workspace keeps the role from the last session.
            // After a role change or removal, replace it with the server copy
            // so myRole is current as soon as the app finishes loading.
            const currentActive = useAuthStore.getState().activeWorkspace;
            let fresh = currentActive
              ? workspaces.find((w: any) => w._id === currentActive._id)
              : undefined;
            // A super admin may have opened a workspace they are not a member of (Admin > Workspaces > Open):
            // keep it as the current one, without adding it to the list.
            if (!fresh && currentActive && user.isSuperAdmin) {
              try {
                const { data: w } = await api.get(`/workspaces/${currentActive._id}`);
                fresh = { _id: w._id, name: w.name, myRole: 'owner', isPublic: w.isPublic, isPersonal: w.isPersonal };
              } catch { /* gone: fall back below */ }
            }
            setActiveWorkspace(fresh || workspaces.find((w: any) => w.isPersonal) || workspaces[0]);
          } else {
            setActiveWorkspace(null);
          }
        } catch (err: any) {
          // EXPLORE-R3-EMPTY-503: a database outage is not "signed out"; the outer catch shows the error screen.
          if (err?.response?.status === 503 && err.response.data?.code !== 'SECRET_MISSING') throw err;
          // Not authenticated — fine, will redirect to login
        }
      } catch (err: any) {
        // Can't reach server at all — check if it's a DB 503
        // A 503 from the '/api' gate means the server is up but its database is
        // not. The body is deliberately generic in production, so don't require
        // it to carry a message — without this fallback the screen never shows.
        if (err.response?.status === 503) {
          setDbError({
            dbType: err.response.data?.dbType || 'unknown',
            dbError: err.response.data?.dbError
              || 'The server cannot reach its database — check the server logs.',
          });
        }
        // Otherwise just continue — LoginPage will handle it
      } finally {
        setLoading(false);
      }
    };
    initApp();
  }, [setUser, setWorkspaces, setActiveWorkspace]);

  if (loading) {
    return (
      <div className="flex h-screen items-center justify-center flex-col gap-4 bg-background text-text-muted font-sans">
        <div className="w-10 h-10 border-3 border-border border-t-primary rounded-full animate-spin" />
        <span>Loading...</span>
      </div>
    );
  }

  // Show DB error screen if DB is unavailable
  if (dbError) {
    return <DbErrorScreen dbType={dbError.dbType} dbError={dbError.dbError} />;
  }

  return (
    <>
      <a href="#main-content" className="skip-to-main">Skip to main content</a>
      <ToastContainer />
      <FileDialogHost />
      <SaveTempsHost />
      <WindowFileDrop />
      <EnvTransferHost />
      <ForcePasswordChangeModal />
      <ExtensionDownloadModal />
      <SocketSync />
      <ScriptHostPrompt />
      <LockDialogHost />
      <OutdatedDialogHost />
      <LocalMoveHost />
      <WsdlRefreshHost />
      <ContextMenuProvider>
        <BrowserRouter>
          <FindReplaceHost />
          <Routes>
            <Route path="/login" element={<GuestGuard><LoginPage /></GuestGuard>} />
            <Route path="/register" element={<GuestGuard><RegisterPage /></GuestGuard>} />
            <Route path="/register/complete" element={<GuestGuard><CompleteRegistrationPage /></GuestGuard>} />
            <Route path="/forgot-password" element={<GuestGuard><ForgotPasswordPage /></GuestGuard>} />
            <Route path="/reset-password" element={<GuestGuard><ResetPasswordPage /></GuestGuard>} />
            <Route path="/auth/:provider/callback" element={<OAuthCallbackPage />} />
            <Route path="/share/:shortId" element={<Suspense fallback={pageLoading}><SharedCollectionPage /></Suspense>} />
            
            <Route path="/invite/:token" element={<AuthGuard account><InvitePage /></AuthGuard>} />

            <Route path="/" element={<AuthGuard><MainLayout /></AuthGuard>}>
              <Route index element={<AppScreen />} />
              <Route path="admin" element={<AuthGuard requireSuperAdmin><Suspense fallback={pageLoading}><AdminPage /></Suspense></AuthGuard>} />
            </Route>
            {/* An unknown path used to render a blank page. */}
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </BrowserRouter>
      </ContextMenuProvider>
    </>
  );
}

export default App;
