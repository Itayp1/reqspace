/** Hosts that scripts of a workspace may call (spec: docs/plans/script-allowed-hosts-spec.md). Same rules as server/src/utils/scriptHosts.ts. */

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/** Loopback, RFC1918, link-local (incl. the cloud metadata address), .local and IPv6 local ranges. */
export function isPrivateHost(host: string): boolean {
  const h = host.replace(/^\*\./, '').replace(/:\d+$/, '').replace(/^\[|\]$/g, '').toLowerCase();
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true;
  const m = IPV4.exec(h);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    return a === 10 || a === 127 || a === 0 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
  }
  return h === '::1' || h === '::' || /^f[cd][0-9a-f]{2}:/.test(h) || /^fe[89ab][0-9a-f]:/.test(h);
}

/**
 * One entry as stored: lower-case `host` or `host:port` (the port only when it is not the default of the scheme),
 * or `*.domain` (one leading label, never `*` alone). Accepts a pasted URL.
 */
export function normalizeScriptHost(input: unknown): { host: string } | { error: string } {
  const text = String(input ?? '').trim();
  if (!text) return { error: 'Enter a host, e.g. api.example.com or localhost:9000' };
  if (/\s/.test(text)) return { error: 'The host must not contain spaces' };
  if (text === '*') return { error: 'A single * is not allowed. Use *.example.com' };
  let wildcard = false;
  let rest = text;
  const scheme = /^[a-z][a-z0-9+.-]*:\/\//i.exec(rest);
  const schemeText = scheme ? scheme[0] : 'http://';
  if (scheme) rest = rest.slice(scheme[0].length);
  if (rest.startsWith('*.')) { wildcard = true; rest = rest.slice(2); }
  if (rest.includes('*')) return { error: 'A * is only allowed as the first label, e.g. *.example.com' };
  let url: URL;
  try { url = new URL(schemeText + rest); } catch { return { error: 'Not a valid host' }; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { error: 'Only http and https hosts are supported' };
  if (!url.hostname) return { error: 'Not a valid host' };
  const host = url.hostname.replace(/^\[|\]$/g, '').includes(':') ? `[${url.hostname.replace(/^\[|\]$/g, '')}]` : url.hostname;
  const out = (wildcard ? '*.' : '') + host + (url.port ? `:${url.port}` : '');
  return out.length > 255 ? { error: 'The host is too long' } : { host: out };
}

/** `host` or `host:port` of a URL, in the form entries are stored in (the port only when it is not the scheme's default). */
export function hostOfUrl(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.host.toLowerCase();
  } catch { return null; }
}

const split = (h: string) => {
  const m = /^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/.exec(h);
  return m ? { name: m[1], port: m[2] ?? '' } : { name: h, port: '' };
};

/** True when `host` (from hostOfUrl) is an entry of the list, or under a `*.domain` entry (any depth, same port). */
export function hostAllowed(list: string[], host: string): boolean {
  const want = split(host.toLowerCase());
  return list.some((entry) => {
    const e = split(entry.toLowerCase());
    if (e.port !== want.port) return false;
    if (e.name.startsWith('*.')) return want.name.endsWith(e.name.slice(1)) && want.name.length > e.name.length - 1;
    return e.name === want.name;
  });
}
