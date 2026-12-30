import { LockPanel } from './GuestLock';
import { ConnectionRow } from './ConnectionRow';
import { LocalDataPanel } from './LocalDataPanel';
import { useLocalMove } from '../../utils/localMove';
import { useIsGuest } from '../../utils/guestMode';
import { ASK_SAVE_KEY, askSave } from '../request/FileField';
import { DialogPanel } from '../ui/Dialog';
import { Tabs } from '../ui/Tabs';
import { useEscape } from '../../hooks/useEscape';
import { ModalOverlay } from './ModalOverlay';
import { X, Trash2, Plus, Sparkles } from 'lucide-react';
import { useDesktopVersion, openWhatsNew } from './WhatsNew';
import { FilePicker } from './FilePicker';
import { MySharedLinksTab } from '../workspace/MySharedLinksTab';
import { useSettingsStore, isValidProxyUrl, proxyModeOf, getMaxOpenTabs, DEFAULT_MAX_OPEN_TABS } from '../../store/settingsStore';
import { useRequestStore } from '../../store/requestStore';
import { isExtensionInstalled } from '../../transport';
import { DEFAULT_SHORTCUTS, NOT_SET, SHORTCUT_LABELS, validateShortcut, shortcutFromEvent, setShortcutRecording, formatShortcut } from '../../utils/shortcuts';
import type { ShortcutName } from '../../utils/shortcuts';
import { useState, useEffect, useRef } from 'react';
import { ConfirmModal } from './ConfirmModal';
import { SAVE_TOKEN_FIRST, AccessTokensTab } from './AccessTokensTab';
import api from '../../api/axios';
import { useAuthStore } from '../../store/authStore';
import { useToastStore } from '../../store/toastStore';

// mTLS certificates and the local proxy can only be applied by a transport that
// controls the connection; a plain browser fetch() cannot (P3.3, P4.10).
const isPureBrowser = () => !(window as any).electron && !isExtensionInstalled();


/** TABS-LIMIT: "Maximum open tabs" (5-50). Lowering it closes nothing; the next open asks. */
function MaxOpenTabsField() {
  const { settings, updateSettings } = useSettingsStore();
  const saved = settings.maxOpenTabs ?? DEFAULT_MAX_OPEN_TABS;
  const [draft, setDraft] = useState(String(saved));
  useEffect(() => { setDraft(String(saved)); }, [saved]);
  const openTabs = useRequestStore((s) => s.tabs.length);
  const n = Number(draft);
  const valid = /^\d+$/.test(draft.trim()) && n >= 5 && n <= 50;
  const limit = getMaxOpenTabs();
  return (
    <div>
      <div className="flex items-center justify-between gap-6">
        <div>
          <label htmlFor="maxOpenTabs" className="text-sm font-medium block">Maximum open tabs</label>
          <p className="text-xs text-text-muted">Opening one more tab closes the least recently used tab without unsaved changes. Unsaved tabs are never closed without asking.</p>
        </div>
        <input
          type="number" id="maxOpenTabs" data-testid="max-open-tabs-input" min={5} max={50} step={1}
          aria-invalid={!valid}
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value);
            const v = Number(e.target.value);
            if (/^\d+$/.test(e.target.value.trim()) && v >= 5 && v <= 50 && v !== saved) updateSettings({ maxOpenTabs: v });
          }}
          onBlur={() => { if (!valid) setDraft(String(saved)); }}
          className={`w-20 px-2 py-1 bg-background border rounded text-sm outline-none focus:border-focus focus-visible:ring-2 focus-visible:ring-focus ${valid ? 'border-border' : 'border-danger'}`}
        />
      </div>
      {!valid && <p role="alert" className="text-xs text-danger mt-1">Enter a whole number from 5 to 50.</p>}
      {valid && openTabs > limit && (
        <p data-testid="max-open-tabs-hint" className="text-xs text-warning mt-1">
          You have {openTabs} tabs open. Nothing is closed now; the next tab you open closes the {openTabs - limit + 1} least recently used ones.
        </p>
      )}
    </div>
  );
}

/** A button that records the next key press; typing a combination as text is gone (UX-N1). */
function ShortcutField({ name }: { name: ShortcutName }) {
  const { settings, updateSettings } = useSettingsStore();
  const saved = settings.shortcuts?.[name] || DEFAULT_SHORTCUTS[name];
  const [recording, setRecording] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [held, setHeld] = useState('');
  const [justSaved, setJustSaved] = useState(false);

  useEffect(() => {
    if (!recording) return;
    setShortcutRecording(true);
    return () => setShortcutRecording(false);
  }, [recording]);
  useEffect(() => {
    if (!justSaved) return;
    const timer = setTimeout(() => setJustSaved(false), 2000);
    return () => clearTimeout(timer);
  }, [justSaved]);

  const stop = () => { setRecording(false); setError(null); setHeld(''); };
  const save = (value: string) => {
    updateSettings({ shortcuts: { ...DEFAULT_SHORTCUTS, ...settings.shortcuts, [name]: value } });
    stop();
    setJustSaved(true);
  };
  /** The modifiers that are down, written as the shortcut will read. */
  const heldText = (e: React.KeyboardEvent) => {
    const mods = [(e.ctrlKey || e.metaKey) && 'ctrl', e.altKey && 'alt', e.shiftKey && 'shift'].filter(Boolean).join('+');
    return mods ? `${formatShortcut(`${mods}+…`)}` : '';
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!recording || e.key === 'Tab') return; // Tab moves on, and leaving the field cancels
    e.preventDefault(); // neither the browser's own action nor the dialog's Escape
    e.stopPropagation();
    if (e.key === 'Escape') { stop(); return; }
    const plain = !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;
    if (plain && (e.key === 'Backspace' || e.key === 'Delete')) { save(NOT_SET); return; }
    const value = shortcutFromEvent(e.nativeEvent);
    if (!value) { setHeld(heldText(e)); return; }
    setHeld('');
    const why = validateShortcut(value, name, settings.shortcuts || {});
    if (why) setError(why); else save(value);
  };

  return (
    <div>
      <div className="flex items-center justify-between gap-3">
        <span id={`shortcut-${name}-name`} className="text-sm font-medium">{SHORTCUT_LABELS[name]}</span>
        <span className="flex items-center gap-2">
          <span role="status" className="text-xs text-success">{justSaved ? 'Saved' : ''}</span>
          <button
            type="button"
            data-testid={`shortcut-${name}-input`}
            aria-labelledby={`shortcut-${name}-name shortcut-${name}-value`}
            aria-describedby={error ? `shortcut-${name}-why` : undefined}
            onClick={(e) => { e.currentTarget.focus(); setRecording(true); }}
            onKeyDown={onKeyDown}
            onKeyUp={(e) => { if (recording) { e.preventDefault(); setHeld(heldText(e)); } }}
            onBlur={stop}
            className={`min-w-36 h-8 px-2 border rounded bg-background text-sm text-center focus-visible:ring-2 focus-visible:ring-focus ${error ? 'border-danger' : recording ? 'border-primary' : 'border-border'}`}
          >
            <span id={`shortcut-${name}-value`} data-testid={`shortcut-${name}-label`} className={recording || saved === NOT_SET ? 'text-text-muted' : ''}>
              {recording ? held || 'Press the new keys…' : formatShortcut(saved)}
            </span>
          </button>
        </span>
      </div>
      {error && <p id={`shortcut-${name}-why`} role="alert" data-testid={`shortcut-${name}-error`} className="text-xs text-danger mt-1">{error}</p>}
    </div>
  );
}

function ClientCertificatesManager() {
  const user = useAuthStore(state => state.user);
  const setUser = useAuthStore(state => state.setUser);
  const [certs, setCerts] = useState<any[]>(user?.clientCertificates || []);
  const [isAdding, setIsAdding] = useState(false);
  const [hostname, setHostname] = useState('');
  const [cert, setCert] = useState('');
  const [key, setKey] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [error, setError] = useState('');
  const [toDelete, setToDelete] = useState<any>(null);

  const handleAdd = async () => {
    if (!hostname || !cert || !key) {
      setError('Host, certificate and key are required.');
      return;
    }
    setError('');
    try {
      const res = await api.post('/auth/certificates', { hostname, cert, key, passphrase });
      setCerts(res.data);
      setUser({ ...user!, clientCertificates: res.data });
      (window as any).electron?.certificatesChanged?.();
      setIsAdding(false);
      setHostname(''); setCert(''); setKey(''); setPassphrase('');
    } catch (err: any) {
      const message = err.response?.data?.message || 'Failed to add certificate';
      setError(message);
      useToastStore.getState().addToast('error', message);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      const res = await api.delete(`/auth/certificates/${id}`);
      setCerts(res.data);
      setUser({ ...user!, clientCertificates: res.data });
      (window as any).electron?.certificatesChanged?.();
    } catch (err: any) {
      useToastStore.getState().addToast('error', err.response?.data?.message || 'Failed to delete certificate');
    }
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>, setter: (v: string) => void) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => setter(ev.target?.result as string);
    reader.readAsText(file);
  };

  return (
    <div className="space-y-4">
      {certs.map(c => (
        <div key={c._id} data-testid="cert-row" className="flex items-center justify-between bg-surface p-3 border border-border rounded">
          <div>
            <div data-testid="cert-hostname" className="font-mono text-sm text-info">{c.hostname}</div>
            <div className="text-xs text-text-muted mt-1">Added: {new Date(c.createdAt).toLocaleDateString()}</div>
          </div>
          <button data-testid="cert-delete-btn" onClick={() => setToDelete(c)} aria-label={`Delete certificate for ${c.hostname}`} className="p-2 text-danger hover:bg-danger-subtle rounded" title="Delete certificate">
            <Trash2 size={16} />
          </button>
        </div>
      ))}

      {toDelete && (
        <ConfirmModal
          title="Delete certificate"
          message={<>Delete the certificate for <bdi className="font-semibold text-text">{toDelete.hostname}</bdi>? Requests to this host will be sent without it.</>}
          confirmLabel="Delete"
          onConfirm={() => { setToDelete(null); void handleDelete(toDelete._id); }}
          onCancel={() => setToDelete(null)}
        />
      )}

      {certs.length === 0 && !isAdding && (
        <div className="text-xs text-text-muted italic">No client certificates configured.</div>
      )}

      {isAdding ? (
        <div className="bg-background border border-border p-4 rounded space-y-3">
          {error && <div role="alert" className="text-danger text-xs">{error}</div>}
          <div>
            <label htmlFor="cert-hostname" className="block text-xs mb-1">Hostname (supports wildcards, e.g. *.example.com)</label>
            <input id="cert-hostname" autoComplete="off" type="text" data-testid="cert-hostname-input" value={hostname} onChange={e => setHostname(e.target.value)} placeholder="api.company.local" className="w-full bg-surface border border-border p-1.5 rounded text-sm font-mono" />
          </div>
          <div className="flex gap-2">
            <div className="flex-1">
              <label htmlFor="cert-pem" className="block text-xs mb-1">Certificate (.pem / .crt)</label>
                <FilePicker id="cert-cert-file" testId="cert-cert-file" accept=".pem,.crt" label="Upload certificate file" onChange={e => handleFileUpload(e, setCert)} />
              <textarea id="cert-pem" data-testid="cert-cert-input" value={cert} onChange={e => setCert(e.target.value)} placeholder="-----BEGIN CERTIFICATE-----…" className="w-full h-20 bg-surface border border-border p-1.5 rounded text-2xs font-mono resize-none" />
            </div>
            <div className="flex-1">
              <label htmlFor="cert-key" className="block text-xs mb-1">Private key (.key)</label>
                <FilePicker id="cert-key-file" testId="cert-key-file" accept=".pem,.key" label="Upload private key file" onChange={e => handleFileUpload(e, setKey)} />
              <textarea id="cert-key" data-testid="cert-key-input" value={key} onChange={e => setKey(e.target.value)} placeholder="-----BEGIN PRIVATE KEY-----…" className="w-full h-20 bg-surface border border-border p-1.5 rounded text-2xs font-mono resize-none" />
            </div>
          </div>
          <div>
            <label htmlFor="cert-passphrase" className="block text-xs mb-1">Passphrase (Optional)</label>
            <input id="cert-passphrase" type="password" data-testid="cert-passphrase-input" value={passphrase} onChange={e => setPassphrase(e.target.value)} className="w-full bg-surface border border-border p-1.5 rounded text-sm" />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button onClick={() => setIsAdding(false)} className="px-3 py-1 text-xs hover:bg-hover rounded">Cancel</button>
            <button data-testid="cert-save-btn" onClick={handleAdd} className="px-3 py-1 text-xs bg-primary-strong hover:bg-primary-strong-hover text-white rounded font-medium">Save certificate</button>
          </div>
        </div>
      ) : (
        <button data-testid="cert-add-btn" onClick={() => setIsAdding(true)} className="flex items-center gap-1 text-sm text-primary-strong dark:text-primary hover:underline font-medium">
          <Plus size={16} /> Add certificate
        </button>
      )}
    </div>
  );
}

export default function GlobalSettingsModal({ onClose, initialTab = 'general' }: { onClose: () => void; initialTab?: 'general' | 'shared' | 'local' | 'tokens' }) {
  const desktopVer = useDesktopVersion();
  const [askFile, setAskFile] = useState(askSave);
  // While a new access token value is on screen it can't be closed away: it is shown only once.
  const [tokenShown, setTokenShown] = useState(false);
  useEscape(() => { if (!tokenShown) onClose(); });
  const { settings, updateSettings, savedAt } = useSettingsStore();
  const [justSaved, setJustSaved] = useState(false);
  // Only saves made while the dialog is open.
  const openedAt = useRef(savedAt);
  useEffect(() => {
    if (savedAt === openedAt.current) return;
    setJustSaved(true);
    const timer = setTimeout(() => setJustSaved(false), 2000);
    return () => clearTimeout(timer);
  }, [savedAt]);
  // Super admins can't use access tokens (server rejects them), so they get no tab.
  const canUseTokens = !useAuthStore(state => state.user?.isSuperAdmin);
  const isGuest = useIsGuest();
  // A signed-in user keeps this tab while anything made without an account is still in the browser.
  const hasLocalData = useLocalMove((s) => s.hasData);
  const showLocal = isGuest || hasLocalData;
  type SettingsTab = 'general' | 'local' | 'tokens' | 'shared';
  const [tab, setTab] = useState<SettingsTab>((initialTab === 'local' && !showLocal) || (initialTab === 'tokens' && !canUseTokens) ? 'general' : initialTab);
  const tabs: SettingsTab[] = [...(canUseTokens ? ['general', 'tokens', 'shared'] : ['general', 'shared']) as SettingsTab[]];
  if (showLocal) tabs.splice(1, 0, 'local');
  const TAB_LABEL: Record<SettingsTab, string> = { general: 'General', local: 'Local data', tokens: 'Access tokens', shared: 'My public links' };
  const proxyMode = proxyModeOf(settings);
  const proxyUrlInvalid = proxyMode === 'custom' && !isValidProxyUrl(settings.proxyUrl || '');

  return (
    <ModalOverlay role="dialog" aria-modal="true" aria-label="Global settings">
      <DialogPanel className="max-w-[560px] h-[min(640px,90dvh)]">
        <div className="flex items-center justify-between p-4 border-b border-border bg-surface">
          <h2 className="text-lg font-bold">Global settings</h2>
          <button data-testid="global-settings-close-btn" onClick={onClose} disabled={tokenShown} title={tokenShown ? SAVE_TOKEN_FIRST : undefined} aria-label="Close" className="p-1 pointer-coarse:p-2 hover:bg-hover rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"><X className="w-5 h-5" aria-hidden="true" /></button>
        </div>

        <Tabs ariaLabel="Settings sections" value={tab} onChange={(id) => setTab(id as SettingsTab)} className="px-4"
          items={tabs.map(t => ({ id: t, domId: `settings-tab-${t}`, controls: `settings-panel-${t}`, testId: `settings-tab-${t}`, label: TAB_LABEL[t], disabled: tokenShown && tab !== t }))} />

        {!canUseTokens && <p data-testid="tokens-superadmin-note" className="px-4 pt-2 text-xs text-text-muted">Super admin accounts cannot use access tokens. Sign in with a regular account to use them.</p>}

        {tab === 'local' && (
          <div role="tabpanel" id="settings-panel-local" aria-labelledby="settings-tab-local" className="flex-1 overflow-y-auto p-6">
            <LocalDataPanel />
          </div>
        )}

        {tab === 'shared' && (
          <div role="tabpanel" id="settings-panel-shared" aria-labelledby="settings-tab-shared" className="flex-1 overflow-y-auto p-6">
            {isGuest ? <LockPanel feature="links" /> : <MySharedLinksTab />}
          </div>
        )}

        {canUseTokens && tab === 'tokens' && (
          <div role="tabpanel" id="settings-panel-tokens" aria-labelledby="settings-tab-tokens" className="flex-1 overflow-y-auto p-6">
            {isGuest ? <LockPanel feature="tokens" /> : <AccessTokensTab onReveal={setTokenShown} />}
          </div>
        )}

        {tab === 'general' && (
        <div role="tabpanel" id="settings-panel-general" aria-labelledby="settings-tab-general" className="flex-1 overflow-y-auto p-6 space-y-6">
          <div className="sticky -top-6 z-10 -mt-2 py-1 bg-background flex items-center justify-between gap-2 text-xs">
            <p className="text-text-muted">Changes are saved automatically.</p>
            <span role="status" data-testid="settings-saved" className="text-success">{justSaved ? 'Saved' : ''}</span>
          </div>
          
          <div>
            <h3 className="font-semibold mb-3">Request configuration</h3>
            <div className="space-y-3 bg-surface p-4 rounded border border-border">
              <div className="flex items-center justify-between gap-6">
                <div>
                  <label htmlFor="followRedirects" className="text-sm font-medium block">Follow redirects</label>
                  <p className="text-xs text-text-muted">Automatically follow HTTP 3xx responses.</p>
                </div>
                <input
                  type="checkbox" role="switch" className="ui-switch"
                  id="followRedirects"
                  checked={settings.followRedirects}
                  onChange={(e) => updateSettings({ followRedirects: e.target.checked })}
                />
              </div>
              
              <div className="flex items-center justify-between gap-6">
                <div>
                  <label htmlFor="verifySsl" className="text-sm font-medium block">Verify SSL certificates</label>
                  <p className="text-xs text-text-muted">Reject unauthorized TLS certificates.</p>
                  {!settings.verifySsl && <p data-testid="ssl-warning" className="text-xs text-warning mt-1">Off: certificates are not checked. Use only for servers you trust.</p>}
                </div>
                <input
                  type="checkbox" role="switch" className="ui-switch"
                  id="verifySsl" data-testid="set-ssl"
                  checked={settings.verifySsl}
                  onChange={(e) => updateSettings({ verifySsl: e.target.checked })}
                />
              </div>

              <div className="flex items-center justify-between gap-6">
                <div>
                  <label htmlFor="encodeUrl" className="text-sm font-medium block">Encode URL automatically</label>
                  <p className="text-xs text-text-muted">Percent-encode spaces and other characters a URL cannot carry. Off sends the URL as typed, as far as the transport allows.</p>
                </div>
                <input
                  type="checkbox" role="switch" className="ui-switch"
                  id="encodeUrl"
                  checked={settings.encodeUrl !== false}
                  onChange={(e) => updateSettings({ encodeUrl: e.target.checked })}
                />
              </div>

              <div className="flex items-center justify-between gap-6">
                <div>
                  <label htmlFor="sendCookies" className="text-sm font-medium block">Send cookies automatically</label>
                  <p className="text-xs text-text-muted">Attach matching cookies from stored cookies to outgoing requests.</p>
                  {isPureBrowser() && (
                    <p data-testid="cookies-browser-warning" className="text-xs text-warning">A plain browser can't send stored cookies or read Set-Cookie. This needs the desktop app or the browser extension.</p>
                  )}
                </div>
                <input
                  type="checkbox" role="switch" className="ui-switch"
                  id="sendCookies"
                  checked={settings.sendCookies === true}
                  onChange={(e) => updateSettings({ sendCookies: e.target.checked })}
                />
              </div>

              <div className="flex items-center justify-between gap-6">
                <div>
                  <label htmlFor="saveHistory" className="text-sm font-medium block">Save request history</label>
                  <p className="text-xs text-text-muted">
                    {settings.saveHistory !== false
                      ? 'Sent requests are recorded in the History panel.'
                      : 'Off: new requests are not recorded in History (existing entries are kept).'}
                  </p>
                </div>
                <input
                  type="checkbox" role="switch" className="ui-switch"
                  id="saveHistory"
                  checked={settings.saveHistory !== false}
                  onChange={(e) => updateSettings({ saveHistory: e.target.checked })}
                />
              </div>

              <div className="flex items-center justify-between gap-6">
                <div>
                  <label htmlFor="askSaveFileAsVar" className="text-sm font-medium block">Ask “Save this file as a variable too?” after I pick a file</label>
                  <p className="text-xs text-text-muted">Kept in this browser only.</p>
                </div>
                <input
                  type="checkbox" role="switch" className="ui-switch"
                  id="askSaveFileAsVar" data-testid="settings-ask-save"
                  checked={askFile}
                  onChange={(e) => { localStorage.setItem(ASK_SAVE_KEY, e.target.checked ? '1' : '0'); setAskFile(e.target.checked); }}
                />
              </div>

              <div className="flex items-center justify-between gap-6">
                <div>
                  <label htmlFor="validateResponses" className="text-sm font-medium block">Validate responses against the WSDL</label>
                  <p className="text-xs text-text-muted">After every send of a request imported from a WSDL, check the response. To override it for one request, use “Validate every response” in its Body tab.</p>
                </div>
                <input
                  type="checkbox" role="switch" className="ui-switch"
                  id="validateResponses"
                  data-testid="global-validate-responses"
                  checked={settings.validateResponses === true}
                  onChange={(e) => updateSettings({ validateResponses: e.target.checked })}
                />
              </div>

              <div className="flex items-center justify-between gap-6">
                <div>
                  <label htmlFor="requestTimeout" className="text-sm font-medium block">Request timeout (ms)</label>
                  <p className="text-xs text-text-muted">Leave empty to wait for the server as long as it takes.</p>
                </div>
                <input
                  type="number"
                  id="requestTimeout"
                  data-testid="set-timeout"
                  placeholder="No timeout"
                  min={0}
                  max={3600000}
                  step={1000}
                  value={settings.timeout || ''}
                  onChange={(e) => updateSettings({ timeout: Math.max(0, parseInt(e.target.value, 10) || 0) })}
                  className="w-28 px-2 py-1 bg-background border border-border rounded text-sm outline-none focus:border-focus focus-visible:ring-2 focus-visible:ring-focus"
                />
              </div>

              

              <div className="pt-4 mt-4 border-t border-border">
                <h3 className="font-semibold mb-3">Client certificates (mTLS)</h3>
                {/* Only the desktop app can present a certificate; a browser (with or without the extension) can't */}
                {isGuest ? <LockPanel feature="certs" /> : (window as any).electron ? (
                  <>
                    <p className="text-xs text-text-muted mb-4">Sent over HTTPS to the hostname they are added for.</p>
                    <ClientCertificatesManager />
                  </>
                ) : (
                  <p data-testid="cert-desktop-only" className="text-xs text-text-muted">Needs the desktop app: a web browser, with or without the extension, cannot attach a client certificate to a request.</p>
                )}
              </div>
            </div>
          </div>

          <div>
            <h3 className="font-semibold mb-3">Tabs</h3>
            <div className="bg-surface p-4 rounded border border-border">
              <MaxOpenTabsField />
            </div>
          </div>

          <div>
            <h3 className="font-semibold mb-3">Body editor</h3>
            <div className="bg-surface p-4 rounded border border-border">
              <div className="flex items-center justify-between gap-6">
                <div>
                  <label htmlFor="quoteTextVariables" className="text-sm font-medium block">Add quotes around text variables in JSON</label>
                  <p className="text-xs text-text-muted">When you pick a variable whose value is text, it goes in as “{'{{name}}'}”. Numbers, true/false and names that are not set stay without quotes.</p>
                </div>
                <input
                  type="checkbox" role="switch" className="ui-switch"
                  id="quoteTextVariables"
                  data-testid="global-quote-text-variables"
                  checked={settings.quoteTextVariables !== false}
                  onChange={(e) => updateSettings({ quoteTextVariables: e.target.checked })}
                />
              </div>
            </div>
          </div>

          <div>
            <h3 className="font-semibold mb-3">Keyboard shortcuts</h3>
            <div className="space-y-3 bg-surface p-4 rounded border border-border">
              <ShortcutField name="search" />
              <ShortcutField name="save" />
              <ShortcutField name="send" />
              <ShortcutField name="validate" />
              <ShortcutField name="validateResponse" />
              <ShortcutField name="addTest" />
              <ShortcutField name="saveSnapshot" />
              <ShortcutField name="objectToJson" />
              <ShortcutField name="moveTabLeft" />
              <ShortcutField name="moveTabRight" />
              <ShortcutField name="newTab" />
              <ShortcutField name="closeTab" />
              <ShortcutField name="nextTab" />
              <ShortcutField name="prevTab" />
              <div className="flex items-center justify-between pt-1">
                <p className="text-xs text-text-muted">Click a shortcut, then press the new keys. Esc cancels, Backspace removes the shortcut.</p>
                <button
                  type="button"
                  data-testid="shortcuts-reset-btn"
                  onClick={() => { updateSettings({ shortcuts: { ...DEFAULT_SHORTCUTS } }); useToastStore.getState().addToast('success', 'Shortcuts are back to default'); }}
                  className="px-2 py-1 text-xs border border-border rounded hover:bg-hover whitespace-nowrap"
                >Reset to default</button>
              </div>
            </div>
          </div>

          <div>
            <h3 className="font-semibold mb-1">Proxy</h3>
            <p data-testid="proxy-where" className="text-xs text-text-muted mb-2">{isGuest ? 'Saved in this browser only.' : 'Saved in your account and used on your other devices too. Other people are not affected.'}</p>
            <div className="space-y-3 bg-surface p-4 rounded border border-border">
              <div>
                <label htmlFor="proxyMode" className="block text-xs font-medium mb-1">Proxy</label>
                <select
                  id="proxyMode"
                  data-testid="proxy-mode-select"
                  value={proxyMode}
                  onChange={(e) => { const mode = e.target.value as 'none' | 'system' | 'custom'; updateSettings({ proxyMode: mode, proxyEnabled: mode !== 'none' }); }}
                  className="w-full p-2 border border-border rounded bg-background text-sm"
                >
                  <option value="none">No proxy</option>
                  <option value="system">Use system proxy</option>
                  <option value="custom">Custom proxy</option>
                </select>
              </div>

              {proxyMode !== 'none' && (
                <>
                  {proxyMode === 'custom' && (<div>
                    <label htmlFor="proxyUrl" className="block text-xs font-medium mb-1">Proxy URL (e.g. http://127.0.0.1:8080)</label>
                    <input
                      id="proxyUrl"
                      data-testid="proxy-url-input"
                      type="text"
                      value={settings.proxyUrl}
                      onChange={(e) => updateSettings({ proxyUrl: e.target.value })}
                      placeholder="http://127.0.0.1:8080"
                      className={`w-full p-2 border rounded bg-background text-sm ${proxyUrlInvalid ? 'border-danger' : 'border-border'}`}
                    />
                    {proxyUrlInvalid && (
                      <p role="alert" data-testid="proxy-url-error" className="text-xs text-danger mt-1">Enter a full proxy URL such as http://127.0.0.1:8080 - the proxy will not be used until it is valid.</p>
                    )}
                  </div>)}

                  <div>
                    <label htmlFor="proxyScope" className="block text-xs font-medium mb-1">Use the proxy for</label>
                    <select
                      id="proxyScope"
                      data-testid="proxy-scope-select"
                      value={settings.proxyScope === 'domains' ? 'domains' : 'all'}
                      onChange={(e) => updateSettings({ proxyScope: e.target.value as 'all' | 'domains' })}
                      className="w-full p-2 border border-border rounded bg-background text-sm"
                    >
                      <option value="all">All requests</option>
                      <option value="domains">Only these domains</option>
                    </select>
                    {settings.proxyScope === 'domains' && (
                      <input
                        data-testid="proxy-domains-input"
                        type="text"
                        aria-label="Domains that use the proxy"
                        value={settings.proxyDomains || ''}
                        onChange={(e) => updateSettings({ proxyDomains: e.target.value })}
                        placeholder="api.example.com, *.corp.com"
                        className="w-full p-2 mt-2 border border-border rounded bg-background text-sm"
                      />
                    )}
                  </div>

                  <div>
                    <label htmlFor="noProxy" className="block text-xs font-medium mb-1">No proxy (comma-separated hosts that bypass the proxy)</label>
                    <input
                      id="noProxy"
                      data-testid="proxy-noproxy-input"
                      type="text"
                      value={settings.noProxy || ''}
                      onChange={(e) => updateSettings({ noProxy: e.target.value })}
                      placeholder="localhost, 127.0.0.1, *.internal"
                      className="w-full p-2 border border-border rounded bg-background text-sm"
                    />
                  </div>
                  {proxyMode === 'system' && !isPureBrowser() && (
                    <p data-testid="proxy-system-note" className="text-xs text-text-muted">The proxy configured in your operating system is used. Nothing to enter here unless it asks for a sign-in.</p>
                  )}
                  {proxyMode === 'custom' && isPureBrowser() && (
                    <p data-testid="proxy-browser-warning" className="text-xs text-warning">
                      A plain browser can't route requests through a proxy. The proxy applies only with the reqSpace desktop app or browser extension transport.
                    </p>
                  )}

                  <div className="flex items-center gap-2 pt-2">
                    <input
                      data-testid="proxy-auth-checkbox"
                      type="checkbox" className="accent-primary shrink-0"
                      id="proxyAuthEnabled"
                      checked={settings.proxyAuthEnabled}
                      onChange={(e) => updateSettings({ proxyAuthEnabled: e.target.checked })}
                    />
                    <label htmlFor="proxyAuthEnabled" className="text-xs font-medium">Authentication required</label>
                  </div>

                  {settings.proxyAuthEnabled && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mt-2">
                      <div>
                        <label htmlFor="proxyUsername" className="block text-xs font-medium mb-1">Username</label>
                        <input
                          id="proxyUsername"
                          data-testid="proxy-username-input"
                          type="text"
                          value={settings.proxyUsername || ''}
                          onChange={(e) => updateSettings({ proxyUsername: e.target.value })}
                          className="w-full p-2 border border-border rounded bg-background text-sm"
                        />
                      </div>
                      <div>
                        <label htmlFor="proxyPassword" className="block text-xs font-medium mb-1">Password</label>
                        <input
                          id="proxyPassword"
                          data-testid="proxy-password-input"
                          type="password"
                          value={settings.proxyPassword || ''}
                          onChange={(e) => updateSettings({ proxyPassword: e.target.value })}
                          className="w-full p-2 border border-border rounded bg-background text-sm"
                        />
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>

          <div data-testid="about-section">
            <h3 className="font-semibold mb-3">About</h3>
            <div className="bg-surface p-4 rounded border border-border flex items-center justify-between text-sm">
              <span className="font-medium">reqSpace version</span>
              <span data-testid="app-version" className="font-mono text-text-muted">{__APP_VERSION__}</span>
            </div>
            {desktopVer && (
              <div className="mt-2 bg-surface p-4 rounded border border-border flex items-center justify-between text-sm">
                <span className="font-medium">Desktop app</span>
                <span data-testid="desktop-version" className="font-mono text-text-muted">{desktopVer}</span>
              </div>
            )}
            <ConnectionRow />
            <button type="button" data-testid="settings-whats-new" disabled={tokenShown} onClick={() => { onClose(); openWhatsNew(); }}
              className="mt-3 inline-flex items-center gap-1.5 px-3 py-1.5 text-sm rounded border border-border bg-surface text-text hover:bg-hover pointer-coarse:min-h-11 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-50">
              <Sparkles className="w-4 h-4" aria-hidden="true" /> What's new
            </button>
          </div>

        </div>
        )}
      </DialogPanel>
    </ModalOverlay>
  );
}
