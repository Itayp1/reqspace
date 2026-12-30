/**
 * "Wait for a Kafka message" points at a saved connection (a KAFKA request) by id. A copy points it at the copied
 * connection; an exported file names it by name and path (never its sign-in). Pure: the app's local mode uses it too.
 */
export interface ConnectionPlace { name: string; path: string[] }

/** `path`: the collection's name, then its folders. */
export function placeOf(name: string, folderId: string | null | undefined, folders: any[], collectionName: string): ConnectionPlace {
  const byId = new Map(folders.map((f) => [String(f._id), f]));
  const names: string[] = [];
  for (let f = folderId ? byId.get(String(folderId)) : undefined; f && names.length < 50; f = f.parentFolderId ? byId.get(String(f.parentFolderId)) : undefined) names.unshift(f.name);
  return { name, path: [collectionName, ...names] };
}

export const samePlace = (a: ConnectionPlace, b: ConnectionPlace) => a.name === b.name && a.path.join('\n') === b.path.join('\n');

/** The settings of a copy: its wait points at the copy of the connection when that was copied too (`copied`: old id -> new). */
export function remapWait<T extends Record<string, any> | null | undefined>(settings: T, copied: Map<string, string>): T {
  const next = copied.get(settings?.waitForMessage?.connectionId);
  return next ? ({ ...settings, waitForMessage: { ...settings!.waitForMessage, connectionId: next } } as T) : settings;
}

/** A wait as a collection file carries it, cleaned: the file is someone else's text. */
export function waitFromFile(raw: any): { wait: Record<string, any>; connection?: ConnectionPlace } | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const text = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');
  const connection = typeof raw.connection?.name === 'string' && Array.isArray(raw.connection.path)
    ? { name: text(raw.connection.name, 255), path: raw.connection.path.slice(0, 50).map((p: unknown) => text(p, 255)) }
    : undefined;
  return {
    wait: {
      on: !!raw.on,
      connectionId: '',
      topic: text(raw.topic, 500),
      any: !!raw.any,
      conditions: (Array.isArray(raw.conditions) ? raw.conditions : []).slice(0, 5).map((c: any) => ({
        in: c?.in === 'key' || c?.in === 'header' ? c.in : 'json',
        name: text(c?.name, 500),
        from: c?.from === 'text' ? 'text' : 'response',
        value: text(c?.value, 2000),
      })),
      seconds: text(raw.seconds, 10) || '10',
    },
    connection,
  };
}
