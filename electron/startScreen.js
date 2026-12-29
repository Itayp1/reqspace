// What the start screen (setup.html) is told. No Electron imports, so it is unit-tested under plain Node.
const path = require('path');
const host = (url) => { try { return new URL(url).host; } catch { return ''; } };

/** A saved server that did not load: the page names it and offers to try again. */
function unreachableQuery(url, hostedUrl, dir) {
  const query = { dir, down: '1', url, host: host(url) };
  if (query.host !== host(hostedUrl)) query.other = '1'; // a self-hosted server: reqSpace online is another way out
  return query;
}

/** Which of the three connections a saved config is; undefined when nothing was chosen yet. */
function connectionOf(cfg, hostedUrl) {
  if (!cfg || !cfg.mode) return undefined;
  if (cfg.mode === 'local') return 'offline';
  try { return new URL(cfg.url).origin === new URL(hostedUrl).origin ? 'hosted' : 'self'; } catch { return 'self'; }
}

/** Settings > About: the connection, and the server's host or the database folder. */
function connectionInfo(cfg, hostedUrl, dbDir) {
  // Nothing saved yet = the window shows reqSpace online's sign-in page.
  const connection = connectionOf(cfg, hostedUrl) || 'hosted';
  return { connection, where: connection === 'offline' ? dbDir : host((cfg && cfg.url) || hostedUrl) };
}

/** The local server did not start: the plain cause the page shows first, and the raw text for Details and Copy. */
const startFailedQuery = (detail) => ({ fail: /^No free port/.test(detail) ? 'port' : 'stopped', raw: String(detail) });

/**
 * Where to look for an existing database when the config names no folder, in order. The older portable exe kept it beside
 * itself; a zip copy runs from its own folder, so also look around it and where such an exe usually sat.
 */
const dbDirCandidates = ({ configDir, exeDir, downloads, desktop }) => [...new Set([configDir, exeDir, path.dirname(exeDir), downloads, desktop].filter(Boolean))];

/**
 * Only an installed Windows copy can update itself: the update IS the installer, so an unzipped copy would get a second,
 * installed one beside it. The installer leaves its uninstaller next to the exe. macOS refuses to update an unsigned app.
 */
const updatesItself = (platform, exe, exists) => platform === 'win32' && exists(path.join(path.dirname(exe), `Uninstall ${path.basename(exe)}`));

module.exports = { dbDirCandidates, updatesItself, unreachableQuery, connectionOf, connectionInfo, startFailedQuery };
