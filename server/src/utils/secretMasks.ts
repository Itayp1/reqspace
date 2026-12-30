/** The pure part of fieldSecrets: what is masked and how (no crypto, no node modules), so the browser build can use it too. */
export const AUTH_SECRET_FIELDS: Record<string, string[]> = {
  bearer: ['token'],
  basic: ['password'],
  apikey: ['value'],
  oauth2: ['token', 'accessToken', 'refreshToken', 'clientSecret', 'password', 'codeVerifier'],
  ntlm: ['password'],
  wsse: ['password'],
  header: ['value'],
};

/** Headers whose value is a credential (masked in snapshots unless the user keeps secrets, then sealed). */
// By what the name holds, not a list: X-Amz-Security-Token, X-Auth, Ocp-Apim-Subscription-Key, x-token ...
export const SECRET_HEADER = /(token|secret|key|auth|signature|password|cookie|session|credential)/i;

// A variable keeps its value in all three fields (current and initial copies), so all three are secret.
export const VARIABLE_VALUE_FIELDS = ['value', 'initialValue', 'currentValue'];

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
const XML_SECRET = new RegExp(`(<(?:[\\w.-]+:)?${SECRET_NAME}(?:\\s[^<>]*)?>)((?:<!\\[CDATA\\[(?:(?!\\]\\]>|<!\\[CDATA\\[)[\\s\\S])*\\]\\]>|[^<])+)(</)`, 'gi');
const JSON_SECRET = new RegExp(`("${SECRET_NAME}"\\s*:\\s*")((?:[^"\\\\]|\\\\.)+)(")`, 'gi');
// Query and form fields whose value is a credential by its name.
const SECRET_FIELD = /^(api[-_]?key|access[-_]?token|refresh[-_]?token|id[-_]?token|token|secret|client[-_]?secret|password|passwd|pwd|signature|sig)$/i;

/** Credentials written out in a body: the text of <wsse:Password>, <token> ... and JSON "password" / "access_token" ... values. */
export function maskSecretText(text: string, mask = SNAPSHOT_MASK): string {
  return String(text ?? '').replace(XML_SECRET, (m, open, v, close) => (isVar(v.replace(/^\s*<!\[CDATA\[([\s\S]*)\]\]>\s*$/, '$1')) ? m : `${open}${mask}${close}`))
    .replace(JSON_SECRET, (m, open, v, close) => (isVar(v) ? m : `${open}${mask}${close}`))
    // EXPLORE-R3-ECHOLEAK: an echo service writes the request's credential headers into its body.
    .replace(JSON_CREDENTIAL_HEADER, (m, open, v, close) => (isVar(v) ? m : `${open}${mask}${close}`))
    .replace(SCHEME_CREDENTIAL, (m, scheme, v) => (/^\{\{/.test(v) ? m : `${scheme} ${mask}`));
}
const JSON_CREDENTIAL_HEADER = /("(?:authorization|proxy-authorization|cookie|set-cookie|x-api-key|x-auth-token)"\s*:\s*")((?:[^"\\]|\\.)+)(")/gi;
// The word comes before the look behind: behind first, every position of a long run of spaces scans back over it.
const SCHEME_CREDENTIAL = /(Bearer|Basic|Digest)(?<=[:"'=]\s*(?:Bearer|Basic|Digest))\s+([A-Za-z0-9\-._~+/{}]+=*)/g;

/** user:password@ in a URL is a credential. */
export const stripUserinfo = (url: string): string => String(url ?? '').replace(/^([a-z][\w+.-]*:\/\/)[^/?#@]*@/i, '$1');

const decodeSafe = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };
// `&amp;` and the stop at a backslash are for documents: XML text, and a `\"` of the JSON that stores it.
const maskQuery = (url: string, mask: string): string => url.replace(/([?&](?:amp;)?)([^=&?#"'<>\s\\]+)=([^&#"'<>\s\\]*)/g, (m, sep, k, v) => (SECRET_FIELD.test(decodeSafe(k)) && v && !isVar(v) ? `${sep}${k}=${mask}` : m));
const maskUrl = (url: string, mask: string) => maskQuery(stripUserinfo(url), mask);
/** URLs written inside a document (a WSDL and its imports): the same two rules. */
const maskUrlsInText = (text: string) => maskQuery(text.replace(/(?<![\w+.-])([\w+.-]+:\/\/)[^/?#@\s"'<>\\]+@/gi, '$1'), '');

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

const FORM_BODY_RE = /^[\w.%+~-]+=[^&\s<>]*(&[\w.%+~-]+=[^&\s<>]*)*$/;

/** A History body as it was sent: text, a form line, or form-data rows. */
function maskSentBody(body: any): any {
  if (typeof body === 'string') return FORM_BODY_RE.test(body) ? maskQuery(`?${body}`, SNAPSHOT_MASK).slice(1) : maskSecretText(body);
  if (body?._isFormData) return { ...body, items: maskNamed(body.items, SECRET_FIELD, SNAPSHOT_MASK) };
  return body;
}

/**
 * The credentials in a History entry's URL, params and body, by maskRequest's rules (headers are sealed at rest
 * instead). `rawBody` is the body as typed: it is stored in place of a sent body that held a credential, so a
 * {{variable}} there still works on re-send. It is never stored on its own.
 */
export function maskHistorySnapshot<T extends Record<string, any>>(snapshot: T): T {
  const { rawBody, ...out } = snapshot as any;
  for (const k of ['url', 'rawUrl']) {
    if (typeof out[k] !== 'string') continue;
    // A user:password@ of {{variables}} stays; written out, it shows as masked.
    out[k] = maskQuery(out[k].replace(/^([a-z][\w+.-]*:\/\/)([^/?#@]*)@/i, (m: string, scheme: string, info: string) =>
      (info.split(':').every((p) => !p || isVar(p)) ? m : `${scheme}${SNAPSHOT_MASK}@`)), SNAPSHOT_MASK);
  }
  if (out.params) out.params = maskNamed(out.params, SECRET_FIELD, SNAPSHOT_MASK);
  // The auth and headers as typed: {{variables}} only, a credential written out never belongs here.
  if (out.rawAuth) {
    out.rawAuth = JSON.parse(JSON.stringify(out.rawAuth));
    // WS-Security sends no header: a typed password is kept here and sealed at rest, as Basic's Authorization header is.
    const wssePassword = out.rawAuth.wsse?.password;
    maskAuth(out.rawAuth, SNAPSHOT_MASK);
    if (wssePassword) out.rawAuth.wsse.password = wssePassword;
  }
  if (out.rawHeaders) out.rawHeaders = maskNamed(out.rawHeaders, SECRET_HEADER, SNAPSHOT_MASK);
  if (out.body !== undefined) {
    const masked = maskSentBody(out.body);
    out.body = rawBody !== undefined && JSON.stringify(masked) !== JSON.stringify(out.body) ? maskSentBody(rawBody) : masked;
  }
  return out as T;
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
