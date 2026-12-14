import { loopbackServer } from './setupEnv';
import request from 'supertest';
import { app, _setDbStatusForTest } from '../index';
import { SqlUser, SqlWorkspace, SqlCollection, SqlRequest, SqlHistory, initSqlModels } from '../db/sql-models';
import { getSequelize, initSequelize } from '../db/sequelize';
import { getJwtSecret } from '../utils/secrets';
import { sign } from 'jsonwebtoken';
import { SystemConfigRepository } from '../repositories/SystemConfigRepository';
import { v4 as uuidv4 } from 'uuid';
import bcrypt from 'bcryptjs';
import http from 'http';
import { createHash, randomBytes } from 'crypto';

const server = loopbackServer(app);

describe('TEST-6 Perf Budgets', () => {
  let token: string;
  let workspaceId: string;
  let queryCount = 0;

  beforeAll(async () => {
    _setDbStatusForTest('ok');
    initSequelize({ type: 'sqlite', storagePath: ':memory:' });
    initSqlModels();
    
    const sq = getSequelize();
    await sq.sync({ force: true });
    await SystemConfigRepository.ensure();

    const numUsers = 10;
    const numWorkspaces = 10;
    const numCollections = 100;
    const numRequests = 1000;
    const numHistory = 1000;

    const passwordHash = await bcrypt.hash('password123', 10);

    const users = [];
    for (let i = 0; i < numUsers; i++) {
      users.push({
        id: uuidv4(),
        email: `user${i}@example.com`,
        passwordHash,
        name: `User ${i}`,
        isSuperAdmin: i === 0,
        createdAt: new Date(),
        updatedAt: new Date()
      });
    }
    await SqlUser.bulkCreate(users);

    const workspaces = [];
        for (let i = 0; i < numWorkspaces; i++) {
      const wsId = uuidv4();
      const ownerId = users[i % users.length].id;
      workspaces.push({
        id: wsId,
        name: `Workspace ${i}`,
        description: `Description ${i}`,
        ownerId: ownerId,
        createdAt: new Date(),
        updatedAt: new Date()
      });
    }
    try {
      await SqlWorkspace.bulkCreate(workspaces);
    } catch (err: any) {
      console.error('BULK CREATE ERROR:', err.name, err.message, err.parent);
      throw err;
    }
    
    workspaceId = workspaces[0].id;
    token = sign({ sub: users[0].id }, getJwtSecret() as string, { expiresIn: '1h' });

    const collections = [];
    for (let i = 0; i < numCollections; i++) {
      const wsId = workspaces[i % workspaces.length].id;
      collections.push({
        id: uuidv4(),
        workspaceId: wsId,
        name: `Collection ${i}`,
        description: '',
        order: i,
        auth: JSON.stringify({ type: 'none' }),
        variables: JSON.stringify([]),
        preRequestScript: '',
        testScript: '',
        createdBy: users[0].id,
        createdAt: new Date(),
        updatedAt: new Date()
      });
    }
    await SqlCollection.bulkCreate(collections);

    const requests = [];
    for (let i = 0; i < numRequests; i++) {
      const col = collections[i % collections.length];
      requests.push({
        id: uuidv4(),
        collectionId: col.id,
        folderId: null,
        name: `Request ${i}`,
        method: 'GET',
        url: 'https://example.com/api',
        params: JSON.stringify([]),
        headers: JSON.stringify([]),
        auth: JSON.stringify({ type: 'none' }),
        body: JSON.stringify({ mode: 'none' }),
        order: i,
        createdBy: users[0].id,
        createdAt: new Date(),
        updatedAt: new Date()
      });
    }
    for(let i = 0; i < requests.length; i+=200) {
      await SqlRequest.bulkCreate(requests.slice(i, i+200));
    }

    const history = [];
    for (let i = 0; i < numHistory; i++) {
      history.push({
        id: uuidv4(),
        userId: users[0].id,
        workspaceId: workspaces[0].id,
        method: 'GET',
        url: 'https://example.com/api',
        statusCode: 200,
        duration: 100,
        requestData: JSON.stringify({}),
        responseData: JSON.stringify({}),
        createdAt: new Date(Date.now() - i * 1000),
        updatedAt: new Date(Date.now() - i * 1000)
      });
    }
    for(let i = 0; i < history.length; i+=200) {
      await SqlHistory.bulkCreate(history.slice(i, i+200));
    }

    (sq as any).options.logging = (msg: any) => {
      queryCount++;
    };
  });

  afterAll(async () => {
    const sq = getSequelize();
    (sq as any).options.logging = false;
    await sq.close();
  });

  beforeEach(() => {
    queryCount = 0;
  });

  it('lists workspaces within budget', async () => {
    const res = await request(server)
      .get(`/api/workspaces`)
      .set('Cookie', `token=${token}`);
    
    expect(res.status).toBe(200);
    // 5 + the one query that reads every listed workspace's members from workspace_members (SCALE-3c). Still not per-workspace.
    // QP-3: a super admin takes the same path as everyone (membership ids, then the workspaces): one query more than the old read-all.
    expect(queryCount).toBeLessThanOrEqual(7);
  });

  it('opens workspace (loads tree) within budget', async () => {
    const res = await request(server)
      .get(`/api/workspaces/${workspaceId}/tree`)
      .set('Cookie', `token=${token}`);
    
    expect(res.status).toBe(200);
    expect(queryCount).toBeLessThanOrEqual(15);
  });

  it('builds the full tree from raw rows, byte-identical to the model path (QP-4)', async () => {
    const { CollectionRepository } = await import('../repositories/CollectionRepository');
    const { FolderRepository } = await import('../repositories/FolderRepository');
    const { RequestRepository } = await import('../repositories/RequestRepository');
    const col = (await SqlCollection.findOne({ where: { workspaceId } }))!;
    process.env.CERT_ENCRYPTION_KEY = 'a'.repeat(64); // the auth/settings secrets are sealed at rest and must come out opened
    await SqlRequest.create({ id: uuidv4(), collectionId: col.id, name: 'With auth', method: 'POST', url: 'https://x.test', params: JSON.stringify([{ key: 'a', value: '1' }]),
      auth: JSON.stringify({ type: 'bearer', bearer: { token: 'tok-secret' } }), settings: JSON.stringify({ proxyPassword: 'pw' }), comments: JSON.stringify([{ text: 'c' }]), order: -1, createdBy: uuidv4() } as any);
    // As clients get them (collection access): no people list, the caller's access (a super admin: owner).
    const { forClient } = await import('../utils/collectionAccess');
    const collections = (await CollectionRepository.findByWorkspace(workspaceId)).map(c => forClient(c, 'owner'));
    const ids = collections.map(c => c._id);
    const expected = JSON.stringify({ collections, folders: await FolderRepository.findByCollections(ids), requests: await RequestRepository.findByCollections(ids, { summaryOnly: false }) });
    const parse = jest.spyOn(JSON, 'parse');
    let res;
    try {
      res = await request(server).get(`/api/workspaces/${workspaceId}/tree?full=1`).set('Cookie', `token=${token}`);
      const mine = parse.mock.calls.length;
      expect(mine).toBeLessThan(100); // was 6+ parses per request row (over 100 rows here)
    } finally { parse.mockRestore(); }
    expect(res.status).toBe(200);
    expect(res.text).toBe(expected);
    expect(JSON.parse(res.text).requests.find((r: any) => r.name === 'With auth').auth.bearer.token).toBe('tok-secret');
    expect((await SqlRequest.findOne({ where: { name: 'With auth' }, raw: true }) as any).auth).toContain('v1.gcm.');
    const etag = res.headers.etag;
    expect((await request(server).get(`/api/workspaces/${workspaceId}/tree?full=1`).set('Cookie', `token=${token}`).set('If-None-Match', etag)).status).toBe(304);
    delete process.env.CERT_ENCRYPTION_KEY;
  });

  it('admin workspaces page counts requests in SQL without reading request rows (QP-7)', async () => {
    const sq = getSequelize();
    const sqls: string[] = [];
    (sq as any).options.logging = (m: string) => { sqls.push(String(m)); };
    let res;
    try { res = await request(server).get('/api/admin/workspaces?limit=50').set('Cookie', `token=${token}`); } finally { (sq as any).options.logging = (_m: any) => { queryCount++; }; }
    expect(res.status).toBe(200);
    const ws0 = res.body.workspaces.find((w: any) => w._id === workspaceId);
    const cols = await SqlCollection.findAll({ where: { workspaceId }, attributes: ['id'], raw: true }) as any[];
    expect(ws0.collectionCount).toBe(cols.length);
    expect(ws0.requestCount).toBe(await SqlRequest.count({ where: { collectionId: cols.map(c => c.id) } }));
    expect(ws0.storageBytes).toBeGreaterThan(0);
    const onRequests = sqls.filter(q => /FROM [`"]?requests[`"]?/i.test(q));
    expect(onRequests.length).toBeGreaterThan(0);
    for (const q of onRequests) expect(q).toContain('GROUP BY'); // an aggregate, never the rows themselves
  });

  it('workspace detail reads all member profiles in one query (QP-6)', async () => {
    const users = await SqlUser.findAll({ attributes: ['id'], raw: true }) as any[];
    const { SqlWorkspaceMember } = await import('../db/sql-models');
    await SqlWorkspaceMember.bulkCreate(users.map(u => ({ workspaceId, userId: u.id, role: 'viewer', joinedAt: new Date() })) as any[], { ignoreDuplicates: true });
    const ghost = uuidv4();
    await SqlWorkspaceMember.create({ workspaceId, userId: ghost, role: 'viewer', joinedAt: new Date() } as any);
    queryCount = 0;
    const res = await request(server).get(`/api/workspaces/${workspaceId}`).set('Cookie', `token=${token}`);
    expect(res.status).toBe(200);
    expect(res.body.members.length).toBe(users.length + 1);
    expect(res.body.members.find((m: any) => m.userId?.email === 'user1@example.com').userId).toEqual(expect.objectContaining({ name: 'User 1' }));
    expect(res.body.members.find((m: any) => m.userId === ghost)).toBeTruthy(); // unknown user keeps the plain id
    expect(Object.keys(res.body.members.find((m: any) => m.userId?.email === 'user1@example.com').userId).sort()).toEqual(['_id', 'avatar', 'email', 'id', 'name']); // no password hash etc.
    expect(queryCount).toBeLessThanOrEqual(8);
  });

  it('stores, serves and saves attached files within budget (FILE-ATTACH)', async () => {
    const { createHash } = await import('crypto');
    const bytes = Buffer.from('{"not": "parsed", "bytes": "\u0000\u0001"}');
    const sha = createHash('sha256').update(bytes).digest('hex');
    const put = (ws: string, hash: string, data: Buffer) => request(server).put(`/api/workspaces/${ws}/files/${hash}`).set('Cookie', `token=${token}`)
      .set('Content-Type', 'application/octet-stream').set('X-File-Type', 'application/json').send(data);

    expect((await put(workspaceId, '0'.repeat(64), bytes)).status).toBe(400); // the hash is verified
    expect((await put(workspaceId, sha, Buffer.alloc(6144 * 1024 + 1))).status).toBe(413); // the upload takes the larger limit (file variables)
    queryCount = 0;
    const stored = await put(workspaceId, sha, bytes);
    expect(stored.status).toBe(200);
    expect(stored.body).toMatchObject({ size: bytes.length, usedBytes: bytes.length });
    expect(queryCount).toBeLessThanOrEqual(12);

    queryCount = 0;
    const got = await request(server).get(`/api/workspaces/${workspaceId}/files/${sha}`).set('Cookie', `token=${token}`).buffer(true).parse((r, done) => {
      const chunks: Buffer[] = []; r.on('data', (c: Buffer) => chunks.push(c)); r.on('end', () => done(null, Buffer.concat(chunks)));
    });
    expect(got.status).toBe(200);
    expect(Buffer.from(got.body).equals(bytes)).toBe(true);
    expect(got.headers).toMatchObject({ etag: `"${sha}"`, 'content-disposition': 'attachment', 'x-content-type-options': 'nosniff', 'cache-control': 'private, immutable, max-age=31536000' });
    expect(queryCount).toBeLessThanOrEqual(6);
    expect((await request(server).get(`/api/workspaces/${workspaceId}/files/${sha}`).set('Cookie', `token=${token}`).set('If-None-Match', `"${sha}"`)).status).toBe(304);

    const col = (await SqlCollection.findOne({ where: { workspaceId } }))!;
    const save = (hash: string) => request(server).post(`/api/collections/${col.id}/requests`).set('Cookie', `token=${token}`)
      .send({ name: 'upload', method: 'POST', url: 'https://x.test', body: { mode: 'binary', binary: { filename: 'a.json', size: bytes.length, sha256: hash } } });
    expect((await save('1'.repeat(64))).status).toBe(400); // not stored in this workspace
    const saved = await save(sha);
    expect(saved.status).toBe(201);
    expect(saved.body.body.binary.sha256).toBe(sha);

    const copy = await request(server).post(`/api/workspaces/${workspaceId}/duplicate`).set('Cookie', `token=${token}`).send({ name: 'copy with files', includeCollections: true });
    expect(copy.status).toBe(201);
    expect((await request(server).get(`/api/workspaces/${copy.body._id}/files/${sha}`).set('Cookie', `token=${token}`)).status).toBe(200);

    // The workspace export carries the files, and an import stores them again.
    const dump = await request(server).get(`/api/admin/export/${copy.body._id}`).set('Cookie', `token=${token}`);
    expect(dump.body.files[sha]).toMatchObject({ data: bytes.toString('base64') });
    const target = await request(server).post('/api/workspaces').set('Cookie', `token=${token}`).send({ name: 'import target' });
    const imported = await request(server).post(`/api/admin/import/${target.body._id}?mode=append`).set('Cookie', `token=${token}`).send(dump.body);
    expect(imported.status).toBe(200);
    expect((await request(server).get(`/api/workspaces/${target.body._id}/files/${sha}`).set('Cookie', `token=${token}`)).status).toBe(200);
  });

  it('uploads abandoned while waiting for a slot do not block later uploads (FILE-SLOT)', async () => {
    const { port } = server.address() as import('net').AddressInfo;
    const pathOf = (b: Buffer) => `/api/workspaces/${workspaceId}/files/${createHash('sha256').update(b).digest('hex')}`;
    /** Starts an upload and sends only its first bytes. */
    const begin = (b: Buffer) => {
      const q = http.request({ host: '127.0.0.1', port, path: pathOf(b), method: 'PUT', headers: { cookie: `token=${token}`, 'Content-Type': 'application/octet-stream', 'Content-Length': b.length } });
      q.on('error', () => {});
      const status = new Promise<number>((resolve) => q.on('response', (r) => { r.resume(); resolve(r.statusCode!); }));
      q.write(b.subarray(0, 10));
      return { q, status, end: () => q.end(b.subarray(10)) };
    };
    const pause = () => new Promise((r) => setTimeout(r, 500));
    const running = [begin(randomBytes(1000)), begin(randomBytes(1000))]; // both upload slots are taken
    await pause();
    const queued = [begin(randomBytes(1000)), begin(randomBytes(1000))];
    await pause();
    queued.forEach((u) => u.q.destroy()); // e.g. a reload while the file waits its turn
    await pause();
    running.forEach((u) => u.end());
    expect(await Promise.all(running.map((u) => u.status))).toEqual([200, 200]);
    const after = Buffer.from('after the abandoned uploads');
    const res = await request(server).put(pathOf(after)).set('Cookie', `token=${token}`).set('Content-Type', 'application/octet-stream').send(after).timeout(3000);
    expect(res.status).toBe(200);
  });

  it('lists history within budget', async () => {
    const res = await request(server)
      .get(`/api/workspaces/${workspaceId}/history`)
      .set('Cookie', `token=${token}`);
    
    expect(res.status).toBe(200);
    expect(queryCount).toBeLessThanOrEqual(5);
  });

  it('lists history as metadata only; the bodies come with the single entry', async () => {
    const row = await SqlHistory.create({
      userId: (await SqlUser.findOne({ where: { email: 'user0@example.com' } }))!.id, workspaceId, method: 'POST', url: 'https://h.test/x', statusCode: 201,
      requestData: JSON.stringify({ method: 'POST', url: 'https://h.test/x', requestId: 'r1', headers: { a: 'secret-header' }, body: 'req-body' }),
      responseData: JSON.stringify({ status: 201, body: 'resp-body' }),
    });
    const cookie = `token=${token}`;
    const list = await request(server).get(`/api/workspaces/${workspaceId}/history`).set('Cookie', cookie);
    const item = list.body.items.find((i: any) => i._id === row.id);
    expect(item.requestSnapshot).toEqual({ method: 'POST', url: 'https://h.test/x', requestId: 'r1' });
    expect(item.responseSnapshot).toEqual({ status: 201 });
    expect(list.text).not.toMatch(/secret-header|req-body|resp-body/);
    const full = await request(server).get(`/api/history/${row.id}`).set('Cookie', cookie);
    expect(full.body.responseSnapshot.body).toBe('resp-body');
    expect(full.body.requestSnapshot.body).toBe('req-body');
  });
});
