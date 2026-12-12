import { useState, useEffect } from 'react';
import { Puzzle, ExternalLink, X } from 'lucide-react';
import { EXTENSION_STORE_URL, EXTENSION_CRX_PATH } from './ExtensionDownloadModal';
import { isExtensionInstalled, isExtensionBlocked, onExtensionStatus, requestExtensionOrigin, getExtensionVersion } from '../../transport/extension';
import { useExtensionStore } from '../../store/extensionStore';
import { Button } from '../ui/Button';

const DISMISSED_KEY = 'reqspace.extensionPromptDismissed';
const UPDATE_DISMISSED_KEY = 'reqspace.extensionUpdateDismissed';

interface ExtensionRelease { version: string; changes: string[] }

const parseVersion = (v: string) => (/^\d+(\.\d+)*$/.test(v) ? v.split('.').map(Number) : null);
/** True only when both are plain x.y.z versions and `a` is higher (test doubles report "test"). */
export function isNewerVersion(a: string, b: string): boolean {
  const pa = parseVersion(a), pb = parseVersion(b);
  if (!pa || !pb) return false;
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d > 0;
  }
  return false;
}

// Mobile browsers can't run extensions, so the prompt would be a dead end.
const isMobileBrowser = () => /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);

export function ExtensionInstallPrompt() {
  const [show, setShow] = useState(false);
  const { setShowDownloadModal, corsFailed } = useExtensionStore();
  const [, rerender] = useState(0);
  useEffect(() => onExtensionStatus(() => rerender((n) => n + 1)), []);

  // Installed extension older than the one this server ships: say so and list what is new.
  const installedVersion = getExtensionVersion();
  const [update, setUpdate] = useState<{ latest: string; releases: ExtensionRelease[]; offlineFile: boolean } | null>(null);
  useEffect(() => {
    if (!installedVersion || (window as any).electron) return;
    let cancelled = false;
    fetch('/extension/version.json')
      .then((r) => (r.ok ? r.json() : null))
      .then((info) => {
        if (cancelled || !info || !isNewerVersion(info.version, installedVersion)) return;
        if (localStorage.getItem(UPDATE_DISMISSED_KEY) === info.version) return;
        const releases = (Array.isArray(info.changelog) ? info.changelog : []).filter((e: ExtensionRelease) => isNewerVersion(e.version, installedVersion));
        setUpdate({ latest: info.version, releases, offlineFile: !!info.offlineFile });
      })
      .catch(() => { /* no package on this server: nothing to compare with */ });
    return () => { cancelled = true; };
  }, [installedVersion]);

  useEffect(() => {
    if ((window as any).electron || isMobileBrowser()) return;
    if (localStorage.getItem(DISMISSED_KEY)) return;

    // The extension's content script answers our ping asynchronously.
    const timer = setTimeout(() => {
      if (!isExtensionInstalled() && !isExtensionBlocked()) setShow(true);
    }, 1500);
    return () => clearTimeout(timer);
  }, []);

  // Installed, but this site is not in its allowlist: offer to add it (never dismissed permanently).
  if (isExtensionBlocked()) {
    return (
      <div data-testid="extension-origin-prompt" className="shrink-0 flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2 text-sm bg-warning-subtle border-b border-warning/40 text-text">
        <Puzzle size={16} className="text-warning shrink-0" aria-hidden="true" />
        <span className="flex-1 min-w-[200px]">
          <span className="font-semibold">Extension not enabled for this site.</span>{' '}
          Add <code className="bg-border px-1 rounded">{window.location.origin}</code> to the extension's allowed origins.
        </span>
        <button
          onClick={requestExtensionOrigin}
          className="px-3 py-1 rounded-md bg-primary-strong hover:bg-primary-strong-hover text-white font-medium focus-visible:ring-2 focus-visible:ring-primary"
        >
          Add to extension
        </button>
      </div>
    );
  }

  if (update) {
    return (
      <div data-testid="extension-update-prompt" className="shrink-0 flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2 text-sm bg-warning-subtle border-b border-warning/40 text-text">
        <Puzzle size={16} className="text-warning shrink-0" aria-hidden="true" />
        <span className="flex-1 min-w-[200px]">
          <span className="font-semibold">Extension update available.</span>{' '}
          Installed <code className="bg-border px-1 rounded">{installedVersion}</code>, latest <code className="bg-border px-1 rounded">{update.latest}</code>.
          {update.offlineFile
            ? <>Chrome updates store extensions by itself; to update now, open the store page or <a href={EXTENSION_CRX_PATH} download="reqspace-transport.crx" data-testid="ext-update-offline" className="underline hover:text-primary-strong">download the new offline file</a>.</>
            : 'Chrome updates store extensions by itself; to update now, open the store page.'}
        </span>
        <a
          href={EXTENSION_STORE_URL}
          target="_blank"
          rel="noopener noreferrer"
          data-testid="ext-update-store"
          className="inline-flex items-center gap-1 px-3 py-1 rounded-md bg-primary-strong hover:bg-primary-strong-hover text-white font-medium focus-visible:ring-2 focus-visible:ring-primary"
        >
          <ExternalLink size={14} aria-hidden="true" />
          Update from Chrome Web Store
        </a>
        <button
          onClick={() => { localStorage.setItem(UPDATE_DISMISSED_KEY, update.latest); setUpdate(null); }}
          aria-label="Dismiss"
          className="p-1 pointer-coarse:p-2 rounded hover:bg-hover text-text-muted hover:text-text focus-visible:ring-2 focus-visible:ring-primary"
        >
          <X size={16} aria-hidden="true" />
        </button>
        {update.releases.length > 0 && (
          <div data-testid="extension-update-changes" className="basis-full pl-6">
            <div className="font-semibold">What's new</div>
            {update.releases.map((r) => (
              <div key={r.version}>
                <span className="text-text-muted">{r.version}</span>
                <ul className="list-disc pl-5">{r.changes.map((c) => <li key={c}>{c}</li>)}</ul>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  // Quiet until a request really fails because of CORS; the TopBar Get app button is always there.
  if (!show || !corsFailed || isExtensionInstalled()) return null;

  const dismiss = () => {
    localStorage.setItem(DISMISSED_KEY, '1');
    setShow(false);
  };

  return (
    <div
      data-testid="extension-install-prompt"
      className="shrink-0 flex flex-wrap sm:flex-nowrap items-center gap-x-3 gap-y-1 px-3 sm:px-4 py-1.5 text-xs sm:text-sm bg-info-subtle border-b border-info/30 text-text"
    >
      <Puzzle size={16} className="hidden sm:block text-info shrink-0" aria-hidden="true" />
      {/* Small screens: one short line plus the buttons, not a 200px block (UX-031).
          From sm up it stays one row: the explanation is cut with an ellipsis and shown whole on hover. */}
      <span className="flex-1 min-w-0 sm:truncate" title="Requests to servers that block CORS will fail until the reqSpace Transport extension is installed. Already installed? Click its icon on this tab and press Add to allow this site.">
        <span className="font-semibold">Extension not active.</span>{' '}
        <span className="lg:hidden">A request was blocked by CORS.</span>
        <span className="hidden lg:inline">Requests to servers that block CORS will fail until the reqSpace Transport extension is installed. Already installed? Click its icon on this tab and press Add to allow this site.</span>
      </span>
      <Button size="sm" onClick={() => setShowDownloadModal(true)} className="shrink-0">
        How to install
      </Button>
      <a
        href={EXTENSION_STORE_URL}
        target="_blank"
        rel="noopener noreferrer"
        data-testid="ext-get-extension"
        className="hidden lg:inline-flex shrink-0 items-center gap-1 px-3 h-7 rounded-md text-xs text-text hover:bg-hover font-medium focus-visible:ring-2 focus-visible:ring-primary"
      >
        <ExternalLink size={14} aria-hidden="true" />
        Get extension
      </a>
      <button onClick={dismiss} aria-label="Dismiss" className="shrink-0 p-1 pointer-coarse:p-2 rounded hover:bg-hover text-text-muted hover:text-text focus-visible:ring-2 focus-visible:ring-primary">
        <X size={16} aria-hidden="true" />
      </button>
    </div>
  );
}
