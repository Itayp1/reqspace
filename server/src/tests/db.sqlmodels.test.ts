/**
 * SQL Models / Schema Tests — uses SQLite in-memory
 *
 * Tests that:
 * 1. All SQL tables are created correctly (sync)
 * 2. Basic CRUD works on each table
 * 3. JSON fields serialize/deserialize correctly
 * 4. Unique constraints are enforced
 */

import { Sequelize } from 'sequelize';
import { v4 as uuidv4 } from 'uuid';

// We create a fresh Sequelize instance for each test suite
let sq: Sequelize;

// Dynamically import to control Sequelize singleton
jest.mock('../db/sequelize', () => {
  const actual = jest.requireActual('../db/sequelize');
  return {
    ...actual,
    getSequelize: () => sq,
    initSequelize: () => sq,
  };
});

jest.mock('../db/connect', () => ({
  connectDb: jest.fn(),
}));

import {
  SqlFileBlob,
  SqlUser, SqlWorkspace, SqlCollection,
  SqlFolder, SqlRequest, SqlEnvironment,
  SqlGlobalEnvironment, SqlHistory, SqlAuditLog,
  SqlSystemConfig, SqlSharedLink, initSqlModels,
} from '../db/sql-models';
import { writeWorkspaceMembers, readWorkspaceMembers } from '../db/workspaceMembersSync';

beforeAll(async () => {
  sq = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false });
  initSqlModels();
  await sq.sync({ force: true });
});

afterAll(async () => {
  await sq.close();
});

// ─────────────────────────────────────────────────────────────────────────────
// USERS
// ─────────────────────────────────────────────────────────────────────────────
describe('SqlUser table', () => {
  const userId = uuidv4();

  it('creates a user', async () => {
    const u = await SqlUser.create({
      id: userId,
      name: 'Alice',
      email: 'alice@example.com',
      passwordHash: '$2b$10$hashedvalue',
      authType: 'password',
      isSuperAdmin: false,
      status: 'active',
      settings: JSON.stringify({ saveHistory: true }),
      historyUsedBytes: 0,
      mustChangePassword: false,
    });
    expect(u.id).toBe(userId);
    expect(u.name).toBe('Alice');
    expect(u.email).toBe('alice@example.com');
  });

  it('finds user by pk', async () => {
    const u = await SqlUser.findByPk(userId);
    expect(u).not.toBeNull();
    expect(u!.email).toBe('alice@example.com');
  });

  it('finds user by email', async () => {
    const u = await SqlUser.findOne({ where: { email: 'alice@example.com' } });
    expect(u).not.toBeNull();
  });

  it('enforces unique email constraint', async () => {
    await expect(SqlUser.create({
      id: uuidv4(),
      name: 'Duplicate',
      email: 'alice@example.com', // duplicate
      passwordHash: null,
      authType: 'password',
      isSuperAdmin: false,
      status: 'active',
      settings: '{}',
      historyUsedBytes: 0,
      mustChangePassword: false,
    })).rejects.toThrow();
  });

  it('updates user', async () => {
    await SqlUser.update({ name: 'Alice Updated' }, { where: { id: userId } });
    const u = await SqlUser.findByPk(userId);
    expect(u!.name).toBe('Alice Updated');
  });

  it('stores settings as JSON string and reads back', async () => {
    const prefs = { saveHistory: true, historyClearOlderThanDays: 30 };
    await SqlUser.update({ settings: JSON.stringify(prefs) }, { where: { id: userId } });
    const u = await SqlUser.findByPk(userId);
    const parsed = JSON.parse(u!.settings);
    expect(parsed.saveHistory).toBe(true);
    expect(parsed.historyClearOlderThanDays).toBe(30);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// WORKSPACES
// ─────────────────────────────────────────────────────────────────────────────
describe('SqlWorkspace table', () => {
  const wsId = uuidv4();
  const ownerId = uuidv4();

  it('creates a workspace', async () => {
    const members = [{ userId: ownerId, role: 'owner', joinedAt: new Date() }];
    const w = await SqlWorkspace.create({
      id: wsId,
      name: 'Test Workspace',
      description: 'A workspace for testing',
      ownerId,
      isPublic: false,
    });
    expect(w.id).toBe(wsId);
    await writeWorkspaceMembers(wsId, members);
    expect(w.name).toBe('Test Workspace');
  });

  it('members are read from workspace_members', async () => {
    const members = (await readWorkspaceMembers([wsId])).get(wsId)!;
    expect(members).toHaveLength(1);
    expect(members[0].role).toBe('owner');
    expect(members[0].userId).toBe(ownerId);
  });

  it('lists workspaces', async () => {
    const all = await SqlWorkspace.findAll();
    expect(all.length).toBeGreaterThanOrEqual(1);
  });

  it('updates workspace name', async () => {
    await SqlWorkspace.update({ name: 'Renamed Workspace' }, { where: { id: wsId } });
    const w = await SqlWorkspace.findByPk(wsId);
    expect(w!.name).toBe('Renamed Workspace');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// COLLECTIONS
// ─────────────────────────────────────────────────────────────────────────────
describe('SqlCollection table', () => {
  const colId = uuidv4();
  const wsId = uuidv4();
  const userId = uuidv4();

  it('creates a collection', async () => {
    const c = await SqlCollection.create({
      id: colId, workspaceId: wsId, name: 'My API', description: '',
      variables: JSON.stringify([{ key: 'baseUrl', value: 'https://api.example.com', enabled: true }]),
      preRequestScript: '', testScript: '', order: 0, createdBy: userId,
    });
    expect(c.name).toBe('My API');
  });

  it('deserializes variables array', async () => {
    const c = await SqlCollection.findByPk(colId);
    const vars = JSON.parse(c!.variables);
    expect(vars[0].key).toBe('baseUrl');
  });

  it('finds by workspaceId', async () => {
    const cols = await SqlCollection.findAll({ where: { workspaceId: wsId } });
    expect(cols.length).toBe(1);
  });

  it('deletes collection', async () => {
    await SqlCollection.destroy({ where: { id: colId } });
    const c = await SqlCollection.findByPk(colId);
    expect(c).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// REQUESTS
// ─────────────────────────────────────────────────────────────────────────────
describe('SqlRequest table', () => {
  const reqId = uuidv4();
  const colId = uuidv4();
  const userId = uuidv4();

  const auth = { type: 'bearer', bearer: { token: 'mytoken123' } };
  const body = { mode: 'raw', raw: '{"key":"value"}', rawLanguage: 'json' };
  const headers = [{ key: 'Content-Type', value: 'application/json', enabled: true }];

  it('creates a request with nested JSON fields', async () => {
    const r = await SqlRequest.create({
      id: reqId, collectionId: colId, folderId: null,
      name: 'Create User', method: 'POST', url: 'https://api.example.com/users',
      params: '[]',
      headers: JSON.stringify(headers),
      auth: JSON.stringify(auth),
      body: JSON.stringify(body),
      preRequestScript: '', testScript: '', description: '', order: 0,
      comments: '[]', createdBy: userId,
    });
    expect(r.method).toBe('POST');
    expect(r.url).toBe('https://api.example.com/users');
  });

  it('auth field round-trips correctly', async () => {
    const r = await SqlRequest.findByPk(reqId);
    const parsed = JSON.parse(r!.auth);
    expect(parsed.type).toBe('bearer');
    expect(parsed.bearer.token).toBe('mytoken123');
  });

  it('body field round-trips correctly', async () => {
    const r = await SqlRequest.findByPk(reqId);
    const parsed = JSON.parse(r!.body);
    expect(parsed.mode).toBe('raw');
    expect(parsed.rawLanguage).toBe('json');
  });

  it('headers array round-trips correctly', async () => {
    const r = await SqlRequest.findByPk(reqId);
    const parsed = JSON.parse(r!.headers);
    expect(parsed[0].key).toBe('Content-Type');
  });

  it('finds requests by collectionId', async () => {
    const reqs = await SqlRequest.findAll({ where: { collectionId: colId } });
    expect(reqs.length).toBe(1);
  });

  it('updates request URL', async () => {
    await SqlRequest.update({ url: 'https://api.example.com/users/updated' }, { where: { id: reqId } });
    const r = await SqlRequest.findByPk(reqId);
    expect(r!.url).toContain('updated');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// ENVIRONMENTS
// ─────────────────────────────────────────────────────────────────────────────
describe('SqlEnvironment table', () => {
  const envId = uuidv4();
  const wsId = uuidv4();
  const userId = uuidv4();
  const vars = [
    { key: 'API_KEY', value: 'abc123', type: 'secret', enabled: true },
    { key: 'BASE_URL', value: 'https://api.dev.com', enabled: true },
  ];

  it('creates an environment', async () => {
    const e = await SqlEnvironment.create({
      id: envId, workspaceId: wsId, name: 'Development',
      variables: JSON.stringify(vars), createdBy: userId,
    });
    expect(e.name).toBe('Development');
  });

  it('variables array round-trips', async () => {
    const e = await SqlEnvironment.findByPk(envId);
    const parsed = JSON.parse(e!.variables);
    expect(parsed).toHaveLength(2);
    expect(parsed[0].key).toBe('API_KEY');
    expect(parsed[1].value).toBe('https://api.dev.com');
  });

  it('global environment upsert', async () => {
    const globalVars = [{ key: 'GLOBAL_TOKEN', value: 'tok', enabled: true }];
    await SqlGlobalEnvironment.upsert({
      id: uuidv4(), workspaceId: wsId,
      variables: JSON.stringify(globalVars), updatedAt: new Date(),
    });
    const g = await SqlGlobalEnvironment.findOne({ where: { workspaceId: wsId } });
    expect(g).not.toBeNull();
    const parsed = JSON.parse(g!.variables);
    expect(parsed[0].key).toBe('GLOBAL_TOKEN');
  });

  it('global environment unique workspaceId constraint (upsert updates)', async () => {
    // Second upsert with same workspaceId should update variables, not duplicate
    const newVars = [{ key: 'UPDATED', value: 'yes', enabled: true }];
    // Use findOrCreate + update (same as repository does)
    const [existing] = await SqlGlobalEnvironment.findOrCreate({
      where: { workspaceId: wsId },
      defaults: { id: uuidv4(), workspaceId: wsId, variables: JSON.stringify(newVars) } as any,
    });
    await existing.update({ variables: JSON.stringify(newVars) });
    const all = await SqlGlobalEnvironment.findAll({ where: { workspaceId: wsId } });
    expect(all.length).toBe(1); // Still only one row
    const parsed = JSON.parse(all[0].variables);
    expect(parsed[0].key).toBe('UPDATED');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// HISTORY
// ─────────────────────────────────────────────────────────────────────────────
describe('SqlHistory table', () => {
  const userId = uuidv4();
  const wsId = uuidv4();

  it('creates history entries', async () => {
    await SqlHistory.create({
      id: uuidv4(), userId, workspaceId: wsId,
      method: 'GET', url: 'https://api.example.com/users',
      statusCode: 200, duration: 123,
      requestData: JSON.stringify({ headers: [] }),
      responseData: JSON.stringify({ body: '{"users":[]}', statusCode: 200 }),
    });
    await SqlHistory.create({
      id: uuidv4(), userId, workspaceId: wsId,
      method: 'POST', url: 'https://api.example.com/users',
      statusCode: 201, duration: 456,
      requestData: '{}', responseData: '{}',
    });
    const entries = await SqlHistory.findAll({ where: { userId, workspaceId: wsId } });
    expect(entries.length).toBe(2);
  });

  it('sorts history by createdAt DESC', async () => {
    const entries = await SqlHistory.findAll({
      where: { userId, workspaceId: wsId },
      order: [['createdAt', 'DESC']],
    });
    expect(entries[0].method).toBeTruthy();
  });

  it('responseData round-trips', async () => {
    const entry = await SqlHistory.findOne({ where: { method: 'GET', userId } });
    const parsed = JSON.parse(entry!.responseData);
    expect(parsed.statusCode).toBe(200);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// AUDIT LOGS
// ─────────────────────────────────────────────────────────────────────────────
describe('SqlAuditLog table', () => {
  const userId = uuidv4();

  it('creates audit log entries', async () => {
    await SqlAuditLog.create({
      id: uuidv4(), userId,
      action: 'CREATE', targetType: 'collection', targetId: uuidv4(),
      details: JSON.stringify({ collectionName: 'My API' }),
    });
    const logs = await SqlAuditLog.findAll({ where: { userId } });
    expect(logs.length).toBe(1);
    expect(logs[0].action).toBe('CREATE');
  });

  it('details round-trips', async () => {
    const log = await SqlAuditLog.findOne({ where: { userId } });
    const details = JSON.parse(log!.details!);
    expect(details.collectionName).toBe('My API');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// SYSTEM CONFIG
// ─────────────────────────────────────────────────────────────────────────────
describe('SqlSystemConfig table', () => {
  it('creates system config', async () => {
    const c = await SqlSystemConfig.create({
      id: uuidv4(),
      auth: JSON.stringify({ mode: 'login' }),
      history: JSON.stringify({ maxRequestBodyKB: 100 }),
      proxy: JSON.stringify({ enabled: false }),
      updatedAt: new Date(),
    });
    expect(c.auth).toContain('login');
    expect(c.history).toContain('maxRequestBodyKB');
  });

  it('updates system config', async () => {
    const existing = await SqlSystemConfig.findOne();
    await SqlSystemConfig.update({ auth: JSON.stringify({ mode: 'header' }) }, { where: { id: existing!.id } });
    const updated = await SqlSystemConfig.findOne();
    expect(updated!.auth).toContain('header');
  });

  it('history stores JSON correctly', async () => {
    const historyData = { maxRequestBodyKB: 999 };
    const existing = await SqlSystemConfig.findOne();
    await SqlSystemConfig.update({ history: JSON.stringify(historyData) }, { where: { id: existing!.id } });
    const updated = await SqlSystemConfig.findOne();
    const parsed = JSON.parse(updated!.history!);
    expect(parsed.maxRequestBodyKB).toBe(999);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// SHARED LINKS
// ─────────────────────────────────────────────────────────────────────────────
describe('SqlSharedLink table', () => {
  const colId = uuidv4();
  const workspaceId = uuidv4();
  const userId = uuidv4();

  it('creates a shared link', async () => {
    const token = 'tok_abc123unique';
    const link = await SqlSharedLink.create({
      id: uuidv4(), shortId: 'shortabc123', collectionId: colId, workspaceId, token,
      createdBy: userId, expiresAt: null,
    });
    expect(link.token).toBe(token);
  });

  it('finds link by token', async () => {
    const link = await SqlSharedLink.findOne({ where: { token: 'tok_abc123unique' } });
    expect(link).not.toBeNull();
    expect(link!.collectionId).toBe(colId);
  });

  it('finds link by shortId', async () => {
    const link = await SqlSharedLink.findOne({ where: { shortId: 'shortabc123' } });
    expect(link).not.toBeNull();
    expect(link!.workspaceId).toBe(workspaceId);
  });

  it('enforces unique token constraint', async () => {
    await expect(SqlSharedLink.create({
      id: uuidv4(), shortId: 'shortdef456', collectionId: colId, workspaceId,
      token: 'tok_abc123unique', // duplicate
      createdBy: userId, expiresAt: null,
    })).rejects.toThrow();
  });

  it('enforces unique shortId constraint', async () => {
    await expect(SqlSharedLink.create({
      id: uuidv4(), shortId: 'shortabc123', // duplicate
      collectionId: colId, workspaceId,
      token: 'tok_xyz999unique',
      createdBy: userId, expiresAt: null,
    })).rejects.toThrow();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// FOLDERS
// ─────────────────────────────────────────────────────────────────────────────
describe('SqlFolder table', () => {
  const folderId = uuidv4();
  const colId = uuidv4();

  it('creates a folder', async () => {
    const f = await SqlFolder.create({
      id: folderId, collectionId: colId, parentFolderId: null,
      name: 'Auth', description: 'Auth endpoints',
      preRequestScript: '', testScript: '', order: 0,
    });
    expect(f.name).toBe('Auth');
    expect(f.parentFolderId).toBeNull();
  });

  it('creates nested folder', async () => {
    const nested = await SqlFolder.create({
      id: uuidv4(), collectionId: colId, parentFolderId: folderId,
      name: 'OAuth', description: '',
      preRequestScript: '', testScript: '', order: 1,
    });
    expect(nested.parentFolderId).toBe(folderId);
  });

  it('finds folders by collectionId ordered by order', async () => {
    const folders = await SqlFolder.findAll({
      where: { collectionId: colId },
      order: [['order', 'ASC']],
    });
    expect(folders.length).toBe(2);
    expect(folders[0].name).toBe('Auth');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// INDEXES — startup path (sync + migrations) must leave one copy of each index
// ─────────────────────────────────────────────────────────────────────────────
describe('startup indexes (SCALE-6)', () => {
  const os = require('os');
  const path = require('path');
  const fs = require('fs');
  let prev: Sequelize;
  let file: string;

  async function duplicates(): Promise<string[]> {
    const qi = sq.getQueryInterface();
    const tables = (await qi.showAllTables()).map((t: any) => (typeof t === 'string' ? t : t.tableName));
    const dups: string[] = [];
    for (const t of tables) {
      const seen = new Map<string, string>();      for (const ix of (await qi.showIndex(t)) as any[]) {
        const cols = (ix.fields ?? []).map((f: any) => f.attribute).join(',');
        const key = `${ix.unique ? 'U' : ''}:${cols}`;
        if (!cols) continue;
        if (seen.has(key)) dups.push(`${t}(${cols}): ${seen.get(key)} + ${ix.name}`);
        else seen.set(key, ix.name);
      }
    }
    return dups;
  }

  beforeAll(async () => {
    prev = sq;
    file = path.join(os.tmpdir(), `reqspace-idx-${process.pid}-${Date.now()}.sqlite`);
    sq = new Sequelize({ dialect: 'sqlite', storage: file, logging: false });
    const { connectDb } = jest.requireActual('../db/connect.ts');
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'info').mockImplementation(() => {});
    await connectDb({ type: 'sqlite', storagePath: file } as any);
  }, 30_000);

  afterAll(async () => {
    (console.log as any).mockRestore?.();
    (console.info as any).mockRestore?.();
    await sq.close();
    sq = prev;
    for (const f of [file, `${file}-wal`, `${file}-shm`]) fs.rmSync(f, { force: true });
  });

  it('has no table with two indexes on identical columns after startup', async () => {
    expect(await duplicates()).toEqual([]);
  });

  it('running startup again (migrations twice) is safe and stays duplicate-free', async () => {
    const { connectDb } = jest.requireActual('../db/connect.ts');
    await connectDb({ type: 'sqlite', storagePath: file } as any);
    expect(await duplicates()).toEqual([]);
  }, 30_000);

  it('starts again once files are attached (FILE-BOOT)', async () => {
    const { connectDb } = jest.requireActual('../db/connect.ts');
    // Two files in one workspace and the same file in two: unique only as a pair.
    for (const [ws, sha] of [['w1', 'a'], ['w1', 'b'], ['w2', 'a']]) {
      await SqlFileBlob.create({ id: uuidv4(), workspaceId: ws, sha256: sha.repeat(64), sizeBytes: 1, contentType: 'text/plain', createdBy: 'u' });
    }
    await connectDb({ type: 'sqlite', storagePath: file } as any);
    expect(await SqlFileBlob.count()).toBe(3);
  }, 30_000);

  it('a second start keeps pair-unique indexes as pairs, and repairs a database already damaged (ALTER-UNIQUE)', async () => {
    const { connectDb } = jest.requireActual('../db/connect.ts');
    const { SqlForkItemHash, SqlLocalVariable, SqlWorkspaceInvite } = require('../db/sql-models');
    const singles = async () => {
      const out: string[] = [];
      for (const t of ['fork_item_hashes', 'local_variables', 'workspace_invites']) {
        for (const ix of (await sq.getQueryInterface().showIndex(t)) as any[]) {
          if (ix.unique && !ix.primary && ix.fields.length === 1 && ix.fields[0].attribute !== 'id') out.push(`${t}.${ix.fields[0].attribute}`);
        }
      }
      return out;
    };
    const hash = (forkId: string, sourceItemId: string) => SqlForkItemHash.create({ id: uuidv4(), forkId, itemType: 'request', itemId: uuidv4(), sourceItemId, baseHash: 'h' });
    await hash('f1', 's1');
    await connectDb({ type: 'sqlite', storagePath: file } as any);
    expect(await singles()).toEqual([]);

    // What the old `alter` left behind: every column of the pair unique on its own.
    await sq.query('CREATE UNIQUE INDEX damaged_forkId ON fork_item_hashes (forkId)');
    const [[{ sql }]] = (await sq.query("SELECT sql FROM sqlite_master WHERE name = 'local_variables'")) as any;
    await sq.query('DROP TABLE local_variables');
    await sq.query(sql.replace(/`userId`([^,]*)/, '`userId`$1 UNIQUE'));
    await SqlLocalVariable.create({ id: uuidv4(), workspaceId: 'w1', userId: 'u1', variables: '[]' });

    await connectDb({ type: 'sqlite', storagePath: file } as any);
    expect(await singles()).toEqual([]);
    await hash('f1', 's2');
    await SqlLocalVariable.create({ id: uuidv4(), workspaceId: 'w2', userId: 'u1', variables: '[]' });
    expect(await SqlForkItemHash.count()).toBe(2);
    expect(await SqlLocalVariable.count()).toBe(2);
    expect(await SqlWorkspaceInvite.count()).toBe(0);
  }, 30_000);

  it('migration 048 adds the collection columns to invite links that lack them, and is idempotent', async () => {
    const qi = sq.getQueryInterface();
    const mig = require('../db/migrations/048-invite-link-collection');
    for (const c of ['collectionId', 'access']) if ((await qi.describeTable('workspace_invite_links'))[c]) await qi.removeColumn('workspace_invite_links', c);
    await mig.up({ context: qi });
    await mig.up({ context: qi });
    expect(Object.keys(await qi.describeTable('workspace_invite_links'))).toEqual(expect.arrayContaining(['collectionId', 'access', 'tokenHash']));
    expect(Object.keys(await qi.describeTable('workspace_invite_mails'))).toEqual(expect.arrayContaining(['inviteId', 'email', 'tokenHash', 'expiresAt', 'usedAt']));
  });

  it('migration 031 adds the share-link variable columns to a table that lacks them, and is idempotent', async () => {
    const qi = sq.getQueryInterface();
    const mig = require('../db/migrations/031-share-link-variables');
    await mig.down({ context: qi });
    const bare = Object.keys(await qi.describeTable('shared_links'));
    for (const c of ['variables', 'envMode', 'label', 'accessCount', 'lastAccessedAt']) expect(bare).not.toContain(c);
    await mig.up({ context: qi });
    await mig.up({ context: qi }); // second run on a migrated table is a no-op
    const cols = await qi.describeTable('shared_links');
    for (const c of ['variables', 'envMode', 'sourceEnvironmentId', 'sourceEnvironmentName', 'label', 'accessCount', 'lastAccessedAt']) expect(Object.keys(cols)).toContain(c);
    const names = ((await qi.showIndex('shared_links')) as any[]).map((i) => i.name);
    expect(names).toEqual(expect.arrayContaining(['idx_shared_links_created_by', 'idx_shared_links_expires']));
  });

  it('migration 028 drops legacy duplicates, keeps one copy and constraints, and is idempotent', async () => {
    const qi = sq.getQueryInterface();
    await qi.addIndex('requests', ['collectionId'], { name: 'idx_requests_collection' });
    await qi.addIndex('shared_links', ['shortId'], { name: 'idx_shared_links_shortid', unique: true });
    expect((await duplicates()).length).toBe(2);
    const mig = require('../db/migrations/028-drop-duplicate-indexes');
    await mig.up({ context: qi });
    await mig.up({ context: qi });
    expect(await duplicates()).toEqual([]);
    const names = ((await qi.showIndex('requests')) as any[]).map((i) => i.name);
    expect(names).toContain('requests_collection_id');
    const links = ((await qi.showIndex('shared_links')) as any[]).filter((i) => i.unique && i.fields[0].attribute === 'shortId');
    expect(links.length).toBe(1);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// MYSQL-BODY-TEXT: MySQL TEXT stops at 64 KB
// ─────────────────────────────────────────────────────────────────────────────
describe('columns holding user content are LONGTEXT on MySQL', () => {
  const WIDE: Record<string, string[]> = {
    requests: ['url', 'params', 'headers', 'auth', 'body', 'settings', 'preRequestScript', 'testScript', 'description', 'comments'],
    history: ['url', 'requestData', 'responseData'],
    collections: ['description', 'variables', 'auth', 'preRequestScript', 'testScript'],
    folders: ['description', 'auth', 'preRequestScript', 'testScript'],
    workspaces: ['description'],
    environments: ['variables'],
    global_environments: ['variables'],
    local_variables: ['variables'],
    user_profile_variables: ['variables'],
    shared_links: ['variables'],
    users: ['clientCertificates'],
    request_snapshots: ['description'],
  };

  it('a new MySQL database gets LONGTEXT, with no DEFAULT (MySQL rejects one there)', () => {
    const sqlite = sq;
    sq = new Sequelize('x', 'x', 'x', { dialect: 'mysql', logging: false });
    try {
      initSqlModels();
      const generator = (sq.getQueryInterface() as any).queryGenerator;
      for (const [table, columns] of Object.entries(WIDE)) {
        const model = Object.values(sq.models).find((m) => m.getTableName() === table)!;
        const sql = generator.attributesToSQL(model.getAttributes(), { context: 'createTable' });
        for (const column of columns) {
          expect(`${table}.${column} ${sql[column]}`).toContain(`${column} LONGTEXT`);
          expect(`${table}.${column} ${sql[column]}`).not.toContain('DEFAULT');
        }
      }
    } finally {
      sq = sqlite;
      initSqlModels();
    }
  });

  it('migration 037 widens an existing MySQL database, keeping NOT NULL, and does nothing elsewhere', async () => {
    const { up } = require('../db/migrations/037-longtext-user-content');
    const run = async (dialect: string, type: string) => {
      const queries: string[] = [];
      await up({
        context: {
          sequelize: { getDialect: () => dialect, query: async (q: string) => { queries.push(q); } },
          describeTable: async (t: string) => Object.fromEntries(WIDE[t].map((c) => [c, { type, allowNull: c !== 'body' }])),
        },
      });
      return queries;
    };
    const mysql = await run('mysql', 'TEXT');
    expect(mysql).toHaveLength(Object.keys(WIDE).length); // one ALTER (one table rebuild) per table
    for (const [table, columns] of Object.entries(WIDE)) {
      const alter = mysql.find((q) => q.startsWith(`ALTER TABLE \`${table}\` `))!;
      for (const c of columns) expect(alter).toContain(`MODIFY \`${c}\` LONGTEXT ${c === 'body' ? 'NOT NULL' : 'NULL'}`);
    }
    expect(await run('mysql', 'LONGTEXT')).toEqual([]);
    for (const dialect of ['sqlite', 'postgres', 'mssql']) expect(await run(dialect, 'TEXT')).toEqual([]);
  });

  it.each(['044-collections-no-listed', '045-recycle-bin-collections-only'])('migration %s quotes columns the way MySQL needs', async (name) => {
    const queries: string[] = [];
    const query = async (q: string) => { queries.push(q); return q.startsWith('SELECT') ? [{ id: 'x', ownerId: 'o' }] : []; };
    await require(`../db/migrations/${name}`).up({ context: { quoteIdentifier: (n: string) => `\`${n}\``, bulkInsert: async () => {}, sequelize: { query } } });
    expect(queries.length).toBeGreaterThan(1);
    expect(queries.join('\n')).not.toContain('"');
  });

  // A new MySQL database: sync() made the table and its index, CREATE TABLE IF NOT EXISTS passes and only the index fails.
  it.each(['023-workspace-invite-links', '025-access-tokens'])('migration %s passes on a new MySQL database', async (name) => {
    const addIndex = jest.fn(async () => { throw new Error("Duplicate key name 'x'"); });
    await require(`../db/migrations/${name}`).up({ context: { createTable: async () => {}, addIndex } });
    expect(addIndex).toHaveBeenCalled();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// DB-MSSQL: what SQL Server words differently (the whole server runs on a real one in the Test workflow)
// ─────────────────────────────────────────────────────────────────────────────
describe('SQL Server', () => {
  const { createLockTable, selectFirst, textLength } = require('../db/dialect');
  const { initSequelize } = jest.requireActual('../db/sequelize');
  let ms: any;
  beforeAll(() => { ms = initSequelize({ type: 'mssql', connectionString: 'mssql://sa:x@127.0.0.1:1/none' }); });

  it('creates the lock table, limits and measures text without LIMIT, IF NOT EXISTS or LENGTH', async () => {
    const queries: string[] = [];
    await createLockTable({ getDialect: () => 'mssql', query: async (q: string) => { queries.push(q); } }, 'locks');
    expect(queries[0]).toMatch(/^IF OBJECT_ID\(N'locks', N'U'\) IS NULL CREATE TABLE locks /);
    expect(selectFirst(ms, 10, 'id FROM users')).toBe('SELECT TOP (10) id FROM users');
    expect(selectFirst(sq, 10, 'id FROM users')).toBe('SELECT id FROM users LIMIT 10');
    expect(textLength(ms, '[url]')).toBe('DATALENGTH([url]) / 2');
  });

  it('takes a connection string that starts with sqlserver://', () => {
    const alias = initSequelize({ type: 'mssql', connectionString: 'sqlserver://sa:x@db.test:1444/reqspace' });
    expect([alias.getDialect(), alias.config.host, String(alias.config.port), alias.config.database]).toEqual(['mssql', 'db.test', '1444', 'reqspace']);
  });

  it('a migration that adds a column which is already there is a no-op', async () => {
    const qi = ms.getQueryInterface();
    const describeTable = jest.spyOn(qi, 'describeTable').mockResolvedValue({ roles: {} });
    const query = jest.spyOn(ms, 'query').mockResolvedValue([]);
    try {
      await qi.addColumn('collections', 'roles', { type: 'TEXT' });
      expect(query).not.toHaveBeenCalled();
      await qi.addColumn('collections', 'other', { type: 'TEXT' });
      expect(query).toHaveBeenCalledTimes(1);
    } finally { describeTable.mockRestore(); query.mockRestore(); }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// MIGRATION-039: requests has no workspaceId column on a DB synced from the model
// ─────────────────────────────────────────────────────────────────────────────
describe('migration 039 script hosts prefill', () => {
  it('pre-fills hosts through the request collection when requests has no workspaceId column', async () => {
    const { SqlWorkspaceScriptHost } = require('../db/sql-models');
    expect(Object.keys(await sq.getQueryInterface().describeTable('requests'))).not.toContain('workspaceId');
    const ws = uuidv4();
    const col = await SqlCollection.create({ id: uuidv4(), name: 'm039', workspaceId: ws, createdBy: uuidv4() });
    await SqlRequest.create({ id: uuidv4(), collectionId: col.id, name: 'r', url: 'https://api.example.com/x', createdBy: uuidv4() });
    jest.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await require('../db/migrations/039-script-hosts-prefill').up({ context: sq.getQueryInterface() });
    } finally { (console.log as any).mockRestore?.(); }
    const hosts = (await SqlWorkspaceScriptHost.findAll({ where: { workspaceId: ws }, raw: true })).map((h: any) => h.host);
    expect(hosts).toEqual(['api.example.com']);
  });
});

describe('migration 045 recycle bin collections only', () => {
  it('purges every folder and request entry (also those of a binned collection), and keeps the collection entry with its items', async () => {
    const { SqlCollection, SqlTrashEntry, SqlTrashItem, SqlFileRef } = require('../db/sql-models');
    const ws = uuidv4();
    const live = await SqlCollection.create({ id: uuidv4(), name: 'm045 live', workspaceId: ws, createdBy: uuidv4() });
    const binned = uuidv4();
    const base = { workspaceId: ws, name: 'm045', location: '', requestCount: 0, deletedBy: uuidv4(), deletedAt: new Date() };
    const entry = (id: string, itemType: string, itemId: string, collectionId: string) => SqlTrashEntry.create({ ...base, id, itemType, itemId, collectionId });
    await entry('m045-collection', 'collection', binned, binned);
    await entry('m045-inbin', 'request', uuidv4(), binned);
    await entry('m045-folder', 'folder', uuidv4(), live.id);
    await entry('m045-request', 'request', uuidv4(), live.id);
    await SqlTrashItem.create({ entryId: 'm045-folder', kind: 'folder', payload: '{}' });
    await SqlTrashItem.create({ entryId: 'm045-inbin', kind: 'request', payload: '{}' });
    await SqlTrashItem.create({ entryId: 'm045-collection', kind: 'request', payload: '{}' });
    const sha256 = 'a'.repeat(64);
    await SqlFileRef.create({ workspaceId: ws, sha256, ownerType: 'trash', ownerId: 'm045-request' });
    await SqlFileRef.create({ workspaceId: ws, sha256, ownerType: 'trash', ownerId: 'm045-inbin' });
    jest.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await require('../db/migrations/045-recycle-bin-collections-only').up({ context: sq.getQueryInterface() });
    } finally { (console.log as any).mockRestore?.(); }
    const left = (await SqlTrashEntry.findAll({ where: { workspaceId: ws }, raw: true })).map((e: any) => e.id).sort();
    expect(left).toEqual(['m045-collection']);
    expect(await SqlTrashItem.count({ where: { entryId: 'm045-inbin' } })).toBe(0);
    expect(await SqlTrashItem.count({ where: { entryId: 'm045-collection' } })).toBe(1);
    expect(await SqlTrashItem.count({ where: { entryId: 'm045-folder' } })).toBe(0);
    expect(await SqlFileRef.count({ where: { ownerType: 'trash', ownerId: 'm045-request' } })).toBe(0);
    expect(await SqlFileRef.count({ where: { ownerType: 'trash', ownerId: 'm045-inbin' } })).toBe(0);
  });

  it('migration 047: an account of the old open sign-up that has signed in with SSO is proven, the others are not', async () => {
    const { SqlUser, SqlAuditLog } = require('../db/sql-models');
    const make = async (selfRegistered: boolean, log?: { action: string; details: string | null }) => {
      const u = await SqlUser.create({ name: 'm047', email: `m047-${uuidv4()}@example.com`, passwordHash: 'h', selfRegistered });
      if (log) await SqlAuditLog.create({ id: uuidv4(), userId: u.id, ...log });
      return u.id;
    };
    const sso = await make(true, { action: 'auth.login', details: JSON.stringify({ method: 'custom' }) });
    const byPassword = await make(true, { action: 'auth.login', details: null });
    const byMail = await make(true, { action: 'user.register', details: JSON.stringify({ method: 'google' }) });
    const never = await make(true);
    jest.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await require('../db/migrations/047-sso-proven-self-registered').up({ context: sq.getQueryInterface() });
    } finally { (console.log as any).mockRestore?.(); }
    const flags = [];
    for (const id of [sso, byPassword, byMail, never]) flags.push(!!(await SqlUser.findByPk(id)).selfRegistered);
    expect(flags).toEqual([false, true, true, true]);
    expect((await SqlUser.findByPk(sso)).passwordHash).toBe('h');
  });
});
