// Admin > Server: what this server runs with. Every value is masked here, on the
// server, so a secret never reaches the browser. Only the fixed registry below is
// read, never a dump of process.env (serverEnvironment.test.ts keeps it complete).
import fs from 'fs';
import path from 'path';
import { getSequelize } from '../db/sequelize';
import { SystemConfigRepository, getServerSettings } from '../repositories/SystemConfigRepository';
import { OAUTH_PROVIDERS, configKey, missingOAuthFields } from './oauthProviders';
import { redisState } from './redisAdapter';
import { resolveRedisConfig } from './redisConfig';
import { isOfflineMode } from '../middleware/auth';

export const SECRET_MASK = '••••••••';

type Kind = 'secret' | 'url' | 'plain';
interface EnvVarSpec { name: string; group: string; kind: Kind; default?: string; description: string }

export const ENV_REGISTRY: EnvVarSpec[] = [
  { name: 'NODE_ENV', group: 'Runtime', kind: 'plain', description: 'production enables secure cookies and same-origin CORS' },
  { name: 'PORT', group: 'Runtime', kind: 'plain', default: '3005', description: 'API port' },
  { name: 'DB_CONNECTION_STRING', group: 'Database', kind: 'url', description: 'postgres:// / mysql:// / mssql:// URL; unset = SQLite' },
  { name: 'DB_POOL_MAX', group: 'Database', kind: 'plain', default: '20', description: 'Postgres/MySQL connections per server process; pods x this must stay under the database limit' },
  { name: 'DB_STORAGE_PATH', group: 'Database', kind: 'plain', description: 'SQLite file path' },
  { name: 'APPDATA', group: 'Database', kind: 'plain', description: 'Windows app-data folder for the production SQLite file' },
  { name: 'HOME', group: 'Database', kind: 'plain', description: 'Home folder for the production SQLite file (macOS/Linux)' },
  { name: 'JWT_SECRET', group: 'Secrets', kind: 'secret', description: 'Signs session tokens' },
  { name: 'CERT_ENCRYPTION_KEY', group: 'Secrets', kind: 'secret', description: 'Encrypts credentials stored in the database' },
  { name: 'CERT_ENCRYPTION_KEY_PREVIOUS', group: 'Secrets', kind: 'secret', description: 'Retired encryption keys (comma separated), kept only while rotating CERT_ENCRYPTION_KEY' },
  { name: 'ALLOW_ADMIN_LOGIN', group: 'Auth', kind: 'plain', default: 'false', description: 'Re-enables super-admin password login when it is turned off in Settings' },
  { name: 'BCRYPT_ROUNDS', group: 'Auth', kind: 'plain', default: '12', description: 'Password hash cost' },
  { name: 'USER_DIRECTORY_GLOBAL', group: 'Users', kind: 'plain', default: 'false', description: 'Everyone can search every user (not only shared workspaces)' },
  { name: 'PUBLIC_URL', group: 'Auth', kind: 'url', description: 'Public base URL of the server; email sign-up links are built from it (email sign-up is refused when unset)' },
  { name: 'AUDIT_RETENTION_DAYS', group: 'Data retention', kind: 'plain', default: '365', description: 'Days the audit log keeps entries; 0 keeps them forever' },
  { name: 'REDIS_URL', group: 'Redis', kind: 'url', description: 'Realtime adapter and shared rate limits across pods' },
  { name: 'MAX_BODY_SIZE', group: 'HTTP limits', kind: 'plain', default: '5mb', description: 'Largest JSON request body (a collection file import accepts at least 50mb)' },
  { name: 'SYSTEM_IMPORT_MAX_SIZE', group: 'HTTP limits', kind: 'plain', default: '4gb', description: 'Largest backup or workspace export file that can be imported (kept in the temp folder while importing)' },
  { name: 'FILES_MAX_FILE_KB', group: 'HTTP limits', kind: 'plain', default: '1024', description: 'Largest attached file saved with a request, in KB' },
  { name: 'FILES_MAX_VARIABLE_KB', group: 'HTTP limits', kind: 'plain', default: '6144', description: 'Largest file held by a file variable, in KB' },
  { name: 'FILES_MAX_WORKSPACE_MB', group: 'HTTP limits', kind: 'plain', default: '200', description: 'Saved attached files per workspace, in MB' },
  { name: 'CLIENT_DIST_PATH', group: 'Paths', kind: 'plain', default: '../client/dist', description: 'Built web client served by the API' },
  { name: 'EXTENSION_KEY_PATH', group: 'Paths', kind: 'plain', description: 'Browser-extension signing key file (path only)' },
];

/** scheme://user:****@host:port/path — query and hash dropped (they can carry passwords). Unparseable = fully masked. */
export function maskUrl(raw: string): string {
  try {
    const u = new URL(raw);
    if (!u.host) return SECRET_MASK;
    const cred = u.username ? `${decodeURIComponent(u.username)}:****@` : u.password ? ':****@' : '';
    return `${u.protocol}//${cred}${u.host}${u.pathname === '/' ? '' : u.pathname}`;
  } catch {
    return SECRET_MASK;
  }
}

function maskValue(spec: EnvVarSpec, raw: string): string {
  if (spec.kind === 'url') return maskUrl(raw);
  if (spec.kind === 'secret') return SECRET_MASK;
  return raw.slice(0, 200);
}

function appVersion(): string {
  for (const p of [path.resolve(__dirname, '../../../package.json'), path.resolve(process.cwd(), '../package.json')]) {
    try {
      const v = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (v.name === 'reqspace' && v.version) return v.version;
    } catch { /* try next */ }
  }
  return 'unknown';
}

function databaseInfo() {
  try {
    const sq: any = getSequelize();
    const dialect = sq.getDialect();
    const fromEnv = !!process.env.DB_CONNECTION_STRING;
    if (dialect === 'sqlite') return { dialect, source: process.env.DB_STORAGE_PATH ? 'env' : 'default', target: String(sq.options.storage || '') };
    const c = sq.config || {};
    const target = `${dialect}://${c.username ? `${c.username}:****@` : ''}${c.host || ''}${c.port ? `:${c.port}` : ''}/${c.database || ''}`;
    return { dialect, source: fromEnv ? 'env' : 'file', target };
  } catch {
    return { dialect: 'unknown', source: 'default', target: '' };
  }
}

export async function buildServerEnvironment() {
  const config = await SystemConfigRepository.getConfig().catch(() => null);
  const server = getServerSettings();
  const redisUrl = process.env.REDIS_URL;
  const savedRedis = config?.server?.redis;

  const env = ENV_REGISTRY.map((spec) => {
    const raw = process.env[spec.name];
    const set = raw !== undefined && raw !== '';
    const sensitive = spec.kind !== 'plain';
    return {
      name: spec.name,
      group: spec.group,
      description: spec.description,
      sensitive,
      status: set ? 'set' : spec.default !== undefined ? 'default' : 'not_set',
      value: set ? maskValue(spec, raw!) : spec.default ?? null,
    };
  });

  const smtp = config?.auth?.smtp;
  const features = [
    ...OAUTH_PROVIDERS.map((id) => {
      const cfg = config?.auth?.[configKey(id)];
      const missing = missingOAuthFields(id, cfg);
      return {
        id: `oauth-${id}`, group: 'Sign-in', label: id === 'custom' ? (cfg?.name || 'Custom SSO') : id[0].toUpperCase() + id.slice(1),
        configured: !!cfg?.enabled && missing.length === 0,
        detail: !cfg?.enabled ? 'Off' : missing.length ? `Missing: ${missing.join(', ')}` : `Redirect host: ${cfg.redirectHost}`,
      };
    }),
    { id: 'smtp', group: 'Email', label: 'SMTP', configured: !!(smtp?.enabled && smtp.host), detail: smtp?.enabled && smtp.host ? `${smtp.host}:${smtp.port}${smtp.user ? ` as ${smtp.user}` : ''}` : 'Off' },
    { id: 'proxy', group: 'Network', label: 'Outbound proxy', configured: !!(config?.proxy?.enabled && config.proxy.url), detail: config?.proxy?.enabled && config.proxy.url ? maskUrl(config.proxy.url) : 'Off' },
    { id: 'email-sign-up', group: 'Sign-in', label: 'Sign-up by email link', configured: !!(smtp?.enabled && smtp.host), detail: config?.auth?.allowedEmailDomains?.length ? `Domains: ${config.auth.allowedEmailDomains.join(', ')}` : 'Any domain' },
    { id: 'user-directory', group: 'Users', label: 'Global user search', configured: /^(1|true|yes)$/i.test(process.env.USER_DIRECTORY_GLOBAL ?? ''), detail: 'Off = users only find people they share a workspace with' },
    { id: 'rate-limit', group: 'Network', label: 'Rate limits', configured: !!server.rateLimit.enabled, detail: `Login ${server.rateLimit.loginMax}/15 min, store: ${resolveRedisConfig() ? 'Redis' : 'memory'}` },
    { id: 'cookie-secure', group: 'Network', label: 'Secure cookies', configured: server.cookieSecure === 'on' || (server.cookieSecure === 'auto' && process.env.NODE_ENV === 'production'), detail: `Mode: ${server.cookieSecure}` },
  ];

  return {
    generatedAt: new Date().toISOString(),
    runtime: {
      version: appVersion(),
      nodeEnv: process.env.NODE_ENV || null,
      nodeVersion: process.version,
      platform: process.platform,
      port: Number(process.env.PORT) || 3005,
      uptimeSec: Math.round(process.uptime()),
      offlineMode: isOfflineMode(),
    },
    database: databaseInfo(),
    redis: {
      source: redisState.source !== 'none' ? redisState.source : redisUrl ? 'env' : savedRedis?.enabled && savedRedis.host ? 'settings' : 'none',
      adapter: redisState.adapter,
      target: redisUrl ? maskUrl(redisUrl) : savedRedis?.enabled && savedRedis.host ? `${savedRedis.tls ? 'rediss' : 'redis'}://${savedRedis.host}:${savedRedis.port}` : null,
      error: redisState.error || null,
    },
    features,
    env,
  };
}
