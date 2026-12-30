import { SqlSystemConfig } from '../db/sql-models';
import { sealValue } from '../utils/fieldSecrets';
import { systemConfigCache } from '../utils/cache';
import { OAuthProviderConfig } from '../utils/oauthProviders';
import { seal, open, isEncrypted } from '../utils/cryptoBox';

export interface ISystemConfigRecord {
  _id: string;
  id: string;
  auth: {
    /** Block password login for super-admins (use OAuth). Recovery: the `admin` CLI turns it back on. */
    disableAdminLogin?: boolean;
    /** Visitors may use the web app without an account (their work stays in the browser). Absent = the default below. */
    guestMode?: boolean;
    /** Sign-up through an invite link; missing = on. */
    inviteSignUp?: boolean;
    /** Public base URL of the server (sign-up e-mail links, agent skill). Empty = the legacy PUBLIC_URL variable, then the request's Host for the skill only. */
    publicUrl?: string;
    /** Everyone can search every user, not only people who share a workspace. Absent = the legacy USER_DIRECTORY_GLOBAL variable, else off. */
    userDirectoryGlobal?: boolean;
    allowedEmailDomains: string[];
    jwtTtlDays: number;
    jwtRefreshHoursBeforeExpiry: number;
    googleOAuth?: OAuthProviderConfig;
    githubOAuth?: OAuthProviderConfig;
    microsoftOAuth?: OAuthProviderConfig;
    customOAuth?: OAuthProviderConfig;
    smtp?: {
      enabled: boolean;
      host: string;
      port: number;
      user: string;
      pass: string;
      fromAddress: string;
    };
  };
  history: {
    maxRequestBodyKB: number;
    maxTotalPerUserMB: number;
    /** Cap per user within one workspace, oldest entries are dropped first; 0 = off, absent = 10. */
    maxTotalPerWorkspaceMB?: number;
    /** Per-user cap on stored entries; 0 or absent = unlimited. */
    maxRecords?: number;
    /** Entries older than this many days are purged; 0 or absent = keep forever. */
    retentionDays?: number;
    cleanupPolicy: 'fifo';
  };
  proxy: {
    enabled: boolean;
    url: string;
    username?: string;
    password?: string;
    /** No UI (PUT /admin/config). Lets the admin SMTP test reach private hosts; requests sent from the app never pass through the server. */
    allowPrivateTargets?: boolean;
  };
  server: IServerSettings;
}

/**
 * Runtime settings the admin edits on the Settings screen. Only the database
 * connection, REDIS_URL and the admin password stay in the environment.
 */
export interface IServerSettings {
  /** 'auto' = secure cookies in production only. */
  cookieSecure: 'auto' | 'on' | 'off';
  rateLimit: {
    enabled: boolean;
    loginMax: number;
    registerMax: number;
    /** Writes per minute per IP. */
    mutationMax: number;
    /** Reads per minute per IP. */
    readMax: number;
    /** Shared-link fetches per 15 min per IP. */
    shareMax: number;
    /** Client error reports per minute per IP. */
    errorReportMax: number;
    /** Invite emails per day over the whole server (always applies). */
    inviteMailMax: number;
  };
  /** Identical errors inside this window are counted on one row; 0 records every occurrence. */
  errorDedupeMs: number;
  /** Extra browser origins allowed by CORS / the CSRF origin check. Ignored in production (same-origin only). */
  allowedOrigins: string[];
  /** Express "trust proxy": '' or 'false' = off, a hop count ('1'), or a comma-separated CIDR/IP list. */
  trustProxy: string;
  /** Record 401/403 responses (other than login/me/logout) in the error log. */
  captureAuthFailures: boolean;
  /** Socket.IO Redis adapter so realtime events reach every pod. Read once at server start. */
  redis: IRedisSettings;
}

export interface IRedisSettings {
  enabled: boolean;
  host: string;
  port: number;
  username: string;
  password: string;
  tls: boolean;
  db: number;
}

const DEFAULT_SERVER_SETTINGS: IServerSettings = {
  cookieSecure: 'auto',
  rateLimit: {
    enabled: true,
    loginMax: process.env.NODE_ENV === 'test' ? 1000 : 15,
    registerMax: process.env.NODE_ENV === 'test' ? 1000 : 10,
    mutationMax: 300,
    readMax: 2000,
    shareMax: 100,
    errorReportMax: 30,
    inviteMailMax: 500,
  },
  errorDedupeMs: 60_000,
  allowedOrigins: [],
  trustProxy: '',
  captureAuthFailures: true,
  redis: { enabled: false, host: '', port: 6379, username: '', password: '', tls: false, db: 0 },
};

function normalizeServer(raw: any): IServerSettings {
  const s = raw || {};
  return {
    ...DEFAULT_SERVER_SETTINGS,
    ...s,
    rateLimit: { ...DEFAULT_SERVER_SETTINGS.rateLimit, ...(s.rateLimit || {}) },
    redis: { ...DEFAULT_SERVER_SETTINGS.redis, ...(s.redis || {}) },
  };
}

// Synchronous view for hot paths (cookie options, rate limiters, error dedupe)
// that cannot await. Refreshed whenever the config is loaded or saved, and in
// the background when older than the cache TTL so other replicas' edits arrive.
let serverSnapshot: IServerSettings = normalizeServer(null);
let serverSnapshotAt = 0;
const SNAPSHOT_TTL_MS = 30_000;

function setSnapshot(server: IServerSettings) {
  serverSnapshot = server;
  serverSnapshotAt = Date.now();
}

/** Current server settings; never throws and never waits on the database. */
export function getServerSettings(): IServerSettings {
  if (Date.now() - serverSnapshotAt > SNAPSHOT_TTL_MS) {
    serverSnapshotAt = Date.now(); // one refresh in flight at a time
    systemConfigCache.delete('global');
    SystemConfigRepository.getConfig().catch(() => { /* keep the last snapshot */ });
  }
  return serverSnapshot;
}

// Header (X-Auth-User) authentication was removed. Stored configs may still carry
// its fields; drop them so they are never written back.
function normalizeAuth(auth: any) {
  const { mode: _mode, headerName: _headerName, allowSelfRegistration: _selfReg, ...rest } = auth || {};
  return rest;
}

// Credentials stored in the settings are sealed with CERT_ENCRYPTION_KEY (AES-256-GCM),
// so a database dump or backup does not expose them. Plaintext values written by
// older versions still read fine (open() passes them through) and are sealed on the
// next save / by migration 020.
const OAUTH_KEYS = ['googleOAuth', 'githubOAuth', 'microsoftOAuth', 'customOAuth'] as const;

export function mapSecrets(auth: any, proxy: any, fn: (v: string) => string, server?: any) {
  const apply = (obj: any, field: string) => {
    if (obj && typeof obj[field] === 'string' && obj[field]) obj[field] = fn(obj[field]);
  };
  for (const key of OAUTH_KEYS) apply(auth?.[key], 'clientSecret');
  apply(auth?.smtp, 'pass');
  apply(proxy, 'password');
  apply(server?.redis, 'password');
}

/** Seals a secret (and re-seals one sealed with a retired key); without a usable key it is stored as-is outside production. */
export const sealSecret = sealValue;

export function sealConfigSecrets(auth: any, proxy: any, server?: any) {
  mapSecrets(auth, proxy, sealSecret, server);
}

function sqlToRecord(c: SqlSystemConfig): ISystemConfigRecord {
  const auth = normalizeAuth(JSON.parse(c.auth));
  const proxy = JSON.parse(c.proxy);
  mapSecrets(auth, proxy, (v) => {
    try {
      return open(v);
    } catch (e) {
      // Wrong/missing CERT_ENCRYPTION_KEY: treat the secret as unset rather than failing every request.
      console.error('Could not decrypt a stored settings secret; re-enter it in Admin > Settings.', (e as Error).message);
      return '';
    }
  });
  const server = normalizeServer(c.server ? JSON.parse(c.server) : null);
  mapSecrets(null, null, (v) => {
    try { return open(v); } catch { return ''; }
  }, server);
  return {
    _id: c.id,
    id: c.id,
    auth,
    history: JSON.parse(c.history),
    proxy,
    server,
  };
}

/** Guest mode default: on. The e2e server starts with it off so the existing tests still meet the login page. */
export const GUEST_MODE_DEFAULT = process.env.NODE_ENV !== 'test';

const envFlag = (v: string | undefined) => /^(1|true|yes)$/i.test(v ?? '');
/** The configured public URL without a trailing slash; the legacy PUBLIC_URL variable fills in while the setting is empty. */
export const publicUrlOf = (config: { auth?: { publicUrl?: string } } | null | undefined): string =>
  (config?.auth?.publicUrl || process.env.PUBLIC_URL || '').trim().replace(/\/+$/, '');
export const userDirectoryGlobalOf = (config: { auth?: { userDirectoryGlobal?: boolean } } | null | undefined): boolean =>
  config?.auth?.userDirectoryGlobal ?? envFlag(process.env.USER_DIRECTORY_GLOBAL);

const DEFAULT_CONFIG = {
  auth: {
    guestMode: GUEST_MODE_DEFAULT,
    inviteSignUp: true,
    allowedEmailDomains: [] as string[],
    jwtTtlDays: 7,
    jwtRefreshHoursBeforeExpiry: 24,
    googleOAuth: { enabled: false, clientId: '', clientSecret: '' },
    githubOAuth: { enabled: false, clientId: '', clientSecret: '' },
    microsoftOAuth: { enabled: false, clientId: '', clientSecret: '', tenantId: 'common' },
    customOAuth: { enabled: false, clientId: '', clientSecret: '', name: 'SSO', authorizeUrl: '', tokenUrl: '', userinfoUrl: '', scope: 'openid email profile' },
  },
  history: {
    maxRequestBodyKB: 1024,
    maxTotalPerUserMB: 100,
    maxTotalPerWorkspaceMB: 10,
    cleanupPolicy: 'fifo' as const,
  },
  proxy: {
    enabled: false,
    url: '',
    username: '',
    password: '',
    allowPrivateTargets: false,
  }
};

export const SystemConfigRepository = {
  async getConfig(): Promise<ISystemConfigRecord | null> {
    const cached = systemConfigCache.get('global');
    if (cached) return cached;
    const c = await SqlSystemConfig.findOne();
    if (!c) return null;
    const record = sqlToRecord(c);
    setSnapshot(record.server);
    systemConfigCache.set('global', record);
    return record;
  },

  async ensure(): Promise<ISystemConfigRecord> {
    const existing = await this.getConfig();
    if (existing) return existing;
    
    const c = await SqlSystemConfig.create({
      id: 'global',
      auth: JSON.stringify(DEFAULT_CONFIG.auth),
      history: JSON.stringify(DEFAULT_CONFIG.history),
      proxy: JSON.stringify(DEFAULT_CONFIG.proxy),
      server: JSON.stringify(DEFAULT_SERVER_SETTINGS),
    });
    return sqlToRecord(c);
  },

  async updateConfig(data: any): Promise<ISystemConfigRecord | null> {
    // Merge rather than replace: a caller that PUTs only { auth: { mode: 'both' } }
    // must not silently wipe out unrelated fields like allowSelfRegistration.
    const current = await this.getConfig();
    if (!current) return null;

    const merged = {
      auth: {
        ...current.auth,
        ...(data.auth || {}),
        googleOAuth: { ...current.auth.googleOAuth, ...(data.auth?.googleOAuth || {}) },
        githubOAuth: { ...current.auth.githubOAuth, ...(data.auth?.githubOAuth || {}) },
        microsoftOAuth: { ...current.auth.microsoftOAuth, ...(data.auth?.microsoftOAuth || {}) },
        customOAuth: { ...current.auth.customOAuth, ...(data.auth?.customOAuth || {}) },
        smtp: { ...current.auth.smtp, ...(data.auth?.smtp || {}) },
      },
      history: { ...current.history, ...(data.history || {}) },
      proxy: { ...current.proxy, ...(data.proxy || {}) },
      server: {
        ...current.server,
        ...(data.server || {}),
        rateLimit: { ...current.server.rateLimit, ...(data.server?.rateLimit || {}) },
        redis: { ...current.server.redis, ...(data.server?.redis || {}) },
      },
    };

    const existing = await SqlSystemConfig.findOne();
    if (!existing) return null;

    sealConfigSecrets(merged.auth, merged.proxy, merged.server);
    existing.auth = JSON.stringify(merged.auth);
    existing.history = JSON.stringify(merged.history);
    existing.proxy = JSON.stringify(merged.proxy);
    existing.server = JSON.stringify(merged.server);

    await existing.save();
    systemConfigCache.delete('global');
    return this.getConfig();
  },
};
