const DEFAULT_ALLOWLIST = ['http://localhost:5173', 'http://localhost:3005', 'http://127.0.0.1:5173', 'http://127.0.0.1:3005'];
const getList = async () => (await chrome.storage.local.get({ originAllowlist: DEFAULT_ALLOWLIST })).originAllowlist;

async function load() {
  const list = await getList();
  const ul = document.getElementById('list');
  ul.replaceChildren();
  if (!list.length) { const li = document.createElement('li'); li.className = 'empty'; li.textContent = 'No sites allowed yet.'; ul.append(li); }
  for (const origin of list) {
    const li = document.createElement('li');
    const label = document.createElement('span'); label.className = 'origin'; label.textContent = origin; label.title = origin;
    const rm = document.createElement('button');
    rm.type = 'button'; rm.className = 'btn btn-ghost btn-sm btn-remove'; rm.textContent = 'Remove';
    rm.setAttribute('aria-label', `Remove ${origin}`);
    rm.addEventListener('click', async () => { await chrome.storage.local.set({ originAllowlist: (await getList()).filter((o) => o !== origin) }); load(); });
    li.append(label, rm);
    ul.append(li);
  }
}

document.getElementById('addForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = document.getElementById('newOrigin');
  const parsed = parseOrigin(input.value);
  input.setAttribute('aria-invalid', parsed.error ? 'true' : 'false');
  document.getElementById('error').textContent = parsed.error || '';
  if (parsed.error) { input.focus(); return; }
  const origin = parsed.origin;
  const list = await getList();
  if (!list.includes(origin)) await chrome.storage.local.set({ originAllowlist: [...list, origin] });
  input.value = '';
  load();
});

document.getElementById('version').textContent = chrome.runtime.getManifest().version;
load();
