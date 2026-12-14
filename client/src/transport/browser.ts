import type { OversizedResponse, Transport, TransportRequest, TransportResponse } from './types';

/** Past this a body is never held in memory: a 1 GB string would crash the tab. */
export const MAX_RESPONSE_BYTES = 200 * 1024 * 1024;

/** Over this a binary body is not turned into base64: the viewer only downloads it anyway (AUTO_DOWNLOAD_BYTES). */
const MAX_BASE64_BYTES = 5 * 1024 * 1024;
// shortcut: text over this is not decoded either, so test scripts see an empty body there; raise it if someone asserts on bigger responses.
const MAX_TEXT_BYTES = 25 * 1024 * 1024;

export function bytesToBase64(bytes: Uint8Array): string {
  if ((bytes as any).toBase64) return (bytes as any).toBase64(); // native in newer browsers
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000) as any);
  return btoa(bin);
}

/** How a received body is handed to the app: decoded text, base64, or (when big) just a Blob. */
export async function bufferedBody(blob: Blob, isBinary: boolean, contentType: string): Promise<{ body: string; isBase64: boolean; size: number; blob?: Blob }> {
  if (blob.size > (isBinary ? MAX_BASE64_BYTES : MAX_TEXT_BYTES)) return { body: '', isBase64: isBinary, size: blob.size, blob };
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return { body: isBinary ? bytesToBase64(bytes) : decodeResponseText(bytes, contentType), isBase64: isBinary, size: bytes.length };
}

/** Reads the body up to MAX_RESPONSE_BYTES; past that it stops and hands back the still-open download. */
async function readBounded(response: Response): Promise<{ blob: Blob } | { size: number; oversized: OversizedResponse }> {
  const reader = response.body?.getReader();
  if (!reader) return { blob: await response.blob() };
  const declared = Number(response.headers.get('content-length')) || 0;
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (declared <= MAX_RESPONSE_BYTES && total <= MAX_RESPONSE_BYTES) {
    const { done, value } = await reader.read();
    if (done) return { blob: new Blob(chunks as BlobPart[]) };
    chunks.push(value);
    total += value.length;
  }

  const picker = (window as any).showSaveFilePicker as undefined | ((o: { suggestedName: string }) => Promise<any>);
  const oversized: OversizedResponse = {
    sizeKnown: declared > 0,
    canSaveToFile: typeof picker === 'function',
    state: 'pending',
    saveToFile: async (suggestedName) => {
      oversized.state = 'saving';
      let handle: any;
      try {
        handle = await picker!({ suggestedName });
      } catch {
        oversized.state = 'pending'; // dialog cancelled
        return false;
      }
      const writable = await handle.createWritable();
      try {
        for (const c of chunks) await writable.write(c);
        chunks.length = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          await writable.write(value);
        }
        await writable.close();
        oversized.state = 'saved';
        return true;
      } catch {
        await writable.abort?.().catch(() => {});
        oversized.state = 'failed';
        return true;
      }
    },
    discard: () => {
      if (oversized.state === 'saved' || oversized.state === 'saving') return;
      chunks.length = 0;
      reader.cancel().catch(() => {});
      oversized.state = 'discarded';
    },
  };
  return { size: declared || total, oversized };
}

// Header names fetch() silently drops (WHATWG "forbidden header names").
const FORBIDDEN_HEADERS = new Set([
  'host', 'origin', 'user-agent', 'cookie', 'referer', 'connection', 'content-length',
  'accept-charset', 'accept-encoding', 'access-control-request-headers',
  'access-control-request-method', 'date', 'dnt', 'expect', 'keep-alive', 'te',
  'trailer', 'transfer-encoding', 'upgrade', 'via',
]);

/** fetch() only accepts ISO-8859-1 header values; send other text as UTF-8 bytes. */
export function toHeaderSafeValue(value: string): string {
  const stripped = value.replace(/[\r\n]+/g, ' ');
  if (!/[^\u0000-\u00ff]/.test(stripped)) return stripped;
  let out = '';
  new TextEncoder().encode(stripped).forEach((b) => { out += String.fromCharCode(b); });
  return out;
}

/** What a plain browser fetch() cannot honor for this request - shown to the user instead of failing silently. */
export function getBrowserTransportWarnings(req: Pick<TransportRequest, 'headers' | 'verifySsl' | 'localProxy'> & { url?: string }): string[] {
  const warnings: string[] = [];
  const dropped = Object.keys(req.headers || {}).filter((k) => FORBIDDEN_HEADERS.has(k.toLowerCase()) || /^(sec-|proxy-)/i.test(k));
  if (dropped.length) {
    warnings.push(`The browser does not allow setting these headers, so they were not sent: ${dropped.join(', ')}. Use the reqSpace Desktop App or Browser Extension to send them.`);
  }
  if (req.verifySsl === false && !/^http:/i.test(req.url ?? '')) { // only https has a certificate to check
    warnings.push('"Verify SSL" is off, but a web browser cannot skip certificate checks, so self-signed/invalid certificates will still fail. Use the Desktop App.');
  }
  if (req.localProxy && !req.localProxy.system) { // the system proxy is what a browser uses anyway
    warnings.push('A local proxy is configured, but a web browser cannot route requests through a proxy - the request is sent directly. Use the Desktop App or Browser Extension.');
  }
  return warnings;
}

/** A BOM decides first (UTF-16 / UTF-8), then the Content-Type charset; unknown charsets and the rest are UTF-8. */
export function decodeResponseText(b: Uint8Array, contentType: string): string {
  const bom = b[0] === 0xff && b[1] === 0xfe ? 'utf-16le' : b[0] === 0xfe && b[1] === 0xff ? 'utf-16be' : b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf ? 'utf-8' : '';
  const charset = /charset\s*=\s*"?([\w.:-]+)/i.exec(contentType)?.[1] ?? '';
  try { return new TextDecoder(bom || charset || 'utf-8').decode(b); } catch { return new TextDecoder('utf-8').decode(b); }
}

export class BrowserTransport implements Transport {
  async send(req: TransportRequest): Promise<TransportResponse> {
    const startTime = Date.now();
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers || {})) headers.append(k, toHeaderSafeValue(String(v)));
    const fetchOptions: RequestInit = {
      method: req.method.toUpperCase(),
      headers,
      credentials: 'omit', // scripts reach this via pm.sendRequest: never send the viewer's cookie
    };
    
    if (!['GET', 'HEAD'].includes(req.method.toUpperCase()) && req.body !== undefined) {
      if (req.body._isFormData) {
        const formData = new FormData();
        for (const item of req.body.items) {
          if (item.type === 'file') {
            formData.append(item.key, item.blob, item.filename); // the browser reads it from disk as it sends
          } else {
            formData.append(item.key, item.value);
          }
        }
        headers.delete('content-type'); // a manual one has no boundary
        fetchOptions.body = formData;
      } else if (req.body._isBinary) {
        fetchOptions.body = req.body.blob;
      } else {
        fetchOptions.body = typeof req.body === 'string' ? req.body : JSON.stringify(req.body);
      }
    }

    const controller = new AbortController();
    let timeoutId: any;
    if (req.timeout && req.timeout > 0) {
      timeoutId = setTimeout(() => controller.abort(), req.timeout);
    }
    if (req.signal) {
      if (req.signal.aborted) controller.abort();
      else req.signal.addEventListener('abort', () => controller.abort(), { once: true });
    }
    fetchOptions.signal = controller.signal;
    if (req.followRedirects === false) {
      fetchOptions.redirect = 'manual';
    }

    try {
      const response = await fetch(req.url, fetchOptions);
      if (timeoutId) clearTimeout(timeoutId);

      const responseTime = Date.now() - startTime;
      const read = await readBounded(response);

      const responseHeaders: Record<string, string> = {};
      response.headers.forEach((value, key) => { responseHeaders[key] = value; });

      if ('oversized' in read) {
        return {
          status: response.status,
          statusText: response.statusText,
          headers: responseHeaders,
          body: '',
          isBase64: false,
          responseTime,
          size: read.size,
          oversized: read.oversized,
        };
      }
      const contentType = (responseHeaders['content-type'] || '').toLowerCase();
      const isBinary = contentType.includes('image/') || contentType.includes('application/pdf') || contentType.includes('audio/') || contentType.includes('video/') || contentType.includes('application/octet-stream');

      return {
        status: response.status,
        statusText: response.statusText,
        headers: responseHeaders,
        responseTime,
        ...(await bufferedBody(read.blob.slice(0, read.blob.size, contentType), isBinary, contentType)),
      };
    } catch (err: unknown) {
      const elapsed = Date.now() - startTime;
      if (err instanceof Error && err.name === 'AbortError') {
        if (req.signal?.aborted) {
          const canceled = new Error('canceled');
          canceled.name = 'CanceledError';
          throw canceled;
        }
        throw new Error(`Request timed out after ${elapsed}ms`);
      }
      throw err;
    }
  }
}
