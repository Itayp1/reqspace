import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { Sparkles, X } from 'lucide-react';
import { ModalOverlay } from './ModalOverlay';
import { useAuthStore } from '../../store/authStore';
import { compareVersions, isVersion, lastSeenKey, listedVersions, unseenVersions, whatsNewOnOpen } from '../../utils/changelog';

/**
 * What's new (docs/plans/whats-new-spec.md): after a release (a new middle number) a small card says so, once per user and browser (seen as soon as it shows);
 * the list (the bundled CHANGELOG.md) opens from the card, the top bar's "More actions" menu and Settings > About.
 */
const RUNNING = __APP_VERSION__;
const LOG = __CHANGELOG__;
const MAX_VERSIONS = 3;

/** The desktop app, when it shows the client of a remote server: its own version. */
export function useDesktopVersion(): string | undefined {
  const [version, setVersion] = useState<string | undefined>();
  useEffect(() => {
    // Asked of the desktop shell after start; a blocking call in the preload would hold the window.
    Promise.resolve((window as any).electron?.desktopInfo?.()).then((d) => setVersion(d?.remote && d.version ? String(d.version) : undefined)).catch(() => {});
  }, []);
  return version;
}

const read = (userId: string) => { try { return localStorage.getItem(lastSeenKey(userId)); } catch { return null; } };
const write = (userId: string, version: string) => { try { localStorage.setItem(lastSeenKey(userId), version); } catch { /* private mode */ } };

interface Shown { /** Versions the user had not seen when the list was opened. */ fresh: string[]; /** The newer version this user saw here before (the server was rolled back). */ rolledBack?: string }
/** `prev`: the version seen before this open, when the card stored the running one (its New badges). */
const useWhatsNew = create<{ card: boolean; dialog: Shown | null; prev?: string }>(() => ({ card: false, dialog: null }));

/** This page load's decision per user: the card stays until the user acts, even if the app remounts; a reload never brings it back. */
const opened = new Map<string, { card: boolean; prev?: string }>();
const acted = () => opened.forEach((o) => { o.card = false; o.prev = undefined; });

/** Seen: the running version is remembered (never a lower one than is stored). */
function markSeen(): Shown {
  const userId = useAuthStore.getState().user?.id;
  const stored = useWhatsNew.getState().prev ?? (userId ? read(userId) : null);
  const older = isVersion(stored) && isVersion(RUNNING) && compareVersions(RUNNING, stored) < 0;
  const fresh = isVersion(RUNNING) ? unseenVersions(LOG, RUNNING, stored).map((e) => e.version) : [];
  if (userId && isVersion(RUNNING) && !older) write(userId, RUNNING);
  return { fresh, rolledBack: older ? stored! : undefined };
}
/** Opens the list (from the card, the menu or Settings). It also counts as seen. */
export const openWhatsNew = () => { const dialog = markSeen(); acted(); useWhatsNew.setState({ card: false, dialog, prev: undefined }); };
const dismiss = () => { acted(); useWhatsNew.setState({ card: false, prev: undefined }); };

const fmtDate = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
/** A dialog or a menu is open: the card waits (it never covers one). */
const busy = () => [...document.querySelectorAll('[data-modal-overlay], [role="dialog"], [role="menu"]')].some((el) => !el.closest('[data-testid="whats-new-card"]') && (el as HTMLElement).getClientRects().length > 0);

/** Mounted in the main app only (after sign-in): never on the sign-in, setup or share pages. */
export function WhatsNewHost() {
  const userId = useAuthStore((s) => s.user?.id);
  const card = useWhatsNew((s) => s.card);
  const dialog = useWhatsNew((s) => s.dialog);
  const [clear, setClear] = useState(false);
  useEffect(() => {
    if (!userId) return;
    // Decided once per page load and user (an effect that runs again must not see its own stored version).
    if (!opened.has(userId)) {
      const stored = read(userId);
      const r = whatsNewOnOpen(LOG, RUNNING, stored);
      if (r.store) write(userId, r.store);
      opened.set(userId, { card: r.card, prev: r.card ? stored! : undefined });
    }
    const o = opened.get(userId)!;
    useWhatsNew.setState({ card: o.card, prev: o.prev });
    return () => useWhatsNew.setState({ card: false, dialog: null });
  }, [userId]);
  useEffect(() => {
    if (!card) { setClear(false); return; }
    const look = () => setClear(!busy());
    look();
    const t = setInterval(look, 400);
    return () => clearInterval(t);
  }, [card]);

  return (
    <>
      {card && clear && (
        <div role="status" aria-live="polite" data-testid="whats-new-card"
          className="absolute left-4 bottom-10 z-40 w-80 max-w-[calc(100%-2rem)] max-sm:left-2 max-sm:right-2 max-sm:bottom-12 max-sm:w-auto max-sm:max-w-none rounded-lg border-l-4 border-l-primary border border-border bg-surface-raised shadow-(--shadow-raised) p-3 pr-9 text-sm text-text flex flex-col gap-1.5">
          <button type="button" tabIndex={-1} data-testid="whats-new-card-close" title="Dismiss" aria-label="Dismiss" className="absolute right-1.5 top-1.5 p-1 rounded text-text-muted hover:bg-hover pointer-coarse:min-w-11 pointer-coarse:min-h-11" onClick={dismiss}><X size={14} aria-hidden="true" /></button>
          <b className="flex items-center gap-1.5"><Sparkles size={14} aria-hidden="true" className="text-primary-strong dark:text-primary" /> reqSpace was updated</b>
          <span data-testid="whats-new-card-text" className="text-text-muted">{`See what changed since you last opened it. You now have ${RUNNING}.`}</span>
          <div className="mt-1 flex flex-wrap gap-2">
            <button type="button" data-testid="whats-new-see" className="h-8 px-3 rounded bg-primary-strong text-white hover:bg-primary-strong-hover text-sm font-medium pointer-coarse:min-h-11" onClick={openWhatsNew}>See what's new</button>
            <button type="button" data-testid="whats-new-dismiss" className="h-8 px-3 rounded border border-border bg-surface text-text hover:bg-hover text-sm pointer-coarse:min-h-11" onClick={dismiss}>Dismiss</button>
          </div>
        </div>
      )}
      {dialog && <WhatsNewDialog {...dialog} />}
    </>
  );
}

function WhatsNewDialog({ fresh, rolledBack }: Shown) {
  const [all, setAll] = useState(false);
  const close = () => useWhatsNew.setState({ dialog: null });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); close(); } };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  const listed = isVersion(RUNNING) ? listedVersions(LOG, RUNNING) : LOG;
  const unseen = listed.filter((e) => fresh.includes(e.version));
  const list = all ? listed : (unseen.length ? unseen : listed).slice(0, MAX_VERSIONS);
  const rest = listed.length - list.length;
  const desktop = useDesktopVersion();
  const noteBox = 'rounded border border-info bg-info-subtle text-info px-3 py-2 text-sm';
  return (
    <ModalOverlay onClick={close} role="presentation" className="max-sm:p-0">
      <div role="dialog" aria-modal="true" aria-label="What's new" data-testid="whats-new-dialog" onClick={(e) => e.stopPropagation()}
        className="bg-background border border-border rounded-lg shadow-xl w-full max-w-xl max-h-full flex flex-col max-sm:h-full max-sm:max-w-none max-sm:rounded-none max-sm:border-0">
        <h2 className="shrink-0 px-6 pt-5 pb-3 text-base font-semibold text-text">What's new</h2>
        <div className="min-h-0 flex-1 overflow-y-auto px-6 flex flex-col gap-3">
          <div data-testid="whats-new-list" className="flex flex-col gap-3">
            {rolledBack && <div data-testid="whats-new-older-server" className={noteBox}>{`This server runs reqSpace ${RUNNING}, an older version than the ${rolledBack} you saw here before. Changes after ${RUNNING} are not listed, and their features are not available here.`}</div>}
            {desktop && <div data-testid="whats-new-desktop" className={noteBox}>{`These are the changes of the server you are connected to (${RUNNING}). Desktop app ${desktop}.`}</div>}
            {list.map((e) => (
              <section key={e.version}>
                <h3 data-testid={`whats-new-version-${e.version}`} className="flex flex-wrap items-baseline gap-2 text-sm font-semibold text-text">
                  {e.version}
                  {e.date && <small className="font-normal text-text-muted">{fmtDate(e.date)}</small>}
                  {fresh.includes(e.version) && <span data-testid="whats-new-badge" className="rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary-strong dark:text-primary">New</span>}
                </h3>
                <ul className="mt-1 list-disc pl-5 text-sm text-text flex flex-col gap-1">{e.items.map((t, i) => <li key={i} dir="auto">{t}</li>)}</ul>
              </section>
            ))}
            {!list.length && <p className="text-sm text-text-muted">No updates are listed for this version.</p>}
          </div>
          {rest > 0 && (
            <div data-testid="whats-new-more" className="text-sm text-text-muted">
              {rest === 1 ? '1 earlier update. ' : `${rest} earlier updates. `}
              <button type="button" data-testid="whats-new-all" className="underline font-medium text-primary-strong dark:text-primary rounded pointer-coarse:min-h-11" onClick={() => setAll(true)}>See all updates</button>
            </div>
          )}
          {all && <div data-testid="whats-new-all-shown" className="text-sm text-text-muted">All updates are shown.</div>}
        </div>
        <div className="shrink-0 flex justify-end px-6 py-4">
          <button type="button" autoFocus data-testid="whats-new-close" className="px-4 py-2 text-sm rounded-lg bg-primary-strong text-white hover:bg-primary-strong-hover font-medium max-md:min-h-11" onClick={close}>Close</button>
        </div>
      </div>
    </ModalOverlay>
  );
}
