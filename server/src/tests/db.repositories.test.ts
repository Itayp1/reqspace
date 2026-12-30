/**
 * Repository Layer Tests — SQLite in-memory
 *
 * Tests that the UserRepository, WorkspaceRepository, CollectionRepository,
 * RequestRepository, EnvironmentRepository, HistoryRepository, AuditLogRepository,
 * and SystemConfigRepository all work correctly in SQL mode.
 *
 * No external DB required.
 */

import { Sequelize } from 'sequelize';
import { v4 as uuidv4 } from 'uuid';

let sq: Sequelize;

// Mock sequelize singleton so repositories get our test instance
jest.mock('../db/sequelize', () => {
  const actual = jest.requireActual('../db/sequelize');
  return {
    ...actual,
    getSequelize: () => sq,
    initSequelize: () => sq,
  };
});

// Force SQL mode in all repositories
jest.mock('../db/connect', () => ({
  connectDb: jest.fn(),
}));

import { initSqlModels } from '../db/sql-models';
import { UserRepository } from '../repositories/UserRepository';
import { WorkspaceRepository } from '../repositories/WorkspaceRepository';
import { CollectionRepository } from '../repositories/CollectionRepository';
import { FolderRepository } from '../repositories/FolderRepository';
import { RequestRepository, StaleVersionError } from '../repositories/RequestRepository';
import { EnvironmentRepository, EnvStaleVersionError } from '../repositories/EnvironmentRepository';
import { HistoryRepository } from '../repositories/HistoryRepository';
import { AuditLogRepository } from '../repositories/AuditLogRepository';
import { SystemConfigRepository } from '../repositories/SystemConfigRepository';
import { AccessTokenRepository } from '../repositories/AccessTokenRepository';
import { ApiSchemaRepository } from '../repositories/ApiSchemaRepository';
import { CascadeRepository } from '../repositories/CascadeRepository';
import { FileRepository, FileQuotaError, sha256Of, fileLimit, workspaceFileQuota, OWNERS, ownerHashes, type Owner } from '../repositories/FileRepository';
import { TrashRepository } from '../repositories/TrashRepository';
import { SqlEnvironment, SqlFileRef } from '../db/sql-models';
import { SnapshotRepository, SNAPSHOT_MASK, MAX_SNAPSHOT_BODY_BYTES, type SnapshotInput } from '../repositories/SnapshotRepository';
import { buildWsdlImport, VALIDATION_FORMAT } from '../utils/wsdlImport';
import { generatedHash, keepValues, keepValuesDetail, keepHeaders, diffSchemas, reviewRequests, linkedAdded, plannedByKey, generatedMark, plannedAsRequest } from '../utils/wsdlRefresh';

beforeAll(async () => {
  sq = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false });
  initSqlModels();
  await sq.sync({ force: true });
});

afterAll(async () => {
  await sq.close();
});

// ─────────────────────────────────────────────────────────────────────────────
// UserRepository
// ─────────────────────────────────────────────────────────────────────────────
describe('UserRepository (SQL)', () => {
  let userId: string;

  it('creates a user', async () => {
    const u = await UserRepository.create({
      name: 'Bob',
      email: 'bob@example.com',
      passwordHash: '$2b$10$hash',
      authType: 'password',
      isSuperAdmin: false,
      status: 'active',
    });
    userId = u.id;
    expect(u.name).toBe('Bob');
    expect(u.email).toBe('bob@example.com');
    expect(u.id).toBeTruthy();
  });

  it('finds user by id', async () => {
    const u = await UserRepository.findById(userId);
    expect(u).not.toBeNull();
    expect(u!.name).toBe('Bob');
  });

  it('finds user by email', async () => {
    const u = await UserRepository.findByEmail('bob@example.com');
    expect(u).not.toBeNull();
    expect(u!.id).toBe(userId);
  });

  it('email lookup is case-insensitive', async () => {
    const u = await UserRepository.findByEmail('BOB@EXAMPLE.COM');
    expect(u).not.toBeNull();
  });

  it('returns null for unknown id', async () => {
    const u = await UserRepository.findById(uuidv4());
    expect(u).toBeNull();
  });

  it('updates user', async () => {
    const u = await UserRepository.update(userId, { name: 'Robert' });
    expect(u!.name).toBe('Robert');
  });

  it('lists all users', async () => {
    const result = await UserRepository.list();
    expect(result.items.length).toBeGreaterThanOrEqual(1);
  });

  it('counts users', async () => {
    const count = await UserRepository.count();
    expect(count).toBeGreaterThanOrEqual(1);
  });

  it('existsByEmail returns true for existing', async () => {
    expect(await UserRepository.existsByEmail('bob@example.com')).toBe(true);
  });

  it('existsByEmail returns false for non-existing', async () => {
    expect(await UserRepository.existsByEmail('nobody@example.com')).toBe(false);
  });

  it('deletes user', async () => {
    const tmp = await UserRepository.create({ name: 'Temp', email: 'temp@x.com' });
    await UserRepository.delete(tmp.id);
    const u = await UserRepository.findById(tmp.id);
    expect(u).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// WorkspaceRepository
// ─────────────────────────────────────────────────────────────────────────────
describe('WorkspaceRepository (SQL)', () => {
  let wsId: string;
  const ownerId = uuidv4();

  it('creates a workspace', async () => {
    const w = await WorkspaceRepository.create({ name: 'My Project', ownerId });
    wsId = w.id;
    expect(w.name).toBe('My Project');
    expect(w.ownerId).toBe(ownerId);
  });

  it('adds owner as member automatically', async () => {
    const w = await WorkspaceRepository.findById(wsId);
    expect(w!.members.some(m => m.userId === ownerId && m.role === 'owner')).toBe(true);
  });

  it('finds workspace by id', async () => {
    const w = await WorkspaceRepository.findById(wsId);
    expect(w).not.toBeNull();
    expect(w!.id).toBe(wsId);
  });

  it('finds workspaces for user', async () => {
    const ws = await WorkspaceRepository.findForUser(ownerId);
    expect(ws.some(w => w.id === wsId)).toBe(true);
  });

  it('findForUser filters in SQL and returns the same set as the JS check', async () => {
    const { SqlWorkspace } = await import('../db/sql-models');
    const owner = uuidv4(), member = uuidv4(), stranger = uuidv4(), admin = uuidv4();
    const own = await WorkspaceRepository.create({ name: 'F-own', ownerId: owner });
    const pub = await WorkspaceRepository.create({ name: 'F-pub', ownerId: stranger, isPublic: true });
    const shared = await WorkspaceRepository.create({ name: 'F-shared', ownerId: stranger });
    await WorkspaceRepository.update(shared.id, { members: [...shared.members, { userId: member, role: 'viewer', joinedAt: new Date() }] });
    const hidden = await WorkspaceRepository.create({ name: 'F-hidden', ownerId: stranger });
    const ids = async (u: string) => (await WorkspaceRepository.findForUser(u)).map(w => w.id);

    const spy = jest.spyOn(SqlWorkspace, 'findAll');
    const ownerIds = await ids(owner);
    expect((spy.mock.calls[0]?.[0] as any)?.where).toBeDefined();
    spy.mockRestore();

    expect(ownerIds).toEqual(expect.arrayContaining([own.id, pub.id]));
    expect(ownerIds).not.toContain(shared.id);
    expect(ownerIds).not.toContain(hidden.id);
    const memberIds = await ids(member);
    expect(memberIds).toEqual(expect.arrayContaining([shared.id, pub.id]));
    expect(memberIds).not.toContain(own.id);
    expect(memberIds).not.toContain(hidden.id);
    const strangerIds = await ids(uuidv4());
    expect(strangerIds).toContain(pub.id);
    expect(strangerIds).not.toContain(shared.id);
    expect(strangerIds).not.toContain(hidden.id);
    const adminIds = await ids(admin); // QP-3: a super admin's list is theirs too; every workspace is in Admin > Workspaces
    expect(adminIds).toContain(pub.id);
    expect(adminIds).not.toEqual(expect.arrayContaining([shared.id, hidden.id]));
  });

  it('findForUser filters in SQL and returns the same set as the JS check', async () => {
    const { SqlWorkspace } = await import('../db/sql-models');
    const owner = uuidv4(), member = uuidv4(), stranger = uuidv4(), admin = uuidv4();
    const own = await WorkspaceRepository.create({ name: 'F-own', ownerId: owner });
    const pub = await WorkspaceRepository.create({ name: 'F-pub', ownerId: stranger, isPublic: true });
    const shared = await WorkspaceRepository.create({ name: 'F-shared', ownerId: stranger });
    await WorkspaceRepository.update(shared.id, { members: [...shared.members, { userId: member, role: 'viewer', joinedAt: new Date() }] });
    const hidden = await WorkspaceRepository.create({ name: 'F-hidden', ownerId: stranger });
    const ids = async (u: string) => (await WorkspaceRepository.findForUser(u)).map(w => w.id);

    const spy = jest.spyOn(SqlWorkspace, 'findAll');
    const ownerIds = await ids(owner);
    expect((spy.mock.calls[0]?.[0] as any)?.where).toBeDefined();
    spy.mockRestore();

    expect(ownerIds).toEqual(expect.arrayContaining([own.id, pub.id]));
    expect(ownerIds).not.toContain(shared.id);
    expect(ownerIds).not.toContain(hidden.id);
    const memberIds = await ids(member);
    expect(memberIds).toEqual(expect.arrayContaining([shared.id, pub.id]));
    expect(memberIds).not.toContain(own.id);
    expect(memberIds).not.toContain(hidden.id);
    const strangerIds = await ids(uuidv4());
    expect(strangerIds).toContain(pub.id);
    expect(strangerIds).not.toContain(shared.id);
    expect(strangerIds).not.toContain(hidden.id);
    const adminIds = await ids(admin); // QP-3: a super admin's list is theirs too; every workspace is in Admin > Workspaces
    expect(adminIds).toContain(pub.id);
    expect(adminIds).not.toEqual(expect.arrayContaining([shared.id, hidden.id]));
  });

  it('updates workspace', async () => {
    const w = await WorkspaceRepository.update(wsId, { name: 'My Project (renamed)', description: 'Updated' });
    expect(w!.name).toBe('My Project (renamed)');
    expect(w!.description).toBe('Updated');
  });

  it('lists all workspaces', async () => {
    const result = await WorkspaceRepository.list();
    expect(result.items.length).toBeGreaterThanOrEqual(1);
  });

  it('deletes workspace', async () => {
    const tmp = await WorkspaceRepository.create({ name: 'Tmp', ownerId });
    await WorkspaceRepository.delete(tmp.id);
    expect(await WorkspaceRepository.findById(tmp.id)).toBeNull();
  });
});

describe('WorkspaceRepository writes workspace_members (SCALE-3b, 3d)', () => {
  const { SqlWorkspace, SqlWorkspaceMember } = require('../db/sql-models');
  const owner = uuidv4(), u2 = uuidv4(), u3 = uuidv4();
  // The table is the only store: the repository record must say exactly what the table says, and no JSON column exists.
  const expectInSync = async (id: string) => {
    const rec = (await WorkspaceRepository.findById(id))!.members;
    const rows = await SqlWorkspaceMember.findAll({ where: { workspaceId: id }, raw: true }) as Array<{ userId: string; role: string }>;
    const norm = (l: Array<{ userId: string; role: string }>) => l.map(m => `${m.userId}:${m.role}`).sort();
    expect(norm(rows)).toEqual(norm(rec));
    expect('members' in (await sq.getQueryInterface().describeTable('workspaces'))).toBe(false);
    return rows.length;
  };

  it('keeps the table right after create, add, role change, remove and delete', async () => {
    const w = await WorkspaceRepository.create({ name: 'Dual', ownerId: owner });
    expect(await expectInSync(w.id)).toBe(1);

    await WorkspaceRepository.addMember(w.id, u2, 'viewer', owner);
    await WorkspaceRepository.addMember(w.id, u2, 'owner', owner); // already a member: no change
    expect(await expectInSync(w.id)).toBe(2);

    const cur = await WorkspaceRepository.findById(w.id);
    await WorkspaceRepository.update(w.id, { members: cur!.members.map(m => (m.userId === u2 ? { ...m, role: 'editor' } : m)) });
    await expectInSync(w.id);
    expect((await SqlWorkspaceMember.findOne({ where: { workspaceId: w.id, userId: u2 } })).role).toBe('editor');

    await WorkspaceRepository.upsertInvite(w.id, 'x@example.com', 'viewer', owner);
    await WorkspaceRepository.update(w.id, { name: 'Renamed' }); // no members key: rows untouched
    expect(await expectInSync(w.id)).toBe(2);

    const after = await WorkspaceRepository.findById(w.id);
    await WorkspaceRepository.update(w.id, { members: after!.members.filter(m => m.userId !== u2) });
    expect(await expectInSync(w.id)).toBe(1);

    await WorkspaceRepository.delete(w.id);
    expect(await SqlWorkspaceMember.count({ where: { workspaceId: w.id } })).toBe(0);
  });

  it('changes membership one row at a time (QP-1)', async () => {
    const w = await WorkspaceRepository.create({ name: 'Rows', ownerId: owner });
    await WorkspaceRepository.addMember(w.id, u2, 'viewer', owner);
    const cur = await WorkspaceRepository.findById(w.id);
    const destroy = jest.spyOn(SqlWorkspaceMember, 'destroy');
    const bulk = jest.spyOn(SqlWorkspaceMember, 'bulkCreate');
    try {
      await WorkspaceRepository.update(w.id, { members: cur!.members.map(m => (m.userId === u2 ? { ...m, role: 'editor' } : m)) });
      expect(bulk).not.toHaveBeenCalled();
      for (const call of destroy.mock.calls) expect((call[0] as any).where.userId).toBeDefined(); // never delete the whole workspace
    } finally { destroy.mockRestore(); bulk.mockRestore(); }
    expect(await expectInSync(w.id)).toBe(2);
  });

  it('keeps both members when two people join at once (QP-1)', async () => {
    const w = await WorkspaceRepository.create({ name: 'Race', ownerId: owner });
    const [a, b] = [uuidv4(), uuidv4()];
    await Promise.all([WorkspaceRepository.addMember(w.id, a, 'viewer', owner), WorkspaceRepository.addMember(w.id, b, 'viewer', owner)]);
    expect(await expectInSync(w.id)).toBe(3);
  });

  it('rolls the table back when the workspace write fails', async () => {
    const w = await WorkspaceRepository.create({ name: 'Atomic', ownerId: owner });
    await expect(WorkspaceRepository.update(w.id, { members: [{ userId: owner, role: 'owner', joinedAt: new Date() }, { userId: u3, role: 'editor', joinedAt: new Date() }], name: null as any }))
      .rejects.toBeTruthy(); // name is NOT NULL: the workspace update fails, so the new row must not appear
    expect(await expectInSync(w.id)).toBe(1);
  });
});

describe('workspace reads from workspace_members (SCALE-3c)', () => {
  const { SqlWorkspace, SqlWorkspaceMember } = require('../db/sql-models');
  const { getUserWorkspaceRole } = require('../middleware/rbac');
  const { workspaceRoleCache } = require('../utils/cache');
  const [owner, editor, viewer, stranger, leftOwner] = [uuidv4(), uuidv4(), uuidv4(), uuidv4(), uuidv4()];
  let priv: string, pub: string, orphan: string, gone: string;

  beforeAll(async () => {
    priv = (await WorkspaceRepository.create({ name: 'Private', ownerId: owner })).id;
    await WorkspaceRepository.addMember(priv, editor, 'editor', owner);
    await WorkspaceRepository.addMember(priv, viewer, 'viewer', owner);
    pub = (await WorkspaceRepository.create({ name: 'Public', ownerId: owner, isPublic: true })).id;
    await WorkspaceRepository.addMember(pub, editor, 'owner', owner);
    // Creator who left: still ownerId, not a member (listed, but no role).
    orphan = (await WorkspaceRepository.create({ name: 'Orphan', ownerId: leftOwner })).id;
    await WorkspaceRepository.addMember(orphan, owner, 'owner', leftOwner);
    await WorkspaceRepository.update(orphan, { members: (await WorkspaceRepository.findById(orphan))!.members.filter(m => m.userId !== leftOwner) });
    gone = uuidv4();
  });

  // The expected role, from the table rows directly.
  const tableRole = async (wsId: string, userId: string) => {
    const w = await SqlWorkspace.findByPk(wsId);
    if (!w) return null;
    const m = await SqlWorkspaceMember.findOne({ where: { workspaceId: wsId, userId }, raw: true });
    return m ? m.role : w.isPublic ? 'viewer' : null;
  };

  it('gives the table role for members, public viewers, strangers and unknown workspaces', async () => {
    for (const wsId of [priv, pub, orphan, gone]) {
      for (const u of [owner, editor, viewer, stranger, leftOwner]) {
        workspaceRoleCache.clear();
        expect(await getUserWorkspaceRole(u, wsId)).toBe(await tableRole(wsId, u));
      }
    }
    workspaceRoleCache.clear();
    expect(await getUserWorkspaceRole(stranger, pub)).toBe('viewer');
    expect(await getUserWorkspaceRole(stranger, priv)).toBeNull();
    expect(await getUserWorkspaceRole(editor, pub)).toBe('owner');
  });

  it('lists member, public and owned workspaces for a user', async () => {
    const ids = async (u: string) => (await WorkspaceRepository.findForUser(u)).map(w => w.id);
    expect(await ids(viewer)).toEqual(expect.arrayContaining([priv, pub]));
    expect(await ids(viewer)).not.toContain(orphan);
    expect(await ids(stranger)).toEqual(expect.arrayContaining([pub]));
    expect(await ids(stranger)).not.toContain(priv);
    expect(await ids(leftOwner)).toContain(orphan); // ownerId arm, as before
    const w = (await WorkspaceRepository.findForUser(editor)).find(x => x.id === priv)!;
    expect(w.members.map(m => `${m.userId}:${m.role}`).sort()).toEqual([`${owner}:owner`, `${editor}:editor`, `${viewer}:viewer`].sort());
  });

  it('finds co-members through the table', async () => {
    expect((await UserRepository.coMemberIds(viewer)).sort()).toEqual([viewer, owner, editor].sort());
    expect(await UserRepository.coMemberIds(stranger)).toEqual([stranger]);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// CollectionRepository
// ─────────────────────────────────────────────────────────────────────────────
describe('CollectionRepository (SQL)', () => {
  let colId: string;
  const wsId = uuidv4();
  const userId = uuidv4();

  it('creates a collection', async () => {
    const c = await CollectionRepository.create({ workspaceId: wsId, name: 'Payments API', createdBy: userId });
    colId = c.id;
    expect(c.name).toBe('Payments API');
  });

  it('finds collection by id', async () => {
    const c = await CollectionRepository.findById(colId);
    expect(c).not.toBeNull();
  });

  it('finds collections by workspace', async () => {
    await CollectionRepository.create({ workspaceId: wsId, name: 'Auth API', createdBy: userId });
    const cols = await CollectionRepository.findByWorkspace(wsId);
    expect(cols.length).toBe(2);
  });

  it('updates collection with variables', async () => {
    const vars = [{ key: 'baseUrl', value: 'https://pay.api.com', enabled: true }];
    const c = await CollectionRepository.update(colId, { name: 'Payments v2', variables: vars });
    expect(c!.name).toBe('Payments v2');
    expect(c!.variables[0].key).toBe('baseUrl');
  });

  it('deletes collection', async () => {
    await CollectionRepository.delete(colId);
    expect(await CollectionRepository.findById(colId)).toBeNull();
  });
});

describe('ApiSchemaRepository (SQL)', () => {
  const wsId = uuidv4();
  const userId = uuidv4();
  const mk = (collectionId: string) => ApiSchemaRepository.create({
    collectionId, kind: 'wsdl', name: 'Quote', sourceUrl: 'https://x.test/q.wsdl?wsdl', files: '[]', validation: '{"root":"root.xsd"}', sha256: 'a'.repeat(64), sizeBytes: 2, createdBy: userId,
  });

  it('creates, reads and lists schemas without their documents', async () => {
    const col = await CollectionRepository.create({ workspaceId: wsId, name: 'WSDL col', createdBy: userId });
    const s = await mk(col.id);
    expect((await ApiSchemaRepository.findById(s.id))!.validation).toBe('{"root":"root.xsd"}');
    const list = await ApiSchemaRepository.findByCollection(col.id);
    expect(list).toHaveLength(1);
    expect((list[0] as any).files).toBeUndefined();
    await ApiSchemaRepository.delete(s.id);
    expect(await ApiSchemaRepository.findById(s.id)).toBeNull();
  });

  it('WSDL-REFRESH: lists sourceKind / refreshedAt / refreshedBy and a refresh replaces the documents', async () => {
    const col = await CollectionRepository.create({ workspaceId: wsId, name: 'WSDL refresh col', createdBy: userId });
    const s = await ApiSchemaRepository.create({ collectionId: col.id, kind: 'wsdl', name: 'Quote', sourceUrl: null, sourceKind: 'file', files: '[]', validation: '{"root":"root.xsd"}', sha256: 'a'.repeat(64), sizeBytes: 2, createdBy: userId } as any);
    expect((await ApiSchemaRepository.findByCollection(col.id))[0]).toMatchObject({ sourceKind: 'file', refreshedAt: null, refreshedBy: null });
    const at = new Date();
    await (ApiSchemaRepository as any).update(s.id, { files: '[{"id":"f0"}]', validation: '{"root":"r2.xsd"}', sha256: 'b'.repeat(64), sizeBytes: 9, refreshedAt: at, refreshedBy: userId, sourceUrl: 'https://x.test/q?wsdl', sourceKind: 'url' });
    const row = (await ApiSchemaRepository.findById(s.id))!;
    expect(row).toMatchObject({ validation: '{"root":"r2.xsd"}', sha256: 'b'.repeat(64), sizeBytes: 9, refreshedBy: userId, sourceUrl: 'https://x.test/q?wsdl', sourceKind: 'url' });
    expect(new Date((row as any).refreshedAt).getTime()).toBe(at.getTime());
  });

  it('is removed with its collection and with its workspace', async () => {
    const c1 = await CollectionRepository.create({ workspaceId: wsId, name: 'c1', createdBy: userId });
    const c2 = await CollectionRepository.create({ workspaceId: wsId, name: 'c2', createdBy: userId });
    const s1 = await mk(c1.id);
    const s2 = await mk(c2.id);
    await CascadeRepository.deleteCollectionTree(c1.id);
    expect(await ApiSchemaRepository.findById(s1.id)).toBeNull();
    expect(await ApiSchemaRepository.findById(s2.id)).not.toBeNull();
    await CascadeRepository.deleteWorkspaceTree(wsId);
    expect(await ApiSchemaRepository.findById(s2.id)).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// SnapshotRepository (SNAPSHOTS: a saved request + response under a request)
// ─────────────────────────────────────────────────────────────────────────────
describe('SnapshotRepository (SQL)', () => {
  const wsId = uuidv4();
  const input = (over: Partial<SnapshotInput> = {}): SnapshotInput => ({
    name: '200 OK · 12:04',
    request: {
      method: 'POST', url: 'https://x.test/q?api_key=k1&page=2', resolvedUrl: 'https://x.test/q?api_key=k1&page=2',
      headers: [{ key: 'Authorization', value: 'Bearer s3cret', enabled: true }, { key: 'X-Trace', value: 't-1', enabled: true }],
      params: [{ key: 'token', value: '{{tok}}', enabled: true }, { key: 'password', value: 'p@ss', enabled: true }],
      auth: { type: 'basic', basic: { username: 'u', password: 'pw' } },
    },
    response: { status: 200, statusText: 'OK', headers: { 'set-cookie': ['a=1', 'b=2'], 'content-type': 'text/xml' }, body: '<ok/>', responseTime: 12, size: 5 },
    ...over,
  });
  let user: any;
  beforeAll(async () => { user = await UserRepository.create({ name: '', email: `snap_${Date.now()}@x.test`, password: 'x' } as any); });

  it('masks credentials unless asked to keep them; a kept value is sealed at rest', async () => {
    const col = await CollectionRepository.create({ workspaceId: wsId, name: 'snaps', createdBy: user._id });
    const req = await RequestRepository.create({ collectionId: col.id, name: 'Op', method: 'POST', url: 'https://x.test/q', createdBy: user._id } as any);
    const where = { requestId: req._id, collectionId: col.id, workspaceId: wsId, createdBy: String(user._id) };
    const masked = await SnapshotRepository.create(where, input());
    expect(masked.request.headers!.find((h) => h.key === 'Authorization')!.value).toBe(SNAPSHOT_MASK);
    expect(masked.request.headers!.find((h) => h.key === 'X-Trace')!.value).toBe('t-1');
    expect(masked.request.params!.find((p) => p.key === 'token')!.value).toBe('{{tok}}'); // a variable stays as written
    expect(masked.request.params!.find((p) => p.key === 'password')!.value).toBe(SNAPSHOT_MASK);
    expect(masked.request.auth.basic.password).toBe(SNAPSHOT_MASK);
    expect(masked.request.url).toBe(`https://x.test/q?api_key=${SNAPSHOT_MASK}&page=2`);
    expect(masked.response.headers['set-cookie']).toEqual([SNAPSHOT_MASK, SNAPSHOT_MASK]);
    expect(masked.secretsIncluded).toBe(false);
    expect(masked.createdByName).toBe(user.email); // no name: the email

    const prevKey = process.env.CERT_ENCRYPTION_KEY;
    process.env.CERT_ENCRYPTION_KEY = '0123456789abcdef'.repeat(4);
    const kept = await SnapshotRepository.create(where, input({ includeSecrets: true }));
    expect(kept.request.auth.basic.password).toBe('pw');
    expect(kept.secretsIncluded).toBe(true);
    const [raw] = await sq.query('SELECT request FROM request_snapshots WHERE id = ?', { replacements: [kept.id], type: 'SELECT' as any }) as any[];
    expect(String(raw.request)).not.toContain('pw"');
    expect(String(raw.request)).not.toContain('s3cret');
    if (prevKey === undefined) delete process.env.CERT_ENCRYPTION_KEY; else process.env.CERT_ENCRYPTION_KEY = prevKey;
  });

  it('caps the body at 512 KB, drops a binary body, lists newest first and counts per request', async () => {
    const col = await CollectionRepository.create({ workspaceId: wsId, name: 'snaps2', createdBy: user._id });
    const req = await RequestRepository.create({ collectionId: col.id, name: 'Op', method: 'GET', url: 'https://x.test', createdBy: user._id } as any);
    const where = { requestId: req._id, collectionId: col.id, workspaceId: wsId, createdBy: String(user._id) };
    const big = await SnapshotRepository.create(where, input({ response: { status: 200, statusText: 'OK', headers: {}, body: 'é'.repeat(300 * 1024), responseTime: 1, size: 600 * 1024 } }), { createdAt: new Date(Date.now() - 60000) });
    expect(big.response.bodyTruncated).toBe(true);
    expect(Buffer.byteLength(big.response.body!)).toBeLessThanOrEqual(MAX_SNAPSHOT_BODY_BYTES);
    const bin = await SnapshotRepository.create(where, input({ response: { status: 200, statusText: 'OK', headers: {}, body: 'AAEC', isBase64: true, responseTime: 1, size: 3 } }));
    expect(bin.response.body).toBeNull();
    expect(bin.binary).toBe(true);
    expect(await SnapshotRepository.countByRequest(req._id)).toBe(2);
    const list = (await SnapshotRepository.listByWorkspace(wsId)).filter((s) => s.requestId === req._id);
    expect(list.map((s) => s.id)).toEqual([bin.id, big.id]);
    expect((list[0] as any).request).toBeUndefined(); // summaries carry no request/response
  });

  it('is removed with its request, folder, collection and workspace', async () => {
    const col = await CollectionRepository.create({ workspaceId: wsId, name: 'snaps3', createdBy: user._id });
    const folder = await FolderRepository.create({ collectionId: col.id, name: 'F' } as any);
    const mk = async (folderId: string | null) => {
      const r = await RequestRepository.create({ collectionId: col.id, folderId, name: 'R', method: 'GET', url: 'https://x.test', createdBy: user._id } as any);
      const s = await SnapshotRepository.create({ requestId: r._id, collectionId: col.id, workspaceId: wsId, createdBy: String(user._id) }, input());
      return { r, s };
    };
    const a = await mk(null);
    await RequestRepository.delete(a.r._id);
    expect(await SnapshotRepository.findById(a.s.id)).toBeNull();
    const b = await mk(folder._id);
    await CascadeRepository.deleteFolderTree(folder._id);
    expect(await SnapshotRepository.findById(b.s.id)).toBeNull();
    const c = await mk(null);
    await CascadeRepository.deleteCollectionTree(col.id);
    expect(await SnapshotRepository.findById(c.s.id)).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// WSDL sample responses (SOAP-SAMPLE) and the output/fault metadata (RESP-VALIDATE)
// ─────────────────────────────────────────────────────────────────────────────
describe('WSDL output, faults and sample responses', () => {
  const wsdl = (soap12 = false) => `<?xml version="1.0"?>
<wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" xmlns:soap="http://schemas.xmlsoap.org/wsdl/${soap12 ? 'soap12/' : 'soap/'}"
  xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:q="urn:q" targetNamespace="urn:q" name="QuoteSvc">
  <wsdl:types><xs:schema targetNamespace="urn:q" elementFormDefault="qualified">
    <xs:element name="GetQuote"><xs:complexType><xs:sequence><xs:element name="symbol" type="xs:string"/></xs:sequence></xs:complexType></xs:element>
    <xs:element name="GetQuoteResponse"><xs:complexType><xs:sequence>
      <xs:element name="price" type="xs:decimal"/><xs:element name="when" type="xs:dateTime"/><xs:element name="n" type="xs:int"/>
      <xs:element name="currency"><xs:simpleType><xs:restriction base="xs:string"><xs:enumeration value="USD"/><xs:enumeration value="EUR"/></xs:restriction></xs:simpleType></xs:element>
    </xs:sequence></xs:complexType></xs:element>
    <xs:element name="QuoteFault"><xs:complexType><xs:sequence><xs:element name="code" type="xs:int"/></xs:sequence></xs:complexType></xs:element>
    <xs:element name="Ping"><xs:complexType/></xs:element>
  </xs:schema></wsdl:types>
  <wsdl:message name="In"><wsdl:part name="parameters" element="q:GetQuote"/></wsdl:message>
  <wsdl:message name="Out"><wsdl:part name="parameters" element="q:GetQuoteResponse"/></wsdl:message>
  <wsdl:message name="F"><wsdl:part name="detail" element="q:QuoteFault"/></wsdl:message>
  <wsdl:message name="PingIn"><wsdl:part name="parameters" element="q:Ping"/></wsdl:message>
  <wsdl:portType name="PT">
    <wsdl:operation name="GetQuote"><wsdl:input message="q:In"/><wsdl:output message="q:Out"/><wsdl:fault name="QuoteFault" message="q:F"/></wsdl:operation>
    <wsdl:operation name="Ping"><wsdl:input message="q:PingIn"/></wsdl:operation>
  </wsdl:portType>
  <wsdl:binding name="QuoteSoap" type="q:PT"><soap:binding style="document" transport="http://schemas.xmlsoap.org/soap/http"/>
    <wsdl:operation name="GetQuote"><soap:operation soapAction="urn:q#GetQuote"/><wsdl:input><soap:body use="literal"/></wsdl:input><wsdl:output><soap:body use="literal"/></wsdl:output><wsdl:fault name="QuoteFault"><soap:fault name="QuoteFault" use="literal"/></wsdl:fault></wsdl:operation>
    <wsdl:operation name="Ping"><soap:operation soapAction="urn:q#Ping"/><wsdl:input><soap:body use="literal"/></wsdl:input></wsdl:operation>
  </wsdl:binding>
  <wsdl:service name="QuoteService"><wsdl:port name="QuoteSoap" binding="q:QuoteSoap"><soap:address location="https://x.test/q"/></wsdl:port></wsdl:service>
</wsdl:definitions>`;

  it('records the output element, the declared faults and one-way operations', async () => {
    const plan = await buildWsdlImport([{ id: 'f0', name: 'q.wsdl', content: wsdl() }], 'f0');
    const set = plan.validation;
    expect(set.format).toBe(VALIDATION_FORMAT);
    const get = Object.entries(set.operations).find(([k]) => k.endsWith('#GetQuote'))![1];
    expect(get.outputElement).toEqual({ ns: 'urn:q', local: 'GetQuoteResponse' });
    expect(get.faults).toEqual([{ name: 'QuoteFault', element: { ns: 'urn:q', local: 'QuoteFault' } }]);
    expect(get.oneWay).toBe(false);
    expect(Object.entries(set.operations).find(([k]) => k.endsWith('#Ping'))![1].oneWay).toBe(true);
  });

  it('R5-WSDL-COLLECTION-NAME a service named with one or two letters takes the file name (or the URL end) as the collection name', async () => {
    const short = wsdl().replace('name="QuoteSvc"', 'name="S"').replace('<wsdl:service name="QuoteService">', '<wsdl:service name="S">');
    expect((await buildWsdlImport([{ id: 'f0', name: 'orders-v2.wsdl', content: short }], 'f0')).name).toBe('orders-v2');
    expect((await buildWsdlImport([{ id: 'f0', name: 'service.wsdl', content: short }], 'f0', { sourceUrl: 'https://h.test/svc/Orders.svc?wsdl' })).name).toBe('Orders.svc');
    expect((await buildWsdlImport([{ id: 'f0', name: 'q.wsdl', content: short }], 'f0', { name: 'Mine' })).name).toBe('Mine');
    expect((await buildWsdlImport([{ id: 'f0', name: 'orders-v2.wsdl', content: wsdl() }], 'f0')).name).toBe('QuoteSvc');
  });

  it('R5-SOAP-RECURSIVE-SAMPLE a required recursive element ref stops after one level and says so in a comment', async () => {
    const own = '<xs:element name="GetQuote"><xs:complexType><xs:sequence><xs:element name="symbol" type="xs:string"/></xs:sequence></xs:complexType></xs:element>';
    expect(wsdl()).toContain(own);
    const rec = wsdl().replace(own, '<xs:element name="GetQuote"><xs:complexType><xs:sequence><xs:element name="symbol" type="xs:string"/><xs:element ref="q:GetQuote"/></xs:sequence></xs:complexType></xs:element>');
    const plan = await buildWsdlImport([{ id: 'f0', name: 'q.wsdl', content: rec }], 'f0');
    const body = plan.services[0].ports[0].requests.find((r) => r.name === 'GetQuote')!.body as string;
    expect(body).toMatch(/<!--[^>]*recursive[^>]*-->/);
    expect(body.match(/<q:GetQuote\b|<ns1:GetQuote\b/g)!.length).toBeLessThanOrEqual(2);
  });

  it('SM-2 output soap:body parts="" is an empty Body, and an output SwA mime:content part is not in the Body', async () => {
    const at = (text: string) => buildWsdlImport([{ id: 'f0', name: 'q.wsdl', content: text }], 'f0').then((p) => Object.entries(p.validation.operations).find(([k]) => k.endsWith('#GetQuote'))![1]);
    const OUT = '<wsdl:output><soap:body use="literal"/></wsdl:output>';
    expect(wsdl()).toContain(OUT);
    expect((await at(wsdl().replace(OUT, '<wsdl:output><soap:body use="literal" parts=""/></wsdl:output>'))).outputBodyParts).toBe(0);
    const swa = wsdl().replace('<wsdl:part name="parameters" element="q:GetQuoteResponse"/>', '<wsdl:part name="parameters" element="q:GetQuoteResponse"/><wsdl:part name="file" type="xs:base64Binary"/>')
      .replace(OUT, '<wsdl:output><mime:multipartRelated xmlns:mime="http://schemas.xmlsoap.org/wsdl/mime/"><mime:part><soap:body use="literal"/></mime:part><mime:part><mime:content part="file" type="application/octet-stream"/></mime:part></mime:multipartRelated></wsdl:output>');
    const op = await at(swa);
    expect(op.outputBodyParts).toBe(1);
    expect(op.outputElement).toEqual({ ns: 'urn:q', local: 'GetQuoteResponse' });
  });

  it('SM-1 sample responses: typed required attributes (groups, base types, xml:lang), minOccurs 2, fixed, patterns, binary/list lengths, date facets, simpleContent chains, required lax xs:any', async () => {
    const types = `<xs:import namespace="http://www.w3.org/XML/1998/namespace"/>
      <xs:attributeGroup name="AG"><xs:attribute name="ver" type="xs:int" use="required"/></xs:attributeGroup>
      <xs:complexType name="Base"><xs:sequence><xs:element name="a" type="xs:string"/></xs:sequence><xs:attribute name="baseId" type="xs:boolean" use="required"/></xs:complexType>
      <xs:simpleType name="Zip"><xs:restriction base="xs:string"><xs:pattern value="[0-9]{5}"/></xs:restriction></xs:simpleType>
      <xs:simpleType name="Guid"><xs:restriction base="xs:string"><xs:pattern value="[\\da-fA-F]{8}-[\\da-fA-F]{4}-[\\da-fA-F]{4}-[\\da-fA-F]{4}-[\\da-fA-F]{12}"/></xs:restriction></xs:simpleType>
      <xs:simpleType name="H"><xs:restriction base="xs:hexBinary"><xs:length value="4"/></xs:restriction></xs:simpleType>
      <xs:simpleType name="L"><xs:restriction><xs:simpleType><xs:list itemType="xs:int"/></xs:simpleType><xs:minLength value="2"/></xs:restriction></xs:simpleType>
      <xs:simpleType name="D"><xs:restriction base="xs:date"><xs:minInclusive value="2030-01-01"/></xs:restriction></xs:simpleType>
      <xs:complexType name="Amount"><xs:simpleContent><xs:extension base="xs:decimal"/></xs:simpleContent></xs:complexType>
      <xs:complexType name="Money"><xs:simpleContent><xs:extension base="q:Amount"/></xs:simpleContent></xs:complexType>
      <xs:element name="GetQuoteResponse"><xs:complexType><xs:complexContent><xs:extension base="q:Base"><xs:sequence>
        <xs:element name="two" type="xs:int" minOccurs="2" maxOccurs="5"/><xs:element name="v" type="xs:string" fixed="1.0"/>
        <xs:element name="zip" type="q:Zip"/><xs:element name="id" type="q:Guid"/><xs:element name="h" type="q:H"/><xs:element name="l" type="q:L"/>
        <xs:element name="d" type="q:D"/><xs:element name="m" type="q:Money"/><xs:any namespace="##other" processContents="lax"/>
      </xs:sequence><xs:attributeGroup ref="q:AG"/><xs:attribute name="at" type="xs:date" use="required"/><xs:attribute ref="xml:lang" use="required"/></xs:extension></xs:complexContent></xs:complexType></xs:element>`;
    const text = wsdl().replace(/<xs:element name="GetQuoteResponse">[\s\S]*?<\/xs:complexType><\/xs:element>/, types);
    expect(text).toContain('name="AG"');
    const plan = await buildWsdlImport([{ id: 'f0', name: 'q.wsdl', content: text }], 'f0');
    const body = plan.sample(Object.keys(plan.validation.operations).find((k) => k.endsWith('#GetQuote'))!, 'output')!.body;
    expect(body).toMatch(/ ver="0"/);
    expect(body).toMatch(/ baseId="false"/);
    expect(body).toMatch(/ at="2026-01-01"/);
    expect(body).toMatch(/ xml:lang="en"/);
    expect(body.match(/:two>0</g)?.length).toBe(2);
    expect(body).toMatch(/:v>1\.0</);
    expect(body).toMatch(/:zip>00000</);
    expect(body).toMatch(/:id>00000000-0000-0000-0000-000000000000</);
    expect(body).toMatch(/:h>00000000</);
    expect(body).toMatch(/:l>0 0</);
    expect(body).toMatch(/:d>2030-01-01</);
    expect(body).toMatch(/:m>0\.00</);
    expect(body).toContain('anyElement');
  });

  it('builds an output sample with type-valid values, and SOAP 1.1 / 1.2 faults with status 500', async () => {
    const plan = await buildWsdlImport([{ id: 'f0', name: 'q.wsdl', content: wsdl() }], 'f0');
    const key = Object.keys(plan.validation.operations).find((k) => k.endsWith('#GetQuote'))!;
    const out = plan.sample(key, 'output')!;
    expect(out.status).toBe(200);
    expect(out.body).toContain('GetQuoteResponse');
    expect(out.body).not.toContain('?');
    expect(out.body).toMatch(/<(\w+):price>-?\d+(\.\d+)?<\/\1:price>/);
    expect(out.body).toMatch(/<\w+:when>\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/);
    expect(out.body).toMatch(/<(\w+):currency>USD<\/\1:currency>/);
    const fault = plan.sample(key, 'fault:QuoteFault')!;
    expect(fault.status).toBe(500);
    expect(fault.body).toContain('<faultcode>soapenv:Server</faultcode>');
    expect(fault.body).toMatch(/<detail>[\s\S]*QuoteFault[\s\S]*<\/detail>/);
    expect(plan.sample(Object.keys(plan.validation.operations).find((k) => k.endsWith('#Ping'))!, 'output')).toBeNull();
    const p12 = await buildWsdlImport([{ id: 'f0', name: 'q.wsdl', content: wsdl(true) }], 'f0');
    const f12 = p12.sample(Object.keys(p12.validation.operations).find((k) => k.endsWith('#GetQuote'))!, 'fault')!;
    expect(f12.body).toContain('http://www.w3.org/2003/05/soap-envelope');
    expect(f12.body).toMatch(/<soapenv:Code>\s*<soapenv:Value>soapenv:Receiver<\/soapenv:Value>/);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// FolderRepository
// ─────────────────────────────────────────────────────────────────────────────
describe('FolderRepository (SQL)', () => {
  const colId = uuidv4();
  let folderId: string;

  it('creates a folder', async () => {
    const f = await FolderRepository.create({ collectionId: colId, name: 'Users' });
    folderId = f.id;
    expect(f.name).toBe('Users');
    expect(f.parentFolderId).toBeNull();
  });

  it('creates a sub-folder', async () => {
    const sub = await FolderRepository.create({ collectionId: colId, name: 'Admin', parentFolderId: folderId });
    expect(sub.parentFolderId).toBe(folderId);
  });

  it('finds folders by collection', async () => {
    const folders = await FolderRepository.findByCollection(colId);
    expect(folders.length).toBe(2);
  });

  it('updates folder', async () => {
    const f = await FolderRepository.update(folderId, { name: 'User Endpoints' });
    expect(f!.name).toBe('User Endpoints');
  });

  it('deletes folder', async () => {
    await FolderRepository.delete(folderId);
    expect(await FolderRepository.findById(folderId)).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// RequestRepository
// ─────────────────────────────────────────────────────────────────────────────
describe('RequestRepository (SQL)', () => {
  const colId = uuidv4();
  const userId = uuidv4();
  let reqId: string;

  it('creates a request', async () => {
    const r = await RequestRepository.create({
      collectionId: colId, name: 'List Users', createdBy: userId,
      method: 'GET', url: 'https://api.example.com/users',
      auth: { type: 'bearer', bearer: { token: 'mytoken' } },
      headers: [{ key: 'Accept', value: 'application/json', enabled: true }],
    });
    reqId = r.id;
    expect(r.method).toBe('GET');
    expect(r.url).toBe('https://api.example.com/users');
  });

  it('auth field round-trips through repository', async () => {
    const r = await RequestRepository.findById(reqId);
    expect(r!.auth.type).toBe('bearer');
    expect(r!.auth.bearer.token).toBe('mytoken');
  });

  it('headers array round-trips through repository', async () => {
    const r = await RequestRepository.findById(reqId);
    expect(r!.headers[0].key).toBe('Accept');
  });

  it('updates request body', async () => {
    const body = { mode: 'raw', raw: '{"name":"Alice"}', rawLanguage: 'json' };
    const r = await RequestRepository.update(reqId, { body, method: 'POST' }, { origin: null });
    expect(r!.method).toBe('POST');
    expect(r!.body.mode).toBe('raw');
    expect(r!.body.rawLanguage).toBe('json');
  });

  // CONFLICT-SESSION: every content write stamps its origin (user + client session) and bumps `version`; a save that
  // names a base version is a compare-and-set that only an own-session newer version may skip.
  describe('origin stamp and version compare-and-set', () => {
    const me = { userId: uuidv4(), session: 'sess-mine-0123456789ab' };
    const mine2 = { userId: me.userId, session: 'sess-other-device-0123' };
    const mate = { userId: uuidv4(), session: 'sess-mate-0123456789ab' };
    const casCol = uuidv4();
    const fresh = async () => (await RequestRepository.create({ collectionId: casCol, name: 'CAS', createdBy: userId, url: 'u0' })).id;

    it('stamps updatedBy / updatedBySession and bumps version; origin null clears them; silent leaves all as they are', async () => {
      const id = await fresh();
      expect((await RequestRepository.findById(id))!.version).toBe(0);
      let r = await RequestRepository.update(id, { url: 'u1' }, { origin: me });
      expect(r).toMatchObject({ url: 'u1', version: 1, updatedBy: me.userId, updatedBySession: me.session });
      r = await RequestRepository.update(id, { order: 3 }, { silent: true });
      expect(r).toMatchObject({ order: 3, version: 1, updatedBy: me.userId, updatedBySession: me.session });
      r = await RequestRepository.update(id, { url: 'u2' }, { origin: null });
      expect(r).toMatchObject({ url: 'u2', version: 2, updatedBy: null, updatedBySession: null });
      // findJsonByCollections carries the same fields
      const listed = JSON.parse(await RequestRepository.findJsonByCollections([casCol])).find((x: any) => x._id === id);
      expect(listed).toMatchObject({ version: 2, updatedBy: null, updatedBySession: null });
    });

    it('a stale base version from another user or another session of mine is refused with the current row; nothing changes', async () => {
      const id = await fresh();
      await RequestRepository.update(id, { url: 'mate' }, { origin: mate, baseVersion: 0 });
      await expect(RequestRepository.update(id, { url: 'mine' }, { origin: me, baseVersion: 0 })).rejects.toMatchObject({ current: { url: 'mate', version: 1 } });
      await RequestRepository.update(id, { url: 'device2' }, { origin: mine2, baseVersion: 1 });
      await expect(RequestRepository.update(id, { url: 'mine' }, { origin: me, baseVersion: 1 })).rejects.toBeInstanceOf(StaleVersionError);
      expect((await RequestRepository.findById(id))!.url).toBe('device2');
    });

    it('a newer version saved by the same session passes; a row with no session (old client / system) is foreign', async () => {
      const id = await fresh();
      await RequestRepository.update(id, { url: 'a' }, { origin: me, baseVersion: 0 });
      await RequestRepository.update(id, { url: 'b' }, { origin: me, baseVersion: 0 }); // own session: last write wins
      expect((await RequestRepository.findById(id))).toMatchObject({ url: 'b', version: 2 });
      await RequestRepository.update(id, { url: 'old-client' }, { origin: { userId: me.userId, session: null }, baseVersion: 2 });
      await expect(RequestRepository.update(id, { url: 'c' }, { origin: me, baseVersion: 2 })).rejects.toBeInstanceOf(StaleVersionError);
    });

    it('two saves in the same second are still told apart by version', async () => {
      const id = await fresh();
      const at = new Date('2026-01-01T00:00:00Z');
      jest.useFakeTimers({ now: at, doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask'] });
      try {
        await RequestRepository.update(id, { url: 'mate' }, { origin: mate, baseVersion: 0 });
        await expect(RequestRepository.update(id, { url: 'mine' }, { origin: me, baseVersion: 0 })).rejects.toBeInstanceOf(StaleVersionError);
      } finally { jest.useRealTimers(); }
    });

    it('a missing row is null, not a conflict', async () => {
      expect(await RequestRepository.update(uuidv4(), { url: 'x' }, { origin: me, baseVersion: 0 })).toBeNull();
    });
  });

  it('finds requests by collection', async () => {
    const reqs = await RequestRepository.findByCollection(colId);
    expect(reqs.length).toBe(1);
  });

  it('searches within collection', async () => {
    const results = await RequestRepository.searchInWorkspace('Users', [colId]);
    expect(results.length).toBeGreaterThanOrEqual(1);
  });

  it('search returns empty for no match', async () => {
    const results = await RequestRepository.searchInWorkspace('zzz_no_match', [colId]);
    expect(results.length).toBe(0);
  });

  it('deletes request', async () => {
    await RequestRepository.delete(reqId);
    expect(await RequestRepository.findById(reqId)).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// EnvironmentRepository
// ─────────────────────────────────────────────────────────────────────────────
describe('EnvironmentRepository (SQL)', () => {
  const wsId = uuidv4();
  const userId = uuidv4();
  let envId: string;

  it('creates an environment', async () => {
    const e = await EnvironmentRepository.create({
      workspaceId: wsId, name: 'Staging', createdBy: userId,
      variables: [{ key: 'BASE_URL', value: 'https://staging.api.com', enabled: true }],
    });
    envId = e.id;
    expect(e.name).toBe('Staging');
  });

  it('variables round-trip through repository', async () => {
    const e = await EnvironmentRepository.findById(envId);
    expect(e!.variables[0].key).toBe('BASE_URL');
    expect(e!.variables[0].value).toBe('https://staging.api.com');
  });

  it('finds environments by workspace', async () => {
    const envs = await EnvironmentRepository.findByWorkspace(wsId);
    expect(envs.length).toBeGreaterThanOrEqual(1);
  });

  it('updates environment variables', async () => {
    const newVars = [
      { key: 'BASE_URL', value: 'https://staging-v2.api.com', enabled: true },
      { key: 'API_KEY', value: 'sk-test-123', enabled: true },
    ];
    const e = await EnvironmentRepository.update(envId, { variables: newVars }, { origin: null });
    expect(e!.variables.length).toBe(2);
    expect(e!.variables[1].key).toBe('API_KEY');
  });

  it('upserts global environment', async () => {
    const globalVars = [{ key: 'GLOBAL_TIMEOUT', value: '5000', enabled: true }];
    const g = await EnvironmentRepository.upsertGlobal(wsId, globalVars);
    expect(g.variables[0].key).toBe('GLOBAL_TIMEOUT');
  });

  it('global env upsert updates (no duplicates)', async () => {
    const updated = [{ key: 'GLOBAL_TIMEOUT', value: '10000', enabled: true }];
    await EnvironmentRepository.upsertGlobal(wsId, updated);
    const g = await EnvironmentRepository.findGlobal(wsId);
    expect(g!.variables[0].value).toBe('10000');
  });

  it('[ENV-COLOR] saving only the color keeps the version and its writer, so a stale save from another session is still refused', async () => {
    const me = { userId, session: 'env-color-mine-012345678' };
    const other = { userId: uuidv4(), session: 'env-color-other-01234567' };
    const env = await EnvironmentRepository.create({ workspaceId: wsId, name: 'Color', createdBy: userId, variables: [] });
    const theirs = await EnvironmentRepository.update(env.id, { variables: [{ key: 'a', value: 'theirs', enabled: true }] }, { origin: other, baseVersion: 0 });
    const colored = await EnvironmentRepository.update(env.id, { color: 'red', askBeforeSend: 'all' }, { origin: me });
    expect(colored).toMatchObject({ color: 'red', askBeforeSend: 'all', version: theirs!.version, updatedBy: other.userId });
    expect(colored!.variables).toEqual(theirs!.variables);
    await expect(EnvironmentRepository.update(env.id, { variables: [] }, { origin: me, baseVersion: 0 })).rejects.toThrow('STALE');
    // And the other person's save on their own version still passes.
    const again = await EnvironmentRepository.update(env.id, { variables: [] }, { origin: other, baseVersion: theirs!.version });
    expect(again).toMatchObject({ color: 'red', askBeforeSend: 'all' });
  });

  // CONFLICT-SESSION phase 3: environments and globals use the same origin stamp and version compare-and-set.
  it('environment and global saves stamp the origin, bump version and refuse a stale base from another session', async () => {
    const me = { userId, session: 'env-sess-mine-0123456789' };
    const other = { userId, session: 'env-sess-other-012345678' };
    const v = (x: string) => [{ key: 'K', value: x, enabled: true }];
    const e0 = await EnvironmentRepository.create({ workspaceId: wsId, name: 'CAS', createdBy: userId, variables: v('0') });
    expect(e0.version).toBe(0);
    const e1 = await EnvironmentRepository.update(e0.id, { variables: v('1') }, { origin: other, baseVersion: 0 });
    expect(e1).toMatchObject({ version: 1, updatedBy: userId, updatedBySession: other.session });
    await expect(EnvironmentRepository.update(e0.id, { variables: v('mine') }, { origin: me, baseVersion: 0 })).rejects.toMatchObject({ current: { version: 1 } });
    expect((await EnvironmentRepository.findById(e0.id))!.variables[0].value).toBe('1');
    await EnvironmentRepository.update(e0.id, { variables: v('2') }, { origin: me, baseVersion: 1 });
    expect((await EnvironmentRepository.update(e0.id, { variables: v('3') }, { origin: me, baseVersion: 1 }))!.version).toBe(3); // own newer: passes

    const gws = uuidv4();
    const g0 = await EnvironmentRepository.upsertGlobal(gws, []);
    const g1 = await EnvironmentRepository.upsertGlobal(gws, v('a'), { origin: other, baseVersion: g0.version });
    expect(g1).toMatchObject({ version: (g0.version ?? 0) + 1, updatedBySession: other.session });
    // CONFLICT-UX P2a: Globals carry a real save time (the conflict dialog shows it).
    expect(new Date(g1.updatedAt as any).getTime()).toBeGreaterThan(Date.now() - 60000);
    await expect(EnvironmentRepository.upsertGlobal(gws, v('b'), { origin: me, baseVersion: g0.version })).rejects.toBeInstanceOf(EnvStaleVersionError);
    await expect(EnvironmentRepository.upsertGlobal(gws, v('b'), { origin: me, baseVersion: g0.version })).rejects.toMatchObject({ current: { updatedAt: expect.any(Date) } });
    expect((await EnvironmentRepository.findGlobal(gws))!.variables[0].value).toBe('a');
  });

  // FILE-VARS phase 1: file variables.
  const fileWs = async () => (await WorkspaceRepository.create({ name: 'file vars', ownerId: userId, members: [{ userId, role: 'owner', joinedAt: new Date() }] } as any))._id;
  const stored = async (ws: string, text: string) => { const data = Buffer.from(text); await FileRepository.put(ws, sha256Of(data), data, 'text/plain', userId); return sha256Of(data); };
  const fileOf = (sha256: string, over: object = {}) => ({ sha256, name: 'a.txt', contentType: 'text/plain', mode: 'asis', ...over });

  it('[FILE-VARS] a full save checks its file rows on the server and keeps their references with the row', async () => {
    const ws = await fileWs();
    const a = await stored(ws, 'file a');
    const text = { key: 'TEXT', value: 'v', enabled: true };
    // The size comes from the stored file, never from the client; a file row carries no value.
    const env = await EnvironmentRepository.create({ workspaceId: ws, name: 'Files', createdBy: userId, variables: [text, { key: 'doc', type: 'file', enabled: true, value: 'x', file: fileOf(a, { size: 999999 }) }] as any });
    expect(env.variables).toEqual([text, { key: 'doc', type: 'file', enabled: true, file: fileOf(a, { size: 6 }) }]);
    expect([...await FileRepository.refHashes('environment', env.id)]).toEqual([a]);

    const save = (variables: any[], opts: any = { origin: null }) => EnvironmentRepository.update(env.id, { variables }, opts);
    await expect(save([{ key: 'doc', type: 'file', file: fileOf('c'.repeat(64)) }])).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/not stored in this workspace/) });
    await expect(save([{ key: 'temp.doc', type: 'file', file: fileOf(a) }])).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/temp\./) });
    await expect(save([{ key: 'doc', type: 'file', file: fileOf(a, { mode: 'zip' }) }])).rejects.toMatchObject({ status: 400 });
    await expect(save([{ key: 'doc', type: 'file', file: fileOf(a, { name: 'a\u0000b' }) }])).rejects.toMatchObject({ status: 400 });
    // A stale save changes neither the row nor its references.
    await expect(save([text], { origin: { userId, session: 's' }, baseVersion: 7 })).rejects.toBeInstanceOf(EnvStaleVersionError);
    expect([...await FileRepository.refHashes('environment', env.id)]).toEqual([a]);
    // "Not set" (no sha256) is a valid file row; an old text variable named temp.* is left alone.
    const saved = await save([{ key: 'later', type: 'file', file: { name: 'b.txt', contentType: 'text/plain', mode: 'base64' } }, { key: 'temp.old', value: '1' }]);
    expect(saved!.variables).toHaveLength(2);
    expect((await FileRepository.refHashes('environment', env.id)).size).toBe(0);

    const g = await EnvironmentRepository.upsertGlobal(ws, [{ key: 'g', type: 'file', file: fileOf(a) }] as any, { origin: null });
    expect([...await FileRepository.refHashes('global', g.id)]).toEqual([a]);
    await save([{ key: 'doc', type: 'file', file: fileOf(a) }]);
    await EnvironmentRepository.delete(env.id);
    expect((await FileRepository.refHashes('environment', env.id)).size).toBe(0);
  });

  it('[FILE-VARS] one file variable is saved at once: add, replace, rename, enable, remove', async () => {
    const ws = await fileWs();
    const a = await stored(ws, 'first'), b = await stored(ws, 'second!');
    const text = { key: 'TEXT', value: 'saved', enabled: true };
    const env = await EnvironmentRepository.create({ workspaceId: ws, name: 'Patch', createdBy: userId, variables: [text] as any });
    const patch = (key: string, change: any) => EnvironmentRepository.patchVariable({ id: env.id }, key, change, userId);
    const refs = async () => [...await FileRepository.refHashes('environment', env.id)];

    const added = (await patch('doc', { set: { key: 'doc', enabled: true, file: fileOf(a, { size: 1 }) } }))!;
    expect(added.variable).toEqual({ key: 'doc', type: 'file', enabled: true, file: fileOf(a, { size: 5 }) });
    expect(added.record).toMatchObject({ version: 1, updatedBy: userId, updatedBySession: null, variables: [text, added.variable] });
    expect(await refs()).toEqual([a]);

    const replaced = (await patch('doc', { set: { key: 'doc', enabled: true, file: fileOf(b, { name: 'b.txt', mode: 'base64' }) } }))!;
    expect(replaced.variable.file).toEqual(fileOf(b, { name: 'b.txt', mode: 'base64', size: 7 }));
    expect(replaced.record.variables).toHaveLength(2);
    expect(await refs()).toEqual([b]);

    await expect(patch('doc', { set: { key: 'TEXT', file: fileOf(b) } })).rejects.toMatchObject({ status: 409 }); // the name is taken
    const renamed = (await patch('doc', { set: { key: 'contract', enabled: true, file: fileOf(b) } }))!;
    expect(renamed.record.variables.map((v: any) => v.key)).toEqual(['TEXT', 'contract']);

    const disabled = (await patch('contract', { set: { key: 'contract', enabled: false, file: fileOf(b) } }))!;
    expect(disabled.record.variables[1]).toMatchObject({ key: 'contract', enabled: false });
    expect(await refs()).toEqual([b]);

    await expect(patch('contract', { set: { key: 'contract', file: fileOf('d'.repeat(64)) } })).rejects.toMatchObject({ status: 400 });
    await expect(patch('x', { set: { key: 'temp.x', file: fileOf(a) } })).rejects.toMatchObject({ status: 400 });
    await expect(patch('TEXT', { remove: true })).rejects.toMatchObject({ status: 404 }); // only file rows
    const removed = (await patch('contract', { remove: true }))!;
    expect(removed).toMatchObject({ variable: null, record: { version: 5, variables: [text] } });
    expect(await refs()).toEqual([]);
    await expect(patch('contract', { remove: true })).rejects.toMatchObject({ status: 404 });
    expect(await EnvironmentRepository.patchVariable({ id: uuidv4() }, 'doc', { remove: true }, userId)).toBeNull();

    // Globals take the same save.
    await EnvironmentRepository.upsertGlobal(ws, [text] as any);
    const g = (await EnvironmentRepository.patchVariable({ workspaceId: ws }, 'doc', { set: { key: 'doc', file: fileOf(a) } }, userId))!;
    expect(g.record).toMatchObject({ updatedBySession: null, variables: [text, { key: 'doc', type: 'file' }] });
    expect([...await FileRepository.refHashes('global', g.record.id)]).toEqual([a]);
  });

  it('[FILE-VARS] a single-variable save retries a lost version race, and gives up after three', async () => {
    const ws = await fileWs();
    const a = await stored(ws, 'raced');
    const env = await EnvironmentRepository.create({ workspaceId: ws, name: 'Race', createdBy: userId });
    const patch = () => EnvironmentRepository.patchVariable({ id: env.id }, 'doc', { set: { key: 'doc', file: fileOf(a) } }, userId);
    // "Someone saved in between": the compare-and-set updates no row.
    const update = jest.spyOn(SqlEnvironment, 'update');
    try {
      update.mockResolvedValueOnce([0] as any);
      expect((await patch())!.record.version).toBe(1);
      expect(update).toHaveBeenCalledTimes(2);
      update.mockResolvedValue([0] as any);
      await expect(patch()).rejects.toMatchObject({ status: 409 });
      expect(update).toHaveBeenCalledTimes(5);
    } finally { update.mockRestore(); }
    expect((await EnvironmentRepository.findById(env.id))!.version).toBe(1);
  });

  it('[FILE-VARS] a single-variable save stamps a NULL session, so a full save on an older base is still refused', async () => {
    const ws = await fileWs();
    const a = await stored(ws, 'session');
    const me = { userId, session: 'file-sess-mine-0123456789' };
    const other = { userId: uuidv4(), session: 'file-sess-other-012345678' };
    const v = (x: string) => [{ key: 'K', value: x, enabled: true }];
    const env = await EnvironmentRepository.create({ workspaceId: ws, name: 'Session', createdBy: userId, variables: v('0') as any });
    await EnvironmentRepository.update(env.id, { variables: v('mine') as any }, { origin: me, baseVersion: 0 }); // v1, my session
    await EnvironmentRepository.update(env.id, { variables: v('theirs') as any }, { origin: other, baseVersion: 1 }); // v2
    await EnvironmentRepository.patchVariable({ id: env.id }, 'doc', { set: { key: 'doc', file: fileOf(a) } }, userId); // v3, by me, no session
    // My editor still holds base 1: the other user's save must not be hidden by my own file save.
    await expect(EnvironmentRepository.update(env.id, { variables: v('late') as any }, { origin: me, baseVersion: 1 })).rejects.toBeInstanceOf(EnvStaleVersionError);
    const now = (await EnvironmentRepository.findById(env.id))!;
    expect(now).toMatchObject({ version: 3, updatedBy: userId, updatedBySession: null });
    expect(now.variables.map((x: any) => x.key)).toEqual(['K', 'doc']);
    expect((await EnvironmentRepository.update(env.id, { variables: now.variables }, { origin: me, baseVersion: 3 }))!.version).toBe(4);
  });

  it('deletes environment', async () => {
    await EnvironmentRepository.delete(envId);
    expect(await EnvironmentRepository.findById(envId)).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// HistoryRepository
// ─────────────────────────────────────────────────────────────────────────────
describe('HistoryRepository (SQL)', () => {
  const userId = uuidv4();
  const wsId = uuidv4();

  it('creates history entries', async () => {
    await HistoryRepository.create({
      userId, workspaceId: wsId, method: 'GET',
      url: 'https://api.example.com', statusCode: 200, duration: 150,
      requestData: { headers: [], method: 'GET', url: 'https://api.example.com' },
      responseData: { statusCode: 200, body: '{"ok":true}', headers: [] },
    });
    await HistoryRepository.create({
      userId, workspaceId: wsId, method: 'POST',
      url: 'https://api.example.com/create', statusCode: 201, duration: 300,
      requestData: {}, responseData: {},
    });
    const h = await HistoryRepository.findByUser(userId, wsId);
    expect(h.length).toBe(2);
  });

  it('responseData round-trips', async () => {
    const h = await HistoryRepository.findByUser(userId, wsId);
    const entry = h.find(e => e.method === 'GET');
    expect(entry!.responseData.statusCode).toBe(200);
    expect(entry!.responseData.body).toBe('{"ok":true}');
  });

  it('limits history results', async () => {
    const h = await HistoryRepository.findByUser(userId, wsId, 1);
    expect(h.length).toBe(1);
  });

  it('deletes history by user', async () => {
    await HistoryRepository.deleteByUser(userId);
    const h = await HistoryRepository.findByUser(userId, wsId);
    expect(h.length).toBe(0);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// AuditLogRepository
// ─────────────────────────────────────────────────────────────────────────────
describe('AuditLogRepository (SQL)', () => {
  it('creates and finds audit logs by user', async () => {
    const userId = uuidv4();
    await AuditLogRepository.log({
      userId,
      action: 'test.action',
      targetType: 'User',
      targetId: userId,
      ip: '127.0.0.1',
      details: { foo: 'bar' },
    });

    // createdAt has ms precision; without a gap both rows can tie and the
    // DESC order below becomes nondeterministic (seen on Postgres).
    await new Promise(r => setTimeout(r, 5));
    await AuditLogRepository.log({
      userId,
      action: 'test.action2',
    });

    const logs = await AuditLogRepository.findByUser(userId);
    expect(logs.length).toBe(2);
    // descending order -> most recent first
    expect(logs[0].action).toBe('test.action2');
    expect(logs[1].action).toBe('test.action');
    expect(logs[1].details).toEqual({ foo: 'bar' });
  });

  it('limits results', async () => {
    const userId = uuidv4();
    for (let i = 0; i < 5; i++) {
      await AuditLogRepository.log({ userId, action: `a${i}` });
      // Ensure distinct createdAt values — otherwise same-millisecond inserts
      // tie and the DESC ordering assertion below is non-deterministic.
      await new Promise((r) => setTimeout(r, 5));
    }
    const logs = await AuditLogRepository.findByUser(userId, 3);
    expect(logs.length).toBe(3);
    expect(logs[0].action).toBe('a4');
  });

  describe('retention (SCALE-4b)', () => {
    const ageRows = async (userId: string, days: number) => {
      const { SqlAuditLog } = await import('../db/sql-models');
      await SqlAuditLog.update({ createdAt: new Date(Date.now() - days * 86_400_000) } as any, { where: { userId }, silent: true });
    };

    it('deletes only rows older than the cutoff, across several batches', async () => {
      const oldUser = uuidv4();
      const freshUser = uuidv4();
      for (let i = 0; i < 5; i++) await AuditLogRepository.log({ userId: oldUser, action: 'old' });
      await ageRows(oldUser, 400);
      await AuditLogRepository.log({ userId: freshUser, action: 'fresh' });

      const deleted = await AuditLogRepository.purgeOlderThan(365, 2);
      expect(deleted).toBeGreaterThanOrEqual(5);
      expect(await AuditLogRepository.count({ userId: oldUser })).toBe(0);
      expect(await AuditLogRepository.count({ userId: freshUser })).toBe(1);
    });

    it('keeps everything when days is 0', async () => {
      const userId = uuidv4();
      await AuditLogRepository.log({ userId, action: 'ancient' });
      await ageRows(userId, 5000);
      expect(await AuditLogRepository.purgeOlderThan(0)).toBe(0);
      expect(await AuditLogRepository.count({ userId })).toBe(1);
    });

    it('does nothing while another process holds the lock', async () => {
      const userId = uuidv4();
      await AuditLogRepository.log({ userId, action: 'old' });
      await ageRows(userId, 400);
      const { getSequelize } = await import('../db/sequelize');
      const sq = getSequelize();
      await sq.query('CREATE TABLE IF NOT EXISTS reqspace_migration_lock (id INTEGER PRIMARY KEY, locked_at BIGINT NOT NULL)');
      await sq.query('INSERT INTO reqspace_migration_lock (id, locked_at) VALUES (2, :now)', { replacements: { now: Date.now() } });
      try {
        expect(await AuditLogRepository.purgeOlderThan(365)).toBe(0);
        expect(await AuditLogRepository.count({ userId })).toBe(1);
      } finally {
        await sq.query('DELETE FROM reqspace_migration_lock WHERE id = 2');
      }
      expect(await AuditLogRepository.purgeOlderThan(365)).toBeGreaterThanOrEqual(1);
    });

    it('purgeExpiredShareLinks deletes only expired links, audits them, and yields to a held lock 3', async () => {
      const { SqlSharedLink, SqlAuditLog } = await import('../db/sql-models');
      const { CascadeRepository } = await import('../repositories/CascadeRepository');
      const { getSequelize } = await import('../db/sequelize');
      const mk = (shortId: string, expiresAt: Date) => SqlSharedLink.create({
        shortId, token: uuidv4(), workspaceId: uuidv4(), collectionId: uuidv4(), createdBy: uuidv4(), expiresAt,
        variables: JSON.stringify([{ key: 'k', value: 'v', secret: false, origin: 'custom' }]),
      } as any);
      await mk('purgeold0000000000001', new Date(Date.now() - 3600_000));
      await mk('purgeold0000000000002', new Date(Date.now() - 7200_000));
      await mk('purgelive000000000001', new Date(Date.now() + 3600_000));

      const sq = getSequelize();
      await sq.query('CREATE TABLE IF NOT EXISTS reqspace_migration_lock (id INTEGER PRIMARY KEY, locked_at BIGINT NOT NULL)');
      // Lock 2 (audit retention) is a different job and does not block this one; lock 3 does.
      await sq.query('INSERT INTO reqspace_migration_lock (id, locked_at) VALUES (3, :now)', { replacements: { now: Date.now() } });
      try {
        expect(await CascadeRepository.purgeExpiredShareLinks()).toBe(0);
        expect(await SqlSharedLink.count({ where: { shortId: 'purgeold0000000000001' } })).toBe(1);
      } finally {
        await sq.query('DELETE FROM reqspace_migration_lock WHERE id = 3');
      }
      // A stale lock (older than 30 minutes) is taken over.
      await sq.query('INSERT INTO reqspace_migration_lock (id, locked_at) VALUES (3, :t)', { replacements: { t: Date.now() - 31 * 60_000 } });
      expect(await CascadeRepository.purgeExpiredShareLinks(1)).toBe(2);
      expect(await SqlSharedLink.count({ where: { shortId: ['purgeold0000000000001', 'purgeold0000000000002'] } })).toBe(0);
      expect(await SqlSharedLink.count({ where: { shortId: 'purgelive000000000001' } })).toBe(1);
      await new Promise(r => setTimeout(r, 100));
      const audits = await SqlAuditLog.findAll({ where: { action: 'share.expire' }, raw: true }) as any[];
      expect(audits.length).toBeGreaterThanOrEqual(2);
      expect(JSON.stringify(audits)).not.toContain('"value"');
      expect(await CascadeRepository.purgeExpiredShareLinks()).toBe(0);
    });

    it('reads AUDIT_RETENTION_DAYS (default 365, 0 keeps forever, junk falls back)', () => {
      const prev = process.env.AUDIT_RETENTION_DAYS;
      try {
        delete process.env.AUDIT_RETENTION_DAYS;
        expect(AuditLogRepository.retentionDays()).toBe(365);
        process.env.AUDIT_RETENTION_DAYS = '0';
        expect(AuditLogRepository.retentionDays()).toBe(0);
        process.env.AUDIT_RETENTION_DAYS = '30';
        expect(AuditLogRepository.retentionDays()).toBe(30);
        process.env.AUDIT_RETENTION_DAYS = 'abc';
        expect(AuditLogRepository.retentionDays()).toBe(365);
        process.env.AUDIT_RETENTION_DAYS = '-5';
        expect(AuditLogRepository.retentionDays()).toBe(365);
      } finally {
        if (prev === undefined) delete process.env.AUDIT_RETENTION_DAYS; else process.env.AUDIT_RETENTION_DAYS = prev;
      }
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// SystemConfigRepository
// ─────────────────────────────────────────────────────────────────────────────
describe('SystemConfigRepository (SQL)', () => {
  it('returns null before config exists', async () => {
    const cfg = await SystemConfigRepository.ensure();
    expect('allowSelfRegistration' in cfg.auth).toBe(false); // there is no password sign-up setting any more
    expect(cfg.history.cleanupPolicy).toBe('fifo');
  });

  it('get returns config after ensure', async () => {
    const cfg = await SystemConfigRepository.getConfig();
    expect(cfg).not.toBeNull();
  });

  it('updates config', async () => {
    const updated = await SystemConfigRepository.updateConfig({
      auth: { allowedEmailDomains: ['@example.test'] }
    });
    expect(updated!.auth.allowedEmailDomains).toEqual(['@example.test']);
  });

  it('stores the custom OAuth provider in the database', async () => {
    const { systemConfigCache } = await import('../utils/cache');
    try {
      const updated = await SystemConfigRepository.updateConfig({
        auth: { customOAuth: { enabled: true, clientId: 'db-id', clientSecret: 'db-secret', name: 'DB SSO' } },
      });
      expect(updated!.auth.customOAuth).toMatchObject({ enabled: true, clientId: 'db-id', clientSecret: 'db-secret', name: 'DB SSO' });
      systemConfigCache.delete('global');
      const cfg = await SystemConfigRepository.getConfig();
      expect(cfg!.auth.customOAuth!.clientId).toBe('db-id');
    } finally {
      systemConfigCache.delete('global');
    }
  });

  it('seals stored credentials and reads them back as plaintext', async () => {
    const { sealSecret } = await import('../repositories/SystemConfigRepository');
    const { SqlSystemConfig } = await import('../db/sql-models');
    const { systemConfigCache } = await import('../utils/cache');
    // cryptoBox reads its key at import time, which already happened; it is only
    // available when the environment provides one (CI sets CERT_ENCRYPTION_KEY).
    const keyed = /^[0-9a-f]{64}$/i.test(process.env.CERT_ENCRYPTION_KEY || '');
    await SystemConfigRepository.updateConfig({ auth: { githubOAuth: { clientSecret: 'plain-secret' } }, proxy: { password: 'proxy-pw' } });
    const raw = await SqlSystemConfig.findOne();
    const storedSecret = JSON.parse(raw!.auth).githubOAuth.clientSecret as string;
    if (keyed) {
      expect(storedSecret.startsWith('v1.gcm.')).toBe(true);
      expect(JSON.parse(raw!.proxy).password.startsWith('v1.gcm.')).toBe(true);
      expect(sealSecret(storedSecret)).toBe(storedSecret); // already sealed: untouched
    }
    systemConfigCache.delete('global');
    const cfg = await SystemConfigRepository.getConfig();
    expect(cfg!.auth.githubOAuth!.clientSecret).toBe('plain-secret');
    expect(cfg!.proxy.password).toBe('proxy-pw');
  });

  it('persists server settings (rate limit, cookie) with defaults for the rest', async () => {
    const { getServerSettings } = await import('../repositories/SystemConfigRepository');
    const updated = await SystemConfigRepository.updateConfig({
      server: { cookieSecure: 'off', rateLimit: { enabled: false } },
    });
    expect(updated!.server.cookieSecure).toBe('off');
    expect(updated!.server.rateLimit.enabled).toBe(false);
    expect(updated!.server.rateLimit.loginMax).toBeGreaterThan(0); // untouched sibling kept
    expect(getServerSettings().cookieSecure).toBe('off');
  });

  it('ensure is idempotent', async () => {
    await SystemConfigRepository.ensure();
    const cfg = await SystemConfigRepository.getConfig();
    expect(cfg).not.toBeNull();
  });
});

describe('admin recovery CLI (ADMIN-CLI)', () => {
  const { runAdminRecovery } = require('../cli/admin');
  const bcrypt = require('bcryptjs');
  const { SqlSystemConfig, SqlAuditLog } = require('../db/sql-models');
  beforeAll(async () => { await SystemConfigRepository.ensure(); });

  /** Scripted operator: `answers` feed ask(), `secrets` feed askHidden(); everything printed is kept in `out`. */
  function operator(answers: string[], secrets: string[]) {
    const out: string[] = [];
    return {
      out,
      io: {
        ask: async (q: string) => { out.push(q); return answers.shift() ?? ''; },
        askHidden: async (q: string) => { out.push(q); return secrets.shift() ?? ''; },
        log: (l: string) => { out.push(l); },
      },
    };
  }

  it('creates a new super admin with a personal workspace and an audit entry', async () => {
    const { io, out } = operator(['New.Admin@Example.com', ''], ['correct-horse-1', 'correct-horse-1']);
    expect(await runAdminRecovery(io)).toBe(0);
    const u = await UserRepository.findByEmail('new.admin@example.com');
    expect(u).toMatchObject({ name: 'new.admin', authType: 'password', isSuperAdmin: true, status: 'active', mustChangePassword: false });
    expect(await bcrypt.compare('correct-horse-1', u!.passwordHash!)).toBe(true);
    expect(await WorkspaceRepository.findPersonalForUser(u!.id)).not.toBeNull();
    const audit = await SqlAuditLog.findOne({ where: { userId: u!.id, action: 'admin.cli_recovery' } });
    expect(JSON.parse(audit.details)).toMatchObject({ email: 'new.admin@example.com', result: 'created' });
    expect(audit.details).not.toContain('correct-horse-1');
    expect(audit.details).not.toContain(u!.passwordHash!);
    expect(out.join('\n')).toMatch(/within 30 seconds/);
  });

  it('promotes an existing SSO user, sets the password and bumps tokenVersion', async () => {
    const sso = await UserRepository.create({ name: 'Sso Person', email: 'sso.person@example.com', authType: 'sso', isSuperAdmin: false, status: 'suspended', mustChangePassword: true });
    const { io, out } = operator(['sso.person@example.com', 'y'], ['another-pass-22', 'another-pass-22']);
    expect(await runAdminRecovery(io)).toBe(0);
    expect(out.join('\n')).toMatch(/exists \(not admin, suspended, sign-in: sso\)/);
    const u = await UserRepository.findById(sso.id);
    expect(u).toMatchObject({ authType: 'password', isSuperAdmin: true, status: 'active', mustChangePassword: false, tokenVersion: sso.tokenVersion + 1 });
    expect(await bcrypt.compare('another-pass-22', u!.passwordHash!)).toBe(true);
    const audit = await SqlAuditLog.findOne({ where: { userId: sso.id, action: 'admin.cli_recovery' } });
    expect(JSON.parse(audit.details).result).toBe('updated');
  });

  it('three mismatching password pairs abort with exit 2 and write nothing', async () => {
    const before = await UserRepository.create({ name: 'Keep', email: 'keep@example.com', passwordHash: 'old-hash', authType: 'password', isSuperAdmin: false });
    const { io } = operator(['keep@example.com', 'y'], ['aaaaaaaa1', 'bbbbbbbb1', 'aaaaaaaa2', 'bbbbbbbb2', 'aaaaaaaa3', 'bbbbbbbb3']);
    expect(await runAdminRecovery(io)).toBe(2);
    expect(await UserRepository.findById(before.id)).toMatchObject({ passwordHash: 'old-hash', isSuperAdmin: false, tokenVersion: before.tokenVersion });
    expect(await SqlAuditLog.count({ where: { userId: before.id, action: 'admin.cli_recovery' } })).toBe(0);
  });

  it('answering no to the promotion changes nothing (exit 2)', async () => {
    const { io } = operator(['keep@example.com', 'n'], []);
    expect(await runAdminRecovery(io)).toBe(2);
    expect((await UserRepository.findByEmail('keep@example.com'))!.isSuperAdmin).toBe(false);
  });

  it('rejects a malformed email for a new account and a password shorter than 8 characters', async () => {
    expect(await runAdminRecovery(operator(['not-an-email'], []).io)).toBe(2);
    expect(await UserRepository.findByEmail('not-an-email')).toBeNull();
    const short = operator(['short@example.com', ''], ['1234567', '1234567', '1234567', '1234567', '1234567', '1234567']);
    expect(await runAdminRecovery(short.io)).toBe(2);
    expect(await UserRepository.findByEmail('short@example.com')).toBeNull();
  });

  it('turns admin password sign-in back on and leaves every other auth field untouched', async () => {
    const row = await SqlSystemConfig.findOne();
    const auth = JSON.parse(row.auth);
    auth.disableAdminLogin = true;
    auth.googleOAuth = { enabled: true, clientId: 'cid', clientSecret: 'enc:v1:sealed-blob' };
    row.auth = JSON.stringify(auth);
    await row.save();
    const { io, out } = operator(['new.admin@example.com', 'y', 'y'], ['final-pass-333', 'final-pass-333']);
    expect(await runAdminRecovery(io)).toBe(0);
    expect(out.join('\n')).toMatch(/Admin password sign-in is turned off \(SSO only\)\. Turn it back on\? \(Y\/n\)/);
    const after = JSON.parse((await SqlSystemConfig.findOne()).auth);
    expect(after).toEqual({ ...auth, disableAdminLogin: false });
    expect(after.googleOAuth.clientSecret).toBe('enc:v1:sealed-blob');
  });

  it('non-interactive mode: --email, password and --yes, no questions asked', async () => {
    const row = await SqlSystemConfig.findOne();
    row.auth = JSON.stringify({ ...JSON.parse(row.auth), disableAdminLogin: true });
    await row.save();
    const { io, out } = operator([], []);
    expect(await runAdminRecovery(io, { email: 'auto@example.com', password: 'automated-pass-1', yes: true })).toBe(0);
    const u = await UserRepository.findByEmail('auto@example.com');
    expect(u).toMatchObject({ isSuperAdmin: true, authType: 'password' });
    expect(JSON.parse((await SqlSystemConfig.findOne()).auth).disableAdminLogin).toBe(false);
    expect(out.join('\n')).not.toContain('automated-pass-1');
  });
});

describe('AccessTokenRepository (SQL)', () => {
  const owner = uuidv4();

  it('stores only the hash, finds by token, and lists active tokens without the value', async () => {
    const { token, row } = await AccessTokenRepository.create(owner, 'agent', 7);
    expect(row.tokenHash).not.toContain(token);
    expect(row.tokenHash).toHaveLength(64);
    expect((await AccessTokenRepository.findByToken(token))!.id).toBe(row.id);
    expect(await AccessTokenRepository.findByToken(token + 'x')).toBeNull();
    expect((await AccessTokenRepository.listActive(owner)).map(t => t.id)).toContain(row.id);
  });

  it('revokes only for the owner, and revokeAllForUser revokes every active token', async () => {
    const a = await AccessTokenRepository.create(owner, 'a', 30);
    const b = await AccessTokenRepository.create(owner, 'b', 30);
    expect(await AccessTokenRepository.revoke(uuidv4(), a.row.id)).toBe(false);
    expect(await AccessTokenRepository.revoke(owner, a.row.id)).toBe(true);
    expect(await AccessTokenRepository.revoke(owner, a.row.id)).toBe(false);
    await AccessTokenRepository.revokeAllForUser(owner, 'password_changed');
    const reloaded = await AccessTokenRepository.findByToken(b.token);
    expect(reloaded!.revokedAt).not.toBeNull();
    expect(reloaded!.revokedReason).toBe('password_changed');
    expect(await AccessTokenRepository.countActive(owner)).toBe(0);
  });

  it('[TOKEN-SKILL] a never-expiring token (null days) stays active; rotate makes a new token with the same name and revokes the old one', async () => {
    const u = uuidv4();
    const old = await AccessTokenRepository.create(u, 'ci agent', null);
    expect(new Date(old.row.expiresAt).getUTCFullYear()).toBe(9999);
    expect((await AccessTokenRepository.listActive(u)).map(t => t.id)).toEqual([old.row.id]);

    expect(await AccessTokenRepository.rotate(uuidv4(), old.row.id, 1)).toBeNull();
    const next = (await AccessTokenRepository.rotate(u, old.row.id, 1))!;
    expect(next.row.name).toBe('ci agent');
    expect(next.token).not.toBe(old.token);
    expect(new Date(next.row.expiresAt).getTime() - Date.now()).toBeLessThanOrEqual(86_400_000);
    const reloaded = await AccessTokenRepository.findByToken(old.token);
    expect(reloaded!.revokedReason).toBe('rotated');
    expect((await AccessTokenRepository.listActive(u)).map(t => t.id)).toEqual([next.row.id]);
    // a revoked token cannot be rotated again
    expect(await AccessTokenRepository.rotate(u, old.row.id, 7)).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// workspace_members: migration 026 backfill (SCALE-3a)
// ─────────────────────────────────────────────────────────────────────────────
describe('workspace_members migration 026', () => {
  const { up } = require('../db/migrations/026-workspace-members');
  const { SqlWorkspace, SqlWorkspaceMember } = require('../db/sql-models');
  const a = uuidv4(), b = uuidv4(), c = uuidv4();
  const wsGood = uuidv4(), wsBad = uuidv4(), wsEmpty = uuidv4();
  const rowsOf = async (id: string) =>
    (await SqlWorkspaceMember.findAll({ where: { workspaceId: id }, raw: true })).map((r: any) => `${r.userId}:${r.role}`).sort();

  beforeAll(async () => {
    const now = new Date();
    // The model has no members column any more: put the old column back, as a database from an older version has it.
    await sq.getQueryInterface().addColumn('workspaces', 'members', { type: require('sequelize').DataTypes.TEXT });
    await SqlWorkspace.bulkCreate([
      { id: wsGood, name: 'g', ownerId: a },
      { id: wsBad, name: 'bad', ownerId: a },
      { id: wsEmpty, name: 'e', ownerId: a },
    ]);
    const legacy: Record<string, string> = {
      [wsGood]: JSON.stringify([
        { userId: a, role: 'owner', joinedAt: now },
        { userId: b, role: 'editor', joinedAt: now.toISOString(), invitedBy: a },
        { userId: b, role: 'viewer', joinedAt: now },           // duplicate user: first wins
        { userId: c, role: 'viewer' },                          // no joinedAt
      ]),
      [wsBad]: '{not json',
      [wsEmpty]: '[]',
    };
    for (const [id, members] of Object.entries(legacy)) await sq.query('UPDATE workspaces SET members = :members WHERE id = :id', { replacements: { id, members } });
  });

  afterAll(async () => {
    await sq.getQueryInterface().removeColumn('workspaces', 'members');
  });

  it('backfills from the JSON column, skipping duplicates and unparsable JSON', async () => {
    await up({ context: sq.getQueryInterface() });
    expect(await rowsOf(wsGood)).toEqual([`${a}:owner`, `${b}:editor`, `${c}:viewer`].sort());
    expect(await rowsOf(wsBad)).toEqual([]);
    expect(await rowsOf(wsEmpty)).toEqual([]);
  });

  it('is idempotent and repairs drift', async () => {
    await SqlWorkspaceMember.destroy({ where: { workspaceId: wsGood, userId: c } });
    await SqlWorkspaceMember.create({ workspaceId: wsGood, userId: uuidv4(), role: 'owner', joinedAt: new Date() });
    await up({ context: sq.getQueryInterface() });
    await up({ context: sq.getQueryInterface() });
    expect(await rowsOf(wsGood)).toEqual([`${a}:owner`, `${b}:editor`, `${c}:viewer`].sort());
  });

  it('creates the list indexes', async () => {
    const names = (await sq.getQueryInterface().showIndex('workspaces') as any[]).map(i => i.name);
    expect(names).toEqual(expect.arrayContaining(['idx_workspaces_is_public', 'idx_workspaces_created_id']));
    const wsm = (await sq.getQueryInterface().showIndex('workspace_members') as any[]).map(i => i.name);
    expect(wsm).toContain('idx_wsm_user_ws');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// SCALE-3d: a database written by an older version is upgraded at startup (migration 029)
// ─────────────────────────────────────────────────────────────────────────────
describe('old workspaces.members JSON is upgraded at startup (SCALE-3d)', () => {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const { connectDb } = jest.requireActual('../db/connect.ts');
  const a = uuidv4(), b = uuidv4(), ws1 = uuidv4(), ws2 = uuidv4();
  const files: string[] = [];
  let prev: Sequelize;
  const env = process.env.NODE_ENV;

  // What an old version left behind: a workspaces table with the JSON column and nothing else.
  async function makeOldDb(): Promise<string> {
    const file = path.join(os.tmpdir(), `reqspace-old-${process.pid}-${Date.now()}-${files.length}.sqlite`);
    files.push(file);
    const old = new Sequelize({ dialect: 'sqlite', storage: file, logging: false });
    await old.query('CREATE TABLE workspaces (id VARCHAR(36) PRIMARY KEY, name VARCHAR(255) NOT NULL, description TEXT, ownerId VARCHAR(36) NOT NULL, members TEXT DEFAULT \'[]\', isPublic TINYINT(1) DEFAULT 0, isPersonal TINYINT(1) DEFAULT 0, createdAt DATETIME NOT NULL, updatedAt DATETIME NOT NULL)');
    await old.query('CREATE INDEX idx_workspaces_is_public ON workspaces (isPublic)');
    const t = '2026-01-01 00:00:00.000 +00:00';
    const json1 = JSON.stringify([{ userId: a, role: 'owner', joinedAt: t }, { userId: b, role: 'editor', joinedAt: t, invitedBy: a }]);
    await old.query('INSERT INTO workspaces (id, name, description, ownerId, members, createdAt, updatedAt) VALUES (:ws1, \'one\', \'\', :a, :json1, :t, :t), (:ws2, \'two\', \'\', :b, :json2, :t, :t)',
      { replacements: { ws1, ws2, a, b, json1, json2: JSON.stringify([{ userId: b, role: 'owner', joinedAt: t }]), t } });
    await old.close();
    return file;
  }

  async function boot(file: string) {
    sq = new Sequelize({ dialect: 'sqlite', storage: file, logging: false });
    await connectDb({ type: 'sqlite', storagePath: file } as any);
  }

  async function expectUpgraded() {
    const { SqlWorkspaceMember } = require('../db/sql-models');
    const qi = sq.getQueryInterface();
    const rows = await SqlWorkspaceMember.findAll({ raw: true }) as Array<{ workspaceId: string; userId: string; role: string }>;
    expect(rows.map(r => `${r.workspaceId}:${r.userId}:${r.role}`).sort()).toEqual([`${ws1}:${a}:owner`, `${ws1}:${b}:editor`, `${ws2}:${b}:owner`].sort());
    expect('members' in (await qi.describeTable('workspaces'))).toBe(false);
    const idx = ((await qi.showIndex('workspaces')) as any[]).map(i => i.name);
    expect(idx).toEqual(expect.arrayContaining(['idx_workspaces_is_public', 'idx_workspaces_created_id']));
    const rec = (await WorkspaceRepository.findById(ws1))!;
    expect(rec.ownerId).toBe(a);
    expect(rec.members.map(m => `${m.userId}:${m.role}`).sort()).toEqual([`${a}:owner`, `${b}:editor`].sort());
  }

  beforeAll(() => {
    prev = sq;
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'info').mockImplementation(() => {});
  });

  afterAll(async () => {
    (console.log as any).mockRestore?.();
    (console.info as any).mockRestore?.();
    process.env.NODE_ENV = env;
    await sq.close();
    sq = prev;
    initSqlModels(); // bind the models back to the shared test database
    for (const f of files) for (const x of [f, `${f}-wal`, `${f}-shm`]) fs.rmSync(x, { force: true });
  });

  it('rebuilds workspace_members from the JSON and drops the column on boot (non-production, before sync alter)', async () => {
    process.env.NODE_ENV = 'test';
    const file = await makeOldDb();
    await boot(file);
    await expectUpgraded();
  }, 30_000);

  it('running startup again is safe and changes nothing', async () => {
    process.env.NODE_ENV = 'test';
    const file = files[0];
    await sq.close();
    await boot(file);
    await expectUpgraded();
  }, 30_000);

  it('production boot: migrations 026 and 029 run in one go and keep the data and indexes', async () => {
    process.env.NODE_ENV = 'production';
    const file = await makeOldDb();
    await sq.close();
    await boot(file);
    await expectUpgraded();
    await sq.close();
    await boot(file); // second production boot
    await expectUpgraded();
  }, 30_000);
});

// WSDL-N3: the hand-written built-in schemas (wellKnownSchemas.ts) declare the same global components as the published
// ones (soap-encoding, ws-addr ...), and compile alone and all together.
describe('Built-in well-known WSDL schemas', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { DOMParser } = require('@xmldom/xmldom');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { validateXML } = require('../../../client/node_modules/xmllint-wasm/index-node.js');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { WELL_KNOWN_SCHEMAS } = require('../utils/wellKnownSchemas');
  const XS = 'http://www.w3.org/2001/XMLSchema';
  const ENC_TYPES = ['duration', 'dateTime', 'time', 'date', 'gYearMonth', 'gYear', 'gMonthDay', 'gDay', 'gMonth', 'boolean', 'base64Binary', 'hexBinary',
    'float', 'double', 'anyURI', 'QName', 'NOTATION', 'string', 'normalizedString', 'token', 'language', 'Name', 'NMTOKEN', 'NCName', 'NMTOKENS', 'ID', 'IDREF',
    'ENTITY', 'IDREFS', 'ENTITIES', 'decimal', 'integer', 'nonPositiveInteger', 'negativeInteger', 'long', 'int', 'short', 'byte', 'nonNegativeInteger',
    'unsignedLong', 'unsignedInt', 'unsignedShort', 'unsignedByte', 'positiveInteger'];
  const PINNED: Record<string, string[]> = {
    'wk-xsd': ['element:schema'],
    'wk-soap-encoding': ['attribute:root', 'attributeGroup:commonAttributes', 'simpleType:arrayCoordinate', 'attribute:arrayType', 'attribute:offset', 'attributeGroup:arrayAttributes',
      'attribute:position', 'attributeGroup:arrayMemberAttributes', 'group:Array', 'element:Array', 'complexType:Array', 'element:Struct', 'group:Struct', 'complexType:Struct',
      'simpleType:base64', ...ENC_TYPES.flatMap((t) => [`element:${t}`, `complexType:${t}`]), 'element:anyType'],
    'wk-xml': ['attribute:lang', 'attribute:space', 'attribute:base', 'attribute:id', 'attributeGroup:specialAttrs'],
    'wk-xmlmime': ['attribute:contentType', 'attribute:expectedContentTypes', 'complexType:base64Binary', 'complexType:hexBinary'],
    'wk-ws-addr': ['element:EndpointReference', 'complexType:EndpointReferenceType', 'element:ReferenceParameters', 'complexType:ReferenceParametersType', 'element:Metadata',
      'complexType:MetadataType', 'element:MessageID', 'element:RelatesTo', 'complexType:RelatesToType', 'simpleType:RelationshipTypeOpenEnum', 'simpleType:RelationshipType',
      'element:ReplyTo', 'element:From', 'element:FaultTo', 'element:To', 'element:Action', 'complexType:AttributedURIType', 'attribute:IsReferenceParameter',
      'simpleType:FaultCodesOpenEnumType', 'simpleType:FaultCodesType', 'element:RetryAfter', 'complexType:AttributedUnsignedLongType', 'element:ProblemHeaderQName',
      'complexType:AttributedQNameType', 'element:ProblemIRI', 'element:ProblemAction', 'complexType:ProblemActionType'],
    'wk-wsu': ['attribute:Id', 'attributeGroup:commonAtts', 'complexType:AttributedDateTime', 'complexType:AttributedURI', 'complexType:TimestampType', 'element:Timestamp', 'element:Expires', 'element:Created'],
    'wk-wsse': ['complexType:AttributedString', 'complexType:PasswordString', 'complexType:EncodedString', 'complexType:UsernameTokenType', 'complexType:BinarySecurityTokenType',
      'complexType:KeyIdentifierType', 'simpleType:tUsage', 'attribute:Usage', 'complexType:ReferenceType', 'complexType:EmbeddedType', 'complexType:SecurityTokenReferenceType',
      'complexType:SecurityHeaderType', 'complexType:TransformationParametersType', 'element:UsernameToken', 'element:BinarySecurityToken', 'element:Reference', 'element:Embedded',
      'element:KeyIdentifier', 'element:SecurityTokenReference', 'element:Security', 'element:TransformationParameters', 'element:Password', 'element:Nonce'],
    'wk-xmldsig': ['simpleType:CryptoBinary', 'element:Signature', 'complexType:SignatureType', 'element:SignatureValue', 'complexType:SignatureValueType', 'element:SignedInfo',
      'complexType:SignedInfoType', 'element:CanonicalizationMethod', 'complexType:CanonicalizationMethodType', 'element:SignatureMethod', 'complexType:SignatureMethodType',
      'simpleType:HMACOutputLengthType', 'element:Reference', 'complexType:ReferenceType', 'element:Transforms', 'complexType:TransformsType', 'element:Transform',
      'complexType:TransformType', 'element:DigestMethod', 'complexType:DigestMethodType', 'element:DigestValue', 'simpleType:DigestValueType', 'element:KeyInfo',
      'complexType:KeyInfoType', 'element:KeyName', 'element:MgmtData', 'element:KeyValue', 'complexType:KeyValueType', 'element:RetrievalMethod', 'complexType:RetrievalMethodType',
      'element:X509Data', 'complexType:X509DataType', 'complexType:X509IssuerSerialType', 'element:PGPData', 'complexType:PGPDataType', 'element:SPKIData', 'complexType:SPKIDataType',
      'element:Object', 'complexType:ObjectType', 'element:Manifest', 'complexType:ManifestType', 'element:SignatureProperties', 'complexType:SignaturePropertiesType',
      'element:SignatureProperty', 'complexType:SignaturePropertyType', 'element:DSAKeyValue', 'complexType:DSAKeyValueType', 'element:RSAKeyValue', 'complexType:RSAKeyValueType'],
  };
  // every built-in under its file name, imports of another built-in's URL pointed at that file
  const files = WELL_KNOWN_SCHEMAS.map((s: any) => ({ fileName: s.name, contents: WELL_KNOWN_SCHEMAS.reduce((t: string, o: any) => o.urls.reduce((u: string, url: string) => u.split(`schemaLocation="${url}"`).join(`schemaLocation="${o.name}"`), t), s.content) }));
  const compile = async (root: string) => validateXML({ xml: [{ fileName: 'x.xml', contents: '<x/>' }], schema: [{ fileName: 'root.xsd', contents: root }], preload: files })
    .then((r: any) => r.errors.map((e: any) => e.rawMessage).filter((m: string) => !/No matching global declaration/.test(m)))
    .catch((e: Error) => [e.message]);
  const rootOf = (list: any[]) => `<xs:schema xmlns:xs="${XS}">${list.map((s) => `<xs:import namespace="${s.ns}" schemaLocation="${s.name}"/>`).join('')}</xs:schema>`;

  it('declares the global components of the published schemas, no more and no fewer', () => {
    expect(WELL_KNOWN_SCHEMAS.map((s: any) => s.id).sort()).toEqual(Object.keys(PINNED).sort());
    for (const s of WELL_KNOWN_SCHEMAS) {
      const root = new DOMParser().parseFromString(s.content, 'text/xml').documentElement;
      const names: string[] = [];
      for (let n = root.firstChild; n; n = n.nextSibling) if (n.nodeType === 1 && n.localName !== 'import') names.push(`${n.localName}:${n.getAttribute('name')}`);
      expect(`${s.id}: ${names.sort().join(' ')}`).toBe(`${s.id}: ${[...PINNED[s.id]].sort().join(' ')}`);
    }
  });

  it('compile alone and all together', async () => {
    for (const s of WELL_KNOWN_SCHEMAS) expect(await compile(rootOf([s]))).toEqual([]);
    expect(await compile(rootOf(WELL_KNOWN_SCHEMAS))).toEqual([]);
  }, 60000);
});

// ─────────────────────────────────────────────────────────────────────────────
// WSDL-REFRESH helpers: edited detection, Keep existing values, Keep my headers
// ─────────────────────────────────────────────────────────────────────────────
describe('WSDL refresh helpers', () => {
  const ENV = 'http://schemas.xmlsoap.org/soap/envelope/';
  const sample = (inner: string, wrapper = 'GetQuote') => `<soapenv:Envelope xmlns:soapenv="${ENV}">\n  <soapenv:Header/>\n  <soapenv:Body>\n    <q:${wrapper} xmlns:q="urn:q">\n${inner}\n    </q:${wrapper}>\n  </soapenv:Body>\n</soapenv:Envelope>`;
  const req = (raw: string, headers = [{ key: 'SOAPAction', value: '"a"', enabled: true }]) => ({ method: 'POST', url: 'http://x.test/q', headers, body: { mode: 'raw', raw } });

  it('the generated hash ignores reformatting, not values, URL or any header (disabled, empty key, trailing spaces)', () => {
    const base = generatedHash(req(sample('      <q:symbol>?</q:symbol>')));
    expect(generatedHash(req(sample('<q:symbol>?</q:symbol>').replace(/\n\s*/g, '\r\n')))).toBe(base);
    // RF-3: a disabled header, a header without a key and a trailing space are the user's: the request is edited.
    expect(generatedHash(req(sample('      <q:symbol>?</q:symbol>'), [{ key: 'SOAPAction', value: '"a"', enabled: true }, { key: 'X-Off', value: '1', enabled: false }]))).not.toBe(base);
    expect(generatedHash(req(sample('      <q:symbol>?</q:symbol>'), [{ key: 'SOAPAction', value: '"a"', enabled: true }, { key: '', value: 'note', enabled: true }]))).not.toBe(base);
    expect(generatedHash(req(sample('      <q:symbol>?</q:symbol>'), [{ key: 'SOAPAction', value: '"a" ', enabled: true }]))).not.toBe(base);
    expect(generatedHash(req(sample('      <q:symbol>MSFT</q:symbol>')))).not.toBe(base);
    expect(generatedHash({ ...req(sample('      <q:symbol>?</q:symbol>')), url: 'http://y.test/q' })).not.toBe(base);
    expect(generatedHash(req(sample('      <q:symbol>?</q:symbol>'), [{ key: 'SOAPAction', value: '"b"', enabled: true }]))).not.toBe(base);
  });

  it('Keep existing values copies values into elements that still exist (a renamed wrapper too), drops the rest', () => {
    const old = sample('      <q:symbol>MSFT</q:symbol>\n      <q:exchange>NASDAQ</q:exchange>\n      <q:note>?</q:note>');
    const fresh = sample('      <q:symbol>?<!--string--></q:symbol>\n      <!--Optional:-->\n      <q:currency>?</q:currency>\n      <q:note>n/a</q:note>', 'GetQuoteRequest');
    const out = keepValues(old, fresh);
    expect(out).toContain('<q:symbol>MSFT</q:symbol>');
    expect(out).not.toContain('NASDAQ');
    expect(out).toContain('<q:currency>?</q:currency>');
    expect(out).toContain('<q:note>n/a</q:note>'); // "?" is not a value
    expect(out).toContain('<!--Optional:-->');
    expect(out).toContain('q:GetQuoteRequest');
    expect(keepValues('<not xml', fresh)).toBe(fresh);
    expect(keepValues(`<!DOCTYPE x [<!ENTITY e "MSFT">]>${old}`, fresh)).toBe(fresh);
  });

  it('Keep my headers updates SOAPAction / Content-Type and keeps the others', () => {
    const out = keepHeaders([{ key: 'soapaction', value: '"old"', enabled: false }, { key: 'X-Trace', value: '1', enabled: true }], [{ key: 'Content-Type', value: 'text/xml; charset=utf-8', enabled: true }, { key: 'SOAPAction', value: '"new"', enabled: true }]);
    expect(out).toEqual([{ key: 'soapaction', value: '"new"', enabled: true }, { key: 'X-Trace', value: '1', enabled: true }, { key: 'Content-Type', value: 'text/xml; charset=utf-8', enabled: true }]);
  });
  // RF-4 / RF-5: Header blocks, repeated elements, a namespace bump, SOAP 1.1 -> 1.2, a body that cannot be read
  it('Keep existing values keeps Header blocks and repeated elements, survives a namespace bump and SOAP 1.2, and says when it cannot', () => {
    const old = sample('      <q:symbol>MSFT</q:symbol>\n      <q:item>a</q:item>\n      <q:item>b</q:item>\n      <q:item>{{c}}</q:item>\n      <q:gone>x</q:gone>')
      .replace('<soapenv:Header/>', '<soapenv:Header><wsse:Security xmlns:wsse="urn:wsse"><wsse:Password>{{pw}}</wsse:Password></wsse:Security></soapenv:Header>');
    const fresh = sample('      <q:symbol>?</q:symbol>\n      <q:item>?</q:item>\n      <q:extra>?</q:extra>');
    const out = keepValuesDetail(old, fresh);
    expect(out.xml).toContain('<wsse:Password>{{pw}}</wsse:Password>');
    expect(out.xml).toMatch(/<q:item>a<\/q:item>\s*<q:item>b<\/q:item>\s*<q:item>\{\{c\}\}<\/q:item>/);
    expect(out.xml).toContain('<q:symbol>MSFT</q:symbol>');
    expect(out.lost).toBe(false);
    expect(out.dropped).toEqual(['gone']);
    // targetNamespace bump: the elements are matched by local name.
    const bumped = keepValues(old, fresh.replace(/urn:q/g, 'urn:q:v2'));
    expect(bumped).toContain('>MSFT</q:symbol>');
    // SOAP 1.1 -> 1.2: the envelope namespace does not count.
    const v12 = keepValues(old, fresh.replace('http://schemas.xmlsoap.org/soap/envelope/', 'http://www.w3.org/2003/05/soap-envelope'));
    expect(v12).toContain('>MSFT</q:symbol>');
    expect(v12).toContain('http://www.w3.org/2003/05/soap-envelope');
    // A body that is not well-formed (a {{variable}} in a tag): nothing kept, and it says so.
    const bad = keepValuesDetail(old.replace('<q:symbol>', '<q:symbol {{attrs}}>'), fresh);
    expect(bad).toMatchObject({ xml: fresh, lost: true });
  });
});

// RF-1 / RF-2: refresh matches operations across a renamed port / service and overloads by their input
describe('WSDL refresh matching', () => {
  const XS = '<xs:schema targetNamespace="urn:t" elementFormDefault="qualified"><xs:element name="A"><xs:complexType><xs:sequence><xs:element name="a" type="xs:string"/></xs:sequence></xs:complexType></xs:element><xs:element name="B"><xs:complexType><xs:sequence><xs:element name="b" type="xs:string"/></xs:sequence></xs:complexType></xs:element></xs:schema>';
  const W = (o: { svc?: string; port?: string; ops: [string, string][]; xs?: string }) => `<?xml version="1.0"?>
<wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:tns="urn:t" targetNamespace="urn:t">
<wsdl:types>${o.xs ?? XS}</wsdl:types>
<wsdl:message name="InA"><wsdl:part name="p" element="tns:A"/></wsdl:message><wsdl:message name="InB"><wsdl:part name="p" element="tns:B"/></wsdl:message>
<wsdl:portType name="PT">${o.ops.map(([n, x]) => `<wsdl:operation name="${n}"><wsdl:input name="${n}${x}" message="tns:In${x}"/></wsdl:operation>`).join('')}</wsdl:portType>
<wsdl:binding name="Bd" type="tns:PT"><soap:binding style="document" transport="http://schemas.xmlsoap.org/soap/http"/>${o.ops.map(([n, x]) => `<wsdl:operation name="${n}"><soap:operation soapAction="urn:${n}${x}"/><wsdl:input name="${n}${x}"><soap:body use="literal"/></wsdl:input></wsdl:operation>`).join('')}</wsdl:binding>
<wsdl:service name="${o.svc ?? 'S'}"><wsdl:port name="${o.port ?? 'BasicHttpBinding_IS'}" binding="tns:Bd"><soap:address location="http://h.test/s"/></wsdl:port></wsdl:service>
</wsdl:definitions>`;
  const imp = (text: string) => buildWsdlImport([{ id: 'f0', name: 's.wsdl', content: text }], 'f0');
  const link = (plan: any, key: string, id: string) => {
    const p = plannedByKey(plan).get(key)!;
    const r = { _id: id, name: id, folderId: null, method: 'POST', url: p.url, headers: p.headers, body: { mode: 'raw', raw: p.body } };
    return { ...r, settings: { schema: { id: 'sch', operation: key, generated: generatedMark(plannedAsRequest(p)) } } };
  };
  const run = (o: any, n: any, reqs: any[]) => {
    const d = diffSchemas(o.validation, n.validation, plannedByKey(o), plannedByKey(n));
    return { d, r: reviewRequests(reqs, 'sch', o.validation, n.validation, d, plannedByKey(o)) };
  };

  it('RF-1 a renamed port or service is not removed + added: the requests follow it', async () => {
    const o = await imp(W({ ops: [['Get', 'A'], ['Put', 'B']] }));
    for (const renamed of [W({ port: 'BasicHttpsBinding_IS', ops: [['Get', 'A'], ['Put', 'B']] }), W({ svc: 'S2', ops: [['Get', 'A'], ['Put', 'B']] })]) {
      const n = await imp(renamed);
      const { d, r } = run(o, n, [link(o, 'S/BasicHttpBinding_IS#Get', 'r1')]);
      expect(d.operations.map((x) => x.status).sort()).toEqual(['same', 'same']);
      expect(r[0]).toMatchObject({ status: 'same', newKey: Object.keys(n.validation.operations).find((k) => k.endsWith('#Get')) });
    }
  });

  it('RF-2 overloads are matched by their input element, not their position', async () => {
    const o = await imp(W({ ops: [['Get', 'A'], ['Get', 'B']] }));
    const reqs = [link(o, 'S/BasicHttpBinding_IS#Get', 'rA'), link(o, 'S/BasicHttpBinding_IS#Get~2', 'rB')];
    const inputOf = (plan: any, key: string | null) => key && plan.validation.operations[key].inputElement.local;
    const swapped = await imp(W({ ops: [['Get', 'B'], ['Get', 'A']] }));
    const s = run(o, swapped, reqs);
    expect(s.r.map((x) => [x.id, x.status, inputOf(swapped, x.newKey)])).toEqual([['rA', 'same', 'A'], ['rB', 'same', 'B']]);
    const onlyB = await imp(W({ ops: [['Get', 'B']] }));
    const b = run(o, onlyB, reqs);
    expect(b.r.map((x) => [x.id, x.status, inputOf(onlyB, x.newKey)])).toEqual([['rA', 'removed', null], ['rB', 'same', 'B']]);
  });

  it('R6-SOAP-REFRESH-READDED an operation that already has linked requests (kept after an earlier refresh dropped it) is not "added"', async () => {
    const full = await imp(W({ ops: [['Get', 'A'], ['Put', 'B']] }));
    const o = await imp(W({ ops: [['Put', 'B']] }));
    // two requests of Get, one of them moved to an Obsolete folder, still linked
    const reqs = [{ ...link(full, 'S/BasicHttpBinding_IS#Get', 'r1') }, { ...link(full, 'S/BasicHttpBinding_IS#Get', 'r2'), folderId: 'obsolete' }];
    const { d, r } = run(full, o, []);
    expect(d.operations.find((x) => x.name === 'Get')!.status).toBe('removed'); // sanity: the old set had it
    const back = run(o, full, reqs);
    expect(back.d.operations.find((x) => x.name === 'Get')!.status).toBe('added');
    expect(r).toEqual([]);
    expect(linkedAdded(back.d.operations, back.r)).toEqual(new Set(['S/BasicHttpBinding_IS#Get']));
    expect(back.d.operations.find((x) => x.name === 'Get')!.status).toBe('same');
    expect(back.d.operations.find((x) => x.name === 'Put')!.status).toBe('same');
  });

  it('SOAP-REFRESH-DEFAULT a changed input schema lists what changed per element (type changes, removed and added elements)', async () => {
    const xs = (kids: string) => `<xs:schema targetNamespace="urn:t" elementFormDefault="qualified"><xs:element name="A"><xs:complexType><xs:sequence>${kids}</xs:sequence></xs:complexType></xs:element><xs:element name="B"><xs:complexType><xs:sequence><xs:element name="b" type="xs:string"/></xs:sequence></xs:complexType></xs:element></xs:schema>`;
    const o = await imp(W({ ops: [['Get', 'A']], xs: xs('<xs:element name="id" type="xs:int"/><xs:element name="name" type="xs:string"/><xs:element name="birthDate" type="xs:date"/>') }));
    const n = await imp(W({ ops: [['Get', 'A']], xs: xs('<xs:element name="id" type="xs:long"/><xs:element name="name" type="xs:string"/><xs:element name="email" type="xs:string"/>') }));
    const { d } = run(o, n, []);
    expect(d.operations[0].status).toBe('changed');
    expect(d.operations[0].changes).toEqual([{ kind: 'schema', label: 'Schema', text: 'The schema of the input changed: id: int → long; birthDate removed; email added' }]);
    const onlyType = await imp(W({ ops: [['Get', 'A']], xs: xs('<xs:element name="id" type="xs:long"/><xs:element name="name" type="xs:string"/><xs:element name="birthDate" type="xs:date"/>') }));
    expect(run(o, onlyType, []).d.operations[0].changes.map((c: any) => c.text)).toEqual(['The schema of the input changed: id: int → long']);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// CONFLICT-UX P2a: migration 036 (global_environments.updatedAt)
// ─────────────────────────────────────────────────────────────────────────────
describe('migration 036 global environment updatedAt', () => {
  it('adds a nullable updatedAt to global_environments, is idempotent, and down() keeps SQLite tables intact', async () => {
    const db = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false });
    const qi = db.getQueryInterface();
    const { DataTypes } = require('sequelize');
    await qi.createTable('global_environments', { id: { type: DataTypes.STRING(36), primaryKey: true }, workspaceId: DataTypes.STRING(36) });
    await qi.bulkInsert('global_environments', [{ id: 'g1', workspaceId: 'w1' }]);
    const mig = require('../db/migrations/036-global-env-updated-at');
    await mig.up({ context: qi });
    await mig.up({ context: qi });
    const cols = await qi.describeTable('global_environments');
    expect(cols.updatedAt).toBeDefined();
    expect(cols.updatedAt.allowNull).toBe(true);
    const [rows] = await db.query("SELECT updatedAt FROM global_environments WHERE id = 'g1'");
    expect((rows as any[])[0].updatedAt).toBeNull();
    await mig.down({ context: qi });
    expect((await qi.describeTable('global_environments')).updatedAt).toBeDefined();
    await db.close();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe('migration 046 environment color', () => {
  it('[ENV-COLOR] adds the two columns to an existing environments table, keeps its rows, and runs twice', async () => {
    const { Sequelize, DataTypes } = require('sequelize');
    const db = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false });
    const qi = db.getQueryInterface();
    await qi.createTable('environments', { id: { type: DataTypes.STRING(36), primaryKey: true }, name: DataTypes.STRING(255) });
    await qi.bulkInsert('environments', [{ id: 'e1', name: 'old' }]);
    const mig = require('../db/migrations/046-environment-color');
    await mig.up({ context: qi });
    await mig.up({ context: qi });
    const [rows] = await db.query('SELECT name, color, askBeforeSend FROM environments');
    expect(rows).toEqual([{ name: 'old', color: null, askBeforeSend: null }]);
    await db.close();
  });
});

// CONFLICT-SESSION: migration 035 (version + origin columns)
// ─────────────────────────────────────────────────────────────────────────────
describe('migration 035 client session', () => {
  it('adds version / updatedBy / updatedBySession to tables that lack them, is idempotent, and down() keeps SQLite tables intact', async () => {
    const db = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false });
    const qi = db.getQueryInterface();
    const { DataTypes } = require('sequelize');
    const id = { type: DataTypes.STRING(36), primaryKey: true };
    await qi.createTable('requests', { id, name: DataTypes.STRING, updatedBy: DataTypes.STRING(36) });
    await qi.addIndex('requests', ['name'], { name: 'idx_requests_name_probe' });
    await qi.createTable('environments', { id, name: DataTypes.STRING });
    await qi.createTable('global_environments', { id, workspaceId: DataTypes.STRING(36) });
    await qi.bulkInsert('requests', [{ id: 'r1', name: 'old' }]);
    const mig = require('../db/migrations/035-client-session');
    await mig.up({ context: qi });
    await mig.up({ context: qi });
    for (const t of ['requests', 'environments', 'global_environments']) {
      expect(Object.keys(await qi.describeTable(t))).toEqual(expect.arrayContaining(['version', 'updatedBy', 'updatedBySession']));
    }
    const [rows] = await db.query("SELECT version FROM requests WHERE id = 'r1'");
    expect((rows as any[])[0].version).toBe(0);
    await mig.down({ context: qi });
    expect(((await qi.showIndex('requests')) as any[]).map((i) => i.name)).toContain('idx_requests_name_probe');
    await db.close();
  });
});

describe('migration 046 temporary password expiry', () => {
  it('adds users.tempPasswordExpiresAt to a database without it, keeps the users, and is idempotent', async () => {
    const db = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false });
    const qi = db.getQueryInterface();
    const { DataTypes } = require('sequelize');
    await qi.createTable('users', { id: { type: DataTypes.STRING(36), primaryKey: true }, email: DataTypes.STRING, mustChangePassword: DataTypes.BOOLEAN });
    await qi.bulkInsert('users', [{ id: 'u1', email: 'old@x.test', mustChangePassword: 1 }]);
    const mig = require('../db/migrations/046-user-temp-password-expiry');
    await mig.up({ context: qi });
    await mig.up({ context: qi });
    expect(Object.keys(await qi.describeTable('users'))).toContain('tempPasswordExpiresAt');
    const [rows] = await db.query("SELECT email, mustChangePassword, tempPasswordExpiresAt FROM users WHERE id = 'u1'");
    expect((rows as any[])[0]).toEqual({ email: 'old@x.test', mustChangePassword: 1, tempPasswordExpiresAt: null }); // no expiry, as before
    await db.close();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// FileRepository: attached files (form-data rows and binary bodies)
// ─────────────────────────────────────────────────────────────────────────────
describe('FileRepository (attached files)', () => {
  const user = uuidv4();
  const content = Buffer.from([0, 1, 2, 255, 254, 10, 13]);
  const hash = sha256Of(content);
  const bodyWith = (h: string) => ({ mode: 'form-data', formData: [{ key: 'doc', value: '', type: 'file', filename: 'a.bin', size: content.length, sha256: h }] });
  const newWs = async () => (await WorkspaceRepository.create({ name: 'files', ownerId: user, members: [{ userId: user, role: 'owner', joinedAt: new Date() }] } as any))._id;

  it('stores a file once per workspace, keeps its bytes and counts them', async () => {
    const ws = await newWs();
    await FileRepository.put(ws, hash, content, 'application/x-test', user);
    await FileRepository.put(ws, hash, content, 'application/x-test', user);
    expect(await FileRepository.usedBytes(ws)).toBe(content.length);
    expect((await FileRepository.get(ws, hash))!.data.equals(content)).toBe(true);
    expect(await FileRepository.checkBody(ws, bodyWith(hash))).toBeNull();
    expect(await FileRepository.checkBody(await newWs(), bodyWith(hash))).toMatch(/not stored in this workspace/);
    expect(await FileRepository.checkBody(ws, { mode: 'form-data', formData: Array(6).fill(bodyWith(hash).formData[0]) })).toMatch(/up to 5 files/);
    // FILE-VARS: a row that uses a file variable counts toward the 5 (it holds no file itself); a temporary one does not.
    const row = bodyWith(hash).formData[0];
    const fromVar = (name: string) => ({ key: 'f', value: '', type: 'file', var: name });
    expect(await FileRepository.checkBody(ws, { mode: 'form-data', formData: [...Array(4).fill(row), fromVar('doc')] })).toBeNull();
    expect(await FileRepository.checkBody(ws, { mode: 'form-data', formData: [...Array(4).fill(row), fromVar('doc'), fromVar('doc2')] })).toMatch(/up to 5 files/);
    expect(await FileRepository.checkBody(ws, { mode: 'form-data', formData: [...Array(5).fill(row), fromVar('temp.big'), fromVar('temp.other')] })).toBeNull();
    expect(await FileRepository.checkBody(ws, { mode: 'binary', binary: { var: 'doc' } })).toBeNull();
    // By name only: a sha on such a row is not the request's file (not checked, not referenced).
    expect(await FileRepository.checkBody(ws, { mode: 'binary', binary: { var: 'doc', sha256: 'f'.repeat(64) } })).toBeNull();
    expect(ownerHashes('request', { mode: 'binary', binary: { var: 'doc', sha256: hash } })).toEqual([]);
    expect(ownerHashes('snapshot', { mode: 'binary', binary: { var: 'doc', sha256: hash } })).toEqual([hash]);
  });

  it('refuses a file over the workspace quota and leaves the counter alone', async () => {
    const ws = await newWs();
    process.env.FILES_MAX_WORKSPACE_MB = '1';
    try {
      const big = Buffer.alloc(700 * 1024, 1);
      const other = Buffer.alloc(700 * 1024, 2);
      await FileRepository.put(ws, sha256Of(big), big, 'a/b', user);
      await expect(FileRepository.put(ws, sha256Of(other), other, 'a/b', user)).rejects.toBeInstanceOf(FileQuotaError);
      expect(await FileRepository.usedBytes(ws)).toBe(big.length);
      expect((await FileRepository.existing(ws, [sha256Of(other)])).size).toBe(0);
    } finally { delete process.env.FILES_MAX_WORKSPACE_MB; }
  });

  it('keeps a file while a request or saved response uses it, and frees it after both are gone', async () => {
    const ws = await newWs();
    await FileRepository.put(ws, hash, content, 'a/b', user);
    const col = await CollectionRepository.create({ name: 'c', workspaceId: ws, createdBy: user });
    const req = await RequestRepository.create({ name: 'r', collectionId: col._id, createdBy: user, body: bodyWith(hash) });
    const snap = await SnapshotRepository.create({ requestId: req._id, collectionId: col._id, workspaceId: ws, createdBy: user }, {
      name: 's', request: { method: 'POST', url: 'http://x', body: bodyWith(hash) }, response: { status: 200, statusText: 'OK', headers: {}, body: '', responseTime: 1, size: 0 },
    });
    expect(snap.request.body.formData[0].sha256).toBe(hash);
    const kept = async () => (await FileRepository.get(ws, hash)) !== null;
    await FileRepository.collectGarbage(0);
    expect(await kept()).toBe(true);
    await RequestRepository.update(req._id, { body: { mode: 'none' } }, { origin: null });
    await FileRepository.collectGarbage(0);
    expect(await kept()).toBe(true); // the saved response still holds it
    await SnapshotRepository.delete(snap._id);
    await FileRepository.collectGarbage();
    expect(await kept()).toBe(true); // inside the 24 h grace period
    expect(await FileRepository.collectGarbage(0)).toBe(1);
    expect(await FileRepository.usedBytes(ws)).toBe(0);
    expect(await FileRepository.get(ws, hash)).toBeNull();
  });

  // Fails when an owner type is added without the rebuild knowing its rows: its file would be collected here.
  it('[FILE-VARS] the owner-type test: with file_refs wiped, the garbage collector keeps the file of every owner type', async () => {
    const ws = await newWs();
    const col = await CollectionRepository.create({ name: 'c', workspaceId: ws, createdBy: user });
    const fileVar = (sha256: string) => [{ key: 'doc', type: 'file', enabled: true, file: { sha256, name: 'a.bin', contentType: 'a/b', mode: 'base64' } }] as any;
    const request = (sha256: string) => RequestRepository.create({ name: 'r', collectionId: col._id, createdBy: user, body: bodyWith(sha256) });
    // One row per owner type, each holding its own file.
    const hold: Record<Owner, (sha256: string) => Promise<unknown>> = {
      request,
      snapshot: async (sha256) => SnapshotRepository.create({ requestId: (await request(sha256))._id, collectionId: col._id, workspaceId: ws, createdBy: user }, {
        name: 's', request: { method: 'POST', url: 'http://x', body: bodyWith(sha256) }, response: { status: 200, statusText: 'OK', headers: {}, body: '', responseTime: 1, size: 0 },
      }),
      environment: (sha256) => EnvironmentRepository.create({ workspaceId: ws, name: 'e', createdBy: user, variables: fileVar(sha256) }),
      global: (sha256) => EnvironmentRepository.upsertGlobal(ws, fileVar(sha256)),
      // Only a deleted collection keeps files in the bin: its requests' file references move to the bin entry.
      trash: async (sha256) => {
        const bin = await CollectionRepository.create({ name: 'bin', workspaceId: ws, createdBy: user });
        await RequestRepository.create({ name: 'r', collectionId: bin._id, createdBy: user, body: bodyWith(sha256) });
        return TrashRepository.moveToTrash(bin._id, user);
      },
    };
    const types = Object.keys(OWNERS).sort() as Owner[];
    expect(Object.keys(hold).sort()).toEqual(types);
    const hashes = new Map<Owner, string>();
    for (const type of types) {
      const data = Buffer.from(`the file of a ${type}`);
      hashes.set(type, sha256Of(data));
      await FileRepository.put(ws, sha256Of(data), data, 'a/b', user);
      await hold[type](sha256Of(data));
    }
    const owners = async () => (await SqlFileRef.findAll({ where: { workspaceId: ws }, raw: true }) as any[]).map((r) => `${r.ownerType} ${r.sha256}`).sort();
    const before = await owners();
    // The snapshot's and the bin's requests hold their file too.
    expect(new Set(before.map((o) => o.split(' ')[0]))).toEqual(new Set(types));

    await SqlFileRef.destroy({ where: { workspaceId: ws } });
    await FileRepository.collectGarbage(0);
    for (const [type, sha256] of hashes) expect([type, (await FileRepository.get(ws, sha256)) !== null]).toEqual([type, true]);
    expect(await owners()).toEqual(before);
    expect(await FileRepository.usedBytes(ws)).toBe([...hashes.keys()].reduce((n, type) => n + `the file of a ${type}`.length, 0));
  });

  it('[FILE-VARS] the garbage collector drops the references of deleted environments, then their files', async () => {
    const ws = await newWs();
    await FileRepository.put(ws, hash, content, 'a/b', user);
    const env = await EnvironmentRepository.create({ workspaceId: ws, name: 'e', createdBy: user, variables: [{ key: 'doc', type: 'file', file: { sha256: hash, name: 'a.bin', contentType: 'a/b', mode: 'base64' } }] as any });
    await FileRepository.collectGarbage(0);
    expect(await FileRepository.get(ws, hash)).not.toBeNull();
    await SqlEnvironment.destroy({ where: { id: env.id } }); // a path that forgot the references
    await FileRepository.collectGarbage(0);
    expect(await FileRepository.get(ws, hash)).toBeNull();
    expect(await FileRepository.usedBytes(ws)).toBe(0);
  });

  it('[FILE-VARS] each use has its own size limit: 1 MB with a request, 6 MB in a file variable, 200 MB per workspace', async () => {
    expect([fileLimit('request'), fileLimit('variable'), workspaceFileQuota()]).toEqual([1024 * 1024, 6144 * 1024, 200 * 1024 * 1024]);
    const ws = await newWs();
    process.env.FILES_MAX_FILE_KB = '1';
    process.env.FILES_MAX_VARIABLE_KB = '2';
    try {
      const mid = Buffer.alloc(1500, 1), big = Buffer.alloc(3000, 2);
      for (const data of [mid, big]) await FileRepository.put(ws, sha256Of(data), data, 'a/b', user);
      const fileVar = (data: Buffer) => [{ key: 'doc', type: 'file', file: { sha256: sha256Of(data), name: 'a.bin', contentType: 'a/b', mode: 'base64' } }] as any;
      // Stored (the upload takes the larger limit), but a request cannot keep it.
      expect(await FileRepository.checkBody(ws, bodyWith(sha256Of(mid)))).toMatch(/too big to be saved with a request/);
      const env = await EnvironmentRepository.create({ workspaceId: ws, name: 'sizes', createdBy: user, variables: fileVar(mid) });
      expect(env.variables[0]).toMatchObject({ file: { size: 1500 } });
      await expect(EnvironmentRepository.update(env.id, { variables: fileVar(big) }, { origin: null })).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/too big for a file variable/) });
    } finally { delete process.env.FILES_MAX_FILE_KB; delete process.env.FILES_MAX_VARIABLE_KB; }
  });

  it('copies files to another workspace, marking what does not fit as not saved', async () => {
    const from = await newWs(), to = await newWs();
    await FileRepository.put(from, hash, content, 'a/b', user);
    expect((await FileRepository.carryBody(from, to, bodyWith(hash))).formData[0].sha256).toBe(hash);
    expect((await FileRepository.get(to, hash))!.data.equals(content)).toBe(true);
    expect(await FileRepository.usedBytes(to)).toBe(content.length);

    const full = await newWs();
    process.env.FILES_MAX_WORKSPACE_MB = '0.000001';
    try {
      const copied = await FileRepository.carryBody(from, full, bodyWith(hash));
      expect(copied.formData[0]).toMatchObject({ filename: 'a.bin', type: 'file' });
      expect(copied.formData[0].sha256).toBeUndefined();
      expect(await FileRepository.usedBytes(full)).toBe(0);
    } finally { delete process.env.FILES_MAX_WORKSPACE_MB; }
    await CascadeRepository.deleteWorkspaceTree(to);
    expect(await FileRepository.get(to, hash)).toBeNull();
  });
});
