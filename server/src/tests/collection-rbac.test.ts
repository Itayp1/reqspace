import { loopbackServer } from './setupEnv';
import request from 'supertest';
import { app, _setDbStatusForTest, io } from '../index';
import { SqlUser, SqlWorkspace, SqlCollection, SqlRequest, initSqlModels } from '../db/sql-models';
import { TrashRepository } from '../repositories/TrashRepository';
import { writeWorkspaceMembers } from '../db/workspaceMembersSync';
import { getSequelize, initSequelize } from '../db/sequelize';
import { getJwtSecret } from '../utils/secrets';
import { sign } from 'jsonwebtoken';
import { SystemConfigRepository } from '../repositories/SystemConfigRepository';
import { randomUUID, createHash } from 'crypto';
import { FileRepository } from '../repositories/FileRepository';
import { workspaceRoleCache, superAdminCache } from '../utils/cache';
import { redisState } from '../utils/redisAdapter';
import { generatedHash } from '../utils/wsdlRefresh';


const server = loopbackServer(app);

describe('FEAT-5.1 Collection-level RBAC', () => {
  let editorUser: any;
  let workspace: any;
  let collNarrowed: any;
  let collNormal: any;
  let token: string;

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
    await writeWorkspaceMembers(workspace.id, [{ userId: editorUser.id, role: 'editor' }]);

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

  it('gets 403 on narrowed collection when trying to edit', async () => {
    const res = await request(server)
      .put(`/api/collections/${collNarrowed.id}`)
      .set('Cookie', `token=${token}`)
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
    expect((await post(narrowed.id)).status).toBe(403);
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
    beforeAll(async () => {
      const viewer = await SqlUser.create({ name: 'Viewer User', email: 'viewer-hosts@example.com', passwordHash: 'hash' });
      await writeWorkspaceMembers(workspace.id, [{ userId: editorUser.id, role: 'editor' }, { userId: viewer.id, role: 'viewer' }]);
      workspaceRoleCache.clear();
      viewerToken = sign({ sub: viewer.id }, getJwtSecret() as string, { expiresIn: '1h' });
    });
    const as = (t: string) => ({ Cookie: `token=${t}` });
    let hostId: string;

    it('an editor adds a host; it is normalised and records who added it', async () => {
      const res = await request(server).post(`/api/workspaces/${workspace.id}/script-hosts`).set(as(token)).send({ host: 'https://API.Example.com/v1?x=1' });
      expect(res.status).toBe(201);
      expect(res.body.host).toBe('api.example.com');
      expect(res.body.source).toBe('manual');
      expect(res.body.addedBy.name).toBe('Editor User');
      hostId = res.body.id;
    });

    it('rejects a duplicate (409) and a lone * (400)', async () => {
      const dup = await request(server).post(`/api/workspaces/${workspace.id}/script-hosts`).set(as(token)).send({ host: 'api.example.com' });
      expect(dup.status).toBe(409);
      const star = await request(server).post(`/api/workspaces/${workspace.id}/script-hosts`).set(as(token)).send({ host: '*' });
      expect(star.status).toBe(400);
    });

    it('a viewer can read the list but cannot add or remove (403)', async () => {
      expect((await request(server).get(`/api/workspaces/${workspace.id}/script-hosts`).set(as(viewerToken))).body.map((h: any) => h.host)).toContain('api.example.com');
      expect((await request(server).post(`/api/workspaces/${workspace.id}/script-hosts`).set(as(viewerToken)).send({ host: 'evil.example.net' })).status).toBe(403);
      expect((await request(server).delete(`/api/workspaces/${workspace.id}/script-hosts/${hostId}`).set(as(viewerToken))).status).toBe(403);
    });

    it('an owner and a SuperAdmin can add hosts too', async () => {
      const owner = await SqlUser.create({ name: 'Owner Hosts', email: 'owner-hosts@example.com', passwordHash: 'hash' });
      const admin = await SqlUser.create({ name: 'Admin Hosts', email: 'admin-hosts@example.com', passwordHash: 'hash', isSuperAdmin: true } as any);
      await writeWorkspaceMembers(workspace.id, [{ userId: editorUser.id, role: 'editor' }, { userId: owner.id, role: 'owner' }]);
      workspaceRoleCache.clear();
      const o = sign({ sub: owner.id }, getJwtSecret() as string, { expiresIn: '1h' });
      const a = sign({ sub: admin.id }, getJwtSecret() as string, { expiresIn: '1h' });
      expect((await request(server).post(`/api/workspaces/${workspace.id}/script-hosts`).set(as(o)).send({ host: 'owner.example.com' })).status).toBe(201);
      expect((await request(server).post(`/api/workspaces/${workspace.id}/script-hosts`).set(as(a)).send({ host: 'admin.example.com' })).status).toBe(201);
    });

    it('an editor removes a host (and a second delete is 404)', async () => {
      expect((await request(server).delete(`/api/workspaces/${workspace.id}/script-hosts/${hostId}`).set(as(token))).status).toBe(200);
      expect((await request(server).delete(`/api/workspaces/${workspace.id}/script-hosts/${hostId}`).set(as(token))).status).toBe(404);
    });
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

    it('is refused for a user a collection role lowers to viewer', async () => {
      await post(`/api/collections/${collNarrowed.id}/find-replace/preview`, { target: 'all', op }).expect(403);
      await post(`/api/collections/${collNarrowed.id}/find-replace/apply`, { previewId: 'x' }).expect(403);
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

    it('keeps a deleted folder with everything inside, and restores it as it was', async () => {
      const { col, folder, inner, req } = await make('Bin folder');
      const before = (await api('get', `/api/requests/${req}`).expect(200)).body;
      await api('delete', `/api/folders/${folder}`).expect(200);
      await api('get', `/api/requests/${req}`).expect(404);

      const entry = (await bin()).find((e) => e.itemId === folder);
      expect(entry).toMatchObject({ itemType: 'folder', name: 'Outer', location: 'Bin folder', requestCount: 1, deletedByName: 'Editor User' });
      await restore(entry._id).expect(200);

      const after = (await api('get', `/api/requests/${req}`).expect(200)).body;
      expect(after).toMatchObject({ name: 'Deep', folderId: inner, auth: before.auth, createdAt: before.createdAt });
      const folders = (await api('get', `/api/collections/${col}/folders`).expect(200)).body;
      expect(folders.map((f: any) => f.name).sort()).toEqual(['Inner', 'Outer']);
      expect((await bin()).find((e) => e.itemId === folder)).toBeUndefined();
      await restore(entry._id).expect(404);
    });

    it('restores a request to the collection root when its folder is gone, and a collection before what was in it', async () => {
      const { col, folder, req } = await make('Bin collection');
      await api('delete', `/api/requests/${req}`).expect(200);
      await api('delete', `/api/folders/${folder}`).expect(200);
      const reqEntry = (await bin()).find((e) => e.itemId === req);
      expect(reqEntry.location).toBe('Bin collection / Outer / Inner');
      await restore(reqEntry._id).expect(200);
      expect((await api('get', `/api/requests/${req}`).expect(200)).body.folderId ?? null).toBeNull();

      await api('delete', `/api/requests/${req}`).expect(200);
      await api('delete', `/api/collections/${col}`).expect(200);
      const entries = await bin();
      const inCol = entries.find((e) => e.itemId === req);
      const refused = await restore(inCol._id).expect(409);
      expect(refused.body.message).toContain('Bin collection');
      await restore(entries.find((e) => e.itemId === col)._id).expect(200);
      await restore(inCol._id).expect(200);
      expect((await api('get', `/api/requests/${req}`).expect(200)).body.name).toBe('Deep');
    });

    it('keeps the attached files of a deleted request through the file cleanup', async () => {
      const col = (await SqlCollection.create({ workspaceId: workspace.id, name: 'Bin files', createdBy: editorUser.id, roles: '[]' })).id as string;
      const data = Buffer.from('attachment');
      const sha256 = createHash('sha256').update(data).digest('hex');
      await FileRepository.put(workspace.id, sha256, data, 'text/plain', editorUser.id);
      const body = { mode: 'binary', binary: { sha256, filename: 'a.txt' } };
      const id = (await api('post', `/api/collections/${col}/requests`).send({ name: 'With file', method: 'POST', url: 'http://x.test', body }).expect(201)).body._id;
      await api('delete', `/api/requests/${id}`).expect(200);
      await FileRepository.collectGarbage(0);
      expect(await FileRepository.get(workspace.id, sha256)).not.toBeNull();
      await restore((await bin()).find((e) => e.itemId === id)._id).expect(200);
      await FileRepository.collectGarbage(0);
      expect(await FileRepository.get(workspace.id, sha256)).not.toBeNull();
      expect([...(await FileRepository.refHashes('request', id))]).toEqual([sha256]);
    });

    it('keeps the last 100 deletions, and only an owner removes them for good', async () => {
      const col = (await SqlCollection.create({ workspaceId: workspace.id, name: 'Bin rotate', createdBy: editorUser.id, roles: '[]' })).id as string;
      for (let i = 0; i < 101; i++) {
        // Straight to the repository: 200 API calls would hit the write rate limit.
        const row = await SqlRequest.create({ collectionId: col, name: `r${i}`, createdBy: editorUser.id });
        await TrashRepository.moveToTrash('request', row.getDataValue('id'), editorUser.id);
      }
      const entries = await bin();
      expect(entries).toHaveLength(100);
      expect(entries[0].name).toBe('r100');
      expect(entries.some((e) => e.name === 'r0')).toBe(false);
      await api('delete', `/api/workspaces/${workspace.id}/trash/${entries[0]._id}`).expect(403);
      await api('delete', `/api/workspaces/${workspace.id}/trash`).expect(403);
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
      expect((await auditFor('request.move', rid))[0].details).toMatchObject({ requestId: rid, folderId: fid });
      expect((await auditFor('folder.rename', fid))[0].details).toMatchObject({ folderId: fid, from: 'F1', to: 'F1b' });
      expect((await auditFor('request.delete', rid))[0].details).toMatchObject({ requestId: rid });
      expect((await auditFor('folder.delete', fid))[0].details).toMatchObject({ folderId: fid });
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
