/**
 * axios and fetch for scripts, on the same path as pm.sendRequest: the host performs every request
 * (credentials omitted, 10 per script, timeout, Cancel). Neither touches the worker's own network,
 * which lockdown.ts has already taken away.
 */
import axios, { AxiosError, AxiosHeaders, type AxiosInstance, type InternalAxiosRequestConfig } from 'axios';

/** A request to the host: { url, method, header, body }; resolves with the transport response. */
export type HostSend = (request: { url: string; method: string; header: Record<string, string>; body?: string }) => Promise<any>;

const NULL_BODY = new Set([101, 103, 204, 205, 304]);

/** Only absolute http(s) URLs, and never reqSpace itself. */
function checkUrl(url: string) {
  if (!/^https?:\/\//i.test(url)) throw new TypeError(`Scripts can only send to an absolute http(s) URL: ${url}`);
  const own = (globalThis as any).location?.origin;
  let origin = '';
  try { origin = new URL(url).origin; } catch { /* checked by the transport */ }
  if (own && own !== 'null' && origin === own) throw new TypeError('Scripts cannot send requests to reqSpace itself');
}

function bodyText(data: any): string | undefined {
  if (data === undefined || data === null) return undefined;
  if (typeof data === 'string') return data;
  if (data instanceof URLSearchParams) return data.toString();
  if (typeof data === 'object' && !(data instanceof ArrayBuffer) && !ArrayBuffer.isView(data)) return JSON.stringify(data);
  return String(data);
}

function headerRecord(given: any): Record<string, string> {
  const out: Record<string, string> = {};
  if (!given) return out;
  const entries = typeof given.forEach === 'function' && !Array.isArray(given) && !(given instanceof AxiosHeaders)
    ? (() => { const e: [string, string][] = []; given.forEach((v: string, k: string) => e.push([k, v])); return e; })()
    : Object.entries(given instanceof AxiosHeaders ? given.toJSON() : given);
  for (const [k, v] of entries) if (v !== undefined && v !== null && v !== false) out[k] = Array.isArray(v) ? v.join(', ') : String(v);
  return out;
}

const decoded = (r: any): string | Uint8Array => {
  const body = r.body ?? '';
  if (!r.isBase64) return typeof body === 'string' ? body : JSON.stringify(body);
  const bin = atob(body);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
};

export function netApi(send: HostSend) {
  const adapter = async (config: InternalAxiosRequestConfig) => {
    const url = axios.getUri(config);
    checkUrl(url);
    let r: any;
    try {
      r = await send({ url, method: String(config.method || 'get').toUpperCase(), header: headerRecord(config.headers), body: bodyText(config.data) });
    } catch (err: any) {
      throw new AxiosError(err?.message || String(err), AxiosError.ERR_NETWORK, config);
    }
    const response = { data: decoded(r), status: r.status, statusText: r.statusText || '', headers: AxiosHeaders.from(headerRecord(r.headers)), config, request: {} };
    const ok = config.validateStatus ? config.validateStatus(r.status) : true;
    if (ok) return response;
    throw new AxiosError(`Request failed with status code ${r.status}`, r.status >= 500 ? AxiosError.ERR_BAD_RESPONSE : AxiosError.ERR_BAD_REQUEST, config, {}, response as any);
  };

  // What a script gets: axios(...), axios.get/post/..., axios.create(); every request is forced through the host adapter.
  const lock = (inst: AxiosInstance): any => {
    inst.defaults.adapter = adapter;
    const request = inst.request.bind(inst);
    const locked: any = (a: any, b?: any) => locked.request(a, b);
    locked.request = (a: any, b?: any) => {
      const c = typeof a === 'string' ? { ...(b || {}), url: a } : { ...(a || {}) };
      return request({ ...c, adapter, withCredentials: false });
    };
    for (const m of ['get', 'delete', 'head', 'options']) locked[m] = (url: string, cfg?: any) => locked.request({ ...(cfg || {}), method: m, url });
    for (const m of ['post', 'put', 'patch']) locked[m] = (url: string, data?: any, cfg?: any) => locked.request({ ...(cfg || {}), method: m, url, data });
    locked.defaults = inst.defaults;
    locked.interceptors = inst.interceptors;
    locked.getUri = (cfg?: any) => inst.getUri(cfg);
    locked.create = (cfg?: any) => lock((inst as any).create ? (inst as any).create(cfg) : axios.create(cfg));
    Object.assign(locked, { isAxiosError: axios.isAxiosError, isCancel: axios.isCancel, AxiosError, AxiosHeaders, all: (p: any[]) => Promise.all(p) });
    return locked;
  };
  const instance = lock(axios.create());

  const scriptFetch = async (input: any, init: any = {}) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : String(input?.url ?? input);
    checkUrl(url);
    const r = await send({
      url,
      method: String(init.method || input?.method || 'GET').toUpperCase(),
      header: headerRecord(init.headers ?? input?.headers),
      body: init.body === undefined || init.body === null ? undefined : init.body instanceof URLSearchParams ? init.body.toString() : String(init.body),
    });
    const body = NULL_BODY.has(r.status) ? null : decoded(r);
    return new Response(body as any, { status: r.status, statusText: r.statusText || '', headers: headerRecord(r.headers) });
  };

  return { axios: instance, fetch: scriptFetch };
}
