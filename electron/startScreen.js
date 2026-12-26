// What the start screen (setup.html) is told. No Electron imports, so it is unit-tested under plain Node.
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

module.exports = { unreachableQuery, connectionOf, connectionInfo, startFailedQuery };
