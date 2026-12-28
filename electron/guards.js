// What the desktop window's page is not allowed to do on its own (security plan L10). Pure, so it is unit-tested.

// The only web permissions the app uses: copy, and paste from the variable field's menu. Camera, microphone,
// location, notifications and the rest are refused.
const ALLOWED_PERMISSIONS = new Set(['clipboard-read', 'clipboard-sanitized-write']);
// Our own start screen (a file, not the app's origin) may copy, and nothing else.
const permissionAllowed = (permission, fromApp, fromStartScreen = false) =>
  (fromApp && ALLOWED_PERMISSIONS.has(permission)) || (fromStartScreen && permission === 'clipboard-sanitized-write');

const isLoopback = (host) => host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || /^127(\.\d+){3}$/.test(host);

/**
 * The native question to ask before the app is pointed at `to`, or null when there is nothing to ask. `from` is the page
 * that asks: a web page may not move the app to another server unnoticed (the hosted one is the built-in default);
 * the start screen on disk is our own, and asks only about unencrypted addresses.
 */
function repointQuestion(from, to, hosted) {
  const target = new URL(to);
  const asker = new URL(from);
  const moved = asker.protocol !== 'file:' && target.origin !== asker.origin && target.origin !== new URL(hosted).origin;
  const plain = target.protocol === 'http:' && !isLoopback(target.hostname);
  if (!moved && !plain) return null;
  return {
    message: `Connect reqSpace to ${target.host}?`,
    detail: (plain ? 'This address is not encrypted (http://): passwords, tokens and everything else you send to it can be read or changed on the way.\n\n' : '')
      + 'Connect only to a server you trust.',
  };
}

module.exports = { permissionAllowed, repointQuestion };
