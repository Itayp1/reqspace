/**
 * Imported first by the sandbox worker, so it runs before any other module is evaluated:
 * a library that keeps a reference to fetch at load (axios does) then finds none.
 */
// Untrusted scripts (imported collections) run here, same-origin with the app: take away every way to reach the
// network, on the global and on its prototypes, so a script cannot call /api with the user's cookie or exfiltrate data.
// Requests go through pm.sendRequest, which the host performs.
for (let o: any = self; o && o !== Object.prototype; o = Object.getPrototypeOf(o)) {
  for (const k of ['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'importScripts', 'indexedDB', 'caches', 'BroadcastChannel', 'Worker', 'SharedWorker', 'FontFace', 'WebTransport', 'WebSocketStream', 'Notification']) {
    if (Object.prototype.hasOwnProperty.call(o, k)) {
      try { Object.defineProperty(o, k, { value: undefined, writable: false, configurable: false }); } catch { /* non-configurable: nothing more to do */ }
    }
  }
}

export {};
