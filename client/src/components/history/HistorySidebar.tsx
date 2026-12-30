import { toastError } from '../../utils/apiError';
import { useState, useEffect, Fragment, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useAuthStore } from '../../store/authStore';
import { useRequestStore, newTabId } from '../../store/requestStore';
import { Trash2, Save, Search, Clock } from 'lucide-react';
import api from '../../api/axios';
import { ConfirmModal } from '../common/ConfirmModal';
import { Switch } from '../ui/Switch';
import { customConfirm } from '../../utils/dialog';
import { SaveRequestModal } from '../request/SaveRequestModal';
import { useSettingsStore } from '../../store/settingsStore';
import { useToastStore } from '../../store/toastStore';
import { subscribeHistoryUpdated } from '../../utils/historySync';
import { parseUrlParams } from '../../utils/urlParams';
import { scopeLists } from '../../utils/variables';
import { useIsGuest } from '../../utils/guestMode';
import { HISTORY_LIMIT } from '../../localBackend/handlers';
import { pendingDeletes, sentDeletes } from '../../utils/pendingHistoryDeletes';

const PAGE_SIZE = 50;

// The snapshot holds the body exactly as it was sent: a string for raw /
// urlencoded / GraphQL, an { _isFormData, items } object for form-data, or
// nothing at all. Forcing every one of those into a raw editor put an
// object into Monaco and turned a GET into a request with an empty body.
const bodyFromSnapshot = (body: any) => {
  // History keeps a file's name and size only, so it has to be picked again.
  if (body && typeof body === 'object' && body._isBinary) {
    return { mode: 'binary' as const, binary: { filename: String(body.filename ?? 'file'), size: body.size, contentType: body.contentType } };
  }
  if (body && typeof body === 'object' && body._isFormData) {
    return {
      mode: 'form-data' as const,
      formData: (body.items || []).filter((i: any) => i && i.key).map((i: any) => (
        i.type === 'file'
          ? { key: i.key, value: String(i.filename ?? ''), size: i.size, enabled: true, type: 'file' as const }
          : { key: i.key, value: String(i.value ?? ''), enabled: true, type: 'text' as const }
      )),
    };
  }
  if (body == null || body === '') return { mode: 'none' as const };
  return { mode: 'raw' as const, raw: typeof body === 'string' ? body : JSON.stringify(body, null, 2) };
};

/** Older entries hold only what was sent: the value of a secret variable goes back to its {{name}}. */
const hideSecretValues = (text: string): string => {
  const secrets = Object.values(scopeLists()).flatMap((l) => l ?? [])
    .filter((v: any) => v?.key && (v.isSecret || v.type === 'secret') && v.enabled !== false)
    .flatMap((v: any) => [v.currentValue, v.initialValue, v.value].map((x) => [String(x ?? ''), v.key] as const))
    .filter(([x]) => x.length >= 6) // a short value would match ordinary text
    .sort((a, b) => b[0].length - a[0].length);
  return secrets.reduce((t, [value, key]) => t.split(value).join(`{{${key}}}`), text);
};

/** The headers and the auth with their {{variables}}: History keeps what was sent, with the secrets filled in. */
const credentialsFromSnapshot = (snap: any) => {
  const typed = new Map<string, string>((snap.rawHeaders ?? []).map((h: any) => [String(h.key).toLowerCase(), h.value]));
  const auth = snap.rawAuth ?? { type: 'none' as const };
  // The header the auth tab writes itself.
  const own = auth.type === 'apikey' ? (auth.apikey?.in === 'query' ? '' : String(auth.apikey?.key ?? '').toLowerCase()) : auth.type === 'none' || auth.type === 'ntlm' || auth.type === 'wsse' ? '' : 'authorization';
  return {
    auth,
    headers: Object.entries(snap.headers || {}).filter(([k]) => !own || k.toLowerCase() !== own).map(([k, v]) => ({
      key: k, value: typed.get(k.toLowerCase()) ?? hideSecretValues(String(v ?? '')), enabled: true, description: '',
    })),
  };
};

export const requestFromHistory = (item: any) => ({
  name: item.requestSnapshot.name || `${item.requestSnapshot.method} ${item.requestSnapshot.rawUrl ?? item.requestSnapshot.url}`,
  method: item.requestSnapshot.method,
  url: item.requestSnapshot.rawUrl ?? item.requestSnapshot.url,
  params: item.requestSnapshot.params?.length ? item.requestSnapshot.params : parseUrlParams(item.requestSnapshot.rawUrl ?? item.requestSnapshot.url ?? ''),
  ...credentialsFromSnapshot(item.requestSnapshot),
  body: bodyFromSnapshot(typeof item.requestSnapshot.body === 'string' ? hideSecretValues(item.requestSnapshot.body) : item.requestSnapshot.body),
  ...(item.requestSnapshot.settings?.waitForMessage ? { settings: { waitForMessage: item.requestSnapshot.settings.waitForMessage } } : {}),
});


/** The whole entry of a list row (rows carry no headers or bodies); null when it is gone. */
const loadHistoryEntry = async (row: any): Promise<any> => {
  try {
    return (await api.get(`/history/${row._id}`)).data;
  } catch {
    useToastStore.getState().addToast('error', 'Could not open this history entry');
    return null;
  }
};

/**
 * Opens a history entry in a tab of its own; when it is already open (and unchanged, and not saved since) that tab is
 * selected instead. `onOpen` runs once the tab is in front.
 */
const openHistoryEntry = async (row: any, onOpen?: (item: any) => void) => {
  const prefix = `hist-${row._id}_`;
  const open = useRequestStore.getState().tabs.find((t) => t.tabId?.startsWith(prefix) && !t.isDirty && !t._id);
  if (open) {
    useRequestStore.getState().selectTab(open.tabId!);
    onOpen?.(null);
    return;
  }
  const item = await loadHistoryEntry(row);
  if (!item) return;
  // At the tab limit this runs once the limit dialog opened the tab.
  useRequestStore.getState().setActiveRequest({ ...requestFromHistory(item), tabId: prefix + newTabId() }, { onOpen: () => onOpen?.(item) });
};

/** Opens a history entry with its saved response shown (sending again replaces it). */
export const replayHistoryItem = (row: any) => openHistoryEntry(row, (item) => {
  const s = useRequestStore.getState();
  if (item?.responseSnapshot?.status !== undefined) s.setResponseForTab(s.activeTabId!, { ...item.responseSnapshot, fromHistory: true });
});

/** Sends of the same request, method and URL that follow each other on the same day become one group (newest first). */
export function groupHistory(items: any[]): any[][] {
  const key = (i: any) => JSON.stringify([dayLabel(i.createdAt), i.requestSnapshot.requestId, i.requestSnapshot.name, i.requestSnapshot.method, i.requestSnapshot.url]);
  const groups: any[][] = [];
  let last = '';
  for (const item of items) {
    const k = key(item);
    if (k === last) groups[groups.length - 1].push(item);
    else groups.push([item]);
    last = k;
  }
  return groups;
}

export function splitUrl(url: unknown): { path: string; host: string } {
  const raw = String(url ?? '');
  const bare = raw.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
  const i = bare.search(/[/?#]/);
  if (i < 0) return { path: '/', host: bare };
  const host = bare.slice(0, i);
  const rest = bare.slice(i);
  return { path: rest.startsWith('/') ? rest : '/' + rest, host };
}

export function relTime(iso: string): string {
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}

function dayLabel(iso: string): string {
  const d = new Date(iso);
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((start(new Date()) - start(d)) / 86400000);
  if (diff <= 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

export default function HistorySidebar() {
  const isGuest = useIsGuest();
  const { settings, updateSettings } = useSettingsStore();
  const { activeWorkspace } = useAuthStore();
  // Ids of the entries whose group is shown open.
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [history, setHistory] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [showClearConfirm, setShowClearConfirm] = useState(false);
  const [showSaveModal, setShowSaveModal] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [, setDeletes] = useState(0);
  const redraw = () => setDeletes((n) => n + 1);

  // Page 1 replaces the list; later pages are appended ("Load more").
  const fetchHistory = async (pageNum = 1) => {
    if (!activeWorkspace) return;
    if (pageNum === 1) setLoading(true); else setLoadingMore(true);
    try {
      const res = await api.get(`/workspaces/${activeWorkspace._id}/history`, { params: { page: pageNum, limit: PAGE_SIZE } });
      setHistory(prev => pageNum === 1 ? res.data.items : [...prev, ...res.data.items]);
      setTotal(res.data.total ?? res.data.items.length);
      setPage(pageNum);
      setLoadFailed(false);
    } catch (err) {
      if (pageNum === 1) setLoadFailed(true);
      toastError('Could not load the history', err);
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  };

  useEffect(() => {
    fetchHistory();
  }, [activeWorkspace]);

  useEffect(() => {
    // Also fires for requests sent from another tab of the same browser.
    return subscribeHistoryUpdated(() => { fetchHistory(1); });
  }, [activeWorkspace]);

  const isFiltered = searchQuery.trim() !== '';

  // With a search active only the entries on screen are removed; with none,
  // the whole workspace history is cleared.
  const handleClearHistory = async () => {
    if (!activeWorkspace) return;
    try {
      if (!isFiltered) pendingDeletes.clear(); // the whole history goes anyway
      if (isFiltered) {
        const ids = filteredHistory.map(h => h._id);
        const results = await Promise.allSettled(ids.map(id => api.delete(`/history/${id}`)));
        const removed = new Set(ids.filter((_, i) => results[i].status === 'fulfilled'));
        setHistory(prev => prev.filter(h => !removed.has(h._id)));
        setTotal(t => Math.max(0, t - removed.size));
        const failed = results.find(r => r.status === 'rejected');
        if (failed) toastError('Could not clear the history', failed.reason);
      } else {
        await api.delete(`/workspaces/${activeWorkspace._id}/history`);
        setHistory([]);
        setTotal(0);
      }
    } catch (err) {
      toastError('Could not clear the history', err);
    }
    setShowClearConfirm(false);
  };

  const handleReplay = (item: any) => replayHistoryItem(item);

  const handleSaveFromHistory = async (row: any, e: React.MouseEvent) => {
    e.stopPropagation();
    await openHistoryEntry(row, () => setShowSaveModal(true));
  };

  const commitDelete = async (id: string) => {
    if (!pendingDeletes.has(id)) return; // undone, or already sent
    try {
      await api.delete(`/history/${id}`);
      setHistory(prev => prev.filter(h => h._id !== id));
      setTotal(t => Math.max(0, t - 1));
    } catch (err) {
      toastError('Could not delete the history entry', err);
    }
    pendingDeletes.delete(id);
    redraw();
  };

  const handleDelete = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    pendingDeletes.add(id);
    redraw();
    useToastStore.getState().addToast('info', 'Deleted', {
      label: 'Undo',
      testId: 'history-undo',
      run: () => { pendingDeletes.delete(id); redraw(); },
      dismissed: () => { void commitDelete(id); },
    });
  };

  const getMethodColor = (method: string) => {
    switch (method?.toUpperCase()) {
      case 'GET': return 'text-get';
      case 'POST': return 'text-post';
      case 'PUT': return 'text-put';
      case 'DELETE': return 'text-delete';
      case 'PATCH': return 'text-patch';
      default: return 'text-text-muted';
    }
  };

  const renderEntry = (item: any, indented: boolean, toggle: ReactNode) => {
    const url = item.requestSnapshot.url;
    const { path, host } = splitUrl(url);
    const status = item.responseSnapshot?.status;
    // 'New Request' is the store's default for a tab that was never named.
    const name = !/^new request$/i.test(item.requestSnapshot.name ?? '') ? item.requestSnapshot.name : '';
    return (
      <div
        key={item._id}
        data-testid="history-item"
        className={`relative flex items-center gap-2 py-1.5 pr-3 border-b border-border hover:bg-background cursor-pointer group ${indented ? 'pl-7' : 'pl-3'}`}
        onClick={() => handleReplay(item)}
      >
        {/* The click reaches the row's handler; the button is what the keyboard can press. */}
        <button type="button" title={url} className="flex-1 min-w-0 text-left rounded cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-focus">
          <span className="flex items-center gap-2 min-w-0">
            <span className={`text-2xs font-bold font-mono shrink-0 ${getMethodColor(item.requestSnapshot.method)}`}>
              {item.requestSnapshot.method}
            </span>
            {name
              ? <span data-testid="history-name" dir="auto" className="min-w-0 truncate text-left text-xs text-text">{name}</span>
              : <span className="font-mono text-xs text-text truncate">{path === '/' ? host : path}</span>}
          </span>
          {item.noAccess && <span data-testid={`hist-note-${item._id}`} className="block text-2xs text-text-muted truncate">No access to <bdi>{item.noAccess.collectionName}</bdi></span>}
        </button>
        {toggle}
        <span data-testid="history-status" className={`shrink-0 px-1.5 rounded text-2xs font-medium ${!status || status >= 500 ? 'bg-danger-subtle text-danger' : status >= 400 ? 'bg-warning-subtle text-warning' : 'bg-background text-get'}`}>{status ? status : 'ERR'}</span>
        <span className="whitespace-nowrap shrink-0 text-2xs text-text-muted" title={new Date(item.createdAt).toLocaleString()}>{relTime(item.createdAt)}</span>
        {/* Visible on hover or keyboard focus, over the status and time; opacity (not display) keeps them tabbable.
            Absolutely placed, so they take no width from the name. */}
        <div className="absolute right-2 top-1/2 -translate-y-1/2 pointer-coarse:static pointer-coarse:translate-y-0 flex items-center gap-1 rounded group-hover:bg-background group-focus-within:bg-background">
          <button
            className="opacity-0 pointer-coarse:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 hit text-text-muted hover:text-info hover:bg-info-subtle rounded transition-colors"
            onClick={(e) => handleSaveFromHistory(item, e)}
            title="Save to collection"
            aria-label="Save to collection"
          >
            <Save className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
          <button
            className="opacity-0 pointer-coarse:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 hit text-text-muted hover:text-danger hover:bg-danger-subtle rounded transition-colors"
            onClick={(e) => handleDelete(item._id, e)}
            title="Delete"
            aria-label="Delete"
          >
            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>
    );
  };

  // Matches URL, method, request name or response status code (e.g. "404").
  const filteredHistory = history.filter(item => {
    if (pendingDeletes.has(item._id) || sentDeletes.has(item._id)) return false;
    const q = searchQuery.trim().toLowerCase();
    if (!q) return true;
    return String(item.requestSnapshot?.url ?? '').toLowerCase().includes(q)
      || String(item.requestSnapshot?.method ?? '').toLowerCase().includes(q)
      || String(item.requestSnapshot?.name ?? '').toLowerCase().includes(q)
      || String(item.responseSnapshot?.status ?? item.statusCode ?? '').includes(q);
  });

  return (
    <>
      <div className="flex-1 flex flex-col min-h-0 bg-surface">
        <div className="p-3 border-b border-border flex justify-between items-center">
          <span className="text-sm font-semibold text-text">History</span>
          <button
            onClick={() => setShowClearConfirm(true)}
            className="flex items-center gap-1 px-2 py-1 pointer-coarse:min-h-8 max-sm:min-h-8 text-xs text-text-muted hover:text-danger hover:bg-danger-subtle rounded transition-colors disabled:opacity-40 disabled:pointer-events-none"
            title={isFiltered ? 'Clear the filtered entries' : 'Clear all'}
            disabled={filteredHistory.length === 0}
          >
            <Trash2 className="w-3.5 h-3.5" />
            {isFiltered ? 'Clear filtered' : 'Clear all'}
          </button>
        </div>
        {isGuest && <p data-testid="history-guest-note" className="px-3 py-1.5 border-b border-border text-xs text-text-muted">This browser keeps your last {HISTORY_LIMIT} requests.</p>}

        <div className="px-3 py-2 border-b border-border">
          <div className="relative">
            <Search className="w-3.5 h-3.5 absolute left-2 top-1/2 -translate-y-1/2 text-text-muted" />
            <input
              type="text"
              aria-label="Search history"
              placeholder="Search history…"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full bg-background border border-border rounded pl-7 pr-2 py-1.5 text-xs text-text outline-none focus:border-focus focus-visible:ring-1 focus-visible:ring-focus transition-colors"
            />
          </div>
          {settings?.saveHistory === false && (
            <p className="mt-2 text-2xs text-warning" data-testid="history-saving-off-note">
              History saving is off - new requests are not recorded.
            </p>
          )}
          <div className="flex flex-row-reverse items-center justify-end gap-2 mt-3">
            <label htmlFor="saveHistoryToggle" className="text-2xs text-text-muted cursor-pointer">
              Save request history
            </label>
            <Switch
              id="saveHistoryToggle"
              checked={settings?.saveHistory !== false}
              onChange={async (e) => {
                const checked = e.target.checked;
                if (!checked) {
                  if (await customConfirm('Stop saving history?', "This also deletes the history saved so far. It can't be undone.", 'Stop and delete')) {
                    updateSettings({ saveHistory: false });
                    try {
                      if (activeWorkspace) await api.delete('/history', { params: { workspaceId: activeWorkspace._id } });
                      setHistory([]);
                      setTotal(0);
                    } catch(err) {
                      toastError('Could not clear the history', err);
                    }
                  }
                } else {
                  updateSettings({ saveHistory: true });
                }
              }}
            />
          </div>
        </div>

        {/* The server has no history search: only what is loaded here is searched. */}
        {isFiltered && history.length < total && (
          <p data-testid="history-search-scope" className="px-3 py-1.5 border-b border-border text-2xs text-text-muted">Searching the latest {history.length} of {total}</p>
        )}

        <div className="flex-1 overflow-y-auto">
          {loading ? (
            <div className="p-4 text-center text-sm text-text-muted">Loading…</div>
          ) : loadFailed && history.length === 0 ? (
            <div role="alert" className="p-8 text-center text-sm text-text-muted">
              Could not load history.{' '}
              <button type="button" onClick={() => void fetchHistory(1)} className="underline text-text hover:text-primary-strong focus:outline-none focus-visible:ring-2 focus-visible:ring-focus rounded">Try again</button>
            </div>
          ) : filteredHistory.length === 0 ? (
            <div className="p-8 text-center text-sm text-text-muted">
              <Clock className="w-6 h-6 mx-auto mb-2 text-text-muted" aria-hidden="true" />
              {isFiltered ? `No history matches “${searchQuery.trim()}”` : 'No requests sent yet'}
              {!isFiltered && <p className="mt-1 text-xs">Requests you send appear here.</p>}
            </div>
          ) : (
            <>
            {groupHistory(filteredHistory).map((group, idx, groups) => {
              const day = dayLabel(group[0].createdAt);
              const newDay = idx === 0 || dayLabel(groups[idx - 1][0].createdAt) !== day;
              const isOpen = group.some(i => expanded.has(i._id));
              const toggle = () => setExpanded(prev => {
                const next = new Set(prev);
                group.forEach(i => next.delete(i._id));
                if (!isOpen) next.add(group[0]._id);
                return next;
              });
              return (
              <Fragment key={group[0]._id}>
              {newDay && <div data-testid="history-day" className="px-3 py-1 text-2xs font-semibold uppercase tracking-wide text-text-muted bg-background border-b border-border sticky top-0">{day}</div>}
              {(isOpen ? group : group.slice(0, 1)).map((item, n) => renderEntry(item, n > 0, n === 0 && group.length > 1 && (
                <button
                  type="button"
                  data-testid="history-group-toggle"
                  aria-expanded={isOpen}
                  aria-label={`${group.length} sends of this request`}
                  title={isOpen ? 'Collapse' : 'Show all'}
                  onClick={(e) => { e.stopPropagation(); toggle(); }}
                  className="hit shrink-0 px-1.5 rounded border border-border text-2xs text-text-muted hover:text-text hover:bg-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-focus"
                >
                  ×{group.length}
                </button>
              )))}
              </Fragment>
              );
            })}
            {history.length < total && (
              <button
                data-testid="history-load-more"
                onClick={() => fetchHistory(page + 1)}
                disabled={loadingMore}
                className="w-full p-2 text-xs text-text-muted hover:text-text hover:bg-background disabled:opacity-50"
              >
                {loadingMore ? 'Loading…' : `Load more (${history.length} of ${total})`}
              </button>
            )}
            </>
          )}
        </div>
      </div>

      {/* Confirm Clear Modal */}
      {showClearConfirm && (
        <ConfirmModal
          title="Clear history"
          message={isFiltered
            ? `Delete the ${filteredHistory.length} history entries matching “${searchQuery.trim()}”? Other entries are kept. This cannot be undone.`
            : 'Are you sure you want to clear all request history? This cannot be undone.'}
          confirmLabel={isFiltered ? 'Clear filtered' : 'Clear all'}
          onConfirm={handleClearHistory}
          onCancel={() => setShowClearConfirm(false)}
        />
      )}

      {/* Save to Collection Modal */}
      {showSaveModal && createPortal(
        <SaveRequestModal onClose={() => setShowSaveModal(false)} />,
        document.body
      )}
    </>
  );
}
