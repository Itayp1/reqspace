import { useState, useEffect, type ReactNode } from 'react';
import api from '../../api/axios';
import { useCollectionStore, useLoadedTree } from '../../store/collectionStore';
import { useFindReplace, useCanBulkEdit, type FrOpen } from '../collection/FindReplaceDialog';
import { formatShortcut, DEFAULT_SHORTCUTS } from '../../utils/shortcuts';
import { Tabs } from '../ui/Tabs';
import { Button } from '../ui/Button';
import { Plus, DownloadCloud, Info } from 'lucide-react';
import { useEnvironmentStore } from '../../store/environmentStore';
import { replayHistoryItem, splitUrl, relTime } from '../history/HistorySidebar';
import { useRequestStore } from '../../store/requestStore';
import { useAuthStore } from '../../store/authStore';
import { isOwnVersion } from '../../utils/clientSession';
import { useConflictBanner, savedByLabel, serverFields } from '../../store/conflictStore';
import { confirmDiscardEdits } from '../../utils/dialog';
import { toRequestPayload } from '../../utils/requestPayload';
import { UrlBar } from './UrlBar';
import { EnvMismatchHint } from '../environment/CollectionEnvironmentHint';
import { KeyValueEditor } from './KeyValueEditor';
import { BodyEditor } from './BodyEditor';
import { ScriptEditor } from './ScriptEditor';
import { AuthEditor } from './AuthEditor';
import { CommentsEditor } from './CommentsEditor';
import { LockPanel } from '../common/GuestLock';
import { useIsGuest } from '../../utils/guestMode';
import { useSettingsStore } from '../../store/settingsStore';
import { useRefreshBanner } from '../collection/WsdlRefreshDialog';
import { useCanEditCollection, quotedName } from '../../utils/collectionAccess';
import { DescriptionEditor, requestDescriptionMode, type DescriptionMode } from '../common/Description';

const TABS = [
  'Params',
  'Authorization',
  'Headers',
  'Body',
  'Pre-request Script',
  'Tests',
  'Description',
  'Comments',
  'Settings',
] as const;

type TabType = typeof TABS[number];

const METHOD_COLOR: Record<string, string> = { GET: 'text-get', POST: 'text-post', PUT: 'text-put', DELETE: 'text-delete', PATCH: 'text-patch' };

function Launchpad() {
  const activeWorkspace = useAuthStore((st) => st.activeWorkspace);
  const collections = useCollectionStore((st) => st.collections);
  const requestCount = useCollectionStore((st) => Object.values(st.requestsByFolder).reduce((n, r) => n + (Array.isArray(r) ? r.length : 0), 0));
  const envName = useEnvironmentStore((st) => st.environments.find(e => e._id === st.activeEnvironmentId)?.name);
  const shortcuts = useSettingsStore((st) => st.settings.shortcuts);
  const saveHistory = useSettingsStore((st) => st.settings.saveHistory);
  const [recent, setRecent] = useState<any[]>([]);
  useEffect(() => {
    if (!activeWorkspace || saveHistory === false) { setRecent([]); return; }
    let live = true;
    api.get(`/workspaces/${activeWorkspace._id}/history`, { params: { page: 1, limit: 20 } })
      .then(r => {
        if (!live) return;
        // One row per request (saved id, else method + URL as typed), newest first.
        const seen = new Set<string>();
        const rows: any[] = [];
        for (const h of r.data.items ?? []) {
          const snap = h.requestSnapshot ?? {};
          const key = snap.requestId ?? `${snap.method} ${snap.rawUrl ?? snap.url}`;
          if (seen.has(key)) continue;
          seen.add(key);
          rows.push(h);
          if (rows.length === 5) break;
        }
        setRecent(rows);
      }).catch(() => {});
    return () => { live = false; };
  }, [activeWorkspace?._id, saveHistory]);
  const sc = (n: 'search' | 'save' | 'send') => formatShortcut(shortcuts?.[n] || DEFAULT_SHORTCUTS[n]);
  const open = async (h: any) => {
    const id = h.requestSnapshot?.requestId;
    if (id) {
      try {
        const res = await api.get(`/requests/${id}`);
        useRequestStore.getState().setActiveRequest(res.data);
        return;
      } catch { /* deleted since: fall back to the history copy */ }
    }
    replayHistoryItem(h);
  };
  const countText = [
    collections.length === 1 ? '1 collection' : `${collections.length} collections`,
    requestCount === 1 ? '1 request' : `${requestCount} requests`,
  ].join(' \u00b7 ');
  return (
    <div data-testid="home-launchpad" className="flex-1 flex flex-col items-center justify-center bg-background text-text-muted p-8 h-full overflow-y-auto">
      <div className="w-full max-w-md">
        {activeWorkspace && <h2 className="text-xl font-semibold text-text">{activeWorkspace.name}</h2>}
        <p data-testid="launchpad-summary" className="text-sm mb-4">{countText} &middot; {envName ? `Environment: ${envName}` : 'No environment selected'}</p>
        <div className="flex flex-wrap gap-2 mb-5">
          <Button
            variant="primary"
            data-testid="create-request-btn"
            className="pointer-coarse:h-11"
            onClick={() => {
              const detail = { handled: false };
              window.dispatchEvent(new CustomEvent('create-request-prompt', { detail }));
              if (!detail.handled) useRequestStore.getState().newTab();
            }}
          >
            <Plus size={14} aria-hidden="true" /> New request
          </Button>
          <Button variant="secondary" data-testid="launchpad-import-btn" className="pointer-coarse:h-11" onClick={() => window.dispatchEvent(new CustomEvent('open-import'))}>
            <DownloadCloud size={14} aria-hidden="true" /> Import cURL or collection
          </Button>
        </div>
        {recent.length > 0 && (
          <div className="mb-5">
            <h3 className="text-xs font-semibold uppercase tracking-wide mb-1">Recent</h3>
            <ul data-testid="launchpad-recent">
              {recent.map(h => {
                const snap = h.requestSnapshot ?? {};
                const { path } = splitUrl(snap.rawUrl ?? snap.url);
                const method = String(snap.method ?? '').toUpperCase();
                return (
                  <li key={h._id}>
                    <button data-testid="launchpad-recent-row" onClick={() => open(h)} className="w-full text-left flex items-center gap-2 h-[34px] pointer-coarse:h-11 text-xs hover:bg-hover rounded px-1 min-w-0">
                      <span className={`font-mono font-bold shrink-0 ${METHOD_COLOR[method] ?? 'text-text-muted'}`}>{method}</span>
                      <span className="truncate text-text">{snap.name || path}</span>
                      <span className="ml-auto shrink-0 whitespace-nowrap">{relTime(h.createdAt)}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
        <p data-testid="launchpad-shortcuts" className="text-xs hidden md:block pointer-coarse:hidden">
          <kbd className="px-1 rounded border border-border bg-surface font-mono text-2xs">{sc('send')}</kbd> Send &middot; <kbd className="px-1 rounded border border-border bg-surface font-mono text-2xs">{sc('save')}</kbd> Save &middot; <kbd className="px-1 rounded border border-border bg-surface font-mono text-2xs">{sc('search')}</kbd> Search
        </p>
      </div>
    </div>
  );
}

const BULK_LINKS: Partial<Record<TabType, [NonNullable<FrOpen['target']>, string]>> = {
  Params: ['query', 'query params'], Headers: ['headers', 'headers'], Authorization: ['auth', 'auth'], Body: ['body', 'body fields'],
  'Pre-request Script': ['preRequestScript', 'Pre-request Scripts'], Tests: ['testScript', 'Tests'],
};

/** U-2: change this section in every request next to this one. */
function BulkEditLink({ tab }: { tab: TabType }) {
  const collectionId = useRequestStore((s) => (s.activeRequest?._id ? s.activeRequest.collectionId : undefined));
  const folderId = useRequestStore((s) => s.activeRequest?.folderId);
  const collection = useCollectionStore((s) => s.collections.find((c) => c._id === collectionId));
  const folderName = useLoadedTree().folders.find((f) => f._id === folderId)?.name;
  const canBulkEdit = useCanBulkEdit()(collection);
  const link = BULK_LINKS[tab];
  if (!link || !collection || !canBulkEdit) return null;
  const where = (folderId && folderName) || collection.name;
  return (
    <button type="button" data-testid="bulk-edit-link" title={`Change ${link[1]} in every request in ${where}`}
      onClick={() => useFindReplace.getState().open({ collectionId: collection._id, folderId: folderId || null, mode: 'bulk', target: link[0] })}
      className="ml-auto self-stretch border-b border-border px-4 py-1 text-xs text-primary-strong dark:text-primary hover:underline truncate max-w-full">
      Find and replace {link[1]} in {where}…
    </button>
  );
}

export function RequestEditor() {
  const { activeRequest, updateActiveRequest } = useRequestStore();
  const [activeTab, setActiveTab] = useState<TabType>('Params');
  // Description: Write / Preview, remembered per tab while it stays open (re-render on a switch).
  const [, setDescModeTick] = useState(0);
  const globalSettings = useSettingsStore((s) => s.settings);
  const isGuest = useIsGuest();
  // Collection access: the access on this request's collection (a workspace viewer may have Can edit on it, and back).
  const canEditWorkspace = useCanEditCollection(activeRequest?.collectionId) && !activeRequest?.lostAccess;
  // EXPLORE-R3-VIEWER-SCRATCH: an unsaved tab is not in the workspace, so a viewer edits and sends it freely.
  const canEdit = canEditWorkspace || (!!activeRequest && !activeRequest._id);
  // The tree's "Validate against WSDL" and the phone menu open the Body tab first.
  useEffect(() => {
    const h = (e: Event) => { const t = (e as CustomEvent).detail; if ((TABS as readonly string[]).includes(t)) setActiveTab(t); };
    window.addEventListener('select-request-tab', h);
    return () => window.removeEventListener('select-request-tab', h);
  }, []);

  if (!activeRequest) {
    if (!canEditWorkspace) {
      return (
        <div className="flex-1 flex flex-col items-center justify-center bg-background text-text-muted p-8 h-full">
          <p data-testid="viewer-empty-hint" className="text-sm">Select a request from the sidebar to view it</p>
        </div>
      );
    }
    return <Launchpad />;
  }

  // Badge helpers
  const activeParamCount = (activeRequest.params || []).filter(p => p.enabled && p.key).length;
  const activeHeaderCount = (activeRequest.headers || []).filter(h => h.enabled && h.key).length;
  const hasAuth = activeRequest.auth?.type && activeRequest.auth.type !== 'none';
  const hasBody = activeRequest.body?.mode && activeRequest.body.mode !== 'none';
  const hasPreScript = !!activeRequest.preRequestScript?.trim();
  const hasTests = !!activeRequest.testScript?.trim();
  const description = activeRequest.description ?? '';
  const hasDescription = !!description.trim();
  const descKey = activeRequest.tabId ?? '';
  // Opens in Preview when there is text, in Write when empty; then stays as chosen (typing never flips it).
  const descMode: DescriptionMode = requestDescriptionMode.get(descKey) ?? (hasDescription ? 'preview' : 'write');
  if (activeTab === 'Description' && descKey && !requestDescriptionMode.has(descKey)) requestDescriptionMode.set(descKey, descMode);

  // A small outlined-free grey dot marks a tab that has content (not the unsaved marker, which is warning-coloured).
  const contentDot = (label = 'Has content') => (
    <span role="img" aria-label={label} title={label} className="inline-block w-1.5 h-1.5 rounded-full bg-text-muted align-middle" />
  );
  const tabBadge = (tab: TabType): ReactNode => {
    if (tab === 'Params' && activeParamCount > 0) return String(activeParamCount);
    if (tab === 'Headers' && activeHeaderCount > 0) return String(activeHeaderCount);
    if (tab === 'Authorization' && hasAuth) return contentDot(activeRequest.auth?.type === 'inherit' ? 'Inherited from parent' : 'Has content');
    if (tab === 'Body' && hasBody) return contentDot();
    if (tab === 'Pre-request Script' && hasPreScript) return contentDot();
    if (tab === 'Tests' && hasTests) return contentDot();
    if (tab === 'Description' && hasDescription) return contentDot();
    return null;
  };

  return (
    <div className="flex flex-col h-full bg-background">
      <UrlBar />
      <EnvMismatchHint />
      {!canEdit && (
        <div data-testid="view-only-note" className="px-4 py-1 text-xs bg-warning-subtle text-warning border-b border-warning/30">
          View only: you can send this request and comment, but changes are not saved.
        </div>
      )}

      <RefreshedBanner tabId={activeRequest?.tabId} />
      <ConflictBanner tabId={activeRequest?.tabId} />
      {activeRequest?.deletedRemotely && !activeRequest.lostAccess && (
        <div data-testid="deleted-banner" role="alert" className="px-4 py-1.5 text-xs bg-warning-subtle text-text border-b border-warning/30 flex items-center gap-2">
          <Info size={14} aria-hidden="true" className="shrink-0" />
          <span>This request was deleted by someone else. Your unsaved changes stay in this tab; Save keeps them as a new request.</span>
        </div>
      )}
      {activeRequest?.lostAccess && (
        <div data-testid="lost-banner" role="alert" className="px-4 py-1.5 text-xs bg-warning-subtle text-text border-b border-warning/30 flex items-center gap-2">
          <Info size={14} aria-hidden="true" className="shrink-0" />
          <span>You no longer have access to {quotedName(activeRequest.lostAccess)}. Your unsaved changes stay in this tab until you close it.</span>
        </div>
      )}

      {/* Tabs */}
      <div className="flex flex-wrap bg-background">
        <Tabs ariaLabel="Request sections" value={activeTab} onChange={(id) => setActiveTab(id as typeof activeTab)} className="px-4 flex-1 min-w-0"
          items={TABS.map((tab) => ({ id: tab, label: tab, badge: tabBadge(tab) ?? undefined, testId: tab === 'Description' ? 'rtab-Description' : `req-tab-${tab.toLowerCase().replace(/\s+/g, '-')}` }))} />
        <BulkEditLink tab={activeTab} />
      </div>

      {/* Tab Content */}
      {/* shortcut: <fieldset disabled> covers native inputs only, not the script code editors; Comments stays usable for viewers */}
      <fieldset disabled={!canEdit && activeTab !== 'Comments'} className="flex-1 min-w-0 min-h-0 overflow-y-auto p-4 bg-background">
        {activeTab === 'Params' && (
          <div className="h-full">
            <KeyValueEditor
              items={activeRequest.params || []}
              onChange={(items) => {
                if ((window as any).__onParamsChange) {
                  (window as any).__onParamsChange(items);
                } else {
                  updateActiveRequest({ params: items });
                }
              }}
            />
            {!!activeRequest.settings?.pathVariables?.length && (
              <div className="mt-4 flex flex-col gap-2" data-testid="path-variables">
                <p className="text-sm text-text-muted">Path variables: values for the <code>:name</code> parts of the URL.</p>
                {activeRequest.settings.pathVariables.map((v, i) => (
                  <label key={v.key} className="flex items-center gap-3 text-sm text-text">
                    <span className="w-56 truncate font-mono">:{v.key}</span>
                    <input
                      data-testid={`path-variable-${v.key}`}
                      value={v.value}
                      onChange={(e) => updateActiveRequest({ settings: { ...activeRequest.settings, pathVariables: activeRequest.settings!.pathVariables!.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)) } })}
                      className="flex-1 border border-border rounded px-3 py-1.5 text-sm bg-background text-text focus-visible:border-focus"
                    />
                  </label>
                ))}
              </div>
            )}
          </div>
        )}

        {activeTab === 'Headers' && (
          <div className="h-full flex flex-col gap-2">
            {activeRequest.auth?.type === 'basic' && (
              <div className="flex border border-border rounded overflow-hidden opacity-60 bg-surface">
                <div className="w-1/3 px-3 py-1.5 border-r border-border flex items-center">
                  <span className="text-sm">Authorization</span>
                </div>
                <div className="flex-1 px-3 py-1.5 flex items-center">
                  <span className="text-sm text-text-muted font-mono">Basic {'<computed>'}</span>
                </div>
                <div className="px-3 flex items-center text-xs text-text-muted">Auto-generated</div>
              </div>
            )}
            <KeyValueEditor
              items={activeRequest.headers || []}
              onChange={(items) => updateActiveRequest({ headers: items })}
            />
          </div>
        )}

        {activeTab === 'Body' && (
          <div className="h-full">
            <BodyEditor />
          </div>
        )}

        {activeTab === 'Authorization' && (
          <div className="h-full">
            <AuthEditor />
          </div>
        )}

        {activeTab === 'Pre-request Script' && (
          <div className="h-full flex flex-col gap-2">
            <p className="text-sm text-text-muted">Write JavaScript code to execute before sending the request.</p>
            <ScriptEditor
              value={activeRequest.preRequestScript || ''}
              onChange={(val) => updateActiveRequest({ preRequestScript: val })}
              phase="pre"
            />
          </div>
        )}

        {activeTab === 'Tests' && (
          <div className="h-full flex flex-col gap-2">
            <p className="text-sm text-text-muted">Write JavaScript code to test the response.</p>
            <ScriptEditor
              value={activeRequest.testScript || ''}
              onChange={(val) => updateActiveRequest({ testScript: val })}
              phase="test"
            />
          </div>
        )}

        {activeTab === 'Description' && (
          <div className="h-full flex flex-col">
            <DescriptionEditor
              kind="request"
              testBase="desc"
              editable={canEdit}
              value={description}
              onChange={(val) => updateActiveRequest({ description: val })}
              mode={descMode}
              onMode={(m) => { requestDescriptionMode.set(descKey, m); setDescModeTick((n) => n + 1); }}
            />
          </div>
        )}

        {activeTab === 'Settings' && (() => {
          const rs = activeRequest.settings || {};
          const set = (patch: Record<string, unknown>) => updateActiveRequest({ settings: { ...rs, ...patch } as any });
          const clear = (key: string) => { const next: any = { ...rs }; delete next[key]; updateActiveRequest({ settings: next }); };
          const boolRow = (key: 'validateResponse', label: string) => {
            const value = (rs as any)[key];
            const global = globalSettings.validateResponses === true;
            return (
              <div className="flex items-center gap-3 text-sm">
                <label htmlFor={`req-setting-${key}`} className="w-56 text-text">{label}</label>
                <select
                  id={`req-setting-${key}`}
                  data-testid={`req-setting-${key}`}
                  aria-label={label}
                  value={typeof value === 'boolean' ? String(value) : 'default'}
                  onChange={(e) => (e.target.value === 'default' ? clear(key) : set({ [key]: e.target.value === 'true' }))}
                  className="border border-border rounded px-3 py-1.5 text-sm bg-background text-text focus-visible:border-focus"
                >
                  <option value="default">Use global setting ({global ? 'on' : 'off'})</option>
                  <option value="true">On</option>
                  <option value="false">Off</option>
                </select>
              </div>
            );
          };
          return (
            <div className="flex flex-col gap-3" data-testid="req-settings-panel">
              <p className="text-sm text-text-muted">Redirects, SSL verification, URL encoding, timeout and proxy are set once in the global settings.</p>
              {rs.schema && boolRow('validateResponse', 'Validate responses against the WSDL')}
            </div>
          );
        })()}

        {activeTab === 'Comments' && (
          <div className="flex-1 overflow-y-auto">
            {isGuest ? <div className="p-4"><LockPanel feature="comments" /></div> : <CommentsEditor />}
          </div>
        )}
      </fieldset>
    </div>
  );
}

/**
 * CONFLICT-UX: another user or session saved a newer version under this tab's unsaved edits. Says who, offers that
 * version (after a confirm that the edits are discarded), and clears the mark once the tab's content equals it.
 */
const refetched = new Set<string>();
function ConflictBanner({ tabId }: { tabId?: string }) {
  const hit = useConflictBanner((s) => (tabId ? s.byTab[tabId] : undefined));
  const active = useRequestStore((s) => (tabId && s.activeRequest?.tabId === tabId ? s.activeRequest : null));
  const sameAsServer = !!hit && !!active && JSON.stringify(toRequestPayload(serverFields(active))) === JSON.stringify(toRequestPayload(serverFields(hit.server)));
  // CONFLICT-RELOAD: the remembered server version lives in memory; after a page reload a tab that is still marked
  // conflicted fetches it once (when it is shown) so the banner and the self-clearing work again.
  useEffect(() => {
    if (!tabId || hit || !active?.isConflicted || !active._id || refetched.has(tabId)) return;
    refetched.add(tabId);
    api.get(`/requests/${active._id}`).then(({ data }) => {
      const rs = useRequestStore.getState();
      if (!rs.tabs.find(t => t.tabId === tabId)?.isConflicted || useConflictBanner.getState().byTab[tabId]) return;
      useConflictBanner.getState().put(tabId, { by: savedByLabel(data, useAuthStore.getState().user?.id), server: data });
    }).catch(() => {});
  }, [tabId, hit, active?.isConflicted, active?._id]);
  useEffect(() => {
    if (!tabId || !hit || !active) return;
    if (!active.isConflicted) { useConflictBanner.getState().drop(tabId); return; } // saved, overwritten or reloaded
    if (sameAsServer) {
      useRequestStore.getState().takeServerVersion(tabId, serverFields(hit.server));
      useConflictBanner.getState().drop(tabId);
    }
  }, [tabId, hit, active?.isConflicted, sameAsServer]);
  if (!tabId || !hit || hit.hidden || !active?.isConflicted || active.deletedRemotely) return null;
  const load = async () => {
    if (!(await confirmDiscardEdits())) return;
    useRequestStore.getState().takeServerVersion(tabId, serverFields(hit.server));
    useConflictBanner.getState().drop(tabId);
  };
  return (
    <div data-testid="conflict-banner" role="status" className="px-4 py-1.5 text-xs bg-warning-subtle text-text border-b border-warning/30 flex flex-wrap items-center gap-2">
      <span className="mr-auto">A newer version was saved by {hit.by}. Your unsaved edits are still here; saving asks before overwriting it.</span>
      <button type="button" data-testid="conflict-banner-load" onClick={load} className="h-7 px-2.5 rounded bg-primary-strong text-white">Load server version</button>
      <button type="button" data-testid="conflict-banner-keep" onClick={() => useConflictBanner.getState().hide(tabId)} className="h-7 px-2.5 rounded border border-border hover:bg-hover">Keep my edits</button>
    </div>
  );
}

/** A teammate's WSDL refresh changed this request while it has unsaved edits: nothing changes here until "Load". */
function RefreshedBanner({ tabId }: { tabId?: string }) {
  const hit = useRefreshBanner((s) => (tabId ? s.byTab[tabId] : undefined));
  const version = useRequestStore((s) => s.tabs.find((t) => t.tabId === tabId)?.version);
  // The tab was saved over, or took, that version some other way (the save conflict dialog): nothing left to offer.
  const done = !!hit && (version ?? -1) >= (hit.request.version ?? Infinity);
  useEffect(() => { if (done && tabId) useRefreshBanner.getState().drop(tabId); }, [done, tabId]);
  if (!tabId || !hit || done) return null;
  const load = () => {
    useRequestStore.getState().takeServerVersion(tabId, serverFields(hit.request));
    useRefreshBanner.getState().drop(tabId);
    useConflictBanner.getState().drop(tabId);
  };
  const keep = () => {
    // Another user's or session's refresh: saving later goes through the usual conflict check (the stored version is
    // newer). This session's own refresh is not a conflict (CONFLICT-SESSION): the next save simply replaces it.
    // A find and replace is one even when this session ran it: the next save asks before undoing the replacement.
    const rs = useRequestStore.getState();
    const me = useAuthStore.getState().user?.id;
    if (hit.request._bulkReplace || !isOwnVersion(hit.request, me)) {
      rs.updateTab(tabId, { isConflicted: true });
      if (rs.activeRequest?.tabId === tabId) rs.updateActiveRequest({ isConflicted: true });
      // Remembered (banner hidden: the user just chose to keep) so the tab can still load it later.
      useConflictBanner.getState().put(tabId, { by: savedByLabel({ ...hit.request, updatedByName: (hit.request._wsdlRefresh ?? hit.request._bulkReplace)?.by }, me), server: hit.request, hidden: true });
    }
    useRefreshBanner.getState().drop(tabId);
  };
  const bulk = !!hit.request._bulkReplace;
  return (
    <div data-testid={bulk ? 'bulk-replace-banner' : 'request-refreshed-banner'} role="status" className="px-4 py-1.5 text-xs bg-info-subtle text-text border-b border-info/30 flex flex-wrap items-center gap-2">
      <span className="mr-auto">{bulk
        ? <><b>Find and replace changed this request.</b> You have unsaved edits in this tab.</>
        : <>{hit.by} refreshed the WSDL and updated this request. Your unsaved edits are still here.</>}</span>
      <button type="button" data-testid="request-refreshed-reload" onClick={load} className="h-7 px-2.5 rounded bg-primary-strong text-white">{bulk ? 'Load new version' : 'Load the updated request'}</button>
      <button type="button" data-testid="request-refreshed-keep" onClick={keep} className="h-7 px-2.5 rounded border border-border hover:bg-hover">Keep my edits</button>
    </div>
  );
}
