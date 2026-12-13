/* reqSpace prototype base. Shared by every docs/plans/<feature>-prototype.html. Add, never rename or remove: old prototypes use it. */
'use strict';
document.body.insertAdjacentHTML('afterbegin', `<svg width="0" height="0" style="position:absolute" aria-hidden="true">
  <symbol id="i-chev" viewBox="0 0 24 24"><path d="m6 9 6 6 6-6"/></symbol>
  <symbol id="i-chevr" viewBox="0 0 24 24"><path d="m9 18 6-6-6-6"/></symbol>
  <symbol id="i-dchev" viewBox="0 0 24 24"><path d="m11 17-5-5 5-5M18 17l-5-5 5-5"/></symbol>
  <symbol id="i-plus" viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></symbol>
  <symbol id="i-x" viewBox="0 0 24 24"><path d="M18 6 6 18M6 6l12 12"/></symbol>
  <symbol id="i-dots" viewBox="0 0 24 24"><circle cx="12" cy="5" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="12" cy="19" r="1"/></symbol>
  <symbol id="i-hdots" viewBox="0 0 24 24"><circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/></symbol>
  <symbol id="i-folder" viewBox="0 0 24 24"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></symbol>
  <symbol id="i-globe" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20M2 12h20"/></symbol>
  <symbol id="i-layers" viewBox="0 0 24 24"><path d="m12 2 10 5-10 5L2 7z"/><path d="m2 17 10 5 10-5M2 12l10 5 10-5"/></symbol>
  <symbol id="i-braces" viewBox="0 0 24 24"><path d="M8 3H7a2 2 0 0 0-2 2v5a2 2 0 0 1-2 2 2 2 0 0 1 2 2v5c0 1.1.9 2 2 2h1M16 21h1a2 2 0 0 0 2-2v-5c0-1.1.9-2 2-2a2 2 0 0 1-2-2V5a2 2 0 0 0-2-2h-1"/></symbol>
  <symbol id="i-file" viewBox="0 0 24 24"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/></symbol>
  <symbol id="i-save" viewBox="0 0 24 24"><path d="M15.2 3a2 2 0 0 1 1.4.6l3.8 3.8a2 2 0 0 1 .6 1.4V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"/><path d="M17 21v-7a1 1 0 0 0-1-1H8a1 1 0 0 0-1 1v7M7 3v4a1 1 0 0 0 1 1h7"/></symbol>
  <symbol id="i-play" viewBox="0 0 24 24"><path d="M6 3l14 9-14 9V3z"/></symbol>
  <symbol id="i-down" viewBox="0 0 24 24"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3"/></symbol>
  <symbol id="i-up" viewBox="0 0 24 24"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M17 8l-5-5-5 5M12 3v12"/></symbol>
  <symbol id="i-trash" viewBox="0 0 24 24"><path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></symbol>
  <symbol id="i-refresh" viewBox="0 0 24 24"><path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8M21 3v5h-5M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16M8 16H3v5"/></symbol>
  <symbol id="i-search" viewBox="0 0 24 24"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></symbol>
  <symbol id="i-gear" viewBox="0 0 24 24"><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/></symbol>
  <symbol id="i-moon" viewBox="0 0 24 24"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></symbol>
  <symbol id="i-eye" viewBox="0 0 24 24"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></symbol>
  <symbol id="i-menu" viewBox="0 0 24 24"><path d="M4 6h16M4 12h16M4 18h16"/></symbol>
  <symbol id="i-star" viewBox="0 0 24 24"><path d="m12 2 3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01z"/></symbol>
  <symbol id="i-alert" viewBox="0 0 24 24"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4M12 17h.01"/></symbol>
  <symbol id="i-check" viewBox="0 0 24 24"><path d="M20 6 9 17l-5-5"/></symbol>
  <symbol id="i-info" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/></symbol>
  <symbol id="i-copy" viewBox="0 0 24 24"><rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></symbol>
  <symbol id="i-user" viewBox="0 0 24 24"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M19 8v6M22 11h-6"/></symbol>
  <symbol id="i-cookie" viewBox="0 0 24 24"><path d="M12 2a10 10 0 1 0 10 10 4 4 0 0 1-5-5 4 4 0 0 1-5-5"/><path d="M8.5 8.5v.01M16 15.5v.01M12 12v.01M11 17v.01M7 14v.01"/></symbol>
  <symbol id="i-paste" viewBox="0 0 24 24"><rect width="8" height="4" x="8" y="2" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/></symbol>
</svg>
`);
document.body.insertAdjacentHTML('beforeend', `<div id="app" class="app" data-testid="app"></div>
<div id="layer"></div>
<div class="toasts" id="toasts" data-testid="toasts"></div>
<button class="proto-btn" data-testid="proto-toggle" data-act="protoToggle">Prototype tools (not part of the app) ▴</button>
<div class="proto hide" id="proto" data-testid="proto-panel"></div>
`);
/* ============================== helpers ============================== */
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ic = (id, cls = '') => `<svg class="ic ${cls}"><use href="#i-${id}"/></svg>`;
const MB = 1024 * 1024, KB = 1024;
const fmtSize = (n) => n >= 1024 * MB ? `${(n / 1024 / MB).toFixed(1)} GB` : n >= MB ? `${(n / MB).toFixed(1)} MB` : n >= KB ? `${Math.round(n / KB)} KB` : `${n} B`;
const uid = () => Math.random().toString(36).slice(2, 9);
/** Name stem truncates, extension stays visible. */
const fileName = (name) => { const d = name.lastIndexOf('.'); const cut = d > 0 && name.length - d <= 10 ? d : name.length;
  return `<span class="fname" title="${esc(name)}" data-testid="file-name"><span class="stem" dir="auto">${esc(name.slice(0, cut))}</span><span class="ext">${esc(name.slice(cut))}</span></span>`; };
const hlVars = (s) => esc(s).replace(/\{\{([^}]+)\}\}/g, '<span class="v">{{$1}}</span>');

/* ============================== seed (replace per feature) ============================== */
let SEED = () => ({
  workspace: 'Acme team', user: 'Dana Levi', role: 'editor',
  collections: [
    { id: 'c1', name: 'Orders API', open: true, items: [
      { id: 'r1', name: 'Create order', method: 'POST', url: '{{baseUrl}}/orders', bodyMode: 'raw', lang: 'JSON',
        raw: '{\n  "customer": "{{customerId}}",\n  "items": [ { "sku": "A-100", "qty": 2 } ]\n}', form: [], binary: null },
      { id: 'r2', name: 'Upload receipt', method: 'POST', url: '{{baseUrl}}/receipts', bodyMode: 'form-data', raw: '', lang: 'JSON',
        form: [{ id: 'f1', on: true, key: 'note', type: 'text', value: 'March receipts' }, { id: 'f2', on: true, key: 'file', type: 'file', file: null }], binary: null },
      { id: 'r3', name: 'Get order', method: 'GET', url: '{{baseUrl}}/orders/7', bodyMode: 'none', raw: '', lang: 'JSON', form: [], binary: null },
    ] },
  ],
  globals: { name: 'Globals (Common)', vars: [ { id: 'g1', on: true, key: 'customerId', init: 'C-2041', cur: '' } ] },
  envs: [
    { id: 'e1', name: 'dev', vars: [ { id: 'v1', on: true, key: 'baseUrl', init: 'https://dev.api.test', cur: '' } ] },
    { id: 'e2', name: 'prod', vars: [ { id: 'v2', on: true, key: 'baseUrl', init: 'https://api.test', cur: '' } ] },
  ],
  activeEnv: null,
  tabs: [{ kind: 'req', id: 'r1' }], active: 0,
  sideTab: 'collections', reqTab: 'Body', drawer: false, showResp: false, resp: {}, dirty: {},
});
let S = SEED();

/* ============================== lookups ============================== */
const allReqs = () => S.collections.flatMap((c) => c.items.map((r) => Object.assign(r, { _col: c })));
const reqById = (id) => allReqs().find((r) => r.id === id);
const envById = (id) => id === 'global' ? S.globals : S.envs.find((e) => e.id === id);
const activeTab = () => S.tabs[S.active];
const curReq = () => activeTab()?.kind === 'req' ? reqById(activeTab().id) : null;
const canEdit = () => S.role !== 'viewer';
const isPhone = () => document.body.classList.contains('force-phone') || innerWidth < 768;

/* ============================== render ============================== */
function render() {
  const app = $('#app');
  app.classList.toggle('phone', isPhone());
  app.classList.toggle('drawer', !!S.drawer);
  app.innerHTML = renderSide() + `<div class="main">${renderTop()}${renderTabbar()}<div class="content ${S.showResp ? 'show-resp' : ''}" data-testid="content">${renderContent()}</div>${renderConsole()}</div>`;
  afterRender();
}
let afterRenderHooks = [];
function afterRender() { afterRenderHooks.forEach((f) => f()); }

function renderSide() {
  const t = S.sideTab;
  let body = '';
  if (t === 'collections') {
    body = `<div class="filter"><div class="in">${ic('search', 'sm')} Filter requests…</div><span class="muted" style="font-size:13px">Manual</span>${ic('chev', 'sm')}<button class="iconbtn" data-testid="side-add" title="New">${ic('plus')}</button></div>
    <div class="tree" data-testid="tree">${S.collections.map((c) => `
      <div class="node" data-act="toggleCol" data-id="${c.id}" data-testid="col-${c.id}">${ic(c.open ? 'chev' : 'chevr', 'sm')}${ic('folder', 'sm')}<span class="t" style="font-weight:500">${esc(c.name)}</span>${ic('dots', 'sm')}</div>
      ${c.open ? c.items.map((r) => `<div class="node req ${curReq()?.id === r.id ? 'on' : ''}" data-act="openReq" data-id="${r.id}" data-testid="tree-req-${r.id}"><span class="m ${r.method}">${r.method}</span><span class="t" dir="auto">${esc(r.name)}</span></div>`).join('') : ''}`).join('')}</div>`;
  } else if (t === 'envs') {
    const a = activeTab();
    const row = (id, icon, name, testid) => `<div class="node ${a?.kind === 'env' && a.id === id ? 'req on' : ''}" style="margin:2px 0" data-act="openEnv" data-id="${id}" data-testid="${testid}">${ic(icon, 'sm')}<span class="t" dir="auto">${esc(name)}</span>${id !== 'global' ? ic('dots', 'sm') : ''}</div>`;
    body = `<div class="envhead">Environments <button class="iconbtn" data-testid="env-add" title="New environment">${ic('plus')}</button></div>
    <div class="tree">${row('global', 'globe', S.globals.name, 'side-globals')}<div class="node" style="margin:2px 0">${ic('braces', 'sm')}<span class="t">Profile Variables</span></div>${S.envs.map((e) => row(e.id, 'layers', e.name, 'side-env-' + e.name)).join('')}</div>`;
  } else body = `<div class="tree muted" style="padding:16px;font-size:13px">No history yet.</div>`;
  return `<aside class="side" data-testid="sidebar">
    <div class="ws"><div class="logo">${ic('layers')}</div><div class="name">${esc(S.workspace)}</div>${ic('chev', 'sm')}<button class="iconbtn" data-act="drawer" title="Collapse">${ic('dchev')}</button></div>
    <div class="inviterow"><button class="btn sm">${ic('user', 'sm')} Invite</button></div>
    <div class="stabs">${[['collections', 'Collections'], ['envs', 'Envs'], ['history', 'History']].map(([k, l]) => `<button class="${t === k ? 'on' : ''}" data-act="sideTab" data-id="${k}" data-testid="side-tab-${k}">${l}</button>`).join('')}</div>
    ${body}
    <div class="user"><div class="avatar">${esc(S.user[0])}</div><div style="flex:1"><b>${esc(S.user)}</b><span class="muted">${S.role === 'viewer' ? 'Workspace viewer' : 'Workspace editor'}</span></div></div>
  </aside>`;
}

function renderTop() {
  const env = S.envs.find((e) => e.id === S.activeEnv);
  return `<header class="top" data-testid="topbar">
    <button class="tb phoneonly" data-act="drawer" data-testid="hamburger" title="Menu" style="margin-right:auto">${ic('menu', 'lg')}</button>
    <button class="tb desk" title="Theme" data-act="theme">${ic('moon')}</button>
    <button class="tb desk">${ic('cookie')} Cookies</button>
    <button class="tb desk">${ic('down')} Get app</button>
    <span class="sep desk"></span>
    <div class="envsel"><button data-act="envMenu" data-testid="env-select"><span class="lbl">Env:</span> ${env ? esc(env.name) : 'No environment'} ${ic('chev', 'sm')}</button><button class="eye" title="Quick look">${ic('eye')}</button></div>
    <span class="sep desk"></span>
    <button class="tb" title="Search">${ic('search', 'lg')}</button>
    <button class="tb" title="Settings" data-act="settings" data-testid="settings-btn">${ic('gear', 'lg')}</button>
  </header>`;
}

function renderTabbar() {
  return `<div class="tabbar" data-testid="tabbar">${S.tabs.map((t, i) => {
    const on = i === S.active ? 'on' : '';
    if (t.kind === 'req') { const r = reqById(t.id); return `<div class="tab ${on}" data-act="tab" data-i="${i}" data-testid="tab-${t.id}"><span class="m ${r.method}">${r.method}</span><span dir="auto" style="overflow:hidden;text-overflow:ellipsis">${esc(r.name)}</span>${S.dirty[t.id] ? '<span class="dot"></span>' : ''}<button class="x" data-act="closeTab" data-i="${i}" title="Close">✕</button></div>`; }
    const e = envById(t.id); return `<div class="tab ${on}" data-act="tab" data-i="${i}" data-testid="tab-env-${t.id}">${ic(t.id === 'global' ? 'globe' : 'layers', 'sm')}<span dir="auto">${esc(e.name)}</span>${S.dirty['env:' + t.id] ? '<span class="dot"></span>' : ''}<button class="x" data-act="closeTab" data-i="${i}" title="Close">✕</button></div>`;
  }).join('')}<div class="right"><span>${S.tabs.length}</span><button class="iconbtn" title="New tab">${ic('plus', 'sm')}</button><span class="desk">Connection</span></div></div>`;
}

function renderContent() {
  const t = activeTab();
  if (!t) return `<div style="padding:40px;text-align:center" class="muted">No open tabs.</div>`;
  return t.kind === 'req' ? renderRequest(reqById(t.id)) : renderEnv(t.id);
}

function renderRequest(r) {
  const tabs = ['Params', 'Authorization', 'Headers', 'Body', 'Pre-request Script', 'Tests', 'Comments', 'Settings'];
  return `<div class="pr-switch"><button class="${!S.showResp ? 'on' : ''}" data-act="showResp" data-id="0" data-testid="phone-request">Request</button><button class="${S.showResp ? 'on' : ''}" data-act="showResp" data-id="1" data-testid="phone-response">Response</button></div>
  <div class="reqpart" style="display:flex;flex-direction:column;flex:1;min-height:0">
    <div class="crumb"><span class="c">${esc(r._col.name)}</span><span class="c">/</span><span dir="auto">${esc(r.name)}</span>${S.dirty[r.id] ? '<span class="unsaved"><i></i>Unsaved changes</span>' : ''}<span class="fav">${ic('star', 'sm')}<span>Favorite</span></span></div>
    <div class="urlrow">
      <div class="url"><select aria-label="Method" data-testid="method"><option>${r.method}</option></select><div class="u" data-testid="url">${hlVars(r.url)}</div></div>
      <span class="tools"><button class="iconbtn desk" title="Generate code">&lt;/&gt;</button></span>
      ${canEdit() ? `<div class="split"><button class="btn" data-act="saveReq" data-testid="save">${ic('save')} Save</button><button class="btn">${ic('chev', 'sm')}</button></div>` : ''}
      <button class="btn pri send" data-act="send" data-testid="send">${ic('play', 'sm')} Send</button>
    </div>
    <div class="rtabs" role="tablist">${tabs.map((t) => `<button class="${S.reqTab === t ? 'on' : ''}" data-act="reqTab" data-id="${t}" data-testid="rtab-${t.replace(/\W/g, '')}">${t}${t === 'Body' && r.bodyMode !== 'none' ? ' <span style="color:var(--color-text-muted)">•</span>' : ''}</button>`).join('')}</div>
    <div class="rbody" data-testid="rbody">${S.reqTab === 'Body' ? renderBody(r) : `<div class="muted" style="font-size:13px">${esc(S.reqTab)}: not part of this prototype.</div>`}</div>
  </div>
  ${renderResponse(r)}`;
}

function renderBody(r) {
  const modes = ['none', 'form-data', 'x-www-form-urlencoded', 'raw', 'binary', 'GraphQL'];
  const radios = `<div class="modes" data-testid="body-modes">${modes.map((m) => `<label><input type="radio" name="bm" ${r.bodyMode === m ? 'checked' : ''} ${canEdit() ? '' : 'disabled'} data-act="bodyMode" data-id="${m}" data-testid="bm-${m}">${m}</label>`).join('')}
    ${r.bodyMode === 'raw' ? `<select class="sel" style="width:108px"><option>${r.lang}</option></select><button class="btn sm">Beautify</button>` : ''}</div>`;
  if (r.bodyMode === 'raw') return radios + renderRawEditor(r);
  if (r.bodyMode === 'form-data') return radios + renderFormData(r);
  if (r.bodyMode === 'binary') return radios + renderBinary(r);
  return radios + `<div class="muted" style="font-size:13px">This request has no body.</div>`;
}

function renderRawEditor(r) {
  const lines = r.raw.split('\n').length;
  return `<div class="editor" data-testid="body-editor"><div class="gutter" data-testid="gutter">${Array.from({ length: Math.max(lines, 1) }, (_, i) => `<div>${i + 1}</div>`).join('')}</div>
    <textarea class="code" spellcheck="false" data-testid="body-raw" data-id="${r.id}" ${canEdit() ? '' : 'readonly'}>${esc(r.raw)}</textarea></div>`;
}

function renderFormData(r) {
  return `<div class="kv" data-testid="formdata"><div class="h"><div></div><div>Key</div><div>Value</div><div>Description</div><div></div></div>
    ${r.form.map((row, i) => `<div class="r" data-testid="fd-row-${i}">
      <div class="cb"><input type="checkbox" ${row.on ? 'checked' : ''}></div>
      <div style="display:flex;gap:6px;align-items:flex-start"><input class="cell" value="${esc(row.key)}" placeholder="Key" data-testid="fd-key-${i}">${canEdit() ? `<select class="type"><option ${row.type === 'text' ? 'selected' : ''}>Text</option><option ${row.type === 'file' ? 'selected' : ''}>File</option></select>` : ''}</div>
      <div class="vcell">${row.type === 'file' ? renderFileCell(r, row, i) : `<input class="cell" value="${esc(row.value)}" placeholder="Value">`}</div>
      <div class="dcell"><input class="cell" placeholder="Description"></div>
      <div style="display:flex;justify-content:center">${canEdit() ? `<button class="iconbtn" title="Delete row">${ic('trash', 'sm')}</button>` : ''}</div>
    </div>`).join('')}
    ${canEdit() ? `<div class="r"><div></div><div><input class="cell" placeholder="Key"></div><div class="vcell"><input class="cell" placeholder="Value"></div><div class="dcell"><input class="cell" placeholder="Description"></div><div></div></div>` : ''}
  </div>
  <div class="kfoot" data-testid="fd-footer"><span>${r.form.filter((x) => x.type === 'file' && x.file?.saved).length} of 5 files saved with this request · up to 1 MB each</span></div>`;
}
/** Template version of the form-data File cell (form-data-files-spec.md). Features override it. */
function renderFileCell(r, row, i) {
  if (!row.file) return canEdit() ? `<div class="fileline"><button class="btn sm" data-testid="fd-choose-${i}">Choose file</button><span class="muted desk">or drop it here</span></div>` : '<span class="muted">No file</span>';
  return `<div class="fileline">${ic('file', 'sm')}${fileName(row.file.name)}<span class="size">${fmtSize(row.file.size)}</span></div><div class="st ok">${ic('check', 'sm')} Saved with the request</div>`;
}
function renderBinary(r) {
  if (!r.binary) return `<div class="dropzone" data-testid="binary-drop"><span class="desk">Drop a file here</span>${canEdit() ? '<button class="btn" data-testid="binary-choose">Choose file</button>' : ''}<span style="font-size:12px">Files up to 1 MB are saved with the request. Bigger files are sent, but not saved.</span></div>`;
  return `<div class="card" data-testid="binary-card"><div class="fileline">${ic('file', 'lg')}${fileName(r.binary.name)}<span class="size">${fmtSize(r.binary.size)}</span></div><div class="st ok">${ic('check', 'sm')} Saved with the request</div></div>`;
}

function renderResponse(r) {
  const x = S.resp[r.id];
  if (!x) return `<div class="resp" data-testid="response"><div class="bar"><b>Response</b><span class="hint">Hit Send to get a response · ⌘↵</span></div></div>`;
  return `<div class="resp" data-testid="response"><div class="bar"><b>Response</b><span class="ok">${x.status}</span><span class="hint">${x.time} ms · ${x.size}</span></div><pre data-testid="response-body">${esc(x.body)}</pre></div>`;
}

function renderEnv(id) {
  const e = envById(id);
  return `<div class="envpage" data-testid="env-editor-${id}">
    <div class="envtitle"><h2 dir="auto">${id === 'global' ? '' : esc(e.name)}</h2>
      ${canEdit() ? `<button class="btn" data-act="saveEnv" data-id="${id}" data-testid="env-save" ${S.dirty['env:' + id] ? '' : 'disabled'}>${ic('save')} Save</button><button class="btn" disabled>Persist all</button>` : ''}
      <button class="btn" data-act="exportEnv" data-id="${id}" data-testid="env-export">${ic('down')} Export</button></div>
    <div class="vt" data-testid="var-table"><div class="h"><div></div><div>Variable</div><div style="justify-content:center">Masked</div><div>Initial value</div><div>Current value</div><div></div></div>
      ${e.vars.map((v, i) => renderVarRow(id, v, i)).join('')}
      ${canEdit() ? renderAddVar(id) : ''}
    </div>${renderEnvFooter(id)}</div>`;
}
function renderVarRow(envId, v, i) {
  return `<div class="r" data-testid="var-row-${v.key || i}">
    <div><input type="checkbox" ${v.on ? 'checked' : ''} ${canEdit() ? '' : 'disabled'}></div>
    <div><input class="cell" value="${esc(v.key)}" placeholder="Variable" data-testid="var-key-${i}" data-env="${envId}" data-vid="${v.id}" data-field="key" ${canEdit() ? '' : 'readonly'}></div>
    <div class="plain">${ic('eye', 'sm')} Plain</div>
    <div class="c-init"><input class="cell" value="${esc(v.init)}" placeholder="Value" data-testid="var-init-${i}" data-env="${envId}" data-vid="${v.id}" data-field="init" ${canEdit() ? '' : 'readonly'}></div>
    <div class="c-cur"><input class="cell" value="${esc(v.cur)}" placeholder="(uses initial)" data-env="${envId}" data-vid="${v.id}" data-field="cur"></div>
    <div>${canEdit() ? `<button class="iconbtn" title="Delete variable">${ic('trash', 'sm')}</button>` : ''}</div></div>`;
}
function renderAddVar(id) { return `<button class="add" data-act="addVar" data-id="${id}" data-testid="add-var">${ic('plus', 'sm')} Add variable</button>`; }
function renderEnvFooter() { return ''; }

function renderConsole() { return `<div class="console"><span>›_ Console</span><span>Online</span></div>`; }

/* ============================== layers ============================== */
function closeLayer() { $('#layer').innerHTML = ''; }
function menu(anchor, html, testid = 'menu') {
  const r = anchor.getBoundingClientRect();
  $('#layer').innerHTML = `<div class="menu" data-testid="${testid}" role="menu">${html}</div>`;
  const m = $('#layer .menu');
  const w = m.offsetWidth, h = m.offsetHeight;
  m.style.left = Math.max(8, Math.min(r.left, innerWidth - w - 8)) + 'px';
  m.style.top = (r.bottom + 4 + h > innerHeight ? Math.max(8, r.top - h - 4) : r.bottom + 4) + 'px';
}
function menuAt(x, y, html, testid = 'menu') {
  $('#layer').innerHTML = `<div class="menu" data-testid="${testid}" role="menu">${html}</div>`;
  const m = $('#layer .menu');
  m.style.left = Math.max(8, Math.min(x, innerWidth - m.offsetWidth - 8)) + 'px';
  m.style.top = Math.max(8, Math.min(y, innerHeight - m.offsetHeight - 8)) + 'px';
}
function dialog(title, body, foot, testid = 'dialog') {
  $('#layer').innerHTML = `<div class="overlay" data-act="overlay"><div class="dialog" role="dialog" aria-modal="true" aria-label="${esc(title)}" data-testid="${testid}">
    <div class="dh">${esc(title)}<button class="iconbtn" data-act="close" title="Close" data-testid="dialog-close">${ic('x')}</button></div>
    <div class="db">${body}</div><div class="df">${foot}</div></div></div>`;
  const f = $('#layer .dialog input:not([type=radio]):not([type=checkbox]), #layer .dialog select, #layer .dialog textarea'); if (f) f.focus();
}
function toast(title, text = '', kind = 'info') {
  const el = document.createElement('div');
  el.className = `toast ${kind}`; el.setAttribute('data-testid', 'toast'); el.setAttribute('role', 'status');
  el.innerHTML = `<b>${esc(title)}</b>${text ? `<span>${text}</span>` : ''}`;
  $('#toasts').appendChild(el); setTimeout(() => el.remove(), 6000);
}

/* ============================== actions ============================== */
const A = {
  protoToggle() { $('#proto').classList.toggle('hide'); renderProto(); },
  close: closeLayer,
  overlay(el, ev) { if (ev.target === el) closeLayer(); },
  drawer() { S.drawer = !S.drawer; render(); },
  theme() { document.documentElement.classList.toggle('dark'); },
  sideTab(el) { S.sideTab = el.dataset.id; render(); },
  toggleCol(el) { const c = S.collections.find((x) => x.id === el.dataset.id); c.open = !c.open; render(); },
  openReq(el) { openTab({ kind: 'req', id: el.dataset.id }); },
  openEnv(el) { openTab({ kind: 'env', id: el.dataset.id }); },
  tab(el, ev) { if (ev.target.closest('[data-act=closeTab]')) return; S.active = +el.dataset.i; render(); },
  closeTab(el) { S.tabs.splice(+el.dataset.i, 1); S.active = Math.min(S.active, S.tabs.length - 1); render(); },
  reqTab(el) { S.reqTab = el.dataset.id; render(); },
  showResp(el) { S.showResp = el.dataset.id === '1'; render(); },
  bodyMode(el) { const r = curReq(); r.bodyMode = el.dataset.id; S.dirty[r.id] = true; render(); },
  saveReq() { const r = curReq(); delete S.dirty[r.id]; toast('Saved', esc(r.name), 'ok'); render(); },
  saveEnv(el) { delete S.dirty['env:' + el.dataset.id]; toast('Saved', esc(envById(el.dataset.id).name), 'ok'); render(); },
  exportEnv() { toast('Exported', 'The environment was downloaded as JSON.', 'ok'); },
  addVar(el) { const e = envById(el.dataset.id); e.vars.push({ id: uid(), on: true, key: '', init: '', cur: '' }); S.dirty['env:' + el.dataset.id] = true; render(); },
  envMenu(el) {
    menu(el, `<button data-act="pickEnv" data-id="" data-testid="env-opt-none">No environment</button>${S.envs.map((e) => `<button data-act="pickEnv" data-id="${e.id}" data-testid="env-opt-${e.name}">${S.activeEnv === e.id ? ic('check', 'sm') : '<span style="width:14px"></span>'}${esc(e.name)}</button>`).join('')}`, 'env-menu');
  },
  pickEnv(el) { S.activeEnv = el.dataset.id || null; closeLayer(); render(); },
  send() { const r = curReq(); S.resp[r.id] = { status: '200 OK', time: 143, size: '312 B', body: sendPreview(r) }; if (isPhone()) S.showResp = true; render(); },
  settings() { dialog('Settings', '<div class="muted">Settings: not part of this prototype.</div>', '<button class="btn" data-act="close">Close</button>', 'settings'); },
};
function sendPreview(r) { return JSON.stringify({ method: r.method, url: resolveText(r.url), bodyMode: r.bodyMode }, null, 2); }
/** Resolves {{var}} with the active scopes: environment overrides global (client/src/utils/varScopes.ts). */
function scopeVars() { const m = new Map(); S.globals.vars.filter((v) => v.on && v.key).forEach((v) => m.set(v.key, { v, scope: 'Global' }));
  const e = S.envs.find((x) => x.id === S.activeEnv); if (e) e.vars.filter((v) => v.on && v.key).forEach((v) => m.set(v.key, { v, scope: e.name })); return m; }
function resolveText(s) { const m = scopeVars(); return s.replace(/\{\{([^}]+)\}\}/g, (all, k) => { const x = m.get(k); return x ? (x.v.cur || x.v.init) : all; }); }
function openTab(t) { const i = S.tabs.findIndex((x) => x.kind === t.kind && x.id === t.id); if (i >= 0) S.active = i; else { S.tabs.push(t); S.active = S.tabs.length - 1; } S.drawer = false; S.showResp = false; render(); }

document.addEventListener('click', (ev) => {
  const el = ev.target.closest('[data-act]');
  if (!el) { if (!ev.target.closest('.menu')) { const m = $('#layer .menu'); if (m) closeLayer(); } return; }
  if (el.tagName === 'INPUT' && el.type === 'radio' && !el.checked) return;
  const f = A[el.dataset.act]; if (f) { if ($('#layer .menu') && el.dataset.act !== 'envMenu') closeLayer(); f(el, ev); }
});
document.addEventListener('input', (ev) => {
  const t = ev.target;
  if (t.matches('[data-testid=body-raw]')) { const r = reqById(t.dataset.id); r.raw = t.value; S.dirty[r.id] = true; const g = $('[data-testid=gutter]'); const n = t.value.split('\n').length; if (g && g.children.length !== n) g.innerHTML = Array.from({ length: n }, (_, i) => `<div>${i + 1}</div>`).join(''); }
  if (t.dataset.field && t.dataset.env) { const v = envById(t.dataset.env).vars.find((x) => x.id === t.dataset.vid); v[t.dataset.field] = t.value; S.dirty['env:' + t.dataset.env] = true; const s = $('[data-testid=env-save]'); if (s) s.disabled = false; }
});
document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') closeLayer(); });
addEventListener('resize', () => { const p = isPhone(); if (p !== $('#app').classList.contains('phone')) render(); });

/* ============================== prototype tools + States ============================== */
let STATES = [
  ['Request: raw body', () => { S.tabs = [{ kind: 'req', id: 'r1' }]; S.active = 0; S.reqTab = 'Body'; }],
  ['Request: form-data', () => { openTabQuiet({ kind: 'req', id: 'r2' }); }],
  ['Request: binary, empty', () => { openTabQuiet({ kind: 'req', id: 'r2' }); reqById('r2').bodyMode = 'binary'; }],
  ['Request: after Send', () => { openTabQuiet({ kind: 'req', id: 'r1' }); A.send(); }],
  ['Globals editor', () => { S.sideTab = 'envs'; openTabQuiet({ kind: 'env', id: 'global' }); }],
  ['Environment editor (dev)', () => { S.sideTab = 'envs'; openTabQuiet({ kind: 'env', id: 'e1' }); }],
  ['Dialog', () => dialog('Example dialog', '<p>Body text.</p>', '<button class="btn" data-act="close">Cancel</button><button class="btn pri" data-act="close">OK</button>')],
  ['Toast', () => toast('Saved', 'Example toast.', 'ok')],
];
function openTabQuiet(t) { const i = S.tabs.findIndex((x) => x.kind === t.kind && x.id === t.id); if (i >= 0) S.active = i; else { S.tabs.push(t); S.active = S.tabs.length - 1; } S.reqTab = 'Body'; }
let protoExtra = () => '';
function renderProto() {
  const p = $('#proto'); if (p.classList.contains('hide')) return;
  const phone = document.body.classList.contains('force-phone');
  p.innerHTML = `<h4>Role</h4><div class="seg"><button class="${S.role === 'editor' ? 'on' : ''}" data-act="pRole" data-id="editor" data-testid="proto-role-editor">Editor</button><button class="${S.role === 'viewer' ? 'on' : ''}" data-act="pRole" data-id="viewer" data-testid="proto-role-viewer">Viewer</button></div>
    <h4>Width</h4><div class="seg"><button class="${!phone ? 'on' : ''}" data-act="pPhone" data-id="0" data-testid="proto-width-auto">Window width</button><button class="${phone ? 'on' : ''}" data-act="pPhone" data-id="1" data-testid="proto-width-phone">Phone 390px</button><button data-act="theme">Light / dark</button></div>
    ${VARIANTS.length ? `<h4>Variant</h4><div class="seg">${VARIANTS.map(([k, l]) => `<button class="${V() === k ? 'on' : ''}" data-act="pVariant" data-id="${k}" data-testid="proto-variant-${k}">${esc(k)}: ${esc(l)}</button>`).join('')}</div>` : ''}
    ${protoExtra()}
    <h4>States</h4><div class="states">${STATES.map(([n], i) => `<button data-act="pState" data-i="${i}" data-testid="state-${i}">${esc(n)}</button>`).join('')}</div>
    <h4>Reset</h4><div class="seg"><button data-act="pReset" data-testid="proto-reset">Reset all data</button></div>`;
}
Object.assign(A, {
  pRole(el) { S.role = el.dataset.id; render(); renderProto(); },
  pPhone(el) { document.body.classList.toggle('force-phone', el.dataset.id === '1'); render(); renderProto(); },
  pState(el) { closeLayer(); const role = S.role; S = SEED(); S.role = role; STATES[+el.dataset.i][1](); render(); renderProto(); },
  pReset() { closeLayer(); S = SEED(); render(); renderProto(); },
  pVariant(el) { variant = el.dataset.id; const u = new URL(location.href); u.searchParams.set('v', variant); history.replaceState(null, '', u); closeLayer(); render(); renderProto(); renderVariantBar(); },
});

/* ============================== variants (several options of one design) ============================== */
/** Feature sets VARIANTS = [['A', 'Inline banner'], ['B', 'Toast']] and branches with V() === 'B' only where the
 *  options differ. The bar (right end of the Prototype tools strip) and ?v=B in the URL pick one. */
let VARIANTS = [];
let variant = new URLSearchParams(location.search).get('v');
const V = () => (VARIANTS.some(([k]) => k === variant) ? variant : VARIANTS[0]?.[0]);
function renderVariantBar() {
  let bar = $('#varbar');
  if (!VARIANTS.length) { if (bar) bar.remove(); return; }
  if (!bar) { bar = document.createElement('div'); bar.id = 'varbar'; bar.className = 'varbar'; bar.setAttribute('data-testid', 'variant-bar'); document.body.appendChild(bar); }
  bar.innerHTML = `<span>Option</span>${VARIANTS.map(([k, l]) => `<button class="${V() === k ? 'on' : ''}" data-act="pVariant" data-id="${k}" title="${esc(l)}" data-testid="variant-${k}">${esc(k)}<small>${esc(l)}</small></button>`).join('')}`;
}

/** Call once at the end of the feature script, after SEED / STATES / VARIANTS / overrides. */
function boot() { S = SEED(); render(); renderVariantBar(); }
