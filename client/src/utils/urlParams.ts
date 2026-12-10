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
    .map(p => `${encodeURIComponent(p.key)}=${encodeURIComponent(p.value)}`)
    .join('&');
  return `${baseUrl.split('?')[0]}?${queryString}${hash}`;
}
