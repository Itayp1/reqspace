import { useEffect, useRef, useState, type HTMLAttributes } from 'react';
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
}

export function ModalOverlay({ top, z = MODAL_Z, className = '', children, ...rest }: ModalOverlayProps) {
  // UX-213: give focus back to the opener when the modal unmounts (skipped if it is gone
  // or something else already took focus).
  // Captured during render: autoFocus inside the modal runs at commit, before effects.
  const [opener] = useState(() => document.activeElement as HTMLElement | null);
  const self = useRef<HTMLDivElement>(null);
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
  return createPortal(
    <div ref={self} data-modal-overlay data-sheet={top ? undefined : ''} {...rest} className={`fixed inset-0 ${z} bg-(--color-overlay) backdrop-blur-[2px] flex justify-center p-4 ${top ? 'items-start pt-24' : 'items-center'} ${className}`}>
      {children}
    </div>,
    document.body,
  );
}
