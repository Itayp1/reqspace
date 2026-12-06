// One rule for the popup and the options page: a pasted address becomes its origin (scheme + host + port).
function parseOrigin(raw) {
  const text = String(raw || '').trim();
  if (!text) return { error: 'Enter a full address, e.g. https://host:port' };
  if (text.includes('*')) return { error: 'Wildcards are not allowed' };
  if (/\s/.test(text)) return { error: 'The address must not contain spaces' };
  let url;
  try { url = new URL(text); } catch (e) { return { error: 'Enter a full address, e.g. https://host:port' }; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { error: 'The address must start with http:// or https://' };
  return { origin: url.origin };
}
