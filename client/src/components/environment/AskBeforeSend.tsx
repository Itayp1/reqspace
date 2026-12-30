/** The question before sending, for the Send, the runner and the load test (mounted once). */
import { useEffect, useState } from 'react';
import { ConfirmModal } from '../common/ConfirmModal';
import { useAskStore } from '../../store/askStore';
import { ASK_PAUSE_MINUTES, useEnvironmentStore } from '../../store/environmentStore';
import { envLine } from '../../utils/envSettings';
import { EnvDot } from './EnvMark';

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

export function AskBeforeSendHost() {
  const question = useAskStore((s) => s.question);
  const env = useEnvironmentStore((s) => s.environments.find((e) => e._id === question?.envId));
  const activeId = useEnvironmentStore((s) => s.activeEnvironmentId);
  const [pause, setPause] = useState(false);
  // Deleted, or switched away from: the question closes and nothing is sent. (A run has its own environment.)
  const gone = !!question && (!env || (question.kind !== 'run' && activeId !== question.envId));
  useEffect(() => { setPause(false); }, [question]);
  useEffect(() => { if (gone) question!.answer(false); }, [gone, question]);
  if (!question || !env || gone) return null;

  const { kind, method, address, count = 1, concurrency, changes } = question;
  const name = <bdi>{env.name}</bdi>;
  const title = kind === 'send' ? <>Send {method} to {name}?</>
    : kind === 'run' ? <>Run {plural(count, 'request')} on {name}?</>
    : <>Send {plural(count, 'request')} to {name}?</>;
  const answer = (ok: boolean) => {
    if (ok && pause) useEnvironmentStore.getState().pauseAsking(env._id);
    question.answer(ok);
  };

  return (
    <ConfirmModal
      testId="ask-dialog"
      className={`max-w-md max-h-full overflow-y-auto ${envLine(env)}`}
      title={title}
      message=""
      confirmLabel={kind === 'send' ? `Send ${method}` : kind === 'run' ? 'Run' : 'Start'}
      confirmTestId="ask-send"
      cancelTestId="ask-cancel"
      enterConfirms={false}
      noDoubleClick
      onConfirm={() => answer(true)}
      onCancel={() => answer(false)}
    >
      <div className="flex flex-col gap-1.5 mb-4 p-3 rounded-md border border-border bg-surface text-sm">
        <span className="flex items-center gap-2 font-semibold min-w-0"><EnvDot env={env} /><bdi className="min-w-0 [overflow-wrap:anywhere]">{env.name}</bdi></span>
        {kind === 'run'
          ? <span data-testid="ask-changes">{changes ? `Can change data: ${changes}.` : 'None of them can change data.'}</span>
          : <span data-testid="ask-url" dir="ltr" className="font-mono text-xs break-all max-h-24 overflow-y-auto">{method} {address}</span>}
        {kind === 'load' && <span className="text-text-muted">{concurrency} at a time</span>}
      </div>
      {kind === 'send' && (
        <label className="flex items-start gap-2.5 mb-6 text-sm text-text cursor-pointer">
          <input type="checkbox" data-testid="ask-pause" className="mt-1 accent-primary shrink-0" checked={pause} onChange={(e) => setPause(e.target.checked)} />
          <span>Don't ask again for {ASK_PAUSE_MINUTES} minutes<small className="block text-xs text-text-muted">Only for you, in this window. Ends early if you switch environment or reload.</small></span>
        </label>
      )}
    </ConfirmModal>
  );
}
