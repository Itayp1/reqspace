const DEFAULT_ALLOWLIST = ['http://localhost:5173', 'http://localhost:3005', 'http://127.0.0.1:5173', 'http://127.0.0.1:3005'];

async function getAllowlist() {
  const result = await chrome.storage.local.get({ originAllowlist: DEFAULT_ALLOWLIST });
  return result.originAllowlist;
}

// The content script is not in the manifest: it is registered only for the origins in the allowlist,
// so it never runs on any other page. It is also injected right away into tabs already open there.
const CONTENT_SCRIPT_ID = 'reqspace-content';
let syncing = Promise.resolve();
function syncContentScript() {
  // One at a time: overlapping runs could leave the script registered for an older allow-list.
  syncing = syncing.then(registerContentScript).catch((e) => console.warn('content script sync', e));
  return syncing;
}
async function registerContentScript() {
  const matches = (await getAllowlist()).map((o) => `${o}/*`);
  try { await chrome.scripting.unregisterContentScripts({ ids: [CONTENT_SCRIPT_ID] }); } catch (e) { /* not registered yet */ }
  if (matches.length === 0) return;
  await chrome.scripting.registerContentScripts([{ id: CONTENT_SCRIPT_ID, js: ['content.js'], matches, runAt: 'document_start', persistAcrossSessions: true }]);
  for (const tab of await chrome.tabs.query({ url: matches })) {
    // A tab that already runs the script answers; only the others get it injected.
    chrome.tabs.sendMessage(tab.id, { type: 'PAGE_STATUS' }).catch(() => chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] })).catch(() => {});
  }
}
chrome.runtime.onInstalled.addListener(syncContentScript);
chrome.runtime.onStartup.addListener(syncContentScript);
chrome.storage.onChanged.addListener((changes, area) => { if (area === 'local' && changes.originAllowlist) syncContentScript(); });
syncContentScript();

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === 'SEND_REQUEST') {
    handleRequest(message.payload, sender.origin, message.id).then(sendResponse);
    return true; // async
  }
  if (message.type === 'CANCEL_REQUEST') {
    // Only abort requests started by the same origin that is cancelling them.
    const entry = inflight.get(message.id);
    if (entry && entry.origin === sender.origin) entry.controller.abort();
  }
});

// The page asks over a port so the body can be streamed in chunks: one huge message
// (or one huge string) would crash the tab. The page acks every chunk it takes; the
// service worker stops reading the response while STREAM_WINDOW chunks are unacked.
const STREAM_WINDOW = 16;
const STREAM_CHUNK_BYTES = 1024 * 1024;
chrome.runtime.onConnect?.addListener((port) => {
  if (port.name !== 'reqspace-send') return;
  port.onMessage.addListener(function onFirst(message) {
    if (message.type !== 'SEND') return;
    port.onMessage.removeListener(onFirst);
    (message.files ? receiveFiles(port, message.payload, message.files) : Promise.resolve())
      .then(() => handleRequest(message.payload, port.sender.origin, message.id, port))
      .then((result) => { if (result) port.postMessage({ type: 'RESULT', response: result }); })
      .catch((e) => { try { port.postMessage({ type: 'RESULT', response: { error: e.message } }); } catch (gone) { /* canceled: nobody left to tell */ } })
      .finally(() => { try { port.disconnect(); } catch (e) { /* page already left */ } });
  });
});

/**
 * File bodies arrive in base64 chunks (port messages are JSON, capped at 64 MiB), each acked so the page
 * side never has more than a few in flight. Every chunk becomes a Blob at once, so Chrome can page it out.
 * A disconnect (cancel, or the tab closed) drops what arrived.
 */
const DISK_FULL = 'Not enough disk space to send this file through the extension.';
function receiveFiles(port, payload, files) {
  return new Promise((resolve, reject) => {
    let parts = files.map(() => []);
    let got = files.map(() => 0);
    // Chrome keeps big Blobs on disk: a Blob that cannot be written (or comes back short) means the disk is full.
    const diskFull = () => { port.onMessage.removeListener(onMessage); parts = null; reject(new Error(DISK_FULL)); };
    const onMessage = (m) => {
      if (m.type === 'FILE_CHUNK') {
        let blob;
        try { const bytes = fromBase64(m.data); blob = new Blob([bytes]); if (blob.size !== bytes.length) return diskFull(); got[m.index] += bytes.length; } catch (e) { return diskFull(); }
        parts[m.index].push(blob);
        port.postMessage({ type: 'UPLOAD_ACK' });
      } else if (m.type === 'FILE_END') {
        port.onMessage.removeListener(onMessage);
        let blobs;
        try { blobs = files.map((f, i) => new Blob(parts[i], { type: f.type })); } catch (e) { return diskFull(); }
        parts = null;
        // Every byte arrived but the assembled Blob is short: it could not be stored.
        if (blobs.some((b, i) => b.size !== files[i].size && got[i] === files[i].size)) return reject(new Error(DISK_FULL));
        if (blobs.some((b, i) => b.size !== files[i].size)) return reject(new Error('The file did not arrive in full. Send again.'));
        const attach = (p) => (p.fileIndex === undefined ? p : { ...p, blob: blobs[p.fileIndex] });
        payload.body = payload.body._isBinary ? attach(payload.body) : { ...payload.body, items: payload.body.items.map(attach) };
        resolve();
      }
    };
    port.onMessage.addListener(onMessage);
    port.onDisconnect.addListener(() => { parts = null; reject(new Error('canceled')); });
  });
}

function fromBase64(b64) {
  if (Uint8Array.fromBase64) return Uint8Array.fromBase64(b64);
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

/** Reads the response body and forwards it as base64 chunks, pausing while the page has not acked. */
async function streamBody(res, port, controller) {
  let credits = STREAM_WINDOW;
  let wake = null;
  port.onMessage.addListener((m) => { if (m.type === 'ACK') { credits++; wake?.(); } });
  port.onDisconnect.addListener(() => { controller.abort(); wake?.(); });
  if (!res.body) { port.postMessage({ type: 'END' }); return; }
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    for (let i = 0; i < value.length; i += STREAM_CHUNK_BYTES) {
      while (credits <= 0 && !controller.signal.aborted) await new Promise((r) => { wake = r; });
      if (controller.signal.aborted) throw new DOMException('aborted', 'AbortError');
      credits--;
      port.postMessage({ type: 'CHUNK', data: toBase64(value.subarray(i, i + STREAM_CHUNK_BYTES)) });
    }
  }
  port.postMessage({ type: 'END' });
}

const inflight = new Map(); // request id -> { controller, origin }

// Every fetch() carries its own marker header so webRequest can tell parallel requests apart;
// a session rule removes it before the request leaves the browser.
const MARKER = 'x-reqspace-rid';
const MARKER_RULE_ID = 1;
let nextRuleId = MARKER_RULE_ID + 1;
let nextMarker = 1;

// Rules from a previous service-worker life must not accumulate (ids restart). No request starts before this.
const rulesReady = chrome.declarativeNetRequest.getSessionRules()
  .then((rules) => chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: rules.map((r) => r.id),
    addRules: [{
      id: MARKER_RULE_ID,
      priority: 1,
      action: { type: 'modifyHeaders', requestHeaders: [{ header: MARKER, operation: 'remove' }] },
      condition: { regexFilter: '^https?://', tabIds: [-1] },
    }],
  }))
  .then(() => true)
  .catch(() => false);

// fetch() hides Set-Cookie (forbidden response header), and everything about a redirect it did not follow.
// Capture both with webRequest (extraHeaders) for requests the extension itself issues.
const collectors = new Map(); // marker -> { url, cookies, head, netIds, seen(), whenSeen }
const byNetId = new Map(); // webRequest requestId -> collector
let canCollect = false;
try {
  chrome.webRequest.onBeforeSendHeaders.addListener((details) => {
    if (details.tabId !== -1) return;
    const marker = (details.requestHeaders || []).find((h) => h.name.toLowerCase() === MARKER);
    const c = marker && collectors.get(marker.value);
    if (!c) return;
    c.netIds.push(details.requestId);
    byNetId.set(details.requestId, c);
  }, { urls: ['<all_urls>'] }, ['requestHeaders', 'extraHeaders']);
  chrome.webRequest.onHeadersReceived.addListener((details) => {
    const c = byNetId.get(details.requestId);
    if (!c || details.url !== c.url) return;
    c.head = details;
    for (const h of details.responseHeaders || []) {
      if (h.name.toLowerCase() === 'set-cookie' && h.value) c.cookies.push(h.value);
    }
    c.seen();
  }, { urls: ['<all_urls>'] }, ['responseHeaders', 'extraHeaders']);
  canCollect = true;
} catch (e) { /* webRequest unavailable */ }

// A header rule can only be matched by URL. Requests to one URL that set the same forbidden headers run
// together; one that sets different ones waits until the others have their response headers.
const gates = new Map(); // url -> { signature, holders, queue }

function enterGate(url, signature, abort) {
  let gate = gates.get(url);
  if (!gate) gates.set(url, (gate = { signature, holders: 0, queue: [] }));
  if (gate.signature === signature && !gate.queue.length) { gate.holders++; return Promise.resolve(); }
  return new Promise((resolve, reject) => {
    const waiter = { signature, resolve };
    gate.queue.push(waiter);
    abort.addEventListener('abort', () => {
      const at = gate.queue.indexOf(waiter);
      if (at < 0) return;
      gate.queue.splice(at, 1);
      admit(url, gate);
      reject(new DOMException('aborted', 'AbortError'));
    }, { once: true });
  });
}

function leaveGate(url) {
  const gate = gates.get(url);
  gate.holders--;
  admit(url, gate);
}

function admit(url, gate) {
  if (!gate.holders && gate.queue.length) gate.signature = gate.queue[0].signature;
  while (gate.queue.length && gate.queue[0].signature === gate.signature) {
    gate.holders++;
    gate.queue.shift().resolve();
  }
  if (!gate.holders) gates.delete(url);
}

// ---- Client-side proxy (per-request, via chrome.proxy) ----------------------------
// chrome.proxy is browser-wide, so the proxy is only set while at least one request
// that wants it is in flight, and the user's previous setting is restored afterwards.
// Note: while it is active, other browsing in this profile also goes through it.
let proxyUsers = 0;
let proxySaved = null; // setting captured before we overrode it
// A worker that was stopped mid-request never ran releaseProxy(), and its saved setting died with it: a proxy
// this extension still controls at start is left over. Requests wait for this before setting their own.
let proxyChain = chrome.proxy
  ? chrome.proxy.settings.get({ incognito: false })
    .then((s) => (s.levelOfControl === 'controlled_by_this_extension' ? chrome.proxy.settings.clear({ scope: 'regular' }) : undefined))
    .catch(() => {})
  : Promise.resolve();

function buildProxyConfig(lp) {
  let u;
  try { u = new URL(String(lp.url).trim()); } catch (e) { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  const bypass = ['<-loopback>'];
  String(lp.noProxy || '').split(',').map((s) => s.trim()).filter(Boolean).forEach((h) => bypass.push(h));
  // Chrome bypasses loopback hosts by default; <-loopback> turns that off so 127.0.0.1 targets are proxied too.
  return {
    mode: 'fixed_servers',
    rules: {
      singleProxy: { scheme: u.protocol === 'https:' ? 'https' : 'http', host: u.hostname, port: Number(u.port) || (u.protocol === 'https:' ? 443 : 80) },
      bypassList: bypass
    }
  };
}

function acquireProxy(lp) {
  const cfg = lp && lp.url ? buildProxyConfig(lp) : null;
  if (!cfg || !chrome.proxy) return Promise.resolve(false);
  proxyChain = proxyChain.then(async () => {
    if (proxyUsers === 0) proxySaved = await chrome.proxy.settings.get({ incognito: false });
    proxyUsers++;
    await chrome.proxy.settings.set({ value: cfg, scope: 'regular' });
  }).catch(() => {});
  return proxyChain.then(() => true);
}

function releaseProxy() {
  proxyChain = proxyChain.then(async () => {
    proxyUsers = Math.max(0, proxyUsers - 1);
    if (proxyUsers > 0) return;
    const saved = proxySaved;
    proxySaved = null;
    if (saved && saved.levelOfControl === 'controlled_by_this_extension') await chrome.proxy.settings.set({ value: saved.value, scope: 'regular' });
    else await chrome.proxy.settings.clear({ scope: 'regular' });
  }).catch(() => {});
  return proxyChain;
}

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isBinaryType(ct) {
  ct = (ct || '').toLowerCase();
  if (!ct) return false;
  if (/^(text\/|application\/(json|xml|javascript|x-www-form-urlencoded|graphql))/.test(ct)) return false;
  if (/(\+json|\+xml|charset=)/.test(ct)) return false;
  return /^(image|audio|video|font)\//.test(ct) || /^application\/(pdf|zip|octet-stream|gzip|x-|vnd\.)/.test(ct);
}

function toBase64(buf) {
  const bytes = new Uint8Array(buf);
  if (bytes.toBase64) return bytes.toBase64(); // native in newer Chrome, several times faster
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x1000) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x1000));
  }
  return btoa(bin);
}

/** With `port` the body is streamed to it and nothing is returned on success; without, the whole body is returned. */
async function handleRequest(payload, origin, requestId, port) {
  const allowlist = await getAllowlist();
  if (!allowlist.includes(origin)) {
    return { error: `Origin ${origin} is not in the extension allowlist. Please add it in the extension options.` };
  }

  const { method, url, headers, body, localProxy, timeout, followRedirects } = payload;
  
  const forbiddenKeys = ['origin', 'referer', 'cookie', 'host', 'user-agent'];
  const requestHeaders = [];
  const fetchHeaders = new Headers();
  
  for (const [key, value] of Object.entries(headers || {})) {
    if (forbiddenKeys.includes(key.toLowerCase())) {
      requestHeaders.push({ header: key, operation: 'set', value: value });
    } else {
      fetchHeaders.append(key, value);
    }
  }

  let normalizedUrl = url;
  try {
    const u = new URL(url);
    u.hash = ''; // fetch() never sends the fragment
    normalizedUrl = u.href;
  } catch (e) {
    return { error: `Invalid URL: ${url}` };
  }

  const controller = new AbortController();
  if (requestId) inflight.set(requestId, { controller, origin });
  const collector = { url: normalizedUrl, cookies: [], netIds: [] };
  collector.whenSeen = new Promise((r) => { collector.seen = r; });
  const marker = String(nextMarker++);
  const { cookies } = collector;
  const signature = JSON.stringify(requestHeaders.map((h) => [h.header.toLowerCase(), String(h.value)]).sort());

  let entered = false;
  let proxyAcquired = false;
  let ruleId = null;
  let timer;
  let timedOut = false;
  // Once the response headers are here (or the request failed) the URL's header rule is no longer needed.
  const settle = async () => {
    if (ruleId !== null) {
      const id = ruleId;
      ruleId = null;
      await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [id] });
    }
    if (entered) { entered = false; leaveGate(normalizedUrl); }
  };

  try {
    // Increment session request counter (shown in popup)
    chrome.storage.session.get({ reqCount: 0 }).then(({ reqCount }) => {
      chrome.storage.session.set({ reqCount: (reqCount || 0) + 1 });
    }).catch(() => {});

    const init = {
      method: method || 'GET',
      headers: fetchHeaders,
      credentials: 'omit', // 0.7.4
      signal: controller.signal
    };
    if (followRedirects === false) init.redirect = 'manual';
    if (body && method !== 'GET' && method !== 'HEAD') {
      if (body._isFormData) {
        const form = new FormData();
        for (const i of body.items) {
          if (i.type === 'file') form.append(i.key, i.blob, i.filename);
          else form.append(i.key, String(i.value ?? ''));
        }
        fetchHeaders.delete('content-type'); // fetch() sets it with the boundary
        init.body = form;
      } else if (body._isBinary) {
        init.body = body.blob;
      } else {
        init.body = body;
      }
    }
    
    const marked = (await rulesReady) && canCollect;
    await enterGate(normalizedUrl, signature, controller.signal);
    entered = true;
    if (requestHeaders.length > 0) {
      ruleId = nextRuleId++;
      await chrome.declarativeNetRequest.updateSessionRules({
        addRules: [{
          id: ruleId,
          priority: 1,
          action: {
            type: 'modifyHeaders',
            requestHeaders: requestHeaders
          },
          condition: {
            // urlFilter treats * | ^ as wildcards; match the exact URL via an escaped regex instead.
            regexFilter: '^' + escapeRegex(normalizedUrl) + '$',
            tabIds: [-1] // Target background script requests
          }
        }]
      });
    }
    if (marked) {
      collectors.set(marker, collector);
      fetchHeaders.set(MARKER, marker);
    }
    proxyAcquired = await acquireProxy(localProxy);
    const startTime = Date.now();
    // Until the response headers arrive; a body that keeps coming is not cut off.
    if (timeout > 0) timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeout);
    const res = await fetch(url, init);
    clearTimeout(timer);
    const time = Date.now() - startTime;
    // webRequest reports the headers on its own schedule, which can be after fetch() resolves.
    if (marked) await Promise.race([collector.whenSeen, new Promise((r) => setTimeout(r, 1000))]);
    await settle();
    
    const responseHeaders = {};
    for (const [key, value] of res.headers.entries()) {
      responseHeaders[key] = value;
    }
    let { status, statusText } = res;
    // A redirect that was not followed is opaque to fetch(); its status and headers come from webRequest (no body).
    if (res.type === 'opaqueredirect') {
      if (!collector.head) return { error: 'The server answered with a redirect, but the extension could not read it.' };
      status = collector.head.statusCode;
      statusText = String(collector.head.statusLine || '').replace(/^\S+\s+\d+\s*/, '');
      for (const h of collector.head.responseHeaders || []) {
        const name = h.name.toLowerCase();
        if (name !== 'set-cookie') responseHeaders[name] = h.value;
      }
    }
    
    const isBase64 = isBinaryType(res.headers.get('content-type'));
    if (port) {
      if (cookies.length) responseHeaders['set-cookie'] = cookies;
      port.postMessage({
        type: 'HEAD',
        response: {
          status, statusText, headers: responseHeaders, isBase64, time, stream: true,
          size: Number(res.headers.get('content-length')) || 0,
        },
      });
      await streamBody(res, port, controller);
      return null;
    }

    const buf = await res.arrayBuffer();
    const responseBody = isBase64 ? toBase64(buf) : new TextDecoder('utf-8').decode(buf);
    if (cookies.length) responseHeaders['set-cookie'] = cookies;
    return {
      status,
      statusText,
      headers: responseHeaders,
      body: responseBody,
      isBase64,
      size: buf.byteLength,
      time
    };
  } catch (e) {
    if (timedOut) return { error: `Request timed out after ${timeout} ms`, canceled: false };
    return { error: e.name === 'AbortError' ? 'Request was canceled by user.' : e.message, canceled: e.name === 'AbortError' };
  } finally {
    clearTimeout(timer);
    if (requestId) inflight.delete(requestId);
    collectors.delete(marker);
    collector.netIds.forEach((id) => byNetId.delete(id));
    if (proxyAcquired) await releaseProxy();
    await settle();
  }
}
