import type { OversizedResponse, Transport, TransportRequest, TransportResponse } from './types';
import { bufferedBody } from './browser';

/**
 * A Blob cannot cross the IPC boundary. A file picked from disk is handed to the preload, which gives
 * the main process its path to stream from; anything else (a saved copy) goes as bytes.
 */
async function prepareBody(body: any, api: any): Promise<{ body: any; files: File[] }> {
  const files: File[] = [];
  const part = async ({ blob, ...fields }: any) => {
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
