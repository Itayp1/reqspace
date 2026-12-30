import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type SyntheticEvent } from 'react';
import { createPortal } from 'react-dom';
import { useEscape } from '../../hooks/useEscape';

export interface MenuItem {
  label: string;
  onClick: () => void;
  /** A second, smaller line under the label. */
  sub?: string;
  icon?: ReactNode;
  /** Shortcut shown on the right, e.g. "F2". */
  kbd?: string;
  danger?: boolean;
  /** Stays in the list; the arrows skip it. */
  disabled?: boolean;
  /** Draw a divider above this item (groups create / manage / share / delete). */
  separator?: boolean;
  testId?: string;
  /** Tooltip with the full label (long labels are cut with "…"). */
  title?: string;
  /** Makes it one of a set of choices (menuitemradio). */
  checked?: boolean;
  /** Nesting level, shown as left padding. */
  indent?: number;
}

export interface MenuProps {
  /** A caption above the items. */
  heading?: ReactNode;
  /** The button the menu hangs under, or the pointer position of a right-click (`top`: the upper edge of what is there). */
  at: HTMLElement | { x: number; y: number; top?: number };
  /** Never cover the anchor: with no room on either side, take the larger one and scroll. */
  keepClear?: boolean;
  items: MenuItem[];
  /** Accessible name of the menu. */
  label: string;
  onClose: () => void;
  /** Line the right edge up with the button's (the ⋮ buttons). */
  alignRight?: boolean;
  testId?: string;
  separatorTestId?: string;
}

const ITEMS = '[role^="menuitem"]:not([aria-disabled="true"])';

/**
 * The one menu (UX-A3). Focus moves to the first item; Up/Down wrap, Home/End, Enter/Space run; Escape and Tab
 * close it and give focus back to the button or row that opened it. A press anywhere else closes it.
 */
export function Menu({ at, items, label, onClose, alignRight, testId, separatorTestId = 'menu-separator', heading, keepClear }: MenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  // Captured during render: before the menu takes the focus.
  const [back] = useState(() => (at instanceof HTMLElement ? at : (document.activeElement as HTMLElement | null)));
  const close = useRef(onClose);
  close.current = onClose;
  const leave = () => { if (back?.isConnected) back.focus({ preventScroll: true }); close.current(); };
  useEscape(leave);

  useLayoutEffect(() => {
    const el = ref.current!;
    el.style.maxHeight = '';
    let w = el.offsetWidth, h = el.offsetHeight;
    let x: number, y: number;
    if (at instanceof HTMLElement) {
      const r = at.getBoundingClientRect();
      x = alignRight ? r.right - w : r.left;
      y = r.bottom + 4 + h > window.innerHeight ? r.top - h - 4 : r.bottom + 4;
    } else {
      x = at.x + w > window.innerWidth ? at.x - w : at.x;
      y = at.y + h > window.innerHeight ? at.y - h : at.y;
    }
    if (keepClear) {
      const rect = at instanceof HTMLElement ? at.getBoundingClientRect() : null;
      const above = (rect ? rect.top : (at as { y: number; top?: number }).top ?? (at as { y: number }).y) - 6;
      const under = rect ? rect.bottom + 4 : (at as { y: number }).y;
      const below = window.innerHeight - under - 4;
      if (h <= below) y = under;
      else if (h <= above) y = above + 2 - h;
      else {
        const room = Math.max(above, below);
        el.style.maxHeight = `${room}px`;
        w = el.offsetWidth; h = Math.min(h, room);
        y = above > below ? above + 2 - h : under;
      }
    }
    el.style.left = `${Math.max(4, Math.min(x, window.innerWidth - w - 4))}px`;
    el.style.top = `${Math.max(4, Math.min(y, window.innerHeight - h - 4))}px`;
  }, [at, alignRight, items, keepClear]);

  useEffect(() => { (ref.current?.querySelector<HTMLElement>('[aria-checked="true"]') ?? ref.current?.querySelector<HTMLElement>(ITEMS))?.focus({ preventScroll: true }); }, [at]);

  useEffect(() => {
    const dismiss = () => close.current();
    const outside = (e: Event) => {
      const t = e.target as Node;
      if (!ref.current?.contains(t) && !(at instanceof HTMLElement && at.contains(t))) close.current();
    };
    document.addEventListener('mousedown', outside, true);
    window.addEventListener('contextmenu', outside, true);
    window.addEventListener('scroll', outside, true);
    window.addEventListener('blur', dismiss);
    window.addEventListener('resize', dismiss);
    return () => {
      document.removeEventListener('mousedown', outside, true);
      window.removeEventListener('contextmenu', outside, true);
      window.removeEventListener('scroll', outside, true);
      window.removeEventListener('blur', dismiss);
      window.removeEventListener('resize', dismiss);
    };
  }, [at]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    e.stopPropagation();
    const all = [...ref.current!.querySelectorAll<HTMLElement>(ITEMS)];
    const i = all.indexOf(document.activeElement as HTMLElement);
    const to = e.key === 'ArrowDown' ? i + 1 : e.key === 'ArrowUp' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : null;
    if (to !== null) { e.preventDefault(); all[(to + all.length) % all.length]?.focus(); }
    else if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); leave(); }
  };
  // React events cross the portal: a click in the menu must not also click the row the menu belongs to.
  const stop = (e: SyntheticEvent) => e.stopPropagation();

  return createPortal(
    <div ref={ref} role="menu" aria-label={label} data-testid={testId} onKeyDown={onKeyDown} onClick={stop} onDoubleClick={stop} onMouseDown={stop}
      onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); }}
      className="fixed z-[9999] min-w-48 w-max max-w-80 max-h-[calc(100vh-8px)] overflow-y-auto py-1 rounded-md border border-border bg-surface-raised shadow-(--shadow-raised) text-sm text-text">
      {heading && <div aria-hidden="true" data-testid={testId && `${testId}-head`} className="px-3 py-1 text-xs text-text-muted">{heading}</div>}
      {items.map((item, i) => (
        <Fragment key={i}>
          {item.separator && i > 0 && <div role="separator" data-testid={separatorTestId} className="my-1 border-t border-border" />}
          <button type="button" role={item.checked === undefined ? 'menuitem' : 'menuitemradio'} aria-checked={item.checked} tabIndex={-1} data-testid={item.testId} title={item.title} aria-disabled={item.disabled || undefined}
            style={item.indent ? { paddingLeft: `${12 + item.indent * 14}px` } : undefined}
            onClick={() => { if (item.disabled) return; leave(); item.onClick(); }}
            className={`w-full flex items-center gap-2 px-3 min-h-[34px] pointer-coarse:min-h-11 text-left whitespace-nowrap outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus ${
              item.disabled ? 'opacity-50 cursor-default' : `cursor-pointer ${item.danger ? 'text-danger hover:bg-danger-subtle focus:bg-danger-subtle' : 'hover:bg-hover focus:bg-hover'}`}`}>
            {item.icon}
            {item.sub
              ? <span className="flex-1 min-w-0 py-1.5"><span className="block truncate">{item.label}</span><span className="block text-xs leading-4 text-text-muted whitespace-normal">{item.sub}</span></span>
              : <span className="flex-1 min-w-0 truncate">{item.label}</span>}
            {item.checked && <span aria-hidden="true" className="ml-2">✓</span>}
            {item.kbd && <kbd aria-hidden="true" className="ml-4 font-mono text-2xs text-text-muted">{item.kbd}</kbd>}
          </button>
        </Fragment>
      ))}
    </div>,
    document.body,
  );
}
