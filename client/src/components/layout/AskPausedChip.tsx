/** "Not asking · 9 min" in the top bar while "Don't ask again" lasts; a click turns the question back on. */
import { useEffect, useState } from 'react';
import { Clock } from 'lucide-react';
import { useEnvironmentStore, type Environment } from '../../store/environmentStore';
import { useToastStore } from '../../store/toastStore';

export function AskPausedChip({ env }: { env: Environment | undefined }) {
  const pause = useEnvironmentStore((s) => s.askPause);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!pause) return;
    const tick = () => {
      if (Date.now() >= pause.until) useEnvironmentStore.getState().resumeAsking();
      else setNow(Date.now());
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [pause]);
  if (!pause || !env || pause.envId !== env._id) return null;
  const minutes = Math.max(1, Math.ceil((pause.until - now) / 60_000));
  return (
    <button type="button" data-testid="env-paused"
      title={`${env.name} does not ask before sending for ${minutes} more min. Click to ask again now.`}
      aria-label={`Not asking for ${minutes} more minutes. Ask again now`}
      onClick={() => {
        useEnvironmentStore.getState().resumeAsking();
        useToastStore.getState().addToast('info', `${env.name} asks before sending again`);
      }}
      className="shrink-0 inline-flex items-center gap-1 h-7 pointer-coarse:h-9 px-2 rounded-full border border-border bg-background text-xs text-text whitespace-nowrap hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus">
      <Clock size={13} aria-hidden="true" />
      <span className="max-sm:hidden">Not asking ·</span> {minutes} min
    </button>
  );
}
