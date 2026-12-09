const DEFAULT_ALLOWLIST = [
  'http://localhost:5173',
  'http://localhost:3005',
  'http://127.0.0.1:5173',
  'http://127.0.0.1:3005',
];

async function getList() {
  const { originAllowlist } = await chrome.storage.local.get({ originAllowlist: DEFAULT_ALLOWLIST });
  return originAllowlist;
}

async function init() {
  const originAllowlist = await getList();

  // Request counter is session-scoped so it resets on browser restart
  const { reqCount = 0 } = await chrome.storage.session.get({ reqCount: 0 }).catch(() => ({ reqCount: 0 }));

  document.getElementById('originsTitle').textContent = `Allowed sites (${originAllowlist.length})`;
  document.getElementById('reqCount').textContent = reqCount;

  const originsEl = document.getElementById('allowedOrigins');
  originsEl.replaceChildren();
  if (originAllowlist.length === 0) {
    originsEl.innerHTML = '<span style="font-size:11px;color:#64748b;">No sites allowed yet</span>';
  }
  originAllowlist.forEach((origin) => {
    const pill = document.createElement('div');
    pill.className = 'origin-pill';
    const label = document.createElement('span');
    label.textContent = origin;
    label.title = origin;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = '×';
    remove.setAttribute('aria-label', `Remove ${origin}`);
    remove.addEventListener('click', async () => {
      await chrome.storage.local.set({ originAllowlist: (await getList()).filter((o) => o !== origin) });
      init();
checkPage();
    });
    pill.append(label, remove);
    originsEl.appendChild(pill);
  });
}

document.getElementById('originForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = document.getElementById('originInput');
  const errEl = document.getElementById('originError');
  const parsed = parseOrigin(input.value);
  input.setAttribute('aria-invalid', parsed.error ? 'true' : 'false');
  if (parsed.error) {
    errEl.textContent = parsed.error;
    input.focus();
    return;
  }
  const origin = parsed.origin;
  errEl.textContent = '';
  const list = await getList();
  if (!list.includes(origin)) await chrome.storage.local.set({ originAllowlist: [...list, origin] });
  input.value = '';
  init();
checkPage();
});

// ── Status of the current tab ─────────────────────────────────────────────────
async function pageStatus() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const origin = new URL(tab.url).origin;
    if (/^https?:/.test(origin) && !(await getList()).includes(origin)) {
      // No content script runs on origins outside the allowlist, so the tab cannot answer.
      return { ok: false, text: `✗ ${origin} is not allowed. Press Add to allow this site.`, origin };
    }
    const page = await chrome.tabs.sendMessage(tab.id, { type: 'PAGE_STATUS' });
    if (page?.reqspace) {
      return page.allowed
        ? { ok: true, text: '✓ Active on this reqSpace page' }
        : { ok: false, text: `✗ reqSpace page found, but ${page.origin} is not allowed. Add it above.` };
    }
  } catch (e) { /* no content script in this tab (browser page, or opened before the extension was loaded) */ }
  return { ok: false, text: '✗ No reqSpace page in this tab. If it is reqSpace, refresh the page.' };
}

async function checkPage() {
  const status = await pageStatus();
  const state = status.ok ? 'active' : 'inactive';
  document.getElementById('statusDot').className = `status-dot ${state}`;
  const label = document.getElementById('statusLabel');
  label.className = `status-label ${state}`;
  label.textContent = status.ok ? 'Active' : 'Not connected';
  document.getElementById('statusSub').textContent = status.ok ? 'Connected to this reqSpace page'
    : status.origin ? `${status.origin} is not allowed. Press Add below.`
    : (await getList()).length === 0 ? 'No sites are allowed yet. Open your reqSpace tab, then press Add.'
    : status.text.replace(/^✗ /, '');
  return status;
}

document.getElementById('testBtn').addEventListener('click', async () => {
  const resultEl = document.getElementById('testResult');
  const status = await checkPage();
  resultEl.style.color = status.ok ? '#22c55e' : '#f59e0b';
  resultEl.textContent = status.text;
});

// ── Options button ────────────────────────────────────────────────────────────
document.getElementById('optionsBtn').addEventListener('click', () => {
  chrome.runtime.openOptionsPage();
});

init();
checkPage().then((s) => { if (s.origin) { const i = document.getElementById('originInput'); i.value = s.origin; i.focus(); } });
