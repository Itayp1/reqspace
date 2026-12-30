/** The one question before sending (environment-color-spec): the Send, the runner and the load test all ask here. */
import { create } from 'zustand';
import { useEnvironmentStore } from './environmentStore';
import { asksBefore, changesData, shownAddress } from '../utils/envSettings';

export interface Question {
  kind: 'send' | 'run' | 'load';
  envId: string;
  method?: string;
  address?: string;
  count?: number;
  concurrency?: number;
  /** Runner: "1 POST, 1 DELETE", empty when nothing selected can change data. */
  changes?: string;
}

export const useAskStore = create<{ question: (Question & { answer: (ok: boolean) => void }) | null }>(() => ({ question: null }));

/** Opens the question and waits for the answer. A second one while it is open is a no. */
export function askFirst(q: Question): Promise<boolean> {
  if (useAskStore.getState().question) return Promise.resolve(false);
  return new Promise((resolve) => {
    useAskStore.setState({ question: { ...q, answer: (ok) => { useAskStore.setState({ question: null }); resolve(ok); } } });
  });
}

const environment = (id: string | null) => useEnvironmentStore.getState().environments.find((e) => e._id === id);

/** The question this Send needs, or null to send at once. */
export function sendQuestion(request: { method: string; url: string; collectionId?: string }): Question | null {
  const { activeEnvironmentId, askPause } = useEnvironmentStore.getState();
  const env = environment(activeEnvironmentId);
  if (!env || !asksBefore(env, request.method)) return null;
  if (askPause && askPause.envId === env._id && Date.now() < askPause.until) return null;
  return { kind: 'send', envId: env._id, method: request.method, address: shownAddress(request.url, request.collectionId) };
}

/** A run: asked once, by the runner's environment, only when one of the requests would ask. */
export function askRun(envId: string | null, requests: { method?: string }[], times: number): Promise<boolean> {
  const env = environment(envId);
  const method = (r: { method?: string }) => r.method || 'GET';
  if (!env || !requests.some((r) => asksBefore(env, method(r)))) return Promise.resolve(true);
  const kinds = new Map<string, number>();
  for (const r of requests) if (changesData(method(r))) kinds.set(method(r), (kinds.get(method(r)) ?? 0) + times);
  return askFirst({ kind: 'run', envId: env._id, count: requests.length * times, changes: [...kinds].map(([m, n]) => `${n} ${m}`).join(', ') });
}

/** A load test asks whenever the environment asks at all, for GET too: the volume is the risk. */
export function askLoadTest(request: { method: string; url: string; collectionId?: string }, count: number, concurrency: number): Promise<boolean> {
  const env = environment(useEnvironmentStore.getState().activeEnvironmentId);
  if (!env?.askBeforeSend) return Promise.resolve(true);
  return askFirst({ kind: 'load', envId: env._id, method: request.method, address: shownAddress(request.url, request.collectionId), count, concurrency });
}
