import React from 'react';
import { useToastStore } from '../../store/toastStore';
import { X } from 'lucide-react';

export const ToastContainer: React.FC = () => {
  const { toasts, removeToast } = useToastStore();

  return (
    <div role="status" aria-live="polite" className="fixed inset-x-3 bottom-[calc(env(safe-area-inset-bottom)+2.75rem)] items-end sm:inset-x-auto sm:bottom-4 sm:right-4 z-[10000] flex flex-col gap-2 sm:max-w-[calc(100vw-2rem)]">
      {toasts.map((toast) => (
        <div
          key={toast.id}
          data-testid={`toast-${toast.type}`}
          className={`flex items-center justify-between gap-3 min-w-[min(300px,100%)] max-w-md p-3 rounded-lg shadow-lg bg-surface text-text border border-border border-l-4 ${
            toast.type === 'error' ? 'border-l-red-600' :
            toast.type === 'success' ? 'border-l-green-600' :
            'border-l-blue-600'
          }`}
        >
          <span className="text-sm break-words min-w-0">{toast.message}</span>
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
