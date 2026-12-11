import { seal, open, isEncrypted, needsReseal } from './cryptoBox';

/**
 * Seals the secret values inside JSON text columns (secret variables, auth blocks, the personal
 * proxy password) so a database dump or backup does not expose them. The model attributes use
 * these as setter/getter, so the rest of the code keeps reading and writing plain JSON text:
 * values are sealed on write and opened on read. Plaintext written by older versions still reads
 * fine and is sealed on the next save or by the boot pass (sealAtRest).
 */
export type SecretJsonKind = 'variables' | 'auth' | 'settings' | 'shareVariables' | 'snapshotRequest' | 'historyRequest';

export const AUTH_SECRET_FIELDS: Record<string, string[]> = {
  bearer: ['token'],
  basic: ['password'],
  apikey: ['value'],
  oauth2: ['token', 'accessToken', 'refreshToken', 'clientSecret', 'password', 'codeVerifier'],
  ntlm: ['password'],
  header: ['value'],
};

/** Headers whose value is a credential (masked in snapshots unless the user keeps secrets, then sealed). */
// By what the name holds, not a list: X-Amz-Security-Token, X-Auth, Ocp-Apim-Subscription-Key, x-token ...
export const SECRET_HEADER = /(token|secret|key|auth|signature|password|cookie|session|credential)/i;

// A variable keeps its value in all three fields (current and initial copies), so all three are secret.
const VARIABLE_VALUE_FIELDS = ['value', 'initialValue', 'currentValue'];

// ── Masking: what leaves the server when secrets are not asked for ───────────

/** Shown in place of a credential in saved responses. */
export const SNAPSHOT_MASK = '••••••';
/** Written in place of a credential in a collection file's auth blocks. */
export const STRIPPED = 'STRIPPED';
/** A stand-in read back from a file is not a credential. */
export const unmask = <T>(v: T): T | '' => ((v as unknown) === SNAPSHOT_MASK || (v as unknown) === STRIPPED ? '' : v);

/** Only a {{variable}} (after an optional scheme word): a reference, not a credential. */
export const isVar = (v: unknown) => /^\s*(?:(?:bearer|basic|token|apikey|digest)\s+)?\{\{[^}]+\}\}\s*$/i.test(String(v));

const SECRET_NAME = '(?:password|passwd|pwd|secret|client_?secret|token|access_?token|refresh_?token|id_?token|api_?key|binarysecuritytoken|signature)';
const XML_SECRET = new RegExp(`(<(?:[\\w.-]+:)?${SECRET_NAME}(?:\\s[^<>]*)?>)([^<]+)(</)`, 'gi');
const JSON_SECRET = new RegExp(`("${SECRET_NAME}"\\s*:\\s*")((?:[^"\\\\]|\\\\.)+)(")`, 'gi');
// Query and form fields whose value is a credential by its name.
const SECRET_FIELD = /^(api[-_]?key|access[-_]?token|refresh[-_]?token|id[-_]?token|token|secret|client[-_]?secret|password|passwd|pwd|signature|sig)$/i;

/** Credentials written out in a body: the text of <wsse:Password>, <token> ... and JSON "password" / "access_token" ... values. */
export function maskSecretText(text: string, mask = SNAPSHOT_MASK): string {
  return String(text ?? '').replace(XML_SECRET, (m, open, v, close) => (isVar(v) ? m : `${open}${mask}${close}`))
    .replace(JSON_SECRET, (m, open, v, close) => (isVar(v) ? m : `${open}${mask}${close}`));
}

/** user:password@ in a URL is a credential. */
export const stripUserinfo = (url: string): string => String(url ?? '').replace(/^([a-z][\w+.-]*:\/\/)[^/?#@]*@/i, '$1');

const decodeSafe = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };
// `&amp;` and the stop at a backslash are for documents: XML text, and a `\"` of the JSON that stores it.
const maskQuery = (url: string, mask: string): string => url.replace(/([?&](?:amp;)?)([^=&#"'<>\s\\]+)=([^&#"'<>\s\\]*)/g, (m, sep, k, v) => (SECRET_FIELD.test(decodeSafe(k)) && v && !isVar(v) ? `${sep}${k}=${mask}` : m));
const maskUrl = (url: string, mask: string) => maskQuery(stripUserinfo(url), mask);
/** URLs written inside a document (a WSDL and its imports): the same two rules. */
const maskUrlsInText = (text: string) => maskQuery(text.replace(/([a-z][\w+.-]*:\/\/)[^/?#@\s"'<>\\]+@/gi, '$1'), '');

function maskAuth(auth: any, mask: string): void {
  for (const [type, fields] of Object.entries(AUTH_SECRET_FIELDS)) for (const f of fields) if (auth?.[type]?.[f] && !isVar(auth[type][f])) auth[type][f] = mask;
}

const maskNamed = (list: any, name: RegExp, mask: string) => (Array.isArray(list)
  ? list.map((e: any) => (e && name.test(String(e.key ?? '')) && e.value && !isVar(e.value) ? { ...e, value: mask } : e))
  : list);

/** The request without credentials: auth secrets, credential headers, query/form fields named like a secret, the URL, the body. */
export function maskRequest<T extends Record<string, any>>(r: T, mask = SNAPSHOT_MASK): T {
  const out: any = JSON.parse(JSON.stringify(r));
  maskAuth(out.auth, mask);
  out.headers = maskNamed(out.headers ?? [], SECRET_HEADER, mask);
  out.params = maskNamed(out.params ?? [], SECRET_FIELD, mask);
  out.url = maskUrl(out.url ?? '', mask);
  if (out.resolvedUrl) out.resolvedUrl = maskUrl(out.resolvedUrl, mask);
  if (out.body?.mode === 'raw' && typeof out.body.raw === 'string') out.body.raw = maskSecretText(out.body.raw, mask);
  if (typeof out.body?.graphql?.variables === 'string') out.body.graphql.variables = maskSecretText(out.body.graphql.variables, mask);
  for (const list of ['formData', 'urlencoded']) if (Array.isArray(out.body?.[list])) out.body[list] = maskNamed(out.body[list], SECRET_FIELD, mask);
  return out;
}

export function maskResponseHeaders(h: Record<string, string | string[]>): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const [k, v] of Object.entries(h ?? {})) out[k] = SECRET_HEADER.test(k) ? (Array.isArray(v) ? v.map(() => SNAPSHOT_MASK) : SNAPSHOT_MASK) : v;
  return out;
}

/** Applies `fn` to a column that is either JSON text (a raw row) or already parsed (a repository object). */
function onJson(value: unknown, fn: (data: any) => any): any {
  if (value === null || value === undefined || value === '') return value;
  if (typeof value !== 'string') return fn(JSON.parse(JSON.stringify(value)));
  try { return JSON.stringify(fn(JSON.parse(value))); } catch { return value; }
}

/**
 * A collections / folders / requests / environments / apiSchemas row as it leaves in an export without
 * secrets. Credentials are left blank, so importing the file stores no stand-in as a real one.
 */
export function maskRowSecrets<T extends Record<string, any>>(table: string, row: T): T {
  const out: any = { ...row };
  if (out.variables !== undefined) {
    out.variables = onJson(out.variables, (vars) => (!Array.isArray(vars) ? vars : vars.map((v: any) => (v && (v.type === 'secret' || v.isSecret === true)
      ? { ...v, ...Object.fromEntries(VARIABLE_VALUE_FIELDS.filter((f) => f in v).map((f) => [f, ''])) }
      : v))));
  }
  if (out.auth !== undefined) out.auth = onJson(out.auth, (auth) => { maskAuth(auth, ''); return auth; });
  if (table === 'requests') {
    if (out.url) out.url = maskUrl(out.url, '');
    if (out.headers !== undefined) out.headers = onJson(out.headers, (h) => maskNamed(h, SECRET_HEADER, ''));
    if (out.params !== undefined) out.params = onJson(out.params, (p) => maskNamed(p, SECRET_FIELD, ''));
    if (out.body !== undefined) out.body = onJson(out.body, (body) => maskRequest({ body }, '').body);
    if (out.settings !== undefined) out.settings = onJson(out.settings, (s) => {
      if (s?.connection) {
        delete s.connection.secrets;
        delete s.connection.sioAuth;
        if (s.connection.sioQuery) s.connection.sioQuery = maskQuery(`?${s.connection.sioQuery}`, '').slice(1);
      }
      if (s?.pathVariables) s.pathVariables = maskNamed(s.pathVariables, SECRET_FIELD, '');
      return s;
    });
  }
  if (table === 'api_schemas') {
    if (out.sourceUrl) out.sourceUrl = maskUrl(out.sourceUrl, '');
    for (const col of ['files', 'validation']) if (typeof out[col] === 'string') out[col] = maskUrlsInText(out[col]);
  }
  return out;
}

function mapSecretStrings(kind: SecretJsonKind, data: any, fn: (v: string) => string): void {
  const apply = (obj: any, field: string) => {
    if (obj && typeof obj[field] === 'string' && obj[field]) obj[field] = fn(obj[field]);
  };
  if (kind === 'variables' && Array.isArray(data)) {
    for (const v of data) {
      if (v && (v.type === 'secret' || v.isSecret === true)) for (const f of VARIABLE_VALUE_FIELDS) apply(v, f);
    }
  } else if (kind === 'shareVariables' && Array.isArray(data)) {
    // A value the creator put in a public link is credential-grade in a database dump: every non-empty value is sealed.
    for (const v of data) apply(v, 'value');
  } else if (kind === 'auth' && data && typeof data === 'object') {
    for (const [type, fields] of Object.entries(AUTH_SECRET_FIELDS)) for (const f of fields) apply(data[type], f);
  } else if (kind === 'snapshotRequest' && data && typeof data === 'object') {
    // A request snapshot: its auth block and the values of credential headers (when 'Include secret values' kept them).
    for (const [type, fields] of Object.entries(AUTH_SECRET_FIELDS)) for (const f of fields) apply(data.auth?.[type], f);
    for (const h of Array.isArray(data.headers) ? data.headers : []) if (h && SECRET_HEADER.test(String(h.key ?? ''))) apply(h, 'value');
  } else if (kind === 'historyRequest' && data && typeof data === 'object') {
    // A History entry holds the headers as sent, with variables and auth already resolved: { name: value }.
    for (const name of Object.keys(data.headers ?? {})) if (SECRET_HEADER.test(name)) apply(data.headers, name);
  } else if (kind === 'settings' && data && typeof data === 'object') {
    apply(data, 'proxyPassword');
    // Connection tab (request settings): WebSocket token/password, Kafka password, Kafka mTLS private key.
    const secrets = data.connection?.secrets;
    if (secrets && typeof secrets === 'object') for (const f of Object.keys(secrets)) apply(secrets, f);
  }
}

function transform(kind: SecretJsonKind, json: unknown, fn: (v: string) => string): unknown {
  if (typeof json !== 'string' || !json) return json;
  let data: any;
  try {
    data = JSON.parse(json);
  } catch {
    return json;
  }
  const before = JSON.stringify(data);
  mapSecretStrings(kind, data, fn);
  const after = JSON.stringify(data);
  return after === before ? json : after;
}

/** Seals a secret. Without a usable key it is kept as-is outside production, and refused in production. */
export function sealValue(value: string): string {
  if (isEncrypted(value)) {
    if (!needsReseal(value)) return value;
    try {
      return seal(open(value)); // sealed with a retired key: seal again with the current one
    } catch {
      return value; // cannot be opened (wrong key): leave it exactly as stored
    }
  }
  try {
    return seal(value);
  } catch (e) {
    if (process.env.NODE_ENV === 'production') throw e;
    return value;
  }
}

let warned = false;
/** Opens a secret; one that cannot be opened (wrong key) stays sealed so a later save cannot blank it. */
export function openValue(value: string): string {
  try {
    return open(value);
  } catch (e) {
    if (!warned) {
      warned = true;
      console.error('Could not decrypt a stored secret; check CERT_ENCRYPTION_KEY (and CERT_ENCRYPTION_KEY_PREVIOUS after a rotation).', (e as Error).message);
    }
    return value;
  }
}

export type SecretState = 'current' | 'plaintext' | 'previousKey' | 'unreadable';
export type SecretCounts = Record<SecretState, number>;

/** Where one stored value stands: sealed with the current key, plaintext, sealed with a retired key, or not openable. */
export function secretState(value: string): SecretState {
  if (!isEncrypted(value)) return 'plaintext';
  if (!needsReseal(value)) return 'current';
  try {
    open(value);
    return 'previousKey';
  } catch {
    return 'unreadable';
  }
}

export const emptyCounts = (): SecretCounts => ({ current: 0, plaintext: 0, previousKey: 0, unreadable: 0 });

/** Adds the state of every secret in a JSON column value to `counts`. */
export function countJsonSecrets(kind: SecretJsonKind, json: unknown, counts: SecretCounts): void {
  transform(kind, json, (v) => { counts[secretState(v)]++; return v; });
}

export const sealJson = (kind: SecretJsonKind, json: unknown) => transform(kind, json, sealValue);
export const openJson = (kind: SecretJsonKind, json: unknown) => transform(kind, json, openValue);

/** Sequelize attribute options that seal on write and open on read. */
export function secretJsonAttribute(name: string, kind: SecretJsonKind) {
  return {
    get(this: any) { return openJson(kind, this.getDataValue(name)); },
    set(this: any, value: unknown) { this.setDataValue(name, sealJson(kind, value)); },
  };
}

/** Which columns hold secrets, by table name. Raw queries (exports, backups, the boot pass) use this. */
export const SECRET_COLUMNS: Record<string, Record<string, SecretJsonKind>> = {
  users: { settings: 'settings' },
  collections: { variables: 'variables', auth: 'auth' },
  folders: { auth: 'auth' },
  requests: { auth: 'auth', settings: 'settings' },
  environments: { variables: 'variables' },
  global_environments: { variables: 'variables' },
  local_variables: { variables: 'variables' },
  user_profile_variables: { variables: 'variables' },
  shared_links: { variables: 'shareVariables' },
  request_snapshots: { request: 'snapshotRequest' },
  history: { requestData: 'historyRequest' },
};

/** Opens the secret columns of a row read with raw: true (those reads skip the model getters). */
export function openRowSecrets<T extends Record<string, any>>(table: string, row: T): T {
  for (const [col, kind] of Object.entries(SECRET_COLUMNS[table] ?? {})) {
    if (col in row) (row as any)[col] = openJson(kind, row[col]);
  }
  return row;
}
