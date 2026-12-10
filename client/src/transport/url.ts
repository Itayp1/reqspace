// What every transport does to a URL before sending it. Pure: also used by the command-line runner.
import type { TransportRequest } from './types';

/**
 * An empty URL used to reach fetch('') — the app's own page — and "succeed"
 * with a 200, and a URL typed without a scheme ("api.example.com/users") was
 * resolved against the app's origin and came back as the app's index.html.
 * Reject the first; default the second to http://, as Postman does.
 */
export function normalizeRequestUrl(raw: string): string {
  const url = (raw || '').trim();
  if (!url) throw Object.assign(new Error('Enter a request URL'), { code: 'EMPTY_URL' });
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(url)?.[1]
    ?? /^(javascript|data|file|ftp|vbscript|blob|mailto):/i.exec(url)?.[1];
  if (scheme) {
    if (!/^https?$/i.test(scheme)) {
      throw Object.assign(new Error(`Unsupported protocol "${scheme.toLowerCase()}:" - only http:// and https:// URLs can be sent`), { code: 'UNSUPPORTED_PROTOCOL' });
    }
    return url;
  }
  if (url.startsWith('//')) return `http:${url}`;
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
