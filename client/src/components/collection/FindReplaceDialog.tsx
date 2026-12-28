import { useEffect, useMemo, useRef, useState } from 'react';
import { create } from 'zustand';
import { useNavigate } from 'react-router-dom';
import { ChevronDown, ChevronRight, Pencil, Search, X, Eye, EyeOff } from 'lucide-react';
import api from '../../api/axios';
import { useAuthStore } from '../../store/authStore';
import { useRequestStore, type RequestAuth } from '../../store/requestStore';
import { useCollectionStore, useLoadedTree, type Collection } from '../../store/collectionStore';
import { useToastStore } from '../../store/toastStore';
import { useEscape } from '../../hooks/useEscape';
import { ModalOverlay } from '../common/ModalOverlay';
import { ConfirmModal } from '../common/ConfirmModal';
import { VariableInput } from '../common/VariableInput';
import { Button, IconButton } from '../ui/Button';
import { DialogPanel } from '../ui/Dialog';
import { Select } from '../ui/Select';
import { Tabs } from '../ui/Tabs';
import { getMethodColor, openTreeRequest } from './CollectionExplorer';

// ── API contract: the comment at the top of server/src/utils/findReplace.ts ──
export type FrTarget = 'url' | 'query' | 'headers' | 'auth' | 'body' | 'preRequestScript' | 'testScript' | 'all';
type BulkTarget = Exclude<FrTarget, 'url' | 'all'>;
interface FrMatch {
  matchId: string; // unique inside its request
  field: string; key?: string; disabled?: boolean; secret?: boolean; change?: 'add' | 'update' | 'remove';
  before: string; after: string; prefix?: string; suffix?: string;
}
interface FrItem {
  id: string; name: string; path: string; method: string; folderId: string | null; version: number; matches: FrMatch[];
  unchangedReason?: string; warnings?: string[]; inheritsFrom?: { type: string; name: string } | null;
}
interface FrPreview {
  previewId: string;
  totals: { matches: number; requests: number; unchanged: number; scope: number };
  destructive: { headersDeleted: number; paramsDeleted: number; scriptsCleared: number; scriptsReplaced: number; authRemoved: number };
  items: FrItem[];
  fork: boolean;
  truncated: boolean;
  zeroLengthOnly?: boolean;
  undefinedVariables?: string[];
}

export interface FrOpen { collectionId: string; folderId?: string | null; mode?: 'text' | 'bulk'; target?: BulkTarget }

export const useFindReplace = create<{ scope: FrOpen | null; open: (s: FrOpen) => void; close: () => void }>((set) => ({
  scope: null,
  open: (scope) => set({ scope }),
  close: () => set({ scope: null }),
}));

/** D-12: editors only: Can edit on the collection (collection access), else the workspace role. */
export function useCanBulkEdit() {
  const ws = useAuthStore((s) => s.activeWorkspace);
  const user = useAuthStore((s) => s.user);
  return (collection?: Collection | null) => {
    if (user?.isSuperAdmin || !ws) return true;
    // Collection access: the tree sends the caller's access on each collection (it can raise or lower the workspace role).
    return ['editor', 'owner'].includes(collection?.myRole ?? ws.myRole);
  };
}

const TEXT_TARGETS: [FrTarget, string][] = [['url', 'URL'], ['query', 'Query'], ['headers', 'Headers'], ['auth', 'Auth'], ['body', 'Body'], ['preRequestScript', 'Pre-request Script'], ['testScript', 'Tests'], ['all', 'All']];
const BULK_TARGETS: [BulkTarget, string, string][] = [
  ['headers', 'Headers', 'Add, change or remove a header in every request, or reset all headers'],
  ['query', 'Query params', 'Add, change or remove a query param, or reset all params'],
  ['auth', 'Auth', 'Set the auth type of every request'],
  ['body', 'Body fields', 'Add, change or remove form-data / x-www-form-urlencoded fields'],
  ['preRequestScript', 'Pre-request Script', 'Add code to the Pre-request Script, or clear it'],
  ['testScript', 'Tests', 'Add code to the Tests script, or clear it'],
];
const AUTH_TYPES: [string, string][] = [['inherit', 'Inherit auth from parent'], ['none', 'No auth'], ['bearer', 'Bearer token'], ['basic', 'Basic auth'], ['apikey', 'API key']];
const AUTH_FILTERS: [string, string][] = [['any', 'Any'], ['hasCredentials', 'Has own credentials'], ['inherit', 'Inherit'], ['none', 'None'], ['bearer', 'Bearer'], ['basic', 'Basic'], ['apikey', 'API key'], ['oauth2', 'OAuth 2.0']];
const WARNINGS: Record<string, string> = { unsavedTab: 'unsaved changes in your tab', invalidJson: 'invalid JSON after replace', undefinedVariable: 'undefined variable', soapEdited: 'WSDL request' };
const FORK_WARNING = 'This collection is a fork. Changed requests stop receiving updates from the source collection.';
const WSDL_WARNING = 'These requests will count as edited in the next Refresh WSDL';
const PAGE = 500;

const plural = (n: number, word: string, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;
const ROW_GROUPS: Record<string, string> = { params: 'Query', headers: 'Headers', formData: 'Body', urlencoded: 'Body' };

/** 'headers.value' of the row Authorization -> 'Headers › Authorization (value)'. */
function fieldLabel({ field, key }: FrMatch): string {
  if (field === 'url') return 'URL';
  if (field === 'auth') return 'Auth';
  if (field === 'preRequestScript') return 'Pre-request Script';
  if (field === 'testScript') return 'Tests';
  const parts = field.split('.');
  if (parts[0] === 'auth') return `Auth › ${parts[2]}`;
  if (field === 'body.raw') return 'Body';
  if (parts[1] === 'graphql') return `Body › ${parts[2] === 'query' ? 'Query' : 'Variables'}`;
  const group = ROW_GROUPS[parts[0] === 'body' ? parts[1] : parts[0]] ?? parts[0];
  const side = parts[parts.length - 1];
  return `${group} › ${key ?? ''}${side === 'key' || side === 'value' ? ` (${side})` : ''}`;
}
const fieldGroup = (m: FrMatch) => fieldLabel(m).split(' › ')[0];
const authLabel = (type: string) => AUTH_TYPES.find(([id]) => id === type)?.[1] ?? type;
const inputClass = 'w-full border border-border rounded px-3 py-1.5 text-sm bg-background text-text focus-visible:border-focus';

const initialForm = {
  find: '', replace: '', matchCase: false, wholeWord: false, regex: false, textTarget: 'all' as FrTarget,
  action: 'set' as 'set' | 'remove' | 'reset', key: '', value: '', keyMode: 'orCreate' as 'orCreate' | 'existingOnly', removeSoap: false,
  authType: 'bearer', token: '', prefix: 'Bearer', username: '', password: '', apiKey: '', apiValue: '', apiIn: 'header' as 'header' | 'query', onlyIf: 'any',
  scriptAction: 'add' as 'add' | 'clear', position: 'end' as 'start' | 'end' | 'replace', code: '',
};
type Form = typeof initialForm;

function buildAuth(f: Form): RequestAuth {
  if (f.authType === 'bearer') return { type: 'bearer', bearer: { token: f.token, prefix: f.prefix } };
  if (f.authType === 'basic') return { type: 'basic', basic: { username: f.username, password: f.password } };
  if (f.authType === 'apikey') return { type: 'apikey', apikey: { key: f.apiKey, value: f.apiValue, in: f.apiIn } };
  return { type: f.authType as 'inherit' | 'none' };
}

/** The request body of the preview, or null when the form does not describe a change yet. */
function buildQuery(mode: 'text' | 'bulk', f: Form, target: BulkTarget | null): { target: FrTarget; op: any } | null {
  if (mode === 'text') {
    if (!f.find) return null;
    return { target: f.textTarget, op: { kind: 'text', find: f.find, replace: f.replace, matchCase: f.matchCase, wholeWord: f.wholeWord, regex: f.regex } };
  }
  if (!target) return null;
  if (target === 'auth') {
    const onlyIfType = f.onlyIf === 'any' ? undefined : [f.onlyIf];
    return { target, op: { kind: 'setAuth', auth: buildAuth(f), onlyIfType } };
  }
  if (target === 'preRequestScript' || target === 'testScript') {
    if (f.scriptAction === 'clear') return { target, op: { kind: 'clearScript' } };
    return f.code.trim() ? { target, op: { kind: 'addSnippet', code: f.code, position: f.position } } : null;
  }
  if (f.action === 'reset' && target !== 'body') return { target, op: { kind: 'reset', ...(target === 'headers' && { removeSoapHeaders: f.removeSoap }) } };
  const key = f.key.trim();
  if (!key) return null;
  return { target, op: f.action === 'remove' ? { kind: 'removeKey', key } : { kind: 'addOrSet', key, value: f.value, mode: f.keyMode } };
}

/**
 * Dismissed matches, moved onto a newer preview of the same search. A matchId ends in a character offset, so it shifts
 * when something before it in the same field is replaced. Ids are carried only when the request is unchanged, or when
 * the one change is the replace made here and the other matches line up; otherwise the whole request is dismissed, so
 * that nothing the user dismissed is ever replaced.
 */
function carryDismissals(prev: FrItem[], next: FrItem[], dismissed: Set<string>, applied: Set<string>) {
  const ids = new Set<string>();
  const requests: string[] = [];
  const sig = (list: FrMatch[]) => JSON.stringify(list.map((m) => [m.matchId.slice(0, m.matchId.lastIndexOf(':')), m.before]));
  for (const old of prev) {
    const mine = (m: FrMatch) => dismissed.has(`${old.id}|${m.matchId}`);
    if (!old.matches.some(mine)) continue;
    const now = next.find((it) => it.id === old.id);
    const left = old.matches.filter((m) => !applied.has(`${old.id}|${m.matchId}`));
    if (now && now.version === old.version) old.matches.filter(mine).forEach((m) => ids.add(`${old.id}|${m.matchId}`));
    else if (now && left.length < old.matches.length && now.version === old.version + 1 && sig(left) === sig(now.matches)) {
      left.forEach((m, i) => { if (mine(m)) ids.add(`${old.id}|${now.matches[i].matchId}`); });
    } else requests.push(old.id);
  }
  return { ids, requests };
}

/** Old text struck through, new text highlighted; text matches come with a little context around them. */
function Diff({ m }: { m: FrMatch }) {
  const show = (t: string) => (m.field === 'auth' ? authLabel(t) : t.replace(/\r?\n/g, '⏎').slice(0, 200));
  return (
    <span className="font-mono break-all">
      {m.prefix && show(m.prefix)}
      {m.before && <del className="bg-danger-subtle text-danger">{show(m.before)}</del>}
      {!!m.change && !!m.before && !!m.after && ' → '}
      {m.after && <ins className="bg-success-subtle text-success no-underline">{show(m.after)}</ins>}
      {m.suffix && show(m.suffix)}
      {m.change === 'add' && <span className="ml-2 font-sans text-2xs text-text-muted">(new)</span>}
      {m.change === 'remove' && <span className="ml-2 font-sans text-2xs text-danger">deleted</span>}
      {m.secret && <span className="ml-2 font-sans text-2xs px-1 rounded border border-border text-text-muted">secret value</span>}
    </span>
  );
}

function Segmented<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs text-text-muted">{label}</span>
      <div role="group" aria-label={label} className="flex border border-border rounded overflow-hidden w-fit">
        {options.map(([id, text]) => (
          <button key={id} type="button" aria-pressed={value === id} onClick={() => onChange(id)}
            className={`px-3 py-1.5 text-sm border-r border-border last:border-r-0 ${value === id ? 'bg-primary-strong text-white' : 'hover:bg-hover'}`}>{text}</button>
        ))}
      </div>
    </div>
  );
}

/** A credential field: dots until the eye is pressed, with the same {{variable}} help as the request's Auth tab (UX-J9). */
function SecretField({ label, value, placeholder, onChange }: { label: string; value: string; placeholder: string; onChange: (v: string) => void }) {
  const [show, setShow] = useState(false);
  return (
    <div className="flex flex-col gap-1 flex-1 min-w-48">
      <span className="text-xs text-text-muted" aria-hidden="true">{label}</span>
      <div className="flex items-center gap-1">
        <VariableInput aria-label={label} mono type={show ? 'text' : 'password'} autoComplete="new-password" value={value} onChange={onChange} placeholder={placeholder} className="flex-1 min-w-0 border border-border rounded bg-background" />
        <IconButton onClick={() => setShow((s) => !s)} title={show ? 'Hide value' : 'Show value'} aria-label={show ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`} className="text-text-muted">
          {show ? <EyeOff size={15} aria-hidden="true" /> : <Eye size={15} aria-hidden="true" />}
        </IconButton>
      </div>
    </div>
  );
}

function Labelled({ label, children, className = 'flex-1 min-w-48' }: { label: string; children: React.ReactNode; className?: string }) {
  return <label className={`flex flex-col gap-1 ${className}`}><span className="text-xs text-text-muted">{label}</span>{children}</label>;
}

export function FindReplaceHost() {
  const scope = useFindReplace((s) => s.scope);
  return scope ? <FindReplaceDialog scope={scope} /> : null;
}

function FindReplaceDialog({ scope }: { scope: FrOpen }) {
  const close = useFindReplace((s) => s.close);
  const navigate = useNavigate();
  const { collections } = useCollectionStore();
  const { folders, requests } = useLoadedTree();
  const collection = collections.find((c) => c._id === scope.collectionId);
  const folder = scope.folderId ? folders.find((x) => x._id === scope.folderId) : undefined;
  const scopeName = folder?.name ?? collection?.name ?? 'this collection';

  const [mode, setMode] = useState<'text' | 'bulk'>(scope.mode ?? 'text');
  const [target, setTarget] = useState<BulkTarget | null>(scope.target ?? null);
  const [form, setForm] = useState<Form>(initialForm);
  const set = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }));
  const [result, setResult] = useState<{ key: string; data?: FrPreview; error?: string } | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [dismissed, setDismissed] = useState<Set<string>>(new Set()); // requestId|matchId
  const [dismissedRequests, setDismissedRequests] = useState<Set<string>>(new Set());
  const [shown, setShown] = useState(PAGE);
  const [confirm, setConfirm] = useState<{ requestId?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [unchangedOpen, setUnchangedOpen] = useState(false);

  const query = buildQuery(mode, form, target);
  const queryKey = query ? JSON.stringify(query) : '';
  const url = `/collections/${scope.collectionId}/find-replace`;

  // Dismissals belong to a search (not to the replacement text): they survive the re-preview after an apply.
  const matchKey = query?.op.kind === 'text' ? JSON.stringify({ ...query, op: { ...query.op, replace: '' } }) : queryKey;
  const last = useRef<{ key: string; items: FrItem[] } | null>(null);
  const applied = useRef(new Set<string>()); // requestId|matchId replaced since `last`

  useEffect(() => {
    setDismissed(new Set());
    setDismissedRequests(new Set());
    setShown(PAGE);
    last.current = null;
  }, [matchKey]);

  useEffect(() => {
    if (!queryKey) { setResult(null); return; }
    let stale = false;
    const timer = setTimeout(async () => {
      const dirtyRequestIds = useRequestStore.getState().tabs.filter((t) => t.isDirty && t._id).map((t) => t._id!);
      try {
        const { data } = await api.post(`${url}/preview`, { ...JSON.parse(queryKey), folderId: scope.folderId ?? null, dirtyRequestIds });
        if (stale) return;
        if (last.current?.key === matchKey) {
          const carried = carryDismissals(last.current.items, data.items, dismissed, applied.current);
          setDismissed(carried.ids);
          setDismissedRequests((s) => new Set([...s, ...carried.requests]));
        }
        last.current = { key: matchKey, items: data.items };
        applied.current = new Set();
        setResult({ key: queryKey, data });
      } catch (e: any) {
        if (!stale) setResult({ key: queryKey, error: e.response?.data?.message || 'Search failed' });
      }
    }, 300);
    return () => { stale = true; clearTimeout(timer); };
  }, [queryKey, refresh, url, scope.folderId]);

  let regexError = '';
  if (mode === 'text' && form.regex && form.find) {
    try { new RegExp(form.find); } catch (e: any) { regexError = `Invalid regular expression: ${String(e.message).replace(/^Invalid regular expression: /, '')}`; }
  }
  // A result for an older form is never shown or applied.
  const data = !regexError && result?.key === queryKey ? result.data : undefined;
  const error = !regexError && result?.key === queryKey ? result.error : undefined;

  const changed = useMemo(() => (data?.items ?? [])
    .map((it) => ({ ...it, matches: it.matches.filter((m) => !dismissed.has(`${it.id}|${m.matchId}`)) }))
    .filter((it) => it.matches.length && !dismissedRequests.has(it.id)), [data, dismissed, dismissedRequests]);
  const unchanged = (data?.items ?? []).filter((it) => it.unchangedReason);
  const dismissedCount = dismissed.size + dismissedRequests.size;
  const listedMatches = changed.reduce((n, it) => n + it.matches.length, 0);
  // When the server cut the list (too much to apply), its totals are the real numbers.
  const matchCount = data?.truncated && !dismissedCount ? data.totals.matches : listedMatches;
  const requestCount = data?.truncated && !dismissedCount ? data.totals.requests : changed.length;

  // Nothing is saved until Replace/Apply, so closing never asks.
  const requestClose = close;
  // A confirm on top handles its own Escape; this listener was added first, so it must stand down.
  useEscape(confirm ? undefined : requestClose);

  const apply = async (body: object, replaced: FrItem[], message: (changed: { requests: number; matches: number }) => string) => {
    setBusy(true);
    const toast = useToastStore.getState().addToast;
    try {
      const { data: res } = await api.post(`${url}/apply`, { previewId: data!.previewId, ...body });
      toast('success', message(res.changed));
      applied.current = new Set(replaced.flatMap((it) => it.matches.map((m) => `${it.id}|${m.matchId}`)));
    } catch (e: any) {
      toast('error', e.response?.data?.message || 'Could not apply the changes');
    }
    setBusy(false);
    setConfirm(null);
    setResult(null);
    setRefresh((n) => n + 1);
  };

  /** What to send so that dismissed matches and requests are left out. */
  const selection = () => {
    if (!dismissed.size) return dismissedRequests.size ? { exclude: [...dismissedRequests] } : {};
    const include: Record<string, 'all' | string[]> = {};
    for (const it of changed) {
      const full = data!.items.find((x) => x.id === it.id)!.matches.length === it.matches.length;
      include[it.id] = full ? 'all' : it.matches.map((m) => m.matchId);
    }
    return { include };
  };

  const applyMessage = (c: { requests: number; matches: number }) => (mode === 'text'
    ? `Replaced ${plural(c.matches, 'match', 'matches')} in ${plural(c.requests, 'request')}`
    : `Updated ${plural(c.requests, 'request')}`);

  const open = (item: FrItem) => {
    const known = requests.find((r) => r._id === item.id);
    void openTreeRequest(known ?? { _id: item.id, name: item.name, method: item.method, collectionId: scope.collectionId, folderId: item.folderId, order: 0 }, navigate);
  };

  // ── Confirm dialog ──
  const confirmItems = confirm?.requestId ? changed.filter((it) => it.id === confirm.requestId) : changed;
  const confirmMatches = confirm?.requestId ? confirmItems[0]?.matches.length ?? 0 : matchCount;
  const confirmRequests = confirm?.requestId ? 1 : requestCount;
  const targetLabel = BULK_TARGETS.find(([id]) => id === target)?.[1] ?? '';
  const inRequests = `in ${plural(confirmRequests, 'request')}`;
  const op = query?.op;
  const summary = !op ? '' : op.kind === 'text' ? <>Replace <b>{plural(confirmMatches, 'match', 'matches')}</b> in <b>{plural(confirmRequests, 'request')}</b></>
    : op.kind === 'addOrSet' ? <>Set <b>{op.key}</b> = <b>{op.value}</b> {inRequests}</>
    : op.kind === 'removeKey' ? <>Remove <b>{op.key}</b> from {plural(confirmRequests, 'request')}</>
    : op.kind === 'reset' ? `Reset ${target === 'query' ? 'query params' : 'headers'} ${inRequests}`
    : op.kind === 'setAuth' ? <>Set auth to <b>{authLabel(op.auth.type)}</b> {inRequests}</>
    : op.kind === 'clearScript' ? `Clear the ${targetLabel} script ${inRequests}`
    : `Add code (${op.position === 'end' ? 'at the end' : op.position === 'start' ? 'at the start' : 'replacing the script'}) to the ${targetLabel} script ${inRequests}`;
  const breakdown = Object.entries(confirmItems.flatMap((it) => it.matches).reduce<Record<string, number>>((acc, m) => {
    acc[fieldGroup(m)] = (acc[fieldGroup(m)] ?? 0) + 1;
    return acc;
  }, {})).map(([k, n]) => `${k}: ${n}`).join(' · ');
  const d = data?.destructive;
  const emptied = op?.kind === 'text' && !op.replace;
  const destructive = [
    emptied && `Deletes the found text (Replace is empty) in ${plural(confirmMatches, 'place')}`,
    !confirm?.requestId && !!d?.headersDeleted && `Deletes ${plural(d.headersDeleted, 'header')}`,
    !confirm?.requestId && !!d?.paramsDeleted && `Deletes ${plural(d.paramsDeleted, 'query param')}`,
    !confirm?.requestId && !!d?.scriptsCleared && `Clears the script of ${plural(d.scriptsCleared, 'request')}`,
    !confirm?.requestId && !!d?.scriptsReplaced && `Replaces the whole script in ${plural(d.scriptsReplaced, 'request')}`,
    !confirm?.requestId && !!d?.authRemoved && `Removes auth from ${plural(d.authRemoved, 'request')}`,
    op?.kind === 'removeKey' && target === 'body' && `Deletes ${plural(confirmMatches, 'form field')}`,
  ].filter(Boolean) as string[];
  const danger = destructive.length > 0 || ['reset', 'removeKey', 'clearScript'].includes(op?.kind) || op?.position === 'replace' || op?.auth?.type === 'none';
  const has = (w: string) => confirmItems.filter((it) => it.warnings?.includes(w)).length;
  const warnings = [
    has('unsavedTab') && `${plural(has('unsavedTab'), 'request')} with unsaved changes in your tab. The tab will ask whether to load the new version.`,
    data?.fork && 'Changed requests stop receiving updates from the source collection',
    has('soapEdited') && WSDL_WARNING,
    !!data?.undefinedVariables?.length && `${data.undefinedVariables.map((n) => `{{${n}}}`).join(', ')} not defined in any scope`,
    has('invalidJson') && `Leaves invalid JSON in ${plural(has('invalidJson'), 'request')}`,
  ].filter(Boolean) as string[];

  const hasSoap = !!(collection as any)?.hasSchemas || requests.some((r: any) => r.collectionId === scope.collectionId && r.settings?.schema);
  const isScript = target === 'preRequestScript' || target === 'testScript';
  const noun = target === 'headers' ? 'Header' : target === 'query' ? 'Param' : 'Field';

  const toggle = (key: 'matchCase' | 'wholeWord' | 'regex', text: string, label: string) => (
    <button type="button" title={label} aria-label={label} aria-pressed={form[key]} onClick={() => set({ [key]: !form[key] })}
      className={`h-6 min-w-6 pointer-coarse:h-11 pointer-coarse:min-w-11 px-1 rounded text-xs font-mono ${form[key] ? 'bg-primary-strong text-white' : 'text-text-muted hover:bg-hover'}`}>{text}</button>
  );

  // One Tab stop for the group; the arrow keys move and choose, as in a native radio group.
  const radioArrows = (e: React.KeyboardEvent<HTMLElement>) => {
    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    const radios = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    const at = radios.indexOf(e.target as HTMLButtonElement);
    if (!step || at < 0) return;
    e.preventDefault();
    const next = radios[(at + step + radios.length) % radios.length];
    next.focus();
    next.click();
  };

  const chip = (selected: boolean, label: string, onClick: () => void, count?: number) => (
    <button key={label} type="button" role="radio" aria-checked={selected} tabIndex={selected ? 0 : -1} onClick={onClick}
      className={`px-3 py-1 pointer-coarse:min-h-11 pointer-coarse:min-w-11 rounded-full text-xs border ${selected ? 'border-primary bg-primary/15 text-text' : 'border-border text-text-muted hover:bg-hover'}`}>
      {label}{count ? <span className="ml-1 text-text-muted">{count}</span> : null}
    </button>
  );
  const chipCount = (label: string) => (mode === 'text' && form.textTarget === 'all' && data
    ? data.items.reduce((n, it) => n + it.matches.filter((m) => label === 'All' || fieldGroup(m) === label).length, 0)
    : undefined);

  const status = () => {
    if (regexError) return null;
    if (error) return <span className="text-danger">{error}</span>;
    if (!query) return null;
    if (!data) return 'Searching…';
    if (!data.totals.requests) return mode === 'text' ? null : 'Nothing to change';
    return mode === 'text'
      ? <><b>{matchCount}{data.truncated && !dismissedCount ? '+' : ''}</b> {matchCount === 1 ? 'match' : 'matches'} in <b>{requestCount}</b> {requestCount === 1 ? 'request' : 'requests'}</>
      : <>Will change <b>{requestCount}</b> of <b>{data.totals.scope}</b> requests</>;
  };

  const emptyScope = !!data && !data.totals.scope;

  const warningBadges = (it: FrItem) => it.warnings?.map((w) => (
    <span key={w} className="text-2xs px-1.5 py-0.5 rounded bg-warning-subtle text-text">{WARNINGS[w] ?? w}</span>
  ));
  const pathOf = (it: FrItem) => [collection?.name, ...(it.path ? it.path.split(' / ') : [])].join(' › ');

  let rowsLeft = shown;

  return (
    <ModalOverlay onClick={requestClose} role="presentation">
      <DialogPanel data-testid="find-replace-dialog" role="dialog" aria-modal="true" aria-labelledby="fr-title"
        className="max-w-[940px] h-[min(740px,94vh)]" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-2 px-4 py-3 border-b border-border">
          <h2 id="fr-title" className="text-base font-semibold mr-auto min-w-0 truncate">
            Find and replace in <b><bdi>{collection?.name}</bdi></b>{folder && <> › <b><bdi>{folder.name}</bdi></b></>}
          </h2>
          <IconButton aria-label="Close" variant="ghost" size="sm" onClick={requestClose}><X size={16} aria-hidden="true" /></IconButton>
        </div>
        <Tabs ariaLabel="Find and replace mode" value={mode} onChange={(id) => setMode(id as 'text' | 'bulk')} className="px-4"
          items={[
            { id: 'text', label: 'Find and replace text', icon: <Search size={14} aria-hidden="true" />, testId: 'fr-tab-find' },
            { id: 'bulk', label: 'Find and replace fields (set, add, remove)', icon: <Pencil size={14} aria-hidden="true" />, testId: 'fr-tab-bulk' },
          ]} />

        {mode === 'bulk' && !target ? (
          <div className="flex-1 overflow-y-auto p-4">
            <p className="text-sm mb-3">What do you want to change in <b><bdi>{scopeName}</bdi></b>?</p>
            <div className="grid sm:grid-cols-2 gap-3">
              {BULK_TARGETS.map(([id, label, text]) => (
                <button key={id} type="button" data-testid={`bulk-pick-${id}`} onClick={() => setTarget(id)}
                  className="text-left border border-border rounded-lg p-3 hover:bg-hover">
                  <span className="block text-sm font-semibold">{label}</span>
                  <span className="block text-xs text-text-muted mt-1">{text}</span>
                </button>
              ))}
            </div>
          </div>
        ) : (
          <>
            <div className="px-4 py-3 border-b border-border flex flex-col gap-3">
              <div role="radiogroup" aria-label={mode === 'text' ? 'Search in' : 'Change'} onKeyDown={radioArrows} className="flex flex-wrap items-center gap-1.5">
                <span className="text-xs text-text-muted mr-1">{mode === 'text' ? 'Search in' : 'Change'}</span>
                {mode === 'text'
                  ? TEXT_TARGETS.map(([id, label]) => chip(form.textTarget === id, label, () => set({ textTarget: id }), chipCount(label)))
                  : BULK_TARGETS.map(([id, label]) => chip(target === id, label, () => setTarget(id)))}
              </div>

              {mode === 'text' && (
                <div className="flex flex-wrap gap-3 items-start">
                  <div className="flex flex-col gap-1 flex-1 min-w-60">
                    <label htmlFor="fr-find" className="text-xs text-text-muted">Find</label>
                    <div className="flex items-center gap-0.5 border border-border rounded pr-1 bg-background focus-within:border-focus">
                      <input id="fr-find" autoFocus value={form.find} maxLength={1000} placeholder="Find" spellCheck={false} autoComplete="off"
                        dir="auto" aria-invalid={!!regexError} onChange={(e) => set({ find: e.target.value })} className="flex-1 min-w-0 px-3 py-1.5 text-sm font-mono bg-transparent outline-none" />
                      {toggle('matchCase', 'Aa', 'Match case')}
                      {toggle('wholeWord', 'ab', 'Whole word')}
                      {toggle('regex', '.*', 'Use regular expression')}
                    </div>
                    {regexError && <span role="alert" className="text-xs text-danger">{regexError}</span>}
                  </div>
                  <Labelled label="Replace with" className="flex-1 min-w-60">
                    <input dir="auto" value={form.replace} maxLength={10000} placeholder="Replace" spellCheck={false} autoComplete="off"
                      onChange={(e) => set({ replace: e.target.value })} className={`${inputClass} font-mono`} />
                  </Labelled>
                </div>
              )}

              {mode === 'bulk' && (target === 'headers' || target === 'query' || target === 'body') && (
                <>
                  <Segmented label="Action" value={target === 'body' && form.action === 'reset' ? 'set' : form.action} onChange={(action) => set({ action })}
                    options={target === 'body' ? [['set', 'Add or set'], ['remove', 'Remove']] : [['set', 'Add or set'], ['remove', 'Remove'], ['reset', 'Reset all']]} />
                  {form.action === 'reset' && target !== 'body' ? (
                    <div className="text-xs text-text-muted">
                      <p>{target === 'headers'
                        ? 'Deletes every saved header row. Headers added when sending (Authorization from Auth, Content-Type from Body, cookies) are not saved here and keep working.'
                        : 'Deletes every query param and removes the query from the URL.'}</p>
                      {target === 'headers' && hasSoap && (
                        <label className="flex items-center gap-2 mt-2 text-text">
                          <input type="checkbox" checked={form.removeSoap} onChange={(e) => set({ removeSoap: e.target.checked })} />
                          Also remove SOAP headers (Content-Type, SOAPAction)
                        </label>
                      )}
                    </div>
                  ) : (
                    <div className="flex flex-wrap gap-3 items-end">
                      <Labelled label={`${noun} name`}>
                        <input value={form.key} maxLength={1000} spellCheck={false} autoComplete="off" onChange={(e) => set({ key: e.target.value })}
                          placeholder={target === 'headers' ? 'X-Tenant' : target === 'query' ? 'limit' : 'currency'} className={`${inputClass} font-mono`} />
                      </Labelled>
                      {form.action !== 'remove' && (
                        <>
                          <div className="flex flex-col gap-1 flex-1 min-w-48">
                            <span className="text-xs text-text-muted">Value</span>
                            <VariableInput aria-label="Value" mono value={form.value} onChange={(value: string) => set({ value })} placeholder="value or {{variable}}" className="border border-border rounded bg-background" />
                          </div>
                          <Segmented label="If it is missing" value={form.keyMode} onChange={(keyMode) => set({ keyMode })} options={[['orCreate', 'Replace or create'], ['existingOnly', 'Replace existing only']]} />
                        </>
                      )}
                    </div>
                  )}
                  {target === 'body' && <p className="text-xs text-text-muted">Applies to form-data and x-www-form-urlencoded bodies.</p>}
                </>
              )}

              {mode === 'bulk' && target === 'auth' && (
                <div className="flex flex-wrap gap-3 items-end">
                  <Labelled label="Set auth to">
                    <Select id="frAuthType" className="w-full" value={form.authType} onChange={(e) => set({ authType: e.target.value })}>
                      {AUTH_TYPES.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
                    </Select>
                  </Labelled>
                  {form.authType === 'bearer' && (
                    <>
                      <SecretField label="Token" value={form.token} placeholder="{{token}}" onChange={(token) => set({ token })} />
                      <Labelled label="Prefix" className="w-28 max-sm:w-full"><input value={form.prefix} onChange={(e) => set({ prefix: e.target.value })} className={inputClass} /></Labelled>
                    </>
                  )}
                  {form.authType === 'basic' && (
                    <>
                      <Labelled label="Username"><input value={form.username} placeholder="{{user}}" onChange={(e) => set({ username: e.target.value })} className={`${inputClass} font-mono`} /></Labelled>
                      <SecretField label="Password" value={form.password} placeholder="{{pass}}" onChange={(password) => set({ password })} />
                    </>
                  )}
                  {form.authType === 'apikey' && (
                    <>
                      <Labelled label="Key"><input value={form.apiKey} placeholder="X-API-Key" onChange={(e) => set({ apiKey: e.target.value })} className={`${inputClass} font-mono`} /></Labelled>
                      <SecretField label="Value" value={form.apiValue} placeholder="{{apiKey}}" onChange={(apiValue) => set({ apiValue })} />
                      <Labelled label="Add to" className="w-36 max-sm:w-full">
                        <Select className="w-full" value={form.apiIn} onChange={(e) => set({ apiIn: e.target.value as 'header' | 'query' })}>
                          <option value="header">Header</option><option value="query">Query params</option>
                        </Select>
                      </Labelled>
                    </>
                  )}
                  <Labelled label="Only requests whose auth is currently" className="w-60 max-sm:w-full">
                    <Select className="w-full" value={form.onlyIf} onChange={(e) => set({ onlyIf: e.target.value })}>
                      {AUTH_FILTERS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
                    </Select>
                  </Labelled>
                </div>
              )}

              {mode === 'bulk' && isScript && (
                <>
                  <div className="flex flex-wrap gap-4">
                    <Segmented label="Action" value={form.scriptAction} onChange={(scriptAction) => set({ scriptAction })} options={[['add', 'Add code'], ['clear', 'Clear script']]} />
                    {form.scriptAction === 'add' && (
                      <Segmented label="Position" value={form.position} onChange={(position) => set({ position })} options={[['start', 'At the start'], ['end', 'At the end'], ['replace', 'Replace the script']]} />
                    )}
                  </div>
                  {form.scriptAction === 'add' && (
                    <textarea aria-label="Code to add" value={form.code} maxLength={100000} rows={4} spellCheck={false} onChange={(e) => set({ code: e.target.value })}
                      placeholder="pm.test('Status is 200', () => pm.response.to.have.status(200));" className={`${inputClass} font-mono`} />
                  )}
                </>
              )}

              <div className="flex flex-wrap items-center gap-3 text-sm min-h-5" aria-live="polite">
                <span data-testid="fr-count">{status()}</span>
                {dismissedCount > 0 && (
                  <span className="text-xs text-text-muted">{dismissedCount} dismissed <button type="button" className="underline" onClick={() => { setDismissed(new Set()); setDismissedRequests(new Set()); }}>Show again</button></span>
                )}
              </div>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto p-4 flex flex-col gap-3">
              {data?.fork && <div className="text-xs rounded border border-warning/30 bg-warning-subtle px-3 py-2">{FORK_WARNING}</div>}
              {data?.items.some((it) => it.warnings?.includes('soapEdited')) && <div className="text-xs rounded border border-info/30 bg-info-subtle px-3 py-2">{WSDL_WARNING}</div>}

              {!query && !regexError && (
                <p className="text-sm text-text-muted">{mode === 'text'
                  ? `Type above to search ${form.textTarget === 'all' ? 'URLs, params, headers, auth, bodies and scripts' : TEXT_TARGETS.find(([id]) => id === form.textTarget)![1]} in ${scopeName}.`
                  : isScript ? 'Write the code to add to see which items change.' : 'Enter a name to see which items change.'}</p>
              )}
              {emptyScope && <p className="text-sm text-text-muted">{scope.folderId ? 'No requests in this folder' : 'No requests in this collection'}</p>}
              {data && !emptyScope && !changed.length && !dismissedCount && (
                mode === 'text'
                  ? data.zeroLengthOnly ? <p className="text-sm text-text-muted">This pattern matches empty text</p>
                  : <div className="text-sm"><p className="font-semibold">No results</p><p className="text-text-muted">Search is on saved request values; {'{{variables}}'} are not resolved, and folder and collection settings are not searched</p></div>
                  : <p className="text-sm text-text-muted">No item in <bdi>{scopeName}</bdi> needs this change.</p>
              )}

              {changed.map((it) => {
                if (rowsLeft <= 0) return null;
                const rows = it.matches.slice(0, rowsLeft);
                rowsLeft -= rows.length;
                return (
                  <section key={it.id} className="border border-border rounded-lg shrink-0" aria-label={it.name}>
                    <header className="flex flex-wrap items-center gap-2 px-3 py-2 bg-surface rounded-t-lg">
                      <span className={`text-xs font-semibold ${getMethodColor(it.method)}`}>{it.method}</span>
                      <button type="button" title={`Open ${it.name}`} onClick={() => open(it)} dir="auto" className="text-sm font-semibold hover:underline">{it.name}</button>
                      <span className="text-xs text-text-muted mr-auto">{pathOf(it)}</span>
                      {warningBadges(it)}
                      {mode === 'text' && <button type="button" className="text-xs text-primary-strong dark:text-primary hover:underline" disabled={busy} onClick={() => setConfirm({ requestId: it.id })}>Replace in this request</button>}
                      <IconButton aria-label={`Dismiss ${it.name}`} variant="ghost" size="sm" onClick={() => setDismissedRequests((s) => new Set(s).add(it.id))}><X size={14} aria-hidden="true" /></IconButton>
                    </header>
                    {it.inheritsFrom !== undefined && (
                      <div className="px-3 py-1.5 border-t border-border text-xs text-text-muted">
                        {it.inheritsFrom ? `will use: ${authLabel(it.inheritsFrom.type)} from ${it.inheritsFrom.name}` : 'will use: nothing (no auth to inherit)'}
                      </div>
                    )}
                    {rows.map((m) => (
                      <div key={m.matchId} data-testid="fr-match" className="grid grid-cols-[200px_1fr_auto] max-md:grid-cols-1 gap-2 items-center px-3 py-1.5 border-t border-border text-xs">
                        <span className="text-text-muted break-words">{fieldLabel(m)}{m.disabled && <span className="ml-1 text-2xs px-1 rounded border border-border">disabled</span>}</span>
                        <Diff m={m} />
                        {mode === 'text' && (
                          <span className="flex items-center gap-1 justify-self-end">
                            <Button variant="secondary" size="sm" disabled={busy} aria-label={`Replace: ${fieldLabel(m)} in ${it.name}`} onClick={() => apply({ include: { [it.id]: [m.matchId] } }, [{ ...it, matches: [m] }], () => 'Replaced 1 match')}>Replace</Button>
                            <IconButton aria-label="Dismiss match" variant="ghost" size="sm" onClick={() => setDismissed((s) => new Set(s).add(`${it.id}|${m.matchId}`))}><X size={14} aria-hidden="true" /></IconButton>
                          </span>
                        )}
                      </div>
                    ))}
                  </section>
                );
              })}
              {listedMatches > shown && <Button variant="secondary" size="sm" className="self-center" onClick={() => setShown((n) => n + PAGE)}>Show more</Button>}
              {data?.truncated && <p role="alert" className="text-sm text-danger">Too many matches to apply at once. Narrow the search to a folder.</p>}

              {mode === 'bulk' && !!(unchanged.length || dismissedRequests.size) && (
                <div className="text-xs">
                  <button type="button" aria-expanded={unchangedOpen} onClick={() => setUnchangedOpen((o) => !o)} className="flex items-center gap-1 text-text-muted">
                    {unchangedOpen ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
                    Unchanged ({unchanged.length + dismissedRequests.size})
                  </button>
                  {unchangedOpen && (
                    <ul className="mt-1 flex flex-col gap-1">
                      {unchanged.map((it) => <li key={it.id}><b><bdi>{it.name}</bdi></b> <span className="text-text-muted">{it.unchangedReason}</span></li>)}
                      {data?.items.filter((it) => dismissedRequests.has(it.id)).map((it) => (
                        <li key={it.id}><b><bdi>{it.name}</bdi></b> <span className="text-text-muted">dismissed</span>{' '}
                          <button type="button" className="underline" onClick={() => setDismissedRequests((s) => { const n = new Set(s); n.delete(it.id); return n; })}>Restore</button></li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>
          </>
        )}

        <div className="flex justify-end gap-2 px-4 py-3 border-t border-border">
          <Button variant="secondary" onClick={requestClose}>Close</Button>
          {mode === 'text'
            ? <Button data-testid="fr-replace-all" disabled={busy || !matchCount || data?.truncated} onClick={() => setConfirm({})}>Replace all</Button>
            : <Button data-testid="fr-apply" disabled={busy || !requestCount || data?.truncated} onClick={() => setConfirm({})}>Apply to {plural(requestCount, 'request')}</Button>}
        </div>

        {/* The confirm is a portal, but React bubbles its clicks through the panel, which stops them before the backdrop.
            No wrapper next to the panel: on phones the bottom-sheet rule makes every overlay child full width. */}
        {confirm && data && (
          <ConfirmModal
            testId="fr-confirm"
            title={mode === 'bulk' ? 'Apply changes?' : confirm.requestId ? `Replace in ${confirmItems[0]?.name}?` : 'Replace all?'}
            message={summary}
            confirmLabel={mode === 'text' ? 'Replace' : 'Apply'}
            tone={danger ? 'danger' : 'primary'}
            enterConfirms={false}
            onCancel={() => setConfirm(null)}
            onConfirm={() => apply(confirm.requestId ? { include: { [confirm.requestId]: confirmItems[0].matches.map((m) => m.matchId) } } : selection(), confirmItems, applyMessage)}
          >
            <div className="text-sm mb-6 flex flex-col gap-2">
              {breakdown && <p className="text-text-muted">{breakdown}</p>}
              {destructive.map((line) => <p key={line} className="font-semibold text-danger">{line}</p>)}
              {warnings.map((line) => <p key={line} className="rounded bg-warning-subtle px-2 py-1">{line}</p>)}
              <p>This cannot be undone.</p>
            </div>
          </ConfirmModal>
        )}
      </DialogPanel>
    </ModalOverlay>
  );
}
