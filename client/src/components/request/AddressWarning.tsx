import { useEffect, useState } from 'react';
import { AlertTriangle, Info } from 'lucide-react';
import { checkUrl, type AddressKind } from '../../transport/url';
import { resolveAllVariables, resolveWithSource } from '../../utils/variables';
import { useEnvironmentStore } from '../../store/environmentStore';
import { useCollectionStore } from '../../store/collectionStore';

export interface AddressProblem {
  level: 'hint' | 'error';
  /** no-scheme | scheme | invalid (from checkUrl) or unresolved ({{name}} defined nowhere). */
  code: string;
  message: string;
  /** Undefined variable names, shown as code in the message. */
  names?: string[];
  /** The part to underline: in the field when typed there, else in the "Resolved:" tip. */
  bad?: string;
  resolved: string;
}

/** The address problem for one field right now (variables of the active environment, Global, collection and profile). */
export function computeAddressProblem(raw: string, kind: AddressKind, collectionId?: string): AddressProblem | null {
  if (!raw?.trim()) return null;
  // Secrets stay {{name}} so the tip never shows them; the check runs on the real value.
  // {{$guid}} and the other dynamic ones stay as written (a fresh random value on every check made the message change all the time).
  const keepDyn = (n: string) => n.startsWith('$');
  const keep = (n: string) => keepDyn(n) || !!resolveWithSource(n, collectionId)[0]?.secret;
  const quiet = { onWarn: () => {} };
  const dyn: string[] = [];
  const stable = (t: string) => t.replace(/\{\{\$[^{}]*\}\}/g, (m) => { dyn.push(m); return `dyn${dyn.length - 1}x`; });
  const back = (t: string) => t.replace(/dyn(\d+)x/g, (m, i) => dyn[+i] ?? m);
  const resolved = stable(resolveAllVariables(raw, collectionId, undefined, undefined, { ...quiet, keep: keepDyn }));
  const shown = back(stable(resolveAllVariables(raw, collectionId, undefined, undefined, { ...quiet, keep })));
  const names = [...new Set([...resolved.matchAll(/\{\{([^{}]+)\}\}/g)].map((m) => m[1].trim()).filter((n) => n && !n.startsWith('$')))];
  if (names.length) {
    const { environments, activeEnvironmentId } = useEnvironmentStore.getState();
    const env = environments.find((e) => e._id === activeEnvironmentId)?.name;
    return { level: 'error', code: 'unresolved', names, resolved: shown, message: `${names.length > 1 ? 'are' : 'is'} not defined in ${env ? `${env} or ` : ''}Global.` };
  }
  const p = checkUrl(resolved, kind);
  return p && { level: p.level, code: p.kind, message: back(p.message), bad: p.bad && back(p.bad), resolved: shown };
}

/**
 * The problem of the address a Send really used: after the collection, folder and request pre-request scripts
 * and every variable. Secret values are shown back as {{name}}.
 */
export function sentAddressProblem(sent: string, kind: AddressKind, collectionId?: string): AddressProblem | null {
  if (!sent?.trim()) return null;
  const env = useEnvironmentStore.getState();
  const col = useCollectionStore.getState().collections.find((c) => c._id === collectionId);
  const secrets = [
    ...(env.globalEnvironment?.variables || []),
    ...(env.environments.find((e) => e._id === env.activeEnvironmentId)?.variables || []),
    ...((col as any)?.variables || []),
    ...(env.userProfileVariables || []),
  ].filter((v: any) => v?.key && (v.type === 'secret' || v.isSecret))
    .map((v: any) => [v.key, String(v.currentValue ?? v.value ?? '')] as const).filter(([, v]) => v.length > 2);
  const mask = (t: string) => secrets.reduce((acc, [k, v]) => acc.split(v).join(`{{${k}}}`), t);
  const shown = mask(sent);
  const names = [...new Set([...sent.matchAll(/\{\{([^{}]+)\}\}/g)].map((m) => m[1].trim()).filter((n) => n && !n.startsWith('$')))];
  if (names.length) {
    const envName = env.environments.find((e) => e._id === env.activeEnvironmentId)?.name;
    return { level: 'error', code: 'unresolved', names, resolved: shown, message: `${names.length > 1 ? 'are' : 'is'} not defined in ${envName ? `${envName} or ` : ''}Global.` };
  }
  const p = checkUrl(sent, kind);
  return p && { level: p.level, code: p.kind, message: mask(p.message), bad: p.bad && mask(p.bad), resolved: shown };
}

/**
 * The check the user sees for an address field: shown at once when the field opens, then 400 ms after they stop
 * typing (the previous warning stays meanwhile), and at once on `now()` (blur, Send, Connect, protocol change).
 */
export function useAddressCheck(raw: string, kind: AddressKind, collectionId?: string, scope?: string) {
  // Re-check when variables change, not only the text.
  useEnvironmentStore((s) => s.environments);
  useEnvironmentStore((s) => s.activeEnvironmentId);
  useEnvironmentStore((s) => s.globalEnvironment);
  useCollectionStore((s) => s.collections);
  const latest = computeAddressProblem(raw, kind, collectionId);
  const key = JSON.stringify(latest);
  const [state, setState] = useState<{ scope?: string; problem: AddressProblem | null }>({ scope, problem: latest });
  // Another tab (or protocol): its own warning at once, never the previous one for 400 ms.
  if (state.scope !== scope) setState({ scope, problem: latest });
  useEffect(() => {
    const t = setTimeout(() => setState({ scope, problem: latest }), 400);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return { problem: state.problem, now: () => setState({ scope, problem: computeAddressProblem(raw, kind, collectionId) }) };
}

/** Border colour for the field that holds the address. */
export const addressBorder = (p: AddressProblem | null) => (!p ? '' : p.level === 'error' ? '!border-danger' : '!border-warning');

/** `bad` when it appears in the typed text, so the field can underline it there. */
export const badInField = (raw: string, p: AddressProblem | null) =>
  p?.bad && raw.toLowerCase().includes(p.bad.toLowerCase()) ? p.bad : undefined;

function underline(text: string, bad?: string) {
  const i = bad ? text.toLowerCase().indexOf(bad.toLowerCase()) : -1;
  if (i < 0) return text;
  return <>{text.slice(0, i)}<span data-testid="url-bad-part" className="underline decoration-wavy decoration-danger underline-offset-4">{text.slice(i, i + bad!.length)}</span>{text.slice(i + bad!.length)}</>;
}

/** The one-line warning under an address field. The live region announces only the message, not the tip. */
export function AddressWarning({ problem, id, raw }: { problem: AddressProblem | null; id: string; raw: string }) {
  const tipId = `${id}-tip`;
  return (
    <div id={id} aria-live="polite" data-testid="url-warning-region">
      {problem && (
        <div data-testid="url-warning" data-kind={problem.code}
          className={`flex items-start gap-1.5 px-3 py-1.5 bg-background border-b border-border text-xs leading-snug break-all ${problem.level === 'error' ? 'text-danger' : 'text-warning'}`}>
          {problem.level === 'error' ? <AlertTriangle size={13} className="shrink-0 mt-0.5" aria-hidden="true" /> : <Info size={13} className="shrink-0 mt-0.5" aria-hidden="true" />}
          <span className="group relative">
            <span tabIndex={0} data-testid="url-warning-text" aria-describedby={tipId} className="cursor-help rounded focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus">
              {problem.names
                ? <>{problem.names.map((n, i) => <span key={n}>{i ? (i === problem.names!.length - 1 ? ' and ' : ', ') : ''}<code className="font-mono">{`{{${n}}}`}</code></span>)} {problem.message}</>
                : problem.message}
            </span>
            {problem.resolved && <span role="tooltip" aria-hidden="true" id={tipId} data-testid="url-resolved"
              className="hidden group-hover:block group-focus-within:block absolute left-0 top-full mt-1 z-30 w-max max-w-[min(560px,calc(100vw-40px))] bg-surface text-text border border-border shadow-xl rounded-md px-2.5 py-1.5 font-mono text-xs whitespace-normal break-all">
              <span className="font-sans text-text-muted">Resolved: </span>{badInField(raw, problem) ? problem.resolved : underline(problem.resolved, problem.bad)}
            </span>}
          </span>
        </div>
      )}
    </div>
  );
}
