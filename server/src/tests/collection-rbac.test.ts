import { loopbackServer } from './setupEnv';
import request from 'supertest';
import { app, _setDbStatusForTest, io } from '../index';
import { SqlUser, SqlWorkspace, SqlCollection, initSqlModels } from '../db/sql-models';
import { writeWorkspaceMembers } from '../db/workspaceMembersSync';
import { getSequelize, initSequelize } from '../db/sequelize';
import { getJwtSecret } from '../utils/secrets';
import { sign } from 'jsonwebtoken';
import { SystemConfigRepository } from '../repositories/SystemConfigRepository';
import { randomUUID } from 'crypto';
import { workspaceRoleCache, superAdminCache } from '../utils/cache';
import { redisState } from '../utils/redisAdapter';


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
      followRedirects: false, verifySsl: false, encodeUrl: false, timeout: 1234, validateResponse: true,
      connection: { kafkaTopic: 't', secrets: { wsToken: 'S3CRET' } },
      pathVariables: [{ key: 'id', value: '42' }],
    };
    const made = await as(request(server).post(`/api/collections/${col.id}/requests`)).send({ name: 'r', method: 'GET', url: 'http://x.test/u/:id', settings, body: { mode: 'raw', raw: '{}' } });
    expect(made.status).toBe(201);

    const file = (await as(request(server).get(`/api/collections/${col.id}/export?includeSecrets=true`))).body;
    expect(file.item[0].protocolProfileBehavior).toEqual({ followRedirects: false, strictSSL: false, disableUrlEncoding: true });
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
