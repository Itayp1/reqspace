/**
 * "Send a request and wait for a Kafka message" (kafka-wait-spec), the part without Kafka: the setting, what is
 * wrong with it, how a message is compared, what is kept until the response arrives, and the texts of each state.
 */
import { queryJsonPath } from './jsonPath';
import type { RunTest } from './runReport';

export interface WaitCondition { in: 'json' | 'key' | 'header'; name: string; from: 'response' | 'text'; value: string }
export interface WaitForMessage {
  on: boolean;
  /** The saved Kafka connection (a request with method KAFKA); only the reference, never its sign-in. */
  connectionId: string;
  topic: string;
  /** "The first one that arrives": no conditions. */
  any: boolean;
  conditions: WaitCondition[];
  /** Seconds after the response, as typed. */
  seconds: string;
}
export interface KafkaMessage { partition: number; offset: string; key: string | null; value: string; headers: Record<string, string>; at?: number }

export const MAX_CONDITIONS = 5;
export const MAX_KEPT = 1000;
export const MAX_KEPT_BYTES = 10 * 1024 * 1024;
const SHOWN_OTHERS = 5;

export const emptyCondition = (): WaitCondition => ({ in: 'json', name: '', from: 'response', value: '' });
export const emptyWait = (): WaitForMessage => ({ on: false, connectionId: '', topic: '', any: false, conditions: [emptyCondition()], seconds: '10' });

/** Whatever was stored or imported, in the shape the app (and the server's strict schema) uses. */
export function cleanWait(w: any): WaitForMessage {
  return {
    on: !!w?.on,
    connectionId: String(w?.connectionId ?? ''),
    topic: String(w?.topic ?? ''),
    any: !!w?.any,
    conditions: (Array.isArray(w?.conditions) ? w.conditions : [emptyCondition()]).slice(0, MAX_CONDITIONS).map((c: any): WaitCondition => ({
      in: c?.in === 'key' || c?.in === 'header' ? c.in : 'json',
      name: String(c?.name ?? ''),
      from: c?.from === 'text' ? 'text' : 'response',
      value: String(c?.value ?? ''),
    })),
    seconds: String(w?.seconds ?? '10').slice(0, 10),
  };
}

const badPath = (path: string) => { try { queryJsonPath({}, path); return false; } catch { return true; } };

export interface WaitProblems { conn?: string; topic?: string; secs?: string; conds: (string | undefined)[] }

export const CONNECTION_GONE = 'This connection was deleted, or is not in this workspace. Choose another one.';
export const NOT_FILLED = 'Finish “Wait for a Kafka message” in Tests, or turn it off.';

export function waitProblems(w: WaitForMessage): WaitProblems {
  const secs = Number(w.seconds);
  return {
    conn: w.connectionId ? undefined : 'Choose a saved Kafka connection.',
    topic: w.topic.trim() ? undefined : 'Enter a topic.',
    secs: /^\s*\d+\s*$/.test(w.seconds) && secs >= 1 && secs <= 120 ? undefined : 'Enter 1 to 120 seconds.',
    conds: w.any ? [] : w.conditions.map((c) => {
      if (c.in !== 'key' && !c.name.trim()) return c.in === 'json' ? 'Enter the JSON path in the message.' : 'Enter the header name.';
      if (!c.value.trim()) return c.from === 'response' ? 'Enter the JSON path in the response.' : 'Enter the text to compare with.';
      if (c.in === 'json' && badPath(c.name)) return 'The JSON path in the message is not valid.';
      if (c.from === 'response' && badPath(c.value)) return 'The JSON path in the response is not valid.';
      return undefined;
    }),
  };
}
export const hasProblems = (p: WaitProblems) => !!(p.conn || p.topic || p.secs || p.conds.some(Boolean));

/** JSON with numbers of more than 15 digits kept as written (a double would round them). undefined: not JSON. */
export function parseExact(text: string): unknown {
  const kept = text.replace(/"(?:\\.|[^"\\])*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g, (t) => (t[0] !== '"' && t.replace(/[eE].*$/, '').replace(/\D/g, '').length > 15 ? `"${t}"` : t));
  try { JSON.parse(text); return JSON.parse(kept); } catch { return undefined; }
}

const asText = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v));
const pathTexts = (root: unknown, path: string) => queryJsonPath(root, path).filter((v) => v !== null && v !== undefined).map(asText);

/** A condition with what it must equal. */
export interface Expected { condition: WaitCondition; want: string[] }

export const conditionLabel = (c: WaitCondition) => (c.in === 'key' ? 'Key' : c.in === 'header' ? `Header ${c.name}` : c.name);

export interface Mismatch { label: string; have: string; want: string; notJson?: boolean }
export interface Other { message: KafkaMessage; why: Mismatch }

/** null when the message meets the condition. */
export function mismatch({ condition: c, want }: Expected, m: KafkaMessage, parsed: () => unknown): Mismatch | null {
  let have: string[] = [];
  if (c.in === 'key') have = m.key === null ? [] : [m.key];
  else if (c.in === 'header') have = Object.prototype.hasOwnProperty.call(m.headers, c.name) ? [m.headers[c.name]] : [];
  else {
    const json = parsed();
    if (json === undefined) return { label: c.name, have: '', want: want.join(', '), notJson: true };
    have = pathTexts(json, c.name);
  }
  return have.some((h) => want.includes(h)) ? null : { label: conditionLabel(c), have: have.length ? have.join(', ') : 'missing', want: want.join(', ') };
}

function firstMismatch(expected: Expected[], m: KafkaMessage): Mismatch | null {
  let json: { value: unknown } | undefined;
  const parsed = () => (json ??= { value: parseExact(m.value) }).value;
  for (const e of expected) {
    const why = mismatch(e, m, parsed);
    if (why) return why;
  }
  return null;
}

const bytesOf = (m: KafkaMessage) => new TextEncoder().encode(`${m.key ?? ''}${m.value}${Object.entries(m.headers).join('')}`).length;

/**
 * The race: a service can publish before it answers, while the expected value is known only from the response. So
 * every message is kept until the response arrives, and checked then; later ones are checked as they arrive.
 * `conditions`: text values already resolved. Messages failing a Text condition are not kept.
 */
export function createMatcher(conditions: WaitCondition[], any: boolean) {
  const used = any ? [] : conditions;
  const early: Expected[] = used.filter((c) => c.from === 'text').map((c) => ({ condition: c, want: [c.value] }));
  let expected: Expected[] | null = null;
  let kept: { message: KafkaMessage; bytes: number }[] = [];
  let bytes = 0;
  const state = { others: 0, last: [] as Other[], dropped: 0 };
  const other = (message: KafkaMessage, why: Mismatch) => {
    state.others++;
    state.last = [...state.last.slice(1 - SHOWN_OTHERS), { message, why }];
  };
  const check = (m: KafkaMessage): KafkaMessage | null => {
    const why = firstMismatch(expected!, m);
    if (why) { other(m, why); return null; }
    return m;
  };
  return {
    state,
    /** A message from the topic; the message itself when it is the one. */
    add(m: KafkaMessage): KafkaMessage | null {
      if (expected) return check(m);
      const why = firstMismatch(early, m);
      if (why) { other(m, why); return null; }
      const size = bytesOf(m);
      kept.push({ message: m, bytes: size });
      bytes += size;
      // The oldest go first: the message a request causes is one of the newest.
      while (kept.length > MAX_KEPT || bytes > MAX_KEPT_BYTES) {
        bytes -= kept.shift()!.bytes;
        state.dropped++;
      }
      return null;
    },
    /** The response arrived: what each condition must equal, then the kept messages. `missing`: a path with no value. */
    respond(body: string): { missing: string } | { hit: KafkaMessage | null } {
      const json = parseExact(body);
      const list: Expected[] = [];
      for (const c of used) {
        const want = c.from === 'text' ? [c.value] : json === undefined ? [] : pathTexts(json, c.value);
        if (!want.length) return { missing: c.value };
        list.push({ condition: c, want });
      }
      expected = list;
      const waiting = kept;
      kept = [];
      for (const { message } of waiting) { const hit = check(message); if (hit) return { hit }; }
      return { hit: null };
    },
    /** What the matched message was compared with. */
    expected: () => expected ?? [],
  };
}

export type WaitPhase = 'connecting' | 'sending' | 'waiting' | 'received' | 'timeout' | 'lost' | 'noval' | 'stopped' | 'noresp' | 'browser' | 'old' | 'connfail';

export interface WaitView {
  phase: WaitPhase;
  topic: string;
  seconds: number;
  /** The connection lost the broker and is reconnecting. */
  reconnecting?: boolean;
  others: number;
  last: Other[];
  dropped: number;
  hit?: KafkaMessage;
  /** From the moment the request was sent. */
  ms?: number;
  matched?: Expected[];
  missing?: string;
  /** Why it could not connect. */
  why?: string;
}

export const newView = (phase: WaitPhase, topic: string, seconds: number): WaitView => ({ phase, topic, seconds, others: 0, last: [], dropped: 0 });

export const DONE_PHASES: WaitPhase[] = ['received', 'timeout', 'lost', 'noval', 'stopped', 'noresp', 'browser', 'old', 'connfail'];

export const othersText = (n: number) => `${n} other ${n === 1 ? 'message' : 'messages'} arrived`;
export const NOT_CHECKED = 'The Kafka message was not checked.';
export const CONNECT_FAILED = 'Could not connect to Kafka, so the request was not sent';

/** The status line of each state. `waiting` has its counter added by the strip. */
export function waitText(v: WaitView): string {
  const t = v.topic;
  const dropped = v.dropped ? ` ${v.dropped} messages were not checked (only 1,000 messages or 10 MB are kept).` : '';
  switch (v.phase) {
    case 'connecting': return `Connecting to Kafka. The request is sent as soon as reqSpace is listening to ${t}.`;
    case 'sending': return `Listening to ${t}. Waiting for the response.`;
    case 'waiting': return v.reconnecting ? 'Connection to Kafka lost. Reconnecting…' : `Waiting for a message on ${t}`;
    case 'received': return `Message received on ${t} after ${v.ms} ms`;
    case 'timeout': return (v.others ? `No matching message on ${t} within ${v.seconds} s of the response. ${othersText(v.others)}.` : `No message arrived on ${t} within ${v.seconds} s of the response.`) + dropped;
    case 'lost': return `Kafka was disconnected when the time ran out, so a message on ${t} may have been missed.`;
    case 'noval': return `Could not look for the message: the response has no value at ${v.missing}.`;
    case 'stopped': return `You stopped waiting. ${NOT_CHECKED}`;
    case 'noresp': return `The request got no response, so the Kafka message was not checked.`;
    case 'browser': return `${NOT_CHECKED} This works only in the desktop app.`;
    case 'old': return `${NOT_CHECKED} Update the desktop app.`;
    case 'connfail': return `${CONNECT_FAILED}: ${v.why}`;
  }
}

export const waitName = (topic: string) => `Kafka message on ${topic}`;

/** The wait's line among the test results. A message that was not checked neither passes nor fails. */
export function waitTest(v: WaitView): RunTest {
  const name = waitName(v.topic);
  if (v.phase === 'received') return { name, passed: true, wait: true };
  const skipped = v.phase === 'stopped' || v.phase === 'noresp' || v.phase === 'browser' || v.phase === 'old';
  return { name, passed: false, wait: true, error: waitText(v), ...(skipped ? { skipped: true } : {}) };
}

/** The line under a runner row (and in the Console). */
export function waitLine(t: RunTest, ms?: number): string {
  if (t.passed) return `${t.name}: received${ms === undefined ? '' : ` after ${ms} ms`}`;
  return `${t.name}: ${t.skipped ? 'not checked' : t.error}`;
}
