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
