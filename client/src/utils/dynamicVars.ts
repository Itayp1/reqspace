// Pure (no stores) so the sandbox worker can import it for pm.*.replaceIn.

export const MAX_VARIABLE_DEPTH = 10;

/**
 * Replaces each `{{name}}` with `lookup(name)`, then the `{{vars}}` inside that value, and so on (nested variables),
 * so a nested name resolves with the same precedence as a top-level one. `{{$x}}` names get fresh dynamic values.
 * A cycle (a → b → a) or a chain deeper than MAX_VARIABLE_DEPTH leaves the token as written and calls `onWarn`.
 * `keep(name)` leaves a name as written (secrets that must stay `{{name}}`); unknown names stay as written too.
 */
export function expandVariables(
  text: string,
  lookup: (name: string) => string | undefined,
  opts: { keep?: (name: string) => boolean; onWarn?: (message: string) => void } = {},
): string {
  const walk = (s: string, chain: string[]): string => s.replace(/\{\{([^{}]+)\}\}/g, (m, raw: string) => {
    const name = raw.trim();
    if (name.startsWith('$')) return resolveDynamicVars(m);
    if (opts.keep?.(name)) return m;
    const value = lookup(name);
    if (value === undefined) return m;
    if (chain.includes(name)) {
      opts.onWarn?.(`Variable cycle: ${[...chain, name].join(' → ')}, left unresolved`);
      return m;
    }
    if (chain.length >= MAX_VARIABLE_DEPTH) {
      opts.onWarn?.(`Variables nested more than ${MAX_VARIABLE_DEPTH} levels deep: ${chain[0]} → … → ${name}, left unresolved`);
      return m;
    }
    return walk(String(value), [...chain, name]);
  });
  return walk(text || '', []);
}

export function resolveDynamicVars(text: string): string {
  if (!text) return '';
  return text.replace(/\{\{(\$[^}]+)\}\}/g, (_, varName) => {
    switch (varName) {
      case '$guid':
      case '$randomUUID':
        return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
          const r = (Math.random() * 16) | 0;
          return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
        });
      case '$timestamp':
        return String(Math.floor(Date.now() / 1000));
      case '$isoTimestamp':
        return new Date().toISOString();
      case '$randomInt':
        return String(Math.floor(Math.random() * 1000));
      case '$randomBoolean':
        return String(Math.random() > 0.5);
      case '$randomFirstName': {
        const names = ['Alice', 'Bob', 'Carol', 'David', 'Eve', 'Frank', 'Grace', 'Henry'];
        return names[Math.floor(Math.random() * names.length)];
      }
      case '$randomLastName': {
        const names = ['Smith', 'Johnson', 'Williams', 'Brown', 'Jones', 'Garcia', 'Miller'];
        return names[Math.floor(Math.random() * names.length)];
      }
      case '$randomEmail': {
        const user = Math.random().toString(36).substring(2, 8);
        return `${user}@example.com`;
      }
      case '$randomColor':
        return '#' + Math.floor(Math.random() * 16777215).toString(16).padStart(6, '0');
      case '$randomWord': {
        const words = ['lorem', 'ipsum', 'dolor', 'sit', 'amet', 'test', 'sample'];
        return words[Math.floor(Math.random() * words.length)];
      }
      default:
        return `{{${varName}}}`;
    }
  });
}

/** Stored variable scopes, strongest first: Postman's order, with the user's own profile values above the environment.
 *  Above all of them: iteration data, then script locals (pm.variables.set). */
export const SCOPE_ORDER = ['profile', 'environment', 'collection', 'global'] as const;
export type VarScope = typeof SCOPE_ORDER[number];
