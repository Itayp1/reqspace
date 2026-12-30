import { loopbackServer } from './setupEnv';
import request from 'supertest';
import { app, _setDbStatusForTest } from '../index';
import { SqlUser, SqlWorkspace, SqlCollection, SqlEnvironment, SqlCollectionFork, SqlSharedLink, initSqlModels } from '../db/sql-models';
import { writeWorkspaceMembers } from '../db/workspaceMembersSync';
import { getSequelize, initSequelize } from '../db/sequelize';
import { getJwtSecret } from '../utils/secrets';
import { sign } from 'jsonwebtoken';
import { CollectionRepository } from '../repositories/CollectionRepository';
import { FolderRepository } from '../repositories/FolderRepository';
import { RequestRepository } from '../repositories/RequestRepository';
import { EnvironmentRepository } from '../repositories/EnvironmentRepository';
import { FileRepository, sha256Of } from '../repositories/FileRepository';
import { syncForksOfCollection } from '../routes/forks';
import { SystemConfigRepository } from '../repositories/SystemConfigRepository';
import { applyCacheInvalidation } from '../utils/cache';

const server = loopbackServer(app);

describe('Smart Fork (collection fork + auto-sync)', () => {
  let user: any;
  let wsA: any; // source workspace
  let wsB: any; // fork target workspace
  let token: string;

  beforeAll(async () => {
    _setDbStatusForTest('ok');
    initSequelize({ type: 'sqlite', storagePath: ':memory:' });
    initSqlModels();
    await getSequelize().sync();
    await SystemConfigRepository.ensure();

    user = await SqlUser.create({ name: 'Fork User', email: 'forkuser@example.com', passwordHash: 'hash' });
    wsA = await SqlWorkspace.create({ name: 'Workspace A', ownerId: user.id });
    await writeWorkspaceMembers(wsA.id, [{ userId: user.id, role: 'owner' }]);
    // Forking is restricted to shared → the fork owner's own personal
    // workspace (see routes/forks.ts) — wsB stands in for that personal
    // workspace throughout this file.
    wsB = await SqlWorkspace.create({ name: 'Workspace B', ownerId: user.id, isPersonal: true });
    await writeWorkspaceMembers(wsB.id, [{ userId: user.id, role: 'owner' }]);
    token = sign({ sub: user.id }, getJwtSecret() as string, { expiresIn: '1h' });
  });

  // Builds: Source Col > Folder A > Folder A.1 > Req 1
  async function makeSourceCollection() {
    const col = await CollectionRepository.create({
      workspaceId: wsA.id, name: 'Source Col', createdBy: user.id,
      variables: [{ key: 'v1', value: '1' }],
    });
    const folderA = await FolderRepository.create({ collectionId: col._id, name: 'Folder A' });
    const folderA1 = await FolderRepository.create({ collectionId: col._id, parentFolderId: folderA._id, name: 'Folder A.1' });
    const reqInA1 = await RequestRepository.create({
      collectionId: col._id, folderId: folderA1._id, name: 'Req 1', method: 'GET', url: 'http://x/1', createdBy: user.id,
    });
    return { col, folderA, folderA1, reqInA1 };
  }

  async function doFork(collectionId: string, body: Record<string, any> = {}) {
    const res = await request(server)
      .post(`/api/collections/${collectionId}/fork`)
      .set('Cookie', `token=${token}`)
      .send({ targetWorkspaceId: wsB.id, ...body });
    expect(res.status).toBe(201);
    return res.body.fork.collection._id as string;
  }

  it('preserves folder hierarchy and request placement when creating the fork', async () => {
    const { col } = await makeSourceCollection();
    const forkedColId = await doFork(col._id);

    const forkedFolders = await FolderRepository.findByCollection(forkedColId);
    expect(forkedFolders).toHaveLength(2);
    const fA = forkedFolders.find(f => f.name === 'Folder A')!;
    const fA1 = forkedFolders.find(f => f.name === 'Folder A.1')!;
    expect(fA1.parentFolderId).toBe(fA._id);

    const forkedRequests = await RequestRepository.findByCollection(forkedColId);
    expect(forkedRequests).toHaveLength(1);
    expect(forkedRequests[0].folderId).toBe(fA1._id);
  });

  it('propagates an upstream change to an item the fork owner never touched', async () => {
    const { col, folderA } = await makeSourceCollection();
    const forkedColId = await doFork(col._id);
    const [forkedFolderA] = await FolderRepository.findByCollection(forkedColId);

    await FolderRepository.update(folderA._id, { testScript: 'pm.test("upstream")' });
    await syncForksOfCollection(col._id);

    const updated = await FolderRepository.findById(forkedFolderA._id);
    expect(updated!.testScript).toBe('pm.test("upstream")');
  });

  it('syncs an upstream folder/collection description change (cosmetic, not hashed, but not silently dropped)', async () => {
    const { col, folderA } = await makeSourceCollection();
    const forkedColId = await doFork(col._id);
    const [forkedFolderA] = await FolderRepository.findByCollection(forkedColId);

    await FolderRepository.update(folderA._id, { description: 'upstream folder description' });
    await CollectionRepository.update(col._id, { description: 'upstream collection description' });
    await syncForksOfCollection(col._id);

    const updatedFolder = await FolderRepository.findById(forkedFolderA._id);
    expect(updatedFolder!.description).toBe('upstream folder description');
    const updatedCol = await CollectionRepository.findById(forkedColId);
    expect(updatedCol!.description).toBe('upstream collection description');
  });

  it('skips an upstream change to an item the fork owner has already modified', async () => {
    const { col, folderA } = await makeSourceCollection();
    const forkedColId = await doFork(col._id);
    const [forkedFolderA] = await FolderRepository.findByCollection(forkedColId);

    await FolderRepository.update(forkedFolderA._id, { testScript: 'pm.test("mine")' });
    await FolderRepository.update(folderA._id, { testScript: 'pm.test("upstream v2")' });
    await syncForksOfCollection(col._id);

    const updated = await FolderRepository.findById(forkedFolderA._id);
    expect(updated!.testScript).toBe('pm.test("mine")');
  });

  it('adds a new upstream item under its correct mapped parent, not collection root', async () => {
    const { col, folderA1 } = await makeSourceCollection();
    const forkedColId = await doFork(col._id);

    const newFolder = await FolderRepository.create({ collectionId: col._id, parentFolderId: folderA1._id, name: 'Folder A.1.1' });
    const newReq = await RequestRepository.create({
      collectionId: col._id, folderId: newFolder._id, name: 'New Req', method: 'GET', url: 'http://x/2', createdBy: user.id,
    });
    void newReq;
    await syncForksOfCollection(col._id);

    const forkedFolders = await FolderRepository.findByCollection(forkedColId);
    const forkedA1 = forkedFolders.find(f => f.name === 'Folder A.1')!;
    const forkedNewFolder = forkedFolders.find(f => f.name === 'Folder A.1.1')!;
    expect(forkedNewFolder.parentFolderId).toBe(forkedA1._id); // not root

    const forkedRequests = await RequestRepository.findByCollection(forkedColId);
    const forkedNewReq = forkedRequests.find(r => r.name === 'New Req')!;
    expect(forkedNewReq.folderId).toBe(forkedNewFolder._id); // not root
  });

  it('removes an unmodified item deleted upstream, cascading its child requests', async () => {
    const { col, folderA1, reqInA1 } = await makeSourceCollection();
    const forkedColId = await doFork(col._id);

    await RequestRepository.delete(reqInA1._id);
    await FolderRepository.delete(folderA1._id);
    await syncForksOfCollection(col._id);

    const forkedFolders = await FolderRepository.findByCollection(forkedColId);
    expect(forkedFolders.find(f => f.name === 'Folder A.1')).toBeUndefined();
    const forkedRequests = await RequestRepository.findByCollection(forkedColId);
    expect(forkedRequests).toHaveLength(0); // cascaded, not left orphaned
  });

  // FORK-ORPHAN: the sync removed one level only, so deeper items stayed in the database with no parent.
  it('leaves no orphan below a folder deleted upstream, even under a subfolder the fork owner added', async () => {
    const { col, folderA, folderA1, reqInA1 } = await makeSourceCollection();
    const forkedColId = await doFork(col._id);
    const forkedA1 = (await FolderRepository.findByCollection(forkedColId)).find(f => f.name === 'Folder A.1')!;
    const mine = await FolderRepository.create({ collectionId: forkedColId, parentFolderId: forkedA1._id, name: 'Mine' });
    await RequestRepository.create({ collectionId: forkedColId, folderId: mine._id, name: 'My req', method: 'GET', url: 'http://x/m', createdBy: user.id });

    await RequestRepository.delete(reqInA1._id);
    await FolderRepository.delete(folderA1._id);
    await FolderRepository.delete(folderA._id);
    await syncForksOfCollection(col._id);

    const folderIds = new Set((await FolderRepository.findByCollection(forkedColId)).map(f => f._id));
    const orphans = (await RequestRepository.findByCollection(forkedColId)).filter(r => r.folderId && !folderIds.has(r.folderId));
    expect(orphans.map(r => r.name)).toEqual([]);
  });

  it('does not duplicate a new item when two syncs of the same collection race', async () => {
    const { col } = await makeSourceCollection();
    const forkedColId = await doFork(col._id);

    await FolderRepository.create({ collectionId: col._id, name: 'Racey Folder' });
    await Promise.all([syncForksOfCollection(col._id), syncForksOfCollection(col._id)]);

    const forkedFolders = await FolderRepository.findByCollection(forkedColId);
    expect(forkedFolders.filter(f => f.name === 'Racey Folder')).toHaveLength(1);
  });

  it('refuses to fork into a workspace that is not the caller\'s own personal workspace', async () => {
    const { col } = await makeSourceCollection();
    const sharedWs = await SqlWorkspace.create({ name: 'Another Shared Workspace', ownerId: user.id });
    await writeWorkspaceMembers(sharedWs.id, [{ userId: user.id, role: 'owner' }]);

    const res = await request(server)
      .post(`/api/collections/${col._id}/fork`)
      .set('Cookie', `token=${token}`)
      .send({ targetWorkspaceId: sharedWs.id });

    expect(res.status).toBe(400);
  });

  it('refuses to fork into someone else\'s personal workspace', async () => {
    const { col } = await makeSourceCollection();
    const otherUser = await SqlUser.create({ name: 'Other User', email: 'otherforkuser@example.com', passwordHash: 'hash' });
    const otherPersonalWs = await SqlWorkspace.create({ name: 'Other Personal Workspace', ownerId: otherUser.id, isPersonal: true });
    await writeWorkspaceMembers(otherPersonalWs.id, [{ userId: otherUser.id, role: 'owner' }]);

    const res = await request(server)
      .post(`/api/collections/${col._id}/fork`)
      .set('Cookie', `token=${token}`)
      .send({ targetWorkspaceId: otherPersonalWs.id });

    expect(res.status).toBe(400);
  });

  it('refuses to fork a collection that already lives in a personal workspace', async () => {
    const personalCol = await CollectionRepository.create({ workspaceId: wsB.id, name: 'Already Personal', createdBy: user.id });

    const res = await request(server)
      .post(`/api/collections/${personalCol._id}/fork`)
      .set('Cookie', `token=${token}`)
      .send({ targetWorkspaceId: wsB.id });

    expect(res.status).toBe(400);
  });

  it('only copies an environment that belongs to the source collection\'s workspace (IDOR guard)', async () => {
    const { col } = await makeSourceCollection();
    const otherWs = await SqlWorkspace.create({ name: 'Unrelated Workspace', ownerId: user.id });
    await writeWorkspaceMembers(otherWs.id, []);
    const foreignEnv = await SqlEnvironment.create({
      workspaceId: otherWs.id, name: 'Secret Env',
      variables: JSON.stringify([{ key: 'apiKey', value: 'super-secret' }]), createdBy: user.id,
    });

    await doFork(col._id, { copyEnvironmentId: foreignEnv.id });

    const targetEnvs = await SqlEnvironment.findAll({ where: { workspaceId: wsB.id } });
    expect(targetEnvs.find(e => e.name.startsWith('Secret Env'))).toBeUndefined();
  });

  it('copies a source-workspace environment into the target workspace under a "(copy)" name', async () => {
    const { col } = await makeSourceCollection();
    const env = await SqlEnvironment.create({
      workspaceId: wsA.id, name: 'Fork Env',
      variables: JSON.stringify([{ key: 'k', value: 'v' }]), createdBy: user.id,
    });

    await doFork(col._id, { copyEnvironmentId: env.id });

    const copies = await SqlEnvironment.findAll({ where: { workspaceId: wsB.id } });
    expect(copies.map(e => e.name)).toEqual(['Fork Env (copy)']);
  });

  it('[FILE-VARS] a fork and a copy to another workspace carry the files of file variables', async () => {
    const { col } = await makeSourceCollection();
    const data = Buffer.from('a variable file that travels'), sha256 = sha256Of(data);
    await FileRepository.put(wsA.id, sha256, data, 'text/plain', user.id);
    const fileVar = { key: 'doc', type: 'file', enabled: true, file: { sha256, name: 'a.txt', contentType: 'text/plain', mode: 'asis' } };
    const env = await EnvironmentRepository.create({ workspaceId: wsA.id, name: 'File Env', createdBy: user.id, variables: [{ key: 'k', value: 'v' }, fileVar] as any });
    expect((await FileRepository.existing(wsB.id, [sha256])).size).toBe(0);

    await doFork(col._id, { copyEnvironmentId: env.id });
    const forked = (await EnvironmentRepository.findByWorkspace(wsB.id)).find((e) => e.name === 'File Env (copy)')!;
    expect(forked.variables).toEqual([{ key: 'k', value: 'v' }, { ...fileVar, file: { ...fileVar.file, size: data.length } }]);
    expect((await FileRepository.get(wsB.id, sha256))?.data.equals(data)).toBe(true);
    expect([...await FileRepository.refHashes('environment', forked.id)]).toEqual([sha256]);
    await FileRepository.collectGarbage(0);
    expect(await FileRepository.get(wsB.id, sha256)).not.toBeNull();

    // "Copy to Workspace"; what does not fit the target's storage stays as a variable that is not set.
    const copyTo = async (workspaceId: string) => (await request(server).post(`/api/environments/${env.id}/duplicate`).set('Cookie', `token=${token}`).send({ workspaceId })).body;
    const wsC = await SqlWorkspace.create({ name: 'Workspace C', ownerId: user.id });
    await writeWorkspaceMembers(wsC.id, [{ userId: user.id, role: 'owner' }]);
    const copied = await copyTo(wsC.id);
    expect(copied.variables[1].file.sha256).toBe(sha256);
    expect([...await FileRepository.refHashes('environment', copied.id)]).toEqual([sha256]);
    expect(await FileRepository.usedBytes(wsC.id)).toBe(data.length);

    // "Duplicate workspace": environments and Globals keep their files in the copy.
    await EnvironmentRepository.upsertGlobal(wsA.id, [{ ...fileVar, key: 'g' }] as any);
    const dup = (await request(server).post(`/api/workspaces/${wsA.id}/duplicate`).set('Cookie', `token=${token}`).send({ name: 'Workspace A copy' })).body;
    const dupEnv = (await EnvironmentRepository.findByWorkspace(dup._id)).find((e) => e.name === 'File Env')!;
    const dupGlobals = (await EnvironmentRepository.findGlobal(dup._id))!;
    expect([(dupEnv.variables[1] as any).file.sha256, (dupGlobals.variables[0] as any).file.sha256]).toEqual([sha256, sha256]);
    expect([...await FileRepository.refHashes('environment', dupEnv.id), ...await FileRepository.refHashes('global', dupGlobals.id)]).toEqual([sha256, sha256]);
    expect(await FileRepository.usedBytes(dup._id)).toBe(data.length);
    await EnvironmentRepository.upsertGlobal(wsA.id, []);

    const wsFull = await SqlWorkspace.create({ name: 'Workspace Full', ownerId: user.id });
    await writeWorkspaceMembers(wsFull.id, [{ userId: user.id, role: 'owner' }]);
    process.env.FILES_MAX_WORKSPACE_MB = '0.000001';
    try {
      const unset = await copyTo(wsFull.id);
      expect(unset.variables[1]).toEqual({ ...fileVar, file: { name: 'a.txt', contentType: 'text/plain', mode: 'asis', size: data.length } }); // name and size stay
      expect(await FileRepository.usedBytes(wsFull.id)).toBe(0);
    } finally { delete process.env.FILES_MAX_WORKSPACE_MB; }
  });

  it('[ENV-COLOR] color and "ask before sending" are validated, cleared with null, and every copy keeps them', async () => {
    const auth = (r: any) => r.set('Cookie', `token=${token}`);
    const made = await auth(request(server).post(`/api/workspaces/${wsA.id}/environments`)).send({ name: 'production', variables: [{ key: 'k', value: 'v', enabled: true }], color: 'red', askBeforeSend: 'changes' });
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({ color: 'red', askBeforeSend: 'changes' });
    const id = made.body._id;
    for (const bad of [{ color: 'orange' }, { askBeforeSend: 'never' }, { color: '' }]) {
      expect((await auth(request(server).put(`/api/environments/${id}`)).send(bad)).status).toBe(400);
    }
    // The settings alone are not an edit of the variables: the version stays.
    const set = await auth(request(server).put(`/api/environments/${id}`)).send({ color: 'blue', askBeforeSend: 'all' });
    expect(set.body).toMatchObject({ color: 'blue', askBeforeSend: 'all', version: made.body.version, variables: made.body.variables });

    const want = { color: 'blue', askBeforeSend: 'all' };
    expect((await auth(request(server).post(`/api/environments/${id}/duplicate`)).send({})).body).toMatchObject(want);
    expect((await auth(request(server).post(`/api/environments/${id}/duplicate`)).send({ workspaceId: wsB.id })).body).toMatchObject(want);
    const { col } = await makeSourceCollection();
    await doFork(col._id, { copyEnvironmentIds: [id] });
    expect((await EnvironmentRepository.findByWorkspace(wsB.id)).find((e) => e.name === 'production (copy)')).toMatchObject(want);
    const dup = (await auth(request(server).post(`/api/workspaces/${wsA.id}/duplicate`)).send({ name: 'Colors copy' })).body;
    expect((await EnvironmentRepository.findByWorkspace(dup._id)).find((e) => e.name === 'production')).toMatchObject(want);

    const cleared = await auth(request(server).put(`/api/environments/${id}`)).send({ color: null, askBeforeSend: null });
    expect(cleared.body).toMatchObject({ color: null, askBeforeSend: null });
    // A rename or a variables save that does not name them keeps them as they are.
    await auth(request(server).put(`/api/environments/${id}`)).send({ color: 'pink' });
    expect((await auth(request(server).put(`/api/environments/${id}`)).send({ name: 'production 2', variables: [] })).body).toMatchObject({ color: 'pink' });
  });

  it('honors copyVariables: false, and upstream variable changes still sync in afterward', async () => {
    const { col } = await makeSourceCollection();
    const forkedColId = await doFork(col._id, { copyVariables: false });

    let forkedCol = await CollectionRepository.findById(forkedColId);
    expect(forkedCol!.variables).toEqual([]);

    await CollectionRepository.update(col._id, { variables: [{ key: 'v2', value: '2' }] });
    await syncForksOfCollection(col._id);

    forkedCol = await CollectionRepository.findById(forkedColId);
    expect(forkedCol!.variables).toEqual([{ key: 'v2', value: '2' }]);
  });

  it('detaches a fork via DELETE /collections/:id/fork without touching its contents', async () => {
    const { col } = await makeSourceCollection();
    const forkedColId = await doFork(col._id);

    const delRes = await request(server)
      .delete(`/api/collections/${forkedColId}/fork`)
      .set('Cookie', `token=${token}`);
    expect(delRes.status).toBe(200);

    const statusRes = await request(server)
      .get(`/api/collections/${forkedColId}/fork-status`)
      .set('Cookie', `token=${token}`);
    expect(statusRes.body.isFork).toBe(false);

    // Contents survive detachment
    const forkedCol = await CollectionRepository.findById(forkedColId);
    expect(forkedCol).not.toBeNull();

    // No longer tracked as a fork, so upstream changes stop propagating
    await CollectionRepository.update(col._id, { variables: [{ key: 'after-detach', value: '1' }] });
    await syncForksOfCollection(col._id);
    const stillOld = await CollectionRepository.findById(forkedColId);
    expect(stillOld!.variables).toEqual([{ key: 'v1', value: '1' }]);
  });

  it('marks forks in the tree payload, with the last sync error, and drops the mark on detach', async () => {
    const { col } = await makeSourceCollection();
    const forkedColId = await doFork(col._id);
    const forked = (await CollectionRepository.findById(forkedColId))!;
    const row = async () => (await request(server).get(`/api/workspaces/${forked.workspaceId}/tree?full=1`).set('Cookie', `token=${token}`))
      .body.collections.find((c: any) => c._id === forkedColId);

    expect(await row()).toMatchObject({ isFork: true });
    await SqlCollectionFork.update({ lastSyncError: 'boom' }, { where: { forkedCollectionId: forkedColId } });
    expect(await row()).toMatchObject({ isFork: true, forkSyncError: 'boom' });
    // The source disappears without its cascade: the tree read detaches the fork, as fork-status does.
    await SqlCollectionFork.update({ sourceCollectionId: 'gone' }, { where: { forkedCollectionId: forkedColId } });
    expect(await row()).not.toHaveProperty('isFork');
    expect(await SqlCollectionFork.findOne({ where: { forkedCollectionId: forkedColId } })).toBeNull();
  });

  // FORK-DETACH safety net: access lost by a path that does no detach itself (here a raw membership delete)
  // is caught on the next sync and on the next fork-status read; the fork stays, unlinked.
  it('lazily detaches a fork whose owner can no longer read the source, on sync and on fork-status', async () => {
    const forker = await SqlUser.create({ name: 'Lazy Forker', email: `lazy${Date.now()}@example.com`, passwordHash: 'hash' });
    const forkerWs = await SqlWorkspace.create({ name: 'Lazy Personal', ownerId: forker.id, isPersonal: true });
    await writeWorkspaceMembers(forkerWs.id, [{ userId: forker.id, role: 'owner' }]);
    await writeWorkspaceMembers(wsA.id, [{ userId: user.id, role: 'owner' }, { userId: forker.id, role: 'viewer' }]);
    const forkerToken = sign({ sub: forker.id }, getJwtSecret() as string, { expiresIn: '1h' });
    const fork = async () => {
      const { col } = await makeSourceCollection();
      const res = await request(server).post(`/api/collections/${col._id}/fork`).set('Cookie', `token=${forkerToken}`).send({ targetWorkspaceId: forkerWs.id });
      expect(res.status).toBe(201);
      return { sourceId: col._id as string, forkedColId: res.body.fork.collection._id as string };
    };
    const viaSync = await fork();
    const viaStatus = await fork();

    await writeWorkspaceMembers(wsA.id, [{ userId: user.id, role: 'owner' }]);
    applyCacheInvalidation({ cache: 'role', op: 'delete', key: `${forker.id}:${wsA.id}` });

    await syncForksOfCollection(viaSync.sourceId);
    expect(await SqlCollectionFork.findOne({ where: { forkedCollectionId: viaSync.forkedColId } })).toBeNull();
    expect(await FolderRepository.findByCollection(viaSync.forkedColId)).toHaveLength(2);

    const status = await request(server).get(`/api/collections/${viaStatus.forkedColId}/fork-status`).set('Cookie', `token=${forkerToken}`);
    expect(status.status).toBe(200);
    expect(status.body.isFork).toBe(false);
    expect(await SqlCollectionFork.findOne({ where: { forkedCollectionId: viaStatus.forkedColId } })).toBeNull();
    expect(await RequestRepository.findByCollection(viaStatus.forkedColId)).toHaveLength(1);
  });

  it('surfaces a sync failure on lastSyncError without blocking a sibling fork of the same source', async () => {
    const { col } = await makeSourceCollection();
    const brokenForkColId = await doFork(col._id, { name: 'Broken Fork' });
    const healthyForkColId = await doFork(col._id, { name: 'Healthy Fork' });
    const brokenForkRow = await SqlCollectionFork.findOne({ where: { forkedCollectionId: brokenForkColId } });

    const original = FolderRepository.findByCollection.bind(FolderRepository);
    const spy = jest.spyOn(FolderRepository, 'findByCollection').mockImplementation(async (id: string) => {
      if (id === brokenForkColId) throw new Error('simulated failure');
      return original(id);
    });

    await CollectionRepository.update(col._id, { variables: [{ key: 'v2', value: '2' }] });
    await syncForksOfCollection(col._id);
    spy.mockRestore();

    const updatedBrokenForkRow = await SqlCollectionFork.findByPk(brokenForkRow!.id);
    expect(updatedBrokenForkRow!.lastSyncError).toContain('simulated failure');

    const healthy = await CollectionRepository.findById(healthyForkColId);
    expect(healthy!.variables).toEqual([{ key: 'v2', value: '2' }]);
  });

  it('triggers sync automatically from PUT /folders/:id (wiring, not just the manual endpoint)', async () => {
    const { col, folderA } = await makeSourceCollection();
    const forkedColId = await doFork(col._id);
    const [forkedFolderA] = await FolderRepository.findByCollection(forkedColId);

    const putRes = await request(server)
      .put(`/api/folders/${folderA._id}`)
      .set('Cookie', `token=${token}`)
      .send({ testScript: 'pm.test("via route")' });
    expect(putRes.status).toBe(200);

    // The route fires the sync without awaiting it — poll briefly for it to land.
    let updated: any = null;
    for (let i = 0; i < 40; i++) {
      updated = await FolderRepository.findById(forkedFolderA._id);
      if (updated?.testScript === 'pm.test("via route")') break;
      await new Promise(r => setTimeout(r, 25));
    }
    expect(updated!.testScript).toBe('pm.test("via route")');
  });
});

describe('share link access code', () => {
  it('[R4-REMOVED-CREATOR-TEXT] a creator who lost edit access is told why, not that only the creator may manage the link', async () => {
    const owner = await SqlUser.create({ name: 'Own3', email: 'own3@example.com', passwordHash: 'hash' });
    const maker = await SqlUser.create({ name: 'Maker3', email: 'maker3@example.com', passwordHash: 'hash' });
    const ws = await SqlWorkspace.create({ name: 'WS3', ownerId: owner.id });
    await writeWorkspaceMembers(ws.id, [{ userId: owner.id, role: 'owner' }, { userId: maker.id, role: 'editor' }]);
    const col = await CollectionRepository.create({ workspaceId: ws.id, name: 'C3', createdBy: owner.id });
    const cookie = `token=${sign({ sub: maker.id }, getJwtSecret() as string, { expiresIn: '1h' })}`;
    const created = await request(server).post(`/api/share/collection/${col._id}`).set('Cookie', cookie).send({ expiresInDays: 1 });
    expect(created.status).toBe(200);
    await writeWorkspaceMembers(ws.id, [{ userId: owner.id, role: 'owner' }, { userId: maker.id, role: 'viewer' }]);
    applyCacheInvalidation({ cache: 'role', op: 'delete', key: `${maker.id}:${ws.id}` });
    const res = await request(server).post(`/api/share/${created.body.shortId}/reset`).set('Cookie', cookie).send({ action: 'new-code' });
    expect(res.status).toBe(403);
    expect(res.body.message).toBe('You no longer have edit access to this collection, so only a workspace owner can manage this link.');
  });

  it('[R4-DOCS-MASK] Download HTML (docs export) masks a body password field like the public link does', async () => {
    const owner = await SqlUser.create({ name: 'Doc4', email: 'doc4@example.com', passwordHash: 'hash' });
    const ws = await SqlWorkspace.create({ name: 'WS4', ownerId: owner.id });
    await writeWorkspaceMembers(ws.id, [{ userId: owner.id, role: 'owner' }]);
    const col = await CollectionRepository.create({ workspaceId: ws.id, name: 'C4', createdBy: owner.id });
    await RequestRepository.create({ collectionId: col._id, name: 'Login', method: 'POST', url: 'http://x.test/login', createdBy: owner.id,
      body: { mode: 'raw', rawLanguage: 'json', raw: '{"user":"dana","password":"Hunter2-Secret"}' } } as any);
    const cookie = `token=${sign({ sub: owner.id }, getJwtSecret() as string, { expiresIn: '1h' })}`;
    const doc = await request(server).get(`/api/share/collection/${col._id}/docs-export`).set('Cookie', cookie);
    expect(doc.status).toBe(200);
    expect(JSON.stringify(doc.body)).not.toContain('Hunter2-Secret');
    expect(doc.body.requests[0].body.raw).toContain('"password": "{{password}}"');
    const created = await request(server).post(`/api/share/collection/${col._id}`).set('Cookie', cookie).send({ expiresInDays: 1, accessCode: { enabled: false } });
    const view = await request(server).get(`/api/share/${created.body.shortId}`);
    expect(JSON.stringify(view.body)).not.toContain('Hunter2-Secret');
    expect(JSON.stringify(view.body)).toContain('dana');
  });

  it('[R4-LINK-LOCK][R5-SHARE-CODE-BYPASS][R5-SHARE-MINUTES] wrong codes block the sender (by IP, not by a client-chosen header), never the link for the owner, and the wait is worded in the singular', async () => {
    const owner = await SqlUser.create({ name: 'Sharer2', email: 'sharer2@example.com', passwordHash: 'hash' });
    const ws = await SqlWorkspace.create({ name: 'Shared WS2', ownerId: owner.id });
    await writeWorkspaceMembers(ws.id, [{ userId: owner.id, role: 'owner' }]);
    const col = await CollectionRepository.create({ workspaceId: ws.id, name: 'Shared2', createdBy: owner.id });
    const cookie = `token=${sign({ sub: owner.id }, getJwtSecret() as string, { expiresIn: '1h' })}`;
    const created = await request(server).post(`/api/share/collection/${col._id}`).set('Cookie', cookie).send({ expiresInDays: 1, accessCode: { code: 'right-code-2' } });
    const unlock = (code: string, client: string) => request(server).post(`/api/share/${created.body.shortId}/unlock`).set('x-share-client', client).send({ code });

    // R5-SHARE-GATE: the code gate names the collection and who shared it, and nothing else of it.
    const gate = await request(server).get(`/api/share/${created.body.shortId}`);
    expect(gate.body).toMatchObject({ requiresCode: true, collectionName: 'Shared2', sharedBy: 'Sharer2' });
    expect(Object.keys(gate.body).sort()).toEqual(['attemptsLeft', 'attemptsUsed', 'collectionName', 'locked', 'maxAttempts', 'requiresCode', 'sharedBy']);
    // Changing the browser id on every try buys no more guesses: 3 are checked, the rest wait.
    const tries = [];
    for (let i = 0; i < 6; i++) tries.push(await unlock('wrong-code-1', `attacker-browser-${i}-xx`));
    expect(tries.filter(r => r.status === 401)).toHaveLength(2); // the 3rd miss answers with the wait
    expect(tries.filter(r => r.status === 429)).toHaveLength(4);
    expect(tries[5].body).toMatchObject({ locked: false, blocked: true });
    expect(tries[5].body.message).toContain('Try again in 1 minute.');
    expect((await unlock('right-code-2', 'attacker-browser-new-xx')).status).toBe(429);
    const link = await SqlSharedLink.findOne({ where: { shortId: created.body.shortId } });
    expect(link!.lockedAt).toBeFalsy();
    // The owner still sees how many wrong codes were tried, and the link is never locked.
    const mine = await request(server).get('/api/share/mine').set('Cookie', cookie);
    expect(mine.body.find((l: any) => l.shortId === created.body.shortId)).toMatchObject({ failedAttempts: 3, locked: false });
  });

  it('[SEC-1230-F1] My links does not list a link of a workspace its creator was removed from (it showed the current names)', async () => {
    const owner = await SqlUser.create({ name: 'Owner7', email: 'owner7@example.com', passwordHash: 'hash' });
    const editor = await SqlUser.create({ name: 'Editor7', email: 'editor7@example.com', passwordHash: 'hash' });
    const ws = await SqlWorkspace.create({ name: 'Alpha WS7', ownerId: owner.id });
    await writeWorkspaceMembers(ws.id, [{ userId: owner.id, role: 'owner' }, { userId: editor.id, role: 'editor' }]);
    const col = await CollectionRepository.create({ workspaceId: ws.id, name: 'Shared7', createdBy: owner.id });
    const cookieOf = (id: string) => `token=${sign({ sub: id }, getJwtSecret() as string, { expiresIn: '1h' })}`;
    const created = await request(server).post(`/api/share/collection/${col._id}`).set('Cookie', cookieOf(editor.id)).send({ expiresInDays: 1, accessCode: { enabled: false } });
    const mine = async () => (await request(server).get('/api/share/mine').set('Cookie', cookieOf(editor.id))).body;
    expect((await mine()).map((l: any) => l.shortId)).toEqual([created.body.shortId]);

    // Demoted to viewer: still a member, so the link stays listed (inactive).
    expect((await request(server).put(`/api/workspaces/${ws.id}/members/${editor.id}`).set('Cookie', cookieOf(owner.id)).send({ role: 'viewer' })).status).toBe(200);
    expect(await mine()).toEqual([expect.objectContaining({ shortId: created.body.shortId, inactive: true, collectionName: 'Shared7' })]);

    expect((await request(server).delete(`/api/workspaces/${ws.id}/members/${editor.id}`).set('Cookie', cookieOf(owner.id))).status).toBe(200);
    expect(await mine()).toEqual([]);
    // Nor once the collection is gone: the workspace name is not theirs to see either.
    await SqlCollection.destroy({ where: { id: col._id } });
    expect(await mine()).toEqual([]);
  });

  it('[R6-CODE-LIMITER] one visitor who uses up the link request budget does not lock out another visitor (the budget is per link and IP)', async () => {
    const owner = await SqlUser.create({ name: 'Sharer6', email: 'sharer6@example.com', passwordHash: 'hash' });
    const ws = await SqlWorkspace.create({ name: 'Shared WS6', ownerId: owner.id });
    await writeWorkspaceMembers(ws.id, [{ userId: owner.id, role: 'owner' }]);
    const col = await CollectionRepository.create({ workspaceId: ws.id, name: 'Shared6', createdBy: owner.id });
    const cookie = `token=${sign({ sub: owner.id }, getJwtSecret() as string, { expiresIn: '1h' })}`;
    const created = await request(server).post(`/api/share/collection/${col._id}`).set('Cookie', cookie).send({ expiresInDays: 1, accessCode: { code: 'right-code-6' } });
    // Give each client address its own IP (behind a proxy, as in production) so the per-IP limit is not the one hit.
    const previousTrust = app.get('trust proxy');
    app.set('trust proxy', true);
    try {
      // 600 requests, 100 from each of six addresses: the per-IP limit (100) is never reached, the per-link budget (600) is used up.
      for (let i = 0; i < 600; i++) {
        const r = await request(server).get(`/api/share/${created.body.shortId}`).set('X-Forwarded-For', `10.66.${Math.floor(i / 100)}.1`);
        expect(r.status).toBe(200);
      }
      // A new visitor with a correct code still gets in.
      const other = await request(server).post(`/api/share/${created.body.shortId}/unlock`).set('X-Forwarded-For', '10.66.99.1').send({ code: 'right-code-6' });
      expect(other.status).toBe(200);
    } finally {
      app.set('trust proxy', previousTrust);
    }
  }, 120_000);

  it('[SEC-L1] wrong codes from many addresses slow the link down with Retry-After, and never lock it', async () => {
    const owner = await SqlUser.create({ name: 'Sharer8', email: 'sharer8@example.com', passwordHash: 'hash' });
    const ws = await SqlWorkspace.create({ name: 'Shared WS8', ownerId: owner.id });
    await writeWorkspaceMembers(ws.id, [{ userId: owner.id, role: 'owner' }]);
    const col = await CollectionRepository.create({ workspaceId: ws.id, name: 'Shared8', createdBy: owner.id });
    const cookie = `token=${sign({ sub: owner.id }, getJwtSecret() as string, { expiresIn: '1h' })}`;
    const created = await request(server).post(`/api/share/collection/${col._id}`).set('Cookie', cookie).send({ expiresInDays: 1, accessCode: { code: 'right-code-8' } });
    const unlock = (code: string, ip: string) => request(server).post(`/api/share/${created.body.shortId}/unlock`).set('X-Forwarded-For', ip).send({ code });
    const previousTrust = app.get('trust proxy');
    app.set('trust proxy', true);
    try {
      for (let i = 0; i < 30; i++) expect((await unlock('wrong-code-8', `10.88.0.${i}`)).status).toBe(401);
      expect((await unlock('wrong-code-8', '10.88.1.1')).status).toBe(401); // takes this second's check
      const slowed = await unlock('right-code-8', '10.88.1.2');
      expect(slowed.status).toBe(429);
      expect(slowed.headers['retry-after']).toBe('1');
      expect(slowed.body.message).toContain('Try again in 1 second.');
      await new Promise((r) => setTimeout(r, 1100));
      expect((await unlock('right-code-8', '10.88.1.2')).status).toBe(200);
    } finally {
      app.set('trust proxy', previousTrust);
    }
  }, 60_000);

  it('[R5-SHARE-SECRET-PAYLOAD] a shared secret no request uses is not sent to the page; a used one still is', async () => {
    const owner = await SqlUser.create({ name: 'Sharer3', email: 'sharer3@example.com', passwordHash: 'hash' });
    const ws = await SqlWorkspace.create({ name: 'Shared WS3', ownerId: owner.id });
    await writeWorkspaceMembers(ws.id, [{ userId: owner.id, role: 'owner' }]);
    const col = await CollectionRepository.create({ workspaceId: ws.id, name: 'Shared3', createdBy: owner.id });
    await RequestRepository.create({ collectionId: col._id, name: 'Get', method: 'GET', url: '{{baseUrl}}/x', headers: [{ key: 'X-Trace', value: '{{usedSecret}}', enabled: true }], createdBy: owner.id } as any);
    const cookie = `token=${sign({ sub: owner.id }, getJwtSecret() as string, { expiresIn: '1h' })}`;
    const created = await request(server).post(`/api/share/collection/${col._id}`).set('Cookie', cookie).send({ expiresInDays: 1, accessCode: { enabled: false },
      variables: { mode: 'custom', allowSecretKeys: ['unusedSecret', 'usedSecret'], items: [
        { key: 'unusedSecret', value: 'UNUSED-SECRET-VALUE', secret: true }, { key: 'usedSecret', value: 'USED-SECRET-VALUE', secret: true }, { key: 'baseUrl', value: 'http://x.test' }] } });
    expect(created.status).toBe(200);
    const view = await request(server).get(`/api/share/${created.body.shortId}`);
    expect(JSON.stringify(view.body)).not.toContain('UNUSED-SECRET-VALUE');
    expect(view.body.variables.find((v: any) => v.key === 'usedSecret')).toMatchObject({ value: 'USED-SECRET-VALUE', secret: true });
    expect(view.body.variables.find((v: any) => v.key === 'baseUrl').value).toBe('http://x.test');
  });

  it('[R5-SHARE-COPY-ENVNAME] the public view carries the name of the environment the values came from', async () => {
    const owner = await SqlUser.create({ name: 'Sharer4', email: 'sharer4@example.com', passwordHash: 'hash' });
    const ws = await SqlWorkspace.create({ name: 'Shared WS4', ownerId: owner.id });
    await writeWorkspaceMembers(ws.id, [{ userId: owner.id, role: 'owner' }]);
    const col = await CollectionRepository.create({ workspaceId: ws.id, name: 'Shared4', createdBy: owner.id });
    const env = await EnvironmentRepository.create({ workspaceId: ws.id, name: 'Staging', createdBy: owner.id, variables: [{ key: 'baseUrl', value: 'http://x.test', initialValue: 'http://x.test', enabled: true, type: 'default' }] as any });
    const cookie = `token=${sign({ sub: owner.id }, getJwtSecret() as string, { expiresIn: '1h' })}`;
    const created = await request(server).post(`/api/share/collection/${col._id}`).set('Cookie', cookie).send({ expiresInDays: 1, accessCode: { enabled: false }, variables: { mode: 'environment', environmentId: env._id, items: [{ key: 'baseUrl', include: true }] } });
    expect(created.status).toBe(200);
    const view = await request(server).get(`/api/share/${created.body.shortId}`);
    expect(view.body.environmentName).toBe('Staging');
  });
});

describe('KAFKA-WAIT a copy, an exported file and a fork point at the copied Kafka connection', () => {
  let user: any, ws: any, personal: any, cookie: string;

  beforeAll(async () => {
    _setDbStatusForTest('ok');
    initSequelize({ type: 'sqlite', storagePath: ':memory:' });
    initSqlModels();
    await getSequelize().sync();
    await SystemConfigRepository.ensure();
    user = await SqlUser.create({ name: 'Wait User', email: 'waituser@example.com', passwordHash: 'hash' });
    ws = await SqlWorkspace.create({ name: 'Team', ownerId: user.id });
    await writeWorkspaceMembers(ws.id, [{ userId: user.id, role: 'owner' }]);
    personal = await SqlWorkspace.create({ name: 'Mine', ownerId: user.id, isPersonal: true });
    await writeWorkspaceMembers(personal.id, [{ userId: user.id, role: 'owner' }]);
    cookie = `token=${sign({ sub: user.id }, getJwtSecret() as string, { expiresIn: '1h' })}`;
  });

  const waitOn = (connectionId: string) => ({ on: true, connectionId, topic: 'orders', any: false, conditions: [{ in: 'json' as const, name: '$.orderId', from: 'response' as const, value: '$.id' }], seconds: '7' });

  async function source(name: string) {
    const col = await CollectionRepository.create({ workspaceId: ws.id, name, createdBy: user.id });
    const folder = await FolderRepository.create({ collectionId: col._id, name: 'Brokers' });
    // The request comes first, so a copy cannot rely on the connection having been copied already.
    const post = await RequestRepository.create({ collectionId: col._id, name: 'Create order', method: 'POST', url: 'http://x/orders', createdBy: user.id });
    const conn = await RequestRepository.create({
      collectionId: col._id, folderId: folder._id, name: 'Orders Kafka', method: 'KAFKA', url: 'broker1:9092', createdBy: user.id,
      settings: { connection: { kafkaTopic: 'orders', kafkaPassword: 'BROKER-PASSWORD' } } as any,
    });
    await RequestRepository.update(post._id, { settings: { waitForMessage: waitOn(conn._id) } as any }, { origin: null });
    return { col, conn };
  }

  const waitOf = async (collectionId: string) => {
    const rows = await RequestRepository.findByCollection(collectionId);
    return {
      wait: (rows.find((r) => r.name === 'Create order')!.settings as any)?.waitForMessage,
      connectionId: rows.find((r) => r.method === 'KAFKA')?._id,
    };
  };
  const api = (method: 'get' | 'post' | 'put', path: string) => request(server)[method](`/api${path}`).set('Cookie', cookie);
  const made = async (workspaceId: string, name: string) => (await CollectionRepository.findByWorkspace(workspaceId)).find((c) => c.name === name)!;

  it('a fork, and a request added upstream later', async () => {
    const { col, conn } = await source('Forked');
    const res = await api('post', `/collections/${col._id}/fork`).send({ targetWorkspaceId: personal.id }).expect(201);
    const forkId = res.body.fork.collection._id;
    const copy = await waitOf(forkId);
    expect(copy.connectionId).not.toBe(conn._id);
    expect(copy.wait).toEqual(waitOn(copy.connectionId!));

    await RequestRepository.create({ collectionId: col._id, name: 'Added later', method: 'POST', url: 'http://x/2', createdBy: user.id, settings: { waitForMessage: waitOn(conn._id) } as any });
    await syncForksOfCollection(col._id);
    const added = (await RequestRepository.findByCollection(forkId)).find((r) => r.name === 'Added later')!;
    expect((added.settings as any).waitForMessage).toEqual(waitOn(copy.connectionId!));
  });

  it('a duplicated workspace', async () => {
    const { col } = await source('Duplicated');
    const res = await api('post', `/workspaces/${ws.id}/duplicate`).send({ name: 'Team copy' });
    expect(res.status).toBeLessThan(300);
    const workspace = (await SqlWorkspace.findOne({ where: { name: 'Team copy' } }))!;
    const copy = await waitOf((await made((workspace as any).id, col.name))._id);
    expect(copy.wait).toEqual(waitOn(copy.connectionId!));
  });

  it('the exported file names the connection without id or sign-in, and import links it again', async () => {
    const { col, conn } = await source('Exported');
    const out = await api('get', `/collections/${col._id}/export`).expect(200);
    const item = out.body.item.find((i: any) => i.name === 'Create order');
    const { connectionId, ...wait } = waitOn(conn._id);
    expect(item._reqspace.settings.waitForMessage).toEqual({ ...wait, connection: { name: 'Orders Kafka', path: ['Exported', 'Brokers'] } });
    expect(JSON.stringify(item)).not.toContain(conn._id);
    expect(JSON.stringify(item)).not.toContain('BROKER-PASSWORD');

    await api('post', '/collections/import').send({ workspaceId: ws.id, collection: out.body }).expect(200);
    const copy = await waitOf((await made(ws.id, 'Exported (2)'))._id);
    expect(copy.connectionId).not.toBe(conn._id);
    expect(copy.wait).toEqual(waitOn(copy.connectionId!));
  });

  it('a connection saved in another collection is found by its name and place', async () => {
    const { conn } = await source('Connections');
    const col = await CollectionRepository.create({ workspaceId: ws.id, name: 'Orders', createdBy: user.id });
    await RequestRepository.create({ collectionId: col._id, name: 'Create order', method: 'POST', url: 'http://x/orders', createdBy: user.id, settings: { waitForMessage: waitOn(conn._id) } as any });
    const out = await api('get', `/collections/${col._id}/export`).expect(200);
    expect(out.body.item[0]._reqspace.settings.waitForMessage.connection).toEqual({ name: 'Orders Kafka', path: ['Connections', 'Brokers'] });
    await api('post', '/collections/import').send({ workspaceId: ws.id, collection: out.body }).expect(200);
    expect((await waitOf((await made(ws.id, 'Orders (2)'))._id)).wait).toEqual(waitOn(conn._id));
  });

  it('the server accepts the setting as the app sends it, and nothing extra inside it', async () => {
    const { col, conn } = await source('Saved');
    const post = (await RequestRepository.findByCollection(col._id)).find((r) => r.name === 'Create order')!;
    await api('put', `/requests/${post._id}`).send({ settings: { waitForMessage: waitOn(conn._id) } }).expect(200);
    await api('put', `/requests/${post._id}`).send({ settings: { waitForMessage: { ...waitOn(conn._id), password: 'x' } } }).expect(400);
  });
});
