import { useEffect, useRef, useState, type HTMLAttributes, type MouseEventHandler } from 'react';
import { createPortal } from 'react-dom';

/**
 * The one backdrop every modal uses (UX-005): portalled to <body> so no transformed or
 * z-indexed ancestor can trap it, and z-[100] so it covers the sidebar (z-40) and the
 * mobile header. Layers above it: ConfirmModal (z-[200]), context menus (z-[9999]),
 * toasts (z-[10000]). Two open modals share z-[100]; the later one is later in <body>, so it is on top.
 */
export const MODAL_Z = 'z-[100]';
export const CONFIRM_Z = 'z-[200]';

interface ModalOverlayProps extends HTMLAttributes<HTMLDivElement> {
  /** Pin the dialog near the top instead of centring it (search palette). */
  top?: boolean;
  /** Stacking layer; ConfirmModal passes CONFIRM_Z. */
  z?: string;
  /** A click outside reaches the dialog even after typing: it asks before dropping work, or there is none (a search). */
  outsideAlways?: boolean;
}

const FIELD = 'input:not([type="button"]):not([type="submit"]):not([type="reset"]), textarea, select, [contenteditable="true"]';

/** What Tab can reach inside `el`, in DOM order. */
function tabbables(el: HTMLElement): HTMLElement[] {
  return [...el.querySelectorAll<HTMLElement>('a[href], button, input, select, textarea, iframe, [tabindex], [contenteditable="true"]')].filter((n) =>
    n.tabIndex >= 0 && !(n as HTMLButtonElement).disabled && !n.closest('[hidden], [inert]') && (n.checkVisibility?.({ visibilityProperty: true }) ?? true)
    // A radio group is one stop: its checked button.
    && !(n instanceof HTMLInputElement && n.type === 'radio' && !n.checked && n.name && el.querySelector(`input[type="radio"][name="${CSS.escape(n.name)}"]:checked`)));
}

/** The overlay the user is looking at: the highest layer, the later one on a tie. */
function topOverlay(): Element | undefined {
  return [...document.querySelectorAll<HTMLElement>('[data-modal-overlay]')].reduce<HTMLElement | undefined>(
    (top, el) => (!top || Number(el.dataset.z) >= Number(top.dataset.z) ? el : top), undefined);
}

/**
 * The one focus trap of every dialog: focus moves in on open (a field that already took it keeps it), and Tab
 * stays inside the top-most overlay. A popup portalled out of the dialog (menu, list, autocomplete) handles its
 * own keys, and so does anything that calls preventDefault on Tab (the code editors).
 */
function useFocusTrap(self: { current: HTMLDivElement | null }) {
  useEffect(() => {
    const el = self.current;
    if (!el) return;
    if (!el.contains(document.activeElement)) {
      // Never a button (a stray Enter would press it, e.g. Close): a field, or else the dialog itself.
      let target = el.querySelector<HTMLElement>('[autofocus], [data-autofocus]') ?? tabbables(el).find((n) => n.matches(FIELD));
      if (!target) {
        target = el.querySelector<HTMLElement>('[role="dialog"], [role="alertdialog"]') ?? (el.firstElementChild as HTMLElement | null) ?? el;
        target.setAttribute('tabindex', '-1');
        target.style.outline = 'none';
      }
      target.focus({ preventScroll: true });
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Tab' || e.defaultPrevented || topOverlay() !== el) return;
      const at = e.target as Node;
      const inside = el.contains(at);
      // Outside the dialog, only the page behind it (#root) and a lost focus are pulled back in.
      if (!inside && at !== document.body && !document.getElementById('root')?.contains(at)) return;
      const items = tabbables(el);
      const side = e.shiftKey ? Node.DOCUMENT_POSITION_PRECEDING : Node.DOCUMENT_POSITION_FOLLOWING;
      // Native Tab does the rest, as long as there is somewhere left to go in this direction.
      if (inside && items.some((n) => n !== at && !n.contains(at) && at.compareDocumentPosition(n) & side)) return;
      e.preventDefault();
      items[e.shiftKey ? items.length - 1 : 0]?.focus();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [self]);
}

export function ModalOverlay({ top, z = MODAL_Z, className = '', children, outsideAlways, onClick, onMouseDown, ...rest }: ModalOverlayProps) {
  // UX-213: give focus back to the opener when the modal unmounts (skipped if it is gone
  // or something else already took focus).
  // Captured during render: autoFocus inside the modal runs at commit, before effects.
  const [opener] = useState(() => document.activeElement as HTMLElement | null);
  const self = useRef<HTMLDivElement>(null);
  useFocusTrap(self);
  useEffect(() => {
    window.dispatchEvent(new Event('reqspace:modal-open')); // MainLayout closes the mobile drawer
    const el = self.current;
    return () => {
      // Still in the page: not an unmount but StrictMode's effect re-run, which would pull focus off the autoFocus field.
      if (el?.isConnected) return;
      const a = document.activeElement;
      if (opener && opener !== document.body && opener.isConnected && (!a || a === document.body || a === document.documentElement || !!el?.contains(a))) opener.focus();
    };
  }, [opener]);
  // UX-A4: once something was typed or chosen, a click outside no longer closes (the dialog's buttons and Escape do).
  const dirty = useRef(false);
  const touch = () => { dirty.current = true; };
  const outside = (handler?: MouseEventHandler<HTMLDivElement>): MouseEventHandler<HTMLDivElement> | undefined =>
    handler && ((e) => { if (e.target !== e.currentTarget || outsideAlways || !dirty.current) handler(e); });
  return createPortal(
    <div ref={self} data-modal-overlay data-z={Number(z.match(/\d+/)?.[0])} data-sheet={top ? undefined : ''} {...rest} onClick={outside(onClick)} onMouseDown={outside(onMouseDown)} onInputCapture={touch} onChangeCapture={touch} className={`fixed inset-0 ${z} bg-(--color-overlay) backdrop-blur-[2px] flex justify-center p-4 ${top ? 'items-start pt-24' : 'items-center'} ${className}`}>
      {children}
    </div>,
    document.body,
  );
}
