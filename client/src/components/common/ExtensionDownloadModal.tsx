import { useEscape } from '../../hooks/useEscape';
import { useEffect, useRef, useState } from 'react';
import { useExtensionStore } from '../../store/extensionStore';
import { X, Download, Puzzle, Copy, Check, ChevronDown, ChevronRight, ExternalLink, Bot, Lock } from 'lucide-react';
import { ModalOverlay } from './ModalOverlay';
import { Button } from '../ui/Button';
import api from '../../api/axios';
import { useToastStore } from '../../store/toastStore';
import { useAuthStore } from '../../store/authStore';
import { useIsGuest, useRegistrationOpen } from '../../utils/guestMode';
import { NEED_INVITE } from './GuestLock';
import { saveFile } from './AccessTokensTab';

/**
 * Modal that appears when the user tries to send a request but the
 * Reqspace Transport extension is not installed.
 *
 * The main action is the Chrome Web Store; for computers without internet, the store's own .crx
 * (shipped with this server) and the steps to drag it into chrome://extensions.
 */
export const EXTENSION_STORE_URL = 'https://chromewebstore.google.com/detail/reqspace-transport/lbhpofcchokchlobkkelghoehgdpcmhh';
export const EXTENSION_CRX_PATH = '/extension/reqspace-transport.crx';

/** Whether this server can hand out the offline .crx (version.json says so; null while unknown). */
export function useOfflineExtensionFile(enabled = true): boolean | null {
  const [has, setHas] = useState<boolean | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    fetch('/extension/version.json')
      .then((r) => (r.ok ? r.json() : null))
      .then((info) => { if (!cancelled) setHas(!!info?.offlineFile); })
      .catch(() => { if (!cancelled) setHas(false); });
    return () => { cancelled = true; };
  }, [enabled]);
  return has;
}
const SKILL_ZIP = 'reqspace-skill.zip';
const stepNum = 'flex-shrink-0 w-5 h-5 bg-primary-strong text-white text-2xs font-bold rounded-full flex items-center justify-center mt-0.5';

/** The AI agent skill (docs/plans/agent-skill-get-app-spec.md): download for an account, a sign-in hint for a guest. */
function AgentSkillSection({ onClose }: { onClose: () => void }) {
  const isGuest = useIsGuest();
  const canRegister = useRegistrationOpen();
  const isSuperAdmin = useAuthStore((s) => !!s.user?.isSuperAdmin);
  const [state, setState] = useState<'idle' | 'busy' | 'done' | 'failed'>('idle');

  const download = async () => {
    setState('busy');
    try {
      const res = await api.get('/auth/agent-skill.zip', { responseType: 'blob' });
      saveFile(res.data, SKILL_ZIP);
      setState('done');
    } catch {
      useToastStore.getState().addToast('error', 'Could not download the skill');
      setState('failed');
    }
  };
  const openTokens = () => { onClose(); window.dispatchEvent(new CustomEvent('open-settings', { detail: { tab: 'tokens' } })); };
  const code = (t: string) => <code dir="ltr" className="text-text bg-border px-1 rounded text-2xs">{t}</code>;

  return (
    <section id="gx-skill" data-testid="gx-skill" aria-labelledby="gx-skill-title" className="bg-background border border-border rounded-lg p-4 space-y-3 scroll-mt-4">
      <h3 id="gx-skill-title" className="flex items-center gap-2 text-sm font-semibold text-text">
        <Bot size={16} aria-hidden="true" /> AI agent skill
      </h3>
      <p className="text-sm text-text-muted leading-snug">Lets an AI agent such as Claude Code work with your collections, environments and requests.</p>
      {isGuest ? (
        <>
          <p data-testid="gx-skill-guest" className="flex items-start gap-2 text-sm text-text">
            <Lock size={14} aria-hidden="true" className="mt-0.5 shrink-0 text-text-muted" />
            <span>Sign in to use the agent skill. The agent works through your account, so it needs one.</span>
          </p>
          {!canRegister && <p className="text-sm text-text-muted">{NEED_INVITE}</p>}
          <div className="flex gap-2">
            <Button size="sm" variant={canRegister ? 'secondary' : undefined} data-testid="gx-skill-signin" onClick={() => window.location.assign('/login')}>Sign in</Button>
            {canRegister && <Button size="sm" data-testid="gx-skill-register" onClick={() => window.location.assign('/register')}>Create account</Button>}
          </div>
        </>
      ) : (
        <>
          <button
            type="button"
            data-testid="gx-skill-download"
            onClick={download}
            disabled={state === 'busy'}
            aria-busy={state === 'busy'}
            className="flex items-center justify-center gap-2 w-full py-2.5 px-4 border border-border text-text font-medium rounded hover:bg-hover transition-colors text-sm disabled:opacity-60 focus-visible:ring-2 focus-visible:ring-focus"
          >
            <Download size={16} aria-hidden="true" />
            {state === 'busy' ? 'Downloading…' : state === 'failed' ? 'Try again' : 'Download skill (.zip)'}
          </button>
          {state === 'done' && (
            <p role="status" data-testid="gx-skill-done" className="flex items-center gap-1.5 text-sm text-success">
              <Check size={14} aria-hidden="true" />Downloaded {SKILL_ZIP}
            </p>
          )}
          {state === 'failed' && (
            <p role="alert" data-testid="gx-skill-failed" className="text-sm text-danger">The download did not work. Check your connection and try again.</p>
          )}
          <div className="flex items-start gap-3">
            <span className={stepNum}>1</span>
            <p className="text-sm text-text leading-snug">Unzip it into your agent's skills folder, for example {code('.claude/skills/')}. This makes a {code('reqspace')} folder with {code('SKILL.md')} inside.</p>
          </div>
          <div className="flex items-start gap-3">
            <span className={stepNum}>2</span>
            {isSuperAdmin ? (
              <p data-testid="gx-skill-superadmin" className="text-sm text-text leading-snug">Super admin accounts cannot use access tokens. Sign in with a regular account to connect an agent.</p>
            ) : (
              <p className="text-sm text-text leading-snug">
                <button type="button" data-testid="gx-skill-token-link" onClick={openTokens} className="underline text-text hover:text-primary rounded focus-visible:ring-2 focus-visible:ring-focus">Create an access token</button>, download its {code('reqspace.env')} file and move it into that {code('reqspace')} folder.
              </p>
            )}
          </div>
        </>
      )}
    </section>
  );
}

export function ExtensionDownloadModal() {
  const { showDownloadModal, setShowDownloadModal, openedFromGetApp } = useExtensionStore();
  const closeRef = useRef<HTMLButtonElement>(null);
  const [copied, setCopied] = useState(false);
  const [offlineOpen, setOfflineOpen] = useState(false);
  const offlineFile = useOfflineExtensionFile(showDownloadModal);

  useEffect(() => {
    if (!showDownloadModal) return;
    closeRef.current?.focus();
  }, [showDownloadModal]);
  useEscape(() => setShowDownloadModal(false), showDownloadModal);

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
                Install reqSpace Extension
              </h2>
              <p className="text-xs text-text-muted mt-0.5">Lets reqSpace call APIs on sites you allow</p>
              {openedFromGetApp && (
                <p data-testid="gx-jump" className="text-xs text-text-muted mt-1">
                  Also here: <a href="#gx-desktop" onClick={(e) => { e.preventDefault(); document.getElementById('gx-desktop')?.scrollIntoView({ block: 'start' }); }} className="underline hover:text-text">Desktop app</a>
                  {' · '}
                  <a href="#gx-skill" data-testid="gx-jump-skill" onClick={(e) => { e.preventDefault(); document.getElementById('gx-skill')?.scrollIntoView({ block: 'start' }); }} className="underline hover:text-text">AI agent skill</a>
                </p>
              )}
            </div>
          </div>
          <button
            ref={closeRef}
            onClick={() => setShowDownloadModal(false)}
            className="text-text-muted hover:text-text p-1 rounded hover:bg-hover transition-colors focus-visible:ring-2 focus-visible:ring-focus"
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
            The <span className="text-text font-semibold">reqSpace Transport</span> extension
            sends requests from its service worker, only to the sites you allow.
          </p>

          {/* Install instructions */}
          <div className="bg-background border border-border rounded-lg p-4 space-y-3">
            <p className="text-xs font-semibold text-text-muted uppercase tracking-widest">Step 1: Install</p>
            <a
              href={EXTENSION_STORE_URL}
              target="_blank"
              rel="noopener noreferrer"
              data-testid="ext-store-btn"
              className="flex items-center justify-center gap-2 w-full py-3 px-4 bg-primary-strong hover:bg-primary-strong-hover text-white font-semibold rounded transition-colors text-sm focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
            >
              <ExternalLink size={16} aria-hidden="true" />
              Add from Chrome Web Store
            </a>
            <p className="text-xs text-text-muted text-center">Installs in one click and updates itself.</p>
            <div>
              <button
                type="button"
                data-testid="ext-offline-toggle"
                aria-expanded={offlineOpen}
                aria-controls="ext-offline"
                onClick={() => setOfflineOpen((o) => !o)}
                className="flex items-center gap-1 text-sm text-text hover:underline rounded focus-visible:ring-2 focus-visible:ring-focus"
              >
                {offlineOpen ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
                No internet access on this computer?
              </button>
              {offlineOpen && (
                <div id="ext-offline" data-testid="ext-offline-section" className="mt-3 space-y-3">
                  {offlineFile === false ? (
                    <p role="status" data-testid="ext-offline-missing" className="text-sm text-text-muted">The offline file is not available on this server.</p>
                  ) : (
                    <>
                      <a
                        href={EXTENSION_CRX_PATH}
                        download="reqspace-transport.crx"
                        data-testid="ext-download-crx"
                        className="flex items-center justify-center gap-2 w-full py-2.5 px-4 border border-border text-text font-medium rounded hover:bg-hover transition-colors text-sm focus-visible:ring-2 focus-visible:ring-focus"
                      >
                        <Download size={16} aria-hidden="true" />
                        Download extension file (.crx)
                      </a>
                      {[
                        { n: '1', text: 'Download the file.' },
                        { n: '2', text: <>Open a new tab and paste{' '}
                          <button
                            type="button"
                            data-testid="ext-copy-url"
                            onClick={() => { navigator.clipboard?.writeText('chrome://extensions'); setCopied(true); }}
                            title="Copy link (browsers block opening chrome:// links from web pages)"
                            className="inline-flex items-center gap-1 text-text bg-border px-1.5 py-0.5 rounded text-2xs font-mono hover:bg-hover/70 focus-visible:ring-2 focus-visible:ring-focus"
                          >
                            chrome://extensions {copied ? <Check size={11} aria-hidden="true" /> : <Copy size={11} aria-hidden="true" />}
                          </button>
                          {copied && <span className="text-xs text-text-muted"> copied</span>}</> },
                        { n: '3', text: <>Turn on <span className="font-semibold">Developer mode</span> (top right).</> },
                        { n: '4', text: <>Drag the downloaded file onto that page and confirm <span className="font-semibold">Add extension</span>.</> },
                      ].map(({ n, text }) => (
                        <div key={n} className="flex items-start gap-3">
                          <span className="flex-shrink-0 w-5 h-5 bg-primary-strong text-white text-2xs font-bold rounded-full flex items-center justify-center mt-0.5">
                            {n}
                          </span>
                          <p className="text-sm text-text leading-snug">{text}</p>
                        </div>
                      ))}
                    </>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Step 2: the extension only runs on sites the user allows. */}
          <div className="bg-background border border-border rounded-lg p-4 space-y-3">
            <p className="text-xs font-semibold text-text-muted uppercase tracking-widest">Step 2: Allow this site</p>
            <p className="text-sm text-text-muted">After installing, or if it is already installed:</p>
            {[
              { n: '1', text: 'Click the puzzle icon in the browser toolbar, then reqSpace Transport.' },
              { n: '2', text: <>Press <span className="font-semibold">Add</span>. This site's address is prefilled:<code className="block mt-1 text-text bg-border px-1.5 py-0.5 rounded text-2xs break-all">{window.location.origin}</code></> },
            ].map(({ n, text }) => (
              <div key={n} className="flex items-start gap-3">
                <span className="flex-shrink-0 w-5 h-5 bg-primary-strong text-white text-2xs font-bold rounded-full flex items-center justify-center mt-0.5">{n}</span>
                <p className="text-sm text-text leading-snug">{text}</p>
              </div>
            ))}
          </div>

          <p className="text-xs text-text-muted text-center">
            After installing and allowing this site, refresh this page. The extension is detected automatically.
          </p>

          {/* The desktop (Electron) app needs no extension: it sends requests without CORS limits. */}
          <a
            id="gx-desktop"
            href="https://github.com/Itayp1/reqspace/releases/latest/download/reqSpace-Setup.exe"
            className="flex items-center justify-center gap-2 w-full py-2.5 px-4 border border-border text-text font-medium rounded hover:bg-hover transition-colors text-sm focus-visible:ring-2 focus-visible:ring-focus"
          >
            <Download size={16} aria-hidden="true" />
            Or download the Desktop app (Windows)
          </a>
          <a
            href="https://github.com/Itayp1/reqspace/releases/latest/download/reqSpace-Portable.exe"
            className="flex items-center justify-center gap-2 w-full py-2.5 px-4 border border-border text-text font-medium rounded hover:bg-hover transition-colors text-sm focus-visible:ring-2 focus-visible:ring-focus"
          >
            <Download size={16} aria-hidden="true" />
            Desktop app, standalone (Windows, no install)
          </a>

          <AgentSkillSection onClose={() => setShowDownloadModal(false)} />
        </div>

        {/* Footer */}
        <div className="shrink-0 px-6 py-4 border-t border-border">
          <button
            onClick={() => setShowDownloadModal(false)}
            className="w-full py-2.5 pointer-coarse:py-3 text-sm text-text border border-border rounded hover:bg-hover transition-colors focus-visible:ring-2 focus-visible:ring-focus"
          >
            Dismiss
          </button>
        </div>
      </div>
    </ModalOverlay>
  );
}
