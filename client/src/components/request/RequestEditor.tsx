import { useState, useEffect } from 'react';
import api from '../../api/axios';
import { useCollectionStore } from '../../store/collectionStore';
import { formatShortcut, DEFAULT_SHORTCUTS } from '../../utils/shortcuts';
import { Tabs } from '../ui/Tabs';
import { useRequestStore } from '../../store/requestStore';
import { useAuthStore } from '../../store/authStore';
import { UrlBar } from './UrlBar';
import { KeyValueEditor } from './KeyValueEditor';
import { BodyEditor } from './BodyEditor';
import { ScriptEditor } from './ScriptEditor';
import { AuthEditor } from './AuthEditor';
import { CommentsEditor } from './CommentsEditor';
import { useSettingsStore } from '../../store/settingsStore';

const TABS = [
  'Params',
  'Authorization',
  'Headers',
  'Body',
  'Pre-request Script',
  'Tests',
  'Comments',
  'Settings',
] as const;

type TabType = typeof TABS[number];

function Launchpad() {
  const activeWorkspace = useAuthStore((st) => st.activeWorkspace);
  const collections = useCollectionStore((st) => st.collections);
  const shortcuts = useSettingsStore((st) => st.settings.shortcuts);
  const [recent, setRecent] = useState<any[]>([]);
  useEffect(() => {
    if (!activeWorkspace) return;
    let live = true;
    api.get(`/workspaces/${activeWorkspace._id}/history`, { params: { page: 1, limit: 5 } })
      .then(r => { if (live) setRecent(r.data.items ?? []); }).catch(() => {});
    return () => { live = false; };
  }, [activeWorkspace?._id]);
  const sc = (n: 'search' | 'save' | 'send') => formatShortcut(shortcuts?.[n] || DEFAULT_SHORTCUTS[n]);
  const open = (h: any) => {
    const rs = useRequestStore.getState();
    rs.newTab();
    rs.updateActiveRequest({ name: `${h.requestSnapshot.method} ${h.requestSnapshot.rawUrl ?? h.requestSnapshot.url}`, method: h.requestSnapshot.method, url: h.requestSnapshot.rawUrl ?? h.requestSnapshot.url });
  };
  return (
    <div data-testid="home-launchpad" className="flex-1 flex flex-col items-center justify-center bg-background text-text-muted p-8 h-full overflow-y-auto">
      <div className="w-full max-w-md">
        {activeWorkspace && <h2 className="text-base font-semibold text-text">{activeWorkspace.name}</h2>}
        <p data-testid="launchpad-summary" className="text-sm mb-4">{collections.length === 1 ? '1 collection' : `${collections.length} collections`}. Select a request from the sidebar or start fresh.</p>
        <div className="flex gap-2 mb-5">
          <button
            data-testid="create-request-btn"
            onClick={() => {
              const detail = { handled: false };
              window.dispatchEvent(new CustomEvent('create-request-prompt', { detail }));
              if (!detail.handled) useRequestStore.getState().newTab();
            }}
            className="px-4 py-2 bg-primary-strong hover:bg-primary-strong-hover text-white rounded-md text-sm font-medium transition-colors"
          >
            Create a Request
          </button>
          <button
            data-testid="launchpad-import-btn"
            onClick={() => window.dispatchEvent(new CustomEvent('open-import'))}
            className="px-4 py-2 border border-border hover:bg-hover text-text rounded-md text-sm font-medium transition-colors"
          >
            Import
          </button>
        </div>
        {recent.length > 0 && (
          <div className="mb-5">
            <h3 className="text-xs font-semibold uppercase tracking-wide mb-1">Recent</h3>
            <ul data-testid="launchpad-recent">
              {recent.map(h => (
                <li key={h._id}>
                  <button onClick={() => open(h)} className="w-full text-left flex gap-2 py-1 text-xs hover:bg-hover rounded px-1 min-w-0">
                    <span className="font-mono font-bold shrink-0">{h.requestSnapshot.method}</span>
                    <span className="font-mono truncate text-text">{String(h.requestSnapshot.url ?? '').replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        <p data-testid="launchpad-shortcuts" className="text-xs">Send {sc('send')} · Save {sc('save')} · Search {sc('search')}</p>
      </div>
    </div>
  );
}

export function RequestEditor() {
  const { activeRequest, updateActiveRequest } = useRequestStore();
  const [activeTab, setActiveTab] = useState<TabType>('Params');
  const globalSettings = useSettingsStore((s) => s.settings);
  const canEdit = useAuthStore((s) => !s.activeWorkspace || ['editor', 'owner'].includes(s.activeWorkspace.myRole) || !!s.user?.isSuperAdmin);

  if (!activeRequest) {
    if (!canEdit) {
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

  const tabBadge = (tab: TabType): string | null => {
    if (tab === 'Params' && activeParamCount > 0) return String(activeParamCount);
    if (tab === 'Headers' && activeHeaderCount > 0) return String(activeHeaderCount);
    if (tab === 'Authorization' && hasAuth) return '●';
    if (tab === 'Body' && hasBody) return '●';
    if (tab === 'Pre-request Script' && hasPreScript) return '●';
    if (tab === 'Tests' && hasTests) return '●';
    return null;
  };

  return (
    <div className="flex flex-col h-full bg-background">
      <UrlBar />
      {!canEdit && (
        <div data-testid="view-only-note" className="px-4 py-1 text-xs bg-warning-subtle text-warning border-b border-warning/30">
          View only: you can send this request and comment, but changes are not saved.
        </div>
      )}

      {/* Tabs */}
      <Tabs ariaLabel="Request sections" value={activeTab} onChange={(id) => setActiveTab(id as typeof activeTab)} className="px-4 bg-background"
        items={TABS.map((tab) => ({ id: tab, label: tab, badge: tabBadge(tab) || undefined, testId: `req-tab-${tab.toLowerCase().replace(/\s+/g, '-')}` }))} />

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
            />
          </div>
        )}

        {activeTab === 'Tests' && (
          <div className="h-full flex flex-col gap-2">
            <p className="text-sm text-text-muted">Write JavaScript code to test the response.</p>
            <ScriptEditor
              value={activeRequest.testScript || ''}
              onChange={(val) => updateActiveRequest({ testScript: val })}
            />
          </div>
        )}

        {activeTab === 'Settings' && (() => {
          const rs = activeRequest.settings || {};
          const set = (patch: Record<string, unknown>) => updateActiveRequest({ settings: { ...rs, ...patch } as any });
          const clear = (key: string) => { const next: any = { ...rs }; delete next[key]; updateActiveRequest({ settings: next }); };
          const boolRow = (key: 'followRedirects' | 'verifySsl' | 'encodeUrl', label: string) => {
            const value = (rs as any)[key];
            const global = (globalSettings as any)[key];
            return (
              <div className="flex items-center gap-3 text-sm">
                <label htmlFor={`req-setting-${key}`} className="w-56 text-text">{label}</label>
                <select
                  id={`req-setting-${key}`}
                  data-testid={`req-setting-${key}`}
                  aria-label={label}
                  value={typeof value === 'boolean' ? String(value) : 'default'}
                  onChange={(e) => (e.target.value === 'default' ? clear(key) : set({ [key]: e.target.value === 'true' }))}
                  className="border border-border rounded px-3 py-1.5 text-sm bg-background text-text focus-visible:border-primary"
                >
                  <option value="default">Use global setting ({global === false ? 'off' : 'on'})</option>
                  <option value="true">On</option>
                  <option value="false">Off</option>
                </select>
              </div>
            );
          };
          return (
            <div className="flex flex-col gap-3" data-testid="req-settings-panel">
              <p className="text-sm text-text-muted">Override the global settings for this request only.</p>
              {boolRow('followRedirects', 'Follow redirects')}
              {boolRow('verifySsl', 'Verify SSL certificates')}
              {boolRow('encodeUrl', 'Encode URL automatically')}
              <div className="flex items-center gap-3 text-sm">
                <label htmlFor="req-setting-timeout" className="w-56 text-text">Request timeout (ms, 0 = none)</label>
                <input
                  type="number"
                  min={0}
                  id="req-setting-timeout"
                  data-testid="req-setting-timeout"
                  aria-label="Request timeout in milliseconds"
                  placeholder={`Global: ${globalSettings.timeout ?? 0}`}
                  value={typeof rs.timeout === 'number' ? rs.timeout : ''}
                  onChange={(e) => (e.target.value === '' ? clear('timeout') : set({ timeout: Math.max(0, Math.trunc(Number(e.target.value)) || 0) }))}
                  className="w-40 border border-border rounded px-3 py-1.5 text-sm bg-background text-text focus-visible:border-primary"
                />
              </div>
            </div>
          );
        })()}

        {activeTab === 'Comments' && (
          <div className="flex-1 overflow-y-auto">
            <CommentsEditor />
          </div>
        )}
      </fieldset>
    </div>
  );
}
