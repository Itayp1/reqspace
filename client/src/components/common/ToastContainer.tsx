import React, { useEffect, useState } from 'react';
import { useToastStore, type Toast } from '../../store/toastStore';
import { CircleCheck, CircleX, Info, TriangleAlert, X } from 'lucide-react';

/** A quoted name inside a toast keeps its own direction, so a Hebrew name does not scramble the sentence. The text is unchanged. */
const isolateQuoted = (message: string) =>
  message.split(/(?<=["“])([^"“”\n]+)(?=["”])/).map((part, i) => (i % 2 ? <bdi key={i}>{part}</bdi> : part));

const KIND = {
  success: { Icon: CircleCheck, word: 'Success', color: 'text-success', edge: 'border-l-success' },
  error: { Icon: CircleX, word: 'Error', color: 'text-danger', edge: 'border-l-danger' },
  warning: { Icon: TriangleAlert, word: 'Warning', color: 'text-warning', edge: 'border-l-warning' },
  info: { Icon: Info, word: 'Note', color: 'text-info', edge: 'border-l-info' },
};

export const ToastContainer: React.FC = () => {
  const { toasts, removeToast, holdToast, releaseToast } = useToastStore();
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

  const card = (toast: Toast) => {
    const { Icon, word, color, edge } = KIND[toast.type];
    return (
      <div
        key={toast.id}
        data-testid={`toast-${toast.type}`}
        onMouseEnter={() => holdToast(toast.id)}
        onMouseLeave={() => releaseToast(toast.id)}
        onFocus={() => holdToast(toast.id)}
        onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) releaseToast(toast.id); }}
        className={`flex items-start gap-2.5 p-3 rounded-lg shadow-(--shadow-raised) bg-surface-raised text-text border border-border border-l-4 ${edge}`}
      >
        <Icon size={16} aria-hidden="true" className={`shrink-0 mt-0.5 ${color}`} />
        {/* With a title, the action has its own line below the text; a one-line toast keeps it beside. */}
        <div className={`flex-1 min-w-0 flex ${toast.title ? 'flex-col items-start gap-1.5' : 'items-start gap-2.5'}`}>
          <span className="flex-1 min-w-0 max-w-full text-sm break-words">
            <span className="sr-only">{word}: </span>
            {toast.title && <strong className="block">{toast.title}</strong>}
            {isolateQuoted(String(toast.message))}
          </span>
          {toast.action && (
            <button data-testid={toast.action.testId} onClick={() => { toast.action!.run(); removeToast(toast.id); }}
              className={`shrink-0 px-2 py-0.5 ${toast.title ? '-ml-2 pointer-coarse:min-h-11' : '-my-0.5'} text-sm font-semibold text-primary-strong dark:text-primary hover:bg-hover rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-focus`}>{toast.action.label}</button>
          )}
        </div>
        <button
          onClick={() => removeToast(toast.id)}
          className="hit -my-0.5 hover:bg-hover rounded text-text-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-focus"
          aria-label="Close notification"
          title="Close"
        >
          <X size={16} aria-hidden="true" />
        </button>
      </div>
    );
  };

  // Both live regions exist before their first toast, so it is announced. Errors are nearest the corner.
  return (
    <div data-toast-top={sheetOpen ? '' : undefined}
      className={`fixed inset-x-3 bottom-[calc(env(safe-area-inset-bottom)+2.75rem)] sm:inset-x-auto sm:bottom-4 sm:right-4 z-[10000] flex flex-col sm:w-[360px] sm:max-w-[calc(100vw-2rem)] ${sheetOpen ? 'max-md:top-[calc(env(safe-area-inset-top)+0.5rem)] max-md:bottom-auto' : ''}`}>
      <div role="status" aria-live="polite" data-testid="toasts-status" className="flex flex-col gap-2">{toasts.filter((t) => t.type !== 'error').map(card)}</div>
      <div role="alert" data-testid="toasts-alert" className="flex flex-col gap-2 [&:not(:empty)]:mt-2">{toasts.filter((t) => t.type === 'error').map(card)}</div>
    </div>
  );
};
