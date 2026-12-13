import React, { useEffect, useState } from 'react';
import { useToastStore } from '../../store/toastStore';
import { X } from 'lucide-react';

/** A quoted name inside a toast keeps its own direction, so a Hebrew name does not scramble the sentence. The text is unchanged. */
const isolateQuoted = (message: string) =>
  message.split(/(?<=["“])([^"“”\n]+)(?=["”])/).map((part, i) => (i % 2 ? <bdi key={i}>{part}</bdi> : part));

export const ToastContainer: React.FC = () => {
  const { toasts, removeToast } = useToastStore();
  // Below md a bottom sheet owns the bottom edge (its action buttons), so toasts move to the top while one is open.
  const [sheetOpen, setSheetOpen] = useState(false);
  useEffect(() => {
    const check = () => setSheetOpen(!!document.querySelector('[data-modal-overlay][data-sheet]'));
    check();
    const mo = new MutationObserver(check);
    // Sheets are portalled straight into <body>, so direct children are enough (no subtree walk on every editor mutation).
    mo.observe(document.body, { childList: true });
    return () => mo.disconnect();
  }, []);

  return (
    <div role="status" aria-live="polite" data-toast-top={sheetOpen ? '' : undefined}
      className={`fixed inset-x-3 bottom-[calc(env(safe-area-inset-bottom)+2.75rem)] items-end sm:inset-x-auto sm:bottom-4 sm:right-4 z-[10000] flex flex-col gap-2 sm:max-w-[calc(100vw-2rem)] ${sheetOpen ? 'max-md:top-[calc(env(safe-area-inset-top)+0.5rem)] max-md:bottom-auto' : ''}`}>
      {toasts.map((toast) => (
        <div
          key={toast.id}
          data-testid={`toast-${toast.type}`}
          className={`flex items-center justify-between gap-3 min-w-[min(300px,100%)] max-w-md p-3 rounded-lg shadow-lg bg-surface text-text border border-border border-l-4 ${
            toast.type === 'error' ? 'border-l-red-600' :
            toast.type === 'success' ? 'border-l-green-600' :
            toast.type === 'warning' ? 'border-l-amber-500' :
            'border-l-blue-600'
          }`}
        >
          <span className="text-sm break-words min-w-0">
            {toast.title && <strong className="block">{toast.title}</strong>}
            {isolateQuoted(String(toast.message))}
          </span>
          {toast.action && (
            <button data-testid={toast.action.testId} onClick={() => { toast.action!.run(); removeToast(toast.id); }}
              className="px-2 py-1 text-sm font-medium text-primary-strong dark:text-primary hover:bg-hover rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-primary">{toast.action.label}</button>
          )}
          <button
            onClick={() => removeToast(toast.id)}
            className="p-1 hover:bg-hover rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            aria-label="Close notification"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      ))}
    </div>
  );
};
