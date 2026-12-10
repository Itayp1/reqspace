import { seal, open, isEncrypted, needsReseal } from './cryptoBox';

/**
 * Seals the secret values inside JSON text columns (secret variables, auth blocks, the personal
 * proxy password) so a database dump or backup does not expose them. The model attributes use
 * these as setter/getter, so the rest of the code keeps reading and writing plain JSON text:
 * values are sealed on write and opened on read. Plaintext written by older versions still reads
 * fine and is sealed on the next save or by the boot pass (sealAtRest).
 */
export type SecretJsonKind = 'variables' | 'auth' | 'settings' | 'shareVariables' | 'snapshotRequest' | 'historyRequest';

const AUTH_SECRET_FIELDS: Record<string, string[]> = {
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
