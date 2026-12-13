/**
 * What's new: `CHANGELOG.md` (repo root) as the client build bundles it, and the rules for showing it.
 * Pure code with no imports: `vite.config.ts` uses the parser at build time.
 */
export interface ChangelogEntry { version: string; date?: string; items: string[] }

/**
 * `## 1.12.0 (2026-12-15)` (the date is optional) starts a version; each `- ` line under it is one change.
 * Versions with no lines are left out. The order of the file is kept (newest first).
 */
export function parseChangelog(md: string): ChangelogEntry[] {
  const out: ChangelogEntry[] = [];
  let cur: ChangelogEntry | null = null;
  for (const line of md.split(/\r?\n/)) {
    const h = line.match(/^##\s+v?(\d+(?:\.\d+)*)\s*(?:\((\d{4}-\d{2}-\d{2})\))?\s*$/);
    if (h) { cur = { version: h[1], ...(h[2] ? { date: h[2] } : {}), items: [] }; out.push(cur); continue; }
    if (/^#/.test(line)) { cur = null; continue; }
    const item = line.match(/^\s*[-*]\s+(.*\S)\s*$/);
    if (cur && item) cur.items.push(item[1]);
  }
  return out.filter((e) => e.items.length);
}

const parts = (v: string) => v.split('-')[0].split('.').map((n) => Number(n) || 0);
/** Below zero when `a` is older than `b`. `1.12.0` is newer than `1.11.53`; a `-dev` suffix is ignored. */
export function compareVersions(a: string, b: string): number {
  const x = parts(a), y = parts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0);
  return 0;
}
export const isVersion = (v: string | null | undefined): v is string => !!v && /^\d+(\.\d+)*/.test(v);

/** A server never lists versions newer than itself. */
export const listedVersions = (log: ChangelogEntry[], running: string) => log.filter((e) => compareVersions(e.version, running) <= 0);
/** The versions with lines that are newer than the one this user last saw here, up to the running one. */
export const unseenVersions = (log: ChangelogEntry[], running: string, stored: string | null) =>
  (isVersion(stored) ? listedVersions(log, running).filter((e) => compareVersions(e.version, stored) > 0) : []);

/** `1.14.3` -> `1.14`: the card shows only when this (the middle number) goes up. */
const minorOf = (v: string) => parts(v).slice(0, 2).join('.');

/**
 * What happens when the app opens: `store` is the version to remember now (never lower than the stored one),
 * `card` says whether the "reqSpace was updated" card shows. It shows once: the version is stored when it shows,
 * and only for a new middle number (a release), never for a patch.
 */
export function whatsNewOnOpen(log: ChangelogEntry[], running: string, stored: string | null): { store?: string; card: boolean } {
  if (!isVersion(running)) return { card: false };
  if (!isVersion(stored)) return { store: running, card: false }; // first install, or a new browser
  if (compareVersions(running, stored) <= 0) return { card: false }; // same version, or the server was rolled back
  if (compareVersions(minorOf(running), minorOf(stored)) <= 0) return { store: running, card: false }; // a patch only
  if (!unseenVersions(log, running, stored).length) return { store: running, card: false }; // nothing a user can see changed
  return { store: running, card: true };
}

export const lastSeenKey = (userId: string) => `reqspace.whatsNew.lastSeen.${userId}`;
