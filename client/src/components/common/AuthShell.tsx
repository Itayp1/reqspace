import { useEffect, useRef, type ReactNode } from 'react';

export const authCard = 'bg-background p-6 rounded-lg shadow-md border border-border';

/**
 * The frame of every page before the app: logo, title, then the page's cards. It grows with its content and the
 * page scrolls, so nothing is cut off in a short window; with room to spare it sits in the middle.
 */
export function AuthShell({ title, titleTestId, testid, top, children }: { title?: ReactNode; titleTestId?: string; testid?: string; top?: ReactNode; children: ReactNode }) {
  // A page that swaps its state (sent, done, link expired) puts the focus on the new heading, so it is read out (UX-A15).
  const heading = useRef<HTMLHeadingElement>(null);
  const first = useRef(typeof title === 'string' ? title : '');
  useEffect(() => {
    if (typeof title !== 'string' || title === first.current) return;
    first.current = title;
    heading.current?.focus();
  }, [title]);
  return (
    <div className="flex min-h-screen flex-col items-center bg-surface px-4 py-10">
      <main className="w-full max-w-[440px] my-auto" data-testid={testid}>
        {top}
        <div className="flex flex-col items-center mb-5">
          <img src="/reqspace-logo.jpg" alt="reqSpace Logo" className="h-14 w-14 rounded-xl object-cover border border-border shadow-sm" />
          {title && <h1 ref={heading} tabIndex={-1} data-testid={titleTestId} className="outline-none mt-3 text-2xl font-bold text-center text-balance break-words max-w-full">{title}</h1>}
        </div>
        {children}
      </main>
    </div>
  );
}
