import { useScriptHostStore } from '../../store/scriptHostStore';
import { useAuthStore } from '../../store/authStore';

/** Opens Workspace settings on the Script hosts tab (the sidebar holds the dialog). */
export const openScriptHosts = () => window.dispatchEvent(new CustomEvent('open-script-hosts'));

const LINK = 'underline font-medium text-primary-strong dark:text-primary';

/** Above the response: the script calls of the last Send that were blocked (UX-G11). */
export function ScriptBlockedNote({ tabId }: { tabId?: string }) {
  const blocked = useScriptHostStore((s) => (tabId ? s.blocked[tabId] : undefined));
  const user = useAuthStore((s) => s.user);
  const role = useAuthStore((s) => s.activeWorkspace?.myRole);
  if (!blocked?.length) return null;
  const canApprove = !!user?.isGuest || !!user?.isSuperAdmin || (!!role && ['editor', 'owner'].includes(role));
  return (
    <div data-testid="script-error" role="alert" className="shrink-0 px-3 py-2 border-b border-border bg-danger-subtle text-xs space-y-1">
      {blocked.map((b) => (
        <div key={`${b.phase} ${b.host}`}>
          <b className="text-danger">{b.phase === 'test' ? 'Tests' : 'Pre-request Script'} error</b>
          <span data-testid="script-error-message" className="block font-mono break-all">Blocked: {b.host} is not in this workspace's Script allowed hosts</span>
          {b.timedOut && <span className="block">No one answered within 60 seconds, so it was blocked.</span>}
        </div>
      ))}
      <p className="text-text-muted">
        {!canApprove ? 'Ask an editor or owner of this workspace to allow it.'
          : user?.isGuest ? 'To let scripts call it, Send again and allow it.'
          : <>To let scripts call it, Send again and allow it, or open <button type="button" className={LINK} onClick={openScriptHosts}>Script allowed hosts</button>.</>}
      </p>
    </div>
  );
}

/** Under a script editor, so the rule is findable before anything is blocked. */
export function ScriptHostsHint() {
  const guest = useAuthStore((s) => !!s.user?.isGuest);
  if (guest) return null;
  return (
    <p className="shrink-0 text-xs text-text-muted">
      Scripts can only call hosts on this workspace's list. <button type="button" data-testid="script-hosts-link" className={LINK} onClick={openScriptHosts}>See allowed hosts</button>
    </p>
  );
}

/** One note above the Runner's results: the Runner cannot ask, so it names what it blocked. */
export function RunnerBlockedNote({ results, isRunning, onOpenList }: { results: Array<{ blockedHosts?: string[] }>; isRunning: boolean; onOpenList: () => void }) {
  const user = useAuthStore((s) => s.user);
  const role = useAuthStore((s) => s.activeWorkspace?.myRole);
  const hosts = [...new Set(results.flatMap((r) => r?.blockedHosts ?? []))];
  if (isRunning || !hosts.length || user?.isGuest) return null;
  const owner = role === 'owner' || !!user?.isSuperAdmin;
  return (
    <p data-testid="runner-blocked-note" className="shrink-0 px-3 py-2 border-b border-border bg-warning-subtle text-xs break-words">
      The Runner can't stop to ask, so scripts could not call {hosts.join(', ')}.{' '}
      {owner ? 'If you trust them, add them to Script allowed hosts and run again.' : 'Ask an owner to add them to Script allowed hosts, then run again.'}{' '}
      <button type="button" data-testid="runner-open-script-hosts" className={LINK} onClick={onOpenList}>Open Script allowed hosts</button>
    </p>
  );
}
