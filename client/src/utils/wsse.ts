/**
 * WS-Security UsernameToken for SOAP (docs/plans/ws-security-spec.md). The header is inserted as text at a found
 * position, so every other character of the message stays as written. No DOM and no crypto.subtle: the app (also on
 * plain http), the runner, the load test, the public share page and the command line all use this.
 */
import sha1 from 'crypto-js/sha1';
import Base64 from 'crypto-js/enc-base64';
import Hex from 'crypto-js/enc-hex';
import Utf8 from 'crypto-js/enc-utf8';
import type { RequestAuth } from '../store/requestStore';
import { scanElements, SOAP11_NS, SOAP12_NS, type El } from '../validation/soap';

export type WsseAuth = NonNullable<RequestAuth['wsse']>;

const OAS = 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-';
export const WSSE_NS = `${OAS}wssecurity-secext-1.0.xsd`;
export const WSU_NS = `${OAS}wssecurity-utility-1.0.xsd`;
const PROFILE = `${OAS}username-token-profile-1.0#`;
const BASE64_BINARY = `${OAS}soap-message-security-1.0#Base64Binary`;

export type WsseReason = 'noBody' | 'notSoap' | 'notXml' | 'noUser';
export const WSSE_REASONS: Record<WsseReason, string> = {
  noBody: 'this request has no body',
  notSoap: 'the body is not a SOAP envelope',
  notXml: 'the body is not well-formed XML',
  noUser: 'no username is set',
};
/** No body (a GET that inherits from its collection) is normal: said quietly. Anything else is a warning. */
export const isQuietReason = (reason: WsseReason) => reason === 'noBody';
/** What the response, the runner row and the command line say when the request went without the header. */
export const sentWithoutNote = (reason: WsseReason) => (reason === 'notXml'
  ? 'The body is not well-formed XML. Sent anyway, without the WS-Security header.'
  : `Sent without the WS-Security header: ${WSSE_REASONS[reason]}.`);

export const TTL_PROBLEM = 'Enter a whole number from 1 to 86400.';
export const wsseTtl = (auth: WsseAuth) => Number(auth.ttl ?? 300);
export function wsseTtlProblem(auth: WsseAuth): string {
  const n = wsseTtl(auth);
  return auth.timestamp && !(String(auth.ttl ?? 300).trim() !== '' && Number.isInteger(n) && n >= 1 && n <= 86400) ? TTL_PROBLEM : '';
}

/** Base64(SHA-1(nonce bytes + created + password)), UsernameToken Profile 1.1.1 section 3.1. */
export function passwordDigest(nonce: Uint8Array, created: string, password: string): string {
  const bytes = Hex.parse(Array.from(nonce, (b) => b.toString(16).padStart(2, '0')).join(''));
  return Base64.stringify(sha1(bytes.concat(Utf8.parse(created + password))));
}

/** Enough of XML's rules to know that inserting text at an element's position is safe. */
export function isWellFormedXml(xml: string): boolean {
  const token = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<!DOCTYPE(?:[^>[]|\[[\s\S]*?\])*>|<\/([^\s<>/]+)\s*>|<([^\s<>/!?"'=]+)((?:\s+[^\s<>/="']+\s*=\s*(?:"[^<"]*"|'[^<']*'))*)\s*(\/?)>|[^<]+/y;
  const text = xml.replace(/^\uFEFF/, '');
  const bareAmp = /&(?!(?:[A-Za-z_][\w.-]*|#\d+|#x[0-9a-fA-F]+);)/;
  const open: string[] = [];
  let roots = 0;
  while (token.lastIndex < text.length) {
    const m = token.exec(text);
    if (!m) return false;
    const [all, closing, name, attrs, selfClose] = m;
    if (closing !== undefined) {
      if (open.pop() !== closing) return false;
    } else if (name !== undefined) {
      if (!open.length && roots++) return false;
      if (bareAmp.test(attrs)) return false;
      if (!selfClose) open.push(name);
    } else if (all[0] !== '<') {
      if (bareAmp.test(all) || (!open.length && all.trim())) return false;
    } else if (all.startsWith('<![CDATA[') && !open.length) return false;
  }
  return !open.length && roots === 1;
}

/** Why the header cannot be added to this body, or null. `username` is resolved. */
export function wsseReason(mode: string | undefined, body: string, username: string): WsseReason | null {
  if (!mode || mode === 'none' || (mode === 'raw' && !body.trim())) return 'noBody';
  if (mode !== 'raw' || !body.replace(/^\uFEFF/, '').trimStart().startsWith('<')) return 'notSoap';
  if (!isWellFormedXml(body)) return 'notXml';
  const root = scanElements(body)[0];
  if (root?.local !== 'Envelope' || (root.ns !== SOAP11_NS && root.ns !== SOAP12_NS)) return 'notSoap';
  return username.trim() ? null : 'noUser';
}

const escapeXml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r/g, '&#13;');

export interface WsseMessage {
  xml: string;
  /** Where the added part is in `xml`. */
  start: number;
  end: number;
  /** The body already had a UsernameToken: it was replaced. */
  replaced: boolean;
}

/** `auth` has its variables resolved; `body` passed wsseReason. */
export function buildWsse(body: string, auth: WsseAuth, now = new Date(), nonce = globalThis.crypto.getRandomValues(new Uint8Array(16))): WsseMessage {
  const els = scanElements(body);
  const root = els[0];
  const kids = (parent: El) => { const i = els.indexOf(parent); return els.filter((e) => e.parent === i); };
  const created = now.toISOString();
  const digest = auth.passwordType === 'digest';
  const indent = (lines: string[], pad: string) => lines.map((l) => pad + l).join('\n');

  const timestamp = (decl: string) => [
    `<wsu:Timestamp${decl}>`,
    `  <wsu:Created>${created}</wsu:Created>`,
    `  <wsu:Expires>${new Date(now.getTime() + wsseTtl(auth) * 1000).toISOString()}</wsu:Expires>`,
    '</wsu:Timestamp>',
  ];
  const token = (decl: string) => [
    `<wsse:UsernameToken${decl}>`,
    `  <wsse:Username>${escapeXml(auth.username ?? '')}</wsse:Username>`,
    `  <wsse:Password Type="${PROFILE}${digest ? 'PasswordDigest' : 'PasswordText'}">${digest ? passwordDigest(nonce, created, auth.password ?? '') : escapeXml(auth.password ?? '')}</wsse:Password>`,
    ...(digest || auth.nonce !== false ? [
      `  <wsse:Nonce EncodingType="${BASE64_BINARY}">${Base64.stringify(Hex.parse(Array.from(nonce, (b) => b.toString(16).padStart(2, '0')).join('')))}</wsse:Nonce>`,
      `  <wsu:Created>${created}</wsu:Created>`,
    ] : []),
    '</wsse:UsernameToken>',
  ];
  const inner = (decl: string) => [...(auth.timestamp ? timestamp(decl) : []), ...token(decl)];

  /** `before` + `added` + `after` in place of body[from, to]. */
  const splice = (from: number, to: number, before: string, added: string, after: string, replaced = false): WsseMessage => {
    const start = from + before.length;
    return { xml: body.slice(0, from) + before + added + after + body.slice(to), start, end: start + added.length, replaced };
  };
  /** As the first child of `el`, opening it up when it is written `<x/>`. */
  const into = (el: El, added: string, closePad: string) => (el.selfClose
    ? splice(el.startEnd - 2, el.startEnd, '>\n', added, `\n${closePad}</${el.name}>`)
    : splice(el.startEnd, el.startEnd, '\n', added, body.startsWith('</', el.startEnd) ? `\n${closePad}` : ''));

  const header = kids(root).find((e) => e.local === 'Header' && e.ns === root.ns);
  const security = header && kids(header).find((e) => e.local === 'Security' && e.ns === WSSE_NS && !e.attrs.some((a) => /(^|:)(actor|role)$/.test(a.name)));

  if (!security) {
    // The Envelope's own prefix, or one of ours when the SOAP namespace is the default one.
    const prefix = root.prefix || 'soap';
    const own = root.prefix ? '' : ` xmlns:soap="${root.ns}"`;
    const block = [
      `<wsse:Security xmlns:wsse="${WSSE_NS}" xmlns:wsu="${WSU_NS}"${own} ${prefix}:mustUnderstand="${root.ns === SOAP12_NS ? 'true' : '1'}">`,
      ...inner('').map((l) => `  ${l}`),
      '</wsse:Security>',
    ];
    if (header) return into(header, indent(block, '    '), '  ');
    const tag = root.prefix ? `${root.prefix}:Header` : 'Header';
    return into(root, indent([`<${tag}>`, ...block.map((l) => `  ${l}`), `</${tag}>`], '  '), '');
  }

  // An existing Security element: declare only what it does not already bind.
  const decl = (security.scope.wsse === WSSE_NS ? '' : ` xmlns:wsse="${WSSE_NS}"`) + (security.scope.wsu === WSU_NS ? '' : ` xmlns:wsu="${WSU_NS}"`);
  const children = kids(security);
  const old = children.filter((e) => (e.local === 'UsernameToken' && e.ns === WSSE_NS) || (auth.timestamp && e.local === 'Timestamp' && e.ns === WSU_NS));
  const added = indent(inner(decl), '      ').trimStart();
  if (old.length) {
    const [first, ...rest] = old;
    let tail = body.slice(first.end);
    for (const e of [...rest].reverse()) tail = tail.slice(0, e.start - first.end) + tail.slice(e.end - first.end);
    return {
      xml: body.slice(0, first.start) + added + tail, start: first.start, end: first.start + added.length,
      replaced: old.some((e) => e.local === 'UsernameToken'),
    };
  }
  // Timestamp stays first: ours goes after one the body already has.
  const stamp = children.find((e) => e.local === 'Timestamp' && e.ns === WSU_NS);
  if (stamp) return splice(stamp.end, stamp.end, '\n      ', added, '');
  return into(security, `      ${added}`, '    ');
}

/** True when the body brings a UsernameToken of its own (it is replaced in what is sent). */
export const hasOwnUsernameToken = (body: string) => scanElements(body).some((e) => e.local === 'UsernameToken' && e.ns === WSSE_NS);

/** A plain text password in a message, hidden. */
export const maskWssePassword = (xml: string) => xml.replace(/(#PasswordText">)[^<]+/g, '$1••••••');

/** The hint for a fault that is about the sign-in (matched by local name, any prefix), or ''. */
export function wsseFaultHint(response: string): string {
  if (!/<(?:[\w.-]+:)?Fault[\s>]/.test(response)) return '';
  const code = /<(?:[\w.-]+:)?(?:faultcode|Value)\b[^<>]*>\s*(?:<!\[CDATA\[)?\s*(?:[\w.-]+:)?(FailedAuthentication|MessageExpired)\b/.exec(response)?.[1];
  if (code === 'FailedAuthentication') return 'The service did not accept the WS-Security sign-in. Check the username, the password, and "Send password as".';
  if (code === 'MessageExpired') return 'The service says the message expired. Check the clock of this computer, or raise "Expires after" in Authorization.';
  return '';
}
