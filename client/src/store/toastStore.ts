import { create } from 'zustand';

export type ToastType = 'success' | 'error' | 'info' | 'warning';

export interface Toast {
  id: string;
  type: ToastType;
  message: string;
  /** `dismissed` runs when the toast goes away (timed out, closed, or after `run`). */
  action?: { label: string; run: () => void; testId?: string; dismissed?: () => void };
  title?: string;
  /** A new toast of the same group replaces this one (e.g. the tree's Copied / Pasted / Moved). */
  group?: string;
  /** Stays until the user closes it (news about their own access). */
  sticky?: boolean;
}

interface ToastState {
  toasts: Toast[];
  addToast: (type: ToastType, message: string, action?: Toast['action'], title?: string, group?: string, sticky?: boolean) => void;
  removeToast: (id: string) => void;
  /** The pointer or the focus is on the toast: its clock stops. */
  holdToast: (id: string) => void;
  /** They left it: the clock starts again from the full time. */
  releaseToast: (id: string) => void;
}

const timers = new Map<string, ReturnType<typeof setTimeout>>();

export const useToastStore = create<ToastState>((set, get) => {
  const removeToast = (id: string) => {
    clearTimeout(timers.get(id));
    timers.delete(id);
    const gone = get().toasts.find((t) => t.id === id);
    set((state) => ({ toasts: state.toasts.filter((t) => t.id !== id) }));
    gone?.action?.dismissed?.();
  };
  /** 5 seconds; errors and toasts with an action 10 (time to read the reason or reach the button). */
  const start = (id: string) => {
    clearTimeout(timers.get(id));
    const t = get().toasts.find((x) => x.id === id);
    if (t && !t.sticky) timers.set(id, setTimeout(() => removeToast(id), t.type === 'error' || t.action ? 10_000 : 5000));
  };
  return {
    toasts: [],
    addToast: (type, message, action, title, group, sticky) => {
      if (group) get().toasts.filter((t) => t.group === group && !(t.type === type && t.message === message)).forEach((t) => removeToast(t.id));
      // Identical toast already showing: refresh its timer instead of stacking a duplicate.
      // Each Undo and each pending action is about its own thing, so those are never merged.
      const dup = action?.dismissed || action?.label === 'Undo' ? undefined : get().toasts.find((t) => t.type === type && t.message === message && t.title === title);
      const id = dup ? dup.id : crypto.randomUUID();
      if (!dup) set((state) => ({ toasts: [...state.toasts, { id, type, message, action, title, group, sticky }] }));
      start(id);
    },
    removeToast,
    holdToast: (id) => clearTimeout(timers.get(id)),
    releaseToast: start,
  };
});
