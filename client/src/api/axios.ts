import axios from 'axios';
import { useToastStore } from '../store/toastStore';
import { pathOnly, reportClientError } from '../utils/errorReporter';
import { getClientSession } from '../utils/clientSession';
import { isGuestUser } from '../utils/guestMode';
import { guestAdapter, goesToNetwork } from '../localBackend/adapter';
import { varsForServer } from '../utils/scriptVarWrites';

const api = axios.create({
  baseURL: '/api',
  withCredentials: true,
});

// Once the user has asked to sign out, nothing may hit the API any more: the session cookie is about to be
// cleared and a late call (workspace tree, environments...) would answer 401 for no reason. The page is
// navigating away, so such a call simply never settles.
let signingOut = false;
getClientSession(); // created on load, so every window of this profile uses the same id from the start
export function beginSignOut() {
  window.dispatchEvent(new Event('reqspace:signing-out')); // while the session cookie is still there
  signingOut = true;
}

api.interceptors.request.use((config) => {
  if (signingOut && !String(config.url).startsWith('/auth/')) config.adapter = () => new Promise(() => {});
  // CONFLICT-SESSION: writes carry this browser profile's / app's session, stored with the version they create.
  if (/^(post|put|patch|delete)$/i.test(config.method ?? '')) config.headers.set('X-Client-Session', getClientSession());
  // What scripts changed in an environment stays in the app: every save sends the stored values back (see scriptVarWrites).
  if (/^put$/i.test(config.method ?? '') && /^\/(environments\/[^/]+|workspaces\/[^/]+\/global-environment)$/.test(String(config.url)) && Array.isArray(config.data?.variables)) {
    config.data = { ...config.data, variables: varsForServer(config.data.variables) };
  }
  // Guest mode: the app's own data lives in this browser, so /api calls are answered locally (localBackend).
  if (isGuestUser() && !goesToNetwork(config.url, config.method)) config.adapter = guestAdapter;
  return config;
});

// R4-LIMITED-TOAST: the server's "Requires viewer role (your role: limited)" is for logs, not people.
const ROLE_NAMES: Record<string, string> = { limited: 'a limited member', viewer: 'a viewer', editor: 'an editor', owner: 'an owner' };
function plainRefusal(message: unknown): string | undefined {
  const m = /^Requires (\w+) role \(your role: (\w+)\)$/.exec(String(message ?? ''));
  if (!m) return message ? String(message) : undefined;
  return m[2] === 'limited'
    ? 'As a limited member you only see the collections shared with you.'
    : `You are ${ROLE_NAMES[m[2]] ?? m[2]} here, so you can't do this.`;
}

api.interceptors.response.use(
  (response) => response,
  (error) => {
    const status = error.response?.status;
    // A guest asked for something that needs an account: the UI shows its own lock, nothing is wrong.
    if (error.response?.data?.code === 'GUEST_UNAVAILABLE') return Promise.reject(error);
    const url = pathOnly(error.config ? api.getUri(error.config) : '');
    // While a password change is forced, every data call is refused on purpose and the change-password dialog
    // already explains why; a toast (and a fault record) per call is just noise.
    if (status === 403 && error.response?.data?.code === 'PASSWORD_CHANGE_REQUIRED') return Promise.reject(error);
    // A stale or reused OAuth callback: the callback page explains it inline; nothing went wrong in the app.
    if (status === 403 && error.response?.data?.code === 'OAUTH_STATE_INVALID') return Promise.reject(error);
    // A wrong or missing account password before a guarded action: the form that asked says so itself. (A blob
    // download hides the code, so the whole system backup route speaks for itself.)
    if (status === 403 && (error.response?.data?.code === 'REAUTH_REQUIRED' || /^\/api\/admin\/system\//.test(url))) return Promise.reject(error);
    // 401 from the session probe / login attempt is normal for a signed-out visitor; every other
    // 401/403 means the session or a permission is wrong and is worth a record.
    if ((status === 401 || status === 403) && !/^\/api\/(auth\/(me|login|logout)|errors|invite-links\/[^/]+\/signup)$/.test(url)) {
      reportClientError({ kind: 'api', message: error.message || `Request failed with status code ${status}`, method: error.config?.method?.toUpperCase(), status, route: url });
    }
    if (error.response?.status === 401) {
      // Handle unauthorized
      window.dispatchEvent(new CustomEvent('unauthorized'));
    } else if (error.response?.status === 403) {
      // Handle forbidden (the sign-in/setup/register forms show their own inline error; a toast would repeat it)
      if (/^\/api\/(auth\/(setup|login|register|google|github|microsoft|custom)|invite-links\/[^/]+\/signup)$/.test(url)) return Promise.reject(error);
      const message = plainRefusal(error.response.data?.message) || 'You do not have permission to perform this action.';
      useToastStore.getState().addToast('error', message);
    } else if (
      !axios.isCancel(error)
      // The browser aborts in-flight calls when the page navigates or reloads;
      // that is not a fault worth recording.
      && error.code !== 'ECONNABORTED'
      && error.code !== 'ERR_CANCELED'
      && (!error.response || error.response.status >= 500)
    ) {
      reportClientError({
        kind: 'api',
        message: error.message || 'Request failed',
        method: error.config?.method?.toUpperCase(),
        status: error.response?.status,
        route: pathOnly(error.config ? api.getUri(error.config) : ''),
      });
    }
    return Promise.reject(error);
  }
);

export default api;
