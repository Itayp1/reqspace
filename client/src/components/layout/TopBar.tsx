import { useEffect, useState, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { Search, Eye, EyeOff, X, Settings, Cookie, Sun, Moon, SlidersHorizontal, Copy, Pencil, Check, Download, Menu, MoreHorizontal, Sparkles, Plus, PanelRight } from 'lucide-react';
import { openWhatsNew } from '../common/WhatsNew';
import { WatchToggle } from './WatchPanel';
import { useWatchStore } from '../../store/watchStore';
import { Menu as ActionsMenu } from '../common/Menu';
import { Listbox } from '../ui/Listbox';
import { requestNewEnvironment } from '../../utils/newEnvironment';
import { matchesShortcut, parseShortcut, isMacPlatform, DEFAULT_SHORTCUTS } from '../../utils/shortcuts';
import { useEnvironmentStore, type Environment, type EnvironmentVariable } from '../../store/environmentStore';
import { useExtensionStore } from '../../store/extensionStore';
import { useInviteStore } from '../../store/inviteStore';
import { useToastStore } from '../../store/toastStore';
import { useAuthStore } from '../../store/authStore';
import { useIsGuest, useRegistrationOpen } from '../../utils/guestMode';
import { useSettingsStore } from '../../store/settingsStore';
import api from '../../api/axios';
import { useRequestStore } from '../../store/requestStore';
import { useCollectionStore } from '../../store/collectionStore';
import { attachedEnvironments, chooseEnvironment } from '../../utils/collectionEnvironments';
import type { ListboxOption } from '../ui/Listbox';
import { CookieManagerModal } from '../common/CookieManagerModal';
import { AskShield, EnvDot } from '../environment/EnvMark';
import { AskPausedChip } from './AskPausedChip';
import { askText, asks, colorOf, envLine } from '../../utils/envSettings';

import GlobalSettingsModal from '../common/GlobalSettingsModal';
import GlobalSearchModal from '../common/GlobalSearchModal';

function QuickVarRow({ v, shown, hidden, canWrite, onSave }: {
  v: EnvironmentVariable; shown: string | undefined; hidden: boolean; canWrite: boolean; onSave: (val: string) => Promise<void>;
}) {
  const real = v.currentValue || v.initialValue || '';
  // A secret is never put back on screen: its edit starts empty, and leaving it empty changes nothing.
  const [draft, setDraft] = useState<string | null>(null);
  const icon = 'hit text-text-muted hover:text-text';
  const save = async () => { const d = draft!; setDraft(null); if (d !== real && !(v.isSecret && !d)) await onSave(d); };
  return (
    <div className="flex items-center gap-1.5">
      <span dir="auto" className="text-text-muted font-mono truncate w-1/3 text-left" title={v.key}>{v.key}</span>
      {draft === null ? (
        <span dir="auto" className="text-text font-mono truncate flex-1 text-left" title={hidden ? 'Secret value hidden' : real}>{shown}</span>
      ) : (
        <input autoFocus type={v.isSecret ? 'password' : 'text'} autoComplete="off" placeholder={v.isSecret ? 'New value' : undefined} aria-label={`Value of ${v.key}`} dir="auto" value={draft} onChange={e => setDraft(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') save(); if (e.key === 'Escape') { e.preventDefault(); setDraft(null); } }}
          className="flex-1 min-w-0 p-0.5 border border-border rounded bg-surface font-mono" />
      )}
      <button type="button" className={icon} title="Copy value" aria-label={`Copy ${v.key} value`}
        onClick={() => navigator.clipboard?.writeText(real).then(() => useToastStore.getState().addToast('success', 'Copied'))}>
        <Copy className="w-3 h-3" aria-hidden="true" />
      </button>
      {canWrite && (draft === null ? (
        <button type="button" className={icon} title="Edit value" aria-label={`Edit ${v.key} value`} onClick={() => setDraft(v.isSecret ? '' : real)}>
          <Pencil className="w-3 h-3" aria-hidden="true" />
        </button>
      ) : (
        <button type="button" className={icon} title="Save" aria-label={`Save ${v.key} value`} onClick={save}>
          <Check className="w-3 h-3" aria-hidden="true" />
        </button>
      ))}
    </div>
  );
}

function ariaKeys(binding: string): string | undefined {
  const p = parseShortcut(binding);
  if (!p) return undefined;
  return [p.ctrl && (isMacPlatform() ? 'Meta' : 'Control'), p.alt && 'Alt', p.shift && 'Shift', p.key.length === 1 ? p.key.toUpperCase() : p.key].filter(Boolean).join('+');
}

export default function TopBar({ onMenu, menuOpen = false }: { onMenu?: () => void; menuOpen?: boolean } = {}) {
  const onAdmin = useLocation().pathname.startsWith('/admin'); // workspace tools mean nothing on the admin page
  const { activeWorkspace } = useAuthStore();
  const isGuest = useIsGuest();
  const hasInvites = useInviteStore((s) => s.invites.length > 0);
  const canRegister = useRegistrationOpen();
  // Viewers can't create environments in a shared workspace (the server answers 403).
  const canWriteEnvs = useAuthStore(s => !s.activeWorkspace || ['editor', 'owner'].includes(s.activeWorkspace.myRole) || !!s.user?.isSuperAdmin);
  const { environments, activeEnvironmentId, setEnvironments, setGlobalEnvironment, fetchUserProfileVariables, restoreActiveEnvironment } = useEnvironmentStore();
  const openEnvironmentTab = useRequestStore(s => s.openEnvironmentTab);
  const barEnv = environments.find(e => e._id === activeEnvironmentId);
  const shownColor = onAdmin ? null : colorOf(barEnv);
  // The collection of the request in front: its attached environments are listed first (collection-environment-spec).
  const frontCollectionId = useRequestStore(s => (s.activeRequest?.tabType === 'environment' ? undefined : s.activeRequest?.collectionId));
  const frontCollection = useCollectionStore(s => (frontCollectionId ? s.collections.find(c => c._id === frontCollectionId) : undefined));
  const isLimited = activeWorkspace?.myRole === 'limited';
  const envOptions = (): ListboxOption[] => {
    const describe = (env: Environment) => { const n = env.variables.filter(v => v.enabled).length; return `${n} variable${n === 1 ? '' : 's'}${asks(env) ? ` · ${askText(env.askBeforeSend).replace('Asks', 'asks')}` : ''}`; };
    const marks = (env: Environment) => ({ lead: <EnvDot env={env} />, trail: <AskShield env={env} /> });
    const att = attachedEnvironments(frontCollection, environments);
    const rest = environments.filter(e => !att.includes(e));
    const restGroup = isLimited ? 'From your other collections' : att.length ? 'Other environments' : undefined;
    return [
      { value: '', label: 'No environment', lead: <EnvDot env={null} />, ...(isLimited && !environments.length ? { noteTestId: 'env-menu-empty', note: <><b className="text-text">No environments shared with you.</b><br />Ask the owner of the collection to attach one. You can still type the values when you send.</> } : {}) },
      ...att.map((env, i) => ({ value: env._id, label: env.name, ...marks(env), description: describe(env), group: `For ${frontCollection!.name}`, groupTestId: 'env-menu-for', ...(i === 0 ? { tag: 'default' } : {}) })),
      ...rest.map((env) => ({ value: env._id, label: env.name, ...marks(env), description: describe(env), ...(restGroup ? { group: restGroup } : {}) })),
    ];
  };
  const [isCookieModalOpen, setIsCookieModalOpen] = useState(false);
  const [isSettingsModalOpen, setIsSettingsModalOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<'general' | 'shared' | 'local' | 'tokens'>('general');
  useEffect(() => {
    const open = (e: Event) => { const t = (e as CustomEvent).detail?.tab; setSettingsTab(t === 'shared' || t === 'local' || t === 'tokens' ? t : 'general'); setIsSettingsModalOpen(true); };
    window.addEventListener('open-settings', open);
    return () => window.removeEventListener('open-settings', open);
  }, []);
  const [isSearchModalOpen, setIsSearchModalOpen] = useState(false);
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    const saved = localStorage.getItem('reqspace_theme');
    if (saved === 'dark' || saved === 'light') return saved;
    // First visit: follow the OS/browser preference (P5.2).
    return window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  });
  const [isQuickLookOpen, setIsQuickLookOpen] = useState(false);
  const [revealSecrets, setRevealSecrets] = useState(false);
  const [moreMenu, setMoreMenu] = useState<HTMLElement | null>(null);
  const eyeRef = useRef<HTMLDivElement>(null);
  const canWrite = ['editor', 'owner'].includes(activeWorkspace?.myRole || '');
  const { setShowDownloadModal } = useExtensionStore();

  // Persists one variable's new value; the global env has its own endpoint.
  const saveVar = async (env: Environment, key: string, value: string) => {
    const variables = env.variables.map(v => (v.key === key ? { ...v, currentValue: value } : v)); // the shared Initial value stays
    try {
      if (env.isGlobal) {
        const res = await api.put(`/workspaces/${activeWorkspace!._id}/global-environment`, { variables });
        setGlobalEnvironment({ ...res.data, isGlobal: true });
      } else {
        const res = await api.put(`/environments/${env._id}`, { name: env.name, variables });
        setEnvironments(environments.map(e => (e._id === env._id ? res.data : e)));
      }
      useToastStore.getState().addToast('success', `${key} updated`);
    } catch {
      useToastStore.getState().addToast('error', `Failed to update ${key}`);
    }
  };

  // Close Quick Look on outside click
  useEffect(() => {
    if (!isQuickLookOpen) return;
    const handler = (e: MouseEvent) => {
      if (eyeRef.current && !eyeRef.current.contains(e.target as Node)) {
        setIsQuickLookOpen(false);
      }
    };
    // Escape closes it too (UX-006); an inline value edit handles its own Escape first.
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented) setIsQuickLookOpen(false); };
    document.addEventListener('mousedown', handler);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', handler); document.removeEventListener('keydown', onKey); };
  }, [isQuickLookOpen]);


  useEffect(() => {
    if (theme === 'dark') {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
    localStorage.setItem('reqspace_theme', theme);
  }, [theme]);

  const toggleTheme = () => {
    setTheme(prev => (prev === 'dark' ? 'light' : 'dark'));
  };

  useEffect(() => {
    if (activeWorkspace) {
      import('../../db').then(({ db }) => {
        // The local read and the server fetch race; once the server has
        // answered, a late local read must not overwrite its fresher list.
        let serverAnswered = false;
        // Globals have their own fetch: it can answer before the environments list does.
        let globalAnswered = false;

        // Optimistic local load
        db.environments.where('workspaceId').equals(activeWorkspace._id).toArray().then(localEnvs => {
          if (serverAnswered) return;
          const globals = localEnvs.filter(e => e.isGlobal);
          const locals = localEnvs.filter(e => !e.isGlobal);
          if (globals.length > 0 && !globalAnswered) setGlobalEnvironment(globals[0]);
          setEnvironments(locals);
        });

        // Background server fetch. The global ("Globals (Common)") env lives
        // in its own table/endpoint, not mixed into the regular list.
        api.get(`/workspaces/${activeWorkspace._id}/environments`).then((res) => {
          serverAnswered = true;
          setEnvironments(res.data);
          restoreActiveEnvironment(activeWorkspace._id, res.data);
          db.environments.bulkPut(res.data.map((e: any) => ({ ...e, workspaceId: activeWorkspace._id })));
          // What the server no longer gives this user (deleted, or not shared with a limited member) leaves this device too.
          const keep = new Set(res.data.map((e: any) => e._id));
          void db.environments.where('workspaceId').equals(activeWorkspace._id).filter((e: any) => !e.isGlobal && !keep.has(e._id)).delete().catch(() => {});
        }).catch((err) => console.error('Failed to load environments', err));
        api.get(`/workspaces/${activeWorkspace._id}/global-environment`).then((res) => {
          globalAnswered = true;
          const global = { ...res.data, isGlobal: true };
          setGlobalEnvironment(global);
          db.environments.put({ ...global, workspaceId: activeWorkspace._id });
        }).catch(() => {});

        fetchUserProfileVariables();
      });
    }
  }, [activeWorkspace, setEnvironments, setGlobalEnvironment, fetchUserProfileVariables, restoreActiveEnvironment]);

  const { settings } = useSettingsStore();
  const searchBinding = settings.shortcuts?.search || DEFAULT_SHORTCUTS.search;

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const searchShortcut = settings.shortcuts?.search || 'ctrl+k';
      if (matchesShortcut(e, searchShortcut)) {
        e.preventDefault();
        setIsSearchModalOpen(true);
      }
    };
    window.addEventListener('keydown', handleKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', handleKeyDown, { capture: true });
  }, [settings.shortcuts]);

  return (
    <>
      <header data-testid="topbar" data-env-color={shownColor ?? ''} className={`min-h-[3rem] py-2 border-b border-border bg-surface flex flex-nowrap items-center justify-end px-2 sm:px-4 gap-x-1 sm:gap-x-2 lg:gap-x-3 min-w-0 ${onAdmin ? '' : envLine(barEnv)}`} aria-label="Application toolbar">
        {/* Mobile drawer toggle (replaces the old separate brand bar) */}
        <button
          onClick={onMenu}
          className="md:hidden mr-auto p-1.5 hover:bg-border rounded text-text-muted hover:text-text shrink-0 flex items-center justify-center min-w-10 min-h-10 pointer-coarse:min-w-11 pointer-coarse:min-h-11"
          aria-label={menuOpen ? 'Close navigation menu' : 'Open navigation menu'}
          aria-expanded={menuOpen}
          aria-controls="sidebar-nav"
        >
          {menuOpen ? <X className="w-5 h-5" aria-hidden="true" /> : <Menu className="w-5 h-5" aria-hidden="true" />}
        </button>
        {/* 768 to 999 px: the sidebar is an overlay, so this button shows it. */}
        <button
          onClick={onMenu}
          data-testid="sidebar-open"
          className="relative hidden md:max-[999px]:flex mr-auto p-1.5 hover:bg-border rounded text-text-muted hover:text-text shrink-0 items-center justify-center min-w-10 min-h-10 pointer-coarse:min-w-11 pointer-coarse:min-h-11"
          aria-label="Show sidebar"
          title="Show sidebar"
          aria-expanded={menuOpen}
          aria-controls="sidebar-nav"
        >
          <Menu className="w-5 h-5" aria-hidden="true" />
          {/* The workspace switcher is inside the drawer this button opens, so the button carries its dot. */}
          {hasInvites && <span data-testid="menu-invites-dot" className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-primary-strong" />}
        </button>

        {isGuest && (
          <div className="max-sm:hidden flex items-center gap-2 shrink-0">
            <button data-testid="header-signin" onClick={() => window.location.assign('/login')} className="px-3 h-8 pointer-coarse:h-11 rounded-md text-sm font-medium border border-border hover:bg-hover">Sign in</button>
            {canRegister && <button data-testid="header-save-account" onClick={() => window.location.assign('/register')} title="Create an account and move your work there" className="px-3 h-8 pointer-coarse:h-11 rounded-md text-sm font-medium bg-primary-strong text-white hover:bg-primary-strong-hover whitespace-nowrap">Save to account</button>}
          </div>
        )}

        {/* Theme Toggle Button */}
        <button
          onClick={toggleTheme}
          data-testid="theme-toggle"
          aria-pressed={theme === 'dark'}
          className="max-sm:hidden p-1.5 px-2 hover:bg-border rounded text-text-muted hover:text-text transition-colors shrink-0 flex items-center gap-1.5 text-sm max-sm:min-w-8 max-sm:min-h-8 pointer-coarse:min-w-11 pointer-coarse:min-h-11 justify-center"
          title="Switch between light and dark mode"
          aria-label="Switch between light and dark mode"
        >
          {theme === 'dark' ? <Sun className="w-4 h-4 text-warning" aria-hidden="true" /> : <Moon className="w-4 h-4 text-slate-600" aria-hidden="true" />}
          <span>{theme === 'dark' ? 'Light mode' : 'Dark mode'}</span>
        </button>

        {!onAdmin && (<>
        {/* Cookies Manager Button */}
        <button
          onClick={() => setIsCookieModalOpen(true)}
          className="max-sm:hidden p-1.5 hover:bg-border rounded text-text-muted hover:text-text transition-colors shrink-0 flex items-center gap-1 text-xs max-sm:min-w-8 max-sm:min-h-8 pointer-coarse:min-w-11 pointer-coarse:min-h-11 justify-center"
          title="Cookies"
          aria-label="Cookies"
        >
          <Cookie className="w-4 h-4" aria-hidden="true" />
          <span className="hidden lg:inline" aria-hidden="true">Cookies</span>
        </button>

        {/* Always-available download of the browser extension / desktop app (not shown inside the desktop app). */}
        {!(window as any).electron && (
          <button
            onClick={() => setShowDownloadModal(true, true)}
            className="max-sm:hidden p-1.5 hover:bg-border rounded text-text-muted hover:text-text transition-colors shrink-0 flex items-center gap-1 text-xs max-sm:min-w-8 max-sm:min-h-8 pointer-coarse:min-w-11 pointer-coarse:min-h-11 justify-center"
            title="Download desktop app / browser extension"
            aria-label="Get app: desktop app or browser extension"
            data-testid="get-app-btn"
          >
            <Download className="w-4 h-4" aria-hidden="true" />
            <span className="hidden lg:inline" aria-hidden="true">Get app</span>
          </button>
        )}

        <div className="hidden sm:block h-4 w-px bg-border my-auto mx-1" aria-hidden="true" />

        {/* Unified Environment Selector & Quick Look */}
        <AskPausedChip env={barEnv} />
        <div title="The environment your requests are sent with. To edit one, use Environments in the sidebar." className={`flex items-center gap-1 border rounded pl-1 sm:pl-2 relative min-w-0 flex-1 sm:flex-initial ${shownColor ? `ec-${shownColor} border-(--ec) bg-[color-mix(in_srgb,var(--ec)_12%,var(--color-background))]` : 'bg-surface border-border'}`} ref={eyeRef}>
          <EnvDot env={barEnv} testId="env-using-dot" />
          <label htmlFor="env-select" className="hidden lg:inline text-xs text-text-muted font-medium">Using</label>
          <Listbox
            id="env-select"
            data-testid="env-select"
            aria-label="Active environment"
            variant="bare"
            searchable
            sheetOnMobile
            className="text-sm min-w-0 w-full sm:w-auto sm:min-w-[9rem] max-w-[14rem] max-sm:min-h-8"
            value={activeEnvironmentId || ''}
            onChange={(v) => chooseEnvironment(v || null)}
            title={barEnv?.name}
            options={envOptions()}
            header="Send requests with"
            footer={[
              ...(canWriteEnvs ? [{ label: <span className="inline-flex items-center gap-1.5"><Plus size={14} aria-hidden="true" />New environment…</span>, testId: 'env-new', onSelect: requestNewEnvironment }] : []),
              { label: 'Edit environments…', testId: 'env-manage', onSelect: () => window.dispatchEvent(new Event('reqspace:open-environments')) },
            ]}
          />
          <AskShield env={barEnv} testId="env-asks" />

          <div className="h-4 w-px bg-border my-auto mx-0.5 sm:mx-1 shrink-0" aria-hidden="true" />

          <button
            className="p-1.5 hover:bg-border rounded-r text-text-muted hover:text-text transition-colors shrink-0 flex items-center gap-1 max-sm:min-w-8 max-sm:min-h-8 pointer-coarse:min-w-11 pointer-coarse:min-h-11 justify-center"
            title="Environment quick look & edit"
            aria-label="Environment quick look and edit"
            aria-expanded={isQuickLookOpen}
            aria-haspopup="dialog"
            onClick={() => setIsQuickLookOpen(!isQuickLookOpen)}
          >
            <Eye className="w-4 h-4" aria-hidden="true" />
          </button>

          {isQuickLookOpen && (() => {
            const activeEnv = environments.find(e => e._id === activeEnvironmentId);
            const { globalEnvironment } = useEnvironmentStore.getState();
            const activeVars = activeEnv?.variables.filter(v => v.enabled) || [];
            const globalVars = globalEnvironment?.variables.filter(v => v.enabled) || [];
            const shown = (v: { isSecret?: boolean; currentValue?: string; initialValue?: string }) =>
              v.isSecret && !canWriteEnvs && !v.currentValue && !v.initialValue ? 'Hidden from viewers'
                : v.isSecret && !revealSecrets ? '••••••••' : (v.currentValue || v.initialValue);
            const anySecret = [...activeVars, ...globalVars].some(v => v.isSecret);

            return (
              <div
                className="fixed left-2 right-2 top-14 sm:absolute sm:left-auto sm:right-0 sm:top-full sm:mt-2 z-50 sm:w-80 bg-background border border-border rounded-lg shadow-2xl text-xs"
                role="dialog"
                aria-label="Environment variables quick look"
                aria-modal="false"
              >
                <div className="p-3 border-b border-border font-semibold text-text flex justify-between items-center">
                  <span>Environment variables</span>
                  <div className="flex items-center gap-1">
                    {anySecret && (
                      <button
                        onClick={() => setRevealSecrets(r => !r)}
                        className="hit pointer-fine:max-sm:min-w-8 pointer-fine:max-sm:min-h-8 text-text-muted hover:text-text"
                        title={revealSecrets ? 'Hide secret values' : 'Show secret values'}
                        aria-label={revealSecrets ? 'Hide secret values' : 'Show secret values'}
                        aria-pressed={revealSecrets}
                      >
                        {revealSecrets ? <EyeOff className="w-3.5 h-3.5" aria-hidden="true" /> : <Eye className="w-3.5 h-3.5" aria-hidden="true" />}
                      </button>
                    )}
                    <button onClick={() => setIsQuickLookOpen(false)} className="hit pointer-fine:max-sm:min-w-8 pointer-fine:max-sm:min-h-8 text-text-muted hover:text-text" aria-label="Close environment quick look">
                      <X className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>

                <div className="max-h-64 overflow-y-auto">
                  {/* Active Environment Variables */}
                  <div className="p-3">
                    <div className="flex justify-between items-center mb-2">
                      <h4 dir="auto" className="text-text-muted uppercase font-bold text-2xs tracking-wider truncate">{activeEnv?.name || 'No environment'}</h4>
                      <button
                        onClick={() => {
                          openEnvironmentTab(activeEnv?._id || 'global', activeEnv?.name || 'Global');
                          setIsQuickLookOpen(false);
                        }}
                        className="text-primary-strong dark:text-primary hover:underline text-2xs flex items-center gap-1 pointer-coarse:min-h-11 max-sm:min-h-8 px-1"
                        aria-label={`Edit ${activeEnv?.name || 'environment'} variables`}
                      >
                        <SlidersHorizontal className="w-3 h-3" aria-hidden="true" /> Edit
                      </button>
                    </div>
                    {activeVars.length === 0 ? (
                      <div className="text-text-muted italic">No variables</div>
                    ) : (
                      <div className="space-y-1.5">
                        {activeVars.map(v => (
                          <QuickVarRow key={v.key} v={v} shown={shown(v)} hidden={!!v.isSecret && !revealSecrets} canWrite={!!activeEnv && canWrite}
                            onSave={val => saveVar(activeEnv!, v.key, val)} />
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Global Environment Variables */}
                  <div className="p-3 border-t border-border">
                    <div className="flex justify-between items-center mb-2">
                      <h4 className="text-text-muted uppercase font-bold text-2xs tracking-wider">Global</h4>
                      <button
                        onClick={() => {
                          openEnvironmentTab('global', 'Global');
                          setIsQuickLookOpen(false);
                        }}
                        className="text-primary-strong dark:text-primary hover:underline text-2xs flex items-center gap-1 pointer-coarse:min-h-11 max-sm:min-h-8 px-1"
                        aria-label="Edit global variables"
                      >
                        <Settings className="w-3 h-3" aria-hidden="true" /> Edit globals
                      </button>
                    </div>
                    {globalVars.length === 0 ? (
                      <div className="text-text-muted italic">No global variables</div>
                    ) : (
                      <div className="space-y-1.5">
                        {globalVars.map(v => (
                          <QuickVarRow key={v.key} v={v} shown={shown(v)} hidden={!!v.isSecret && !revealSecrets} canWrite={canWrite}
                            onSave={val => saveVar(globalEnvironment!, v.key, val)} />
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })()}
        </div>
        <WatchToggle />
        </>)}

        <div className="hidden sm:block h-4 w-px bg-border my-auto mx-1" aria-hidden="true" />

        {/* Action Buttons */}
        <div className="flex items-center gap-1 shrink-0">
          <button
            className="p-1.5 hover:bg-border rounded text-text-muted hover:text-text flex items-center max-sm:min-w-8 max-sm:min-h-8 pointer-coarse:min-w-11 pointer-coarse:min-h-11 justify-center"
            data-testid="search-btn"
            title="Search requests"
            aria-label="Search requests"
            aria-keyshortcuts={ariaKeys(searchBinding)}
            onClick={() => setIsSearchModalOpen(true)}
          >
            <Search className="w-5 h-5" aria-hidden="true" />
          </button>
          <button
            data-testid="settings-btn"
            className="p-1.5 hover:bg-border rounded text-text-muted hover:text-text flex items-center max-sm:min-w-8 max-sm:min-h-8 pointer-coarse:min-w-11 pointer-coarse:min-h-11 justify-center"
            title="General settings"
            aria-label="Open general settings"
            onClick={() => setIsSettingsModalOpen(true)}
          >
            <Settings className="w-5 h-5" aria-hidden="true" />
          </button>
          <div className="relative sm:hidden">
            <button
              className="p-1.5 hover:bg-border rounded text-text-muted hover:text-text flex items-center min-w-8 min-h-8 justify-center pointer-coarse:min-w-11 pointer-coarse:min-h-11"
              data-testid="more-actions"
              title="More actions"
              aria-label="More actions"
              aria-haspopup="menu"
              aria-expanded={!!moreMenu}
              onClick={(e) => { const anchor = e.currentTarget; setMoreMenu((o) => (o ? null : anchor)); }}
            >
              <MoreHorizontal className="w-5 h-5" aria-hidden="true" />
            </button>
            {moreMenu && (
              <ActionsMenu at={moreMenu} label="More actions" alignRight onClose={() => setMoreMenu(null)} items={[
                ...(isGuest ? [{ label: 'Sign in', testId: 'header-signin-phone', onClick: () => window.location.assign('/login') }, ...(canRegister ? [{ label: 'Save to account', testId: 'menu-save-account', onClick: () => window.location.assign('/register') }] : [])] : []),
                { label: `Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`, icon: theme === 'dark' ? <Sun className="w-4 h-4" aria-hidden="true" /> : <Moon className="w-4 h-4" aria-hidden="true" />, onClick: toggleTheme },
                ...(onAdmin ? [] : [{ label: 'Watch variables', testId: 'menu-watch', icon: <PanelRight className="w-4 h-4" aria-hidden="true" />, onClick: () => useWatchStore.getState().setOpen(true) }]),
                { label: 'Cookies…', icon: <Cookie className="w-4 h-4" aria-hidden="true" />, onClick: () => setIsCookieModalOpen(true) },
                ...((window as any).electron ? [] : [{ label: 'Get app…', icon: <Download className="w-4 h-4" aria-hidden="true" />, onClick: () => setShowDownloadModal(true, true) }]),
                { label: "What's new…", testId: 'menu-whats-new', separator: true, icon: <Sparkles className="w-4 h-4" aria-hidden="true" />, onClick: openWhatsNew },
              ]} />
            )}
          </div>
        </div>
      </header>
      
      <CookieManagerModal isOpen={isCookieModalOpen} onClose={() => setIsCookieModalOpen(false)} />

      {isSettingsModalOpen && <GlobalSettingsModal initialTab={settingsTab} onClose={() => { setIsSettingsModalOpen(false); setSettingsTab('general'); }} />}
      {isSearchModalOpen && <GlobalSearchModal onClose={() => setIsSearchModalOpen(false)} />}
    </>
  );
}
