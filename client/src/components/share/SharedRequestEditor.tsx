import { useState, type KeyboardEvent } from 'react';
import { Play, RotateCcw, Info } from 'lucide-react';
import { Listbox } from '../ui/Listbox';
import { Tabs } from '../ui/Tabs';
import { KeyValueEditor } from '../request/KeyValueEditor';
import { BodyEditor } from '../request/BodyEditor';
import { AuthEditor } from '../request/AuthEditor';
import { splitVarChips } from '../../utils/missingVariables';
import { withUrl, withParams, SHARE_SECTIONS, type ShareDraft, type ShareSection } from '../../utils/shareDrafts';

export const METHOD_STYLE: Record<string, string> = {
  GET: 'bg-get/15 text-get', POST: 'bg-post/15 text-post', PUT: 'bg-put/15 text-put',
  PATCH: 'bg-patch/15 text-patch dark:bg-text/15 dark:text-text', DELETE: 'bg-delete/15 text-delete',
};
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD'].map(m => ({ value: m, label: m }));
const AUTH_TYPES = ['none', 'bearer', 'basic', 'apikey', 'wsse'] as const;
const TAB_LABEL: Record<string, string> = { params: 'Params', headers: 'Headers', body: 'Body', auth: 'Auth', variables: 'Variables' };

export interface UsedVar { name: string; state: 'link' | 'you' | 'fill' }

/**
 * The open part of a shared request's card: URL line, tabs and the "reset" / "changed upstream" notes.
 * Everything is controlled: the page keeps the draft in this tab's sessionStorage, nothing goes to the server.
 */
export function SharedRequestEditor({ draft, authFrom, changed, edited, stale, used, linkSecret, sending, resolvedLookup, onChange, onSend, onReset, onKeepMine, onUseNew, onFocusVar, sharedBy }: {
  draft: ShareDraft;
  /** Where the auth shown comes from, when the request inherits it (EXPLORE-R2-SHARE-AUTH). */
  authFrom?: 'folder' | 'collection';
  changed: ShareSection[];
  edited: boolean;
  stale: boolean;
  used: UsedVar[];
  linkSecret: (name: string) => boolean;
  sending: boolean;
  resolvedLookup: (name: string) => string | undefined;
  onChange: (d: ShareDraft) => void;
  onSend: () => void;
  onReset: () => void;
  onKeepMine: () => void;
  onUseNew: () => void;
  onFocusVar: (name: string) => void;
  /** The sharer's name, for "<name> changed this request after you edited it." */
  sharedBy?: string | null;
}) {
  const [tab, setTab] = useState<string>('params');
  const chips = splitVarChips(draft.url);
  const onKey = (e: KeyboardEvent) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); onSend(); } };
  const items = [...SHARE_SECTIONS, 'variables'].map(id => ({
    id, label: TAB_LABEL[id], testId: `shared-tab-${id}`,
    badge: changed.includes(id as ShareSection) ? <span data-testid={`shared-tab-changed-${id}`} title="Changed from the shared version" role="img" aria-label="changed" className="inline-block w-1.5 h-1.5 rounded-full bg-info align-middle" /> : (id === 'variables' && used.length ? used.length : undefined),
  }));
  const authShown = draft.auth.type === 'inherit' ? { ...draft.auth, type: 'none' as const } : draft.auth;

  return (
    <div data-testid="shared-request-editor" onKeyDown={onKey} className="p-3 sm:p-4 space-y-3 border-t border-border bg-surface">
      {stale && (
        <div data-testid="shared-request-stale" role="alert" className="flex flex-wrap items-center gap-2 text-sm border border-warning bg-warning-subtle text-warning rounded px-3 py-2">
          <span className="flex-1 min-w-48">{sharedBy || 'The person who shared this'} changed this request after you edited it.</span>
          <button type="button" data-testid="shared-request-stale-keep" onClick={onKeepMine} className="px-2 py-1 border border-border rounded bg-background text-text hover:bg-hover">Keep my version</button>
          <button type="button" data-testid="shared-request-stale-new" onClick={onUseNew} className="px-2 py-1 border border-border rounded bg-background text-text hover:bg-hover">Use the new version</button>
        </div>
      )}

      <div className="flex items-center gap-2">
        <Listbox
          aria-label="Method" data-testid="shared-request-method" variant="bare" options={METHODS} value={draft.method}
          onChange={m => onChange({ ...draft, method: m })}
          className={'font-bold text-xs ' + (METHOD_STYLE[draft.method] ?? 'bg-text-muted/20 text-text-muted')}
        />
        <input
          data-testid="shared-request-url-input" aria-label="Request URL" value={draft.url} spellCheck={false} autoComplete="off"
          onChange={e => onChange(withUrl(draft, e.target.value))}
          className="flex-1 min-w-0 h-8 pointer-coarse:h-11 px-2 border border-border rounded bg-background font-mono text-sm outline-none focus-visible:ring-2 focus-visible:ring-focus"
        />
        <button type="button" data-testid="shared-request-editor-send" onClick={onSend} disabled={sending} title="Send (Ctrl or Cmd + Enter)"
          className="inline-flex items-center gap-1.5 bg-primary-strong text-white px-3 h-8 pointer-coarse:h-11 rounded hover:bg-primary-strong-hover disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2">
          <Play size={14} aria-hidden="true" /><span className="text-sm font-medium">Send</span>
        </button>
      </div>
      {chips.some(c => c.type === 'var') && (
        <div className="flex flex-wrap gap-1 text-xs font-mono" data-testid="shared-url-vars">
          {chips.filter(c => c.type === 'var').map((c, i) => (
            <span key={i} className={'px-1 rounded ' + (resolvedLookup(c.value) ? 'bg-primary/10 text-text' : 'bg-delete/10 text-delete')}>{`{{${c.value}}}`}</span>
          ))}
        </div>
      )}

      <Tabs ariaLabel="Request sections" items={items} value={tab} onChange={setTab} />
      <div role="tabpanel" className="min-h-24">
        {tab === 'params' && <KeyValueEditor items={draft.params} onChange={p => onChange(withParams(draft, p))} />}
        {tab === 'headers' && <KeyValueEditor headerNames items={draft.headers} onChange={h => onChange({ ...draft, headers: h })} />}
        {/* A definite height: the raw editor fills 100% of its parent and collapsed to one line in an auto-height card. */}
        {tab === 'body' && <div className="h-80"><BodyEditor value={draft.body} onChange={b => onChange({ ...draft, body: b })} allowFiles={false} /></div>}
        {tab === 'auth' && (
          <div>
            {authFrom && (
              <p data-testid="shared-auth-inherit-note" className="flex gap-2 text-sm text-text-muted mb-2"><Info size={14} className="shrink-0 mt-1" aria-hidden="true" />This is the auth set on its {authFrom}.</p>
            )}
            <AuthEditor value={authShown} onChange={a => onChange({ ...draft, auth: a })} hideInherit allowedTypes={[...AUTH_TYPES]} />
          </div>
        )}
        {tab === 'variables' && (
          <div data-testid="shared-request-vars" className="text-sm">
            {used.length === 0 ? <p className="text-text-muted">This request uses no variables.</p> : (
              <ul className="divide-y divide-border border border-border rounded bg-background">
                {used.map(u => (
                  <li key={u.name} className="flex items-center justify-between gap-2 px-3 py-2">
                    <span className="font-mono" translate="no">{`{{${u.name}}}`}</span>
                    <span className="flex items-center gap-3">
                      <span className={u.state === 'fill' ? 'text-delete' : 'text-text-muted'}>{u.state === 'you' ? 'your value' : u.state === 'link' ? (linkSecret(u.name) ? 'from the link · hidden' : 'from the link') : 'fill in'}</span>
                      <button type="button" data-testid={`shared-var-goto-${u.name}`} onClick={() => onFocusVar(u.name)} className="text-primary-strong dark:text-primary hover:underline">Go to value</button>
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <p className="mt-2 text-xs text-text-muted">Values are shared by all requests in this tab. Change them in the Variables panel at the top.</p>
          </div>
        )}
      </div>

      {edited && (
        <button type="button" data-testid="shared-request-reset" onClick={onReset} className="inline-flex items-center gap-1.5 text-sm text-text-muted hover:text-text underline-offset-2 hover:underline">
          <RotateCcw size={14} aria-hidden="true" />Reset to original
        </button>
      )}
    </div>
  );
}
