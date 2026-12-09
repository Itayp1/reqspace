import type { HTMLAttributes } from 'react';

/**
 * The shared modal card (put it inside <ModalOverlay>): raised surface with a hairline border in dark
 * mode, soft shadow, rounded-xl, and full width on phones.
 * Width: pass `max-w-*`, never `w-*` (the base is `w-full`, which would win).
 */
export function DialogPanel({ className = '', ...rest }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div {...rest}
      className={`bg-surface-raised text-text border border-border dark:border-white/10 shadow-(--shadow-raised) rounded-xl w-full overflow-hidden flex flex-col animate-[dialog-in_var(--duration-base)_var(--ease-out-quint)] ${className}`} />
  );
}
