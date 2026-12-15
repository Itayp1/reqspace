import { useEffect, useMemo, useRef, useState } from 'react';
import { useRequestStore, suggestTabsToClose, leastRecentlyUsedToClose, tabLastUsedAt, type TabLimitPending } from '../../store/requestStore';
import { getMaxOpenTabs } from '../../store/settingsStore';
import { ModalOverlay } from '../common/ModalOverlay';
import { DialogPanel } from '../ui/Dialog';
import { Button } from '../ui/Button';
import { Badge } from '../ui/Badge';
import { useEscape } from '../../hooks/useEscape';
import { AlertTriangle } from 'lucide-react';
import { tabKindColor, tabKindLabel } from './RequestTabBar';

const ago = (t: number) => {
  const m = Math.floor((Date.now() - t) / 60000);
  if (m < 1) return 'used just now';
  if (m < 60) return `used ${m} min ago`;
  const h = Math.floor(m / 60);
  return h < 24 ? `used ${h} h ago` : `used ${Math.floor(h / 24)} d ago`;
};

/**
 * TABS-LIMIT: shown while requestStore.tabLimit holds an open (or duplicate) back. Mounted once (MainLayout).
 * Confirm closes the ticked tabs and opens the pending item; Cancel opens nothing.
 */
export function TabLimitDialog() {
  const limit = useRequestStore((s) => s.tabLimit);
  return limit ? <TabLimitDialogBody pending={limit.pending} /> : null;
}

function TabLimitDialogBody({ pending }: { pending: TabLimitPending }) {
  const resolve = useRequestStore((s) => s.resolveTabLimit);
  // The list is taken once, when the dialog opens (least recently used first).
  const [{ rows, need, suggested, fallback, max, pendingName }] = useState(() => {
    const st = useRequestStore.getState();
    const max = getMaxOpenTabs();
    const withUse = st.tabs.map((t) => ({ ...t, lastUsedAt: tabLastUsedAt(t.tabId) }));
    const rows = withUse.map((t, i) => ({ t, i })).sort((a, b) => a.t.lastUsedAt - b.t.lastUsedAt || a.i - b.i).map((x) => x.t);
    const need = Math.max(1, st.tabs.length - max + 1);
    const src = pending.kind === 'duplicate' ? st.tabs.find((t) => t.tabId === pending.sourceTabId) : undefined;
    return {
      rows, need, max,
      suggested: suggestTabsToClose(withUse, need, st.activeTabId),
      fallback: leastRecentlyUsedToClose(withUse, need, st.activeTabId),
      pendingName: pending.kind === 'open' ? pending.req.name : `${src?.name ?? 'Request'} (Copy)`,
    };
  });
  const activeTabId = useRequestStore((s) => s.activeTabId);
  const [selected, setSelected] = useState<Set<string>>(() => new Set(suggested));
  const allRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);

  const cancel = () => resolve(null);
  useEscape(cancel);

  const dirtyCount = useMemo(() => rows.filter((t) => t.isDirty && selected.has(t.tabId!)).length, [rows, selected]);
  const allTicked = rows.length > 0 && selected.size === rows.length;
  const someTicked = selected.size > 0 && !allTicked;
  const enough = selected.size >= need;

  useEffect(() => { if (allRef.current) allRef.current.indeterminate = someTicked; }, [someTicked]);
  // Focus starts on the primary button, or on the first checkbox when it is disabled.
  useEffect(() => {
    if (confirmRef.current && !confirmRef.current.disabled) confirmRef.current.focus();
    else document.querySelector<HTMLInputElement>('[data-testid="tab-limit-dialog"] ' + '[data-testid="tab-limit-row"] input')?.focus();
  }, []);

  const toggle = (id: string, on: boolean) => setSelected((s) => {
    const next = new Set(s);
    if (on) next.add(id); else next.delete(id);
    return next;
  });
  const confirm = () => { if (enough) resolve(rows.filter((t) => selected.has(t.tabId!)).map((t) => t.tabId!)); };
  const openSettings = (e: React.MouseEvent) => {
    e.preventDefault();
    cancel();
    window.dispatchEvent(new CustomEvent('open-settings', { detail: { tab: 'general' } }));
    let tries = 0;
    const focusField = () => {
      const el = document.getElementById('maxOpenTabs') as HTMLInputElement | null;
      if (el) { el.scrollIntoView({ block: 'center' }); el.focus(); el.select(); } else if (++tries < 30) requestAnimationFrame(focusField);
    };
    requestAnimationFrame(focusField);
  };
  // Keep Tab inside the dialog.
  const trap = (e: React.KeyboardEvent) => {
    if (e.key !== 'Tab') return;
    const f = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), a[href]'));
    if (!f.length) return;
    const first = f[0], last = f[f.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  };

  const total = rows.length;
  return (
    <ModalOverlay onMouseDown={(e) => { if (e.target === e.currentTarget) cancel(); }}>
      <DialogPanel
        role="dialog"
        aria-modal="true"
        aria-labelledby="tab-limit-title"
        data-testid="tab-limit-dialog"
        onKeyDown={trap}
        className="max-w-[560px] max-h-[calc(100dvh-48px)]"
      >
        <header className="shrink-0 px-5 pt-4 pb-2">
          <h2 id="tab-limit-title" className="text-lg font-semibold">Tab limit reached</h2>
          <p className="mt-1.5 text-sm text-text-muted leading-relaxed">
            You have <b className="text-text">{total}</b> tabs open and the limit is <b className="text-text">{max}</b>.{' '}
            Close {need === 1 ? 'a tab' : <><b className="text-text">{need}</b> tabs</>} to open <b className="text-text">“<bdi>{pendingName}</bdi>”</b>.
            {need > 1 && <><br />You have more tabs open than the limit (it was lowered, or the tabs were open before).</>}
          </p>
        </header>
        <div className="shrink-0 flex flex-wrap items-center gap-x-3 gap-y-1 px-5 py-2 text-xs border-b border-border">
          <label className="inline-flex items-center gap-2 cursor-pointer">
            <input ref={allRef} type="checkbox" data-testid="tab-limit-select-all" className="accent-primary-strong"
              checked={allTicked}
              aria-checked={someTicked ? 'mixed' : allTicked}
              onChange={() => setSelected(allTicked ? new Set() : new Set(rows.map((t) => t.tabId!)))} />
            <span className="font-medium">Select all</span>
          </label>
          <span className="text-text-muted">Least recently used first</span>
          <span className="ml-auto" />
          <button type="button" data-testid="tab-limit-suggested" className="font-medium text-primary-strong dark:text-primary hover:underline" onClick={() => setSelected(new Set(suggested.length ? suggested : fallback))}>Select suggested</button>
          <button type="button" data-testid="tab-limit-clear" className="font-medium text-primary-strong dark:text-primary hover:underline" onClick={() => setSelected(new Set())}>Clear</button>
        </div>
        {suggested.length === 0 && (
          <p data-testid="tab-limit-all-unsaved" className="shrink-0 px-5 py-2 text-xs text-text-muted border-b border-border">
            All open tabs have unsaved changes. Save some, or pick tabs to close: their changes will be lost.
          </p>
        )}
        <ul data-testid="tab-limit-list" className="flex-1 min-h-[120px] overflow-auto px-2 py-1">
          {rows.map((t) => (
            <li key={t.tabId} data-testid="tab-limit-row" data-tab-id={t.tabId}>
              <label className="flex items-center gap-2.5 px-3 py-1.5 rounded-md cursor-pointer text-sm hover:bg-hover">
                <input type="checkbox" className="accent-primary-strong shrink-0" checked={selected.has(t.tabId!)} onChange={(e) => toggle(t.tabId!, e.target.checked)} />
                <span className={`text-2xs font-bold w-10 shrink-0 ${tabKindColor(t)}`}>{tabKindLabel(t)}</span>
                <span dir="auto" className="flex-1 min-w-0 truncate text-left">{t.name}</span>
                {t.isDirty && <Badge tone="warning">Unsaved</Badge>}
                {t.tabId === activeTabId && <Badge>Current</Badge>}
                <span className="text-2xs text-text-muted whitespace-nowrap">{ago(t.lastUsedAt)}</span>
              </label>
            </li>
          ))}
        </ul>
        {dirtyCount > 0 && (
          <p role="alert" data-testid="tab-limit-warning" className="shrink-0 mx-5 mb-2 px-2.5 py-2 rounded-md bg-danger-subtle text-danger text-xs">
            {dirtyCount === 1 ? '1 selected tab has unsaved changes.' : `${dirtyCount} selected tabs have unsaved changes.`} They will be lost.
          </p>
        )}
        <footer className="shrink-0 flex flex-wrap items-center justify-end gap-2 px-5 py-3 border-t border-border">
          <a href="#" data-testid="tab-limit-settings" onClick={openSettings} className="mr-auto text-xs text-text-muted underline hover:text-text">Change the limit in Settings</a>
          <Button variant="secondary" data-testid="tab-limit-cancel" onClick={cancel}>Cancel</Button>
          <Button ref={confirmRef} variant="primary" data-testid="tab-limit-confirm" disabled={!enough} onClick={confirm}
            className={dirtyCount > 0 ? 'bg-danger-strong! hover:bg-danger-strong-hover!' : ''}>
            {dirtyCount > 0 && <AlertTriangle size={14} aria-hidden="true" data-testid="tab-limit-danger-icon" />}
            {enough ? `Close ${selected.size} tab${selected.size === 1 ? '' : 's'} and open` : `Select ${need - selected.size} more`}
          </Button>
        </footer>
      </DialogPanel>
    </ModalOverlay>
  );
}
