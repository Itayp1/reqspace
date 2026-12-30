/*
 * ═══ FINAL API CONTRACT (find and replace / bulk edit) ═══
 *
 * POST /api/collections/:id/find-replace/preview
 *   body: {
 *     folderId?: string | null;
 *     target: 'url'|'query'|'headers'|'auth'|'body'|'preRequestScript'|'testScript'|'all';
 *     op:
 *       | { kind: 'text'; find: string; replace: string; matchCase: boolean; wholeWord: boolean; regex: boolean }  // any target
 *       | { kind: 'addOrSet'; key: string; value: string; mode: 'orCreate'|'existingOnly' }   // query | headers | body
 *       | { kind: 'removeKey'; key: string }                                                  // query | headers | body
 *       | { kind: 'reset'; removeSoapHeaders?: boolean }                                      // query | headers
 *       | { kind: 'setAuth'; auth: RequestAuth;   // type: 'inherit'|'none'|'bearer'|'basic'|'apikey'
 *           onlyIfType?: ('hasCredentials'|'inherit'|'none'|'bearer'|'basic'|'apikey'|'oauth2'|'ntlm'|'header')[] } // auth
 *       //   onlyIfType: absent or [] = Any. 'hasCredentials' = "Has own credentials" = any type except inherit and none.
 *       | { kind: 'clearScript' }                                                             // preRequestScript | testScript
 *       | { kind: 'addSnippet'; code: string; position: 'start'|'end'|'replace' };            // preRequestScript | testScript
 *     dirtyRequestIds?: string[];
 *   }
 *   200: {
 *     previewId: string; expiresAt: string;
 *     totals: { matches: number; requests: number; unchanged: number; scope: number };
 *       // requests = requests that will change; unchanged = items with unchangedReason; scope = requests in scope (0 = empty folder)
 *       // When truncated, scanning stopped there: matches / requests / unchanged are only a lower bound.
 *     destructive: { headersDeleted; paramsDeleted; scriptsCleared; scriptsReplaced; authRemoved }: numbers;
 *     items: Item[];   // text op: only requests with matches. Bulk ops: every request in scope (changing or unchanged).
 *     fork: boolean;
 *     truncated: boolean;          // true above 20,000 matches (scanning stops; apply without `include` is 413)
 *     zeroLengthOnly?: true;       // text op: 0 matches and the pattern only matched empty text
 *     undefinedVariables?: string[];
 *   }
 *   Item = { id: string; name: string; path: string /* folder names joined with ' / ', '' = collection root *\/;
 *     method: string; folderId: string | null; version: number;
 *     matches: Match[];
 *     unchangedReason?: string;    // English, show as is
 *     warnings?: ('unsavedTab'|'invalidJson'|'undefinedVariable'|'soapEdited')[];
 *     inheritsFrom?: { type: string; name: string; kind: 'folder'|'collection' } | null;  // setAuth inherit only; null = nothing to inherit
 *   }
 *   Match = {
 *     matchId: string;             // unique inside its request
 *     field: string;               // text op: 'url' | 'params.key' | 'params.value' | 'headers.key' | 'headers.value'
 *                                  //   | 'auth.<type>.<name>' (e.g. 'auth.bearer.token') | 'body.raw' | 'body.graphql.query'
 *                                  //   | 'body.graphql.variables' | 'body.formData.key' | 'body.formData.value'
 *                                  //   | 'body.urlencoded.key' | 'body.urlencoded.value' | 'preRequestScript' | 'testScript'
 *                                  // bulk ops: 'params' | 'headers' | 'body.formData' | 'body.urlencoded' (one row) | 'auth'
 *                                  //   | 'preRequestScript' | 'testScript'
 *     key?: string;                // the row's key name (row fields)
 *     rowIndex?: number; disabled?: true; secret?: true;
 *     change?: 'add'|'update'|'remove';   // bulk ops only
 *     before: string;              // text op: the matched text. bulk: old row value / old auth type / old script (cut to 500)
 *     after: string;               // text op: the replacement. bulk: new value / new type / new script; '' when removed
 *     prefix?: string; suffix?: string;   // text op: up to 20 chars of context; absent for secrets
 *   }
 *   secret: before is '••••••' (after too unless it is a {{variable}}), no prefix/suffix.
 *
 * POST /api/collections/:id/find-replace/apply
 *   body: { previewId: string; include?: { [requestId]: 'all' | string[] /* matchIds *\/ }; exclude?: string[] /* requestIds *\/ }
 *     include present = ONLY these requests (so a dismissed match in Replace All means: list every request in include).
 *     include absent = every changing request of the preview. exclude is subtracted. A preview is single use.
 *     409 if any selected request was saved since the preview (by anyone, this session too), was deleted, or left
 *     the chosen folder. The writes carry no client session, so a tab opened before gets 409 STALE on save.
 *     setAuth changes only `type` and the chosen type's block; the other stored blocks are kept.
 *   200: { changed: { requests: number; matches: number } }
 *
 * Errors ({ code, message }): 400 INVALID_REGEX | PATTERN_TIMEOUT | BAD_FOLDER | BAD_OPERATION | BAD_SELECTION;
 *   400 { message: 'Invalid request body', issues } (schema); 403; 409 REQUESTS_CHANGED | PREVIEW_EXPIRED; 413 TOO_LARGE; 429 (preview: 40 a minute).
 *   One time budget (2s) and one size budget (100 MB of new content) per preview / apply.
 *
 * Socket: 'request:updated' per request = the request record plus
 *   _bulkReplace: { by: string; byUserId: string; batchId: string /* one per apply: toast once *\/;
 *                   collectionId: string; collectionName: string; requests: number; matches: number }
 */
import { randomUUID } from 'crypto';
import vm from 'vm';
import { AUTH_SECRET_FIELDS, SNAPSHOT_MASK, isVar } from './fieldSecrets';
import { isEncrypted } from './cryptoBox';

export const MAX_SCOPE_REQUESTS = 5000;
export const MAX_MATCHES = 20_000;
const MAX_RUN_OUTPUT = 100_000_000;
const RUN_TIMEOUT_MS = 2000;

export type Target = 'url' | 'query' | 'headers' | 'auth' | 'body' | 'preRequestScript' | 'testScript' | 'all';
export type Op =
  | { kind: 'text'; find: string; replace: string; matchCase: boolean; wholeWord: boolean; regex: boolean }
  | { kind: 'addOrSet'; key: string; value: string; mode: 'orCreate' | 'existingOnly' }
  | { kind: 'removeKey'; key: string }
  | { kind: 'reset'; removeSoapHeaders?: boolean }
  | { kind: 'setAuth'; auth: any; onlyIfType?: string[] }
  | { kind: 'clearScript' }
  | { kind: 'addSnippet'; code: string; position: 'start' | 'end' | 'replace' };

export interface Match {
  matchId: string; field: string; key?: string; rowIndex?: number; disabled?: true; secret?: true;
  change?: 'add' | 'update' | 'remove'; before: string; after: string; prefix?: string; suffix?: string;
}
export interface Destructive { headersDeleted: number; paramsDeleted: number; scriptsCleared: number; scriptsReplaced: number; authRemoved: number }
export const noDestructive = (): Destructive => ({ headersDeleted: 0, paramsDeleted: 0, scriptsCleared: 0, scriptsReplaced: 0, authRemoved: 0 });

export class FindReplaceError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}
const tooLarge = () => new FindReplaceError(413, 'TOO_LARGE', 'Narrow the search to a folder');

/** The request fields the engine reads and writes. */
export interface PlanRequest {
  method: string; url: string; params: any[]; headers: any[]; auth: any; body: any; settings: any;
  preRequestScript: string; testScript: string;
}
export interface Plan {
  /** Selected changes. Scanning stops once the run passes MAX_MATCHES (`count` is then short; the patch unusable). */
  matches: Match[];
  count: number;
  /** Only the fields that change; null when nothing does. */
  patch: Partial<PlanRequest> | null;
  unchangedReason?: string;
  destructive: Destructive;
  invalidJson: boolean;
}
export interface PlanContext {
  target: Target;
  op: Op;
  /** Which changes to make (apply with a subset); absent = all. */
  select?: (matchId: string) => boolean;
  /** Shared by the requests of one run (one preview or one apply): the match cap and the size budget. */
  run: { matches: number; zeroLength: boolean; size?: number };
}

const CONNECTIONS = ['WS', 'SOCKETIO', 'SSE', 'KAFKA'];
const isOff = (row: any) => row?.enabled === false;
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

// ───────────────────────── URL <-> params (as client/src/utils/urlParams.ts) ─────────────────────────

function splitUrl(url: string): { base: string; query: string | null; hash: string } {
  const h = url.indexOf('#');
  const hash = h === -1 ? '' : url.slice(h);
  const rest = h === -1 ? url : url.slice(0, h);
  const q = rest.indexOf('?');
  return q === -1 ? { base: rest, query: null, hash } : { base: rest.slice(0, q), query: rest.slice(q + 1), hash };
}

const decode = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };
const parseSegment = (pair: string) => {
  const [key, ...rest] = pair.split('=');
  return { key: decode(key), value: decode(rest.join('=')) };
};
const queryRows = (query: string | null) => (query ?? '').split('&').map(parseSegment).filter((p) => p.key.trim());

// {{variables}} stay as written: an encoded %7B%7Bname%7D%7D would be sent literally.
const encode = (s: string) => encodeURIComponent(s).replace(/%7B%7B(.*?)%7D%7D/g, (_m, inner) => `{{${decode(inner)}}}`);
const sent = (p: any) => !isOff(p) && !!String(p.key ?? '').trim();

const text = (v: unknown) => String(v ?? '');
const sameRow = (a: any, b: any) => text(a.key) === text(b.key) && text(a.value) === text(b.value);
const pairOf = (row: any) => `${encode(text(row.key))}=${encode(text(row.value))}`;

/** The segment of one changed row; the half (key or value) that did not change stays as written. */
function segmentOf(raw: string, old: any, row: any): string {
  const eq = raw.indexOf('=');
  const rawKey = eq === -1 ? raw : raw.slice(0, eq);
  const rawValue = eq === -1 ? '' : raw.slice(eq + 1);
  const part = (next: string, was: string, as: string) => (next === was ? as : as.includes('+') ? encode(next).replace(/%2B/g, '+') : encode(next));
  const key = part(text(row.key), text(old.key), rawKey);
  const value = part(text(row.value), text(old.value), rawValue);
  return eq === -1 && !value ? key : `${key}=${value}`;
}

/**
 * The URL after the rows `list` became `next` (index by index; null = removed) and `added` were appended. Only the
 * query segments of rows that changed are touched: every other byte of the URL stays.
 */
function rewriteUrl(url: string, list: any[], next: (any | null)[], added: any[] = []): string {
  const changed = added.some(sent) || list.some((old, i) => {
    const row = next[i];
    const was = sent(old), is = !!row && sent(row);
    return was !== is || (was && !sameRow(old, row));
  });
  if (!changed) return url;
  const { base, query, hash } = splitUrl(url);
  let out: string[];
  if (query === null) {
    out = [...next.filter((row) => row && sent(row)), ...added.filter(sent)].map(pairOf);
  } else {
    // The n-th segment with a key belongs to the n-th sent row.
    const rows = list.map((_row, i) => i).filter((i) => sent(list[i]));
    let n = 0;
    out = [];
    for (const raw of query ? query.split('&') : []) {
      const i = parseSegment(raw).key.trim() ? rows[n++] : undefined;
      if (i === undefined) { out.push(raw); continue; }
      const row = next[i];
      if (row && sent(row)) out.push(sameRow(list[i], row) ? raw : segmentOf(raw, list[i], row));
    }
    out.push(...added.filter(sent).map(pairOf));
  }
  return base + (out.length ? `?${out.join('&')}` : '') + hash;
}

/** The params with their enabled rows taken from the URL's query; disabled (and key-less) rows stay where they are. */
function mergeUrlRows(params: any[], query: string | null): any[] {
  const fromUrl = queryRows(query);
  let next = 0;
  const out: any[] = [];
  for (const p of params) {
    if (!sent(p)) { out.push(p); continue; }
    const row = fromUrl[next++];
    if (row) out.push({ ...(p.key === row.key ? p : { enabled: true, description: params.find((x) => x.key === row.key)?.description ?? '' }), ...row });
  }
  for (const row of fromUrl.slice(next)) out.push({ ...row, enabled: true, description: '' });
  return out;
}

/** The rows the editor would send: the URL wins over stored params when it has a query they do not describe. */
function effectiveParams(url: string, params: any[]): any[] {
  const { query } = splitUrl(url);
  if (query === null) return params;
  const same = JSON.stringify(queryRows(query)) === JSON.stringify(params.filter(sent).map((p) => ({ key: String(p.key), value: String(p.value ?? '') })));
  return same ? params : mergeUrlRows(params, query);
}

const pathNames = (url: string) => {
  const path = /^(?:[a-z][a-z0-9+.-]*:\/\/)?[^/?#]*([^?#]*)/i.exec(url)?.[1] ?? '';
  return [...new Set([...path.matchAll(/\/:([a-zA-Z0-9_]+)/g)].map((m) => m[1]))];
};

function syncPathVariables(settings: any, oldUrl: string, newUrl: string): any | null {
  const before = pathNames(oldUrl), after = pathNames(newUrl);
  if (before.join('\n') === after.join('\n')) return null;
  const old: { key: string; value: string }[] = settings?.pathVariables ?? [];
  return { ...(settings ?? {}), pathVariables: after.map((key) => old.find((v) => v.key === key) ?? { key, value: '' }) };
}

// ───────────────────────── text matching ─────────────────────────

export function compileFind(op: Extract<Op, { kind: 'text' }>): RegExp {
  const source = op.regex ? op.find : op.find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  try {
    return new RegExp(source, `g${op.regex ? 'm' : ''}${op.matchCase ? '' : 'i'}`);
  } catch (e: any) {
    throw new FindReplaceError(400, 'INVALID_REGEX', e.message);
  }
}

/** Runs one whole preview / apply under a time limit (V8 also interrupts catastrophic backtracking). */
export function runGuarded<T>(op: Op, fn: () => T, timeout = RUN_TIMEOUT_MS): T {
  try {
    return vm.runInNewContext('fn()', { fn }, { timeout }) as T;
  } catch (e: any) {
    if (e?.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') throw op.kind === 'text' ? new FindReplaceError(400, 'PATTERN_TIMEOUT', 'Pattern took too long') : tooLarge();
    throw e;
  }
}

const WORD = /[\p{L}\p{N}_]/u;
const wholeWord = (text: string, start: number, found: string) =>
  (!WORD.test(text[start - 1] ?? '') || !WORD.test(found[0])) && (!WORD.test(text[start + found.length] ?? '') || !WORD.test(found[found.length - 1]));

const expand = (replace: string, m: RegExpExecArray) => replace.replace(/\$(\$|&|\d{1,2}|<([^>]*)>)/g, (all, token, name) => {
  if (token === '$') return '$';
  if (token === '&') return m[0];
  if (name !== undefined) return m.groups ? m.groups[name] ?? '' : all;
  let n = Number(token), rest = '';
  if (n >= m.length && token.length === 2) { n = Number(token[0]); rest = token[1]; }
  return n > 0 && n < m.length ? (m[n] ?? '') + rest : all;
});

// ───────────────────────── planning ─────────────────────────

const AUTH_ENUM_FIELDS = /^(in|type|grantType|clientAuthentication|challengeMethod|codeChallengeMethod|addTokenTo|passwordType|ttl)$/;
const SOAP_HEADERS = ['content-type', 'soapaction'];

export function planRequest(req: PlanRequest, ctx: PlanContext): Plan {
  const { op, target, run } = ctx;
  const plan: Plan = { matches: [], count: 0, patch: null, destructive: noDestructive(), invalidJson: false };
  const patch: Partial<PlanRequest> = {};

  /** Records one change; false when it is not selected (or past the cap), so the value stays as it is. */
  const take = (m: Match): boolean => {
    if (ctx.select && !ctx.select(m.matchId)) return false;
    plan.count++;
    if (++run.matches > MAX_MATCHES) return false;
    plan.matches.push(m);
    return true;
  };

  if (op.kind === 'text') textPlan(req, target, op, take, patch, run, ctx.select);
  else plan.unchangedReason = bulkPlan(req, target, op, take, patch, plan.destructive);

  if (patch.url !== undefined && patch.url === req.url) delete patch.url;
  if (patch.url !== undefined) {
    const settings = syncPathVariables(req.settings, req.url, patch.url);
    if (settings) patch.settings = settings;
  }
  const raw = patch.body?.raw;
  if (typeof raw === 'string' && raw !== req.body?.raw && (req.body?.rawLanguage ?? 'json') === 'json' && !CONNECTIONS.includes(req.method)) {
    const parses = (s: string) => { try { JSON.parse(s); return true; } catch { return false; } };
    plan.invalidJson = parses(String(req.body?.raw ?? '')) && !parses(raw);
  }
  if (Object.keys(patch).length) {
    plan.patch = patch;
    run.size = (run.size ?? 0) + JSON.stringify(patch).length;
    if (run.size > MAX_RUN_OUTPUT) throw tooLarge();
  }
  if (plan.count) delete plan.unchangedReason;
  return plan;
}

type Take = (m: Match) => boolean;

function textPlan(req: PlanRequest, target: Target, op: Extract<Op, { kind: 'text' }>, take: Take, patch: Partial<PlanRequest>, run: PlanContext['run'], select: PlanContext['select']) {
  const pattern = compileFind(op);
  const is = (t: Target) => target === t || target === 'all';

  const replace = (text: unknown, field: string, extra: { rowIndex?: number; key?: string; disabled?: true; secret?: boolean; idBase?: string } = {}): string => {
    const value = typeof text === 'string' ? text : '';
    // A secret that could not be decrypted stays exactly as stored.
    if (!value || isEncrypted(value) || run.matches > MAX_MATCHES) return value;
    const { secret, idBase, ...info } = extra;
    let out = '', end = 0;
    pattern.lastIndex = 0;
    for (let m = pattern.exec(value); m; m = pattern.exec(value)) {
      if (!m[0]) { run.zeroLength = true; pattern.lastIndex++; continue; }
      if (op.wholeWord && !wholeWord(value, m.index, m[0])) continue;
      const matchId = `${idBase ?? field}:${info.rowIndex ?? ''}:${m.index}`;
      if (select && !select(matchId)) continue;
      // `$&$&$&...` over a huge match would build a huge string before the budget below could see it.
      if (op.regex && m[0].length * (op.replace.split('$').length - 1) > MAX_RUN_OUTPUT) throw tooLarge();
      const after = op.regex ? expand(op.replace, m) : op.replace;
      const masked = !!secret && !isVar(value);
      const match: Match = {
        matchId, field, ...info,
        before: masked ? SNAPSHOT_MASK : clip(m[0], 500),
        after: masked && after && !isVar(after) ? SNAPSHOT_MASK : clip(after, 500),
        ...(masked ? { secret: true as const } : { prefix: value.slice(Math.max(0, m.index - 20), m.index), suffix: value.slice(m.index + m[0].length, m.index + m[0].length + 20) }),
      };
      if (!take(match)) {
        if (run.matches > MAX_MATCHES) break; // stop scanning: the run is over the cap
        continue;
      }
      out += value.slice(end, m.index) + after;
      end = m.index + m[0].length;
      if ((run.size ?? 0) + out.length > MAX_RUN_OUTPUT) throw tooLarge();
    }
    return end ? out + value.slice(end) : value;
  };

  /** Key and value of key/value rows; returns the same array when nothing changed. */
  const rows = (list: any[], field: string, skip?: (row: any) => boolean): any[] => {
    let changed = false;
    const out = list.map((row, rowIndex) => {
      if (!row || skip?.(row)) return row;
      const info = { rowIndex, key: String(row.key ?? ''), ...(isOff(row) ? { disabled: true as const } : {}) };
      const key = replace(row.key, `${field}.key`, info);
      const value = replace(row.value, `${field}.value`, info);
      if (key === (row.key ?? '') && value === (row.value ?? '')) return row;
      changed = true;
      return { ...row, key, value };
    });
    return changed ? out : list;
  };

  let url = req.url ?? '';
  if (target === 'url') {
    url = replace(url, 'url');
    if (splitUrl(url).query !== splitUrl(req.url ?? '').query) patch.params = mergeUrlRows(req.params ?? [], splitUrl(url).query);
    if (url !== req.url) patch.url = url;
  } else if (target === 'all') {
    // The query is searched once, as Params rows (decoded), not again inside the URL.
    const { base, query, hash } = splitUrl(url);
    const newBase = replace(base, 'url', { idBase: 'url' });
    const newHash = replace(hash, 'url', { idBase: 'urlHash' });
    url = newBase + (query === null ? '' : `?${query}`) + newHash;
    if (url !== req.url) patch.url = url;
  }
  if (is('query')) {
    const params = effectiveParams(req.url ?? '', req.params ?? []);
    const next = rows(params, 'params');
    if (next !== params) {
      patch.params = next;
      patch.url = rewriteUrl(url, params, next);
    }
  }
  if (is('headers')) {
    const next = rows(req.headers ?? [], 'headers');
    if (next !== req.headers && next.length) patch.headers = next;
  }
  if (is('auth')) {
    const type = req.auth?.type;
    const block = type ? req.auth[type] : null;
    if (block && typeof block === 'object') {
      const next = { ...block };
      for (const [name, value] of Object.entries(block)) {
        if (typeof value !== 'string' || AUTH_ENUM_FIELDS.test(name)) continue;
        next[name] = replace(value, `auth.${type}.${name}`, { secret: AUTH_SECRET_FIELDS[type]?.includes(name) });
      }
      if (JSON.stringify(next) !== JSON.stringify(block)) patch.auth = { ...req.auth, [type]: next };
    }
  }
  if (is('body')) {
    const body = req.body ?? {};
    const next = { ...body };
    if (body.mode === 'raw' || CONNECTIONS.includes(req.method)) {
      if (typeof body.raw === 'string') next.raw = replace(body.raw, 'body.raw');
    } else if (body.mode === 'graphql' && body.graphql) {
      next.graphql = { ...body.graphql, query: replace(body.graphql.query, 'body.graphql.query'), variables: replace(body.graphql.variables, 'body.graphql.variables') };
    } else if (body.mode === 'form-data' && body.formData) {
      next.formData = rows(body.formData, 'body.formData', (r) => r.type === 'file');
    } else if (body.mode === 'urlencoded' && body.urlencoded) {
      next.urlencoded = rows(body.urlencoded, 'body.urlencoded');
    }
    if (JSON.stringify(next) !== JSON.stringify(body)) patch.body = next;
  }
  if (is('preRequestScript')) {
    const next = replace(req.preRequestScript, 'preRequestScript');
    if (next !== (req.preRequestScript ?? '')) patch.preRequestScript = next;
  }
  if (is('testScript')) {
    const next = replace(req.testScript, 'testScript');
    if (next !== (req.testScript ?? '')) patch.testScript = next;
  }
}

/** Why the header rows of a connection request are never sent (ConnectionEditor.tsx), or null when they are. */
function headersNotSent(req: PlanRequest): string | null {
  if (req.method === 'KAFKA') return 'Kafka headers are set in the connection settings';
  if (req.method === 'SOCKETIO') return 'Socket.IO connections do not send header rows';
  if (req.method === 'WS' && req.settings?.connection?.wsAuthType !== 'headers') return 'This WebSocket does not send header rows (its authentication is not "Custom headers")';
  return null;
}

const blockOf = (auth: any) => JSON.stringify(Object.entries(auth?.[auth?.type] ?? {}).filter(([, v]) => v !== '').sort(([a], [b]) => a.localeCompare(b)));

/** Makes a structural change; returns why the request stays as it is, when it does. */
function bulkPlan(req: PlanRequest, target: Target, op: Exclude<Op, { kind: 'text' }>, take: Take, patch: Partial<PlanRequest>, destructive: Destructive): string | undefined {
  const connection = CONNECTIONS.includes(req.method);

  if (op.kind === 'setAuth') {
    if (connection) return 'Connection request';
    const type = req.auth?.type ?? 'none';
    const only = op.onlyIfType ?? [];
    if (only.length && !only.includes(type) && !(only.includes('hasCredentials') && type !== 'none' && type !== 'inherit')) return 'Auth type does not match the filter';
    // As switching the type in AuthEditor: the other stored blocks stay.
    const auth = { ...req.auth, type: op.auth.type, ...(op.auth.type === 'none' || op.auth.type === 'inherit' ? {} : { [op.auth.type]: op.auth[op.auth.type] ?? {} }) };
    if (type === auth.type && blockOf(req.auth) === blockOf(auth)) return 'Already has this value';
    if (!take({ matchId: 'auth:', field: 'auth', change: 'update', before: type, after: auth.type })) return;
    patch.auth = auth;
    if (auth.type === 'none' && type !== 'none') destructive.authRemoved++;
    return;
  }

  if (op.kind === 'clearScript' || op.kind === 'addSnippet') {
    if (connection) return 'Connection request';
    const field = target as 'preRequestScript' | 'testScript';
    const current = req[field] ?? '';
    let next = '';
    if (op.kind === 'addSnippet') {
      const trimmed = current.replace(/\s+$/, '');
      next = op.position === 'replace' || !trimmed ? op.code
        : op.position === 'start' ? `${op.code.replace(/\n+$/, '')}\n\n${current}` : `${trimmed}\n\n${op.code}`;
    }
    if (next === current) return op.kind === 'clearScript' ? 'Script is already empty' : 'Already has this script';
    if (!take({ matchId: `${field}:`, field, change: !current ? 'add' : !next ? 'remove' : 'update', before: clip(current, 500), after: clip(next, 500) })) return;
    patch[field] = next;
    if (op.kind === 'clearScript') destructive.scriptsCleared++;
    else if (op.position === 'replace' && current) destructive.scriptsReplaced++;
    return;
  }

  // ── Operations on key/value rows: query, headers, body form fields ──
  let list: any[];
  let field: string;
  if (target === 'query') {
    if (req.method === 'KAFKA') return 'A Kafka URL is a broker list';
    list = effectiveParams(req.url ?? '', req.params ?? []);
    field = 'params';
  } else if (target === 'headers') {
    const why = headersNotSent(req);
    if (why) return why;
    list = req.headers ?? [];
    field = 'headers';
  } else {
    const mode = req.body?.mode;
    if (connection || (mode !== 'form-data' && mode !== 'urlencoded')) return 'Body is not form-data / urlencoded';
    list = req.body[mode === 'form-data' ? 'formData' : 'urlencoded'] ?? [];
    field = mode === 'form-data' ? 'body.formData' : 'body.urlencoded';
  }
  const noun = target === 'query' ? 'query parameter' : target === 'headers' ? 'header' : 'field';
  const same = (key: unknown, wanted: string) => (target === 'headers' ? String(key ?? '').trim().toLowerCase() === wanted.trim().toLowerCase() : String(key ?? '') === wanted);
  const info = (row: any, rowIndex: number) => ({ matchId: `${field}:${rowIndex}`, field, rowIndex, key: String(row.key ?? ''), ...(isOff(row) ? { disabled: true as const } : {}) });
  const removed = (row: any, i: number) => take({ ...info(row, i), change: 'remove', before: clip(String(row.value ?? ''), 200), after: '' });

  let next: any[] = list;
  let why = '';
  if (op.kind === 'reset') {
    const keepSoap = target === 'headers' && !!req.settings?.schema && !op.removeSoapHeaders;
    next = list.filter((row, i) => (keepSoap && SOAP_HEADERS.includes(String(row.key ?? '').trim().toLowerCase())) || !removed(row, i));
    why = 'Nothing to reset';
    // The URL may carry a query that no row describes (?x with no key): reset removes it too.
    if (target === 'query' && !list.length && splitUrl(req.url ?? '').query !== null
      && take({ matchId: 'url:', field: 'url', change: 'remove', before: clip(splitUrl(req.url).query!, 200), after: '' })) patch.url = splitUrl(req.url).base + splitUrl(req.url).hash;
  } else if (op.kind === 'removeKey') {
    const file = list.some((row) => row.type === 'file' && same(row.key, op.key));
    next = list.filter((row, i) => row.type === 'file' || !same(row.key, op.key) || !removed(row, i));
    why = file ? 'File field' : `No matching ${noun}`;
  } else {
    const found = list.filter((row) => same(row.key, op.key));
    next = list.map((row, i) => {
      if (row.type === 'file' || !same(row.key, op.key) || String(row.value ?? '') === op.value) return row;
      return take({ ...info(row, i), change: 'update', before: clip(String(row.value ?? ''), 200), after: clip(op.value, 200) }) ? { ...row, value: op.value } : row;
    });
    why = !found.length ? `No matching ${noun}` : found.every((row) => row.type === 'file') ? 'File field' : 'Already has this value';
    if (!found.length && op.mode === 'orCreate' && take({ matchId: `${field}:new`, field, key: op.key, change: 'add', before: '', after: clip(op.value, 200) })) {
      next = [...next, { key: op.key, value: op.value, enabled: true, description: '', ...(field === 'body.formData' ? { type: 'text' } : {}) }];
    }
  }

  const changed = next.length !== list.length || next.some((row, i) => row !== list[i]);
  if (!changed) return patch.url !== undefined ? undefined : why;
  const deleted = Math.max(0, list.length - next.length);
  if (target === 'headers') { patch.headers = next; destructive.headersDeleted += deleted; }
  else if (target === 'body') patch.body = { ...req.body, [field.slice('body.'.length)]: next };
  else {
    patch.params = next;
    destructive.paramsDeleted += deleted;
    const url = req.url ?? '';
    if (op.kind === 'reset') patch.url = splitUrl(url).base + splitUrl(url).hash;
    else if (op.kind === 'removeKey') {
      const kept = new Set(next);
      patch.url = rewriteUrl(url, list, list.map((row) => (kept.has(row) ? row : null)));
    } else patch.url = rewriteUrl(url, list, next.slice(0, list.length), next.slice(list.length));
  }
  return;
}

/** The {{names}} the operation writes into requests (dynamic {{$x}} names are never reported). */
export function insertedVariables(op: Op): string[] {
  const text = op.kind === 'text' ? op.replace : op.kind === 'addOrSet' ? `${op.key}\n${op.value}` : op.kind === 'addSnippet' ? op.code
    : op.kind === 'setAuth' ? JSON.stringify(op.auth[op.auth.type] ?? {}) : '';
  return [...new Set([...text.matchAll(/\{\{([^{}]+)\}\}/g)].map((m) => m[1].trim()).filter((n) => n && !n.includes('$')))];
}

export const operationFits = (target: Target, op: Op): boolean => {
  if (op.kind === 'text') return true;
  if (op.kind === 'setAuth') return target === 'auth';
  if (op.kind === 'clearScript' || op.kind === 'addSnippet') return target === 'preRequestScript' || target === 'testScript';
  if (op.kind === 'reset') return target === 'query' || target === 'headers';
  return target === 'query' || target === 'headers' || target === 'body';
};

// ───────────────────────── preview cache ─────────────────────────

export interface CachedFindReplace {
  id: string; userId: string; collectionId: string; folderId: string | null; target: Target; op: Op;
  /** The requests that would change and the version each had. */
  versions: Map<string, number>;
  /** Scanning stopped at the cap: the preview does not list everything, so it cannot be applied as a whole. */
  truncated?: boolean;
  expires: number;
}
const PREVIEW_TTL_MS = 10 * 60 * 1000;
const MAX_PREVIEWS = 20;
const previews = new Map<string, CachedFindReplace>();

export function cacheFindReplace(p: Omit<CachedFindReplace, 'id' | 'expires'>): CachedFindReplace {
  const now = Date.now();
  // A new preview by the same user on the same collection replaces the earlier one.
  for (const [k, v] of previews) if (v.expires < now || (v.userId === p.userId && v.collectionId === p.collectionId)) previews.delete(k);
  while (previews.size >= MAX_PREVIEWS) previews.delete(previews.keys().next().value as string);
  const entry = { ...p, id: randomUUID(), expires: now + PREVIEW_TTL_MS };
  previews.set(entry.id, entry);
  return entry;
}

/** Takes the preview out of the cache: one apply per preview, so a double click cannot replace twice. */
export function takeFindReplace(id: string, collectionId: string, userId: string): CachedFindReplace | null {
  const p = previews.get(id);
  if (!p || p.collectionId !== collectionId || p.userId !== userId || p.expires < Date.now()) return null;
  previews.delete(id);
  return p;
}
