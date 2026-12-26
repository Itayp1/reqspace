import { useEffect, useRef, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { Button } from '../ui/Button';
import { Badge } from '../ui/Badge';
import { useScriptHostStore } from '../../store/scriptHostStore';
import { useToastStore } from '../../store/toastStore';
import { apiErrorMessage, toastError } from '../../utils/apiError';
import { isPrivateHost, normalizeScriptHost } from '../../utils/scriptHosts';

const SRC = {
  approved: ['Approved from a script', 'info', 'Someone chose “Always allow” when a script asked.'],
  manual: ['Added by hand', 'neutral', 'Typed into this list.'],
  migrated: ['Migrated', 'warning', "Added automatically from the URLs already in this workspace's requests when this list was introduced."],
} as const;

/** Workspace settings > Script hosts: the hosts scripts may call without asking. Viewers read, editors remove, owners/admins also add. */
export function ScriptHostsTab({ workspaceId, canManage, canAdd }: { workspaceId: string; canManage: boolean; canAdd: boolean }) {
  const { hosts, load, add, remove } = useScriptHostStore();
  const [val, setVal] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { void load(workspaceId).catch((e) => toastError('Could not load the script hosts', e)); }, [workspaceId, load]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const n = normalizeScriptHost(val);
    if ('error' in n) { setErr(n.error); return; }
    setBusy(true);
    try {
      const row = await add(n.host);
      setVal(''); setErr('');
      useToastStore.getState().addToast(isPrivateHost(row.host) ? 'warning' : 'success',
        isPrivateHost(row.host) ? `${row.host} added. This is a private address: scripts can now call it without asking.` : `${row.host} added. Scripts can now call it without asking.`);
    } catch (ex: any) {
      setErr(ex?.response?.status === 409 ? `${n.host} is already on the list.` : apiErrorMessage(ex, 'Could not add the host'));
    } finally { setBusy(false); input.current?.focus(); }
  };

  const del = async (id: string, host: string) => {
    try {
      await remove(id);
      useToastStore.getState().addToast('info', `${host} removed. Scripts will ask again before calling it.`, canAdd ? { label: 'Undo', testId: 'script-host-undo', run: () => { void add(host).catch(() => {}); } } : undefined);
    } catch (ex: any) { setErr(apiErrorMessage(ex, 'Could not remove the host')); }
  };

  return (
    <section data-testid="script-hosts-section" aria-labelledby="sh-title" className="space-y-3">
      <div>
        <h3 id="sh-title" className="font-semibold text-base">Script hosts</h3>
        <p className="text-sm text-text-muted">Scripts can only call hosts on this list. For any other host they ask first.</p>
      </div>
      {canAdd ? (
        <form onSubmit={submit} className="flex flex-col sm:flex-row gap-2 items-start">
          <div className="flex-1 w-full">
            <label className="sr-only" htmlFor="sh-add">Host to allow</label>
            <input ref={input} id="sh-add" data-testid="script-host-add-input" value={val} onChange={(e) => { setVal(e.target.value); setErr(''); }} aria-invalid={!!err} aria-describedby="sh-help"
              placeholder="api.example.com, *.example.com or host:8443" className="w-full h-9 px-2 text-sm font-mono border border-border rounded bg-background" />
            <span id="sh-help" data-testid="script-host-add-error" role={err ? 'alert' : undefined} className={`text-xs ${err ? 'text-danger' : 'text-text-muted'}`}>{err || 'A host name or IP, with a port if it is not the usual one. You can paste a full URL.'}</span>
          </div>
          <Button type="submit" disabled={!val.trim() || busy} data-testid="script-host-add" className="h-9"><Plus className="w-4 h-4" aria-hidden="true" /> Add host</Button>
        </form>
      ) : (
        <p data-testid="script-hosts-readonly" className="text-xs text-text-muted bg-info-subtle border border-info/30 rounded-md p-2">{canManage ? 'Only owners can add hosts to this list. You can remove them.' : 'Only owners can add hosts to this list.'}</p>
      )}
      {hosts.some((h) => isPrivateHost(h.host)) && <p data-testid="script-hosts-private-note" className="text-xs text-text-muted">Private: an address on your own computer or network. A script allowed to call it can reach services there.</p>}
      <ul data-testid="script-hosts-table" aria-label="Script hosts" className="divide-y divide-border border border-border rounded">
        {hosts.length === 0 && <li data-testid="script-hosts-empty" className="p-3 text-sm text-text-muted">No hosts yet. Scripts will ask before calling any host.</li>}
        {hosts.map((h) => {
          const [label, tone, tip] = SRC[h.source] ?? SRC.manual;
          return (
            <li key={h.id} data-testid="script-host-row" data-host={h.host} className="flex items-center gap-2 p-2">
              <div className="min-w-0 flex-1">
                <div className="font-mono text-sm truncate" title={h.host}>{h.host} {isPrivateHost(h.host) && <Badge tone="danger">Private</Badge>}</div>
                <div className="text-xs text-text-muted">{h.addedBy?.name ?? 'Unknown'} · {new Date(h.addedAt).toLocaleDateString()}</div>
              </div>
              <Badge tone={tone as any} title={tip} data-testid="script-host-source-badge">{label}</Badge>
              {canManage && <button data-testid="script-host-remove" aria-label={`Remove ${h.host}`} title={`Remove ${h.host}`} onClick={() => del(h.id, h.host)} className="p-1.5 text-text-muted hover:text-danger rounded focus-visible:ring-2 focus-visible:ring-focus"><Trash2 className="w-4 h-4" aria-hidden="true" /></button>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
