import React, { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

interface ContextMenuProps {
  x: number;
  y: number;
  items: {
    label: string;
    icon?: React.ReactNode;
    onClick: () => void;
    danger?: boolean;
    /** Draw a divider above this item (groups create / manage / share / delete). */
    separator?: boolean;
    testId?: string;
    /** Tooltip with the full label (long labels are cut with "…"). */
    title?: string;
  }[];
  onClose: () => void;
}

export function ContextMenu({ x, y, items, onClose }: ContextMenuProps) {
  const [position, setPosition] = useState({ x, y });
  const menuRef = useRef<HTMLDivElement>(null);

  // Only one menu at a time (UX-006): the request tab menu closes on any window click, so tell it
  // before this menu starts listening for clicks itself. Other menus close on the mousedown that opened this one.
  // Layout effect declared first, so it runs before the listeners below are attached.
  useLayoutEffect(() => { window.dispatchEvent(new MouseEvent('click')); }, []);

  useLayoutEffect(() => {
    const handleResize = () => onClose();
    const handleClick = () => onClose();
    // Scrolling the menu's own list must not close it.
    const handleScroll = (e: Event) => { if (!menuRef.current?.contains(e.target as Node)) onClose(); };
    const handleKeyDown = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); onClose(); } };
    // A right/middle click elsewhere fires no 'click', so also close on any press outside the menu, and on blur (alt-tab, iframe).
    const handlePointerDown = (e: MouseEvent) => { if (!menuRef.current?.contains(e.target as Node)) onClose(); };
    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('mousedown', handlePointerDown, true);
    // Another right-click anywhere (also the keyboard menu key) opens a different menu: close this one.
    window.addEventListener('contextmenu', handlePointerDown, true);
    window.addEventListener('blur', handleResize);
    window.addEventListener('resize', handleResize);
    window.addEventListener('click', handleClick);
    window.addEventListener('scroll', handleScroll, true);

    // Ensure menu stays within viewport (clamp both edges, not just overflow correction)
    // Measured: the menu grows to its longest label (min 12rem, max 20rem).
    const menuWidth = menuRef.current?.offsetWidth || 192;
    const menuHeight = Math.min(menuRef.current?.offsetHeight || items.length * 36 + items.filter(i => i.separator).length * 9 + 8, window.innerHeight - 8);
    let newX = x;
    let newY = y;

    if (x + menuWidth > window.innerWidth) {
      newX = x - menuWidth;
    }
    if (y + menuHeight > window.innerHeight) {
      newY = y - menuHeight;
    }
    newX = Math.max(4, Math.min(newX, window.innerWidth - menuWidth - 4));
    newY = Math.max(4, Math.min(newY, window.innerHeight - menuHeight - 4));
    setPosition({ x: newX, y: newY });

    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('mousedown', handlePointerDown, true);
      window.removeEventListener('contextmenu', handlePointerDown, true);
      window.removeEventListener('blur', handleResize);
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('click', handleClick);
      window.removeEventListener('scroll', handleScroll, true);
    };
  }, [x, y, items, onClose]);

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      className="fixed z-[9999] min-w-48 w-max max-w-80 py-1 max-h-[calc(100vh-8px)] overflow-y-auto bg-background border border-border shadow-xl rounded-md"
      style={{ left: position.x, top: position.y }}
      onClick={(e) => e.stopPropagation()}
    >
      {items.map((item, i) => (
        <React.Fragment key={i}>
        {item.separator && i > 0 && <div role="separator" data-testid="context-menu-separator" className="my-1 border-t border-border" />}
        <button
          role="menuitem"
          data-testid={item.testId ?? 'context-menu-item'}
          title={item.title}
          className={`w-full flex items-center gap-2 px-3 py-2 text-sm text-left whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary transition-colors ${
            item.danger
              ? 'text-danger hover:bg-danger-subtle focus-visible:bg-danger-subtle hover:text-danger focus-visible:text-danger'
              : 'text-text hover:bg-primary/15 focus-visible:bg-primary/15 hover:text-primary-strong focus-visible:text-primary-strong dark:hover:text-primary dark:focus-visible:text-primary'
          }`}
          onClick={() => {
            item.onClick();
            onClose();
          }}
        >
          {item.icon}
          <span className="truncate">{item.label}</span>
        </button>
        </React.Fragment>
      ))}
    </div>,
    document.body
  );
}
