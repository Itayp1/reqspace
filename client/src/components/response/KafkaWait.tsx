/** What a wait for a Kafka message shows next to the response: the status strip, the Kafka tab, "not sent". */
import { useEffect, useMemo, useState } from 'react';
import { CircleAlert, CircleCheck, Info, Loader2 } from 'lucide-react';
import { useKafkaWaitStore, type TabWait } from '../../store/kafkaWaitStore';
import { useRequestStore } from '../../store/requestStore';
import { useExtensionStore } from '../../store/extensionStore';
import api from '../../api/axios';
import { CONNECT_FAILED, DONE_PHASES, conditionLabel, othersText, waitTest, waitText, type KafkaMessage } from '../../utils/kafkaWait';
import type { RunTest } from '../../utils/runReport';
import { Button } from '../ui/Button';

/** The wait of this tab, when it belongs to what is on screen (or the tab is still sending). */
export function useTabWait(tabId: string, response: object | null | undefined, sending: boolean): TabWait | undefined {
  const wait = useKafkaWaitStore((s) => (tabId ? s.byTab[tabId] : undefined));
  return wait && (sending || (!!wait.response && wait.response === response)) ? wait : undefined;
}

/** Whether the Kafka tab has anything to show. */
export const hasKafkaTab = (wait: TabWait | undefined) => !!wait && !['connecting', 'noval', 'noresp', 'browser', 'old', 'connfail'].includes(wait.view.phase);

export type ShownTest = RunTest & { pending?: boolean };

/** The test results with the wait's line: "Kafka message on orders". */
export function useWaitTests(tests: ShownTest[] | undefined, wait: TabWait | undefined): ShownTest[] | undefined {
  return useMemo(() => {
    if (!wait || wait.view.phase === 'connfail') return tests;
    const done = DONE_PHASES.includes(wait.view.phase);
    const line = waitTest(wait.view);
    return [...(tests ?? []), done ? line : { name: line.name, passed: false, wait: true, pending: true }];
  }, [tests, wait]);
}

const link = 'underline text-text shrink-0';

export function KafkaWaitStrip({ wait, onView, viewing }: { wait: TabWait; onView?: () => void; viewing?: boolean }) {
  const v = wait.view;
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    setSeconds(0);
    if (v.phase !== 'waiting') return;
    const t = setInterval(() => setSeconds((s) => Math.min(v.seconds, s + 1)), 1000);
    return () => clearInterval(t);
  }, [v.phase, v.seconds]);
  if (v.phase === 'connfail') return null;
  const bad = v.phase === 'timeout' || v.phase === 'lost' || v.phase === 'noval';
  const busy = v.phase === 'connecting' || v.phase === 'sending' || v.phase === 'waiting';
  return (
    <div role="status" data-testid="kafka-wait-status" data-phase={v.phase}
      className={`flex flex-wrap items-center gap-x-2 gap-y-1 px-3 py-1.5 border-b border-border text-xs text-left w-full ${bad ? 'bg-danger-subtle text-danger' : v.phase === 'received' ? 'bg-success-subtle text-success' : 'bg-surface text-text-muted'}`}>
      {busy ? <Loader2 size={14} className="animate-spin shrink-0" aria-hidden="true" /> : bad ? <CircleAlert size={14} className="shrink-0" aria-hidden="true" /> : v.phase === 'received' ? <CircleCheck size={14} className="shrink-0" aria-hidden="true" /> : <Info size={14} className="shrink-0" aria-hidden="true" />}
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        {waitText(v)}
        {v.phase === 'waiting' && <span aria-hidden="true" data-testid="kafka-wait-elapsed"> · {seconds} s of {v.seconds} s{v.others ? ` · ${othersText(v.others)}` : ''}</span>}
      </span>
      {v.phase === 'waiting' && wait.stop && <button type="button" data-testid="kafka-wait-stop" className={link} onClick={wait.stop}>Stop waiting</button>}
      {onView && !viewing && (v.phase === 'received' || (v.phase === 'timeout' && v.others > 0)) && (
        <button type="button" data-testid="kafka-wait-view" className={link} onClick={onView}>{v.phase === 'received' ? 'View message' : 'See what arrived'}</button>
      )}
      {(v.phase === 'browser' || v.phase === 'old') && (
        <button type="button" data-testid="kafka-wait-getapp" className={link} onClick={() => useExtensionStore.getState().setShowDownloadModal(true)}>{v.phase === 'old' ? 'Update the desktop app' : 'Get the desktop app'}</button>
      )}
      {v.phase === 'lost' && <button type="button" data-testid="kafka-wait-again" className={link} onClick={() => document.querySelector<HTMLElement>('[data-testid="request-send-btn"]')?.click()}>Send again</button>}
      {v.phase === 'noval' && <button type="button" data-testid="kafka-wait-open" className={link} onClick={() => window.dispatchEvent(new CustomEvent('select-request-tab', { detail: 'Tests' }))}>Open Tests</button>}
    </div>
  );
}

const pretty = (value: string) => { try { return JSON.stringify(JSON.parse(value), null, 2); } catch { return value; } };
const isJson = (value: string) => { try { JSON.parse(value); return true; } catch { return false; } };
const PRE = 'whitespace-pre-wrap break-all font-mono text-xs bg-surface border border-border rounded p-2';

function Message({ topic, m }: { topic: string; m: KafkaMessage }) {
  const rows: [string, string][] = [['Topic', topic], ['Partition', String(m.partition)], ['Offset', m.offset], ['Key', m.key ?? '(none)'], ...Object.entries(m.headers).map(([k, v]): [string, string] => [`Header ${k}`, v])];
  return (
    <div className="flex flex-col gap-2">
      <dl className="grid grid-cols-[minmax(0,max-content)_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-xs">
        {rows.map(([k, v]) => <div key={k} className="contents"><dt className="text-text-muted break-all">{k}</dt><dd className="font-mono text-text break-all">{v}</dd></div>)}
      </dl>
      {!isJson(m.value) && <p className="text-xs text-text-muted">Not JSON, so its JSON path cannot be checked</p>}
      <pre data-testid="kafka-wait-message" className={PRE}>{pretty(m.value)}</pre>
    </div>
  );
}

export function KafkaMessageTab({ wait }: { wait: TabWait }) {
  const v = wait.view;
  return (
    <div data-testid="kafka-wait-tab" className="h-full overflow-auto p-3 flex flex-col gap-3 text-sm text-text">
      {v.hit ? (<>
        <Message topic={v.topic} m={v.hit} />
        {v.matched?.map(({ condition, want }, i) => (
          <p key={i} data-testid="kafka-wait-matched" className="text-xs"><b>Matched</b> <span className="font-mono break-all">{conditionLabel(condition)} = {want.join(', ')}</span></p>
        ))}
      </>) : !v.last.length ? (
        <p className="text-text-muted">{v.phase === 'waiting' || v.phase === 'sending' ? 'Nothing has arrived yet.' : 'No message to show.'}</p>
      ) : (<>
        <p>These arrived on <b>{v.topic}</b> and did not match{v.others > v.last.length ? `. Showing the last ${v.last.length} of ${v.others}` : ''}.</p>
        {v.last.map(({ message, why }) => (
          <details key={`${message.partition}-${message.offset}`} data-testid="kafka-wait-other" className="border border-border rounded p-2">
            <summary className="cursor-pointer text-xs break-all">
              {why.notJson ? 'Not JSON, so its JSON path cannot be checked' : <><span className="font-mono">{why.label}</span> was <b className="font-mono">{why.have}</b>, expected <b className="font-mono">{why.want}</b></>}
            </summary>
            <div className="mt-2"><Message topic={v.topic} m={message} /></div>
          </details>
        ))}
      </>)}
    </div>
  );
}

async function openConnection(id: string) {
  const { data } = await api.get(`/requests/${id}`);
  useRequestStore.getState().setActiveRequest({ ...data, tabType: 'connection', connection: data.settings?.connection ?? {} });
}

/** Kafka could not be reached: the request was not sent. */
export function KafkaNotSent({ wait }: { wait: TabWait }) {
  const press = (selector: string) => document.querySelector<HTMLElement>(selector)?.click();
  return (
    <div className="flex-1 min-w-0 flex flex-col h-full bg-background border-l border-border overflow-auto">
      <div className="border-b border-border px-3 py-2 text-xs">
        <span data-testid="response-status" className="inline-flex items-center rounded-md px-2 h-6 font-semibold bg-danger-subtle text-danger">Not sent</span>
      </div>
      <div role="alert" data-testid="kafka-wait-connfail" className="p-4 flex flex-col gap-2 text-sm text-text max-w-2xl">
        <h3 className="text-base font-semibold">{CONNECT_FAILED}</h3>
        <p className="[overflow-wrap:anywhere]">{wait.view.why}</p>
        <p className="text-text-muted">Sending it now would create data with nobody listening for the message.</p>
        <div className="flex flex-wrap gap-2 mt-2">
          <Button size="sm" variant="secondary" data-testid="kafka-wait-retry" onClick={() => press('[data-testid="request-send-btn"]')}>Try again</Button>
          <Button size="sm" variant="secondary" data-testid="kafka-wait-plain" onClick={() => window.dispatchEvent(new Event('reqspace:send-without-wait'))}>Send without waiting</Button>
          {wait.connectionId && <Button size="sm" variant="secondary" data-testid="kafka-wait-openconn" onClick={() => void openConnection(wait.connectionId).catch(() => {})}>Open connection</Button>}
        </div>
      </div>
    </div>
  );
}
