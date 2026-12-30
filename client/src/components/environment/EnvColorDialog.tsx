/** "Color and confirmation" of one environment: saved at once, apart from the variables' Save. */
import { useEffect, useState } from 'react';
import api from '../../api/axios';
import { ModalOverlay } from '../common/ModalOverlay';
import { useEscape } from '../../hooks/useEscape';
import { useEnvironmentStore } from '../../store/environmentStore';
import { useToastStore } from '../../store/toastStore';
import { EnvDot } from './EnvMark';
import { ENV_COLORS, askText, colorName, colorOf, envLine, type AskMode, type EnvColor } from '../../utils/envSettings';

const CHOICES: { value: AskMode | ''; testId: string; label: string; detail?: string }[] = [
  { value: '', testId: 'off', label: 'Never' },
  { value: 'changes', testId: 'changes', label: 'Requests that can change data', detail: 'POST, PUT, PATCH, DELETE' },
  { value: 'all', testId: 'all', label: 'Every request', detail: 'GET too' },
];

export function EnvColorDialog({ envId, preset, onClose }: { envId: string; preset?: { color: EnvColor; askBeforeSend: AskMode }; onClose: () => void }) {
  const env = useEnvironmentStore((s) => s.environments.find((e) => e._id === envId));
  const [color, setColor] = useState<EnvColor | ''>(() => preset?.color ?? colorOf(env) ?? '');
  const [ask, setAsk] = useState<AskMode | ''>(() => preset?.askBeforeSend ?? env?.askBeforeSend ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEscape(onClose);
  useEffect(() => { if (!env) onClose(); }, [env, onClose]);
  if (!env) return null;

  const save = async () => {
    setBusy(true);
    setError(null);
    const set = { color: color || null, askBeforeSend: ask || null };
    try {
      await api.put(`/environments/${envId}`, set);
      const store = useEnvironmentStore.getState();
      store.applyEnvironmentUpserted({ _id: envId, ...set } as any);
      if (store.askPause?.envId === envId) store.resumeAsking();
      useToastStore.getState().addToast('success', `${env.name}: ${colorName(set).toLowerCase()}. ${askText(set.askBeforeSend)}.`);
      onClose();
    } catch (e: any) {
      setBusy(false);
      setError(e?.response?.data?.message || e?.message || '');
    }
  };

  return (
    <ModalOverlay role="presentation">
      <div role="dialog" aria-modal="true" aria-labelledby="env-color-title" data-testid="env-color-dialog"
        className={`bg-background border border-border rounded-lg shadow-xl w-full max-w-md p-6 max-h-full overflow-y-auto ${envLine(env)}`}>
        <h2 id="env-color-title" className="text-base font-semibold text-text mb-4 [overflow-wrap:anywhere]">Color and confirmation: <bdi>{env.name}</bdi></h2>
        <fieldset className="mb-4 min-w-0">
          <legend className="text-sm font-semibold mb-2">Color</legend>
          <div className="grid grid-cols-4 max-sm:grid-cols-2 gap-1.5">
            {(['', ...ENV_COLORS] as const).map((c) => (
              <label key={c} className={`flex items-center gap-2 min-h-9 max-sm:min-h-11 px-2.5 rounded-md border text-sm cursor-pointer has-focus-visible:ring-2 has-focus-visible:ring-focus ${color === c ? 'border-text ring-1 ring-text' : 'border-border'}`}>
                <input type="radio" name="env-color" className="sr-only" data-testid={`env-color-${c || 'none'}`} data-autofocus={color === c ? '' : undefined} checked={color === c} onChange={() => setColor(c)} />
                <EnvDot env={{ color: c || null }} />
                {colorName({ color: c })}
              </label>
            ))}
          </div>
          <p className="mt-2 text-xs text-text-muted">Shown with the environment's name at the top of the app, in lists and in the runner.</p>
        </fieldset>
        <fieldset className="mb-3 min-w-0">
          <legend className="text-sm font-semibold mb-1">Ask before sending</legend>
          {CHOICES.map((o) => (
            <label key={o.testId} className="flex items-start gap-2.5 py-1.5 text-sm cursor-pointer">
              <input type="radio" name="env-ask" className="mt-1 accent-primary shrink-0" data-testid={`env-ask-${o.testId}`} checked={ask === o.value} onChange={() => setAsk(o.value)} />
              <span>{o.label}{o.detail && <small className="block text-xs text-text-muted">{o.detail}</small>}</span>
            </label>
          ))}
        </fieldset>
        <p className="text-xs text-text-muted">Applies to everyone who uses this environment. It is a reminder, not a lock: people can still send.</p>
        {error !== null && (
          <p role="alert" data-testid="env-color-error" className="mt-3 text-sm text-danger">Could not save the color and confirmation<span className="block">{error}</span></p>
        )}
        <div className="flex gap-3 justify-end mt-4 max-md:flex-col-reverse">
          <button type="button" data-testid="env-color-cancel" onClick={onClose} className="px-4 py-2 text-sm rounded-lg text-text hover:bg-hover border border-border max-md:min-h-11">Cancel</button>
          <button type="button" data-testid="env-color-save" disabled={busy} onClick={() => void save()} className="px-4 py-2 text-sm rounded-lg bg-primary-strong hover:bg-primary-strong-hover text-white font-medium disabled:opacity-60 max-md:min-h-11">Save</button>
        </div>
      </div>
    </ModalOverlay>
  );
}
