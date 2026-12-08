// Escape closes only the top layer (UX-202). Lower layers (e.g. the mobile
// nav drawer) call isTopLayerOpen() in a capture-phase keydown listener, before
// the dialog's own handler can unmount it. A modal/menu is detected by
// role="dialog", role="menu" or a data-modal-overlay attribute; a component
// that handles Escape itself can also call event.preventDefault().
export const TOP_LAYER_SELECTOR = '[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"],[data-modal-overlay]';

export function isTopLayerOpen(e?: KeyboardEvent): boolean {
  return !!e?.defaultPrevented || !!document.querySelector(TOP_LAYER_SELECTOR);
}
