// What every transport does to a URL before sending it. Pure: also used by the command-line runner.
import type { TransportRequest } from './types';

/**
 * An empty URL used to reach fetch('') — the app's own page — and "succeed"
 * with a 200, and a URL typed without a scheme ("api.example.com/users") was
 * resolved against the app's origin and came back as the app's index.html.
 * Reject the first; default the second to http://, as Postman does.
 */
export function normalizeRequestUrl(raw: string): string {
  const out = normalizeUrlText(raw);
  // EXPLORE-R3-BADHOST: an address the URL parser refuses (a space in the host...) is the user's to fix, not a network error.
  try { new URL(out); } catch { throw Object.assign(new Error(`“${out}” is not a valid address`), { code: 'INVALID_URL' }); }
  return out;
}

function normalizeUrlText(raw: string): string {
  const url = (raw || '').trim();
  if (!url) throw Object.assign(new Error('Enter a request URL'), { code: 'EMPTY_URL' });
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(url)?.[1]
    ?? /^(javascript|data|file|ftp|vbscript|blob|mailto):/i.exec(url)?.[1];
  if (scheme) {
    if (!/^https?$/i.test(scheme)) {
      throw Object.assign(new Error(`Unsupported protocol “${scheme.toLowerCase()}:” - only http:// and https:// URLs can be sent`), { code: 'UNSUPPORTED_PROTOCOL' });
    }
    return url;
  }
  if (url.startsWith('//')) return `http:${url}`;
  // "htp:/foo" is a mistyped scheme, not a host called "htp" (a port has digits, user:pass@ has no "/").
  if (/^[a-z][a-z0-9+.-]*:\//i.test(url)) throw Object.assign(new Error(`“${url}” is not a valid address`), { code: 'INVALID_URL' });
  return `http://${url}`;
}

/** The request with a sendable URL and any user:pass@ moved into a header. Throws for an unusable URL. */
export function prepareUrl(req: Pick<TransportRequest, 'url' | 'headers'>): { url: string; headers: TransportRequest['headers'] } {
  let url = normalizeRequestUrl(req.url);
  // fetch() refuses URLs that embed credentials, so lift user:pass@ out of the
  // URL and send it as a Basic Authorization header (unless one is already set).
  let headers = req.headers;
  try {
    const parsed = new URL(url);
    if (parsed.username || parsed.password) {
      const user = decodeURIComponent(parsed.username);
      const pass = decodeURIComponent(parsed.password);
      parsed.username = '';
      parsed.password = '';
      url = parsed.toString();
      const hasAuth = Object.keys(headers || {}).some((k) => k.toLowerCase() === 'authorization');
      if (!hasAuth) {
        const bytes = new TextEncoder().encode(`${user}:${pass}`);
        let bin = '';
        bytes.forEach((b) => { bin += String.fromCharCode(b); });
        headers = { ...(headers || {}), Authorization: `Basic ${btoa(bin)}` };
      }
    }
  } catch { /* unparseable URL: let the transport report it */ }
  return { url, headers };
}

/** Every kind of address the app connects to. HTTP = the request editor (REST, SOAP, GraphQL); the rest are connections. */
export type AddressKind = 'HTTP' | 'WS' | 'SOCKETIO' | 'SSE' | 'KAFKA';

/** What each kind accepts. `assumed`: the scheme the app adds when none is typed (only HTTP does). */
const ADDRESS_RULES: Record<Exclude<AddressKind, 'KAFKA'>, { schemes: string[]; assumed?: string }> = {
  HTTP: { schemes: ['http', 'https'], assumed: 'http' },
  WS: { schemes: ['ws', 'wss', 'http', 'https'] },
  SOCKETIO: { schemes: ['http', 'https', 'ws', 'wss'] },
  SSE: { schemes: ['http', 'https'] },
};

export interface UrlProblem {
  /** hint: it still goes out (HTTP adds http://). error: it will fail. */
  level: 'hint' | 'error';
  kind: 'no-scheme' | 'scheme' | 'invalid';
  /** Ready to show, e.g. "This is not a valid address: https://ggdgyd.com[]/users." */
  message: string;
  /** The part to underline (host, port, scheme or Kafka broker), when it can be found. */
  bad?: string;
}

const list = (xs: string[], last = 'or') => xs.map((x) => `${x}://`).join(', ').replace(/, ([^,]*)$/, ` ${last} $1`);

/** host[:port] of an authority: null when fine, else the part that is wrong. */
function badHostPort(hostPort: string, portRequired = false): string | null {
  const port = /:(\d*)$/.exec(hostPort)?.[1];
  const host = port !== undefined ? hostPort.slice(0, -port.length - 1) : hostPort;
  if (port !== undefined && (!/^\d+$/.test(port) || +port < 1 || +port > 65535)) return `:${port}`;
  if (portRequired && port === undefined) return hostPort;
  // Checked by hand too: Chromium's URL parser accepts a space in a host (encodes it), Node's does not.
  if (!host.startsWith('[') && !/^[\p{L}\p{N}._-]+$/u.test(host)) return host || hostPort;
  let name: string;
  try { name = new URL(`http://${hostPort}`).hostname; } catch { return host || hostPort; }
  if (!name || (!name.startsWith('[') && name.split('.').some((l, i, all) => !l && i !== all.length - 1))) return host || hostPort;
  return null;
}

/**
 * What is wrong with an address before it is sent or connected, by kind; null when fine or empty.
 * `resolved` has its variables already replaced (undefined {{variables}} are the caller's warning, checked first).
 */
export function checkUrl(resolved: string, kind: AddressKind = 'HTTP'): UrlProblem | null {
  const url = (resolved || '').trim();
  if (!url) return null;
  if (kind === 'KAFKA') {
    // Brokers as the desktop app reads them: host:port, separated by commas or spaces, kafka:// optional.
    for (const broker of url.split(/[\s,]+/).filter(Boolean)) {
      const hostPort = broker.replace(/^kafka:\/\//i, '');
      const bad = /^[a-z][a-z0-9+.-]*:\/\//i.test(hostPort) || hostPort.includes('/') ? broker : badHostPort(hostPort, true);
      if (bad) return { level: 'error', kind: 'invalid', bad, message: `This is not a valid broker: ${broker}. Use host:port, e.g. localhost:9092.` };
    }
    return null;
  }
  const rule = ADDRESS_RULES[kind];
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(url)?.[1]?.toLowerCase()
    ?? /^(javascript|data|file|ftp|vbscript|blob|mailto):/i.exec(url)?.[1]?.toLowerCase();
  let target = url;
  let hint: UrlProblem | null = null;
  if (!scheme) {
    if (!rule.assumed) return { level: 'error', kind: 'no-scheme', message: `Add ${list(rule.schemes.slice(0, 2))} at the start.` };
    target = url.startsWith('//') ? `${rule.assumed}:${url}` : `${rule.assumed}://${url}`;
    hint = { level: 'hint', kind: 'no-scheme', message: `No ${list(rule.schemes)} at the start. It will be sent as ${target}.` };
  } else if (!rule.schemes.includes(scheme)) {
    return { level: 'error', kind: 'scheme', bad: `${scheme}:`, message: `Only ${list(rule.schemes, 'and')} addresses can be ${kind === 'HTTP' ? 'sent' : 'connected to'}.` };
  }
  const authority = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)/i.exec(target)?.[1] ?? '';
  const bad = badHostPort(authority.slice(authority.lastIndexOf('@') + 1));
  let parses = true;
  try { new URL(target); } catch { parses = false; }
  if (bad !== null || !parses) return { level: 'error', kind: 'invalid', bad: bad || undefined, message: `This is not a valid address: ${url}.` };
  return hint;
}

/** Whether a live connection points at the app itself, where the browser would attach the signed-in session.
 * `bareHost`: a URL with no scheme starts with a host (Socket.IO), else it is relative to the page (fetch, WebSocket). */
export function isAppOrigin(url: string, appOrigin: string, bareHost = false): boolean {
  try {
    const app = new URL(appOrigin);
    return new URL(bareHost && !/^(\/|[a-z][\w+.-]*:\/\/)/i.test(url) ? `//${url}` : url, app).host === app.host;
  } catch {
    return false;
  }
}
