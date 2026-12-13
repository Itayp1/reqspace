import fs from 'fs';
import path from 'path';
import { maskUrl, ENV_REGISTRY, SECRET_MASK } from '../utils/serverEnvironment';

describe('maskUrl', () => {
  test.each([
    ['postgres://app:S3cr3t!@db.internal:5432/reqspace', 'postgres://app:****@db.internal:5432/reqspace'],
    ['redis://:pw@cache:6379/0', 'redis://:****@cache:6379/0'],
    ['rediss://u:p@cache:6380?password=x#y', 'rediss://u:****@cache:6380'],
    ['mysql://db.local:3306/app', 'mysql://db.local:3306/app'],
    ['not a url', SECRET_MASK],
    ['Server=db;User Id=sa;Password=Secret1;', SECRET_MASK],
  ])('%s', (raw, expected) => {
    expect(maskUrl(raw)).toBe(expected);
    expect(maskUrl(raw)).not.toMatch(/S3cr3t|Secret1|=x|:pw@|:p@/);
  });
});

describe('ENV_REGISTRY', () => {
  // Server-only env names that are not configuration (set by tooling / tests).
  const IGNORED = new Set(['TEST_PORT', 'DISABLE_RATE_LIMIT', 'JEST_WORKER_ID', 'TS_NODE_DEV', 'REQSPACE_ADMIN_PASSWORD' /* read only by the cli/admin.ts recovery command */, 'REQSPACE_OFFLINE_SECRET' /* made per launch by the desktop app */, 'BCRYPT_ROUNDS' /* test-only speed-up, ignored outside NODE_ENV=test */]);

  function sourceFiles(dir: string): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) return e.name === 'tests' ? [] : sourceFiles(p);
      return /\.ts$/.test(e.name) ? [p] : [];
    });
  }

  test('lists every process.env variable the server reads', () => {
    const names = new Set<string>();
    for (const f of sourceFiles(path.resolve(__dirname, '..'))) {
      const text = fs.readFileSync(f, 'latin1');
      for (const m of text.matchAll(/process\.env(?:\.|\[['"])([A-Z0-9_]+)/g)) names.add(m[1]);
    }
    const registered = new Set(ENV_REGISTRY.map((e) => e.name));
    const missing = [...names].filter((n) => !registered.has(n) && !IGNORED.has(n));
    expect(missing).toEqual([]);
  });

  test('secrets and connection strings are never plain', () => {
    for (const e of ENV_REGISTRY) {
      if (/SECRET|PASSWORD|TOKEN|ENCRYPTION_KEY|CONNECTION|_URL$/.test(e.name)) expect(e.kind).not.toBe('plain');
    }
  });
});
