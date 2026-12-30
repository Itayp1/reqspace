import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Search } from 'lucide-react';
import { ModalOverlay } from '../common/ModalOverlay';

export interface ListboxOption {
  value: string;
  label: string;
  /** One line shown under the label. */
  description?: string;
  /** A CSS colour for a leading dot. */
  dot?: string;
  /** A mark before the label, and one after it. */
  lead?: ReactNode;
  trail?: ReactNode;
  /** A heading shown over the first option of each run of options with the same group. */
  group?: string;
  groupTestId?: string;
  /** A small tag after the label (e.g. "default"). */
  tag?: string;
  /** Text shown under this option (not selectable), e.g. why the list is empty. */
  note?: ReactNode;
  noteTestId?: string;
}

interface ListboxProps {
  value: string;
  onChange: (value: string) => void;
  options: ListboxOption[];
  'data-testid'?: string;
  'aria-label': string;
  id?: string;
  disabled?: boolean;
  /** `bordered`: a field. `inline`: borderless text + chevron, for a value edited in a row. */
  variant?: 'bordered' | 'inline' | 'bare';
  /** Class for the trigger button. */
  className?: string;
  /** Tooltip of the trigger (e.g. the full name when it is cut). */
  title?: string;
  /** Show a filter box at the top of the popup. */
  searchable?: boolean;
  /** A row pinned under the list (e.g. "Manage environments"). */
  footer?: ListboxFooter | ListboxFooter[];
  /** A heading over the list that says what picking does (e.g. "Send requests with"). */
  header?: string;
  /** Below md the popup is a bottom sheet. */
  sheetOnMobile?: boolean;
  /** Gives the caller the trigger button (e.g. to return focus to it). */
  buttonRef?: { current: HTMLButtonElement | null };
  'aria-labelledby'?: string;
}

/** Shown wherever the Viewer role is given. */
export const VIEWER_SECRETS_NOTE = 'Viewers can see passwords and tokens saved in requests. Keep secrets in secret variables.';

export const ROLE_OPTIONS: ListboxOption[] = [
  { value: 'viewer', label: 'Viewer', description: 'Send requests and comment' },
  { value: 'limited', label: 'Limited', description: 'Sees only the collections shared with them' },
  { value: 'editor', label: 'Editor', description: 'Change requests, collections and environments' },
  { value: 'owner', label: 'Owner', description: 'Manage members and workspace settings' },
];

const MOBILE_QUERY = '(max-width: 767px)';

/**
 * An accessible custom select: a button that opens a role="listbox" popup. Keyboard: arrows, Home/End, Enter/Space,
 * Esc, type-ahead; click outside closes. The popup is portalled (so a scrolling modal cannot clip it) and flips up
 * near the bottom edge. Use the native <Select> where a system picker is better (HTTP method, auth type).
 */
type ListboxFooter = { label: ReactNode; onSelect: () => void; testId?: string };

export function Listbox({ value, onChange, options, 'aria-label': ariaLabel, 'data-testid': testId, id, disabled, variant = 'bordered', className = '', searchable, footer, header, sheetOnMobile, buttonRef, title, 'aria-labelledby': labelledBy }: ListboxProps) {
  const uid = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [pos, setPos] = useState<CSSProperties | null>(null);
  const [mobile, setMobile] = useState(() => typeof window !== 'undefined' && window.matchMedia?.(MOBILE_QUERY).matches);
  const btnRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const typed = useRef({ text: '', at: 0 });

  useEffect(() => {
    const mq = window.matchMedia?.(MOBILE_QUERY);
    if (!mq) return;
    const f = () => setMobile(mq.matches);
    mq.addEventListener('change', f);
    return () => mq.removeEventListener('change', f);
  }, []);

  const asSheet = !!sheetOnMobile && mobile;
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? options.filter(o => o.label.toLowerCase().includes(q)) : options;
  }, [options, query]);
  const selected = options.find(o => o.value === value);
  const optId = (i: number) => `${uid}-opt-${i}`;

  const close = useCallback((refocus = true) => {
    setOpen(false);
    setPos(null);
    setQuery('');
    if (refocus) btnRef.current?.focus();
  }, []);

  const openList = () => {
    if (disabled) return;
    const i = options.findIndex(o => o.value === value);
    setActive(Math.max(0, i));
    setOpen(true);
  };

  const choose = (o: ListboxOption) => {
    if (o.value !== value) onChange(o.value);
    close();
  };

  // Place the popup under (or above) the trigger.
  const place = useCallback(() => {
    const b = btnRef.current?.getBoundingClientRect();
    if (!b) return;
    const room = window.innerHeight - b.bottom;
    const h = Math.min(popRef.current?.offsetHeight ?? 280, 320);
    const up = room < h + 8 && b.top > room;
    const width = Math.max(b.width, 224);
    const left = Math.min(Math.max(8, b.left), window.innerWidth - width - 8);
    setPos({ position: 'fixed', left, width, ...(up ? { bottom: window.innerHeight - b.top + 4 } : { top: b.bottom + 4 }) });
  }, []);

  useLayoutEffect(() => {
    if (!open || asSheet) return;
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => { window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true); };
  }, [open, asSheet, place, shown.length]);

  // Click outside closes (the sheet has its own backdrop).
  useEffect(() => {
    if (!open || asSheet) return;
    const away = (e: MouseEvent) => {
      const t = e.target as Node;
      if (btnRef.current?.contains(t) || popRef.current?.contains(t)) return;
      close(false);
    };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [open, asSheet, close]);

  // Move focus into the popup once it is visible: the filter box (except on touch, where it would raise the keyboard),
  // else the list. A hidden (not yet positioned) popup cannot take focus, hence the `pos` dependency.
  const ready = open && (asSheet || pos !== null);
  useEffect(() => {
    if (!ready) return;
    const touch = window.matchMedia?.('(pointer: coarse)').matches;
    const id = requestAnimationFrame(() => {
      if (searchable && !touch) searchRef.current?.focus();
      else if (asSheet) listRef.current?.focus();
    });
    return () => cancelAnimationFrame(id);
  }, [ready, searchable, asSheet]);

  useEffect(() => { setActive(a => Math.min(a, Math.max(0, shown.length - 1))); }, [shown.length]);
  useEffect(() => {
    if (open) document.getElementById(optId(active))?.scrollIntoView?.({ block: 'nearest' });
  }, [open, active]); // eslint-disable-line react-hooks/exhaustive-deps

  const onKeyDown = (e: ReactKeyboardEvent) => {
    const k = e.key;
    if (!open) {
      if (k === 'ArrowDown' || k === 'ArrowUp' || k === 'Enter' || k === ' ') { e.preventDefault(); openList(); }
      return;
    }
    if (k === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
    if (k === 'Tab') {
      if (asSheet) return; // the sheet keeps its own Tab loop
      // The pinned actions under the list are next in the Tab order.
      const first = !e.shiftKey ? popRef.current?.querySelector<HTMLElement>('[data-footer]') : null;
      if (first) { e.preventDefault(); first.focus(); } else close(false);
      return;
    }
    if (k === 'ArrowDown') { e.preventDefault(); setActive(a => Math.min(shown.length - 1, a + 1)); return; }
    if (k === 'ArrowUp') { e.preventDefault(); setActive(a => Math.max(0, a - 1)); return; }
    if (k === 'Home') { e.preventDefault(); setActive(0); return; }
    if (k === 'End') { e.preventDefault(); setActive(shown.length - 1); return; }
    if (k === 'Enter' || (k === ' ' && !searchable)) {
      e.preventDefault();
      const o = shown[active];
      if (o) choose(o);
      return;
    }
    // Sheet with a filter box that is not focused (it stays unfocused on touch): typing goes into the filter.
    if (searchable && asSheet && document.activeElement === listRef.current && k.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      setQuery(q => q + k); setActive(0);
      searchRef.current?.focus();
      return;
    }
    // Type-ahead (only when there is no filter box to type into).
    if (!searchable && k.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const now = Date.now();
      const t = typed.current;
      t.text = now - t.at > 600 ? k.toLowerCase() : t.text + k.toLowerCase();
      t.at = now;
      const i = shown.findIndex(o => o.label.toLowerCase().startsWith(t.text));
      if (i >= 0) setActive(i);
    }
  };

  /** Tab inside the pinned actions; leaving them downwards closes the popup and goes on from the trigger. */
  const onFooterKeyDown = (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
    if (e.key !== 'Tab' || asSheet) return;
    const all = [...popRef.current!.querySelectorAll<HTMLElement>('[data-footer]')];
    const next = all[all.indexOf(e.currentTarget) + (e.shiftKey ? -1 : 1)];
    if (next) { e.preventDefault(); next.focus(); }
    else if (e.shiftKey) { e.preventDefault(); (searchRef.current ?? btnRef.current)?.focus(); }
    else close(); // focus is on the trigger now, and the Tab moves on from there
  };

  const body = (
    <>
      {header && <div data-testid={testId ? `${testId}-header` : undefined} className="px-3 pt-2 pb-1 text-2xs font-semibold uppercase tracking-wider text-text-muted">{header}</div>}
      {searchable && (
        <div className="flex items-center gap-2 px-3 py-2 border-b border-border">
          <Search className="w-4 h-4 text-text-muted shrink-0" aria-hidden="true" />
          <input
            ref={searchRef}
            data-testid={testId ? `${testId}-search` : undefined}
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls={`${uid}-list`}
            aria-activedescendant={shown[active] ? optId(active) : undefined}
            aria-label={`Filter ${ariaLabel}`}
            placeholder="Search…"
            value={query}
            onChange={e => { setQuery(e.target.value); setActive(0); }}
            onKeyDown={onKeyDown}
            className="flex-1 min-w-0 bg-transparent text-sm text-text placeholder:text-text-muted outline-none"
          />
        </div>
      )}
      <div
        ref={listRef}
        id={`${uid}-list`}
        role="listbox"
        tabIndex={-1}
        aria-label={ariaLabel}
        aria-activedescendant={shown[active] ? optId(active) : undefined}
        data-testid={testId ? `${testId}-list` : undefined}
        onKeyDown={onKeyDown}
        className="max-h-72 overflow-y-auto py-1 outline-none!"
      >
        {shown.length === 0 && <div className="px-3 py-2 text-sm text-text-muted">No matches</div>}
        {shown.map((o, i) => (
          <Fragment key={o.value}>
          {o.group && o.group !== shown[i - 1]?.group && (
            <div role="presentation" data-testid={o.groupTestId} className={`px-3 pt-2 pb-1 text-2xs font-semibold uppercase tracking-wider text-text-muted truncate ${i > 0 ? 'mt-1 border-t border-border' : ''}`}>{o.group}</div>
          )}
          <div
            id={optId(i)}
            role="option"
            aria-selected={o.value === value}
            data-testid={testId ? `${testId}-option-${o.value || 'none'}` : undefined}
            onMouseMove={() => setActive(i)}
            onClick={() => choose(o)}
            className={`flex items-start gap-2 px-3 py-2 pointer-coarse:py-3 cursor-pointer text-sm text-text ${i === active ? 'bg-hover' : ''}`}
          >
            {o.dot !== undefined && <span aria-hidden="true" className="mt-1.5 w-2 h-2 rounded-full shrink-0" style={{ background: o.dot || 'var(--color-border)' }} />}
            {o.lead && <span className="mt-1 shrink-0 inline-flex">{o.lead}</span>}
            <span className="flex-1 min-w-0">
              <span className="flex items-center gap-1.5 min-w-0"><span className="truncate">{o.label}</span>{o.trail}{o.tag && <span className="shrink-0 text-2xs px-1.5 rounded bg-surface border border-border text-text-muted">{o.tag}</span>}</span>
              {o.description && <span className="block text-xs text-text-muted">{o.description}</span>}
            </span>
            {o.value === value && <Check className="w-4 h-4 mt-0.5 text-primary-strong dark:text-primary shrink-0" aria-hidden="true" />}
          </div>
          {o.note && <div role="note" data-testid={o.noteTestId} className="px-3 py-2 text-xs text-text-muted">{o.note}</div>}
          </Fragment>
        ))}
      </div>
      {(Array.isArray(footer) ? footer : footer ? [footer] : []).map((f, n) => (
        <button
          key={f.testId ?? n}
          type="button"
          data-testid={f.testId}
          data-footer
          onKeyDown={onFooterKeyDown}
          onClick={() => { close(false); f.onSelect(); }}
          className={`w-full text-left px-3 py-2.5 text-sm text-primary-strong dark:text-primary hover:bg-hover ${n === 0 ? 'border-t border-border' : ''}`}
        >
          {f.label}
        </button>
      ))}
    </>
  );

  const look = variant === 'inline'
    ? 'bg-transparent border border-transparent hover:bg-hover pl-1.5 pr-6 h-7'
    : variant === 'bare'
      ? 'bg-transparent border border-transparent pl-1 pr-6 h-8'
      : 'bg-background border border-border pl-2 pr-7 h-8 hover:bg-hover';

  return (
    <span className="relative inline-flex items-center min-w-0">
      <button
        ref={el => { btnRef.current = el; if (buttonRef) buttonRef.current = el; }}
        id={id}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? `${uid}-list` : undefined}
        aria-activedescendant={open && !searchable && !asSheet && shown[active] ? optId(active) : undefined}
        aria-label={labelledBy ? undefined : ariaLabel}
        aria-labelledby={labelledBy}
        data-testid={testId}
        data-value={value}
        title={title}
        disabled={disabled}
        onClick={() => (open ? close() : openList())}
        onKeyDown={onKeyDown}
        className={`rounded-md cursor-pointer text-sm text-text text-left truncate disabled:opacity-50 pointer-coarse:h-11 outline-none focus-visible:ring-2 focus-visible:ring-focus ${look} ${className}`}
      >
        {selected?.label ?? ''}
      </button>
      <ChevronDown aria-hidden="true" className={`pointer-events-none absolute w-3.5 h-3.5 text-text-muted ${variant === 'bordered' ? 'right-2' : 'right-1.5'}`} />
      {open && (asSheet ? (
        <ModalOverlay outsideAlways onMouseDown={e => { if (e.target === e.currentTarget) close(false); }}>
          <div
            ref={popRef}
            data-testid={testId ? `${testId}-sheet` : undefined}
            role="dialog"
            aria-modal="true"
            aria-label={ariaLabel}
            onKeyDown={e => {
              if (e.key === 'Escape') { e.stopPropagation(); close(false); }
              if (e.key === 'Tab') { // keep focus inside the sheet
                const f = Array.from(popRef.current?.querySelectorAll<HTMLElement>('input,button,[tabindex="-1"][role="listbox"]') ?? []);
                if (!f.length) return;
                const i = f.indexOf(document.activeElement as HTMLElement);
                e.preventDefault();
                f[(i + (e.shiftKey ? -1 : 1) + f.length) % f.length].focus();
              }
            }}
            className="bg-surface-raised text-text border border-border shadow-(--shadow-raised) pt-5 flex flex-col"
          >
            <div className="px-4 pb-2 text-sm font-semibold">{ariaLabel}</div>
            {body}
          </div>
        </ModalOverlay>
      ) : createPortal(
        <div
          ref={popRef}
          style={pos ?? { position: 'fixed', visibility: 'hidden' }}
          onMouseDown={e => e.stopPropagation()}
          onClick={e => e.stopPropagation()}
          className="z-[300] bg-surface-raised text-text border border-border dark:border-white/10 rounded-lg shadow-(--shadow-raised) overflow-hidden"
        >
          {body}
        </div>,
        document.body,
      ))}
    </span>
  );
}
