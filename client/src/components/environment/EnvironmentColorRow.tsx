/** On the environment page: its color and whether it asks, and the one-line suggestion for a production-like name. */
import { useState } from 'react';
import { ShieldAlert } from 'lucide-react';
import { useEnvironmentStore } from '../../store/environmentStore';
import { scopedKey } from '../../store/userScope';
import { EnvDot } from './EnvMark';
import { EnvColorDialog } from './EnvColorDialog';
import { askText, asks, colorName, colorOf, looksProduction, type AskMode, type EnvColor } from '../../utils/envSettings';

const button = 'px-2 py-1 pointer-coarse:min-h-11 rounded border border-border text-xs text-text hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus';
const hiddenKey = (envId: string) => `${scopedKey('reqspace-env-no-suggestion') ?? 'reqspace-env-no-suggestion'}:${envId}`;
const isHidden = (envId: string) => { try { return !!localStorage.getItem(hiddenKey(envId)); } catch { return false; } };

export function EnvironmentColorRow({ envId, canWrite }: { envId: string; canWrite: boolean }) {
  const env = useEnvironmentStore((s) => s.environments.find((e) => e._id === envId));
  const [dialog, setDialog] = useState<{ preset?: { color: EnvColor; askBeforeSend: AskMode } } | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(null);
  if (!env) return null;
  const set = !!colorOf(env) || asks(env);
  return (
    <>
      <div data-testid="env-color-row" className="flex flex-wrap items-center gap-2 -mt-2 mb-3 text-[13px] text-text">
        <EnvDot env={env} />
        <span>{colorName(env)}</span>
        <span className="text-text-muted" aria-hidden="true">·</span>
        {asks(env) && <ShieldAlert size={14} aria-hidden="true" className="text-text-muted" />}
        <span>{askText(env.askBeforeSend)}</span>
        {canWrite && <button type="button" data-testid="env-color-btn" className={button} onClick={() => setDialog({})}>{set ? 'Change' : 'Set color and confirmation'}</button>}
      </div>
      {canWrite && !set && looksProduction(env.name) && dismissed !== envId && !isHidden(envId) && (
        <div role="note" data-testid="env-prod-suggestion" className="flex flex-wrap items-center gap-2 px-3 py-2 mb-3 rounded-md bg-primary/10 text-[13px] text-text">
          <span className="flex-[1_1_220px]">Is this a production environment? Mark it red and ask before requests that can change data.</span>
          <button type="button" data-testid="env-suggest-yes" className={button} onClick={() => setDialog({ preset: { color: 'red', askBeforeSend: 'changes' } })}>Set it up</button>
          <button type="button" data-testid="env-suggest-no" className={button} onClick={() => { try { localStorage.setItem(hiddenKey(envId), '1'); } catch { /* hidden until reload */ } setDismissed(envId); }}>No thanks</button>
        </div>
      )}
      {dialog && <EnvColorDialog envId={envId} preset={dialog.preset} onClose={() => setDialog(null)} />}
    </>
  );
}
