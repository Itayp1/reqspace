// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { queryJsonPath, isMultiPath } from './jsonPath';
import { filterXml, parseXmlDocument } from './xmlPath';
import { prefixMap, xpath } from './xml';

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
    expect(run('//Item')).toEqual({ kind: 'ok', matches: 0, text: '<!-- No match for XPath "//Item" -->' });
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
