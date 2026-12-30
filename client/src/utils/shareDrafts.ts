import { useCallback, useMemo, useRef, useState } from 'react';
import type { KeyValueItem, RequestAuth, RequestBody } from '../store/requestStore';
import { parseUrlParams } from './urlParams';

/**
 * The recipient's edits of a shared request. They live in this browser tab only (sessionStorage), keyed by the
 * request's per-link `key`, and are never sent anywhere.
 */
export interface ShareDraft { method: string; url: string; params: KeyValueItem[]; headers: KeyValueItem[]; body: RequestBody; auth: RequestAuth }
export interface ShareEdit { base: string; draft: ShareDraft }
export type ShareSection = 'params' | 'headers' | 'body' | 'auth';
export const SHARE_SECTIONS: ShareSection[] = ['params', 'headers', 'body', 'auth'];

export const shareEditsKey = (shortId: string) => `reqspace.share.${shortId}.edits`;

/** The editable part of a request as the server shared it. */
export function toDraft(req: any): ShareDraft {
  return {
    method: req.method || 'GET',
    url: req.url || '',
    params: Array.isArray(req.params) ? req.params : [],
    headers: Array.isArray(req.headers) ? req.headers : [],
    body: req.body && req.body.mode ? req.body : { mode: 'none' },
    auth: req.auth && req.auth.type ? req.auth : { type: 'none' },
  };
}

const items = (list: unknown) => (Array.isArray(list) ? list : [])
  .filter((i: any) => i && (i.key || i.value))
  .map((i: any) => ({ key: String(i.key ?? ''), value: String(i.value ?? ''), enabled: i.enabled !== false }));

/** What counts as "the same" when deciding whether a section was changed (ignores empty rows and descriptions). */
export function normSection(d: ShareDraft, s: ShareSection): unknown {
  if (s === 'params' || s === 'headers') return items(d[s]);
  if (s === 'body') {
    const b = d.body;
    if (b.mode === 'raw') return { mode: 'raw', raw: b.raw ?? '', lang: b.rawLanguage ?? 'json' };
    if (b.mode === 'urlencoded') return { mode: b.mode, rows: items(b.urlencoded) };
    if (b.mode === 'form-data') return { mode: b.mode, rows: items(b.formData) };
    if (b.mode === 'graphql') return { mode: b.mode, q: b.graphql?.query ?? '', v: b.graphql?.variables ?? '' };
    return { mode: 'none' };
  }
  const a = d.auth;
  if (a.type === 'bearer') return { type: a.type, token: a.bearer?.token ?? '', prefix: a.bearer?.prefix || 'Bearer' };
  if (a.type === 'basic') return { type: a.type, u: a.basic?.username ?? '', p: a.basic?.password ?? '' };
  if (a.type === 'apikey') return { type: a.type, k: a.apikey?.key ?? '', v: a.apikey?.value ?? '', in: a.apikey?.in || 'header' };
  if (a.type === 'wsse') {
    const w = a.wsse;
    return { type: a.type, u: w?.username ?? '', p: w?.password ?? '', pt: w?.passwordType ?? 'text', n: w?.nonce !== false, t: w?.timestamp === true, ttl: String(w?.ttl ?? 300) };
  }
  return { type: a.type };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function changedSections(draft: ShareDraft, original: ShareDraft): ShareSection[] {
  return SHARE_SECTIONS.filter(s => !same(normSection(draft, s), normSection(original, s)));
}

export function isSameDraft(a: ShareDraft, b: ShareDraft): boolean {
  return a.method === b.method && a.url === b.url && changedSections(a, b).length === 0;
}

/** A short fingerprint of the original, to notice when the person who shared it changed the request. */
export function hashDraft(d: ShareDraft): string {
  return fnv(JSON.stringify([d.method, d.url, ...SHARE_SECTIONS.map(s => normSection(d, s))]));
}

function fnv(text: string): string {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(36);
}

/** One request of a shared view, as much as the "what changed" list and a faded removed row need. */
export interface SharedItem { name: string; method: string; url: string; folder: number | null; order: number; hash: string; parts: Record<ChangePart, string> }
export type ChangePart = 'URL' | 'headers' | 'body' | 'auth';
/** The parts of a shared view the visitor can see change; kept in localStorage as the "seen" baseline. */
export interface SharedSummary { name: string; description: string; items: Record<string, SharedItem> }

export function summarizeView(view: any): SharedSummary {
  const items: Record<string, SharedItem> = {};
  for (const r of Array.isArray(view?.requests) ? view.requests : []) {
    if (!r?.key) continue;
    const d = toDraft(r);
    items[r.key] = {
      name: String(r.name ?? ''), method: d.method, url: d.url, folder: r.folder ?? null, order: r.order ?? 0, hash: hashDraft(d),
      parts: { URL: fnv(JSON.stringify([d.method, d.url, normSection(d, 'params')])), headers: fnv(JSON.stringify(normSection(d, 'headers'))), body: fnv(JSON.stringify(normSection(d, 'body'))), auth: fnv(JSON.stringify(normSection(d, 'auth'))) },
    };
  }
  return { name: String(view?.collection?.name ?? ''), description: String(view?.collection?.description ?? ''), items };
}

export interface ShareChange { kind: 'added' | 'renamed' | 'changed' | 'removed'; key: string; name: string; from?: string; parts?: ChangePart[] }

/** What the sharer changed between two views of the same link, per request `key` (a renamed and edited request gives two lines). */
export function diffSharedViews(prev: SharedSummary, next: SharedSummary): { changes: ShareChange[]; collection: boolean } {
  const changes: ShareChange[] = [];
  for (const [key, n] of Object.entries(next.items)) {
    const p = prev.items[key];
    if (!p) { changes.push({ kind: 'added', key, name: n.name }); continue; }
    if (p.name !== n.name) changes.push({ kind: 'renamed', key, name: n.name, from: p.name });
    if (p.hash !== n.hash) {
      const parts = (Object.keys(n.parts) as ChangePart[]).filter(k => p.parts?.[k] !== n.parts[k]);
      changes.push({ kind: 'changed', key, name: n.name, parts: parts.length ? parts : ['URL'] });
    }
  }
  for (const [key, p] of Object.entries(prev.items)) if (!next.items[key]) changes.push({ kind: 'removed', key, name: p.name });
  const rank = { added: 0, renamed: 1, changed: 2, removed: 3 };
  changes.sort((a, b) => rank[a.kind] - rank[b.kind]); // stable: page order within a kind
  return { changes, collection: prev.name !== next.name || prev.description !== next.description };
}

/** "1 request added, 1 renamed, 1 changed, 1 removed." */
export function changeCounts(changes: ShareChange[]): string {
  const n = (k: ShareChange['kind']) => changes.filter(c => c.kind === k).length;
  const parts = (['added', 'renamed', 'changed', 'removed'] as const).filter(k => n(k))
    .map((k, i) => (i === 0 ? `${n(k)} request${n(k) === 1 ? '' : 's'} ${k}` : `${n(k)} ${k}`));
  return parts.length ? parts.join(', ') + '.' : '';
}

const shareTokenKey = (shortId: string) => `reqspace.share.${shortId}.token`;
/**
 * The share page keeps an access code's token in its own tab (sessionStorage), and also for this browser
 * (localStorage), so the synced copy can get its updates from any tab once the code was entered (R4-GETUPDATES-WHERE).
 * The token carries its own expiry; the server refuses it after that, or once the code changes.
 */
export function rememberShareAccess(shortId: string, token: string) {
  try { sessionStorage.setItem(shareTokenKey(shortId), token); localStorage.setItem(shareTokenKey(shortId), token); } catch { /* private mode */ }
}
/** Drops every remembered access code token (sign-out). */
export function forgetShareAccess() {
  try {
    for (const store of [sessionStorage, localStorage]) {
      for (const k of Object.keys(store)) if (/^reqspace\.share\..+\.token$/.test(k)) store.removeItem(k);
    }
  } catch { /* private mode */ }
}
/** This tab's token for a link, else the one this browser remembers. */
export function shareAccessToken(shortId: string): string | null {
  try { return sessionStorage.getItem(shareTokenKey(shortId)) ?? localStorage.getItem(shareTokenKey(shortId)); } catch { return null; }
}

export const shareSeenKey = (shortId: string) => `reqspace.share.${shortId}.seen`;
export interface ShareSeen { v: string; at: number; view: SharedSummary; /** When this browser saw the current version arrive, if it did. */ changedAt?: number }
export function readSeen(shortId: string): ShareSeen | null {
  try { const v = JSON.parse(localStorage.getItem(shareSeenKey(shortId)) || 'null'); return v && typeof v.v === 'string' && v.view ? v : null; } catch { return null; }
}
export function writeSeen(shortId: string, seen: ShareSeen | null) {
  try { seen ? localStorage.setItem(shareSeenKey(shortId), JSON.stringify(seen)) : localStorage.removeItem(shareSeenKey(shortId)); } catch { /* private mode */ }
}

/** The URL with the enabled params as its query. `{{name}}` placeholders stay readable (no percent-encoding). */
export function buildShareUrl(url: string, params: KeyValueItem[]): string {
  const hashAt = url.indexOf('#');
  const hash = hashAt === -1 ? '' : url.slice(hashAt);
  const base = (hashAt === -1 ? url : url.slice(0, hashAt)).split('?')[0];
  const enc = (t: string) => t.split(/(\{\{[^{}]+\}\})/).map(p => /^\{\{[^{}]+\}\}$/.test(p) ? p : encodeURIComponent(p)).join('');
  const on = params.filter(p => p.enabled !== false && p.key.trim());
  return on.length ? `${base}?${on.map(p => `${enc(p.key)}=${enc(p.value)}`).join('&')}${hash}` : base + hash;
}

/** A URL typed by hand: the Params rows follow its query (rows switched off stay). */
export function withUrl(d: ShareDraft, url: string): ShareDraft {
  const parsed = parseUrlParams(url);
  return { ...d, url, params: [...parsed, ...d.params.filter(p => p.enabled === false)] };
}

/** Params edited in the table: the URL's query follows. */
export function withParams(d: ShareDraft, params: KeyValueItem[]): ShareDraft {
  return { ...d, params, url: buildShareUrl(d.url, params) };
}

function load(shortId: string): Record<string, ShareEdit> {
  try {
    const v = JSON.parse(sessionStorage.getItem(shareEditsKey(shortId)) || '{}');
    return v && typeof v === 'object' ? v : {};
  } catch { return {}; }
}

/** Load / save / reset / stale for the edits of one share link, kept in this tab's sessionStorage. */
export function useShareDrafts(shortId: string, requests: { key: string }[]) {
  const [edits, setEdits] = useState<Record<string, ShareEdit>>(() => load(shortId));
  const latest = useRef(edits);
  const commit = useCallback((next: Record<string, ShareEdit>) => {
    latest.current = next;
    setEdits(next);
    try {
      if (Object.keys(next).length) sessionStorage.setItem(shareEditsKey(shortId), JSON.stringify(next));
      else sessionStorage.removeItem(shareEditsKey(shortId));
    } catch { /* private mode: edits last until the page closes */ }
  }, [shortId]);

  const draftOf = (req: any): ShareDraft => edits[req.key]?.draft ?? toDraft(req);
  const originalHash = (req: any) => hashDraft(toDraft(req));
  const sectionsChanged = (req: any): ShareSection[] => (edits[req.key] ? changedSections(edits[req.key].draft, toDraft(req)) : []);
  const isEdited = (req: any) => { const e = edits[req.key]; return !!e && !isSameDraft(e.draft, toDraft(req)); };
  const hasEdit = (key: string) => !!edits[key];
  const isStale = (req: any) => !!edits[req.key] && edits[req.key].base !== originalHash(req);
  /** The request as it will be sent: the original with the recipient's edits on top. */
  const effective = (req: any) => (edits[req.key] ? { ...req, ...edits[req.key].draft } : req);

  const save = (req: any, draft: ShareDraft) => {
    const next = { ...latest.current };
    // Back to the original: nothing to remember (and nothing to call "edited").
    if (isSameDraft(draft, toDraft(req))) delete next[req.key];
    else next[req.key] = { base: next[req.key]?.base ?? originalHash(req), draft };
    commit(next);
  };
  const reset = (req: any): ShareEdit | undefined => {
    const prev = latest.current[req.key];
    if (!prev) return undefined;
    const { [req.key]: _gone, ...rest } = latest.current;
    commit(rest);
    return prev;
  };
  const restore = (req: any, edit: ShareEdit) => commit({ ...latest.current, [req.key]: edit });
  const resetAll = () => commit({});
  const keepMine = (req: any) => { const e = latest.current[req.key]; if (e) commit({ ...latest.current, [req.key]: { ...e, base: originalHash(req) } }); };

  const editedCount = useMemo(
    () => requests.filter((r: any) => { const e = edits[r.key]; return !!e && !isSameDraft(e.draft, toDraft(r)); }).length,
    [edits, requests],
  );

  return { draftOf, hasEdit, sectionsChanged, isEdited, isStale, effective, save, reset, restore, resetAll, keepMine, editedCount };
}

/**
 * Where a guest's Local-workspace copy of a shared link came from (option B of public-link-clarity §3: the copy
 * follows the link). `keys` are the request keys the copy last took, so a request the guest deleted is not added back.
 */
export interface ShareOrigin { shortId: string; v: string; savedAt: string; sharedBy: string | null; updatedAt?: string; keys?: string[]; description?: string }

/** The parts of a copied request that Get updates merges one by one (the URL goes with its params). */
const COPY_PARTS = {
  name: (r: any) => String(r.name ?? ''),
  description: (r: any) => String(r.description ?? ''),
  method: (r: any) => toDraft(r).method,
  url: (r: any) => [toDraft(r).url, normSection(toDraft(r), 'params')],
  headers: (r: any) => normSection(toDraft(r), 'headers'),
  body: (r: any) => normSection(toDraft(r), 'body'),
  auth: (r: any) => normSection(toDraft(r), 'auth'),
};
type CopyPart = keyof typeof COPY_PARTS;
const PART_FIELDS: Record<CopyPart, string[]> = { name: ['name'], description: ['description'], method: ['method'], url: ['url', 'params'], headers: ['headers'], body: ['body'], auth: ['auth'] };
/** A fingerprint of each part, kept on the copy as it was at the last sync, to tell who changed what. */
function partPrints(r: any): Record<CopyPart, string> {
  return Object.fromEntries(Object.entries(COPY_PARTS).map(([k, f]) => [k, fnv(JSON.stringify(f(r)))])) as Record<CopyPart, string>;
}

/** What a copy's fields would be for one shared request, and the fingerprint it is compared by. */
export const copyFields = (r: any) => ({
  name: String(r.name ?? ''), method: r.method || 'GET', url: r.url || '', description: r.description || '',
  params: Array.isArray(r.params) ? r.params : [], headers: Array.isArray(r.headers) ? r.headers : [],
  body: r.body && r.body.mode ? r.body : { mode: 'none' }, auth: r.auth && r.auth.type ? r.auth : { type: 'none' },
  shareKey: r.key, shareBase: hashDraft(toDraft(r)), shareName: String(r.name ?? ''), shareParts: partPrints(r),
});

/**
 * `update[].fields` is what the request becomes; `kept` names requests whose own edits stay, `conflicts` those where
 * the visitor and the source changed the same part, so the source's version was taken (R4-GETUPDATES-MERGE).
 */
export interface CopyPlan { changes: ShareChange[]; update: { row: any; req: any; fields: any }[]; add: any[]; remove: any[]; keep: { row: any; req: any | null }[]; kept: string[]; conflicts: string[] }

/** Part by part: what only the source changed comes in, what only the visitor changed stays, a clash takes the source. */
function mergeCopy(row: any, req: any): { fields: any; mine: boolean; clash: boolean } {
  const base = row.shareParts as Record<CopyPart, string>, src = partPrints(req), here = partPrints(row);
  const fields: any = copyFields(req);
  let mine = false, clash = false;
  for (const part of Object.keys(COPY_PARTS) as CopyPart[]) {
    if (here[part] === base[part]) continue; // the visitor did not change it
    if (src[part] === base[part]) { for (const f of PART_FIELDS[part]) fields[f] = row[f]; mine = true; } else if (here[part] !== src[part]) clash = true;
  }
  return { fields, mine, clash };
}

/**
 * "Get updates" on a copy, item by item (the same rule as fork sync): changed only upstream → update; new → add;
 * removed upstream and unchanged here → delete; changed here too → keep it (the copy's owner is told).
 */
export function planCopyUpdate(rows: any[], keys: string[] | undefined, view: any): CopyPlan {
  const plan: CopyPlan = { changes: [], update: [], add: [], remove: [], keep: [], kept: [], conflicts: [] };
  const mine = (row: any) => hashDraft(toDraft(row)) !== row.shareBase || row.name !== row.shareName;
  const known = new Set(keys ?? []);
  const inView = new Set<string>();
  for (const r of Array.isArray(view?.requests) ? view.requests : []) {
    if (!r?.key) continue;
    inView.add(r.key);
    const row = rows.find(x => x.shareKey === r.key);
    if (!row) {
      if (known.has(r.key)) continue; // deleted in the copy: stays deleted
      plan.add.push(r);
      plan.changes.push({ kind: 'added', key: r.key, name: String(r.name ?? '') });
      continue;
    }
    const renamed = String(r.name ?? '') !== row.shareName;
    const changed = hashDraft(toDraft(r)) !== row.shareBase;
    if (!renamed && !changed) continue;
    if (renamed) plan.changes.push({ kind: 'renamed', key: r.key, name: String(r.name ?? ''), from: row.shareName });
    if (changed) plan.changes.push({ kind: 'changed', key: r.key, name: String(r.name ?? '') });
    if (!mine(row)) { plan.update.push({ row, req: r, fields: copyFields(r) }); continue; }
    if (!row.shareParts) { plan.keep.push({ row, req: r }); plan.kept.push(row.name); continue; } // a copy from before parts were kept
    const m = mergeCopy(row, r);
    plan.update.push({ row, req: r, fields: m.fields });
    if (m.clash) plan.conflicts.push(row.name); else if (m.mine) plan.kept.push(row.name);
  }
  for (const row of rows) {
    if (!row.shareKey || inView.has(row.shareKey)) continue;
    plan.changes.push({ kind: 'removed', key: row.shareKey, name: row.shareName ?? row.name });
    if (mine(row)) { plan.keep.push({ row, req: null }); plan.kept.push(row.name); } else plan.remove.push(row);
  }
  const rank = { added: 0, renamed: 1, changed: 2, removed: 3 };
  plan.changes.sort((a, b) => rank[a.kind] - rank[b.kind]);
  return plan;
}

/** Where a visitor's snapshot goes: their personal workspace, not whichever workspace happens to be open (R5-SHARE-SNAPSHOT-WS). */
export function snapshotTarget<W extends object>(workspaces: W[], active: W | null, userId?: string): W | null {
  const personal = workspaces.filter(w => (w as { isPersonal?: boolean }).isPersonal);
  // A super admin or member can see someone else's personal workspace: pick the one the viewer owns (R6-SNAPSHOT-TARGET).
  const own = userId ? personal.find(w => String((w as { ownerId?: string }).ownerId) === userId) : personal[0];
  return own ?? active;
}

/** The copy of this link already in the Local workspace, if any (R5-SHARE-DUP-COPY). */
export function findSyncedCopy<C extends { shareOrigin?: { shortId?: string } }>(collections: C[], shortId: string): C | undefined {
  return collections.find(c => c.shareOrigin?.shortId === shortId);
}
