/**
 * Link-local and cloud-metadata addresses (169.254.0.0/16, fe80::/10, the AWS/GCP/Alibaba metadata names):
 * a script request never goes there. The same check runs after DNS and on redirects in electron/httpRequest.js.
 */
export const LINK_LOCAL_BLOCKED = 'Blocked: scripts cannot send requests to link-local or cloud metadata addresses';

export function isLinkLocalAddress(ip: string): boolean {
  const a = ip.toLowerCase().replace(/^\[|\]$/g, '');
  const v4 = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(a);
  if (v4) return (Number(v4[1]) === 169 && Number(v4[2]) === 254) || a === '100.100.100.200';
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(a);
  if (mapped) return isLinkLocalAddress(mapped[1]);
  const hex = /^::ffff:([0-9a-f]{1,4}):[0-9a-f]{1,4}$/.exec(a);
  if (hex) return parseInt(hex[1], 16) === 0xa9fe;
  return /^fe[89ab][0-9a-f]?:/.test(a) || a === 'fd00:ec2::254';
}

/** The URL's host is a link-local address (in any form the URL parser accepts) or a metadata name. */
export function isLinkLocalUrl(url: string): boolean {
  let host: string;
  try { host = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(url) ? url : `http://${url}`).hostname; } catch { return false; }
  return /^(metadata\.google\.internal|metadata\.goog|metadata)\.?$/i.test(host) || isLinkLocalAddress(host);
}
