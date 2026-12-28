// Update flow like VS Code / Postman: tell the user a new version exists and let them choose.
// Found -> "Download" / "Later"; downloaded -> "Restart now" / "Later" (installs on quit).
// A copy that cannot update itself (unzipped, macOS: see updatesItself) offers the download page instead.
// Native dialogs, not a card in the page: the page may come from another, older server. Design: docs/plans/desktop-update-prototype.html
const { app, dialog, shell } = require('electron');

const RELEASES_URL = 'https://github.com/Itayp1/reqspace/releases/latest';
const CHECK_EVERY_MS = 4 * 60 * 60 * 1000;

let autoUpdater;
let getWindow = () => null;
let installs = false; // this copy can install the update itself
let manual = false; // the current check came from the menu: report "no update" and errors too
let state = 'idle'; // idle | asking | downloading | ready
let readyVersion = '';
const dismissed = new Set(); // versions the user said "Later" to (until the app restarts)

const ask = (opts) => {
  const o = { type: 'info', title: 'reqSpace', noLink: true, ...opts };
  const win = getWindow();
  return win ? dialog.showMessageBox(win, o) : dialog.showMessageBox(o);
};
const progress = (value) => { const win = getWindow(); if (win) win.setProgressBar(value); };

function init(windowGetter, canInstall) {
  getWindow = windowGetter;
  if (!app.isPackaged) return;
  installs = canInstall;
  setTimeout(start, 10 * 1000); // let the window load first
}

function start() {
  if (autoUpdater) return;
  autoUpdater = require('electron-updater').autoUpdater;
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = true;

  autoUpdater.on('update-available', async (info) => {
    const wasManual = manual;
    manual = false;
    if (state !== 'idle' || (!wasManual && dismissed.has(info.version))) return;
    state = 'asking';
    const { response } = await ask({
      message: `reqSpace ${info.version} is available`,
      detail: `You have ${app.getVersion()}. ` + (installs
        ? 'You can keep working while it downloads.'
        : 'Download the new version and open it in place of this one. Your data stays where it is.'),
      buttons: [installs ? 'Download' : 'Open download page', 'Later'],
      defaultId: 0, cancelId: 1,
    });
    state = 'idle';
    if (response !== 0) { dismissed.add(info.version); return; }
    if (!installs) { shell.openExternal(RELEASES_URL); return; }
    state = 'downloading';
    progress(2); // over 1 = indeterminate, until the first progress event
    autoUpdater.downloadUpdate().catch((err) => {
      state = 'idle';
      progress(-1);
      showError('Could not download the update', err);
    });
  });

  autoUpdater.on('download-progress', (p) => progress(Math.min(p.percent / 100, 1)));

  autoUpdater.on('update-downloaded', (info) => {
    state = 'ready';
    readyVersion = info.version;
    progress(-1);
    askRestart();
  });

  autoUpdater.on('update-not-available', () => {
    if (!manual) return;
    manual = false;
    ask({ message: 'You have the latest version', detail: `reqSpace ${app.getVersion()}`, buttons: ['OK'] });
  });

  // A failed download is reported where it is started; a failed background check (offline, say) is not worth a message.
  autoUpdater.on('error', (err) => {
    if (manual) showError('Could not check for updates', err);
    manual = false;
  });

  const check = () => { if (state === 'idle') autoUpdater.checkForUpdates().catch(() => {}); };
  check();
  setInterval(check, CHECK_EVERY_MS);
}

async function askRestart() {
  const { response } = await ask({
    message: `reqSpace ${readyVersion} is ready to install`,
    detail: 'Restart now to update, or it will be installed when you quit reqSpace.',
    buttons: ['Restart now', 'Later'],
    defaultId: 0, cancelId: 1,
  });
  if (response === 0) restart();
}

// The installer ends a running reqSpace by force, so the window closes first: its "Leave reqSpace?" question
// (unsaved changes, a run still going) must be able to stop the update.
function restart() {
  const install = () => autoUpdater.quitAndInstall();
  const win = getWindow();
  if (!win) { install(); return; }
  win.once('closed', install);
  // Added after main.js's own listener, so its answer is known here: not prevented = the user stays.
  const stays = (event) => { if (!event.defaultPrevented) win.removeListener('closed', install); };
  win.webContents.once('will-prevent-unload', stays);
  win.close();
}

function showError(message, err) {
  ask({ type: 'error', message, detail: err && err.message ? err.message : String(err), buttons: ['OK'] });
}

// Help -> Check for updates…
function checkNow() {
  if (!app.isPackaged) {
    ask({ message: 'Updates are only available in the installed app.', detail: `reqSpace ${app.getVersion()}`, buttons: ['OK'] });
  } else if (state === 'ready') {
    askRestart();
  } else if (state === 'downloading') {
    ask({ message: 'An update is already downloading.', detail: 'reqSpace tells you when it is ready to install.', buttons: ['OK'] });
  } else if (state === 'idle') {
    manual = true;
    start();
    autoUpdater.checkForUpdates().catch(() => {}); // failures arrive on the 'error' event
  }
}

module.exports = { init, checkNow };
