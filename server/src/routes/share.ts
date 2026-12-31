import { validate } from '../middleware/validate';
import * as schemas from '../schemas/share.schemas';
import { Router, Request, Response } from 'express';
import { SqlSharedLink, SqlCollection, SqlWorkspace, SqlRequest, SqlFolder, SqlRequestSnapshot } from '../db/sql-models';
import crypto from 'crypto';
import { z } from 'zod';
import { Op, literal, fn, col } from 'sequelize';
import { sealValue } from '../utils/fieldSecrets';
import { EnvironmentRepository, type IEnvironmentRecord } from '../repositories/EnvironmentRepository';
import { authenticate, AuthRequest } from '../middleware/auth';
import { getUserWorkspaceRole, canSave } from '../middleware/rbac';
import { type AccessCollection, atLeast, canReadEnvironment, effectiveRole, emitCollection, emitEnvironment, emitToCollection, forClient, roleOnCollection } from '../utils/collectionAccess';
import { UserRepository } from '../repositories/UserRepository';
import { RequestRepository, type IRequestRecord } from '../repositories/RequestRepository';
import { CollectionRepository } from '../repositories/CollectionRepository';
import { FolderRepository } from '../repositories/FolderRepository';
import { SnapshotRepository, maskResponseHeaders, maskRequest, maskSecretText, type ISnapshotSummary, type ISnapshotRecord } from '../repositories/SnapshotRepository';
import { emitToWorkspace } from '../socketUtils';
import { logAudit } from '../repositories/AuditLogRepository';
import { counters, rateLimit } from '../middleware/rateLimit';
import { getJwtSecret } from '../utils/secrets';
import { getServerSettings } from '../repositories/SystemConfigRepository';

const router = Router();
const shareGetLimiter = rateLimit({ name: 'share-get', windowMs: 15 * 60 * 1000, max: () => getServerSettings().rateLimit.shareMax, message: 'Too many requests' });

// Ids are short hex strings; anything else (NUL bytes, quotes, a 1000-char id)
// cannot exist, so answer 404 without ever reaching the database.
// 20 base64url characters = 120 random bits. Older 12-character ids (48 bits) are no longer served.
const SHORT_ID_RE = /^[A-Za-z0-9_-]{20}$/;

// Secrets people paste into URLs: ?access_token=..., ?api_key=..., user:pass@host.
const SENSITIVE_QUERY_RE = /auth|token|key|secret|cookie|pass|signature|credential|session/i;
/** What a removed value becomes: nothing on a share link; a {{name}} to fill in, in the documentation file (DOCS-HTML). */
type Fill = (key: string) => string;
const BLANK: Fill = () => '';
const PLACEHOLDER: Fill = (key) => `{{${key.replace(/[{}\s]/g, '') || 'value'}}}`;

function sanitizeSharedUrl(url: string, fill: Fill = BLANK): string {
  if (!url) return url;
  const [base, ...rest] = url.split('?');
  const cleanBase = base.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@?#]*@/i, '$1');
  if (rest.length === 0) return cleanBase;
  const [query, ...hash] = rest.join('?').split('#');
  const kept = query.split('&').map(pair => {
    const eq = pair.indexOf('=');
    const key = eq === -1 ? pair : pair.slice(0, eq);
    let decoded = key;
    try { decoded = decodeURIComponent(key); } catch { /* keep raw */ }
    // A {{variable}} placeholder is not a secret; a literal value is.
    const isPlaceholder = eq !== -1 && /^(\{\{[^{}]+\}\}|%7B%7B.*%7D%7D)$/i.test(pair.slice(eq + 1));
    return SENSITIVE_QUERY_RE.test(decoded) && eq !== -1 && !isPlaceholder ? `${key}=${fill(decoded)}` : pair;
  }).join('&');
  return cleanBase + '?' + kept + (hash.length ? '#' + hash.join('#') : '');
}

// A value that is only {{placeholders}} (optionally behind an auth scheme word) carries no secret: the recipient
// supplies what the placeholder stands for. A literal value in a secret-looking field is never shared.
const PLACEHOLDER_RE = /\{\{[^{}]+\}\}/;
function placeholderOnly(v: unknown): boolean {
  if (typeof v !== 'string' || !PLACEHOLDER_RE.test(v)) return false;
  return /^[\s:;,/._-]*(?:(?:bearer|basic|token|digest)\s+[\s:;,/._-]*)?$/i.test(v.replace(/\{\{[^{}]+\}\}/g, ''));
}
const SENSITIVE_HEADER_RE = /auth|token|key|secret|cookie|pass/i;

// Payment card data: a card code by its key, a card number by its value (13-19 digits passing the Luhn check).
const CARD_KEY_RE = /cvv|cvc|cvn|cid\b/i;
function isCardNumber(v: unknown): boolean {
  if (typeof v !== 'string' && typeof v !== 'number') return false;
  const raw = String(v).trim();
  if (!/^\d[\d -]{11,22}\d$/.test(raw)) return false;
  const d = raw.replace(/[ -]/g, '');
  if (d.length < 13 || d.length > 19) return false;
  let sum = 0;
  for (let i = 0; i < d.length; i++) {
    let n = Number(d[d.length - 1 - i]);
    if (i % 2) { n *= 2; if (n > 9) n -= 9; }
    sum += n;
  }
  return sum % 10 === 0;
}
const cardSecret = (key: string, v: unknown) => !placeholderOnly(v) && ((CARD_KEY_RE.test(key) && v !== '' && v != null) || isCardNumber(v));

type Item = { key?: string; value?: unknown; enabled?: boolean; type?: string; description?: unknown };
/** Enabled key/value rows with a literal value blanked when its key looks secret. Files are never shared. */
function safeItems(items: unknown, sensitive: RegExp, fill: Fill = BLANK): { key: string; value: string; enabled: true; description?: string }[] {
  if (!Array.isArray(items)) return [];
  return (items as Item[])
    .filter(i => i && typeof i.key === 'string' && i.enabled !== false && i.type !== 'file')
    .map(i => {
      const value = i.value == null ? '' : String(i.value);
      const description = typeof i.description === 'string' && i.description ? { description: i.description } : {};
      return { key: i.key as string, value: (sensitive.test(i.key as string) && value && !placeholderOnly(value)) || cardSecret(i.key as string, value) ? fill(i.key as string) : value, enabled: true as const, ...description };
    });
}

// Raw JSON bodies: blank string values whose key looks secret, unless the value is a {{placeholder}}.
function blankSecretJson(node: any, fill: Fill = BLANK, parent = 'value'): any {
  if (Array.isArray(node)) return node.map(v => (isCardNumber(v) ? fill(parent) : blankSecretJson(v, fill, parent)));
  if (node && typeof node === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node)) {
      out[k] = cardSecret(k, v) ? fill(k) : typeof v === 'string' ? (SENSITIVE_QUERY_RE.test(k) && v && !placeholderOnly(v) ? fill(k) : v) : blankSecretJson(v, fill, k);
    }
    return out;
  }
  return node;
}

// A body that is not only JSON can still spell out a credential (XML, SOAP headers, plain text, a form line).
const FORM_LINE_RE = /^[\w.%+~-]+=[^&\s<>]*(&[\w.%+~-]+=[^&\s<>]*)*$/;
function safeText(text: string, fill: Fill = BLANK): string {
  if (FORM_LINE_RE.test(text)) return sanitizeSharedUrl('?' + text, fill).slice(1);
  return maskSecretText(text, fill('value'));
}

function safeVariables(text: string, fill: Fill): string {
  try {
    const parsed = JSON.parse(text);
    const clean = blankSecretJson(parsed, fill);
    return JSON.stringify(clean) === JSON.stringify(parsed) ? text : JSON.stringify(clean, null, 2);
  } catch { return safeText(text, fill); }
}

function safeBody(body: any, fill: Fill = BLANK) {
  if (!body || typeof body !== 'object' || !body.mode || body.mode === 'none' || body.mode === 'binary') return { mode: 'none' };
  const out: Record<string, unknown> = { mode: body.mode };
  if (typeof body.raw === 'string') {
    let raw = body.raw;
    try { raw = JSON.stringify(blankSecretJson(JSON.parse(raw), fill), null, 2); } catch { raw = safeText(raw, fill); }
    out.raw = raw;
  }
  if (body.rawLanguage) out.rawLanguage = body.rawLanguage;
  if (Array.isArray(body.urlencoded)) out.urlencoded = safeItems(body.urlencoded, SENSITIVE_QUERY_RE, fill);
  // Attached files never travel through a share link, and neither do their names: a file row is listed (its key, its
  // size, and the variable it is sent from) and shown as "File · Not shared"; the page never sends it.
  if (Array.isArray(body.formData)) {
    out.formData = body.formData.filter((i: any) => i && typeof i.key === 'string' && i.enabled !== false).flatMap((i: any) => (i.type === 'file'
      ? [{ key: i.key, enabled: true, type: 'file', ...(typeof i.var === 'string' ? { var: i.var } : {}), ...(typeof i.size === 'number' ? { size: i.size } : {}) }]
      : safeItems([i], SENSITIVE_QUERY_RE, fill)));
  }
  if (body.graphql && typeof body.graphql === 'object') out.graphql = { query: String(body.graphql.query ?? ''), variables: safeVariables(String(body.graphql.variables ?? ''), fill) };
  return out;
}

// Auth fields travel only as {{placeholders}} (so a recipient can fill the token in); the header or query name of an API key is not a secret.
function safeAuth(auth: any) {
  const type = auth?.type || 'none';
  const out: Record<string, unknown> = { type };
  for (const kind of ['bearer', 'basic', 'apikey'] as const) {
    if (type !== kind || !auth[kind] || typeof auth[kind] !== 'object') continue;
    const fields: Record<string, string> = {};
    for (const [k, v] of Object.entries(auth[kind])) {
      if (typeof v !== 'string') continue;
      if (kind === 'apikey' && (k === 'key' || k === 'in')) fields[k] = v;
      else if (placeholderOnly(v)) fields[k] = v;
    }
    if (Object.keys(fields).length) out[kind] = fields;
  }
  if (type === 'wsse' && auth.wsse && typeof auth.wsse === 'object') {
    const { username, password, passwordType, nonce, timestamp, ttl } = auth.wsse;
    out.wsse = {
      username: typeof username === 'string' && placeholderOnly(username) ? username : '',
      password: typeof password === 'string' && placeholderOnly(password) ? password : '',
      passwordType: passwordType === 'digest' ? 'digest' : 'text',
      nonce: nonce !== false, timestamp: timestamp === true,
      ...(typeof ttl === 'string' && /^\d{1,5}$/.test(ttl) ? { ttl } : {}),
    };
  }
  return out;
}

/**
 * EXPLORE-R2-SHARE-AUTH: a request set to "Inherit auth from parent" has nothing to inherit from on the public page or
 * in a copy (folders and the collection travel without auth). Its folder's or collection's auth is used instead
 * (placeholders only, by safeAuth), and `authFrom` says where it came from.
 */
function withInheritedAuth<T extends { auth?: any; folderId?: string | null }>(r: T, folders: Array<{ id: string; parentFolderId?: string | null; auth?: any }>, collection: { auth?: any }): T & { authFrom?: 'folder' | 'collection' } {
  if (r.auth?.type !== 'inherit') return r;
  // A raw row holds auth as JSON text.
  const authOf = (x: any) => { try { return typeof x === 'string' ? JSON.parse(x) : x; } catch { return null; } };
  folders = folders.map(f => ({ ...f, auth: authOf(f.auth) }));
  collection = { auth: authOf(collection.auth) };
  const byId = new Map(folders.map(f => [String(f.id), f]));
  let found: any = null; let from: 'folder' | 'collection' = 'collection';
  for (let f = r.folderId != null ? byId.get(String(r.folderId)) : undefined, n = 0; f && n < 100; f = f.parentFolderId != null ? byId.get(String(f.parentFolderId)) : undefined, n++) {
    if (f.auth && f.auth.type !== 'inherit') { found = f.auth; from = 'folder'; break; }
  }
  if (!found && collection.auth && collection.auth.type !== 'inherit') found = collection.auth;
  if (!found || found.type === 'none') return { ...r, auth: { type: 'none' } };
  return { ...r, auth: found, authFrom: from };
}

// What an anonymous viewer (and a fork made from the link) gets of a request.
function toSafeRequest(r: IRequestRecord, fill: Fill = BLANK) {
  return {
    name: r.name,
    method: r.method,
    url: sanitizeSharedUrl(r.url, fill),
    description: r.description,
    headers: r.headers?.filter(h => !SENSITIVE_HEADER_RE.test(h.key ?? '') || placeholderOnly(h.value)),
    params: safeItems(r.params, SENSITIVE_QUERY_RE, fill),
    body: safeBody(r.body, fill),
    auth: safeAuth(r.auth),
    ...((r as any).authFrom ? { authFrom: (r as any).authFrom } : {}),
  };
}

/** Names of the {{variables}} a set of safe requests uses (dynamic {{$x}} names excluded), for the recipient's "values needed" list. */
function usedVariableNames(requests: unknown[]): string[] {
  const names = new Set<string>();
  for (const m of JSON.stringify(requests).matchAll(/\{\{([^{}]+)\}\}/g)) {
    const name = m[1].trim();
    if (name && !name.startsWith('$')) names.add(name);
  }
  return [...names].sort();
}

/** The creator's display name, for the recipient's "Shared by" line (null when the creator chose to hide it). */
async function creatorName(link: SqlSharedLink): Promise<string | null> {
  const u: any = await UserRepository.findById(String(link.createdBy)).catch(() => null);
  return u ? (u.name || null) : null;
}

// One message for every reason a link does not work, so nobody can tell an expired link from one that never existed.
const GONE = 'Link not found or expired';

/** A link stops working when the person who made it can no longer edit the collection's workspace (removed, demoted, deleted). */
async function creatorStillEditor(link: SqlSharedLink, collection: AccessCollection): Promise<boolean> {
  const creator = await UserRepository.findById(String(link.createdBy)).catch(() => null);
  if (!creator) return false;
  if (creator.isSuperAdmin) return true;
  const role = await getUserWorkspaceRole(String(link.createdBy), String(collection.workspaceId));
  if (role === 'owner' || role === 'editor') return true;
  // Same rule as shareManager: a Can edit grant counts, except for a limited member.
  return role !== 'limited' && atLeast(effectiveRole(String(link.createdBy), role, collection), 'editor');
}

/** The live link for a short id, or null for unknown, expired and creator-lost-access links alike. */
async function findLiveLink(shortId: string) {
  if (!SHORT_ID_RE.test(shortId)) return null;
  const link = await SqlSharedLink.findOne({ where: { shortId } });
  if (!link || (link.expiresAt && link.expiresAt < new Date())) return null;
  const collection = await SqlCollection.findByPk(link.collectionId, { raw: true });
  if (!collection) return null;
  if (!(await creatorStillEditor(link, collection as any))) return null;
  return { link, collection };
}

// Throttled per link and per client IP on top of the per-IP limit: one visitor's wrong codes or refreshes must not use up
// the budget of everyone else who opens the same link (R6-CODE-LIMITER).
const shareLinkLimiter = rateLimit({ name: 'share-link', windowMs: 15 * 60 * 1000, max: 600, message: 'Too many requests for this link', keyBy: (req) => 'link:' + String(req.params.shortId) + ':ip:' + (req.ip ?? 'unknown') });

// accessCount / lastAccessedAt: at most one write per link per minute per process, so a popular link
// does not turn every GET into a database write.
const lastCounted = new Map<string, number>();
function noteAccess(linkId: string) {
  const now = Date.now();
  if (now - (lastCounted.get(linkId) ?? 0) < 60_000) return;
  lastCounted.set(linkId, now);
  if (lastCounted.size > 5000) for (const [k, t] of lastCounted) if (now - t > 60_000) lastCounted.delete(k);
  SqlSharedLink.increment('accessCount', { by: 1, where: { id: linkId } })
    .then(() => SqlSharedLink.update({ lastAccessedAt: new Date() }, { where: { id: linkId } }))
    .catch(() => { /* a counter must never fail the request */ });
}

/** What a list says about a link: names and counts, never values. */
function linkRow(l: SqlSharedLink, extra: Record<string, unknown>, used: string[] = []) {
  return {
    shortId: l.shortId,
    url: '/share/' + l.shortId,
    expiresAt: l.expiresAt,
    createdAt: l.createdAt,
    label: l.label,
    showName: l.showName !== false,
    envMode: l.envMode || 'none',
    environmentName: l.sourceEnvironmentName,
    ...variableSummary(linkVariables(l), used),
    accessCount: Number(l.accessCount) || 0,
    lastAccessedAt: l.lastAccessedAt,
    hasCode: !!l.codeHash,
    // Wrong codes block only the visitor who sent them (R4-LINK-LOCK); a link is never locked for everyone.
    locked: false,
    failedAttempts: Number(l.codeAttempts) || 0,
    ...extra,
  };
}

// Every active link the signed-in user made, across workspaces (before /:shortId so "mine" is not read as an id).
router.get('/mine', authenticate, async (req: AuthRequest, res: Response) => {
  const links = await SqlSharedLink.findAll({
    where: { createdBy: String(req.user!._id), expiresAt: { [Op.gte]: new Date() } },
    order: [['createdAt', 'DESC']], limit: 200,
  });
  const cols = new Map<string, any>();
  const wss = new Map<string, any>();
  const out = [];
  const useds = new Map<string, string[]>();
  for (const l of links) {
    if (!useds.has(l.collectionId)) useds.set(l.collectionId, await usedNamesOf(l.collectionId).catch(() => []));
    if (!cols.has(l.collectionId)) cols.set(l.collectionId, await SqlCollection.findByPk(l.collectionId, { raw: true }));
    if (!wss.has(l.workspaceId)) wss.set(l.workspaceId, await SqlWorkspace.findByPk(l.workspaceId, { attributes: ['id', 'name'], raw: true }));
    const col = cols.get(l.collectionId);
    // Removed from the workspace (or the collection): the row would show their current names, so it is not listed.
    if (!req.user!.isSuperAdmin && !(col ? await roleOnCollection(req.user, col) : await getUserWorkspaceRole(String(req.user!._id), String(l.workspaceId)))) continue;
    const inactive = !col || !(await creatorStillEditor(l, col));
    // Restricted out of the collection (or set to Can view): the link is no longer theirs to manage, so not listed.
    if (!inactive && !atLeast(await roleOnCollection(req.user, col), 'editor')) continue;
    out.push(linkRow(l, {
      collectionId: l.collectionId,
      collectionName: col?.name ?? null,
      workspaceId: l.workspaceId,
      workspaceName: wss.get(l.workspaceId)?.name ?? null,
      inactive,
      canRevoke: true,
    }, useds.get(l.collectionId)));
  }
  return res.json(out);
});


// ---- Access code ----------------------------------------------------------------------------
const MAX_CODE_ATTEMPTS = 3;

/**
 * Wrong access codes block per visitor, never per link: one holder of the URL must not be able to lock every partner
 * out (R4-LINK-LOCK). A visitor is the IP (per link): the browser's x-share-client header is chosen by the client, so it
 * is not trusted (R5-SHARE-CODE-BYPASS). After MAX_CODE_ATTEMPTS misses the IP waits a minute, doubling on every
 * further round (at most an hour).
 *
 * Many addresses together are slowed per link: after LINK_FREE_FAILS wrong codes in an hour the link checks one code
 * per interval, 1 s growing to LINK_MAX_GAP_MS. Never a lock: it ends with the hour, and entered codes keep working.
 *
 * Counts live in `counters`: Redis when configured, else this process.
 */
const BLOCK_BASE_MS = 60_000;
const BLOCK_MAX_MS = 60 * 60_000;
const GUARD_TTL_MS = 24 * 60 * 60_000;
const LINK_FREE_FAILS = 30;
const LINK_WINDOW_MS = 60 * 60_000;
const LINK_MAX_GAP_MS = 10_000;
const epochKey = (linkId: unknown) => `code-epoch:${linkId}`;
const codeKeys = async (linkId: unknown, req: Request) => {
  // The owner lifts every visitor's wait by moving the link to a new epoch; older keys expire before the epoch does.
  const v = `${linkId}|${await counters.get(epochKey(linkId))}|ip:${req.ip ?? 'unknown'}`;
  return { fails: `code-fails:${v}`, block: `code-block:${v}`, rounds: `code-rounds:${v}`, link: `code-link:${linkId}`, gap: `code-gap:${linkId}` };
};
const TOKEN_MAX_MS = 12 * 60 * 60 * 1000;

function hashCode(code: string): string {
  const salt = crypto.randomBytes(16);
  return 's1$' + salt.toString('hex') + '$' + crypto.scryptSync(code, salt, 32).toString('hex');
}
function codeMatches(code: string, stored: string): boolean {
  const [v, salt, hash] = stored.split('$');
  if (v !== 's1' || !salt || !hash) return false;
  const a = crypto.scryptSync(code, Buffer.from(salt, 'hex'), 32);
  const b = Buffer.from(hash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function randomCode(): string { return String(crypto.randomInt(0, 1_000_000)).padStart(6, '0'); }

/** Signed, short-lived proof that someone entered the code. Bound to the link and to the current code (a new code voids it). */
function signAccessToken(link: SqlSharedLink): string | null {
  const secret = getJwtSecret();
  if (!secret || !link.codeHash) return null;
  const exp = Math.min(Date.now() + TOKEN_MAX_MS, link.expiresAt ? link.expiresAt.getTime() : Infinity);
  const body = Buffer.from(JSON.stringify({ s: link.shortId, c: link.codeHash.slice(-12), e: exp })).toString('base64url');
  return body + '.' + crypto.createHmac('sha256', secret).update('share-access:' + body).digest('base64url');
}
function accessTokenValid(link: SqlSharedLink, token: unknown): boolean {
  const secret = getJwtSecret();
  if (!secret || typeof token !== 'string' || !link.codeHash) return false;
  const [body, sig] = token.split('.');
  if (!body || !sig) return false;
  const want = crypto.createHmac('sha256', secret).update('share-access:' + body).digest();
  const got = Buffer.from(sig, 'base64url');
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return false;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString());
    return p.s === link.shortId && p.c === link.codeHash.slice(-12) && Number(p.e) > Date.now();
  } catch { return false; }
}
/** True when the link needs no code, or the request carries a valid token and the link is not locked. */
function codeSatisfied(link: SqlSharedLink, req: Request): boolean {
  if (!link.codeHash) return true;
  return accessTokenValid(link, req.get('x-share-token'));
}
/** The code gate as this visitor sees it: their own tries, and how long they must wait after too many wrong codes. */
async function codeState(link: SqlSharedLink, req: Request) {
  const k = await codeKeys(link.id, req);
  const used = Math.min(MAX_CODE_ATTEMPTS, await counters.get(k.fails));
  const waitMs = await counters.ttl(k.block);
  return {
    requiresCode: !!link.codeHash,
    locked: false,
    attemptsLeft: MAX_CODE_ATTEMPTS - used,
    attemptsUsed: used,
    maxAttempts: MAX_CODE_ATTEMPTS,
    ...(waitMs ? { blocked: true, retryAfterSec: Math.ceil(waitMs / 1000) } : {}),
  };
}
const waitMessage = (sec: number) => `Too many wrong codes from this network. Try again in ${sec < 60 ? `${sec} second${sec === 1 ? '' : 's'}` : `${Math.ceil(sec / 60)} minute${Math.ceil(sec / 60) === 1 ? '' : 's'}`}.`;

/** A stable per-request handle for the recipient's tab (where edits are kept): not the id, not traceable, different for every link. */
function requestKey(linkId: unknown, requestId: unknown): string {
  return crypto.createHmac('sha256', getJwtSecret() || 'share').update(`share-request:${linkId}:${requestId}`).digest('base64url').slice(0, 12);
}

/** The per-link handle of a saved response (no internal id leaves the server). */
function snapshotKey(linkId: unknown, snapshotId: unknown): string {
  return crypto.createHmac('sha256', getJwtSecret() || 'share').update(`share-snapshot:${linkId}:${snapshotId}`).digest('base64url').slice(0, 16);
}

/** What a share page lists of a saved response: no ids, no author. */
function safeSnapshotSummary(linkId: unknown, s: ISnapshotSummary) {
  return {
    key: snapshotKey(linkId, s.id), name: s.name, description: s.description, status: s.status, statusText: s.statusText,
    isSample: s.isSample, bodyTruncated: s.bodyTruncated, binary: s.binary, responseTime: s.responseTime, responseSize: s.responseSize, createdAt: s.createdAt,
  };
}

/**
 * A saved response read-only: its request through the same filter as the shared requests (and the snapshot mask, even
 * when the snapshot kept its secrets), credential response headers and body values masked. No resolved URL: it holds
 * the saver's environment values (internal hosts), which the link does not share.
 */
function safeSnapshot(linkId: unknown, s: ISnapshotRecord) {
  const { resolvedUrl: _r, ...request } = maskRequest(s.request);
  const q = toSafeRequest({ ...(request as any), name: '', description: '' });
  return {
    ...safeSnapshotSummary(linkId, s),
    request: { method: q.method, url: q.url, headers: q.headers, params: q.params, body: q.body, auth: q.auth },
    response: { status: s.response.status, statusText: s.response.statusText, headers: maskResponseHeaders(s.response.headers), body: s.response.body == null ? s.response.body : maskSecretText(s.response.body), responseTime: s.response.responseTime, size: s.response.size, bodyTruncated: s.response.bodyTruncated, binary: s.response.binary },
  };
}

router.get('/:shortId/snapshots/:key', shareGetLimiter, shareLinkLimiter, async (req: Request, res: Response) => {
  res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex' });
  const found = await findLiveLink(String(req.params.shortId));
  if (!found) return res.status(404).json({ message: GONE });
  if (!codeSatisfied(found.link, req)) return res.status(403).json({ message: 'Access code required', ...codeState(found.link, req) });
  const hit = (await SnapshotRepository.listSummariesByCollection(String(found.collection.id))).find((s) => snapshotKey(found.link.id, s.id) === req.params.key);
  const rec = hit ? await SnapshotRepository.findById(hit.id) : null;
  if (!rec) return res.status(404).json({ message: 'Saved response not found' });
  return res.json(safeSnapshot(found.link.id, rec));
});

/** The page's view of a collection through a link: exactly what GET /:shortId returns, minus the code state. */
async function buildPublicView(link: SqlSharedLink, collection: any) {
  const servers = linkServers(link);
  const rawRequests = await RequestRepository.findByCollection(String(collection.id));
  // Folders are exposed by position only (no internal ids, no auth or scripts),
  // so the page can group requests the way the sidebar does (UX-023).
  const rawFolders = await FolderRepository.findByCollection(String(collection.id));
  const folderIndex = new Map(rawFolders.map((f, i) => [f.id, i]));
  const folders = rawFolders.map((f, i) => ({
    key: i,
    name: f.name,
    parent: f.parentFolderId != null ? (folderIndex.get(f.parentFolderId) ?? null) : null,
    order: f.order ?? 0,
    // Only when it has one, so the version of a link whose folders have none stays what it was.
    ...(f.description ? { description: f.description } : {}),
  }));
  // Saved responses are listed read-only under their request; the page reads one at a time (GET /:shortId/snapshots/:key).
  const snapshots = await SnapshotRepository.listSummariesByCollection(String(collection.id));
  // The collection's auth with its sealed values opened (a raw row holds them sealed), for requests that inherit it.
  const authHolder = (await CollectionRepository.findById(String(collection.id))) ?? {};
  const safeRequests = rawRequests.map(r => ({
    key: requestKey(link.id, r.id),
    ...toSafeRequest(withInheritedAuth(r, rawFolders as any, authHolder)),
    folder: r.folderId != null ? (folderIndex.get(r.folderId) ?? null) : null,
    order: r.order ?? 0,
    snapshots: snapshots.filter(sn => sn.requestId === r.id).map(sn => safeSnapshotSummary(link.id, sn)),
  }));
  const usedNames = usedVariableNames(safeRequests.map(({ snapshots: _s, ...r }) => r));
  return {
    collection: {
      name: collection.name,
      description: collection.description
    },
    folders,
    requests: safeRequests,
    note: link.label || null,
    sharedBy: link.showName === false ? null : await creatorName(link),
    // A secret no request of the link uses is not sent at all (R5-SHARE-SECRET-PAYLOAD): the page only shows it as hidden.
    variables: linkVariables(link).map(v => ({ key: v.key, value: v.secret && !usedNames.includes(v.key) ? null : v.value ?? null, secret: !!v.secret, ...(v.notShared ? { file: v.file, notShared: true } : {}) })),
    usedVariables: usedNames,
    // The environment the values were copied from: a copy of the link names its environment after it (R5-SHARE-COPY-ENVNAME).
    ...(link.sourceEnvironmentName ? { environmentName: link.sourceEnvironmentName } : {}),
    expiresAt: link.expiresAt,
    // Only on a link that has servers, so the version of every older link stays what it was.
    ...(servers ? { servers: servers.items, hostVariable: servers.hostVariable } : {}),
  };
}

/** The version of a view: a hash of what the visitor sees, so a hidden secret edit leaves it the same. */
const viewVersion = (view: unknown) => crypto.createHash('sha256').update(JSON.stringify(view)).digest('base64url').slice(0, 22);

/**
 * A cheap stamp of everything the view is built from (no trash filter needed: deleting removes the rows). Same stamp,
 * same view, so the memo skips building and hashing it. Keyed by link: the request keys differ per link.
 */
async function viewStamp(link: SqlSharedLink, collection: any): Promise<{ stamp: string; latest: number }> {
  // Not findOne: its LIMIT makes Sequelize order by id on SQL Server, which an aggregate cannot.
  const agg = async (M: any) => (await M.findAll({ where: { collectionId: collection.id }, attributes: [[fn('COUNT', col('id')), 'n'], [fn('MAX', col('updatedAt')), 'u']], raw: true }))[0];
  const [r, f, s] = await Promise.all([agg(SqlRequest), agg(SqlFolder), agg(SqlRequestSnapshot)]);
  const latest = Math.max(0, ...[collection.updatedAt, r?.u, f?.u, s?.u].map((d: any) => (d ? new Date(d).getTime() || 0 : 0)));
  return { stamp: JSON.stringify([collection.updatedAt, link.showName, r, f, s]), latest };
}
const versionMemo = new Map<string, { stamp: string; v: string; at: number }>();
async function currentVersion(link: SqlSharedLink, collection: any): Promise<string> {
  const { stamp, latest } = await viewStamp(link, collection);
  const hit = versionMemo.get(link.id);
  // A database that keeps whole seconds gives an edit in the same second the same stamp: trust the memo only when it
  // was made at least a second after the latest change.
  if (hit && hit.stamp === stamp && hit.at - latest >= 1000) return hit.v;
  const v = viewVersion(await buildPublicView(link, collection));
  versionMemo.delete(link.id);
  versionMemo.set(link.id, { stamp, v, at: Date.now() });
  if (versionMemo.size > 1000) versionMemo.delete(versionMemo.keys().next().value as string);
  return v;
}

// The open page polls every 30 s: its own budget, so polling never eats into share-get (page loads, unlock).
const sharePollLimiter = rateLimit({ name: 'share-poll', windowMs: 15 * 60 * 1000, max: 240, message: 'Too many requests', keyBy: (req) => 'ip:' + (req.ip ?? 'unknown') + ':' + String(req.params.shortId) });
const sharePollLinkLimiter = rateLimit({ name: 'share-poll-link', windowMs: 15 * 60 * 1000, max: 6000, message: 'Too many requests for this link', keyBy: (req) => 'link:' + String(req.params.shortId) });

/** Has the shared view changed? Every poll checks the link is still live and the code still satisfied. */
router.get('/:shortId/version', sharePollLimiter, sharePollLinkLimiter, async (req: Request, res: Response) => {
  res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex' });
  const found = await findLiveLink(String(req.params.shortId));
  if (!found) return res.status(404).json({ message: GONE });
  if (!codeSatisfied(found.link, req)) return res.status(403).json({ message: 'Access code required', ...codeState(found.link, req) });
  return res.json({ v: await currentVersion(found.link, found.collection), pollAfterMs: 30_000 });
});

router.get('/:shortId', shareGetLimiter, shareLinkLimiter, async (req: Request, res: Response) => {
  // The body can hold variable values: nothing may cache it, index it, or leak the id in a Referer.
  res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex' });
  const found = await findLiveLink(String(req.params.shortId));
  if (!found) return res.status(404).json({ message: GONE });
  const { link, collection } = found;
  // Without the code, the page learns only that one is needed (and whether the link is locked), never the collection.
  // R5-SHARE-GATE: the gate says whose collection it is (its name and, when the creator shows theirs, who shared it), nothing more.
  if (!codeSatisfied(link, req)) return res.json({ ...(await codeState(link, req)), collectionName: collection.name, sharedBy: link.showName === false ? null : await creatorName(link) });

  const view = await buildPublicView(link, collection);
  noteAccess(link.id);
  // "Updated <when>": the collection's last visible change time is not sent (it would date hidden edits); the page shows
  // when it last saw the version change.
  return res.json({ ...view, version: viewVersion(view), requiresCode: false });
});

router.post('/:shortId/unlock', shareGetLimiter, shareLinkLimiter, validate(schemas.unlockShareSchema), async (req: Request, res: Response) => {
  res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex' });
  const found = await findLiveLink(String(req.params.shortId));
  if (!found) return res.status(404).json({ message: GONE });
  const { link } = found;
  if (!link.codeHash) return res.json({ requiresCode: false });
  const k = await codeKeys(link.id, req);
  const refuse = async (waitMs: number, message = waitMessage(Math.ceil(waitMs / 1000))) =>
    res.status(429).set('Retry-After', String(Math.ceil(waitMs / 1000))).json({ message, ...(await codeState(link, req)), blocked: true, retryAfterSec: Math.ceil(waitMs / 1000) });
  const blockedMs = await counters.ttl(k.block);
  if (blockedMs) return refuse(blockedMs);
  // The try is counted before the code is checked, so a burst gets no more checks than one after another.
  const linkFails = await counters.incr(k.link, LINK_WINDOW_MS);
  if (linkFails > LINK_FREE_FAILS) {
    const gap = Math.min(1000 * 2 ** Math.floor((linkFails - LINK_FREE_FAILS - 1) / LINK_FREE_FAILS), LINK_MAX_GAP_MS);
    if (!(await counters.take(k.gap, gap))) {
      await counters.decr(k.link);
      const waitMs = (await counters.ttl(k.gap)) || gap;
      const sec = Math.ceil(waitMs / 1000);
      return refuse(waitMs, `Many wrong codes were tried on this link. Try again in ${sec} second${sec === 1 ? '' : 's'}.`);
    }
  }
  const tries = await counters.incr(k.fails, GUARD_TTL_MS);
  const lateBlockMs = await counters.ttl(k.block);
  if (lateBlockMs || tries > MAX_CODE_ATTEMPTS) return refuse(lateBlockMs || BLOCK_BASE_MS);
  if (codeMatches(String(req.body.code), link.codeHash)) {
    await counters.del(k.fails, k.block, k.rounds);
    await counters.decr(k.link);
    return res.json({ token: signAccessToken(link), expiresAt: link.expiresAt });
  }
  if (tries >= MAX_CODE_ATTEMPTS) {
    const rounds = await counters.incr(k.rounds, GUARD_TTL_MS);
    await counters.take(k.block, Math.min(BLOCK_BASE_MS * 2 ** (rounds - 1), BLOCK_MAX_MS));
    await counters.del(k.fails);
  }
  const state = await codeState(link, req);
  // The owner's count of wrong codes (all visitors); it never locks the link.
  const column = SqlSharedLink.sequelize!.getQueryInterface().quoteIdentifier('codeAttempts');
  await SqlSharedLink.update({ codeAttempts: literal(`${column} + 1`) as unknown as number }, { where: { id: link.id } }).catch(() => {});
  if (state.blocked) {
    logAudit(String(link.createdBy), 'share.code-blocked', { targetType: 'Workspace', targetId: String(link.workspaceId), ip: req.ip, details: { linkId: link.id, collectionId: String(link.collectionId) } }).catch(() => {});
    return res.status(429).json({ message: waitMessage(state.retryAfterSec!), ...state });
  }
  return res.status(401).json({ message: 'Wrong code', ...state });
});

const MAX_LINKS_PER_COLLECTION = 20;
const MAX_LINKS_PER_USER = 100;
const SECRET_NAME_RE = /key|token|secret|password|passwd|auth/i;

interface IShareVar { key: string; value: string | null; secret: boolean; origin: 'environment' | 'custom'; /** A file variable: its name and size only. Files never travel in a link. */ file?: { name: string; size: number }; notShared?: true }

/** The value the app uses for an environment variable everywhere: current, else initial (else the legacy `value`). */
function envEffective(v: any): string {
  return String(v?.currentValue || v?.initialValue || v?.value || '');
}

/** The stored variable list of a link (values opened by the model getter). */
function linkVariables(link: SqlSharedLink): IShareVar[] {
  if (!link.variables) return [];
  try {
    const v = JSON.parse(link.variables);
    return Array.isArray(v) ? v : [];
  } catch { return []; }
}

interface IShareServer { name: string; address: string; live: boolean; default: boolean }
interface IShareServers { hostVariable: string; items: IShareServer[] }

/** The servers the visitor chooses between (public-link-clarity §4), or null on a link without them. */
function linkServers(link: SqlSharedLink): IShareServers | null {
  if (!link.servers) return null;
  try {
    const v = JSON.parse(link.servers);
    return v && typeof v.hostVariable === 'string' && Array.isArray(v.items) && v.items.length ? v : null;
  } catch { return null; }
}

/** What the list endpoints say about a link's variables: names and counts, never values. */
function variableSummary(vars: IShareVar[], used: string[] = []) {
  const set = vars.filter(v => v.value).length;
  // Same rule as the recipient's panel: the link's variables plus any name the requests use that the link does not list.
  const extra = used.filter(n => !vars.some(v => v.key === n)).length;
  return { variableKeys: vars.map(v => v.key), variablesSet: set, variablesAsked: vars.length - set + extra };
}

/** Variable names the requests of a collection use, as the recipient's page computes them. */
async function usedNamesOf(collectionId: string): Promise<string[]> {
  return usedVariableNames((await RequestRepository.findByCollection(collectionId)).map(r => toSafeRequest(r)));
}

/**
 * Public links of a collection are made and managed by people with Can edit on it who are full members (not limited);
 * a collection the caller cannot open is "not found" (collection-access-spec). Returns the workspace role, or sends.
 */
async function shareManager(req: AuthRequest, res: Response, collection: SqlCollection): Promise<{ ok: boolean; workspaceRole?: string | null }> {
  if (req.user!.isSuperAdmin) return { ok: true };
  const workspaceRole = await getUserWorkspaceRole(String(req.user!._id), String(collection.workspaceId));
  const role = effectiveRole(String(req.user!._id), workspaceRole, collection as any);
  if (!role) { res.status(404).json({ message: 'Collection not found' }); return { ok: false }; }
  if (!atLeast(role, 'editor')) {
    res.status(403).json({ message: `You can only view “${collection.name}”, so you can't share it.` });
    return { ok: false };
  }
  if (workspaceRole === 'limited') {
    res.status(403).json({ message: 'Editor role required in this workspace to share a collection' });
    return { ok: false };
  }
  return { ok: true, workspaceRole };
}

router.post('/collection/:id', authenticate, validate(schemas.createShareSchema), async (req: AuthRequest, res: Response) => {
  const { expiresInDays, label, showName, variables, accessCode: codeOpt } = req.body as z.infer<typeof schemas.createShareSchema>;

  const collection = await SqlCollection.findByPk(req.params.id);
  if (!collection) {
    return res.status(404).json({ message: 'Collection not found' });
  }

  const manager = await shareManager(req, res, collection);
  if (!manager.ok) return;

  const userId = String(req.user!._id);
  const now = new Date();
  const active = { [Op.or]: [{ expiresAt: null }, { expiresAt: { [Op.gt]: now } }] };
  const inCollection = await SqlSharedLink.count({ where: { collectionId: collection.id, ...active } });
  if (inCollection >= MAX_LINKS_PER_COLLECTION) {
    return res.status(409).json({ code: 'LINK_LIMIT', count: inCollection, limit: MAX_LINKS_PER_COLLECTION, message: `This collection already has ${inCollection} active public links (the limit is ${MAX_LINKS_PER_COLLECTION}). Revoke one first.` });
  }
  const byUser = await SqlSharedLink.count({ where: { createdBy: userId, ...active } });
  if (byUser >= MAX_LINKS_PER_USER) {
    return res.status(409).json({ code: 'LINK_LIMIT', count: byUser, limit: MAX_LINKS_PER_USER, message: `You already have ${byUser} active public links (the limit is ${MAX_LINKS_PER_USER}). Revoke one first.` });
  }

  // Resolve the variable list. In environment mode the server reads the values itself: the client only names keys.
  const mode = variables?.mode ?? 'none';
  let env: IEnvironmentRecord | null = null;
  if (mode === 'environment') {
    if (!variables?.environmentId) return res.status(400).json({ message: 'environmentId is required in environment mode' });
    env = await EnvironmentRepository.findById(variables.environmentId);
    // Another workspace's environment must look like it does not exist.
    if (!env || String(env.workspaceId) !== String(collection.workspaceId)) return res.status(404).json({ message: 'Environment not found' });
  }
  const envByKey = new Map((env?.variables ?? []).filter(v => v.enabled !== false).map(v => [v.key, v]));
  // A workspace viewer reads secret values blank (environments.ts), so a link they make cannot carry one.
  const allowSecret = new Set(manager.workspaceRole === 'viewer' ? [] : variables?.allowSecretKeys ?? []);
  const stored: IShareVar[] = [];
  const secretKeysWithValue: string[] = [];
  const seen = new Set<string>();
  for (const item of mode === 'none' ? [] : variables?.items ?? []) {
    if (item.include === false || seen.has(item.key)) continue;
    seen.add(item.key);
    const src = envByKey.get(item.key);
    const fromEnv = !!src;
    // A file variable is frozen as what it is (name and size): no content, no sha256, no type. For the recipient it is not set.
    if ((src as any)?.type === 'file') {
      const f = (src as any).file ?? {};
      stored.push({ key: item.key, value: null, secret: false, origin: 'environment', file: { name: String(f.name ?? ''), size: Number(f.size) || 0 }, notShared: true });
      continue;
    }
    const secret = fromEnv ? (src!.type === 'secret' || (src as any).isSecret === true) : item.secret === true;
    // An explicit value (also '') wins; otherwise the environment's own value. `prompt` always means "recipient fills in".
    let value: string | null = item.prompt ? null : item.value !== undefined ? item.value : (fromEnv ? envEffective(src!) : null);
    if (value === '') value = null;
    // A secret value leaves only when the creator confirmed that exact key.
    if (value && secret && !allowSecret.has(item.key)) value = null;
    if (value && secret) secretKeysWithValue.push(item.key);
    stored.push({ key: item.key, value, secret: secret || (!!value && SECRET_NAME_RE.test(item.key)), origin: fromEnv ? 'environment' : 'custom' });
  }
  // Servers: a typed address as given (no user:pass@, no trailing slash); an environment's host variable read now, under
  // the same rules as a shared value (a secret or a file never becomes an address).
  let servers: IShareServers | null = null;
  if (req.body.servers) {
    const { hostVariable, items } = req.body.servers as NonNullable<z.infer<typeof schemas.createShareSchema>['servers']>;
    const out: IShareServer[] = [];
    for (const item of items) {
      let address = item.address ?? '';
      if (item.environmentId) {
        const e = await EnvironmentRepository.findById(item.environmentId);
        if (!e || String(e.workspaceId) !== String(collection.workspaceId)) return res.status(404).json({ message: 'Environment not found' });
        const v = (e.variables ?? []).find(x => x.enabled !== false && x.key === hostVariable);
        if (!v || v.type === 'file' || v.type === 'secret' || (v as any).isSecret === true) return res.status(400).json({ message: `${e.name} has no ${hostVariable} to use as the server's address. Type the address instead.` });
        address = envEffective(v).trim();
      }
      address = sanitizeSharedUrl(address.split(/[?#]/)[0]).replace(/\/+$/, '');
      if (!/^https?:\/\/[^\s/?#]+/i.test(address)) return res.status(400).json({ message: `“${item.name}” needs an address that starts with http:// or https://` });
      out.push({ name: item.name, address, live: !!item.live, default: !!item.default });
    }
    if (!out.some(x => x.default)) out[0].default = true;
    servers = { hostVariable, items: out };
  }

  if (stored.some(v => v.value) && process.env.NODE_ENV === 'production') {
    try { sealValue('probe'); } catch {
      return res.status(409).json({ code: 'NO_ENCRYPTION_KEY', message: 'Values cannot be stored in a link until an encryption key (CERT_ENCRYPTION_KEY) is configured on the server.' });
    }
  }

  const shortId = crypto.randomBytes(15).toString('base64url');
  const expiresAt = new Date(now.getTime() + expiresInDays * 86_400_000);
  const accessCode: string | null = codeOpt?.enabled === false ? null : (codeOpt?.code ?? randomCode());

  const link = await SqlSharedLink.create({
    shortId,
    token: crypto.randomBytes(32).toString('hex'), // legacy NOT NULL column; never returned
    collectionId: collection.id,
    workspaceId: collection.workspaceId,
    createdBy: userId,
    expiresAt,
    label: label || null,
    showName: showName !== false,
    envMode: mode,
    sourceEnvironmentId: env?.id ?? null,
    sourceEnvironmentName: env?.name ?? null,
    variables: stored.length ? JSON.stringify(stored) : null,
    servers: servers ? JSON.stringify(servers) : null,
    codeHash: accessCode ? hashCode(accessCode) : null,
  });

  // Names only, never values.
  logAudit(userId, 'share.create', {
    targetType: 'Workspace', targetId: String(collection.workspaceId), ip: req.ip,
    details: {
      linkId: link.id, collectionId: String(collection.id), collectionName: collection.name, expiresAt, label: label || null, envMode: mode,
      environmentName: env?.name ?? null, keys: stored.map(v => v.key),
      keysWithValue: stored.filter(v => v.value).map(v => v.key), secretKeysWithValue, accessCode: !!accessCode,
      servers: servers?.items.map(x => x.name) ?? [],
    },
  }).catch(() => {});

  return res.json({
    id: link.id,
    shortId: link.shortId,
    url: '/share/' + link.shortId,
    expiresAt: link.expiresAt,
    label: link.label,
    envMode: mode,
    // Shown once, here only: the server keeps just a salted hash.
    accessCode: accessCode ?? null,
    servers: servers?.items ?? [],
    ...variableSummary(stored, await usedNamesOf(String(collection.id)).catch(() => [])),
  });
});

// Active links of a collection, so they can still be seen and revoked after
// the dialog that created them was closed.
router.get('/collection/:id/links', authenticate, async (req: AuthRequest, res: Response) => {
  const collection = await SqlCollection.findByPk(req.params.id);
  if (!collection) {
    return res.status(404).json({ message: 'Collection not found' });
  }
  const manager = await shareManager(req, res, collection);
  if (!manager.ok) return;
  const workspaceRole = manager.workspaceRole;
  const links = await SqlSharedLink.findAll({ where: { collectionId: collection.id }, order: [['createdAt', 'DESC']] });
  const now = new Date();
  const creators = new Map<string, { name: string | null; active: boolean }>();
  const out = [];
  const used = await usedNamesOf(String(collection.id)).catch(() => []);
  for (const l of links.filter(l => !l.expiresAt || l.expiresAt >= now)) {
    const id = String(l.createdBy);
    if (!creators.has(id)) {
      const u = await UserRepository.findById(id).catch(() => null);
      creators.set(id, { name: u ? ((u as any).name || u.email || null) : null, active: await creatorStillEditor(l, collection as any) });
    }
    const c = creators.get(id)!;
    out.push(linkRow(l, {
      createdByName: c.name,
      mine: id === String(req.user!._id),
      inactive: !c.active,
      canRevoke: req.user!.isSuperAdmin || id === String(req.user!._id) || workspaceRole === 'owner',
    }, used));
  }
  return res.json(out);
});

// Names the requests use, so the creator's summary counts what the recipient fills in the same way the list endpoints do.
router.get('/collection/:id/used-variables', authenticate, async (req: AuthRequest, res: Response) => {
  const collection = await SqlCollection.findByPk(req.params.id);
  if (!collection) return res.status(404).json({ message: 'Collection not found' });
  if (!(await shareManager(req, res, collection)).ok) return;
  return res.json(await usedNamesOf(String(collection.id)).catch(() => []));
});

// DOCS-HTML: what the downloadable documentation file holds. The same filter as a share link (secret headers, auth,
// query and body values blanked, saved responses masked), so the file can be mailed. Any member may download it:
// it carries nothing a viewer's export does not. Environment values are included only when not secret.
router.get('/collection/:id/docs-export', authenticate, async (req: AuthRequest, res: Response) => {
  res.set({ 'Cache-Control': 'no-store' });
  const collection = await SqlCollection.findByPk(req.params.id);
  if (!collection) return res.status(404).json({ message: 'Collection not found' });
  if (!(await roleOnCollection(req.user, collection as any))) {
    return res.status(404).json({ message: 'Collection not found' });
  }
  let env: IEnvironmentRecord | null = null;
  if (typeof req.query.environmentId === 'string' && req.query.environmentId) {
    env = await EnvironmentRepository.findById(req.query.environmentId);
    // A limited member reads only the environments attached to the collections they can open (collection-environment-spec).
    if (!env || String(env.workspaceId) !== String(collection.workspaceId) || !(await canReadEnvironment(req.user, env))) return res.status(404).json({ message: 'Environment not found' });
  }
  let rawFolders = await FolderRepository.findByCollection(String(collection.id));
  let rawRequests = await RequestRepository.findByCollection(String(collection.id));
  // One folder: it and everything under it, with that folder as the top level.
  const rootId = typeof req.query.folderId === 'string' && req.query.folderId ? req.query.folderId : null;
  let rootName: string | null = null;
  let rootDescription: string | null = null;
  if (rootId) {
    const root = rawFolders.find(f => String(f.id) === rootId);
    if (!root) return res.status(404).json({ message: 'Folder not found' });
    rootName = root.name;
    rootDescription = root.description || null;
    const inside = new Set([String(root.id)]);
    for (let grew = true; grew;) {
      grew = false;
      for (const f of rawFolders) if (f.parentFolderId != null && inside.has(String(f.parentFolderId)) && !inside.has(String(f.id))) { inside.add(String(f.id)); grew = true; }
    }
    rawFolders = rawFolders.filter(f => inside.has(String(f.id)) && String(f.id) !== rootId).map(f => (String(f.parentFolderId) === rootId ? { ...f, parentFolderId: null } : f));
    rawRequests = rawRequests.filter(r => r.folderId != null && inside.has(String(r.folderId))).map(r => (String(r.folderId) === rootId ? { ...r, folderId: null } : r));
  }
  const folderIndex = new Map(rawFolders.map((f, i) => [f.id, i]));
  const snapshots = await SnapshotRepository.listByCollections([String(collection.id)]);
  const authHolder = (await CollectionRepository.findById(String(collection.id))) ?? {};
  const requests = rawRequests.map(r => ({
    ...toSafeRequest(withInheritedAuth(r, rawFolders as any, authHolder), PLACEHOLDER),
    folder: r.folderId != null ? (folderIndex.get(r.folderId) ?? null) : null,
    order: r.order ?? 0,
    examples: snapshots.filter(s => s.requestId === r.id).map(s => { const { key: _k, ...rest } = safeSnapshot('docs', s); return rest; }),
  }));
  const used = usedVariableNames(requests.map(({ examples: _e, ...r }) => r));
  const envVars = (env?.variables ?? []).filter(v => v.enabled !== false && v.key);
  // Only the names the requests use: the reader has no use for the rest, and their names say too much.
  const variables = used.map(key => {
    const v = envVars.find(e => e.key === key);
    const secret = (!!v && (v.type === 'secret' || (v as any).isSecret === true)) || SECRET_NAME_RE.test(key) || SENSITIVE_QUERY_RE.test(key) || CARD_KEY_RE.test(key);
    return { key, value: v && !secret ? envEffective(v) : '', secret };
  });
  return res.json({
    collection: rootName ? { name: `${collection.name} / ${rootName}`, description: rootDescription } : { name: collection.name, description: collection.description },
    folders: rawFolders.map((f, i) => ({ key: i, name: f.name, parent: f.parentFolderId != null ? (folderIndex.get(f.parentFolderId) ?? null) : null, order: f.order ?? 0, ...(f.description ? { description: f.description } : {}) })),
    requests,
    variables,
    environmentName: env?.name ?? null,
    exportedAt: new Date().toISOString(),
  });
});

// A signed-in user copies a shared collection into one of their workspaces.
// Only the public view is copied (no auth values, no secret-looking headers).
router.post('/:shortId/fork', validate(schemas.forkShareSchema), authenticate, async (req: AuthRequest, res: Response) => {
  const found = await findLiveLink(String(req.params.shortId));
  if (!found) return res.status(404).json({ message: GONE });
  const source = found.collection;
  if (!codeSatisfied(found.link, req)) return res.status(403).json({ message: 'Access code required', ...codeState(found.link, req) });

  const { workspaceId } = req.body;
  if (!req.user!.isSuperAdmin) {
    const role = await getUserWorkspaceRole(String(req.user!._id), String(workspaceId));
    if (!canSave(role)) {
      return res.status(403).json({ message: 'Editor role required in the target workspace' });
    }
  }

  const userId = String(req.user!._id);
  const collection = await CollectionRepository.create({
    name: source.name,
    description: source.description,
    workspaceId,
    createdBy: userId,
    order: await CollectionRepository.countByWorkspace(workspaceId),
  });
  // EXPLORE-FORK: the copy keeps what the public page shows: folders (names and nesting only, no auth or scripts),
  // params, body and placeholder-only auth. Secrets stay out (toSafeRequest).
  const rawFolders = await FolderRepository.findByCollection(String(source.id));
  const newId = new Map(rawFolders.map(f => [String(f.id), crypto.randomUUID()]));
  const parentOf = new Map(rawFolders.map(f => [String(f.id), f.parentFolderId != null ? String(f.parentFolderId) : null]));
  const depth = (id: string) => { let d = 0; for (let p = parentOf.get(id); p && d < rawFolders.length; p = parentOf.get(p) ?? null) d++; return d; };
  for (const f of [...rawFolders].sort((a, b) => depth(String(a.id)) - depth(String(b.id)))) {
    const parent = f.parentFolderId != null ? newId.get(String(f.parentFolderId)) ?? null : null;
    await FolderRepository.create({ id: newId.get(String(f.id)), collectionId: String(collection._id), name: f.name, parentFolderId: parent, order: f.order ?? 0 });
  }
  const requests = await RequestRepository.findByCollection(String(source.id));
  const authHolder = (await CollectionRepository.findById(String(source.id))) ?? {};
  for (const raw of requests) {
    const r = toSafeRequest(withInheritedAuth(raw, rawFolders as any, authHolder));
    await RequestRepository.create({
      collectionId: collection._id,
      folderId: raw.folderId != null ? newId.get(String(raw.folderId)) ?? null : null,
      name: r.name, method: r.method, url: r.url, description: r.description,
      headers: r.headers || [], params: r.params, auth: r.auth,
      body: r.body, preRequestScript: '', testScript: '',
      comments: [], createdBy: userId, order: raw.order ?? 0,
    });
  }
  // Each server becomes an environment named after it: its address in the host variable, plus the link's other
  // values the page shows (a secret or a file stays out). The page picks the active one.
  const environments: { id: string; name: string }[] = [];
  const servers = linkServers(found.link);
  if (servers) {
    const others = linkVariables(found.link).filter(v => v.key !== servers.hostVariable && v.value && !v.secret && !v.notShared)
      .map(v => ({ key: v.key, value: String(v.value), initialValue: String(v.value), enabled: true, type: 'default' }));
    for (const srv of servers.items) {
      const env = await EnvironmentRepository.create({
        workspaceId, name: srv.name, createdBy: userId,
        variables: [{ key: servers.hostVariable, value: srv.address, initialValue: srv.address, enabled: true, type: 'default' }, ...others] as any,
      });
      environments.push({ id: env._id, name: env.name });
      await emitEnvironment(workspaceId, env._id, 'environment:created', env);
    }
  } else {
    // EXPLORE-R3-FORKVALUES: no servers: the values the link shares (baseUrl...) still come along, in one environment
    // named after the link's note, like a guest's synced copy.
    const values = linkVariables(found.link).filter(v => v.value && !v.secret && !v.notShared)
      .map(v => ({ key: v.key, value: String(v.value), initialValue: String(v.value), enabled: true, type: 'default' }));
    if (values.length) {
      const env = await EnvironmentRepository.create({ workspaceId, name: String(found.link.sourceEnvironmentName || found.link.label || collection.name), createdBy: userId, variables: values as any });
      environments.push({ id: env._id, name: env.name });
      await emitEnvironment(workspaceId, env._id, 'environment:created', env);
    }
  }
  logAudit(userId, 'collection.fork', { targetType: 'Workspace', targetId: String(workspaceId), details: { collectionId: collection._id, name: collection.name, requests: requests.length, via: 'share-link', environments: environments.map(e => e.name) } }).catch(() => {});
  await emitCollection(workspaceId, collection, 'collection:created');
  return res.json({ collectionId: collection._id, requests: requests.length, environments });
});

/**
 * The creator (while they still have Can edit on the collection), a workspace owner or a super admin manages a link.
 * A creator restricted out of the collection does not (the link itself keeps working; owners still manage it).
 */
async function mayManageLink(user: AuthRequest['user'], link: SqlSharedLink): Promise<boolean> {
  if (user!.isSuperAdmin) return true;
  const col = await SqlCollection.findByPk(link.collectionId, { raw: true }) as any;
  if (!col) return String(link.createdBy) === String(user!._id);
  if ((await getUserWorkspaceRole(String(user!._id), String(col.workspaceId))) === 'owner') return true;
  return String(link.createdBy) === String(user!._id) && atLeast(await roleOnCollection(user, col), 'editor');
}
/** Why a link cannot be managed: its creator lost edit access (R4-REMOVED-CREATOR-TEXT), or it is someone else's. */
const manageRefusal = (user: AuthRequest['user'], link: SqlSharedLink, verb: 'manage' | 'revoke') => (String(link.createdBy) === String(user!._id)
  ? `You no longer have edit access to this collection, so only a workspace owner can ${verb} this link.`
  : `Only the creator or a workspace owner can ${verb} this link`);

// The creator, a workspace owner or a super admin clears a lock, or replaces the code (which also clears it).
router.post('/:shortId/reset', authenticate, validate(schemas.resetShareSchema), async (req: AuthRequest, res: Response) => {
  if (!SHORT_ID_RE.test(String(req.params.shortId))) return res.status(404).json({ message: 'Link not found' });
  const link = await SqlSharedLink.findOne({ where: { shortId: req.params.shortId } });
  if (!link) return res.status(404).json({ message: 'Link not found' });
  if (!(await mayManageLink(req.user, link))) return res.status(403).json({ message: manageRefusal(req.user, link, 'manage') });
  const base = { targetType: 'Workspace', targetId: String(link.workspaceId), ip: req.ip, details: { linkId: link.id, collectionId: String(link.collectionId) } };
  // Both lift every visitor's wait on this link.
  await counters.incr(epochKey(link.id), GUARD_TTL_MS);
  await counters.del(`code-link:${link.id}`, `code-gap:${link.id}`);
  if (req.body.action === 'unlock') {
    await link.update({ codeAttempts: 0, lockedAt: null });
    logAudit(String(req.user!._id), 'share.unlock', base).catch(() => {});
    return res.json({ ...(await codeState(link, req)) });
  }
  const code = req.body.code ?? randomCode();
  await link.update({ codeHash: hashCode(code), codeAttempts: 0, lockedAt: null });
  logAudit(String(req.user!._id), 'share.code_reset', base).catch(() => {});
  return res.json({ accessCode: code, ...(await codeState(link, req)) });
});

router.delete('/:shortId', authenticate, async (req: AuthRequest, res: Response) => {
  if (!SHORT_ID_RE.test(String(req.params.shortId))) {
    return res.status(404).json({ message: 'Link not found' });
  }
  const link = await SqlSharedLink.findOne({ where: { shortId: req.params.shortId } });
  if (!link) {
    return res.status(404).json({ message: 'Link not found' });
  }
  if (!(await mayManageLink(req.user, link))) return res.status(403).json({ message: manageRefusal(req.user, link, 'revoke') });
  await link.destroy();
  logAudit(String(req.user!._id), 'share.revoke', {
    targetType: 'Workspace', targetId: String(link.workspaceId), ip: req.ip,
    details: { linkId: link.id, collectionId: String(link.collectionId), label: link.label || null },
  }).catch(() => {});
  return res.status(200).json({ message: 'Link revoked' });
});

export default router;
