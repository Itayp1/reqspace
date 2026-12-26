import { useEffect } from 'react';

/** Closing or reloading the page with unsaved edits asks first (the browser shows its own text).
 *  Not in the desktop app: it shows no dialog, so a cancelled unload would silently block closing or reloading. */
export function useLeaveGuard(dirty: boolean) {
  useEffect(() => {
    if (!dirty || (window as any).electron || /\bElectron\//.test(navigator.userAgent)) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
}
