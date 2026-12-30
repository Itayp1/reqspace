// Runtime of the downloaded documentation file (DOCS-HTML). Plain browser JS, no imports: it runs from file://
// on a machine without reqspace. Everything is drawn with textContent, so nothing in the data becomes markup, except
// `descriptionHtml`: a description the app drew with its safe Markdown renderer and sanitised (DOMPurify) at export.
(function () {
  var data = JSON.parse(document.getElementById('docs-data').textContent);
  var storeKey = 'reqspace-docs:' + data.collection.name;

  function h(tag, attrs) {
    var el = document.createElement(tag);
    for (var k in attrs || {}) {
      var v = attrs[k];
      if (v == null || v === false) continue;
      if (k === 'text') el.textContent = v;
      else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (var i = 2; i < arguments.length; i++) {
      var c = arguments[i];
      if (c == null || c === false) continue;
      (Array.isArray(c) ? c : [c]).forEach(function (x) { if (x != null && x !== false) el.append(x); });
    }
    return el;
  }

  // A description: the drawn Markdown when the export has it, else the plain text.
  function desc(o, testId) {
    if (!o || !o.description) return null;
    if (!o.descriptionHtml) return h('p', { class: 'desc', dir: 'auto', 'data-testid': testId, text: o.description });
    var d = h('div', { class: 'desc md', dir: 'auto', 'data-testid': testId });
    d.innerHTML = o.descriptionHtml;
    return d;
  }

  // ---- variables -------------------------------------------------------------------------------------------
  var vars = {};
  (data.variables || []).forEach(function (v) { vars[v.key] = v.value || ''; });
  try { Object.assign(vars, JSON.parse(localStorage.getItem(storeKey) || '{}')); } catch (e) { /* private mode */ }
  function saveVars() { try { localStorage.setItem(storeKey, JSON.stringify(vars)); } catch (e) { /* ignore */ } }

  function uuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) { var r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16); });
  }
  var dynamic = {
    $guid: uuid, $randomUUID: uuid,
    $timestamp: function () { return String(Math.floor(Date.now() / 1000)); },
    $isoTimestamp: function () { return new Date().toISOString(); },
    $randomInt: function () { return String(Math.floor(Math.random() * 1001)); },
  };
  function resolve(s) {
    return String(s == null ? '' : s).replace(/\{\{\s*([^{}]+?)\s*\}\}/g, function (all, name) {
      if (dynamic[name]) return dynamic[name]();
      return Object.prototype.hasOwnProperty.call(vars, name) ? vars[name] : all;
    });
  }

  // ---- request model ---------------------------------------------------------------------------------------
  var LANG = { json: 'JSON', xml: 'XML', html: 'HTML', javascript: 'JavaScript', text: 'Text' };
  var CT = { json: 'application/json', xml: 'application/xml', html: 'text/html', text: 'text/plain', javascript: 'application/javascript' };
  function enabled(items) { return (items || []).filter(function (i) { return i && i.key && i.enabled !== false; }); }
  function hasHeader(list, name) { return list.some(function (x) { return x[0].toLowerCase() === name; }); }

  // What the Try it form starts with: the saved URL, headers (auth and content type included) and body, still with {{variables}}.
  function draft(r) {
    var url = r.url || '';
    var headers = enabled(r.headers).map(function (x) { return [x.key, x.value || '']; });
    var a = r.auth || {};
    if (a.type === 'bearer' && !hasHeader(headers, 'authorization')) headers.push(['Authorization', 'Bearer ' + ((a.bearer && a.bearer.token) || '{{token}}')]);
    if (a.type === 'basic' && !hasHeader(headers, 'authorization')) headers.push(['Authorization', 'Basic {{base64(' + ((a.basic && a.basic.username) || 'user') + ':' + ((a.basic && a.basic.password) || 'password') + ')}}']);
    if (a.type === 'apikey' && a.apikey && a.apikey.key) {
      var val = a.apikey.value || '{{' + a.apikey.key + '}}';
      if (a.apikey.in === 'query') url += (url.indexOf('?') === -1 ? '?' : '&') + encodeURIComponent(a.apikey.key) + '=' + val;
      else headers.push([a.apikey.key, val]);
    }
    var b = r.body || { mode: 'none' }, body = '';
    if (b.mode === 'raw') {
      body = b.raw || '';
      if (!hasHeader(headers, 'content-type') && body) headers.push(['Content-Type', CT[b.rawLanguage] || 'application/json']);
    } else if (b.mode === 'graphql' && b.graphql) {
      var gv; try { gv = b.graphql.variables ? JSON.parse(b.graphql.variables) : undefined; } catch (e) { gv = b.graphql.variables; }
      body = JSON.stringify({ query: b.graphql.query, variables: gv }, null, 2);
      if (!hasHeader(headers, 'content-type')) headers.push(['Content-Type', 'application/json']);
    } else if (b.mode === 'urlencoded') {
      body = enabled(b.urlencoded).map(function (x) { return x.key + '=' + (x.value || ''); }).join('\n');
      if (!hasHeader(headers, 'content-type')) headers.push(['Content-Type', 'application/x-www-form-urlencoded']);
    } else if (b.mode === 'form-data') {
      body = enabled(b.formData).map(function (x) { return x.key + '=' + (x.value || ''); }).join('\n');
    }
    return { method: (r.method || 'GET').toUpperCase(), url: url, headers: headers.map(function (x) { return x[0] + ': ' + x[1]; }).join('\n'), body: body, mode: b.mode };
  }

  // Basic auth placeholder: {{base64(user:pass)}} after the variables are filled in.
  function resolveAll(s) { return resolve(s).replace(/\{\{base64\(([^)]*)\)\}\}/g, function (_, v) { try { return btoa(v); } catch (e) { return v; } }); }

  function parseHeaders(text) {
    return text.split('\n').map(function (l) { var i = l.indexOf(':'); return i > 0 ? [l.slice(0, i).trim(), l.slice(i + 1).trim()] : null; })
      .filter(function (x) { return x && x[0]; });
  }
  function pairs(text) {
    return text.split('\n').filter(function (l) { return l.trim(); }).map(function (l) { var i = l.indexOf('='); return i === -1 ? [l, ''] : [l.slice(0, i), l.slice(i + 1)]; });
  }

  function built(form) {
    var method = form.method, url = resolveAll(form.url.value), headers = parseHeaders(resolveAll(form.headers.value)), body = null;
    var text = resolveAll(form.body ? form.body.value : '');
    if (method !== 'GET' && method !== 'HEAD' && text) {
      if (form.mode === 'urlencoded') body = new URLSearchParams(pairs(text)).toString();
      else if (form.mode === 'form-data') { body = new FormData(); pairs(text).forEach(function (p) { body.append(p[0], p[1]); }); }
      else body = text;
    }
    return { method: method, url: url, headers: headers, body: body, text: text };
  }

  function q(s) { return "'" + String(s).replace(/'/g, "'\\''") + "'"; }
  function curl(form) {
    var b = built(form), out = ['curl -X ' + b.method + ' ' + q(b.url)];
    b.headers.forEach(function (x) { out.push('  -H ' + q(x[0] + ': ' + x[1])); });
    if (b.body != null) {
      if (form.mode === 'form-data') pairs(b.text).forEach(function (p) { out.push('  -F ' + q(p[0] + '=' + p[1])); });
      else out.push('  --data-raw ' + q(typeof b.body === 'string' ? b.body : b.text));
    }
    return out.join(' \\\n');
  }

  // ---- response shape ----------------------------------------------------------------------------------------
  function typeOf(v) { return v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v; }
  function fields(value) {
    var rows = [];
    (function walk(v, path) {
      if (rows.length >= 300) return;
      var t = typeOf(v);
      if (path) rows.push([path, t, t === 'object' || t === 'array' ? '' : String(v).slice(0, 80)]);
      if (t === 'object') Object.keys(v).forEach(function (k) { walk(v[k], path ? path + '.' + k : k); });
      else if (t === 'array' && v.length) walk(v[0], path + '[]');
    })(value, '');
    return rows;
  }
  function pretty(body) {
    if (body == null) return '';
    try { return JSON.stringify(JSON.parse(body), null, 2); } catch (e) { return String(body); }
  }
  function statusPill(status, text) {
    return h('span', { class: 'st st-' + String(status || 0).charAt(0), text: (status || 'Error') + (text ? ' ' + text : '') });
  }
  function kvTable(rows, cols) {
    return h('table', null, h('thead', null, h('tr', null, cols.map(function (c) { return h('th', { text: c }); }))),
      h('tbody', null, rows.map(function (r) { return h('tr', null, r.map(function (c, i) { return h('td', { class: i === 0 ? 'k' : null, text: c }); })); })));
  }
  function headerRows(obj) {
    return Object.keys(obj || {}).map(function (k) { var v = obj[k]; return [k, Array.isArray(v) ? v.join(', ') : String(v)]; });
  }

  function responseView(res) {
    var json; try { json = JSON.parse(res.body); } catch (e) { json = undefined; }
    var out = [h('div', { class: 'row' }, statusPill(res.status, res.statusText),
      res.responseTime > 0 ? h('span', { class: 'note', text: res.responseTime + ' ms' }) : null,
      res.bodyTruncated ? h('span', { class: 'note', text: 'Body truncated when it was saved' }) : null)];
    var hr = headerRows(res.headers);
    if (hr.length) out.push(h('h4', { text: 'Headers' }), kvTable(hr, ['Header', 'Value']));
    if (json !== undefined && typeOf(json) !== 'string') {
      var f = fields(json);
      if (f.length) out.push(h('h4', { text: 'Fields' }), kvTable(f, ['Field', 'Type', 'Example']));
    }
    out.push(h('h4', { text: 'Body' }), h('pre', { text: res.binary ? '(binary content)' : pretty(res.body) || '(empty)' }));
    return out;
  }

  function examples(r) {
    if (!r.examples || !r.examples.length) return null;
    var box = h('div', { 'data-testid': 'doc-examples' }), view = h('div');
    var tabs = h('div', { class: 'tabs', role: 'tablist' });
    r.examples.forEach(function (ex, i) {
      var b = h('button', { type: 'button', role: 'tab', 'aria-selected': i === 0 ? 'true' : 'false', text: (ex.name || 'Example') + ' · ' + ex.response.status,
        onclick: function () { tabs.querySelectorAll('button').forEach(function (x) { x.setAttribute('aria-selected', 'false'); }); b.setAttribute('aria-selected', 'true'); show(ex); } });
      tabs.append(b);
    });
    function show(ex) { view.replaceChildren.apply(view, [ex.description ? h('p', { class: 'desc', text: ex.description }) : null].concat(responseView(ex.response)).filter(Boolean)); }
    show(r.examples[0]);
    box.append(h('h4', { text: 'Example responses (saved earlier)' }), tabs, view);
    return box;
  }

  function tryIt(r) {
    var d = draft(r);
    var form = { method: d.method, mode: d.mode };
    form.url = h('input', { 'aria-label': 'URL', value: d.url, 'data-testid': 'try-url' });
    form.headers = h('textarea', { 'aria-label': 'Headers', rows: 3, 'data-testid': 'try-headers' });
    form.headers.value = d.headers;
    if (d.mode && d.mode !== 'none' && d.mode !== 'binary') { form.body = h('textarea', { 'aria-label': 'Body', rows: 6, 'data-testid': 'try-body' }); form.body.value = d.body; }
    var result = h('div', { class: 'result', 'aria-live': 'polite', 'data-testid': 'try-result' });
    var copied = h('span', { class: 'note' });
    var send = h('button', { type: 'button', class: 'btn primary', text: 'Send', 'data-testid': 'try-send', onclick: function () {
      var b = built(form), init = { method: b.method, headers: {} };
      b.headers.forEach(function (x) { init.headers[x[0]] = x[1]; });
      if (b.body != null) init.body = b.body;
      var missing = (form.url.value + form.headers.value + (form.body ? form.body.value : '')).match(/\{\{\s*([^{}$]+?)\s*\}\}/g) || [];
      missing = missing.filter(function (m) { var n = m.replace(/[{}\s]/g, ''); return !(n in vars) || vars[n] === ''; });
      result.replaceChildren(h('span', { class: 'note', text: 'Sending…' }));
      send.disabled = true;
      var t0 = performance.now();
      fetch(b.url, init).then(function (res) {
        return res.text().then(function (body) {
          var hs = {}; res.headers.forEach(function (v, k) { hs[k] = v; });
          result.replaceChildren.apply(result, [h('h4', { text: 'Live response (just now)' })].concat(responseView({ status: res.status, statusText: res.statusText, headers: hs, body: body, responseTime: Math.round(performance.now() - t0) })));
        });
      }).catch(function (e) {
        result.replaceChildren(h('div', { class: 'alert', role: 'alert', 'data-testid': 'try-blocked' },
          h('strong', { text: 'The browser could not send this request. ' }),
          'The server may not allow calls from a web page (CORS), may be unreachable from this computer, or the URL is incomplete. Use "Copy as cURL" and run it in a terminal instead.',
          missing.length ? h('div', { class: 'note', text: 'Variables without a value: ' + missing.join(', ') }) : null,
          h('div', { class: 'note', text: String(e && e.message || e) })));
      }).finally(function () { send.disabled = false; });
    } });
    var copy = h('button', { type: 'button', class: 'btn', text: 'Copy as cURL', 'data-testid': 'try-curl', onclick: function () {
      var text = curl(form);
      (navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject()).then(function () { copied.textContent = 'Copied'; },
        function () { result.replaceChildren(h('pre', { text: text })); });
    } });
    return h('div', { class: 'try' }, h('h4', { text: 'Try it' }),
      h('label', null, d.method + ' URL', form.url), h('label', null, 'Headers (one per line, Name: value)', form.headers),
      form.body ? h('label', null, d.mode === 'raw' || d.mode === 'graphql' ? 'Body' : 'Body (one per line, name=value)', form.body) : null,
      h('div', { class: 'row' }, send, copy, copied), result);
  }

  function requestPanel(r, id) {
    var p = r.body || { mode: 'none' }, a = r.auth || {}, parts = [];
    if (r.description) parts.push(desc(r, 'doc-request-description'));
    parts.push(h('div', { class: 'urlbox', text: (r.method || 'GET') + ' ' + (r.url || '') }));
    var params = enabled(r.params);
    if (params.length) parts.push(h('h4', { text: 'Query parameters' }), kvTable(params.map(function (x) { return [x.key, x.value || '', x.description || '']; }), ['Name', 'Value', 'Description']));
    var hs = enabled(r.headers);
    if (hs.length) parts.push(h('h4', { text: 'Headers' }), kvTable(hs.map(function (x) { return [x.key, x.value || '', x.description || '']; }), ['Name', 'Value', 'Description']));
    if (a.type && a.type !== 'none' && a.type !== 'inherit') parts.push(h('h4', { text: 'Authorization' }), h('p', { text: a.type === 'apikey' ? 'API key' + (a.apikey && a.apikey.key ? ' "' + a.apikey.key + '" in ' + (a.apikey.in === 'query' ? 'the query' : 'a header') : '') : a.type === 'wsse' ? 'WS-Security (SOAP)' : a.type.charAt(0).toUpperCase() + a.type.slice(1) + ' auth' }));
    if (p.mode && p.mode !== 'none') {
      // The same names as the preview in the app (DocumentationModal).
      parts.push(h('h4', { text: 'Body · ' + (p.mode === 'raw' ? LANG[p.rawLanguage || 'json'] || 'raw' : p.mode === 'urlencoded' ? 'x-www-form-urlencoded' : p.mode === 'graphql' ? 'GraphQL' : p.mode) }));
      if (p.mode === 'raw') parts.push(h('pre', { text: pretty(p.raw) }));
      else if (p.mode === 'graphql' && p.graphql) parts.push(h('pre', { text: p.graphql.query }), p.graphql.variables ? h('pre', { text: pretty(p.graphql.variables) }) : null);
      else parts.push(kvTable(enabled(p.mode === 'urlencoded' ? p.urlencoded : p.formData).map(function (x) { return [x.key, x.value || '', x.description || '']; }), ['Name', 'Value', 'Description']));
    }
    parts.push(examples(r), tryIt(r));
    return h('details', { class: 'panel', id: id, 'data-testid': 'doc-request-' + r.name },
      h('summary', null, h('span', { class: 'm m-' + (r.method || 'GET').toUpperCase(), text: (r.method || 'GET').toUpperCase() }),
        h('span', { class: 'name', text: r.name }), h('span', { class: 'url', text: r.url || '' })),
      h('div', { class: 'body' }, parts));
  }

  // ---- page ----------------------------------------------------------------------------------------------------
  function byOrder(a, b) { return (a.order || 0) - (b.order || 0); }
  var nav = h('nav', { 'aria-label': 'Requests' }), main = h('main');
  var filter = h('input', { type: 'search', placeholder: 'Filter requests', 'aria-label': 'Filter requests', oninput: function () {
    var t = filter.value.toLowerCase();
    nav.querySelectorAll('a').forEach(function (a) { a.hidden = t && a.textContent.toLowerCase().indexOf(t) === -1; });
  } });
  nav.append(filter);

  main.append(h('header', null, h('h1', { text: data.collection.name }),
    h('div', { class: 'meta', text: 'API documentation · exported ' + new Date(data.exportedAt).toLocaleString() + (data.environmentName ? ' · environment: ' + data.environmentName : '') }),
    desc(data.collection, 'doc-description')));

  // Placeholders the Try it forms need but the export did not list (a removed bearer token becomes {{token}}).
  var listed = {};
  (data.variables || []).forEach(function (v) { listed[v.key] = true; });
  data.variables = (data.variables || []).slice();
  data.requests.forEach(function (r) {
    var d = draft(r), re = /\{\{\s*([^{}$()]+?)\s*\}\}/g, m;
    while ((m = re.exec(d.url + '\n' + d.headers + '\n' + d.body))) {
      if (listed[m[1]]) continue;
      listed[m[1]] = true;
      data.variables.push({ key: m[1], value: '', secret: /token|key|secret|pass|auth/i.test(m[1]) });
      if (!(m[1] in vars)) vars[m[1]] = '';
    }
  });

  if (data.variables.length) {
    var rows = data.variables.map(function (v) {
      var input = h('input', { value: vars[v.key] || '', 'aria-label': v.key, type: v.secret ? 'password' : 'text', autocomplete: 'off', 'data-testid': 'var-' + v.key,
        oninput: function () { vars[v.key] = input.value; saveVars(); } });
      return h('tr', null, h('td', { class: 'k', text: v.key }), h('td', null, input), h('td', null, v.secret ? h('span', { class: 'secret', text: 'secret: fill in yourself' }) : !vars[v.key] ? h('span', { class: 'secret', text: 'fill in' }) : null));
    });
    main.append(h('details', { class: 'panel vars', open: true }, h('summary', null, h('span', { class: 'name', text: 'Variables' }),
      h('span', { class: 'url', text: 'Used by Try it in place of {{name}}. Kept in this browser only.' })),
      h('div', { class: 'body' }, h('table', null, h('tbody', null, rows)))));
  }

  var n = 0;
  function add(r) {
    var id = 'req-' + (n++);
    nav.append(h('a', { href: '#' + id, onclick: function () { document.getElementById(id).open = true; } },
      h('span', { class: 'm m-' + (r.method || 'GET').toUpperCase(), text: (r.method || 'GET').toUpperCase() }), r.name));
    main.append(requestPanel(r, id));
  }
  function folder(key, depth) {
    var f = data.folders.find(function (x) { return x.key === key; });
    var path = []; for (var p = f; p; p = p.parent == null ? null : data.folders.find(function (x) { return x.key === p.parent; })) path.unshift(p.name);
    nav.append(h('div', { class: 'group', text: path.join(' / ') }));
    main.append(h('h2', { class: 'folder', 'data-testid': 'doc-folder-' + f.name, text: path.join(' / ') }));
    if (f.description) main.append(desc(f, 'doc-folder-description'));
    data.requests.filter(function (r) { return r.folder === key; }).sort(byOrder).forEach(add);
    data.folders.filter(function (x) { return x.parent === key; }).sort(byOrder).forEach(function (x) { folder(x.key, depth + 1); });
  }
  data.requests.filter(function (r) { return r.folder == null; }).sort(byOrder).forEach(add);
  data.folders.filter(function (f) { return f.parent == null; }).sort(byOrder).forEach(function (f) { folder(f.key, 0); });
  if (!data.requests.length) main.append(h('p', { class: 'empty', text: 'This collection has no requests.' }));
  main.append(h('p', { class: 'meta', text: 'Generated by reqspace. Secret values were removed before export.' }));

  document.getElementById('app').replaceChildren(h('div', { class: 'layout' }, nav, main));
  if (location.hash) { var t = document.getElementById(location.hash.slice(1)); if (t) t.open = true; }
})();
