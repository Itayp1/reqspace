import { useEffect, useState } from 'react';
import { Info, TriangleAlert, X, RefreshCw } from 'lucide-react';
import { Button } from '../ui/Button';
import { DialogPanel } from '../ui/Dialog';
import { ModalOverlay } from './ModalOverlay';
import { useIsGuest, useRegistrationOpen } from '../../utils/guestMode';
import { exportEverything, refreshGuestData, showLocalFlash } from '../../utils/localBackup';
import { dismissNotice, dismissedNotices, FULL_RATIO, onOtherTabChange, refreshStorageInfo, useLocalStorageInfo, usedRatio } from '../../localBackend/storage';

type Act = [string, string, () => void];
type Kind = 'private' | 'full' | 'safari' | 'first';
const register = () => window.location.assign('/register');
const learnMore = () => window.dispatchEvent(new Event('open-where-saved'));

/** A guest's tab: reads the local data again when another tab of this browser changed it, and keeps the storage meter fresh. */
export function GuestSync() {
  const isGuest = useIsGuest();
  useEffect(() => {
    if (!isGuest) return;
    void refreshStorageInfo();
    showLocalFlash();
    return onOtherTabChange(refreshGuestData);
  }, [isGuest]);
  return null;
}

/** The bar under the header: one notice at a time, in this order: private window, storage almost full, Safari, first visit. */
export function GuestNotice() {
  const isGuest = useIsGuest();
  const info = useLocalStorageInfo();
  const [dismissed, setDismissed] = useState(dismissedNotices);
  const canRegister = useRegistrationOpen();
  if (!isGuest) return null;
  const pct = Math.round(usedRatio(info) * 100);
  const kind: Kind | null = info.browser === 'private' && !dismissed.includes('private') ? 'private'
    : usedRatio(info) >= FULL_RATIO && !dismissed.includes('full') ? 'full'
    : info.browser === 'safari' && !dismissed.includes('safari') ? 'safari'
    : !dismissed.includes('first') ? 'first' : null;
  if (!kind) return null;
  const save: Act = ['goRegister', 'Save to account', register];
  const N: Record<Kind, { warn: boolean; text: string; acts: Act[] }> = {
    first: { warn: false, text: 'Your work is saved in this browser only. Clearing browsing data deletes it.', acts: [save, ['learnMore', 'Learn more', learnMore]] },
    safari: { warn: true, text: "Safari deletes your work if you don't open reqSpace for 7 days. Save it to an account, or export a backup.", acts: [save, ['exportAll', 'Export backup', exportEverything]] },
    private: { warn: true, text: 'This is a private window. Everything you make here is deleted when you close it.', acts: [save, ['learnMore', 'Learn more', learnMore]] },
    full: { warn: true, text: `Browser storage is almost full (${pct}% used). New changes may not be saved.`, acts: [['exportAll', 'Export backup', exportEverything], save] },
  };
  const n = { ...N[kind], acts: N[kind].acts.filter(a => canRegister || a !== save) };
  return (
    <div role="status" data-testid={`notice-${kind}`} className={`flex items-start gap-2 px-3 py-1.5 text-xs border-b border-border ${n.warn ? 'bg-warning-subtle' : 'bg-info-subtle'}`}>
      {n.warn ? <TriangleAlert className="w-4 h-4 shrink-0 text-warning" aria-hidden="true" /> : <Info className="w-4 h-4 shrink-0 text-info" aria-hidden="true" />}
      <span className="flex-1 min-w-0">
        {n.text}
        <span className="max-sm:block">
          {n.acts.map(([act, label, run]) => <button key={act} type="button" data-testid={`notice-${kind}-${act}`} onClick={run} className="sm:ml-3 max-sm:mr-3 max-sm:min-h-7 underline font-medium whitespace-nowrap rounded focus-visible:ring-2 focus-visible:ring-focus">{label}</button>)}
        </span>
      </span>
      <button type="button" data-testid="notice-dismiss" aria-label="Dismiss" title="Dismiss" className="p-1 rounded hover:bg-hover"
        onClick={() => { dismissNotice(kind); setDismissed(dismissedNotices()); }}><X className="w-4 h-4" aria-hidden="true" /></button>
    </div>
  );
}

/** The database is newer than this tab's code (another tab updated it): no way to dismiss, only to reload. */
export function OutdatedDialogHost() {
  const outdated = useLocalStorageInfo((s) => s.outdated);
  if (!outdated) return null;
  return (
    <ModalOverlay z="z-[300]" onKeyDown={(e) => { if (e.key === 'Escape') e.stopPropagation(); }}>
      <DialogPanel role="dialog" aria-modal="true" aria-labelledby="outdated-title" data-testid="outdated" className="max-w-sm p-5">
        <h2 id="outdated-title" className="flex items-center gap-2 text-lg font-semibold"><RefreshCw className="w-4 h-4" aria-hidden="true" /> reqSpace was updated</h2>
        <p className="mt-3 text-sm">Another tab opened a newer version of reqSpace. Reload this tab to keep working.</p>
        <p className="mt-2 text-sm text-text-muted">Your saved work is safe. Changes you haven't saved in this tab will be lost.</p>
        <div className="mt-5 flex justify-end">
          <Button autoFocus data-testid="outdated-reload" onClick={() => window.location.reload()}><RefreshCw className="w-3.5 h-3.5" aria-hidden="true" /> Reload this tab</Button>
        </div>
      </DialogPanel>
    </ModalOverlay>
  );
}
