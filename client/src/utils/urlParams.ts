import type { KeyValueItem } from '../store/requestStore';

/** Query string of a URL as Params rows (the hash is ignored). */
export function parseUrlParams(url: string): KeyValueItem[] {
  try {
    const withoutHash = url.split('#')[0];
    const questionIdx = withoutHash.indexOf('?');
    if (questionIdx === -1) return [];
    const queryString = withoutHash.slice(questionIdx + 1);
    if (!queryString) return [];
    return queryString.split('&').map((pair) => {
      const [key, ...rest] = pair.split('=');
      return {
        key: decodeURIComponent(key || ''),
        value: decodeURIComponent(rest.join('=') || ''),
        enabled: true,
        description: '',
      };
    }).filter(p => p.key);
  } catch {
    return [];
  }
}

/**
 * The Params rows after the URL was typed (EXPLORE-R2-PARAMS): the URL's query, each row keeping the description it had,
 * then the unchecked rows (they are not in the URL). An enabled row the URL no longer has is gone.
 */
export function paramsForUrl(url: string, prev: KeyValueItem[]): KeyValueItem[] {
  const parsed = parseUrlParams(url);
  const used = new Set<KeyValueItem>();
  const rows = parsed.map((p) => {
    const old = prev.find((o) => o.enabled && o.key === p.key && !used.has(o));
    if (old) used.add(old);
    return old?.description ? { ...p, description: old.description } : p;
  });
  return [...rows, ...prev.filter((o) => !o.enabled)];
}

/** encodeURIComponent that leaves {{variables}} as they are, so they are still substituted on send. */
const encodeKeepingVars = (s: string) => s.split(/(\{\{[^{}]*\}\})/).map((part, i) => (i % 2 ? part : encodeURIComponent(part))).join('');

/** The URL with its query string replaced by the enabled Params rows. */
export function buildUrlWithParams(baseUrl: string, params: KeyValueItem[]): string {
  const hashIdx = baseUrl.indexOf('#');
  const hash = hashIdx === -1 ? '' : baseUrl.slice(hashIdx);
  baseUrl = hashIdx === -1 ? baseUrl : baseUrl.slice(0, hashIdx);
  const enabledParams = params.filter(p => p.enabled && p.key.trim());
  if (enabledParams.length === 0) {
    return baseUrl.split('?')[0] + hash;
  }
  const queryString = enabledParams
    .map(p => `${encodeKeepingVars(p.key)}=${encodeKeepingVars(p.value)}`)
    .join('&');
  return `${baseUrl.split('?')[0]}?${queryString}${hash}`;
}
