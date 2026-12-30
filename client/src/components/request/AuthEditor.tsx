import { useRequestStore } from '../../store/requestStore';
import type { RequestAuth } from '../../store/requestStore';
import { Eye, EyeOff } from 'lucide-react';
import { useState } from 'react';
import { VariableInput } from '../common/VariableInput';
import { useCollectionStore } from '../../store/collectionStore';
import { folderChainClosestFirst, inheritedAuthSource } from '../../utils/requestAuth';
import { WsseBelow, WsseForm } from './Wsse';

export const AUTH_TYPES: Array<{ value: RequestAuth['type']; label: string }> = [
  { value: 'inherit', label: 'Inherit auth from parent' },
  { value: 'none', label: 'No auth' },
  { value: 'bearer', label: 'Bearer token' },
  { value: 'basic', label: 'Basic auth' },
  { value: 'apikey', label: 'API key' },
  { value: 'oauth2', label: 'OAuth 2.0' },
  { value: 'wsse', label: 'WS-Security (SOAP)' },
];

/**
 * A token or password. A literal one is dots until shown; text with a `{{` is a variable reference, so it is
 * readable and there is nothing to show or hide (UX-1230-14). Same input either way: focus and caret stay.
 */
function CredentialInput({ testId, label, name, placeholder, value, shown, onToggle, onChange }: {
  testId: string; label: string; name: string; placeholder: string; value: string;
  shown: boolean; onToggle: () => void; onChange: (v: string) => void;
}) {
  const hasVar = value.includes('{{');
  return (
    <div className="flex-1 min-w-0 relative">
      <VariableInput
        data-testid={testId}
        aria-label={label}
        type={shown || hasVar ? 'text' : 'password'}
        mono
        className="w-full border border-border rounded bg-background has-[input:focus-visible]:border-focus"
        style={{ padding: '0.375rem 0.75rem', paddingRight: hasVar ? '0.75rem' : '2.25rem' }}
        placeholder={placeholder} autoComplete="off" spellCheck={false}
        value={value}
        onChange={onChange}
      />
      {!hasVar && (
        <button
          type="button"
          onClick={onToggle}
          title={shown ? 'Hide value' : 'Show value'}
          aria-label={`${shown ? 'Hide' : 'Show'} ${name}`}
          className="absolute right-2 top-1/2 -translate-y-1/2 z-20 text-text-muted hover:text-text rounded"
        >
          {shown ? <EyeOff size={15} aria-hidden="true" /> : <Eye size={15} aria-hidden="true" />}
        </button>
      )}
    </div>
  );
}

/**
 * Drives the active request's auth by default. Pass `value`/`onChange` to
 * reuse the same editor for a collection's or folder's own auth — that's what
 * gives a request set to `inherit` something to inherit from.
 */
export function AuthEditor({ value, onChange, hideInherit, allowedTypes }: {
  value?: RequestAuth | null;
  onChange?: (auth: RequestAuth) => void;
  hideInherit?: boolean;
  /** Offer only these types (the public share page cannot send OAuth 2.0). */
  allowedTypes?: RequestAuth['type'][];
} = {}) {
  const { activeRequest, updateActiveRequest } = useRequestStore();
  const [showToken, setShowToken] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [showApiKey, setShowApiKey] = useState(false);
  const [showOauth, setShowOauth] = useState(false);
  const inheritFrom = useCollectionStore(st => {
    if (onChange !== undefined || activeRequest?.auth?.type !== 'inherit' || !activeRequest.collectionId) return '';
    const folders = st.foldersByCollection[activeRequest.collectionId];
    return inheritedAuthSource(folderChainClosestFirst(activeRequest.folderId, Array.isArray(folders) ? folders : []), st.collections.find(c => c._id === activeRequest.collectionId));
  });

  const controlled = onChange !== undefined;
  if (!controlled && !activeRequest) return null;

  const auth = (controlled ? value : activeRequest?.auth) || { type: 'none' };

  const update = (partial: Partial<RequestAuth>) => {
    const next = { ...auth, ...partial } as RequestAuth;
    if (controlled) onChange!(next);
    else updateActiveRequest({ auth: next });
  };

  // A collection has no parent to inherit from, so offering it there would be
  // a dead option.
  const authTypes = AUTH_TYPES.filter(t => !(hideInherit && t.value === 'inherit') && (!allowedTypes || allowedTypes.includes(t.value)));

  return (
    <div className="flex flex-col gap-4 p-1">
      {/* Type selector */}
      <div className="flex items-center gap-3">
        <label htmlFor="auth-type-select" className="text-sm font-medium text-text-muted w-28 shrink-0">Type</label>
        <select
          id="auth-type-select"
          data-testid="auth-type-select"
          className="border border-border rounded px-3 py-1.5 text-sm bg-background text-text focus-visible:border-focus"
          value={auth.type}
          onChange={e => update({ type: e.target.value as RequestAuth['type'] })}
        >
          {authTypes.map(t => (
            <option key={t.value} value={t.value}>{t.label}</option>
          ))}
          {/* Stored NTLM auth is not selectable for new choices, but must still display its own value. */}
          {auth.type === 'ntlm' && <option value="ntlm" disabled>NTLM (not supported)</option>}
        </select>
      </div>

      {/* None */}
      {auth.type === 'none' && (
        <div className="p-4 bg-surface rounded-lg text-sm text-text-muted">
          This request does not use any authorization. You can set an authorization type using the dropdown above.
        </div>
      )}

      {/* Bearer Token */}
      {auth.type === 'bearer' && (
        <div className="space-y-3">
        <div className="flex items-center gap-3">
          <label className="text-sm font-medium text-text-muted w-28 shrink-0">Prefix</label>
          <input
            data-testid="auth-bearer-prefix"
 aria-label="Prefix"
            className="flex-1 border border-border rounded px-3 py-1.5 text-sm bg-background text-text focus-visible:border-focus font-mono"
            placeholder="Bearer"
            value={auth.bearer?.prefix || ''}
            onChange={e => update({ bearer: { token: auth.bearer?.token || '', prefix: e.target.value } })}
          />
        </div>
        <div className="flex items-center gap-3">
          <label className="text-sm font-medium text-text-muted w-28 shrink-0">Token</label>
          <CredentialInput testId="auth-bearer-token" label="Token" name="token" placeholder="Enter token…"
            value={auth.bearer?.token || ''} shown={showToken} onToggle={() => setShowToken(v => !v)}
            onChange={token => update({ bearer: { ...auth.bearer, token } })} />
        </div>
        </div>
      )}

      {/* Basic Auth */}
      {auth.type === 'basic' && (
        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-3">
            <label className="text-sm font-medium text-text-muted w-28 shrink-0">Username</label>
            <input
              data-testid="auth-basic-username"
 aria-label="Username"
              type="text"
              className="flex-1 border border-border rounded px-3 py-1.5 text-sm bg-background text-text focus-visible:border-focus"
              placeholder="Enter username…" autoComplete="off" spellCheck={false}
              value={auth.basic?.username || ''}
              onChange={e => update({ basic: { username: e.target.value, password: auth.basic?.password || '' } })}
            />
          </div>
          <div className="flex items-center gap-3">
            <label className="text-sm font-medium text-text-muted w-28 shrink-0">Password</label>
            <CredentialInput testId="auth-basic-password" label="Password" name="password" placeholder="Enter password…"
              value={auth.basic?.password || ''} shown={showPassword} onToggle={() => setShowPassword(v => !v)}
              onChange={password => update({ basic: { username: auth.basic?.username || '', password } })} />
          </div>
          <p className="text-xs text-text-muted ml-31">
            Credentials are encoded as Base64 and sent as an <code className="bg-surface px-1 rounded">Authorization</code> header.
          </p>
        </div>
      )}

      {/* API Key */}
      {auth.type === 'apikey' && (
        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-3">
            <label className="text-sm font-medium text-text-muted w-28 shrink-0">Key</label>
            <input
              data-testid="auth-apikey-key"
 aria-label="Key"
              type="text"
              className="flex-1 border border-border rounded px-3 py-1.5 text-sm bg-background text-text focus-visible:border-focus"
              placeholder="e.g. X-API-Key"
              value={auth.apikey?.key || ''}
              onChange={e => update({ apikey: { key: e.target.value, value: auth.apikey?.value || '', in: auth.apikey?.in || 'header' } })}
            />
          </div>
          <div className="flex items-center gap-3">
            <label className="text-sm font-medium text-text-muted w-28 shrink-0">Value</label>
            <CredentialInput testId="auth-apikey-value" label="Value" name="API key value" placeholder="Enter API key value…"
              value={auth.apikey?.value || ''} shown={showApiKey} onToggle={() => setShowApiKey(v => !v)}
              onChange={value => update({ apikey: { key: auth.apikey?.key || '', value, in: auth.apikey?.in || 'header' } })} />
          </div>
          <div className="flex items-center gap-3">
            <label className="text-sm font-medium text-text-muted w-28 shrink-0">Add to</label>
            <div className="flex gap-3">
              {(['header', 'query'] as const).map(opt => (
                <label key={opt} className="flex items-center gap-1.5 cursor-pointer text-sm text-text">
                  <input
                    type="radio"
                    data-testid={`auth-apikey-in-${opt}`}
                    name="apikey-in"
                    value={opt}
                    checked={(auth.apikey?.in || 'header') === opt}
                    onChange={() => update({ apikey: { key: auth.apikey?.key || '', value: auth.apikey?.value || '', in: opt } })}
                    className="accent-primary"
                  />
                  {opt === 'header' ? 'Header' : 'Query param'}
                </label>
              ))}
            </div>
          </div>
        </div>
      )}
      {/* Inherit Auth */}
      {auth.type === 'inherit' && (
        <div className="p-4 bg-surface rounded-lg text-sm text-text-muted">
          This request will inherit authorization from its parent folder or collection.
          {inheritFrom && <div data-testid="auth-inherit-source" className="mt-1 font-medium text-text">{inheritFrom}</div>}
        </div>
      )}

      {/* OAuth 2.0 */}
      {auth.type === 'oauth2' && (
        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-3">
            <label className="text-sm font-medium text-text-muted w-28 shrink-0">Access token</label>
            <CredentialInput testId="auth-oauth2-token" label="Access token" name="access token" placeholder="Token"
              value={auth.oauth2?.token || ''} shown={showOauth} onToggle={() => setShowOauth(v => !v)}
              onChange={token => update({ oauth2: { ...auth.oauth2, token } })} />
          </div>
          <div className="text-xs text-text-muted">
            More OAuth 2.0 configuration (Client ID, Auth URL, etc.) can be managed via pre-request scripts or by fetching the token manually for now.
          </div>
        </div>
      )}

      {auth.type === 'wsse' && (
        <WsseForm auth={auth.wsse} onChange={wsse => update({ wsse })}
          password={<CredentialInput testId="auth-wsse-password" label="Password" name="password" placeholder="Enter password…"
            value={auth.wsse?.password || ''} shown={showPassword} onToggle={() => setShowPassword(v => !v)}
            onChange={password => update({ wsse: { ...auth.wsse, username: auth.wsse?.username || '', password } })} />} />
      )}
      {!controlled && <WsseBelow showPassword={showPassword} />}

      {/* NTLM Auth: not implemented; kept only so saved requests show a note instead of crashing */}
      {auth.type === 'ntlm' && (
        <div data-testid="auth-ntlm-unsupported" className="p-4 bg-surface rounded-lg text-sm text-text-muted">
          NTLM authentication is not supported. Choose another auth type.
        </div>
      )}
    </div>
  );
}
