const { app, BrowserWindow, ipcMain, shell, dialog, Menu, net } = require('electron');
const { sendRequest: nodeSendRequest, sameHost, certificateLoader } = require('./electron/httpRequest');
const path = require('path');
const { spawn } = require('child_process');
const fs = require('fs');
const { fileURLToPath } = require('url');
const { dbDirCandidates, updatesItself, unreachableQuery, connectionOf, connectionInfo, startFailedQuery } = require('./electron/startScreen');

const updater = require('./electron/updater');

let mainWindow;
// Port of the embedded server: the one it used last time when free, else 3005, 3006, ... (see freePort).
let localPort = 3005;

// ── Single instance (T10.1) ──
// A second copy would start a second server on the same SQLite file. app.exit, not app.quit: quit is
// asynchronous and whenReady below would still run in the losing copy. Hand over to the running one instead.
if (!app.requestSingleInstanceLock()) {
  app.exit(0);
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });
}

// The hosted reqSpace server: with no saved connection its /login page is the first screen. One constant; the env var is a test hook
// (tests/e2e/platform/electron-app.spec.ts points it at the Vite client or at a stub server).
const HOSTED_URL = process.env.REQSPACE_HOSTED_URL || 'https://reqspace.aidigitalservices.org';

// IPC is answered only for the app's own top-level page, never for a sub-frame, another window, or another
// site shown in this window (an identity provider gets the preload bridge too).
const isTrustedPage = (url) => {
  try { return new URL(url).protocol === 'file:' ? fileURLToPath(url) === path.join(__dirname, 'setup.html') : isAppUrl(url); } catch { return false; }
};
const fromAppFrame = (e) => !!mainWindow && e.sender === mainWindow.webContents && e.senderFrame === mainWindow.webContents.mainFrame && isTrustedPage(e.senderFrame.url);
for (const m of ['handle', 'on', 'once']) {
  const orig = ipcMain[m].bind(ipcMain);
  ipcMain[m] = (channel, fn) => orig(channel, (e, ...a) => {
    if (!fromAppFrame(e)) { if (m === 'handle') throw new Error('Blocked: untrusted sender'); return undefined; }
    return fn(e, ...a);
  });
}
const { permissionAllowed, repointQuestion } = require('./electron/guards');
// Permissions are refused unless the app needs them, for every window and session (electron/guards.js).
// A file: page's origin is only "file:///", so the check looks at the page itself.
const isStartScreen = (url) => String(url).startsWith('file:') && isTrustedPage(url);
app.on('web-contents-created', (_e, contents) => {
  contents.session.setPermissionRequestHandler((_wc, permission, done, details) => done(permissionAllowed(permission, isAppUrl(details.requestingUrl), isStartScreen(details.requestingUrl))));
  contents.session.setPermissionCheckHandler((wc, permission, origin) => permissionAllowed(permission, isAppUrl(origin), String(origin).startsWith('file:') && !!wc && isStartScreen(wc.getURL())));
});
let serverProcess;
// Offline mode: the embedded server signs in only requests carrying this (server/src/middleware/auth.ts).
// New on every launch, never written to disk; only the app's own window gets it attached.
const OFFLINE_SECRET = require('crypto').randomBytes(32).toString('hex');
// The embedded server's origin in local mode, else nothing.
const localServerOrigin = () => ((readConfig() || {}).mode === 'local' ? appOrigin() : undefined);
// Offline mode: the system browser would get 403 on the API description, so the docs get their own window,
// with no preload (no desktop bridge) and no way to leave the docs page.
let docsWindow = null;
function openApiDocs() {
  if (docsWindow) return docsWindow.focus();
  const url = `${appOrigin()}/api/docs/`;
  docsWindow = new BrowserWindow({ width: 1100, height: 800, show: !E2E_HIDDEN, title: 'reqSpace API docs', autoHideMenuBar: true, webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true } });
  docsWindow.webContents.setWindowOpenHandler((d) => { openExternally(d.url); return { action: 'deny' }; });
  const stay = (event, to) => { if (to.split('#')[0] !== url) event.preventDefault(); };
  docsWindow.webContents.on('will-navigate', stay);
  docsWindow.webContents.on('will-redirect', stay);
  docsWindow.on('closed', () => { docsWindow = null; });
  docsWindow.loadURL(url);
}
function attachOfflineSecret(session) {
  session.webRequest.onBeforeSendHeaders({ urls: ['<all_urls>'] }, (details, callback) => {
    const wc = mainWindow && mainWindow.webContents;
    // Only the main frame: not a previewed response in a sub-frame, and not a worker (no frame), which runs scripts.
    if (wc && details.webContentsId === wc.id && details.frame === wc.mainFrame && localServerOrigin() && details.url.startsWith(appOrigin() + '/')) {
      details.requestHeaders['X-Reqspace-Offline'] = OFFLINE_SECRET;
    }
    // The API docs window reads the API description and nothing else: "Try it out" there stays refused.
    if (docsWindow && details.webContentsId === docsWindow.webContents.id && details.method === 'GET'
      && new URL(details.url).pathname === '/api/openapi.json' && localServerOrigin()
      && details.url.startsWith(appOrigin() + '/')) {
      details.requestHeaders['X-Reqspace-Offline'] = OFFLINE_SECRET;
    }
    callback({ requestHeaders: details.requestHeaders });
  });
}

// ── External links and navigation lock (T7.1, T5.4) ──────────────────────────
// The renderer shows content from a server that may be remote, so it must not be able to open
// other sites inside the app window. Links to other sites go to the system browser instead.
function openExternally(url) {
  try {
    const { protocol } = new URL(url);
    if (protocol === 'http:' || protocol === 'https:' || protocol === 'mailto:') shell.openExternal(url);
  } catch { /* malformed URL: ignore */ }
}
// Sign-in providers the login page redirects the whole window to (authorization-code flow:
// LoginPage sets window.location to the provider, which redirects back to /auth/*/callback).
// They must stay inside the window or the callback would land in the system browser.
const IDENTITY_PROVIDER_HOSTS = new Set([
  'accounts.google.com',
  'github.com',
  'login.microsoftonline.com', // Microsoft Entra ID
  'login.live.com',
]);
function appOrigin() {
  const cfg = readConfig();
  try {
    if (cfg && cfg.mode === 'remote' && cfg.url) return new URL(cfg.url).origin;
    // No connection saved yet: the window shows the hosted server's login page, which is then the app's own origin
    // (so its sign-in and its "offline" / "self-hosted" blocks get the desktop bridge). Nothing else is trusted.
    if (!cfg || !cfg.mode) return new URL(HOSTED_URL).origin;
  } catch { /* fall through */ }
  return `http://localhost:${localPort}`;
}
// The admin can add a custom OAuth2/OIDC provider whose authorize URL is on any host, so the fixed list
// above cannot cover it. Ask the app's own server which authorize URL is configured (public, no secrets)
// and allow navigating to exactly that endpoint.
let customIdpCache = { at: 0, authorizeUrl: '' };
async function customAuthorizeUrl() {
  if (Date.now() - customIdpCache.at < 30000) return customIdpCache.authorizeUrl;
  let authorizeUrl = '';
  try {
    // net.fetch (not Node's fetch) so a company-internal CA from the OS certificate store is trusted.
    const res = await net.fetch(appOrigin() + '/api/auth/config', { signal: AbortSignal.timeout(3000) });
    const cfg = await res.json();
    if (cfg && cfg.customOAuth && cfg.customOAuth.enabled) authorizeUrl = cfg.customOAuth.authorizeUrl || '';
  } catch { /* server unreachable: treat as not configured */ }
  customIdpCache = { at: Date.now(), authorizeUrl };
  return authorizeUrl;
}
async function isConfiguredCustomIdp(url) {
  try {
    const configured = new URL(await customAuthorizeUrl());
    const u = new URL(url);
    return (u.protocol === 'https:' || u.protocol === 'http:') && u.origin === configured.origin && u.pathname === configured.pathname;
  } catch { return false; }
}
// The app's own origin, or its https upgrade when the configured http address redirects to TLS.
function isAppUrl(url) {
  try { return sameHost(new URL(appOrigin()), new URL(url)); } catch { return false; }
}
function isAllowedNavigation(url) {
  try {
    const u = new URL(url);
    if (isAppUrl(url)) return true;
    return u.protocol === 'https:' && IDENTITY_PROVIDER_HOSTS.has(u.hostname);
  } catch { return false; }
}

// ── Config file (persists user's choice) ─────────────────────────────────────
const configDir = path.join(app.getPath('userData'), 'reqspace');
const configFile = path.join(configDir, 'config.json');

function readConfig() {
  try {
    if (fs.existsSync(configFile)) {
      const cfg = JSON.parse(fs.readFileSync(configFile, 'utf8'));
      // The setup screen of 1.x wrote 'server' for what the rest of this file calls 'remote'.
      if (cfg && cfg.mode === 'server') cfg.mode = 'remote';
      return cfg;
    }
  } catch (e) { /* ignore */ }
  return null;
}

// ── SQLite location ──────────────────────────────────────────────────────────
// Default: the per-user data folder (%APPDATA%\reqSpace\reqspace). The user can pick another
// folder in the setup screen. A database already next to the exe keeps being used, so upgrading
// never hides existing data.
const DB_FILE_NAME = 'reqSpace.sqlite';

// The embedded server needs JWT_SECRET (session cookie) and CERT_ENCRYPTION_KEY (secrets sealed in
// the database). The desktop app creates them once and keeps them next to the database file, so
// they travel with it. Losing this file makes already-sealed secret values unreadable.
const KEYS_FILE_NAME = 'reqSpace.keys.json';

function loadServerKeys(dbDir) {
  const file = path.join(dbDir, KEYS_FILE_NAME);
  try {
    const k = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (k.jwtSecret && /^[0-9a-fA-F]{64}$/.test(k.certKey || '')) return k;
  } catch { /* missing or unreadable: create below */ }
  const crypto = require('crypto');
  const keys = { jwtSecret: crypto.randomBytes(32).toString('hex'), certKey: crypto.randomBytes(32).toString('hex') };
  fs.mkdirSync(dbDir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(keys, null, 2), { mode: 0o600 });
  return keys;
}

function isWritableDir(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.accessSync(dir, fs.constants.W_OK);
    return true;
  } catch { return false; }
}

// A database already sitting next to the exe (the older default) keeps being used.
function exeDir() {
  return process.env.PORTABLE_EXECUTABLE_DIR || path.dirname(app.getPath('exe'));
}

function defaultDbDir() {
  return fs.existsSync(path.join(exeDir(), DB_FILE_NAME)) && isWritableDir(exeDir()) ? exeDir() : configDir;
}

function resolveDbDir(cfg) {
  if (cfg && cfg.dbDir) return cfg.dbDir;
  const found = dbDirCandidates({ configDir, exeDir: exeDir(), downloads: app.getPath('downloads'), desktop: app.getPath('desktop') })
    .find((dir) => fs.existsSync(path.join(dir, DB_FILE_NAME)) && (dir === configDir || isWritableDir(dir)));
  return found || configDir;
}

function writeConfig(cfg) {
  if (!fs.existsSync(configDir)) fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(configFile, JSON.stringify(cfg, null, 2));
}

// ── Start embedded local server (SQLite mode) ─────────────────────────────────
// On Windows a bind only conflicts with the exact same address: 127.0.0.1:3005 binds fine while another app
// holds 0.0.0.0, :: or ::1 on 3005, and "localhost" in the window then reaches that app. So a port is free only
// when 127.0.0.1 binds AND nothing answers on 127.0.0.1 or [::1] (where a 0.0.0.0, :: or ::1 listener answers).
// Never bind 0.0.0.0 or :: here, even briefly: that makes Windows Firewall ask to allow access, which needs admin.
// The port is part of the window's origin, which keys its localStorage (parked requests, cookie jar, active
// environment), so it must not change between launches: the last one used first, then 3005, 3006, ... in order.
// A random port only when all of those are taken. 0 = none found.
async function freePort(candidates) {
  const net_ = require('net');
  const bindOnce = (p, host) => new Promise((resolve) => {
    const srv = net_.createServer();
    srv.once('error', () => resolve(0));
    srv.listen(p, host, () => { const got = srv.address().port; srv.close(() => resolve(got)); });
  });
  // Something accepts a connection there = taken. Refused, no IPv6, or no answer in 500 ms = nobody listening.
  const answers = (p, host) => new Promise((resolve) => {
    const s = net_.connect({ port: p, host });
    const done = (v) => { s.destroy(); resolve(v); };
    s.setTimeout(500, () => done(false));
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
  });
  const isFree = async (p) => (await bindOnce(p, '127.0.0.1')) > 0
    && !(await answers(p, '127.0.0.1')) && !(await answers(p, '::1'));
  for (const p of candidates) if (await isFree(p)) return p;
  for (let i = 0; i < 20; i++) {
    const p = await bindOnce(0, '127.0.0.1');
    if (p > 0 && await isFree(p)) return p;
  }
  return 0;
}

// Set when the server failed before there was a window to say so.
let earlyError = null;
// The start screen says it (setup.html is the one local page that may talk to this process).
function showStartupError(detail) {
  if (!app.isReady() || !mainWindow) { earlyError = detail; return; }
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.loadFile(path.join(__dirname, 'setup.html'), { query: startFailedQuery(detail) }).catch(() => {});
}

async function startLocalServer(onReady) {
  const isDev = !app.isPackaged;

  if (isDev) {
    // In dev mode the server is started externally; just use it.
    // Test hook (tests/e2e/electron-target.ts): --e2e-local-port=N points at a stub on a free port, since the e2e API may hold 3005.
    const testPort = Number((process.argv.find((a) => a.startsWith('--e2e-local-port=')) || '').split('=')[1]);
    if (testPort) localPort = testPort;
    onReady(`http://localhost:${localPort}`);
    return;
  }

  const saved = Number((readConfig() || {}).localPort) || 0;
  const candidates = [...new Set([saved, ...Array.from({ length: 20 }, (_, i) => 3005 + i)].filter((p) => p > 0 && p < 65536))];
  const port = await freePort(candidates);
  if (!port) {
    showStartupError('No free port was found for the local server (tried ' + candidates.join(', ') + ' and 20 random ones).');
    return;
  }
  localPort = port;
  if (port !== saved) writeConfig({ ...(readConfig() || {}), localPort: port });
  const dbDir = resolveDbDir(readConfig());
  const sqliteDbPath = path.join(dbDir, DB_FILE_NAME);
  // A database found outside the data folder is remembered: the next version may run from another folder and not find it.
  if (dbDir !== configDir && !(readConfig() || {}).dbDir) writeConfig({ ...(readConfig() || {}), dbDir });
  const keys = loadServerKeys(dbDir);
  const serverEntry = path.join(process.resourcesPath, 'server', 'dist', 'index.js');

  console.log('Starting local server:', serverEntry, 'port', port);
  console.log('SQLite path:', sqliteDbPath);

  // Offline = single-user, no sign-in, loopback only. It is a command-line flag (not an env var)
  // so no .env on a normal server can ever switch sign-in off.
  const offlineArgs = (readConfig() || {}).offline ? ['--offline'] : [];
  let errTail = '';
  const child = serverProcess = spawn(process.execPath, [serverEntry, ...offlineArgs], {
    windowsHide: true,
    env: {
      ...process.env,
      // Without this, process.execPath launches another Electron app instance
      // instead of running the server script as plain Node.
      ELECTRON_RUN_AS_NODE: '1',
      PORT: String(port),
      // Loopback only: listening on every interface makes Windows ask for a firewall rule (needs admin).
      REQSPACE_LISTEN_HOST: '127.0.0.1',
      NODE_ENV: 'production',
      CLIENT_DIST_PATH: path.join(process.resourcesPath, 'client', 'dist'),
      DB_STORAGE_PATH: sqliteDbPath,
      // Always the SQLite file: a DB_CONNECTION_STRING set on this computer for another program must not redirect it.
      DB_CONNECTION_STRING: '',
      JWT_SECRET: keys.jwtSecret,
      CERT_ENCRYPTION_KEY: keys.certKey,
      REQSPACE_OFFLINE_SECRET: OFFLINE_SECRET,
      // V8 keeps the compiled server code here, so the next starts skip compiling it.
      NODE_COMPILE_CACHE: path.join(app.getPath('userData'), 'server-code-cache'),
    },
  });

  // onReady must fire exactly once — firing it again after the window has
  // already loaded reloads the app out from under the user.
  let done = false;
  const fireReady = () => {
    if (done) return;
    done = true;
    clearInterval(poll);
    clearTimeout(giveUp);
    onReady(`http://localhost:${port}`);
  };
  const fail = (why) => {
    if (done) return;
    done = true;
    clearInterval(poll);
    clearTimeout(giveUp);
    showStartupError(why + (errTail ? '\n\n' + errTail : ''));
  };

  serverProcess.stdout.on('data', (d) => {
    const msg = d.toString();
    console.log('[server]', msg.trim());
  });
  serverProcess.stderr.on('data', (d) => {
    console.error('[server-err]', d.toString().trim());
    errTail = (errTail + d.toString()).slice(-2000);
  });
  serverProcess.on('error', (e) => fail('Could not launch the server: ' + e.message));
  // A retry may already have started the next one by the time this one's exit arrives.
  serverProcess.on('exit', (code) => { if (serverProcess === child) serverProcess = null; fail('The server stopped with code ' + code + '.'); });

  // Not at the server's "running" line: the database is not open yet then, and the page would show "starting" and load twice.
  const poll = setInterval(() => {
    // Ready only when it says so: a 503 while the database starts, or another program's page, is not ready.
    // Node's fetch: this can run before Electron is ready, when net.fetch is not available yet.
    fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1500) })
      .then((res) => (res.ok ? res.json() : null))
      .then((body) => { if (body && body.status === 'ok') fireReady(); })
      .catch(() => {});
  }, 40);
  const giveUp = setTimeout(() => fail('The server did not answer within 60 seconds.'), 60000);
}

// ── Create main window ────────────────────────────────────────────────────────
// Test hook (tests/e2e/electron-target.ts): e2e runs open the window hidden, so it never pops up on the
// developer's screen or takes focus; backgroundThrottling stays off so a hidden window runs at full speed.
const E2E_HIDDEN = process.argv.includes('--e2e-hidden');
if (E2E_HIDDEN && process.platform === 'darwin') app.dock?.hide();

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    show: !E2E_HIDDEN,
    webPreferences: {
      // This window can be pointed at an arbitrary remote server URL, so it
      // must not have Node access: a compromised or hostile server would
      // otherwise get code execution on the user's machine.
      preload: path.join(__dirname, 'preload.js'),
      // Test hook (tests/e2e/electron-target.ts): launching with --e2e-web-transport hides the desktop
      // HTTP bridge so UI specs that mock servers with page.route use the browser transport.
      additionalArguments: process.argv.includes('--e2e-web-transport') ? ['--e2e-web-transport'] : [],
      nodeIntegration: false,
      contextIsolation: true,
      backgroundThrottling: !E2E_HIDDEN,
    },
    autoHideMenuBar: true,
    title: 'reqSpace',
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (localServerOrigin() && url === `${appOrigin()}/api/docs/`) openApiDocs();
    else openExternally(url);
    return { action: 'deny' };
  });
  // True from the moment the app's page goes to an identity provider until the window is back in the app. A provider may
  // pass through any number of its own hosts (login page, MFA, a federated company login), and a step opened in the system
  // browser would end there with "Invalid or expired OAuth state": the state cookie lives in this window.
  let signingIn = false;
  const onAppPage = () => isAppUrl(mainWindow.webContents.mainFrame.url);
  const lockNavigation = (event, url) => {
    if (signingIn && /^https?:/i.test(url)) return;
    if (isAllowedNavigation(url)) { signingIn = !isAppUrl(url); return; }
    // The window only ever shows the app or an allowed identity provider, so moving within the page's own
    // origin (the IdP's login form, MFA step…) must stay here: the OAuth state cookie lives in this window.
    try { if (new URL(mainWindow.webContents.getURL()).origin === new URL(url).origin) return; } catch { /* fall through */ }
    event.preventDefault();
    isConfiguredCustomIdp(url).then((isIdp) => {
      if (isIdp && mainWindow) { signingIn = true; mainWindow.loadURL(url); }
      else openExternally(url);
    });
  };
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (onAppPage()) signingIn = false; // a new navigation from the app is checked from scratch
    lockNavigation(event, url);
  });
  mainWindow.webContents.on('did-navigate', () => { if (onAppPage()) signingIn = false; });
  // A server redirect must not get around the lock. Only redirects that leave the app's page are checked:
  // an identity provider's own chain, and a server behind a sign-in proxy on first load, keep working.
  mainWindow.webContents.on('will-redirect', (event, url, _isInPlace, isMainFrame) => {
    if (isMainFrame && onAppPage()) lockNavigation(event, url);
  });

  const savedConfig = readConfig();

  // A config that only holds the database folder (after "Connect to a server…" / "Work offline…") has no mode yet: ask again.
  if (savedConfig && savedConfig.mode) {
    // Already configured — go straight to the app
    launchApp(savedConfig);
  } else {
    // First run, or a switch from the File menu / the login page: the start screen (see showStartScreen).
    showStartScreen(savedConfig || {});
  }

  // Nothing is saved while the user only looks at the hosted login page. Once they are signed in there (the session cookie
  // exists, whether by email, an identity provider, or an already open session), the hosted connection is the saved one.
  const adoptHosted = () => {
    const cfg = readConfig();
    if (!mainWindow || (cfg && cfg.mode)) return;
    try { if (new URL(mainWindow.webContents.getURL()).origin !== new URL(HOSTED_URL).origin) return; } catch { return; }
    mainWindow.webContents.session.cookies.get({ url: HOSTED_URL, name: 'token' }).then((found) => {
      const now = readConfig();
      if (!found.length || (now && now.mode)) return;
      const { pick: _pick, selfUrl: _selfUrl, ...kept } = now || {};
      writeConfig({ ...kept, mode: 'remote', url: HOSTED_URL });
      buildMenu();
    }).catch(() => {});
  };
  mainWindow.webContents.on('did-navigate', adoptHosted);
  mainWindow.webContents.on('did-navigate-in-page', adoptHosted);

  // A closed window takes its live connections with it (on macOS the app itself stays running).
  mainWindow.on('closed', () => { mainWindow = null; docsWindow?.close(); closeConnections(); });
  // The page's beforeunload guard (a running collection, unsaved edits) shows nothing by itself here: the
  // window would just refuse to close. Ask; preventDefault on this event lets the page unload.
  mainWindow.webContents.on('will-prevent-unload', (event) => {
    const choice = dialog.showMessageBoxSync(mainWindow, {
      type: 'question', title: 'reqSpace', buttons: ['Stay', 'Leave'], defaultId: 0, cancelId: 0,
      message: 'Leave reqSpace?', detail: 'A run is still going, or there are unsaved changes.',
    });
    if (choice === 1) event.preventDefault();
  });
  // A reload / navigation / renderer crash skips React's unmount cleanup, so close the live
  // connections here; a Kafka reader left running would keep pulling data nobody sees.
  const closeConnections = () => { if (connectionsUsed) void conns().closeAll(); };
  mainWindow.webContents.on('did-start-navigation', (_e, _url, isInPlace, isMainFrame) => { if (isMainFrame && !isInPlace) closeConnections(); });
  mainWindow.webContents.on('render-process-gone', closeConnections);
}

// ── Start screen ─────────────────────────────────────────────────────────────
// With no saved connection the first screen is the hosted server's /login (sign in, plus the offline and self-hosted blocks
// the page shows because the desktop bridge is there). When the hosted server cannot be reached the local setup.html
// shows the same layout without the sign-in block. A switch to Offline or Self-hosted (`pick`) skips the hosted page: a
// user who is still signed in there would be sent straight back into the app, so setup.html shows the current connection.
async function showStartScreen(cfg) {
  const { pick, selfUrl } = cfg;
  const local = (hostedDown) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const query = { dir: resolveDbDir(cfg) };
    if (pick) query.pick = pick;
    if (pick === 'self' && selfUrl) query.self = selfUrl;
    if (hostedDown) query.down = '1';
    mainWindow.loadFile(path.join(__dirname, 'setup.html'), { query }).catch(() => {});
  };
  if (pick === 'offline' || pick === 'self') return local(false);
  const up = (await probeReqspace(HOSTED_URL)) === 'ok';
  if (!up) return local(true);
  if (!mainWindow || mainWindow.isDestroyed()) return;
  // -3 = navigation superseded by another one (not a failure).
  mainWindow.loadURL(HOSTED_URL.replace(/\/+$/, '') + '/login').catch((e) => { if (!e || e.errno !== -3) local(true); });
}

// The same answer for "is a reqSpace server there": 'ok', 'down' (no answer) or 'other' (answers, but is not reqSpace).
async function probeReqspace(url) {
  let res;
  try { res = await net.fetch(url + '/api/health', { signal: AbortSignal.timeout(6000) }); } catch { return 'down'; }
  try { if (res.ok && (await res.json()).status === 'ok') return 'ok'; } catch { /* not JSON */ }
  return 'other';
}

// ── Database folder / offline mode (setup screen + File menu) ────────────────
ipcMain.handle('reqspace:pick-db-folder', async () => {
  const res = await dialog.showOpenDialog(mainWindow, {
    title: 'Choose where reqSpace keeps its database',
    defaultPath: resolveDbDir(readConfig()),
    properties: ['openDirectory', 'createDirectory'],
  });
  return res.canceled || !res.filePaths[0] ? null : res.filePaths[0];
});
ipcMain.handle('reqspace:default-db-dir', () => defaultDbDir());

async function changeDbFolder() {
  const cfg = readConfig();
  if (!cfg || cfg.mode !== 'local') {
    dialog.showMessageBox(mainWindow, { type: 'info', message: 'The database folder only applies to Offline.' });
    return;
  }
  const picked = await dialog.showOpenDialog(mainWindow, {
    title: 'Choose where reqSpace keeps its database',
    defaultPath: resolveDbDir(cfg),
    properties: ['openDirectory', 'createDirectory'],
  });
  if (picked.canceled || !picked.filePaths[0]) return;
  const from = path.join(resolveDbDir(cfg), DB_FILE_NAME);
  const to = path.join(picked.filePaths[0], DB_FILE_NAME);
  if (path.resolve(from) === path.resolve(to)) return;
  if (!isWritableDir(picked.filePaths[0])) {
    dialog.showErrorBox('reqSpace', 'That folder is not writable.');
    return;
  }
  // Stop the server so the file is not in use, then bring the data along if the target has none.
  if (serverProcess) { serverProcess.kill(); serverProcess = null; }
  try {
    if (!fs.existsSync(to) && fs.existsSync(from)) fs.copyFileSync(from, to);
    // The keys that seal the secrets in the database move with it.
    const keysFrom = path.join(path.dirname(from), KEYS_FILE_NAME);
    const keysTo = path.join(path.dirname(to), KEYS_FILE_NAME);
    if (!fs.existsSync(keysTo) && fs.existsSync(keysFrom)) fs.copyFileSync(keysFrom, keysTo);
  } catch (e) {
    dialog.showErrorBox('reqSpace', 'Could not copy the database: ' + e.message);
    app.relaunch(); app.exit(0);
    return;
  }
  writeConfig({ ...cfg, dbDir: picked.filePaths[0] });
  app.relaunch();
  app.exit(0);
}

// The three connections of the start screen. The hosted one is the config whose address is HOSTED_URL.
const SWITCH_TO = { hosted: 'reqSpace online', offline: 'offline', self: 'a self-hosted server' };
const currentConnection = (cfg) => connectionOf(cfg, HOSTED_URL);

// Switching does not move any data: each connection has its own. Tell the user before it happens.
function confirmSwitch(to, cfg) {
  const from = currentConnection(cfg);
  let where = '';
  if (from === 'offline') where = 'Your offline work stays in its file on this computer. ';
  else if (from) { try { where = `Your work stays on ${new URL(cfg.url).host}. `; } catch { /* no address */ } }
  const choice = dialog.showMessageBoxSync(mainWindow, {
    type: 'warning',
    title: 'reqSpace',
    buttons: ['Cancel', 'Restart'],
    defaultId: 0,
    cancelId: 0,
    message: `Switch to ${SWITCH_TO[to]}?`,
    detail: `reqSpace restarts and shows the start screen. ${where}Nothing is copied.`,
  });
  return choice === 1;
}

// Back to the start screen with `pick` preselected. Only the connection is forgotten; the database
// folder choice is kept so local data is never orphaned.
function restartAtStartScreen(pick) {
  const cfg = readConfig() || {};
  const { mode: _mode, url: _url, offline: _offline, ...rest } = cfg;
  if (serverProcess) { serverProcess.kill(); serverProcess = null; }
  // The self-hosted address is kept for the start screen to show; it is not a connection any more.
  writeConfig({ ...rest, pick, ...(currentConnection(cfg) === 'self' ? { selfUrl: cfg.url } : {}) });
  app.relaunch();
  app.exit(0);
}
function switchConnection(to) {
  const cfg = readConfig() || {};
  if (cfg.mode && !confirmSwitch(to, cfg)) return;
  restartAtStartScreen(to);
}
// "Try again" on the could-not-start screen.
ipcMain.on('reqspace:retry-start', () => {
  if (serverProcess) { serverProcess.kill(); serverProcess = null; }
  const cfg = readConfig();
  if (cfg && cfg.mode) launchApp(cfg);
});
ipcMain.on('reqspace:change-connection', () => restartAtStartScreen(currentConnection(readConfig()) || 'hosted'));

// Straight to offline (no setup question); the database folder choice is kept.
ipcMain.on('reqspace:work-offline', () => {
  const cfg = readConfig() || {};
  if (currentConnection(cfg) !== 'offline' && !confirmSwitch('offline', cfg)) return;
  if (serverProcess) { serverProcess.kill(); serverProcess = null; }
  const { url: _url, pick: _pick, selfUrl: _selfUrl, ...rest } = cfg;
  writeConfig({ ...rest, mode: 'local', offline: true });
  app.relaunch();
  app.exit(0);
});

// Start screen: validate the address and ask /api/health. Runs here (not in the page) so a company CA from the OS
// store is trusted and no CORS rule applies. Resolves { url } or { error } with the text the page shows.
ipcMain.handle('reqspace:hosted-url', () => HOSTED_URL);
// The start screen's choice (offline + database folder, or a server address), from setup.html or from the login page of the
// hosted / self-hosted server ("Connect", "Disconnect, use reqSpace online"). Only these two shapes are accepted.
ipcMain.on('setup-choice', (e, choice) => {
  const c = choice && typeof choice === 'object' ? choice : {};
  const { pick: _pick, selfUrl: _selfUrl, ...kept } = readConfig() || {};
  let next;
  if (c.mode === 'local') {
    const { url: _url, ...rest } = kept;
    next = { ...rest, mode: 'local' };
    if (c.offline === true) next.offline = true; else delete next.offline;
    if (typeof c.dbDir === 'string' && c.dbDir) next.dbDir = c.dbDir;
  } else if (c.mode === 'remote' && typeof c.url === 'string' && /^https?:\/\/[^/]/i.test(c.url)) {
    const { offline: _offline, ...rest } = kept;
    next = { ...rest, mode: 'remote', url: c.url };
    let question;
    try { question = repointQuestion(e.senderFrame.url, c.url, HOSTED_URL); } catch { return; } // not an address
    if (question && dialog.showMessageBoxSync(mainWindow, { type: 'warning', title: 'reqSpace', buttons: ['Cancel', 'Connect'], defaultId: 0, cancelId: 0, ...question }) !== 1) return;
  } else return;
  if (serverProcess) { serverProcess.kill(); serverProcess = null; }
  writeConfig(next);
  buildMenu();
  launchApp(next);
});
ipcMain.handle('reqspace:check-server', async (_e, kind, address) => {
  const hosted = kind === 'hosted';
  let url = HOSTED_URL;
  if (!hosted) {
    url = String(address || '').trim();
    if (!url) return { error: "Enter your server's address." };
    if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
    try {
      // Any host name is accepted: company servers are often a single label (http://reqspace:3005) or an IP.
      if (!new URL(url).hostname) throw new Error('not a web address');
    } catch { return { error: "That isn't a web address. Enter it like https://reqspace.example.com" }; }
    url = url.replace(/\/+$/, '');
  }
  const down = hosted
    ? "Can't reach reqSpace online. Check your internet connection and try again, or continue offline."
    : `Can't reach ${new URL(url).host}. Check the address, and that the server is running and reachable from this computer.`;
  const found = await probeReqspace(url);
  if (found === 'down') return { error: down };
  if (found !== 'ok') return { error: hosted ? down : "This address answers, but it isn't a reqSpace server. Check the address." };
  return { url };
});

function buildMenu() {
  const cur = currentConnection(readConfig());
  // The current hosted / offline connection cannot be picked again; Self-hosted can (to change the address).
  const choice = (k, label) => ({ label, type: 'radio', checked: cur === k, enabled: cur !== k || k === 'self', click: () => switchConnection(k) });
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {
      label: 'File',
      submenu: [
        { label: 'Connection', enabled: false },
        choice('hosted', 'reqSpace online…'),
        choice('offline', 'Offline…'),
        choice('self', 'Self-hosted server…'),
        { type: 'separator' },
        { label: 'Database location…', enabled: cur === 'offline', click: changeDbFolder },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
    { role: 'help', submenu: [{ label: 'Check for updates…', click: updater.checkNow }] },
  ]));
}

// ── Launch the app based on config ───────────────────────────────────────────
function launchApp(config) {
  if (config.mode === 'local') {
    const start = earlyStart || ((onReady) => startLocalServer(onReady));
    earlyStart = null;
    if (earlyError) { const detail = earlyError; earlyError = null; showStartupError(detail); return; }
    // Show loading screen while server starts
    mainWindow.loadFile(path.join(__dirname, 'loading.html')).catch(() => {});
    start((url) => {
      if (mainWindow) mainWindow.loadURL(url);
    });
  } else {
    // Test hook (tests/e2e/electron-target.ts): UI specs open their own page, so the window starts blank. Loading the
    // app here raced the spec's first navigation and sometimes hung it for 30 s, and cost a full app load per test.
    if (process.argv.includes('--e2e-no-autoload')) { mainWindow.loadURL('about:blank'); return; }
    // Remote server. One that does not answer leaves an empty window, so say so and offer a way out.
    mainWindow.loadURL(config.url).catch((e) => {
      // -3 = navigation superseded by another one (not a failure).
      if ((e && e.errno === -3) || !mainWindow || mainWindow.isDestroyed()) return;
      const query = unreachableQuery(config.url, HOSTED_URL, resolveDbDir(config));
      mainWindow.loadFile(path.join(__dirname, 'setup.html'), { query }).catch(() => {});
    });
  }
}

// ── App lifecycle ─────────────────────────────────────────────────────────────
// Desktop transport: requests run in Node so they get client certificates,
// proxy, verifySsl and no CORS restrictions. Aborts arrive by request id.
const inflightRequests = new Map();
// Same cap as MAX_RESPONSE_BYTES in client/src/transport/browser.ts. Bigger bodies stay here (paused) until the user saves or discards them.
const MAX_RESPONSE_BYTES = 200 * 1024 * 1024;
const oversizedBodies = new Map();
let nextOversized = 0;
// Client certificates (mTLS) are kept by the server; this process reads them itself, so the page never holds a key.
const loadCertificates = certificateLoader(async () => {
  const headers = { 'Sec-Reqspace-Desktop': '1' };
  if (localServerOrigin()) headers['X-Reqspace-Offline'] = OFFLINE_SECRET;
  const res = await mainWindow.webContents.session.fetch(`${appOrigin()}/api/auth/certificates/material`, { credentials: 'include', headers });
  if (!res.ok) throw new Error(`certificates: ${res.status}`);
  return res.json();
});
async function withClientCertificates(payload) {
  const origin = appOrigin();
  if (!origin) return payload;
  const token = await mainWindow.webContents.session.cookies.get({ url: origin, name: 'token' });
  // Never taken from the page: it could name any key and file it likes.
  return { ...payload, clientCertificates: await loadCertificates(`${origin} ${token[0] ? token[0].value : ''}`) };
}
// Settings > About and What's new: the desktop app's own version, and whether it shows a remote server's client.
ipcMain.handle('reqspace:desktop-info', () => {
  const cfg = readConfig() || {};
  return { version: app.getVersion(), remote: cfg.mode === 'remote', ...connectionInfo(cfg, HOSTED_URL, resolveDbDir(cfg)) };
});
ipcMain.on('reqspace:certificates-changed', () => loadCertificates.forget());
// 'System proxy': ask the operating system (through Chromium) which proxy this URL uses, e.g. "PROXY host:8080; DIRECT".
async function withSystemProxy(payload) {
  const lp = payload.localProxy;
  if (!lp || !lp.system) return payload;
  const { localProxy, ...rest } = payload;
  try {
    const rule = (await mainWindow.webContents.session.resolveProxy(payload.url)).split(';').map((s) => s.trim()).find(Boolean) || 'DIRECT';
    const m = /^(PROXY|HTTP|HTTPS)\s+(\S+)$/i.exec(rule);
    if (m) return { ...rest, localProxy: { ...lp, system: undefined, url: `${/^HTTPS$/i.test(m[1]) ? 'https' : 'http'}://${m[2]}` } };
  } catch { /* no usable system proxy: send directly */ }
  return rest;
}
ipcMain.handle('reqspace:send-request', async (_e, payload, requestId) => {
  const controller = new AbortController();
  if (requestId) inflightRequests.set(requestId, controller);
  try {
    const out = await nodeSendRequest(await withSystemProxy(await withClientCertificates(payload)), { signal: controller.signal, maxBytes: MAX_RESPONSE_BYTES, blockedOrigin: localServerOrigin() });
    if (out.oversized) {
      const id = `big-${Date.now()}-${nextOversized++}`;
      oversizedBodies.set(id, out.oversized);
      out.oversized = { id, sizeKnown: out.oversized.sizeKnown };
    }
    return out;
  } catch (err) {
    return { error: err && err.message ? err.message : String(err), canceled: !!(err && err.canceled) };
  } finally {
    if (requestId) inflightRequests.delete(requestId);
  }
});
ipcMain.handle('reqspace:oversized-save', async (_e, id, suggestedName) => {
  const o = oversizedBodies.get(id);
  if (!o) return { ok: false, error: 'The response is no longer available.' };
  const picked = await dialog.showSaveDialog(mainWindow, { defaultPath: String(suggestedName || 'response') });
  if (picked.canceled || !picked.filePath) return { ok: false, canceled: true };
  try {
    const fs = require('fs');
    const { once } = require('events');
    const { pipeline } = require('stream/promises');
    const out = fs.createWriteStream(picked.filePath);
    for (const c of o.chunks) if (!out.write(c)) await once(out, 'drain');
    o.chunks.length = 0;
    await pipeline(o.res, out);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  } finally {
    oversizedBodies.delete(id);
  }
});
ipcMain.on('reqspace:oversized-discard', (_e, id) => {
  const o = oversizedBodies.get(id);
  if (o) { o.res.destroy(); oversizedBodies.delete(id); }
});
ipcMain.on('reqspace:abort-request', (_e, requestId) => {
  const c = inflightRequests.get(requestId);
  if (c) c.abort();
});

// Live connections (Kafka, authenticated WebSocket) live in the main process; see electron/connections.js.
// Loaded on first use: it brings the Kafka client, which a start does not need.
let connectionsUsed = false;
const conns = () => { connectionsUsed = true; return require('./electron/connections'); };
const wrap = (fn) => async (_e, ...args) => {
  try { return { ok: true, data: await fn(...args) }; } catch (err) { return { ok: false, error: err && err.message ? err.message : String(err) }; }
};
ipcMain.handle('reqspace:conn-open', async (e, id, kind, cfg) =>
  wrap(() => conns().open(id, kind, cfg, (cid, ev) => { if (!e.sender.isDestroyed()) e.sender.send('reqspace:conn-event', cid, ev); }))(e));
ipcMain.handle('reqspace:conn-close', wrap((id) => conns().close(id)));
ipcMain.handle('reqspace:conn-send', wrap((id, payload) => conns().send(id, payload)));
ipcMain.handle('reqspace:conn-commit', wrap((id, m) => conns().commit(id, m)));
ipcMain.handle('reqspace:kafka-list', wrap((cfg) => conns().kafkaList(cfg)));

// Offline: the server is the slowest part of a start, so it starts now, while Electron itself is still getting ready.
// launchApp picks it up; "Try again" and a change of connection start a new one.
let earlyStart = null;
if (app.isPackaged && app.hasSingleInstanceLock() && (readConfig() || {}).mode === 'local') {
  const ready = new Promise((resolve) => { void startLocalServer(resolve); });
  earlyStart = (onReady) => { void ready.then(onReady); };
}

app.whenReady().then(() => {
  attachOfflineSecret(require('electron').session.defaultSession);
  buildMenu(); createWindow();
  updater.init(() => mainWindow, updatesItself(process.platform, app.getPath('exe'), fs.existsSync));
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (!mainWindow) createWindow();
});

app.on('will-quit', () => {
  if (connectionsUsed) void conns().closeAll(); // live readers (Kafka) end with the app
  if (serverProcess) {
    serverProcess.kill();
    serverProcess = null;
  }
});
