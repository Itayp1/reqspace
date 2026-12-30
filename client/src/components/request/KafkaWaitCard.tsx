/** "Wait for a Kafka message" at the top of the request's Tests tab (kafka-wait-spec). */
import { useEffect, useRef, useState } from 'react';
import { Info, Plus, X } from 'lucide-react';
import { useRequestStore } from '../../store/requestStore';
import { useCollectionStore } from '../../store/collectionStore';
import { useAuthStore } from '../../store/authStore';
import { useExtensionStore } from '../../store/extensionStore';
import { useKafkaWaitStore } from '../../store/kafkaWaitStore';
import api from '../../api/axios';
import { CONNECTION_GONE, MAX_CONDITIONS, cleanWait, emptyCondition, emptyWait, waitProblems, type WaitCondition, type WaitForMessage } from '../../utils/kafkaWait';
import { connectionCfg, loadConnection, waitSupport } from '../../utils/kafkaWaitRun';
import { scriptHostRefused } from '../../utils/scripts';
import { Button, IconButton } from '../ui/Button';

interface Saved { id: string; name: string; where: string }

/** The saved Kafka connections of the workspace: requests with method KAFKA. null while loading. */
function useKafkaConnections(on: boolean): Saved[] | null {
  const workspaceId = useAuthStore((s) => s.activeWorkspace?._id);
  const [list, setList] = useState<Saved[] | null>(null);
  useEffect(() => {
    if (!on || !workspaceId) return;
    let live = true;
    api.get(`/workspaces/${workspaceId}/tree`).then(({ data }) => {
      if (!live) return;
      const folders = new Map<string, any>((data.folders ?? []).map((f: any) => [f._id, f]));
      const where = (r: any) => {
        const names: string[] = [];
        for (let f = folders.get(r.folderId), n = 0; f && n < 50; f = folders.get(f.parentFolderId), n++) names.unshift(f.name);
        return [(data.collections ?? []).find((c: any) => c._id === r.collectionId)?.name ?? '', ...names].join(' › ');
      };
      setList((data.requests ?? []).filter((r: any) => r.method === 'KAFKA').map((r: any) => ({ id: r._id, name: r.name, where: where(r) })));
    }).catch(() => { if (live) setList([]); });
    return () => { live = false; };
  }, [on, workspaceId]);
  return list;
}

const openNewConnection = () => {
  const store = useRequestStore.getState();
  store.newConnectionTab();
  if (useRequestStore.getState().activeRequest?.tabType === 'connection') useRequestStore.getState().updateActiveRequest({ method: 'KAFKA' });
};

const FIELD = 'px-2 h-8 bg-surface text-text border rounded text-sm min-w-0';
const border = (bad?: string) => (bad ? 'border-danger' : 'border-border');

export function KafkaWaitCard() {
  const request = useRequestStore((s) => s.activeRequest);
  const update = useRequestStore((s) => s.updateActiveRequest);
  const tabId = request?.tabId ?? '';
  const stored = request?.settings?.waitForMessage;
  const w = stored ?? emptyWait();
  const support = waitSupport();
  const showErrors = useKafkaWaitStore((s) => !!s.showErrors[tabId]);
  const connections = useKafkaConnections(w.on);
  const [topics, setTopics] = useState<string[]>([]);
  const form = useRef<HTMLDivElement>(null);
  const collectionsLoaded = useCollectionStore((s) => s.collections.length);

  const set = (patch: Partial<WaitForMessage>) => update({ settings: { ...request?.settings, waitForMessage: cleanWait({ ...w, ...patch }) } });
  const setCondition = (i: number, patch: Partial<WaitCondition>) => set({ conditions: w.conditions.map((c, n) => (n === i ? { ...c, ...patch } : c)) });

  const gone = !!w.connectionId && !!connections && !connections.some((c) => c.id === w.connectionId);
  const problems = waitProblems(w);
  const shown = { ...(showErrors ? problems : { conds: [] as (string | undefined)[], conn: undefined, topic: undefined, secs: undefined }), ...(gone ? { conn: CONNECTION_GONE } : {}) };

  // After a Send that was stopped: the first wrong field gets the focus.
  useEffect(() => {
    if (!showErrors || !connections) return;
    form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [showErrors, !!connections]);

  // Topic suggestions from the broker (desktop app). Quiet: a broker that does not answer just suggests nothing.
  useEffect(() => {
    setTopics([]);
    const electron = (window as any).electron;
    if (!w.on || support !== 'ok' || !w.connectionId || !collectionsLoaded) return;
    let live = true;
    void (async () => {
      const saved = await loadConnection(w.connectionId);
      if (!saved || !live) return;
      const cfg = connectionCfg(saved);
      if (await scriptHostRefused(saved.url || '', () => cfg.brokers, saved.collectionId)) return;
      const r = await electron.kafkaList(cfg);
      if (live && r?.ok) setTopics(r.data.topics);
    })().catch(() => {});
    return () => { live = false; };
  }, [w.on, w.connectionId, support, collectionsLoaded]);

  const choose = async (id: string) => {
    if (id === 'new') { openNewConnection(); return; }
    set({ connectionId: id });
    if (!id) return;
    const saved = await loadConnection(id).catch(() => null);
    const topic = saved?.settings?.connection?.kafkaTopic;
    const now = useRequestStore.getState().activeRequest;
    if (topic && now?.tabId === tabId && now.settings?.waitForMessage?.connectionId === id) {
      update({ settings: { ...now.settings, waitForMessage: { ...now.settings.waitForMessage, topic } } });
    }
  };

  // Outside the desktop app it shows only on a request that already has a wait.
  if (support !== 'ok' && !stored) return null;

  const error = (key: string, text?: string) => text && <p role="alert" data-testid={`kafka-wait-err-${key}`} className="text-xs text-danger mt-1 w-full">{text}</p>;

  return (
    <section data-testid="kafka-wait" aria-label="Wait for a Kafka message" className="shrink-0 border border-border rounded-md p-3 flex flex-col gap-3 text-sm">
      <label className="flex items-start gap-2">
        <input type="checkbox" data-testid="kafka-wait-on" className="accent-primary mt-1" checked={w.on} onChange={(e) => set({ on: e.target.checked })} />
        <span>
          <b className="font-semibold text-text">Wait for a Kafka message</b>
          <span className="block text-xs text-text-muted">After Send, check that the message you expect arrives on a topic. The result counts as a test.</span>
        </span>
      </label>
      {w.on && (<div ref={form} className="flex flex-col gap-3">
        {support !== 'ok' && (
          <div role="note" data-testid="kafka-wait-browser-note" className="flex flex-wrap items-center gap-2 p-2 rounded border border-border bg-surface text-xs text-text-muted">
            <Info size={14} aria-hidden="true" />
            <span className="min-w-0 flex-1">This runs only in the desktop app. {support === 'old' ? 'With this version of it' : 'In the browser'} the request is sent, and the message is not checked.</span>
            <button type="button" className="underline text-text" onClick={() => useExtensionStore.getState().setShowDownloadModal(true)}>{support === 'old' ? 'Update the desktop app' : 'Get the desktop app'}</button>
          </div>
        )}
        {connections?.length === 0 ? (
          <div data-testid="kafka-wait-empty" className="flex flex-wrap items-center gap-2 p-2 rounded border border-border bg-surface text-xs">
            <span className="min-w-0 flex-1 text-text-muted">There are no saved Kafka connections in this workspace. Save one first, then choose it here.</span>
            <Button size="sm" variant="secondary" data-testid="kafka-wait-new" aria-invalid={showErrors} onClick={openNewConnection}>New Kafka connection</Button>
          </div>
        ) : (
          <div className="grid grid-cols-[7rem_minmax(0,1fr)] max-sm:grid-cols-1 gap-x-3 gap-y-2 items-start">
            <label htmlFor="kafka-wait-conn" className="pt-1.5 text-text-muted">Connection</label>
            <div>
              <select id="kafka-wait-conn" data-testid="kafka-wait-connection" aria-invalid={!!shown.conn} className={`${FIELD} ${border(shown.conn)} w-full max-w-md`}
                value={w.connectionId} onChange={(e) => void choose(e.target.value)}>
                {(!w.connectionId || gone) && <option value={w.connectionId}>Choose a connection…</option>}
                {connections?.map((c) => <option key={c.id} value={c.id}>{c.name} · {c.where}</option>)}
                <option value="new">New Kafka connection…</option>
              </select>
              {error('conn', shown.conn)}
            </div>
            <label htmlFor="kafka-wait-topic" className="pt-1.5 text-text-muted">Topic</label>
            <div>
              <input id="kafka-wait-topic" data-testid="kafka-wait-topic" list="kafka-wait-topics" autoComplete="off" spellCheck={false} placeholder="Topic"
                aria-invalid={!!shown.topic} className={`${FIELD} ${border(shown.topic)} w-full max-w-md`} value={w.topic} onChange={(e) => set({ topic: e.target.value })} />
              <datalist id="kafka-wait-topics">{topics.map((t) => <option key={t} value={t} />)}</datalist>
              {error('topic', shown.topic)}
            </div>
            <span className="pt-1 text-text-muted">Message</span>
            <div role="radiogroup" aria-label="Message" className="flex flex-col gap-1">
              <label className="flex items-center gap-2 py-1">
                <input type="radio" data-testid="kafka-wait-match" className="accent-primary" checked={!w.any} onChange={() => set({ any: false })} />
                One that matches{w.conditions.length > 1 ? ' all of these' : ''}
              </label>
              {!w.any && (
                <div className="pl-6 max-sm:pl-0 flex flex-col gap-2 items-start">
                  {w.conditions.map((c, i) => (
                    <div key={i} data-testid={`kafka-wait-cond-${i}`} className="flex flex-wrap items-center gap-2 w-full">
                      <select aria-label="Part of the message" data-testid={`kafka-wait-in-${i}`} className={`${FIELD} border-border`} value={c.in} onChange={(e) => setCondition(i, { in: e.target.value as WaitCondition['in'] })}>
                        <option value="json">JSON path</option><option value="key">Key</option><option value="header">Header</option>
                      </select>
                      {c.in !== 'key' && (
                        <input aria-label={c.in === 'json' ? 'JSON path in the message' : 'Header name'} data-testid={`kafka-wait-name-${i}`} spellCheck={false}
                          placeholder={c.in === 'json' ? '$.orderId' : 'Header name'} aria-invalid={!!shown.conds[i] && !c.name.trim()}
                          className={`${FIELD} ${border(shown.conds[i])} flex-1 basis-32 font-mono`} value={c.name} onChange={(e) => setCondition(i, { name: e.target.value })} />
                      )}
                      <span className="text-text-muted text-xs">equals</span>
                      <select aria-label="Compare with" data-testid={`kafka-wait-from-${i}`} className={`${FIELD} border-border`} value={c.from} onChange={(e) => setCondition(i, { from: e.target.value as WaitCondition['from'] })}>
                        <option value="response">Response JSON path</option><option value="text">Text</option>
                      </select>
                      <input aria-label={c.from === 'response' ? 'JSON path in the response' : 'Text'} data-testid={`kafka-wait-value-${i}`} spellCheck={false}
                        placeholder={c.from === 'response' ? '$.id' : 'Text or {{variable}}'} aria-invalid={!!shown.conds[i] && (c.in === 'key' || !!c.name.trim())}
                        className={`${FIELD} ${border(shown.conds[i])} flex-1 basis-32 font-mono`} value={c.value} onChange={(e) => setCondition(i, { value: e.target.value })} />
                      {w.conditions.length > 1 && (
                        <IconButton size="sm" data-testid={`kafka-wait-del-${i}`} aria-label="Remove condition" title="Remove condition" onClick={() => set({ conditions: w.conditions.filter((_, n) => n !== i) })}>
                          <X size={14} aria-hidden="true" />
                        </IconButton>
                      )}
                      {error(`c${i}`, shown.conds[i])}
                    </div>
                  ))}
                  {w.conditions.length < MAX_CONDITIONS && (
                    <button type="button" data-testid="kafka-wait-add" className="inline-flex items-center gap-1 text-xs underline" onClick={() => set({ conditions: [...w.conditions, emptyCondition()] })}>
                      <Plus size={14} aria-hidden="true" /> Add condition
                    </button>
                  )}
                </div>
              )}
              <label className="flex items-center gap-2 py-1">
                <input type="radio" data-testid="kafka-wait-any" className="accent-primary" checked={w.any} onChange={() => set({ any: true })} />
                The first one that arrives
              </label>
            </div>
            <label htmlFor="kafka-wait-secs" className="pt-1.5 text-text-muted">Wait up to</label>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <input id="kafka-wait-secs" data-testid="kafka-wait-seconds" inputMode="numeric" aria-invalid={!!shown.secs} className={`${FIELD} ${border(shown.secs)} w-20`} value={w.seconds} onChange={(e) => set({ seconds: e.target.value })} />
                <span className="text-text-muted">seconds after the response</span>
              </div>
              {error('secs', shown.secs)}
            </div>
          </div>
        )}
        <p className="text-xs text-text-muted">reqSpace only reads the topic. Your services still get every message.</p>
      </div>)}
    </section>
  );
}
