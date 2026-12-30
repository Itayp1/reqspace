import { AxiosError, type AxiosAdapter, type InternalAxiosRequestConfig } from 'axios';
import { createLocalBackend, LOCAL_WORKSPACE_ID } from './handlers';
import { dexieStore } from './db';
import { afterGuestWrite, isVersionProblem, markOutdated, reportSaveFailure } from './storage';

/**
 * Calls that still go to the network in guest mode: the health probe, error reporting, and the sign-in / register
 * pages' own endpoints (so a guest can sign in or create an account). Every other /api call is answered here.
 */
const NETWORK = /^\/(health|errors|bootstrap\/status)$|^\/auth\/(config|me|login|logout|setup|state|register(\/[^/]+)?|google|github|microsoft|custom)$/;
// The public pages a signed-out visitor can open: a share link (page, unlock code, snapshot), an invite link (look up, sign up).
// "mine" and "collection/..." under /share are the owner's calls, so they stay local (501).
const PUBLIC_GET = /^\/share\/(?!mine$|collection\/)[^/]+(\/snapshots\/[^/]+)?$|^\/invite-links\/[^/]+(\/signup)?$/;
const PUBLIC_POST = /^\/share\/(?!mine\/|collection\/)[^/]+\/unlock$|^\/invite-links\/[^/]+\/signup$/;
export const goesToNetwork = (url: string | undefined, method = 'get'): boolean => {
  const path = (url ?? '').split('?')[0];
  const m = method.toLowerCase();
  return NETWORK.test(path) || (m === 'get' && PUBLIC_GET.test(path)) || (m === 'post' && PUBLIC_POST.test(path));
};

const backend = createLocalBackend(dexieStore);

/** axios adapter that answers /api calls from the browser's own storage instead of the server. */
export const guestAdapter: AxiosAdapter = async (config: InternalAxiosRequestConfig) => {
  const [path, qs] = (config.url ?? '').split('?');
  const query = { ...Object.fromEntries(new URLSearchParams(qs ?? '')), ...(config.params ?? {}) };
  const body = typeof config.data === 'string' && config.data ? JSON.parse(config.data) : config.data;
  const method = config.method ?? 'get';
  const write = method.toLowerCase() !== 'get';
  let reply;
  try {
    reply = await backend.handle({ method, path, query, body, session: config.headers?.get?.('X-Client-Session') as string | undefined });
  } catch (err) {
    // A write the browser refused is never silent: the change stays unsaved and the guest is told.
    if (isVersionProblem(err)) markOutdated();
    else if (write) reportSaveFailure(/\/history$/.test(path) ? 'history entry' : body?.name || 'your change');
    throw err;
  }
  if (write && reply.status < 300) {
    afterGuestWrite();
    // Guests get no socket events: a copy, a move or a delete changes saved responses behind the snapshot store's back.
    if (/^\/(requests|folders|collections)\/[^/]+(\/requests)?$/.test(path)) void import('../store/snapshotStore').then((m) => m.useSnapshotStore.getState().load(LOCAL_WORKSPACE_ID));
  }
  const response = { data: reply.data, status: reply.status, statusText: '', headers: {}, config, request: {} };
  const valid = (config.validateStatus ?? ((s: number) => s >= 200 && s < 300))(reply.status);
  if (valid) return response;
  throw new AxiosError(`Request failed with status code ${reply.status}`, reply.status >= 500 ? AxiosError.ERR_BAD_RESPONSE : AxiosError.ERR_BAD_REQUEST, config, {}, response);
};
