import { useEffect, useReducer } from 'react';

/** "12 s", "1 min 05 s", "1 h 02 min" (rounded down). */
export function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s} s`;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (s < 3600) return `${Math.floor(s / 60)} min ${pad(s % 60)} s`;
  return `${Math.floor(s / 3600)} h ${pad(Math.floor(s / 60) % 60)} min`;
}

/** Milliseconds since `since`, re-rendering every second while it is set. */
export function useElapsed(since: number | undefined): number {
  const [, tick] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (since == null) return;
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [since]);
  return since == null ? 0 : Date.now() - since;
}
