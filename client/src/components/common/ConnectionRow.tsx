import { useEffect, useState } from 'react';
import ConfirmModal from './ConfirmModal';

const NAMES = { hosted: 'reqSpace online', offline: 'Offline', self: 'Self-hosted server' } as const;
type Info = { connection: keyof typeof NAMES; where: string };

/** Settings > About, desktop app only: what reqSpace is connected to, and the way to change it. */
export function ConnectionRow() {
  const [info, setInfo] = useState<Info | null>(null);
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    Promise.resolve((window as any).electron?.desktopInfo?.()).then((d) => setInfo(d?.connection ? d : null)).catch(() => {});
  }, []);
  if (!info) return null;
  const stays = info.connection === 'offline' ? 'Your offline work stays in its file on this computer.'
    : info.connection === 'hosted' ? `Your work stays in your account on ${info.where}.` : `Your work stays on ${info.where}.`;
  return (
    <div data-testid="connection-row" className="mt-2 bg-surface p-4 rounded border border-border flex items-center gap-3 text-sm">
      <span className="font-medium">Connection</span>
      <span className="flex-1 min-w-0 text-right">
        {NAMES[info.connection]}
        <span className="block truncate text-xs text-text-muted" title={info.where}>{info.where}</span>
      </span>
      <button type="button" data-testid="connection-change" onClick={() => setAsking(true)} className="px-3 py-1.5 rounded border border-border bg-background hover:bg-hover pointer-coarse:min-h-11">Change…</button>
      {asking && (
        <ConfirmModal
          testId="connection-dialog"
          title="Change how reqSpace connects?"
          message={<>reqSpace restarts and shows the start screen, where you choose again. Unsaved changes are lost.<span className="block mt-2">{stays} Nothing is copied to the new connection.</span></>}
          confirmLabel="Restart"
          confirmTestId="connection-restart"
          tone="primary"
          enterConfirms={false}
          onConfirm={() => (window as any).electron.changeConnection()}
          onCancel={() => setAsking(false)}
        />
      )}
    </div>
  );
}
