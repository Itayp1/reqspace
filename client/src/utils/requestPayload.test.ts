import { responseExtension } from './requestPayload';
import { sha256Js } from './sha256';
import { act, createElement, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { KeyValueEditor } from '../components/request/KeyValueEditor';
import { describe, it, expect, vi } from 'vitest';
import { cleanSettings, cleanBody, toRequestPayload, parseBulkRows } from './requestPayload';
import { renderDescription, markdownToHtml, descriptionSummary } from './markdown';
import { prepareRequest, type PrepareContext } from './prepareRequest';
import api from '../api/axios';
import { filePart, binaryBody, fileProblem } from './fileBody';
import { useAuthStore } from '../store/authStore';
import { attachFile, savedHash, hasFile, useFileStore, fileBytes, byteCacheKeys, BYTE_CACHE_MAX } from '../store/fileStore';
import { objectToJson, detectState, bodyIndent, type ObjectToJsonResult } from './objectToJson';
import { sameNameNote, slotProblem, fetchFailure, listWsdlRefs, planWsdlBundle, collectWsdlBundle, decodeXmlBytes, matchRemoteExtras, remoteFileName, nameForImport } from './wsdlBundle';
import { classifyXmllintExit, splitXmllintErrors } from '../validation/xsdWorker';
import { decodeResponseText } from '../transport/browser';
import { cutSampleIssues, dropUnmappedLines, scanElements, checkSoap, buildXsdDocument, parseLibxmlErrors, parseXmlParserError, unresolvedVarIssues, blankPrologDoctype, remapToRaw, substituteWithMap, checkSoapResponse, prettyKeepsText, formatXml, xmlWellFormedProblem, soapFaultSummary } from '../validation/soap';
import { chipOf } from '../validation/store';
import { insertInBody, setBodyEditor } from './bodyInsert';
import { useRequestStore } from '../store/requestStore';

describe('parseBulkRows (UX-G1)', () => {
  const rows = [
    { key: 'a', value: '1', description: 'first a', enabled: true },
    { key: 'a', value: '2', description: 'second a', enabled: true },
    { key: 'b', value: '3', description: 'bee', type: 'text' as const, enabled: true },
  ];
  it('keeps the description and type of each row, duplicated keys in order', () => {
    expect(parseBulkRows('a:1\n// a:changed\nb:3\nc: 4 ', rows)).toEqual([
      rows[0],
      { ...rows[1], value: 'changed', enabled: false },
      rows[2],
      { key: 'c', value: '4', enabled: true },
    ]);
  });
  it('a renamed key keeps the description of the row it replaced, exact matches first', () => {
    expect(parseBulkRows('a:1\na:2\nbee:3', rows)).toEqual([rows[0], rows[1], { ...rows[2], key: 'bee' }]);
    // b moved to the top and the first row renamed: b keeps its own, the new name takes what is left at its place.
    expect(parseBulkRows('b:3\nx:1\na:2', rows).map((r) => r.description)).toEqual(['bee', 'second a', 'first a']);
    expect(parseBulkRows('a:1\nz:2\nb:3', rows)[1].description).toBe('second a');
  });
  it('an added or removed line takes nothing by position', () => {
    expect(parseBulkRows('new:0\na:1\na:2\nb:3', rows)[0].description).toBeUndefined();
    expect(parseBulkRows('new:0\nb:3', rows)[0].description).toBeUndefined();
  });
});

describe('KeyValueEditor bulk mode (UX-G1)', () => {
  it('leaves the text alone while it is typed: a key before its ":", a new empty line', async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const div = document.body.appendChild(document.createElement('div'));
    const root = createRoot(div);
    let outside!: (rows: { key: string; value: string; enabled: boolean }[]) => void;
    function Harness() {
      const [items, setItems] = useState([{ key: 'a', value: '1', enabled: true }]);
      outside = setItems;
      return createElement(KeyValueEditor, { items, onChange: setItems as any });
    }
    await act(async () => { root.render(createElement(Harness)); });
    await act(async () => { [...div.querySelectorAll('button')].find((b) => b.textContent === 'Bulk edit')!.click(); });
    const area = div.querySelector('textarea')!;
    const type = (v: string) => act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, v);
      area.dispatchEvent(new Event('input', { bubbles: true }));
    });
    for (const text of ['a:1\n', 'a:1\nb', 'a:1\nb:', 'a:1\nb:2']) {
      await type(text);
      expect(area.value).toBe(text);
    }
    // Rows changed from elsewhere (the URL bar) are still shown.
    await act(async () => { outside([{ key: 'z', value: '9', enabled: true }]); });
    expect(area.value).toBe('z:9');
    await act(async () => root.unmount());
    div.remove();
  });
  it('[UX-1230-33] suggests common header names for headers only, and takes any name', async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const div = document.body.appendChild(document.createElement('div'));
    const root = createRoot(div);
    const onChange = vi.fn();
    await act(async () => { root.render(createElement(KeyValueEditor, { items: [], onChange, headerNames: true })); });
    const key = div.querySelector<HTMLInputElement>('[data-testid="kv-key-0"]')!;
    const names = [...div.querySelectorAll<HTMLOptionElement>(`datalist[id="${key.getAttribute('list')}"] option`)].map((o) => o.value);
    expect(names).toEqual(expect.arrayContaining(['Accept', 'Authorization', 'Content-Type', 'User-Agent']));
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(key, 'X-{{team}}');
      key.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(onChange.mock.calls[0][0][0].key).toBe('X-{{team}}');
    await act(async () => { root.render(createElement(KeyValueEditor, { items: [], onChange })); });
    expect(div.querySelector('[list], datalist')).toBeNull();
    await act(async () => root.unmount());
    div.remove();
  });
});

describe('cleanSettings', () => {
  it('saves connection passwords and tokens with the request', () => {
    const out = cleanSettings({
      tabType: 'connection',
      connection: { kafkaTopic: 't', sioAuth: '{"token":"a"}', secrets: { kafkaPassword: 'pw', wsToken: 'tok' } },
    }) as any;
    expect(out.connection.secrets).toEqual({ kafkaPassword: 'pw', wsToken: 'tok' });
    expect(out.connection.sioAuth).toBe('{"token":"a"}');
  });
});

describe('cleanSettings keeps the WSDL link', () => {
  it('saves settings.schema with the request', () => {
    const out = cleanSettings({ settings: { schema: { id: 's1', operation: 'Port#Op' } } } as any) as any;
    expect(out.schema).toEqual({ id: 's1', operation: 'Port#Op' });
  });
  it('saves the per-request response validation override', () => {
    expect((cleanSettings({ settings: { validateResponse: true } } as any) as any).validateResponse).toBe(true);
    expect('validateResponse' in cleanSettings({ settings: {} } as any)).toBe(false);
  });
});

describe('SOAP response check (RESP-VALIDATE)', () => {
  const op = { soapVersion: '1.1' as const, name: 'GetQuote', outputElement: { ns: 'urn:q', local: 'GetQuoteResponse' }, outputBodyParts: 1, faults: [{ name: 'QuoteFault', element: { ns: 'urn:q', local: 'QuoteFault' } }] };
  const env = (inner: string, ns = 'http://schemas.xmlsoap.org/soap/envelope/') => `<s:Envelope xmlns:s="${ns}" xmlns:q="urn:q"><s:Body>${inner}</s:Body></s:Envelope>`;
  it('finds the output payload and warns on a wrong Content-Type', () => {
    const r = checkSoapResponse(env('<q:GetQuoteResponse/>'), op, 200, 'application/json');
    expect(r.fatal).toBe(false);
    expect(r.payload?.local).toBe('GetQuoteResponse');
    expect(r.issues).toEqual([expect.objectContaining({ severity: 'warning', code: 'header' })]);
  });
  it('a SOAP 1.2 envelope for a 1.1 operation is an envelope error', () => {
    const r = checkSoapResponse(env('<q:GetQuoteResponse/>', 'http://www.w3.org/2003/05/soap-envelope'), op, 200, 'text/xml');
    expect(r.fatal).toBe(true);
    expect(r.issues[0].code).toBe('envelope');
  });
  it('a wrong output element is an operation mismatch; two Body children are an error', () => {
    expect(checkSoapResponse(env('<q:Other/>'), op, 200, 'text/xml').issues[0].code).toBe('operation-mismatch');
    expect(checkSoapResponse(env('<q:GetQuoteResponse/><q:X/>'), op, 200, 'text/xml').issues[0].message).toMatch(/exactly one element/);
  });
  it('a Fault: declared detail is checked, structure is required, HTTP 200 is a warning', () => {
    const ok = checkSoapResponse(env('<s:Fault><faultcode>s:Server</faultcode><faultstring>x</faultstring><detail><q:QuoteFault/></detail></s:Fault>'), op, 500, 'text/xml');
    expect(ok.fault).toEqual({ name: 'QuoteFault' });
    expect(ok.payload?.local).toBe('QuoteFault');
    expect(ok.issues).toEqual([]);
    const bad = checkSoapResponse(env('<s:Fault><faultstring>x</faultstring></s:Fault>'), op, 200, 'text/xml');
    expect(bad.issues.map((i) => i.code)).toEqual(['fault', 'fault']);
    expect(bad.issues[0].message).toMatch(/no faultcode/);
    expect(bad.issues[1].severity).toBe('warning');
    const und = checkSoapResponse(env('<s:Fault><faultcode>s:Server</faultcode><faultstring>x</faultstring><detail><q:Nope/></detail></s:Fault>'), op, 500, 'text/xml');
    expect(und.issues[0]).toEqual(expect.objectContaining({ code: 'undeclared-fault', severity: 'warning' }));
  });
  it('RV-2 every child of detail is looked at: a declared fault after another element is found, further declared ones are checked too', () => {
    const two = { ...op, faults: [...op.faults, { name: 'OtherFault', element: { ns: 'urn:q', local: 'OtherFault' } }] };
    const r = checkSoapResponse(env('<s:Fault><faultcode>s:Server</faultcode><faultstring>x</faultstring><detail><x:Trace xmlns:x="urn:x"/><q:QuoteFault/><q:OtherFault/></detail></s:Fault>'), two, 500, 'text/xml');
    expect(r.fault).toEqual({ name: 'QuoteFault' });
    expect(r.payload?.local).toBe('QuoteFault');
    expect(r.morePayloads?.map((p) => p.local)).toEqual(['OtherFault']);
    expect(r.issues).toEqual([expect.objectContaining({ severity: 'info', code: 'undeclared-fault' })]);
  });
  it('RV-3 an rpc response wrapper with another name is a WS-I R2729 warning (literal) or a note (encoded), not an error', () => {
    const rpc = { ...op, style: 'rpc' as const, outputElement: { ns: 'urn:q', local: 'GetQuoteResponse' } };
    const lit = checkSoapResponse(env('<q:GetQuoteResult/>'), rpc, 200, 'text/xml');
    expect(lit.issues).toEqual([expect.objectContaining({ severity: 'warning', code: 'operation-mismatch', message: expect.stringContaining('R2729') })]);
    const enc = checkSoapResponse(env('<q:GetQuoteResult/>'), { ...rpc, outputUse: 'encoded' as const }, 200, 'text/xml');
    expect(enc.issues.map((i) => i.severity)).toEqual(['info']);
  });
  it('RV-4 Fault structure: 1.1 faultcode qualified, order, duplicates, HTTP 500; 1.2 xml:lang, Code values, order, Sender 400', () => {
    const f11 = (inner: string, status = 500) => checkSoapResponse(env(`<s:Fault>${inner}</s:Fault>`), op, status, 'text/xml').issues;
    expect(f11('<faultstring>x</faultstring><faultcode>s:Server</faultcode>').map((i) => i.message).join()).toMatch(/order/);
    expect(f11('<faultcode>s:Server</faultcode><faultstring>x</faultstring><faultstring>y</faultstring>').map((i) => i.message).join()).toMatch(/more than one faultstring/);
    expect(f11('<faultcode>Server</faultcode><faultstring>x</faultstring>')).toEqual([expect.objectContaining({ severity: 'warning', message: expect.stringContaining('R1004') })]);
    expect(f11('<faultcode>s:Server</faultcode><faultstring>x</faultstring>', 400)).toEqual([expect.objectContaining({ severity: 'warning', found: '400' })]);
    const op12 = { ...op, soapVersion: '1.2' as const };
    const E12 = 'http://www.w3.org/2003/05/soap-envelope';
    const f12 = (inner: string, status: number) => checkSoapResponse(env(`<s:Fault>${inner}</s:Fault>`, E12), op12, status, 'application/soap+xml').issues;
    const ok12 = '<s:Code><s:Value>s:Sender</s:Value></s:Code><s:Reason><s:Text xml:lang="en">x</s:Text></s:Reason>';
    expect(f12(ok12, 400)).toEqual([]);
    expect(f12(ok12, 500)).toEqual([expect.objectContaining({ severity: 'warning', expected: '400', found: '500' })]);
    expect(f12(ok12.replace(' xml:lang="en"', ''), 400).map((i) => i.message).join()).toMatch(/xml:lang/);
    expect(f12(ok12.replace('s:Sender', 's:Client'), 500).map((i) => i.message).join()).toMatch(/Sender, Receiver/);
    expect(f12('<s:Reason><s:Text xml:lang="en">x</s:Text></s:Reason><s:Code><s:Value>s:Receiver</s:Value></s:Code>', 500).map((i) => i.message).join()).toMatch(/order/);
  });
  it('RV-5 / RV-7 one-way with HTTP 500 is not expected; an unknown output warns; a VersionMismatch is explained; no "without a SOAP Fault" next to a Fault', () => {
    const one = { ...op, oneWay: true, outputElement: null };
    expect(checkSoapResponse('', one, 500, '').issues[0]).toEqual(expect.objectContaining({ severity: 'warning', code: 'one-way' }));
    expect(checkSoapResponse('', { ...op, outputElement: undefined, outputBodyParts: null }, 200, '').issues[0]).toEqual(expect.objectContaining({ severity: 'warning' }));
    expect(checkSoapResponse('', { ...op, outputElement: null, outputBodyParts: 0 }, 200, '').issues).toEqual([]);
    const vm = checkSoapResponse(env('<s:Fault><faultcode>s:VersionMismatch</faultcode><faultstring>x</faultstring></s:Fault>'), { ...op, soapVersion: '1.2' as const }, 500, 'text/xml');
    expect(vm.issues.map((i) => i.message).join()).toMatch(/VersionMismatch.*SOAP 1\.2/);
    const two = checkSoapResponse(env('<s:Fault><faultcode>s:Server</faultcode><faultstring>x</faultstring></s:Fault><q:X/>'), op, 500, 'text/xml');
    expect(two.issues.map((i) => i.message).join()).not.toMatch(/without a SOAP Fault/);
  });
  it('RV-8 the Content-Type charset decides how a response is decoded', () => {
    const latin1 = new Uint8Array([0x3c, 0x61, 0x3e, 0xe9, 0x3c, 0x2f, 0x61, 0x3e]); // <a>é</a> in ISO-8859-1
    expect(decodeResponseText(latin1, 'text/xml; charset=ISO-8859-1')).toBe('<a>é</a>');
    expect(decodeResponseText(new TextEncoder().encode('<a>é</a>'), 'text/xml')).toBe('<a>é</a>');
    expect(decodeResponseText(new TextEncoder().encode('<a>é</a>'), 'text/xml; charset=no-such')).toBe('<a>é</a>');
  });
  it('one-way: an empty response is a note; an empty body for an output is an error; 500 without Fault is a note', () => {
    expect(checkSoapResponse('', { ...op, oneWay: true, outputElement: null }, 202, '').issues[0]).toEqual(expect.objectContaining({ severity: 'info', code: 'one-way' }));
    expect(checkSoapResponse('', op, 200, '').issues[0].severity).toBe('error');
    expect(checkSoapResponse(env('<q:GetQuoteResponse/>'), op, 500, 'text/xml').issues[0]).toEqual(expect.objectContaining({ severity: 'info' }));
  });
});

describe('Pretty view lines (prettyKeepsText)', () => {
  it('is true when formatting only moved whitespace between tags', () => {
    const raw = '<a xmlns="urn:x"><b>1</b><c d="2">t</c></a>';
    expect(prettyKeepsText(raw, formatXml(raw))).toBe(true);
  });
  it('RV-1 an empty element stays one element in Pretty; blank content counts', () => {
    const raw = '<a xmlns="urn:x"><b></b><c xsi:nil="true" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"></c><d>1</d></a>';
    expect(formatXml(raw)).toContain('<b></b>');
    expect(prettyKeepsText(raw, formatXml(raw))).toBe(true);
    // A blank value inside a leaf element is text: Pretty must not be used when it changes.
    expect(prettyKeepsText('<a><b> </b></a>', '<a>\n  <b>\n  </b>\n</a>')).toBe(false);
  });
  it('is false when formatting changed a text value (one spread over lines) or the XML does not parse', () => {
    const raw = '<a><b>line one\n      line two</b></a>';
    expect(formatXml(raw)).not.toBe(raw);
    expect(prettyKeepsText(raw, formatXml(raw))).toBe(false);
    expect(prettyKeepsText('<a>', '<a>')).toBe(false);
  });
});

const XSD_A = '<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema" targetNamespace="urn:a"><xs:import namespace="urn:b" schemaLocation="types/b.xsd"/><xs:include schemaLocation="c.xsd"/></xs:schema>';
const WSDL_A = `<wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" xmlns:xs="http://www.w3.org/2001/XMLSchema">
  <wsdl:import namespace="urn:x" location="other.wsdl"/>
  <wsdl:types><xs:schema targetNamespace="urn:t"><xs:import namespace="urn:a" schemaLocation="a.xsd"/><xs:import namespace="urn:ns-only"/></xs:schema></wsdl:types></wsdl:definitions>`;

describe('WSDL bundle collection (pure parts)', () => {
  it('N9: a relative import named like a built-in schema (xmldsig-core-schema.xsd) is neither missing nor listed, unless the user adds the file', async () => {
    const main = '<wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" xmlns:xs="http://www.w3.org/2001/XMLSchema"><wsdl:types><xs:schema><xs:import namespace="http://www.w3.org/2000/09/xmldsig#" schemaLocation="xsd/xmldsig-core-schema.xsd"/><xs:import namespace="urn:o" schemaLocation="other.xsd"/></xs:schema></wsdl:types></wsdl:definitions>';
    expect(planWsdlBundle({ content: main }, []).rows.map((r) => r.location)).toEqual(['other.xsd']);
    expect((await collectWsdlBundle({ text: main })).missing).toEqual(['other.xsd']);
    const own = { name: 'xmldsig-core-schema.xsd', content: '<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema"/>' };
    expect(planWsdlBundle({ content: main }, [own]).rows.map((r) => r.location)).toEqual(['xsd/xmldsig-core-schema.xsd', 'other.xsd']);
    expect((await collectWsdlBundle({ text: main, extras: [own] })).files.map((f) => f.name)).toContain('xmldsig-core-schema.xsd');
  });

  it('lists wsdl:import locations and xsd import/include schemaLocations, ignoring namespace-only imports', () => {
    expect(listWsdlRefs(WSDL_A).sort()).toEqual(['a.xsd', 'other.wsdl']);
    expect(listWsdlRefs(XSD_A).sort()).toEqual(['c.xsd', 'types/b.xsd']);
  });

  it('plans an upload: matches added files by file name, follows their imports, reports unused extras', () => {
    const plan = planWsdlBundle({ content: WSDL_A }, [{ name: 'a.xsd', content: XSD_A }, { name: 'unrelated.xsd', content: '<x/>' }]);
    expect(plan.rows).toEqual([
      { location: 'other.wsdl' },
      { location: 'a.xsd', extra: 'a.xsd' },
      { location: 'types/b.xsd' },
      { location: 'c.xsd' },
    ]);
    expect(plan.unused).toEqual(['unrelated.xsd']);
  });

  it('fetches relative imports of a URL import against the parent URL, de-duplicated and http(s) only', async () => {
    const seen: string[] = [];
    const docs: Record<string, string> = {
      'https://h.test/svc/main.wsdl?wsdl': '<wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" xmlns:xs="http://www.w3.org/2001/XMLSchema"><wsdl:types><xs:schema><xs:import schemaLocation="../t/a.xsd"/><xs:import schemaLocation="../t/b.xsd"/><xs:import schemaLocation="file:///etc/passwd"/></xs:schema></wsdl:types></wsdl:definitions>',
      'https://h.test/t/a.xsd': '<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema"><xs:include schemaLocation="b.xsd"/></xs:schema>',
      'https://h.test/t/b.xsd': '<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema"/>',
    };
    const out = await collectWsdlBundle({ url: 'https://h.test/svc/main.wsdl?wsdl', fetchText: async (u: string) => { seen.push(u); return docs[u]; } });
    expect(seen).toEqual(['https://h.test/svc/main.wsdl?wsdl', 'https://h.test/t/a.xsd', 'https://h.test/t/b.xsd']);
    expect(out.files.map((f) => f.name)).toEqual(['main.wsdl', 'a.xsd', 'b.xsd']);
    expect(out.files.map((f) => f.id)).toEqual(['f0', 'f1', 'f2']);
    expect(out.missing).toEqual(['file:///etc/passwd']);
  });

  it('decodes uploaded WSDL/XSD bytes: UTF-16 LE/BE by BOM, UTF-8 with or without BOM, Latin-1 by its declaration', () => {
    const text = '<?xml version="1.0"?><x>Grün</x>';
    const le = new Uint8Array([0xff, 0xfe, ...Array.from(text).flatMap((c) => [c.charCodeAt(0) & 0xff, c.charCodeAt(0) >> 8])]);
    const be = new Uint8Array([0xfe, 0xff, ...Array.from(text).flatMap((c) => [c.charCodeAt(0) >> 8, c.charCodeAt(0) & 0xff])]);
    expect(decodeXmlBytes(le)).toBe(text);
    expect(decodeXmlBytes(be.buffer)).toBe(text);
    expect(decodeXmlBytes(new TextEncoder().encode(text))).toBe(text);
    expect(decodeXmlBytes(new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode(text)])).replace(/^﻿/, '')).toBe(text);
    const latin = '<?xml version="1.0" encoding="ISO-8859-1"?><x>Grün</x>';
    expect(decodeXmlBytes(new Uint8Array(Array.from(latin).map((c) => c.charCodeAt(0))))).toBe(latin);
  });

  it('a bundle of exactly 50 files and exactly 4 MB is accepted', async () => {
    const many = (n: number) => '<wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" xmlns:xs="http://www.w3.org/2001/XMLSchema"><wsdl:types><xs:schema>' + Array.from({ length: n }, (_, i) => `<xs:import schemaLocation="f${i}.xsd"/>`).join('') + '</xs:schema></wsdl:types></wsdl:definitions>';
    const xsdDoc = '<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema"/>';
    const out = await collectWsdlBundle({ url: 'https://h.test/main.wsdl', fetchText: async (u) => (u.endsWith('main.wsdl') ? many(49) : xsdDoc) });
    expect(out.files).toHaveLength(50);
    const main = many(1);
    const pad = 4 * 1024 * 1024 - main.length - xsdDoc.length;
    const big = await collectWsdlBundle({ url: 'https://h.test/main.wsdl', fetchText: async (u) => (u.endsWith('main.wsdl') ? main + ' '.repeat(pad) : xsdDoc) });
    expect(big.files).toHaveLength(2);
    await expect(collectWsdlBundle({ url: 'https://h.test/main.wsdl', fetchText: async (u) => (u.endsWith('main.wsdl') ? main + ' '.repeat(pad + 1) : xsdDoc) })).rejects.toThrow(/4 MB/);
  });

  it('follows a 3-level chain by URL: same names in other folders, query strings, a cycle and a diamond are fetched once each', async () => {
    const X = 'xmlns:xs="http://www.w3.org/2001/XMLSchema"';
    const docs: Record<string, string> = {
      'https://h.test/svc?wsdl': `<wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" ${X}><wsdl:types><xs:schema><xs:import schemaLocation="svc?xsd=1"/><xs:import schemaLocation="v2/types.xsd"/></xs:schema></wsdl:types></wsdl:definitions>`,
      'https://h.test/svc?xsd=1': `<xs:schema ${X}><xs:import schemaLocation="v1/types.xsd"/><xs:import schemaLocation="https://h.test/svc?xsd=1#self"/></xs:schema>`,
      'https://h.test/v1/types.xsd': `<xs:schema ${X}><xs:import schemaLocation="../v2/types.xsd"/><xs:include schemaLocation="./inc/../types.xsd"/></xs:schema>`,
      'https://h.test/v2/types.xsd': `<xs:schema ${X}><xs:import schemaLocation="../svc?xsd=1"/></xs:schema>`,
    };
    const seen: string[] = [];
    const out = await collectWsdlBundle({ url: 'https://h.test/svc?wsdl', fetchText: async (u) => { seen.push(u); return docs[u]; } });
    expect(seen).toEqual(['https://h.test/svc?wsdl', 'https://h.test/svc?xsd=1', 'https://h.test/v2/types.xsd', 'https://h.test/v1/types.xsd']);
    expect(out.files.map((f) => f.name)).toEqual(['svc', 'svc', 'types.xsd', 'types.xsd']);
    expect(out.missing).toEqual([]);
  });

  // WSDL-BYTES: the 4 MB cap counted characters, so 1.5 M CJK characters (4.5 MB as UTF-8) passed the client and hit
  // the server's 5 MB body limit (413) once JSON-encoded.
  it('counts the 4 MB cap in UTF-8 bytes, not characters', async () => {
    const doc = `<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema"><xs:annotation><xs:documentation>${'中'.repeat(1_500_000)}</xs:documentation></xs:annotation></xs:schema>`;
    await expect(collectWsdlBundle({ url: 'https://h.test/big.wsdl', fetchText: async () => doc })).rejects.toThrow(/4 MB/);
  });

  it('refuses a bundle over 50 files or 4 MB', async () => {
    const many = (n: number) => '<wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" xmlns:xs="http://www.w3.org/2001/XMLSchema"><wsdl:types><xs:schema>' + Array.from({ length: n }, (_, i) => `<xs:import schemaLocation="f${i}.xsd"/>`).join('') + '</xs:schema></wsdl:types></wsdl:definitions>';
    const fetchText = async (u: string) => (u.endsWith('main.wsdl') ? many(60) : '<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema"/>');
    await expect(collectWsdlBundle({ url: 'https://h.test/main.wsdl', fetchText })).rejects.toThrow(/50 files/);
    await expect(collectWsdlBundle({ url: 'https://h.test/big.wsdl', fetchText: async () => 'x'.repeat(4 * 1024 * 1024 + 1) })).rejects.toThrow(/4 MB/);
  });

  it('matches Windows-style locations (..\\xsd\\a.xsd, C:\\wsdl\\b.xsd) to added files by name (m8)', async () => {
    const X = 'xmlns:xs="http://www.w3.org/2001/XMLSchema"';
    const main = `<wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" ${X}><wsdl:types><xs:schema><xs:import schemaLocation="..\\xsd\\a.xsd"/><xs:import schemaLocation="C:\\wsdl\\b.xsd"/></xs:schema></wsdl:types></wsdl:definitions>`;
    const extras = [{ name: 'a.xsd', content: `<xs:schema ${X}/>` }, { name: 'b.xsd', content: `<xs:schema ${X}/>` }];
    expect(planWsdlBundle({ content: main }, extras).rows.map((r) => r.extra)).toEqual(['a.xsd', 'b.xsd']);
    const out = await collectWsdlBundle({ text: main, extras });
    expect(out.missing).toEqual([]);
    expect(out.files.map((f) => f.name)).toEqual(['service.wsdl', 'a.xsd', 'b.xsd']);
  });

  // WSDL-m9: a pasted or uploaded WSDL made the app GET every absolute import it named, without asking.
  it('a pasted / uploaded WSDL fetches absolute imports only when allowed; they are listed for the user (m9)', async () => {
    const X = 'xmlns:xs="http://www.w3.org/2001/XMLSchema"';
    const main = `<wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" ${X}><wsdl:types><xs:schema><xs:import schemaLocation="http://10.0.0.5/admin.xsd"/><xs:import schemaLocation="http://www.w3.org/2001/xml.xsd"/></xs:schema></wsdl:types></wsdl:definitions>`;
    expect(planWsdlBundle({ content: main }, []).remote).toEqual(['http://10.0.0.5/admin.xsd']);
    const seen: string[] = [];
    const fetchText = async (u: string) => { seen.push(u); return `<xs:schema ${X}/>`; };
    const held = await collectWsdlBundle({ text: main, fetchText });
    expect(seen).toEqual([]);
    expect(held.remote).toEqual(['http://10.0.0.5/admin.xsd']);
    const allowed = await collectWsdlBundle({ text: main, fetchText, allowHosts: ['10.0.0.5'] });
    expect(seen).toEqual(['http://10.0.0.5/admin.xsd']);
    expect(allowed.files.map((f) => f.url)).toEqual([undefined, 'http://10.0.0.5/admin.xsd']);
  });

  // WSDL-N13: allowing the hosts the user saw let a fetched file reach any further host; a URL import reached any host.
  it('N13: only the hosts the user allowed are fetched (plus the WSDL URL host); new hosts found on the way are returned in remote', async () => {
    const X = 'xmlns:xs="http://www.w3.org/2001/XMLSchema"';
    const xsd = (imp: string) => `<xs:schema ${X}>${imp ? `<xs:import schemaLocation="${imp}"/>` : ''}</xs:schema>`;
    const docs: Record<string, string> = {
      'https://h.test/main.wsdl': `<wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" ${X}><wsdl:types>${xsd('a.xsd').replace('</xs:schema>', '<xs:import schemaLocation="https://a.test/a.xsd"/></xs:schema>')}</wsdl:types></wsdl:definitions>`,
      'https://h.test/a.xsd': xsd(''),
      'https://a.test/a.xsd': xsd('http://127.0.0.1:8080/b.xsd'),
      'http://127.0.0.1:8080/b.xsd': xsd(''),
    };
    const seen: string[] = [];
    const fetchText = async (u: string) => { seen.push(u); return docs[u]; };
    const url = await collectWsdlBundle({ url: 'https://h.test/main.wsdl', fetchText });
    expect(seen).toEqual(['https://h.test/main.wsdl', 'https://h.test/a.xsd']);
    expect(url.remote).toEqual(['https://a.test/a.xsd']);
    seen.length = 0;
    const more = await collectWsdlBundle({ url: 'https://h.test/main.wsdl', fetchText, allowHosts: ['a.test'] });
    expect(seen).not.toContain('http://127.0.0.1:8080/b.xsd');
    expect(more.remote).toEqual(['http://127.0.0.1:8080/b.xsd']);
    const pasted = await collectWsdlBundle({ text: docs['https://h.test/main.wsdl'].replace('a.xsd"/><xs:import', 'x"/><xs:import'), extras: [{ name: 'x', content: xsd('') }], fetchText, allowHosts: ['a.test'] });
    expect(pasted.remote).toEqual(['http://127.0.0.1:8080/b.xsd']);
  });

  // EXPLORE-R3-WSDL-3: an import on another host could be added as a file only after a failed fetch, and the added file
  // was then also called "not referenced ... will be ignored".
  it('an import on a host not allowed is taken from an added file of its name (one import per file), not called unused', async () => {
    const X = 'xmlns:xs="http://www.w3.org/2001/XMLSchema"';
    const W = 'xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/"';
    const main = `<wsdl:definitions ${W}><wsdl:import namespace="http://tempuri.org/" location="http://wcf.test/Service.svc?wsdl=wsdl0"/></wsdl:definitions>`;
    const wsdl0 = `<wsdl:definitions ${W} ${X}><wsdl:types><xs:schema><xs:import schemaLocation="http://wcf.test/Service.svc?xsd=xsd0"/></xs:schema></wsdl:types></wsdl:definitions>`;
    const extras = [{ name: 'Service.svc', content: wsdl0 }];
    expect(remoteFileName('http://wcf.test/Service.svc?wsdl=wsdl0')).toBe('*wsdl0.wsdl'); // R4-WCF-IMPORT: told apart by the query
    const plan = planWsdlBundle({ content: main }, extras);
    expect(plan.unused).toEqual([]);
    expect(plan.remote).toEqual(['http://wcf.test/Service.svc?wsdl=wsdl0', 'http://wcf.test/Service.svc?xsd=xsd0']);
    expect(matchRemoteExtras(plan.remote, extras)).toEqual(new Map([['http://wcf.test/Service.svc?wsdl=wsdl0', 'Service.svc']]));
    const fetchText = async (u: string): Promise<string> => { throw new Error(`fetched ${u}`); };
    const out = await collectWsdlBundle({ text: main, extras, fetchText });
    expect(out.files.map((f) => [f.name, f.url])).toEqual([['service.wsdl', undefined], ['Service.svc', 'http://wcf.test/Service.svc?wsdl=wsdl0']]);
    expect(out.remote).toEqual(['http://wcf.test/Service.svc?xsd=xsd0']);
  });

  // R4-WCF-IMPORT: every WCF import ends in Service.svc, so downloaded files named after the query (…wsdl0.wsdl,
  // …xsd2.xsd) matched none of them and were called unused.
  it('matches a downloaded WCF file to its import by the query part (wsdl0, xsd2)', async () => {
    const X = 'xmlns:xs="http://www.w3.org/2001/XMLSchema"';
    const W = 'xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/"';
    const imp = (n: string) => `<xs:import schemaLocation="http://wcf.test/Service.svc?xsd=${n}"/>`;
    const main = `<wsdl:definitions ${W}><wsdl:import namespace="http://tempuri.org/" location="http://wcf.test/Service.svc?wsdl=wsdl0"/></wsdl:definitions>`;
    const wsdl0 = `<wsdl:definitions ${W} ${X}><wsdl:types><xs:schema>${imp('xsd0')}${imp('xsd1')}${imp('xsd2')}${imp('xsd3')}</xs:schema></wsdl:types></wsdl:definitions>`;
    const xsd = (body = '') => `<xs:schema ${X}>${body}</xs:schema>`;
    const extras = [
      { name: 'real-wcf-wsdl0.wsdl', content: wsdl0 }, { name: 'real-wcf-xsd0.xsd', content: xsd(imp('xsd2') + imp('xsd1')) },
      { name: 'real-wcf-xsd1.xsd', content: xsd() }, { name: 'real-wcf-xsd2.xsd', content: xsd(imp('xsd1') + imp('xsd3')) }, { name: 'real-wcf-xsd3.xsd', content: xsd() },
    ];
    expect(remoteFileName('http://wcf.test/Service.svc?xsd=xsd2')).toBe('*xsd2.xsd');
    const plan = planWsdlBundle({ content: main }, extras);
    expect(plan.unused).toEqual([]);
    expect([...matchRemoteExtras(plan.remote, extras).values()].sort()).toEqual(extras.map((e) => e.name).sort());
    const out = await collectWsdlBundle({ text: main, extras, fetchText: async (u) => { throw new Error(`fetched ${u}`); } });
    expect(out.remote).toEqual([]);
    expect(out.files.map((f) => [f.name, f.url])).toEqual([
      ['service.wsdl', undefined], ['real-wcf-wsdl0.wsdl', 'http://wcf.test/Service.svc?wsdl=wsdl0'],
      ...[0, 1, 2, 3].map((n) => [`real-wcf-xsd${n}.xsd`, `http://wcf.test/Service.svc?xsd=xsd${n}`]),
    ]);
  });

  // WCF-PICK-FILE: a file the user picks for one missing import (any name) is added under the name that import matches.
  it('a file chosen by hand for a missing import is matched to that import, whatever its own name', async () => {
    const X = 'xmlns:xs="http://www.w3.org/2001/XMLSchema"';
    const W = 'xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/"';
    const main = `<wsdl:definitions ${W} ${X}><wsdl:import location="http://wcf.test/Service.svc?wsdl=wsdl0"/><wsdl:types><xs:schema><xs:include schemaLocation="sub/types.xsd"/><xs:import schemaLocation="http://other.test/a/common.xsd"/></xs:schema></wsdl:types></wsdl:definitions>`;
    const picked = (loc: string, content: string) => ({ name: nameForImport(loc), content });
    expect(nameForImport('http://wcf.test/Service.svc?wsdl=wsdl0')).toBe('wsdl0.wsdl');
    expect(nameForImport('http://other.test/a/common.xsd?x=1')).toBe('common.xsd');
    expect(nameForImport('sub/types.xsd')).toBe('types.xsd');
    const extras = [picked('http://wcf.test/Service.svc?wsdl=wsdl0', `<wsdl:definitions ${W}/>`), picked('sub/types.xsd', `<xs:schema ${X}/>`), picked('http://other.test/a/common.xsd', `<xs:schema ${X}/>`)];
    const plan = planWsdlBundle({ content: main }, extras);
    expect(plan.rows).toEqual([{ location: 'sub/types.xsd', extra: 'types.xsd' }]);
    expect(plan.unused).toEqual([]);
    expect(matchRemoteExtras(plan.remote, extras)).toEqual(new Map([['http://wcf.test/Service.svc?wsdl=wsdl0', 'wsdl0.wsdl'], ['http://other.test/a/common.xsd', 'common.xsd']]));
    const out = await collectWsdlBundle({ text: main, extras, fetchText: async (u) => { throw new Error(`fetched ${u}`); } });
    expect(out.missing).toEqual([]);
    expect(out.remote).toEqual([]);
  });

  // WSDL-M5: one unreachable import (often a W3C/OASIS schema from an intranet) failed the whole URL import.
  it('skips well-known schema URLs (the server has copies) and keeps going past a failed import, which an added file can replace', async () => {
    const X = 'xmlns:xs="http://www.w3.org/2001/XMLSchema"';
    const main = `<wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" ${X}><wsdl:types><xs:schema>
      <xs:import namespace="http://www.w3.org/XML/1998/namespace" schemaLocation="https://www.w3.org/2001/xml.xsd"/>
      <xs:import namespace="http://schemas.xmlsoap.org/soap/encoding/" schemaLocation="http://schemas.xmlsoap.org/soap/encoding/"/>
      <xs:import schemaLocation="gone.xsd"/><xs:import schemaLocation="ok.xsd"/></xs:schema></wsdl:types></wsdl:definitions>`;
    const seen: string[] = [];
    const fetchText = async (u: string) => {
      seen.push(u);
      if (u.endsWith('gone.xsd')) throw new Error(`Could not load ${u} (HTTP 404)`);
      return u.endsWith('main.wsdl') ? main : `<xs:schema ${X}/>`;
    };
    const out = await collectWsdlBundle({ url: 'https://h.test/main.wsdl', fetchText });
    expect(seen).toEqual(['https://h.test/main.wsdl', 'https://h.test/gone.xsd', 'https://h.test/ok.xsd']);
    expect(out.files.map((f) => f.url)).toEqual(['https://h.test/main.wsdl', 'https://h.test/ok.xsd']);
    expect(out.failed).toEqual([{ location: 'https://h.test/gone.xsd', reason: 'Could not load https://h.test/gone.xsd (HTTP 404)' }]);

    const fixed = await collectWsdlBundle({ url: 'https://h.test/main.wsdl', fetchText, extras: [{ name: 'gone.xsd', content: `<xs:schema ${X}/>` }] });
    expect(fixed.failed).toEqual([]);
    expect(fixed.files.find((f) => f.name === 'gone.xsd')).toMatchObject({ url: 'https://h.test/gone.xsd' });
  });
});


describe('WSDL validate: pure helpers', () => {
  const S11 = 'http://schemas.xmlsoap.org/soap/envelope/';
  const S12 = 'http://www.w3.org/2003/05/soap-envelope';
  const env = (body: string, ns = S11, header = '') => `<soap:Envelope xmlns:soap="${ns}" xmlns:q="urn:quote">\n${header}  <soap:Body>\n${body}\n  </soap:Body>\n</soap:Envelope>`;
  const op = { soapVersion: '1.1' as const, use: 'literal' as const, soapAction: 'urn:quote#GetQuote', inputElement: { ns: 'urn:quote', local: 'GetQuote' } };
  const good = env('    <q:GetQuote><q:symbol>ACME</q:symbol></q:GetQuote>');

  // R4-SOAP-SEND-XML: the Valid chip stayed green on a body edited into broken XML, and Send said nothing.
  it('a body edited after the check is Not checked, and a malformed body is named before sending', () => {
    const t = { status: 'ready' as const, result: { valid: true, issues: [] } as any, bodyAtRun: good, open: false, running: false };
    expect(chipOf(t, good)).toEqual({ tone: 'success', text: 'Valid' });
    expect(chipOf(t, good.replace('</q:symbol>', '</q:symbl>'))).toEqual({ tone: 'neutral', text: 'Not checked · edited' });
    expect(xmlWellFormedProblem(good)).toBeNull();
    expect(xmlWellFormedProblem(good.replace('</q:symbol>', '</q:symbl>'))).toMatch(/\S/);
    expect(xmlWellFormedProblem('{{body}}')).toBeNull(); // not XML at all: nothing to say
  });

  it('[UX-J10] "Not checked" says why', () => {
    const t = (patch: any) => ({ bodyAtRun: good, open: false, running: false, status: 'ready' as const, ...patch });
    expect(chipOf(t({ status: 'loadfail' }))?.text).toBe('Not checked · could not load');
    expect(chipOf(t({ status: 'encoded' }))?.text).toBe('Not checked · SOAP encoding');
    expect(chipOf(t({ result: { notChecked: true, issues: [{ code: 'not-in-wsdl' }] } }), good)?.text).toBe('Not checked · not in WSDL');
  });

  it('scans elements with line, column, resolved namespace and nesting', () => {
    const els = scanElements('<a xmlns="urn:d" xmlns:p="urn:p">\n  <p:b x="1"/><!-- <c> -->\n  <![CDATA[<z>]]><d>t</d></a>');
    expect(els.map((e) => [e.local, e.ns, e.line, e.depth])).toEqual([['a', 'urn:d', 1, 0], ['b', 'urn:p', 2, 1], ['d', 'urn:d', 3, 1]]);
    expect(els[1].col).toBe(3);
    expect(els[0].end).toBeGreaterThan(els[2].end - 1);
  });

  it('accepts a well-shaped SOAP 1.1 envelope and slices the payload with its line', () => {
    const r = checkSoap(good, op, []);
    expect(r.issues).toEqual([]);
    expect(r.payload).toMatchObject({ local: 'GetQuote', ns: 'urn:quote', startLine: 3 });
  });

  it('flags the wrong envelope namespace for the port SOAP version', () => {
    const r = checkSoap(env('<q:GetQuote/>', S12), op, []);
    expect(r.fatal).toBe(true);
    expect(r.issues[0]).toMatchObject({ severity: 'error', code: 'envelope', line: 1 });
    expect(r.issues[0].message).toContain(S11);
  });

  it('flags a Body with no or several children and a Header after the Body', () => {
    expect(checkSoap(env(''), op, []).issues[0]).toMatchObject({ code: 'envelope' });
    expect(checkSoap(env('<q:GetQuote/><q:GetQuote/>'), op, []).issues[0]).toMatchObject({ code: 'envelope' });
    const late = '<soap:Envelope xmlns:soap="' + S11 + '"><soap:Body><q:GetQuote xmlns:q="urn:quote"/></soap:Body><soap:Header/></soap:Envelope>';
    expect(checkSoap(late, op, []).issues[0]).toMatchObject({ code: 'envelope' });
  });

  it('reports the operation element mismatch with expected and found; the payload still goes to the schema step (WSDL-M6)', () => {
    const r = checkSoap(env('<GetQuote/>'), op, []);
    expect(r.fatal).toBe(false);
    expect(r.payload).toMatchObject({ local: 'GetQuote', ns: '' });
    expect(r.issues[0]).toMatchObject({ code: 'operation-mismatch', message: 'Expected {urn:quote}GetQuote, found GetQuote with no namespace', expected: '{urn:quote}GetQuote', found: 'GetQuote' });
  });

  // WSDL-M7: an operation whose input message has no parts sends an empty Body; that was an error.
  it('an empty Body is valid when the operation has no body parts, any child is then the error; unknown = warning', () => {
    const none = { ...op, inputElement: null, bodyParts: 0 };
    expect(checkSoap(env(''), none, []).issues).toEqual([]);
    const child = checkSoap(env('<q:GetQuote/>'), none, []);
    expect(child.issues[0]).toMatchObject({ severity: 'error', code: 'envelope', line: 3 });
    expect(child.issues[0].message).toContain('empty Body');
    expect(checkSoap(env(''), { ...op, inputElement: null, bodyParts: null }, []).issues[0]).toMatchObject({ severity: 'warning', code: 'envelope' });
    expect(checkSoap(env(''), { ...op, bodyParts: 1 }, []).issues[0]).toMatchObject({ severity: 'error', code: 'envelope' });
  });

  it('decodes entity and character references in namespace declarations (m3)', () => {
    const x = '<soap:Envelope xmlns:soap="' + S11 + '"><soap:Body><q:GetQuote xmlns:q="urn:x?a=1&amp;b=&#34;2&#x22;"/></soap:Body></soap:Envelope>';
    const r = checkSoap(x, { ...op, inputElement: { ns: 'urn:x?a=1&b="2"', local: 'GetQuote' } }, []);
    expect(r.issues).toEqual([]);
    expect(buildXsdDocument(x, r.payload!)).toContain('xmlns:q="urn:x?a=1&amp;b=&#34;2&#x22;"');
  });

  it('m2: text in Envelope/Body is an error; a SOAP 1.1 trailer after Body a warning (1.2: error); several parts or a bare typed part are not validatable', () => {
    const t1 = checkSoap('<soap:Envelope xmlns:soap="' + S11 + '">junk<soap:Body><q:GetQuote xmlns:q="urn:quote"/></soap:Body></soap:Envelope>', op, []);
    expect(t1.issues[0]).toMatchObject({ severity: 'error', code: 'envelope' });
    expect(t1.issues[0].message).toContain('text');
    const t2 = checkSoap(env('stray <q:GetQuote/>'), op, []);
    expect(t2.issues[0]).toMatchObject({ severity: 'error', code: 'envelope' });
    const trailer = (ns: string) => '<soap:Envelope xmlns:soap="' + ns + '"><soap:Body><q:GetQuote xmlns:q="urn:quote"/></soap:Body><x:T xmlns:x="urn:x"/></soap:Envelope>';
    const w11 = checkSoap(trailer(S11), op, []);
    expect(w11.fatal).toBe(false);
    expect(w11.issues[0]).toMatchObject({ severity: 'warning', code: 'envelope' });
    expect(checkSoap(trailer(S12), { ...op, soapVersion: '1.2' }, []).issues[0]).toMatchObject({ severity: 'error', code: 'envelope' });
    const two = checkSoap(env('<q:A/><q:B/>'), { ...op, inputElement: { ns: 'urn:quote', local: 'A' }, bodyParts: 2 }, []);
    expect(two.fatal).toBe(true);
    expect(two.issues.map((i) => [i.severity, i.code])).toEqual([['info', 'not-validatable']]);
    const bare = checkSoap(env('<q:x>1</q:x>'), { ...op, inputElement: { ns: '', local: 'order' }, bare: true }, []);
    expect(bare.issues.map((i) => [i.severity, i.code])).toEqual([['info', 'not-validatable']]);
    expect(bare.fatal).toBe(true);
    expect(bare.issues[0].message).toMatch(/WSDL 1\.1 §3\.5.*WS-I.*R2204/);
  });

  it('N8: an operation the import marked unvalidatable reports why (info), after the envelope and element checks', () => {
    const why = 'The schema declares {urn:quote}GetQuote with another shape';
    const r = checkSoap(good, { ...op, unvalidatable: why }, []);
    expect(r.fatal).toBe(true);
    expect(r.issues).toEqual([{ severity: 'info', code: 'not-validatable', message: why }]);
    // another element is still the operation mismatch
    expect(checkSoap(env('<q:Other/>'), { ...op, unvalidatable: why }, []).issues[0]).toMatchObject({ code: 'operation-mismatch' });
  });

  it('warns about a SOAPAction or Content-Type that does not fit the port', () => {
    const r = checkSoap(good, op, [{ key: 'SOAPAction', value: '"urn:quote#Other"' }, { key: 'Content-Type', value: 'application/json' }]);
    expect(r.fatal).toBe(false);
    expect(r.issues.map((i) => [i.severity, i.code])).toEqual([['warning', 'header'], ['warning', 'header']]);
    expect(checkSoap(good, op, [{ key: 'soapaction', value: '"urn:quote#GetQuote"' }, { key: 'content-type', value: 'text/xml; charset=utf-8' }]).issues).toEqual([]);
    const v12 = { ...op, soapVersion: '1.2' as const };
    const ok12 = checkSoap(env('<q:GetQuote/>', S12), v12, [{ key: 'Content-Type', value: 'application/soap+xml; charset=utf-8; action="urn:quote#GetQuote"' }]);
    expect(ok12.issues).toEqual([]);
  });

  it('builds the XSD document so libxml lines equal editor lines, keeping in-scope prefixes', () => {
    const r = checkSoap(good, op, []);
    const doc = buildXsdDocument(good, r.payload!);
    expect(doc.startsWith('\n\n<q:GetQuote')).toBe(true);
    expect(doc.split('\n')).toHaveLength(3);
    expect(doc).toContain('xmlns:q="urn:quote"');
    expect(doc).not.toContain('soap:Body');
  });

  it('parses libxml schema messages into line, found and expected', () => {
    const out = parseLibxmlErrors([
      "file_0.xml:5: element qty: Schemas validity error : Element '{urn:quote}qty': This element is not expected. Expected is ( {urn:quote}symbol ).",
      "file_0.xml:6: element symbol: Schemas validity error : Element '{urn:quote}symbol': [facet 'enumeration'] The value 'Z' is not an element of the set {'A', 'B'}.",
      "file_0.xml:7: element a: Schemas validity error : Element '{urn:quote}a': 'x' is not a valid value of the atomic type 'xs:int'.",
      'weird output without a location',
    ].map((rawMessage) => ({ rawMessage })));
    // No element scan: no prefix in scope, so the local name (UX P2-7).
    expect(out[0]).toMatchObject({ severity: 'error', code: 'xsd', line: 5, found: 'qty', expected: 'symbol' });
    expect(out[1]).toMatchObject({ line: 6, found: 'Z', expected: 'A, B' });
    expect(out[2]).toMatchObject({ line: 7, found: 'x', expected: 'xs:int' });
    expect(out[3]).toMatchObject({ code: 'xsd', message: 'weird output without a location' });
    expect(out[3].line).toBeUndefined();
  });

  it('UX P2-7: messages are plain words with the prefixed name, not raw libxml text with {ns}local', () => {
    const xml = '<q:GetQuote xmlns:q="urn:quote">\n<q:currency>GBP</q:currency>\n<q:qty>1</q:qty>\n<q:n>x</q:n>\n</q:GetQuote>';
    const out = parseLibxmlErrors([
      "p.xml:2: element currency: Schemas validity error : Element '{urn:quote}currency': [facet 'enumeration'] The value 'GBP' is not an element of the set {'USD', 'EUR'}.",
      "p.xml:3: element qty: Schemas validity error : Element '{urn:quote}qty': This element is not expected. Expected is one of ( {urn:quote}symbol, {urn:quote}asOf ).",
      "p.xml:4: element n: Schemas validity error : Element '{urn:quote}n': 'x' is not a valid value of the atomic type 'xs:int'.",
      "p.xml:5: element GetQuote: Schemas validity error : Element '{urn:quote}GetQuote': Missing child element(s). Expected is ( {urn:quote}symbol ).",
    ].map((rawMessage) => ({ rawMessage })), scanElements(xml), xml);
    expect(out[0]).toMatchObject({ message: "Value 'GBP' is not allowed for q:currency (allowed: USD, EUR)", found: 'GBP', expected: 'USD, EUR' });
    expect(out[1]).toMatchObject({ message: 'A required element is missing before q:qty (expected one of: q:symbol, q:asOf)', found: 'q:qty', expected: 'q:symbol, q:asOf' });
    expect(out[2]).toMatchObject({ message: "'x' is not a valid xs:int for q:n", found: 'x', expected: 'xs:int' });
    expect(out[3]).toMatchObject({ message: 'q:GetQuote is missing a required child (expected: q:symbol)', expected: 'q:symbol' });
    for (const i of out) expect(i.message).not.toContain('{urn:quote}');
  });

  it('words facet violations as a plain expected / found (m12)', () => {
    const m = (f: string) => parseLibxmlErrors([{ rawMessage: `p.xml:3: element e: Schemas validity error : Element 'e': ${f}` }])[0];
    expect(m("[facet 'pattern'] The value 'ab' is not accepted by the pattern '[0-9]+'.")).toMatchObject({ found: 'ab', expected: 'a value matching the pattern [0-9]+' });
    expect(m("[facet 'maxLength'] The value has a length of '3'; this exceeds the allowed maximum length of '2'.")).toMatchObject({ found: 'length 3', expected: 'at most 2 characters' });
    expect(m("[facet 'minLength'] The value has a length of '1'; this underruns the allowed minimum length of '3'.")).toMatchObject({ found: 'length 1', expected: 'at least 3 characters' });
    expect(m("[facet 'length'] The value has a length of '3'; this differs from the allowed length of '2'.")).toMatchObject({ found: 'length 3', expected: 'exactly 2 characters' });
    // N14: the attribute form quotes the value
    const a = parseLibxmlErrors([{ rawMessage: "p.xml:3: Schemas validity error : Element 'e', attribute 'code': [facet 'maxLength'] The value 'abcdef' has a length of '6'; this exceeds the allowed maximum length of '3'." }])[0];
    expect(a).toMatchObject({ found: 'length 6 (abcdef)', expected: 'at most 3 characters' });
    expect(m("[facet 'minInclusive'] The value '0' is less than the minimum value allowed ('1').")).toMatchObject({ found: '0', expected: '≥ 1' });
    expect(m("[facet 'maxInclusive'] The value '9' is greater than the maximum value allowed ('5').")).toMatchObject({ found: '9', expected: '≤ 5' });
    expect(m("[facet 'minExclusive'] The value '1' must be greater than '1'.")).toMatchObject({ found: '1', expected: '> 1' });
    expect(m("[facet 'maxExclusive'] The value '5' must be less than '5'.")).toMatchObject({ found: '5', expected: '< 5' });
    expect(m("[facet 'totalDigits'] The value '123' has more digits than are allowed ('2').")).toMatchObject({ found: '123', expected: 'at most 2 digits' });
    expect(m("[facet 'fractionDigits'] The value '1.23' has more fractional digits than are allowed ('1').")).toMatchObject({ found: '1.23', expected: 'at most 1 fraction digit(s)' });
  });

  // WSDL-m10: any "<!DOCTYPE" in the body (in a comment, in CDATA) was blanked and warned about; xmllint failing to
  // parse the payload was reported as "Validator failed to load".
  it('blanks a DOCTYPE only in the prolog, keeping lines; comments and CDATA are left alone (m10)', () => {
    const real = '<?xml version="1.0"?>\n<!-- note -->\n<!DOCTYPE e [\n<!ENTITY x "y">\n]>\n<e/>';
    const out = blankPrologDoctype(real)!;
    expect(out.split('\n')).toHaveLength(6);
    expect(out).not.toContain('ENTITY');
    expect(out.endsWith('\n<e/>')).toBe(true);
    expect(blankPrologDoctype('<!-- <!DOCTYPE x> -->\n<e><![CDATA[<!DOCTYPE html>]]></e>')).toBeNull();
    expect(blankPrologDoctype('<e/>')).toBeNull();
  });

  it('N5: comments and PIs inside the internal subset (with quotes, ] and >) do not end the DOCTYPE early or late', () => {
    const t = `<?xml version="1.0"?>\n<!DOCTYPE r [\n<!-- it's ]> -->\n<?pi "]>" ?>\n<!ELEMENT r ANY>\n]>\n<r a="1"/>`;
    const out = blankPrologDoctype(t)!;
    expect(out.split('\n')).toHaveLength(7);
    expect(out.replace(/\s+/g, ' ')).toBe('<?xml version="1.0"?> <r a="1"/>');
  });

  it('maps xmllint exits: schema compile failure, payload parser error, anything else (m10)', () => {
    expect(classifyXmllintExit(1, "payload.xml:4: parser error : Opening and ending tag mismatch: a line 4 and b\n")).toEqual({ parseError: { line: 4, message: 'Opening and ending tag mismatch: a line 4 and b' } });
    expect(classifyXmllintExit(5, "root.xsd:1: element import: Schemas parser error : bad\nWXS schema root.xsd failed to compile\n")).toEqual({ schemaError: 'root.xsd:1: element import: Schemas parser error : bad' });
    expect(classifyXmllintExit(9, 'out of memory')).toEqual({ failure: 'out of memory' });
  });

  it('m11: a date/time value valid once trimmed is a whitespace warning; an MTOM xop:Include in binary content is a note', () => {
    const out = parseLibxmlErrors([
      "p.xml:2: element d: Schemas validity error : Element 'd': ' 2026-12-10 ' is not a valid value of the atomic type 'xs:date'.",
      "p.xml:3: element t: Schemas validity error : Element 't': ' 2026-13-10 x' is not a valid value of the atomic type 'xs:date'.",
      "p.xml:4: element f: Schemas validity error : Element 'f': Element content is not allowed, because the type definition is simple.",
    ].map((rawMessage) => ({ rawMessage })), scanElements('<r>\n<d> 2026-12-10 </d>\n<t> 2026-13-10 x</t>\n<f><xop:Include xmlns:xop="http://www.w3.org/2004/08/xop/include" href="cid:1"/></f></r>'));
    expect(out[0]).toMatchObject({ severity: 'warning', line: 2 });
    expect(out[0].message).toContain('whitespace');
    expect(out[1]).toMatchObject({ severity: 'error', line: 3 });
    expect(out[2]).toMatchObject({ severity: 'info', line: 4 });
    expect(out[2].message).toContain('xop:Include');
    // a value with a newline in it continues the message on the next stderr lines
    expect(splitXmllintErrors("p.xml:3: Schemas validity error : Element 't': '\n2026-12-10T10:00:00Z\n' is not a valid value of the atomic type 'xs:dateTime'.\np.xml fails to validate\n"))
      .toEqual([{ rawMessage: "p.xml:3: Schemas validity error : Element 't': '\n2026-12-10T10:00:00Z\n' is not a valid value of the atomic type 'xs:dateTime'." }]);
  });

  // WSDL-m1: libxml gives the line where a start tag ENDS; same-named siblings on one line all got the first one's column.
  it('m1: maps libxml lines to the element start (multi-line start tags) and tells same-named siblings on one line apart', () => {
    const xml = '<r>\n<a\n  x="1"\n  y="2">5</a><a>q</a><a>z</a>\n</r>';
    const out = parseLibxmlErrors([
      "p.xml:4: Schemas validity error : Element 'a', attribute 'x': The attribute 'x' is not allowed.",
      "p.xml:4: Schemas validity error : Element 'a': 'q' is not a valid value of the atomic type 'xs:int'.",
      "p.xml:4: Schemas validity error : Element 'a': 'z' is not a valid value of the atomic type 'xs:int'.",
    ].map((rawMessage) => ({ rawMessage })), scanElements(xml), xml);
    expect(out.map((i) => [i.line, i.column])).toEqual([[2, 1], [4, 14], [4, 22]]);
  });

  it('m1: columns of lines changed by {{variable}} substitution map back to the raw text', () => {
    const raw = '<a>\n  <b>{{host}}</b><c>{{x}}</c>\n</a>';
    const { text: resolved, spans } = substituteWithMap(raw, (t) => t.replace('{{host}}', 'example.org'));
    expect(resolved).toBe('<a>\n  <b>example.org</b><c>{{x}}</c>\n</a>');
    const out = remapToRaw([
      { severity: 'error', code: 'xsd', message: 'm', line: 2, column: 21, token: 'c' },
      { severity: 'warning', code: 'unresolved-variable', message: 'v', line: 2, column: 24, token: '{{x}}' },
      { severity: 'error', code: 'xsd', message: 'n', line: 2, column: 3 },
    ], raw, resolved, spans);
    expect(out.map((i) => [i.line, i.column])).toEqual([[2, 18], [2, 21], [2, 3]]);
  });

  it('N4: positions map back through {{variable}} substitution by offset (multi-line values, same-named siblings, inside a value)', () => {
    const vars: Record<string, string> = { addr: 'l1\nl2\nl3', v: 'abcdef' };
    const resolve = (s: string) => s.replace(/\{\{(\w+)\}\}/g, (m, k) => vars[k] ?? m);
    const raw = '<a>\n  <b>{{addr}}</b>\n  <c>x</c><i>{{v}}</i><i>{{v}}</i>\n</a>';
    const { text, spans } = substituteWithMap(raw, resolve);
    expect(text).toBe(resolve(raw));
    const lines = text.split('\n');
    const at = (line: number, needle: string, nth = 0) => { let c = -1; for (let k = 0; k <= nth; k++) c = lines[line - 1].indexOf(needle, c + 1); return c + 1; };
    const out = remapToRaw([
      { severity: 'error', code: 'xsd', message: 'c', line: 5, column: at(5, '<c>'), token: 'c' },
      { severity: 'error', code: 'xsd', message: 'second i', line: 5, column: at(5, '<i>', 1), token: 'i' },
      { severity: 'error', code: 'xsd', message: 'inside addr', line: 3, column: 1 },
      { severity: 'error', code: 'xsd', message: 'line only', line: 6 },
    ], raw, text, spans);
    const rawLines = raw.split('\n');
    expect(out.map((i) => [i.line, i.column, i.token])).toEqual([
      [3, rawLines[2].indexOf('<c>') + 1, 'c'],
      [3, rawLines[2].lastIndexOf('<i>') + 1, 'i'],
      [2, rawLines[1].indexOf('{{addr}}') + 1, '{{addr}}'],
      [4, undefined, undefined],
    ]);
  });

  it('reads line and column out of browser XML parser errors', () => {
    expect(parseXmlParserError('error on line 6 at column 23: Opening and ending tag mismatch: symbol line 6 and symbl')).toMatchObject({ line: 6, column: 23 });
    expect(parseXmlParserError('Line Number 4, Column 9: mismatched tag')).toMatchObject({ line: 4, column: 9 });
    expect(parseXmlParserError('something else')).toMatchObject({ message: 'something else' });
  });

  it('EXPLORE-B5: a tag left without its ">" is reported where the tag starts, in plain words', () => {
    // The browser notices the unfinished </ns1:a only on the next line.
    const xml = '<Envelope>\n<Body>\n<ns1:Add>\n<ns1:x/>\n  <ns1:a>1</ns1:a\n  <ns1:b>2</ns1:b>\n</ns1:Add>\n</Body>\n</Envelope>';
    expect(parseXmlParserError('error on line 6 at column 3: Unexpected token inside closing tag', xml))
      .toMatchObject({ line: 5, column: 11, message: "The closing tag </ns1:a is missing its '>'" });
    const open = '<a>\n  <b x="1"\n  <c/>\n</a>';
    expect(parseXmlParserError('error on line 3 at column 3: attributes construct error', open))
      .toMatchObject({ line: 2, column: 3, message: "The tag <b is missing its '>'" });
    // A position that is not inside an unfinished tag keeps the browser's own location.
    expect(parseXmlParserError('error on line 2 at column 9: Opening and ending tag mismatch: b line 2 and c', '<a>\n  <b>1</c>\n</a>'))
      .toMatchObject({ line: 2, column: 9 });
  });

  it('EXPLORE-R2-SOAP: a parser message names elements as written (ns1:id), not as {namespace}ns1:id', () => {
    const msg = 'error on line 8 at column 18: Unexpected closing tag: {http://mock.local/calc}ns1:GetUser != {http://mock.local/calc}ns1:id';
    expect(parseXmlParserError(msg).message).toBe('Unexpected closing tag: ns1:GetUser != ns1:id');
  });

  it('EXPLORE-B5: a required element that is absent is reported as missing, not as the next element being unexpected', () => {
    const xml = '<q:GetUser xmlns:q="urn:u">\n  <q:email>a@b.c</q:email>\n</q:GetUser>';
    const [missing] = parseLibxmlErrors([{ rawMessage: "p.xml:2: element email: Schemas validity error : Element '{urn:u}email': This element is not expected. Expected is ( {urn:u}id )." }], scanElements(xml), xml);
    expect(missing).toMatchObject({ message: 'Required element q:id is missing (found q:email in its place)', line: 2, expected: 'q:id', found: 'q:email' });
    // When the expected element is there (wrong order), the element really is out of place.
    const swapped = '<q:GetUser xmlns:q="urn:u">\n  <q:email>a@b.c</q:email>\n  <q:id>1</q:id>\n</q:GetUser>';
    const [order] = parseLibxmlErrors([{ rawMessage: "p.xml:2: element email: Schemas validity error : Element '{urn:u}email': This element is not expected. Expected is ( {urn:u}id )." }], scanElements(swapped), swapped);
    expect(order.message).toBe('Element q:email is not expected here (expected: q:id)');
  });

  it('lists unresolved variables with position', () => {
    const out = unresolvedVarIssues('<a>\n  <b>{{ticker}}</b></a>');
    expect(out).toEqual([expect.objectContaining({ severity: 'warning', code: 'unresolved-variable', line: 2, column: 6, token: '{{ticker}}' })]);
  });
});

// ---------------------------------------------------------------------------
// Object to JSON (OBJ-TO-JSON): JS object/array literal -> JSON text, never evaluated.
// Spec: docs/plans/object-to-json-spec.md section 7 (U = conversion, E = errors, D = detection).
// ---------------------------------------------------------------------------
describe('objectToJson: conversion (U1-U24)', () => {
  const ok = (src: string, indent?: string) => {
    const r = objectToJson(src, indent);
    if (!r.ok) throw new Error(`expected ok, got ${r.error.msg} at ${r.error.line}:${r.error.col}`);
    return r;
  };
  const pretty = (json: string) => JSON.stringify(JSON.parse(json), null, 2);

  it('U1 quotes an unquoted key and reports nonJson', () => {
    const r = ok('{name:"itay"}');
    expect(r.text).toBe(pretty('{"name":"itay"}'));
    expect(r.text).toBe('{\n  "name": "itay"\n}');
    expect(r.nonJson).toBe(true);
    expect(r.stats.keys).toBe(1);
  });
  it('U2 three nested objects', () => {
    expect(ok('{a:{b:{c:1}}}').text).toBe(pretty('{"a":{"b":{"c":1}}}'));
  });
  it('U3 object, array, object, array, object, array, object', () => {
    expect(ok("{a:[{b:[{c:[1,2,{d:'x'}]}]}]}").text).toBe(pretty('{"a":[{"b":[{"c":[1,2,{"d":"x"}]}]}]}'));
  });
  it('U4 twelve levels deep', () => {
    expect(ok("{a:{b:{c:{d:{e:{f:{g:{h:[[[{i:'deep'}]]]}}}}}}}}").text)
      .toBe(pretty('{"a":{"b":{"c":{"d":{"e":{"f":{"g":{"h":[[[{"i":"deep"}]]]}}}}}}}}'));
  });
  it('U5 500 levels convert; 501 levels give "Nested more than 500 levels deep"', () => {
    const nest = (n: number) => '{a:'.repeat(n) + '1' + '}'.repeat(n);
    const r = ok(nest(500));
    expect(JSON.stringify(JSON.parse(r.text))).toBe('{"a":'.repeat(500) + '1' + '}'.repeat(500));
    const bad = objectToJson(nest(501));
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error.msg).toBe('Nested more than 500 levels deep');
    expect(objectToJson('['.repeat(501) + ']'.repeat(501)).ok).toBe(false);
    expect(objectToJson('['.repeat(500) + ']'.repeat(500)).ok).toBe(true);
  });
  it('U6 ten nested arrays', () => {
    const r = ok('[[[[[[[[[[1]]]]]]]]]]');
    expect(r.text).toBe(pretty('[[[[[[[[[[1]]]]]]]]]]'));
    expect(r.nonJson).toBe(false);
  });
  it('U7 trailing commas removed at each level', () => {
    const r = ok('[{a:1,},{b:[2,3,],},]');
    expect(r.text).toBe(pretty('[{"a":1},{"b":[2,3]}]'));
    expect(r.stats.commas).toBe(4);
  });
  it('U8 bare variables stay bare, quoted ones stay quoted, at depth 3', () => {
    const r = ok("{id: {{id}}, name: '{{name}}', nested: {list: [{{a}}, '{{b}}', {k: {{c}}}]}}");
    expect(r.text).toBe([
      '{',
      '  "id": {{id}},',
      '  "name": "{{name}}",',
      '  "nested": {',
      '    "list": [',
      '      {{a}},',
      '      "{{b}}",',
      '      {',
      '        "k": {{c}}',
      '      }',
      '    ]',
      '  }',
      '}',
    ].join('\n'));
  });
  it('U9 a {{variable}} key is quoted', () => {
    expect(ok('{{{key}}: 1}').text).toBe('{\n  "{{key}}": 1\n}');
  });
  it('U10 JSON with a bare {{var}} is ok and not nonJson', () => {
    const r = ok('{"id": {{id}}}');
    expect(r.nonJson).toBe(false);
    expect(r.text).toBe('{\n  "id": {{id}}\n}');
  });
  it('U11 comments are removed but do not make it nonJson', () => {
    const r = ok('// c\n{"a":1 /* x */}');
    expect(r.nonJson).toBe(false);
    expect(r.stats.comments).toBe(2);
    expect(r.text).toBe(pretty('{"a":1}'));
  });
  it('U12 escapes are decoded and re-escaped', () => {
    const r = ok("{a:'it\\'s', b:\"say \\\"hi\\\"\", c:'\\x41B\\u{1F600}', d:'tab\\there'}");
    expect(JSON.parse(r.text)).toEqual({ a: "it's", b: 'say "hi"', c: 'AB\u{1F600}', d: 'tab\there' });
    expect(r.text).toContain('"d": "tab\\there"');
  });
  it('U13 a line continuation inside a string is dropped', () => {
    expect(JSON.parse(ok("{a:'line1\\\nline2'}").text)).toEqual({ a: 'line1line2' });
  });
  it('U14 non-JSON numbers are normalised', () => {
    const r = ok('{a:.5, b:5., c:+1, d:1_000, e:0x0A, f:0o17, g:0b11, h:10n, i:-0}');
    expect(r.text).toBe('{\n  "a": 0.5,\n  "b": 5,\n  "c": 1,\n  "d": 1000,\n  "e": 10,\n  "f": 15,\n  "g": 3,\n  "h": 10,\n  "i": -0\n}');
  });
  it('U15 number text is kept exactly (no precision loss)', () => {
    const r = ok('{big:12345678901234567890, f:1.50, e:1E5}');
    expect(r.text).toBe('{\n  "big": 12345678901234567890,\n  "f": 1.50,\n  "e": 1E5\n}');
  });
  it('U16 undefined: property removed, array item null', () => {
    const r = ok('{a:undefined, b:[undefined, 1], c:{d:{e:undefined}}}');
    expect(r.text).toBe(pretty('{"b":[null,1],"c":{"d":{}}}'));
    expect(r.stats.undef).toBe(3);
  });
  it('U17 NaN and Infinity become null', () => {
    const r = ok('{a:NaN, b:[Infinity, -Infinity]}');
    expect(r.text).toBe(pretty('{"a":null,"b":[null,null]}'));
    expect(r.stats.nan).toBe(3);
  });
  it('U18 const / module.exports / export default prefixes and ; are removed', () => {
    expect(ok('const payload = {a:1};').text).toBe(pretty('{"a":1}'));
    expect(ok('let x={a:1}').text).toBe(pretty('{"a":1}'));
    expect(ok('module.exports = [1]').text).toBe(pretty('[1]'));
    expect(ok('export default {a:1}').text).toBe(pretty('{"a":1}'));
    expect(ok('const payload = {a:1};').stats.prefix).toBe(2);
  });
  it('U19 numeric keys', () => {
    expect(ok("{1:'a', 0x10:'b'}").text).toBe(pretty('{"1":"a","16":"b"}'));
  });
  it('U20 identifier keys, Unicode included', () => {
    expect(ok('{$id:1, _x:2, תז:3, ünï:4}').text).toBe(pretty('{"$id":1,"_x":2,"תז":3,"ünï":4}'));
  });
  it('U21 duplicate keys are kept in order', () => {
    expect(ok('{a:1, a:2}').text).toBe('{\n  "a": 1,\n  "a": 2\n}');
  });
  it('U22 empty objects and arrays stay inline', () => {
    expect(ok('{}').text).toBe('{}');
    expect(ok('[]').text).toBe('[]');
    expect(ok('{a:{}, b:[]}').text).toBe('{\n  "a": {},\n  "b": []\n}');
  });
  it('U23 indent with a tab or four spaces', () => {
    expect(ok('{a:{b:1}}', '\t').text).toBe('{\n\t"a": {\n\t\t"b": 1\n\t}\n}');
    expect(ok('{a:[1]}', '    ').text).toBe('{\n    "a": [\n        1\n    ]\n}');
  });
  it('U24 comment-like text inside strings is untouched', () => {
    const r = ok('{"a": "x // not a comment", "b": "/* nor this */"}');
    expect(JSON.parse(r.text)).toEqual({ a: 'x // not a comment', b: '/* nor this */' });
    expect(r.stats.comments).toBe(0);
    expect(r.nonJson).toBe(false);
  });
});

describe('objectToJson: deep mixes of objects, arrays, {{vars}}, quotes, comments and trailing commas', () => {
  const ok = (src: string) => {
    const r = objectToJson(src);
    if (!r.ok) throw new Error(`expected ok, got ${r.error.msg} at ${r.error.line}:${r.error.col}`);
    return r;
  };
  /** Builds a JS literal alternating object / array for `levels` levels, plus the equivalent value. */
  function build(levels: number) {
    let src = "'leaf'";
    let val: unknown = 'leaf';
    for (let k = levels - 1; k >= 0; k--) {
      if (k % 2 === 0) {
        src = `{ // level ${k}\n  k${k}: ${src}, 'q${k}': 'it\\'s {{v${k}}}', n${k}: {{n${k}}}, /* c${k} */ "d${k}": [${k}, 'x',], }`;
        val = { [`k${k}`]: val, [`q${k}`]: `it's {{v${k}}}`, [`n${k}`]: `__n${k}`, [`d${k}`]: [k, 'x'] };
      } else {
        src = `[ ${src}, {{a${k}}}, "s${k}", {e${k}: {{e${k}}},}, ]`;
        val = [val, `__a${k}`, `s${k}`, { [`e${k}`]: `__e${k}` }];
      }
    }
    return { src, val };
  }
  const unbare = (text: string) => JSON.parse(text.replace(/(?<!")\{\{(\w+)\}\}(?!")/g, '"__$1"'));

  for (const levels of [2, 4, 7, 12, 25, 60]) {
    it(`objects in arrays in objects in arrays: ${levels} levels`, () => {
      const { src, val } = build(levels);
      const r = ok(src);
      expect(r.nonJson).toBe(true);
      expect(unbare(r.text)).toEqual(val);
      // Bare variables stay bare and quoted ones keep their quotes.
      expect(r.text).toContain('"n0": {{n0}}');
      expect(r.text).toContain('"q0": "it\'s {{v0}}"');
      expect(r.text).toMatch(/\n\s+\{\{a1\}\},\n/);
      expect(r.stats.comments).toBe(Math.ceil(levels / 2) * 2);
    });
  }

  it('a hand-written order pasted from Node, 6 levels with every kind of JS syntax', () => {
    const src = `// Create order - pasted from a Node script
const order = {
  id: {{orderId}},
  customer: {
    name: '{{customerName}}',
    email: "{{email}}",
    address: {
      street: 'Herzl 12',
      geo: { lat: 32.08, lng: 34.78, },
    },
  },
  items: [
    { sku: 'A-100', qty: 2, tags: ['new', 'sale',], options: { color: 'red', sizes: [{ eu: 42, us: 9 }] } },
    { sku: 'B-200', qty: 1, discount: .15 },
  ],
  /* sent by the checkout */
  meta: { source: "web", retries: 0x0A, notes: undefined },
};`;
    const r = ok(src);
    expect(r.text).toContain('"id": {{orderId}}');
    expect(r.text).toContain('"name": "{{customerName}}"');
    expect(unbare(r.text)).toEqual({
      id: '__orderId',
      customer: { name: '{{customerName}}', email: '{{email}}', address: { street: 'Herzl 12', geo: { lat: 32.08, lng: 34.78 } } },
      items: [
        { sku: 'A-100', qty: 2, tags: ['new', 'sale'], options: { color: 'red', sizes: [{ eu: 42, us: 9 }] } },
        { sku: 'B-200', qty: 1, discount: 0.15 },
      ],
      meta: { source: 'web', retries: 10 },
    });
    expect(r.stats.undef).toBe(1);
    expect(r.stats.comments).toBe(2);
  });

  it('arrays of arrays of objects with variable keys and values, 9 levels', () => {
    const r = ok("[[{ {{k}}: [[{ x: [{ '{{y}}': {{z}}, }], }],], },],]");
    expect(r.text).toContain('"{{k}}": [');
    expect(r.text).toContain('"{{y}}": {{z}}');
    expect(unbare(r.text.replace('"{{k}}"', '"K"').replace('"{{y}}"', '"Y"'))).toEqual([[{ K: [[{ x: [{ Y: '__z' }] }]] }]]);
  });

  it('a 40-level object with a comment and trailing comma at every level', () => {
    let src = '1';
    for (let k = 0; k < 40; k++) src = `{ /* ${k} */ 'l${k}': ${src}, }`;
    const r = ok(src);
    expect(r.stats.comments).toBe(40);
    expect(r.stats.commas).toBe(40);
    expect(r.stats.quotes).toBe(40);
    let v: any = JSON.parse(r.text);
    for (let k = 39; k >= 0; k--) v = v[`l${k}`];
    expect(v).toBe(1);
  });

  it('the error inside a deep mix points at the exact line and column', () => {
    const r = objectToJson("{\n  a: [\n    { b: [ { c: 'x', }, ], },\n    { d: [ [ userId ] ] },\n  ],\n}");
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.nonJson).toBe(true);
      expect([r.error.line, r.error.col]).toEqual([4, 14]);
      expect(r.error.msg).toBe('"userId" is a JavaScript variable - write a value or {{userId}}');
    }
  });
});

describe('objectToJson: errors with exact line and column (E1-E15)', () => {
  const err = (src: string) => {
    const r = objectToJson(src);
    if (r.ok) throw new Error('expected an error for ' + src);
    return r.error;
  };
  const at = (src: string) => { const e = err(src); return [e.line, e.col]; };

  it('E1 a variable reference, with the {{var}} hint', () => {
    const e = err('{\n  user: {\n    id: 7,\n    name: userName,\n  }\n}');
    expect([e.line, e.col]).toEqual([4, 11]);
    expect(e.msg).toBe('"userName" is a JavaScript variable - write a value or {{userName}}');
  });
  it('E2 new Date()', () => {
    expect(at('{a: new Date()}')).toEqual([1, 5]);
    expect(err('{a: new Date()}').msg).toMatch(/new/);
  });
  it('E3 calls and member expressions', () => {
    expect(at('{a: f(1)}')).toEqual([1, 5]);
    expect(err('{a: f(1)}').msg).toMatch(/call/i);
    expect(at('{a: Math.max(1)}')).toEqual([1, 5]);
    expect(err('{a: Math.max(1)}').msg).toMatch(/expression/i);
  });
  it('E4 functions and methods', () => {
    expect(err('{a: () => 1}').msg).toMatch(/function/i);
    expect(err('{a: function(){}}').msg).toMatch(/function/i);
    expect(err('{a(){}}').msg).toMatch(/method/i);
    expect(err('{a: x => 1}').msg).toMatch(/function/i);
  });
  it('E5 operators and expressions', () => {
    expect(err('{a: 1 + 2}').msg).toMatch(/expression/i);
    expect(at('{a: 1 + 2}')).toEqual([1, 7]);
    expect(err('{a: b ? 1 : 2}').msg).toMatch(/expression/i);
  });
  it('E6 template literal', () => {
    expect(at('{a: `x`}')).toEqual([1, 5]);
    expect(err('{a: `x`}').msg).toMatch(/template/i);
  });
  it('E7 regex', () => {
    expect(err('{a: /x/}').msg).toMatch(/regular expression/i);
  });
  it('E8 spread, computed key, shorthand', () => {
    expect(err('{...b}').msg).toMatch(/spread/i);
    expect(err('{[k]: 1}').msg).toMatch(/computed/i);
    expect(err('{a}').msg).toMatch(/shorthand/i);
    expect(at('{a}')).toEqual([1, 2]);
  });
  it('E9 an empty array slot', () => {
    expect(at('[1,,2]')).toEqual([1, 4]);
    expect(err('[1,,2]').msg).toMatch(/empty array slot/i);
  });
  it('E10 leading zero and octal escape', () => {
    expect(err('{a: 07}').msg).toMatch(/start with 0/);
    expect(err("{a: '\\07'}").msg).toMatch(/octal/i);
  });
  it('E11 unterminated string or comment', () => {
    expect(err("{a: 'x}").msg).toMatch(/unterminated string/i);
    expect(at("{a: 'x}")).toEqual([1, 5]);
    expect(err('{a: 1 /* x}').msg).toMatch(/unclosed \/\* comment/i);
  });
  it('E12 a wrong closing bracket', () => {
    const e = err('{a: {b: [1, 2}');
    expect(e.msg).toBe('Expected "," or "]"');
    expect([e.line, e.col]).toEqual([1, 14]);
  });
  it('E13 a missing } or ] points at the opening bracket', () => {
    const e = err('{a: 1');
    expect([e.line, e.col]).toEqual([1, 1]);
    expect(e.msg).toMatch(/Missing "}"/);
    expect(at('{\n  a: [\n    1,\n')).toEqual([2, 6]);
  });
  it('E14 trailing text, or a body that does not start with { or [', () => {
    expect(err('{a:1} x').msg).toMatch(/after the closing bracket/);
    expect(at('{a:1} x')).toEqual([1, 7]);
    expect(err('hello').msg).toBe('The body must start with { or [');
    expect(err('{{payload}}').msg).toBe('The body must start with { or [');
  });
  it('E15 nothing is evaluated: alert is never called', () => {
    const spy = vi.fn();
    const prev = window.alert;
    window.alert = spy;
    try {
      const r = objectToJson('{a: alert(1)}');
      expect(r.ok).toBe(false);
      expect(spy).not.toHaveBeenCalled();
    } finally { window.alert = prev; }
  });
});

describe('objectToJson: indent taken from the body text (OBJ-TO-JSON-INDENT)', () => {
  it('2 spaces for a one-line or 2-space body, like Beautify', () => {
    expect(bodyIndent('{a:1}')).toBe('  ');
    expect(bodyIndent('{\n  a: {\n    b: 1\n  }\n}')).toBe('  ');
    expect(bodyIndent('')).toBe('  ');
  });
  it('keeps 4 spaces or tabs when the body already uses them', () => {
    expect(bodyIndent('{\n    a: {\n        b: 1\n    }\n}')).toBe('    ');
    expect(bodyIndent('{\n\ta: {\n\t\tb: 1\n\t}\n}')).toBe('\t');
    expect(bodyIndent('{\r\n    a: 1\r\n}')).toBe('    ');
  });
  it('lines inside a multi-line string or comment do not decide, the first indented line does', () => {
    expect(bodyIndent('{\n  a: 1, // x\n      b: 2\n}')).toBe('  ');
  });
});

describe('objectToJson: detection state (D1-D7)', () => {
  it('D1 empty', () => {
    expect(detectState('')).toBe('empty');
    expect(detectState('   ')).toBe('empty');
  });
  it('D2 JSON (bare {{var}} and comments allowed)', () => {
    expect(detectState('{"a":1}')).toBe('json');
    expect(detectState('{"a": {{x}}}')).toBe('json');
    expect(detectState('// c\n{"a":1}')).toBe('json');
  });
  it('D3 broken or half-typed JSON', () => {
    expect(detectState('{"a": tru}')).toBe('invalid');
    expect(detectState('{"a": 1,')).toBe('invalid');
  });
  it('D4 a convertible JS object', () => {
    for (const s of ['{a:1}', `{"a":'x'}`, '{"a":1,}', '[1,2,]', '{"a":undefined}']) expect(detectState(s), s).toBe('object');
  });
  it('D5 JS syntax before an unconvertible part', () => {
    for (const s of ['{a: userName}', '{a: 1, b: new Date()}', "{name: 'it"]) expect(detectState(s), s).toBe('objectErr');
  });
  it('D6 no JS syntax before the error', () => {
    expect(detectState('{"a": userName}')).toBe('invalid');
  });
  it('D7 over 256 KB: unchecked, the parser is not called', () => {
    const big = '[' + Array.from({ length: 12000 }, (_, k) => `{id:${k}, name:'user ${k}'}`).join(',') + ']';
    expect(big.length).toBeGreaterThan(256 * 1024);
    const parse = vi.fn((s: string): ObjectToJsonResult => objectToJson(s));
    expect(detectState(big, parse)).toBe('unchecked');
    expect(parse).not.toHaveBeenCalled();
    expect(detectState('{a:1}', parse)).toBe('object');
    expect(parse).toHaveBeenCalledTimes(1);
  });
});

describe('attached files (FILE-ATTACH)', () => {
  const sha256 = 'a'.repeat(64);
  const row = { key: 'f', value: 'a.txt', enabled: true, type: 'file' as const, fileId: 'local', sha256, size: 3, contentType: 'text/plain' };
  it('keeps the saved-file fields and drops the tab-only fileId', () => {
    const { fileId: _local, ...saved } = row;
    expect(cleanBody({ mode: 'form-data', formData: [row] }).formData).toEqual([saved]);
    expect(cleanBody({ mode: 'binary', binary: { filename: 'a.txt', fileId: 'local', sha256, size: 3 } })).toEqual({ mode: 'binary', binary: { filename: 'a.txt', sha256, size: 3 } });
  });
  it('keeps no binary file once another body type is saved', () => {
    expect(cleanBody({ mode: 'none', binary: { filename: 'a.txt', sha256 } })).toEqual({ mode: 'none' });
  });
});

describe('a reload during an upload (FILE-RELOAD)', () => {
  it('does not treat the file as saved until the server has it', async () => {
    useAuthStore.setState({ activeWorkspace: { _id: 'ws1' } as never });
    let finish: (v: unknown) => void = () => {};
    const put = vi.spyOn(api, 'put').mockReturnValue(new Promise((r) => { finish = r; }) as never);
    const ref = await attachFile(new File(['abc'], 'a.txt'), 0);
    const { local } = useFileStore.getState();
    useFileStore.setState({ local: {} }); // reload: the tab keeps the ref, the picked file is gone
    expect(savedHash(ref)).toBeUndefined();
    expect(hasFile(ref)).toBe(false);
    useFileStore.setState({ local });
    finish({ data: {} });
    await new Promise((r) => setTimeout(r));
    useFileStore.setState({ local: {} });
    expect(savedHash(ref)).toBe(ref.sha256);
    put.mockRestore();
  });
});

describe('sha256 without crypto.subtle (plain-HTTP origins)', () => {
  it('matches the platform digest around the block boundaries', async () => {
    for (const n of [0, 1, 55, 56, 63, 64, 65, 1000]) {
      const data = new Uint8Array(n).map((_, i) => (i * 31) & 0xff);
      const real = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data)), (b) => b.toString(16).padStart(2, '0')).join('');
      expect(sha256Js(data), String(n)).toBe(real);
    }
  });
});

describe('prepareRequest (RUNNER-PREP): one preparation for Send, runner and load test', () => {
  const ctx = (over: Partial<PrepareContext> = {}): PrepareContext => ({
    resolve: (t) => t.replace('{{h}}', 'api.test'),
    folders: [{ _id: 'f', auth: { type: 'bearer', bearer: { token: 'T' } } as any }],
    settings: { followRedirects: false, verifySsl: true, timeout: 5, sendCookies: true },
    cookiesForUrl: () => 'a=1',
    filePart: async () => ({}),
    binaryBody: async () => undefined,
    ...over,
  });

  it('adds params, cookies, inherited auth, JSON Content-Type, strips comments and applies the settings', async () => {
    const { payload } = await prepareRequest({
      method: 'POST', url: 'http://{{h}}/p', folderId: 'f', auth: { type: 'inherit' } as any,
      params: [{ key: 'q', value: 'x y', enabled: true }],
      headers: [{ key: 'X', value: '1', enabled: true }, { key: 'x', value: '2', enabled: true }],
      body: { mode: 'raw', raw: '{"u":"{{h}}" /* c */}' } as any,
    }, ctx());
    expect(payload).toMatchObject({
      url: 'http://api.test/p?q=x%20y', body: '{"u":"api.test" }', followRedirects: false, verifySsl: true, timeout: 5,
      headers: { X: '1, 2', Cookie: 'a=1', Authorization: 'Bearer T', 'Content-Type': 'application/json' },
    });
  });

  it('lets a pre-request script change headers and the body, and sends no cookie when the setting is off', async () => {
    const { payload } = await prepareRequest(
      { url: 'http://h/', headers: [{ key: 'Content-Type', value: 'text/plain', enabled: true }], body: { mode: 'raw', raw: 'a' } as any },
      ctx({ settings: {}, mods: { body: '{{h}}', headers: { 'content-type': 'text/x' } } }),
    );
    expect(payload.body).toBe('api.test');
    expect(payload.headers).toEqual({ 'content-type': 'text/x' });
  });
});

describe('file variables in a request (FILE-VARS): wire() fills, payload does not', () => {
  const file = (over: object = {}) => ({ type: 'file' as const, name: 'c.xml', size: 3, sha256: 'a'.repeat(64), contentType: 'application/xml', mode: 'base64' as const, ...over });
  const bytes: Record<string, Uint8Array> = {
    doc: new TextEncoder().encode('<a b="1">é&{{h}}</a>'),
    bom: new Uint8Array([0xef, 0xbb, 0xbf, 0x68, 0x69]),
    bin: new Uint8Array([0xff, 0xfe, 0x00, 0x80]),
  };
  const ctx = (files: Record<string, ReturnType<typeof file>>, over: Partial<PrepareContext> = {}): PrepareContext => ({
    resolve: (t) => t.replace('{{h}}', 'api.test'),
    folders: [], settings: {},
    filePart: async () => ({}), binaryBody: async () => undefined,
    files: () => new Map(Object.entries(files)),
    fileVarBytes: async (f) => bytes[f.name] ?? null,
    envName: 'prod',
    ...over,
  });
  const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));

  it('base64 and "as is" in a raw body, a header and the URL; the payload keeps {{name}}', async () => {
    const { payload, wire } = await prepareRequest({
      method: 'POST', url: 'http://{{h}}/p?f={{bin}}',
      headers: [{ key: 'X-Doc', value: 'v={{bin}}', enabled: true }],
      body: { mode: 'raw', rawLanguage: 'xml', raw: '<e><f>{{doc}}</f><g>{{bin}}</g>{{bom}}{{unknown}}</e>' } as any,
    }, ctx({ doc: file({ name: 'doc', mode: 'asis' }), bin: file({ name: 'bin' }), bom: file({ name: 'bom', mode: 'asis' }) }));
    expect(payload.body).toBe('<e><f>{{doc}}</f><g>{{bin}}</g>{{bom}}{{unknown}}</e>');
    expect(payload.url).toBe('http://api.test/p?f={{bin}}');
    const sent = await wire();
    // "as is" is exact: {{h}} inside the file is not filled in again; a BOM is dropped.
    expect(sent.body).toBe(`<e><f><a b="1">é&{{h}}</a></f><g>${b64(bytes.bin)}</g>hi{{unknown}}</e>`);
    expect(sent.headers).toMatchObject({ 'X-Doc': `v=${b64(bytes.bin)}` });
    expect(sent.url).toBe(`http://api.test/p?f=${b64(bytes.bin)}`);
    expect(payload.body).toContain('{{doc}}'); // untouched by wire()
    expect(sent.method).toBe('POST');
  });

  it('a request that names no file variable is sent as the payload itself', async () => {
    const { payload, wire } = await prepareRequest({ url: 'http://h/', body: { mode: 'raw', raw: '{{other}}' } as any }, ctx({ doc: file({ name: 'doc' }) }));
    expect(await wire()).toBe(payload);
    const none = await prepareRequest({ url: 'http://h/{{doc}}' }, { ...ctx({}), files: undefined });
    expect(await none.wire()).toBe(none.payload);
  });

  it('urlencoded: the name arrives percent-encoded and the value goes in encoded; form-data text rows are filled', async () => {
    const form = await prepareRequest({ url: 'http://h/', body: { mode: 'urlencoded', urlencoded: [{ key: 'a', value: '{{doc}}', enabled: true }, { key: 'b', value: 'x {{nope}}', enabled: true }] } as any }, ctx({ doc: file({ name: 'doc', mode: 'asis' }) }));
    expect(form.payload.body).toBe('a=%7B%7Bdoc%7D%7D&b=x+%7B%7Bnope%7D%7D');
    expect((await form.wire()).body).toBe(`a=${encodeURIComponent('<a b="1">é&{{h}}</a>')}&b=x+%7B%7Bnope%7D%7D`);
    const multi = await prepareRequest({ url: 'http://h/', body: { mode: 'form-data', formData: [{ key: 't', value: '{{bin}}', enabled: true, type: 'text' }] } as any }, ctx({ bin: file({ name: 'bin' }) }));
    expect((multi.payload.body as any).items[0].value).toBe('{{bin}}');
    expect((await multi.wire()).body).toEqual({ _isFormData: true, items: [{ type: 'text', key: 't', value: b64(bytes.bin) }] });
  });

  it('auth fields are not filled', async () => {
    const { wire } = await prepareRequest({ url: 'http://h/', auth: { type: 'bearer', bearer: { token: '{{bin}}' } } as any, headers: [{ key: 'X', value: '{{bin}}', enabled: true }] }, ctx({ bin: file({ name: 'bin' }) }));
    expect((await wire()).headers).toEqual({ X: b64(bytes.bin), Authorization: 'Bearer {{bin}}' });
  });

  it('Not sent: "as is" that is not UTF-8, a variable that is not set, a file that is gone, a body over 32 MB', async () => {
    const send = async (files: Record<string, ReturnType<typeof file>>, over: Partial<PrepareContext> = {}) =>
      (await prepareRequest({ url: 'http://h/', body: { mode: 'raw', rawLanguage: 'text', raw: '{{x}}' } as any }, ctx(files, over))).wire();
    await expect(send({ x: file({ name: 'bin', mode: 'asis' }) })).rejects.toMatchObject({ name: 'NotSentError', message: '{{x}} is not a text file. Switch it to base64.' });
    await expect(send({ x: file({ sha256: undefined }) })).rejects.toThrow('{{x}} is not set in prod. Choose an environment that has it.');
    await expect(send({ x: file({ sha256: undefined }) }, { envName: undefined })).rejects.toThrow('{{x}} is not set in Global (no environment chosen). Choose an environment that has it.');
    await expect(send({ x: file({ name: 'gone' }) })).rejects.toThrow('The file of {{x}} is no longer stored. Choose it again.');
    const big = new Uint8Array(25 * 1024 * 1024); // 25 MB of bytes is 33.3 MB of base64
    await expect(send({ x: file() }, { fileVarBytes: async () => big })).rejects.toThrow('The body is 33.3 MB after variables are filled in. A text body can be up to 32 MB.');
  });

  it('the byte cache is bounded at 64 MB: the least recently used file goes first', async () => {
    useAuthStore.setState({ activeWorkspace: { _id: 'wsCache' } as never });
    const size = 24 * 1024 * 1024;
    const get = vi.spyOn(api, 'get').mockImplementation(async () => ({ data: new Blob([new Uint8Array(size)]) }) as never);
    const ref = (c: string) => ({ sha256: c.repeat(64) });
    await fileBytes(ref('1')); await fileBytes(ref('2'));
    await fileBytes(ref('1')); // used again: 2 is now the oldest
    expect(get).toHaveBeenCalledTimes(2);
    await fileBytes(ref('3')); // 72 MB would be held: 2 goes
    const held = byteCacheKeys().filter((k) => k.startsWith('wsCache/'));
    expect(held).toEqual([`wsCache/${'1'.repeat(64)}`, `wsCache/${'3'.repeat(64)}`]);
    expect(held.length * size).toBeLessThanOrEqual(BYTE_CACHE_MAX);
    get.mockRestore();
  });
});

describe('file fields from variables and temporary files (FILE-VARS)', () => {
  it('a row or binary body that uses a variable is saved by name only', () => {
    const row = { key: 'f', value: 'old.txt', enabled: true, type: 'file' as const, var: 'contract', sha256: 'a'.repeat(64), size: 3, contentType: 'text/plain', fileId: 'x' };
    expect(cleanBody({ mode: 'form-data', formData: [row] }).formData).toEqual([{ key: 'f', value: '', enabled: true, type: 'file', var: 'contract' }]);
    expect(cleanBody({ mode: 'binary', binary: { var: 'temp.big', filename: 'x', sha256: 'a'.repeat(64) } })).toEqual({ mode: 'binary', binary: { var: 'temp.big' } });
  });

  it('a file the request cannot keep becomes a temporary variable: over 1 MB, or a sixth file', async () => {
    useFileStore.setState({ temp: {}, local: {} });
    const big = new File([new Uint8Array(1024 * 1024 + 1)], 'scan-big.pdf', { type: 'application/pdf' });
    expect(await attachFile(big, 0)).toEqual({ var: 'temp.scanBig' });
    expect(await attachFile(big, 0)).toEqual({ var: 'temp.scanBig' }); // the same file again: the same name
    expect(useFileStore.getState().temp['temp.scanBig'].file).toBe(big);
    const sixth = new File(['six'], 'six.txt', { type: 'text/plain' });
    expect(await attachFile(sixth, 5)).toEqual({ var: 'temp.six' });
    expect(useFileStore.getState().temp['temp.six'].mode).toBe('asis'); // text: as is
    expect(useFileStore.getState().local).toEqual({}); // nothing is uploaded
  });

  it('file parts and the binary body take the picked File itself; a missing one stops the Send with the reason', async () => {
    const file = new File(['abc'], 'a.bin', { type: 'application/x-a' });
    useFileStore.setState({ temp: { 'temp.a': { file, name: 'a.bin', size: 3, contentType: 'application/x-a', mode: 'base64' } }, local: {} });
    const part = await filePart('up', { value: '', var: 'temp.a' });
    expect(part).toEqual({ type: 'file', key: 'up', filename: 'a.bin', blob: file, var: 'temp.a' });
    expect(part.blob).toBe(file);
    const headers: Record<string, string> = {};
    const bin = await binaryBody({ mode: 'binary', binary: { var: 'temp.a' } }, headers);
    expect(bin).toMatchObject({ _isBinary: true, filename: 'a.bin', contentType: 'application/x-a', var: 'temp.a' });
    expect(bin!.blob).toBe(file);
    expect(headers['Content-Type']).toBe('application/x-a');
    expect(fileProblem({ mode: 'binary', binary: { var: 'temp.a' } })).toBeNull();

    const closed = '{{temp.gone}} was a temporary file of a window that was closed or reloaded. Choose the file again.';
    expect(fileProblem({ mode: 'form-data', formData: [{ key: 'up', value: '', enabled: true, type: 'file', var: 'temp.gone' }] })).toBe(closed);
    await expect(filePart('up', { value: '', var: 'temp.gone' })).rejects.toMatchObject({ name: 'FileMissingError', message: closed });
    expect(fileProblem({ mode: 'binary', binary: { var: 'contract' } })).toBe('The file for “binary body” comes from {{contract}}, which is not set in Global (no environment chosen).');
    // A row that is off, or has no key, is not sent and stops nothing.
    expect(fileProblem({ mode: 'form-data', formData: [{ key: 'up', value: '', enabled: false, type: 'file', var: 'temp.gone' }] })).toBeNull();
    useFileStore.setState({ temp: {} });
  });
});

describe('path variables (EXPORT-SETTINGS)', () => {
  it('are saved with the request and fill the :name segments of the path only', async () => {
    const settings = { pathVariables: [{ key: 'id', value: '42' }, { key: 'empty', value: '' }] };
    expect(cleanSettings({ settings })).toEqual(settings);
    const { payload } = await prepareRequest(
      { url: 'http://h:80/u/:id/:empty?x=:id', settings },
      { resolve: (t) => t, folders: [], settings: {}, filePart: async () => ({}), binaryBody: async () => undefined },
    );
    expect(payload.url).toBe('http://h:80/u/42/:empty?x=:id');
  });
});

describe('Encode URL (ENCODE-URL)', () => {
  const send = async (url: string, global?: boolean) => (await prepareRequest(
    { url },
    { resolve: (t) => t, folders: [], settings: { encodeUrl: global }, filePart: async () => ({}), binaryBody: async () => undefined },
  )).payload.url;

  it('is on by default, keeps %XX and delimiters, and follows the global setting', async () => {
    const raw = 'http://h.test:80/a b/%20/{{x}}?q=é&r=100%#f';
    const encoded = 'http://h.test:80/a%20b/%20/{{x}}?q=%C3%A9&r=100%25#f';
    expect(await send(raw)).toBe(encoded);
    expect(await send(raw, false)).toBe(raw);
    expect(await send(raw, true)).toBe(encoded);
  });
});

describe('Proxy scope', () => {
  const lp = (domains?: string) => ({ url: 'http://127.0.0.1:8080', domains });
  const sent = async (url: string, domains?: string) => (await prepareRequest(
    { url },
    { resolve: (t) => t, folders: [], settings: {}, localProxy: lp(domains), filePart: async () => ({}), binaryBody: async () => undefined },
  )).payload.localProxy;

  it('is used for every request unless limited to domains, and then only for the listed ones', async () => {
    expect(await sent('http://a.example.com/x')).toBeTruthy();
    expect(await sent('http://a.example.com/x', 'a.example.com')).toBeTruthy();
    expect(await sent('http://b.example.com/x', '*.example.com, other.org')).toBeTruthy();
    expect(await sent('http://example.org/x', 'a.example.com')).toBeUndefined();
    expect(await sent('http://example.org/x', '')).toBeUndefined();
  });
});

describe('EXPLORE-R2-PARAMS: Params follow the URL typed', () => {
  const row = (key: string, value: string, enabled = true, description = '') => ({ key, value, enabled, description });
  it('a URL without a query leaves only the unchecked rows (an enabled row the URL lost is gone)', async () => {
    const { paramsForUrl } = await import('./urlParams');
    expect(paramsForUrl('http://h/soap', [row('ms', '8000'), row('debug', '1', false)])).toEqual([row('debug', '1', false)]);
  });
  it('keeps descriptions of the rows still in the URL, and the unchecked rows', async () => {
    const { paramsForUrl } = await import('./urlParams');
    expect(paramsForUrl('http://h/p?phone=1&x=2', [row('phone', '0', true, 'Customer phone'), row('off', 'y', false)]))
      .toEqual([row('phone', '1', true, 'Customer phone'), row('x', '2'), row('off', 'y', false)]);
  });
});

describe('EXPLORE-R3-BADHOST', () => {
  it('an address the parser refuses is an invalid request, not a network error', async () => {
    const { normalizeRequestUrl } = await import('../transport/url');
    expect(() => normalizeRequestUrl('http://exa mple')).toThrow(expect.objectContaining({ code: 'INVALID_URL' }));
    expect(normalizeRequestUrl('api.example.com/x')).toBe('http://api.example.com/x');
  });
});

// DESCRIPTIONS (docs/plans/descriptions-spec.md): the one safe Markdown renderer of descriptions, saved with the request.
describe('descriptions: the safe Markdown renderer', () => {
  const html = (md: string) => renderDescription(md);
  const dom = (md: string) => { const d = document.createElement('div'); d.innerHTML = html(md); return d; };

  it('is saved with the request as typed', () => {
    expect(toRequestPayload({ name: 'r', description: '# T\n{{token}}' }).description).toBe('# T\n{{token}}');
  });

  it('draws headings, bold, italic, lists, inline code, code blocks and line breaks', () => {
    const d = dom('# Orders API\nCreate **orders** and *read* them.\nSecond line\n\n## Steps\n1. Pick `dev`\n2. Fill in\n\n- a\n- b\n\n```\n{ "id": 1 }\n```\n\n##### Small');
    expect(d.querySelector('h1')!.textContent).toBe('Orders API');
    expect(d.querySelector('h2')!.textContent).toBe('Steps');
    expect(d.querySelector('h4')!.textContent).toBe('Small'); // ##### and ###### are drawn as the fourth size
    expect(d.querySelector('strong')!.textContent).toBe('orders');
    expect(d.querySelector('em')!.textContent).toBe('read');
    expect(d.querySelector('p')!.innerHTML).toContain('<br>');
    expect([...d.querySelectorAll('ol li')].map((li) => li.textContent)).toEqual(['Pick dev', 'Fill in']);
    expect(d.querySelector('ol code')!.textContent).toBe('dev');
    expect([...d.querySelectorAll('ul li')].map((li) => li.textContent)).toEqual(['a', 'b']);
    expect(d.querySelector('pre code')!.textContent).toBe('{ "id": 1 }');
  });

  it('keeps snake_case words, {{variables}} and the text inside code as typed', () => {
    const d = dom('Use user_id and {{baseUrl}}/orders with `**not bold**`');
    expect(d.querySelector('em, strong')).toBeNull();
    expect(d.textContent).toBe('Use user_id and {{baseUrl}}/orders with **not bold**');
  });

  it('draws GFM tables with a header row and alignment', () => {
    const d = dom('| Code | Meaning | Count |\n|:-----|:-------:|------:|\n| 201 | **Created** | 3 |\n| 4\\|5 | Bad | 0 |');
    expect([...d.querySelectorAll('thead th')].map((th) => th.textContent)).toEqual(['Code', 'Meaning', 'Count']);
    expect([...d.querySelectorAll('thead th')].map((th) => th.className)).toEqual(['al-left', 'al-center', 'al-right']);
    expect(d.querySelectorAll('tbody tr')).toHaveLength(2);
    expect(d.querySelector('tbody td strong')!.textContent).toBe('Created');
    expect(d.querySelectorAll('tbody tr')[1].querySelector('td')!.textContent).toBe('4|5');
    // A bar in a sentence is not a table.
    expect(dom('a | b').querySelector('table')).toBeNull();
  });

  it('links only http, https and mailto, always in a new tab without the opener or referrer', () => {
    const d = dom('[docs](https://acme.test/a_b?x=1&y=2) [mail](mailto:team@acme.test) [plain](http://acme.test)');
    const links = [...d.querySelectorAll('a')];
    expect(links.map((a) => a.getAttribute('href'))).toEqual(['https://acme.test/a_b?x=1&y=2', 'mailto:team@acme.test', 'http://acme.test']);
    for (const a of links) {
      expect(a.getAttribute('target')).toBe('_blank');
      expect(a.getAttribute('rel')).toBe('noopener noreferrer nofollow');
    }
  });

  it('shows javascript:, data: and other schemes as plain text, never as a link', () => {
    for (const url of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', ' javascript:alert(1)', 'data:text/html;base64,PHNjcmlwdD4=', 'vbscript:x', 'file:///etc/passwd', '&#106;avascript:alert(1)', '//evil.test']) {
      const d = dom(`[click](${url})`);
      expect(d.querySelector('a')).toBeNull();
      expect(d.textContent).toBe('click');
    }
  });

  it('shows raw HTML as text and never runs it', () => {
    for (const payload of ['<script>alert(1)</script>', '<img src=x onerror=alert(1)>', '<a href="javascript:alert(1)">x</a>', '<iframe src="https://evil.test"></iframe>', '<svg onload=alert(1)>', '<style>body{display:none}</style>', '"><b onmouseover=alert(1)>x</b>']) {
      const d = dom(payload);
      expect(d.querySelector('script, img, iframe, svg, style, b, [onerror], [onload], [onmouseover]')).toBeNull();
      expect(d.textContent).toBe(payload);
    }
    // Inside a heading, a list, a table cell, a link text and a code block too.
    const d = dom('# <img src=x onerror=1>\n- <script>x</script>\n\n| <b>h</b> |\n|---|\n| <i>c</i> |\n\n[<img src=x onerror=1>](https://acme.test)\n\n```\n<script>alert(1)</script>\n```');
    expect(d.querySelector('img, script, b, i')).toBeNull();
    expect(d.querySelector('pre')!.textContent).toBe('<script>alert(1)</script>');
  });

  it('shows an image as a link to it, never as a picture that loads', () => {
    const d = dom('![pixel](https://tracker.test/p.gif) ![x](javascript:alert(1))');
    expect(d.querySelector('img')).toBeNull();
    const a = d.querySelector('a')!;
    expect(a.getAttribute('href')).toBe('https://tracker.test/p.gif');
    expect(a.textContent).toBe('pixel');
    expect(d.querySelectorAll('a')).toHaveLength(1);
  });

  it('[R6-MD-STRIKE-IMG] ~~strike~~ is struck through; an image with no alt text is labelled with its address', () => {
    const d = dom('~~gone~~ and ![](https://tracker.test/p.gif)');
    expect(d.querySelector('del')?.textContent).toBe('gone');
    expect(d.textContent).not.toContain('~~');
    const a = d.querySelector('a');
    expect(a?.getAttribute('href')).toBe('https://tracker.test/p.gif');
    expect(a?.textContent).toBe('Image: https://tracker.test/p.gif');
  });

  it('quotes in a link address cannot leave the href attribute', () => {
    const d = dom('[x](https://acme.test/"onmouseover="alert(1))');
    const a = d.querySelector('a')!;
    expect(a.getAttribute('onmouseover')).toBeNull();
    expect(a.getAttribute('href')).toBe('https://acme.test/"onmouseover="alert(1)');
  });

  it('R5-MD-BLOCKQUOTE: "> quote" lines draw one blockquote, escaped like the rest', () => {
    const d = dom('Before\n\n> **Note** a <b>tag</b>\n> second line\n\nAfter');
    const q = d.querySelectorAll('blockquote');
    expect(q).toHaveLength(1);
    expect(q[0].querySelector('strong')?.textContent).toBe('Note');
    expect(q[0].querySelector('b')).toBeNull();
    expect(q[0].textContent).toContain('<b>tag</b>');
    expect(q[0].querySelectorAll('br')).toHaveLength(1);
    expect(descriptionSummary('> quoted words')).toBe('quoted words');
  });

  it('draws nothing for an empty description; the summary is the first readable line without marks', () => {
    expect(html('')).toBe('');
    expect(markdownToHtml(null)).toBe('');
    expect(descriptionSummary('\n```\ncode\n```\n## **Create** an `order` for [the shop](https://acme.test)')).toBe('Create an order for the shop');
    expect(descriptionSummary('- uses user_id')).toBe('uses user_id');
    expect(descriptionSummary('')).toBe('');
  });
});

describe('SOAP-FAULT-SUMMARY: the one-line summary of a SOAP Fault response', () => {
  it('SOAP 1.1: faultcode, faultstring and the first line of detail', () => {
    const xml = `<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><s:Fault><faultcode>s:Client</faultcode><faultstring xml:lang="en">Invalid user id</faultstring><detail><e:Err xmlns:e="urn:e">
      id must be positive
      (got -1)</e:Err></detail></s:Fault></s:Body></s:Envelope>`;
    expect(soapFaultSummary(xml)).toBe('SOAP Fault · s:Client: Invalid user id · id must be positive');
  });
  it('SOAP 1.2: Code/Value and Reason/Text; no detail', () => {
    const xml = `<?xml version="1.0"?><env:Envelope xmlns:env="http://www.w3.org/2003/05/soap-envelope"><env:Body><env:Fault><env:Code><env:Value>env:Sender</env:Value><env:Subcode><env:Value>m:Bad</env:Value></env:Subcode></env:Code><env:Reason><env:Text xml:lang="en">Bad request</env:Text></env:Reason></env:Fault></env:Body></env:Envelope>`;
    expect(soapFaultSummary(xml)).toBe('SOAP Fault · env:Sender: Bad request');
  });
  it('not a Fault, not XML, or a Fault outside an envelope: nothing', () => {
    expect(soapFaultSummary('<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><R/></s:Body></s:Envelope>')).toBeNull();
    expect(soapFaultSummary('{"faultcode":"x"}')).toBeNull();
    expect(soapFaultSummary('<Fault><faultcode>x</faultcode></Fault>')).toBeNull();
    expect(soapFaultSummary('<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><s:Fault>')).toBeNull();
  });
});

describe('R5-WSDL-IMPORT-ERRORS: a fetch failure says why', () => {
  it('"Failed to fetch" names the host that could not be reached', () => {
    expect(fetchFailure('http://wcf.test/Service.svc?wsdl=wsdl0', 'Failed to fetch')).toBe('Could not load http://wcf.test/Service.svc?wsdl=wsdl0 (could not reach wcf.test from this browser)');
    expect(fetchFailure('http://a.test/x', 'Network Error')).toContain('could not reach a.test from this browser');
  });
  it('a timeout and other messages are kept', () => {
    expect(fetchFailure('http://a.test/x', 'Request timed out')).toMatch(/\(timed out after \d+ s\)$/);
    expect(fetchFailure('http://a.test/x', 'CORS blocked')).toBe('Could not load http://a.test/x (CORS blocked)');
  });
});

describe('R5-WSDL-REIMPORT-DUP: importing a WSDL whose collection name exists says so', () => {
  it('names the collection and points to Refresh WSDL; no note for a new name', () => {
    expect(sameNameNote('Orders', ['Orders', 'Other'])).toContain('Refresh WSDL');
    expect(sameNameNote('Orders', ['Orders'])).toContain('“Orders”');
    expect(sameNameNote('New', ['Orders'])).toBeNull();
  });
});

describe('R5-WSDL-XSD-SLOT: the file for a slot must be the kind the slot names', () => {
  const wsdl = '<?xml version="1.0"?><wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/"/>';
  const xsd = '<!-- c --><xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema"/>';
  it('a WSDL in an xsd slot is refused, and a schema in a wsdl slot', () => {
    expect(slotProblem('*xsd0.xsd', wsdl)).toBe('This file is a WSDL, not a schema, so it cannot be used for *xsd0.xsd.');
    expect(slotProblem('a.wsdl', xsd)).toContain('a schema (xsd), not a WSDL');
  });
  it('the right kind, other extensions and unreadable content pass', () => {
    expect(slotProblem('a.xsd', xsd)).toBeNull();
    expect(slotProblem('*wsdl0.wsdl', wsdl)).toBeNull();
    expect(slotProblem('a.xml', wsdl)).toBeNull();
    expect(slotProblem('a.xsd', 'not xml')).toBeNull();
  });
});

describe('R5-SOAP-RECURSIVE-SAMPLE: a cut sample is not reported as a pile of errors', () => {
  const errs = [1, 2, 3].map((n) => ({ severity: 'error', code: 'xsd', message: `m${n}`, line: n }) as any);
  it('with the cut comment in the body, the schema errors become one warning', () => {
    const out = cutSampleIssues('<a><!-- recursive element: the sample stops here --></a>', errs);
    expect(out).toHaveLength(1);
    expect(out[0].severity).toBe('warning');
    expect(out[0].message).toContain('3 required elements');
    expect(cutSampleIssues('<a><!-- truncated: the sample body stops here (schema too large to expand) --></a>', errs)).toHaveLength(1);
  });
  it('without it, nothing changes', () => {
    expect(cutSampleIssues('<a/>', errs)).toEqual(errs);
  });
});

describe('R6-SOAP-RAW-ERRORS: Validate speaks plain sentences, not raw libxml / browser parser text', () => {
  it('drops the browser parser\'s "Below is a rendering..." sentence', () => {
    const t = 'This page contains the following errors:error on line 3 at column 5: Opening and ending tag mismatch: a line 1 and b\nBelow is a rendering of the page up to the first error.';
    expect(parseXmlParserError(t).message).toBe('Opening and ending tag mismatch: a line 1 and b');
    const t2 = 'error on line 3 at column 5: Premature end of data in tag a line 1Below is a rendering of the page up to the first error.';
    expect(parseXmlParserError(t2).message).toBe('Premature end of data in tag a line 1');
  });
  it('one plain line per schema that could not be loaded; real validation errors stay', () => {
    const stderr = [
      'warning: failed to load external entity "http://x.test/a.xsd"',
      "inline-1.xsd:2: element import: Schemas parser warning : Element '{http://www.w3.org/2001/XMLSchema}import': Failed to locate a schema at location 'http://x.test/a.xsd'. Skipping the import.",
      "p.xml:3: Schemas validity error : Element 'a': This element is not expected.",
      'warning: failed to load external entity "http://x.test/a.xsd"',
      'p.xml fails to validate',
    ].join('\n');
    const out = parseLibxmlErrors(splitXmllintErrors(stderr));
    expect(out.map((i) => i.message)).toEqual(['Could not load the schema http://x.test/a.xsd, so elements from it are not checked.', 'Element a is not expected here']);
    expect(out[0].severity).toBe('warning');
    expect(out[1].severity).toBe('error');
  });
});

describe('R5-SOAP-VALIDATE-LINES: an error never points at a line the body does not have', () => {
  it('drops a line (and column) past the end of the body, keeps the others', () => {
    const body = '<a>\n  <b/>\n</a>';
    const out = dropUnmappedLines([
      { severity: 'error', code: 'xsd', message: 'x', line: 458, column: 21, path: 'a' },
      { severity: 'error', code: 'xsd', message: 'y', line: 2, column: 3 },
      { severity: 'error', code: 'xsd', message: 'z' },
    ] as any, body);
    expect(out[0].line).toBeUndefined();
    expect(out[0].column).toBeUndefined();
    expect(out[1].line).toBe(2);
    expect(out[2].line).toBeUndefined();
  });
});

describe('SOAP-INSERT-FILE: Insert file with no caret goes inside the Body, never after the root element', () => {
  const env = (p: string) => `<?xml version="1.0"?>\n<${p}:Envelope xmlns:${p}="http://schemas.xmlsoap.org/soap/envelope/">\n  <${p}:Body>\n    <GetUser/>\n  </${p}:Body>\n</${p}:Envelope>\n`;
  const put = (raw: string) => {
    useRequestStore.setState({ activeTabId: 'soap-ins', tabs: [], activeRequest: { name: 'x', body: { mode: 'raw', raw } } as any });
    insertInBody('{{temp.frag}}');
    return (useRequestStore.getState().activeRequest as any).body.raw as string;
  };
  it.each(['soapenv', 'soap', 's12'])('a %s: body gets it before its closing Body tag', (p) => {
    const out = put(env(p));
    expect(out).toContain(`{{temp.frag}}</${p}:Body>`);
    expect(out.trimEnd().endsWith(`</${p}:Envelope>`)).toBe(true);
    expect(xmlWellFormedProblem(out)).toBeFalsy();
  });
  describe('R5-SOAP-INSERT-CARET: the editor is open and the caret was never placed', () => {
    const run = (raw: string, offset: number) => {
      let value = raw;
      const pos = (o: number) => { const t = value.slice(0, o).split('\n'); return { lineNumber: t.length, column: t[t.length - 1].length + 1 }; };
      const off = (p: any) => value.split('\n').slice(0, p.lineNumber - 1).reduce((n, l) => n + l.length + 1, 0) + p.column - 1;
      const model = { isDisposed: () => false, getValue: () => value, getPositionAt: pos, getOffsetAt: off };
      const ed = {
        getModel: () => model, pushUndoStop: () => {},
        getSelection: () => ({ getStartPosition: () => pos(offset), getEndPosition: () => pos(offset) }),
        executeEdits: (_s: string, e: any[]) => { const o = off({ lineNumber: e[0].range.startLineNumber, column: e[0].range.startColumn }); value = value.slice(0, o) + e[0].text + value.slice(o); },
      };
      useRequestStore.setState({ activeTabId: 'soap-ins2', tabs: [], activeRequest: { name: 'x', body: { mode: 'raw', raw } } as any });
      setBodyEditor(ed);
      try { insertInBody('{{temp.frag}}'); } finally { setBodyEditor(null); }
      return value;
    };
    const raw = env('soapenv');
    it('caret at the end (after the envelope): inside Body', () => {
      const out = run(raw, raw.length);
      expect(out).toContain('{{temp.frag}}</soapenv:Body>');
      expect(xmlWellFormedProblem(out)).toBeFalsy();
    });
    it('caret at the very start: inside Body', () => {
      expect(run(raw, 0)).toContain('{{temp.frag}}</soapenv:Body>');
    });
    it('R6-SOAP-INSERT-CARET: caret inside a tag name (a click at the start of line 1): inside Body, tag untouched', () => {
      const at = raw.indexOf('<soapenv:Envelope');
      for (const o of [at + 1, at + 5, at + 12, raw.indexOf('</soapenv:Body>') + 2]) {
        const out = run(raw, o);
        expect(out).toContain('{{temp.frag}}</soapenv:Body>');
        expect(xmlWellFormedProblem(out)).toBeFalsy();
      }
    });
    it('caret inside the root: kept', () => {
      const at = raw.indexOf('<GetUser/>');
      expect(run(raw, at)).toContain('{{temp.frag}}<GetUser/>');
    });
  });
  it('plain XML (no Body): before the root closing tag; other text: at the end', () => {
    expect(put('<a>\n  <b/>\n</a>')).toBe('<a>\n  <b/>\n{{temp.frag}}</a>');
    expect(put('hello ')).toBe('hello {{temp.frag}}');
  });
});

it('[UX-I7] a downloaded response gets the extension of its Content-Type', () => {
  expect(['application/json; charset=utf-8', 'application/soap+xml', 'text/html', 'application/pdf', 'image/svg+xml', 'application/x-unknown', ''].map(responseExtension))
    .toEqual(['.json', '.xml', '.html', '.pdf', '.svg', '', '']);
});

describe('cleanSettings keeps the Kafka wait (KAFKA-WAIT)', () => {
  it('keeps the setting in its saved shape, with only a reference to the connection', () => {
    const wait = { on: true, connectionId: 'k1', topic: 'orders', any: false, conditions: [{ in: 'json', name: '$.a', from: 'response', value: '$.b', extra: 1 }], seconds: '7', password: 'x' };
    expect((cleanSettings({ settings: { waitForMessage: wait } } as any) as any).waitForMessage)
      .toEqual({ on: true, connectionId: 'k1', topic: 'orders', any: false, conditions: [{ in: 'json', name: '$.a', from: 'response', value: '$.b' }], seconds: '7' });
    expect('waitForMessage' in cleanSettings({ settings: {} } as any)).toBe(false);
  });
});

// The wait's screens over a fake desktop app (KAFKA-WAIT).
describe('KAFKA-WAIT on screen', () => {
  const wait = { on: true, connectionId: 'k1', topic: 'orders', any: false, conditions: [{ in: 'json', name: '$.orderId', from: 'response', value: '$.id' }], seconds: '10' };
  
  it('card, strip, Kafka tab, "not sent" and the browser note, from connect to a closed tab', async () => {
    const [{ useCollectionStore }, { beginSendWait, useKafkaWaitStore }, { ResponseViewer }, { KafkaWaitCard }, { ContextMenuProvider }] = await Promise.all([
      import('../store/collectionStore'), import('../store/kafkaWaitStore'), import('../components/response/ResponseViewer'), import('../components/request/KafkaWaitCard'), import('../components/common/ContextMenuProvider'),
    ]);
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    let emit: any; let fail = false;
    (window as any).electron = { kafkaWait: true, connOpen: async (id: string) => { sid = id; return fail ? { ok: false, error: 'connection refused' } : { ok: true }; }, connClose: async () => {}, onConnEvent: (l: any) => { emit = l; return () => {}; }, kafkaList: async () => ({ ok: true, data: { topics: ['orders'] } }) };
    let sid = '';
    vi.spyOn(api, 'get').mockImplementation(async (url: string) => url.includes('/tree')
      ? { data: { collections: [{ _id: 'c1', name: 'Shop' }], folders: [], requests: [{ _id: 'k1', collectionId: 'c1', method: 'KAFKA', name: 'Orders Kafka' }] } } as any
      : url.startsWith('/requests/') ? { data: { _id: 'k1', collectionId: 'c1', method: 'KAFKA', url: 'b:9092', settings: { connection: {} } } } as any : { data: {} } as any);
    useCollectionStore.setState({ collections: [{ _id: 'c1', name: 'Shop' }] as any });
    useAuthStore.setState({ activeWorkspace: { _id: 'w1', name: 'W' } as any });
    useRequestStore.getState().newTab();
    useRequestStore.getState().updateActiveRequest({ settings: { waitForMessage: wait } } as any);
    const tabId = useRequestStore.getState().activeTabId!;
    const el = document.createElement('div'); document.body.append(el);
    const root = createRoot(el);
    await act(async () => { root.render(createElement(ContextMenuProvider, null, createElement(KafkaWaitCard), createElement(ResponseViewer))); });
    const q = (id: string) => el.querySelector(`[data-testid="${id}"]`);
    expect(q('kafka-wait-connection')?.textContent).toContain('Orders Kafka · Shop');
    const respond = (r: any) => useRequestStore.getState().setResponseForTab(tabId, r);
  
    let h: any;
    await act(async () => { h = await beginSendWait(tabId, useRequestStore.getState().activeRequest!, {}, new AbortController().signal); });
    await act(async () => { h.sent(); h.answered('{"id":"A1"}', 201); respond({ status: 201, statusText: 'Created', headers: {}, body: '{"id":"A1"}', responseTime: 3, size: 9, testResults: [] }); h.attach(); });
    expect(q('kafka-wait-status')?.getAttribute('data-phase')).toBe('waiting');
    await act(async () => { emit(sid, { type: 'message', partition: 0, offset: '5', key: 'k', value: '{"orderId":"A1"}', headers: {} }); });
    expect(q('kafka-wait-status')?.textContent).toContain('Message received on orders after');
    await act(async () => { (q('kafka-wait-view') as HTMLElement).click(); });
    expect(q('kafka-wait-message')?.textContent).toContain('"orderId": "A1"');
    expect(q('kafka-wait-matched')?.textContent).toContain('$.orderId = A1');
    expect(el.textContent).toContain('Test results (1)');
  
    fail = true;
    await act(async () => { h = await beginSendWait(tabId, useRequestStore.getState().activeRequest!, {}, new AbortController().signal); });
    expect(h.notSent.kind).toBe('connfail');
    await act(async () => { respond({ status: 0, statusText: 'Not sent', headers: {}, body: h.notSent.why, responseTime: 0, size: 0 }); h.attach(); });
    expect(q('kafka-wait-connfail')?.textContent).toContain('connection refused');
  
    delete (window as any).electron;
    await act(async () => { h = await beginSendWait(tabId, useRequestStore.getState().activeRequest!, {}, new AbortController().signal); });
    await act(async () => { h.answered('{}', 200); respond({ status: 200, statusText: 'OK', headers: {}, body: '{}', responseTime: 1, size: 2, testResults: [] }); h.attach(); });
    expect(q('kafka-wait-status')?.textContent).toContain('This works only in the desktop app.');
    await act(async () => { useRequestStore.getState().updateActiveRequest({ settings: { waitForMessage: { ...wait, seconds: '11' } } } as any); });
    expect(q('kafka-wait-browser-note')?.textContent).toContain('In the browser the request is sent');
    await act(async () => { useRequestStore.getState().closeTab(tabId); });
    expect(useKafkaWaitStore.getState().byTab[tabId]).toBeUndefined();
    root.unmount(); el.remove(); vi.restoreAllMocks();
  });
});
