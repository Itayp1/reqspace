const DEFAULT_ALLOWLIST = ['http://localhost:5173', 'http://localhost:3005', 'http://127.0.0.1:5173', 'http://127.0.0.1:3005'];

async function load() {
  const result = await chrome.storage.local.get({ originAllowlist: DEFAULT_ALLOWLIST });
  const list = document.getElementById('list');
  list.innerHTML = '';
  if (result.originAllowlist.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'empty';
    empty.textContent = 'No sites allowed yet';
    list.appendChild(empty);
  }
  result.originAllowlist.forEach(origin => {
    const li = document.createElement('li');
    const label = document.createElement('span');
    label.textContent = origin;
    li.appendChild(label);
    const btn = document.createElement('button');
    btn.textContent = 'Remove';
    btn.setAttribute('aria-label', `Remove ${origin}`);
    btn.onclick = () => removeOrigin(origin);
    li.appendChild(btn);
    list.appendChild(li);
  });
}

async function addOrigin() {
  const input = document.getElementById('newOrigin');
  const error = document.getElementById('error');
  const setError = (msg) => { if (error) error.textContent = msg; input.setAttribute('aria-invalid', msg ? 'true' : 'false'); };
  const parsed = parseOrigin(input.value);
  if (parsed.error) { setError(parsed.error); input.focus(); return; }
  const origin = parsed.origin;
  setError('');

  const result = await chrome.storage.local.get({ originAllowlist: DEFAULT_ALLOWLIST });
  if (!result.originAllowlist.includes(origin)) {
    const newList = [...result.originAllowlist, origin];
    await chrome.storage.local.set({ originAllowlist: newList });
  }
  input.value = '';
  load();
}

async function removeOrigin(origin) {
  const result = await chrome.storage.local.get({ originAllowlist: DEFAULT_ALLOWLIST });
  const newList = result.originAllowlist.filter(o => o !== origin);
  await chrome.storage.local.set({ originAllowlist: newList });
  load();
}

document.getElementById('addBtn').addEventListener('click', addOrigin);
document.addEventListener('DOMContentLoaded', load);
