import { describe, it, expect } from 'vitest';
import { cleanSettings } from './requestPayload';
import { listWsdlRefs, planWsdlBundle, collectWsdlBundle } from './wsdlBundle';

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
});

const XSD_A = '<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema" targetNamespace="urn:a"><xs:import namespace="urn:b" schemaLocation="types/b.xsd"/><xs:include schemaLocation="c.xsd"/></xs:schema>';
const WSDL_A = `<wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" xmlns:xs="http://www.w3.org/2001/XMLSchema">
  <wsdl:import namespace="urn:x" location="other.wsdl"/>
  <wsdl:types><xs:schema targetNamespace="urn:t"><xs:import namespace="urn:a" schemaLocation="a.xsd"/><xs:import namespace="urn:ns-only"/></xs:schema></wsdl:types></wsdl:definitions>`;

describe('WSDL bundle collection (pure parts)', () => {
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

  it('refuses a bundle over 50 files or 4 MB', async () => {
    const many = (n: number) => '<wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" xmlns:xs="http://www.w3.org/2001/XMLSchema"><wsdl:types><xs:schema>' + Array.from({ length: n }, (_, i) => `<xs:import schemaLocation="f${i}.xsd"/>`).join('') + '</xs:schema></wsdl:types></wsdl:definitions>';
    const fetchText = async (u: string) => (u.endsWith('main.wsdl') ? many(60) : '<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema"/>');
    await expect(collectWsdlBundle({ url: 'https://h.test/main.wsdl', fetchText })).rejects.toThrow(/50 files/);
    await expect(collectWsdlBundle({ url: 'https://h.test/big.wsdl', fetchText: async () => 'x'.repeat(4 * 1024 * 1024 + 1) })).rejects.toThrow(/4 MB/);
  });
});
