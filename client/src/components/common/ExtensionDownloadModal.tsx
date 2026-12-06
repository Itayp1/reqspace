import { useEffect, useRef, useState } from 'react';
import { useExtensionStore } from '../../store/extensionStore';
import { X, Download, Puzzle, Copy, Check } from 'lucide-react';
import { ModalOverlay } from './ModalOverlay';

/**
 * Modal that appears when the user tries to send a request but the
 * Reqspace Transport extension is not installed.
 *
 * The modal provides a download of the packaged extension (zip, to be extracted)
 * and step-by-step install instructions.
 */
export function ExtensionDownloadModal() {
  const { showDownloadModal, setShowDownloadModal } = useExtensionStore();
  const closeRef = useRef<HTMLButtonElement>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!showDownloadModal) return;
    closeRef.current?.focus();
    const handler = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); setShowDownloadModal(false); } };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [showDownloadModal, setShowDownloadModal]);

  if (!showDownloadModal) return null;

  return (
    <ModalOverlay
      onClick={() => setShowDownloadModal(false)}
      role="presentation"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="ext-modal-title"
        className="bg-surface border border-border rounded-lg shadow-xl w-full max-w-md max-h-[calc(100dvh-2rem)] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="shrink-0 px-6 py-5 border-b border-border flex items-start justify-between">
          <div className="flex items-center gap-3">
            <div className="bg-primary/15 p-2.5 rounded-lg">
              <Puzzle size={22} className="text-primary-strong dark:text-primary" aria-hidden="true" />
            </div>
            <div>
              <h2 id="ext-modal-title" className="text-base font-semibold text-text">
                Install Reqspace Extension
              </h2>
              <p className="text-xs text-text-muted mt-0.5">Required to bypass CORS restrictions</p>
            </div>
          </div>
          <button
            ref={closeRef}
            onClick={() => setShowDownloadModal(false)}
            className="text-text-muted hover:text-text p-1 rounded hover:bg-hover transition-colors focus-visible:ring-2 focus-visible:ring-primary"
            aria-label="Close"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        {/* Body */}
        <div className="px-6 py-5 space-y-4 overflow-y-auto min-h-0 flex-1">
          {/* Explanation */}
          <p className="text-sm text-text-muted leading-relaxed">
            Your browser's CORS policy blocks direct requests to external APIs.
            The <span className="text-text font-semibold">Reqspace Transport</span> extension
            routes requests through its service worker, bypassing this restriction securely.
          </p>

          {/* Install instructions */}
          <div className="bg-background border border-border rounded-lg p-4 space-y-3">
            <p className="text-xs font-semibold text-text-muted uppercase tracking-widest">Step 1: Install</p>
            <a
              href="/extension/reqspace-transport.zip"
              download="reqspace-transport.zip"
              className="flex items-center justify-center gap-2 w-full py-3 px-4 bg-primary-strong hover:bg-primary-strong-hover text-white font-semibold rounded transition-colors text-sm focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
            >
              <Download size={16} aria-hidden="true" />
              Download Extension (.zip)
            </a>
            <a
              href="/extension/reqspace-transport-crx.zip"
              download="reqspace-transport-crx.zip"
              className="flex items-center justify-center gap-2 w-full py-2.5 px-4 border border-border text-text font-medium rounded hover:bg-hover transition-colors text-sm focus-visible:ring-2 focus-visible:ring-primary"
            >
              <Download size={16} aria-hidden="true" />
              Download Extension (.crx in a .zip)
            </a>
            <p className="text-xs text-text-muted">
              Chrome blocks installing a .crx from outside the Web Store; the .crx zip is for other tools or managed installs.
            </p>
            {[
              { n: '1', text: <>Download the first .zip and <span className="font-semibold">extract it</span> to a folder</> },
              { n: '2', text: <>Open a new tab and paste{' '}
                <button
                  type="button"
                  onClick={() => { navigator.clipboard?.writeText('chrome://extensions'); setCopied(true); }}
                  title="Copy link (browsers block opening chrome:// links from web pages)"
                  className="inline-flex items-center gap-1 text-text bg-border px-1.5 py-0.5 rounded text-[11px] font-mono hover:bg-hover/70 focus-visible:ring-2 focus-visible:ring-primary"
                >
                  chrome://extensions {copied ? <Check size={11} aria-hidden="true" /> : <Copy size={11} aria-hidden="true" />}
                </button>
                {copied && <span className="text-xs text-text-muted"> copied</span>}</> },
              { n: '3', text: 'Enable Developer Mode (toggle top-right)' },
              { n: '4', text: 'Click "Load unpacked" and select the extracted folder' },
            ].map(({ n, text }) => (
              <div key={n} className="flex items-start gap-3">
                <span className="flex-shrink-0 w-5 h-5 bg-primary-strong text-white text-[11px] font-bold rounded-full flex items-center justify-center mt-0.5">
                  {n}
                </span>
                <p className="text-sm text-text leading-snug">{text}</p>
              </div>
            ))}
          </div>

          {/* Step 2: the extension only runs on sites the user allows. */}
          <div className="bg-background border border-border rounded-lg p-4 space-y-3">
            <p className="text-xs font-semibold text-text-muted uppercase tracking-widest">Step 2: Allow this site</p>
            <p className="text-sm text-text-muted">After installing, or if it is already installed:</p>
            {[
              { n: '1', text: 'Click the puzzle icon in the browser toolbar, then Reqspace Transport.' },
              { n: '2', text: <>Press <span className="font-semibold">Add</span>. This site's address is prefilled:<code className="block mt-1 text-text bg-border px-1.5 py-0.5 rounded text-[11px] break-all">{window.location.origin}</code></> },
            ].map(({ n, text }) => (
              <div key={n} className="flex items-start gap-3">
                <span className="flex-shrink-0 w-5 h-5 bg-primary-strong text-white text-[11px] font-bold rounded-full flex items-center justify-center mt-0.5">{n}</span>
                <p className="text-sm text-text leading-snug">{text}</p>
              </div>
            ))}
          </div>

          <p className="text-xs text-text-muted text-center">
            After installing and allowing this site, refresh this page. The extension is detected automatically.
          </p>

          {/* The desktop (Electron) app needs no extension: it sends requests without CORS limits. */}
          <a
            href="https://github.com/Itayp1/reqspace/releases/latest/download/reqSpace-Setup.exe"
            className="flex items-center justify-center gap-2 w-full py-2.5 px-4 border border-border text-text font-medium rounded hover:bg-hover transition-colors text-sm focus-visible:ring-2 focus-visible:ring-primary"
          >
            <Download size={16} aria-hidden="true" />
            Or download the Desktop app (Windows)
          </a>
          <a
            href="https://github.com/Itayp1/reqspace/releases/latest/download/reqSpace-Portable.exe"
            className="flex items-center justify-center gap-2 w-full py-2.5 px-4 border border-border text-text font-medium rounded hover:bg-hover transition-colors text-sm focus-visible:ring-2 focus-visible:ring-primary"
          >
            <Download size={16} aria-hidden="true" />
            Desktop app, standalone (Windows, no install)
          </a>
        </div>

        {/* Footer */}
        <div className="shrink-0 px-6 py-4 border-t border-border">
          <button
            onClick={() => setShowDownloadModal(false)}
            className="w-full py-2.5 pointer-coarse:py-3 text-sm text-text border border-border rounded hover:bg-hover transition-colors focus-visible:ring-2 focus-visible:ring-primary"
          >
            Dismiss
          </button>
        </div>
      </div>
    </ModalOverlay>
  );
}
