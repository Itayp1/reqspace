import type { OversizedResponse, Transport, TransportRequest, TransportResponse } from './types';
import { bufferedBody } from './browser';

/**
 * A Blob cannot cross the IPC boundary. A file picked from disk is handed to the preload, which gives
 * the main process its path to stream from; anything else (a saved copy) goes as bytes.
 */
/** The desktop app streams a big file from its path; one with no path (dragged in from another app) would have to be read whole. */
export const PATHLESS_MAX = 64 * 1024 * 1024;
export const isPathlessBig = (blob: Blob | undefined | null, api: any = (globalThis as any).window?.electron): boolean =>
  !!api && !!blob && blob.size > PATHLESS_MAX && !(blob instanceof File && api.hasFilePath?.(blob));
const sizeText = (n: number) => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : `${(n / 1024 ** 2).toFixed(1)} MB`);
export const pathlessText = (name: string, size: number) =>
  `${name} (${sizeText(size)}) came from another app, so it is not a file on disk. The desktop app sends big files only from disk. Choose the file from disk.`;

async function prepareBody(body: any, api: any): Promise<{ body: any; files: File[] }> {
  const files: File[] = [];
  const part = async ({ blob, ...fields }: any) => {
    if (isPathlessBig(blob, api)) throw Object.assign(new Error(pathlessText(fields.filename || 'The file', blob.size)), { name: 'NotSentError' });
    const rest = { ...fields, contentType: fields.contentType || blob.type || 'application/octet-stream' };
    if (blob instanceof File && api.hasFilePath?.(blob)) return { ...rest, fileIndex: files.push(blob) - 1 };
    return { ...rest, bytes: new Uint8Array(await blob.arrayBuffer()) };
  };
  if (body?._isBinary) return { body: await part(body), files };
  if (body?._isFormData) return { body: { ...body, items: await Promise.all(body.items.map((i: any) => (i.type === 'file' ? part(i) : i))) }, files };
  return { body, files };
}

let nextId = 0;

export class ElectronTransport implements Transport {
  async send(req: TransportRequest): Promise<TransportResponse> {
    const api = (window as any).electron;
    if (!api) throw new Error('Electron API not available');
    // An AbortSignal can't cross the IPC boundary; forward aborts by request id.
    const { signal, ...payload } = req;
    const id = `req-${Date.now()}-${nextId++}`;
    const onAbort = () => api.abortRequest?.(id);
    if (signal) {
      if (signal.aborted) throw Object.assign(new Error('canceled'), { name: 'CanceledError' });
      signal.addEventListener('abort', onAbort, { once: true });
    }
    try {
      const { body, files } = await prepareBody(payload.body, api);
      const res = await api.sendRequest({ ...payload, body }, id, files);
      if (res && res.error) {
        if (res.canceled) throw Object.assign(new Error('canceled'), { name: 'CanceledError' });
        return { status: 0, statusText: 'Error', headers: {}, body: res.error, isBase64: false, responseTime: 0, size: 0 };
      }
      if (res?.oversized) {
        const { id, sizeKnown } = res.oversized;
        const oversized: OversizedResponse = {
          sizeKnown,
          canSaveToFile: typeof api.saveOversized === 'function',
          state: 'pending',
          saveToFile: async (suggestedName) => {
            oversized.state = 'saving';
            const r = await api.saveOversized(id, suggestedName);
            if (r.canceled) { oversized.state = 'pending'; return false; }
            oversized.state = r.ok ? 'saved' : 'failed';
            return true;
          },
          discard: () => {
            if (oversized.state === 'saved' || oversized.state === 'saving') return;
            api.discardOversized?.(id);
            oversized.state = 'discarded';
          },
        };
        return { ...res, oversized };
      }
      if (res?.bytes) {
        const { bytes, ...rest } = res;
        const type = String(res.headers?.['content-type'] || '').toLowerCase();
        return { ...rest, ...(await bufferedBody(new Blob([bytes], { type }), res.isBase64, type)) };
      }
      return res;
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }
  }
}
