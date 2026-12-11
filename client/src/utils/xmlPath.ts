/** The XML/SOAP response filter: the browser's own XPath 1.0 (document.evaluate) over the parsed response. */
import { prefixMap } from './xml';
import { formatXml } from '../validation/soap';

export interface XmlDocument { doc: Document; namespaces: Record<string, string> }

/** Null when the text is not well-formed XML. */
export function parseXmlDocument(body: string): XmlDocument | null {
  const doc = new DOMParser().parseFromString(body.replace(/^﻿/, '').trim(), 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) return null;
  const declarations: [string, string][] = [];
  for (const el of Array.from(doc.getElementsByTagName('*'))) for (const a of Array.from(el.attributes)) declarations.push([a.name, a.value]);
  return { doc, namespaces: prefixMap(declarations) };
}

export type XPathOutcome =
  /** `matches` only for node results; `text` is what the editor shows. */
  | { kind: 'ok'; text: string; matches?: number }
  | { kind: 'invalid' };

export function filterXml({ doc, namespaces }: XmlDocument, expression: string): XPathOutcome {
  try {
    const r = doc.evaluate(expression, doc, (prefix) => (prefix && Object.prototype.hasOwnProperty.call(namespaces, prefix) ? namespaces[prefix] : null), 0 /* ANY_TYPE */, null);
    if (r.resultType === 1) return { kind: 'ok', text: String(r.numberValue) };
    if (r.resultType === 2) return { kind: 'ok', text: r.stringValue };
    if (r.resultType === 3) return { kind: 'ok', text: String(r.booleanValue) };
    const found: string[] = [];
    for (let n = r.iterateNext(); n; n = r.iterateNext()) {
      // Attributes and text come out as their value, everything else as XML.
      found.push(n.nodeType === 2 || n.nodeType === 3 || n.nodeType === 4 ? n.nodeValue ?? '' : formatXml(new XMLSerializer().serializeToString(n)));
    }
    return { kind: 'ok', matches: found.length, text: found.length ? found.join('\n') : `<!-- No match for XPath "${expression}" -->` };
  } catch {
    return { kind: 'invalid' };
  }
}
