import { ScriptHostPrompt } from './components/script/ScriptHostPrompt';
import { DbErrorScreen, ServerStartingScreen } from './components/common/ServerStateScreens';
import React, { lazy, Suspense, useEffect, useState } from 'react';
import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import api from './api/axios';
import { useAuthStore } from './store/authStore';
import { useSettingsStore } from './store/settingsStore';
import MainLayout from './components/layout/MainLayout';
import { SocketSync } from './components/common/SocketSync';
import LoginPage from './pages/LoginPage';
import CompleteRegistrationPage from './pages/CompleteRegistrationPage';
import ForgotPasswordPage from './pages/ForgotPasswordPage';
import ResetPasswordPage from './pages/ResetPasswordPage';
import OAuthCallbackPage from './pages/OAuthCallbackPage';
import AppScreen from './pages/AppScreen';
import { ContextMenuProvider } from './components/common/ContextMenuProvider';
import ForcePasswordChangeModal from './components/auth/ForcePasswordChangeModal';
import { InvitesGate } from './components/workspace/Invites';
import { rememberReturnTo, takeJoined } from './utils/returnTo';
import { useToastStore } from './store/toastStore';
import { ToastContainer } from './components/common/ToastContainer';
import { FileDialogHost } from './components/request/FileDialog';
import { SaveTempsHost } from './components/request/SaveTempsDialog';
import { WindowFileDrop } from './components/request/WindowFileDrop';
import { EnvTransferHost } from './components/environment/EnvTransfer';
import { AskBeforeSendHost } from './components/environment/AskBeforeSend';
import { ExtensionDownloadModal } from './components/common/ExtensionDownloadModal';
import { WsdlRefreshHost } from './components/collection/WsdlRefreshDialog';
import { FindReplaceHost } from './components/collection/FindReplaceDialog';
import { installUnauthorizedSessionListener } from './utils/unauthorizedSession';
import { hasSessionFlag } from './utils/sessionFlag';
import { enterGuestMode, guestModeAllowed, useIsGuest } from './utils/guestMode';
import { LockDialogHost } from './components/common/GuestLock';
import { OutdatedDialogHost } from './components/common/GuestNotice';
import { LocalMoveHost } from './components/common/LocalMove';

// Their own chunks: most sessions never open them.
const AdminPage = lazy(() => import('./pages/AdminPage'));
const RegisterPage = lazy(() => import('./pages/RegisterPage'));
const InvitePage = lazy(() => import('./pages/InvitePage'));
const SharedCollectionPage = lazy(() => import('./pages/SharedCollectionPage'));
const pageLoading = <div role="status" className="p-8 text-text-muted">Loading…</div>;

// Bind before the first commit. A 401 during the loading shell (or in the
// gap before this component's effect runs) must still reach /login.
installUnauthorizedSessionListener();

// ── Auth Guard ────────────────────────────────────────────────────────────────
// The admin page needs a real account, so there a guest is treated as signed out.
function AuthGuard({ children, requireSuperAdmin = false }: { children: React.ReactNode, requireSuperAdmin?: boolean }) {
  const { user, isAuthenticated } = useAuthStore();
  const { pathname } = useLocation();

  if (!isAuthenticated || (requireSuperAdmin && user?.isGuest)) { rememberReturnTo(pathname); return <Navigate to="/login" replace />; }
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
  const [starting, setStarting] = useState(false);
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
        // 1. Check server health + DB status first. It answers 503 while starting or without a database,
        // so both arrive in the catch below.
        await api.get('/health');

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
            // Just signed up through an invite link: open that workspace and say so.
            const joined = takeJoined();
            if (joined) {
              fresh = workspaces.find((w: any) => w._id === joined.workspaceId) ?? fresh;
              useToastStore.getState().addToast('success', joined.text, undefined, joined.title);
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
        if (err.response?.data?.status === 'starting') {
          setStarting(true);
        } else if (err.response?.status === 503) {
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
      <div role="status" className="flex h-screen items-center justify-center flex-col gap-4 bg-background text-text-muted font-sans">
        <div className="w-10 h-10 border-3 border-border border-t-primary rounded-full animate-spin" />
        <span>Loading…</span>
      </div>
    );
  }

  if (starting) return <ServerStartingScreen />;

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
      <AskBeforeSendHost />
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
            <Route path="/register" element={<GuestGuard><Suspense fallback={pageLoading}><RegisterPage /></Suspense></GuestGuard>} />
            <Route path="/register/complete" element={<GuestGuard><CompleteRegistrationPage /></GuestGuard>} />
            <Route path="/forgot-password" element={<GuestGuard><ForgotPasswordPage /></GuestGuard>} />
            <Route path="/reset-password" element={<GuestGuard><ResetPasswordPage /></GuestGuard>} />
            <Route path="/auth/:provider/callback" element={<OAuthCallbackPage />} />
            <Route path="/share/:shortId" element={<Suspense fallback={pageLoading}><SharedCollectionPage /></Suspense>} />
            
            {/* Public: a signed-out visitor can create an account there (INVITE-SIGNUP). */}
            <Route path="/invite/:token" element={<Suspense fallback={pageLoading}><InvitePage /></Suspense>} />

            <Route path="/" element={<AuthGuard><InvitesGate><MainLayout /></InvitesGate></AuthGuard>}>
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
