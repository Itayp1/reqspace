import type { OversizedResponse, Transport, TransportRequest, TransportResponse } from './types';
import { MAX_RESPONSE_BYTES, bufferedBody } from './browser';

/** The first extension version that takes file bodies (sent to it in chunks). */
export const EXTENSION_FILES_VERSION = '1.4.0';

/** The first extension version that honours the timeout and "Follow redirects: off". */
const EXTENSION_SETTINGS_VERSION = '1.5.0';

const olderThan = (version: string, min: string) => version.localeCompare(min, undefined, { numeric: true }) < 0;
const sendsFiles = (body: any) => !!body?._isBinary || !!body?._isFormData && body.items.some((i: any) => i.type === 'file');

/** Thrown by ExtensionTransport when the extension is not installed/enabled. */
export const EXTENSION_NOT_INSTALLED_ERROR = 'EXTENSION_NOT_INSTALLED';

let extensionVersion: string | null = null;
let extensionBlocked = false;
const listeners = new Set<() => void>();
/** Re-renders subscribers when the extension reports installed / not allowed for this origin. */
export function onExtensionStatus(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn); }; }
/** The extension is installed but this site's origin is not in its allowlist. */
export function isExtensionBlocked(): boolean { return extensionBlocked && extensionVersion === null; }
/** Asks the extension to add this origin (it shows its own confirmation). */
export function requestExtensionOrigin() { window.postMessage({ source: 'reqspace-client', type: 'REQSPACE_ADD_ORIGIN' }, '*'); }
let pendingRequests: Map<string, (res: TransportResponse) => void> = new Map();

/** A response whose body arrives as REQSPACE_CHUNK messages; the extension pauses after a window of unacked chunks. */
interface BodyStream {
  head: any;
  chunks: Uint8Array[];
  total: number;
  ended: boolean;
  capped: boolean;
  resolve: (res: TransportResponse) => void;
  oversized?: OversizedResponse;
  sink?: { write(c: Uint8Array): Promise<void> };
  chain: Promise<void>;
  finish?: () => void;
  fail?: (message: string) => void;
}
const streams = new Map<string, BodyStream>();
const ack = (id: string) => window.postMessage({ source: 'reqspace-client', type: 'REQSPACE_ACK', id }, '*');
const cancel = (id: string) => window.postMessage({ source: 'reqspace-client', type: 'REQSPACE_CANCEL', id }, '*');

function startStream(id: string, head: any, resolve: (res: TransportResponse) => void) {
  const s: BodyStream = { head, chunks: [], total: 0, ended: false, capped: false, resolve, chain: Promise.resolve() };
  streams.set(id, s);
  // A declared size over the cap is known up front: take nothing, so the extension stalls after its first window.
  if ((head.size || 0) > MAX_RESPONSE_BYTES) capStream(id, s);
}

function streamBase(s: BodyStream) {
  const { head } = s;
  return { status: head.status, statusText: head.statusText, headers: head.headers, responseTime: head.time ?? 0 };
}

function capStream(id: string, s: BodyStream) {
  s.capped = true;
  const picker = (window as any).showSaveFilePicker as undefined | ((o: { suggestedName: string }) => Promise<any>);
  const oversized: OversizedResponse = {
    sizeKnown: (s.head.size || 0) > 0,
    canSaveToFile: typeof picker === 'function',
    state: 'pending',
    saveToFile: async (suggestedName) => {
      oversized.state = 'saving';
      let handle: any;
      try { handle = await picker!({ suggestedName }); } catch { oversized.state = 'pending'; return false; }
      const writable = await handle.createWritable();
      const done = new Promise<void>((resolve, reject) => { s.finish = resolve; s.fail = (m) => reject(new Error(m)); });
      // Chunks already held go first; later ones are written as they arrive (see onChunk), each acked once written.
      s.sink = writable;
      s.chain = s.chain.then(async () => { for (const c of s.chunks.splice(0)) { await writable.write(c); ack(id); } });
      if (s.ended) s.chain.then(() => s.finish?.());
      try {
        await done;
        await writable.close();
        oversized.state = 'saved';
      } catch {
        await writable.abort?.().catch(() => {});
        oversized.state = 'failed';
      }
      streams.delete(id);
      return true;
    },
    discard: () => {
      if (oversized.state === 'saved' || oversized.state === 'saving') return;
      s.chunks.length = 0;
      cancel(id);
      streams.delete(id);
      oversized.state = 'discarded';
    },
  };
  s.oversized = oversized;
  s.resolve({ ...streamBase(s), body: '', isBase64: false, size: s.head.size || s.total, oversized: s.oversized });
}

function onChunk(id: string, data: ArrayBuffer) {
  const s = streams.get(id);
  if (!s) return;
  const bytes = new Uint8Array(data);
  s.total += bytes.length;
  if (s.sink) {
    const sink = s.sink;
    s.chain = s.chain.then(async () => { await sink.write(bytes); ack(id); }).catch((e) => s.fail?.(String(e?.message || e)));
    return;
  }
  s.chunks.push(bytes);
  if (s.capped) return; // not acked: the extension stalls until the user saves or discards
  if (s.total > MAX_RESPONSE_BYTES) { capStream(id, s); return; }
  ack(id);
}

function onEnd(id: string) {
  const s = streams.get(id);
  if (!s) return;
  s.ended = true;
  if (s.sink) { s.chain.then(() => s.finish?.()); return; }
  if (s.capped) return; // finishes when the user saves
  streams.delete(id);
  const type = String(s.head.headers?.['content-type'] || '').toLowerCase();
  const blob = new Blob(s.chunks as BlobPart[], { type });
  s.chunks.length = 0;
  void bufferedBody(blob, !!s.head.isBase64, type).then((received) => s.resolve({ ...streamBase(s), ...received }));
}

// Listen for messages from the extension's content script
window.addEventListener('message', (event) => {
  if (event.source !== window) return;
  if (!event.data || event.data.source !== 'reqspace-extension') return;

  if (event.data.type === 'REQSPACE_PONG') {
    extensionVersion = event.data.version;
    listeners.forEach((fn) => fn());
  } else if (event.data.type === 'REQSPACE_NOT_ALLOWED') {
    extensionBlocked = true;
    listeners.forEach((fn) => fn());
  } else if (event.data.type === 'REQSPACE_CHUNK') {
    onChunk(event.data.id, event.data.data);
  } else if (event.data.type === 'REQSPACE_END') {
    onEnd(event.data.id);
  } else if (event.data.type === 'REQSPACE_RESPONSE') {
    const id = event.data.id;
    const res = event.data.response;
    const stream = streams.get(id);
    if (stream && res.error) {
      // The extension died mid-body: a pending save fails, an unsaved download is dropped.
      streams.delete(id);
      if (stream.capped) stream.fail?.(res.error);
      else stream.resolve({ status: 0, statusText: 'Error', headers: {}, body: res.error, isBase64: false, responseTime: 0, size: 0 });
      return;
    }
    const resolve = pendingRequests.get(id);
    if (resolve) {
      pendingRequests.delete(id);
      if (res.error) {
        resolve(extensionFailure(res.error, sentBodies.get(id)));
      } else if (res.stream) {
        startStream(id, res, resolve);
      } else {
        resolve({
          status: res.status,
          statusText: res.statusText,
          headers: res.headers,
          body: res.body,
          isBase64: !!res.isBase64,
          responseTime: res.time ?? 0,
          size: res.size ?? (res.body ? res.body.length : 0),
        });
      }
    }
  }
});

// Broadcast ping to see if extension is present
window.postMessage({ source: 'reqspace-client', type: 'REQSPACE_PING' }, '*');

/** The installed extension's version, once it has answered the ping. */
export function getExtensionVersion(): string | null {
  return extensionVersion;
}

export function isExtensionInstalled(): boolean {
  return extensionVersion !== null;
}

/** What this request asks for that the extension cannot do; the Console and a toast say so. */
export function getExtensionTransportWarnings(req: Pick<TransportRequest, 'verifySsl' | 'followRedirects' | 'timeout'> & { url?: string }, version = extensionVersion): string[] {
  const warnings: string[] = [];
  if (req.verifySsl === false && !/^http:/i.test(req.url ?? '')) { // only https has a certificate to check
    warnings.push('"Verify SSL" is off, but a browser extension cannot skip certificate checks, so self-signed/invalid certificates will still fail. Use the Desktop App.');
  }
  if (version && olderThan(version, EXTENSION_SETTINGS_VERSION) && (req.followRedirects === false || (req.timeout ?? 0) > 0)) {
    warnings.push(`The reqSpace extension ${version} ignores the timeout and "Follow redirects: off". Update it to ${EXTENSION_SETTINGS_VERSION} or newer, then reload this page.`);
  }
  return warnings;
}

/** What the extension answers when it cannot stage a file on the browser's disk (extension/background.js). */
export const EXTENSION_DISK_FULL = 'Not enough disk space to send this file through the extension.';
const sizeText = (n: number) => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : n >= 1024 ** 2 ? `${(n / 1024 ** 2).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`);
// The body of each request in flight, for an error that has to name the file.
const sentBodies = new Map<string, any>();

/** The response shown for an error the extension reports. A full disk is "Not sent", with what to do about it. */
export function extensionFailure(error: string, body?: any): TransportResponse {
  const base = { status: 0, headers: {}, isBase64: false, responseTime: 0, size: 0 };
  if (error !== EXTENSION_DISK_FULL) return { ...base, statusText: 'Error', body: error };
  const files: { filename?: string; blob: Blob }[] = body?._isBinary ? [body] : body?._isFormData ? body.items.filter((i: any) => i.type === 'file' && i.blob) : [];
  const big = files.sort((a, b) => b.blob.size - a.blob.size)[0];
  const name = big?.filename || 'the file', size = sizeText(big?.blob.size ?? 0);
  return { ...base, statusText: 'Not sent', body: `${EXTENSION_DISK_FULL}\n\nThe extension copies ${name} (${size}) to the browser's disk before it sends it, and the disk is too full.\nFree up at least ${size} of disk space and send again, or send it with the Desktop App.` };
}

export class ExtensionTransport implements Transport {
  async send(req: TransportRequest): Promise<TransportResponse> {
    if (!isExtensionInstalled()) {
      const err = new Error('reqSpace extension is not installed or not enabled for this origin');
      (err as any).code = EXTENSION_NOT_INSTALLED_ERROR;
      throw err;
    }
    if (sendsFiles(req.body) && olderThan(extensionVersion!, EXTENSION_FILES_VERSION)) {
      throw new Error(`The reqSpace extension ${extensionVersion} is too old to send files. Update it to ${EXTENSION_FILES_VERSION} or newer, then reload this page.`);
    }

    return new Promise((resolve, reject) => {
      const id = Math.random().toString(36).substring(2);
      if (sendsFiles(req.body)) sentBodies.set(id, req.body);
      pendingRequests.set(id, (r: TransportResponse) => { sentBodies.delete(id); resolve(r); });
      if (req.signal) {
        const onAbort = () => {
          // Tell the extension to abort the in-flight fetch, and settle now.
          window.postMessage({ source: 'reqspace-client', type: 'REQSPACE_CANCEL', id }, '*');
          pendingRequests.delete(id);
          if (!streams.get(id)?.capped) streams.delete(id);
          const err = new Error('canceled');
          err.name = 'CanceledError';
          reject(err);
        };
        if (req.signal.aborted) { onAbort(); return; }
        req.signal.addEventListener('abort', onAbort, { once: true });
      }

      window.postMessage({
        source: 'reqspace-client',
        type: 'REQSPACE_SEND',
        id,
        payload: {
          method: req.method,
          url: req.url,
          headers: req.headers,
          body: req.body,
          timeout: req.timeout,
          followRedirects: req.followRedirects,
          // Per-user client-side proxy setting; the extension applies it via chrome.proxy.
          localProxy: req.localProxy
        }
      }, '*');
    });
  }
}
