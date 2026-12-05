import { test, expect, API_URL } from '../fixtures';
import { request as pwRequest, type APIRequestContext } from '@playwright/test';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import type { AddressInfo } from 'net';

/**
 * SEC10: POST /api/import/wsdl handed the document to `soap`, which followed
 * every <import>/<include> location: http URLs (server-side request forgery)
 * and local files. The import must refuse every external location with 400,
 * and a self-contained WSDL must keep importing.
 */

let seq = 0;
const uniq = (p: string) => `${p}_${Date.now()}_${seq++}_${Math.floor(Math.random() * 1e5)}`;
const ip = () => `10.${150 + (seq % 50)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;

async function newUser(prefix: string) {
  const email = `${uniq(prefix)}@example.com`;
  const ctx: APIRequestContext = await pwRequest.newContext({ baseURL: API_URL, extraHTTPHeaders: { 'X-Forwarded-For': ip() } });
  const res = await ctx.post('/api/auth/register', { data: { name: 'QA User', email, password: 'password123' } });
  expect(res.status(), 'register').toBe(201);
  const wsList = await (await ctx.get('/api/workspaces')).json();
  const ws = wsList.find((w: any) => w.isPersonal) ?? wsList[0];
  return { ctx, wsId: (ws.id ?? ws._id) as string };
}

/** A WSDL with one operation; `schemaExtra` goes inside <types> so it is the only external hook. */
function wsdl(schemaExtra: string) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<definitions xmlns="http://schemas.xmlsoap.org/wsdl/"
  xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/"
  xmlns:xsd="http://www.w3.org/2001/XMLSchema"
  xmlns:tns="urn:sec10" targetNamespace="urn:sec10" name="Sec10">
  <types>
    <xsd:schema targetNamespace="urn:sec10" elementFormDefault="qualified">
      ${schemaExtra}
      <xsd:element name="Ping">
        <xsd:complexType><xsd:sequence><xsd:element name="msg" type="xsd:string"/></xsd:sequence></xsd:complexType>
      </xsd:element>
      <xsd:element name="Pong">
        <xsd:complexType><xsd:sequence><xsd:element name="msg" type="xsd:string"/></xsd:sequence></xsd:complexType>
      </xsd:element>
    </xsd:schema>
  </types>
  <message name="PingIn"><part name="parameters" element="tns:Ping"/></message>
  <message name="PingOut"><part name="parameters" element="tns:Pong"/></message>
  <portType name="PingPort">
    <operation name="ping"><input message="tns:PingIn"/><output message="tns:PingOut"/></operation>
  </portType>
  <binding name="PingBinding" type="tns:PingPort">
    <soap:binding style="document" transport="http://schemas.xmlsoap.org/soap/http"/>
    <operation name="ping">
      <soap:operation soapAction="urn:sec10#ping"/>
      <input><soap:body use="literal"/></input>
      <output><soap:body use="literal"/></output>
    </operation>
  </binding>
  <service name="PingService">
    <port name="PingPort" binding="tns:PingBinding"><soap:address location="http://example.test/ping"/></port>
  </service>
</definitions>`;
}

const OTHER_XSD = `<?xml version="1.0"?>
<xsd:schema xmlns:xsd="http://www.w3.org/2001/XMLSchema" targetNamespace="urn:other" elementFormDefault="qualified">
  <xsd:element name="Extra" type="xsd:string"/>
</xsd:schema>`;

/** A local HTTP server that counts every request it receives. */
async function startHitServer() {
  let hits = 0;
  const server = http.createServer((_req, res) => {
    hits++;
    res.writeHead(200, { 'Content-Type': 'application/xml' });
    res.end(OTHER_XSD);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}/other.xsd`,
    hits: () => hits,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function collectionCount(ctx: APIRequestContext, wsId: string) {
  const res = await ctx.get(`/api/workspaces/${wsId}/collections`);
  expect(res.status(), 'list collections').toBe(200);
  return ((await res.json()) as unknown[]).length;
}

test.describe('SEC10 - WSDL import does not follow external imports', () => {
  test('an xsd:import pointing at an http URL is refused and the URL is never requested', async () => {
    const hitServer = await startHitServer();
    try {
      const u = await newUser('sec10_http_import');
      const before = await collectionCount(u.ctx, u.wsId);
      const res = await u.ctx.post('/api/import/wsdl', {
        data: { wsdl: wsdl(`<xsd:import namespace="urn:other" schemaLocation="${hitServer.url}"/>`), workspaceId: u.wsId },
      });
      expect(res.status(), 'external import must be rejected').toBe(400);
      expect(hitServer.hits(), 'server must not fetch the imported URL').toBe(0);
      expect(await collectionCount(u.ctx, u.wsId)).toBe(before);
      await u.ctx.dispose();
    } finally {
      await hitServer.close();
    }
  });

  test('an xsd:include inside <types> pointing at an http URL is refused and never fetched', async () => {
    const hitServer = await startHitServer();
    try {
      const u = await newUser('sec10_http_include');
      const res = await u.ctx.post('/api/import/wsdl', {
        data: { wsdl: wsdl(`<xsd:include schemaLocation="${hitServer.url}"/>`), workspaceId: u.wsId },
      });
      expect(res.status(), 'external include must be rejected').toBe(400);
      expect(hitServer.hits(), 'server must not fetch the included URL').toBe(0);
      await u.ctx.dispose();
    } finally {
      await hitServer.close();
    }
  });

  test('an import of a local file is refused and no collection is created', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sec10-local-'));
    try {
      const localXsd = path.join(dir, 'other.xsd');
      fs.writeFileSync(localXsd, OTHER_XSD);
      const u = await newUser('sec10_local');
      const before = await collectionCount(u.ctx, u.wsId);
      const res = await u.ctx.post('/api/import/wsdl', {
        data: { wsdl: wsdl(`<xsd:include schemaLocation="${localXsd}"/>`), workspaceId: u.wsId },
      });
      expect(res.status(), 'local file import must be rejected').toBe(400);
      expect(await collectionCount(u.ctx, u.wsId)).toBe(before);
      await u.ctx.dispose();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a self-contained WSDL still imports into a collection with its operation', async () => {
    const u = await newUser('sec10_legit');
    const res = await u.ctx.post('/api/import/wsdl', { data: { wsdl: wsdl(''), workspaceId: u.wsId } });
    expect(res.status(), 'self-contained WSDL must import').toBe(200);
    const { collectionId } = await res.json();
    expect(collectionId).toBeTruthy();
    const folders = await u.ctx.get(`/api/collections/${collectionId}/folders`);
    expect(folders.status()).toBe(200);
    expect(JSON.stringify(await folders.json())).toContain('PingService');
    await u.ctx.dispose();
  });
});
