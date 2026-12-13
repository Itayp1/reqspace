/**
 * Express-style views for script middleware: use((req, res, next) => { ... }).
 * req is built from pm.request; in a pre-request script its changes (method, url, query, headers, body)
 * are written back to pm.request after the chain, so they reach the request that is sent.
 * res is built from pm.response in a post-response script; in a pre-request script it carries only locals.
 */
import type { Req } from './pmApi';

const decode = (s: string) => { try { return decodeURIComponent(s.replace(/\+/g, ' ')); } catch { return s; } };
// {{variables}} stay as written so they still resolve on Send.
const encode = (v: any) => String(v ?? '').split(/(\{\{[^}]*\}\})/).map((s, i) => (i % 2 ? s : encodeURIComponent(s))).join('');
const same = (a: any, b: any) => JSON.stringify(a) === JSON.stringify(b);
const clone = (v: any) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const parseBody = (text: any) => {
  if (typeof text !== 'string') return text;
  try { return JSON.parse(text); } catch { return text; }
};

function queryObject(pm: Req) {
  const out: Record<string, any> = {};
  for (const p of pm.url.query.all() as any[]) {
    if (p.disabled || p.key == null) continue;
    const k = decode(String(p.key)), v = p.value == null ? '' : decode(String(p.value));
    out[k] = k in out ? [].concat(out[k], v as any) : v;
  }
  return out;
}

function headerObject(list: any) {
  const out: Record<string, string> = {};
  for (const h of list.all() as any[]) {
    if (h.disabled) continue;
    const k = String(h.key).toLowerCase();
    out[k] = k in out ? `${out[k]}, ${h.value}` : String(h.value);
  }
  return out;
}

function requestBody(pm: Req) {
  const b: any = pm.body;
  if (!b) return undefined;
  if (b.mode === 'urlencoded') return b.urlencoded.toObject(true, true);
  if (b.mode === 'formdata') return b.formdata.toObject(true, true);
  if (b.mode === 'graphql') return b.graphql;
  return parseBody(b.raw);
}

export function expressRequest(pm: Req) {
  const url = pm.url;
  const path = '/' + (url.path || []).join('/');
  const snapshot = { method: pm.method, url: url.toString(), query: queryObject(pm), headers: headerObject(pm.headers), body: requestBody(pm) };
  const req: any = {
    method: snapshot.method,
    url: snapshot.url,
    originalUrl: snapshot.url,
    path,
    protocol: (url.protocol || 'http').replace(/:$/, ''),
    hostname: (url.host || []).join('.'),
    query: clone(snapshot.query),
    headers: clone(snapshot.headers),
    body: clone(snapshot.body),
    params: Object.fromEntries(((url as any).variables?.all?.() || []).map((v: any) => [v.key, v.value])),
  };
  Object.defineProperties(req, {
    get: { value: (name: string) => req.headers[String(name).toLowerCase()], enumerable: false },
    header: { value: (name: string) => req.headers[String(name).toLowerCase()], enumerable: false },
    set: { value: (name: string, value: any) => { req.headers[String(name).toLowerCase()] = String(value); return req; }, enumerable: false },
  });

  /** Writes what the middleware changed back to pm.request (pre-request only). */
  const apply = () => {
    if (req.method !== snapshot.method) pm.method = String(req.method).toUpperCase();
    if (req.url !== snapshot.url) pm.url = req.url;
    if (!same(req.query, snapshot.query)) {
      const items: any[] = [];
      for (const [k, v] of Object.entries(req.query || {})) {
        for (const one of ([] as any[]).concat(v)) items.push({ key: encode(k), value: encode(one) });
      }
      pm.url.query.repopulate(items);
    }
    if (!same(req.headers, snapshot.headers)) {
      const now = req.headers || {};
      const kept = new Set(Object.keys(now).map((k) => k.toLowerCase()));
      for (const k of Object.keys(snapshot.headers)) if (!kept.has(k)) pm.removeHeader(k, { ignoreCase: true });
      for (const [k, v] of Object.entries(now)) {
        if (snapshot.headers[k.toLowerCase()] !== v) {
          const existing = (pm.headers.all() as any[]).find((h) => String(h.key).toLowerCase() === k.toLowerCase());
          pm.headers.upsert({ key: existing ? existing.key : k, value: String(v) });
        }
      }
    }
    if (!same(req.body, snapshot.body)) {
      pm.body.update({ mode: 'raw', raw: typeof req.body === 'string' ? req.body : JSON.stringify(req.body) });
    }
  };
  return { req, apply };
}

export function expressResponse(pm: any, locals: Record<string, any>) {
  const headers = headerObject(pm.headers);
  const res: any = {
    statusCode: pm.code,
    statusMessage: pm.status,
    responseTime: pm.responseTime,
    headers,
    body: parseBody(pm.text()),
    text: pm.text(),
    locals,
  };
  Object.defineProperties(res, {
    get: { value: (name: string) => headers[String(name).toLowerCase()], enumerable: false },
    getHeader: { value: (name: string) => headers[String(name).toLowerCase()], enumerable: false },
    getHeaders: { value: () => ({ ...headers }), enumerable: false },
    json: { value: () => pm.json(), enumerable: false },
  });
  return res;
}
