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
