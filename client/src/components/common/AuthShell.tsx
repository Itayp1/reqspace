import type { ReactNode } from 'react';

export const authCard = 'bg-background p-6 rounded-lg shadow-md border border-border';

/**
 * The frame of every page before the app: logo, title, then the page's cards. It grows with its content and the
 * page scrolls, so nothing is cut off in a short window; with room to spare it sits in the middle.
 */
export function AuthShell({ title, titleTestId, testid, top, children }: { title?: ReactNode; titleTestId?: string; testid?: string; top?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col items-center bg-surface px-4 py-10">
      <main className="w-full max-w-[440px] my-auto" data-testid={testid}>
        {top}
        <div className="flex flex-col items-center mb-5">
          <img src="/reqspace-logo.jpg" alt="reqSpace Logo" className="h-14 w-14 rounded-xl object-cover border border-border shadow-sm" />
          {title && <h1 data-testid={titleTestId} className="mt-3 text-2xl font-bold text-center text-balance break-words max-w-full">{title}</h1>}
        </div>
        {children}
      </main>
    </div>
  );
}
