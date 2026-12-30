/** The WS-Security parts of the screen: the form, what will be or was sent, and the lines about it (utils/wsse.ts). */
import { useId, useMemo, useState, type ReactNode } from 'react';
import { Copy, Info, TriangleAlert, X } from 'lucide-react';
import { VariableInput } from '../common/VariableInput';
import { ModalOverlay } from '../common/ModalOverlay';
import { useEscape } from '../../hooks/useEscape';
import { useRequestStore, type RequestAuth, type RequestBody, type ResponseData } from '../../store/requestStore';
import { useCollectionStore } from '../../store/collectionStore';
import { useValidationStore } from '../../validation/store';
import { useToastStore } from '../../store/toastStore';
import { copyText } from '../../utils/clipboard';
import { resolveAllVariables } from '../../utils/variables';
import { stripJsonComments } from '../../utils/jsonComments';
import { folderChainClosestFirst, resolveInheritedAuth } from '../../utils/requestAuth';
import {
  buildWsse, hasOwnUsernameToken, isQuietReason, maskWssePassword, wsseReason, wsseTtlProblem, WSSE_REASONS,
  type WsseAuth, type WsseReason,
} from '../../utils/wsse';

/** What a sent message was built from: it is "sent" only while these have not changed. */
export const wsseKey = (auth: RequestAuth | null | undefined, body: RequestBody | undefined) => JSON.stringify([auth?.wsse ?? null, body?.mode, body?.raw]);

/** The WS-Security settings the open request is sent with (its own or inherited), or null. */
function useEffectiveWsse(): WsseAuth | null {
  const request = useRequestStore((s) => s.activeRequest);
  const folders = useCollectionStore((st) => st.foldersByCollection[request?.collectionId ?? '']);
  const collection = useCollectionStore((st) => st.collections.find((c) => c._id === request?.collectionId));
  const auth = request && resolveInheritedAuth(request.auth, folderChainClosestFirst(request.folderId, Array.isArray(folders) ? folders : []), collection);
  return auth?.type === 'wsse' ? auth.wsse ?? { username: '', password: '' } : null;
}

/** The body and credentials as Send would resolve them now. */
function resolved(auth: WsseAuth) {
  const request = useRequestStore.getState().activeRequest;
  const resolve = (v: string) => resolveAllVariables(v, request?.collectionId, undefined, undefined, { onWarn: () => {} });
  const body = request?.body;
  const raw = body?.mode === 'raw' ? body.raw ?? '' : '';
  const text = resolve((body?.rawLanguage ?? 'json') === 'json' ? stripJsonComments(raw) : raw);
  const creds = { ...auth, username: resolve(auth.username || ''), password: resolve(auth.password || '') };
  return { text, creds, reason: wsseReason(body?.mode, text, creds.username) };
}

const openAuthTab = () => window.dispatchEvent(new CustomEvent('select-request-tab', { detail: 'Authorization' }));

function Strip({ tone, testId, children, className = 'rounded-md' }: { tone: 'info' | 'warning' | 'danger'; testId: string; children: ReactNode; className?: string }) {
  const Icon = tone === 'info' ? Info : TriangleAlert;
  const colors = { info: 'bg-surface text-text-muted', warning: 'bg-warning-subtle text-warning', danger: 'bg-danger-subtle text-danger' };
  return (
    <div role="note" data-testid={testId} className={`flex items-start gap-2 px-3 py-1.5 text-xs ${colors[tone]} ${className}`}>
      <Icon size={14} className="shrink-0 mt-0.5" aria-hidden="true" /><span className="min-w-0 break-words">{children}</span>
    </div>
  );
}

const linkClass = 'underline underline-offset-2 text-left';
const toneOf = (reason: WsseReason) => (isQuietReason(reason) ? 'info' : 'warning');

export function WsseForm({ auth, onChange, password }: {
  auth: WsseAuth | undefined;
  onChange: (next: WsseAuth) => void;
  /** The password field, the same one the other types use. */
  password: ReactNode;
}) {
  const id = useId();
  const w = auth ?? { username: '', password: '' };
  const set = (part: Partial<WsseAuth>) => onChange({ ...w, ...part });
  const digest = w.passwordType === 'digest';
  const label = 'text-sm font-medium text-text-muted';
  const help = 'block text-xs text-text-muted';
  const option = 'flex items-start gap-2 py-1 cursor-pointer text-sm text-text';
  const ttlProblem = wsseTtlProblem(w);
  return (
    <div className="grid grid-cols-1 sm:grid-cols-[7rem_minmax(0,1fr)] gap-x-3 gap-y-1 sm:gap-y-3 sm:items-center max-w-3xl">
      <p className="text-xs text-text-muted sm:col-start-2">
        Signs in inside the SOAP message. reqSpace adds a <code className="bg-surface px-1 rounded">wsse:Security</code> header each time you send. The text in Body does not change.
      </p>
      <span className={label}>Username</span>
      <VariableInput data-testid="auth-wsse-username" aria-label="Username" type="text" placeholder="Enter username…" autoComplete="off" spellCheck={false}
        className="w-full border border-border rounded bg-background has-[input:focus-visible]:border-focus" style={{ padding: '0.375rem 0.75rem' }}
        value={w.username ?? ''} onChange={(username: string) => set({ username })} />
      <span className={label}>Password</span>
      <div className="flex min-w-0">{password}</div>
      <span className={`${label} sm:self-start sm:pt-1`} id={`${id}-type`}>Send password as</span>
      <div role="radiogroup" aria-labelledby={`${id}-type`}>
        {([['text', 'Plain text', 'PasswordText', 'Anyone who can read the message can read the password. Use an https address.'],
          ['digest', 'Digest', 'PasswordDigest', 'Sends a SHA-1 code made from the password, a one-time value and the time. The password itself is not sent.']] as const).map(([value, name, code, note]) => (
          <label key={value} className={option}>
            <input type="radio" className="accent-primary mt-1 shrink-0" name={`${id}-password-type`} data-testid={`auth-wsse-type-${value}`}
              checked={(value === 'digest') === digest} onChange={() => set({ passwordType: value })} />
            <span>{name} <span className="text-text-muted">({code})</span><span className={help}>{note}</span></span>
          </label>
        ))}
      </div>
      <span className={`${label} sm:self-start sm:pt-1`}>Also add</span>
      <div>
        <label className={option}>
          <input type="checkbox" className="accent-primary mt-1 shrink-0" data-testid="auth-wsse-nonce" checked={digest || w.nonce !== false} disabled={digest}
            onChange={(e) => set({ nonce: e.target.checked })} />
          <span>One-time value and time <span className="text-text-muted">(Nonce, Created)</span>{digest && <span className={help}>Always sent with a digest.</span>}</span>
        </label>
        <label className={option}>
          <input type="checkbox" className="accent-primary mt-1 shrink-0" data-testid="auth-wsse-timestamp" checked={w.timestamp === true}
            onChange={(e) => set({ timestamp: e.target.checked })} />
          <span>Add timestamp <span className="text-text-muted">(when the message was made and when it expires)</span></span>
        </label>
        {w.timestamp && (
          <div className="pl-6 text-sm text-text">
            <label htmlFor={`${id}-ttl`}>Expires after</label>{' '}
            <input id={`${id}-ttl`} inputMode="numeric" maxLength={10} data-testid="auth-wsse-ttl" value={w.ttl ?? '300'} aria-invalid={!!ttlProblem}
              aria-describedby={ttlProblem ? `${id}-ttl-error` : undefined} onChange={(e) => set({ ttl: e.target.value })}
              className="w-24 border border-border rounded px-2 py-1 text-sm bg-background text-text font-mono focus-visible:border-focus" />{' '}
            seconds
            {ttlProblem && <p id={`${id}-ttl-error`} role="alert" data-testid="wsse-ttl-error" className="text-xs text-danger mt-1">{ttlProblem}</p>}
          </div>
        )}
      </div>
    </div>
  );
}

function MessageDialog({ message, title, onClose }: { message: { xml: string; start: number; end: number }; title: string; onClose: () => void }) {
  useEscape(onClose);
  const { xml, start, end } = message;
  // The password is masked in each part, so the marked range stays where it is.
  const added = xml.slice(start, end);
  return (
    <ModalOverlay onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={title} data-testid="wsse-message-dialog" onClick={(e) => e.stopPropagation()}
        className="bg-background text-text border border-border rounded-lg shadow-2xl w-full max-w-3xl max-h-[80vh] flex flex-col overflow-hidden">
        <div className="flex items-center justify-between gap-2 px-5 py-3 border-b border-border">
          <h2 className="text-base font-semibold">{title}</h2>
          <button type="button" aria-label="Close" onClick={onClose} className="p-1 rounded text-text-muted hover:text-text hover:bg-surface"><X size={16} aria-hidden="true" /></button>
        </div>
        <p className="px-5 pt-3 text-xs text-text-muted">The highlighted part was added by WS-Security.</p>
        <pre data-testid="wsse-full-message" dir="ltr" className="flex-1 overflow-auto px-5 py-3 text-xs font-mono whitespace-pre-wrap break-words">
          {xml.slice(0, start)}<mark className="bg-success-subtle text-inherit">{maskWssePassword(added)}</mark>{xml.slice(end)}
        </pre>
        <div className="px-5 py-3 border-t border-border flex justify-end gap-2">
          <button type="button" data-testid="wsse-full-copy" className="flex items-center gap-2 px-4 py-2 text-sm rounded border border-border hover:bg-hover"
            onClick={async () => { if (await copyText(xml)) useToastStore.getState().addToast('success', 'Message copied'); }}>
            <Copy size={14} aria-hidden="true" />Copy
          </button>
          <button type="button" onClick={onClose} className="px-4 py-2 text-sm rounded bg-primary-strong hover:bg-primary/90 text-white">Close</button>
        </div>
      </div>
    </ModalOverlay>
  );
}

const dedent = (text: string) => {
  const lines = text.split('\n');
  const n = Math.min(...lines.slice(1).map((l) => l.match(/^ */)![0].length), 99);
  return [lines[0].trimStart(), ...lines.slice(1).map((l) => l.slice(n === 99 ? 0 : n))].join('\n');
};

/** Under the Authorization form of the open request: what will be added, or what was. */
export function WsseBelow({ showPassword }: { showPassword: boolean }) {
  const auth = useEffectiveWsse();
  return auth ? <Preview auth={auth} showPassword={showPassword} /> : null;
}

function Preview({ auth, showPassword }: { auth: WsseAuth; showPassword: boolean }) {
  const body = useRequestStore((s) => s.activeRequest?.body);
  const response = useRequestStore((s) => s.activeResponse);
  const [full, setFull] = useState(false);
  const { text, creds, reason } = resolved(auth);
  const sent = response?.wsse?.key === wsseKey({ type: 'wsse', wsse: auth }, body) ? response.wsse : null;
  const inputs = JSON.stringify([text, creds]);
  // A new example only when what it is made of changes, not on every draw.
  const example = useMemo(() => (reason || wsseTtlProblem(creds) ? null : buildWsse(text, creds)), [inputs, reason]); // eslint-disable-line react-hooks/exhaustive-deps
  if (reason) return <Strip tone={toneOf(reason)} testId="wsse-cannot">The WS-Security header will not be added: {WSSE_REASONS[reason]}. The request is sent without it.</Strip>;
  const message = sent ?? example;
  if (!message) return null;
  const added = message.xml.slice(message.start, message.end);
  return (
    <>
      {hasOwnUsernameToken(text) && <Strip tone="info" testId="wsse-replaces">The message in Body already has a UsernameToken. It is replaced in what is sent; the text in Body stays as it is.</Strip>}
      <section data-testid="wsse-preview" className="border border-border rounded-md overflow-hidden max-w-4xl shrink-0">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-2 bg-surface border-b border-border text-sm">
          <b>{sent ? `Sent at ${sent.at}` : 'Example of what will be added'}</b>
          <button type="button" data-testid="wsse-full" onClick={() => setFull(true)} className="text-primary-strong dark:text-primary hover:underline">Show full message</button>
        </div>
        <pre data-testid="wsse-preview-xml" dir="ltr" className="px-3 py-2 text-xs font-mono whitespace-pre-wrap break-words">{dedent(showPassword ? added : maskWssePassword(added))}</pre>
        <p className="px-3 py-1.5 text-xs bg-surface text-text-muted">The one-time value and the time are new on every send.</p>
      </section>
      {full && <MessageDialog message={message} title={sent ? `Message sent at ${sent.at}` : 'Example of the full message'} onClose={() => setFull(false)} />}
    </>
  );
}

/** Under the Body editor of the open request. */
export function WsseBodyNote() {
  const auth = useEffectiveWsse();
  const tabId = useRequestStore((s) => s.activeRequest?.tabId ?? '');
  useRequestStore((s) => s.activeRequest?.body);
  const validated = useValidationStore((s) => !!s.byTab[tabId]?.open);
  if (!auth) return null;
  const { reason } = resolved(auth);
  return (
    <div className="flex flex-col gap-1 mt-1 shrink-0">
      {validated && !reason && <Strip tone="info" testId="wsse-validate-note">Checked as written in Body. The WS-Security header is added when you send and is not part of this check.</Strip>}
      <Strip tone={reason ? toneOf(reason) : 'info'} testId="body-wsse-note">
        {reason ? `The WS-Security header will not be added: ${WSSE_REASONS[reason]}.` : 'A WS-Security header is added to this message when you send.'}{' '}
        <button type="button" data-testid="body-wsse-see" onClick={openAuthTab} className={linkClass}>{reason ? 'Open Authorization' : 'See it'}</button>
      </Strip>
    </div>
  );
}

/** Next to the response status. */
export function WsseSentButton({ sent }: { sent: NonNullable<ResponseData['wsse']> }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" data-testid="response-sent-message" onClick={() => setOpen(true)} className="text-primary-strong dark:text-primary hover:underline">See sent message</button>
      {open && <MessageDialog message={sent} title={`Message sent at ${sent.at}`} onClose={() => setOpen(false)} />}
    </>
  );
}

export function WsseFaultHint({ hint }: { hint: string }) {
  return (
    <Strip tone="danger" testId="wsse-fault-hint" className="border-b border-border">
      {hint} <button type="button" data-testid="fault-open-auth" onClick={openAuthTab} className={linkClass}>Open Authorization</button>
    </Strip>
  );
}
