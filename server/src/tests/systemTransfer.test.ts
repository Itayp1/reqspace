/**
 * Whole-system export / import: encryption envelope, replace and merge round trips (SQLite in-memory).
 */
import { Sequelize } from 'sequelize';
import { v4 as uuidv4 } from 'uuid';

let sq: Sequelize;

jest.mock('../db/sequelize', () => {
  const actual = jest.requireActual('../db/sequelize');
  return { ...actual, getSequelize: () => sq, initSequelize: () => sq };
});
jest.mock('../db/connect', () => ({ connectDb: jest.fn() }));

import {
  initSqlModels, SqlUser, SqlWorkspace, SqlCollection, SqlFolder, SqlRequest, SqlEnvironment, SqlAccessToken, SqlWorkspaceMember,
} from '../db/sql-models';
import { buildDump, encryptDump, decryptDump, previewImport, applyImport, TransferError } from '../utils/systemTransfer';
import { writeWorkspaceMembers } from '../db/workspaceMembersSync';
import { open } from '../utils/cryptoBox';

const ids = { admin: uuidv4(), bob: uuidv4(), ws: uuidv4(), col: uuidv4(), parent: uuidv4(), child: uuidv4(), req: uuidv4(), env: uuidv4() };

async function seed() {
  await SqlUser.create({ id: ids.admin, name: 'Admin', email: 'admin@x.test', passwordHash: 'hash-a', authType: 'local', isSuperAdmin: true, status: 'active', settings: '{}', clientCertificates: '[]', historyUsedBytes: 0, mustChangePassword: false, tokenVersion: 0 } as any);
  await SqlUser.create({ id: ids.bob, name: 'Bob', email: 'bob@x.test', passwordHash: 'hash-b', authType: 'local', isSuperAdmin: false, status: 'active', settings: '{}', clientCertificates: JSON.stringify([{ host: 'h', key: 'KEY', passphrase: 'PASS' }]), historyUsedBytes: 0, mustChangePassword: false, tokenVersion: 0 } as any);
  await SqlWorkspace.create({ id: ids.ws, name: 'WS', description: '', ownerId: ids.bob, isPublic: false, isPersonal: true } as any);
  await writeWorkspaceMembers(ids.ws, [{ userId: ids.bob, role: 'owner' }]);
  await SqlCollection.create({ id: ids.col, workspaceId: ids.ws, name: 'Col', createdBy: ids.bob } as any);
  // The child is created first on purpose: import must still insert the parent before it.
  await SqlFolder.create({ id: ids.parent, collectionId: ids.col, parentFolderId: null, name: 'Parent' } as any);
  await SqlFolder.create({ id: ids.child, collectionId: ids.col, parentFolderId: ids.parent, name: 'Child' } as any);
  await SqlRequest.create({ id: ids.req, collectionId: ids.col, folderId: ids.child, name: 'Req', method: 'GET', url: 'http://a', createdBy: ids.bob } as any);
  await SqlEnvironment.create({ id: ids.env, workspaceId: ids.ws, name: 'Env', variables: JSON.stringify([{ key: 'k', currentValue: 'secret-v', type: 'secret' }]), createdBy: ids.bob } as any);
}

beforeAll(async () => {
  sq = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false });
  initSqlModels();
  await sq.sync({ force: true });
  await seed();
});
afterAll(() => sq.close());

describe('system transfer', () => {
  it('encrypts with the password and rejects a wrong one', async () => {
    const file = await encryptDump(await buildDump({ includeHistory: false }), 'correct horse');
    expect(file.toString()).not.toContain('secret-v');
    expect(file.toString()).not.toContain('hash-b');
    expect((await decryptDump(file, 'correct horse')).tables.users).toHaveLength(2);
    await expect(decryptDump(file, 'wrong password')).rejects.toMatchObject({ status: 422 });
    await expect(decryptDump(Buffer.from('{"nope":1}'), 'x')).rejects.toBeInstanceOf(TransferError);
  });

  it('merge skips what exists and reuses accounts with the same email', async () => {
    const dump = await buildDump({ includeHistory: false });
    // Same data under a different user id for bob: should be mapped onto the existing bob.
    const otherBob = uuidv4();
    dump.tables.users.find((u: any) => u.email === 'bob@x.test').id = otherBob;
    dump.tables.workspaces[0].id = uuidv4();
    dump.tables.workspaces[0].ownerId = otherBob;
    const prev = await previewImport(dump, 'merge');
    expect(prev.emailConflicts).toBe(2); // admin and bob both exist here
    const res = await applyImport(dump, { mode: 'merge', applyConfig: false, onConflict: 'keep' });
    expect(res.skipped.users).toBe(2);
    expect(await SqlUser.count()).toBe(2);
    const imported = await SqlWorkspace.findOne({ where: { id: dump.tables.workspaces[0].id } });
    expect(imported?.ownerId).toBe(ids.bob);
    expect(imported?.isPersonal).toBe(false);
    // The backup file carries each workspace's members array; import writes workspace_members from it.
    const rows = await SqlWorkspaceMember.findAll({ where: { workspaceId: imported!.id }, raw: true });
    expect(rows.map((r: any) => `${r.userId}:${r.role}`)).toEqual([`${ids.bob}:owner`]);
    expect(rows).toHaveLength(1);
  });

  it('merge asks: reports conflicts in the preview and refuses to apply without onConflict', async () => {
    const dump = await buildDump({ includeHistory: false });
    const prev: any = await previewImport(dump, 'merge');
    expect(prev.accountConflictsTotal).toBe(2);
    expect(prev.accountConflicts).toEqual(expect.arrayContaining([{ email: 'admin@x.test', existingIsSuperAdmin: true, backupIsSuperAdmin: true }]));
    expect(prev.itemConflicts).toMatchObject({ collections: 1, folders: 2, requests: 1, environments: 1 });
    await expect(applyImport(dump, { mode: 'merge', applyConfig: false })).rejects.toMatchObject({ status: 400 });
  });

  it('merge overwrite upserts rows with the same id and the account password; keep leaves them as they are', async () => {
    const dump = await buildDump({ includeHistory: false });
    dump.tables.requests[0].name = 'Req from backup';
    dump.tables.users.find((u: any) => u.email === 'bob@x.test').passwordHash = 'hash-from-backup';
    dump.tables.users.find((u: any) => u.email === 'bob@x.test').name = 'Bob backup';
    await applyImport(dump, { mode: 'merge', applyConfig: false, onConflict: 'keep' });
    expect((await SqlRequest.findByPk(ids.req))?.name).toBe('Req');
    expect((await SqlUser.findByPk(ids.bob))?.passwordHash).toBe('hash-b');

    const res: any = await applyImport(dump, { mode: 'merge', applyConfig: false, onConflict: 'overwrite' });
    expect((await SqlRequest.findByPk(ids.req))?.name).toBe('Req from backup');
    const bob = await SqlUser.findByPk(ids.bob);
    expect(bob?.passwordHash).toBe('hash-from-backup');
    expect(bob?.name).toBe('Bob backup');
    expect(bob?.tokenVersion).toBe(1); // the old sessions are invalid
    expect((await SqlUser.findByPk(ids.admin))?.tokenVersion).toBe(0); // unchanged account: sessions stay
    expect(await SqlUser.count()).toBe(2);
    expect(res.overwritten.users).toBe(2);
    expect(res.overwritten.requests).toBe(1);
  });

  it('merge keep leaves the members of an existing workspace alone; overwrite takes the backup members', async () => {
    const dump = await buildDump({ includeHistory: false });
    const w = dump.tables.workspaces.find((x: any) => x.id === ids.ws);
    w.members = [{ userId: ids.bob, role: 'owner', joinedAt: new Date().toISOString() }, { userId: ids.admin, role: 'viewer', joinedAt: new Date().toISOString() }];
    const members = async () => (await SqlWorkspaceMember.findAll({ where: { workspaceId: ids.ws }, raw: true }) as any[]).map(r => `${r.userId}:${r.role}`).sort();
    await applyImport(dump, { mode: 'merge', applyConfig: false, onConflict: 'keep' });
    expect(await members()).toEqual([`${ids.bob}:owner`]);
    await applyImport(dump, { mode: 'merge', applyConfig: false, onConflict: 'overwrite' });
    expect(await members()).toEqual([`${ids.admin}:viewer`, `${ids.bob}:owner`].sort());
    await writeWorkspaceMembers(ids.ws, [{ userId: ids.bob, role: 'owner' }]); // leave the shared seed as it was
  });

  it('replace restores everything into an emptied database', async () => {
    const file = await encryptDump(await buildDump({ includeHistory: false }), 'pw-12345');
    for (const m of [SqlRequest, SqlFolder, SqlCollection, SqlEnvironment, SqlWorkspace, SqlUser]) await (m as any).destroy({ where: {} });
    const res = await applyImport(await decryptDump(file, 'pw-12345'), { mode: 'replace', applyConfig: false });
    expect(res.inserted.users).toBe(2);
    expect(await SqlFolder.count()).toBe(2);
    expect((await SqlRequest.findByPk(ids.req))?.folderId).toBe(ids.child);
    const env = await SqlEnvironment.findByPk(ids.env);
    expect(JSON.parse(env!.variables)[0].currentValue).toBe('secret-v');
    const bob = await SqlUser.findByPk(ids.bob);
    expect(open(JSON.parse(bob!.clientCertificates)[0].passphrase)).toBe('PASS');
    const rows = await SqlWorkspaceMember.findAll({ raw: true });
    const wsIds = (await SqlWorkspace.findAll({ attributes: ['id'], raw: true })).map(w => w.id);
    expect(wsIds).toContain(ids.ws);
    expect(rows.map((r: any) => `${r.workspaceId}:${r.userId}:${r.role}`).sort()).toEqual(wsIds.map(id => `${id}:${ids.bob}:owner`).sort());
  });

  it('export keeps each workspace members array (built from workspace_members); an old file with a JSON string imports too', async () => {
    const dump = await buildDump({ includeHistory: false });
    expect(dump.tables.workspaces[0].members).toEqual([expect.objectContaining({ userId: ids.bob, role: 'owner' })]);
    dump.tables.workspaces[0].members = JSON.stringify(dump.tables.workspaces[0].members); // format of older versions
    for (const m of [SqlRequest, SqlFolder, SqlCollection, SqlEnvironment, SqlWorkspace, SqlUser]) await (m as any).destroy({ where: {} });
    await applyImport(dump, { mode: 'replace', applyConfig: false });
    const wsIds = dump.tables.workspaces.map((w: any) => w.id);
    expect((await SqlWorkspaceMember.findAll({ raw: true })).map((r: any) => `${r.workspaceId}:${r.userId}:${r.role}`).sort()).toEqual(wsIds.map((id: string) => `${id}:${ids.bob}:owner`).sort());
  });

  it('[SEC-TOKEN-RESTORE] replace revokes every access token: tokens minted after the backup do not survive a restore', async () => {
    const file = await encryptDump(await buildDump({ includeHistory: false }), 'pw-12345');
    const { AccessTokenRepository } = await import('../repositories/AccessTokenRepository');
    await AccessTokenRepository.create(ids.bob, 'minted after the backup', 7);
    await applyImport(await decryptDump(file, 'pw-12345'), { mode: 'replace', applyConfig: false });
    expect(await SqlAccessToken.count()).toBe(0);
  });

  it('refuses a file without an active admin', async () => {
    const dump = await buildDump({ includeHistory: false });
    dump.tables.users = dump.tables.users.filter((u: any) => !u.isSuperAdmin);
    await expect(applyImport(dump, { mode: 'replace', applyConfig: false })).rejects.toBeInstanceOf(TransferError);
    expect(await SqlUser.count()).toBe(2); // nothing was touched
  });
});
