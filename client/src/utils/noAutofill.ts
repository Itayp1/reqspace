// Browsers ignore autocomplete="off" on password fields and fill saved logins into request auth, proxy and
// secret-variable fields. Every field gets a value the browser respects, except fields that name a real token
// (username, current-password, ...): only the sign-in pages and My account name the password ones, so only they keep the password manager.
const KEEP = /^(?!off$|on$)\S/;
// Fields that were a password field once. Chrome still treats one as a password after Show makes it text,
// and offers to save what is typed into it then unless it keeps one-time-code.
const secret = new WeakSet<Element>();

function guard(el: Element) {
  if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) return;
  const current = el.getAttribute('autocomplete')?.trim().toLowerCase() ?? '';
  if (current !== 'one-time-code' && KEEP.test(current)) return;
  // one-time-code: Chrome's password manager neither fills, suggests nor offers to save on it.
  if (el instanceof HTMLInputElement && el.type === 'password') secret.add(el);
  const want = secret.has(el) ? 'one-time-code' : 'off';
  if (current !== want) el.setAttribute('autocomplete', want);
}

export function installNoAutofill(root: HTMLElement = document.body) {
  const scan = (n: Node) => {
    if (!(n instanceof Element)) return;
    guard(n);
    n.querySelectorAll('input, textarea').forEach(guard);
  };
  scan(root);
  new MutationObserver((list) => {
    for (const m of list) {
      if (m.type === 'attributes') guard(m.target as Element);
      else m.addedNodes.forEach(scan);
    }
  }).observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['type', 'autocomplete'] });
}
