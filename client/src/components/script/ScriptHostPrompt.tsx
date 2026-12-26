import { useEffect, useState } from 'react';
import { ShieldAlert } from 'lucide-react';
import { ModalOverlay } from '../common/ModalOverlay';
import { DialogPanel } from '../ui/Dialog';
import { Button } from '../ui/Button';
import { useEscape } from '../../hooks/useEscape';
import { useAuthStore } from '../../store/authStore';
import { SCRIPT_HOST_ASK_MS, useScriptHostStore } from '../../store/scriptHostStore';

/** Registers on the Escape stack only while the dialog is open, so an idle prompt never swallows Escape for other modals. */
function EscapeBlock({ onEscape }: { onEscape: () => void }) { useEscape(onEscape); return null; }

const PHASE_LABEL = { 'pre-request': 'Pre-request Script', test: 'Tests' };

/** The question a script's request to a host outside the workspace list raises (spec: docs/plans/script-allowed-hosts-spec.md). */
export function ScriptHostPrompt() {
  const q = useScriptHostStore((s) => s.questions[0]);
  const count = useScriptHostStore((s) => s.questions.filter((x) => x.host === s.questions[0]?.host).length);
  const answer = useScriptHostStore((s) => s.answer);
  const user = useAuthStore((s) => s.user);
  const role = useAuthStore((s) => s.activeWorkspace?.myRole);
  const [left, setLeft] = useState(SCRIPT_HOST_ASK_MS / 1000);
  const [allReads, setAllReads] = useState(false);
  useEffect(() => {
    if (!q) return;
    setLeft(SCRIPT_HOST_ASK_MS / 1000);
    setAllReads(false);
    const t = setInterval(() => setLeft((n) => Math.max(0, n - 1)), 1000);
    return () => clearInterval(t);
  }, [q]);
  if (!q) return null;
  const guest = !!user?.isGuest;
  const canApprove = guest || (!!role && ['editor', 'owner'].includes(role)) || !!user?.isSuperAdmin;
  // The list itself is the owner's: an editor gets Allow once only.
  const canAlways = !guest && (role === 'owner' || !!user?.isSuperAdmin);
  return (
    <ModalOverlay z="z-[300]">
      <EscapeBlock onEscape={() => answer(q.host, false, false)} />
      <DialogPanel role="alertdialog" aria-modal="true" aria-labelledby="shp-title" aria-describedby="shp-desc" data-testid="script-host-prompt" data-private={q.private} data-viewer={!canApprove} className="max-w-[480px]">
        <div className="p-4 space-y-3">
          <h2 id="shp-title" className="text-lg font-bold flex items-center gap-2"><ShieldAlert className="w-5 h-5 text-warning" aria-hidden="true" />{q.private ? 'A script wants to call a private address' : 'A script wants to call a new host'}</h2>
          <p id="shp-desc" className="text-sm text-text-muted">{canApprove
            ? 'The script is paused. Choose whether it may send a request to this host.'
            : `This workspace does not allow scripts to call ${q.host}. Ask an editor or owner.`}</p>
          <div className="font-mono text-sm break-all bg-surface border border-border rounded p-2" data-testid="script-host-name">{q.host}<div className="text-xs text-text-muted">{q.url}</div></div>
          {q.private && <p role="note" data-testid="script-host-private-warning" className="text-xs bg-danger-subtle border border-danger/30 text-danger rounded p-2"><b>This is a private address</b> (your own computer or local network). A script that calls it can read internal services and send what it finds somewhere else. Allow it only if you trust everyone who can edit this script.</p>}
          {q.source && (
            <dl className="text-xs space-y-1">
              <div data-testid="script-host-source" className="flex gap-2">
                <dt className="shrink-0 text-text-muted">Asked by</dt>
                <dd className="min-w-0 break-words">{PHASE_LABEL[q.source.phase]}{q.source.requestName && <> of <b dir="auto">{q.source.requestName}</b></>}{q.source.collectionName && <> (<span dir="auto">{q.source.collectionName}</span>)</>}</dd>
              </div>
              {q.source.reads.length > 0 && (
                <div data-testid="script-host-vars" className="flex gap-2">
                  <dt className="shrink-0 text-text-muted">It read at least</dt>
                  <dd className="min-w-0">
                    <span className="block max-h-24 overflow-y-auto">
                      {(allReads ? q.source.reads : q.source.reads.slice(0, 3)).map(({ name, secret }, i) => (
                        <span key={i} className="inline-block mr-2">
                          <code dir="auto" className="px-1 rounded bg-border break-all">{name}</code>
                          {secret && <span className="ml-1 text-2xs font-semibold text-danger">secret</span>}
                        </span>
                      ))}
                      {!allReads && q.source.reads.length > 3 && (
                        <button type="button" data-testid="script-host-vars-more" onClick={() => setAllReads(true)} className="underline rounded focus-visible:ring-2 focus-visible:ring-focus">and {q.source.reads.length - 3 + (q.source.more ?? 0)} more</button>
                      )}
                      {allReads && !!q.source.more && <span>and {q.source.more} more not listed</span>}
                    </span>
                    <span className="block text-text-muted">The script could send these values to the host.</span>
                  </dd>
                </div>
              )}
            </dl>
          )}
          {count > 1 && <p data-testid="script-host-count" className="text-xs text-text-muted">{count} requests to this host are waiting. Your answer applies to all of them.</p>}
          {guest && <p data-testid="script-host-guest-note" className="text-xs text-text-muted">Guest mode has no workspace list, so nothing is saved. The script will ask again next time.</p>}
          {!canApprove && <p data-testid="script-host-viewer-note" className="text-xs text-text-muted">Only editors and owners can allow a host. Ask an owner to add it to the list.</p>}
          <p data-testid="script-host-countdown" className="text-xs text-text-muted">Blocks automatically in <b data-testid="script-host-seconds">{left}</b> s</p>
        </div>
        <div className="flex flex-wrap justify-end gap-2 p-4 border-t border-border max-md:flex-col-reverse max-md:flex-nowrap max-md:[&>button]:w-full max-md:[&>button]:h-11">
          {canAlways && <Button variant="secondary" data-testid="script-host-allow-always" title={`Adds ${q.host} to this workspace's Script allowed hosts`} onClick={() => answer(q.host, true, true)}>Always allow in this workspace</Button>}
          {canApprove && <Button variant="secondary" data-testid="script-host-allow-once" onClick={() => answer(q.host, true, false)}>Allow once</Button>}
          <Button autoFocus data-testid="script-host-block" onClick={() => answer(q.host, false, false)}>Block</Button>
        </div>
      </DialogPanel>
    </ModalOverlay>
  );
}
