import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { useEnvironmentStore } from '../../store/environmentStore';
import { useAuthStore } from '../../store/authStore';
import { useToastStore } from '../../store/toastStore';
import { resolveWithSource, type VarScope } from '../../utils/variables';
import { saveVariable } from '../../utils/saveVariable';
import { apiErrorMessage } from '../../utils/apiError';

const LABEL: Record<VarScope, string> = { profile: 'Personal', collection: 'Collection', environment: 'Environment', global: 'Global' };

/**
 * Places a floating box (portalled to <body>) with position: fixed under `anchor`, above it when there is no room
 * below, kept 8px inside the viewport and never wider than it, so no parent's overflow or later sibling hides it.
 */
export function useFloating(anchor: DOMRect | null, deps: unknown[] = []) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !anchor) { setPos(null); return; }
    const m = 8, w = el.offsetWidth, h = el.offsetHeight;
    let top = anchor.bottom + 4;
    if (top + h > window.innerHeight - m && anchor.top - 4 - h >= m) top = anchor.top - 4 - h;
    top = Math.max(m, Math.min(top, window.innerHeight - m - h));
    setPos({ left: Math.max(m, Math.min(anchor.left, window.innerWidth - m - w)), top });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anchor, ...deps]);
  const style: CSSProperties = {
    position: 'fixed', left: pos?.left ?? 0, top: pos?.top ?? 0,
    // opacity, not visibility, while measuring: a visibility:hidden box cannot take focus, so autoFocus would be lost.
    opacity: pos ? 1 : 0,
    maxWidth: 'min(24rem, calc(100vw - 16px))',
  };
  return { ref, style };
}

/** Right-click popover for a {{variable}}: where its value comes from, the values it overrides, and an editor for the winning scope. */
export function VariablePopover({ name, canWrite, anchor, onClose }: { name: string; canWrite: boolean; anchor: DOMRect | null; onClose: () => void }) {
  const activeEnvironmentId = useEnvironmentStore(s => s.activeEnvironmentId);
  const isShared = useAuthStore(s => !!s.activeWorkspace && !s.activeWorkspace.isPersonal);
  const hits = resolveWithSource(name);
  const [winner, ...shadowed] = hits;
  // Profile is per-user, so it is the only scope a viewer may change.
  // Collection variables are edited in the collection's settings, not here.
  const writable = (s: VarScope) => s === 'profile' || (canWrite && s !== 'collection' && (s !== 'environment' || !!activeEnvironmentId));
  const createScope: VarScope = writable('environment') ? 'environment' : 'profile';
  const target = winner?.scope ?? createScope;
  const [scope, setScope] = useState<VarScope>(target);
  const [value, setValue] = useState(winner?.value ?? '');
  const [busy, setBusy] = useState(false);
  const { ref, style } = useFloating(anchor, [name]);
  // The field that opened the popover (read before autoFocus moves focus): Escape, Close and Save give focus back to it.
  const [opener] = useState(() => document.activeElement as HTMLElement | null);
  const close = () => { onClose(); opener?.focus(); };
  // The popover sits at the end of <body>, so Tab is kept inside it (input → … → Close → Save → input).
  const trapTab = (e: React.KeyboardEvent) => {
    if (e.key !== 'Tab' || !ref.current) return;
    const items = Array.from(ref.current.querySelectorAll<HTMLElement>('input, select, button:not(:disabled)'));
    if (!items.length) return;
    const i = items.indexOf(document.activeElement as HTMLElement);
    const next = e.shiftKey ? (i <= 0 ? items.length - 1 : i - 1) : (i === -1 || i === items.length - 1 ? 0 : i + 1);
    e.preventDefault();
    items[next].focus();
  };

  useEffect(() => {
    const away = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) onClose(); };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [onClose]);

  const save = async () => {
    setBusy(true);
    try {
      await saveVariable(scope, name, value);
      useToastStore.getState().addToast('success', `${name} saved in ${LABEL[scope]}`);
      close();
    } catch (e) {
      useToastStore.getState().addToast('error', apiErrorMessage(e, `Couldn't save ${name}`));
      setBusy(false);
    }
  };

  const canEdit = writable(scope);
  return createPortal(
    <div ref={ref} data-testid="variable-popover" role="dialog" aria-label={`Variable ${name}`} style={style}
      onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); close(); } else trapTab(e); }}
      className="z-[9999] w-72 bg-background text-text border border-border rounded-lg shadow-2xl p-3 text-xs flex flex-col gap-2">
      <div className="font-mono font-semibold break-all">{name}</div>
      <div data-testid="variable-popover-source" className="text-text-muted">
        {winner ? <>Source: <b>{LABEL[winner.scope]}</b>{shadowed.length > 0 && ` · overrides ${shadowed.map(h => LABEL[h.scope]).join(', ')}`}</> : 'Not defined in any scope'}
      </div>
      {!winner && (
        <label className="flex items-center gap-2">Create in
          <select aria-label="Scope" value={scope} onChange={e => setScope(e.target.value as VarScope)} className="p-1 border border-border rounded bg-surface text-text">
            {(['environment', 'profile', 'global'] as VarScope[]).map(s => <option key={s} value={s} disabled={!writable(s)}>{LABEL[s]}</option>)}
          </select>
        </label>
      )}
      <input data-testid="variable-popover-input" aria-label={`Value of ${name}`} autoFocus autoComplete="off" spellCheck={false}
        type={winner?.secret ? 'password' : 'text'} value={value} readOnly={!canEdit || busy}
        onChange={e => setValue(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter' && canEdit) { e.preventDefault(); save(); } }}
        className="w-full p-1 border border-border rounded bg-surface font-mono" />
      {!canEdit && <div className="text-text-muted">{scope === 'collection' ? "Edit it in the collection's Variables tab." : "View-only access: you can't change this scope."}</div>}
      {canEdit && isShared && scope !== 'profile' && <div data-testid="variable-popover-shared" className="text-text-muted">Changes it for everyone in this workspace.</div>}
      {shadowed.length > 0 && (
        <div data-testid="variable-popover-shadowed" className="text-text-muted">
          {shadowed.map(h => (
            <div key={h.scope} className="line-through break-all">{LABEL[h.scope]}: {h.secret ? '••••' : h.value}</div>
          ))}
        </div>
      )}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={close} className="px-2 py-1 rounded hover:bg-hover">Close</button>
        <button type="button" data-testid="variable-popover-save" onClick={save} disabled={busy || !canEdit}
          className="px-2 py-1 rounded bg-primary-strong text-white disabled:opacity-60">Save</button>
      </div>
    </div>,
    document.body,
  );
}
