import { AxiosError, type AxiosAdapter, type InternalAxiosRequestConfig } from 'axios';
import { createLocalBackend } from './handlers';
import { dexieStore } from './db';

/**
 * Calls that still go to the network in guest mode: the health probe, error reporting, and the sign-in / register
 * pages' own endpoints (so a guest can sign in or create an account). Every other /api call is answered here.
 */
const NETWORK = /^\/(health|errors|bootstrap\/status)$|^\/auth\/(config|me|login|logout|setup|state|register(\/[^/]+)?|google|github|microsoft|custom)$/;
// The public pages a signed-out visitor can open: a share link (page, unlock code, snapshot), an invite link lookup.
// "mine" and "collection/..." under /share are the owner's calls, so they stay local (501).
const PUBLIC_GET = /^\/share\/(?!mine$|collection\/)[^/]+(\/snapshots\/[^/]+)?$|^\/invite-links\/[^/]+$/;
const PUBLIC_POST = /^\/share\/(?!mine\/|collection\/)[^/]+\/unlock$/;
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
  const reply = await backend.handle({
    method: config.method ?? 'get',
    path,
    query,
    body,
    session: config.headers?.get?.('X-Client-Session') as string | undefined,
  });
  const response = { data: reply.data, status: reply.status, statusText: '', headers: {}, config, request: {} };
  const valid = (config.validateStatus ?? ((s: number) => s >= 200 && s < 300))(reply.status);
  if (valid) return response;
  throw new AxiosError(`Request failed with status code ${reply.status}`, reply.status >= 500 ? AxiosError.ERR_BAD_RESPONSE : AxiosError.ERR_BAD_REQUEST, config, {}, response);
};
