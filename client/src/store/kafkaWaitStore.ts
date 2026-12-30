/** The wait for a Kafka message of each tab's last Send (the runner keeps its own, per row). */
import { create } from 'zustand';
import { useRequestStore } from './requestStore';
import { uncheckedView, planWait, startWait, waitSupport, activeWait, type WaitScope, type WaitSession } from '../utils/kafkaWaitRun';
import { newView, waitText, type WaitView } from '../utils/kafkaWait';

export interface TabWait {
  view: WaitView;
  /** The response this wait belongs to; until there is one, the tab is still sending. */
  response?: object | null;
  stop?: () => void;
  /** The saved connection (for "Open connection"). */
  connectionId: string;
}

export const useKafkaWaitStore = create<{ byTab: Record<string, TabWait | undefined>; showErrors: Record<string, boolean | undefined> }>(() => ({ byTab: {}, showErrors: {} }));

const sessions = new Map<string, WaitSession>();

const put = (tabId: string, patch: Partial<TabWait>) =>
  useKafkaWaitStore.setState((s) => ({ byTab: { ...s.byTab, [tabId]: { ...s.byTab[tabId], ...patch } as TabWait } }));

/** A new Send or a closed tab ends the old wait. */
export function endWait(tabId: string) {
  sessions.get(tabId)?.dispose();
  sessions.delete(tabId);
  if (useKafkaWaitStore.getState().byTab[tabId]) useKafkaWaitStore.setState((s) => { const byTab = { ...s.byTab }; delete byTab[tabId]; return { byTab }; });
}

export const stopForSettings = (tabId: string) => {
  useKafkaWaitStore.setState((s) => ({ showErrors: { ...s.showErrors, [tabId]: true } }));
  window.dispatchEvent(new CustomEvent('select-request-tab', { detail: 'Tests' }));
};

useRequestStore.subscribe((s, prev) => {
  if (s.tabs === prev.tabs) return;
  const open = new Set(s.tabs.map((t) => t.tabId));
  for (const id of Object.keys(useKafkaWaitStore.getState().byTab)) if (!open.has(id)) endWait(id);
});

export interface SendWait {
  /** Why the request must not be sent: `invalid` = the setting itself, `connfail` = Kafka cannot be reached. */
  notSent?: { kind: 'invalid' | 'connfail'; why: string };
  sent: () => void;
  answered: (body: string, status: number) => void;
  /** The request got no response (or was canceled). */
  failed: () => void;
  /** The response now on screen is the one this wait belongs to. */
  attach: () => void;
}

const NOTHING = { sent: () => {}, answered: () => {}, failed: () => {}, attach: () => {} };

/** Before the request goes out: listen. null: this request waits for nothing. Cancel releases the connection. */
export async function beginSendWait(tabId: string, request: Parameters<typeof activeWait>[0], scope: WaitScope, signal: AbortSignal): Promise<SendWait | null> {
  const wait = activeWait(request);
  if (!wait) return null;
  const attach = () => { if (useKafkaWaitStore.getState().byTab[tabId]) put(tabId, { response: useRequestStore.getState().responsesByTab[tabId] ?? null }); };

  if (waitSupport() !== 'ok') {
    const view = uncheckedView(wait, scope);
    return { ...NOTHING, attach, answered: (_body, status) => { if (status) put(tabId, { view, connectionId: wait.connectionId }); } };
  }

  put(tabId, { view: newView('connecting', wait.topic, Number(wait.seconds)), connectionId: wait.connectionId });
  const planned = await planWait(wait, scope);
  if (signal.aborted) { endWait(tabId); return NOTHING; }
  if ('invalid' in planned) { endWait(tabId); return { ...NOTHING, notSent: { kind: 'invalid', why: planned.invalid } }; }
  if ('error' in planned) {
    const view = { ...newView('connfail', wait.topic, Number(wait.seconds)), why: planned.error };
    put(tabId, { view });
    return { ...NOTHING, attach, notSent: { kind: 'connfail', why: waitText(view) } };
  }

  let answered = false;
  // startWait reports its first view before it returns.
  let session: WaitSession | undefined = undefined;
  session = startWait(planned.plan, (view) => {
    if (session && sessions.get(tabId) === session) put(tabId, { view, stop: view.phase === 'waiting' ? session.stop : undefined });
  });
  sessions.set(tabId, session);
  put(tabId, { view: session.view(), connectionId: wait.connectionId });
  const cancel = () => { if (!answered) endWait(tabId); };
  signal.addEventListener('abort', cancel, { once: true });

  const why = await session.opened;
  if (signal.aborted) return NOTHING;
  if (why !== null) {
    sessions.delete(tabId);
    return { ...NOTHING, attach, notSent: { kind: 'connfail', why: waitText(session.view()) } };
  }
  return {
    attach,
    sent: session.sent,
    answered: (body, status) => {
      answered = true;
      if (status) session.response(body);
      else session.noResponse();
    },
    failed: () => {
      if (answered) return;
      if (signal.aborted) endWait(tabId);
      else session.noResponse();
    },
  };
}
