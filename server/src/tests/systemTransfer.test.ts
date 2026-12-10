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
// The workspace import route is tested without a session: the admin check is covered by the e2e specs.
jest.mock('../middleware/auth', () => ({
  ...jest.requireActual('../middleware/auth'),
  authenticate: (req: any, _res: any, next: any) => { req.user = { _id: ids.admin, id: ids.admin }; next(); },
  requireSuperAdmin: (_req: any, _res: any, next: any) => next(),
}));

import {
  initSqlModels, SqlUser, SqlWorkspace, SqlCollection, SqlFolder, SqlRequest, SqlEnvironment, SqlAccessToken, SqlWorkspaceMember, SqlRequestSnapshot,
} from '../db/sql-models';
import {
  buildDump, decryptDump, previewImport, applyImport, TransferError, SystemDump, exportRecords, encryptRecords, openBackup,
} from '../utils/systemTransfer';
import { FileRepository, sha256Of } from '../repositories/FileRepository';
import crypto from 'crypto';
import zlib from 'zlib';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { writeWorkspaceMembers } from '../db/workspaceMembersSync';
import { open } from '../utils/cryptoBox';
import express from 'express';
import request from 'supertest';
import adminRouter from '../routes/admin';
import { SnapshotRepository } from '../repositories/SnapshotRepository';
import { ENV_REGISTRY } from '../utils/serverEnvironment';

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

/** The version 1 file as servers up to now wrote it: files of this shape must keep restoring. */
async function encryptDump(dump: SystemDump, password: string): Promise<Buffer> {
  const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12);
  const key = crypto.scryptSync(password, salt, 32, { N: 1 << 15, r: 8, p: 1, maxmem: 128 * 1024 * 1024 });
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(zlib.gzipSync(JSON.stringify(dump))), cipher.final()]);
  return Buffer.from(JSON.stringify({
    format: 'reqspace-system-export', version: 1, kdf: 'scrypt', salt: salt.toString('base64'), iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64'),
  }));
}

const tmpFiles: string[] = [];
function onDisk(data: Buffer): string {
  const file = path.join(os.tmpdir(), `rs-transfer-test-${uuidv4()}`);
  fs.writeFileSync(file, data);
  tmpFiles.push(file);
  return file;
}
async function streamed(password: string): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const c of encryptRecords(exportRecords({ includeHistory: false }), password)) chunks.push(c);
  return Buffer.concat(chunks);
}
afterAll(() => tmpFiles.forEach((f) => fs.rmSync(f, { force: true })));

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

  it('[STREAM-BACKUP] the streamed file carries attached files and restores them with refs and the usage counter', async () => {
    const data = Buffer.from([0, 1, 2, 255, 10, 13]), sha256 = sha256Of(data);
    await FileRepository.put(ids.ws, sha256, data, 'application/x-test', ids.bob);
    await SqlRequest.update({ body: JSON.stringify({ mode: 'binary', binary: { filename: 'a.bin', sha256 } }) }, { where: { id: ids.req } });
    const file = await streamed('pw-12345');
    expect(file.subarray(0, file.indexOf(10)).toString()).toContain('"version":2');
    const source = await openBackup(onDisk(file), 'pw-12345');
    expect((await previewImport(source, 'replace')).counts.users).toBe(await SqlUser.count());

    const requests = await SqlRequest.count();
    await FileRepository.deleteByWorkspace(ids.ws);
    await applyImport(source, { mode: 'replace', applyConfig: false });
    expect(await SqlRequest.count()).toBe(requests);
    expect((await FileRepository.get(ids.ws, sha256))?.data.equals(data)).toBe(true);
    expect([...await FileRepository.refHashes('request', ids.req)]).toEqual([sha256]);
    expect(await FileRepository.usedBytes(ids.ws)).toBe(data.length);
    // A merge over the same data keeps one copy and the same count.
    await applyImport(source, { mode: 'merge', applyConfig: false, onConflict: 'overwrite' });
    expect(await FileRepository.usedBytes(ids.ws)).toBe(data.length);
  });

  it('[STREAM-BACKUP] a wrong password, a changed tag or a cut file is refused and nothing changes', async () => {
    const file = await streamed('pw-12345');
    await expect(previewImport(await openBackup(onDisk(file), 'nope-nope'), 'replace')).rejects.toMatchObject({ status: 422 });
    const tampered = Buffer.from(file);
    tampered[tampered.length - 1] ^= 1; // only the tag: everything decrypts and parses, then must not be committed
    const before = await SqlUser.count();
    await SqlCollection.create({ id: uuidv4(), workspaceId: ids.ws, name: 'Later', createdBy: ids.bob } as any);
    for (const bad of [tampered, file.subarray(0, file.length - 40)]) {
      await expect(applyImport(await openBackup(onDisk(bad), 'pw-12345'), { mode: 'replace', applyConfig: false })).rejects.toMatchObject({ status: 422 });
    }
    expect(await SqlUser.count()).toBe(before);
    expect(await SqlCollection.count({ where: { name: 'Later' } })).toBe(1);
  });

  it('[STREAM-BACKUP] a version 1 file from an older server still restores', async () => {
    const dump = await buildDump({ includeHistory: false });
    delete dump.blobs;
    const users = await SqlUser.count(), folders = await SqlFolder.count();
    const source = await openBackup(onDisk(await encryptDump(dump, 'pw-12345')), 'pw-12345');
    await applyImport(source, { mode: 'replace', applyConfig: false });
    expect(await SqlUser.count()).toBe(users);
    expect(await SqlFolder.count()).toBe(folders);
  });

  it('[BACKUP-SNAPSHOTS] saved responses and their files survive a restore; an older file leaves them in place', async () => {
    const data = Buffer.from('snapshot file bytes'), sha256 = sha256Of(data);
    await FileRepository.put(ids.ws, sha256, data, 'application/x-test', ids.bob);
    const snap = await SnapshotRepository.create({ requestId: ids.req, collectionId: ids.col, workspaceId: ids.ws, createdBy: ids.bob }, {
      name: 'Saved', includeSecrets: true,
      request: { method: 'POST', url: 'http://a', auth: { type: 'bearer', bearer: { token: 'SNAP-TOKEN' } }, body: { mode: 'binary', binary: { filename: 's.bin', sha256 } } },
      response: { status: 201, statusText: 'Created', headers: {}, body: 'saved body', responseTime: 5, size: 10 },
    });
    const file = await streamed('pw-12345');
    await SqlRequestSnapshot.destroy({ where: {} });
    await FileRepository.deleteByWorkspace(ids.ws);
    await applyImport(await openBackup(onDisk(file), 'pw-12345'), { mode: 'replace', applyConfig: false });
    const back = await SnapshotRepository.findById(snap.id);
    expect(back?.response.body).toBe('saved body');
    expect(back?.request.auth.bearer.token).toBe('SNAP-TOKEN');
    expect([...await FileRepository.refHashes('snapshot', snap.id)]).toEqual([sha256]);
    expect((await FileRepository.get(ids.ws, sha256))?.data.equals(data)).toBe(true);

    // A file written before saved responses travelled: the ones whose request is restored stay, with their files; orphans go.
    const old = await buildDump({ includeHistory: false });
    delete (old.tables as any).requestSnapshots;
    delete (old.meta as any).includesSnapshots;
    await SqlRequestSnapshot.create({ ...(await SqlRequestSnapshot.findByPk(snap.id))!.get({ plain: true }), id: uuidv4(), requestId: uuidv4() });
    await applyImport(old, { mode: 'replace', applyConfig: false });
    expect((await SqlRequestSnapshot.findAll()).map(r => r.id)).toEqual([snap.id]);
    expect([...await FileRepository.refHashes('snapshot', snap.id)]).toEqual([sha256]);
  });
});

describe('[BACKUP-LIMIT] workspace import takes what the export writes', () => {
  const app = express().use('/api/admin', adminRouter);
  const newWorkspace = async () => (await SqlWorkspace.create({ id: uuidv4(), name: 'Target', description: '', ownerId: ids.admin, isPublic: false, isPersonal: false } as any)).id;
  const send = (workspaceId: string, body: string) => request(app).post(`/api/admin/import/${workspaceId}`).set('Content-Type', 'application/json').send(body);

  it('the default ceiling is above a large export', () => {
    expect(ENV_REGISTRY.find(e => e.name === 'SYSTEM_IMPORT_MAX_SIZE')?.default).toBe('4gb');
  });

  it('is read in pieces (never one JSON.parse of the file), with files, nested folders in any order and tricky strings', async () => {
    const data = Buffer.from('attached'), sha256 = sha256Of(data);
    const parent = uuidv4(), child = uuidv4(), col = uuidv4();
    const tricky = 'quote " slash \\ brace } ] , { [ ' + 'x'.repeat(200_000) + '\\';
    const dump = {
      workspace: { id: 'w', name: 'W', members: [{ userId: 'u' }] },
      collections: [{ id: col, name: 'Imported', createdBy: ids.admin }],
      folders: [{ id: child, collectionId: col, parentFolderId: parent, name: 'Child' }, { id: parent, collectionId: col, parentFolderId: null, name: 'Parent' }],
      requests: Array.from({ length: 12 }, (_, i) => ({ id: uuidv4(), collectionId: col, folderId: child, name: `r${i}`, method: 'GET', url: tricky, createdBy: ids.admin,
        body: JSON.stringify({ mode: 'binary', binary: { filename: 'a', sha256 } }) })),
      environments: [],
      files: { [sha256]: { contentType: 'text/plain', data: data.toString('base64') } },
    };
    const body = JSON.stringify(dump, null, 1);
    const workspaceId = await newWorkspace();
    const parse = jest.spyOn(JSON, 'parse');
    const res = await send(workspaceId, body);
    const longest = Math.max(...parse.mock.calls.map(c => String(c[0]).length));
    parse.mockRestore();
    expect(res.body).toEqual({ message: 'Import successful' });
    expect(longest).toBeLessThan(body.length / 4);
    const [made] = await SqlCollection.findAll({ where: { workspaceId } });
    const folders = await SqlFolder.findAll({ where: { collectionId: made.id } });
    expect(folders.find(f => f.name === 'Child')?.parentFolderId).toBe(folders.find(f => f.name === 'Parent')?.id);
    const requests = await SqlRequest.findAll({ where: { collectionId: made.id } });
    expect(requests.map(r => r.url)).toEqual(Array(12).fill(tricky));
    expect([...await FileRepository.refHashes('request', requests[0].id)]).toEqual([sha256]);
  });

  it('refuses a file above the ceiling or a cut file with a clear message and imports nothing', async () => {
    const workspaceId = await newWorkspace();
    const body = JSON.stringify({ collections: [{ id: uuidv4(), name: 'Nope', createdBy: ids.admin }], padding: ['y'.repeat(4000)] });
    const cut = await send(workspaceId, body.slice(0, -30));
    expect(cut.status).toBe(400);
    expect(cut.body.message).toContain('damaged');
    process.env.SYSTEM_IMPORT_MAX_SIZE = '2kb';
    const big = await send(workspaceId, body);
    delete process.env.SYSTEM_IMPORT_MAX_SIZE;
    expect(big.status).toBe(413);
    expect(big.body.message).toContain('SYSTEM_IMPORT_MAX_SIZE');
    expect(await SqlCollection.count({ where: { workspaceId } })).toBe(0);
  });
});
