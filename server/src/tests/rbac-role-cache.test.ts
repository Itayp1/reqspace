import { loopbackServer } from './setupEnv';
import request from 'supertest';
import { randomUUID } from 'crypto';
import { app, _setDbStatusForTest } from '../index';
import { SqlUser, SqlWorkspace, SqlCollection, initSqlModels } from '../db/sql-models';
import { writeWorkspaceMembers } from '../db/workspaceMembersSync';
import { getSequelize, initSequelize } from '../db/sequelize';
import { getJwtSecret } from '../utils/secrets';
import { sign } from 'jsonwebtoken';
import { SystemConfigRepository } from '../repositories/SystemConfigRepository';
import { io } from '../index';
import { workspaceRoleCache, superAdminCache } from '../utils/cache';
import { redisState } from '../utils/redisAdapter';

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
