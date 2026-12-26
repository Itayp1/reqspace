// What the start screen (setup.html) is told. No Electron imports, so it is unit-tested under plain Node.
const host = (url) => { try { return new URL(url).host; } catch { return ''; } };

/** A saved server that did not load: the page names it and offers to try again. */
function unreachableQuery(url, hostedUrl, dir) {
  const query = { dir, down: '1', url, host: host(url) };
  if (query.host !== host(hostedUrl)) query.other = '1'; // a self-hosted server: reqSpace online is another way out
  return query;
}

module.exports = { unreachableQuery };
