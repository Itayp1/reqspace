import { Sequelize } from 'sequelize';

let sq: Sequelize;

// Mock the sequelize singleton so the repositories and sealing helpers get the test instance
jest.mock('../db/sequelize', () => {
  const actual = jest.requireActual('../db/sequelize');
  return { ...actual, getSequelize: () => sq, initSequelize: () => sq };
});

import { initSqlModels, SqlHistory, SqlSystemConfig } from '../db/sql-models';
import { SystemConfigRepository } from '../repositories/SystemConfigRepository';
import { systemConfigCache } from '../utils/cache';
import { sealSystemConfig, sealPendingSecrets, secretsStatus, resealAllSecrets, sealPendingSecretsAtBoot } from '../utils/sealAtRest';

const KEY_A = '0123456789abcdef'.repeat(4);
const KEY_B = 'fedcba9876543210'.repeat(4);
const ORIGINAL_KEY = process.env.CERT_ENCRYPTION_KEY;

beforeAll(async () => {
  sq = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false });
  initSqlModels();
  await sq.sync({ force: true });
  await SystemConfigRepository.ensure();
});

afterAll(async () => {
  if (ORIGINAL_KEY === undefined) delete process.env.CERT_ENCRYPTION_KEY;
  else process.env.CERT_ENCRYPTION_KEY = ORIGINAL_KEY;
  await sq.close();
});

async function storePlaintextSecret(value: string) {
  const row = await SqlSystemConfig.findOne();
  const auth = JSON.parse(row!.auth);
  auth.githubOAuth = { ...auth.githubOAuth, clientSecret: value };
  row!.auth = JSON.stringify(auth);
  await row!.save();
  systemConfigCache.delete('global');
}

async function rawSecret(): Promise<string> {
  const row = await SqlSystemConfig.findOne();
  return JSON.parse(row!.auth).githubOAuth.clientSecret;
}

describe('sealing stored credentials', () => {
  it('does nothing without a key', async () => {
    delete process.env.CERT_ENCRYPTION_KEY;
    await storePlaintextSecret('plain-secret');
    await sealSystemConfig(sq.getQueryInterface());
    expect(await rawSecret()).toBe('plain-secret');
  });

  it('seals plaintext once a key exists, and the value still reads back', async () => {
    process.env.CERT_ENCRYPTION_KEY = KEY_A;
    await storePlaintextSecret('plain-secret');
    await sealPendingSecrets();
    expect((await rawSecret()).startsWith('v1.gcm.')).toBe(true);
    systemConfigCache.delete('global');
    const cfg = await SystemConfigRepository.getConfig();
    expect(cfg!.auth.githubOAuth!.clientSecret).toBe('plain-secret');
  });

  it('a wrong key leaves the stored ciphertext untouched instead of blanking it', async () => {
    process.env.CERT_ENCRYPTION_KEY = KEY_A;
    await storePlaintextSecret('plain-secret');
    await sealPendingSecrets();
    const sealed = await rawSecret();

    process.env.CERT_ENCRYPTION_KEY = KEY_B;
    await sealPendingSecrets();
    await sealPendingSecrets();
    expect(await rawSecret()).toBe(sealed);

    // And the right key still recovers it.
    process.env.CERT_ENCRYPTION_KEY = KEY_A;
    systemConfigCache.delete('global');
    const cfg = await SystemConfigRepository.getConfig();
    expect(cfg!.auth.githubOAuth!.clientSecret).toBe('plain-secret');
  });
});

describe('sealing secrets inside JSON columns', () => {
  const { SqlEnvironment, SqlRequest, SqlUser } = require('../db/sql-models');
  const rawCol = async (table: string, col: string, id: string): Promise<string> => {
    const [rows] = await sq.query(`SELECT ${col} AS v FROM ${table} WHERE id = :id`, { replacements: { id } });
    return (rows as any[])[0].v;
  };
  const vars = JSON.stringify([
    { key: 'host', value: 'example.com', type: 'default' },
    { key: 'token', value: 'tok-123', initialValue: 'tok-123', currentValue: 'tok-123', type: 'secret' },
    { key: 'pw', value: 'pw-456', isSecret: true },
  ]);

  beforeEach(() => { process.env.CERT_ENCRYPTION_KEY = KEY_A; delete process.env.CERT_ENCRYPTION_KEY_PREVIOUS; });
  afterAll(() => { delete process.env.CERT_ENCRYPTION_KEY_PREVIOUS; });

  it('stores secret variables sealed, leaves the others readable, and reads back plaintext', async () => {
    const env = await SqlEnvironment.create({ workspaceId: 'w1', name: 'e', variables: vars, createdBy: 'u1' });
    const stored = JSON.parse(await rawCol('environments', 'variables', env.id));
    expect(stored[0].value).toBe('example.com');
    expect(stored[1].value.startsWith('v1.gcm.')).toBe(true);
    expect(stored[2].value.startsWith('v1.gcm.')).toBe(true);
    expect(JSON.stringify(stored)).not.toContain('tok-123');
    expect(stored[1].initialValue.startsWith('v1.gcm.')).toBe(true);

    const read = await SqlEnvironment.findByPk(env.id);
    expect(JSON.parse(read.variables)[1].value).toBe('tok-123');
    expect(JSON.parse(read.variables)[1].currentValue).toBe('tok-123');
    expect(JSON.parse(read.toJSON().variables)[2].value).toBe('pw-456');
  });

  it('seals the secret fields of an auth block', async () => {
    const auth = { type: 'basic', basic: { username: 'bob', password: 'hunter2' } };
    const req = await SqlRequest.create({ collectionId: 'c1', name: 'r', method: 'GET', auth: JSON.stringify(auth), createdBy: 'u1' });
    const stored = JSON.parse(await rawCol('requests', 'auth', req.id));
    expect(stored.basic.username).toBe('bob');
    expect(stored.basic.password.startsWith('v1.gcm.')).toBe(true);
    expect(JSON.parse((await SqlRequest.findByPk(req.id)).auth).basic.password).toBe('hunter2');
  });

  it('seals every non-empty value of a share link, not only secret-typed ones, and counts it in the status', async () => {
    const { SqlSharedLink } = require('../db/sql-models');
    const items = [
      { key: 'baseUrl', value: 'https://qa.internal.example', secret: false, origin: 'environment' },
      { key: 'phone', value: null, secret: false, origin: 'custom' },
      { key: 'apiKey', value: 'LINK-SECRET-1', secret: true, origin: 'environment' },
    ];
    const before = await secretsStatus();
    const link = await SqlSharedLink.create({
      shortId: `sealed${Date.now()}`.padEnd(20, 'x').slice(0, 20), collectionId: 'c1', workspaceId: 'w1', token: `t${Date.now()}`,
      createdBy: 'u1', expiresAt: null, variables: JSON.stringify(items),
    });
    const raw = await rawCol('shared_links', 'variables', link.id);
    expect(raw).not.toMatch(/qa\.internal|LINK-SECRET-1/);
    const stored = JSON.parse(raw);
    expect(stored[0].value.startsWith('v1.gcm.')).toBe(true);
    expect(stored[1].value).toBeNull();
    expect(stored[2].value.startsWith('v1.gcm.')).toBe(true);
    expect(JSON.parse((await SqlSharedLink.findByPk(link.id)).variables)).toEqual(items);
    expect((await secretsStatus()).current).toBe(before.current + 2);
  });

  it('seals the personal proxy password', async () => {
    const user = await SqlUser.create({ name: 'p', email: `p${Date.now()}@x.com`, settings: JSON.stringify({ proxyUsername: 'u', proxyPassword: 'proxy-pw' }) });
    const stored = JSON.parse(await rawCol('users', 'settings', user.id));
    expect(stored.proxyUsername).toBe('u');
    expect(stored.proxyPassword.startsWith('v1.gcm.')).toBe(true);
    expect(JSON.parse((await SqlUser.findByPk(user.id)).settings).proxyPassword).toBe('proxy-pw');
  });

  it('seals the connection-tab secrets inside request settings (RT-M4)', async () => {
    const settings = { timeout: 5, connection: { kind: 'websocket', url: 'wss://x.test', secrets: { wsToken: 'WS-TOKEN', kafkaPassword: 'KAFKA-PW', kafkaKey: 'PRIVATE-KEY' } } };
    const req = await SqlRequest.create({ collectionId: 'c1', name: 'ws', method: 'GET', settings: JSON.stringify(settings), createdBy: 'u1' });
    const raw = await rawCol('requests', 'settings', req.id);
    const stored = JSON.parse(raw);
    expect(stored.connection.url).toBe('wss://x.test');
    for (const k of ['wsToken', 'kafkaPassword', 'kafkaKey']) expect(stored.connection.secrets[k].startsWith('v1.gcm.')).toBe(true);
    expect(raw).not.toMatch(/WS-TOKEN|KAFKA-PW|PRIVATE-KEY/);
    expect(JSON.parse((await SqlRequest.findByPk(req.id)).settings)).toEqual(settings);
  });

  it('migration 030 seals legacy connection secrets and is idempotent (RT-M4)', async () => {
    const { up } = require('../db/migrations/030-seal-connection-secrets');
    const req = await SqlRequest.create({ collectionId: 'c1', name: 'legacy-ws', method: 'GET', settings: '{}', createdBy: 'u1' });
    await sq.query('UPDATE requests SET settings = :v WHERE id = :id', { replacements: { v: JSON.stringify({ connection: { secrets: { wsToken: 'LEGACY-TOKEN' } } }), id: req.id } });
    await up({ context: sq.getQueryInterface() });
    const once = await rawCol('requests', 'settings', req.id);
    expect(JSON.parse(once).connection.secrets.wsToken.startsWith('v1.gcm.')).toBe(true);
    await up({ context: sq.getQueryInterface() });
    expect(await rawCol('requests', 'settings', req.id)).toBe(once);
    expect(JSON.parse((await SqlRequest.findByPk(req.id)).settings).connection.secrets.wsToken).toBe('LEGACY-TOKEN');
  });

  it('[MIG-030-OLD-SCHEMA] migration 030 runs on a database whose shared_links has no variables column yet (031 adds it)', async () => {
    const { up } = require('../db/migrations/030-seal-connection-secrets');
    const req = await SqlRequest.create({ collectionId: 'c1', name: 'old-schema-ws', method: 'GET', settings: '{}', createdBy: 'u1' });
    await sq.query('UPDATE requests SET settings = :v WHERE id = :id', { replacements: { v: JSON.stringify({ connection: { secrets: { wsToken: 'OLD-SCHEMA-TOKEN' } } }), id: req.id } });
    await sq.query('ALTER TABLE shared_links DROP COLUMN variables');
    try {
      await expect(up({ context: sq.getQueryInterface() })).resolves.not.toThrow();
      expect(JSON.parse(await rawCol('requests', 'settings', req.id)).connection.secrets.wsToken.startsWith('v1.gcm.')).toBe(true);
    } finally {
      await sq.query('ALTER TABLE shared_links ADD COLUMN variables TEXT');
    }
  });

  it('the boot pass seals plaintext left by older versions', async () => {
    const env = await SqlEnvironment.create({ workspaceId: 'w1', name: 'legacy', variables: '[]', createdBy: 'u1' });
    await sq.query('UPDATE environments SET variables = :v WHERE id = :id', { replacements: { v: vars, id: env.id } });
    await sealPendingSecrets();
    expect(JSON.parse(await rawCol('environments', 'variables', env.id))[1].value.startsWith('v1.gcm.')).toBe(true);
    expect(JSON.parse((await SqlEnvironment.findByPk(env.id)).variables)[1].value).toBe('tok-123');
  });

  it('rotation: values sealed with the old key still read, and the boot pass re-seals them with the new key', async () => {
    const env = await SqlEnvironment.create({ workspaceId: 'w1', name: 'rot', variables: vars, createdBy: 'u1' });
    process.env.CERT_ENCRYPTION_KEY = KEY_B;
    // Without the old key listed they cannot be opened, and are left alone rather than blanked.
    const before = await rawCol('environments', 'variables', env.id);
    await sealPendingSecrets();
    expect(await rawCol('environments', 'variables', env.id)).toBe(before);

    process.env.CERT_ENCRYPTION_KEY_PREVIOUS = KEY_A;
    expect(JSON.parse((await SqlEnvironment.findByPk(env.id)).variables)[1].value).toBe('tok-123');
    await sealPendingSecrets();
    expect(await rawCol('environments', 'variables', env.id)).not.toBe(before);

    // The old key is no longer needed once everything is re-sealed.
    delete process.env.CERT_ENCRYPTION_KEY_PREVIOUS;
    expect(JSON.parse((await SqlEnvironment.findByPk(env.id)).variables)[1].value).toBe('tok-123');
  });

  it('status counts values by state and the admin action re-seals them with the current key', async () => {
    const env = await SqlEnvironment.create({ workspaceId: 'w1', name: 'st', variables: vars, createdBy: 'u1' });
    const base = await secretsStatus();
    process.env.CERT_ENCRYPTION_KEY = KEY_B;
    process.env.CERT_ENCRYPTION_KEY_PREVIOUS = KEY_A;
    const old = await secretsStatus();
    expect(old.previousKey).toBeGreaterThanOrEqual(base.current);
    expect(old.pending).toBe(old.plaintext + old.previousKey);
    expect(old.keyConfigured).toBe(true);

    const { before, after } = await resealAllSecrets();
    expect(before.previousKey).toBe(old.previousKey);
    expect(after.previousKey).toBe(0);
    expect(after.plaintext).toBe(0);
    expect(after.pending).toBe(0);
    expect(JSON.parse((await SqlEnvironment.findByPk(env.id)).variables)[1].value).toBe('tok-123');
  });
});

describe('history request headers', () => {
  const data = JSON.stringify({ method: 'GET', url: 'http://x', headers: { Authorization: 'Bearer tok-live', 'X-Api-Key': 'key-live', Accept: 'application/json' } });
  const raw = async (id: string) => {
    const [rows] = await sq.query('SELECT "requestData" AS v FROM history WHERE id = :id', { replacements: { id } });
    return (rows as any[])[0].v as string;
  };

  it('are sealed at rest and read back in clear; rows from before are sealed by the boot pass', async () => {
    process.env.CERT_ENCRYPTION_KEY = KEY_A;
    const row = await SqlHistory.create({ userId: 'u1', workspaceId: 'w1', method: 'GET', url: 'http://x', requestData: data });
    const stored = await raw(row.id);
    expect(stored).not.toContain('tok-live');
    expect(stored).not.toContain('key-live');
    expect(stored).toContain('application/json');
    expect((await SqlHistory.findByPk(row.id))!.toJSON().requestData).toBe(data);

    await sq.query('UPDATE history SET "requestData" = :data WHERE id = :id', { replacements: { data, id: row.id } });
    await sealPendingSecrets();
    expect(await raw(row.id)).not.toContain('tok-live');
    expect((await secretsStatus()).plaintext).toBe(0);
  });
});

describe('sealing at boot', () => {
  it('seals plaintext once a key exists, and a failure is logged instead of thrown', async () => {
    process.env.CERT_ENCRYPTION_KEY = KEY_A;
    await storePlaintextSecret('boot-secret');
    await sealPendingSecretsAtBoot();
    expect((await rawSecret()).startsWith('v1.gcm.')).toBe(true);

    const err = jest.spyOn(console, 'error').mockImplementation(() => {});
    const realQuery = sq.query;
    (sq as any).query = () => { throw new Error('db gone'); };
    try {
      await expect(sealPendingSecretsAtBoot()).resolves.toBeUndefined();
    } finally {
      (sq as any).query = realQuery;
      err.mockRestore();
    }
  });
});
