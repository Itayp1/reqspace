import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, ChevronRight, Copy, Eye, EyeOff, File, PanelRight, Pencil, Plus, X } from 'lucide-react';
import { useAuthStore } from '../../store/authStore';
import { useCollectionStore, type Collection } from '../../store/collectionStore';
import { useEnvironmentStore } from '../../store/environmentStore';
import { useRequestStore } from '../../store/requestStore';
import { useToastStore } from '../../store/toastStore';
import { isWatchOpen, setWatched, useWatched, useWatchStore, WATCH_MAX, WATCH_MIN } from '../../store/watchStore';
import { readWatched, SCOPE_LABEL, watchId, type Watched, type WatchItem } from '../../utils/watch';
import { sessionCollectionVersion, subscribeSessionCollection, type VarScope } from '../../utils/variables';
import { saveVariable, sizeLabel } from '../../utils/saveVariable';
import { apiErrorMessage } from '../../utils/apiError';
import { canEditCollection } from '../../utils/collectionAccess';
import { useEscape } from '../../hooks/useEscape';
import { useFloating } from '../common/VariablePopover';

const LINK = 'text-primary-strong dark:text-primary font-medium hover:underline pointer-coarse:min-h-11';
const ICON = 'shrink-0 inline-flex items-center justify-center w-6 h-6 max-sm:w-10 max-sm:h-10 pointer-coarse:w-11 pointer-coarse:h-11 rounded text-text-muted hover:text-text hover:bg-hover';
const FILE_TEXT = (f: NonNullable<Watched['file']>) => (f.sha256 && f.size !== undefined ? `${f.name} · ${sizeLabel(f.size)}` : 'No file chosen');

/** On a phone the toggle is an entry of the ⋯ menu, so the focus goes back to that button. */
const focusToggle = () => [...document.querySelectorAll<HTMLElement>('[data-testid="watch-toggle"], [data-testid="more-actions"]')].find((b) => b.getClientRects().length)?.focus();
const closeWatch = () => { useWatchStore.getState().setOpen(false); focusToggle(); };

/** The top bar's button that opens and closes the Watch panel. */
export function WatchToggle() {
  const open = useWatchStore(isWatchOpen);
  return (
    <button type="button" data-testid="watch-toggle" aria-expanded={open} aria-controls={open ? 'watch-panel' : undefined} aria-label="Watch variables"
      title={open ? 'Close Watch' : 'Watch variables: see and change the values you pick'}
      onClick={() => useWatchStore.getState().setOpen(!open)}
      className={`max-sm:hidden shrink-0 h-8 px-2 rounded border inline-flex items-center justify-center gap-1.5 text-sm bg-surface hover:bg-hover pointer-coarse:min-w-11 pointer-coarse:h-11 ${open ? 'border-primary-strong text-primary-strong dark:border-primary dark:text-primary' : 'border-border text-text'}`}>
      <PanelRight className="w-4 h-4" aria-hidden="true" />
      <span className="hidden lg:inline">Watch</span>
    </button>
  );
}

interface Source { scope: VarScope; collectionId?: string; name: string }
const sourceId = (s: { scope: VarScope; collectionId?: string }) => (s.collectionId ? `collection-${s.collectionId}` : s.scope);

/** Every source in the order values win, the open request's collection before the others. */
function sourcesOf(collections: Collection[], environmentName: string, front?: string): Source[] {
  return [
    { scope: 'profile', name: 'only you' },
    { scope: 'environment', name: environmentName },
    ...[...collections].sort((a, b) => Number(b._id === front) - Number(a._id === front)).map((c) => ({ scope: 'collection' as const, collectionId: c._id, name: c.name })),
    { scope: 'global', name: '' },
  ];
}
const SourceName = ({ s }: { s: Source }) => <><b className="font-semibold text-text shrink-0">{SCOPE_LABEL[s.scope]}</b>{s.name && <bdi className="truncate text-text-muted">{s.name}</bdi>}</>;

export function WatchPanel() {
  const open = useWatchStore(isWatchOpen);
  const workspaceId = useAuthStore((s) => s.activeWorkspace?._id);
  return open && workspaceId ? <Panel key={workspaceId} workspaceId={workspaceId} /> : null;
}

function Panel({ workspaceId }: { workspaceId: string }) {
  const { narrow, width, setWidth } = useWatchStore();
  const items = useWatched(workspaceId);
  const { environments, activeEnvironmentId } = useEnvironmentStore(); // the whole store: any change of a value redraws the rows
  const collections = useCollectionStore((s) => s.collections);
  const front = useRequestStore((s) => (s.activeRequest?.tabType === 'environment' ? undefined : s.activeRequest?.collectionId));
  useSyncExternalStore(subscribeSessionCollection, sessionCollectionVersion);
  const canWrite = useAuthStore((s) => ['editor', 'owner'].includes(s.activeWorkspace?.myRole || ''));
  const [closed, setClosed] = useState<Record<string, boolean>>({});
  const [picker, setPicker] = useState<DOMRect | null>(null);
  const [startId, setStartId] = useState<string | null>(null); // a just created variable: its row opens for typing
  const self = useRef<HTMLElement>(null);
  const addRef = useRef<HTMLButtonElement>(null);

  const environment = environments.find((e) => e._id === activeEnvironmentId);
  const sources = sourcesOf(collections, environment?.name ?? '', front);
  const groups = sources.map((s) => ({ ...s, id: sourceId(s), items: items.filter((it) => it.scope === s.scope && it.collectionId === s.collectionId) })).filter((g) => g.items.length);
  const canEdit = (s: { scope: VarScope; collectionId?: string }) => s.scope === 'profile' || (s.scope === 'collection' ? canEditCollection(s.collectionId) : canWrite);

  useEscape(closeWatch, narrow);
  useEffect(() => { if (narrow) self.current?.querySelector<HTMLElement>('[data-testid="watch-close"]')?.focus(); }, [narrow]);
  const trapTab = (e: React.KeyboardEvent) => {
    if (!narrow || e.key !== 'Tab' || !self.current?.contains(e.target as Node)) return; // not the list, which is outside the panel
    const stops = [...self.current.querySelectorAll<HTMLElement>('button:not(:disabled), input, textarea')];
    const edge = e.shiftKey ? stops[0] : stops[stops.length - 1];
    if (e.target === edge) { e.preventDefault(); (e.shiftKey ? stops[stops.length - 1] : stops[0]).focus(); }
  };

  const startResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const x = e.clientX, from = self.current!.offsetWidth;
    const move = (ev: MouseEvent) => setWidth(from + x - ev.clientX);
    const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  const closePicker = () => { setPicker(null); addRef.current?.focus(); };
  const add = (added: WatchItem[]) => {
    setWatched(workspaceId, (list) => [...list, ...added]);
    setClosed((c) => ({ ...c, ...Object.fromEntries(added.map((it) => [sourceId(it), false])) }));
  };
  const stop = (it: WatchItem) => {
    const at = items.findIndex((x) => watchId(x) === watchId(it));
    setWatched(workspaceId, (list) => list.filter((x) => watchId(x) !== watchId(it)));
    addRef.current?.focus();
    useToastStore.getState().addToast('info', `Stopped watching ${it.key}. The variable was not deleted.`,
      { label: 'Undo', testId: 'watch-undo', run: () => setWatched(workspaceId, (list) => [...list.slice(0, at), it, ...list.slice(at)]) });
  };

  const addButton = (className: string) => (
    <button ref={addRef} type="button" data-testid="watch-add" aria-haspopup="dialog" aria-expanded={!!picker}
      onClick={(e) => setPicker(picker ? null : e.currentTarget.getBoundingClientRect())} className={`inline-flex items-center gap-1 rounded text-sm pointer-coarse:min-h-11 ${className}`}>
      <Plus size={14} aria-hidden="true" /> Add variable
    </button>
  );

  return (
    <>
      {narrow && <div className="fixed inset-0 z-40 bg-(--color-overlay)" onClick={closeWatch} aria-hidden="true" />}
      <aside ref={self} id="watch-panel" data-testid="watch-panel" aria-label="Watch" onKeyDown={trapTab}
        {...(narrow ? { role: 'dialog', 'aria-modal': true } : { style: { width, minWidth: WATCH_MIN, maxWidth: 'max(240px, calc(100% - 420px))' } })}
        className={`flex flex-col min-h-0 bg-surface text-text border-l border-border ${narrow ? 'fixed inset-y-0 right-0 z-50 w-[360px] max-md:w-full max-md:border-l-0 shadow-2xl' : 'relative shrink-0'}`}>
        {!narrow && (
          <div role="separator" aria-orientation="vertical" aria-label="Resize Watch" data-testid="watch-resize" tabIndex={0}
            aria-valuenow={width} aria-valuemin={WATCH_MIN} aria-valuemax={WATCH_MAX} onMouseDown={startResize}
            onKeyDown={(e) => { const d = { ArrowLeft: 20, ArrowRight: -20 }[e.key]; if (d) { e.preventDefault(); setWidth(width + d); } }}
            className="absolute inset-y-0 -left-1 w-2 cursor-col-resize hover:bg-primary/40 focus-visible:bg-primary/60 focus-visible:outline-none z-10" />
        )}
        <div className="flex items-center gap-1 min-h-11 pl-3 pr-1.5 border-b border-border shrink-0">
          <h2 className="flex-1 text-sm font-semibold">Watch</h2>
          {groups.length > 0 && addButton('px-2 h-7 hover:bg-hover')}
          <button type="button" data-testid="watch-close" className={ICON} title="Close" aria-label="Close Watch" onClick={closeWatch}><X size={14} aria-hidden="true" /></button>
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto pb-3" data-testid="watch-body">
          {!canWrite && groups.length > 0 && <p data-testid="watch-viewer" className="px-3 py-2 text-xs text-text-muted border-b border-border">View-only access: you can change your Personal variables here, not the workspace's.</p>}
          {groups.length === 0 && (
            <div data-testid="watch-empty" className="px-5 py-8 flex flex-col items-center gap-3.5 text-center text-sm text-text-muted">
              <span>Pick variables to keep in view here, whichever request is open, and change their values without leaving it.</span>
              {addButton('px-3 h-8 bg-primary-strong hover:bg-primary-strong-hover text-white')}
            </div>
          )}
          {groups.map((g) => {
            const noEnvironment = g.scope === 'environment' && !environment;
            return (
              <section key={g.id} data-testid={`watch-group-${g.scope}`}>
                <button type="button" aria-expanded={!closed[g.id]} onClick={() => setClosed((c) => ({ ...c, [g.id]: !c[g.id] }))}
                  className="flex items-center gap-1 w-full min-w-0 pl-2 pr-3 pt-2.5 pb-1 text-xs text-left pointer-coarse:min-h-11">
                  {closed[g.id] ? <ChevronRight size={14} className="shrink-0" aria-hidden="true" /> : <ChevronDown size={14} className="shrink-0" aria-hidden="true" />}
                  <SourceName s={g} />
                </button>
                {!closed[g.id] && <>
                  {noEnvironment && <p className="pl-[26px] pr-3 pb-1 text-xs text-text-muted">No environment selected</p>}
                  {g.scope === 'collection' && front && front !== g.collectionId && <p data-testid="watch-idle" className="pl-[26px] pr-3 pb-1 text-xs text-text-muted">Not used by the open request</p>}
                  {g.items.map((it) => (
                    <Row key={watchId(it)} item={it} v={noEnvironment ? null : readWatched(it, front)} place={g.scope === 'global' || g.scope === 'profile' ? SCOPE_LABEL[g.scope] : g.name}
                      canEdit={canEdit(it)} context={it.scope === 'environment' ? activeEnvironmentId : null} onStop={() => stop(it)}
                      start={startId === watchId(it)} onStarted={() => setStartId(null)} />
                  ))}
                </>}
              </section>
            );
          })}
        </div>
      </aside>
      {picker && (
        <Picker anchor={picker} sources={sources} watched={items} canCreate={(s) => canEdit(s) && (s.scope !== 'environment' || !!environment)} onClose={closePicker} opener={addRef}
          onAdd={(added) => { add(added); closePicker(); }}
          onCreate={(it, also) => { add([...also, it]); setStartId(watchId(it)); setPicker(null); }} />
      )}
    </>
  );
}

/** Leaving a field with a click redraws the rows, and the button being pressed must still be under the pointer: wait for its release. */
const pointerReleased = () => new Promise<void>((done) => {
  if (!pointerDown) { done(); return; }
  const up = () => { window.removeEventListener('pointerup', up, true); window.removeEventListener('pointercancel', up, true); setTimeout(done); };
  window.addEventListener('pointerup', up, true);
  window.addEventListener('pointercancel', up, true);
});
let pointerDown = false;
if (typeof window !== 'undefined') {
  window.addEventListener('pointerdown', () => { pointerDown = true; }, true);
  for (const e of ['pointerup', 'pointercancel']) window.addEventListener(e, () => { pointerDown = false; }, true);
}

function Row({ item, v, place, canEdit, context, onStop, start, onStarted }: {
  item: WatchItem; v: Watched | null; place: string; canEdit: boolean; context: string | null; onStop: () => void; start: boolean; onStarted: () => void;
}) {
  const id = watchId(item);
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [revealed, setRevealed] = useState(false);
  const [copied, setCopied] = useState(false);
  const [flash, setFlash] = useState(false);
  const busy = useRef(false);
  const failed = useRef<string | null>(null);
  const refocus = useRef(false);
  const field = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const valueButton = useRef<HTMLButtonElement>(null);
  const row = useRef<HTMLDivElement>(null);

  const editable = !!v && canEdit && !v.file;
  const begin = () => { failed.current = null; setError(''); setDraft(v && !v.secret ? v.value : ''); };
  const end = (focus: boolean) => { refocus.current = focus; failed.current = null; setError(''); setDraft(null); };

  // Another environment: what was typed belonged to the one before.
  const now = useRef(context);
  const last = useRef({ context, value: v?.value, state: v?.state });
  useEffect(() => { now.current = context; setDraft(null); setError(''); setRevealed(false); setFlash(false); }, [context]);
  // A change made anywhere else lights the row up for a moment, as a debugger does; not the user's own edit here.
  useEffect(() => {
    const before = last.current;
    last.current = { context, value: v?.value, state: v?.state };
    const known = before.state !== undefined && (before.state !== 'missing' || !!v?.script); // variables that finish loading are not a change
    if (busy.current || before.context !== context || !known || !v || v.state === 'missing' || (before.value === v.value && before.state === v.state)) return;
    setFlash(true);
  }, [context, v?.value, v?.state, v?.script]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(false), 2000);
    return () => clearTimeout(t);
  }, [flash, v?.value]);
  useEffect(() => { if (start) { begin(); onStarted(); } }, [start]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(t);
  }, [copied]);

  const editing = draft !== null;
  useLayoutEffect(() => {
    if (editing) { field.current?.focus(); field.current?.select(); row.current?.scrollIntoView?.({ block: 'nearest' }); }
    else if (refocus.current) { refocus.current = false; valueButton.current?.focus(); }
  }, [editing]);

  const save = async (how: 'enter' | 'blur') => {
    if (draft === null || busy.current || !v) return;
    if (how === 'blur' && failed.current === draft) return; // it stays with its reason until Enter or a change
    const unchanged = v.state === 'missing' ? how === 'blur' && !draft : draft === (v.secret ? '' : v.value) && (v.state === 'on' || how === 'blur');
    const context0 = context;
    if (!unchanged) {
      busy.current = true;
      setError('');
      try {
        await saveVariable(item.scope, item.key, draft, item.collectionId);
      } catch (e) {
        if (now.current === context0) { failed.current = draft; setError(`${apiErrorMessage(e, `Couldn't save ${item.key}.`)} Press Enter to try again.`); }
        busy.current = false;
        return;
      }
    }
    if (how === 'blur') await pointerReleased();
    if (now.current === context0) end(how === 'enter');
    setTimeout(() => { busy.current = false; }); // after the redraw with the saved value
  };

  const hidden = !!v?.secret && !revealed;
  const text = !v ? '' : v.file ? FILE_TEXT(v.file) : v.value;
  const shown = v?.file ? text : hidden && text ? '••••' : text || '(empty)';
  const tall = editing && !v?.secret && (draft.length > 34 || draft.includes('\n'));
  const icon = (testId: string, title: string, node: ReactNode, onClick: () => void, pressed?: boolean) => (
    <button type="button" data-testid={`watch-${testId}`} className={ICON} title={title} aria-label={`${title}: ${item.key}`} aria-pressed={pressed} onClick={onClick}>{node}</button>
  );
  const valueClass = `block w-[calc(100%+5px)] -ml-[5px] min-h-6 px-1 border border-transparent rounded font-mono text-[13px] leading-5 text-left truncate ${text || hidden ? '' : 'text-text-muted'}`;
  const fieldProps = {
    ref: field, 'data-testid': 'watch-input', 'aria-label': `Value of ${item.key}`, 'aria-invalid': !!error, 'aria-describedby': `watch-hint-${id}`, dir: 'auto', spellCheck: false, autoComplete: 'off', value: draft ?? '',
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => { if (!busy.current) setDraft(e.target.value); },
    onBlur: (e: React.FocusEvent) => { if (document.activeElement !== e.target) void save('blur'); }, // going to another window is not leaving the field
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void save('enter'); }
      if (e.key === 'Escape') { e.preventDefault(); if (!busy.current) end(true); }
    },
    className: `block w-[calc(100%+5px)] -ml-[5px] px-1 py-0.5 border rounded bg-background font-mono text-[13px] leading-5 text-left ${error ? 'border-danger' : 'border-border'}`,
  };

  return (
    <div ref={row} data-testid="watch-row" data-watch={id} data-flash={flash || undefined}
      className={`pl-[26px] pr-3 pt-0.5 pb-1.5 ${flash ? 'bg-warning-subtle shadow-[inset_3px_0_0_var(--color-warning)]' : 'transition-[background-color] duration-1000 motion-reduce:transition-none'}`}>
      <div className="flex items-center -mr-1.5">
        <span dir="auto" title={item.key} className="flex-1 min-w-0 truncate font-mono font-bold text-[13px] leading-6 text-left">{item.key}</span>
        {!editing && v && v.state !== 'missing' && <>
          {v.secret && canEdit && icon('reveal', hidden ? 'Show value' : 'Hide value', hidden ? <Eye size={14} aria-hidden="true" /> : <EyeOff size={14} aria-hidden="true" />, () => setRevealed((r) => !r))}
          {!v.file && (canEdit || !v.secret) && icon('copy', copied ? 'Copied' : 'Copy value', copied ? <Check size={14} className="text-success" aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />,
            () => void navigator.clipboard?.writeText(v.value).then(() => setCopied(true), () => useToastStore.getState().addToast('error', `Couldn't copy ${item.key}`)))}
          {editable && icon('edit', 'Edit value', <Pencil size={14} aria-hidden="true" />, begin)}
        </>}
        {icon('stop', 'Stop watching', <X size={14} aria-hidden="true" />, onStop)}
      </div>
      {editing ? <>
        {v?.secret ? <input type="password" placeholder="New value" {...fieldProps} /> : <textarea rows={tall ? 5 : 1} {...fieldProps} style={{ resize: tall ? 'vertical' : 'none' }} />}
        {error ? <p id={`watch-hint-${id}`} role="alert" data-testid="watch-error" className="text-xs text-danger pt-0.5">{error}</p>
          : <p id={`watch-hint-${id}`} className="text-xs text-text-muted pt-1">Enter to save, Esc to cancel</p>}
      </> : v && (v.state !== 'on' ? (
        <div data-testid="watch-missing" className="flex flex-wrap items-center gap-x-2 min-h-6 text-[13px] text-text-muted">
          <span>{v.state === 'off' ? 'Turned off in' : 'Not defined in'} <bdi>{place}</bdi></span>
          {editable && <button ref={valueButton} type="button" data-testid="watch-set" className={LINK} onClick={begin}>Set value</button>}
        </div>
      ) : editable ? (
        <button ref={valueButton} type="button" data-testid="watch-value" dir="auto" onClick={begin} title={hidden ? 'Secret value hidden' : text}
          aria-label={`${item.key}: ${hidden ? 'secret value hidden' : text || 'empty'}. Edit`} className={`${valueClass} cursor-text hover:bg-background hover:border-border pointer-coarse:min-h-11`}>{shown}</button>
      ) : (
        <div data-testid="watch-value" dir="auto" className={valueClass} title={v.file ? 'A file is changed in the environment editor' : hidden ? 'Only editors can see secret values' : text}>
          {v.file && <File size={13} className="inline -mt-0.5 mr-1" aria-hidden="true" />}{shown}
        </div>
      ))}
      {!editing && v?.state === 'on' && <>
        {v.script && <p data-testid="watch-script" className="text-xs text-warning" title="For this session only, not saved">Set by script</p>}
        {v.usingInitial && <p data-testid="watch-initial" className="text-xs text-text-muted">Using the Initial value</p>}
        {v.overriddenBy && <p data-testid="watch-overridden" className="text-xs text-text-muted">Overridden by {SCOPE_LABEL[v.overriddenBy]}</p>}
      </>}
    </div>
  );
}

/** The searchable list of every variable there is, by source; a name that is not there can be created. */
function Picker({ anchor, sources, watched, canCreate, onClose, onAdd, onCreate, opener }: {
  anchor: DOMRect; sources: Source[]; watched: WatchItem[]; canCreate: (s: Source) => boolean; onClose: () => void; opener: React.RefObject<HTMLElement | null>;
  onAdd: (items: WatchItem[]) => void; onCreate: (item: WatchItem, also: WatchItem[]) => void;
}) {
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<WatchItem[]>([]);
  const { environments, globalEnvironment, userProfileVariables } = useEnvironmentStore();
  const collections = useCollectionStore((s) => s.collections);
  const { ref, style } = useFloating(anchor, [query]);
  useEscape(onClose);
  useEffect(() => {
    // What is ticked is not lost to a stray click.
    const away = (e: MouseEvent) => { const t = e.target as Node; if (!picked.length && !ref.current?.contains(t) && !opener.current?.contains(t)) onClose(); };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  });

  // Environment lists the names of every environment: the watched row follows the picker.
  const all = useMemo(() => sources.map((s) => {
    const rows = s.scope === 'profile' ? userProfileVariables : s.scope === 'global' ? globalEnvironment?.variables
      : s.scope === 'collection' ? collections.find((c) => c._id === s.collectionId)?.variables : environments.flatMap((e) => e.variables);
    const names = [...new Set((rows || []).map((v: any) => v.key as string).filter(Boolean))];
    return { ...s, rows: names.map((key) => {
      const item: WatchItem = { scope: s.scope, key, ...(s.collectionId ? { collectionId: s.collectionId } : {}) };
      const v = readWatched(item);
      const where = () => `in ${environments.filter((e) => e.variables.some((x) => x.key === key)).map((e) => e.name).join(', ')}`;
      return { item, defined: v.state !== 'missing', hint: v.state === 'missing' ? where() : v.state === 'off' ? 'Turned off' : v.file ? FILE_TEXT(v.file) : v.secret ? '••••' : v.value };
    }) };
    // `sources` is rebuilt on every render of the panel; its parts are listed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [environments, globalEnvironment, userProfileVariables, collections, sources.map(sourceId).join()]);

  const name = query.trim().replace(/^\{\{\s*|\s*\}\}$/g, '');
  const found = all.map((s) => ({ ...s, rows: s.rows.filter((r) => r.item.key.toLowerCase().includes(name.toLowerCase())) })).filter((s) => s.rows.length);
  const creatable = name ? all.filter((s) => canCreate(s) && !s.rows.some((r) => r.item.key === name && r.defined)) : [];
  const ids = new Set(watched.map(watchId)), pickedIds = new Set(picked.map(watchId));
  const toggle = (it: WatchItem) => setPicked((p) => (pickedIds.has(watchId(it)) ? p.filter((x) => watchId(x) !== watchId(it)) : [...p, it]));
  const onEnter = () => {
    if (picked.length) { onAdd(picked); return; }
    const free = found.flatMap((s) => s.rows).filter((r) => !ids.has(watchId(r.item)));
    if (free.length === 1) toggle(free[0].item);
  };
  const trapTab = (e: React.KeyboardEvent) => {
    if (e.key !== 'Tab' || !ref.current) return;
    const stops = [...ref.current.querySelectorAll<HTMLElement>('input:not(:disabled), button:not(:disabled)')];
    const edge = e.shiftKey ? stops[0] : stops[stops.length - 1];
    if (e.target === edge) { e.preventDefault(); (e.shiftKey ? stops[stops.length - 1] : stops[0]).focus(); }
  };
  const line = 'flex items-center gap-2 w-full min-h-[30px] max-sm:min-h-11 pointer-coarse:min-h-11 px-3 py-0.5 text-left';

  return createPortal(
    <div ref={ref} data-testid="watch-picker" role="dialog" aria-label="Add variables to Watch" style={style} onKeyDown={trapTab}
      className="z-[60] w-[360px] flex flex-col bg-background text-text border border-border rounded-lg shadow-2xl text-[13px]">
      <div className="p-2 border-b border-border">
        <input autoFocus data-testid="watch-search" aria-label="Search variables" placeholder="Search, or type a new name" dir="auto" autoComplete="off" spellCheck={false} value={query}
          onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); onEnter(); } }}
          className="w-full h-8 px-2 border border-border rounded bg-surface" />
      </div>
      <div className="overflow-y-auto py-1 max-h-[min(24rem,55vh)]">
        {found.map((s) => (
          <div key={sourceId(s)} role="group" aria-label={[SCOPE_LABEL[s.scope], s.name].filter(Boolean).join(' ')}>
            <div className="flex gap-1 px-3 pt-2 pb-0.5 text-xs min-w-0"><SourceName s={s} /></div>
            {s.rows.map(({ item, hint }) => {
              const on = ids.has(watchId(item));
              return (
                <label key={watchId(item)} data-testid="watch-pick" data-watch={watchId(item)} className={`${line} ${on ? 'text-text-muted' : 'cursor-pointer hover:bg-hover'}`}>
                  <input type="checkbox" checked={on || pickedIds.has(watchId(item))} disabled={on} onChange={() => toggle(item)} />
                  <span dir="auto" className="font-mono truncate max-w-[60%]">{item.key}</span>
                  <span dir="auto" className="flex-1 min-w-0 truncate text-right text-xs text-text-muted">{on ? 'Watching' : hint}</span>
                </label>
              );
            })}
          </div>
        ))}
        {!found.length && <p data-testid="watch-pick-none" className="px-3 py-2 text-text-muted">{name ? <>No variable named “<bdi>{name}</bdi>”</> : 'No variables yet. Type a name to create one.'}</p>}
        {creatable.length > 0 && (
          <div data-testid="watch-create" role="group" aria-label={`Create ${name} in`} className={found.length ? 'border-t border-border mt-1.5' : ''}>
            <div className="px-3 pt-2 pb-0.5 text-xs text-text-muted truncate">Create “<bdi>{name}</bdi>” in</div>
            {creatable.map((s) => (
              <button key={sourceId(s)} type="button" data-testid={`watch-create-${s.scope}`} className={`${line} hover:bg-hover`}
                onClick={() => onCreate({ scope: s.scope, key: name, ...(s.collectionId ? { collectionId: s.collectionId } : {}) }, picked)}>
                <Plus size={14} className="shrink-0" aria-hidden="true" /><SourceName s={s} />
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="flex justify-end gap-2 p-2 border-t border-border">
        <button type="button" data-testid="watch-pick-cancel" onClick={onClose} className="px-3 h-8 rounded border border-border hover:bg-hover">Cancel</button>
        <button type="button" data-testid="watch-pick-add" disabled={!picked.length} onClick={() => onAdd(picked)} className="px-3 h-8 rounded bg-primary-strong text-white hover:bg-primary-strong-hover disabled:opacity-60">
          {picked.length > 1 ? `Add ${picked.length} variables` : 'Add variable'}
        </button>
      </div>
    </div>,
    document.body,
  );
}
