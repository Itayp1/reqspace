// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { queryJsonPath, isMultiPath } from './jsonPath';
import { filterXml, parseXmlDocument } from './xmlPath';
import { prefixMap, xpath } from './xml';
import { jsPath, singlePath } from './jsonPath';
import { jsonSpotAt, xmlSpotAt, xmlValueOf } from './testFromResponse';

const doc = { data: [{ id: 1, name: 'a' }, { id: 2, name: 'b', kids: [{ id: 3 }] }], a: { b: [10, 20] }, 'k.x y': 5, n: null, e: [] };

describe('queryJsonPath', () => {
  it('handles plain paths and indexes', () => {
    expect(queryJsonPath(doc, '$.data[0].name')).toEqual(['a']);
    expect(queryJsonPath(doc, 'data[-1].id')).toEqual([2]);
  });
  it('handles recursive descent', () => {
    expect(queryJsonPath(doc, '$..id')).toEqual([1, 2, 3]);
  });
  it('handles wildcards', () => {
    expect(queryJsonPath(doc, '$.a.b[*]')).toEqual([10, 20]);
  });
  it('handles quoted keys, null and empty arrays', () => {
    expect(queryJsonPath(doc, "$['k.x y']")).toEqual([5]);
    expect(queryJsonPath(doc, '$.n')).toEqual([null]);
    expect(queryJsonPath(doc, '$.e[*]')).toEqual([]);
    expect(queryJsonPath(doc, '$.zzz')).toEqual([]);
  });
  it('throws on malformed input', () => {
    expect(() => queryJsonPath(doc, '$.a[')).toThrow();
    expect(isMultiPath('$..id')).toBe(true);
    expect(isMultiPath('$.a.b')).toBe(false);
  });
});

const SOAP = `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">
  <soap:Header/>
  <soap:Body>
    <m:GetItemsResponse xmlns:m="http://example.com/shop">
      <m:Item id="1"><m:Name>Pen</m:Name><m:Price>2.5</m:Price></m:Item>
      <m:Item id="2" xml:lang="he"><m:Name>עט</m:Name><m:Price>4</m:Price></m:Item>
      <!-- note -->
      <Total currency="ILS" xmlns="http://example.com/totals"><Sum>6.5</Sum></Total>
    </m:GetItemsResponse>
  </soap:Body>
</soap:Envelope>`;

describe('XPath filter over a SOAP response', () => {
  const doc = parseXmlDocument(SOAP)!;
  const run = (e: string) => filterXml(doc, e);

  it('gives every declared prefix, and default namespaces ns, ns2', () => {
    expect(doc.namespaces).toEqual({ soap: 'http://schemas.xmlsoap.org/soap/envelope/', m: 'http://example.com/shop', ns: 'http://example.com/totals' });
    expect(prefixMap([['xmlns', 'a'], ['xmlns:ns', 'b'], ['xmlns', 'c'], ['xmlns', 'b'], ['xmlns', '']])).toEqual({ ns: 'b', ns2: 'a', ns3: 'c' });
  });
  it('returns matched elements, attribute values and function results', () => {
    expect(run('//m:Item[2]/m:Name')).toMatchObject({ kind: 'ok', matches: 1, text: expect.stringContaining('>עט</m:Name>') });
    expect(run('//m:Item/@id')).toEqual({ kind: 'ok', matches: 2, text: '1\n2' });
    expect(run('count(//m:Item)')).toEqual({ kind: 'ok', text: '2' });
    expect(run('string(//m:Name)')).toEqual({ kind: 'ok', text: 'Pen' });
    expect(run('//Item')).toEqual({ kind: 'ok', matches: 0, text: '<!-- No match for XPath “//Item” -->' });
  });
  it('reports a bad expression and a body that is not XML', () => {
    expect(run('//m:Item[')).toEqual({ kind: 'invalid' });
    expect(parseXmlDocument('<a><b></a>')).toBeNull();
  });

  // The script helper has its own engine (a worker has no DOM); it must agree with the browser's.
  it('xpath() in scripts agrees with document.evaluate', () => {
    const native = (e: string) => {
      const r = doc.doc.evaluate(e, doc.doc, (p) => (p ? doc.namespaces[p] ?? null : null), 0, null);
      if (r.resultType === 1) return r.numberValue;
      if (r.resultType === 2) return r.stringValue;
      if (r.resultType === 3) return r.booleanValue;
      const out: string[] = [];
      for (let n = r.iterateNext(); n; n = r.iterateNext()) out.push(n.textContent ?? '');
      return out;
    };
    const expressions = [
      '/soap:Envelope/soap:Body/*/m:Item/m:Name', '//m:Item[1]/m:Name', '//m:Item[last()]/@id', '//m:Item[@id="2"]/m:Price',
      '//m:Item[m:Price > 3]/m:Name', '//m:Name/../@id', '//m:Price/ancestor::m:Item[1]/@id', '//m:Item[2]/preceding-sibling::m:Item/m:Name',
      '//m:Item[1]/following-sibling::*[1]/@id', '//m:Item[1]/following::m:Price', '//m:Item/descendant-or-self::*[2]', '//m:Name/text()',
      '//comment()', '//m:Item/@xml:lang', 'count(//*)', 'count(//node())', 'sum(//m:Price)', '-count(//m:Item) * 3 + 10 div 4 mod 2',
      'local-name(//m:Item)', 'concat(//m:Name, "-", //m:Price)', 'substring("12345", 1.5, 2.6)', 'substring-before("a:b", ":")',
      'translate("--abc--", "abc-", "ABC")', 'normalize-space("  a   b  ")', 'string-length(//m:Name)', 'starts-with(//m:Name, "P")',
      'contains(//m:Item[2], "עט")', 'floor(2.5) + ceiling(2.5) + round(2.5)', 'string(1 div 0)', 'boolean(//m:Nope)', 'not(//m:Item)',
      '//m:Price = 4', '//m:Price != 4',
    ];
    for (const e of expressions) expect(xpath(SOAP, e), e).toEqual(native(e));
  });

  // jsdom's engine departs from XPath 1.0 here (real browsers do not), so the values are written out.
  it.each<[string, unknown]>([
    ['(//m:Name)[2]', ['עט']],
    ['//*[local-name()="Sum"]', ['6.5']],
    ['//ns:Total/@currency', ['ILS']],
    ['//m:*[position() = 2]', ['2.5', 'עט4', '4']],
    ['//ns:Sum/preceding::m:Name[1]', ['עט']],
    ['//@*', ['1', '2', 'he', 'ILS']],
    ['//m:Name | //ns:Sum', ['Pen', 'עט', '6.5']],
    ['name(/*)', 'soap:Envelope'],
    ['namespace-uri(//ns:Total)', 'http://example.com/totals'],
    ['substring("12345", 0)', '12345'],
    ['//m:Price < //ns:Sum', true],
    ['"2.5" = //m:Price', true],
  ])('xpath() %s', (expression, expected) => {
    expect(xpath(SOAP, expression)).toEqual(expected);
  });
});

describe('[TEST-FROM-RESPONSE] the value at a place in the shown text', () => {
  const data = { data: { status: 'NEW', items: [{ sku: 'A-100', 'ship "to"': null }], empty: {}, 'a.b': [1, 2] } };
  const text = JSON.stringify(data, null, 2);
  const at = (needle: string, plus = 1, source = text) => jsPath(jsonSpotAt(source, source.indexOf(needle) + plus)!.path);

  it('the key or value under the pointer', () => {
    expect(at('"status"')).toBe('data.status');
    expect(at('NEW')).toBe('data.status');
    expect(at('A-100')).toBe('data.items[0].sku');
    expect(at('null')).toBe('data.items[0]["ship \\"to\\""]');
    expect(at('{}')).toBe('data.empty');
  });
  it('a bracket is its whole list or object, and the rest of a line is the value on it', () => {
    expect(at('{', 0)).toBe('');
    expect(at('[', 0)).toBe('data.items');
    expect(at('"items"', -3)).toBe('data.items'); // the indentation
    expect(at('"NEW",', 6)).toBe('data.status'); // past the comma
    expect(at('],', 0)).toBe('data.items');
    expect(at('    2', 4)).toBe('data["a.b"][1]');
  });
  it('a body on one line, as Raw shows it', () => {
    const raw = JSON.stringify(data);
    expect(at('"sku"', 2, raw)).toBe('data.items[0].sku');
    expect(at('1,2', 1, raw)).toBe('data["a.b"][0]');
    expect(at('1,2', 3, raw)).toBe('data["a.b"][1]');
  });
  it('a list and a text at the root', () => {
    expect(jsPath(jsonSpotAt('[\n  {\n    "id": 1\n  }\n]', 14)!.path)).toBe('[0].id');
    expect(jsonSpotAt('"x"', 1)!.path).toEqual([]);
  });
  it('a filter is one place or none', () => {
    expect(singlePath('data.items[0]["a b"]')).toEqual(['data', 'items', 0, 'a b']);
    for (const f of ['data.items[*]', '$..sku', 'data.items[-1]']) expect(singlePath(f)).toBeNull();
  });

  const xml = '<?xml version="1.0"?>\n<!-- <x> -->\n<a:root xmlns:a="urn:a" b="1">\n  <item a:id="5">x &gt; <![CDATA[<y>]]></item>\n  <item/>\n</a:root>';
  const value = (needle: string, plus = 1) => {
    const doc = parseXmlDocument(xml)!;
    const spot = xmlSpotAt(xml, xml.indexOf(needle) + plus)!;
    return xmlValueOf(doc.doc, doc.namespaces, spot.index, spot.attr)!;
  };
  it('XML: elements, attributes and repeated names, with XPaths the sandbox reads', () => {
    expect(value('<a:root')).toMatchObject({ xpath: '/a:root', text: null });
    expect(value('b="1"')).toMatchObject({ xpath: '/a:root/@b', name: 'root/@b', text: '1' });
    expect(value('xmlns:a')).toMatchObject({ xpath: '/a:root' });
    expect(value('<![CDATA', 10)).toMatchObject({ xpath: '/a:root/item[1]', text: 'x > <y>' });
    expect(value('a:id="5"', 3)).toMatchObject({ xpath: '/a:root/item[1]/@a:id' });
    expect(value('<item/>')).toMatchObject({ xpath: '/a:root/item[2]', text: '' });
    for (const n of ['b="1"', '<![CDATA', 'a:id="5"']) {
      const v = value(n);
      expect(xpath(xml, v.xpath)).toEqual([v.text]);
    }
  });
});
