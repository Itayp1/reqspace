import { useCallback, useEffect, useState } from 'react';

/**
 * The collection tree from the keyboard (UX-E1). All of it works on the DOM, so moving between rows re-renders
 * nothing: every row renders tabIndex -1 and this keeps exactly one of them at 0 (the Tab stop).
 */
const ROW = '[role="treeitem"]';
const rowsOf = (tree: Element) => [...tree.querySelectorAll<HTMLElement>(ROW)];
const level = (row: Element) => Number(row.getAttribute('aria-level')) || 1;

/** Puts the Tab stop on `row`. */
function setStop(tree: Element, row: HTMLElement) {
  tree.querySelectorAll<HTMLElement>(`${ROW}[tabindex="0"]`).forEach((r) => { if (r !== row) r.tabIndex = -1; });
  if (row.tabIndex !== 0) row.tabIndex = 0;
}

/** "2 of 5" for the focused row, counted among its siblings. */
function setPosition(rows: HTMLElement[], at: number) {
  const mine = level(rows[at]);
  let first = at, last = at;
  while (first > 0 && level(rows[first - 1]) >= mine) first--;
  while (last < rows.length - 1 && level(rows[last + 1]) >= mine) last++;
  const siblings = rows.slice(first, last + 1).filter((r) => level(r) === mine);
  rows[at].setAttribute('aria-posinset', String(siblings.indexOf(rows[at]) + 1));
  rows[at].setAttribute('aria-setsize', String(siblings.length));
}

/** Props for a `role="tree"` element. Enter and Space click the row; F2 and Shift+F10 are the row's own. */
export function useTreeKeys() {
  const [tree, setTree] = useState<HTMLElement | null>(null);

  useEffect(() => {
    if (!tree) return;
    // Until a row was focused, the stop is the open request, else the first row.
    let used: HTMLElement | null = null;
    const sync = () => {
      const want = used?.isConnected ? used : tree.querySelector<HTMLElement>(`${ROW}[aria-selected="true"]`) ?? tree.querySelector<HTMLElement>(ROW);
      if (want) setStop(tree, want);
    };
    const onFocus = (e: FocusEvent) => {
      const row = (e.target as HTMLElement).closest<HTMLElement>(ROW);
      if (!row) return;
      used = row;
      setStop(tree, row);
      const rows = rowsOf(tree);
      setPosition(rows, rows.indexOf(row));
    };
    sync();
    const seen = new MutationObserver(sync);
    seen.observe(tree, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-selected'] });
    tree.addEventListener('focusin', onFocus);
    return () => { seen.disconnect(); tree.removeEventListener('focusin', onFocus); };
  }, [tree]);

  const onKeyDown = useCallback((e: React.KeyboardEvent<HTMLElement>) => {
    const row = e.target as HTMLElement;
    if (!row.matches(ROW) || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    const rows = rowsOf(e.currentTarget);
    const at = rows.indexOf(row);
    const open = row.getAttribute('aria-expanded');
    const go = (to?: HTMLElement) => { to?.focus(); to?.scrollIntoView?.({ block: 'nearest' }); };
    if (e.key === 'ArrowDown') go(rows[at + 1]);
    else if (e.key === 'ArrowUp') go(rows[at - 1]);
    else if (e.key === 'Home') go(rows[0]);
    else if (e.key === 'End') go(rows[rows.length - 1]);
    else if (e.key === 'ArrowRight') {
      if (open === 'false') row.click();
      else if (open === 'true' && rows[at + 1] && level(rows[at + 1]) > level(row)) go(rows[at + 1]);
    } else if (e.key === 'ArrowLeft') {
      if (open === 'true') row.click();
      else go(rows.slice(0, at).reverse().find((r) => level(r) < level(row)));
    } else if (e.key === 'Enter' || e.key === ' ') row.click();
    else return;
    e.preventDefault();
  }, []);

  return { ref: setTree, onKeyDown };
}

const rowById = (id: string) => document.querySelector<HTMLElement>(`[data-testid="collection-tree"] ${ROW}[data-node-id="${CSS.escape(id)}"]`);

/** After an inline rename the focus returns to its row, unless the user went somewhere else. */
export const refocusRow = (id: string) => setTimeout(() => { if (document.activeElement === document.body) rowById(id)?.focus(); }, 0);

/** After a delete the focus goes to the next row, or the previous one if it was the last. */
export function focusNeighbourAfterDelete(id: string) {
  const row = rowById(id);
  const tree = row?.closest('[role="tree"]');
  if (!row || !tree) return;
  const at = rowsOf(tree).indexOf(row);
  let tries = 0;
  const timer = setInterval(() => {
    if (row.isConnected) { if (++tries > 40) clearInterval(timer); return; }
    clearInterval(timer);
    if (document.activeElement !== document.body || !tree.isConnected) return;
    const rows = rowsOf(tree);
    rows[Math.min(at, rows.length - 1)]?.focus();
  }, 50);
}
