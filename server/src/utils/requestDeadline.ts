import type { IncomingMessage, Server, ServerResponse } from 'http';

/**
 * Node's `requestTimeout` (5 minutes) is one value for the whole server, and a large backup upload takes longer.
 * So the server value becomes the generous upload bound, and every request gets its own 5 minute deadline that
 * only the import routes extend, after their super admin check. Headers keep Node's `headersTimeout`.
 */
export const REQUEST_TIMEOUT_MS = 5 * 60 * 1000;
export const UPLOAD_TIMEOUT_MS = 6 * 60 * 60 * 1000;

type Guarded = IncomingMessage & { extendDeadline?: (ms: number) => void };

export function guardRequestTime(server: Server, ms = REQUEST_TIMEOUT_MS): void {
  server.requestTimeout = UPLOAD_TIMEOUT_MS;
  // First listener: it also covers what other listeners answer themselves (socket.io long polling).
  server.prependListener('request', (req: Guarded, res: ServerResponse) => {
    let timer: NodeJS.Timeout;
    const arm = (wait: number) => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (req.complete) return;
        if (res.headersSent) return void req.socket.destroy();
        res.writeHead(408, { Connection: 'close' }).end();
      }, wait).unref();
    };
    arm(ms);
    req.once('close', () => clearTimeout(timer));
    req.extendDeadline = arm;
  });
}

export function allowLongUpload(req: IncomingMessage): void {
  (req as Guarded).extendDeadline?.(UPLOAD_TIMEOUT_MS);
}
