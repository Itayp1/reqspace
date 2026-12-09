const DEFAULT_ALLOWLIST = ['http://localhost:5173', 'http://localhost:3005', 'http://127.0.0.1:5173', 'http://127.0.0.1:3005'];

// The content script runs on every page and never relays requests unless the
// page's origin is in the user's allowlist. A non-allowlisted page only learns
// "installed, not allowed" (so reqSpace can offer to add itself) and can add its
// origin only after the user confirms a dialog.
async function isAllowed() {
  try {
    const { originAllowlist } = await chrome.storage.local.get({ originAllowlist: DEFAULT_ALLOWLIST });
    return originAllowlist.includes(window.location.origin);
  } catch (e) {
    return false;
  }
}

function pong() {
  window.postMessage({
    source: 'reqspace-extension',
    type: 'REQSPACE_PONG',
    version: chrome.runtime.getManifest().version
  }, '*');
}

function notAllowed() {
  window.postMessage({ source: 'reqspace-extension', type: 'REQSPACE_NOT_ALLOWED', origin: window.location.origin }, '*');
}

async function addOrigin() {
  const origin = window.location.origin;
  if (!confirm(`reqSpace Transport: allow ${origin} to send requests through this extension?`)) return;
  const { originAllowlist } = await chrome.storage.local.get({ originAllowlist: DEFAULT_ALLOWLIST });
  await chrome.storage.local.set({ originAllowlist: [...new Set([...originAllowlist, origin])] });
  pong();
}

// Only the reqSpace app posts these messages (it pings on load), so seeing one marks the page as reqSpace.
let isReqspacePage = false;

// The popup's Test button asks about the tab behind it.
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type !== 'PAGE_STATUS') return;
  isAllowed().then(async (allowed) => {
    const reply = { reqspace: isReqspacePage, allowed, origin: window.location.origin };
    if (isReqspacePage && allowed) {
      // Same-origin: the reqSpace server publishes the extension version it ships (the popup shows "Update available").
      try {
        const r = await fetch(`${window.location.origin}/extension/version.json`, { cache: 'no-store' });
        if (r.ok) reply.latestExtension = (await r.json()).version;
      } catch (e) { /* no package on this server */ }
    }
    sendResponse(reply);
  });
  return true; // async
});

window.addEventListener('message', async (event) => {
  if (event.source !== window) return;
  if (!event.data || event.data.source !== 'reqspace-client') return;
  isReqspacePage = true;
  if (!(await isAllowed())) {
    if (event.data.type === 'REQSPACE_PING') notAllowed();
    if (event.data.type === 'REQSPACE_ADD_ORIGIN') await addOrigin();
    return;
  }

  if (event.data.type === 'REQSPACE_PING') {
    pong();
    return;
  }

  if (event.data.type === 'REQSPACE_CANCEL') {
    chrome.runtime.sendMessage({ type: 'CANCEL_REQUEST', id: event.data.id });
    return;
  }

  if (event.data.type === 'REQSPACE_ACK') {
    streams.get(event.data.id)?.postMessage({ type: 'ACK' });
    return;
  }

  if (event.data.type === 'REQSPACE_SEND') relaySend(event.data.id, event.data.payload);
});

// A response body is streamed: the background sends it in chunks over a port and the page
// acks each one, so nothing ever holds a whole large body (see extension/background.js).
const streams = new Map(); // request id -> port
// A per-byte callback (Uint8Array.from(str, fn)) runs at ~3 MB/s; a plain loop at ~80 MB/s.
function fromBase64(b64) {
  if (Uint8Array.fromBase64) return Uint8Array.fromBase64(b64);
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}
function relaySend(id, payload) {
  const post = (type, extra, transfer) => window.postMessage({ source: 'reqspace-extension', type, id, ...extra }, '*', transfer || []);
  const port = chrome.runtime.connect({ name: 'reqspace-send' });
  streams.set(id, port);
  let finished = false;
  // A port idle for a while lets the service worker die, which would drop a download the user has not yet saved.
  const keepAlive = setInterval(() => port.postMessage({ type: 'PING' }), 20000);
  port.onMessage.addListener((m) => {
    if (m.type === 'HEAD' || m.type === 'RESULT') {
      post('REQSPACE_RESPONSE', { response: m.response });
      if (m.type === 'RESULT') finished = true;
    } else if (m.type === 'CHUNK') {
      const bytes = fromBase64(m.data);
      post('REQSPACE_CHUNK', { data: bytes.buffer }, [bytes.buffer]);
    } else if (m.type === 'END') {
      finished = true;
      post('REQSPACE_END');
    }
  });
  port.onDisconnect.addListener(() => {
    clearInterval(keepAlive);
    streams.delete(id);
    if (!finished) post('REQSPACE_RESPONSE', { response: { error: chrome.runtime.lastError?.message || 'No response from extension' } });
  });
  port.postMessage({ type: 'SEND', id, payload });
}

// Announce presence: PONG if allowed, otherwise only "not allowed"
isAllowed().then((ok) => { if (ok) pong(); else notAllowed(); });
