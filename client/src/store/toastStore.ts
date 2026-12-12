import { create } from 'zustand';

export type ToastType = 'success' | 'error' | 'info' | 'warning';

export interface Toast {
  id: string;
  type: ToastType;
  message: string;
  action?: { label: string; run: () => void; testId?: string };
  title?: string;
}

interface ToastState {
  toasts: Toast[];
  addToast: (type: ToastType, message: string, action?: Toast['action'], title?: string) => void;
  removeToast: (id: string) => void;
}

const timers = new Map<string, ReturnType<typeof setTimeout>>();

export const useToastStore = create<ToastState>((set, get) => ({
  toasts: [],
  addToast: (type, message, action, title) => {
    // Identical toast already showing: refresh its timer instead of stacking a duplicate.
    const dup = get().toasts.find((t) => t.type === type && t.message === message && t.title === title);
    if (dup) clearTimeout(timers.get(dup.id));
    const id = dup ? dup.id : crypto.randomUUID();
    if (!dup) set((state) => ({ toasts: [...state.toasts, { id, type, message, action, title }] }));
    timers.set(id, setTimeout(() => {
      set((state) => ({ toasts: state.toasts.filter((t) => t.id !== id) }));
    }, 5000)); // 5 seconds duration
  },
  removeToast: (id) => set((state) => ({ toasts: state.toasts.filter((t) => t.id !== id) })),
}));
