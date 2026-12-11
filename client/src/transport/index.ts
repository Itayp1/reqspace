import type { TransportRequest, TransportResponse } from './types';
import { BrowserTransport } from './browser';
import { ElectronTransport } from './electron';
import { ExtensionTransport } from './extension';
import { isExtensionInstalled } from './extension';
import { normalizeRequestUrl, prepareUrl } from './url';

export * from './types';
export * from './browser';
export * from './electron';
export * from './extension';

export function getTransport() {
  // Re-evaluated on every call so that the extension is picked up as soon as
  // its PONG arrives (which is async — the PING fires at module load time but
  // the reply from the content script can lag by tens of milliseconds, meaning
  // a cached singleton would lock in BrowserTransport before the extension has
  // had a chance to respond).  All three transport classes are stateless so
  // constructing a new instance each time is negligible.
  if ((window as any).electron) return new ElectronTransport();
  if (isExtensionInstalled()) return new ExtensionTransport();
  return new BrowserTransport();
}

export { normalizeRequestUrl };

export function sendRequest(req: TransportRequest): Promise<TransportResponse> {
  let url: string;
  let headers: TransportRequest['headers'];
  try {
    ({ url, headers } = prepareUrl(req));
  } catch (err) {
    return Promise.reject(err);
  }
  const { signal } = req;
  // Canceled while the request was being built (a pre-request script): nothing leaves the app.
  if (signal?.aborted) return Promise.reject(Object.assign(new Error('canceled'), { name: 'CanceledError' }));
  const sent = getTransport().send({ ...req, url, headers });
  if (!signal) return sent;
  // Transports that can't cancel natively (extension, Electron) still stop
  // being waited on as soon as the caller aborts.
  return Promise.race([
    sent,
    new Promise<never>((_, reject) => {
      const abort = () => reject(Object.assign(new Error('canceled'), { name: 'CanceledError' }));
      signal.addEventListener('abort', abort, { once: true });
    }),
  ]);
}
