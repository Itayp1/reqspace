// Pure Node HTTP(S) request helper for the Electron main process (client certs,
// proxy, verifySsl, timeout, abort). No Electron imports so it can be unit-tested
// and run with plain Node.
const http = require('http');
const dns = require('dns');
const https = require('https');
const tls = require('tls');
const fs = require('fs');
const crypto = require('crypto');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');

/** Does `pattern` match `hostname`? "*.example.com" matches subdomains only, never "example.com". */
function hostnameMatches(pattern, hostname) {
  const p = String(pattern || '').trim().toLowerCase();
  const h = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!p || !h) return false;
  if (p.startsWith('*.')) {
    if (/^[\d.]+$/.test(h) || h.includes(':')) return false; // wildcards never match IP literals
    const suffix = p.slice(1); // ".example.com"
    return h.length > suffix.length && h.endsWith(suffix);
  }
  return p === h;
}

/** Pick the client certificate for a hostname: exact match wins over wildcard. */
function findClientCertificate(certs, hostname) {
  if (!Array.isArray(certs)) return undefined;
  const exact = certs.find((c) => c && !String(c.hostname).trim().startsWith('*.') && hostnameMatches(c.hostname, hostname));
  return exact || certs.find((c) => c && hostnameMatches(c.hostname, hostname));
}

/** NO_PROXY style list: "localhost, .corp.com, *.x.com, host:port". */
function bypassProxy(noProxy, hostname) {
  const h = String(hostname).toLowerCase();
  return String(noProxy || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean).some((e) => {
    if (e === '*') return true;
    const entry = e.replace(/:\d+$/, '');
    if (entry.startsWith('*.')) return h.endsWith(entry.slice(1));
    if (entry.startsWith('.')) return h.endsWith(entry) || h === entry.slice(1);
    return h === entry;
  });
}

// Link-local / cloud metadata (same rule as client/src/utils/linkLocal.ts): a script request never goes there.
const LINK_LOCAL_BLOCKED = 'Blocked: scripts cannot send requests to link-local or cloud metadata addresses';
function isLinkLocalAddress(ip) {
  const a = String(ip).toLowerCase().replace(/^\[|\]$/g, '');
  const v4 = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(a);
  if (v4) return (Number(v4[1]) === 169 && Number(v4[2]) === 254) || a === '100.100.100.200';
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(a);
  if (mapped) return isLinkLocalAddress(mapped[1]);
  const hex = /^::ffff:([0-9a-f]{1,4}):[0-9a-f]{1,4}$/.exec(a);
  if (hex) return parseInt(hex[1], 16) === 0xa9fe;
  return /^fe[89ab][0-9a-f]?:/.test(a) || a === 'fd00:ec2::254';
}
const isMetadataHost = (hostname) => /^(metadata\.google\.internal|metadata\.goog|metadata)\.?$/i.test(hostname) || isLinkLocalAddress(hostname);
/** dns.lookup that refuses a name resolving to a link-local address (a script request's DNS rebinding). */
function linkLocalSafeLookup(hostname, options, callback) {
  dns.lookup(hostname, options, (err, address, family) => {
    if (err) return callback(err, address, family);
    const all = Array.isArray(address) ? address : [{ address }];
    if (all.some((a) => isLinkLocalAddress(a.address))) return callback(new Error(LINK_LOCAL_BLOCKED));
    callback(null, address, family);
  });
}

/** True when `url` is the server at `origin`, under any loopback name (the URL parser already normalizes 127.1 and friends). */
function isSameServer(url, origin) {
  const a = new URL(url);
  const b = new URL(origin);
  const port = (u) => u.port || (u.protocol === 'https:' ? '443' : '80');
  const host = (u) => (/^(([^.]+\.)*localhost\.?|127(\.\d+){3}|0\.0\.0\.0|\[::1?\]|\[::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}\])$/.test(u.hostname) ? 'loopback' : u.hostname);
  return port(a) === port(b) && host(a) === host(b);
}

// Headers that carry a credential by their name. The same rule as SECRET_HEADER in server/src/utils/secretMasks.ts.
const SECRET_HEADER = /(token|secret|key|auth|signature|password|cookie|session|credential)/i;

/** May a redirect from `from` to `to` keep the credentials? Same host and port, or the upgrade of http to https. */
function sameHost(from, to) {
  if (from.hostname !== to.hostname) return false;
  if (from.protocol === to.protocol) return from.port === to.port;
  return from.protocol === 'http:' && to.protocol === 'https:' && !from.port && !to.port;
}

function basicAuth(proxy) {
  return 'Basic ' + Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password || '')}`).toString('base64');
}

function connectViaProxy(proxy, targetHost, targetPort, signal) {
  return new Promise((resolve, reject) => {
    const pHttps = proxy.protocol === 'https:';
    const headers = { Host: `${targetHost}:${targetPort}` };
    if (proxy.username) headers['Proxy-Authorization'] = basicAuth(proxy);
    const req = (pHttps ? https : http).request({
      host: proxy.hostname, port: proxy.port || (pHttps ? 443 : 80), method: 'CONNECT',
      path: `${targetHost}:${targetPort}`, headers, signal,
    });
    req.on('connect', (res, socket) => {
      if (res.statusCode !== 200) { socket.destroy(); return reject(new Error(`Proxy CONNECT failed: ${res.statusCode}`)); }
      resolve(socket);
    });
    req.on('error', (e) => reject(e.name === 'AbortError' ? e : new Error(`Proxy error: ${e.message}`)));
    req.end();
  });
}

/** The bytes of a file part: a picked file is read from disk as it is sent (`filePath` comes from preload.js only). */
async function fileBlob(part) {
  return part.filePath ? fs.openAsBlob(part.filePath) : new Blob([part.bytes || new Uint8Array()]);
}

/** multipart/form-data as one Blob over the file blobs: its size is known up front and nothing is copied. Escaping matches the browser's. */
async function multipart(items) {
  const boundary = `----reqSpaceFormBoundary${crypto.randomBytes(12).toString('hex')}`;
  const crlf = (s) => String(s ?? '').replace(/\r\n|\r|\n/g, '\r\n');
  const name = (s) => crlf(s).replace(/\r/g, '%0D').replace(/\n/g, '%0A').replace(/"/g, '%22');
  const parts = [];
  for (const i of items) {
    parts.push(`--${boundary}\r\nContent-Disposition: form-data; name="${name(i.key)}"`);
    if (i.type === 'file') {
      const type = String(i.contentType || 'application/octet-stream').replace(/[\r\n]/g, '');
      parts.push(`; filename="${name(i.filename)}"\r\nContent-Type: ${type}\r\n\r\n`, await fileBlob(i), '\r\n');
    } else {
      parts.push(`\r\n\r\n${crlf(i.value)}\r\n`);
    }
  }
  parts.push(`--${boundary}--\r\n`);
  return { blob: new Blob(parts), contentType: `multipart/form-data; boundary=${boundary}` };
}

const canceled = () => Object.assign(new Error('Request was canceled by user.'), { name: 'AbortError', canceled: true });

/** Response text: UTF-16 (BOM FF FE / FE FF) as such, everything else as UTF-8. */
function decodeText(buf, contentType = '') {
  if (buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString('utf16le');
  if (buf[0] === 0xfe && buf[1] === 0xff) return Buffer.from(buf.subarray(2, 2 + ((buf.length - 2) & ~1))).swap16().toString('utf16le');
  // The Content-Type charset (ISO-8859-1, windows-1252, ...); unknown ones fall back to UTF-8.
  const charset = /charset\s*=\s*"?([\w.:-]+)/i.exec(contentType)?.[1];
  if (charset && !/^utf-?8$/i.test(charset)) { try { return new TextDecoder(charset).decode(buf); } catch { /* unknown charset */ } }
  return buf.toString('utf8');
}

/**
 * payload: { method, url, headers, body, timeout, verifySsl, followRedirects,
 *            clientCertificates: [{hostname,cert,key,passphrase}], cert?: {cert,key,passphrase},
 *            localProxy?: {url,noProxy,authEnabled,username,password} }
 * opts.signal: AbortSignal
 * opts.blockedOrigin: this server is never sent to, not even through a redirect
 * opts.maxBytes: past this the body is not buffered; resolves with body '' and oversized: { res, chunks, sizeKnown }
 * Resolves { status, statusText, headers, body, isBase64, responseTime, size } or throws.
 */
/** Is `url` on the list of script allowed hosts? Same rules as client/src/utils/scriptHosts.ts (exact host[:port], or *.domain). */
function scriptHostAllowed(list, url) {
  const want = url.host.toLowerCase();
  const split = (h) => { const m = /^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/.exec(h); return m ? { name: m[1], port: m[2] || '' } : { name: h, port: '' }; };
  const w = split(want);
  return list.some((entry) => {
    const e = split(String(entry).toLowerCase());
    if (e.port !== w.port) return false;
    return e.name.startsWith('*.') ? w.name.endsWith(e.name.slice(1)) && w.name.length > e.name.length - 1 : e.name === w.name;
  });
}

async function sendRequest(payload, opts = {}, _redirects = 0) {
  const start = Date.now();
  const url = new URL(payload.url);
  if (opts.blockedOrigin && isSameServer(url, opts.blockedOrigin)) throw new Error("Blocked: requests to the desktop app's own server are not allowed.");
  if (payload.blockLinkLocal && isMetadataHost(url.hostname)) throw new Error(LINK_LOCAL_BLOCKED);
  const isHttps = url.protocol === 'https:';
  const method = (payload.method || 'GET').toUpperCase();
  const headers = { ...(payload.headers || {}) };
  const signal = opts.signal;
  if (signal && signal.aborted) throw canceled();

  const clientCert = (isHttps && (payload.cert || findClientCertificate(payload.clientCertificates, url.hostname))) || undefined;

  let proxy;
  const lp = payload.localProxy;
  if (lp && lp.url && !bypassProxy(lp.noProxy, url.hostname)) {
    proxy = new URL(lp.url);
    if (lp.authEnabled && lp.username) { proxy.username = lp.username; proxy.password = lp.password || ''; }
  }

  const reqOpts = {
    method, headers, signal,
    host: url.hostname.replace(/^\[|\]$/g, ''),
    port: url.port || (isHttps ? 443 : 80),
    path: url.pathname + url.search,
    agent: false,
  };
  if (payload.blockLinkLocal) reqOpts.lookup = linkLocalSafeLookup;
  if (isHttps) {
    reqOpts.rejectUnauthorized = payload.verifySsl !== false;
    if (clientCert) {
      reqOpts.cert = clientCert.cert; reqOpts.key = clientCert.key;
      if (clientCert.passphrase) reqOpts.passphrase = clientCert.passphrase;
    }
    reqOpts.servername = /^[\d.]+$/.test(reqOpts.host) || reqOpts.host.includes(':') ? undefined : reqOpts.host;
  }

  let transport = isHttps ? https : http;
  try {
    if (proxy) {
      if (isHttps) {
        // Tunnel through CONNECT, then do TLS (with the client cert) over the tunnel.
        const socket = await connectViaProxy(proxy, reqOpts.host, reqOpts.port, signal);
        reqOpts.createConnection = () => tls.connect({
          socket, servername: reqOpts.servername, rejectUnauthorized: reqOpts.rejectUnauthorized,
          cert: reqOpts.cert, key: reqOpts.key, passphrase: reqOpts.passphrase,
        });
      } else {
        // Plain HTTP: absolute-URI forwarding to the proxy.
        reqOpts.host = proxy.hostname; reqOpts.port = proxy.port || (proxy.protocol === 'https:' ? 443 : 80);
        reqOpts.path = url.href;
        if (!Object.keys(headers).some((k) => k.toLowerCase() === 'host')) headers.Host = url.host;
        if (proxy.username) headers['Proxy-Authorization'] = basicAuth(proxy);
        transport = proxy.protocol === 'https:' ? https : http;
      }
    }
  } catch (e) {
    throw e.name === 'AbortError' ? canceled() : e;
  }

  let bodyBuf;
  let bodyBlob; // files: streamed into the socket, not read into one buffer
  let b = payload.body;
  if (b != null && method !== 'GET' && method !== 'HEAD') {
    if (b._isBinary && b._isFormData) throw new Error('Invalid request body');
    if (b._isBinary) {
      bodyBlob = await fileBlob(b);
    } else if (b._isFormData) {
      const form = await multipart(b.items);
      bodyBlob = form.blob;
      for (const k of Object.keys(headers)) if (/^content-(type|length)$/i.test(k)) delete headers[k];
      headers['Content-Type'] = form.contentType;
    } else {
      bodyBuf = Buffer.isBuffer(b) ? b : typeof b === 'string' ? Buffer.from(b) : b && b.base64 ? Buffer.from(b.base64, 'base64') : Buffer.from(JSON.stringify(b));
    }
    if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-length')) headers['Content-Length'] = bodyBlob ? bodyBlob.size : bodyBuf.length;
  }

  const res = await new Promise((resolve, reject) => {
    const req = transport.request(reqOpts, resolve);
    if (payload.timeout > 0) {
      req.setTimeout(payload.timeout, () => req.destroy(Object.assign(new Error(`Request timed out after ${payload.timeout}ms`), { code: 'ETIMEDOUT' })));
    }
    req.on('error', (e) => reject(e.name === 'AbortError' || e.code === 'ABORT_ERR' ? canceled() : e));
    if (bodyBlob) {
      pipeline(Readable.fromWeb(bodyBlob.stream()), req).catch((e) => reject(e.name === 'AbortError' || e.code === 'ABORT_ERR' ? canceled() : e));
      return;
    }
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });

  const status = res.statusCode;
  if (payload.followRedirects !== false && [301, 302, 303, 307, 308].includes(status) && res.headers.location && _redirects < 10) {
    res.resume();
    const next = { ...payload, url: new URL(res.headers.location, url).href };
    if (payload.allowedHosts && !scriptHostAllowed(payload.allowedHosts, new URL(next.url))) throw new Error(`Blocked: ${new URL(next.url).host} is not in this workspace's Script allowed hosts (the request was redirected there)`);
    if (status === 303 || ((status === 301 || status === 302) && method === 'POST')) { next.method = 'GET'; next.body = undefined; }
    if (!sameHost(url, new URL(next.url))) {
      // Another host gets none of the first one's credentials; a certificate picked by hostname is looked up again.
      next.headers = Object.fromEntries(Object.entries(payload.headers || {}).filter(([k]) => !SECRET_HEADER.test(k)));
      delete next.cert;
    }
    return sendRequest(next, opts, _redirects + 1);
  }

  const outHeaders = { ...res.headers }; // set-cookie stays an array
  const max = opts.maxBytes || Infinity;
  const declared = Number(res.headers['content-length']) || 0;
  const chunks = [];
  let total = 0;
  let overflow = declared > max; // known up front: nothing is read
  if (!overflow) {
    await new Promise((resolve, reject) => {
      const onData = (c) => {
        chunks.push(c);
        total += c.length;
        if (total > max) { res.off('data', onData); res.pause(); overflow = true; resolve(); }
      };
      res.on('data', onData);
      res.on('end', resolve);
      res.on('error', (e) => reject(e.name === 'AbortError' || e.code === 'ABORT_ERR' ? canceled() : e));
      res.on('aborted', () => reject(signal && signal.aborted ? canceled() : new Error('Response aborted')));
    });
  }
  if (overflow) {
    // Not buffered further: the caller streams `res` (after `chunks`) to disk or destroys it. Wait on the user, so no idle timeout.
    res.pause();
    if (res.socket) res.socket.setTimeout(0);
    return {
      status, statusText: res.statusMessage || '', headers: outHeaders,
      body: '', isBase64: false, responseTime: Date.now() - start, size: declared || total,
      oversized: { res, chunks, sizeKnown: declared > 0 },
    };
  }
  const buf = Buffer.concat(chunks);
  const ct = String(res.headers['content-type'] || '').toLowerCase();
  const isText = !ct || /^text\/|json|xml|javascript|x-www-form-urlencoded|html/.test(ct);
  const isBase64 = buf.length > 0 && !isText;
  // A big body crosses the IPC boundary as bytes: the renderer does not decode what it only downloads.
  const asBytes = buf.length > (isBase64 ? 5 : 25) * 1024 * 1024;
  return {
    status, statusText: res.statusMessage || '', headers: outHeaders,
    body: asBytes ? '' : isBase64 ? buf.toString('base64') : decodeText(buf, ct),
    ...(asBytes ? { bytes: buf } : {}),
    isBase64, responseTime: Date.now() - start, size: buf.length,
  };
}

// The signed-in user's certificates, read once per session (`key`) and again after `forget()`.
// A failed read gives none, and the request still goes out.
function certificateLoader(read, ttlMs = 60000) {
  let cached;
  const load = async (key) => {
    if (cached && cached.key === key && Date.now() - cached.at < ttlMs) return cached.certs;
    try {
      const certs = await read();
      cached = { key, certs, at: Date.now() };
      return certs;
    } catch {
      return [];
    }
  };
  load.forget = () => { cached = undefined; };
  return load;
}

module.exports = { scriptHostAllowed, isLinkLocalAddress, sendRequest, hostnameMatches, findClientCertificate, bypassProxy, sameHost, certificateLoader };
