import type { KeyValueItem, RequestAuth, RequestBody } from '../store/requestStore';
import { savedHash } from '../store/fileStore';
import { cleanWait } from './kafkaWait';

/**
 * Builds the body the request create/update endpoints accept. Tabs carry
 * client-only state (tabId, isDirty, a file row's fileId, ids that
 * imports attached to header rows, ...) and the server schemas are strict, so
 * sending a tab as-is gets the save rejected.
 */

const RAW_LANGUAGES = new Set(['json', 'text', 'xml', 'html', 'javascript']);
const BODY_MODES = new Set(['none', 'raw', 'urlencoded', 'form-data', 'binary', 'graphql']);
const AUTH_TYPES = new Set(['none', 'basic', 'bearer', 'oauth2', 'apikey', 'ntlm', 'wsse', 'inherit']);

export interface CleanItem { key: string; value: string; enabled?: boolean; type?: string; description?: string; sha256?: string; size?: number; contentType?: string; var?: string }

/** The saved-file fields of a file row / binary body. */
function fileFields(i: any): { sha256?: string; size?: number; contentType?: string; var?: string } {
  // From a file variable: the reference is the name, nothing of the file is kept.
  if (typeof i.var === 'string' && i.var) return { var: i.var };
  const sha256 = savedHash(i);
  return {
    ...(sha256 ? { sha256 } : {}),
    ...(typeof i.size === 'number' ? { size: i.size } : {}),
    ...(typeof i.contentType === 'string' && i.contentType ? { contentType: i.contentType } : {}),
  };
}

/**
 * "Bulk edit" text back to rows. The text holds only enabled/key/value, so everything else (description,
 * type) comes from the previous row with the same key; a repeated key takes its rows in order. A renamed key
 * matches nothing: with as many lines as rows, it takes the row at its own place if no other line claimed it.
 */
export function parseBulkRows(text: string, previous: KeyValueItem[]): KeyValueItem[] {
  const shown = previous.filter((row) => row.key || row.value); // the rows the text was written from
  const byKey = new Map<string, KeyValueItem[]>();
  for (const row of shown) byKey.set(row.key, [...(byKey.get(row.key) ?? []), row]);
  const lines = text.split('\n').filter((line) => line.trim()).map((line) => {
    const commented = line.trimStart().startsWith('//');
    const content = commented ? line.replace(/^\s*\/\/\s*/, '') : line;
    const colon = content.indexOf(':');
    const key = (colon === -1 ? content : content.slice(0, colon)).trim();
    const value = colon === -1 ? '' : content.slice(colon + 1).trim();
    return { enabled: !commented, key, value };
  });
  const matched = lines.map((line) => byKey.get(line.key)?.shift());
  const claimed = new Set(matched);
  return lines.map((line, i) => {
    const renamed = lines.length === shown.length && !claimed.has(shown[i]) ? shown[i] : undefined;
    return { ...(matched[i] ?? renamed), ...line };
  });
}

export function cleanItems(items: unknown): CleanItem[] {
  if (!Array.isArray(items)) return [];
  return items
    .filter((i: any) => i && typeof i.key === 'string')
    .map((i: any) => {
      const out: CleanItem = { key: i.key, value: i.value == null ? '' : String(i.value) };
      if (typeof i.enabled === 'boolean') out.enabled = i.enabled;
      if (typeof i.type === 'string') out.type = i.type;
      if (typeof i.description === 'string' && i.description) out.description = i.description;
      if (i.type === 'file') Object.assign(out, fileFields(i), i.var ? { value: '' } : {});
      return out;
    });
}

export function cleanBody(body: Partial<RequestBody> | undefined | null): Record<string, unknown> {
  if (!body || !BODY_MODES.has(body.mode as string)) return { mode: 'none' };
  const out: Record<string, unknown> = { mode: body.mode };
  if (body.raw !== undefined && body.raw !== null) out.raw = typeof body.raw === 'string' ? body.raw : JSON.stringify(body.raw);
  if (body.rawLanguage && RAW_LANGUAGES.has(body.rawLanguage)) out.rawLanguage = body.rawLanguage;
  if (body.formData) out.formData = cleanItems(body.formData);
  if (body.urlencoded) out.urlencoded = cleanItems(body.urlencoded);
  // Kept while another body type is selected only until the request is saved in that type.
  if (body.mode === 'binary' && body.binary) out.binary = body.binary.var ? { var: body.binary.var } : { filename: body.binary.filename, ...fileFields(body.binary) };
  if (body.graphql) out.graphql = { query: String(body.graphql.query ?? ''), variables: String(body.graphql.variables ?? '') };
  return out;
}

function strOrUndef(v: unknown): string | undefined {
  return v == null ? undefined : String(v);
}

export function cleanAuth(auth: Partial<RequestAuth> | undefined | null): Record<string, unknown> {
  if (!auth || !AUTH_TYPES.has(auth.type as string)) return { type: 'none' };
  const out: Record<string, unknown> = { type: auth.type };
  if (auth.bearer) out.bearer = { token: String(auth.bearer.token ?? ''), ...(auth.bearer.prefix?.trim() ? { prefix: auth.bearer.prefix.trim() } : {}) };
  if (auth.basic) out.basic = { username: String(auth.basic.username ?? ''), password: String(auth.basic.password ?? '') };
  if (auth.apikey) out.apikey = { key: String(auth.apikey.key ?? ''), value: String(auth.apikey.value ?? ''), in: auth.apikey.in === 'query' ? 'query' : 'header' };
  if (auth.oauth2) out.oauth2 = { ...auth.oauth2 };
  if (auth.ntlm) {
    const n: Record<string, string> = {};
    for (const k of ['username', 'password', 'domain', 'workstation'] as const) {
      const v = strOrUndef((auth.ntlm as any)[k]);
      if (v !== undefined) n[k] = v;
    }
    out.ntlm = n;
  }
  if (auth.wsse) {
    const w = auth.wsse;
    out.wsse = {
      username: String(w.username ?? ''), password: String(w.password ?? ''),
      ...(w.passwordType ? { passwordType: w.passwordType === 'digest' ? 'digest' : 'text' } : {}),
      ...(w.nonce !== undefined ? { nonce: !!w.nonce } : {}),
      ...(w.timestamp !== undefined ? { timestamp: !!w.timestamp } : {}),
      ...(w.ttl !== undefined ? { ttl: String(w.ttl).slice(0, 20) } : {}),
    };
  }
  return out;
}

export interface RequestLike {
  name?: string;
  method?: string;
  url?: string;
  params?: unknown;
  headers?: unknown;
  auth?: Partial<RequestAuth> | null;
  body?: Partial<RequestBody> | null;
  preRequestScript?: string;
  testScript?: string;
  description?: string;
  settings?: Record<string, any> | null;
  tabType?: string;
  connection?: Record<string, any> | null;
}

/** Per-request settings (WSDL link, response validation, path variables) (+ the connection settings of a connection tab), cleaned for the server. */
export function cleanSettings(req: RequestLike): Record<string, unknown> {
  const s = req.settings ?? {};
  const out: Record<string, unknown> = {};
  // Link to the imported WSDL; the Validate action reads it.
  if (s.schema && typeof s.schema.id === 'string' && typeof s.schema.operation === 'string') out.schema = { id: s.schema.id, operation: s.schema.operation };
  if (typeof s.validateResponse === 'boolean') out.validateResponse = s.validateResponse;
  if (Array.isArray(s.pathVariables) && s.pathVariables.length) out.pathVariables = s.pathVariables.map((v: any) => ({ key: String(v.key), value: String(v.value ?? '') }));
  if (s.waitForMessage) out.waitForMessage = cleanWait(s.waitForMessage);
  if (req.tabType === 'connection' || s.connection) {
    // Passwords / tokens are saved with the request, like request auth; only localStorage drops them.
    const conn = req.connection ?? s.connection ?? {};
    out.connection = conn;
  }
  return out;
}

/** The request fields every create/update shares; callers add folderId etc. */
export function toRequestPayload(req: RequestLike) {
  const payload: Record<string, unknown> = {
    name: req.name || 'New request',
    method: req.method || 'GET',
    url: req.url || '',
    params: cleanItems(req.params),
    headers: cleanItems(req.headers),
    auth: cleanAuth(req.auth),
    body: cleanBody(req.body),
    preRequestScript: req.preRequestScript || '',
    testScript: req.testScript || '',
    settings: cleanSettings(req),
  };
  if (typeof req.description === 'string') payload.description = req.description;
  return payload;
}

/** The file extension for a response of this Content-Type, '' when it is not a known one (UX-I7). */
export function responseExtension(contentType: string): string {
  const type = (contentType || '').split(';')[0].trim().toLowerCase();
  if (type.endsWith('+json') || type.endsWith('/json')) return '.json';
  if (type === 'image/svg+xml') return '.svg';
  if (type.endsWith('+xml') || type.endsWith('/xml')) return '.xml';
  return ({ 'text/html': '.html', 'text/plain': '.txt', 'text/csv': '.csv', 'application/pdf': '.pdf', 'application/zip': '.zip', 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp' } as Record<string, string>)[type] ?? '';
}
