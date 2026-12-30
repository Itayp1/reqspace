import { ShieldAlert } from 'lucide-react';
import { askText, asks, colorOf } from '../../utils/envSettings';

type Env = { color?: string | null; askBeforeSend?: string | null } | null | undefined;

/** The dot before an environment's name: its color, grey without one, a hollow ring for No environment. */
export function EnvDot({ env, className = '', testId }: { env: Env; className?: string; testId?: string }) {
  const color = colorOf(env);
  return <span aria-hidden="true" data-testid={testId} data-color={env ? color ?? 'none' : 'no-environment'}
    className={`inline-block shrink-0 w-2.5 h-2.5 rounded-full ${color ? `ec-${color} bg-(--ec)` : env ? 'bg-text-muted' : 'border-[1.5px] border-text-muted'} ${className}`} />;
}

/** A shield after the name of an environment that asks before sending. */
export function AskShield({ env, testId }: { env: Env; testId?: string }) {
  if (!asks(env)) return null;
  return (
    <span data-testid={testId} title={askText(env!.askBeforeSend)} className="inline-flex shrink-0 text-text-muted">
      <ShieldAlert size={14} aria-hidden="true" />
      <span className="sr-only">{askText(env!.askBeforeSend)}</span>
    </span>
  );
}

/** Dot + name in the runner and the load test, with what will happen on start. Nothing for an environment with neither set. */
export function EnvRunNote({ env, note, testId }: { env: (Env & { name: string }) | undefined; note: string; testId: string }) {
  if (!env || (!colorOf(env) && !asks(env))) return null;
  return (
    <div data-testid={testId} className="flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0 text-xs">
      <EnvDot env={env} />
      <bdi className="min-w-0 text-text [overflow-wrap:anywhere]">{env.name}</bdi>
      {asks(env) && <span className="text-text-muted">· {note}</span>}
    </div>
  );
}
