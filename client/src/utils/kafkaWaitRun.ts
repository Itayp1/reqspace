/**
 * "Listen, send, match", shared by Send and the collection runner: connect before the request goes out, keep what
 * arrives, compare once the response is known, and release the connection on every way out.
 */
import api from '../api/axios';
import { useCollectionStore } from '../store/collectionStore';
import { useConsoleStore } from '../store/consoleStore';
import { resolveAllVariables } from './variables';
import { scriptHostRefused } from './scripts';
import { buildKafkaCfg, type KafkaCfg } from './kafkaCfg';
import { CONNECTION_GONE, DONE_PHASES, NOT_FILLED, createMatcher, hasProblems, newView, waitLine, waitProblems, waitTest, type KafkaMessage, type WaitCondition, type WaitForMessage, type WaitView } from './kafkaWait';

/** Whether this window can check a message: only a desktop app new enough to read without a producer. */
export function waitSupport(): 'ok' | 'old' | 'browser' {
  const e = (window as any).electron;
  return !e ? 'browser' : e.kafkaWait && e.connOpen ? 'ok' : 'old';
}

/** The setting of a request, when it is on. */
export const activeWait = (r: { settings?: { waitForMessage?: WaitForMessage } | null } | null | undefined) => (r?.settings?.waitForMessage?.on ? r.settings.waitForMessage : null);

export interface WaitPlan { cfg: KafkaCfg; topic: string; conditions: WaitCondition[]; any: boolean; seconds: number }

export interface WaitScope {
  collectionId?: string;
  iterationData?: Record<string, any>;
  localVariables?: Map<string, string>;
}

/** The saved connection, read with its sign-in. null: deleted, or not in this workspace. */
export async function loadConnection(id: string): Promise<any | null> {
  try {
    const { data } = await api.get(`/requests/${id}`);
    const here = useCollectionStore.getState().collections.some((c) => c._id === data?.collectionId);
    return here && data.method === 'KAFKA' ? data : null;
  } catch (err: any) {
    if (err?.response?.status === 404 || err?.response?.status === 403) return null;
    throw err;
  }
}

/** Only the brokers, sign-in, SSL and partition of the connection: no group, never from the beginning. */
export function connectionCfg(saved: any, scope: WaitScope = {}): KafkaCfg {
  const conn = saved.settings?.connection ?? {};
  const resolve = (text: string) => resolveAllVariables(text, saved.collectionId, scope.iterationData, scope.localVariables);
  return { ...buildKafkaCfg(saved.url || '', conn, conn.secrets ?? {}, resolve), groupId: undefined, fromBeginning: false };
}

export async function planWait(wait: WaitForMessage, scope: WaitScope): Promise<{ plan: WaitPlan } | { invalid: string } | { error: string }> {
  if (hasProblems(waitProblems(wait))) return { invalid: NOT_FILLED };
  let saved: any;
  try { saved = await loadConnection(wait.connectionId); } catch (err: any) { return { error: err?.message || 'Could not read the saved connection' }; }
  if (!saved) return { invalid: CONNECTION_GONE };
  const resolve = (text: string) => resolveAllVariables(text, scope.collectionId, scope.iterationData, scope.localVariables);
  const topic = resolve(wait.topic).trim();
  const cfg = { ...connectionCfg(saved, scope), topic };
  const refused = await scriptHostRefused(saved.url || '', () => cfg.brokers, saved.collectionId);
  if (refused) return { error: refused };
  const conditions = wait.conditions.map((c) => (c.from === 'text' ? { ...c, value: resolve(c.value) } : c));
  return { plan: { cfg, topic, conditions, any: wait.any, seconds: Number(wait.seconds) } };
}

export interface WaitSession {
  /** Settles once reqSpace is listening (null), or with why it is not. */
  opened: Promise<string | null>;
  /** The request is going out now. */
  sent: () => void;
  response: (body: string) => void;
  noResponse: () => void;
  /** "Stop waiting". */
  stop: () => void;
  /** Cancel, a new Send, a closed tab, a stopped run: close, and report nothing more. */
  dispose: () => void;
  view: () => WaitView;
  done: Promise<WaitView>;
}

let sessions = 0;

export function startWait(plan: WaitPlan, onChange: (v: WaitView) => void = () => {}): WaitSession {
  const electron = (window as any).electron;
  const id = `kafka-wait-${Date.now()}-${++sessions}`;
  const matcher = createMatcher(plan.conditions, plan.any);
  let view = newView('connecting', plan.topic, plan.seconds);
  let sentAt = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let finished = false;
  let closed = false; // the desktop app closed the reader by itself
  let finish!: (v: WaitView) => void;
  const done = new Promise<WaitView>((r) => { finish = r; });
  let cancelled!: (why: string) => void;
  const cancel = new Promise<string>((r) => { cancelled = r; });

  const update = (patch: Partial<WaitView>) => {
    view = { ...view, ...patch, others: matcher.state.others, last: matcher.state.last, dropped: matcher.state.dropped };
    onChange(view);
  };
  const release = () => {
    if (finished) return false;
    finished = true;
    clearTimeout(timer);
    off?.();
    void electron.connClose(id);
    cancelled('Canceled');
    return true;
  };
  const end = (patch: Partial<WaitView>) => {
    if (!release()) return;
    update(patch);
    if (view.phase !== 'connfail') {
      const test = waitTest(view);
      useConsoleStore.getState().addLog({ type: test.passed ? 'log' : 'warn', message: waitLine(test, view.ms) });
    }
    finish(view);
  };
  const hit = (m: KafkaMessage) => end({ phase: 'received', hit: m, ms: Math.max(0, (m.at ?? Date.now()) - sentAt), matched: matcher.expected() });

  // Listening to the events before the open: messages can arrive before it answers.
  const off: (() => void) | undefined = electron.onConnEvent((from: string, ev: any) => {
    if (from !== id || finished) return;
    if (ev.type === 'message') {
      const found = matcher.add({ partition: ev.partition, offset: ev.offset, key: ev.key, value: ev.value, headers: ev.headers ?? {}, at: Date.now() });
      if (found) hit(found);
      else update({});
    } else if (ev.type === 'error') update({ reconnecting: true });
    else if (ev.type === 'info') update({ reconnecting: false });
    else if (ev.type === 'closed') {
      closed = true;
      if (view.phase === 'waiting') end({ phase: 'lost' });
    }
  });

  const open: Promise<string | null> = Promise.resolve(electron.connOpen(id, 'kafka-wait', plan.cfg))
    .then((r: any) => (r?.ok ? null : String(r?.error || 'Could not connect')), (e: any) => String(e?.message ?? e));
  const opened = Promise.race([open, cancel]).then((why) => {
    if (why === null && !finished) update({ phase: 'sending' });
    else if (why !== null && !finished) end({ phase: 'connfail', why });
    return why;
  });
  onChange(view);

  return {
    opened,
    sent: () => { sentAt = Date.now(); },
    response: (body) => {
      if (finished) return;
      const r = matcher.respond(body);
      if ('missing' in r) return end({ phase: 'noval', missing: r.missing });
      if (r.hit) return hit(r.hit);
      if (closed) return end({ phase: 'lost' });
      update({ phase: 'waiting' });
      timer = setTimeout(() => end({ phase: view.reconnecting ? 'lost' : 'timeout' }), plan.seconds * 1000);
    },
    noResponse: () => end({ phase: 'noresp' }),
    stop: () => end({ phase: 'stopped' }),
    dispose: () => { if (release()) finish(view); },
    view: () => view,
    done,
  };
}

/** A view for a wait that never connects (browser, older desktop app). */
export const uncheckedView = (wait: WaitForMessage, scope: WaitScope): WaitView => newView(
  waitSupport() === 'old' ? 'old' : 'browser',
  resolveAllVariables(wait.topic, scope.collectionId, scope.iterationData, scope.localVariables),
  Number(wait.seconds),
);

export const isDone = (v: WaitView) => DONE_PHASES.includes(v.phase);
