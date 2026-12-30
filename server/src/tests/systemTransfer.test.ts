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
  initSqlModels, SqlUser, SqlWorkspace, SqlCollection, SqlFolder, SqlRequest, SqlEnvironment, SqlAccessToken, SqlWorkspaceMember, SqlRequestSnapshot, SqlApiSchema,
} from '../db/sql-models';
import {
  buildDump, decryptDump, previewImport, applyImport, TransferError, SystemDump, exportRecords, encryptRecords, openBackup,
} from '../utils/systemTransfer';
import { FileRepository, sha256Of } from '../repositories/FileRepository';
import { EnvironmentRepository } from '../repositories/EnvironmentRepository';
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
import { ApiSchemaRepository } from '../repositories/ApiSchemaRepository';
import { guardRequestTime, UPLOAD_TIMEOUT_MS } from '../utils/requestDeadline';
import http from 'http';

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

  it('[PASSWORD-RESET] the backup carries a temporary password expiry, and overwriting a password brings it along', async () => {
    const expiry = new Date(Date.now() + 86_400_000);
    await SqlUser.update({ passwordHash: 'hash-temp', mustChangePassword: true, tempPasswordExpiresAt: expiry }, { where: { id: ids.bob } });
    const dump = await buildDump({ includeHistory: false });
    await SqlUser.update({ passwordHash: 'hash-own', mustChangePassword: false, tempPasswordExpiresAt: null }, { where: { id: ids.bob } });
    await applyImport(dump, { mode: 'merge', applyConfig: false, onConflict: 'overwrite' });
    const bob = (await SqlUser.findByPk(ids.bob))!;
    expect(bob.passwordHash).toBe('hash-temp');
    expect(bob.mustChangePassword).toBe(true); // the temporary password must not come back as a permanent one
    expect(new Date(bob.tempPasswordExpiresAt!).getTime()).toBe(expiry.getTime());
    await applyImport(dump, { mode: 'replace', applyConfig: false });
    expect(new Date((await SqlUser.findByPk(ids.bob))!.tempPasswordExpiresAt!).getTime()).toBe(expiry.getTime());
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

  it('[FILE-VARS] a file held only by a file variable survives a restore and the garbage collector', async () => {
    const data = Buffer.from('held by a variable'), other = Buffer.from('held by Globals');
    for (const d of [data, other]) await FileRepository.put(ids.ws, sha256Of(d), d, 'text/plain', ids.bob);
    const fileVar = (d: Buffer) => [{ key: 'doc', type: 'file', enabled: true, file: { sha256: sha256Of(d), name: 'a.txt', contentType: 'text/plain', mode: 'asis' } }] as any;
    const env = await EnvironmentRepository.create({ workspaceId: ids.ws, name: 'Files', createdBy: ids.bob, variables: fileVar(data) });
    const globals = await EnvironmentRepository.upsertGlobal(ids.ws, fileVar(other));
    const source = await openBackup(onDisk(await streamed('pw-12345')), 'pw-12345');

    await FileRepository.deleteByWorkspace(ids.ws);
    await applyImport(source, { mode: 'replace', applyConfig: false });
    expect([...await FileRepository.refHashes('environment', env.id)]).toEqual([sha256Of(data)]);
    expect([...await FileRepository.refHashes('global', globals.id)]).toEqual([sha256Of(other)]);
    await FileRepository.collectGarbage(0);
    for (const d of [data, other]) expect((await FileRepository.get(ids.ws, sha256Of(d)))?.data.equals(d)).toBe(true);
    // A merge writes the references again as well.
    await applyImport(source, { mode: 'merge', applyConfig: false, onConflict: 'keep' });
    expect([...await FileRepository.refHashes('environment', env.id)]).toEqual([sha256Of(data)]);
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
  it('[BACKUP-WSDL] imported WSDL schemas and the request links survive a restore; an older file leaves them in place', async () => {
    const schema = await ApiSchemaRepository.create({ collectionId: ids.col, kind: 'wsdl', name: 'Svc', files: '[{"name":"a.wsdl"}]', validation: '{}', sha256: 'a'.repeat(64), sizeBytes: 2, createdBy: ids.bob });
    await SqlRequest.update({ settings: JSON.stringify({ schema: { id: schema.id, operation: 'P#Op' } }) }, { where: { id: ids.req } });
    const file = await streamed('pw-12345');
    await SqlApiSchema.destroy({ where: {} });
    await applyImport(await openBackup(onDisk(file), 'pw-12345'), { mode: 'replace', applyConfig: false });
    expect((await ApiSchemaRepository.findById(schema.id))?.files).toBe('[{"name":"a.wsdl"}]');
    expect(JSON.parse((await SqlRequest.findByPk(ids.req))!.settings).schema.id).toBe(schema.id);

    const old = await buildDump({ includeHistory: false });
    delete (old.tables as any).apiSchemas;
    delete (old.meta as any).includesApiSchemas;
    await SqlApiSchema.create({ ...(await SqlApiSchema.findByPk(schema.id))!.get({ plain: true }), id: uuidv4(), collectionId: uuidv4() });
    await applyImport(old, { mode: 'replace', applyConfig: false });
    expect((await SqlApiSchema.findAll()).map(r => r.id)).toEqual([schema.id]);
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

  it('[FILE-VARS] the export carries the files of file variables and the Globals; append adds missing names, overwrite replaces', async () => {
    const data = Buffer.from('of an environment'), other = Buffer.from('of Globals');
    const fileVar = (key: string, d: Buffer) => ({ key, type: 'file', enabled: true, file: { sha256: sha256Of(d), name: 'a.txt', contentType: 'text/plain', mode: 'asis' } }) as any;
    const source = await newWorkspace();
    for (const d of [data, other]) await FileRepository.put(source, sha256Of(d), d, 'text/plain', ids.admin);
    await EnvironmentRepository.create({ workspaceId: source, name: 'Files', createdBy: ids.admin, variables: [fileVar('doc', data)] });
    await EnvironmentRepository.upsertGlobal(source, [{ key: 'shared', initialValue: 'from-file', currentValue: 'from-file', enabled: true } as any, fileVar('logo', other)]);
    const dump = (await request(app).get(`/api/admin/export/${source}`).buffer(true).parse((res, done) => { let s = ''; res.on('data', (c) => { s += c; }); res.on('end', () => done(null, s)); })).body as string;
    const parsed = JSON.parse(dump);
    expect(Object.keys(parsed.files).sort()).toEqual([sha256Of(data), sha256Of(other)].sort());
    expect(JSON.parse(parsed.globals[0].variables).map((v: any) => v.key)).toEqual(['shared', 'logo']);

    const target = await newWorkspace();
    await EnvironmentRepository.upsertGlobal(target, [{ key: 'shared', initialValue: 'mine', currentValue: 'mine', enabled: true } as any, { key: 'own', initialValue: '1', currentValue: '1', enabled: true } as any]);
    expect((await send(target, dump).query({ mode: 'append' })).body).toEqual({ message: 'Import successful' });
    let globals = (await EnvironmentRepository.findGlobal(target))!;
    expect((globals.variables as any[]).map((v) => [v.key, v.currentValue ?? v.file?.sha256])).toEqual([['shared', 'mine'], ['own', '1'], ['logo', sha256Of(other)]]);
    expect([...await FileRepository.refHashes('global', globals.id)]).toEqual([sha256Of(other)]);
    await FileRepository.collectGarbage(0);
    expect((await FileRepository.get(target, sha256Of(other)))?.data.equals(other)).toBe(true);

    expect((await send(target, dump).query({ mode: 'overwrite' })).body).toEqual({ message: 'Import successful' });
    globals = (await EnvironmentRepository.findGlobal(target))!;
    expect((globals.variables as any[]).map((v) => v.key)).toEqual(['shared', 'logo']);
    expect((globals.variables as any[])[0].currentValue).toBe('from-file');
    // An older export has no "globals": the Global variables stay as they are.
    const { globals: _g, ...old } = parsed;
    expect((await send(target, JSON.stringify(old)).query({ mode: 'append' })).body).toEqual({ message: 'Import successful' });
    expect(((await EnvironmentRepository.findGlobal(target))!.variables as any[]).map((v) => v.key)).toEqual(['shared', 'logo']);
  });

  it('[ENV-COLOR] a workspace export and import keep the environment color and "ask before sending"; unknown values are dropped', async () => {
    const source = await newWorkspace();
    await EnvironmentRepository.create({ workspaceId: source, name: 'production', createdBy: ids.admin, color: 'red', askBeforeSend: 'changes' });
    const dump = (await request(app).get(`/api/admin/export/${source}`).buffer(true).parse((res, done) => { let s = ''; res.on('data', (c) => { s += c; }); res.on('end', () => done(null, s)); })).body as string;
    const target = await newWorkspace();
    expect((await send(target, dump)).body).toEqual({ message: 'Import successful' });
    expect((await EnvironmentRepository.findByWorkspace(target))[0]).toMatchObject({ color: 'red', askBeforeSend: 'changes' });

    const parsed = JSON.parse(dump);
    Object.assign(parsed.environments[0], { color: 'url(evil)', askBeforeSend: 'sometimes' });
    const other = await newWorkspace();
    expect((await send(other, JSON.stringify(parsed))).body).toEqual({ message: 'Import successful' });
    expect((await EnvironmentRepository.findByWorkspace(other))[0]).toMatchObject({ color: null, askBeforeSend: null });
  });

  it('[FILE-VARS] the size limit of an imported file is by its use: 3 MB in a file variable is stored, 3 MB on a request is not', async () => {
    const ofVariable = Buffer.alloc(3 * 1024 * 1024, 7), ofRequest = Buffer.alloc(3 * 1024 * 1024, 8);
    const col = uuidv4(), lost = 'c'.repeat(64);
    const file = (sha256: string) => ({ sha256, name: 'big.bin', contentType: 'application/octet-stream', mode: 'base64', size: 1 });
    const dump = {
      workspace: { id: 'w', name: 'W' },
      collections: [{ id: col, name: 'Imported', createdBy: ids.admin }],
      requests: [{ id: uuidv4(), collectionId: col, name: 'r', method: 'POST', url: 'http://a', createdBy: ids.admin, body: JSON.stringify({ mode: 'binary', binary: { filename: 'b', sha256: sha256Of(ofRequest) } }) }],
      environments: [{ id: uuidv4(), name: 'Files', createdBy: ids.admin, variables: JSON.stringify([
        { key: 'TEXT', value: 'v', enabled: true },
        { key: 'doc', type: 'file', enabled: true, file: file(sha256Of(ofVariable)) },
        { key: 'gone', type: 'file', enabled: true, file: file(lost) },
      ]) }],
      files: Object.fromEntries([ofVariable, ofRequest].map((d) => [sha256Of(d), { contentType: 'application/octet-stream', data: d.toString('base64') }])),
    };
    const workspaceId = await newWorkspace();
    expect((await send(workspaceId, JSON.stringify(dump))).body).toEqual({ message: 'Import successful' });

    const [env] = await SqlEnvironment.findAll({ where: { workspaceId } });
    const [text, doc, gone] = JSON.parse(env.variables);
    expect(text).toEqual({ key: 'TEXT', value: 'v', enabled: true });
    expect(doc.file).toEqual({ ...file(sha256Of(ofVariable)), size: ofVariable.length });
    expect(gone.file).toEqual({ name: 'big.bin', contentType: 'application/octet-stream', mode: 'base64', size: 1 }); // not set
    expect([...await FileRepository.refHashes('environment', env.id)]).toEqual([sha256Of(ofVariable)]);
    await FileRepository.collectGarbage(0);
    expect((await FileRepository.get(workspaceId, sha256Of(ofVariable)))?.data.equals(ofVariable)).toBe(true);
    // The request keeps its row; the file is marked not saved.
    expect((await FileRepository.existing(workspaceId, [sha256Of(ofRequest)])).size).toBe(0);
    const [madeCol] = await SqlCollection.findAll({ where: { workspaceId } });
    const [madeReq] = await SqlRequest.findAll({ where: { collectionId: madeCol.id } });
    expect(JSON.parse(madeReq.body).binary).toEqual({ filename: 'b' });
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

const pwHeader = (pw: string) => Buffer.from(pw, 'utf8').toString('base64');
async function encryptedExport(workspaceId: string, password: string): Promise<Buffer> {
  const app = express().use(express.json()).use('/api/admin', adminRouter);
  const res = await request(app).post(`/api/admin/export/${workspaceId}`).send({ password })
    .buffer(true).parse((r: any, cb: any) => { const parts: Buffer[] = []; r.on('data', (c: Buffer) => parts.push(c)); r.on('end', () => cb(null, Buffer.concat(parts))); });
  expect(res.status).toBe(200);
  return res.body;
}

describe('[WS-EXPORT-SECRETS] no credential leaves a workspace export in plaintext', () => {
  const app = express().use(express.json()).use('/api/admin', adminRouter);
  // The import route reads the raw body itself: no JSON parser in front of it.
  const importApp = express().use('/api/admin', adminRouter);
  const newWorkspace = async () => (await SqlWorkspace.create({ id: uuidv4(), name: 'W', description: '', ownerId: ids.admin, isPublic: false, isPersonal: false } as any)).id;
  const auth = (v: string) => JSON.stringify({ type: 'bearer', bearer: { token: v } });
  const send = (workspaceId: string, body: Buffer | string, password?: string) => {
    const r = request(importApp).post(`/api/admin/import/${workspaceId}`).set('Content-Type', 'application/octet-stream');
    if (password) r.set('x-transfer-password', pwHeader(password));
    return r.send(body);
  };

  async function seedSecrets() {
    const ws = await newWorkspace(), col = uuidv4(), folder = uuidv4();
    await SqlCollection.create({ id: col, workspaceId: ws, name: 'C', createdBy: ids.admin, auth: auth('LEAK-colauth'),
      variables: JSON.stringify([{ key: 'k', value: 'LEAK-colvar', initialValue: 'LEAK-colinit', currentValue: 'LEAK-colcur', isSecret: true }, { key: 'plain', value: 'visible' }]) } as any);
    await SqlFolder.create({ id: folder, collectionId: col, parentFolderId: null, name: 'F', auth: auth('LEAK-folderauth') } as any);
    await SqlRequest.create({ id: uuidv4(), collectionId: col, folderId: folder, name: 'R', method: 'POST', createdBy: ids.admin, auth: auth('LEAK-reqauth'),
      url: 'http://u:LEAK-userinfo@h.test/p?api_key=LEAK-urlkey&page=1',
      headers: JSON.stringify([{ key: 'Authorization', value: 'Bearer LEAK-header' }, { key: 'X-Auth-Token', value: '{{tok}}' }, { key: 'X-Trace', value: 't-1' }]),
      params: JSON.stringify([{ key: 'api_key', value: 'LEAK-param' }]),
      body: JSON.stringify({ mode: 'raw', raw: '{"password":"LEAK-body","n":1}' }),
      settings: JSON.stringify({ connection: { kafkaTopic: 't', sioAuth: '{"t":"LEAK-sio"}', secrets: { wsToken: 'LEAK-ws' } }, pathVariables: [{ key: 'token', value: 'LEAK-path' }] }) } as any);
    await ApiSchemaRepository.create({ collectionId: col, kind: 'wsdl', name: 'S', sourceUrl: 'http://h/x?wsdl&token=LEAK-srcurl', files: JSON.stringify([{ id: 'f', name: 'a.wsdl', content: '<soap:address location="http://u:LEAK-wsdl@h/s"/>' }]), validation: '{}', sha256: 'c'.repeat(64), sizeBytes: 2, createdBy: ids.admin });
    await SqlEnvironment.create({ id: uuidv4(), workspaceId: ws, name: 'E', variables: JSON.stringify([{ key: 'k', currentValue: 'LEAK-env', type: 'secret' }]), createdBy: ids.admin } as any);
    return ws;
  }

  it('without secrets every credential is blank, variables references stay, and an import stores no mask', async () => {
    const ws = await seedSecrets();
    const plain = await request(app).get(`/api/admin/export/${ws}`);
    expect(plain.text.match(/LEAK-\w+/g)).toBeNull();
    expect(plain.text).toContain('{{tok}}');
    expect(plain.text).toContain('visible');
    const target = await newWorkspace();
    expect((await send(target, plain.text)).body).toEqual({ message: 'Import successful' });
    const [made] = await SqlCollection.findAll({ where: { workspaceId: target } });
    const [madeReq] = await SqlRequest.findAll({ where: { collectionId: made.id } });
    const stored = [made.auth, made.variables, madeReq.auth, madeReq.headers, madeReq.params, madeReq.url, madeReq.body].join();
    expect(stored).not.toMatch(/••|STRIPPED/);
    expect(JSON.parse(madeReq.auth).bearer.token).toBe('');
  });

  it('with secrets needs a password, is encrypted, and imports only with the right password and an intact file', async () => {
    const ws = await seedSecrets();
    expect((await request(app).get(`/api/admin/export/${ws}?includeSecrets=true`)).status).toBe(400);
    expect((await request(app).post(`/api/admin/export/${ws}`).send({ password: 'short' })).status).toBe(400);
    const file = await encryptedExport(ws, 'pässword-1');
    expect(file.toString('latin1')).not.toContain('LEAK-');
    expect(JSON.parse(file.subarray(0, file.indexOf(10)).toString()).format).toBe('reqspace-workspace-export');

    const target = await newWorkspace();
    const none = await send(target, file);
    expect([none.status, none.body.code]).toEqual([400, 'PASSWORD_REQUIRED']);
    expect((await send(target, file, 'wrong-password')).status).toBe(422);
    const tampered = Buffer.from(file);
    tampered[tampered.length - 1] ^= 1;
    expect((await send(target, tampered, 'pässword-1')).status).toBe(422);
    expect(await SqlCollection.count({ where: { workspaceId: target } })).toBe(0);

    expect((await send(target, file, 'pässword-1')).body).toEqual({ message: 'Import successful' });
    const [made] = await SqlCollection.findAll({ where: { workspaceId: target } });
    const [madeReq] = await SqlRequest.findAll({ where: { collectionId: made.id } });
    expect(JSON.parse(made.auth!).bearer.token).toBe('LEAK-colauth');
    expect(JSON.parse(madeReq.auth).bearer.token).toBe('LEAK-reqauth');
    expect(madeReq.url).toContain('LEAK-userinfo');
  });
});

describe('[WS-EXPORT-WSDL] the workspace export carries WSDL schemas and saved responses', () => {
  const app = express().use('/api/admin', adminRouter);

  it('round trips them with new ids and file references; without includeSecrets no secret leaves', async () => {
    const source = uuidv4(), target = uuidv4(), col = uuidv4(), reqId = uuidv4();
    for (const id of [source, target]) await SqlWorkspace.create({ id, name: 'W', description: '', ownerId: ids.admin, isPublic: false, isPersonal: false } as any);
    await SqlCollection.create({ id: col, workspaceId: source, name: 'Soap', createdBy: ids.admin } as any);
    const schema = await ApiSchemaRepository.create({ collectionId: col, kind: 'wsdl', name: 'Svc', sourceUrl: 'http://u:URL-SECRET@h/x?wsdl', files: '[]', validation: '{}', sha256: 'b'.repeat(64), sizeBytes: 2, createdBy: ids.admin });
    await SqlRequest.create({ id: reqId, collectionId: col, name: 'Op', method: 'POST', url: 'http://a', createdBy: ids.admin, settings: JSON.stringify({ schema: { id: schema.id, operation: 'P#Op' } }) } as any);
    const data = Buffer.from('only the saved response uses me'), sha256 = sha256Of(data);
    await FileRepository.put(source, sha256, data, 'text/plain', ids.admin);
    await SnapshotRepository.create({ requestId: reqId, collectionId: col, workspaceId: source, createdBy: ids.admin }, {
      name: 'Saved', includeSecrets: true,
      request: { method: 'POST', url: 'http://a', auth: { type: 'bearer', bearer: { token: 'AUTH-SECRET' } }, headers: [{ key: 'X-Api-Key', value: 'HEADER-SECRET' }], body: { mode: 'binary', binary: { filename: 'f', sha256 } } },
      response: { status: 200, statusText: 'OK', headers: { 'set-cookie': 'COOKIE-SECRET' }, body: '{"access_token":"BODY-SECRET","n":1}', responseTime: 1, size: 1 },
    });

    const plain = await request(app).get(`/api/admin/export/${source}`);
    expect(plain.body.requestSnapshots).toHaveLength(1);
    expect(plain.body.apiSchemas).toHaveLength(1);
    expect(plain.text).not.toMatch(/-SECRET/);

    // With secrets the file is encrypted (see [WS-EXPORT-SECRETS]).
    const full = await encryptedExport(source, 'pw-12345');
    const res = await request(app).post(`/api/admin/import/${target}`).set('x-transfer-password', pwHeader('pw-12345')).set('Content-Type', 'application/octet-stream').send(full);
    expect(res.body).toEqual({ message: 'Import successful' });
    const [made] = await SqlCollection.findAll({ where: { workspaceId: target } });
    const [madeReq] = await SqlRequest.findAll({ where: { collectionId: made.id } });
    const [madeSchema] = await SqlApiSchema.findAll({ where: { collectionId: made.id } });
    expect(madeSchema.id).not.toBe(schema.id);
    expect(JSON.parse(madeReq.settings).schema).toEqual({ id: madeSchema.id, operation: 'P#Op' });
    const [snap] = await SqlRequestSnapshot.findAll({ where: { workspaceId: target } });
    expect([snap.requestId, snap.collectionId]).toEqual([madeReq.id, made.id]);
    expect(JSON.parse(snap.request).auth.bearer.token).toBe('AUTH-SECRET');
    expect([...await FileRepository.refHashes('snapshot', snap.id)]).toEqual([sha256]);
    expect((await FileRepository.get(target, sha256))?.data.equals(data)).toBe(true);
  });
});

describe('[UPLOAD-TIMEOUT] only the super admin import uploads outlast the request time limit', () => {
  it('a slow import finishes, a slow request anywhere else is cut', async () => {
    const app = express().use('/api/admin', adminRouter);
    app.post('/other', (req, res) => { req.resume(); req.on('end', () => res.json({})); });
    const server = http.createServer(app);
    guardRequestTime(server, 300);
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    const workspaceId = uuidv4();
    await SqlWorkspace.create({ id: workspaceId, name: 'Slow', description: '', ownerId: ids.admin, isPublic: false, isPersonal: false } as any);
    const slow = (url: string) => new Promise<number | 'cut'>((resolve) => {
      const body = '{"collections":[]}';
      const req = http.request({ port: (server.address() as any).port, host: '127.0.0.1', method: 'POST', path: url, headers: { 'Content-Type': 'application/json', 'Content-Length': body.length } },
        (res) => { res.resume(); resolve(res.statusCode!); });
      req.on('error', () => resolve('cut'));
      req.write(body.slice(0, 5));
      setTimeout(() => { if (!req.destroyed) req.end(body.slice(5)); }, 900);
    });
    const [upload, other] = await Promise.all([slow(`/api/admin/import/${workspaceId}`), slow('/other')]);
    server.closeAllConnections();
    server.close();
    expect(upload).toBe(200);
    expect([408, 'cut']).toContain(other);
    expect(server.requestTimeout).toBe(UPLOAD_TIMEOUT_MS); // generous, not unlimited
  });
});
