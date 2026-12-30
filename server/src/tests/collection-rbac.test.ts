import { loopbackServer } from './setupEnv';
import request from 'supertest';
import { app, _setDbStatusForTest, io } from '../index';
import { SqlUser, SqlWorkspace, SqlCollection, SqlRequest, SqlFolder, SqlTrashEntry, initSqlModels } from '../db/sql-models';
import { TrashRepository } from '../repositories/TrashRepository';
import { writeWorkspaceMembers } from '../db/workspaceMembersSync';
import { getSequelize, initSequelize } from '../db/sequelize';
import { getJwtSecret } from '../utils/secrets';
import { sign } from 'jsonwebtoken';
import { SystemConfigRepository } from '../repositories/SystemConfigRepository';
import { randomUUID, createHash } from 'crypto';
import { FileRepository } from '../repositories/FileRepository';
import { workspaceRoleCache, superAdminCache, systemConfigCache } from '../utils/cache';
import { redisState } from '../utils/redisAdapter';
import { generatedHash } from '../utils/wsdlRefresh';


const server = loopbackServer(app);

describe('FEAT-5.1 Collection-level RBAC', () => {
  let editorUser: any;
  let workspace: any;
  let collNarrowed: any;
  let collNormal: any;
  let token: string;
  let viewerToken: string;

  beforeAll(async () => {
    _setDbStatusForTest('ok');
    initSequelize({ type: 'sqlite', storagePath: ':memory:' });
    initSqlModels();
    await getSequelize().sync();
    await SystemConfigRepository.ensure();

    editorUser = await SqlUser.create({
      name: 'Editor User',
      email: 'editor@example.com',
      passwordHash: 'hash',
    });

    workspace = await SqlWorkspace.create({
      name: 'Test Workspace',
      ownerId: 'some-owner-id',
    });
    // ACCESS-ONLY-RAISE: a grant only raises. The editor's Can view grant on collNarrowed changes nothing; a workspace
    // viewer (no grant) is the one who cannot edit it.
    const viewerUser = await SqlUser.create({ name: 'Viewer User', email: 'viewer-narrow@example.com', passwordHash: 'hash' });
    await writeWorkspaceMembers(workspace.id, [{ userId: editorUser.id, role: 'editor' }, { userId: viewerUser.id, role: 'viewer' }]);
    viewerToken = sign({ sub: viewerUser.id }, getJwtSecret() as string, { expiresIn: '1h' });

    collNarrowed = await SqlCollection.create({
      workspaceId: workspace.id,
      name: 'Narrowed Collection',
      createdBy: editorUser.id,
      roles: JSON.stringify([
        { userId: editorUser.id, role: 'viewer' }
      ])
    });

    collNormal = await SqlCollection.create({
      workspaceId: workspace.id,
      name: 'Normal Collection',
      createdBy: editorUser.id,
      roles: '[]'
    });

    token = sign({ sub: editorUser.id }, getJwtSecret() as string, { expiresIn: '1h' });
  });

  afterAll(async () => {
    if (workspace?.id) await SqlCollection.destroy({ where: { workspaceId: workspace.id } });
    if (workspace?.id) await SqlWorkspace.destroy({ where: { id: workspace.id } });
    if (editorUser?.id) await SqlUser.destroy({ where: { id: editorUser.id } });
  });

  it('a Can view grant never lowers an editor: they still edit that collection', async () => {
    const res = await request(server)
      .put(`/api/collections/${collNarrowed.id}`)
      .set('Cookie', `token=${token}`)
      .send({ name: 'Narrowed Collection' });
    expect(res.status).toBe(200);
  });

  it('a workspace viewer without a grant gets 403 when trying to edit', async () => {
    const res = await request(server)
      .put(`/api/collections/${collNarrowed.id}`)
      .set('Cookie', `token=${viewerToken}`)
      .send({ name: 'Renamed' });
    expect(res.status).toBe(403);
    expect(res.body.message).toMatch(/Requires editor role/);
  });

  it('gets 200 on normal collection when trying to edit', async () => {
    const res = await request(server)
      .put(`/api/collections/${collNormal.id}`)
      .set('Cookie', `token=${token}`)
      .send({ name: 'Renamed Normal' });
    
    expect(res.status).toBe(200);
    expect(res.body.name).toBe('Renamed Normal');
  });

  it('SN-4 saving a snapshot under a request follows the collection role, like editing or deleting one', async () => {
    const { SqlRequest } = await import('../db/sql-models');
    const snap = { name: 's', request: { method: 'GET', url: 'http://x.test' }, response: { status: 200, statusText: 'OK', headers: {}, body: '', responseTime: 1, size: 0 } };
    const narrowed = await SqlRequest.create({ collectionId: collNarrowed.id, name: 'r', method: 'GET', url: 'http://x.test', createdBy: editorUser.id });
    const normal = await SqlRequest.create({ collectionId: collNormal.id, name: 'r', method: 'GET', url: 'http://x.test', createdBy: editorUser.id });
    const post = (id: string) => request(server).post(`/api/requests/${id}/snapshots`).set('Cookie', `token=${token}`).send(snap);
    const postV = (id: string) => request(server).post(`/api/requests/${id}/snapshots`).set('Cookie', `token=${viewerToken}`).send(snap);
    expect((await postV(narrowed.id)).status).toBe(403); // a viewer cannot save one
    expect((await post(narrowed.id)).status).toBe(201); // the editor's Can view grant changes nothing
    expect((await post(normal.id)).status).toBe(201);
  });

  // SN-3: the 50-snapshot cap holds when saves arrive at the same time.
  it('SN-3 parallel saves never pass the snapshot cap', async () => {
    const { SqlRequest, SqlRequestSnapshot } = await import('../db/sql-models');
    const r = await SqlRequest.create({ collectionId: collNormal.id, name: 'cap', method: 'GET', url: 'http://x.test', createdBy: editorUser.id });
    const snap = { name: 's', request: { method: 'GET', url: 'http://x.test' }, response: { status: 200, statusText: 'OK', headers: {}, body: '', responseTime: 1, size: 0 } };
    for (let i = 0; i < 48; i++) {
      const res = await request(server).post(`/api/requests/${r.id}/snapshots`).set('Cookie', `token=${token}`).send(snap);
      expect(res.status).toBe(201);
    }
    const results = await Promise.all(Array.from({ length: 6 }, () => request(server).post(`/api/requests/${r.id}/snapshots`).set('Cookie', `token=${token}`).send(snap)));
    expect(results.filter((x) => x.status === 201)).toHaveLength(2);
    expect(await SqlRequestSnapshot.count({ where: { requestId: r.id } })).toBe(50);
  });

  it('EXPORT-SETTINGS export then import keeps request settings, connection config, raw language and path variables', async () => {
    const as = (r: request.Test) => r.set('Cookie', `token=${token}`);
    const col = await SqlCollection.create({ workspaceId: workspace.id, name: 'Round trip', createdBy: editorUser.id, roles: '[]' });
    const settings = {
      validateResponse: true,
      connection: { kafkaTopic: 't', secrets: { wsToken: 'S3CRET' } },
      pathVariables: [{ key: 'id', value: '42' }],
    };
    const made = await as(request(server).post(`/api/collections/${col.id}/requests`)).send({ name: 'r', method: 'GET', url: 'http://x.test/u/:id', settings, body: { mode: 'raw', raw: '{}' } });
    expect(made.status).toBe(201);

    const file = (await as(request(server).get(`/api/collections/${col.id}/export?includeSecrets=true`))).body;
    expect(file.item[0].protocolProfileBehavior).toBeUndefined();
    expect(file.item[0].request.url.variable).toEqual([{ key: 'id', value: '42' }]);
    const imported = await as(request(server).post('/api/collections/import')).send({ workspaceId: workspace.id, collection: file });
    const [back] = (await as(request(server).get(`/api/collections/${imported.body.collectionId}/requests`))).body;
    expect(back.settings).toEqual(settings);
    expect(back.body.rawLanguage).toBe('json');

    const stripped = (await as(request(server).get(`/api/collections/${col.id}/export`))).body;
    expect(JSON.stringify(stripped)).not.toContain('S3CRET');
  });

  it('EXPORT-MASK an export without secrets carries no credential, and importing it stores no stand-in', async () => {
    const as = (r: request.Test) => r.set('Cookie', `token=${token}`);
    const bearer = (v: string) => JSON.stringify({ type: 'bearer', bearer: { token: v } });
    const col = await SqlCollection.create({ workspaceId: workspace.id, name: 'Masked', createdBy: editorUser.id, roles: '[]', auth: bearer('LEAKcol'), variables: JSON.stringify([{ key: 'k', value: 'LEAKvar', isSecret: true }]) });
    await as(request(server).post(`/api/collections/${col.id}/requests`)).send({ name: 'r', method: 'POST', url: 'http://u:LEAKuser@x.test/a?token=LEAKurl',
      auth: { type: 'bearer', bearer: { token: 'LEAKauth' } }, headers: [{ key: 'Authorization', value: 'Bearer LEAKheader' }, { key: 'X-Api-Key', value: '{{apiKey}}' }],
      params: [{ key: 'token', value: 'LEAKparam' }], body: { mode: 'raw', raw: '{"password":"LEAKbody"}' } }).expect(201);
    const file = (await as(request(server).get(`/api/collections/${col.id}/export`))).body;
    expect(JSON.stringify(file).match(/LEAK\w+/g)).toBeNull();
    expect(JSON.stringify(file)).toContain('{{apiKey}}');
    const imported = await as(request(server).post('/api/collections/import')).send({ workspaceId: workspace.id, collection: file });
    const [back] = (await as(request(server).get(`/api/collections/${imported.body.collectionId}/requests`))).body;
    expect(back.auth.bearer.token).toBe('');
    expect(JSON.stringify(back)).not.toMatch(/STRIPPED|••/);
    const madeCol = await SqlCollection.findByPk(imported.body.collectionId);
    expect(String(madeCol!.auth)).not.toContain('STRIPPED');
  });

  it('EXPORT-ROLE a workspace viewer gets no secrets in an export, whatever it asks for', async () => {
    const viewer = await SqlUser.create({ name: 'Viewer', email: 'export-viewer@example.com', passwordHash: 'hash' });
    const col = await SqlCollection.create({ workspaceId: workspace.id, name: 'Secrets', createdBy: editorUser.id, roles: '[]', variables: JSON.stringify([{ key: 'k', value: 'VARSECRET', isSecret: true }]) });
    await writeWorkspaceMembers(workspace.id, [{ userId: editorUser.id, role: 'editor' }, { userId: viewer.id, role: 'viewer' }]);
    await request(server).post(`/api/collections/${col.id}/requests`).set('Cookie', `token=${token}`)
      .send({ name: 'r', method: 'GET', url: 'http://x.test', auth: { type: 'bearer', bearer: { token: 'AUTHSECRET' } } });
    // Credentials written in a saved response's body stay home too.
    const made = (await SqlCollection.sequelize!.models.SqlRequest.findOne({ where: { collectionId: col.id } })) as any;
    await request(server).post(`/api/requests/${made.id}/snapshots`).set('Cookie', `token=${token}`).send({ name: 's', includeSecrets: true, request: { method: 'GET', url: 'http://x.test' },
      response: { status: 200, statusText: 'OK', headers: {}, body: '{"access_token":"RESPSECRET"}', responseTime: 1, size: 1 } }).expect(201);
    const exported = async (t: string) => JSON.stringify((await request(server).get(`/api/collections/${col.id}/export?includeSecrets=true`).set('Cookie', `token=${t}`)).body);

    expect(await exported(token)).toContain('AUTHSECRET');
    const seen = await exported(sign({ sub: viewer.id }, getJwtSecret() as string, { expiresIn: '1h' }));
    expect(seen).not.toContain('AUTHSECRET');
    expect(seen).not.toContain('VARSECRET');
    expect(seen).not.toContain('RESPSECRET');
  });

  // SCALE-4c: edits inside collections land in the audit log, under the workspace, without bodies or secrets.
  describe('script allowed hosts (workspace allowlist for script requests)', () => {
    let viewerToken: string;
    let viewerId: string;
    beforeAll(async () => {
      const viewer = await SqlUser.create({ name: 'Viewer User', email: 'viewer-hosts@example.com', passwordHash: 'hash' });
      viewerId = viewer.id;
      await writeWorkspaceMembers(workspace.id, [{ userId: editorUser.id, role: 'editor' }, { userId: viewer.id, role: 'viewer' }]);
      workspaceRoleCache.clear();
      viewerToken = sign({ sub: viewer.id }, getJwtSecret() as string, { expiresIn: '1h' });
    });
    const as = (t: string) => ({ Cookie: `token=${t}` });
    let hostId: string;

    let o: string;
    beforeAll(async () => {
      const owner = await SqlUser.create({ name: 'Owner Hosts', email: 'owner-hosts@example.com', passwordHash: 'hash' });
      await writeWorkspaceMembers(workspace.id, [{ userId: editorUser.id, role: 'editor' }, { userId: viewerId, role: 'viewer' }, { userId: owner.id, role: 'owner' }]);
      workspaceRoleCache.clear();
      o = sign({ sub: owner.id }, getJwtSecret() as string, { expiresIn: '1h' });
    });

    it('an editor cannot add a host (403); the list stays as it was', async () => {
      expect((await request(server).post(`/api/workspaces/${workspace.id}/script-hosts`).set(as(token)).send({ host: 'editor.example.net' })).status).toBe(403);
      expect((await request(server).get(`/api/workspaces/${workspace.id}/script-hosts`).set(as(token))).body.map((h: any) => h.host)).not.toContain('editor.example.net');
    });

    it('an owner adds a host; it is normalised and records who added it', async () => {
      const res = await request(server).post(`/api/workspaces/${workspace.id}/script-hosts`).set(as(o)).send({ host: 'https://API.Example.com/v1?x=1' });
      expect(res.status).toBe(201);
      expect(res.body.host).toBe('api.example.com');
      expect(res.body.source).toBe('manual');
      expect(res.body.addedBy.name).toBe('Owner Hosts');
      hostId = res.body.id;
    });

    it('rejects a duplicate (409) and a lone * (400)', async () => {
      const dup = await request(server).post(`/api/workspaces/${workspace.id}/script-hosts`).set(as(o)).send({ host: 'api.example.com' });
      expect(dup.status).toBe(409);
      const star = await request(server).post(`/api/workspaces/${workspace.id}/script-hosts`).set(as(o)).send({ host: '*' });
      expect(star.status).toBe(400);
    });

    it('a viewer can read the list but cannot add or remove (403)', async () => {
      expect((await request(server).get(`/api/workspaces/${workspace.id}/script-hosts`).set(as(viewerToken))).body.map((h: any) => h.host)).toContain('api.example.com');
      expect((await request(server).post(`/api/workspaces/${workspace.id}/script-hosts`).set(as(viewerToken)).send({ host: 'evil.example.net' })).status).toBe(403);
      expect((await request(server).delete(`/api/workspaces/${workspace.id}/script-hosts/${hostId}`).set(as(viewerToken))).status).toBe(403);
    });

    it('a SuperAdmin can add hosts too', async () => {
      const admin = await SqlUser.create({ name: 'Admin Hosts', email: 'admin-hosts@example.com', passwordHash: 'hash', isSuperAdmin: true } as any);
      const a = sign({ sub: admin.id }, getJwtSecret() as string, { expiresIn: '1h' });
      expect((await request(server).post(`/api/workspaces/${workspace.id}/script-hosts`).set(as(a)).send({ host: 'admin.example.com' })).status).toBe(201);
    });

    it('an editor removes a host (and a second delete is 404)', async () => {
      expect((await request(server).delete(`/api/workspaces/${workspace.id}/script-hosts/${hostId}`).set(as(token))).status).toBe(200);
      expect((await request(server).delete(`/api/workspaces/${workspace.id}/script-hosts/${hostId}`).set(as(token))).status).toBe(404);
    });
  });

  it('SEC-M1 a workspace viewer with Can edit cannot put a secret environment value in a public link', async () => {
    const viewer = await SqlUser.create({ name: 'Link Viewer', email: 'link-viewer@example.com', passwordHash: 'hash' });
    await writeWorkspaceMembers(workspace.id, [{ userId: editorUser.id, role: 'editor' }, { userId: viewer.id, role: 'viewer' }]);
    workspaceRoleCache.clear();
    const col = await SqlCollection.create({ workspaceId: workspace.id, name: 'Linked', createdBy: editorUser.id, roles: JSON.stringify([{ userId: viewer.id, role: 'editor' }]) });
    const env = await request(server).post(`/api/workspaces/${workspace.id}/environments`).set('Cookie', `token=${token}`)
      .send({ name: 'LinkEnv', variables: [{ key: 'pw', currentValue: 'ENVSECRET', initialValue: 'ENVSECRET', type: 'secret', enabled: true }, { key: 'host', currentValue: 'h.test', initialValue: 'h.test', enabled: true }] });
    expect(env.status).toBe(201);
    // A link gives a secret value only for a name the requests use.
    await request(server).post(`/api/collections/${col.id}/requests`).set('Cookie', `token=${token}`).send({ name: 'r', method: 'GET', url: 'http://{{host}}/?q={{pw}}' }).expect(201);
    const links: string[] = [];
    const shared = async (t: string) => {
      const link = await request(server).post(`/api/share/collection/${col.id}`).set('Cookie', `token=${t}`).send({
        expiresInDays: 1, accessCode: { enabled: false },
        variables: { mode: 'environment', environmentId: env.body._id ?? env.body.id, items: [{ key: 'pw' }, { key: 'host' }], allowSecretKeys: ['pw'] },
      });
      expect(link.status).toBe(200);
      links.push(link.body.shortId);
      const page = await request(server).get(`/api/share/${link.body.shortId}`);
      expect(page.status).toBe(200);
      return JSON.stringify(page.body);
    };
    expect(await shared(token)).toContain('ENVSECRET');
    const seen = await shared(sign({ sub: viewer.id }, getJwtSecret() as string, { expiresIn: '1h' }));
    expect(seen).not.toContain('ENVSECRET');
    expect(seen).toContain('h.test');
    // The viewer's link lives only while they can edit the collection: not as a limited member, not without the grant.
    const opens = async () => (await request(server).get(`/api/share/${links[1]}`)).status;
    const as = async (role: 'viewer' | 'limited') => {
      await writeWorkspaceMembers(workspace.id, [{ userId: editorUser.id, role: 'editor' }, { userId: viewer.id, role }]);
      workspaceRoleCache.clear();
    };
    await as('limited');
    expect(await opens()).toBe(404);
    await as('viewer');
    expect(await opens()).toBe(200);
    await col.update({ roles: '[]' });
    expect(await opens()).toBe(404);
  });

  it('SEC-M2 a public link shows no credential written in an XML, GraphQL or text body; {{variables}} stay', async () => {
    const col = await SqlCollection.create({ workspaceId: workspace.id, name: 'Bodies', createdBy: editorUser.id, roles: '[]' });
    const add = (name: string, body: unknown) => request(server).post(`/api/collections/${col.id}/requests`).set('Cookie', `token=${token}`).send({ name, method: 'POST', url: 'http://x.test', body }).expect(201);
    await add('soap', { mode: 'raw', rawLanguage: 'xml', raw: '<soap:Header><wsse:Password Type="t">XMLSECRET</wsse:Password><password><![CDATA[CDATASECRET]]></password><wsse:Password>{{pw}}</wsse:Password><token><![CDATA[{{tok}}]]></token></soap:Header>' });
    await add('gql', { mode: 'graphql', graphql: { query: 'query { me }', variables: '{"userPassword":"GQLSECRET","id":"{{id}}"}' } });
    await add('gqlbad', { mode: 'graphql', graphql: { query: 'query { me }', variables: '{"password":"GQLTEXTSECRET","n":{{n}}}' } });
    await add('text', { mode: 'raw', rawLanguage: 'text', raw: 'Authorization: "Bearer TEXTSECRET"' });
    await add('form', { mode: 'raw', rawLanguage: 'text', raw: 'grant_type=password&password=FORMSECRET&user={{u}}' });
    const link = await request(server).post(`/api/share/collection/${col.id}`).set('Cookie', `token=${token}`).send({ expiresInDays: 1, accessCode: { enabled: false } });
    const seen = JSON.stringify((await request(server).get(`/api/share/${link.body.shortId}`)).body);
    for (const s of ['FORMSECRET', 'XMLSECRET', 'CDATASECRET', 'GQLSECRET', 'GQLTEXTSECRET', 'TEXTSECRET']) expect(seen).not.toContain(s);
    for (const s of ['{{pw}}', '{{tok}}', '{{id}}', '{{n}}', '{{u}}', 'grant_type=password']) expect(seen).toContain(s);
  });

  describe('WSDL-EXPORT a collection file carries its WSDL', () => {
    const wsdl = `<?xml version="1.0"?>
<wsdl:definitions name="PingSvc" targetNamespace="urn:ping" xmlns:tns="urn:ping" xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/" xmlns:xs="http://www.w3.org/2001/XMLSchema">
  <wsdl:types><xs:schema targetNamespace="urn:ping" elementFormDefault="qualified"><xs:element name="Ping" type="xs:string"/><xs:element name="Pong" type="xs:string"/></xs:schema></wsdl:types>
  <wsdl:message name="In"><wsdl:part name="p" element="tns:Ping"/></wsdl:message>
  <wsdl:message name="Out"><wsdl:part name="p" element="tns:Pong"/></wsdl:message>
  <wsdl:portType name="PT">
    <wsdl:operation name="Ping"><wsdl:input message="tns:In"/><wsdl:output message="tns:Out"/></wsdl:operation>
    <wsdl:operation name="Echo"><wsdl:input message="tns:In"/><wsdl:output message="tns:Out"/></wsdl:operation>
  </wsdl:portType>
  <wsdl:binding name="B" type="tns:PT"><soap:binding transport="http://schemas.xmlsoap.org/soap/http" style="document"/>
    <wsdl:operation name="Ping"><soap:operation soapAction="urn:ping#Ping"/><wsdl:input><soap:body use="literal"/></wsdl:input><wsdl:output><soap:body use="literal"/></wsdl:output></wsdl:operation>
    <wsdl:operation name="Echo"><soap:operation soapAction="urn:ping#Echo"/><wsdl:input><soap:body use="literal"/></wsdl:input><wsdl:output><soap:body use="literal"/></wsdl:output></wsdl:operation>
  </wsdl:binding>
  <wsdl:service name="S"><wsdl:port name="P" binding="tns:B"><soap:address location="http://x.test/ping"/></wsdl:port></wsdl:service>
</wsdl:definitions>`;
    const as = (r: request.Test) => r.set('Cookie', `token=${token}`);
    const importFile = (collection: any) => as(request(server).post('/api/collections/import')).send({ workspaceId: workspace.id, collection });
    const requestsOf = async (id: string) => (await as(request(server).get(`/api/collections/${id}/requests`))).body as any[];
    const schemasOf = async (id: string) => (await as(request(server).get(`/api/collections/${id}/schemas`))).body as any[];
    const makeWsdlCollection = async (sourceUrl?: string, content = wsdl) => {
      const res = await as(request(server).post('/api/import/wsdl')).send({ workspaceId: workspace.id, main: 'f0', files: [{ id: 'f0', name: 'ping.wsdl', content }], ...(sourceUrl ? { sourceUrl } : {}) });
      expect(res.status).toBe(200);
      return res.body as { collectionId: string; schemaId: string };
    };

    // EXPLORE-R3-WSDL-4: the WSDL tab said "Last refreshed: Never" right after the import.
    it('a WSDL import counts as its first refresh: refreshedAt / refreshedBy are set', async () => {
      const before = Date.now();
      const { collectionId } = await makeWsdlCollection('http://x.test/ping.wsdl');
      const [row] = await schemasOf(collectionId);
      expect(row.refreshedBy).toBeTruthy();
      expect(new Date(row.refreshedAt).getTime()).toBeGreaterThanOrEqual(before - 1000);
    });

    // UX-1230-28: it was saved with no order, so the tree showed it second instead of last, unlike other imports.
    it('a WSDL import lands at the end of the tree, like other imports', async () => {
      await makeWsdlCollection();
      const { collectionId } = await makeWsdlCollection();
      const all = (await as(request(server).get(`/api/workspaces/${workspace.id}/collections`))).body as { _id: string; order: number }[];
      const last = all.find((c) => c._id === collectionId)!;
      expect(all.filter((c) => c._id !== collectionId).every((c) => c.order < last.order)).toBe(true);
    });

    it('round trip: the document is in the file once, the imported requests link to a new copy and validation works', async () => {
      const { collectionId, schemaId } = await makeWsdlCollection();
      const file = (await as(request(server).get(`/api/collections/${collectionId}/export?includeSecrets=true`))).body;
      expect(file._reqspace.schemas).toHaveLength(1);
      expect(Object.keys(file._reqspace.schemas[0]).sort()).toEqual(['files', 'key', 'kind', 'name', 'sourceKind', 'sourceUrl']);
      expect(JSON.stringify(file)).not.toContain(schemaId);

      const imported = await importFile(file);
      expect(imported.status).toBe(200);
      expect(imported.body.warnings).toEqual([]);
      const list = await schemasOf(imported.body.collectionId);
      expect(list).toHaveLength(1);
      expect(list[0].id).not.toBe(schemaId);
      const before = await requestsOf(collectionId);
      const after = await requestsOf(imported.body.collectionId);
      expect(after).toHaveLength(2);
      for (const r of after) {
        const original = before.find((b) => b.name === r.name).settings.schema;
        expect(r.settings.schema).toEqual({ ...original, id: list[0].id });
        // Refresh WSDL still sees an untouched request.
        expect(generatedHash(r)).toBe(r.settings.schema.generated.hash);
      }
      const set = await as(request(server).get(`/api/schemas/${list[0].id}/validation`));
      expect(set.status).toBe(200);
      expect(Object.keys(set.body.operations)).toContain(after[0].settings.schema.operation);
    });

    it('an export without secrets masks the credentials in the stored WSDL URL and documents', async () => {
      const { collectionId } = await makeWsdlCollection('http://u:LEAKpw@x.test/ping.wsdl?token=LEAKtoken', wsdl.replace('http://x.test/ping', 'http://x.test/ping?a=1&amp;token=LEAKaddr'));
      const file = (await as(request(server).get(`/api/collections/${collectionId}/export`))).body;
      expect(file._reqspace.schemas).toHaveLength(1);
      expect(JSON.stringify(file).match(/LEAK\w+/g)).toBeNull();
      const imported = await importFile(file);
      expect(imported.body.warnings).toEqual([]);
      expect(await schemasOf(imported.body.collectionId)).toHaveLength(1);
    });

    it('a broken, oversized or unknown document is skipped with a warning and a raw schema id is never accepted', async () => {
      const { schemaId } = await makeWsdlCollection();
      const doc = (key: string, content: string) => ({ key, kind: 'wsdl', name: key, files: [{ id: 'f0', name: 'a.wsdl', content }] });
      const item = (name: string, schema: object) => ({ name, request: { method: 'POST', url: 'http://x.test' }, _reqspace: { settings: { schema } } });
      const imported = await importFile({
        info: { name: 'forged' },
        _reqspace: { schemas: [doc('good', wsdl), doc('broken', '<nope'), doc('huge', 'x'.repeat(5_000_001)), 'junk'] },
        item: [
          item('good', { ref: 'good', operation: 'S/P#Ping' }), item('broken', { ref: 'broken', operation: 'o' }),
          item('huge', { ref: 'huge', operation: 'o' }), item('unknown', { ref: 'nothing', operation: 'o' }), item('raw', { id: schemaId, operation: 'S/P#Ping' }),
        ],
      });
      expect(imported.status).toBe(200);
      expect(imported.body.warnings.join('\n')).toMatch(/broken[\s\S]*huge/);
      const list = await schemasOf(imported.body.collectionId);
      expect(list.map((s) => s.name)).toEqual(['good']);
      const links = Object.fromEntries((await requestsOf(imported.body.collectionId)).map((r) => [r.name, r.settings.schema?.id ?? null]));
      expect(links).toEqual({ good: list[0].id, broken: null, huge: null, unknown: null, raw: null });
    });

    it('a file bigger than MAX_BODY_SIZE imports, up to a limit, only for a signed-in user', async () => {
      const big = (mb: number) => ({ info: { name: `big ${mb}` }, item: [{ name: 'r', request: { method: 'GET', url: 'http://x.test', description: 'x'.repeat(mb * 1024 * 1024) } }] });
      expect((await importFile(big(6))).status).toBe(200);
      expect((await importFile(big(51))).status).toBe(413);
      // A small body: the 401 comes without reading it, and a large one still being written gets ECONNRESET.
      const anonymous = await request(server).post('/api/collections/import').send({ workspaceId: workspace.id, collection: big(0) });
      expect(anonymous.status).toBe(401);
      expect((await importFile({ info: { name: 'nul\u0000' }, item: [] })).status).toBe(400);
    });

    it('a file without WSDL data imports as before', async () => {
      const imported = await importFile({ info: { name: 'old' }, item: [{ name: 'f', item: [{ name: 'r', request: { method: 'GET', url: 'http://x.test' }, response: [{ name: 'e1', code: 200 }, { name: 'e2', code: 201 }] }] }] });
      expect(imported.body).toMatchObject({ folders: 1, requests: 1, warnings: [] });
      expect(await schemasOf(imported.body.collectionId)).toEqual([]);
      const [r] = await requestsOf(imported.body.collectionId);
      const { SqlRequestSnapshot } = await import('../db/sql-models');
      const saved = await SqlRequestSnapshot.findAll({ where: { requestId: r._id }, order: [['createdAt', 'ASC']] });
      expect(saved.map((s) => s.name)).toEqual(['e1', 'e2']);
    });
  });

  describe('find and replace', () => {
    const post = (url: string, body: object) => request(server).post(url).set('Cookie', `token=${token}`).send(body);
    const op = { kind: 'text', find: 'NEEDLE-FIND', replace: 'NEEDLE-REPLACE', matchCase: false, wholeWord: false, regex: false };

    it('is refused for a workspace viewer', async () => {
      // Earlier tests rewrite the member list; make sure the viewer is a member here.
      await writeWorkspaceMembers(workspace.id, [{ userId: editorUser.id, role: 'editor' }, { userId: (await SqlUser.findOne({ where: { email: 'viewer-narrow@example.com' } }))!.id, role: 'viewer' }]);
      const postV = (url: string, body: object) => request(server).post(url).set('Cookie', `token=${viewerToken}`).send(body);
      await postV(`/api/collections/${collNarrowed.id}/find-replace/preview`, { target: 'all', op }).expect(403);
      await postV(`/api/collections/${collNarrowed.id}/find-replace/apply`, { previewId: 'x' }).expect(403);
    });

    it('writes one audit entry with counts and field names, no values', async () => {
      const col = await SqlCollection.create({ workspaceId: workspace.id, name: 'Replace audit', createdBy: editorUser.id, roles: '[]' });
      await post(`/api/collections/${col.id}/requests`, { name: 'R', method: 'GET', url: 'http://NEEDLE-FIND.example/x', auth: { type: 'bearer', bearer: { token: 'S3CRET-NEEDLE-FIND' } } }).expect(201);
      const preview = (await post(`/api/collections/${col.id}/find-replace/preview`, { target: 'all', op }).expect(200)).body;
      expect((await post(`/api/collections/${col.id}/find-replace/apply`, { previewId: preview.previewId }).expect(200)).body).toEqual({ changed: { requests: 1, matches: 2 } });

      const { SqlAuditLog } = await import('../db/sql-models');
      let rows: any[] = [];
      for (let i = 0; i < 40 && !rows.length; i++) { // logAudit is fire-and-forget
        rows = (await SqlAuditLog.findAll({ where: { targetId: workspace.id, action: 'collection.findReplace' }, raw: true })).filter((r: any) => String(r.details).includes(col.id));
        if (!rows.length) await new Promise(r => setTimeout(r, 25));
      }
      expect(rows).toHaveLength(1);
      expect(JSON.parse(rows[0].details)).toEqual({ collectionId: col.id, folderId: null, tab: 'findReplace', target: 'all', op: 'text', requests: 1, matches: 2, fields: ['url', 'auth.bearer.token'] });
      expect(String(rows[0].details)).not.toMatch(/NEEDLE|S3CRET/);
    });

    it('limits previews to a rate a debounced typist stays under', async () => {
      const col = await SqlCollection.create({ workspaceId: workspace.id, name: 'Replace rate', createdBy: editorUser.id, roles: '[]' });
      let allowed = 0;
      while (allowed < 100 && (await post(`/api/collections/${col.id}/find-replace/preview`, { target: 'all', op })).status === 200) allowed++;
      expect(allowed).toBeGreaterThanOrEqual(25);
      expect(allowed).toBeLessThanOrEqual(40);
    });
  });

  describe('recycle bin', () => {
    const api = (method: 'get' | 'post' | 'put' | 'delete', url: string) => request(server)[method](url).set('Cookie', `token=${token}`);
    const bin = async () => (await api('get', `/api/workspaces/${workspace.id}/trash`).expect(200)).body as any[];
    const restore = (id: string) => api('post', `/api/workspaces/${workspace.id}/trash/${id}/restore`);
    const make = async (name: string) => {
      const col = (await SqlCollection.create({ workspaceId: workspace.id, name, createdBy: editorUser.id, roles: '[]' })).id as string;
      const folder = (await api('post', `/api/collections/${col}/folders`).send({ name: 'Outer' }).expect(201)).body._id as string;
      const inner = (await api('post', `/api/collections/${col}/folders`).send({ name: 'Inner', parentFolderId: folder }).expect(201)).body._id as string;
      const auth = { type: 'bearer', bearer: { token: 'KEEP-ME' } };
      const req = (await api('post', `/api/collections/${col}/requests`).send({ name: 'Deep', method: 'GET', url: 'http://x.test', folderId: inner, auth }).expect(201)).body._id as string;
      return { col, folder, inner, req };
    };

    it('a deleted folder is deleted for good: its requests go too, and it is not in the bin', async () => {
      const { col, folder, inner, req } = await make('Bin folder');
      await api('delete', `/api/folders/${folder}`).expect(200);
      await api('get', `/api/requests/${req}`).expect(404);
      expect(await SqlFolder.count({ where: { id: [folder, inner] } })).toBe(0);
      expect((await api('get', `/api/collections/${col}/folders`).expect(200)).body).toEqual([]);
      expect((await bin()).some((e) => [folder, inner, req].includes(e.itemId))).toBe(false);
    });

    it('a deleted request is deleted for good, and it is not in the bin', async () => {
      const { req } = await make('Bin request');
      await api('delete', `/api/requests/${req}`).expect(200);
      await api('get', `/api/requests/${req}`).expect(404);
      expect((await bin()).some((e) => e.itemId === req)).toBe(false);
    });

    it('a deleted request releases its attached file', async () => {
      const col = (await SqlCollection.create({ workspaceId: workspace.id, name: 'Bin files', createdBy: editorUser.id, roles: '[]' })).id as string;
      const data = Buffer.from('attachment');
      const sha256 = createHash('sha256').update(data).digest('hex');
      await FileRepository.put(workspace.id, sha256, data, 'text/plain', editorUser.id);
      const body = { mode: 'binary', binary: { sha256, filename: 'a.txt' } };
      const id = (await api('post', `/api/collections/${col}/requests`).send({ name: 'With file', method: 'POST', url: 'http://x.test', body }).expect(201)).body._id;
      await api('delete', `/api/requests/${id}`).expect(200);
      await FileRepository.collectGarbage(0);
      expect(await FileRepository.get(workspace.id, sha256)).toBeNull();
    });

    it('a deleted collection stays in the bin with everything in it, and restores as it was', async () => {
      const { col, inner, req } = await make('Bin collection');
      await api('delete', `/api/collections/${col}`).expect(200);
      const entry = (await bin()).find((e) => e.itemId === col);
      expect(entry).toMatchObject({ itemType: 'collection', name: 'Bin collection', requestCount: 1, deletedByName: 'Editor User' });
      await restore(entry._id).expect(200);

      const after = (await api('get', `/api/requests/${req}`).expect(200)).body;
      expect(after).toMatchObject({ name: 'Deep', folderId: inner });
      const folders = (await api('get', `/api/collections/${col}/folders`).expect(200)).body;
      expect(folders.map((f: any) => f.name).sort()).toEqual(['Inner', 'Outer']);
      expect((await bin()).find((e) => e.itemId === col)).toBeUndefined();
      await restore(entry._id).expect(404);
    });

    it('the bin lists collections only: folder and request entries left from before are hidden and cannot be restored', async () => {
      const { col, folder, req } = await make('Old entries');
      const old = (itemType: string, itemId: string, name: string) => SqlTrashEntry.create({
        id: randomUUID(), workspaceId: workspace.id, itemType, itemId, name, collectionId: col, location: 'Old entries',
        requestCount: 0, deletedBy: editorUser.id, deletedAt: new Date(),
      } as any);
      const oldFolder = await old('folder', folder, 'Outer');
      const oldRequest = await old('request', req, 'Deep');
      expect((await bin()).some((e) => e._id === oldFolder.id || e._id === oldRequest.id)).toBe(false);
      await restore(oldFolder.id).expect(404);
      await restore(oldRequest.id).expect(404);
    });

    it('keeps the last 100 deletions, and only an owner removes them for good', async () => {
      for (let i = 0; i < 101; i++) {
        // Straight to the repository: 200 API calls would hit the write rate limit.
        const row = await SqlCollection.create({ workspaceId: workspace.id, name: `r${i}`, createdBy: editorUser.id, roles: '[]' });
        await TrashRepository.moveToTrash(row.getDataValue('id'), editorUser.id);
      }
      const entries = await bin();
      expect(entries).toHaveLength(100);
      expect(entries[0].name).toBe('r100');
      expect(entries.some((e) => e.name === 'r0')).toBe(false);
      await api('delete', `/api/workspaces/${workspace.id}/trash/${entries[0]._id}`).expect(403);
      await api('delete', `/api/workspaces/${workspace.id}/trash`).expect(403);
    });
  });

  describe('DESCRIPTIONS: edits are limited to 100,000 characters, imported ones are kept whole', () => {
    const api = (method: 'put' | 'post' | 'get', url: string) => (request(server) as any)[method](url).set('Cookie', `token=${token}`);
    const long = 'x'.repeat(100_001);
    const fits = 'y'.repeat(100_000);

    it('saves a Markdown description on a collection, a folder and a request, and refuses one over the limit with a clear 400', async () => {
      const col = await SqlCollection.create({ workspaceId: workspace.id, name: 'Described', createdBy: editorUser.id, roles: '[]' });
      const folder = (await api('post', `/api/collections/${col.id}/folders`).send({ name: 'F' }).expect(201)).body;
      const fid = folder.id ?? folder._id;
      const created = (await api('post', `/api/collections/${col.id}/requests`).send({ name: 'R', method: 'GET', url: 'https://x.test' }).expect(201)).body;
      const rid = created.id ?? created._id;

      expect((await api('put', `/api/collections/${col.id}`).send({ description: '# Orders\n**bold**' }).expect(200)).body.description).toBe('# Orders\n**bold**');
      expect((await api('put', `/api/folders/${fid}`).send({ description: fits }).expect(200)).body.description).toHaveLength(100_000);
      expect((await api('put', `/api/requests/${rid}`).send({ description: 'Returns **201**.' }).expect(200)).body.description).toBe('Returns **201**.');

      for (const url of [`/api/collections/${col.id}`, `/api/folders/${fid}`, `/api/requests/${rid}`]) {
        const res = await api('put', url).send({ description: long });
        expect(res.status).toBe(400);
        expect(res.body).toMatchObject({ code: 'DESCRIPTION_TOO_LONG', message: 'The description is longer than 100,000 characters.' });
      }
      // Nothing of a refused save is stored.
      expect((await api('get', `/api/requests/${rid}`).expect(200)).body.description).toBe('Returns **201**.');
      expect((await SqlCollection.findByPk(col.id))!.description).toBe('# Orders\n**bold**');
    });

    it('a save that resends an unchanged longer (imported) description goes through; changing it is refused', async () => {
      const col = await SqlCollection.create({ workspaceId: workspace.id, name: 'Imported', createdBy: editorUser.id, roles: '[]', description: long });
      const req = await SqlRequest.create({ collectionId: col.id, name: 'Imported req', method: 'GET', url: 'https://x.test', description: long, createdBy: editorUser.id } as any);
      await api('put', `/api/collections/${col.id}`).send({ description: long, preRequestScript: '// ok' }).expect(200);
      await api('put', `/api/requests/${req.id}`).send({ description: long, url: 'https://y.test' }).expect(200);
      expect((await api('put', `/api/requests/${req.id}`).send({ description: long + 'z' })).status).toBe(400);
      // Shortening it under the limit is an ordinary edit.
      expect((await api('put', `/api/requests/${req.id}`).send({ description: 'short' }).expect(200)).body.description).toBe('short');
    });
  });

  describe('audit log of collection changes', () => {
    const auditFor = async (action: string, id: string) => {
      const { SqlAuditLog } = await import('../db/sql-models');
      for (let i = 0; i < 40; i++) { // logAudit is fire-and-forget
        const rows = (await SqlAuditLog.findAll({ where: { targetId: workspace.id, action }, raw: true })).filter((r: any) => String(r.details).includes(id));
        if (rows.length) return rows.map((r: any) => ({ ...r, details: JSON.parse(r.details) }));
        await new Promise(r => setTimeout(r, 25));
      }
      return [];
    };
    const api = (method: 'put' | 'post' | 'delete', url: string) => (request(server) as any)[method](url).set('Cookie', `token=${token}`);

    it('logs collection rename and a variables/auth change by field name only', async () => {
      const col = await SqlCollection.create({ workspaceId: workspace.id, name: 'Audited', createdBy: editorUser.id, roles: '[]' });
      await api('put', `/api/collections/${col.id}`).send({ name: 'Audited 2' }).expect(200);
      const renamed = await auditFor('collection.rename', col.id);
      expect(renamed[0]).toMatchObject({ userId: editorUser.id, targetType: 'Workspace' });
      expect(renamed[0].details).toMatchObject({ collectionId: col.id, from: 'Audited', to: 'Audited 2' });

      await api('put', `/api/collections/${col.id}`).send({ variables: [{ key: 'tok', value: 'S3CRET-VALUE', enabled: true }], auth: { type: 'bearer', bearer: { token: 'S3CRET-AUTH' } } }).expect(200);
      const updated = await auditFor('collection.update', col.id);
      const last = updated[updated.length - 1];
      expect(last.details.fields).toEqual(expect.arrayContaining(['variables', 'auth']));
      expect(JSON.stringify(last)).not.toMatch(/S3CRET/);
    });

    it('logs request and folder update, rename, move and delete', async () => {
      const col = await SqlCollection.create({ workspaceId: workspace.id, name: 'Audited reqs', createdBy: editorUser.id, roles: '[]' });
      const folder = (await api('post', `/api/collections/${col.id}/folders`).send({ name: 'F1' }).expect(201)).body;
      const created = (await api('post', `/api/collections/${col.id}/requests`).send({ name: 'R1', method: 'GET', url: 'http://secret-host.example/x' }).expect(201)).body;
      const rid = created.id ?? created._id;
      const fid = folder.id ?? folder._id;
      await api('put', `/api/requests/${rid}`).send({ name: 'R1b' }).expect(200);
      await api('put', `/api/requests/${rid}`).send({ url: 'http://other.example/y', body: { mode: 'raw', raw: 'BODY-SECRET' } }).expect(200);
      // [UI-S6] a save that resends unchanged fields logs only the fields that changed
      await api('put', `/api/requests/${rid}`).send({ url: 'http://other.example/y', method: 'POST' }).expect(200);
      await api('put', `/api/requests/${rid}`).send({ folderId: fid }).expect(200);
      await api('put', `/api/folders/${fid}`).send({ name: 'F1b' }).expect(200);
      await api('delete', `/api/requests/${rid}`).expect(200);
      await api('delete', `/api/folders/${fid}`).expect(200);

      expect((await auditFor('request.create', rid))[0].details).toMatchObject({ requestId: rid, requestName: 'R1' });
      expect((await auditFor('request.rename', rid))[0].details).toMatchObject({ requestId: rid, from: 'R1', to: 'R1b' });
      const upd = (await auditFor('request.update', rid))[0];
      expect(upd.details.fields).toEqual(expect.arrayContaining(['url', 'body']));
      expect(JSON.stringify(upd)).not.toMatch(/BODY-SECRET|other\.example/);
      const onlyMethod = (await auditFor('request.update', rid)).find((a: any) => a.details.fields.length === 1 && a.details.fields[0] === 'method');
      expect(onlyMethod).toBeTruthy();
      expect((await auditFor('request.move', rid))[0].details).toMatchObject({ requestId: rid, folderId: fid, toName: 'F1' }); // R6-ACTIVITY-WORDING: where it went
      expect((await auditFor('folder.rename', fid))[0].details).toMatchObject({ folderId: fid, from: 'F1', to: 'F1b' });
      expect((await auditFor('request.delete', rid))[0].details).toMatchObject({ requestId: rid });
      expect((await auditFor('folder.delete', fid))[0].details).toMatchObject({ folderId: fid });
      await api('delete', `/api/collections/${col.id}`).expect(200);
      expect((await auditFor('collection.delete', col.id))[0].details).toMatchObject({ collectionId: col.id, name: 'Audited reqs' }); // UX-1230-37
    });
  });
});

describe('POST /api/workspaces/:id/import-local (a guest\'s browser data moves into a workspace)', () => {
  const server = loopbackServer(app);
  let editor: any; let viewer: any; let workspace: any; let editorToken: string; let viewerToken: string;
  const uuid = () => randomUUID();
  const post = (token: string, body: unknown) => request(server).post(`/api/workspaces/${workspace.id}/import-local`).set('Cookie', `token=${token}`).send(body as any);
  const payload = (over: Record<string, unknown> = {}) => {
    const c = uuid(); const f = uuid(); const r = uuid();
    return {
      migrationId: uuid(),
      collections: [{ id: c, name: 'Moved', order: 0, auth: { type: 'bearer', bearer: { token: 'tok-1' } } }],
      folders: [{ id: f, collectionId: c, parentFolderId: null, name: 'F', order: 0 }],
      requests: [{ id: r, collectionId: c, folderId: f, name: 'R', method: 'GET', url: 'http://x.test', order: 0 }],
      snapshots: [{ id: uuid(), requestId: r, name: 's', request: { method: 'GET', url: 'http://x.test' }, response: { status: 200, statusText: 'OK', headers: {}, body: 'ok', responseTime: 1, size: 2 } }],
      environments: [{ id: uuid(), name: 'E', variables: [{ key: 'a', value: '1', enabled: true }] }],
      globalVariables: [{ key: 'g', value: 'local' }, { key: 'h', value: 'local' }],
      history: [{ id: uuid(), method: 'GET', url: 'http://x.test', statusCode: 200, createdAt: new Date().toISOString(), requestSnapshot: { method: 'GET', url: 'http://x.test' }, responseSnapshot: { status: 200, body: 'ok' } }],
      settings: { favoriteRequests: { local: [r] }, pinnedCollections: { local: [c] }, timeout: 5 },
      ...over,
    };
  };

  beforeAll(async () => {
    _setDbStatusForTest('ok');
    initSequelize({ type: 'sqlite', storagePath: ':memory:' });
    initSqlModels();
    await getSequelize().sync();
    await SystemConfigRepository.ensure();
    const tag = randomUUID();
    editor = await SqlUser.create({ name: 'Mover', email: `mover-${tag}@example.com`, passwordHash: 'hash', settings: JSON.stringify({ timeout: 30 }) });
    viewer = await SqlUser.create({ name: 'Viewer', email: `mover-viewer-${tag}@example.com`, passwordHash: 'hash' });
    workspace = await SqlWorkspace.create({ name: 'Move target', ownerId: editor.id });
    await writeWorkspaceMembers(workspace.id, [{ userId: editor.id, role: 'editor' }, { userId: viewer.id, role: 'viewer' }]);
    editorToken = sign({ sub: editor.id }, getJwtSecret() as string, { expiresIn: '1h' });
    viewerToken = sign({ sub: viewer.id }, getJwtSecret() as string, { expiresIn: '1h' });
  });

  it('needs write access to the workspace', async () => {
    expect((await post(viewerToken, payload())).status).toBe(403);
    expect((await request(server).post(`/api/workspaces/${workspace.id}/import-local`).send(payload())).status).toBe(401);
  });

  it('rejects what is not the expected shape, and attached files', async () => {
    expect((await post(editorToken, { ...payload(), surprise: 1 })).status).toBe(400);
    expect((await post(editorToken, payload({ migrationId: 'not-a-uuid' }))).status).toBe(400);
    const p: any = payload();
    p.requests[0].body = { mode: 'binary', binary: { sha256: 'a'.repeat(64) } };
    expect((await post(editorToken, p)).status).toBe(400);
    expect(await SqlCollection.count({ where: { workspaceId: workspace.id } })).toBe(0);
  });

  it('[ENV-COLOR] a guest\'s environment color and "ask before sending" move along', async () => {
    const name = `moved-${uuid()}`;
    const p = payload({ environments: [{ id: uuid(), name, variables: [], color: 'purple', askBeforeSend: 'all' }] });
    expect((await post(editorToken, p)).status).toBe(201);
    const { EnvironmentRepository } = await import('../repositories/EnvironmentRepository');
    expect((await EnvironmentRepository.findByWorkspace(workspace.id)).find((e) => e.name === name)).toMatchObject({ color: 'purple', askBeforeSend: 'all' });
    expect((await post(editorToken, payload({ environments: [{ id: uuid(), name: 'x', variables: [], color: 'mauve' }] }))).status).toBe(400);
    // Leave the workspace as the next tests expect it.
    const { SqlEnvironment, SqlCollection: C } = await import('../db/sql-models');
    await SqlEnvironment.destroy({ where: { workspaceId: workspace.id } });
    await C.destroy({ where: { workspaceId: workspace.id } });
    await SqlUser.update({ settings: JSON.stringify({ timeout: 30 }) }, { where: { id: editor.id } });
  });

  it('keeps the guest\'s ids, the tree, the favorites; the account\'s settings and existing global variables win', async () => {
    const p: any = payload();
    await request(server).put(`/api/workspaces/${workspace.id}/global-environment`).set('Cookie', `token=${editorToken}`).send({ variables: [{ key: 'g', value: 'workspace' }] });
    const res = await post(editorToken, p);
    expect(res.status).toBe(201);
    expect(res.body.counts).toEqual({ collections: 1, folders: 1, requests: 1, snapshots: 1, environments: 1, history: 1 });
    expect(res.body.idMap.collections).toEqual({});
    expect(res.body.skippedGlobalKeys).toEqual(['g']);
    expect((await SqlCollection.findByPk(p.collections[0].id))?.workspaceId).toBe(workspace.id);
    expect((await SqlRequest.findByPk(p.requests[0].id))?.folderId).toBe(p.folders[0].id);
    const globals = (await request(server).get(`/api/workspaces/${workspace.id}/global-environment`).set('Cookie', `token=${editorToken}`)).body.variables;
    expect(globals).toEqual([{ key: 'g', value: 'workspace' }, { key: 'h', value: 'local' }]);
    const settings = (await SqlUser.findByPk(editor.id))!.settings as any;
    const parsed = typeof settings === 'string' ? JSON.parse(settings) : settings;
    expect(parsed.timeout).toBe(30);
    expect(parsed.favoriteRequests[workspace.id]).toEqual([p.requests[0].id]);
    expect(parsed.pinnedCollections[workspace.id]).toEqual([p.collections[0].id]);
  });

  it('never overwrites a row: an id already taken gets a new one, returned in the id map', async () => {
    const p: any = payload();
    const taken = await SqlCollection.create({ id: p.collections[0].id, workspaceId: workspace.id, name: 'Mine', createdBy: editor.id, roles: '[]' });
    const res = await post(editorToken, p);
    expect(res.status).toBe(201);
    const next = res.body.idMap.collections[p.collections[0].id];
    expect(next).toMatch(/^[0-9a-f-]{36}$/);
    expect((await SqlCollection.findByPk(taken.id))?.name).toBe('Mine');
    expect((await SqlCollection.findByPk(next))?.name).toBe('Moved');
    expect((await SqlRequest.findByPk(p.requests[0].id))?.collectionId).toBe(next);
  });

  it('a retry with the same migration id returns the first answer and writes nothing twice', async () => {
    const p: any = payload();
    const first = await post(editorToken, p);
    const before = await SqlCollection.count();
    const again = await post(editorToken, p);
    expect(again.status).toBe(200);
    expect(again.body).toEqual(first.body);
    expect(await SqlCollection.count()).toBe(before);
    // a member without write access cannot use it either
    expect((await post(viewerToken, p)).status).toBe(403);
  });
});

describe("rbac-role-cache", () => {
const server = loopbackServer(app);

describe('workspace role cache invalidation', () => {
  let owner: any;
  let member: any;
  let workspace: any;
  let collection: any;
  let ownerToken: string;
  let memberToken: string;

  beforeAll(async () => {
    _setDbStatusForTest('ok');
    initSequelize({ type: 'sqlite', storagePath: ':memory:' });
    initSqlModels();
    await getSequelize().sync();
    await SystemConfigRepository.ensure();

    const suffix = randomUUID();
    owner = await SqlUser.create({
      name: 'Role Cache Owner',
      email: `role-cache-owner-${suffix}@example.com`,
      passwordHash: 'hash',
      isSuperAdmin: false,
    });
    member = await SqlUser.create({
      name: 'Role Cache Member',
      email: `role-cache-member-${suffix}@example.com`,
      passwordHash: 'hash',
      isSuperAdmin: false,
    });

    workspace = await SqlWorkspace.create({
      name: 'Role Cache Workspace',
      ownerId: owner.id,
      isPublic: false,
    });
    await writeWorkspaceMembers(workspace.id, [
      { userId: owner.id, role: 'owner', joinedAt: new Date().toISOString() },
      { userId: member.id, role: 'viewer', joinedAt: new Date().toISOString() },
    ]);

    collection = await SqlCollection.create({
      workspaceId: workspace.id,
      name: 'Role Cache Collection',
      createdBy: owner.id,
      roles: '[]',
    });

    const secret = getJwtSecret() as string;
    ownerToken = sign({ sub: owner.id }, secret, { expiresIn: '1h' });
    memberToken = sign({ sub: member.id }, secret, { expiresIn: '1h' });
  });

  afterAll(async () => {
    if (workspace?.id) await SqlCollection.destroy({ where: { workspaceId: workspace.id } });
    if (workspace?.id) await SqlWorkspace.destroy({ where: { id: workspace.id } });
    if (member?.id) await SqlUser.destroy({ where: { id: member.id } });
    if (owner?.id) await SqlUser.destroy({ where: { id: owner.id } });
  });

  it('allows a collection rename immediately after a cached viewer is promoted to editor', async () => {
    const cached = await request(server)
      .get(`/api/workspaces/${workspace.id}`)
      .set('Cookie', `token=${memberToken}`);
    expect(cached.status).toBe(200);

    const promoted = await request(server)
      .put(`/api/workspaces/${workspace.id}/members/${member.id}`)
      .set('Cookie', `token=${ownerToken}`)
      .send({ role: 'editor' });
    expect(promoted.status).toBe(200);

    const renamed = await request(server)
      .put(`/api/collections/${collection.id}`)
      .set('Cookie', `token=${memberToken}`)
      .send({ name: 'Renamed By Promoted Editor' });
    expect(renamed.status).toBe(200);
    expect(renamed.body.name).toBe('Renamed By Promoted Editor');
  });

  it('denies workspace access immediately after a cached editor is removed', async () => {
    const cached = await request(server)
      .get(`/api/workspaces/${workspace.id}`)
      .set('Cookie', `token=${memberToken}`);
    expect(cached.status).toBe(200);

    const removed = await request(server)
      .delete(`/api/workspaces/${workspace.id}/members/${member.id}`)
      .set('Cookie', `token=${ownerToken}`);
    expect(removed.status).toBe(200);

    const after = await request(server)
      .get(`/api/workspaces/${workspace.id}`)
      .set('Cookie', `token=${memberToken}`);
    expect(after.status).toBe(403);
  });

  // RT-H1: the role / super-admin caches are per pod, so a change must be broadcast to the other pods.
  describe('cross-pod invalidation', () => {
    let spy: jest.SpyInstance;
    beforeEach(() => { redisState.adapter = 'active'; spy = jest.spyOn(io, 'serverSideEmit').mockImplementation((() => true) as any); });
    afterEach(() => { redisState.adapter = 'off'; spy.mockRestore(); });
    const receive = (op: unknown) => (io.of('/') as any)._onServerSideEmit(['cache:invalidate', op]);

    it('broadcasts when a member role changes', async () => {
      await writeWorkspaceMembers(workspace.id, [
        { userId: owner.id, role: 'owner', joinedAt: new Date().toISOString() },
        { userId: member.id, role: 'editor', joinedAt: new Date().toISOString() },
      ]);
      const res = await request(server)
        .put(`/api/workspaces/${workspace.id}/members/${member.id}`)
        .set('Cookie', `token=${ownerToken}`)
        .send({ role: 'viewer' });
      expect(res.status).toBe(200);
      expect(spy).toHaveBeenCalledWith('cache:invalidate', expect.objectContaining({ cache: 'role', op: 'delete', key: `${member.id}:${workspace.id}` }));
    });

    it('clears the local caches when another pod broadcasts', () => {
      workspaceRoleCache.set('u1:w1', 'editor');
      workspaceRoleCache.set('u2:w1', 'viewer');
      superAdminCache.set('u1', true);
      receive({ cache: 'role', op: 'suffix', key: ':w1' });
      receive({ cache: 'superAdmin', op: 'delete', key: 'u1' });
      expect(workspaceRoleCache.get('u1:w1')).toBeUndefined();
      expect(workspaceRoleCache.get('u2:w1')).toBeUndefined();
      expect(superAdminCache.get('u1')).toBeUndefined();
      expect(spy).not.toHaveBeenCalled(); // a received invalidation is not re-broadcast
    });
  });
});
});

// ── COLLECTION-ACCESS (docs/plans/collection-access-spec.md): who in the workspace can open each collection ──
describe('COLLECTION-ACCESS per-collection access', () => {
  const server = loopbackServer(app);
  const { effectiveRole } = require('../utils/collectionAccess') as typeof import('../utils/collectionAccess');
  const U: Record<string, any> = {};
  const T: Record<string, string> = {};
  let ws: any; let open: any; let shut: any; let raised: any;
  let openReq: any; let shutReq: any; let shutFolder: any; let raisedReq: any;
  const as = (who: string) => ({
    get: (url: string) => request(server).get(url).set('Cookie', `token=${T[who]}`),
    put: (url: string, body?: any) => request(server).put(url).set('Cookie', `token=${T[who]}`).send(body),
    post: (url: string, body?: any) => request(server).post(url).set('Cookie', `token=${T[who]}`).send(body),
    del: (url: string) => request(server).delete(url).set('Cookie', `token=${T[who]}`),
  });
  const list = (...entries: any[]) => JSON.stringify(entries);

  beforeAll(async () => {
    _setDbStatusForTest('ok');
    initSequelize({ type: 'sqlite', storagePath: ':memory:' });
    initSqlModels();
    await getSequelize().sync();
    await SystemConfigRepository.ensure();
    // This suite makes more than the 300 writes a minute one address may send.
    systemConfigCache.delete('global'); // the config cached by an earlier suite belongs to another database
    await SystemConfigRepository.ensure();
    await SystemConfigRepository.updateConfig({ server: { rateLimit: { mutationMax: 100000 } } });
    const tag = randomUUID().slice(0, 8);
    for (const k of ['owner', 'editor', 'editor2', 'viewer', 'limited', 'limited2', 'outsider']) {
      U[k] = await SqlUser.create({ name: `CA ${k}`, email: `ca-${k}-${tag}@example.com`, passwordHash: 'hash' });
      T[k] = sign({ sub: U[k].id }, getJwtSecret() as string, { expiresIn: '1h' });
    }
    ws = await SqlWorkspace.create({ name: 'Acme team', ownerId: U.owner.id });
    await writeWorkspaceMembers(ws.id, [
      { userId: U.owner.id, role: 'owner' }, { userId: U.editor.id, role: 'editor' }, { userId: U.editor2.id, role: 'editor' },
      { userId: U.viewer.id, role: 'viewer' }, { userId: U.limited.id, role: 'limited' }, { userId: U.limited2.id, role: 'limited' },
    ]);
    open = await SqlCollection.create({ workspaceId: ws.id, name: 'Orders API', createdBy: U.owner.id, roles: '[]' });
    // Shared with a limited member (Can edit); a grant of Can view to the editor is stored but changes nothing (a grant only
    // raises). limited2 has no grant, so cannot open it.
    shut = await SqlCollection.create({ workspaceId: ws.id, name: 'Payments API', createdBy: U.owner.id,
      roles: list({ userId: U.editor.id, role: 'viewer' }, { userId: U.limited.id, role: 'editor' }) } as any);
    // Open to everyone, and the viewer is raised to Can edit on it (owner decision Q3).
    raised = await SqlCollection.create({ workspaceId: ws.id, name: 'Partners API', createdBy: U.owner.id, roles: list({ userId: U.viewer.id, role: 'editor' }) });
    const { SqlFolder } = await import('../db/sql-models');
    shutFolder = await SqlFolder.create({ collectionId: shut.id, name: 'Cards' });
    openReq = await SqlRequest.create({ collectionId: open.id, name: 'Get order', method: 'GET', url: 'http://x.test/o', createdBy: U.owner.id });
    shutReq = await SqlRequest.create({ collectionId: shut.id, folderId: shutFolder.id, name: 'Charge card', method: 'POST', url: 'http://x.test/p', createdBy: U.owner.id });
    raisedReq = await SqlRequest.create({ collectionId: raised.id, name: 'List partners', method: 'GET', url: 'http://x.test/q', createdBy: U.owner.id });
  });

  describe('the rule (effective access)', () => {
    const c = (access: string, roles: any[] = []) => ({ workspaceId: 'w', access, roles });
    it.each([
      ['owner always edits', 'owner', c('everyone'), 'owner'],
      ['the grant raises a viewer', 'viewer', c('everyone', [{ userId: 'u', role: 'editor' }]), 'editor'],
      ['the grant never lowers an editor', 'editor', c('everyone', [{ userId: 'u', role: 'viewer' }]), 'editor'],
      ['a grant equal to the workspace role changes nothing', 'viewer', c('everyone', [{ userId: 'u', role: 'viewer' }]), 'viewer'],
      ['an old "listed" collection is open to everyone: the workspace role', 'editor', c('listed'), 'editor'],
      ['an old "listed" collection: a viewer still views it', 'viewer', c('listed', [{ userId: 'u', role: 'viewer' }]), 'viewer'],
      ['an old grant of owner counts as editor, and raises a viewer', 'viewer', c('everyone', [{ userId: 'u', role: 'owner' }]), 'editor'],
      ['open to everyone: the workspace role', 'editor', c('everyone'), 'editor'],
      ['open to everyone: a viewer views', 'viewer', c('everyone'), 'viewer'],
      ['limited, not listed: nothing, even open to everyone', 'limited', c('everyone'), null],
      ['limited, listed: the access in the list', 'limited', c('everyone', [{ userId: 'u', role: 'editor' }]), 'editor'],
      ['not a member: nothing', null, c('everyone'), null],
      ['an email invite is not the user', 'viewer', c('everyone', [{ email: 'u@x.test', role: 'editor' }]), 'viewer'],
      ['a limited member with a Can view grant views', 'limited', c('everyone', [{ userId: 'u', role: 'viewer' }]), 'viewer'],
    ])('%s', (_label, wsRole, col, expected) => {
      expect(effectiveRole('u', wsRole as any, col as any)).toBe(expected);
    });
    it('a super admin always has full access', () => expect(effectiveRole('u', null, c('everyone') as any, true)).toBe('owner'));
  });

  describe('tree and lists show only what the person can open', () => {
    const names = (res: any) => res.body.collections.map((x: any) => x.name).sort();
    it('a full member sees every collection, at least at their workspace role; the list is not sent', async () => {
      const res = await as('viewer').get(`/api/workspaces/${ws.id}/tree`).expect(200);
      expect(names(res)).toEqual(['Orders API', 'Partners API', 'Payments API']);
      expect(res.body.requests.map((r: any) => r._id)).toContain(shutReq.id);
      expect(res.body.folders.map((f: any) => f._id)).toContain(shutFolder.id);
      for (const col of res.body.collections) expect(col.roles).toBeUndefined();
      expect(res.body.collections.find((x: any) => x.name === 'Partners API').myRole).toBe('editor');
      expect(res.body.collections.find((x: any) => x.name === 'Orders API').myRole).toBe('viewer');
    });
    it('a limited member sees only the collections shared with them, with the access shown in the list', async () => {
      const res = await as('limited').get(`/api/workspaces/${ws.id}/tree`).expect(200);
      expect(names(res)).toEqual(['Payments API']);
      expect(res.body.collections[0]).toEqual(expect.objectContaining({ access: 'everyone', myRole: 'editor' }));
      expect(names({ body: { collections: (await as('limited').get(`/api/workspaces/${ws.id}/collections`).expect(200)).body } })).toEqual(['Payments API']);
    });
    it('the owner sees everything; an editor edits every collection, also one with a lower grant; a limited member without a grant sees none', async () => {
      expect(names(await as('owner').get(`/api/workspaces/${ws.id}/tree`).expect(200))).toEqual(['Orders API', 'Partners API', 'Payments API']);
      const ed = await as('editor').get(`/api/workspaces/${ws.id}/tree`).expect(200);
      expect(ed.body.collections.find((x: any) => x.name === 'Payments API').myRole).toBe('editor'); // a Can view grant never lowers
      expect(names(await as('editor2').get(`/api/workspaces/${ws.id}/tree`).expect(200))).toEqual(['Orders API', 'Partners API', 'Payments API']);
      expect(names(await as('limited2').get(`/api/workspaces/${ws.id}/tree`).expect(200))).toEqual([]);
    });
    it('a non-member sees nothing', async () => {
      expect((await as('outsider').get(`/api/workspaces/${ws.id}/tree`)).status).toBe(403);
    });
  });

  // F2P: before collection access, folder and request routes ignored the collection entirely.
  describe('every read and write path checks the collection', () => {
    it('folders and requests of a collection the caller cannot open are not found', async () => {
      const v = as('limited2');
      expect((await v.get(`/api/collections/${shut.id}/folders`)).status).toBe(404);
      expect((await v.get(`/api/collections/${shut.id}/requests`)).status).toBe(404);
      expect((await v.get(`/api/requests/${shutReq.id}`)).status).toBe(404);
      expect((await v.post(`/api/requests/${shutReq.id}/comments`, { text: 'hi' })).status).toBe(404);
      const e2 = as('limited2');
      expect((await e2.put(`/api/requests/${shutReq.id}`, { name: 'x' })).status).toBe(404);
      expect((await e2.put(`/api/folders/${shutFolder.id}`, { name: 'x' })).status).toBe(404);
      expect((await e2.del(`/api/folders/${shutFolder.id}`)).status).toBe(404);
      expect((await e2.del(`/api/requests/${shutReq.id}`)).status).toBe(404);
      expect((await e2.post(`/api/collections/${shut.id}/requests`, { name: 'x', method: 'GET', url: 'http://x.test' })).status).toBe(404);
      expect((await e2.put(`/api/collections/${shut.id}`, { name: 'x' })).status).toBe(404);
      expect((await SqlRequest.findByPk(shutReq.id))!.name).toBe('Charge card');
    });
    it('a workspace viewer without a grant has every collection read-only; a Can view grant never lowers an editor', async () => {
      const e = as('viewer');
      expect((await e.get(`/api/requests/${shutReq.id}`)).status).toBe(200);
      expect((await e.put(`/api/requests/${shutReq.id}`, { name: 'x' })).status).toBe(403);
      expect((await e.put(`/api/folders/${shutFolder.id}`, { name: 'x' })).status).toBe(403);
      expect((await e.del(`/api/requests/${shutReq.id}`)).status).toBe(403);
      expect((await e.post(`/api/collections/${shut.id}/folders`, { name: 'x' })).status).toBe(403);
      expect((await e.post(`/api/requests/${shutReq.id}/comments`, { text: 'a viewer may comment' })).status).toBe(200);
      // F2P ACCESS-ONLY-RAISE: the editor has a stored Can view grant on this collection and still edits it.
      const ed = as('editor');
      expect((await ed.put(`/api/requests/${shutReq.id}`, { description: 'editor edits despite the Can view grant' })).status).toBe(200);
      expect((await ed.post(`/api/collections/${shut.id}/folders`, { name: 'by editor' })).status).toBe(201);
    });
    it('the list raises: a workspace viewer with Can edit edits that collection (and only that one)', async () => {
      const v = as('viewer');
      expect((await v.put(`/api/requests/${raisedReq.id}`, { name: 'Renamed by viewer' })).status).toBe(200);
      expect((await v.put(`/api/requests/${openReq.id}`, { name: 'x' })).status).toBe(403);
    });
    it('a limited member edits what is shared with Can edit and nothing else', async () => {
      const l = as('limited');
      expect((await l.put(`/api/requests/${shutReq.id}`, { description: 'by limited' })).status).toBe(200);
      expect((await l.get(`/api/requests/${openReq.id}`)).status).toBe(404);
      expect((await l.post(`/api/workspaces/${ws.id}/collections`, { name: 'New' })).status).toBe(403);
    });
    it('a move needs Can edit on both ends, and the target must be openable', async () => {
      expect((await as('viewer').put(`/api/requests/${openReq.id}`, { collectionId: shut.id })).status).toBe(403);
      expect((await as('limited2').put(`/api/requests/${openReq.id}`, { collectionId: shut.id })).status).toBe(404);
      expect((await SqlRequest.findByPk(openReq.id))!.collectionId).toBe(open.id);
    });
    it('copy with saved responses, export, docs and fork refuse a collection the caller cannot open', async () => {
      const e2 = as('limited2');
      expect((await e2.post(`/api/collections/${open.id}/requests`, { name: 'copy', method: 'GET', url: 'http://x.test', copySnapshotsFrom: shutReq.id })).status).toBe(404);
      expect((await e2.get(`/api/collections/${shut.id}/export`)).status).toBe(404);
      expect((await e2.get(`/api/share/collection/${shut.id}/docs-export`)).status).toBe(404);
      const personal = await SqlWorkspace.create({ name: 'mine', ownerId: U.limited2.id, isPersonal: true } as any);
      await writeWorkspaceMembers(personal.id, [{ userId: U.limited2.id, role: 'owner' }]);
      expect((await e2.post(`/api/collections/${shut.id}/fork`, { targetWorkspaceId: personal.id })).status).toBe(404);
      expect((await e2.get(`/api/collections/${shut.id}/fork-status`)).status).toBe(404);
    });
    it('public links: only full members with Can edit create them; a limited member cannot', async () => {
      expect((await as('limited2').post(`/api/share/collection/${shut.id}`, { expiresInDays: 7 })).status).toBe(404);
      expect((await as('viewer').post(`/api/share/collection/${shut.id}`, { expiresInDays: 7 })).status).toBe(403);
      expect((await as('limited').post(`/api/share/collection/${shut.id}`, { expiresInDays: 7 })).status).toBe(403);
      expect((await as('limited').get(`/api/share/collection/${shut.id}/links`)).status).toBe(403);
      expect((await as('viewer').post(`/api/share/collection/${raised.id}`, { expiresInDays: 7 })).status).toBe(200);
    });
    it('R6-SHARE-REASON: a collection the caller can only view says so when they try to share or sync it', async () => {
      // ACCESS-ONLY-RAISE: a grant never lowers an editor, so only a workspace viewer is view-only now.
      const wsViewer = await as('viewer').post(`/api/share/collection/${open.id}`, { expiresInDays: 7 });
      expect(wsViewer.body.message).toBe('You can only view “Orders API”, so you can\'t share it.');
      const sync = await as('viewer').post(`/api/collections/${open.id}/sync-upstream`, {});
      expect(sync.status).toBe(403);
      expect(sync.body.message).toBe('You can only view “Orders API”, so you can\'t sync it.');
    });
    it('R6-EXISTENCE-ORACLE: a non-member gets the same 404 for a real id and a random one', async () => {
      const random = randomUUID();
      const probes = [
        () => as('outsider').get(`/api/requests/${openReq.id}`), () => as('outsider').get(`/api/requests/${random}`),
        () => as('outsider').put(`/api/folders/${shutFolder.id}`, { name: 'x' }), () => as('outsider').put(`/api/folders/${random}`, { name: 'x' }),
        () => as('outsider').get(`/api/collections/${open.id}/requests`), () => as('outsider').get(`/api/collections/${random}/requests`),
      ];
      for (const probe of probes) {
        const res = await probe();
        expect({ status: res.status, message: res.body.message }).toEqual({ status: 404, message: 'Item not found' });
      }
    });
    it('saved responses of a collection the caller cannot open are not listed or served', async () => {
      const snap = { name: 'ok', request: { method: 'POST', url: 'http://x.test/p' }, response: { status: 200, statusText: 'OK', headers: {}, body: '{}', responseTime: 1, size: 2 } };
      const made = await as('owner').post(`/api/requests/${shutReq.id}/snapshots`, snap).expect(201);
      const ids = (await as('limited2').get(`/api/workspaces/${ws.id}/snapshots`).expect(200)).body.map((s: any) => s._id);
      expect(ids).not.toContain(made.body._id);
      expect((await as('limited2').get(`/api/snapshots/${made.body._id}`)).status).toBe(404);
      expect((await as('limited').get(`/api/workspaces/${ws.id}/snapshots`).expect(200)).body.map((s: any) => s._id)).toContain(made.body._id);
    });
    it('history stays, but an entry from a collection the person cannot open is not linked to it', async () => {
      const { SqlHistory } = await import('../db/sql-models');
      const h = await SqlHistory.create({ userId: U.limited2.id, workspaceId: ws.id, method: 'POST', url: 'http://x.test/p', statusCode: 200,
        requestData: JSON.stringify({ method: 'POST', url: 'http://x.test/p', name: 'Charge card', requestId: shutReq.id }), responseData: '{}' } as any);
      const row = (await as('limited2').get(`/api/workspaces/${ws.id}/history`).expect(200)).body.items.find((i: any) => i._id === h.id);
      expect(row.noAccess).toEqual({ collectionName: 'Payments API' });
      expect(row.requestSnapshot.requestId).toBeUndefined();
      expect((await as('limited2').get(`/api/history/${h.id}`).expect(200)).body.requestSnapshot.requestId).toBeUndefined();
      expect((await as('limited2').post(`/api/history/${h.id}/save`, { collectionId: shut.id })).status).toBe(404);
    });
    it('the activity log and the recycle bin show every collection to full members, and nothing to a limited member', async () => {
      const gone = await SqlRequest.create({ collectionId: shut.id, name: 'To bin', method: 'GET', url: 'http://x.test/b', createdBy: U.owner.id });
      await as('owner').del(`/api/requests/${gone.id}`).expect(200);
      const binned = await SqlCollection.create({ workspaceId: ws.id, name: 'Binned', createdBy: U.owner.id, roles: '[]' });
      await as('owner').del(`/api/collections/${binned.id}`).expect(200);
      await new Promise((r) => setTimeout(r, 50));
      // A limited member has no Activity or Recycle bin; every full member sees every collection's entries.
      expect((await as('limited2').get(`/api/workspaces/${ws.id}/activity`)).status).toBe(403);
      expect((await as('limited2').get(`/api/workspaces/${ws.id}/trash`)).status).toBe(403);
      for (const who of ['viewer', 'owner']) {
        expect((await as(who).get(`/api/workspaces/${ws.id}/activity`).expect(200)).body.some((a: any) => a.details?.collectionId === shut.id)).toBe(true);
        expect((await as(who).get(`/api/workspaces/${ws.id}/trash`).expect(200)).body.some((e: any) => e.itemId === binned.id)).toBe(true);
      }
    });
    it('[ENV-COLOR] a viewer and a limited member see the color and the question setting but cannot change them', async () => {
      const { SqlEnvironment } = await import('../db/sql-models');
      const env = await SqlEnvironment.create({ workspaceId: ws.id, name: 'env-color', createdBy: U.owner.id, variables: '[]', color: 'red', askBeforeSend: 'changes' } as any);
      const seen = (await as('viewer').get(`/api/workspaces/${ws.id}/environments`).expect(200)).body.find((e: any) => e._id === env.id);
      expect(seen).toMatchObject({ color: 'red', askBeforeSend: 'changes' });
      for (const who of ['viewer', 'limited']) expect((await as(who).put(`/api/environments/${env.id}`, { color: null, askBeforeSend: null })).status).toBe(403);
      await env.destroy();
    });
    it('a limited member reads environments and Globals like a viewer: secret values blank, no changes', async () => {
      const { SqlEnvironment } = await import('../db/sql-models');
      const env = await SqlEnvironment.create({ workspaceId: ws.id, name: 'Dev', createdBy: U.owner.id,
        variables: JSON.stringify([{ key: 'baseUrl', value: 'http://x.test', enabled: true }, { key: 'token', value: 'S3CRET', enabled: true, type: 'secret' }]) } as any);
      // Limited members read only environments attached to a collection shared with them (collection-environment-spec).
      expect((await as('limited').get(`/api/workspaces/${ws.id}/environments`).expect(200)).body.map((e: any) => e._id)).not.toContain(env.id);
      await as('owner').put(`/api/collections/${shut.id}/environments`, { environmentIds: [env.id] }).expect(200);
      const envs = (await as('limited').get(`/api/workspaces/${ws.id}/environments`).expect(200)).body;
      const vars = envs.find((e: any) => e._id === env.id).variables;
      expect(vars.find((v: any) => v.key === 'baseUrl').value).toBe('http://x.test');
      expect(vars.find((v: any) => v.key === 'token').value).toBe('');
      expect((await as('limited').get(`/api/workspaces/${ws.id}/global-environment`)).status).toBe(200);
      expect((await as('limited').put(`/api/environments/${env.id}`, { name: 'x' })).status).toBe(403);
      expect((await as('limited').get(`/api/workspaces/${ws.id}`)).status).toBe(200);
      await as('owner').put(`/api/collections/${shut.id}/environments`, { environmentIds: [] }).expect(200);
    });
  });

  // L13: an email invite waits for the person to accept it. Returns the invite they see.
  const myInvite = async (t: string) =>
    (await request(server).get('/api/invites').set('Cookie', `token=${t}`).expect(200)).body.find((i: any) => i.workspaceId === ws.id);
  const answer = (t: string, id: string, what = 'accept') => request(server).post(`/api/invites/${id}/${what}`).set('Cookie', `token=${t}`).send({});

  describe('Share > People (the access API)', () => {
    let fresh: any;
    beforeEach(async () => {
      fresh = await SqlCollection.create({ workspaceId: ws.id, name: `Fresh ${randomUUID().slice(0, 4)}`, createdBy: U.owner.id, roles: '[]' });
    });
    const emitted = () => {
      const calls: Array<{ room: any; event: string; data: any }> = [];
      const spy = jest.spyOn(io, 'to').mockImplementation(((room: any) => {
        const op: any = { emit: (event: string, data: any) => { calls.push({ room, event, data }); return true; }, except: () => op };
        return op;
      }) as any);
      return { calls, restore: () => spy.mockRestore() };
    };

    it('workspace editors with Can edit read it; only owners change it', async () => {
      const view = (await as('editor').get(`/api/collections/${fresh.id}/access`).expect(200)).body;
      expect(view).toEqual(expect.objectContaining({ access: 'everyone', canManage: false, workspaceName: 'Acme team' }));
      expect(view.members).toBeUndefined();
      expect(view.owners.map((o: any) => o.userId)).toEqual([U.owner.id]);
      expect((await as('viewer').get(`/api/collections/${fresh.id}/access`)).status).toBe(403);
      expect((await as('editor').put(`/api/collections/${fresh.id}/access`, { access: 'listed' })).status).toBe(403);
      expect((await as('editor').put(`/api/collections/${fresh.id}/access/people`, { userId: U.viewer.id, role: 'editor' })).status).toBe(403);
      const own = (await as('owner').get(`/api/collections/${fresh.id}/access`).expect(200)).body;
      expect(own.canManage).toBe(true);
      expect(own.members.map((m: any) => m.workspaceRole).sort()).toEqual(['editor', 'editor', 'limited', 'limited', 'viewer']);
    });

    it('F2P ACCESS-ONLY-RAISE: a collection cannot be limited to a list; the API refuses it', async () => {
      const res = await as('owner').put(`/api/collections/${fresh.id}/access`, { access: 'listed' });
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/cannot be limited/);
      expect((await SqlCollection.findByPk(fresh.id, { raw: true }) as any).access).toBe('everyone');
      expect((await as('owner').put(`/api/collections/${fresh.id}/access`, { access: 'everyone' }).expect(200)).body.access).toBe('everyone');
      // Every full member still opens it.
      for (const who of ['viewer', 'editor', 'editor2']) expect((await as(who).get(`/api/collections/${fresh.id}/requests`)).status).toBe(200);
    });

    it('F2P ACCESS-ONLY-RAISE: a grant can only raise: an editor cannot be set to Can view, a viewer only to Can edit; the viewer is told', async () => {
      for (const role of ['viewer', 'editor']) {
        const r = await as('owner').put(`/api/collections/${fresh.id}/access/people`, { userId: U.editor.id, role });
        expect(r.status).toBe(400);
        expect(r.body.message).toMatch(/Editors can already edit/);
      }
      expect((await as('owner').put(`/api/collections/${fresh.id}/access/people`, { userId: U.viewer.id, role: 'viewer' })).status).toBe(400);
      const ev = emitted();
      let res;
      try { res = await as('owner').put(`/api/collections/${fresh.id}/access/people`, { userId: U.viewer.id, role: 'editor' }).expect(200); } finally { ev.restore(); }
      expect(res.body.people).toEqual([expect.objectContaining({ userId: U.viewer.id, role: 'editor', workspaceRole: 'viewer' })]);
      const changed = ev.calls.filter((c) => c.event === 'collection:access_changed');
      expect(changed.map((c) => [c.room, c.data.before, c.data.role])).toEqual([[`user:${U.viewer.id}`, 'viewer', 'editor']]);
      // Taking the grant away is always allowed and puts them back on their workspace role.
      await as('owner').put(`/api/collections/${fresh.id}/access/people`, { userId: U.viewer.id, role: null }).expect(200);
      expect((await as('viewer').post(`/api/collections/${fresh.id}/requests`, { name: 'x', method: 'GET', url: 'http://x.test' })).status).toBe(403);
    });

    it('adds, changes and removes one person; the limited member gets it shared, then loses it', async () => {
      const ev = emitted();
      try {
        await as('owner').put(`/api/collections/${fresh.id}/access/people`, { userId: U.limited.id, role: 'viewer' }).expect(200);
        await as('owner').put(`/api/collections/${fresh.id}/access/people`, { userId: U.limited.id, role: 'editor' }).expect(200);
        const out = await as('owner').put(`/api/collections/${fresh.id}/access/people`, { userId: U.limited.id, role: null }).expect(200);
        expect(out.body.people).toEqual([]);
      } finally { ev.restore(); }
      const toLimited = ev.calls.filter((c) => c.event === 'collection:access_changed' && c.room === `user:${U.limited.id}`).map((c) => [c.data.before, c.data.role]);
      expect(toLimited).toEqual([[null, 'viewer'], ['viewer', 'editor'], ['editor', null]]);
      expect((await as('owner').put(`/api/collections/${fresh.id}/access/people`, { userId: U.owner.id, role: 'viewer' })).body.code).toBe('OWNER');
      expect((await as('owner').put(`/api/collections/${fresh.id}/access/people`, { userId: U.outsider.id, role: 'viewer' })).status).toBe(404);
    });

    it('inviting an email makes a limited invite; accepting it turns the entry into the person', async () => {
      const email = `lee-${randomUUID().slice(0, 6)}@vendor.test`;
      const res = await as('owner').put(`/api/collections/${fresh.id}/access/people`, { email, role: 'viewer' }).expect(200);
      expect(res.body.people).toEqual([{ email, role: 'viewer', invited: true }]);
      const invites = (await as('owner').get(`/api/workspaces/${ws.id}`).expect(200)).body.invites;
      expect(invites.find((i: any) => i.email === email).role).toBe('limited');
      const lee = await SqlUser.create({ name: 'Lee', email, passwordHash: 'hash' });
      const leeToken = sign({ sub: lee.id }, getJwtSecret() as string, { expiresIn: '1h' });
      await request(server).get(`/api/workspaces/${ws.id}/tree`).set('Cookie', `token=${leeToken}`).expect(403);
      await answer(leeToken, (await myInvite(leeToken)).id).expect(200);
      const tree = await request(server).get(`/api/workspaces/${ws.id}/tree`).set('Cookie', `token=${leeToken}`).expect(200);
      expect(tree.body.collections.map((c: any) => c.name)).toEqual([fresh.name]);
      expect(tree.body.collections[0].myRole).toBe('viewer');
      const after = (await as('owner').get(`/api/collections/${fresh.id}/access`).expect(200)).body.people;
      expect(after).toEqual([expect.objectContaining({ userId: lee.id, workspaceRole: 'limited', role: 'viewer' })]);
    });

    it('[INVITE-MAIL] both invite routes say sent only when a mail server took the mail, and never hang on a slow one', async () => {
      const before = (await SystemConfigRepository.getConfig())!.auth;
      const net = await import('net');
      /** A throwaway SMTP server on this machine; `silent` accepts the connection and says nothing. */
      const listen = async (silent: boolean) => {
        const socks = new Set<import('net').Socket>();
        const srv = net.createServer((sock) => {
          socks.add(sock);
          sock.on('error', () => {});
          if (silent) return;
          let inData = false;
          let buf = '';
          sock.write('220 sink\r\n');
          sock.on('data', (d) => {
            buf += d.toString();
            for (let i = buf.indexOf('\r\n'); i >= 0; i = buf.indexOf('\r\n')) {
              const line = buf.slice(0, i);
              buf = buf.slice(i + 2);
              if (inData) { if (line === '.') { inData = false; sock.write('250 queued\r\n'); } continue; }
              if (/^DATA/i.test(line)) { inData = true; sock.write('354 go\r\n'); } else if (/^QUIT/i.test(line)) sock.end('221 bye\r\n'); else sock.write('250 ok\r\n');
            }
          });
        });
        await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
        return { port: (srv.address() as import('net').AddressInfo).port, close: () => { socks.forEach((x) => x.destroy()); srv.close(); } };
      };
      const set = (port: number | null, publicUrl = 'https://rs.example.test') => SystemConfigRepository.updateConfig({
        auth: { publicUrl, smtp: port === null ? { enabled: false } : { enabled: true, host: '127.0.0.1', port, user: '', pass: '', fromAddress: 'noreply@reqspace.test' } },
      } as any);
      const invite = async (expected: Record<string, boolean>) => {
        const tag = randomUUID().slice(0, 8);
        const w = await as('owner').post(`/api/workspaces/${ws.id}/members`, { email: `nm-w-${tag}@vendor.test`, role: 'viewer' }).expect(201);
        const c = await as('owner').put(`/api/collections/${fresh.id}/access/people`, { email: `nm-c-${tag}@vendor.test`, role: 'viewer' }).expect(200);
        for (const res of [w, c]) expect({ emailSent: res.body.emailSent, ...(res.body.emailFailed ? { emailFailed: true } : {}) }).toEqual(expected);
      };
      const sink = await listen(false);
      const silent = await listen(true);
      try {
        await set(null);
        await invite({ emailSent: false });
        await set(sink.port, '');
        await invite({ emailSent: false });
        await set(sink.port);
        await invite({ emailSent: true });
        await set(1);
        await invite({ emailSent: false, emailFailed: true });
        await set(silent.port);
        const t = Date.now();
        await invite({ emailSent: false, emailFailed: true });
        expect(Date.now() - t).toBeLessThan(25_000);
      } finally {
        sink.close();
        silent.close();
        await SystemConfigRepository.updateConfig({ auth: { publicUrl: before.publicUrl ?? '', smtp: before.smtp ?? { enabled: false } } } as any);
      }
    }, 40_000);

    it('cancelling the invite of an email takes it out of the list', async () => {
      const email = `gone-${randomUUID().slice(0, 6)}@vendor.test`;
      await as('owner').put(`/api/collections/${fresh.id}/access/people`, { email, role: 'editor' }).expect(200);
      await as('owner').del(`/api/workspaces/${ws.id}/invites/${encodeURIComponent(email)}`).expect(200);
      expect((await as('owner').get(`/api/collections/${fresh.id}/access`).expect(200)).body.people).toEqual([]);
    });
  });

  describe('live events go only to the people who can open the collection', () => {
    it('an open collection skips limited members who are not listed', async () => {
      const { collectionRoom, accessRow } = await import('../utils/collectionAccess');
      const excepted: string[][] = [];
      const spy = jest.spyOn(io, 'to').mockImplementation((() => ({ except: (rooms: string[]) => { excepted.push(rooms); return { emit: () => true }; }, emit: () => true })) as any);
      try { await collectionRoom(ws.id, await accessRow(open.id)); } finally { spy.mockRestore(); }
      // Every limited member not in its list (others were added by the tests above), and nobody else.
      expect(excepted).toHaveLength(1);
      expect(excepted[0]).toContain(`user:${U.limited.id}`);
      for (const k of ['owner', 'editor', 'editor2', 'viewer']) expect(excepted[0]).not.toContain(`user:${U[k].id}`);
    });
    it('a collection shared with a limited member skips the limited members not in its list, and nobody else', async () => {
      const { collectionRoom, accessRow } = await import('../utils/collectionAccess');
      const excepted: string[][] = [];
      const spy = jest.spyOn(io, 'to').mockImplementation((() => ({ except: (rooms: string[]) => { excepted.push(rooms); return { emit: () => true }; }, emit: () => true })) as any);
      try { await collectionRoom(ws.id, await accessRow(shut.id)); } finally { spy.mockRestore(); }
      expect(excepted).toHaveLength(1);
      expect(excepted[0]).toContain(`user:${U.limited2.id}`);
      expect(excepted[0]).not.toContain(`user:${U.limited.id}`); // has a grant
      for (const k of ['owner', 'editor', 'editor2', 'viewer']) expect(excepted[0]).not.toContain(`user:${U[k].id}`);
    });
    it('an item moved to a collection someone cannot open is deleted from their tree, not updated', async () => {
      const { movedAwayRoom, accessRow } = await import('../utils/collectionAccess');
      const sockets = ['owner', 'editor', 'editor2', 'viewer', 'limited', 'limited2'].map((k) => ({ id: `s-${k}`, data: { userId: U[k].id } }));
      const inSpy = jest.spyOn(io, 'in').mockReturnValue({ fetchSockets: async () => sockets } as any);
      const sent: any[] = [];
      const toSpy = jest.spyOn(io, 'to').mockImplementation(((ids: any) => ({ emit: (e: string) => { sent.push([ids, e]); return true; } })) as any);
      // From the collection shared with the limited member to an open one: the limited member can open the first only.
      try { (await movedAwayRoom(ws.id, await accessRow(shut.id), await accessRow(open.id))).emit('request:deleted', 'x'); } finally { inSpy.mockRestore(); toSpy.mockRestore(); }
      expect(sent).toEqual([[['s-limited'], 'request:deleted']]);
    });
  });

  describe('workspace members', () => {
    it('the Limited role can be given and invited', async () => {
      const someone = await SqlUser.create({ name: 'Noa', email: `ca-noa-${randomUUID().slice(0, 6)}@example.com`, passwordHash: 'hash' });
      await as('owner').post(`/api/workspaces/${ws.id}/members`, { email: someone.email, role: 'limited' }).expect(201);
      const t = sign({ sub: someone.id }, getJwtSecret() as string, { expiresIn: '1h' });
      // Accepted: a limited member with nothing shared sees no collections.
      await answer(t, (await myInvite(t)).id).expect(200);
      expect((await request(server).get(`/api/workspaces/${ws.id}/tree`).set('Cookie', `token=${t}`).expect(200)).body.collections).toEqual([]);
      await as('owner').put(`/api/workspaces/${ws.id}/members/${someone.id}`, { role: 'viewer' }).expect(200);
      expect((await request(server).get(`/api/workspaces/${ws.id}/tree`).set('Cookie', `token=${t}`).expect(200)).body.collections.length).toBeGreaterThan(0);
      await as('owner').put(`/api/workspaces/${ws.id}/members/${someone.id}`, { role: 'limited' }).expect(200);
    });
    it('[SEC-L13] an invite gives nothing until it is accepted; accept, decline, cancel and a change of role', async () => {
      const make = async () => {
        const u = await SqlUser.create({ name: 'Inv', email: `ca-inv-${randomUUID().slice(0, 8)}@example.com`, passwordHash: 'hash' });
        return { email: u.email, t: sign({ sub: u.id }, getJwtSecret() as string, { expiresIn: '1h' }) };
      };
      const invite = (email: string, role: string) => as('owner').post(`/api/workspaces/${ws.id}/members`, { email, role });
      const a = await make(), stranger = await make();
      // The reply is the same with and without an account.
      expect((await invite(a.email, 'viewer').expect(201)).body.message).toBe((await invite('nobody@nowhere.test', 'viewer').expect(201)).body.message);
      await request(server).get(`/api/workspaces/${ws.id}/tree`).set('Cookie', `token=${a.t}`).expect(403);
      const list = (await request(server).get('/api/workspaces').set('Cookie', `token=${a.t}`).expect(200)).body;
      expect(list.some((w: any) => (w._id ?? w.id) === ws.id)).toBe(false);
      const first = await myInvite(a.t);
      expect(first).toEqual(expect.objectContaining({ role: 'viewer', workspaceName: 'Acme team', invitedByEmail: expect.any(String) }));
      await invite(a.email, 'editor').expect(201); // a change of role: the same invite
      expect(await myInvite(a.t)).toEqual(expect.objectContaining({ id: first.id, role: 'editor' }));
      await answer(stranger.t, first.id).expect(404);
      expect((await answer(a.t, first.id).expect(200)).body).toEqual({ workspaceId: ws.id, workspaceName: 'Acme team', role: 'editor' });
      expect((await answer(a.t, first.id).expect(404)).body.code).toBe('INVITE_GONE');

      const b = await make();
      await invite(b.email, 'viewer').expect(201);
      const declined = await myInvite(b.t);
      await answer(b.t, declined.id, 'decline').expect(200);
      await answer(b.t, declined.id).expect(404);
      expect((await as('owner').get(`/api/workspaces/${ws.id}`).expect(200)).body.invites.some((i: any) => i.email === b.email)).toBe(false);
      await invite(b.email, 'viewer').expect(201);
      const cancelled = await myInvite(b.t);
      await as('owner').del(`/api/workspaces/${ws.id}/invites/${encodeURIComponent(b.email)}`).expect(200);
      await answer(b.t, cancelled.id).expect(404);
      await request(server).get(`/api/workspaces/${ws.id}/tree`).set('Cookie', `token=${b.t}`).expect(403);
    });
    it('owners see what each member sees; others do not', async () => {
      const members = (await as('owner').get(`/api/workspaces/${ws.id}`).expect(200)).body.members;
      const of = (k: string) => members.find((m: any) => (m.userId?._id ?? m.userId) === U[k].id);
      expect(of('limited').seesOnly).toEqual(expect.arrayContaining(['Payments API']));
      expect(of('editor2').doesntSee).toBeUndefined(); // nothing is hidden from a full member
      expect(of('owner').seesOnly).toBeUndefined();
      const asViewer = (await as('viewer').get(`/api/workspaces/${ws.id}`).expect(200)).body.members;
      expect(asViewer.some((m: any) => m.doesntSee || m.seesOnly)).toBe(false);
      // What "Make limited" would take away from a full member (the confirmation lists it).
      expect(of('editor').ifLimited).toEqual(expect.arrayContaining(['Orders API', 'Partners API']));
      expect(of('editor').ifLimited).not.toContain('Payments API'); // listed there: kept
      // A limited member has no Members tab: the roster sent to them is their own row only.
      const asLimited = (await as('limited').get(`/api/workspaces/${ws.id}`).expect(200)).body.members;
      expect(asLimited.map((m: any) => m.userId?._id ?? m.userId)).toEqual([U.limited.id]);
    });
    it('a removed member leaves every list (coming back starts from the role given then)', async () => {
      const temp = await SqlUser.create({ name: 'Temp', email: `ca-temp-${randomUUID().slice(0, 6)}@example.com`, passwordHash: 'hash' });
      const { WorkspaceRepository } = await import('../repositories/WorkspaceRepository');
      await WorkspaceRepository.addMember(ws.id, temp.id, 'limited', U.owner.id);
      await as('owner').put(`/api/collections/${shut.id}/access/people`, { userId: temp.id, role: 'editor' }).expect(200);
      await as('owner').del(`/api/workspaces/${ws.id}/members/${temp.id}`).expect(200);
      const people = (await as('owner').get(`/api/collections/${shut.id}/access`).expect(200)).body.people;
      expect(people.some((p: any) => p.userId === temp.id)).toBe(false);
    });
  });

  // Security review of COLLECTION-ACCESS (2026-12-14): each test failed before its fix.
  describe('security review follow-ups', () => {
    const restricted = async (name: string, roles: any[] = []) =>
      SqlCollection.create({ workspaceId: ws.id, name: `${name} ${randomUUID().slice(0, 4)}`, createdBy: U.owner.id, roles: JSON.stringify(roles) } as any);

    it('ACTIVITY: entries of a collection in the bin stay visible to full members; a purged one fails closed for non-owners', async () => {
      const hidden = await restricted('Hidden');
      const shown = await SqlCollection.create({ workspaceId: ws.id, name: `Shown ${randomUUID().slice(0, 4)}`, createdBy: U.owner.id, roles: '[]' });
      await as('owner').del(`/api/collections/${hidden.id}`).expect(200);
      await as('owner').del(`/api/collections/${shown.id}`).expect(200);
      await new Promise((r) => setTimeout(r, 50));
      const seen = async (who: string, id: string) => (await as(who).get(`/api/workspaces/${ws.id}/activity?limit=200`).expect(200)).body.some((a: any) => a.details?.collectionId === id);
      expect(await seen('viewer', hidden.id)).toBe(true);
      expect(await seen('viewer', shown.id)).toBe(true);
      expect(await seen('owner', hidden.id)).toBe(true);
      const entry = (await TrashRepository.list(ws.id)).find((e: any) => e.itemId === hidden.id)!;
      await TrashRepository.purge(ws.id, entry._id);
      expect(await seen('viewer', hidden.id)).toBe(false);
      expect(await seen('owner', hidden.id)).toBe(true);
    });

    it('RESTORE: a member removed while the collection was in the bin does not regain listed access when it comes back', async () => {
      const temp = await SqlUser.create({ name: 'Back', email: `ca-back-${randomUUID().slice(0, 6)}@example.com`, passwordHash: 'hash' });
      const tempToken = sign({ sub: temp.id }, getJwtSecret() as string, { expiresIn: '1h' });
      const { WorkspaceRepository } = await import('../repositories/WorkspaceRepository');
      await WorkspaceRepository.addMember(ws.id, temp.id, 'limited', U.owner.id);
      const pending = `pending-${randomUUID().slice(0, 6)}@vendor.test`;
      const col = await restricted('Binned', [{ userId: temp.id, role: 'editor' }, { email: pending, role: 'viewer' }]);
      await as('owner').del(`/api/collections/${col.id}`).expect(200);
      await as('owner').del(`/api/workspaces/${ws.id}/members/${temp.id}`).expect(200);
      await WorkspaceRepository.addMember(ws.id, temp.id, 'limited', U.owner.id);
      workspaceRoleCache.clear();
      const entry = (await TrashRepository.list(ws.id)).find((e: any) => e.itemId === col.id)!;
      await as('owner').post(`/api/workspaces/${ws.id}/trash/${entry._id}/restore`, {}).expect(200);
      expect((await request(server).get(`/api/collections/${col.id}/requests`).set('Cookie', `token=${tempToken}`)).status).toBe(404);
      const roles = JSON.parse(((await SqlCollection.findByPk(col.id, { raw: true })) as any).roles);
      expect(roles).toEqual([{ email: pending, role: 'viewer' }]);
    });

    it('PRESENCE: who has a request open goes only to the people who can open its collection', async () => {
      const connect = io.sockets.listeners('connection') as Array<(s: any) => void>;
      const presence = async (who: string, requestId: string) => {
        const handlers: Record<string, (p: any) => any> = {};
        const viaSocket: any[] = [];
        const fake: any = {
          id: `sock-${who}`, data: { userId: U[who].id, presenceUser: { id: U[who].id, name: who } }, rooms: new Set([`workspace:${ws.id}`]),
          join: () => {}, emit: () => {}, disconnect: () => {}, conn: { close: () => {} },
          on: (e: string, fn: any) => { handlers[e] = fn; },
          to: (room: any) => ({ emit: (e: string) => viaSocket.push([room, e]) }),
        };
        const sockets = ['owner', 'editor', 'editor2', 'viewer', 'limited', 'limited2'].map((k) => ({ id: `sock-${k}`, data: { userId: U[k].id } }));
        const inSpy = jest.spyOn(io, 'in').mockReturnValue({ fetchSockets: async () => sockets } as any);
        const viaIo: any[] = [];
        const toSpy = jest.spyOn(io, 'to').mockImplementation(((ids: any) => {
          const op: any = { except: (x: any) => { op.except_ = x; return op; }, emit: (e: string) => { viaIo.push([ids, op.except_, e]); return true; } };
          return op;
        }) as any);
        try {
          for (const l of connect) l(fake);
          await handlers['presence:open']({ workspaceId: ws.id, requestId });
          await new Promise((r) => setTimeout(r, 50));
        } finally { inSpy.mockRestore(); toSpy.mockRestore(); handlers.disconnect?.(undefined); }
        return { viaSocket, viaIo };
      };
      const left = await presence('limited2', shutReq.id);
      expect(left.viaSocket).toEqual([]);
      expect(left.viaIo).toEqual([]);
      const listed = await presence('editor', shutReq.id);
      expect(listed.viaSocket).toEqual([]);
      // The workspace room minus the limited members without a grant (the mock keeps the last except: the sender).
      expect(listed.viaIo).toEqual([[`workspace:${ws.id}`, 'sock-editor', 'presence:open']]);
      const unknown = await presence('editor', randomUUID());
      expect(unknown.viaSocket.concat(unknown.viaIo)).toEqual([]);
    });

    it('ACCESS-VIEW: a limited member listed as editor sees names in Share > People, not emails', async () => {
      const body = (await as('limited').get(`/api/collections/${shut.id}/access`).expect(200)).body;
      expect(body.owners.map((o: any) => o.name)).toEqual(['CA owner']);
      const text = JSON.stringify(body);
      for (const k of ['owner', 'editor', 'limited']) expect(text).not.toContain(U[k].email);
      expect(text).not.toContain('@');
    });

    it('FAIL-CLOSED: an event about a collection that cannot be found goes nowhere', async () => {
      const { emitToCollection } = await import('../utils/collectionAccess');
      const rooms: any[] = [];
      const spy = jest.spyOn(io, 'to').mockImplementation(((room: any) => { rooms.push(room); return { emit: () => true, except: () => ({ emit: () => true }) }; }) as any);
      try { await emitToCollection(ws.id, randomUUID(), 'request:updated', {}); } finally { spy.mockRestore(); }
      expect(rooms).toEqual([]);
    });

    it('CLAIM: joining through an invite link turns the collection entries for that email into the person', async () => {
      const email = `ca-link-${randomUUID().slice(0, 6)}@example.com`;
      const col = await restricted('Claimed', [{ email, role: 'editor' }]);
      const { token } = (await as('owner').post(`/api/workspaces/${ws.id}/invite-links`, { role: 'limited', singleUse: true, expiresIn: '1h' }).expect(201)).body;
      const joiner = await SqlUser.create({ name: 'Joiner', email, passwordHash: 'hash' });
      const jt = sign({ sub: joiner.id }, getJwtSecret() as string, { expiresIn: '1h' });
      await request(server).post(`/api/invite-links/${token}/accept`).set('Cookie', `token=${jt}`).send({}).expect(200);
      const roles = JSON.parse(((await SqlCollection.findByPk(col.id, { raw: true })) as any).roles);
      expect(roles).toEqual([{ userId: joiner.id, role: 'editor' }]);
      expect((await request(server).get(`/api/collections/${col.id}/requests`).set('Cookie', `token=${jt}`)).status).toBe(200);
      // SEC15: a self-registered account has not proven its email, so with no invite sent to it, it claims nothing.
      const other = `ca-self-${randomUUID().slice(0, 6)}@example.com`;
      const col2 = await restricted('Unclaimed', [{ email: other, role: 'editor' }]);
      const link2 = (await as('owner').post(`/api/workspaces/${ws.id}/invite-links`, { role: 'limited', singleUse: true, expiresIn: '1h' }).expect(201)).body.token;
      const self = await SqlUser.create({ name: 'Self', email: other, passwordHash: 'hash', selfRegistered: true } as any);
      const st = sign({ sub: self.id }, getJwtSecret() as string, { expiresIn: '1h' });
      await request(server).post(`/api/invite-links/${link2}/accept`).set('Cookie', `token=${st}`).send({}).expect(200);
      expect(JSON.parse(((await SqlCollection.findByPk(col2.id, { raw: true })) as any).roles)).toEqual([{ email: other, role: 'editor' }]);
    });

    it('[SEC-L13] a super admin adding a registered user also sends an invite; accepting it claims the collection entries', async () => {
      const admin = await SqlUser.create({ name: 'Root', email: `ca-root-${randomUUID().slice(0, 6)}@example.com`, passwordHash: 'hash', isSuperAdmin: true });
      const at = sign({ sub: admin.id }, getJwtSecret() as string, { expiresIn: '1h' });
      const person = await SqlUser.create({ name: 'Direct', email: `ca-direct-${randomUUID().slice(0, 6)}@example.com`, passwordHash: 'hash' });
      const col = await restricted('Direct', [{ email: person.email, role: 'viewer' }]);
      await request(server).post(`/api/workspaces/${ws.id}/members`).set('Cookie', `token=${at}`).send({ email: person.email, role: 'limited' }).expect(201);
      const pt = sign({ sub: person.id }, getJwtSecret() as string, { expiresIn: '1h' });
      await request(server).get(`/api/workspaces/${ws.id}/tree`).set('Cookie', `token=${pt}`).expect(403);
      await answer(pt, (await myInvite(pt)).id).expect(200);
      const roles = JSON.parse(((await SqlCollection.findByPk(col.id, { raw: true })) as any).roles);
      expect(roles).toEqual([{ userId: person.id, role: 'viewer' }]);
    });
  });

  describe('round 4: secrets never reach Can view', () => {
    const SECRET = /COLVAR-SECRET|HDR-SECRET|AUTH-SECRET|PARAM-SECRET/;
    const secretCol = async (name: string) => {
      const col = await SqlCollection.create({ workspaceId: ws.id, name: `${name} ${randomUUID().slice(0, 4)}`, createdBy: U.owner.id, roles: '[]',
        variables: JSON.stringify([{ key: 'sdSecret', value: 'COLVAR-SECRET-888', type: 'secret' }, { key: 'plain', value: 'plain-value' }]) } as any);
      const r = await as('owner').post(`/api/collections/${col.id}/requests`, { name: 'Pay', method: 'POST', url: 'http://x.test/pay?api_key=PARAM-SECRET-1',
        auth: { type: 'bearer', bearer: { token: 'AUTH-SECRET-1' } }, headers: [{ key: 'Authorization', value: 'Bearer HDR-SECRET-1' }, { key: 'Accept', value: 'json' }] }).expect(201);
      return { col, reqId: r.body._id as string };
    };
    const personalOf = async (who: string) => {
      const p = await SqlWorkspace.create({ name: `mine ${who}`, ownerId: U[who].id, isPersonal: true } as any);
      await writeWorkspaceMembers(p.id, [{ userId: U[who].id, role: 'owner' }]);
      return p;
    };
    const forkContent = async (forkColId: string) => {
      const { SqlFolder } = await import('../db/sql-models');
      const rows = [await SqlCollection.findByPk(forkColId, { raw: true }), ...(await SqlRequest.findAll({ where: { collectionId: forkColId }, raw: true })),
        ...(await SqlFolder.findAll({ where: { collectionId: forkColId }, raw: true }))];
      return JSON.stringify(rows);
    };

    it('R4-FORK-SECRETS a fork by Can view is masked like their export, also when the fork syncs; an editor keeps them', async () => {
      const { col, reqId } = await secretCol('Forked');
      const vp = await personalOf('viewer');
      const vf = (await as('viewer').post(`/api/collections/${col.id}/fork`, { targetWorkspaceId: vp.id }).expect(201)).body.fork.collection._id;
      const seen = await forkContent(vf);
      expect(seen).not.toMatch(SECRET);
      // With an encryption key set a leaked secret would be stored encrypted: a masked copy holds no encrypted value.
      expect(seen).not.toMatch(/v1\.gcm\./);
      expect(seen).toContain('plain-value');
      expect(seen).toContain('Accept');
      // An editor's fork is a full copy.
      const ep = await personalOf('editor2');
      const ef = (await as('editor2').post(`/api/collections/${col.id}/fork`, { targetWorkspaceId: ep.id }).expect(201)).body.fork.collection._id;
      // The editor's copy keeps the token: stored encrypted when a key is set, so check it is not blank, not its text.
      const editorFork = await forkContent(ef);
      expect(editorFork).toMatch(/HDR-SECRET-1/);
      expect(editorFork).toMatch(/\\"token\\":\\"(AUTH-SECRET-1|v1\.gcm\.[^\\]+)\\"/);
      // Source changes reach the viewer's fork (sync still works), without the new secrets.
      const { syncForksOfCollection } = await import('../routes/forks');
      await SqlRequest.update({ url: 'http://x.test/pay2', headers: JSON.stringify([{ key: 'Authorization', value: 'Bearer HDR-SECRET-2' }]) } as any, { where: { id: reqId } });
      await SqlCollection.update({ variables: JSON.stringify([{ key: 'sdSecret', value: 'COLVAR-SECRET-999', type: 'secret' }, { key: 'plain', value: 'plain-2' }]) } as any, { where: { id: col.id } });
      await SqlRequest.create({ collectionId: col.id, name: 'Added', method: 'GET', url: 'http://x.test/new', createdBy: U.owner.id,
        auth: JSON.stringify({ type: 'bearer', bearer: { token: 'AUTH-SECRET-NEW' } }) } as any);
      await syncForksOfCollection(col.id);
      const synced = await forkContent(vf);
      expect(synced).not.toMatch(SECRET);
      expect(synced).toContain('http://x.test/pay2');
      expect(synced).toContain('plain-2');
      expect(synced).toContain('http://x.test/new');
      expect(await forkContent(ef)).toMatch(/HDR-SECRET-2/);
    });

    it('R4-TREE-SECRETS tree and collection list blank secret collection variables for Can view, not for editors', async () => {
      const { col } = await secretCol('Tree');
      const varsOf = (list: any[]) => list.find((c: any) => c._id === col.id).variables;
      for (const url of [`/api/workspaces/${ws.id}/tree`, `/api/workspaces/${ws.id}/tree?full=1`]) {
        const v = varsOf((await as('viewer').get(url).expect(200)).body.collections);
        expect(JSON.stringify(v)).not.toMatch(SECRET);
        expect(v.find((x: any) => x.key === 'sdSecret')).toEqual(expect.objectContaining({ type: 'secret', value: '' }));
        expect(v.find((x: any) => x.key === 'plain').value).toBe('plain-value');
        expect(JSON.stringify(varsOf((await as('editor').get(url).expect(200)).body.collections))).toMatch(/COLVAR-SECRET-888/);
      }
      expect(JSON.stringify(varsOf((await as('viewer').get(`/api/workspaces/${ws.id}/collections`).expect(200)).body))).not.toMatch(SECRET);
      // A stored Can view grant never lowers an editor: they still get the values as stored (ACCESS-ONLY-RAISE).
      await SqlCollection.update({ roles: JSON.stringify([{ userId: U.editor.id, role: 'viewer' }]) } as any, { where: { id: col.id } });
      expect(JSON.stringify(varsOf((await as('editor').get(`/api/workspaces/${ws.id}/collections`).expect(200)).body))).toMatch(/COLVAR-SECRET-888/);
    });

    it('R4-DUP-ACCESS a duplicate in the same workspace keeps the people list', async () => {
      const src = await SqlCollection.create({ workspaceId: ws.id, name: `Payroll ${randomUUID().slice(0, 4)}`, createdBy: U.owner.id,
        roles: list({ userId: U.limited.id, role: 'editor' }, { userId: U.viewer.id, role: 'editor' }) } as any);
      // An editor duplicates it, as the client does: create, then copy the requests in.
      const made = await as('editor').post(`/api/workspaces/${ws.id}/collections`, { name: 'Copy of Payroll', copyAccessFrom: src.id });
      expect(made.status).toBe(201);
      await as('editor').post(`/api/collections/${made.body._id}/requests`, { name: 'Salaries', method: 'GET', url: 'http://x.test/s' }).expect(201);
      expect((await as('limited2').get(`/api/collections/${made.body._id}/requests`)).status).toBe(404);
      expect((await as('limited').get(`/api/collections/${made.body._id}/requests`)).status).toBe(200);
      expect((await as('viewer').post(`/api/collections/${made.body._id}/requests`, { name: 'x', method: 'GET', url: 'http://x.test' })).status).toBe(201); // the raise is copied
      const row = (await SqlCollection.findByPk(made.body._id, { raw: true })) as any;
      expect(row.access).toBe('everyone');
      // A limited member creates nothing.
      const mine = await SqlCollection.create({ workspaceId: ws.id, name: `Mine ${randomUUID().slice(0, 4)}`, createdBy: U.owner.id, roles: '[]' } as any);
      expect((await as('limited2').post(`/api/workspaces/${ws.id}/collections`, { name: 'x', copyAccessFrom: mine.id })).status).toBe(403);
    });

    it('R4-ADD-VIEWER-EDIT adding a workspace viewer with Can edit stores Can edit (the list may raise)', async () => {
      const col = await SqlCollection.create({ workspaceId: ws.id, name: `Raise ${randomUUID().slice(0, 4)}`, createdBy: U.owner.id, roles: '[]' });
      const v = (await as('owner').put(`/api/collections/${col.id}/access/people`, { userId: U.viewer.id, role: 'editor' }).expect(200)).body;
      expect(v.people.find((p: any) => p.userId === U.viewer.id).role).toBe('editor');
      expect((await as('viewer').post(`/api/collections/${col.id}/requests`, { name: 'x', method: 'GET', url: 'http://x.test' })).status).toBe(201);
    });

    it('R4-ACTIVITY-COPY a restore from the bin of a collection is in the activity of every full member', async () => {
      const pay = await SqlCollection.create({ workspaceId: ws.id, name: `Payroll ${randomUUID().slice(0, 4)}`, createdBy: U.owner.id, roles: '[]' } as any);
      await as('owner').del(`/api/collections/${pay.id}`).expect(200);
      const entry = (await TrashRepository.list(ws.id)).find((e: any) => e.itemId === pay.id)!;
      await as('owner').post(`/api/workspaces/${ws.id}/trash/${entry._id}/restore`, {}).expect(200);
      await new Promise((res) => setTimeout(res, 50));
      const restores = async (who: string) => (await as(who).get(`/api/workspaces/${ws.id}/activity?limit=200`).expect(200)).body
        .filter((a: any) => a.action === 'trash.restore' && a.details?.itemId === pay.id);
      expect(await restores('editor2')).toHaveLength(1);
      expect(await restores('owner')).toHaveLength(1);
    });

    it('R5-RESTORE-DUP-NAME restoring next to a same-named collection adds "(restored)"', async () => {
      const name = `Dup ${randomUUID().slice(0, 4)}`;
      const col = await SqlCollection.create({ workspaceId: ws.id, name, createdBy: U.owner.id } as any);
      await as('owner').del(`/api/collections/${col.id}`).expect(200);
      await SqlCollection.create({ workspaceId: ws.id, name, createdBy: U.owner.id } as any);
      const entry = (await TrashRepository.list(ws.id)).find((e: any) => e.itemId === col.id)!;
      await as('owner').post(`/api/workspaces/${ws.id}/trash/${entry._id}/restore`, {}).expect(200);
      expect((await SqlCollection.findByPk(col.id))!.name).toBe(`${name} (restored)`);
      // A name with no twin is kept.
      const solo = await SqlCollection.create({ workspaceId: ws.id, name: 'Solo', createdBy: U.owner.id } as any);
      await as('owner').del(`/api/collections/${solo.id}`).expect(200);
      const e2 = (await TrashRepository.list(ws.id)).find((e: any) => e.itemId === solo.id)!;
      await as('owner').post(`/api/workspaces/${ws.id}/trash/${e2._id}/restore`, {}).expect(200);
      expect((await SqlCollection.findByPk(solo.id))!.name).toBe('Solo');
    });

    it('ACTIVITY-OLD-RESTORE an old restore of a request or folder (no collectionId logged) is shown to full members, and an unplaceable one only to owners', async () => {
      const { SqlFolder } = await import('../db/sql-models');
      const { logAudit } = await import('../repositories/AuditLogRepository');
      const pay = await SqlCollection.create({ workspaceId: ws.id, name: `Old Payroll ${randomUUID().slice(0, 4)}`, createdBy: U.owner.id, roles: '[]' } as any);
      const open = await SqlCollection.create({ workspaceId: ws.id, name: `Old Open ${randomUUID().slice(0, 4)}`, createdBy: U.owner.id } as any);
      const r = await SqlRequest.create({ collectionId: pay.id, name: 'Old salaries', method: 'GET', url: 'http://x.test/s', createdBy: U.owner.id });
      const binned = await SqlFolder.create({ collectionId: pay.id, name: 'Old binned', createdBy: U.owner.id } as any);
      const seen = await SqlRequest.create({ collectionId: open.id, name: 'Old open', method: 'GET', url: 'http://x.test/o', createdBy: U.owner.id });
      const purged = randomUUID();
      const old = (itemType: string, itemId: string, name: string) => logAudit(U.owner.id, 'trash.restore', { targetType: 'Workspace', targetId: ws.id, details: { itemType, itemId, name } });
      await old('request', r.id, 'Old salaries');
      await old('folder', binned.id, 'Old binned');
      await old('request', purged, 'Old purged');
      await old('request', seen.id, 'Old open');
      const restores = async (who: string) => (await as(who).get(`/api/workspaces/${ws.id}/activity?limit=200`).expect(200)).body
        .filter((a: any) => a.action === 'trash.restore' && [r.id, binned.id, purged, seen.id].includes(a.details?.itemId)).map((a: any) => a.details.name).sort();
      expect(await restores('editor2')).toEqual(['Old binned', 'Old open', 'Old salaries']); // 'Old purged' cannot be placed: fail closed
      expect(await restores('owner')).toEqual(['Old binned', 'Old open', 'Old purged', 'Old salaries']);
    });

    it('R4-TREE-SECRETS live collection events reach Can view people with secret variables blank', async () => {
      const { col } = await secretCol('Live');
      const sockets = ['owner', 'editor', 'viewer'].map((k) => ({ id: `s-${k}`, data: { userId: U[k].id } }));
      const inSpy = jest.spyOn(io, 'in').mockReturnValue({ fetchSockets: async () => sockets } as any);
      const got: Record<string, any> = {};
      const target = (ids: any, except: string[] = []) => ({
        except: (more: any) => target(ids, except.concat(more)),
        emit: (e: string, data: any) => {
          const to = Array.isArray(ids) ? ids : sockets.map((s) => s.id).filter((id) => !except.includes(id) && !except.includes(`user:${sockets.find((x) => x.id === id)!.data.userId}`));
          for (const id of to) got[id] = data;
          return true;
        },
      });
      const toSpy = jest.spyOn(io, 'to').mockImplementation(((ids: any) => target(ids)) as any);
      try { await as('owner').put(`/api/collections/${col.id}`, { description: 'changed' }).expect(200); await new Promise((r) => setTimeout(r, 50)); }
      finally { inSpy.mockRestore(); toSpy.mockRestore(); }
      expect(JSON.stringify(got['s-viewer'].variables)).not.toMatch(SECRET);
      expect(got['s-viewer'].description).toBe('changed');
      expect(JSON.stringify(got['s-editor'].variables)).toMatch(/COLVAR-SECRET-888/);
    });
  });

  // docs/plans/collection-environment-spec.md: an environment reaches a limited member only through a collection they can open.
  describe('COLLECTION-ENV environments attached to a collection', () => {
    let dev: any; let prod: any; let stage: any;
    const envVars = (secret: string) => JSON.stringify([{ key: 'baseUrl', value: 'http://x.test', enabled: true }, { key: 'apiKey', value: secret, enabled: true, type: 'secret' }]);
    const ids = async (who: string) => (await as(who).get(`/api/workspaces/${ws.id}/environments`).expect(200)).body.map((e: any) => e._id);
    const attach = (who: string, col: any, list: string[]) => as(who).put(`/api/collections/${col.id}/environments`, { environmentIds: list });
    /** Every io.to(...).emit(...) while `run` runs, with the rooms excepted. */
    const capture = async (run: () => Promise<unknown>) => {
      const calls: Array<{ to: any; except: string[]; event: string; data: any }> = [];
      const target = (to: any, except: string[] = []): any => ({
        except: (more: any) => target(to, except.concat(more)),
        emit: (event: string, data: any) => { calls.push({ to, except, event, data }); return true; },
      });
      const spy = jest.spyOn(io, 'to').mockImplementation(((to: any) => target(to)) as any);
      try { await run(); await new Promise((r) => setTimeout(r, 30)); } finally { spy.mockRestore(); }
      return calls;
    };

    beforeAll(async () => {
      const { SqlEnvironment } = await import('../db/sql-models');
      dev = await SqlEnvironment.create({ workspaceId: ws.id, name: 'ce-dev', createdBy: U.owner.id, variables: envVars('DEV-SECRET-1') } as any);
      prod = await SqlEnvironment.create({ workspaceId: ws.id, name: 'ce-prod', createdBy: U.owner.id, variables: envVars('PROD-SECRET-1') } as any);
      stage = await SqlEnvironment.create({ workspaceId: ws.id, name: 'ce-stage', createdBy: U.owner.id, variables: envVars('STAGE-SECRET-1') } as any);
    });
    afterEach(async () => {
      for (const c of [open, shut, raised]) await SqlCollection.update({ environmentIds: '[]' } as any, { where: { id: c.id } });
    });

    it('only a workspace editor or owner with Can edit on the collection attaches; the order is kept, default first', async () => {
      const res = await attach('editor', open, [prod.id, dev.id]).expect(200);
      expect(res.body.environmentIds).toEqual([prod.id, dev.id]);
      expect((await as('owner').get(`/api/workspaces/${ws.id}/tree`).expect(200)).body.collections.find((c: any) => c._id === open.id).environmentIds).toEqual([prod.id, dev.id]);
      // Make default = the same list, reordered.
      expect((await attach('owner', open, [dev.id, prod.id]).expect(200)).body.environmentIds).toEqual([dev.id, prod.id]);
      // A workspace viewer (Can view), a viewer raised to Can edit, a limited member with Can edit: no.
      expect((await attach('viewer', open, [dev.id])).status).toBe(403);
      expect((await attach('viewer', raised, [dev.id])).status).toBe(403);
      expect((await attach('limited', shut, [dev.id])).status).toBe(403);
      // An editor with a stored Can view grant still attaches (a grant never lowers).
      expect((await attach('editor', shut, [dev.id])).status).toBe(200);
      // Someone who cannot open it: not found.
      expect((await attach('limited2', shut, [dev.id])).status).toBe(404);
      expect((await attach('outsider', open, [dev.id])).status).toBe(404); // not a member: the same not found as a missing id
    });

    it('rejects an environment of another workspace and more than 10', async () => {
      const { SqlEnvironment } = await import('../db/sql-models');
      const other = await SqlWorkspace.create({ name: 'other', ownerId: U.owner.id });
      const foreign = await SqlEnvironment.create({ workspaceId: other.id, name: 'theirs', createdBy: U.owner.id, variables: '[]' } as any);
      expect((await attach('owner', open, [foreign.id])).status).toBe(404);
      expect((await attach('owner', open, Array.from({ length: 11 }, () => randomUUID()))).status).toBe(400);
    });

    it('a limited member reads only the environments attached to collections they can open, secret values blank', async () => {
      expect(await ids('limited')).not.toEqual(expect.arrayContaining([dev.id]));
      await attach('owner', shut, [dev.id]).expect(200);
      // prod is attached only to a collection the limited member cannot open.
      await attach('owner', open, [prod.id]).expect(200);
      const seen = await ids('limited');
      expect(seen).toContain(dev.id);
      expect(seen).not.toContain(prod.id);
      expect(seen).not.toContain(stage.id);
      const body = JSON.stringify((await as('limited').get(`/api/workspaces/${ws.id}/environments`).expect(200)).body);
      expect(body).not.toMatch(/DEV-SECRET|PROD-SECRET|STAGE-SECRET/);
      // Full members are unchanged: every environment; a viewer reads secrets blank, an editor as stored.
      expect(await ids('viewer')).toEqual(expect.arrayContaining([dev.id, prod.id, stage.id]));
      expect(JSON.stringify((await as('viewer').get(`/api/workspaces/${ws.id}/environments`).expect(200)).body)).not.toMatch(/DEV-SECRET/);
      expect(JSON.stringify((await as('editor').get(`/api/workspaces/${ws.id}/environments`).expect(200)).body)).toMatch(/DEV-SECRET-1/);
      // Losing the collection takes the environment away.
      await attach('owner', shut, []).expect(200);
      expect(await ids('limited')).not.toContain(dev.id);
    });

    it('F2P: the docs file and a fork give a limited member no environment that is not attached to a collection they can open', async () => {
      const docs = (envId: string) => as('limited').get(`/api/share/collection/${shut.id}/docs-export?environmentId=${envId}`);
      expect((await docs(stage.id)).status).toBe(404);
      await attach('owner', shut, [stage.id]).expect(200);
      expect((await docs(stage.id)).status).toBe(200);
      const mine = await SqlWorkspace.create({ name: 'limited own', ownerId: U.limited.id, isPersonal: true } as any);
      await writeWorkspaceMembers(mine.id, [{ userId: U.limited.id, role: 'owner' }]);
      const { SqlEnvironment } = await import('../db/sql-models');
      await as('limited').post(`/api/collections/${shut.id}/fork`, { targetWorkspaceId: mine.id, copyEnvironmentId: prod.id }).expect(201);
      expect(await SqlEnvironment.count({ where: { workspaceId: mine.id } })).toBe(0);
      // The attached one is copied, attached to the fork, secret values blank.
      const fork = (await as('limited').post(`/api/collections/${shut.id}/fork`, { targetWorkspaceId: mine.id, copyEnvironmentIds: [stage.id, prod.id] }).expect(201)).body.fork.collection;
      const copies = await SqlEnvironment.findAll({ where: { workspaceId: mine.id }, raw: true }) as any[];
      expect(copies.map((e) => e.name)).toEqual(['ce-stage (copy)']);
      expect(copies[0].variables).not.toMatch(/STAGE-SECRET/);
      expect(fork.environmentIds).toEqual([copies[0].id]);
    });

    it('F2P: environment events reach a limited member only for environments attached to a collection they can open', async () => {
      const ups = await capture(() => as('owner').put(`/api/environments/${prod.id}`, { name: 'ce-prod' }).expect(200));
      const ev = ups.find((c) => c.event === 'environment:updated')!;
      expect(ev.except).toContain(`user:${U.limited.id}`);
      await attach('owner', shut, [prod.id]).expect(200);
      const after = await capture(() => as('owner').put(`/api/environments/${prod.id}`, { name: 'ce-prod' }).expect(200));
      expect(after.find((c) => c.event === 'environment:updated')!.except).not.toContain(`user:${U.limited.id}`);
      expect(JSON.stringify(after.map((c) => c.data))).not.toMatch(/PROD-SECRET/);
      // A new environment is attached nowhere yet.
      const made = await capture(() => as('owner').post(`/api/workspaces/${ws.id}/environments`, { name: 'ce-new', variables: [] }).expect(201));
      expect(made.find((c) => c.event === 'environment:created')!.except).toContain(`user:${U.limited.id}`);
    });

    it('attach and detach tell the limited members who gain or lose an environment, on their own sockets only', async () => {
      const on = await capture(() => attach('owner', shut, [dev.id]).expect(200));
      const told = on.filter((c) => c.event === 'environments:changed');
      expect(told.map((c) => c.to)).toEqual([`user:${U.limited.id}`]);
      expect(told[0].data).toEqual(expect.objectContaining({ workspaceId: ws.id, gained: [dev.id], lost: [], reason: 'attached', collectionName: 'Payments API' }));
      // Attaching to a collection they cannot open tells them nothing.
      expect((await capture(() => attach('owner', open, [stage.id]).expect(200))).some((c) => c.event === 'environments:changed')).toBe(false);
      const off = (await capture(() => attach('owner', shut, []).expect(200))).filter((c) => c.event === 'environments:changed');
      expect(off[0].data).toEqual(expect.objectContaining({ gained: [], lost: [dev.id], reason: 'detached' }));
      // Being taken off the collection's list takes its environments away too.
      await attach('owner', shut, [dev.id]).expect(200);
      const gone = await capture(() => as('owner').put(`/api/collections/${shut.id}/access/people`, { userId: U.limited.id, role: null }).expect(200));
      expect(gone.find((c) => c.event === 'environments:changed' && c.to === `user:${U.limited.id}`)!.data).toEqual(expect.objectContaining({ lost: [dev.id], reason: 'access' }));
      await as('owner').put(`/api/collections/${shut.id}/access/people`, { userId: U.limited.id, role: 'editor' }).expect(200);
    });

    it('deleting an environment takes it off every collection, in the same change', async () => {
      const { SqlEnvironment } = await import('../db/sql-models');
      const temp = await SqlEnvironment.create({ workspaceId: ws.id, name: 'ce-temp', createdBy: U.owner.id, variables: '[]' } as any);
      await attach('owner', shut, [temp.id, dev.id]).expect(200);
      await attach('owner', open, [temp.id]).expect(200);
      const calls = await capture(() => as('owner').del(`/api/environments/${temp.id}`).expect(204));
      expect((await SqlCollection.findByPk(shut.id, { raw: true }) as any).environmentIds).toBe(JSON.stringify([dev.id]));
      expect((await SqlCollection.findByPk(open.id, { raw: true }) as any).environmentIds).toBe('[]');
      expect(calls.find((c) => c.event === 'environments:changed')!.data).toEqual(expect.objectContaining({ lost: [temp.id], reason: 'deleted' }));
      expect(calls.filter((c) => c.event === 'collection:updated').length).toBeGreaterThan(0);
    });

    it('R5-SETTINGS-LOST-UPDATE a collection or folder settings save from an older version is refused with 409 STALE', async () => {
      const { SqlFolder } = await import('../db/sql-models');
      const col = await SqlCollection.create({ workspaceId: ws.id, name: `Ver ${randomUUID().slice(0, 4)}`, createdBy: U.owner.id, roles: '[]' });
      const folder = await SqlFolder.create({ collectionId: col.id, name: 'Ver folder' });
      for (const [url, field] of [[`/api/collections/${col.id}`, 'description'], [`/api/folders/${folder.id}`, 'description']]) {
        const first = (await as('owner').put(url, { [field]: 'Alice text', baseVersion: 0 }).expect(200)).body;
        expect(first.version).toBe(1);
        const stale = await as('editor').put(url, { [field]: 'Bob text', baseVersion: 0 });
        expect(stale.status).toBe(409);
        expect(stale.body.code).toBe('STALE');
        expect(stale.body.current).toEqual(expect.objectContaining({ [field]: 'Alice text', version: 1, updatedByName: 'CA owner' }));
        expect(JSON.stringify(stale.body)).not.toContain('updatedBySession');
        expect((await as('editor').put(url, { [field]: 'Bob text', baseVersion: 1 }).expect(200)).body.version).toBe(2);
        // An old client that sends no version still saves.
        expect((await as('editor').put(url, { [field]: 'Bob again' }).expect(200)).body[field]).toBe('Bob again');
      }
    });

    it('R6-SETTINGS-SAME-SESSION a stale settings save from another tab of the same browser is refused too', async () => {
      const { SqlFolder } = await import('../db/sql-models');
      const col = await SqlCollection.create({ workspaceId: ws.id, name: `Tabs ${randomUUID().slice(0, 4)}`, createdBy: U.owner.id, roles: '[]' });
      const folder = await SqlFolder.create({ collectionId: col.id, name: 'Tabs folder' });
      const session = 'tabsSessionAAAAAAAAAAAAAA';
      for (const url of [`/api/collections/${col.id}`, `/api/folders/${folder.id}`]) {
        // Tab B saves; tab A of the same browser session still holds version 0.
        await as('owner').put(url, { description: 'Tab B text', baseVersion: 0 }).set('X-Client-Session', session).expect(200);
        const stale = await as('owner').put(url, { description: 'Tab A stale', baseVersion: 0 }).set('X-Client-Session', session);
        expect(stale.status).toBe(409);
        expect(stale.body.current).toEqual(expect.objectContaining({ description: 'Tab B text' }));
      }
    });

    it('R5-ACTIVITY-DETACHED-LEAK an environment.delete entry lists the collections the viewer can open (all of them now)', async () => {
      const { SqlEnvironment } = await import('../db/sql-models');
      const temp = await SqlEnvironment.create({ workspaceId: ws.id, name: 'ce-leak', createdBy: U.owner.id, variables: '[]' } as any);
      await attach('owner', shut, [temp.id]).expect(200);
      await attach('owner', open, [temp.id]).expect(200);
      await as('owner').del(`/api/environments/${temp.id}`).expect(204);
      await new Promise((r) => setTimeout(r, 50));
      const entry = async (who: string) => (await as(who).get(`/api/workspaces/${ws.id}/activity?limit=200`).expect(200)).body
        .find((a: any) => a.action === 'environment.delete' && a.details?.environmentId === temp.id);
      expect([...(await entry('owner')).details.detachedFrom].sort()).toEqual([open.id, shut.id].sort());
      expect((await entry('owner')).details.name).toBe('ce-leak'); // R6-ACTIVITY-WORDING: the entry names it
      // Every full member can open both collections, so both are named.
      const seen = await entry('editor2');
      expect(seen).toBeTruthy();
      expect([...(seen.details.detachedFrom ?? [])].sort()).toEqual([open.id, shut.id].sort());
    });

    it('R5-ACTIVITY-DETAIL environment changes name the environments, and a created request names its collection', async () => {
      const { SqlEnvironment } = await import('../db/sql-models');
      const env = await SqlEnvironment.create({ workspaceId: ws.id, name: 'ce-detail', createdBy: U.owner.id, variables: '[]' } as any);
      await attach('owner', open, [env.id]).expect(200);
      await attach('owner', open, []).expect(200);
      await as('owner').post(`/api/collections/${open.id}/requests`, { name: 'detail req', method: 'GET', url: 'http://x.test/d' }).expect(201);
      await new Promise((r) => setTimeout(r, 50));
      const log = (await as('owner').get(`/api/workspaces/${ws.id}/activity?limit=200`).expect(200)).body;
      const envs = log.filter((a: any) => a.action === 'collection.environments' && a.details?.collectionId === open.id);
      expect(envs.some((a: any) => (a.details.attached ?? []).includes('ce-detail'))).toBe(true);
      expect(envs.some((a: any) => (a.details.detached ?? []).includes('ce-detail'))).toBe(true);
      const created = log.find((a: any) => a.action === 'request.create' && a.details?.requestName === 'detail req');
      expect(created.details.collectionName).toBeTruthy();
    });

    it('R5-ACTIVITY-PAGING pages of the activity are full and the next page continues after them', async () => {
      const { logAudit } = await import('../repositories/AuditLogRepository');
      for (let i = 0; i < 4; i++) await logAudit(U.owner.id, 'request.create', { targetType: 'Workspace', targetId: ws.id, details: { requestId: randomUUID(), requestName: `visible ${i}`, collectionId: open.id } });
      for (let i = 0; i < 8; i++) await logAudit(U.owner.id, 'request.create', { targetType: 'Workspace', targetId: ws.id, details: { requestId: randomUUID(), requestName: `hidden ${i}`, collectionId: shut.id } });
      const page = async (skip: number) => (await as('viewer').get(`/api/workspaces/${ws.id}/activity?limit=3&skip=${skip}`).expect(200)).body;
      const first = await page(0);
      expect(first).toHaveLength(3);
      const second = await page(3);
      expect(second.length).toBeGreaterThan(0);
      const ids = [...first, ...second].map((a: any) => a._id);
      expect(new Set(ids).size).toBe(ids.length);
    });

    it('a duplicate keeps the links, the export names them and an import re-attaches by name', async () => {
      await attach('owner', open, [stage.id, dev.id]).expect(200);
      const dup = (await as('owner').post(`/api/workspaces/${ws.id}/collections`, { name: `Copy ${randomUUID().slice(0, 4)}`, copyAccessFrom: open.id }).expect(201)).body;
      expect(dup.environmentIds).toEqual([stage.id, dev.id]);
      const file = (await as('owner').get(`/api/collections/${open.id}/export`).expect(200)).body;
      expect(file._reqspace.environments).toEqual(['ce-stage', 'ce-dev']);
      expect(JSON.stringify(file)).not.toMatch(/STAGE-SECRET|DEV-SECRET/);
      const back = (await as('owner').post('/api/collections/import', { workspaceId: ws.id, collection: { ...file, _reqspace: { environments: ['ce-dev', 'nope'] } } }).expect(200)).body;
      expect(back.collection.environmentIds).toEqual([dev.id]);
    });
  });
});
