const DEFAULT_ALLOWLIST = ['http://localhost:5173', 'http://localhost:3005', 'http://127.0.0.1:5173', 'http://127.0.0.1:3005'];
// True only when both are plain x.y.z versions and `a` is higher (same rule as the app's update banner).
function isNewerVersion(a, b) {
  const parse = (v) => (/^\d+(\.\d+)*$/.test(v) ? v.split('.').map(Number) : null);
  const pa = parse(a), pb = parse(b);
  if (!pa || !pb) return false;
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d > 0;
  }
  return false;
}
const $ = (id) => document.getElementById(id);
let tab = null, tabOrigin = null;

async function getList() {
  const { originAllowlist } = await chrome.storage.local.get({ originAllowlist: DEFAULT_ALLOWLIST });
  return originAllowlist;
}
async function addOrigin(origin) {
  const list = await getList();
  if (!list.includes(origin)) await chrome.storage.local.set({ originAllowlist: [...list, origin] });
  render();
}

function button(label, cls, onClick) {
  const b = document.createElement('button');
  b.type = 'button'; b.className = `btn btn-sm ${cls}`; b.textContent = label; b.addEventListener('click', onClick);
  return b;
}

// The tab behind the popup; asked again on every check so a re-check sees the tab the user is on now.
async function queryTab() {
  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  try { tabOrigin = new URL(tab.url).origin; } catch (e) { tabOrigin = null; }
}

async function renderList() {
  const list = await getList();
  $('originsCount').textContent = String(list.length);
  const ul = $('allowedOrigins');
  ul.replaceChildren();
  if (!list.length) { const li = document.createElement('li'); li.className = 'empty'; li.textContent = 'No sites allowed yet.'; ul.append(li); }
  for (const origin of list) {
    const li = document.createElement('li');
    const label = document.createElement('span'); label.className = 'origin'; label.textContent = origin; label.title = origin;
    li.append(label);
    if (origin === tabOrigin) { const b = document.createElement('span'); b.className = 'badge'; b.dataset.tone = 'success'; b.textContent = 'This tab'; li.append(b); }
    const rm = document.createElement('button');
    rm.type = 'button'; rm.className = 'btn btn-ghost btn-icon btn-sm btn-remove'; rm.setAttribute('aria-label', `Remove ${origin}`); rm.title = 'Remove';
    rm.innerHTML = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>';
    rm.addEventListener('click', async () => { await chrome.storage.local.set({ originAllowlist: (await getList()).filter((o) => o !== origin) }); render(); });
    li.append(rm);
    ul.append(li);
  }
}

// One status, one tone, at most one action: what the user should do next.
async function renderStatus() {
  await queryTab();
  const list = await getList();
  let page = null;
  try { page = await chrome.tabs.sendMessage(tab.id, { type: 'PAGE_STATUS' }); } catch (e) { /* no content script here */ }
  const web = /^https?:/.test(tabOrigin || '');
  let tone = '', title, text, actions = [];
  if (page?.reqspace && page.allowed) {
    tone = 'success'; title = 'Connected'; text = 'Requests from this reqSpace tab go through the extension.';
  } else if (web && !list.includes(tabOrigin)) {
    tone = 'warning'; title = 'This site is not allowed'; text = `Allow ${tabOrigin} to send requests from it.`;
    actions = [button('Allow this site', 'btn-primary', () => addOrigin(tabOrigin))];
  } else if (web) {
    title = 'Allowed, not connected yet'; text = 'Reload the reqSpace tab to connect it.';
    actions = [button('Reload tab', 'btn-secondary', () => { chrome.tabs.reload(tab.id); window.close(); })];
  } else {
    title = 'No reqSpace page in this tab'; text = list.length ? 'Open reqSpace in a tab, then open this popup there.' : 'No sites are allowed yet. Open your reqSpace tab, then click the extension icon there.';
  }
  const box = $('status');
  if (tone) box.dataset.tone = tone; else delete box.dataset.tone;
  $('statusLabel').textContent = title; $('testResult').textContent = text; $('statusActions').replaceChildren(...actions);
  $('statusActions').hidden = !actions.length;
  $('testBtn').hidden = tone === 'success';

  // Update: the reqSpace page reports the version its server ships (content.js reads /extension/version.json).
  const installed = chrome.runtime.getManifest().version;
  const latest = page?.latestExtension;
  $('update').hidden = !(latest && isNewerVersion(latest, installed));
  if (latest && isNewerVersion(latest, installed)) { $('updateText').textContent = `Version ${latest} is available (installed ${installed}).`; $('updateLink').href = 'https://chromewebstore.google.com/detail/reqspace-transport/lbhpofcchokchlobkkelghoehgdpcmhh'; }
}

async function render() {
  await queryTab();
  await renderList();
  await renderStatus();
  const { reqCount = 0 } = await chrome.storage.session.get({ reqCount: 0 }).catch(() => ({ reqCount: 0 }));
  $('reqCount').textContent = `${reqCount} ${reqCount === 1 ? 'request' : 'requests'} sent this session`;
}

$('originForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = $('originInput');
  const parsed = parseOrigin(input.value);
  input.setAttribute('aria-invalid', parsed.error ? 'true' : 'false');
  $('originError').textContent = parsed.error || '';
  if (parsed.error) { input.focus(); return; }
  input.value = '';
  addOrigin(parsed.origin);
});
$('testBtn').addEventListener('click', renderStatus);
$('optionsBtn').addEventListener('click', () => chrome.runtime.openOptionsPage());

(async () => {
  $('version').textContent = `v${chrome.runtime.getManifest().version}`;
  await render();
  // Keyboard: land on the one action when there is one.
  $('statusActions').querySelector('button')?.focus();
})();
