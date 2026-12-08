import request from 'supertest';
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { sign } from 'jsonwebtoken';
import { app, _setDbStatusForTest } from '../index';
import {
  SqlUser, SqlWorkspace, SqlCollection, SqlFolder, SqlRequest, SqlEnvironment, SqlGlobalEnvironment,
  SqlHistory, SqlSharedLink, SqlWorkspaceMember, SqlWorkspaceInvite, SqlWorkspaceInviteLink, SqlAuditLog, SqlAccessToken, initSqlModels,
} from '../db/sql-models';
import { getSequelize, initSequelize } from '../db/sequelize';
import { writeWorkspaceMembers } from '../db/workspaceMembersSync';
import { getJwtSecret } from '../utils/secrets';
import { SystemConfigRepository } from '../repositories/SystemConfigRepository';

// A real file rather than ':memory:', so the delete runs in a real transaction on its own connection.
const dbPath = path.join(os.tmpdir(), `reqspace-userdel-${randomUUID()}.sqlite`);

let admin: SqlUser;

beforeAll(async () => {
  _setDbStatusForTest('ok');
  initSequelize({ type: 'sqlite', storagePath: dbPath });
  initSqlModels();
  await getSequelize().sync();
  await SystemConfigRepository.ensure();
  admin = await newUser('Admin', { isSuperAdmin: true });
});

afterAll(async () => {
  await getSequelize().close();
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(dbPath + suffix, { force: true });
});

function newUser(name: string, extra: Record<string, unknown> = {}) {
  return SqlUser.create({ name, email: `${randomUUID()}@example.com`, passwordHash: 'hash', ...extra });
}

const cookie = (u: SqlUser) => `token=${sign({ sub: u.id }, getJwtSecret() as string, { expiresIn: '1h' })}`;
const day = (n: number) => new Date(Date.UTC(2026, 0, n)).toISOString();
type M = [SqlUser, string, number?];

function newWorkspace(name: string, owner: SqlUser, others: M[] = [], extra: Record<string, unknown> = {}) {
  const members = [[owner, 'owner', 1] as M, ...others].map(([u, role, joined]) => ({ userId: u.id, role, joinedAt: day(joined ?? 2) }));
  return SqlWorkspace.create({ name, ownerId: owner.id, members: JSON.stringify(members), ...extra }).then(async ws => {
    await writeWorkspaceMembers(ws.id, members);
    return ws;
  });
}

/** Drift check (SCALE-3): every workspace's member rows equal its JSON members, and no rows are left for deleted workspaces. */
async function expectTableMatchesJson() {
  const norm = (l: Array<{ userId: string; role: string }>) => l.map(m => `${m.userId}:${m.role}`).sort();
  const rows = await SqlWorkspaceMember.findAll({ raw: true });
  const wsRows = await SqlWorkspace.findAll({ attributes: ['id', 'members'], raw: true });
  const byWs = new Map<string, Array<{ userId: string; role: string }>>();
  for (const r of rows) byWs.set(r.workspaceId, [...(byWs.get(r.workspaceId) ?? []), r]);
  for (const w of wsRows) expect(norm(byWs.get(w.id) ?? [])).toEqual(norm(JSON.parse(w.members)));
  expect([...byWs.keys()].filter(id => !wsRows.some(w => w.id === id))).toEqual([]);
}

async function addContent(ws: SqlWorkspace, by: SqlUser, roles: unknown[] = []) {
  const col = await SqlCollection.create({ workspaceId: ws.id, name: `${ws.name} collection`, createdBy: by.id, roles: JSON.stringify(roles) });
  const folder = await SqlFolder.create({ collectionId: col.id, name: 'Folder' });
  const req = await SqlRequest.create({ collectionId: col.id, folderId: folder.id, name: 'Request', createdBy: by.id });
  const env = await SqlEnvironment.create({ workspaceId: ws.id, name: 'Env', createdBy: by.id });
  return { col, folder, req, env };
}

const addHistory = (u: SqlUser, ws: SqlWorkspace, bytes = 100) =>
  SqlHistory.create({ userId: u.id, workspaceId: ws.id, method: 'GET', url: 'http://x', responseSizeBytes: bytes });

const preview = (u: SqlUser, as: SqlUser = admin) => request(app).get(`/api/admin/users/${u.id}/deletion-preview`).set('Cookie', cookie(as));
const del = (u: SqlUser, body?: object, as: SqlUser = admin) => {
  const r = request(app).delete(`/api/admin/users/${u.id}`).set('Cookie', cookie(as));
  return body ? r.send(body) : r;
};
const members = async (id: string) => JSON.parse((await SqlWorkspace.findByPk(id))!.members) as Array<{ userId: string; role: string }>;
const ids = (list: Array<{ _id: string }>) => list.map(w => w._id).sort();

describe('deletion preview', () => {
  it('sorts the workspaces into decide / handover / empty / memberships', async () => {
    const u = await newUser('Target');
    const other = await newUser('Other');
    const personal = await newWorkspace('Personal', u, [], { isPersonal: true });
    await addContent(personal, u);
    const globalsOnly = await newWorkspace('Globals only', u);
    await SqlGlobalEnvironment.create({ workspaceId: globalsOnly.id, variables: JSON.stringify([{ key: 'a', value: '1' }]) });
    const envOnly = await newWorkspace('Env only', u);
    await SqlEnvironment.create({ workspaceId: envOnly.id, name: 'E', createdBy: u.id });
    const empty = await newWorkspace('Empty', u);
    await SqlGlobalEnvironment.create({ workspaceId: empty.id, variables: JSON.stringify([{ key: '', value: '' }]) });
    await addHistory(u, empty);
    const shared = await newWorkspace('Shared', u, [[other, 'viewer']]);
    const theirs = await newWorkspace('Theirs', other, [[u, 'editor']]);

    const res = await preview(u);
    expect(res.status).toBe(200);
    expect(ids(res.body.decide)).toEqual([personal.id, globalsOnly.id, envOnly.id].sort());
    const p = res.body.decide.find((w: any) => w._id === personal.id);
    expect(p).toMatchObject({ name: 'Personal', isPersonal: true, counts: { collections: 1, folders: 1, requests: 1, environments: 1, globalVariables: 0 }, collectionNames: ['Personal collection'] });
    expect(ids(res.body.empty)).toEqual([empty.id]);
    expect(ids(res.body.handover)).toEqual([shared.id]);
    expect(res.body.handover[0].newOwner).toMatchObject({ _id: other.id, currentRole: 'viewer' });
    expect(ids(res.body.memberships)).toEqual([theirs.id]);
    expect(await SqlUser.findByPk(u.id)).not.toBeNull();
  });

  it('picks the new owner by role, then by earliest join date', async () => {
    const u = await newUser('Target');
    const [a, b, c] = [await newUser('A'), await newUser('B'), await newUser('C')];
    const ownerWins = await newWorkspace('1', u, [[a, 'editor', 2], [b, 'owner', 9]]);
    const editorWins = await newWorkspace('2', u, [[a, 'viewer', 2], [b, 'editor', 9]]);
    const earliest = await newWorkspace('3', u, [[a, 'editor', 9], [b, 'editor', 3], [c, 'editor', 5]]);
    const res = await preview(u);
    const chosen = Object.fromEntries(res.body.handover.map((w: any) => [w._id, w.newOwner._id]));
    expect(chosen).toEqual({ [ownerWins.id]: b.id, [editorWins.id]: b.id, [earliest.id]: b.id });
  });

  it('treats the only remaining owner-role member as an owner, and ignores members without an account', async () => {
    const u = await newUser('Target');
    const creator = await newUser('Creator');
    const demoted = await newWorkspace('Demoted creator', creator, [[u, 'owner']]);
    const demotedMembers = [{ userId: creator.id, role: 'viewer' }, { userId: u.id, role: 'owner' }];
    await demoted.update({ members: JSON.stringify(demotedMembers) });
    await writeWorkspaceMembers(demoted.id, demotedMembers);
    const ghost = await newWorkspace('Ghost member', u);
    const ghostMembers = [{ userId: u.id, role: 'owner' }, { userId: randomUUID(), role: 'owner' }];
    await ghost.update({ members: JSON.stringify(ghostMembers) });
    await writeWorkspaceMembers(ghost.id, ghostMembers);
    const res = await preview(u);
    expect(ids(res.body.handover)).toEqual([demoted.id]);
    expect(ids(res.body.empty)).toEqual([ghost.id]);
  });

  it('is refused for non-admins, for yourself and for unknown ids', async () => {
    const u = await newUser('Plain');
    expect((await preview(admin, u)).status).toBe(403);
    expect((await del(admin, undefined, u)).status).toBe(403);
    expect((await preview(admin)).status).toBe(400);
    expect((await del(admin)).status).toBe(400);
    expect((await request(app).get(`/api/admin/users/${randomUUID()}/deletion-preview`).set('Cookie', cookie(admin))).status).toBe(404);
  });
});

describe('deleting a user', () => {
  async function scenario() {
    const u = await newUser('Target');
    const viewer = await newUser('Viewer');
    const stranger = await newUser('Stranger');
    const keep = await newWorkspace('Keep me', u, [], { isPersonal: true, description: 'Personal workspace' });
    const kept = await addContent(keep, u);
    const drop = await newWorkspace('Drop me', u);
    const dropped = await addContent(drop, u);
    const shared = await newWorkspace('Shared', u, [[viewer, 'viewer']]);
    const sharedContent = await addContent(shared, u, [{ userId: viewer.id, role: 'viewer' }]);
    const foreign = await newWorkspace('Foreign', stranger);
    await addContent(foreign, stranger);
    return { u, viewer, stranger, keep, kept, drop, dropped, shared, sharedContent, foreign };
  }

  async function expectUntouched(s: Awaited<ReturnType<typeof scenario>>) {
    expect(await SqlUser.findByPk(s.u.id)).not.toBeNull();
    for (const w of [s.keep, s.drop, s.shared]) expect((await SqlWorkspace.findByPk(w.id))!.ownerId).toBe(s.u.id);
    expect((await SqlWorkspace.findByPk(s.foreign.id))!.ownerId).toBe(s.stranger.id);
    expect(await SqlRequest.findByPk(s.dropped.req.id)).not.toBeNull();
  }

  it('refuses a call without choices when there is content to decide about', async () => {
    const s = await scenario();
    const res = await del(s.u);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('WORKSPACE_DECISION_REQUIRED');
    expect(ids(res.body.plan.decide)).toEqual([s.keep.id, s.drop.id].sort());
    await expectUntouched(s);
  });

  it('rejects incomplete, foreign, shared, contradictory and malformed choices', async () => {
    const s = await scenario();
    const all = [s.keep.id, s.drop.id];
    const cases: Array<[object, number]> = [
      [{ transferWorkspaceIds: [s.keep.id] }, 409],
      [{ deleteWorkspaceIds: [...all, s.foreign.id] }, 400],
      [{ transferWorkspaceIds: [s.foreign.id], deleteWorkspaceIds: all }, 400],
      [{ transferWorkspaceIds: [randomUUID()], deleteWorkspaceIds: all }, 400],
      [{ deleteWorkspaceIds: [...all, s.shared.id] }, 409],
      [{ transferWorkspaceIds: [s.keep.id], deleteWorkspaceIds: all }, 400],
      [{ deleteWorkspaceIds: all, newOwnerId: s.stranger.id }, 400],
      [{ deleteWorkspaceIds: s.keep.id }, 400],
    ];
    for (const [body, status] of cases) expect([body, (await del(s.u, body)).status]).toEqual([body, status]);
    await expectUntouched(s);
  });

  it('never deletes a workspace that gained content after the admin looked', async () => {
    const u = await newUser('Target');
    const ws = await newWorkspace('Late content', u);
    expect(ids((await preview(u)).body.empty)).toEqual([ws.id]);
    await addContent(ws, u);
    expect((await del(u, { transferWorkspaceIds: [], deleteWorkspaceIds: [] })).status).toBe(409);
    expect(await SqlWorkspace.findByPk(ws.id)).not.toBeNull();
  });

  it('changes nothing when the delete fails half way', async () => {
    const s = await scenario();
    const spy = jest.spyOn(SqlUser, 'destroy').mockRejectedValueOnce(new Error('boom'));
    const quiet = jest.spyOn(console, 'error').mockImplementation(() => {});
    const res = await del(s.u, { transferWorkspaceIds: [s.keep.id], deleteWorkspaceIds: [s.drop.id] });
    spy.mockRestore();
    quiet.mockRestore();
    expect(res.status).toBe(500);
    await expectUntouched(s);
  });

  it('transfers, deletes and hands over as chosen, and leaves everything usable', async () => {
    const s = await scenario();
    const { u, viewer, stranger, keep, drop, shared, foreign } = s;
    const foreignMembers = [{ userId: stranger.id, role: 'owner' }, { userId: u.id, role: 'editor' }];
    await foreign.update({ members: JSON.stringify(foreignMembers) });
    await writeWorkspaceMembers(foreign.id, foreignMembers);
    await addHistory(u, keep, 70);
    await addHistory(u, shared, 30);
    await addHistory(viewer, shared, 5);
    const link = (shortId: string, workspaceId: string, collectionId: string) =>
      SqlSharedLink.create({ shortId, token: randomUUID(), workspaceId, collectionId, createdBy: u.id });
    await link('sharedlink0000000001', shared.id, s.sharedContent.col.id);
    await link('droplink000000000001', drop.id, s.dropped.col.id);
    const inviteLink = await SqlWorkspaceInviteLink.create({ workspaceId: shared.id, tokenHash: randomUUID(), role: 'owner', singleUse: false, useCount: 0, expiresAt: new Date(Date.now() + 3600_000), createdBy: u.id });
    await SqlWorkspaceInvite.create({ workspaceId: foreign.id, email: u.email, role: 'editor', invitedBy: stranger.id });

    // Warm the viewer's cached role: the promotion has to be visible immediately.
    expect((await request(app).put(`/api/workspaces/${shared.id}`).set('Cookie', cookie(viewer)).send({ name: 'x' })).status).toBe(403);

    const res = await del(u, { transferWorkspaceIds: [keep.id], deleteWorkspaceIds: [drop.id] });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ workspacesTransferred: 1, workspacesDeleted: 1, workspacesHandedOver: 1, membershipsRemoved: 1 });
    expect(await SqlUser.findByPk(u.id)).toBeNull();

    const transferred = (await SqlWorkspace.findByPk(keep.id))!;
    expect(transferred.ownerId).toBe(admin.id);
    expect(!!transferred.isPersonal).toBe(false);
    expect(await members(keep.id)).toEqual([expect.objectContaining({ userId: admin.id, role: 'owner' })]);
    expect(await SqlRequest.findByPk(s.kept.req.id)).not.toBeNull();
    expect(await SqlEnvironment.findByPk(s.kept.env.id)).not.toBeNull();
    expect(await SqlHistory.count({ where: { workspaceId: keep.id, userId: admin.id } })).toBe(1);
    expect(Number((await SqlUser.findByPk(admin.id))!.historyUsedBytes)).toBe(70);

    expect(await SqlWorkspace.findByPk(drop.id)).toBeNull();
    expect(await SqlCollection.count({ where: { workspaceId: drop.id } })).toBe(0);
    expect(await SqlFolder.findByPk(s.dropped.folder.id)).toBeNull();
    expect(await SqlRequest.findByPk(s.dropped.req.id)).toBeNull();
    expect(await SqlEnvironment.findByPk(s.dropped.env.id)).toBeNull();
    expect(await SqlSharedLink.count({ where: { workspaceId: drop.id } })).toBe(0);

    expect((await SqlWorkspace.findByPk(shared.id))!.ownerId).toBe(viewer.id);
    expect(await members(shared.id)).toEqual([expect.objectContaining({ userId: viewer.id, role: 'owner' })]);
    expect(await SqlHistory.count({ where: { userId: u.id } })).toBe(0);
    expect(await SqlHistory.count({ where: { workspaceId: shared.id, userId: viewer.id } })).toBe(1);
    const asViewer = (r: request.Test) => r.set('Cookie', cookie(viewer));
    expect((await asViewer(request(app).put(`/api/workspaces/${shared.id}`)).send({ name: 'Mine now' })).status).toBe(200);
    // The old collection-level "viewer" restriction on the new owner is gone.
    expect((await asViewer(request(app).put(`/api/collections/${s.sharedContent.col.id}`)).send({ name: 'Renamed' })).status).toBe(200);
    expect((await asViewer(request(app).delete('/api/share/sharedlink0000000001'))).status).toBe(200);
    expect((await SqlWorkspaceInviteLink.findByPk(inviteLink.id))!.revokedAt).not.toBeNull();

    expect(await members(foreign.id)).toEqual([expect.objectContaining({ userId: stranger.id, role: 'owner' })]);
    expect(await SqlWorkspaceInvite.count({ where: { email: u.email } })).toBe(0);
    expect((await request(app).get('/api/auth/me').set('Cookie', cookie(u))).status).toBe(401);

    const audit = await SqlAuditLog.findOne({ where: { action: 'admin.user.delete', targetId: u.id } });
    const details = JSON.parse(audit!.details!);
    expect(details).toMatchObject({ email: u.email, workspacesTransferred: 1, workspacesDeleted: 1, workspacesHandedOver: 1 });
    expect(details.deleted).toEqual([{ _id: drop.id, name: 'Drop me', reason: 'chosen' }]);
    expect(details.transferredToAdmin).toEqual([{ _id: keep.id, name: 'Keep me' }]);
    expect(details.handedOver[0]).toMatchObject({ _id: shared.id, newOwnerId: viewer.id });
    await expectTableMatchesJson();
    expect(await SqlWorkspaceMember.count({ where: { workspaceId: drop.id } })).toBe(0);
    expect(await SqlWorkspaceMember.count({ where: { userId: u.id } })).toBe(0);
  });

  it('needs no choices when everything solely owned is empty; shared workspaces survive', async () => {
    const u = await newUser('Target');
    const other = await newUser('Other');
    const personal = await newWorkspace('Empty personal', u, [], { isPersonal: true });
    const plain = await newWorkspace('Empty plain', u);
    const sharedPersonal = await newWorkspace('Shared personal', u, [[other, 'editor']], { isPersonal: true });
    const res = await del(u);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ workspacesDeleted: 2, workspacesTransferred: 0, workspacesHandedOver: 1 });
    expect(await SqlWorkspace.findByPk(personal.id)).toBeNull();
    expect(await SqlWorkspace.findByPk(plain.id)).toBeNull();
    const w = (await SqlWorkspace.findByPk(sharedPersonal.id))!;
    expect(w.ownerId).toBe(other.id);
    expect(!!w.isPersonal).toBe(false);
    await expectTableMatchesJson();
  });

  it('removes the access tokens of the deleted user and keeps everyone else\'s', async () => {
    const u = await newUser('Tokened');
    const other = await newUser('Other');
    const mk = (userId: string) => SqlAccessToken.create({ userId, name: 't', tokenHash: randomUUID(), expiresAt: new Date(Date.now() + 3600_000) });
    const mine = await mk(u.id);
    const theirs = await mk(other.id);
    expect((await del(u)).status).toBe(200);
    expect(await SqlAccessToken.findByPk(mine.id)).toBeNull();
    expect(await SqlAccessToken.findByPk(theirs.id)).not.toBeNull();
  });
});
